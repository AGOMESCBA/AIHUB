'use strict';

// J2A Consultoria — Leitor de entradas ZIP em streaming usando apenas node:fs e node:zlib (sem dependências externas).

const fs = require('node:fs');
const zlib = require('node:zlib');

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;

/**
 * Lê o Central Directory de um arquivo ZIP local e retorna suas entradas.
 * @param {string} zipPath
 * @returns {Promise<Array<{ nome: string, compMethod: number, compSize: number, uncompSize: number, lfhOffset: number }>>}
 */
async function listarEntradasZip(zipPath) {
  const fh = await fs.promises.open(zipPath, 'r');
  try {
    const stat = await fh.stat();
    const tailLen = Math.min(stat.size, 65558);
    if (tailLen < 22) throw new Error('Arquivo ZIP inválido ou truncado.');

    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, stat.size - tailLen);

    let eocdOff = -1;
    for (let i = tailLen - 22; i >= 0; i -= 1) {
      if (tail.readUInt32LE(i) === EOCD_SIG) {
        eocdOff = i;
        break;
      }
    }
    if (eocdOff < 0) throw new Error('Assinatura EOCD não encontrada no ZIP.');

    const cdSize = tail.readUInt32LE(eocdOff + 12);
    const cdOffset = tail.readUInt32LE(eocdOff + 16);
    if (cdOffset + cdSize > stat.size) throw new Error('Central Directory fora dos limites do ZIP.');

    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOffset);

    const entradas = [];
    let p = 0;
    while (p + 46 <= cd.length && cd.readUInt32LE(p) === CD_SIG) {
      const compMethod = cd.readUInt16LE(p + 10);
      const compSize = cd.readUInt32LE(p + 20);
      const uncompSize = cd.readUInt32LE(p + 24);
      const fnLen = cd.readUInt16LE(p + 28);
      const exLen = cd.readUInt16LE(p + 30);
      const cmLen = cd.readUInt16LE(p + 32);
      const lfhOffset = cd.readUInt32LE(p + 42);
      const nome = cd.toString('utf8', p + 46, p + 46 + fnLen);
      entradas.push({ nome, compMethod, compSize, uncompSize, lfhOffset });
      p += 46 + fnLen + exLen + cmLen;
    }
    return entradas;
  } finally {
    await fh.close();
  }
}

/**
 * Abre um ReadableStream descompactado para uma entrada específica do ZIP.
 * @param {string} zipPath
 * @param {{ compMethod: number, compSize: number, lfhOffset: number }} entrada
 * @returns {Promise<import('node:stream').Readable>}
 */
async function abrirStreamEntradaZip(zipPath, entrada) {
  const fh = await fs.promises.open(zipPath, 'r');
  let dataStart;
  try {
    const lfh = Buffer.alloc(30);
    await fh.read(lfh, 0, 30, entrada.lfhOffset);
    const fnLen = lfh.readUInt16LE(26);
    const exLen = lfh.readUInt16LE(28);
    dataStart = entrada.lfhOffset + 30 + fnLen + exLen;
  } finally {
    await fh.close();
  }

  if (entrada.compSize <= 0) {
    const { Readable } = require('node:stream');
    return Readable.from([]);
  }

  const compStream = fs.createReadStream(zipPath, {
    start: dataStart,
    end: dataStart + entrada.compSize - 1,
  });

  if (entrada.compMethod === 0) return compStream;
  if (entrada.compMethod === 8) {
    const inflate = zlib.createInflateRaw();
    compStream.on('error', (err) => inflate.destroy(err));
    return compStream.pipe(inflate);
  }
  compStream.destroy();
  throw new Error(`Método de compressão ZIP não suportado (${entrada.compMethod}).`);
}

/**
 * Localiza e abre em streaming apenas uma entrada de um ZIP remoto via HTTP Range (206 Partial Content).
 * Retorna null se o servidor não suportar Range (206), permitindo fallback para download completo.
 * @param {string} url
 * @param {string} nomeAlvo
 * @param {{ timeoutMs?: number }} [opcoes]
 * @returns {Promise<{ stream: import('node:stream').Readable, entrada: object, abortController: AbortController } | null>}
 */
