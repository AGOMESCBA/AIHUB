'use strict';

// Envio de e-mail comum aos sistemas (Central de APIs, caminho novo). Só envia: conta, senha, texto e
// regras são de quem chama. Nunca repete.
const nodemailer = require('nodemailer');

/**
 * conta: { gmail, servidor, porta, ssl, usuario, senha, familia, nomeTls, aceitarCertificadoProprio, tempos }
 * mensagem: a do nodemailer ({ from, to, subject, text, html, attachments }).
 */
function opcoes(c) {
  const comum = {
    auth: { user: c.usuario, pass: c.senha },
    ...(c.familia ? { family: c.familia } : {}),
    ...(c.aceitarCertificadoProprio || c.nomeTls ? { tls: { ...(c.aceitarCertificadoProprio ? { rejectUnauthorized: false } : {}), ...(c.nomeTls ? { servername: c.nomeTls } : {}) } } : {}),
  };
  if (c.gmail) return { service: 'gmail', ...comum };
  return { host: c.servidor, port: c.porta, secure: !!c.ssl, ...comum,
    ...(c.tempos ? { connectionTimeout: c.tempos.conexao, greetingTimeout: c.tempos.conexao, socketTimeout: c.tempos.resposta } : {}) };
}

async function enviar(conta, mensagem, { criar = nodemailer.createTransport.bind(nodemailer) } = {}) {
  const t = criar(opcoes(conta));
  try { return await t.sendMail(mensagem); } finally { t.close?.(); }
}

module.exports = { enviar, opcoes };
