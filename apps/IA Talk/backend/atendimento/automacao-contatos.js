'use strict';

// Contatos autorizados para a automação do setor — J2A Consultoria (Jaade, piloto restrito, autorização
// do responsável em 17/12/2026).
//
// A automação (setores.automacao_aplicacao_id) só atende o contato que está na lista do PRÓPRIO setor:
//   setores.distribuicao (JSON) → "automacao_contatos": ["55DDNNNNNNNNN", ...]
// Sem migração. Lida só da coluna do setor (nunca herdada da política da empresa). Lista ausente, vazia,
// com mais de 50 itens ou com QUALQUER item fora do formato (rejeitada inteira), ou sem o telefone do
// contato → ninguém/esse contato NÃO vai à automação: a conversa segue o setor como atendimento humano (fluxo normal). Comparação pelo número com e sem o nono
// dígito (seguranca/telefone). Conferida na entrada, na troca de setor, antes de cada despacho da resposta
// da automação e de cada entrega/reentrega de mensagem.recebida.
//
// A lista não sai inteira pela API de setores (só a quantidade) e não pode ser gravada por ela: o
// procedimento de ativação e retorno está em docs/continuidade-jaade-claude.md (registro de 17/12).

const telefone = require('../seguranca/telefone');
const { aplicacaoPronta } = require('../webhooks');

const LIMITE = 50;

// Formato estrito de cada item, conferido ANTES da normalização permissiva de seguranca/telefone (que
// tira letras e sinais): só dígitos, com DDI, 12 ou 13 posições. Ex.: "5565988881001".
const ITEM = /^\d{12,13}$/;

/**
 * Confere a lista inteira (C10.1): não é lista, passa de LIMITE ou tem QUALQUER item fora do formato →
 * a configuração toda é rejeitada (nenhum contato autorizado). Nada é filtrado nem cortado.
 */
function validarLista(lista) {
  if (!Array.isArray(lista)) return { ok: false, motivo: 'nao_e_lista' };
  if (lista.length > LIMITE) return { ok: false, motivo: 'acima_do_limite' };
  if (!lista.every(n => typeof n === 'string' && ITEM.test(n))) return { ok: false, motivo: 'item_invalido' };
  return { ok: true, motivo: null };
}

/** Lista do setor (só a coluna dele). Ausente ou inválida (qualquer item ruim ou > LIMITE) → []. */
function listaDoSetor(db, setorId) {
  const s = db.prepare('SELECT distribuicao FROM setores WHERE id = ?').get(setorId);
  let d = null;
  try { d = JSON.parse(s?.distribuicao || 'null'); } catch (_) { return []; }
  const lista = d && typeof d === 'object' && !Array.isArray(d) ? d.automacao_contatos : null;
  return validarLista(lista).ok ? lista.slice() : [];
}

/** O telefone do contato está autorizado para a automação do setor?
 * Sem lista restritiva configurada (produção) = liberado para todos os telefones válidos.
 * Se houver lista explícita em `automacao_contatos`, restringe aos números dela. */
function contatoAutorizado(db, setorId, tel) {
  if (!tel || !telefone.valido(tel)) return false;
  const s = db.prepare('SELECT distribuicao FROM setores WHERE id = ?').get(setorId);
  let d = null;
  try { d = JSON.parse(s?.distribuicao || 'null'); } catch (_) { return true; }
  if (!d || typeof d !== 'object' || Array.isArray(d) || !('automacao_contatos' in d) || d.automacao_contatos == null) return true;
  if (Array.isArray(d.automacao_contatos) && d.automacao_contatos.length === 0) return true;
  return validarLista(d.automacao_contatos).ok && d.automacao_contatos.some(n => telefone.mesmoNumero(n, tel));
}

/**
 * A aplicação pode atender esta conversa agora? Conversa aberta, sem pessoa, com ESTA aplicação, no setor
 * que aponta para ela, aplicação pronta no canal e contato na lista do setor.
 */
function conversaAutorizada(db, conversaId, aplicacaoId) {
  const cv = db.prepare(`SELECT cv.empresa_id, cv.canal_id, cv.setor_id, cv.situacao, cv.responsavel_id, cv.automacao_aplicacao_id,
      s.automacao_aplicacao_id AS do_setor, ct.telefone FROM conversas cv JOIN setores s ON s.id = cv.setor_id
      JOIN contatos ct ON ct.id = cv.contato_id WHERE cv.id = ?`).get(String(conversaId || ''));
  return !!cv && cv.situacao === 'aberta' && !cv.responsavel_id && !!aplicacaoId && cv.automacao_aplicacao_id === aplicacaoId
    && cv.do_setor === aplicacaoId && aplicacaoPronta(db, { aplicacaoId, empresaId: cv.empresa_id, canalId: cv.canal_id })
    && contatoAutorizado(db, cv.setor_id, cv.telefone);
}

/** Para a API de setores: a lista não sai (só quantos números válidos). */
function semLista(distribuicao, db, setorId) {
  if (!distribuicao || typeof distribuicao !== 'object' || !('automacao_contatos' in distribuicao)) return distribuicao;
  const { automacao_contatos: _fora, ...resto } = distribuicao;
  const total = listaDoSetor(db, setorId).length;
  // Lista presente mas rejeitada: avisa quem administra (sem mostrar os números).
  const rejeitada = !validarLista(distribuicao.automacao_contatos).ok;
  return { ...resto, automacao_contatos_total: total, ...(rejeitada ? { automacao_contatos_invalida: true } : {}) };
}

module.exports = { validarLista, listaDoSetor, contatoAutorizado, conversaAutorizada, semLista, LIMITE };
