// Entrada no IA Talk pelo card do IAHub. O IA Talk é um processo separado (não
// compartilha a sessão do Hub): aqui o Hub confere a permissão e assina um
// ticket Ed25519 de 60 s, de uso único; o Talk confere com a chave pública e
// cria a própria sessão (apps/IA Talk/backend/acesso/ticket-hub.js).
//
// Par de chaves gerado uma única vez em apps/IAHUB/data/ia-talk/ (fora do git).
// O Talk lê ticket-publica.pem; a privada nunca sai do Hub.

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
  return iahubData.appDataDir('ia-talk');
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
      if (err.code !== 'EEXIST') throw err; // outro processo criou antes: usa o dele
    }
  }
  return crypto.createPrivateKey(fs.readFileSync(privada, 'utf8'));
}

const ROTINA_CANAIS_TALK = 'talk-canais';

// Empresas que esta pessoa pode colocar num canal do Talk — mesma regra do IA
// Command (apps/IA Command/modules/whatsapp/routes.js, userCanAccessEmpresa):
// a empresa tem o sistema liberado e a pessoa tem o sistema e a rotina de
// canais nela; administrador do IAHub dispensa a rotina, não a liberação.
function empresasParaCanais(usuario) {
  const admin = usuario.role === 'admin';
  return empresasDb.listar()
    .filter(e => sistemasDb.hasUserSystem(usuario.id, e.id, 'ia-talk'))
    .filter(e => admin || (permissoesDb.getRotinas(usuario.id, e.id) || []).includes(ROTINA_CANAIS_TALK))
    .map(e => ({ id: Number(e.id), nome: e.razao_social || e.nome || '' }));
}

// Rotinas talk-* da pessoa em cada empresa liberada: ao trocar de empresa dentro do Talk valem as de lá.
// Empresas com a mesma lista vão juntas e sem o prefixo, porque o ticket viaja na URL (limite do IIS).
function rotinasPorEmpresa(usuario) {
  if (usuario.role === 'admin') return null;
  const grupos = new Map();
  for (const e of empresasDb.listar().filter(e => sistemasDb.hasUserSystem(usuario.id, e.id, 'ia-talk'))) {
    const lista = (permissoesDb.getRotinas(usuario.id, e.id) || []).filter(r => String(r).startsWith('talk-')).map(r => r.slice(5)).sort().join(',');
    if (lista) grupos.set(lista, [...(grupos.get(lista) || []), Number(e.id)]);
  }
  // Com a rotina de canais, os nomes já vão em empresas_canais; sem ela vão aqui (n), para o Talk conhecer a empresa.
  const nome = (id) => { const e = empresasDb.buscarPorId(id); return e?.razao_social || e?.nome || ''; };
  return [...grupos].map(([r, e]) => (r.split(',').includes('canais') ? { r, e } : { r, e, n: e.map(nome) }));
}

// rotinas: as rotinas talk-* liberadas na IA Gestão (Usuários › Permissões) para
// este usuário nesta empresa; null = administrador do IAHub (todas).
// empresasCanais: ver empresasParaCanais (o Talk só vincula empresas desta lista).
function assinarTicket({ usuario, empresa, rotinas = null, empresasCanais = [], rotinasEmpresas = null }, { chavePrivada, agoraSeg = Math.floor(Date.now() / 1000) }) {
  const payload = {
    v: 1,
    jti: crypto.randomBytes(16).toString('base64url'),
    iat: agoraSeg,
    exp: agoraSeg + VALIDADE_SEG,
    usuario: { id: String(usuario.id), nome: usuario.nome || usuario.usuario || '', email: usuario.email || null, celular: usuario.celular || null, admin: usuario.role === 'admin' },
    empresa: { id: Number(empresa.id), nome: empresa.razao_social || empresa.nome || '' },
    rotinas: usuario.role === 'admin' ? null : (Array.isArray(rotinas) ? rotinas.filter(r => String(r).startsWith('talk-')) : []),
    ...(Array.isArray(rotinasEmpresas) && usuario.role !== 'admin' ? { rotinas_empresas: rotinasEmpresas } : {}),
    empresas_canais: (Array.isArray(empresasCanais) ? empresasCanais : []).map(e => ({ id: Number(e.id), nome: String(e.nome || '') })),
  };
  const corpo = Buffer.from(JSON.stringify(payload), 'utf8');
  return `${corpo.toString('base64url')}.${crypto.sign(null, corpo, chavePrivada).toString('base64url')}`;
}

