'use strict';

// Prova isolada da Fase 1 (backend/grupos/registro-grupo.js): mensagens de grupos corporativos e
// observações por sessão. Banco em memória com as migrações reais + esquema da prova; três empresas,
// quatro números e grupos fictícios. Sem WhatsApp, sem rede.

const test = require('node:test');
const assert = require('node:assert/strict');
const { abrirBanco } = require('../backend/database');
const { RegistroGrupos, aplicarEsquemaProva, classificar } = require('../backend/grupos/registro-grupo');
const { Atendimento } = require('../backend/atendimento/servico');

const EM = '2026-11-29T12:00:00.000Z';
const T0 = Date.parse(EM);
const G1 = '120363000000000001@g.us';
const G2 = '120363000000000002@g.us';
const LEGADO = '5565900000000-1600000000@g.us';

function cenario() {
  const db = abrirBanco({ arquivo: ':memory:' });
  aplicarEsquemaProva(db);
  const emp = db.prepare('INSERT INTO empresas (id, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?)');
  for (const id of ['emp_a', 'emp_b', 'emp_c']) emp.run(id, `Empresa ${id}`, EM, EM);
  const canal = db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, provedor, estado_desde, sessao_id, criado_em, atualizado_em)
    VALUES (?, ?, ?, 'wweb', ?, ?, ?, ?)`);
  canal.run('cn_a1', 'emp_a', 'A principal', EM, 'ses_a1', EM, EM);
  canal.run('cn_a2', 'emp_a', 'A comercial', EM, 'ses_a2', EM, EM);
  canal.run('cn_b1', 'emp_b', 'B principal', EM, 'ses_b1', EM, EM);
  // Número da empresa C também usado pela empresa B (canal multiempresa).
  canal.run('cn_c1', 'emp_c', 'C compartilhado', EM, 'ses_c1', EM, EM);
  db.prepare('INSERT INTO canal_empresas (canal_id, empresa_id, padrao) VALUES (?, ?, 0)').run('cn_c1', 'emp_b');
  const reg = new RegistroGrupos({ db });
  const autorizar = reg.autorizarGrupo.bind(reg);
  reg.autorizarGrupo = (args) => {
    const grupo = autorizar(args);
    const canais = db.prepare(`SELECT id FROM canais c WHERE c.empresa_dona_id = ? OR EXISTS
      (SELECT 1 FROM canal_empresas ce WHERE ce.canal_id = c.id AND ce.empresa_id = ?)`).all(args.empresaId, args.empresaId);
    const habilitar = db.prepare(`INSERT OR IGNORE INTO conversa_canais
      (conversa_whatsapp_id, canal_id, participa, observa, primeira_vez_em, ultima_vez_em) VALUES (?, ?, 1, 1, ?, ?)`);
    for (const canal of canais) habilitar.run(grupo.id, canal.id, EM, EM);
    return grupo;
  };
  return { db, reg };
}

// Observação como o adaptador entrega. idProvedor no formato do _serialized de grupo.
function obs({ grupo = G1, id = 'AAAA0001', propria = false, autor = '111122223333444@lid', texto = 'Olá', via = 'evento', em = EM } = {}) {
  return { grupoRef: grupo, idFinal: id, propria, autor: propria ? null : autor,
    idProvedor: propria ? `true_${grupo}_${id}` : `false_${grupo}_${id}_${autor}`,
    tipo: 'texto', texto, em, via };
}

// Envio da fila da central para um grupo (o despachante ainda não faz isso: encaixe futuro).
function envioCentral(db, { id = 'msg_1', canal = 'cn_a1', empresa = 'emp_a', destino = G1, idProvedor = null, texto = 'da central', em = EM } = {}) {
  db.prepare(`INSERT INTO mensagens (id, empresa_id, canal_id, origem, direcao, destino, tipo, conteudo, estado, id_provedor, criada_em, atualizada_em)
    VALUES (?, ?, ?, 'atendimento', 'saida', ?, 'texto', ?, 'encaminhada', ?, ?, ?)`).run(id, empresa, canal, destino, texto, idProvedor, em, em);
}

const conta = (db, tabela) => db.prepare(`SELECT COUNT(*) AS n FROM ${tabela}`).get().n;
const descartadas = (db, canal) => db.prepare('SELECT recebidas_descartadas AS n FROM canais WHERE id = ?').get(canal).n;
const sinais = (db) => Object.fromEntries(db.prepare('SELECT motivo, SUM(quantidade) AS n FROM grupo_sinais GROUP BY motivo').all().map(r => [r.motivo, r.n]));
const linha = (db, id) => db.prepare('SELECT * FROM conversa_mensagens WHERE id = ?').get(id);

// ── Autorização e isolamento ────────────────────────────────────────────────

test('grupo sem marcação corporativa: nada do conteúdo nem do grupo é gravado, só a contagem', () => {
  const { db, reg } = cenario();
  assert.deepEqual(reg.registrar('cn_a1', obs({ texto: 'segredo' })), { estado: 'descartada' });
  assert.deepEqual(reg.registrar('cn_a1', obs({ propria: true, id: 'AAAA0002' })), { estado: 'descartada' });
  // Também com identificador ausente ou contraditório: nunca vira sinal nem conteúdo.
  assert.equal(reg.registrar('cn_a1', { ...obs({ id: 'AAAA0003' }), idProvedor: null }).estado, 'descartada');
  assert.equal(reg.registrar('cn_a1', { ...obs({ id: 'AAAA0004' }), idProvedor: `false_${G2}_AAAA0004_1@lid` }).estado, 'descartada');
  for (const t of ['conversa_mensagens', 'mensagem_observacoes', 'conversa_canais', 'observacoes_sem_identificador', 'grupo_sinais', 'conversas_whatsapp']) {
    assert.equal(conta(db, t), 0, t);
  }
  assert.equal(descartadas(db, 'cn_a1'), 4);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM canal_log').all()).includes('segredo'));
});

test('grupo de outra empresa, ou pendente/ignorado, não abre para o canal desta', () => {
  const { db, reg } = cenario();
  reg.autorizarGrupo({ empresaId: 'emp_b', grupoRef: G1 });
  assert.equal(reg.registrar('cn_a1', obs()).estado, 'descartada');
  for (const [i, importacao] of ['pendente', 'ignorada'].entries()) {
    db.prepare(`INSERT INTO conversas_whatsapp (id, empresa_id, tipo, grupo_ref, importacao, situacao, criada_em, atualizada_em)
      VALUES (?, 'emp_a', 'grupo', ?, ?, 'inativa', ?, ?)`).run(`cv_n${i}`, i ? G2 : LEGADO, importacao, EM, EM);
    assert.equal(reg.registrar('cn_a1', obs({ grupo: i ? G2 : LEGADO, id: `NAOC000${i}` })).estado, 'descartada', importacao);
  }
  assert.equal(conta(db, 'conversa_mensagens'), 0);
  assert.equal(conta(db, 'grupo_sinais'), 0);
});

test('mesmo grupo ativo em duas empresas é recusado e não há vazamento', () => {
  const { db, reg } = cenario();
  const ca = reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G1 });
  assert.throws(() => reg.autorizarGrupo({ empresaId: 'emp_b', grupoRef: G1 }));
  const ra = reg.registrar('cn_a1', obs({ id: 'CCCC0001', texto: 'só da A' }));
  const rb = reg.registrar('cn_b1', obs({ id: 'CCCC0001', texto: 'só da B' }));
  assert.equal(ra.empresaId, 'emp_a');
  assert.equal(rb.estado, 'descartada');
  const daEmpresa = (empresa) => db.prepare(`SELECT cm.texto FROM conversa_mensagens cm JOIN conversas_whatsapp cw ON cw.id = cm.conversa_whatsapp_id WHERE cw.empresa_id = ?`).all(empresa).map(r => r.texto);
  assert.deepEqual(daEmpresa('emp_a'), ['só da A']);
  assert.deepEqual(daEmpresa('emp_b'), []);
  assert.deepEqual(daEmpresa('emp_c'), []);
});

test('canal multiempresa: grava na empresa responsável e impede outra ativação', () => {
  const { db, reg } = cenario();
  reg.autorizarGrupo({ empresaId: 'emp_b', grupoRef: G2 });
  assert.equal(reg.registrar('cn_c1', obs({ grupo: G2, id: 'DDDD0001' })).empresaId, 'emp_b');
  assert.throws(() => reg.autorizarGrupo({ empresaId: 'emp_c', grupoRef: G2 }));
  assert.equal(conta(db, 'conversa_mensagens'), 1);
  assert.equal(reg.registrar('cn_a1', obs({ grupo: G2, id: 'DDDD0003' })).estado, 'descartada');
});

// ── Mensagens, autores e repetição ─────────────────────────────────────────

test('recebida e própria são preservadas, autor @lid e @c.us separados; própria sem prova fica desconhecida', () => {
  const { db, reg } = cenario();
  reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G1, nome: 'Projeto X' });
  const r1 = reg.registrar('cn_a1', obs({ id: 'AAAA0001', autor: '111122223333444@lid' }));
  const r2 = reg.registrar('cn_a1', obs({ id: 'AAAA0002', autor: '5565900001111@c.us' }));
  const r3 = reg.registrar('cn_a1', obs({ id: 'AAAA0003', propria: true, texto: 'resposta', via: 'criacao' }));
  for (const r of [r1, r2, r3]) assert.equal(r.estado, 'gravada');
  const [m1, m2, m3] = [r1, r2, r3].map(r => linha(db, r.conversaMensagemId));
  assert.deepEqual([m1.autor_lid, m1.autor_telefone, m1.direcao, m1.origem], ['111122223333444', null, 'entrada', 'recebida']);
  assert.deepEqual([m2.autor_lid, m2.autor_telefone], [null, '5565900001111']);
  assert.deepEqual([m3.autor_tipo, m3.direcao, m3.origem, m3.mensagem_id], ['proprio', 'saida', 'desconhecida', null]);
  assert.equal(db.prepare('SELECT participa FROM conversa_canais WHERE canal_id = ?').get('cn_a1').participa, 1);
});

test('autor malformado vira desconhecido: a mensagem fica, a identidade não é inventada', () => {
  const { db, reg } = cenario();
  reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G1 });
  for (const [i, autor] of ['123@lid@extra', '5565abc@c.us', '5565900001111@s.whatsapp.net', 'x@lid', ''].entries()) {
    const r = reg.registrar('cn_a1', { ...obs({ id: `FFFF000${i}` }), autor });
    assert.equal(r.estado, 'gravada', autor);
    const m = linha(db, r.conversaMensagemId);
    assert.deepEqual([m.autor_tipo, m.autor_telefone, m.autor_lid], ['desconhecido', null, null], autor);
  }
});

test('o mesmo evento repetido na mesma sessão não cria registros; conteúdo diferente é sinalizado', () => {
  const { db, reg } = cenario();
  reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G1 });
  const primeiro = reg.registrar('cn_a1', obs());
  for (const via of ['evento', 'recuperacao', 'evento']) {
    const repetida = reg.registrar('cn_a1', obs({ via }));
    assert.equal(repetida.estado, 'repetida');
    assert.equal(repetida.conversaMensagemId, primeiro.conversaMensagemId);
  }
  assert.deepEqual(reg.registrar('cn_a1', obs({ texto: 'outro texto' })).estado, 'repetida');
  assert.equal(linha(db, primeiro.conversaMensagemId).texto, 'Olá', 'não sobrescreve');
  assert.deepEqual(sinais(db), { conteudo_divergente: 1 });
  assert.equal(conta(db, 'conversa_mensagens'), 1);
  // Mesma sessão, mesmo id final, autor em outra forma: não funde, marca.
  const outraForma = reg.registrar('cn_a1', obs({ autor: '5565900001111@c.us', via: 'recuperacao' }));
  assert.equal(outraForma.estado, 'gravada');
  assert.equal(outraForma.possivelDuplicataDe, primeiro.conversaMensagemId);
});

test('sessões diferentes não se fundem: a segunda fica como possível duplicata', () => {
  const { db, reg } = cenario();
  reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G1 });
  const a1 = reg.registrar('cn_a1', obs({ id: 'BBBB0001', propria: true, via: 'criacao' }));
  const a2 = reg.registrar('cn_a2', obs({ id: 'BBBB0001', autor: '999988887777666@lid' }));
  assert.equal(a2.possivelDuplicataDe, a1.conversaMensagemId);
  assert.equal(conta(db, 'conversa_mensagens'), 2);
  assert.equal(conta(db, 'conversa_canais'), 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM conversa_mensagens WHERE chave_dedup IS NOT NULL OR chave_versao IS NOT NULL').get().n, 0);
  assert.equal(reg.registrar('cn_a2', obs({ id: 'BBBB0002' })).possivelDuplicataDe, null);
});

// ── Identificadores fora do formato (sem perda silenciosa) ─────────────────

test('classificação dos identificadores: completo, formato desconhecido, ausente e conflitos', () => {
  const base = obs({ id: 'EEEE0001' });
  const casos = [
    [base, 'completa'],
    [{ ...base, idFinal: null }, 'completa'], // id final extraído do próprio _serialized
    [{ ...base, idFinal: '' }, 'completa'],
    [{ ...obs({ grupo: LEGADO, id: 'EEEE0002' }) }, 'completa'],
    [{ ...base, idProvedor: '3EB0ABCDEF0123456789' }, 'formato_desconhecido'],
    [{ ...base, idProvedor: `false_${G1}_x-y` }, 'formato_desconhecido'],
    [{ ...base, idProvedor: null }, 'sem_identificador'],
    [{ ...base, idProvedor: '' }, 'sem_identificador'],
    [{ ...base, idProvedor: ' com espaço ' }, 'sem_identificador'],
    [{ ...base, idProvedor: 'x'.repeat(301) }, 'sem_identificador'],
    [{ ...base, idProvedor: 42 }, 'sem_identificador'],
  ];
  for (const [o, esperado] of casos) assert.equal(classificar(o).identificacao, esperado, JSON.stringify(o).slice(0, 120));
  assert.equal(classificar({ ...base, idFinal: null }).idFinal, 'EEEE0001');
  assert.equal(classificar({ ...base, idProvedor: '3EB0ABCDEF0123456789' }).idFinal, null);
  const conflitos = [
    { ...base, idProvedor: `false_${G2}_EEEE0001_111@lid` },
    { ...base, idProvedor: `true_${G1}_EEEE0001` },
    { ...base, idProvedor: `false_${G1}_OUTRO0001_111@lid` },
    { ...base, idFinal: 'EEEE0001 ' },
    { ...base, idProvedor: `xx_${G2}` },
  ];
  for (const o of conflitos) assert.ok(classificar(o).conflito, JSON.stringify(o));
  for (const o of [null, { ...base, grupoRef: '120363000000000001' }, { ...base, grupoRef: '5565900001111@c.us' },
    { ...base, grupoRef: `${G1}@extra` }, { ...base, propria: 'nao' }, { ...base, via: 'qualquer' }]) {
    assert.ok(classificar(o).invalida, JSON.stringify(o));
  }
  assert.ok(classificar({ ...base, em: 'ontem' }).inconsistente);
  assert.ok(classificar({ ...base, tipo: '' }).inconsistente);
});

test('grupo corporativo: sem identificador grava marcado; formato desconhecido grava com chave; conflito vira sinal', () => {
  const { db, reg } = cenario();
  reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G1 });
  // Sem identificador no evento: grava, marcado, sem chave. Uma 2ª entrega vira outra linha (visível).
  const s1 = reg.registrar('cn_a1', { ...obs({ id: 'SEMI0001' }), idProvedor: null });
  const s2 = reg.registrar('cn_a1', { ...obs({ id: 'SEMI0001' }), idProvedor: null });
  assert.equal(s1.identificacao, 'sem_identificador');
  assert.notEqual(s1.conversaMensagemId, s2.conversaMensagemId);
  assert.equal(conta(db, 'observacoes_sem_identificador'), 2);
  // Sem identificador na recuperação: não grava (voltaria a cada reconexão), sinaliza.
  assert.equal(reg.registrar('cn_a1', { ...obs({ id: 'SEMI0002', via: 'recuperacao' }), idProvedor: null }).estado, 'sinalizada');
  // Formato desconhecido: o identificador integral ainda segura a repetição na sessão.
  const f1 = reg.registrar('cn_a1', { ...obs({ id: 'FMTD0001' }), idProvedor: '3EB0ABCDEF0123456789' });
  assert.deepEqual([f1.estado, f1.identificacao, f1.possivelDuplicataDe], ['gravada', 'formato_desconhecido', null]);
  assert.equal(reg.registrar('cn_a1', { ...obs({ id: 'FMTD0001' }), idProvedor: '3EB0ABCDEF0123456789' }).estado, 'repetida');
  // Conflitos e dados inconsistentes: nada do conteúdo, só a contagem por motivo.
  const antes = conta(db, 'conversa_mensagens');
  assert.equal(reg.registrar('cn_a1', { ...obs({ id: 'CONF0001', texto: 'não gravar' }), idProvedor: `false_${G2}_CONF0001_1@lid` }).estado, 'sinalizada');
  assert.equal(reg.registrar('cn_a1', { ...obs({ id: 'CONF0002' }), propria: true }).estado, 'sinalizada');
  assert.equal(reg.registrar('cn_a1', obs({ id: 'CONF0003', em: 'ontem' })).estado, 'sinalizada');
  assert.equal(conta(db, 'conversa_mensagens'), antes);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM conversa_mensagens').all()).includes('não gravar'));
  assert.deepEqual(sinais(db), { sem_identificador_na_recuperacao: 1, conflito_identificador: 2, dados_inconsistentes: 1 });
  assert.equal(descartadas(db, 'cn_a1'), 0, 'sinal não é descarte');
});

test('identificador já usado por outra mensagem da sessão é conflito, não repetição', () => {
  const { db, reg } = cenario();
  reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G1 });
  reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G2 });
  reg.registrar('cn_a1', { ...obs({ id: 'DUPL0001' }), idProvedor: '3EB0ABCDEF0123456789' });
  // Mesmo identificador "sem formato" aparecendo em outro grupo da mesma empresa.
  assert.equal(reg.registrar('cn_a1', { ...obs({ grupo: G2, id: 'DUPL0001' }), idProvedor: '3EB0ABCDEF0123456789' }).estado, 'sinalizada');
  assert.equal(conta(db, 'conversa_mensagens'), 1);
  assert.deepEqual(sinais(db), { conflito_identificador: 1 });
});

// ── Origem das mensagens próprias ───────────────────────────────────────────

test('própria sem prova de origem permanece desconhecida mesmo após a janela', () => {
  const { db, reg } = cenario();
  reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G1 });
  const r = reg.registrar('cn_a1', obs({ id: 'ORIG0001', propria: true, via: 'criacao' }));
  assert.deepEqual(reg.concluirOrigens('cn_a1', T0 + 60_000), { concluidas: 0, mantidas: 1 });
  assert.equal(linha(db, r.conversaMensagemId).origem, 'desconhecida');
  assert.deepEqual(reg.concluirOrigens('cn_a1', T0 + 3 * 60_000), { concluidas: 0, mantidas: 1 });
  assert.equal(linha(db, r.conversaMensagemId).origem, 'desconhecida');
  // Recebida nunca é tocada.
  const rec = reg.registrar('cn_a1', obs({ id: 'ORIG0002' }));
  reg.concluirOrigens('cn_a1', T0 + 10 * 60_000);
  assert.equal(linha(db, rec.conversaMensagemId).origem, 'recebida');
});

test('envio da central: observação antes ou depois do retorno do provedor gera UMA mensagem central', () => {
  const { db, reg } = cenario();
  reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G1 });
  // message_create chega antes do sendMessage devolver o identificador.
  const antes = reg.registrar('cn_a1', obs({ id: 'CENT0001', propria: true, via: 'criacao' }));
  assert.equal(antes.origem, 'desconhecida');
  envioCentral(db, { id: 'msg_1', idProvedor: `true_${G1}_CENT0001` });
  assert.deepEqual(reg.registrarEnvioCentral('cn_a1', 'msg_1'), { estado: 'vinculada', conversaMensagemId: antes.conversaMensagemId });
  assert.deepEqual([linha(db, antes.conversaMensagemId).origem, linha(db, antes.conversaMensagemId).mensagem_id], ['central', 'msg_1']);
  // Retorno do provedor primeiro, observação depois.
  envioCentral(db, { id: 'msg_2', idProvedor: `true_${G1}_CENT0002` });
  const criada = reg.registrarEnvioCentral('cn_a1', 'msg_2');
  assert.equal(criada.estado, 'gravada');
  assert.equal(reg.registrar('cn_a1', obs({ id: 'CENT0002', propria: true, via: 'criacao' })).estado, 'repetida');
  assert.equal(reg.registrarEnvioCentral('cn_a1', 'msg_2').estado, 'vinculada');
  // Observação com o identificador já gravado na fila: central direto.
  envioCentral(db, { id: 'msg_3', idProvedor: `true_${G1}_CENT0003` });
  assert.equal(reg.registrar('cn_a1', obs({ id: 'CENT0003', propria: true, via: 'criacao' })).origem, 'central');
  assert.equal(reg.registrarEnvioCentral('cn_a1', 'msg_3').estado, 'vinculada');
  assert.equal(conta(db, 'conversa_mensagens'), 3);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversa_mensagens WHERE origem = 'central'").get().n, 3);
  // A outra sessão da empresa vê a mesma mensagem como recebida: outra linha, marcada.
  assert.equal(reg.registrar('cn_a2', obs({ id: 'CENT0002' })).possivelDuplicataDe, criada.conversaMensagemId);
});

test('envio da central com identificador diferente (D3) não é fundido nem vira fora_da_central', () => {
  const { db, reg } = cenario();
  reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G1 });
  envioCentral(db, { id: 'msg_9', idProvedor: `true_${G1}_DIFE0001` });
  const central = reg.registrarEnvioCentral('cn_a1', 'msg_9');
  const obsDif = reg.registrar('cn_a1', { ...obs({ id: 'DIFE0001', propria: true, via: 'criacao' }), idProvedor: `true_${G1}_DIFE0001_5565900009999@c.us` });
  assert.deepEqual([obsDif.estado, obsDif.origem, obsDif.possivelDuplicataDe], ['gravada', 'desconhecida', central.conversaMensagemId]);
  assert.deepEqual(reg.concluirOrigens('cn_a1', T0 + 10 * 60_000), { concluidas: 0, mantidas: 1 });
  // Envio da fila para OUTRO grupo com o mesmo identificador não dá origem central.
  envioCentral(db, { id: 'msg_10', destino: G2, idProvedor: `true_${G1}_OUTR0001` });
  assert.equal(reg.registrar('cn_a1', obs({ id: 'OUTR0001', propria: true, via: 'criacao' })).origem, 'desconhecida');
});

test('envio criado muito antes e executado com atraso não prova origem fora da central', () => {
  const { db, reg } = cenario();
  reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G1 });
  envioCentral(db, { id: 'msg_antiga', idProvedor: 'retorno-diferente', em: new Date(T0 - 3600000).toISOString() });
  const observada = reg.registrar('cn_a1', obs({ id: 'TARD0001', propria: true, via: 'criacao' }));
  assert.deepEqual(reg.concluirOrigens('cn_a1', T0 + 600000), { concluidas: 0, mantidas: 1 });
  assert.equal(linha(db, observada.conversaMensagemId).origem, 'desconhecida');
});

test('registro do envio central respeita empresa e autorização do grupo', () => {
  const { db, reg } = cenario();
  reg.autorizarGrupo({ empresaId: 'emp_b', grupoRef: G1 });
  envioCentral(db, { id: 'msg_a', canal: 'cn_c1', empresa: 'emp_c', idProvedor: `true_${G1}_EMPR0001` });
  assert.equal(reg.registrarEnvioCentral('cn_c1', 'msg_a').estado, 'descartada', 'fila de C, grupo da B');
  envioCentral(db, { id: 'msg_b', destino: G2, idProvedor: `true_${G2}_EMPR0002` });
  assert.equal(reg.registrarEnvioCentral('cn_a1', 'msg_b').estado, 'descartada', 'grupo não corporativo');
  envioCentral(db, { id: 'msg_c', destino: '5565900001111', idProvedor: 'x' });
  assert.equal(reg.registrarEnvioCentral('cn_a1', 'msg_c').estado, 'invalida', 'telefone não é grupo');
  assert.equal(reg.registrarEnvioCentral('cn_b1', 'msg_a').estado, 'invalida', 'mensagem de outro canal');
  assert.equal(conta(db, 'conversa_mensagens'), 0);
});

// ── Recuperação ─────────────────────────────────────────────────────────────

test('recuperação: confere antes de chamar de repetida; repetição no lote; lote não para', () => {
  const { db, reg } = cenario();
  reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G1 });
  reg.registrar('cn_a1', obs({ id: 'GGGG0001' }));
  const lote = [
    obs({ id: 'GGGG0001' }),                          // já gravada: repetida (conferida)
    obs({ id: 'GGGG0002' }), obs({ id: 'GGGG0002' }), // repetida no lote
    obs({ id: 'GGGG0003', propria: true }),
    { ...obs({ id: 'GGGG0004' }), idProvedor: ' ' },  // sem identificador: sinal
    obs({ grupo: G2, id: 'GGGG0005' }),               // diz ser de outro grupo: sinal
    null,                                             // inválida: não derruba o lote
    obs({ id: 'GGGG0001', texto: 'mudou' }),          // mesmo id, conteúdo diferente: repetida + sinal
  ];
  assert.deepEqual(reg.registrarRecuperacao('cn_a1', G1, lote), { gravadas: 2, repetidas: 3, sinalizadas: 2, descartadas: 1, falhas: 0 });
  assert.deepEqual(reg.registrarRecuperacao('cn_a1', G1, lote), { gravadas: 0, repetidas: 5, sinalizadas: 2, descartadas: 1, falhas: 0 });
  assert.equal(conta(db, 'conversa_mensagens'), 3);
  assert.ok(!JSON.stringify(db.prepare('SELECT texto FROM conversa_mensagens').all()).includes('mudou'));
  assert.equal(sinais(db).conteudo_divergente, 2);
  // Outra sessão recupera a mesma mensagem: grava a sua, marcada.
  const r = reg.registrarRecuperacao('cn_a2', G1, [obs({ id: 'GGGG0001' })]);
  assert.equal(r.gravadas, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM conversa_mensagens WHERE possivel_duplicata_de IS NOT NULL').get().n, 1);
  // Grupo não autorizado: nada.
  const antes = conta(db, 'conversa_mensagens');
  assert.equal(reg.registrarRecuperacao('cn_a1', G2, [obs({ grupo: G2, id: 'GGGG0009' })]).descartadas, 1);
  assert.equal(conta(db, 'conversa_mensagens'), antes);
});

test('recuperação: falha de gravação não marca como gravada e tenta a próxima cópia do lote', () => {
  const { db, reg } = cenario();
  reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G1 });
  db.exec(`CREATE TRIGGER falha_simulada BEFORE INSERT ON conversa_mensagens WHEN NEW.texto = 'falhar'
    BEGIN SELECT RAISE(ABORT, 'falha simulada'); END;`);
  const lote = [obs({ id: 'FALH0001', texto: 'falhar' }), obs({ id: 'FALH0001', texto: 'ok' }), obs({ id: 'FALH0002', texto: 'falhar' })];
  assert.deepEqual(reg.registrarRecuperacao('cn_a1', G1, lote), { gravadas: 1, repetidas: 0, sinalizadas: 0, descartadas: 0, falhas: 2 });
  assert.deepEqual(sinais(db), { falha_gravacao: 2 });
  // Nada pela metade: nem observação nem vínculo de sessão da tentativa que falhou.
  assert.equal(conta(db, 'mensagem_observacoes'), 1);
  assert.equal(db.prepare('SELECT texto FROM conversa_mensagens').get().texto, 'ok');
  // Sem a falha, a próxima recuperação grava o que ficou.
  db.exec('DROP TRIGGER falha_simulada');
  assert.equal(reg.registrarRecuperacao('cn_a1', G1, [obs({ id: 'FALH0002', texto: 'agora vai' })]).gravadas, 1);
});

test('recuperação valida o grupo de cada item mesmo quando o ID se repete no lote', () => {
  const { db, reg } = cenario();
  reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G1 });
  reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G2 });
  const idProvedor = 'id-formato-desconhecido';
  const lote = [{ ...obs({ grupo: G1, id: 'LOTE0001' }), idProvedor },
    { ...obs({ grupo: G2, id: 'LOTE0002' }), idProvedor }];
  assert.deepEqual(reg.registrarRecuperacao('cn_a1', G1, lote),
    { gravadas: 1, repetidas: 0, sinalizadas: 1, descartadas: 0, falhas: 0 });
  assert.equal(conta(db, 'conversa_mensagens'), 1);
  assert.equal(sinais(db).conflito_identificador, 1);
});

// ── Protocolo atual ─────────────────────────────────────────────────────────

test('o caminho atual do atendimento continua ignorando grupos (protocolo do IA Command intacto)', () => {
  const { db } = cenario();
  db.prepare("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES ('set_a', 'emp_a', 'geral', 'Geral', ?, ?)").run(EM, EM);
  db.prepare("UPDATE canais SET uso = 'compartilhado', numero = '5565900009999', atendimento_empresa_id = 'emp_a', setor_padrao_id = 'set_a' WHERE id = 'cn_a1'").run();
  let consultas = 0;
  const atendimento = new Atendimento({ db, despachante: null, iaCommand: { decisao: async () => { consultas++; return null; } } });
  const m = { id_provedor: `false_${G1}_HHHH0001_1@lid`, id_decisao: 'HHHH0001', de: { tipo: 'grupo', valor: '120363000000000001', autor: '1' }, tipo: 'texto', texto: 'x', em: EM };
  assert.equal(atendimento.receber('cn_a1', m), null);
  assert.equal(consultas, 0);
  assert.equal(conta(db, 'atendimento_entradas_pendentes'), 0);
  assert.equal(conta(db, 'conversas'), 0);
});
