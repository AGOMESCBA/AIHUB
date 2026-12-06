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

module.exports = {
  listarEntradasZip,
  abrirStreamEntradaZip,
};
