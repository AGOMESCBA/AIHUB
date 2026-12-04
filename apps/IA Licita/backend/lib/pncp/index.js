'use strict';

// J2A Consultoria — Conector oficial do PNCP (Portal Nacional de Contratações Públicas) e normalização canônica.

const crypto = require('crypto');
const { normalizarTexto } = require('../motor-lexico');
const { getJsonIpv4 } = require('../http-ipv4');

const PNCP_BASE_PADRAO = 'https://pncp.gov.br/api/consulta/v1';

/**
 * Gera hash SHA-256 canônico para deduplicação rigorosa entre fontes.
 */
function gerarHashCanonico({ cnpj_orgao, numero_processo, ano, modalidade, objeto_normalizado }) {
  const chave = [
    String(cnpj_orgao || '').replace(/\D/g, ''),
    String(numero_processo || '').trim().toUpperCase(),
    String(ano || ''),
    normalizarTexto(modalidade || ''),
    String(objeto_normalizado || '').slice(0, 300),
  ].join('|');
  return crypto.createHash('sha256').update(chave).digest('hex');
}

function formatarDataPncp(data) {
  const d = data instanceof Date ? data : new Date(data);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}${mm}${dd}`;
}

/**
 * Converte um registro bruto da API do PNCP para o schema canônico de `tenders`.
 * @param {object} item
 * @returns {object}
 */
function normalizarContratacaoPncp(item) {
  const orgao = item.orgaoEntidade || {};
  const unidade = item.unidadeOrgao || {};
  const cnpj = String(orgao.cnpj || item.cnpjOrgao || '').replace(/\D/g, '');
  const ano = Number(item.anoCompra || item.ano || new Date().getUTCFullYear());
  const numero = String(item.numeroCompra || item.sequencialCompra || item.numeroControlePNCP || '');
  const modalidade = String(item.modalidadeNome || item.modalidade || '');
  const objeto = String(item.objetoCompra || item.objeto || '').trim();
  const objetoNormalizado = normalizarTexto(objeto);
  const valor = item.valorTotalEstimado !== undefined && item.valorTotalEstimado !== null
    ? Number(item.valorTotalEstimado)
    : null;

  const seq = item.sequencialCompra;
  const urlOficial = item.linkSistemaOrigem
    || (cnpj && seq ? `https://pncp.gov.br/app/editais/${cnpj}/${ano}/${seq}` : null);

  return {
    canonical_hash: gerarHashCanonico({
      cnpj_orgao: cnpj,
      numero_processo: numero,
      ano,
      modalidade,
      objeto_normalizado: objetoNormalizado,
    }),
    cnpj_orgao: cnpj,
    razao_social_orgao: String(orgao.razaoSocial || 'Órgão Público'),
    esfera: orgao.esferaId || null,
    poder: orgao.poderId || null,
    uf: unidade.ufSigla || null,
    municipio_ibge: unidade.codigoIbge ? String(unidade.codigoIbge) : null,
    municipio_nome: unidade.municipioNome || null,
    numero_processo: numero,
    ano,
    modalidade,
    objeto,
    objeto_normalizado: objetoNormalizado,
    valor_estimado: Number.isFinite(valor) ? valor : null,
    valor_sigiloso: Boolean(item.orcamentoSigiloso || valor === null),
    data_publicacao: item.dataPublicacaoPncp || item.dataInclusao || null,
    data_abertura: item.dataAberturaProposta || item.dataEncerramentoProposta || null,
    url_oficial: urlOficial,
    raw_payload: item,
  };
}

/**
 * Compara um edital já salvo com uma nova leitura para detectar retificação/adiamento.
 */
function detectarRetificacao(atual, novo) {
  if (!atual || !novo) return { retificado: false, alteracoes: [] };
  const alteracoes = [];
  if (String(atual.data_abertura || '') !== String(novo.data_abertura || '')) alteracoes.push('data_abertura');
  if (Number(atual.valor_estimado || 0) !== Number(novo.valor_estimado || 0)) alteracoes.push('valor_estimado');
  if (String(atual.objeto_normalizado || '') !== String(novo.objeto_normalizado || '')) alteracoes.push('objeto');
  return { retificado: alteracoes.length > 0, alteracoes };
}

class ConectorPncp {
  constructor({ baseUrl = PNCP_BASE_PADRAO, fetchFn = null } = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.fetchFn = fetchFn;
  }

