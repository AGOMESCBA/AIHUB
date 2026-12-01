'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { aplicarMigracoes } = require('../backend/database');
const migracao = require('../backend/database/migrations').find(m => m.versao === 19);
const SEM_FIM = '9999-12-31T23:59:59.999Z';

test('migração protege anexos antigos e inseridos por versão anterior sem restaurar apagados', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE midias (id TEXT PRIMARY KEY, caminho TEXT, apagada_em TEXT, expira_em TEXT NOT NULL);
      INSERT INTO midias VALUES ('antigo', 'arquivo.bin', NULL, '2020-01-01');
      INSERT INTO midias VALUES ('apagado', NULL, '2021-01-01', '2020-01-01');`);
    assert.deepEqual(aplicarMigracoes(db, [migracao]), [19]);
    assert.equal(db.prepare('SELECT expira_em FROM midias WHERE id = ?').get('antigo').expira_em, SEM_FIM);
    assert.equal(db.prepare('SELECT expira_em FROM midias WHERE id = ?').get('apagado').expira_em, '2020-01-01');
    db.prepare('INSERT INTO midias VALUES (?, ?, NULL, ?)').run('legado', 'novo.bin', '2020-01-01');
    assert.equal(db.prepare('SELECT expira_em FROM midias WHERE id = ?').get('legado').expira_em, SEM_FIM);
    db.prepare('UPDATE midias SET expira_em = ? WHERE id = ?').run('2020-01-01', 'antigo');
    assert.equal(db.prepare('SELECT expira_em FROM midias WHERE id = ?').get('antigo').expira_em, SEM_FIM);
    assert.deepEqual(aplicarMigracoes(db, [migracao]), []);
  } finally { db.close(); }
});
