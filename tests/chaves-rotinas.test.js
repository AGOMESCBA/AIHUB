// node --test tests/chaves-rotinas.test.js
// Chaves Antigo/Novo (docs/PLANO-UNIFICACAO-APIS.md, lotes 1 e 2): cada rotina envia o MESMO pedido
// pelos dois caminhos, começa em Antigo e volta na hora. Sem rede externa e sem banco real.
const { test, after, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const Database = require('better-sqlite3');
const express = require('express');

const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'iahub-chaves-'));
const db = new Database(path.join(pasta, 'p.db'));
let bancoFora = false;
const falso = (rel, exports) => { const f = require.resolve(rel); require.cache[f] = { id: f, filename: f, loaded: true, exports }; };
const naoUsar = new Proxy({}, { get: (_t, k) => { throw new Error(`banco real pedido no teste: ${String(k)}`); } });
falso('../apps/IAHUB/backend/platform-store', { getDB: () => { if (bancoFora) throw new Error('banco fora'); return db; }, getConfigPorApelido: () => null });
falso('../apps/IAHUB/backend/crud', {});
falso('../apps/IA Service/backend/database', { getDB: () => { throw new Error('banco real pedido no teste'); } });
for (const r of ['jade-pa', 'chamado', 'cliente']) falso(`../apps/IA Service/backend/repositories/${r}-repository`, naoUsar);
falso('../apps/IA Service/backend/services/login-externo-service', { iniciarLogin: () => ({ telefone: '5565999990000', codigo: '123456', challengeId: 'c', expiraEm: 1 }), listarEmpresasDoTelefone: () => [{ id: 1 }], normalizarTelefone: () => '5565999990000' });
falso('../apps/IA Service/backend/services/acesso-historico-service', { clienteDaRequisicao: () => ({}), registrarFalha: () => {} });
falso('../modules/jobs/repositorio', { getConfigJobs: () => ({ alertaEmpresaId: 1, alertaGruposFalha: ['g1'] }), registrarEvento: () => {}, evento: () => {} });
process.env.IAC_TELEGRAM_BOT_TOKEN = 'robo'; process.env.IAC_TELEGRAM_ALERT_CHAT_ID = 'conversa';
process.env.IAC_WHATSAPP_SERVICO_EXTERNO_SECRET = 'segredo'; process.env.SVC_WHATSAPP_OTP_SECRET = 'segredo';

// Só esta máquina e o Telegram de mentira; o resto derruba o teste.
const pedidos = [], tempos = [], fetchReal = globalThis.fetch;
let telegram = () => Response.json({ ok: true });
globalThis.fetch = async (url, o = {}) => {
  if (String(url).startsWith('https://api.telegram.org/')) { pedidos.push({ url: String(url), corpo: JSON.parse(o.body) }); return telegram(); }
  if (!String(url).startsWith('http://127.0.0.1:')) throw new Error(`rede bloqueada: ${url}`);
  return fetchReal(url, o);
};
const timeoutReal = AbortSignal.timeout;
AbortSignal.timeout = (ms) => { tempos.push(ms); return timeoutReal.call(AbortSignal, ms); };

const banco = require('../apps/IAHUB/backend/central-apis/banco');
const { novo, ROTINAS } = require('../apps/IAHUB/backend/central-apis/chaves');
const alerta = require('../modules/jobs/alerta');
const jaade = require('../apps/IA Service/backend/services/jade-pa-aviso-service');
const noticias = require('../apps/IA Service/backend/services/noticias-agenda-service');
const telegramCmd = require('../apps/IA Command/modules/whatsapp/operational-alerts');

let servidor, app, urlApp, resposta;
before(async () => {
  servidor = http.createServer((q, r) => { let c = ''; q.on('data', d => { c += d; }); q.on('end', () => {
    pedidos.push({ metodo: q.method, url: q.url, tipo: q.headers['content-type'], segredo: q.headers['x-servico-externo-secret'], corpo: c });
    r.writeHead(resposta.status, { 'Content-Type': 'application/json' }); r.end(resposta.corpo);
  }); });
  await new Promise(ok => servidor.listen(0, '127.0.0.1', ok));
  process.env.IA_COMMAND_INTERNAL_URL = `http://127.0.0.1:${servidor.address().port}`;
  const a = express(); a.use(express.json()); require('../apps/IA Service/backend/routes/login-externo-routes')(a);
  await new Promise(ok => { app = a.listen(0, '127.0.0.1', ok); });
  urlApp = `http://127.0.0.1:${app.address().port}`;
});
after(() => { for (const s of [servidor, app]) { s.closeAllConnections(); s.close(); } globalThis.fetch = fetchReal; AbortSignal.timeout = timeoutReal; db.close(); fs.rmSync(pasta, { recursive: true, force: true }); });
beforeEach(() => { bancoFora = false; resposta = { status: 200, corpo: '{"ok":true,"enviados":2}' }; telegram = () => Response.json({ ok: true }); });

