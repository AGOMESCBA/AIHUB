'use strict';

// Chaves do número compartilhado configuradas no IA Talk › Canais. O valor mora no canal do
// IA Command (lá cada mensagem é decidida sem depender do Talk); o Talk lê e grava pelas rotas
// internas. Servidor REAL do Talk com um IA Command falso (sem rede, sem banco de produção).

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { criarApp } = require('../backend/servidor');
const { executar: primeiroAcesso } = require('../backend/cli/primeiro-acesso');
const { novoId } = require('../backend/ids');
const { criarClienteIaCommand } = require('../backend/atendimento/ia-command');
cifra.definirChaveParaTeste(crypto.randomBytes(32));

const NUMERO = '5565999991752';

// IA Command falso: guarda as chaves por número e registra cada chamada.
function iaCommandFalso() {
  const f = { modo: 'ok', chamadas: [], estado: new Map([[NUMERO, { repassar: false, suporte: false }]]) };
  f.chaves = async (canal) => {
    f.chamadas.push(['chaves', canal]);
    if (f.modo === 'fora') return null;
    const e = f.estado.get(canal);
    return e ? { canal_encontrado: true, ...e } : { canal_encontrado: false };
  };
  f.definirChaves = async (canal, valores) => {
    f.chamadas.push(['definir', canal, valores]);
    if (f.modo === 'falha_gravar') return null;
    const e = f.estado.get(canal);
    if (!e) return { canal_encontrado: false };
    for (const k of ['repassar', 'suporte']) if (typeof valores[k] === 'boolean') e[k] = valores[k];
    return { canal_encontrado: true, ...e };
  };
  return f;
}

async function montar() {
  const db = abrirBanco({ arquivo: ':memory:' });
  const iac = iaCommandFalso();
  const servidor = http.createServer(criarApp({ db, log: { error() {} }, transportes: { whatsapp: async () => ({ ok: true }) }, iaCommand: iac }));
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${servidor.address().port}/app/ia-talk`;
  const entrar = async (dados) => {
    const { link } = primeiroAcesso({ db, ...dados });
    const login = await fetch(`${base}${link.slice(link.indexOf('/api/publico'))}`, { redirect: 'manual' });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    return async (caminho, metodo = 'GET', corpo) => {
      const r = await fetch(`${base}/api/admin${caminho}`, { method: metodo, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: corpo && JSON.stringify(corpo) });
      return { status: r.status, corpo: await r.json() };
    };
  };
  const api = await entrar({ nome: 'Ana Admin', telefone: '5565999990001', empresa: 'J2A Consultoria', apelido: 'j2a' });
  const emp = db.prepare("SELECT id FROM empresas WHERE apelido = 'j2a'").get().id;
  const t = new Date().toISOString();
  const setor = novoId('setor');
  db.prepare("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'suporte', 'Suporte', ?, ?)").run(setor, emp, t, t);
  const canal = (uso, numero, dona = emp) => {
    const id = novoId('canal');
    db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em, uso, atendimento_empresa_id, setor_padrao_id)
      VALUES (?, ?, ?, ?, 'wweb', 'parado', ?, 0, ?, ?, ?, ?, ?, ?)`).run(id, dona, `Canal ${uso}`, numero, t, 's_' + crypto.randomBytes(6).toString('hex'), t, t, uso,
      uso === 'integracao' ? null : dona, uso === 'integracao' ? null : (dona === emp ? setor : null));
    db.prepare('INSERT INTO canal_empresas (canal_id, empresa_id, padrao) VALUES (?, ?, 0)').run(id, dona);
    return id;
  };
  const auditorias = () => db.prepare("SELECT resumo FROM auditoria WHERE acao = 'canal.ia_command' ORDER BY rowid").all().map(r => r.resumo);
  return { db, iac, servidor, base, api, entrar, emp, canal, auditorias, fechar: () => new Promise(r => servidor.close(r)) };
}

