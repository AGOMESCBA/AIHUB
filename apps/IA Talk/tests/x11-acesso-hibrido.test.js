'use strict';

// Exercita os modos institucionais e individuais com fatos fictícios.
const test = require('node:test');
const assert = require('node:assert/strict');
const { permitir } = require('../backend/lib/acesso-hibrido');
const base = Object.freeze({ tipo: 'institucional', acao: 'ver', mesmaEmpresa: true, usuarioAtivo: true,
  membroEmpresa: true, canalVinculado: true, setorCanal: true, membroSetor: true, responsavel: false,
  possuiOutroResponsavel: false, emTriagem: false, supervisiona: false, autorizacaoVer: false, autorizacaoEnviar: false });

test('atendente atua pelo número institucional do seu setor sem número próprio', () => {
  assert.equal(permitir(base), true);
  assert.equal(permitir({ ...base, acao: 'enviar' }), true);
  assert.equal(permitir({ ...base, membroSetor: false }), false);
  assert.equal(permitir({ ...base, acao: 'enviar', setorCanal: false }), false);
});

test('institucional respeita responsável, triagem e supervisão para leitura', () => {
  assert.equal(permitir({ ...base, membroSetor: false, responsavel: true }), true);
  assert.equal(permitir({ ...base, acao: 'enviar', possuiOutroResponsavel: true }), false);
  assert.equal(permitir({ ...base, emTriagem: true }), false);
  assert.equal(permitir({ ...base, emTriagem: true, supervisiona: true }), true);
  assert.equal(permitir({ ...base, acao: 'enviar', emTriagem: true, supervisiona: true }), false);
});

test('número individual exige acesso explícito, inclusive para quem supervisiona', () => {
  const pessoal = { ...base, tipo: 'individual', supervisiona: true };
  assert.equal(permitir(pessoal), false);
  assert.equal(permitir({ ...pessoal, autorizacaoVer: true }), true);
  assert.equal(permitir({ ...pessoal, acao: 'enviar', autorizacaoEnviar: true }), false);
  assert.equal(permitir({ ...pessoal, acao: 'enviar', autorizacaoVer: true, autorizacaoEnviar: true }), true);
  assert.equal(permitir({ ...pessoal, acao: 'enviar', autorizacaoVer: true, autorizacaoEnviar: true, possuiOutroResponsavel: true }), false);
});

test('ambos os modos recusam outra empresa, usuário inativo e vínculo revogado', () => {
  for (const tipo of ['institucional', 'individual']) {
    for (const campo of ['mesmaEmpresa', 'usuarioAtivo', 'membroEmpresa', 'canalVinculado']) {
      assert.equal(permitir({ ...base, tipo, autorizacaoVer: true, [campo]: false }), false);
    }
  }
  assert.throws(() => permitir({ ...base, usuarioAtivo: undefined }), TypeError);
  assert.throws(() => permitir({ ...base, responsavel: true, possuiOutroResponsavel: true }), TypeError);
});
