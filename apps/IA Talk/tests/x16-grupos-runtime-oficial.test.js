'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { abrirBanco } = require('../backend/database');
const { RegistroGrupos } = require('../backend/grupos/registro-grupo');

const GRUPO = '120363000000000001@g.us';
const EM = '2026-11-30T12:00:00.000Z';

function cenario({ midias } = {}) {
  const db = abrirBanco({ arquivo: ':memory:' });
  db.prepare("INSERT INTO empresas (id, nome, apelido, situacao, criado_em, atualizado_em) VALUES ('emp_a', 'A', 'a', 'ativa', ?, ?)").run(EM, EM);
  db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, envio_modo, recebimento_modo, criado_em, atualizado_em)
    VALUES ('cn_a', 'emp_a', 'Canal', '5565999990000', 'wweb', 'conectado', ?, 1, 'sessao', 'qualquer', 'todos', ?, ?)`).run(EM, EM, EM);
  db.prepare(`INSERT INTO conversas_whatsapp
    (id, empresa_id, tipo, grupo_ref, nome, importacao, situacao, criada_em, atualizada_em)
    VALUES ('cw_g', 'emp_a', 'grupo', ?, 'Compras', 'corporativa', 'ativa', ?, ?)`).run(GRUPO, EM, EM);
  db.prepare(`INSERT INTO conversa_canais
    (conversa_whatsapp_id, canal_id, participa, observa, primeira_vez_em, ultima_vez_em)
    VALUES ('cw_g', 'cn_a', 1, 1, ?, ?)`).run(EM, EM);
  return { db, registro: new RegistroGrupos({ db, ...(midias ? { midias } : {}) }) };
}

function observacao(id = 'GRUPO001') {
  return {
    grupoRef: GRUPO,
    idProvedor: `false_${GRUPO}_${id}_5565999991111@c.us`,
    idFinal: id,
    propria: false,
    autor: '5565999991111@c.us',
    tipo: 'texto',
    texto: 'Mensagem',
    em: EM,
    via: 'evento',
  };
}

test('runtime oficial grava somente com grupo ativo e canal observador e avança o ponto', () => {
  const { db, registro } = cenario();
  assert.equal(registro.registrar('cn_a', observacao()).estado, 'gravada');
  assert.equal(registro.registrar('cn_a', observacao()).estado, 'repetida');
  assert.deepEqual(db.prepare("SELECT recebido_ate, recebido_ate_id FROM conversa_canais WHERE conversa_whatsapp_id = 'cw_g'").get(), {
    recebido_ate: EM, recebido_ate_id: 'GRUPO001',
  });

  db.prepare("UPDATE conversa_canais SET observa = 0 WHERE conversa_whatsapp_id = 'cw_g' AND canal_id = 'cn_a'").run();
  assert.equal(registro.registrar('cn_a', observacao('GRUPO002')).estado, 'descartada');
  db.prepare("UPDATE conversa_canais SET observa = 1, participa = 0 WHERE conversa_whatsapp_id = 'cw_g' AND canal_id = 'cn_a'").run();
  assert.equal(registro.registrar('cn_a', observacao('GRUPO003')).estado, 'gravada', 'receber prova que o número ainda participa; a descoberta reconciliará o cadastro');
  db.prepare("UPDATE conversa_canais SET participa = 1 WHERE conversa_whatsapp_id = 'cw_g' AND canal_id = 'cn_a'").run();
  db.prepare("UPDATE conversas_whatsapp SET situacao = 'inativa' WHERE id = 'cw_g'").run();
  assert.equal(registro.registrar('cn_a', observacao('GRUPO004')).estado, 'descartada');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM conversa_mensagens').get().n, 2);
});

test('despacho fecha quando grupo, empresa, canal ou participação não conferem', () => {
  const { db, registro } = cenario();
  const base = { empresaId: 'emp_a', canalId: 'cn_a', grupoRef: GRUPO };
  assert.equal(registro.podeDespachar(base), true);
  assert.equal(registro.podeDespachar({ ...base, empresaId: 'outra' }), false);
  assert.equal(registro.podeDespachar({ ...base, canalId: 'outro' }), false);
  db.prepare("UPDATE conversa_canais SET participa = 0 WHERE conversa_whatsapp_id = 'cw_g'").run();
  assert.equal(registro.podeDespachar(base), false);
});

test('runtime registra participante e liga o anexo seguro à mensagem canônica', () => {
  const midias = {
    guardar(db, dados) {
      db.prepare(`INSERT INTO midias (id, empresa_id, canal_id, direcao, nome, mime, tamanho, voz, criada_em, expira_em)
        VALUES ('md_g', ?, ?, ?, ?, 'text/plain', 7, 0, ?, ?)`)
        .run(dados.empresaId, dados.canalId, dados.direcao, dados.nome, EM, EM);
      return { id: 'md_g' };
    },
    registrarIndisponivel() { throw new Error('não esperado'); },
    descartar() {},
  };
  const { db, registro } = cenario({ midias });
  const o = { ...observacao('MIDIA001'), tipo: 'documento', texto: 'legenda', autorNome: 'Solicitante',
    arquivo: { nome: 'pedido.txt', base64: Buffer.from('arquivo').toString('base64'), voz: false } };
  assert.equal(registro.registrar('cn_a', o).estado, 'gravada');
  assert.deepEqual(db.prepare('SELECT telefone, lid, nome FROM grupo_participantes').get(), {
    telefone: '5565999991111', lid: null, nome: 'Solicitante',
  });
  assert.deepEqual(db.prepare('SELECT tipo, texto, midia_id FROM conversa_mensagens').get(), {
    tipo: 'documento', texto: 'legenda', midia_id: 'md_g',
  });
});
