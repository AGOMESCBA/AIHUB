'use strict';

// Revisão da atuação híbrida entregue (migration 16 + rotas /canais/:id/atuacao), no servidor real
// com banco temporário e dados fictícios. Sem WhatsApp: o supervisor de canais é um falso que
// registra qualquer chamada (nenhuma operação de atuação pode conectar, parar ou trocar sessão).

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco, aplicarMigracoes } = require('../backend/database');
const MIGRACOES = require('../backend/database/migrations');
const { criarApp } = require('../backend/servidor');
const { Atendimento } = require('../backend/atendimento/servico');
const sessoes = require('../backend/acesso/sessoes');
const repo = require('../backend/atendimento/repositorio');
const { novoId, agora } = require('../backend/ids');

cifra.definirChaveParaTeste(crypto.randomBytes(32));

let pasta; let db; let servidor; let base; let atendimento;
const chamadasSupervisor = [];
let seq = 5565900004000;

// Supervisor falso: qualquer método chamado fica registrado (e não faz nada).
const supervisorFalso = new Proxy({}, { get: (_alvo, nome) => (nome === 'then' ? undefined : (...a) => { chamadasSupervisor.push(String(nome)); return nome === 'temSessao' ? false : undefined; }) });

test.before(async () => {
  pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-f6-'));
  db = abrirBanco({ arquivo: path.join(pasta, 'talk.db') });
  atendimento = new Atendimento({ db });
  servidor = http.createServer(criarApp({ db, log: { error() {} }, atendimento, supervisor: supervisorFalso, transportes: { whatsapp: async () => ({ ok: false }) } }));
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}`;
});
test.after(async () => {
  await new Promise(r => servidor.close(r));
  db.close();
  fs.rmSync(pasta, { recursive: true, force: true });
});

const ir = (token) => async (caminho, { metodo = 'GET', corpo } = {}) => {
  const r = await fetch(`${base}/app/ia-talk/api/admin${caminho}`, { method: metodo,
    headers: { 'Content-Type': 'application/json', Cookie: `talk.sid=${token}` }, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
  return { status: r.status, corpo: await r.json().catch(() => null) };
};
function empresa(nome) {
  const id = novoId('empresa'); const t = agora();
  db.prepare("INSERT INTO empresas (id, nome, situacao, criado_em, atualizado_em) VALUES (?, ?, 'ativa', ?, ?)").run(id, nome, t, t);
  return id;
}
function pessoa(empresaId, nome, papel, { plataforma = false } = {}) {
  const id = novoId('usuario'); const t = agora();
  db.prepare('INSERT INTO usuarios (id, nome, telefone, administrador_plataforma, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(id, nome, String(seq++), plataforma ? 1 : 0, t, t);
  db.prepare('INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(novoId('membro'), empresaId, id, papel, t, t);
  return { id, nome, ir: ir(sessoes.criar(db, { usuarioId: id, empresaId, origem: !plataforma && papel === 'atendente' ? 'telefone' : 'hub' })) };
}
function setor(empresaId, nome, membros = []) {
  const id = novoId('setor'); const t = agora();
  db.prepare('INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(id, empresaId, `s-${id.slice(-6).toLowerCase()}`, nome, t, t);
  for (const u of membros) db.prepare('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)').run(id, u.id);
  return id;
}
function canal(empresaId, setorId, { uso = 'atendimento' } = {}) {
  const id = novoId('canal'); const t = agora();
  db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES (?, ?, ?, ?, 'wweb', 'conectado', ?, 1, ?, ?, ?, ?, ?, ?)`).run(id, empresaId, `Número ${id.slice(-4)}`, String(seq++), t, novoId('sessao'), t, t, uso, empresaId, setorId);
  db.prepare('INSERT INTO canal_empresas (canal_id, empresa_id, padrao) VALUES (?, ?, 0)').run(id, empresaId);
  return id;
}
const sessaoDoNumero = (id) => db.prepare('SELECT numero, ligado, estado, sessao_id FROM canais WHERE id = ?').get(id);

