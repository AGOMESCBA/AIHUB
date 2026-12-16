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

const CAMPOS = new Set(['server ip','serverip','server name','service name','servicename','server port','appserver ip','appserver name',
  'totvs server ip','totvs server name','totvs server port','totvs service name','rpo','rpo version','memory','peak memory',
  'build', 'appversion', 'dbthread', 'dbversion', 'dbapibuild', 'dbapiversion',
  'dbso', 'dbarch', 'platform', 'rpodb', 'localfiles', 'threadtype', 'totvs server version',
  'totvs server build', 'totvs framework version', 'totvs rpo release', 'environment', 'totvs environment']);

function trecho(buffer, nome, linha) {
  const { texto } = decodificar(buffer, nome, { omitirVariaveis: true });
  const linhas = texto.split('\n');
  const inicio = linha - 1;
  const cabecalho = /^\s*THREAD ERROR\s*\(\[?\d+/i;
  if (!cabecalho.test(linhas[inicio] || '')) throw Object.assign(new Error('Trecho indisponível.'), { radar:true });
  const parte = [];
  let tamanho = 0;
  for (let i = inicio; i < linhas.length; i++) {
    if (i !== inicio && cabecalho.test(linhas[i])) break;
    if (parte.length >= 250 || (tamanho += linhas[i].length) > 65536) {
      if (linhas[i].trim()) parte.push('… Consulte o arquivo original para continuar.');
      break;
    }
    parte.push(linhas[i]);
  }
  return redigirTexto(parte.join('\n').trimEnd());
}

const VARIAVEIS = new Set(['CUSERNAME','__CUSERID','CMODULO','CEMPANT','CFILANT','CRELEASERPO',
  'CSERVERIP','CSERVICENAME','CSERVERNAME','NSERVERPORT','CFUNNAME']);

function extrair(buffer, nome) {
  const variaveis = new Map();
  function aoLerVariavel(inicio, linha) {
    const m = linha.match(/^\s*(?:Public|Private|Local|Static)\s+\d+:\s*(\w+)\([CN]\)\s*:\s*(.{1,100})$/i);
    if (!m) return;
    const chave = m[1].toUpperCase(), valor = m[2].trim();
    if (!VARIAVEIS.has(chave) || !valor || /[\x00-\x1f]/.test(valor)) return;
    if (chave === 'CSERVERIP' && !require('node:net').isIP(valor)) return;
    if (!variaveis.has(inicio)) variaveis.set(inicio, {});
    const dados = variaveis.get(inicio);
    if (dados[chave] === undefined) dados[chave] = redigirTexto(valor);
    else if (dados[chave] !== valor) dados[chave] = null;
  }
  const { texto } = decodificar(buffer, nome, { omitirVariaveis: true, aoLerVariavel });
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
    const meta = { ...variaveis.get(inicio) };
    const cab = bloco[0].match(/\(\[?\d+\]?,\s*([^,]+),\s*([^)]+)\)/);
    if (cab) {
      meta.usuarioThread = redigirTexto(cab[1].trim().slice(0,100));
      meta.estacaoThread = redigirTexto(cab[2].trim().slice(0,100));
    }
    for (const linha of bloco) {
      if (/^\s*(Variables in use|STACK |Publicas)/i.test(linha)) break;
      const git = linha.match(/^\s*\*?\s*GIT Revision:\s*([a-f\d]{6,64})\b/i);
      if (git) meta.revisao = git[1];
      const m = linha.match(/^\s*\[([^:\]]+):\s*([^\]]*)\]/);
      const chave = m?.[1].trim().toLowerCase();
      if (CAMPOS.has(chave)) meta[chave] = redigirTexto(m[2].trim().slice(0, 256));
    }
    let item;
    for (const _ of percorrer(bloco, o => { if (o.inicio === 0) item = o; })) { /* consumir o gerador */ }
    if (!item) throw new Error('Cabeçalho não reconhecido.');
    for (const p of item.pilha) {
      const dataFonte = bloco[p.linhaLog - 1]?.match(/\)\s+(\d\d\/\d\d\/\d{4}\s+\d\d:\d\d:\d\d)/);
      if (dataFonte) p.dataFonte = dataFonte[1];
    }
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

async function reprocessar(cfg, id, db = getDB(), client = new ImapFlow(cfg.opcoes)) {
  const falha = mensagem => { throw Object.assign(new Error(mensagem), { radar: true }); };
  const registro = repo.ignorado(db, cfg, id);
  if (!registro) falha('Confira a conta selecionada e se a mensagem ainda está ignorada.');
  const timer = setTimeout(() => client.close(), 20000);
  client.on('error', () => client.close());
  try {
    await client.connect();
    const pasta = await client.mailboxOpen(cfg.pasta, { readOnly: true });
    if (String(pasta.uidValidity) !== registro.validade) falha('A identificação da pasta mudou. Reenvie o e-mail com o log.');
    const uid = registro.uid;
    const [msg] = await client.fetchAll(uid + ':' + uid,
      { uid: true, envelope: true, internalDate: true, bodyStructure: true }, { uid: true });
    if (msg?.uid !== uid || !msg.bodyStructure) falha('Mensagem não encontrada na pasta original. Reenvie o e-mail com o log.');
    const email = await lerEmail(client, msg);
    if (!email.anexos.length) falha('Nenhum log válido encontrado. Confira o anexo .log ou .log.txt e o limite de 5 MB.');
    return repo.recuperar(db, cfg, registro, email);
  } finally {
    clearTimeout(timer);
    client.close();
  }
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

module.exports = { configuracao, coletar, extrair, reprocessar, trecho };
