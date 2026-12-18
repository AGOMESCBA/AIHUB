'use strict';

// Código de verificação da Jaade (F02, IA Service) — J2A Consultoria.
//
// O cliente recebe o código por e-mail e o digita no WhatsApp. O consumidor do IA Service trata como
// código a mensagem que é só "6 dígitos" (jaade-talk-consumidor.js: /^\s*\d{6}\s*$/). No IA Talk, com
// a conversa na automação, essa mensagem:
//   - vai à automação no webhook mensagem.recebida (ela precisa conferir o código);
//   - fica no histórico só como aviso (Central, API de leitura, encaminhamento F07 e Terminal não veem);
//   - sai mascarada do corpo guardado do webhook depois da entrega (como o telefone).
// Se o formato do código mudar no IA Service, mudar aqui junto (contrato v1.1, item 4).

const CODIGO = /^\s*\d{6}\s*$/;
const TEXTO_CODIGO_OCULTO = 'Código de verificação informado (oculto pelo IA Talk).';

/** @param {unknown} texto @returns {boolean} */
const ehCodigoVerificacao = (texto) => typeof texto === 'string' && CODIGO.test(texto);

module.exports = { ehCodigoVerificacao, TEXTO_CODIGO_OCULTO };
