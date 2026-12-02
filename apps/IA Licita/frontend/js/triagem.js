'use strict';

// J2A Consultoria — Tela de Triagem Split-View (Tabulator + Painel Raio-X + Socket.IO).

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
  const gp = window.LicitaUI.iniciarAgrupamentoGrid({
    storageKey: 'licita_triagem_group',
    allFields: [
      { field: 'uf', label: 'UF' },
      { field: 'status', label: 'Status' },
      { field: 'modalidade', label: 'Modalidade' },
      { field: 'perfil_nome', label: 'Perfil' },
    ],
    getTable: () => tabela,
  });

  function pillStatus(status) {
    const mapa = {
      qualificado: ['lic-pill--ok', 'Qualificado'],
      aprovado_kanban: ['lic-pill--info', 'No Kanban'],
      favorito: ['lic-pill--aviso', 'Favorito'],
      pendente_ia: ['lic-pill--neutro', 'Aguardando IA'],
      descartado_regras: ['lic-pill--erro', 'Descartado (Regras)'],
      descartado_usuario: ['lic-pill--erro', 'Descartado'],
    };
    const [cls, label] = mapa[status] || ['lic-pill--neutro', status || '—'];
    return `<span class="lic-pill ${cls}">${escaparHtml(label)}</span>`;
  }

  function atualizarKpis(itens) {
    document.getElementById('totalMatches').textContent = `(${itens.length})`;
    document.getElementById('kpiTotal').textContent = String(itens.length);
    document.getElementById('kpiQualificados').textContent = String(itens.filter((i) => i.status === 'qualificado').length);
    document.getElementById('kpiPendentes').textContent = String(itens.filter((i) => i.status === 'pendente_ia').length);
    document.getElementById('kpiRetificados').textContent = String(itens.filter((i) => i.is_retificado).length);
  }

  function montarTabela(itens) {
    atualizarKpis(itens);
    if (tabela) {
      tabela.replaceData(itens);
      return;
    }
    tabela = new Tabulator('#gradeMatches', {
      data: itens,
      layout: 'fitColumns',
      height: '62vh',
      selectableRows: 1,
      groupBy: gp ? gp.getActiveFields() : [],
      groupStartOpen: true,
      placeholder: 'Nenhum edital encontrado com os filtros atuais.',
      columns: [
        {
          title: 'Score',
          field: 'ai_score',
          width: 92,
          headerFilter: true,
          groupable: false,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            const val = d.ai_score !== null && d.ai_score !== undefined ? `${d.ai_score} IA` : `${d.lexical_score} Léx`;
            return `<span class="lic-pill lic-pill--info">${escaparHtml(val)}</span>`;
          },
        },
        { title: 'UF', field: 'uf', width: 70, headerFilter: true },
        {
          title: 'Órgão / Objeto',
          field: 'objeto',
          headerFilter: true,
          groupable: false,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            const ret = d.is_retificado ? '<span class="lic-pill lic-pill--aviso">Retificado</span> ' : '';
            return `${ret}<strong style="color:var(--text-hi)">${escaparHtml(d.razao_social_orgao)}</strong><br><small style="color:var(--text-md)">${escaparHtml(d.objeto)}</small>`;
          },
        },
        {
          title: 'Valor',
          field: 'valor_estimado',
          width: 128,
          headerFilter: true,
          groupable: false,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return escaparHtml(formatarMoeda(d.valor_estimado, d.valor_sigiloso));
          },
        },
        {
          title: 'Status',
          field: 'status',
          width: 136,
          headerFilter: 'select',
          headerFilterParams: { values: { '': 'Todos', qualificado: 'Qualificado', pendente_ia: 'Aguardando IA', favorito: 'Favorito', aprovado_kanban: 'No Kanban', descartado_regras: 'Descartado (Regras)', descartado_usuario: 'Descartado' } },
          formatter: (cell) => pillStatus(cell.getValue()),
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
  }

  async function carregarLista() {
    const qs = new URLSearchParams();
    const busca = document.getElementById('filtroBusca').value.trim();
    const uf = document.getElementById('filtroUf').value;
    const status = document.getElementById('filtroStatus').value;
    const ret = document.getElementById('filtroRetificados').checked;

    if (busca) qs.set('busca', busca);
    if (uf) qs.set('uf', uf);
    if (status) qs.set('status', status);
    if (ret) qs.set('somente_retificados', 'true');

    try {
      const { itens } = await requisitar(`/matches?${qs.toString()}`);
      montarTabela(itens || []);
    } catch (err) {
      document.getElementById('painelRaioX').innerHTML = `<div class="lic-estado-vazio"><strong>Erro ao carregar</strong><span>${escaparHtml(err.message)}</span></div>`;
    }
  }

  async function carregarRaioX(id) {
    matchSelecionadoId = id;
    const painel = document.getElementById('painelRaioX');
    painel.innerHTML = '<div class="lic-estado-vazio"><strong>Carregando Raio-X...</strong></div>';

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
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border:1px solid var(--border);border-radius:6px;margin-bottom:6px;background:var(--bg-base);">
              <div style="min-width:0;">
                <div style="font-size:12.5px;font-weight:600;color:var(--text-hi);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escaparHtml(a.nome_arquivo)}</div>
                <small style="color:var(--text-lo);">${escaparHtml(a.tipo_documento || 'documento')}${a.total_paginas ? ` · ${a.total_paginas} pág.` : ''}</small>
              </div>
              ${href ? `<a class="btn btn-ghost" style="height:28px;padding:0 10px;font-size:12px;flex-shrink:0;" href="${escaparHtml(href)}" target="_blank" rel="noopener">⬇ Baixar</a>` : ''}
            </div>
          `;
        }).join('')
        : `<p style="font-size:12.5px;color:var(--text-lo);margin:0;">Nenhum anexo armazenado diretamente.${item.url_oficial ? ' Use o botão <strong>Abrir no Portal</strong> acima para baixar o edital na origem.' : ''}</p>`;

      painel.innerHTML = `
        <div class="lic-card-title">
          <span>${escaparHtml(item.razao_social_orgao)}</span>
          ${pillStatus(item.status)}
        </div>
        <div class="lic-meta-grid">
          <div><span>Processo / Modalidade</span><strong>${escaparHtml(item.numero_processo)}/${escaparHtml(item.ano)} · ${escaparHtml(item.modalidade)}</strong></div>
          <div><span>Localidade</span><strong>${escaparHtml(item.municipio_nome || '—')} / ${escaparHtml(item.uf || '—')}</strong></div>
          <div><span>Valor Estimado</span><strong>${escaparHtml(formatarMoeda(item.valor_estimado, item.valor_sigiloso))}</strong></div>
          <div><span>Abertura</span><strong>${escaparHtml(formatarData(item.data_abertura))}</strong></div>
          <div><span>Perfil Avaliado</span><strong>${escaparHtml(item.perfil_nome || '—')}</strong></div>
          <div><span>CNPJ / Publicação</span><strong>${escaparHtml(item.cnpj_orgao || 'N/I')} · ${escaparHtml(formatarData(item.data_publicacao))}</strong></div>
        </div>

        <div class="lic-acoes-row">
          <button class="btn btn-primary" type="button" data-decisao="aprovar_kanban">Aprovar p/ Análise</button>
          <button class="btn btn-ghost" type="button" data-decisao="favoritar">Favoritar</button>
          <button class="btn btn-ghost" type="button" data-decisao="descartar">Descartar</button>
          <button class="btn btn-ghost" type="button" id="btnLadoALado">Checagem Lado a Lado</button>
          ${item.url_oficial ? `<a class="btn btn-ghost" href="${escaparHtml(item.url_oficial)}" target="_blank" rel="noopener">Abrir no Portal ↗</a>` : ''}
        </div>

        ${item.motivo_descarte ? `<div class="alerta-vermelho" style="margin-top:10px;"><strong>Motivo da classificação:</strong> ${escaparHtml(item.motivo_descarte)}</div>` : ''}

        <h4 style="margin:14px 0 6px;font-size:12.5px;color:var(--text-lo);text-transform:uppercase;">Objeto Completo</h4>
        <p style="font-size:13px;line-height:1.55;color:var(--text-hi);margin:0;">${escaparHtml(item.objeto)}</p>

        <h4 style="margin:14px 0 6px;font-size:12.5px;color:var(--text-lo);text-transform:uppercase;">Anexos / Edital (${(item.anexos || []).length})</h4>
        <div>${anexosHtml}</div>

        <h4 style="margin:14px 0 6px;font-size:12.5px;color:var(--text-lo);text-transform:uppercase;">Termos Encontrados (Score Léxico: ${escaparHtml(item.lexical_score)})</h4>
        <div>${termos || '<em style="color:var(--text-lo)">Nenhum termo registrado</em>'}</div>

        ${alertas ? `<h4 style="margin:14px 0 6px;font-size:12.5px;color:var(--text-lo);text-transform:uppercase;">Alertas Críticos</h4>${alertas}` : ''}

        ${item.ai_analysis?.parecer_executivo ? `<h4 style="margin:14px 0 6px;font-size:12.5px;color:var(--text-lo);text-transform:uppercase;">Parecer Executivo (IA: ${escaparHtml(item.ai_score ?? 'Pendente')})</h4><p style="font-size:13px;line-height:1.55;color:var(--text-md);">${escaparHtml(item.ai_analysis.parecer_executivo)}</p>` : ''}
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
    let motivo = null;
    if (decisao === 'descartar') {
      motivo = window.prompt('Motivo do descarte (opcional):') || null;
    }
    await requisitar(`/matches/${encodeURIComponent(id)}/decisao`, {
      method: 'PATCH',
      body: JSON.stringify({ decisao, motivo_descarte: motivo }),
    });
    await carregarLista();
    if (matchSelecionadoId === id) await carregarRaioX(id);
  }

  document.getElementById('btnAtualizar').addEventListener('click', carregarLista);
  document.getElementById('btnFiltrar').addEventListener('click', carregarLista);
  carregarLista();

  if (typeof io === 'function') {
    const socket = io('/licita', { path: '/app/ia-licita/socket.io' });
    socket.on('edital:novo', carregarLista);
    socket.on('edital:retificado', carregarLista);
    socket.on('ia:concluida', carregarLista);
  }
})();
