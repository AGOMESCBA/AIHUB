require('dotenv').config();
const express          = require('express');
const http             = require('http');
const { Server }       = require('socket.io');
const session          = require('express-session');
const helmet           = require('helmet');
const rateLimit        = require('express-rate-limit');
const path             = require('path');
const fs               = require('fs');
const util             = require('util');
const FileSessionStore = require('./modules/auth/session-store');
const { requireAuth, requireAdmin } = require('./modules/auth');
const { inicializarAdmin }          = require('./modules/auth/database');
const { requireEmpresa }            = require('./modules/empresa-context');
const { inicializarConfig }         = require('./modules/configuracoes/database');
const sistemasDb                    = require('./modules/sistemas/database');
const { inicializarSistemas }       = sistemasDb;
const { requireSystemAccess }       = require('./modules/sistemas/access');
const permissoesDb                  = require('./modules/permissoes/database');
const { APPS, LEGACY_STATIC_DIRS }   = require('./apps/registry');
const iahubData                     = require('./apps/IAHUB/backend/data-paths');

let puppeteer;
try { puppeteer = require('puppeteer-core'); } catch (_) {}

// ── Proteção contra crashes por exceções não tratadas ─────────────────────────
process.on('uncaughtException', (err) => {
  console.error('[FATAL] uncaughtException:', err);
  try {
    const logDir = path.join(__dirname, 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    fs.appendFileSync(path.join(logDir, 'crash.log'),
      `[${new Date().toISOString()}] uncaughtException: ${err?.stack || err}\n`, 'utf8');
  } catch (_) {}
});

process.on('unhandledRejection', (reason) => {
  console.error('[FATAL] unhandledRejection:', reason);
  try {
    const logDir = path.join(__dirname, 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    fs.appendFileSync(path.join(logDir, 'crash.log'),
      `[${new Date().toISOString()}] unhandledRejection: ${reason?.stack || reason}\n`, 'utf8');
  } catch (_) {}
});

const app    = express();
const observabilidadeEventLoop = require('./modules/observabilidade-event-loop');
if (observabilidadeEventLoop.iniciar()) app.use(observabilidadeEventLoop.middleware);
const server = http.createServer(app);
const io     = new Server(server);

// ── Console do Servidor — intercepta console.* e emite via Socket.IO ──────────
const _consoleBuffer = [];
const _CONSOLE_BUFFER_MAX = 500;
const _PIPELINE_TRACE_FILE = path.join(__dirname, 'logs', 'iac-whatsapp-pipeline.log');

function _appendProcessTrace(evento, dados = {}) {
  try {
    const mem = process.memoryUsage();
    fs.mkdirSync(path.dirname(_PIPELINE_TRACE_FILE), { recursive: true });
    fs.appendFileSync(
      _PIPELINE_TRACE_FILE,
      JSON.stringify({
        ts: new Date().toISOString(),
        evento,
        rss_mb: Math.round(mem.rss / 1024 / 1024),
        heap_mb: Math.round(mem.heapUsed / 1024 / 1024),
        ...dados,
      }) + '\n',
      'utf8',
    );
  } catch (_) {}
}

process.on('exit', (code) => _appendProcessTrace('process_exit', { code }));
process.on('beforeExit', (code) => _appendProcessTrace('process_before_exit', { code }));
process.on('SIGTERM', () => {
  _appendProcessTrace('process_sigterm');
  process.exit(143);
});
process.on('SIGINT', () => {
  _appendProcessTrace('process_sigint');
  process.exit(130);
});

function _consoleEmit(level, args) {
  try {
    const msg = args.map(_consoleArgToString).join(' ');
    const entry = { ts: new Date().toISOString(), level, msg };
    _consoleBuffer.push(entry);
    if (_consoleBuffer.length > _CONSOLE_BUFFER_MAX) _consoleBuffer.shift();
    try { io.to('iac-console').emit('iac-console', entry); } catch (_) {}
  } catch (err) {
    try {
      const fallback = { ts: new Date().toISOString(), level: 'error', msg: `[console-monitor] falha ao serializar log: ${err.message}` };
      _consoleBuffer.push(fallback);
      if (_consoleBuffer.length > _CONSOLE_BUFFER_MAX) _consoleBuffer.shift();
    } catch (_) {}
  }
}

function _consoleArgToString(arg) {
  if (arg instanceof Error) return arg.stack || arg.message || String(arg);
  if (typeof arg === 'bigint') return `${arg.toString()}n`;
  if (typeof arg !== 'object' || arg === null) return String(arg);
  try {
    const vistos = new WeakSet();
    return JSON.stringify(arg, (_k, v) => {
      if (typeof v === 'bigint') return `${v.toString()}n`;
      if (typeof v === 'object' && v !== null) {
        if (vistos.has(v)) return '[Circular]';
        vistos.add(v);
      }
      return v;
    });
  } catch (_) {
    return util.inspect(arg, { depth: 3, breakLength: 120, maxArrayLength: 80 });
  }
}
['log', 'info', 'warn', 'error'].forEach(level => {
  const orig = console[level].bind(console);
  console[level] = (...args) => { orig(...args); _consoleEmit(level === 'log' ? 'info' : level, args); };
});

// ── Segurança: headers HTTP ───────────────────────────────────────────────────
app.use(helmet({
  contentSecurityPolicy: false, // desativado para não bloquear scripts inline das páginas atuais
}));

// ── Incorporação dos chats públicos em sites autorizados (ex.: SoftExpert) ────
// Só nas páginas públicas de chat do IA Service/IA Command e só se a lista em
// IAHub Platform da EMPRESA dona do link tiver sites: troca SAMEORIGIN por
// CSP frame-ancestors. Sem empresa identificável ou sem lista = original.
const embedResolvers = require('./apps/IAHUB/backend/embed-resolvers').criarResolvers({
  getPlatformDB:  require('./apps/IAHUB/backend/platform-routes').getDB,
  getIaCommandDB: () => require('./apps/IA Command/modules/database').getDB(),
  buscarEmpresa:  id => require('./apps/IAHUB/backend/crud').buscarPorId('empresas', id),
});
app.use(require('./apps/IAHUB/backend/platform-access-routes').middlewareIncorporacaoChat({
  getDB: require('./apps/IAHUB/backend/platform-routes').getDB,
  empresaPorApelido:   embedResolvers.empresaPorApelido,
  empresaPorLoginPath: embedResolvers.empresaPorLoginPath,
}));

// ── Segurança: rate limit global por IP (padrão 500/min; Central de APIs › Acessos) ──
const limitesUso = require('./apps/IAHUB/backend/central-apis/limites');
app.use(rateLimit({
  windowMs: 60 * 1000,
  limit:    () => limitesUso.valor('iahub_minuto'),
  standardHeaders: true,
  legacyHeaders:   false,
  message: { error: 'Muitas requisições. Tente novamente em instantes.' },
}));

// ── Rate limit reforçado na rota de login ─────────────────────────────────────
app.use('/api/login', rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  max:      20,
  // Atrás do IIS todas as conexões chegam da própria máquina: sem isto os 20 eram divididos por todos.
  keyGenerator: require('./apps/IAHUB/backend/auth/ip-cliente').ipDoCliente,
  message: { error: 'Muitas tentativas de login. Tente novamente mais tarde.' },
}));

