'use strict';

// Jaade · frente Claude — J2A Consultoria.
// J9 (prioridade de 17/12): transferência em lote igual à individual para a Jaade —
//   - a versão da atribuição sobe uma vez por conversa (também na ida e volta);
//   - aviso de mudança de responsável: mesmas aplicações avisadas que na individual (pessoa → pessoa:
//     nenhuma; a transferência em aberto da automação é fechada);
//   - respostas antigas interrompidas: resposta e encaminhamento pendentes do responsável anterior
//     (intermediação, simulada) são descartados na saída, com registro no histórico;
//   - intermediação (desligada por padrão): com ela ligada, o novo responsável recebe o início.
// Banco em memória, canal falso, dados fictícios.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { novoId, agora } = require('../backend/ids');
const { Atendimento } = require('../backend/atendimento/servico');
const { Despachante } = require('../backend/mensagens/despachante');
const intermediacao = require('../backend/atendimento/intermediacao');

cifra.definirChaveParaTeste(crypto.randomBytes(32));

const TEL = { rafael: '5565999990001', carla: '5565999990002', a: '5565988880001', b: '5565988880002' };
let db; let atendimento; let despachante; const ids = {};
const envios = [];
let seq = 0;

const msg = (de, texto) => ({ id_provedor: `false_${de}@c.us_IN${++seq}`, id_decisao: `IN${seq}`, de: { tipo: 'telefone', valor: de }, tipo: 'texto', texto, nome: null, em: agora() });
const supervisao = () => ({ empresaId: ids.e1, usuarioId: ids.gestor, veTudo: true, rotinas: [] });
const acesso = (quem) => ({ empresaId: ids.e1, usuarioId: ids[quem], veTudo: false, rotinas: [] });
const conversaDe = (tel) => db.prepare(`SELECT cv.* FROM conversas cv JOIN contatos c ON c.id = cv.contato_id WHERE c.telefone = ? AND cv.situacao = 'aberta'`).get(tel);
const para = (tel) => envios.filter(e => e.para === tel);
const curto = (cv) => intermediacao.curto(cv.protocolo);
const lote = (de, paraQuem, conversas) => atendimento.transferirLote(supervisao(), ids[de], { destino_id: ids[paraQuem], conversa_ids: conversas.map(c => c.id) });
async function despachar() {
  for (let i = 0; i < 60; i++) {
    if (!db.prepare("SELECT 1 FROM mensagens WHERE canal_id = ? AND estado IN ('aceita', 'aguardando')").get(ids.canal)) return;
    await despachante._cuidarDoCanal(db.prepare('SELECT * FROM canais WHERE id = ?').get(ids.canal));
  }
}
const receber = async (m) => { const r = await atendimento.receber(ids.canal, m); await despachar(); return r; };
function intermediacaoNoSuporte(ligada) {
  const s = db.prepare('SELECT versao FROM setores WHERE id = ?').get(ids.suporte);
  atendimento.atualizarSetor(supervisao(), ids.suporte, { versao: s.versao, distribuicao: { intermediacao_whatsapp: ligada } });
}

