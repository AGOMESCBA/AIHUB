'use strict';

// J2A Consultoria — Conector da API aberta Querido Diário (Open Knowledge Brasil).

const { gerarHashCanonico } = require('../pncp');
const { normalizarTexto } = require('../motor-lexico');
const { getJsonIpv4 } = require('../http-ipv4');

class ConectorQueridoDiario {
  async coletar({ baseUrl = 'https://api.queridodiario.ok.org.br/api', querystring = 'licitação', size = 20 } = {}) {
    const url = `${baseUrl.replace(/\/+$/, '')}/gazettes?querystring=${encodeURIComponent(querystring)}&size=${size}`;
    const { status, data } = await getJsonIpv4(url, { timeoutMs: 25000 });
    if (status < 200 || status >= 300 || !data) {
      throw new Error(`Querido Diário retornou HTTP ${status}`);
    }
    const lista = Array.isArray(data.gazettes) ? data.gazettes : [];
    const itens = lista.map((g) => {
      const trecho = Array.isArray(g.excerpts) ? g.excerpts.join(' ... ') : '';
      const objeto = trecho || `Publicação Diário Oficial de ${g.territory_name || 'Município'}`;
      const objetoNorm = normalizarTexto(objeto);
      return {
        canonical_hash: gerarHashCanonico({
          cnpj_orgao: g.territory_id || g.territory_name,
          numero_processo: g.date || g.edition || 'DO',
          ano: Number(String(g.date || '').slice(0, 4)) || new Date().getUTCFullYear(),
          modalidade: 'Diário Oficial Municipal',
          objeto_normalizado: objetoNorm,
        }),
        cnpj_orgao: null,
        razao_social_orgao: `Município de ${g.territory_name || 'N/I'}`,
        esfera: 'Municipal',
        poder: 'Executivo',
        uf: g.state_code || null,
        municipio_ibge: g.territory_id ? String(g.territory_id) : null,
        municipio_nome: g.territory_name || null,
        numero_processo: String(g.edition || g.date || 'S/N'),
        ano: Number(String(g.date || '').slice(0, 4)) || new Date().getUTCFullYear(),
        modalidade: 'Diário Oficial Municipal',
        objeto,
        objeto_normalizado: objetoNorm,
        valor_estimado: null,
        valor_sigiloso: true,
        data_publicacao: g.date || null,
        data_abertura: null,
        url_oficial: g.url || null,
        raw_payload: g,
      };
    });
    return { itens };
  }
}

module.exports = { ConectorQueridoDiario };
