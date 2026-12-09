'use strict';

const aiConfig = require('./ai-config-service');
const aiProvider = require('./ai-provider-client');
const safeFetch = require('./safe-web-fetch-service');
const technicalResearch = require('./technical-research-service');

function chaveFonte(valor) {
  try {
    const u = new URL(valor);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    u.hash = '';
    u.pathname = u.pathname.replace(/\/+$/, '') || '/';
    return u.href;
  } catch (_) {
    return null;
  }
}

function pareceArtigoUnico(valor) {
  try {
    const u = new URL(valor);
    const caminho = u.pathname.toLowerCase();
    if (/\/hc\/[^/]+\/articles?\//i.test(caminho)) return true;
    if (/\/articles?\/\d+/i.test(caminho)) return true;
    if (/\/(20\d{2})\/(0[1-9]|1[0-2])\/[^/]+/i.test(caminho)) return true;
    if (/\/(noticias?|news|press-releases?|blog)\/[^/]+-[^/]+-[^/]+/i.test(caminho) && !/\/(categoria|category|tag|feed|rss)\//i.test(caminho)) return true;
    if (/(youtube\.com\/watch|youtu\.be\/|vimeo\.com\/)/i.test(u.href)) return true;
    if (/\.(pdf|zip|docx?|xlsx?)$/i.test(caminho)) return true;
    return false;
  } catch (_) {
    return true;
  }
}

function consultasPorSistema(sistema) {
  if (sistema === 'TOTVS Protheus') {
    const consultas = [
      'TOTVS Protheus portal noticias blog central atendimento sections release notes RSS',
      'site:centraldeatendimento.totvs.com/hc/pt-br/sections Protheus',
    ];
    if (!safeFetch.isTdnBloqueadoLocalmente?.()) {
      consultas.push('site:tdn.totvs.com Protheus release notes atualizacoes');
    }
    return consultas;
  }
  return [
    'SoftExpert Suite portal noticias blog release notes documentation RSS',
    'site:softexpert.com/noticias OR site:blog.softexpert.com',
    'site:documents.softexpert.com release-notes novidades',
  ];
}

function parseJsonArray(texto) {
  const m = /\[[\s\S]*\]/.exec(String(texto || ''));
  if (!m) return null;
  const parsed = JSON.parse(m[0]);
  return Array.isArray(parsed) ? parsed : null;
}

async function curarComIA(empresaId, sistema, candidatos, existentes, classificarIA) {
  if (!candidatos.length) return null;
  if (classificarIA) return classificarIA(candidatos, sistema, existentes);
  const { keys, cfg } = aiConfig.resolverKeysEOrdem(empresaId);
  if (!Object.values(keys).some(Boolean)) return null;
  const systemPrompt = [
    `Você é um especialista em fontes técnicas oficiais do sistema "${sistema}".`,
    'Avalie as URLs candidatas e retorne APENAS um array JSON válido, sem texto fora do JSON.',
    'Formato: [{"url":"...","manter":true|false,"nome":"...","descricao":"..."}].',
    'Marque manter=true SOMENTE para páginas contínuas onde novas publicações aparecem periodicamente: portais de notícias, blogs (raiz ou categoria), seções/categorias (ex: /sections/, /categories/), feeds RSS/Atom, índices de release notes ou páginas centrais de atualizações.',
    'REJEITE (manter=false) links de artigos individuais, matérias específicas, posts únicos de blog, FAQs isoladas (ex: /articles/...), vídeos ou PDFs, pois neles não serão publicadas novas notícias no futuro.',
    sistema === 'TOTVS Protheus'
      ? 'Para TOTVS Protheus, aceite APENAS fontes do ERP Protheus; descarte Datasul, RM, Fluig, páginas comerciais, vídeos, vagas ou eventos.'
      : 'Descarte páginas comerciais, eventos, webinars, vídeos ou blogs genéricos sem foco em atualizações técnicas do produto.',
    'Ordene da fonte mais oficial/útil para a menos relevante, com nome curto e descrição clara em português do Brasil.'
  ].join('\n');
  const userPrompt = JSON.stringify({
    jaCadastradas: existentes.map(f => ({ nome: f.nome, url: f.url })),
    candidatas: candidatos.map(c => ({ url: c.url, nome: c.nome, descricao: c.descricao, oficial: c.oficial })),
  });
  const resp = await aiProvider.chamarIA(keys, cfg, systemPrompt, userPrompt, [], { maxTokens: 1500, temperature: 0.1, timeoutMs: 20000, totalTimeoutMs: 35000, maxProviderRounds: 1 });
  return parseJsonArray(resp?.texto || resp);
}

async function buscar(empresaId, sistema, existentes, { pesquisar, classificarIA } = {}) {
  const consultas = consultasPorSistema(sistema);
  const resultado = pesquisar
    ? await pesquisar(consultas)
    : await technicalResearch.pesquisar(
      { aprofundamento: { consultas, rodada: 1, objetivo: `descobrir fontes oficiais de notícias para ${sistema}` } },
      { searchConfig: aiConfig.resolverConfigPesquisa(empresaId), limitePorConsulta: 10, abrirResultados: async () => [] }
    );

  if (resultado && resultado.configurado === false) {
    throw Object.assign(new Error('Configure a Pesquisa Web da empresa para buscar novas fontes.'), { status: 503 });
  }
  if (resultado?.erroBusca && !resultado.resultados?.length) {
    throw Object.assign(new Error('Não foi possível consultar a pesquisa web. Verifique a configuração e tente novamente.'), { status: 502 });
  }

  const vistas = new Set((existentes || []).map(f => chaveFonte(f.url)).filter(Boolean));
  const candidatos = [];
  for (const r of resultado?.resultados || []) {
    const url = chaveFonte(r.url);
    if (!url || vistas.has(url) || pareceArtigoUnico(url)) continue;
    vistas.add(url);
    candidatos.push({
      url,
      nome: String(r.titulo || url).slice(0, 200),
      descricao: String(r.trecho || '').slice(0, 500),
      oficial: !!r.oficial,
    });
  }
  if (!candidatos.length) return [];

  try {
    const curados = await curarComIA(empresaId, sistema, candidatos, existentes || [], classificarIA);
    if (Array.isArray(curados)) {
      const mapa = new Map(candidatos.map(c => [c.url, c]));
      const saida = [];
      for (const item of curados) {
        if (!item || item.manter !== true) continue;
        const url = chaveFonte(item.url);
        const orig = url ? mapa.get(url) : null;
        if (!orig) continue;
        mapa.delete(url);
        saida.push({
          url: orig.url,
          nome: String(item.nome || orig.nome).trim().slice(0, 200) || orig.nome,
          descricao: String(item.descricao || orig.descricao).trim().slice(0, 500),
          oficial: orig.oficial,
        });
      }
      return saida;
    }
  } catch (_) {
    // Fallback silencioso para a lista da Pesquisa Web se todas as IAs falharem.
  }

  return candidatos.sort((a, b) => Number(b.oficial) - Number(a.oficial));
}

module.exports = { chaveFonte, pareceArtigoUnico, consultasPorSistema, buscar };
