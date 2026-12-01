'use strict';

// Adaptador WhatsApp Web (wweb.js) entregando a observação de grupo da prova da Fase 1, com cliente
// FALSO (EventEmitter): message, message_create, identificador integral do grupo e do autor.
// Por padrão nada muda. No fim, o encaixe proposto (adaptador → RegistroGrupos) num banco em memória.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { ProvedorWweb } = require('../backend/provedores/wweb');
const { abrirBanco } = require('../backend/database');
const { RegistroGrupos, aplicarEsquemaProva } = require('../backend/grupos/registro-grupo');

const G1 = '120363000000000001@g.us';
const AGORA = Math.floor(Date.now() / 1000);

function provedor(opcoes = {}) {
  const p = new ProvedorWweb({ canal: { id: 'cn_t', sessao_id: 's' }, dirSessoes: '.', ...opcoes });
  const avisos = [];
  p.log = (tipo, texto) => avisos.push([tipo, texto]);
  const vistas = [];
  const mensagens = [];
  p.on('observacao_grupo', (o) => vistas.push(o));
  p.on('mensagem', (m) => mensagens.push(m));
  const cliente = new EventEmitter();
  p._ligarObservacaoGrupos(cliente);
  return { p, cliente, vistas, mensagens, avisos };
}

const recebida = (extra = {}) => ({
  fromMe: false, from: G1, to: '5565900009999@c.us', author: '111122223333444@lid', type: 'chat', body: 'bom dia', timestamp: AGORA,
  id: { _serialized: `false_${G1}_AAAA0001_111122223333444@lid`, id: 'AAAA0001', remote: G1, participant: '111122223333444@lid' },
  getContact: async () => null, ...extra,
});
const propria = (extra = {}) => ({
  fromMe: true, from: '5565900009999@c.us', to: G1, type: 'chat', body: 'resposta', timestamp: AGORA,
  id: { _serialized: `true_${G1}_BBBB0001`, id: 'BBBB0001', remote: G1 }, ...extra,
});
const esperar = () => new Promise(r => setImmediate(r));

test('por padrão nada muda: nenhum ouvinte novo e nenhuma observação', async () => {
  const { p, cliente, vistas } = provedor();
  assert.equal(p.observarGrupos, false);
  assert.equal(cliente.listenerCount('message'), 0);
  assert.equal(cliente.listenerCount('message_create'), 0);
  await p._observarGrupo(recebida(), 'evento');
  assert.equal(vistas.length, 0);
  // Só true liga (nada de "sim", 1...).
  assert.equal(provedor({ observarGrupos: 'sim' }).p.observarGrupos, false);
});

test('ligado: recebida pelo message com grupo e autor completos', async () => {
  const { cliente, vistas } = provedor({ observarGrupos: true });
  cliente.emit('message', recebida());
  await esperar();
  assert.deepEqual(vistas, [{
    grupoRef: G1, idProvedor: `false_${G1}_AAAA0001_111122223333444@lid`, idFinal: 'AAAA0001', propria: false,
    autor: '111122223333444@lid', tipo: 'texto', texto: 'bom dia', em: new Date(AGORA * 1000).toISOString(), via: 'evento',
  }]);
});

test('ligado: própria só pelo message_create; recebida no message_create não duplica', async () => {
  const { cliente, vistas } = provedor({ observarGrupos: true });
  cliente.emit('message_create', propria());
  cliente.emit('message_create', recebida());   // a biblioteca também dispara para recebidas
  cliente.emit('message', propria());           // não acontece de verdade; se acontecer, ignora
  await esperar();
  assert.equal(vistas.length, 1);
  assert.deepEqual([vistas[0].propria, vistas[0].autor, vistas[0].via, vistas[0].grupoRef, vistas[0].idFinal], [true, null, 'criacao', G1, 'BBBB0001']);
});

