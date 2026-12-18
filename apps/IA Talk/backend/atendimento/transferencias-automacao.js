'use strict';

// Transferências pedidas pela automação — J2A Consultoria (Jaade F06.2, migração 27).
//
// Cada POST /v1/conversas/:id/transferir vira uma linha em transferencias_automacao: chave de
// idempotência + impressão do pedido (C1 da auditoria: repetir com outro conteúdo é conflito),
// consultor pedido e efetivo, prazo de aceite, reserva, decisão e instantes (indicadores).
//
// Ciclo: aguardando → aceita (alguém assumiu / recebeu a conversa) | recusada (o consultor pedido
// recusou) | expirada (venceu o prazo) | cancelada (a conversa mudou de outro jeito: encerrada,
// transferida, voltou à automação). Toda decisão passa por fechar(): um UPDATE condicionado a
// "ainda aguardando" decide quem vence a corrida; quem perde não grava nada nem emite evento.
//
// Eventos para a aplicação que pediu (webhook, mesma fila e assinatura do C4): transferencia.aceita,
// transferencia.recusada, transferencia.expirada, transferencia.cancelada. Escalonamento e avisos
// seguintes são da frente Anthropic (F09): aqui só se informa o fato, uma vez.
//
// Prazo: distribuicao.transferencia_aceite_min (política da empresa ← setor; 0 = sem prazo, padrão).
// Com prazo e consultor pedido, a conversa fica reservada a ele até decidir ou vencer; depois volta à
// fila do setor (redirecionamento). Sem prazo, nada é reservado e nada expira.

const { novoId, agora } = require('../ids');
const webhooks = require('../webhooks');
const repo = require('./repositorio');

const SITUACOES_FINAIS = Object.freeze(['aceita', 'recusada', 'expirada', 'cancelada']);
const RECUSA_MAXIMA = 500;

/** Linha da transferência em aberto da conversa (no máximo uma, índice único). */
function aberta(db, conversaId) {
  return db.prepare("SELECT * FROM transferencias_automacao WHERE conversa_id = ? AND situacao = 'aguardando'").get(conversaId) || null;
}

/** Transferência pela chave de idempotência da aplicação. */
function porChave(db, aplicacaoId, chave) {
  return db.prepare('SELECT * FROM transferencias_automacao WHERE aplicacao_id = ? AND chave = ?').get(aplicacaoId, chave) || null;
}

/** Transferência por id, só da aplicação (outra aplicação/empresa → null). */
function daAplicacao(db, aplicacaoId, id) {
  return db.prepare('SELECT * FROM transferencias_automacao WHERE id = ? AND aplicacao_id = ?').get(String(id || ''), aplicacaoId) || null;
}

/**
 * Prazo de aceite efetivo do setor (minutos; 0 = sem prazo).
 * @param {import('better-sqlite3').Database} db
 * @param {object} setor linha de setores
 */
function prazoDoSetorMin(db, setor) {
  const v = repo.onda1DoSetor(setor, null, db).distribuicao?.transferencia_aceite_min;
  return Number.isInteger(v) && v > 0 ? v : 0;
}

/**
 * Grava a transferência nova (dentro da transação da rota). Chamar DEPOIS de _trocarResponsavel.
 * @returns {object} linha gravada
 */
