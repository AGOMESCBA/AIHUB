'use strict';

// J2A Consultoria — Editais Captados v2 (KPIs clicáveis + Filtros por coluna + Grupos colapsáveis + Lote + Split-View).

(() => {
  const { escaparHtml, formatarMoeda, formatarData, requisitar } = window.LicitaUI;
  const MODO_KEY = 'licita_triagem_v2_modo_visao';
  const SPLIT_KEY = 'licita_triagem_v2_split';

  let tabela = null;
  let matchSelecionadoId = null;
  let statusAtivo = '';
  let kpiAtivo = 'todos';
  let todosItensBrutos = [];
  let itensVisiveis = [];
  let ativosCache = [];
  let modoVisao = 'tabela';
  let splitVisivel = true;
  let splitExpandido = false;
  let lateralTelaCheia = false;
  let duplaTelaCheia = false;
  const selecionadosLote = new Set();
  let idsParaDescarte = [];

  try {
    const salvoModo = localStorage.getItem(MODO_KEY);
    if (salvoModo === 'cards' || salvoModo === 'tabela') modoVisao = salvoModo;
    else if (window.LicitaUI.ehCelular()) modoVisao = 'cards';

    const salvoSplit = localStorage.getItem(SPLIT_KEY);
    if (salvoSplit === '0') splitVisivel = false;
    else if (salvoSplit !== '1' && window.innerWidth <= 1100) splitVisivel = false;
  } catch (_) {}

  const ROTULOS_ETAPA = {
    qualificado: 'Qualificado',
    aprovado_kanban: 'No Funil',
    favorito: 'Favorito',
    pendente_ia: 'Aguardando IA',
    vencido: 'Vencido / Encerrado',
    descartado_regras: 'Descartado (Regras)',
    descartado_usuario: 'Descartado (Usuário)',
  };

  const gp = window.LicitaUI.iniciarAgrupamentoGrid({
    storageKey: 'licita_triagem_v2_group',
    allFields: [
      { field: 'uf', label: 'UF' },
      { field: 'fonte_segmento', label: 'Segmento' },
      { field: 'fonte_entidade', label: 'Entidade / Pilar' },
      { field: 'municipio_nome', label: 'Município' },
      { field: 'status', label: 'Etapa' },
      { field: 'modalidade', label: 'Modalidade' },
      { field: 'perfil_nome', label: 'Perfil' },
    ],
    getTable: () => tabela,
  });

  function aplicarTelaCheiaDupla(ativo) {
    const sec = document.getElementById('layoutSplit');
    const btn = document.getElementById('btnTelaCheiaDupla');
    duplaTelaCheia = Boolean(ativo);
    if (duplaTelaCheia && lateralTelaCheia) aplicarTelaCheiaLateral(false);
    if (sec) sec.classList.toggle('lic-v2-split-cheia', duplaTelaCheia);
    if (btn) {
      btn.classList.toggle('ativo', duplaTelaCheia);
      btn.textContent = duplaTelaCheia ? '⤡ Restaurar (2 telas)' : '⤢ Tela cheia (2 telas)';
    }
    if (duplaTelaCheia) {
      const raiz = document.documentElement;
      if (!document.fullscreenElement && document.fullscreenEnabled && typeof raiz.requestFullscreen === 'function') {
        raiz.requestFullscreen().catch(() => {});
      }
    } else if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
      document.exitFullscreen().catch(() => {});
    }
    if (tabela) requestAnimationFrame(() => tabela.redraw());
  }

  function aplicarTelaCheiaLateral(ativo) {
    const painel = document.getElementById('painelRaioX');
    const btn = document.getElementById('btnTelaCheiaLateral');
    lateralTelaCheia = Boolean(ativo);
    if (lateralTelaCheia && duplaTelaCheia) aplicarTelaCheiaDupla(false);
    if (painel) painel.classList.toggle('lic-grade-cheia', lateralTelaCheia);
    if (btn) {
      btn.innerHTML = `<span class="lic-ico">${lateralTelaCheia ? '⤡' : '⤢'}</span><span>${lateralTelaCheia ? 'Restaurar (Esc)' : 'Tela cheia'}</span>`;
      btn.title = lateralTelaCheia ? 'Restaurar painel (Esc)' : 'Expandir painel para tela cheia (Esc para sair)';
    }
    if (lateralTelaCheia) {
      const raiz = document.documentElement;
      if (!document.fullscreenElement && document.fullscreenEnabled && typeof raiz.requestFullscreen === 'function') {
        raiz.requestFullscreen().catch(() => {});
      }
    } else if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
      document.exitFullscreen().catch(() => {});
    }
  }

  async function carregarSegmentosFiltro() {
    try {
      const { itens } = await requisitar('/segmentos');
      const sel = document.getElementById('filtroSegmento');
      const atual = sel.value;
      sel.innerHTML = '<option value="">Todos segmentos</option>'
        + (itens || []).filter((s) => s.ativo).map((s) => `<option value="${escaparHtml(s.nome)}">${escaparHtml(s.nome)}</option>`).join('');
      if (atual) sel.value = atual;
    } catch (_) {}
  }

  // Filtro por fonte. As opções vêm do cadastro de fontes quando o usuário tem acesso à rotina
  // de Fontes; sem esse acesso, das fontes presentes nos editais carregados. A fonte recebida pelo
  // link do Histórico de Coletas (?fonte=...&fonte_nome=...) entra sempre como opção.
  const fontesConhecidas = new Map();
  // Fonte do link: aplicada só na primeira montagem do filtro (depois vale a escolha do usuário).
  let fonteDoLink = '';
  (() => {
    const p = new URLSearchParams(window.location.search);
    const id = p.get('fonte');
    if (id) {
      fontesConhecidas.set(id, p.get('fonte_nome') || id);
      fonteDoLink = id;
    }
  })();

  function renderizarOpcoesFonte() {
    const sel = document.getElementById('filtroFonte');
    if (!sel) return;
    const atual = fonteDoLink || sel.value;
    fonteDoLink = '';
    const ordenadas = [...fontesConhecidas.entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1])));
    sel.innerHTML = '<option value="">Todas as fontes</option>'
      + ordenadas.map(([id, nome]) => `<option value="${escaparHtml(id)}">${escaparHtml(nome)}</option>`).join('');
    sel.value = fontesConhecidas.has(atual) ? atual : '';
  }

  function registrarFontesDosItens(itens) {
    let novas = false;
    (itens || []).forEach((i) => {
      if (i.fonte_id && !fontesConhecidas.has(i.fonte_id)) {
        fontesConhecidas.set(i.fonte_id, i.fonte_nome || i.fonte_id);
        novas = true;
      }
    });
    if (novas) renderizarOpcoesFonte();
  }

  async function carregarFontesFiltro() {
    try {
      const { itens } = await requisitar('/fontes');
      (itens || []).forEach((f) => fontesConhecidas.set(f.id, f.nome || f.codigo || f.id));
    } catch (_) {
      // sem a rotina de Fontes: as opções saem dos editais carregados
    }
    renderizarOpcoesFonte();
  }

  function parseData(dataAbertura) {
    if (!dataAbertura) return null;
    const d = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(dataAbertura)) ? `${String(dataAbertura).replace(' ', 'T')}Z` : dataAbertura);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function diffDiasData(dataAbertura) {
    const d = parseData(dataAbertura);
    if (!d) return null;
    return Math.ceil((d.getTime() - Date.now()) / 86400000);
  }

  function pillStatus(status) {
    const mapa = {
      qualificado: ['lic-pill--ok', 'Qualificado'],
      aprovado_kanban: ['lic-pill--info', 'No Funil'],
      favorito: ['lic-pill--aviso', '★ Favorito'],
      pendente_ia: ['lic-pill--neutro', 'Aguardando IA'],
      vencido: ['lic-pill--aviso', 'Vencido / Encerrado'],
      descartado_regras: ['lic-pill--erro', 'Descartado'],
      descartado_usuario: ['lic-pill--erro', 'Descartado'],
    };
    const [cls, label] = mapa[status] || ['lic-pill--neutro', status || '—'];
    return `<span class="lic-pill ${cls}">${escaparHtml(label)}</span>`;
  }

  function badgePrazo(dataAbertura) {
    const diffDias = diffDiasData(dataAbertura);
    if (diffDias === null) return '<span class="lic-pill lic-pill--neutro">Sem data</span>';
    if (diffDias < 0) return '<span class="lic-pill lic-pill--neutro">Encerrada</span>';
    if (diffDias === 0) return '<span class="lic-pill lic-pill--erro">Abre hoje</span>';
    if (diffDias <= 7) return `<span class="lic-pill lic-pill--aviso">Abre em ${diffDias}d</span>`;
    return `<span class="lic-pill lic-pill--ok">Abre em ${diffDias}d</span>`;
  }

  function passaFiltroPrazo(dataAbertura, filtroPrazo) {
    if (!filtroPrazo) return true;
    const d = parseData(dataAbertura);
    if (!d) return false;
    const diffMs = d.getTime() - Date.now();
    if (filtroPrazo === 'futuras') return diffMs >= 0;
    if (filtroPrazo === '7dias') return diffMs >= 0 && diffMs <= 7 * 86400000;
    if (filtroPrazo === '15dias') return diffMs >= 0 && diffMs <= 15 * 86400000;
    if (filtroPrazo === 'encerradas') return diffMs < 0;
    return true;
  }

  function passaFiltroKpi(item) {
    if (kpiAtivo === 'urgentes') return passaFiltroPrazo(item.data_abertura, '7dias');
    if (kpiAtivo === 'alta_aderencia') return item.ai_score !== null && item.ai_score !== undefined && Number(item.ai_score) >= 75;
    if (kpiAtivo === 'retificados') return Boolean(item.is_retificado);
    return true;
  }

  function renderBarraAderencia(d) {
    const temIa = d.ai_score !== null && d.ai_score !== undefined;
    const score = temIa ? Number(d.ai_score) : null;
    const lex = Number(d.lexical_score || 0);
    let cls = 'lic-v2-score--neutro';
    if (score !== null) {
      if (score >= 80) cls = 'lic-v2-score--ok';
      else if (score >= 60) cls = 'lic-v2-score--info';
      else cls = 'lic-v2-score--aviso';
    }
    const pct = score !== null ? Math.max(0, Math.min(100, score)) : Math.min(100, lex * 2);
    return `
      <div class="lic-v2-score ${cls}">
        <div class="lic-v2-score-lbl">${score !== null ? `IA: <strong>${score}%</strong>` : 'Aguardando IA'}</div>
        <div class="lic-v2-score-track"><div class="lic-v2-score-fill" style="width:${pct}%"></div></div>
        <div class="lic-v2-score-lex">Léxico: ${lex} pts</div>
      </div>
    `;
  }

  function atualizarKpis(ativos) {
    const fila = ativos.filter((i) => i.status !== 'descartado_usuario');
    const valorTotal = fila.reduce((acc, it) => acc + (it.valor_sigiloso ? 0 : Number(it.valor_estimado || 0)), 0);
    const urgentes = fila.filter((i) => passaFiltroPrazo(i.data_abertura, '7dias')).length;
    const alta = fila.filter((i) => i.ai_score !== null && i.ai_score !== undefined && Number(i.ai_score) >= 75).length;
    const retificados = fila.filter((i) => Boolean(i.is_retificado)).length;

    document.getElementById('kpiFilaQtd').textContent = String(fila.length);
    document.getElementById('kpiFilaValor').textContent = valorTotal > 0 ? formatarMoeda(valorTotal, false) : 'Sem valor';
    document.getElementById('kpiUrgentesQtd').textContent = String(urgentes);
    document.getElementById('kpiAltaQtd').textContent = String(alta);
    document.getElementById('kpiRetificadosQtd').textContent = String(retificados);
  }

  function atualizarContadores(ativos, vencidos, descartados) {
    const fila = ativos.filter((i) => i.status !== 'descartado_usuario');
    document.getElementById('cntFila').textContent = String(fila.length);
    document.getElementById('cntQualificados').textContent = String(ativos.filter((i) => i.status === 'qualificado').length);
    document.getElementById('cntPendentes').textContent = String(ativos.filter((i) => i.status === 'pendente_ia').length);
    document.getElementById('cntFavoritos').textContent = String(ativos.filter((i) => i.status === 'favorito').length);
    document.getElementById('cntKanban').textContent = String(ativos.filter((i) => i.status === 'aprovado_kanban').length);
    document.getElementById('cntVencidos').textContent = String(vencidos.length);
    document.getElementById('cntDescartados').textContent = String(descartados.length);
  }

  function atualizarBarraLote() {
    const barra = document.getElementById('barraLote');
    if (!barra) return;
    const qtd = selecionadosLote.size;
    barra.hidden = qtd === 0;
    document.getElementById('txtQtdLote').textContent = `${qtd} edital(is) selecionado(s)`;
  }

  function aplicarLayoutSplit() {
    const sec = document.getElementById('layoutSplit');
    const painel = document.getElementById('painelRaioX');
    const btnSplit = document.getElementById('btnToggleSplit');
    if (!sec || !painel) return;

    const celular = window.LicitaUI.ehCelular();
    sec.classList.toggle('sem-split', !splitVisivel || modoVisao === 'cards' && !splitVisivel);
    sec.classList.toggle('expandido', splitVisivel && splitExpandido && !celular);
    painel.hidden = !splitVisivel;

    if (btnSplit) {
      btnSplit.classList.toggle('ativo', splitVisivel);
      btnSplit.textContent = splitVisivel ? '◫ Ocultar lateral' : '◫ Barra lateral';
    }
    if (!splitVisivel && lateralTelaCheia) aplicarTelaCheiaLateral(false);
    if (tabela) requestAnimationFrame(() => tabela.redraw());
  }

  function atualizarBotaoModo() {
    const btn = document.getElementById('btnAlternarModo');
    const areaTabela = document.getElementById('areaListaTabela');
    const areaCards = document.getElementById('listaCardsEditais');
    const btnGrupo = document.getElementById('btn-grupo');
    if (modoVisao === 'cards') {
      btn.textContent = '☰ Tabela';
      areaTabela.hidden = true;
      areaCards.hidden = false;
      if (btnGrupo) btnGrupo.disabled = true;
    } else {
      btn.textContent = '▤ Cards';
      areaTabela.hidden = false;
      areaCards.hidden = true;
      if (btnGrupo) btnGrupo.disabled = false;
    }
    aplicarLayoutSplit();
  }

  function renderizarCards(itens) {
    const cont = document.getElementById('listaCardsEditais');
    if (!itens.length) {
      cont.innerHTML = '<div class="lic-estado-vazio"><strong>Nenhum edital encontrado</strong><span>Ajuste os filtros ou selecione outra etapa acima.</span></div>';
      return;
    }
    cont.innerHTML = itens.map((d) => {
      const ret = d.is_retificado ? '<span class="lic-pill lic-pill--aviso">Retificado</span>' : '';
      const checado = selecionadosLote.has(String(d.id)) ? 'checked' : '';
      return `
        <article class="lic-card-edital ${d.id === matchSelecionadoId ? 'ativo' : ''}" data-id="${escaparHtml(d.id)}">
          <div class="lic-edital-row-top">
            <div class="lic-edital-orgao" style="flex:1;min-width:200px;">
              <input type="checkbox" class="lic-v2-chk" data-chk-id="${escaparHtml(d.id)}" ${checado} aria-label="Selecionar edital" />
              <span class="lic-uf-badge">${escaparHtml(d.uf || 'BR')}</span>
              <span>${escaparHtml(d.razao_social_orgao)}</span>
            </div>
            <div class="lic-edital-badges">
              ${ret}
              ${badgePrazo(d.data_abertura)}
              ${pillStatus(d.status)}
            </div>
          </div>
          <div class="lic-objeto-box">${escaparHtml(d.objeto)}</div>
          <div class="lic-edital-row-meta" style="justify-content:space-between;">
            <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;">
              <span><strong>${escaparHtml(d.municipio_nome || '—')}/${escaparHtml(d.uf || '—')}</strong></span>
              <span>${escaparHtml(d.numero_processo)}/${escaparHtml(d.ano || '')}</span>
              <span><strong>${escaparHtml(formatarMoeda(d.valor_estimado, d.valor_sigiloso))}</strong></span>
              <span>${d.ai_score !== null && d.ai_score !== undefined ? `IA: <strong>${d.ai_score}%</strong>` : `Léxico: <strong>${d.lexical_score || 0} pts</strong>`}</span>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button class="btn btn-primary" type="button" data-card-decisao="aprovar_kanban" data-id="${escaparHtml(d.id)}">✓ Funil</button>
              <button class="btn btn-ghost" type="button" data-card-decisao="favoritar" data-id="${escaparHtml(d.id)}">★</button>
              <button class="btn btn-ghost" type="button" data-card-descartar="${escaparHtml(d.id)}">✕</button>
              <button class="btn btn-ghost" type="button" data-card-abrir="${escaparHtml(d.id)}">Raio-X</button>
            </div>
          </div>
        </article>
      `;
    }).join('');

    cont.querySelectorAll('article[data-id]').forEach((card) => {
      card.addEventListener('click', (ev) => {
        if (ev.target.closest('button, input')) return;
        abrirOuAtualizarLateral(card.dataset.id, true);
      });
    });
    cont.querySelectorAll('input[data-chk-id]').forEach((chk) => {
      chk.addEventListener('change', () => alternarSelecaoLote(chk.dataset.chkId, chk.checked));
    });
    cont.querySelectorAll('button[data-card-abrir]').forEach((btn) => {
      btn.addEventListener('click', () => abrirOuAtualizarLateral(btn.dataset.cardAbrir, true));
    });
    cont.querySelectorAll('button[data-card-decisao]').forEach((btn) => {
      btn.addEventListener('click', () => decidirUm(btn.dataset.id, btn.dataset.cardDecisao));
    });
    cont.querySelectorAll('button[data-card-descartar]').forEach((btn) => {
      btn.addEventListener('click', () => abrirModalDescarte([btn.dataset.cardDescartar]));
    });
  }

  function alternarSelecaoLote(id, marcado) {
    const chave = String(id);
    if (marcado) selecionadosLote.add(chave);
    else selecionadosLote.delete(chave);
    atualizarBarraLote();
  }

  function montarTabela(itens) {
    itensVisiveis = itens;
    document.getElementById('totalMatches').textContent = `(${itens.length})`;
    atualizarBotaoModo();

    if (modoVisao === 'cards') {
      renderizarCards(itens);
      return;
    }

    if (tabela) {
      tabela.replaceData(itens);
      requestAnimationFrame(() => tabela.redraw());
      return;
    }

    tabela = new Tabulator('#gradeMatches', {
      movableColumns: true,
      data: itens,
      layout: 'fitColumns',
      height: '100%',
      selectableRows: 1,
      groupBy: gp ? gp.getActiveFields() : [],
      groupToggleElement: 'header',
      groupStartOpen: true,
      groupHeader: window.LicitaUI.cabecalhoGrupo(ROTULOS_ETAPA),
      placeholder: 'Nenhum edital encontrado nesta etapa com os filtros atuais.',
      columns: window.LicitaUI.colunasParaTela([
        {
          title: '<input type="checkbox" id="chkHeaderTodos" class="lic-v2-chk" aria-label="Selecionar todos" />',
          field: '_sel',
          celular: false,
          width: 34,
          hozAlign: 'center',
          headerSort: false,
          formatter: (cell) => {
            const id = String(cell.getRow().getData().id);
            return `<input type="checkbox" class="lic-v2-chk lic-v2-row-chk" data-id="${escaparHtml(id)}" ${selecionadosLote.has(id) ? 'checked' : ''} aria-label="Selecionar linha" />`;
          },
          cellClick: (e, cell) => {
            e.stopPropagation();
            const chk = e.target.closest('input.lic-v2-row-chk');
            if (!chk) return;
            alternarSelecaoLote(cell.getRow().getData().id, chk.checked);
          },
        },
        {
          title: 'UF',
          field: 'uf',
          celular: false,
          width: 52,
          headerFilter: 'input',
          headerFilterPlaceholder: 'UF',
          headerFilterFunc: window.LicitaUI.filtroCampos('uf'),
          hozAlign: 'center',
          formatter: (c) => `<span class="lic-uf-badge">${escaparHtml(c.getValue() || 'BR')}</span>`,
        },
        {
          title: 'Órgão, Município & Objeto',
          field: 'objeto',
          celular: { minWidth: 180 },
          minWidth: 200,
          widthGrow: 3,
          headerFilter: 'input',
          headerFilterPlaceholder: 'Órgão, cidade, segmento ou objeto...',
          headerFilterFunc: window.LicitaUI.filtroCampos('razao_social_orgao', 'objeto', 'municipio_nome', 'fonte_segmento'),
          formatter: (cell) => {
            const d = cell.getRow().getData();
            const ret = d.is_retificado ? ' <span class="lic-pill lic-pill--aviso">Retificado</span>' : '';
            const sub = [d.municipio_nome, d.fonte_segmento, d.perfil_nome].filter(Boolean).join(' · ');
            return `
              <div class="lic-edital-card-row">
                <div class="lic-edital-orgao" style="white-space:normal;">${escaparHtml(d.razao_social_orgao)}${ret}</div>
                <div style="font-size:11.5px;color:var(--text-lo);">${escaparHtml(sub)}</div>
                <div class="lic-edital-obj">${escaparHtml(d.objeto)}</div>
              </div>
            `;
          },
        },
        {
          title: 'Processo / Fonte',
          field: 'numero_processo',
          celular: false,
          minWidth: 110,
          widthGrow: 1,
          headerFilter: 'input',
          headerFilterPlaceholder: 'Processo, fonte...',
          headerFilterFunc: window.LicitaUI.filtroCampos('numero_processo', 'ano', 'modalidade', 'fonte_nome', 'fonte_entidade'),
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return `
              <div style="font-size:12px;">
                <div style="font-weight:700;color:var(--text-hi);">${escaparHtml(d.numero_processo)}/${escaparHtml(d.ano || '')}</div>
                <div style="color:var(--text-lo);">${escaparHtml(d.modalidade || '')}</div>
                <div style="color:var(--text-md);margin-top:2px;">${escaparHtml(d.fonte_nome || d.fonte_entidade || '')}</div>
              </div>
            `;
          },
        },
        {
          title: 'Valor Est.',
          field: 'valor_estimado',
          celular: false,
          width: 105,
          hozAlign: 'right',
          headerFilter: 'list',
          headerFilterPlaceholder: 'Qualquer valor',
          // Sem opção vazia com texto: o "×" limpa. Uma opção '' rotulada fica escrita na caixa e o
          // protetor de autopreenchimento (grid-group-panel.js) limpa de novo a cada desenho: tela congela.
          headerFilterParams: {
            values: { '100000': '≥ R$ 100 mil', '500000': '≥ R$ 500 mil', '1000000': '≥ R$ 1 milhão' },
            clearable: true,
          },
          headerFilterFunc: (headerValue, _rowValue, rowData) => {
            if (!headerValue) return true;
            if (rowData.valor_sigiloso) return false;
            return Number(rowData.valor_estimado || 0) >= Number(headerValue);
          },
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return `<strong class="lic-v2-num" style="font-size:12.5px;">${escaparHtml(formatarMoeda(d.valor_estimado, d.valor_sigiloso))}</strong>`;
          },
        },
        {
          title: 'Abertura / Prazo',
          field: 'data_abertura',
          celular: { width: 112 },
          width: 120,
          headerFilter: 'list',
          headerFilterPlaceholder: 'Qualquer prazo',
          headerFilterParams: {
            values: { futuras: 'Abertas / Futuras', '7dias': 'Abre em ≤ 7d', '15dias': 'Abre em ≤ 15d', encerradas: 'Encerradas' },
            clearable: true,
          },
          headerFilterFunc: (headerValue, rowValue) => passaFiltroPrazo(rowValue, headerValue),
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return `
              <div style="font-size:12px;display:flex;flex-direction:column;gap:4px;align-items:flex-start;">
                ${badgePrazo(d.data_abertura)}
                <span class="lic-v2-num" style="color:var(--text-lo);">${escaparHtml(formatarData(d.data_abertura))}</span>
              </div>
            `;
          },
        },
        {
          title: 'Etapa / Aderência',
          field: 'ai_score',
          celular: false,
          width: 126,
          headerFilter: 'list',
          headerFilterPlaceholder: 'Todas',
          headerFilterParams: {
            values: {
              'ia_80': 'IA ≥ 80%',
              'ia_60': 'IA ≥ 60%',
              ...ROTULOS_ETAPA,
            },
            clearable: true,
          },
          headerFilterFunc: (headerValue, _rowValue, rowData) => {
            if (!headerValue) return true;
            if (headerValue === 'ia_80') return Number(rowData.ai_score ?? -1) >= 80;
            if (headerValue === 'ia_60') return Number(rowData.ai_score ?? -1) >= 60;
            return rowData.status === headerValue;
          },
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return `
              <div style="display:flex;flex-direction:column;gap:4px;align-items:flex-start;">
                ${pillStatus(d.status)}
                ${renderBarraAderencia(d)}
              </div>
            `;
          },
        },
        {
          title: 'Ações',
          field: 'id',
          celular: false,
          width: 96,
          headerSort: false,
          hozAlign: 'right',
          formatter: (cell) => {
            const d = cell.getRow().getData();
            const favAtivo = d.status === 'favorito' ? 'ativo' : '';
            return `
              <div class="lic-v2-row-acoes">
                <button class="lic-v2-act lic-v2-act--ok" type="button" data-row-decisao="aprovar_kanban" title="Aprovar p/ Funil">✓</button>
                <button class="lic-v2-act ${favAtivo}" type="button" data-row-decisao="favoritar" title="Favoritar">★</button>
                <button class="lic-v2-act lic-v2-act--erro" type="button" data-row-descartar="1" title="Descartar com motivo">✕</button>
              </div>
            `;
          },
          cellClick: (e, cell) => {
            const btnDec = e.target.closest('[data-row-decisao]');
            const btnDesc = e.target.closest('[data-row-descartar]');
            if (!btnDec && !btnDesc) return;
            e.stopPropagation();
            const id = cell.getRow().getData().id;
            if (btnDec) decidirUm(id, btnDec.dataset.rowDecisao);
            else if (btnDesc) abrirModalDescarte([id]);
          },
        },
      ]),
    });

    tabela.on('rowClick', (e, row) => {
      if (e.target.closest('input, button')) return;
      abrirOuAtualizarLateral(row.getData().id, true);
    });

    tabela.on('tableBuilt', () => {
      const chkAll = document.getElementById('chkHeaderTodos');
      if (chkAll) {
        chkAll.addEventListener('click', (ev) => ev.stopPropagation());
        chkAll.addEventListener('change', (ev) => {
          const vis = tabela.getData('active') || itensVisiveis;
          vis.forEach((it) => {
            if (ev.target.checked) selecionadosLote.add(String(it.id));
            else selecionadosLote.delete(String(it.id));
          });
          atualizarBarraLote();
          tabela.redraw(true);
        });
      }
    });

    tabela.on('dataFiltered', (_filters, rows) => {
      sincronizarLateralComLista((rows || []).map((r) => r.getData()));
    });

    if (gp) {
      gp.refresh();
      gp.applyToTable();
    }
  }

  function limparLateral() {
    matchSelecionadoId = null;
    const painel = document.getElementById('painelRaioXConteudo');
    if (painel) {
      painel.innerHTML = `
        <div class="lic-estado-vazio">
          <strong>Selecione um edital</strong>
          <span>Clique em qualquer linha à esquerda (ou use ↑ / ↓) para ver o Raio-X completo, parecer da IA e anexos.</span>
        </div>
      `;
    }
  }

  function sincronizarLateralComLista(lista) {
    if (!Array.isArray(lista) || lista.length === 0) {
      limparLateral();
      return;
    }
    const aindaExiste = matchSelecionadoId && lista.some((i) => String(i.id) === String(matchSelecionadoId));
    if (!aindaExiste) {
      if (splitVisivel && !window.LicitaUI.ehCelular()) {
        abrirOuAtualizarLateral(lista[0].id, false);
      } else {
        limparLateral();
      }
    }
  }

  function aplicarFiltrosLocais() {
    const filtrados = todosItensBrutos.filter(passaFiltroKpi);
    montarTabela(filtrados);
    sincronizarLateralComLista(filtrados);
  }

  async function carregarLista() {
    const qsBase = new URLSearchParams();
    const busca = document.getElementById('filtroBusca').value.trim();
    const segmento = document.getElementById('filtroSegmento').value;
    const fonte = document.getElementById('filtroFonte').value;

    if (busca) qsBase.set('busca', busca);
    if (segmento) qsBase.set('segmento', segmento);
    if (fonte) qsBase.set('source_id', fonte);

    const qsAtivos = new URLSearchParams(qsBase);
    const qsVenc = new URLSearchParams(qsBase);
    qsVenc.set('status', 'vencido');
    const qsDesc = new URLSearchParams(qsBase);
    qsDesc.set('status', 'descartado_regras|descartado_usuario');

    try {
      const [resAtivos, resVenc, resDesc] = await Promise.all([
        requisitar(`/matches?${qsAtivos.toString()}`),
        requisitar(`/matches?${qsVenc.toString()}`),
        requisitar(`/matches?${qsDesc.toString()}`),
      ]);
      const ativos = resAtivos.itens || [];
      const vencidos = resVenc.itens || [];
      const descartados = resDesc.itens || [];
      registrarFontesDosItens([...ativos, ...vencidos, ...descartados]);
      ativosCache = ativos;
      atualizarKpis(ativos);
      atualizarContadores(ativos, vencidos, descartados);

      if (!statusAtivo) {
        todosItensBrutos = ativos.filter((i) => i.status !== 'descartado_usuario');
      } else if (statusAtivo === 'vencido') {
        todosItensBrutos = vencidos;
      } else if (statusAtivo === 'descartado_regras|descartado_usuario') {
        todosItensBrutos = descartados;
      } else {
        todosItensBrutos = ativos.filter((i) => i.status === statusAtivo);
      }
      aplicarFiltrosLocais();
    } catch (err) {
      document.getElementById('painelRaioXConteudo').innerHTML = `<div class="lic-estado-vazio"><strong>Erro ao carregar</strong><span>${escaparHtml(err.message)}</span></div>`;
    }
  }

  async function abrirOuAtualizarLateral(id, forcarAbrir = true) {
    matchSelecionadoId = id;
    if (forcarAbrir && !splitVisivel) {
      splitVisivel = true;
      try { localStorage.setItem(SPLIT_KEY, '1'); } catch (_) {}
      aplicarLayoutSplit();
    }

    if (tabela) {
      tabela.deselectRow();
      const row = tabela.getRows().find((r) => r.getData().id === id);
      if (row) row.select();
    }

    const painel = document.getElementById('painelRaioXConteudo');
    painel.innerHTML = '<div class="lic-drawer-body"><div class="lic-estado-vazio"><strong>Carregando detalhes do edital...</strong></div></div>';

    try {
      const { item } = await requisitar(`/matches/${encodeURIComponent(id)}`);
      const idx = itensVisiveis.findIndex((i) => i.id === id);
      const temAnterior = idx > 0;
      const temProximo = idx >= 0 && idx < itensVisiveis.length - 1;

      const termos = (item.matched_terms || [])
        .map((t) => `<span class="tag-termo">${escaparHtml(t)}</span>`)
        .join('');
      const alertas = (item.ai_analysis?.riscos_e_alertas || [])
        .map((a) => `<div class="alerta-vermelho">${escaparHtml(a)}</div>`)
        .join('');

      const anexosHtml = (item.anexos || []).length
        ? (item.anexos || []).map((a) => {
          const href = a.status_download === 'baixado'
            ? window.LicitaUI.comEmpresa(`/app/ia-licita/api/anexos/${encodeURIComponent(a.id)}/download`)
            : a.url_origem;
          return `
            <div class="lic-anexo-item">
              <div style="min-width:0;">
                <div style="font-size:12.5px;font-weight:600;color:var(--text-hi);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escaparHtml(a.nome_arquivo)}</div>
                <small style="color:var(--text-lo);">${escaparHtml(a.tipo_documento || 'documento')}${a.total_paginas ? ` · ${a.total_paginas} pág.` : ''}</small>
              </div>
              ${href ? `<a class="btn btn-ghost" style="height:28px;padding:0 10px;font-size:12px;flex-shrink:0;" href="${escaparHtml(href)}" target="_blank" rel="noopener">⬇ Baixar</a>` : ''}
            </div>
          `;
        }).join('')
        : `<p style="font-size:12.5px;color:var(--text-lo);margin:0;">Nenhum anexo armazenado.${item.url_oficial ? ' Clique em <strong>Portal ↗</strong> para acessar os documentos na origem.' : ''}</p>`;

      painel.innerHTML = `
        <div class="lic-drawer-hdr">
          <div style="min-width:0;flex:1;">
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:4px;">
              <span class="lic-uf-badge">${escaparHtml(item.uf || 'BR')}</span>
              <span style="font-size:12px;color:var(--text-lo);">${escaparHtml(item.perfil_nome || 'Perfil padrão')} · CNPJ ${escaparHtml(item.cnpj_orgao || 'N/I')}</span>
              ${badgePrazo(item.data_abertura)}
              ${pillStatus(item.status)}
            </div>
            <div style="font-size:15px;font-weight:800;color:var(--text-hi);line-height:1.3;">${escaparHtml(item.razao_social_orgao)}</div>
          </div>
          <div style="display:flex;gap:4px;align-items:center;flex-shrink:0;">
            <button class="btn btn-ghost" type="button" id="btnLatAnt" ${temAnterior ? '' : 'disabled'} title="Anterior (↑)" style="height:28px;padding:0 8px;font-size:12px;">←</button>
            <button class="btn btn-ghost" type="button" id="btnLatProx" ${temProximo ? '' : 'disabled'} title="Próximo (↓)" style="height:28px;padding:0 8px;font-size:12px;">→</button>
            <button class="btn btn-ghost" type="button" id="btnLatExpandir" title="Expandir/Reduzir painel" style="height:28px;padding:0 8px;font-size:12px;">${splitExpandido ? '⤡' : '⤢'}</button>
            <button class="btn btn-ghost" type="button" id="btnLatFechar" title="Ocultar barra lateral" style="height:28px;padding:0 8px;font-size:12px;font-weight:800;">✕</button>
          </div>
        </div>

        <div class="lic-drawer-body">
          <div class="lic-acoes-row" style="margin-bottom:14px;">
            <button class="btn btn-primary" type="button" data-decisao="aprovar_kanban">✓ Aprovar p/ Funil</button>
            <button class="btn btn-ghost" type="button" data-decisao="favoritar">★ Favoritar</button>
            <button class="btn btn-ghost" type="button" id="btnLatDescartar">✕ Descartar</button>
            <button class="btn btn-ghost" type="button" id="btnLadoALado">📄 Analisar &amp; IA</button>
            ${item.url_oficial ? `<a class="btn btn-ghost" href="${escaparHtml(item.url_oficial)}" target="_blank" rel="noopener">Portal ↗</a>` : ''}
          </div>

          <div class="lic-meta-grid">
            <div><span>Processo / Modalidade</span><strong>${escaparHtml(item.numero_processo)}/${escaparHtml(item.ano)} · ${escaparHtml(item.modalidade)}</strong></div>
            <div><span>Localidade</span><strong>${escaparHtml(item.municipio_nome || '—')} / ${escaparHtml(item.uf || '—')}</strong></div>
            <div><span>Valor Estimado</span><strong class="lic-v2-num">${escaparHtml(formatarMoeda(item.valor_estimado, item.valor_sigiloso))}</strong></div>
            <div><span>Abertura</span><strong class="lic-v2-num">${escaparHtml(formatarData(item.data_abertura))}</strong></div>
          </div>

          ${item.motivo_descarte ? `<div class="alerta-vermelho" style="margin-top:12px;"><strong>Motivo da classificação:</strong> ${escaparHtml(item.motivo_descarte)}</div>` : ''}

          ${alertas ? `<div class="lic-raiox-secao"><h4>Alertas Críticos</h4>${alertas}</div>` : ''}

          ${item.ai_analysis?.parecer_executivo ? `<div class="lic-raiox-secao"><h4>Parecer da IA (Nota ${escaparHtml(item.ai_score ?? '—')}%)</h4><p style="font-size:13px;line-height:1.6;color:var(--text-md);margin:0;">${escaparHtml(item.ai_analysis.parecer_executivo)}</p></div>` : ''}

          <div class="lic-raiox-secao">
            <h4>Objeto Completo</h4>
            <div class="lic-objeto-box">${escaparHtml(item.objeto)}</div>
          </div>

          <div class="lic-raiox-secao">
            <h4>Anexos e Edital (${(item.anexos || []).length})</h4>
            <div>${anexosHtml}</div>
          </div>

          <div class="lic-raiox-secao">
            <h4>Palavras-chave encontradas (${escaparHtml(item.lexical_score || 0)} pts)</h4>
            <div>${termos || '<em style="color:var(--text-lo);font-size:12.5px;">Nenhum termo do perfil encontrado neste objeto.</em>'}</div>
          </div>
        </div>
      `;

      document.getElementById('btnLatFechar').addEventListener('click', () => {
        splitVisivel = false;
        splitExpandido = false;
        try { localStorage.setItem(SPLIT_KEY, '0'); } catch (_) {}
        aplicarLayoutSplit();
      });
      document.getElementById('btnLatExpandir').addEventListener('click', () => {
        splitExpandido = !splitExpandido;
        aplicarLayoutSplit();
        document.getElementById('btnLatExpandir').textContent = splitExpandido ? '⤡' : '⤢';
      });
      document.getElementById('btnLatAnt').addEventListener('click', () => {
        if (temAnterior) abrirOuAtualizarLateral(itensVisiveis[idx - 1].id, true);
      });
      document.getElementById('btnLatProx').addEventListener('click', () => {
        if (temProximo) abrirOuAtualizarLateral(itensVisiveis[idx + 1].id, true);
      });
      document.getElementById('btnLatDescartar').addEventListener('click', () => abrirModalDescarte([item.id]));

      painel.querySelectorAll('button[data-decisao]').forEach((btn) => {
        btn.addEventListener('click', () => decidirUm(item.id, btn.dataset.decisao));
      });

      document.getElementById('btnLadoALado').addEventListener('click', () => {
        const url = `/app/ia-licita/edital.html?match=${encodeURIComponent(item.id)}`;
        if (window.parent && typeof window.parent.abrirAbaLicita === 'function') {
          window.parent.abrirAbaLicita(`edital_${item.id}`, `Edital ${item.numero_processo}/${item.ano}`, url);
        } else {
          window.open(url, '_blank');
        }
      });
    } catch (err) {
      painel.innerHTML = `<div class="lic-drawer-body"><div class="lic-estado-vazio"><strong>Erro</strong><span>${escaparHtml(err.message)}</span></div></div>`;
    }
  }

  async function decidirUm(id, decisao, motivoDescarte) {
    await requisitar(`/matches/${encodeURIComponent(id)}/decisao`, {
      method: 'PATCH',
      body: JSON.stringify({ decisao, ...(motivoDescarte ? { motivo_descarte: motivoDescarte } : {}) }),
    });
    selecionadosLote.delete(String(id));
    atualizarBarraLote();
    await carregarLista();
    if (splitVisivel) {
      const aindaVisivel = itensVisiveis.some((i) => i.id === id);
      if (aindaVisivel) await abrirOuAtualizarLateral(id, false);
      else if (itensVisiveis.length > 0) await abrirOuAtualizarLateral(itensVisiveis[0].id, false);
    }
  }

  async function decidirLote(ids, decisao, motivoDescarte) {
    await Promise.all(ids.map((id) => requisitar(`/matches/${encodeURIComponent(id)}/decisao`, {
      method: 'PATCH',
      body: JSON.stringify({ decisao, ...(motivoDescarte ? { motivo_descarte: motivoDescarte } : {}) }),
    })));
    ids.forEach((id) => selecionadosLote.delete(String(id)));
    atualizarBarraLote();
    await carregarLista();
  }

  function abrirModalDescarte(ids) {
    idsParaDescarte = (ids || []).map(String);
    if (!idsParaDescarte.length) return;
    document.getElementById('subtituloModalDescarte').textContent = idsParaDescarte.length > 1
      ? `Descartando ${idsParaDescarte.length} editais selecionados. Escolha o motivo:`
      : 'Selecione o motivo para registrar na auditoria e melhorar a triagem:';
    document.getElementById('inputMotivoOutro').value = '';
    document.getElementById('modalDescarte').hidden = false;
  }

  function fecharModalDescarte() {
    document.getElementById('modalDescarte').hidden = true;
    idsParaDescarte = [];
  }

  document.getElementById('btnFecharModalDescarte').addEventListener('click', fecharModalDescarte);
  document.getElementById('modalDescarte').addEventListener('click', (e) => {
    if (e.target.id === 'modalDescarte') fecharModalDescarte();
  });
  document.querySelectorAll('.lic-v2-motivo-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ids = [...idsParaDescarte];
      const motivo = btn.dataset.motivo;
      fecharModalDescarte();
      if (ids.length === 1) await decidirUm(ids[0], 'descartar', motivo);
      else await decidirLote(ids, 'descartar', motivo);
    });
  });
  document.getElementById('btnConfirmarMotivoOutro').addEventListener('click', async () => {
    const motivo = document.getElementById('inputMotivoOutro').value.trim() || 'Descartado pelo usuário';
    const ids = [...idsParaDescarte];
    fecharModalDescarte();
    if (ids.length === 1) await decidirUm(ids[0], 'descartar', motivo);
    else await decidirLote(ids, 'descartar', motivo);
  });

  // Eventos de UI
  document.getElementById('btnAlternarModo').addEventListener('click', () => {
    modoVisao = modoVisao === 'tabela' ? 'cards' : 'tabela';
    try { localStorage.setItem(MODO_KEY, modoVisao); } catch (_) {}
    aplicarFiltrosLocais();
  });

  document.getElementById('btnToggleSplit').addEventListener('click', () => {
    splitVisivel = !splitVisivel;
    if (!splitVisivel) splitExpandido = false;
    try { localStorage.setItem(SPLIT_KEY, splitVisivel ? '1' : '0'); } catch (_) {}
    aplicarLayoutSplit();
    if (splitVisivel && !matchSelecionadoId && itensVisiveis.length > 0) {
      abrirOuAtualizarLateral(itensVisiveis[0].id, false);
    }
  });

  document.getElementById('btnTelaCheiaLateral').addEventListener('click', () => {
    aplicarTelaCheiaLateral(!lateralTelaCheia);
  });

  document.getElementById('btnTelaCheiaDupla').addEventListener('click', () => {
    aplicarTelaCheiaDupla(!duplaTelaCheia);
  });

  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) {
      if (lateralTelaCheia) aplicarTelaCheiaLateral(false);
      if (duplaTelaCheia) aplicarTelaCheiaDupla(false);
    }
  });

  document.querySelectorAll('.lic-v2-kpi').forEach((card) => {
    card.addEventListener('click', () => {
      document.querySelectorAll('.lic-v2-kpi').forEach((c) => c.classList.remove('ativo'));
      card.classList.add('ativo');
      kpiAtivo = card.dataset.kpi || 'todos';
      if (statusAtivo === 'vencido' || statusAtivo === 'descartado_regras|descartado_usuario') {
        statusAtivo = '';
        document.querySelectorAll('.lic-tab-pill').forEach((b) => b.classList.toggle('ativo', (b.dataset.status || '') === ''));
        carregarLista();
      } else {
        aplicarFiltrosLocais();
      }
    });
  });

  document.getElementById('tabsStatus').addEventListener('click', (e) => {
    const btn = e.target.closest('.lic-tab-pill');
    if (!btn) return;
    document.querySelectorAll('.lic-tab-pill').forEach((b) => b.classList.remove('ativo'));
    btn.classList.add('ativo');
    statusAtivo = btn.dataset.status || '';
    matchSelecionadoId = null;
    selecionadosLote.clear();
    atualizarBarraLote();
    carregarLista();
  });

  document.getElementById('btnLimparLote').addEventListener('click', () => {
    selecionadosLote.clear();
    const chkAll = document.getElementById('chkHeaderTodos');
    if (chkAll) chkAll.checked = false;
    atualizarBarraLote();
    if (tabela) tabela.redraw(true);
    else renderizarCards(itensVisiveis);
  });

  document.querySelectorAll('[data-bulk]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ids = [...selecionadosLote];
      if (!ids.length) return;
      const acao = btn.dataset.bulk;
      if (acao === 'descartar') abrirModalDescarte(ids);
      else decidirLote(ids, acao);
    });
  });

  document.getElementById('btnLimparFiltros').addEventListener('click', () => {
    document.getElementById('filtroBusca').value = '';
    document.getElementById('filtroSegmento').value = '';
    document.getElementById('filtroFonte').value = '';
    kpiAtivo = 'todos';
    document.querySelectorAll('.lic-v2-kpi').forEach((c) => c.classList.toggle('ativo', c.dataset.kpi === 'todos'));
    if (tabela && typeof tabela.clearHeaderFilter === 'function') tabela.clearHeaderFilter();
    carregarLista();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (duplaTelaCheia) {
        aplicarTelaCheiaDupla(false);
        return;
      }
      if (lateralTelaCheia) {
        aplicarTelaCheiaLateral(false);
        return;
      }
      if (!document.getElementById('modalDescarte').hidden) {
        fecharModalDescarte();
        return;
      }
    }
    if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    if (!itensVisiveis.length) return;
    e.preventDefault();
    const idx = itensVisiveis.findIndex((i) => i.id === matchSelecionadoId);
    const prox = e.key === 'ArrowDown'
      ? Math.min(itensVisiveis.length - 1, idx + 1)
      : Math.max(0, idx <= 0 ? 0 : idx - 1);
    abrirOuAtualizarLateral(itensVisiveis[prox].id, false);
  });

  let buscaTimer = null;
  document.getElementById('filtroBusca').addEventListener('input', () => {
    clearTimeout(buscaTimer);
    buscaTimer = setTimeout(carregarLista, 300);
  });
  document.getElementById('filtroSegmento').addEventListener('change', carregarLista);
  document.getElementById('filtroFonte').addEventListener('change', carregarLista);
  document.getElementById('btnAtualizar').addEventListener('click', (ev) => window.LicitaUI.comGiro(ev.currentTarget, carregarLista));

  aplicarLayoutSplit();
  carregarSegmentosFiltro();
  renderizarOpcoesFonte();
  carregarFontesFiltro();
  carregarLista();

  if (typeof io === 'function') {
    const socket = io('/licita', window.LicitaUI.opcoesSocket());
    socket.on('edital:qualificado', () => carregarLista());
    socket.on('edital:retificado', () => carregarLista());
  }
})();
