'use strict';

// Auditoria do recebimento (migração 20, docs/contratos.md §16). J2A Consultoria.
// Responsabilidades:
//  - ocorrências consultáveis: falha de gravação, lacuna que o WhatsApp não devolve, anexo não
//    guardado e resposta pelo celular que não pôde ser ligada a um atendimento. Nunca guarda
//    conteúdo nem identificador em claro (o identificador do WhatsApp cita o telefone): só o SHA-256;
//  - piso da recuperação: a falha ainda aberta mais antiga segura o ponto de controle do canal;
//  - chaves de mensagens apagadas pela limpeza manual, para que a recuperação não as reimporte.

const crypto = require('crypto');
const { novoId, agora } = require('../ids');

const TIPOS = new Set(['falha_gravacao', 'lacuna', 'midia_nao_guardada', 'saida_nao_vinculada']);
const ESCOPOS = new Set(['individual', 'grupo', 'canal']);
const DETALHE_MAXIMO = 300;

/** SHA-256 em hexadecimal de um texto técnico (nunca de conteúdo de mensagem). */
const hash = (texto) => crypto.createHash('sha256').update(String(texto)).digest('hex');

// Chaves de identificação, separadas por forma, para nunca colidirem entre conversa individual e grupo.
const chaves = Object.freeze({
  // Sem ID do provedor, distinguir conteúdos sem persistir texto nem um resumo público dele.
  semId(canalId, m) {
    const { hashSecreto } = require('../seguranca/cifra');
    return hashSecreto(JSON.stringify([canalId, m?.em, m?.de?.valor, m?.tipo,
      m?.id_decisao, m?.texto, m?.arquivo?.midia_id, m?.arquivo?.base64]), 'ocorrencia-sem-id');
  },
  /** Mensagem individual vista por um canal (entrada, envio do Talk ou resposta pelo celular). */
  individual: (canalId, idProvedor) => hash(`i|${canalId}|${idProvedor}`),
  /** Observação de grupo por um canal (identificador completo da sessão). */
  grupoObservacao: (canalId, idProvedor) => hash(`go|${canalId}|${idProvedor}`),
  /** Mensagem de grupo pelo id final: vale para qualquer número que observe o mesmo grupo. */
  grupoFinal: (grupoRef, idFinal) => hash(`gf|${grupoRef}|${idFinal}`),
});

function tabelaExiste(db, nome) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(nome);
}

/** true quando a migração 20 já foi aplicada (testes antigos montam bancos parciais). */
const ativo = (db) => tabelaExiste(db, 'recebimento_ocorrencias');

/**
 * Registra (ou soma, se ainda aberta com a mesma chave) uma ocorrência. Nunca lança: uma falha ao
 * registrar a falha não pode derrubar quem chama; devolve o id ou null.
 * @param {object} o { empresaId?, canalId, conversaWhatsappId?, escopo, tipo, motivo, detalhe?, chave?,
 *   mensagemEm?, periodoDe?, periodoAte?, quantidade? }
 */
