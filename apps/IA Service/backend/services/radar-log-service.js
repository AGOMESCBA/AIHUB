'use strict';

const { createHash } = require('node:crypto');
const { ImapFlow } = require('imapflow');
const { decodificar, ehNomeLog } = require('./analise-log-service');
const { percorrer } = require('./analise-log-parser');
const { redigirTexto } = require('./redaction-service');
const repo = require('../repositories/radar-log-repository');
const { getDB } = require('../database');

const LIMITE = 5 * 1024 * 1024;
const hash = valor => createHash('sha256').update(valor).digest('hex');

function configuracao(empresaId, fonteId, env) {
  if (!env) {
    const email = require('./radar-email-service');
    const conta = email.ler(empresaId, fonteId);
    if (conta) return { empresaId, fonteId, pasta: conta.pasta, uidInicial: 0,
      caixa: hash(JSON.stringify([conta.imap.toLowerCase(), conta.email.toLowerCase(), conta.pasta])),
      opcoes: email.imap(conta) };
    env = process.env;
  }
  const host = env.SVC_LOG_IMAP_HOST?.trim().toLowerCase();
  const user = env.SVC_LOG_IMAP_USUARIO?.trim();
  const pass = env.SVC_LOG_IMAP_SENHA;
  const pasta = env.SVC_LOG_IMAP_PASTA?.trim() || 'INBOX';
  const port = Number(env.SVC_LOG_IMAP_PORTA || 993);
  const uidInicial = Number(env.SVC_LOG_IMAP_UID_INICIAL || 0);
  if (!host || !user || !pass || String(empresaId) !== env.SVC_LOG_IMAP_EMPRESA_ID ||
      String(fonteId) !== env.SVC_LOG_IMAP_FONTE_ID || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !Number.isSafeInteger(uidInicial) || uidInicial < 0) {
    throw new Error('Confira a configuração IMAP do Radar no servidor e o vínculo com a empresa e a fonte.');
  }
  return {
    empresaId, fonteId, pasta, uidInicial, caixa: hash(JSON.stringify([host, user.toLowerCase(), pasta])),
    opcoes: { host, port, secure: true, tls: { rejectUnauthorized: true }, auth: { user, pass },
      logger: false, disableAutoIdle: true, connectionTimeout: 6000, greetingTimeout: 5000, socketTimeout: 8000 }
  };
}

const CAMPOS = new Set(['build', 'appversion', 'dbthread', 'dbversion', 'dbapibuild', 'dbapiversion',
  'dbso', 'dbarch', 'platform', 'rpodb', 'localfiles', 'threadtype', 'totvs server version',
  'totvs server build', 'totvs framework version', 'totvs rpo release', 'environment', 'totvs environment']);

