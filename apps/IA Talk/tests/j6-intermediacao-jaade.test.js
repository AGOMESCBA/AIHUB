'use strict';

// Jaade · frente Claude — J2A Consultoria.
// J6 (F07): atendimento intermediado pelo WhatsApp do consultor (desligado por padrão).
// F07.1 correlação por citação ou código; F07.2 caminho bidirecional, nota interna x resposta;
// F07.3 um consultor com dois clientes, fora de ordem, citação inválida, nota privada, troca de
// responsável. Em cada etapa confere destinatário e privacidade.
// Banco em memória; o "canal" é falso (guarda o que sairia e devolve IDs do WhatsApp). Dados fictícios.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const os = require('os');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { novoId, agora } = require('../backend/ids');
const { Atendimento } = require('../backend/atendimento/servico');
const { Despachante } = require('../backend/mensagens/despachante');
const { ProvedorWweb } = require('../backend/provedores/wweb');
const intermediacao = require('../backend/atendimento/intermediacao');

cifra.definirChaveParaTeste(crypto.randomBytes(32));

const TEL = { rafael: '5565999990001', carla: '5565999990002', a: '5565988880001', b: '5565988880002', c: '5565988880003', estranho: '5565977770000' };
let db; let atendimento; let despachante; const ids = {};
const envios = []; // { para, texto, id_final }
const avisos = [];
let seq = 0;

const msg = (de, texto, extra = {}) => ({ id_provedor: `false_${de}@c.us_IN${++seq}`, id_decisao: `IN${seq}`, de: { tipo: 'telefone', valor: de },
  tipo: 'texto', texto, nome: null, em: agora(), ...extra });
const acesso = (quem, veTudo = false) => ({ empresaId: ids.e1, usuarioId: ids[quem], veTudo, rotinas: [] });
const conversaDe = (tel) => db.prepare(`SELECT cv.* FROM conversas cv JOIN contatos c ON c.id = cv.contato_id WHERE c.telefone = ? AND cv.situacao = 'aberta'`).get(tel);
const para = (tel) => envios.filter(e => e.para === tel);
const ultimoPara = (tel) => para(tel).at(-1);
const curto = (cv) => intermediacao.curto(cv.protocolo);
async function despachar() {
  for (let i = 0; i < 60; i++) {
    if (!db.prepare("SELECT 1 FROM mensagens WHERE canal_id = ? AND estado IN ('aceita', 'aguardando')").get(ids.canal)) return;
    await despachante._cuidarDoCanal(db.prepare('SELECT * FROM canais WHERE id = ?').get(ids.canal));
  }
}
// O consultor responde CITANDO uma mensagem que recebeu (como o provedor real entrega a citação).
const citando = (enviada) => ({ citada: { id: enviada.id_final, id_provedor: `true_x@lid_${enviada.id_final}`, de_mim: true } });
const receber = async (m) => { const r = await atendimento.receber(ids.canal, m); await despachar(); return r; };
function intermediacaoNoSuporte(ligada) {
  const s = db.prepare('SELECT versao FROM setores WHERE id = ?').get(ids.suporte);
  atendimento.atualizarSetor(acesso('carla', true), ids.suporte, { versao: s.versao, distribuicao: { intermediacao_whatsapp: ligada } });
}

test.before(() => {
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
  // Pessoa de OUTRA empresa com telefone cadastrado: não é consultor da J2A.
  ids.estranho = novoId('usuario');
  ins("INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, 'Outro', ?, ?, ?)", ids.estranho, TEL.estranho, t, t);
  ins("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, 'atendente', ?, ?)", novoId('membro'), ids.e2, ids.estranho, t, t);

  const supervisorFalso = { filhos: new Map([[ids.canal, {}]]), enviar: async (_c, env) => {
    const id_final = `OUT${++seq}`;
    envios.push({ para: env.destinatario.valor, texto: env.texto, tipo: env.tipo, id_final });
    return { ok: true, id_provedor: `true_${env.destinatario.valor}@c.us_${id_final}` };
  } };
  despachante = new Despachante({ db, supervisor: supervisorFalso, intervaloMinimoMs: 0, variacaoMs: 0, esperas: [10] });
  atendimento = new Atendimento({ db, despachante: { acordar() {} }, aoAviso: (_c, texto) => avisos.push(texto) });
  despachante.conferirIntermediacao = (m, meta) => atendimento.conferirSaidaIntermediacao(m, meta); // como em servidor.js
  despachante.aoDescarteIntermediacao = (m, meta, motivo) => atendimento.aoDescarteIntermediacao(m, meta, motivo);
});

