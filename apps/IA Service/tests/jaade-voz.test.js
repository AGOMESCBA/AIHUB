'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { textoFalado } = require('../backend/services/jaade-voz');

test('resposta falada curta vira a mesma resposta digitada', () => {
  for (const [fala, esperado] of [['Um.', '1'], ['Opção dois.', '2'], ['Número três', '3'], ['O primeiro.', '1'], ['2.', '2'],
    ['Protheus.', 'Protheus'], ['Proteus.', 'Protheus'], ['TOTVS Protheus.', 'Protheus'], ['É no Protheus.', 'Protheus'], ['Soft Expert.', 'SoftExpert'],
    ['Sim.', 'Sim'], ['Não.', 'Não'], ['Pode confirmar.', 'confirmar'], ['Sim, confirmo.', 'confirmar'], ['Cancelar.', 'cancelar'],
    ['Caieira.', 'Caieira'], ['Elson Silva.', 'Elson Silva']]) assert.equal(textoFalado(fala), esperado, fala);
});

test('relato, nomes e códigos falados não são alterados', () => {
  for (const fala of ['O relatório de vendas aborta quando clico em imprimir.', 'Um cliente não consegue emitir nota', 'Dois irmãos', 'Protheus travando na nota',
    'Não consigo confirmar o pedido', 'Quero cancelar a nota fiscal']) assert.equal(textoFalado(fala), fala);
  const longo = 'Hoje meu fonte está com problema. '.repeat(5).trim();
  assert.equal(textoFalado(longo), longo);
  assert.equal(textoFalado(null), '');
});
