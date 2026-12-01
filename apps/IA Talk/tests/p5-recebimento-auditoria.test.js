'use strict';

// Auditoria do recebimento (contratos §16): o ponto de controle só avança com destino gravado; falha
// vira fila de nova tentativa e ocorrência consultável; reinício recupera a partir da falha; mensagens
// fora de ordem e repetidas; resposta pelo celular só com atendimento aberto (e, no número
// compartilhado, com a confirmação do IA Command); grupo só corporativo e ativo; anexo não guardado
// com motivo claro; lacunas do WhatsApp declaradas. Banco em memória, sem WhatsApp de verdade.

const fs = require('fs');
const os = require('os');
const path = require('path');
const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-p5-'));
process.env.IA_TALK_DATA_DIR = pasta; // arquivos de mídia na pasta do teste

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { SupervisorCanais } = require('../backend/canais/supervisor');
const { Atendimento } = require('../backend/atendimento/servico');
const { RegistroGrupos } = require('../backend/grupos/registro-grupo');
const { ProvedorWweb, MARGEM_RECUPERACAO_SEG } = require('../backend/provedores/wweb');
const recebimento = require('../backend/recebimento');
const armazem = require('../backend/midias/armazem');
const repo = require('../backend/atendimento/repositorio');
const { agora } = require('../backend/ids');

cifra.definirChaveParaTeste(crypto.randomBytes(32));
test.after(() => fs.rmSync(pasta, { recursive: true, force: true }));

const T0 = Math.floor((Date.now() - 2 * 3600_000) / 60_000) * 60_000; // dentro da janela de 24 h do WhatsApp
const em = (min) => new Date(T0 + min * 60_000).toISOString();
const GRUPO = '120363000000000099@g.us';
const MP4 = Buffer.concat([Buffer.from('00000018', 'hex'), Buffer.from('ftypisom\x00\x00\x02\x00isommp42', 'ascii'), Buffer.alloc(64)]);

