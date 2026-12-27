'use strict';

// N8 (CENTRAL-V5, docs/PROMPT-CENTRAL-INTEGRACOES-IA-TALK-V5-CORRECOES.md) — J2A Consultoria.
// Responsabilidades:
//  - listar entradas pendentes (número compartilhado aguardando/sem decisão do IA Command e
//    novas tentativas de gravação em canal de atendimento) isoladas por empresa, sem expor
//    texto da mensagem, arquivo ou telefone completo;
//  - excluir pendências elegíveis ("Sem decisão" em lote ou individual; "Nova tentativa de gravação"
//    somente uma por vez após 30 min), gravando chave em pendentes_apagadas (anti-reentrega),
//    removendo mídia órfã com segurança e registrando auditoria sem telefone nem conteúdo;
//  - reenviar a pergunta ao IA Command ("Tentar novamente") para itens "Sem decisão" pela fila
//    existente, nunca entregando ao atendimento sem decisão.

const { removerArquivos } = require('../limpeza');
const { erro } = require('../erros');
const { agora } = require('../ids');
const telefone = require('../seguranca/telefone');
const recebimento = require('../recebimento');

const PRAZO_SEM_DECISAO_MS = 30 * 60 * 1000;
const SITUACOES = new Set(['aguardando_decisao', 'sem_decisao', 'nova_tentativa']);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const FUSO_BRASILIA = '-03:00';
const emTentativa = new Set();

/** Só administrador da empresa (papel) ou da plataforma; sempre na empresa da sessão. */
function exigirPermissaoExclusao(contexto) {
  contexto.exigirEmpresa();
  if (!contexto.plataforma && contexto.papel !== 'admin_empresa') {
    throw erro('sem_permissao', 'Só o administrador da empresa ou da plataforma pode excluir mensagens pendentes.');
  }
}

function classificarSituacao(usoCanal, criadaEm, agoraMs) {
  if (usoCanal === 'atendimento') return 'nova_tentativa';
  const paradaMs = Math.max(0, agoraMs - Date.parse(criadaEm));
  return paradaMs >= PRAZO_SEM_DECISAO_MS ? 'sem_decisao' : 'aguardando_decisao';
}

function parseDadosSeguro(raw) {
  try {
    return JSON.parse(raw || '{}') || {};
  } catch (_) {
    return {};
  }
}

function limparDataFiltro(v, nomeCampo) {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (ISO.test(s) && !Number.isNaN(Date.parse(s))) return new Date(s).toISOString();
  throw erro('requisicao_invalida', 'Confira os campos destacados.', { campos: { [nomeCampo]: 'Data inválida.' } });
}

/**
 * Lista pendências da empresa da sessão (sem texto, sem arquivo, telefone mascarado).
 * @param {import('better-sqlite3').Database} db
 * @param {string} empresaId
 * @param {object} [filtros]
 */