test('rotas /canais/:id/ia-command: leitura, gravação, auditoria, validação e falhas do IA Command', async () => {
  const m = await montar();
  try {
    const comp = m.canal('compartilhado', NUMERO);
    const integ = m.canal('integracao', '5565900000001');
    const atend = m.canal('atendimento', '5565900000002');

    // Só no número compartilhado.
    for (const id of [integ, atend]) {
      assert.equal((await m.api(`/canais/${id}/ia-command`)).status, 409, 'GET fora do compartilhado');
      assert.equal((await m.api(`/canais/${id}/ia-command`, 'PUT', { repassar: true })).status, 409, 'PUT fora do compartilhado');
    }
    assert.equal((await m.api('/canais/canal_inexistente/ia-command')).status, 404);
    assert.equal(m.iac.chamadas.length, 0, 'nada foi perguntado ao IA Command por canal errado');

    // Leitura.
    const g = await m.api(`/canais/${comp}/ia-command`);
    assert.equal(g.status, 200);
    assert.deepEqual(g.corpo, { canal_encontrado: true, repassar: false, suporte: false, pode_alterar: true });

    // Validação: nada chega ao IA Command.
    m.iac.chamadas.length = 0;
    for (const corpo of [{}, { repassar: 1 }, { repassar: 'true' }, { suporte: null }, { outro: true }, { repassar: true, suporte: '0' }]) {
      assert.equal((await m.api(`/canais/${comp}/ia-command`, 'PUT', corpo)).status, 400, JSON.stringify(corpo));
    }
    assert.equal(m.iac.chamadas.length, 0);

    // Gravação parcial + auditoria (uma linha por chave que mudou).
    const p1 = await m.api(`/canais/${comp}/ia-command`, 'PUT', { repassar: true });
    assert.equal(p1.status, 200);
    assert.deepEqual(p1.corpo, { canal_encontrado: true, repassar: true, suporte: false, pode_alterar: true });
    assert.deepEqual(m.iac.chamadas.at(-1), ['definir', NUMERO, { repassar: true }]);
    assert.deepEqual(m.auditorias(), ['Atender aqui quem não é autorizado no IA Command (canal Canal compartilhado): não → sim']);
    // Mesmo valor de novo: grava sem nova linha de auditoria.
    assert.equal((await m.api(`/canais/${comp}/ia-command`, 'PUT', { repassar: true })).status, 200);
    assert.equal(m.auditorias().length, 1);
    const p2 = await m.api(`/canais/${comp}/ia-command`, 'PUT', { suporte: true, repassar: false });
    assert.deepEqual([p2.corpo.repassar, p2.corpo.suporte], [false, true]);
    assert.deepEqual(m.auditorias().slice(1).sort(), [
      'Atender aqui quem não é autorizado no IA Command (canal Canal compartilhado): sim → não',
      'Palavras de suporte levam à Jaade (canal Canal compartilhado): não → sim',
    ]);

    // IA Command fora do ar: leitura e gravação 503, nada gravado.
    m.iac.modo = 'fora';
    m.iac.chamadas.length = 0;
    assert.equal((await m.api(`/canais/${comp}/ia-command`)).status, 503);
    const fora = await m.api(`/canais/${comp}/ia-command`, 'PUT', { repassar: true });
    assert.equal(fora.status, 503);
    assert.ok(!m.iac.chamadas.some(c => c[0] === 'definir'), 'sem leitura, não tenta gravar');
    assert.equal(m.iac.estado.get(NUMERO).repassar, false);

    // Leu, mas a gravação não foi confirmada: 503 e sem auditoria.
    m.iac.modo = 'falha_gravar';
    const antes = m.auditorias().length;
    assert.equal((await m.api(`/canais/${comp}/ia-command`, 'PUT', { repassar: true })).status, 503);
    assert.equal(m.auditorias().length, antes);

    // Número sem canal no IA Command: 409 e sem gravação.
    m.iac.modo = 'ok';
    m.iac.estado.delete(NUMERO);
    m.iac.chamadas.length = 0;
    const sem = await m.api(`/canais/${comp}/ia-command`, 'PUT', { repassar: true });
    assert.equal(sem.status, 409);
    assert.match(sem.corpo.erro.mensagem || JSON.stringify(sem.corpo), /não tem um canal ativo/);
    assert.ok(!m.iac.chamadas.some(c => c[0] === 'definir'));
    assert.deepEqual((await m.api(`/canais/${comp}/ia-command`)).corpo, { canal_encontrado: false, pode_alterar: true });
  } finally { await m.fechar(); }
});

