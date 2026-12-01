'use strict';

// Testa a decisão isolada de estados de operações externas, sem rede ou banco.
const test = require('node:test');
const assert = require('node:assert/strict');
const { ESTADOS, proximoEstado } = require('../backend/lib/operacoes-externas');

test('operação aguarda chamado e só é confirmada após confirmação do envio', () => {
  let estado = 'aguardando_chamado';
  for (const evento of ['chamado_confirmado', 'iniciar_envio', 'confirmado']) estado = proximoEstado({ estado, evento });
  assert.equal(estado, 'confirmada');
  assert.throws(() => proximoEstado({ estado, evento: 'iniciar_envio' }), /não permitida/);
});

test('queda ou resultado desconhecido impede reenviar sem reconciliação', () => {
  for (const evento of ['interrupcao', 'resultado_desconhecido']) {
    const estado = proximoEstado({ estado: 'enviando', evento });
    assert.equal(estado, 'indeterminada');
    for (const tentativa of ['iniciar_envio', 'tentar_novamente', 'ausencia_confirmada', 'confirmado']) {
      assert.throws(() => proximoEstado({ estado, evento: tentativa }), /não permitida/);
    }
  }
});

test('reconciliação automática exige contrato validado e ausência conclusiva', () => {
  assert.throws(() => proximoEstado({ estado: 'indeterminada', evento: 'iniciar_reconciliacao' }), /não permitida/);
  const estado = proximoEstado({ estado: 'indeterminada', evento: 'iniciar_reconciliacao', reconciliacaoValidada: true });
  assert.equal(estado, 'reconciliando');
  assert.equal(proximoEstado({ estado, evento: 'inconclusiva' }), 'indeterminada');
  assert.throws(() => proximoEstado({ estado, evento: 'ausencia_confirmada' }), /não permitida/);
  assert.equal(proximoEstado({ estado, evento: 'ausencia_confirmada', reconciliacaoValidada: true }), 'pendente');
  assert.equal(proximoEstado({ estado, evento: 'registro_confirmado', reconciliacaoValidada: true }), 'confirmada');
});

test('revisão manual exige autorização e distingue registro existente de ausência', () => {
  for (const evento of ['manual_confirmar_existente', 'manual_confirmar_ausente']) {
    assert.throws(() => proximoEstado({ estado: 'indeterminada', evento }), /não permitida/);
  }
  assert.equal(proximoEstado({ estado: 'indeterminada', evento: 'manual_confirmar_existente', revisaoAutorizada: true }), 'resolvida_manual');
  assert.equal(proximoEstado({ estado: 'indeterminada', evento: 'manual_confirmar_ausente', revisaoAutorizada: true }), 'pendente');
});

test('recusa confirmada permite nova tentativa, mas confirmação não', () => {
  assert.equal(proximoEstado({ estado: 'enviando', evento: 'recusa_confirmada' }), 'falhou');
  assert.equal(proximoEstado({ estado: 'falhou', evento: 'tentar_novamente' }), 'pendente');
  assert.throws(() => proximoEstado({ estado: 'confirmada', evento: 'tentar_novamente' }), /não permitida/);
});

test('recusa estados, eventos e permissões inválidos sem alterar a entrada', () => {
  const entrada = Object.freeze({ estado: 'pendente', evento: 'iniciar_envio' });
  assert.equal(proximoEstado(entrada), 'enviando');
  assert.throws(() => proximoEstado({ estado: 'qualquer', evento: 'iniciar_envio' }), TypeError);
  assert.throws(() => proximoEstado({ estado: 'pendente', evento: '__proto__' }), /não permitida/);
  assert.throws(() => proximoEstado({ estado: 'indeterminada', evento: 'manual_confirmar_ausente', revisaoAutorizada: 'sim' }), TypeError);
  assert.ok(Object.isFrozen(ESTADOS));
});

test('cancelamento somente antes do envio ou após recusa confirmada', () => {
  for (const estado of ['aguardando_chamado', 'pendente', 'falhou']) {
    assert.equal(proximoEstado({ estado, evento: 'cancelar' }), 'cancelada');
  }
  for (const estado of ['enviando', 'indeterminada', 'reconciliando', 'confirmada', 'resolvida_manual', 'cancelada']) {
    assert.throws(() => proximoEstado({ estado, evento: 'cancelar' }), /não permitida/);
  }
  assert.throws(() => proximoEstado({ estado: 'cancelada', evento: 'iniciar_envio' }), /não permitida/);
});
