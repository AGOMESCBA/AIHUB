'use strict';

// Fase 4 (áudio) da estabilização do chamado pelo WhatsApp — número compartilhado IA Command × IA Talk.
// Garante, com a mesma montagem de talk-compartilhado.test.js (banco em memória com TODAS as migrações,
// serviço real e WhatsApp falso):
//   - chave do canal (audio_roteamento_talk) nasce DESLIGADA; desligada = nenhuma transcrição extra e
//     _handleAudio chamado exatamente como antes;
//   - ligada (e com o repasse ao Talk ligado): o áudio é transcrito ANTES da decisão de quem atende;
//     "quero abrir um chamado" falado vai para o IA Talk (Jaade) como o texto digitado; conteúdo comum
//     segue para o assistente sem transcrever de novo; falha na transcrição = como antes;
//   - D-6: com a chave ligada, nenhuma resposta anuncia chamado aberto; desligada, nada muda.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Database = require('better-sqlite3');

const MIGRACOES = require('../modules/database/migrations');
const db = new Database(':memory:');
db.pragma('foreign_keys = ON');
for (const m of [...MIGRACOES].sort((a, b) => a.version - b.version)) { db.exec(m.sql || ''); if (m.run) m.run(db); }
const bancoIaCommand = require('../modules/database');
bancoIaCommand.getDB = () => db;
require.cache[require.resolve(path.join(__dirname, '../../../modules/empresas/database'))] = {
  exports: { buscarPorId: () => ({ razao_social: 'J2A Consultoria' }) },
};

const WhatsAppService = require('../modules/whatsapp/service');
const talk = require('../modules/whatsapp/talk-compartilhado');
const transcriptionService = require('../modules/ai/transcription-service');

const CANAL = 'ch_audio';
const NUMERO_CANAL = '5565999991753';
const t0 = new Date().toISOString();
db.prepare(`INSERT INTO whatsapp_channels (id, nome, numero, provider, auth_client_id, ativo, criado_em, atualizado_em)
  VALUES (?, 'Canal Áudio', ?, 'wweb', 'iac_ch_audio', 1, ?, ?)`).run(CANAL, NUMERO_CANAL, t0, t0);
db.prepare(`INSERT INTO whatsapp_channel_companies (id, channel_id, empresa_id, padrao, ativo, criado_em, atualizado_em)
  VALUES ('cca1', ?, 1, 1, 1, ?, ?)`).run(CANAL, t0, t0);
db.prepare(`INSERT INTO whatsapp_allowed_numbers (empresa_id, nome, numero, ativo, criado_em, atualizado_em)
  VALUES (1, 'Usuário 5116', '5565999995116', 1, ?, ?)`).run(t0, t0);
const AUTORIZADO = '5565999995116@c.us';

const chaves = ({ repasse, audio }) => db.prepare(`UPDATE whatsapp_channels SET repassar_nao_autorizados_talk = ?,
  audio_roteamento_talk = ?, talk_batimento_em = ? WHERE id = ?`).run(repasse, audio, new Date().toISOString(), CANAL);
const limparEstado = () => db.exec('DELETE FROM talk_atendimentos; DELETE FROM talk_recebimentos; DELETE FROM talk_recibos_mensagem; DELETE FROM talk_recibos_expirados; DELETE FROM talk_retorno_assistente;');
talk._test.definirEsperaRecibo(300);

// Transcrição simulada (nenhuma chamada real a provedor): conta as chamadas.
const transcricoes = { chamadas: 0, resposta: async () => 'texto' };
transcriptionService.transcrever = async (...args) => { transcricoes.chamadas += 1; return transcricoes.resposta(...args); };

let seq = 0;
function servico() {
  const svc = new WhatsAppService();
  svc._empresaId = 1;
  svc._channelId = CANAL;
  svc._channelName = 'Canal Áudio';
  svc.logs = [];
  svc.log = (m, tipo) => svc.logs.push([tipo, m]);
  svc.logLocal = () => {};
  svc.assistente = [];
  svc._handleText = async (_msg, sender) => { svc.assistente.push(['texto', sender]); };
  svc._handleAudio = async (_msg, sender, opts) => { svc.assistente.push(['audio', sender, opts]); };
  return svc;
}
function audio({ from = AUTORIZADO, semMidia = false } = {}) {
  const enviados = [];
  const k = `3EB1${String(++seq).padStart(6, '0')}`;
  return {
    enviados,
    msg: {
      fromMe: false, id: { fromMe: false, remote: from, id: k, _serialized: `false_${from}_${k}` },
      timestamp: Math.floor(Date.now() / 1000), from, type: 'ptt', body: '',
      downloadMedia: async () => (semMidia ? null : { mimetype: 'audio/ogg; codecs=opus', data: Buffer.from('OggS-fake').toString('base64') }),
      getContact: async () => ({ number: from.split('@')[0], id: { _serialized: from } }),
      getChat: async () => ({ sendMessage: async (t) => { enviados.push(t); } }),
    },
  };
}
// Recibo do Talk: ele recebeu a cópia e pediu a decisão (o texto que o Talk vê do áudio é o transcrito).
const reciboDoTalk = (msg, texto) => talk.decidirMensagem(NUMERO_CANAL, '5565999995116', msg.id.id, texto);

