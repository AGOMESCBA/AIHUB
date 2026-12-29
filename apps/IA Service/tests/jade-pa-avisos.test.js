'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const SQLite = require('better-sqlite3');

const dbs = require('../backend/database');
const jadeRepo = require('../backend/repositories/jade-pa-repository');
const jadeService = require('../backend/services/jade-pa-service');
const agenteRepo = require('../backend/repositories/agente-local-repository');
const avisoService = require('../backend/services/jade-pa-aviso-service');
const whatsappSe = require('../backend/services/jaade-whatsapp-se');
const se = require('../backend/services/softexpert-abertura-service');
const envio = require('../backend/services/iatalk-envio-service');
const solicitacoes = require('../backend/services/jaade-solicitacoes');
const contatos = require('../backend/services/jaade-talk-contatos');
const clientes = require('../backend/services/radar-clientes-service');

let db;
let tmpDir;
let fonteId;
let prevTalkDir;

function criarBancoTalk(dir, { situacaoEmpresa = 'ativa', empresaIdTalk = 10, hubEmpresaId = 1 } = {}) {
  const dbPath = path.join(dir, 'ia-talk.db');
  const tdb = new SQLite(dbPath);
  tdb.exec(`
    CREATE TABLE empresas (id INTEGER PRIMARY KEY, hub_empresa_id INTEGER UNIQUE, situacao TEXT NOT NULL);
    CREATE TABLE usuarios (id INTEGER PRIMARY KEY, nome TEXT NOT NULL, telefone TEXT NOT NULL, situacao TEXT NOT NULL);
    CREATE TABLE membros (id INTEGER PRIMARY KEY, empresa_id INTEGER NOT NULL, usuario_id INTEGER NOT NULL, papel TEXT NOT NULL, situacao TEXT NOT NULL);
  `);
  tdb.prepare('INSERT INTO empresas (id, hub_empresa_id, situacao) VALUES (?, ?, ?)').run(empresaIdTalk, hubEmpresaId, situacaoEmpresa);
  tdb.prepare('INSERT INTO empresas (id, hub_empresa_id, situacao) VALUES (?, ?, ?)').run(99, 2, 'ativa');
  tdb.prepare('INSERT INTO usuarios (id, nome, telefone, situacao) VALUES (?, ?, ?, ?)').run(1, 'Ana Ativa', '65 99999-1111', 'ativo');
  tdb.prepare('INSERT INTO usuarios (id, nome, telefone, situacao) VALUES (?, ?, ?, ?)').run(2, 'Bruno Inativo', '65 99999-2222', 'inativo');
  tdb.prepare('INSERT INTO usuarios (id, nome, telefone, situacao) VALUES (?, ?, ?, ?)').run(3, 'Carla Membro Inativo', '65 99999-3333', 'ativo');
  tdb.prepare('INSERT INTO usuarios (id, nome, telefone, situacao) VALUES (?, ?, ?, ?)').run(4, 'Davi Outra Empresa', '65 99999-4444', 'ativo');
  tdb.prepare('INSERT INTO membros (id, empresa_id, usuario_id, papel, situacao) VALUES (?, ?, ?, ?, ?)').run(1, empresaIdTalk, 1, 'atendente', 'ativo');
  tdb.prepare('INSERT INTO membros (id, empresa_id, usuario_id, papel, situacao) VALUES (?, ?, ?, ?, ?)').run(2, empresaIdTalk, 2, 'atendente', 'ativo');
  tdb.prepare('INSERT INTO membros (id, empresa_id, usuario_id, papel, situacao) VALUES (?, ?, ?, ?, ?)').run(3, empresaIdTalk, 3, 'supervisor', 'inativo');
  tdb.prepare('INSERT INTO membros (id, empresa_id, usuario_id, papel, situacao) VALUES (?, ?, ?, ?, ?)').run(4, 99, 4, 'admin_empresa', 'ativo');
  tdb.close();
}

beforeEach(() => {
  process.env.SVC_DATA_CRYPTO_KEY = require('node:crypto').randomBytes(32).toString('hex');
  db = dbs.inicializarDB(':memory:');
  const fonte = agenteRepo.criarFonte(1, { connectionKey: 'se', nome: 'SoftExpert', sistemaOrigem: 'softexpert', adapter: 'softexpert-sqlserver', ativo: true });
  fonteId = fonte.id;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jade-avisos-'));
  prevTalkDir = process.env.IA_TALK_DATA_DIR;
});

afterEach(() => {
  if (prevTalkDir === undefined) delete process.env.IA_TALK_DATA_DIR;
  else process.env.IA_TALK_DATA_DIR = prevTalkDir;
  fs.rmSync(tmpDir, { recursive: true, force: true });
  dbs.fecharDB?.() || db?.close();
});

test('CFG: gruposAvisoWhatsapp persiste, deduplica e preserva canal inativo quando omitido', () => {
  const padrao = jadeRepo.getConfig(1, fonteId);
  assert.equal(padrao.avisoWhatsappSempre, false);

  const salvo1 = jadeRepo.salvarConfig(1, fonteId, {
    canalAviso: 'iacommand',
    gruposAvisoWhatsapp: ['g1', 'g2', 'g1'],
    avisoWhatsappSempre: true,
    destinatariosAvisoWhatsapp: [{ nome: 'Ana', telefone: '65 99999-1111' }],
  });
  assert.deepEqual(salvo1.gruposAvisoWhatsapp, ['g1', 'g2']);
  assert.equal(salvo1.avisoWhatsappSempre, true);
  assert.equal(salvo1.destinatariosAvisoWhatsapp[0].telefone, '5565999991111');

  const salvo2 = jadeRepo.salvarConfig(1, fonteId, {
    canalAviso: 'iatalk',
    destinatariosAvisoWhatsapp: [{ nome: 'Bruno', telefone: '65 98888-2222' }],
  });
  assert.deepEqual(salvo2.gruposAvisoWhatsapp, ['g1', 'g2']);
  assert.equal(salvo2.avisoWhatsappSempre, true);
  assert.equal(salvo2.destinatariosAvisoWhatsapp[0].telefone, '5565988882222');
});

