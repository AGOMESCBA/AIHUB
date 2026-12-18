'use strict';

// Jaade · frente Claude — J2A Consultoria.
// J7 (F07, quinta auditoria do Codex): regressões C7.1 a C7.5 da intermediação pelo WhatsApp do consultor.
// C7.1 aviso de início/transferência citado nunca vai ao cliente; C7.2 marcador malformado ou divergente
// bloqueia antes da citação; C7.3 política/empresa/canal conferidos na saída; C7.4 resposta pendente do
// consultor descartada se a atribuição mudou (também ida e volta), com registro no histórico e portal
// preservado; C7.5 destino atual, vínculo e situação conferidos antes de cada envio ao consultor (avisos
// incluídos, revogação e nova tentativa). Banco em memória, canal falso, dados fictícios. F07 continua
// desligada por padrão: aqui é ligada só no setor do teste.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { novoId, agora } = require('../backend/ids');
const { Atendimento } = require('../backend/atendimento/servico');
const { Despachante } = require('../backend/mensagens/despachante');
const { aceitarEnvio } = require('../backend/mensagens/servico');
const intermediacao = require('../backend/atendimento/intermediacao');

cifra.definirChaveParaTeste(crypto.randomBytes(32));

const TEL = { rafael: '5565999990001', carla: '5565999990002', a: '5565988880001', b: '5565988880002', novo: '5565999990009' };
let db; let atendimento; let despachante; const ids = {};
const envios = [];
const avisos = [];
let seq = 0;
let falhas = 0; // próximas N tentativas de envio falham com erro temporário

const msg = (de, texto, extra = {}) => ({ id_provedor: `false_${de}@c.us_IN${++seq}`, id_decisao: `IN${seq}`, de: { tipo: 'telefone', valor: de },
  tipo: 'texto', texto, nome: null, em: agora(), ...extra });
const acesso = (quem, veTudo = false) => ({ empresaId: ids.e1, usuarioId: ids[quem], veTudo, rotinas: [] });
const conversaDe = (tel) => db.prepare(`SELECT cv.* FROM conversas cv JOIN contatos c ON c.id = cv.contato_id WHERE c.telefone = ? AND cv.situacao = 'aberta'`).get(tel);
const para = (tel) => envios.filter(e => e.para === tel);
const curto = (cv) => intermediacao.curto(cv.protocolo);
const citando = (idFinal) => ({ citada: { id: idFinal, id_provedor: `true_x@lid_${idFinal}`, de_mim: true } });
const mensagemCom = (trecho) => db.prepare('SELECT id, estado, destino, metadados FROM mensagens WHERE conteudo LIKE ? ORDER BY rowid DESC LIMIT 1').get(`%${trecho}%`);
const eventos = (cv) => db.prepare("SELECT texto FROM conversa_itens WHERE conversa_id = ? AND categoria = 'evento' ORDER BY rowid").all(cv.id).map(r => r.texto);
async function despachar() {
  for (let i = 0; i < 80; i++) {
    if (!db.prepare("SELECT 1 FROM mensagens WHERE canal_id = ? AND estado IN ('aceita', 'aguardando') AND (proxima_tentativa_em IS NULL OR proxima_tentativa_em <= ?)")
      .get(ids.canal, new Date().toISOString())) return;
    await despachante._cuidarDoCanal(db.prepare('SELECT * FROM canais WHERE id = ?').get(ids.canal));
  }
}
const receber = async (m) => { const r = await atendimento.receber(ids.canal, m); await despachar(); return r; };
function intermediacaoNoSuporte(ligada) {
  const s = db.prepare('SELECT versao FROM setores WHERE id = ?').get(ids.suporte);
  atendimento.atualizarSetor(acesso('carla', true), ids.suporte, { versao: s.versao, distribuicao: { intermediacao_whatsapp: ligada } });
}

