'use strict';

// Rotinas por usuário (o resto da guarda é a real: services/rotina-permissao.js). Antes de qualquer rota.
const ROTINAS_POR_USUARIO = { 10: ['svc-base-historica'], 11: ['svc-radar'] };
// Chaves Antigo/Novo: aqui sempre Antigo, sem abrir o banco real (os dois caminhos: tests/chaves-rotinas.test.js).
{ const f = require.resolve('../../IAHUB/backend/central-apis/chaves'); require.cache[f] = { id: f, filename: f, loaded: true, exports: { ROTINAS: [], novo: () => false, modoAtual: () => 'antigo', apiDoCaminho: () => '', usar: (_r, c) => c.antigo() } }; }
require.cache[require.resolve('../../IAHUB/backend/permissoes/database')] = {
  id: 'permissoes-mock', filename: 'permissoes-mock', loaded: true,
  exports: { getRotinas: (userId) => (ROTINAS_POR_USUARIO[userId] || []).slice() },
};

// Ponta a ponta: chaves do número compartilhado configuradas no IA Talk › Canais, gravadas no
// canal do IA Command pela rota interna (HTTP real, 127.0.0.1, segredo), valendo na decisão da
// mensagem e aparecendo (só leitura) na Jaade. Bancos em memória; nada sai de 127.0.0.1.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const path = require('path');
const express = require('express');
const Database = require('better-sqlite3');

const saidasExternas = [];
const fetchOriginal = global.fetch;
global.fetch = (u, op) => { if (!/^http:\/\/127\.0\.0\.1[:/]/.test(String(u))) saidasExternas.push(String(u)); return fetchOriginal(u, op); };

const TALK = path.join(__dirname, '../../IA Talk');
const IAC = path.join(__dirname, '../../IA Command');

// IA Command em memória, com todas as migrações.
const iacDb = new Database(':memory:');
iacDb.pragma('foreign_keys = ON');
for (const m of [...require(path.join(IAC, 'modules/database/migrations'))].sort((a, b) => a.version - b.version)) { iacDb.exec(m.sql || ''); if (m.run) m.run(iacDb); }
require(path.join(IAC, 'modules/database')).getDB = () => iacDb;
require.cache[require.resolve(path.join(__dirname, '../../../modules/empresas/database'))] = { exports: { buscarPorId: () => ({ razao_social: 'J2A Consultoria' }) } };
const rotasExternas = require(path.join(IAC, 'modules/whatsapp/servico-externo-routes'));
const talkCompartilhado = require(path.join(IAC, 'modules/whatsapp/talk-compartilhado'));

const cifra = require(path.join(TALK, 'backend/seguranca/cifra'));
const { abrirBanco } = require(path.join(TALK, 'backend/database'));
const { criarClienteIaCommand } = require(path.join(TALK, 'backend/atendimento/ia-command'));
const { criarApp } = require(path.join(TALK, 'backend/servidor'));
const { executar: primeiroAcesso } = require(path.join(TALK, 'backend/cli/primeiro-acesso'));
const { novoId } = require(path.join(TALK, 'backend/ids'));
cifra.definirChaveParaTeste(crypto.randomBytes(32));

const NUMERO = '5565999991752';
const SEGREDO = 'segredo-falso-so-de-teste';
const FORA = '5565911112222';

let servidorIac; let servidorTalk; let talkDb; let api; let canalTalk; let urlIac;
const segredoAntes = process.env.IAC_WHATSAPP_SERVICO_EXTERNO_SECRET;
const urlAntes = process.env.IA_COMMAND_INTERNAL_URL;
const chavesIac = () => iacDb.prepare("SELECT repassar_nao_autorizados_talk AS r, talk_suporte_autorizados AS s FROM whatsapp_channels WHERE id = 'ch_j2a'").get();