// Porta de entrada da Central de APIs (token próprio, sem sessão). Desligada por padrão.
require('./apps/IAHUB/backend/central-apis/porta').registrar(app);

// C4 assina os bytes originais. Somente esta rota usa o parser bruto.
require('./apps/IA Service/backend/routes/jaade-talk-webhook')(app);
app.use(express.json({ limit: '50mb' }));
const sessionMiddleware = session({
  store:             new FileSessionStore(),
  secret:            process.env.SESSION_SECRET || 'iahub-secret',
  resave:            false,
  saveUninitialized: false,
  rolling:           true,
  cookie: {
    httpOnly: true,
    // 'lax' (não 'strict', 2026-09): 'strict' bloqueava o cookie de sessão
    // ao abrir uma tela em nova aba (ex.: Radar de Chamados do IA Service),
    // forçando login de novo mesmo já autenticado. 'lax' é o padrão usado
    // pela maioria dos sites (inclusive bancos) — ainda bloqueia POST/PUT/
    // DELETE vindos de outro domínio (proteção CSRF real preservada), só
    // libera navegação GET normal entre abas do MESMO site.
    sameSite: 'lax',
    maxAge:   30 * 24 * 60 * 60 * 1000, // 30 dias — monitores precisam sobreviver a restart do browser
  },
});
app.use(sessionMiddleware);

// Troca de senha obrigatória (2026-12-06). Só age em sessão marcada no login
// (senha definida pelo administrador + chave "Troca obrigatória" ligada em
// IA Gestão › Segurança, desligada por padrão). Sem a marca, não faz nada.
const TROCA_SENHA_LIBERADOS = new Set([
  '/minha-conta.html', '/login.html',
  '/api/me', '/api/login', '/api/logout',
  '/api/usuarios/minha-senha', '/api/usuarios/regras-senha',
]);
app.use((req, res, next) => {
  if (req.session?.trocar_senha !== true || TROCA_SENHA_LIBERADOS.has(req.path)) return next();
  if (req.path.startsWith('/api/')) {
    return res.status(403).json({ error: 'Troque sua senha antes de continuar.', trocar_senha: true });
  }
  // Páginas (e entradas de sistema sem extensão) vão para a troca; css/js/imagens passam.
  const ehPagina = req.method === 'GET' && (req.path.endsWith('.html') || !path.extname(req.path));
  if (ehPagina) return res.redirect('/minha-conta.html?obrigatoria=1');
  next();
});

// Respostas de API nunca vão para cache (2026-10-28). Em produção há um IIS
// com ARR na frente; sem Cache-Control, a tela inicial chegou a receber
// /api/session/empresa e /api/sistemas/disponiveis antigos ("Nenhum sistema
// disponível" com empresa escolhida) e só o Ctrl+F5 resolvia. Rota que
// precisa de cache define o próprio Cache-Control depois (sobrescreve este).
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, private');
  next();
});

// Compartilha a sessão Express com Socket.IO para saber qual empresa cada socket pertence
io.use((socket, next) => sessionMiddleware(socket.request, socket.request.res || {}, next));

inicializarAdmin().catch(err => console.error('[auth] Falha ao inicializar admin:', err));
inicializarConfig();
inicializarSistemas();

const requireRecrutamento = requireSystemAccess('recrutamento');
const requireIaAdmin      = requireSystemAccess('ia-admin');
const requireIaCommand    = requireSystemAccess('ia-command');
const requireMasterCrypto = requireSystemAccess('master-crypto');
const requireIaService    = requireSystemAccess('ia-service');

// Versão gerada a cada startup — usada para cache-busting de HTML e JS
const APP_VERSION = Date.now();
app.get('/api/version', (_req, res) => res.json({ v: APP_VERSION }));

