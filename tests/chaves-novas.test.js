'use strict';
// Chaves criadas depois da auditoria de 27/12/2026: login do IA Talk, e-mail do IA Recruit e teste do Serper,
// mais o caminho fixo por operação no SoftExpert. Banco em memória e destinos falsos, sem rede.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path'), https = require('node:https'), { EventEmitter } = require('node:events');
const Database = require('better-sqlite3');
const R = path.join(__dirname, '..'), db = new Database(':memory:');
{ const f = require.resolve(path.join(R, 'apps/IAHUB/backend/platform-store')); require.cache[f] = { id: f, filename: f, loaded: true, exports: { getDB: () => db, getSearchConfig: () => null } }; }
const semRede = () => { throw new Error('rede bloqueada no teste'); };
globalThis.fetch = semRede; https.request = semRede;
const nodemailer = require('nodemailer'), criados = [];
nodemailer.createTransport = (o) => { const t = { o, sendMail: async (m) => { t.m = m; if (nodemailer.falhar) throw new Error('535 login'); return { messageId: 'x' }; }, close() { t.fechado = true; } }; criados.push(t); return t; };
const banco = require(path.join(R, 'apps/IAHUB/backend/central-apis/banco')), chaves = require(path.join(R, 'apps/IAHUB/backend/central-apis/chaves'));
const talk = require(path.join(R, 'apps/IA Talk/backend/acesso/envio-codigo'));
const rec = require(path.join(R, 'apps/IA Recruit/backend/processo-seletivo/envio-email'));
banco.listarChaves();
const nosDois = async (rotina, fn) => { const r = {}; for (const m of ['antigo', 'novo']) { banco.mudarChave(rotina, 1, m, 't'); r[m] = await fn(); r[m + 'Uso'] = banco.ultimosUsos().find(u => u.rotina === rotina && u.empresa_id === 1); assert.equal(r[m + 'Uso'].caminho, m); } return r; };