test('desligado por padrão: nada vai ao celular do consultor e a mensagem dele não chega a cliente', async () => {
  await receber(msg(TEL.a, 'Erro ao faturar'));
  const a = conversaDe(TEL.a);
  atendimento.assumir(acesso('rafael'), a.id);
  await receber(msg(TEL.a, 'Ainda com erro'));
  await despachar();
  assert.equal(para(TEL.rafael).length, 0, 'sem encaminhamento');
  await receber(msg(TEL.rafael, `#${curto(a)} vou verificar`));
  assert.equal(para(TEL.a).length, 0, 'nada ao cliente');
  // Comportamento de antes: o número do consultor vira conversa comum (sem automação e sem F07).
  assert.ok(conversaDe(TEL.rafael));
  atendimento.encerrar(acesso('rafael'), conversaDe(TEL.rafael).id, { motivo: 'teste' });
});

test('ligada: ao assumir, início e últimas mensagens do cliente vão ao WhatsApp do responsável; anexo não vai', async () => {
  intermediacaoNoSuporte(true);
  await receber(msg(TEL.b, 'Nota rejeitada'));
  await receber(msg(TEL.b, 'Segue o print', { tipo: 'imagem', texto: '' }));
  const b = conversaDe(TEL.b);
  envios.length = 0;
  atendimento.assumir(acesso('rafael'), b.id);
  await despachar();
  const r = para(TEL.rafael);
  assert.match(r[0].texto, new RegExp(`atendimento #${curto(b)}`));
  assert.ok(r.slice(1).every(e => e.texto.startsWith(`#${curto(b)} `)), 'cada mensagem leva o código');
  assert.ok(r.some(e => /Nota rejeitada/.test(e.texto)));
  assert.ok(r.some(e => /enviou um arquivo \(imagem\)/.test(e.texto)), 'anexo vira aviso');
  assert.ok(r.every(e => e.tipo === 'texto'), 'nenhum arquivo do cliente vai ao celular');
  assert.ok(r.every(e => !e.texto.includes(TEL.b)), 'sem telefone do cliente');
  assert.equal(envios.filter(e => e.para !== TEL.rafael).length, 0, 'só o responsável recebe');
});

test('dois clientes: cada nova mensagem de cada um chega ao consultor com o código certo', async () => {
  const a = conversaDe(TEL.a); const b = conversaDe(TEL.b);
  envios.length = 0;
  await receber(msg(TEL.a, 'Cliente A: e agora?'));
  await receber(msg(TEL.b, 'Cliente B: alguma novidade?'));
  const r = para(TEL.rafael);
  assert.equal(r.length, 2);
  assert.ok(r[0].texto.startsWith(`#${curto(a)} `) && /Cliente A/.test(r[0].texto));
  assert.ok(r[1].texto.startsWith(`#${curto(b)} `) && /Cliente B/.test(r[1].texto));
  ids.encA = r[0]; ids.encB = r[1];
});