// HTML e JS sempre revalidados com o servidor (no-cache).
// Se o arquivo não mudou → 304 (rápido, sem tráfego).
// Se mudou (após deploy + restart) → 200 com conteúdo novo.
const _noCacheExts = /\.(html|js)$/i;
function _staticOpts() {
  return {
    etag: true,
    lastModified: true,
    setHeaders(res, fp) {
      if (_noCacheExts.test(fp)) {
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      }
    },
  };
}

function mountStaticDirs(route, middleware, dirs) {
  const opts = _staticOpts();
  for (const dir of dirs) {
    app.use(route, middleware, express.static(dir, opts));
  }
}

const RECRUTAMENTO_PAGES = new Set([
  '/shell.html',
  '/dashboard.html',
  '/monitores.html',
  '/monitor.html',
  '/monitor-email.html',
  '/curriculos.html',
  '/curriculo.html',
  '/funcoes.html',
  '/vagas.html',
  '/processoseletivo.html',
  '/analisador.html',
  '/historico.html',
  '/config-analisador.html',
  '/se-integracoes.html',
  '/se-integracoes-config.html',
  '/se-curriculos.html',
  '/se-funcoes.html',
  '/se-vagas.html',
  '/se-api-configurador.html',
]);

app.use((req, res, next) => {
  if (!RECRUTAMENTO_PAGES.has(req.path)) return next();
  requireRecrutamento(req, res, next);
});

const IA_ADMIN_PAGES = new Set([
  '/administracao.html',
]);

app.use((req, res, next) => {
  if (!IA_ADMIN_PAGES.has(req.path)) return next();
  requireIaAdmin(req, res, next);
});

// Páginas compartilhadas entre sistemas (IA Recruit + IA Command) — exigem apenas
// sessão autenticada, sem amarrar a um systemCode específico como requireSystemAccess faz.
function requireAuthenticatedPage(req, res, next) {
  if (req.session?.authenticated) return next();
  res.redirect(`/login.html?next=${encodeURIComponent(req.originalUrl || '/')}`);
}

// Migrar Dados copia dados inteiros entre empresas — restrito a administradores,
// igual às rotas /api/config/migracao/* que ela consome (requireAdmin no backend).
function requireAdminPage(req, res, next) {
  if (req.session?.authenticated && req.session?.role === 'admin') return next();
  if (!req.session?.authenticated) {
    return res.redirect(`/login.html?next=${encodeURIComponent(req.originalUrl || '/')}`);
  }
  res.redirect('/iahub.html');
}

const SHARED_AUTH_PAGES = new Set([
  '/configuracoes.html',
  // Minha conta / Alterar senha (2026-12-06): rotina única de todos os sistemas.
  '/minha-conta.html',
]);

app.use((req, res, next) => {
  if (!SHARED_AUTH_PAGES.has(req.path)) return next();
  requireAuthenticatedPage(req, res, next);
});

const SHARED_ADMIN_PAGES = new Set([
  '/migrar-dados.html',
]);

app.use((req, res, next) => {
  if (!SHARED_ADMIN_PAGES.has(req.path)) return next();
  requireAdminPage(req, res, next);
});

app.get('/app/ia-recruit', requireRecrutamento, (req, res) => {
  res.redirect('/app/ia-recruit/shell.html');
});

app.get('/app/recrutamento', requireRecrutamento, (req, res) => {
  res.redirect('/app/ia-recruit/shell.html');
});

app.get('/app/ia-administracao', requireIaAdmin, (req, res) => {
  res.redirect('/app/ia-administracao/administracao.html');
});

app.get('/app/ia-command', requireIaCommand, (req, res) => {
  res.redirect('/app/ia-command/shell.html');
});

// Atalho adicional: preserva o mesmo login e as permissões do sistema.
app.get('/iacommand', requireIaCommand, (_req, res) => {
  res.redirect('/app/ia-command/shell.html');
});

app.get('/app/master-crypto', requireMasterCrypto, (req, res) => {
  res.redirect('/app/master-crypto/shell.html');
});

app.get('/app/ia-service', requireIaService, (req, res) => {
  // Shell MDI (2026-09, mesmo padrão de /app/master-crypto): abre o sistema
  // com barra de abas — cada rotina do menu vira uma aba interna (iframe),
  // sem recarregar a janela. Antes redirecionava direto para home.html
  // (página cheia); a entrada "neutra" agora é o shell vazio ("Nenhuma
  // rotina aberta"), o usuário escolhe onde ir pelo menu lateral.
  res.redirect('/app/ia-service/shell.html');
});

// Chat em tela cheia (sem sidebar/topbar do IAHub) — mesmo arquivo físico de
// radar.html, que detecta este path e se renderiza em modo "tela cheia"
// (ver script no <head> de radar.html). Padrão replicado do IA Command
// (protheus-chat.html, servido como página isolada fora do menu do
// sistema) — mas aqui, diferente do IA Command, exige sessão normal do
// IAHub (requireIaService), pois não é a rota de sessão externa por token
// (essa é /radar-externo, pública, em login-externo-routes.js).
app.get('/app/ia-service/chat', requireIaService, (req, res) => {
  res.sendFile(require('path').join(APPS.iaService.frontendDir, 'radar.html'));
});

// Jaade · Primeiro Atendimento em tela própria no menu (2026-12-01): mesmo arquivo da Base Histórica,
// que detecta este path e mostra só a Jaade (ver aplicarModoDaTela em base-historica.html). As APIs
// continuam em /api/ia-service/base-historica (rotina svc-base-historica).
app.get('/app/ia-service/jaade-primeiro-atendimento.html', requireIaService, (req, res) => {
  res.sendFile(require('path').join(APPS.iaService.frontendDir, 'base-historica.html'));
});

