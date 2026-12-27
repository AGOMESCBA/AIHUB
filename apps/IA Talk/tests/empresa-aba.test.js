'use strict';

// Empresa por aba (contratos §4): X-Talk-Empresa muda a empresa só daquele pedido, com o papel que a
// pessoa tem lá. Sem vínculo, recusa: nunca cai na empresa do cabeçalho. Banco em memória, sem rede.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
require('../backend/seguranca/cifra').definirChaveParaTeste(crypto.randomBytes(32));
const { abrirBanco } = require('../backend/database');
const { criarApp } = require('../backend/servidor');
const sessoes = require('../backend/acesso/sessoes');
const { configurarTempoReal } = require('../backend/tempo-real');
const { assinarTicket } = require('../../IAHUB/backend/ia-talk-entrada');
const par = crypto.generateKeyPairSync('ed25519');

let db, servidor, base;
const T = '2026-01-01T00:00:00.000Z';
const empresa = (id, situacao = 'ativa') => db.prepare("INSERT INTO empresas (id, nome, apelido, situacao, hub_empresa_id, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, `Empresa ${id}`, id.replace('_', '-'), situacao, { emp_a: 1, emp_b: 2 }[id] ?? null, T, T);
const usuario = (id, tel, plataforma = 0) => db.prepare('INSERT INTO usuarios (id, nome, telefone, administrador_plataforma, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, tel, plataforma, T, T);
const membro = (e, u, papel, situacao = 'ativo') => db.prepare('INSERT INTO membros (id, empresa_id, usuario_id, papel, situacao, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?, ?)').run(`mb_${e}_${u}`, e, u, papel, situacao, T, T);
const entrar = (usuarioId, empresaId, extra = {}) => `talk.sid=${sessoes.criar(db, { usuarioId, empresaId, origem: 'hub', ...extra })}`;
const pedir = async (cookie, caminho, aba, op = {}) => {
  const r = await fetch(`${base}/api/admin${caminho}`, { method: op.metodo || 'GET', headers: { cookie, 'Content-Type': 'application/json', ...(aba ? { 'X-Talk-Empresa': aba } : {}) }, body: op.corpo && JSON.stringify(op.corpo) });
  return { status: r.status, corpo: await r.json() };
};

test.before(async () => {
  db = abrirBanco({ arquivo: ':memory:' });
  for (const e of ['emp_a', 'emp_b', 'emp_c']) empresa(e);
  empresa('emp_off', 'inativa');
  usuario('ana', '5565900000001'); membro('emp_a', 'ana', 'admin_empresa'); membro('emp_b', 'ana', 'auditor'); membro('emp_off', 'ana', 'admin_empresa');
  usuario('bia', '5565900000002'); membro('emp_a', 'bia', 'atendente'); membro('emp_b', 'bia', 'atendente'); membro('emp_c', 'bia', 'admin_empresa', 'inativo');
  usuario('root', '5565900000003', 1); membro('emp_a', 'root', 'admin_empresa');
  servidor = http.createServer(criarApp({ db, log: { error() {} }, chavePublicaHub: () => par.publicKey }));
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}/app/ia-talk`;
});
test.after(() => new Promise(r => { servidor.closeAllConnections(); servidor.close(() => { db.close(); r(); }); }));

test('a aba usa a empresa e o papel dela; o cabeçalho não muda', async () => {
  const ana = entrar('ana', 'emp_a');
  const naB = await pedir(ana, '/sessao', 'emp_b');
  assert.equal(naB.corpo.empresa.id, 'emp_b'); assert.equal(naB.corpo.papel, 'auditor');
  assert.ok(!naB.corpo.rotinas.includes('talk-usuarios'));
  assert.deepEqual(naB.corpo.empresas_disponiveis.map(e => [e.id, e.hub_empresa_id]), [['emp_a', 1], ['emp_b', 2]]);
  assert.equal((await pedir(ana, '/usuarios', 'emp_b')).status, 403, 'papel de A não vale em B');
  assert.equal((await pedir(ana, '/usuarios')).status, 200);
  assert.equal((await pedir(ana, '/sessao')).corpo.empresa.id, 'emp_a', 'sessão intacta');
});

test('gravação da aba fica na empresa da aba', async () => {
  const root = entrar('root', 'emp_a');
  const u = await pedir(root, '/usuarios', 'emp_b', { metodo: 'POST', corpo: { nome: 'Novo de B', telefone: '5565911110001', papel: 'supervisor' } });
  assert.equal(u.status, 201);
  assert.deepEqual(db.prepare('SELECT empresa_id FROM membros WHERE usuario_id = ?').all(u.corpo.id).map(m => m.empresa_id), ['emp_b']);
  assert.ok(!(await pedir(root, '/usuarios')).corpo.itens.some(x => x.id === u.corpo.id));
  assert.ok((await pedir(root, '/usuarios', 'emp_b')).corpo.itens.some(x => x.id === u.corpo.id));
});

test('sem vínculo ativo, empresa inativa ou inexistente: recusa, sem cair em outra empresa', async () => {
  const ana = entrar('ana', 'emp_a'), bia = entrar('bia', 'emp_a'), root = entrar('root', 'emp_a');
  for (const [quem, aba] of [[ana, 'emp_c'], [ana, 'emp_off'], [ana, 'emp_x'], [bia, 'emp_c'], [root, 'emp_off']]) {
    for (const c of ['/sessao', '/usuarios', '/conversas']) {
      const r = await pedir(quem, c, aba);
      assert.equal(r.status, 403, `${aba} ${c}`); assert.equal(r.corpo.erro.codigo, 'sem_permissao');
    }
  }
  assert.equal((await pedir('talk.sid=falso', '/sessao', 'emp_b')).status, 401);
});

test('entrada por telefone fica só na própria empresa; rotinas do IAHub não vazam para outra', async () => {
  const tel = entrar('bia', 'emp_a', { origem: 'telefone' });
  assert.equal((await pedir(tel, '/sessao', 'emp_a')).status, 200);
  assert.equal((await pedir(tel, '/sessao', 'emp_b')).status, 403);
  const hub = entrar('bia', 'emp_a', { rotinasHub: ['talk-atendimento', 'talk-usuarios'] });
  assert.deepEqual((await pedir(hub, '/sessao')).corpo.rotinas, ['talk-atendimento', 'talk-usuarios']);
  assert.deepEqual((await pedir(hub, '/sessao', 'emp_b')).corpo.rotinas, ['talk-atendimento']);
});

test('entrada pelo IAHub: em cada empresa valem as rotinas de lá, na aba e ao trocar no cabeçalho', async () => {
  db.prepare("UPDATE usuarios SET hub_usuario_id = '50' WHERE id = 'bia'").run();
  empresa('emp_d'); db.prepare("UPDATE empresas SET hub_empresa_id = 4 WHERE id = 'emp_d'").run(); membro('emp_d', 'bia', 'admin_empresa');
  const ticket = assinarTicket({ usuario: { id: 50, nome: 'Bia', role: 'usuario' }, empresa: { id: 1, razao_social: 'A' }, rotinas: ['talk-usuarios', 'talk-painel'], rotinasEmpresas: [{ r: 'mensagens', e: [2] }] }, { chavePrivada: par.privateKey });
  const r = await fetch(`${base}/api/publico/entrar-hub?ticket=${encodeURIComponent(ticket)}`, { redirect: 'manual' });
  assert.equal(r.status, 302);
  const bia = r.headers.get('set-cookie').split(';')[0];
  const s = (await pedir(bia, '/sessao')).corpo;
  assert.deepEqual(s.rotinas, ['talk-usuarios', 'talk-painel']);
  assert.deepEqual(s.empresas_disponiveis.map(e => e.id), ['emp_a', 'emp_b'], 'emp_d tem vínculo no Talk, mas o IAHub não liberou');
  assert.deepEqual((await pedir(bia, '/sessao', 'emp_b')).corpo.rotinas, ['talk-mensagens']);
  assert.equal((await pedir(bia, '/sessao', 'emp_d')).status, 403);
  assert.equal((await pedir(bia, '/usuarios')).status, 200);
  const trocar = (id) => pedir(bia, '/sessao/empresa', null, { metodo: 'POST', corpo: { empresa_id: id } });
  assert.equal((await trocar('emp_d')).status, 403);
  assert.equal((await trocar('emp_b')).status, 200);
  assert.deepEqual((await pedir(bia, '/sessao')).corpo.rotinas, ['talk-mensagens']);
  assert.equal((await pedir(bia, '/usuarios')).status, 403, 'a permissão de A não foi junto');
  assert.equal((await pedir(bia, '/usuarios', 'emp_a')).status, 200, 'e continua valendo na aba de A');
  assert.equal((await trocar('emp_a')).status, 200);
  assert.deepEqual((await pedir(bia, '/sessao')).corpo.rotinas, ['talk-usuarios', 'talk-painel'], 'voltar devolve as de A');
});

test('entrada pelo IAHub: as outras empresas liberadas já ficam disponíveis, sem entrar antes em cada uma', async () => {
  const entrarHub = async (op) => (await fetch(`${base}/api/publico/entrar-hub?ticket=${encodeURIComponent(assinarTicket(op, { chavePrivada: par.privateKey }))}`, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const nomes = async (c) => (await pedir(c, '/sessao')).corpo.empresas_disponiveis.map(e => e.nome);
  const comum = await entrarHub({ usuario: { id: 60, nome: 'Caio', role: 'usuario' }, empresa: { id: 1 }, rotinas: ['talk-painel'],
    rotinasEmpresas: [{ r: 'painel', e: [1, 21], n: ['A', 'Nova 21'] }, { r: 'canais,painel', e: [22] }], empresasCanais: [{ id: 22, nome: 'Nova 22' }] });
  assert.deepEqual((await nomes(comum)).filter(n => n.startsWith('Nova')), ['Nova 21', 'Nova 22']);
  const id = (h) => db.prepare('SELECT id FROM empresas WHERE hub_empresa_id = ?').get(h).id;
  assert.deepEqual((await pedir(comum, '/sessao', id(21))).corpo.rotinas, ['talk-painel']);
  const adm = await entrarHub({ usuario: { id: 61, nome: 'Dono', role: 'admin' }, empresa: { id: 1 }, empresasCanais: [{ id: 1, nome: 'A' }, { id: 23, nome: 'Nova 23' }] });
  assert.ok((await nomes(adm)).includes('Nova 23'));
  assert.equal((await pedir(comum, '/sessao', id(23))).status, 403, 'não liberada para a pessoa');
  await entrarHub({ usuario: { id: 61, nome: 'Dono', role: 'admin' }, empresa: { id: 1 }, empresasCanais: [{ id: 23, nome: 'Nova 23' }] });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM empresas WHERE hub_empresa_id = 23').get().n, 1, 'não duplica');
});

test('sessão antiga (lista simples) não leva a permissão ao trocar no cabeçalho', async () => {
  const hub = entrar('bia', 'emp_a', { rotinasHub: ['talk-atendimento', 'talk-usuarios'] });
  assert.equal((await pedir(hub, '/sessao/empresa', null, { metodo: 'POST', corpo: { empresa_id: 'emp_b' } })).status, 200);
  assert.deepEqual((await pedir(hub, '/sessao')).corpo.rotinas, ['talk-atendimento']);
});

test('tempo real: o socket entra na empresa da aba e cai quando o vínculo acaba', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const vivos = [];
  const ns = { use(fn) { this.usar = fn; }, on() {}, fetchSockets: async () => vivos };
  configurarTempoReal(ns, { db, supervisor: {} });
  const cookie = entrar('ana', 'emp_a');
  const conectar = (emp) => new Promise(r => { const s = { handshake: { headers: { cookie }, auth: emp ? { empresa: emp } : {} }, data: {}, caiu: false, disconnect() { this.caiu = true; } }; ns.usar(s, err => r({ err, s })); });
  const a = await conectar(), b = await conectar('emp_b');
  assert.equal(a.s.data.empresaId, 'emp_a'); assert.equal(b.s.data.empresaId, 'emp_b'); assert.equal(b.s.data.acesso.empresaId, 'emp_b');
  assert.equal((await conectar('emp_c')).err.message, 'sem_permissao');
  vivos.push(a.s, b.s);
  t.mock.timers.tick(60_000); await new Promise(r => setImmediate(r));
  assert.deepEqual([a.s.caiu, b.s.caiu], [false, false]);
  db.prepare("UPDATE membros SET situacao = 'inativo' WHERE empresa_id = 'emp_b' AND usuario_id = 'ana'").run();
  t.mock.timers.tick(60_000); await new Promise(r => setImmediate(r));
  assert.deepEqual([a.s.caiu, b.s.caiu], [false, true]);
});
