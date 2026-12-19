'use strict';

// J2A Consultoria — Tela de Agendamentos de Coleta e Histórico de Execuções (padrão IA Command).

(() => {
  const { escaparHtml, formatarData, requisitar, filtroCampos, filtroLista, filtroAtivo, cabecalhoGrupo, agrupamentoNaGrade } = window.LicitaUI;

  const vistaLista = document.getElementById('vista-lista');
  const vistaForm = document.getElementById('vista-formulario');
  const vistaHist = document.getElementById('vista-historico');
  const vistaDetalhe = document.getElementById('vista-detalhe-run');

  let tabela = null;
  let tabelaHist = null;
  let tabelaDetalhe = null;
  let todosAgendamentos = [];
  let todasFontes = [];
  let todosRuns = [];
  let fontesMarcadas = new Set();

  // Agrupamento recolhível em cada grade (preferência por empresa + usuário).
  const gpAgend = agrupamentoNaGrade({
    gradeId: 'gradeAgendamentos',
    storageKey: 'licita_agendamentos_group',
    allFields: [
      { field: 'ativo', label: 'Situação' },
      { field: 'modo_frequencia', label: 'Frequência' },
      { field: 'escopo_fontes', label: 'Fontes' },
      { field: 'ultimo_resultado', label: 'Último resultado' },
    ],
    getTable: () => tabela,
  });
  const gpHist = agrupamentoNaGrade({
    gradeId: 'gradeHistoricoRuns',
    storageKey: 'licita_agend_hist_group',
    allFields: [
      { field: 'agendamento_nome', label: 'Agendamento' },
      { field: 'status', label: 'Resultado' },
    ],
    getTable: () => tabelaHist,
  });
  const gpDetalhe = agrupamentoNaGrade({
    gradeId: 'gradeDetalheRun',
    storageKey: 'licita_agend_detalhe_group',
    allFields: [{ field: 'status', label: 'Status' }],
    getTable: () => tabelaDetalhe,
  });

  function parseDataUtc(iso) {
    if (!iso) return null;
    const norm = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(iso)) ? `${String(iso).replace(' ', 'T')}Z` : iso;
    const d = new Date(norm);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function formatarSegundos(iso) {
    const d = parseDataUtc(iso);
    return d ? d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'medium' }) : '—';
  }

  function formatarDuracao(inicioIso, fimIso) {
    const ini = parseDataUtc(inicioIso)?.getTime();
    const fim = parseDataUtc(fimIso)?.getTime();
    if (!Number.isFinite(ini) || !Number.isFinite(fim) || fim < ini) return '—';
    const seg = (fim - ini) / 1000;
    return seg < 60 ? `${seg.toFixed(1)}s` : `${Math.floor(seg / 60)}m ${Math.round(seg % 60)}s`;
  }

  function banner(tipo, msg) {
    const el = document.getElementById('bannerAgendamento');
    el.className = `lic-banner-coleta ${tipo}`;
    el.innerHTML = `<div class="lic-banner-corpo"><span>${escaparHtml(msg)}</span></div>`;
    el.hidden = false;
  }

  function mostrarVista(nome) {
    vistaLista.hidden = nome !== 'lista';
    vistaForm.hidden = nome !== 'form';
    vistaHist.hidden = nome !== 'hist';
    vistaDetalhe.hidden = nome !== 'detalhe';
    window.scrollTo(0, 0);
  }

  function descreverFrequencia(a) {
    const diasMap = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
    const dias = (a.dias_semana || []).map((d) => diasMap[Number(d)]).filter(Boolean).join(', ');
    if (a.modo_frequencia === 'intervalo') {
      return `A cada ${a.intervalo_horas}h (${dias || 'Todos os dias'})`;
    }
    const hrs = (a.horarios || []).join(', ');
    return `${(a.horarios || []).length}x/dia: ${hrs} (${dias || 'Todos'})`;
  }

  function aplicarFiltros() {
    const busca = document.getElementById('filtroBuscaAgend').value.trim().toLowerCase();
    const ativo = document.getElementById('filtroStatusAgend').value;
    const filtrados = todosAgendamentos.filter((a) => {
      if (ativo !== '' && String(a.ativo ? 1 : 0) !== ativo) return false;
      if (busca && !String(a.nome || '').toLowerCase().includes(busca)) return false;
      return true;
    });
    document.getElementById('totalAgendamentos').textContent = `(${filtrados.length})`;
    if (tabela) {
      tabela.replaceData(filtrados);
      return;
    }

    tabela = new Tabulator('#gradeAgendamentos', {
      movableColumns: true,
      data: filtrados,
      layout: 'fitColumns',
      height: '64vh',
      groupBy: gpAgend ? gpAgend.getActiveFields() : [],
      groupHeader: cabecalhoGrupo(),
      placeholder: 'Nenhum agendamento criado ainda. Clique em "+ Novo Agendamento".',
      columns: window.LicitaUI.colunasParaTela([
        {
          title: 'Agendamento',
          field: 'nome',
          widthGrow: 1.4,
          headerFilter: 'input',
          headerFilterPlaceholder: 'Filtrar...',
          headerFilterFunc: filtroCampos('nome'),
          formatter: (cell) => {
            const d = cell.getRow().getData();
            const cor = !d.ativo ? '#94a3b8' : (d.ultimo_resultado === 'erro' ? '#ef4444' : '#22c55e');
            return `<div style="display:flex;align-items:center;gap:8px;"><span style="width:9px;height:9px;border-radius:50%;background:${cor};flex-shrink:0;"></span><strong style="color:var(--text-hi)">${escaparHtml(d.nome)}</strong></div>`;
          },
        },
        {
          title: 'Frequência / Horários',
          field: 'modo_frequencia',
          celular: false,
          widthGrow: 1.5,
          ...filtroLista({ horarios: 'Horários fixos', intervalo: 'A cada X horas' }),
          formatter: (cell) => escaparHtml(descreverFrequencia(cell.getRow().getData())),
        },
        {
          title: 'Fontes',
          field: 'escopo_fontes',
          celular: false,
          width: 170,
          ...filtroLista({ todas_ativas: 'Todas as ativas', selecionadas: 'Selecionadas' }),
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return d.escopo_fontes === 'selecionadas'
              ? `<span class="lic-pill lic-pill--info">${(d.fontes_ids || []).length} selecionada(s)</span>`
              : '<span class="lic-pill lic-pill--neutro">Todas as ativas</span>';
          },
        },
        {
          title: 'Última / Próxima',
          field: 'proxima_execucao_em',
          celular: false,
          width: 175,
          headerFilter: 'input',
          headerFilterPlaceholder: 'dd/mm...',
          headerFilterFunc: filtroCampos('ultima_execucao_em', 'proxima_execucao_em'),
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return `<div style="font-size:12px;"><div>Últ: ${escaparHtml(formatarData(d.ultima_execucao_em))}</div><div style="color:var(--text-lo);">Próx: ${escaparHtml(formatarData(d.proxima_execucao_em))}</div></div>`;
          },
        },
        {
          title: 'Situação',
          field: 'ativo',
          celular: false,
          width: 105,
          ...filtroAtivo('Ativo', 'Pausado'),
          formatter: (cell) => cell.getValue()
            ? '<span class="lic-pill lic-pill--ok">Ativo</span>'
            : '<span class="lic-pill lic-pill--neutro">Pausado</span>',
        },
        {
          title: 'Ações',
          field: 'id',
          celular: { width: 150, cssClass: 'lic-col-acoes' },
          width: 320,
          headerSort: false,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return `
              <button class="btn btn-primary" style="height:28px;padding:0 9px;font-size:12px;" data-acao="executar" title="Executar este agendamento agora">▶ Rodar</button>
              <button class="btn btn-ghost" style="height:28px;padding:0 8px;font-size:12px;" data-acao="editar">✎ Editar</button>
              <button class="btn btn-ghost" style="height:28px;padding:0 8px;font-size:12px;" data-acao="toggle">${d.ativo ? '⏸ Pausar' : '▶ Ativar'}</button>
              <button class="btn btn-ghost" style="height:28px;padding:0 8px;font-size:12px;" data-acao="historico" title="Ver histórico deste agendamento">◷</button>
              <button class="btn btn-ghost" style="height:28px;padding:0 8px;font-size:12px;color:var(--lic-erro);" data-acao="excluir">✕</button>
            `;
          },
          cellClick: async (e, cell) => {
            const btn = e.target.closest('button[data-acao]');
            if (!btn || btn.disabled) return;
            const d = cell.getRow().getData();
            const acao = btn.dataset.acao;
            try {
              if (acao === 'editar') {
                abrirFormulario(d);
              } else if (acao === 'toggle') {
                btn.disabled = true;
                await requisitar(`/agendamentos/${encodeURIComponent(d.id)}/status`, {
                  method: 'PATCH',
                  body: JSON.stringify({ ativo: !d.ativo }),
                });
                await carregar();
              } else if (acao === 'executar') {
                btn.disabled = true;
                await requisitar(`/agendamentos/${encodeURIComponent(d.id)}/executar`, { method: 'POST' });
                banner('ativo', `Execução iniciada para "${d.nome}". Acompanhe no Histórico de Execuções.`);
              } else if (acao === 'historico') {
                abrirHistorico(d.id);
              } else if (acao === 'excluir') {
                if (!window.confirm(`Excluir o agendamento "${d.nome}"?`)) return;
                btn.disabled = true;
                await requisitar(`/agendamentos/${encodeURIComponent(d.id)}`, { method: 'DELETE' });
                await carregar();
              }
            } catch (err) {
              banner('erro', err.message || 'Não foi possível concluir a ação.');
            } finally {
              btn.disabled = false;
            }
          },
        },
      ]),
    });
  }

  function renderizarChecklistFontes() {
    const busca = document.getElementById('buscaFonteCheck').value.trim().toLowerCase();
    const cont = document.getElementById('listaFontesCheck');
    const visiveis = todasFontes.filter((f) => {
      if (!busca) return true;
      return `${f.nome} ${f.segmento || ''} ${f.uf || ''} ${f.codigo}`.toLowerCase().includes(busca);
    });
    cont.innerHTML = visiveis.map((f) => `
      <label class="lic-check-inline" style="padding:6px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card);align-items:flex-start;">
        <input type="checkbox" data-fonte-id="${escaparHtml(f.id)}" ${fontesMarcadas.has(f.id) ? 'checked' : ''} style="margin-top:3px;" />
        <div style="min-width:0;">
          <div style="font-size:12.5px;font-weight:700;color:var(--text-hi);">${escaparHtml(f.nome)}</div>
          <small style="color:var(--text-lo);">${escaparHtml(f.segmento || 'Geral')} · ${escaparHtml(f.uf || 'BR')} · ${f.ativo ? 'Ligada' : 'Desligada'}</small>
        </div>
      </label>
    `).join('') || '<span style="color:var(--text-lo);font-size:12.5px;">Nenhuma fonte encontrada.</span>';
  }

  function sincronizarCamposForm() {
    const modo = document.getElementById('aModo').value;
    document.getElementById('grupoHorarios').hidden = modo !== 'horarios';
    document.getElementById('grupoIntervalo').hidden = modo !== 'intervalo';
    document.getElementById('grupoSelecaoFontes').hidden = document.getElementById('aEscopo').value !== 'selecionadas';
  }

  function abrirFormulario(item = null) {
    document.getElementById('formAgendamento').reset();
    document.getElementById('aId').value = item ? item.id : '';
    document.getElementById('formAgendTitulo').textContent = item ? `Editar: ${item.nome}` : 'Novo Agendamento';
    document.getElementById('aNome').value = item ? item.nome : '';
    document.getElementById('aAtivo').value = item ? (item.ativo ? '1' : '0') : '1';
    document.getElementById('aModo').value = item?.modo_frequencia || 'horarios';
    document.getElementById('aIntervalo').value = String(item?.intervalo_horas || 4);
    document.getElementById('aHorarios').value = (item?.horarios || ['08:00', '12:00', '18:00']).join(', ');
    document.getElementById('aEscopo').value = item?.escopo_fontes || 'todas_ativas';

    const dias = new Set((item?.dias_semana || [1, 2, 3, 4, 5]).map(Number));
    document.querySelectorAll('input[name="diaSemana"]').forEach((c) => {
      c.checked = dias.has(Number(c.value));
    });
    fontesMarcadas = new Set(item?.fontes_ids || []);
    renderizarChecklistFontes();
    sincronizarCamposForm();
    mostrarVista('form');
  }

  async function carregar() {
    const [resAg, resF] = await Promise.all([
      requisitar('/agendamentos'),
      requisitar('/fontes'),
    ]);
    todosAgendamentos = resAg.itens || [];
    todasFontes = resF.itens || [];
    aplicarFiltros();
  }

  function renderizarHistoricoRuns() {
    const schId = document.getElementById('filtroAgendHist').value;
    const status = document.getElementById('filtroStatusHist').value;
    const filtrados = todosRuns.filter((r) => {
      if (schId && r.schedule_id !== schId) return false;
      if (status && r.status !== status) return false;
      return true;
    });
    document.getElementById('totalRuns').textContent = `(${filtrados.length})`;
    const ok = filtrados.filter((r) => r.status === 'ok').length;
    const parc = filtrados.filter((r) => r.status === 'parcial').length;
    const erro = filtrados.filter((r) => r.status === 'erro').length;
    const lidos = filtrados.reduce((acc, r) => acc + Number(r.total_lidos || 0), 0);
    const novos = filtrados.reduce((acc, r) => acc + Number(r.total_novos || 0), 0);
    document.getElementById('resumoRuns').innerHTML = `
      <div class="lic-card" style="padding:10px 14px;"><small style="color:var(--text-lo);">Rodadas</small><div style="font-size:20px;font-weight:700;">${filtrados.length}</div></div>
      <div class="lic-card" style="padding:10px 14px;"><small style="color:var(--text-lo);">Sucesso / Parcial</small><div style="font-size:20px;font-weight:700;color:var(--lic-ok);">${ok} / ${parc}</div></div>
      <div class="lic-card" style="padding:10px 14px;"><small style="color:var(--text-lo);">Com erro</small><div style="font-size:20px;font-weight:700;color:var(--lic-erro);">${erro}</div></div>
      <div class="lic-card" style="padding:10px 14px;"><small style="color:var(--text-lo);">Editais Lidos / Novos</small><div style="font-size:20px;font-weight:700;">${lidos} / ${novos}</div></div>
    `;

    if (tabelaHist) {
      tabelaHist.replaceData(filtrados);
      return;
    }
    tabelaHist = new Tabulator('#gradeHistoricoRuns', {
      movableColumns: true,
      data: filtrados,
      layout: 'fitColumns',
      height: '60vh',
      groupBy: gpHist ? gpHist.getActiveFields() : [],
      groupHeader: cabecalhoGrupo(),
      placeholder: 'Nenhuma execução registrada ainda.',
      columns: [
        { title: 'Início', field: 'inicio_em', width: 150, headerFilter: 'input', headerFilterPlaceholder: 'dd/mm...', headerFilterFunc: filtroCampos('inicio_em'), formatter: (c) => escaparHtml(formatarSegundos(c.getValue())) },
        { title: 'Término', field: 'fim_em', width: 150, headerFilter: 'input', headerFilterPlaceholder: 'dd/mm...', headerFilterFunc: filtroCampos('fim_em'), formatter: (c) => escaparHtml(formatarSegundos(c.getValue())) },
        { title: 'Tempo Total', field: 'fim_em', width: 100, formatter: (c) => escaparHtml(formatarDuracao(c.getRow().getData().inicio_em, c.getValue())) },
        { title: 'Agendamento', field: 'agendamento_nome', widthGrow: 1.4, headerFilter: 'input', headerFilterPlaceholder: 'Filtrar...', headerFilterFunc: filtroCampos('agendamento_nome') },
        {
          title: 'Resultado',
          field: 'status',
          width: 115,
          ...filtroLista({ ok: 'Sucesso', parcial: 'Parcial', erro: 'Erro', executando: 'Executando' }),
          formatter: (c) => {
            const s = c.getValue();
            if (s === 'ok') return '<span class="lic-pill lic-pill--ok">Sucesso</span>';
            if (s === 'parcial') return '<span class="lic-pill lic-pill--aviso">Parcial</span>';
            if (s === 'erro') return '<span class="lic-pill lic-pill--erro">Erro</span>';
            return '<span class="lic-pill lic-pill--info">Executando</span>';
          },
        },
        {
          title: 'Fontes (OK / Erro)',
          field: 'total_fontes',
          width: 140,
          formatter: (c) => {
            const d = c.getRow().getData();
            return `${d.fontes_ok || 0} OK / ${d.fontes_erro || 0} Erro`;
          },
        },
        {
          title: 'Lidos / Novos',
          field: 'total_lidos',
          width: 120,
          formatter: (c) => {
            const d = c.getRow().getData();
            return `${d.total_lidos || 0} / ${d.total_novos || 0}`;
          },
        },
        {
          title: 'Detalhes',
          field: 'id',
          width: 110,
          headerSort: false,
          formatter: () => '<button class="btn btn-ghost" style="height:28px;padding:0 10px;font-size:12px;" data-acao="detalhe">Ver</button>',
          cellClick: (_e, cell) => abrirDetalheRun(cell.getRow().getData()),
        },
      ],
    });
  }

  function abrirDetalheRun(run) {
    mostrarVista('detalhe');
    document.getElementById('tituloDetalheRun').textContent = `Execução: ${run.agendamento_nome}`;
    document.getElementById('subDetalheRun').textContent = `Início ${formatarSegundos(run.inicio_em)} · Término ${formatarSegundos(run.fim_em)} · Duração ${formatarDuracao(run.inicio_em, run.fim_em)}`;
    const detalhes = run.detalhes || [];
    if (tabelaDetalhe) {
      tabelaDetalhe.replaceData(detalhes);
      return;
    }
    tabelaDetalhe = new Tabulator('#gradeDetalheRun', {
      movableColumns: true,
      data: detalhes,
      layout: 'fitColumns',
      height: '62vh',
      groupBy: gpDetalhe ? gpDetalhe.getActiveFields() : [],
      groupHeader: cabecalhoGrupo(),
      placeholder: 'Sem detalhes por fonte nesta rodada.',
      columns: [
        { title: 'Fonte', field: 'nome', widthGrow: 1.5, headerFilter: 'input', headerFilterPlaceholder: 'Filtrar...', headerFilterFunc: filtroCampos('nome') },
        {
          title: 'Status',
          field: 'status',
          width: 110,
          ...filtroLista({ ok: 'Sucesso', erro: 'Erro' }),
          formatter: (c) => c.getValue() === 'ok'
            ? '<span class="lic-pill lic-pill--ok">Sucesso</span>'
            : '<span class="lic-pill lic-pill--erro">Erro</span>',
        },
        { title: 'Lidos', field: 'lidos', width: 90, formatter: (c) => String(c.getValue() || 0) },
        { title: 'Novos', field: 'novos', width: 90, formatter: (c) => String(c.getValue() || 0) },
        { title: 'Observação / Erro', field: 'erro', widthGrow: 2, headerFilter: 'input', headerFilterPlaceholder: 'Filtrar...', headerFilterFunc: filtroCampos('erro'), formatter: (c) => escaparHtml(c.getValue() || '—') },
      ],
    });
  }

  async function carregarHistorico(scheduleIdForcado = null) {
    const sel = document.getElementById('filtroAgendHist');
    const atual = scheduleIdForcado !== null ? scheduleIdForcado : sel.value;
    sel.innerHTML = '<option value="">Todos os agendamentos</option>'
      + todosAgendamentos.map((a) => `<option value="${escaparHtml(a.id)}">${escaparHtml(a.nome)}</option>`).join('');
    sel.value = atual || '';

    const { itens } = await requisitar('/agendamentos/historico?limit=300');
    todosRuns = itens || [];
    renderizarHistoricoRuns();
  }

  function abrirHistorico(scheduleId = '') {
    mostrarVista('hist');
    carregarHistorico(scheduleId);
  }

  document.getElementById('formAgendamento').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const id = document.getElementById('aId').value;
    const dias = Array.from(document.querySelectorAll('input[name="diaSemana"]:checked')).map((c) => Number(c.value));
    const payload = {
      nome: document.getElementById('aNome').value.trim(),
      ativo: document.getElementById('aAtivo').value === '1',
      modo_frequencia: document.getElementById('aModo').value,
      intervalo_horas: Number(document.getElementById('aIntervalo').value || 4),
      horarios: document.getElementById('aHorarios').value.split(',').map((s) => s.trim()).filter(Boolean),
      dias_semana: dias,
      escopo_fontes: document.getElementById('aEscopo').value,
      fontes_ids: Array.from(fontesMarcadas),
    };
    try {
      if (id) {
        await requisitar(`/agendamentos/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) });
      } else {
        await requisitar('/agendamentos', { method: 'POST', body: JSON.stringify(payload) });
      }
      mostrarVista('lista');
      banner('ok', `Agendamento "${payload.nome}" salvo com sucesso.`);
      await carregar();
    } catch (err) {
      window.alert(err.message || 'Erro ao salvar agendamento.');
    }
  });

  document.getElementById('aModo').addEventListener('change', sincronizarCamposForm);
  document.getElementById('aEscopo').addEventListener('change', sincronizarCamposForm);
  document.querySelectorAll('[data-preset]').forEach((b) => {
    b.addEventListener('click', () => { document.getElementById('aHorarios').value = b.dataset.preset; });
  });
  document.getElementById('btnDiasUteis').addEventListener('click', () => {
    document.querySelectorAll('input[name="diaSemana"]').forEach((c) => { c.checked = ['1','2','3','4','5'].includes(c.value); });
  });
  document.getElementById('btnTodosDias').addEventListener('click', () => {
    document.querySelectorAll('input[name="diaSemana"]').forEach((c) => { c.checked = true; });
  });
  document.getElementById('buscaFonteCheck').addEventListener('input', renderizarChecklistFontes);
  document.getElementById('listaFontesCheck').addEventListener('change', (e) => {
    const chk = e.target.closest('input[data-fonte-id]');
    if (!chk) return;
    if (chk.checked) fontesMarcadas.add(chk.dataset.fonteId);
    else fontesMarcadas.delete(chk.dataset.fonteId);
  });
  document.getElementById('btnMarcarTodasFontes').addEventListener('click', () => {
    document.querySelectorAll('#listaFontesCheck input[data-fonte-id]').forEach((c) => { c.checked = true; fontesMarcadas.add(c.dataset.fonteId); });
  });
  document.getElementById('btnDesmarcarTodasFontes').addEventListener('click', () => {
    fontesMarcadas.clear();
    document.querySelectorAll('#listaFontesCheck input[data-fonte-id]').forEach((c) => { c.checked = false; });
  });

  document.getElementById('btnNovoAgendamento').addEventListener('click', () => abrirFormulario(null));
  document.getElementById('btnVoltarForm').addEventListener('click', () => mostrarVista('lista'));
  document.getElementById('btnCancelarForm').addEventListener('click', () => mostrarVista('lista'));
  document.getElementById('btnAtualizarAgendamentos').addEventListener('click', (ev) => window.LicitaUI.comGiro(ev.currentTarget, carregar));
  document.getElementById('btnHistoricoGeral').addEventListener('click', () => abrirHistorico(''));
  document.getElementById('btnVoltarHist').addEventListener('click', () => mostrarVista('lista'));
  document.getElementById('btnAtualizarHist').addEventListener('click', (ev) => window.LicitaUI.comGiro(ev.currentTarget, () => carregarHistorico(null)));
  document.getElementById('btnVoltarDetalheRun').addEventListener('click', () => mostrarVista('hist'));
  document.getElementById('filtroBuscaAgend').addEventListener('input', aplicarFiltros);
  document.getElementById('filtroStatusAgend').addEventListener('change', aplicarFiltros);
  document.getElementById('filtroAgendHist').addEventListener('change', renderizarHistoricoRuns);
  document.getElementById('filtroStatusHist').addEventListener('change', renderizarHistoricoRuns);

  carregar();

  if (typeof io === 'function') {
    const socket = io('/licita', { path: '/app/ia-licita/socket.io' });
    socket.on('agendamento:status', (ev) => {
      banner(ev.status === 'erro' ? 'erro' : 'ok', `Agendamento concluído (${ev.status}): ${ev.total_lidos} edital(is) lido(s), ${ev.total_novos} novo(s).`);
      carregar();
      if (!vistaHist.hidden) carregarHistorico(null);
    });
  }
})();
