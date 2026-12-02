'use strict';

// Mensageria — biblioteca pura de modelos: sintaxe, variáveis obrigatórias/opcionais,
// linhas opcionais, valores inválidos e não expansão de marcadores vindos nos valores.

const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../backend/lib/modelos-mensagem');

const MODELO = m.validarModelo({
  codigo: 'aviso_geral',
  texto: '*Protocolo:* {{protocolo}}\n*Mensagem:* {{ mensagem }}\n*Retorno:* {{retorno}}\nObrigado.',
  variaveis: [
    { nome: 'protocolo', obrigatoria: true, exemplo: '36901' },
    { nome: 'mensagem', obrigatoria: true, exemplo: 'Atualizado.' },
    { nome: 'retorno' },
  ],
}, { exigirCodigo: true });

const campos = (fn) => { try { fn(); } catch (e) { assert.equal(e.codigo, 'requisicao_invalida'); return e.campos; } assert.fail('deveria recusar'); };

test('monta com todas as variáveis e remove a linha da opcional vazia', () => {
  assert.equal(m.montar(MODELO, { protocolo: '1', mensagem: 'Oi', retorno: 'Feito' }), '*Protocolo:* 1\n*Mensagem:* Oi\n*Retorno:* Feito\nObrigado.');
  assert.equal(m.montar(MODELO, { protocolo: 2, mensagem: 'Oi' }), '*Protocolo:* 2\n*Mensagem:* Oi\nObrigado.');
  assert.equal(m.montar(MODELO, { protocolo: '3', mensagem: 'Oi', retorno: '   ' }), '*Protocolo:* 3\n*Mensagem:* Oi\nObrigado.');
});

test('deixar_em_branco mantém a linha', () => {
  const md = m.validarModelo({ texto: 'A {{x}}\nB', variaveis: [{ nome: 'x', se_vazia: 'deixar_em_branco' }] });
  assert.equal(m.montar(md, {}), 'A \nB');
});

test('recusa obrigatória ausente, variável desconhecida, tipo e tamanho inválidos', () => {
  assert.deepEqual(Object.keys(campos(() => m.montar(MODELO, { mensagem: 'x' }))), ['variaveis.protocolo']);
  assert.ok(campos(() => m.montar(MODELO, { protocolo: '1', mensagem: 'x', outra: 'y' }))['variaveis.outra']);
  assert.ok(campos(() => m.montar(MODELO, { protocolo: { a: 1 }, mensagem: 'x' }))['variaveis.protocolo']);
  assert.ok(campos(() => m.montar(MODELO, { protocolo: '1', mensagem: 'x'.repeat(1025) }))['variaveis.mensagem']);
  assert.ok(campos(() => m.montar(MODELO, null)).variaveis);
});

test('valor com marcador não é expandido e caracteres de controle saem', () => {
  const t = m.montar(MODELO, { protocolo: '{{retorno}}', mensagem: 'a\u0000b\r\nc', retorno: 'R' });
  assert.equal(t, '*Protocolo:* {{retorno}}\n*Mensagem:* ab\nc\n*Retorno:* R\nObrigado.');
});

test('cadastro: marcador malformado, variável não declarada ou sobrando, nome e código inválidos', () => {
  assert.ok(campos(() => m.validarModelo({ texto: 'Oi {{nome', variaveis: [] })).texto);
  assert.ok(campos(() => m.validarModelo({ texto: 'Oi {{Nome}}', variaveis: [] })).texto);
  assert.ok(campos(() => m.validarModelo({ texto: 'Oi {{nome}}', variaveis: [] })).variaveis);
  assert.ok(campos(() => m.validarModelo({ texto: 'Oi', variaveis: [{ nome: 'x' }] })).variaveis);
  assert.ok(campos(() => m.validarModelo({ texto: 'Oi {{x}}', variaveis: [{ nome: 'x' }, { nome: 'x' }] })).variaveis);
  assert.ok(campos(() => m.validarModelo({ texto: 'Oi {{x}}', variaveis: [{ nome: 'x', se_vazia: 'apagar' }] })).variaveis);
  assert.ok(campos(() => m.validarModelo({ codigo: 'Aviso Geral', texto: 'Oi', variaveis: [] }, { exigirCodigo: true })).codigo);
  assert.ok(campos(() => m.validarModelo({ texto: '', variaveis: [] })).texto);
});

test('texto montado vazio ou longo demais é recusado; prévia usa os exemplos', () => {
  const soVar = m.validarModelo({ texto: '{{x}}', variaveis: [{ nome: 'x' }] });
  assert.ok(campos(() => m.montar(soVar, {})).variaveis);
  const longo = m.validarModelo({ texto: `${'a'.repeat(4000)}{{x}}`, variaveis: [{ nome: 'x' }] });
  assert.ok(campos(() => m.montar(longo, { x: 'b'.repeat(200) })).variaveis);
  assert.equal(m.previa(MODELO, { retorno: 'Ok' }), '*Protocolo:* 36901\n*Mensagem:* Atualizado.\n*Retorno:* Ok\nObrigado.');
});