function listar(db, empresaId, { canalId = null, situacao = null, de = null, ate = null, agoraMs = Date.now() } = {}) {
  const deIso = limparDataFiltro(de, 'de');
  const ateIso = limparDataFiltro(ate, 'ate');
  const sitFiltro = situacao && SITUACOES.has(String(situacao)) ? String(situacao) : null;

  if (canalId) {
    const canal = db.prepare('SELECT id FROM canais WHERE id = ? AND atendimento_empresa_id = ?').get(String(canalId), empresaId);
    if (!canal) return { itens: [], total: 0, mais_antiga_em: null };
  }

  const onde = ['c.atendimento_empresa_id = @empresa', 'p.empresa_entrada = @empresa'];
  const params = { empresa: empresaId };
  if (canalId) { onde.push('p.canal_id = @canalId'); params.canalId = String(canalId); }
  const deMs = deIso ? Date.parse(deIso.length === 10 ? deIso + 'T00:00:00.000' + FUSO_BRASILIA : deIso) : -Infinity;
  const ateMs = ateIso ? Date.parse(ateIso.length === 10 ? ateIso + 'T23:59:59.999' + FUSO_BRASILIA : ateIso) : Infinity;
  if (!(deMs <= ateMs)) throw erro('requisicao_invalida', 'Confira o período informado.');

  const linhas = db.prepare(`
    SELECT p.canal_id, p.referencia, p.dados, p.criada_em, p.ultima_tentativa_em, p.tentativas,
           c.nome AS canal_nome, c.uso AS canal_uso
    FROM atendimento_entradas_pendentes p
    JOIN canais c ON c.id = p.canal_id
    WHERE ${onde.join(' AND ')}
    ORDER BY p.criada_em ASC, p.rowid ASC
  `).all(params);

  const itens = [];
  for (const r of linhas) {
    const sit = classificarSituacao(r.canal_uso, r.criada_em, agoraMs);
    if (sitFiltro && sit !== sitFiltro) continue;
    const d = parseDadosSeguro(r.dados);
    // O período se refere ao recebimento. A espera de 30 minutos começa na entrada na fila.
    const instante = typeof d.em === 'string' && ISO.test(d.em) ? Date.parse(d.em) : NaN;
    const recebido = Number.isFinite(instante) ? instante : Date.parse(r.criada_em);
    if (recebido < deMs || recebido > ateMs) continue;
    const paradaMs = Math.max(0, agoraMs - Date.parse(r.criada_em));
    const tel = d?.de?.valor ? telefone.mascarar(d.de.valor) : '—';
    const podeExcluirIndividual = sit === 'sem_decisao' || (sit === 'nova_tentativa' && paradaMs >= PRAZO_SEM_DECISAO_MS);
    itens.push({
      canal_id: r.canal_id,
      canal_nome: r.canal_nome,
      mensagem_id: r.referencia,
      telefone_mascarado: tel,
      tipo: d?.tipo || 'texto',
      recebida_em: new Date(recebido).toISOString(),
      criada_em: r.criada_em,
      tempo_parada_ms: paradaMs,
      tentativas: Number(r.tentativas) || 0,
      ultima_tentativa_em: r.ultima_tentativa_em || null,
      situacao: sit,
      pode_marcar_lote: sit === 'sem_decisao',
      pode_excluir_individual: podeExcluirIndividual,
      pode_tentar_novamente: sit === 'sem_decisao',
    });
  }

  itens.sort((a, b) => a.recebida_em.localeCompare(b.recebida_em));
  return {
    itens,
    total: itens.length,
    mais_antiga_em: itens.length ? itens[0].recebida_em : null,
  };
}

function coletarArquivoOrfaoParaRemover(db, empresaId, dados) {
  const midiaId = dados?.midia_id || dados?.arquivo?.midia_id || null;
  if (!midiaId) return null;
  const m = db.prepare('SELECT id, caminho FROM midias WHERE id = ? AND empresa_id = ?').get(String(midiaId), empresaId);
  if (!m) return null;
  const usadaEmItem = db.prepare('SELECT 1 FROM conversa_itens WHERE midia_id = ? LIMIT 1').get(m.id);
  const usadaEmGrupo = db.prepare('SELECT 1 FROM conversa_mensagens WHERE midia_id = ? LIMIT 1').get(m.id);
  const usadaEmSaida = db.prepare('SELECT 1 FROM mensagens WHERE midia_id = ? LIMIT 1').get(m.id);
  if (usadaEmItem || usadaEmGrupo || usadaEmSaida) return null;
  const outras = db.prepare('SELECT dados FROM atendimento_entradas_pendentes').all();
  for (const o of outras) {
    const od = parseDadosSeguro(o.dados);
    if ((od?.midia_id || od?.arquivo?.midia_id) === m.id) return null;
  }
  const caminho = m.caminho;
  db.prepare('DELETE FROM midias WHERE id = ? AND empresa_id = ?').run(m.id, empresaId);
  if (!caminho) return null;
  const usadaMesmoCaminho = db.prepare('SELECT 1 FROM midias WHERE caminho = ? LIMIT 1').get(caminho);
  return usadaMesmoCaminho ? null : caminho;
}

