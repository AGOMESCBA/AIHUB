'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { inicializarDB, getDB } = require('../backend/database');
const { criarConsumidor } = require('../backend/services/jaade-talk-consumidor');

test.before(() => {
  inicializarDB(':memory:');
});

function criarAmbienteSimulado() {
  const enviadas = [];
  const transferencias = [];
  let seq = 0;

  const { tratar } = criarConsumidor({
    OrquestradorJaade: function () { throw new Error('não deveria orquestrar antes de identificar'); },
    entregar: async ({ texto }) => { enviadas.push(texto); return true; },
    registrarDecisao: async () => true,
    resolver: async () => ({ status: 'verificacao_necessaria' }),
    encaminharHumano: async (dados) => { transferencias.push(dados); return true; },
    humanoDisponivel: () => true,
  });

  const registrarJaade = (conversa) => {
    getDB().prepare(`INSERT OR IGNORE INTO jaade_talk_responsaveis
      (empresa, aplicacao, canal, conversa, dono, versao)
      VALUES (1, 'app1', 'can1', ?, 'jaade', 1)`).run(conversa);
  };

  const enviar = (conversa, texto) => {
    registrarJaade(conversa);
    return tratar('mensagem.recebida', {
    empresa: 1,
    aplicacao: 'app1',
    canal: 'can1',
    conversa,
    contato: 'cont-' + conversa,
    evento: 'ev-' + (++seq),
    responsavel: 'jaade',
    donoCanal: 'talk',
    responsavel_versao: 1,
    tipo: 'texto',
    texto,
    instante: Date.now(),
  }, '5565988880001');
  };

  return { enviar, enviadas, transferencias };
}

test('saudação humanizada oferece abrir chamado ou falar com atendente; "abrir chamado" pede e-mail', async () => {
  const { enviar, enviadas, transferencias } = criarAmbienteSimulado();

  await enviar('cv-1', 'boa tarde');
  assert.equal(enviadas.length, 1);
  assert.match(enviadas[0], /^(?:Bom dia|Boa tarde|Boa noite)!/);
  assert.match(enviadas[0], /Abrir um chamado/i);
  assert.match(enviadas[0], /Mandar mensagem para um atendente/i);

  await enviar('cv-1', 'abrir chamado');
  assert.equal(enviadas.length, 2);
  assert.match(enviadas[1], /Perfeito! Para abrir o seu chamado, qual é o \*e-mail\*/i);
  assert.doesNotMatch(enviadas[1], /Vou levar em conta o que você me contou/i);
  assert.equal(transferencias.length, 0);
});

test('escolher "1" após saudação pede e-mail diretamente sem tratar como relato', async () => {
  const { enviar, enviadas, transferencias } = criarAmbienteSimulado();

  await enviar('cv-2', 'oi');
  await enviar('cv-2', '1');
  assert.equal(enviadas.length, 2);
  assert.match(enviadas[1], /Perfeito! Para abrir o seu chamado, qual é o \*e-mail\*/i);
  assert.equal(transferencias.length, 0);
});

test('escolher "1" quando telefone já está ativo no SoftExpert libera direto sem código por e-mail', async () => {
  const enviadas = [];
  const { tratar } = criarConsumidor({
    OrquestradorJaade: function () { this.exportarEstadoConversa = () => ({}); },
    entregar: async ({ texto }) => { enviadas.push(texto); return true; },
    registrarDecisao: async () => true,
    resolver: async ({ tentarPorTelefone }) => (tentarPorTelefone
      ? { status: 'verificado', fonte: 'f1', cliente: 'J2A Consultoria', solicitante: { id: '1', iduser: 'ana', nome: 'Ana Luiza', cddepartment: '10' } }
      : { status: 'verificacao_necessaria' }),
    encaminharHumano: async () => true,
    humanoDisponivel: () => true,
  });

  const ev = (id, texto) => tratar('mensagem.recebida', {
    empresa: 1, aplicacao: 'app1', canal: 'can1', conversa: 'cv-tel-1', contato: 'cont-tel-1',
    evento: id, responsavel: 'jaade', donoCanal: 'talk', responsavel_versao: 1,
    tipo: 'texto', texto, instante: Date.now(),
  }, '5565988881362');

  await ev('ev-t1', 'oi');
  await ev('ev-t2', '1');
  assert.equal(enviadas.length, 2);
  assert.match(enviadas[1], /Perfeito, Ana! Já identifiquei seu cadastro \(J2A Consultoria\)/);
  assert.match(enviadas[1], /Em qual \*sistema\* isso aconteceu/);
});

test('escolher "mandar mensagem para um atendente" ou "2" transfere para atendente humano', async () => {
  for (const [idx, frase] of ['mandar mensagem para um atendente', '2', 'atendente'].entries()) {
    const { enviar, transferencias } = criarAmbienteSimulado();
    const cvId = `cv-h-${idx}`;
    await enviar(cvId, 'boa tarde');
    await enviar(cvId, frase);
    assert.equal(transferencias.length, 1, `deveria transferir para "${frase}"`);
    assert.equal(transferencias[0].conversa, cvId);
  }
});

test('comando reset/cancelar limpa o atendimento em andamento sem travar', async () => {
  const { enviar, enviadas } = criarAmbienteSimulado();
  await enviar('cv-reset', 'oi');
  assert.match(enviadas.at(-1), /1 - \*Abrir um chamado\*/);
  await enviar('cv-reset', 'reset');
  assert.match(enviadas.at(-1), /e-mail/i);
});

