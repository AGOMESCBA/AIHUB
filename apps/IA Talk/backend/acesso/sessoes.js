'use strict';

// Sessões das pessoas (telas). Token opaco aleatório no cookie; no banco só o
// hash. Validade renovada a cada uso (8 h sem uso derrubam), com teto absoluto
// opcional — mesmo comportamento do chat Protheus do IA Command
// (apps/IA Command/modules/protheus_whatsapp/token-service.js).

const crypto = require('crypto');
const { novoId, agora } = require('../ids');
const { hashSecreto } = require('../seguranca/cifra');
const { Contexto } = require('../repositorios/base');
const { rotinasDe, PAPEIS_DO_TELEFONE } = require('./papeis');
const config = require('../config');

const COOKIE = 'talk.sid';
const INATIVIDADE_MS = 8 * 60 * 60 * 1000;
const TETO_MS = 7 * 24 * 60 * 60 * 1000; // relogar ao menos 1 vez por semana

const hashToken = (token) => hashSecreto(token, 'sessao');

// rotinasHub: rotinas liberadas no IAHub (entrada pelo card de usuário comum); null = vale o papel.
// Formato: { "<id da empresa no IAHub>": [rotinas] }. Lista simples = sessão antiga, só da empresa dela.
function criar(db, { usuarioId, empresaId, origem, ip = null, rotinasHub = null, empresasCanaisHub = null }) {
  const token = crypto.randomBytes(32).toString('base64url');
  const criada = agora();
  db.prepare(`INSERT INTO sessoes (id, token_hash, usuario_id, empresa_id, origem, criada_em, ultimo_uso_em, expira_em, ip, rotinas_hub, empresas_canais_hub)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(novoId('sessao'), hashToken(token), usuarioId, empresaId, origem, criada, criada,
    new Date(Date.now() + INATIVIDADE_MS).toISOString(), ip, rotinasHub ? JSON.stringify(rotinasHub) : null,
    Array.isArray(empresasCanaisHub) ? JSON.stringify(empresasCanaisHub) : null);
  return token;
}

// Rotinas do IAHub nesta empresa. null = vale o papel do Talk; undefined = o IAHub não liberou a empresa.
function rotinasNaEmpresa(bruto, { hubEmpresaId, papel, mesmaEmpresa }) {
  if (!bruto) return null;
  let valor;
  try { valor = JSON.parse(bruto); } catch (_) { return '[]'; }
  if (Array.isArray(valor)) {
    if (mesmaEmpresa) return bruto;
    const doPapel = rotinasDe({ papel }); // sessão antiga: não se sabe o que foi liberado lá
    return JSON.stringify(valor.filter(r => doPapel.includes(r)));
  }
  if (!hubEmpresaId) return null; // empresa só do Talk: o IAHub não decide por ela
  const lista = valor?.[hubEmpresaId];
  return Array.isArray(lista) && lista.length ? JSON.stringify(lista) : undefined;
}

// Devolve { sessao, usuario, membro } válidos ou null. Renova a validade.
function validar(db, token, { agoraMs = Date.now() } = {}) {
  if (!token) return null;
  const s = db.prepare(`
    SELECT s.*, u.nome AS usuario_nome, u.telefone, u.administrador_plataforma, u.situacao AS usuario_situacao,
           e.situacao AS empresa_situacao, e.hub_empresa_id, m.papel, m.situacao AS membro_situacao
      FROM sessoes s
      JOIN usuarios u ON u.id = s.usuario_id
      JOIN empresas e ON e.id = s.empresa_id
      LEFT JOIN membros m ON m.usuario_id = s.usuario_id AND m.empresa_id = s.empresa_id
     WHERE s.token_hash = ?`).get(hashToken(token));
  if (!s || s.revogada_em) return null;
  if (Date.parse(s.expira_em) <= agoraMs || Date.parse(s.criada_em) + TETO_MS <= agoraMs) return null;
  if (s.usuario_situacao !== 'ativo' || s.empresa_situacao !== 'ativa') return null;
  // Sem vínculo ativo com a empresa só entra quem administra a plataforma.
  if ((!s.papel || s.membro_situacao !== 'ativo') && !s.administrador_plataforma) return null;
  if (s.origem === 'telefone' && (!PAPEIS_DO_TELEFONE.includes(s.papel) || s.administrador_plataforma || s.rotinas_hub)) {
    revogar(db, s.id);
    return null;
  }
  s.rotinas_hub_bruto = s.rotinas_hub;
  s.rotinas_hub = rotinasNaEmpresa(s.rotinas_hub, { hubEmpresaId: s.hub_empresa_id, papel: s.papel, mesmaEmpresa: true });
  if (s.rotinas_hub === undefined) s.rotinas_hub = '[]';
  const agoraIso = new Date(agoraMs).toISOString();
  db.prepare('UPDATE sessoes SET ultimo_uso_em = ?, expira_em = ? WHERE id = ?')
    .run(agoraIso, new Date(agoraMs + INATIVIDADE_MS).toISOString(), s.id);
  return s;
}

// Empresa da aba (contratos §4): a mesma sessão, vista em outra empresa. Só com vínculo ativo
// (ou administração da plataforma), com o papel que a pessoa tem LÁ. Devolve null se não puder:
// quem chama recusa, nunca cai na empresa do cabeçalho. Não grava nada na sessão.
function paraEmpresa(db, s, empresaId) {
  if (!s || !empresaId || empresaId === s.empresa_id) return s;
  if (s.origem === 'telefone') return null; // portal do atendente: uma empresa só
  const alvo = db.prepare(`SELECT e.id, e.situacao, e.hub_empresa_id, m.papel, m.situacao AS membro_situacao FROM empresas e
    LEFT JOIN membros m ON m.empresa_id = e.id AND m.usuario_id = ? WHERE e.id = ?`).get(s.usuario_id, String(empresaId));
  if (!alvo || alvo.situacao !== 'ativa') return null;
  const vinculado = !!alvo.papel && alvo.membro_situacao === 'ativo';
  if (!vinculado && !s.administrador_plataforma) return null;
  // As rotinas são as liberadas no IAHub PARA ELA; empresa que o IAHub não liberou não abre.
  const bruto = s.rotinas_hub_bruto !== undefined ? s.rotinas_hub_bruto : s.rotinas_hub;
  const rotinasHub = s.administrador_plataforma ? bruto
    : rotinasNaEmpresa(bruto, { hubEmpresaId: alvo.hub_empresa_id, papel: alvo.papel, mesmaEmpresa: false });
  if (rotinasHub === undefined) return null;
  return { ...s, empresa_id: alvo.id, empresa_situacao: alvo.situacao, papel: vinculado ? alvo.papel : null,
    membro_situacao: alvo.membro_situacao, hub_empresa_id: alvo.hub_empresa_id, rotinas_hub: rotinasHub, rotinas_hub_bruto: bruto };
}

function revogar(db, sessaoId) {
  db.prepare('UPDATE sessoes SET revogada_em = COALESCE(revogada_em, ?) WHERE id = ?').run(agora(), sessaoId);
}

// Usuário inativado, removido da empresa ou trocou de papel: derruba as sessões.
function revogarDoUsuario(db, usuarioId, { empresaId = null } = {}) {
  const r = empresaId
    ? db.prepare('UPDATE sessoes SET revogada_em = ? WHERE usuario_id = ? AND empresa_id = ? AND revogada_em IS NULL').run(agora(), usuarioId, empresaId)
    : db.prepare('UPDATE sessoes SET revogada_em = ? WHERE usuario_id = ? AND revogada_em IS NULL').run(agora(), usuarioId);
  return r.changes;
}

function trocarEmpresa(db, sessaoId, empresaId) {
  const s = db.prepare('SELECT s.*, u.administrador_plataforma FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id WHERE s.id = ?').get(sessaoId);
  const alvo = paraEmpresa(db, s, empresaId);
  if (!alvo) return false;
  // Sessão antiga (lista simples): grava só o que vale na nova empresa, para não levar a permissão da anterior.
  const antiga = String(s.rotinas_hub || '').startsWith('[');
  db.prepare('UPDATE sessoes SET empresa_id = ?, rotinas_hub = ? WHERE id = ?').run(empresaId, antiga ? alvo.rotinas_hub : s.rotinas_hub, sessaoId);
  return true;
}

function contextoDaSessao(s) {
  return new Contexto({
    empresaId: s.empresa_id,
    usuarioId: s.usuario_id,
    papel: s.papel || (s.administrador_plataforma ? 'admin_empresa' : null),
    plataforma: !!s.administrador_plataforma,
  });
}

function opcoesCookie(req) {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure, // atrás do nginx com HTTPS (trust proxy) = true
    path: config.BASE_PATH,
    maxAge: TETO_MS,
  };
}

function lerCookie(req) {
  const bruto = String(req.headers.cookie || '');
  for (const parte of bruto.split(';')) {
    const [nome, ...resto] = parte.trim().split('=');
    if (nome === COOKIE) return decodeURIComponent(resto.join('='));
  }
  return null;
}

module.exports = { COOKIE, INATIVIDADE_MS, TETO_MS, criar, validar, paraEmpresa, revogar, revogarDoUsuario, trocarEmpresa, contextoDaSessao, opcoesCookie, lerCookie };
