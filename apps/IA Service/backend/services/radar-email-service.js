'use strict';

const { getDB } = require('../database');
const { encryptSecret, decryptSecret } = require('./crypto-envelope');
const { ImapFlow } = require('imapflow');
const nodemailer = require('nodemailer');
const dns = require('node:dns').promises;
const { autoridadesConfiaveis } = require('./softexpert-soap-client');

function erro(mensagem) {
  throw Object.assign(new Error(mensagem), { radar: true });
}

function recruit(empresaId) {
  // Leitura por empresa, sem iniciar o serviço de currículos nem modificar a conta.
  const c = require('../../../IA Recruit/backend/processo-seletivo/database').getEmailConfig(empresaId);
  if (!c.email || !c.senha || !c.imap_secure) return null;
  return { email: c.email, senha: c.senha, imap: c.imap_host, portaImap: Number(c.imap_port),
    smtp: c.smtp_host, portaSmtp: Number(c.smtp_port), tls: !!c.smtp_secure, pasta: 'INBOX' };
}

function ler(empresa, fonte) {
  const row = getDB().prepare('SELECT * FROM radar_email_config WHERE empresa_id=? AND fonte_id=?').get(empresa, fonte);
  return row && { ...JSON.parse(row.dados), senha: decryptSecret(row.segredo), versao: row.versao };
}

function publica(c, origem) {
  const { senha, ...campos } = c || {};
  return { ...campos, temSenha: !!senha, origem };
}

function obter(empresa, fonte, importar = false) {
  const atual = ler(empresa, fonte);
  if (atual && !importar) return publica(atual, 'salva');
  const modelo = recruit(empresa);
  if (importar && !modelo) erro('Não há conta IMAP compatível no Processo Seletivo desta empresa.');
  return { ...publica(modelo, modelo ? 'recruit' : 'nova'), versao: atual?.versao || 0 };
}

function validar(d, anterior) {
  const c = {};
  for (const k of ['email','imap','smtp','pasta']) {
    c[k] = typeof d[k] === 'string' ? d[k].trim() : '';
    if (!c[k] || c[k].length > 254 || /[\x00-\x1f]/.test(c[k])) erro('Preencha o endereço, os servidores e a pasta.');
  }
  if (!/^[\w.+%-]+@[\w.-]+\.[a-z]{2,}$/i.test(c.email)) erro('Endereço de e-mail inválido.');
  for (const k of ['imap','smtp']) {
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(c[k])) erro('Informe o nome completo do servidor.');
  }
  c.portaImap = Number(d.portaImap);
  c.portaSmtp = Number(d.portaSmtp);
  c.tls = d.tls === true;
  if (![993,143].includes(c.portaImap) || c.portaSmtp !== (c.tls ? 465 : 587)) erro('Use IMAP 993 ou 143 e SMTP 465 com TLS ou 587 com STARTTLS.');
  const mesmaConta = anterior && ['email','imap','smtp'].every(k => c[k] === anterior[k]);
  c.senha = typeof d.senha === 'string' && d.senha ? d.senha : mesmaConta && anterior.senha;
  if (!c.senha) erro('Informe a senha para a nova conta ou servidor.');
  return c;
}

function preparar(empresa, fonte, d) {
  const atual = ler(empresa, fonte);
  if ((atual?.versao || 0) !== d.versao) erro('A configuração mudou. Atualize a tela antes de continuar.');
  return validar(d, d.origem === 'recruit' ? recruit(empresa) : atual);
}

function alterar(empresa, fonte, d, excluir = false) {
  const db = getDB();
  return db.transaction(() => {
    const job = db.prepare('SELECT coletar_logs FROM jade_pa_config WHERE empresa_id=? AND fonte_id=?').get(empresa, fonte);
    if (job?.coletar_logs) erro('Desligue a coleta na Jaade antes de alterar a conta.');
    if (excluir) {
      const r = db.prepare('DELETE FROM radar_email_config WHERE empresa_id=? AND fonte_id=? AND versao=?')
        .run(empresa, fonte, d.versao);
      if (!r.changes) erro('Configuração não encontrada ou alterada. Atualize a tela.');
      return { ok: true };
    }
    const { senha, ...dados } = preparar(empresa, fonte, d);
    db.prepare('INSERT INTO radar_email_config (empresa_id,fonte_id,dados,segredo,versao) VALUES (?,?,?,?,?) ' +
      'ON CONFLICT(empresa_id,fonte_id) DO UPDATE SET dados=excluded.dados,segredo=excluded.segredo,versao=excluded.versao')
      .run(empresa, fonte, JSON.stringify(dados), encryptSecret(senha), Date.now());
    return obter(empresa, fonte);
  }).immediate();
}

