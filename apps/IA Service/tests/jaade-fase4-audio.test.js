'use strict';

// Fase 4 da estabilização do chamado pelo WhatsApp: áudio (§3.6 do prompt). Consumidor, máquina,
// registro local e fila reais; a transcrição chega pronta do IA Talk no campo mensagem.transcricao.
//
// Garante: voz com transcrição 'ok' entra como texto digitado em cada etapa (inclusive para iniciar
// o pedido); falhou/desligada pede para repetir ou digitar sem mexer na etapa; Talk antigo (sem o
// campo) mantém o texto de sempre; voz nunca vira anexo; a fila repassa o campo ao consumidor.

const test = require('node:test');
const assert = require('node:assert/strict');
const { inicializarDB, getDB } = require('../backend/database');

process.env.SVC_DATA_CRYPTO_KEY = process.env.SVC_DATA_CRYPTO_KEY || Buffer.alloc(32, 7).toString('hex');
test.before(() => inicializarDB(':memory:'));

const parametros = require('../../IAHUB/backend/parametros/store');

const VOZ = { id: 'aud1', nome: 'audio.ogg', mime: 'audio/ogg; codecs=opus', voz: true, disponivel: true, tamanho: 9000 };
const ok = texto => ({ status: 'ok', texto });
const NAO_ENTENDI = /Não consegui entender o áudio 🙏 Pode repetir ou digitar a sua mensagem/;
const TEXTO_ANTIGO = /Ainda não consigo ouvir áudios por aqui/;

let seqFonte = 0;
async function ambiente(t, conversa, { maquina = true } = {}) {
  const { criarConsumidor } = require('../backend/services/jaade-talk-consumidor');
  const { OrquestradorJaade } = require('../backend/services/jaade-conversa/orquestrador');
  const contatos = require('../backend/services/jaade-talk-contatos');
  const fontesRepo = require('../backend/repositories/agente-local-repository');
  const solicitacoes = require('../backend/services/jaade-solicitacoes');
  const db = getDB();
  t.mock.method(parametros, 'valores', () => ({ 'iatalk.jaade.maquina_v2': maquina, 'iatalk.jaade.dialogo_ia': false }));
  const fonte = fontesRepo.criarFonte(1, { connectionKey: 'f4-' + (++seqFonte), nome: 'SE', sistemaOrigem: 'softexpert', adapter: 'softexpert-sqlserver', ativo: true });
  db.prepare(`INSERT OR IGNORE INTO jaade_talk_responsaveis (empresa, aplicacao, canal, conversa, dono, versao)
    VALUES (1, 'app1', 'can1', ?, 'jaade', 1)`).run(conversa);
  const id = { status: 'verificado', fonte: fonte.id, cliente: 'Cliente Teste',
    solicitante: { id: '160', cduser: '160', iduser: '001', cddepartment: '52', nome: 'Pessoa Teste' } };
  t.mock.method(contatos, 'identificar', async () => id);
  t.mock.method(contatos, 'referencia', () => 'ref-' + conversa);
  const enviadas = [];
  const c = criarConsumidor({ OrquestradorJaade, registroLocal: true, resolver: async () => id,
    registrarDecisao: async () => true, entregar: async ({ texto }) => { enviadas.push(texto); return true; },
    encaminharHumano: async () => true, humanoDisponivel: () => true });
  let seq = 0;
  const ctxBase = () => ({ empresa: 1, aplicacao: 'app1', canal: 'can1', conversa, contato: 'ct-' + conversa, responsavel: 'jaade', donoCanal: 'talk', responsavel_versao: 1 });
  const tratar = async extra => {
    seq += 1;
    const okTratado = await c.tratar('mensagem.recebida', { ...ctxBase(), evento: `${conversa}-${seq}`, instante: Date.now(), ...extra }, '5565999875116');
    assert.equal(okTratado, true);
    return enviadas.at(-1);
  };
  const texto = t2 => tratar({ tipo: 'texto', texto: t2, midia: null });
  // Voz como o IA Talk entrega: tipo 'audio', mídia de voz e (Talk novo) o campo transcricao.
  const voz = transcricao => tratar({ tipo: 'audio', texto: '', midia: VOZ, ...(transcricao === undefined ? {} : { transcricao }) });
  const imagem = () => tratar({ tipo: 'imagem', texto: '', midia: { id: 'img1', nome: 'print.jpg', mime: 'image/jpeg', disponivel: true, tamanho: 1000 } });
  const ultimo = () => { const l = solicitacoes.consultar(1, fonte.id).filter(Boolean).sort((a, b) => a.id - b.id).at(-1); return l && solicitacoes.consultar(1, fonte.id, l.id); };
  const etapa = () => require('../backend/services/jaade-maquina-v2').etapaAtual?.({ ...ctxBase() });
  return { texto, voz, imagem, ultimo, etapa, enviadas };
}

