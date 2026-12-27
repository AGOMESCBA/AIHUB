'use strict';

// Grupos corporativos (§15): migration 17 em banco fictício na versão 16 e rotas no servidor real
// (banco temporário, dados fictícios). Sem WhatsApp: o supervisor é um falso que registra qualquer
// chamada — nenhuma rota de grupo pode conectar, parar ou trocar sessão.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco, aplicarMigracoes } = require('../backend/database');
const MIGRACOES = require('../backend/database/migrations');
const { criarApp } = require('../backend/servidor');
const { Atendimento } = require('../backend/atendimento/servico');
const sessoes = require('../backend/acesso/sessoes');
const grupos = require('../backend/grupos-corporativos');
const { novoId, agora } = require('../backend/ids');

cifra.definirChaveParaTeste(crypto.randomBytes(32));

let pasta; let db; let servidor; let base;
const chamadasSupervisor = [];
let seq = 5565900007000;
const supervisorFalso = new Proxy({}, { get: (_alvo, nome) => (nome === 'then' ? undefined : (...a) => { chamadasSupervisor.push(String(nome)); return nome === 'temSessao' ? false : nome === 'listarParticipantesGrupo' ? { ok: true, itens: [{ identificacao: '+5565999995117', forma: 'telefone', administrador: false }] } : undefined; }) });

test.before(async () => {
  pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-f9-'));
  db = abrirBanco({ arquivo: path.join(pasta, 'talk.db') });
  servidor = http.createServer(criarApp({ db, log: { error() {} }, atendimento: new Atendimento({ db }), supervisor: supervisorFalso, transportes: { whatsapp: async () => ({ ok: false }) } }));
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}`;
});
test.after(async () => {
  await new Promise(r => servidor.close(r));
  db.close();
  // No Windows o arquivo do banco pode ficar preso por instantes depois do close (EPERM): tenta de novo.
  fs.rmSync(pasta, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const ir = (token) => async (caminho, { metodo = 'GET', corpo } = {}) => {
  const r = await fetch(`${base}/app/ia-talk/api/admin${caminho}`, { method: metodo,
    headers: { 'Content-Type': 'application/json', Cookie: `talk.sid=${token}` }, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
  return { status: r.status, corpo: await r.json().catch(() => null) };
};
function empresa(nome) {
  const id = novoId('empresa'); const t = agora();
  db.prepare("INSERT INTO empresas (id, nome, situacao, criado_em, atualizado_em) VALUES (?, ?, 'ativa', ?, ?)").run(id, nome, t, t);
  return id;
}
function pessoa(empresaId, nome, papel) {
  const id = novoId('usuario'); const t = agora();
  db.prepare('INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?)').run(id, nome, String(seq++), t, t);
  db.prepare('INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(novoId('membro'), empresaId, id, papel, t, t);
  return { id, nome, ir: ir(sessoes.criar(db, { usuarioId: id, empresaId, origem: papel === 'atendente' ? 'telefone' : 'hub' })) };
}
function setor(empresaId, nome) {
  const id = novoId('setor'); const t = agora();
  db.prepare('INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(id, empresaId, `s-${id.slice(-6).toLowerCase()}`, nome, t, t);
  return id;
}
function canal(empresaId, { vinculadas = [] } = {}) {
  const id = novoId('canal'); const t = agora();
  db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em)
    VALUES (?, ?, ?, ?, 'wweb', 'conectado', ?, 1, ?, ?, ?)`).run(id, empresaId, `Número ${id.slice(-4)}`, String(seq++), t, novoId('sessao'), t, t);
  for (const e of vinculadas) db.prepare('INSERT INTO canal_empresas (canal_id, empresa_id, padrao) VALUES (?, ?, 0)').run(id, e);
  return id;
}
const sessaoDoCanal = (id) => db.prepare('SELECT ligado, estado, sessao_id FROM canais WHERE id = ?').get(id);
const auditoriaDe = (empresaId, alvoId) => db.prepare('SELECT acao, resumo, usuario_id FROM auditoria WHERE empresa_id = ? AND alvo_id = ? ORDER BY em, rowid').all(empresaId, alvoId);
let gseq = 1000; // texto: o id do grupo passa de 2^53 e não pode ser somado como número
const novoGrupo = () => `120363000000${String(gseq++).padStart(6, '0')}@g.us`;

function cenario() {
  const ea = empresa('Alfa'); const eb = empresa('Beta');
  const adm = pessoa(ea, 'Adm Alfa', 'admin_empresa');
  const leitor = pessoa(ea, 'Lia Leitora', 'atendente');
  const enviador = pessoa(ea, 'Edu Envia', 'atendente');
  const sem = pessoa(ea, 'Sem Acesso', 'atendente');
  const admB = pessoa(eb, 'Adm Beta', 'admin_empresa');
  const supA = setor(ea, 'Suporte'); const supB = setor(eb, 'Suporte B');
  const ca = canal(ea); const ca2 = canal(ea); const cb = canal(eb);
  return { ea, eb, adm, leitor, enviador, sem, admB, supA, supB, ca, ca2, cb };
}

