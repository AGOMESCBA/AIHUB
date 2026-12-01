'use strict';

// Testes da triagem pura de eventos recuperados, com IDs fictícios.
const test = require('node:test');
const assert = require('node:assert/strict');
const { selecionar, planejarLote } = require('../backend/lib/recuperacao-grupo');

test('grupo não autorizado não entrega posições para processamento', () => {
  assert.deepEqual(selecionar({ autorizado: false }), { processar: [], jaRegistrados: [] });
});

test('mensagem já persistida na mesma sessão não é processada duas vezes', () => {
  const eventos = [{ tipoEvento: 'mensagem', idProvedor: 'id_a' }, { tipoEvento: 'mensagem', idProvedor: 'id_b' }];
  assert.deepEqual(selecionar({ autorizado: true, eventos, idsPersistidos: ['id_a'] }), { processar: [1], jaRegistrados: [0] });
});

test('mensagem sem ID, eventos de alteração e mensagens próprias continuam processáveis', () => {
  const eventos = [{ tipoEvento: 'mensagem', idProvedor: null }, { tipoEvento: 'edicao', idProvedor: 'id_a' },
    { tipoEvento: 'mensagem', idProvedor: 'id_b', propria: true }];
  assert.deepEqual(selecionar({ autorizado: true, eventos, idsPersistidos: ['id_a'] }), { processar: [0, 1, 2], jaRegistrados: [] });
});

test('não considera a contagem de não lidas nem a ordem ou texto para descartar', () => {
  const eventos = [{ tipoEvento: 'mensagem', idProvedor: 'id_2', naoLidas: 0 }, { tipoEvento: 'mensagem', idProvedor: 'id_1', naoLidas: 0 }];
  assert.deepEqual(selecionar({ autorizado: true, eventos, idsPersistidos: [] }), { processar: [0, 1], jaRegistrados: [] });
});

test('entradas inválidas são rejeitadas sem alterar os dados', () => {
  const evento = Object.freeze({ tipoEvento: 'mensagem', idProvedor: 'id_a' });
  const eventos = Object.freeze([evento]);
  assert.deepEqual(selecionar({ autorizado: true, eventos, idsPersistidos: [] }), { processar: [0], jaRegistrados: [] });
  assert.throws(() => selecionar({ autorizado: 'sim', eventos, idsPersistidos: [] }), TypeError);
  assert.throws(() => selecionar({ autorizado: true, eventos, idsPersistidos: [''] }), TypeError);
  assert.deepEqual(selecionar({ autorizado: true, eventos: [{ idProvedor: ' ' }], idsPersistidos: [] }), { processar: [0], jaRegistrados: [] });
});

test('identificador malformado não interrompe o lote e nunca é considerado duplicata', () => {
  const eventos = [{ tipoEvento: 'mensagem', idProvedor: ' ' }, { tipoEvento: 'mensagem', idProvedor: ' ' },
    { tipoEvento: 'mensagem', idProvedor: 123 }, { tipoEvento: 'mensagem', idProvedor: 'ok' }];
  assert.deepEqual(planejarLote({ autorizado: true, eventos, idsPersistidos: ['ok'] }), {
    processar: [0, 1, 2], jaRegistrados: [3], repeticoes: [],
  });
});

test('item inválido segue para validação sem interromper os outros eventos', () => {
  const eventos = [null, 'inválido', [], { tipoEvento: 'mensagem', idProvedor: 'id_b' }];
  assert.deepEqual(planejarLote({ autorizado: true, eventos, idsPersistidos: [] }), {
    processar: [0, 1, 2, 3], jaRegistrados: [], repeticoes: [],
  });
});

test('repetições no lote são apenas sinalizadas até a gravação ser confirmada', () => {
  const eventos = [
    { tipoEvento: 'mensagem', idProvedor: 'id_a' },
    { tipoEvento: 'mensagem', idProvedor: 'id_a' },
    { tipoEvento: 'edicao', idProvedor: 'id_a' },
    { tipoEvento: 'mensagem', idProvedor: null },
    { tipoEvento: 'mensagem', idProvedor: 'id_b' },
    { tipoEvento: 'mensagem', idProvedor: 'id_b' },
  ];
  assert.deepEqual(planejarLote({ autorizado: true, eventos, idsPersistidos: [] }), {
    processar: [0, 1, 2, 3, 4, 5], jaRegistrados: [], repeticoes: [[0, 1], [4, 5]],
  });
  assert.deepEqual(planejarLote({ autorizado: true, eventos, idsPersistidos: ['id_a'] }), {
    processar: [2, 3, 4, 5], jaRegistrados: [0, 1], repeticoes: [[4, 5]],
  });
});

test('grupo não autorizado não expõe repetições do lote', () => {
  assert.deepEqual(planejarLote({ autorizado: false }), { processar: [], jaRegistrados: [], repeticoes: [] });
});