// Skin Aurora: login e página inicial para todos; dentro dos sistemas, só para quem está nela. Os demais
// seguem para as pastas abaixo, sem mudança.
const aparencia = require('./apps/IAHUB/backend/aparencia');
app.use('/api/empresas/selecionar', aparencia.lembrarEmpresa);
app.use('/api/usuarios', aparencia.esquecerUsuario);
aparencia.registrarPaginas(app, [
  { rotas: ['/login.html'], tela: 'login', arquivo: 'login.html', dirs: LEGACY_STATIC_DIRS },
  { rotas: ['/iahub.html'], tela: 'hub', arquivo: 'iahub.html', dirs: LEGACY_STATIC_DIRS },
  { rotas: ['/app/ia-service/shell.html'], tela: 'shell', arquivo: 'shell.html', dirs: APPS.iaService.staticDirs, guarda: requireIaService },
  { rotas: ['/app/ia-command/shell.html'], tela: 'shell', arquivo: 'shell.html', dirs: APPS.iaCommand.staticDirs, guarda: requireIaCommand },
  { rotas: ['/app/ia-recruit/shell.html', '/app/recrutamento/shell.html'], tela: 'shell', arquivo: 'shell.html', dirs: APPS.iaRecruit.legacyStaticDirs, guarda: requireRecrutamento },
  { rotas: ['/app/ia-administracao/administracao.html', '/administracao.html'], tela: 'gestao', arquivo: 'administracao.html', dirs: APPS.iaAdministracao.legacyStaticDirs, guarda: requireIaAdmin },
  { rotas: ['/app/master-crypto/shell.html'], tela: 'shell', arquivo: 'shell.html', dirs: APPS.masterCrypto.staticDirs, guarda: requireMasterCrypto, soClassica: true },
]);

mountStaticDirs('/app/ia-recruit', requireRecrutamento, APPS.iaRecruit.legacyStaticDirs);
mountStaticDirs('/app/recrutamento', requireRecrutamento, APPS.iaRecruit.legacyStaticDirs);
mountStaticDirs('/app/ia-administracao', requireIaAdmin, APPS.iaAdministracao.legacyStaticDirs);
mountStaticDirs('/app/ia-command', requireIaCommand, APPS.iaCommand.staticDirs);
mountStaticDirs('/app/master-crypto', requireMasterCrypto, APPS.masterCrypto.staticDirs);
mountStaticDirs('/app/ia-service', requireIaService, APPS.iaService.staticDirs);

// ── Arquivos estáticos ────────────────────────────────────────────────────────
// Uploads têm timestamp no nome (imutáveis) — cache de 1 ano no browser.
app.use('/uploads', express.static(iahubData.appDataDir('uploads'), {
  etag: true,
  lastModified: true,
  setHeaders(res) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  },
}));
for (const dir of LEGACY_STATIC_DIRS) {
  app.use(express.static(dir, _staticOpts()));
}
app.use('/vendor/tabulator', express.static(path.join(__dirname, 'apps', 'IA Talk', 'frontend', 'vendor', 'tabulator'), _staticOpts()));

// ── Log em arquivo ────────────────────────────────────────────────────────────
const LOG_DIR        = path.join(__dirname, 'logs');
const EMAIL_LOG_FILE = path.join(LOG_DIR, 'emailcurriculo_<empresa_id>.log');

fs.mkdirSync(LOG_DIR, { recursive: true });

function migrarLogLegado(origemRelativa, destinoNome) {
  const origem = path.join(__dirname, origemRelativa);
  if (!fs.existsSync(origem)) return;

  let destino = path.join(LOG_DIR, destinoNome);
  if (fs.existsSync(destino)) {
    const ext = path.extname(destinoNome);
    const base = path.basename(destinoNome, ext);
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    destino = path.join(LOG_DIR, `${base}_migrado_${stamp}${ext}`);
  }
  try { fs.renameSync(origem, destino); } catch (_) {}
}

migrarLogLegado('emailcurriculo.log', 'emailcurriculo.log');
migrarLogLegado(path.join('apps', 'IAHUB', 'data', 'auditoria.log'), 'auditoria.log');
migrarLogLegado(path.join('data', 'auditoria.log'), 'auditoria.log');
for (const file of fs.readdirSync(__dirname)) {
  if (/^whatscurriculo_\d+\.log$/i.test(file)) migrarLogLegado(file, file);
}
try {
  const legadoWa = path.join(__dirname, 'whatscurriculo.log');
  if (fs.existsSync(legadoWa)) fs.unlinkSync(legadoWa);
} catch (_) {}

function registrarLog(entry, empresaId) {
  const arquivo = empresaId
    ? path.join(LOG_DIR, `whatscurriculo_${empresaId}.log`)
    : path.join(LOG_DIR, 'system.log');
  const linha = `[${entry.timestamp}] [${(entry.type || 'info').toUpperCase().padEnd(8)}] ${entry.message}\n`;
  try { fs.appendFileSync(arquivo, linha, 'utf8'); } catch (_) {}
}

// ── Socket.IO — replay do buffer ao reconectar ────────────────────────────────
let waManager;
let emailSvcMgr;
let iacWaManager;

function getWaManager() {
  if (!waManager) waManager = require('./modules/whatsapp-curriculo/service-manager');
  return waManager;
}

