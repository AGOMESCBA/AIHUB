'use strict';

// Envio de e-mail comum aos sistemas (Central de APIs, caminho novo). Só envia: conta, senha, texto e
// regras são de quem chama. Nunca repete.
const dns = require('dns').promises;
const net = require('net');
const nodemailer = require('nodemailer');

/**
 * Endereço do servidor pelo DNS do sistema operacional. O nodemailer consulta o servidor de DNS direto e, em
 * rede que bloqueia isso, falha com "queryA ETIMEOUT" mesmo com a internet funcionando.
 * Se o sistema também não resolver, devolve o próprio nome e o erro aparece no envio.
 */
async function resolver(servidor, familia = 4, { buscar = dns.lookup } = {}) {
  if (!servidor || net.isIP(servidor)) return servidor;
  try { return (await buscar(servidor, { family: Number(familia) || 4 })).address; } catch (_) { return servidor; }
}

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

async function enviar(conta, mensagem, { criar = nodemailer.createTransport.bind(nodemailer), buscar } = {}) {
  const servidor = conta.gmail ? null : await resolver(conta.servidor, conta.familia, { buscar });
  const t = criar(opcoes(servidor && servidor !== conta.servidor ? { ...conta, servidor, nomeTls: conta.nomeTls || conta.servidor } : conta));
  try { return await t.sendMail(mensagem); } finally { t.close?.(); }
}

module.exports = { enviar, opcoes, resolver };
