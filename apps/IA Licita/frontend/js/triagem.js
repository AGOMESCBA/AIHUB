'use strict';

// J2A Consultoria — Inbox Ampla de Editais Captados (Tabela 100% / Cards + Gaveta Ampla + Aba Vencidos).

(() => {
  const { escaparHtml, formatarMoeda, formatarData, requisitar } = window.LicitaUI;
  const UFS = ['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'];
  const MODO_KEY = 'licita_triagem_modo_visao';

  const selectUf = document.getElementById('filtroUf');
  UFS.forEach((uf) => {
    const opt = document.createElement('option');
    opt.value = uf;
    opt.textContent = uf;
    selectUf.appendChild(opt);
  });

  let tabela = null;
  let matchSelecionadoId = null;
  let statusAtivo = '';
  let todosItensBrutos = [];
  let itensVisiveis = [];
  let modoVisao = 'tabela';
  let drawerAberto = false;
  let drawerExpandido = false;

  try {
    const salvo = localStorage.getItem(MODO_KEY);
    if (salvo === 'cards' || salvo === 'tabela') modoVisao = salvo;
    else if (window.LicitaUI.ehCelular()) modoVisao = 'cards'; // celular sem escolha salva: cards leem melhor
  } catch (_) {}

  // Nomes das etapas para o filtro da coluna e para o título dos grupos.
  const ROTULOS_ETAPA = {
    qualificado: 'Qualificado', aprovado_kanban: 'No Funil', favorito: 'Favorito', pendente_ia: 'Aguardando IA',
    vencido: 'Vencido / Encerrado', descartado_regras: 'Descartado (Regras)', descartado_usuario: 'Descartado (Usuário)',
  };

  const gp = window.LicitaUI.iniciarAgrupamentoGrid({
    storageKey: 'licita_triagem_group',
    allFields: [
      { field: 'fonte_segmento', label: 'Segmento' },
      { field: 'fonte_entidade', label: 'Entidade / Pilar' },
      { field: 'uf', label: 'UF' },
      { field: 'municipio_nome', label: 'Município' },
      { field: 'status', label: 'Etapa' },
      { field: 'modalidade', label: 'Modalidade' },
      { field: 'perfil_nome', label: 'Perfil' },
    ],
    getTable: () => tabela,
  });

  // Filtro por fonte (mesma regra da Nova Visão): opções do cadastro de fontes quando o usuário tem a
  // rotina de Fontes; sem ela, das fontes presentes nos editais carregados. ?fonte= vale só na abertura.
  const fontesConhecidas = new Map();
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

  function pillStatus(status) {
    const mapa = {
      qualificado: ['lic-pill--ok', 'Qualificado'],
      aprovado_kanban: ['lic-pill--info', 'No Funil'],
      favorito: ['lic-pill--aviso', 'Favorito'],
      pendente_ia: ['lic-pill--neutro', 'Aguardando IA'],
      vencido: ['lic-pill--aviso', 'Vencido / Encerrado'],
      descartado_regras: ['lic-pill--erro', 'Descartado'],
      descartado_usuario: ['lic-pill--erro', 'Descartado'],
    };
    const [cls, label] = mapa[status] || ['lic-pill--neutro', status || '—'];
    return `<span class="lic-pill ${cls}">${escaparHtml(label)}</span>`;
  }

  function badgePrazo(dataAbertura) {
    if (!dataAbertura) return '<span class="lic-pill lic-pill--neutro">Sem data</span>';
    const d = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(dataAbertura)) ? `${String(dataAbertura).replace(' ', 'T')}Z` : dataAbertura);
    if (Number.isNaN(d.getTime())) return '';
    const diffDias = Math.ceil((d.getTime() - Date.now()) / 86400000);
    if (diffDias < 0) return '<span class="lic-pill lic-pill--neutro">Encerrada</span>';
    if (diffDias === 0) return '<span class="lic-pill lic-pill--erro">Abre hoje</span>';
    if (diffDias <= 7) return `<span class="lic-pill lic-pill--aviso">Abre em ${diffDias}d</span>`;
    return `<span class="lic-pill lic-pill--ok">Abre em ${diffDias}d</span>`;
  }

  function passaFiltroPrazo(dataAbertura, filtroPrazo) {
    if (!filtroPrazo) return true;
    if (!dataAbertura) return false;
    const d = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(dataAbertura)) ? `${String(dataAbertura).replace(' ', 'T')}Z` : dataAbertura);
    if (Number.isNaN(d.getTime())) return false;
    const diffMs = d.getTime() - Date.now();
    if (filtroPrazo === 'futuras') return diffMs >= 0;
    if (filtroPrazo === '7dias') return diffMs >= 0 && diffMs <= 7 * 86400000;
    if (filtroPrazo === 'encerradas') return diffMs < 0;
    return true;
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
  }

  function fecharDrawer() {
    drawerAberto = false;
    document.getElementById('drawerBackdrop').hidden = true;
    const painel = document.getElementById('painelRaioX');
    painel.hidden = true;
    painel.classList.remove('expandida');
    drawerExpandido = false;
  }

  function renderizarCards(itens) {
    const cont = document.getElementById('listaCardsEditais');
    if (!itens.length) {
      cont.innerHTML = '<div class="lic-estado-vazio"><strong>Nenhum edital encontrado</strong><span>Ajuste os filtros ou selecione outra etapa acima.</span></div>';
      return;
    }
    cont.innerHTML = itens.map((d) => {
      const ret = d.is_retificado ? '<span class="lic-pill lic-pill--aviso">Retificado</span>' : '';
      const aderencia = d.ai_score !== null && d.ai_score !== undefined
        ? `IA: <strong>${d.ai_score}%</strong>`
        : `Filtro: <strong>${d.lexical_score || 0} pts</strong>`;
      return `
        <article class="lic-card-edital ${d.id === matchSelecionadoId ? 'ativo' : ''}" data-id="${escaparHtml(d.id)}">
          <div class="lic-edital-row-top">
            <div class="lic-edital-orgao" style="flex:1;min-width:220px;">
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
            <div style="display:flex;gap:12px;flex-wrap:wrap;">
              <span><strong>${escaparHtml(d.numero_processo)}/${escaparHtml(d.ano || '')}</strong> · ${escaparHtml(d.modalidade || '')}</span>
              <span>Fonte: <strong>${escaparHtml(d.fonte_nome || d.fonte_entidade || '—')}</strong></span>
              <span>Valor: <strong>${escaparHtml(formatarMoeda(d.valor_estimado, d.valor_sigiloso))}</strong></span>
              <span>Abertura: <strong>${escaparHtml(formatarData(d.data_abertura))}</strong></span>
              <span>${aderencia}</span>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button class="btn btn-primary" type="button" data-card-decisao="aprovar_kanban" data-id="${escaparHtml(d.id)}">✓ Funil</button>
              <button class="btn btn-ghost" type="button" data-card-decisao="descartar" data-id="${escaparHtml(d.id)}">✕ Descartar</button>
              <button class="btn btn-ghost" type="button" data-card-abrir="${escaparHtml(d.id)}">Ler Completo ⤢</button>
            </div>
          </div>
        </article>
      `;
    }).join('');

    cont.querySelectorAll('button[data-card-abrir]').forEach((btn) => {
      btn.addEventListener('click', () => carregarRaioX(btn.dataset.cardAbrir, true));
    });
    cont.querySelectorAll('button[data-card-decisao]').forEach((btn) => {
      btn.addEventListener('click', () => decidir(btn.dataset.id, btn.dataset.cardDecisao));
    });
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
      height: '74vh',
      selectableRows: 1,
      groupBy: gp ? gp.getActiveFields() : [],
      groupHeader: window.LicitaUI.cabecalhoGrupo(ROTULOS_ETAPA),
      groupStartOpen: true,
      placeholder: 'Nenhum edital encontrado nesta etapa com os filtros atuais.',
      columns: window.LicitaUI.colunasParaTela([
        {
          title: 'UF',
          field: 'uf',
          celular: false,
          width: 64,
          headerFilter: 'input',
          headerFilterPlaceholder: 'UF',
          headerFilterFunc: window.LicitaUI.filtroCampos('uf'),
          hozAlign: 'center',
          formatter: (c) => `<span class="lic-uf-badge">${escaparHtml(c.getValue() || 'BR')}</span>`,
        },
        {
          title: 'Órgão & Objeto',
          field: 'objeto',
          celular: { minWidth: 180 },
          minWidth: 340,
          widthGrow: 3,
          headerFilter: 'input',
          headerFilterPlaceholder: 'Órgão, objeto ou município...',
          headerFilterFunc: window.LicitaUI.filtroCampos('razao_social_orgao', 'objeto', 'municipio_nome'),
          formatter: (cell) => {
            const d = cell.getRow().getData();
            const ret = d.is_retificado ? ' <span class="lic-pill lic-pill--aviso">Retificado</span>' : '';
            return `
              <div class="lic-edital-card-row">
                <div class="lic-edital-orgao" style="white-space:normal;">${escaparHtml(d.razao_social_orgao)}${ret}</div>
                <div class="lic-edital-obj">${escaparHtml(d.objeto)}</div>
              </div>
            `;
          },
        },
        {
          title: 'Processo / Fonte',
          field: 'numero_processo',
          celular: false,
          width: 190,
          headerFilter: 'input',
          headerFilterPlaceholder: 'Processo, modalidade, fonte...',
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
          title: 'Valor',
          field: 'valor_estimado',
          celular: false,
          width: 135,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return `<strong style="font-size:12.5px;">${escaparHtml(formatarMoeda(d.valor_estimado, d.valor_sigiloso))}</strong>`;
          },
        },
        {
          title: 'Abertura / Prazo',
          field: 'data_abertura',
          celular: { width: 112 },
          width: 155,
          headerFilter: 'input',
          headerFilterPlaceholder: 'dd/mm...',
          headerFilterFunc: window.LicitaUI.filtroCampos('data_abertura'),
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return `
              <div style="font-size:12px;display:flex;flex-direction:column;gap:4px;align-items:flex-start;">
                ${badgePrazo(d.data_abertura)}
                <span style="color:var(--text-lo);">${escaparHtml(formatarData(d.data_abertura))}</span>
              </div>
            `;
          },
        },
        {
          title: 'Etapa / Aderência',
          field: 'status',
          celular: false,
          width: 165,
          ...window.LicitaUI.filtroLista(ROTULOS_ETAPA),
          formatter: (cell) => {
            const d = cell.getRow().getData();
            const aderencia = d.ai_score !== null && d.ai_score !== undefined
              ? `IA: <strong>${d.ai_score}%</strong>`
              : `Filtro: <strong>${d.lexical_score || 0} pts</strong>`;
            return `
              <div style="font-size:12px;display:flex;flex-direction:column;gap:4px;align-items:flex-start;">
                ${pillStatus(d.status)}
                <span style="color:var(--text-lo);">${aderencia}</span>
              </div>
            `;
          },
        },
        {
          title: 'Ler',
          field: 'id',
          celular: false,
          width: 92,
          headerSort: false,
          hozAlign: 'right',
          formatter: () => `<button class="btn btn-ghost" type="button" style="height:28px;padding:0 10px;font-size:12px;">Abrir ⤢</button>`,
        },
      ]),
    });

    tabela.on('rowClick', (_e, row) => {
      carregarRaioX(row.getData().id, true);
    });
    if (gp) {
      gp.refresh();
      gp.applyToTable();
    }
  }

  function aplicarFiltroLocal() {
    const prazo = document.getElementById('filtroPrazo').value;
    const filtrados = todosItensBrutos.filter((it) => passaFiltroPrazo(it.data_abertura, prazo));
    montarTabela(filtrados);
  }

  async function carregarLista() {
    const qsBase = new URLSearchParams();
    const busca = document.getElementById('filtroBusca').value.trim();
    const segmento = document.getElementById('filtroSegmento').value;
    const uf = document.getElementById('filtroUf').value;
    const municipio = document.getElementById('filtroMunicipio').value.trim();
    const ret = document.getElementById('filtroRetificados').checked;
    const fonte = document.getElementById('filtroFonte').value;

    if (busca) qsBase.set('busca', busca);
    if (segmento) qsBase.set('segmento', segmento);
    if (fonte) qsBase.set('source_id', fonte);
    if (uf) qsBase.set('uf', uf);
    if (municipio) qsBase.set('municipio', municipio);
    if (ret) qsBase.set('somente_retificados', 'true');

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
      aplicarFiltroLocal();
    } catch (err) {
      if (drawerAberto) {
        document.getElementById('painelRaioX').innerHTML = `<div class="lic-estado-vazio"><strong>Erro ao carregar</strong><span>${escaparHtml(err.message)}</span></div>`;
      }
    }
  }

  async function carregarRaioX(id, abrirGaveta = true) {
    matchSelecionadoId = id;
    if (tabela) {
      tabela.deselectRow();
      const row = tabela.getRows().find((r) => r.getData().id === id);
      if (row) row.select();
    }

    const painel = document.getElementById('painelRaioX');
    const backdrop = document.getElementById('drawerBackdrop');
    if (abrirGaveta) {
      drawerAberto = true;
      backdrop.hidden = false;
      painel.hidden = false;
    }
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
            <div style="font-size:16px;font-weight:800;color:var(--text-hi);line-height:1.3;">${escaparHtml(item.razao_social_orgao)}</div>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;flex-shrink:0;">
            <button class="btn btn-ghost" type="button" id="btnDrawerAnt" ${temAnterior ? '' : 'disabled'} style="height:30px;padding:0 10px;font-size:12px;">← Anterior</button>
            <button class="btn btn-ghost" type="button" id="btnDrawerProx" ${temProximo ? '' : 'disabled'} style="height:30px;padding:0 10px;font-size:12px;">Próximo →</button>
            <button class="btn btn-ghost" type="button" id="btnDrawerExpandir" style="height:30px;padding:0 10px;font-size:12px;">${drawerExpandido ? '⤡ Reduzir' : '⤢ 90% Tela'}</button>
            <button class="btn btn-ghost" type="button" id="btnDrawerFechar" title="Fechar (Esc)" style="height:30px;padding:0 10px;font-size:13px;font-weight:800;">✕</button>
          </div>
        </div>

        <div class="lic-drawer-body">
          <div class="lic-acoes-row" style="margin-bottom:14px;">
            <button class="btn btn-primary" type="button" data-decisao="aprovar_kanban">✓ Aprovar p/ Funil</button>
            <button class="btn btn-ghost" type="button" data-decisao="favoritar">★ Favoritar</button>
            <button class="btn btn-ghost" type="button" data-decisao="descartar">✕ Descartar</button>
            <button class="btn btn-ghost" type="button" id="btnLadoALado">📄 Analisar &amp; IA (Tela Dedicada)</button>
            ${item.url_oficial ? `<a class="btn btn-ghost" href="${escaparHtml(item.url_oficial)}" target="_blank" rel="noopener">Portal ↗</a>` : ''}
          </div>

          <div class="lic-meta-grid">
            <div><span>Processo / Modalidade</span><strong>${escaparHtml(item.numero_processo)}/${escaparHtml(item.ano)} · ${escaparHtml(item.modalidade)}</strong></div>
            <div><span>Localidade</span><strong>${escaparHtml(item.municipio_nome || '—')} / ${escaparHtml(item.uf || '—')}</strong></div>
            <div><span>Valor Estimado</span><strong>${escaparHtml(formatarMoeda(item.valor_estimado, item.valor_sigiloso))}</strong></div>
            <div><span>Abertura</span><strong>${escaparHtml(formatarData(item.data_abertura))}</strong></div>
          </div>

          ${item.motivo_descarte ? `<div class="alerta-vermelho" style="margin-top:12px;"><strong>Motivo da classificação:</strong> ${escaparHtml(item.motivo_descarte)}</div>` : ''}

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

          ${alertas ? `<div class="lic-raiox-secao"><h4>Alertas Críticos</h4>${alertas}</div>` : ''}

          ${item.ai_analysis?.parecer_executivo ? `<div class="lic-raiox-secao"><h4>Parecer da IA (Nota ${escaparHtml(item.ai_score ?? '—')}%)</h4><p style="font-size:13.5px;line-height:1.6;color:var(--text-md);margin:0;">${escaparHtml(item.ai_analysis.parecer_executivo)}</p></div>` : ''}
        </div>
      `;

      document.getElementById('btnDrawerFechar').addEventListener('click', fecharDrawer);
      document.getElementById('btnDrawerExpandir').addEventListener('click', () => {
        drawerExpandido = !drawerExpandido;
        painel.classList.toggle('expandida', drawerExpandido);
        document.getElementById('btnDrawerExpandir').textContent = drawerExpandido ? '⤡ Reduzir' : '⤢ 90% Tela';
      });
      document.getElementById('btnDrawerAnt').addEventListener('click', () => {
        if (temAnterior) carregarRaioX(itensVisiveis[idx - 1].id, true);
      });
      document.getElementById('btnDrawerProx').addEventListener('click', () => {
        if (temProximo) carregarRaioX(itensVisiveis[idx + 1].id, true);
      });

      painel.querySelectorAll('button[data-decisao]').forEach((btn) => {
        btn.addEventListener('click', () => decidir(item.id, btn.dataset.decisao));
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

  async function decidir(id, decisao) {
    await requisitar(`/matches/${encodeURIComponent(id)}/decisao`, {
      method: 'PATCH',
      body: JSON.stringify({ decisao }),
    });
    await carregarLista();
    if (drawerAberto) {
      const aindaVisivel = itensVisiveis.some((i) => i.id === id);
      if (aindaVisivel) {
        await carregarRaioX(id, true);
      } else if (itensVisiveis.length > 0) {
        await carregarRaioX(itensVisiveis[0].id, true);
      } else {
        fecharDrawer();
      }
    }
  }

  document.getElementById('drawerBackdrop').addEventListener('click', fecharDrawer);

  document.getElementById('btnAlternarModo').addEventListener('click', () => {
    modoVisao = modoVisao === 'tabela' ? 'cards' : 'tabela';
    try { localStorage.setItem(MODO_KEY, modoVisao); } catch (_) {}
    aplicarFiltroLocal();
  });

  document.getElementById('tabsStatus').addEventListener('click', (e) => {
    const btn = e.target.closest('.lic-tab-pill');
    if (!btn) return;
    document.querySelectorAll('.lic-tab-pill').forEach((b) => b.classList.remove('ativo'));
    btn.classList.add('ativo');
    statusAtivo = btn.dataset.status || '';
    matchSelecionadoId = null;
    fecharDrawer();
    carregarLista();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && drawerAberto) {
      fecharDrawer();
      return;
    }
    if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    if (!itensVisiveis.length) return;
    e.preventDefault();
    const idx = itensVisiveis.findIndex((i) => i.id === matchSelecionadoId);
    const prox = e.key === 'ArrowDown'
      ? Math.min(itensVisiveis.length - 1, idx + 1)
      : Math.max(0, idx <= 0 ? 0 : idx - 1);
    carregarRaioX(itensVisiveis[prox].id, drawerAberto);
  });

  let buscaTimer = null;
  document.getElementById('filtroBusca').addEventListener('input', () => {
    clearTimeout(buscaTimer);
    buscaTimer = setTimeout(carregarLista, 300);
  });
  document.getElementById('filtroMunicipio').addEventListener('input', () => {
    clearTimeout(buscaTimer);
    buscaTimer = setTimeout(carregarLista, 300);
  });
  document.getElementById('filtroSegmento').addEventListener('change', carregarLista);
  document.getElementById('filtroFonte').addEventListener('change', carregarLista);
  document.getElementById('filtroUf').addEventListener('change', carregarLista);
  document.getElementById('filtroPrazo').addEventListener('change', aplicarFiltroLocal);
  document.getElementById('filtroRetificados').addEventListener('change', carregarLista);
  document.getElementById('btnAtualizar').addEventListener('click', (ev) => window.LicitaUI.comGiro(ev.currentTarget, carregarLista));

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
