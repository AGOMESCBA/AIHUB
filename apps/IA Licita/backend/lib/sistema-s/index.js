'use strict';

// J2A Consultoria — Conector oficial para portais do Sistema S (Portal da Indústria via API JSON + fallback Playwright).

const { gerarHashCanonico } = require('../pncp');
const { normalizarTexto } = require('../motor-lexico');
const { getJsonIpv4, postJsonIpv4 } = require('../http-ipv4');

const PORTAIS_INDUSTRIA_API = [
  {
    match: ['fieam.com.br', 'fieam.org.br'],
    baseUrl: 'https://licitacoes.fieam.com.br/api/licitacoes/',
    entidade: 'FIEAM — SESI / SENAI / IEL Amazonas',
    urlSite: 'https://licitacoes.fieam.com.br/',
    ufPadrao: 'AM',
  },
  {
    match: ['sistemafibra.org.br'],
    baseUrl: 'https://licitacoes.sistemafibra.org.br/api/licitacoes/',
    entidade: 'FIBRA — SESI / SENAI / IEL Distrito Federal',
    urlSite: 'https://licitacoes.sistemafibra.org.br/',
    ufPadrao: 'DF',
  },
  {
    match: ['fiero.org.br'],
    baseUrl: 'https://licitacao.fiero.org.br/api/licitacoes/',
    entidade: 'FIERO — SESI / SENAI / IEL Rondônia',
    urlSite: 'https://licitacao.fiero.org.br/',
    ufPadrao: 'RO',
  },
  {
    match: ['fiepb.org.br'],
    baseUrl: 'https://licitacoes.fiepb.org.br/api/licitacoes/',
    entidade: 'FIEPB — SESI / SENAI / IEL Paraíba',
    urlSite: 'https://licitacoes.fiepb.org.br/',
    ufPadrao: 'PB',
  },
  {
    match: ['fiepi.com.br'],
    baseUrl: 'https://licitacao.fiepi.com.br/api/licitacoes/',
    entidade: 'FIEPI — SESI / SENAI / IEL Piauí',
    urlSite: 'https://licitacao.fiepi.com.br/',
    ufPadrao: 'PI',
  },
];