function extrair(buffer, nome) {
  const { texto } = decodificar(buffer, nome);
  const linhas = texto.split(/\r?\n/, 100001);
  if (linhas.length > 100000) throw new Error('Log fora dos limites da coleta.');
  const inicios = [];
  for (let i = 0; i < linhas.length; i++) {
    if (/^\s*THREAD ERROR\s*\(\[?\d+/i.test(linhas[i])) inicios.push(i);
    if (inicios.length > 200 || linhas[i].length > 16384) {
      throw new Error('Log fora dos limites da coleta.');
    }
  }
  return inicios.map((inicio, n) => {
    const bloco = linhas.slice(inicio, inicios[n + 1]);
    const data = bloco[0].match(/(\d\d)\/(\d\d)\/(\d{4})\s+(\d\d:\d\d:\d\d)/);
    const meta = {};
    for (const linha of bloco) {
      if (/^\s*(Variables in use|STACK |Publicas)/i.test(linha)) break;
      const m = linha.match(/^\s*\[([^:\]]+):\s*([^\]]*)\]/);
      const chave = m?.[1].trim().toLowerCase();
      if (CAMPOS.has(chave)) meta[chave] = redigirTexto(m[2].trim().slice(0, 256));
    }
    let item;
    for (const _ of percorrer(bloco, o => { if (o.inicio === 0) item = o; })) { /* consumir o gerador */ }
    if (!item) throw new Error('Cabeçalho não reconhecido.');
    return {
      linha: inicio + 1, data: data ? data[3] + '-' + data[2] + '-' + data[1] + ' ' + data[4] : null,
      ambiente: meta.environment || meta['totvs environment'] || null,
      thread: bloco[0].match(/\[?(\d+)/)[1], mensagem: redigirTexto(item.mensagem.slice(0, 2048)),
      assinatura: item.assinatura, pilha: item.pilha, meta
    };
  });
}

function partesLog(estrutura) {
  const partes = [], fila = [estrutura];
  while (fila.length) {
    const p = fila.pop();
    if (!p || p.type === 'message/rfc822') continue;
    if (p.childNodes?.length) {
      fila.push(...p.childNodes);
      continue;
    }
    const nome = p.dispositionParameters?.filename || p.parameters?.name;
    // ImapFlow pode transcodificar texto inline. Só arquivar partes que preservem os bytes.
    const inline = p.disposition !== 'attachment' && /^text\//i.test(p.type || '');
    if (typeof nome === 'string' && ehNomeLog(nome)) partes.push({
      nome: nome.split(/[\\/]/).pop().replace(/[\x00-\x1f]/g, '').slice(-255),
      parte: p.part || '1', tamanho: p.size, inline
    });
  }
  return partes;
}

async function lerEmail(client, msg) {
  const env = msg.envelope || {};
  const email = {
    remetente: env.from?.length === 1 ? env.from[0].address?.slice(0, 320) || null : null,
    messageId: env.messageId?.slice(0, 512) || null,
    recebido: msg.internalDate instanceof Date ? msg.internalDate.toISOString() : null, anexos: [], motivo: null
  };
  const partes = partesLog(msg.bodyStructure);
  if (!partes.length || partes.length > 5) {
    email.motivo = partes.length ? 'excesso_de_anexos' : 'sem_log';
    return email;
  }
  email.assunto = redigirTexto(String(env.subject || '').slice(0, 300));
  let restante = LIMITE;
  for (const { nome, parte, tamanho, inline } of partes) {
    if (inline) { email.motivo = 'texto_inline'; continue; }
    if (!restante || tamanho > 2 * LIMITE) { email.motivo = 'limite_de_bytes'; continue; }
    const { content } = await client.download(msg.uid, parte, { uid: true, maxBytes: restante + 1 });
    const blocos = [];
    for await (const bytes of content) blocos.push(bytes);
    if (!blocos.length && tamanho > 0) throw new Error('Download IMAP incompleto.');
    const buffer = Buffer.concat(blocos);
    if (buffer.length > restante) { email.motivo = 'limite_de_bytes'; break; }
    restante -= buffer.length;
    let ocorrencias;
    try { ocorrencias = extrair(buffer, nome); }
    catch { email.motivo = 'log_invalido_ou_excessivo'; continue; }
    if (!ocorrencias.length) { email.motivo = 'sem_thread_error'; continue; }
    email.anexos.push({ nome, parte, buffer, hash: hash(buffer), ocorrencias });
  }
  return email;
}

async function coletar(cfg, verificar, db = getDB(), client = new ImapFlow(cfg.opcoes)) {
  const resumo = { emails: 0, anexos: 0, ocorrencias: 0, rejeitados: 0 };
  let expirou = false;
  const timer = setTimeout(() => { expirou = true; client.close(); }, 20000);
  const conferir = () => {
    if (expirou) throw new Error('Tempo de coleta excedido.');
    verificar();
  };
  client.on('error', () => client.close());
  try {
    await client.connect();
    const pasta = await client.mailboxOpen(cfg.pasta, { readOnly: true });
    const validade = String(pasta.uidValidity);
    const proximo = pasta.uidNext;
    conferir();
    let anterior = repo.abrirCaixa(db, cfg, validade, proximo);
    const fim = Math.min(proximo - 1, anterior + 25);
    if (fim > anterior) {
      // Terminar o FETCH antes de solicitar downloads na mesma conexão.
      const mensagens = await client.fetchAll((anterior + 1) + ':' + fim,
        { uid: true, envelope: true, internalDate: true, bodyStructure: true }, { uid: true });
      for (const msg of mensagens.sort((a, b) => a.uid - b.uid)) {
        if (!Number.isSafeInteger(msg.uid) || msg.uid <= anterior || msg.uid > fim || !msg.bodyStructure) {
          throw new Error('Metadados IMAP incompletos.');
        }
        conferir();
        const email = await lerEmail(client, msg);
        conferir();
        // Em caixa compartilhada, mensagens alheias ao Radar não entram no banco.
        const ignorar = email.motivo === 'sem_log';
        const r = repo.gravar(db, cfg, validade, anterior, msg.uid, ignorar ? null : email);
        anterior = msg.uid;
        if (ignorar) continue;
        resumo.emails++;
        resumo.anexos += r.salvos;
        resumo.ocorrencias += r.ocorrencias;
        if (email.motivo) resumo.rejeitados++;
      }
      conferir();
      if (anterior < fim) repo.gravar(db, cfg, validade, anterior, fim, null);
    }
    resumo.pendente = fim < proximo - 1;
    return resumo;
  } finally {
    clearTimeout(timer);
    client.close();
  }
}

module.exports = { configuracao, coletar, extrair };
