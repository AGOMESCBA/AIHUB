// ── Tema claro/escuro — restrito aos modulos habilitados abaixo ────────────
// Aplicado o mais cedo possivel dentro deste script (fora de qualquer
// await/fetch) para MINIMIZAR o flash de tela clara antes do dark aplicar.
// LIMITACAO CONHECIDA E ACEITA: auth.js e' carregado no fim do <body> em
// todas as telas (nao no <head>), entao o flash nao e' 100% eliminado — o
// CSS/HTML ja pintou em modo claro antes deste script rodar. Eliminar de
// vez exigiria um script inline no <head> de cada tela; decisao deliberada
// de nao fazer isso agora por simplicidade e menor superficie de erro (ver
// historico de bugs desta sessao ao editar varios HTMLs parecidos).
//
// Cada zona tem preferencia INDEPENDENTE das outras (decisao explicita do
// usuario — nao e' o mesmo interruptor): escolher dark num modulo nao afeta
// os demais. Modulos ainda fora desta lista (IA Recruit, IA Administracao)
// continuam sempre no tema claro, sem toggle — para habilitar, e' so
// adicionar uma nova zona aqui (o CSS compartilhado ja suporta).
const _ZONAS_TEMA = [
  { chave: 'iac_theme',     dentro: () => location.pathname.includes('/app/ia-command/') },
  { chave: 'mc_theme',      dentro: () => location.pathname.includes('/app/master-crypto/') },
  { chave: 'ias_theme',     dentro: () => location.pathname.includes('/app/ia-service/') },
  { chave: 'launcher_theme', dentro: () => location.pathname === '/iahub.html' || location.pathname.endsWith('/iahub.html') },
];
function _zonaTemaAtual() {
  return _ZONAS_TEMA.find(z => z.dentro()) || null;
}
(function _aplicarTemaAntesDoPaint() {
  const zona = _zonaTemaAtual();
  if (!zona) return;
  try {
    const tema = localStorage.getItem(zona.chave);
    if (tema === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
  } catch (_) { /* localStorage indisponivel (modo privado restrito) — segue sem tema salvo */ }
})();

function _injetarThemeToggle() {
  const zona = _zonaTemaAtual();
  if (!zona) return;
  const topbar = document.querySelector('.topbar');
  if (!topbar || document.getElementById('_theme-toggle-btn')) return;

  const btn = document.createElement('button');
  btn.id = '_theme-toggle-btn';
  btn.type = 'button';
  btn.className = 'theme-toggle-btn';
  btn.title = 'Alternar tema claro/escuro';
  btn.innerHTML = `
    <svg class="icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
    <svg class="icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>
  `;
  btn.addEventListener('click', () => {
    const escuroAgora = document.documentElement.getAttribute('data-theme') === 'dark';
    const novoTema = escuroAgora ? 'light' : 'dark';
    if (escuroAgora) document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', 'dark');
    try { localStorage.setItem(zona.chave, novoTema); } catch (_) {}
    _propagarTemaParaIframes(novoTema);
  });
  // Anexa no MESMO container onde o badge de empresa realmente cai
  // (ver _injetarEmpresaTopbar: slot .topbar-company-slot > .topbar-actions
  // > .topbar, nessa ordem de preferencia). No launcher, o slot tem
  // `display:contents`, entao seus filhos contam como irmaos flex de
  // .topbar-actions (onde fica o botao Sair) — se o toggle fosse anexado
  // direto em .topbar (fora desse container), o `order` CSS nao teria
  // efeito nenhum sobre a posicao relativa ao badge, pois `order` so
  // compara irmaos do MESMO pai flex. A posicao final (toggle sempre antes
  // do badge) e' garantida por `.theme-toggle-btn { order: -1 }` em
  // iahub.css, já que o badge e anexado de forma assincrona
  // (_injetarEmpresaTopbar faz fetch antes de anexar).
  const target = topbar.querySelector('.topbar-company-slot')
    || topbar.querySelector('.topbar-actions')
    || topbar;
  target.appendChild(btn);
}

// Propaga a troca de tema para iframes de rotinas já abertas no shell MDI
// (apps/IA Command/frontend/shell.html carrega cada rotina num <iframe>
// dentro de #mdi-content). Sem isso, uma rotina aberta antes da troca so'
// atualiza o tema se for fechada e reaberta (le' o localStorage so' no load).
// Mesma origem sempre (todas as paginas do IA Command sao do proprio
// dominio), entao acesso direto a contentDocument e' seguro, sem precisar
// de postMessage.
function _propagarTemaParaIframes(novoTema) {
  document.querySelectorAll('#mdi-content iframe').forEach((f) => {
    try {
      const doc = f.contentDocument;
      if (!doc) return;
      if (novoTema === 'dark') doc.documentElement.setAttribute('data-theme', 'dark');
      else doc.documentElement.removeAttribute('data-theme');
    } catch (_) { /* iframe de outra origem (nao deveria ocorrer aqui) — ignora */ }
  });
}

// Sinal de pronto: resolve quando window._iahubEmpresa estiver disponível
let _authReadyResolve;
window._iahubAuthReady = new Promise(r => { _authReadyResolve = r; });

// Sinal de rotinas: resolve quando window._iahubRotinas estiver disponível
// null = admin (sem filtro) | [] = sem acesso | [...ids] = rotinas permitidas
let _rotinasResolve;
window._iahubRotinasReady = new Promise(r => { _rotinasResolve = r; });

const _IAHUB_BROWSER_SESSION_KEY = 'iahub_browser_session_active';

// Páginas de monitor que ficam abertas continuamente (TVs, painéis) — usam localStorage
// para persistir a flag de sessão entre reinicializações do browser.
const _PAGINAS_MONITOR_PERSISTENTE = [
  '/app/ia-command/monitor.html',
  '/monitor.html',
  '/monitor-email.html',
  '/monitores.html',
];
function _paginaMonitorPersistente() {
  return _PAGINAS_MONITOR_PERSISTENTE.some(
    p => location.pathname === p || location.pathname.endsWith(p)
  );
}
function _sessionStorage() {
  return _paginaMonitorPersistente() ? localStorage : sessionStorage;
}

// Páginas que não exigem empresa selecionada nem verificação de rotina
const _PAGINAS_LIVRES = [
  '/login.html', '/selecionar-empresa.html',
  '/empresas.html', '/usuarios.html', '/seguranca.html',
];

// Páginas estruturais: carregam empresa+rotinas normalmente, mas não têm rotina própria para verificar
const _PAGINAS_ESTRUTURAIS = ['/iahub.html', '/shell.html', '/administracao.html'];
function _paginaEstrutural() {
  return _PAGINAS_ESTRUTURAIS.some(p => location.pathname === p || location.pathname.endsWith(p));
}

// Mapa página → id da rotina (deve espelhar os ids do sidebar.js)
const _PAGINA_ROTINA = {
  // ── IA Command (entradas completas antes dos curtos para evitar endsWith falso-positivo)
  '/app/ia-command/dashboard.html':       'iac-dashboard',
  '/app/ia-command/whatsapp-services.html': 'iac-whatsapp-services',
  '/app/ia-command/monitor.html':          'iac-monitor-whatsapp',
  '/app/ia-command/config-conexoes.html':       'iac-config-conexoes',
  '/app/ia-command/config-conexao-form.html':  'iac-config-conexoes',
  '/app/ia-command/config-ia.html':            'iac-config-ia',
  '/app/ia-command/admin-modulos.html':        'iac-admin-modulos',
  '/app/ia-command/admin-modulo-form.html':    'iac-admin-modulos',
  '/app/ia-command/admin-intencoes.html':      'iac-admin-intencoes',
  '/app/ia-command/admin-intencao-form.html':  'iac-admin-intencoes',
  '/app/ia-command/admin-datasets.html':       'iac-admin-datasets',
  '/app/ia-command/admin-dataset-form.html':   'iac-admin-datasets',
  '/app/ia-command/migrar-dados.html':         'iac-migrar-dados',
  '/app/ia-command/admin-execucoes.html':      'iac-admin-execucoes',
  '/app/ia-command/admin-consumo-ia.html':     'iac-admin-execucoes',
  '/app/ia-command/admin-auditoria.html':      'iac-admin-auditoria',
  '/app/ia-command/admin-interpretacoes.html':    'iac-admin-auditoria',
  '/app/ia-command/admin-interpretacoes-v2.html': 'iac-admin-auditoria',
  '/app/ia-command/admin-interpretacoes-old.html': 'iac-admin-auditoria',
  '/app/ia-command/admin-nlsql-backfill.html':    'iac-admin-auditoria',
  '/app/ia-command/admin-nlsql-calibracao.html':  'iac-admin-auditoria',
  '/app/ia-command/admin-nlsql-embeddings.html':  'iac-admin-auditoria',
  '/app/ia-command/admin-nlsql-politicas.html':   'iac-admin-auditoria',
  '/app/ia-command/admin-nlsql-saude.html':       'iac-admin-auditoria',
  '/app/ia-command/admin-nlsql-shadow.html':      'iac-admin-auditoria',
  '/app/ia-command/admin-spec-feedback.html':     'iac-admin-spec-feedback',
  '/app/ia-command/admin-glossario.html':         'iac-admin-glossario',
  '/app/ia-command/admin-logs-consultas.html':    'iac-admin-logs-consultas',
  '/app/ia-command/console-servidor.html':     'iac-console-servidor',
  '/app/ia-command/admin-sinonimos.html':      'iac-admin-sinonimos',
  '/app/ia-command/admin-normalizacao.html':   'iac-admin-normalizacao',
  '/app/ia-command/admin-dialogos.html':       'iac-admin-dialogos',
  '/app/ia-command/admin-financeiro-whatsapp.html': 'iac-financeiro-whatsapp',
  '/app/ia-command/admin-logmodulos-queries.html':    'iac-admin-compras',
  '/app/ia-command/config-middleware-protheus.html':  'iac-config-middleware',
  '/app/ia-command/admin-protheus-sx2.html':          'iac-admin-protheus-sx2',
  '/app/ia-command/admin-protheus-sx3.html':          'iac-admin-protheus-sx3',
  '/app/ia-command/admin-protheus-sys-company.html':      'iac-admin-protheus-sys-company',
  '/app/ia-command/admin-protheus-sys-company-cfg.html':  'iac-admin-protheus-sys-company-cfg',
  '/app/ia-command/admin-agente-local-cargas.html':   'iac-agente-local-cargas',
  '/app/ia-command/admin-instalador-agente.html':     'iac-admin-instalador-agente',
  '/app/ia-command/admin-canais-whatsapp.html':       'iac-admin-canais-whatsapp',
  '/app/ia-command/admin-numeros-whatsapp.html':      'iac-admin-numeros-whatsapp',
  '/app/ia-command/admin-protheus-web-users.html':    'iac-admin-usuarios-protheus-web',
  '/app/ia-command/admin-grupos-whatsapp.html':       'iac-admin-grupos-whatsapp',
  '/app/ia-command/admin-mensagens-whatsapp.html':    'iac-admin-mensagens-whatsapp',
  '/app/ia-command/admin-whatsapp-response-config.html': 'iac-admin-whatsapp-response-config',
  '/app/ia-command/admin-agendamento.html':           'iac-admin-agendamento',
  '/app/ia-command/admin-agendamento-historico.html': 'iac-admin-agendamento',
  '/app/ia-command/admin-chat-favoritos.html':        'iac-admin-chat-favoritos',
  // Master Crypto
  '/app/master-crypto/radar.html':             'mc-radar',
  '/app/master-crypto/ativos.html':            'mc-ativos',
  '/app/master-crypto/plano-trade.html':       'mc-plano-trade',
  '/app/master-crypto/analista-ia.html':       'mc-analista-ia',
  '/app/master-crypto/ciclo-btc.html':         'mc-ciclo-btc',
  '/app/master-crypto/backtest.html':          'mc-backtest',
  '/app/master-crypto/noticias.html':          'mc-noticias',
  '/app/master-crypto/paper-trading.html':     'mc-paper-trading',
  '/app/master-crypto/historico-trades.html':  'mc-historico-trades',
  '/app/master-crypto/configuracoes.html':     'mc-configuracoes',
  // ── IA Service
  '/app/ia-service/atendimentos.html':      'svc-atendimentos',
  '/app/ia-service/atendimento.html':       'svc-atendimentos',
  '/app/ia-service/ia-talk-atendimento.html': 'svc-atendimentos',
  '/app/ia-service/consultores.html':       'svc-consultores',
  '/app/ia-service/base-historica.html':    'svc-base-historica',
  '/app/ia-service/noticias.html':          'svc-noticias',
  '/app/ia-service/noticias-agendamento.html': 'svc-noticias-agendamento',
  '/app/ia-service/noticias-historico.html': ['svc-noticias', 'svc-noticias-agendamento'],
  '/app/ia-service/jaade-primeiro-atendimento.html': 'svc-base-historica',
  '/app/ia-service/radar.html':             'svc-radar',
  '/app/ia-service/homologacao.html':       'svc-homologacao',
  '/app/ia-service/monitor-acessos.html':   'svc-monitor-acessos',
  '/app/ia-service/historico-acessos.html': 'svc-monitor-acessos',
  '/app/ia-service/limpeza-anexos.html':   'svc-monitor-acessos',
  '/app/ia-service/numeros-autorizados.html': 'svc-numeros-autorizados',
  '/app/ia-service/grupos-usuarios.html':   'svc-numeros-autorizados',
  '/app/ia-service/config-ia.html':         'svc-config-ia',
  // ── IAHub / IA Recruit
  '/dashboard.html':        'dashboard',
  '/monitores.html':        'monitores',
  '/monitor.html':          'monitor-whatsapp',
  '/monitor-email.html':    'monitor-email',
  '/curriculos.html':       'curriculos',
  '/curriculo.html':        'curriculos',
  '/funcoes.html':          'funcoes',
  '/vagas.html':            'vagas',
  '/processoseletivo.html': 'processo-seletivo',
  '/analisador.html':       'analisador',
  '/historico.html':        'historico',
  '/config-analisador.html':'config-analisador',
  '/se-integracoes.html':   'se-integracoes',
  '/se-curriculos.html':    'se-curriculos',
  '/se-funcoes.html':       'se-funcoes',
  '/se-vagas.html':         'se-vagas',
  '/se-integracoes-config.html': 'se-integracoes-config',
  '/se-api-configurador.html':  'se-api-configurador',
  '/configuracoes.html':    'configuracoes',
  '/administracao.html':    'administracao',
};

const _ROTINA_ALIASES = {
  'se-integracoes': ['se-curriculos', 'se-funcoes', 'se-vagas', 'se-integracoes-config'],
  'se-curriculos':  ['se-integracoes'],
  'se-funcoes':     ['se-integracoes'],
  'se-vagas':       ['se-integracoes'],
  'se-integracoes-config': ['se-integracoes'],
};

const _ROTINA_LABELS = {
  // ── IA Command
  'iac-dashboard':           'IA Command - Dashboard',
  'iac-whatsapp-services':   'IA Command - WhatsApp Services',
  'iac-monitor-whatsapp':    'IA Command - Monitor WhatsApp',
  'iac-config-conexoes':     'IA Command - Conexões ERP',
  'iac-config-ia':           'IA Command - Configurar IA',
  'iac-admin-modulos':       'IA Command - Módulos',
  'iac-admin-intencoes':     'IA Command - Intenções',
  'iac-admin-datasets':      'IA Command - Datasets ERP',
  'iac-migrar-dados':        'IA Command - Migrar Dados',
  'iac-admin-execucoes':     'IA Command - Log de Execuções',
  'iac-admin-auditoria':     'IA Command - Auditoria',
  'iac-admin-spec-feedback': 'IA Command - Propostas de Correcao',
  'iac-admin-glossario':     'IA Command - Glossario de Conceitos Analiticos',
  'iac-admin-logs-consultas': 'IA Command - Log de Consultas',
  'iac-console-servidor':    'IA Command - Console do Servidor',
  'iac-admin-sinonimos':     'IA Command - Equivalências',
  'iac-admin-normalizacao':  'IA Command - Normalização',
  'iac-admin-dialogos':      'IA Command - Diálogos Conversacionais',
  'iac-financeiro-whatsapp': 'IA Command - Relatorio Financeiro WhatsApp',
  'iac-admin-compras':          'IA Command - Consultas de Compras',
  'iac-config-middleware':      'IA Command - Middleware SQL Protheus',
  'iac-admin-protheus-sx2':     'IA Command - Dicionário SX2 Protheus',
  'iac-admin-protheus-sx3':     'IA Command - Dicionário SX3 Protheus',
  'iac-admin-protheus-sys-company':     'IA Command - Dicionário SYS_COMPANY Protheus',
  'iac-admin-protheus-sys-company-cfg': 'IA Command - Dicionário SYS_COMPANY_CFG Protheus',
  'iac-agente-local-cargas':    'IA Command - Cargas Agente Local',
  'iac-admin-instalador-agente': 'IA Command - Instalador Agente Local',
  'iac-admin-agendamento':      'IA Command - Agendamento',
  'iac-admin-chat-favoritos':   'IA Command - Chat Favoritos',
  'iac-admin-grupos-whatsapp':  'IA Command - Grupos WhatsApp',
  'iac-admin-usuarios-protheus-web': 'IA Command - Usuários Protheus (Chat Web)',
  // Crypto Radar AI
  'mc-radar': 'Crypto Radar AI - Radar de Oportunidades',
  'mc-ativos': 'Crypto Radar AI - Ativos',
  'mc-plano-trade': 'Crypto Radar AI - Plano de Trade',
  'mc-analista-ia': 'Crypto Radar AI - Analista IA',
  'mc-ciclo-btc': 'Crypto Radar AI - Ciclos do Bitcoin',
  'mc-backtest': 'Crypto Radar AI - Backtest',
  'mc-noticias': 'Crypto Radar AI - Noticias e Sentimento',
  'mc-paper-trading': 'Crypto Radar AI - Paper Trading',
  'mc-historico-trades': 'Crypto Radar AI - Historico de Trades',
  'mc-configuracoes': 'Crypto Radar AI - Parametros e Risco',
  // IA Service
  'svc-atendimentos': 'IA Service - Atendimentos',
  'svc-consultores':  'IA Service - Consultores',
  'svc-base-historica': 'IA Service - Base Histórica',
  'svc-noticias': 'IA Service - Notícias de Sistemas',
  'svc-noticias-agendamento': 'IA Service - Agendamento de Notícias',
  'svc-radar': 'IA Service - Radar de Chamados',
  'svc-homologacao': 'IA Service - Homologação da IA',
  'svc-monitor-acessos': 'IA Service - Monitor e Histórico de Acessos',
  'svc-numeros-autorizados': 'IA Service - Números Autorizados',
  'svc-config-ia': 'IA Service - Configuração de IA',
  // ── IAHub / IA Recruit
  'dashboard': 'Dashboard',
  'monitores': 'Monitores',
  'monitor-whatsapp': 'Monitor WhatsApp',
  'monitor-email': 'Monitor E-mail',
  'curriculos': 'Curriculos',
  'funcoes': 'Cadastro de Funcoes',
  'vagas': 'Vagas por Funcao',
  'processo-seletivo': 'Processo Seletivo',
  'analisador': 'Analisador',
  'historico': 'Historico de Analises',
  'config-analisador': 'Configuracao do Analisador',
  'se-integracoes': 'SE Integracoes',
  'se-curriculos': 'SE Curriculos',
  'se-funcoes': 'SE Funcoes',
  'se-vagas': 'SE Vagas',
  'se-integracoes-config': 'SE Integracoes - Configuracao',
  'se-api-configurador': 'SE API Configurador',
  'configuracoes': 'Configuracoes',
  'administracao': 'Administracao',
};

function _paginaLivre() {
  return _PAGINAS_LIVRES.some(p => location.pathname === p || location.pathname.endsWith(p));
}

function _rotinaIdDaPagina() {
  return Object.entries(_PAGINA_ROTINA).find(
    ([p]) => location.pathname === p || location.pathname.endsWith(p)
  )?.[1] ?? null;
}

function _nomeRotinaAtual(rotinaId = null) {
  const encontrada = rotinaId || _rotinaIdDaPagina();
  const rid = Array.isArray(encontrada) ? encontrada[0] : encontrada;
  if (rid && _ROTINA_LABELS[rid]) return _ROTINA_LABELS[rid];
  const arquivo = (location.pathname.split('/').pop() || '').replace(/\.html$/i, '');
  return arquivo ? arquivo.replace(/[-_]+/g, ' ') : 'esta rotina';
}

function _escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function _redirecionarSemAcesso(msg) {
  if (msg) _mostrarToastAviso(msg);
  _mostrarOverlaySemAcesso(_nomeRotinaAtual());
  return false;
}

function _verificarAcessoPagina() {
  const rotinas  = window._iahubRotinas;
  if (rotinas === null) return true;  // admin: acesso irrestrito

  // Administração é restrita ao perfil admin — redireciona sem abrir a página
  if (location.pathname === '/administracao.html' || location.pathname.endsWith('/administracao.html')) {
    const role = window._iahubUser?.role;
    if (role !== 'admin') return _redirecionarSemAcesso('A área de Administração é restrita ao perfil Administrador.');
    return true;
  }

  const rotinaId = _rotinaIdDaPagina();
  if (!rotinaId) {
    if (_paginaLivre() || _paginaEstrutural()) return true; // sem rotina própria = OK
    return _redirecionarSemAcesso(`Voce nao tem acesso a rotina ${_nomeRotinaAtual()}.`);
  }

  const permitidas = Array.isArray(rotinaId) ? rotinaId : [rotinaId];
  if (permitidas.some(id => rotinas.includes(id) || (_ROTINA_ALIASES[id] || []).some(alias => rotinas.includes(alias)))) return true;

  return _redirecionarSemAcesso(`Voce nao tem acesso a rotina ${_nomeRotinaAtual(rotinaId)}.`);
}

function _mostrarOverlaySemAcesso(rotinaNome = 'esta rotina') {
  function _inserir() {
    document.getElementById('_acesso-negado')?.remove();
    const rotinaSegura = _escapeHtml(rotinaNome);
    const el = document.createElement('div');
    el.id = '_acesso-negado';
    el.style.cssText = [
      'position:fixed', 'inset:0', 'z-index:500',
      'background:var(--bg,#0f1117)',
      'display:flex', 'align-items:center', 'justify-content:center',
    ].join(';');
    el.innerHTML = `
      <div style="text-align:center;max-width:380px;padding:40px;
                  background:var(--bg-card,#1a1d27);border:1px solid var(--border,#2a2d3e);
                  border-radius:16px;box-shadow:0 16px 48px rgba(0,0,0,.4)">
        <div style="font-size:52px;margin-bottom:16px">🔒</div>
        <div style="font-size:17px;font-weight:700;color:var(--text-hi,#e2e8f0);margin-bottom:8px">
          Usuario sem acesso a rotina
        </div>
        <div style="font-size:13px;color:var(--text-lo,#64748b);line-height:1.7">
          Solicite ao administrador acesso a rotina:<br>
          <strong style="color:var(--text-hi,#e2e8f0)">${rotinaSegura}</strong>
        </div>
      </div>`;
    document.body.appendChild(el);
  }
  if (document.body) _inserir();
  else document.addEventListener('DOMContentLoaded', _inserir);
}

(async function () {
  if (_sessionStorage().getItem(_IAHUB_BROWSER_SESSION_KEY) !== '1') {
    await fetch('/api/logout', { method: 'POST' }).catch(() => null);
    if (!location.pathname.endsWith('/login.html')) location.href = '/login.html';
    return;
  }

  // ── Detectar modo MDI: empresa vem da URL em vez da sessão ───────────────────
  const _empresaUrlId = Number(new URLSearchParams(location.search).get('empresa_id')) || null;

  // Quando em aba MDI, injeta empresa_id em todas as chamadas /api/ automaticamente.
  // Páginas existentes não precisam ser alteradas — o patch é transparente.
  if (_empresaUrlId) {
    const _orig = window.fetch.bind(window);
    window.fetch = function (input, init = {}) {
      if (typeof input === 'string' && input.startsWith('/api/')) {
        const method = (init.method || 'GET').toUpperCase();
        if (method === 'GET' || method === 'DELETE' || method === 'HEAD') {
          if (!input.includes('empresa_id='))
            input = input + (input.includes('?') ? '&' : '?') + 'empresa_id=' + _empresaUrlId;
        } else {
          // POST/PUT/PATCH — injeta empresa_id no body existente ou cria body se ausente
          if (init.body) {
            try {
              const b = JSON.parse(init.body);
              if (!b.empresa_id) { b.empresa_id = _empresaUrlId; init = { ...init, body: JSON.stringify(b) }; }
            } catch (_) {}
          } else {
            init = {
              ...init,
              body: JSON.stringify({ empresa_id: _empresaUrlId }),
              headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
            };
          }
        }
      }
      return _orig(input, init);
    };
  }

  // 1. Verificar autenticação e obter dados do usuário
  // credentials:'same-origin' explícito (2026-09) — investigando relato de
  // nova aba (target="_blank" a partir do menu do IA Service) caindo em
  // /login.html mesmo com sessão válida e cookie sameSite:'lax'. O padrão
  // do fetch já é 'same-origin', mas tornar explícito elimina qualquer
  // ambiguidade de comportamento do navegador nessa aba recém-aberta.
  const meRes = await fetch('/api/me', { credentials: 'same-origin' }).catch(() => null);
  if (!meRes?.ok) {
    if (!location.pathname.endsWith('/login.html')) location.href = '/login.html';
    return;
  }
  const me = await meRes.json().catch(() => ({}));

  // 2. Atualiza sidebar em todas as páginas (evita "A" hardcoded ficar visível)
  _atualizarSidebarUsuario(me);

  // Expõe dados do usuário globalmente em todas as páginas
  window._iahubUser = {
    user: me.user,
    user_id: me.user_id,
    nome: me.nome || me.user,
    email: me.email || '',
    role: me.role,
  };
  _atualizarTopbarUsuario(me);

  // 3. Verificar empresa nas páginas que exigem
  if (!_paginaLivre()) {

    if (_empresaUrlId) {
      // ── Modo MDI: empresa independente por aba ────────────────────────────────
      const lista = await fetch('/api/empresas/minhas').then(r => r.json()).catch(() => []);
      const emp   = lista.find(e => Number(e.id) === _empresaUrlId);
      if (!emp && me.role !== 'admin') { location.href = '/login.html'; return; }
      window._iahubEmpresa = emp
        ? { id: emp.id, nome: emp.razao_social || emp.nome || '' }
        : { id: _empresaUrlId, nome: '(empresa)' };
      // Troca de empresa nesta aba comunica ao shell sem alterar a sessão global
      window._trocarEmpresa = (novaEmpresaId) => {
        window.parent.postMessage(
          { type: 'mdi:trocar-empresa', empresaId: Number(novaEmpresaId) },
          location.origin
        );
      };

    } else {
      // ── Modo normal: empresa vem da sessão ───────────────────────────────────
      const sessao = await fetch('/api/session/empresa').then(r => r.json()).catch(() => ({}));
      // Admin sem empresa selecionada pode acessar o sistema para cadastrar empresas
      if (!sessao.empresa_id && me.role !== 'admin') {
        location.href = '/login.html?next=' + encodeURIComponent('/iahub.html');
        return;
      }
      window._iahubEmpresa = sessao.empresa_id
        ? { id: sessao.empresa_id, nome: sessao.empresa_nome || '' }
        : { id: '—', nome: '(nenhuma)' };
    }

    // 3b. Carregar rotinas permitidas — em modo MDI o patch injeta empresa_id
    const rotinasRes = await fetch('/api/minhas-rotinas').catch(() => null);
    if (rotinasRes?.ok) {
      const data = await rotinasRes.json().catch(() => ({}));
      // Preserva null (= admin sem filtro). Só usa [] como fallback quando a chave está ausente.
      window._iahubRotinas = 'rotinas' in data ? data.rotinas : [];
    } else {
      window._iahubRotinas = [];
    }
  } else {
    // Páginas livres: admin não precisa de filtro, usuário sem empresa não tem rotinas ainda
    window._iahubRotinas = me.role === 'admin' ? null : [];
  }

  _rotinasResolve?.(window._iahubRotinas);

  // 4. Verificar permissão de acesso à página atual
  const _temAcesso = _verificarAcessoPagina();
  if (!_temAcesso) {
    // Overlay já exibido; injeta empresa no topbar mas NÃO resolve authReady
    // (impede que os scripts da página iniciem o carregamento de dados)
    _injetarEmpresaTopbar();
    _injetarThemeToggle();
    return;
  }

  _authReadyResolve?.();

  // 5. Injetar combo de empresa e o toggle de tema no topbar
  _injetarEmpresaTopbar();
  _injetarThemeToggle();

  // 6. Exibir aviso de acesso negado vindo de redirecionamento anterior
  const _aviso = sessionStorage.getItem('_iahub_aviso');
  if (_aviso) {
    sessionStorage.removeItem('_iahub_aviso');
    _mostrarToastAviso(_aviso);
  }
})();

function _mostrarToastAviso(msg) {
  function _inserir() {
    const el = document.createElement('div');
    el.style.cssText = [
      'position:fixed', 'top:20px', 'left:50%', 'transform:translateX(-50%)',
      'z-index:9999', 'background:var(--bg-card,#1a1d27)',
      'border:1px solid rgba(239,68,68,.4)', 'border-radius:10px',
      'padding:12px 20px', 'display:flex', 'align-items:center', 'gap:10px',
      'box-shadow:0 8px 24px rgba(0,0,0,.4)', 'font-size:13px',
      'color:var(--text-hi,#e2e8f0)', 'max-width:90vw',
      'animation:_fadeInDown .25s ease',
    ].join(';');
    el.innerHTML = `<span style="font-size:18px;flex-shrink:0">🔒</span><span>${msg}</span>`;
    const style = document.createElement('style');
    style.textContent = '@keyframes _fadeInDown{from{opacity:0;transform:translateX(-50%) translateY(-12px)}to{opacity:1;transform:translateX(-50%) translateY(0)}}';
    document.head.appendChild(style);
    document.body.appendChild(el);
    setTimeout(() => { el.style.transition = 'opacity .4s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 400); }, 4000);
  }
  if (document.body) _inserir();
  else document.addEventListener('DOMContentLoaded', _inserir);
}

// ── Sidebar: injeta info real do usuário abaixo do logo ───────────────────────
function _atualizarSidebarUsuario(me) {
  const sidebar = document.getElementById('sidebar');
  if (!sidebar) return;

  const logo = sidebar.querySelector('.sidebar-logo');
  const nav  = sidebar.querySelector('.sidebar-nav');

  // Determina inicial e label de role
  const inicial = (me.user || '?')[0].toUpperCase();
  const roleLabel = me.role === 'admin' ? 'Administrador' : 'Usuário';

  // Injeta bloco de usuário entre logo e nav (evita duplicação)
  if (logo && nav && !sidebar.querySelector('.sidebar-userinfo')) {
    const div = document.createElement('div');
    div.className = 'sidebar-userinfo';
    div.innerHTML = `
      <div class="user-avatar">${inicial}</div>
      <div class="user-info-text">
        <div class="user-name">${me.user || '—'}</div>
        <div class="user-role">${roleLabel}</div>
      </div>`;
    nav.parentNode.insertBefore(div, nav);
  }

  // Substitui o footer por botão de logout maior e centralizado
  const footer = sidebar.querySelector('.sidebar-footer');
  if (footer) {
    // "Alterar senha" fixo acima do Sair (2026-12-06): antes só existia uma
    // etiqueta pequena sob o nome, invisível com o menu recolhido.
    footer.innerHTML = `
      <button class="btn-logout btn-change-pass" onclick="window._abrirTrocarSenha?.()" title="Alterar minha senha">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0">
          <rect x="3" y="11" width="18" height="11" rx="2"/>
          <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
        </svg>
        <span class="btn-logout-text">Alterar senha</span>
      </button>
      <button class="btn-logout" onclick="logout()" title="Sair do sistema">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0">
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>
          <polyline points="16 17 21 12 16 7"/>
          <line x1="21" y1="12" x2="9" y2="12"/>
        </svg>
        <span class="btn-logout-text">Sair</span>
      </button>`;
  }
}

// ── Combo de empresa no cabeçalho ─────────────────────────────────────────────
function _atualizarTopbarUsuario(me) {
  const nome = me.nome || me.user || '';
  const email = me.email || '';
  const label = [nome, email ? `(${email})` : ''].filter(Boolean).join(' ');
  if (!label) return;

  document.querySelectorAll('.topbar-title').forEach(title => {
    const existing = title.querySelector('.topbar-user');
    const userEl = existing || document.createElement('span');
    userEl.className = 'topbar-user';
    userEl.textContent = ` - ${label}`;
    if (!existing) title.appendChild(userEl);
  });
}

async function _injetarEmpresaTopbar() {
  const topbar = document.querySelector('.topbar');
  if (!topbar || document.getElementById('_empresa-badge')) return;
  const topbarTarget = topbar.querySelector('.topbar-company-slot')
    || topbar.querySelector('.topbar-actions')
    || topbar;

  // Modo monitor: empresa fixada via ?empresa=ID — exibe badge somente-leitura
  const _monitorEid = Number(new URLSearchParams(location.search).get('empresa')) || null;
  if (_monitorEid) {
    const empresas = await fetch('/api/empresas/minhas').then(r => r.json()).catch(() => []);
    const emp  = empresas.find(e => e.id === _monitorEid);
    const nome = emp ? (emp.razao_social || emp.nome) : `Empresa #${_monitorEid}`;
    const badge = document.createElement('div');
    badge.id = '_empresa-badge';
    badge.style.cssText = topbarTarget === topbar ? 'margin-left:auto;' : '';
    badge.innerHTML = `<div style="
      display:flex;align-items:center;gap:7px;
      background:var(--bg-hover);border:1px solid var(--border);
      border-radius:7px;padding:5px 12px;
      font-size:13px;font-weight:600;color:var(--text-hi);
    "><span style="font-size:15px">🏢</span><span>${nome}</span></div>`;
    topbarTarget.appendChild(badge);
    return;
  }

  const [sessao, empresas] = await Promise.all([
    fetch('/api/session/empresa').then(r => r.json()).catch(() => ({})),
    fetch('/api/empresas/minhas').then(r => r.json()).catch(() => []),
  ]);

  // Se não há empresas disponíveis, não exibe o badge
  if (!empresas.length) return;

  // Remove o elemento de data (evita conflito de layout)
  topbar.querySelector('#topbar-date')?.remove();

  const nomeAtual  = sessao.empresa_nome || '— Selecione a Empresa —';
  const semEmpresa = !sessao.empresa_id;

  const iconeEmpresaSvg = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex:none;opacity:.85"><path d="M3 21h18"/><path d="M5 21V7l8-4v18"/><path d="M19 21V11l-6-4"/><path d="M9 9v.01"/><path d="M9 12v.01"/><path d="M9 15v.01"/><path d="M9 18v.01"/></svg>`;
  const badge = document.createElement('div');
  badge.id = '_empresa-badge';
  badge.style.cssText = 'position:relative;';
  badge.innerHTML = `
    <button id="_empresa-btn" style="
      display:flex;align-items:center;gap:7px;
      background:${semEmpresa ? 'var(--accent)' : 'var(--bg-card, var(--bg-hover))'};
      border:1px solid ${semEmpresa ? 'var(--accent)' : 'var(--border)'};
      border-radius:9px;padding:6px 12px;cursor:pointer;
      font-size:13px;font-weight:700;
      color:${semEmpresa ? '#fff' : 'var(--text-hi)'};
      transition:border-color .15s,background .15s;
    ">
      ${iconeEmpresaSvg}
      <span id="_empresa-nome">${nomeAtual}</span>
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="opacity:.7">
        <polyline points="6 9 12 15 18 9"/>
      </svg>
    </button>
    <div id="_empresa-dropdown" style="
      display:none;position:absolute;right:0;top:calc(100% + 8px);z-index:9999;
      background:var(--bg-card);border:1px solid var(--border);border-radius:14px;
      box-shadow:0 12px 36px rgba(15,23,42,.16);min-width:270px;max-width:340px;padding:12px;
    "></div>`;

  // Botões "Voltar ao IAHub" + "Guia de Uso" — injetados apenas em páginas
  // sem #_guia-btn próprio. Mesmo padrão visual do shell.html do IA Command
  // (.shell-nav-btn), mas usando var(--accent) do sistema atual em vez de
  // roxo fixo — cada módulo já define sua própria --accent no <style>
  // (2026-09: IA Service não tinha NENHUM dos dois botões, cabeçalho ficava
  // visualmente diferente do IA Command — corrigido aqui, injeção única
  // para não duplicar HTML em cada página do IA Service).
  const isAdminApp    = location.pathname.includes('/app/ia-administracao/')
    || location.pathname === '/administracao.html'
    || location.pathname.endsWith('/administracao.html');
  const isIaCommand   = location.pathname.includes('/app/ia-command/');
  const isIaService   = location.pathname.includes('/app/ia-service/');
  const btnHubExistente = topbar.querySelector('a.shell-nav-btn[href="/iahub.html"]');

  if (!document.getElementById('_shell-nav-btn-style')) {
    const style = document.createElement('style');
    style.id = '_shell-nav-btn-style';
    style.textContent = `
      .shell-nav-btn {
        height: 34px; display: inline-flex; align-items: center; justify-content: center; gap: 7px;
        padding: 0 12px; border-radius: 8px; border: 1px solid var(--border);
        background: var(--bg-card); color: var(--text-hi); font-size: 13px; font-weight: 800;
        text-decoration: none; transition: border-color .15s, background .15s, color .15s, transform .15s;
        white-space: nowrap; cursor: pointer; font-family: inherit;
      }
      .shell-nav-btn:hover { border-color: var(--accent); background: var(--accent-glow); color: var(--accent); transform: translateY(-1px); }
      .shell-nav-btn.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
      .shell-nav-btn.primary:hover { color: #fff; filter: brightness(0.92); }
      @media (max-width: 760px) { .shell-nav-btn:not(.seletor-sistema-btn) span { display: none; } }
    `;
    document.head.appendChild(style);
  }

  let seletorSlot = null;
  if (btnHubExistente) {
    seletorSlot = document.createElement('span');
    seletorSlot.className = 'seletor-sistema-slot';
    btnHubExistente.replaceWith(seletorSlot);
  } else if (!isAdminApp && !isIaCommand && !topbar.querySelector('#_guia-btn')) {
    seletorSlot = document.createElement('span');
    seletorSlot.className = 'seletor-sistema-slot';
    topbar.appendChild(seletorSlot);

    const guiaHref = isIaService ? '/app/ia-service/guia/index.html' : '/guia/';
    const guiaBtn = document.createElement('a');
    guiaBtn.id        = '_guia-btn';
    guiaBtn.href      = guiaHref;
    guiaBtn.target    = '_blank';
    guiaBtn.title     = 'Guia de uso do sistema';
    guiaBtn.className = 'shell-nav-btn primary';
    guiaBtn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M4 4.5A2.5 2.5 0 0 1 6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5z"/></svg><span>Guia</span>`;
    topbar.appendChild(guiaBtn);
  }

  badge.style.cssText = topbarTarget === topbar ? 'margin-left:auto;position:relative;' : 'margin-left:8px;position:relative;';
  topbarTarget.appendChild(badge);

  let seletorInstancia = null;
  async function inicializarSeletorSlot(eid) {
    if (!seletorSlot) return;
    if (!window.IAHSeletorSistemas) {
      await new Promise((resolve) => {
        const sc = document.createElement('script');
        sc.src = '/js/seletor-sistemas.js';
        sc.onload = resolve;
        sc.onerror = resolve;
        document.head.appendChild(sc);
      });
    }
    if (window.IAHSeletorSistemas?.montarSeletorSistemas) {
      seletorInstancia = await window.IAHSeletorSistemas.montarSeletorSistemas({ container: seletorSlot, empresaId: eid });
    } else {
      seletorSlot.innerHTML = '<a class="shell-nav-btn" href="/iahub.html" title="Voltar ao IAHub"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/></svg><span>IAHub</span></a>';
    }
  }
  inicializarSeletorSlot(sessao.empresa_id);

  const btn      = document.getElementById('_empresa-btn');
  const dropdown = document.getElementById('_empresa-dropdown');
  let   aberto   = false;
  let   eidAtual = sessao.empresa_id;

  window._iahubAtualizarEmpresaBadge = function ({ id, nome } = {}) {
    const mudou = id !== undefined && id !== null && Number(id) !== eidAtual;
    if (id !== undefined && id !== null) eidAtual = Number(id);
    if (nome !== undefined) {
      const nomeEl = document.getElementById('_empresa-nome');
      if (nomeEl) nomeEl.textContent = nome || '';
    }
    if (mudou && window.IAHSeletorSistemas) {
      window.IAHSeletorSistemas.limparCache?.();
      seletorInstancia?.recarregar?.(eidAtual);
    }
    fecharDropdown();
  };

  btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    aberto = !aberto;

    if (aberto) {
      btn.style.borderColor = 'var(--accent)';
      dropdown.style.display = 'block';

      const lista = await fetch('/api/empresas/minhas').then(r => r.json()).catch(() => []);
      lista.sort((a, b) => (a.razao_social || a.nome || '').localeCompare(b.razao_social || b.nome || '', 'pt-BR'));

      const ativa = lista.find(e => e.id === eidAtual);
      const outras = lista.filter(e => e.id !== eidAtual);
      const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const secLbl = txt => `<div style="font-size:11.5px;font-weight:600;color:var(--text-lo);margin:2px 0 6px 2px">${txt}</div>`;

      let html = '';
      if (ativa) {
        html += secLbl('Empresa ativa') + `
          <div style="display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:10px;
            background:var(--accent-glow, rgba(37,99,235,.08));color:var(--text-hi);font-size:13.5px;font-weight:700;margin-bottom:${outras.length ? '10px' : '0'};">
            <span style="color:var(--accent);display:inline-flex">${iconeEmpresaSvg}</span>
            <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(ativa.razao_social || ativa.nome || 'Empresa')}</span>
          </div>`;
      }
      if (outras.length) {
        html += secLbl(ativa ? 'Trocar de empresa' : 'Selecionar empresa') + `<div style="display:flex;flex-direction:column;gap:6px;max-height:280px;overflow-y:auto">` +
          outras.map(e => `
            <button onclick="window._trocarEmpresa(${e.id})" style="
              display:flex;align-items:center;gap:10px;width:100%;padding:9px 12px;
              background:var(--bg-card);border:1px solid var(--border);border-radius:10px;cursor:pointer;text-align:left;
              color:var(--text-hi);font-size:13px;font-weight:600;transition:border-color .15s,background .15s;
            " onmouseover="this.style.borderColor='var(--accent)';this.style.background='var(--bg-hover)'"
               onmouseout="this.style.borderColor='var(--border)';this.style.background='var(--bg-card)'">
              <span style="color:var(--accent);display:inline-flex">${iconeEmpresaSvg}</span>
              <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(e.razao_social || e.nome || 'Empresa')}</span>
              <span style="color:var(--text-lo);font-size:14px;line-height:1">›</span>
            </button>`).join('') + `</div>`;
      }
      dropdown.innerHTML = html || '<div style="padding:10px 8px;font-size:12px;color:var(--text-lo)">Nenhuma empresa disponível.</div>';
    } else {
      fecharDropdown();
    }
  });

  function fecharDropdown() {
    aberto = false;
    dropdown.style.display = 'none';
    btn.style.borderColor = '';
  }

  document.addEventListener('click', fecharDropdown);

  // Seletor de sistemas no lugar do botão estático "IAHub" (mesmo padrão visual do seletor de empresa)
  const homeBtnEl = topbar.querySelector('a.shell-nav-btn[href="/iahub.html"]');
  if (homeBtnEl && !document.getElementById('_sistemas-wrap')) {
    const p = location.pathname.toLowerCase();
    const codeAtual = (p.includes('/app/ia-service') || p.includes('/iaservice')) ? 'ia-service'
      : (p.includes('/app/ia-command') || p.includes('/iacommand')) ? 'ia-command'
      : (p.includes('/app/ia-recruit') || p.includes('/recrutamento') || p === '/shell.html') ? 'recrutamento'
      : (p.includes('/app/master-crypto') || p.includes('/master-crypto')) ? 'master-crypto'
      : (p.includes('/app/ia-administracao') || p.includes('/ia-administracao') || p.endsWith('/administracao.html')) ? 'ia-admin'
      : '';
    const escSis = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const iconeApps = `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style="flex:none;opacity:.85"><circle cx="5" cy="5" r="2"/><circle cx="12" cy="5" r="2"/><circle cx="19" cy="5" r="2"/><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/><circle cx="5" cy="19" r="2"/><circle cx="12" cy="19" r="2"/><circle cx="19" cy="19" r="2"/></svg>`;

    const wrap = document.createElement('div');
    wrap.id = '_sistemas-wrap';
    wrap.style.cssText = 'position:relative;display:inline-flex;';
    const btnSis = document.createElement('button');
    btnSis.id = '_sistemas-btn';
    btnSis.type = 'button';
    btnSis.className = 'shell-nav-btn';
    btnSis.style.cursor = 'pointer';
    btnSis.title = 'Trocar de sistema';
    btnSis.innerHTML = `${iconeApps}<span id="_sistemas-nome">Sistemas</span><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="opacity:.7"><polyline points="6 9 12 15 18 9"/></svg>`;
    const dropSis = document.createElement('div');
    dropSis.id = '_sistemas-dropdown';
    dropSis.style.cssText = 'display:none;position:absolute;right:0;top:calc(100% + 8px);z-index:9999;background:var(--bg-card);border:1px solid var(--border);border-radius:14px;box-shadow:0 12px 36px rgba(15,23,42,.16);min-width:260px;max-width:320px;padding:12px;';
    wrap.appendChild(btnSis);
    wrap.appendChild(dropSis);

    let sisAberto = false;
    const fecharSis = () => {
      sisAberto = false;
      dropSis.style.display = 'none';
      btnSis.style.borderColor = '';
    };
    document.addEventListener('click', fecharSis);

    const carregarSistemas = async () => {
      const qs = eidAtual ? `?empresa_id=${encodeURIComponent(eidAtual)}` : '';
      const lista = await fetch(`/api/sistemas/disponiveis${qs}`, { credentials: 'include' })
        .then(r => (r.ok ? r.json() : null))
        .catch(() => null);
      if (!Array.isArray(lista) || !lista.length) return false;
      const ativo = lista.find(s => s.code === codeAtual);
      const outros = lista.filter(s => s.code !== codeAtual);
      const nomeAtivo = ativo ? ativo.name : 'Sistemas';
      const nomeSpan = btnSis.querySelector('#_sistemas-nome');
      if (nomeSpan) nomeSpan.textContent = nomeAtivo;

      const secLbl = txt => `<div style="font-size:11.5px;font-weight:600;color:var(--text-lo);margin:2px 0 6px 2px">${txt}</div>`;
      const btnStyle = `display:flex;align-items:center;gap:10px;width:100%;padding:9px 12px;background:var(--bg-card);border:1px solid var(--border);border-radius:10px;cursor:pointer;text-align:left;color:var(--text-hi);font-size:13px;font-weight:600;transition:border-color .15s,background .15s;`;
      let html = '';
      if (ativo) {
        html += secLbl('Sistema ativo') + `
          <div style="display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:10px;background:var(--accent-glow, rgba(37,99,235,.08));color:var(--text-hi);font-size:13.5px;font-weight:700;margin-bottom:10px;">
            <span style="color:var(--accent);display:inline-flex">${iconeApps}</span>
            <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escSis(ativo.name)}</span>
          </div>`;
      }
      if (outros.length) {
        html += secLbl('Trocar de sistema') + `<div style="display:flex;flex-direction:column;gap:6px;max-height:260px;overflow-y:auto">` +
          outros.map(s => `<button type="button" data-code="${escSis(s.code)}" data-url="${escSis(s.url || '/iahub.html')}" style="${btnStyle}">${iconeApps}<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escSis(s.name)}</span><span style="color:var(--text-lo);font-size:14px;line-height:1">›</span></button>`).join('')
          + `</div>`;
      }
      html += `<div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border)"><button type="button" data-url="/iahub.html" style="${btnStyle}"><span style="flex:1">🏠 Página inicial do IAHub</span><span style="color:var(--text-lo);font-size:14px;line-height:1">›</span></button></div>`;
      dropSis.innerHTML = html;
      return true;
    };

    carregarSistemas().then((ok) => {
      if (ok && homeBtnEl.parentNode) {
        homeBtnEl.replaceWith(wrap);
      }
    });

    btnSis.addEventListener('click', async (e) => {
      e.stopPropagation();
      fecharDropdown();
      sisAberto = !sisAberto;
      if (sisAberto) {
        btnSis.style.borderColor = 'var(--accent)';
        await carregarSistemas();
        dropSis.style.display = 'block';
      } else {
        fecharSis();
      }
    });

    dropSis.addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-url]');
      if (!b) return;
      e.stopPropagation();
      const code = b.dataset.code;
      let url = b.dataset.url || '/iahub.html';
      if (code) {
        try {
          const r = await fetch('/api/sistemas/selecionar', {
            method: 'POST', credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ system_code: code, ...(eidAtual ? { empresa_id: Number(eidAtual) } : {}) }),
          });
          const data = await r.json().catch(() => ({}));
          if (r.ok && data?.redirectUrl) url = data.redirectUrl;
          else if (!r.ok) { alert(data?.error || 'Não foi possível abrir o sistema selecionado.'); return; }
        } catch (_) {}
      }
      location.href = url;
    });
  }
}

