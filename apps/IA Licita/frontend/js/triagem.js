'use strict';

// J2A Consultoria — Inbox moderna de Editais Captados (Abas por etapa + Lista rica + Painel de Inspeção).

(() => {
  const { escaparHtml, formatarMoeda, formatarData, requisitar } = window.LicitaUI;
  const UFS = ['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'];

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

  function atualizarContadores(ativos, descartados) {
    const fila = ativos.filter((i) => i.status !== 'descartado_usuario');
    document.getElementById('cntFila').textContent = String(fila.length);
    document.getElementById('cntQualificados').textContent = String(ativos.filter((i) => i.status === 'qualificado').length);
    document.getElementById('cntPendentes').textContent = String(ativos.filter((i) => i.status === 'pendente_ia').length);
    document.getElementById('cntFavoritos').textContent = String(ativos.filter((i) => i.status === 'favorito').length);
    document.getElementById('cntKanban').textContent = String(ativos.filter((i) => i.status === 'aprovado_kanban').length);
    document.getElementById('cntDescartados').textContent = String(descartados.length);
  }

  function montarTabela(itens) {
    itensVisiveis = itens;
    document.getElementById('totalMatches').textContent = `(${itens.length})`;

    if (tabela) {
      tabela.replaceData(itens);
      if (itens.length > 0 && !itens.some((i) => i.id === matchSelecionadoId)) {
        carregarRaioX(itens[0].id);
      }
      return;
    }

    tabela = new Tabulator('#gradeMatches', {
      data: itens,
      layout: 'fitColumns',
      height: '72vh',
      selectableRows: 1,
      groupBy: gp ? gp.getActiveFields() : [],
      groupStartOpen: true,
      placeholder: 'Nenhum edital encontrado nesta etapa com os filtros atuais.',
      columns: [
        {
          title: 'Edital',
          field: 'objeto',
          groupable: false,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            const ret = d.is_retificado ? '<span class="lic-pill lic-pill--aviso">Retificado</span>' : '';
            const aderencia = d.ai_score !== null && d.ai_score !== undefined
              ? `IA: <strong>${d.ai_score}%</strong>`
              : `Filtro: <strong>${d.lexical_score || 0} pts</strong>`;
            return `
              <div class="lic-edital-card-row">
                <div class="lic-edital-row-top">
                  <div class="lic-edital-orgao">
                    <span class="lic-uf-badge">${escaparHtml(d.uf || 'BR')}</span>
                    <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escaparHtml(d.razao_social_orgao)}</span>
                  </div>
                  <div class="lic-edital-badges">
                    ${ret}
                    ${badgePrazo(d.data_abertura)}
                    ${pillStatus(d.status)}
                  </div>
                </div>
                <div class="lic-edital-obj">${escaparHtml(d.objeto)}</div>
                <div class="lic-edital-row-meta">
                  <span>${escaparHtml(d.numero_processo)}/${escaparHtml(d.ano || '')} · ${escaparHtml(d.modalidade || '')}</span>
                  <span>Valor: <strong>${escaparHtml(formatarMoeda(d.valor_estimado, d.valor_sigiloso))}</strong></span>
                  <span>${aderencia}</span>
                  <span>${escaparHtml(d.perfil_nome || '')}</span>
                </div>
              </div>
            `;
          },
        },
      ],
    });

    tabela.on('rowClick', (_e, row) => {
      carregarRaioX(row.getData().id);
    });
    if (gp) {
      gp.refresh();
      gp.applyToTable();
    }
    if (itens.length > 0 && !matchSelecionadoId) {
      carregarRaioX(itens[0].id);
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

    if (busca) qsBase.set('busca', busca);
    if (segmento) qsBase.set('segmento', segmento);
    if (uf) qsBase.set('uf', uf);
    if (municipio) qsBase.set('municipio', municipio);
    if (ret) qsBase.set('somente_retificados', 'true');

    const qsAtivos = new URLSearchParams(qsBase);
    const qsDesc = new URLSearchParams(qsBase);
    qsDesc.set('status', 'descartado_regras|descartado_usuario');

    try {
      const [resAtivos, resDesc] = await Promise.all([
        requisitar(`/matches?${qsAtivos.toString()}`),
        requisitar(`/matches?${qsDesc.toString()}`),
      ]);
      const ativos = resAtivos.itens || [];
      const descartados = resDesc.itens || [];
      atualizarContadores(ativos, descartados);

      if (!statusAtivo) {
        todosItensBrutos = ativos.filter((i) => i.status !== 'descartado_usuario');
      } else if (statusAtivo === 'descartado_regras|descartado_usuario') {
        todosItensBrutos = descartados;
      } else {
        todosItensBrutos = ativos.filter((i) => i.status === statusAtivo);
      }
      aplicarFiltroLocal();
    } catch (err) {
      document.getElementById('painelRaioX').innerHTML = `<div class="lic-estado-vazio"><strong>Erro ao carregar</strong><span>${escaparHtml(err.message)}</span></div>`;
    }
  }

  async function carregarRaioX(id) {
    matchSelecionadoId = id;
    if (tabela) {
      tabela.deselectRow();
      const row = tabela.getRows().find((r) => r.getData().id === id);
      if (row) row.select();
    }
    const painel = document.getElementById('painelRaioX');
    painel.innerHTML = '<div class="lic-estado-vazio"><strong>Carregando detalhes do edital...</strong></div>';

    try {
      const { item } = await requisitar(`/matches/${encodeURIComponent(id)}`);
      const termos = (item.matched_terms || [])
        .map((t) => `<span class="tag-termo">${escaparHtml(t)}</span>`)
        .join('');
      const alertas = (item.ai_analysis?.riscos_e_alertas || [])
        .map((a) => `<div class="alerta-vermelho">${escaparHtml(a)}</div>`)
        .join('');

      const anexosHtml = (item.anexos || []).length
        ? (item.anexos || []).map((a) => {
          const href = a.status_download === 'baixado'
            ? `/app/ia-licita/api/anexos/${encodeURIComponent(a.id)}/download`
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
        <div class="lic-card-title" style="align-items:flex-start;">
          <div>
            <span style="font-size:15.5px;font-weight:800;color:var(--text-hi);">${escaparHtml(item.razao_social_orgao)}</span>
            <div style="font-size:12px;color:var(--text-lo);margin-top:2px;">${escaparHtml(item.perfil_nome || 'Perfil padrão')} · CNPJ ${escaparHtml(item.cnpj_orgao || 'N/I')}</div>
          </div>
          <div style="display:flex;gap:5px;flex-wrap:wrap;justify-content:flex-end;">
            ${badgePrazo(item.data_abertura)}
            ${pillStatus(item.status)}
          </div>
        </div>

        <div class="lic-acoes-row" style="margin:10px 0 12px;">
          <button class="btn btn-primary" type="button" data-decisao="aprovar_kanban">✓ Aprovar p/ Funil</button>
          <button class="btn btn-ghost" type="button" data-decisao="favoritar">★ Favoritar</button>
          <button class="btn btn-ghost" type="button" data-decisao="descartar">✕ Descartar</button>
          <button class="btn btn-ghost" type="button" id="btnLadoALado">📄 Analisar &amp; IA</button>
          ${item.url_oficial ? `<a class="btn btn-ghost" href="${escaparHtml(item.url_oficial)}" target="_blank" rel="noopener">Portal ↗</a>` : ''}
        </div>

        <div class="lic-meta-grid">
          <div><span>Processo / Modalidade</span><strong>${escaparHtml(item.numero_processo)}/${escaparHtml(item.ano)} · ${escaparHtml(item.modalidade)}</strong></div>
          <div><span>Localidade</span><strong>${escaparHtml(item.municipio_nome || '—')} / ${escaparHtml(item.uf || '—')}</strong></div>
          <div><span>Valor Estimado</span><strong>${escaparHtml(formatarMoeda(item.valor_estimado, item.valor_sigiloso))}</strong></div>
          <div><span>Abertura</span><strong>${escaparHtml(formatarData(item.data_abertura))}</strong></div>
        </div>

        ${item.motivo_descarte ? `<div class="alerta-vermelho" style="margin-top:10px;"><strong>Motivo da classificação:</strong> ${escaparHtml(item.motivo_descarte)}</div>` : ''}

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

        ${item.ai_analysis?.parecer_executivo ? `<div class="lic-raiox-secao"><h4>Parecer da IA (Nota ${escaparHtml(item.ai_score ?? '—')}%)</h4><p style="font-size:13px;line-height:1.55;color:var(--text-md);margin:0;">${escaparHtml(item.ai_analysis.parecer_executivo)}</p></div>` : ''}
      `;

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
      painel.innerHTML = `<div class="lic-estado-vazio"><strong>Erro</strong><span>${escaparHtml(err.message)}</span></div>`;
    }
  }

  async function decidir(id, decisao) {
    await requisitar(`/matches/${encodeURIComponent(id)}/decisao`, {
      method: 'PATCH',
      body: JSON.stringify({ decisao }),
    });
    await carregarLista();
    if (statusAtivo === '' || statusAtivo.includes(decisao)) {
      await carregarRaioX(id);
    }
  }

  document.getElementById('tabsStatus').addEventListener('click', (e) => {
    const btn = e.target.closest('.lic-tab-pill');
    if (!btn) return;
    document.querySelectorAll('.lic-tab-pill').forEach((b) => b.classList.remove('ativo'));
    btn.classList.add('ativo');
    statusAtivo = btn.dataset.status || '';
    matchSelecionadoId = null;
    carregarLista();
  });

  document.addEventListener('keydown', (e) => {
    if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    if (!itensVisiveis.length) return;
    e.preventDefault();
    const idx = itensVisiveis.findIndex((i) => i.id === matchSelecionadoId);
    const prox = e.key === 'ArrowDown'
      ? Math.min(itensVisiveis.length - 1, idx + 1)
      : Math.max(0, idx <= 0 ? 0 : idx - 1);
    carregarRaioX(itensVisiveis[prox].id);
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
  document.getElementById('filtroUf').addEventListener('change', carregarLista);
  document.getElementById('filtroPrazo').addEventListener('change', aplicarFiltroLocal);
  document.getElementById('filtroRetificados').addEventListener('change', carregarLista);
  document.getElementById('btnAtualizar').addEventListener('click', carregarLista);

  carregarSegmentosFiltro();
  carregarLista();

  if (typeof io === 'function') {
    const socket = io('/licita', { path: '/app/ia-licita/socket.io' });
    socket.on('edital:qualificado', () => carregarLista());
    socket.on('edital:retificado', () => carregarLista());
  }
})();
