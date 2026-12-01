'use strict';

// Planeja a transferência em lote sem alterar atendimentos ou consultar dados externos.
// Empresa, permissões e disponibilidade devem ser comprovadas pelo servidor em transação.

/** Verifica um identificador textual sem espaços nas extremidades. */
function idValido(valor) {
  return typeof valor === 'string' && valor.length > 0 && valor === valor.trim();
}

/**
 * Confere todos os atendimentos antes de liberar um plano completo ou devolver pendências.
 * A operação real deve revalidar os fatos e gravar transferências e auditoria atomicamente;
 * esta função não consulta banco nem autoriza uso de número por si só.
 * @param {{empresaId:string, origemId:string, destinoId:string,
 *   itens:Array<{id:string, empresaId:string, responsavelId:string, aberta:boolean,
 *   destinoAtivo:boolean, destinoNoSetor:boolean, podeContinuar:boolean}>}} p
 * @returns {{permitida:boolean, transferencias:Array, pendencias:Array}}
 */
function planejar(p) {
  if (!p || !idValido(p.empresaId) || !idValido(p.origemId) || !idValido(p.destinoId)
    || p.origemId === p.destinoId || !Array.isArray(p.itens) || !p.itens.length) {
    throw new TypeError('Informe empresa, pessoas diferentes e pelo menos um atendimento.');
  }
  const ids = new Set();
  const pendencias = [];
  for (const item of p.itens) {
    if (!item || !idValido(item.id) || !idValido(item.empresaId) || !idValido(item.responsavelId)
      || ['aberta', 'destinoAtivo', 'destinoNoSetor', 'podeContinuar'].some(k => typeof item[k] !== 'boolean')
      || ids.has(item.id)) throw new TypeError('Atendimento inválido ou repetido.');
    ids.add(item.id);
    const motivos = [];
    if (item.empresaId !== p.empresaId) motivos.push('empresa_diferente');
    if (item.responsavelId !== p.origemId) motivos.push('responsavel_diferente');
    if (!item.aberta) motivos.push('atendimento_nao_aberto');
    if (!item.destinoAtivo) motivos.push('destino_inativo');
    if (!item.destinoNoSetor) motivos.push('destino_fora_do_setor');
    if (!item.podeContinuar) motivos.push('sem_meio_autorizado');
    if (motivos.length) pendencias.push({ atendimentoId: item.id, motivos });
  }
  return pendencias.length
    ? { permitida: false, transferencias: [], pendencias }
    : { permitida: true, transferencias: p.itens.map(i => ({ atendimentoId: i.id, destinoId: p.destinoId })), pendencias: [] };
}

module.exports = { planejar };
