'use strict';

// Exercita o planejamento atômico da transferência com dados fictícios.
const test = require('node:test');
const assert = require('node:assert/strict');
const { planejar } = require('../backend/lib/transferencia-lote');

const item = Object.freeze({ id: 'a1', empresaId: 'e1', responsavelId: 'u1', aberta: true,
  destinoAtivo: true, destinoNoSetor: true, podeContinuar: true });
const base = Object.freeze({ empresaId: 'e1', origemId: 'u1', destinoId: 'u2', itens: Object.freeze([item]) });

test('planeja todos os atendimentos válidos para outro responsável', () => {
  assert.deepEqual(planejar({ ...base, itens: [item, { ...item, id: 'a2' }] }), {
    permitida: true, transferencias: [{ atendimentoId: 'a1', destinoId: 'u2' }, { atendimentoId: 'a2', destinoId: 'u2' }], pendencias: [],
  });
});

test('uma pendência bloqueia o lote inteiro e identifica o motivo', () => {
  assert.deepEqual(planejar({ ...base, itens: [item, { ...item, id: 'a2', podeContinuar: false, destinoNoSetor: false }] }), {
    permitida: false, transferencias: [], pendencias: [{ atendimentoId: 'a2', motivos: ['destino_fora_do_setor', 'sem_meio_autorizado'] }],
  });
});

test('recusa atendimentos de outra empresa, outro responsável, fechados ou destino inativo', () => {
  for (const [mudanca, motivo] of [[{ empresaId: 'e2' }, 'empresa_diferente'], [{ responsavelId: 'u3' }, 'responsavel_diferente'],
    [{ aberta: false }, 'atendimento_nao_aberto'], [{ destinoAtivo: false }, 'destino_inativo']]) {
    assert.deepEqual(planejar({ ...base, itens: [{ ...item, ...mudanca }] }).pendencias[0].motivos, [motivo]);
  }
});

test('rejeita dados ambíguos sem alterar a entrada', () => {
  assert.equal(planejar(base).permitida, true);
  assert.throws(() => planejar({ ...base, destinoId: 'u1' }), TypeError);
  assert.throws(() => planejar({ ...base, itens: [item, item] }), TypeError);
  assert.throws(() => planejar({ ...base, itens: [{ ...item, podeContinuar: undefined }] }), TypeError);
  assert.throws(() => planejar({ ...base, itens: [] }), TypeError);
});
