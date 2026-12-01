'use strict';

// Testa a comparação conservadora de observações fictícias, sem persistência.
const test = require('node:test');
const assert = require('node:assert/strict');
const { comparar } = require('../backend/lib/possiveis-duplicatas');

const amostra = (extra = {}) => ({ empresaId: 'empresa_a', grupoRef: 'grupo-teste@g.us', idFinal: 'ID_1', ...extra });

test('mesmo ID no mesmo grupo e empresa é apenas possível duplicata', () => {
  assert.equal(comparar(amostra(), amostra()), 'possivel_duplicata');
});

test('mesmo ID não atravessa isolamento de empresa ou de grupo', () => {
  assert.equal(comparar(amostra(), amostra({ empresaId: 'empresa_b' })), 'escopos_distintos');
  assert.equal(comparar(amostra(), amostra({ grupoRef: 'outro@g.us' })), 'escopos_distintos');
});

test('identificador ausente ou diferente não autoriza fundir ou descartar', () => {
  assert.equal(comparar(amostra(), amostra({ idFinal: null })), 'indeterminado');
  assert.equal(comparar(amostra(), amostra({ idFinal: 'ID_2' })), 'indeterminado');
});

test('não usa texto ou horário como prova e não altera as observações', () => {
  const a = Object.freeze(amostra({ texto: 'igual', em: '2026-01-01' }));
  const b = Object.freeze(amostra({ idFinal: 'ID_2', texto: 'igual', em: '2026-01-01' }));
  assert.equal(comparar(a, b), 'indeterminado');
});

test('recusa escopos ausentes e identificadores malformados', () => {
  assert.throws(() => comparar(amostra(), amostra({ empresaId: '' })), TypeError);
  assert.throws(() => comparar(amostra(), amostra({ grupoRef: ' grupo@g.us' })), TypeError);
  assert.throws(() => comparar(amostra(), amostra({ idFinal: ' ' })), TypeError);
});