test.before(async () => {
  const t = new Date().toISOString();
  iacDb.prepare(`INSERT INTO whatsapp_channels (id, nome, numero, provider, auth_client_id, ativo, criado_em, atualizado_em)
    VALUES ('ch_j2a', 'Canal J2A', ?, 'wweb', 'iac_ch_j2a', 1, ?, ?)`).run(NUMERO, t, t);
  iacDb.prepare(`INSERT INTO whatsapp_channel_companies (id, channel_id, empresa_id, padrao, ativo, criado_em, atualizado_em) VALUES ('cc1', 'ch_j2a', 1, 1, 1, ?, ?)`).run(t, t);
  const appIac = express();
  appIac.use(express.json());
  rotasExternas(appIac);
  servidorIac = http.createServer(appIac);
  await new Promise((r) => servidorIac.listen(0, '127.0.0.1', r));
  urlIac = `http://127.0.0.1:${servidorIac.address().port}`;
  process.env.IAC_WHATSAPP_SERVICO_EXTERNO_SECRET = SEGREDO;
  process.env.IA_COMMAND_INTERNAL_URL = urlIac;

  talkDb = abrirBanco({ arquivo: ':memory:' });
  const iaCommand = criarClienteIaCommand({ env: { IAC_WHATSAPP_SERVICO_EXTERNO_SECRET: SEGREDO, IA_COMMAND_INTERNAL_URL: urlIac } });
  servidorTalk = http.createServer(criarApp({ db: talkDb, log: { error() {} }, transportes: { whatsapp: async () => ({ ok: true }) }, iaCommand }));
  await new Promise((r) => servidorTalk.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${servidorTalk.address().port}/app/ia-talk`;
  const { link } = primeiroAcesso({ db: talkDb, nome: 'Ana Admin', telefone: '5565999990001', empresa: 'J2A Consultoria', apelido: 'j2a' });
  const login = await fetch(`${base}${link.slice(link.indexOf('/api/publico'))}`, { redirect: 'manual' });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  api = async (caminho, metodo = 'GET', corpo) => {
    const r = await fetch(`${base}/api/admin${caminho}`, { method: metodo, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: corpo && JSON.stringify(corpo) });
    return { status: r.status, corpo: await r.json() };
  };
  const emp = talkDb.prepare("SELECT id FROM empresas WHERE apelido = 'j2a'").get().id;
  const setor = novoId('setor');
  talkDb.prepare("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'suporte', 'Suporte', ?, ?)").run(setor, emp, t, t);
  canalTalk = novoId('canal');
  talkDb.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES (?, ?, 'J2A compartilhado', ?, 'wweb', 'parado', ?, 0, 's_ponta', ?, ?, 'compartilhado', ?, ?)`).run(canalTalk, emp, NUMERO, t, t, t, emp, setor);
  talkDb.prepare('INSERT INTO canal_empresas (canal_id, empresa_id, padrao) VALUES (?, ?, 1)').run(canalTalk, emp);
});

test.after(async () => {
  await new Promise((r) => servidorTalk.close(r));
  await new Promise((r) => servidorIac.close(r));
  if (segredoAntes === undefined) delete process.env.IAC_WHATSAPP_SERVICO_EXTERNO_SECRET; else process.env.IAC_WHATSAPP_SERVICO_EXTERNO_SECRET = segredoAntes;
  if (urlAntes === undefined) delete process.env.IA_COMMAND_INTERNAL_URL; else process.env.IA_COMMAND_INTERNAL_URL = urlAntes;
  global.fetch = fetchOriginal;
});

test('Talk › Canais grava no IA Command por HTTP e a decisão da mensagem muda na hora', async () => {
  assert.deepEqual(chavesIac(), { r: 0, s: 0 }, 'nascem desligadas');
  assert.deepEqual((await api(`/canais/${canalTalk}/ia-command`)).corpo, { canal_encontrado: true, repassar: false, suporte: false, pode_alterar: true });
  assert.equal(talkCompartilhado.chaveAtiva('ch_j2a'), false);

  const ligar = await api(`/canais/${canalTalk}/ia-command`, 'PUT', { repassar: true });
  assert.equal(ligar.status, 200, JSON.stringify(ligar.corpo));
  assert.deepEqual(chavesIac(), { r: 1, s: 0 }, 'gravado no canal do IA Command');
  assert.equal(talkCompartilhado.chaveAtiva('ch_j2a'), true, 'o IA Command já decide com a chave nova');
  iacDb.prepare("UPDATE whatsapp_channels SET talk_batimento_em = ? WHERE id = 'ch_j2a'").run(new Date().toISOString());
  assert.equal(talkCompartilhado.mensagemNoTalk(NUMERO, FORA, 'oi', { recibo: false }).repassar_ligado, true);

  assert.equal((await api(`/canais/${canalTalk}/ia-command`, 'PUT', { suporte: true })).status, 200);
  assert.deepEqual(chavesIac(), { r: 1, s: 1 });

  const audit = talkDb.prepare("SELECT resumo FROM auditoria WHERE acao = 'canal.ia_command' ORDER BY rowid").all().map(r => r.resumo);
  assert.equal(audit.length, 2);
});

