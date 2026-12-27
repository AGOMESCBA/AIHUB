// node --test tests/porta-entrada.test.js
// Porta de entrada da Central de APIs e limites configuráveis. Destino de mentira na própria máquina;
// banco temporário; nenhuma saída de rede.
const { test, after, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const rateLimit = require('express-rate-limit');
const Database = require('better-sqlite3');

const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'iahub-porta-'));
const db = new Database(path.join(pasta, 'p.db')); db.pragma('foreign_keys = ON');
const falso = (rel, exports) => { const f = require.resolve(rel); require.cache[f] = { id: f, filename: f, loaded: true, exports }; };
falso('../apps/IAHUB/backend/platform-store', { getDB: () => db });
falso('../apps/IAHUB/backend/empresas/database', { buscarPorId: (id) => ([1, 2].includes(Number(id)) ? { id } : null), listar: () => [{ id: 1, razao_social: 'Um' }, { id: 2, razao_social: 'Dois' }] });
const auditoria = []; falso('../apps/IAHUB/backend/auth/database', { registrarAuditoria: (a) => auditoria.push(a) });
process.env.IAHUB_PLATFORM_CRYPTO_KEY = 'chave-de-teste';

// O envio real é da biblioteca (coberto em central-apis.test.js): aqui só se observa o que chegaria nele.
const lib = require('../packages/integracoes');
const enviados = []; let destino = () => ({ ok: true, status: 200, corpo: '{"achou":1}', ms: 1, indeterminado: false });
lib.enviar = async (chamada) => { enviados.push(chamada); return destino(chamada); };

const banco = require('../apps/IAHUB/backend/central-apis/banco');
const porta = require('../apps/IAHUB/backend/central-apis/porta-banco');
const limites = require('../apps/IAHUB/backend/central-apis/limites');
const APIS = new Map([['x', 1]]);
let servidor, url, consulta, grava;
before(async () => {
  assert.equal(limites.valor('iahub_minuto'), 500, 'sem tabela vale o padrão');
  const def = { nome: 'Consultar pedido', objetivo: 'Consulta um pedido do cliente.', fornecedor: 'Teste', metodo: 'GET', caminho: '/p/{{processo}}/{{numero}}', cabecalhos: [{ nome: 'Authorization', valor: 'Bearer {{segredo.token}}' }], exemplo: {} };
  const cria = (d) => { const a = banco.criar(d, 't'); banco.salvarConexao(a.id, 1, { base: 'https://destino.com', segredos: { token: 'segredo-da-empresa' } }, 't'); banco.mudarSituacao(a.id, 'ativa', a.versao, 't'); APIS.set(a.id, 1); return a.id; };
  consulta = cria(def); grava = cria({ ...def, nome: 'Gravar pedido', metodo: 'POST', formato: 'json', corpo: '{"n":{{numero}}}' });
  const app = express(); require('../apps/IAHUB/backend/central-apis/porta').registrar(app);
  app.use(express.json());
  const papel = (q, r, n) => (q.get('x-papel') === 'admin' ? n() : r.status(403).json({}));
  require('../apps/IAHUB/backend/central-apis/rotas').registrar(app, { requireAuth: (_q, _r, n) => n(), requireAdmin: papel, requireAdminPage: papel });
  await new Promise(ok => { servidor = app.listen(0, '127.0.0.1', ok); }); url = `http://127.0.0.1:${servidor.address().port}`;
});
after(() => { servidor.closeAllConnections(); servidor.close(); db.close(); fs.rmSync(pasta, { recursive: true, force: true }); });

