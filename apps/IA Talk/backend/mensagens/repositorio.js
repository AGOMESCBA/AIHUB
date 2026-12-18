'use strict';

// Mensagens de saída (C3). Contrato: docs/contratos.md §2 (estados), §4/§5 (tela) e §6 (API v1).
// Regras de estado num ponto só (fila, recibos do WhatsApp e ações manuais):
//  - o estado só avança (recibo atrasado não faz "lida" voltar para "entregue");
//  - "desconhecida" nunca é reenviada sozinha, mas um recibo do WhatsApp (prova de
//    que saiu) a corrige para enviada/entregue/lida;
//  - "lida" e "falhou" são finais (falhou só reabre por reenvio manual).

const { novoId, agora } = require('../ids');
const telefone = require('../seguranca/telefone');
const { previaDaMidia } = require('../midias/armazem');

const ORDEM = Object.freeze({ aceita: 0, aguardando: 1, encaminhada: 2, enviada: 3, entregue: 4, lida: 5 });
const PROVA_DE_ENVIO = new Set(['enviada', 'entregue', 'lida']);

function podeIr(atual, novo, { nova_tentativa = false } = {}) {
  if (atual === novo) return false;
  if (atual === 'lida' || atual === 'falhou' || atual === 'cancelada') return false;
  if (novo === 'cancelada') return atual === 'aceita' || atual === 'aguardando';
  if (atual === 'desconhecida') return PROVA_DE_ENVIO.has(novo) || novo === 'falhou';
  if (novo === 'falhou' || novo === 'desconhecida') return true;
  // Erro temporário: volta para a fila (aguardando) para tentar de novo.
  if (nova_tentativa && novo === 'aguardando' && atual === 'encaminhada') return true;
  return ORDEM[novo] > ORDEM[atual];
}

const previaDe = (texto) => String(texto || '').replace(/\s+/g, ' ').trim().slice(0, 80);

// loteItemId/parte (mensageria, §17): envio que faz parte de um item de lote, na ordem da parte.
function criar(db, { empresaId, canalId, aplicacaoId = null, usuarioId = null, origem, destino, tipo = 'texto', conteudo, correlacaoId = null, metadados = {}, detalhe = null, midiaId = null,
  loteItemId = null, parte = null }) {
  const id = novoId('mensagem');
  const t = agora();
  const previa = conteudo ? previaDe(conteudo) : tipo !== 'texto' ? previaDaMidia(tipo) : previaDe(conteudo);
  db.prepare(`INSERT INTO mensagens (id, empresa_id, canal_id, aplicacao_id, usuario_id, origem, destino, tipo, conteudo, previa, estado,
      correlacao_id, metadados, midia_id, criada_em, atualizada_em${loteItemId ? ', lote_item_id, parte' : ''})
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'aceita', ?, ?, ?, ?, ?${loteItemId ? ', ?, ?' : ''})`)
    .run(id, empresaId, canalId, aplicacaoId, usuarioId, origem, destino, tipo, conteudo, previa, correlacaoId, JSON.stringify(metadados || {}), midiaId, t, t,
      ...(loteItemId ? [loteItemId, parte] : []));
  db.prepare('INSERT INTO mensagem_estados (mensagem_id, estado, em, detalhe) VALUES (?, ?, ?, ?)').run(id, 'aceita', t, detalhe);
  return buscar(db, id);
}

// Devolve a linha nova ou null se a transição não vale (fica como estava).
function mudarEstado(db, id, novo, { detalhe = null, em = agora(), campos = {}, nova_tentativa = false } = {}) {
  return db.transaction(() => {
    const m = db.prepare('SELECT estado FROM mensagens WHERE id = ?').get(id);
    if (!m || !podeIr(m.estado, novo, { nova_tentativa })) return null;
    const extras = Object.keys(campos);
    db.prepare(`UPDATE mensagens SET estado = @estado, atualizada_em = @em${extras.map(c => `, ${c} = @${c}`).join('')} WHERE id = @id`)
      .run({ id, estado: novo, em, ...campos });
    db.prepare('INSERT INTO mensagem_estados (mensagem_id, estado, em, detalhe) VALUES (?, ?, ?, ?)').run(id, novo, em, detalhe);
    return buscar(db, id);
  })();
}

// Reenvio manual (só falhou/desconhecida): volta para o começo da fila.
function reabrir(db, id, detalhe) {
  return db.transaction(() => {
    const m = db.prepare('SELECT estado FROM mensagens WHERE id = ?').get(id);
    if (!m || !['falhou', 'desconhecida'].includes(m.estado)) return null;
    const t = agora();
    db.prepare(`UPDATE mensagens SET estado = 'aceita', tentativas = 0, proxima_tentativa_em = NULL, id_provedor = NULL, ultimo_erro = NULL, atualizada_em = ? WHERE id = ?`).run(t, id);
    db.prepare('INSERT INTO mensagem_estados (mensagem_id, estado, em, detalhe) VALUES (?, ?, ?, ?)').run(id, 'aceita', t, detalhe);
    return buscar(db, id);
  })();
}

// Envio por token de modelo (mensageria §17) não tem aplicação: "codigo · apelido" do token.
// Teste pela tela da Prévia (sem token): "Teste pela tela · usuário".
const SQL_TOKEN_MODELO = `(SELECT CASE WHEN l.modelo_token_id IS NOT NULL THEN (SELECT md.codigo || ' · ' || t.apelido FROM modelo_tokens t
        JOIN modelos_mensagem md ON md.id = t.modelo_id WHERE t.id = l.modelo_token_id)
      WHEN l.teste_usuario_id IS NOT NULL THEN 'Teste pela tela · ' || COALESCE((SELECT u.nome FROM usuarios u WHERE u.id = l.teste_usuario_id), 'usuário removido') END
      FROM lote_itens li JOIN lotes l ON l.id = li.lote_id WHERE li.id = m.lote_item_id)`;