test('empresa vinculada não descobre metadados de grupos do canal de outra empresa', async () => {
  const dona = empresa('Dona'); const vinculada = empresa('Vinculada');
  const adminDona = pessoa(dona, 'Admin dona', 'admin_empresa');
  const adminVinculada = pessoa(vinculada, 'Admin vinculada', 'admin_empresa');
  const cn = canal(dona, { vinculadas: [vinculada] });
  grupos.registrarDetectados(db, cn, [{ grupoRef: novoGrupo(), nome: 'Privado' }]);
  assert.equal((await adminDona.ir(`/canais/${cn}/grupos`)).status, 200);
  assert.equal((await adminVinculada.ir(`/canais/${cn}/grupos`)).status, 404);
});

test('participantes atuais exigem acesso ao canal e ao grupo da empresa', async () => {
  const c = cenario(); const ref = novoGrupo();
  grupos.registrarDetectados(db, c.ca, [{ grupoRef: ref, nome: 'Grupo' }]);
  const criado = await c.adm.ir('/grupos', { metodo: 'POST', corpo: { canal_id: c.ca, grupo_ref: ref } });
  const id = criado.corpo.id;
  const rota = `/canais/${c.ca}/grupos/${id}/participantes-atuais`;
  const autorizado = await c.adm.ir(rota);
  assert.equal(autorizado.status, 200);
  // Participantes atuais do WhatsApp, separados de quem é autorizado no Talk.
  assert.equal(autorizado.corpo.itens[0].identificacao, '+5565999995117');
  assert.equal(autorizado.corpo.origem, 'whatsapp');
  assert.equal((await c.leitor.ir(rota)).status, 403);
  assert.equal((await c.admB.ir(rota)).status, 404);
  assert.equal((await c.adm.ir(`/canais/${c.ca2}/grupos/${id}/participantes-atuais`)).status, 404);
});

// ── Migration 17 ────────────────────────────────────────────────────────────
// Banco na versão 16 com uma linha em cada tabela (preenchida pelo próprio esquema), em arquivo e WAL.
function bancoV16ComDados(arquivo) {
  const v = new Database(arquivo);
  v.pragma('journal_mode = WAL'); v.pragma('foreign_keys = ON');
  aplicarMigracoes(v, MIGRACOES.filter(m => m.versao <= 16));
  const tabelas = v.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> 'talk_migracoes'").all();
  const feitas = new Set();
  for (let passada = 0; passada < 8; passada++) {
    for (const t of tabelas) {
      if (feitas.has(t.name)) continue;
      const cols = v.prepare(`PRAGMA table_info("${t.name}")`).all();
      const fks = v.prepare(`PRAGMA foreign_key_list("${t.name}")`).all();
      const linha = {}; let pendente = false;
      for (const c of cols) {
        const fk = fks.find(f => f.from === c.name);
        if (fk) {
          if (fk.table === t.name) continue;
          const ref = v.prepare(`SELECT "${fk.to || 'id'}" AS x FROM "${fk.table}" LIMIT 1`).get();
          if (!ref) { if (c.notnull) pendente = true; continue; }
          linha[c.name] = ref.x; continue;
        }
        if (!c.notnull && !c.pk) { if (/sessao_id|numero|nome|texto/.test(c.name)) linha[c.name] = `${t.name}.${c.name}`; continue; }
        if (c.dflt_value != null) continue;
        const chk = new RegExp(`\\b${c.name}\\b[^,]*?CHECK\\s*\\(\\s*${c.name}\\s+IN\\s*\\(\\s*'([^']+)'`, 'is').exec(t.sql);
        linha[c.name] = chk ? chk[1] : /INT/i.test(c.type) ? 1 : /_em$|_desde$/.test(c.name) ? '2026-11-01T12:00:00.000Z' : `${t.name}.${c.name}`;
      }
      if (pendente) continue;
      const n = Object.keys(linha);
      try { v.prepare(`INSERT INTO "${t.name}" (${n.map(x => `"${x}"`).join(',')}) VALUES (${n.map(() => '?').join(',')})`).run(...n.map(x => linha[x])); feitas.add(t.name); } catch (_) { /* próxima passada */ }
    }
  }
  const retrato = {};
  for (const t of tabelas) retrato[t.name] = JSON.stringify(v.prepare(`SELECT * FROM "${t.name}" ORDER BY rowid`).all());
  v.close();
  return { tabelas: tabelas.length, preenchidas: feitas.size, retrato };
}