function getEmailSvcMgr() {
  if (!emailSvcMgr) emailSvcMgr = require('./modules/processo-seletivo/email-service-manager');
  return emailSvcMgr;
}

function getIacWaManager() {
  if (!iacWaManager) iacWaManager = require('./apps/IA Command/modules/whatsapp/service-manager');
  return iacWaManager;
}
// Email log file is set per-instance when service starts

function sessaoPodeReceberIaCommand(sess, empresaId) {
  return !!(
    sess?.authenticated &&
    sess.system_code === 'ia-command' &&
    empresaId &&
    sistemasDb.hasUserSystem(sess.user_id, Number(empresaId), 'ia-command')
  );
}

function emitirReplayIaCommand(socket, empresaId) {
  if (!sessaoPodeReceberIaCommand(socket.request.session, empresaId)) return;

  const svc = getIacWaManager().get(empresaId);
  if (svc) {
    svc.getLogBuffer().forEach(entry => socket.emit('iac-log', entry));
    socket.emit('iac-status', { status: svc.getStatus(), empresa_id: empresaId });
    const qr = svc.getQr();
    if (qr) socket.emit('iac-qr', qr);
  } else {
    socket.emit('iac-status', { status: 'stopped', empresa_id: empresaId });
  }
}

io.on('connection', (socket) => {
  const eid = socket.request.session?.empresa_id;

  if (eid) {
    // Entra na sala desta empresa para receber apenas os eventos dela
    socket.join(`emp_${eid}`);

    // Replay do log e status da empresa específica
    const svc = getWaManager().get(eid);
    if (svc) {
      svc.getLogBuffer().forEach(entry => socket.emit('log', entry));
      socket.emit('status', {
        status:       svc.getStatus(),
        empresa_id:   svc.getEmpresaId(),
        empresa_nome: svc.getEmpresaNome(),
      });
      const qr = svc.getQr();
      if (qr) socket.emit('qr', qr);
    } else {
      socket.emit('status', { status: 'stopped', empresa_id: null, empresa_nome: null });
    }
  }

  const emailSvc = eid ? getEmailSvcMgr().get(eid) : null;
  if (emailSvc) {
    emailSvc.getLogBuffer().forEach(entry => socket.emit('email-log', entry));
    socket.emit('email-status', emailSvc.getStatus());
  } else {
    socket.emit('email-status', 'stopped');
  }

  // IA Command — replay apenas quando o sistema selecionado for o IA Command.
  if (eid) emitirReplayIaCommand(socket, eid);

  // Permite monitorar uma empresa específica (ex.: ?empresa=2) independente da sessão ativa
  socket.on('join-empresa-monitor', ({ empresaId } = {}) => {
    if (!empresaId) return;
    // Usa a sessão já carregada na conexão (síncrono, sem risco de callback falhar)
    const sess = socket.request.session;
    const { empresas: acesso, role } = sess;
    const temAcesso = role === 'admin' || acesso === 'all' ||
      (Array.isArray(acesso) && acesso.includes(Number(empresaId)));
    if (!temAcesso) return;

    [...socket.rooms].filter(r => r !== socket.id && r.startsWith('emp_')).forEach(r => socket.leave(r));
    socket.join(`emp_${empresaId}`);

    // Limpa os logs/status errados que foram enviados na conexão inicial (empresa da sessão)
    socket.emit('clear-monitor');

    const svc = getWaManager().get(empresaId);
    if (svc) {
      svc.getLogBuffer().forEach(entry => socket.emit('log', entry));
      socket.emit('status', { status: svc.getStatus(), empresa_id: svc.getEmpresaId(), empresa_nome: svc.getEmpresaNome() });
      const qr = svc.getQr();
      if (qr) socket.emit('qr', qr);
    } else {
      socket.emit('status', { status: 'stopped', empresa_id: null, empresa_nome: null });
    }
    const emailSvc = getEmailSvcMgr().get(empresaId);
    if (emailSvc) {
      emailSvc.getLogBuffer().forEach(entry => socket.emit('email-log', entry));
      socket.emit('email-status', emailSvc.getStatus());
    } else {
      socket.emit('email-status', 'stopped');
    }

    emitirReplayIaCommand(socket, empresaId);
  });

  // Console do Servidor — cliente solicita entrar na sala e recebe replay do buffer
  socket.on('join-iac-console', () => {
    const sess = socket.request.session;
    if (!sess?.authenticated) return;
    if (sess.role !== 'admin') {
      const empresaId = Number(sess.empresa_id || 0);
      const rotinas = empresaId ? permissoesDb.getRotinas(sess.user_id, empresaId) : [];
      if (!Array.isArray(rotinas) || !rotinas.includes('iac-console-servidor')) return;
    }
    socket.join('iac-console');
    _consoleBuffer.forEach(entry => socket.emit('iac-console', entry));
  });

  // Permite que o frontend force o ingresso na sala correta após auth assincrona
  socket.on('join-empresa', () => {
    socket.request.session.reload((err) => {
      if (err) return;
      const freshEid = socket.request.session?.empresa_id;
      if (!freshEid) return;
      // Sai de salas antigas de empresa e entra na correta
      [...socket.rooms].filter(r => r !== socket.id && r.startsWith('emp_')).forEach(r => socket.leave(r));
      socket.join(`emp_${freshEid}`);
      // Envia replay para este socket
      const svc = getWaManager().get(freshEid);
      if (svc) {
        svc.getLogBuffer().forEach(entry => socket.emit('log', entry));
        socket.emit('status', {
          status:       svc.getStatus(),
          empresa_id:   svc.getEmpresaId(),
          empresa_nome: svc.getEmpresaNome(),
        });
        const qr = svc.getQr();
        if (qr) socket.emit('qr', qr);
      } else {
        socket.emit('status', { status: 'stopped', empresa_id: null, empresa_nome: null });
      }
      const freshEmailSvc = getEmailSvcMgr().get(freshEid);
      if (freshEmailSvc) {
        freshEmailSvc.getLogBuffer().forEach(entry => socket.emit('email-log', entry));
        socket.emit('email-status', freshEmailSvc.getStatus());
      } else {
        socket.emit('email-status', 'stopped');
      }

      emitirReplayIaCommand(socket, freshEid);
    });
  });

  // Permite que o frontend entre na sala de um canal específico (para monitorar WS workers)
  socket.on('join-channel', (channelId) => {
    if (!channelId || typeof channelId !== 'string') return;
    socket.join(`channel_${channelId}`);
  });

  socket.on('leave-channel', (channelId) => {
    if (!channelId || typeof channelId !== 'string') return;
    socket.leave(`channel_${channelId}`);
  });
});

