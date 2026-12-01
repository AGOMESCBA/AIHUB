'use strict';

// Confere pendências de atendimento antes da inativação, sem ler ou modificar banco.
// A consulta dos atendimentos e a revalidação atômica são responsabilidades do servidor.

/** Verifica um identificador textual sem espaços externos. */
function idValido(valor) {
  return typeof valor === 'string' && valor.length > 0 && valor === valor.trim();
}

/**
 * Lista atendimentos abertos da empresa ainda atribuídos à pessoa a ser inativada.
 * O chamador deve fornecer uma consulta completa e confiável, independentemente de paginação,
 * e repetir a verificação na mesma transação da inativação para evitar novas atribuições.
 * Não transfere atendimentos nem altera a sessão de WhatsApp.
 * @param {{empresaId:string, usuarioId:string, atendimentos:Array<{
 *   id:string, empresaId:string, responsavelId:string|null, situacao:'aberta'|'encerrada'}>}} p
 * @returns {{permitida:boolean, pendentes:string[]}}
 */
function avaliar(p) {
  if (!p || !idValido(p.empresaId) || !idValido(p.usuarioId) || !Array.isArray(p.atendimentos)) {
    throw new TypeError('Empresa, usuário e atendimentos são obrigatórios.');
  }
  const ids = new Set();
  const pendentes = [];
  for (const atendimento of p.atendimentos) {
    if (!atendimento || !idValido(atendimento.id) || !idValido(atendimento.empresaId)
      || (atendimento.responsavelId !== null && !idValido(atendimento.responsavelId))
      || !['aberta', 'encerrada'].includes(atendimento.situacao) || ids.has(atendimento.id)) {
      throw new TypeError('Atendimento inválido ou repetido.');
    }
    ids.add(atendimento.id);
    if (atendimento.empresaId === p.empresaId && atendimento.responsavelId === p.usuarioId
      && atendimento.situacao === 'aberta') pendentes.push(atendimento.id);
  }
  return { permitida: pendentes.length === 0, pendentes };
}

module.exports = { avaliar };
