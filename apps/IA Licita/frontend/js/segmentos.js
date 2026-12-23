'use strict';

// J2A Consultoria — CRUD em tela inteira de Segmentos de Fontes.

(() => {
  const { escaparHtml, requisitar, iniciarAjudaCampos } = window.LicitaUI;

  iniciarAjudaCampos({
    sNome: {
      titulo: 'Nome do Segmento',
      objetivo: 'Agrupa fontes e portais de editais por setor ou categoria (ex.: Sistema S, Agro, Governo / Público).',
      como: 'Informe um nome curto e único para a empresa.',
      exemplo: 'Sistema S  |  Agro  |  Indústria Privada',
    },
    sDescricao: {
      titulo: 'Descrição do Segmento',
      objetivo: 'Explica para a equipe quais portais ou órgãos devem ser vinculados a este segmento.',
      como: 'Escreva uma breve descrição do escopo.',
      exemplo: 'Cooperativas agropecuárias, CNA/SENAR e portais do agronegócio.',
    },
  });

  let tabela = null;
  let todosSegmentos = [];
  const gp = window.LicitaUI.iniciarAgrupamentoGrid({
    storageKey: 'licita_segmentos_group',
    allFields: [{ field: 'ativo', label: 'Situação' }],
    getTable: () => tabela,
  });

  const vistaPrincipal = document.getElementById('vista-principal');
  const vistaFormulario = document.getElementById('vista-formulario');
  const form = document.getElementById('formSegmento');

  function abrirFormulario(seg = null) {
    form.reset();
    document.getElementById('sId').value = seg ? seg.id : '';
    document.getElementById('formSegmentoTitulo').textContent = seg ? `Editar Segmento: ${seg.nome}` : 'Incluir Segmento';
    if (seg) {
      document.getElementById('sNome').value = seg.nome || '';
      document.getElementById('sDescricao').value = seg.descricao || '';
    }
    vistaPrincipal.hidden = true;
    vistaFormulario.hidden = false;
    window.scrollTo(0, 0);
  }

  function voltarParaLista() {
    vistaFormulario.hidden = true;
    vistaPrincipal.hidden = false;
  }

  function aplicarFiltros() {
    const busca = document.getElementById('filtroBuscaSegmento').value.trim().toLowerCase();
    const ativo = document.getElementById('filtroAtivoSegmento').value;
    const filtrados = todosSegmentos.filter((s) => {
      if (ativo !== '' && String(s.ativo ? 1 : 0) !== ativo) return false;
      if (busca) {
        const alvo = `${s.nome} ${s.descricao || ''}`.toLowerCase();
        if (!alvo.includes(busca)) return false;
      }
      return true;
    });

    document.getElementById('totalSegmentos').textContent = `(${filtrados.length})`;
    if (tabela) {
      tabela.replaceData(filtrados);
      return;
    }

    tabela = new Tabulator('#gradeSegmentos', {
      movableColumns: true,
      data: filtrados,
      layout: 'fitColumns',
      height: '66vh',
      groupBy: gp ? gp.getActiveFields() : [],
      groupHeader: window.LicitaUI.cabecalhoGrupo(),
      groupStartOpen: true,
      placeholder: 'Nenhum segmento cadastrado.',
      columns: window.LicitaUI.colunasParaTela([
        {
          title: 'Nome do Segmento',
          field: 'nome',
          celular: { width: undefined, minWidth: 140 },
          width: 240,
          headerFilter: true,
          groupable: false,
          formatter: (cell) => `<strong style="color:var(--text-hi)">${escaparHtml(cell.getValue())}</strong>`,
        },
        {
          title: 'Descrição',
          field: 'descricao',
          celular: false,
          headerFilter: true,
          groupable: false,
          formatter: (cell) => `<span style="color:var(--text-md)">${escaparHtml(cell.getValue() || '—')}</span>`,
        },
        {
          title: 'Situação',
          field: 'ativo',
          celular: false,
          width: 120,
          headerFilter: 'select',
          headerFilterParams: { values: { '': 'Todos', true: 'Ativo', false: 'Pausado' } },
          formatter: (cell) => cell.getValue()
            ? '<span class="lic-pill lic-pill--ok">Ativo</span>'
            : '<span class="lic-pill lic-pill--neutro">Pausado</span>',
        },
        {
          title: 'Ações',
          field: 'id',
          celular: { width: 150, cssClass: 'lic-col-acoes' },
          width: 240,
          headerSort: false,
          groupable: false,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return `
              <button class="btn btn-ghost" style="height:28px;padding:0 9px;font-size:12px;" data-acao="editar">✎ Editar</button>
              <button class="btn btn-ghost" style="height:28px;padding:0 9px;font-size:12px;" data-acao="toggle">${d.ativo ? '⏸ Pausar' : '▶ Ativar'}</button>
              <button class="btn btn-ghost" style="height:28px;padding:0 9px;font-size:12px;color:var(--lic-erro);" data-acao="excluir">✕ Excluir</button>
            `;
          },
          cellClick: async (e, cell) => {
            const btn = e.target.closest('button[data-acao]');
            if (!btn) return;
            const d = cell.getRow().getData();
            const acao = btn.dataset.acao;
            if (acao === 'editar') {
              abrirFormulario(d);
            } else if (acao === 'toggle') {
              await requisitar(`/segmentos/${encodeURIComponent(d.id)}/status`, {
                method: 'PATCH',
                body: JSON.stringify({ ativo: !d.ativo }),
              });
              await carregar();
            } else if (acao === 'excluir') {
              if (!window.confirm(`Excluir o segmento "${d.nome}"?`)) return;
              await requisitar(`/segmentos/${encodeURIComponent(d.id)}`, { method: 'DELETE' });
              await carregar();
            }
          },
        },
      ]),
    });
    if (gp) {
      gp.refresh();
      gp.applyToTable();
    }
  }

  async function carregar() {
    const { itens } = await requisitar('/segmentos');
    todosSegmentos = itens || [];
    aplicarFiltros();
  }

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const id = document.getElementById('sId').value;
    const payload = {
      nome: document.getElementById('sNome').value.trim(),
      descricao: document.getElementById('sDescricao').value.trim() || null,
    };
    if (id) {
      await requisitar(`/segmentos/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) });
    } else {
      await requisitar('/segmentos', { method: 'POST', body: JSON.stringify(payload) });
    }
    voltarParaLista();
    await carregar();
  });

  document.getElementById('btnIncluirSegmento').addEventListener('click', () => abrirFormulario(null));
  document.getElementById('btnVoltarSegmento').addEventListener('click', voltarParaLista);
  document.getElementById('btnCancelarSegmento').addEventListener('click', voltarParaLista);
  document.getElementById('btnAtualizarSegmentos').addEventListener('click', (ev) => window.LicitaUI.comGiro(ev.currentTarget, carregar));
  document.getElementById('filtroBuscaSegmento').addEventListener('input', aplicarFiltros);
  document.getElementById('filtroAtivoSegmento').addEventListener('change', aplicarFiltros);

  carregar().catch((err) => {
    document.getElementById('gradeSegmentos').innerHTML = `<div class="lic-estado-vazio"><strong>Erro</strong><span>${escaparHtml(err.message)}</span></div>`;
  });
})();
