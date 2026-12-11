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
  const selPerfilPost = document.getElementById('pub-perfil-post');
  const selEstiloVisual = document.getElementById('pub-estilo-visual');

  const pubSubtitulo = document.getElementById('pub-subtitulo-cabecalho');
  const pubImg = document.getElementById('pub-preview-img');
  const pubLoading = document.getElementById('pub-preview-loading');
  const pubChamada = document.getElementById('pub-input-chamada');
  const pubTitulo = document.getElementById('pub-input-titulo');
  const pubResumo = document.getElementById('pub-input-resumo');
  const pubLegenda = document.getElementById('pub-input-legenda');
  const pubRodapeTitulo = document.getElementById('pub-input-rodape-titulo');
  const pubRodapeTexto = document.getElementById('pub-input-rodape-texto');
  const pubLinkRef = document.getElementById('pub-link-ref');
  const pubStatus = document.getElementById('pub-status-msg');
  const btnResumirIa = document.getElementById('pub-resumir-ia');
  const btnReescreverIa = document.getElementById('pub-reescrever-ia');
  const btnAtualizarArte = document.getElementById('pub-atualizar-arte');
  const btnBaixarPng = document.getElementById('pub-baixar-png');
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
  let estiloAtual = 'editorial';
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

  const PARES_TEMA_LAYOUT = {
    'editorial-evolution': { claro: 'editorial-evolution', escuro: 'digital-forward', familia: 'editorial-evolution' },
    'digital-forward': { claro: 'editorial-evolution', escuro: 'digital-forward', familia: 'editorial-evolution' },
    'evolution-roadmap': { claro: 'evolution-roadmap', escuro: 'digital-workspace', familia: 'evolution-roadmap' },
    'digital-workspace': { claro: 'evolution-roadmap', escuro: 'digital-workspace', familia: 'evolution-roadmap' },
    'compliance-alert': { claro: 'compliance-alert', escuro: 'red-alert-premium', familia: 'compliance-alert' },
    'red-alert-premium': { claro: 'compliance-alert', escuro: 'red-alert-premium', familia: 'compliance-alert' },
    'insight-spotlight': { claro: 'insight-spotlight', escuro: 'insight-spotlight-dark', familia: 'insight-spotlight' },
    'insight-spotlight-dark': { claro: 'insight-spotlight', escuro: 'insight-spotlight-dark', familia: 'insight-spotlight' },
  };

  const DESCRICOES_ESTILO = {
    'editorial': 'Versátil para o dia a dia: adapta a cor e os blocos 01/02 conforme a categoria.',
    'editorial-evolution': 'Visual executivo limpo em 2 blocos; ótimo para novidades de versão e melhorias.',
    'evolution-roadmap': 'Cards em 2 colunas lado a lado; ideal para migração de versão e passo a passo.',
    'compliance-alert': 'Destaque forte em vermelho; use para prazos legais, obrigatoriedades e alertas.',
    'insight-spotlight': 'Visual moderno (violeta/ciano) feito para dúvidas práticas, dicas e curiosidades.',
    'classico': 'Cartão único sem divisão 01/02; bom para recados curtos e comunicados diretos.',
  };

  const DESCRICOES_PERFIL = {
    'boletim': 'Blocos: "O que você precisa saber" + "Na prática" (padrão técnico/legal).',
    'curiosidade': 'Blocos: "Contexto / A dúvida" + "Como funciona na prática" (didático).',
    'migracao': 'Blocos: "Novidades e requisitos" + "Como preparar o ambiente".',
    'marketing': 'Blocos: "O que há de novo" + "Ganho para sua operação" (foco em valor).',
    'urgente': 'Blocos: "Impacto na operação" + "Ações necessárias" (tom de urgência).',
  };

  const pubEstiloAjuda = document.getElementById('pub-estilo-ajuda');
  const pubPerfilAjuda = document.getElementById('pub-perfil-ajuda');

  function atualizarDicasCombos() {
    const familia = PARES_TEMA_LAYOUT[estiloAtual]?.familia || estiloAtual;
    if (pubEstiloAjuda) pubEstiloAjuda.textContent = DESCRICOES_ESTILO[familia] || '';
    if (pubPerfilAjuda) pubPerfilAjuda.textContent = DESCRICOES_PERFIL[selPerfilPost?.value || 'boletim'] || '';
  }

  function atualizarBotoesTema() {
    document.querySelectorAll('.pub-tema-btn[data-tema]').forEach(btn => {
      btn.classList.toggle('ativo', btn.dataset.tema === temaAtual);
    });
    if (selEstiloVisual) {
      selEstiloVisual.value = PARES_TEMA_LAYOUT[estiloAtual]?.familia || estiloAtual;
    }
    atualizarDicasCombos();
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
          resumo: pubResumo.value,
          legenda: pubLegenda.value,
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

  async function gerarPreviaArte({ manterLegenda = false } = {}) {
    if (!registroAtual) return;
    pubStatus.dataset.ocupado = '1';
    definirStatusPublicacao('Gerando prévia da arte...');
    if (pubLoading) pubLoading.hidden = false;
    if (pubImg) pubImg.hidden = true;
    if (btnAtualizarArte) {
      btnAtualizarArte.disabled = true;
      btnAtualizarArte.replaceChildren();
      const spin = document.createElement('span');
      spin.className = 'pub-spinner-sm';
      btnAtualizarArte.append(spin, 'Atualizando...');
    }
    if (btnBaixarPng) btnBaixarPng.disabled = true;
    try {
      const data = await api(`/api/ia-service/noticias/registros/${registroAtual.id}/arte`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tema: temaAtual,
          estilo: estiloAtual,
          perfilPost: selPerfilPost?.value || 'boletim',
          modeloId: selModeloCustom?.value ? Number(selModeloCustom.value) : null,
          chamada: pubChamada?.value || '',
          rodapeTitulo: pubRodapeTitulo?.value || '',
          rodapeTexto: pubRodapeTexto?.value || '',
          titulo: pubTitulo.value,
          resumo: pubResumo.value,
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
    } catch (err) {
      if (pubLoading) pubLoading.hidden = true;
      if (pubImg) pubImg.hidden = true;
      delete pubStatus.dataset.ocupado;
      definirStatusPublicacao(err.message || 'Erro ao gerar a arte.', true);
    } finally {
      if (btnAtualizarArte) {
        btnAtualizarArte.disabled = false;
        btnAtualizarArte.textContent = '↻ Atualizar arte';
      }
      if (btnBaixarPng) btnBaixarPng.disabled = !imagemDataUriAtual;
    }
  }

  async function abrirPublicacaoRedes(registro) {
    registroAtual = registro;
    temaAtual = 'claro';
    estiloAtual = 'editorial';
    if (selPerfilPost) selPerfilPost.value = 'boletim';
    atualizarBotoesTema();

    if (tabsBar) tabsBar.hidden = true;
    if (pNoticias) pNoticias.hidden = true;
    if (pFontes) pFontes.hidden = true;
    if (pRedes) pRedes.hidden = true;
    if (pModelos) pModelos.hidden = true;
    if (pEditorModelo) pEditorModelo.hidden = true;
    if (pAvulsa) pAvulsa.hidden = true;
    if (painelPublicar) painelPublicar.hidden = false;
    await preencherSelectModelos(registro.sistema);

    if (pubChamada) pubChamada.value = '';
    if (pubRodapeTitulo) pubRodapeTitulo.value = '';
    if (pubRodapeTexto) pubRodapeTexto.value = '';
    pubTitulo.value = registro.titulo || '';
    pubResumo.value = '';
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

    if (!configRedesAtual) await carregarRedesSociais();
    if (chkLinkedin) chkLinkedin.checked = !chkLinkedin.disabled;
    if (chkInstagram) chkInstagram.checked = !chkInstagram.disabled;

    window.scrollTo({ top: 0, behavior: 'smooth' });

    try {
      let carregouRascunho = false;
      try {
        const rascResp = await api(`/api/ia-service/noticias/registros/${registro.id}/rascunho`);
        const rasc = rascResp?.rascunho;
        if (rasc && (rasc.resumo || rasc.legenda)) {
          temaAtual = rasc.tema === 'escuro' ? 'escuro' : 'claro';
          atualizarBotoesTema();
          if (selModeloCustom && rasc.modelo_id) selModeloCustom.value = String(rasc.modelo_id);
          if (rasc.titulo) pubTitulo.value = rasc.titulo;
          if (rasc.resumo) pubResumo.value = rasc.resumo;
          if (rasc.legenda) pubLegenda.value = rasc.legenda;
          carregouRascunho = true;
        }
      } catch (_) {}

      if (!carregouRascunho) {
        const prep = await api(`/api/ia-service/noticias/registros/${registro.id}/preparar-post`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ perfilPost: selPerfilPost?.value || 'boletim' }),
        });
        if (prep.tituloCard) pubTitulo.value = prep.tituloCard;
        if (prep.resumoCard) pubResumo.value = prep.resumoCard;
        if (prep.legenda) pubLegenda.value = prep.legenda;
        await salvarRascunhoAgora(true);
      }
    } catch (_) {
      pubResumo.value = String(registro.conteudo || '').replace(/\s+/g, ' ').trim().slice(0, 360);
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
            estilo: estiloAtual,
            perfilPost: selPerfilPost?.value || 'boletim',
            modeloId: selModeloCustom?.value ? Number(selModeloCustom.value) : null,
            chamada: pubChamada?.value || '',
            rodapeTitulo: pubRodapeTitulo?.value || '',
            rodapeTexto: pubRodapeTexto?.value || '',
            titulo: pubTitulo.value,
            resumo: pubResumo.value,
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
    optPadrao.textContent = 'Usar layout padrão (Claro/Escuro)';
    selModeloCustom.append(optPadrao);
    try {
      const data = await api('/api/ia-service/noticias/modelos-arte');
      const ehSoft = /softexpert/i.test(String(sistemaNoticia || ''));
      const alvo = ehSoft ? 'SoftExpert Suite' : 'TOTVS Protheus';
      for (const m of (data.modelos || [])) {
        if (!m.ativo) continue;
        if (m.sistema !== 'Ambos' && m.sistema !== alvo) continue;
        const opt = document.createElement('option');
        opt.value = String(m.id);
        opt.textContent = `${m.nome} (${m.temaBase === 'escuro' ? 'Escuro' : 'Claro'})`;
        selModeloCustom.append(opt);
      }
    } catch (_) {}
  }

  selModeloCustom?.addEventListener('change', () => {
    gerarPreviaArte({ manterLegenda: true }).catch(err => { pubStatus.textContent = err.message; });
  });

  document.querySelectorAll('.pub-tema-btn[data-tema]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (selModeloCustom) selModeloCustom.value = '';
      temaAtual = btn.dataset.tema === 'escuro' ? 'escuro' : 'claro';
      if (PARES_TEMA_LAYOUT[estiloAtual]) {
        estiloAtual = PARES_TEMA_LAYOUT[estiloAtual][temaAtual];
      }
      atualizarBotoesTema();
      gerarPreviaArte({ manterLegenda: true });
    });
  });

  selEstiloVisual?.addEventListener('change', () => {
    if (selModeloCustom) selModeloCustom.value = '';
    const familia = selEstiloVisual.value || 'editorial';
    estiloAtual = PARES_TEMA_LAYOUT[familia]?.[temaAtual] || familia;
    atualizarBotoesTema();
    gerarPreviaArte({ manterLegenda: true });
  });

  document.getElementById('pub-btn-guia-layouts')?.addEventListener('click', () => {
    const dialog = document.getElementById('ajuda-dialog');
    const titulo = document.getElementById('ajuda-titulo');
    const corpo = document.getElementById('ajuda-conteudo');
    if (!dialog || !titulo || !corpo) return;
    titulo.textContent = 'Guia rápido: Layouts e Categorias';
    corpo.replaceChildren();
    const secoes = [
      ['Layouts visuais (use os botões Claro/Escuro no topo para alternar o fundo)', [
        'Boletim Editorial (01/02): padrão versátil; muda cores e estrutura conforme a categoria.',
        'Lista Executiva: visual limpo em 2 blocos, ótimo para novidades e melhorias.',
        'Roadmap em Cards: 2 colunas lado a lado, ideal para migração de versão e etapas.',
        'Alerta Crítico (Vermelho): destaque forte para prazos obrigatórios e comunicados urgentes.',
        'Bento Curiosidade & Dúvida: visual violeta/ciano pensado para dúvidas práticas e curiosidades.',
        'Cartão Simples: apenas 1 bloco de texto, bom para recados curtos e diretos.',
      ]],
      ['Categorias do post (definem os títulos dos blocos e o foco da IA)', [
        'Boletim Técnico / Legal: "O que você precisa saber" + "Na prática".',
        'Curiosidades & Dúvidas: "Contexto / A dúvida" + "Como funciona na prática".',
        'Atualização / Migração: "Novidades e requisitos" + "Como preparar o ambiente".',
        'Marketing & Produto: "O que há de novo" + "Ganho para sua operação".',
        'Comunicado Importante / Prazo: "Impacto na operação" + "Ações necessárias".',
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

  selPerfilPost?.addEventListener('change', async () => {
    atualizarDicasCombos();
    if (!registroAtual) return;
    pubStatus.dataset.ocupado = '1';
    definirStatusPublicacao('Adaptando resumo e legenda com IA para a categoria...');
    if (pubLoading) pubLoading.hidden = false;
    if (pubImg) pubImg.hidden = true;
    try {
      const prep = await api(`/api/ia-service/noticias/registros/${registroAtual.id}/preparar-post`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ perfilPost: selPerfilPost.value }),
      });
      if (prep.resumoCard) pubResumo.value = prep.resumoCard;
      if (prep.legenda) pubLegenda.value = prep.legenda;
    } catch (_) {}
    delete pubStatus.dataset.ocupado;
    await gerarPreviaArte({ manterLegenda: true });
  });

  document.getElementById('pub-voltar')?.addEventListener('click', fecharPublicacaoRedes);
  document.getElementById('pub-cancelar')?.addEventListener('click', fecharPublicacaoRedes);
  btnAtualizarArte?.addEventListener('click', () => {
    gerarPreviaArte({ manterLegenda: true });
  });

  btnBaixarPng?.addEventListener('click', async () => {
    if (!imagemDataUriAtual || !registroAtual) {
      definirStatusPublicacao('A arte ainda não foi gerada. Clique em "Atualizar arte".', true);
      return;
    }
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
    } catch (_) {
      definirStatusPublicacao('Não foi possível baixar a imagem PNG.', true);
    }
  });

  async function copiarLegendaHandler(ev) {
    const texto = pubLegenda.value || '';
    if (!texto.trim()) {
      definirStatusPublicacao('Não há texto na legenda para copiar.', true);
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
      const btn = ev?.currentTarget;
      if (btn) {
        const original = btn.textContent;
        btn.classList.add('pub-btn-copiado');
        btn.textContent = '✔ Copiado!';
        setTimeout(() => {
          btn.classList.remove('pub-btn-copiado');
          btn.textContent = original;
        }, 2000);
      }
    } else {
      definirStatusPublicacao('Não foi possível copiar automaticamente; selecione o texto e pressione Ctrl+C.', true);
    }
  }

  pubTitulo?.addEventListener('input', agendarSalvamentoRascunho);
  pubResumo?.addEventListener('input', agendarSalvamentoRascunho);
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
            resumo: pubResumo.value,
            legenda: pubLegenda.value,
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
    btnResumirIa.append(spin, 'Gerando resumo...');
    pubStatus.dataset.ocupado = '1';
    definirStatusPublicacao('Analisando notícia com IA...');
    try {
      const r = await api(`/api/ia-service/noticias/registros/${registroAtual.id}/resumir-card`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ perfilPost: selPerfilPost?.value || 'boletim' }),
      });
      pubResumo.value = r.resumoCard;
      await gerarPreviaArte({ manterLegenda: true });
    } catch (err) {
      definirStatusPublicacao(err.message || 'Não foi possível gerar o resumo com IA.', true);
    } finally {
      delete pubStatus.dataset.ocupado;
      btnResumirIa.disabled = false;
      btnResumirIa.textContent = '✨ Gerar resumo com IA';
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