test.before(async () => {
  db = abrirBanco({ arquivo: ':memory:' });
  const t = agora();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ids.e1 = novoId('empresa'); ids.e2 = novoId('empresa');
  ins("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'J2A', 'j2a', ?, ?)", ids.e1, t, t);
  ins("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'Outra', 'outra', ?, ?)", ids.e2, t, t);
  ids.suporte = novoId('setor');
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'suporte', 'Suporte', ?, ?)", ids.suporte, ids.e1, t, t);
  ids.canal = novoId('canal');
  ins(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em,
      envio_modo, recebimento_modo, numeros_teste, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES (?, ?, 'J2A', '5565900000000', 'wweb', 'conectado', ?, 1, 's1', ?, ?, 'teste', 'todos', ?, 'atendimento', ?, ?)`,
  ids.canal, ids.e1, t, t, t, JSON.stringify(Object.values(TEL)), ids.e1, ids.suporte);
  for (const [k, nome] of [['rafael', 'Rafael Souza'], ['carla', 'Carla Lima']]) {
    ids[k] = novoId('usuario');
    ins('INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?)', ids[k], nome, TEL[k], t, t);
    ins("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, 'atendente', ?, ?)", novoId('membro'), ids.e1, ids[k], t, t);
    ins('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)', ids.suporte, ids[k]);
  }
  const supervisorFalso = { filhos: new Map([[ids.canal, {}]]), enviar: async (_c, env) => {
    if (falhas > 0) { falhas--; return { ok: false, tipo: 'temporario', mensagem: 'Falha simulada.' }; }
    const id_final = `OUT${++seq}`;
    envios.push({ para: env.destinatario.valor, texto: env.texto, tipo: env.tipo, id_final });
    return { ok: true, id_provedor: `true_${env.destinatario.valor}@c.us_${id_final}` };
  } };
  despachante = new Despachante({ db, supervisor: supervisorFalso, intervaloMinimoMs: 0, variacaoMs: 0, esperas: [10] });
  atendimento = new Atendimento({ db, despachante: { acordar() {} }, aoAviso: (_c, texto) => avisos.push(texto) });
  despachante.conferirIntermediacao = (m, meta) => atendimento.conferirSaidaIntermediacao(m, meta); // como em servidor.js
  despachante.aoDescarteIntermediacao = (m, meta, motivo) => atendimento.aoDescarteIntermediacao(m, meta, motivo);

  // Preparação do ensaio do Codex: ligar no suporte, "Relato" de A e B, Rafael assume os dois, despachar.
  intermediacaoNoSuporte(true);
  await receber(msg(TEL.a, 'Relato A'));
  await receber(msg(TEL.b, 'Relato B'));
  envios.length = 0;
  atendimento.assumir(acesso('rafael'), conversaDe(TEL.a).id);
  atendimento.assumir(acesso('rafael'), conversaDe(TEL.b).id);
  await despachar();
  const a = conversaDe(TEL.a);
  ids.inicioA = para(TEL.rafael).find(e => e.texto.includes(`atendimento #${curto(a)}`));
  ids.relatoA = para(TEL.rafael).find(e => e.texto.startsWith(`#${curto(a)} `) && e.texto.endsWith(': Relato A'));
  assert.ok(ids.inicioA && ids.relatoA, 'preparação: aviso inicial e relato de A chegaram ao Rafael');
});

test('C7.1 citar o aviso de início com texto comum vira nota interna; nada vai ao cliente', async () => {
  const a = conversaDe(TEL.a);
  envios.length = 0;
  const r = await receber(msg(TEL.rafael, 'Observação da equipe', citando(ids.inicioA.id_final)));
  assert.equal(r.intermediacao, 'nota');
  assert.equal(para(TEL.a).length, 0, 'zero envios ao cliente');
  const nota = db.prepare("SELECT texto FROM conversa_itens WHERE conversa_id = ? AND categoria = 'nota' ORDER BY rowid DESC LIMIT 1").get(a.id);
  assert.equal(nota.texto, 'Observação da equipe');
  assert.match(para(TEL.rafael).at(-1).texto, /Nota interna registrada/);
});

test('C7.1 citar o aviso de início com "#" explícito é bloqueado com orientação', async () => {
  const a = conversaDe(TEL.a);
  envios.length = 0;
  const r = await receber(msg(TEL.rafael, `#${curto(a)} Observação para o cliente`, citando(ids.inicioA.id_final)));
  assert.equal(r.motivo, 'citacao_de_aviso');
  assert.equal(para(TEL.a).length, 0);
  assert.match(para(TEL.rafael).at(-1).texto, /aviso do IA Talk, não do cliente/);
});

