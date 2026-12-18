'use strict';

// Credenciais digitadas pelo cliente na conversa da automação (Jaade, piloto 1.0, RC2) — J2A Consultoria.
//
// Fonte única da regra: o protetor do IA Service (jaade-protecao.js), o mesmo aplicado no relato, no
// histórico e na resposta da Jaade e validado pelos exemplos compartilhados
// (apps/IA Service/tests/fixtures/jaade-credenciais-exemplos.json). Função pura e idempotente.
// No IA Talk, só com a conversa na automação (mesmo alcance do código de verificação):
//   - o histórico (Central, API de leitura, encaminhamento F07, Terminal) guarda o texto protegido, e
//     continua protegido quando a conversa passa para uma pessoa;
//   - a automação recebe o texto original no webhook (o IA Service protege antes de gravar);
//   - o corpo guardado do webhook, depois da entrega, sai protegido.
// Conversas sem automação (atendimento comum) e o IA Command não passam por aqui.

const { protegerTexto } = require('../../../IA Service/backend/services/jaade-protecao');

/** @param {unknown} texto @returns {unknown} o texto protegido (ou o valor original se não for texto) */
const protegerCredenciais = (texto) => (typeof texto === 'string' && texto ? protegerTexto(texto) : texto);

module.exports = { protegerCredenciais };
