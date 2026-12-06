'use strict';

// J2A Consultoria — Conector oficial do Diário Oficial da União (DOU Seção 3) via INLabs (Imprensa Nacional).

const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { gerarHashCanonico } = require('../pncp');
const { normalizarTexto } = require('../motor-lexico');
const { listarEntradasZip, abrirStreamEntradaZip } = require('../zip-stream');

const RX_INTERESSE_DOU = /licita|pregao|preg[aã]o|concorr[eê]ncia|chamamento|edital|dispensa|inexigibilidade|tomada de pre[cç]os|aviso de compra/i;

function limparTagsHtml(xmlOuHtml) {
  return String(xmlOuHtml || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extrairTag(xml, tag) {
  const m = String(xml || '').match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return m ? limparTagsHtml(m[1]) : '';
}

function extrairAtosXmlDou(xmlStr) {
  const texto = String(xmlStr || '');
  const artigos = texto.match(/<article\b[\s\S]*?<\/article>/gi) || [texto];
  const saida = [];

  for (const art of artigos) {
    const attrs = art.match(/<article\b([^>]*)>/i)?.[1] || '';
    const pubDate = attrs.match(/pubDate=["']([^"']+)["']/i)?.[1] || '';
    const artCategory = attrs.match(/artCategory=["']([^"']+)["']/i)?.[1] || '';
    const name = attrs.match(/name=["']([^"']+)["']/i)?.[1] || '';
    const identifica = extrairTag(art, 'Identifica') || name || 'Aviso DOU Seção 3';
    const orgao = extrairTag(art, 'Org') || artCategory || 'Órgão Federal (DOU)';
    const corpo = extrairTag(art, 'Texto') || limparTagsHtml(art);
    if (!corpo || corpo.length < 30) continue;

    saida.push({
      identifica,
      orgao,
      pubDate,
      artCategory,
      corpo,
    });
  }
  return saida;
}

function normalizarAtoDou(ato, dataIso) {
  const objeto = `${ato.identifica} — ${ato.corpo}`.slice(0, 1200);
  const objetoNormalizado = normalizarTexto(objeto);
  const ano = Number(String(dataIso || '').slice(0, 4)) || new Date().getUTCFullYear();
  const procMatch = ato.identifica.match(/\b(\d+\s*\/\s*\d{4})\b/);
  const numero = procMatch ? procMatch[1].replace(/\s+/g, '') : `DOU-${dataIso}`;

  return {
    canonical_hash: gerarHashCanonico({
      cnpj_orgao: ato.orgao,
      numero_processo: numero,
      ano,
      modalidade: 'DOU Seção 3',
      objeto_normalizado: objetoNormalizado,
    }),
    cnpj_orgao: null,
    razao_social_orgao: ato.orgao,
    esfera: 'Federal (DOU)',
    poder: 'Executivo',
    uf: 'DF',
    municipio_ibge: null,
    municipio_nome: null,
    numero_processo: numero,
    ano,
    modalidade: 'DOU Seção 3',
    objeto,
    objeto_normalizado: objetoNormalizado,
    valor_estimado: null,
    valor_sigiloso: true,
    data_publicacao: `${dataIso}T06:00:00.000Z`,
    data_abertura: null,
    url_oficial: `https://www.in.gov.br/leiturajornal?secao=do3`,
    anexos: [],
    raw_payload: ato,
  };
}

async function lerStreamComoTexto(stream) {
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

class ConectorDouInlabs {
  constructor({ tmpDir } = {}) {
    this.tmpDir = tmpDir || path.resolve(__dirname, '..', '..', '..', 'data', 'tmp');
  }

  async autenticar({ usuario, senha, baseUrl = 'https://inlabs.in.gov.br', timeoutMs = 20000 }) {
    if (!usuario || !senha) {
      throw new Error('Credenciais do INLabs não configuradas. Cadastre e-mail e senha na fonte DOU (INLabs) ou nas variáveis INLABS_EMAIL/INLABS_SENHA.');
    }
    const base = String(baseUrl).replace(/\/+$/, '');
    const form = new URLSearchParams({ email: usuario, password: senha });
    const resp = await fetch(`${base}/logar.php`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Origin': base,
      },
      body: form.toString(),
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });

    const cookies = typeof resp.headers.getSetCookie === 'function'
      ? resp.headers.getSetCookie()
      : (resp.headers.get('set-cookie') ? [resp.headers.get('set-cookie')] : []);
    const cookieHeader = cookies.map((c) => String(c).split(';')[0]).filter(Boolean).join('; ');

    if (!cookieHeader || !cookieHeader.includes('inlabs_session_cookie')) {
      throw new Error('Falha na autenticação do INLabs: verifique e-mail e senha cadastrados.');
    }
    return cookieHeader;
  }

  async coletar({ usuario, senha, baseUrl = 'https://inlabs.in.gov.br', dataIso = null, maxItens = 100, timeoutMs = 45000 } = {}) {
    const dataAlvo = dataIso || new Date().toISOString().slice(0, 10);
    const base = String(baseUrl).replace(/\/+$/, '');
    const cookie = await this.autenticar({ usuario, senha, baseUrl: base, timeoutMs });

    fs.mkdirSync(this.tmpDir, { recursive: true });
    const zipPath = path.join(this.tmpDir, `dou-inlabs-${dataAlvo}-${Date.now()}.zip`);

    try {
      const dlUrl = `${base}/index.php?p=${encodeURIComponent(dataAlvo)}&dl=${encodeURIComponent(`${dataAlvo}-DO3.zip`)}`;
      const resp = await fetch(dlUrl, {
        headers: { Cookie: cookie, Origin: base },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!resp.ok) {
        throw new Error(`INLabs retornou HTTP ${resp.status} para a edição ${dataAlvo}.`);
      }
      const ct = String(resp.headers.get('content-type') || '');
      if (ct.includes('text/html')) {
        return { itens: [] }; // Dia sem edição do DOU (ex: fim de semana/feriado)
      }

      await pipeline(Readable.fromWeb(resp.body), fs.createWriteStream(zipPath));
      const entradas = await listarEntradasZip(zipPath);
      const xmls = entradas.filter((e) => e.nome.toLowerCase().endsWith('.xml'));
      const itens = [];

      for (const entry of xmls) {
        if (itens.length >= maxItens) break;
        const stream = await abrirStreamEntradaZip(zipPath, entry);
        const xmlStr = await lerStreamComoTexto(stream);
        const atos = extrairAtosXmlDou(xmlStr);
        for (const ato of atos) {
          if (!RX_INTERESSE_DOU.test(`${ato.identifica} ${ato.corpo}`)) continue;
          itens.push(normalizarAtoDou(ato, dataAlvo));
          if (itens.length >= maxItens) break;
        }
      }

      return { itens };
    } finally {
      await fs.promises.unlink(zipPath).catch(() => {});
    }
  }
}

module.exports = {
  extrairAtosXmlDou,
  normalizarAtoDou,
  ConectorDouInlabs,
};
