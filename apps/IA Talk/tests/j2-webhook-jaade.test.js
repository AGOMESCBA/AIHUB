'use strict';

// Jaade · frente Claude — J2A Consultoria.
// J2: setor atendido por automação, responsável automação na conversa, regra do consultor e
// webhooks mensagem.recebida / conversa.responsavel_alterado (migração 26, contratos §6 C4).
// Banco em memória, sem WhatsApp e sem rede: o fetch do despachante é falso. Dados fictícios.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { novoId, agora } = require('../backend/ids');
const { Atendimento } = require('../backend/atendimento/servico');
const { DespachanteWebhooks } = require('../backend/webhooks/despachante');
const { verificar } = require('../backend/lib/assinatura');
const tokensAplicacao = require('../backend/acesso/tokens-aplicacao');
const { criarApp } = require('../backend/servidor');

cifra.definirChaveParaTeste(crypto.randomBytes(32));

const CLIENTE = '5565988880001';
const CLIENTE2 = '5565988880002';
const CONSULTOR = '5565999990001';
const SEGREDO = 'whsec_teste_jaade';
const t0 = agora();

let db; let atendimento; let webhooks; let servidor; let base; let token; let tokenE2;
const ids = {};
let respostaFalsa = () => ({ status: 200 });
const chamadas = []; // { url, headers, corpo }

const fetchFalso = async (url, op) => {
  chamadas.push({ url, headers: op.headers, corpo: op.body });
  const r = respostaFalsa();
  if (r.erro) throw new Error('rede');
  return { status: r.status };
};

let seq = 0;
const msg = (de, texto, extra = {}) => ({ id_provedor: `false_${de}@c.us_${++seq}`, id_decisao: String(seq), de: { tipo: 'telefone', valor: de },
  tipo: 'texto', texto, nome: 'Cliente Teste', em: agora(), ...extra });
const eventos = (filtro = '') => db.prepare(`SELECT * FROM webhook_eventos ${filtro} ORDER BY criado_em, rowid`).all();
const corpoDe = (ev) => JSON.parse(ev.corpo);
const conversaDe = (tel) => db.prepare(`SELECT cv.* FROM conversas cv JOIN contatos c ON c.id = cv.contato_id WHERE c.telefone = ? ORDER BY cv.aberta_em DESC LIMIT 1`).get(tel);
const acessoRafael = () => ({ empresaId: ids.e1, usuarioId: ids.rafael, veTudo: true, rotinas: [] });

