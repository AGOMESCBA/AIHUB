'use strict';

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { avaliar } = require('../homologacao/preflight');

function executar(arquivo) {
  if (!arquivo) throw new Error('Informe o caminho de uma cópia do banco do IA TALK.');
  const absoluto = path.resolve(arquivo);
  if (!fs.existsSync(absoluto) || !fs.statSync(absoluto).isFile()) throw new Error(`Banco não encontrado: ${absoluto}`);
  const db = new Database(absoluto, { readonly: true, fileMustExist: true });
  try {
    db.pragma('query_only = ON');
    return { arquivo: absoluto, ...avaliar(db) };
  } finally {
    db.close();
  }
}

if (require.main === module) {
  try {
    const resultado = executar(process.argv[2]);
    process.stdout.write(`${JSON.stringify(resultado, null, 2)}\n`);
    process.exitCode = resultado.pronto ? 0 : 2;
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { executar };