// ── Módulo Auth ───────────────────────────────────────────────────────────────
require('./modules/auth/routes')(app);

// ── Módulo Configurações ──────────────────────────────────────────────────────
require('./modules/configuracoes/routes')(app, { requireAuth, requireAdmin, requireEmpresa });

// ── Módulo IA — uso, custos estimados e saldo manual ───────────────────────────
require('./modules/ia/routes')(app, { requireAuth, requireEmpresa });

// ── Módulo Empresa Context (deve vir ANTES de /empresas para não ser sobreposto por /:id) ──
require('./modules/empresa-context/routes')(app, { requireAuth });

// ── Módulo Empresas ───────────────────────────────────────────────────────────
require('./modules/empresas/routes')(app, { requireAuth });

// ── Módulo Usuários ───────────────────────────────────────────────────────────
require('./modules/usuarios/routes')(app, { requireAuth });

// ── Módulo Permissões ─────────────────────────────────────────────────────────
require('./modules/permissoes/routes')(app, { requireAuth });

// ── Módulo Sistemas ───────────────────────────────────────────────────────────
require('./modules/sistemas/routes')(app, { requireAuth, requireAdmin });
// Aparência por usuário (Clássica x Aurora), favoritas, recentes e última empresa.
aparencia.registrar(app, {
  requireAuth, requireAdmin, sistemasDb, permissoesDb,
  usuariosDb: require('./apps/IAHUB/backend/usuarios/database'),
  crud: require('./apps/IAHUB/backend/crud'),
  registrarAuditoria: require('./modules/auth/database').registrarAuditoria,
});
// Entrada no IA Talk pelo card (ticket assinado; o IA Talk é um processo próprio).
require('./apps/IAHUB/backend/ia-talk-entrada').registrar(app, { requireAuth });
// Entrada no IA Licita pelo card (ticket assinado; o IA Licita é um processo próprio).
require('./apps/IAHUB/backend/ia-licita-entrada').registrar(app, { requireAuth });

// ── Módulo Segurança ──────────────────────────────────────────────────────────
require('./modules/seguranca/routes')(app, { requireAuth });

// IAHub Platform - configuracao central inspirada no IA Command
require('./apps/IAHUB/backend/platform-routes')(app, { requireAuth, requireAdmin, contextoEmpresa: embedResolvers.contextoEmpresa });
require('./apps/IAHUB/backend/pessoas/rotas').registrar(app, { requireAuth, requireAdmin });

// ── IA Command ────────────────────────────────────────────────────────────────
require('./apps/IA Command/modules/database').inicializarDB();
require('./apps/IA Command/modules/routes')(app, { requireAuth, requireIaCommand, io });

// ── IA Service ────────────────────────────────────────────────────────────────
// Banco proprio e exclusivo (ia-service.db) — nunca compartilha tabelas com o
// IA Command. Ver IA_SERVICE_ANALISE_IAHUB_COMMAND.md e IA_SERVICE_ETAPA1_IMPLEMENTACAO.md.
require('./apps/IA Service/backend/database').inicializarDB();
try {
  const resultadoCargaNoticias = require('./apps/IA Service/backend/services/noticias-carga-inicial').executar(require('./apps/IAHUB/backend/empresas/database').listar());
  console.log('[IA Service] Carga inicial de notícias:', resultadoCargaNoticias.situacao);
} catch (erro) {
  console.error('[IA Service] Carga inicial de notícias não realizada:', erro.message);
}
// Habilitar o indexador em somente uma instância; a consulta tem opção própria.
require('./apps/IA Service/backend/services/base-conhecimento-vetores-service').iniciarIndexacao();
require('./apps/IA Service/backend/routes')(app, { requireAuth, requireIaService });
require('./apps/IA Service/backend/routes/login-externo-routes')(app);
require('./apps/IA Service/backend/routes/externo-routes')(app);
// Chat interno do J2A: tempo real em namespace próprio do Socket.IO (ver chat-interno-realtime.js).
require('./apps/IA Service/backend/services/chat-interno-realtime').iniciar(io, { sessionMiddleware });
// Limpeza diária de anexos de chamados encerrados (só simula, salvo SVC_LIMPEZA_ANEXOS_MODO=apagar).
require('./apps/IA Service/backend/services/limpeza-anexos-encerrados-service').iniciarAgendamento();
// Jaade no Primeiro Atendimento: só roda nas fontes em que foi ligada (Base Histórica → Jaade).
// Quem agenda (site ou serviço IAHub-Jobs) é escolhido na tela Jobs; com o
// serviço no comando, o agendador do site fica em espera e reassume se ele sumir.
require('./apps/IA Service/backend/services/jade-pa-service').iniciarAgendamento();
// Coleta de Error.log e aberturas por e-mail/WhatsApp da Jaade, fora da trava do PA:
// mesma autoridade (site ou IAHub-Jobs) e mesmas chaves do cadastro da Jaade.
require('./apps/IA Service/backend/services/jaade-auxiliares').iniciarAgendamento();
// Jaade pelo WhatsApp (piloto 1.0): webhook → fila → conversa → resposta pelo IA Talk, em tempo real.
// Inerte até ligar iatalk.jaade.ativo e iatalk.jaade.atendimento na empresa (Parâmetros por Empresa).
require('./apps/IA Service/backend/services/jaade-talk-execucao').iniciar();

