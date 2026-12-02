'use strict';

// J2A Consultoria — Download seguro de anexos com proteção anti-SSRF, validação de Content-Type e limite de tamanho.

const crypto = require('crypto');
const dns = require('dns').promises;
const fs = require('fs');
const net = require('net');
const path = require('path');

const MAX_BYTES_PADRAO = 50 * 1024 * 1024; // 50 MB

const CONTENT_TYPES_PERMITIDOS = new Set([
  'application/pdf',
  'application/zip',
  'application/x-zip-compressed',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/msword',
  'application/octet-stream',
]);

function ehIpPrivado(ip) {
  if (!ip) return true;
  const limpo = ip.replace(/^::ffff:/i, '');

  if (net.isIPv4(limpo)) {
    const [a, b] = limpo.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // Link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    return false;
  }

  if (net.isIPv6(limpo)) {
    const norm = limpo.toLowerCase();
    if (norm === '::1' || norm === '::') return true;
    if (norm.startsWith('fe80:') || norm.startsWith('fc') || norm.startsWith('fd')) return true;
    return false;
  }

  return true;
}

/**
 * Valida URL contra SSRF (protocolo, hostname local e resolução DNS para IPs privados).
 */
async function validarUrlDownload(urlString, { lookupFn = dns.lookup } = {}) {
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    throw new Error('URL de anexo inválida.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Protocolo não permitido para download: ${parsed.protocol}`);
  }

  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Host interno não permitido para download.');
  }

  if (net.isIP(host)) {
    if (ehIpPrivado(host)) throw new Error('Endereço IP privado bloqueado (anti-SSRF).');
    return parsed.toString();
  }

  const resultados = await lookupFn(host, { all: true });
  if (!resultados || resultados.length === 0) {
    throw new Error('Não foi possível resolver o host do anexo.');
  }
  for (const r of resultados) {
    if (ehIpPrivado(r.address)) {
      throw new Error('Host resolve para endereço IP privado bloqueado (anti-SSRF).');
    }
  }

  return parsed.toString();
}

function sanitizarNomeArquivo(nome) {
  const base = path.basename(String(nome || 'anexo.pdf')).replace(/[^a-zA-Z0-9._-]/g, '_');
  return base || 'anexo.pdf';
}

/**
 * Baixa anexo de forma segura, validando SSRF, Content-Type, limite de bytes e calculando SHA-256.
 */
async function baixarAnexoSeguro({
  url,
  destinoDir,
  nomeArquivo,
  fetchFn = globalThis.fetch,
  lookupFn = dns.lookup,
  maxBytes = MAX_BYTES_PADRAO,
}) {
  const urlValidada = await validarUrlDownload(url, { lookupFn });
  const resp = await fetchFn(urlValidada, {
    redirect: 'manual',
    headers: { 'User-Agent': 'IAHub-Licita/1.0 (+https://iahub.com.br)' },
    signal: AbortSignal.timeout(30000),
  });

  if (resp.status >= 300 && resp.status < 400) {
    const loc = resp.headers.get('location');
    if (!loc) throw new Error('Redirecionamento sem destino.');
    const proximaUrl = new URL(loc, urlValidada).toString();
    return baixarAnexoSeguro({ url: proximaUrl, destinoDir, nomeArquivo, fetchFn, lookupFn, maxBytes });
  }

  if (!resp.ok) {
    throw new Error(`Falha ao baixar anexo: HTTP ${resp.status}`);
  }

  const contentType = String(resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (contentType && !CONTENT_TYPES_PERMITIDOS.has(contentType)) {
    throw new Error(`Content-Type não permitido: ${contentType}`);
  }

  const contentLength = Number(resp.headers.get('content-length') || 0);
  if (contentLength > maxBytes) {
    throw new Error(`Arquivo excede o limite máximo de ${maxBytes} bytes.`);
  }

  const arrayBuf = await resp.arrayBuffer();
  const buffer = Buffer.from(arrayBuf);
  if (buffer.length > maxBytes) {
    throw new Error(`Arquivo baixado excede o limite máximo de ${maxBytes} bytes.`);
  }

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const nomeSeguro = `${sha256.slice(0, 12)}_${sanitizarNomeArquivo(nomeArquivo)}`;
  fs.mkdirSync(destinoDir, { recursive: true });
  const caminhoFinal = path.join(destinoDir, nomeSeguro);
  fs.writeFileSync(caminhoFinal, buffer);

  return {
    storage_path: caminhoFinal,
    sha256,
    tamanho_bytes: buffer.length,
    content_type: contentType || 'application/octet-stream',
    buffer,
  };
}

module.exports = {
  MAX_BYTES_PADRAO,
  ehIpPrivado,
  validarUrlDownload,
  sanitizarNomeArquivo,
  baixarAnexoSeguro,
};
