'use strict';

// Tokens próprios de um modelo de mensagem (mensageria, contratos §17.1) — J2A Consultoria.
// Mesmo formato e cuidado do token de aplicação (acesso/tokens-aplicacao.js): "tk_live_…",
// a API confere pelo hash. Diferença: só envia o modelo dono do token e cada sistema que usa
// o modelo recebe o seu, identificado por um apelido (ex.: "SoftExpert").
// Desde a migração 23 o token também fica cifrado (token_cifrado), para o olhinho da tela
// (decisão do usuário); ver o token exige talk-modelos e fica na auditoria.

const crypto = require('crypto');
const { novoId, agora } = require('../ids');
const { hashSecreto, cifrar, decifrar } = require('../seguranca/cifra');
const { PREFIXO } = require('./tokens-aplicacao');

const hashToken = (t) => hashSecreto(t, 'token-modelo');

/**
 * Gera um token para o modelo. O apelido já deve estar validado e livre no modelo.
 * @returns {{token:string, registro:object}} token completo (mostrar uma vez) e o registro público
 */
function gerar(db, { modeloId, empresaId, apelido, usuarioId = null }) {
  const token = `${PREFIXO}${crypto.randomBytes(32).toString('base64url')}`;
  const registro = { id: novoId('token'), apelido, prefixo: token.slice(0, 14), criado_em: agora(), ultimo_uso_em: null, revogado_em: null };
  db.prepare(`INSERT INTO modelo_tokens (id, modelo_id, empresa_id, apelido, prefixo, token_hash, token_cifrado, criado_por, criado_em)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(registro.id, modeloId, empresaId, apelido, registro.prefixo, hashToken(token), cifrar(token), usuarioId, registro.criado_em);
  return { token, registro: { ...registro, pode_ver: true } };
}

/**
 * Token completo de um token ativo do modelo, para o olhinho da tela; null quando não existe,
 * está revogado ou foi gerado antes da migração 23 (sem cópia cifrada).
 */
function revelar(db, { modeloId, empresaId, tokenId }) {
  const t = db.prepare(`SELECT token_cifrado FROM modelo_tokens
     WHERE id = ? AND modelo_id = ? AND empresa_id = ? AND revogado_em IS NULL`).get(tokenId, modeloId, empresaId);
  return t?.token_cifrado ? decifrar(t.token_cifrado) : null;
}

/**
 * Identidade do token de modelo para a API v1, ou null (inexistente, revogado, modelo inativo
 * ou empresa inativa). Só dá acesso aos lotes daquele modelo (rotas/v1.js).
 */
function validar(db, token) {
  if (!String(token || '').startsWith(PREFIXO)) return null;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'modelo_tokens'").get()) return null;
  const t = db.prepare(`SELECT t.id, t.apelido, t.empresa_id, m.id AS modelo_id, m.codigo, m.situacao, e.situacao AS empresa_situacao
      FROM modelo_tokens t JOIN modelos_mensagem m ON m.id = t.modelo_id AND m.empresa_id = t.empresa_id
      JOIN empresas e ON e.id = t.empresa_id
     WHERE t.token_hash = ? AND t.revogado_em IS NULL`).get(hashToken(token));
  if (!t || t.empresa_situacao !== 'ativa') return null;
  db.prepare('UPDATE modelo_tokens SET ultimo_uso_em = ? WHERE id = ?').run(agora(), t.id);
  return {
    // Modelo inativo: o token é reconhecido, mas a rota recusa com o motivo (não parece "token errado").
    modeloInativo: t.situacao !== 'ativo',
    aplicacaoId: null, modeloTokenId: t.id, modeloId: t.modelo_id, modeloCodigo: t.codigo, empresaId: t.empresa_id,
    nome: `${t.codigo} · ${t.apelido}`, escopos: ['mensagens:enviar', 'mensagens:ler'],
  };
}

module.exports = { gerar, validar, revelar };
