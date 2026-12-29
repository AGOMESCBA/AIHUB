const { verificarCredenciais, requireAuth } = require('./index');
const tentativas  = require('./tentativas');
const { registrarAuditoria } = require('./database');
const usuariosDb = require('../usuarios/database');

function obterIp(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim()
    || req.socket?.remoteAddress
    || 'desconhecido';
}

function _trocaObrigatoriaLigada() {
  try { return require('../seguranca/database').getConfig().senha_troca_primeiro_acesso === true; }
  catch (_) { return false; }
}

// O aviso depende só do total de falhas do IP: nunca revela se o usuário digitado existe.
const AVISAR_QUANDO_RESTAREM = 2;

function _mensagemBloqueio(ip) {
  const min = tentativas.minutosRestantes(ip);
  return `Acesso bloqueado por tentativas excessivas. Tente novamente em ${min} ${min === 1 ? 'minuto' : 'minutos'}.`;
}

function _mensagemFalha(restantes) {
  const base = 'Usuário ou senha inválidos';
  if (restantes > AVISAR_QUANDO_RESTAREM) return base;
  return restantes === 1
    ? `${base}. Resta 1 tentativa antes do bloqueio.`
    : `${base}. Restam ${restantes} tentativas antes do bloqueio.`;
}

module.exports = function registerAuthRoutes(app) {

  // ── Login ──────────────────────────────────────────────────────────────────
  app.post('/api/login', async (req, res) => {
    const ip = obterIp(req);

    // Bloqueio por IP
    if (tentativas.estaBloqueado(ip)) {
      registrarAuditoria({ usuario: req.body?.user || '?', acao: 'login_bloqueado', ip });
      return res.status(429).json({ error: _mensagemBloqueio(ip) });
    }

    const { user, pass } = req.body || {};

    // Validação de entrada
    if (!user || !pass || typeof user !== 'string' || typeof pass !== 'string') {
      return res.status(400).json({ error: 'Usuário e senha são obrigatórios' });
    }

    const usuario = await verificarCredenciais(user.trim(), pass);

    if (!usuario) {
      const r = tentativas.registrarFalha(ip);
      registrarAuditoria({ usuario: user, acao: 'login_falha', ip, detalhes: `tentativa ${r.count}` });
      if (r.bloqueado) {
        return res.status(429).json({ error: _mensagemBloqueio(ip) });
      }
      return res.status(401).json({ error: _mensagemFalha(r.restantes) });
    }

    // Sucesso — regenera o ID de sessão para prevenir fixação
    req.session.regenerate((err) => {
      if (err) return res.status(500).json({ error: 'Erro interno de sessão' });

      req.session.authenticated = true;
      req.session.user          = usuario.usuario;
      req.session.user_id       = usuario.id;
      req.session.role          = usuario.role;
      req.session.empresas      = usuario.empresas;
      // Troca obrigatória (2026-12-06): senha definida pelo administrador e
      // ainda não trocada pelo usuário. Só vale com a chave ligada em
      // IA Gestão › Segurança; o bloqueio das telas fica no index.js.
      if (usuario.trocar_senha === true && _trocaObrigatoriaLigada()) req.session.trocar_senha = true;

      tentativas.resetar(ip);
      registrarAuditoria({ usuario: usuario.usuario, acao: 'login_sucesso', ip });

      req.session.save((saveErr) => {
        if (saveErr) return res.status(500).json({ error: 'Erro ao salvar sessão' });
        res.json({ ok: true, user: usuario.usuario, role: usuario.role });
      });
    });
  });

  // ── Logout ─────────────────────────────────────────────────────────────────
  app.post('/api/logout', (req, res) => {
    const ip      = obterIp(req);
    const usuario = req.session?.user || 'desconhecido';
    registrarAuditoria({ usuario, acao: 'logout', ip });
    req.session.destroy(() => {
      res.clearCookie('connect.sid', { path: '/', httpOnly: true, sameSite: 'strict' });
      res.json({ ok: true });
    });
  });

  // ── Sessão atual ───────────────────────────────────────────────────────────
  app.get('/api/me', requireAuth, (req, res) => {
    const usuario = usuariosDb.buscarPorId(req.session.user_id) || {};
    res.json({
      user:         req.session.user,
      user_id:      req.session.user_id,
      nome:         usuario.nome || req.session.user,
      email:        usuario.email || '',
      role:         req.session.role,
      empresas:     req.session.empresas,
      empresa_id:   req.session.empresa_id   ?? null,
      empresa_nome: req.session.empresa_nome ?? null,
      trocar_senha: req.session.trocar_senha === true,
    });
  });

};