test('resposta citando: fora de ordem, cada uma vai só ao cliente certo, pelo número da empresa', async () => {
  const a = conversaDe(TEL.a); const b = conversaDe(TEL.b);
  envios.length = 0;
  await receber(msg(TEL.rafael, 'Resposta para o B', citando(ids.encB))); // cita a mais nova primeiro…
  await receber(msg(TEL.rafael, 'Resposta para o A', citando(ids.encA))); // …depois a mais antiga
  assert.deepEqual(para(TEL.b).map(e => e.texto), ['Resposta para o B']);
  assert.deepEqual(para(TEL.a).map(e => e.texto), ['Resposta para o A']);
  assert.equal(para(TEL.rafael).length, 0, 'sem eco nem confirmação ruidosa');
  const item = db.prepare("SELECT autor_tipo, autor_id, direcao FROM conversa_itens WHERE conversa_id = ? AND categoria = 'mensagem' ORDER BY rowid DESC LIMIT 1").get(a.id);
  assert.deepEqual(item, { autor_tipo: 'atendente', autor_id: ids.rafael, direcao: 'saida' });
  const meta = JSON.parse(db.prepare("SELECT metadados FROM mensagens WHERE destino = ? ORDER BY criada_em DESC, rowid DESC LIMIT 1").get(TEL.a).metadados);
  assert.equal(meta.via, 'whatsapp_consultor');
  assert.equal(b.id !== a.id, true);
});

test('código explícito: #protocolo responde; !protocolo é nota interna e nunca sai ao cliente', async () => {
  const a = conversaDe(TEL.a); const b = conversaDe(TEL.b);
  envios.length = 0;
  await receber(msg(TEL.rafael, `#${curto(a)} Pode reiniciar o sistema?`));
  await receber(msg(TEL.rafael, `!${curto(b)} Cliente B parece ter problema de certificado`));
  await receber(msg(TEL.rafael, '! Nota citando a mensagem do A', citando(ids.encA)));
  assert.deepEqual(para(TEL.a).map(e => e.texto), ['Pode reiniciar o sistema?']);
  assert.equal(para(TEL.b).length, 0, 'nota não vai ao cliente');
  const notaB = db.prepare("SELECT texto, autor_id FROM conversa_itens WHERE conversa_id = ? AND categoria = 'nota' ORDER BY rowid DESC LIMIT 1").get(b.id);
  assert.deepEqual(notaB, { texto: 'Cliente B parece ter problema de certificado', autor_id: ids.rafael });
  const notaA = db.prepare("SELECT texto FROM conversa_itens WHERE conversa_id = ? AND categoria = 'nota' ORDER BY rowid DESC LIMIT 1").get(a.id);
  assert.equal(notaA.texto, 'Nota citando a mensagem do A');
  assert.ok(para(TEL.rafael).every(e => /Nota interna registrada/.test(e.texto)) && para(TEL.rafael).length === 2, 'confirma só as notas');
});

test('sem identificação: bloqueia, nada ao cliente, ajuda com os atendimentos DELE (nunca escolhe o último)', async () => {
  const a = conversaDe(TEL.a); const b = conversaDe(TEL.b);
  envios.length = 0;
  const r = await receber(msg(TEL.rafael, 'Bom dia, já resolvi'));
  assert.deepEqual(r, { consultor: true, intermediacao: 'bloqueada', motivo: 'sem_identificacao' });
  assert.equal(para(TEL.a).length + para(TEL.b).length, 0);
  const ajuda = ultimoPara(TEL.rafael).texto;
  assert.match(ajuda, /Não enviei ao cliente/);
  assert.ok(ajuda.includes(`#${curto(a)}`) && ajuda.includes(`#${curto(b)}`));
  assert.ok(!ajuda.includes(TEL.a) && !ajuda.includes(TEL.b), 'sem telefone de cliente');
});

