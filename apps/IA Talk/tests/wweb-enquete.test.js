'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Poll } = require('../vendor/whatsapp-web.js');
const { ProvedorWweb, extrairEnquete } = require('../backend/provedores/wweb');

test('extrairEnquete reconhece perguntas de escolha e resumo de confirmação sem afetar textos comuns', () => {
  assert.equal(extrairEnquete('Boa tarde! Como posso ajudar você hoje?'), null);
  assert.equal(extrairEnquete('Registrei sua solicitação!\nProtocolo local JA-00000007'), null);

  const sis = extrairEnquete('Em qual *sistema* isso aconteceu?\n1 - TOTVS Protheus\n2 - SoftExpert');
  assert.deepEqual(sis, {
    antes: null,
    pergunta: 'Em qual sistema isso aconteceu?',
    opcoes: ['1 - TOTVS Protheus', '2 - SoftExpert'],
  });

  const amb = extrairEnquete('Qual é o *ambiente*?\n1 - Produção\n2 - Homologação (testes)');
  assert.deepEqual(amb, {
    antes: null,
    pergunta: 'Qual é o ambiente?',
    opcoes: ['1 - Produção', '2 - Homologação (testes)'],
  });

  const conf = extrairEnquete([
    '*Confira os dados para abertura do chamado:*',
    '• *Cliente:* J2A EMPRESA',
    '• *Solicitante:* Alessandro Gomes',
    '• *Sistema:* TOTVS Protheus',
    '• *Ambiente:* Produção',
    '• *Relato:* Notas de entrada',
    '_(Com sua confirmação, a solicitação entra na fila para abrir o chamado no SoftExpert)_',
    '',
    '1 - *Confirmar abertura*',
    '2 - *Cancelar*',
  ].join('\n'));
  assert.ok(conf);
  assert.match(conf.antes, /\*Confira os dados para abertura do chamado:\*/);
  assert.match(conf.antes, /J2A EMPRESA/);
  assert.equal(conf.pergunta, 'Confirma a abertura do chamado?');
  assert.deepEqual(conf.opcoes, ['1 - Confirmar abertura', '2 - Cancelar']);
});

test('ProvedorWweb envia resumo + Poll e converte vote_update em mensagem de texto para a automação', async () => {
  const enviadas = [];
  const prov = new ProvedorWweb({
    canal: { id: 'cn_1', provedor: 'wweb' },
    dirSessoes: '.',
    log: () => {},
  });
  prov._estado = 'conectado';
  prov.client = {
    getNumberId: async (tel) => ({ _serialized: `${tel}@c.us` }),
    getContactLidAndPhone: async () => [{ pn: '5565999875116@c.us' }],
    sendMessage: async (destino, conteudo) => {
      enviadas.push({ destino, conteudo });
      return { id: { _serialized: `msg_${enviadas.length}` } };
    },
  };

  // 1. Envia pergunta de sistema -> vira Poll
  await prov.enviar({
    id: 'm1',
    tipo: 'texto',
    destinatario: { tipo: 'telefone', valor: '5565999875116' },
    texto: 'Em qual *sistema* isso aconteceu?\n1 - TOTVS Protheus\n2 - SoftExpert',
  });
  assert.equal(enviadas.length, 1);
  assert.ok(enviadas[0].conteudo instanceof Poll);
  assert.equal(enviadas[0].conteudo.pollName, 'Em qual sistema isso aconteceu?');
  assert.deepEqual(enviadas[0].conteudo.pollOptions.map(o => o.name), ['1 - TOTVS Protheus', '2 - SoftExpert']);

  // 2. Envia confirmação longa -> envia texto do resumo + Poll de confirmação
  enviadas.length = 0;
  await prov.enviar({
    id: 'm2',
    tipo: 'texto',
    destinatario: { tipo: 'telefone', valor: '5565999875116' },
    texto: '*Confira os dados para abertura do chamado:*\n• *Cliente:* J2A EMPRESA\n• *Sistema:* TOTVS Protheus\n\n1 - *Confirmar abertura*\n2 - *Cancelar*',
  });
  assert.equal(enviadas.length, 2);
  assert.equal(typeof enviadas[0].conteudo, 'string');
  assert.match(enviadas[0].conteudo, /J2A EMPRESA/);
  assert.ok(enviadas[1].conteudo instanceof Poll);
  assert.deepEqual(enviadas[1].conteudo.pollOptions.map(o => o.name), ['1 - Confirmar abertura', '2 - Cancelar']);

  // 3. Simula voto do usuário (tanto @c.us quanto @lid) e desmarcação vazia
  const recebidas = [];
  prov.on('mensagem', (m) => recebidas.push(m));

  await prov._receberVoto({
    voter: '5565999875116@c.us',
    selectedOptions: [{ name: '1 - TOTVS Protheus', localId: 0 }],
    parentMessage: { id: { id: 'POLL1', _serialized: 'true_5565999875116@c.us_POLL1' }, fromMe: true },
    interractedAtTs: 1700000001000,
  });
  await prov._receberVoto({
    voter: '998877665544@lid',
    selectedOptions: [{ name: '2 - Cancelar', localId: 1 }],
    parentMessage: { id: { id: 'POLL2', _serialized: 'true_5565999875116@c.us_POLL2' }, fromMe: true },
    interractedAtTs: 1700000002000,
  });
  // Desmarcação (selectedOptions vazio) deve ser ignorada
  await prov._receberVoto({
    voter: '5565999875116@c.us',
    selectedOptions: [],
    parentMessage: { id: { id: 'POLL1' }, fromMe: true },
    interractedAtTs: 1700000003000,
  });

  assert.equal(recebidas.length, 2);
  assert.equal(recebidas[0].de.tipo, 'telefone');
  assert.equal(recebidas[0].de.valor, '5565999875116');
  assert.equal(recebidas[0].texto, '1');
  assert.equal(recebidas[1].de.tipo, 'telefone');
  assert.equal(recebidas[1].de.valor, '5565999875116');
  assert.equal(recebidas[1].texto, '2');
});