window._trocarEmpresa = async function (empresa_id) {
  const res = await fetch('/api/empresas/selecionar', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ empresa_id }),
  });
  if (res.ok) {
    // Sinaliza outras abas abertas para recarregarem com a nova empresa
    try { localStorage.setItem('_iahub_empresa_switch', String(empresa_id) + '_' + Date.now()); } catch (_) {}
    location.reload();
  }
};

// Detecta troca de empresa feita em outra aba e recarrega esta
// Páginas de monitor com ?empresa=ID são independentes da sessão — não recarregam
window.addEventListener('storage', (e) => {
  if (e.key === '_iahub_empresa_switch' && e.newValue
      && !new URLSearchParams(location.search).get('empresa'))
    location.reload();
});

// ── Minha conta / Alterar senha ───────────────────────────────────────────────
// 2026-12-06: rotina única de troca de senha de todos os sistemas. A tela é
// /minha-conta.html (IAHub); aqui ela abre numa janela sobreposta (iframe, mesma
// origem), sem tirar o usuário do sistema/aba em que está. O nome
// window._abrirTrocarSenha é mantido — botões antigos continuam funcionando.
(function () {
  let _focoAnterior = null;
  function _fechar() {
    document.getElementById('_minha-conta-overlay')?.remove();
    document.removeEventListener('keydown', _esc);
    // Devolve o foco a quem abriu a janela (teclado / leitor de tela).
    try { _focoAnterior?.focus?.(); } catch (_) {}
    _focoAnterior = null;
  }
  function _esc(e) { if (e.key === 'Escape') _fechar(); }

  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin || !e.data || typeof e.data.tipo !== 'string') return;
    if (e.data.tipo === 'iahub:minha-conta:fechar') _fechar();
  });

  window._abrirTrocarSenha = function () {
    if (document.getElementById('_minha-conta-overlay')) return;
    const tema = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    _focoAnterior = document.activeElement;
    const overlay = document.createElement('div');
    overlay.id = '_minha-conta-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Alterar senha');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:10050;background:rgba(15,23,42,.5);display:flex;align-items:center;justify-content:center;padding:16px';
    overlay.addEventListener('click', e => { if (e.target === overlay) _fechar(); });
    const frame = document.createElement('iframe');
    frame.title = 'Alterar senha';
    frame.src = '/minha-conta.html?embed=1&tema=' + tema;
    frame.style.cssText = 'width:100%;max-width:500px;height:min(660px,calc(100vh - 32px));border:0;border-radius:14px;background:var(--bg-card,#fff);box-shadow:0 20px 50px rgba(0,0,0,.3)';
    overlay.appendChild(frame);
    document.body.appendChild(overlay);
    document.addEventListener('keydown', _esc);
    frame.addEventListener('load', () => { try { frame.contentWindow.focus(); } catch (_) {} });
  };
  window._tsFechar = _fechar;
})();