test('citação inválida, código de outro consultor, código divergente, arquivo do consultor: tudo bloqueado', async () => {
  // Carla com o cliente C (o encaminhamento dela é para o telefone dela).
  await receber(msg(TEL.c, 'Sou o cliente C'));
  const c = conversaDe(TEL.c);
  atendimento.assumir(acesso('carla'), c.id);
  await despachar();
  const encC = ultimoPara(TEL.carla);
  const a = conversaDe(TEL.a); const b = conversaDe(TEL.b);
  envios.length = 0;
  const casos = [
    [msg(TEL.rafael, 'tentando responder o C', citando(encC)), 'citacao_invalida'],
    [msg(TEL.rafael, 'citação desconhecida', { citada: { id: 'NAOEXISTE', id_provedor: null, de_mim: true } }), 'citacao_invalida'],
    [msg(TEL.rafael, `#${curto(c)} resposta para o C`), 'codigo_desconhecido'],
    [msg(TEL.rafael, `#${curto(b)} para quem?`, citando(ids.encA)), 'codigo_divergente'],
    [msg(TEL.rafael, '', { tipo: 'imagem', ...citando(ids.encA) }), 'midia'],
    [msg(TEL.rafael, `#${curto(a)}`), 'vazia'],
  ];
  for (const [m, motivo] of casos) {
    const r = await receber(m);
    assert.equal(r.motivo, motivo, JSON.stringify(m.texto));
  }
  assert.equal(para(TEL.a).length + para(TEL.b).length + para(TEL.c).length, 0, 'nenhum cliente recebeu');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversa_itens WHERE conversa_id = ? AND autor_id = ?").get(c.id, ids.rafael).n, 0, 'nada do Rafael no C');
});

test('código ambíguo (mesmo número em anos diferentes) exige o protocolo completo', async () => {
  const a = conversaDe(TEL.a);
  const [ano, num] = a.protocolo.split('-');
  // Outra conversa do Rafael com o mesmo número de outro ano (cenário de virada de ano).
  await receber(msg('5565988880004', 'Cliente D'));
  const d = conversaDe('5565988880004');
  db.prepare('UPDATE conversas SET protocolo = ? WHERE id = ?').run(`${Number(ano) - 1}-${num}`, d.id);
  atendimento.assumir(acesso('rafael'), d.id);
  await despachar();
  envios.length = 0;
  const r = await receber(msg(TEL.rafael, `#${Number(num)} para quem?`));
  assert.equal(r.motivo, 'codigo_ambiguo');
  await receber(msg(TEL.rafael, `#${a.protocolo} com o protocolo completo`));
  assert.deepEqual(para(TEL.a).map(e => e.texto), ['com o protocolo completo']);
  assert.equal(para('5565988880004').length, 0);
  atendimento.encerrar(acesso('rafael'), d.id, { motivo: 'teste' });
});

test('troca de responsável: quem saiu não responde mais e não recebe mais nada; o novo recebe', async () => {
  const a = conversaDe(TEL.a);
  await atendimento.receber(ids.canal, msg(TEL.a, 'mensagem antes da troca')); // encaminhamento ao Rafael na fila…
  atendimento.transferir(acesso('rafael'), a.id, { setor_id: ids.suporte, responsavel_id: ids.carla }); // …e a troca antes de sair
  envios.length = 0;
  await despachar();
  assert.ok(!para(TEL.rafael).some(e => /antes da troca/.test(e.texto)), 'o encaminhamento pendente ao Rafael foi descartado');
  assert.ok(para(TEL.carla).some(e => /antes da troca/.test(e.texto)), 'Carla recebe o contexto');
  envios.length = 0;
  const r = await receber(msg(TEL.rafael, 'ainda quero responder', citando(ids.encA)));
  assert.equal(r.motivo, 'sem_responsabilidade');
  assert.equal(para(TEL.a).length, 0);
  envios.length = 0;
  await receber(msg(TEL.a, 'Oi Carla'));
  const novo = ultimoPara(TEL.carla);
  await receber(msg(TEL.carla, 'Olá, sou a Carla', citando(novo)));
  assert.deepEqual(para(TEL.a).map(e => e.texto), ['Olá, sou a Carla']);
});

