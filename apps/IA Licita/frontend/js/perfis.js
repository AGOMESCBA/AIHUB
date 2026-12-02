'use strict';

// J2A Consultoria — CRUD em tela inteira (Vista Principal Grid ↔ Vista Formulário) de Perfis de Captação.

(() => {
  const { escaparHtml, requisitar } = window.LicitaUI;
  let tabela = null;
  let todosItens = [];
  const gp = window.LicitaUI.iniciarAgrupamentoGrid({
    storageKey: 'licita_perfis_group',
    allFields: [
      { field: 'abrangencia_nacional', label: 'Abrangência' },
      { field: 'ativo', label: 'Situação' },
    ],
    getTable: () => tabela,
  });

  const vistaPrincipal = document.getElementById('vista-principal');
  const vistaFormulario = document.getElementById('vista-formulario');
  const form = document.getElementById('formPerfil');

  function linhasParaLista(texto) {
    return String(texto || '').split('\n').map((s) => s.trim()).filter(Boolean);
  }

  function abrirFormulario(perfil = null) {
    form.reset();
    document.getElementById('pId').value = perfil ? perfil.id : '';
    document.getElementById('pVersao').value = perfil ? perfil.versao : '';
    document.getElementById('formPerfilTitulo').textContent = perfil ? 'Editar Perfil de Captação' : 'Incluir Perfil de Captação';

    if (perfil) {
      document.getElementById('pNome').value = perfil.nome || '';
      document.getElementById('pNacional').checked = Boolean(perfil.abrangencia_nacional);
      document.getElementById('pUfs').value = (perfil.ufs || []).join(', ');
      document.getElementById('pObrigatorios').value = (perfil.regras_lexicas?.obrigatorios || []).join('\n');
      document.getElementById('pDesejaveis').value = (perfil.regras_lexicas?.desejaveis || []).map((d) => typeof d === 'string' ? d : d.termo).join('\n');
      document.getElementById('pExclusoes').value = (perfil.regras_lexicas?.exclusoes || []).join('\n');
      document.getElementById('pScoreMin').value = perfil.regras_lexicas?.score_minimo_ia ?? 10;
      document.getElementById('pCorteIa').value = perfil.criterio_ia?.nota_corte_ia ?? 60;
      document.getElementById('pEscopoIa').value = perfil.criterio_ia?.escopo_tecnico || '';
    } else {
      document.getElementById('pNacional').checked = true;
      document.getElementById('pScoreMin').value = 10;
      document.getElementById('pCorteIa').value = 60;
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
    const busca = document.getElementById('filtroBuscaPerfil').value.trim().toLowerCase();
    const ativo = document.getElementById('filtroAtivoPerfil').value;
    const filtrados = todosItens.filter((p) => {
      if (ativo !== '' && String(p.ativo ? 1 : 0) !== ativo) return false;
      if (busca) {
        const alvo = `${p.nome} ${(p.ufs || []).join(' ')}`.toLowerCase();
        if (!alvo.includes(busca)) return false;
      }
      return true;
    });

    document.getElementById('totalPerfis').textContent = `(${filtrados.length})`;
    if (tabela) {
      tabela.replaceData(filtrados);
      return;
    }

    tabela = new Tabulator('#gradePerfis', {
      data: filtrados,
      layout: 'fitColumns',
      height: '66vh',
      groupBy: gp ? gp.getActiveFields() : [],
      groupStartOpen: true,
      placeholder: 'Nenhum perfil cadastrado para esta empresa.',
      columns: [
        {
          title: 'Nome do Perfil',
          field: 'nome',
          headerFilter: true,
          groupable: false,
          formatter: (cell) => `<strong style="color:var(--text-hi)">${escaparHtml(cell.getValue())}</strong>`,
        },
        {
          title: 'Abrangência',
          field: 'abrangencia_nacional',
          width: 180,
          headerFilter: true,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return escaparHtml(d.abrangencia_nacional ? 'Brasil Todo' : ((d.ufs || []).join(', ') || 'Regional'));
          },
        },
        {
          title: 'Corte IA',
          field: 'criterio_ia',
          width: 105,
          headerFilter: true,
          groupable: false,
          formatter: (cell) => `${escaparHtml(cell.getValue()?.nota_corte_ia ?? 60)} pts`,
        },
        {
          title: 'Situação',
          field: 'ativo',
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
          width: 280,
          headerSort: false,
          groupable: false,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return `
              <button class="btn btn-ghost" style="height:28px;padding:0 9px;font-size:12px;" data-acao="editar">Editar</button>
              <button class="btn btn-ghost" style="height:28px;padding:0 9px;font-size:12px;" data-acao="toggle">${d.ativo ? 'Pausar' : 'Ativar'}</button>
              <button class="btn btn-ghost" style="height:28px;padding:0 9px;font-size:12px;" data-acao="testar">Testar</button>
              <button class="btn btn-ghost" style="height:28px;padding:0 9px;font-size:12px;color:var(--lic-erro);" data-acao="excluir">Excluir</button>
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
              await requisitar(`/perfis/${encodeURIComponent(d.id)}/status`, {
                method: 'PATCH',
                body: JSON.stringify({ ativo: !d.ativo }),
              });
              await carregarPerfis();
            } else if (acao === 'testar') {
              const res = await requisitar(`/perfis/${encodeURIComponent(d.id)}/testar`, { method: 'POST' });
              window.alert(`Testados ${res.total_testados} editais recentes: ${res.total_aprovados} aprovados pelo filtro léxico.`);
            } else if (acao === 'excluir') {
              if (!window.confirm(`Excluir o perfil "${d.nome}"?`)) return;
              await requisitar(`/perfis/${encodeURIComponent(d.id)}`, { method: 'DELETE' });
              await carregarPerfis();
            }
          },
        },
      ],
    });
    if (gp) {
      gp.refresh();
      gp.applyToTable();
    }
  }

  async function carregarPerfis() {
    const { itens } = await requisitar('/perfis');
    todosItens = itens || [];
    aplicarFiltros();
  }

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const id = document.getElementById('pId').value;
    const versao = document.getElementById('pVersao').value;
    const ufs = document.getElementById('pUfs').value.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    const payload = {
      nome: document.getElementById('pNome').value.trim(),
      abrangencia_nacional: document.getElementById('pNacional').checked,
      ufs,
      regras_lexicas: {
        obrigatorios: linhasParaLista(document.getElementById('pObrigatorios').value),
        desejaveis: linhasParaLista(document.getElementById('pDesejaveis').value).map((t) => ({ termo: t, peso: 5 })),
        exclusoes: linhasParaLista(document.getElementById('pExclusoes').value),
        score_minimo_ia: Number(document.getElementById('pScoreMin').value || 10),
      },
      criterio_ia: {
        escopo_tecnico: document.getElementById('pEscopoIa').value.trim(),
        nota_corte_ia: Number(document.getElementById('pCorteIa').value || 60),
      },
      ...(versao ? { versao: Number(versao) } : {}),
    };

    if (id) {
      await requisitar(`/perfis/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) });
    } else {
      await requisitar('/perfis', { method: 'POST', body: JSON.stringify(payload) });
    }
    voltarParaLista();
    await carregarPerfis();
  });

  document.getElementById('btnIncluirPerfil').addEventListener('click', () => abrirFormulario(null));
  document.getElementById('btnVoltarPerfil').addEventListener('click', voltarParaLista);
  document.getElementById('btnCancelarPerfil').addEventListener('click', voltarParaLista);
  document.getElementById('btnAtualizarPerfis').addEventListener('click', carregarPerfis);
  document.getElementById('filtroBuscaPerfil').addEventListener('input', aplicarFiltros);
  document.getElementById('filtroAtivoPerfil').addEventListener('change', aplicarFiltros);

  carregarPerfis().catch((err) => {
    document.getElementById('gradePerfis').innerHTML = `<div class="lic-estado-vazio"><strong>Erro</strong><span>${escaparHtml(err.message)}</span></div>`;
  });
})();