test('Jaade › Configurações lê (só leitura) os canais com "suporte" pelo IA Command', async () => {
  const aviso = require('../backend/services/jade-pa-aviso-service');
  assert.deepEqual(await aviso.canaisSuporteTalk(), { itens: [{ nome: 'Canal J2A', efetivo: true }] });
  await api(`/canais/${canalTalk}/ia-command`, 'PUT', { repassar: false });
  assert.deepEqual(await aviso.canaisSuporteTalk(), { itens: [{ nome: 'Canal J2A', efetivo: false }] }, 'suporte sem a chave principal = sem efeito');
  await api(`/canais/${canalTalk}/ia-command`, 'PUT', { suporte: false });
  assert.deepEqual(await aviso.canaisSuporteTalk(), { itens: [] });
  assert.deepEqual(chavesIac(), { r: 0, s: 0 }, 'tudo desligado de novo, IA Command volta ao normal');
  assert.equal(talkCompartilhado.chaveAtiva('ch_j2a'), false);
});

test('IA Command fora do ar: Talk responde 503 e não muda nada; Jaade avisa sem quebrar', async () => {
  await new Promise((r) => servidorIac.close(r));
  try {
    assert.equal((await api(`/canais/${canalTalk}/ia-command`)).status, 503);
    assert.equal((await api(`/canais/${canalTalk}/ia-command`, 'PUT', { repassar: true })).status, 503);
    assert.deepEqual(chavesIac(), { r: 0, s: 0 });
    await assert.rejects(() => require('../backend/services/jade-pa-aviso-service').canaisSuporteTalk());
  } finally {
    // Volta a subir na MESMA porta para o after() fechar sem erro.
    const porta = Number(new URL(urlIac).port);
    const appIac = express(); appIac.use(express.json()); rotasExternas(appIac);
    servidorIac = http.createServer(appIac);
    await new Promise((r) => servidorIac.listen(porta, '127.0.0.1', r));
  }
  assert.deepEqual(saidasExternas, [], 'nada saiu de 127.0.0.1');
});

test('rota da Jaade (jade-pa/talk-suporte) com a guarda de rotina real', async () => {
  const fsx = require('fs'); const os = require('os');
  const dbTmp = path.join(os.tmpdir(), `svc-talk-suporte-${Date.now()}.db`);
  const database = require('../backend/database');
  database.inicializarDB(dbTmp);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const u = req.headers['x-teste-usuario'];
    req.session = u === 'admin' ? { user_id: 1, role: 'admin' } : u ? { user_id: Number(u) } : {};
    next();
  });
  require('../backend/routes')(app, { requireAuth: (q, r, n) => n(), requireIaService: (req, _r, n) => { req.svcEmpresaId = 1; n(); } });
  const srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/api/ia-service/base-historica/jade-pa/talk-suporte`;
  const pedir = async (usuario) => {
    const r = await fetch(url, { headers: usuario ? { 'x-teste-usuario': usuario } : {} });
    return { status: r.status, cache: r.headers.get('cache-control'), corpo: await r.json() };
  };
  try {
    await api(`/canais/${canalTalk}/ia-command`, 'PUT', { repassar: true, suporte: true });
    const admin = await pedir('admin');
    assert.equal(admin.status, 200);
    assert.equal(admin.cache, 'no-store');
    assert.deepEqual(admin.corpo, { disponivel: true, itens: [{ nome: 'Canal J2A', efetivo: true }] });
    assert.deepEqual((await pedir('10')).corpo, admin.corpo, 'com a rotina da Jaade (svc-base-historica)');
    assert.equal((await pedir('11')).status, 403, 'sem a rotina da Jaade');
    assert.equal((await pedir(null)).status, 401, 'sem usuário');
    // IA Command fora do ar: a rota não quebra, só avisa.
    await new Promise((r) => servidorIac.close(r));
    try {
      const fora = await pedir('admin');
      assert.deepEqual([fora.status, fora.corpo], [200, { disponivel: false, itens: [] }]);
    } finally {
      const porta = Number(new URL(urlIac).port);
      const appIac = express(); appIac.use(express.json()); rotasExternas(appIac);
      servidorIac = http.createServer(appIac);
      await new Promise((r) => servidorIac.listen(porta, '127.0.0.1', r));
    }
  } finally {
    await api(`/canais/${canalTalk}/ia-command`, 'PUT', { repassar: false, suporte: false });
    await new Promise((r) => srv.close(r));
    database.fecharDB();
    for (const sfx of ['', '-wal', '-shm']) { try { fsx.unlinkSync(dbTmp + sfx); } catch (_) {} }
  }
  assert.deepEqual(saidasExternas, []);
});
