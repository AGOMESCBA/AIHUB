'use strict';

const crypto = require('crypto');
const database = require('../database');
const fontes = require('../repositories/noticias-fontes-repository');
const web = require('./safe-web-fetch-service');
const politica = require('./noticias-politica');
const instagram = require('./noticias-instagram-service');
const feed = require('./noticias-feed-service');
const social = require('./noticias-social-service');
const { extrairDataHora } = require('./noticias-data-publicacao');
const PROTHEUS_NO_TEXTO = /\b(?:no|do|ao|para(?:\s+o)?|linha|erp|sistema|ambiente)\s+(?:totvs\s+)?protheus\b|\bprotheus\s+(?:vers[ãa]o|\d{1,2}\.\d+|recebeu|passa\s+a|ter[áa])\b/i;
const OUTRA_LINHA_TOTVS = /\b(?:datasul|fluig|logix|rm)\b/i;

function limparTrackingUrl(valor) {
  try {
    const u = new URL(String(valor || '').trim());
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|mc_cid$|mc_eid$)/i.test(k)) u.searchParams.delete(k);
    }
    return u.href;
  } catch (_) {
    return String(valor || '').trim();
  }
}

function variantesUrl(valor) {
  const base = limparTrackingUrl(valor);
  try {
    const u = new URL(base);
    const sem = new URL(base);
    if (sem.pathname.length > 1) sem.pathname = sem.pathname.replace(/\/+$/, '');
    const com = new URL(sem.href);
    if (!com.pathname.endsWith('/')) com.pathname += '/';
    return [...new Set([base, sem.href, com.href])];
  } catch (_) {
    return [base, base, base];
  }
}

const LIMITE_PAGINAS = 10;
const OPCOES = { somenteIPv4: true, httpsApenas: true, maxRedirects: 3, timeoutMs: 30000, maxBytes: 20000000, contentTypes: ['text/html', 'application/xhtml+xml', 'application/rss+xml', 'application/atom+xml', 'application/xml', 'text/xml', 'application/json', 'application/feed+json'] };
const LIMITE_LOTE_BYTES = 25000000;
const RELEVANCIA = /releases?|novidade|atualiza|corre[çc][ãa]o|legisla|boletim|patch|vers[ãa]o|protheus|softexpert|e-?social|tribut[áa]ri/i;

function decodificarEntidadesHtml(texto) {
  const mapa = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    ccedil: 'ç', Ccedil: 'Ç', atilde: 'ã', Atilde: 'Ã', otilde: 'õ', Otilde: 'Õ',
    aacute: 'á', Aacute: 'Á', eacute: 'é', Eacute: 'É', iacute: 'í', Iacute: 'Í',
    oacute: 'ó', Oacute: 'Ó', uacute: 'ú', Uacute: 'Ú', acirc: 'â', Acirc: 'Â',
    ecirc: 'ê', Ecirc: 'Ê', ocirc: 'ô', Ocirc: 'Ô', agrave: 'à', Agrave: 'À',
  };
  return String(texto || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&([a-z]+);/gi, (m, k) => (mapa[k] !== undefined ? mapa[k] : m));
}

function ehPatchBulletinSoftExpert(url) {
  try {
    const u = new URL(String(url || ''));
    return u.hostname === 'documentation.softexpert.com' && /\/pb\/patchbulletin\.html$/i.test(u.pathname);
  } catch (_) {
    return false;
  }
}

