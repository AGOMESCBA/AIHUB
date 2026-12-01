'use strict';

// Avalia a proposta isolada de acesso a atendimentos por canais institucionais ou individuais.
// Os fatos devem vir do servidor, e precisam ser revalidados na operação real.

/** Exige valores booleanos explícitos para evitar permissão por dado ausente. */
function validarFatos(objeto, campos) {
  if (!objeto || campos.some(campo => typeof objeto[campo] !== 'boolean')) {
    throw new TypeError('Fatos de acesso ausentes ou inválidos.');
  }
}

/**
 * Avalia acesso a um atendimento, não a todo o histórico do grupo ou de um número individual.
 * Institucional: visão por setor, responsabilidade ou supervisão; resposta depende de acesso,
 * setor autorizado no canal e atendimento sem outro responsável. Individual: exige autorização
 * explícita para ver e, ao enviar, também para enviar no número escolhido.
 * Não verifica conexão, estado do atendimento, participação no grupo ou concorrência.
 * @param {{tipo:'institucional'|'individual', acao:'ver'|'enviar', mesmaEmpresa:boolean,
 *   usuarioAtivo:boolean, membroEmpresa:boolean, canalVinculado:boolean, setorCanal:boolean,
 *   membroSetor:boolean, responsavel:boolean, possuiOutroResponsavel:boolean, emTriagem:boolean,
 *   supervisiona:boolean, autorizacaoVer:boolean, autorizacaoEnviar:boolean}} p
 * @returns {boolean} Decisão proposta, sem efeitos nem acesso a dados.
 */
function permitir(p) {
  if (!p || !['institucional', 'individual'].includes(p.tipo) || !['ver', 'enviar'].includes(p.acao)) {
    throw new TypeError('Tipo de canal ou ação inválidos.');
  }
  validarFatos(p, ['mesmaEmpresa', 'usuarioAtivo', 'membroEmpresa', 'canalVinculado', 'setorCanal',
    'membroSetor', 'responsavel', 'possuiOutroResponsavel', 'emTriagem', 'supervisiona',
    'autorizacaoVer', 'autorizacaoEnviar']);
  if (p.responsavel && p.possuiOutroResponsavel) throw new TypeError('Responsabilidade contraditória.');
  if (!p.mesmaEmpresa || !p.usuarioAtivo || !p.membroEmpresa || !p.canalVinculado) return false;
  if (p.tipo === 'individual') {
    return p.autorizacaoVer && (p.acao === 'ver' || (p.autorizacaoEnviar && !p.possuiOutroResponsavel));
  }
  const visivel = p.supervisiona || (!p.emTriagem && (p.responsavel || p.membroSetor));
  if (p.acao === 'ver') return visivel;
  return visivel && p.setorCanal && !p.emTriagem && !p.possuiOutroResponsavel;
}

module.exports = { permitir };