const base = () => ({ nome: 'Portal', empresa_id: 1, modo: 'ligado', limite_minuto: null, limite_dia: null, apis: [{ api: consulta, fixos: { processo: 'ITSM-02' } }, { api: grava, fixos: { processo: 'ITSM-02' } }] });
const novo = (muda = {}) => { const s = porta.salvar({ ...base(), ...muda }, 't', APIS); return { ...s, token: porta.gerarToken(s.id, 't') }; };
const chama = async (token, api, dados = { numero: 7 }, h = {}) => { const r = await fetch(`${url}/api/central/v1/${api}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...h }, body: typeof dados === 'string' ? dados : JSON.stringify({ dados }) }); return { http: r.status, espera: r.headers.get('retry-after'), ...(await r.json()) }; };
const cod = (r) => [r.http, r.erro?.codigo];

test('nasce desligada; ligar e desligar vale na hora', async () => {
  const s = novo();
  assert.deepEqual(cod(await chama(s.token, consulta)), [503, 'porta_desligada']);
  porta.configurar({ ligada: true }); assert.equal((await chama(s.token, consulta)).http, 200);
  porta.configurar({ ligada: false }); assert.equal((await chama(s.token, consulta)).http, 503);
  porta.configurar({ ligada: true });
});

test('token, situação, validade e permissão', async () => {
  const s = novo(), antes = enviados.length;
  assert.deepEqual(cod(await chama('', consulta)), [401, 'nao_autenticado']);
  assert.deepEqual(cod(await chama('cen_errado', consulta)), [401, 'nao_autenticado']);
  assert.deepEqual(cod(await chama(s.token, 'outra')), [403, 'sem_permissao']);
  assert.deepEqual(cod(await chama(s.token, consulta, '{quebrado')), [400, 'corpo_invalido']);
  const muda = (m) => porta.salvar({ ...base(), id: s.id, ...m }, 't', APIS);
  muda({ modo: 'desligado' }); assert.deepEqual(cod(await chama(s.token, consulta)), [403, 'sistema_desligado']);
  muda({ valido_ate: '2020-01-01' }); assert.deepEqual(cod(await chama(s.token, consulta)), [401, 'token_vencido']);
  muda({}); const outro = porta.gerarToken(s.id, 't');
  assert.equal((await chama(s.token, consulta)).http, 401, 'token trocado para na hora');
  porta.cancelarToken(s.id, 't'); assert.equal((await chama(outro, consulta)).http, 401);
  assert.equal(enviados.length, antes);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM central_apis_sistemas').all()).includes(outro)); assert.ok(!JSON.stringify(porta.listar()).includes('token_hash'));
  assert.equal(muda({ empresa_id: 2 }).empresa_id, 1, 'empresa não muda');
});

test('valor fixo restringe; empresa e segredo vêm da Central', async () => {
  const s = novo();
  assert.deepEqual(cod(await chama(s.token, consulta, { numero: 1, processo: 'RH-01' })), [403, 'valor_nao_permitido']);
  const r = await chama(s.token, consulta, { numero: 1 }), c = enviados.at(-1);
  assert.deepEqual([r.http, r.ok, r.resposta], [200, true, { achou: 1 }]);
  assert.equal(c.url, 'https://destino.com/p/ITSM-02/1'); assert.match(JSON.stringify(c.cabecalhos), /segredo-da-empresa/);
  assert.equal(banco.chamadas(1)[0].origem, 'Externo: Portal');
  const outra = novo({ empresa_id: 2 }), e = await chama(outra.token, consulta);
  assert.deepEqual(cod(e), [409, 'api_indisponivel']); assert.ok(!JSON.stringify(e).includes('destino.com'));
  assert.deepEqual(cod(await chama(s.token, consulta, {})), [400, 'dados_invalidos']);
});

test('modo Teste confere e não envia', async () => {
  const s = novo({ modo: 'teste' }), n = enviados.length;
  assert.equal((await chama(s.token, consulta)).ok, true);
  assert.deepEqual((await chama(s.token, consulta, {})).faltando, ['numero']);
  assert.equal(enviados.length, n);
});

test('gravação: chave obrigatória, sem envio repetido, dúvida guardada', async () => {
  const s = novo(), k = (v) => ({ 'Idempotency-Key': v }); let n = enviados.length;
  assert.deepEqual(cod(await chama(s.token, grava)), [400, 'sem_chave_de_repeticao']);
  assert.equal((await chama(s.token, grava, {}, k('pedido-000'))).http, 400);
  assert.equal((await chama(s.token, grava, { numero: 1 }, k('pedido-000'))).ok, true, 'recusado antes de sair pode voltar corrigido');
  assert.equal((await chama(s.token, grava, { numero: 1 }, k('pedido-000'))).repetido, true);
  assert.deepEqual(cod(await chama(s.token, grava, { numero: 2 }, k('pedido-000'))), [409, 'chave_ja_usada']);
  assert.equal(enviados.length, ++n);
  let solta; destino = () => new Promise(ok => { solta = () => ok({ ok: false, status: 0, corpo: '', ms: 1, indeterminado: true }); });
  const primeiro = chama(s.token, grava, { numero: 3 }, k('pedido-003'));
  while (!solta) await new Promise(ok => setTimeout(ok, 5));
  assert.deepEqual(cod(await chama(s.token, grava, { numero: 3 }, k('pedido-003'))), [409, 'em_andamento']);
  solta(); assert.deepEqual(cod(await primeiro), [502, 'resultado_em_duvida']);
  const r = await chama(s.token, grava, { numero: 3 }, k('pedido-003')); assert.deepEqual([r.repetido, r.indeterminado, r.ok], [true, true, false]);
  assert.equal(enviados.length, n + 1);
  destino = () => ({ ok: true, status: 200, corpo: 'ok', ms: 1, indeterminado: false });
});

test('limites do sistema: por minuto, por dia e sem limite', async () => {
  const m = novo({ limite_minuto: 2 });
  await chama(m.token, consulta); await chama(m.token, consulta);
  const r = await chama(m.token, consulta); assert.deepEqual(cod(r), [429, 'limite_por_minuto']); assert.ok(Number(r.espera) >= 1);
  const d = novo({ limite_dia: 1 });
  assert.equal((await chama(d.token, consulta)).http, 200); assert.deepEqual(cod(await chama(d.token, consulta)), [429, 'limite_por_dia']);
  const s = novo(); for (let i = 0; i < 30; i++) assert.equal((await chama(s.token, consulta)).http, 200);
  assert.throws(() => novo({ limite_minuto: 0 }), { status: 400 });
});

test('limites gerais: configuráveis, conferidos e aplicados sem reiniciar', async () => {
  porta.configurar({ limites: { iahub_minuto: 100, padrao_minuto: null } });
  assert.equal(limites.valor('iahub_minuto'), 100); assert.equal(limites.valor('padrao_minuto'), null); assert.equal(limites.valor('talk_minuto'), 120);
  for (const l of [{ iahub_minuto: 5 }, { iahub_minuto: null }, { talk_minuto: 1.5 }, { x: 1 }]) assert.throws(() => porta.configurar({ limites: l }), { status: 400 });
  const a = express(); a.use(rateLimit({ windowMs: 60000, limit: () => limites.valor('iahub_minuto') })); a.get('/', (_q, r) => r.end('ok'));
  const s = a.listen(0, '127.0.0.1'); await new Promise(ok => s.once('listening', ok));
  try {
    const u = `http://127.0.0.1:${s.address().port}/`; let recusadas = 0;
    for (let i = 0; i < 101; i++) if ((await fetch(u)).status === 429) recusadas++;
    assert.equal(recusadas, 1); porta.configurar({ limites: { iahub_minuto: 200 } }); assert.equal((await fetch(u)).status, 200);
  } finally { s.closeAllConnections(); s.close(); }
});