function registrar(db, { empresaId, aplicacaoId, conversaId, chave, impressao, versaoOrigem, versaoTransferencia, setor, consultorId, motivo, agoraMs = Date.now() }) {
  const min = prazoDoSetorMin(db, setor);
  const id = novoId('transferencia');
  db.prepare(`INSERT INTO transferencias_automacao (id, empresa_id, aplicacao_id, conversa_id, chave, impressao, versao_origem, versao_transferencia,
      setor_id, consultor_solicitado_id, motivo, prazo_em, reservada, criada_em)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, empresaId, aplicacaoId, conversaId, chave, impressao, versaoOrigem, versaoTransferencia, setor.id, consultorId || null, motivo,
      min ? new Date(agoraMs + min * 60_000).toISOString() : null, min && consultorId ? 1 : 0, new Date(agoraMs).toISOString());
  return db.prepare('SELECT * FROM transferencias_automacao WHERE id = ?').get(id);
}

/** Resultado da notificação ao consultor pedido (F06.1). */
function anotarNotificacao(db, id, n) {
  db.prepare('UPDATE transferencias_automacao SET notificacao_situacao = ?, notificacao_motivo = ?, notificacao_mensagem_id = ? WHERE id = ?')
    .run(n.situacao, n.motivo || null, n.mensagem_id || null, id);
}

/**
 * Decide a transferência em aberto. Só um chamador vence (UPDATE … WHERE situacao = 'aguardando').
 * Emite o evento transferencia.<situacao> para a aplicação. Dentro da transação de quem chama.
 * @param {{situacao: 'aceita'|'recusada'|'expirada'|'cancelada', efetivoId?: string, recusaMotivo?: string,
 *   recusadaPorId?: string, cancelamentoMotivo?: string}} d
 * @returns {object|null} linha decidida, ou null se já não estava aguardando (perdeu a corrida)
 */
function fechar(db, t, d) {
  if (!SITUACOES_FINAIS.includes(d.situacao)) throw new Error('situação de transferência inválida');
  const r = db.prepare(`UPDATE transferencias_automacao SET situacao = ?, consultor_efetivo_id = ?, recusa_motivo = ?, recusada_por_id = ?,
      cancelamento_motivo = ?, reservada = 0, decidida_em = ? WHERE id = ? AND situacao = 'aguardando'`)
    .run(d.situacao, d.efetivoId || null, d.recusaMotivo || null, d.recusadaPorId || null, d.cancelamentoMotivo || null, agora(), t.id);
  if (!r.changes) return null;
  const linha = db.prepare('SELECT * FROM transferencias_automacao WHERE id = ?').get(t.id);
  emitir(db, linha);
  return linha;
}

// Evento da decisão para a aplicação que pediu. chave única por transferência e situação.
function emitir(db, t) {
  const cv = db.prepare(`SELECT cv.id, cv.protocolo, cv.canal_id, cv.situacao, cv.responsavel_id, cv.automacao_aplicacao_id, cv.responsavel_versao,
      u.nome AS responsavel_nome FROM conversas cv LEFT JOIN usuarios u ON u.id = cv.responsavel_id WHERE cv.id = ?`).get(t.conversa_id);
  if (!cv) return;
  const responsavel = cv.automacao_aplicacao_id ? { tipo: 'automacao', aplicacao_id: cv.automacao_aplicacao_id }
    : cv.responsavel_id ? { tipo: 'pessoa', id: cv.responsavel_id, nome: cv.responsavel_nome } : { tipo: 'fila' };
  webhooks.enfileirar(db, { aplicacaoId: t.aplicacao_id, empresaId: t.empresa_id, tipo: `transferencia.${t.situacao}`,
    chave: `transferencia:${t.id}:${t.situacao}`, conversaId: t.conversa_id,
    dados: { transferencia: paraV1(db, t),
      conversa: { id: cv.id, protocolo: cv.protocolo, canal: cv.canal_id, situacao: cv.situacao, responsavel, responsavel_versao: cv.responsavel_versao },
      na_fila: cv.situacao === 'aberta' && !cv.responsavel_id && !cv.automacao_aplicacao_id } });
}

const pessoa = (db, id) => {
  if (!id) return null;
  const u = db.prepare('SELECT id, nome FROM usuarios WHERE id = ?').get(id);
  return u ? { id: u.id, nome: u.nome } : { id, nome: null };
};

/** Formato público (API v1 e eventos). Sem telefone; consultor só id e nome. */
function paraV1(db, t) {
  const s = db.prepare('SELECT codigo, nome FROM setores WHERE id = ?').get(t.setor_id);
  const criada = Date.parse(t.criada_em);
  const decidida = t.decidida_em ? Date.parse(t.decidida_em) : null;
  return {
    id: t.id, situacao: t.situacao, conversa: t.conversa_id,
    setor: s ? { codigo: s.codigo, nome: s.nome } : null,
    consultor_solicitado: pessoa(db, t.consultor_solicitado_id), consultor_efetivo: pessoa(db, t.consultor_efetivo_id),
    motivo: t.motivo, prazo_em: t.prazo_em, reservada: !!t.reservada,
    recusa: t.situacao === 'recusada' ? { motivo: t.recusa_motivo, por: pessoa(db, t.recusada_por_id) } : null,
    cancelamento_motivo: t.cancelamento_motivo || null,
    notificacao: t.notificacao_situacao ? { situacao: t.notificacao_situacao, ...(t.notificacao_motivo ? { motivo: t.notificacao_motivo } : {}),
      ...(t.notificacao_mensagem_id ? { mensagem_id: t.notificacao_mensagem_id } : {}) } : null,
    versao_origem: t.versao_origem, versao_transferencia: t.versao_transferencia,
    criada_em: t.criada_em, decidida_em: t.decidida_em || null,
    segundos_ate_decisao: decidida !== null && Number.isFinite(criada) ? Math.max(0, Math.round((decidida - criada) / 1000)) : null,
  };
}

/** Transferências aguardando com prazo vencido (para o ciclo de vencimento existente). */
function vencidas(db, agoraMs = Date.now()) {
  return db.prepare("SELECT * FROM transferencias_automacao WHERE situacao = 'aguardando' AND prazo_em IS NOT NULL AND prazo_em <= ? ORDER BY prazo_em LIMIT 100")
    .all(new Date(agoraMs).toISOString());
}

/**
 * Indicadores por período (empresa; opcionalmente de uma aplicação). de/ate: ISO (ate exclusivo): contagem por situação e tempo médio até a decisão.
 * @returns {{total: number, por_situacao: object, aceitas_pelo_solicitado: number, tempo_medio_aceite_s: number|null}}
 */
function indicadores(db, empresaId, { de = null, ate = null, aplicacaoId = null } = {}) {
  const p = { empresa: empresaId, de: de || '0000', ate: ate || '9999', app: aplicacaoId };
  const daApp = aplicacaoId ? ' AND aplicacao_id = @app' : '';
  const linhas = db.prepare(`SELECT situacao, COUNT(*) AS n FROM transferencias_automacao
      WHERE empresa_id = @empresa AND criada_em >= @de AND criada_em < @ate${daApp} GROUP BY situacao`).all(p);
  const ac = db.prepare(`SELECT COUNT(*) AS n, AVG((julianday(decidida_em) - julianday(criada_em)) * 86400) AS media,
      SUM(CASE WHEN consultor_solicitado_id IS NOT NULL AND consultor_efetivo_id = consultor_solicitado_id THEN 1 ELSE 0 END) AS do_solicitado
      FROM transferencias_automacao WHERE empresa_id = @empresa AND situacao = 'aceita' AND criada_em >= @de AND criada_em < @ate${daApp}`).get(p);
  const por = Object.fromEntries(['aguardando', ...SITUACOES_FINAIS].map(s => [s, 0]));
  for (const l of linhas) por[l.situacao] = l.n;
  return { total: linhas.reduce((a, l) => a + l.n, 0), por_situacao: por, aceitas_pelo_solicitado: ac.do_solicitado || 0,
    tempo_medio_aceite_s: ac.n ? Math.round(ac.media) : null };
}

module.exports = { aberta, porChave, daAplicacao, prazoDoSetorMin, registrar, anotarNotificacao, fechar, paraV1, vencidas, indicadores,
  SITUACOES_FINAIS, RECUSA_MAXIMA };
