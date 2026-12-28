'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { textoFalado, nomeFalado } = require('../backend/services/jaade-voz');
const { confirmaAbertura } = require('../../../packages/frases-chamado');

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

test('"Um" transcrito como "Hum." vale 1', () => { for (const f of ['Hum.', 'hum', 'Opção hum']) assert.equal(textoFalado(f), '1', f); });

test('escolha, sistema e cancelamento em fala natural', () => {
  for (const [fala, esperado] of [['A primeira opção.', '1'], ['Quero a opção dois.', '2'], ['É a três.', '3'], ['Pode ser a segunda, por favor.', '2'],
    ['Foi no Protheus.', 'Protheus'], ['No sistema Protheus.', 'Protheus'], ['Pro teus.', 'Protheus'], ['É no SoftExpert.', 'SoftExpert'], ['Quero cancelar.', 'cancelar']]) assert.equal(textoFalado(fala), esperado, fala);
});

test('nome de cliente ou usuário falado', () => {
  for (const [fala, esperado] of [['O cliente é a Caieira.', 'Caieira'], ['Para a Caieira.', 'Caieira'], ['É para o cliente Caieira', 'Caieira'], ['O usuário é o Elson Silva.', 'Elson Silva'],
    ['Jota dois a.', 'J2A'], ['J 2 A', 'J2A'], ['Para a J dois A.', 'J2A'], ['J2A Consultoria', 'J2A Consultoria'], ['Elson', 'Elson'], ['Ana Paula', 'Ana Paula'], ['Paraná Sementes', 'Paraná Sementes'],
    ['Empresarial Sul', 'Empresarial Sul'], ['Procópio', 'Procópio'], ['Clientela', 'Clientela']]) assert.equal(nomeFalado(fala), esperado, fala);
});

test('confirmação falada: aceita o sim natural e nunca o que tem ressalva', () => {
  for (const f of ['Sim.', 'Sim, pode abrir o chamado.', 'Pode abrir.', 'Está certo.', 'Tá certo, pode abrir.', 'Isso mesmo.', 'Pode confirmar, por favor.', 'Tudo certo.']) assert.ok(confirmaAbertura(f), f);
  for (const f of ['Não.', 'Não pode abrir.', 'Sim, mas o sistema está errado', 'Está errado', 'Pode cancelar', 'Quero abrir um chamado', 'Abrir outro chamado', 'Pode abrir depois', 'Certo, só que falta o erro']) assert.ok(!confirmaAbertura(f), f);
});