test('ligado: autor só no participante (objeto), conversa individual e status ficam de fora', async () => {
  const { cliente, vistas } = provedor({ observarGrupos: true });
  cliente.emit('message', recebida({ author: undefined, id: { _serialized: `false_${G1}_CCCC0001_5565900001111@c.us`, id: 'CCCC0001', remote: { _serialized: G1 }, participant: { _serialized: '5565900001111@c.us' } } }));
  cliente.emit('message', recebida({ from: '5565900001111@c.us', id: { _serialized: 'false_5565900001111@c.us_X', id: 'DDDD0001', remote: '5565900001111@c.us' } }));
  cliente.emit('message', recebida({ isStatus: true }));
  cliente.emit('message', recebida({ type: 'e2e_notification' }));
  await esperar();
  assert.equal(vistas.length, 1);
  assert.deepEqual([vistas[0].autor, vistas[0].grupoRef], ['5565900001111@c.us', G1]);
});

test('ligado: id.remote divergente do from não é entregue (registra aviso sem conteúdo)', async () => {
  const { cliente, vistas, avisos } = provedor({ observarGrupos: true });
  cliente.emit('message', recebida({ id: { _serialized: 'x', id: 'EEEE0001', remote: '120363000000000002@g.us' } }));
  await esperar();
  assert.equal(vistas.length, 0);
  assert.equal(avisos.length, 1);
  assert.ok(!avisos[0][1].includes('bom dia'));
});

test('ligado: identificador ausente segue adiante como nulo (quem decide é a persistência)', async () => {
  const { cliente, vistas } = provedor({ observarGrupos: true });
  cliente.emit('message', recebida({ id: { remote: G1 } }));
  await esperar();
  assert.deepEqual([vistas[0].idProvedor, vistas[0].idFinal], [null, null]);
});

test('ligado: mensagem anterior ao ponto de controle não é entregue', async () => {
  const { p, cliente, vistas } = provedor({ observarGrupos: true });
  p._aceitarApos = AGORA + 10;
  cliente.emit('message', recebida());
  await esperar();
  assert.equal(vistas.length, 0);
});

test('o recebimento atual de grupo (_receber → "mensagem") continua igual com a opção ligada', async () => {
  for (const observarGrupos of [false, true]) {
    const { p, mensagens } = provedor({ observarGrupos });
    await p._receber(recebida());
    assert.equal(mensagens.length, 1);
    assert.deepEqual(mensagens[0].de, { tipo: 'grupo', valor: '120363000000000001', autor: '111122223333444' });
  }
});

test('encaixe proposto: observação do adaptador → persistência (só neste teste, nada ligado)', async () => {
  const db = abrirBanco({ arquivo: ':memory:' });
  aplicarEsquemaProva(db);
  const EM = new Date().toISOString();
  db.prepare('INSERT INTO empresas (id, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?)').run('emp_a', 'A', EM, EM);
  db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, provedor, estado_desde, sessao_id, criado_em, atualizado_em)
    VALUES ('cn_t', 'emp_a', 'T', 'wweb', ?, 's', ?, ?)`).run(EM, EM, EM);
  const reg = new RegistroGrupos({ db });
  const grupo = reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G1 });
  db.prepare("INSERT INTO conversa_canais (conversa_whatsapp_id, canal_id, participa, observa, primeira_vez_em, ultima_vez_em) VALUES (?, 'cn_t', 1, 1, ?, ?)").run(grupo.id, EM, EM);
  const { p, cliente } = provedor({ observarGrupos: true });
  const resultados = [];
  p.on('observacao_grupo', (o) => resultados.push(reg.registrar('cn_t', o).estado));
  cliente.emit('message', recebida());
  cliente.emit('message', recebida());           // mesma entrega duas vezes
  cliente.emit('message_create', propria());
  cliente.emit('message', recebida({ from: '120363000000000002@g.us', id: { _serialized: `false_120363000000000002@g.us_FFFF0001_1@lid`, id: 'FFFF0001', remote: '120363000000000002@g.us' } }));
  await esperar();
  assert.deepEqual(resultados, ['gravada', 'repetida', 'gravada', 'descartada']);
  assert.deepEqual(db.prepare('SELECT direcao, origem, autor_lid FROM conversa_mensagens ORDER BY direcao').all(),
    [{ direcao: 'entrada', origem: 'recebida', autor_lid: '111122223333444' }, { direcao: 'saida', origem: 'desconhecida', autor_lid: null }]);
});
