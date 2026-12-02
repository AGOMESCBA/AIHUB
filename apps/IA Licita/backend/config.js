'use strict';

// J2A Consultoria — Configuração de processo do IA Licita.
// Banco próprio SQLite em WAL (apps/IA Licita/data/ia-licita.db), mesmo padrão do IA Talk.

const path = require('path');

const RAIZ_LICITA = path.join(__dirname, '..');
const RAIZ_REPO = path.join(RAIZ_LICITA, '..', '..');
const BASE_PATH = '/app/ia-licita';
const DIR_DADOS = process.env.IA_LICITA_DATA_DIR || path.join(RAIZ_LICITA, 'data');

function numeroDoAmbiente(nome, padrao) {
  const valor = Number(process.env[nome]);
  return Number.isInteger(valor) && valor > 0 ? valor : padrao;
}

module.exports = {
  BASE_PATH,
  API_BASE: `${BASE_PATH}/api`,
  SOCKET_PATH: `${BASE_PATH}/socket.io`,
  SOCKET_NAMESPACE: '/licita',
  RAIZ_LICITA,
  RAIZ_REPO,
  DIR_FRONTEND: path.join(RAIZ_LICITA, 'frontend'),
  DIR_UI: path.join(RAIZ_REPO, 'packages', 'ui', 'frontend'),
  DIR_AUTH: path.join(RAIZ_REPO, 'packages', 'auth', 'frontend'),
  DIR_DADOS,
  DIR_ANEXOS: process.env.IA_LICITA_ANEXOS_DIR || path.join(DIR_DADOS, 'anexos'),
  CAMINHO_BANCO: process.env.IA_LICITA_DB_PATH || path.join(DIR_DADOS, 'ia-licita.db'),
  porta: () => numeroDoAmbiente('IA_LICITA_PORT', 3060),
};