const reserva = async () => ({ enviado: false, canais: [], erros: [] });
const rotaLogin = fs.readFileSync(path.join(__dirname, '../apps/IA Service/backend/routes/login-externo-routes.js'), 'utf8').match(/app\.post\('([^']*(?:iniciar|start|codigo|solicitar)[^']*)'/)[1];
const CASOS = {
  'jobs-alerta': [() => alerta.enviar('job caiu', { tipo: 'falha', referencia: 'r', reserva }), () => alerta.listarGrupos(1)],
  'svc-noticias-grupos': [() => noticias.enviarGrupo(1, ['g1'], 'notícia ção', 'ref')],
  'svc-jaade-avisos': [() => jaade.listarGrupos(1), () => jaade.enviarParaGruposIaCommand(1, ['g1'], 'aviso', { finalidade: 'f', referencia: 'r' }), () => jaade.canaisSuporteTalk(1)],
  'svc-login-chat': [async () => { const r = await fetchReal(urlApp + rotaLogin, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"telefone":"65999990000"}' }); return { status: r.status, corpo: await r.json() }; }],
};
async function rodar(fn) {
  pedidos.length = 0; tempos.length = 0;
  let saida; try { saida = { certo: await fn() }; } catch (e) { saida = { erro: e.message }; }
  return { saida, pedidos: [...pedidos], tempos: [...tempos] };
}

test('sem tabela ou sem banco, vale o Antigo', () => {
  assert.equal(novo('jobs-alerta', 1), false);
  bancoFora = true; assert.equal(novo('jobs-alerta', 1), false);
});

for (const [rotina, casos] of Object.entries(CASOS)) test(`${rotina}: mesmo pedido, retorno e erro nos dois caminhos`, async () => {
  for (const [i, fn] of casos.entries()) for (const r of [{ status: 200, corpo: '{"ok":true,"enviados":2}' }, { status: 409, corpo: '{"error":"Canal parado."}' }, { status: 500, corpo: 'quebrou' }]) {
    resposta = r;
    banco.mudarChave(rotina, 1, 'antigo', 't'); const antes = await rodar(fn);
    banco.mudarChave(rotina, 1, 'novo', 't'); assert.equal(novo(rotina, 1), true); assert.equal(novo(rotina, 2), false);
    const depois = await rodar(fn);
    assert.ok(antes.pedidos.length, `${rotina} ${i}: nada enviado`);
    assert.deepEqual(depois.pedidos, antes.pedidos); assert.deepEqual(depois.saida, antes.saida);
    if (rotina === 'svc-login-chat') { assert.deepEqual(antes.tempos, []); assert.ok(depois.tempos.every(t => t === 30000) && depois.tempos.length); } else assert.deepEqual(depois.tempos, antes.tempos);
    banco.mudarChave(rotina, 1, 'antigo', 't'); assert.equal(novo(rotina, 1), false);
  }
});

test('login: aviso e código saem em duas mensagens, nesta ordem, e o código não sai se o aviso falhar', async () => {
  banco.mudarChave('svc-login-chat', 1, 'novo', 't');
  const certo = await rodar(CASOS['svc-login-chat'][0]);
  assert.deepEqual(certo.pedidos.map(p => JSON.parse(p.corpo).finalidadeEnvio), ['iaservice_aviso_acesso', 'iaservice_codigo_acesso']);
  resposta = { status: 500, corpo: '{}' };
  const falha = await rodar(CASOS['svc-login-chat'][0]);
  assert.equal(falha.pedidos.length, 1); assert.equal(falha.saida.certo.status, 503);
});

test('Telegram: mesmo robô, conversa e texto; intervalo entre avisos e falha preservados', async () => {
  const cada = {};
  for (const modo of ['antigo', 'novo']) {
    banco.mudarChave('cmd-telegram', 0, modo, 't');
    cada[modo] = await rodar(() => telegramCmd.alertarOperacionalTelegram('canal caiu', { chave: modo }));
    assert.deepEqual(cada[modo].saida.certo, { ok: true });
    assert.equal((await telegramCmd.alertarOperacionalTelegram('de novo', { chave: modo })).skipped, 'cooldown');
    telegram = () => Response.json({ ok: false }, { status: 500 });
    assert.equal((await telegramCmd.alertarOperacionalTelegram('x', {})).ok, false);
    telegram = () => Response.json({ ok: true });
  }
  const [a, n] = [cada.antigo.pedidos[0], cada.novo.pedidos[0]];
  assert.equal(n.url, a.url); assert.deepEqual({ ...n.corpo, disable_web_page_preview: undefined }, { ...a.corpo, disable_web_page_preview: undefined });
});

test('toda rotina com chave aparece no mapa de uso', () => {
  const comChave = require('../apps/IAHUB/backend/central-apis/catalogo').USOS.filter(u => u.chave).map(u => u.chave).sort();
  assert.deepEqual(comChave, ROTINAS.map(r => r.id).sort());
});

test('registro mostra o caminho que de fato rodou, com o resultado e sem dados da mensagem', async () => {
  const limpar = () => db.exec('DELETE FROM central_apis_chamadas');
  for (const [rotina, casos] of Object.entries(CASOS)) for (const modo of ['antigo', 'novo']) {
    banco.mudarChave(rotina, 1, modo, 't'); limpar(); resposta = { status: 200, corpo: '{"ok":true}' };
    const n = (await rodar(casos[0])).pedidos.length;
    const linhas = banco.chamadas(1);
    assert.equal(linhas.length, n, `${rotina} ${modo}: um registro por pedido`);
    assert.ok(linhas.every(l => l.rotina === rotina && l.caminho === modo && l.ok === 1 && l.empresa_id === 1));
    assert.ok(!/123456|5565999990000|job caiu|notícia/.test(JSON.stringify(linhas)));
    resposta = { status: 409, corpo: '{"error":"Número +55 65 99999-0000 recusado."}' }; await rodar(casos[0]);
    const u = banco.ultimosUsos().find(x => x.rotina === rotina && x.empresa_id === 1);
    assert.deepEqual([u.caminho, u.ok, u.motivo], [modo, 0, 'Número ••• recusado.']);
    assert.equal(banco.chamadas(2).length, 0, 'outra empresa não vê');
  }
  for (const modo of ['antigo', 'novo']) {
    banco.mudarChave('cmd-telegram', 0, modo, 't'); limpar(); await telegramCmd.alertarOperacionalTelegram('x', {});
    assert.deepEqual(banco.ultimosUsos().map(u => [u.rotina, u.empresa_id, u.caminho, u.ok]), [['cmd-telegram', 0, modo, 1]]);
    assert.equal(banco.chamadas(2).length, 1, 'a rotina geral aparece em todas');
  }
});

test('falha no registro não atrapalha o envio', async () => {
  banco.mudarChave('svc-noticias-grupos', 1, 'novo', 't');
  db.exec('ALTER TABLE central_apis_chamadas RENAME TO fora');
  try { const r = await rodar(CASOS['svc-noticias-grupos'][0]); assert.deepEqual(r.saida.certo, { ok: true, enviados: 2 }); assert.equal(r.pedidos.length, 1); }
  finally { db.exec('ALTER TABLE fora RENAME TO central_apis_chamadas'); }
});

test('login: as duas mensagens usam o mesmo caminho, mesmo se a chave mudar no meio', async () => {
  banco.mudarChave('svc-login-chat', 1, 'antigo', 't'); db.exec('DELETE FROM central_apis_chamadas');
  const original = banco.registrarChamada;
  banco.registrarChamada = (r) => { original(r); banco.mudarChave('svc-login-chat', 1, 'novo', 't'); };
  try { await rodar(CASOS['svc-login-chat'][0]); } finally { banco.registrarChamada = original; }
  assert.deepEqual(banco.chamadas(1).map(l => l.caminho), ['antigo', 'antigo']);
});

// Guarda da auditoria de 27/12/2026: envio novo por fora da chave tem de ser decidido, nunca passar despercebido.
test('nenhum envio ao IA Command, Telegram ou SoftExpert escapa da chave sem estar declarado', () => {
  const raiz = path.join(__dirname, '..'), fora = new Set(['node_modules', 'tests', 'testes', 'frontend', 'vendor', 'data', 'dist', 'tmp']);
  const DECLARADOS = {
    'apps/IA Command/modules/routes.js': 'comentário sobre a rota', 'apps/IA Command/modules/whatsapp/servico-externo-routes.js': 'é quem atende a rota',
    'apps/IAHUB/backend/parametros/catalogo.js': 'só texto de ajuda da tela',
    'apps/IAHUB/backend/parametros/alertas-reserva.js': 'componente comum', 'packages/ia-command-cliente/index.js': 'componente comum',
  };
  const achados = [];
  const andar = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!fora.has(e.name)) andar(path.join(d, e.name)); continue; }
    const rel = path.relative(raiz, path.join(d, e.name)).replace(/\\/g, '/');
    if (!rel.endsWith('.js') || rel.startsWith('apps/IAHUB/backend/central-apis/')) continue;
    const texto = fs.readFileSync(path.join(d, e.name), 'utf8');
    if (/whatsapp\/enviar-(grupo-)?servico-externo|api\.telegram\.org|packages\/softexpert'/.test(texto)) achados.push([rel, /chaves'?\)?\.usar\(/.test(texto)]);
    for (const m of texto.matchAll(/(?<!function )\benviarOperacao\(\{([^}]*)/g)) if (!rel.endsWith('softexpert-soap-client.js')) assert.match(m[1], /rotina: '|\.\.\.transporte,/, rel);
  } };
  for (const p of ['apps', 'modules', 'packages']) andar(path.join(raiz, p));
  assert.ok(achados.filter(a => a[1]).length >= 8);
  assert.deepEqual(achados.filter(([r, usa]) => !usa && !DECLARADOS[r]).map(a => a[0]), []);
});
