'use strict';

// P3 — identidade do atendente (servidor REAL): papel Atendente só com o atendimento; login dele vai
// sempre ao portal; telas da administração levam ao portal; API da administração recusa; número não
// cadastrado vai para a Auditoria; código pelo WhatsApp do próprio Talk (direto, sem fila) com reserva.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { criarApp } = require('../backend/servidor');
const { rotinasDe } = require('../backend/acesso/papeis');
const { criarTransporteCanalTalk, emSequencia } = require('../backend/acesso/envio-codigo');
const { executar: primeiroAcesso } = require('../backend/cli/primeiro-acesso');
const { novoId } = require('../backend/ids');
cifra.definirChaveParaTeste(crypto.randomBytes(32));

const codigos = [];
let db; let base; let servidor;

test.before(async () => {
  db = abrirBanco({ arquivo: ':memory:' });
  const transportes = { whatsapp: async (d) => { codigos.push(d.codigo); return { ok: true }; } };
  servidor = http.createServer(criarApp({ db, log: { error() {} }, transportes }));
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}/app/ia-talk`;
});
test.after(() => new Promise(r => servidor.close(r)));

function navegador() {
  let cookie = '';
  return async (caminho, { metodo = 'GET', corpo } = {}) => {
    const r = await fetch(`${base}${caminho}`, { method: metodo, redirect: 'manual',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
    const sc = r.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const tipo = r.headers.get('content-type') || '';
    return { status: r.status, local: r.headers.get('location'), corpo: tipo.includes('json') ? await r.json() : await r.text() };
  };
}
async function entrar(telefone) {
  const ir = navegador();
  const pedido = await ir('/api/publico/login/codigo', { metodo: 'POST', corpo: { apelido: 'j2a', telefone } });
  const r = await ir('/api/publico/login/confirmar', { metodo: 'POST', corpo: { desafio_id: pedido.corpo.desafio_id, codigo: codigos.at(-1) } });
  return { ir, redirecionar: r.corpo.redirecionar };
}

test('papel Atendente só tem o atendimento', () => {
  assert.deepEqual(rotinasDe({ papel: 'atendente' }), ['talk-atendimento']);
});

test('atendente: login vai ao portal sem pedir; administração leva ao portal; API recusa; administrador segue normal', async () => {
  const admin = navegador();
  const { link } = primeiroAcesso({ db, nome: 'Ana Admin', telefone: '5565999990001', empresa: 'J2A', apelido: 'j2a' });
  await admin(link.slice(link.indexOf('/api/publico')));
  assert.equal((await admin('/api/admin/usuarios', { metodo: 'POST', corpo: { nome: 'Carla', telefone: '65 99999-0003', papel: 'atendente' } })).status, 201);

  const carla = await entrar('(65) 99999-0003');
  assert.equal(carla.redirecionar, '/app/ia-talk/j2a/atendimento', 'login comum do atendente vai ao portal');
  for (const pagina of ['/shell.html', '/', '/canais.html', '/atendimento.html']) {
    const r = await carla.ir(pagina);
    assert.equal(r.status, 302, pagina);
    assert.equal(r.local, '/app/ia-talk/j2a/atendimento', pagina);
  }
  assert.notEqual((await carla.ir('/portal.html')).status, 302, 'o portal continua acessível');
  assert.equal((await carla.ir('/api/admin/canais')).corpo.erro.codigo, 'sem_permissao');
  assert.equal((await carla.ir('/api/admin/conversas')).status, 200, 'o atendimento funciona');

  const antes = codigos.length;
  const ana = await entrar('5565999990001');
  assert.equal(codigos.length, antes);
  assert.equal(ana.redirecionar, undefined);
  assert.equal((await ana.ir('/api/admin/sessao')).status, 401);
  assert.equal((await admin('/shell.html')).status, 200);
  assert.equal((await carla.ir('/api/admin/sair', { metodo: 'POST' })).corpo.redirecionar, '/app/ia-talk/j2a');
  assert.equal((await carla.ir('/api/admin/sessao')).status, 401);
});

test('só atendente e supervisor recebem código e o vínculo é conferido novamente na confirmação', async () => {
  const ir = navegador();
  const telefone = '5565999990003';
  const pedir = () => ir('/api/publico/login/codigo', { metodo: 'POST', corpo: { apelido: 'j2a', telefone } });
  const pedido = await pedir();
  const codigo = codigos.at(-1);
  const antes = codigos.length;
  const papel = db.prepare('UPDATE membros SET papel = ? WHERE usuario_id = (SELECT id FROM usuarios WHERE telefone = ?)');
  papel.run('auditor', telefone);
  const negado = await ir('/api/publico/login/confirmar', { metodo: 'POST', corpo: { desafio_id: pedido.corpo.desafio_id, codigo } });
  assert.equal(negado.status, 404);
  assert.equal((await pedir()).status, 200);
  assert.equal(codigos.length, antes);
  assert.equal((await ir('/api/admin/sessao')).status, 401);
  papel.run('atendente', telefone);
});

test('supervisor por telefone usa só o chat; o sistema continua pelo IAHub', async () => {
  const telefone = '5565999990077', t = new Date().toISOString(), id = novoId('usuario');
  db.prepare('INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?)').run(id, 'Sueli', telefone, t, t);
  db.prepare("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, (SELECT id FROM empresas WHERE apelido = 'j2a'), ?, 'supervisor', ?, ?)").run(novoId('membro'), id, t, t);
  const sup = await entrar(telefone);
  assert.equal(sup.redirecionar, '/app/ia-talk/j2a/atendimento');
  const s = (await sup.ir('/api/admin/sessao')).corpo;
  assert.equal(s.papel, 'supervisor'); assert.deepEqual(s.rotinas, ['talk-atendimento']);
  assert.equal((await sup.ir('/api/admin/conversas')).status, 200, 'o chat funciona');
  for (const rota of ['/canais', '/usuarios']) assert.equal((await sup.ir(`/api/admin${rota}`)).status, 403, rota);
  const r = await sup.ir('/shell.html');
  assert.equal(r.status, 302); assert.equal(r.local, '/app/ia-talk/j2a/atendimento');
});

test('número não cadastrado: mesma resposta na tela, registro mascarado na Auditoria', async () => {
  const ir = navegador();
  const r = await ir('/api/publico/login/codigo', { metodo: 'POST', corpo: { apelido: 'j2a', telefone: '65 98888-7777' } });
  assert.equal(r.status, 200);
  const aud = db.prepare("SELECT resumo FROM auditoria WHERE acao = 'login.numero_nao_cadastrado'").get();
  assert.ok(aud);
  assert.doesNotMatch(aud.resumo, /988887777/, 'número mascarado');
});

test('código pelo canal do Talk: direto ao processo do canal (sem fila), canal certo, reserva quando não há canal', async () => {
  const t = new Date().toISOString();
  const emp = db.prepare("SELECT id, nome FROM empresas WHERE apelido = 'j2a'").get();
  const canal = (estado, envio) => {
    const id = novoId('canal');
    db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em, envio_modo)
      VALUES (?, ?, 'C', 'wweb', ?, ?, 1, ?, ?, ?, ?)`).run(id, emp.id, estado, t, id, t, t, envio);
    return id;
  };
  canal('desconectado', 'qualquer');
  canal('conectado', 'desligado');
  const certo = canal('conectado', 'teste');
  const enviados = []; const linhas = [];
  const supervisor = { enviar: async (id, env) => { enviados.push([id, env]); return { ok: true }; }, log: (id, tipo, msg) => linhas.push([id, tipo, msg]) };
  const antes = db.prepare('SELECT COUNT(*) n FROM mensagens').get().n;
  const r = await criarTransporteCanalTalk({ db, supervisor })({ empresa: emp, telefone: '5565999990003', codigo: '123456' });
  assert.equal(r.ok, true);
  assert.equal(enviados[0][0], certo, 'canal conectado e com envio ligado (lista de teste não barra login)');
  assert.match(enviados[0][1].texto, /123456/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM mensagens').get().n, antes, 'o código não vai para a fila nem para o histórico');
  assert.doesNotMatch(linhas[0][2], /123456/, 'o Terminal não mostra o código');

  const semCanal = criarTransporteCanalTalk({ db, supervisor: null });
  let reserva = 0;
  const seq = emSequencia(semCanal, async () => { reserva++; return { ok: true }; });
  assert.equal((await seq({ empresa: emp, telefone: '5565999990003', codigo: '1' })).ok, true);
  assert.equal(reserva, 1, 'sem canal do Talk, tenta o próximo (IA Command)');
});
