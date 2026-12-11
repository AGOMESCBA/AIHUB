'use strict';

const { extrairDataHora } = require('./noticias-data-publicacao');

function decodificar(s) {
  return String(s || '')
    .replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i, '$1')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–');
}

function textoLimpo(s) {
  return decodificar(s)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function urlSegura(valor, base) {
  try {
    const u = new URL(String(valor || '').trim(), base);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    u.hash = '';
    return u.href;
  } catch (_) {
    return null;
  }
}

function parseDataFeed(valor) {
  const texto = textoLimpo(valor);
  if (!texto) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(texto) && !Number.isNaN(Date.parse(texto.slice(0, 10)))) return texto.slice(0, 10);
  const ms = Date.parse(texto);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
}

function tagXml(bloco, nome) {
  const m = new RegExp(`<${nome}\\b[^>]*>([\\s\\S]*?)<\\/${nome}\\s*>`, 'i').exec(bloco);
  return m ? m[1] : '';
}

function ehFeed(raw) {
  const s = String(raw || '').trimStart();
  if (!s) return false;
  if (s.startsWith('{') || s.startsWith('[')) {
    try {
      const json = JSON.parse(s);
      return Array.isArray(json) || Array.isArray(json?.items) || Array.isArray(json?.articles) || Array.isArray(json?.posts);
    } catch (_) {
      return false;
    }
  }
  return /^<(?:rss\b|feed\b|\?xml\b)/i.test(s) && /<(?:rss|feed)\b/i.test(s);
}

function extrairLinksTexto(htmlOuTexto, base) {
  const saida = [];
  const vistos = new Set();
  for (const m of String(htmlOuTexto || '').matchAll(/href\s*=\s*(["'])(.*?)\1/gi)) {
    const u = urlSegura(decodificar(m[2]), base);
    if (u && !vistos.has(u)) { vistos.add(u); saida.push({ titulo: 'Link da publicação', url: u }); }
  }
  return saida.slice(0, 20);
}

function extrairJson(raw, base) {
  const parsed = JSON.parse(raw);
  const lista = Array.isArray(parsed) ? parsed : (parsed.items || parsed.articles || parsed.posts || []);
  const saida = [];
  for (const item of lista) {
    if (!item || typeof item !== 'object') continue;
    const url = urlSegura(item.url || item.link || item.html_url || item.external_url || item.permalink, base);
    if (!url) continue;
    const brutoTexto = item.content_text || item.summary || item.description || item.caption || item.text || item.content_html || item.body || '';
    const trecho = textoLimpo(brutoTexto);
    const titulo = textoLimpo(item.title || item.titulo || trecho.slice(0, 120) || 'Publicação do feed');
    const dataPublicacao = item.date_published || item.published_at || item.pubDate || item.timestamp;
    const publicadaDataHora = extrairDataHora(dataPublicacao);
    const publicadaEm = publicadaDataHora?.slice(0, 10) || parseDataFeed(dataPublicacao || item.date_modified || item.updated_at || item.created_at);
    const links = [{ titulo: 'Publicação original', url }, ...extrairLinksTexto(item.content_html || item.description || '', base).filter(l => l.url !== url)];
    saida.push({ url, titulo: titulo.slice(0, 500), trecho: trecho.slice(0, 100000), publicadaEm, publicadaDataHora, links });
  }
  return saida;
}

function extrairXml(raw, base) {
  const ehAtom = /<feed\b/i.test(raw) && !/<rss\b/i.test(raw);
  const blocos = [...String(raw).matchAll(ehAtom ? /<entry\b[^>]*>([\s\S]*?)<\/entry\s*>/gi : /<item\b[^>]*>([\s\S]*?)<\/item\s*>/gi)];
  const saida = [];
  for (const b of blocos) {
    const bloco = b[1];
    let linkBruto = '';
    if (ehAtom) {
      const mAlt = /<link\b(?=[^>]*\brel\s*=\s*["']alternate["'])[^>]*\bhref\s*=\s*["']([^"']+)["']/i.exec(bloco)
        || /<link\b[^>]*\bhref\s*=\s*["']([^"']+)["']/i.exec(bloco);
      linkBruto = mAlt ? mAlt[1] : '';
    } else {
      linkBruto = textoLimpo(tagXml(bloco, 'link')) || textoLimpo(tagXml(bloco, 'guid'));
    }
    const url = urlSegura(decodificar(linkBruto), base);
    if (!url) continue;
    const corpoHtml = tagXml(bloco, 'content:encoded') || tagXml(bloco, 'content') || tagXml(bloco, 'description') || tagXml(bloco, 'summary');
    const trecho = textoLimpo(corpoHtml);
    const titulo = textoLimpo(tagXml(bloco, 'title')) || trecho.slice(0, 120) || 'Publicação do feed';
    const atualizada=tagXml(bloco,'updated');
    const dataPublicacao=tagXml(bloco,'pubDate') || tagXml(bloco,'published') || (!atualizada && tagXml(bloco,'dc:date'));
    const publicadaDataHora = extrairDataHora(textoLimpo(dataPublicacao));
    const publicadaEm = publicadaDataHora?.slice(0, 10) || parseDataFeed(dataPublicacao || atualizada);
    const links = [{ titulo: 'Publicação original', url }, ...extrairLinksTexto(decodificar(corpoHtml), base).filter(l => l.url !== url)];
    saida.push({ url, titulo: titulo.slice(0, 500), trecho: trecho.slice(0, 100000), publicadaEm, publicadaDataHora, links });
  }
  return saida;
}

function extrairItens(raw, base) {
  const s = String(raw || '').trimStart();
  const itens = (s.startsWith('{') || s.startsWith('[')) ? extrairJson(s, base) : extrairXml(s, base);
  const vistos = new Set();
  return itens.filter(item => {
    if (vistos.has(item.url)) return false;
    vistos.add(item.url);
    return true;
  });
}

module.exports = { ehFeed, extrairItens };
