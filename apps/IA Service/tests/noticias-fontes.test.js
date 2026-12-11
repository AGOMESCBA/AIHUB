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
db.exec(require('../backend/database/migrations').find(m => m.version === 88).sql);
for (const v of [75, 76, 77, 82, 83, 101, 102]) db.exec(require('../backend/database/migrations').find(m => m.version === v).sql);
// Esperado derivado dos catálogos: notícia de exemplo só entra se a fonte dela existe no catálogo.
const catalogoFontes = require('../backend/services/noticias-fontes-exemplo.json');
const noticiasEsperadas = require('../backend/services/noticias-registros-exemplo.json').filter(n => catalogoFontes.some(f => f.url === n.fonteUrl)).length;
database.getDB = () => db;
const repo = require('../backend/repositories/noticias-fontes-repository');

test('exemplos são desativados, idempotentes e isolados por empresa', () => {
  const primeira = repo.importarExemplos(101);
  assert.equal(primeira.incluidos, catalogoFontes.length);
  assert.ok(noticiasEsperadas > 0, 'catálogo de exemplo traz ao menos uma notícia');
  assert.equal(primeira.noticiasIncluidas, noticiasEsperadas);
  const repetida = repo.importarExemplos(101);
  assert.equal(repetida.incluidos, 0);
  assert.equal(repetida.noticiasIncluidas, 0);
  assert.equal(repo.listar(102).length, 0);
  assert.ok(repo.listar(101).every(f => f.ativa === 0));
  assert.equal(repo.importarExemplos(102).incluidos, require('../backend/services/noticias-fontes-exemplo.json').length);
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_registros WHERE empresa_id=101').get().n, noticiasEsperadas);
});

test('atualização não alcança fontes de outra empresa e valida URL', () => {
  const fonte = repo.listar(101)[0];
  assert.equal(repo.atualizar(102, fonte.id, { ...fonte, ativa: true }), null);
  assert.equal(repo.listar(101).find(f => f.id === fonte.id).ativa, 0);
  assert.throws(() => repo.criar(101, { sistema: 'X', nome: 'X', url: 'http://localhost/' }), /HTTPS/);
  assert.throws(() => repo.criar(101, { sistema: 'X', nome: 'X', url: 'https://user:senha@site.example/' }), /HTTPS/);
});


test('lote alterna fontes da empresa, preserva outras e respeita coleta em andamento', () => {
  assert.equal(repo.alterarSituacaoEmLote(101,true).alteradas,catalogoFontes.length);
  assert.ok(repo.listar(101).every(f=>f.ativa===1)); assert.ok(repo.listar(102).every(f=>f.ativa===0));
  assert.equal(repo.alterarSituacaoEmLote(101,true).alteradas,0);
  const fonte=repo.listar(101)[0]; db.prepare('INSERT INTO noticias_travas (empresa_id,fonte_id,dono,expira_em) VALUES (?,?,?,?)').run(101,fonte.id,'coleta','2099-01-01T00:00:00.000Z');
  assert.throws(()=>repo.alterarSituacaoEmLote(101,false),e=>e.status===409);
  assert.ok(repo.listar(101).every(f=>f.ativa===1)); db.prepare('DELETE FROM noticias_travas WHERE empresa_id=?').run(101);
  assert.equal(repo.alterarSituacaoEmLote(101,false).alteradas,catalogoFontes.length); assert.ok(repo.listar(101).every(f=>f.ativa===0));
  assert.throws(()=>repo.alterarSituacaoEmLote(101,'true'),e=>e.status===400);
});


test('fonte individual muda apenas situacao da empresa e respeita trava',()=>{
  const f=repo.listar(101)[0]; assert.equal(repo.alterarSituacao(102,f.id,true),null);
  const ligada=repo.alterarSituacao(101,f.id,true); assert.equal(ligada.ativa,1); assert.equal(ligada.url,f.url); assert.equal(ligada.nome,f.nome);
  db.prepare('INSERT INTO noticias_travas (empresa_id,fonte_id,dono,expira_em) VALUES (?,?,?,?)').run(101,f.id,'coleta','2099-01-01T00:00:00.000Z');
  assert.throws(()=>repo.alterarSituacao(101,f.id,false),e=>e.status===409); db.prepare('DELETE FROM noticias_travas WHERE empresa_id=?').run(101);
  assert.equal(repo.alterarSituacao(101,f.id,false).ativa,0);
});
