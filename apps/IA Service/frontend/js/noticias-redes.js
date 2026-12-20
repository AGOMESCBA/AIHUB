(function () {
  'use strict';

  const mensagem = document.getElementById('mensagem');
  const painelPublicar = document.getElementById('painel-publicar-redes');
  const tabsBar = document.querySelector('.noticias-tabs');
  const pNoticias = document.getElementById('painel-aba-noticias');
  const pFontes = document.getElementById('painel-aba-fontes');
  const pRedes = document.getElementById('painel-aba-redes');
  const pModelos = document.getElementById('painel-aba-modelos');
  const pEditorModelo = document.getElementById('painel-editor-modelo');
  const pAvulsa = document.getElementById('painel-noticia-avulsa');
  const formAvulsa = document.getElementById('form-noticia-avulsa');
  const selModeloCustom = document.getElementById('pub-modelo-custom');
  const selGrupo = document.getElementById('pub-grupo');
  const pubGrupoAjuda = document.getElementById('pub-grupo-ajuda');
  const pubDicaBlocos = document.getElementById('pub-dica-blocos');
  const pubAreaDestaque = document.getElementById('pub-area-destaque');
  const pubCampoSelo = document.getElementById('pub-campo-selo');
  const pubCampoAssunto = document.getElementById('pub-campo-assunto');
  const chkMostrarSistema = document.getElementById('pub-chk-mostrar-sistema');
  const pubAvancado = document.getElementById('pub-avancado');

  const pubSubtitulo = document.getElementById('pub-subtitulo-cabecalho');
  const pubImg = document.getElementById('pub-preview-img');
  const pubLoading = document.getElementById('pub-preview-loading');
  const pubChamada = document.getElementById('pub-input-chamada');
  const pubTitulo = document.getElementById('pub-input-titulo');
  const pubLegenda = document.getElementById('pub-input-legenda');
  const pubRodapeTitulo = document.getElementById('pub-input-rodape-titulo');
  const pubRodapeTexto = document.getElementById('pub-input-rodape-texto');
  const pubLinkRef = document.getElementById('pub-link-ref');
  const pubStatus = document.getElementById('pub-status-msg');
  const btnResumirIa = document.getElementById('pub-resumir-ia');
  const btnReescreverIa = document.getElementById('pub-reescrever-ia');
  const btnAtualizarArte = document.getElementById('pub-atualizar-arte');
  const btnBaixarPng = document.getElementById('pub-baixar-png');
  const btnAmpliarArte = document.getElementById('pub-ampliar-arte');
  const chkLinkedin = document.getElementById('pub-chk-linkedin');
  const chkInstagram = document.getElementById('pub-chk-instagram');
  const infoLinkedin = document.getElementById('pub-info-linkedin');
  const infoInstagram = document.getElementById('pub-info-instagram');
  const btnEnviarTopo = document.getElementById('pub-enviar-topo');
  const btnEnviarRodape = document.getElementById('pub-enviar-rodape');
  const btnMarcarPublicada = document.getElementById('pub-marcar-publicada');

  const igPill = document.getElementById('ig-status-pill');
  const liPill = document.getElementById('li-status-pill');
  const formIg = document.getElementById('form-config-instagram');
  const formLi = document.getElementById('form-config-linkedin');
  const histCorpo = document.getElementById('redes-historico-corpo');

  let registroAtual = null;
  let temaAtual = 'claro';
  let imagemDataUriAtual = '';
  let configRedesAtual = null;

  async function api(url, opts) {
    const r = await fetch(url, opts);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `Erro HTTP ${r.status}`);
    return data;
  }

  function formatarDataHora(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('pt-BR');
  }

  // Campos editáveis da arte: chave = nome no conteúdo enviado ao servidor.
  // Regra: campo vazio = padrão do grupo (mostrado no placeholder). Só Bloco 2 e Destaque vazios somem da arte.
  const CAMPOS_ARTE = {
    chamada: pubChamada,
    titulo: pubTitulo,
    destaqueRotulo: document.getElementById('pub-input-destaque-rotulo'),
    destaque: document.getElementById('pub-input-destaque'),
    bloco1Titulo: document.getElementById('pub-input-bloco1-titulo'),
    bloco1Texto: document.getElementById('pub-input-bloco1'),
    bloco2Titulo: document.getElementById('pub-input-bloco2-titulo'),
    bloco2Texto: document.getElementById('pub-input-bloco2'),
    fonte: document.getElementById('pub-input-fonte'),
    data: document.getElementById('pub-input-data'),
    fonteRotulo: document.getElementById('pub-input-fonte-rotulo'),
    linkTexto: document.getElementById('pub-input-link-texto'),
    selo: document.getElementById('pub-input-selo'),
    assuntoRotulo: document.getElementById('pub-input-assunto-rotulo'),
    rodapeTitulo: pubRodapeTitulo,
    rodapeTexto: pubRodapeTexto,
  };
  // Campos com texto da notícia (não são "rótulos" e não são apagados ao restaurar padrões).
  const CAMPOS_CONTEUDO = new Set(['titulo', 'destaque', 'bloco1Texto', 'bloco2Texto']);

  let gruposArte = [];
  let textosComunsArte = {};
  let modelosPorId = new Map();

  async function carregarGruposArte() {
    if (gruposArte.length) return gruposArte;
    const data = await api('/api/ia-service/noticias/grupos-arte');
    gruposArte = data.grupos || [];
    textosComunsArte = data.textosComuns || {};
    if (selGrupo) {
      selGrupo.replaceChildren(...gruposArte.map(g => {
        const opt = document.createElement('option');
        opt.value = g.chave;
        opt.textContent = g.nome;
        return opt;
      }));
    }
    return gruposArte;
  }

  function grupoAtual() {
    return gruposArte.find(g => g.chave === selGrupo?.value) || gruposArte[0] || null;
  }

  function modeloSelecionado() {
    return selModeloCustom?.value ? modelosPorId.get(Number(selModeloCustom.value)) || null : null;
  }

  function formatarDataCurta(valor) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(valor || ''));
    return m ? `${m[3]}/${m[2]}/${m[1]}` : String(valor || '');
  }

  // Mostra os padrões do grupo (e do modelo personalizado) como placeholder dos campos.
  function aplicarPadroesGrupo() {
    const g = grupoAtual();
    if (!g) return;
    const modelo = modeloSelecionado();
    const ehSoft = /softexpert/i.test(String(registroAtual?.sistema || ''));
    const padroes = {
      chamada: modelo?.kicker || g.chamada,
      titulo: registroAtual?.titulo || '',
      destaqueRotulo: g.destaqueRotulo || 'Destaque',
      destaque: { atualizacao: 'Ex.: Pacote 12.1.2510', migracao: 'Ex.: 12.1.2410 → 12.1.2510', boletim: 'Ex.: NT 2026.001', alerta: 'Ex.: 31/01/2027', informativo: 'Ex.: 18/02 • 10h' }[g.chave] || 'Opcional',
      bloco1Titulo: g.bloco1,
      bloco1Texto: 'Texto do bloco 1',
      bloco2Titulo: g.bloco2,
      fonte: registroAtual?.fonte_nome || registroAtual?.fonte || (ehSoft ? 'Release Notes SoftExpert' : 'Central de Atendimento TOTVS'),
      data: formatarDataCurta(registroAtual?.publicada_em),
      fonteRotulo: textosComunsArte.fonteRotulo || '',
      linkTexto: textosComunsArte.linkTexto || '',
      selo: textosComunsArte.selo || '',
      assuntoRotulo: textosComunsArte.assuntoRotulo || '',
      rodapeTitulo: modelo?.ctaTitulo || 'J2A Consultoria',
      rodapeTexto: modelo?.ctaTexto || (ehSoft ? 'Apoio especializado SoftExpert para sua equipe' : 'Apoio especializado Protheus para sua equipe'),
    };
    for (const [campo, el] of Object.entries(CAMPOS_ARTE)) {
      if (el && padroes[campo] !== undefined) el.placeholder = padroes[campo];
    }
    if (pubAreaDestaque) pubAreaDestaque.hidden = !g.usaDestaque;
    if (pubCampoSelo) pubCampoSelo.hidden = g.chave !== 'atualizacao';
    if (pubCampoAssunto) pubCampoAssunto.hidden = g.chave !== 'boletim';
    if (pubGrupoAjuda) pubGrupoAjuda.textContent = g.descricao || '';
    if (pubDicaBlocos) {
      pubDicaBlocos.textContent = g.chave === 'atualizacao'
        ? 'Bloco 1 vira lista: uma novidade por linha, com até 60 caracteres cada.'
        : (g.chave === 'informativo' ? 'O Informativo funciona bem só com o bloco 1.' : '');
    }
    if (chkMostrarSistema && !chkMostrarSistema.dataset.tocado) {
      chkMostrarSistema.checked = g.mostrarSistemaPadrao !== false;
    }
    renderizarEstilosArte();
  }

  const NOMES_TAGS_UI = {
    chamada: 'Chamada',
    titulo: 'Título',
    destaque: 'Destaque',
    bloco1: 'Bloco 1',
    bloco2: 'Bloco 2',
    rodape: 'Rodapé',
  };

  // Ordem visual e largura no mini-mapa (meia = 1 coluna, inteiro = 2 colunas) para cada grupo.
  const MAPAS_POR_GRUPO = {
    boletim: [
      { chave: 'chamada', pos: 'Topo esquerdo', inteiro: false },
      { chave: 'destaque', pos: 'Topo direito', inteiro: false },
      { chave: 'titulo', pos: 'Título', inteiro: true },
      { chave: 'bloco1', pos: 'Seção 1', inteiro: true },
      { chave: 'bloco2', pos: 'Seção 2', inteiro: true },
      { chave: 'rodape', pos: 'Rodapé', inteiro: true },
    ],
    atualizacao: [
      { chave: 'destaque', pos: 'Faixa topo', inteiro: true },
      { chave: 'chamada', pos: 'Cabeçalho', inteiro: true },
      { chave: 'titulo', pos: 'Título', inteiro: true },
      { chave: 'bloco1', pos: 'Bloco principal', inteiro: true },
      { chave: 'bloco2', pos: 'Bloco inferior', inteiro: true },
      { chave: 'rodape', pos: 'Rodapé', inteiro: true },
    ],
    migracao: [
      { chave: 'chamada', pos: 'Topo', inteiro: true },
      { chave: 'titulo', pos: 'Título', inteiro: true },
      { chave: 'destaque', pos: 'Faixa versão', inteiro: true },
      { chave: 'bloco1', pos: 'Coluna esq.', inteiro: false },
      { chave: 'bloco2', pos: 'Coluna dir.', inteiro: false },
      { chave: 'rodape', pos: 'Rodapé', inteiro: true },
    ],
    alerta: [
      { chave: 'chamada', pos: 'Topo', inteiro: true },
      { chave: 'titulo', pos: 'Título', inteiro: true },
      { chave: 'destaque', pos: 'Caixa central', inteiro: true },
      { chave: 'bloco1', pos: 'Bloco 1', inteiro: true },
      { chave: 'bloco2', pos: 'Bloco 2', inteiro: true },
      { chave: 'rodape', pos: 'Rodapé', inteiro: true },
    ],
    curiosidade: [
      { chave: 'chamada', pos: 'Topo', inteiro: true },
      { chave: 'titulo', pos: 'Pergunta', inteiro: true },
      { chave: 'bloco1', pos: 'Resposta', inteiro: true },
      { chave: 'bloco2', pos: 'Dica inferior', inteiro: true },
      { chave: 'rodape', pos: 'Rodapé', inteiro: true },
    ],
  };

  function obterMapaGrupoAtual() {
    const g = grupoAtual();
    const chave = g?.chave || 'boletim';
    if (MAPAS_POR_GRUPO[chave]) return MAPAS_POR_GRUPO[chave];
    return [
      { chave: 'chamada', pos: 'Topo', inteiro: true },
      { chave: 'titulo', pos: 'Título', inteiro: true },
      ...(g?.usaDestaque !== false ? [{ chave: 'destaque', pos: 'Destaque', inteiro: true }] : []),
      { chave: 'bloco1', pos: 'Bloco 1', inteiro: true },
      { chave: 'bloco2', pos: 'Bloco 2', inteiro: true },
      { chave: 'rodape', pos: 'Rodapé', inteiro: true },
    ];
  }

  function textoRealCampo(el, fallback = '') {
    const val = String(el?.value || '').trim();
    if (val) return val;
    const ph = String(el?.placeholder || '').trim();
    return ph || fallback;
  }

  function obterResumoRealTag(chave, g) {
    const cortar = (s, n = 46) => {
      const limpo = String(s || '').replace(/\s+/g, ' ').trim();
      return limpo.length > n ? `${limpo.slice(0, n - 1)}…` : limpo;
    };
    if (chave === 'chamada') return cortar(textoRealCampo(CAMPOS_ARTE.chamada, g?.chamada || 'Chamada'), 36);
    if (chave === 'titulo') return cortar(textoRealCampo(CAMPOS_ARTE.titulo, 'Título da notícia'), 46);
    if (chave === 'destaque') {
      const rot = textoRealCampo(CAMPOS_ARTE.destaqueRotulo, g?.destaqueRotulo || '');
      const val = String(CAMPOS_ARTE.destaque?.value || '').trim();
      if (!val) return rot ? `${rot} (vazio — oculto)` : '(vazio — oculto)';
      return cortar(rot ? `${rot}: ${val}` : val, 40);
    }
    if (chave === 'bloco1') {
      const rot = textoRealCampo(CAMPOS_ARTE.bloco1Titulo, g?.bloco1 || 'Bloco 1');
      const txt = cortar(CAMPOS_ARTE.bloco1Texto?.value || '', 36);
      return txt ? `${rot} — ${txt}` : rot;
    }
    if (chave === 'bloco2') {
      const rot = textoRealCampo(CAMPOS_ARTE.bloco2Titulo, g?.bloco2 || 'Bloco 2');
      const txt = cortar(CAMPOS_ARTE.bloco2Texto?.value || '', 36);
      return txt ? `${rot} — ${txt}` : `${rot} (vazio — oculto)`;
    }
    if (chave === 'rodape') {
      const tit = textoRealCampo(CAMPOS_ARTE.rodapeTitulo, 'J2A Consultoria');
      const txt = cortar(CAMPOS_ARTE.rodapeTexto?.value || 'Apoio especializado', 34);
      return `${tit} — ${txt}`;
    }
    return '';
  }

  let tagEstiloAtiva = 'chamada';

  const PRESETS_ESTILO_UI = [
    { chave: 'padrao', nome: 'Padrão', dot: '', bg: '', fg: '', negrito: null },
    { chave: 'alerta', nome: 'Alerta', dot: '#DC2626', bg: '#DC2626', fg: '#FFFFFF', negrito: true },
    { chave: 'atencao', nome: 'Atenção', dot: '#D97706', bg: '#D97706', fg: '#FFFFFF', negrito: true },
    { chave: 'positivo', nome: 'Positivo', dot: '#059669', bg: '#059669', fg: '#FFFFFF', negrito: true },
    { chave: 'destaque', nome: 'Destaque', dot: '#2563EB', bg: '#2563EB', fg: '#FFFFFF', negrito: true },
    { chave: 'escuro', nome: 'Escuro', dot: '#0F172A', bg: '#0F172A', fg: '#FFFFFF', negrito: true },
  ];

  let estilosArte = {};
  let timerPreviaEstilos = null;

  function corContrasteAuto(hex) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || ''));
    if (!m) return '#FFFFFF';
    const [r, g, b] = [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return lum > 0.62 ? '#0F172A' : '#FFFFFF';
  }

  function ativarSubabaPublicacao(aba) {
    const painelTextos = document.getElementById('pub-aba-textos');
    const painelEstilos = document.getElementById('pub-aba-estilos');
    const ehEstilos = aba === 'estilos';
    if (painelTextos) painelTextos.hidden = ehEstilos;
    if (painelEstilos) painelEstilos.hidden = !ehEstilos;
    document.querySelectorAll('.pub-subtab[data-pub-aba]').forEach(btn => {
      const ativo = btn.dataset.pubAba === aba;
      btn.classList.toggle('ativo', ativo);
      btn.setAttribute('aria-selected', ativo ? 'true' : 'false');
    });
    if (ehEstilos) renderizarEstilosArte();
  }

  function resumoEstiloTag(est) {
    if (!est) return 'Padrão do grupo';
    const partes = [];
    if (est.bg) partes.push(`Fundo ${est.bg}`);
    if (est.fg) partes.push(`Fonte ${est.fg}`);
    if (est.negrito === true) partes.push('Negrito');
    else if (est.negrito === false) partes.push('Normal');
    if (est.escala && est.escala !== 100) partes.push(`${est.escala}%`);
    return partes.length ? partes.join(' · ') : 'Padrão do grupo';
  }

  function limparTagVazia(chave) {
    const est = estilosArte[chave];
    if (!est) return;
    if (!est.bg && !est.fg && typeof est.negrito !== 'boolean' && (!est.escala || est.escala === 100)) {
      delete estilosArte[chave];
    }
  }

  function notificarMudancaEstilo(comPrevia = true) {
    agendarSalvamentoRascunho();
    if (!comPrevia || !registroAtual) return;
    clearTimeout(timerPreviaEstilos);
    timerPreviaEstilos = setTimeout(() => {
      gerarPreviaArte({ manterLegenda: true });
    }, 350);
  }

  function renderizarEstilosArte() {
    const lista = document.getElementById('pub-estilos-lista');
    const mapaEl = document.getElementById('pub-estilos-mapa');
    if (!lista) return;
    const g = grupoAtual();
    const mapaItens = obterMapaGrupoAtual();
    if (tagEstiloAtiva && !mapaItens.some(m => m.chave === tagEstiloAtiva)) {
      tagEstiloAtiva = mapaItens[0]?.chave || 'chamada';
    }

    if (mapaEl) {
      mapaEl.replaceChildren();
      const titMapa = document.createElement('div');
      titMapa.className = 'pub-mapa-titulo';
      const strongMapa = document.createElement('strong');
      strongMapa.textContent = `Mapa do layout: ${g?.nome || 'Padrão'}`;
      const dicaMapa = document.createElement('span');
      dicaMapa.textContent = 'Clique no bloco para editar';
      titMapa.append(strongMapa, dicaMapa);

      const gridMapa = document.createElement('div');
      gridMapa.className = 'pub-mapa-grid';
      mapaItens.forEach((item, idx) => {
        const est = estilosArte[item.chave];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `pub-mapa-item${item.inteiro ? ' inteiro' : ''}${tagEstiloAtiva === item.chave ? ' ativo' : ''}`;

        const num = document.createElement('span');
        num.className = 'pub-mapa-num';
        num.textContent = String(idx + 1);

        const txt = document.createElement('span');
        txt.className = 'pub-mapa-txt';
        txt.textContent = `${NOMES_TAGS_UI[item.chave]}: ${obterResumoRealTag(item.chave, g)}`;

        btn.append(num, txt);
        if (est?.bg || est?.fg) {
          const cor = document.createElement('span');
          cor.className = 'pub-mapa-cor';
          cor.style.background = est.bg || est.fg;
          btn.append(cor);
        }
        btn.addEventListener('click', () => {
          tagEstiloAtiva = item.chave;
          renderizarEstilosArte();
          document.getElementById(`pub-estilo-card-${item.chave}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
        gridMapa.append(btn);
      });
      mapaEl.append(titMapa, gridMapa);
    }

    lista.replaceChildren();

    mapaItens.forEach((item, idx) => {
      const tag = { chave: item.chave, nome: NOMES_TAGS_UI[item.chave], pos: item.pos };
      const est = estilosArte[tag.chave] || {};
      const aberto = tagEstiloAtiva === tag.chave;

      const card = document.createElement('div');
      card.id = `pub-estilo-card-${tag.chave}`;
      card.className = `pub-estilo-card${aberto ? ' ativo' : ''}`;

      const cab = document.createElement('div');
      cab.className = 'pub-estilo-cab';
      cab.addEventListener('click', () => {
        tagEstiloAtiva = aberto ? '' : tag.chave;
        renderizarEstilosArte();
      });

      const cabEsq = document.createElement('div');
      cabEsq.className = 'pub-estilo-cab-esq';
      const numBadge = document.createElement('span');
      numBadge.className = 'pub-mapa-num';
      if (aberto) {
        numBadge.style.background = 'var(--accent)';
        numBadge.style.color = '#fff';
      }
      numBadge.textContent = String(idx + 1);

      const nome = document.createElement('span');
      nome.className = 'pub-estilo-nome';
      nome.textContent = `${tag.nome} (${tag.pos})`;

      const previa = document.createElement('span');
      previa.className = 'pub-estilo-previa';
      previa.textContent = `· ${obterResumoRealTag(tag.chave, g)}`;

      cabEsq.append(numBadge, nome, previa);

      const resumo = document.createElement('span');
      resumo.className = 'pub-estilo-resumo';
      resumo.textContent = resumoEstiloTag(est);
      cab.append(cabEsq, resumo);

      if (!aberto) {
        card.append(cab);
        lista.append(card);
        return;
      }

      const presetsRow = document.createElement('div');
      presetsRow.className = 'pub-estilo-presets';
      for (const p of PRESETS_ESTILO_UI) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pub-estilo-preset';
        if (p.dot) {
          const dot = document.createElement('span');
          dot.className = 'pub-estilo-dot';
          dot.style.background = p.dot;
          btn.append(dot);
        }
        btn.append(p.nome);
        btn.addEventListener('click', () => {
          if (p.chave === 'padrao') {
            delete estilosArte[tag.chave];
          } else {
            const escalaAtual = estilosArte[tag.chave]?.escala;
            estilosArte[tag.chave] = {
              bg: p.bg,
              fg: p.fg,
              negrito: p.negrito,
              ...(escalaAtual && escalaAtual !== 100 ? { escala: escalaAtual } : {}),
            };
          }
          renderizarEstilosArte();
          notificarMudancaEstilo(true);
        });
        presetsRow.append(btn);
      }

      const controles = document.createElement('div');
      controles.className = 'pub-estilo-controles';

      // Cor da tag (fundo)
      const grpBg = document.createElement('div');
      grpBg.className = 'pub-estilo-grupo';
      const lblBg = document.createElement('span');
      lblBg.textContent = 'Cor da tag:';
      const inpBg = document.createElement('input');
      inpBg.type = 'color';
      inpBg.value = est.bg || '#DC2626';
      inpBg.title = 'Cor de fundo da tag';
      inpBg.addEventListener('input', () => {
        const cur = estilosArte[tag.chave] || (estilosArte[tag.chave] = {});
        const tinhaFg = Boolean(cur.fg);
        cur.bg = inpBg.value.toUpperCase();
        if (!tinhaFg) cur.fg = corContrasteAuto(cur.bg);
        resumo.textContent = resumoEstiloTag(cur);
        chkSemBg.checked = false;
        inpFg.value = cur.fg || '#0F172A';
        notificarMudancaEstilo(true);
      });
      const lblSemBg = document.createElement('label');
      lblSemBg.className = 'pub-estilo-sem-bg';
      const chkSemBg = document.createElement('input');
      chkSemBg.type = 'checkbox';
      chkSemBg.checked = !est.bg;
      chkSemBg.addEventListener('change', () => {
        const cur = estilosArte[tag.chave] || (estilosArte[tag.chave] = {});
        if (chkSemBg.checked) delete cur.bg;
        else cur.bg = inpBg.value.toUpperCase();
        limparTagVazia(tag.chave);
        renderizarEstilosArte();
        notificarMudancaEstilo(true);
      });
      lblSemBg.append(chkSemBg, 'Sem fundo');
      grpBg.append(lblBg, inpBg, lblSemBg);

      // Cor da fonte
      const grpFg = document.createElement('div');
      grpFg.className = 'pub-estilo-grupo';
      const lblFg = document.createElement('span');
      lblFg.textContent = 'Fonte:';
      const inpFg = document.createElement('input');
      inpFg.type = 'color';
      inpFg.value = est.fg || '#0F172A';
      inpFg.title = 'Cor do texto da tag';
      inpFg.addEventListener('input', () => {
        const cur = estilosArte[tag.chave] || (estilosArte[tag.chave] = {});
        cur.fg = inpFg.value.toUpperCase();
        resumo.textContent = resumoEstiloTag(cur);
        notificarMudancaEstilo(true);
      });
      grpFg.append(lblFg, inpFg);

      // Negrito
      const btnBold = document.createElement('button');
      btnBold.type = 'button';
      btnBold.className = `pub-estilo-bold${est.negrito === true ? ' ativo' : ''}`;
      btnBold.textContent = 'B';
      btnBold.title = 'Alternar negrito';
      btnBold.addEventListener('click', () => {
        const cur = estilosArte[tag.chave] || (estilosArte[tag.chave] = {});
        cur.negrito = cur.negrito === true ? false : true;
        limparTagVazia(tag.chave);
        renderizarEstilosArte();
        notificarMudancaEstilo(true);
      });

      // Tamanho da fonte (%)
      const grpTam = document.createElement('div');
      grpTam.className = 'pub-estilo-tam';
      const lblTam = document.createElement('span');
      lblTam.textContent = 'Tamanho:';
      lblTam.style.minWidth = 'auto';
      lblTam.style.fontWeight = '600';
      const btnMenos = document.createElement('button');
      btnMenos.type = 'button';
      btnMenos.textContent = '−';
      btnMenos.title = 'Diminuir fonte';
      const valTam = document.createElement('span');
      valTam.textContent = `${est.escala || 100}%`;
      const btnMais = document.createElement('button');
      btnMais.type = 'button';
      btnMais.textContent = '+';
      btnMais.title = 'Aumentar fonte';

      const alterarEscala = (delta) => {
        const cur = estilosArte[tag.chave] || (estilosArte[tag.chave] = {});
        const novo = Math.max(80, Math.min(140, (cur.escala || 100) + delta));
        if (novo === 100) delete cur.escala;
        else cur.escala = novo;
        limparTagVazia(tag.chave);
        renderizarEstilosArte();
        notificarMudancaEstilo(true);
      };
      btnMenos.addEventListener('click', () => alterarEscala(-5));
      btnMais.addEventListener('click', () => alterarEscala(5));
      grpTam.append(lblTam, btnMenos, valTam, btnMais);

      controles.append(grpBg, grpFg, btnBold, grpTam);
      card.append(cab, presetsRow, controles);
      lista.append(card);
    });
  }

  function coletarConteudoArte() {
    const conteudo = { grupo: selGrupo?.value || 'boletim' };
    for (const [campo, el] of Object.entries(CAMPOS_ARTE)) {
      if (el) conteudo[campo] = el.value;
    }
    if (chkMostrarSistema) conteudo.mostrarSistema = chkMostrarSistema.checked;
    if (estilosArte && Object.keys(estilosArte).length) {
      conteudo.estilos = JSON.parse(JSON.stringify(estilosArte));
    }
    return conteudo;
  }

  function preencherConteudoArte(conteudo) {
    const c = conteudo || {};
    if (selGrupo && c.grupo && gruposArte.some(g => g.chave === c.grupo)) selGrupo.value = c.grupo;
    for (const [campo, el] of Object.entries(CAMPOS_ARTE)) {
      if (el) el.value = c[campo] !== undefined && c[campo] !== null ? String(c[campo]) : '';
    }
    if (chkMostrarSistema) {
      if (c.mostrarSistema !== undefined) {
        chkMostrarSistema.checked = Boolean(c.mostrarSistema);
        chkMostrarSistema.dataset.tocado = '1';
      } else {
        delete chkMostrarSistema.dataset.tocado;
      }
    }
    estilosArte = c.estilos && typeof c.estilos === 'object' ? JSON.parse(JSON.stringify(c.estilos)) : {};
    aplicarPadroesGrupo();
    ajustarAlturaTextos();
  }

  function restaurarPadroesGrupo() {
    for (const [campo, el] of Object.entries(CAMPOS_ARTE)) {
      if (el && !CAMPOS_CONTEUDO.has(campo)) el.value = '';
    }
    if (chkMostrarSistema) delete chkMostrarSistema.dataset.tocado;
    estilosArte = {};
    aplicarPadroesGrupo();
  }

  // Resumo antigo (2 parágrafos) mantido para o histórico e para rascunhos anteriores.
  function resumoDosBlocos() {
    return [CAMPOS_ARTE.bloco1Texto?.value, CAMPOS_ARTE.bloco2Texto?.value]
      .map(v => String(v || '').trim()).filter(Boolean).join('\n\n');
  }

  function preencherBlocosPeloResumo(resumo) {
    const partes = String(resumo || '').replace(/\r\n?/g, '\n').split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
    if (CAMPOS_ARTE.bloco1Texto) CAMPOS_ARTE.bloco1Texto.value = partes[0] || '';
    if (CAMPOS_ARTE.bloco2Texto) CAMPOS_ARTE.bloco2Texto.value = partes.slice(1).join('\n\n');
    ajustarAlturaTextos();
  }

  function aplicarTextosDaIA(dados) {
    if (!dados) return;
    if (dados.tituloCard) pubTitulo.value = dados.tituloCard;
    if (dados.bloco1Texto !== undefined || dados.bloco2Texto !== undefined) {
      if (CAMPOS_ARTE.bloco1Texto) CAMPOS_ARTE.bloco1Texto.value = dados.bloco1Texto || '';
      if (CAMPOS_ARTE.bloco2Texto) CAMPOS_ARTE.bloco2Texto.value = dados.bloco2Texto || '';
    } else if (dados.resumoCard) {
      preencherBlocosPeloResumo(dados.resumoCard);
    }
    if (dados.destaque !== undefined && CAMPOS_ARTE.destaque) CAMPOS_ARTE.destaque.value = dados.destaque || '';
    ajustarAlturaTextos();
  }

  // Caixas de texto da arte crescem com o conteúdo (sem barra de rolagem), em qualquer grupo.
  const TEXTOS_AUTOAJUSTE = [CAMPOS_ARTE.chamada, CAMPOS_ARTE.destaque, CAMPOS_ARTE.bloco1Texto, CAMPOS_ARTE.bloco2Texto].filter(Boolean);
  function ajustarAlturaTextos() {
    requestAnimationFrame(() => {
      for (const el of TEXTOS_AUTOAJUSTE) {
        if (!el.offsetParent) continue; // painel fechado: ajusta ao abrir/focar
        el.style.height = 'auto';
        el.style.height = `${el.scrollHeight + 2}px`;
      }
    });
  }
  TEXTOS_AUTOAJUSTE.forEach(el => {
    el.style.overflowY = 'hidden';
    el.addEventListener('input', ajustarAlturaTextos);
    el.addEventListener('focus', ajustarAlturaTextos);
  });
  window.addEventListener('resize', ajustarAlturaTextos);
  if ('IntersectionObserver' in window) {
    const aoAparecer = new IntersectionObserver(entradas => {
      if (entradas.some(e => e.isIntersecting)) ajustarAlturaTextos();
    });
    TEXTOS_AUTOAJUSTE.forEach(el => aoAparecer.observe(el));
  }

  function atualizarBotoesTema() {
    document.querySelectorAll('.pub-tema-btn[data-tema]').forEach(btn => {
      btn.classList.toggle('ativo', btn.dataset.tema === temaAtual);
    });
  }

  function atualizarStatusContasNaTela() {
    const cfg = configRedesAtual || {};
    const igPronto = Boolean(cfg.instagramBusinessId && cfg.temInstagramToken);
    const liPronto = Boolean(cfg.linkedinOrganizationUrn && cfg.temLinkedinToken);

    if (infoInstagram) {
      infoInstagram.textContent = igPronto
        ? (cfg.instagramUsername ? `@${cfg.instagramUsername}` : 'Conectado')
        : 'Não configurado (aba Redes Sociais)';
    }
    if (infoLinkedin) {
      infoLinkedin.textContent = liPronto
        ? (cfg.linkedinNomePagina || 'Company Page conectada')
        : 'Não autorizado (aba Redes Sociais)';
    }
    if (chkInstagram) chkInstagram.disabled = !igPronto;
    if (chkLinkedin) chkLinkedin.disabled = !liPronto;

    const algumaPronta = igPronto || liPronto;
    if (btnEnviarTopo) btnEnviarTopo.disabled = !algumaPronta;
    if (btnEnviarRodape) btnEnviarRodape.disabled = !algumaPronta;
    if (pubStatus && !pubStatus.dataset.ocupado) {
      pubStatus.textContent = algumaPronta
        ? 'Selecione as redes desejadas e clique em Publicar agora.'
        : 'Contas ainda não conectadas — você já pode baixar o PNG e copiar a legenda.';
    }
  }

  function preencherFormularioRedes(cfg) {
    if (!cfg) return;
    if (formIg) {
      formIg.instagramBusinessId.value = cfg.instagramBusinessId || '';
      formIg.instagramAccessToken.value = cfg.instagramTokenMascarado || '';
      formIg.urlPublicaBase.value = cfg.urlPublicaBase || window.location.origin;
    }
    if (formLi) {
      formLi.linkedinClientId.value = cfg.linkedinClientId || '';
      formLi.linkedinClientSecret.value = cfg.linkedinSecretMascarado || '';
      formLi.linkedinOrganizationUrn.value = cfg.linkedinOrganizationUrn || '';
      formLi.linkedinNomePagina.value = cfg.linkedinNomePagina || '';
    }
    if (igPill) {
      const ok = Boolean(cfg.instagramBusinessId && cfg.temInstagramToken);
      igPill.className = `redes-pill ${ok ? 'ok' : ''}`;
      igPill.textContent = ok
        ? `● Conectado${cfg.instagramUsername ? ` (@${cfg.instagramUsername})` : ''}`
        : 'Não configurado';
    }
    if (liPill) {
      const ok = Boolean(cfg.linkedinOrganizationUrn && cfg.temLinkedinToken);
      liPill.className = `redes-pill ${ok ? 'ok' : ''}`;
      liPill.textContent = ok
        ? `● Autorizado${cfg.linkedinNomePagina ? ` (${cfg.linkedinNomePagina})` : ''}`
        : (cfg.linkedinClientId ? 'Aguardando autorização OAuth' : 'Não configurado');
    }
    atualizarStatusContasNaTela();
  }

  function renderizarHistoricoRedes(lista) {
    if (!histCorpo) return;
    histCorpo.replaceChildren();
    if (!Array.isArray(lista) || !lista.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 8;
      td.className = 'estado';
      td.textContent = 'Nenhuma publicação registrada até o momento.';
      tr.append(td);
      histCorpo.append(tr);
      return;
    }
    for (const item of lista) {
      const tr = document.createElement('tr');
      const redeLabel = item.rede === 'instagram' ? 'Instagram' : (item.rede === 'linkedin' ? 'LinkedIn' : 'Manual');
      const celulas = [
        formatarDataHora(item.criado_em),
        item.sistema || '—',
        item.titulo || '—',
        item.tema === 'escuro' ? 'Escuro' : 'Claro',
        redeLabel,
        item.usuario_nome || '—',
      ];
      for (const valor of celulas) {
        const td = document.createElement('td');
        td.textContent = valor;
        tr.append(td);
      }
      const tdSit = document.createElement('td');
      const pill = document.createElement('span');
      pill.className = `redes-pill ${item.situacao === 'publicado' ? 'ok' : 'erro'}`;
      pill.textContent = item.situacao === 'publicado' ? 'Publicado' : 'Erro';
      if (item.erro) pill.title = item.erro;
      tdSit.append(pill);
      if (item.url_post) {
        const a = document.createElement('a');
        a.href = item.url_post;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = ' Ver post';
        a.style.marginLeft = '6px';
        tdSit.append(a);
      }
      const tdAcoes = document.createElement('td');
      const btnReabrir = document.createElement('button');
      btnReabrir.type = 'button';
      btnReabrir.className = 'btn';
      btnReabrir.style.padding = '4px 10px';
      btnReabrir.style.fontSize = '12px';
      btnReabrir.textContent = 'Abrir';
      btnReabrir.addEventListener('click', () => {
        abrirPublicacaoRedes({
          id: item.registro_id,
          sistema: item.sistema,
          titulo: item.titulo,
          conteudo: '',
          url: '',
        });
      });
      tdAcoes.append(btnReabrir);
      tr.append(tdSit, tdAcoes);
      histCorpo.append(tr);
    }
  }

  async function carregarRedesSociais() {
    try {
      const data = await api('/api/ia-service/noticias/redes/config');
      configRedesAtual = data.config;
      window._noticiasPublicadasMapa = data.publicadasPorRegistro || {};
      preencherFormularioRedes(data.config);
      renderizarHistoricoRedes(data.historico);
      if (typeof window.redesenharNoticiasCards === 'function') window.redesenharNoticiasCards();
    } catch (err) {
      if (mensagem) mensagem.textContent = err.message;
    }
  }

  function montarLegendaLocal(reg) {
    const ehSoft = /softexpert/i.test(String(reg?.sistema || ''));
    const titulo = String(reg?.titulo || '').trim();
    const resumo = String(reg?.conteudo || titulo).replace(/\s+/g, ' ').trim().slice(0, 260);
    const link = String(reg?.url || '').trim();
    if (ehSoft) {
      return [
        'Curadoria Técnica J2A Consultoria | SoftExpert Suite',
        '',
        `Novidade importante para quem utiliza o SoftExpert Suite: ${titulo}.`,
        resumo,
        '',
        'A equipe da J2A Consultoria acompanha cada atualização de perto para ajudar sua empresa a aplicar novos recursos com segurança e governança.',
        link ? `\n🔗 Confira a publicação oficial da SoftExpert:\n${link}` : '',
        '',
        'Quer avaliar como aplicar essas novidades no seu ambiente? Fale com a J2A!',
        '',
        '#J2AConsultoria #SoftExpert #SoftExpertSuite #GestaoEmpresarial #Inovacao',
      ].filter(v => v !== undefined).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    }
    return [
      'Comunicado Técnico J2A Consultoria | TOTVS Protheus',
      '',
      `Mantendo nossos clientes sempre atualizados: ${titulo}.`,
      resumo,
      '',
      'A J2A Consultoria já está acompanhando essa atualização para garantir que o seu ambiente Protheus siga em conformidade e sem impactos na operação.',
      link ? `\n🔗 Acesse a publicação oficial da TOTVS:\n${link}` : '',
      '',
      'Precisa de apoio para planejar ou executar essa atualização? Fale com nossos especialistas!',
      '',
      '#J2AConsultoria #TOTVS #Protheus #ERP #AtualizacaoProtheus',
    ].filter(v => v !== undefined).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function definirStatusPublicacao(texto, tipo = 'normal') {
    if (!pubStatus) return;
    if (tipo === true || tipo === 'erro') pubStatus.className = 'estado pub-status-erro';
    else if (tipo === 'ok') pubStatus.className = 'estado pub-status-ok';
    else pubStatus.className = 'estado';
    pubStatus.textContent = texto;
  }

  async function executarComAnimacaoBotao(btn, fn, { carregando = 'Processando...', sucesso = '✔ Concluído!' } = {}) {
    if (!btn || btn.disabled) return;
    const original = btn.textContent;
    btn.disabled = true;
    btn.replaceChildren();
    const spin = document.createElement('span');
    spin.className = 'pub-spinner-sm';
    btn.append(spin, carregando);
    try {
      const res = await fn();
      btn.disabled = false;
      btn.classList.add('pub-btn-copiado');
      btn.textContent = sucesso;
      setTimeout(() => {
        btn.classList.remove('pub-btn-copiado');
        btn.textContent = original;
      }, 2000);
      return res;
    } catch (err) {
      btn.disabled = false;
      btn.textContent = original;
      throw err;
    }
  }

  let timerRascunho = null;
  async function salvarRascunhoAgora(silencioso = true) {
    if (!registroAtual) return;
    try {
      await api(`/api/ia-service/noticias/registros/${registroAtual.id}/rascunho`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tema: temaAtual,
          modeloId: selModeloCustom?.value ? Number(selModeloCustom.value) : null,
          titulo: pubTitulo.value,
          resumo: resumoDosBlocos(),
          legenda: pubLegenda.value,
          conteudoArte: coletarConteudoArte(),
        }),
      });
      if (!silencioso && !pubStatus.dataset.ocupado) {
        definirStatusPublicacao('💾 Rascunho salvo automaticamente.', 'ok');
      }
    } catch (_) {}
  }

  function agendarSalvamentoRascunho() {
    if (!registroAtual) return;
    if (timerRascunho) clearTimeout(timerRascunho);
    timerRascunho = setTimeout(() => { salvarRascunhoAgora(false); }, 700);
  }

  // Retorno visual nos botões da barra da prévia: carregando (ícone gira), ok (verde + ✓) e erro (vermelho + tremida).
  const ICONE_OK = '<svg class="pub-acao-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const ICONE_ERRO = '<svg class="pub-acao-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 7v6"/><path d="M12 17h.01"/></svg>';
  function estadoBotaoAcao(btn, estado, texto) {
    if (!btn) return;
    if (!btn.dataset.original) btn.dataset.original = btn.innerHTML;
    clearTimeout(btn._voltar);
    btn.classList.remove('carregando', 'ok', 'erro');
    void btn.offsetWidth; // reinicia animações
    if (estado === 'carregando') {
      btn.disabled = true;
      const icone = btn.dataset.original.match(/<svg[\s\S]*?<\/svg>/)?.[0] || '';
      btn.innerHTML = `${icone} ${texto}`;
      btn.classList.add('carregando');
      return;
    }
    btn.disabled = false;
    btn.innerHTML = `${estado === 'ok' ? ICONE_OK : ICONE_ERRO} ${texto}`;
    btn.classList.add(estado);
    btn._voltar = setTimeout(() => {
      btn.classList.remove('ok', 'erro');
      btn.innerHTML = btn.dataset.original;
    }, estado === 'ok' ? 1800 : 2600);
  }

  async function gerarPreviaArte({ manterLegenda = false } = {}) {
    if (!registroAtual) return;
    pubStatus.dataset.ocupado = '1';
    definirStatusPublicacao('Gerando prévia da arte...');
    if (pubLoading) pubLoading.hidden = false;
    if (pubImg) pubImg.hidden = true;
    estadoBotaoAcao(btnAtualizarArte, 'carregando', 'Atualizando...');
    if (btnBaixarPng) btnBaixarPng.disabled = true;
    if (btnAmpliarArte) btnAmpliarArte.disabled = true;
    let deuCerto = false;
    try {
      const data = await api(`/api/ia-service/noticias/registros/${registroAtual.id}/arte`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tema: temaAtual,
          grupo: selGrupo?.value || 'boletim',
          modeloId: selModeloCustom?.value ? Number(selModeloCustom.value) : null,
          conteudoArte: coletarConteudoArte(),
          titulo: pubTitulo.value,
          resumo: resumoDosBlocos(),
        }),
      });
      imagemDataUriAtual = data.imagemDataUri;
      pubImg.src = imagemDataUriAtual;
      pubImg.hidden = false;
      if (pubLoading) pubLoading.hidden = true;
      if (!manterLegenda && data.legendaPadrao && !pubLegenda.value.trim()) pubLegenda.value = data.legendaPadrao;
      if (pubSubtitulo) {
        pubSubtitulo.textContent = `Sistema identificado: ${data.sistema} • Revise a arte e a legenda antes de publicar.`;
      }
      delete pubStatus.dataset.ocupado;
      atualizarStatusContasNaTela();
      salvarRascunhoAgora(true);
      deuCerto = true;
    } catch (err) {
      if (pubLoading) pubLoading.hidden = true;
      if (pubImg) pubImg.hidden = true;
      delete pubStatus.dataset.ocupado;
      definirStatusPublicacao(err.message || 'Erro ao gerar a arte.', true);
    } finally {
      estadoBotaoAcao(btnAtualizarArte, deuCerto ? 'ok' : 'erro', deuCerto ? 'Arte atualizada' : 'Falhou');
      if (btnBaixarPng) btnBaixarPng.disabled = !imagemDataUriAtual;
      if (btnAmpliarArte) btnAmpliarArte.disabled = !imagemDataUriAtual;
      if (deuCerto && pubImg) {
        pubImg.classList.remove('pub-preview-nova');
        void pubImg.offsetWidth; // reinicia a animação
        pubImg.classList.add('pub-preview-nova');
      }
    }
  }

  async function abrirPublicacaoRedes(registro) {
    registroAtual = registro;
    temaAtual = 'claro';
    atualizarBotoesTema();
    ativarSubabaPublicacao('textos');
    try { await carregarGruposArte(); } catch (err) { definirStatusPublicacao(err.message, true); }

    if (tabsBar) tabsBar.hidden = true;
    if (pNoticias) pNoticias.hidden = true;
    if (pFontes) pFontes.hidden = true;
    if (pRedes) pRedes.hidden = true;
    if (pModelos) pModelos.hidden = true;
    if (pEditorModelo) pEditorModelo.hidden = true;
    if (pAvulsa) pAvulsa.hidden = true;
    if (painelPublicar) painelPublicar.hidden = false;
    await preencherSelectModelos(registro.sistema);

    preencherConteudoArte({ grupo: 'boletim', titulo: registro.titulo || '' });
    if (pubAvancado) pubAvancado.open = false;
    pubLegenda.value = montarLegendaLocal(registro);
    if (pubLinkRef) {
      pubLinkRef.replaceChildren();
      if (registro.url && /^https:\/\//i.test(registro.url)) {
        const span = document.createElement('span');
        span.textContent = 'Link oficial incluído na legenda: ';
        const a = document.createElement('a');
        a.href = registro.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = registro.url;
        pubLinkRef.append(span, a);
      }
    }
    pubImg.removeAttribute('src');
    pubImg.hidden = true;
    if (pubLoading) {
      pubLoading.hidden = false;
      const txtLoading = pubLoading.querySelector('span:last-child');
      if (txtLoading) txtLoading.textContent = 'Analisando conteúdo com IA e gerando arte...';
    }
    if (btnBaixarPng) btnBaixarPng.disabled = true;
    if (btnAmpliarArte) btnAmpliarArte.disabled = true;

    if (!configRedesAtual) await carregarRedesSociais();
    if (chkLinkedin) chkLinkedin.checked = !chkLinkedin.disabled;
    if (chkInstagram) chkInstagram.checked = !chkInstagram.disabled;

    window.scrollTo({ top: 0, behavior: 'smooth' });

    try {
      let carregouRascunho = false;
      try {
        const rascResp = await api(`/api/ia-service/noticias/registros/${registro.id}/rascunho`);
        const rasc = rascResp?.rascunho;
        if (rasc && (rasc.resumo || rasc.legenda || rasc.conteudoArte)) {
          temaAtual = rasc.tema === 'escuro' ? 'escuro' : 'claro';
          atualizarBotoesTema();
          if (selModeloCustom && rasc.modelo_id) selModeloCustom.value = String(rasc.modelo_id);
          if (rasc.conteudoArte) {
            preencherConteudoArte(rasc.conteudoArte);
          } else {
            // Rascunho anterior aos grupos: título e resumo em 2 parágrafos.
            const grupoModelo = modeloSelecionado()?.grupo;
            preencherConteudoArte({ grupo: grupoModelo || 'boletim', titulo: rasc.titulo || registro.titulo || '' });
            if (rasc.resumo) preencherBlocosPeloResumo(rasc.resumo);
          }
          if (rasc.legenda) pubLegenda.value = rasc.legenda;
          carregouRascunho = true;
        }
      } catch (_) {}

      if (!carregouRascunho) {
        const prep = await api(`/api/ia-service/noticias/registros/${registro.id}/preparar-post`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ grupo: selGrupo?.value || 'boletim' }),
        });
        aplicarTextosDaIA(prep);
        if (prep.legenda) pubLegenda.value = prep.legenda;
        await salvarRascunhoAgora(true);
      }
    } catch (_) {
      if (CAMPOS_ARTE.bloco1Texto && !CAMPOS_ARTE.bloco1Texto.value) {
        CAMPOS_ARTE.bloco1Texto.value = String(registro.conteudo || '').replace(/\s+/g, ' ').trim().slice(0, 360);
      }
    }

    if (pubLoading) {
      const txtLoading = pubLoading.querySelector('span:last-child');
      if (txtLoading) txtLoading.textContent = 'Gerando arte da notícia...';
    }
    await gerarPreviaArte({ manterLegenda: true });
  }

  function fecharPublicacaoRedes() {
    if (painelPublicar) painelPublicar.hidden = true;
    if (typeof window.ativarAbaNoticias === 'function') window.ativarAbaNoticias('noticias');
  }

  async function publicarAgora(ev) {
    if (!registroAtual) return;
    const redes = [];
    if (chkLinkedin?.checked && !chkLinkedin.disabled) redes.push('linkedin');
    if (chkInstagram?.checked && !chkInstagram.disabled) redes.push('instagram');
    if (!redes.length) {
      definirStatusPublicacao('Selecione ao menos uma rede conectada para publicar.', true);
      return;
    }

    const btnClicado = ev?.currentTarget || btnEnviarRodape;
    pubStatus.dataset.ocupado = '1';
    definirStatusPublicacao('Publicando nas redes selecionadas...');
    if (btnEnviarTopo && btnEnviarTopo !== btnClicado) btnEnviarTopo.disabled = true;
    if (btnEnviarRodape && btnEnviarRodape !== btnClicado) btnEnviarRodape.disabled = true;

    try {
      await executarComAnimacaoBotao(btnClicado, async () => {
        const resp = await api(`/api/ia-service/noticias/registros/${registroAtual.id}/publicar-redes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tema: temaAtual,
            grupo: selGrupo?.value || 'boletim',
            modeloId: selModeloCustom?.value ? Number(selModeloCustom.value) : null,
            conteudoArte: coletarConteudoArte(),
            titulo: pubTitulo.value,
            resumo: resumoDosBlocos(),
            legenda: pubLegenda.value,
            redes,
          }),
        });
        window._noticiasPublicadasMapa = resp.publicadasPorRegistro || window._noticiasPublicadasMapa;
        renderizarHistoricoRedes(resp.historico);
        if (typeof window.redesenharNoticiasCards === 'function') window.redesenharNoticiasCards();

        const resumoEnvio = (resp.resultados || []).map(r =>
          r.ok ? `${r.rede}: publicado` : `${r.rede}: erro (${r.error})`
        ).join(' | ');
        const houveErro = (resp.resultados || []).some(r => !r.ok);
        definirStatusPublicacao(resumoEnvio || 'Processamento concluído.', houveErro ? true : 'ok');
      }, { carregando: 'Publicando...', sucesso: '✔ Publicado!' });
    } catch (err) {
      definirStatusPublicacao(err.message, true);
    } finally {
      delete pubStatus.dataset.ocupado;
      atualizarStatusContasNaTela();
    }
  }

  async function preencherSelectModelos(sistemaNoticia) {
    if (!selModeloCustom) return;
    selModeloCustom.replaceChildren();
    const optPadrao = document.createElement('option');
    optPadrao.value = '';
    optPadrao.textContent = 'Sem modelo (padrão J2A)';
    selModeloCustom.append(optPadrao);
    modelosPorId = new Map();
    try {
      const data = await api('/api/ia-service/noticias/modelos-arte');
      const ehSoft = /softexpert/i.test(String(sistemaNoticia || ''));
      const alvo = ehSoft ? 'SoftExpert Suite' : 'TOTVS Protheus';
      for (const m of (data.modelos || [])) {
        if (!m.ativo) continue;
        if (m.sistema !== 'Ambos' && m.sistema !== alvo) continue;
        modelosPorId.set(Number(m.id), m);
        const opt = document.createElement('option');
        opt.value = String(m.id);
        opt.textContent = m.nome;
        selModeloCustom.append(opt);
      }
    } catch (_) {}
  }

  selModeloCustom?.addEventListener('change', () => {
    // O modelo traz um grupo padrão; o usuário pode trocá-lo depois.
    const modelo = modeloSelecionado();
    if (modelo?.grupo && selGrupo && gruposArte.some(g => g.chave === modelo.grupo)) selGrupo.value = modelo.grupo;
    aplicarPadroesGrupo();
    agendarSalvamentoRascunho();
    gerarPreviaArte({ manterLegenda: true }).catch(err => { pubStatus.textContent = err.message; });
  });

  document.querySelectorAll('.pub-tema-btn[data-tema]').forEach(btn => {
    btn.addEventListener('click', async () => {
      temaAtual = btn.dataset.tema === 'escuro' ? 'escuro' : 'claro';
      atualizarBotoesTema();
      gerarPreviaArte({ manterLegenda: true });
    });
  });

  // Trocar o grupo só muda os padrões (placeholders); textos digitados pelo usuário são mantidos.
  selGrupo?.addEventListener('change', () => {
    aplicarPadroesGrupo();
    if (!registroAtual) return;
    agendarSalvamentoRascunho();
    gerarPreviaArte({ manterLegenda: true });
  });

  chkMostrarSistema?.addEventListener('change', () => {
    chkMostrarSistema.dataset.tocado = '1';
    agendarSalvamentoRascunho();
  });

  document.getElementById('pub-restaurar-padroes')?.addEventListener('click', () => {
    restaurarPadroesGrupo();
    agendarSalvamentoRascunho();
    gerarPreviaArte({ manterLegenda: true });
  });

  document.querySelectorAll('.pub-subtab[data-pub-aba]').forEach(btn => {
    btn.addEventListener('click', () => ativarSubabaPublicacao(btn.dataset.pubAba));
  });

  document.getElementById('pub-resetar-estilos')?.addEventListener('click', () => {
    estilosArte = {};
    renderizarEstilosArte();
    notificarMudancaEstilo(true);
  });

  const zoomDialog = document.getElementById('pub-zoom-dialog');
  const zoomPalco = document.getElementById('pub-zoom-palco');
  const zoomImg = document.getElementById('pub-zoom-img');
  const zoomNivelEl = document.getElementById('pub-zoom-nivel');
  let zoomPercent = null; // null = ajustado à tela

  function atualizarZoomArte() {
    if (!zoomPalco || !zoomImg || !zoomNivelEl) return;
    if (zoomPercent === null) {
      zoomPalco.classList.add('ajustado');
      zoomImg.style.width = '';
      zoomNivelEl.textContent = 'Ajustado';
      return;
    }
    zoomPalco.classList.remove('ajustado');
    zoomImg.style.width = `${Math.round(1080 * (zoomPercent / 100))}px`;
    zoomNivelEl.textContent = `${zoomPercent}%`;
  }

  function abrirZoomArte() {
    if (!imagemDataUriAtual || !zoomDialog || !zoomImg) return;
    zoomImg.src = imagemDataUriAtual;
    zoomPercent = null;
    atualizarZoomArte();
    if (typeof zoomDialog.showModal === 'function') zoomDialog.showModal();
    else zoomDialog.setAttribute('open', '');
  }

  btnAmpliarArte?.addEventListener('click', abrirZoomArte);
  pubImg?.addEventListener('click', abrirZoomArte);
  document.getElementById('pub-zoom-ajustar')?.addEventListener('click', () => {
    zoomPercent = null;
    atualizarZoomArte();
  });
  document.getElementById('pub-zoom-real')?.addEventListener('click', () => {
    zoomPercent = 100;
    atualizarZoomArte();
  });
  document.getElementById('pub-zoom-menos')?.addEventListener('click', () => {
    zoomPercent = Math.max(40, (zoomPercent ?? 80) - 15);
    atualizarZoomArte();
  });
  document.getElementById('pub-zoom-mais')?.addEventListener('click', () => {
    zoomPercent = Math.min(200, (zoomPercent ?? 80) + 15);
    atualizarZoomArte();
  });
  document.getElementById('pub-zoom-fechar')?.addEventListener('click', () => zoomDialog?.close());
  zoomDialog?.addEventListener('click', (ev) => {
    if (ev.target === zoomDialog) zoomDialog.close();
  });

  document.getElementById('pub-btn-guia-layouts')?.addEventListener('click', () => {
    const dialog = document.getElementById('ajuda-dialog');
    const titulo = document.getElementById('ajuda-titulo');
    const corpo = document.getElementById('ajuda-conteudo');
    if (!dialog || !titulo || !corpo) return;
    titulo.textContent = 'Guia rápido: grupos de publicação';
    corpo.replaceChildren();
    const secoes = [
      ['Cada grupo tem um layout próprio, nos temas Claro e Escuro', gruposArte.map(g =>
        `${g.nome}: ${g.descricao} Blocos: "${g.bloco1}" + "${g.bloco2}".`)],
      ['Como editar', [
        'Todos os textos da arte podem ser alterados. Campo vazio usa o padrão do grupo (texto em cinza).',
        'Bloco 2 e Destaque vazios somem da arte.',
        'Trocar o grupo mantém o que você digitou e só muda os padrões.',
        '"Gerar textos com IA" reescreve título, destaque e blocos para o grupo escolhido.',
      ]],
    ];
    for (const [subtitulo, itens] of secoes) {
      const h = document.createElement('h3');
      h.textContent = subtitulo;
      corpo.append(h);
      const ul = document.createElement('ul');
      ul.style.cssText = 'margin:6px 0 12px 18px;padding:0;line-height:1.5';
      for (const item of itens) {
        const li = document.createElement('li');
        li.textContent = item;
        ul.append(li);
      }
      corpo.append(ul);
    }
    dialog.showModal();
  });

  document.getElementById('pub-voltar')?.addEventListener('click', fecharPublicacaoRedes);
  document.getElementById('pub-cancelar')?.addEventListener('click', fecharPublicacaoRedes);
  btnAtualizarArte?.addEventListener('click', () => {
    gerarPreviaArte({ manterLegenda: true });
  });

  btnBaixarPng?.addEventListener('click', async () => {
    if (!imagemDataUriAtual || !registroAtual) {
      definirStatusPublicacao('A arte ainda não foi gerada. Clique em "Atualizar".', true);
      estadoBotaoAcao(btnBaixarPng, 'erro', 'Gere a arte antes');
      return;
    }
    estadoBotaoAcao(btnBaixarPng, 'carregando', 'Baixando...');
    try {
      const resp = await fetch(imagemDataUriAtual);
      const blob = await resp.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = `j2a-noticia-${registroAtual.id}-${temaAtual}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
      definirStatusPublicacao('Download da imagem PNG iniciado.');
      estadoBotaoAcao(btnBaixarPng, 'ok', 'Baixado');
    } catch (_) {
      definirStatusPublicacao('Não foi possível baixar a imagem PNG.', true);
      estadoBotaoAcao(btnBaixarPng, 'erro', 'Falhou');
    }
  });

  async function copiarLegendaHandler(ev) {
    // Guardar o botão ANTES do await: depois dele ev.currentTarget já é null.
    const btn = ev?.currentTarget || null;
    const texto = pubLegenda.value || '';
    if (!texto.trim()) {
      definirStatusPublicacao('Não há texto na legenda para copiar.', true);
      estadoBotaoAcao(btn, 'erro', 'Legenda vazia');
      return;
    }
    let copiou = false;
    try {
      await navigator.clipboard.writeText(texto);
      copiou = true;
    } catch (_) {
      try {
        pubLegenda.focus();
        pubLegenda.select();
        copiou = document.execCommand('copy');
      } catch (__) {
        copiou = false;
      }
    }
    if (copiou) {
      definirStatusPublicacao('✔ Texto da legenda copiado para a área de transferência.', 'ok');
      estadoBotaoAcao(btn, 'ok', 'Copiado!');
    } else {
      definirStatusPublicacao('Não foi possível copiar automaticamente; selecione o texto e pressione Ctrl+C.', true);
      estadoBotaoAcao(btn, 'erro', 'Não copiou');
    }
  }

  for (const el of Object.values(CAMPOS_ARTE)) el?.addEventListener('input', agendarSalvamentoRascunho);
  pubLegenda?.addEventListener('input', agendarSalvamentoRascunho);

  btnMarcarPublicada?.addEventListener('click', async () => {
    if (!registroAtual || btnMarcarPublicada.disabled) return;
    pubStatus.dataset.ocupado = '1';
    definirStatusPublicacao('Registrando publicação no histórico...');
    try {
      await executarComAnimacaoBotao(btnMarcarPublicada, async () => {
        const resp = await api(`/api/ia-service/noticias/registros/${registroAtual.id}/publicar-manual`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tema: temaAtual,
            modeloId: selModeloCustom?.value ? Number(selModeloCustom.value) : null,
            titulo: pubTitulo.value,
            resumo: resumoDosBlocos(),
            legenda: pubLegenda.value,
            conteudoArte: coletarConteudoArte(),
            rede: 'manual',
          }),
        });
        window._noticiasPublicadasMapa = resp.publicadasPorRegistro || window._noticiasPublicadasMapa;
        renderizarHistoricoRedes(resp.historico);
        if (typeof window.redesenharNoticiasCards === 'function') window.redesenharNoticiasCards();
        definirStatusPublicacao('✔ Publicação registrada no histórico e salva com sucesso.', 'ok');
      }, { carregando: 'Registrando...', sucesso: '✔ Registrada!' });
    } catch (err) {
      definirStatusPublicacao(err.message || 'Erro ao registrar publicação.', true);
    } finally {
      delete pubStatus.dataset.ocupado;
    }
  });

  document.getElementById('pub-copiar-legenda')?.addEventListener('click', copiarLegendaHandler);
  document.querySelectorAll('.pub-copiar-legenda').forEach(btn => btn.addEventListener('click', copiarLegendaHandler));

  btnResumirIa?.addEventListener('click', async () => {
    if (!registroAtual || btnResumirIa.disabled) return;
    btnResumirIa.disabled = true;
    btnResumirIa.replaceChildren();
    const spin = document.createElement('span');
    spin.className = 'pub-spinner-sm';
    btnResumirIa.append(spin, 'Gerando textos...');
    pubStatus.dataset.ocupado = '1';
    definirStatusPublicacao('Analisando notícia com IA...');
    try {
      const r = await api(`/api/ia-service/noticias/registros/${registroAtual.id}/resumir-card`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grupo: selGrupo?.value || 'boletim' }),
      });
      aplicarTextosDaIA(r);
      await gerarPreviaArte({ manterLegenda: true });
    } catch (err) {
      definirStatusPublicacao(err.message || 'Não foi possível gerar os textos com IA.', true);
    } finally {
      delete pubStatus.dataset.ocupado;
      btnResumirIa.disabled = false;
      btnResumirIa.textContent = '✨ Gerar textos com IA';
    }
  });

  btnReescreverIa?.addEventListener('click', async () => {
    if (!registroAtual || btnReescreverIa.disabled) return;
    btnReescreverIa.disabled = true;
    btnReescreverIa.replaceChildren();
    const spin = document.createElement('span');
    spin.className = 'pub-spinner-sm';
    btnReescreverIa.append(spin, 'Reescrevendo com IA...');
    pubStatus.dataset.ocupado = '1';
    definirStatusPublicacao('Reescrevendo legenda com IA...');
    try {
      const r = await api(`/api/ia-service/noticias/registros/${registroAtual.id}/reescrever-legenda`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ legenda: pubLegenda.value }),
      });
      pubLegenda.value = r.legenda;
      definirStatusPublicacao('✔ Legenda atualizada pela IA.', 'ok');
      salvarRascunhoAgora(true);
    } catch (err) {
      definirStatusPublicacao(err.message || 'Não foi possível reescrever com IA.', true);
    } finally {
      delete pubStatus.dataset.ocupado;
      btnReescreverIa.disabled = false;
      btnReescreverIa.textContent = '✨ Reescrever com IA';
    }
  });

  btnEnviarTopo?.addEventListener('click', publicarAgora);
  btnEnviarRodape?.addEventListener('click', publicarAgora);

  formIg?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = formIg.querySelector('button[type="submit"]');
    try {
      await executarComAnimacaoBotao(btn, async () => {
        const r = await api('/api/ia-service/noticias/redes/instagram', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            instagramBusinessId: formIg.instagramBusinessId.value,
            instagramAccessToken: formIg.instagramAccessToken.value,
            urlPublicaBase: formIg.urlPublicaBase.value,
          }),
        });
        configRedesAtual = r.config;
        preencherFormularioRedes(r.config);
        if (mensagem) mensagem.textContent = 'Configuração do Instagram salva.';
      }, { carregando: 'Salvando...', sucesso: '✔ Salvo!' });
    } catch (err) {
      if (mensagem) mensagem.textContent = err.message;
    }
  });

  document.getElementById('btn-testar-instagram')?.addEventListener('click', async (ev) => {
    try {
      await executarComAnimacaoBotao(ev.currentTarget, async () => {
        const r = await api('/api/ia-service/noticias/redes/instagram/testar', { method: 'POST' });
        configRedesAtual = r.config;
        preencherFormularioRedes(r.config);
        if (mensagem) mensagem.textContent = `Instagram conectado com sucesso: @${r.username || r.name || r.id}`;
      }, { carregando: 'Testando...', sucesso: '✔ Conectado!' });
    } catch (err) {
      if (mensagem) mensagem.textContent = err.message;
    }
  });

  formLi?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = formLi.querySelector('button[type="submit"]');
    try {
      await executarComAnimacaoBotao(btn, async () => {
        const r = await api('/api/ia-service/noticias/redes/linkedin', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            linkedinClientId: formLi.linkedinClientId.value,
            linkedinClientSecret: formLi.linkedinClientSecret.value,
            linkedinOrganizationUrn: formLi.linkedinOrganizationUrn.value,
            linkedinNomePagina: formLi.linkedinNomePagina.value,
          }),
        });
        configRedesAtual = r.config;
        preencherFormularioRedes(r.config);
        if (mensagem) mensagem.textContent = 'Configuração do LinkedIn salva.';
      }, { carregando: 'Salvando...', sucesso: '✔ Salvo!' });
    } catch (err) {
      if (mensagem) mensagem.textContent = err.message;
    }
  });

  document.getElementById('btn-autorizar-linkedin')?.addEventListener('click', async (ev) => {
    try {
      await executarComAnimacaoBotao(ev.currentTarget, async () => {
        const r = await api('/api/ia-service/noticias/redes/linkedin/autorizar');
        const popup = window.open(r.authUrl, 'linkedin_oauth', 'width=620,height=720,noopener=no');
        if (!popup) (window.top || window).location.href = r.authUrl;
      }, { carregando: 'Abrindo...', sucesso: '✔ Aberto!' });
    } catch (err) {
      if (mensagem) mensagem.textContent = err.message;
    }
  });

  window.addEventListener('message', (ev) => {
    if (ev.origin !== window.location.origin) return;
    if (ev.data?.tipo !== 'linkedin-oauth-concluido') return;
    carregarRedesSociais();
    if (mensagem) mensagem.textContent = ev.data.erro || 'LinkedIn autorizado com sucesso!';
  });

  document.getElementById('btn-atualizar-historico-redes')?.addEventListener('click', (ev) => {
    executarComAnimacaoBotao(ev.currentTarget, carregarRedesSociais, { carregando: 'Atualizando...', sucesso: '✔ Atualizado!' }).catch(() => {});
  });

  function abrirNoticiaAvulsa() {
    if (tabsBar) tabsBar.hidden = true;
    if (pNoticias) pNoticias.hidden = true;
    if (pFontes) pFontes.hidden = true;
    if (pRedes) pRedes.hidden = true;
    if (pModelos) pModelos.hidden = true;
    if (pEditorModelo) pEditorModelo.hidden = true;
    if (painelPublicar) painelPublicar.hidden = true;
    if (pAvulsa) pAvulsa.hidden = false;
    formAvulsa?.reset();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function fecharNoticiaAvulsa() {
    if (pAvulsa) pAvulsa.hidden = true;
    if (typeof window.ativarAbaNoticias === 'function') window.ativarAbaNoticias('noticias');
  }

  document.getElementById('btn-noticia-avulsa')?.addEventListener('click', abrirNoticiaAvulsa);
  document.getElementById('avulsa-voltar')?.addEventListener('click', fecharNoticiaAvulsa);
  document.getElementById('avulsa-cancelar')?.addEventListener('click', fecharNoticiaAvulsa);

  formAvulsa?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = document.getElementById('avulsa-continuar');
    try {
      await executarComAnimacaoBotao(btn, async () => {
        const resp = await api('/api/ia-service/noticias/registros/avulso', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sistema: formAvulsa.sistema.value,
            titulo: formAvulsa.titulo.value,
            url: formAvulsa.url.value,
            conteudo: formAvulsa.conteudo.value,
          }),
        });
        await abrirPublicacaoRedes(resp.registro);
      }, { carregando: 'Preparando...', sucesso: '✔ Pronta!' });
    } catch (err) {
      if (mensagem) mensagem.textContent = err.message;
    }
  });

  window.abrirPublicacaoRedes = abrirPublicacaoRedes;
  window.carregarRedesSociais = carregarRedesSociais;

  const params = new URLSearchParams(window.location.search);
  if (params.get('aba') === 'redes') {
    const ok = params.get('linkedin') === 'ok';
    const erroLi = params.get('linkedinErro');
    if ((ok || erroLi) && window.opener && !window.opener.closed) {
      try {
        window.opener.postMessage({ tipo: 'linkedin-oauth-concluido', ok, erro: erroLi || '' }, window.location.origin);
        window.close();
      } catch (_) {}
    }
    if (typeof window.ativarAbaNoticias === 'function') window.ativarAbaNoticias('redes');
    if (ok && mensagem) mensagem.textContent = 'LinkedIn autorizado com sucesso!';
    if (erroLi && mensagem) mensagem.textContent = erroLi;
  } else {
    carregarRedesSociais();
  }
})();
