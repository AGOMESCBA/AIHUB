const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const database = require('../backend/database');
const migracao = require('../backend/database/migrations').find(m => m.version === 73);
const db = new Database(':memory:');
db.exec(migracao.sql);
db.exec(require('../backend/database/migrations').find(m => m.version === 74).sql);
db.exec(require('../backend/database/migrations').find(m => m.version === 78).sql);
db.exec(require('../backend/database/migrations').find(m => m.version === 79).sql);
db.exec(require('../backend/database/migrations').find(m => m.version === 81).sql);
database.getDB = () => db;
const repo = require('../backend/repositories/noticias-fontes-repository');

test('exemplos são desativados, idempotentes e isolados por empresa', () => {
  const primeira = repo.importarExemplos(101);
  assert.equal(primeira.incluidos, 9);
  assert.equal(primeira.noticiasIncluidas, 3);
  const repetida = repo.importarExemplos(101);
  assert.equal(repetida.incluidos, 0);
  assert.equal(repetida.noticiasIncluidas, 0);
  assert.equal(repo.listar(102).length, 0);
  assert.ok(repo.listar(101).every(f => f.ativa === 0));
  assert.equal(repo.importarExemplos(102).incluidos, 9);
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_registros WHERE empresa_id=101').get().n, 3);
});

test('atualização não alcança fontes de outra empresa e valida URL', () => {
  const fonte = repo.listar(101)[0];
  assert.equal(repo.atualizar(102, fonte.id, { ...fonte, ativa: true }), null);
  assert.equal(repo.listar(101).find(f => f.id === fonte.id).ativa, 0);
  assert.throws(() => repo.criar(101, { sistema: 'X', nome: 'X', url: 'http://localhost/' }), /HTTPS/);
  assert.throws(() => repo.criar(101, { sistema: 'X', nome: 'X', url: 'https://user:senha@site.example/' }), /HTTPS/);
});
