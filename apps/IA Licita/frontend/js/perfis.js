'use strict';

// J2A Consultoria — CRUD em tela inteira (Vista Principal Grid ↔ Vista Formulário) de Perfis de Captação.

(() => {
  const { escaparHtml, requisitar, iniciarAjudaCampos, abrirCaixaInfo } = window.LicitaUI;

  iniciarAjudaCampos({
    pNome: {
      titulo: 'Nome do Perfil',
      objetivo: 'Identifica a linha de serviço ou produto que este perfil monitora. Aparece na Caixa de Entrada para separar oportunidades por área.',
      como: 'Use um nome curto e claro por linha de negócio (ex.: um perfil para Protheus e outro para SoftExpert).',
      exemplo: 'TOTVS Protheus  |  SoftExpert (SE Suite / BPMS / ECM)',
    },
    pNacional: {
      titulo: 'Abrangência: Brasil Todo',
      objetivo: 'Define se o perfil aceita editais de qualquer estado do país ou apenas das UFs informadas.',
      como: 'Deixe marcado para atuar nacionalmente. Desmarque se quiser restringir apenas aos estados listados no campo UFs.',
      exemplo: 'Marcado = Brasil inteiro | Desmarcado = só UFs da lista',
    },
    pUfs: {
      titulo: 'UFs (Estados)',
      objetivo: 'Lista de siglas de estados permitidos quando "Brasil Todo" estiver desmarcado.',
      como: 'Informe as siglas em maiúsculas separadas por vírgula. Se "Brasil Todo" estiver marcado, este campo é ignorado.',
      exemplo: 'AC, AM, AP, PA, RO, RR, TO',
    },
    pObrigatorios: {
      titulo: 'Termos Obrigatórios (Estágio 1)',
      objetivo: 'Filtro principal de custo zero. O edital só passa para a próxima etapa se atender a TODAS as linhas informadas.',
      como: 'Coloque 1 regra por linha (funciona como E). Dentro da mesma linha, use | (barra vertical) para indicar OU.',
      exemplo: 'protheus|totvs|advpl|tlpp|fluig',
    },
    pDesejaveis: {
      titulo: 'Termos Desejáveis',
      objetivo: 'Palavras que aumentam a pontuação (Score Léxico) do edital quando encontradas no objeto, ajudando a priorizar os mais aderentes.',
      como: 'Informe 1 termo por linha. Cada termo encontrado soma +5 pontos ao score inicial.',
      exemplo: 'sustentacao (linha 1) | horas tecnicas (linha 2) | consultoria (linha 3)',
    },
    pExclusoes: {
      titulo: 'Exclusões Negativas',
      objetivo: 'Elimina imediatamente editais com palavras fora do seu negócio, evitando ruído e gasto desnecessário de IA.',
      como: 'Coloque 1 termo por linha. Se qualquer um aparecer no objeto do edital, ele é descartado na hora.',
      exemplo: 'impressora | aquisicao de computadores | erp hospitalar',
    },
    pScoreMin: {
      titulo: 'Score Mínimo Léxico',
      objetivo: 'Pontuação mínima no filtro de palavras-chave exigida para o sistema baixar os PDFs e enviar o edital para análise da IA.',
      como: 'Cada linha obrigatória vale 10 pts e cada desejável vale +5 pts. Deixe 10 para enviar tudo que passar nos obrigatórios, ou 15+ para exigir pelo menos 1 desejável.',
      exemplo: '10 (padrão) ou 15 (mais restritivo)',
    },
    pCorteIa: {
      titulo: 'Nota de Corte da IA (0–100)',
      objetivo: 'Nota mínima (de 0 a 100) que a Inteligência Artificial precisa dar ao edital após ler o Termo de Referência para classificá-lo como Qualificado.',
      como: 'Use 60 como equilíbrio padrão, 70+ para ver apenas oportunidades muito aderentes, ou 40 para ser mais abrangente.',
      exemplo: '60',
    },
    pEscopoIa: {
      titulo: 'Escopo Técnico e Regras Eliminatórias para a IA',
      objetivo: 'É a instrução que a IA usa para julgar os anexos (Termo de Referência) e dizer se a sua empresa realmente atende ao edital.',
      como: 'Descreva em texto claro os serviços que vocês entregam, tecnologias dominadas e o que elimina a participação.',
      exemplo: 'Consultoria, implantação, sustentação e horas técnicas ADVPL/TLPP para ERP TOTVS Protheus. Eliminar compra exclusiva de hardware.',
    },
  });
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
      movableColumns: true,
      data: filtrados,
      layout: 'fitColumns',
      height: '66vh',
      groupBy: gp ? gp.getActiveFields() : [],
      groupHeader: window.LicitaUI.cabecalhoGrupo(),
      groupStartOpen: true,
      placeholder: 'Nenhum perfil cadastrado para esta empresa.',
      columns: window.LicitaUI.colunasParaTela([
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
          celular: false,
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
          celular: false,
          width: 105,
          headerFilter: true,
          groupable: false,
          formatter: (cell) => `${escaparHtml(cell.getValue()?.nota_corte_ia ?? 60)} pts`,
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
              btn.disabled = true;
              btn.textContent = 'Testando...';
              try {
                const res = await requisitar(`/perfis/${encodeURIComponent(d.id)}/testar`, { method: 'POST' });
                if (res.total_testados === 0) {
                  abrirCaixaInfo({
                    titulo: `Teste do perfil: ${d.nome}`,
                    html: `
                      <div class="lic-help-secao">
                        <b>Nenhum edital coletado ainda no banco local</b>
                        <p>O botão <strong>Testar</strong> avalia as regras do perfil contra os editais já coletados para este servidor (<code>0</code> encontrados agora).</p>
                      </div>
                      <div class="lic-help-secao">
                        <b>Como coletar editais agora</b>
                        <p>1. Abra <strong>Configuração › Fontes e Conectores</strong>.<br>2. Clique em <strong>Ligar</strong> na fonte desejada (ex.: <em>Sistema S — Portal da Indústria</em>).<br>3. Clique em <strong>Coletar</strong> e aguarde alguns segundos.<br>4. Volte aqui e clique em <strong>Testar</strong> novamente.</p>
                      </div>
                    `,
                  });
                } else {
                  const listaHtml = (res.itens || []).slice(0, 10).map((r) => `
                    <li style="margin-bottom:6px;">
                      <strong>[${escaparHtml(r.avaliacao.lexical_score)} pts]</strong> ${escaparHtml(r.edital.razao_social_orgao)} — ${escaparHtml(String(r.edital.objeto || '').slice(0, 130))}...
                    </li>
                  `).join('');
                  abrirCaixaInfo({
                    titulo: `Resultado do teste: ${d.nome}`,
                    html: `
                      <p style="margin-top:0;">Foram avaliados <strong>${res.total_testados}</strong> editais do banco local: <strong>${res.total_aprovados}</strong> aprovaram no filtro léxico.</p>
                      ${listaHtml ? `<ul style="padding-left:18px;font-size:13px;color:var(--text-md);">${listaHtml}</ul>` : '<p><em>Nenhum edital recente atingiu os critérios deste perfil.</em></p>'}
                    `,
                  });
                }
              } finally {
                btn.disabled = false;
                btn.textContent = 'Testar';
              }
            } else if (acao === 'excluir') {
              if (!window.confirm(`Excluir o perfil "${d.nome}"?`)) return;
              await requisitar(`/perfis/${encodeURIComponent(d.id)}`, { method: 'DELETE' });
              await carregarPerfis();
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
  document.getElementById('btnAtualizarPerfis').addEventListener('click', (ev) => window.LicitaUI.comGiro(ev.currentTarget, carregarPerfis));
  document.getElementById('filtroBuscaPerfil').addEventListener('input', aplicarFiltros);
  document.getElementById('filtroAtivoPerfil').addEventListener('change', aplicarFiltros);

  carregarPerfis().catch((err) => {
    document.getElementById('gradePerfis').innerHTML = `<div class="lic-estado-vazio"><strong>Erro</strong><span>${escaparHtml(err.message)}</span></div>`;
  });
})();