function cenario() {
  const ea = empresa('Alfa'); const eb = empresa('Beta');
  const adm = pessoa(ea, 'Adm Alfa', 'admin_empresa');
  const plat = pessoa(ea, 'Plataforma', 'admin_empresa', { plataforma: true });
  const davi = pessoa(ea, 'Davi', 'atendente');
  const bia = pessoa(ea, 'Bia', 'atendente');
  const atd = pessoa(ea, 'Atendente sem Canais', 'atendente');
  const admB = pessoa(eb, 'Adm Beta', 'admin_empresa');
  const userB = pessoa(eb, 'Gente da Beta', 'atendente');
  const sup = setor(ea, 'Suporte', [davi, bia]);
  const supB = setor(eb, 'Suporte B', [userB]);
  const inst = canal(ea, sup);
  const ind = canal(ea, sup);
  return { ea, eb, adm, plat, davi, bia, atd, admB, userB, sup, supB, inst, ind };
}

// ── Migration 16 ────────────────────────────────────────────────────────────
test('migration 16 sobre banco com dados: todo canal existente fica institucional, sessão e dados intactos', () => {
  const dbm = abrirBanco({ arquivo: ':memory:' }); // abrirBanco já migra tudo; refaço do zero até a 15
  dbm.close();
  const Database = require('better-sqlite3');
  const velho = new Database(':memory:');
  velho.pragma('foreign_keys = ON');
  try {
    aplicarMigracoes(velho, MIGRACOES.filter(m => m.versao <= 15));
    const t = agora();
    velho.prepare("INSERT INTO empresas (id, nome, criado_em, atualizado_em) VALUES ('e1', 'Alfa', ?, ?)").run(t, t);
    velho.prepare("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES ('s1', 'e1', 'sup', 'Suporte', ?, ?)").run(t, t);
    const ins = velho.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em, uso, atendimento_empresa_id, setor_padrao_id)
      VALUES (?, 'e1', ?, ?, 'wweb', ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    ins.run('c_int', 'Integração', '5565900000001', 'parado', t, 0, 'ses1', t, t, 'integracao', null, null);
    ins.run('c_atd', 'Atendimento', '5565900000002', 'conectado', t, 1, 'ses2', t, t, 'atendimento', 'e1', 's1');
    ins.run('c_cmp', 'Compartilhado', '5565900000003', 'conectado', t, 1, 'ses3', t, t, 'compartilhado', 'e1', 's1');
    const antes = velho.prepare('SELECT * FROM canais ORDER BY id').all();
    // Só até a 16 (a 17, de grupos, tem teste próprio em f9).
    assert.deepEqual(aplicarMigracoes(velho, MIGRACOES.filter(m => m.versao <= 16)), [16]);
    const depois = velho.prepare('SELECT * FROM canais ORDER BY id').all();
    assert.deepEqual(depois.map(c => [c.tipo_numero, c.titular_usuario_id]), [['institucional', null], ['institucional', null], ['institucional', null]]);
    assert.deepEqual(depois.map(({ tipo_numero, titular_usuario_id, ...resto }) => resto), antes, 'nenhuma outra coluna muda');
    assert.equal(velho.prepare('SELECT COUNT(*) AS n FROM canal_setores').get().n, 0, 'sem lista = todos os setores (como hoje)');
    assert.equal(velho.prepare('SELECT COUNT(*) AS n FROM canal_autorizacoes').get().n, 0, 'ninguém ganha autorização');
    assert.deepEqual(aplicarMigracoes(velho, MIGRACOES.filter(m => m.versao <= 16)), [], 'não reaplica');
    assert.throws(() => velho.prepare("UPDATE canais SET tipo_numero = 'outro' WHERE id = 'c_atd'").run(), /CHECK/);
  } finally { velho.close(); }
});

// ── Rotas /canais/:id/atuacao ───────────────────────────────────────────────
test('rotas: exigem talk-canais; outra empresa nunca vê nem altera (404), nem pelo número compartilhado', async () => {
  const c = cenario();
  assert.equal((await c.adm.ir(`/canais/${c.inst}/atuacao`)).status, 200);
  assert.equal((await c.atd.ir(`/canais/${c.inst}/atuacao`)).status, 403, 'sem a rotina Canais');
  assert.equal((await c.admB.ir(`/canais/${c.inst}/atuacao`)).status, 404);
  assert.equal((await c.admB.ir(`/canais/${c.inst}/atuacao`, { metodo: 'PUT', corpo: { tipo: 'institucional' } })).status, 404);
  // Número da A também vinculado à B (integração): a B continua sem acesso à configuração.
  db.prepare('INSERT INTO canal_empresas (canal_id, empresa_id) VALUES (?, ?)').run(c.inst, c.eb);
  assert.equal((await c.admB.ir(`/canais/${c.inst}/atuacao`)).status, 404);
  assert.equal((await c.admB.ir(`/canais/${c.inst}/atuacao/autorizacoes/${c.userB.id}`, { metodo: 'PUT', corpo: { pode_ver: true } })).status, 404);
  // As opções da tela são só da empresa da sessão.
  const opc = (await c.adm.ir(`/canais/${c.inst}/atuacao`)).corpo;
  assert.ok(!opc.usuarios.some(u => u.id === c.userB.id || u.id === c.admB.id));
  assert.ok(!opc.setores.some(s => s.id === c.supB));
});

