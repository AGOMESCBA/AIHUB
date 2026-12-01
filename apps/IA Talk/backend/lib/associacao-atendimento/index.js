'use strict';

// Avalia uma escolha explícita de atendimento sem acessar dados ou executar alterações.
// A autorização do usuário e a persistência da escolha são responsabilidade do chamador.

/** Valida um identificador recebido do contexto ou de um registro. */
function identificador(valor) {
  return typeof valor === 'string' && valor.length > 0 && valor === valor.trim();
}

/**
 * Avalia uma escolha manual entre atendimentos previamente consultados pelo chamador.
 * Sem escolha, mantém a mensagem pendente; não deduz atendimento pelo conteúdo ou quantidade.
 * Uma correção de registro já enviado ao sistema externo requer tratamento manual.
 * @param {{empresaId:string, conversaId:string, atendimentoEscolhidoId?:string|null,
 *   atendimentos:Array<{id:string, empresaId:string, conversaId:string}>,
 *   atendimentoAnteriorId?:string|null, registradoExternamente:boolean}} dados
 * @returns {{estado:'pendente'|'associar'|'inalterada'|'escolha_invalida', atendimentoId?:string,
 *   divergenciaExterna?:boolean}}
 */
function avaliar(dados) {
  if (!dados || !identificador(dados.empresaId) || !identificador(dados.conversaId)
    || !Array.isArray(dados.atendimentos) || typeof dados.registradoExternamente !== 'boolean') {
    throw new TypeError('Contexto, atendimentos e situação externa são obrigatórios.');
  }
  for (const id of [dados.atendimentoEscolhidoId, dados.atendimentoAnteriorId]) {
    if (id != null && !identificador(id)) throw new TypeError('Identificador de atendimento inválido.');
  }
  if (dados.registradoExternamente && dados.atendimentoAnteriorId == null) {
    throw new TypeError('O atendimento anterior é obrigatório para registro externo.');
  }
  const ids = new Set();
  for (const item of dados.atendimentos) {
    if (!item || !identificador(item.id) || !identificador(item.empresaId) || !identificador(item.conversaId)
      || ids.has(item.id)) throw new TypeError('Atendimento inválido ou repetido.');
    ids.add(item.id);
  }
  const escolhido = dados.atendimentoEscolhidoId;
  if (escolhido == null) return { estado: 'pendente' };
  const destino = dados.atendimentos.find(item => item.id === escolhido
    && item.empresaId === dados.empresaId && item.conversaId === dados.conversaId);
  if (!destino) return { estado: 'escolha_invalida' };
  if (escolhido === dados.atendimentoAnteriorId) return { estado: 'inalterada', atendimentoId: escolhido };
  return { estado: 'associar', atendimentoId: escolhido,
    divergenciaExterna: dados.registradoExternamente && dados.atendimentoAnteriorId != null };
}

module.exports = { avaliar };
