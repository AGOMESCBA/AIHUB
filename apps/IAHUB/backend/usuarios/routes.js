const db = require('./database');
const politicaSenha = require('./politica-senha');

// Encerra as sessões do usuário no IAHub (menos a atual). Falha aqui não impede a troca de senha.
function encerrarSessoes(req, userId) {
  try { return req.sessionStore?.destruirSessoesDoUsuario?.(userId, req.sessionID) || 0; } catch (_) { return 0; }
}
const { requireAdmin } = require('../auth');

// 2026-10-28: gravação e leitura de cadastro só para admin. Antes bastava
// estar logado — um usuário comum conseguia, chamando a API direto, criar um
// admin, se promover ou dar rotinas a si mesmo (achado na auditoria de
// segurança do IA Service). As telas que usam estas rotas já são de admin.

module.exports = function registerRoutes(app, { requireAuth }) {

  // ── Listar ─────────────────────────────────────────────────────────────────
  app.get('/api/usuarios', requireAuth, requireAdmin, (req, res) => {
    res.json(db.listar());
  });

  // ── Regras da política de senha (qualquer usuário logado) ────────────────
  // Fica ANTES de /api/usuarios/:id, que exige admin e capturaria o caminho.
  app.get('/api/usuarios/regras-senha', requireAuth, (req, res) => {
    res.json(politicaSenha.regras());
  });

  // ── Buscar por ID ──────────────────────────────────────────────────────────
  app.get('/api/usuarios/:id', requireAuth, requireAdmin, (req, res) => {
    const u = db.buscarPorId(req.params.id);
    if (!u) return res.status(404).json({ error: 'Usuário não encontrado' });
    res.json(u);
  });

  // ── Criar ──────────────────────────────────────────────────────────────────
  app.post('/api/usuarios', requireAuth, requireAdmin, async (req, res) => {
    const { nome, usuario, senha, celular, email, role, empresas, erp_telefone, erp_cpf_cnpj, erp_id, erp_tipo } = req.body || {};

    if (!nome?.trim())    return res.status(400).json({ error: 'Nome é obrigatório' });
    if (!usuario?.trim()) return res.status(400).json({ error: 'Usuário é obrigatório' });
    if (!senha?.trim())   return res.status(400).json({ error: 'Senha é obrigatória' });

    // Força da senha conforme IA Gestão › Segurança (politica-senha.js).
    const erroSenha = politicaSenha.validar(senha);
    if (erroSenha) return res.status(400).json({ error: erroSenha });

    try {
      const novo = await db.criar({
        nome:         nome.trim(),
        usuario:      usuario.trim().toLowerCase(),
        senha,
        celular:      (celular      || '').trim(),
        email:        (email        || '').trim(),
        role:         role === 'admin' ? 'admin' : 'usuario',
        empresas:     role === 'admin' ? 'all' : (Array.isArray(empresas) ? empresas : []),
        ativo:        true,
        erp_telefone: (erp_telefone || '').trim(),
        erp_cpf_cnpj: (erp_cpf_cnpj || '').trim(),
        erp_id:       (erp_id       || '').trim().toUpperCase(),
        erp_tipo:     ['vendedor', 'gestor'].includes(erp_tipo) ? erp_tipo : '',
        // Senha definida pelo administrador: o usuário troca no próximo login
        // (só é exigido com "Troca obrigatória" ligada em IA Gestão › Segurança).
        trocar_senha: true,
      });
      res.status(201).json(novo);
    } catch (err) {
      res.status(err.status === 409 ? 409 : 500).json({ error: err.message });
    }
  });

  // ── Atualizar ──────────────────────────────────────────────────────────────
  app.put('/api/usuarios/:id', requireAuth, requireAdmin, async (req, res) => {
    const { nome, usuario, senha, celular, email, role, empresas, ativo, erp_telefone, erp_cpf_cnpj, erp_id, erp_tipo, versao_anterior } = req.body || {};

    if (!nome?.trim())    return res.status(400).json({ error: 'Nome é obrigatório' });
    if (!usuario?.trim()) return res.status(400).json({ error: 'Usuário é obrigatório' });

    if (senha) {
      const erroSenha = politicaSenha.validar(senha);
      if (erroSenha) return res.status(400).json({ error: erroSenha });
    }
    const proprio = Number(req.params.id) === Number(req.session.user_id);

    const patch = {
      nome:         nome.trim(),
      usuario:      usuario.trim().toLowerCase(),
      celular:      (celular      || '').trim(),
      email:        (email        || '').trim(),
      role:         role === 'admin' ? 'admin' : 'usuario',
      empresas:     role === 'admin' ? 'all' : (Array.isArray(empresas) ? empresas : []),
      ativo:        ativo !== false,
      erp_telefone: (erp_telefone || '').trim(),
      erp_cpf_cnpj: (erp_cpf_cnpj || '').trim(),
      erp_id:       (erp_id       || '').trim().toUpperCase(),
      erp_tipo:     ['vendedor', 'gestor'].includes(erp_tipo) ? erp_tipo : '',
    };
    if (senha) {
      patch.senha = senha;
      if (!proprio) patch.trocar_senha = true;
    }

    try {
      const anterior = versao_anterior && typeof versao_anterior === 'object'
        ? { _versao_nome: versao_anterior.nome, _versao_atualizado_em: versao_anterior.atualizado_em ?? null }
        : undefined;
      const atualizado = await db.atualizar(req.params.id, patch, anterior);
      if (!atualizado) return res.status(404).json({ error: 'Usuário não encontrado' });
      // Senha redefinida (ou usuário inativado): derruba as sessões abertas dele.
      if (senha || patch.ativo === false) encerrarSessoes(req, atualizado.id);
      res.json(atualizado);
    } catch (err) {
      res.status(err.status === 409 ? 409 : 500).json({ error: err.message });
    }
  });

  // ── Alterar senha (rota dedicada) ─────────────────────────────────────────
  app.put('/api/usuarios/:id/senha', requireAuth, requireAdmin, async (req, res) => {
    const { senha, confirmar } = req.body || {};

    if (!senha)           return res.status(400).json({ error: 'Nova senha é obrigatória' });
    if (senha !== confirmar) return res.status(400).json({ error: 'As senhas não conferem' });
    const erroSenha = politicaSenha.validar(senha);
    if (erroSenha) return res.status(400).json({ error: erroSenha });
    const proprio = Number(req.params.id) === Number(req.session.user_id);

    try {
      const atualizado = await db.atualizar(req.params.id, proprio ? { senha } : { senha, trocar_senha: true });
      if (!atualizado) return res.status(404).json({ error: 'Usuário não encontrado' });
      encerrarSessoes(req, atualizado.id);
      require('../auth/database').registrarAuditoria({
        usuario: req.session.user, acao: 'senha_redefinida_admin', ip: req.ip, detalhes: `usuário ${atualizado.usuario}`,
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(err.status === 409 ? 409 : 500).json({ error: err.message });
    }
  });

  // ── Trocar própria senha (usuário logado) ─────────────────────────────────
  // Rotina única de troca de senha de todos os sistemas (tela /minha-conta.html).
  // 2026-12-06: limite de tentativas na senha atual (mesmo módulo e mesma
  // configuração do login, mas com chave por usuário — errar aqui não bloqueia
  // o login de outras pessoas no mesmo IP), recusa senha igual à atual e
  // registra a troca na auditoria de acesso.
  app.post('/api/usuarios/minha-senha', requireAuth, async (req, res) => {
    const { senha_atual, nova_senha } = req.body || {};
    const tentativas = require('../auth/tentativas');
    const { getUsuarioPorLogin, registrarAuditoria } = require('../auth/database');
    const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || 'desconhecido';
    const chave = `senha:${req.session.user_id ?? req.session.user}`;

    if (tentativas.estaBloqueado(chave)) {
      const min = tentativas.minutosRestantes(chave);
      return res.status(429).json({ error: `Muitas tentativas com a senha atual incorreta. Tente novamente em ${min} minuto(s).` });
    }
    if (typeof senha_atual !== 'string' || !senha_atual) return res.status(400).json({ error: 'Informe a senha atual.' });
    const erroSenha = politicaSenha.validar(nova_senha);
    if (erroSenha) return res.status(400).json({ error: erroSenha.replace('A senha', 'A nova senha').replace('Informe a senha.', 'Informe a nova senha.') });

    const bcrypt = require('bcryptjs');
    const user = getUsuarioPorLogin(req.session.user);
    if (!user || !user.senha_hash) return res.status(404).json({ error: 'Usuário não encontrado.' });

    const ok = await bcrypt.compare(senha_atual, user.senha_hash);
    if (!ok) {
      const r = tentativas.registrarFalha(chave);
      registrarAuditoria({ usuario: user.usuario, acao: 'troca_senha_falha', ip, detalhes: `tentativa ${r.count}` });
      if (r.bloqueado) {
        return res.status(429).json({ error: `Muitas tentativas com a senha atual incorreta. Tente novamente em ${tentativas.minutosRestantes(chave)} minuto(s).` });
      }
      return res.status(400).json({ error: 'Senha atual incorreta.' });
    }
    if (senha_atual === nova_senha)
      return res.status(400).json({ error: 'A nova senha deve ser diferente da senha atual.' });

    try {
      await db.atualizar(user.id, { senha: nova_senha, trocar_senha: false }, user);
      tentativas.resetar(chave);
      // Quem estava logado em outro lugar com a senha antiga sai; esta sessão continua.
      const encerradas = encerrarSessoes(req, user.id);
      req.session.trocar_senha = false;
      registrarAuditoria({ usuario: user.usuario, acao: 'troca_senha', ip, detalhes: encerradas ? `${encerradas} outra(s) sessão(ões) encerrada(s)` : '' });
      res.json({ ok: true, sessoes_encerradas: encerradas });
    } catch (err) {
      res.status(err.status === 409 ? 409 : 500).json({ error: 'Não foi possível salvar a nova senha. Tente novamente.' });
    }
  });

  // ── Excluir ────────────────────────────────────────────────────────────────
  app.delete('/api/usuarios/:id', requireAuth, requireAdmin, (req, res) => {
    // Protege o usuário da sessão atual
    if (Number(req.params.id) === req.session.user_id) {
      return res.status(400).json({ error: 'Não é possível excluir o usuário logado' });
    }
    const { versao_anterior } = req.body || {};
    const anterior = versao_anterior && typeof versao_anterior === 'object'
      ? { _versao_nome: versao_anterior.nome, _versao_atualizado_em: versao_anterior.atualizado_em ?? null }
      : undefined;
    try {
      const ok = db.excluir(req.params.id, anterior);
      if (!ok) return res.status(404).json({ error: 'Usuário não encontrado' });
      res.json({ ok: true });
    } catch (err) {
      res.status(err.status === 409 ? 409 : 500).json({ error: err.message });
    }
  });

};