test.before(async () => {
  db = abrirBanco({ arquivo: ':memory:' });
  const t = agora();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ids.e1 = novoId('empresa');
  ins("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'J2A', 'j2a', ?, ?)", ids.e1, t, t);
  ids.suporte = novoId('setor');
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'suporte', 'Suporte', ?, ?)", ids.suporte, ids.e1, t, t);
  ids.canal = novoId('canal');
  ins(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em,
      envio_modo, recebimento_modo, numeros_teste, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES (?, ?, 'J2A', '5565900000000', 'wweb', 'conectado', ?, 1, 's1', ?, ?, 'teste', 'todos', ?, 'atendimento', ?, ?)`,
  ids.canal, ids.e1, t, t, t, JSON.stringify(Object.values(TEL)), ids.e1, ids.suporte);
  for (const [k, nome, tel] of [['rafael', 'Rafael Souza', TEL.rafael], ['carla', 'Carla Lima', TEL.carla], ['gestor', 'Gestão', '5565999990009']]) {
    ids[k] = novoId('usuario');
    ins('INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?)', ids[k], nome, tel, t, t);
    ins("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, 'atendente', ?, ?)", novoId('membro'), ids.e1, ids[k], t, t);
    ins('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)', ids.suporte, ids[k]);
  }
  const supervisorFalso = { filhos: new Map([[ids.canal, {}]]), enviar: async (_c, env) => {
    const id_final = `OUT${++seq}`;
    envios.push({ para: env.destinatario.valor, texto: env.texto, id_final });
    return { ok: true, id_provedor: `true_${env.destinatario.valor}@c.us_${id_final}` };
  } };
  despachante = new Despachante({ db, supervisor: supervisorFalso, intervaloMinimoMs: 0, variacaoMs: 0, esperas: [10] });
  atendimento = new Atendimento({ db, despachante: { acordar() {} }, aoAviso: () => {} });
  despachante.conferirIntermediacao = (m, meta) => atendimento.conferirSaidaIntermediacao(m, meta);
  despachante.aoDescarteIntermediacao = (m, meta, motivo) => atendimento.aoDescarteIntermediacao(m, meta, motivo);
  await receber(msg(TEL.a, 'Cliente A'));
  await receber(msg(TEL.b, 'Cliente B'));
  atendimento.assumir(acesso('rafael'), conversaDe(TEL.a).id);
  atendimento.assumir(acesso('rafael'), conversaDe(TEL.b).id);
  await despachar();
});

test('lote sobe a versão uma vez por conversa, registra o evento e avisa as mesmas aplicações que a individual', async () => {
  const a = conversaDe(TEL.a); const b = conversaDe(TEL.b);
  const eventosAntes = db.prepare('SELECT COUNT(*) AS n FROM webhook_eventos').get().n;
  lote('rafael', 'carla', [a, b]);
  const a2 = conversaDe(TEL.a); const b2 = conversaDe(TEL.b);
  assert.equal(a2.responsavel_id, ids.carla);
  assert.equal(a2.responsavel_versao, a.responsavel_versao + 1);
  assert.equal(b2.responsavel_versao, b.responsavel_versao + 1);
  assert.ok(db.prepare("SELECT 1 FROM conversa_itens WHERE conversa_id = ? AND categoria = 'evento' AND texto LIKE '%em lote%'").get(a.id));
  // Pessoa → pessoa: nenhuma aplicação envolvida (igual à transferência individual).
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM webhook_eventos').get().n, eventosAntes);
  atendimento.transferir(acesso('carla'), a.id, { setor_id: ids.suporte, responsavel_id: ids.rafael });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM webhook_eventos').get().n, eventosAntes, 'individual também não avisa');
  assert.equal(conversaDe(TEL.a).responsavel_versao, a2.responsavel_versao + 1);
  lote('carla', 'rafael', [b2]); // volta tudo ao Rafael para os próximos casos
});

test('lote sem intermediação: nada vai ao WhatsApp de ninguém (desligada por padrão)', async () => {
  envios.length = 0;
  lote('rafael', 'carla', [conversaDe(TEL.a)]);
  await despachar();
  assert.equal(envios.length, 0);
  lote('carla', 'rafael', [conversaDe(TEL.a)]);
});

test('respostas antigas interrompidas: resposta e encaminhamento pendentes do anterior não saem depois do lote', async () => {
  intermediacaoNoSuporte(true);
  const a = conversaDe(TEL.a);
  await atendimento.receber(ids.canal, msg(TEL.rafael, `#${curto(a)} Resposta antes do lote`)); // resposta do Rafael na fila
  await atendimento.receber(ids.canal, msg(TEL.a, 'Mensagem do cliente antes do lote'));        // encaminhamento ao Rafael na fila
  lote('rafael', 'carla', [a]);
  envios.length = 0;
  await despachar();
  assert.equal(para(TEL.a).length, 0, 'a resposta antiga não chegou ao cliente');
  assert.ok(!para(TEL.rafael).some(e => /antes do lote/.test(e.texto)), 'o encaminhamento ao antigo não saiu');
  assert.ok(para(TEL.carla).some(e => e.texto.includes(`atendimento #${curto(a)}`)), 'Carla recebe o início, como na individual');
  assert.ok(para(TEL.carla).some(e => /antes do lote/.test(e.texto)), 'e as últimas mensagens do cliente');
  assert.ok(db.prepare("SELECT 1 FROM conversa_itens WHERE conversa_id = ? AND categoria = 'evento' AND texto LIKE '%não foi enviada ao cliente%'").get(a.id));
});

test('ida e volta em lote ao mesmo consultor: a resposta antiga continua descartada', async () => {
  const a = conversaDe(TEL.a);
  lote('carla', 'rafael', [a]);
  await despachar();
  await atendimento.receber(ids.canal, msg(TEL.rafael, `#${curto(a)} Resposta de antes da ida e volta em lote`));
  lote('rafael', 'carla', [conversaDe(TEL.a)]);
  lote('carla', 'rafael', [conversaDe(TEL.a)]);
  envios.length = 0;
  await despachar();
  assert.equal(para(TEL.a).length, 0);
  assert.equal(db.prepare("SELECT estado FROM mensagens WHERE conteudo LIKE '%ida e volta em lote%'").get().estado, 'cancelada');
  intermediacaoNoSuporte(false);
});