// ── Serviço de jobs (IAHub-Jobs): tela, API e vigia do serviço ───────────────
// A tela abre na IA Gestão e dentro dos sistemas (menu Jobs): endereço próprio,
// só administrador do IAHub, sem depender do sistema selecionado na sessão.
app.get('/iahub/jobs', requireAdminPage, (_req, res) => {
  res.sendFile(path.join(__dirname, 'apps', 'IA Administracao', 'frontend', 'jobs.html'));
});
require('./modules/jobs/routes').registrar(app, { requireAuth, requireAdmin });

// ── Parâmetros por Empresa (IA Gestão): tela e API, só administrador ─────────
// Guia de uso de Jobs e Parâmetros (mesmo padrão do guia do IA Command).
app.get('/iahub/guia-jobs', requireAdminPage, (_req, res) => {
  res.sendFile(path.join(__dirname, 'apps', 'IA Administracao', 'frontend', 'guia-jobs.html'));
});
app.get('/iahub/parametros', requireAdminPage, (_req, res) => {
  res.sendFile(path.join(__dirname, 'apps', 'IA Administracao', 'frontend', 'parametros.html'));
});
app.get('/iahub/console-servidor', requireAdminPage, (_req, res) => {
  res.sendFile(path.join(__dirname, 'apps', 'IA Administracao', 'frontend', 'console-servidor.html'));
});
require('./apps/IAHUB/backend/parametros/routes').registrar(app, { requireAuth, requireAdmin });
// Central de APIs (IA Gestão): catálogo, cadastro, testes e mapa de uso.
require('./apps/IAHUB/backend/central-apis/rotas').registrar(app, { requireAuth, requireAdmin, requireAdminPage });
require('./modules/jobs/vigia').iniciar();

// ── Master Crypto AI ─────────────────────────────────────────────────────────
const masterCryptoService = require('./apps/Master Crypto/backend/service-manager');
masterCryptoService.start().then(status => {
  console.log(`[Master Crypto] ${status.state}: ${status.message}`);
}).catch(err => {
  console.error('[Master Crypto] Falha ao iniciar motor Python:', err.message);
});
app.use('/api/master-crypto', require('./apps/Master Crypto/backend/routes'));

[
  '/api/service',
  '/api/config',
  '/api/meta',
  '/api/curriculos',
  '/api/stats',
  '/api/ps',
  '/api/email-geral',
  '/api/email-service',
  '/api/funcoes',
  '/api/vagas',
  '/api/analisador',
  '/api/pesos-pontuacao',
  '/api/analises',
  '/api/equivalencias',
  '/api/integracoes/se',
  '/api/integracoes/se-funcao',
  '/api/integracoes/se-vaga',
  '/api/se-api',
].forEach(prefix => app.use(prefix, requireRecrutamento));

// ── Módulo Monitoramento (WhatsApp Currículo) ─────────────────────────────────
require('./modules/whatsapp-curriculo/routes')(app, { requireAuth, requireEmpresa, registrarLog, io });

// ── Módulo Processo Seletivo ──────────────────────────────────────────────────
require('./modules/processo-seletivo/routes')(app, { requireAuth, requireEmpresa, registrarLog, io });

// ── Módulo Analisador de Currículos ───────────────────────────────────────────
require('./modules/analisador-curriculos/routes')(app, { requireAuth, requireEmpresa, registrarLog, io });

// ── Módulo Integrações › SE Currículo ─────────────────────────────────────────
require('./modules/integracoes/SECurriculo/routes')(app, { requireAuth, requireEmpresa, registrarLog });

// ── Módulo Integrações › SE Função ────────────────────────────────────────────
app.use(require('express').static(require('path').join(__dirname, 'modules', 'integracoes', 'SEFuncao', 'frontend')));
require('./modules/integracoes/SEFuncao/routes')(app, { requireAuth, requireEmpresa, registrarLog });

// ── Módulo Integrações › SE Vaga ──────────────────────────────────────────────
app.use(require('express').static(require('path').join(__dirname, 'modules', 'integracoes', 'SEVaga', 'frontend')));
require('./modules/integracoes/SEVaga/routes')(app, { requireAuth, requireEmpresa, registrarLog });

// ── Módulo Integrações › SE API Configurador ──────────────────────────────────
app.use(require('express').static(require('path').join(__dirname, 'modules', 'integracoes', 'SEApiConfigurator', 'frontend')));
require('./modules/integracoes/SEApiConfigurator/routes')(app, { requireAuth, requireEmpresa, registrarLog });

