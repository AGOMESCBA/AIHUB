'use strict';

// J2A Consultoria — Auto-descoberta de portais de licitação (identifica API JSON, scraper ou CAPTCHA).

const { validarUrlDownload } = require('./seguranca-download');

const PLATAFORMAS_CONHECIDAS = [
  {
    match: /pncp\.gov\.br/i,
    codigo: 'pncp_custom',
    nome: 'PNCP — Portal Nacional de Contratações Públicas',
    tipo: 'api',
    segmento: 'Governo / Público',
    entidade: 'Governo / Público',
    regiao: 'Nacional',
    uf: 'BR',
    url_sugerida: 'https://pncp.gov.br/api/consulta/v1',
    descricao: 'API oficial unificada do PNCP (Lei 14.133/2021).',
  },
  {
    match: /dadosabertos\.compras\.gov\.br/i,
    codigo: 'compras_gov_custom',
    nome: 'Compras.gov.br — Dados Abertos',
    tipo: 'api',
    segmento: 'Governo / Público',
    entidade: 'Governo / Público',
    regiao: 'Nacional',
    uf: 'BR',
    url_sugerida: 'https://dadosabertos.compras.gov.br',
    descricao: 'API oficial de Dados Abertos do Governo Federal.',
  },
  {
    match: /scf3\.sebrae\.com\.br/i,
    codigo: 'sebrae_scf_custom',
    nome: 'SEBRAE — Sistema Canal do Fornecedor (SCF)',
    tipo: 'api',
    segmento: 'Sistema S',
    entidade: 'Sistema S — Serviços',
    regiao: 'Nacional',
    uf: 'BR',
    url_sugerida: 'https://scf3.sebrae.com.br/PortalCf/Home/GetLicitacoesGrid',
    descricao: 'API JSON direta do Canal do Fornecedor do SEBRAE.',
  },
  {
    match: /compras\.sestsenat\.org\.br/i,
    codigo: 'sest_senat_custom',
    nome: 'SEST / SENAT — Portal de Compras',
    tipo: 'api',
    segmento: 'Sistema S',
    entidade: 'Sistema S — Serviços',
    regiao: 'Nacional',
    uf: 'BR',
    url_sugerida: 'https://compras.sestsenat.org.br',
    descricao: 'API JSON direta do portal de compras do SEST/SENAT.',
  },
  {
    match: /queridodiario\.ok\.org\.br/i,
    codigo: 'querido_diario_custom',
    nome: 'Querido Diário — Diários Oficiais',
    tipo: 'api',
    segmento: 'Governo / Público',
    entidade: 'Governo / Diários',
    regiao: 'Nacional',
    uf: 'BR',
    url_sugerida: 'https://queridodiario.ok.org.br/api',
    descricao: 'API aberta de Diários Oficiais Municipais (OKBR).',
  },
  {
    match: /fieam\.(com|org)\.br/i,
    codigo: 'sistema_s_fieam_am',
    nome: 'FIEAM — SESI / SENAI / IEL Amazonas',
    tipo: 'api',
    segmento: 'Sistema S',
    entidade: 'Sistema S — Indústria',
    regiao: 'Norte',
    uf: 'AM',
    url_sugerida: 'https://licitacoes.fieam.com.br/api/licitacoes/',
    descricao: 'API JSON direta das licitações da FIEAM / SESI / SENAI / IEL Amazonas.',
  },
  {
    match: /sistemafibra\.org\.br/i,
    codigo: 'sistema_s_fibra_df',
    nome: 'FIBRA — SESI / SENAI / IEL Distrito Federal',
    tipo: 'api',
    segmento: 'Sistema S',
    entidade: 'Sistema S — Indústria',
    regiao: 'Centro-Oeste',
    uf: 'DF',
    url_sugerida: 'https://licitacoes.sistemafibra.org.br/api/licitacoes/',
    descricao: 'API JSON direta das licitações da FIBRA / SESI / SENAI / IEL Distrito Federal.',
  },
  {
    match: /bnccompras\.com/i,
    codigo: 'bnc_mural',
    nome: 'Portal BNC — Bolsa Nacional de Compras',
    tipo: 'scraper',
    segmento: 'Governo / Público',
    entidade: 'Governo / Público',
    regiao: 'Nacional',
    uf: 'BR',
    url_sugerida: 'https://bnccompras.com/Process/ProcessSearchPublic?param1=0',
    possui_captcha: true,
    aviso: 'Este portal utiliza verificação anti-robô (reCAPTCHA) na busca pública. Os editais de órgãos do BNC pela Lei 14.133 também são publicados automaticamente no PNCP.',
    descricao: 'Mural público do Portal BNC (protegido por reCAPTCHA).',
  },
];

const REGIAO_POR_UF = {
  AC: 'Norte', AM: 'Norte', AP: 'Norte', PA: 'Norte', RO: 'Norte', RR: 'Norte', TO: 'Norte',
  DF: 'Centro-Oeste', GO: 'Centro-Oeste', MS: 'Centro-Oeste', MT: 'Centro-Oeste',
  AL: 'Nordeste', BA: 'Nordeste', CE: 'Nordeste', MA: 'Nordeste', PB: 'Nordeste', PE: 'Nordeste', PI: 'Nordeste', RN: 'Nordeste', SE: 'Nordeste',
  ES: 'Sudeste', MG: 'Sudeste', RJ: 'Sudeste', SP: 'Sudeste',
  PR: 'Sul', RS: 'Sul', SC: 'Sul',
};