test('IA Talk por WhatsApp: mesmo pedido, falha vira motivo e PORT do Talk não muda o destino', async () => {
  const pedidos = []; let status = 200;
  const fetchFn = async (url, o) => { pedidos.push([String(url), o.method, o.body, o.headers['X-Servico-Externo-Secret'] || o.headers['x-servico-externo-secret']]); return Response.json({}, { status }); };
  const t = talk.criarTransporteIaCommand({ env: { IAC_WHATSAPP_SERVICO_EXTERNO_SECRET: 's', PORT: '3050' }, fetchFn, chaves });
  const dados = { empresa: { hub_empresa_id: 1, nome: 'Ação' }, telefone: '5565', codigo: '123456' };
  let r = await nosDois('talk-login-whatsapp', () => t(dados));
  assert.deepEqual([r.antigo, r.novo], [{ ok: true }, { ok: true }]); assert.equal(pedidos.length, 2); assert.deepEqual(pedidos[0], pedidos[1]); assert.match(pedidos[1][0], /^http:\/\/127\.0\.0\.1:3000\//);
  status = 503; r = await nosDois('talk-login-whatsapp', () => t(dados));
  assert.deepEqual([r.antigo.ok, r.novo.ok, r.antigoUso.ok, r.novoUso.ok], [false, false, 0, 0]); assert.equal(pedidos.length, 4, 'não repete');
  assert.ok(!JSON.stringify(banco.chamadas(1)).includes('123456'));
});

test('IA Talk por e-mail: mesma conta e mensagem; sem chaves informadas vale o Antigo', async () => {
  const cifra = require(path.join(R, 'apps/IA Talk/backend/seguranca/cifra')), real = cifra.decifrar;
  delete require.cache[require.resolve(path.join(R, 'apps/IA Talk/backend/acesso/envio-codigo'))]; cifra.decifrar = () => 'senha';
  const m = require(path.join(R, 'apps/IA Talk/backend/acesso/envio-codigo')); cifra.decifrar = real;
  const cfg = { tipo: 'smtp', email: 'a@b.com', smtp_host: 'smtp.b.com', smtp_porta: 587, smtp_seguro: 0, senha_cifrada: 'x', remetente_nome: 'Sup' };
  const falso = { prepare: () => ({ get: () => cfg }) }, dados = { empresa: { id: 9, hub_empresa_id: 1, nome: 'J' }, email: 'c@d.com', codigo: '1' };
  for (const tipo of ['smtp', 'gmail']) {
    cfg.tipo = tipo; criados.length = 0;
    const r = await nosDois('talk-login-email', () => m.criarTransporteEmail({ db: falso, chaves })(dados));
    assert.deepEqual([r.antigo, r.novo], [{ ok: true }, { ok: true }]); assert.deepEqual(criados[1].o, criados[0].o, tipo); assert.deepEqual(criados[1].m, criados[0].m);
  }
  nodemailer.falhar = true; const f = await nosDois('talk-login-email', () => m.criarTransporteEmail({ db: falso, chaves })(dados)); nodemailer.falhar = false;
  assert.deepEqual(f.novo, { ok: false, motivo: 'falha_email' }); assert.deepEqual(f.antigo, f.novo);
  const antes = banco.chamadas(1).length; assert.deepEqual(await m.criarTransporteEmail({ db: falso })(dados), { ok: true }); assert.equal(banco.chamadas(1).length, antes);
});

test('IA Recruit: mesma mensagem e conta equivalente; erro do servidor chega igual', async () => {
  const cfg = { tipo: 'smtp', email: 'a@b.com', smtp_host: 'smtp.b.com', smtp_port: 587, smtp_secure: false, family: 4 }, msg = { to: 'c@d.com', subject: 'Olá', html: '<b>x</b>', attachments: [{ filename: 'c.pdf' }] };
  const antigo = nodemailer.createTransport({ host: '1.2.3.4', port: 587, secure: false, auth: { user: 'a@b.com', pass: 's' }, family: 4, tls: { rejectUnauthorized: false, servername: 'smtp.b.com' } });
  const r = await nosDois('rec-email', () => rec.enviar(1, cfg, 's', antigo, msg, { ip: '1.2.3.4' }));
  assert.deepEqual(r.novo, r.antigo); const n = criados.at(-1); assert.deepEqual(n.o, antigo.o); assert.deepEqual(n.m, antigo.m); assert.ok(n.fechado);
  nodemailer.falhar = true; for (const m of ['antigo', 'novo']) { banco.mudarChave('rec-email', 1, m, 't'); await assert.rejects(rec.enviar(1, cfg, 's', antigo, msg), /535 login/); } nodemailer.falhar = false;
});

test('SoftExpert: o caminho decidido no começo vale até o fim, mesmo com a chave trocada no meio', async () => {
  const f = require.resolve(path.join(R, 'packages/softexpert')), se = require(f), rodou = [];
  se.enviar = async () => { rodou.push('novo'); return { status: 200, corpo: '' }; };
  https.request = () => { rodou.push('antigo'); const q = new EventEmitter(); q.end = () => setImmediate(() => q.emit('error', new Error('x'))); q.destroy = () => {}; return q; };
  const soap = require(path.join(R, 'apps/IA Service/backend/services/softexpert-soap-client'));
  for (const rotina of ['svc-jaade-abertura', 'svc-jaade-pa', 'svc-retorno-se']) for (const [de, para] of [['antigo', 'novo'], ['novo', 'antigo']]) {
    rodou.length = 0; banco.mudarChave(rotina, 1, de, 't');
    const t = { origem: 'https://se.com', apiKey: 'chave', authorizationMode: 'jwt', encoding: 'latin1', rotina, empresaId: 1, modo: chaves.modoAtual(rotina, 1), operacao: 'executeActivity', xml: soap.montarExecucaoWorkflowJade({ workflowId: '1', userId: '9' }) };
    await soap.enviarOperacao(t).catch(() => {}); banco.mudarChave(rotina, 1, para, 't'); await soap.enviarOperacao(t).catch(() => {});
    assert.deepEqual(rodou, [de, de], rotina);
  }
  const fs = require('node:fs'), S = path.join(R, 'apps/IA Service/backend/services/');
  for (const a of ['softexpert-abertura-service.js', 'jade-pa-service.js', 'retorno-softexpert-executor.js']) assert.match(fs.readFileSync(S + a, 'utf8'), /modoAtual\('svc-/, a);
});

test('Teste do Serper: mesma consulta nos dois caminhos', async () => {
  const http = require('node:http'), express = require('express'), lib = require(path.join(R, 'packages/integracoes'));
  const fonte = require('node:fs').readFileSync(path.join(R, 'apps/IAHUB/backend/platform-routes.js'), 'utf8');
  const corpo = fonte.match(/app\.post\('\/api\/iahub\/platform\/search-config\/test'[^{]*\{([\s\S]*?)\n  \}\);/)[1];
  const rota = new Function('require', 'getSearchRow', 'empresaId', 'decrypt', `return async (req, res) => {${corpo}\n};`)(
    (m) => (m.startsWith('.') ? require(path.join(R, 'apps/IAHUB/backend', m)) : require(m)), () => ({ serper_api_key_enc: 'x' }), () => 1, () => 'chave-serper');
  const pedidos = []; let status = 200;
  https.request = (o) => { const q = new EventEmitter(); let c = ''; q.write = (d) => { c += d; }; q.destroy = () => {}; q.end = () => { pedidos.push([o.hostname + o.path, o.headers['X-API-KEY'], JSON.parse(c)]); const r = new EventEmitter(); r.statusCode = status; q.cb(r); setImmediate(() => { r.emit('data', '{"message":"Unauthorized."}'); r.emit('end'); }); }; q.cb = https.cb; return q; };
  const orig = https.request; https.request = (o, cb) => { https.cb = cb; return orig(o); };
  lib.enviar = async (c) => { const u = new URL(c.url); pedidos.push([u.host + u.pathname, c.cabecalhos['X-API-KEY'], JSON.parse(c.corpo)]); return { ok: status === 200, status, corpo: '{"message":"Unauthorized."}' }; };
  const chamar = async () => { let s = 200, j; await rota({ body: {} }, { status(x) { s = x; return this; }, json(x) { j = x; } }); return [s, j]; };
  let r = await nosDois('gestao-teste-serper', chamar); assert.deepEqual([r.antigo, r.novo], [[200, { ok: true }], [200, { ok: true }]]); assert.deepEqual(pedidos[0], pedidos[1]);
  status = 403; r = await nosDois('gestao-teste-serper', chamar); assert.deepEqual(r.novo, r.antigo); assert.deepEqual(r.novo, [500, { ok: false, erro: 'Unauthorized.' }]);
});