test('C7.1 citar o aviso de transferência nunca autoriza resposta externa', async () => {
  const a = conversaDe(TEL.a);
  // Aviso de transferência (F06.1) que já saiu ao Rafael, citável pelo ID final do WhatsApp.
  const aviso = aceitarEnvio(db, { empresaId: ids.e1, canalId: ids.canal, para: TEL.rafael, texto: 'Aviso de transferência', origem: 'automatica',
    metadados: { notificacao: { tipo: 'transferencia', conversa_id: a.id, responsavel_versao: a.responsavel_versao } } });
  db.prepare("UPDATE mensagens SET estado = 'enviada', id_provedor = ? WHERE id = ?").run(`true_${TEL.rafael}@c.us_NOTIF1`, aviso.id);
  envios.length = 0;
  const comMarca = await receber(msg(TEL.rafael, `#${curto(a)} texto ao cliente`, citando('NOTIF1')));
  assert.equal(comMarca.motivo, 'citacao_de_aviso');
  const semMarca = await receber(msg(TEL.rafael, 'Comentário sobre a transferência', citando('NOTIF1')));
  assert.equal(semMarca.intermediacao, 'nota');
  assert.equal(para(TEL.a).length, 0, 'zero envios ao cliente');
});

test('C7.2 marcador malformado ou divergente citando o relato de A: zero para A e B, orientação ao consultor', async () => {
  const a = conversaDe(TEL.a); const b = conversaDe(TEL.b);
  const notasAntes = db.prepare("SELECT COUNT(*) AS n FROM conversa_itens WHERE conversa_id IN (?, ?) AND categoria = 'nota'").get(a.id, b.id).n;
  envios.length = 0;
  const casos = [
    [`#${curto(b)}: texto para B`, 'marcador_invalido'], // pontuação colada (caso do Codex)
    [`#${curto(b)}, texto para B`, 'marcador_invalido'],
    [`#${curto(b)}. texto para B`, 'marcador_invalido'],
    [`#${b.protocolo.split('-')[0]}- texto`, 'marcador_invalido'], // código incompleto
    ['# texto sem número', 'marcador_invalido'],
    ['#', 'marcador_invalido'],
    [`#${curto(b)}abc texto`, 'marcador_invalido'],
    [`!${curto(b)}: nota para B`, 'marcador_invalido'],
    [`#${curto(b)} texto para B`, 'codigo_divergente'], // código válido, mas de outro atendimento
    [`!${curto(b)} nota para B`, 'codigo_divergente'],
  ];
  for (const [texto, motivo] of casos) {
    const r = await receber(msg(TEL.rafael, texto, citando(ids.relatoA.id_final)));
    assert.equal(r.motivo, motivo, texto);
  }
  // Sem citação, malformado também bloqueia (nunca cai em "sem identificação" silenciosa nem adivinha).
  assert.equal((await receber(msg(TEL.rafael, `#${curto(a)}: oi`))).motivo, 'marcador_invalido');
  assert.equal(para(TEL.a).length + para(TEL.b).length, 0, 'nenhum cliente recebeu');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversa_itens WHERE conversa_id IN (?, ?) AND categoria = 'nota'").get(a.id, b.id).n, notasAntes, 'nenhuma nota');
  const orientacoes = para(TEL.rafael);
  assert.equal(orientacoes.length, casos.length + 1, 'uma orientação por tentativa');
  assert.ok(orientacoes.every(e => /Não enviei ao cliente/.test(e.texto)));
  assert.ok(orientacoes.slice(0, 8).every(e => /formato certo/.test(e.texto)));
});

test('C7.3 setor desligado depois do recebimento: o encaminhamento pendente não sai', async () => {
  envios.length = 0;
  await atendimento.receber(ids.canal, msg(TEL.a, 'Texto antes de desligar'));
  intermediacaoNoSuporte(false);
  await despachar();
  assert.equal(para(TEL.rafael).length, 0, 'Rafael não recebeu');
  const m = mensagemCom('Texto antes de desligar');
  assert.equal(m.estado, 'cancelada');
  intermediacaoNoSuporte(true);
});