test('CFG: deduplica telefones antes de validar limite de 20 destinatários', () => {
  const lista = Array.from({ length: 20 }, (_, i) => ({ nome: `Pessoa ${i}`, telefone: `65 99999-${String(i).padStart(4, '0')}` }));
  lista.push({ nome: 'Pessoa 0 Duplicada', telefone: '5565999990000' });
  const cfg = jadeRepo.salvarConfig(1, fonteId, { canalAviso: 'iatalk', destinatariosAvisoFalha: lista });
  assert.equal(cfg.destinatariosAvisoFalha.length, 20);
});

test('SEG: listarUsuariosTalkAviso respeita IA_TALK_DATA_DIR, empresa ativa e isola por empresa', () => {
  process.env.IA_TALK_DATA_DIR = tmpDir;
  criarBancoTalk(tmpDir, { situacaoEmpresa: 'ativa' });

  const lista = jadeService.listarUsuariosTalkAviso(1, fonteId);
  assert.deepEqual(lista, [{ id: '1', nome: 'Ana Ativa', papel: 'atendente', telefone: '5565999991111' }]);

  assert.throws(() => jadeService.listarUsuariosTalkAviso(2, fonteId), { status: 404 });
});

test('SEG: listarUsuariosTalkAviso retorna [] para empresa inativa ou banco ausente', () => {
  process.env.IA_TALK_DATA_DIR = tmpDir;
  assert.deepEqual(jadeService.listarUsuariosTalkAviso(1, fonteId), []);

  criarBancoTalk(tmpDir, { situacaoEmpresa: 'inativa' });
  assert.deepEqual(jadeService.listarUsuariosTalkAviso(1, fonteId), []);
});

test('ENV: falha de anexo no modo iacommand envia para gruposAvisoWhatsapp e só marca equipe=true se enviados > 0', async (t) => {
  jadeRepo.salvarConfig(1, fonteId, {
    canalAviso: 'iacommand',
    gruposAvisoWhatsapp: ['g-wa-1'],
  });
  let chamadas = [];
  let enviadosRetorno = 0;
  t.mock.method(avisoService, 'enviarParaGruposIaCommand', async (_emp, grupos, texto, opts) => {
    chamadas.push({ grupos, texto, opts });
    return { ok: true, total: 1, enviados: enviadosRetorno, falhas: [] };
  });
  const ident = { status: 'verificado', fonte: fonteId, cliente: 'Teste', solicitante: { id: '3', iduser: 'mat3', cddepartment: '7', nome: 'Ana' } };
  db.prepare("INSERT INTO jaade_talk_responsaveis VALUES(1,'a','c','cv-1',1,'jaade')").run();
  t.mock.method(envio, 'baixarMidia', async () => { throw new Error('404'); });
  t.mock.method(contatos, 'identificar', () => ident);
  t.mock.method(contatos, 'referencia', () => 'ref');
  t.mock.method(contatos, 'vigente', () => true);
  t.mock.method(clientes, 'destinatariosWhatsappDoCliente', () => []);

  const ctx = { empresa: 1, aplicacao: 'a', canal: 'c', conversa: 'cv-1', contato: 'ct', responsavel_versao: 1, evento: 'e1', texto: 'Erro' };
  const r = { rascunhoVersao: 1, dadosConhecidos: { sistema: 'TOTVS Protheus', ambiente: 'produção', relato: 'Erro' }, respostaTexto: 'Ok', proximoPasso: 'apresentar_previa_para_confirmacao' };
  await solicitacoes.registrar(ctx, ident, r);
  await solicitacoes.anexarMidia({ ...ctx, evento: 'm1', midia: { id: 'mid-1', nome: 'foto.jpg', mime: 'image/jpeg', tamanho: 100 } }, ident);
  await solicitacoes.registrar({ ...ctx, evento: 'y1', texto: 'sim' }, ident, { ...r, proximoPasso: 'confirmar_registro_local' });
  const id = db.prepare('SELECT id FROM jaade_solicitacoes ORDER BY id DESC LIMIT 1').get().id;
  db.prepare("UPDATE jaade_solicitacoes SET integracao='aberta', idprocess='000999', aviso='enfileirado', anexo_status='pendente', anexo_tentativas=4 WHERE id=?").run(id);

  await whatsappSe.reenviarAnexo(1, fonteId, id, { manual: true });
  assert.equal(chamadas.length, 1);
  assert.deepEqual(chamadas[0].grupos, ['g-wa-1']);
  assert.equal(chamadas[0].opts.finalidade, 'iaservice_jaade_whatsapp_anexo');
  const row0 = db.prepare('SELECT anexo_erro FROM jaade_solicitacoes WHERE id=?').get(id);
  assert.match(row0.anexo_erro, /equipe: falha no envio/);

  enviadosRetorno = 1;
  db.prepare("UPDATE jaade_solicitacoes SET anexo_status='pendente', anexo_erro=NULL, anexo_tentativas=4 WHERE id=?").run(id);
  await whatsappSe.reenviarAnexo(1, fonteId, id, { manual: true });
  const row1 = db.prepare('SELECT anexo_erro FROM jaade_solicitacoes WHERE id=?').get(id);
  assert.match(row1.anexo_erro, /equipe: avisada/);
  assert.match(row1.anexo_erro, /\[cliente e equipe avisados\]/);
});
