'use strict';

// Validação isolada dos limites atuais do adaptador WhatsApp com eventos fictícios.
// Não inicia navegador, conecta sessões ou envia mensagens externas.
const test = require('node:test');
const assert = require('node:assert/strict');
const { ProvedorWweb } = require('../backend/provedores/wweb');

// Cria um adaptador sem inicializar o provedor nem tocar em uma sessão real.
function provedor() {
  return new ProvedorWweb({ canal: { id: 'canal_teste', sessao_id: 'sessao_teste' }, dirSessoes: '.' });
}

// Monta um evento fictício com os campos consumidos por _receber.
function mensagem(alteracoes = {}) {
  return { from: '120000000000000001@g.us', author: '5511999990001@c.us', type: 'chat', body: 'Mensagem de teste',
    timestamp: 1700000000, id: { id: 'ID_TESTE', _serialized: 'false_grupo_ID_TESTE' }, ...alteracoes };
}

test('grupo: adaptador identifica grupo e autor e preserva o identificador recebido', async () => {
  const p = provedor();
  const recebidas = [];
  p.on('mensagem', m => recebidas.push(m));
  await p._receber(mensagem());
  assert.equal(recebidas.length, 1);
  assert.equal(recebidas[0].de.tipo, 'grupo');
  assert.equal(recebidas[0].de.valor, '120000000000000001');
  assert.equal(recebidas[0].de.autor, '5511999990001');
  assert.equal(recebidas[0].id_provedor, 'false_grupo_ID_TESTE');
  assert.equal(recebidas[0].id_decisao, 'ID_TESTE');
});

test('grupo: autor LID perde o sufixo no adaptador atual e exige tratamento antes de identificá-lo', async () => {
  const p = provedor();
  const recebidas = [];
  p.on('mensagem', m => recebidas.push(m));
  await p._receber(mensagem({ author: '12345678901234@lid' }));
  assert.equal(recebidas.length, 1);
  assert.equal(recebidas[0].de.autor, '12345678901234');
  assert.equal(recebidas[0].de.autor.includes('@lid'), false);
});

test('mesma sessão descarta evento repetido, mas sessões independentes não o deduplicam', async () => {
  const a = provedor();
  const b = provedor();
  const eventos = [];
  a.on('mensagem', m => eventos.push(['a', m.id_provedor]));
  b.on('mensagem', m => eventos.push(['b', m.id_provedor]));
  await a._receber(mensagem());
  await a._receber(mensagem());
  await b._receber(mensagem());
  assert.deepEqual(eventos, [['a', 'false_grupo_ID_TESTE'], ['b', 'false_grupo_ID_TESTE']]);
});

test('sessões preservam id final igual mesmo com identificadores completos diferentes', async () => {
  const a = provedor();
  const b = provedor();
  const eventos = [];
  a.on('mensagem', m => eventos.push(m));
  b.on('mensagem', m => eventos.push(m));
  await a._receber(mensagem({ id: { id: 'ID_TESTE', _serialized: 'grupo_autor_cus_ID_TESTE' } }));
  await b._receber(mensagem({ id: { id: 'ID_TESTE', _serialized: 'grupo_autor_lid_ID_TESTE' } }));
  assert.equal(eventos.length, 2);
  assert.notEqual(eventos[0].id_provedor, eventos[1].id_provedor);
  assert.equal(eventos[0].id_decisao, eventos[1].id_decisao);
});

test('mensagem enviada pelo próprio número é ignorada pelo adaptador atual', async () => {
  const p = provedor();
  const recebidas = [];
  p.on('mensagem', m => recebidas.push(m));
  await p._receber(mensagem({ fromMe: true }));
  assert.equal(recebidas.length, 0);
});

test('anexo de grupo não é baixado no fluxo atual', async () => {
  const p = provedor();
  const recebidas = [];
  let baixou = false;
  p.on('mensagem', m => recebidas.push(m));
  await p._receber(mensagem({ type: 'document', hasMedia: true, downloadMedia: async () => { baixou = true; } }));
  assert.equal(baixou, false);
  assert.equal(recebidas.length, 1);
  assert.equal(recebidas[0].arquivo, undefined);
});

test('envio para grupo usa o cliente associado ao canal escolhido', async () => {
  const a = provedor();
  const b = provedor();
  const envios = [];
  for (const [p, canal] of [[a, 'a'], [b, 'b']]) {
    p._estado = 'conectado';
    p.client = { sendMessage: async (destino, texto) => {
      envios.push({ canal, destino, texto });
      return { id: { _serialized: `envio_${canal}` } };
    } };
  }
  const resultado = await b.enviar({ destinatario: { tipo: 'grupo', valor: '120000000000000001@g.us' }, tipo: 'texto', texto: 'Teste' });
  assert.equal(resultado.id_provedor, 'envio_b');
  assert.deepEqual(envios, [{ canal: 'b', destino: '120000000000000001@g.us', texto: 'Teste' }]);
});
