'use strict';

// J2A Consultoria — CRUD didático em tela inteira de Fontes e APIs (Região, Pilar/Entidade, UF).

(() => {
  const { escaparHtml, formatarData, requisitar, iniciarAjudaCampos, filtroCampos, filtroLista, cabecalhoGrupo, agrupamentoNaGrade, abrirCaixaInfo } = window.LicitaUI;
  const fontesColetando = new Set();
  const progressoColeta = new Map();
  let pollingTimer = null;
  let coletaIniciadaEmMs = 0;
  let bannerLoteRecolhido = false;
  let bannerSortCol = 'padrao';
  let bannerSortDir = 'asc';

  function formatarDuracaoMs(ms) {
    if (ms === null || ms === undefined || Number.isNaN(Number(ms))) return '—';
    const seg = Number(ms) / 1000;
    if (seg < 60) return `${seg.toFixed(1)}s`;
    const min = Math.floor(seg / 60);
    const resto = Math.round(seg % 60);
    return `${min}m ${String(resto).padStart(2, '0')}s`;
  }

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
      banner.innerHTML = `<strong>${icone}</strong><div class="lic-banner-corpo" style="flex:1;min-width:0;"><div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;"><span>${escaparHtml(it.mensagem)}</span><button class="btn btn-ghost" type="button" data-acao="fechar-banner-unico" title="Fechar aviso" style="height:24px;padding:0 7px;font-size:12px;flex-shrink:0;">✕</button></div>${htmlSugestao}${htmlTecnico}</div>`;
      const btnFecharUnico = banner.querySelector('button[data-acao="fechar-banner-unico"]');
      if (btnFecharUnico) btnFecharUnico.addEventListener('click', () => { banner.hidden = true; });
      banner.hidden = false;
      return;
    }

    const emAndamentoFase = (f) => f === 'fila' || f === 'iniciando' || f === 'processando';
    const emAndamento = itens.filter((i) => emAndamentoFase(i.fase)).length;
    const concluidas = itens.filter((i) => i.fase === 'concluido').length;
    const comErro = itens.filter((i) => i.fase === 'erro').length;
    const soma = (campo) => itens.reduce((acc, i) => acc + Number(i[campo] || 0), 0);
    const tipoGeral = emAndamento > 0 ? 'ativo' : (comErro > 0 && concluidas === 0 ? 'erro' : 'ok');
    banner.className = `lic-banner-coleta ${tipoGeral}`;
    const iconeGeral = emAndamento > 0 ? '<span class="lic-spin" aria-hidden="true">⟳</span>' : (comErro > 0 ? '⚠' : '✔');

    // Ordem de leitura: erros, em andamento, quem trouxe mais novos, e por último quem não trouxe nada.
    const peso = (i) => (i.fase === 'erro' ? 0 : (emAndamentoFase(i.fase) ? 1 : 2));
    const duracaoEfetiva = (i) => {
      if (Number.isFinite(i.duracaoMs)) return i.duracaoMs;
      if (Number.isFinite(i.inicioMs) && emAndamentoFase(i.fase)) return Date.now() - i.inicioMs;
      return -1;
    };
    const ordenados = itens.slice().sort((a, b) => {
      if (bannerSortCol === 'padrao') {
        return peso(a) - peso(b) || Number(b.novos || 0) - Number(a.novos || 0) || String(a.nome).localeCompare(String(b.nome));
      }
      const dir = bannerSortDir === 'asc' ? 1 : -1;
      if (bannerSortCol === 'nome') return dir * String(a.nome || '').localeCompare(String(b.nome || ''));
      if (bannerSortCol === 'situacao') return dir * (peso(a) - peso(b) || String(a.fase || '').localeCompare(String(b.fase || '')));
      if (bannerSortCol === 'lidos') return dir * (Number(a.lidos ?? -1) - Number(b.lidos ?? -1));
      if (bannerSortCol === 'novos') return dir * (Number(a.novos ?? -1) - Number(b.novos ?? -1));
      if (bannerSortCol === 'retificados') return dir * (Number(a.retificados ?? -1) - Number(b.retificados ?? -1));
      if (bannerSortCol === 'tempo') return dir * (duracaoEfetiva(a) - duracaoEfetiva(b));
      return 0;
    });
    const num = (v, destaque) => {
      if (v === null || v === undefined) return '<span style="color:var(--text-lo);">—</span>';
      const n = Number(v || 0);
      if (!n) return '<span style="color:var(--text-lo);">0</span>';
      return destaque ? `<strong style="color:var(--accent);">${n}</strong>` : String(n);
    };
    const td = 'padding:3px 8px;border-bottom:1px solid var(--border);';
    const tdN = `${td}text-align:right;white-space:nowrap;`;
    const linhasHtml = ordenados.map((it) => {
      const andamento = emAndamentoFase(it.fase);
      let situacao;
      if (it.fase === 'concluido') situacao = '<span style="color:var(--lic-ok);font-weight:700;">✔ Concluída</span>';
      else if (it.fase === 'erro') situacao = `<span style="color:var(--lic-erro);font-weight:700;">⚠ Erro</span> <span style="color:var(--text-md);white-space:normal;">${escaparHtml(it.motivo || it.mensagem || '')}</span>`;
      else situacao = `<span style="color:var(--accent);"><span class="lic-spin">⟳</span> ${it.fase === 'fila' ? 'Na fila' : (it.fase === 'processando' ? 'Aplicando perfis' : 'Coletando')}</span>`;
      const semNada = it.fase === 'concluido' && !Number(it.novos || 0) && !Number(it.retificados || 0);
      const estiloLinha = semNada ? 'opacity:.6;' : '';
      const fim = it.fase === 'concluido';
      const tempoTxt = Number.isFinite(it.duracaoMs)
        ? formatarDuracaoMs(it.duracaoMs)
        : (Number.isFinite(it.inicioMs) && andamento ? `⏱ ${formatarDuracaoMs(Date.now() - it.inicioMs)}` : '—');
      return `<tr style="${estiloLinha}"><td style="${td}"><strong>${escaparHtml(it.nome)}</strong></td><td style="${td}">${situacao}</td>`
        + `<td style="${tdN}">${andamento && it.lidos === undefined ? '…' : num(it.lidos)}</td>`
        + `<td style="${tdN}">${fim ? num(it.novos, true) : '—'}</td>`
        + `<td style="${tdN}">${fim ? num(it.retificados) : '—'}</td>`
        + `<td style="${tdN}font-variant-numeric:tabular-nums;color:var(--text-md);">${tempoTxt}</td></tr>`;
    }).join('');
    const th = 'padding:3px 8px;text-align:left;font-size:11px;text-transform:uppercase;color:var(--text-lo);border-bottom:1px solid var(--border);position:sticky;top:0;background:var(--bg-card);cursor:pointer;user-select:none;';
    const thN = `${th}text-align:right;`;
    const setaOrd = (col) => (bannerSortCol === col ? (bannerSortDir === 'asc' ? ' ▲' : ' ▼') : '');
    const tabelaHtml = `<div style="max-height:260px;overflow:auto;margin-top:6px;"><table style="width:100%;border-collapse:collapse;font-size:12px;">`
      + `<thead><tr>`
      + `<th data-sort-col="nome" style="${th}">Fonte${setaOrd('nome')}</th>`
      + `<th data-sort-col="situacao" style="${th}">Situação${setaOrd('situacao')}</th>`
      + `<th data-sort-col="lidos" style="${thN}">Lidos${setaOrd('lidos')}</th>`
      + `<th data-sort-col="novos" style="${thN}">Novos${setaOrd('novos')}</th>`
      + `<th data-sort-col="retificados" style="${thN}">Retif.${setaOrd('retificados')}</th>`
      + `<th data-sort-col="tempo" style="${thN}">Tempo${setaOrd('tempo')}</th>`
      + `</tr></thead>`
      + `<tbody>${linhasHtml}</tbody></table></div>`;
    const btnResumo = emAndamento === 0
      ? '<div style="margin-top:8px;"><button class="btn btn-ghost" type="button" data-acao="ver-resumo-coleta" style="height:28px;padding:0 10px;font-size:12px;">Ver resumo desta coleta no Histórico →</button></div>'
      : '';
    const seta = bannerLoteRecolhido ? '▸' : '▾';
    banner.innerHTML = `<strong>${iconeGeral}</strong><div class="lic-banner-corpo" style="flex:1;min-width:0;">`
      + `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">`
      + `<div><strong>${emAndamento > 0 ? 'Coleta em andamento' : 'Coleta finalizada'}:</strong> ${itens.length} fonte(s) · ${concluidas} concluída(s) · ${comErro} com erro${emAndamento ? ` · ${emAndamento} em andamento` : ''}`
      + ` — <strong>${soma('lidos')}</strong> lido(s), <strong style="color:var(--accent);">${soma('novos')}</strong> novo(s), ${soma('retificados')} retificado(s)</div>`
      + `<div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">`
      + `<button class="btn btn-ghost" type="button" data-acao="toggle-banner-lote" title="${bannerLoteRecolhido ? 'Expandir detalhes' : 'Recolher detalhes'}" style="height:26px;padding:0 8px;font-size:12px;">${seta}</button>`
      + `<button class="btn btn-ghost" type="button" data-acao="fechar-banner-lote" title="Fechar aviso" style="height:26px;padding:0 8px;font-size:12px;">✕</button>`
      + `</div></div>`
      + `<div data-lote-corpo ${bannerLoteRecolhido ? 'hidden' : ''}>${tabelaHtml}${btnResumo}</div></div>`;
    const btn = banner.querySelector('button[data-acao="ver-resumo-coleta"]');
    if (btn) btn.addEventListener('click', () => abrirHistoricoDaColeta());
    const btnToggle = banner.querySelector('button[data-acao="toggle-banner-lote"]');
    if (btnToggle) {
      btnToggle.addEventListener('click', () => {
        bannerLoteRecolhido = !bannerLoteRecolhido;
        const corpo = banner.querySelector('[data-lote-corpo]');
        if (corpo) corpo.hidden = bannerLoteRecolhido;
        btnToggle.textContent = bannerLoteRecolhido ? '▸' : '▾';
        btnToggle.title = bannerLoteRecolhido ? 'Expandir detalhes' : 'Recolher detalhes';
      });
    }
    const btnFechar = banner.querySelector('button[data-acao="fechar-banner-lote"]');
    if (btnFechar) btnFechar.addEventListener('click', () => { banner.hidden = true; });
    banner.querySelectorAll('th[data-sort-col]').forEach((thEl) => {
      thEl.addEventListener('click', () => {
        const col = thEl.dataset.sortCol;
        if (bannerSortCol === col) bannerSortDir = bannerSortDir === 'asc' ? 'desc' : 'asc';
        else {
          bannerSortCol = col;
          bannerSortDir = col === 'nome' || col === 'situacao' ? 'asc' : 'desc';
        }
        renderizarProgressoColeta();
      });
    });
    banner.hidden = false;
  }

  // Mensagem de erro do coletor sem o prefixo "Erro em <fonte>:" (o nome já aparece na coluna Fonte).
  function motivoSemNome(mensagem, nome) {
    const txt = String(mensagem || '');
    const prefixo = `Erro em ${nome}: `;
    return txt.startsWith(prefixo) ? txt.slice(prefixo.length) : txt;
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
    banner.innerHTML = `<strong>${icone}</strong><div class="lic-banner-corpo" style="flex:1;min-width:0;"><div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;"><span>${escaparHtml(mensagem)}</span><button class="btn btn-ghost" type="button" data-acao="fechar-banner-simples" title="Fechar aviso" style="height:24px;padding:0 7px;font-size:12px;flex-shrink:0;">✕</button></div>${htmlSugestao}${htmlTecnico}</div>`;
    const btnFechar = banner.querySelector('button[data-acao="fechar-banner-simples"]');
    if (btnFechar) btnFechar.addEventListener('click', () => { banner.hidden = true; });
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
          const durMs = (log.inicio_em && log.fim_em)
            ? Math.max(0, new Date(`${String(log.fim_em).replace(' ', 'T')}Z`).getTime() - new Date(`${String(log.inicio_em).replace(' ', 'T')}Z`).getTime())
            : undefined;
          if (log.status === 'ok') {
            fontesColetando.delete(sid);
            progressoColeta.set(sid, {
              nome: log.fonte_nome,
              fase: 'concluido',
              mensagem: `${log.lidos || 0} lido(s), ${log.novos || 0} novo(s)`,
              lidos: Number(log.lidos || 0),
              novos: Number(log.novos || 0),
              retificados: Number(log.retificados || 0),
              duracaoMs: durMs,
            });
            mudou = true;
          } else if (log.status === 'erro') {
            fontesColetando.delete(sid);
            progressoColeta.set(sid, {
              nome: log.fonte_nome,
              fase: 'erro',
              mensagem: log.erro_resumo || 'Erro na coleta',
              motivo: separarErro(log.erro_resumo || 'Erro na coleta').resumo,
              duracaoMs: durMs,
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

  // Agrupamento recolhível nas grades de histórico (preferência por empresa + usuário).
  const gpLogs = agrupamentoNaGrade({
    gradeId: 'gradeHistoricoColetas',
    storageKey: 'licita_fontes_hist_group',
    allFields: [
      { field: 'dia', label: 'Dia' },
      { field: 'fonte_segmento', label: 'Segmento' },
      { field: 'fonte_nome', label: 'Fonte / API' },
      { field: 'status', label: 'Resultado' },
      { field: 'fonte_tipo', label: 'Tipo' },
    ],
    getTable: () => tabelaLogs,
  });

  // Cabeçalho do grupo com os totais do grupo (ex.: "PNCP (3) · 1.500 lidos · 42 novos · 5 aprovados").
  const cabecalhoGrupoLogs = (() => {
    const base = cabecalhoGrupo();
    return (valor, qtd, dados) => {
      const lista = Array.isArray(dados) ? dados : [];
      const s = (c) => lista.reduce((acc, l) => acc + Number(l[c] || 0), 0);
      const erros = lista.filter((l) => l.status === 'erro').length;
      const fmt = (n) => n.toLocaleString('pt-BR');
      const partes = [
        `${fmt(s('lidos'))} lidos`,
        `<strong style="color:${s('novos') ? 'var(--accent)' : 'inherit'};">${fmt(s('novos'))} novos</strong>`,
        `${fmt(s('classif_aprovados'))} aprovados`,
      ];
      if (erros) partes.push(`<span style="color:var(--lic-erro);">${erros} com erro</span>`);
      return `${base(valor, qtd)}<span style="font-weight:500;color:var(--text-md);margin-left:10px;font-size:12px;">· ${partes.join(' · ')}</span>`;
    };
  })();
  const gpEditaisLog = agrupamentoNaGrade({
    gradeId: 'gradeEditaisLog',
    storageKey: 'licita_fontes_editais_log_group',
    allFields: [
      { field: 'uf', label: 'UF' },
      { field: 'perfil_nome', label: 'Perfil' },
      { field: 'match_status', label: 'Classificação' },
    ],
    getTable: () => tabelaEditaisLog,
  });

  // Erro gravado como "resumo [Técnico: ...]": a grade mostra o resumo; o técnico abre sob demanda.
  // Remove também códigos de cor de terminal (ex.: [2m) que vêm do navegador automático.
  function limparAnsi(txt) {
    return String(txt || '').replace(/\u001b\[[0-9;]*m/g, '').replace(/\[(?:\d{1,2};?)+m/g, '');
  }
  function separarErro(txt) {
    const limpo = limparAnsi(txt);
    const i = limpo.indexOf(' [Técnico:');
    if (i < 0) return { resumo: limpo, tecnico: '' };
    return { resumo: limpo.slice(0, i).trim(), tecnico: limpo.slice(i + 10).replace(/\]\s*$/, '').trim() };
  }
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
      document.getElementById('fUsuario').value = fonte.config?.usuario || '';
      const fSenhaEl = document.getElementById('fSenha');
      if (fSenhaEl) {
        fSenhaEl.value = '';
        fSenhaEl.placeholder = fonte.config?.senha_configurada ? '•••••••• (senha salva — deixe em branco para manter)' : 'Deixe em branco se não exigir senha';
      }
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
      movableColumns: true,
      data: filtradas,
      layout: 'fitColumns',
      height: '66vh',
      groupBy: gp ? gp.getActiveFields() : [],
      groupHeader: window.LicitaUI.cabecalhoGrupo(),
      groupStartOpen: true,
      placeholder: 'Nenhuma fonte cadastrada.',
      columns: window.LicitaUI.colunasParaTela([
        {
          title: 'Segmento',
          field: 'segmento',
          celular: false,
          width: 135,
          headerFilter: true,
        },
        {
          title: 'Região',
          field: 'regiao',
          celular: false,
          width: 105,
          headerFilter: true,
        },
        {
          title: 'UF',
          field: 'uf',
          celular: false,
          width: 65,
          headerFilter: true,
        },
        {
          title: 'Pilar / Entidade',
          field: 'entidade',
          celular: false,
          width: 185,
          headerFilter: true,
        },
        {
          title: 'Instituição / Descrição / URL',
          field: 'nome',
          celular: { minWidth: 140 },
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
          celular: false,
          width: 90,
          headerFilter: 'select',
          headerFilterParams: { values: { '': 'Todos', api: 'API', scraper: 'Scraper' } },
        },
        {
          title: 'Status',
          field: 'ativo',
          celular: false,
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
          celular: false,
          width: 150,
          headerFilter: true,
          groupable: false,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            const falhas = Number(d.falhas_seguidas || 0);
            // 3+ erros seguidos desde o último sucesso: portal instável (só aviso; a coleta continua).
            const aviso = falhas >= 3
              ? `<div><span class="lic-pill lic-pill--aviso" title="${falhas} tentativas seguidas com erro desde a última coleta com sucesso. Veja o Histórico de Coletas.">Instável · ${falhas} falhas</span></div>`
              : '';
            return `${escaparHtml(formatarData(cell.getValue()))}${aviso}`;
          },
        },
        {
          title: 'Ações',
          field: 'id',
          celular: { width: 150, cssClass: 'lic-col-acoes' },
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
      ]),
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
    const usuario = document.getElementById('fUsuario')?.value.trim() || '';
    const senha = document.getElementById('fSenha')?.value || '';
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
        ...(usuario ? { usuario } : {}),
        ...(senha ? { senha_configurada: true, senha } : {}),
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
    const soma = (c) => lista.reduce((acc, l) => acc + Number(l[c] || 0), 0);
    const fmt = (n) => Number(n).toLocaleString('pt-BR');
    const fontesComNovos = new Set(lista.filter((l) => Number(l.novos || 0) > 0).map((l) => l.source_id)).size;
    const card = (rotulo, valor, cor = '', dica = '') => `<div class="lic-card" style="padding:10px 14px;"${dica ? ` title="${escaparHtml(dica)}"` : ''}><small style="color:var(--text-lo);">${rotulo}</small><div style="font-size:20px;font-weight:700;${cor ? `color:${cor};` : ''}">${valor}</div></div>`;
    el.innerHTML = [
      card('Coletas', fmt(total), '', 'Execuções de coleta no período e filtros escolhidos'),
      card('Com sucesso', fmt(ok), 'var(--lic-ok)'),
      card('Com erro', fmt(erro), 'var(--lic-erro)'),
      card('Taxa de sucesso', `${taxa}%`),
      card('Editais lidos', fmt(soma('lidos')), '', 'Tudo que as fontes devolveram, inclusive o que já estava na base'),
      card('Novos', fmt(soma('novos')), 'var(--accent)', 'Editais que entraram na base pela primeira vez'),
      card('Aprovados nos perfis', fmt(soma('classif_aprovados')), 'var(--lic-ok)', 'Novos que passaram nas regras de algum perfil e seguiram para a análise da IA'),
      card('Fontes com novos', fmt(fontesComNovos), '', 'Quantas fontes diferentes trouxeram pelo menos 1 edital novo'),
    ].join('');
  }

  function aplicarFiltrosHistorico() {
    const busca = document.getElementById('filtroBuscaLog').value.trim().toLowerCase();
    const sourceId = document.getElementById('filtroFonteLog').value;
    const status = document.getElementById('filtroStatusLog').value;
    const segmento = document.getElementById('filtroSegmentoLog').value;
    const volume = document.getElementById('filtroVolumeLog').value;

    const filtrados = todosLogs.filter((l) => {
      if (sourceId && l.source_id !== sourceId) return false;
      if (status && l.status !== status) return false;
      if (segmento && (l.fonte_segmento || '') !== segmento) return false;
      if (volume === 'com_novos' && !(Number(l.novos || 0) > 0)) return false;
      if (volume === 'com_aprovados' && !(Number(l.classif_aprovados || 0) > 0)) return false;
      if (volume === 'sem_novos' && (l.status !== 'ok' || Number(l.novos || 0) > 0 || Number(l.retificados || 0) > 0)) return false;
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
      movableColumns: true,
      data: filtrados,
      layout: 'fitColumns',
      height: '60vh',
      groupBy: gpLogs ? gpLogs.getActiveFields() : [],
      groupHeader: cabecalhoGrupoLogs,
      placeholder: 'Nenhuma coleta no período e filtros escolhidos.',
      columns: window.LicitaUI.colunasParaTela([
        {
          title: 'Início',
          field: 'inicio_em',
          celular: false,
          width: 145,
          headerFilter: 'input',
          headerFilterPlaceholder: 'dd/mm...',
          headerFilterFunc: filtroCampos('inicio_em'),
          formatter: (cell) => escaparHtml(formatarDataHoraSegundos(cell.getValue())),
        },
        {
          title: 'Término',
          field: 'fim_em',
          // Fora da grade para sobrar espaço à Fonte (Início + Tempo total já dizem quando terminou).
          visible: false,
          celular: false,
          width: 145,
          headerFilter: 'input',
          headerFilterPlaceholder: 'dd/mm...',
          headerFilterFunc: filtroCampos('fim_em'),
          formatter: (cell) => escaparHtml(formatarDataHoraSegundos(cell.getValue())),
        },
        {
          title: 'Tempo',
          field: 'fim_em',
          celular: false,
          width: 78,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return escaparHtml(formatarDuracao(d.inicio_em, d.fim_em));
          },
        },
        {
          title: 'Segmento',
          field: 'fonte_segmento',
          celular: false,
          width: 115,
          headerFilter: true,
        },
        {
          title: 'Fonte / API',
          field: 'fonte_nome',
          widthGrow: 1.5,
          minWidth: 230,
          celular: { minWidth: 150 },
          headerFilter: 'input',
          headerFilterPlaceholder: 'Nome, código ou tipo...',
          headerFilterFunc: filtroCampos('fonte_nome', 'fonte_codigo', 'fonte_tipo'),
          formatter: (cell) => {
            const d = cell.getRow().getData();
            return `<strong style="color:var(--text-hi)">${escaparHtml(d.fonte_nome)}</strong><div><small style="color:var(--text-lo)">${escaparHtml(d.fonte_codigo)} · ${escaparHtml(d.fonte_tipo)}</small></div>`;
          },
        },
        {
          title: 'Resultado',
          field: 'status',
          width: 105,
          celular: { width: 92 },
          ...filtroLista({ ok: 'Sucesso', erro: 'Erro', executando: 'Executando' }),
          formatter: (cell) => {
            const s = cell.getValue();
            if (s === 'ok') return '<span class="lic-pill lic-pill--ok">Sucesso</span>';
            if (s === 'erro') return '<span class="lic-pill lic-pill--erro">Erro</span>';
            return '<span class="lic-pill lic-pill--neutro">Executando</span>';
          },
        },
        colunaNumero('Lidos', 'lidos', { celular: false, dica: 'Tudo que a fonte devolveu, inclusive o que já estava na base' }),
        colunaNumero('Novos', 'novos', { cor: 'var(--accent)', dica: 'Editais que entraram na base pela primeira vez' }),
        colunaNumero('Retif.', 'retificados', { celular: false, dica: 'Editais já conhecidos que mudaram (data, valor ou objeto)' }),
        colunaNumero('Aprovados', 'classif_aprovados', { cor: 'var(--lic-ok)', dica: 'Novos que passaram nas regras de algum perfil e seguiram para a análise da IA' }),
        colunaNumero('Descart.', 'classif_descartados', { celular: false, dica: 'Novos descartados pelas regras dos perfis' }),
        {
          title: 'Detalhes / Motivo',
          field: 'erro_resumo',
          celular: false,
          widthGrow: 2,
          minWidth: 170,
          headerFilter: 'input',
          headerFilterPlaceholder: 'Filtrar motivo...',
          headerFilterFunc: filtroCampos('erro_resumo'),
          formatter: (cell) => {
            const val = cell.getValue();
            if (!val) return '<span style="color:var(--text-lo);">Concluída sem ocorrências</span>';
            const { resumo, tecnico } = separarErro(val);
            const btnTec = tecnico
              ? ' <button class="btn btn-ghost" type="button" data-acao="ver-tecnico" style="height:22px;padding:0 7px;font-size:11px;margin-left:4px;" title="Ver o detalhe técnico do erro">Detalhe técnico</button>'
              : '';
            return `<span style="color:var(--lic-erro);font-size:12px;white-space:normal;">${escaparHtml(resumo)}</span>${btnTec}`;
          },
          cellClick: (e, cell) => {
            if (!e.target.closest('button[data-acao="ver-tecnico"]')) return;
            const { resumo, tecnico } = separarErro(cell.getValue());
            abrirCaixaInfo({
              titulo: 'Detalhe técnico da coleta',
              html: `<p style="margin-top:0;">${escaparHtml(resumo)}</p><pre style="white-space:pre-wrap;word-break:break-word;font-size:12px;background:var(--bg-base);padding:10px;border-radius:8px;border:1px solid var(--border);max-height:50vh;overflow:auto;">${escaparHtml(tecnico.split(' | ').join('\n'))}</pre>`,
            });
          },
        },
        {
          title: 'Editais',
          field: 'id',
          width: 190,
          headerSort: false,
          formatter: (cell) => {
            const d = cell.getRow().getData();
            const qtd = Number(d.editais_gravados || 0);
            const btnVer = `<button class="btn btn-ghost" style="height:28px;padding:0 9px;font-size:12px;" data-acao="ver-editais" ${qtd > 0 ? '' : 'disabled'} title="${qtd > 0 ? 'Ver quais editais foram gravados nesta coleta e como foram classificados' : 'Nenhum edital novo gravado nesta coleta'}">Ver (${qtd})</button>`;
            const btnTriagem = `<button class="btn btn-ghost" style="height:28px;padding:0 9px;font-size:12px;margin-left:4px;" data-acao="ver-triagem" title="Abrir Editais Captados filtrado por esta fonte, para trabalhar os editais aprovados">Na Triagem</button>`;
            return btnVer + btnTriagem;
          },
          cellClick: (e, cell) => {
            if (e.target.closest('button[data-acao="ver-triagem"]')) {
              abrirTriagemDaFonte(cell.getRow().getData());
              return;
            }
            const btn = e.target.closest('button[data-acao="ver-editais"]');
            if (!btn || btn.disabled) return;
            abrirEditaisDoLog(cell.getRow().getData());
          },
        },
      ]),
    });
  }

  // Abre Editais Captados (Nova Visão) já filtrado pela fonte, numa aba própria do shell.
  function abrirTriagemDaFonte(logRow) {
    const nome = String(logRow.fonte_nome || logRow.fonte_codigo || 'Fonte');
    const qs = new URLSearchParams({ fonte: logRow.source_id, fonte_nome: nome });
    const url = `/app/ia-licita/triagem-v2.html?${qs.toString()}`;
    // O shell monta o título da aba como HTML: só texto simples, sem < > & ".
    const titulo = `Editais · ${nome.replace(/[<>&"]/g, '').slice(0, 40)}`;
    if (window.parent && window.parent !== window && typeof window.parent.abrirAbaLicita === 'function') {
      window.parent.abrirAbaLicita(`triagem_fonte_${logRow.source_id}`, titulo, url);
    } else {
      window.open(url, '_blank');
    }
  }

  // Coluna numérica ordenável: zero fica apagado; valor > 0 ganha a cor de destaque (quando houver).
  function colunaNumero(titulo, campo, { cor = '', dica = '', celular } = {}) {
    const col = {
      title: titulo,
      field: campo,
      width: 84,
      hozAlign: 'right',
      sorter: 'number',
      headerTooltip: dica || titulo,
      formatter: (cell) => {
        const d = cell.getRow().getData();
        if (d.status === 'erro') return '<span style="color:var(--text-lo);">—</span>';
        const n = Number(cell.getValue() || 0);
        if (!n) return '<span style="color:var(--text-lo);">0</span>';
        const txt = n.toLocaleString('pt-BR');
        return cor ? `<strong style="color:${cor};">${txt}</strong>` : txt;
      },
    };
    if (celular !== undefined) col.celular = celular;
    return col;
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
      movableColumns: true,
      data: filtrados,
      layout: 'fitColumns',
      height: '58vh',
      groupBy: gpEditaisLog ? gpEditaisLog.getActiveFields() : [],
      groupHeader: cabecalhoGrupo({ qualificado: 'Qualificado (IA)', aprovado_kanban: 'No Kanban', favorito: 'Favorito', pendente_ia: 'Aprovado (Aguard. IA)', descartado_regras: 'Descartado (Regras)', descartado_usuario: 'Descartado (Usuário)' }),
      placeholder: 'Nenhum edital encontrado nesta coleta.',
      columns: [
        { title: 'UF', field: 'uf', width: 60, headerFilter: true },
        {
          title: 'Órgão / Processo',
          field: 'razao_social_orgao',
          widthGrow: 1.2,
          headerFilter: 'input',
          headerFilterPlaceholder: 'Órgão ou processo...',
          headerFilterFunc: filtroCampos('razao_social_orgao', 'numero_processo'),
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
        { title: 'Perfil', field: 'perfil_nome', width: 145, headerFilter: 'input', headerFilterPlaceholder: 'Filtrar...', headerFilterFunc: filtroCampos('perfil_nome'), formatter: (cell) => escaparHtml(cell.getValue() || '—') },
        { title: 'Classificação', field: 'match_status', width: 155, ...filtroLista({ qualificado: 'Qualificado (IA)', aprovado_kanban: 'No Kanban', favorito: 'Favorito', pendente_ia: 'Aguard. IA', descartado_regras: 'Descartado (Regras)', descartado_usuario: 'Descartado (Usuário)' }), formatter: (cell) => pillClassificacao(cell.getValue()) },
        { title: 'Score', field: 'score_lexico', width: 75, formatter: (cell) => (cell.getValue() !== null && cell.getValue() !== undefined ? `${cell.getValue()} pts` : '—') },
        {
          title: 'Motivo / Observação',
          field: 'motivo_descarte',
          widthGrow: 1.3,
          headerFilter: 'input',
          headerFilterPlaceholder: 'Filtrar motivo...',
          headerFilterFunc: filtroCampos('motivo_descarte'),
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

    const periodo = document.getElementById('filtroPeriodoLog').value;
    const { de, ate } = intervaloDoPeriodo(periodo);
    const qs = new URLSearchParams({ limit: String(LIMITE_LOGS) });
    if (de) qs.set('de', de);
    if (ate) qs.set('ate', ate);
    const { itens } = await requisitar(`/fontes/logs?${qs.toString()}`);
    let lista = itens || [];
    if (periodo === 'ultima_rodada') lista = ultimaRodada(lista);
    todosLogs = lista.map((l) => ({ ...l, dia: diaLocal(l.inicio_em) }));

    // Segmentos presentes nas coletas carregadas (o valor escolhido é mantido se ainda existir).
    const selSeg = document.getElementById('filtroSegmentoLog');
    const segAtual = selSeg.value;
    const segmentos = Array.from(new Set(todosLogs.map((l) => l.fonte_segmento).filter(Boolean))).sort((a, b) => a.localeCompare(b));
    selSeg.innerHTML = '<option value="">Todos os segmentos</option>'
      + segmentos.map((s) => `<option value="${escaparHtml(s)}">${escaparHtml(s)}</option>`).join('');
    selSeg.value = segmentos.includes(segAtual) ? segAtual : '';

    document.getElementById('avisoPeriodoLog').textContent = textoAvisoPeriodo(periodo, todosLogs, (itens || []).length);
    aplicarFiltrosHistorico();
  }

  const LIMITE_LOGS = 500;
  // Coletas que começaram com menos de 5 minutos de intervalo entre si contam como a mesma rodada.
  const INTERVALO_RODADA_MS = 5 * 60 * 1000;
  // Quando o Histórico é aberto pelo painel ao vivo: início daquela coleta (ms).
  let rodadaDesdeMs = 0;

  function dataUtcSql(d) {
    return d.toISOString().slice(0, 19).replace('T', ' ');
  }

  function meiaNoiteLocal(diasAtras = 0) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - diasAtras);
    return d;
  }

  function intervaloDoPeriodo(periodo) {
    if (periodo === 'hoje') return { de: dataUtcSql(meiaNoiteLocal(0)) };
    if (periodo === '7d') return { de: dataUtcSql(meiaNoiteLocal(6)) };
    if (periodo === '30d') return { de: dataUtcSql(meiaNoiteLocal(29)) };
    if (periodo === 'desta_coleta' && rodadaDesdeMs) return { de: dataUtcSql(new Date(rodadaDesdeMs - 10000)) };
    if (periodo === 'personalizado') {
      const deTxt = document.getElementById('filtroDeLog').value;
      const ateTxt = document.getElementById('filtroAteLog').value;
      const r = {};
      if (deTxt) r.de = dataUtcSql(new Date(`${deTxt}T00:00:00`));
      if (ateTxt) {
        const fim = new Date(`${ateTxt}T00:00:00`);
        fim.setDate(fim.getDate() + 1);
        r.ate = dataUtcSql(fim);
      }
      return r;
    }
    return {};
  }

  // Lista vem da mais recente para a mais antiga: pega a primeira e as anteriores enquanto não houver pausa longa.
  function ultimaRodada(lista) {
    if (!lista.length) return [];
    const ms = (l) => parseDataUtc(l.inicio_em)?.getTime() || 0;
    const rodada = [lista[0]];
    for (let i = 1; i < lista.length; i += 1) {
      if (ms(lista[i - 1]) - ms(lista[i]) > INTERVALO_RODADA_MS) break;
      rodada.push(lista[i]);
    }
    return rodada;
  }

  function diaLocal(iso) {
    const d = parseDataUtc(iso);
    return d ? d.toLocaleDateString('pt-BR') : '(sem data)';
  }

  function textoAvisoPeriodo(periodo, lista, recebidas) {
    const hora = (iso) => {
      const d = parseDataUtc(iso);
      return d ? d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—';
    };
    if (!lista.length) return 'Nenhuma coleta encontrada no período escolhido.';
    const maisAntiga = lista[lista.length - 1].inicio_em;
    const maisRecente = lista[0].inicio_em;
    let txt = `Mostrando ${lista.length} coleta(s), de ${hora(maisAntiga)} até ${hora(maisRecente)}.`;
    if (periodo === 'ultima_rodada') txt = `Última rodada: ${lista.length} coleta(s) seguidas, iniciadas entre ${hora(maisAntiga)} e ${hora(maisRecente)}.`;
    if (periodo !== 'ultima_rodada' && recebidas >= LIMITE_LOGS) {
      txt += ` Atenção: o limite é de ${LIMITE_LOGS} coletas por consulta — escolha um período menor para ver as mais antigas.`;
    }
    return txt;
  }

  function sincronizarPeriodoLog() {
    const personalizado = document.getElementById('filtroPeriodoLog').value === 'personalizado';
    document.getElementById('grupoDatasLog').style.display = personalizado ? 'inline-flex' : 'none';
  }

  // Atalho do painel ao vivo: abre o Histórico mostrando só a coleta que acabou de rodar.
  function abrirHistoricoDaColeta() {
    const sel = document.getElementById('filtroPeriodoLog');
    let opt = sel.querySelector('option[value="desta_coleta"]');
    if (coletaIniciadaEmMs) {
      rodadaDesdeMs = coletaIniciadaEmMs;
      if (!opt) {
        opt = document.createElement('option');
        opt.value = 'desta_coleta';
        sel.insertBefore(opt, sel.firstChild);
      }
      opt.textContent = `Coleta iniciada em ${new Date(rodadaDesdeMs).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}`;
      sel.value = 'desta_coleta';
    } else {
      sel.value = 'ultima_rodada';
    }
    ['filtroFonteLog', 'filtroSegmentoLog', 'filtroStatusLog', 'filtroVolumeLog', 'filtroBuscaLog'].forEach((id) => {
      document.getElementById(id).value = '';
    });
    sincronizarPeriodoLog();
    abrirHistorico('');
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
  document.getElementById('btnAtualizarHistorico').addEventListener('click', (ev) => window.LicitaUI.comGiro(ev.currentTarget, () => carregarHistorico(null)));
  document.getElementById('filtroBuscaLog').addEventListener('input', aplicarFiltrosHistorico);
  document.getElementById('filtroFonteLog').addEventListener('change', aplicarFiltrosHistorico);
  document.getElementById('filtroStatusLog').addEventListener('change', aplicarFiltrosHistorico);
  document.getElementById('filtroSegmentoLog').addEventListener('change', aplicarFiltrosHistorico);
  document.getElementById('filtroVolumeLog').addEventListener('change', aplicarFiltrosHistorico);
  const recarregarHistoricoPeriodo = () => carregarHistorico(null).catch((err) => {
    document.getElementById('avisoPeriodoLog').textContent = `Erro ao carregar: ${err.message}`;
  });
  document.getElementById('filtroPeriodoLog').addEventListener('change', () => {
    sincronizarPeriodoLog();
    if (document.getElementById('filtroPeriodoLog').value !== 'personalizado') recarregarHistoricoPeriodo();
  });
  document.getElementById('filtroDeLog').addEventListener('change', recarregarHistoricoPeriodo);
  document.getElementById('filtroAteLog').addEventListener('change', recarregarHistoricoPeriodo);

  function obterFontesVisiveisNaGrade() {
    if (tabela && typeof tabela.getData === 'function') {
      const ativasTab = tabela.getData('active');
      if (Array.isArray(ativasTab)) return ativasTab;
    }
    return fontesFiltradasAtuais;
  }

  async function alternarStatusLote(ativo) {
    const visiveis = obterFontesVisiveisNaGrade();
    const alvos = visiveis.filter((f) => (ativo ? !f.ativo : Boolean(f.ativo)));
    if (!alvos.length) {
      atualizarBannerColeta({
        tipo: 'ativo',
        mensagem: ativo
          ? 'Todas as fontes exibidas na grade já estão ligadas.'
          : 'Todas as fontes exibidas na grade já estão desligadas.',
      });
      return;
    }
    const ids = alvos.map((f) => f.id);
    const acao = ativo ? 'ligar' : 'desligar';
    if (!window.confirm(`Deseja ${acao} as ${ids.length} fonte(s) ${ativo ? 'desligada(s)' : 'ligada(s)'} exibida(s) na grade?`)) return;
    try {
      const r = await requisitar('/fontes/lote/status', {
        method: 'PATCH',
        body: JSON.stringify({ ids, ativo }),
      });
      await carregar();
      if (tabela) tabela.redraw(true);
      atualizarBannerColeta({ tipo: 'ok', mensagem: `${r.atualizadas || ids.length} fonte(s) ${ativo ? 'ligada(s)' : 'desligada(s)'} com sucesso.` });
    } catch (err) {
      atualizarBannerColeta({ tipo: 'erro', mensagem: err.message });
    }
  }

  async function coletarTodasAtivas() {
    const ativasRaw = obterFontesVisiveisNaGrade().filter((f) => f.ativo);
    const ativas = ativasRaw.slice().sort((a, b) => (a.codigo === 'tce_rs' ? -1 : (b.codigo === 'tce_rs' ? 1 : 0)));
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
  document.getElementById('btnColetarTodas').addEventListener('click', (ev) => window.LicitaUI.comGiro(ev.currentTarget, coletarTodasAtivas));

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
  document.getElementById('btnAtualizarFontes').addEventListener('click', (ev) => window.LicitaUI.comGiro(ev.currentTarget, carregar));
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
        const ant = progressoColeta.get(ev.source_id);
        fontesColetando.add(ev.source_id);
        progressoColeta.set(ev.source_id, {
          nome: ev.nome || ev.source_id,
          fase: ev.fase,
          mensagem: ev.mensagem,
          lidos: ev.lidos,
          inicioMs: ev.inicio_em_ms || ant?.inicioMs || Date.now(),
        });
        renderizarProgressoColeta();
        aplicarFiltros();
      } else if (ev.fase === 'concluido') {
        const ant = progressoColeta.get(ev.source_id);
        fontesColetando.delete(ev.source_id);
        progressoColeta.set(ev.source_id, {
          nome: ev.nome || ev.source_id,
          fase: 'concluido',
          mensagem: ev.mensagem,
          lidos: Number(ev.lidos || 0),
          novos: Number(ev.novos || 0),
          retificados: Number(ev.retificados || 0),
          duracaoMs: Number.isFinite(ev.duracao_ms) ? ev.duracao_ms : (ant?.inicioMs ? Date.now() - ant.inicioMs : undefined),
        });
        renderizarProgressoColeta();
        carregar();
        if (!vistaHistorico.hidden) carregarHistorico();
      } else if (ev.fase === 'erro') {
        const ant = progressoColeta.get(ev.source_id);
        fontesColetando.delete(ev.source_id);
        progressoColeta.set(ev.source_id, {
          nome: ev.nome || ev.source_id,
          fase: 'erro',
          mensagem: ev.mensagem,
          motivo: motivoSemNome(ev.mensagem, ev.nome || ev.source_id),
          sugestao: ev.sugestao || '',
          detalheTecnico: ev.detalhe_tecnico || '',
          duracaoMs: Number.isFinite(ev.duracao_ms) ? ev.duracao_ms : (ant?.inicioMs ? Date.now() - ant.inicioMs : undefined),
        });
        renderizarProgressoColeta();
        carregar();
        if (!vistaHistorico.hidden) carregarHistorico();
      }
    });
  }
})();