test('relato de Protheus sem mencionar ambiente assume Producao automaticamente sem perguntar ambiente', async () => {
  const { OrquestradorJaade } = require('../backend/services/jaade-conversa/orquestrador');
  const orq = new OrquestradorJaade({
    agoraProvider: Date.now,
    rascunhoTtlMs: 15 * 60000,
    capacidades: { identificarContatoReal: true, abrirChamadoReal: false },
    adaptadores: {
      identificarContato: async () => ({
        status: 'verificado',
        fonte: 'f1',
        cliente: 'J2A EMPRESA',
        solicitante: { id: '1', cduser: '1', cddepartment: '52', nome: 'Alessandro' },
      }),
    },
  });

  const ctx = { empresa: 1, canal: 'cn1', conversa: 'cv-num-1', contato: 'ct-1', fonte: 'f1', donoCanal: 'talk', responsavel: 'jaade', com_esta_aplicacao: true, responsavel_versao: 1 };
  const r1 = await orq.processarMensagem({ ...ctx, evento: 'e1', tipo: 'texto', texto: 'Meu relatório de saldo em estoque esta aparecendo zerado.' });
  assert.equal(r1.proximoPasso, 'apresentar_previa_para_confirmacao');
  assert.equal(r1.dadosConhecidos.sistema, 'TOTVS Protheus');
  assert.equal(r1.dadosConhecidos.ambiente, 'Producao');
});

test('fluxo completo ponta a ponta: menu IA Command "1" -> relato -> anexo (ate 3) -> resumo -> confirmacao "1"', async t => {
  process.env.SVC_DATA_CRYPTO_KEY = process.env.SVC_DATA_CRYPTO_KEY || Buffer.alloc(32, 7).toString('hex');
  const { OrquestradorJaade } = require('../backend/services/jaade-conversa/orquestrador');
  const contatos = require('../backend/services/jaade-talk-contatos');
  const fontesRepo = require('../backend/repositories/agente-local-repository');
  const db = getDB();
  const fonte = fontesRepo.criarFonte(1, { connectionKey: 'local', nome: 'SE', sistemaOrigem: 'softexpert', adapter: 'softexpert-sqlserver', ativo: true });
  db.prepare("INSERT OR IGNORE INTO jaade_talk_responsaveis VALUES (1, 'app1', 'can1', 'cv-e2e', 1, 'jaade')").run();
  const idMock = {
    status: 'verificado',
    fonte: fonte.id,
    cliente: 'J2A EMPRESA',
    solicitante: { id: '160', cduser: '160', iduser: '001', cddepartment: '52', nome: 'Alessandro Gomes' },
  };
  t.mock.method(contatos, 'identificar', async (arg) => {
    assert.equal(arg.telefone, '5565999875116');
    return idMock;
  });
  // 23/12: as chaves da Jaade nascem ligadas; este teste cobre o fluxo com elas desligadas (quem desligar na tela).
  { const store = require('../../IAHUB/backend/parametros/store'); const orig = store.valores;
    t.mock.method(store, 'valores', (e) => ({ ...orig.call(store, e), 'iatalk.jaade.maquina_v2': false, 'iatalk.jaade.dialogo_ia': false, 'iatalk.jaade.consulta': false })); }

  const enviadas = [];
  const { tratar } = criarConsumidor({
    OrquestradorJaade,
    registroLocal: true,
    resolver: async () => idMock,
    registrarDecisao: async () => true,
    entregar: async ({ texto }) => { enviadas.push(texto); return true; },
    encaminharHumano: async () => true,
    humanoDisponivel: () => true,
  });

  const msg = (ev, texto, midia = null) => tratar('mensagem.recebida', {
    empresa: 1, aplicacao: 'app1', canal: 'can1', conversa: 'cv-e2e', contato: 'cont-e2e',
    evento: ev, responsavel: 'jaade', donoCanal: 'talk', responsavel_versao: 1,
    tipo: midia ? 'imagem' : 'texto', texto, midia, instante: Date.now(),
  }, '5565999875116');

  // Passo 1: "1" vindo silenciosamente do menu do IA Command -> pergunta o sistema primeiro
  assert.equal(await msg('ev1', '1'), true);
  assert.match(enviadas.at(-1), /Em qual \*sistema\* isso aconteceu/);

  // Passo 2: escolhe "1" (TOTVS Protheus) -> pede o relato
  assert.equal(await msg('ev1b', '1'), true);
  assert.match(enviadas.at(-1), /pode me contar com suas palavras/i);

  // Passo 3: relato -> ja tem sistema + assume Producao e pede anexo (max 1)
  assert.equal(await msg('ev2', 'Atualmente quando vou acessar um relatorio do IREPORT esta abortando.'), true);
  assert.match(enviadas.at(-1), /máximo de 1 arquivo/);

  // Passo 4: envia 1 anexo -> ja conclui etapa de anexo e mostra o resumo direto
  assert.equal(await msg('ev3', '', { id: 'm1', nome: 'ERROR_CAIEIRA.LOG.txt', mime: 'text/plain' }), true);
  assert.match(enviadas.at(-1), /Anexo recebido: ERROR_CAIEIRA\.LOG\.txt/);
  assert.match(enviadas.at(-1), /\*Confira os dados para abertura do chamado:\*/);
  assert.match(enviadas.at(-1), /TOTVS Protheus/);
  assert.match(enviadas.at(-1), /Ambiente:\* Produção/);
  assert.match(enviadas.at(-1), /Anexo:\* ERROR_CAIEIRA\.LOG\.txt/);
  assert.match(enviadas.at(-1), /3 - \*Corrigir\*/);

  // Passo 5: responde "1" -> confirma abertura e gera protocolo
  assert.equal(await msg('ev4', '1'), true);
  assert.match(enviadas.at(-1), /Registrei sua solicitação!/);
  assert.match(enviadas.at(-1), /JA-00000001/);
});
