'use strict';

// Fase 3 da estabilização do chamado pelo WhatsApp: IA no diálogo (chave iatalk.jaade.dialogo_ia),
// §3.5 do prompt. Consumidor, máquina e registro local reais; a IA é SIMULADA (ai-provider-client
// mockado): nenhuma chamada real.
//
// Garante: classificador só vale com uma opção oferecida pelo código; nunca confirma, cancela nem
// encerra; redator conferido (promessa de abertura, protocolo, ambiente, senha, dado inventado,
// tamanho) com bloco fixo de opções; IA fora/lenta/com erro = texto fixo; chave desligada = Fase 2.

const test = require('node:test');
const assert = require('node:assert/strict');
const { inicializarDB, getDB } = require('../backend/database');

process.env.SVC_DATA_CRYPTO_KEY = process.env.SVC_DATA_CRYPTO_KEY || Buffer.alloc(32, 9).toString('hex');
test.before(() => inicializarDB(':memory:'));

const parametros = require('../../IAHUB/backend/parametros/store');
const aiCfg = require('../backend/services/ai-config-service');
const aiCli = require('../backend/services/ai-provider-client');
const dialogo = require('../backend/services/jaade-dialogo-ia');
const { _textos } = require('../backend/services/jaade-maquina-v2');

const DICA = /A qualquer momento você pode digitar \*voltar\*, \*corrigir\* ou \*cancelar\*/;
const ehClassificador = system => /classifica UMA mensagem/.test(system);

let seqFonte = 0;
async function ambiente(t, conversa, { maquina = true, dialogoIa = true, semCandidatos = false } = {}) {
  const { criarConsumidor } = require('../backend/services/jaade-talk-consumidor');
  const { OrquestradorJaade } = require('../backend/services/jaade-conversa/orquestrador');
  const contatos = require('../backend/services/jaade-talk-contatos');
  const fontesRepo = require('../backend/repositories/agente-local-repository');
  const solicitacoes = require('../backend/services/jaade-solicitacoes');
  const db = getDB();
  const chaves = { maquina, dialogoIa };
  t.mock.method(parametros, 'valores', () => ({ 'iatalk.jaade.maquina_v2': chaves.maquina, 'iatalk.jaade.dialogo_ia': chaves.dialogoIa }));
  // IA simulada: cada teste define ia.classificador / ia.redator (system, user) → texto | Promise.
  const ia = { chamadas: [], classificador: () => '{"opcao":"nenhuma"}', redator: () => null };
  t.mock.method(aiCfg, 'resolverKeysEOrdem', () => ({ keys: { openai: 'sk-teste' }, cfg: { provedorPrimario: 'openai', fallbackOrdem: '', modelos: {} } }));
  t.mock.method(aiCli, 'candidatosElegiveis', () => (semCandidatos ? [] : ['openai']));
  t.mock.method(aiCli, 'chamarIA', async (_k, _c, system, user, _img, opts) => {
    ia.chamadas.push({ system, user: JSON.parse(user), opts });
    const texto = await (ehClassificador(system) ? ia.classificador(system, JSON.parse(user)) : ia.redator(system, JSON.parse(user)));
    return { texto };
  });
  const fonte = fontesRepo.criarFonte(1, { connectionKey: 'f3-' + (++seqFonte), nome: 'SE', sistemaOrigem: 'softexpert', adapter: 'softexpert-sqlserver', ativo: true });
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
  const enviar = async (texto, { midia = null } = {}) => {
    seq += 1;
    const ok = await c.tratar('mensagem.recebida', { ...ctxBase(), evento: `${conversa}-${seq}`,
      tipo: midia ? 'imagem' : 'texto', texto, midia, instante: Date.now() }, '5565999875116');
    assert.equal(ok, true, 'mensagem tratada: ' + texto);
    return enviadas.at(-1);
  };
  const ultimo = () => { const l = solicitacoes.consultar(1, fonte.id).filter(Boolean).sort((a, b) => a.id - b.id).at(-1); return l && solicitacoes.consultar(1, fonte.id, l.id); };
  const estado = () => require('../backend/services/jaade-conversa-estado').ler({ ...ctxBase() });
  return { enviar, ia, estado, ultimo, chaves };
}

const RELATO = 'O relatório de vendas do IREPORT aborta quando clico em imprimir.';
async function ateAnexo(a) {
  await a.enviar('1');
  await a.enviar('1');
  assert.match(await a.enviar(RELATO), /gostaria de enviar um arquivo/);
}

