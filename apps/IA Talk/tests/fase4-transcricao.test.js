'use strict';

// Fase 4 (áudio, decisão D-2) — J2A Consultoria. O IA Talk transcreve sozinho (transcricao_config,
// migração 28) com o motor compartilhado packages/transcricao. Banco em memória, pasta temporária para
// as mídias, motor de transcrição e fetch do despachante FALSOS: nenhuma rede.
//
// Cobre: motor (ordem, reserva, sem chave); configuração cifrada (tela nunca vê a chave); webhook do
// áudio em espera e liberado com a transcrição; ordem (texto depois do áudio não passa na frente);
// desligada/falhou/espera vencida; Central (midia.transcricao); consultor: A4 (áudio/vídeo com sessão),
// voz sem sessão que é pedido de abertura (liberada) e que não é (descartada + aviso de sempre).

const fs = require('fs');
const os = require('os');
const path = require('path');
const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-f4-'));
process.env.IA_TALK_DATA_DIR = pasta;

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { novoId, agora } = require('../backend/ids');
const { Atendimento } = require('../backend/atendimento/servico');
const { DespachanteWebhooks } = require('../backend/webhooks/despachante');
const transcricao = require('../backend/transcricao');
const repo = require('../backend/atendimento/repositorio');
const motor = require('../../../packages/transcricao');

cifra.definirChaveParaTeste(crypto.randomBytes(32));

const CONSULTOR = '5565999990001';
const SEGREDO = 'whsec_teste_jaade';
let db; let atendimento; let webhooks;
const ids = {};
const entregues = []; // corpos entregues pelo despachante, na ordem
let respostaMotor = async () => 'quero abrir um chamado';
const chamadasMotor = [];

let seq = 0;
const msg = (de, texto, extra = {}) => ({ id_provedor: `false_${de}@c.us_${++seq}`, id_decisao: String(seq), de: { tipo: 'telefone', valor: de },
  tipo: 'texto', texto, nome: 'Cliente Teste', em: agora(), ...extra });
const OGG = Buffer.concat([Buffer.from('OggS'), crypto.randomBytes(200)]);
const audio = (de, extra = {}) => msg(de, '', { tipo: 'audio', arquivo: { nome: 'audio', base64: OGG.toString('base64'), voz: true }, ...extra });
const eventos = (filtro = '') => db.prepare(`SELECT * FROM webhook_eventos ${filtro} ORDER BY criado_em, rowid`).all();
const corpoDe = (ev) => JSON.parse(ev.corpo);
const conversaDe = (tel) => db.prepare(`SELECT cv.* FROM conversas cv JOIN contatos c ON c.id = cv.contato_id WHERE c.telefone = ? ORDER BY cv.aberta_em DESC LIMIT 1`).get(tel);
const esperar = async (cond, ms = 2000) => {
  const ate = Date.now() + ms;
  while (Date.now() < ate) { if (cond()) return true; await new Promise(r => setTimeout(r, 10)); }
  return false;
};
const ligar = (ativa = true) => transcricao.salvar(db, ids.e1, { ativa, ordem: ['groq', 'openai'], chaves: { groq: 'gsk_teste_123' } }, null);

