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
