'use strict';

// Fase 1 — integração local adaptador → persistência de grupos e consulta do histórico corporativo.
// Processo do canal de verdade (runner) com o provedor SIMULADO; banco temporário (memória ou
// arquivo em pasta temporária); empresas, usuários e grupos fictícios. Sem WhatsApp, sem rede.
// Nenhuma rota expõe o histórico: o acesso (D11) e o contrato estão pendentes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { abrirBanco } = require('../backend/database');
const { SupervisorCanais } = require('../backend/canais/supervisor');
const { RegistroGrupos, aplicarEsquemaProva } = require('../backend/grupos/registro-grupo');
const { HistoricoGrupos, aplicarEsquemaAcessoProva } = require('../backend/grupos/historico');
const { permitir } = require('../backend/lib/permissoes-conversa');

const EM = '2026-11-29T12:00:00.000Z';
const G1 = '120363000000000001@g.us';
const G2 = '120363000000000002@g.us';

const esperar = async (cond, ms = 8000) => {
  const fim = Date.now() + ms;
  while (Date.now() < fim) { if (await cond()) return; await new Promise(r => setTimeout(r, 25)); }
  throw new Error('condição não atingida a tempo');
};

function obs({ grupo = G1, id = 'AAAA0001', propria = false, autor = '111122223333444@lid', texto = 'Olá', em = EM } = {}) {
  return { grupoRef: grupo, idFinal: id, propria, autor: propria ? null : autor,
    idProvedor: propria ? `true_${grupo}_${id}` : `false_${grupo}_${id}_${autor}`, tipo: 'texto', texto, em, via: propria ? 'criacao' : 'evento' };
}

function prepararBanco(arquivo = ':memory:') {
  const db = abrirBanco({ arquivo });
  const tem = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'conversas_whatsapp'").get();
  if (!tem) { aplicarEsquemaProva(db); aplicarEsquemaAcessoProva(db); }
  return db;
}

