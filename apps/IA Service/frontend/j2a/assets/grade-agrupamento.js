(function () {
  const estilo = document.createElement('style');
  estilo.textContent = `
    .iasvc-grade-barra:has(.iasvc-grade-grupos, [data-tela-cheia-grade]) { display:flex;align-items:flex-start;justify-content:flex-end;gap:8px;padding:5px 10px;background:var(--bg-hover);border-bottom:1px solid var(--border);flex-shrink:0; }
    .iasvc-grade-barra .btn { font-size:12px;padding:5px 10px; }
    .iasvc-grade-barra [data-tela-cheia-grade] { margin-left:auto;flex-shrink:0; }
    .iasvc-grade-grupos { flex:1 1 auto;min-width:48px; }
    /* Um cabeçalho só: regra genérica de "details" da página (margem/borda/recuo) não pode abrir uma 2ª faixa na barra. */
    .iasvc-grade-barra > details.iasvc-grade-grupos { margin:0;border:0;padding:0;background:none; }
    .iasvc-grade-grupos summary { display:inline-flex;align-items:center;gap:2px;width:max-content;cursor:pointer;list-style:none; }
    .iasvc-grade-grupos summary::-webkit-details-marker { display:none; }
    .iasvc-grade-grupos summary::marker { content:''; }
    .btn.iasvc-btn-icone.iasvc-btn-icone { display:inline-flex;align-items:center;justify-content:center;gap:2px;min-width:30px;height:30px;padding:0 6px;color:var(--text-md);line-height:1; }
    .btn.iasvc-btn-icone:hover, .btn.iasvc-btn-icone[aria-pressed="true"], .iasvc-grade-grupos[open] > summary { color:var(--accent); }
    .iasvc-btn-icone svg { width:16px;height:16px;flex:none;pointer-events:none; }
    .iasvc-btn-icone .iasvc-seta { width:12px;height:12px;transition:transform .15s; }
    .iasvc-grade-grupos[open] > summary .iasvc-seta, .iasvc-btn-icone[aria-expanded="true"] .iasvc-seta { transform:rotate(90deg); }
    .btn.iasvc-btn-icone[aria-expanded="true"] { color:var(--accent); }
    .btn.iasvc-acao { margin:0 1px; }
    .btn.iasvc-acao:hover { background:var(--bg-hover); }
    .btn.iasvc-acao-perigo:hover { color:#dc2626; }
    .btn.iasvc-acao:disabled { opacity:.45;cursor:not-allowed; }
    .iasvc-btn-marca { min-width:8px;height:8px;border-radius:50%;background:var(--accent); }
    .iasvc-grupo-opcoes, .iasvc-grupo-campos, .iasvc-grupo-destino { display:flex;flex-wrap:wrap;align-items:center;gap:6px; }
    .iasvc-grupo-opcoes { margin:8px 0 4px; }
    .iasvc-grupo-campos { flex-basis:100%; }
    .iasvc-grupo-destino { flex:1;min-width:150px;min-height:34px;padding:4px 8px;border:1px dashed var(--border-hi, var(--border));border-radius:7px;color:var(--text-md);font-size:12px; }
    .iasvc-grupo-destino.sobre, .iasvc-grupo-opcoes [aria-pressed="true"] { border-color:var(--accent);background:var(--accent-glow);color:var(--accent); }
    [data-iasvc-campo][draggable="true"] { cursor:grab; }
    .iasvc-grade-grupo-linha > td { background:var(--bg-base);color:var(--text-hi); }
    .iasvc-grade-grupo-linha button { border:0;background:none;color:inherit;font:inherit;font-size:12px;font-weight:700;cursor:pointer;text-align:left; }
    .iasvc-grade-grupo-oculto { display:none !important; }
    .iasvc-grade-box.iasvc-em-tela-cheia, .iasvc-em-tela-cheia { position:fixed !important;inset:0 !important;z-index:950;display:flex;flex-direction:column;margin:0;width:auto;height:auto;max-width:none;max-height:none;background:var(--bg-card);overflow:hidden;border-radius:0; }
    .iasvc-em-tela-cheia > .table-wrap, .iasvc-em-tela-cheia > .tabela-wrap, .iasvc-em-tela-cheia > .iasvc-table-wrap,
    .iasvc-em-tela-cheia > .tabela, .iasvc-em-tela-cheia > .tabela-area, .iasvc-em-tela-cheia > .risco-grid-wrap,
    .iasvc-em-tela-cheia > .historico-scroll { flex:1;min-height:0;height:auto;max-height:none !important;overflow:auto !important; }
    .iasvc-em-tela-cheia .tabulator { flex:1;min-height:0; }
    th.iasvc-ordenavel { cursor:pointer;user-select:none; }
    th.iasvc-ordenavel:hover { color:var(--accent);background:var(--bg-hover); }
    th.iasvc-ordenavel:focus-visible { outline:2px solid var(--accent);outline-offset:-2px; }
    th.iasvc-ordenavel::after { content:'↕';display:inline-block;margin-inline-start:5px;font-size:.85em;opacity:.3;font-weight:400; }
    th.iasvc-ordenavel[aria-sort]::after { opacity:1;color:var(--accent); }
    th.iasvc-ordenavel[aria-sort="ascending"]::after { content:'▲';font-size:.7em; }
    th.iasvc-ordenavel[aria-sort="descending"]::after { content:'▼';font-size:.7em; }
    /* Título que ordena e também arrasta para agrupar: vale o "clique para ordenar" (mão de apontar). */
    th.iasvc-ordenavel[draggable="true"] { cursor:pointer; }

    /* ── Padrão visual único das grades do IA Service ─────────────────────────────
       As telas usam duas tecnologias (tabela simples com este componente e Tabulator);
       aqui as duas ficam com a mesma seta de ordenação, o mesmo filtro e a mesma
       coluna de ações fixa à direita. */
    .tabulator .tabulator-header .tabulator-col.tabulator-sortable,
    .tabulator .tabulator-header .tabulator-col.tabulator-sortable [draggable="true"] { cursor:pointer; }
    .tabulator .tabulator-header .tabulator-col.tabulator-sortable.tabulator-col-sorter-element:hover { color:var(--accent);background:var(--bg-hover); }
    .tabulator .tabulator-header .tabulator-col .tabulator-col-content .tabulator-col-title-holder { display:flex;align-items:center; }
    .tabulator .tabulator-header .tabulator-col .tabulator-col-content .tabulator-col-title-holder .tabulator-col-title { flex:0 1 auto;width:auto;min-width:0;padding-right:0; }
    .tabulator .tabulator-header .tabulator-col .tabulator-col-content .tabulator-col-sorter { position:static;flex:none;margin-inline-start:5px;color:inherit; }
    .tabulator .tabulator-header .tabulator-col .tabulator-col-content .tabulator-col-sorter .tabulator-arrow { width:auto;height:auto;border:0 !important;font-size:12px;line-height:1; }
    .tabulator .tabulator-header .tabulator-col[aria-sort="none"] .tabulator-col-sorter .tabulator-arrow::before { content:'↕';opacity:.3;font-weight:400; }
    .tabulator .tabulator-header .tabulator-col[aria-sort="ascending"] .tabulator-col-sorter .tabulator-arrow::before { content:'▲';font-size:.7em;color:var(--accent); }
    .tabulator .tabulator-header .tabulator-col[aria-sort="descending"] .tabulator-col-sorter .tabulator-arrow::before { content:'▼';font-size:.7em;color:var(--accent); }
    .tabulator .tabulator-header .tabulator-col .tabulator-header-filter input,
    .tabulator .tabulator-header .tabulator-col .tabulator-header-filter select { width:100%;box-sizing:border-box;height:26px;min-height:0;padding:3px 7px;font-family:inherit;font-size:11.5px;font-weight:400;text-transform:none;letter-spacing:normal;border-radius:5px; }
    .tabulator .tabulator-header .tabulator-col .tabulator-header-filter input:focus,
    .tabulator .tabulator-header .tabulator-col .tabulator-header-filter select:focus { border-color:var(--accent);box-shadow:0 0 0 2px var(--accent-glow);outline:none; }
    .tabulator .tabulator-row .tabulator-cell.tabulator-frozen.tabulator-frozen-left,
    .tabulator .tabulator-header .tabulator-col.tabulator-frozen.tabulator-frozen-left { border-right:0; }
    .tabulator .tabulator-row .tabulator-cell.tabulator-frozen.tabulator-frozen-right,
    .tabulator .tabulator-header .tabulator-col.tabulator-frozen.tabulator-frozen-right { border-left:0;box-shadow:inset 1px 0 0 var(--border); }
    /* Coluna "Ações" fixa à direita na tabela simples (a grade rola para o lado por baixo dela). */
    table[data-iasvc-acoes-fixas] > thead > tr > :last-child,
    table[data-iasvc-acoes-fixas] > tbody > tr > :last-child:not([colspan]) { position:sticky;right:0;z-index:1;box-shadow:inset 1px 0 0 var(--border); }
    table[data-iasvc-acoes-fixas] > thead > tr > :last-child { background:var(--bg-base);z-index:2; }
    table[data-iasvc-acoes-fixas] > tbody > tr > :last-child:not([colspan]) { background:var(--bg-card); }
    table[data-iasvc-acoes-fixas] > tbody > tr:hover > :last-child:not([colspan]) { background:var(--bg-hover); }
  `;
  document.head.append(estilo);

  function elemento(tag, classe, texto = '') {
    const el = document.createElement(tag);
    el.className = classe;
    el.textContent = texto;
    return el;
  }

  // Botões da barra da grade: ícone leve + dica (title) + nome acessível.
  const ICONES = {
    tela_cheia: '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><path d="M21 3l-7 7M3 21l7-7"/>',
    sair_tela_cheia: '<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><path d="M14 10l7-7M3 21l7-7"/>',
    agrupar: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 12 12 17 22 12"/><polyline points="2 17 12 22 22 17"/>',
    seta: '<polyline points="9 18 15 12 9 6"/>',
    abrir_linhas: '<path d="M4 4h16M4 20h16"/><path d="M12 7.5v9"/><polyline points="9 10 12 7 15 10"/><polyline points="9 14 12 17 15 14"/>',
    fechar_linhas: '<path d="M4 12h16"/><path d="M12 2.5v6M12 21.5v-6"/><polyline points="9 6 12 9 15 6"/><polyline points="9 18 12 15 15 18"/>',
    filtro: '<polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>',
    // Ações de linha das grades.
    editar: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    excluir: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
    inativar: '<circle cx="12" cy="12" r="9"/><line x1="5.6" y1="5.6" x2="18.4" y2="18.4"/>',
    ativar: '<circle cx="12" cy="12" r="9"/><polyline points="8 12 11 15 16 9"/>',
    executar: '<polygon points="6 4 20 12 6 20 6 4"/>',
    pausar: '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
    testar: '<path d="M9 3h6"/><path d="M10 3v6L4.5 19a1.5 1.5 0 0 0 1.3 2h12.4a1.5 1.5 0 0 0 1.3-2L14 9V3"/><path d="M7 15h10"/>',
    fila: '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
    historico: '<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/>',
    duplicar: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  };
  /** HTML de um botão de ação de linha (ícone + dica + nome acessível), para formatters em texto. */
  function botaoAcaoHtml({ icone, dica, nome = dica, perigo = false, atributos = '' }) {
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    return `<button type="button" class="btn btn-ghost iasvc-btn-icone iasvc-acao${perigo ? ' iasvc-acao-perigo' : ''}" title="${esc(dica)}" aria-label="${esc(nome)}" ${atributos}>${svgIcone(icone)}</button>`;
  }
  /** Mesmo botão, criado como elemento. */
  function botaoAcao({ icone, dica, nome = dica, perigo = false }) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `btn btn-ghost iasvc-acao${perigo ? ' iasvc-acao-perigo' : ''}`;
    botaoIcone(b, { icone, nome, dica });
    return b;
  }
  function svgIcone(nome, classe = '') {
    return `<svg${classe ? ` class="${classe}"` : ''} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONES[nome]}</svg>`;
  }
  // marca: mostra um ponto de destaque (ex.: filtros ativos).
  function botaoIcone(botao, { icone, nome, dica, seta = false, marca = false }) {
    botao.classList.add('iasvc-btn-icone');
    botao.innerHTML = svgIcone(icone) + (seta ? svgIcone('seta', 'iasvc-seta') : '') + (marca ? '<span class="iasvc-btn-marca" aria-hidden="true"></span>' : '');
    botao.title = dica;
    botao.setAttribute('aria-label', nome);
  }

  let fecharGradeAberta;
  const botoesTelaCheia = new WeakMap();
  function telaCheia(grade, botao, redimensionar = () => {}) {
    if (botoesTelaCheia.has(botao)) return botoesTelaCheia.get(botao);
    const observarVisibilidade = new MutationObserver(() => {
      if (!grade.getClientRects().length) alternar(false);
    });
    function alternar(ativa) {
      if (ativa) {
        fecharGradeAberta?.();
        for (let el = grade.parentElement; el; el = el.parentElement) {
          observarVisibilidade.observe(el, { attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
        }
      } else observarVisibilidade.disconnect();
      grade.classList.toggle('iasvc-em-tela-cheia', ativa);
      rotular(ativa);
      botao.setAttribute('aria-pressed', String(ativa));
      fecharGradeAberta = ativa ? () => alternar(false) : undefined;
      redimensionar(ativa);
    }
    function rotular(ativa) {
      botaoIcone(botao, ativa
        ? { icone: 'sair_tela_cheia', nome: 'Sair da tela cheia', dica: 'Sair da tela cheia (Esc)' }
        : { icone: 'tela_cheia', nome: 'Tela cheia', dica: 'Tela cheia: expandir a grade (Esc para voltar)' });
    }
    botao.dataset.telaCheiaGrade = '';
    rotular(false);
    botao.setAttribute('aria-pressed', 'false');
    botao.addEventListener('click', () => alternar(!grade.classList.contains('iasvc-em-tela-cheia')));
    const fechar = () => { if (grade.classList.contains('iasvc-em-tela-cheia')) alternar(false); };
    botoesTelaCheia.set(botao, fechar);
    return fechar;
  }
  document.addEventListener('keydown', (evento) => {
    if (evento.key !== 'Escape' || evento.defaultPrevented || !fecharGradeAberta) return;
    const dialogos = document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"]');
    if (!Array.from(dialogos).some((dialogo) => dialogo.getClientRects().length)) fecharGradeAberta();
  });

  function painel({ grade, barra, campos, selecionados, chave, aplicar }) {
    const nomes = new Map(campos);
    const detalhes = elemento('details', 'iasvc-grade-grupos');
    const opcoes = elemento('div', 'iasvc-grupo-opcoes');
    const alternativas = elemento('div', 'iasvc-grupo-campos');
    const destino = elemento('div', 'iasvc-grupo-destino');
    const limpar = elemento('button', 'btn btn-ghost', 'Limpar agrupamento');
    const tipoCampo = 'application/x-iasvc-campo';
    let ativos = [...(selecionados || [])];
    if (!selecionados && chave) {
      try {
        const salvo = JSON.parse(localStorage.getItem(chave) || 'null');
        if (Array.isArray(salvo)) ativos = salvo.filter((c) => nomes.has(c));
      } catch (_) {}
    }
    let arrastado;

    function botaoCampo(campo, ativo = false) {
      const botao = elemento('button', 'btn btn-ghost', nomes.get(campo));
      botao.type = 'button';
      botao.dataset.iasvcCampo = campo;
      botao.draggable = true;
      botao.setAttribute('aria-pressed', String(ativo));
      dicaCampo(botao, ativo);
      return botao;
    }
    function dicaCampo(botao, ativo) {
      const nome = nomes.get(botao.dataset.iasvcCampo);
      botao.title = ativo ? `Tira "${nome}" do agrupamento` : `Agrupa as linhas por "${nome}" (também dá para arrastar)`;
    }

    function desenharSelecao() {
      for (const botao of alternativas.children) {
        const ativo = ativos.includes(botao.dataset.iasvcCampo);
        botao.setAttribute('aria-pressed', String(ativo));
        dicaCampo(botao, ativo);
      }
      destino.replaceChildren(...(ativos.length ? ativos.map((campo) => botaoCampo(campo, true)) : ['Solte um campo aqui para agrupar']));
      limpar.disabled = !ativos.length;
    }

    function mudar(camposAtivos) {
      ativos = camposAtivos;
      if (chave) {
        try { localStorage.setItem(chave, JSON.stringify(ativos)); } catch (_) {}
      }
      aplicar(ativos);
      desenharSelecao();
    }

    limpar.type = 'button';
    limpar.title = 'Tira todos os agrupamentos e volta à lista simples';
    alternativas.append(...Array.from(nomes.keys(), (campo) => botaoCampo(campo)));
    opcoes.append(alternativas, limpar, destino);
    const resumo = elemento('summary', 'btn btn-ghost');
    botaoIcone(resumo, { icone: 'agrupar', nome: 'Agrupar campos', dica: 'Agrupar campos: agrupar as linhas por um ou mais campos', seta: true });
    detalhes.append(resumo, opcoes);
    barra.prepend(detalhes);
    desenharSelecao();
    if (!selecionados && chave && ativos.length) aplicar(ativos);

    detalhes.addEventListener('click', (evento) => {
      const campo = evento.target.closest('button[data-iasvc-campo]')?.dataset.iasvcCampo;
      if (!nomes.has(campo)) return;
      mudar(ativos.includes(campo) ? ativos.filter((atual) => atual !== campo) : [...ativos, campo]);
    });
    limpar.addEventListener('click', () => mudar([]));
    grade.addEventListener('dragstart', (evento) => {
      const campo = evento.target.closest('[draggable][data-iasvc-campo]')?.dataset.iasvcCampo;
      if (!nomes.has(campo)) return;
      arrastado = campo;
      detalhes.open = true;
      evento.dataTransfer.setData(tipoCampo, campo);
    });
    grade.addEventListener('dragend', () => {
      arrastado = undefined;
      destino.classList.remove('sobre');
    });
    destino.addEventListener('dragover', (evento) => {
      if (!arrastado || !evento.dataTransfer.types.includes(tipoCampo)) return;
      evento.preventDefault();
      destino.classList.add('sobre');
    });
    destino.addEventListener('dragleave', (evento) => {
      if (!destino.contains(evento.relatedTarget)) destino.classList.remove('sobre');
    });
    destino.addEventListener('drop', (evento) => {
      const campo = evento.dataTransfer.getData(tipoCampo);
      destino.classList.remove('sobre');
      if (!arrastado || campo !== arrastado) return;
      arrastado = undefined;
      evento.preventDefault();
      const alvo = evento.target.closest('button[data-iasvc-campo]')?.dataset.iasvcCampo;
      if (alvo === campo) return;
      const indice = ativos.indexOf(alvo);
      const camposAtivos = ativos.filter((atual) => atual !== campo);
      camposAtivos.splice(indice < 0 ? camposAtivos.length : indice, 0, campo);
      mudar(camposAtivos);
    });
    // Grade Tabulator: arrastar o título move a coluna (movableColumns, como no
    // IA Command). Com o painel aberto, soltar a coluna sobre o destino agrupa.
    const colunaMovendo = () => grade.querySelector('.tabulator-moving[tabulator-field]');
    const sobreDestino = (evento) => {
      const r = destino.getBoundingClientRect();
      return detalhes.open && r.width > 0 && evento.clientX >= r.left && evento.clientX <= r.right && evento.clientY >= r.top && evento.clientY <= r.bottom;
    };
    document.addEventListener('mousemove', (evento) => {
      if ((evento.buttons & 1) && detalhes.open && colunaMovendo()) destino.classList.toggle('sobre', sobreDestino(evento));
    }, { passive: true });
    document.addEventListener('mouseup', (evento) => {
      const campo = colunaMovendo()?.getAttribute('tabulator-field');
      destino.classList.remove('sobre');
      if (!nomes.has(campo) || !sobreDestino(evento) || ativos.includes(campo)) return;
      mudar([...ativos, campo]);
    }, true);
  }

  // Título de grade Tabulator: o arrasto nativo (usado para agrupar nas tabelas
  // HTML) impediria o Tabulator de mover a coluna (o Chrome segura os movimentos do
  // mouse mesmo cancelando o dragstart); nele, o arrasto move a coluna.
  document.addEventListener('mousedown', (evento) => {
    const titulo = evento.target?.closest?.('.tabulator-col [draggable="true"][data-iasvc-campo], .tabulator-col[draggable="true"][data-iasvc-campo]');
    if (titulo) titulo.draggable = false;
  }, true);

  function campoArrastavel(el, campo) {
    if (!el) return;
    el.draggable = true;
    el.dataset.iasvcCampo = campo;
  }

  // ── Ordenação por coluna (mesmo comportamento do Histórico de Interpretações do
  // IA Command): clique no título ordena crescente, novo clique inverte. Datas
  // dd/mm/aaaa e números ordenam pelo valor; vazio ("—") fica sempre no fim.
  // Valor próprio da célula: data-ordem (tem prioridade) ou data-valor-grade.
  const COLADOR = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
  const VAZIOS = new Set(['', '—', '-', '–']);
  function chaveDeOrdem(celula) {
    const bruto = (celula?.dataset.ordem ?? celula?.dataset.valorGrade ?? celula?.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (VAZIOS.has(bruto)) return null;
    const d = bruto.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:[ ,às]+(\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (d) return { n: Number(`${d[3]}${d[2]}${d[1]}${d[4] || '00'}${d[5] || '00'}${d[6] || '00'}`) };
    if (/^-?[\d.]+(,\d+)?\s*%?$/.test(bruto)) return { n: Number(bruto.replace(/\./g, '').replace(',', '.').replace('%', '')) };
    return { t: bruto };
  }
  function compararChaves(a, b) {
    if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
    if ('n' in a && 'n' in b) return a.n - b.n;
    return COLADOR.compare('t' in a ? a.t : String(a.n), 't' in b ? b.t : String(b.n));
  }
  function rotuloDoTitulo(th) {
    return Array.from(th.childNodes).filter((node) => !node.matches?.('input, select, button')).map((node) => node.textContent).join('').replace(/\s+/g, ' ').trim();
  }

  const tabelas = new WeakMap();
  function tabela(tbl) {
    const existente = tabelas.get(tbl);
    if (existente) return existente();
    const agrupa = tbl.matches('[data-agrupar-grade]');
    const grade = tbl.closest('[data-grade-principal], .iasvc-grade-box');
    const barra = grade?.querySelector('.iasvc-grade-barra');
    const cabecalhos = Array.from(tbl.tHead?.rows[0]?.cells || []);
    if (!tbl.tBodies[0] || !cabecalhos.length) return;
    // Última coluna "Ações" fica fixa à direita, como no Tabulator (frozen).
    if (/^(ações|acoes)$/i.test(rotuloDoTitulo(cabecalhos[cabecalhos.length - 1])) && !tbl.matches('[data-acoes-soltas]')) {
      tbl.setAttribute('data-iasvc-acoes-fixas', '');
    }
    if (agrupa && !barra) return;
    // Tabela que ordena por conta própria (ex.: Histórico de Acessos) ou que pediu para ficar de fora.
    const ordena = !tbl.matches('[data-sem-ordenacao]') && !tbl.tHead.querySelector('th.sortable, th[data-sort]')
      && !cabecalhos.some((th) => th.colSpan > 1);
    if (!agrupa && !ordena) return;

    const campos = [];
    cabecalhos.forEach((th, idx) => {
      const rotulo = rotuloDoTitulo(th);
      if (!rotulo || /^(ações|acoes|ação|acao)$/i.test(rotulo)) return;
      campos.push([String(idx), rotulo]);
      if (agrupa) campoArrastavel(th, String(idx));
    });
    if (!campos.length) return;
    const rotulos = new Map(campos);
    let ativos = [];
    let ordemOriginal = [];
    let ultimaOrdem = [];
    let ultimaVisibilidade = [];
    const recolhidos = new Set();
    let ordenacao = null; // { idx, dir: 1 | -1 }

    function ordenar(linhas) {
      if (!ordenacao) return linhas;
      const { idx, dir } = ordenacao;
      const chaves = new Map(linhas.map((linha) => [linha, chaveDeOrdem(linha.cells[idx])]));
      // sort estável: empate mantém a ordem que a tela entregou
      return linhas.slice().sort((a, b) => {
        const ka = chaves.get(a); const kb = chaves.get(b);
        if (ka === null || kb === null) return compararChaves(ka, kb); // vazio sempre no fim
        return compararChaves(ka, kb) * dir;
      });
    }

    function marcarTitulos() {
      for (const [idx, rotulo] of campos) {
        const th = cabecalhos[Number(idx)];
        const ativo = ordenacao && String(ordenacao.idx) === idx;
        if (ativo) th.setAttribute('aria-sort', ordenacao.dir === 1 ? 'ascending' : 'descending');
        else th.removeAttribute('aria-sort');
        th.title = ativo
          ? `Ordenado por ${rotulo} (${ordenacao.dir === 1 ? 'crescente' : 'decrescente'}). Clique para inverter.`
          : `Clique para ordenar por ${rotulo}`;
      }
    }

    if (ordena) {
      for (const [idx] of campos) {
        const th = cabecalhos[Number(idx)];
        th.classList.add('iasvc-ordenavel');
        th.tabIndex = 0;
        const alternarOrdem = (ev) => {
          if (ev.target.closest('input, select, button, a, label')) return;
          const n = Number(idx);
          ordenacao = ordenacao?.idx === n ? { idx: n, dir: -ordenacao.dir } : { idx: n, dir: 1 };
          marcarTitulos();
          atualizar(true);
        };
        th.addEventListener('click', alternarOrdem);
        th.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); alternarOrdem(ev); } });
      }
      marcarTitulos();
    }

    function agrupar(linhas, nivel, caminho, oculto, partes) {
      const campo = ativos[nivel];
      if (campo === undefined) {
        for (const linha of linhas) {
          linha.classList.toggle('iasvc-grade-grupo-oculto', oculto);
          partes.push(linha);
        }
        return;
      }
      const grupos = new Map();
      for (const linha of linhas) {
        const celula = linha.cells[Number(campo)];
        const valor = (celula.dataset.valorGrade ?? celula.textContent).replace(/\s+/g, ' ').trim() || '—';
        if (!grupos.has(valor)) grupos.set(valor, []);
        grupos.get(valor).push(linha);
      }
      for (const [valor, itens] of grupos) {
        const novoCaminho = [...caminho, valor];
        const chave = JSON.stringify(novoCaminho);
        const fechado = recolhidos.has(chave);
        const tr = elemento('tr', 'iasvc-grade-grupo-linha');
        tr.dataset.iasvcGrupo = '';
        if (oculto) tr.classList.add('iasvc-grade-grupo-oculto');
        const td = tr.insertCell();
        td.colSpan = cabecalhos.length;
        const botao = elemento('button', '', `${fechado ? '▸' : '▾'} ${rotulos.get(campo)} · ${valor} (${itens.length})`);
        botao.type = 'button';
        botao.style.marginInlineStart = `${nivel * 14}px`;
        botao.setAttribute('aria-expanded', String(!fechado));
        botao.addEventListener('click', () => {
          if (fechado) recolhidos.delete(chave); else recolhidos.add(chave);
          atualizar(true)?.[partes.indexOf(tr)]?.querySelector('button')?.focus();
        });
        td.append(botao);
        partes.push(tr);
        agrupar(itens, nivel + 1, novoCaminho, oculto || fechado, partes);
      }
    }

    function atualizar(forcar = false) {
      const corpo = tbl.tBodies[0];
      const linhas = Array.from(corpo.rows).filter((linha) => !linha.hasAttribute('data-iasvc-grupo'));
      const mesmaOrdem = linhas.length === ultimaOrdem.length && linhas.every((linha, idx) => linha === ultimaOrdem[idx]);
      if (!mesmaOrdem) ordemOriginal = linhas;
      const registros = ordemOriginal.filter((linha) => linha.cells.length === cabecalhos.length);
      const visiveis = registros.filter((linha) => !linha.hidden && linha.style.display !== 'none');
      if (!forcar && mesmaOrdem && visiveis.length === ultimaVisibilidade.length && visiveis.every((linha, idx) => linha === ultimaVisibilidade[idx])) return;
      ultimaVisibilidade = visiveis;
      const vazio = registros.length > 0 && !visiveis.length;
      if (!ativos.length && !ordenacao && !forcar && !vazio && !corpo.querySelector('[data-iasvc-grupo]')) { ultimaOrdem = linhas; return; }
      // Ordena só os registros; linhas de outro formato (ex.: "nenhum registro") ficam no fim.
      const outras = ordemOriginal.filter((linha) => linha.cells.length !== cabecalhos.length);
      const base = ordenacao ? [...ordenar(registros), ...outras] : ordemOriginal;
      const partes = [];
      if (ativos.length) {
        const conjunto = new Set(visiveis);
        agrupar(ordenar(visiveis), 0, [], false, partes);
        for (const linha of base) {
          if (conjunto.has(linha)) continue;
          linha.classList.remove('iasvc-grade-grupo-oculto');
          partes.push(linha);
        }
      } else {
        for (const linha of base) linha.classList.remove('iasvc-grade-grupo-oculto');
        partes.push(...base);
      }
      if (vazio) {
        const linha = elemento('tr', 'iasvc-grade-grupo-linha');
        linha.dataset.iasvcGrupo = '';
        const celula = linha.insertCell();
        celula.colSpan = cabecalhos.length;
        celula.textContent = 'Nenhum resultado com esses filtros.';
        partes.push(linha);
      }
      ultimaOrdem = partes.filter((linha) => !linha.hasAttribute('data-iasvc-grupo'));
      corpo.replaceChildren(...partes);
      return partes;
    }

    if (agrupa) {
      painel({ grade, barra, campos, aplicar: (selecionados) => {
        ativos = selecionados;
        recolhidos.clear();
        atualizar(true);
      } });
      const botao = barra.querySelector('[data-tela-cheia-grade]');
      if (botao && !grade.matches('.iasvc-grade-box')) telaCheia(grade, botao);
    }
    tabelas.set(tbl, atualizar);
    atualizar();
  }

  window.IaServiceGrade = { painel, telaCheia, campoArrastavel, tabela, botaoIcone, botaoAcao, botaoAcaoHtml };
})();