// ── Chaves ──────────────────────────────────────────────────────────────────
test('dialogo_ia desligada (máquina ligada): nenhuma chamada de IA e textos fixos da Fase 2', async t => {
  const a = await ambiente(t, 'f3-off', { dialogoIa: false });
  await a.enviar('1');
  const r = await a.enviar('é aquele de workflow');
  assert.match(r, /^Para eu registrar certinho, escolha o sistema\. 😊/);
  assert.equal(a.estado().etapa, 'SISTEMA');
  await a.enviar('1'); await a.enviar(RELATO);
  assert.match(await a.enviar('deixa pra lá'), /^Quer que eu acrescente|^Ainda estou aguardando o arquivo/);
  assert.equal(a.ia.chamadas.length, 0);
});

test('dialogo_ia ligada mas máquina desligada: ligado() é falso e a IA nunca é chamada', async t => {
  const a = await ambiente(t, 'f3-sem-maquina', { maquina: false, dialogoIa: true });
  assert.equal(dialogo.ligado(1), false);
  await a.enviar('1');
  await a.enviar('é aquele de workflow');
  assert.equal(a.ia.chamadas.length, 0);
});

// ── Classificador ───────────────────────────────────────────────────────────
test('SISTEMA: frase livre mapeada pela IA só para as duas opções; relato não é tocado', async t => {
  const a = await ambiente(t, 'f3-sis');
  a.ia.classificador = (_s, u) => {
    assert.deepEqual(u.opcoes.map(o => o.id), ['TOTVS Protheus', 'SoftExpert']);
    assert.equal(u.etapa, 'SISTEMA');
    return '{"opcao":"SoftExpert"}';
  };
  await a.enviar('1');
  assert.match(await a.enviar('é aquele de workflow'), /me conte com suas palavras/i);
  const e = a.estado();
  assert.equal(e.etapa, 'RELATO');
  assert.equal(e.dados.sistema, 'SoftExpert');
  assert.equal(e.dados.relato, undefined, 'frase do sistema não vira relato');
});

test('classificador fora da lista, JSON quebrado, erro ou "nenhuma" mantêm a etapa', async t => {
  const a = await ambiente(t, 'f3-sis-inv');
  await a.enviar('1');
  for (const resposta of ['{"opcao":"confirmar"}', '{"opcao":"protheus"}', 'não é json', '{"outra":"SoftExpert"}', '{"opcao":"nenhuma"}']) {
    a.ia.classificador = () => resposta;
    await a.enviar('sei lá qual é');
    assert.equal(a.estado().etapa, 'SISTEMA', resposta);
    assert.equal(a.estado().dados.sistema ?? null, null, resposta);
  }
  a.ia.classificador = () => { throw new Error('falha do provedor'); };
  const r = await a.enviar('sei lá qual é');
  assert.equal(a.estado().etapa, 'SISTEMA');
  assert.match(r, /Em qual \*sistema\*/);
});

test('CONFIRMACAO e ANEXO_FALHOU: o classificador nunca é consultado (IA não confirma, cancela nem encerra)', async t => {
  const a = await ambiente(t, 'f3-conf');
  a.ia.classificador = () => '{"opcao":"confirmar"}';
  await ateAnexo(a);
  a.ia.classificador = () => '{"opcao":"sem_anexo"}';
  assert.match(await a.enviar('pode seguir assim mesmo'), /Confira os dados/);
  const antes = a.ia.chamadas.filter(c => ehClassificador(c.system)).length;
  a.ia.classificador = () => '{"opcao":"confirmar"}';
  for (const x of ['manda ver', 'beleza, pode mandar', 'acho que tá certo']) await a.enviar(x);
  assert.equal(a.ia.chamadas.filter(c => ehClassificador(c.system)).length, antes, 'nenhuma classificação na confirmação');
  assert.equal(a.estado().etapa, 'CONFIRMACAO');
  assert.equal(a.ultimo().estado, 'rascunho', 'nada foi confirmado');
  // "acho que tá certo" é complemento (Fase 2): a Jaade pergunta se acrescenta; "2" recusa.
  assert.match(await a.enviar('2'), /deixei o relato como estava/);
  assert.equal(a.ultimo().dados.relato, RELATO);
  assert.match(await a.enviar('1'), /JA-\d{8}/, 'só o "1" do cliente confirma');
});

test('ANEXO: "sem_anexo" da IA só mostra o resumo (rascunho); "quer_enviar" pede o arquivo', async t => {
  const a = await ambiente(t, 'f3-anx');
  await ateAnexo(a);
  a.ia.classificador = (_s, u) => {
    assert.deepEqual(u.opcoes.map(o => o.id), ['sem_anexo', 'quer_enviar']);
    return '{"opcao":"quer_enviar"}';
  };
  assert.match(await a.enviar('deixa eu pegar o print'), /Pode enviar o arquivo/);
  assert.equal(a.estado().etapa, 'ANEXO');
  a.ia.classificador = () => '{"opcao":"sem_anexo"}';
  assert.match(await a.enviar('agora não tenho'), /Confira os dados[\s\S]*Anexo:\* sem anexo/i);
  assert.equal(a.estado().etapa, 'CONFIRMACAO');
  assert.equal(a.ultimo().estado, 'rascunho');
  assert.equal(a.ultimo().dados.relato, RELATO, 'relato intacto');
});