test('migration 17 em banco fictício na versão 16: aditiva, preserva tudo, não cria grupo nem autorização, não reaplica', () => {
  const arquivo = path.join(pasta, 'v16.db');
  const { tabelas, preenchidas, retrato } = bancoV16ComDados(arquivo);
  assert.equal(preenchidas, tabelas, 'toda tabela da versão 16 tem dado no ensaio');
  const d = abrirBanco({ arquivo });
  try {
    // Até a última migração existente: as posteriores à 17 também têm de preservar os dados.
    assert.equal(d.prepare('SELECT MAX(versao) AS v FROM talk_migracoes').get().v, Math.max(...MIGRACOES.map(m => m.versao)));
    for (const [tabela, antes] of Object.entries(retrato)) {
      const cols = JSON.parse(antes)[0] ? Object.keys(JSON.parse(antes)[0]) : [];
      const depois = d.prepare(`SELECT ${cols.map(c => `"${c}"`).join(',') || '*'} FROM "${tabela}" ORDER BY rowid`).all();
      assert.equal(JSON.stringify(depois), antes, `conteúdo de ${tabela} preservado`);
    }
    for (const t of ['conversas_whatsapp', 'conversa_canais', 'grupos_detectados', 'grupo_setores', 'grupo_autorizacoes', 'grupo_participantes',
      'conversa_mensagens', 'mensagem_observacoes', 'observacoes_sem_identificador', 'grupo_sinais']) {
      assert.equal(d.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n, 0, `${t} nasce vazia`);
    }
    assert.equal(d.prepare('SELECT COUNT(*) AS n FROM conversas WHERE conversa_whatsapp_id IS NOT NULL').get().n, 0);
    assert.ok(d.prepare("SELECT 1 FROM pragma_table_info('conversa_itens') WHERE name = 'grupo_nao_lida'").get());
    assert.equal(d.prepare('SELECT COUNT(*) AS n FROM conversa_itens WHERE grupo_nao_lida IS NOT NULL').get().n, 0, 'estado histórico desconhecido permanece desconhecido');
    assert.equal(d.pragma('foreign_key_check').length, 0);
    assert.equal(d.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(aplicarMigracoes(d), [], 'não reaplica');
  } finally { d.close(); }
});

test('migration 17 falhando no meio não grava nada (transação) e o servidor não sobe com meia migração', () => {
  const arquivo = path.join(pasta, 'v16-falha.db');
  bancoV16ComDados(arquivo);
  const v = new Database(arquivo); v.exec('CREATE TABLE grupo_sinais (x INTEGER)'); v.close();
  assert.throws(() => abrirBanco({ arquivo }), /grupo_sinais/);
  const d = new Database(arquivo, { readonly: true });
  try {
    assert.equal(d.prepare('SELECT MAX(versao) AS v FROM talk_migracoes').get().v, 16);
    assert.equal(d.prepare("SELECT 1 FROM sqlite_master WHERE name = 'conversas_whatsapp'").get(), undefined);
    assert.equal(d.prepare("SELECT 1 FROM pragma_table_info('conversas') WHERE name = 'conversa_whatsapp_id'").get(), undefined);
  } finally { d.close(); }
});

test('banco recusa associação multiempresa e conteúdo de grupo não corporativo', () => {
  const c = cenario();
  const g = novoGrupo(); const t = agora();
  grupos.registrarDetectados(db, c.ca, [{ grupoRef: g, nome: 'Obra A' }]);
  const cw = grupos.cadastrar(db, { empresaId: c.ea, usuarioId: c.adm.id }, { canal_id: c.ca, grupo_ref: g }).grupo;
  const recusa = (fn, padrao) => assert.throws(fn, padrao);
  recusa(() => db.prepare('INSERT INTO conversa_canais (conversa_whatsapp_id, canal_id, primeira_vez_em, ultima_vez_em) VALUES (?, ?, ?, ?)').run(cw.id, c.cb, t, t), /canal_fora_da_empresa/);
  recusa(() => db.prepare('INSERT INTO grupo_setores (conversa_whatsapp_id, empresa_id, setor_id, incluido_em) VALUES (?, ?, ?, ?)').run(cw.id, c.ea, c.supB, t), /FOREIGN KEY/);
  recusa(() => db.prepare('INSERT INTO grupo_autorizacoes (conversa_whatsapp_id, empresa_id, usuario_id, pode_ver, concedida_em) VALUES (?, ?, ?, 1, ?)').run(cw.id, c.ea, c.admB.id, t), /FOREIGN KEY/);
  recusa(() => db.prepare('INSERT INTO grupo_autorizacoes (conversa_whatsapp_id, empresa_id, usuario_id, pode_ver, pode_enviar, concedida_em) VALUES (?, ?, ?, 0, 1, ?)').run(cw.id, c.ea, c.leitor.id, t), /CHECK/);
  recusa(() => db.prepare(`INSERT INTO conversas_whatsapp (id, empresa_id, tipo, grupo_ref, importacao, criada_em, atualizada_em) VALUES ('x', ?, 'grupo', ?, 'corporativa', ?, ?)`).run(c.eb, g, t, t), /UNIQUE/);
  grupos.definirSituacao(db, { empresaId: c.ea, usuarioId: c.adm.id }, cw.id, 'inativa');
  recusa(() => db.prepare(`INSERT INTO conversa_mensagens (id, conversa_whatsapp_id, direcao, origem, autor_tipo, tipo, em, criada_em) VALUES ('m', ?, 'entrada', 'recebida', 'desconhecido', 'texto', ?, ?)`).run(cw.id, t, t), /grupo_nao_corporativo/);
  assert.equal(grupos.registrarParticipante(db, cw.id, { telefone: '5565911112222' }), false, 'grupo inativo não ganha participante');
});

// ── Processamento: o que o Codex consome ───────────────────────────────────
test('destinoDoGrupo: só grupo cadastrado, ativo, pelo número da empresa habilitado; detectados guardam só metadados', () => {
  const c = cenario();
  const g = novoGrupo();
  assert.deepEqual(grupos.registrarDetectados(db, c.ca, [{ grupoRef: g, nome: 'Obra', participantes: 7 }, { grupoRef: 'lixo' }]), { gravados: 1, ignorados: 1 });
  assert.deepEqual(grupos.destinoDoGrupo(db, c.ca, g), { estado: 'nao_corporativo' }, 'detectado não grava conteúdo');
  const cw = grupos.cadastrar(db, { empresaId: c.ea, usuarioId: c.adm.id }, { canal_id: c.ca, grupo_ref: g }).grupo;
  assert.equal(grupos.destinoDoGrupo(db, c.ca, g).conversa.id, cw.id);
  assert.deepEqual(grupos.destinoDoGrupo(db, c.ca2, g), { estado: 'canal_nao_habilitado' }, 'outro número da empresa sem habilitação');
  assert.deepEqual(grupos.destinoDoGrupo(db, c.cb, g), { estado: 'canal_fora_da_empresa' });
  grupos.definirSituacao(db, { empresaId: c.ea, usuarioId: c.adm.id }, cw.id, 'inativa');
  assert.deepEqual(grupos.destinoDoGrupo(db, c.ca, g), { estado: 'nao_corporativo' });
  grupos.definirSituacao(db, { empresaId: c.ea, usuarioId: c.adm.id }, cw.id, 'ativa');
  assert.equal(grupos.registrarParticipante(db, cw.id, { lid: '123456789012345', nome: 'Ana' }), true);
  assert.equal(grupos.registrarParticipante(db, cw.id, { telefone: '5565', lid: '1' }), false, 'nunca os dois');
  assert.equal(grupos.avancarPonto(db, cw.id, c.ca, { ate: '2026-11-30T10:00:00.000Z', id: 'x' }), true);
  assert.equal(grupos.avancarPonto(db, cw.id, c.ca, { ate: '2026-11-30T09:00:00.000Z' }), false, 'ponto nunca recua');
  assert.deepEqual(grupos.pontoDeRecuperacao(db, cw.id, c.ca), { ate: '2026-11-30T10:00:00.000Z', id: 'x' });
  grupos.registrarDetectados(db, c.ca, [], { completa: true });
  assert.equal(db.prepare('SELECT participa FROM conversa_canais WHERE conversa_whatsapp_id = ? AND canal_id = ?').get(cw.id, c.ca).participa, 0, 'saiu do grupo');
  const cols = db.prepare('PRAGMA table_info(grupos_detectados)').all().map(x => x.name);
  assert.equal(cols.some(n => /texto|conteudo|participante_/.test(n)), false, 'detectado não guarda conteúdo nem lista de participantes');
});

// ── Rotas ──────────────────────────────────────────────────────────────────
test('rotas exigem talk-canais; outra empresa recebe 404; nenhuma rota de grupo toca a sessão do WhatsApp', async () => {
  const c = cenario();
  const g = novoGrupo();
  grupos.registrarDetectados(db, c.ca, [{ grupoRef: g, nome: 'Obra Norte', participantes: 5 }]);
  const antesSessao = sessaoDoCanal(c.ca);
  chamadasSupervisor.length = 0;

  assert.equal((await c.leitor.ir(`/canais/${c.ca}/grupos`)).status, 403, 'atendente sem talk-canais');
  assert.equal((await c.admB.ir(`/canais/${c.ca}/grupos`)).status, 404, 'canal de outra empresa');
  const lista = await c.adm.ir(`/canais/${c.ca}/grupos`);
  assert.equal(lista.status, 200);
  assert.deepEqual(lista.corpo.itens.map(i => [i.nome, i.estado]), [['Obra Norte', 'detectado']]);
  assert.deepEqual(lista.corpo.empresas_responsaveis.map(e => e.id), [c.ea]);

  const criado = await c.adm.ir('/grupos', { metodo: 'POST', corpo: { canal_id: c.ca, grupo_ref: g } });
  assert.equal(criado.status, 201, JSON.stringify(criado.corpo));
  const id = criado.corpo.id;
  assert.equal(criado.corpo.estado, 'corporativo');
  assert.equal(criado.corpo.autorizados, 0, 'cadastrar não autoriza ninguém, nem o administrador');
  assert.equal((await c.adm.ir('/grupos', { metodo: 'POST', corpo: { canal_id: c.ca, grupo_ref: g } })).status, 409, 'já cadastrado');

  for (const [metodo, caminho, corpo] of [['GET', `/grupos/${id}`], ['GET', `/grupos/${id}/participantes`], ['PUT', `/grupos/${id}`, { nome: 'X' }],
    ['PUT', `/grupos/${id}/autorizacoes/${c.leitor.id}`, { pode_ver: true }], ['POST', `/grupos/${id}/desativar`], ['DELETE', `/grupos/${id}/classificacao`]]) {
    assert.equal((await c.admB.ir(caminho, { metodo, corpo })).status, 404, `${metodo} ${caminho} da outra empresa`);
  }
  assert.deepEqual((await c.admB.ir('/grupos')).corpo.itens, [], 'outra empresa não lista');
  assert.equal((await c.admB.ir('/grupos', { metodo: 'POST', corpo: { canal_id: c.ca, grupo_ref: g } })).status, 400, 'canal de outra empresa não serve');

  assert.ok(chamadasSupervisor.length > 0 && chamadasSupervisor.every(x => x === 'listarGrupos'),
    'a consulta pode descobrir grupos, mas não inicia, para ou troca a sessão');
  assert.deepEqual(sessaoDoCanal(c.ca), antesSessao, 'sessão do WhatsApp intacta');
});

test('cadastro e alteração: setores e pessoas da empresa, números que encontraram o grupo, auditoria com antes → depois', async () => {
  const c = cenario();
  const g = novoGrupo();
  grupos.registrarDetectados(db, c.ca, [{ grupoRef: g, nome: 'Financeiro Obra' }]);
  grupos.registrarDetectados(db, c.ca2, [{ grupoRef: g, nome: 'Financeiro Obra' }]);
  const id = (await c.adm.ir('/grupos', { metodo: 'POST', corpo: { canal_id: c.ca, grupo_ref: g } })).corpo.id;

  const ruim = await c.adm.ir(`/grupos/${id}`, { metodo: 'PUT', corpo: { setor_ids: [c.supB], canal_ids: [c.cb] } });
  assert.equal(ruim.status, 400);
  assert.ok(ruim.corpo.erro.campos.setor_ids && ruim.corpo.erro.campos.canal_ids);

  const ok = await c.adm.ir(`/grupos/${id}`, { metodo: 'PUT', corpo: { nome: 'Financeiro da Obra', setor_ids: [c.supA], canal_ids: [c.ca, c.ca2] } });
  assert.equal(ok.status, 200, JSON.stringify(ok.corpo));
  assert.deepEqual(ok.corpo.setores.map(s => s.id), [c.supA]);
  assert.equal(ok.corpo.canais.filter(x => x.observa).length, 2);

  assert.equal((await c.adm.ir(`/grupos/${id}/autorizacoes/${c.admB.id}`, { metodo: 'PUT', corpo: { pode_ver: true } })).status, 400, 'pessoa de outra empresa');
  const semVer = await c.adm.ir(`/grupos/${id}/autorizacoes/${c.leitor.id}`, { metodo: 'PUT', corpo: { pode_ver: false, pode_enviar: true } });
  assert.equal(semVer.status, 400);
  assert.ok(semVer.corpo.erro.campos.pode_enviar, 'enviar exige ver');
  assert.equal((await c.adm.ir(`/grupos/${id}/autorizacoes/${c.leitor.id}`, { metodo: 'PUT', corpo: { pode_ver: true } })).status, 200);
  assert.equal((await c.adm.ir(`/grupos/${id}/autorizacoes/${c.enviador.id}`, { metodo: 'PUT', corpo: { pode_ver: true, pode_enviar: true } })).status, 200);
  assert.equal((await c.adm.ir(`/grupos/${id}/autorizacoes/${c.leitor.id}`, { metodo: 'DELETE' })).status, 200);
  assert.equal((await c.adm.ir(`/grupos/${id}/desativar`, { metodo: 'POST' })).status, 200);
  assert.equal((await c.adm.ir(`/grupos/${id}/ativar`, { metodo: 'POST' })).status, 200);

  const trilha = auditoriaDe(c.ea, id);
  assert.deepEqual(trilha.map(a => a.acao), ['grupo.cadastrado', 'grupo.alterado', 'grupo.autorizacao_alterada', 'grupo.autorizacao_alterada',
    'grupo.autorizacao_revogada', 'grupo.desativado', 'grupo.ativado']);
  assert.ok(trilha.every(a => a.usuario_id === c.adm.id));
  assert.match(trilha[1].resumo, /setores nenhum → Suporte/);
  assert.match(trilha[1].resumo, /números .+ → .+, .+/);
  assert.match(trilha[3].resumo, /Edu Envia — sem acesso → ver sim, enviar sim/);
  assert.match(trilha[4].resumo, /Lia Leitora — ver sim, enviar não → sem acesso/);
  assert.match(trilha[5].resumo, /ativo → desativado/);
  assert.equal(auditoriaDe(c.eb, id).length, 0, 'nada na auditoria da outra empresa');
});

test('permissões: administrar não lê nem envia; histórico não envia; enviar exige número no grupo', async () => {
  const c = cenario();
  const g = novoGrupo();
  grupos.registrarDetectados(db, c.ca, [{ grupoRef: g, nome: 'Diretoria' }]);
  const id = (await c.adm.ir('/grupos', { metodo: 'POST', corpo: { canal_id: c.ca, grupo_ref: g } })).corpo.id;
  await c.adm.ir(`/grupos/${id}/autorizacoes/${c.leitor.id}`, { metodo: 'PUT', corpo: { pode_ver: true } });
  await c.adm.ir(`/grupos/${id}/autorizacoes/${c.enviador.id}`, { metodo: 'PUT', corpo: { pode_ver: true, pode_enviar: true } });
  const p = (u) => grupos.permissoes(db, { empresaId: c.ea, usuarioId: u.id, conversaId: id });
  assert.deepEqual(p(c.adm), { ver: false, enviar: false }, 'admin_empresa sem autorização não vê');
  assert.deepEqual(p(c.leitor), { ver: true, enviar: false });
  assert.deepEqual(p(c.enviador), { ver: true, enviar: true });
  assert.deepEqual(p(c.sem), { ver: false, enviar: false });
  assert.deepEqual(grupos.permissoes(db, { empresaId: c.eb, usuarioId: c.enviador.id, conversaId: id }), { ver: false, enviar: false }, 'outra empresa');
  assert.deepEqual(grupos.canaisDeEnvio(db, { empresaId: c.ea, usuarioId: c.enviador.id, conversaId: id }).map(x => x.id), [c.ca]);
  assert.deepEqual(grupos.canaisDeEnvio(db, { empresaId: c.ea, usuarioId: c.leitor.id, conversaId: id }), []);

  await c.adm.ir(`/grupos/${id}/desativar`, { metodo: 'POST' });
  assert.deepEqual(p(c.enviador), { ver: true, enviar: false }, 'desativado: histórico sem envio');
  await c.adm.ir(`/grupos/${id}/ativar`, { metodo: 'POST' });
  grupos.registrarDetectados(db, c.ca, [], { completa: true });
  assert.deepEqual(grupos.canaisDeEnvio(db, { empresaId: c.ea, usuarioId: c.enviador.id, conversaId: id }), [], 'número que saiu do grupo não envia');
  db.prepare("UPDATE membros SET situacao = 'inativo' WHERE empresa_id = ? AND usuario_id = ?").run(c.ea, c.leitor.id);
  assert.deepEqual(p(c.leitor), { ver: false, enviar: false }, 'membro inativo perde na hora');
});

test('um grupo ativo pertence a uma só empresa: o outro lado vê "ambíguo" e não ativa; remover classificação preserva histórico', async () => {
  const c = cenario();
  const g = novoGrupo();
  const cbVinculado = canal(c.eb, { vinculadas: [c.ea] }); // número da Beta que a Alfa também usa
  grupos.registrarDetectados(db, c.ca, [{ grupoRef: g, nome: 'Fornecedor X' }]);
  grupos.registrarDetectados(db, cbVinculado, [{ grupoRef: g, nome: 'Fornecedor X' }]);
  const idB = (await c.admB.ir('/grupos', { metodo: 'POST', corpo: { canal_id: cbVinculado, grupo_ref: g } })).corpo.id;
  const vistoA = (await c.adm.ir(`/canais/${c.ca}/grupos`)).corpo.itens[0];
  assert.equal(vistoA.estado, 'ambiguo');
  assert.equal(vistoA.grupo_id, null, 'não revela o id da outra empresa');
  assert.doesNotMatch(JSON.stringify(vistoA), /Beta/, 'não revela qual empresa');
  const tentativa = await c.adm.ir('/grupos', { metodo: 'POST', corpo: { canal_id: c.ca, grupo_ref: g } });
  assert.equal(tentativa.status, 409);

  await c.admB.ir(`/grupos/${idB}/desativar`, { metodo: 'POST' });
  const idA = (await c.adm.ir('/grupos', { metodo: 'POST', corpo: { canal_id: c.ca, grupo_ref: g } })).corpo.id;
  assert.ok(idA);
  assert.equal((await c.admB.ir(`/grupos/${idB}/ativar`, { metodo: 'POST' })).status, 409, 'a Beta não reativa enquanto a Alfa estiver ativa');
  assert.equal((await c.admB.ir(`/grupos/${idB}`)).corpo.estado, 'ambiguo');

  // Remover classificação: histórico fica, autorizações caem, gravação para.
  await c.adm.ir(`/grupos/${idA}/autorizacoes/${c.leitor.id}`, { metodo: 'PUT', corpo: { pode_ver: true } });
  db.prepare(`INSERT INTO conversa_mensagens (id, conversa_whatsapp_id, direcao, origem, autor_tipo, tipo, texto, em, criada_em)
    VALUES ('cm_hist', ?, 'entrada', 'recebida', 'desconhecido', 'texto', 'histórico', ?, ?)`).run(idA, agora(), agora());
  const removido = await c.adm.ir(`/grupos/${idA}/classificacao`, { metodo: 'DELETE' });
  assert.equal(removido.status, 200);
  assert.equal(removido.corpo.mensagens_preservadas, 1);
  assert.equal(removido.corpo.autorizacoes_revogadas, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversa_mensagens WHERE id = 'cm_hist'").get().n, 1);
  assert.deepEqual(grupos.destinoDoGrupo(db, c.ca, g), { estado: 'nao_corporativo' });
  assert.equal((await c.adm.ir(`/grupos/${idA}`)).status, 404, 'fora da lista de corporativos');
  const deNovo = (await c.adm.ir(`/canais/${c.ca}/grupos`)).corpo.itens[0];
  assert.equal(deNovo.estado, 'detectado');
  assert.equal(deNovo.historico_preservado, true);
  assert.equal((await c.adm.ir('/grupos', { metodo: 'POST', corpo: { canal_id: c.ca, grupo_ref: g } })).corpo.id, idA, 'recadastrar retoma o mesmo histórico');
});

test('Central: grupo do atendimento, estado restrito sem autorização e correção da associação com auditoria', async () => {
  const c = cenario();
  const g = novoGrupo();
  grupos.registrarDetectados(db, c.ca, [{ grupoRef: g, nome: 'Obra Sul' }]);
  const id = (await c.adm.ir('/grupos', { metodo: 'POST', corpo: { canal_id: c.ca, grupo_ref: g } })).corpo.id;
  await c.adm.ir(`/grupos/${id}/autorizacoes/${c.leitor.id}`, { metodo: 'PUT', corpo: { pode_ver: true } });
  grupos.registrarParticipante(db, id, { telefone: '5565988887777', nome: 'Carlos Obra' });
  // Dois atendimentos abertos do grupo (o processamento do Codex é quem cria; aqui, à mão).
  const t = agora();
  const contato = novoId('contato');
  db.prepare('INSERT INTO contatos (id, empresa_id, telefone, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(contato, c.ea, '5565988887777', 'Carlos Obra', t, t);
  const atd = (protocolo, contatoId) => {
    const aid = novoId('conversa');
    db.prepare(`INSERT INTO conversas (id, empresa_id, protocolo, canal_id, contato_id, setor_id, situacao, aberta_em, atualizada_em, conversa_whatsapp_id)
      VALUES (?, ?, ?, ?, ?, ?, 'aberta', ?, ?, ?)`).run(aid, c.ea, protocolo, c.ca, contatoId, c.supA, t, t, id);
    return aid;
  };
  const a1 = atd('2026-000901', contato);
  const contato2 = novoId('contato');
  db.prepare('INSERT INTO contatos (id, empresa_id, telefone, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(contato2, c.ea, '5565977776666', 'Outra pessoa', t, t);
  const a2 = atd('2026-000902', contato2);
  db.prepare('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)').run(c.supA, c.leitor.id);
  db.prepare(`INSERT INTO conversa_mensagens (id, conversa_whatsapp_id, direcao, origem, autor_tipo, autor_telefone, tipo, texto, em, criada_em, atendimento_id, associacao)
    VALUES ('cm1', ?, 'entrada', 'recebida', 'participante', '5565988887777', 'texto', 'Material chegou', ?, ?, ?, 'automatica')`).run(id, t, t, a1);
  db.prepare(`INSERT INTO conversa_mensagens (id, conversa_whatsapp_id, direcao, origem, autor_tipo, autor_telefone, tipo, texto, em, criada_em, associacao)
    VALUES ('cm2', ?, 'entrada', 'recebida', 'participante', '5565988887777', 'texto', 'De qual pedido?', ?, ?, 'ambigua')`).run(id, t, t);
  db.prepare("INSERT INTO mensagem_observacoes (canal_id, id_provedor, conversa_mensagem_id, via, observada_em) VALUES (?, 'p1', 'cm1', 'evento', ?)").run(c.ca, t);
  const item = novoId('item');
  db.prepare(`INSERT INTO conversa_itens (id, conversa_id, categoria, direcao, autor_tipo, autor_nome, tipo, texto, em, conversa_mensagem_id)
    VALUES (?, ?, 'mensagem', 'entrada', 'contato', 'Carlos Obra', 'texto', 'Material chegou', ?, 'cm1')`).run(item, a1, t);
  db.prepare('UPDATE conversa_itens SET grupo_nao_lida = 0 WHERE id = ?').run(item);

  const restrito = await c.sem.ir(`/conversas/${a1}/grupo`);
  assert.equal(restrito.status, 404);
  await c.adm.ir(`/grupos/${id}/autorizacoes/${c.sem.id}`, { metodo: 'PUT', corpo: { pode_ver: true } });
  assert.equal((await c.sem.ir(`/conversas/${a1}/grupo`)).status, 404, 'autorização no grupo não concede acesso a outro setor');
  assert.equal((await c.admB.ir(`/conversas/${a1}/grupo`)).status, 404, 'atendimento de outra empresa');

  const visto = await c.leitor.ir(`/conversas/${a1}/grupo`);
  assert.equal(visto.corpo.restrito, false);
  assert.equal(visto.corpo.grupo.nome, 'Obra Sul');
  const m1 = visto.corpo.mensagens.find(m => m.id === 'cm1');
  assert.equal(m1.item_id, item);
  assert.equal(m1.autor.nome, 'Carlos Obra');
  assert.match(m1.autor.identificacao, /•/);
  assert.equal(m1.canal.id, c.ca);
  assert.equal(visto.corpo.pendentes, 1);
  assert.equal(visto.corpo.permissao.enviar, false);

  assert.equal((await c.sem.ir(`/grupos/${id}/mensagens/cm2/atendimento`, { metodo: 'PUT', corpo: { atendimento_id: a2 } })).status, 404, 'sem autorização não corrige');
  assert.equal((await c.leitor.ir(`/grupos/${id}/mensagens/cm2/atendimento`, { metodo: 'PUT', corpo: { atendimento_id: 'cv_inexistente' } })).status, 404);
  const corr = await c.leitor.ir(`/grupos/${id}/mensagens/cm2/atendimento`, { metodo: 'PUT', corpo: { atendimento_id: a2 } });
  assert.equal(corr.status, 200, JSON.stringify(corr.corpo));
  assert.equal(corr.corpo.associacao.estado, 'manual');
  assert.equal(db.prepare("SELECT conversa_id FROM conversa_itens WHERE conversa_mensagem_id = 'cm2'").get().conversa_id, a2);
  assert.equal(db.prepare('SELECT nao_lidas FROM conversas WHERE id = ?').get(a2).nao_lidas, 1);
  const mover = await c.leitor.ir(`/grupos/${id}/mensagens/cm1/atendimento`, { metodo: 'PUT', corpo: { atendimento_id: a2 } });
  assert.equal(mover.status, 200);
  assert.equal(db.prepare('SELECT conversa_id FROM conversa_itens WHERE id = ?').get(item).conversa_id, a2, 'o item da linha do tempo acompanha');
  const trilha = auditoriaDe(c.ea, id).filter(a => a.acao === 'grupo.associacao_corrigida');
  assert.equal(trilha.length, 2);
  assert.match(trilha[1].resumo, /2026-000901 → 2026-000902/);
  assert.equal((await c.leitor.ir(`/grupos/${id}/mensagens/cm2/atendimento`, { metodo: 'PUT', corpo: { atendimento_id: null } })).status, 200);
  assert.equal(db.prepare("SELECT id FROM conversa_itens WHERE conversa_mensagem_id = 'cm2'").get(), undefined);

  const msg = require('../backend/mensagens/repositorio').criar(db, { empresaId: c.ea, canalId: c.ca, usuarioId: c.leitor.id, origem: 'atendimento', destino: g, conteudo: 'segredo grupo', tipo: 'texto' });
  assert.equal((await c.adm.ir(`/mensagens/${msg.id}`)).status, 404);
  assert.ok(!(await c.adm.ir('/mensagens')).corpo.itens.some(m => m.id === msg.id));
  await c.adm.ir(`/grupos/${id}/autorizacoes/${c.adm.id}`, { metodo: 'PUT', corpo: { pode_ver: true } });
  assert.equal((await c.adm.ir(`/mensagens/${msg.id}`)).status, 200);
  assert.ok((await c.adm.ir('/mensagens')).corpo.itens.some(m => m.id === msg.id));
  const midia = require('../backend/midias/armazem').registrarIndisponivel(db, { empresaId: c.ea, canalId: c.ca, nome: 'grupo.pdf', motivo: 'falhou' });
  db.prepare("UPDATE conversa_mensagens SET midia_id = ? WHERE id = 'cm2'").run(midia.id);
  assert.equal((await c.admB.ir(`/midias/${midia.id}`)).status, 404);
  assert.equal((await c.adm.ir(`/grupos/${id}/autorizacoes/${c.adm.id}`, { metodo: 'DELETE' })).status, 200);
  assert.equal((await c.adm.ir(`/midias/${midia.id}`)).status, 404);
  assert.equal((await c.leitor.ir(`/midias/${midia.id}`)).status, 410);
});

test('rota sem a migration 17 responde indisponível (o recurso não existe), sem erro interno', async () => {
  const d = new Database(':memory:'); d.pragma('foreign_keys = ON');
  aplicarMigracoes(d, MIGRACOES.filter(m => m.versao <= 16));
  try { assert.equal(grupos.ativo(d), false); } finally { d.close(); }
  assert.equal(grupos.ativo(db), true);
});
