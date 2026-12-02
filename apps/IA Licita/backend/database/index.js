'use strict';

// J2A Consultoria — Banco próprio SQLite em WAL do IA Licita (apps/IA Licita/data/ia-licita.db).

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const MIGRACOES = require('./migrations');
const config = require('../config');

function aplicarMigracoes(db, migracoes = MIGRACOES) {
  db.exec(`CREATE TABLE IF NOT EXISTS licita_migracoes (
    versao      INTEGER PRIMARY KEY,
    descricao   TEXT NOT NULL,
    aplicada_em TEXT NOT NULL
  )`);
  const aplicadas = new Set(db.prepare('SELECT versao FROM licita_migracoes').all().map((r) => r.versao));
  const pendentes = [...migracoes].sort((a, b) => a.versao - b.versao).filter((m) => !aplicadas.has(m.versao));
  const registrar = db.prepare('INSERT INTO licita_migracoes (versao, descricao, aplicada_em) VALUES (?, ?, ?)');

  for (const m of pendentes) {
    db.transaction(() => {
      db.exec(m.sql);
      registrar.run(m.versao, m.descricao, new Date().toISOString());
    })();
  }
  return pendentes.map((m) => m.versao);
}

function abrirBanco(caminho = config.CAMINHO_BANCO) {
  if (caminho !== ':memory:') {
    fs.mkdirSync(path.dirname(caminho), { recursive: true });
  }
  const db = new Database(caminho);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  aplicarMigracoes(db);
  return db;
}

function verificarSaudeBanco(db) {
  if (!db) return { status: 'nao_configurado' };
  try {
    db.prepare('SELECT 1').get();
    return { status: 'ok' };
  } catch (err) {
    return { status: 'erro', detalhe: err.message };
  }
}

module.exports = { abrirBanco, aplicarMigracoes, verificarSaudeBanco };
