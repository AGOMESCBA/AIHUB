'use strict';

// Jaade · frente Claude — J2A Consultoria.
// J3: regressões pedidas na auditoria da etapa 2 (contrato v1.1) e F01.3.
//  1. Resposta da automação conferida no despacho final ao WhatsApp (humano assumiu depois da fila → descartada).
//  2. Autorização da aplicação no canal conferida em cada entrega de webhook, inclusive reentrega.
//  3. Telefone completo só no corpo a entregar; mascarado depois e nunca em log.
//  4. F01.3: eco/mensagem própria, resposta pelo celular e mensagem de outra aplicação não chegam à Jaade;
//     ponta a ponta pelo supervisor com o provedor simulado (processo filho, sem WhatsApp).
// Banco em memória, sem rede (fetch falso), dados fictícios.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { novoId, agora } = require('../backend/ids');
const { Atendimento } = require('../backend/atendimento/servico');
const { DespachanteWebhooks } = require('../backend/webhooks/despachante');
const { Despachante } = require('../backend/mensagens/despachante');
const { SupervisorCanais } = require('../backend/canais/supervisor');
const { aceitarEnvio } = require('../backend/mensagens/servico');
const { ProvedorWweb } = require('../backend/provedores/wweb');

cifra.definirChaveParaTeste(crypto.randomBytes(32));

const CLIENTE = '5565988880001';
const CLIENTE_E2E = '5565988880009';
const t0 = agora();
const esperar = async (cond, ms = 8000) => {
  const fim = Date.now() + ms;
  while (Date.now() < fim) { if (await cond()) return; await new Promise(r => setTimeout(r, 30)); }
  throw new Error('condição não atingida a tempo');
};

let db; let atendimento; let webhooks; let despachante; let ids;
const chamadasWebhook = [];
const envios = []; // o que chegou ao "canal" (supervisor falso)
let resultadoEnvio = () => ({ ok: true, id_provedor: `sim_${crypto.randomBytes(4).toString('hex')}` });
const logs = []; // tudo que poderia ir para log/Terminal

let seq = 0;
const msg = (de, texto) => ({ id_provedor: `false_${de}@c.us_${++seq}`, id_decisao: String(seq), de: { tipo: 'telefone', valor: de }, tipo: 'texto', texto, nome: 'Cliente', em: agora() });
const eventos = (onde = '') => db.prepare(`SELECT * FROM webhook_eventos ${onde} ORDER BY criado_em, rowid`).all();
const conversaDe = (tel) => db.prepare(`SELECT cv.* FROM conversas cv JOIN contatos c ON c.id = cv.contato_id WHERE c.telefone = ? AND cv.situacao = 'aberta'`).get(tel);
const acesso = () => ({ empresaId: ids.e1, usuarioId: ids.rafael, veTudo: true, rotinas: [] });
const canalLinha = () => db.prepare('SELECT * FROM canais WHERE id = ?').get(ids.canal);
const app = () => ({ aplicacaoId: ids.app, empresaId: ids.e1, nome: 'Jaade' });