test('rotas /canais/:id/ia-command: só a plataforma grava; outra empresa não enxerga; sem sessão 401', async () => {
  const m = await montar();
  try {
    const comp = m.canal('compartilhado', NUMERO);
    // Canal compartilhado de OUTRA empresa: indistinguível de inexistente.
    const t = new Date().toISOString();
    const outra = novoId('empresa');
    m.db.prepare("INSERT INTO empresas (id, nome, apelido, situacao, criado_em, atualizado_em) VALUES (?, 'Outra', 'outra', 'ativa', ?, ?)").run(outra, t, t);
    const deOutra = m.canal('compartilhado', '5565988887777', outra);
    assert.equal((await m.api(`/canais/${deOutra}/ia-command`)).status, 404);
    assert.equal((await m.api(`/canais/${deOutra}/ia-command`, 'PUT', { repassar: true })).status, 404);

    // Sem sessão.
    const anon = await fetch(`${m.base}/api/admin/canais/${comp}/ia-command`);
    assert.equal(anon.status, 401);
    const anonPut = await fetch(`${m.base}/api/admin/canais/${comp}/ia-command`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{"repassar":true}' });
    assert.ok([401, 403].includes(anonPut.status), `PUT sem sessão: ${anonPut.status}`);

    // Mesmo usuário sem a administração da plataforma: vê, não grava.
    m.db.prepare('UPDATE usuarios SET administrador_plataforma = 0').run();
    m.iac.chamadas.length = 0;
    const g = await m.api(`/canais/${comp}/ia-command`);
    assert.equal(g.status, 200);
    assert.equal(g.corpo.pode_alterar, false);
    const p = await m.api(`/canais/${comp}/ia-command`, 'PUT', { repassar: true });
    assert.equal(p.status, 403);
    assert.ok(!m.iac.chamadas.some(c => c[0] === 'definir'), 'recusa antes de chamar o IA Command');
    assert.equal(m.iac.estado.get(NUMERO).repassar, false);
    assert.deepEqual(m.auditorias(), []);
  } finally { await m.fechar(); }
});

test('cliente do IA Command: rota, segredo, corpo e falhas viram null', async () => {
  const pedidos = [];
  const fetchFn = async (url, op) => { pedidos.push({ url: String(url), op }); return { ok: true, json: async () => ({ canal_encontrado: true, repassar: true, suporte: false }) }; };
  const env = { IAC_WHATSAPP_SERVICO_EXTERNO_SECRET: 'segredo-teste', IA_COMMAND_INTERNAL_URL: 'http://127.0.0.1:3999' };
  const c = criarClienteIaCommand({ env, fetchFn });
  assert.deepEqual(await c.chaves(NUMERO), { canal_encontrado: true, repassar: true, suporte: false });
  await c.definirChaves(NUMERO, { suporte: true });
  assert.equal(pedidos[0].url, 'http://127.0.0.1:3999/api/ia-command/whatsapp/talk/chaves');
  assert.equal(pedidos[1].url, 'http://127.0.0.1:3999/api/ia-command/whatsapp/talk/chaves/definir');
  assert.equal(pedidos[0].op.method, 'POST');
  assert.equal(pedidos[0].op.headers['X-Servico-Externo-Secret'], 'segredo-teste');
  assert.deepEqual(JSON.parse(pedidos[0].op.body), { canal: NUMERO });
  assert.deepEqual(JSON.parse(pedidos[1].op.body), { canal: NUMERO, suporte: true }, 'chave não enviada fica de fora (undefined some no JSON)');

  assert.equal(await criarClienteIaCommand({ env: {}, fetchFn }).chaves(NUMERO), null, 'sem segredo: null, sem chamar');
  assert.equal(pedidos.length, 2);
  assert.equal(await criarClienteIaCommand({ env, fetchFn: async () => ({ ok: false, json: async () => ({}) }) }).chaves(NUMERO), null, 'HTTP de erro: null');
  assert.equal(await criarClienteIaCommand({ env, fetchFn: async () => { throw new Error('ECONNREFUSED'); } }).definirChaves(NUMERO, { repassar: true }), null, 'fora do ar: null');
});
