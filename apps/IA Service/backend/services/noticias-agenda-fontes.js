'use strict';

const ASSUNTOS = ['tecnico', 'marketing'];

function referenciaSocial(id, assunto) {
  return String(id) + ':' + assunto;
}

function opcoesDaFonte(fonte) {
  return [['tecnico', 'Técnico'], ['marketing', 'Marketing']].map(([assunto, rotulo]) => ({
    id: referenciaSocial(fonte.id, assunto), assunto, nome: `${fonte.nome} — ${rotulo}`
  }));
}

function idDaFonte(referencia) {
  if (Number.isSafeInteger(referencia) && referencia > 0) return referencia;
  if (typeof referencia !== 'string') return null;
  const partes = /^([1-9]\d*):(tecnico|marketing)$/.exec(referencia);
  const id = partes ? Number(partes[1]) : null;
  return Number.isSafeInteger(id) ? id : null;
}

function incluiFonte(agenda, fonteId) {
  return agenda.fontesIds === null || agenda.fontesIds.some(ref => idDaFonte(ref) === fonteId);
}

function incluiNoticia(agenda, fonteId, assunto) {
  if (!ASSUNTOS.includes(assunto)) return false;
  if (agenda.fontesIds === null) return agenda.assunto === assunto;
  return agenda.fontesIds.includes(referenciaSocial(fonteId, assunto)) ||
    (agenda.assunto === assunto && agenda.fontesIds.includes(fonteId));
}

function filtroNoticias(agenda) {
  const parametros = ASSUNTOS.flatMap(assunto => {
    if (agenda.fontesIds === null && agenda.assunto === assunto) return [assunto, null, null];
    const referencias = (agenda.fontesIds || []).filter(ref => typeof ref === 'number'
      ? agenda.assunto === assunto : ref.endsWith(':' + assunto));
    const ids = JSON.stringify(referencias.map(idDaFonte));
    return [assunto, ids, ids];
  });
  return {
    sql: '(r.assunto=? AND (? IS NULL OR r.fonte_id IN (SELECT value FROM json_each(?)))) OR (r.assunto=? AND (? IS NULL OR r.fonte_id IN (SELECT value FROM json_each(?))))',
    parametros
  };
}

module.exports = { opcoesDaFonte, idDaFonte, incluiFonte, incluiNoticia, filtroNoticias };
