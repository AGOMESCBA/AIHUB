'use strict';

// J2A Consultoria — CRUD didático em tela inteira de Fontes e APIs (Região, Pilar/Entidade, UF).

(() => {
  const { escaparHtml, formatarData, requisitar, iniciarAjudaCampos } = window.LicitaUI;
  const fontesColetando = new Set();

  function atualizarBannerColeta({ tipo = 'ativo', mensagem, sugestao = '', detalheTecnico = '', girando = false }) {
    const banner = document.getElementById('bannerColetaAoVivo');
    if (!banner) return;
    banner.className = `lic-banner-coleta ${tipo}`;
    const icone = girando ? '<span class="lic-spin" aria-hidden="true">⟳</span>' : (tipo === 'ok' ? '✔' : (tipo === 'erro' ? '⚠' : 'ℹ'));
    const htmlSugestao = sugestao ? `<div class="lic-banner-sugestao"><strong>O que fazer:</strong> ${escaparHtml(sugestao)}</div>` : '';
    const htmlTecnico = detalheTecnico
      ? `<details class="lic-banner-tecnico"><summary>Ver detalhe técnico</summary><pre>${escaparHtml(detalheTecnico)}</pre></details>`
      : '';
    banner.innerHTML = `<strong>${icone}</strong><div class="lic-banner-corpo"><div>${escaparHtml(mensagem)}</div>${htmlSugestao}${htmlTecnico}</div>`;
    banner.hidden = false;
  }

  iniciarAjudaCampos({
    fSegmento: {
      titulo: 'Segmento',
      objetivo: 'Agrupa as fontes por vertical de negócio (ex.: Sistema S, Agro, Governo / Público), gerenciadas na tela Segmentos.',
      como: 'Selecione o segmento desejado ou cadastre novos segmentos no menu Configuração → Segmentos.',
      exemplo: 'Sistema S  |  Agro',
    },
    fEntidade: {
      titulo: 'Pilar / Entidade',
      objetivo: 'Classifica a fonte para facilitar filtros e agrupamentos na grade (Indústria, Comércio, Serviços, Governo ou Agregador Pago).',
      como: 'Escolha o grupo ao qual a instituição pertence.',
      exemplo: 'Sistema S — Indústria',
    },
    fTipo: {
      titulo: 'Forma de Coleta (Conector)',
      objetivo: 'Define se o sistema consome uma API JSON estruturada ou lê o portal web via navegador automatizado (Scraper).',
      como: 'Sempre prefira API Oficial/JSON quando disponível; use Scraper para portais sem API.',
      exemplo: 'API Oficial / JSON',
    },
    fRegiao: {
      titulo: 'Região de Abrangência',
      objetivo: 'Agrupa as fontes por região geográfica do Brasil (Nacional, Norte, Centro-Oeste, Nordeste, Sudeste, Sul).',
      como: 'Selecione Nacional para portais federais/nacionais ou a região correspondente ao estado.',
      exemplo: 'Norte',
    },
    fUf: {
      titulo: 'Estado (UF)',
      objetivo: 'Identifica a UF específica da fonte regional.',
      como: 'Informe 2 letras maiúsculas (ex.: MT, PA, RO) ou BR quando a fonte cobrir todo o país.',
      exemplo: 'PA  |  BR',
    },
    fCodigo: {
      titulo: 'Código Identificador',
      objetivo: 'Chave técnica única usada pelo worker para saber qual conector executar.',
      como: 'Use letras minúsculas e underscore, sem espaços ou acentos. Não pode ser alterado após criar.',
      exemplo: 'sistema_s_fiero_ro',
    },
    fNome: {
      titulo: 'Nome Visível da Instituição',
      objetivo: 'Nome amigável exibido na grade de Fontes e nos relatórios.',
      como: 'Escreva o nome da federação, entidade ou portal.',
      exemplo: 'FIERO — SESI / SENAI Rondônia',
    },
    fUrl: {
      titulo: 'URL Base ou Endpoint da API',
      objetivo: 'Endereço exato onde o conector busca os editais.',
      como: 'Cole a URL completa começando com https:// ou http://.',
      exemplo: 'https://www.portaldaindustria.com.br/api/licitacoes/',
    },
    fDescricao: {
      titulo: 'Descrição Didática',
      objetivo: 'Explica para qualquer usuário da equipe o que aquela fonte coleta e eventuais observações.',
      como: 'Escreva uma frase curta e objetiva.',
      exemplo: 'Editais e chamamentos públicos abertos do SESI/SENAI nacional.',
    },
    fToken: {
      titulo: 'Chave / Token de API',
      objetivo: 'Credencial de autenticação para APIs privadas ou pagas (ex.: ConLicitação, Effecti).',
      como: 'Preencha apenas se a API exigir chave/Bearer token. Em portais públicos gratuitos, deixe em branco.',
      exemplo: 'sk_live_xxxxxxxxxxxx (opcional)',
    },
  });
  let tabela = null;
  let todasFontes = [];
  const gp = window.LicitaUI.iniciarAgrupamentoGrid({
    storageKey: 'licita_fontes_group',
    allFields: [
      { field: 'segmento', label: 'Segmento' },
      { field: 'regiao', label: 'Região' },
      { field: 'entidade', label: 'Pilar / Entidade' },
      { field: 'uf', label: 'UF' },
      { field: 'tipo', label: 'Tipo' },
      { field: 'ativo', label: 'Status' },
    ],
    getTable: () => tabela,
  });

  async function carregarSegmentos() {
    try {
      const { itens } = await requisitar('/segmentos');
      const ativos = (itens || []).filter((s) => s.ativo);
      const selFiltro = document.getElementById('filtroSegmentoFonte');
      const selForm = document.getElementById('fSegmento');
      const valorFiltroAtual = selFiltro.value;
      selFiltro.innerHTML = '<option value="">Todos os segmentos</option>'
        + ativos.map((s) => `<option value="${escaparHtml(s.nome)}">${escaparHtml(s.nome)}</option>`).join('');
      if (valorFiltroAtual) selFiltro.value = valorFiltroAtual;

      const valorFormAtual = selForm.value;
      const opcoesForm = ativos.length
        ? ativos
        : [{ nome: 'Sistema S' }, { nome: 'Agro' }, { nome: 'Governo / Público' }];
      selForm.innerHTML = opcoesForm
        .map((s) => `<option value="${escaparHtml(s.nome)}">${escaparHtml(s.nome)}</option>`)
        .join('');
      if (valorFormAtual) selForm.value = valorFormAtual;
    } catch (_) {
      // fallback silencioso caso a rotina de segmentos não esteja liberada
    }
  }

  const vistaPrincipal = document.getElementById('vista-principal');
  const vistaFormulario = document.getElementById('vista-formulario');
  const form = document.getElementById('formFonte');

  function abrirFormulario(fonte = null) {
    form.reset();
    document.getElementById('fId').value = fonte ? fonte.id : '';
    const inpCodigo = document.getElementById('fCodigo');
    inpCodigo.value = fonte ? fonte.codigo : '';
    inpCodigo.readOnly = Boolean(fonte);
    document.getElementById('formFonteTitulo').textContent = fonte ? `Editar Fonte: ${fonte.nome}` : 'Incluir Nova Fonte / API';

    if (fonte) {
      document.getElementById('fSegmento').value = fonte.segmento || 'Sistema S';
      document.getElementById('fEntidade').value = fonte.entidade || 'Sistema S — Indústria';
      document.getElementById('fTipo').value = fonte.tipo || 'api';
      document.getElementById('fRegiao').value = fonte.regiao || 'Nacional';
      document.getElementById('fUf').value = fonte.uf || 'BR';
      document.getElementById('fNome').value = fonte.nome || '';
      document.getElementById('fUrl').value = fonte.config?.base_url || fonte.config?.url || '';
      document.getElementById('fDescricao').value = fonte.descricao_didatica || '';
    } else {
      document.getElementById('fSegmento').value = 'Sistema S';
      document.getElementById('fUf').value = 'BR';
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
    const busca = document.getElementById('filtroBuscaFonte').value.trim().toLowerCase();
    const segmento = document.getElementById('filtroSegmentoFonte').value;
    const regiao = document.getElementById('filtroRegiaoFonte').value;
    const entidade = document.getElementById('filtroEntidadeFonte').value;
    const ativo = document.getElementById('filtroAtivoFonte').value;

    const filtradas = todasFontes.filter((f) => {
      if (segmento && (f.segmento || 'Geral') !== segmento) return false;
      if (regiao && f.regiao !== regiao) return false;
      if (entidade && f.entidade !== entidade) return false;
      if (ativo !== '' && String(f.ativo ? 1 : 0) !== ativo) return false;
      if (busca) {
        const alvo = `${f.nome} ${f.codigo} ${f.uf} ${f.segmento || ''} ${f.entidade} ${f.descricao_didatica || ''} ${f.config?.base_url || ''}`.toLowerCase();
        if (!alvo.includes(busca)) return false;
      }
      return true;
    });

    document.getElementById('totalFontes').textContent = `(${filtradas.length})`;
    if (tabela) {
      tabela.replaceData(filtradas);
      return;
    }

    tabela = new Tabulator('#gradeFontes', {
      data: filtradas,
      layout: 'fitColumns',
      height: '66vh',
      groupBy: gp ? gp.getActiveFields() : [],
      groupStartOpen: true,
      placeholder: 'Nenhuma fonte cadastrada.',
      columns: [
        {
          title: 'Segmento',
          field: 'segmento',
          width: 135,
          headerFilter: true,
        },
        {
          title: 'Região',
          field: 'regiao',
          width: 105,
          headerFilter: true,
        },
        {
          title: 'UF',
          field: 'uf',
          width: 65,
          headerFilter: true,
        },
        {
          title: 'Pilar / Entidade',
          field: 'entidade',
          width: 185,
          headerFilter: true,
        },
        {
          title: 'Instituição / Descrição / URL',
          field: 'nome',
          headerFilter: true,
          groupable: false,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            const url = d.config?.base_url || d.config?.url || '—';
            const desc = d.descricao_didatica ? `<div style="font-size:12px;color:var(--text-md);margin:2px 0;">${escaparHtml(d.descricao_didatica)}</div>` : '';
            return `<strong style="color:var(--text-hi)">${escaparHtml(d.nome)}</strong>${desc}<small style="color:var(--text-lo)">${escaparHtml(url)}</small>`;
          },
        },
        {
          title: 'Tipo',
          field: 'tipo',
          width: 90,
          headerFilter: 'select',
          headerFilterParams: { values: { '': 'Todos', api: 'API', scraper: 'Scraper' } },
        },
        {
          title: 'Status',
          field: 'ativo',
          width: 110,
          headerFilter: 'select',
          headerFilterParams: { values: { '': 'Todos', true: 'Ativo', false: 'Desligado' } },
          formatter: (cell) => cell.getValue()
            ? '<span class="lic-pill lic-pill--ok">Ativo</span>'
            : '<span class="lic-pill lic-pill--neutro">Desligado</span>',
        },
        {
          title: 'Última Coleta',
          field: 'ultima_execucao_em',
          width: 135,
          headerFilter: true,
          groupable: false,
          formatter: (cell) => escaparHtml(formatarData(cell.getValue())),
        },
        {
          title: 'Ações',
          field: 'id',
          width: 315,
          headerSort: false,
          groupable: false,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            const emColeta = fontesColetando.has(d.id);
            const btnToggle = d.ativo
              ? `<button class="btn lic-btn-desligar" style="height:28px;padding:0 9px;font-size:12px;" data-acao="toggle" title="Desligar: pausa esta fonte para não executar coletas">⏸ Desligar</button>`
              : `<button class="btn lic-btn-ligar" style="height:28px;padding:0 9px;font-size:12px;" data-acao="toggle" title="Ligar: ativa esta fonte para permitir coletas manuais ou agendadas">▶ Ligar</button>`;

            const btnColetar = emColeta
              ? `<button class="btn btn-primary" style="height:28px;padding:0 9px;font-size:12px;" data-acao="coletar" disabled title="Coleta em andamento..."><span class="lic-spin">⟳</span> Coletando...</button>`
              : `<button class="btn btn-primary" style="height:28px;padding:0 9px;font-size:12px;" data-acao="coletar" ${d.ativo ? '' : 'disabled'} title="${d.ativo ? 'Coletar agora: busca novos editais nesta fonte e aplica os perfis' : 'Ligue a fonte antes de coletar'}">⟳ Coletar</button>`;

            return `
              <button class="btn btn-ghost" style="height:28px;padding:0 8px;font-size:12px;" data-acao="editar" title="Editar dados e URL da fonte">✎ Editar</button>
              ${btnToggle}
              ${btnColetar}
              <button class="btn btn-ghost" style="height:28px;padding:0 8px;font-size:12px;color:var(--lic-erro);" data-acao="excluir" title="Excluir esta fonte">✕</button>
            `;
          },
          cellClick: async (e, cell) => {
            const btn = e.target.closest('button[data-acao]');
            if (!btn || btn.disabled) return;
            const d = cell.getRow().getData();
            const acao = btn.dataset.acao;
            if (acao === 'editar') {
              abrirFormulario(d);
            } else if (acao === 'toggle') {
              btn.disabled = true;
              btn.innerHTML = d.ativo
                ? '<span class="lic-spin">⟳</span> Desligando...'
                : '<span class="lic-spin">⟳</span> Ligando...';
              try {
                const { item } = await requisitar(`/fontes/${encodeURIComponent(d.id)}`, {
                  method: 'PATCH',
                  body: JSON.stringify({ ativo: !d.ativo }),
                });
                const idx = todasFontes.findIndex((f) => f.id === d.id);
                if (idx >= 0 && item) todasFontes[idx] = item;
                if (item) {
                  await cell.getRow().update(item);
                  cell.getRow().reformat();
                }
                const filtroAtivo = document.getElementById('filtroAtivoFonte').value;
                const agrupadoPorAtivo = gp && gp.getActiveFields().includes('ativo');
                if (filtroAtivo !== '' || agrupadoPorAtivo) {
                  aplicarFiltros();
                }
                atualizarBannerColeta({
                  tipo: 'ok',
                  mensagem: `Fonte "${item?.nome || d.nome}" ${item?.ativo ? 'ligada' : 'desligada'} com sucesso.`,
                });
              } catch (err) {
                cell.getRow().reformat();
                atualizarBannerColeta({ tipo: 'erro', mensagem: err.message });
              }
            } else if (acao === 'coletar') {
              fontesColetando.add(d.id);
              aplicarFiltros();
              atualizarBannerColeta({ tipo: 'ativo', girando: true, mensagem: `Iniciando coleta em ${d.nome}...` });
              try {
                await requisitar(`/fontes/${encodeURIComponent(d.id)}/executar`, { method: 'POST' });
              } catch (err) {
                fontesColetando.delete(d.id);
                aplicarFiltros();
                atualizarBannerColeta({ tipo: 'erro', mensagem: err.message });
              }
            } else if (acao === 'excluir') {
              if (!window.confirm(`Excluir a fonte "${d.nome}"?`)) return;
              await requisitar(`/fontes/${encodeURIComponent(d.id)}`, { method: 'DELETE' });
              await carregar();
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

  async function carregar() {
    await carregarSegmentos();
    const { itens } = await requisitar('/fontes');
    todasFontes = itens || [];
    aplicarFiltros();
  }

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const id = document.getElementById('fId').value;
    const token = document.getElementById('fToken').value.trim();
    const payload = {
      codigo: document.getElementById('fCodigo').value.trim(),
      nome: document.getElementById('fNome').value.trim(),
      tipo: document.getElementById('fTipo').value,
      segmento: document.getElementById('fSegmento').value || 'Geral',
      entidade: document.getElementById('fEntidade').value,
      regiao: document.getElementById('fRegiao').value,
      uf: document.getElementById('fUf').value.trim().toUpperCase() || 'BR',
      descricao_didatica: document.getElementById('fDescricao').value.trim() || null,
      config: {
        base_url: document.getElementById('fUrl').value.trim(),
        ...(token ? { api_key_configurada: true, api_key: token } : {}),
      },
    };
    if (id) {
      await requisitar(`/fontes/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) });
    } else {
      await requisitar('/fontes', { method: 'POST', body: JSON.stringify(payload) });
    }
    voltarParaLista();
    await carregar();
  });

  document.getElementById('btnIncluirFonte').addEventListener('click', () => abrirFormulario(null));
  document.getElementById('btnVoltarFonte').addEventListener('click', voltarParaLista);
  document.getElementById('btnCancelarFonte').addEventListener('click', voltarParaLista);
  document.getElementById('btnAtualizarFontes').addEventListener('click', carregar);
  document.getElementById('filtroBuscaFonte').addEventListener('input', aplicarFiltros);
  document.getElementById('filtroSegmentoFonte').addEventListener('change', aplicarFiltros);
  document.getElementById('filtroRegiaoFonte').addEventListener('change', aplicarFiltros);
  document.getElementById('filtroEntidadeFonte').addEventListener('change', aplicarFiltros);
  document.getElementById('filtroAtivoFonte').addEventListener('change', aplicarFiltros);

  carregar().catch((err) => {
    document.getElementById('gradeFontes').innerHTML = `<div class="lic-estado-vazio"><strong>Erro</strong><span>${escaparHtml(err.message)}</span></div>`;
  });

  if (typeof io === 'function') {
    const socket = io('/licita', { path: '/app/ia-licita/socket.io' });
    socket.on('conector:status', (ev) => {
      if (!ev || !ev.source_id) return;
      if (ev.fase === 'iniciando' || ev.fase === 'processando') {
        fontesColetando.add(ev.source_id);
        atualizarBannerColeta({ tipo: 'ativo', girando: true, mensagem: ev.mensagem });
        aplicarFiltros();
      } else if (ev.fase === 'concluido') {
        fontesColetando.delete(ev.source_id);
        atualizarBannerColeta({ tipo: 'ok', girando: false, mensagem: ev.mensagem });
        carregar();
      } else if (ev.fase === 'erro') {
        fontesColetando.delete(ev.source_id);
        atualizarBannerColeta({
          tipo: 'erro',
          girando: false,
          mensagem: ev.mensagem,
          sugestao: ev.sugestao || '',
          detalheTecnico: ev.detalhe_tecnico || '',
        });
        carregar();
      }
    });
  }
})();
