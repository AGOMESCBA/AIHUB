'use strict';

// J2A Consultoria — Conector TCE-RS (LicitaCon Dados Abertos) em streaming ZIP/CSV com limpeza automática do arquivo temporário.

const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { gerarHashCanonico } = require('../pncp');
const { normalizarTexto } = require('../motor-lexico');
const { listarEntradasZip, abrirStreamEntradaZip, abrirEntradaZipRemotaPorRange } = require('../zip-stream');

function parseLinhaCsv(linha, separador = ',') {
  const cols = [];
  let atual = '';
  let emAspas = false;
  for (let i = 0; i < linha.length; i += 1) {
    const ch = linha[i];
    if (ch === '"') {
      if (emAspas && linha[i + 1] === '"') {
        atual += '"';
        i += 1;
      } else {
        emAspas = !emAspas;
      }
    } else if (ch === separador && !emAspas) {
      cols.push(atual.trim());
      atual = '';
    } else {
      atual += ch;
    }
  }
  cols.push(atual.trim());
  return cols;
}

/**
 * Itera registros CSV respeitando campos entre aspas com quebras de linha internas.
 * @param {import('node:stream').Readable} stream
 */
async function* iterarRegistrosCsv(stream) {
  let buffer = '';
  let emAspas = false;
  for await (const chunk of stream) {
    const str = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    let inicio = 0;
    for (let i = 0; i < str.length; i += 1) {
      const ch = str[i];
      if (ch === '"') {
        emAspas = !emAspas;
      } else if (ch === '\n' && !emAspas) {
        buffer += str.slice(inicio, i).replace(/\r$/, '');
        if (buffer.trim()) yield buffer;
        buffer = '';
        inicio = i + 1;
      }
    }
    buffer += str.slice(inicio);
  }
  if (buffer.trim()) yield buffer.replace(/\r$/, '');
}
function parseDataBrOuIso(valor) {
  const txt = String(valor || '').trim();
  if (!txt) return null;
  const iso = txt.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}T00:00:00.000Z`;
  const br = txt.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (br) return `${br[3]}-${br[2]}-${br[1]}T00:00:00.000Z`;
  return null;
}

function parseValorBr(valor) {
  const txt = String(valor || '').trim();
  if (!txt) return null;
  const limpo = txt.includes(',') ? txt.replace(/\./g, '').replace(',', '.') : txt;
  const num = Number(limpo);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function normalizarItemTceRs(reg) {
  const orgao = String(reg.NM_ORGAO || reg.NOME_ORGAO || `Órgão TCE-RS ${reg.CD_ORGAO || ''}`).trim();
  const numero = String(reg.NR_LICITACAO || reg.NR_PROCESSO || 'S/N').trim();
  const ano = Number(reg.ANO_LICITACAO || reg.ANO_PROCESSO) || new Date().getUTCFullYear();
  const modalidade = String(reg.DS_TIPO_MODALIDADE || reg.CD_TIPO_MODALIDADE || 'Licitação TCE-RS').trim();
  const objeto = String(reg.DS_OBJETO || `Processo ${numero}/${ano} — ${orgao}`).trim();
  const objetoNormalizado = normalizarTexto(objeto);
  const valor = parseValorBr(reg.VL_LICITACAO || reg.VL_ESTIMADO);
  const dataPub = parseDataBrOuIso(reg.DT_PUBLICACAO || reg.DT_ABERTURA) || new Date().toISOString();
  const dataAbertura = parseDataBrOuIso(reg.DT_ABERTURA);
  const urlOficial = String(reg.LINK_LICITACON_CIDADAO || 'https://portal.tce.rs.gov.br/aplicprod/f?p=50500:1').trim();
  const cnpj = reg.NR_CNPJ_ORGAO ? String(reg.NR_CNPJ_ORGAO).replace(/\D/g, '') : null;

  return {
    canonical_hash: gerarHashCanonico({
      cnpj_orgao: cnpj || orgao,
      numero_processo: numero,
      ano,
      modalidade,
      objeto_normalizado: objetoNormalizado,
    }),
    cnpj_orgao: cnpj,
    razao_social_orgao: orgao,
    esfera: 'Municipal/Estadual (TCE-RS)',
    poder: 'Executivo',
    uf: 'RS',
    municipio_ibge: null,
    municipio_nome: reg.NM_MUNICIPIO ? String(reg.NM_MUNICIPIO).trim() : null,
    numero_processo: numero,
    ano,
    modalidade,
    objeto,
    objeto_normalizado: objetoNormalizado,
    valor_estimado: valor,
    valor_sigiloso: !valor,
    data_publicacao: dataPub,
    data_abertura: dataAbertura,
    url_oficial: urlOficial,
    anexos: [],
    raw_payload: reg,
  };
}

class ConectorTceRs {
  constructor({ tmpDir } = {}) {
    this.tmpDir = tmpDir || path.resolve(__dirname, '..', '..', '..', 'data', 'tmp');
  }

  async coletar({ baseUrl = '', ano = new Date().getUTCFullYear(), maxItens = 150, diasJanela = 30, timeoutMs = 180000 } = {}) {
    const url = baseUrl && String(baseUrl).includes('.zip')
      ? baseUrl
      : `https://dados.tce.rs.gov.br/dados/licitacon/licitacao/ano/${ano}.csv.zip`;

    let zipPath = null;
    let rawStream = null;
    let abortRemoto = null;

    try {
      // Caminho rápido: via HTTP Range (206), baixa apenas licitacao.csv (~24 MB) em vez do ZIP completo (292 MB).
      const remoto = await abrirEntradaZipRemotaPorRange(url, 'licitacao.csv', { timeoutMs }).catch(() => null);
      if (remoto) {
        rawStream = remoto.stream;
        abortRemoto = remoto.abortController;
      } else {
        fs.mkdirSync(this.tmpDir, { recursive: true });
        zipPath = path.join(this.tmpDir, `tce-rs-${ano}-${Date.now()}.zip`);
        const resp = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
        if (!resp.ok) throw new Error(`TCE-RS retornou HTTP ${resp.status}`);
        await pipeline(Readable.fromWeb(resp.body), fs.createWriteStream(zipPath, { highWaterMark: 256 * 1024 }));

        const entradas = await listarEntradasZip(zipPath);
        const alvo = entradas.find((e) => path.basename(e.nome).toLowerCase() === 'licitacao.csv')
          || entradas.find((e) => e.nome.toLowerCase().endsWith('.csv'));
        if (!alvo) throw new Error('Nenhum arquivo CSV de licitações encontrado no pacote do TCE-RS.');
        rawStream = await abrirStreamEntradaZip(zipPath, alvo);
      }

      let cabecalho = null;
      let separador = ',';
      let idxDtAb = -1;
      let idxDtPub = -1;
      const limiteDataMs = Date.now() - Math.max(1, Number(diasJanela || 30)) * 86400000;
      const itens = [];

      try {
        for await (const linha of iterarRegistrosCsv(rawStream)) {
          if (!cabecalho) {
            separador = linha.includes(';') && !linha.includes(',') ? ';' : ',';
            cabecalho = parseLinhaCsv(linha.replace(/^\uFEFF/, ''), separador).map((c) => c.toUpperCase());
            idxDtAb = cabecalho.indexOf('DT_ABERTURA');
            idxDtPub = cabecalho.indexOf('DT_PUBLICACAO');
            continue;
          }
          const valores = parseLinhaCsv(linha, separador);
          const dataRaw = (idxDtAb >= 0 ? valores[idxDtAb] : '') || (idxDtPub >= 0 ? valores[idxDtPub] : '');
          const dataRef = parseDataBrOuIso(dataRaw);
          if (!dataRef || Date.parse(dataRef) < limiteDataMs) continue;

          const reg = {};
          for (let i = 0; i < cabecalho.length; i += 1) {
            reg[cabecalho[i]] = valores[i] ?? '';
          }

          itens.push(normalizarItemTceRs(reg));
          if (itens.length >= maxItens) break;
        }
      } finally {
        if (rawStream) rawStream.destroy();
        if (abortRemoto) abortRemoto.abort();
      }

      return { itens };
    } finally {
      if (zipPath) await fs.promises.unlink(zipPath).catch(() => {});
    }
  }
}

module.exports = {
  parseLinhaCsv,
  normalizarItemTceRs,
  ConectorTceRs,
};