const RELATO = 'O relatório de vendas do IREPORT aborta quando clico em imprimir.';

test('voz transcrita percorre o fluxo inteiro como texto: sistema, relato, sem anexo e confirmação', async t => {
  const a = await ambiente(t, 'f4-fluxo');
  assert.match(await a.voz(ok('1')), /Em qual \*sistema\*/);
  assert.match(await a.voz(ok('TOTVS Protheus')), /com suas palavras/i);
  assert.match(await a.voz(ok(RELATO)), /gostaria de enviar um arquivo/);
  assert.match(await a.voz(ok('não')), /Confira os dados|confira/i);
  const rasc = a.ultimo();
  assert.match(String(rasc.descricao || rasc.relato || JSON.stringify(rasc)), /IREPORT aborta/);
  assert.equal((rasc.anexos || []).length || 0, 0, 'a voz nunca vira anexo');
  assert.match(await a.voz(ok('1')), /JA-\d{8}/);
});

test('voz transcrita "quero abrir um chamado" inicia o pedido como o texto digitado', async t => {
  const porVoz = await ambiente(t, 'f4-ini-voz');
  const porTexto = await ambiente(t, 'f4-ini-txt');
  const r1 = await porVoz.voz(ok('Quero abrir um chamado'));
  const r2 = await porTexto.texto('Quero abrir um chamado');
  assert.equal(r1, r2);
});

test('transcrição falhou/desligada: pede para repetir ou digitar e mantém a etapa (sistema, relato, anexo)', async t => {
  const a = await ambiente(t, 'f4-falha');
  assert.match(await a.texto('1'), /Em qual \*sistema\*/);
  assert.match(await a.voz({ status: 'falhou', texto: null }), NAO_ENTENDI);
  assert.match(await a.texto('1'), /com suas palavras/i, 'a etapa SISTEMA foi mantida');
  assert.match(await a.voz({ status: 'desligada' }), NAO_ENTENDI);
  assert.match(await a.texto(RELATO), /gostaria de enviar um arquivo/, 'a etapa RELATO foi mantida e nada entrou no relato');
  const naAnexo = await a.voz({ status: 'falhou', texto: null });
  assert.match(naAnexo, NAO_ENTENDI);
  assert.match(naAnexo, /seguir sem anexo/);
  assert.doesNotMatch(String(a.ultimo()?.descricao || ''), /áudio|audio/i);
  assert.match(await a.texto('não'), /Confira os dados|confira/i);
});

test('status ok com texto vazio é tratado como falha (não avança nem soma ao relato)', async t => {
  const a = await ambiente(t, 'f4-vazio');
  assert.match(await a.texto('1'), /Em qual \*sistema\*/);
  assert.match(await a.voz(ok('   ')), NAO_ENTENDI);
  assert.match(await a.texto('1'), /com suas palavras/i);
});

test('IA Talk antigo (sem o campo transcricao): texto de sempre, nada muda', async t => {
  const a = await ambiente(t, 'f4-antigo');
  assert.match(await a.texto('1'), /Em qual \*sistema\*/);
  assert.match(await a.voz(undefined), TEXTO_ANTIGO);
  assert.match(await a.texto('1'), /com suas palavras/i);
});

