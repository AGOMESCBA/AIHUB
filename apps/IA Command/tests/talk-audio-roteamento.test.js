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

test('chave LIGADA: Talk pergunta antes da transcrição (como no uso real) → aguarda e depois decide certo', async (t) => {
  db.prepare('UPDATE whatsapp_channels SET talk_suporte_autorizados = 1 WHERE id = ?').run(CANAL);
  t.after(() => db.prepare('UPDATE whatsapp_channels SET talk_suporte_autorizados = 0 WHERE id = ?').run(CANAL));
  const perguntar = (msg) => talk.decidirMensagem(NUMERO_CANAL, '5565999995116', msg.id.id, '', { audio: true });
  for (const [fala, dono] of [['Quero abrir um novo chamado.', 'talk'], ['Qual o faturamento de hoje?', 'assistente']]) {
    limparEstado();
    chaves({ repasse: 1, audio: 1 });
    const a = audio();
    assert.deepEqual(perguntar(a.msg), { canal_encontrado: true, repassar_ligado: true, dono: null, aguardar_audio: true });
    transcricoes.resposta = async () => { await new Promise(r => setTimeout(r, 60)); return fala; };
    const svc = servico();
    const polling = setInterval(() => perguntar(a.msg), 20);
    try { await svc._handleMessage(a.msg); } finally { clearInterval(polling); }
    assert.equal(perguntar(a.msg).dono, dono, fala);
    assert.equal(svc.assistente.length, dono === 'talk' ? 0 : 1, 'só um dos dois responde');
  }
  // Chave desligada: a decisão sai na hora, como antes.
  limparEstado();
  chaves({ repasse: 1, audio: 0 });
  assert.equal(perguntar(audio().msg).dono, 'assistente');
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

test('27/12: IA do ERP nunca conduz abertura de chamado; sai o menu e o "1" vai para a Jaade', () => {
  limparEstado();
  const svc = servico();
  const suporte = (v) => db.prepare('UPDATE whatsapp_channels SET talk_suporte_autorizados = ? WHERE id = ?').run(v, CANAL);
  const conduz = ['Boa noite! Para abrir um chamado preciso saber qual é o assunto e uma descrição breve do problema. Pode me informar?',
    'Posso abrir um chamado para você. Qual é o problema?', 'Quer que eu registre um chamado?', 'Pronto! Seu chamado foi aberto com sucesso.'];
  const livres = ['Faturamento de hoje: R$ 10.000', 'O chamado 037620 foi aberto em 27/12/2026 por Alessandro.', 'Existem 12 chamados abertos neste mês',
    'O chamado 037620 está em atendimento.', 'Para abrir a consulta, informe o período.'];
  // Canal sem suporte (as outras empresas): nada muda.
  chaves({ repasse: 1, audio: 0 }); suporte(0);
  for (const r of [...conduz, ...livres]) assert.equal(svc._semAnuncioDeChamado(r, AUTORIZADO), r, r);
  // Com suporte, mesmo com a chave de áudio desligada.
  suporte(1);
  try {
    for (const r of livres) assert.equal(svc._semAnuncioDeChamado(r, AUTORIZADO), r, r);
    for (const r of conduz) {
      limparEstado();
      assert.equal(svc._semAnuncioDeChamado(r, AUTORIZADO), talk.TEXTOS.chamadoSoPeloMenu, r);
      const um = talk.desvioAutorizado(CANAL, AUTORIZADO, 'Um.');
      assert.equal(um.motivo, 'abertura de chamado via IA Talk', 'escolha falada ou digitada');
      assert.equal(talk.estadoDoNumero(NUMERO_CANAL, '5565999995116').em_atendimento, true);
    }
    for (const solta of ['nOVO', 'Novo.', 'abrir', 'novo atendimento']) {
      limparEstado();
      assert.equal(talk.desvioAutorizado(CANAL, AUTORIZADO, solta).resposta, talk.TEXTOS.menuAutorizado, solta);
      assert.equal(talk.estadoDoNumero(NUMERO_CANAL, '5565999995116').em_atendimento, false, 'só mostra o menu');
    }
    limparEstado();
    talk.desvioAutorizado(CANAL, AUTORIZADO, 'menu');
    talk.desvioAutorizado(CANAL, AUTORIZADO, '3');
    for (const erp of ['novo pedido de compra', 'pedidos novos de hoje', 'abrir pedido 123']) assert.equal(talk.desvioAutorizado(CANAL, AUTORIZADO, erp), null, erp);
    // IA Talk parado: não oferece um menu que não funcionaria.
    db.prepare('UPDATE whatsapp_channels SET talk_batimento_em = NULL WHERE id = ?').run(CANAL);
    assert.equal(svc._semAnuncioDeChamado(conduz[0], AUTORIZADO), talk.TEXTO_CHAMADO_PELA_JAADE);
  } finally { suporte(0); chaves({ repasse: 0, audio: 0 }); limparEstado(); }
});

test('27/12: "1" e "2" do menu vão ao IA Talk mesmo quando ele pergunta antes do IA Command', async () => {
  chaves({ repasse: 1, audio: 0 });
  db.prepare('UPDATE whatsapp_channels SET talk_suporte_autorizados = 1 WHERE id = ?').run(CANAL);
  const NUM = '5565999995116';
  const texto = (body) => { const a = audio(); a.msg.type = 'chat'; a.msg.body = body; return a; };
  try {
    for (const [escolha, avisos] of [['1', []], ['2', [talk.TEXTOS.passar]], ['Um', []]]) {
      for (const talkPrimeiro of [true, false]) {
        limparEstado();
        const svc = servico();
        await svc._handleMessage(texto('novo').msg);
        const a = texto(escolha);
        if (talkPrimeiro) assert.equal(reciboDoTalk(a.msg, escolha).dono, 'talk', escolha);
        const p = svc._handleMessage(a.msg);
        if (!talkPrimeiro) { await new Promise(r => setTimeout(r, 30)); assert.equal(reciboDoTalk(a.msg, escolha).dono, 'talk', escolha); }
        await p;
        assert.deepEqual(a.enviados, avisos, escolha + ' ' + talkPrimeiro);
        assert.deepEqual(svc.assistente, [], 'a IA do ERP não responde');
        assert.equal(talk.estadoDoNumero(NUMERO_CANAL, NUM).em_atendimento, true);
      }
    }
    // Menu respondido uma vez: um "1" posterior, já fora do atendimento, é pergunta comum.
    limparEstado();
    const solto = texto('1');
    assert.equal(reciboDoTalk(solto.msg, '1').dono, 'assistente');
    // "3" continua no IA Command nas duas ordens.
    const svc = servico();
    await svc._handleMessage(texto('novo').msg);
    const tres = texto('3');
    assert.equal(reciboDoTalk(tres.msg, '3').dono, 'assistente');
    await svc._handleMessage(tres.msg);
    assert.deepEqual(tres.enviados, [talk.TEXTOS.erpAtivo]);
  } finally { db.prepare('UPDATE whatsapp_channels SET talk_suporte_autorizados = 0 WHERE id = ?').run(CANAL); chaves({ repasse: 0, audio: 0 }); limparEstado(); }
});

test('27/12: pedido falado com a chave de áudio desligada recebe o menu, nunca a IA do ERP', async () => {
  const { _handleAudio } = WhatsAppService.prototype;
  const suporte = (v) => db.prepare('UPDATE whatsapp_channels SET talk_suporte_autorizados = ? WHERE id = ?').run(v, CANAL);
  const falar = async (fala) => {
    transcricoes.resposta = async () => fala;
    const svc = servico();
    svc._handleAudio = _handleAudio;
    svc.erp = [];
    svc._pipeline = async (t) => { svc.erp.push(t); return 'resposta do ERP'; };
    const a = audio();
    await svc._handleMessage(a.msg);
    return { svc, a };
  };
  try {
    limparEstado(); chaves({ repasse: 1, audio: 0 }); suporte(1);
    for (const fala of ['Quero abrir um chamado, por favor.', 'Abre um chamado pra mim.', 'Novo.']) {
      const { svc, a } = await falar(fala);
      assert.deepEqual(svc.erp, [], fala);
      assert.equal(a.enviados.at(-1), talk.TEXTOS.menuAutorizado, fala);
    }
    assert.equal(talk.desvioAutorizado(CANAL, AUTORIZADO, '1').motivo, 'abertura de chamado via IA Talk');
    limparEstado();
    assert.deepEqual((await falar('Qual o faturamento de hoje?')).svc.erp, ['Qual o faturamento de hoje?']);
    // Canal sem suporte (outras empresas): exatamente como antes.
    suporte(0);
    assert.deepEqual((await falar('Quero abrir um chamado.')).svc.erp, ['Quero abrir um chamado.']);
  } finally { suporte(0); chaves({ repasse: 0, audio: 0 }); limparEstado(); }
});

test('parecer 27/12: anúncios com número por extenso ou tipo e pergunta de dados também são barrados', () => {
  for (const s of ['O chamado número 12345 foi aberto.', 'Seu chamado de suporte foi aberto.', 'O chamado 12345 foi registrado.']) assert.equal(talk.anunciaChamado(s), true, s);
  assert.equal(talk.conduzChamado('Para abrir um chamado, qual é o sistema e o erro?'), true);
  for (const s of ['O chamado 037620 foi aberto em 27/12/2026', 'O chamado número 037620 foi aberto por Alessandro', 'Existem 12 chamados abertos neste mês']) assert.equal(talk.anunciaChamado(s), false, s);
});

test('parecer 27/12: Talk não assumiu o pedido (transcrição tardia ou sem recibo) — nada fica marcado e a IA do ERP não responde', async () => {
  db.prepare('UPDATE whatsapp_channels SET talk_suporte_autorizados = 1 WHERE id = ?').run(CANAL);
  const NUM = '5565999995116';
  const { _handleAudio } = WhatsAppService.prototype;
  try {
    chaves({ repasse: 1, audio: 1 });
    limparEstado();
    transcricoes.resposta = async () => 'Quero abrir um chamado.';
    const svc = servico();
    svc._handleAudio = _handleAudio;
    svc.erp = [];
    svc._pipeline = async (t) => { svc.erp.push(t); return 'x'; };
    const a = audio();
    // O Talk esperou 60 s e decidiu sem a transcrição: a mensagem ficou com o assistente.
    assert.equal(talk.decidirMensagem(NUMERO_CANAL, NUM, a.msg.id.id, '').dono, 'assistente');
    await svc._handleMessage(a.msg);
    assert.equal(talk.estadoDoNumero(NUMERO_CANAL, NUM).em_atendimento, false, 'passagem desfeita');
    assert.equal(a.enviados.at(-1), talk.TEXTOS.menuAutorizado);
    assert.deepEqual(svc.erp, []);
    // Texto sem recibo do Talk.
    limparEstado();
    const t = audio(); t.msg.type = 'chat'; t.msg.body = 'quero abrir um chamado';
    const s2 = servico();
    await s2._handleMessage(t.msg);
    assert.deepEqual(t.enviados, [talk.TEXTOS.indisponivel]);
    assert.deepEqual(s2.assistente, []);
    assert.equal(talk.estadoDoNumero(NUMERO_CANAL, NUM).em_atendimento, false);
  } finally { db.prepare('UPDATE whatsapp_channels SET talk_suporte_autorizados = 0 WHERE id = ?').run(CANAL); chaves({ repasse: 0, audio: 0 }); limparEstado(); }
});

test('27/12 20:48: com a chave de áudio desligada, a escolha FALADA do menu ("Hum.") vai ao IA Talk', async () => {
  const NUM = '5565999995116';
  const { _handleAudio } = WhatsAppService.prototype;
  db.prepare('UPDATE whatsapp_channels SET talk_suporte_autorizados = 1 WHERE id = ?').run(CANAL);
  chaves({ repasse: 1, audio: 0 });
  const erp = [];
  const enviar = async (svc, fala, { talkResponde = true } = {}) => {
    transcricoes.resposta = async () => { await new Promise(r => setTimeout(r, 40)); return fala; };
    const a = audio();
    svc._handleAudio = _handleAudio;
    svc._pipeline = async (t) => { erp.push(t); return 'x'; };
    // O Talk pergunta logo, sem saber o que foi falado, e repete enquanto a resposta for "aguardar".
    const doTalk = (async () => {
      for (let i = 0; i < 40 && talkResponde; i++) {
        const d = talk.decidirMensagem(NUMERO_CANAL, NUM, a.msg.id.id, '', { audio: true });
        if (!d.aguardar_audio) return d.dono;
        await new Promise(r => setTimeout(r, 10));
      }
      return null;
    })();
    await svc._handleMessage(a.msg);
    return { a, dono: await doTalk };
  };
  try {
    for (const fala of ['Hum.', 'Um.', 'Opção um.', 'A primeira opção.', 'Quero a um.']) {
      limparEstado();
      const svc = servico();
      const pedido = await enviar(svc, 'Quero abrir um chamado.');
      assert.equal(pedido.a.enviados.at(-1), talk.TEXTOS.menuAutorizado);
      assert.equal(pedido.dono, 'assistente');
      const escolha = await enviar(svc, fala);
      assert.equal(escolha.dono, 'talk', fala);
      assert.deepEqual(escolha.a.enviados, [], fala);
      assert.equal(talk.estadoDoNumero(NUMERO_CANAL, NUM).em_atendimento, true);
    }
    // Palavra trocada: repete o menu, que continua valendo; pergunta de ERP segue para o ERP.
    limparEstado();
    const svc = servico();
    await enviar(svc, 'Quero abrir um chamado.');
    const ruim = await enviar(svc, 'Rum.');
    assert.deepEqual(ruim.a.enviados, [talk.TEXTOS.escolhaNaoEntendida]);
    assert.equal(ruim.dono, 'assistente');
    assert.equal((await enviar(svc, 'Um.')).dono, 'talk');
    assert.deepEqual(erp, []);
    limparEstado();
    await enviar(svc, 'Quero abrir um chamado.');
    await enviar(svc, 'Qual o faturamento de hoje?');
    assert.deepEqual(erp, ['Qual o faturamento de hoje?']);
  } finally { db.prepare('UPDATE whatsapp_channels SET talk_suporte_autorizados = 0 WHERE id = ?').run(CANAL); chaves({ repasse: 0, audio: 0 }); limparEstado(); }
});