// Endereço do IA Talk: em produção o nginx encaminha /app/ia-talk/; em
// desenvolvimento IA_TALK_URL aponta o processo local (ex.: http://127.0.0.1:3050/app/ia-talk/).
function baseLocalTalk(req) {
  const base = String(process.env.IA_TALK_URL || '/app/ia-talk/').replace(/\/+$/, '');
  // Cookies são compartilhados entre portas do mesmo host, mas não entre
  // localhost e 127.0.0.1. Limitar a adaptação aos dois destinos locais.
  if (process.env.NODE_ENV !== 'production' &&
      ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress) &&
      ['http://localhost:3050/app/ia-talk', 'http://127.0.0.1:3050/app/ia-talk'].includes(base) &&
      ['localhost:3000', '127.0.0.1:3000'].includes(req.headers?.host)) {
    return req.headers.host === 'localhost:3000' ? 'http://localhost:3050/app/ia-talk' : 'http://127.0.0.1:3050/app/ia-talk';
  }
  return null;
}

function baseTalk(req) {
  return baseLocalTalk(req) || String(process.env.IA_TALK_URL || '/app/ia-talk/').replace(/\/+$/, '');
}

function registrar(app, { requireAuth }) {
  // Abrir o endereço do Talk pela porta do Hub usa o mesmo serviço local.
  // Não redirecionar APIs, tickets de entrada ou destinos externos.
  app.get(/^\/app\/ia-talk(?:\/(?:shell\.html|[a-z0-9-]+(?:\/atendimento)?)?)?$/, (req, res, next) => {
    const local = baseLocalTalk(req);
    if (!local) return next();
    res.set('Cache-Control', 'no-store');
    return res.redirect(local + req.originalUrl.slice('/app/ia-talk'.length));
  });
  app.get('/api/ia-talk/entrar', requireAuth, (req, res) => {
    const empresaId = Number(req.session.empresa_id || 0);
    const embutido = req.query.embutido === '1';
    const destino = req.query.destino === 'atendimento' ? 'atendimento' : '';
    const voltar = (msg) => {
      if (embutido) {
        const seguro = String(msg).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        return res.status(403).type('html').send(
          `<!DOCTYPE html><html lang="pt-BR"><meta charset="utf-8"><body style="margin:0;display:grid;place-items:center;min-height:100vh;font-family:system-ui,sans-serif;color:#475569;background:transparent;"><div style="padding:24px;text-align:center;font-size:14px;">🔒 ${seguro}</div></body></html>`
        );
      }
      // Mesmo padrão de aviso da tela de sistemas (sessionStorage _iahub_aviso, lido pelo auth.js).
      return res.status(403).type('html').send(
        `<!DOCTYPE html><meta charset="utf-8"><script>sessionStorage.setItem('_iahub_aviso', ${JSON.stringify(msg).replace(/</g, '\\u003c')});location.replace('/iahub.html');</script>`);
    };
    if (!empresaId) return voltar('Selecione uma empresa antes de abrir o IA Talk.');
    if (!sistemasDb.hasUserSystem(req.session.user_id, empresaId, 'ia-talk')) return voltar('O IA Talk não está liberado para você nesta empresa.');
    const usuario = usuariosDb.buscarPorId(req.session.user_id);
    const empresa = empresasDb.buscarPorId(empresaId);
    if (!usuario || !empresa) return voltar('Não foi possível identificar o usuário ou a empresa.');
    const rotinas = permissoesDb.getRotinas(req.session.user_id, empresaId) || [];
    const pessoa = { ...usuario, role: req.session.role || usuario.role };
    if (destino === 'atendimento' && pessoa.role !== 'admin' && !rotinas.includes('talk-atendimento')) {
      return voltar('Você não possui permissão na rotina de Atendimento do IA Talk nesta empresa.');
    }
    const ticket = assinarTicket({ usuario: pessoa, empresa, rotinas, empresasCanais: empresasParaCanais(pessoa), rotinasEmpresas: rotinasPorEmpresa(pessoa) }, { chavePrivada: carregarOuCriarChaves() });
    res.set('Cache-Control', 'no-store');
    const qsDestino = destino ? `&destino=${encodeURIComponent(destino)}` : '';
    res.redirect(`${baseTalk(req)}/api/publico/entrar-hub?ticket=${encodeURIComponent(ticket)}${qsDestino}`);
  });
}

module.exports = { registrar, assinarTicket, carregarOuCriarChaves, empresasParaCanais, rotinasPorEmpresa, VALIDADE_SEG };