test('C7.3 canal deixou de atender a empresa antes da saída: descartado', async () => {
  envios.length = 0;
  await atendimento.receber(ids.canal, msg(TEL.a, 'Texto antes da troca de empresa do canal'));
  db.prepare('UPDATE canais SET atendimento_empresa_id = ? WHERE id = ?').run(ids.e2, ids.canal);
  await despachar();
  db.prepare('UPDATE canais SET atendimento_empresa_id = ? WHERE id = ?').run(ids.e1, ids.canal);
  assert.equal(para(TEL.rafael).length, 0);
  assert.equal(mensagemCom('Texto antes da troca de empresa').estado, 'cancelada');
});

test('C7.4 resposta válida do Rafael pendente e A transferida para Carla: A não recebe; descarte no histórico', async () => {
  const a = conversaDe(TEL.a);
  envios.length = 0;
  const r = await atendimento.receber(ids.canal, msg(TEL.rafael, `#${curto(a)} Resposta do antigo responsável`));
  assert.equal(r.intermediacao, 'resposta', 'aceita na entrada');
  atendimento.transferir(acesso('rafael'), a.id, { setor_id: ids.suporte, responsavel_id: ids.carla });
  await despachar();
  assert.equal(para(TEL.a).length, 0, 'A não recebeu a resposta do antigo responsável');
  assert.equal(mensagemCom('Resposta do antigo responsável').estado, 'cancelada');
  assert.ok(eventos(a).some(t => /Resposta de Rafael Souza pelo WhatsApp não foi enviada ao cliente: o atendimento mudou de responsável/.test(t)));
  assert.ok(para(TEL.rafael).some(e => new RegExp(`Sua resposta para #${curto(a)} não foi enviada`).test(e.texto)), 'Rafael é avisado');
});

test('C7.4 ida e volta ao mesmo consultor: a resposta antiga continua descartada', async () => {
  const a = conversaDe(TEL.a);
  atendimento.transferir(acesso('carla'), a.id, { setor_id: ids.suporte, responsavel_id: ids.rafael });
  await despachar();
  envios.length = 0;
  await atendimento.receber(ids.canal, msg(TEL.rafael, `#${curto(a)} Resposta de antes da ida e volta`));
  atendimento.transferir(acesso('rafael'), a.id, { setor_id: ids.suporte, responsavel_id: ids.carla });
  atendimento.transferir(acesso('carla'), a.id, { setor_id: ids.suporte, responsavel_id: ids.rafael });
  assert.equal(conversaDe(TEL.a).responsavel_id, ids.rafael, 'voltou ao Rafael');
  await despachar();
  assert.equal(para(TEL.a).length, 0);
  assert.equal(mensagemCom('Resposta de antes da ida e volta').estado, 'cancelada');
});

test('C7.4 fluxo normal preservado: resposta nova pelo WhatsApp e resposta pelo portal saem', async () => {
  const a = conversaDe(TEL.a);
  envios.length = 0;
  await receber(msg(TEL.rafael, `#${curto(a)} Resposta atual pelo WhatsApp`));
  atendimento.responder(acesso('rafael'), a.id, 'Resposta pelo portal');
  await despachar();
  assert.deepEqual(para(TEL.a).map(e => e.texto), ['Resposta atual pelo WhatsApp', 'Resposta pelo portal']);
});

test('C7.5 telefone do consultor mudou com o relato na fila: nem o antigo nem o novo recebem', async () => {
  envios.length = 0;
  await atendimento.receber(ids.canal, msg(TEL.b, 'Relato B pendente'));
  db.prepare('UPDATE usuarios SET telefone = ? WHERE id = ?').run(TEL.novo, ids.rafael);
  await despachar();
  db.prepare('UPDATE usuarios SET telefone = ? WHERE id = ?').run(TEL.rafael, ids.rafael);
  assert.equal(para(TEL.rafael).length + para(TEL.novo).length, 0);
  assert.equal(mensagemCom('Relato B pendente').estado, 'cancelada');
  assert.ok(avisos.some(t => /encaminhamento ao consultor descartado.*telefone do consultor mudou/.test(t)));
});