test('migração 103: coluna nasce 0 em todos os canais e roda de novo sem erro', () => {
  const m = MIGRACOES.find(x => x.version === 103);
  assert.ok(m, 'migração 103 existe');
  m.run(db);
  assert.equal(db.prepare('SELECT audio_roteamento_talk AS v FROM whatsapp_channels WHERE id = ?').get(CANAL).v, 0);
});

test('audioRoteamentoAtivo exige as duas chaves (repasse ao Talk e áudio)', () => {
  for (const [repasse, audioK, esperado] of [[0, 0, false], [1, 0, false], [0, 1, false], [1, 1, true]]) {
    chaves({ repasse, audio: audioK });
    assert.equal(talk.audioRoteamentoAtivo(CANAL), esperado, `repasse=${repasse} audio=${audioK}`);
  }
  assert.equal(talk.audioRoteamentoAtivo('canal-inexistente'), false);
});

test('anunciaChamado: reconhece anúncio de chamado aberto/protocolo e ignora contagens e outros pedidos', () => {
  for (const s of ['Chamado registrado com sucesso', 'Seu chamado foi aberto', 'Abri o chamado para você',
    'Protocolo do chamado: 123', 'O número do seu chamado é 4455']) assert.equal(talk.anunciaChamado(s), true, s);
  for (const s of ['Existem 12 chamados abertos neste mês', 'Pedido aberto em 10/12', 'Faturamento de hoje: R$ 10.000', '', null])
    assert.equal(talk.anunciaChamado(s), false, String(s));
});

test('chave de áudio DESLIGADA: nenhuma transcrição extra e _handleAudio como antes (mesmo com o repasse ligado)', async () => {
  for (const repasse of [0, 1]) {
    limparEstado();
    chaves({ repasse, audio: 0 });
    transcricoes.chamadas = 0;
    const svc = servico();
    const a = audio();
    await svc._handleMessage(a.msg);
    assert.equal(transcricoes.chamadas, 0, 'não transcreve antes do roteamento');
    assert.deepEqual(svc.assistente, [['audio', AUTORIZADO, {}]], 'mesma chamada de antes');
    assert.deepEqual(a.enviados, []);
  }
});

test('chave LIGADA: "quero abrir um chamado" falado vai para o IA Talk (Jaade), como o texto digitado', async (t) => {
  limparEstado();
  chaves({ repasse: 1, audio: 1 });
  // Merge 23/12: chamado silencioso do autorizado só com a chave de suporte ligada.
  db.prepare('UPDATE whatsapp_channels SET talk_suporte_autorizados = 1 WHERE id = ?').run(CANAL);
  t.after(() => db.prepare('UPDATE whatsapp_channels SET talk_suporte_autorizados = 0 WHERE id = ?').run(CANAL));
  transcricoes.chamadas = 0;
  transcricoes.resposta = async () => 'Quero abrir um chamado';
  const svc = servico();
  const a = audio();
  reciboDoTalk(a.msg, 'Quero abrir um chamado');
  await svc._handleMessage(a.msg);
  assert.equal(transcricoes.chamadas, 1, 'transcrito uma vez, antes da decisão');
  assert.deepEqual(svc.assistente, [], 'o assistente do IA Command não responde');
  assert.deepEqual(a.enviados, [], 'o IA Command não manda nada (a Jaade conduz)');
  assert.ok(svc.logs.some(([, l]) => /abertura de chamado via IA Talk/.test(l)));
});

