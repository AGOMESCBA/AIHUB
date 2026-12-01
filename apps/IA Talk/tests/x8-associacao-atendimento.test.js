'use strict';

// Testa escolhas de atendimento sem banco, rede ou dados reais.
const test = require('node:test');
const assert = require('node:assert/strict');
const { avaliar } = require('../backend/lib/associacao-atendimento');

const atendimento = Object.freeze({ id: 'a1', empresaId: 'e1', conversaId: 'c1' });
const base = Object.freeze({ empresaId: 'e1', conversaId: 'c1', atendimentos: Object.freeze([atendimento]), registradoExternamente: false });

test('sem escolha explícita mantém pendente mesmo quando existe um único atendimento', () => {
  assert.deepEqual(avaliar(base), { estado: 'pendente' });
  assert.deepEqual(avaliar({ ...base, atendimentos: [] }), { estado: 'pendente' });
});

test('aceita escolha explícita apenas na empresa e conversa informadas', () => {
  assert.deepEqual(avaliar({ ...base, atendimentoEscolhidoId: 'a1' }),
    { estado: 'associar', atendimentoId: 'a1', divergenciaExterna: false });
  for (const alteracao of [{ empresaId: 'e2' }, { conversaId: 'c2' }, { atendimentoEscolhidoId: 'inexistente' }]) {
    assert.deepEqual(avaliar({ ...base, atendimentoEscolhidoId: 'a1', ...alteracao }), { estado: 'escolha_invalida' });
  }
});

test('correção após registro externo sinaliza divergência sem presumir exclusão', () => {
  assert.deepEqual(avaliar({ ...base, atendimentoEscolhidoId: 'a1', atendimentoAnteriorId: 'a2', registradoExternamente: true }),
    { estado: 'associar', atendimentoId: 'a1', divergenciaExterna: true });
  assert.deepEqual(avaliar({ ...base, atendimentoEscolhidoId: 'a1', atendimentoAnteriorId: 'a1', registradoExternamente: true }),
    { estado: 'inalterada', atendimentoId: 'a1' });
});

test('dados incompletos e atendimentos repetidos são recusados', () => {
  assert.throws(() => avaliar({ ...base, registradoExternamente: undefined }), TypeError);
  assert.throws(() => avaliar({ ...base, atendimentos: [atendimento, atendimento] }), TypeError);
  assert.throws(() => avaliar({ ...base, atendimentoEscolhidoId: ' a1' }), TypeError);
  assert.throws(() => avaliar({ ...base, atendimentos: [{ id: 'a1', empresaId: 'e1' }] }), TypeError);
  assert.throws(() => avaliar({ ...base, registradoExternamente: true, atendimentoEscolhidoId: 'a1' }), TypeError);
});