test('C7.5 vínculo revogado antes da saída: descartado', async () => {
  envios.length = 0;
  await atendimento.receber(ids.canal, msg(TEL.b, 'Relato B com vínculo revogado'));
  db.prepare("UPDATE membros SET situacao = 'inativo' WHERE usuario_id = ? AND empresa_id = ?").run(ids.rafael, ids.e1);
  await despachar();
  db.prepare("UPDATE membros SET situacao = 'ativo' WHERE usuario_id = ? AND empresa_id = ?").run(ids.rafael, ids.e1);
  assert.equal(para(TEL.rafael).length, 0);
  assert.equal(mensagemCom('Relato B com vínculo revogado').estado, 'cancelada');
});

test('C7.5 nova tentativa revalida: falha temporária, consultor inativado, a repetição é descartada', async () => {
  envios.length = 0;
  falhas = 1;
  await atendimento.receber(ids.canal, msg(TEL.b, 'Relato B com nova tentativa'));
  await despachar();
  assert.equal(mensagemCom('Relato B com nova tentativa').estado, 'aguardando', 'primeira tentativa falhou e foi reagendada');
  db.prepare("UPDATE usuarios SET situacao = 'inativo' WHERE id = ?").run(ids.rafael);
  await new Promise(r => setTimeout(r, 30));
  await despachar();
  db.prepare("UPDATE usuarios SET situacao = 'ativo' WHERE id = ?").run(ids.rafael);
  assert.equal(para(TEL.rafael).length, 0);
  assert.equal(mensagemCom('Relato B com nova tentativa').estado, 'cancelada');
});

test('C7.5 aviso com a lista de atendimentos: descartado se um deles mudou de responsável antes de sair', async () => {
  const b = conversaDe(TEL.b);
  envios.length = 0;
  const r = await atendimento.receber(ids.canal, msg(TEL.rafael, 'mensagem sem identificação'));
  assert.equal(r.motivo, 'sem_identificacao');
  atendimento.transferir(acesso('rafael'), b.id, { setor_id: ids.suporte, responsavel_id: ids.carla });
  await despachar();
  assert.ok(!para(TEL.rafael).some(e => /Não enviei ao cliente/.test(e.texto)), 'a lista desatualizada não saiu');
  assert.equal(mensagemCom('não identifiquei para qual atendimento').estado, 'cancelada');
});

test('C7.5 aviso ao consultor com telefone trocado: descartado', async () => {
  envios.length = 0;
  const r = await atendimento.receber(ids.canal, msg(TEL.rafael, 'outra sem identificação'));
  assert.equal(r.motivo, 'sem_identificacao');
  db.prepare('UPDATE usuarios SET telefone = ? WHERE id = ?').run(TEL.novo, ids.rafael);
  await despachar();
  db.prepare('UPDATE usuarios SET telefone = ? WHERE id = ?').run(TEL.rafael, ids.rafael);
  assert.equal(para(TEL.rafael).length + para(TEL.novo).length, 0);
});

test('conferência ausente: mensagem da intermediação não sai (fail-closed)', async () => {
  const salvo = despachante.conferirIntermediacao;
  despachante.conferirIntermediacao = null;
  envios.length = 0;
  try {
    await atendimento.receber(ids.canal, msg(TEL.a, 'Sem conferência ligada'));
    await despachar();
  } finally { despachante.conferirIntermediacao = salvo; }
  assert.equal(envios.length, 0);
  assert.equal(mensagemCom('Sem conferência ligada').estado, 'cancelada');
});

test('privacidade: avisos do Terminal e eventos de descarte sem telefone e sem texto de mensagem', () => {
  assert.ok(avisos.length > 0);
  for (const t of avisos) {
    assert.ok(!Object.values(TEL).some(n => t.includes(n) || t.includes(n.slice(2))), t);
    assert.ok(!/Relato|Resposta do antigo|Observação|ida e volta/.test(t), t);
  }
  for (const t of eventos(conversaDe(TEL.a))) assert.ok(!/Resposta do antigo responsável|Resposta de antes/.test(t), t);
});