function inferirUfPorHost(hostname) {
  const m = String(hostname || '').toLowerCase().match(/\.([a-z]{2})\.gov\.br$/);
  if (m && REGIAO_POR_UF[m[1].toUpperCase()]) {
    const uf = m[1].toUpperCase();
    return { uf, regiao: REGIAO_POR_UF[uf] };
  }
  return { uf: 'BR', regiao: 'Nacional' };
}

function gerarCodigoPorHost(hostname) {
  return String(hostname || 'portal')
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'portal_custom';
}

function inferirClassificacao(texto) {
  const t = String(texto || '').toLowerCase();
  if (/sesi|senai|fie[a-z]{1,2}|industria|iel/.test(t)) {
    return { segmento: 'Sistema S', entidade: 'Sistema S — Indústria' };
  }
  if (/sesc|senac|fecomercio/.test(t)) {
    return { segmento: 'Sistema S', entidade: 'Sistema S — Comércio' };
  }
  if (/sebrae|senar|sest|senat|sescoop/.test(t)) {
    return { segmento: 'Sistema S', entidade: 'Sistema S — Serviços' };
  }
  return { segmento: 'Governo / Público', entidade: 'Governo / Público' };
}

async function descobrirPortal(urlEntrada, { usarBrowser = true } = {}) {
  const urlValidada = await validarUrlDownload(urlEntrada);
  const parsed = new URL(urlValidada);

  const conhecida = PLATAFORMAS_CONHECIDAS.find((p) => p.match.test(urlValidada));
  if (conhecida) {
    return {
      ...conhecida,
      api_descoberta: conhecida.tipo === 'api' ? conhecida.url_sugerida : null,
      possui_captcha: Boolean(conhecida.possui_captcha),
      aviso: conhecida.aviso || `Plataforma conhecida identificada (${conhecida.nome}).`,
    };
  }

  const { uf, regiao } = inferirUfPorHost(parsed.hostname);
  const { segmento, entidade } = inferirClassificacao(urlValidada);
  let titulo = parsed.hostname.replace(/^www\./i, '');
  let possuiCaptcha = false;
  let apiDescoberta = null;
  let itensEncontrados = 0;

  if (usarBrowser) {
    let browser = null;
    try {
      const { chromium } = require('playwright');
      browser = await chromium.launch({ headless: true });
      const page = await browser.newPage({ userAgent: 'IAHub-Licita/1.0' });
      const candidatasJson = [];

      page.on('response', async (res) => {
        try {
          const ct = res.headers()['content-type'] || '';
          const rt = res.request().resourceType();
          if ((rt === 'xhr' || rt === 'fetch' || ct.includes('json')) && res.status() >= 200 && res.status() < 300) {
            const txt = await res.text();
            if (txt.length > 50 && txt.length < 2_000_000) {
              const json = JSON.parse(txt);
              const arr = Array.isArray(json)
                ? json
                : (json.results || json.aaData || json.data || json.items || json.resultado || json.d || null);
              if (Array.isArray(arr) && arr.length > 0 && typeof arr[0] === 'object') {
                candidatasJson.push({ url: res.url(), metodo: res.request().method(), qtd: arr.length });
              }
            }
          }
        } catch (_) {}
      });

      await page.goto(urlValidada, { waitUntil: 'networkidle', timeout: 18000 }).catch(() => {});
      const info = await page.evaluate(() => {
        const html = document.documentElement?.innerHTML?.toLowerCase() || '';
        const temCaptcha = html.includes('recaptcha') || html.includes('hcaptcha') || html.includes('turnstile');
        const qtdLinhas = document.querySelectorAll('table tbody tr, article, .licitacao-item').length;
        return { title: (document.title || '').trim(), temCaptcha, qtdLinhas };
      });

      if (info.title) titulo = info.title.slice(0, 120);
      possuiCaptcha = info.temCaptcha;
      itensEncontrados = info.qtdLinhas;
      if (candidatasJson.length > 0) {
        candidatasJson.sort((a, b) => b.qtd - a.qtd);
        apiDescoberta = candidatasJson[0].url;
      }
    } catch (_) {
      // Fallback caso Playwright não esteja disponível neste ambiente
    } finally {
      if (browser) await browser.close().catch(() => {});
    }
  }

  const tipo = apiDescoberta ? 'api' : 'scraper';
  const aviso = possuiCaptcha
    ? 'Atenção: este portal apresenta verificação anti-robô (CAPTCHA) e não pode ser coletado automaticamente.'
    : (apiDescoberta
      ? `API JSON detectada automaticamente (${apiDescoberta}).`
      : `Portal HTML analisado (${itensEncontrados} bloco(s)/linha(s) encontrado(s)). Sugerido modo Scraper.`);

  return {
    codigo: gerarCodigoPorHost(parsed.hostname),
    nome: titulo,
    tipo,
    segmento,
    entidade,
    regiao,
    uf,
    url_sugerida: apiDescoberta || urlValidada,
    api_descoberta: apiDescoberta,
    possui_captcha: possuiCaptcha,
    aviso,
    descricao: `Fonte descoberta automaticamente a partir de ${parsed.hostname}.`,
  };
}

module.exports = {
  descobrirPortal,
  inferirUfPorHost,
  gerarCodigoPorHost,
  inferirClassificacao,
};
