'use strict';

// Valida cenários fictícios de configuração híbrida, sem banco ou rede.
const test = require('node:test');
const assert = require('node:assert/strict');
const { avaliar } = require('../backend/lib/configuracao-atuacao');
const institucional = Object.freeze({ id: 'n1', empresaId: 'e1', tipo: 'institucional', ativo: true, setores: Object.freeze(['s1']) });
const individual = Object.freeze({ id: 'n2', empresaId: 'e1', tipo: 'individual', ativo: true, titularId: 'u1' });
const base = Object.freeze({ empresaId: 'e1', usuarioId: 'u1', setores: Object.freeze(['s1']), canais: Object.freeze([]) });

test('aceita central, número próprio, ambos ou nenhuma atuação', () => {
  for (const canais of [[], [institucional], [individual], [institucional, individual]]) {
    assert.deepEqual(avaliar({ ...base, canais }), { valida: true, pendencias: [] });
  }
});

test('não permite operar canal institucional sem setor em comum ou de outra empresa', () => {
  const r = avaliar({ ...base, canais: [{ ...institucional, empresaId: 'e2', setores: ['s2'] }] });
  assert.deepEqual(r, { valida: false, pendencias: [{ canalId: 'n1', motivo: 'outra_empresa' }, { canalId: 'n1', motivo: 'sem_setor_em_comum' }] });
});

test('número individual de outro titular não vira número próprio; inativo é sinalizado', () => {
  assert.deepEqual(avaliar({ ...base, canais: [{ ...individual, titularId: 'u2', ativo: false }] }).pendencias,
    [{ canalId: 'n2', motivo: 'canal_inativo' }, { canalId: 'n2', motivo: 'titular_diferente' }]);
});

test('rejeita entradas incompletas, repetidas ou ambíguas sem alterar as entradas', () => {
  assert.throws(() => avaliar({ ...base, canais: [individual, individual] }), TypeError);
  assert.throws(() => avaliar({ ...base, canais: [{ ...institucional, setores: undefined }] }), TypeError);
  assert.throws(() => avaliar({ ...base, canais: [{ ...individual, titularId: null }] }), TypeError);
  assert.throws(() => avaliar({ ...base, setores: ['s1', 's1'] }), TypeError);
});