test('cliente citando uma resposta: identifica o item da própria conversa (mensagem.recebida.citada)', () => {
  const a = conversaDe(TEL.a);
  const resposta = ultimoPara(TEL.a);
  const it = atendimento._itemCitado(a.id, { id: resposta.id_final, id_provedor: null });
  assert.equal(it.direcao, 'saida');
  assert.equal(db.prepare('SELECT conversa_id FROM conversa_itens WHERE id = ?').get(it.item_id).conversa_id, a.id);
  assert.equal(atendimento._itemCitado(conversaDe(TEL.c).id, { id: resposta.id_final }), null, 'de outra conversa não vale');
  assert.equal(atendimento._itemCitado(a.id, null), null);
});

test('não é consultor da empresa (outra empresa, @lid): não responde a ninguém', async () => {
  const a = conversaDe(TEL.a);
  envios.length = 0;
  await receber(msg(TEL.estranho, `#${curto(a)} me passando por consultor`));
  await receber({ ...msg(TEL.rafael, `#${curto(a)} via lid`), de: { tipo: 'lid', valor: '123456789012345' } });
  assert.equal(para(TEL.a).length, 0, 'nenhum cliente recebeu');
});

test('encerrada: o código deixa de valer', async () => {
  const b = conversaDe(TEL.b);
  atendimento.encerrar(acesso('rafael'), b.id, { motivo: 'resolvido' });
  envios.length = 0;
  const r = await receber(msg(TEL.rafael, `#${curto(b)} mais uma coisa`));
  assert.equal(r.motivo, 'codigo_desconhecido');
  assert.equal(para(TEL.b).length, 0);
});

test('privacidade nos avisos do Terminal: sem telefone e sem texto de mensagem', () => {
  assert.ok(avisos.length > 0);
  for (const a of avisos) {
    assert.ok(!Object.values(TEL).some(t => a.includes(t) || a.includes(t.slice(2))), a);
    assert.ok(!/vou verificar|Resposta para|certificado|tentando responder/.test(a), a);
  }
});

test('interpretação do texto do consultor', () => {
  assert.deepEqual(intermediacao.interpretar('#123 olá'), { marca: '#', codigo: '123', corpo: 'olá' });
  assert.deepEqual(intermediacao.interpretar('!2026-000123 nota'), { marca: '!', codigo: '2026-000123', corpo: 'nota' });
  assert.deepEqual(intermediacao.interpretar('! nota citando'), { marca: '!', codigo: null, corpo: 'nota citando' });
  assert.deepEqual(intermediacao.interpretar('#123abc'), { marca: '#', codigo: null, corpo: '#123abc', malformado: true });
  assert.deepEqual(intermediacao.interpretar('resposta'), { marca: null, codigo: null, corpo: 'resposta' });
  assert.equal(intermediacao.protocoloConfere('2026-000123', '123'), true);
  assert.equal(intermediacao.protocoloConfere('2026-000123', '2025-000123'), false);
  assert.equal(intermediacao.protocoloConfere('2026-000123', '12'), false);
});

test('provedor real: lê a mensagem citada; falha na leitura vira "sem citação" (nunca adivinha)', async () => {
  const p = new ProvedorWweb({ canal: { id: 'c', sessao_id: 's' }, dirSessoes: os.tmpdir(), log: () => {} });
  const emitidas = [];
  p.on('mensagem', (x) => emitidas.push(x));
  const base = { from: '5565999990001@c.us', body: 'ok', type: 'chat', timestamp: Math.floor(Date.now() / 1000) };
  await p._receber({ ...base, id: { _serialized: 'false_x_1', id: 'Q1' }, hasQuotedMsg: true,
    getQuotedMessage: async () => ({ id: { _serialized: 'true_5565999990001@c.us_ABC', id: 'ABC' }, fromMe: true }) });
  await p._receber({ ...base, id: { _serialized: 'false_x_2', id: 'Q2' }, hasQuotedMsg: true, getQuotedMessage: async () => { throw new Error('falhou'); } });
  await p._receber({ ...base, id: { _serialized: 'false_x_3', id: 'Q3' }, hasQuotedMsg: false });
  assert.deepEqual(emitidas.map(e => e.citada), [{ id: 'ABC', id_provedor: 'true_5565999990001@c.us_ABC', de_mim: true }, null, null]);
});
