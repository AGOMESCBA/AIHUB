'use strict';

// Verifica a aplicação das rotinas recebidas na sessão, sem banco ou serviços externos.
const test = require('node:test');
const assert = require('node:assert/strict');
const { ROTINAS, rotinasDaSessao } = require('../backend/acesso/papeis');

test('usuário do IAHub recebe somente as rotinas do Talk liberadas na sessão', () => {
  const s = { papel: 'admin_empresa', administrador_plataforma: false,
    rotinas_hub: JSON.stringify([ROTINAS.mensagens, 'talk-desconhecida', 'outro-sistema']) };
  assert.deepEqual(rotinasDaSessao(s), [ROTINAS.mensagens]);
  assert.ok(!rotinasDaSessao(s).includes(ROTINAS.canais));
});

test('lista vazia ou inválida de rotinas do IAHub não herda permissões do papel', () => {
  for (const rotinas_hub of ['[]', 'invalido']) {
    assert.deepEqual(rotinasDaSessao({ papel: 'admin_empresa', rotinas_hub }), []);
  }
});

test('acesso fora do IAHub continua seguindo o papel existente', () => {
  assert.deepEqual(rotinasDaSessao({ papel: 'atendente', rotinas_hub: null }), [ROTINAS.atendimento]);
});
