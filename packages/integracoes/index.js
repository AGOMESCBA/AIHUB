'use strict';

// Biblioteca comum de integrações do IAHub (Central de APIs) — J2A Consultoria.
//
// Monta e envia uma chamada REST ou SOAP a partir de uma definição (endereço, cabeçalhos, corpo com
// {{variaveis}}). NÃO lê banco nem .env: quem chama passa a definição, os dados e os segredos.
//
// Regras que valem para todos os sistemas:
//   - valor sempre escapado conforme o formato (JSON, XML ou endereço);
//   - segredo só em cabeçalho ou corpo, nunca no endereço (o endereço vai para registro);
//   - certificado sempre conferido, sem seguir redirecionamento, com limite de tempo e tamanho;
//   - endereço interno recusado, conferido no IP realmente usado na conexão;
//   - nunca repete sozinha. Gravação sem confirmação volta como `indeterminado`.

const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const dns = require('node:dns');
const tls = require('node:tls');

const METODOS = Object.freeze(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const FORMATOS = Object.freeze(['nenhum', 'json', 'xml']);
const TIMEOUT_MS = 30000;
const MAX_RESPOSTA = 1024 * 1024;
const MAX_CORPO = 10 * 1024 * 1024;
const VAR = /\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/g;
const BLOCO = /\{\{#\s*([A-Za-z_]\w*)\s*\}\}([\s\S]*?)\{\{\/\s*\1\s*\}\}/g;

const falha = (mensagem, codigo) => Object.assign(new Error(mensagem), { codigo, status: 400 });
const tem = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);
const vazio = (v) => v === undefined || v === null || v === '';

function escaparXml(v) {
  return String(v).replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
}

/** Nomes usados na definição: dados que o chamador informa, listas e segredos. */
function variaveis(def) {
  const dados = new Set(), listas = new Set(), segredos = new Set();
  const ler = (texto) => {
    for (const [, n] of String(texto || '').matchAll(VAR)) n.startsWith('segredo.') ? segredos.add(n.slice(8)) : dados.add(n);
  };
  const corpo = String(def.corpo || '').replace(BLOCO, (_, lista, miolo) => {
    listas.add(lista);
    for (const [, n] of miolo.matchAll(VAR)) if (n.startsWith('segredo.')) segredos.add(n.slice(8));
    return '';
  });
  ler(def.caminho); ler(corpo);
  for (const c of def.cabecalhos || []) ler(c.valor);
  return { dados: [...dados], listas: [...listas], segredos: [...segredos] };
}

function _corpoJson(modelo, valor) {
  let saida = '', emTexto = false;
  for (let i = 0; i < modelo.length; i++) {
    const m = modelo.startsWith('{{', i) && /^\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/.exec(modelo.slice(i, i + 200));
    if (m) {
      const v = valor(m[1]);
      saida += emTexto ? JSON.stringify(typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? '')).slice(1, -1) : JSON.stringify(v ?? null);
      i += m[0].length - 1;
      continue;
    }
    const c = modelo[i];
    if (c === '\\' && emTexto) { saida += c + (modelo[++i] ?? ''); continue; }
    if (c === '"') emTexto = !emTexto;
    saida += c;
  }
  try { JSON.parse(saida); } catch { throw falha('O corpo montado não é um JSON válido. Confira vírgulas, aspas e chaves do modelo.', 'corpo_invalido'); }
  return saida;
}

function _corpoXml(modelo, valor, dados) {
  // Em uma passada só: um valor com "{{x}}" nunca é interpretado de novo.
  let saida = '', fim = 0;
  for (const m of modelo.matchAll(BLOCO)) {
    saida += modelo.slice(fim, m.index).replace(VAR, (_, n) => escaparXml(valor(n) ?? ''));
    if (!Array.isArray(dados[m[1]])) throw falha(`"${m[1]}" precisa ser uma lista.`, 'lista_invalida');
    saida += dados[m[1]].map(item => m[2].replace(VAR, (_t, n) => escaparXml((tem(item, n) ? item[n] : valor(n)) ?? ''))).join('');
    fim = m.index + m[0].length;
  }
  return saida + modelo.slice(fim).replace(VAR, (_, n) => escaparXml(valor(n) ?? ''));
}

/** Endereço base: só origem e caminho, sem usuário, senha, busca ou âncora. */
function conferirBase(base, { interno = false } = {}) {
  let url;
  try { url = new URL(String(base || '').trim()); } catch { throw falha('Informe o endereço completo, começando com https://.', 'endereco_invalido'); }
  if (url.protocol !== 'https:' && !(interno && url.protocol === 'http:')) throw falha('O endereço precisa começar com https://.', 'endereco_inseguro');
  if (url.username || url.password || url.search || url.hash) throw falha('O endereço não pode ter usuário, senha, "?" ou "#".', 'endereco_invalido');
  return url;
}

/**
 * Monta a chamada sem enviar nada.
 * def: { metodo, caminho, formato, cabecalhos:[{nome,valor}], corpo }
 * Devolve { url, metodo, cabecalhos, corpo, faltando }. Com `faltando`, não pode ser enviada.
 */
function montar(def, { base, dados = {}, segredos = {}, interno = false, mascarar = false } = {}) {
  const metodo = String(def.metodo || 'GET').toUpperCase();
  if (!METODOS.includes(metodo)) throw falha('Método não permitido.', 'metodo_invalido');
  if (!FORMATOS.includes(def.formato || 'nenhum')) throw falha('Formato do corpo não permitido.', 'formato_invalido');
  const usadas = variaveis(def);
  if ([...String(def.caminho || '').matchAll(VAR)].some(([, n]) => n.startsWith('segredo.'))) throw falha('Segredo não pode ir no endereço. Use um cabeçalho.', 'segredo_no_endereco');
  const faltando = [
    ...usadas.dados.filter(n => !tem(dados, n)),
    ...usadas.listas.filter(n => !Array.isArray(dados[n])),
    // Campo usado dentro da lista: precisa existir em cada item ou nos dados gerais.
    ...[...String(def.corpo || '').matchAll(BLOCO)].flatMap(([, lista, miolo]) => (Array.isArray(dados[lista]) ? [...new Set([...miolo.matchAll(VAR)].map(m => m[1]))]
      .filter(n => !n.startsWith('segredo.') && !tem(dados, n) && dados[lista].some(item => !tem(item, n))).map(n => `${lista}.${n}`) : [])),
    ...usadas.segredos.filter(n => !tem(segredos, n) || vazio(segredos[n])).map(n => `segredo.${n}`),
  ];
  const valor = (n) => {
    if (!n.startsWith('segredo.')) return tem(dados, n) ? dados[n] : `{{${n}}}`;
    const s = n.slice(8);
    if (!tem(segredos, s) || vazio(segredos[s])) return `{{${n}}}`;
    return mascarar ? '••••••' : segredos[s];
  };

  const raiz = conferirBase(base, { interno });
  const caminho = String(def.caminho || '').replace(VAR, (_, n) => encodeURIComponent(String(valor(n) ?? '')));
  if (/^[a-z][a-z\d+.-]*:|^\/\/|\\/i.test(caminho)) throw falha('No caminho, informe só o que vem depois do endereço.', 'caminho_invalido');
  const url = new URL(raiz.href.replace(/\/+$/, '') + (caminho && !/^[/?]/.test(caminho) ? '/' : '') + caminho);
  // "." ou ".." vindo de um dado não pode levar a outra rota do mesmo servidor.
  if (url.origin !== raiz.origin || !url.pathname.startsWith(raiz.pathname.replace(/\/+$/, '')) || /(^|\/)\.{1,2}(\/|\?|$)/.test(caminho)) throw falha('O caminho saiu do endereço permitido.', 'caminho_invalido');

  const cabecalhos = {};
  for (const { nome, valor: bruto } of def.cabecalhos || []) {
    if (!/^[!#$%&'*+.^_`|~\w-]+$/.test(nome || '')) throw falha(`Cabeçalho inválido: "${nome || ''}".`, 'cabecalho_invalido');
    if (/^(host|content-length|transfer-encoding|connection)$/i.test(nome)) throw falha(`O cabeçalho ${nome} é preenchido pelo sistema.`, 'cabecalho_invalido');
    const v = String(bruto ?? '').replace(VAR, (_, n) => String(valor(n) ?? ''));
    if (/[\r\n\0]/.test(v)) throw falha(`Quebra de linha no cabeçalho ${nome}.`, 'cabecalho_invalido');
    cabecalhos[nome] = v;
  }

  let corpo = null;
  if ((def.formato || 'nenhum') !== 'nenhum' && metodo !== 'GET') {
    const modelo = String(def.corpo || '');
    // Na prévia incompleta a lista ausente aparece vazia; o envio continua bloqueado por `faltando`.
    const completos = { ...dados };
    for (const l of usadas.listas) if (!Array.isArray(completos[l])) completos[l] = [];
    corpo = def.formato === 'json' ? _corpoJson(modelo, valor) : _corpoXml(modelo, valor, completos);
    if (Buffer.byteLength(corpo) > MAX_CORPO) throw falha('O corpo passou do limite de 10 MB.', 'corpo_grande');
    if (!Object.keys(cabecalhos).some(n => /^content-type$/i.test(n))) cabecalhos['Content-Type'] = def.formato === 'json' ? 'application/json; charset=utf-8' : 'text/xml; charset=utf-8';
  }
  return { url: url.href, metodo, cabecalhos, corpo, faltando };
}

// ── Rede ─────────────────────────────────────────────────────────────────────

const _internos = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) _internos.addSubnet(ip, bits, 'ipv4');

function ipInterno(ip) {
  const tipo = net.isIP(ip);
  if (tipo === 4) return _internos.check(ip, 'ipv4');
  if (tipo !== 6) return true;
  // IPv6: só o endereço público comum (2000::/3), fora das faixas que embutem um IPv4.
  const h = new URL(`http://[${ip.split('%')[0]}]/`).hostname.slice(1, -1);
  const primeiro = parseInt(h.split(':')[0] || '0', 16);
  return !(primeiro >= 0x2000 && primeiro <= 0x3fff) || primeiro === 0x2002 || /^2001:(0?:|db8:)/.test(h);
}

// A conferência acontece na própria resolução usada pela conexão: trocar o DNS depois não adianta.
function _buscarPublico(host, opcoes, cb) {
  dns.lookup(host, { ...opcoes, all: true }, (err, lista) => {
    if (err) return cb(err);
    if (!lista.length || lista.some(e => ipInterno(e.address))) return cb(Object.assign(new Error('Endereço interno.'), { code: 'ENDERECO_INTERNO' }));
    return opcoes.all ? cb(null, lista) : cb(null, lista[0].address, lista[0].family);
  });
}

let _ca = null;
function _autoridades() {
  if (!_ca) _ca = [...new Set([...tls.getCACertificates('default'), ...tls.getCACertificates('system')])];
  return _ca;
}

const MOTIVOS = {
  ENDERECO_INTERNO: 'O endereço aponta para a rede interna e foi recusado.',
  ENOTFOUND: 'Endereço não encontrado.', EAI_AGAIN: 'Não foi possível localizar o endereço agora.',
  ECONNREFUSED: 'O servidor recusou a conexão.', TEMPO: 'O servidor não respondeu a tempo.',
  TAMANHO: 'A resposta passou do limite de tamanho.',
};
// Falhas que acontecem antes de qualquer byte sair: a gravação certamente não ocorreu.
const ANTES_DO_ENVIO = new Set(['ENDERECO_INTERNO', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED']);

function _motivo(err) {
  if (MOTIVOS[err.code]) return MOTIVOS[err.code];
  if (/CERT|SELF_SIGNED|UNABLE_TO|ALTNAME/i.test(err.code || '')) return 'O certificado de segurança do servidor não é confiável.';
  return `A conexão falhou${err.code ? ` (${err.code})` : ''}.`;
}

function _decodificar(buffer, tipo) {
  const xml = /^\s*<\?xml[^>]*encoding=["']([\w-]+)["']/i.exec(buffer.subarray(0, 200).toString('latin1'))?.[1];
  const conjunto = /charset\s*=\s*["']?([\w-]+)/i.exec(tipo || '')?.[1] || xml || 'utf-8';
  return buffer.toString(/^(iso-8859-1|latin1|windows-1252)$/i.test(conjunto) ? 'latin1' : 'utf8');
}

/** Valor de um campo da resposta: caminho com ponto no JSON; nome da tag no XML, com ou sem prefixo. */
function extrair(corpo, campo) {
  if (!corpo || !campo) return null;
  const texto = String(corpo).trim();
  if (texto.startsWith('<')) {
    const nome = String(campo).replace(/[^\w-]/g, '');
    const m = new RegExp(`<(?:[\\w.-]+:)?${nome}(?:\\s[^>]*)?>([^<]*)</(?:[\\w.-]+:)?${nome}>`).exec(texto);
    return m ? m[1].trim() : null;
  }
  try {
    let v = JSON.parse(texto);
    for (const p of String(campo).split('.')) { if (v === null || typeof v !== 'object' || !tem(v, p)) return null; v = v[p]; }
    return v;
  } catch { return null; }
}

/** Interpreta a resposta: HTTP 2xx, sem falha SOAP e, se definido, o campo de sucesso com o valor esperado. */
function avaliar(status, corpo, sucesso) {
  if (status < 200 || status > 299) return { ok: false, motivo: `O servidor respondeu com o código ${status}.` };
  if (/<(?:[\w.-]+:)?Fault[\s>]/.test(corpo || '')) return { ok: false, motivo: 'O servidor respondeu com uma falha SOAP.' };
  if (sucesso?.campo) {
    const v = extrair(corpo, sucesso.campo);
    if (v === null) return { ok: false, motivo: `A resposta não trouxe o campo ${sucesso.campo}.` };
    if (!vazio(sucesso.valor) && String(v) !== String(sucesso.valor)) return { ok: false, motivo: `${sucesso.campo} veio diferente de "${sucesso.valor}".` };
  }
  return { ok: true, motivo: null };
}

/**
 * Envia uma chamada montada por `montar`. Nunca lança por falha de rede: devolve
 * { ok, status, ms, corpo, tipo, motivo, indeterminado }.
 * redeInterna: aceita servidor na rede da empresa. Só para endereço que o administrador cadastrou.
 * indeterminado: gravação que pode ter acontecido. Confira no destino antes de repetir.
 */
function enviar(chamada, { leitura = chamada.metodo === 'GET', sucesso = null, timeoutMs = TIMEOUT_MS, maxResposta = MAX_RESPOSTA, interno = false, redeInterna = false } = {}) {
  if (chamada.faltando?.length) return Promise.reject(falha(`Faltam dados: ${chamada.faltando.join(', ')}.`, 'faltam_dados'));
  const url = new URL(chamada.url);
  conferirBase(url.origin, { interno });
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (interno ? !['127.0.0.1', 'localhost', '::1'].includes(host) : !redeInterna && net.isIP(host) && ipInterno(host)) return Promise.reject(falha(MOTIVOS.ENDERECO_INTERNO, 'endereco_interno'));
  const inicio = Date.now();
  return new Promise((resolve) => {
    let pronto = false, relogio = null;
    const terminar = (r) => { if (pronto) return; pronto = true; clearTimeout(relogio); resolve({ ms: Date.now() - inicio, ...r }); };
    const erro = (err) => terminar({ ok: false, status: 0, corpo: '', tipo: '', motivo: _motivo(err), codigo: err.code || null, indeterminado: !leitura && !ANTES_DO_ENVIO.has(err.code) });
    const corpo = chamada.corpo === null ? null : Buffer.from(chamada.corpo, 'utf8');
    const seguro = url.protocol === 'https:';
    const req = (seguro ? https : http).request(url, {
      method: chamada.metodo, agent: false,
      headers: { ...chamada.cabecalhos, ...(corpo ? { 'Content-Length': corpo.length } : {}) },
      ...(seguro ? { rejectUnauthorized: true, ca: _autoridades() } : {}),
      ...(interno || redeInterna ? {} : { lookup: _buscarPublico }),
    }, (res) => {
      const partes = []; let total = 0;
      res.on('data', (d) => { total += d.length; if (total <= maxResposta) return partes.push(d); erro({ code: 'TAMANHO' }); req.destroy(); });
      res.on('error', erro);
      res.on('aborted', () => erro({ code: 'ECONNRESET' }));
      res.on('end', () => {
        const tipo = String(res.headers['content-type'] || '');
        const texto = _decodificar(Buffer.concat(partes), tipo);
        const r = avaliar(res.statusCode, texto, sucesso);
        // 4xx é recusa clara. Fora isso, gravação sem confirmação precisa ser conferida no destino.
        const recusada = res.statusCode >= 300 && res.statusCode < 500 && res.statusCode !== 408;
        terminar({ ...r, status: res.statusCode, corpo: texto, tipo, indeterminado: !leitura && !r.ok && !recusada });
      });
    });
    relogio = setTimeout(() => { erro({ code: 'TEMPO' }); req.destroy(); }, timeoutMs);
    req.on('error', erro);
    req.end(corpo || undefined);
  });
}

/** Tira do texto qualquer segredo que o destino tenha devolvido. */
function ocultar(texto, segredos = {}) {
  let t = String(texto ?? '');
  for (const s of Object.values(segredos)) if (String(s || '').length >= 4) t = t.split(String(s)).join('••••••');
  return t;
}

module.exports = { METODOS, FORMATOS, variaveis, montar, enviar, avaliar, extrair, ocultar, conferirBase, ipInterno, escaparXml };
