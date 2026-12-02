'use strict';

// J2A Consultoria — Verificação de ticket Ed25519 emitido pelo IAHub e cookie de sessão assinado do IA Licita.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('../config');

const jtisUsados = new Map();
const SEGREDO_SESSAO = process.env.IA_LICITA_SESSION_SECRET || crypto.randomBytes(32).toString('hex');

function caminhoChavePublica() {
  return path.join(config.RAIZ_REPO, 'apps', 'IAHUB', 'data', 'ia-licita', 'ticket-publica.pem');
}

function verificarTicketHub(ticket, { caminhoPub = caminhoChavePublica(), agoraSeg = Math.floor(Date.now() / 1000) } = {}) {
  if (!ticket || typeof ticket !== 'string' || !ticket.includes('.')) {
    throw new Error('Ticket inválido.');
  }
  if (!fs.existsSync(caminhoPub)) {
    throw new Error('Chave pública do IAHub não encontrada.');
  }
  const [corpoB64, sigB64] = ticket.split('.');
  const corpoBuf = Buffer.from(corpoB64, 'base64url');
  const sigBuf = Buffer.from(sigB64, 'base64url');
  const pubKey = crypto.createPublicKey(fs.readFileSync(caminhoPub, 'utf8'));

  if (!crypto.verify(null, corpoBuf, pubKey, sigBuf)) {
    throw new Error('Assinatura do ticket inválida.');
  }

  const dados = JSON.parse(corpoBuf.toString('utf8'));
  if (!dados.exp || agoraSeg > dados.exp) {
    throw new Error('Ticket expirado.');
  }
  if (!dados.jti || jtisUsados.has(dados.jti)) {
    throw new Error('Ticket já utilizado.');
  }
  jtisUsados.set(dados.jti, dados.exp);
  if (jtisUsados.size > 500) {
    for (const [k, exp] of jtisUsados.entries()) {
      if (exp < agoraSeg) jtisUsados.delete(k);
    }
  }

  return dados;
}

function assinarSessaoCookie(ctx) {
  const payload = Buffer.from(JSON.stringify({ ...ctx, exp: Date.now() + 12 * 3600 * 1000 }), 'utf8').toString('base64url');
  const hmac = crypto.createHmac('sha256', SEGREDO_SESSAO).update(payload).digest('base64url');
  return `${payload}.${hmac}`;
}

function lerSessaoCookie(cookieHeader) {
  if (!cookieHeader) return null;
  const match = String(cookieHeader).match(/(?:^|;\s*)licita\.sid=([^;]+)/);
  if (!match) return null;
  const [payload, hmac] = decodeURIComponent(match[1]).split('.');
  if (!payload || !hmac) return null;
  const esperado = crypto.createHmac('sha256', SEGREDO_SESSAO).update(payload).digest('base64url');
  if (hmac.length !== esperado.length || !crypto.timingSafeEqual(Buffer.from(hmac), Buffer.from(esperado))) {
    return null;
  }
  const dados = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  if (!dados.exp || Date.now() > dados.exp) return null;
  return dados;
}

module.exports = { verificarTicketHub, assinarSessaoCookie, lerSessaoCookie };
