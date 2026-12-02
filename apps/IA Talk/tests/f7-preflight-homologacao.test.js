'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { aplicarMigracoes } = require('../backend/database');
const MIGRACOES = require('../backend/database/migrations');
const preflight = require('../backend/homologacao/preflight');
const cli = require('../backend/cli/preflight-homologacao');
const { agora } = require('../backend/ids');

function bancoAte(versao) {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  aplicarMigracoes(db, MIGRACOES.filter(m => m.versao <= versao));
  return db;
}

function base(db) {
  const t = agora();
  db.prepare("INSERT INTO empresas (id, nome, criado_em, atualizado_em) VALUES ('e1', 'Empresa', ?, ?)").run(t, t);
  db.prepare("INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES ('u1', 'Titular', '5565999990001', ?, ?)").run(t, t);
  db.prepare("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES ('mb1', 'e1', 'u1', 'atendente', ?, ?)").run(t, t);
  db.prepare("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES ('s1', 'e1', 'sup', 'Suporte', ?, ?)").run(t, t);
  db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES ('cn1', 'e1', 'Principal', '5565900000001', 'wweb', 'parado', ?, 0, 'sessao-cn1', ?, ?, 'atendimento', 'e1', 's1')`).run(t, t, t);
  db.prepare("INSERT INTO canal_empresas (canal_id, empresa_id, padrao) VALUES ('cn1', 'e1', 1)").run();
}

test('grupo ativo sem número participante habilitado bloqueia o preflight sem alterar dados', () => {
  const db = bancoAte(18);
  try {
    base(db);
    const t = agora();
    db.prepare("INSERT INTO conversas_whatsapp (id, empresa_id, tipo, grupo_ref, importacao, situacao, criada_em, atualizada_em) VALUES ('g1', 'e1', 'grupo', '123@g.us', 'corporativa', 'ativa', ?, ?)").run(t, t);
    assert.ok(preflight.avaliar(db).bloqueios.some(b => b.codigo === 'grupo_ativo_sem_numero_habilitado' && b.ids.includes('g1')));
    db.prepare("INSERT INTO conversa_canais (conversa_whatsapp_id, canal_id, participa, observa, primeira_vez_em, ultima_vez_em) VALUES ('g1', 'cn1', 1, 1, ?, ?)").run(t, t);
    assert.equal(preflight.avaliar(db).pronto, true);
  } finally { db.close(); }
});

test('preflight não altera banco antigo e informa que a migration 16 está pendente', () => {
  const db = bancoAte(15);
  try {
    base(db);
    const antes = JSON.stringify(db.prepare('SELECT * FROM canais').all());
    const r = preflight.avaliar(db);
    assert.equal(r.pronto, false);
    assert.equal(r.versao, 15);
    assert.deepEqual(r.bloqueios.map(b => b.codigo), ['migration_16_pendente']);
    assert.equal(JSON.stringify(db.prepare('SELECT * FROM canais').all()), antes, 'inspeção é somente leitura');
  } finally { db.close(); }
});

test('preflight bloqueia banco na versão 17 até aplicar a migration 18', () => {
  const db = bancoAte(17);
  try {
    base(db);
    assert.deepEqual(preflight.avaliar(db).bloqueios.map(b => b.codigo), ['migration_18_pendente']);
    assert.equal(db.prepare("SELECT 1 FROM pragma_table_info('conversa_itens') WHERE name = 'grupo_nao_lida'").get(), undefined);
  } finally { db.close(); }
});

test('migration 16 preserva canal existente e o gate aprova a base institucional', () => {
  const db = bancoAte(15);
  try {
    base(db);
    const antes = db.prepare('SELECT id, numero, estado, ligado, uso, atendimento_empresa_id, setor_padrao_id FROM canais').get();
    // Mesmo caminho da instalação real a partir da 15: a 16 e a 17 (grupos corporativos).
    assert.deepEqual(aplicarMigracoes(db), MIGRACOES.map(m => m.versao).filter(v => v >= 16).sort((a, b) => a - b));
    const depois = db.prepare('SELECT id, numero, estado, ligado, uso, atendimento_empresa_id, setor_padrao_id, tipo_numero, titular_usuario_id FROM canais').get();
    const { tipo_numero, titular_usuario_id, ...preservado } = depois;
    assert.deepEqual(preservado, antes);
    assert.equal(depois.tipo_numero, 'institucional');
    assert.equal(depois.titular_usuario_id, null);
    const r = preflight.avaliar(db);
    assert.equal(r.pronto, true);
    assert.equal(r.versao, Math.max(...MIGRACOES.map(m => m.versao)), 'banco atualizado até a última migration');
    assert.deepEqual(r.resumo, { canais_institucionais: 1, canais_individuais: 0, aplicacoes_com_canal: 0, conversas_abertas: 0 });
  } finally { db.close(); }
});

test('gate aprova individual consistente e detecta vínculos inseguros sem corrigi-los', () => {
  const db = bancoAte(18);
  try {
    base(db);
    const t = agora();
    db.prepare("UPDATE canais SET tipo_numero = 'individual', titular_usuario_id = 'u1' WHERE id = 'cn1'").run();
    db.prepare(`INSERT INTO canal_autorizacoes (empresa_id, canal_id, usuario_id, pode_ver, pode_enviar, origem, concedida_por, concedida_em)
      VALUES ('e1', 'cn1', 'u1', 1, 1, 'titular', 'u1', ?)`).run(t);
    assert.equal(preflight.avaliar(db).pronto, true);

    db.prepare("INSERT INTO aplicacoes (id, empresa_id, nome, situacao, escopos, criado_em, atualizado_em) VALUES ('app1', 'e1', 'ERP', 'ativa', '[]', ?, ?)").run(t, t);
    db.prepare("INSERT INTO aplicacao_canais (aplicacao_id, canal_id) VALUES ('app1', 'cn1')").run();
    db.prepare("UPDATE canal_autorizacoes SET pode_ver = 0 WHERE canal_id = 'cn1' AND usuario_id = 'u1'").run();
    const r = preflight.avaliar(db);
    assert.equal(r.pronto, false);
    assert.deepEqual(new Set(r.bloqueios.map(b => b.codigo)), new Set(['individual_em_aplicacao', 'envio_sem_visualizacao', 'titular_sem_autorizacao']));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM aplicacao_canais WHERE canal_id = 'cn1'").get().n, 1, 'gate não limpa dado automaticamente');
  } finally { db.close(); }
});

test('canal compartilhado gera aviso, mas não entra como bloqueio técnico do banco', () => {
  const db = bancoAte(18);
  try {
    base(db);
    db.prepare("UPDATE canais SET uso = 'compartilhado' WHERE id = 'cn1'").run();
    const r = preflight.avaliar(db);
    assert.equal(r.pronto, true);
    assert.deepEqual(r.avisos.map(a => a.codigo), ['compartilhado_fora_do_piloto']);
  } finally { db.close(); }
});

test('CLI inspeciona uma cópia em somente leitura e não cria banco por engano', () => {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-preflight-'));
  const arquivo = path.join(pasta, 'copia.db');
  const inexistente = path.join(pasta, 'nao-existe.db');
  const db = new Database(arquivo);
  try {
    db.pragma('foreign_keys = ON');
    aplicarMigracoes(db, MIGRACOES.filter(m => m.versao <= 18));
    base(db);
  } finally { db.close(); }
  try {
    const antes = fs.statSync(arquivo).size;
    const r = cli.executar(arquivo);
    assert.equal(r.pronto, true);
    assert.equal(r.versao, 18);
    assert.equal(fs.statSync(arquivo).size, antes);
    assert.throws(() => cli.executar(inexistente), /Banco não encontrado/);
    assert.equal(fs.existsSync(inexistente), false, 'não cria arquivo ao errar o caminho');
  } finally { fs.rmSync(pasta, { recursive: true, force: true }); }
});