function registrar(db, o) {
  try {
    if (!ativo(db) || !o?.canalId || !TIPOS.has(o.tipo) || !ESCOPOS.has(o.escopo) || !o.motivo) return null;
    const t = agora();
    const detalhe = o.detalhe ? String(o.detalhe).slice(0, DETALHE_MAXIMO) : null;
    const quantidade = Math.max(1, Number(o.quantidade) || 1);
    if (o.chave) {
      const aberta = db.prepare('SELECT id FROM recebimento_ocorrencias WHERE canal_id = ? AND tipo = ? AND chave = ? AND resolvida_em IS NULL')
        .get(o.canalId, o.tipo, o.chave);
      if (aberta) {
        db.prepare('UPDATE recebimento_ocorrencias SET quantidade = quantidade + 1, motivo = ?, detalhe = COALESCE(?, detalhe), atualizada_em = ? WHERE id = ?')
          .run(o.motivo, detalhe, t, aberta.id);
        return aberta.id;
      }
    }
    const id = novoId('ocorrencia');
    db.prepare(`INSERT INTO recebimento_ocorrencias (id, empresa_id, canal_id, conversa_whatsapp_id, escopo, tipo, motivo, detalhe, chave,
        mensagem_em, periodo_de, periodo_ate, quantidade, criada_em, atualizada_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, o.empresaId || null, o.canalId, o.conversaWhatsappId || null, o.escopo, o.tipo, String(o.motivo).slice(0, 60), detalhe,
        o.chave || null, o.mensagemEm || null, o.periodoDe || null, o.periodoAte || null, quantidade, t, t);
    return id;
  } catch (_) {
    return null;
  }
}

/** Fecha a ocorrência aberta desta mensagem (gravada depois, por nova tentativa ou recuperação). */
function resolver(db, canalId, chave, resolucao = 'gravada') {
  if (!chave || !ativo(db)) return 0;
  const t = agora();
  return db.prepare(`UPDATE recebimento_ocorrencias SET resolvida_em = ?, resolucao = ?, atualizada_em = ?
    WHERE canal_id = ? AND chave = ? AND tipo = 'falha_gravacao' AND resolvida_em IS NULL`).run(t, resolucao, t, canalId, chave).changes;
}

/**
 * Horário da falha de gravação ainda aberta mais antiga do canal (individual), ou null. A recuperação
 * começa no máximo aí, mesmo que mensagens mais novas tenham avançado o ponto de controle.
 */
function falhaMaisAntiga(db, canalId) {
  if (!ativo(db)) return null;
  return db.prepare(`SELECT MIN(mensagem_em) AS em FROM recebimento_ocorrencias
    WHERE canal_id = ? AND tipo = 'falha_gravacao' AND escopo = 'individual' AND resolvida_em IS NULL AND mensagem_em IS NOT NULL`).get(canalId)?.em || null;
}

/** Idem, para um grupo observado por um canal. */
function falhaMaisAntigaDoGrupo(db, canalId, conversaWhatsappId) {
  if (!ativo(db)) return null;
  return db.prepare(`SELECT MIN(mensagem_em) AS em FROM recebimento_ocorrencias
    WHERE canal_id = ? AND conversa_whatsapp_id = ? AND tipo = 'falha_gravacao' AND resolvida_em IS NULL AND mensagem_em IS NOT NULL`)
    .get(canalId, conversaWhatsappId)?.em || null;
}

/**
 * Falhas individuais abertas que já saíram da janela que o WhatsApp devolve: deixam de ser "a recuperar" e
 * viram lacuna declarada (não se promete o que o provedor não entrega). Devolve quantas mudaram.
 */
function encerrarForaDaJanela(db, canalId, limiteIso) {
  if (!ativo(db)) return 0;
  const t = agora();
  return db.prepare(`UPDATE recebimento_ocorrencias SET resolvida_em = ?, resolucao = 'fora_da_janela', atualizada_em = ?,
      detalhe = COALESCE(detalhe, '') || CASE WHEN detalhe IS NULL THEN '' ELSE ' ' END || 'O WhatsApp não devolve mais esta mensagem: ficou como lacuna.'
    WHERE canal_id = ? AND tipo = 'falha_gravacao' AND escopo = 'individual' AND resolvida_em IS NULL AND mensagem_em < ?`).run(t, t, canalId, limiteIso).changes;
}

/**
 * Lista as ocorrências da empresa (mais recentes primeiro). Filtros: canal_id, situacao
 * ('abertas' | 'resolvidas' | 'todas'), tipo. Só a empresa da sessão.
 */
function listar(db, empresaId, { canalId = null, situacao = 'abertas', tipo = null, limite = 100 } = {}) {
  if (!ativo(db)) return [];
  const onde = ['o.empresa_id = @empresa'];
  const p = { empresa: empresaId, limite: Math.min(Math.max(Number(limite) || 100, 1), 500) };
  if (canalId) { onde.push('o.canal_id = @canal'); p.canal = canalId; }
  if (situacao === 'abertas') onde.push('o.resolvida_em IS NULL');
  else if (situacao === 'resolvidas') onde.push('o.resolvida_em IS NOT NULL');
  if (tipo && TIPOS.has(tipo)) { onde.push('o.tipo = @tipo'); p.tipo = tipo; }
  return db.prepare(`SELECT o.id, o.canal_id, c.nome AS canal_nome, o.conversa_whatsapp_id, cw.nome AS grupo_nome, o.escopo, o.tipo,
      o.motivo, o.detalhe, o.mensagem_em, o.periodo_de, o.periodo_ate, o.quantidade, o.criada_em, o.atualizada_em, o.resolvida_em, o.resolucao
    FROM recebimento_ocorrencias o JOIN canais c ON c.id = o.canal_id
    LEFT JOIN conversas_whatsapp cw ON cw.id = o.conversa_whatsapp_id AND cw.empresa_id = o.empresa_id
    WHERE ${onde.join(' AND ')} ORDER BY o.criada_em DESC, o.id DESC LIMIT @limite`).all(p);
}

/** true se alguma das chaves foi apagada pela limpeza manual ou pela exclusão de pendências nesta empresa. */
function foiApagada(db, empresaId, lista) {
  const validas = (lista || []).filter(Boolean);
  if (!empresaId || !validas.length) return false;
  const placeholders = validas.map(() => '?').join(', ');
  if (tabelaExiste(db, 'mensagens_apagadas') &&
      db.prepare(`SELECT 1 FROM mensagens_apagadas WHERE empresa_id = ? AND chave IN (${placeholders}) LIMIT 1`).get(empresaId, ...validas)) {
    return true;
  }
  if (tabelaExiste(db, 'pendentes_apagadas') &&
      db.prepare(`SELECT 1 FROM pendentes_apagadas WHERE empresa_id = ? AND chave IN (${placeholders}) LIMIT 1`).get(empresaId, ...validas)) {
    return true;
  }
  return false;
}

/** Registra a chave de uma pendência excluída manualmente para impedir reentrega após reconexão. */
function registrarPendenteApagada(db, empresaId, chave, apagadaEm = agora()) {
  if (!empresaId || !chave || !tabelaExiste(db, 'pendentes_apagadas')) return false;
  db.prepare('INSERT OR IGNORE INTO pendentes_apagadas (empresa_id, chave, apagada_em) VALUES (?, ?, ?)').run(empresaId, chave, apagadaEm);
  return true;
}

module.exports = { chaves, hash, ativo, registrar, resolver, falhaMaisAntiga, falhaMaisAntigaDoGrupo, encerrarForaDaJanela, listar, foiApagada, registrarPendenteApagada };
