'use strict';

// Compara metadados de duas observações de grupo para apoiar uma prova isolada.
// Não lê mensagens, une registros, acessa banco ou considera IDs estáveis como garantia.

/**
 * Compara somente empresa, identificador integral do grupo e ID final recebido.
 * Mesmo ID final é apenas indício; IDs diferentes também não provam eventos distintos.
 * O chamador deve obter o contexto da empresa de uma fonte autorizada.
 * @param {{empresaId:string, grupoRef:string, idFinal?:string|null}} primeira
 * @param {{empresaId:string, grupoRef:string, idFinal?:string|null}} segunda
 * @returns {'escopos_distintos'|'possivel_duplicata'|'indeterminado'}
 */
function comparar(primeira, segunda) {
  for (const item of [primeira, segunda]) {
    if (!item || typeof item.empresaId !== 'string' || !item.empresaId.trim()
      || typeof item.grupoRef !== 'string' || !item.grupoRef.trim()
      || item.empresaId !== item.empresaId.trim() || item.grupoRef !== item.grupoRef.trim()) {
      throw new TypeError('Empresa e grupo completos são obrigatórios.');
    }
    if (item.idFinal !== undefined && item.idFinal !== null
      && (typeof item.idFinal !== 'string' || !item.idFinal.trim() || item.idFinal !== item.idFinal.trim())) {
      throw new TypeError('O identificador, quando informado, deve ser um texto válido.');
    }
  }
  if (primeira.empresaId !== segunda.empresaId || primeira.grupoRef !== segunda.grupoRef) return 'escopos_distintos';
  if (primeira.idFinal && segunda.idFinal && primeira.idFinal === segunda.idFinal) return 'possivel_duplicata';
  return 'indeterminado';
}

module.exports = { comparar };
