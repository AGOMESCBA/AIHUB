'use strict';

const { createHash } = require('node:crypto');
const { isUtf8 } = require('node:buffer');
const { ImapFlow } = require('imapflow');
const { decodificar, ehNomeLog } = require('./analise-log-service');
const { percorrer } = require('./analise-log-parser');
const { redigirTexto } = require('./redaction-service');
const repo = require('../repositories/radar-log-repository');
const { getDB } = require('../database');

const LIMITE = 5 * 1024 * 1024;
const POR_LEITURA = 25;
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
  'totvs server build', 'totvs framework version', 'totvs rpo release', 'environment', 'totvs environment',
  'totvs environment general consolefile', 'totvs server type', 'totvs license server version']);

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
  'CSERVERIP','CSERVICENAME','CSERVERNAME','NSERVERPORT','NPORT','CFUNNAME','CCOMPUTERNAME','CMACHINE']);

function extrair(buffer, nome) {
  const variaveis = new Map();
  function aoLerVariavel(inicio, linha) {
    const m = linha.match(/^\s*(?:Public|Private|Local|Static|Param)\s+\d+:\s*(\w+)\([CN]\)\s*:\s*(.{1,100})$/i);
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
      if (chave === 'totvs build') meta.build = redigirTexto(m[2].trim().slice(0, 256));
      if (chave === 'totvs environment rpodb') meta.rpodb = redigirTexto(m[2].trim().slice(0, 256));
      if (chave === 'totvs environment localfiles') meta.localfiles = redigirTexto(m[2].trim().slice(0, 256));
      if (chave === 'totvs dbaccess api build') meta.dbapibuild = redigirTexto(m[2].trim().slice(0, 256));
      if (CAMPOS.has(chave)) meta[chave] = redigirTexto(m[2].trim().slice(0, 256));
    }
    let item;
    for (const _ of percorrer(bloco, o => { if (o.inicio === 0) item = o; })) { /* consumir o gerador */ }
    if (!item) throw new Error('Cabeçalho não reconhecido.');
    for (const p of item.pilha) {
      if (item.pilha.some(outro => outro.customizadaProvavel && outro.fonte.toUpperCase() === p.fonte.toUpperCase())) p.customizadaProvavel = true;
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
  const partes = [], corpos = [], fila = [estrutura];
  while (fila.length) {
    const p = fila.pop();
    if (!p || p.type === 'message/rfc822') continue;
    if (p.childNodes?.length) {
      fila.push(...p.childNodes);
      continue;
    }
    const nome = p.dispositionParameters?.filename || p.parameters?.name;
    const inline = p.disposition !== 'attachment' && /^text\//i.test(p.type || '');
    if (inline && /^text\/(plain|html)$/i.test(p.type) && (!nome || ehNomeLog(nome))) {
      corpos.push({ parte:p.part || '1', tamanho:p.size, html:/html$/i.test(p.type) });
    } else if (typeof nome === 'string' && ehNomeLog(nome)) partes.push({
      nome: nome.split(/[\\/]/).pop().replace(/[\x00-\x1f]/g, '').slice(-255),
      parte: p.part || '1', tamanho: p.size, inline
    });
  }
  return { partes, corpos:corpos.reverse().sort((a,b)=>Number(a.html)-Number(b.html)).slice(0,5) };
}

// Apenas texto, sem executar HTML ou buscar recursos externos.
function textoCorpo(buffer, html) {
  // Mensagens antigas do Protheus podem vir sem charset no MIME.
  let texto = isUtf8(buffer) ? buffer.toString('utf8') : new TextDecoder('windows-1252').decode(buffer);
  if (html) {
    const entidades = { amp:'&', lt:'<', gt:'>', quot:'"', apos:"'", nbsp:' ', ndash:'–', mdash:'—' };
    texto = texto.replace(/<(script|style|head|blockquote)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'')
      .replace(/<\/?(?:br|p|div|tr|pre|li|hr)\b[^<>]*>/gi,'\n').replace(/<[^<>]{1,4096}>/g,'')
      .replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi,(s,k)=>{
        if (!k.startsWith('#')) return Object.hasOwn(entidades,k) ? entidades[k] : s;
        const n = k[1].toLowerCase()==='x' ? parseInt(k.slice(2),16) : Number(k.slice(1));
        return n <= 0x10ffff ? String.fromCodePoint(n) : s;
      });
  }
  texto = texto.replace(/\r\n?/g,'\n').replace(/\u00a0/g,' ');
  const inicio = texto.search(/^[ \t]*THREAD ERROR\s*\(\[?\d+/im);
  if (inicio < 0) return null;
  return Buffer.from(texto.slice(inicio).split(/^(?:-- |-{2,}\s*(?:Original Message|Mensagem original)|On .{1,300} wrote:|Em .{1,300} escreveu:)/im,1)[0].trim());
}

async function lerEmail(client, msg) {
  const env = msg.envelope || {};
  const email = {
    remetente: env.from?.length === 1 ? env.from[0].address?.slice(0, 320) || null : null,
    messageId: env.messageId?.slice(0, 512) || null,
    recebido: msg.internalDate instanceof Date ? msg.internalDate.toISOString() : null, anexos: [], motivo: null
  };
  const assunto = redigirTexto(String(env.subject || '').slice(0, 300)).trim();
  if (!assunto) {
    email.motivo = 'sem_log';
    return email;
  }
  email.assunto = assunto;
  const { partes, corpos } = partesLog(msg.bodyStructure);
  if ((!partes.length && !corpos.length) || partes.length > 5) {
    email.motivo = partes.length ? 'excesso_de_anexos' : 'sem_log';
    return email;
  }
  let restante = LIMITE;
  const vistos = new Map();
  const chave = o => JSON.stringify([o.thread,o.data,o.mensagem.replace(/\s+/g,' ').trim(),o.assinatura,
    o.pilha[0]?.fonte,o.pilha[0]?.linha,o.ambiente?.toLowerCase(),o.meta.build,o.meta['totvs server build'],
    o.meta['server name'],o.meta['totvs server name'],o.meta.CSERVERNAME,o.meta.CEMPANT,o.meta.CFILANT]);
  for (const { nome, parte, tamanho, html } of [...partes,...corpos]) {
    const corpo = !nome;
    if (!restante || tamanho > 2 * LIMITE) {
      if (corpo) email.corpoExcedido = true;
      else email.motivo = 'limite_de_bytes';
      continue;
    }
    const { content } = await client.download(msg.uid, parte, { uid: true, maxBytes: restante + 1 });
    const blocos = [];
    for await (const bytes of content) blocos.push(bytes);
    if (!blocos.length && tamanho > 0) throw new Error('Download IMAP incompleto.');
    let buffer = Buffer.concat(blocos);
    if (buffer.length > restante) {
      if (corpo || corpos.length) email.corpoExcedido = true;
      if (!corpo) email.motivo = 'limite_de_bytes';
      break;
    }
    restante -= buffer.length;
    if (corpo) {
      buffer = textoCorpo(buffer,html);
      if (!buffer) continue;
    }
    const arquivo = nome || 'corpo-email.log.txt';
    let ocorrencias;
    try { ocorrencias = extrair(buffer, arquivo); }
    catch { email.motivo = 'log_invalido_ou_excessivo'; continue; }
    if (!ocorrencias.length) { email.motivo = 'sem_thread_error'; continue; }
    // Descontar uma cópia por ocorrência já importada. Duas falhas iguais
    // na mesma parte continuam sendo dois eventos, mesmo no mesmo segundo.
    const copias = corpo ? new Map(vistos) : null;
    ocorrencias = ocorrencias.filter(o=>{
      const k = chave(o);
      if (copias?.get(k)) {
        copias.set(k,copias.get(k)-1);
        return false;
      }
      vistos.set(k,(vistos.get(k) || 0)+1);
      return true;
    });
    if (!ocorrencias.length) continue;
    email.anexos.push({ nome:arquivo, parte:corpo ? 'corpo:'+parte : parte, buffer, hash: hash(buffer), ocorrencias });
  }
  if (email.corpoExcedido && email.anexos.length) email.motivo ||= 'limite_de_bytes';
  if (!email.anexos.length && !email.motivo) email.motivo = 'sem_log';
  return email;
}

// O UID já foi confirmado no banco. Uma falha de STORE nunca refaz a importação.
async function marcarLida(client, uid, email, resultado, resumo) {
  const descartado = email.motivo === 'sem_log' && !email.corpoExcedido;
  if (!descartado && (!resultado?.ocorrencias || email.motivo)) return;
  try {
    const ok = await client.messageFlagsAdd(uid, ['\\Seen'], { uid:true });
    if (!ok) throw new Error('STORE sem confirmação');
  } catch {
    resumo.falhasMarcacao = (resumo.falhasMarcacao || 0) + 1;
  }
}

async function reprocessar(cfg, id, db = getDB(), client = new ImapFlow(cfg.opcoes)) {
  const falha = mensagem => { throw Object.assign(new Error(mensagem), { radar: true }); };
  const registro = repo.ignorado(db, cfg, id);
  if (!registro) falha('Confira a conta selecionada e se a mensagem ainda está ignorada.');
  const timer = setTimeout(() => client.close(), 20000);
  client.on('error', () => client.close());
  try {
    await client.connect();
    const pasta = await client.mailboxOpen(cfg.pasta, { readOnly: false });
    if (String(pasta.uidValidity) !== registro.validade) falha('A identificação da pasta mudou. Reenvie o e-mail com o log.');
    const uid = registro.uid;
    const [msg] = await client.fetchAll(uid + ':' + uid,
      { uid: true, envelope: true, internalDate: true, bodyStructure: true }, { uid: true });
    if (msg?.uid !== uid || !msg.bodyStructure) falha('Mensagem não encontrada na pasta original. Reenvie o e-mail com o log.');
    const email = await lerEmail(client, msg);
    if (!email.anexos.length) falha('Nenhum log válido encontrado. Confira o anexo .log ou .log.txt e o limite de 5 MB.');
    const resultado = repo.recuperar(db, cfg, registro, email);
    if (resultado.ocorrencias) require('./jaade-abertura-imediata').solicitar(cfg.empresaId, cfg.fonteId, 'IA-EMAIL');
    await marcarLida(client, uid, email, resultado, resultado);
    return resultado;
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
    const pasta = await client.mailboxOpen(cfg.pasta, { readOnly: false });
    const validade = String(pasta.uidValidity);
    const proximo = pasta.uidNext;
    conferir();
    repo.abrirCaixa(db, cfg, validade, proximo);
    // Só os NÃO LIDOS (decisão do usuário, 19/12/2026): e-mail já lido nunca é buscado.
    // O que gera ocorrência é marcado como lido; o resto fica registrado para não reler.
    // imapflow devolve false quando a busca falha: nunca tratar como "nada a ler".
    const naoLidas = await client.search({ seen: false }, { uid: true });
    if (!Array.isArray(naoLidas)) throw new Error('Busca de e-mails não lidos sem resposta do servidor.');
    conferir();
    const { uids, restantes } = repo.naoRegistrados(db, cfg, validade, naoLidas, POR_LEITURA);
    if (uids.length) {
      const pedidos = new Set(uids);
      // Terminar o FETCH antes de solicitar downloads na mesma conexão.
      const mensagens = await client.fetchAll(uids.join(','),
        { uid: true, envelope: true, internalDate: true, bodyStructure: true }, { uid: true });
      let ultimaFalha;
      // Do mais novo para o mais antigo: o erro recente não espera o acervo antigo.
      for (const msg of mensagens.sort((a, b) => b.uid - a.uid)) {
        if (!Number.isSafeInteger(msg.uid) || !pedidos.has(msg.uid)) throw new Error('Metadados IMAP incompletos.');
        conferir();
        let email;
        try {
          if (!msg.bodyStructure) throw new Error('Metadados IMAP incompletos.');
          email = await lerEmail(client, msg);
        } catch (e) {
          // Um e-mail com defeito não trava os demais: fica sem registro e volta no
          // próximo ciclo. Tempo esgotado ou conexão perdida interrompem a leitura.
          if (expirou || !client.usable) throw e;
          ultimaFalha = e;
          resumo.falhasLeitura = (resumo.falhasLeitura || 0) + 1;
          continue;
        }
        conferir();
        // Sem log de erro do Protheus (corpo ou anexo): não é do Radar. Fica só a marca
        // de conferido, sem conteúdo, e o e-mail continua não lido para quem usa a caixa.
        if (email.motivo === 'sem_log') email.foraDoRadar = true;
        const r = repo.gravar(db, cfg, validade, msg.uid, email);
        if (!r) continue; // outro leitor (site ou serviço de jobs) registrou primeiro
        if (email.corpoExcedido) resumo.corposExcedidos = (resumo.corposExcedidos || 0) + 1;
        if (email.foraDoRadar) { resumo.foraDoRadar = (resumo.foraDoRadar || 0) + 1; continue; }
        if (r.ocorrencias) require('./jaade-abertura-imediata').solicitar(cfg.empresaId, cfg.fonteId, 'IA-EMAIL');
        await marcarLida(client, msg.uid, email, r, resumo);
        resumo.emails++;
        resumo.anexos += r.salvos - r.corpos;
        if (r.corpos) resumo.corpos = (resumo.corpos || 0) + r.corpos;
        resumo.ocorrencias += r.ocorrencias;
        if (email.motivo) resumo.rejeitados++;
      }
      conferir();
      // Nada lido e só falhas: o ciclo aparece como erro, não como "sem novidade".
      if (ultimaFalha && resumo.falhasLeitura === mensagens.length) throw ultimaFalha;
    }
    resumo.pendente = restantes > 0 || !!resumo.falhasLeitura;
    return resumo;
  } finally {
    clearTimeout(timer);
    client.close();
  }
}

module.exports = { configuracao, coletar, extrair, reprocessar, trecho };
