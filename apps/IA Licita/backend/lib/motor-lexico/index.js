'use strict';

// J2A Consultoria — Biblioteca pura do Motor de Regras Léxicas (Estágio 1, custo zero de IA).

/**
 * Remove acentos, converte para minúsculas e normaliza espaços.
 * @param {string} texto
 * @returns {string}
 */
function normalizarTexto(texto) {
  if (!texto || typeof texto !== 'string') return '';
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function escaparRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Verifica se um termo (texto simples ou /regex/) casa com o texto normalizado.
 * Suporta alternativas com "|" fora de regex (ex.: "protheus|advpl").
 */
function termoCasa(textoNorm, termoBruto) {
  if (!termoBruto || typeof termoBruto !== 'string') return false;
  const limpo = termoBruto.trim();
  if (!limpo) return false;

  if (limpo.startsWith('/') && limpo.lastIndexOf('/') > 0) {
    const ultimo = limpo.lastIndexOf('/');
    const padrao = limpo.slice(1, ultimo);
    const flags = limpo.slice(ultimo + 1).replace(/[^gimsuy]/g, '');
    if (padrao.length > 200) return false;
    try {
      const rx = new RegExp(padrao, flags.includes('i') ? flags : `${flags}i`);
      return rx.test(textoNorm);
    } catch {
      return false;
    }
  }

  const partes = limpo.split('|').map(normalizarTexto).filter(Boolean);
  return partes.some((parte) => {
    const rx = new RegExp(`(^|[^a-z0-9])${escaparRegex(parte)}($|[^a-z0-9])`, 'i');
    return rx.test(textoNorm) || (parte.includes(' ') && textoNorm.includes(parte));
  });
}

function verificarGeografia(edital, perfil) {
  if (perfil.abrangencia_nacional !== false) return true;
  const ufs = Array.isArray(perfil.ufs) ? perfil.ufs.map((u) => String(u).toUpperCase()) : [];
  const municipios = Array.isArray(perfil.municipios_ibge) ? perfil.municipios_ibge.map(String) : [];

  if (ufs.length === 0 && municipios.length === 0) return true;

  const ufEdital = edital.uf ? String(edital.uf).toUpperCase() : '';
  const munEdital = edital.municipio_ibge ? String(edital.municipio_ibge) : '';

  if (municipios.length > 0 && munEdital && municipios.includes(munEdital)) return true;
  if (ufs.length > 0 && ufEdital && ufs.includes(ufEdital)) return true;
  return false;
}

function verificarValor(edital, perfil) {
  if (edital.valor_sigiloso || edital.valor_estimado === null || edital.valor_estimado === undefined) {
    return perfil.aceitar_valor_sigiloso !== false;
  }
  const valor = Number(edital.valor_estimado);
  if (!Number.isFinite(valor)) return perfil.aceitar_valor_sigiloso !== false;
  if (perfil.valor_minimo !== null && perfil.valor_minimo !== undefined && valor < Number(perfil.valor_minimo)) {
    return false;
  }
  if (perfil.valor_maximo !== null && perfil.valor_maximo !== undefined && valor > Number(perfil.valor_maximo)) {
    return false;
  }
  return true;
}

function verificarPrazo(edital, perfil, agora) {
  const minHoras = Number(perfil.prazo_minimo_horas || 0);
  if (minHoras <= 0 || !edital.data_abertura) return true;
  const aberturaMs = new Date(edital.data_abertura).getTime();
  if (!Number.isFinite(aberturaMs)) return true;
  const diffHoras = (aberturaMs - agora.getTime()) / (1000 * 60 * 60);
  return diffHoras >= minHoras;
}

/**
 * Avalia um edital normalizado contra um perfil de captação configurável.
 * @param {object} edital
 * @param {object} perfil
 * @param {{ agora?: Date }} [opcoes]
 * @returns {{ aprovado: boolean, lexical_score: number, matched_terms: string[], motivo_descarte: string | null }}
 */
function avaliarPerfil(edital, perfil, { agora = new Date() } = {}) {
  if (!perfil || perfil.ativo === false) {
    return { aprovado: false, lexical_score: 0, matched_terms: [], motivo_descarte: 'perfil_inativo' };
  }

  if (!verificarGeografia(edital, perfil)) {
    return { aprovado: false, lexical_score: 0, matched_terms: [], motivo_descarte: 'fora_da_abrangencia_geografica' };
  }

  const modalidades = Array.isArray(perfil.modalidades) ? perfil.modalidades.map(normalizarTexto).filter(Boolean) : [];
  if (modalidades.length > 0) {
    const modEdital = normalizarTexto(edital.modalidade || '');
    if (!modalidades.some((m) => modEdital.includes(m))) {
      return { aprovado: false, lexical_score: 0, matched_terms: [], motivo_descarte: 'modalidade_nao_aderente' };
    }
  }

  if (!verificarValor(edital, perfil)) {
    return { aprovado: false, lexical_score: 0, matched_terms: [], motivo_descarte: 'fora_da_faixa_de_valor' };
  }

  if (!verificarPrazo(edital, perfil, agora)) {
    return { aprovado: false, lexical_score: 0, matched_terms: [], motivo_descarte: 'prazo_insuficiente' };
  }

  const regras = perfil.regras_lexicas || {};
  const textoAlvo = normalizarTexto(`${edital.objeto || ''} ${edital.razao_social_orgao || ''}`);
  const exclusoes = Array.isArray(regras.exclusoes) ? regras.exclusoes : [];

  for (const exc of exclusoes) {
    if (termoCasa(textoAlvo, exc)) {
      return {
        aprovado: false,
        lexical_score: 0,
        matched_terms: [],
        motivo_descarte: `termo_exclusao:${exc}`,
      };
    }
  }

  const obrigatorios = Array.isArray(regras.obrigatorios) ? regras.obrigatorios : [];
  const matched = [];
  let score = 0;

  for (const obg of obrigatorios) {
    if (!termoCasa(textoAlvo, obg)) {
      return {
        aprovado: false,
        lexical_score: 0,
        matched_terms: [],
        motivo_descarte: `ausencia_termo_obrigatorio:${obg}`,
      };
    }
    matched.push(obg);
    score += 10;
  }

  const desejaveis = Array.isArray(regras.desejaveis) ? regras.desejaveis : [];
  for (const item of desejaveis) {
    const termo = typeof item === 'string' ? item : item?.termo;
    const peso = typeof item === 'object' && item !== null ? Number(item.peso || 5) : 5;
    if (termo && termoCasa(textoAlvo, termo)) {
      matched.push(termo);
      score += Math.max(1, Math.min(10, peso));
    }
  }

  const scoreMinimo = Number(regras.score_minimo_ia ?? 10);
  if (score < scoreMinimo) {
    return {
      aprovado: false,
      lexical_score: score,
      matched_terms: matched,
      motivo_descarte: 'score_lexico_insuficiente',
    };
  }

  return {
    aprovado: true,
    lexical_score: score,
    matched_terms: [...new Set(matched)],
    motivo_descarte: null,
  };
}

module.exports = { normalizarTexto, termoCasa, avaliarPerfil };