/**
 * Exclui pendências elegíveis da empresa da sessão, registrando anti-reentrega e auditoria.
 * @param {import('better-sqlite3').Database} db
 * @param {object} contexto
 * @param {Array<{canal_id: string, mensagem_id: string}>} itens
 * @param {{ agoraMs?: number, auditar?: Function }} [opcoes]
 */
function excluir(db, contexto, itens, { agoraMs = Date.now(), auditar = null, porReferencia = false } = {}) {
  exigirPermissaoExclusao(contexto);
  const empresaId = contexto.exigirEmpresa();
  if (!Array.isArray(itens) || !itens.length) {
    throw erro('requisicao_invalida', 'Selecione pelo menos uma mensagem para excluir.', { campos: { itens: 'Lista obrigatória.' } });
  }
  if (itens.length > 500) {
    throw erro('requisicao_invalida', 'Selecione no máximo 500 mensagens por vez.', { campos: { itens: 'Limite de 500 por operação.' } });
  }

  const unicos = [];
  const vistos = new Set();
  for (const it of itens) {
    const canalId = String(it?.canal_id || '').trim();
    const mensagemId = String(it?.mensagem_id || '').trim();
    if (!canalId || !mensagemId) {
      throw erro('requisicao_invalida', 'Identificador de mensagem pendente inválido.', { campos: { itens: 'Informe canal_id e mensagem_id.' } });
    }
    const k = `${canalId}|${mensagemId}`;
    if (!vistos.has(k)) { vistos.add(k); unicos.push({ canal_id: canalId, mensagem_id: mensagemId }); }
  }

  const ehLote = unicos.length > 1;
  const t = new Date(agoraMs).toISOString();
  const excluidos = [];
  const ignorados = [];
  const recusados = [];
  const porCanal = new Map(); // canal_id -> { canalNome, quantidade }
  let arquivosNaFila = false;

  db.transaction(() => {
    for (const it of unicos) {
      const reg = db.prepare(`
        SELECT p.canal_id, p.mensagem_id, p.dados, p.criada_em, c.nome AS canal_nome, c.uso AS canal_uso
        FROM atendimento_entradas_pendentes p
        JOIN canais c ON c.id = p.canal_id
        WHERE p.canal_id = ? AND p.${porReferencia ? 'referencia' : 'mensagem_id'} = ? AND p.empresa_entrada = c.atendimento_empresa_id AND c.atendimento_empresa_id = ?
      `).get(it.canal_id, it.mensagem_id, empresaId);

      if (!reg) {
        ignorados.push(it);
        continue;
      }

      const sit = classificarSituacao(reg.canal_uso, reg.criada_em, agoraMs);
      const paradaMs = Math.max(0, agoraMs - Date.parse(reg.criada_em));
      if (sit === 'aguardando_decisao') {
        recusados.push({ ...it, motivo: 'aguardando_decisao' });
        continue;
      }
      if (sit === 'nova_tentativa' && (ehLote || paradaMs < PRAZO_SEM_DECISAO_MS)) {
        recusados.push({ ...it, motivo: ehLote ? 'nova_tentativa_em_lote' : 'nova_tentativa_recente' });
        continue;
      }

      const dados = parseDadosSeguro(reg.dados);
      const chave = recebimento.chaves.individual(reg.canal_id, reg.mensagem_id);
      recebimento.registrarPendenteApagada(db, empresaId, chave, t);
      db.prepare('DELETE FROM atendimento_entradas_pendentes WHERE canal_id = ? AND mensagem_id = ?')
        .run(reg.canal_id, reg.mensagem_id);
      recebimento.resolver(db, reg.canal_id, chave, 'apagada');
      const caminhoOrfao = coletarArquivoOrfaoParaRemover(db, empresaId, dados);
      if (caminhoOrfao) {
        db.prepare('INSERT OR IGNORE INTO midias_remover (caminho, limpeza_id, criada_em) VALUES (?, NULL, ?)')
          .run(caminhoOrfao, t);
        arquivosNaFila = true;
      }

      excluidos.push(it);
      const atual = porCanal.get(reg.canal_id) || { canalNome: reg.canal_nome, quantidade: 0 };
      atual.quantidade += 1;
      porCanal.set(reg.canal_id, atual);
    }

    if (typeof auditar === 'function') {
      for (const [canalId, info] of porCanal) {
        auditar(
          empresaId,
          `Excluiu ${info.quantidade} mensagem(ns) sem decisão no canal ${info.canalNome || canalId}.`,
          canalId,
        );
      }
    }
  }).immediate();

  // A fila sobrevive a uma queda ou falha no disco. O servidor repete a limpeza.
  if (arquivosNaFila && !db.inTransaction) removerArquivos(db);

  return {
    excluidos: excluidos.length,
    ignorados: ignorados.length,
    recusados: recusados.length,
    detalhes_recusados: recusados,
  };
}