test('chave LIGADA: conteúdo comum segue para o assistente com a transcrição pronta (sem transcrever de novo)', async () => {
  limparEstado();
  chaves({ repasse: 1, audio: 1 });
  transcricoes.chamadas = 0;
  transcricoes.resposta = async () => 'Qual o faturamento de hoje?';
  const svc = servico();
  const a = audio();
  await svc._handleMessage(a.msg);
  assert.equal(transcricoes.chamadas, 1);
  assert.deepEqual(svc.assistente, [['audio', AUTORIZADO, { transcricaoPrevia: 'Qual o faturamento de hoje?' }]]);
});

test('chave LIGADA: falha na transcrição (erro, vazio ou sem mídia) = exatamente como antes', async () => {
  chaves({ repasse: 1, audio: 1 });
  for (const [nome, resposta, semMidia] of [
    ['erro do provedor', async () => { throw new Error('Nenhuma chave de transcrição'); }, false],
    ['texto vazio', async () => '   ', false],
    ['sem mídia', async () => 'nunca chega', true],
  ]) {
    limparEstado();
    transcricoes.resposta = resposta;
    const svc = servico();
    const a = audio({ semMidia });
    await svc._handleMessage(a.msg);
    assert.deepEqual(svc.assistente, [['audio', AUTORIZADO, {}]], nome);
    assert.deepEqual(a.enviados, [], nome);
  }
});

test('D-6: _semAnuncioDeChamado troca o anúncio só com a chave ligada; o resto passa igual', () => {
  const svc = servico();
  const anuncio = 'Pronto! Seu chamado foi aberto com sucesso.';
  chaves({ repasse: 1, audio: 0 });
  assert.equal(svc._semAnuncioDeChamado(anuncio), anuncio, 'desligada: como antes');
  chaves({ repasse: 1, audio: 1 });
  assert.equal(svc._semAnuncioDeChamado(anuncio), talk.TEXTO_CHAMADO_PELA_JAADE);
  assert.equal(svc._semAnuncioDeChamado('Faturamento de hoje: R$ 10.000'), 'Faturamento de hoje: R$ 10.000');
  const objeto = { tipo: 'arquivo' };
  assert.equal(svc._semAnuncioDeChamado(objeto), objeto, 'resposta que não é texto passa igual');
  assert.equal(svc._semAnuncioDeChamado(null), null);
  assert.doesNotMatch(talk.TEXTO_CHAMADO_PELA_JAADE, /chamado (?:foi )?(?:aberto|registrado)/i);
  chaves({ repasse: 0, audio: 0 });
});

test('migração 104: liga "Suporte para quem é autorizado" só nos canais que repassam ao IA Talk; desligar depois vale', () => {
  const m = MIGRACOES.find(x => x.version === 104);
  assert.ok(m, 'migração 104 existe');
  const antes = db.prepare('SELECT repassar_nao_autorizados_talk AS r, talk_suporte_autorizados AS s FROM whatsapp_channels WHERE id = ?').get(CANAL);
  try {
    db.prepare('UPDATE whatsapp_channels SET repassar_nao_autorizados_talk = 0, talk_suporte_autorizados = 0 WHERE id = ?').run(CANAL);
    m.run(db);
    assert.equal(db.prepare('SELECT talk_suporte_autorizados AS v FROM whatsapp_channels WHERE id = ?').get(CANAL).v, 0, 'sem repasse: não liga');
    db.prepare('UPDATE whatsapp_channels SET repassar_nao_autorizados_talk = 1 WHERE id = ?').run(CANAL);
    m.run(db);
    assert.equal(db.prepare('SELECT talk_suporte_autorizados AS v FROM whatsapp_channels WHERE id = ?').get(CANAL).v, 1, 'com repasse: liga');
  } finally {
    db.prepare('UPDATE whatsapp_channels SET repassar_nao_autorizados_talk = ?, talk_suporte_autorizados = ? WHERE id = ?').run(antes.r, antes.s, CANAL);
  }
});

test('migração 105: banco com outra numeração (sem talk_suporte_autorizados) ganha a coluna; rodar de novo não falha', () => {
  const m = MIGRACOES.find(x => x.version === 105);
  assert.ok(m, 'migração 105 existe');
  const Database2 = require('better-sqlite3');
  const d = new Database2(':memory:');
  d.exec('CREATE TABLE whatsapp_channels (id TEXT PRIMARY KEY, repassar_nao_autorizados_talk INTEGER NOT NULL DEFAULT 0)');
  m.run(d); m.run(d);
  const cols = d.prepare('PRAGMA table_info(whatsapp_channels)').all().map(c => c.name);
  assert.ok(cols.includes('talk_suporte_autorizados') && cols.includes('audio_roteamento_talk'));
  m.run(db); // banco completo: nada muda
});
