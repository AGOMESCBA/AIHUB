'use strict';

const aiConfig = require('./ai-config-service');
const aiProvider = require('./ai-provider-client');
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

function consultasPorSistema(sistema) {
  if (sistema === 'TOTVS Protheus') {
    return [
      'site:centraldeatendimento.totvs.com "Protheus" (atualização OR release OR "reforma tributária" OR boletim)',
      'site:totvs.com "Protheus" (legislação OR "nota técnica" OR release OR novidade)',
      '"TOTVS Protheus" (boletim OR release notes OR atualizações oficiais)',
    ];
  }
  return [
    'site:documents.softexpert.com (release OR novidade OR boletim OR versão)',
    'site:softexpert.com (release notes OR atualização OR novidades OR versão)',
    'site:documentation.softexpert.com (patch OR bulletin OR release)',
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
    'Marque manter=true SOMENTE para portais, seções, feeds ou páginas que publicam atualizações, release notes, patches, boletins técnicos ou legislação.',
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
    if (!url || vistas.has(url)) continue;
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

  return candidatos;
}

module.exports = { chaveFonte, consultasPorSistema, buscar };
