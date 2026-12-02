'use strict';

// J2A Consultoria — Conector oficial da API Dados Abertos do Compras.gov.br (Lei 14.133 / PNCP).

const { gerarHashCanonico } = require('../pncp');
const { normalizarTexto } = require('../motor-lexico');
const { getJsonIpv4 } = require('../http-ipv4');

const COMPRAS_GOV_BASE_PADRAO = 'https://dadosabertos.compras.gov.br';
const MODALIDADES_PADRAO = [6, 8, 4]; // 6=Pregão Eletrônico, 8=Dispensa, 4=Concorrência

function formatarDataIso(data) {
  const d = data instanceof Date ? data : new Date(data);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function normalizarContratacaoComprasGov(item) {
  const cnpj = String(item.orgaoEntidadeCnpj || '').replace(/\D/g, '');
  const ano = Number(item.anoCompraPncp || new Date().getUTCFullYear());
  const seq = item.sequencialCompraPncp;
  const numero = String(item.numeroCompra || seq || item.numeroControlePNCP || item.idCompra || '');
  const modalidade = String(item.modalidadeNome || `Modalidade ${item.codigoModalidade || ''}`).trim();
  const objeto = String(item.objetoCompra || '').trim();
  const objetoNormalizado = normalizarTexto(objeto);
  const valor = item.valorTotalEstimado !== undefined && item.valorTotalEstimado !== null
    ? Number(item.valorTotalEstimado)
    : null;
  const urlOficial = cnpj && seq
    ? `https://pncp.gov.br/app/editais/${cnpj}/${ano}/${seq}`
    : null;

  return {
    canonical_hash: gerarHashCanonico({
      cnpj_orgao: cnpj,
      numero_processo: numero,
      ano,
      modalidade,
      objeto_normalizado: objetoNormalizado,
    }),
    cnpj_orgao: cnpj || null,
    razao_social_orgao: String(item.orgaoEntidadeRazaoSocial || 'Órgão Público (Compras.gov.br)'),
    esfera: item.orgaoEntidadeEsferaId || 'Federal',
    poder: item.orgaoEntidadePoderId || null,
    uf: item.unidadeOrgaoUfSigla || null,
    municipio_ibge: item.unidadeOrgaoCodigoIbge ? String(item.unidadeOrgaoCodigoIbge) : null,
    municipio_nome: item.unidadeOrgaoMunicipioNome || null,
    numero_processo: numero,
    ano,
    modalidade,
    objeto,
    objeto_normalizado: objetoNormalizado,
    valor_estimado: Number.isFinite(valor) ? valor : null,
    valor_sigiloso: Boolean(item.orcamentoSigilosoCodigo === 1 || valor === null),
    data_publicacao: item.dataPublicacaoPncp || item.dataInclusaoPncp || null,
    data_abertura: item.dataAberturaPropostaPncp || item.dataEncerramentoPropostaPncp || null,
    url_oficial: urlOficial,
    raw_payload: item,
  };
}

class ConectorComprasGov {
  constructor({ baseUrl = COMPRAS_GOV_BASE_PADRAO, httpGet = null } = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.httpGet = httpGet;
  }

  async _buscarJson(url) {
    if (this.httpGet) return this.httpGet(url);
    const { status, data } = await getJsonIpv4(url, { timeoutMs: 30000 });
    if (status === 204) return { resultado: [], paginasRestantes: 0 };
    if (status < 200 || status >= 300 || !data || typeof data !== 'object') {
      throw new Error(`Compras.gov.br retornou HTTP ${status}`);
    }
    return data;
  }

  async coletarIncremental({
    dataInicial,
    dataFinal,
    modalidades = MODALIDADES_PADRAO,
    tamanhoPagina = 50,
    maxPaginas = 2,
  } = {}) {
    const dtIni = formatarDataIso(dataInicial || new Date(Date.now() - 86400000));
    const dtFim = formatarDataIso(dataFinal || new Date());
    const base = this.baseUrl.includes('/modulo-contratacoes')
      ? this.baseUrl
      : `${this.baseUrl}/modulo-contratacoes/1_consultarContratacoes_PNCP_14133`;

    const itens = [];
    const vistos = new Set();

    for (const codigoModalidade of modalidades) {
      for (let pagina = 1; pagina <= maxPaginas; pagina += 1) {
        const qs = new URLSearchParams({
          pagina: String(pagina),
          tamanhoPagina: String(tamanhoPagina),
          dataPublicacaoPncpInicial: dtIni,
          dataPublicacaoPncpFinal: dtFim,
          codigoModalidade: String(codigoModalidade),
        });
        const dados = await this._buscarJson(`${base}?${qs.toString()}`);
        const lista = Array.isArray(dados?.resultado) ? dados.resultado : [];
        for (const bruto of lista) {
          const norm = normalizarContratacaoComprasGov(bruto);
          if (!vistos.has(norm.canonical_hash)) {
            vistos.add(norm.canonical_hash);
            itens.push(norm);
          }
        }
        if (!dados?.paginasRestantes || Number(dados.paginasRestantes) <= 0 || lista.length === 0) break;
      }
    }

    return { itens };
  }
}

module.exports = {
  ConectorComprasGov,
  normalizarContratacaoComprasGov,
  formatarDataIso,
};
