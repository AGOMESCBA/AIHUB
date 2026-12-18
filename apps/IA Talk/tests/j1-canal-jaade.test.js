'use strict';

// Jaade · frente Claude — J2A Consultoria.
// J1: reconhecimento de consultor no remetente (atendimento/consultores.js). Banco em memória,
// sem WhatsApp, sem rede. Prova: consultor ativo da empresa é reconhecido; inativo, de outra
// empresa, sem telefone (@lid) ou ambíguo não é. A resposta nunca traz o telefone.

const test = require('node:test');
const assert = require('node:assert/strict');
const { abrirBanco } = require('../backend/database');
const { novoId, agora } = require('../backend/ids');
const { consultorDoRemetente } = require('../backend/atendimento/consultores');

const db = abrirBanco({ arquivo: ':memory:' });
const t = agora();

function empresa(nome) {
  const id = novoId('empresa');
  db.prepare('INSERT INTO empresas (id, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?)').run(id, nome, t, t);
  return id;
}
function usuario(nome, tel, { situacao = 'ativo' } = {}) {
  const id = novoId('usuario');
  db.prepare('INSERT INTO usuarios (id, nome, telefone, situacao, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(id, nome, tel, situacao, t, t);
  return id;
}
function membro(empresaId, usuarioId, { papel = 'atendente', situacao = 'ativo' } = {}) {
  db.prepare('INSERT INTO membros (id, empresa_id, usuario_id, papel, situacao, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(novoId('membro'), empresaId, usuarioId, papel, situacao, t, t);
}
const tel = (valor) => ({ tipo: 'telefone', valor });

// Dados sintéticos (números fictícios).
const E1 = empresa('Empresa Um');
const E2 = empresa('Empresa Dois');
const rafael = usuario('Rafael', '5565999990001');
membro(E1, rafael);
const inativo = usuario('Inativo', '5565999990002', { situacao: 'inativo' });
membro(E1, inativo);
const saiu = usuario('Saiu', '5565999990003');
membro(E1, saiu, { situacao: 'inativo' });
const daOutra = usuario('Da outra', '5565999990004');
membro(E2, daOutra, { papel: 'supervisor' });

test('consultor ativo da empresa é reconhecido, sem telefone na resposta', () => {
  const c = consultorDoRemetente(db, E1, tel('5565999990001'));
  assert.deepEqual(c, { usuario_id: rafael, nome: 'Rafael', papel: 'atendente' });
  assert.ok(!JSON.stringify(c).includes('999990001'));
});

test('nono dígito: o WhatsApp entrega sem o 9 e ainda assim reconhece', () => {
  assert.equal(consultorDoRemetente(db, E1, tel('556599990001'))?.usuario_id, rafael);
});

test('cliente (telefone sem usuário) não é consultor', () => {
  assert.equal(consultorDoRemetente(db, E1, tel('5565988887777')), null);
});

test('usuário inativo ou com vínculo inativo não é consultor', () => {
  assert.equal(consultorDoRemetente(db, E1, tel('5565999990002')), null);
  assert.equal(consultorDoRemetente(db, E1, tel('5565999990003')), null);
});

test('consultor de outra empresa não é reconhecido neste canal (isolamento)', () => {
  assert.equal(consultorDoRemetente(db, E1, tel('5565999990004')), null);
  assert.equal(consultorDoRemetente(db, E2, tel('5565999990004'))?.papel, 'supervisor');
  assert.equal(consultorDoRemetente(db, E2, tel('5565999990001')), null);
});

test('sem prova não reconhece: @lid, grupo, telefone inválido ou empresa ausente', () => {
  assert.equal(consultorDoRemetente(db, E1, { tipo: 'lid', valor: '5565999990001' }), null);
  assert.equal(consultorDoRemetente(db, E1, { tipo: 'grupo', valor: '5565999990001' }), null);
  assert.equal(consultorDoRemetente(db, E1, tel('123')), null);
  assert.equal(consultorDoRemetente(db, null, tel('5565999990001')), null);
  assert.equal(consultorDoRemetente(db, E1, undefined), null);
});

test('duas pessoas nas duas variantes do nono dígito: ambíguo, não reconhece', () => {
  const a = usuario('Variante A', '5565977770005');
  const b = usuario('Variante B', '556577770005');
  membro(E1, a);
  membro(E1, b);
  assert.equal(consultorDoRemetente(db, E1, tel('5565977770005')), null);
});
