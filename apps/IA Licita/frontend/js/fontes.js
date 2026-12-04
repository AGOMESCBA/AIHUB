'use strict';

// J2A Consultoria — CRUD didático em tela inteira de Fontes e APIs (Região, Pilar/Entidade, UF).

(() => {
  const { escaparHtml, formatarData, requisitar, iniciarAjudaCampos } = window.LicitaUI;
  const fontesColetando = new Set();
  const progressoColeta = new Map();
  let pollingTimer = null;
  let coletaIniciadaEmMs = 0;

  function renderizarProgressoColeta() {
    const banner = document.getElementById('bannerColetaAoVivo');
    if (!banner || progressoColeta.size === 0) return;

    const itens = Array.from(progressoColeta.values());
    if (itens.length === 1) {
      const it = itens[0];
      const tipo = it.fase === 'erro' ? 'erro' : (it.fase === 'concluido' ? 'ok' : 'ativo');
      const girando = it.fase === 'iniciando' || it.fase === 'processando' || it.fase === 'fila';
      banner.className = `lic-banner-coleta ${tipo}`;
      const icone = girando ? '<span class="lic-spin" aria-hidden="true">⟳</span>' : (tipo === 'ok' ? '✔' : '⚠');
      const htmlSugestao = it.sugestao ? `<div class="lic-banner-sugestao"><strong>O que fazer:</strong> ${escaparHtml(it.sugestao)}</div>` : '';
      const htmlTecnico = it.detalheTecnico
        ? `<details class="lic-banner-tecnico"><summary>Ver detalhe técnico</summary><pre>${escaparHtml(it.detalheTecnico)}</pre></details>`
        : '';
      banner.innerHTML = `<strong>${icone}</strong><div class="lic-banner-corpo"><div>${escaparHtml(it.mensagem)}</div>${htmlSugestao}${htmlTecnico}</div>`;
      banner.hidden = false;
      return;
    }

    const emAndamento = itens.filter((i) => i.fase === 'fila' || i.fase === 'iniciando' || i.fase === 'processando').length;
    const concluidas = itens.filter((i) => i.fase === 'concluido').length;
    const comErro = itens.filter((i) => i.fase === 'erro').length;
    const tipoGeral = emAndamento > 0 ? 'ativo' : (comErro > 0 && concluidas === 0 ? 'erro' : 'ok');
    banner.className = `lic-banner-coleta ${tipoGeral}`;
    const iconeGeral = emAndamento > 0 ? '<span class="lic-spin" aria-hidden="true">⟳</span>' : (comErro > 0 ? '⚠' : '✔');
    const linhasHtml = itens.map((it) => {
      const ico = (it.fase === 'concluido') ? '✔' : (it.fase === 'erro' ? '⚠' : '<span class="lic-spin">⟳</span>');
      const cor = it.fase === 'concluido' ? 'var(--lic-ok)' : (it.fase === 'erro' ? 'var(--lic-erro)' : 'var(--accent)');
      return `<div style="font-size:12px;display:flex;gap:6px;align-items:baseline;"><span style="color:${cor};font-weight:700;">${ico}</span><strong>${escaparHtml(it.nome)}:</strong><span>${escaparHtml(it.mensagem)}</span></div>`;
    }).join('');
    banner.innerHTML = `<strong>${iconeGeral}</strong><div class="lic-banner-corpo"><div><strong>Progresso das coletas:</strong> ${emAndamento} em andamento · ${concluidas} concluída(s) · ${comErro} erro(s)</div><div style="display:flex;flex-direction:column;gap:3px;margin-top:4px;max-height:160px;overflow-y:auto;">${linhasHtml}</div></div>`;
    banner.hidden = false;
  }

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

  function iniciarMonitorPolling() {
    if (pollingTimer) return;
    pollingTimer = setInterval(async () => {
      if (fontesColetando.size === 0) {
        clearInterval(pollingTimer);
        pollingTimer = null;
        return;
      }
      try {
        const { itens } = await requisitar('/fontes/logs?limit=50');
        let mudou = false;
        for (const sid of Array.from(fontesColetando)) {
          const log = (itens || []).find((l) => l.source_id === sid && new Date(`${String(l.inicio_em).replace(' ', 'T')}Z`).getTime() >= coletaIniciadaEmMs - 10000);
          if (!log) continue;
          if (log.status === 'ok') {
            fontesColetando.delete(sid);
            progressoColeta.set(sid, {
              nome: log.fonte_nome,
              fase: 'concluido',
              mensagem: `${log.lidos || 0} lido(s), ${log.novos || 0} novo(s)`,
            });
            mudou = true;
          } else if (log.status === 'erro') {
            fontesColetando.delete(sid);
            progressoColeta.set(sid, {
              nome: log.fonte_nome,
              fase: 'erro',
              mensagem: log.erro_resumo || 'Erro na coleta',
            });
            mudou = true;
          }
        }
        if (mudou) {
          renderizarProgressoColeta();
          carregar();
        }
        if (fontesColetando.size === 0) {
          clearInterval(pollingTimer);
          pollingTimer = null;
        }
      } catch (_) {}
    }, 3000);
  }

  iniciarAjudaCampos({
    fUrlDescobrir: {
      titulo: 'Descoberta Automática de Portal',
      objetivo: 'Analisa a página de licitações informada usando navegador headless e interceptação de rede para descobrir se o portal consome uma API JSON pública ou se exige leitura direta (Scraper HTML).',
      como: 'Cole a URL exata onde a lista de editais aparece no site e clique em "Analisar e Preencher". O sistema testa a página, preenche automaticamente o Tipo (API ou Scraper), URL Base, Endpoint, Caminho da lista, Mapeamento JSON ou Seletor CSS e avisa se houver bloqueio por CAPTCHA.',
      exemplo: 'https://www.fieam.com.br/sesiportal/Licitacao/Edital',
    },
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
  let fontesFiltradasAtuais = [];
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
  const vistaHistorico = document.getElementById('vista-historico');
  const vistaEditaisLog = document.getElementById('vista-editais-log');
  const vistaLimpeza = document.getElementById('vista-limpeza');
  const form = document.getElementById('formFonte');
  let tabelaLogs = null;
  let todosLogs = [];
  let tabelaEditaisLog = null;
  let todosEditaisLog = [];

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
    vistaHistorico.hidden = true;
    vistaEditaisLog.hidden = true;
    vistaLimpeza.hidden = true;
    vistaFormulario.hidden = false;
    window.scrollTo(0, 0);
  }

  function voltarParaLista() {
    vistaFormulario.hidden = true;
    vistaHistorico.hidden = true;
    vistaEditaisLog.hidden = true;
    vistaLimpeza.hidden = true;
    vistaPrincipal.hidden = false;
  }

  function aplicarFiltros() {
    const busca = document.getElementById('filtroBuscaFonte').value.trim().toLowerCase();
    const segmento = document.getElementById('filtroSegmentoFonte').value;
    const regiao = document.getElementById('filtroRegiaoFonte').value;
    const entidade = document.getElementById('filtroEntidadeFonte').value;
    const ativo = document.getElementById('filtroAtivoFonte').value;
    const coleta = document.getElementById('filtroColetaFonte').value;

    const filtradas = todasFontes.filter((f) => {
      if (segmento && (f.segmento || 'Geral') !== segmento) return false;
      if (regiao && f.regiao !== regiao) return false;
      if (entidade && f.entidade !== entidade) return false;
      if (ativo !== '' && String(f.ativo ? 1 : 0) !== ativo) return false;
      if (coleta === 'com_coleta' && !f.ultima_execucao_em) return false;
      if (coleta === 'sem_coleta' && f.ultima_execucao_em) return false;
      if (coleta === 'ok' && f.ultimo_status !== 'ok') return false;
      if (coleta === 'erro' && f.ultimo_status !== 'erro') return false;
      if (busca) {
        const alvo = `${f.nome} ${f.codigo} ${f.uf} ${f.segmento || ''} ${f.entidade} ${f.descricao_didatica || ''} ${f.config?.base_url || ''}`.toLowerCase();
        if (!alvo.includes(busca)) return false;
      }
      return true;
    });

    fontesFiltradasAtuais = filtradas;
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
          width: 350,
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
              <button class="btn btn-ghost" style="height:28px;padding:0 8px;font-size:12px;" data-acao="historico" title="Ver histórico de tentativas desta fonte">◷</button>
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
              coletaIniciadaEmMs = Date.now();
              fontesColetando.add(d.id);
              progressoColeta.clear();
              progressoColeta.set(d.id, { nome: d.nome, fase: 'iniciando', mensagem: `Iniciando coleta em ${d.nome}...` });
              aplicarFiltros();
              renderizarProgressoColeta();
              iniciarMonitorPolling();
              try {
                await requisitar(`/fontes/${encodeURIComponent(d.id)}/executar`, { method: 'POST' });
              } catch (err) {
                fontesColetando.delete(d.id);
                progressoColeta.set(d.id, { nome: d.nome, fase: 'erro', mensagem: err.message });
                aplicarFiltros();
                renderizarProgressoColeta();
              }
            } else if (acao === 'historico') {
              abrirHistorico(d.id);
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

  function parseDataUtc(iso) {
    if (!iso) return null;
    const norm = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(iso) ? `${iso.replace(' ', 'T')}Z` : iso;
    const d = new Date(norm);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function formatarDataHoraSegundos(iso) {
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

  function renderizarResumoHistorico(lista) {
    const el = document.getElementById('resumoHistoricoColetas');
    if (!el) return;
    const total = lista.length;
    const ok = lista.filter((l) => l.status === 'ok').length;
    const erro = lista.filter((l) => l.status === 'erro').length;
    const finalizadas = ok + erro;
    const taxa = finalizadas > 0 ? Math.round((ok / finalizadas) * 100) : 0;
    const lidos = lista.reduce((acc, l) => acc + Number(l.lidos || 0), 0);
    const novos = lista.reduce((acc, l) => acc + Number(l.novos || 0), 0);
    el.innerHTML = `
      <div class="lic-card" style="padding:10px 14px;"><small style="color:var(--text-lo);">Tentativas</small><div style="font-size:20px;font-weight:700;">${total}</div></div>
      <div class="lic-card" style="padding:10px 14px;"><small style="color:var(--text-lo);">Com sucesso</small><div style="font-size:20px;font-weight:700;color:var(--lic-ok);">${ok}</div></div>
      <div class="lic-card" style="padding:10px 14px;"><small style="color:var(--text-lo);">Com erro</small><div style="font-size:20px;font-weight:700;color:var(--lic-erro);">${erro}</div></div>
      <div class="lic-card" style="padding:10px 14px;"><small style="color:var(--text-lo);">Taxa de sucesso</small><div style="font-size:20px;font-weight:700;">${taxa}%</div></div>
      <div class="lic-card" style="padding:10px 14px;"><small style="color:var(--text-lo);">Lidos / Novos</small><div style="font-size:20px;font-weight:700;">${lidos} / ${novos}</div></div>
    `;
  }

  function aplicarFiltrosHistorico() {
    const busca = document.getElementById('filtroBuscaLog').value.trim().toLowerCase();
    const sourceId = document.getElementById('filtroFonteLog').value;
    const status = document.getElementById('filtroStatusLog').value;

    const filtrados = todosLogs.filter((l) => {
      if (sourceId && l.source_id !== sourceId) return false;
      if (status && l.status !== status) return false;
      if (busca) {
        const alvo = `${l.fonte_nome || ''} ${l.fonte_codigo || ''} ${l.fonte_segmento || ''} ${l.erro_resumo || ''}`.toLowerCase();
        if (!alvo.includes(busca)) return false;
      }
      return true;
    });

    document.getElementById('totalLogsColeta').textContent = `(${filtrados.length})`;
    renderizarResumoHistorico(filtrados);

    if (tabelaLogs) {
      tabelaLogs.replaceData(filtrados);
      return;
    }

    tabelaLogs = new Tabulator('#gradeHistoricoColetas', {
      data: filtrados,
      layout: 'fitColumns',
      height: '60vh',
      placeholder: 'Nenhuma tentativa de coleta registrada ainda.',
      columns: [
        {
          title: 'Início',
          field: 'inicio_em',
          width: 155,
          formatter: (cell) => escaparHtml(formatarDataHoraSegundos(cell.getValue())),
        },
        {
          title: 'Término',
          field: 'fim_em',
          width: 155,
          formatter: (cell) => escaparHtml(formatarDataHoraSegundos(cell.getValue())),
        },
        {
          title: 'Tempo Total',
          field: 'fim_em',
          width: 100,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return escaparHtml(formatarDuracao(d.inicio_em, d.fim_em));
          },
        },
        {
          title: 'Segmento',
          field: 'fonte_segmento',
          width: 130,
          headerFilter: true,
        },
        {
          title: 'Fonte / API',
          field: 'fonte_nome',
          widthGrow: 1.5,
          headerFilter: true,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return `<strong style="color:var(--text-hi)">${escaparHtml(d.fonte_nome)}</strong><div><small style="color:var(--text-lo)">${escaparHtml(d.fonte_codigo)} · ${escaparHtml(d.fonte_tipo)}</small></div>`;
          },
        },
        {
          title: 'Resultado',
          field: 'status',
          width: 115,
          formatter: (cell) => {
            const s = cell.getValue();
            if (s === 'ok') return '<span class="lic-pill lic-pill--ok">Sucesso</span>';
            if (s === 'erro') return '<span class="lic-pill lic-pill--erro">Erro</span>';
            return '<span class="lic-pill lic-pill--neutro">Executando</span>';
          },
        },
        {
          title: 'Lidos / Novos / Retif.',
          field: 'lidos',
          width: 145,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return `${Number(d.lidos || 0)} / ${Number(d.novos || 0)} / ${Number(d.retificados || 0)}`;
          },
        },
        {
          title: 'Classificação',
          field: 'classif_aprovados',
          width: 170,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            const gravados = Number(d.editais_gravados || 0);
            const aprov = Number(d.classif_aprovados || 0);
            const desc = Number(d.classif_descartados || 0);
            if (!gravados && !aprov && !desc) return '<span style="color:var(--text-lo);">—</span>';
            return `<span class="lic-pill lic-pill--ok" title="Aprovados no filtro / Em análise IA">${aprov} aprov.</span> <span class="lic-pill lic-pill--neutro" title="Descartados pelas regras">${desc} desc.</span>`;
          },
        },
        {
          title: 'Detalhes / Motivo',
          field: 'erro_resumo',
          widthGrow: 2,
          formatter: (cell) => {
            const val = cell.getValue();
            if (!val) return '<span style="color:var(--text-lo);">Concluída sem ocorrências</span>';
            return `<span style="color:var(--lic-erro);font-size:12px;white-space:normal;">${escaparHtml(val)}</span>`;
          },
        },
        {
          title: 'Editais',
          field: 'id',
          width: 115,
          headerSort: false,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            const qtd = Number(d.editais_gravados || 0);
            return `<button class="btn btn-ghost" style="height:28px;padding:0 9px;font-size:12px;" data-acao="ver-editais" ${qtd > 0 ? '' : 'disabled'} title="${qtd > 0 ? 'Ver quais editais foram gravados e como foram classificados' : 'Nenhum edital novo gravado nesta coleta'}">Ver (${qtd})</button>`;
          },
          cellClick: (e, cell) => {
            const btn = e.target.closest('button[data-acao="ver-editais"]');
            if (!btn || btn.disabled) return;
            abrirEditaisDoLog(cell.getRow().getData());
          },
        },
      ],
    });
  }

  function pillClassificacao(status) {
    const mapa = {
      qualificado: ['lic-pill--ok', 'Qualificado (IA)'],
      aprovado_kanban: ['lic-pill--info', 'No Kanban'],
      favorito: ['lic-pill--aviso', 'Favorito'],
      pendente_ia: ['lic-pill--info', 'Aprovado (Aguard. IA)'],
      descartado_regras: ['lic-pill--erro', 'Descartado (Regras)'],
      descartado_usuario: ['lic-pill--erro', 'Descartado (Usuário)'],
    };
    const [cls, label] = mapa[status] || ['lic-pill--neutro', status || 'Sem perfil'];
    return `<span class="lic-pill ${cls}">${escaparHtml(label)}</span>`;
  }

  function aplicarFiltrosEditaisLog() {
    const busca = document.getElementById('filtroBuscaEditalLog').value.trim().toLowerCase();
    const classif = document.getElementById('filtroClassifEditalLog').value;

    const filtrados = todosEditaisLog.filter((it) => {
      if (classif === 'aprovados' && (!it.match_status || it.match_status === 'descartado_regras' || it.match_status === 'descartado_usuario')) return false;
      if (classif === 'descartado_regras' && it.match_status !== 'descartado_regras') return false;
      if (classif === 'sem_perfil' && it.match_status) return false;
      if (busca) {
        const alvo = `${it.razao_social_orgao || ''} ${it.objeto || ''} ${it.uf || ''} ${it.perfil_nome || ''} ${it.motivo_descarte || ''}`.toLowerCase();
        if (!alvo.includes(busca)) return false;
      }
      return true;
    });

    document.getElementById('totalEditaisLog').textContent = `(${filtrados.length})`;
    if (tabelaEditaisLog) {
      tabelaEditaisLog.replaceData(filtrados);
      return;
    }

    tabelaEditaisLog = new Tabulator('#gradeEditaisLog', {
      data: filtrados,
      layout: 'fitColumns',
      height: '58vh',
      placeholder: 'Nenhum edital encontrado nesta coleta.',
      columns: [
        { title: 'UF', field: 'uf', width: 60, headerFilter: true },
        {
          title: 'Órgão / Processo',
          field: 'razao_social_orgao',
          widthGrow: 1.2,
          headerFilter: true,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return `<strong style="color:var(--text-hi)">${escaparHtml(d.razao_social_orgao)}</strong><div><small style="color:var(--text-lo)">${escaparHtml(d.numero_processo)} · ${escaparHtml(d.modalidade || '')}</small></div>`;
          },
        },
        {
          title: 'Objeto do Edital',
          field: 'objeto',
          widthGrow: 2,
          headerFilter: true,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            const link = d.url_oficial
              ? ` <a href="${escaparHtml(d.url_oficial)}" target="_blank" rel="noopener" style="font-size:11.5px;">Abrir portal ↗</a>`
              : '';
            return `<div style="white-space:normal;font-size:12.5px;">${escaparHtml(d.objeto)}${link}</div>`;
          },
        },
        { title: 'Perfil', field: 'perfil_nome', width: 145, formatter: (cell) => escaparHtml(cell.getValue() || '—') },
        { title: 'Classificação', field: 'match_status', width: 155, formatter: (cell) => pillClassificacao(cell.getValue()) },
        { title: 'Score', field: 'score_lexico', width: 75, formatter: (cell) => (cell.getValue() !== null && cell.getValue() !== undefined ? `${cell.getValue()} pts` : '—') },
        {
          title: 'Motivo / Observação',
          field: 'motivo_descarte',
          widthGrow: 1.3,
          formatter: (cell) => {
            const v = cell.getValue();
            return v ? `<span style="font-size:12px;color:var(--text-md);white-space:normal;">${escaparHtml(v)}</span>` : '<span style="color:var(--text-lo);">—</span>';
          },
        },
      ],
    });
  }

  async function abrirEditaisDoLog(logRow) {
    vistaPrincipal.hidden = true;
    vistaFormulario.hidden = true;
    vistaHistorico.hidden = true;
    vistaEditaisLog.hidden = false;
    window.scrollTo(0, 0);

    document.getElementById('tituloEditaisLog').innerHTML = `Editais Gravados: ${escaparHtml(logRow.fonte_nome)} <span class="head-count" id="totalEditaisLog"></span>`;
    document.getElementById('subEditaisLog').textContent = `Execução de ${formatarDataHoraSegundos(logRow.inicio_em)} até ${formatarDataHoraSegundos(logRow.fim_em)} (${formatarDuracao(logRow.inicio_em, logRow.fim_em)}).`;
    document.getElementById('resumoEditaisLog').innerHTML = '<div class="lic-card" style="padding:10px 14px;">Carregando editais...</div>';

    const { itens } = await requisitar(`/fontes/logs/${encodeURIComponent(logRow.id)}/editais`);
    todosEditaisLog = itens || [];

    const unicos = new Set(todosEditaisLog.map((x) => x.tender_id)).size;
    const aprovados = todosEditaisLog.filter((x) => x.match_status && x.match_status !== 'descartado_regras' && x.match_status !== 'descartado_usuario').length;
    const descartados = todosEditaisLog.filter((x) => x.match_status === 'descartado_regras').length;
    document.getElementById('resumoEditaisLog').innerHTML = `
      <div class="lic-card" style="padding:10px 14px;"><small style="color:var(--text-lo);">Editais gravados</small><div style="font-size:20px;font-weight:700;">${unicos}</div></div>
      <div class="lic-card" style="padding:10px 14px;"><small style="color:var(--text-lo);">Aprovados / Em IA</small><div style="font-size:20px;font-weight:700;color:var(--lic-ok);">${aprovados}</div></div>
      <div class="lic-card" style="padding:10px 14px;"><small style="color:var(--text-lo);">Descartados pelas regras</small><div style="font-size:20px;font-weight:700;color:var(--lic-erro);">${descartados}</div></div>
    `;
    aplicarFiltrosEditaisLog();
  }

  async function carregarHistorico(sourceIdForcado = null) {
    const selFonte = document.getElementById('filtroFonteLog');
    const atual = sourceIdForcado !== null ? sourceIdForcado : selFonte.value;
    selFonte.innerHTML = '<option value="">Todas as fontes</option>'
      + todasFontes.map((f) => `<option value="${escaparHtml(f.id)}">${escaparHtml(f.nome)}</option>`).join('');
    selFonte.value = atual || '';

    const { itens } = await requisitar('/fontes/logs?limit=300');
    todosLogs = itens || [];
    aplicarFiltrosHistorico();
  }

  function abrirHistorico(sourceId = '') {
    vistaPrincipal.hidden = true;
    vistaFormulario.hidden = true;
    vistaEditaisLog.hidden = true;
    vistaLimpeza.hidden = true;
    vistaHistorico.hidden = false;
    window.scrollTo(0, 0);
    carregarHistorico(sourceId).catch((err) => {
      document.getElementById('gradeHistoricoColetas').innerHTML = `<div class="lic-estado-vazio"><strong>Erro</strong><span>${escaparHtml(err.message)}</span></div>`;
    });
  }

  let origemLimpeza = 'principal';
  function abrirLimpeza(origem = 'principal') {
    origemLimpeza = origem;
    vistaPrincipal.hidden = true;
    vistaFormulario.hidden = true;
    vistaHistorico.hidden = true;
    vistaEditaisLog.hidden = true;
    vistaLimpeza.hidden = false;
    document.getElementById('resultadoLimpeza').hidden = true;
    const hoje = new Date().toISOString().slice(0, 10);
    if (!document.getElementById('limpezaAte').value) {
      document.getElementById('limpezaAte').value = hoje;
    }
    sincronizarModoLimpeza();
    window.scrollTo(0, 0);
  }

  function sincronizarModoLimpeza() {
    const tudo = document.getElementById('limpezaModo').value === 'tudo';
    document.getElementById('grupoLimpezaDe').hidden = tudo;
    document.getElementById('grupoLimpezaAte').hidden = tudo;
  }

  function inicioDiaUtc(dataLocal, dias = 0) {
    const d = new Date(`${dataLocal}T00:00:00`);
    d.setDate(d.getDate() + dias);
    return d.toISOString().replace('Z', '');
  }

  function lerPayloadLimpeza(simular) {
    const modo = document.getElementById('limpezaModo').value;
    const de = document.getElementById('limpezaDe').value;
    const ate = document.getElementById('limpezaAte').value;
    return {
      modo,
      de_utc: modo === 'periodo' && de ? inicioDiaUtc(de) : '',
      ate_utc: modo === 'periodo' && ate ? inicioDiaUtc(ate, 1) : '',
      incluir_descartados: document.getElementById('chkLimparDescartados').checked,
      incluir_vencidos: document.getElementById('chkLimparVencidos').checked,
      incluir_logs: document.getElementById('chkLimparLogs').checked,
      preservar_importantes: document.getElementById('chkPreservarImportantes').checked,
      simular,
    };
  }

  function mostrarResultadoLimpeza(tipo, html) {
    const el = document.getElementById('resultadoLimpeza');
    el.className = `lic-banner-coleta ${tipo}`;
    el.innerHTML = `<div class="lic-banner-corpo">${html}</div>`;
    el.hidden = false;
  }

  async function executarLimpeza(simular) {
    const payload = lerPayloadLimpeza(simular);
    if (payload.modo === 'periodo' && !document.getElementById('limpezaAte').value) {
      mostrarResultadoLimpeza('erro', '<strong>Informe a data final (Até).</strong>');
      return;
    }
    if (!simular) {
      const msg = payload.modo === 'tudo'
        ? 'Confirma limpar TODOS os registros selecionados? Esta ação não pode ser desfeita.'
        : 'Confirma limpar os registros selecionados no período informado? Esta ação não pode ser desfeita.';
      if (!window.confirm(msg)) return;
    }
    try {
      const r = await requisitar('/fontes/limpar', { method: 'POST', body: JSON.stringify(payload) });
      if (simular) {
        mostrarResultadoLimpeza(
          'ativo',
          `<strong>Prévia da limpeza:</strong> serão removidos <strong>${r.matches_removidos}</strong> registro(s) de triagem e <strong>${r.logs_removidos}</strong> log(s) de execução.`
        );
      } else {
        mostrarResultadoLimpeza(
          'ok',
          `<strong>Limpeza concluída:</strong> ${r.matches_removidos} registro(s) de triagem, ${r.editais_removidos} edital(is) órfão(s), ${r.logs_removidos} log(s) e ${r.arquivos_removidos} arquivo(s) removidos.`
        );
        carregar();
      }
    } catch (err) {
      mostrarResultadoLimpeza('erro', `<strong>Erro:</strong> ${escaparHtml(err.message)}`);
    }
  }

  document.getElementById('btnLimparBaseTopo').addEventListener('click', () => abrirLimpeza('principal'));
  document.getElementById('btnLimparBaseHist').addEventListener('click', () => abrirLimpeza('historico'));
  document.getElementById('btnVoltarLimpeza').addEventListener('click', () => {
    if (origemLimpeza === 'historico') abrirHistorico('');
    else voltarParaLista();
  });
  document.getElementById('limpezaModo').addEventListener('change', sincronizarModoLimpeza);
  document.getElementById('btnSimularLimpeza').addEventListener('click', () => executarLimpeza(true));
  document.getElementById('btnConfirmarLimpeza').addEventListener('click', () => executarLimpeza(false));

  document.getElementById('btnHistoricoColetas').addEventListener('click', () => abrirHistorico(''));
  document.getElementById('btnVoltarHistorico').addEventListener('click', voltarParaLista);
  document.getElementById('btnVoltarEditaisLog').addEventListener('click', () => {
    vistaEditaisLog.hidden = true;
    vistaHistorico.hidden = false;
    window.scrollTo(0, 0);
  });
  document.getElementById('filtroBuscaEditalLog').addEventListener('input', aplicarFiltrosEditaisLog);
  document.getElementById('filtroClassifEditalLog').addEventListener('change', aplicarFiltrosEditaisLog);
  document.getElementById('btnAtualizarHistorico').addEventListener('click', () => carregarHistorico(null));
  document.getElementById('filtroBuscaLog').addEventListener('input', aplicarFiltrosHistorico);
  document.getElementById('filtroFonteLog').addEventListener('change', aplicarFiltrosHistorico);
  document.getElementById('filtroStatusLog').addEventListener('change', aplicarFiltrosHistorico);

  async function alternarStatusLote(ativo) {
    const ids = fontesFiltradasAtuais.map((f) => f.id);
    if (!ids.length) return;
    const acao = ativo ? 'ligar' : 'desligar';
    if (!window.confirm(`Deseja ${acao} todas as ${ids.length} fonte(s) exibida(s) na grade?`)) return;
    try {
      const r = await requisitar('/fontes/lote/status', {
        method: 'PATCH',
        body: JSON.stringify({ ids, ativo }),
      });
      atualizarBannerColeta({ tipo: 'ok', mensagem: `${r.atualizadas || ids.length} fonte(s) ${ativo ? 'ligada(s)' : 'desligada(s)'} com sucesso.` });
      await carregar();
    } catch (err) {
      atualizarBannerColeta({ tipo: 'erro', mensagem: err.message });
    }
  }

  async function coletarTodasAtivas() {
    const ativas = fontesFiltradasAtuais.filter((f) => f.ativo);
    if (!ativas.length) {
      atualizarBannerColeta({ tipo: 'erro', mensagem: 'Nenhuma fonte ativa (ligada) entre as exibidas na grade.' });
      return;
    }
    if (!window.confirm(`Iniciar coleta em ${ativas.length} fonte(s) ativa(s)?`)) return;
    try {
      coletaIniciadaEmMs = Date.now();
      progressoColeta.clear();
      ativas.forEach((f) => {
        fontesColetando.add(f.id);
        progressoColeta.set(f.id, { nome: f.nome, fase: 'fila', mensagem: 'Na fila aguardando worker...' });
      });
      aplicarFiltros();
      renderizarProgressoColeta();
      iniciarMonitorPolling();
      await requisitar('/fontes/lote/executar', {
        method: 'POST',
        body: JSON.stringify({ ids: ativas.map((f) => f.id) }),
      });
    } catch (err) {
      ativas.forEach((f) => fontesColetando.delete(f.id));
      aplicarFiltros();
      atualizarBannerColeta({ tipo: 'erro', mensagem: err.message });
    }
  }

  document.getElementById('btnLigarTodas').addEventListener('click', () => alternarStatusLote(true));
  document.getElementById('btnDesligarTodas').addEventListener('click', () => alternarStatusLote(false));
  document.getElementById('btnColetarTodas').addEventListener('click', coletarTodasAtivas);

  document.getElementById('btnDescobrirPortal').addEventListener('click', async () => {
    const urlInput = document.getElementById('fUrlDescobrir');
    const btn = document.getElementById('btnDescobrirPortal');
    const bannerDesc = document.getElementById('bannerDescoberta');
    const url = urlInput.value.trim();
    if (!url) {
      bannerDesc.className = 'lic-banner-coleta erro';
      bannerDesc.innerHTML = '<div class="lic-banner-corpo"><span>Informe a URL do portal para analisar.</span></div>';
      bannerDesc.hidden = false;
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Analisando portal...';
    bannerDesc.className = 'lic-banner-coleta ativo';
    bannerDesc.innerHTML = '<strong><span class="lic-spin">⟳</span></strong><div class="lic-banner-corpo"><span>Inspecionando página e procurando API JSON...</span></div>';
    bannerDesc.hidden = false;

    try {
      const { sugestao } = await requisitar('/fontes/descobrir', {
        method: 'POST',
        body: JSON.stringify({ url }),
      });
      if (!document.getElementById('fId').value) {
        document.getElementById('fCodigo').value = sugestao.codigo || '';
      }
      document.getElementById('fNome').value = sugestao.nome || '';
      document.getElementById('fTipo').value = sugestao.tipo || 'scraper';
      document.getElementById('fRegiao').value = sugestao.regiao || 'Nacional';
      document.getElementById('fUf').value = sugestao.uf || 'BR';
      document.getElementById('fUrl').value = sugestao.url_sugerida || url;
      document.getElementById('fDescricao').value = sugestao.descricao || '';
      if (sugestao.segmento) document.getElementById('fSegmento').value = sugestao.segmento;
      if (sugestao.entidade) document.getElementById('fEntidade').value = sugestao.entidade;

      bannerDesc.className = `lic-banner-coleta ${sugestao.possui_captcha ? 'erro' : 'ok'}`;
      bannerDesc.innerHTML = `<strong>${sugestao.possui_captcha ? '⚠' : '✔'}</strong><div class="lic-banner-corpo"><div>${escaparHtml(sugestao.aviso)}</div></div>`;
    } catch (err) {
      bannerDesc.className = 'lic-banner-coleta erro';
      bannerDesc.innerHTML = `<strong>⚠</strong><div class="lic-banner-corpo"><span>${escaparHtml(err.message)}</span></div>`;
    } finally {
      btn.disabled = false;
      btn.textContent = '🔍 Analisar e Preencher';
    }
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
  document.getElementById('filtroColetaFonte').addEventListener('change', aplicarFiltros);

  carregar().catch((err) => {
    document.getElementById('gradeFontes').innerHTML = `<div class="lic-estado-vazio"><strong>Erro</strong><span>${escaparHtml(err.message)}</span></div>`;
  });

  if (typeof io === 'function') {
    const socket = io('/licita', { path: '/app/ia-licita/socket.io', transports: ['websocket', 'polling'], tryAllTransports: true });
    socket.on('conector:status', (ev) => {
      if (!ev || !ev.source_id) return;
      if (ev.fase === 'iniciando' || ev.fase === 'processando') {
        fontesColetando.add(ev.source_id);
        progressoColeta.set(ev.source_id, {
          nome: ev.nome || ev.source_id,
          fase: ev.fase,
          mensagem: ev.mensagem,
        });
        renderizarProgressoColeta();
        aplicarFiltros();
      } else if (ev.fase === 'concluido') {
        fontesColetando.delete(ev.source_id);
        progressoColeta.set(ev.source_id, {
          nome: ev.nome || ev.source_id,
          fase: 'concluido',
          mensagem: ev.mensagem,
        });
        renderizarProgressoColeta();
        carregar();
        if (!vistaHistorico.hidden) carregarHistorico();
      } else if (ev.fase === 'erro') {
        fontesColetando.delete(ev.source_id);
        progressoColeta.set(ev.source_id, {
          nome: ev.nome || ev.source_id,
          fase: 'erro',
          mensagem: ev.mensagem,
          sugestao: ev.sugestao || '',
          detalheTecnico: ev.detalhe_tecnico || '',
        });
        renderizarProgressoColeta();
        carregar();
        if (!vistaHistorico.hidden) carregarHistorico();
      }
    });
  }
})();
