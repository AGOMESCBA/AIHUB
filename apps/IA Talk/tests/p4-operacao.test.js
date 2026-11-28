'use strict';

// P4 — operação: alerta de canal fora do ar (uma vez por queda, aviso de volta, sem número), backup
// (banco pela cópia online + chave + mídias, retenção) e o script de atualização cuidando do IA Talk.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { criarVigiaCanais } = require('../backend/canais/vigia');
const { novoId } = require('../backend/ids');
cifra.definirChaveParaTeste(crypto.randomBytes(32));

test('vigia: canal fora do ar há 5 min alerta uma vez, avisa a volta e não repete', async () => {
  const db = abrirBanco({ arquivo: ':memory:' });
  const t = new Date().toISOString();
  db.prepare("INSERT INTO empresas (id, nome, apelido, situacao, hub_empresa_id, criado_em, atualizado_em) VALUES ('emp_x', 'J2A', 'j2a', 'ativa', 7, ?, ?)").run(t, t);
  const canal = novoId('canal');
  const caiuEm = new Date(Date.now() - 6 * 60_000).toISOString();
  db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em)
    VALUES (?, 'emp_x', 'IA Talk', '5565900001752', 'wweb', 'desconectado', ?, 1, 's1', ?, ?)`).run(canal, caiuEm, t, t);
  const enviados = [];
  const vigia = criarVigiaCanais({ db, enviar: async (emp, texto, op) => { enviados.push({ emp, texto, assunto: op.assunto }); return { enviado: true }; } });

  await vigia.conferir();
  await vigia.conferir(); // mesma queda: não repete
  assert.equal(enviados.length, 1);
  assert.equal(enviados[0].emp, 7, 'para a empresa do IAHub');
  assert.match(enviados[0].texto, /"IA Talk" está fora do ar/);
  assert.doesNotMatch(enviados[0].texto, /1752|5565/, 'sem número');

  db.prepare("UPDATE canais SET estado = 'conectado', estado_desde = ?").run(new Date().toISOString());
  await vigia.conferir();
  assert.equal(enviados[1].assunto, 'IA Talk · Canal de volta');

  db.prepare("UPDATE canais SET estado = 'erro', estado_desde = ?").run(new Date(Date.now() - 2 * 60_000).toISOString());
  await vigia.conferir();
  assert.equal(enviados.length, 2, 'queda nova de 2 min ainda não alerta');
  db.prepare('UPDATE canais SET ligado = 0, estado_desde = ?').run(caiuEm);
  await vigia.conferir();
  assert.equal(enviados.length, 2, 'canal desligado de propósito não alerta');
});

test('backup: banco consistente, chave, mídias e retenção dos mais recentes', async () => {
  const dados = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-bk-'));
  const destino = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-bkd-'));
  const db = abrirBanco({ arquivo: path.join(dados, 'ia-talk.db') });
  db.prepare("INSERT INTO empresas (id, nome, apelido, situacao, criado_em, atualizado_em) VALUES ('emp_b', 'B', 'bb', 'ativa', 'x', 'x')").run();
  fs.writeFileSync(path.join(dados, '.chave-mestra'), 'chave');
  fs.mkdirSync(path.join(dados, 'midias', 'emp_b'), { recursive: true });
  fs.writeFileSync(path.join(dados, 'midias', 'emp_b', 'md_1.bin'), 'cifrado');
  const { executar } = require('../backend/cli/backup');
  try {
    for (let i = 0; i < 3; i++) await executar({ destino, completo: true, manter: 2, dirDados: dados, agora: new Date(Date.now() + i * 1000) });
  } finally { db.close(); }
  const pastas = fs.readdirSync(destino).sort();
  assert.equal(pastas.length, 2, 'retenção');
  const ultima = path.join(destino, pastas[1]);
  assert.deepEqual(fs.readdirSync(ultima).sort(), ['.chave-mestra', 'LEIA-ME.txt', 'ia-talk.db', 'midias']);
  const Database = require('better-sqlite3');
  const copia = new Database(path.join(ultima, 'ia-talk.db'), { readonly: true });
  assert.equal(copia.prepare("SELECT nome FROM empresas WHERE id = 'emp_b'").get().nome, 'B', 'banco copiado e legível');
  copia.close();
  fs.rmSync(dados, { recursive: true, force: true });
  fs.rmSync(destino, { recursive: true, force: true });
});

test('3-atualizar.ps1: faz backup, para, sobe e confere a versão do IA Talk', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'deploy', '3-atualizar.ps1'), 'utf8');
  assert.match(s, /\$TALK_SERVICE_NAME = "IAHub-Talk"/);
  assert.match(s, /\$_\.Name -eq \$TALK_SERVICE_NAME -or/, 'para e sobe junto');
  assert.ok(s.indexOf('Backup-IaTalk\n') < s.indexOf('Stop-IaHubServices\n') || s.indexOf('Backup-IaTalk\r\n') < s.indexOf('Stop-IaHubServices\r\n'), 'backup antes de parar');
  assert.match(s, /Start-IaHubServices\r?\nConfirm-IaTalkVersao/, 'confere a versão depois de subir');
});
