'use strict';

// Retorno de versão sem expor anexos à exclusão automática (contratos §16.5): um banco restaurado de
// antes da migração 19 com a versão antiga do IA Talk (que apagava anexos vencidos a cada 6 h). O passo
// deploy/ia-talk/preservar-midias.js tira o vencimento e cria os gatilhos antes de religar o serviço;
// depois, atualizar de novo aplica 19 e 20 sem conflito. Os scripts chamam o passo antes de religar.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const Database = require('better-sqlite3');
const { aplicarMigracoes } = require('../backend/database');
const MIGRACOES = require('../backend/database/migrations');
const { preservar, SEM_VENCIMENTO } = require('../../../deploy/ia-talk/preservar-midias');

const RAIZ = path.resolve(__dirname, '..', '..', '..');
const SCRIPT = path.join(RAIZ, 'deploy', 'ia-talk', 'preservar-midias.js');
// A consulta da limpeza automática da versão antiga (midias/armazem.js antes da migração 19).
const VENCIDAS_VERSAO_ANTIGA = 'SELECT id FROM midias WHERE caminho IS NOT NULL AND apagada_em IS NULL AND expira_em <= ?';

function bancoAntigo(pasta) {
  const arquivo = path.join(pasta, 'ia-talk.db');
  const db = new Database(arquivo);
  db.pragma('foreign_keys = ON');
  aplicarMigracoes(db, MIGRACOES.filter(m => m.versao <= 18));
  const t = new Date().toISOString();
  db.prepare("INSERT INTO empresas (id, nome, apelido, situacao, criado_em, atualizado_em) VALUES ('emp_a', 'A', 'aa', 'ativa', ?, ?)").run(t, t);
  const midia = db.prepare(`INSERT INTO midias (id, empresa_id, direcao, nome, mime, tamanho, caminho, motivo, criada_em, expira_em)
    VALUES (?, 'emp_a', 'entrada', 'a.pdf', 'application/pdf', 10, ?, ?, ?, ?)`);
  midia.run('md_vencido', 'emp_a/2026-01/md_vencido.bin', null, '2026-01-01T00:00:00.000Z', '2026-06-30T00:00:00.000Z');
  midia.run('md_futuro', 'emp_a/2026-11/md_futuro.bin', null, t, '2027-05-30T00:00:00.000Z');
  midia.run('md_nao_guardado', null, 'grande', t, t);
  db.close();
  return arquivo;
}

test('banco restaurado de antes da 19: nenhum anexo fica vencível, nem o gravado depois pela versão antiga', () => {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-retorno-'));
  try {
    const arquivo = bancoAntigo(pasta);
    let db = new Database(arquivo);
    assert.equal(db.prepare(VENCIDAS_VERSAO_ANTIGA).all(new Date().toISOString()).length, 1, 'sem a proteção, a versão antiga apagaria');
    db.close();
    assert.deepEqual(preservar(arquivo, Database), { tabela: true, protegidas: 2 });
    db = new Database(arquivo);
    assert.equal(db.prepare(VENCIDAS_VERSAO_ANTIGA).all('9999-01-01T00:00:00.000Z').length, 0);
    assert.equal(db.prepare("SELECT expira_em FROM midias WHERE id = 'md_nao_guardado'").get().expira_em < SEM_VENCIMENTO, true, 'sem arquivo: não muda');
    // A versão antiga grava um anexo novo com prazo de 180 dias: o gatilho tira o vencimento.
    db.prepare(`INSERT INTO midias (id, empresa_id, direcao, nome, tamanho, caminho, criada_em, expira_em)
      VALUES ('md_legado', 'emp_a', 'entrada', 'b.pdf', 1, 'emp_a/2026-12/md_legado.bin', ?, '2026-12-02T00:00:00.000Z')`).run(new Date().toISOString());
    assert.equal(db.prepare("SELECT expira_em FROM midias WHERE id = 'md_legado'").get().expira_em, SEM_VENCIMENTO);
    // Atualizar de novo: 19 (IF NOT EXISTS), 20 e as posteriores entram sem conflito com os gatilhos já criados.
    db.pragma('foreign_keys = ON');
    const aplicadas = aplicarMigracoes(db);
    assert.deepEqual(aplicadas.slice(0, 2), [19, 20]);
    const esperadas = MIGRACOES.map((m) => m.versao).filter((v) => v > 20).sort((a, b) => a - b);
    assert.deepEqual(aplicadas.slice(2), esperadas, `posteriores em sequência: ${aplicadas}`);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'midias_sem_expiracao_%'").get().n, 2);
    db.close();
    assert.deepEqual(preservar(arquivo, Database), { tabela: true, protegidas: 0 }, 'idempotente');
  } finally { fs.rmSync(pasta, { recursive: true, force: true }); }
});

test('linha de comando: 0 quando protege, 1 quando o banco não existe (o script não religa o serviço)', () => {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-retorno-cli-'));
  try {
    const arquivo = bancoAntigo(pasta);
    const saida = execFileSync(process.execPath, [SCRIPT, '--banco', arquivo, '--projeto', RAIZ], { encoding: 'utf8' });
    assert.match(saida, /Anexos protegidos/);
    assert.throws(() => execFileSync(process.execPath, [SCRIPT, '--banco', path.join(pasta, 'nao-existe.db'), '--projeto', RAIZ], { stdio: 'pipe' }),
      (err) => err.status === 1 && /Banco não encontrado/.test(String(err.stderr)));
  } finally { fs.rmSync(pasta, { recursive: true, force: true }); }
});

test('scripts de retorno: proteção dos anexos antes de religar o serviço', () => {
  const ler = (n) => fs.readFileSync(path.join(RAIZ, 'deploy', 'ia-talk', n), 'utf8');
  const restaurar = ler('4-restaurar.ps1');
  assert.ok(restaurar.indexOf('preservar-midias.js') > 0 && restaurar.indexOf('preservar-midias.js') < restaurar.indexOf('Start-Service -Name $servico'));
  const atualizar = ler('3-atualizar.ps1');
  const corpo = atualizar.slice(atualizar.indexOf('function Restaurar'));
  assert.ok(corpo.indexOf('Preservar-Midias') > 0 && corpo.indexOf('Preservar-Midias') < corpo.indexOf('Iniciar-Talk'));
  assert.match(ler('LEIA-ME-PRIMEIRA.md'), /preservar-midias\.js/);
});
