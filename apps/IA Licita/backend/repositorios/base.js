'use strict';

// J2A Consultoria — Helpers base de repositório SQLite com isolamento estrito por empresa_id.

const { erro } = require('../erros');

function escopo(ctx) {
  if (!ctx || !ctx.empresa_id) {
    throw erro('nao_autenticado', 'Contexto de empresa ausente.');
  }
  return String(ctx.empresa_id);
}

function exigirDb(db) {
  if (!db) {
    throw erro('erro_interno', 'Banco de dados SQLite não inicializado.', { status: 503 });
  }
  return db;
}

function parseJsonSeguro(texto, fallback) {
  if (!texto || typeof texto !== 'string') return fallback;
  try {
    return JSON.parse(texto);
  } catch {
    return fallback;
  }
}

module.exports = { escopo, exigirDb, parseJsonSeguro };