// ── Exportação do Guia em PDF via Puppeteer ───────────────────────────────────
const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

app.get('/guia/exportar-pdf', async (req, res) => {
  if (!puppeteer) return res.status(503).send('puppeteer-core não está instalado.');
  let browser;
  try {
    browser = await puppeteer.launch({
      executablePath: CHROME_PATH,
      headless: 'new',
      args: ['--no-first-run', '--disable-extensions'],
    });
    const page = await browser.newPage();

    // Bloqueia websockets/socket.io para não impedir networkidle0
    await page.setRequestInterception(true);
    page.on('request', r => {
      if (r.resourceType() === 'websocket' || r.url().includes('socket.io')) r.abort();
      else r.continue();
    });

    await page.goto(`http://127.0.0.1:${process.env.PORT || 3000}/guia/`, {
      waitUntil: 'networkidle0',
      timeout: 30000,
    });

    const title = await page.title();
    console.log(`[Guia PDF] Página carregada: "${title}"`);

    // Aguarda carregarScreenshots() resolver todos os placeholders
    await page.waitForFunction(
      () => document.querySelectorAll('.screenshot-placeholder:not(.ph-loaded):not(.ph-empty)').length === 0,
      { timeout: 10000 }
    ).catch(() => {});

    const pdfRaw = await page.pdf({
      format: 'A4',
      margin: { top: '16mm', right: '14mm', bottom: '16mm', left: '14mm' },
      printBackground: true,
    });
    const pdf = Buffer.from(pdfRaw);

    console.log(`[Guia PDF] Gerado: ${pdf.length} bytes | Header: ${pdf.slice(0,5).toString()}`);

    if (!pdf.slice(0, 4).toString().startsWith('%PDF')) {
      throw new Error('PDF gerado inválido — header incorreto');
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="guia-iahub.pdf"');
    res.setHeader('Content-Length', pdf.length);
    res.end(pdf);
  } catch (err) {
    console.error('[Guia PDF] ERRO:', err.message);
    res.status(500).send(`Erro ao gerar o PDF: ${err.message}`);
  } finally {
    if (browser) await browser.close();
  }
});

// ── Exportacao do Guia IA Command em PDF ─────────────────────────────────────
app.get('/app/ia-command/guia/exportar-pdf', requireIaCommand, async (req, res) => {
  if (!puppeteer) return res.status(503).send('puppeteer-core nao esta instalado.');
  let browser;
  try {
    browser = await puppeteer.launch({
      executablePath: CHROME_PATH,
      headless: 'new',
      args: ['--no-first-run', '--disable-extensions'],
    });
    const page = await browser.newPage();
    if (req.headers.cookie) {
      await page.setExtraHTTPHeaders({ cookie: req.headers.cookie });
    }

    await page.setRequestInterception(true);
    page.on('request', r => {
      if (r.resourceType() === 'websocket' || r.url().includes('socket.io')) r.abort();
      else r.continue();
    });

    await page.goto(`http://127.0.0.1:${process.env.PORT || 3000}/app/ia-command/guia/index.html`, {
      waitUntil: 'networkidle0',
      timeout: 30000,
    });

    const pdfRaw = await page.pdf({
      format: 'A4',
      margin: { top: '16mm', right: '14mm', bottom: '16mm', left: '14mm' },
      printBackground: true,
    });
    const pdf = Buffer.from(pdfRaw);

    if (!pdf.slice(0, 4).toString().startsWith('%PDF')) {
      throw new Error('PDF gerado invalido - header incorreto');
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="guia-ia-command.pdf"');
    res.setHeader('Content-Length', pdf.length);
    res.end(pdf);
  } catch (err) {
    console.error('[IA Command Guia PDF] ERRO:', err.message);
    res.status(500).send(`Erro ao gerar o PDF: ${err.message}`);
  } finally {
    if (browser) await browser.close();
  }
});

// Exportacao do Manual exclusivo do Chat IA Service (J2A)
app.get('/iaservice/guia/exportar-pdf', async (req, res) => {
  if (!puppeteer) return res.status(503).send('puppeteer-core nao esta instalado.');
  let browser;
  try {
    browser = await puppeteer.launch({
      executablePath: CHROME_PATH,
      headless: 'new',
      args: ['--no-first-run', '--disable-extensions'],
    });
    const page = await browser.newPage();

    await page.goto(`http://127.0.0.1:${process.env.PORT || 3000}/iaservice/guia`, {
      waitUntil: 'networkidle0',
      timeout: 30000,
    });

    const pdfRaw = await page.pdf({
      format: 'A4',
      margin: { top: '14mm', right: '12mm', bottom: '14mm', left: '12mm' },
      printBackground: true,
    });
    const pdf = Buffer.from(pdfRaw);

    if (!pdf.slice(0, 4).toString().startsWith('%PDF')) {
      throw new Error('PDF gerado invalido - header incorreto');
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="manual-chat-ia-service.pdf"');
    res.setHeader('Content-Length', pdf.length);
    res.end(pdf);
  } catch (err) {
    console.error('[IA Service Chat Manual PDF] ERRO:', err.message);
    res.status(500).send(`Erro ao gerar o PDF: ${err.message}`);
  } finally {
    if (browser) await browser.close();
  }
});

// ── Inicia servidor ───────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`\n🌐 IAHub rodando em http://localhost:${PORT}\n`);
  console.log(`   Log WA:    ${LOG_DIR}/whatscurriculo_<empresa_id>.log`);
  console.log(`   Log Email: ${EMAIL_LOG_FILE}\n`);
});