function parseDotNetDate(valor) {
  if (!valor) return null;
  const m = String(valor).match(/\/Date\((-?\d+)\)\//);
  if (!m) return null;
  const ms = Number(m[1]);
  if (!Number.isFinite(ms) || ms < 0) return null;
  return new Date(ms).toISOString();
}

function extrairUrlDoLocal(texto) {
  const m = String(texto || '').match(/https?:\/\/[^\s"'<>]+/i);
  return m ? m[0] : null;
}

function normalizarItemSebraeScf(bruto) {
  const sebrae = bruto.ZSebrae || {};
  const orgaoNome = String(sebrae.Descricao || 'SEBRAE').trim();
  const cnpj = sebrae.Cnpj ? String(sebrae.Cnpj).replace(/\D/g, '') : null;
  const numero = String(bruto.Numero || bruto.NumeroProcesso || bruto.Id || 'S/N');
  const dataPub = parseDotNetDate(bruto.DataPublicacao) || parseDotNetDate(bruto.DataCriacao) || new Date().toISOString();
  const dataAbertura = parseDotNetDate(bruto.DataAbertura);
  const ano = Number(new Date(dataPub).getUTCFullYear()) || new Date().getUTCFullYear();
  const modalidade = String(bruto.LicitacaoModalidade?.Descricao || bruto.TipoDescricao || 'Licitação SEBRAE');
  const objeto = String(bruto.Objeto || `Processo ${numero} — ${orgaoNome}`).trim();
  const objetoNormalizado = normalizarTexto(objeto);
  const urlOficial = extrairUrlDoLocal(bruto.Local)
    || (bruto.Id ? `https://scf3.sebrae.com.br/PortalCf/Licitacao/Visualizar/${bruto.Id}` : 'https://scf3.sebrae.com.br/portalcf');

  return {
    canonical_hash: gerarHashCanonico({
      cnpj_orgao: cnpj || orgaoNome,
      numero_processo: numero,
      ano,
      modalidade,
      objeto_normalizado: objetoNormalizado,
    }),
    cnpj_orgao: cnpj,
    razao_social_orgao: orgaoNome,
    esfera: 'Sistema S',
    poder: 'Paraestatal',
    uf: sebrae.Uf ? String(sebrae.Uf).toUpperCase() : null,
    municipio_ibge: null,
    municipio_nome: sebrae.Cidade || null,
    numero_processo: numero,
    ano,
    modalidade,
    objeto,
    objeto_normalizado: objetoNormalizado,
    valor_estimado: null,
    valor_sigiloso: true,
    data_publicacao: dataPub,
    data_abertura: dataAbertura,
    url_oficial: urlOficial,
    anexos: [],
    raw_payload: bruto,
  };
}

function normalizarItemSestSenat(bruto) {
  const orgaoNome = String(bruto.sNmEmpresa || 'SEST / SENAT').trim();
  const numero = String(bruto.sNrEdital || bruto.sNrProcessoDisplay || bruto.nCdProcesso || 'S/N');
  const dataPub = parseDotNetDate(bruto.tDtInicial) || new Date().toISOString();
  const dataAbertura = parseDotNetDate(bruto.tDtFinal);
  const ano = Number(new Date(dataPub).getUTCFullYear()) || new Date().getUTCFullYear();
  const modalidade = [bruto.sNmModalidade, bruto.sNmModalidadeTipo].filter(Boolean).join(' — ') || 'Licitação SEST / SENAT';
  const objeto = String(bruto.sDsObjeto || `Processo ${numero}`).trim();
  const objetoNormalizado = normalizarTexto(objeto);
  const valor = Number(bruto.dVlEstimado) > 0 ? Number(bruto.dVlEstimado) : null;

  return {
    canonical_hash: gerarHashCanonico({
      cnpj_orgao: orgaoNome,
      numero_processo: numero,
      ano,
      modalidade,
      objeto_normalizado: objetoNormalizado,
    }),
    cnpj_orgao: null,
    razao_social_orgao: orgaoNome,
    esfera: 'Sistema S',
    poder: 'Paraestatal',
    uf: null,
    municipio_ibge: null,
    municipio_nome: null,
    numero_processo: numero,
    ano,
    modalidade,
    objeto,
    objeto_normalizado: objetoNormalizado,
    valor_estimado: valor,
    valor_sigiloso: !valor,
    data_publicacao: dataPub,
    data_abertura: dataAbertura,
    url_oficial: 'https://compras.sestsenat.org.br',
    anexos: [],
    raw_payload: bruto,
  };
}

function normalizarItemSistemaS(bruto, { entidade = 'Sistema S', urlBase = '', ufPadrao = null } = {}) {
  const empresasLista = Array.isArray(bruto.empresas) ? bruto.empresas.map((e) => e.nome).filter(Boolean) : [];
  const orgaoNome = empresasLista.length > 0 ? empresasLista.join(' / ') : (bruto.orgao || entidade);
  const titulo = String(bruto.titulo || '').trim();
  const objetoTexto = String(bruto.objeto || titulo).trim();
  const objetoCompleto = titulo && !objetoTexto.includes(titulo) ? `${titulo} — ${objetoTexto}` : objetoTexto;
  const objetoNormalizado = normalizarTexto(objetoCompleto);
  const numero = String(bruto.numero || bruto.codigo || bruto.id || 'S/N');
  const ano = Number(bruto.ano || new Date().getUTCFullYear());
  const modalidade = String(bruto.modalidade || 'Chamamento Público / Sistema S');

  const anexos = Array.isArray(bruto.documentos)
    ? bruto.documentos
        .filter((d) => d && d.arquivo)
        .map((d) => ({
          nome_arquivo: String(d.descricao || d.tipo || 'documento.pdf'),
          tipo_documento: String(d.tipo || 'outro').toLowerCase().includes('edital') ? 'edital' : 'outro',
          url_origem: String(d.arquivo),
        }))
    : [];

  return {
    canonical_hash: gerarHashCanonico({
      cnpj_orgao: bruto.cnpj || orgaoNome,
      numero_processo: numero,
      ano,
      modalidade,
      objeto_normalizado: objetoNormalizado,
    }),
    cnpj_orgao: bruto.cnpj || null,
    razao_social_orgao: String(orgaoNome),
    esfera: 'Sistema S',
    poder: 'Paraestatal',
    uf: bruto.uf ? String(bruto.uf).toUpperCase() : ufPadrao,
    municipio_ibge: null,
    municipio_nome: bruto.municipio || null,
    numero_processo: numero,
    ano,
    modalidade,
    objeto: objetoCompleto,
    objeto_normalizado: objetoNormalizado,
    valor_estimado: bruto.valor ? Number(bruto.valor) : null,
    valor_sigiloso: !bruto.valor,
    data_publicacao: bruto.data_publicacao || new Date().toISOString(),
    data_abertura: bruto.data_abertura || null,
    url_oficial: bruto.url || urlBase || 'https://www.portaldaindustria.com.br/licitacoes/',
    anexos,
    raw_payload: bruto,
  };
}

class ConectorSistemaS {
  /**
   * Coleta licitações abertas da API JSON oficial do Portal da Indústria (SESI / SENAI / IEL).
   */
  async coletarPortalIndustriaApi({
    baseUrl = 'https://www.portaldaindustria.com.br/api/licitacoes/',
    entidade = 'SESI / SENAI (Portal da Indústria)',
    urlSite = 'https://www.portaldaindustria.com.br/licitacoes/',
    ufPadrao = null,
    maxPaginas = 2,
    pageSize = 15,
  } = {}) {
    const itens = [];
    for (let page = 1; page <= maxPaginas; page += 1) {
      const sep = baseUrl.includes('?') ? '&' : '?';
      const url = baseUrl.includes('page=')
        ? baseUrl
        : `${baseUrl}${sep}status=A&current=1&pageSize=${pageSize}&page=${page}`;
      const { status, data } = await getJsonIpv4(url, { timeoutMs: 45000 });
      if (status < 200 || status >= 300 || !data) {
        throw new Error(`${entidade} retornou HTTP ${status}`);
      }
      const lista = Array.isArray(data.results) ? data.results : [];
      for (const bruto of lista) {
        itens.push(normalizarItemSistemaS(bruto, {
          entidade,
          urlBase: urlSite,
          ufPadrao,
        }));
      }
      if (!data.next || lista.length === 0) break;
    }
    return { itens };
  }

  async coletarSebraeScfApi({ baseUrl = 'https://scf3.sebrae.com.br/PortalCf/Home/GetLicitacoesGrid' } = {}) {
    const endpoint = String(baseUrl).includes('GetLicitacoesGrid')
      ? baseUrl
      : 'https://scf3.sebrae.com.br/PortalCf/Home/GetLicitacoesGrid';
    const { status, data } = await getJsonIpv4(endpoint, { timeoutMs: 30000 });
    if (status < 200 || status >= 300 || !data || !Array.isArray(data.aaData)) {
      throw new Error(`SEBRAE SCF retornou HTTP ${status}`);
    }
    return { itens: data.aaData.map(normalizarItemSebraeScf) };
  }

  async coletarSestSenatApi({ baseUrl = 'https://compras.sestsenat.org.br/Portal/WebService/Servicos.asmx/PesquisarProcessos' } = {}) {
    const endpoint = String(baseUrl).includes('PesquisarProcessos')
      ? baseUrl
      : 'https://compras.sestsenat.org.br/Portal/WebService/Servicos.asmx/PesquisarProcessos';
    const consultas = [
      { tmpTipoMuralProcesso: 0, tmpTipoMuralVisao: 999, nCdModulo: 2319180 },
      { tmpTipoMuralProcesso: 0, tmpTipoMuralVisao: 997, nCdModulo: 2319181 },
    ];
    const itens = [];
    const vistos = new Set();
    for (const c of consultas) {
      const { status, data } = await postJsonIpv4(
        endpoint,
        {
          dtoProcesso: {
            ...c,
            nCdTipoProcesso: 0,
            dtoPaginacao: { nPaginaDe: 1, nPaginaAte: 20 },
            dtoIdioma: {},
          },
        },
        { timeoutMs: 30000 }
      );
      if (status < 200 || status >= 300 || !data || !Array.isArray(data.d)) {
        throw new Error(`SEST / SENAT retornou HTTP ${status}`);
      }
      for (const bruto of data.d) {
        const norm = normalizarItemSestSenat(bruto);
        if (!vistos.has(norm.canonical_hash)) {
          vistos.add(norm.canonical_hash);
          itens.push(norm);
        }
      }
    }
    return { itens };
  }

  /**
   * Roteia para API JSON oficial quando disponível ou scraper Playwright.
   */
  async coletarPortal({ url, entidade = 'Sistema S', maxItens = 50 }) {
    const alvo = String(url || '');
    if (alvo.includes('portaldaindustria.com.br')) {
      return this.coletarPortalIndustriaApi({ pageSize: Math.min(50, maxItens), maxPaginas: 2 });
    }
    const portalDireto = PORTAIS_INDUSTRIA_API.find((p) => p.match.some((m) => alvo.includes(m)));
    if (portalDireto) {
      return this.coletarPortalIndustriaApi({
        baseUrl: portalDireto.baseUrl,
        entidade: portalDireto.entidade,
        urlSite: portalDireto.urlSite,
        ufPadrao: portalDireto.ufPadrao,
        pageSize: 30,
        maxPaginas: 2,
      });
    }
    if (alvo.includes('scf3.sebrae.com.br')) {
      return this.coletarSebraeScfApi();
    }
    if (alvo.includes('compras.sestsenat.org.br')) {
      return this.coletarSestSenatApi();
    }

    const { chromium } = require('playwright');
    const browser = await chromium.launch({ headless: true });
    try {
      // Identificação de navegador comum em português: alguns portais recusam acessos que se
      // apresentam como robô ("IAHub-Licita/1.0"), mesmo sendo página pública de licitação.
      const page = await browser.newPage({
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
        locale: 'pt-BR',
        extraHTTPHeaders: { 'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.6' },
      });
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });

      const temCaptcha = await page.evaluate(() => {
        const txt = document.body?.innerText?.toLowerCase() || '';
        return txt.includes('captcha') || Boolean(document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"]'));
      });
      if (temCaptcha) {
        throw new Error('Portal apresentou verificação anti-bot/CAPTCHA; marcado para revisão manual.');
      }

      const brutos = await page.evaluate((limite) => {
        const cards = Array.from(document.querySelectorAll('article, .licitacao-item, .card-licitacao, tr'));
        const saida = [];
        for (const el of cards) {
          if (saida.length >= limite) break;
          const texto = (el.innerText || '').replace(/\s+/g, ' ').trim();
          if (texto.length < 30) continue;
          const link = el.querySelector('a')?.href || '';
          saida.push({ objeto: texto.slice(0, 400), url: link });
        }
        return saida;
      }, maxItens);

      return {
        itens: brutos.map((b) => normalizarItemSistemaS(b, { entidade, urlBase: url })),
      };
    } finally {
      await browser.close();
    }
  }
}

module.exports = {
  normalizarItemSistemaS,
  normalizarItemSebraeScf,
  normalizarItemSestSenat,
  parseDotNetDate,
  ConectorSistemaS,
};