function povoar(db) {
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  for (const id of ['emp_a', 'emp_b']) ins('INSERT INTO empresas (id, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?)', id, id, EM, EM);
  const canal = db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, provedor, estado_desde, sessao_id, criado_em, atualizado_em)
    VALUES (?, ?, ?, 'wweb', ?, ?, ?, ?)`);
  canal.run('cn_a1', 'emp_a', 'A institucional', EM, 'ses_a1', EM, EM);
  canal.run('cn_a2', 'emp_a', 'A da Bia', EM, 'ses_a2', EM, EM);
  canal.run('cn_b1', 'emp_b', 'B institucional', EM, 'ses_b1', EM, EM);
  const usuarios = [['usr_ana', 'emp_a', 'atendente'], ['usr_bia', 'emp_a', 'atendente'], ['usr_adm', 'emp_a', 'admin_empresa'],
    ['usr_duda', 'emp_a', 'supervisor'], ['usr_caio', 'emp_b', 'atendente']];
  for (const [i, [id, empresa, papel]] of usuarios.entries()) {
    ins('INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?)', id, id, `55659000000${i}`, EM, EM);
    ins('INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)', `mbr_${id}`, empresa, id, papel, EM, EM);
  }
}

function habilitar(db, grupo, ...canais) {
  const inserir = db.prepare(`INSERT INTO conversa_canais (conversa_whatsapp_id, canal_id, participa, observa, primeira_vez_em, ultima_vez_em)
    VALUES (?, ?, 1, 1, ?, ?)`);
  for (const canal of canais) inserir.run(grupo.id, canal, EM, EM);
}

// ── Integração adaptador → persistência (processo do canal real, provedor simulado) ──

async function comCanal(t, { grupos, db }) {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-f2-'));
  const sup = new SupervisorCanais({ db, emitir: () => {}, log: { error() {} }, dirSessoes: path.join(pasta, 'sessoes'),
    envFilho: { IA_TALK_PROVEDOR_FORCADO: 'simulado' }, esperas: [100, 100], grupos });
  const eventos = [];
  const original = sup._doFilho.bind(sup);
  sup._doFilho = (canalId, m) => { eventos.push(m.evento); return original(canalId, m); };
  t.after(async () => { await sup.pararTodos(); fs.rmSync(pasta, { recursive: true, force: true }); });
  assert.ok(sup.iniciar('cn_a1'));
  await esperar(() => eventos.includes('estado'));
  return { sup, eventos };
}

// Marca de sincronia: uma mensagem individual simulada sai do mesmo processo depois das anteriores.
async function sincronizar(sup, eventos) {
  const antes = eventos.filter(e => e === 'mensagem').length;
  sup._comandoTeste('cn_a1', 'simular-mensagem', { de: '5565999990001', texto: 'marca' });
  await esperar(() => eventos.filter(e => e === 'mensagem').length > antes);
}

test('desligado (padrão): o processo do canal não observa grupos e nada é gravado', async (t) => {
  const db = prepararBanco();
  povoar(db);
  new RegistroGrupos({ db }).autorizarGrupo({ empresaId: 'emp_a', grupoRef: G1 });
  const { sup, eventos } = await comCanal(t, { db, grupos: null });
  sup._comandoTeste('cn_a1', 'simular-grupo', obs());
  await sincronizar(sup, eventos);
  assert.ok(!eventos.includes('observacao_grupo'), 'o filho nem repassa');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM conversa_mensagens').get().n, 0);
  // Mesmo que um evento chegasse, o supervisor sem registro ignora.
  sup._observarGrupo('cn_a1', obs({ id: 'AAAA0009' }));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM conversa_mensagens').get().n, 0);
});

test('ligado: grava o grupo corporativo, ignora repetição e grupo não autorizado; log sem conteúdo', async (t) => {
  const db = prepararBanco();
  povoar(db);
  const reg = new RegistroGrupos({ db });
  habilitar(db, reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G1 }), 'cn_a1');
  const { sup, eventos } = await comCanal(t, { db, grupos: reg });
  for (const o of [obs({ texto: 'conteúdo do grupo' }), obs({ texto: 'conteúdo do grupo' }), obs({ id: 'AAAA0002', propria: true }), obs({ grupo: G2, id: 'AAAA0003', texto: 'não autorizado' })]) {
    sup._comandoTeste('cn_a1', 'simular-grupo', o);
  }
  await sincronizar(sup, eventos);
  assert.equal(eventos.filter(e => e === 'observacao_grupo').length, 4);
  assert.deepEqual(db.prepare('SELECT direcao, origem, texto FROM conversa_mensagens ORDER BY direcao').all(),
    [{ direcao: 'entrada', origem: 'recebida', texto: 'conteúdo do grupo' }, { direcao: 'saida', origem: 'desconhecida', texto: 'Olá' }]);
  const tudo = JSON.stringify(db.prepare('SELECT * FROM conversa_mensagens').all()) + JSON.stringify(db.prepare('SELECT mensagem FROM canal_log').all());
  assert.ok(!tudo.includes('não autorizado'));
  assert.ok(!JSON.stringify(db.prepare('SELECT mensagem FROM canal_log').all()).includes('conteúdo do grupo'));
});

test('ligado: falha do banco não derruba o canal e fica no log sem conteúdo', async (t) => {
  const db = prepararBanco();
  povoar(db);
  const reg = new RegistroGrupos({ db });
  habilitar(db, reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G1 }), 'cn_a1');
  db.exec(`CREATE TRIGGER falha BEFORE INSERT ON conversa_mensagens BEGIN SELECT RAISE(ABORT, 'falha simulada'); END;`);
  const { sup, eventos } = await comCanal(t, { db, grupos: reg });
  sup._comandoTeste('cn_a1', 'simular-grupo', obs({ texto: 'segredo' }));
  await sincronizar(sup, eventos);
  const log = db.prepare("SELECT mensagem FROM canal_log WHERE tipo = 'error'").all().map(r => r.mensagem);
  assert.deepEqual(log, ['Falha ao gravar mensagem de grupo corporativo.']);
  assert.equal(db.prepare("SELECT quantidade FROM grupo_sinais WHERE motivo = 'falha_gravacao'").get().quantidade, 1);
});

test('reinício: histórico continua, repetição depois de reiniciar não duplica', async (t) => {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-f2-db-'));
  t.after(() => fs.rmSync(pasta, { recursive: true, force: true }));
  const arquivo = path.join(pasta, 'ia-talk.db');
  let db = prepararBanco(arquivo);
  povoar(db);
  let reg = new RegistroGrupos({ db });
  habilitar(db, reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G1 }), 'cn_a1');
  assert.equal(reg.registrar('cn_a1', obs({ id: 'REIN0001', texto: 'antes' })).estado, 'gravada');
  db.close();

  db = prepararBanco(arquivo);   // "reinício": novo processo, mesmas migrações, nenhum estado em memória
  reg = new RegistroGrupos({ db });
  assert.equal(reg.registrar('cn_a1', obs({ id: 'REIN0001', texto: 'antes' })).estado, 'repetida');
  assert.deepEqual(reg.registrarRecuperacao('cn_a1', G1, [obs({ id: 'REIN0001', texto: 'antes' }), obs({ id: 'REIN0002', texto: 'depois', em: '2026-11-29T12:05:00.000Z' })]),
    { gravadas: 1, repetidas: 1, sinalizadas: 0, descartadas: 0, falhas: 0 });
  const hist = new HistoricoGrupos({ db });
  hist.conceder({ empresaId: 'emp_a', canalId: 'cn_a1', usuarioId: 'usr_ana', podeVer: true });
  const conversa = hist.listarConversas({ empresaId: 'emp_a', usuarioId: 'usr_ana' })[0];
  assert.deepEqual(hist.listarMensagens({ empresaId: 'emp_a', usuarioId: 'usr_ana', conversaId: conversa.id }).mensagens.map(m => m.texto), ['antes', 'depois']);
  db.close();
});

// ── Histórico: isolamento e permissões ─────────────────────────────────────

function cenarioHistorico() {
  const db = prepararBanco();
  povoar(db);
  const reg = new RegistroGrupos({ db });
  const hist = new HistoricoGrupos({ db });
  const ca = reg.autorizarGrupo({ empresaId: 'emp_a', grupoRef: G1, nome: 'Obra Norte' });
  const cb = reg.autorizarGrupo({ empresaId: 'emp_b', grupoRef: G2, nome: 'Obra Norte (B)' });
  habilitar(db, ca, 'cn_a1', 'cn_a2');
  habilitar(db, cb, 'cn_b1');
  // A mesma mensagem vista pelos dois números da A e pelo da B; outra só pelo número da Bia.
  reg.registrar('cn_a1', obs({ id: 'HIST0001', texto: 'pelos dois' }));
  reg.registrar('cn_a2', obs({ id: 'HIST0001', texto: 'pelos dois' }));
  reg.registrar('cn_a2', obs({ id: 'HIST0002', texto: 'só no número da Bia', em: '2026-11-29T12:01:00.000Z' }));
  reg.registrar('cn_b1', obs({ grupo: G2, id: 'HIST0001', texto: 'da empresa B' }));
  hist.conceder({ empresaId: 'emp_a', canalId: 'cn_a1', usuarioId: 'usr_ana', podeVer: true });
  hist.conceder({ empresaId: 'emp_a', canalId: 'cn_a2', usuarioId: 'usr_bia', podeVer: true, podeEnviar: true });
  hist.conceder({ empresaId: 'emp_b', canalId: 'cn_b1', usuarioId: 'usr_caio', podeVer: true, podeEnviar: true });
  return { db, reg, hist, ca, cb };
}
const textos = (r) => (r ? r.mensagens.map(m => m.texto) : null);

test('isolamento entre empresas: a mesma conversa ou grupo nunca aparece na outra empresa', () => {
  const { hist, ca, cb } = cenarioHistorico();
  assert.deepEqual(textos(hist.listarMensagens({ empresaId: 'emp_b', usuarioId: 'usr_caio', conversaId: cb.id })), ['da empresa B']);
  for (const [empresaId, usuarioId, conversaId] of [['emp_b', 'usr_caio', ca.id], ['emp_a', 'usr_caio', ca.id], ['emp_b', 'usr_ana', cb.id], ['emp_a', 'usr_ana', cb.id], ['emp_b', 'usr_ana', ca.id]]) {
    assert.equal(hist.listarMensagens({ empresaId, usuarioId, conversaId }), null, `${empresaId}/${usuarioId}/${conversaId}`);
  }
  assert.deepEqual(hist.listarConversas({ empresaId: 'emp_b', usuarioId: 'usr_ana' }), []);
  assert.deepEqual(hist.listarConversas({ empresaId: 'emp_a', usuarioId: 'usr_ana' }).map(c => c.nome), ['Obra Norte']);
});

test('isolamento entre usuários: cada um vê só o que o número autorizado a ele observou', () => {
  const { hist, ca } = cenarioHistorico();
  const ana = hist.listarMensagens({ empresaId: 'emp_a', usuarioId: 'usr_ana', conversaId: ca.id });
  const bia = hist.listarMensagens({ empresaId: 'emp_a', usuarioId: 'usr_bia', conversaId: ca.id });
  assert.deepEqual(textos(ana), ['pelos dois']);
  assert.deepEqual(textos(bia), ['pelos dois', 'só no número da Bia']);
  // A cópia da Bia é possível duplicata da cópia vista pela Ana, que a Bia não vê: a marca some para ela.
  assert.equal(bia.mensagens[0].possivel_duplicata_de, null);
  assert.deepEqual(ana.canais, ['cn_a1']);
  // Papel não concede nada (D11 pendente): admin e supervisor sem autorização por número não veem.
  for (const usuarioId of ['usr_adm', 'usr_duda']) assert.equal(hist.listarMensagens({ empresaId: 'emp_a', usuarioId, conversaId: ca.id }), null);
});

test('possíveis duplicatas visíveis ao mesmo usuário aparecem as duas, com a marca', () => {
  const { hist, ca } = cenarioHistorico();
  hist.conceder({ empresaId: 'emp_a', canalId: 'cn_a2', usuarioId: 'usr_ana', podeVer: true });
  const r = hist.listarMensagens({ empresaId: 'emp_a', usuarioId: 'usr_ana', conversaId: ca.id });
  assert.deepEqual(textos(r), ['pelos dois', 'pelos dois', 'só no número da Bia']);
  assert.equal(r.mensagens.filter(m => m.possivel_duplicata_de).length, 1);
  assert.deepEqual(r.canais.sort(), ['cn_a1', 'cn_a2']);
});

test('usuário inativado, vínculo inativo, empresa inativa e autorização revogada perdem acesso na hora', () => {
  const { db, hist, ca } = cenarioHistorico();
  const ver = () => hist.podeVer({ empresaId: 'emp_a', usuarioId: 'usr_ana', conversaId: ca.id });
  assert.equal(ver(), true);
  for (const [sql, volta] of [
    ["UPDATE usuarios SET situacao = 'inativo' WHERE id = 'usr_ana'", "UPDATE usuarios SET situacao = 'ativo' WHERE id = 'usr_ana'"],
    ["UPDATE membros SET situacao = 'inativo' WHERE usuario_id = 'usr_ana'", "UPDATE membros SET situacao = 'ativo' WHERE usuario_id = 'usr_ana'"],
    ["UPDATE empresas SET situacao = 'inativa' WHERE id = 'emp_a'", "UPDATE empresas SET situacao = 'ativa' WHERE id = 'emp_a'"],
  ]) {
    db.exec(sql);
    assert.equal(ver(), false, sql);
    db.exec(volta);
    assert.equal(ver(), true);
  }
  assert.equal(hist.revogar({ empresaId: 'emp_a', canalId: 'cn_a1', usuarioId: 'usr_ana' }), 1);
  assert.equal(ver(), false);
  hist.conceder({ empresaId: 'emp_a', canalId: 'cn_a1', usuarioId: 'usr_ana', podeVer: true });
  assert.equal(ver(), true);
  // Inativação do consultor (§1.5): revoga tudo; reativar a pessoa não devolve o acesso sozinho.
  assert.equal(hist.revogarDoUsuario('usr_bia', 'emp_a'), 1);
  assert.equal(hist.podeVer({ empresaId: 'emp_a', usuarioId: 'usr_bia', conversaId: ca.id }), false);
  assert.equal(hist.podeEnviar({ empresaId: 'emp_a', usuarioId: 'usr_bia', conversaId: ca.id, canalId: 'cn_a2' }), false);
  // O histórico fica.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM conversa_mensagens WHERE conversa_whatsapp_id = ?').get(ca.id).n, 3);
});

test('número que saiu do grupo: não vê nem envia por ele; histórico fica; voltar restabelece', () => {
  const { db, reg, hist, ca } = cenarioHistorico();
  const ctx = { empresaId: 'emp_a', usuarioId: 'usr_bia', conversaId: ca.id };
  assert.equal(hist.podeEnviar({ ...ctx, canalId: 'cn_a2' }), true);
  assert.deepEqual(reg.registrarParticipacao('cn_a2', G1, false), { estado: 'registrada' });
  assert.equal(hist.podeVer(ctx), false);
  assert.equal(hist.podeEnviar({ ...ctx, canalId: 'cn_a2' }), false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM conversa_mensagens').get().n, 4);
  // A Ana (outro número, ainda no grupo) continua vendo o que o número dela observou.
  assert.deepEqual(textos(hist.listarMensagens({ ...ctx, usuarioId: 'usr_ana' })), ['pelos dois']);
  reg.registrarParticipacao('cn_a2', G1, true);
  assert.equal(hist.podeEnviar({ ...ctx, canalId: 'cn_a2' }), true);
  // Saída de grupo não corporativo não cria nada.
  assert.equal(reg.registrarParticipacao('cn_a2', '120363000000000003@g.us', false).estado, 'descartada');
});

test('envio só pelo número correto: ver e enviar no mesmo número, da empresa e no grupo', () => {
  const { db, hist, ca } = cenarioHistorico();
  const pode = (usuarioId, canalId, empresaId = 'emp_a') => hist.podeEnviar({ empresaId, usuarioId, conversaId: ca.id, canalId });
  assert.equal(pode('usr_bia', 'cn_a2'), true);
  assert.equal(pode('usr_bia', 'cn_a1'), false, 'número de outra pessoa');
  assert.equal(pode('usr_ana', 'cn_a1'), false, 'só vê');
  assert.equal(pode('usr_caio', 'cn_b1'), false, 'número da outra empresa');
  assert.equal(pode('usr_caio', 'cn_b1', 'emp_b'), false, 'conversa da outra empresa');
  assert.equal(pode('usr_bia', undefined), false);
  // Só enviar, sem ver: não envia.
  hist.conceder({ empresaId: 'emp_a', canalId: 'cn_a1', usuarioId: 'usr_duda', podeEnviar: true });
  assert.equal(pode('usr_duda', 'cn_a1'), false);
  // Número de outra empresa enfiado na conversa (dado incoerente): não vale nem para quem tem autorização nele.
  assert.throws(() => db.prepare("INSERT INTO conversa_canais (conversa_whatsapp_id, canal_id, participa, primeira_vez_em, ultima_vez_em) VALUES (?, 'cn_b1', 1, ?, ?)").run(ca.id, EM, EM));
  assert.equal(pode('usr_duda', 'cn_b1'), false);
  assert.equal(hist.podeVer({ empresaId: 'emp_a', usuarioId: 'usr_duda', conversaId: ca.id }), false);
});

test('paginação do histórico: ordem estável, sem repetir nem pular', () => {
  const { reg, hist, ca } = cenarioHistorico();
  for (let i = 3; i <= 7; i++) reg.registrar('cn_a1', obs({ id: `PAGI000${i}`, texto: `m${i}`, em: `2026-11-29T12:0${i}:00.000Z` }));
  const ctx = { empresaId: 'emp_a', usuarioId: 'usr_ana', conversaId: ca.id, limite: 2 };
  const vistas = [];
  let antes = null; let paginas = 0;
  for (;;) {
    const r = hist.listarMensagens({ ...ctx, antes });
    vistas.unshift(...r.mensagens.map(m => m.texto));
    paginas++;
    if (!r.mais) break;
    antes = { em: r.mensagens[0].em, id: r.mensagens[0].id };
  }
  assert.deepEqual(vistas, ['pelos dois', 'm3', 'm4', 'm5', 'm6', 'm7']);
  assert.equal(paginas, 3);
  assert.equal(hist.listarMensagens({ ...ctx, limite: 10_000 }).mensagens.length, 6, 'limite máximo respeitado sem quebrar');
});

test('regra de ver coincide com a biblioteca do Codex (só neste teste; a biblioteca não está ligada)', () => {
  const { db, reg, hist, ca } = cenarioHistorico();
  reg.registrarParticipacao('cn_a1', G1, true);
  hist.revogar({ empresaId: 'emp_a', canalId: 'cn_a2', usuarioId: 'usr_bia' });
  hist.conceder({ empresaId: 'emp_a', canalId: 'cn_a1', usuarioId: 'usr_duda', podeVer: false, podeEnviar: true });
  db.exec("UPDATE membros SET situacao = 'inativo' WHERE usuario_id = 'usr_adm'");
  hist.conceder({ empresaId: 'emp_a', canalId: 'cn_a1', usuarioId: 'usr_adm', podeVer: true });
  const participantes = db.prepare('SELECT canal_id FROM conversa_canais WHERE conversa_whatsapp_id = ? AND participa = 1').all(ca.id).map(r => r.canal_id);
  for (const usuarioId of ['usr_ana', 'usr_bia', 'usr_adm', 'usr_duda', 'usr_caio']) {
    const u = db.prepare(`SELECT u.situacao AS us, m.situacao AS ms, m.empresa_id FROM usuarios u LEFT JOIN membros m ON m.usuario_id = u.id AND m.empresa_id = 'emp_a' WHERE u.id = ?`).get(usuarioId);
    const autorizacoes = db.prepare('SELECT * FROM canal_autorizacoes WHERE usuario_id = ?').all(usuarioId).map(a => ({
      empresaId: 'emp_a', usuarioId, canalId: a.canal_id, ativa: a.revogada_em === null,
      empresaVinculada: !!db.prepare("SELECT 1 FROM canais WHERE id = ? AND empresa_dona_id = 'emp_a'").get(a.canal_id),
      podeVer: a.pode_ver === 1, podeEnviar: a.pode_enviar === 1 }));
    const esperado = permitir({ empresaId: 'emp_a', usuarioId, usuarioAtivo: u.us === 'ativo' && u.ms === 'ativo', acao: 'ver',
      conversa: { empresaId: 'emp_a', tipo: 'grupo', canaisParticipantes: participantes }, autorizacoes });
    assert.equal(hist.podeVer({ empresaId: 'emp_a', usuarioId, conversaId: ca.id }), esperado, usuarioId);
  }
});