test.before(() => {
  db = abrirBanco({ arquivo: ':memory:' });
  const t = agora();
  ids.e1 = novoId('empresa');
  db.prepare("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'J2A', 'j2a', ?, ?)").run(ids.e1, t, t);
  ids.jaade = novoId('setor');
  db.prepare("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'jaade', 'Jaade', ?, ?)").run(ids.jaade, ids.e1, t, t);
  ids.canal = novoId('canal');
  db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em,
      envio_modo, recebimento_modo, numeros_teste, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES (?, ?, 'J2A', '5565900000000', 'wweb', 'conectado', ?, 1, 's1', ?, ?, 'teste', 'todos', '[]', 'atendimento', ?, ?)`)
    .run(ids.canal, ids.e1, t, t, t, ids.e1, ids.jaade);
  ids.rafael = novoId('usuario');
  db.prepare("INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, 'Rafael', ?, ?, ?)").run(ids.rafael, CONSULTOR, t, t);
  db.prepare("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, 'atendente', ?, ?)").run(novoId('membro'), ids.e1, ids.rafael, t, t);
  ids.app = novoId('aplicacao');
  db.prepare(`INSERT INTO aplicacoes (id, empresa_id, nome, situacao, escopos, webhook_url, webhook_ativo, webhook_segredo_cifrado, criado_em, atualizado_em)
    VALUES (?, ?, 'Jaade', 'ativa', '["mensagens:enviar","conversas:ler"]', 'https://jaade.teste/webhook', 1, ?, ?, ?)`).run(ids.app, ids.e1, cifra.cifrar(SEGREDO), t, t);
  db.prepare('INSERT INTO aplicacao_canais (aplicacao_id, canal_id) VALUES (?, ?)').run(ids.app, ids.canal);
  db.prepare('UPDATE setores SET automacao_aplicacao_id = ?, distribuicao = ? WHERE id = ?')
    .run(ids.app, JSON.stringify({ automacao_contatos: Array.from({ length: 40 }, (_, i) => `55659888800${String(i + 1).padStart(2, '0')}`) }), ids.jaade);

  webhooks = new DespachanteWebhooks({ db, fetchFn: async (_url, op) => { entregues.push(JSON.parse(op.body)); return { status: 200 }; }, log: { error() {} } });
  webhooks.acordar = () => {};
  atendimento = new Atendimento({ db, webhooksDespachante: webhooks, aoAviso: (_c, texto) => (ids.avisos = [...(ids.avisos || []), texto]) });
  atendimento._motorTranscricao = { transcrever: async (arquivo, op) => { chamadasMotor.push({ arquivo, op, existia: fs.existsSync(arquivo) }); return respostaMotor(arquivo, op); } };
});

test.after(() => { fs.rmSync(pasta, { recursive: true, force: true }); });

// ── Motor compartilhado ─────────────────────────────────────────────────────
test('motor: ordem configurada, cai para o próximo em erro, pula sem chave e lança sem nenhuma chave', async () => {
  const usados = [];
  const t = { groq: async () => { usados.push('groq'); throw new Error('cota'); }, openai: async () => { usados.push('openai'); return 'texto openai'; },
    gemini: async () => { usados.push('gemini'); return 'texto gemini'; } };
  assert.equal(await motor.transcrever('x.ogg', { keys: { groq: 'a', openai: 'b', gemini: 'c' }, transcritores: t }), 'texto openai');
  assert.deepEqual(usados, ['groq', 'openai']);
  usados.length = 0;
  assert.equal(await motor.transcrever('x.ogg', { keys: { openai: 'b', gemini: 'c' }, ordem: 'gemini,openai', transcritores: t }), 'texto gemini');
  assert.deepEqual(usados, ['gemini']);
  await assert.rejects(motor.transcrever('x.ogg', { keys: {}, transcritores: t }), /Nenhuma chave/);
  await assert.rejects(motor.transcrever('x.ogg', { keys: { groq: 'a' }, transcritores: t }), /Falha na transcricao em todos/);
  assert.deepEqual(motor.normalizarOrdem('openai, xpto,openai,groq'), ['openai', 'groq']);
  assert.deepEqual(motor.normalizarOrdem(''), ['groq', 'openai', 'gemini']);
});

// ── Configuração ────────────────────────────────────────────────────────────
test('configuração: nasce desligada; chave cifrada nunca volta; máscara mantém; null remove; ligar exige chave', () => {
  assert.deepEqual(transcricao.paraTela(db, ids.e1).ativa, false);
  assert.equal(transcricao.ativa(db, ids.e1), false);
  assert.match(transcricao.salvar(db, ids.e1, { ativa: true, chaves: {} }).erro, /cadastre a chave/);
  assert.deepEqual(transcricao.salvar(db, ids.e1, { ativa: true, ordem: ['openai'], chaves: { openai: 'sk-segredo-1' } }), {});
  const linha = db.prepare('SELECT * FROM transcricao_config WHERE empresa_id = ?').get(ids.e1);
  assert.ok(linha.openai_chave_cifrada && !linha.openai_chave_cifrada.includes('sk-segredo-1'), 'cifrada no banco');
  const tela = transcricao.paraTela(db, ids.e1);
  assert.equal(JSON.stringify(tela).includes('sk-segredo'), false, 'a tela nunca recebe a chave');
  assert.deepEqual(tela.chaves, { groq: false, openai: true, gemini: false });
  transcricao.salvar(db, ids.e1, { chaves: { openai: '••••••••' } });
  assert.equal(cifra.decifrar(db.prepare('SELECT openai_chave_cifrada c FROM transcricao_config').get().c), 'sk-segredo-1', 'máscara mantém');
  assert.match(transcricao.salvar(db, ids.e1, { chaves: { openai: null } }).erro, /cadastre a chave/, 'não remove a única chave com a transcrição ligada');
  assert.deepEqual(transcricao.salvar(db, ids.e1, { ativa: false, chaves: { openai: null } }), {});
  assert.equal(transcricao.paraTela(db, ids.e1).chaves.openai, false);
  assert.match(transcricao.salvar(db, ids.e1, { ordem: ['xpto'] }).erro, /provedor/);
  assert.match(transcricao.salvar(db, ids.e1, { idioma: 'português' }).erro, /Idioma/);
});

// ── Webhook do cliente ──────────────────────────────────────────────────────
test('desligada: áudio sai na hora com transcricao.status=desligada; texto não ganha o campo', async () => {
  ligar(false);
  const tel = '5565988880001';
  assert.ok(atendimento.receber(ids.canal, msg(tel, 'Oi')));
  assert.ok(atendimento.receber(ids.canal, audio(tel)));
  const [texto, voz] = eventos("WHERE tipo = 'mensagem.recebida'").map(corpoDe);
  assert.equal('transcricao' in texto.dados.mensagem, false, 'mensagem sem áudio segue igual');
  assert.deepEqual(voz.dados.mensagem.transcricao, { status: 'desligada', texto: null });
  assert.equal(voz.dados.mensagem.midia.voz, true);
  assert.equal(voz.dados.mensagem.tipo, 'audio');
  assert.equal(eventos("WHERE ultimo_erro = 'aguardando_transcricao'").length, 0, 'nada em espera');
  assert.equal(chamadasMotor.length, 0);
});

test('ligada: áudio em espera, transcrito, liberado com o texto; texto digitado depois não passa na frente', async () => {
  db.prepare('DELETE FROM webhook_eventos').run(); entregues.length = 0;
  ligar(true);
  let soltar;
  respostaMotor = () => new Promise(r => { soltar = () => r('Quero abrir um chamado, a nota não transmite'); });
  const tel = '5565988880002';
  assert.ok(atendimento.receber(ids.canal, audio(tel)));
  assert.ok(atendimento.receber(ids.canal, msg(tel, 'é urgente')));
  const evs = eventos("WHERE tipo = 'mensagem.recebida'");
  assert.equal(evs[0].ultimo_erro, 'aguardando_transcricao');
  assert.ok(Date.parse(evs[0].proxima_em) > Date.now() + 60000, 'espera de até 90 s');
  await webhooks.processar();
  assert.equal(entregues.filter(c => c.tipo === 'mensagem.recebida').length, 0, 'texto espera atrás do áudio');
  await esperar(() => typeof soltar === 'function');
  assert.equal(chamadasMotor.at(-1).existia, true, 'arquivo temporário decifrado existia durante a transcrição');
  assert.equal(chamadasMotor.at(-1).op.keys.groq, 'gsk_teste_123');
  assert.equal(chamadasMotor.at(-1).op.timeoutMs, transcricao.PRAZO_PROVEDOR_MS);
  soltar();
  assert.ok(await esperar(() => !db.prepare("SELECT 1 FROM webhook_eventos WHERE ultimo_erro = 'aguardando_transcricao'").get()));
  assert.equal(fs.existsSync(chamadasMotor.at(-1).arquivo), false, 'temporário apagado');
  await webhooks.processar(); await webhooks.processar();
  const recebidas = entregues.filter(c => c.tipo === 'mensagem.recebida');
  assert.deepEqual(recebidas.map(c => c.dados.mensagem.tipo), ['audio', 'texto'], 'ordem mantida');
  assert.deepEqual(recebidas[0].dados.mensagem.transcricao, { status: 'ok', texto: 'Quero abrir um chamado, a nota não transmite' });
  // Central: a transcrição aparece no item do áudio (listarItens → paraItem → paraMidia).
  const cv = conversaDe(tel);
  const itensAudio = JSON.stringify(repo.listarItens(db, cv.id, { limite: 50 }).map(repo.paraItem));
  assert.match(itensAudio, /"transcricao":{"status":"ok","texto":"Quero abrir um chamado, a nota não transmite"}/);
  const md = db.prepare("SELECT transcricao_status s, transcricao_texto t FROM midias WHERE conversa_id = ? AND voz = 1").get(cv.id);
  assert.deepEqual([md.s, md.t], ['ok', 'Quero abrir um chamado, a nota não transmite']);
});

test('falha do provedor: evento liberado com status=falhou; espera vencida sai sozinha com falhou', async () => {
  db.prepare('DELETE FROM webhook_eventos').run(); entregues.length = 0;
  respostaMotor = async () => { throw new Error('cota excedida'); };
  const tel = '5565988880003';
  assert.ok(atendimento.receber(ids.canal, audio(tel)));
  assert.ok(await esperar(() => !db.prepare("SELECT 1 FROM webhook_eventos WHERE ultimo_erro = 'aguardando_transcricao'").get()));
  await webhooks.processar(); await webhooks.processar();
  assert.deepEqual(entregues.filter(c => c.tipo === 'mensagem.recebida').at(-1).dados.mensagem.transcricao, { status: 'falhou', texto: null });

  // Processo caiu no meio (a transcrição nunca termina): a espera vence e o evento sai com falhou.
  respostaMotor = () => new Promise(() => {});
  const tel2 = '5565988880004';
  assert.ok(atendimento.receber(ids.canal, audio(tel2)));
  const ev = eventos("WHERE ultimo_erro = 'aguardando_transcricao'").at(-1);
  await webhooks.processar(Date.now() + transcricao.ESPERA_MS + 1000); await webhooks.processar(Date.now() + transcricao.ESPERA_MS + 1000);
  const saiu = entregues.filter(c => c.tipo === 'mensagem.recebida').at(-1);
  assert.equal(saiu.id, ev.id);
  assert.deepEqual(saiu.dados.mensagem.transcricao, { status: 'falhou', texto: null });
});

test('credencial dita no áudio: Central e corpo guardado saem protegidos; o webhook recebe o original', async () => {
  db.prepare('DELETE FROM webhook_eventos').run(); entregues.length = 0;
  respostaMotor = async () => 'minha senha é Sup3r#Senha2026';
  const tel = '5565988880005';
  assert.ok(atendimento.receber(ids.canal, audio(tel)));
  assert.ok(await esperar(() => !db.prepare("SELECT 1 FROM webhook_eventos WHERE ultimo_erro = 'aguardando_transcricao'").get()));
  await webhooks.processar(); await webhooks.processar();
  assert.match(entregues.filter(c => c.tipo === 'mensagem.recebida').at(-1).dados.mensagem.transcricao.texto, /Sup3r#Senha2026/, 'automação recebe o original');
  const guardado = db.prepare("SELECT corpo FROM webhook_eventos WHERE tipo = 'mensagem.recebida'").get().corpo;
  assert.doesNotMatch(guardado, /Sup3r#Senha2026/);
  const md = db.prepare("SELECT transcricao_texto t FROM midias WHERE conversa_id = ? AND voz = 1").get(conversaDe(tel).id);
  assert.doesNotMatch(md.t, /Sup3r#Senha2026/);
});

// ── Consultor ───────────────────────────────────────────────────────────────
test('consultor: voz sem sessão que é pedido de abertura → evento liberado e sessão aberta; depois áudio e vídeo vão (A4)', async () => {
  db.prepare('DELETE FROM webhook_eventos').run(); entregues.length = 0; ids.avisos = [];
  respostaMotor = async () => 'Quero abrir um chamado.';
  const r = atendimento.receber(ids.canal, audio(CONSULTOR));
  assert.deepEqual(r, { consultor: true, comando: 'chamado' });
  assert.ok(await esperar(() => !db.prepare("SELECT 1 FROM webhook_eventos WHERE ultimo_erro = 'aguardando_transcricao'").get()));
  const ev = corpoDe(eventos("WHERE tipo = 'consultor.chamado'").at(-1));
  assert.deepEqual(ev.dados.mensagem.transcricao, { status: 'ok', texto: 'Quero abrir um chamado.' });
  assert.equal(ev.dados.mensagem.midia.voz, true);
  assert.equal((ids.avisos || []).length, 0);
  // Sessão aberta: áudio e vídeo do consultor agora são repassados.
  respostaMotor = async () => 'o cliente é a Caieira';
  assert.deepEqual(atendimento.receber(ids.canal, audio(CONSULTOR)), { consultor: true, comando: 'chamado' });
  assert.ok(await esperar(() => !db.prepare("SELECT 1 FROM webhook_eventos WHERE ultimo_erro = 'aguardando_transcricao'").get()));
  const video = msg(CONSULTOR, '', { tipo: 'video', arquivo: { nome: 'tela.mp4', base64: Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), crypto.randomBytes(64)]).toString('base64') } });
  assert.deepEqual(atendimento.receber(ids.canal, video), { consultor: true, comando: 'chamado' });
  const tipos = eventos("WHERE tipo = 'consultor.chamado'").map(e => corpoDe(e).dados.mensagem);
  assert.equal(tipos.length, 3);
  assert.deepEqual(tipos[1].transcricao, { status: 'ok', texto: 'o cliente é a Caieira' });
  assert.ok(tipos[2].midia?.id, 'vídeo repassado com a mídia');
});

test('consultor: voz sem sessão que NÃO é pedido de abertura → evento descartado e o aviso de sempre', async () => {
  atendimento._sessoesConsultorChamado?.clear();
  db.prepare('DELETE FROM webhook_eventos').run(); ids.avisos = [];
  respostaMotor = async () => 'bom dia pessoal, tudo certo por aí?';
  assert.deepEqual(atendimento.receber(ids.canal, audio(CONSULTOR)), { consultor: true, comando: 'chamado' });
  assert.ok(await esperar(() => (ids.avisos || []).length > 0));
  const ev = eventos("WHERE tipo = 'consultor.chamado'").at(-1);
  assert.equal(ev.situacao, 'esgotado');
  assert.equal(ev.ultimo_erro, 'nao_era_comando');
  assert.equal(ev.corpo, '{}', 'nada de dado pessoal guardado');
  assert.match(ids.avisos.at(-1), /consultor/i);
});

test('consultor com a transcrição desligada: voz sem sessão segue como antes (nenhum evento)', () => {
  atendimento._sessoesConsultorChamado?.clear();
  ligar(false);
  db.prepare('DELETE FROM webhook_eventos').run();
  const r = atendimento.receber(ids.canal, audio(CONSULTOR));
  assert.deepEqual(r, { consultor: true });
  assert.equal(eventos("WHERE tipo = 'consultor.chamado'").length, 0);
});

test('ordem do consultor: evento seguinte espera o áudio em transcrição', async () => {
  atendimento._sessoesConsultorChamado?.clear();
  ligar(true);
  db.prepare('DELETE FROM webhook_eventos').run(); entregues.length = 0;
  // Abre a sessão por texto.
  assert.deepEqual(atendimento.receber(ids.canal, msg(CONSULTOR, '/chamado')), { consultor: true, comando: 'chamado' });
  await webhooks.processar();
  let soltar;
  respostaMotor = () => new Promise(r => { soltar = () => r('é na Caieira'); });
  atendimento.receber(ids.canal, audio(CONSULTOR));
  atendimento.receber(ids.canal, msg(CONSULTOR, 'Elson'));
  await webhooks.processar();
  const depoisDoAudio = entregues.filter(c => c.tipo === 'consultor.chamado').map(c => c.dados.mensagem.texto);
  assert.deepEqual(depoisDoAudio, ['/chamado'], '"Elson" espera o áudio');
  await esperar(() => typeof soltar === 'function'); soltar();
  assert.ok(await esperar(() => !db.prepare("SELECT 1 FROM webhook_eventos WHERE ultimo_erro = 'aguardando_transcricao'").get()));
  await webhooks.processar(); await webhooks.processar();
  const ordem = entregues.filter(c => c.tipo === 'consultor.chamado').map(c => c.dados.mensagem.transcricao?.texto || c.dados.mensagem.texto);
  assert.deepEqual(ordem, ['/chamado', 'é na Caieira', 'Elson']);
});

test('23/12: a 1ª chave cadastrada liga a transcrição sozinha; "Desligada" escolhido de propósito é respeitado', () => {
  const e = 'emp_auto_transc';
  db.prepare("INSERT OR IGNORE INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'Auto', 'auto', ?, ?)").run(e, agora(), agora());
  assert.deepEqual(transcricao.salvar(db, e, { chaves: { groq: 'gsk_auto_1' } }), { ligadaAutomaticamente: true });
  assert.equal(transcricao.paraTela(db, e).ativa, true);
  assert.deepEqual(transcricao.salvar(db, e, { ativa: false }), {});
  assert.equal(transcricao.paraTela(db, e).ativa, false, 'desligar depois vale');
  assert.deepEqual(transcricao.salvar(db, e, { chaves: { openai: 'sk-auto-2' } }), {}, 'já tinha chave: não religa');
  assert.equal(transcricao.paraTela(db, e).ativa, false);
  const e2 = 'emp_auto_transc2';
  db.prepare("INSERT OR IGNORE INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'Auto2', 'auto2', ?, ?)").run(e2, agora(), agora());
  assert.deepEqual(transcricao.salvar(db, e2, { ativa: false, chaves: { groq: 'gsk_auto_3' } }), {});
  assert.equal(transcricao.paraTela(db, e2).ativa, false, 'Desligada explícita respeitada');
});
