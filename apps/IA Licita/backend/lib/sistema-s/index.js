'use strict';

// J2A Consultoria — Conector oficial para portais do Sistema S (Portal da Indústria via API JSON + fallback Playwright).

const { gerarHashCanonico } = require('../pncp');
const { normalizarTexto } = require('../motor-lexico');
const { getJsonIpv4 } = require('../http-ipv4');

function normalizarItemSistemaS(bruto, { entidade = 'Sistema S', urlBase = '' } = {}) {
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
    uf: bruto.uf ? String(bruto.uf).toUpperCase() : null,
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
  async coletarPortalIndustriaApi({ baseUrl = 'https://www.portaldaindustria.com.br/api/licitacoes/', maxPaginas = 2, pageSize = 15 } = {}) {
    const itens = [];
    for (let page = 1; page <= maxPaginas; page += 1) {
      const sep = baseUrl.includes('?') ? '&' : '?';
      const url = baseUrl.includes('page=')
        ? baseUrl
        : `${baseUrl}${sep}status=A&current=1&pageSize=${pageSize}&page=${page}`;
      const { status, data } = await getJsonIpv4(url, { timeoutMs: 45000 });
      if (status < 200 || status >= 300 || !data) {
        throw new Error(`Portal da Indústria retornou HTTP ${status}`);
      }
      const lista = Array.isArray(data.results) ? data.results : [];
      for (const bruto of lista) {
        itens.push(normalizarItemSistemaS(bruto, {
          entidade: 'SESI / SENAI (Portal da Indústria)',
          urlBase: 'https://www.portaldaindustria.com.br/licitacoes/',
        }));
      }
      if (!data.next || lista.length === 0) break;
    }
    return { itens };
  }

  /**
   * Roteia para API JSON oficial quando disponível (Portal da Indústria) ou scraper Playwright.
   */
  async coletarPortal({ url, entidade = 'Sistema S', maxItens = 50 }) {
    if (String(url).includes('portaldaindustria.com.br')) {
      return this.coletarPortalIndustriaApi({ pageSize: Math.min(50, maxItens), maxPaginas: 2 });
    }

    const { chromium } = require('playwright');
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ userAgent: 'IAHub-Licita/1.0 (+https://iahub.com.br)' });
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

module.exports = { normalizarItemSistemaS, ConectorSistemaS };