test('rotas: individual exige titular ativo da empresa; enviar exige ver; papel não dá acesso; auditoria identifica', async () => {
  const c = cenario();
  db.prepare("UPDATE membros SET situacao = 'inativo' WHERE usuario_id = ?").run(c.bia.id);
  assert.equal((await c.adm.ir(`/canais/${c.ind}/atuacao`, { metodo: 'PUT', corpo: { tipo: 'individual', titular_id: c.bia.id } })).status, 400, 'titular inativo');
  assert.equal((await c.adm.ir(`/canais/${c.ind}/atuacao`, { metodo: 'PUT', corpo: { tipo: 'individual', titular_id: c.userB.id } })).status, 400, 'titular de outra empresa');
  db.prepare("UPDATE membros SET situacao = 'ativo' WHERE usuario_id = ?").run(c.bia.id);
  db.prepare("UPDATE usuarios SET situacao = 'inativo' WHERE id = ?").run(c.davi.id);
  assert.equal((await c.adm.ir(`/canais/${c.ind}/atuacao`, { metodo: 'PUT', corpo: { tipo: 'individual', titular_id: c.davi.id } })).status, 400, 'usuário inativo');
  db.prepare("UPDATE usuarios SET situacao = 'ativo' WHERE id = ?").run(c.davi.id);
  const r = await c.adm.ir(`/canais/${c.ind}/atuacao`, { metodo: 'PUT', corpo: { tipo: 'individual', titular_id: c.davi.id } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.corpo.autorizados.map(a => a.id), [c.davi.id], 'só o titular; o administrador não ganha nada');
  assert.equal((await c.adm.ir(`/canais/${c.ind}/atuacao/autorizacoes/${c.bia.id}`, { metodo: 'PUT', corpo: { pode_ver: false, pode_enviar: true } })).status, 400);
  assert.equal((await c.adm.ir(`/canais/${c.ind}/atuacao/autorizacoes/${c.bia.id}`, { metodo: 'PUT', corpo: { pode_ver: true, pode_enviar: true } })).status, 200);
  // Papel administrativo (admin_empresa e plataforma) não vê a conversa do número individual na Central.
  const ct = novoId('contato'); const t = agora();
  db.prepare('INSERT INTO contatos (id, empresa_id, telefone, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(ct, c.ea, String(seq++), 'Cliente', t, t);
  const cv = novoId('conversa');
  db.prepare(`INSERT INTO conversas (id, empresa_id, protocolo, canal_id, contato_id, setor_id, aberta_em, atualizada_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(cv, c.ea, `2026-${String(seq).slice(-6)}`, c.ind, ct, c.sup, t, t);
  assert.equal((await c.adm.ir(`/conversas/${cv}`)).status, 404);
  assert.equal((await c.plat.ir(`/conversas/${cv}`)).status, 404);
  assert.equal(atendimento.podeVer({ empresaId: c.ea, usuarioId: c.bia.id, veTudo: false }, repo.buscarConversa(db, c.ea, cv)), true);
  assert.equal((await c.adm.ir(`/canais/${c.ind}/atuacao/autorizacoes/${c.bia.id}`, { metodo: 'DELETE' })).status, 200);
  // Auditoria: quem, sobre quem e o quê.
  const aud = db.prepare("SELECT acao, usuario_id, resumo FROM auditoria WHERE alvo_id = ? AND acao LIKE 'canal.%' ORDER BY rowid").all(c.ind);
  assert.deepEqual(aud.map(a => a.acao), ['canal.atuacao_alterada', 'canal.autorizacao_alterada', 'canal.autorizacao_revogada']);
  assert.ok(aud.every(a => a.usuario_id === c.adm.id));
  assert.match(aud[0].resumo, /individual, titular Davi/);
  assert.match(aud[1].resumo, /Autorizou Bia .*ver sim, enviar sim/);
  assert.match(aud[2].resumo, /Revogou a autorização de Bia/);
  // Revogar com id de outra empresa: nome nunca vai para a auditoria da A.
  await c.adm.ir(`/canais/${c.ind}/atuacao/autorizacoes/${c.userB.id}`, { metodo: 'DELETE' });
  assert.ok(!db.prepare('SELECT resumo FROM auditoria WHERE empresa_id = ?').all(c.ea).some(a => a.resumo.includes('Gente da Beta')));
});

test('nenhuma operação de atuação conecta, para ou troca a sessão do WhatsApp', async () => {
  const c = cenario();
  const antes = [sessaoDoNumero(c.inst), sessaoDoNumero(c.ind)];
  chamadasSupervisor.length = 0;
  await c.adm.ir(`/canais/${c.inst}/atuacao`);
  await c.adm.ir(`/canais/${c.inst}/atuacao`, { metodo: 'PUT', corpo: { tipo: 'institucional', setor_ids: [c.sup] } });
  await c.adm.ir(`/canais/${c.ind}/atuacao`, { metodo: 'PUT', corpo: { tipo: 'individual', titular_id: c.davi.id } });
  await c.adm.ir(`/canais/${c.ind}/atuacao/autorizacoes/${c.bia.id}`, { metodo: 'PUT', corpo: { pode_ver: true, pode_enviar: false } });
  await c.adm.ir(`/canais/${c.ind}/atuacao/autorizacoes/${c.bia.id}`, { metodo: 'DELETE' });
  await c.adm.ir(`/canais/${c.ind}/atuacao`, { metodo: 'PUT', corpo: { tipo: 'institucional' } });
  assert.deepEqual(chamadasSupervisor, [], 'supervisor de canais não foi chamado');
  assert.deepEqual([sessaoDoNumero(c.inst), sessaoDoNumero(c.ind)], antes);
});

test('PUT /canais/:id não contorna as regras do número individual (IA Command, outra empresa, empresa que atende)', async () => {
  const c = cenario();
  assert.equal((await c.adm.ir(`/canais/${c.ind}/atuacao`, { metodo: 'PUT', corpo: { tipo: 'individual', titular_id: c.davi.id } })).status, 200);
  const estado = () => db.prepare('SELECT uso, atendimento_empresa_id, tipo_numero FROM canais WHERE id = ?').get(c.ind);
  const vinculos = () => db.prepare('SELECT empresa_id FROM canal_empresas WHERE canal_id = ? ORDER BY empresa_id').all(c.ind).map(v => v.empresa_id);
  const antes = [estado(), vinculos()];
  let r = await c.plat.ir(`/canais/${c.ind}`, { metodo: 'PUT', corpo: { uso: 'compartilhado' } });
  assert.equal(r.status, 409, 'individual não vira compartilhado com o IA Command');
  r = await c.plat.ir(`/canais/${c.ind}`, { metodo: 'PUT', corpo: { empresas_vinculadas: [{ id: c.ea }, { id: c.eb }] } });
  assert.equal(r.status, 409, 'individual não passa a ser usado por outra empresa');
  r = await c.plat.ir(`/canais/${c.ind}`, { metodo: 'PUT', corpo: { empresas_vinculadas: [{ id: c.ea }, { id: c.eb }], atendimento_empresa_id: c.eb, setor_padrao_id: c.supB } });
  assert.equal(r.status, 409, 'nem troca a empresa que atende');
  r = await c.plat.ir(`/canais/${c.ind}`, { metodo: 'PUT', corpo: { uso: 'integracao' } });
  assert.equal(r.status, 409);
  assert.deepEqual([estado(), vinculos()], antes, 'nada gravado');
  // O resto do canal continua editável, e o institucional segue como hoje.
  assert.equal((await c.adm.ir(`/canais/${c.ind}`, { metodo: 'PUT', corpo: { nome: 'Celular do Davi' } })).status, 200);
  assert.equal((await c.plat.ir(`/canais/${c.inst}`, { metodo: 'PUT', corpo: { uso: 'compartilhado' } })).status, 200);
  assert.equal((await c.plat.ir(`/canais/${c.inst}`, { metodo: 'PUT', corpo: { empresas_vinculadas: [{ id: c.ea }, { id: c.eb }] } })).status, 200);
  // Voltando para institucional, as mudanças de uso voltam a valer.
  assert.equal((await c.adm.ir(`/canais/${c.ind}/atuacao`, { metodo: 'PUT', corpo: { tipo: 'institucional' } })).status, 200);
  assert.equal((await c.plat.ir(`/canais/${c.ind}`, { metodo: 'PUT', corpo: { uso: 'compartilhado' } })).status, 200);
});

test('aplicações integradas usam somente números institucionais', async () => {
  const c = cenario();
  const app = await c.adm.ir('/aplicacoes', { metodo: 'POST', corpo: {
    nome: 'ERP da Alfa', escopos: ['mensagens:enviar'], canais_autorizados: [c.inst],
  } });
  assert.equal(app.status, 201, 'institucional pode ser autorizado para mensageria');
  let r = await c.adm.ir(`/canais/${c.inst}/atuacao`, { metodo: 'PUT', corpo: { tipo: 'individual', titular_id: c.davi.id } });
  assert.equal(r.status, 409, 'canal ligado à aplicação não vira individual');
  assert.equal(db.prepare('SELECT tipo_numero FROM canais WHERE id = ?').get(c.inst).tipo_numero, 'institucional');

  assert.equal((await c.adm.ir(`/canais/${c.ind}/atuacao`, { metodo: 'PUT', corpo: { tipo: 'individual', titular_id: c.davi.id } })).status, 200);
  r = await c.adm.ir('/aplicacoes', { metodo: 'POST', corpo: {
    nome: 'Integração indevida', escopos: ['mensagens:enviar'], canais_autorizados: [c.ind],
  } });
  assert.equal(r.status, 400, 'aplicação não recebe número individual');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM aplicacoes WHERE nome = 'Integração indevida'").get().n, 0, 'a transação não deixa cadastro parcial');

  const estrangeiro = canal(c.eb, c.supB);
  r = await c.adm.ir('/aplicacoes', { metodo: 'POST', corpo: {
    nome: 'Canal estrangeiro', escopos: ['mensagens:enviar'], canais_autorizados: [estrangeiro],
  } });
  assert.equal(r.status, 400, 'requisição manual não autoriza canal de outra empresa');
  assert.equal(r.corpo.erro.campos.canais_autorizados, 'Escolha somente canais desta empresa.');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM aplicacoes WHERE nome = 'Canal estrangeiro'").get().n, 0, 'cadastro e vínculo voltam juntos');

  const appId = app.corpo.id;
  r = await c.adm.ir(`/aplicacoes/${appId}`, { metodo: 'PUT', corpo: { nome: 'Nome que não deve ficar', canais_autorizados: [estrangeiro] } });
  assert.equal(r.status, 400);
  assert.notEqual(db.prepare('SELECT nome FROM aplicacoes WHERE id = ?').get(appId).nome, 'Nome que não deve ficar', 'edição inteira volta');
  assert.deepEqual(db.prepare('SELECT canal_id FROM aplicacao_canais WHERE aplicacao_id = ?').all(appId).map(x => x.canal_id), [c.inst]);
});

test('institucional existente: Central e Histórico funcionam como antes depois da migration', async () => {
  const c = cenario();
  const ct = novoId('contato'); const t = agora();
  db.prepare('INSERT INTO contatos (id, empresa_id, telefone, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(ct, c.ea, String(seq++), 'Cliente', t, t);
  const cv = novoId('conversa');
  db.prepare(`INSERT INTO conversas (id, empresa_id, protocolo, canal_id, contato_id, setor_id, aberta_em, atualizada_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(cv, c.ea, `2026-${String(seq).slice(-6)}`, c.inst, ct, c.sup, t, t);
  require('../backend/mensagens/repositorio').criar(db, { empresaId: c.ea, canalId: c.inst, origem: 'atendimento', destino: String(seq++), conteudo: 'Mensagem institucional' });
  assert.equal((await c.adm.ir(`/conversas/${cv}`)).status, 200, 'supervisão vê o institucional');
  assert.equal((await c.bia.ir(`/conversas/${cv}`)).status, 200, 'atendente do setor vê');
  assert.equal((await c.bia.ir(`/conversas/${cv}/assumir`, { metodo: 'POST' })).status, 200);
  assert.equal((await c.adm.ir(`/conversas/${cv}/transferir`, { metodo: 'POST', corpo: { responsavel_id: c.davi.id } })).status, 200);
  const hist = await c.adm.ir(`/mensagens?canal_id=${c.inst}`);
  assert.equal(hist.status, 200);
  assert.equal(hist.corpo.itens[0].previa, 'Mensagem institucional');
});
