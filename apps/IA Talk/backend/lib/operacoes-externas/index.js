'use strict';

// Protótipo puro para decidir o próximo estado de uma operação externa.
// Não executa operações, verifica permissões, persiste dados nem integra serviços.
// O chamador deverá validar empresa, autorização, evidências e concorrência.

const ESTADOS = Object.freeze([
  'aguardando_chamado', 'pendente', 'enviando', 'confirmada', 'falhou',
  'indeterminada', 'reconciliando', 'resolvida_manual', 'cancelada',
]);

/**
 * Decide uma transição explícita. Falha fechada para estados e eventos inválidos.
 * `reconciliacaoValidada` e `revisaoAutorizada` são fatos verificados pelo chamador;
 * nenhuma dessas flags, isoladamente, prova que um registro existe ou não existe.
 * A confirmação de ausência exige busca conclusiva ou decisão humana autorizada.
 *
 * @param {{estado: string, evento: string, reconciliacaoValidada?: boolean,
 *          revisaoAutorizada?: boolean}} entrada
 * @returns {string} Próximo estado; não altera a entrada.
 * @throws {TypeError|Error} Entrada inválida ou transição não permitida.
 */
function proximoEstado({ estado, evento, reconciliacaoValidada = false, revisaoAutorizada = false } = {}) {
  if (!ESTADOS.includes(estado)) throw new TypeError('Estado da operação inválido.');
  if (typeof evento !== 'string' || !evento) throw new TypeError('Informe o evento da operação.');
  if (typeof reconciliacaoValidada !== 'boolean' || typeof revisaoAutorizada !== 'boolean') {
    throw new TypeError('As autorizações informadas devem ser booleanas.');
  }

  const transicoes = {
    aguardando_chamado: { chamado_confirmado: 'pendente', cancelar: 'cancelada' },
    pendente: { iniciar_envio: 'enviando', cancelar: 'cancelada' },
    enviando: { confirmado: 'confirmada', recusa_confirmada: 'falhou', resultado_desconhecido: 'indeterminada', interrupcao: 'indeterminada' },
    falhou: { tentar_novamente: 'pendente', cancelar: 'cancelada' },
    indeterminada: {},
    reconciliando: { inconclusiva: 'indeterminada' },
    confirmada: {},
    resolvida_manual: {},
    cancelada: {},
  };

  if (estado === 'indeterminada' && evento === 'iniciar_reconciliacao' && reconciliacaoValidada) return 'reconciliando';
  if (estado === 'reconciliando' && reconciliacaoValidada && evento === 'registro_confirmado') return 'confirmada';
  if (estado === 'reconciliando' && reconciliacaoValidada && evento === 'ausencia_confirmada') return 'pendente';
  if (estado === 'indeterminada' && revisaoAutorizada && evento === 'manual_confirmar_existente') return 'resolvida_manual';
  if (estado === 'indeterminada' && revisaoAutorizada && evento === 'manual_confirmar_ausente') return 'pendente';

  const proximo = Object.hasOwn(transicoes[estado], evento) && transicoes[estado][evento];
  if (!proximo) throw new Error('Transição não permitida para a operação.');
  return proximo;
}

module.exports = { ESTADOS, proximoEstado };