async function abrirEntradaZipRemotaPorRange(url, nomeAlvo, { timeoutMs = 120000 } = {}) {
  const head = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(15000) });
  if (!head.ok) throw new Error(`HTTP ${head.status} ao consultar cabeçalho do ZIP.`);
  const totalSize = Number(head.headers.get('content-length') || 0);
  if (!Number.isFinite(totalSize) || totalSize < 22) return null;

  const tailStart = Math.max(0, totalSize - 65558);
  const rTail = await fetch(url, {
    headers: { Range: `bytes=${tailStart}-${totalSize - 1}` },
    signal: AbortSignal.timeout(20000),
  });
  if (rTail.status !== 206) return null;

  const tail = Buffer.from(await rTail.arrayBuffer());
  let eocdOff = -1;
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) === EOCD_SIG) {
      eocdOff = i;
      break;
    }
  }
  if (eocdOff < 0) return null;

  const cdSize = tail.readUInt32LE(eocdOff + 12);
  const cdOffset = tail.readUInt32LE(eocdOff + 16);
  if (cdOffset + cdSize > totalSize) return null;

  const rCd = await fetch(url, {
    headers: { Range: `bytes=${cdOffset}-${cdOffset + cdSize - 1}` },
    signal: AbortSignal.timeout(20000),
  });
  if (rCd.status !== 206) return null;
  const cd = Buffer.from(await rCd.arrayBuffer());

  let p = 0;
  let alvo = null;
  const nomeBusca = String(nomeAlvo || '').toLowerCase();
  while (p + 46 <= cd.length && cd.readUInt32LE(p) === CD_SIG) {
    const compMethod = cd.readUInt16LE(p + 10);
    const compSize = cd.readUInt32LE(p + 20);
    const uncompSize = cd.readUInt32LE(p + 24);
    const fnLen = cd.readUInt16LE(p + 28);
    const exLen = cd.readUInt16LE(p + 30);
    const cmLen = cd.readUInt16LE(p + 32);
    const lfhOffset = cd.readUInt32LE(p + 42);
    const nome = cd.toString('utf8', p + 46, p + 46 + fnLen);
    const base = nome.split('/').pop().toLowerCase();
    if (base === nomeBusca || nome.toLowerCase() === nomeBusca) {
      alvo = { nome, compMethod, compSize, uncompSize, lfhOffset };
      break;
    }
    p += 46 + fnLen + exLen + cmLen;
  }
  if (!alvo) throw new Error(`Entrada "${nomeAlvo}" não encontrada no ZIP remoto.`);

  const rLfh = await fetch(url, {
    headers: { Range: `bytes=${alvo.lfhOffset}-${alvo.lfhOffset + 29}` },
    signal: AbortSignal.timeout(15000),
  });
  if (rLfh.status !== 206) return null;
  const lfh = Buffer.from(await rLfh.arrayBuffer());
  const fnLen = lfh.readUInt16LE(26);
  const exLen = lfh.readUInt16LE(28);
  const dataStart = alvo.lfhOffset + 30 + fnLen + exLen;

  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(new DOMException('Timeout no stream ZIP remoto', 'TimeoutError')), timeoutMs);

  const rData = await fetch(url, {
    headers: { Range: `bytes=${dataStart}-${dataStart + alvo.compSize - 1}` },
    signal: abortController.signal,
  });
  if (rData.status !== 206 && rData.status !== 200) {
    clearTimeout(timer);
    throw new Error(`HTTP ${rData.status} ao baixar entrada "${alvo.nome}".`);
  }

  const { Readable } = require('node:stream');
  const netStream = Readable.fromWeb(rData.body);
  netStream.once('close', () => clearTimeout(timer));
  netStream.once('end', () => clearTimeout(timer));

  if (alvo.compMethod === 0) {
    return { stream: netStream, entrada: alvo, abortController };
  }
  if (alvo.compMethod === 8) {
    const inflate = zlib.createInflateRaw();
    netStream.on('error', (err) => inflate.destroy(err));
    inflate.once('close', () => {
      clearTimeout(timer);
      netStream.destroy();
    });
    return { stream: netStream.pipe(inflate), entrada: alvo, abortController };
  }
  clearTimeout(timer);
  netStream.destroy();
  throw new Error(`Método de compressão ZIP não suportado (${alvo.compMethod}).`);
}

module.exports = {
  listarEntradasZip,
  abrirStreamEntradaZip,
  abrirEntradaZipRemotaPorRange,
};