test('trocar anexo: o classificador não decide (evita remover o arquivo atual por engano)', async t => {
  const a = await ambiente(t, 'f3-troca');
  await ateAnexo(a);
  await a.enviar('', { midia: { id: 'm1', nome: 'print.jpg', mime: 'image/jpeg', disponivel: true, tamanho: 100 } });
  await a.enviar('trocar anexo');
  const antes = a.ia.chamadas.filter(c => ehClassificador(c.system)).length;
  a.ia.classificador = () => '{"opcao":"sem_anexo"}';
  await a.enviar('hmm deixa eu ver');
  assert.equal(a.ia.chamadas.filter(c => ehClassificador(c.system)).length, antes);
  assert.equal(a.estado().dados.anexo.nome, 'print.jpg', 'anexo mantido');
});

test('CORRIGIR_CAMPO: frase livre escolhe o campo pela IA; resto segue o fluxo da Fase 2', async t => {
  const a = await ambiente(t, 'f3-corr');
  await ateAnexo(a);
  await a.enviar('não');
  await a.enviar('3');
  a.ia.classificador = (_s, u) => { assert.deepEqual(u.opcoes.map(o => o.id), ['sistema', 'relato', 'anexo']); return '{"opcao":"relato"}'; };
  assert.match(await a.enviar('quero mudar o que eu escrevi'), /relato completo de novo/);
  assert.equal(a.estado().etapa, 'RELATO');
  assert.match(await a.enviar('Agora o relatório de compras também aborta ao imprimir.'), /Relato atualizado[\s\S]*Confira os dados/);
  assert.match(a.ultimo().dados.relato, /relatório de compras/);
});

