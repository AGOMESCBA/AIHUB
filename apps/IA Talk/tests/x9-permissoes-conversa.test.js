'use strict';

// Verifica a proposta isolada de acesso por número, com identidades fictícias.
const test = require('node:test');
const assert = require('node:assert/strict');
const { permitir } = require('../backend/lib/permissoes-conversa');

const acesso = Object.freeze({ empresaId: 'e1', usuarioId: 'u1', canalId: 'n1', ativa: true,
  empresaVinculada: true, podeVer: true, podeEnviar: false });
const base = Object.freeze({ empresaId: 'e1', usuarioId: 'u1', usuarioAtivo: true, acao: 'ver',
  conversa: Object.freeze({ empresaId: 'e1', tipo: 'grupo', canaisParticipantes: Object.freeze(['n1', 'n2']) }),
  autorizacoes: Object.freeze([acesso]) });

test('enviar exige ver e enviar pelo mesmo número escolhido', () => {
  assert.equal(permitir(base), true);
  assert.equal(permitir({ ...base, acao: 'enviar', canalId: 'n1' }), false);
  const envio = { ...acesso, podeVer: true, podeEnviar: true };
  assert.equal(permitir({ ...base, acao: 'enviar', canalId: 'n1', autorizacoes: [envio] }), true);
  assert.equal(permitir({ ...base, acao: 'enviar', canalId: 'n1', autorizacoes: [{ ...envio, podeVer: false }] }), false);
  assert.equal(permitir({ ...base, acao: 'enviar', canalId: 'n2', autorizacoes: [envio] }), false);
  assert.equal(permitir({ ...base, acao: 'enviar', canalId: 'n3', autorizacoes: [{ ...envio, canalId: 'n3' }] }), false);
});

test('empresa, usuário, vínculo, autorização e participação são obrigatórios', () => {
  assert.equal(permitir({ ...base, empresaId: 'e2' }), false);
  assert.equal(permitir({ ...base, usuarioId: 'u2' }), false);
  assert.equal(permitir({ ...base, usuarioAtivo: false }), false);
  assert.equal(permitir({ ...base, autorizacoes: [{ ...acesso, ativa: false }] }), false);
  assert.equal(permitir({ ...base, autorizacoes: [{ ...acesso, empresaVinculada: false }] }), false);
  assert.equal(permitir({ ...base, conversa: { ...base.conversa, canaisParticipantes: ['n2'] } }), false);
  assert.equal(permitir({ ...base, papel: 'administrador', autorizacoes: [] }), false);
});

test('conversa individual depende do canal correto e não do papel administrativo', () => {
  const individual = { ...base, conversa: { empresaId: 'e1', tipo: 'individual', canalId: 'n1' } };
  assert.equal(permitir(individual), true);
  assert.equal(permitir({ ...individual, conversa: { ...individual.conversa, canalId: 'n2' } }), false);
  assert.equal(permitir({ ...individual, acao: 'enviar', canalId: 'n2' }), false);
});

test('dados incompletos são recusados e entradas congeladas não são alteradas', () => {
  assert.equal(permitir(base), true);
  assert.throws(() => permitir({ ...base, usuarioAtivo: 'sim' }), TypeError);
  assert.throws(() => permitir({ ...base, autorizacoes: [{ ...acesso, ativa: undefined }] }), TypeError);
  assert.throws(() => permitir({ ...base, acao: 'enviar' }), TypeError);
  assert.throws(() => permitir({ ...base, conversa: { empresaId: 'e1', tipo: 'grupo' } }), TypeError);
});
