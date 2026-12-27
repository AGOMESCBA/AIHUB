'use strict';

// F14 (CENTRAL-V5) — J2A Consultoria.
// Garante que o DespachanteWebhooks assine cada evento com o relógio no instante do seu envio,
// preservando corpo, identificador, ordem por conversa e relógio controlável nos testes.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { novoId } = require('../backend/ids');
const { DespachanteWebhooks } = require('../backend/webhooks/despachante');
const { verificar } = require('../backend/lib/assinatura');

cifra.definirChaveParaTeste(crypto.randomBytes(32));

const SEGREDO = 'whsec_teste_f14_relogio';

function prepararCenario(qtdEventos) {
  const db = abrirBanco({ arquivo: ':memory:' });
  const t0Ms = Date.now() - 1000;
  const t0 = new Date(t0Ms).toISOString();

  const empresaId = novoId('empresa');
  const setorId = novoId('setor');
  const canalId = novoId('canal');
  const appId = novoId('aplicacao');
  db.prepare("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'Empresa F14', 'f14', ?, ?)").run(empresaId, t0, t0);
  db.prepare("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'geral', 'Geral', ?, ?)").run(setorId, empresaId, t0, t0);
  db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES (?, ?, 'Canal F14', '5565900000014', 'wweb', 'conectado', ?, 1, 's1', ?, ?, 'atendimento', ?, ?)`).run(canalId, empresaId, t0, t0, t0, empresaId, setorId);
  db.prepare(`INSERT INTO aplicacoes (id, empresa_id, nome, situacao, escopos, webhook_url, webhook_ativo, webhook_segredo_cifrado, criado_em, atualizado_em)
    VALUES (?, ?, 'App F14', 'ativa', '["mensagens:enviar","conversas:ler"]', 'https://receptor.teste/webhook', 1, ?, ?, ?)`).run(appId, empresaId, cifra.cifrar(SEGREDO), t0, t0);
  db.prepare('INSERT INTO aplicacao_canais (aplicacao_id, canal_id) VALUES (?, ?)').run(appId, canalId);

  const ids = [];
  for (let i = 0; i < qtdEventos; i++) {
    const contatoId = novoId('contato');
    db.prepare("INSERT INTO contatos (id, empresa_id, telefone, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)")
      .run(contatoId, empresaId, `556598888${String(i).padStart(4, '0')}`, `Contato ${i + 1}`, t0, t0);
    const conversaId = novoId('conversa');
    db.prepare("INSERT INTO conversas (id, empresa_id, protocolo, canal_id, contato_id, setor_id, situacao, aberta_em, atualizada_em, automacao_aplicacao_id) VALUES (?, ?, ?, ?, ?, ?, 'aberta', ?, ?, ?)")
      .run(conversaId, empresaId, `2026-${String(i + 1).padStart(4, '0')}`, canalId, contatoId, setorId, t0, t0, appId);

    const id = novoId('evento');
    ids.push(id);
    const criadoEm = new Date(t0Ms + i).toISOString();
    const corpo = JSON.stringify({
      id,
      tipo: 'conversa.responsavel_alterado',
      em: criadoEm,
      dados: { conversa: { id: conversaId }, canal: canalId, sequencia: i + 1 },
    });
    db.prepare(`INSERT INTO webhook_eventos (id, empresa_id, aplicacao_id, conversa_id, tipo, chave, corpo, situacao, tentativas, proxima_em, criado_em)
      VALUES (?, ?, ?, ?, 'conversa.responsavel_alterado', ?, ?, 'pendente', 0, ?, ?)`)
      .run(id, empresaId, appId, conversaId, `f14:${i}`, corpo, t0, criadoEm);
  }
  return { db, ids, t0Ms };
}

test('F14: lote de 20 eventos assina cada envio com o relógio no instante do envio, mantendo ordem, corpo e id', async () => {
  const { db, ids, t0Ms } = prepararCenario(20);
  let relogioMs = t0Ms;
  const entregas = [];

  const despachante = new DespachanteWebhooks({
    db,
    agoraFn: () => relogioMs,
    log: { error() {} },
    fetchFn: async (_url, op) => {
      entregas.push({
        id: op.headers['X-Talk-Evento-Id'],
        timestamp: Number(op.headers['X-Talk-Timestamp']),
        assinatura: op.headers['X-Talk-Assinatura'],
        corpo: op.body,
        instanteEnvioMs: relogioMs,
      });
      // Simula 10 s gastos no processamento/rede entre um envio e o próximo.
      relogioMs += 10_000;
      return { status: 200 };
    },
  });

  const tentados = await despachante.processar();
  assert.equal(tentados, 20);
  assert.equal(entregas.length, 20);

  // Ordem, identificador e corpo preservados; cada timestamp corresponde ao instante do envio.
  for (let i = 0; i < 20; i++) {
    const e = entregas[i];
    assert.equal(e.id, ids[i]);
    const esperadoTs = Math.floor((t0Ms + i * 10_000) / 1000);
    assert.equal(e.timestamp, esperadoTs, `evento ${i + 1} deveria ser assinado no instante do envio`);
    const v = verificar({
      segredo: SEGREDO,
      timestamp: e.timestamp,
      corpo: e.corpo,
      assinatura: e.assinatura,
      agoraMs: e.instanteEnvioMs,
      toleranciaSeg: 30,
    });
    assert.equal(v.ok, true, `assinatura do evento ${i + 1} deve ser válida: ${v.motivo || ''}`);
    assert.equal(JSON.parse(e.corpo).dados.sequencia, i + 1);
  }
});