test('na etapa de anexo, voz transcrita é resposta (não anexo); o anexo segue sendo o arquivo', async t => {
  const a = await ambiente(t, 'f4-anexo');
  await a.texto('1'); await a.texto('1');
  assert.match(await a.texto(RELATO), /gostaria de enviar um arquivo/);
  assert.match(await a.imagem(), /Confira os dados|confira/i);
  const r = a.ultimo();
  const anexos = r.anexos || r.anexosDefinidos || [];
  assert.ok(!JSON.stringify(anexos).includes('aud1'), 'a voz não foi anexada');
});

test('máquina antiga (chave maquina_v2 desligada): voz transcrita também entra como texto', async t => {
  const a = await ambiente(t, 'f4-v1', { maquina: false });
  const r = await a.voz(ok('Quero abrir um chamado'));
  assert.doesNotMatch(r, NAO_ENTENDI);
  assert.doesNotMatch(r, TEXTO_ANTIGO);
});

test('fila: o campo mensagem.transcricao do evento chega ao consumidor', async t => {
  const fila = require('../backend/services/jaade-talk-fila');
  const db = getDB();
  const segredo = 'whsec_' + 'b'.repeat(43);
  t.mock.method(parametros, 'valores', () => ({ 'iatalk.jaade.ativo': true, 'iatalk.jaade.segredo': segredo, 'iatalk.jaade.aplicacao': 'app_A', 'iatalk.envio.canal': 'cn_canA' }));
  const { encryptSecret } = require('../backend/services/crypto-envelope');
  db.prepare("INSERT OR IGNORE INTO jaade_talk_responsaveis (empresa,aplicacao,canal,conversa,dono,versao) VALUES (1,'app_A','cn_canA','cvA','jaade',1)").run();
  const inserir = (ev, mensagem) => db.prepare(`INSERT INTO jaade_talk_eventos (empresa,aplicacao,canal,conversa,evento,tipo,versao,recebido,hash,envelope,estado,tentativas)
    VALUES (1,'app_A','cn_canA','cvA',?,'mensagem.recebida',1,?,'h',?,'pendente',0)`)
    .run(ev, Date.now(), encryptSecret(JSON.stringify({ id: ev, tipo: 'mensagem.recebida', em: new Date().toISOString(),
      dados: { contato: { id: 'ct', telefone: '5565999990000' }, mensagem } })));
  inserir('evA1', { tipo: 'audio', midia: VOZ, transcricao: ok('abrir chamado') });
  const vistos = [];
  assert.equal(await fila.processarProximo(1, async (_tipo, ctx) => { vistos.push(ctx); return true; }), true);
  assert.deepEqual(vistos[0].transcricao, ok('abrir chamado'));
  inserir('evA2', { tipo: 'texto', texto: 'oi' });
  assert.equal(await fila.processarProximo(1, async (_tipo, ctx) => { vistos.push(ctx); return true; }), true);
  assert.equal(vistos[1].transcricao, null, 'mensagem sem áudio não ganha o campo');
});

test('27/12: cliente percorre o fluxo com a fala como a transcrição devolve (ponto e número por extenso)', async t => {
  const a = await ambiente(t, 'f4-natural');
  assert.match(await a.voz(ok('Um.')), /Em qual \*sistema\*/);
  assert.match(await a.voz(ok('Um.')), /com suas palavras/i);
  assert.match(await a.voz(ok(RELATO)), /gostaria de enviar um arquivo/);
  assert.match(await a.voz(ok('Não.')), /confira/i);
  assert.match(await a.voz(ok('Um.')), /JA-\d{8}/);
});

