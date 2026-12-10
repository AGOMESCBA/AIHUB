// IA Talk — utilidades visuais comuns a todas as telas. Sem framework.
//   TalkUI.esc(texto)                          escapa HTML (use SEMPRE ao montar innerHTML)
//   TalkUI.estado(el, 'carregando'|'vazio'|'erro'|'sem_permissao', { titulo, texto, acao })
//   TalkUI.estadoDoErro(el, err, aoTentarDeNovo)   escolhe erro/sem_permissao pelo ErroApi
//   TalkUI.pill(estado)                        HTML do pill de um estado de canal/mensagem/entrega
//   TalkUI.dataHora(iso) / TalkUI.relativo(iso)
//   TalkUI.toast(texto, 'ok'|'erro'|'info')
//   TalkUI.errosNoFormulario(form, err)        marca os campos de err.campos (name="...")
//   TalkUI.limparErros(form)
//   TalkUI.abas(container)                     liga botões [role=tab] aos painéis
//   TalkUI.registrarAjuda(mapa) / TalkUI.botaoAjuda(chave)   botão (?) de ajuda por campo
(function () {
  // Tema antes de pintar (mesmo mecanismo do IAHub: data-theme="dark" no <html>).
  try { if (localStorage.getItem('talk_tema') === 'dark') document.documentElement.setAttribute('data-theme', 'dark'); } catch (_) { /* sem localStorage */ }

  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  const ICONES = {
    carregando: '',
    vazio: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9"/><path d="M3 15h5l2 3h4l2-3h5v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
    erro: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5h.01"/></svg>',
    sem_permissao: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
  };
  const TEXTOS = {
    carregando: { titulo: 'Carregando…', texto: '' },
    vazio: { titulo: 'Nada por aqui ainda', texto: '' },
    erro: { titulo: 'Não foi possível carregar', texto: 'Confira a conexão e tente de novo.' },
    sem_permissao: { titulo: 'Sem permissão', texto: 'Você não tem acesso a esta rotina. Fale com o administrador da empresa.' },
  };

  // acao: { rotulo, aoClicar }
  function estado(el, tipo, { titulo, texto, acao } = {}) {
    if (!el) return;
    const t = { ...TEXTOS[tipo], ...(titulo !== undefined ? { titulo } : {}), ...(texto !== undefined ? { texto } : {}) };
    el.hidden = false;
    el.innerHTML = `<div class="tlk-estado tlk-estado--${tipo}" role="${tipo === 'erro' ? 'alert' : 'status'}" aria-live="polite">
      ${tipo === 'carregando' ? '<div class="tlk-girando" aria-hidden="true"></div>' : `<div class="tlk-estado-icone" aria-hidden="true">${ICONES[tipo]}</div>`}
      <div class="tlk-estado-titulo">${esc(t.titulo)}</div>
      ${t.texto ? `<div class="tlk-estado-texto">${esc(t.texto)}</div>` : ''}
      ${acao ? `<button class="btn btn-primary" type="button">${esc(acao.rotulo)}</button>` : ''}
    </div>`;
    if (acao) el.querySelector('button').addEventListener('click', acao.aoClicar);
  }

  function estadoDoErro(el, err, aoTentarDeNovo) {
    if (err?.status === 403) return estado(el, 'sem_permissao', { texto: err.message });
    return estado(el, 'erro', { texto: err?.message, acao: aoTentarDeNovo ? { rotulo: 'Tentar de novo', aoClicar: aoTentarDeNovo } : undefined });
  }

  // Vocabulário único de estados → rótulo e cor (docs/contratos.md §Estados).
  const PILLS = {
    // canal
    conectado: ['Conectado', 'ok'], iniciando: ['Iniciando', 'info'], qr_pendente: ['QR pendente', 'aviso'],
    reconectando: ['Reconectando', 'aviso'], desconectado: ['Desconectado', 'erro'], parado: ['Parado', 'neutro'],
    // mensagem
    aceita: ['Aceita', 'neutro'], aguardando: ['Aguardando canal', 'aviso'], encaminhada: ['Encaminhada', 'info'],
    enviada: ['Enviada', 'info'], entregue: ['Entregue', 'ok'], lida: ['Lida', 'ok'], falhou: ['Falhou', 'erro'],
    desconhecida: ['Resultado desconhecido', 'erro'], recebida: ['Recebida', 'info'],
    // entrega de webhook
    pendente: ['Pendente', 'aviso'], falhando: ['Falhando', 'erro'], esgotado: ['Esgotado', 'erro'],
    // cadastro
    ativa: ['Ativa', 'ok'], inativa: ['Inativa', 'neutro'], ativo: ['Ativo', 'ok'], inativo: ['Inativo', 'neutro'],
    erro: ['Erro', 'erro'],
  };
  // 'entregue' aparece em mensagem e em webhook com o mesmo rótulo.
  function pill(valor) {
    const [rotulo, cor] = PILLS[valor] || [valor || '—', 'neutro'];
    return `<span class="tlk-pill tlk-pill--${cor}">${esc(rotulo)}</span>`;
  }

  const FMT_DATA_HORA = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const dataHora = (iso) => (iso ? FMT_DATA_HORA.format(new Date(iso)) : '—');
  function relativo(iso) {
    if (!iso) return '—';
    const seg = Math.round((Date.now() - Date.parse(iso)) / 1000);
    if (seg < 60) return 'agora';
    if (seg < 3600) return `há ${Math.floor(seg / 60)} min`;
    if (seg < 86400) return `há ${Math.floor(seg / 3600)} h`;
    return dataHora(iso);
  }

  function toast(texto, tipo = 'info', duracaoMs = 4200) {
    let caixa = document.querySelector('.tlk-toasts');
    if (!caixa) {
      caixa = document.createElement('div');
      caixa.className = 'tlk-toasts';
      caixa.setAttribute('aria-live', 'polite');
      document.body.appendChild(caixa);
    }
    const t = document.createElement('div');
    t.className = `tlk-toast tlk-toast--${tipo}`;
    t.setAttribute('role', tipo === 'erro' ? 'alert' : 'status');
    t.textContent = texto;
    caixa.appendChild(t);
    setTimeout(() => t.remove(), duracaoMs);
  }

  function limparErros(form) {
    form.querySelectorAll('.tlk-campo.com-erro').forEach(c => c.classList.remove('com-erro'));
    form.querySelectorAll('.tlk-campo-erro').forEach(e => e.remove());
    form.querySelectorAll('[aria-invalid]').forEach(e => e.removeAttribute('aria-invalid'));
  }

  // Devolve true se marcou algum campo; o primeiro campo com erro recebe foco.
  function errosNoFormulario(form, err) {
    limparErros(form);
    if (!err?.campos) return false;
    let primeiro = null;
    for (const [nome, mensagem] of Object.entries(err.campos)) {
      const campo = form.querySelector(`[name="${CSS.escape(nome)}"]`);
      if (!campo) continue;
      const caixa = campo.closest('.tlk-campo');
      caixa?.classList.add('com-erro');
      campo.setAttribute('aria-invalid', 'true');
      const msg = document.createElement('div');
      msg.className = 'tlk-campo-erro';
      msg.id = `erro-${nome}`;
      msg.textContent = mensagem;
      campo.setAttribute('aria-describedby', msg.id);
      (caixa || campo.parentElement).appendChild(msg);
      primeiro ||= campo;
    }
    primeiro?.focus();
    return !!primeiro;
  }

  function abas(container) {
    const botoes = [...container.querySelectorAll('[role="tab"]')];
    const ativar = (b) => {
      botoes.forEach(x => {
        const sel = x === b;
        x.setAttribute('aria-selected', String(sel));
        x.tabIndex = sel ? 0 : -1;
        document.getElementById(x.getAttribute('aria-controls')).hidden = !sel;
      });
    };
    botoes.forEach((b, i) => {
      b.addEventListener('click', () => ativar(b));
      b.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        const prox = botoes[(i + (e.key === 'ArrowRight' ? 1 : botoes.length - 1)) % botoes.length];
        prox.focus();
        ativar(prox);
      });
    });
    if (botoes.length) ativar(botoes.find(b => b.getAttribute('aria-selected') === 'true') || botoes[0]);
  }

  // ── Celular: máscara enquanto digita (mesma regra da tela de entrada) ──────
  // "(65) 99999-0000" só com DDD; "+55 (65) 99999-0000" com o DDI. O servidor recebe só dígitos.
  const digitosDe = (v) => String(v || '').replace(/\D/g, '');
  function formatarCelular(v) {
    const d = digitosDe(v).slice(0, 13);
    if (d.length === 13 && d.startsWith('55')) return `+55 (${d.slice(2, 4)}) ${d.slice(4, 9)}-${d.slice(9)}`;
    if (d.length === 12 && d.startsWith('55')) return `+55 (${d.slice(2, 4)}) ${d.slice(4, 8)}-${d.slice(8)}`;
    if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
    if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
    return d ? (d.startsWith('55') && d.length > 11 ? `+${d}` : d) : '';
  }
  function mascaraCelular(input) {
    if (!input) return;
    input.addEventListener('input', () => {
      const antes = digitosDe(input.value.slice(0, input.selectionStart || 0)).length;
      input.value = formatarCelular(input.value);
      let pos = input.value.length;
      for (let i = 0, vistos = 0; i < input.value.length; i++) {
        if (/\d/.test(input.value[i]) && ++vistos >= antes) { pos = i + 1; break; }
      }
      if (antes === 0) pos = 0;
      try { input.setSelectionRange(pos, pos); } catch (_) { /* campo sem seleção */ }
    });
  }

  // ── Ajuda por campo: botão (?) ao lado do rótulo (mesma ideia do IA Licita) ──
  // A tela registra os textos uma vez: { chave: { titulo, objetivo, como, exemplo?, html? } }.
  // O botão pode estar no HTML fixo ou em HTML montado depois: o clique é tratado no documento.
  // Os textos são da própria tela (confiáveis); só `html` entra sem escape, para tabelas e listas.
  const AJUDAS = {};
  function registrarAjuda(mapa) { Object.assign(AJUDAS, mapa); }
  function botaoAjuda(chave, rotulo) {
    const nome = rotulo || AJUDAS[chave]?.titulo || 'este campo';
    return `<button class="tlk-ajuda-btn" type="button" data-ajuda="${esc(chave)}" title="Ajuda: ${esc(nome)}" aria-label="Ajuda: ${esc(nome)}">?</button>`;
  }
  function abrirAjuda(chave) {
    const a = AJUDAS[chave];
    if (!a) return;
    let caixa = document.getElementById('tlk-ajuda-caixa');
    if (!caixa) {
      caixa = document.createElement('dialog');
      caixa.id = 'tlk-ajuda-caixa';
      caixa.className = 'tlk-ajuda-caixa';
      caixa.setAttribute('aria-labelledby', 'tlk-ajuda-titulo');
      caixa.innerHTML = `<div class="tlk-ajuda-cab"><h2 id="tlk-ajuda-titulo"></h2>
          <button class="btn btn-ghost btn-sm" type="button" data-ajuda-fechar aria-label="Fechar ajuda">✕</button></div>
        <div class="tlk-ajuda-corpo" id="tlk-ajuda-corpo"></div>
        <div class="tlk-ajuda-rodape"><button class="btn btn-primary btn-sm" type="button" data-ajuda-fechar>Entendi</button></div>`;
      document.body.appendChild(caixa);
      caixa.addEventListener('click', (e) => {
        if (e.target === caixa || e.target.closest('[data-ajuda-fechar]')) caixa.close();
      });
    }
    const secao = (rotulo, conteudo) => conteudo ? `<div class="tlk-ajuda-secao"><b>${rotulo}</b>${conteudo}</div>` : '';
    caixa.querySelector('#tlk-ajuda-titulo').textContent = a.titulo;
    caixa.querySelector('#tlk-ajuda-corpo').innerHTML =
      secao('Para que serve', a.objetivo && `<p>${esc(a.objetivo)}</p>`)
      + secao('Como preencher', a.como && `<p>${esc(a.como)}</p>`)
      + (a.html || '')
      + secao('Exemplo', a.exemplo && `<p><code>${esc(a.exemplo)}</code></p>`);
    if (!caixa.open) caixa.showModal();
  }
  document.addEventListener('click', (e) => {
    const btn = e.target.closest?.('.tlk-ajuda-btn[data-ajuda]');
    if (!btn) return;
    e.preventDefault();
    abrirAjuda(btn.dataset.ajuda);
  });

  let sairTelaCheia;

  /** Monta a barra e controla a exibição da grade conforme o padrão de Números Autorizados do IA Service. */
  function barraDaGrade(grade) {
    const pronta = grade.querySelector(':scope > .tlk-grade-barra');
    if (pronta) return pronta;
    const barra = document.createElement('div');
    barra.className = 'tlk-grade-barra listagem-barra';
    const botao = document.createElement('button');
    botao.type = 'button';
    botao.className = 'btn btn-ghost tlk-btn-expandir tlk-btn-icone';
    const observarVista = new MutationObserver(() => {
      if (!grade.getClientRects().length) alternar(false);
    });

    /** Atualiza o botão e mantém o tamanho da tabela sincronizado com a tela. */
    function alternar(ativa) {
      if (ativa) {
        sairTelaCheia?.();
        for (let el = grade.parentElement; el; el = el.parentElement) {
          observarVista.observe(el, { attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
        }
      } else observarVista.disconnect();
      grade.classList.toggle('tlk-grade-cheia', ativa);
      const texto = ativa ? 'Sair da tela cheia' : 'Tela cheia';
      botao.textContent = texto;
      botao.setAttribute('aria-pressed', String(ativa));
      const dicaTela = ativa ? `${texto}: voltar a grade ao tamanho normal (Esc)` : 'Tela cheia: expandir a grade para ocupar a tela';
      window.TalkIcones?.definirBotao(botao, { icone: ativa ? 'sair_tela_cheia' : 'tela_cheia', title: dicaTela, ariaLabel: texto });
      sairTelaCheia = ativa ? () => alternar(false) : undefined;
      window.dispatchEvent(new Event('resize'));
    }

    botao.textContent = 'Tela cheia';
    botao.setAttribute('aria-pressed', 'false');
    window.TalkIcones?.definirBotao(botao, { icone: 'tela_cheia', title: 'Tela cheia: expandir a grade para ocupar a tela', ariaLabel: 'Tela cheia' });
    botao.addEventListener('click', () => alternar(!grade.classList.contains('tlk-grade-cheia')));
    barra.append(botao);
    grade.prepend(barra);
    return barra;
  }

  /** Coloca o agrupamento existente na barra e inicia o painel recolhido. */
  function encaixarAgrupamento(grade, botao, painel) {
    const barra = barraDaGrade(grade);
    const grupo = document.createElement('div');
    grupo.className = 'tlk-grade-grupo';
    grupo.append(botao, painel);
    barra.prepend(grupo);

    /** Troca a seta e a visibilidade do conteúdo sem afetar os campos agrupados. */
    function mostrar(aberto) {
      painel.hidden = !aberto;
      painel.classList.toggle('aberta', aberto);
      botao.setAttribute('aria-expanded', String(aberto));
      botao.textContent = 'Agrupar campos';
      botao.classList.add('tlk-btn-icone');
      botao.title = aberto ? 'Agrupar campos: fechar o painel de agrupamento' : 'Agrupar campos: agrupar as linhas da grade por um ou mais campos';
      botao.setAttribute('aria-label', 'Agrupar campos');
      const icones = window.TalkIcones;
      if (icones) botao.innerHTML = icones.svg('agrupar') + icones.svg(aberto ? 'chevron_baixo' : 'chevron_dir', { classe: 'tlk-ico-seta' });
    }

    mostrar(false);
    botao.addEventListener('click', () => {
      mostrar(painel.hidden);
      if (grade.classList.contains('tlk-grade-cheia')) window.dispatchEvent(new Event('resize'));
    });
  }

  /** Cria o painel nas grades que ainda não fornecem seus próprios controles. */
  function agruparGrade(alvo, storageKey, getTable) {
    const grade = document.querySelector(alvo).closest('.grade');
    const botao = document.createElement('button');
    botao.type = 'button';
    botao.className = 'btn btn-ghost';
    const painel = document.createElement('div');
    painel.id = `${storageKey}-painel`;
    painel.className = 'grupo-area';
    botao.setAttribute('aria-controls', painel.id);
    const chips = document.createElement('div');
    chips.className = 'gp-chips-row';
    chips.id = `${storageKey}-campos`;
    const destino = document.createElement('div');
    destino.id = `${storageKey}-destino`;
    painel.append(chips, destino);
    encaixarAgrupamento(grade, botao, painel);
    return window.createGroupPanel({ chipsRowId: chips.id, dropZoneId: destino.id, storageKey, getTable });
  }

  /** Prepara as grades estáticas e reposiciona os controles declarados em cada tela. */
  function iniciarExpandirGrades() {
    document.querySelectorAll('.grade').forEach((grade) => {
      const barra = barraDaGrade(grade);
      if (barra.querySelector('.tlk-grade-grupo') || !grade.dataset.agruparGrade) return;
      const botao = document.getElementById(grade.dataset.agruparGrade);
      const painel = document.getElementById(botao.getAttribute('aria-controls'));
      const status = botao.nextElementSibling;
      if (status?.classList.contains('grupo-status')) painel.prepend(status);
      encaixarAgrupamento(grade, botao, painel);
    });
  }

  /** Reúne os controles da consulta em um painel associado à barra da grade. */
  function recolherFiltros(barra, filtro) {
    const painel = document.createElement('div');
    painel.id = `${filtro.querySelector('form').id}-painel-consulta`;
    painel.className = 'listagem-filtros';
    painel.hidden = true;
    painel.append(filtro);
    const botao = document.createElement('button');
    botao.type = 'button';
    botao.className = 'btn btn-ghost listagem-filtros-botao tlk-btn-icone';
    botao.setAttribute('aria-controls', painel.id);
    botao.setAttribute('aria-expanded', 'false');
    const campos = Array.from(filtro.querySelectorAll('input[name], select[name]'));
    const valoresPadrao = campos.map((campo) => {
      if (campo instanceof HTMLSelectElement) {
        return Array.from(campo.options).find((opcao) => opcao.defaultSelected)?.value ?? campo.options[0]?.value ?? '';
      }
      return campo.type === 'checkbox' || campo.type === 'radio' ? campo.defaultChecked : campo.defaultValue;
    });

    /** Mostra quando algum campo da consulta diverge do valor inicial. */
    function atualizarRotulo() {
      const ativos = campos.filter((campo, posicao) => {
        const valor = campo.type === 'checkbox' || campo.type === 'radio' ? campo.checked : campo.value;
        return valor !== valoresPadrao[posicao];
      }).length;
      const nome = ativos ? `Mais filtros (${ativos} ativo${ativos > 1 ? 's' : ''})` : 'Mais filtros';
      botao.textContent = ativos ? `Mais filtros (${ativos})` : 'Mais filtros';
      botao.title = `${nome}: período, canal e demais filtros da consulta`;
      botao.setAttribute('aria-label', nome);
      const icones = window.TalkIcones;
      if (icones) botao.innerHTML = icones.svg('filtro') + (ativos ? `<span class="tlk-btn-icone-qtd">${ativos}</span>` : '');
    }

    botao.addEventListener('click', () => {
      painel.hidden = !painel.hidden;
      botao.setAttribute('aria-expanded', String(!painel.hidden));
      atualizarRotulo();
      if (barra.closest('.tlk-grade-cheia')) window.dispatchEvent(new Event('resize'));
    });
    for (const evento of ['input', 'change', 'click']) painel.addEventListener(evento, () => queueMicrotask(atualizarRotulo));
    atualizarRotulo();
    barra.querySelector('.tlk-btn-expandir').before(botao);
    barra.append(painel);
    return atualizarRotulo;
  }

  /** Aplica as duas faixas às telas de listagem que usam o cabeçalho e as grades do Talk. */
  function compactarListagem() {
    const lista = document.getElementById('vista-lista');
    const cabecalho = lista?.querySelector(':scope > .head-row');
    const grades = Array.from(lista?.querySelectorAll('.grade') || []);
    if (!cabecalho || !grades.length) return;
    cabecalho.classList.add('listagem-cabecalho');
    cabecalho.querySelector('.head-actions')?.classList.add('listagem-acoes');
    const descricao = lista.querySelector(':scope > .head-sub');
    const titulo = cabecalho.querySelector('.head-title');
    if (descricao && titulo) {
      const grupoTitulo = document.createElement('div');
      grupoTitulo.className = 'listagem-titulo';
      titulo.before(grupoTitulo);
      const ajuda = document.createElement('details');
      ajuda.className = 'listagem-ajuda';
      const resumo = document.createElement('summary');
      resumo.textContent = 'Ajuda';
      descricao.classList.replace('head-sub', 'listagem-ajuda-texto');
      ajuda.append(resumo, descricao);
      grupoTitulo.append(titulo, ajuda);
    }
    const contagem = cabecalho.querySelector('.head-count');
    const paineis = [];
    for (const grade of grades) {
      const barra = barraDaGrade(grade);
      const painel = grade.closest('[role="tabpanel"]');
      const filtro = (painel || lista).querySelector(':scope > .filter-bar');
      const atualizar = filtro ? recolherFiltros(barra, filtro) : undefined;
      grade.classList.add('tlk-grade-listagem');
      paineis.push({ painel, barra, grade, atualizar });
    }
    if (contagem) contagem.classList.replace('head-count', 'listagem-contagem');

    /** Mantém a contagem na grade ativa quando a tela alterna entre abas. */
    function atualizarBarraAtiva() {
      const ativa = paineis.find(({ painel }) => !painel || !painel.hidden);
      if (!ativa) return;
      if (contagem && contagem.parentElement !== ativa.barra) {
        ativa.barra.querySelector('.tlk-btn-expandir').before(contagem);
      }
      ativa.atualizar?.();
      ajustarAltura();
    }

    /** Usa a altura liberada pelo cabeçalho para mostrar mais registros. */
    function ajustarAltura() {
      for (const { grade, barra } of paineis) {
        if (!grade.getClientRects().length || grade.classList.contains('tlk-grade-cheia')) continue;
        const topo = grade.getBoundingClientRect().top + barra.offsetHeight;
        grade.style.setProperty('--tlk-altura-listagem', `${Math.max(260, Math.floor(window.innerHeight - topo - 12))}px`);
      }
    }

    const observador = new MutationObserver(atualizarBarraAtiva);
    if (contagem) observador.observe(contagem, { childList: true, characterData: true, subtree: true });
    for (const { painel } of paineis) if (painel) observador.observe(painel, { attributes: true, attributeFilter: ['hidden'] });
    const observarEspaco = new ResizeObserver(ajustarAltura);
    observarEspaco.observe(cabecalho);
    for (const { barra } of paineis) observarEspaco.observe(barra);
    window.addEventListener('resize', ajustarAltura);
    atualizarBarraAtiva();
  }

  /** Faz a busca pelo valor que o formatter exibe, incluindo datas e rótulos. */
  function filtrarTexto(exibir) {
    return (termo, valor) => String(exibir(valor) ?? '').toLocaleLowerCase('pt-BR').includes(String(termo).trim().toLocaleLowerCase('pt-BR'));
  }

  /**
   * Ordenação (sorter do Tabulator) pelo valor que a coluna representa, para
   * colunas de lista/objeto: número compara como número, texto pelo pt-BR.
   * Vazio fica sempre no fim, nos dois sentidos.
   */
  const COLADOR = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
  function ordenarPor(valorDe) {
    return (a, b, _ra, _rb, _col, dir) => {
      const va = valorDe(a); const vb = valorDe(b);
      const vazioA = va == null || va === ''; const vazioB = vb == null || vb === '';
      if (vazioA || vazioB) return vazioA === vazioB ? 0 : (vazioA ? 1 : -1) * (dir === 'desc' ? -1 : 1);
      if (typeof va === 'number' && typeof vb === 'number') return va - vb;
      return COLADOR.compare(String(va), String(vb));
    };
  }

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && !ev.defaultPrevented && !document.querySelector('dialog[open]')) sairTelaCheia?.();
  });

  // Ajuda da tela: o <details class="listagem-ajuda"> vira botão "Ajuda" + gaveta
  // lateral (padrão IA Command), componente único em packages/ui/js/ajuda-tela.js.
  const GUIA_DA_TELA = {
    canais: 'canais', usuarios: 'usuarios', aplicacoes: 'aplicacoes', auditoria: 'auditoria',
    configuracoes: 'configuracoes', modelos: 'atividade-modelos', setores: 'atividade-setores',
    empresas: 'atividade-empresa', mensagens: 'atividade-acompanhar', eventos: 'atividade-acompanhar',
    'envios-api': 'api', 'listas-destinatarios': 'atividade-grupos',
  };
  function montarAjudaDaTela() {
    const tela = (location.pathname.split('/').pop() || '').replace(/\.html$/, '');
    document.querySelectorAll('details.listagem-ajuda:not([data-guia])').forEach((d) => {
      d.dataset.guia = `/app/ia-talk/guia.html${GUIA_DA_TELA[tela] ? `#${GUIA_DA_TELA[tela]}` : ''}`;
    });
    if (!document.querySelector('details.listagem-ajuda')) return;
    document.documentElement.dataset.ajudaIconeClasse = 'tlk-ico';
    if (window.IAHubAjudaTela) { window.IAHubAjudaTela.montar(); return; }
    const raiz = document.documentElement;
    raiz.classList.add('ajuda-tela-carregando');
    const s = document.createElement('script');
    s.src = '/app/ia-talk/ui/js/ajuda-tela.js?v=20261210';
    const liberar = () => raiz.classList.remove('ajuda-tela-carregando');
    s.onload = liberar; s.onerror = liberar;
    document.head.appendChild(s);
  }

  document.addEventListener('DOMContentLoaded', () => {
    iniciarExpandirGrades();
    compactarListagem();
    montarAjudaDaTela();
  });

  /**
   * Texto da contagem da barra da grade, sempre com o nome do registro:
   * "12 canais", "1 canal" ou, com filtro/paginação, "3 de 12 canais".
   */
  function contagem(visiveis, total, [singular, plural]) {
    const n = Number(visiveis) || 0;
    const t = total == null ? null : Number(total) || 0;
    const nome = (t ?? n) === 1 ? singular : plural;
    return t == null || t === n ? `${n} ${nome}` : `${n} de ${t} ${nome}`;
  }

  window.TalkUI = { contagem, esc, estado, estadoDoErro, pill, dataHora, relativo, toast, errosNoFormulario, limparErros, abas, formatarCelular, mascaraCelular, registrarAjuda, botaoAjuda, abrirAjuda, iniciarExpandirGrades, agruparGrade, filtrarTexto, ordenarPor };
})();
