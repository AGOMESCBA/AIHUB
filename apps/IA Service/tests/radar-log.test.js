'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
const Database = require('better-sqlite3');
const migrations = require('../backend/database/migrations');
const { coletar, configuracao } = require('../backend/services/radar-log-service');

const env = { SVC_LOG_IMAP_EMPRESA_ID: '1', SVC_LOG_IMAP_FONTE_ID: 'fonte',
  SVC_LOG_IMAP_HOST: 'imap.invalid', SVC_LOG_IMAP_USUARIO: 'teste', SVC_LOG_IMAP_SENHA: 'teste' };
const cfg = configuracao(1, 'fonte', env);
const bloco = 'THREAD ERROR ([123], job, host)   15/12/2026   14:48:25\r\nFalha na conexão\r\n' +
  ' on FINAL(MSFINAL.PRW) 09/12/2026 10:16:37 line : 290\r\n[environment: teste]\r\n[build: 123]\r\n' +
  'Called from CONNECT(APLIB070.PRW) line : 376\r\n';
const original = Buffer.from(bloco + bloco.replace('123]', '124]'), 'latin1');

function banco(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE jade_pa_config (id INTEGER); INSERT INTO jade_pa_config VALUES(1)');
  db.exec(migrations.find(m => m.version === 106).sql);
  db.exec(migrations.find(m => m.version === 107).sql);
  assert.equal(db.prepare('SELECT coletar_logs FROM jade_pa_config').get().coletar_logs, 0);
  return db;
}

class Caixa extends EventEmitter {
  constructor(uids, conteudo = original) {
    super();
    this.uids = uids;
    this.conteudo = conteudo;
    this.validade = 15n;
  }
  async connect() {}
  async mailboxOpen(pasta, opcoes) {
    assert.equal(pasta, 'INBOX');
    assert.ok(opcoes.readOnly);
    return { uidValidity: this.validade, uidNext: Math.max(0, ...this.uids) + 1 };
  }
  async fetchAll(range, query, opts) {
    assert.ok(opts.uid && query.bodyStructure);
    const [a,b] = range.split(':').map(Number);
    return this.uids.filter(n => n >= a && n <= b).map(uid => ({
      uid, flags: new Set(['\\Seen']), envelope: { from: [{ address: 'erp@example.org' }], messageId: 'id1' },
      internalDate: new Date(), bodyStructure: { childNodes: [
        { part: '1', type: 'text/plain' }, { part: '2', type: 'text/plain', disposition: 'attachment',
          dispositionParameters: { filename: '../error.log.txt' } }
      ] }
    }));
  }
  async download(uid, parte, opts) {
    assert.equal(parte, '2');
    assert.ok(opts.uid && opts.maxBytes);
    return { content: Readable.from([this.conteudo]) };
  }
  close() { this.fechou = true; }
}
const ler = (db, client, opcoes = cfg) => coletar(opcoes, () => {}, db, client);

test('IMAP exige vínculo explícito com empresa e fonte e usa TLS', () => {
  assert.throws(() => configuracao(2, 'fonte', env));
  assert.throws(() => configuracao(1, 'outra', env));
  assert.ok(cfg.opcoes.secure && cfg.opcoes.tls.rejectUnauthorized);
});

test('início sem acervo, e-mail já lido, bytes originais, duas threads e reentrega', async t => {
  const db = banco(t);
  assert.equal((await ler(db, new Caixa([8]))).emails, 0);
  const caixa = new Caixa([10, 8, 9]);
  assert.deepEqual(await ler(db, caixa), { emails: 2, anexos: 1, ocorrencias: 2, rejeitados: 0, pendente: false });
  assert.ok(caixa.fechou);
  assert.equal((await ler(db, caixa)).emails, 0);
  const a = db.prepare('SELECT * FROM radar_log_anexos').get();
  assert.deepEqual(a.original, original);
  assert.equal(a.nome, 'error.log.txt');
  const rows = db.prepare('SELECT * FROM radar_log_ocorrencias ORDER BY id').all();
  assert.deepEqual(rows.map(r => r.thread), ['123','124']);
  assert.equal(rows[0].mensagem, 'Falha na conexão');
  assert.equal(rows[0].ambiente, 'teste');
  assert.equal(rows[0].ocorrido_em_local, '2026-12-15 14:48:25');
  assert.equal(JSON.parse(rows[0].pilha_json)[0].linha, 290);
  assert.equal(rows[0].assinatura, rows[1].assinatura);
  await assert.rejects(ler(db, caixa, { ...cfg, empresaId: 2 }));
  caixa.validade = 16n;
  await assert.rejects(ler(db, caixa));
});

test('transação falha sem avanço do cursor, depois recupera e isola binário', async t => {
  const db = banco(t);
  db.exec("CREATE TRIGGER falha BEFORE INSERT ON radar_log_ocorrencias BEGIN SELECT RAISE(ABORT,'teste'); END");
  const opts = { ...cfg, uidInicial: 1 };
  await assert.rejects(ler(db, new Caixa([1]), opts), /teste/);
  assert.equal(db.prepare('SELECT count(*) n FROM radar_log_emails').get().n, 0);
  assert.equal(db.prepare('SELECT ultimo_uid FROM radar_log_caixas').get().ultimo_uid, 0);
  db.exec('DROP TRIGGER falha');
  assert.equal((await ler(db, new Caixa([1]), opts)).anexos, 1);
  assert.equal((await ler(db, new Caixa([2], Buffer.from('MZ\n'+bloco)))).rejeitados, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM radar_log_anexos').get().n, 1);
});

test('duas leituras concorrentes não duplicam dados', async t => {
  const db = banco(t);
  const opcoes = { ...cfg, uidInicial: 1 };
  const rs = await Promise.allSettled([ler(db, new Caixa([1]), opcoes), ler(db, new Caixa([1]), opcoes)]);
  assert.equal(rs.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM radar_log_ocorrencias').get().n, 2);
});

test('falha de download fecha a conexão e preserva o UID para nova tentativa', async t => {
  const db = banco(t);
  const caixa = new Caixa([1]);
  caixa.download = async () => { throw new Error('interrompido'); };
  await assert.rejects(ler(db, caixa, { ...cfg, uidInicial: 1 }), /interrompido/);
  assert.ok(caixa.fechou);
  assert.equal((await ler(db, new Caixa([1]))).ocorrencias, 2);
});

test('lote limitado continua após lacunas de UID', async t => {
  const db = banco(t);
  const caixa = new Caixa([29]);
  assert.ok((await ler(db, caixa, { ...cfg, uidInicial: 1 })).pendente);
  assert.equal((await ler(db, caixa)).ocorrencias, 2);
});

test('a caixa compartilhada não grava remetente, assunto ou arquivos sem log', async t => {
  const db = banco(t);
  const caixa = new Caixa([1]);
  caixa.fetchAll = async () => [{ uid:1, envelope:{ subject:'Assunto particular' },
    bodyStructure:{ type:'application/pdf', dispositionParameters:{ filename:'arquivo.pdf' } } }];
  assert.equal((await ler(db, caixa, { ...cfg, uidInicial:1 })).emails, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM radar_log_emails').get().n, 0);
  assert.equal(db.prepare('SELECT ultimo_uid FROM radar_log_caixas').get().ultimo_uid, 1);
});
