(() => {
  'use strict';

  const TOKEN_KEY = 'svc_token_externo';
  const THEME_KEY = 'iaservice_j2a_theme';
  const $ = (id) => document.getElementById(id);
  let retornoPanel = null;
  let detalhesTecnicos = null;
  let chatInterno = null;
  let analiseLogs = null;

  const state = {
    token: localStorage.getItem(TOKEN_KEY) || '',
    phone: '',
    challengeId: '',
    tokenEscolha: '',
    whoami: null,
    queueFilter: 'todos',
    queueWaiting: 'todos',
    riskFilter: 'todos',
    riskConsultant: 'todos',
    knowledgeTab: 'internal',
    activePanel: 'conversation',
    mobileTarget: 'queue',
    queue: [],
    risk: { consultores: [], chamados: [] },
    selected: null,
    atendimentoId: null,
    messages: [],
    localAttachments: [],
    softAttachments: [],
    arquivosBlob: new Map(),
    miniaturas: new Map(),
    miniaturasComFalha: new Set(),
    filaMiniaturas: [],
    miniaturasAtivas: 0,
    pendingFiles: [],
    research: null,
    pesquisaConhecimento: null,
    dossie: null,
    investigations: [],
    trilha: [],
    trilhaExpandida: new Set(),
    processing: new Set(),
    chatStatusText: null,
    chatStatusAtendimentoId: null,
    autoTimer: null,
    countdownTimer: null,
    nextRefreshAt: 0,
    avaliacaoMensagemId: null,
    // state.processing guarda atendimentoId (retornado por abrir-atendimento),
    // mas renderQueue itera sobre chamados (chamadoId) -- este mapa resolve
    // chamadoId -> atendimentoId para o badge "pesquisando" saber qual
    // chave consultar em state.processing. Populado em selectTicket() assim
    // que abrir-atendimento resolve o atendimentoId real.
    atendimentoIdPorChamado: new Map(),
    // Guard contra multiplos pollMessages concorrentes para o MESMO
    // atendimentoId (bug real, 2026-10: reabrir o mesmo chamado varias
    // vezes antes da pre-analise anterior terminar criava um novo polling
    // fire-and-forget a cada vez; cada um escrevia em
    // state.chatStatusText/chatStatusAtendimentoId, e o indicador podia
    // ficar "preso" na tela mesmo apos a resposta real ja ter chegado --
    // um F5 limpava porque reiniciava o JS do zero, matando os pollings
    // antigos). Analogo ao preAnalisesEmAndamento do backend
    // (radar-service.js), mas do lado do cliente.
    pollingsAtivos: new Set(),
    // atendimentoIds cuja pesquisa terminou enquanto OUTRO chamado estava na
    // tela -- alimenta o badge "Concluida" da fila ate o analista abrir o
    // chamado (pedido do usuario, 2026-10). So em memoria: F5 limpa.
    concluidosNaoVistos: new Set(),
  };

  // Avaliacao Humana (2026-10) -- mesmos criterios/faixas de
  // frontend/atendimento.html (apps/IA Service/frontend/atendimento.html),
  // portados ao J2A.
  const CRITERIOS_AVALIACAO = [
    ['compreensaoProblema', 'Compreensão do problema'],
    ['aproveitamentoEvidencias', 'Aproveitamento das evidências'],
    ['profundidadeTecnica', 'Profundidade técnica'],
    ['orientacaoPratica', 'Orientação prática'],
    ['confiabilidadeTecnica', 'Confiabilidade técnica'],
  ];
  const FAIXAS_AVALIACAO = [
    { chave: 'EXCELENTE', rotulo: 'Excelente', min: 22, max: 25 },
    { chave: 'BOA', rotulo: 'Boa', min: 18, max: 21 },
    { chave: 'PARCIAL', rotulo: 'Parcial', min: 13, max: 17 },
    { chave: 'INSATISFATORIA', rotulo: 'Insatisfatória', min: 0, max: 12 },
  ];
  function faixaDeNotaTotal(notaTotal) {
    return FAIXAS_AVALIACAO.find((f) => notaTotal >= f.min && notaTotal <= f.max)?.rotulo || 'Insatisfatória';
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  // Links curtos (pedido do usuário, 2026-11-18): a URL longa vira link clicável com o
  // título do artigo — da lista "Fontes consultadas" da própria mensagem ou do endereço.
  // Só apresentação: o texto gravado e o "copiar" continuam com a URL completa.
  // Mesma função em radar.html (tela interna).
  function textoComLinksCurtos(texto) {
    const bruto = String(texto ?? '');
    const chave = (url) => { try { return decodeURI(url); } catch (_) { return url; } };
    const RE_FONTE = /^- (.+?) — (https?:\/\/\S+?)( — .*)?$/;
    const titulos = new Map();
    for (const linha of bruto.split('\n')) {
      const f = linha.match(RE_FONTE);
      if (f) titulos.set(chave(f[2]), f[1].trim());
    }
    const tituloDe = (url) => {
      if (titulos.has(chave(url))) return titulos.get(chave(url));
      try {
        const u = new URL(url);
        const ultimo = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
        const base = ultimo.replace(/^\d+-/, '').replace(/[-_]+/g, ' ').trim() || u.hostname;
        return base.length > 70 ? `${base.slice(0, 67).trimEnd()}…` : base;
      } catch (_) { return url; }
    };
    const link = (url, rotulo) => `<a class="link-curto" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(url)}">${escapeHtml(rotulo)}</a>`;
    const linhaHtml = (linha) => {
      const f = linha.match(RE_FONTE);
      if (f) return `- ${link(f[2], f[1].trim())}${escapeHtml(f[3] || '')}`;
      let html = '';
      let pos = 0;
      for (const m of linha.matchAll(/https?:\/\/[^\s<>"'`)\]]+/g)) {
        const url = m[0].replace(/[.,;:!?]+$/, '');
        html += escapeHtml(linha.slice(pos, m.index)) + link(url, tituloDe(url));
        pos = m.index + url.length;
      }
      return html + escapeHtml(linha.slice(pos));
    };
    // Lista sem marcador (pedido do usuário, 2026-11-18, #036996): o prompt separa
    // parágrafos com linha em branco, então várias linhas seguidas no mesmo bloco são
    // itens. Vira lista quando há 2+ itens só de texto; linha de URL, "e" solto ou item
    // que já tem marcador ("1.", "-") deixa o bloco como está.
    const RE_FECHAMENTO = /^\s*(isso|esse|essa|esses|essas|este|esta|com isso|assim|dessa forma|desse modo|com esse|com essa)\b/i;
    const ehItemTexto = (l) => l.trim() && !/^\s*(https?:\/\/\S+|e|ou)\s*$/i.test(l) && !/^\s*([-•*]|\d+[.)])\s/.test(l);
    const linhas = bruto.split('\n');
    const saida = [];
    for (let i = 0; i < linhas.length;) {
      if (!linhas[i].trim()) { saida.push(linhaHtml(linhas[i])); i++; continue; }
      let fim = i;
      while (fim + 1 < linhas.length && linhas[fim + 1].trim()) fim++;
      let itens = linhas.slice(i + 1, fim + 1);
      // A lista termina na linha em branco; uma frase de fechamento colada no bloco
      // ("Isso serve para...") fica fora da lista, como parágrafo normal.
      const fechamento = itens.length >= 3 && RE_FECHAMENTO.test(itens[itens.length - 1]) ? itens[itens.length - 1] : null;
      if (fechamento) itens = itens.slice(0, -1);
      if (itens.length >= 2 && itens.every(ehItemTexto)) {
        saida.push(linhaHtml(linhas[i]) + itens.map((l) => `<span class="item-lista">${linhaHtml(l.trim())}</span>`).join('') + (fechamento ? `<span class="fim-lista">${linhaHtml(fechamento)}</span>` : ''));
      } else {
        for (let k = i; k <= fim; k++) saida.push(linhaHtml(linhas[k]));
      }
      i = fim + 1;
    }
    return saida.join('\n');
  }

  function text(value, fallback = '-') {
    const s = String(value ?? '').trim();
    return s || fallback;
  }

  function toast(message) {
    const el = $('toast');
    el.textContent = message;
    el.classList.add('active');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => el.classList.remove('active'), 3600);
  }

  function setBusy(button, busy, label) {
    if (!button) return;
    // Botao so-icone (ex. research-btn, sem texto visivel por design — ver
    // "Remove texto do botao Pesquisar Solucoes") nunca deve ter o conteudo
    // substituido por um label de texto: isso estoura a largura fixa do
    // botao e vaza por cima dos elementos vizinhos no cabecalho. Para esses
    // casos so alterna o estado visual (spinner via .loading), sem tocar no
    // innerHTML.
    if (button.classList.contains('icon-only')) {
      button.classList.toggle('loading', !!busy);
      button.disabled = !!busy;
      return;
    }
    if (busy) {
      button.dataset.originalHtml = button.innerHTML;
      const labelEl = button.querySelector('span:last-child');
      if (labelEl) labelEl.textContent = label || 'Aguarde...';
      else button.textContent = label || 'Aguarde...';
      button.classList.add('loading');
      button.disabled = true;
    } else {
      if (button.dataset.originalHtml) button.innerHTML = button.dataset.originalHtml;
      button.classList.remove('loading');
      button.disabled = false;
    }
  }

  function setAccessStatus(message, type = '') {
    const el = $('access-status');
    el.textContent = message || '';
    el.className = `status-line${type ? ' ' + type : ''}`;
  }

  function digits(value) {
    return String(value || '').replace(/\D/g, '');
  }

  function formatPhone(value) {
    const d = digits(value);
    if (d.length === 13 && d.startsWith('55')) return `+55 (${d.slice(2, 4)}) ${d.slice(4, 9)}-${d.slice(9)}`;
    if (d.length === 12 && d.startsWith('55')) return `+55 (${d.slice(2, 4)}) ${d.slice(4, 8)}-${d.slice(8)}`;
    return d ? `+${d}` : '';
  }

  function digitCountBeforeCaret(value, caret) {
    return digits(String(value || '').slice(0, Math.max(0, caret || 0))).length;
  }

  function caretAfterDigitIndex(value, digitIndex) {
    if (digitIndex <= 0) return value.startsWith('+') ? 1 : 0;
    let seen = 0;
    for (let i = 0; i < value.length; i += 1) {
      if (/\d/.test(value[i])) {
        seen += 1;
        if (seen >= digitIndex) return i + 1;
      }
    }
    return value.length;
  }

  function codeInputs() {
    return [...document.querySelectorAll('#code-row input')];
  }

  function codeValue() {
    return codeInputs().map((input) => input.value).join('');
  }

  function syncHiddenCode() {
    $('code-input').value = codeValue();
  }

  function setAccessStep(step) {
    const isPhone = step === 'phone';
    const isCode = step === 'code';
    const isCompany = step === 'company';
    $('phone-form').hidden = !isPhone;
    $('code-form').hidden = !isCode;
    $('company-form').hidden = !isCompany;
    $('phone-form').classList.toggle('active', isPhone);
    $('code-form').classList.toggle('active', isCode);
    $('company-form').classList.toggle('active', isCompany);
    $('pill-phone').classList.toggle('active', isPhone);
    $('pill-code').classList.toggle('active', isCode || isCompany);
    $('access-panel-title').textContent = isPhone ? 'Identifique seu WhatsApp' : isCompany ? 'Escolha a empresa' : 'Confirme o código';
    $('access-panel-subtitle').textContent = isPhone
      ? 'Informe o número com DDI e DDD para receber o código de entrada.'
      : isCompany ? 'Seu telefone está cadastrado em mais de um cliente.'
        : 'Verifique a mensagem recebida e conclua o acesso ao Radar.';
    setAccessStatus('');
    if (isPhone) setTimeout(() => $('phone-input').focus(), 0);
    if (isCode) setTimeout(() => codeInputs()[0]?.focus(), 0);
  }

  function apiHeaders(json = true) {
    const headers = {};
    if (json) headers['Content-Type'] = 'application/json';
    if (state.token) headers['x-sessao-externa'] = state.token;
    return headers;
  }

  async function request(path, options = {}) {
    const json = options.json !== false;
    // cache:'no-store' -- pedido do usuario (ja levantado em sessoes
    // anteriores): o chat da IA nunca pode servir uma resposta antiga do
    // cache HTTP do navegador em vez de buscar o estado real do servidor.
    // Sem isso, mensagens/dossie apagados manualmente (ex. botao "Pesquisas
    // e Dossies da IA" na Base Historica) podiam continuar aparecendo no
    // J2A mesmo numa aba aberta DEPOIS da limpeza, ate um F5 forcar o
    // navegador a ignorar o cache.
    const res = await fetch(path, {
      cache: 'no-store',
      ...options,
      headers: { ...apiHeaders(json), ...(options.headers || {}) },
    });
    const body = await res.json().catch(() => ({}));
    if ((res.status === 401 || res.status === 403) && state.token) {
      localStorage.removeItem(TOKEN_KEY);
      state.token = '';
      showAccess('Sessao expirada. Entre novamente.');
    }
    if (!res.ok) {
      const erro = new Error(body.error || `Erro ${res.status}`);
      erro.status = res.status;
      throw erro;
    }
    return body;
  }

  const ext = (path) => `/api/ia-service-externo${path}`;
  const noticiasChat = window.IaNoticiasChat.criar({
    alvo: $('news-content'),
    buscar: async offset => {
      const token = state.token;
      const resultado = await request(ext(`/noticias?offset=${offset}`));
      if (token !== state.token) throw new Error('A sessão foi alterada.');
      return resultado;
    },
    buscarFontes: async () => {
      const token = state.token;
      const resultado = await request(ext('/noticias/fontes'));
      if (token !== state.token) throw new Error('A sessão foi alterada.');
      return resultado;
    }
  });

  // Queda de conexão durante a pesquisa (proxy, Wi-Fi, VPN) não é falha da pesquisa:
  // o servidor segue trabalhando e grava a resposta (achado real, #036996, 2026-11-18:
  // a tela desistiu e a resposta apareceu depois). Erro com código HTTP de aplicação
  // (validação, permissão, falha da IA) continua sendo falha na hora.
  const ESPERA_MAX_APOS_QUEDA_MS = 10 * 60 * 1000;
  function quedaDeConexao(err) {
    return !err?.status || [502, 503, 504].includes(err.status);
  }

  async function contarRespostasIA(atendimentoId) {
    try {
      const msgs = await request(ext(`/atendimentos/${encodeURIComponent(atendimentoId)}/mensagens`));
      return Array.isArray(msgs) ? msgs.filter((m) => m.papel === 'assistant').length : null;
    } catch (_) { return null; }
  }

  // Acompanha o andamento no servidor até surgir uma resposta nova da IA (true) ou o
  // servidor confirmar que o turno acabou sem ela (false). Nunca reenvia a pergunta.
  async function aguardarRespostaAposQueda(atendimentoId, respostasAntes) {
    const limite = Date.now() + ESPERA_MAX_APOS_QUEDA_MS;
    let semAndamento = 0;
    while (Date.now() < limite) {
      await new Promise((r) => setTimeout(r, 3000));
      let etapas;
      try {
        const p = await request(ext(`/atendimentos/${encodeURIComponent(atendimentoId)}/progresso`));
        etapas = Array.isArray(p?.etapas) ? p.etapas : [];
      } catch (_) { continue; } // servidor ainda inalcançável: segue esperando
      const pronta = etapas.some((e) => String(e?.texto ?? e).startsWith(ETAPA_RESPOSTA_PRONTA));
      if (!pronta && etapas.length) { semAndamento = 0; continue; }
      if (!pronta && ++semAndamento < 2) continue;
      const agora = await contarRespostasIA(atendimentoId);
      if (agora != null && respostasAntes != null && agora > respostasAntes) return true;
      if (agora != null && respostasAntes == null && pronta) return true;
      if (!pronta && agora != null) return false; // turno encerrado no servidor sem resposta nova
    }
    return false;
  }

  function applyTheme(value) {
    const theme = value || localStorage.getItem(THEME_KEY) || 'system';
    document.documentElement.dataset.theme = theme;
    document.querySelectorAll('#theme-switch [data-theme-option]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.themeOption === theme);
    });
    // O botao fechado mostra o icone do tema escolhido; as opcoes ficam no menu.
    const escolhido = document.querySelector(`#theme-switch [data-theme-option="${theme}"]`);
    const toggle = $('theme-toggle');
    if (toggle && escolhido) {
      toggle.textContent = escolhido.querySelector('span')?.textContent || toggle.textContent;
      toggle.title = `Tema: ${escolhido.textContent.trim()}`;
    }
    localStorage.setItem(THEME_KEY, theme);
  }

  function setThemeMenu(open) {
    const menu = $('theme-menu');
    const toggle = $('theme-toggle');
    if (!menu || !toggle) return;
    // Dentro do menu da conta as opcoes ficam sempre visiveis.
    if (menu.closest('.account-panel')) return;
    menu.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  }

  function closeTopbarMenus(except) {
    document.querySelectorAll('.topbar-menu[open]').forEach((menu) => {
      if (menu !== except) menu.open = false;
    });
    if (!except || !except.querySelector('#theme-switch')) setThemeMenu(false);
  }

  function showAccess(message) {
    $('pending-invite-backdrop')?.classList.remove('ativo');
    state.tokenEscolha = '';
    retornoPanel?.clear();
    chatInterno?.stop();
    // Sempre volta ao passo do telefone com os digitos limpos -- antes, depois
    // de Sair a tela reaparecia no passo "Codigo" com o codigo antigo.
    codeInputs().forEach((input) => { input.value = ''; });
    $('code-input').value = '';
    setAccessStep('phone');
    $('access-screen').hidden = false;
    $('radar-screen').hidden = true;
    $('app').dataset.view = 'access';
    setAccessStatus(message || '', message ? 'error' : '');
  }

  function showRadar() {
    $('access-screen').hidden = true;
    $('radar-screen').hidden = false;
    $('app').dataset.view = 'radar';
  }

  function initials(name) {
    return text(name, 'IA').split(/\s+/).slice(0, 2).map((p) => p[0]).join('').toUpperCase();
  }

  function formatDate(value) {
    if (!value) return '-';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    return d.toLocaleDateString('pt-BR');
  }

  function formatDateTime(value) {
    if (!value) return '-';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    // Hora no padrao brasileiro com "h" (05h40 / 17h40): deixa claro que e
    // relogio de 24 horas, sem AM/PM.
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}h${p(d.getMinutes())}`;
  }

  function formatNumber(value, decimals = 1) {
    if (value === null || value === undefined || value === '') return '-';
    const n = Number(value);
    if (!Number.isFinite(n)) return String(value);
    return n.toLocaleString('pt-BR', { maximumFractionDigits: decimals });
  }

  function formatDays(value) {
    if (value === null || value === undefined || value === '') return '-';
    return `${formatNumber(value)} dias`;
  }

  function formatHours(value) {
    if (value === null || value === undefined || value === '') return '-';
    return `${formatNumber(value)} h`;
  }

  function formatSize(bytes) {
    const n = Number(bytes || 0);
    if (!n) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
    return `${(n / (1024 * 1024)).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`;
  }

  function waitingLabel(value) {
    if (!value) return null;
    const v = String(value).toUpperCase();
    if (v.includes('ATENDENTE')) return 'Aguardando Atendente';
    if (v.includes('CLIENTE')) return 'Aguardando Cliente';
    if (v.includes('FORNECEDOR')) return 'Aguardando Fornecedor';
    return `Aguardando: ${value}`;
  }

  function waitingBadge(value, fallback = '') {
    const label = waitingLabel(value) || fallback;
    if (!label) return '';
    const tone = label === 'Aguardando Atendente' ? 'danger'
      : label === 'Aguardando Cliente' ? 'ok'
        : value ? 'warn' : '';
    return `<span class="sla-status waiting-status ${tone}">${escapeHtml(label)}</span>`;
  }

  function slaBadge(value) {
    const label = text(value, '');
    if (!label) return '';
    const cls = label === 'Em atraso' ? 'danger' : label === 'Proxima do vencimento' ? 'warn' : label === 'Em dia' ? 'ok' : '';
    const display = label === 'Proxima do vencimento' ? 'Próximo a vencer' : label;
    return `<span class="sla-status ${cls}">${escapeHtml(display)}</span>`;
  }

  function safeUrl(url) {
    try {
      const u = new URL(url, location.origin);
      if (!['http:', 'https:'].includes(u.protocol)) return '';
      return u.href;
    } catch (_) {
      return '';
    }
  }

  function currentTicketTitle(c) {
    return c?.titulo || c?.assunto || c?.breveDescricao || '(sem titulo)';
  }

  async function startLogin(event) {
    event.preventDefault();
    const phone = digits($('phone-input').value);
    if (phone.length < 10 || phone.length > 15) {
      setAccessStatus('Informe o número com DDI e DDD.', 'error');
      return;
    }
    const btn = $('request-code-btn');
    setBusy(btn, true, 'Enviando...');
    setAccessStatus('Enviando código pelo WhatsApp...');
    try {
      const body = await request('/api/ia-service-publico/login/iniciar', {
        method: 'POST',
        body: JSON.stringify({ telefone: phone }),
      });
      state.phone = phone;
      state.challengeId = body.challengeId;
      $('phone-summary').textContent = body.destino || formatPhone(phone);
      $('code-destination').textContent = `Codigo enviado para ${body.destino || 'o WhatsApp informado'}.`;
      codeInputs().forEach((input) => { input.value = ''; });
      $('code-input').value = '';
      setAccessStep('code');
      setAccessStatus('Código enviado. Confira seu WhatsApp.', 'ok');
    } catch (err) {
      setAccessStatus(err.message, 'error');
    } finally {
      setBusy(btn, false);
    }
  }

  async function verifyLogin(event) {
    event.preventDefault();
    syncHiddenCode();
    const code = $('code-input').value.trim();
    if (code.length !== 6) {
      setAccessStatus('Digite os 6 dígitos do código.', 'error');
      return;
    }
    const btn = $('verify-code-btn');
    setBusy(btn, true, 'Validando...');
    try {
      const body = await request('/api/ia-service-publico/login/verificar', {
        method: 'POST',
        body: JSON.stringify({ challengeId: state.challengeId, telefone: state.phone, codigo: code }),
      });
      if (body.escolhaEmpresa) {
        state.tokenEscolha = body.tokenEscolha || '';
        renderCompanyChoice(body.empresas || []);
        return;
      }
      finishLogin(body.token);
    } catch (err) {
      setAccessStatus(err.message, 'error');
    } finally {
      setBusy(btn, false);
    }
  }

  function renderCompanyChoice(companies) {
    setAccessStep('company');
    $('company-list').innerHTML = companies.map((c) => `
      <button class="company-option" type="button" data-company-id="${escapeHtml(c.id)}">${escapeHtml(c.nome || `Empresa ${c.id}`)}</button>
    `).join('') || '<div class="status-line">Nenhuma empresa disponivel.</div>';
  }

  async function chooseCompany(event) {
    const btn = event.target.closest('[data-company-id]');
    if (!btn) return;
    setBusy(btn, true, 'Entrando...');
    try {
      const body = await request('/api/ia-service-publico/login/escolher-empresa', {
        method: 'POST',
        body: JSON.stringify({ telefone: state.phone, empresaId: btn.dataset.companyId, tokenEscolha: state.tokenEscolha }),
      });
      finishLogin(body.token);
    } catch (err) {
      setAccessStatus(err.message, 'error');
      setBusy(btn, false);
    }
  }

  function finishLogin(token) {
    state.tokenEscolha = '';
    state.token = token || '';
    localStorage.setItem(TOKEN_KEY, state.token);
    bootRadar();
  }

  // Zera todo estado de chat/fila em memoria antes de (re)entrar no Radar --
  // pedido explicito do usuario (ja levantado em sessoes anteriores): login
  // nunca pode herdar nenhum resquicio de uma sessao/chamado anterior nesta
  // mesma aba (ex. trocar de empresa, ou sessao expirar e logar de novo sem
  // dar F5). Mantem so token/preferencias de tema, que sao do dispositivo,
  // nao da sessao.
  function _resetEstadoDoChat() {
    noticiasChat.limpar();
    pendenciasAvaliacao = [];
    avaliacoesParaAtualizar = [];
    metricasAvaliacoes = null;
    atualizacaoSelecionada = null;
    $('pending-invite-backdrop')?.classList.remove('ativo');
    if ($('pending-evaluations-count')) $('pending-evaluations-count').textContent = '';
    detalhesTecnicos?.close(false);
    retornoPanel?.clear();
    state.queue = [];
    analiseLogs?.reset();
    state.risk = { consultores: [], chamados: [] };
    state.selected = null;
    state.retornoBase = null;
    state.relatedById = new Map();
    $('voltar-chamado-base').hidden = true;
    state.atendimentoId = null;
    state.messages = [];
    state.localAttachments = [];
    state.softAttachments = [];
    state.pendingFiles = [];
    invalidarPesquisaConhecimento();
    state.dossie = null;
    state.investigations = [];
    state.trilha = [];
    state.trilhaExpandida = new Set();
    state.processing = new Set();
    state.chatStatusText = null;
    state.chatStatusAtendimentoId = null;
    state.avaliacaoMensagemId = null;
    state.atendimentoIdPorChamado = new Map();
    state.pollingsAtivos = new Set();
    state.concluidosNaoVistos = new Set();
    // O estado em memoria nao basta: o DOM do caso anterior continuava
    // visivel apos um novo login na mesma aba (sessao expirada -> login), mesmo
    // com as mensagens ja apagadas no servidor -- so um F5 limpava
    // (reportado em producao, 2026-10).
    $('case-view').hidden = true;
    $('empty-state').hidden = false;
    for (const id of ['messages', 'evidence-content', 'details-content', 'trail-content', 'knowledge-content', 'pending-evaluations-content']) {
      const el = $(id);
      if (el) el.innerHTML = '';
    }
    fecharModalAvaliacao();
    fecharModalAnexos();
    fecharVisualizadorAnexo();
    limparArquivosEmMemoria();
  }

  async function bootRadar() {
    if (!state.token) {
      showAccess();
      return;
    }
    _resetEstadoDoChat();
    try {
      state.whoami = await request(ext('/whoami'));
      showRadar();
      $('company-name').textContent = state.whoami.empresaNome || '-';
      $('consultant-name').textContent = state.whoami.consultorNome || 'Consultor';
      const accountCompany = $('account-company-readonly');
      const accountConsultant = $('account-consultant-readonly');
      if (accountCompany) accountCompany.textContent = state.whoami.empresaNome || '-';
      if (accountConsultant) accountConsultant.textContent = state.whoami.consultorNome || 'Consultor';
      $('user-initials').textContent = initials(state.whoami.consultorNome);
      // Presença (Monitor de Acessos) e Chat interno ligam JÁ — antes esperavam
      // a fila e o Radar terminarem de carregar (pode demorar com a
      // atualização do SoftExpert) e o botão Mensagens aparecia atrasado.
      iniciarPresenca();
      chatInterno?.start();
      await Promise.allSettled([loadPreferences(), loadQueue(), loadRisk()]);
      setupAutoRefresh();
      setMobileTarget('queue');
      carregarAvaliacoesPendentes(true).catch(() => null);
    } catch (err) {
      showAccess(err.message);
    }
  }

  async function loadPreferences() {
    const toggle = $('pre-analysis-toggle');
    const tokenDoPedido = state.token;
    let pref;
    try {
      pref = await request(ext('/radar/minhas-preferencias'));
    } catch (err) {
      // Nunca deixa o toggle "ligado por padrao" fingindo ser a preferencia real.
      toggle.disabled = true;
      toggle.title = 'Nao foi possivel carregar a preferencia de pre-analise.';
      toast(`Nao foi possivel carregar a preferencia de pre-analise: ${err.message}`);
      throw err;
    }
    if (state.token !== tokenDoPedido) return;
    toggle.disabled = false;
    toggle.title = '';
    toggle.checked = pref.preAnaliseAutomatica !== false;
    renderPreferenciaPadrao(pref);
    try {
      const config = await request(ext('/radar/config'));
      if (config?.autoRefreshSegundos != null) $('auto-refresh-select').value = String(config.autoRefreshSegundos);
    } catch (_) {
      // Mantem o valor padrao do <select> (900s) se a config ainda nao existir/falhar.
    }
  }

  // O padrao vem do cadastro da Plataforma; a escolha feita aqui e pessoal e
  // fica guardada a parte (nunca altera o cadastro). Mostra o aviso e o botao
  // "Voltar ao padrao" so quando a escolha pessoal difere do padrao.
  function renderPreferenciaPadrao(pref) {
    const box = $('pre-analysis-padrao');
    if (!box) return;
    const difere = pref && pref.preAnalisePessoal !== null && pref.preAnalisePessoal !== undefined
      && pref.preAnalisePessoal !== (pref.preAnalisePadrao !== false);
    box.hidden = !difere;
    if (difere) {
      $('pre-analysis-padrao-texto').textContent = `Sua escolha. Padrão do cadastro: ${pref.preAnalisePadrao !== false ? 'Automática' : 'Manual'}.`;
    }
  }

  async function savePreferences(valor) {
    // valor: undefined = usa o toggle; null = voltar ao padrao do cadastro.
    const enviar = valor === undefined ? $('pre-analysis-toggle').checked : valor;
    try {
      const pref = await request(ext('/radar/minhas-preferencias'), {
        method: 'PUT',
        body: JSON.stringify({ preAnaliseAutomatica: enviar }),
      });
      $('pre-analysis-toggle').checked = pref.preAnaliseAutomatica !== false;
      renderPreferenciaPadrao(pref);
      toast(enviar === null ? 'Voltou ao padrão do cadastro.' : 'Preferencia salva.');
    } catch (err) {
      toast(`Nao foi possivel salvar: ${err.message}`);
    }
  }

  async function saveAutoRefreshConfig() {
    try {
      const autoRefreshSegundos = Number($('auto-refresh-select').value || 0);
      await request(ext('/radar/config'), {
        method: 'PUT',
        body: JSON.stringify({ autoRefreshSegundos }),
      });
    } catch (err) {
      toast(`Nao foi possivel salvar o intervalo: ${err.message}`);
    }
  }

  async function loadQueue({ forceSync = false, silencioso = false } = {}) {
    if (!silencioso) $('queue-list').innerHTML = '<div class="empty-block">Carregando fila...</div>';
    const params = new URLSearchParams({ filtro_sla: state.queueFilter });
    if (forceSync) params.set('force_sync', 'true');
    try {
      const body = await request(ext(`/radar/fila?${params.toString()}`));
      state.queue = body.chamados || [];
      updateQueueWaitingOptions();
      renderQueue();
      posSincronizacaoFila(body.sincronizacao);
    } catch (err) {
      $('queue-list').innerHTML = `<div class="empty-block">Nao foi possivel carregar a fila: ${escapeHtml(err.message)}</div>`;
    }
  }

  // Refresh sincroniza em segundo plano: a fila aparece na hora e esta rotina
  // consulta de novo (sem forcar) ate terminar, entao o analista ve fila,
  // cabecalho e mensagens atualizados sem clicar outra vez. Parcial e sinalizado.
  let pollSyncTimer = null;
  let pollSyncTentativas = 0;
  let ultimoProgressoAplicado = null;
  function posSincronizacaoFila(sinc) {
    if (pollSyncTimer) { clearTimeout(pollSyncTimer); pollSyncTimer = null; }
    if (sinc?.status === 'em_andamento') {
      if (pollSyncTentativas === 0) toast('Atualizando chamados a partir do SoftExpert...');
      // Etapa prioritaria concluida: tela e chat aberto ja refletem os dados novos.
      if (sinc.progresso?.etapa === 'tela_atualizada' && sinc.progresso.em !== ultimoProgressoAplicado) {
        ultimoProgressoAplicado = sinc.progresso.em;
        if (state.selected) {
          const atualizado = state.queue.find((c) => c.id === state.selected.id);
          if (atualizado) state.selected = atualizado;
          if (!state.processing.has(state.atendimentoId)) sincronizarChatAtivo();
        }
      }
      if (pollSyncTentativas < 60) {
        pollSyncTentativas++;
        pollSyncTimer = setTimeout(() => loadQueue({ silencioso: true }), 1500);
      } else {
        pollSyncTentativas = 0;
        toast('A atualizacao esta demorando; use o botao de atualizar novamente.');
      }
      return;
    }
    const veioDeSync = pollSyncTentativas > 0 || sinc?.status === 'concluido';
    pollSyncTentativas = 0;
    const res = sinc?.resultado;
    if (!veioDeSync || !res) return;
    if (res.motivosParcial?.length) console.warn('[Refresh] atualizacao parcial/falha — motivos:', res.motivosParcial);
    if (res.falhou) toast('Nao foi possivel atualizar agora; os dados exibidos podem estar desatualizados.');
    else if (res.sucesso === true) toast('Fila atualizada.');
    else toast('Atualizacao parcial: alguns chamados nao puderam ser atualizados agora.');
    if (state.selected) {
      const atualizado = state.queue.find((c) => c.id === state.selected.id);
      if (atualizado) state.selected = atualizado;
      if (!state.processing.has(state.atendimentoId)) sincronizarChatAtivo();
    }
  }

  // Estado dos botoes Enviar/Pesquisar e POR CHAMADO: so ficam ocupados se o
  // atendimento que esta na tela esta em state.processing. Antes, setBusy
  // mexia no botao global e o spinner de um chamado vazava para o outro,
  // bloqueando pesquisas paralelas em chamados diferentes.
  // Chamado encerrado: consulta apenas — sem enviar mensagem, anexar nem pesquisar
  // (o backend tambem recusa: 409 CHAMADO_ENCERRADO).
  function aplicarModoSomenteLeitura() {
    const ro = !!state.somenteLeitura;
    ['message-input', 'file-input', 'send-btn'].forEach((id) => { const el = $(id); if (el) el.disabled = ro; });
    const composer = $('composer');
    if (composer) composer.classList.toggle('somente-leitura', ro);
    const msg = $('message-input');
    if (msg) msg.placeholder = ro ? 'Chamado encerrado: somente consulta.' : placeholderMensagem();
    botoesPesquisar().forEach((pesquisar) => { pesquisar.disabled = ro || pesquisar.disabled; });
    atualizarDicaPesquisar();
    const aviso = $('case-readonly-banner');
    if (aviso) aviso.hidden = !ro;
  }

  // Trilho da fila recolhida: mostra o numero do chamado aberto (clicavel para reabrir).
  function atualizarRotuloFila(ticket) {
    const el = $('queue-rail-label');
    if (el) el.textContent = ticket?.numero ? `#${ticket.numero} · Fila` : 'Fila de chamados';
  }

  // Pesquisar existe no topo e no campo de mensagem (2026-11-19: quem digita não
  // via o do topo). Os dois são o mesmo botão: estado, dica e trava juntos, para
  // nunca disparar duas pesquisas seguidas.
  function botoesPesquisar() {
    return [$('research-btn'), $('composer-research-btn')].filter(Boolean);
  }

  function placeholderMensagem() {
    return window.matchMedia('(max-width: 900px)').matches ? 'Digite ou toque em 🔎' : 'Digite sua mensagem ou use 🔎 para a Jaade pesquisar';
  }

  function atualizarDicaPesquisar() {
    const ocupado = !!state.atendimentoId && state.processing.has(state.atendimentoId);
    const comTexto = !!$('message-input')?.value.trim();
    const dica = state.somenteLeitura ? 'Chamado encerrado: pesquisa indisponível'
      : ocupado ? 'A Jaade já está pesquisando este chamado...'
        : comTexto ? 'Pesquisar o chamado com a Jaade. A pesquisa não usa o que você escreveu: para a Jaade considerar, use Enviar ➤'
          : 'Pesquisar o chamado com a Jaade: ela lê o histórico e os anexos e busca a solução, sem precisar digitar';
    botoesPesquisar().forEach((b) => { b.title = dica; });
  }

  // Chamado ainda sem resposta da Jaade: as lupas brilham alguns segundos ao abrir,
  // uma vez por chamado (sem piscar o tempo todo).
  function destacarPesquisarSeNuncaPesquisado() {
    const id = state.atendimentoId;
    if (!id || state.somenteLeitura || state.processing.has(id) || state.destaquePesquisarFeito === id) return;
    state.destaquePesquisarFeito = id;
    if ((state.messages || []).some((m) => m.papel === 'assistant')) return;
    botoesPesquisar().forEach((b) => b.classList.add('destaque'));
    setTimeout(() => botoesPesquisar().forEach((b) => b.classList.remove('destaque')), 6000);
  }

  function syncBotoesAcao() {
    const ocupado = !!state.atendimentoId && state.processing.has(state.atendimentoId);
    botoesPesquisar().forEach((b) => setBusy(b, ocupado));
    atualizarDicaPesquisar();
    // Envio: animação da seta "voando" no lugar do texto "Enviando" (que não
    // cabia no botão de 40px).
    const enviar = $('send-btn');
    if (enviar) {
      enviar.classList.toggle('sending', ocupado);
      enviar.disabled = ocupado || !!state.somenteLeitura;
      enviar.setAttribute('aria-label', ocupado ? 'Enviando mensagem' : 'Enviar mensagem');
      enviar.title = ocupado ? 'Enviando e aguardando a IA...' : 'Enviar mensagem';
    }
    if (state.somenteLeitura) aplicarModoSomenteLeitura();
  }

  function queueWaitingLabel(chamado) {
    return waitingLabel(chamado.aguardandoConsolidado || chamado.situacaoRetorno) || 'Aguardando não informado';
  }

  function updateQueueWaitingOptions() {
    const options = [...new Set(state.queue.map(queueWaitingLabel))]
      .sort((a, b) => a.localeCompare(b, 'pt-BR'));
    if (state.queueWaiting !== 'todos' && !options.includes(state.queueWaiting)) {
      state.queueWaiting = 'todos';
    }
    $('queue-waiting-filter').innerHTML = '<option value="todos">Todos</option>'
      + options.map((label) => `<option value="${escapeHtml(label)}">${escapeHtml(label)}</option>`).join('');
    $('queue-waiting-filter').value = state.queueWaiting;
  }

  function renderQueue() {
    syncBotoesAcao();
    $('queue-waiting-control').classList.toggle('active', state.queueWaiting !== 'todos');
    const term = $('queue-search').value.trim().toLowerCase();
    const filtered = state.queue.filter((c) => {
      if (state.queueWaiting !== 'todos' && queueWaitingLabel(c) !== state.queueWaiting) return false;
      if (!term) return true;
      return [c.numero, c.clienteNome, c.solicitanteNome, c.produto, currentTicketTitle(c)]
        .some((v) => String(v || '').toLowerCase().includes(term));
    });
    $('queue-count').textContent = `${filtered.length} chamado(s)`;
    if (!filtered.length) {
      $('queue-list').innerHTML = '<div class="empty-block">Nenhum chamado encontrado para este filtro.</div>';
      return;
    }
    $('queue-list').innerHTML = filtered.map((c) => `
      <button class="ticket ${state.selected?.id === c.id ? 'active' : ''}" data-ticket-id="${escapeHtml(c.id)}">
        <span class="ticket-top">
          <span class="ticket-number">#${escapeHtml(c.numero)}</span>
          ${pesquisaBadge(c.id)}
          <span class="ticket-statuses">
            ${waitingBadge(c.aguardandoConsolidado || c.situacaoRetorno, 'Aguardando não informado')}
            ${slaBadge(c.slaPrazo)}
          </span>
        </span>
        <span class="ticket-title">${escapeHtml(currentTicketTitle(c))}</span>
        <span class="ticket-meta">${escapeHtml([c.clienteNome, c.produto].filter(Boolean).join(' | '))}<br>Aberto em ${escapeHtml(formatDate(c.dataAbertura))}</span>
      </button>
    `).join('');
  }

  // Indicador de pesquisa em andamento por chamado (pedido do usuario,
  // 2026-10: "nunca sei quando a pesquisa do primeiro ou do segundo que
  // naveguei acabou"). Mostra "Pesquisando..." enquanto o atendimento
  // daquele chamado esta em state.processing (setado em pollMessages/
  // sendMessage/researchSolutions). Quando a pesquisa termina com outro
  // chamado na tela, mostra "Concluida" ate o analista abrir o chamado
  // (state.concluidosNaoVistos).
  function pesquisaBadge(chamadoId) {
    const atendimentoId = state.atendimentoIdPorChamado.get(String(chamadoId));
    if (!atendimentoId) return '';
    if (state.processing.has(atendimentoId)) return '<span class="badge warn pulsing">Pesquisando…</span>';
    if (state.concluidosNaoVistos.has(atendimentoId)) return '<span class="badge ok">Concluída</span>';
    return '';
  }

  // Chamado cuja pesquisa terminou fora da tela vira "Concluida" na fila ate
  // ser aberto; se ja esta na tela, o analista ve a resposta e nao precisa de sinal.
  function marcarConcluidoSeNaoVisivel(atendimentoId) {
    if (!atendimentoId || atendimentoId === state.atendimentoId) return;
    state.concluidosNaoVistos.add(atendimentoId);
  }

  async function selectTicket(id, { aPartirBase = false, retorno = false } = {}) {
    const ticket = state.queue.find((c) => String(c.id) === String(id))
      || state.risk.chamados.find((c) => String(c.id) === String(id))
      || state.relatedById?.get(String(id))
      || (String(state.retornoBase?.id) === String(id) ? state.retornoBase : null);
    if (!ticket) return;
    const manterConhecimento = state.activePanel === 'knowledge' && !aPartirBase && !retorno;
    if (aPartirBase && state.selected && String(state.selected.id) !== String(id)) state.retornoBase = state.selected;
    else if (retorno || !aPartirBase) state.retornoBase = null;
    $('voltar-chamado-base').hidden = !state.retornoBase;
    state.somenteLeitura = ticket.statusEncerramento === 'Encerrado';
    aplicarModoSomenteLeitura();
    atualizarRotuloFila(ticket);
    const atendimentoConhecido = state.atendimentoIdPorChamado.get(String(ticket.id));
    if (atendimentoConhecido) state.concluidosNaoVistos.delete(atendimentoConhecido);
    state.selected = ticket;
    analiseLogs?.contextChanged();
    detalhesTecnicos?.close(false);
    retornoPanel?.contextChanged();
    invalidarPesquisaConhecimento();
    state.dossie = null;
    state.investigations = [];
    state.trilha = [];
    state.trilhaExpandida = new Set();
    state.localAttachments = [];
    state.softAttachments = [];
    state.softAttachmentsErro = null;
    state.softAttachmentsCarregando = true;
    state.anexosFaltantes = [];
    limparArquivosEmMemoria();
    state.messages = [];
    state.atendimentoId = null;
    renderQueue();
    renderCaseShell();
    setPanel(manterConhecimento ? 'knowledge' : 'conversation');
    setMobileTarget(manterConhecimento ? 'more' : 'conversation');
    try {
      // Anexos do SoftExpert vêm ao vivo pelo Agente Local: carregam em
      // paralelo e não seguram mais a abertura da conversa (antes eram
      // aguardados primeiro, a cada clique no chamado).
      // Também não seguram os painéis: a lista se renderiza sozinha ao chegar.
      loadSoftAttachments(ticket.id);
      const open = await request(ext(`/radar/chamados/${encodeURIComponent(ticket.id)}/abrir-atendimento`), { method: 'POST' });
      if (String(state.selected?.id) !== String(ticket.id)) return;
      state.atendimentoId = open.atendimentoId;
      if (open.chamado) {
        // Chamado aberto fora da fila (ex.: Base de Conhecimento): completa nomes/prazos.
        state.selected = { ...ticket, ...open.chamado };
        state.somenteLeitura = open.somenteLeitura === true || state.selected.statusEncerramento === 'Encerrado';
        aplicarModoSomenteLeitura();
        renderCaseShell();
      }
      state.atendimentoIdPorChamado.set(String(ticket.id), open.atendimentoId);
      state.concluidosNaoVistos.delete(open.atendimentoId);
      syncBotoesAcao();
      carregarPesquisaConhecimento();
      const [conversa] = await Promise.allSettled([
        loadMessages(),
        loadLocalAttachments(),
        loadDossier(),
        loadInvestigations(),
        loadTrilha(),
      ]);
      renderAllCaseData();
      if (conversa.status === 'rejected') mostrarFalhaConversa(ticket.id, conversa.reason);
      // Bug real corrigido (2026-10): a chamada nao passava atendimentoId
      // como 1o argumento (assinatura exige -- ver comentario de
      // pollMessages), entao a guarda "atendimentoId !== state.atendimentoId"
      // comparava 60 (o antigo 1o argumento "times") contra o atendimentoId
      // real e sempre retornava cedo -- o polling nunca rodava de fato, e o
      // indicador "Aguardando pre-analise..." podia ficar preso na tela sem
      // nunca checar se a resposta ja chegou.
      if (open.preAnaliseDisparada) pollMessages(state.atendimentoId, 60, 3000, 'Aguardando pre-analise automatica da IA...');
    } catch (err) {
      toast(`Nao foi possivel abrir o chamado: ${err.message}`);
      mostrarFalhaConversa(ticket.id, err);
    }
  }

  function mostrarFalhaConversa(ticketId, err) {
    if (String(state.selected?.id) !== String(ticketId)) return;
    $('messages').innerHTML = `<div class="empty-block" role="alert">Não foi possível carregar a conversa (${escapeHtml(mensagemDeErro(err))}). <button type="button" class="message-reenviar" data-tentar-abrir="${escapeHtml(ticketId)}">Tentar de novo</button></div>`;
  }

  function mensagemDeErro(err) {
    return err?.name === 'TimeoutError' ? 'tempo esgotado' : (err?.message || 'erro de comunicação');
  }

  function renderCaseShell() {
    $('empty-state').hidden = true;
    $('case-view').hidden = false;
    const c = state.selected;
    $('case-title').textContent = currentTicketTitle(c);
    $('case-number').textContent = `#${c.numero || '-'}`;
    $('case-badges').innerHTML = [
      waitingBadge(c.aguardandoConsolidado || c.situacaoRetorno),
      slaBadge(c.slaPrazo),
      c.tecnicoResponsavelNome ? `<span class="badge">Consultor: ${escapeHtml(c.tecnicoResponsavelNome)}</span>` : '',
    ].filter(Boolean).join('');
    $('case-meta').innerHTML = [
      ['Cliente', c.clienteNome],
      ['Usuario', [c.solicitanteNome, c.solicitanteEmail].filter(Boolean).join(' - ')],
      ['Produto', c.produto],
      ['Previsao', c.slaDataPrevFim ? formatDateTime(c.slaDataPrevFim) : null],
    ].map(([k, v]) => `<div><span>${escapeHtml(k)}</span><strong>${escapeHtml(text(v))}</strong></div>`).join('');
    $('messages').innerHTML = '<div class="empty-block">Carregando conversa...</div>';
    renderBotaoAnexosChamado();
    renderAvisoAnexos();
    renderDescription();
    renderDetails();
  }

  function renderDescription() {
    const c = state.selected;
    const desc = text(c.descricao || c.breveDescricao || '', '').trim();
    const section = $('case-description');
    if (!desc) {
      section.hidden = true;
      return;
    }
    section.hidden = false;
    $('description-body').textContent = desc;
  }

  function renderAllCaseData() {
    renderMessages();
    renderAvisoAnexos();
    renderEvidence();
    renderKnowledge();
    renderTrail();
    renderDetails();
  }

  async function loadMessages() {
    if (!state.atendimentoId) return;
    state.messages = await request(ext(`/atendimentos/${encodeURIComponent(state.atendimentoId)}/mensagens`));
    renderMessages();
    destacarPesquisarSeNuncaPesquisado();
  }

  async function loadLocalAttachments() {
    if (!state.atendimentoId) return;
    state.localAttachments = await request(ext(`/atendimentos/${encodeURIComponent(state.atendimentoId)}/anexos`));
  }

  async function loadSoftAttachments(ticketId) {
    try {
      const body = await request(ext(`/radar/chamados/${encodeURIComponent(ticketId)}/anexos-softexpert`), { signal: AbortSignal.timeout(LISTA_ANEXOS_TEMPO_MAX_MS) });
      // Resposta atrasada de outro chamado (o analista já trocou) não sobrescreve a lista atual.
      if (state.selected && String(state.selected.id) !== String(ticketId)) return;
      state.softAttachments = body.anexos || [];
      state.softAttachmentsErro = null;
    } catch (err) {
      if (state.selected && String(state.selected.id) !== String(ticketId)) return;
      state.softAttachments = [];
      state.softAttachmentsErro = mensagemDeErro(err);
      toast(`Anexos SoftExpert indisponiveis: ${state.softAttachmentsErro}`);
    }
    // A lista pode chegar depois da conversa: atualiza os clipes já na tela.
    state.softAttachmentsCarregando = false;
    renderBotaoAnexosChamado();
    renderAvisoAnexos();
    renderEvidence();
    if (state.messages.length) renderMessages();
  }

  const LISTA_ANEXOS_TEMPO_MAX_MS = 30000;
  const ARQUIVO_TEMPO_MAX_MS = 60000;
  const TIPOS_NAO_LIDOS_PELA_IA = /\.(xls|doc|zip)$/i;

  function ehAnexoDeAbertura(a) {
    return ['chamado', 'anexo', 'workflow'].includes(a.origem);
  }

  function copiaLocalDe(a) {
    return state.localAttachments.find((l) => l.origemOid && String(l.origemOid) === String(a.oid)) || null;
  }

  // Aviso fixo acima da conversa: o analista sabe o que a IA não está recebendo.
  function renderAvisoAnexos() {
    const aviso = $('anexos-aviso-ia');
    if (!aviso) return;
    const naoLidos = new Map((state.anexosFaltantes || []).map((f) => [f.nome, f.motivo]));
    if (!state.softAttachmentsCarregando) {
      for (const a of state.softAttachments) {
        if (copiaLocalDe(a)) continue;
        if (a.conteudoAcessivel === false) naoLidos.set(a.nome, 'somente_softexpert');
        else if (TIPOS_NAO_LIDOS_PELA_IA.test(a.nome || '')) naoLidos.set(a.nome, 'tipo_nao_lido');
      }
    }
    const motivos = { somente_softexpert: 'guardado só no SoftExpert', tipo_nao_lido: 'tipo que a IA não lê', falha_copia: 'falha ao obter o arquivo', agente_desatualizado: 'Agente Local precisa ser atualizado', pasta_inacessivel: 'o Agente Local não acessa a pasta configurada', arquivo_nao_encontrado: 'arquivo não encontrado na pasta configurada', arquivo_corrompido: 'arquivo corrompido na origem', arquivo_grande: 'arquivo acima do limite de 25 MB' };
    const lista = [...naoLidos].map(([nome, motivo]) => `${escapeHtml(nome)} (${escapeHtml(motivos[motivo] || motivo)})`).join('; ');
    const partes = [];
    if (state.softAttachmentsErro) {
      partes.push(`⚠️ Não foi possível verificar os anexos do SoftExpert (${escapeHtml(state.softAttachmentsErro)}). A IA usa só os já copiados. <button type="button" class="message-reenviar" data-verificar-anexos>Tentar de novo</button>`);
    }
    if (lista) partes.push(`⚠️ A IA não está recebendo ${naoLidos.size === 1 ? '1 anexo' : `${naoLidos.size} anexos`}: ${lista}.`);
    aviso.innerHTML = partes.map((p) => `<div>${p}</div>`).join('');
    aviso.hidden = !partes.length;
  }

  function renderBotaoAnexosChamado() {
    const btn = $('anexos-chamado-btn');
    if (!btn) return;
    const abertura = state.softAttachments.filter(ehAnexoDeAbertura).length;
    const outros = state.softAttachments.length - abertura;
    btn.disabled = !!state.softAttachmentsCarregando;
    btn.textContent = state.softAttachmentsCarregando ? '📎 Carregando anexos...'
      : state.softAttachmentsErro ? '📎 Anexos indisponíveis'
        : `📎 Anexos abertura ${abertura}${outros ? ` · outros ${outros}` : ''}`;
  }

  const PESQUISA_CONHECIMENTO_TEMPO_MAX_MS = 90000;

  function invalidarPesquisaConhecimento() {
    state.pesquisaConhecimento?.controller?.abort();
    state.pesquisaConhecimento = null;
    state.research = null;
  }

  async function carregarPesquisaConhecimento() {
    if (state.activePanel !== 'knowledge' || state.knowledgeTab === 'criteria'
      || !state.selected || !state.atendimentoId || state.research || state.pesquisaConhecimento) return;

    const controller = new AbortController();
    const consulta = { controller };
    state.pesquisaConhecimento = consulta;
    renderKnowledge();
    const prazo = setTimeout(() => controller.abort(), PESQUISA_CONHECIMENTO_TEMPO_MAX_MS);
    try {
      const resultado = await request(ext(`/radar/chamados/${encodeURIComponent(state.selected.id)}/pesquisa-tecnica`), { signal: controller.signal });
      if (state.pesquisaConhecimento !== consulta || controller.signal.aborted) return;
      if (Array.isArray(resultado?.relacionados) && resultado.pesquisa) state.research = resultado;
    } catch (_) {
      // O painel apresenta a falha e permite repetir a consulta sob demanda.
    } finally {
      clearTimeout(prazo);
      if (state.pesquisaConhecimento === consulta) {
        state.pesquisaConhecimento = state.research ? null : { erro: true };
        if (state.activePanel === 'knowledge') renderKnowledge();
      }
    }
  }

  async function loadDossier() {
    if (!state.atendimentoId) return;
    try {
      state.dossie = await request(ext(`/atendimentos/${encodeURIComponent(state.atendimentoId)}/dossie`));
    } catch (_) {
      state.dossie = null;
    }
  }

  async function loadInvestigations() {
    if (!state.atendimentoId) return;
    try {
      const body = await request(ext(`/atendimentos/${encodeURIComponent(state.atendimentoId)}/investigacoes?limite=20`));
      state.investigations = body.execucoes || [];
    } catch (_) {
      state.investigations = [];
    }
  }

  async function loadTrilha() {
    if (!state.atendimentoId) return;
    try {
      const body = await request(ext(`/atendimentos/${encodeURIComponent(state.atendimentoId)}/trilha?limite=20`));
      state.trilha = body.trilha || [];
      if (state.trilha.length && state.trilhaExpandida.size === 0) {
        state.trilhaExpandida.add(state.trilha[state.trilha.length - 1].execucaoId);
      }
    } catch (_) {
      state.trilha = [];
    }
    renderTrail();
  }

  function messageRole(m) {
    const autor = text(m.origemAutor, '').trim();
    if (m.papel === 'assistant') return 'Jaade';
    if (m.papel === 'customer') return autor ? `Cliente - ${autor}` : 'Cliente';
    if (m.papel === 'system') return 'Sistema';
    const base = 'Atendente';
    return autor ? `${base} - ${autor}` : base;
  }

  function messageAvatar(m) {
    if (m.papel === 'assistant') return '🤖';
    if (m.papel === 'customer') return '👤';
    if (m.papel === 'system') return '⚙️';
    return '🎧';
  }

  function messageSide(m) {
    return m.papel === 'customer' ? 'left' : 'right';
  }

  function messageText(m) {
    return m.conteudo || m.texto || m.resposta || '';
  }

  function messageTimestamp(m) {
    return m.criadoEm || m.createdAt || m.dataCriacao || '';
  }

  function messageAttachments(m) {
    return state.localAttachments.filter((a) => {
      // Cópia de anexo do SoftExpert fica só na mensagem de origem (sem depender do
      // Agente Local), mesmo que tenha sido usada numa análise posterior.
      if (a.origemOid) return pertenceAMensagem(m, a.origemReferenciaOid);
      return [a.mensagemId, a.mensagemOrigemId].some(id => id != null && String(id) === String(m.id));
    });
  }

  // Anexos do SoftExpert ligados à mensagem importada (abertura ou
  // posicionamento) pelo OID de referência. Cópia local já listada na mesma
  // mensagem não repete.
  function anexosSoftExpertDaMensagem(m, locais = []) {
    if (!m?.origemReferenciaOid || !m?.origemReferencia) return [];
    // O SoftExpert pode listar o mesmo arquivo em mais de uma origem: dentro da
    // mensagem aparece uma vez. Nome igual com tamanho diferente é outro arquivo.
    const vistos = new Set(locais.map(chaveDoArquivo));
    return state.softAttachments.filter((a) => {
      if (!pertenceAMensagem(m, a.referenciaOid)) return false;
      if (locais.some((l) => l.origemOid && String(l.origemOid) === String(a.oid))) return false;
      if (vistos.has(chaveDoArquivo(a))) return false;
      vistos.add(chaveDoArquivo(a));
      return true;
    });
  }

  function chaveDoArquivo(a) {
    return `${a.nome || a.nomeOriginal || ''}|${Number(a.tamanho) || 0}`;
  }

  // Todo anexo do chamado tem lugar: na mensagem da sua referência ou, sem
  // mensagem correspondente, na abertura.
  function pertenceAMensagem(m, referenciaOid) {
    if (!m?.origemReferenciaOid) return false;
    if (referenciaOid && String(referenciaOid) === String(m.origemReferenciaOid)) return true;
    if (!String(m.origemReferencia || '').startsWith('chamado:')) return false;
    return !referenciaOid || !state.messages.some((x) => x.origemReferenciaOid && String(x.origemReferenciaOid) === String(referenciaOid));
  }

  // Analista rolando para cima para ler mensagens antigas nao deve ser
  // "puxado" de volta para o fim a cada re-render (achado real, 2026-10) --
  // so forca o scroll para o fim quando o usuario ja estava perto dele
  // (ou o container ainda esta vazio, 1a renderizacao do atendimento).
  function _estaPertoDoFim(container, limiar = 80) {
    if (!container) return true;
    return container.scrollHeight - container.scrollTop - container.clientHeight < limiar;
  }

  // Indicador de progresso dentro do corpo do chat (nao no botao, que tem
  // largura fixa e so comporta um icone) — pedido do usuario: deixar claro
  // que a IA esta processando com base em todo o historico, nao travada.
  function appendChatStatusRow(texto, pertoDoFim = true) {
    const existing = $('chat-status-row');
    if (existing) existing.remove();
    const container = $('messages');
    if (!container) return;
    const row = document.createElement('article');
    // Resposta em streaming (2026-11-04): enquanto a IA escreve, o status vira
    // a própria bolha da resposta, no lugar onde a mensagem gravada vai entrar.
    const rascunho = state.chatStatusAtendimentoId === state.atendimentoId ? (state.chatStatusRascunho || '') : '';
    if (rascunho) {
      const ia = { papel: 'assistant' };
      row.className = `message message-${messageSide(ia)} assistant chat-status-row chat-rascunho-row`;
      row.id = 'chat-status-row';
      row.innerHTML = `
        <div class="message-avatar">${escapeHtml(messageAvatar(ia))}</div>
        <div class="message-card">
          <div class="message-head"><strong>${escapeHtml(messageRole(ia))}</strong><span class="chat-rascunho-tag" role="status"><span class="chat-status-dot"></span><span class="chat-status-dot"></span><span class="chat-status-dot"></span> escrevendo</span></div>
          <div class="message-text">${escapeHtml(rascunho)}</div>
        </div>
      `;
      container.appendChild(row);
      if (pertoDoFim) container.scrollTop = container.scrollHeight;
      return;
    }
    row.className = 'message message-left chat-status-row';
    row.id = 'chat-status-row';
    row.innerHTML = `
      <div class="message-avatar">🤖</div>
      <div class="message-card chat-status-card">
        <span class="chat-status-dot"></span>
        <span class="chat-status-dot"></span>
        <span class="chat-status-dot"></span>
        <span class="chat-status-text">${escapeHtml(texto || 'Processando...')}</span>
      </div>
    `;
    // Etapas do turno (andamento da pesquisa/análise), quando o backend já informou.
    const etapas = state.chatStatusAtendimentoId === state.atendimentoId ? (state.chatStatusEtapas || []) : [];
    if (etapas.length) {
      row.querySelector('.message-card').insertAdjacentHTML('beforeend', `<div class="chat-status-etapas">${etapas.map((e) => `<div class="chat-status-etapa${e.concluida ? ' ok' : ''}">${e.concluida ? '✓' : '⏳'} ${escapeHtml(e.texto)}</div>`).join('')}</div>`);
    }
    container.appendChild(row);
    if (pertoDoFim) container.scrollTop = container.scrollHeight;
  }

  // BUG REAL corrigido (2026-10): state.chatStatusText era uma variavel
  // GLOBAL unica, sem nenhuma associacao a qual atendimento o "Aguardando
  // pre-analise..." pertencia -- abrir o chamado A (que dispara o status),
  // depois trocar para o chamado B, fazia renderMessages() de B reexibir o
  // mesmo texto "escapando" do chamado A, mesmo B nao estando em
  // processamento nenhum (reportado pelo usuario: aparecia em TODOS os
  // chamados, nao so no que estava sendo pesquisado). Corrigido associando
  // o texto ao atendimentoId que o gerou -- so e exibido quando esse
  // atendimento ainda e o visivel na tela.
  function showChatStatus(texto, atendimentoId = state.atendimentoId, etapas = null, rascunho = '') {
    state.chatStatusText = texto || 'Processando...';
    state.chatStatusAtendimentoId = atendimentoId;
    state.chatStatusEtapas = etapas;
    state.chatStatusRascunho = rascunho || '';
    // Atualização de etapas só rola o chat se o analista já estava no fim dele.
    if (atendimentoId === state.atendimentoId) appendChatStatusRow(state.chatStatusText, etapas ? _estaPertoDoFim($('messages')) : true);
  }

  // Consulta o andamento do turno a cada 1,5 s e mostra as etapas na mensagem
  // de status. Sem progresso (backend antigo/reiniciado), fica o texto genérico.
  // Mesma frase de ETAPA_RESPOSTA_PRONTA (investigacao-service.js).
  const ETAPA_RESPOSTA_PRONTA = 'Resposta pronta';

  function acompanharProgresso(atendimentoId, texto) {
    let ativo = true;
    let ultimo = '';
    let respostaCarregada = false;
    const timer = setInterval(async () => {
      try {
        const p = await request(ext(`/atendimentos/${encodeURIComponent(atendimentoId)}/progresso`));
        const etapas = Array.isArray(p?.etapas) ? p.etapas : [];
        // Texto da resposta enquanto a IA escreve (streaming); some quando gravada.
        const rascunho = typeof p?.rascunho === 'string' ? p.rascunho : '';
        const assinatura = JSON.stringify([etapas, rascunho]);
        if (ativo && etapas.length && assinatura !== ultimo && state.chatStatusAtendimentoId === atendimentoId) {
          ultimo = assinatura;
          showChatStatus(texto, atendimentoId, etapas, rascunho);
        }
        // Resposta já gravada: mostra agora, sem esperar o fim do turno.
        if (ativo && !respostaCarregada && atendimentoId === state.atendimentoId
          && etapas.some((e) => String(e?.texto ?? e).startsWith(ETAPA_RESPOSTA_PRONTA))) {
          respostaCarregada = true;
          loadMessages().catch(() => {});
        }
      } catch (_) { /* sem progresso: mantém o texto genérico */ }
    }, 1500);
    return () => { ativo = false; clearInterval(timer); };
  }

  function hideChatStatus(atendimentoId = state.atendimentoId) {
    if (atendimentoId !== state.chatStatusAtendimentoId) return; // nao esconde status de OUTRO atendimento
    state.chatStatusText = null;
    state.chatStatusAtendimentoId = null;
    state.chatStatusEtapas = null;
    state.chatStatusRascunho = '';
    const row = $('chat-status-row');
    if (row) row.remove();
  }

  function renderMessages() {
    const container = $('messages');
    const pertoDoFim = _estaPertoDoFim(container);
    // So exibe o indicador "Aguardando pre-analise.../Pesquisando..." se ele
    // pertencer ao atendimento ATUALMENTE visivel -- ver comentario de
    // showChatStatus/hideChatStatus (bug real: status "vazando" para
    // qualquer chamado aberto depois, nao so o que estava em processamento).
    const statusPertenceAoAtual = state.chatStatusText && state.chatStatusAtendimentoId === state.atendimentoId;
    const pendentes = pendentesVisiveis();
    if (!state.messages.length && !pendentes.length) {
      container.innerHTML = statusPertenceAoAtual ? '' : '<div class="empty-block">Sem mensagens neste atendimento.</div>';
      if (statusPertenceAoAtual) appendChatStatusRow(state.chatStatusText, pertoDoFim);
      return;
    }
    const sorted = [...state.messages, ...pendentes].sort((a, b) => new Date(messageTimestamp(a)) - new Date(messageTimestamp(b)));
    container.innerHTML = sorted.map((m) => {
      const assistant = m.papel === 'assistant';
      const side = messageSide(m);
      const attachments = messageAttachments(m);
      const anexosSoft = anexosSoftExpertDaMensagem(m, attachments);
      const attachmentsHtml = attachments.length || anexosSoft.length
        ? `<div class="wa-anexos">${attachments.map((a) => cartaoDoAnexo(a, 'local')).join('')}${anexosSoft.map((a) => cartaoDoAnexo(a, 'soft')).join('')}</div>`
        : '';
      // Avisos de fonte corrigido vêm do servidor (persistidos na mensagem),
      // independentes da redação humanizada.
      const avisosFonte = assistant && Array.isArray(m.avisosFonteCorrigido) ? m.avisosFonteCorrigido : [];
      const avisosFonteHtml = avisosFonte.length
        ? `<div class="message-source-warnings" role="note">${avisosFonte.map((a) => `<p>⚠️ ${escapeHtml(a)}</p>`).join('')}</div>` : '';
      const base = assistant ? m.diagnostico?.baseConhecimento : null;
      const incluidos = Array.isArray(base?.incluidosNoContexto) ? base.incluidosNoContexto : null;
      const baseHtml = incluidos ? `<div class="message-source-warnings" role="note"><strong>Base de Conhecimento</strong><p>Candidatos incluídos no contexto da IA: ${incluidos.length ? incluidos.map(x => `#${escapeHtml(x.numero || '')}`).join(', ') : 'nenhum'}. ${base.omitidosNoContexto?.length ? `${base.omitidosNoContexto.length} omitido(s) por limite de contexto.` : ''} A inclusão não comprova uso na resposta nem funcionamento.</p><button type="button" class="link-button" data-abrir-base>Ver candidatos da busca atual</button></div>` : '';
      const avaliacaoHtml = assistant ? renderizarAvaliacaoHumana(m) : '';
      // Avaliação à esquerda e Detalhes Técnicos à direita, na mesma faixa.
      const detalhesHtml = window.IaDetalhesTecnicos.botao(m, 'detalhes-tecnicos-link');
      const acoesHtml = avaliacaoHtml || detalhesHtml ? `<div class="message-acoes">${avaliacaoHtml}${detalhesHtml}</div>` : '';
      // Setinha de opções sempre visível (padrão do chat do IA Command).
      const menuAberto = m.id && state.menuMensagemId === String(m.id);
      const menuHtml = m.id
        ? `<button type="button" class="message-menu-trigger${menuAberto ? ' open' : ''}" data-menu-msg="${escapeHtml(m.id)}" title="Opções da mensagem" aria-label="Opções da mensagem" aria-haspopup="menu"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>`
        : '';
      const estadoEnvio = m._falhou
        ? `<div class="message-envio falhou" role="alert">Não foi enviada${m._erro ? ` (${escapeHtml(m._erro)})` : ''}. <button type="button" class="message-reenviar" data-reenviar="${escapeHtml(m._chave)}">Tentar de novo</button></div>`
        : m._pendente ? '<div class="message-envio" role="status"><span class="envio-dots" aria-hidden="true"><i></i><i></i><i></i></span>Enviada · a IA está analisando</div>' : '';
      const classeEnvio = m._falhou ? ' message-falhou' : m._pendente ? ' message-pendente' : '';
      return `
        <article class="message message-${side} ${assistant ? 'assistant' : ''}${classeEnvio}">
          <div class="message-avatar">${escapeHtml(messageAvatar(m))}</div>
          <div class="message-card${menuHtml ? ' com-menu' : ''}">
            ${menuHtml}
            <div class="message-head"><strong>${escapeHtml(messageRole(m))}</strong><span>${escapeHtml(formatDateTime(messageTimestamp(m)))}</span></div>
            ${attachmentsHtml}
            ${baseHtml}
            <div class="message-text">${assistant ? '<strong>Análise da IA</strong><br>' : ''}${textoComLinksCurtos(messageText(m))}</div>
            ${avisosFonteHtml}
            ${acoesHtml}
            ${estadoEnvio}
          </div>
        </article>
      `;
    }).join('');
    container.querySelectorAll('[data-reenviar]').forEach((b) => b.addEventListener('click', () => reenviarPendente(b.dataset.reenviar)));
    container.querySelectorAll('[data-abrir-base]').forEach((b) => b.addEventListener('click', () => { setPanel('knowledge'); setMobileTarget('more'); }));
    observarMiniaturas(container);
    if (statusPertenceAoAtual) appendChatStatusRow(state.chatStatusText, pertoDoFim);
    if (pertoDoFim) container.scrollTop = container.scrollHeight;
    // Re-render (polling) com o menu aberto: mensagem sumiu => fecha o menu.
    if (state.menuMensagemId && !container.querySelector(`[data-menu-msg="${CSS.escape(state.menuMensagemId)}"]`)) fecharMenuMensagem();
  }

  // Excluir (2026-11-02): só mensagem digitada no chat ou resposta da IA, já
  // gravada; mensagem do SoftExpert nunca; chamado encerrado é só consulta. O
  // servidor confere as mesmas regras.
  function podeExcluirMensagem(m) {
    return !!m && !!m.id && !m._pendente && !m._falhou && !state.somenteLeitura
      && !m.origemSistema && (m.papel === 'user' || m.papel === 'assistant');
  }

  async function excluirMensagem(mensagem) {
    if (!podeExcluirMensagem(mensagem)) return;
    const quem = mensagem.papel === 'assistant' ? 'esta resposta da IA' : 'esta mensagem';
    if (!window.confirm(`Excluir ${quem}?\n\nEla sai do chat e deixa de ser considerada pela IA nas próximas análises. O registro fica guardado para auditoria.`)) return;
    try {
      await request(ext(`/atendimentos/${encodeURIComponent(state.atendimentoId)}/mensagens/${encodeURIComponent(mensagem.id)}`), { method: 'DELETE' });
      state.messages = state.messages.filter((m) => String(m.id) !== String(mensagem.id));
      renderMessages();
      toast('Mensagem excluída.');
    } catch (err) {
      toast(err.message || 'Não foi possível excluir a mensagem.');
    }
  }

  // Menu de opções da mensagem (setinha estilo WhatsApp). Um único menu
  // flutuante, criado sob demanda: "Copiar mensagem" e, quando permitido,
  // "Excluir mensagem".
  function menuMensagemEl() {
    let menu = $('message-context-menu');
    if (menu) return menu;
    menu = document.createElement('div');
    menu.id = 'message-context-menu';
    menu.className = 'message-context-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-hidden', 'true');
    menu.innerHTML = `
      <button type="button" class="message-context-item" role="menuitem" data-menu-action="copiar">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg>
        <span>Copiar mensagem</span>
      </button>
      <button type="button" class="message-context-item message-context-item-perigo" role="menuitem" data-menu-action="excluir" hidden>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/></svg>
        <span>Excluir mensagem</span>
      </button>`;
    menu.addEventListener('click', async (event) => {
      const item = event.target.closest('[data-menu-action]');
      if (!item) return;
      const mensagem = state.messages.find((m) => String(m.id) === state.menuMensagemId);
      fecharMenuMensagem();
      if (item.dataset.menuAction === 'copiar' && mensagem) {
        toast(await copiarTextoMensagem(messageText(mensagem)) ? 'Mensagem copiada.' : 'Não foi possível copiar a mensagem.');
      }
      if (item.dataset.menuAction === 'excluir' && mensagem) await excluirMensagem(mensagem);
    });
    document.body.appendChild(menu);
    return menu;
  }

  function abrirMenuMensagem(trigger) {
    const id = trigger?.dataset.menuMsg;
    if (!id) return;
    if (state.menuMensagemId === id) { fecharMenuMensagem(); return; }
    fecharMenuMensagem();
    const menu = menuMensagemEl();
    const itemExcluir = menu.querySelector('[data-menu-action="excluir"]');
    if (itemExcluir) itemExcluir.hidden = !podeExcluirMensagem(state.messages.find((m) => String(m.id) === id));
    state.menuMensagemId = id;
    trigger.classList.add('open');
    menu.classList.add('open');
    menu.setAttribute('aria-hidden', 'false');
    const rect = trigger.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const margem = 8;
    menu.style.left = `${Math.min(window.innerWidth - menuRect.width - margem, Math.max(margem, rect.right - menuRect.width))}px`;
    menu.style.top = `${Math.min(window.innerHeight - menuRect.height - margem, Math.max(margem, rect.bottom + 4))}px`;
    menu.querySelector('.message-context-item')?.focus();
  }

  function fecharMenuMensagem() {
    if (!state.menuMensagemId) return;
    state.menuMensagemId = null;
    const menu = $('message-context-menu');
    if (menu) { menu.classList.remove('open'); menu.setAttribute('aria-hidden', 'true'); }
    document.querySelectorAll('.message-menu-trigger.open').forEach((b) => b.classList.remove('open'));
  }

  // Em HTTP (sem contexto seguro) navigator.clipboard não existe: cai para
  // textarea + execCommand, mesmo recurso dos Detalhes Técnicos.
  async function copiarTextoMensagem(texto) {
    try {
      if (window.isSecureContext && navigator.clipboard?.writeText) { await navigator.clipboard.writeText(texto); return true; }
    } catch (_) { /* tenta o fallback */ }
    const area = document.createElement('textarea');
    area.value = texto;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
    area.remove();
    return ok;
  }

  // Avaliacao humana de utilidade tecnica real (consultor), independente do
  // Quality Gate -- nunca altera o motor. Mostra resumo compacto se o
  // consultor logado ja avaliou; senao, link discreto para abrir o modal.
  // Porta a mesma logica/UX de atendimento.html (renderizarAvaliacaoHumana),
  // adaptada ao estilo "full re-render a partir do estado" do J2A.
  function renderizarAvaliacaoHumana(m) {
    // Nunca oferece "Avaliar investigação" numa resposta que o proprio
    // Quality Gate ja marcou como bloqueada para revisao (pedido explicito
    // do usuario, 2026-10) -- o backend tambem rejeita a gravacao
    // (avaliacao-investigacao-service.js), isto aqui e so para nao mostrar
    // um botao que levaria a um erro.
    if (m.respostaOperacional?.qualityGateBloqueado) return '';
    const avaliacaoHumana = m.respostaOperacional?.avaliacaoHumana;
    const minha = avaliacaoHumana?.minhaAvaliacaoAtual || null;
    // Resposta que nao veio de uma pesquisa da IA (atalho curto, erro de
    // provider): nao oferece avaliar; mantem o resumo se ja avaliada antes.
    if (m.respostaOperacional?.avaliavel === false && !minha) return '';
    const outras = (avaliacaoHumana?.todasAsAvaliacoesAtuais || []).filter(
      (a) => !minha || String(a.usuarioId) !== String(minha.usuarioId),
    );
    const resumoMinha = minha
      ? `<span class="avaliacao-resumo">Sua avaliação: ${minha.notaTotal}/25 · ${escapeHtml(faixaDeNotaTotal(minha.notaTotal))}</span>
         <button type="button" class="avaliacao-link" data-avaliacao-abrir="${escapeHtml(m.id)}">editar</button>`
      : `<button type="button" class="avaliacao-link" data-avaliacao-abrir="${escapeHtml(m.id)}">Avaliar Pesquisa da IA</button>`;
    const outrasHtml = outras.length
      ? `<span class="avaliacao-outras">· ${outras.length} outra(s) avaliação(ões) de ${escapeHtml(outras.map((a) => a.nomeAvaliador || 'consultor').join(', '))}</span>`
      : '';
    return `<div class="message-avaliacao" id="avaliacao-card-${escapeHtml(m.id)}">${resumoMinha}${outrasHtml}</div>`;
  }

  function _renderizarCamposAvaliacao(valores) {
    return `
      ${CRITERIOS_AVALIACAO.map(([campo, rotulo]) => `
        <div class="avaliacao-criterio">
          <label for="avaliacao-${campo}">${escapeHtml(rotulo)}</label>
          <select id="avaliacao-${campo}" required>
            <option value="" disabled ${Number.isInteger(valores?.notas?.[campo]) ? '' : 'selected'}>—</option>
            ${[0, 1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${valores?.notas?.[campo] === n ? 'selected' : ''}>${n}</option>`).join('')}
          </select>
        </div>
      `).join('')}
      <div class="avaliacao-observacoes">
        <textarea id="avaliacao-observacoes" placeholder="Observações (opcional)" maxlength="2000">${escapeHtml(valores?.observacoes || '')}</textarea>
      </div>
    `;
  }

  function abrirModalAvaliacao(mensagemId) {
    state.avaliacaoMensagemId = mensagemId;
    const m = state.messages.find((msg) => String(msg.id) === String(mensagemId));
    const minha = m?.respostaOperacional?.avaliacaoHumana?.minhaAvaliacaoAtual || null;
    $('avaliacao-modal-sugestao-aviso').innerHTML = '';
    $('avaliacao-modal-campos').innerHTML = _renderizarCamposAvaliacao(minha);
    $('avaliacao-erro-critico').checked = !!minha?.erroTecnicoCritico;
    $('avaliacao-modal-backdrop').classList.add('ativo');
    // Sugestao por IA so e buscada quando ainda nao ha avaliacao salva --
    // nunca sobrescreve uma nota que o consultor ja registrou antes.
    if (!minha) _buscarSugestaoAvaliacao(mensagemId);
  }

  function fecharModalAvaliacao() {
    $('avaliacao-modal-backdrop').classList.remove('ativo');
  }

  async function _buscarSugestaoAvaliacao(mensagemId) {
    const aviso = $('avaliacao-modal-sugestao-aviso');
    if (aviso) aviso.innerHTML = '<div class="avaliacao-sugestao-status">Gerando sugestão da IA…</div>';
    try {
      const resp = await request(ext(`/atendimentos/${encodeURIComponent(state.atendimentoId)}/mensagens/${encodeURIComponent(mensagemId)}/avaliacao/sugestao`));
      // O modal pode ter sido fechado/trocado de mensagem enquanto a chamada
      // estava em voo -- nunca aplica a sugestao em um modal que ja nao e o
      // desta mensagem.
      if (state.avaliacaoMensagemId !== mensagemId) return;
      const avisoAtual = $('avaliacao-modal-sugestao-aviso');
      // As notas da sugestao nao sao aplicadas: ficam vazias para nao induzir
      // o avaliador. So a observacao e sugerida, sem apagar o que ja foi
      // preenchido enquanto a chamada estava em voo.
      const observacoes = $('avaliacao-observacoes');
      const aplicar = !!resp?.sucesso && !!resp.sugestao?.observacoes && !!observacoes && !observacoes.value.trim();
      if (aplicar) observacoes.value = resp.sugestao.observacoes;
      if (avisoAtual) avisoAtual.innerHTML = aplicar ? '<div class="avaliacao-sugestao-rotulo">Observação sugerida pela IA — revise antes de salvar</div>' : '';
    } catch (_) {
      if (state.avaliacaoMensagemId !== mensagemId) return;
      const avisoAtual = $('avaliacao-modal-sugestao-aviso');
      if (avisoAtual) avisoAtual.innerHTML = '';
    }
  }

  async function salvarAvaliacaoInvestigacao() {
    const mensagemId = state.avaliacaoMensagemId;
    if (!mensagemId) return;
    const notas = {};
    for (const [campo] of CRITERIOS_AVALIACAO) {
      const select = $(`avaliacao-${campo}`);
      // Sem esta trava, Number('') gravaria nota 0 sem o avaliador ter escolhido.
      if (!select.reportValidity()) return;
      notas[campo] = Number(select.value);
    }
    const observacoes = $('avaliacao-observacoes').value.trim() || null;
    const erroTecnicoCritico = $('avaliacao-erro-critico').checked;
    try {
      const resp = await request(ext(`/atendimentos/${encodeURIComponent(state.atendimentoId)}/mensagens/${encodeURIComponent(mensagemId)}/avaliacao`), {
        method: 'POST',
        body: JSON.stringify({ notas, observacoes, erroTecnicoCritico }),
      });
      const m = state.messages.find((msg) => String(msg.id) === String(mensagemId));
      if (m) {
        m.respostaOperacional = m.respostaOperacional || {};
        m.respostaOperacional.avaliacaoHumana = m.respostaOperacional.avaliacaoHumana || { minhaAvaliacaoAtual: null, todasAsAvaliacoesAtuais: [] };
        m.respostaOperacional.avaliacaoHumana.minhaAvaliacaoAtual = resp.avaliacaoAtual;
        const outras = (m.respostaOperacional.avaliacaoHumana.todasAsAvaliacoesAtuais || [])
          .filter((a) => String(a.usuarioId) !== String(resp.avaliacaoAtual.usuarioId));
        m.respostaOperacional.avaliacaoHumana.todasAsAvaliacoesAtuais = [...outras, resp.avaliacaoAtual];
      }
      fecharModalAvaliacao();
      renderMessages();
    } catch (err) {
      toast(`Não foi possível registrar a avaliação: ${err.message}`);
    }
  }

  // Campo de mensagem cresce com o texto (como no WhatsApp) ate o max-height
  // do CSS; acima disso passa a rolar por dentro.
  function ajustarAlturaMensagem() {
    const t = $('message-input');
    if (!t) return;
    const max = parseFloat(getComputedStyle(t).maxHeight) || 200;
    t.style.height = 'auto';
    t.style.height = `${Math.min(t.scrollHeight, max)}px`;
    t.style.overflowY = t.scrollHeight > max ? 'auto' : 'hidden';
  }

  // Pergunta enviada aparece NA HORA (2026-10-26, achado real: a pergunta só
  // surgia quando a IA terminava, 30-90 s depois, e parecia ter sumido — o
  // analista reenviava). Fica como "pendente" até o servidor confirmar; em
  // falha, fica marcada com "Tentar de novo". Pendências são por atendimento:
  // trocar de chamado no meio do envio não mistura conversas.
  function pendentesDoAtendimento(atendimentoId) {
    if (!state.pendentesPorAtendimento) state.pendentesPorAtendimento = new Map();
    if (!state.pendentesPorAtendimento.has(atendimentoId)) state.pendentesPorAtendimento.set(atendimentoId, []);
    return state.pendentesPorAtendimento.get(atendimentoId);
  }

  function removerPendente(atendimentoId, chave) {
    const lista = pendentesDoAtendimento(atendimentoId);
    const i = lista.findIndex((p) => p._chave === chave);
    if (i >= 0) lista.splice(i, 1);
  }

  // Pendente some quando a mesma pergunta já veio do servidor (ex.: Refresh
  // durante o processamento traz a mensagem já gravada) — nunca aparece duas vezes.
  function pendentesVisiveis() {
    const lista = state.atendimentoId ? pendentesDoAtendimento(state.atendimentoId) : [];
    return lista.filter((p) => p._falhou || !state.messages.some((m) => m.papel === 'user'
      && messageText(m).trim() === p.conteudo.trim()
      && new Date(messageTimestamp(m)).getTime() >= new Date(p.criadoEm).getTime() - 120000));
  }

  async function sendMessage(event) {
    event.preventDefault();
    if (state.somenteLeitura) return;
    if (!state.atendimentoId || state.processing.has(state.atendimentoId)) return;
    const textarea = $('message-input');
    const texto = textarea.value.trim();
    if (!texto && !state.pendingFiles.length) return;
    const atendimentoId = state.atendimentoId;
    const textoEnviado = texto || 'Analise os anexos enviados.';
    const pendente = {
      _chave: `pend-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      _pendente: true, papel: 'user', conteudo: textoEnviado,
      origemAutor: state.whoami?.consultorNome || '', criadoEm: new Date().toISOString(),
    };
    pendentesDoAtendimento(atendimentoId).push(pendente);
    textarea.value = '';
    ajustarAlturaMensagem();
    state.processing.add(atendimentoId);
    syncBotoesAcao();
    renderQueue();
    renderMessages();
    rolarConversaParaFim();
    showChatStatus('Pesquisando e analisando o chamado com a IA...', atendimentoId);
    const pararProgresso = acompanharProgresso(atendimentoId, 'Pesquisando e analisando o chamado com a IA...');
    let concluiu = false;
    let enviouPergunta = false;
    let respostasAntes = null;
    const concluirEnvio = async () => {
      removerPendente(atendimentoId, pendente._chave);
      if (atendimentoId === state.atendimentoId) {
        state.pendingFiles = [];
        renderPendingFiles();
        state.trilhaExpandida = new Set();
        await Promise.allSettled([loadMessages(), loadLocalAttachments(), loadDossier(), loadInvestigations(), loadTrilha()]);
        renderAllCaseData();
      }
      concluiu = true;
    };
    try {
      const anexoIds = await uploadPendingFiles(atendimentoId);
      respostasAntes = await contarRespostasIA(atendimentoId);
      enviouPergunta = true;
      await request(ext(`/atendimentos/${encodeURIComponent(atendimentoId)}/investigar`), {
        method: 'POST',
        body: JSON.stringify({ texto: textoEnviado, anexoIds, anexosComoContexto: anexoIds.length > 0, origemAcao: 'texto_livre' }),
      });
      await concluirEnvio();
    } catch (err) {
      if (enviouPergunta && quedaDeConexao(err) && await aguardarRespostaAposQueda(atendimentoId, respostasAntes)) {
        await concluirEnvio();
        return;
      }
      pendente._pendente = false;
      pendente._falhou = true;
      pendente._erro = err.message;
      if (atendimentoId === state.atendimentoId) renderMessages();
      toast(`Nao foi possivel enviar: ${err.message}`);
    } finally {
      pararProgresso();
      state.processing.delete(atendimentoId);
      if (concluiu) marcarConcluidoSeNaoVisivel(atendimentoId);
      syncBotoesAcao();
      renderQueue();
      hideChatStatus(atendimentoId);
    }
  }

  function rolarConversaParaFim() {
    const c = $('messages');
    if (c) c.scrollTop = c.scrollHeight;
  }

  // "Tentar de novo" numa pergunta que falhou: devolve o texto para a caixa.
  function reenviarPendente(chave) {
    if (!state.atendimentoId) return;
    const p = pendentesDoAtendimento(state.atendimentoId).find((x) => x._chave === chave);
    if (!p) return;
    removerPendente(state.atendimentoId, chave);
    const textarea = $('message-input');
    textarea.value = p.conteudo;
    ajustarAlturaMensagem();
    renderMessages();
    textarea.focus();
  }

  async function uploadPendingFiles(atendimentoId) {
    const ids = [];
    for (const file of state.pendingFiles) {
      const form = new FormData();
      form.append('arquivo', file);
      const res = await fetch(ext(`/atendimentos/${encodeURIComponent(atendimentoId)}/anexos`), {
        method: 'POST',
        headers: apiHeaders(false),
        body: form,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Erro ${res.status} no upload`);
      ids.push(body.id);
    }
    return ids;
  }

  async function researchSolutions() {
    if (state.somenteLeitura) return;
    if (!state.atendimentoId || !state.selected || state.processing.has(state.atendimentoId)) return;
    const atendimentoId = state.atendimentoId;
    state.processing.add(atendimentoId);
    renderQueue();
    showChatStatus('Pesquisando no histórico completo do chamado...', atendimentoId);
    const pararProgresso = acompanharProgresso(atendimentoId, 'Pesquisando no histórico completo do chamado...');
    let concluiu = false;
    let enviouPergunta = false;
    let respostasAntes = null;
    const concluirPesquisa = async () => {
      if (atendimentoId === state.atendimentoId) {
        state.trilhaExpandida = new Set();
        invalidarPesquisaConhecimento();
        carregarPesquisaConhecimento();
        await Promise.allSettled([loadMessages(), loadDossier(), loadInvestigations(), loadTrilha()]);
        renderAllCaseData();
      }
      concluiu = true;
    };
    try {
      const copia = await request(ext(`/radar/chamados/${encodeURIComponent(state.selected.id)}/anexos-softexpert/sincronizar`), {
        method: 'POST',
        body: JSON.stringify({ atendimentoId }),
      }).catch((err) => ({ verificado: false, erro: err.message, faltantes: [] }));
      state.anexosFaltantes = copia.faltantes || [];
      state.softAttachmentsErro = copia.verificado === false ? (copia.erro || 'Agente Local indisponível') : state.softAttachmentsErro;
      await loadLocalAttachments();
      renderAvisoAnexos();
      const anexoIds = state.localAttachments.map((a) => a.id).filter(Boolean);
      respostasAntes = await contarRespostasIA(atendimentoId);
      enviouPergunta = true;
      await request(ext(`/atendimentos/${encodeURIComponent(atendimentoId)}/investigar`), {
        method: 'POST',
        body: JSON.stringify({
          texto: 'Revise todo o historico, anexos e fontes disponiveis e pesquise uma solucao para este chamado.',
          anexoIds,
          anexosComoContexto: true,
          forcarPesquisa: true,
          origemAcao: 'botao_pesquisar',
        }),
      });
      await concluirPesquisa();
    } catch (err) {
      if (enviouPergunta && quedaDeConexao(err) && await aguardarRespostaAposQueda(atendimentoId, respostasAntes)) {
        await concluirPesquisa();
        return;
      }
      toast(`Nao foi possivel pesquisar solucoes: ${err.message}`);
    } finally {
      pararProgresso();
      state.processing.delete(atendimentoId);
      if (concluiu) marcarConcluidoSeNaoVisivel(atendimentoId);
      renderQueue();
      hideChatStatus(atendimentoId);
    }
  }

  // atendimentoId é capturado pelo CHAMADOR no momento em que a espera
  // começa (nunca lido de novo de state.atendimentoId aqui dentro) -- sem
  // isso, o polling de um chamado A continuava rodando em background depois
  // do analista trocar para o chamado B (fire-and-forget em selectTicket,
  // sem await): cada iteração via mostrar/esconder o indicador "Aguardando
  // pre-analise..." na tela de B, mesmo esse chamado ja tendo resposta
  // pronta ha tempo -- o mesmo achado real ja corrigido em radar.html
  // principal, replicado aqui porque este e um frontend separado.
  //
  // Deliberadamente NAO para o loop so porque o analista trocou de chamado
  // (diferente da 1a versao deste fix): o polling continua em background
  // ate a resposta chegar ou o tempo esgotar, para alimentar o badge "em
  // andamento" da fila (renderQueue/state.processing) mesmo em chamados que
  // nao estao na tela agora -- so a parte que MEXE NA TELA (showChatStatus/
  // hideChatStatus/loadMessages) e que respeita "ainda e o atendimento
  // visivel?".
  async function pollMessages(atendimentoId, times, interval, statusTexto) {
    // Nunca inicia um 2o polling para o mesmo atendimentoId (ver comentario
    // de state.pollingsAtivos) -- reabrir o mesmo chamado repetidas vezes
    // antes da pre-analise anterior terminar nao deve empilhar pollings.
    if (state.pollingsAtivos.has(atendimentoId)) return;
    state.pollingsAtivos.add(atendimentoId);
    const aindaVisivel = () => atendimentoId === state.atendimentoId;
    if (statusTexto) showChatStatus(statusTexto, atendimentoId); // showChatStatus ja so exibe na tela se aindaVisivel() -- nao precisa checar aqui tambem
    state.processing.add(atendimentoId);
    renderQueue();
    let chegouResposta = false;
    try {
      for (let i = 0; i < times; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, interval));
        const temMensagemNova = await _verificarMensagemNova(atendimentoId, aindaVisivel());
        if (temMensagemNova) { chegouResposta = true; break; }
      }
    } finally {
      state.pollingsAtivos.delete(atendimentoId);
      state.processing.delete(atendimentoId);
      if (chegouResposta) marcarConcluidoSeNaoVisivel(atendimentoId);
      renderQueue();
      if (statusTexto) hideChatStatus(atendimentoId);
    }
  }

  // Verifica se chegou mensagem nova para `atendimentoId`. Se ainda for o
  // atendimento visivel na tela, reusa loadMessages() (que ja atualiza
  // state.messages/renderMessages); senao, consulta a mesma rota
  // diretamente SEM mexer no estado da tela atual, so para saber se deve
  // encerrar o polling de fundo.
  const _ultimaContagemConhecida = new Map();
  async function _verificarMensagemNova(atendimentoId, aindaVisivel) {
    if (aindaVisivel) {
      const before = state.messages.length;
      await loadMessages().catch(() => null);
      return state.messages.length > before;
    }
    try {
      const mensagens = await request(ext(`/atendimentos/${encodeURIComponent(atendimentoId)}/mensagens`));
      const antes = _ultimaContagemConhecida.get(atendimentoId) ?? mensagens.length;
      _ultimaContagemConhecida.set(atendimentoId, mensagens.length);
      return mensagens.length > antes;
    } catch (_) {
      return false;
    }
  }

  function urlDoAnexo(a, source) {
    return source === 'soft'
      ? ext(`/radar/chamados/${encodeURIComponent(state.selected.id)}/anexos-softexpert/${encodeURIComponent(a.oid)}`)
      : ext(`/anexos/${encodeURIComponent(a.id)}/download`);
  }

  const EXTENSOES_IMAGEM = /\.(png|jpe?g|gif|webp|bmp)$/i;
  // Imagem maior que isto só baixa quando o analista clica, como no WhatsApp.
  const MINIATURA_MAX_BYTES = 2 * 1024 * 1024;
  const MINIATURAS_SIMULTANEAS = 2;

  function cartaoDoAnexo(a, source) {
    const copia = source === 'soft' ? copiaLocalDe(a) : null;
    if (copia) return cartaoDoAnexo(copia, 'local');
    const nome = a.nome || a.nomeOriginal || 'Anexo';
    const tamanho = formatSize(a.tamanho);
    if (a.conteudoAcessivel === false) {
      return `<div class="wa-doc wa-doc-off" title="Abra este arquivo no SoftExpert">
        <span class="wa-doc-icone" aria-hidden="true">${escapeHtml((nome.match(/\.([a-z0-9]{1,5})$/i)?.[1] || 'arq').toUpperCase())}</span>
        <span class="wa-doc-info"><span class="wa-doc-nome">${escapeHtml(nome)}</span><span class="wa-doc-detalhe">${escapeHtml([tamanho, 'Guardado só no SoftExpert: a IA não leu este arquivo'].filter(Boolean).join(' · '))}</span></span>
      </div>`;
    }
    const url = urlDoAnexo(a, source);
    if (EXTENSOES_IMAGEM.test(nome)) {
      const pronta = state.miniaturas.get(url);
      // Miniatura automática só de arquivo já no servidor; a que depende do Agente
      // Local, de tamanho desconhecido ou que já falhou espera o clique.
      const automatica = source === 'local' && Number(a.tamanho) > 0 && Number(a.tamanho) <= MINIATURA_MAX_BYTES && !state.miniaturasComFalha.has(url);
      const fonte = pronta ? `src="${escapeHtml(pronta)}"` : automatica ? `data-miniatura="${escapeHtml(url)}"` : '';
      const legenda = [nome, tamanho, automatica ? '' : 'clique para ver'].filter(Boolean).join(' · ');
      return `<button type="button" class="wa-midia" data-anexo-ver="${escapeHtml(url)}" data-anexo-nome="${escapeHtml(nome)}" title="${escapeHtml(nome)}" aria-label="Ver imagem ${escapeHtml(nome)}">
        <img alt="" ${fonte}><span class="wa-midia-legenda">${escapeHtml(legenda)}</span>
      </button>`;
    }
    const extensao = (nome.match(/\.([a-z0-9]{1,5})$/i)?.[1] || 'arq').toUpperCase();
    const detalhe = [extensao, tamanho, a.anexoOriginalId ? 'Correção proposta: validar antes de usar' : ''].filter(Boolean).join(' · ');
    return `<a class="message-attachment wa-doc" href="${escapeHtml(url)}" data-download-name="${escapeHtml(nome)}" title="Baixar ${escapeHtml(nome)}">
      <span class="wa-doc-icone" aria-hidden="true">${escapeHtml(extensao)}</span>
      <span class="wa-doc-info"><span class="wa-doc-nome">${escapeHtml(nome)}</span><span class="wa-doc-detalhe">${escapeHtml(detalhe)}</span></span>
      <span class="wa-doc-baixar" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20"><path d="M12 4v11m0 0l-4-4m4 4l4-4M5 20h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
    </a>`;
  }

  // Blob reaproveitado entre miniatura, visualizador e re-render do polling,
  // para não buscar o mesmo arquivo de novo enquanto o chamado está aberto.
  function carregarArquivoBlob(url) {
    if (!state.arquivosBlob.has(url)) {
      const promessa = fetch(url, { headers: apiHeaders(false), signal: AbortSignal.timeout(ARQUIVO_TEMPO_MAX_MS) }).then(async (res) => {
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body?.error || `Erro ${res.status}`);
        }
        return URL.createObjectURL(await res.blob());
      });
      promessa.catch(() => { if (state.arquivosBlob.get(url) === promessa) state.arquivosBlob.delete(url); });
      state.arquivosBlob.set(url, promessa);
    }
    return state.arquivosBlob.get(url);
  }

  function limparArquivosEmMemoria() {
    state.arquivosBlob.forEach((promessa) => promessa.then((blobUrl) => URL.revokeObjectURL(blobUrl)).catch(() => {}));
    state.arquivosBlob = new Map();
    state.miniaturas = new Map();
    state.miniaturasComFalha = new Set();
    state.filaMiniaturas = [];
  }

  function processarFilaMiniaturas() {
    while (state.miniaturasAtivas < MINIATURAS_SIMULTANEAS && state.filaMiniaturas.length) {
      const url = state.filaMiniaturas.shift();
      const arquivos = state.arquivosBlob;
      state.miniaturasAtivas += 1;
      carregarArquivoBlob(url).then((blobUrl) => {
        if (arquivos !== state.arquivosBlob) return;
        state.miniaturas.set(url, blobUrl);
        document.querySelectorAll('img[data-miniatura]').forEach((img) => {
          if (img.dataset.miniatura === url) { img.src = blobUrl; img.removeAttribute('data-miniatura'); }
        });
      }).catch(() => {
        // Falhou: fica a legenda com o nome. Não repete a cada atualização da
        // conversa (seria uma chamada pesada ao Agente Local); o clique tenta de novo.
        if (arquivos !== state.arquivosBlob) return;
        state.miniaturasComFalha.add(url);
        document.querySelectorAll('img[data-miniatura]').forEach((img) => {
          if (img.dataset.miniatura === url) img.removeAttribute('data-miniatura');
        });
      }).finally(() => {
        state.miniaturasAtivas -= 1;
        processarFilaMiniaturas();
      });
    }
  }

  // Só busca a miniatura que entrou na tela: histórico longo não dispara um
  // download por imagem ao abrir o chamado.
  function observarMiniaturas(raiz) {
    raiz._observadorMiniaturas?.disconnect();
    const imagens = raiz.querySelectorAll('img[data-miniatura]');
    if (!imagens.length) return;
    const observador = new IntersectionObserver((entradas) => {
      entradas.filter((e) => e.isIntersecting).forEach((e) => {
        observador.unobserve(e.target);
        const url = e.target.dataset.miniatura;
        if (url && !state.filaMiniaturas.includes(url)) state.filaMiniaturas.push(url);
      });
      processarFilaMiniaturas();
    });
    imagens.forEach((img) => observador.observe(img));
    raiz._observadorMiniaturas = observador;
  }

  async function abrirVisualizadorAnexo(url, nome) {
    const img = $('anexo-visualizador-img');
    const status = $('anexo-visualizador-status');
    state.visualizadorUrl = url;
    $('anexo-visualizador-nome').textContent = nome;
    img.hidden = true;
    img.removeAttribute('src');
    img.alt = nome;
    status.hidden = false;
    $('anexo-visualizador-baixar').disabled = true;
    $('anexo-visualizador').classList.add('ativo');
    $('anexo-visualizador-fechar').focus();
    try {
      const blobUrl = await carregarArquivoBlob(url);
      if (state.visualizadorUrl !== url) return;
      img.src = blobUrl;
      img.hidden = false;
      status.hidden = true;
      $('anexo-visualizador-baixar').disabled = false;
    } catch (err) {
      if (state.visualizadorUrl !== url) return;
      fecharVisualizadorAnexo();
      toast(`Nao foi possivel abrir o anexo: ${mensagemDeErro(err)}`);
    }
  }

  function fecharVisualizadorAnexo() {
    state.visualizadorUrl = null;
    $('anexo-visualizador')?.classList.remove('ativo');
  }

  function baixarImagemDoVisualizador() {
    const img = $('anexo-visualizador-img');
    if (!img.src) return;
    const a = document.createElement('a');
    a.href = img.src;
    a.download = $('anexo-visualizador-nome').textContent;
    document.body.append(a); a.click(); a.remove();
  }

  // Clique em anexo vale tanto na conversa quanto no modal do chamado.
  function tratarCliqueAnexo(event) {
    const imagem = event.target.closest('[data-anexo-ver]');
    if (imagem) { abrirVisualizadorAnexo(imagem.dataset.anexoVer, imagem.dataset.anexoNome); return true; }
    const documento = event.target.closest('.message-attachment');
    if (documento) {
      event.preventDefault();
      baixarDocumento(documento);
      return true;
    }
    return false;
  }

  // Indica o download no próprio cartão e ignora novos cliques até terminar.
  async function baixarDocumento(documento) {
    if (documento.dataset.baixando) return;
    documento.dataset.baixando = '1';
    const detalhe = documento.querySelector('.wa-doc-detalhe');
    const original = detalhe?.textContent;
    if (detalhe) detalhe.textContent = 'Baixando...';
    try {
      await openAttachment(documento.href, documento.dataset.downloadName);
    } finally {
      delete documento.dataset.baixando;
      if (detalhe) detalhe.textContent = original;
    }
  }

  function secaoDoModalAnexos(titulo, list, source) {
    return list.length
      ? `<section><h3 class="anexos-secao-titulo">${escapeHtml(titulo)}</h3><div class="wa-anexos anexos-modal-lista">${list.map((a) => cartaoDoAnexo(a, source)).join('')}</div></section>`
      : '';
  }

  function fecharModalAnexos() {
    $('anexos-modal-backdrop').classList.remove('ativo');
  }

  function abrirAnexosDoChamado() {
    const abertura = state.softAttachments.filter(ehAnexoDeAbertura);
    // O SoftExpert pode listar o mesmo arquivo na abertura e num posicionamento:
    // a abertura tem prioridade e o nome não aparece de novo em outra seção.
    const chavesAbertura = new Set(abertura.map(chaveDoArquivo));
    const outros = state.softAttachments.filter((a) => !abertura.includes(a) && !chavesAbertura.has(chaveDoArquivo(a)));
    const oids = new Set(state.softAttachments.map((a) => String(a.oid)));
    const chaves = new Set(state.softAttachments.map(chaveDoArquivo));
    const locais = state.localAttachments.filter((a) => !(a.origemOid && oids.has(String(a.origemOid))) && !chaves.has(chaveDoArquivo(a)));
    const aviso = state.softAttachmentsErro
      ? `<div class="anexos-aviso" role="alert">Não foi possível consultar os anexos do SoftExpert: ${escapeHtml(state.softAttachmentsErro)}</div>` : '';
    const corpo = $('anexos-modal-corpo');
    corpo.innerHTML = (aviso
      + secaoDoModalAnexos('Abertura do chamado', abertura, 'soft')
      + secaoDoModalAnexos('Posicionamentos', outros, 'soft')
      + secaoDoModalAnexos('Arquivos do atendimento', locais, 'local'))
      || '<div class="empty-block">Nenhum anexo encontrado.</div>';
    $('anexos-modal-backdrop').classList.add('ativo');
    $('anexos-modal-close').focus();
    observarMiniaturas(corpo);
  }

  function attachmentRows(list, source) {
    if (!list.length) return '<div class="empty-block">Nenhum anexo encontrado.</div>';
    return `<div class="risk-grid"><table class="risk-table"><thead><tr><th>Arquivo</th><th>Origem</th><th>Tamanho</th><th>Acoes</th></tr></thead><tbody>${
      list.map((a) => {
        const name = a.nome || a.nomeOriginal || 'Anexo';
        const open = urlDoAnexo(a, source);
        const acao = a.conteudoAcessivel === false ? 'Só no SoftExpert' : `<button data-open-url="${escapeHtml(open)}">Abrir</button>`;
        return `<tr><td>${escapeHtml(name)}</td><td>${escapeHtml(a.origem || source)}</td><td>${escapeHtml(formatSize(a.tamanho))}</td><td>${acao}</td></tr>`;
      }).join('')
    }</tbody></table></div>`;
  }

  function renderEvidence() {
    $('evidence-content').innerHTML = `
      <div class="info-card"><h3>Anexos SoftExpert</h3>${attachmentRows(state.softAttachments, 'soft')}</div>
      <div class="info-card"><h3>Anexos do atendimento</h3>${attachmentRows(state.localAttachments, 'local')}</div>
      <div class="info-card"><h3>Validação da análise</h3>${renderValidation()}</div>
    `;
  }

  function renderValidation() {
    if (!state.investigations.length) return '<div class="empty-block">Sem validação registrada para este atendimento.</div>';
    return state.investigations.slice(0, 5).map((exec) => {
      const q = exec.qualityGate || exec.quality_gate || exec.quality || null;
      const label = q ? 'Validação disponível' : 'Execução registrada';
      return `<div class="summary-item"><span>${escapeHtml(formatDateTime(exec.criadoEm || exec.createdAt))}</span><strong>${escapeHtml(label)}</strong></div>`;
    }).join('');
  }

  const TRILHA_STATUS_BADGE = {
    concluido: 'ok',
    aprovado: 'ok',
    alerta: 'warn',
    bloqueado: 'danger',
    erro: 'danger',
    sem_resultado: 'warn',
    dispensada: '',
    sem_dado: '',
    indisponivel: '',
  };

  function trilhaStatusLabel(status) {
    const labels = {
      concluido: 'Concluído',
      aprovado: 'Aprovado',
      alerta: 'Alerta',
      bloqueado: 'Bloqueado',
      erro: 'Erro',
      sem_resultado: 'Sem resultado',
      dispensada: 'Dispensada',
      sem_dado: 'Sem dado registrado',
      indisponivel: 'Indisponível',
    };
    return labels[status] || status || '-';
  }

  function trilhaEventoDetalhes(evento) {
    const d = evento.detalhes;
    if (!d) return '';
    if (evento.tipo === 'resposta_tecnica_original' || evento.tipo === 'resposta_ajustada') {
      const meta = evento.tipo === 'resposta_ajustada'
        ? `<div class="summary-item"><span>Estilo / status</span><strong>${escapeHtml(d.estilo || '-')} · ${escapeHtml(d.statusHumanizacao || '-')}</strong></div>
           <div class="summary-item"><span>Provider / modelo</span><strong>${escapeHtml(d.provider || '-')}${d.model ? ` · ${escapeHtml(d.model)}` : ''}</strong></div>
           ${d.motivo ? `<div class="summary-item"><span>Motivo</span><strong>${escapeHtml(d.motivo)}</strong></div>` : ''}
           <div class="summary-item"><span>Tokens adicionais (entrada / saída / total)</span><strong>${d.consumoAdicional?.entrada ?? '-'} / ${d.consumoAdicional?.saida ?? '-'} / ${d.consumoAdicional?.total ?? '-'}</strong></div>` : '';
      const rejeicoes = (d.validacaoPreservacao?.falhas || []).map(f =>
        `<div class="knowledge-card"><h3>${escapeHtml(f.codigo)}</h3><p>${escapeHtml(f.detalhe || '')}</p><pre class="trail-response-text">${escapeHtml((f.informacoes || []).join('\n'))}</pre></div>`).join('');
      const candidata = d.respostaCandidata && d.validacaoPreservacao?.aprovado === false
        ? `<details><summary>Candidata rejeitada — não entregue ao analista</summary><pre class="trail-response-text">${escapeHtml(d.respostaCandidata)}</pre></details>` : '';
      return meta + rejeicoes + candidata + `<div class="knowledge-card"><pre class="trail-response-text">${escapeHtml(d.conteudo || '')}</pre></div>`;
    }
    if (evento.tipo === 'processamento_anexos') {
      const linhas = [...(d.processados || []).map((p) => `<div class="summary-item"><span>${escapeHtml(p.nome)}</span><strong>${escapeHtml(p.status)}${p.enviadoComoImagem ? ' · imagem' : ''}</strong></div>`),
        ...(d.omitidos || []).map((o) => `<div class="summary-item"><span>${escapeHtml(o.nome)}</span><strong>Omitido — ${escapeHtml(o.motivo || o.status)}</strong></div>`)];
      const observacoesVisuais = (d.observacoesVisuais || []).map((o) => {
        const textos = [...(o.textosVisiveis || []), ...(o.campos || []), ...(o.valores || [])].slice(0, 6).join(' · ');
        return `<div class="knowledge-card"><h3>${escapeHtml(o.nome || 'Imagem')}${o.confiancaVisual ? ` · confiança ${escapeHtml(o.confiancaVisual)}` : ''}</h3><p>${escapeHtml(o.observacao || textos || 'Sem observação registrada.')}</p></div>`;
      }).join('');
      return linhas.join('') + observacoesVisuais || '<div class="empty-block">Sem anexos nesta execução.</div>';
    }
    if (evento.tipo === 'pesquisa_tecnica') {
      const fontes = (d.fontes || []).map((f) => {
        const url = safeUrl(f.url);
        return `<div class="knowledge-card"><h3>${escapeHtml(f.titulo || f.url || 'Fonte')}${f.oficial ? ' · oficial' : ''}</h3><p>Status: ${escapeHtml(f.status || '-')}</p>${url ? `<a class="link-safe" href="${escapeHtml(url)}" target="_blank" rel="noopener">Abrir fonte</a>` : ''}</div>`;
      }).join('');
      const tentativas = (d.tentativasBusca || []).map((t) => `<div class="summary-item"><span>${escapeHtml(t.provider)}</span><strong>${escapeHtml(t.status)}${t.latenciaMs ? ` · ${t.latenciaMs}ms` : ''}</strong></div>`).join('');
      const consultas = (d.consultasExecutadas || []).map((c) => `<div class="summary-item"><span>Consulta</span><strong>${escapeHtml(c)}</strong></div>`).join('');
      return consultas + tentativas + fontes || '<div class="empty-block">Sem pesquisa registrada.</div>';
    }
    if (evento.tipo === 'chamada_provider') {
      const linhas = [
        `<div class="summary-item"><span>Provider final</span><strong>${escapeHtml(d.providerFinal || '-')}${d.modelFinal ? ` (${escapeHtml(d.modelFinal)})` : ''}</strong></div>`,
        `<div class="summary-item"><span>Latência</span><strong>${d.latenciaMs != null ? `${d.latenciaMs}ms` : '-'}</strong></div>`,
        `<div class="summary-item"><span>Tokens (prompt/resposta)</span><strong>${d.tokensPrompt ?? '-'} / ${d.tokensResposta ?? '-'}</strong></div>`,
        d.respostaTruncada ? '<div class="summary-item"><span>Aviso</span><strong>Resposta truncada pelo limite de tamanho</strong></div>' : '',
        ...(d.tentativas || []).map((t) => `<div class="summary-item"><span>Tentativa — ${escapeHtml(t.provider)}${t.model ? ` (${escapeHtml(t.model)})` : ''}</span><strong>${escapeHtml(t.status)}${t.latenciaMs ? ` · ${t.latenciaMs}ms` : ''}${t.erro ? ` · ${escapeHtml(t.erro)}` : ''}</strong></div>`),
      ];
      return linhas.filter(Boolean).join('');
    }
    if (evento.tipo === 'quality_gate') {
      const falhas = (d.falhas || []).map((f) => `<div class="summary-item"><span>${escapeHtml(f.codigo)}${f.categoria ? ` · ${escapeHtml(f.categoria)}` : ''}</span><strong>${escapeHtml(f.severidade || '-')}${f.detalhe ? ` · ${escapeHtml(f.detalhe)}` : ''}</strong></div>`).join('');
      const retry = d.retryCorretivo?.executado
        ? `<div class="summary-item"><span>Retry corretivo</span><strong>${escapeHtml((d.retryCorretivo.acoes || []).join(', ') || 'executado')}${d.retryCorretivo.falhasAntes?.length ? ` · antes: ${escapeHtml(d.retryCorretivo.falhasAntes.join(', '))}` : ''}${d.retryCorretivo.falhasDepois?.length ? ` · depois: ${escapeHtml(d.retryCorretivo.falhasDepois.join(', '))}` : ' · depois: aprovado'}</strong></div>`
        : '';
      const recuperacao = d.recuperacaoDeterministica?.aplicada
        ? `<div class="summary-item"><span>Recuperação determinística</span><strong>Aplicada${d.recuperacaoDeterministica.modo ? ` · modo ${escapeHtml(d.recuperacaoDeterministica.modo)}` : ''}${d.recuperacaoDeterministica.origem ? ` · origem ${escapeHtml(d.recuperacaoDeterministica.origem)}` : ''}</strong></div>`
        : '';
      const revisao = d.revisaoNecessaria ? `<div class="summary-item"><span>Revisão necessária</span><strong>${escapeHtml(d.revisaoNecessaria.motivo || '-')}</strong></div>` : '';
      const c = d.proveniencia?.contagem;
      const proveniencia = c
        ? `<div class="summary-item"><span>Proveniência das referências técnicas</span><strong>no chamado: ${c.chamado || 0} · pesquisa: ${c.pesquisa || 0} · conhecimento do modelo (hipótese/orientação): ${c.conhecimento_modelo || 0}${d.proveniencia.atribuicoesFalsas ? ` · atribuições indevidas ao caso: ${d.proveniencia.atribuicoesFalsas}` : ''}</strong></div>`
        : '';
      return falhas + retry + recuperacao + revisao + proveniencia || '<div class="empty-block">Nenhum ponto de atenção identificado.</div>';
    }
    if (evento.tipo === 'leitura_historico') {
      return [
        `<div class="summary-item"><span>Mensagens</span><strong>${d.mensagensSelecionadas ?? '-'} de ${d.mensagensDisponiveis ?? '-'} selecionadas</strong></div>`,
        d.dossieStatus ? `<div class="summary-item"><span>Dossiê técnico</span><strong>${escapeHtml(d.dossieStatus)}${d.dossieStale ? ' · desatualizado' : ''}</strong></div>` : '',
      ].filter(Boolean).join('');
    }
    if (evento.tipo === 'diagnostico_estruturado') {
      const papeis = Object.entries(d.evidenciasPorPapel || {}).map(([papel, n]) => `${papel}: ${n}`).join(' · ');
      const linhas = [
        d.problemaPrincipal ? `<div class="summary-item"><span>Problema principal</span><strong>${escapeHtml(d.problemaPrincipal)}</strong></div>` : '',
        d.estadoOperacional ? `<div class="summary-item"><span>Estado operacional</span><strong>${escapeHtml(d.estadoOperacional)}</strong></div>` : '',
        papeis ? `<div class="summary-item"><span>Evidências por papel causal</span><strong>${escapeHtml(papeis)}</strong></div>` : '',
        ...(d.lacunasInformacao || []).map((l) => `<div class="summary-item"><span>Lacuna</span><strong>${escapeHtml(l)}</strong></div>`),
        ...(d.acoesParaReduzirIncerteza || []).map((a) => `<div class="summary-item"><span>Ação para reduzir incerteza</span><strong>${escapeHtml(a)}</strong></div>`),
      ];
      if (d.planoRespostaRastreavel) {
        const prr = d.planoRespostaRastreavel;
        linhas.push(`<div class="summary-item"><span>Plano de Resposta Rastreável</span><strong>${prr.fatosComprovados} fato(s) · ${prr.hipotesesFundamentadas} hipótese(s) · ${prr.termosTecnicosPermitidos} termo(s) técnico(s) permitido(s)</strong></div>`);
        for (const l of prr.lacunasObrigatorias || []) {
          linhas.push(`<div class="summary-item"><span>Lacuna obrigatória${l.bloqueiaConclusao ? ' (bloqueante)' : ''}</span><strong>${escapeHtml(l.texto)}</strong></div>`);
        }
        if (prr.proximoPassoRecomendado) linhas.push(`<div class="summary-item"><span>Próximo passo recomendado</span><strong>${escapeHtml(prr.proximoPassoRecomendado)}</strong></div>`);
      }
      return linhas.filter(Boolean).join('') || '<div class="empty-block">Sem quadro investigativo estruturado.</div>';
    }
    return '';
  }

  function renderTrail() {
    const content = $('trail-content');
    if (!content) return;
    if (!state.trilha.length) {
      content.innerHTML = '<div class="empty-block">Nenhuma execução de investigação registrada ainda para este atendimento.</div>';
      return;
    }
    content.innerHTML = state.trilha.map((execucao, idx) => {
      const aberta = state.trilhaExpandida.has(execucao.execucaoId);
      const badge = TRILHA_STATUS_BADGE[execucao.status] ?? (execucao.status?.includes('alerta') ? 'warn' : execucao.status?.includes('revisao') ? 'danger' : '');
      const eventosHtml = execucao.eventos.map((evento, eIdx) => {
        const evBadge = TRILHA_STATUS_BADGE[evento.status] || '';
        return `
          <div class="trail-step" data-trail-step="${execucao.execucaoId}:${eIdx}">
            <button type="button" class="trail-step-head" data-trail-step-toggle="${execucao.execucaoId}:${eIdx}">
              <span class="trail-step-title">${eIdx + 1}. ${escapeHtml(evento.titulo)}</span>
              <span class="badge ${escapeHtml(evBadge)}">${escapeHtml(trilhaStatusLabel(evento.status))}</span>
            </button>
            <div class="trail-step-summary">${escapeHtml(evento.resumo)}</div>
            <div class="trail-step-details" hidden>${trilhaEventoDetalhes(evento)}</div>
          </div>`;
      }).join('');
      return `
        <div class="trail-execution">
          <button type="button" class="trail-execution-head" data-trail-toggle="${execucao.execucaoId}">
            <span class="trail-execution-title">${execucao.origem === 'conversa' ? 'Conversa com a IA' : `Execução investigativa #${state.trilha.length - idx}`} — ${escapeHtml(formatDateTime(execucao.criadoEm))}</span>
            <span class="badge ${escapeHtml(badge)}">${escapeHtml(execucao.statusLabel)}</span>
          </button>
          <div class="trail-execution-body" ${aberta ? '' : 'hidden'}>${eventosHtml}</div>
        </div>`;
    }).join('');
  }

  function renderKnowledge() {
    const content = $('knowledge-content');
    if (state.knowledgeTab === 'criteria') {
      content.innerHTML = `
        <div class="knowledge-card"><h3>Como interpretar os chamados</h3><p>A busca apresenta candidatos para comparação. A pontuação ordena resultados; não é percentual de acerto nem confirma que a solução se aplica. Abra o chamado e confira o problema, as condições e o resultado registrado.</p></div>
        <div class="knowledge-card"><h3>Pontuação atual</h3><p>Na busca textual, são 6 pontos por termo completo no relato e 2 no histórico ou por termo sugerido pela IA, até 60; módulo igual soma 8, serviço 6, produto 5, família 4, tipo final 2 e chamado encerrado 3. Essa busca examina todos os chamados disponíveis no escopo e exige um termo em comum; classificações, sozinhas, não bastam. Quando habilitada, a busca semântica também pode recuperar candidatos sem termo comum e sua ordem é combinada com a textual. O índice é gradual e, se estiver indisponível, permanece a busca textual. A IA pode sugerir termos e comparar até 15 candidatos; sua avaliação é preliminar.</p><p>“Solução aplicada: Sim” é uma marcação da origem, não uma solução comprovada; ela não soma pontos. A lista desta aba pode diferir da busca feita durante a investigação, que usa contexto adicional.</p></div>
        <div class="knowledge-card"><h3>Economia em observação</h3><p>A auditoria registra separadamente se a base poderia dispensar a pesquisa externa ou a geração da análise. Nenhuma chamada é dispensada por essa avaliação. Para uma futura dispensa da IA, será exigida confiança validada de pelo menos 90%, além das evidências dos critérios. Esse índice ainda não está disponível; a pontuação da busca não é percentual de certeza. A análise da IA continua necessária. Mesmo problema, condições compatíveis, procedimento, resultado observado, ausência de lacunas e autorização precisam ser comprovados. A busca continua em avaliação por consultores.</p></div>
        <div class="knowledge-card"><h3>Consultor e Primeiro Atendimento</h3><p>A busca do consultor abrange a empresa, incluindo outros clientes conforme as permissões. No Primeiro Atendimento, a busca é limitada ao cliente quando sua identidade é confirmada. A citação automática de outros chamados está suspensa até a validação de segurança e dos casos reais. A análise continua sem citar referências históricas.</p><p>O bloco junto à resposta indica candidatos incluídos no contexto, não prova de que a IA os utilizou. A lista desta aba é uma busca atual e pode diferir. A qualidade dos resultados segue em avaliação pelos consultores.</p></div>`;
      return;
    }
    if (!state.research) {
      if (state.pesquisaConhecimento?.erro) {
        content.innerHTML = '<div class="empty-block"><p>Não foi possível carregar a Base de Conhecimento deste chamado.</p><button type="button" class="secondary-button" data-repetir-pesquisa-conhecimento>Tentar novamente</button></div>';
      } else {
        content.innerHTML = state.pesquisaConhecimento
          ? '<div class="empty-block" role="status">Consultando a Base de Conhecimento...</div>'
          : '<div class="empty-block">Pesquisa ainda não carregada para este chamado.</div>';
      }
      return;
    }
    const internal = state.research.relacionados || [];
    const pesquisa = state.research.pesquisa || {};
    if (state.knowledgeTab === 'technical') {
      const results = (pesquisa.resultados || []).map((r) => {
        const url = safeUrl(r.url);
        return `<div class="knowledge-card"><h3>${escapeHtml(r.titulo || r.fonte || 'Resultado')}</h3><p>${escapeHtml(r.trecho || '')}</p>${url ? `<a class="link-safe" href="${escapeHtml(url)}" target="_blank" rel="noopener">Abrir fonte</a>` : ''}</div>`;
      }).join('');
      const links = (pesquisa.links || []).map((l) => {
        const url = safeUrl(l.url);
        return `<div class="knowledge-card"><h3>${escapeHtml(l.fonte || 'Consulta')}</h3><p>${escapeHtml(l.consulta || '')}</p>${url ? `<a class="link-safe" href="${escapeHtml(url)}" target="_blank" rel="noopener">Abrir pesquisa</a>` : ''}</div>`;
      }).join('');
      content.innerHTML = results || links || '<div class="empty-block">Nenhuma trilha técnica encontrada.</div>';
      return;
    }
    if (state.research.avaliacaoBaseConhecimento?.estado === 'busca_indisponivel') {
      content.innerHTML = '<div class="empty-block">A busca na base interna está indisponível. Não é possível concluir se existem chamados relacionados.</div>';
      return;
    }
    state.relatedById = new Map(internal.map((r) => r.chamado || r).filter((c) => c?.id).map((c) => [String(c.id), c]));
    content.innerHTML = internal.map((r) => {
      const c = r.chamado || r;
      const encerrado = c.statusEncerramento === 'Encerrado';
      const motivos = Array.isArray(r.motivos) && r.motivos.length ? `<p>Correspondências: ${escapeHtml(r.motivos.join('; '))}</p>` : '';
      const resultados = (r.registrosResultado || []).map(p => `<p>Resultado registrado (${escapeHtml(p.data || 'sem data')}): ${escapeHtml(p.texto)}</p>`).join('');
      const labelsIa = { mesmo_problema: 'Possível mesmo problema', relacionado: 'Relacionado', nao_relacionado: 'Não relacionado', inconclusivo: 'Inconclusivo' };
      const avaliacaoIa = r.avaliacaoIa ? `<p>Avaliação preliminar da IA: ${escapeHtml(labelsIa[r.avaliacaoIa.relevancia] || 'Inconclusivo')} — ${escapeHtml(r.avaliacaoIa.justificativa || '')}</p><p>Trecho do chamado atual: ${escapeHtml(r.avaliacaoIa.trechoAtual)}<br>Trecho do candidato: ${escapeHtml(r.avaliacaoIa.trechoCandidato)}</p><p>Possíveis diferenças: ${escapeHtml(r.avaliacaoIa.diferencas || 'não identificadas; confira os históricos')}<br>Lacunas: ${escapeHtml(r.avaliacaoIa.lacunas || 'não avaliadas; confira ambiente e condições')}</p>` : '<p>Relevância, diferenças e lacunas não avaliadas pela IA.</p>';
      const trechosIa = [r.avaliacaoIa?.trechoProcedimento ? `Possível procedimento: ${escapeHtml(r.avaliacaoIa.trechoProcedimento)}` : '', r.avaliacaoIa?.trechoResultado ? `Possível resultado: ${escapeHtml(r.avaliacaoIa.trechoResultado)}` : ''].filter(Boolean).join('<br>');
      return `<div class="knowledge-card knowledge-card-link" data-related-id="${escapeHtml(c.id || '')}" role="button" tabindex="0" title="Abrir mensagens do chamado"><h3>#${escapeHtml(c.numero || '')} ${escapeHtml(currentTicketTitle(c))}${encerrado ? ' <span class="badge">Encerrado</span>' : ''}</h3><p>${escapeHtml(c.descricao || c.breveDescricao || '')}</p>${motivos}${avaliacaoIa}${resultados}${trechosIa ? `<p>Trechos sugeridos pela IA para conferência:<br>${trechosIa}</p>` : ''}<p>Funcionamento não confirmado; confira o histórico.</p><div class="case-badges"><span class="badge">Pontuação textual ${escapeHtml(r.score ?? '-')}</span>${r.temSolucaoAplicada ? '<span class="badge">Solução aplicada: Sim</span>' : ''}</div></div>`;
    }).join('') || '<div class="empty-block">Nenhum chamado semelhante encontrado.</div>';
  }

  function slaPrazosFields(c) {
    return [
      ['Aguardando retorno', waitingLabel(c.aguardandoConsolidado || c.situacaoRetorno)],
      ['SLA', c.slaPrazo || c.slaStatus],
      ['Previsão de conclusão', c.slaDataPrevFim ? formatDateTime(c.slaDataPrevFim) : null],
      ['SLA em horas', c.slaHoras],
      ['SLA inicial', c.slaInicial],
      ['SLA anterior', c.slaAnterior],
      ['Aberto em', formatDate(c.dataAbertura)],
      ['Último posicionamento', formatDate(c.ultimoPosicionamentoEm)],
      ['Duração total', formatDays(c.diasDur)],
      ['Duração total em horas', formatHours(c.hrDur)],
      ['Em suporte', formatDays(c.diasDurSup)],
      ['Em desenvolvimento', formatDays(c.diasDurFsw)],
      ['Com o distribuidor', formatDays(c.diasDurDist)],
      ['Com o cliente', formatDays(c.diasDurCli)],
      ['Com a tecnologia do cliente', formatDays(c.diasDurTicli)],
    ];
  }

  function renderDetails() {
    const c = state.selected;
    if (!c) return;
    const groups = [
      ['📄', 'Identificação', [
        ['Cliente', c.clienteNome],
        ['Usuário', [c.solicitanteNome, c.solicitanteEmail].filter(Boolean).join(' - ')],
        ['Consultor', c.tecnicoResponsavelNome],
        ['Chamado de referência', c.chamadoReferencia ? `#${c.chamadoReferencia}` : null],
      ], true],
      ['⏱', 'SLA & prazos', slaPrazosFields(c), true],
      ['🏷', 'Classificação', [
        ['Produto', c.produto],
        ['Família', c.familia],
        ['Módulo', c.modulo],
        ['Serviço', c.servico],
        ['Tipo', c.tipoChamadoFinal || c.tipoChamado],
        ['Natureza', c.natureza],
        ['Nível', c.nivel],
      ], true],
      ['📋', 'Kanban — atividade de desenvolvimento', [
        ['ID Kanban', c.kanbanId],
        ['Chave', c.kanbanKey],
        ['Atributos', c.kanbanAtributos],
        ['Início', c.kanbanDataInicio ? formatDateTime(c.kanbanDataInicio) : null],
      ], !!c.kanbanId],
    ];
    $('details-content').innerHTML = groups
      .filter(([, , , visivel]) => visivel)
      .map(([icon, title, fields]) => {
        const preenchidos = fields.filter(([, v]) => v !== null && v !== undefined && v !== '');
        if (!preenchidos.length) return '';
        return `
          <div class="info-card"><h3><span class="info-card-icon">${icon}</span>${escapeHtml(title)}</h3><div class="info-grid">${
            preenchidos.map(([k, v]) => `<div class="info-item"><span>${escapeHtml(k)}</span><strong>${escapeHtml(v)}</strong></div>`).join('')
          }</div></div>
        `;
      })
      .filter(Boolean)
      .join('');
  }

  async function loadRisk({ forceSync = false } = {}) {
    const params = new URLSearchParams({ filtro: state.riskFilter });
    if (forceSync) params.set('force_sync', 'true');
    try {
      const body = await request(ext(`/radar/risco-sla?${params.toString()}`));
      state.risk = { consultores: body.consultores || [], chamados: body.chamados || [] };
      renderRisk();
    } catch (err) {
      $('risk-grid').innerHTML = `<div class="empty-block">Nao foi possivel carregar o Radar de Chamados: ${escapeHtml(err.message)}</div>`;
    }
  }

  function renderRisk() {
    const chamadosBase = state.riskConsultant === 'todos'
      ? state.risk.chamados
      : state.risk.chamados.filter((c) => String(c.tecnicoResponsavelId || '__sem_consultor__') === String(state.riskConsultant));
    const cols = visibleRiskColumns();
    const filtros = cols.filter((col) => riskColumnFilters.has(col.id));
    const filtered = chamadosBase.filter((c) => filtros.every((col) =>
      riskGroupValue(col.id, c).toLocaleLowerCase('pt-BR').includes(riskColumnFilters.get(col.id))));
    const totals = {
      atraso: state.risk.chamados.filter((c) => c.slaPrazo === 'Em atraso').length,
      proximo: state.risk.chamados.filter((c) => c.slaPrazo === 'Proxima do vencimento').length,
    };
    $('risk-consultants').innerHTML = `
      <button class="risk-consultant ${state.riskConsultant === 'todos' ? 'active' : ''}" data-consultant-id="todos"><strong>Todos os consultores</strong><br><small>${state.risk.chamados.length} chamado(s) · ${totals.atraso} atraso · ${totals.proximo} prox.</small></button>
      ${state.risk.consultores.map((c) => `<button class="risk-consultant ${String(state.riskConsultant) === String(c.id) ? 'active' : ''}" data-consultant-id="${escapeHtml(c.id || '__sem_consultor__')}"><strong>${escapeHtml(c.nome || 'Sem consultor')}</strong><br><small>${escapeHtml(c.total || 0)} chamado(s) · ${escapeHtml(c.emAtraso || 0)} atraso · ${escapeHtml(c.proximo || 0)} prox.</small></button>`).join('')}
    `;
    const grid = $('risk-grid');
    const assinatura = JSON.stringify(cols.map((col) => [col.id, riskColumnsPref.widths[col.id]]));
    if (grid.dataset.colunas !== assinatura || !grid.querySelector('table')) {
      const header = cols.map((col) => {
        const campo = col.fixed ? '' : ` draggable="true" data-iasvc-campo="${col.id}"`;
        return `<th data-col-id="${col.id}"${campo}${riskColumnStyle(col.id)}>${escapeHtml(col.title)}<span class="col-resizer" title="Arraste para ajustar a largura (duplo clique volta ao automático)"></span></th>`;
      }).join('');
      const inputs = cols.map((col) => `<th><input type="search" autocomplete="off" data-filtro-risco="${col.id}" aria-label="Filtrar ${escapeHtml(col.title)}" placeholder="Filtrar…" value="${escapeHtml(riskColumnFilters.get(col.id) || '')}"></th>`).join('');
      grid.innerHTML = `<table class="risk-table"><thead><tr>${header}</tr><tr class="risk-column-filters">${inputs}</tr></thead><tbody></tbody></table>`;
      grid.dataset.colunas = assinatura;
    }
    const rows = [];
    const gruposRaiz = [];
    renderRiskRows(rows, filtered, cols, [], gruposRaiz);
    grid.querySelector('tbody').innerHTML = rows.join('') || `<tr><td colspan="${cols.length}">Nenhum chamado encontrado.</td></tr>`;
    const allCollapsed = gruposRaiz.length > 0 && gruposRaiz.every((g) => riskCollapsedGroups.has(g));
    const toggleAll = $('risk-groups-toggle');
    if (toggleAll) {
      toggleAll.textContent = allCollapsed ? '⊞ Expandir todos' : '⊟ Recolher todos';
      toggleAll.dataset.action = allCollapsed ? 'expand' : 'collapse';
      toggleAll.hidden = gruposRaiz.length === 0;
    }
  }

  function riskGroupValue(campo, chamado) {
    if (campo === 'consultor') return chamado.tecnicoResponsavelNome || 'Sem consultor';
    riskTextTemplate.innerHTML = RISK_COLUMNS_BY_ID.get(campo).render(chamado);
    return riskTextTemplate.content.textContent.trim() || '—';
  }

  function renderRiskRows(rows, chamados, cols, caminho, gruposRaiz) {
    const nivel = caminho.length;
    const campo = riskGroupFields[nivel];
    if (!campo) {
      for (const chamado of chamados) rows.push(`<tr>${cols.map((col) => `<td${riskColumnStyle(col.id)}>${col.render(chamado)}</td>`).join('')}</tr>`);
      return;
    }
    const grupos = new Map();
    for (const chamado of chamados) {
      const valor = riskGroupValue(campo, chamado);
      if (!grupos.has(valor)) grupos.set(valor, []);
      grupos.get(valor).push(chamado);
    }
    for (const [valor, itens] of grupos) {
      const proximos = [...caminho, valor];
      const chave = nivel === 0 && campo === 'consultor' ? valor : JSON.stringify([riskGroupFields.slice(0, nivel + 1), proximos]);
      const recolhido = riskCollapsedGroups.has(chave);
      if (!nivel) gruposRaiz.push(chave);
      rows.push(`<tr class="group-row${recolhido ? ' collapsed' : ''}"><td colspan="${cols.length}"><button type="button" class="group-toggle" data-group-toggle="${escapeHtml(chave)}" data-group-level="${nivel}" aria-expanded="${!recolhido}" style="padding-inline-start:${8 + 14 * nivel}px"><span class="group-sign" aria-hidden="true"></span>${escapeHtml(valor)} <small>(${itens.length})</small></button></td></tr>`);
      if (!recolhido) renderRiskRows(rows, itens, cols, proximos, gruposRaiz);
    }
  }

  const riskTextTemplate = document.createElement('template');
  const riskColumnFilters = new Map();
  let riskGroupFields = ['consultor'];

  const RISK_GROUPS_KEY = 'iaservice.radarGruposRecolhidos';
  let riskCollapsedGroups = (() => {
    try {
      const saved = JSON.parse(localStorage.getItem(RISK_GROUPS_KEY) || '[]');
      return new Set(Array.isArray(saved) ? saved.filter((g) => typeof g === 'string') : []);
    } catch (_) { return new Set(); }
  })();

  function saveRiskCollapsedGroups() {
    try { localStorage.setItem(RISK_GROUPS_KEY, JSON.stringify([...riskCollapsedGroups])); } catch (_) { /* opcional */ }
  }

  function toggleRiskGroup(name) {
    if (riskCollapsedGroups.has(name)) riskCollapsedGroups.delete(name); else riskCollapsedGroups.add(name);
    saveRiskCollapsedGroups();
    renderRisk();
    $('risk-grid').querySelector(`[data-group-toggle="${CSS.escape(name)}"]`)?.focus();
  }

  function toggleAllRiskGroups(action) {
    const visible = Array.from($('risk-grid').querySelectorAll('[data-group-level="0"]'), (b) => b.dataset.groupToggle);
    visible.forEach((g) => (action === 'expand' ? riskCollapsedGroups.delete(g) : riskCollapsedGroups.add(g)));
    saveRiskCollapsedGroups();
    renderRisk();
  }

  // Colunas do Radar de Chamados. A ordem desta lista e o padrao; cada usuario
  // pode reordenar, esconder e ajustar largura. A preferencia fica so no
  // navegador (localStorage) e e saneada na leitura: ids que deixaram de existir
  // sao ignorados e colunas novas entram no fim, visiveis.
  const RISK_COLUMNS_KEY = 'iaservice.radarColunas';
  const RISK_COLUMN_MIN_WIDTH = 60;
  const RISK_COLUMN_MAX_WIDTH = 800;
  const RISK_COLUMNS = [
    { id: 'chamado', title: 'Chamado', fixed: true, render: (c) => `<button data-ticket-id="${escapeHtml(c.id)}">#${escapeHtml(c.numero || '-')}</button>` },
    { id: 'status', title: 'Status', render: (c) => slaBadge(c.slaPrazo) },
    { id: 'aguardando', title: 'Aguardando retorno', render: (c) => escapeHtml(waitingLabel(c.aguardandoConsolidado || c.situacaoRetorno) || '-') },
    { id: 'titulo', title: 'Título', render: (c) => escapeHtml(currentTicketTitle(c)) },
    { id: 'cliente', title: 'Cliente', render: (c) => escapeHtml(c.clienteNome || '-') },
    { id: 'usuario', title: 'Usuário', render: (c) => escapeHtml(c.solicitanteNome || '-') },
    { id: 'previsao', title: 'Previsão conclusão', render: (c) => escapeHtml(c.slaDataPrevFim ? formatDateTime(c.slaDataPrevFim) : '-') },
    { id: 'duracao', title: 'Duração', render: (c) => escapeHtml(formatDays(c.diasDur)) },
    { id: 'horasDuracao', title: 'Horas duração', render: (c) => escapeHtml(formatHours(c.hrDur)) },
    { id: 'diasSuporte', title: 'Dias suporte', render: (c) => escapeHtml(formatDays(c.diasDurSup)) },
    { id: 'diasDesenv', title: 'Dias desenv.', render: (c) => escapeHtml(formatDays(c.diasDurFsw)) },
    { id: 'diasDistrib', title: 'Dias distrib.', render: (c) => escapeHtml(formatDays(c.diasDurDist)) },
    { id: 'diasCliente', title: 'Dias cliente', render: (c) => escapeHtml(formatDays(c.diasDurCli)) },
    { id: 'diasTecnCliente', title: 'Dias tecn. cliente', render: (c) => escapeHtml(formatDays(c.diasDurTicli)) },
    { id: 'ultimo', title: 'Último', render: (c) => escapeHtml(formatDate(c.ultimoPosicionamentoEm)) },
  ];
  const RISK_COLUMNS_BY_ID = new Map(RISK_COLUMNS.map((col) => [col.id, col]));
  let riskColumnsPref = loadRiskColumnsPref();
  let riskResizing = false;

  function sanitizeRiskColumnsPref(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const order = (Array.isArray(src.order) ? src.order : []).filter((id, i, arr) => RISK_COLUMNS_BY_ID.has(id) && arr.indexOf(id) === i);
    for (const col of RISK_COLUMNS) if (!order.includes(col.id)) order.push(col.id);
    // Colunas fixas (Chamado) sempre primeiro e sempre visiveis.
    const fixed = RISK_COLUMNS.filter((col) => col.fixed).map((col) => col.id);
    const finalOrder = [...fixed, ...order.filter((id) => !fixed.includes(id))];
    const hidden = (Array.isArray(src.hidden) ? src.hidden : []).filter((id) => RISK_COLUMNS_BY_ID.has(id) && !fixed.includes(id));
    const widths = {};
    for (const [id, w] of Object.entries(src.widths && typeof src.widths === 'object' ? src.widths : {})) {
      const n = Math.round(Number(w));
      if (RISK_COLUMNS_BY_ID.has(id) && Number.isFinite(n)) widths[id] = Math.min(RISK_COLUMN_MAX_WIDTH, Math.max(RISK_COLUMN_MIN_WIDTH, n));
    }
    return { order: finalOrder, hidden: [...new Set(hidden)], widths };
  }

  function loadRiskColumnsPref() {
    try {
      return sanitizeRiskColumnsPref(JSON.parse(localStorage.getItem(RISK_COLUMNS_KEY) || 'null'));
    } catch (_) {
      return sanitizeRiskColumnsPref(null);
    }
  }

  function saveRiskColumnsPref() {
    riskColumnsPref = sanitizeRiskColumnsPref(riskColumnsPref);
    try { localStorage.setItem(RISK_COLUMNS_KEY, JSON.stringify(riskColumnsPref)); } catch (_) { /* opcional */ }
  }

  function visibleRiskColumns() {
    return riskColumnsPref.order.filter((id) => !riskColumnsPref.hidden.includes(id)).map((id) => RISK_COLUMNS_BY_ID.get(id));
  }

  function riskColumnStyle(id) {
    const w = riskColumnsPref.widths[id];
    return w ? ` style="width:${w}px;min-width:${w}px;max-width:${w}px"` : '';
  }

  function moveRiskColumn(id, targetId, after) {
    if (!id || id === targetId || RISK_COLUMNS_BY_ID.get(id)?.fixed) return;
    const order = riskColumnsPref.order.filter((x) => x !== id);
    let idx = order.indexOf(targetId);
    if (idx < 0) return;
    if (after) idx += 1;
    order.splice(idx, 0, id);
    riskColumnsPref.order = order;
    saveRiskColumnsPref();
    renderRisk();
    renderRiskColumnsMenu();
  }

  function renderRiskColumnsMenu() {
    const list = $('risk-columns-list');
    if (!list) return;
    const movable = riskColumnsPref.order.filter((id) => !RISK_COLUMNS_BY_ID.get(id).fixed);
    list.innerHTML = riskColumnsPref.order.map((id) => {
      const col = RISK_COLUMNS_BY_ID.get(id);
      const pos = movable.indexOf(id);
      const checked = riskColumnsPref.hidden.includes(id) ? '' : ' checked';
      const lock = col.fixed ? ' disabled title="Coluna fixa"' : '';
      const upOff = col.fixed || pos <= 0 ? ' disabled' : '';
      const downOff = col.fixed || pos === movable.length - 1 ? ' disabled' : '';
      return `<li class="risk-columns-item">
        <label><input type="checkbox" data-col-toggle="${id}"${checked}${lock}> ${escapeHtml(col.title)}</label>
        <span class="risk-columns-move">
          <button type="button" data-col-move="${id}" data-dir="-1" aria-label="Mover ${escapeHtml(col.title)} para a esquerda"${upOff}>↑</button>
          <button type="button" data-col-move="${id}" data-dir="1" aria-label="Mover ${escapeHtml(col.title)} para a direita"${downOff}>↓</button>
        </span>
      </li>`;
    }).join('');
  }

  function bindRiskColumns() {
    const grid = $('risk-grid');
    const menu = $('risk-columns-menu');
    const clearDrop = () => grid.querySelectorAll('.drop-before, .drop-after').forEach((el) => el.classList.remove('drop-before', 'drop-after'));
    const dropAfter = (th, event) => {
      const rect = th.getBoundingClientRect();
      return event.clientX > rect.left + rect.width / 2;
    };

    grid.addEventListener('dragstart', (event) => {
      const th = event.target.closest?.('th[data-col-id]');
      if (!th || riskResizing) { event.preventDefault(); return; }
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', th.dataset.colId);
      th.classList.add('dragging');
    });
    grid.addEventListener('dragover', (event) => {
      const th = event.target.closest('th[data-col-id]');
      if (!th) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      clearDrop();
      const fixed = RISK_COLUMNS_BY_ID.get(th.dataset.colId)?.fixed;
      th.classList.add(fixed || dropAfter(th, event) ? 'drop-after' : 'drop-before');
    });
    grid.addEventListener('dragleave', (event) => {
      if (!grid.contains(event.relatedTarget)) clearDrop();
    });
    grid.addEventListener('drop', (event) => {
      const th = event.target.closest('th[data-col-id]');
      if (!th) return;
      event.preventDefault();
      const id = event.dataTransfer.getData('text/plain');
      const fixed = RISK_COLUMNS_BY_ID.get(th.dataset.colId)?.fixed;
      clearDrop();
      moveRiskColumn(id, th.dataset.colId, fixed || dropAfter(th, event));
    });
    grid.addEventListener('dragend', () => {
      clearDrop();
      grid.querySelectorAll('th.dragging').forEach((el) => el.classList.remove('dragging'));
    });

    // Ajuste de largura: arrasta a borda direita do cabecalho.
    grid.addEventListener('pointerdown', (event) => {
      const handle = event.target.closest('.col-resizer');
      if (!handle) return;
      event.preventDefault();
      const th = handle.closest('th');
      const id = th.dataset.colId;
      const index = Array.from(th.parentElement.children).indexOf(th) + 1;
      const startX = event.clientX;
      const startWidth = th.getBoundingClientRect().width;
      riskResizing = true;
      document.body.classList.add('col-resizing');
      const cells = () => grid.querySelectorAll(`thead th:nth-child(${index}), tbody tr:not(.group-row) > td:nth-child(${index})`);
      let width = startWidth;
      const onMove = (e) => {
        width = Math.min(RISK_COLUMN_MAX_WIDTH, Math.max(RISK_COLUMN_MIN_WIDTH, Math.round(startWidth + e.clientX - startX)));
        cells().forEach((cell) => { cell.style.width = cell.style.minWidth = cell.style.maxWidth = `${width}px`; });
      };
      const onUp = () => {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.body.classList.remove('col-resizing');
        riskResizing = false;
        if (Math.abs(width - startWidth) >= 1) {
          riskColumnsPref.widths[id] = width;
          saveRiskColumnsPref();
        }
      };
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
    });
    grid.addEventListener('dblclick', (event) => {
      const handle = event.target.closest('.col-resizer');
      if (!handle) return;
      delete riskColumnsPref.widths[handle.closest('th').dataset.colId];
      saveRiskColumnsPref();
      renderRisk();
    });

    // Menu "Colunas": mostrar/esconder, mover pelo teclado e restaurar padrao.
    menu.addEventListener('toggle', () => { if (menu.open) renderRiskColumnsMenu(); });
    $('risk-columns-list').addEventListener('change', (event) => {
      const id = event.target.dataset.colToggle;
      if (!id) return;
      const hidden = new Set(riskColumnsPref.hidden);
      if (event.target.checked) hidden.delete(id);
      else {
        hidden.add(id);
        riskColumnFilters.delete(id);
      }
      riskColumnsPref.hidden = [...hidden];
      saveRiskColumnsPref();
      renderRisk();
    });
    $('risk-columns-list').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-col-move]');
      if (!btn) return;
      const id = btn.dataset.colMove;
      const movable = riskColumnsPref.order.filter((x) => !RISK_COLUMNS_BY_ID.get(x).fixed);
      const target = movable[movable.indexOf(id) + Number(btn.dataset.dir)];
      if (!target) return;
      moveRiskColumn(id, target, Number(btn.dataset.dir) > 0);
      $('risk-columns-list').querySelector(`[data-col-move="${id}"][data-dir="${btn.dataset.dir}"]:not([disabled])`)?.focus();
    });
    $('risk-columns-reset').addEventListener('click', () => {
      riskColumnsPref = sanitizeRiskColumnsPref(null);
      saveRiskColumnsPref();
      renderRisk();
      renderRiskColumnsMenu();
      toast('Colunas restauradas ao padrão.');
    });
    document.addEventListener('click', (event) => {
      if (menu.open && !menu.contains(event.target)) menu.open = false;
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && menu.open) { menu.open = false; menu.querySelector('summary').focus(); }
    });
  }

  const ROTULOS_ROTINA = {
    'pending-evaluations': 'Avaliações pendentes',
    conversation: 'Chamados',
    risk: 'Radar de Chamados',
    news: 'Notícias',
    evidence: 'Evidências',
    trail: 'Trilha de Investigação',
    details: 'Detalhes',
    knowledge: 'Base de Conhecimento',
    logs: 'Análise de Logs',
  };

  function filaRecolhidaSalva() {
    try { return localStorage.getItem('iaservice.filaRecolhida') === '1'; } catch (_) { return false; }
  }

  let pendenciasAvaliacao = [];
  let avaliacoesParaAtualizar = [];
  let metricasAvaliacoes = null;
  let atualizacaoSelecionada = null;
  async function carregarAvaliacoesPendentes(convidar = false) {
    const token = state.token;
    const dados = await request(ext('/avaliacoes-pendentes'));
    if (token !== state.token) return;
    pendenciasAvaliacao = dados.pendencias || [];
    avaliacoesParaAtualizar = dados.paraAtualizar || [];
    metricasAvaliacoes = dados.metricas || null;
    const contador = $('pending-evaluations-count');
    if (contador) contador.textContent = pendenciasAvaliacao.length ? `(${pendenciasAvaliacao.length}${dados.limitada ? '+' : ''})` : '';
    renderizarAvaliacoesPendentes(dados);
    if (convidar && pendenciasAvaliacao.length) {
      const convite = await request(ext('/avaliacoes-pendentes/convite'), { method: 'POST' });
      if (token !== state.token || !convite.mostrar) return;
      $('pending-invite-message').textContent = `Você tem ${convite.total}${convite.limitada ? ' ou mais' : ''} avaliações que podem ajudar a melhorar a Jaade.`;
      $('pending-invite-backdrop').classList.add('ativo');
      $('pending-invite-open').focus();
    }
  }
  function renderizarAvaliacoesPendentes(dados = {}) {
    const alvo = $('pending-evaluations-content');
    if (!alvo) return;
    const m = metricasAvaliacoes;
    const explicacao = `<div class="knowledge-card"><h3>Por que avaliar?</h3><p>Sua avaliação ajuda a verificar se a base encontra casos úteis. Entre as suas ${m?.testadas || 0} soluções registradas como testadas, ${m?.funcionaram || 0} funcionaram. Isso não é certeza para um novo caso nem mede casos não avaliados. O índice de 90% ainda exige validação. A IA continua analisando os chamados.</p></div>`;
    const item = atualizacaoSelecionada || pendenciasAvaliacao[0];
    if (!item) {
      alvo.innerHTML = explicacao + `<div class="empty-block">${dados.semVinculo ? 'Seu cadastro não está vinculado ao técnico responsável na origem.' : 'Nenhuma avaliação pendente.'}</div>` + (avaliacoesParaAtualizar.length ? `<div class="knowledge-card"><h3>Resultados ainda não confirmados</h3><p>Quando o teste for concluído, atualize o resultado.</p>${avaliacoesParaAtualizar.map((x, i) => `<button type="button" class="secondary-button" data-update-pending="${i}">#${escapeHtml(x.numero)} · candidato #${escapeHtml(x.candidato.numero)}</button>`).join(' ')}</div>` : '');
      return;
    }
    const select = (id, opcoes, selecionado) => `<select id="${id}" required><option value="" ${selecionado ? '' : 'selected'} disabled>Selecione</option>${opcoes.map(([v, t]) => `<option value="${v}" ${v === selecionado ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
    alvo.innerHTML = explicacao + `
      <div class="knowledge-card"><h3>Chamado #${escapeHtml(item.numero)} · candidato #${escapeHtml(item.candidato.numero)}</h3><p>${escapeHtml(item.titulo || '')}</p><p><strong>Resposta da IA:</strong> ${escapeHtml(item.resposta || '')}</p><p><strong>Chamado anterior:</strong> ${escapeHtml(item.candidato.titulo || '')} ${escapeHtml(item.candidato.descricao || '')}</p><button class="secondary-button" type="button" data-open-pending="current">Abrir chamado</button> <button class="secondary-button" type="button" data-open-pending="candidate">Abrir histórico anterior</button></div>
      <form id="pending-evaluation-form" class="knowledge-card"><h3>Avaliar candidato</h3>
        <div class="avaliacao-criterio"><label for="pending-problema">Trata do mesmo problema?</label>${select('pending-problema', [['sim','Sim'],['parcial','Parcialmente'],['nao','Não'],['nao_sei','Não consegui avaliar']], item.avaliacao?.mesmoProblema)}</div>
        <div class="avaliacao-criterio"><label for="pending-utilidade">A solução anterior ajuda neste caso?</label>${select('pending-utilidade', [['sim','Sim'],['talvez','Talvez'],['nao','Não'],['sem_solucao','Não há solução registrada'],['nao_sei','Não consegui avaliar']], item.avaliacao?.utilidade)}</div>
        <div class="avaliacao-criterio"><label for="pending-resultado">A solução foi aplicada e funcionou neste caso?</label>${select('pending-resultado', [['sim','Sim'],['nao','Não'],['nao_testada','Ainda não testada'],['nao_sei','Não sei']], item.avaliacao?.resultado)}</div>
        <div class="avaliacao-modal-actions"><button type="submit" class="primary-button">Salvar avaliação</button></div></form>`;
  }

  function setPanel(panel) {
    if (panel !== 'conversation') detalhesTecnicos?.close(false);
    state.activePanel = panel;
    document.querySelectorAll('[data-panel-tab]').forEach((btn) => btn.classList.toggle('active', btn.dataset.panelTab === panel));
    ['conversation', 'evidence', 'knowledge', 'trail', 'details', 'risk', 'logs', 'pending-evaluations', 'news'].forEach((name) => {
      const el = $(`panel-${name}`);
      if (el) el.classList.toggle('active', name === panel);
    });
    // Radar de Chamados lista todos os chamados: cabecalho e descricao do
    // chamado selecionado nao se aplicam e so tomam espaco da grade.
    $('case-view').classList.toggle('modo-radar', panel === 'risk' || panel === 'pending-evaluations' || panel === 'news');
    $('case-view').classList.toggle('modo-logs', panel === 'logs');
    // O Radar nao depende de chamado selecionado: sem chamado aberto, mostra a
    // area do Radar no lugar do "Selecione um chamado" (antes ficava vazia).
    if (!state.selected) {
      $('case-view').hidden = panel !== 'risk' && panel !== 'logs' && panel !== 'pending-evaluations' && panel !== 'news';
      $('empty-state').hidden = panel === 'risk' || panel === 'logs' || panel === 'pending-evaluations' || panel === 'news';
    }
    // No Radar e na Analise de Logs a Fila tambem recolhe, para a tela usar a
    // largura toda (logs so dependem do chamado ja selecionado). Nao grava
    // preferencia: ao sair, volta ao que o usuario deixou salvo.
    $('radar-layout').classList.toggle('queue-collapsed', panel === 'risk' || panel === 'logs' || panel === 'news' || filaRecolhidaSalva());
    if (panel === 'risk' && $('retorno-btn')?.getAttribute('aria-expanded') === 'true') retornoPanel?.close();
    // Registrar retorno exige chamado aberto: some do menu ⋯ no Radar.
    if ($('retorno-btn')) $('retorno-btn').hidden = panel === 'risk';
    // O menu de exportar (⋯) mora no cabecalho; no Radar ele vai para a barra
    // de filtros, para continuar disponivel com o cabecalho escondido.
    const exportMenu = document.querySelector('.ia-export-menu');
    const exportHost = panel === 'risk' ? document.querySelector('.risk-toolbar') : document.querySelector('.case-actions');
    if (exportMenu && exportHost && exportMenu.parentElement !== exportHost) exportHost.append(exportMenu);
    // Pesquisar Soluções só faz sentido na tela de mensagens.
    const pesquisarBtn = $('research-btn');
    if (pesquisarBtn) pesquisarBtn.hidden = panel !== 'conversation';
    const rotuloEl = $('routine-title');
    if (rotuloEl) {
      const rotulo = ROTULOS_ROTINA[panel] || '';
      rotuloEl.textContent = rotulo;
      rotuloEl.hidden = !rotulo || panel === 'conversation';
    }
    if (panel === 'risk') loadRisk();
    if (panel === 'news') noticiasChat.carregar();
    if (panel === 'logs') analiseLogs?.abrir();
    if (panel === 'knowledge') {
      renderKnowledge();
      carregarPesquisaConhecimento();
    }
    if (panel === 'pending-evaluations') carregarAvaliacoesPendentes().catch(err => { $('pending-evaluations-content').textContent = `Não foi possível carregar as avaliações: ${err.message}`; });
    if (panel === 'trail') renderTrail();
    enviarPresenca();
  }

  function setMobileTarget(target) {
    state.mobileTarget = target;
    const layout = $('radar-layout');
    layout.classList.remove('mobile-queue', 'mobile-conversation', 'mobile-more');
    layout.classList.add(`mobile-${target}`);
    document.querySelectorAll('.mobile-nav button').forEach((b) => b.classList.toggle('active', b.dataset.mobileTarget === target));
    if (target === 'conversation') setPanel('conversation');
    if (target === 'more' && state.activePanel === 'conversation') setPanel('details');
  }

  function renderPendingFiles() {
    const el = $('pending-files');
    el.classList.toggle('active', state.pendingFiles.length > 0);
    el.textContent = state.pendingFiles.map((f) => f.name).join(', ');
  }

  function setupAutoRefresh() {
    clearInterval(state.autoTimer);
    clearInterval(state.countdownTimer);
    const seconds = Number($('auto-refresh-select').value || 0);
    const countdownEl = $('refresh-countdown');
    if (!seconds) {
      countdownEl.hidden = true;
      return;
    }
    state.nextRefreshAt = Date.now() + seconds * 1000;
    countdownEl.hidden = false;
    renderCountdown();
    state.countdownTimer = setInterval(renderCountdown, 1000);
    state.autoTimer = setInterval(() => {
      loadQueue().catch(() => null);
      if (state.activePanel === 'risk') loadRisk().catch(() => null);
      state.nextRefreshAt = Date.now() + seconds * 1000;
    }, seconds * 1000);
  }

  // Monitor de Acessos (2026-10): sinal de presença a cada 30s, só com a aba
  // visível. Leva apenas tela, ação e o id do chamado aberto (o número é
  // resolvido no servidor) — nunca texto digitado pelo consultor. Falha de
  // rede é silenciosa: o sinal nunca pode atrapalhar o uso do chat.
  function presencaAtual() {
    if (state.activePanel === 'risk') return { tela: 'Radar J2A', acao: 'Radar de Chamados (visão de risco)', chamadoId: null };
    if (state.selected) {
      const painel = ROTULOS_ROTINA[state.activePanel] || 'Conversa';
      const rotulo = state.activePanel === 'conversation' ? 'Conversa com a IA' : painel;
      return { tela: 'Radar J2A', acao: state.somenteLeitura ? `${rotulo} · somente leitura` : rotulo, chamadoId: state.selected.id };
    }
    return { tela: 'Radar J2A', acao: `Fila pessoal · filtro ${state.queueFilter}`, chamadoId: null };
  }

  function enviarPresenca() {
    if (!state.token || document.hidden) return;
    fetch(ext('/presenca'), {
      method: 'POST',
      cache: 'no-store',
      headers: apiHeaders(),
      body: JSON.stringify({ ...presencaAtual(), visivel: true }),
    }).catch(() => null);
  }

  function iniciarPresenca() {
    clearInterval(state.presencaTimer);
    enviarPresenca();
    verificarVersaoServidor();
    state.presencaTimer = setInterval(() => { enviarPresenca(); verificarVersaoServidor(); }, 30 * 1000);
  }

  // Limpa a sessão SÓ no navegador e volta ao login (Sair, ou sessão derrubada
  // pelo administrador no Monitor de Acessos).
  function encerrarSessaoLocal(mensagem) {
    localStorage.removeItem(TOKEN_KEY);
    state.token = '';
    clearInterval(state.autoTimer);
    clearInterval(state.countdownTimer);
    clearInterval(state.presencaTimer);
    _resetEstadoDoChat();
    showAccess(mensagem);
  }

  // Aba aberta ANTES de uma atualização do servidor continua rodando o código
  // antigo (caso real 2026-10: "Sair" de uma aba antiga não encerrava a sessão
  // e o Monitor seguia mostrando a pessoa). Quando a versão do servidor muda,
  // recarrega sozinho — mas nunca no meio de algo: texto digitado, análise da
  // IA em andamento ou aba em segundo plano (espera o próximo ciclo).
  function verificarVersaoServidor() {
    fetch('/api/version', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        const v = body?.v;
        if (!v) return;
        if (!state.versaoServidor) { state.versaoServidor = v; return; }
        if (v === state.versaoServidor) return;
        const editando = [...document.querySelectorAll('textarea, input[type="text"], input[type="search"]')]
          .some((el) => el.value && el.value.trim() && el.offsetParent !== null);
        if (document.hidden || editando || state.processing.size) return;
        location.reload();
      })
      .catch(() => null);
  }

  function renderCountdown() {
    const countdownEl = $('refresh-countdown');
    if (!countdownEl || countdownEl.hidden) return;
    const remaining = Math.max(0, Math.round((state.nextRefreshAt - Date.now()) / 1000));
    const mm = Math.floor(remaining / 60);
    const ss = remaining % 60;
    countdownEl.textContent = mm > 0 ? `${mm}m ${String(ss).padStart(2, '0')}s` : `${ss}s`;
  }

  // Aba deixada aberta enquanto os dados mudaram em outro lugar (ex. "Pesquisas
  // e Dossies da IA" na Base Historica): ao voltar para a aba, rebusca a
  // conversa do chamado aberto no servidor em vez de manter o que estava na
  // tela. Nao roda enquanto aquele atendimento esta pesquisando (nao
  // interfere na deteccao de resposta nova de pollMessages).
  async function sincronizarChatAtivo() {
    const atendimentoId = state.atendimentoId;
    if (!atendimentoId || !state.selected || !state.token) return;
    if (state.processing.has(atendimentoId)) return;
    try {
      const mensagens = await request(ext(`/atendimentos/${encodeURIComponent(atendimentoId)}/mensagens`));
      if (atendimentoId !== state.atendimentoId || state.processing.has(atendimentoId)) return;
      state.messages = mensagens;
      await Promise.allSettled([loadLocalAttachments(), loadDossier(), loadInvestigations(), loadTrilha()]);
      if (atendimentoId !== state.atendimentoId) return;
      renderAllCaseData();
    } catch (_) {
      // Falha ao atualizar nunca derruba a tela: mantem o que ja estava exibido.
    }
  }

  function bindEvents() {
    const fecharConvite = () => $('pending-invite-backdrop').classList.remove('ativo');
    $('pending-invite-close').addEventListener('click', fecharConvite);
    $('pending-invite-later').addEventListener('click', fecharConvite);
    $('pending-invite-open').addEventListener('click', () => { fecharConvite(); setPanel('pending-evaluations'); setMobileTarget('more'); });
    $('pending-evaluations-content').addEventListener('submit', async event => {
      if (event.target.id !== 'pending-evaluation-form') return;
      event.preventDefault();
      const item = atualizacaoSelecionada || pendenciasAvaliacao[0];
      if (!item) return;
      const botao = event.target.querySelector('button[type="submit"]');
      botao.disabled = true;
      try {
        await request(ext('/avaliacoes-pendentes'), { method: 'POST', body: JSON.stringify({ mensagemId: item.mensagemId, candidatoId: item.candidato.id,
          mesmoProblema: $('pending-problema').value, utilidade: $('pending-utilidade').value, resultado: $('pending-resultado').value }) });
        toast('Avaliação registrada.');
        atualizacaoSelecionada = null;
        await carregarAvaliacoesPendentes();
      } catch (err) { toast(`Não foi possível salvar a avaliação: ${err.message}`); botao.disabled = false; }
    });
    $('pending-evaluations-content').addEventListener('click', async event => {
      const atualizar = event.target.closest('[data-update-pending]');
      if (atualizar) { atualizacaoSelecionada = avaliacoesParaAtualizar[Number(atualizar.dataset.updatePending)] || null; renderizarAvaliacoesPendentes(); return; }
      const btn = event.target.closest('[data-open-pending]');
      const item = atualizacaoSelecionada || pendenciasAvaliacao[0];
      if (!btn || !item) return;
      const ticket = btn.dataset.openPending === 'candidate' ? item.candidato : { id: item.chamadoId, numero: item.numero, titulo: item.titulo };
      state.relatedById = state.relatedById || new Map();
      state.relatedById.set(String(ticket.id), ticket);
      try {
        await selectTicket(ticket.id);
        if (btn.dataset.openPending === 'candidate' && String(state.selected?.id) === String(ticket.id)) {
          state.retornoBase = { id: item.chamadoId, numero: item.numero, titulo: item.titulo };
          $('voltar-chamado-base').hidden = false;
        }
      } catch (err) { toast(`Não foi possível abrir o chamado: ${err.message}`); }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') sincronizarChatAtivo();
    });
    $('phone-form').addEventListener('submit', startLogin);
    $('code-form').addEventListener('submit', verifyLogin);
    $('back-to-phone-btn').addEventListener('click', () => {
      state.challengeId = '';
      codeInputs().forEach((input) => { input.value = ''; });
      syncHiddenCode();
      setAccessStep('phone');
    });
    $('back-company-btn').addEventListener('click', () => {
      state.challengeId = '';
      state.phone = '';
      codeInputs().forEach((input) => { input.value = ''; });
      syncHiddenCode();
      setAccessStep('phone');
    });
    $('phone-input').addEventListener('input', () => {
      const input = $('phone-input');
      const digitIndex = digitCountBeforeCaret(input.value, input.selectionStart);
      input.value = formatPhone(input.value);
      const pos = caretAfterDigitIndex(input.value, digitIndex);
      try { input.setSelectionRange(pos, pos); } catch (_) {}
    });
    codeInputs().forEach((input, idx, inputs) => {
      input.addEventListener('input', () => {
        input.value = digits(input.value).slice(0, 1);
        syncHiddenCode();
        if (input.value && idx < inputs.length - 1) inputs[idx + 1].focus();
        if (codeValue().length === 6) $('verify-code-btn').focus();
      });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Backspace' && !input.value && idx > 0) inputs[idx - 1].focus();
        if (event.key === 'ArrowLeft' && idx > 0) inputs[idx - 1].focus();
        if (event.key === 'ArrowRight' && idx < inputs.length - 1) inputs[idx + 1].focus();
        if (event.key === 'Enter') $('verify-code-btn').click();
      });
      input.addEventListener('paste', (event) => {
        event.preventDefault();
        const chars = digits(event.clipboardData.getData('text')).slice(0, 6).split('');
        inputs.forEach((el, i) => { el.value = chars[i] || ''; });
        syncHiddenCode();
        inputs[Math.min(chars.length, inputs.length - 1)]?.focus();
      });
    });
    $('company-list').addEventListener('click', chooseCompany);
    $('logout-btn').addEventListener('click', () => {
      // Encerra a sessão também no servidor (antes só apagava o token local e
      // a sessão seguia válida por até 8h). keepalive: conclui mesmo se a aba
      // for fechada logo em seguida.
      if (state.token) {
        fetch(ext('/sessao/encerrar'), { method: 'POST', keepalive: true, headers: apiHeaders() }).catch(() => null);
      }
      encerrarSessaoLocal('Sessao encerrada.');
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) enviarPresenca();
    });
    // Aba fechada/recarregada: avisa o Monitor de Acessos na hora, sem esperar
    // o ciclo de 2 min. Recarregar manda um sinal novo logo em seguida.
    window.addEventListener('pagehide', () => {
      if (!state.token) return;
      fetch(ext('/presenca/saindo'), { method: 'POST', keepalive: true, headers: apiHeaders() }).catch(() => null);
    });
    $('theme-switch').addEventListener('click', (event) => {
      if (event.target.closest('#theme-toggle')) {
        setThemeMenu($('theme-menu').hidden);
        return;
      }
      const btn = event.target.closest('[data-theme-option]');
      if (btn) {
        applyTheme(btn.dataset.themeOption);
        setThemeMenu(false);
      }
    });
    document.querySelectorAll('.topbar-menu').forEach((menu) => {
      menu.addEventListener('toggle', () => {
        if (menu.open) closeTopbarMenus(menu);
      });
    });
    document.addEventListener('click', (event) => {
      if (!event.target.closest('.topbar-menu')) closeTopbarMenus();
      if (!event.target.closest('#theme-switch')) setThemeMenu(false);
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeTopbarMenus();
    });
    $('refresh-queue-btn').addEventListener('click', () => {
      loadQueue({ forceSync: true });
      const seconds = Number($('auto-refresh-select').value || 0);
      if (seconds) state.nextRefreshAt = Date.now() + seconds * 1000;
    });
    $('queue-search').addEventListener('input', renderQueue);
    $('queue-waiting-filter').addEventListener('change', () => {
      state.queueWaiting = $('queue-waiting-filter').value;
      renderQueue();
    });
    document.querySelectorAll('[data-queue-filter]').forEach((btn) => btn.addEventListener('click', () => {
      state.queueFilter = btn.dataset.queueFilter;
      document.querySelectorAll('[data-queue-filter]').forEach((b) => b.classList.toggle('active', b === btn));
      loadQueue();
    }));
    $('auto-refresh-select').addEventListener('change', () => {
      setupAutoRefresh();
      saveAutoRefreshConfig();
    });
    $('pre-analysis-toggle').addEventListener('change', () => savePreferences());
    $('pre-analysis-padrao-btn').addEventListener('click', () => savePreferences(null));
    $('queue-list').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-ticket-id]');
      if (btn) selectTicket(btn.dataset.ticketId);
    });
    $('risk-grid').addEventListener('click', (event) => {
      const open = event.target.closest('[data-open-url]');
      if (open) return openAttachment(open.dataset.openUrl);
      const group = event.target.closest('[data-group-toggle]');
      if (group) return toggleRiskGroup(group.dataset.groupToggle);
      const btn = event.target.closest('[data-ticket-id]');
      if (btn) selectTicket(btn.dataset.ticketId);
    });
    $('risk-groups-toggle').addEventListener('click', (event) => toggleAllRiskGroups(event.currentTarget.dataset.action));
    window.IaServiceGrade?.telaCheia($('risk-grid-wrap'), $('risk-grid-tela-cheia'));
    window.IaServiceGrade?.painel({
      grade: $('risk-grid-wrap'), barra: $('risk-grid-barra'), selecionados: riskGroupFields,
      campos: [['consultor', 'Consultor'], ...RISK_COLUMNS.map((col) => [col.id, col.title])],
      aplicar: (campos) => { riskGroupFields = campos; renderRisk(); },
    });
    bindRiskColumns();
    $('evidence-content').addEventListener('click', (event) => {
      const open = event.target.closest('[data-open-url]');
      if (open) openAttachment(open.dataset.openUrl);
    });
    const abrirRelacionado = (event) => {
      if (event.target.closest('a, [data-open-url]')) return;
      const card = event.target.closest('[data-related-id]');
      if (card?.dataset.relatedId) selectTicket(card.dataset.relatedId, { aPartirBase: true });
    };
    $('knowledge-content').addEventListener('click', (event) => {
      if (event.target.closest('[data-repetir-pesquisa-conhecimento]')) {
        invalidarPesquisaConhecimento();
        carregarPesquisaConhecimento();
        return;
      }
      abrirRelacionado(event);
    });
    $('knowledge-content').addEventListener('keydown', (event) => {
      if (!event.target.matches('[data-related-id]') || (event.key !== 'Enter' && event.key !== ' ')) return;
      event.preventDefault();
      abrirRelacionado(event);
    });
    $('voltar-chamado-base').addEventListener('click', () => { if (state.retornoBase) selectTicket(state.retornoBase.id, { retorno: true }); });
    $('trail-content').addEventListener('click', (event) => {
      const execToggle = event.target.closest('[data-trail-toggle]');
      if (execToggle) {
        const id = execToggle.dataset.trailToggle;
        if (state.trilhaExpandida.has(id)) state.trilhaExpandida.delete(id);
        else state.trilhaExpandida.add(id);
        renderTrail();
        return;
      }
      const stepToggle = event.target.closest('[data-trail-step-toggle]');
      if (stepToggle) {
        const body = stepToggle.closest('.trail-step').querySelector('.trail-step-details');
        if (body) body.hidden = !body.hidden;
        return;
      }
      const open = event.target.closest('[data-open-url]');
      if (open) openAttachment(open.dataset.openUrl);
    });
    document.querySelectorAll('[data-panel-tab]').forEach((btn) => btn.addEventListener('click', () => {
      setPanel(btn.dataset.panelTab);
      closeTopbarMenus();
      if (btn.dataset.panelTab === 'logs' || btn.dataset.panelTab === 'news') setMobileTarget('more');
      else if (state.selected && state.mobileTarget === 'queue') setMobileTarget('conversation');
    }));
    document.querySelectorAll('[data-knowledge-tab]').forEach((btn) => btn.addEventListener('click', () => {
      state.knowledgeTab = btn.dataset.knowledgeTab;
      document.querySelectorAll('[data-knowledge-tab]').forEach((b) => b.classList.toggle('active', b === btn));
      renderKnowledge();
      carregarPesquisaConhecimento();
    }));
    document.querySelectorAll('[data-risk-filter]').forEach((btn) => btn.addEventListener('click', () => {
      state.riskFilter = btn.dataset.riskFilter;
      document.querySelectorAll('[data-risk-filter]').forEach((b) => b.classList.toggle('active', b === btn));
      loadRisk();
    }));
    $('risk-grid').addEventListener('input', (event) => {
      const campo = event.target.dataset.filtroRisco;
      if (!campo) return;
      const termo = event.target.value.trim().toLocaleLowerCase('pt-BR');
      if (termo) riskColumnFilters.set(campo, termo); else riskColumnFilters.delete(campo);
      renderRisk();
    });
    $('risk-consultants').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-consultant-id]');
      if (!btn) return;
      state.riskConsultant = btn.dataset.consultantId;
      renderRisk();
    });
    $('toggle-risk-consultants').addEventListener('click', (event) => {
      const collapsed = $('risk-layout').classList.toggle('consultants-collapsed');
      const btn = event.currentTarget;
      btn.textContent = collapsed ? '⇥' : '⇤';
      btn.title = collapsed ? 'Expandir lista de consultores' : 'Recolher lista de consultores';
      btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    });
    // Fila recolhivel (desktop): espelha o recolher do painel direito; a escolha fica salva.
    const aplicarFilaRecolhida = (recolhida) => {
      $('radar-layout').classList.toggle('queue-collapsed', recolhida);
      try { localStorage.setItem('iaservice.filaRecolhida', recolhida ? '1' : '0'); } catch (_) { /* opcional */ }
    };
    if (filaRecolhidaSalva()) $('radar-layout').classList.add('queue-collapsed');
    $('toggle-queue-btn').addEventListener('click', () => aplicarFilaRecolhida(true));
    $('queue-reopen-rail').addEventListener('click', () => aplicarFilaRecolhida(false));
    $('description-toggle').addEventListener('click', () => $('case-description').classList.toggle('collapsed'));
    $('toggle-header-btn').addEventListener('click', () => {
      const collapsed = $('case-header').classList.toggle('collapsed');
      $('case-view').classList.toggle('header-collapsed', collapsed);
      $('toggle-header-btn').classList.toggle('collapsed', collapsed);
      $('toggle-header-btn').title = collapsed ? 'Mostrar detalhes do chamado' : 'Ocultar detalhes do chamado';
    });
    $('research-btn').addEventListener('click', researchSolutions);
    $('composer-research-btn').addEventListener('click', researchSolutions);
    $('composer').addEventListener('submit', sendMessage);
    $('message-input').addEventListener('input', ajustarAlturaMensagem);
    $('message-input').addEventListener('input', atualizarDicaPesquisar);
    $('message-input').placeholder = placeholderMensagem();
    atualizarDicaPesquisar();
    window.addEventListener('resize', ajustarAlturaMensagem);
    window.addEventListener('iaservice:viewportchange', ajustarAlturaMensagem);
    $('file-input').addEventListener('change', (event) => {
      state.pendingFiles = [...event.target.files];
      renderPendingFiles();
    });
    document.querySelectorAll('.mobile-nav button').forEach((btn) => btn.addEventListener('click', () => setMobileTarget(btn.dataset.mobileTarget)));

    // Avaliacao Humana -- delegacao de clique dentro do chat (botao
    // "Avaliar investigação"/"editar" e reconstruido a cada renderMessages,
    // mesmo padrao ja usado para data-ticket-id/data-open-url).
    $('messages').addEventListener('click', (event) => {
      if (tratarCliqueAnexo(event)) return;
      const menuTrigger = event.target.closest('[data-menu-msg]');
      if (menuTrigger) { event.stopPropagation(); abrirMenuMensagem(menuTrigger); return; }
      const tentarAbrir = event.target.closest('[data-tentar-abrir]');
      if (tentarAbrir) { selectTicket(tentarAbrir.dataset.tentarAbrir); return; }
      const btn = event.target.closest('[data-avaliacao-abrir]');
      if (btn) abrirModalAvaliacao(btn.dataset.avaliacaoAbrir);
    });
    // Menu da mensagem fecha ao clicar fora, Esc, rolar o chat ou redimensionar.
    document.addEventListener('click', (event) => {
      if (state.menuMensagemId && !event.target.closest('#message-context-menu, [data-menu-msg]')) fecharMenuMensagem();
    });
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape') fecharMenuMensagem(); });
    $('messages').addEventListener('scroll', fecharMenuMensagem, { passive: true });
    window.addEventListener('resize', fecharMenuMensagem);
    $('avaliacao-modal-backdrop').addEventListener('click', (event) => {
      if (event.target === event.currentTarget) fecharModalAvaliacao();
    });
    $('avaliacao-modal-close').addEventListener('click', fecharModalAvaliacao);
    $('avaliacao-modal-cancelar').addEventListener('click', fecharModalAvaliacao);
    $('avaliacao-modal-salvar').addEventListener('click', salvarAvaliacaoInvestigacao);

    $('anexos-aviso-ia').addEventListener('click', (event) => {
      if (!event.target.closest('[data-verificar-anexos]') || !state.selected) return;
      state.softAttachmentsErro = null;
      state.softAttachmentsCarregando = true;
      renderBotaoAnexosChamado();
      renderAvisoAnexos();
      loadSoftAttachments(state.selected.id);
    });
    $('anexos-chamado-btn').addEventListener('click', abrirAnexosDoChamado);
    $('anexos-modal-close').addEventListener('click', fecharModalAnexos);
    $('anexos-modal-backdrop').addEventListener('click', (event) => {
      if (event.target === event.currentTarget) { fecharModalAnexos(); return; }
      tratarCliqueAnexo(event);
    });
    $('anexo-visualizador-fechar').addEventListener('click', fecharVisualizadorAnexo);
    $('anexo-visualizador-baixar').addEventListener('click', baixarImagemDoVisualizador);
    $('anexo-visualizador-area').addEventListener('click', (event) => {
      if (event.target === event.currentTarget) fecharVisualizadorAnexo();
    });
    // Esc fecha uma camada por vez: primeiro o visualizador, depois o modal.
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (state.visualizadorUrl) fecharVisualizadorAnexo();
      else fecharModalAnexos();
    });
  }

  async function openAttachment(url, nomeDownload = null) {
    try {
      const res = await fetch(url, { headers: apiHeaders(false), signal: AbortSignal.timeout(ARQUIVO_TEMPO_MAX_MS) });
      const body = res.ok ? null : await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || `Erro ${res.status}`);
      const blobUrl = URL.createObjectURL(await res.blob());
      if (nomeDownload) {
        const a = document.createElement('a');
        a.href = blobUrl; a.download = nomeDownload;
        document.body.append(a); a.click(); a.remove();
      } else window.open(blobUrl, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
    } catch (err) {
      toast(`Nao foi possivel abrir o anexo: ${mensagemDeErro(err)}`);
    }
  }

  async function carregarIdentidadeDoLink() {
    const partes = location.pathname.split('/').filter(Boolean);
    const apelido = partes[0] === 'iaservice' ? partes[1] : null;
    if (!apelido) return;
    try {
      const response = await fetch(`/api/ia-service-publico/empresa-por-apelido/${encodeURIComponent(apelido)}`, { cache: 'no-store' });
      if (!response.ok) return;
      const info = await response.json();
      if (info.nome) $('access-company-name').textContent = info.nome;
      if (info.logoUrl) {
        const url = new URL(info.logoUrl, location.origin);
        // Em HTTPS, usa o proxy para logos locais salvos com o endereço HTTP antigo.
        if (location.protocol === 'https:' && url.protocol === 'http:' && url.pathname.startsWith('/uploads/')) {
          url.protocol = location.protocol;
          url.host = location.host;
          url.port = location.port;
        }
        if (!['http:', 'https:'].includes(url.protocol) || (location.protocol === 'https:' && url.protocol === 'http:')) return;
        const img = document.createElement('img');
        img.src = url.href;
        img.alt = info.nome || 'Logomarca da empresa';
        img.onload = () => $('access-brand-mark').replaceChildren(img);
      }
    } catch (_) { /* Identidade visual opcional; nunca interfere no login. */ }
  }

  function init() {
    carregarIdentidadeDoLink();
    // Chat interno da equipe (2026-10): botão "Mensagens" no topo, ao lado da Ajuda.
    if (window.IaChatInterno) {
      chatInterno = window.IaChatInterno.mount({
        anchor: document.querySelector('#radar-screen .topbar-actions'),
        getToken: () => state.token,
        request,
        ext,
        onSessaoEncerrada: (mensagem) => encerrarSessaoLocal(mensagem),
      });
    }
    retornoPanel = window.IaRetornoSoftExpert.mount({
      button: $('retorno-btn'),
      alignTo: () => $('case-view'),
      getContext: () => ({ scopeKey: state.token, chamadoId: state.selected?.id, numero: state.selected?.numero, readonly: state.somenteLeitura }),
      request: async (context, options) => {
        const suffix = options.consultaChave ? `/por-chave/${encodeURIComponent(options.consultaChave)}` : '';
        const response = await fetch(ext(`/radar/chamados/${encodeURIComponent(context.chamadoId)}/retorno${suffix}`), {
          ...options, cache: 'no-store', headers: apiHeaders(false),
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw Object.assign(new Error(body.error || 'Não foi possível preparar o retorno.'), { status: response.status });
        return body;
      },
      onSuccess: async () => { await Promise.allSettled([loadMessages(), loadSoftAttachments(state.selected.id)]); },
    });
    detalhesTecnicos = window.IaDetalhesTecnicos.mount({
      getContext: () => state.atendimentoId ? `${state.token}:${state.atendimentoId}` : null,
      getMessage: id => state.messages.find(m => String(m.id) === String(id) && (!m.atendimentoId || String(m.atendimentoId) === String(state.atendimentoId))),
      alignTo: () => $('case-view'),
      onOpen: () => { retornoPanel.close(); return $('retorno-btn').getAttribute('aria-expanded') !== 'true'; },
    });
    $('retorno-btn').addEventListener('click', () => detalhesTecnicos.close(false), true);
    applyTheme(localStorage.getItem(THEME_KEY) || 'system');
  window.IaTabExport.mount(document.querySelector('.case-actions'), () => ({
    element: $(`panel-${state.activePanel}`),
    title: ROTULOS_ROTINA[state.activePanel],
    context: state.activePanel === 'risk' ? '' : [ $('case-number').textContent, $('case-title').textContent ].join(' — '),
  }), { itens: [$('retorno-btn')], icones: true });
  analiseLogs = new window.AnaliseLogs({
    abrirPainel: () => { setPanel('logs'); setMobileTarget('more'); },
    contexto: () => ({ chamadoId: state.selected?.id, empresa: state.token }),
    url: caminho => '/api/ia-service-externo' + caminho,
    headers: () => apiHeaders(false),
  });
  bindEvents();
    bootRadar();
  }

  init();
})();