  /**
   * Coleta contratações publicadas no PNCP no intervalo de datas informado.
   */
  async coletarIncremental({
    dataInicial,
    dataFinal,
    codigoModalidadeContratacao = 6,
    tamanhoPagina = 50,
    maxPaginas = 10,
    uf = null,
  }) {
    const dtIni = formatarDataPncp(dataInicial);
    const dtFim = formatarDataPncp(dataFinal);
    const itens = [];
    let pagina = 1;
    let totalPaginas = 1;

    while (pagina <= totalPaginas && pagina <= maxPaginas) {
      const qs = new URLSearchParams({
        dataInicial: dtIni,
        dataFinal: dtFim,
        codigoModalidadeContratacao: String(codigoModalidadeContratacao),
        pagina: String(pagina),
        tamanhoPagina: String(tamanhoPagina),
      });
      if (uf) qs.set('uf', String(uf).toUpperCase());

      const url = `${this.baseUrl}/contratacoes/publicacao?${qs.toString()}`;
      let status;
      let dados;

      if (this.fetchFn) {
        const resp = await this.fetchFn(url, {
          headers: { Accept: 'application/json', 'User-Agent': 'IAHub-Licita/1.0' },
          signal: AbortSignal.timeout(45000),
        });
        status = resp.status;
        if (status === 204) break;
        if (!resp.ok) throw new Error(`PNCP retornou HTTP ${status} na página ${pagina}`);
        dados = await resp.json();
      } else {
        const resp = await getJsonIpv4(url, { timeoutMs: 45000 });
        status = resp.status;
        if (status === 204) break;
        if (status < 200 || status >= 300) throw new Error(`PNCP retornou HTTP ${status} na página ${pagina}`);
        dados = resp.data;
      }

      const lista = Array.isArray(dados?.data) ? dados.data : [];
      for (const bruto of lista) {
        itens.push(normalizarContratacaoPncp(bruto));
      }

      totalPaginas = Number(dados.totalPaginas || 1);
      if (lista.length === 0) break;
      pagina += 1;
    }

    return { itens, paginas_lidas: pagina - 1 };
  }
}

async function buscarArquivosPncp({ cnpj, ano, sequencial, urlOficial } = {}) {
  let docCnpj = cnpj ? String(cnpj).replace(/\D/g, '') : '';
  let docAno = ano;
  let docSeq = sequencial;

  if ((!docCnpj || !docAno || !docSeq) && urlOficial) {
    const m = String(urlOficial).match(/pncp\.gov\.br\/app\/editais\/(\d{14})\/(\d{4})\/(\d+)/i);
    if (m) {
      docCnpj = docCnpj || m[1];
      docAno = docAno || m[2];
      docSeq = docSeq || m[3];
    }
  }
  if (!docCnpj || !docAno || !docSeq) return [];

  const endpoint = `https://pncp.gov.br/api/pncp/v1/orgaos/${docCnpj}/compras/${docAno}/${docSeq}/arquivos`;
  const { status, data } = await getJsonIpv4(endpoint, { timeoutMs: 12000 });
  if (status < 200 || status >= 300 || !Array.isArray(data)) return [];

  return data
    .filter((a) => a && a.statusAtivo !== false && (a.url || a.uri))
    .map((a) => {
      const nome = String(a.titulo || a.tipoDocumentoNome || `Documento ${a.sequencialDocumento || ''}`).trim();
      const tipo = String(a.tipoDocumentoNome || '').toLowerCase().includes('edital') ? 'edital' : 'outro';
      return {
        nome_arquivo: nome,
        tipo_documento: tipo,
        url_origem: String(a.url || a.uri),
      };
    });
}

async function buscarItensPncp({ cnpj, ano, sequencial, urlOficial } = {}) {
  let docCnpj = cnpj ? String(cnpj).replace(/\D/g, '') : '';
  let docAno = ano;
  let docSeq = sequencial;

  if ((!docCnpj || !docAno || !docSeq) && urlOficial) {
    const m = String(urlOficial).match(/pncp\.gov\.br\/app\/editais\/(\d{14})\/(\d{4})\/(\d+)/i);
    if (m) {
      docCnpj = docCnpj || m[1];
      docAno = docAno || m[2];
      docSeq = docSeq || m[3];
    }
  }
  if (!docCnpj || !docAno || !docSeq) return [];

  const endpoint = `https://pncp.gov.br/api/pncp/v1/orgaos/${docCnpj}/compras/${docAno}/${docSeq}/itens`;
  const { status, data } = await getJsonIpv4(endpoint, { timeoutMs: 12000 });
  if (status < 200 || status >= 300 || !Array.isArray(data)) return [];

  return data.map((it) => ({
    numero: it.numeroItem ?? it.numero ?? null,
    descricao: String(it.descricao || '').trim(),
    tipo: it.materialOuServicoNome || it.materialOuServico || '—',
    quantidade: it.quantidade ?? null,
    unidade: it.unidadeMedida || 'UN',
    valor_unitario: it.valorUnitarioEstimado ?? null,
    valor_total: it.valorTotal ?? null,
  }));
}

module.exports = {
  PNCP_BASE_PADRAO,
  gerarHashCanonico,
  formatarDataPncp,
  normalizarContratacaoPncp,
  detectarRetificacao,
  buscarArquivosPncp,
  buscarItensPncp,
  ConectorPncp,
};
