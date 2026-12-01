'use strict';

// Triagem pura de eventos recuperados de um grupo em uma sessão.
// Não lê o histórico, armazena dados, aplica permissões nem garante completude.

/**
 * Indica quais posições do lote precisam de processamento. A lista de IDs já
 * persistidos deve vir do MESMO canal, empresa e grupo, consultada pelo chamador.
 * Somente eventos do tipo mensagem com ID integral idêntico são descartados;
 * eventos inválidos, sem ID válido e outros tipos seguem para validação pelo chamador. Não deduplica entre
 * sessões nem compara texto ou horários. Na dúvida, não descarta.
 *
 * @param {{autorizado:boolean, eventos:Array, idsPersistidos:string[]}} entrada
 * @returns {{processar:number[], jaRegistrados:number[]}}
 * @throws {TypeError} Dados inválidos.
 */
function selecionar({ autorizado, eventos, idsPersistidos } = {}) {
  if (typeof autorizado !== 'boolean') throw new TypeError('Informe se o grupo está autorizado.');
  if (!autorizado) return { processar: [], jaRegistrados: [] };
  if (!Array.isArray(eventos) || !Array.isArray(idsPersistidos)) throw new TypeError('Informe eventos e IDs persistidos.');
  if (idsPersistidos.some(id => typeof id !== 'string' || !id.trim() || id !== id.trim())) {
    throw new TypeError('IDs persistidos devem ser textos não vazios.');
  }
  const conhecidos = new Set(idsPersistidos);
  const processar = [];
  const jaRegistrados = [];
  eventos.forEach((evento, indice) => {
    if (!evento || typeof evento !== 'object' || Array.isArray(evento)) {
      processar.push(indice);
      return;
    }
    const id = evento.idProvedor;
    const idValido = typeof id === 'string' && !!id.trim() && id === id.trim();
    if (evento.tipoEvento === 'mensagem' && idValido && conhecidos.has(id)) jaRegistrados.push(indice);
    else processar.push(indice);
  });
  return { processar, jaRegistrados };
}

/**
 * Identifica repetições no lote de uma única empresa, grupo e sessão, sem descartar eventos.
 * Apenas IDs integrais idênticos de mensagens são agrupados. A primeira observação não é
 * considerada persistida: se houver falha de gravação, o chamador deve tentar outra posição.
 * A consulta de IDs persistidos e o isolamento do lote são responsabilidades do chamador.
 * @param {{autorizado:boolean, eventos:Array, idsPersistidos:string[]}} entrada
 * @returns {{processar:number[], jaRegistrados:number[], repeticoes:number[][]}}
 */
function planejarLote(entrada) {
  const resultado = selecionar(entrada);
  const grupos = new Map();
  for (const indice of resultado.processar) {
    const evento = entrada.eventos[indice];
    if (!evento || typeof evento !== 'object' || Array.isArray(evento)) continue;
    if (evento.tipoEvento !== 'mensagem' || typeof evento.idProvedor !== 'string'
      || !evento.idProvedor.trim() || evento.idProvedor !== evento.idProvedor.trim()) continue;
    if (!grupos.has(evento.idProvedor)) grupos.set(evento.idProvedor, []);
    grupos.get(evento.idProvedor).push(indice);
  }
  return { ...resultado, repeticoes: [...grupos.values()].filter(grupo => grupo.length > 1) };
}

module.exports = { selecionar, planejarLote };