// ── Campos de pesquisa e filtros de coluna sem preenchimento automático ───────
// Pedido do usuário (2026-10-28): todo campo de pesquisa e filtro de coluna das
// grades com autocomplete="off". Feito aqui (carregado por todas as telas) e
// não campo a campo: os filtros de coluna do Tabulator são criados depois que a
// tela abre, e o Chrome IGNORA autocomplete="off" quando oferece o usuário
// salvo do login (caso real: busca do Monitor de Acessos e de Números
// Autorizados filtrando a grade com "admin"). Por isso, além do atributo, o
// preenchimento automático que o navegador marca (:-webkit-autofill) é desfeito
// na hora. Valor restaurado pela própria tela não é tocado.
(function () {
  const SELETOR = [
    'input[type="search"]',
    '.tabulator-header-filter input',
    'input[id*="busca" i]', 'input[id*="search" i]', 'input[id*="filtro" i]', 'input[id*="filter" i]',
    'input[name*="busca" i]', 'input[name*="filtro" i]',
    'input[placeholder*="buscar" i]', 'input[placeholder*="pesquis" i]', 'input[placeholder*="filtr" i]',
  ].join(',');
  const ANIMACAO = 'iahub-busca-autofill';

  function proteger(el) {
    if (el.dataset.semAutofill || el.type === 'password') return;
    el.dataset.semAutofill = '1';
    el.setAttribute('autocomplete', 'off');
    el.setAttribute('autocapitalize', 'off');
    el.setAttribute('spellcheck', 'false');
    el.setAttribute('data-lpignore', 'true');   // LastPass
    el.setAttribute('data-1p-ignore', '');      // 1Password
  }
  function varrer(raiz) {
    if (raiz.matches?.(SELETOR)) proteger(raiz);
    raiz.querySelectorAll?.(SELETOR).forEach(proteger);
  }

  const estilo = document.createElement('style');
  estilo.textContent = `@keyframes ${ANIMACAO} { from { opacity:1; } to { opacity:1; } }
input[data-sem-autofill]:-webkit-autofill { animation-name:${ANIMACAO};animation-duration:.01s; }`;
  document.head.appendChild(estilo);

  // Desfaz e avisa a tela (input/keyup/change) para a grade tirar o filtro.
  document.addEventListener('animationstart', (e) => {
    if (e.animationName !== ANIMACAO || !e.target.value) return;
    e.target.value = '';
    for (const tipo of ['input', 'keyup', 'change']) e.target.dispatchEvent(new Event(tipo, { bubbles: true }));
  }, true);

  varrer(document);
  new MutationObserver((mudancas) => {
    for (const m of mudancas) m.addedNodes.forEach((n) => { if (n.nodeType === 1) varrer(n); });
  }).observe(document.documentElement, { childList: true, subtree: true });
})();

// ── Logout ────────────────────────────────────────────────────────────────────
function logout() {
  fetch('/api/logout', { method: 'POST' }).finally(() => {
    try { sessionStorage.removeItem('iahub_mdi_state'); } catch(_) {}
    try { sessionStorage.removeItem('iac_mdi_state');   } catch(_) {}
    try { _sessionStorage().removeItem(_IAHUB_BROWSER_SESSION_KEY); } catch(_) {}
    try { localStorage.removeItem(_IAHUB_BROWSER_SESSION_KEY); } catch(_) {}
    location.href = '/login.html';
  });
}