// Duas empresas, cada uma com um setor e um número de atendimento; A tem ainda um número compartilhado.
function montar({ iaCommand = null } = {}) {
  const db = abrirBanco({ arquivo: ':memory:' });
  const t = agora();
  for (const [id, ap] of [['emp_a', 'aa'], ['emp_b', 'bb']]) {
    db.prepare("INSERT INTO empresas (id, nome, apelido, situacao, criado_em, atualizado_em) VALUES (?, ?, ?, 'ativa', ?, ?)").run(id, id, ap, t, t);
    db.prepare('INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(`set_${ap}`, id, `suporte-${ap}`, `Suporte ${ap}`, t, t);
  }
  const canal = (id, emp, setor, uso, numero) => db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, provedor, estado, estado_desde, ligado, sessao_id,
      criado_em, atualizado_em, recebimento_modo, uso, atendimento_empresa_id, setor_padrao_id, numero) VALUES (?, ?, ?, 'wweb', 'conectado', ?, 1, ?, ?, ?, 'todos', ?, ?, ?, ?)`)
    .run(id, emp, id, t, `s_${id}`, t, t, uso, emp, setor, numero);
  canal('cn_a', 'emp_a', 'set_aa', 'atendimento', '5565900000001');
  canal('cn_b', 'emp_b', 'set_bb', 'atendimento', '5565900000002');
  canal('cn_comp', 'emp_a', 'set_aa', 'compartilhado', '5565900000003');
  const avisos = [];
  const atendimento = new Atendimento({ db, iaCommand, aoAviso: (c, txt) => avisos.push([c, txt]) });
  const sup = new SupervisorCanais({ db, emitir: () => {}, log: { error() {} } });
  sup.aoReceber = (canalId, m) => atendimento.receber(canalId, m);
  sup.aoSaidaExterna = (canalId, s) => atendimento.registrarSaidaExterna(canalId, s);
  sup.esperaSaidaPropriaMs = 5;
  return { db, atendimento, sup, avisos };
}

const msg = (id, minuto, extra = {}) => ({ id_provedor: `false_5565999981001@c.us_${id}`, id_decisao: id, de: { tipo: 'telefone', valor: '5565999981001' },
  tipo: 'texto', texto: `texto ${id}`, nome: 'Cliente', em: em(minuto), ...extra });
const ponto = (db, canal = 'cn_a') => db.prepare('SELECT recebido_ate FROM canais WHERE id = ?').get(canal).recebido_ate;
const itens = (db) => db.prepare("SELECT texto, direcao, autor_nome, id_provedor FROM conversa_itens WHERE categoria = 'mensagem' ORDER BY em, rowid").all();

test('ponto de controle: avança só depois da gravação; falha segura o ponto e fica consultável', () => {
  const { db, sup, atendimento } = montar();
  sup._receber('cn_a', msg('M1', 0));
  assert.equal(ponto(db), em(0));
  // Banco recusa a gravação E a fila de nova tentativa: a mensagem não tem destino durável.
  const original = atendimento.receber.bind(atendimento);
  atendimento.receber = () => { throw new Error('disco cheio'); };
  sup._receber('cn_a', msg('M2', 2));
  assert.equal(ponto(db), em(0), 'não avança sobre a falha');
  atendimento.receber = original;
  sup._receber('cn_a', msg('M3', 5)); // mais nova, gravada: o ponto não passa da falha (piso)
  assert.ok(ponto(db) < em(2), 'piso: o ponto fica antes da mensagem que falhou');
  const oc = recebimento.listar(db, 'emp_a');
  assert.equal(oc.length, 1);
  assert.equal(oc[0].tipo, 'falha_gravacao');
  assert.equal(oc[0].mensagem_em, em(2));
  assert.doesNotMatch(JSON.stringify(oc), /texto M2|5565999981001/, 'sem conteúdo nem telefone');
  // Reinício: o novo processo recupera a partir da falha mais antiga, não do ponto.
  const dados = sup._dadosDeInicio('cn_a');
  assert.equal(dados.recuperar_desde, em(2) < ponto(db) ? em(2) : ponto(db));
  assert.ok(dados.recuperar_desde <= em(2));
  // A recuperação traz M2 de novo e grava: a ocorrência é resolvida e o ponto volta a andar.
  sup.pisos.delete('cn_a');
  sup._receber('cn_a', msg('M2', 2));
  assert.deepEqual(itens(db).map(i => i.texto), ['texto M1', 'texto M2', 'texto M3']);
  assert.equal(recebimento.listar(db, 'emp_a').length, 0);
  assert.equal(recebimento.listar(db, 'emp_a', { situacao: 'resolvidas' })[0].resolucao, 'gravada');
  sup._receber('cn_a', msg('M4', 6));
  assert.equal(ponto(db), em(6));
});

test('falha que sai da janela de 24 h vira lacuna declarada (não se promete recuperar)', () => {
  const { db, sup } = montar();
  const velha = new Date(Date.now() - 25 * 3600_000).toISOString();
  recebimento.registrar(db, { empresaId: 'emp_a', canalId: 'cn_a', escopo: 'individual', tipo: 'falha_gravacao', motivo: 'erro_banco', chave: 'k1', mensagemEm: velha });
  const dados = sup._dadosDeInicio('cn_a');
  assert.notEqual(dados.recuperar_desde, velha);
  const r = recebimento.listar(db, 'emp_a', { situacao: 'resolvidas' })[0];
  assert.equal(r.resolucao, 'fora_da_janela');
  assert.match(r.detalhe, /lacuna/);
});

test('canal de atendimento: gravação que falha vai para a fila de nova tentativa (durável) e é retomada', async () => {
  const { db, sup, atendimento } = montar();
  const gravar = atendimento._gravarEntrada.bind(atendimento);
  atendimento._gravarEntrada = () => { throw new Error('SQLITE_BUSY'); };
  sup._receber('cn_a', msg('F1', 1));
  assert.equal(ponto(db), em(1), 'fila de nova tentativa gravada = destino durável: o ponto avança');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM atendimento_entradas_pendentes').get().n, 1);
  assert.equal(recebimento.listar(db, 'emp_a')[0].motivo, 'erro_banco');
  atendimento._gravarEntrada = gravar;
  await atendimento.retomarPendentes();
  assert.deepEqual(itens(db).map(i => i.texto), ['texto F1']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM atendimento_entradas_pendentes').get().n, 0);
  assert.equal(recebimento.listar(db, 'emp_a').length, 0, 'ocorrência resolvida');
  // Pendente de canal de atendimento com mais de 30 min continua sendo tentado (não é decisão do IA Command).
  atendimento._gravarEntrada = () => { throw new Error('SQLITE_BUSY'); };
  sup._receber('cn_a', msg('F2', 2));
  db.prepare("UPDATE atendimento_entradas_pendentes SET criada_em = ?").run(new Date(Date.now() - 3600_000).toISOString());
  atendimento._gravarEntrada = gravar;
  await atendimento.retomarPendentes();
  assert.equal(itens(db).length, 2);
});

test('repetição, fora de ordem e concorrência: a mesma mensagem nunca vira dois itens', () => {
  const { db, sup } = montar();
  sup._receber('cn_a', msg('A', 10));
  sup._receber('cn_a', msg('B', 8)); // chegou depois, com horário anterior (represada no WhatsApp)
  sup._receber('cn_a', msg('A', 10)); // repetida pelo evento e pela recuperação
  assert.deepEqual(itens(db).map(i => i.texto), ['texto B', 'texto A']);
  assert.equal(ponto(db), em(10), 'o ponto nunca recua');
});

test('provedor: recupera a partir da falha com margem, em ordem; lacunas do WhatsApp ficam declaradas', async () => {
  const agoraSeg = Math.floor(Date.now() / 1000);
  const desde = new Date((agoraSeg - 3600) * 1000).toISOString();
  const p = new ProvedorWweb({ canal: { id: 'cn_t', sessao_id: 's', recuperar_desde: desde, conversas_abertas: [], capturar_saidas: true }, dirSessoes: '.' });
  p._aceitarApos = agoraSeg - 3600 - MARGEM_RECUPERACAO_SEG;
  const mk = (id, seg, extra = {}) => ({ from: '5565999981001@c.us', type: 'chat', body: id, timestamp: seg, id: { id, _serialized: `false_x_${id}` }, _data: {}, getContact: async () => null, ...extra });
  const lacunas = []; const recebidas = [];
  p.on('lacuna', l => lacunas.push(l.motivo));
  p.on('mensagem', m => recebidas.push(m.texto));
  const muitas = Array.from({ length: 201 }, (_, i) => ({ isGroup: false, unreadCount: 1, id: { _serialized: `55659${String(i).padStart(8, '0')}@c.us` }, fetchMessages: async () => [] }));
  p.client = { getChats: async () => [
    { isGroup: false, unreadCount: 70, id: { _serialized: '5565999981001@c.us' }, fetchMessages: async () => [mk('dentro_da_margem', agoraSeg - 3600 - 300), mk('antiga', agoraSeg - 3600 - 2 * MARGEM_RECUPERACAO_SEG), mk('nova', agoraSeg - 60)] },
    ...muitas,
  ] };
  await p._recuperarNaoLidas();
  assert.deepEqual(recebidas, ['dentro_da_margem', 'nova'], 'margem cobre a mensagem represada; antes dela, não');
  assert.ok(lacunas.includes('limite_conversas'), 'mais de 200 conversas com não lidas');
  assert.ok(lacunas.includes('limite_por_conversa'), 'mais de 50 não lidas numa conversa');
});

test('provedor: entrada processada uma de cada vez (mídia lenta não deixa a mais nova passar à frente)', async () => {
  const p = new ProvedorWweb({ canal: { id: 'cn_t', sessao_id: 's' }, dirSessoes: '.' });
  const ordem = [];
  p.on('mensagem', m => ordem.push(m.id_decisao));
  let liberar;
  const lenta = { from: '5565999981001@c.us', type: 'image', hasMedia: true, body: '', timestamp: 1, id: { id: 'LENTA', _serialized: 'false_x_LENTA' }, _data: {},
    getContact: async () => null, downloadMedia: () => new Promise(r => { liberar = () => r({ data: Buffer.from('x').toString('base64'), filename: 'a.png' }); }) };
  const rapida = { from: '5565999981001@c.us', type: 'chat', body: 'oi', timestamp: 2, id: { id: 'RAPIDA', _serialized: 'false_x_RAPIDA' }, _data: {}, getContact: async () => null };
  // Mesmo encadeamento do evento 'message' do cliente (provedores/wweb.js).
  const chegar = (m) => { p._filaIndividual = (p._filaIndividual || Promise.resolve()).then(() => p._receber(m)); return p._filaIndividual; };
  chegar(lenta); const fim = chegar(rapida);
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(ordem, [], 'a rápida espera a lenta');
  liberar();
  await fim;
  assert.deepEqual(ordem, ['LENTA', 'RAPIDA']);
});

test('resposta pelo celular: entra só com atendimento aberto; o envio do próprio Talk não duplica', async () => {
  const { db, sup, atendimento } = montar();
  sup._receber('cn_a', msg('E1', 1));
  const cv = db.prepare('SELECT id FROM conversas').get();
  const saida = (id, extra = {}) => ({ id_provedor: `true_5565999981001@c.us_${id}`, id_decisao: id, para: '5565999981001', tipo: 'texto', texto: `resposta ${id}`, em: em(3), ...extra });
  assert.equal((await atendimento.registrarSaidaExterna('cn_a', saida('C1'))).estado, 'gravada');
  const it = itens(db).find(i => i.texto === 'resposta C1');
  assert.equal(it.direcao, 'saida');
  assert.equal(it.autor_nome, 'Pelo celular (fora do IA Talk)');
  const item = repo.paraItem(db.prepare(`${'SELECT i.*, NULL AS mensagem_estado, NULL AS contato_nome, NULL AS md_nome'} FROM conversa_itens i WHERE texto = 'resposta C1'`).get());
  assert.deepEqual([item.estado, item.fora_da_central], ['enviada', true]);
  assert.equal((await atendimento.registrarSaidaExterna('cn_a', saida('C1'))).estado, 'repetida');
  // Envio da fila do Talk (o id volta pelo despachante): é do Talk, nunca vira "celular".
  db.prepare(`INSERT INTO mensagens (id, empresa_id, canal_id, origem, destino, tipo, conteudo, estado, id_provedor, criada_em, atualizada_em)
    VALUES ('msg_talk', 'emp_a', 'cn_a', 'atendimento', '5565999981001', 'texto', 'pela central', 'enviada', ?, ?, ?)`).run('true_5565999981001@c.us_T1', em(4), em(4));
  assert.equal((await atendimento.registrarSaidaExterna('cn_a', saida('T1'))).estado, 'do_talk');
  // Sem atendimento aberto (encerrado) ou para outro contato: não registra.
  db.prepare("UPDATE conversas SET situacao = 'encerrada', encerrada_em = ? WHERE id = ?").run(em(5), cv.id);
  assert.equal((await atendimento.registrarSaidaExterna('cn_a', saida('C2'))).estado, 'sem_atendimento');
  assert.equal(itens(db).filter(i => i.direcao === 'saida').length, 1);
  // Pelo supervisor (evento do processo do canal): espera o envio e decide.
  db.prepare("UPDATE conversas SET situacao = 'aberta', encerrada_em = NULL WHERE id = ?").run(cv.id);
  sup._doFilho('cn_a', { evento: 'saida_externa', dados: saida('C3') });
  await new Promise(r => setTimeout(r, 50));
  assert.ok(itens(db).some(i => i.texto === 'resposta C3'));
});

test('número compartilhado: resposta própria só entra com confirmação do IA Command; conversa do assistente nunca', async () => {
  let estado = { canal_encontrado: true, repassar_ligado: true, autorizado: true, em_atendimento: false };
  const iaCommand = { mensagem: async () => estado, decisao: async () => ({ canal_encontrado: true, repassar_ligado: true, dono: 'talk' }) };
  const { db, atendimento } = montar({ iaCommand });
  // Conversa do Talk no compartilhado (dono = talk).
  atendimento.receber('cn_comp', { ...msg('S1', 1) });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversas WHERE canal_id = 'cn_comp'").get().n, 1);
  const saida = (id) => ({ id_provedor: `true_5565999981001@c.us_${id}`, id_decisao: id, para: '5565999981001', tipo: 'texto', texto: `resposta ${id}`, em: em(3) });
  // Autorizado no IA Command e sem atendimento humano lá: pode ser o assistente → não grava.
  assert.equal((await atendimento.registrarSaidaExterna('cn_comp', saida('X1'))).estado, 'nao_vinculada');
  assert.equal(recebimento.listar(db, 'emp_a')[0].tipo, 'saida_nao_vinculada');
  // IA Command fora: também não grava.
  estado = null;
  assert.equal((await atendimento.registrarSaidaExterna('cn_comp', saida('X2'))).estado, 'nao_vinculada');
  // Em atendimento humano lá: grava.
  estado = { canal_encontrado: true, repassar_ligado: true, autorizado: true, em_atendimento: true };
  assert.equal((await atendimento.registrarSaidaExterna('cn_comp', saida('X3'))).estado, 'gravada');
  // Decisão pendente do contato (o assistente pode estar respondendo): não grava.
  db.prepare("INSERT INTO atendimento_entradas_pendentes (canal_id, mensagem_id, dados, criada_em) VALUES ('cn_comp', 'pend1', ?, ?)").run(JSON.stringify(msg('P1', 4)), agora());
  assert.equal((await atendimento.registrarSaidaExterna('cn_comp', saida('X4'))).estado, 'nao_vinculada');
  // Pessoa sem conversa do Talk (só do IA Command): nunca entra.
  const outro = { ...saida('X5'), para: '5565988887777' };
  assert.equal((await atendimento.registrarSaidaExterna('cn_comp', outro)).estado, 'sem_atendimento');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversa_itens WHERE direcao = 'saida'").get().n, 1);
});

test('isolamento: ocorrências e respostas ficam na empresa do canal', async () => {
  const { db, sup, atendimento } = montar();
  sup._receber('cn_b', msg('B1', 1));
  const r = await atendimento.registrarSaidaExterna('cn_a', { id_provedor: 'true_x_Z', para: '5565999981001', tipo: 'texto', texto: 'z', em: em(2) });
  assert.equal(r.estado, 'sem_atendimento', 'a conversa aberta é da outra empresa, em outro número');
  sup._lacuna('cn_b', { motivo: 'limite_conversas', detalhe: 'teste' });
  assert.equal(recebimento.listar(db, 'emp_a').length, 0);
  assert.equal(recebimento.listar(db, 'emp_b').length, 1);
});

// ── Grupos ──────────────────────────────────────────────────────────────────
function grupo(db, { situacao = 'ativa', importacao = 'corporativa', empresa = 'emp_a', canal = 'cn_a' } = {}) {
  const t = agora();
  db.prepare(`INSERT INTO conversas_whatsapp (id, empresa_id, tipo, grupo_ref, nome, importacao, situacao, classificada_em, criada_em, atualizada_em)
    VALUES ('cw_g', ?, 'grupo', ?, 'Obra', ?, ?, ?, ?, ?)`).run(empresa, GRUPO, importacao, situacao, em(-60), t, t);
  db.prepare(`INSERT INTO conversa_canais (conversa_whatsapp_id, canal_id, participa, observa, primeira_vez_em, ultima_vez_em) VALUES ('cw_g', ?, 1, 1, ?, ?)`).run(canal, em(-60), em(-60));
}
const obs = (id, minuto, extra = {}) => ({ grupoRef: GRUPO, idProvedor: `false_${GRUPO}_${id}_5565999991111@c.us`, idFinal: id, propria: false,
  autor: '5565999991111@c.us', tipo: 'texto', texto: `grupo ${id}`, em: em(minuto), via: 'evento', ...extra });

test('grupo: só corporativo e ativo grava; detectado ou inativo não guarda conteúdo', () => {
  const { db } = montar();
  const reg = new RegistroGrupos({ db });
  assert.equal(reg.registrar('cn_a', obs('G0', 1)).estado, 'descartada', 'grupo apenas detectado');
  grupo(db, { situacao: 'inativa' });
  assert.equal(reg.registrar('cn_a', obs('G1', 1)).estado, 'descartada');
  db.prepare("UPDATE conversas_whatsapp SET situacao = 'ativa'").run();
  assert.equal(reg.registrar('cn_a', obs('G2', 2)).estado, 'gravada');
  assert.equal(reg.registrar('cn_b', obs('G3', 3)).estado, 'descartada', 'canal de outra empresa não grava no grupo da empresa A');
  assert.deepEqual(db.prepare('SELECT texto FROM conversa_mensagens').all().map(r => r.texto), ['grupo G2']);
});

test('grupo: falha de gravação fica consultável com horário, segura a recuperação do grupo e é resolvida', () => {
  const { db, sup } = montar();
  grupo(db);
  sup.grupos = new RegistroGrupos({ db });
  const reg = sup.grupos;
  assert.equal(reg.registrar('cn_a', obs('OK1', 1)).estado, 'gravada');
  const gravar = reg._gravar.bind(reg);
  reg._gravar = () => { throw new Error('SQLITE_FULL'); };
  assert.equal(reg.registrar('cn_a', obs('FALHA', 2)).estado, 'falhou');
  reg._gravar = gravar;
  assert.equal(reg.registrar('cn_a', obs('OK2', 5)).estado, 'gravada');
  const oc = recebimento.listar(db, 'emp_a');
  assert.deepEqual([oc[0].escopo, oc[0].tipo, oc[0].mensagem_em, oc[0].grupo_nome], ['grupo', 'falha_gravacao', em(2), 'Obra']);
  const dados = sup._dadosDeInicio('cn_a');
  assert.equal(dados.grupos_recuperacao[0].ponto, em(2), 'a recuperação do grupo começa na falha, não no ponto mais novo');
  assert.equal(reg.registrar('cn_a', { ...obs('FALHA', 2), via: 'recuperacao' }).estado, 'gravada');
  assert.equal(recebimento.listar(db, 'emp_a').length, 0);
});

// ── Mídia ───────────────────────────────────────────────────────────────────
test('mídia recebida: vídeo é guardado (envio continua recusando); falha de disco e de download não fingem guarda', () => {
  const { db, sup } = montar();
  sup._receber('cn_a', msg('V1', 1, { tipo: 'video', texto: '', arquivo: { nome: 'obra.mp4', base64: MP4.toString('base64') } }));
  const md = db.prepare('SELECT * FROM midias').get();
  assert.equal(md.mime, 'video/mp4');
  assert.ok(md.caminho, 'guardado cifrado');
  assert.equal(armazem.tipoDoMime(md.mime), 'video');
  assert.throws(() => armazem.conferirArquivo(MP4), /não pode ser enviado/, 'enviar vídeo continua fora');
  // Disco recusa a escrita: a mensagem entra, o anexo aparece indisponível com motivo claro.
  const escrever = fs.writeFileSync;
  fs.writeFileSync = (alvo, ...a) => { if (String(alvo).endsWith('.bin')) { const e = new Error('sem espaço'); e.code = 'ENOSPC'; throw e; } return escrever(alvo, ...a); };
  try { sup._receber('cn_a', msg('V2', 2, { tipo: 'imagem', texto: '', arquivo: { nome: 'foto.mp4', base64: MP4.toString('base64') } })); } finally { fs.writeFileSync = escrever; }
  sup._receber('cn_a', msg('V3', 3, { tipo: 'documento', texto: '', arquivo_falha: { motivo: 'falhou', detalhe: 'tempo_esgotado', nome: 'grande.pdf', tamanho: 0 } }));
  const linhas = db.prepare('SELECT * FROM midias WHERE caminho IS NULL ORDER BY criada_em, rowid').all();
  assert.deepEqual(linhas.map(l => [l.motivo, l.motivo_detalhe]), [['falhou', 'erro_armazenamento'], ['falhou', 'tempo_esgotado']]);
  const publico = armazem.paraMidia(linhas[0]);
  assert.equal(publico.disponivel, false);
  assert.match(publico.motivo_texto, /não foi guardado/);
  assert.equal(itens(db).length, 3, 'as três mensagens entraram');
  assert.equal(recebimento.listar(db, 'emp_a', { tipo: 'midia_nao_guardada' }).length, 2);
  assert.equal(ponto(db), em(3));
});