/**
 * Repete a pergunta ao IA Command pela fila existente para mensagens "Sem decisão".
 * Nunca entrega ao atendimento sem a decisão.
 * @param {import('better-sqlite3').Database} db
 * @param {object} contexto
 * @param {Array<{canal_id: string, mensagem_id: string}>} itens
 * @param {{ atendimento: object, agoraMs?: number }} opcoes
 */
async function tentarNovamente(db, contexto, itens, { atendimento, agoraMs = Date.now(), porReferencia = false }) {
  const empresaId = contexto.exigirEmpresa();
  if (!Array.isArray(itens) || !itens.length) {
    throw erro('requisicao_invalida', 'Selecione pelo menos uma mensagem para tentar novamente.', { campos: { itens: 'Lista obrigatória.' } });
  }
  if (itens.length > 200) {
    throw erro('requisicao_invalida', 'Selecione no máximo 200 mensagens por vez.', { campos: { itens: 'Limite de 200 por operação.' } });
  }

  const elegiveis = [];
  let ignorados = 0;
  const vistos = new Set();

  for (const it of itens) {
    const canalId = String(it?.canal_id || '').trim();
    const mensagemId = String(it?.mensagem_id || '').trim();
    if (!canalId || !mensagemId) continue;
    const k = `${canalId}|${mensagemId}`;
    if (vistos.has(k)) continue;
    vistos.add(k);

    const reg = db.prepare(`
      SELECT p.canal_id, p.mensagem_id, p.criada_em, c.uso AS canal_uso
      FROM atendimento_entradas_pendentes p
      JOIN canais c ON c.id = p.canal_id
      WHERE p.canal_id = ? AND p.${porReferencia ? 'referencia' : 'mensagem_id'} = ? AND p.empresa_entrada = c.atendimento_empresa_id AND c.atendimento_empresa_id = ?
    `).get(canalId, mensagemId, empresaId);

    if (!reg) { ignorados += 1; continue; }
    const sit = classificarSituacao(reg.canal_uso, reg.criada_em, agoraMs);
    const chaveFila = JSON.stringify([reg.canal_id, reg.mensagem_id]);
    if (sit !== 'sem_decisao' || emTentativa.has(chaveFila)) { ignorados += 1; continue; }
    emTentativa.add(chaveFila);
    elegiveis.push({ canal_id: reg.canal_id, mensagem_id: reg.mensagem_id, chave: chaveFila });
  }

  if (elegiveis.length && atendimento && typeof atendimento._enfileirarPendente === 'function') {
    setImmediate(async () => {
      for (const it of elegiveis) {
        try {
          await atendimento._enfileirarPendente(it.canal_id, it.mensagem_id).catch(() => null);
        } finally {
          emTentativa.delete(it.chave);
        }
        await new Promise((r) => setImmediate(r));
      }
    });
  } else {
    for (const it of elegiveis) emTentativa.delete(it.chave);
  }

  return { tentados: elegiveis.length, ignorados };
}

module.exports = {
  PRAZO_SEM_DECISAO_MS,
  exigirPermissaoExclusao,
  classificarSituacao,
  listar,
  excluir,
  tentarNovamente,
};