function buscar(db, id) {
  return db.prepare(`SELECT m.*, c.nome AS canal_nome, a.nome AS aplicacao_nome, ${SQL_TOKEN_MODELO} AS token_modelo_nome
      FROM mensagens m JOIN canais c ON c.id = m.canal_id LEFT JOIN aplicacoes a ON a.id = m.aplicacao_id WHERE m.id = ?`).get(id) || null;
}

function porIdProvedor(db, canalId, idProvedor) {
  return db.prepare('SELECT * FROM mensagens WHERE canal_id = ? AND id_provedor = ?').get(canalId, idProvedor) || null;
}

function historico(db, id) {
  return db.prepare('SELECT estado, em, detalhe FROM mensagem_estados WHERE mensagem_id = ? ORDER BY id').all(id);
}

// Próxima da fila do canal: a mais antiga ainda não encaminhada cuja hora de tentar chegou.
// Parte de um item de lote (§17.5) só sai depois que o WhatsApp aceitou as anteriores (o envio
// devolveu o identificador): nenhuma anterior na fila, esperando nova tentativa ou em envio agora.
// Não espera o recibo "enviada" — se ele se perder, o item não fica preso; a ordem já está garantida
// porque o canal envia uma mensagem por vez.
function proximaDaFila(db, canalId, agoraIso = agora()) {
  return db.prepare(`SELECT * FROM mensagens m WHERE m.canal_id = ? AND m.estado IN ('aceita', 'aguardando')
      AND (m.proxima_tentativa_em IS NULL OR m.proxima_tentativa_em <= ?)
      AND (m.lote_item_id IS NULL OR NOT EXISTS (SELECT 1 FROM mensagens a WHERE a.lote_item_id = m.lote_item_id
        AND a.parte < m.parte AND (a.estado IN ('aceita', 'aguardando') OR (a.estado = 'encaminhada' AND a.id_provedor IS NULL))))
    ORDER BY m.criada_em, m.lote_item_id, m.parte, m.rowid LIMIT 1`).get(canalId, agoraIso) || null; // rowid: no mesmo milissegundo, a ordem de entrada (o id é aleatório)
}

// Partes seguintes de um item que ainda não saíram, quando a parte anterior falhou ou ficou sem
// confirmação: não seguem sozinhas (a ordem e o sentido do item já não são garantidos).
function partesSeguintesPendentes(db, m) {
  if (!m?.lote_item_id) return [];
  return db.prepare(`SELECT * FROM mensagens WHERE lote_item_id = ? AND parte > ? AND estado IN ('aceita', 'aguardando')
    ORDER BY parte`).all(m.lote_item_id, m.parte);
}

function contarFila(db, canalId) {
  return db.prepare("SELECT COUNT(*) AS n FROM mensagens WHERE canal_id = ? AND estado IN ('aceita', 'aguardando')").get(canalId).n;
}

// ── Formas de resposta (contratos.md FORMAS) ────────────────────────────────
// Arquivo da mensagem (§10): só a descrição; o conteúdo sai por GET /midias/:id.
const anexosDe = (db, m) => {
  const md = m.midia_id ? db.prepare('SELECT id, nome, mime, tamanho FROM midias WHERE id = ?').get(m.midia_id) : null;
  return md ? [{ id: md.id, nome: md.nome, mime: md.mime, tamanho: md.tamanho }] : [];
};
const aplicacaoDe = (m) => (m.aplicacao_id ? { id: m.aplicacao_id, nome: m.aplicacao_nome }
  : m.token_modelo_nome ? { id: null, nome: m.token_modelo_nome, tipo: 'token_modelo' } : null);

function paraResumo(m) {
  return {
    id: m.id, direcao: m.direcao, canal: { id: m.canal_id, nome: m.canal_nome }, aplicacao: aplicacaoDe(m), origem: m.origem,
    contato_mascarado: telefone.mascarar(m.destino), tipo: m.tipo, previa: m.previa, estado: m.estado,
    correlacao_id: m.correlacao_id, criada_em: m.criada_em, atualizada_em: m.atualizada_em,
  };
}

function paraDetalhe(db, m) {
  // texto completo só no detalhe (rota restrita à empresa dona); a lista leva só a prévia.
  return { ...paraResumo(m), texto: m.conteudo, historico_estados: historico(db, m.id), metadados: JSON.parse(m.metadados || '{}'), anexos: anexosDe(db, m), ultimo_erro: m.ultimo_erro };
}

function paraV1(db, m) {
  return {
    id: m.id, estado: m.estado, canal: m.canal_id, para_mascarado: telefone.mascarar(m.destino), tipo: m.tipo,
    correlacao_id: m.correlacao_id, criada_em: m.criada_em, atualizada_em: m.atualizada_em, historico_estados: historico(db, m.id),
  };
}

module.exports = {
  ORDEM, podeIr, criar, mudarEstado, reabrir, buscar, porIdProvedor, historico, proximaDaFila, partesSeguintesPendentes, contarFila,
  paraResumo, paraDetalhe, paraV1, SQL_TOKEN_MODELO,
};
