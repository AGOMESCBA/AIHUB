'use strict';

// N2 (CENTRAL-V5) — J2A Consultoria.
// Garante o registro de ocorrência consultável (sem texto da mensagem) nos 3 ramos sem registro:
// 1) função de entrada ausente no supervisor (sem avançar o cursor recebido_ate);
// 2) canal de atendimento sem setor_padrao_id;
// 3) canal compartilhado sem identificador final (id_decisao).

const test = require('node:test');
const assert = require('node:assert/strict');
const { abrirBanco } = require('../backend/database');
const { novoId, agora } = require('../backend/ids');
const { SupervisorCanais } = require('../backend/canais/supervisor');
const { Atendimento } = require('../backend/atendimento/servico');
const recebimento = require('../backend/recebimento');

function montarBase({ uso = 'atendimento', comSetor = true } = {}) {
  const db = abrirBanco({ arquivo: ':memory:' });
  const t = agora();
  const empresaId = novoId('empresa');
  const setorId = comSetor ? novoId('setor') : null;
  const canalId = novoId('canal');
  db.prepare("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'Empresa N2', 'n2', ?, ?)").run(empresaId, t, t);
  if (setorId) {
    db.prepare("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'geral', 'Geral', ?, ?)").run(setorId, empresaId, t, t);
  }
  db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em,
      envio_modo, recebimento_modo, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES (?, ?, 'Canal N2', '5565900000002', 'wweb', 'conectado', ?, 1, 's1', ?, ?, 'desligado', 'todos', ?, ?, ?)`)
    .run(canalId, empresaId, t, t, t, uso, empresaId, setorId);
  return { db, empresaId, setorId, canalId };
}

test('N2: função de entrada ausente registra ocorrência sem texto e não avança recebido_ate', () => {
  const { db, empresaId, canalId } = montarBase({ uso: 'atendimento', comSetor: true });
  const supervisor = new SupervisorCanais({ db, log: { error() {} } });
  const textoSigiloso = 'SEGREDO_TEXTO_CLIENTE_N2_A';
  const em = '2026-12-26T15:00:00.000Z';

  supervisor._receber(canalId, {
    id_provedor: 'false_5565988880001@c.us_n2a',
    id_decisao: 'n2a',
    de: { tipo: 'telefone', valor: '5565988880001' },
    tipo: 'texto',
    texto: textoSigiloso,
    em,
  });

  const canal = db.prepare('SELECT recebido_ate FROM canais WHERE id = ?').get(canalId);
  assert.equal(canal.recebido_ate, null, 'não deve avançar o cursor recebido_ate quando aoReceber está ausente');

  const ocorrencias = recebimento.listar(db, empresaId, { canalId, situacao: 'todas' });
  assert.equal(ocorrencias.length, 1);
  assert.equal(ocorrencias[0].tipo, 'falha_gravacao');
  assert.equal(ocorrencias[0].motivo, 'entrada_ausente');
  assert.equal(JSON.stringify(ocorrencias).includes(textoSigiloso), false, 'texto da mensagem nunca pode ir para a ocorrência');
});

test('N2: canal de atendimento sem setor padrão registra ocorrência consultável sem texto', () => {
  const { db, empresaId, canalId } = montarBase({ uso: 'atendimento', comSetor: false });
  const avisos = [];
  const atendimento = new Atendimento({ db, aoAviso: (_c, msg) => avisos.push(msg) });
  const textoSigiloso = 'SEGREDO_TEXTO_CLIENTE_N2_B';

  const r = atendimento.receber(canalId, {
    id_provedor: 'false_5565988880002@c.us_n2b',
    id_decisao: 'n2b',
    de: { tipo: 'telefone', valor: '5565988880002' },
    tipo: 'texto',
    texto: textoSigiloso,
    em: '2026-12-26T15:01:00.000Z',
  });
  assert.equal(r, null);
  assert.ok(avisos.length >= 1);

  const ocorrencias = recebimento.listar(db, empresaId, { canalId, situacao: 'todas' });
  assert.equal(ocorrencias.length, 1);
  assert.equal(ocorrencias[0].tipo, 'falha_gravacao');
  assert.equal(ocorrencias[0].motivo, 'sem_setor_padrao');
  assert.equal(JSON.stringify(ocorrencias).includes(textoSigiloso), false);
});

test('N2: número compartilhado sem identificador final registra ocorrência consultável sem texto', () => {
  const { db, empresaId, canalId } = montarBase({ uso: 'compartilhado', comSetor: true });
  const avisos = [];
  const atendimento = new Atendimento({ db, aoAviso: (_c, msg) => avisos.push(msg) });
  const textoSigiloso = 'SEGREDO_TEXTO_CLIENTE_N2_C';

  const r = atendimento.receber(canalId, {
    id_provedor: 'false_5565988880003@c.us_n2c',
    id_decisao: null,
    de: { tipo: 'telefone', valor: '5565988880003' },
    tipo: 'texto',
    texto: textoSigiloso,
    em: '2026-12-26T15:02:00.000Z',
  });
  assert.equal(r, null);
  assert.ok(avisos.length >= 1);

  const ocorrencias = recebimento.listar(db, empresaId, { canalId, situacao: 'todas' });
  assert.equal(ocorrencias.length, 1);
  assert.equal(ocorrencias[0].tipo, 'falha_gravacao');
  assert.equal(ocorrencias[0].motivo, 'sem_identificador_decisao');
  assert.equal(JSON.stringify(ocorrencias).includes(textoSigiloso), false);
});
