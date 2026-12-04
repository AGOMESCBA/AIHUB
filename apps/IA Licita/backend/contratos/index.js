'use strict';

// J2A Consultoria — Contratos congelados (enums e gerador de IDs com prefixo) do IA Licita.

const crypto = require('crypto');

const STATUS_MATCH = Object.freeze([
  'pendente_ia',
  'descartado_regras',
  'vencido',
  'qualificado',
  'aprovado_kanban',
  'descartado_usuario',
  'favorito',
]);

const ESTAGIOS_KANBAN = Object.freeze([
  'nova',
  'analise',
  'esclarecimento',
  'proposta',
  'disputa',
  'ganho',
  'perdido',
]);

const TIPOS_FONTE = Object.freeze(['api', 'scraper']);

const TIPOS_JOB = Object.freeze(['coleta', 'download_anexo', 'analise_ia', 'notificacao']);

const PAPEIS = Object.freeze(['admin', 'gestor', 'analista', 'visualizador']);

/**
 * Gera identificador único aleatório com prefixo semântico (ex.: prf_a1b2c3d4e5f6).
 * @param {string} prefixo
 * @returns {string}
 */
function criarId(prefixo) {
  const bytes = crypto.randomBytes(8).toString('hex');
  return `${prefixo}_${bytes}`;
}

module.exports = {
  STATUS_MATCH,
  ESTAGIOS_KANBAN,
  TIPOS_FONTE,
  TIPOS_JOB,
  PAPEIS,
  criarId,
};