async function api(caminho, { metodo = 'GET', corpo, chave, tk = token } = {}) {
  const r = await fetch(`${base}/app/ia-talk/api/v1${caminho}`, { method: metodo, headers: { Authorization: `Bearer ${tk}`, 'Content-Type': 'application/json',
    ...(chave ? { 'Idempotency-Key': chave } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined });
  return { status: r.status, corpo: await r.json().catch(() => null), cab: r.headers };
}

test.before(async () => {
  db = abrirBanco({ arquivo: ':memory:' });
  const t = t0;
  ids.e1 = novoId('empresa'); ids.e2 = novoId('empresa');
  db.prepare("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'J2A', 'j2a', ?, ?)").run(ids.e1, t, t);
  db.prepare("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'Outra', 'outra', ?, ?)").run(ids.e2, t, t);
  ids.jaade = novoId('setor'); ids.suporte = novoId('setor');
  db.prepare("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'jaade', 'Jaade', ?, ?)").run(ids.jaade, ids.e1, t, t);
  db.prepare("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'suporte', 'Suporte', ?, ?)").run(ids.suporte, ids.e1, t, t);
  ids.canal = novoId('canal');
  db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em,
      envio_modo, recebimento_modo, numeros_teste, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES (?, ?, 'J2A', '5565900000000', 'wweb', 'conectado', ?, 1, 's1', ?, ?, 'teste', 'todos', ?, 'atendimento', ?, ?)`)
    .run(ids.canal, ids.e1, t, t, t, JSON.stringify([CLIENTE, CLIENTE2]), ids.e1, ids.jaade);
  ids.rafael = novoId('usuario');
  db.prepare("INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, 'Rafael', ?, ?, ?)").run(ids.rafael, CONSULTOR, t, t);
  db.prepare("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, 'atendente', ?, ?)").run(novoId('membro'), ids.e1, ids.rafael, t, t);
  db.prepare('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)').run(ids.suporte, ids.rafael);
  // Aplicação da Jaade (IA Service) e uma aplicação de outra empresa.
  ids.app = novoId('aplicacao'); ids.appE2 = novoId('aplicacao');
  db.prepare(`INSERT INTO aplicacoes (id, empresa_id, nome, situacao, escopos, webhook_url, webhook_ativo, webhook_segredo_cifrado, criado_em, atualizado_em)
    VALUES (?, ?, 'Jaade', 'ativa', '["mensagens:enviar","conversas:ler"]', 'https://jaade.teste/webhook', 0, ?, ?, ?)`).run(ids.app, ids.e1, cifra.cifrar(SEGREDO), t, t);
  db.prepare(`INSERT INTO aplicacoes (id, empresa_id, nome, situacao, escopos, criado_em, atualizado_em)
    VALUES (?, ?, 'Outra', 'ativa', '["mensagens:enviar","conversas:ler"]', ?, ?)`).run(ids.appE2, ids.e2, t, t);
  db.prepare('INSERT INTO aplicacao_canais (aplicacao_id, canal_id) VALUES (?, ?)').run(ids.app, ids.canal);
  token = tokensAplicacao.gerar(db, { aplicacaoId: ids.app, empresaId: ids.e1 }).token;
  tokenE2 = tokensAplicacao.gerar(db, { aplicacaoId: ids.appE2, empresaId: ids.e2 }).token;

  webhooks = new DespachanteWebhooks({ db, fetchFn: fetchFalso, log: { error() {} } });
  webhooks.acordar = () => {}; // o teste chama processar() quando quer
  atendimento = new Atendimento({ db, webhooksDespachante: webhooks, aoAviso: (c, texto) => (ids.avisos = [...(ids.avisos || []), texto]) });
  servidor = http.createServer(criarApp({ db, log: { error() {} }, atendimento }));
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}`;
});

test.after(() => { servidor?.close(); });

test('desligado por padrão: setor sem automação e webhook desligado mantêm o comportamento atual', async () => {
  // Setor da Jaade ainda sem aplicação: cliente e consultor viram conversa, nenhum evento.
  assert.ok(atendimento.receber(ids.canal, msg(CLIENTE, 'Bom dia')));
  assert.ok(atendimento.receber(ids.canal, msg(CONSULTOR, 'Teste do consultor')));
  assert.equal(eventos().length, 0);
  assert.equal(conversaDe(CLIENTE).automacao_aplicacao_id, null);
  // Com aplicação no setor mas webhook desligado: continua igual (aplicação não está pronta).
  db.prepare('UPDATE setores SET automacao_aplicacao_id = ? WHERE id = ?').run(ids.app, ids.jaade);
  // Piloto restrito (17/12): a automação só atende contatos da lista do setor; aqui, os clientes sintéticos do teste.
  db.prepare('UPDATE setores SET distribuicao = ? WHERE id = ?').run(JSON.stringify({ automacao_contatos: Array.from({ length: 49 }, (_, i) => `55659888800${String(i + 1).padStart(2, '0')}`) }), ids.jaade);
  assert.ok(atendimento.receber(ids.canal, msg(CLIENTE, 'Alguém aí?')));
  assert.equal(eventos().length, 0);
  // Limpa para os próximos testes.
  for (const tel of [CLIENTE, CONSULTOR]) {
    const cv = conversaDe(tel);
    atendimento.encerrar(acessoRafael(), cv.id, { motivo: 'teste' });
  }
  db.prepare('DELETE FROM webhook_eventos').run();
});

test('aplicação de outra empresa não pode atender o setor (trigger)', () => {
  assert.throws(() => db.prepare('UPDATE setores SET automacao_aplicacao_id = ? WHERE id = ?').run(ids.appE2, ids.suporte), /aplicacao_fora_da_empresa/);
});

test('ligado: conversa nova nasce com a automação; responsavel_alterado e mensagem.recebida, sem duplicar', () => {
  db.prepare('UPDATE aplicacoes SET webhook_ativo = 1 WHERE id = ?').run(ids.app);
  const m = msg(CLIENTE, 'Estou com erro no faturamento');
  assert.ok(atendimento.receber(ids.canal, m));
  assert.equal(atendimento.receber(ids.canal, m), null, 'repetida não grava');
  const cv = conversaDe(CLIENTE);
  assert.equal(cv.automacao_aplicacao_id, ids.app);
  assert.equal(cv.responsavel_versao, 1);
  const evs = eventos();
  assert.deepEqual(evs.map(e => e.tipo), ['conversa.responsavel_alterado', 'mensagem.recebida']);
  const recebida = corpoDe(evs[1]);
  assert.equal(recebida.id, evs[1].id);
  assert.equal(recebida.dados.mensagem.texto, 'Estou com erro no faturamento');
  assert.equal(recebida.dados.contato.telefone, CLIENTE);
  assert.equal(recebida.dados.conversa.responsavel_versao, 1);
  assert.equal(recebida.dados.mensagem.citada, null);
  assert.equal(corpoDe(evs[0]).dados.responsavel.tipo, 'automacao');
});

test('consultor no número com automação: não vira conversa de cliente nem evento', () => {
  const antes = eventos().length;
  const r = atendimento.receber(ids.canal, msg(CONSULTOR, 'Oi, sou o Rafael'));
  assert.deepEqual(r, { consultor: true });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversas WHERE situacao = 'aberta' AND contato_id IN (SELECT id FROM contatos WHERE telefone = ?)").get(CONSULTOR).n, 0);
  assert.equal(eventos().length, antes);
  assert.ok(ids.avisos.some(a => a.includes('Rafael') && !a.includes(CONSULTOR)), 'aviso sem telefone');
});

test('grupo e remetente sem telefone (@lid) não entram', () => {
  const antes = eventos().length;
  assert.equal(atendimento.receber(ids.canal, msg(CLIENTE, 'grupo', { de: { tipo: 'grupo', valor: '120363000000000000' } })), null);
  assert.equal(atendimento.receber(ids.canal, msg(CLIENTE, 'lid', { de: { tipo: 'lid', valor: '123456789012345' } })), null);
  assert.equal(eventos().length, antes);
});

test('entrega: assinatura válida, cabeçalhos do contrato e ordem dentro da conversa', async () => {
  chamadas.length = 0;
  respostaFalsa = () => ({ status: 500 });
  await webhooks.processar();
  // Só o primeiro da conversa é tentado; o segundo espera.
  assert.equal(chamadas.length, 1);
  const [primeiro, segundo] = eventos();
  assert.equal(eventos("WHERE id = '" + primeiro.id + "'")[0].situacao, 'falhando');
  assert.equal(eventos("WHERE id = '" + segundo.id + "'")[0].tentativas, 0);
  const c = chamadas[0];
  assert.equal(c.headers['X-Talk-Evento-Id'], primeiro.id);
  assert.deepEqual(verificar({ segredo: SEGREDO, timestamp: c.headers['X-Talk-Timestamp'], corpo: c.corpo, assinatura: c.headers['X-Talk-Assinatura'] }), { ok: true });
  assert.ok(Date.parse(eventos("WHERE id = '" + primeiro.id + "'")[0].proxima_em) > Date.now() + 50_000, 'nova tentativa em ~1 min');
  // Depois do prazo e com 200: entrega os dois, na ordem.
  chamadas.length = 0;
  respostaFalsa = () => ({ status: 200 });
  await webhooks.processar(Date.now() + 61_000);
  await webhooks.processar(Date.now() + 61_000);
  assert.deepEqual(chamadas.map(x => x.headers['X-Talk-Evento-Id']), [primeiro.id, segundo.id]);
  assert.ok(eventos().every(e => e.situacao === 'entregue'));
});

test('webhook desligado depois de enfileirar: não entrega nem gasta tentativa', async () => {
  atendimento.receber(ids.canal, msg(CLIENTE, 'segunda mensagem'));
  db.prepare('UPDATE aplicacoes SET webhook_ativo = 0 WHERE id = ?').run(ids.app);
  chamadas.length = 0;
  await webhooks.processar();
  assert.equal(chamadas.length, 0);
  const ev = eventos("WHERE situacao <> 'entregue'")[0];
  assert.equal(ev.tentativas, 0);
  assert.equal(ev.ultimo_erro, 'webhook_desligado');
  db.prepare('UPDATE aplicacoes SET webhook_ativo = 1 WHERE id = ?').run(ids.app);
  await webhooks.processar(Date.now() + 61_000);
  assert.ok(eventos().every(e => e.situacao === 'entregue'));
});

test('410 esgota; rede fora volta na agenda', async () => {
  atendimento.receber(ids.canal, msg(CLIENTE, 'terceira'));
  respostaFalsa = () => ({ status: 410 });
  await webhooks.processar();
  assert.equal(eventos("WHERE situacao = 'esgotado'").length, 1);
  atendimento.receber(ids.canal, msg(CLIENTE, 'quarta'));
  respostaFalsa = () => ({ erro: true });
  await webhooks.processar();
  const ev = eventos("WHERE situacao = 'falhando'")[0];
  assert.equal(ev.ultimo_erro, 'erro_rede');
  respostaFalsa = () => ({ status: 200 });
  await webhooks.processar(Date.now() + 61_000);
});

test('API v1: a Jaade responde com a versão atual; repetição idempotente; versão antiga é recusada', async () => {
  const cv = conversaDe(CLIENTE);
  const lida = await api(`/conversas/${cv.id}`);
  assert.equal(lida.status, 200);
  assert.equal(lida.corpo.com_esta_aplicacao, true);
  assert.equal(lida.corpo.na_fila, false, 'conversa com a automação não aparece como fila');
  const setorJaade = db.prepare('SELECT * FROM setores WHERE id = ?').get(ids.jaade);
  const contagem = require('../backend/atendimento/repositorio').paraSetor(db, setorJaade);
  assert.equal(contagem.na_fila, 0, 'contagem da fila do setor ignora a automação');
  assert.ok(contagem.conversas_abertas >= 1);
  const versao = lida.corpo.responsavel_versao;
  const r1 = await api(`/conversas/${cv.id}/mensagens`, { metodo: 'POST', chave: 'jaade-r1', corpo: { texto: 'Olá! Pode me contar mais?', responsavel_versao: versao } });
  assert.equal(r1.status, 202);
  const r2 = await api(`/conversas/${cv.id}/mensagens`, { metodo: 'POST', chave: 'jaade-r1', corpo: { texto: 'Olá! Pode me contar mais?', responsavel_versao: versao } });
  assert.equal(r2.status, 202);
  assert.equal(r2.corpo.id, r1.corpo.id);
  assert.equal(r2.cab.get('idempotent-replayed'), 'true');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversa_itens WHERE conversa_id = ? AND autor_tipo = 'ia'").get(cv.id).n, 1, 'uma resposta só');
  const velha = await api(`/conversas/${cv.id}/mensagens`, { metodo: 'POST', chave: 'jaade-r2', corpo: { texto: 'atrasada', responsavel_versao: versao - 1 } });
  assert.equal(velha.status, 409);
  assert.equal(velha.corpo.erro.codigo, 'conflito');
  assert.equal(velha.corpo.erro.detalhe.motivo, 'responsavel_alterado');
  assert.equal(velha.corpo.erro.detalhe.responsavel_versao, versao);
});

test('consultor assume: automação para, Jaade avisada; resposta automática pendente é recusada', async () => {
  const cv = conversaDe(CLIENTE);
  const versao = db.prepare('SELECT responsavel_versao FROM conversas WHERE id = ?').get(cv.id).responsavel_versao;
  atendimento.transferir(acessoRafael(), cv.id, { setor_id: ids.suporte });
  // Foi para um setor sem automação, sem pessoa: fila humana.
  let atual = db.prepare('SELECT * FROM conversas WHERE id = ?').get(cv.id);
  assert.equal(atual.automacao_aplicacao_id, null);
  atendimento.assumir(acessoRafael(), cv.id);
  atual = db.prepare('SELECT * FROM conversas WHERE id = ?').get(cv.id);
  assert.equal(atual.responsavel_id, ids.rafael);
  const aviso = eventos("WHERE tipo = 'conversa.responsavel_alterado'").map(corpoDe).find(e => e.dados.motivo === 'transferida');
  assert.equal(aviso.dados.com_esta_aplicacao, false);
  const atrasada = await api(`/conversas/${cv.id}/mensagens`, { metodo: 'POST', chave: 'jaade-r3', corpo: { texto: 'resposta atrasada', responsavel_versao: versao } });
  assert.equal(atrasada.status, 409, 'nada sai depois que o humano assumiu');
  assert.equal(atrasada.corpo.erro.detalhe.motivo, 'responsavel_alterado');
  // Mensagem do cliente com humano: grava, mas não vai à Jaade.
  const antes = eventos("WHERE tipo = 'mensagem.recebida'").length;
  atendimento.receber(ids.canal, msg(CLIENTE, 'obrigado'));
  assert.equal(eventos("WHERE tipo = 'mensagem.recebida'").length, antes);
});

test('devolver não religa a Jaade; transferir ao setor dela religa com versão nova', () => {
  const cv = conversaDe(CLIENTE);
  atendimento.devolver(acessoRafael(), cv.id);
  assert.equal(db.prepare('SELECT automacao_aplicacao_id FROM conversas WHERE id = ?').get(cv.id).automacao_aplicacao_id, null);
  const v1 = db.prepare('SELECT responsavel_versao FROM conversas WHERE id = ?').get(cv.id).responsavel_versao;
  atendimento.transferir(acessoRafael(), cv.id, { setor_id: ids.jaade });
  const atual = db.prepare('SELECT automacao_aplicacao_id, responsavel_versao FROM conversas WHERE id = ?').get(cv.id);
  assert.equal(atual.automacao_aplicacao_id, ids.app);
  assert.ok(atual.responsavel_versao > v1);
});

test('isolamento: aplicação de outra empresa não lê nem responde a conversa (404)', async () => {
  const cv = conversaDe(CLIENTE);
  assert.equal((await api(`/conversas/${cv.id}`, { tk: tokenE2 })).status, 404);
  const r = await api(`/conversas/${cv.id}/mensagens`, { metodo: 'POST', chave: 'outra-empresa-1', tk: tokenE2, corpo: { texto: 'x', responsavel_versao: 0 } });
  assert.equal(r.status, 404);
});

test('D1 (23/12/2026): mídia no mensagem.recebida informa voz, disponivel, tamanho e motivo (aditivo)', () => {
  db.prepare('UPDATE aplicacoes SET webhook_ativo = 1 WHERE id = ?').run(ids.app);
  const tel = '5565988880040'; // na lista do piloto restrito do setor
  const antes = eventos("WHERE tipo = 'mensagem.recebida'").length;
  assert.ok(atendimento.receber(ids.canal, msg(tel, '', { tipo: 'documento',
    arquivo_falha: { motivo: 'grande', nome: 'video.mp4', mime: 'video/mp4', tamanho: 20 * 1024 * 1024 } })));
  assert.ok(atendimento.receber(ids.canal, msg(tel, '', { tipo: 'audio',
    arquivo_falha: { motivo: 'falhou', nome: 'audio', mime: 'audio/ogg', tamanho: 800, voz: true } })));
  const recebidas = eventos("WHERE tipo = 'mensagem.recebida'").slice(antes).map(corpoDe);
  assert.equal(recebidas.length, 2);
  const [grande, voz] = recebidas.map(r => r.dados.mensagem.midia);
  // id/nome/mime continuam (retrocompatível); o arquivo não guardado vem marcado como indisponível.
  assert.ok(grande.id && grande.nome === 'video.mp4' && grande.mime === 'video/mp4');
  assert.equal(grande.disponivel, false);
  assert.equal(grande.motivo, 'grande');
  assert.equal(grande.tamanho, 20 * 1024 * 1024);
  assert.equal(grande.voz, false);
  assert.equal(voz.voz, true);
  assert.equal(voz.disponivel, false);
  assert.equal(recebidas[1].dados.mensagem.tipo, 'audio');
});

test('D1: falha ao montar os campos novos da mídia não derruba o webhook (formato anterior)', (t) => {
  t.mock.method(require('../backend/midias/armazem'), 'paraMidia', () => { throw new Error('falha simulada'); });
  const r = atendimento._midiaParaAutomacao({ id: 'md_x', nome: 'nota.pdf', mime: 'application/pdf', tamanho: 10 });
  assert.deepEqual(r, { id: 'md_x', nome: 'nota.pdf', mime: 'application/pdf' });
});