function extrairPatchesSoftExpert(html, baseUrl, limite = 15) {
  const bruto = String(html || '');
  const mPt = /<section\b[^>]*data-lang=["']pt-BR["'][^>]*>([\s\S]*?)(?=<section\b[^>]*data-lang=|<\/body>|$)/i.exec(bruto);
  const mEn = !mPt && /<section\b[^>]*data-lang=["']en-GB["'][^>]*>([\s\S]*?)(?=<section\b[^>]*data-lang=|<\/body>|$)/i.exec(bruto);
  const secao = mPt ? mPt[1] : (mEn ? mEn[1] : bruto);
  const ehBr = Boolean(mPt) || !mEn;
  const baseLimpa = String(baseUrl || '').split('#')[0];

  const saida = [];
  const partes = secao.split(/<div\s+class=["']version["']\s+data-version=["']/i).slice(1);
  for (const bloco of partes) {
    if (saida.length >= limite) break;
    const mVer = /^([^"']+)["']/.exec(bloco);
    if (!mVer) continue;
    const versao = mVer[1].trim();
    const mData = /class=["']releaseDate["'][^>]*>([\s\S]*?)<\/div>/i.exec(bloco);
    let publicadaEm = null;
    let dataBr = '';
    if (mData) {
      const num = /(\d{2})\/(\d{2})\/(\d{4})/.exec(mData[1]);
      if (num) {
        const dia = ehBr ? num[1] : num[2];
        const mes = ehBr ? num[2] : num[1];
        const ano = num[3];
        const cand = `${ano}-${mes}-${dia}`;
        if (!Number.isNaN(Date.parse(`${cand}T00:00:00Z`))) {
          publicadaEm = cand;
          dataBr = `${dia}/${mes}/${ano}`;
        }
      }
    }

    const itens = [];
    const rxLinha = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let mLinha;
    while ((mLinha = rxLinha.exec(bloco))) {
      const tr = mLinha[1];
      const mDesc = /data-changedescription=["']true["'][^>]*>([\s\S]*?)<\/p>/i.exec(tr);
      if (!mDesc) continue;
      const desc = decodificarEntidadesHtml(mDesc[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
      if (!desc) continue;
      const mIssue = /data-changeissue=["']true["'][^>]*>([\s\S]*?)<\/p>/i.exec(tr);
      const issue = mIssue ? decodificarEntidadesHtml(mIssue[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim() : '';
      itens.push(issue ? `• [${issue}] ${desc}` : `• ${desc}`);
    }
    if (!itens.length) continue;

    saida.push({
      url: `${baseLimpa}?v=${encodeURIComponent(versao)}`,
      titulo: `SoftExpert Suite — Patch ${versao}${dataBr ? ` (${dataBr})` : ''}`,
      conteudo: itens.join('\n').slice(0, 100000),
      links: [{ titulo: 'Boletim de Patches SoftExpert', url: baseLimpa }],
      limitado: false,
      publicadaEm,
      publicadaDataHora: null,
      assunto: 'tecnico',
    });
  }
  return saida;
}
async function lerBlogTotvs(url, u, buscar) {
  try {
    const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const idx = await buscar('https://www.totvs.com/sitemap_index.xml', OPCOES);
    const sitemaps = [...String(idx.raw || '').matchAll(/<sitemap\b[^>]*>[\s\S]*?<loc>(https:\/\/www\.totvs\.com\/post-sitemap(\d*)\.xml)<\/loc>[\s\S]*?<lastmod>([^<]+)<\/lastmod>[\s\S]*?<\/sitemap>/gi)]
      .map(m => ({ loc: m[1], num: Number(m[2] || 0), mod: m[3] }))
      .sort((a, b) => b.mod.localeCompare(a.mod) || (b.num - a.num));
    if (!sitemaps.length) return null;
    const prefixo = u.pathname.replace(/\/+$/, '');
    const posts = [];
    for (const sm of sitemaps.slice(0, 2)) {
      let pag;
      try { pag = await buscar(sm.loc, OPCOES); } catch (_) { continue; }
      for (const m of String(pag.raw || '').matchAll(/<url\b[^>]*>[\s\S]*?<loc>(https:\/\/www\.totvs\.com\/blog\/[^<]+)<\/loc>[\s\S]*?<lastmod>([^<]+)<\/lastmod>[\s\S]*?<\/url>/gi)) {
        try {
          const pu = new URL(m[1]);
          const segs = pu.pathname.replace(/\/+$/, '').split('/').filter(Boolean);
          if (segs.length < 3) continue;
          if (prefixo !== '/blog' && !pu.pathname.toLowerCase().startsWith(prefixo.toLowerCase() + '/')) continue;
          posts.push({ url: pu.href, mod: m[2], titulo: segs[segs.length - 1].replace(/-/g, ' ') });
        } catch (_) { /* URL inválida no sitemap */ }
      }
      if (posts.length >= 30) break;
    }
    if (!posts.length) return null;
    const unicos = [];
    const vistos = new Set();
    for (const p of posts.sort((a, b) => b.mod.localeCompare(a.mod))) {
      if (vistos.has(p.url)) continue;
      vistos.add(p.url);
      unicos.push(p);
      if (unicos.length >= 30) break;
    }
    const itens = unicos.map(p => `<li><a href="${esc(p.url)}">${esc(p.titulo)}</a></li>`).join('');
    return { ...idx, finalUrl: url, indice: true, raw: `<h1>TOTVS Blog</h1><article><ul>${itens}</ul></article>` };
  } catch (_) {
    return null;
  }
}
async function lerPagina(url, buscar) {
  try {
    const uInicial = new URL(url);
    if ((uInicial.hostname === 'www.totvs.com' || uInicial.hostname === 'totvs.com') &&
        /^\/blog(?:\/|$)/i.test(uInicial.pathname) &&
        uInicial.pathname.replace(/\/+$/, '').split('/').filter(Boolean).length <= 2) {
      const blog = await lerBlogTotvs(url, uInicial, buscar);
      if (blog) return blog;
    }
  } catch (_) { /* segue para coleta padrão */ }
  try { return await buscar(url, OPCOES); }
  catch (erroOriginal) {
    const u = new URL(url);
    if (u.hostname !== 'centraldeatendimento.totvs.com') throw erroOriginal;
    const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const mArtigo = /^\/hc\/([a-z]{2}(?:-[a-z]{2})?)\/articles\/(\d+)/i.exec(u.pathname);
    if (mArtigo) {
      const api = `https://centraldeatendimento.totvs.com/api/v2/help_center/${mArtigo[1].toLowerCase()}/articles/${mArtigo[2]}.json`;
      try {
        const resposta = await buscar(api, { ...OPCOES, contentTypes: ['application/json'] });
        const artigo = JSON.parse(resposta.raw)?.article;
        if (typeof artigo?.body !== 'string' || !artigo.body.trim()) throw new Error('Artigo sem conteúdo.');
        const titulo = esc(artigo.title || '');
        const brutoData = artigo.updated_at || artigo.created_at || '';
        const data = /^\d{4}-\d{2}-\d{2}/.test(brutoData) ? brutoData.slice(0, 10) : '';
        const publicacao = extrairDataHora(artigo.created_at);
        // Preserva o dia usado pela política e só inclui o horário de publicação desse dia.
        const dataDaFonte = publicacao && publicacao.slice(0, 10) === data ? publicacao : data;
        return { ...resposta, finalUrl: url, raw: `<meta property="article:published_time" content="${dataDaFonte}"><h1>${titulo}</h1><article>${artigo.body}</article>` };
      } catch (erroApi) { throw erroApi; }
    }
    // Links antigos da Central podem omitir o idioma, como /hc/categories/204298608.
    const mColecao = /^\/hc\/(?:([a-z]{2}(?:-[a-z]{2})?)\/)?(sections|categories)\/(\d+)(?:[-/]|$)/i.exec(u.pathname);
    const mRaiz = !mColecao && /^\/(?:hc(?:\/([a-z]{2}(?:-[a-z]{2})?))?\/?)?$/i.exec(u.pathname);
    if (!mColecao && !mRaiz) throw erroOriginal;
    const locale = (mColecao?.[1] || mRaiz?.[1] || 'pt-br').toLowerCase();
    const api = mColecao
      ? `https://centraldeatendimento.totvs.com/api/v2/help_center/${locale}/${mColecao[2].toLowerCase()}/${mColecao[3]}/articles.json?per_page=100&sort_by=updated_at&sort_order=desc`
      : `https://centraldeatendimento.totvs.com/api/v2/help_center/${locale}/articles.json?per_page=100&sort_by=updated_at&sort_order=desc`;
    try {
      const resposta = await buscar(api, { ...OPCOES, contentTypes: ['application/json'] });
      const artigos = JSON.parse(resposta.raw)?.articles;
      if (!Array.isArray(artigos)) throw new Error('Lista de artigos inválida.');
      const itens = artigos.filter(a => a?.html_url && a?.title).map(a => `<li><a href="${esc(a.html_url)}">${esc(a.title)}</a></li>`).join('');
      return { ...resposta, finalUrl: url, indice: true, raw: `<h1>Central TOTVS</h1><article><ul>${itens}</ul></article>` };
    } catch (erroApi) { throw erroApi; }
  }
}
// Traduz recusas HTTP conhecidas em orientação ao usuário. Ex.: o rss.app
// responde 402 "Trial expired" quando o período de teste/plano acaba.
function explicarFalhaAcesso(err, url) {
  const m = /^HTTP (\d{3})$/.exec(String(err?.message || ''));
  if (!m) return err;
  let host = '';
  try { host = new URL(url).hostname; } catch (_) { /* mantém genérico */ }
  const status = Number(m[1]);
  let texto;
  if (status === 402) {
    texto = host === 'rss.app'
      ? 'HTTP 402 — o rss.app recusou o feed porque o período de teste ou o plano da conta expirou. Renove o plano no rss.app ou desligue a fonte'
      : `HTTP 402 — ${host || 'o provedor'} exige pagamento para liberar este conteúdo. Confira o plano contratado ou desligue a fonte`;
  } else if (status === 401 || status === 403) {
    texto = `HTTP ${status} — ${host || 'o site'} exige login ou bloqueou o acesso automático`;
  } else {
    return err;
  }
  return Object.assign(new Error(texto), { explicada: true });
}
function ehHostTdn(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'tdn.totvs.com' || host.endsWith('.tdn.totvs.com');
  } catch (_) {
    return false;
  }
}
function ehErroPermanenteNaFila(err) {
  const m = /^HTTP (\d{3})(?:\s|$)/.exec(String(err?.message || ''));
  if (!m) return false;
  const status = Number(m[1]);
  return status === 404 || status === 410;
}
function ehRecusaTdn(err, url) {
  if (!ehHostTdn(url)) return false;
  const m = /^HTTP (\d{3})(?:\s|$)/.exec(String(err?.message || ''));
  return Boolean(m && (Number(m[1]) === 401 || Number(m[1]) === 403));
}
// Página que redireciona para a tela de login (ex.: Customer Center da
// SoftExpert) nunca trará conteúdo; não adianta tentar a cada coleta.
function redirecionouParaLogin(pagina, urlPedida) {
  const final = pagina?.finalUrl;
  if (!final || (final === urlPedida && !pagina.redirects?.length)) return false;
  try {
    const u = new URL(final);
    return /(?:^|\/)(?:login|logon|signin|sign-in|entrar)(?:\/|\.|$)/i.test(u.pathname) || /(?:^|[?&])loginRequested=1(?:&|$)/i.test(u.search);
  } catch (_) {
    return false;
  }
}
function hostPermitido(origem, destino) {
  if (origem === destino) return true;
  const pertence = (host, dominios) => dominios.some(d => host === d || host.endsWith(`.${d}`));
  return [['totvs.com', 'totvs.io'], ['softexpert.com']].some(grupo => pertence(origem, grupo) && pertence(destino, grupo));
}
async function linksProtheusEstaticos(html, base, buscar) {
  const origem = new URL(base);
  if (origem.hostname !== 'protheus-release.totvs.io') return [];
  const script = /<script\b[^>]*\bsrc\s*=\s*["']([^"']*\/static\/js\/main\.[a-z0-9]+\.js)["']/i.exec(html);
  if (!script) throw new Error('Portal Protheus exige JavaScript e não foi encontrado um arquivo de referências compatível.');
  const urlScript = new URL(script[1], base);
  if (urlScript.protocol !== 'https:' || urlScript.hostname !== origem.hostname || urlScript.port || urlScript.username || urlScript.password) throw new Error('Arquivo de referências do portal Protheus não permitido.');
  const bundle = await buscar(urlScript.href, { ...OPCOES, maxBytes: 2000000, contentTypes: ['application/javascript', 'text/javascript'] });
  const urls = new Set();
  for (const m of bundle.raw.matchAll(/https:\/\/(?:tdn\.totvs\.com|centraldeatendimento\.totvs\.com)\/[a-zA-Z0-9%_./?=&+\-#]+/g)) {
    try {
      const u = new URL(m[0]); u.hash = '';
      if (!/\.(?:pdf|docx?|xlsx?|pptx?|zip|rar|7z|csv)$/i.test(u.pathname)) urls.add(u.href);
    } catch (_) { /* URL inválida no código público */ }
  }
  if (!urls.size) throw new Error('O arquivo público do portal Protheus não trouxe referências reconhecíveis.');
  return [...urls].map(url => ({ url, titulo: 'Referência oficial Protheus' }));
}

function limpar(s) {
  return String(s || '').replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(/<(nav|header|footer|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&mdash;/gi, '—').replace(/&ndash;/gi, '–')
    .replace(/\s+/g, ' ').trim();
}

function links(html, base) {
  const saida = [];
  const encontrados = new Set();
  const re = /<a\b[^>]*\bhref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a\s*>/gi;
  for (const m of String(html).matchAll(re)) {
    try {
      const u = new URL(m[2].replace(/&amp;/gi, '&'), base);
      if (u.protocol !== 'https:' || u.username || u.password || u.port) continue;
      u.hash = '';
      const titulo = limpar(m[3]).slice(0, 300);
      if (!titulo || encontrados.has(u.href) || u.href.length > 2048) continue;
      encontrados.add(u.href); saida.push({ titulo, url: u.href });
    } catch (_) { /* link inválido */ }
  }
  return saida;
}

function artigo(html, url) {
  const semScripts = String(html).replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ');
  const og = (semScripts.match(/<meta\b(?=[^>]*(?:property|name)=["']og:title["'])[^>]*\bcontent=["']([^"']*)["'][^>]*>/i) || [])[1];
  const titulo = limpar(og || (semScripts.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i) || semScripts.match(/<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/i) || [])[1]);
  const blocos = [...semScripts.matchAll(/<(article|main)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)].map(m => m[2]);
  const blocoPrincipal = blocos.sort((a, b) => limpar(b).length - limpar(a).length)[0];
  let principal = blocoPrincipal || semScripts;
  if (limpar(principal).length < 500) principal = semScripts;
  const conteudo = limpar(principal);
  const mencionaProtheus = PROTHEUS_NO_TEXTO.test(conteudo) &&
    PROTHEUS_NO_TEXTO.test(limpar((blocoPrincipal || semScripts).replace(/<(nav|header|footer|aside|a)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')));
  const todosLinks = links(principal, url);
  let publicadaEm = null, publicadaDataHora = null;
  for (const tag of semScripts.match(/<meta\b[^>]*>|<time\b[^>]*>/gi) || []) {
    if (!/^<time\b/i.test(tag) && !/(?:article:published_time|datePublished|pubdate|publication_date)/i.test(tag)) continue;
    const horarioAtualizacao=/^<time\b/i.test(tag) && /(?:dateModified|modified|updated|atualiza)/i.test(tag);
    const valor = (tag.match(/\b(?:content|datetime)\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (valor && /^\d{4}-\d{2}-\d{2}(?:T[^\s]+)?$/.test(valor) && !Number.isNaN(Date.parse(valor))) { const dia=valor.slice(0,10); if(!publicadaEm)publicadaEm=dia; if(dia===publicadaEm&&!horarioAtualizacao)publicadaDataHora=require('./noticias-data-publicacao').extrairDataHora(valor); if(publicadaDataHora)break; }
  }
  if (!publicadaDataHora) {
    const procurarData = item => {
      if (!item || typeof item !== 'object') return null;
      if (Array.isArray(item)) { for (const valor of item) { const data = procurarData(valor); if (data) return data; } return null; }
      const tipos = Array.isArray(item['@type']) ? item['@type'] : [item['@type']];
      if (tipos.some(t => typeof t === 'string' && /(?:^|\/)(?:NewsArticle|Article|TechArticle|BlogPosting|Report)$/i.test(t))) {
        const valor = item.datePublished;
        if (typeof valor === 'string' && /^\d{4}-\d{2}-\d{2}(?:T[^\s]+)?$/.test(valor) && !Number.isNaN(Date.parse(valor))) return valor;
      }
      return procurarData(item['@graph']);
    };
    for (const bloco of String(html).matchAll(/<script\b(?=[^>]*\btype\s*=\s*["']application\/ld\+json["'])[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
      try { const valor=procurarData(JSON.parse(bloco[1])); if(valor && (!publicadaEm || publicadaEm===valor.slice(0,10))){publicadaEm ||= valor.slice(0,10);publicadaDataHora=require('./noticias-data-publicacao').extrairDataHora(valor);} } catch (_) { /* dados estruturados invalidos */ }
      if (publicadaDataHora) break;
    }
  }
  return { url, titulo: titulo.slice(0, 500), conteudo: conteudo.slice(0, 100000), links: todosLinks.slice(0, 100), limitado: conteudo.length > 100000 || todosLinks.length > 100, publicadaEm, publicadaDataHora, mencionaProtheus };
}

async function executar(empresaId, fonteId, { buscar = web.fetchTextoSeguro, pesquisar, classificarIA, consultarInstagram = social.listarPublicacoesInstagram } = {}) {
  const fonte = fontes.listar(empresaId).find(f => f.id === Number(fonteId));
  if (!fonte) throw Object.assign(new Error('Fonte não encontrada.'), { status: 404 });
  if (/^https:\/\/avulso\.iahub\.local\//i.test(String(fonte.url || ''))) {
    return {
      id: null,
      situacao: 'concluida',
      total: 0,
      erros: [],
      limitePaginas: LIMITE_PAGINAS,
      filaRestante: 0,
      periodoDias: politica.obter(empresaId).periodoDias,
      antigasIgnoradas: 0,
      semDataAguardando: 0,
      interna: true,
    };
  }
  const db = database.getDB();
  const dono = crypto.randomUUID();
  const inicio = new Date();
  const trava = db.prepare(`INSERT INTO noticias_travas (empresa_id, fonte_id, dono, expira_em) VALUES (?, ?, ?, ?)
    ON CONFLICT(empresa_id, fonte_id) DO UPDATE SET dono=excluded.dono, expira_em=excluded.expira_em
    WHERE noticias_travas.expira_em < ?`).run(empresaId, fonte.id, dono, new Date(inicio.getTime() + 5 * 60000).toISOString(), inicio.toISOString());
  if (!trava.changes) throw Object.assign(new Error('Já existe uma coleta em andamento para esta fonte.'), { status: 409 });
  const fonteAtual = fontes.listar(empresaId).find(f => f.id === fonte.id);
  if (!fonteAtual || fonteAtual.url !== fonte.url) {
    db.prepare('DELETE FROM noticias_travas WHERE empresa_id=? AND fonte_id=? AND dono=?').run(empresaId, fonte.id, dono);
    throw Object.assign(new Error('A fonte foi alterada. Atualize a página e tente novamente.'), { status: 409 });
  }
  const id = Number(db.prepare("INSERT INTO noticias_coletas (empresa_id, fonte_id, inicio, situacao) VALUES (?, ?, ?, 'executando')").run(empresaId, fonte.id, inicio.toISOString()).lastInsertRowid);
  const conferirTrava = () => {
    const atual = db.prepare('SELECT dono, expira_em FROM noticias_travas WHERE empresa_id=? AND fonte_id=?').get(empresaId, fonte.id);
    if (!atual || atual.dono !== dono || atual.expira_em <= new Date().toISOString()) throw Object.assign(new Error('A trava da coleta expirou; tente novamente.'), { status: 409 });
  };
  const renovacao = setInterval(() => {
    try {
      const agora = new Date();
      db.prepare('UPDATE noticias_travas SET expira_em=? WHERE empresa_id=? AND fonte_id=? AND dono=? AND expira_em>?')
        .run(new Date(agora.getTime() + 5 * 60000).toISOString(), empresaId, fonte.id, dono, agora.toISOString());
    } catch (_) { /* a checagem transacional impedirá gravação sem trava */ }
  }, 60000);
  renovacao.unref?.();
  const erros = [];
  let total = 0, antigasIgnoradas=0, semDataAguardando=0;
  const periodoDias=politica.obter(empresaId).periodoDias;
  try {
    let artigosProntos = null;
    let paginas = [];
    const falhasFila = [];
    const ignoradasPermanentes = [];
    const indicesLidos = [];
    const classificarItens = async candidatos => {
      const dentroDoPeriodo = candidatos.filter(item => {
        if (item.publicadaEm && politica.avaliar(item.publicadaEm, periodoDias, !!fonteAtual.enviar_sem_data, inicio) === 'antiga') {
          antigasIgnoradas++;
          return false;
        }
        return true;
      });
      const filtrados = fonte.rede_social
        ? await instagram.classificarPublicacoes(empresaId, dentroDoPeriodo, fonte, { classificarIA })
        : await instagram.filtrarCandidatos(empresaId, dentroDoPeriodo, fonte.sistema, { classificarIA });
      artigosProntos = filtrados.artigos;
      erros.push(...filtrados.avisos);
    };
    if (!fonte.rede_social && instagram.ehUrlInstagram(fonte.url)) {
      const ig = await instagram.coletar(empresaId, fonte, { pesquisar, classificarIA });
      artigosProntos = ig.artigos;
      erros.push(...ig.avisos);
    } else if (fonte.rede_social === 'instagram' && instagram.ehUrlInstagram(fonte.url)) {
      // Perfil do Instagram (não feed): lê pela API oficial da Meta.
      await classificarItens(await consultarInstagram(empresaId, instagram.extrairPerfil(fonte.url)));
    } else {
      let origem;
      try { origem = await lerPagina(fonte.url, buscar); }
      catch (err) { throw explicarFalhaAcesso(err, fonte.url); }
      const base = origem.finalUrl || fonte.url;
      if (!origem.indice && feed.ehFeed(origem.raw)) {
        await classificarItens(feed.extrairItens(origem.raw, base));
      } else if (ehPatchBulletinSoftExpert(base)) {
        artigosProntos = extrairPatchesSoftExpert(origem.raw, base);
      } else {
        if (fonte.rede_social) throw new Error('A fonte da rede social deve fornecer um feed RSS, Atom ou JSON Feed válido. No Instagram, também é aceita a URL do perfil (ex.: https://www.instagram.com/softexpert/), lida pela API oficial.');
        const baseUrl = new URL(base);
        const host = baseUrl.hostname;
        const mSoftExpertVersao = host === 'documents.softexpert.com' && /\/(sesuite-\d+)\/news_\d+\/?$/i.exec(baseUrl.pathname);
        const mBlogTotvs = (host === 'www.totvs.com' || host === 'totvs.com') && /^\/blog(?:\/|$)/i.test(baseUrl.pathname);
        const semNavegacao = origem.raw.replace(/<(nav|header|footer)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
        const encontrados = links(semNavegacao, base).filter(l => {
          const u = new URL(l.url);
          if (!hostPermitido(host, u.hostname) || u.href === base || /\.(?:pdf|docx?|xlsx?|pptx?|zip|rar|7z|csv)(?:$)/i.test(u.pathname)) return false;
          if (mSoftExpertVersao && u.hostname === 'documents.softexpert.com' && u.pathname.toLowerCase().startsWith(`/${mSoftExpertVersao[1].toLowerCase()}/`)) return true;
          if (mBlogTotvs && (u.hostname === 'www.totvs.com' || u.hostname === 'totvs.com') && /^\/blog\/[^/]+\/[^/]+/i.test(u.pathname)) return true;
          return RELEVANCIA.test(`${l.titulo} ${u.pathname}`);
        });
        if (host === 'protheus-release.totvs.io') {
          try { encontrados.push(...await linksProtheusEstaticos(origem.raw, base, buscar)); }
          catch (err) { erros.push(err.message); }
        }
        const incluirFila = db.prepare('INSERT OR IGNORE INTO noticias_fila (empresa_id, fonte_id, url, descoberto_em) VALUES (?, ?, ?, ?)');
        db.transaction(() => {
          conferirTrava();
          for (const candidato of encontrados) incluirFila.run(empresaId, fonte.id, candidato.url, new Date().toISOString());
          // Registros já importados (inclusive exemplos anteriores) não precisam
          // ser baixados novamente quando aparecem pela primeira vez na fila.
          db.prepare(`UPDATE noticias_fila SET verificado_em=?, ultimo_erro=NULL WHERE empresa_id=? AND fonte_id=? AND verificado_em IS NULL
            AND EXISTS (SELECT 1 FROM noticias_registros r WHERE r.empresa_id=noticias_fila.empresa_id AND r.fonte_id=noticias_fila.fonte_id AND r.url=noticias_fila.url)`)
            .run(new Date().toISOString(), empresaId, fonte.id);
        })();
        const limiteCooldownTdn = new Date(inicio.getTime() - 7 * 86400000).toISOString();
        const candidatos = db.prepare(`SELECT id, url FROM noticias_fila WHERE empresa_id=? AND fonte_id=?
          AND (
            verificado_em IS NULL
            OR (
              ultimo_erro IS NOT NULL
              AND NOT (
                url LIKE 'https://tdn.totvs.com/%'
                AND (ultimo_erro LIKE 'HTTP 401%' OR ultimo_erro LIKE 'HTTP 403%')
                AND verificado_em > ?
              )
            )
          )
          ORDER BY (verificado_em IS NOT NULL), verificado_em, id LIMIT ?`).all(empresaId, fonte.id, limiteCooldownTdn, LIMITE_PAGINAS);
        const origemJaRegistrada = db.prepare('SELECT 1 FROM noticias_registros WHERE empresa_id=? AND fonte_id=? AND url=?').get(empresaId, fonte.id, base);
        const pagIndice = origem.indice || Boolean(mSoftExpertVersao) || host === 'protheus-release.totvs.io';
        paginas = (origemJaRegistrada || pagIndice) ? [] : [{ url: base, raw: origem.raw }];
        let bytesLote = paginas.reduce((n,p)=>n+Buffer.byteLength(p.raw),0);
        let tdnRecusadoNaColeta = false;
        for (const candidato of candidatos) {
          if (bytesLote >= LIMITE_LOTE_BYTES) break;
          if (candidato.url === fonte.url) {
            ignoradasPermanentes.push(candidato.id);
            continue;
          }
          if (tdnRecusadoNaColeta && ehHostTdn(candidato.url)) {
            falhasFila.push({ id: candidato.id, erro: 'HTTP 403 — tdn.totvs.com recusou o acesso nesta coleta; nova tentativa em 7 dias' });
            continue;
          }
          try {
            const pagina = await lerPagina(candidato.url, buscar);
            if (redirecionouParaLogin(pagina, candidato.url)) {
              erros.push(`${candidato.url}: a página exige login; o link não será tentado novamente.`);
              ignoradasPermanentes.push(candidato.id);
              continue;
            }
            bytesLote += Buffer.byteLength(pagina.raw);
            if (pagina.indice) {
              // Não publicar a listagem como notícia. Os artigos passam pela fila normal, inclusive pelo limite do lote.
              const artigos = links(pagina.raw, candidato.url).filter(l => {
                const u = new URL(l.url);
                return u.hostname === 'centraldeatendimento.totvs.com' &&
                  /^\/hc\/[a-z-]+\/articles\/\d+/i.test(u.pathname) && RELEVANCIA.test(l.titulo + ' ' + u.pathname);
              });
              indicesLidos.push({ id: candidato.id, artigos });
              continue;
            }
            paginas.push({ url: pagina.finalUrl || candidato.url, filaId: candidato.id, raw: pagina.raw });
          }
          catch (erroOriginal) {
            const err = explicarFalhaAcesso(erroOriginal, candidato.url);
            erros.push(`${candidato.url}: ${err.message}`);
            if (ehErroPermanenteNaFila(erroOriginal)) {
              ignoradasPermanentes.push(candidato.id);
            } else {
              if (ehRecusaTdn(erroOriginal, candidato.url)) tdnRecusadoNaColeta = true;
              falhasFila.push({ id: candidato.id, erro: String(err.message).slice(0, 1000) });
            }
          }
        }
      }
    }
    const descartadasFila = [];
    if (!artigosProntos && paginas.length && /softexpert\.com\/.*noticias|informa\.totvs\.com|totvs\.com\/blog/i.test(fonte.url)) {
      const extraidos = paginas.map(p => ({ p, a: artigo(p.raw, p.url) }));
      const validos = extraidos.filter(x => x.a.titulo && x.a.conteudo.length >= 100);
      if (validos.length) {
        const filtrados = await instagram.filtrarCandidatos(
          empresaId,
          validos.map(x => ({ url: x.a.url, titulo: x.a.titulo, trecho: x.a.conteudo.slice(0, 600), publicadaEm: x.a.publicadaEm, links: x.a.links })),
          fonte.sistema,
          { classificarIA }
        );
        erros.push(...filtrados.avisos);
        const aceitos = new Set(filtrados.artigos.map(x => x.url));
        const mantidas = [];
        for (const x of extraidos) {
          if (x.a.titulo && x.a.conteudo.length >= 100 && !aceitos.has(x.a.url)) {
            if (x.p.filaId) descartadasFila.push(x.p.filaId);
          } else {
            mantidas.push(x.p);
          }
        }
        paginas = mantidas;
      }
    }
    const agora = new Date().toISOString();
    const salvar = db.prepare(`INSERT INTO noticias_registros (empresa_id, fonte_id, url, titulo, conteudo, links_json, hash, criado_em, atualizado_em, conteudo_limitado, publicada_em, assunto)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(empresa_id, fonte_id, url) DO UPDATE SET
      titulo=excluded.titulo, conteudo=excluded.conteudo, links_json=excluded.links_json, hash=excluded.hash, atualizado_em=excluded.atualizado_em, conteudo_limitado=excluded.conteudo_limitado, publicada_data_hora=CASE WHEN excluded.publicada_em IS NOT NULL AND noticias_registros.publicada_em IS NOT excluded.publicada_em THEN NULL ELSE noticias_registros.publicada_data_hora END, publicada_em=COALESCE(excluded.publicada_em, noticias_registros.publicada_em)
      , assunto=CASE WHEN noticias_registros.assunto_revisado=1 THEN noticias_registros.assunto ELSE excluded.assunto END
      WHERE noticias_registros.hash <> excluded.hash OR (noticias_registros.assunto_revisado=0 AND noticias_registros.assunto <> excluded.assunto) OR (excluded.publicada_em IS NOT NULL AND noticias_registros.publicada_em IS NOT excluded.publicada_em)`);
    const agenda = db.prepare('SELECT ativa, destinatarios_json, grupos_json, talk_grupos_json FROM noticias_agenda WHERE empresa_id=?').get(empresaId);
    const destinatarios = agenda?.ativa ? JSON.parse(agenda.destinatarios_json) : [];
    const grupos = agenda?.ativa ? JSON.parse(agenda.grupos_json) : [];
    const enfileirar = db.prepare("INSERT OR IGNORE INTO noticias_envios (empresa_id, registro_id, hash, telefone, situacao, atualizado_em) VALUES (?, ?, ?, ?, 'pendente', ?)");
    const enfileirarGrupos = db.prepare("INSERT OR IGNORE INTO noticias_envios_grupos (empresa_id, registro_id, hash, grupos_json, situacao, atualizado_em) VALUES (?, ?, ?, ?, 'pendente', ?)");
    const localizar = db.prepare('SELECT id,publicada_em,assunto FROM noticias_registros WHERE empresa_id=? AND fonte_id=? AND url=?');
    const nomesDoSistema = JSON.stringify(fontes.catalogoSistemas(empresaId).originais([fonte.sistema]));
    const existeDuplicada = db.prepare(`SELECT 1 FROM noticias_registros r
      JOIN noticias_fontes f ON f.empresa_id=r.empresa_id AND f.id=r.fonte_id
      WHERE r.empresa_id=? AND (r.url IN (?, ?, ?) OR (f.sistema IN (SELECT value FROM json_each(?)) AND (?='' OR f.rede_social=?)
        AND lower(trim(r.titulo))=lower(trim(?)) AND substr(r.conteudo,1,300)=substr(?,1,300))) LIMIT 1`);
    const atualizarFila = db.prepare('UPDATE noticias_fila SET verificado_em=?, ultimo_erro=?, ignorado_periodo=0 WHERE empresa_id=? AND fonte_id=? AND id=?');
    const ignorarAntiga=db.prepare('UPDATE noticias_fila SET verificado_em=?,ultimo_erro=NULL,ignorado_periodo=1 WHERE empresa_id=? AND fonte_id=? AND id=?');
    db.transaction(() => {
      conferirTrava();
      if(fonteAtual.enviar_sem_data) {
        const aguardando=db.prepare('SELECT id,hash,assunto FROM noticias_registros WHERE empresa_id=? AND fonte_id=? AND aguarda_data=1 AND ativa=1 AND publicada_em IS NULL').all(empresaId,fonte.id);
        for(const r of aguardando) {
          require('./noticias-agendas-service').enfileirar(db,empresaId,r.id,r.hash,agora);
          if (r.assunto === 'tecnico') {
            for(const d of destinatarios) enfileirar.run(empresaId,r.id,r.hash,d.telefone,agora);
            if(grupos.length) enfileirarGrupos.run(empresaId,r.id,r.hash,JSON.stringify(grupos),agora);
          }
          db.prepare('UPDATE noticias_registros SET aguarda_data=0 WHERE empresa_id=? AND id=?').run(empresaId,r.id);
        }
      }
      for (const falha of falhasFila) atualizarFila.run(agora, falha.erro, empresaId, fonte.id, falha.id);
      if (indicesLidos.length) {
        const incluir = db.prepare('INSERT OR IGNORE INTO noticias_fila (empresa_id, fonte_id, url, descoberto_em) VALUES (?, ?, ?, ?)');
        for (const indice of indicesLidos) {
          for (const artigo of indice.artigos) incluir.run(empresaId, fonte.id, artigo.url, agora);
          atualizarFila.run(agora, null, empresaId, fonte.id, indice.id);
        }
      }
      for (const filaId of descartadasFila) atualizarFila.run(agora, null, empresaId, fonte.id, filaId);
      // Verificado e sem erro: sai da fila de novas tentativas.
      for (const filaId of ignoradasPermanentes) atualizarFila.run(agora, null, empresaId, fonte.id, filaId);
      const itensParaProcessar = artigosProntos
        ? artigosProntos.map(a => ({ a, filaId: null, minimo: 20 }))
        : paginas.map(p => ({ a: artigo(p.raw, p.url), filaId: p.filaId, urlPagina: p.url, minimo: 100 }));
      for (const item of itensParaProcessar) {
        const a = item.a;
        // Fontes TOTVS podem misturar linhas de produto. Só registrar como
        // Protheus quando a própria publicação trouxer essa identificação.
        if (!fonte.rede_social && /totvs\s+protheus/i.test(fonte.sistema) &&
            !/protheus|\/display\/(?:public\/)?PROT(?:\/|\?)/i.test(`${a.titulo} ${a.url}`) &&
            (OUTRA_LINHA_TOTVS.test(`${a.titulo} ${a.url}`) || !(a.mencionaProtheus ?? PROTHEUS_NO_TEXTO.test(a.conteudo)))) {
          if (item.filaId) atualizarFila.run(agora, null, empresaId, fonte.id, item.filaId);
          continue;
        }
        if (!a.titulo || a.conteudo.length < item.minimo) {
          erros.push(`${item.urlPagina || a.url}: conteúdo insuficiente.`);
          if (item.filaId) atualizarFila.run(agora, 'Conteúdo insuficiente.', empresaId, fonte.id, item.filaId);
          continue;
        }
        a.url = limparTrackingUrl(a.url);
        const anterior=localizar.get(empresaId,fonte.id,a.url);
        const avaliacao=politica.avaliar(a.publicadaEm||anterior?.publicada_em,periodoDias,!!fonteAtual.enviar_sem_data,inicio);
        if(avaliacao==='antiga') { antigasIgnoradas++; if(item.filaId) ignorarAntiga.run(agora,empresaId,fonte.id,item.filaId); continue; }
        if (a.limitado) erros.push(`${item.urlPagina || a.url}: texto ou links excederam o limite de armazenamento.`);
        const linksJson = JSON.stringify(a.links);
        const hash = crypto.createHash('sha256').update(JSON.stringify([a.titulo, a.conteudo, a.links, a.limitado])).digest('hex');
        const [u1, u2, u3] = variantesUrl(a.url);
        if (!anterior && existeDuplicada.get(empresaId, u1, u2, u3, nomesDoSistema, fonte.rede_social, fonte.rede_social, a.titulo, a.conteudo)) {
          if (item.filaId) atualizarFila.run(agora, null, empresaId, fonte.id, item.filaId);
          continue;
        }
        const assunto = a.assunto || 'tecnico';
        const alterado = salvar.run(empresaId, fonte.id, a.url, a.titulo, a.conteudo, linksJson, hash, agora, agora, a.limitado ? 1 : 0, a.publicadaEm, assunto).changes;
        if(a.publicadaDataHora && a.publicadaEm===a.publicadaDataHora.slice(0,10)) db.prepare('UPDATE noticias_registros SET publicada_data_hora=? WHERE empresa_id=? AND fonte_id=? AND url=? AND publicada_em=?').run(a.publicadaDataHora,empresaId,fonte.id,a.url,a.publicadaEm);
        total += alterado;
        if (alterado) {
          const registro = localizar.get(empresaId, fonte.id, a.url);
          if(avaliacao==='sem_data') { semDataAguardando++; db.prepare('UPDATE noticias_registros SET aguarda_data=1 WHERE empresa_id=? AND id=?').run(empresaId,registro.id); }
          else { db.prepare('UPDATE noticias_registros SET aguarda_data=0 WHERE empresa_id=? AND id=?').run(empresaId,registro.id); require('./noticias-agendas-service').enfileirar(db, empresaId, registro.id, hash, agora);
            if (registro.assunto === 'tecnico') {
              for (const d of destinatarios) enfileirar.run(empresaId, registro.id, hash, d.telefone, agora);
              if (grupos.length) enfileirarGrupos.run(empresaId, registro.id, hash, JSON.stringify(grupos), agora);
            } }
        }
        if (item.filaId) atualizarFila.run(agora, null, empresaId, fonte.id, item.filaId);
      }
    })();
    const filaRestante = db.prepare('SELECT count(*) AS total FROM noticias_fila WHERE empresa_id=? AND fonte_id=? AND verificado_em IS NULL').get(empresaId, fonte.id).total;
    const situacao = erros.length ? 'aviso' : filaRestante ? 'em_lotes' : 'concluida';
    const mensagens = [...erros, ...(filaRestante ? [`${filaRestante} link(s) aguardam as próximas coletas.`] : []),...(antigasIgnoradas?[`${antigasIgnoradas} notícia(s) fora do período de ${periodoDias} dias.`]:[]),...(semDataAguardando?[`${semDataAguardando} notícia(s) sem data aguardam autorização da fonte para envio.`]:[])];
    db.prepare('UPDATE noticias_coletas SET fim=?, situacao=?, mensagem=?, total=? WHERE id=? AND empresa_id=?').run(new Date().toISOString(), situacao, mensagens.join('\n').slice(0, 5000), total, id, empresaId);
    return { id, situacao, total, erros, limitePaginas: LIMITE_PAGINAS, filaRestante, periodoDias, antigasIgnoradas, semDataAguardando };
  } catch (err) {
    db.prepare("UPDATE noticias_coletas SET fim=?, situacao='erro', mensagem=? WHERE id=? AND empresa_id=?").run(new Date().toISOString(), String(err.message).slice(0, 5000), id, empresaId);
    throw err;
  } finally {
    clearInterval(renovacao);
    db.prepare('DELETE FROM noticias_travas WHERE empresa_id=? AND fonte_id=? AND dono=?').run(empresaId, fonte.id, dono);
  }
}

module.exports = { executar, artigo, links, limpar, OPCOES };
