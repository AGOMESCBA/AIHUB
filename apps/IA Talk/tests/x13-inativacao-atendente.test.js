'use strict';

// Cenários fictícios para o bloqueio de inativação enquanto houver atendimentos abertos.
const test = require('node:test');
const assert = require('node:assert/strict');
const { avaliar } = require('../backend/lib/inativacao-atendente');
const aberto = Object.freeze({ id: 'a1', empresaId: 'e1', responsavelId: 'u1', situacao: 'aberta' });
const base = Object.freeze({ empresaId: 'e1', usuarioId: 'u1', atendimentos: Object.freeze([aberto]) });

test('bloqueia enquanto houver atendimento aberto sob responsabilidade do usuário', () => {
  assert.deepEqual(avaliar(base), { permitida: false, pendentes: ['a1'] });
  assert.deepEqual(avaliar({ ...base, atendimentos: [aberto, { ...aberto, id: 'a2' }] }),
    { permitida: false, pendentes: ['a1', 'a2'] });
});

test('transferidos ou encerrados não bloqueiam; outros usuários e empresas não interferem', () => {
  const atendimentos = [{ ...aberto, responsavelId: 'u2' }, { ...aberto, id: 'a2', situacao: 'encerrada' },
    { ...aberto, id: 'a3', empresaId: 'e2' }, { ...aberto, id: 'a4', responsavelId: null }];
  assert.deepEqual(avaliar({ ...base, atendimentos }), { permitida: true, pendentes: [] });
});

test('dados inválidos e listas repetidas são recusados', () => {
  assert.throws(() => avaliar({ ...base, atendimentos: [aberto, aberto] }), TypeError);
  assert.throws(() => avaliar({ ...base, atendimentos: [{ ...aberto, situacao: 'desconhecida' }] }), TypeError);
  assert.throws(() => avaliar({ ...base, atendimentos: [{ ...aberto, responsavelId: undefined }] }), TypeError);
  assert.throws(() => avaliar({ ...base, atendimentos: undefined }), TypeError);
});
