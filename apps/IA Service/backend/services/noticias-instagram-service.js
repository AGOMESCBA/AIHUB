'use strict';

const aiConfig = require('./ai-config-service');
const aiProvider = require('./ai-provider-client');
const technicalResearch = require('./technical-research-service');

const PERFIS_RESERVADOS = new Set(['p', 'reel', 'reels', 'stories', 'explore', 'accounts', 'about', 'legal', 'developer', 'direct']);
const RELEVANCIA_TECNICA = /releases?|novidade|atualiza|corre[çc][ãa]o|legisla|boletim|patch|vers[ãa]o|e-?social|tribut[áa]ri|reforma|nota\s+t[ée]cnica|funcionalidade|m[óo]dulo|integra[çc][ãa]o|seguran[çc]a|lgpd/i;
const PROPAGANDA = /(?:#?softexpertontheroad\b|#?softexpertday\b|\b(?:webinar|inscreva-se|garanta sua vaga|feira|congresso|vaga|trabalhe conosco|feliz|parab[eé]ns|sorteio|black friday|live gratuita|premia[çc][ãa]o|pr[êe]mio|awards|estivemos na sede|receber clientes|fortalecer o relacionamento|compartilhar experi[êe]ncias|conhecer de perto|nosso compromisso com a evolu[çc][ãa]o|solicite uma demonstra[çc][ãa]o|agende uma demo|fale com nossos especialistas|entre em contato conosco|case de sucesso|depoimento de cliente)\b)/i;
const TAMANHO_LOTE_IA = 8;
const LIMITE_TRECHO_IA = 700;

function ehUrlInstagram(valor) {
  try {
    const u = new URL(String(valor || ''));
    return u.protocol === 'https:' && (u.hostname === 'instagram.com' || u.hostname === 'www.instagram.com');
  } catch (_) {
    return false;
  }
}

function extrairPerfil(valor) {
  const u = new URL(valor);
  const m = /^\/([a-zA-Z0-9._]{1,60})(?:\/|$)/.exec(u.pathname);
  if (!m) throw new Error('Informe a URL de um perfil público do Instagram (ex.: https://www.instagram.com/softexpert/).');
  const perfil = m[1].toLowerCase();
  if (PERFIS_RESERVADOS.has(perfil)) throw new Error('Informe a URL do perfil do Instagram, não de uma publicação específica.');
  return perfil;
}

function consultasParaPerfil(perfil, sistema) {
  if (/protheus/i.test(sistema || '')) {
    return [
      `site:instagram.com/${perfil} (Protheus OR release OR atualização OR boletim OR "boletim técnico" OR "reforma tributária" OR legislação OR "nota técnica" OR eSocial)`,
      `site:instagram.com/${perfil}/p/ Protheus`
    ];
  }
  return [
    `site:instagram.com/${perfil} (release OR atualização OR novidade OR boletim OR "boletim técnico" OR versão OR funcionalidade OR legislação OR "reforma tributária" OR módulo)`,
    `site:instagram.com/${perfil}/p/`
  ];
}

function normalizarUrlInstagram(valor) {
  try {
    const u = new URL(valor);
    if (u.protocol !== 'https:' || (u.hostname !== 'instagram.com' && u.hostname !== 'www.instagram.com')) return null;
    u.search = '';
    u.hash = '';
    return u.href;
  } catch (_) {
    return null;
  }
}

function extrairData(texto) {
  const iso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(String(texto || ''));
  if (iso && !Number.isNaN(Date.parse(`${iso[1]}T00:00:00Z`))) return iso[1];
  const br = /\b(\d{2})\/(\d{2})\/(\d{4})\b/.exec(String(texto || ''));
  if (br) {
    const candidata = `${br[3]}-${br[2]}-${br[1]}`;
    if (!Number.isNaN(Date.parse(`${candidata}T00:00:00Z`))) return candidata;
  }
  return null;
}

function pareceEstrangeiro(texto) {
  const s = String(texto || '');
  const pt = (s.match(/[ãõçáéíóúâêôà]|\b(?:para|com|que|não|dos|das|uma|como|sobre|nova|novo|atualiza[çc][ãa]o|vers[ãa]o|boletim)\b/gi) || []).length;
  if (pt > 0) return false;
  const estr = (s.match(/\b(?:the|and|with|for|your|our|from|this|that|learn|discover|explore|join|proud|para|con|los|las|una|como|sobre|actualizaci[oó]n|descubre)\b/gi) || []).length;
  return estr >= 2;
}

function filtrarPorRegra(itens, sistema) {
  const exigirProtheus = /protheus/i.test(sistema || '');
  return itens.filter(item => {
    const texto = `${item.titulo || ''} ${item.trecho || ''}`;
    if (PROPAGANDA.test(texto)) return false;
    if (pareceEstrangeiro(texto)) return false;
    if (exigirProtheus && !/protheus/i.test(texto)) return false;
    return RELEVANCIA_TECNICA.test(texto);
  }).map(item => ({
    url: item.url,
    titulo: String(item.titulo || 'Publicação no Instagram').slice(0, 500),
    conteudo: String(item.trecho || item.titulo || 'Publicação técnica identificada no Instagram.').slice(0, 100000),
    links: Array.isArray(item.links) && item.links.length ? item.links : [{ titulo: 'Publicação original', url: item.url }],
    limitado: false,
    publicadaEm: item.publicadaEm || extrairData(`${item.titulo || ''} ${item.trecho || ''}`),
    publicadaDataHora: item.publicadaDataHora || null
  }));
}

function parseRespostaIA(texto) {
  const m = /\[[\s\S]*\]/.exec(String(texto || ''));
  if (!m) return null;
  const parsed = JSON.parse(m[0]);
  return Array.isArray(parsed) ? parsed : null;
}

async function classificarComIAPadrao(empresaId, itens, sistema) {
  const { keys, cfg } = aiConfig.resolverKeysEOrdem(empresaId);
  if (!Object.values(keys).some(Boolean)) return null;
  const exigirProtheus = /protheus/i.test(sistema || '');
  const systemPrompt = [
    `Você é um curador técnico de notícias para o sistema "${sistema}".`,
    'Analise cada publicação e retorne APENAS um array JSON válido, sem texto fora do JSON.',
    'Formato de cada item: {"url":"...","relevante":true|false,"titulo":"...","resumo":"...","data":"YYYY-MM-DD" ou null}.',
    'Marque relevante=true SOMENTE para notícias técnicas objetivas e importantes: atualizações de produto, releases, versões, boletins técnicos, correções críticas, novas funcionalidades concretas ou mudanças legais/tributárias.',
    exigirProtheus
      ? 'Para TOTVS, aceite APENAS publicações referentes ao ERP Protheus; descarte Datasul, RM, Fluig, propagandas, eventos, visitas a clientes, premiações, webinars, vagas ou posts institucionais/comerciais sem impacto técnico.'
      : 'Descarte rigorosamente propagandas, textos comerciais/de vendas (ex.: perguntas retóricas sobre dores do negócio sem anunciar atualização concreta), visitas a clientes, eventos (#OnTheRoad, #Day), marketing institucional, webinars, feiras, premiações, vagas, mensagens comemorativas ou posts genéricos sem impacto técnico.',
    'Aceite APENAS publicações escritas em português (pt-BR); descarte publicações em inglês, espanhol ou outros idiomas.',
    'Nunca invente datas: só preencha "data" (YYYY-MM-DD) se estiver explícita no título ou trecho; caso contrário use null.'
  ].join('\n');
  const avaliacoes = [];
  for (let i = 0; i < itens.length; i += TAMANHO_LOTE_IA) {
    const lote = itens.slice(i, i + TAMANHO_LOTE_IA);
    const userPrompt = JSON.stringify(lote.map(item => ({
      url: item.url,
      titulo: String(item.titulo || '').slice(0, 300),
      trecho: String(item.trecho || '').slice(0, LIMITE_TRECHO_IA)
    })));
    const resposta = await aiProvider.chamarIA(keys, cfg, systemPrompt, userPrompt, [], { maxTokens: 2000, temperature: 0.1, timeoutMs: 25000, totalTimeoutMs: 40000, maxProviderRounds: 1 });
    const parsed = parseRespostaIA(resposta?.texto || resposta);
    if (!parsed) return null;
    avaliacoes.push(...parsed);
  }
  return avaliacoes;
}

async function filtrarCandidatos(empresaId, candidatos, sistema, { classificarIA } = {}) {
  if (!candidatos.length) return { artigos: [], avisos: [] };
  const avisos = [];
  let selecionados = null;
  try {
    const avaliacoes = classificarIA
      ? await classificarIA(candidatos, sistema)
      : await classificarComIAPadrao(empresaId, candidatos, sistema);
    if (Array.isArray(avaliacoes)) {
      const exigirProtheus = /protheus/i.test(sistema || '');
      const mapa = new Map(candidatos.map(c => [c.url, c]));
      selecionados = [];
      for (const av of avaliacoes) {
        if (!av || av.relevante !== true) continue;
        const orig = mapa.get(normalizarUrlInstagram(av.url) || av.url) || mapa.get(av.url);
        if (!orig) continue;
        const titulo = String(av.titulo || orig.titulo || 'Publicação').trim().slice(0, 500);
        const conteudo = String(av.resumo || orig.trecho || orig.titulo || '').trim().slice(0, 100000);
        if (!titulo || conteudo.length < 20) continue;
        const textoOriginal = `${orig.titulo || ''} ${orig.trecho || ''}`;
        if (PROPAGANDA.test(textoOriginal) || PROPAGANDA.test(`${titulo} ${conteudo}`)) continue;
        if (pareceEstrangeiro(textoOriginal)) continue;
        if (exigirProtheus && !/protheus/i.test(`${textoOriginal} ${titulo} ${conteudo}`)) continue;
        const dataSugerida = typeof av.data === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(av.data) && !Number.isNaN(Date.parse(`${av.data}T00:00:00Z`))
          ? av.data : null;
        const data = orig.publicadaEm || dataSugerida || extrairData(`${orig.titulo} ${orig.trecho}`);
        selecionados.push({
          url: orig.url,
          titulo,
          conteudo,
          links: Array.isArray(orig.links) && orig.links.length ? orig.links : [{ titulo: 'Publicação original', url: orig.url }],
          limitado: false,
          publicadaEm: data,
          publicadaDataHora: data===orig.publicadaEm ? (orig.publicadaDataHora || null) : null
        });
      }
    }
  } catch (err) {
    avisos.push(`Filtro por IA indisponível (${err.message}); aplicado filtro por palavras-chave.`);
  }

  if (!selecionados) selecionados = filtrarPorRegra(candidatos, sistema);
  return { artigos: selecionados, avisos };
}

async function coletar(empresaId, fonte, { pesquisar, classificarIA } = {}) {
  const perfil = extrairPerfil(fonte.url);
  const consultas = consultasParaPerfil(perfil, fonte.sistema);
  const executarPesquisa = pesquisar || (async (c) => {
    const searchConfig = aiConfig.resolverConfigPesquisa(empresaId);
    return technicalResearch.pesquisar(
      { aprofundamento: { consultas: c, rodada: 1, objetivo: `coletar notícias técnicas do Instagram @${perfil}` } },
      { searchConfig, limitePorConsulta: 10, abrirResultados: async () => [] }
    );
  });
  const resultado = await executarPesquisa(consultas);
  if (resultado && resultado.configurado === false) {
    throw new Error('Configure a Pesquisa Web da empresa para coletar notícias do Instagram.');
  }
  if (resultado?.erroBusca && !resultado.resultados?.length) {
    throw new Error(`Não foi possível consultar a pesquisa web para o Instagram: ${resultado.erroBusca}`);
  }

  const vistos = new Set();
  const candidatos = [];
  for (const r of resultado?.resultados || []) {
    const url = normalizarUrlInstagram(r.url);
    if (!url || vistos.has(url)) continue;
    vistos.add(url);
    candidatos.push({ url, titulo: String(r.titulo || '').trim(), trecho: String(r.trecho || '').trim() });
  }
  return filtrarCandidatos(empresaId, candidatos, fonte.sistema, { classificarIA });
}

async function classificarPublicacoes(empresaId, candidatos, fonte, opcoes) {
  const elegiveis = candidatos.filter(item => {
    const url = new URL(item.url);
    const redeCorreta = fonte.rede_social === 'instagram'
      ? ehUrlInstagram(item.url) && /\/(?:p|reel|tv)\/[\w-]+/i.test(url.pathname)
      : /^(?:[a-z0-9-]+\.)?linkedin\.com$/i.test(url.hostname) && /^\/(?:posts\/|feed\/update\/|pulse\/)/i.test(url.pathname);
    const texto = `${item.titulo} ${item.trecho}`;
    return redeCorreta && !pareceEstrangeiro(texto) && (!/protheus/i.test(fonte.sistema) || /protheus/i.test(texto));
  });
  const tecnicas = await filtrarCandidatos(empresaId, elegiveis, fonte.sistema, opcoes);
  const porUrl = new Map(tecnicas.artigos.map(item => [item.url, item]));
  const artigos = elegiveis.map(item => {
    const tecnico = porUrl.get(item.url);
    const texto = `${item.titulo} ${item.trecho}`;
    const campanha = PROPAGANDA.test(texto) || /\b(?:campanha|case|evento|patroc[ií]nio|conheça nossas solu[çc][õo]es)\b/i.test(texto);
    const detalheTecnico = /(?:\b(?:vers[ãa]o|release)\s+\d|\bpatch\b|\b(?:boletim|nota)\s+t[eé]cnic[oa]|\b(?:fim|encerramento) (?:do|de) suporte\b|\bcorre[çc][ãa]o (?:de falha|de erro|de vulnerabilidade)|\bCVE-\d{4}-\d+)/i.test(texto);
    const assunto = campanha ? (detalheTecnico ? 'revisao' : 'marketing') : (tecnico ? 'tecnico' : 'revisao');
    if (assunto === 'tecnico') return { ...tecnico, assunto, publicadaEm: item.publicadaEm || tecnico.publicadaEm, publicadaDataHora: item.publicadaDataHora || null };
    return {
      url: item.url, assunto, titulo: item.titulo || 'Publicação', conteudo: item.trecho || item.titulo || '',
      links: item.links?.length ? item.links : [{ titulo: 'Publicação original', url: item.url }],
      limitado: false, publicadaEm: item.publicadaEm || null, publicadaDataHora: item.publicadaDataHora || null
    };
  });
  return { artigos, avisos: tecnicas.avisos };
}

module.exports = { ehUrlInstagram, extrairPerfil, consultasParaPerfil, filtrarCandidatos, classificarPublicacoes, coletar };
