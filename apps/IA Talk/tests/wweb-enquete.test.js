'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ProvedorWweb } = require('../backend/provedores/wweb');

test('ProvedorWweb envia perguntas com opções numeradas como texto puro (sem Poll)', async () => {
  const enviadas = [];
  const prov = new ProvedorWweb({
    canal: { id: 'cn_1', provedor: 'wweb' },
    dirSessoes: '.',
    log: () => {},
  });
  prov._estado = 'conectado';
  prov.client = {
    getNumberId: async (tel) => ({ _serialized: `${tel}@c.us` }),
    sendMessage: async (destino, conteudo) => {
      enviadas.push({ destino, conteudo });
      return { id: { _serialized: `msg_${enviadas.length}` } };
    },
  };

  const perguntaSistema = 'Em qual *sistema* isso aconteceu?\n1 - TOTVS Protheus\n2 - SoftExpert';
  await prov.enviar({
    id: 'm1',
    tipo: 'texto',
    destinatario: { tipo: 'telefone', valor: '5565999875116' },
    texto: perguntaSistema,
  });

  const confirmacao = [
    '*Confira os dados para abertura do chamado:*',
    '• *Cliente:* J2A EMPRESA',
    '• *Sistema:* TOTVS Protheus',
    '',
    '1 - *Confirmar abertura*',
    '2 - *Cancelar*',
  ].join('\n');
  await prov.enviar({
    id: 'm2',
    tipo: 'texto',
    destinatario: { tipo: 'telefone', valor: '5565999875116' },
    texto: confirmacao,
  });

  assert.equal(enviadas.length, 2);
  assert.equal(enviadas[0].conteudo, perguntaSistema);
  assert.equal(enviadas[1].conteudo, confirmacao);
});