function montarBanco() {
  const banco = abrirBanco({ arquivo: ':memory:' });
  const t = t0;
  const r = { e1: novoId('empresa'), jaade: novoId('setor'), suporte: novoId('setor'), canal: novoId('canal'), rafael: novoId('usuario'), app: novoId('aplicacao'), outraApp: novoId('aplicacao') };
  banco.prepare("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'J2A', 'j2a', ?, ?)").run(r.e1, t, t);
  banco.prepare("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'jaade', 'Jaade', ?, ?)").run(r.jaade, r.e1, t, t);
  banco.prepare("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'suporte', 'Suporte', ?, ?)").run(r.suporte, r.e1, t, t);
  banco.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em,
      envio_modo, recebimento_modo, numeros_teste, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES (?, ?, 'J2A', '5565900000000', 'wweb', 'conectado', ?, 1, ?, ?, ?, 'teste', 'todos', ?, 'atendimento', ?, ?)`)
    .run(r.canal, r.e1, t, `s_${r.canal}`, t, t, JSON.stringify([CLIENTE, CLIENTE_E2E]), r.e1, r.jaade);
  banco.prepare("INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, 'Rafael', '5565999990001', ?, ?)").run(r.rafael, t, t);
  banco.prepare("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, 'atendente', ?, ?)").run(novoId('membro'), r.e1, r.rafael, t, t);
  banco.prepare('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)').run(r.suporte, r.rafael);
  banco.prepare(`INSERT INTO aplicacoes (id, empresa_id, nome, situacao, escopos, webhook_url, webhook_ativo, webhook_segredo_cifrado, criado_em, atualizado_em)
    VALUES (?, ?, 'Jaade', 'ativa', '["mensagens:enviar","conversas:ler"]', 'https://jaade.teste/webhook', 1, ?, ?, ?)`).run(r.app, r.e1, cifra.cifrar('whsec_teste'), t, t);
  banco.prepare(`INSERT INTO aplicacoes (id, empresa_id, nome, situacao, escopos, criado_em, atualizado_em)
    VALUES (?, ?, 'Avisos PA', 'ativa', '["mensagens:enviar"]', ?, ?)`).run(r.outraApp, r.e1, t, t);
  banco.prepare('INSERT INTO aplicacao_canais (aplicacao_id, canal_id) VALUES (?, ?)').run(r.app, r.canal);
  banco.prepare('INSERT INTO aplicacao_canais (aplicacao_id, canal_id) VALUES (?, ?)').run(r.outraApp, r.canal);
  banco.prepare('UPDATE setores SET automacao_aplicacao_id = ? WHERE id = ?').run(r.app, r.jaade);
  // Piloto restrito (17/12): a automação só atende contatos da lista do setor; aqui, os clientes sintéticos do teste.
  banco.prepare('UPDATE setores SET distribuicao = ? WHERE id = ?').run(JSON.stringify({ automacao_contatos: Array.from({ length: 49 }, (_, i) => `55659888800${String(i + 1).padStart(2, '0')}`) }), r.jaade);
  return { banco, r };
}

test.before(() => {
  const m = montarBanco();
  db = m.banco; ids = m.r;
  const supervisorFalso = { filhos: new Map([[ids.canal, {}]]), enviar: async (_c, env) => { envios.push(env); return resultadoEnvio(); },
    log: (_c, _tipo, texto) => logs.push(texto) };
  despachante = new Despachante({ db, supervisor: supervisorFalso, intervaloMinimoMs: 0, variacaoMs: 0, esperas: [10] });
  webhooks = new DespachanteWebhooks({ db, log: { error: (t) => logs.push(t) },
    fetchFn: async (_u, op) => { chamadasWebhook.push(op); return { status: 200 }; } });
  webhooks.acordar = () => {};
  atendimento = new Atendimento({ db, despachante: { acordar() {} }, webhooksDespachante: webhooks, aoAviso: (_c, texto) => logs.push(texto) });
});

// Uma passada do despachante da fila (C3) no canal.
const despachar = () => despachante._cuidarDoCanal(canalLinha());

test('pendência 1: humano assume depois do aceite → resposta da Jaade descartada no despacho, nada sai', async () => {
  atendimento.receber(ids.canal, msg(CLIENTE, 'Erro no faturamento'));
  const cv = conversaDe(CLIENTE);
  const { item } = atendimento.responderPelaAutomacao(app(), cv.id, { texto: 'Vou verificar.', versao: cv.responsavel_versao });
  atendimento.assumir(acesso(), cv.id); // entre a fila e o despacho
  envios.length = 0;
  await despachar();
  assert.equal(envios.length, 0, 'nada foi ao WhatsApp');
  const m = db.prepare('SELECT estado FROM mensagens WHERE id = ?').get(item.mensagem_id);
  assert.equal(m.estado, 'cancelada');
  const hist = db.prepare('SELECT detalhe FROM mensagem_estados WHERE mensagem_id = ? AND estado = ?').get(item.mensagem_id, 'cancelada');
  assert.match(hist.detalhe, /mudou de responsável/);
  atendimento.encerrar(acesso(), cv.id, { motivo: 'teste' });
});

test('pendência 1: troca durante nova tentativa (erro temporário) também descarta', async () => {
  atendimento.receber(ids.canal, msg(CLIENTE, 'Outra dúvida'));
  const cv = conversaDe(CLIENTE);
  const { item } = atendimento.responderPelaAutomacao(app(), cv.id, { texto: 'Um instante.', versao: cv.responsavel_versao });
  resultadoEnvio = () => ({ ok: false, tipo: 'temporario', mensagem: 'Canal ocupado.' });
  envios.length = 0;
  await despachar();
  assert.equal(envios.length, 1, 'primeira tentativa foi ao canal');
  assert.equal(db.prepare('SELECT estado FROM mensagens WHERE id = ?').get(item.mensagem_id).estado, 'aguardando');
  atendimento.transferir(acesso(), cv.id, { setor_id: ids.suporte }); // versão nova, sem automação
  resultadoEnvio = () => ({ ok: true, id_provedor: 'sim_ok' });
  await new Promise(r => setTimeout(r, 20));
  await despachar();
  assert.equal(envios.length, 1, 'a nova tentativa não saiu');
  assert.equal(db.prepare('SELECT estado FROM mensagens WHERE id = ?').get(item.mensagem_id).estado, 'cancelada');
  atendimento.encerrar(acesso(), cv.id, { motivo: 'teste' });
});

test('pendência 1 (controle): sem troca, a resposta da Jaade sai normalmente', async () => {
  atendimento.receber(ids.canal, msg(CLIENTE, 'Bom dia'));
  const cv = conversaDe(CLIENTE);
  const { item } = atendimento.responderPelaAutomacao(app(), cv.id, { texto: 'Bom dia!', versao: cv.responsavel_versao });
  envios.length = 0;
  await despachar();
  assert.equal(envios.length, 1);
  assert.equal(envios[0].texto, 'Bom dia!');
  assert.equal(db.prepare('SELECT estado FROM mensagens WHERE id = ?').get(item.mensagem_id).estado, 'encaminhada');
});

test('pendência 2: canal desautorizado depois de enfileirar → webhook não sai e não gasta tentativa', async () => {
  db.prepare('DELETE FROM webhook_eventos').run();
  atendimento.receber(ids.canal, msg(CLIENTE, 'mais uma'));
  assert.ok(eventos().length >= 1);
  db.prepare('DELETE FROM aplicacao_canais WHERE aplicacao_id = ?').run(ids.app);
  chamadasWebhook.length = 0;
  await webhooks.processar();
  assert.equal(chamadasWebhook.length, 0);
  const ev = eventos()[0];
  assert.equal(ev.ultimo_erro, 'nao_autorizado');
  assert.equal(ev.tentativas, 0);
  db.prepare('INSERT INTO aplicacao_canais (aplicacao_id, canal_id) VALUES (?, ?)').run(ids.app, ids.canal);
  await webhooks.processar(Date.now() + 61_000);
  assert.ok(eventos().every(e => e.situacao === 'entregue'), 'autorizado de novo: entrega');
});

test('pendência 2: revogação entre a falha e a reentrega bloqueia a reentrega', async () => {
  db.prepare('DELETE FROM webhook_eventos').run();
  atendimento.receber(ids.canal, msg(CLIENTE, 'reentrega'));
  webhooks.fetchFn = async (_u, op) => { chamadasWebhook.push(op); return { status: 503 }; };
  chamadasWebhook.length = 0;
  await webhooks.processar();
  assert.equal(chamadasWebhook.length, 1, 'primeira tentativa saiu');
  assert.equal(eventos()[0].situacao, 'falhando');
  db.prepare('DELETE FROM aplicacao_canais WHERE aplicacao_id = ?').run(ids.app);
  webhooks.fetchFn = async (_u, op) => { chamadasWebhook.push(op); return { status: 200 }; };
  await webhooks.processar(Date.now() + 61_000);
  assert.equal(chamadasWebhook.length, 1, 'reentrega não saiu sem autorização');
  assert.equal(eventos()[0].ultimo_erro, 'nao_autorizado');
  db.prepare('INSERT INTO aplicacao_canais (aplicacao_id, canal_id) VALUES (?, ?)').run(ids.app, ids.canal);
  await webhooks.processar(Date.now() + 2 * 61_000);
  assert.ok(eventos().every(e => e.situacao === 'entregue'));
});

test('pendência 4: telefone completo só no corpo entregue; depois mascarado; nunca em log', async () => {
  const entregues = eventos("WHERE tipo = 'mensagem.recebida'");
  assert.ok(entregues.length >= 1);
  const enviado = JSON.parse(chamadasWebhook.at(-1).body);
  assert.equal(enviado.dados.contato.telefone, CLIENTE, 'a entrega leva o telefone (identificação)');
  for (const ev of entregues) {
    assert.equal(ev.situacao, 'entregue');
    assert.ok(!ev.corpo.includes(CLIENTE), 'guardado sem o número completo');
    assert.match(JSON.parse(ev.corpo).dados.contato.telefone, /••••/);
  }
  for (const ev of eventos("WHERE tipo = 'conversa.responsavel_alterado'")) assert.ok(!ev.corpo.includes(CLIENTE));
  assert.ok(logs.length > 0);
  assert.ok(logs.every(l => !String(l).includes(CLIENTE) && !String(l).includes(CLIENTE.slice(2))), 'logs sem número completo');
});

test('F01.3: eco no provedor (mensagem própria, status, tipo de sistema) não vira entrada', async () => {
  const p = new ProvedorWweb({ canal: { id: 'c', sessao_id: 's' }, dirSessoes: os.tmpdir(), log: () => {} });
  const emitidas = [];
  p.on('mensagem', (x) => emitidas.push(x));
  const base = { id: { _serialized: 'true_5565988880001@c.us_ABC', id: 'ABC' }, from: '5565988880001@c.us', body: 'oi', type: 'chat', timestamp: Math.floor(Date.now() / 1000) };
  await p._receber({ ...base, fromMe: true });
  await p._receber({ ...base, isStatus: true, id: { _serialized: 's1', id: 's1' } });
  await p._receber({ ...base, type: 'e2e_notification', id: { _serialized: 's2', id: 's2' } });
  assert.equal(emitidas.length, 0);
});

test('F01.3: resposta pelo celular, eco do envio do Talk e aviso de outra aplicação não chegam à Jaade', async () => {
  db.prepare('DELETE FROM webhook_eventos').run();
  const cv = conversaDe(CLIENTE);
  assert.equal(cv.automacao_aplicacao_id, ids.app);
  // Resposta feita pelo celular (saída própria) na conversa da Jaade.
  await atendimento.registrarSaidaExterna(ids.canal, { id_provedor: 'true_cel_1', id_decisao: 'cel1', para: CLIENTE, tipo: 'texto', texto: 'respondido no celular', em: agora(), via: 'evento' });
  // Eco da resposta que o próprio Talk enviou (mesmo id do provedor).
  const enviada = db.prepare("SELECT id_provedor FROM mensagens WHERE id_provedor IS NOT NULL ORDER BY criada_em DESC LIMIT 1").get();
  await atendimento.registrarSaidaExterna(ids.canal, { id_provedor: enviada.id_provedor, para: CLIENTE, tipo: 'texto', texto: 'Bom dia!', em: agora(), via: 'evento' });
  // Aviso de outra aplicação (ex.: PA) para o mesmo cliente, pela API.
  aceitarEnvio(db, { empresaId: ids.e1, canalId: ids.canal, para: CLIENTE, texto: 'Aviso do PA', origem: 'api', aplicacaoId: ids.outraApp });
  assert.equal(eventos("WHERE tipo = 'mensagem.recebida'").length, 0, 'nenhuma dessas é mensagem do cliente');
  // A próxima mensagem do cliente continua indo à Jaade, uma vez.
  const m = msg(CLIENTE, 'Recebi o aviso');
  atendimento.receber(ids.canal, m);
  atendimento.receber(ids.canal, m);
  assert.equal(eventos("WHERE tipo = 'mensagem.recebida'").length, 1);
});

test('F01.3 ponta a ponta: provedor simulado → supervisor → atendimento → mensagem.recebida (uma vez)', async (t) => {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-j3-'));
  const supervisor = new SupervisorCanais({ db, emitir: () => {}, dirSessoes: path.join(pasta, 'sessoes'),
    envFilho: { IA_TALK_PROVEDOR_FORCADO: 'simulado' }, log: { error() {} }, esperas: [100, 100] });
  supervisor.aoReceber = (canalId, m) => atendimento.receber(canalId, m);
  t.after(async () => { await supervisor.pararTodos().catch(() => {}); });
  db.prepare("UPDATE canais SET estado = 'parado' WHERE id = ?").run(ids.canal);
  assert.ok(supervisor.iniciar(ids.canal));
  await esperar(() => db.prepare('SELECT estado FROM canais WHERE id = ?').get(ids.canal).estado === 'qr_pendente');
  supervisor._comandoTeste(ids.canal, 'simular-leitura');
  await esperar(() => db.prepare('SELECT estado FROM canais WHERE id = ?').get(ids.canal).estado === 'conectado');
  const antes = eventos("WHERE tipo = 'mensagem.recebida'").length;
  supervisor._comandoTeste(ids.canal, 'simular-mensagem', { de: CLIENTE_E2E, texto: 'Estou com erro ao faturar' });
  await esperar(() => eventos("WHERE tipo = 'mensagem.recebida'").length === antes + 1);
  const ev = JSON.parse(eventos("WHERE tipo = 'mensagem.recebida'").at(-1).corpo);
  assert.equal(ev.dados.mensagem.texto, 'Estou com erro ao faturar');
  assert.equal(conversaDe(CLIENTE_E2E).automacao_aplicacao_id, ids.app);
  await new Promise(r => setTimeout(r, 200));
  assert.equal(eventos("WHERE tipo = 'mensagem.recebida'").length, antes + 1, 'uma entrada, um evento');
});
