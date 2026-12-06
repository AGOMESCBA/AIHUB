'use strict';

// Entrada no IA Licita pelo card do IAHub. O IA Licita é um processo separado (não
// compartilha a sessão do Hub): aqui o Hub confere a permissão e assina um
// ticket Ed25519 de 60 s, de uso único; o IA Licita confere com a chave pública e
// cria a própria sessão (apps/IA Licita/backend/acesso/ticket-hub.js).

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const iahubData = require('./data-paths');
const sistemasDb = require('./sistemas/database');
const usuariosDb = require('./usuarios/database');
const empresasDb = require('./empresas/database');
const permissoesDb = require('./permissoes/database');

const VALIDADE_SEG = 60;

function pastaChaves() {
  return iahubData.appDataDir('ia-licita');
}

function carregarOuCriarChaves(dir = pastaChaves()) {
  const privada = path.join(dir, 'ticket-privada.pem');
  const publica = path.join(dir, 'ticket-publica.pem');
  if (!fs.existsSync(privada) || !fs.existsSync(publica)) {
    fs.mkdirSync(dir, { recursive: true });
    const par = crypto.generateKeyPairSync('ed25519');
    try {
      fs.writeFileSync(privada, par.privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 });
      fs.writeFileSync(publica, par.publicKey.export({ type: 'spki', format: 'pem' }), { flag: 'w' });
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
  return crypto.createPrivateKey(fs.readFileSync(privada, 'utf8'));
}

// Cada empresa leva as rotinas do usuário NAQUELA empresa: ao trocar de empresa dentro do IA Licita,
// as permissões passam a ser as da nova empresa (antes ficavam as da empresa de entrada).
function empresasLiberadasLicita(usuario) {
  const admin = usuario.role === 'admin';
  return empresasDb.listar()
    .filter((e) => sistemasDb.hasUserSystem(usuario.id, e.id, 'ia-licita'))
    .map((e) => ({
      id: String(e.id),
      nome: e.razao_social || e.nome || '',
      rotinas: admin ? null : (permissoesDb.getRotinas(usuario.id, e.id) || []).filter((r) => String(r).startsWith('licita-')),
    }));
}

function assinarTicket({ usuario, empresa, rotinas = null, empresasDisponiveis = [] }, { chavePrivada, agoraSeg = Math.floor(Date.now() / 1000) }) {
  const payload = {
    v: 1,
    jti: crypto.randomBytes(16).toString('base64url'),
    iat: agoraSeg,
    exp: agoraSeg + VALIDADE_SEG,
    usuario: {
      id: String(usuario.id),
      nome: usuario.nome || usuario.usuario || '',
      email: usuario.email || null,
      admin: usuario.role === 'admin',
    },
    empresa: {
      id: String(empresa.id),
      nome: empresa.razao_social || empresa.nome || '',
    },
    rotinas: usuario.role === 'admin' ? null : (Array.isArray(rotinas) ? rotinas.filter((r) => String(r).startsWith('licita-')) : []),
    empresas_disponiveis: empresasDisponiveis,
  };
  const corpo = Buffer.from(JSON.stringify(payload), 'utf8');
  return `${corpo.toString('base64url')}.${crypto.sign(null, corpo, chavePrivada).toString('base64url')}`;
}

function baseLicita() {
  return String(process.env.IA_LICITA_URL || '/app/ia-licita/').replace(/\/+$/, '');
}

function registrar(app, { requireAuth }) {
  app.get('/api/ia-licita/entrar', requireAuth, (req, res) => {
    const empresaId = Number(req.session.empresa_id || 0);
    const voltar = (msg) => res.status(403).type('html').send(
      `<!DOCTYPE html><meta charset="utf-8"><script>sessionStorage.setItem('_iahub_aviso', ${JSON.stringify(msg).replace(/</g, '\\u003c')});location.replace('/iahub.html');</script>`
    );

    if (!empresaId) return voltar('Selecione uma empresa antes de abrir o IA Licita.');
    if (!sistemasDb.hasUserSystem(req.session.user_id, empresaId, 'ia-licita')) {
      return voltar('O IA Licita não está liberado para você nesta empresa.');
    }

    const usuario = usuariosDb.buscarPorId(req.session.user_id);
    const empresa = empresasDb.buscarPorId(empresaId);
    if (!usuario || !empresa) return voltar('Não foi possível identificar o usuário ou a empresa.');

    const rotinas = permissoesDb.getRotinas(req.session.user_id, empresaId) || [];
    const pessoa = { ...usuario, role: req.session.role || usuario.role };
    const empresasDisponiveis = empresasLiberadasLicita(pessoa);
    const ticket = assinarTicket({ usuario: pessoa, empresa, rotinas, empresasDisponiveis }, { chavePrivada: carregarOuCriarChaves() });

    res.set('Cache-Control', 'no-store');
    res.redirect(`${baseLicita()}/api/publico/entrar-hub?ticket=${encodeURIComponent(ticket)}`);
  });
}

module.exports = { registrar, assinarTicket, carregarOuCriarChaves, VALIDADE_SEG };