test('parecer 27/12: repetir o pedido em qualquer etapa mantém a etapa e nunca entra no relato; "Sim." confirma', async t => {
  const a = await ambiente(t, 'f4-repete');
  const PEDIDO = 'Quero abrir um chamado, por favor.';
  assert.match(await a.voz(ok(PEDIDO)), /Em qual \*sistema\*/);
  assert.match(await a.voz(ok(PEDIDO)), /já está em andamento[\s\S]*Em qual \*sistema\*/);
  await a.voz(ok('Um.'));
  assert.match(await a.voz(ok(PEDIDO)), /já está em andamento[\s\S]*com suas palavras/i);
  assert.match(await a.voz(ok(RELATO)), /gostaria de enviar um arquivo/);
  assert.match(await a.voz(ok(PEDIDO)), /já está em andamento[\s\S]*arquivo/i);
  assert.match(await a.voz(ok('Não.')), /confira/i);
  const resumo = await a.voz(ok(PEDIDO));
  assert.match(resumo, /já está em andamento/);
  assert.doesNotMatch(resumo, /acrescente|abrir um chamado, por favor/i);
  assert.match(JSON.stringify(a.ultimo()), /IREPORT aborta/);
  assert.doesNotMatch(JSON.stringify(a.ultimo()), /abrir um chamado, por favor/i);
  assert.match(await a.voz(ok('Sim.')), /JA-\d{8}/);
});

// 29/12: áudio e escrito alternados na mesma abertura, do início à confirmação (pedido do usuário).
test('cliente: escrito e áudio alternados em cada pergunta abrem o chamado (regras de sempre)', async t => {
  const a = await ambiente(t, 'f4-misto-1');
  assert.match(await a.texto('1'), /Em qual \*sistema\*/);
  assert.match(await a.voz(ok('é no protheus')), /com suas palavras/i);
  assert.match(await a.texto(RELATO), /gostaria de enviar um arquivo/);
  assert.match(await a.voz(ok('não')), /Confira os dados|confira/i);
  assert.match(String(JSON.stringify(a.ultimo())), /IREPORT aborta/);
  assert.match(await a.texto('1'), /JA-\d{8}/);
});

test('cliente: começa por áudio, alterna com escrito, e a transcrição que falha no meio não perde nada', async t => {
  const a = await ambiente(t, 'f4-misto-2');
  assert.match(await a.voz(ok('quero abrir um chamado')), /Em qual \*sistema\*/);
  assert.match(await a.texto('2'), /com suas palavras/i);
  assert.match(await a.voz({ status: 'falhou', texto: null }), NAO_ENTENDI);
  assert.match(await a.voz(ok('O workflow de aprovação de contrato não avança para o gestor.')), /gostaria de enviar um arquivo/);
  assert.match(await a.texto('não tenho'), /Confira os dados|confira/i);
  const resumo = a.enviadas.at(-1);
  assert.match(resumo, /SoftExpert/);
  assert.match(resumo, /workflow de aprovação/);
  assert.match(await a.voz(ok('sim pode abrir')), /JA-\d{8}|Confira/);
});

test('cliente com a conversa livre (IA) ligada: escrito e áudio alternados, mesmo com a IA lendo mal', async t => {
  const a = await ambiente(t, 'f4-misto-ia');
  t.mock.method(parametros, 'valores', () => ({ 'iatalk.jaade.maquina_v2': true, 'iatalk.jaade.entendimento_ia': true, 'iatalk.jaade.dialogo_ia': false }));
  const ia = require('../backend/services/jaade-entendimento-ia');
  const fila = [];
  ia._definir({ modelo: async () => JSON.stringify({ certeza: 'alta', comentario: '', ...fila.shift() }) });
  t.after(() => ia._definir());
  fila.push({ acao: 'abrir' });
  assert.match(await a.voz(ok('oi, quero abrir um chamado')), /sistema/i);
  fila.push({ acao: 'conversa' }); // IA não separou o sistema: as regras leem "é no protheus".
  assert.match(await a.texto('é no protheus'), /com suas palavras/i);
  fila.push({ acao: 'duvida', comentario: 'Boa pergunta.' }); // relato em forma de pergunta.
  assert.match(await a.voz(ok('Por que o relatório de vendas do IREPORT aborta quando clico em imprimir?')), /gostaria de enviar um arquivo/);
  fila.push({ acao: 'nao' });
  assert.match(await a.texto('não'), /Confira os dados/);
  fila.push({ acao: 'confirmar' });
  assert.match(await a.voz(ok('pode abrir')), /JA-\d{8}/);
});