// ── Redator ─────────────────────────────────────────────────────────────────
test('redator: texto conferido + bloco fixo de opções + dica; dados protegidos vão à IA', async t => {
  const a = await ambiente(t, 'f3-red');
  a.ia.redator = (_s, u) => {
    assert.equal(u.etapa, 'SISTEMA');
    assert.equal(u.motivo, 'entrada_invalida');
    assert.doesNotMatch(JSON.stringify(u), /Sup3r#Senha/, 'credencial nunca vai à IA');
    return 'Sem problema! Só preciso saber em qual **sistema** isso aconteceu.';
  };
  await a.enviar('1');
  const r = await a.enviar('minha senha: Sup3r#Senha não sei');
  assert.match(r, /^Sem problema! Só preciso saber em qual \*sistema\* isso aconteceu\.\n\n/);
  assert.ok(r.includes(_textos.PERGUNTA_SISTEMA), 'bloco fixo de opções');
  assert.match(r, DICA);
  assert.equal(a.estado().etapa, 'SISTEMA');
});

test('redator rejeitado (promessa, protocolo, ambiente, senha, link, número inventado, longo) → texto fixo', async t => {
  const a = await ambiente(t, 'f3-red-rej');
  await a.enviar('1');
  const ruins = [
    'Pronto! Seu chamado foi aberto com sucesso.',
    'Já registrei o chamado para você.',
    'Seu protocolo é JA-00000012.',
    'Em qual ambiente aconteceu: produção ou homologação?',
    'Me informe sua senha para eu verificar.',
    'Veja em https://exemplo.com como escolher.',
    'O erro 98765 é conhecido, escolha o sistema.',
    'x'.repeat(701),
  ];
  for (const ruim of ruins) {
    a.ia.redator = () => ruim;
    const r = await a.enviar('kkk');
    assert.match(r, /^Para eu registrar certinho, escolha o sistema\. 😊/, ruim.slice(0, 40));
  }
  assert.equal(a.estado().etapa, 'SISTEMA');
});

test('redator em cada etapa: RELATO, ANEXO, ANEXO_FALHOU, CORRIGIR_CAMPO e CONFIRMACAO com bloco certo', async t => {
  const a = await ambiente(t, 'f3-red-etapas');
  a.ia.redator = (_s, u) => `Texto da IA para ${u.etapa}.`;
  await a.enviar('1'); await a.enviar('1');
  let r = await a.enviar('oi');
  assert.match(r, /^Texto da IA para RELATO\./); assert.match(r, DICA);
  await a.enviar(RELATO);
  r = await a.enviar('kkk');
  assert.match(r, /^Texto da IA para ANEXO\.\n\nEnvie o arquivo por aqui ou responda \*1\*/);
  await a.enviar('', { midia: { id: 'x', nome: 'virus.exe', mime: 'application/x-msdownload', disponivel: true, tamanho: 10 } });
  assert.equal(a.estado().etapa, 'ANEXO_FALHOU');
  r = await a.enviar('hã');
  assert.match(r, /^Texto da IA para ANEXO_FALHOU\.\n\n1 - \*Seguir sem anexo\*/);
  await a.enviar('1');
  await a.enviar('3');
  r = await a.enviar('kkk');
  assert.match(r, /^Texto da IA para CORRIGIR_CAMPO\.\n\nO que você quer corrigir\?/);
  await a.enviar('voltar');
  r = await a.enviar('cadê o resumo');
  assert.match(r, /^Texto da IA para CONFIRMACAO\.\n\n[\s\S]*Confira os dados[\s\S]*3 - \*Corrigir\*/);
  assert.equal(a.ultimo().dados.relato, RELATO, 'nenhuma mensagem confusa entrou no relato');
});

// ── IA fora do ar ───────────────────────────────────────────────────────────
test('IA lenta (prazo estourado), com erro ou sem provedor configurado: resposta com texto fixo', async t => {
  dialogo._definirPrazo(50);
  t.after(() => dialogo._definirPrazo());
  const a = await ambiente(t, 'f3-lenta');
  a.ia.classificador = () => new Promise(() => {});
  a.ia.redator = () => new Promise(() => {});
  await a.enviar('1');
  const inicio = Date.now();
  const r = await a.enviar('kkk');
  assert.ok(Date.now() - inicio < 2000, 'não espera a IA além do prazo');
  assert.match(r, /^Para eu registrar certinho, escolha o sistema\. 😊/);

  a.ia.classificador = () => { throw new Error('ECONNRESET'); };
  a.ia.redator = () => { throw new Error('ECONNRESET'); };
  assert.match(await a.enviar('kkk'), /^Para eu registrar certinho/);

  const b = await ambiente(t, 'f3-sem-prov', { semCandidatos: true });
  await b.enviar('1');
  assert.match(await b.enviar('é o de workflow'), /^Para eu registrar certinho/);
  assert.equal(b.ia.chamadas.length, 0, 'sem provedor, nenhuma chamada');
});

test('opções da chamada de IA: prazo de 8 s, uma rodada, JSON só no classificador', async t => {
  const a = await ambiente(t, 'f3-opts');
  a.ia.redator = () => 'Me diga o sistema, por favor.';
  await a.enviar('1');
  await a.enviar('kkk');
  const cls = a.ia.chamadas.find(c => ehClassificador(c.system));
  const red = a.ia.chamadas.find(c => !ehClassificador(c.system));
  assert.equal(cls.opts.timeoutMs, 8000); assert.equal(cls.opts.maxProviderRounds, 1); assert.equal(cls.opts.json, true);
  assert.equal(red.opts.timeoutMs, 8000); assert.equal(red.opts.json, undefined);
});

// ── Unidade: conferência do redator ─────────────────────────────────────────
test('conferirRedacao: converte **negrito** e títulos; aceita números que vieram do cliente', () => {
  assert.equal(dialogo.conferirRedacao('## Oi\nEscolha o **sistema**.'), 'Oi\nEscolha o *sistema*.');
  assert.equal(dialogo.conferirRedacao('Entendi o erro 539 da nota.', { mensagem: 'rejeição 539' }), 'Entendi o erro 539 da nota.');
  assert.equal(dialogo.conferirRedacao('Entendi o erro 540 da nota.', { mensagem: 'rejeição 539' }), null);
  assert.equal(dialogo.conferirRedacao(''), null);
  assert.equal(dialogo.conferirRedacao('Seu chamado já está registrado.'), null);
  assert.equal(dialogo.conferirRedacao('Criei o chamado.'), null);
});

test('conferirRedacao (teste real 24/12): tira o lembrete de comandos escrito pela IA; o resto fica', () => {
  const real = 'Para eu te ajudar com TOTVS Protheus, preciso que você me conte um pouco melhor o que está acontecendo: qual tela/rotina, qual mensagem de erro aparece e o que você esperava que acontecesse. Se quiser, também pode enviar uma imagem; e, se precisar, você pode digitar voltar, corrigir, mudar sistema ou cancelar.';
  const limpo = dialogo.conferirRedacao(real);
  assert.doesNotMatch(limpo, /voltar|cancelar/);
  assert.match(limpo, /qual tela\/rotina/);
  assert.match(limpo, /Se quiser, também pode enviar uma imagem\.$/);
  assert.equal(dialogo.conferirRedacao('Você pode digitar voltar ou cancelar.'), null, 'só o lembrete → texto fixo');
  assert.equal(dialogo.conferirRedacao('Escolha o sistema.\nDepois me conte o problema.'), 'Escolha o sistema.\nDepois me conte o problema.', 'sem lembrete nada muda');
});