test('telas: só administrador; token aparece uma vez; excluir exige desligar', async () => {
  const h = { 'x-papel': 'admin', 'X-IAHub-Central': '1', 'Content-Type': 'application/json' }, post = async (r, c, hh = h) => { const x = await fetch(`${url}/api/iahub/central-apis/${r}`, { method: 'POST', headers: hh, body: JSON.stringify(c) }); return { http: x.status, ...(await x.json()) }; };
  assert.equal((await fetch(`${url}/api/iahub/central-apis/acessos`)).status, 403);
  assert.equal((await post('acessos/config', { ligada: false }, { 'x-papel': 'admin', 'Content-Type': 'application/json' })).http, 403);
  const s = await post('acessos/sistema', base()); assert.equal(s.http, 200);
  const t = await post('acessos/token', { id: s.id }); assert.match(t.token, /^cen_/);
  const lista = await (await fetch(`${url}/api/iahub/central-apis/acessos`, { headers: h })).text(); assert.ok(!lista.includes(t.token)); assert.ok(!JSON.stringify(auditoria).includes(t.token));
  assert.equal((await post('acessos/excluir', { id: s.id })).http, 409);
  await post('acessos/sistema', { ...base(), id: s.id, modo: 'desligado' }); assert.equal((await post('acessos/excluir', { id: s.id })).http, 200);
  assert.equal((await post('acessos/sistema', { ...base(), empresa_id: 9 })).http, 400);
  assert.equal((await post('acessos/sistema', { ...base(), apis: [{ api: 'nao-existe', fixos: {} }] })).http, 400);
});