function imap(c) {
  return { host: c.imap, port: c.portaImap, secure: c.portaImap === 993, doSTARTTLS: c.portaImap === 143,
    tls: { rejectUnauthorized: true, ca: autoridadesConfiaveis() },
    auth: { user: c.email, pass: c.senha }, logger: false, disableAutoIdle: true,
    connectionTimeout: 6000, greetingTimeout: 5000, socketTimeout: 8000 };
}

async function resolverSmtp(host) {
  // Usa o resolvedor do sistema, inclusive no Windows. Nenhum envio começa se o DNS expirar.
  let prazo;
  try {
    const destino = await Promise.race([
      dns.lookup(host, { family: 4 }),
      new Promise((_, reject) => {
        prazo = setTimeout(() => reject(new Error('DNS')), 4000);
      })
    ]);
    return destino.address;
  } catch {
    erro('Falha de DNS no servidor da Jaade. Confira se ele resolve ' + host + ' em IPv4. Nenhum e-mail foi enviado.');
  } finally { clearTimeout(prazo); }
}

async function testar(c, enviar) {
  if (!enviar) {
    const cliente = new ImapFlow(imap(c));
    cliente.on('error', () => cliente.close());
    try {
      await cliente.connect();
      await cliente.mailboxOpen(c.pasta, { readOnly: true });
      return { mensagem: 'Conexão IMAP e acesso à pasta confirmados.' };
    } finally { cliente.close(); }
  }
  const ip = await resolverSmtp(c.smtp);
  const smtp = nodemailer.createTransport({ host: ip, port: c.portaSmtp, secure: c.tls,
    requireTLS: true, servername: c.smtp, tls: { servername: c.smtp, rejectUnauthorized: true, ca: autoridadesConfiaveis() },
    auth: { user: c.email, pass: c.senha }, connectionTimeout: 6000, greetingTimeout: 5000, socketTimeout: 10000 });
  try {
    const r = await smtp.sendMail({ from: c.email, to: c.email, subject: 'IA Service | Teste do Radar de Erros',
      text: 'Teste de envio da Jaade. Esta mensagem não requer resposta e não gera chamado.' });
    if (!r.accepted?.length) erro('O servidor não aceitou o destinatário.');
    return { mensagem: 'Envio aceito pelo servidor para ' + c.email + '.', id: r.messageId };
  } catch (e) {
    if (e.radar) throw e;
    if (/CERT|TLS|SELF_SIGNED|UNABLE_TO_VERIFY|certificate/i.test(e.code + ' ' + e.message))
      erro('Falha na conexão segura com o SMTP. Confira o certificado, a porta e o modo TLS.');
    if (e.code === 'EAUTH' || e.responseCode === 535)
      erro('O SMTP recusou a autenticação. Confira a conta e a senha de aplicativo.');
    if (e.command === 'CONN' || ['ECONNREFUSED','ENETUNREACH','EHOSTUNREACH'].includes(e.code))
      erro('Sem conexão SMTP com ' + c.smtp + ':' + c.portaSmtp + '. Verifique a saída nessa porta no servidor da Jaade.');
    if (e.code === 'ETIMEOUT' || e.code === 'ETIMEDOUT' || e.code === 'ECONNRESET')
      erro('O SMTP não confirmou o envio. Confira a caixa de entrada antes de repetir o teste.');
    if (Number.isInteger(e.responseCode))
      erro('O servidor SMTP recusou o teste (código ' + e.responseCode + ').');
    throw e;
  } finally { smtp.close(); }
}

module.exports = { obter, ler, alterar, preparar, validar, testar, imap, recruit };
