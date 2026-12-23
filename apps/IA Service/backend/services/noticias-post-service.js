'use strict';

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');
const aiConfig = require('./ai-config-service');
const aiProvider = require('./ai-provider-client');
const arteGrupos = require('./noticias-arte-grupos');

const ASSETS_DIR = path.join(__dirname, '..', 'assets', 'noticias');
let cacheLogos = null;

function carregarLogos() {
  if (cacheLogos) return cacheLogos;
  const toUri = (arquivo, mime) => {
    const caminho = path.join(ASSETS_DIR, arquivo);
    return `data:${mime};base64,${fs.readFileSync(caminho).toString('base64')}`;
  };
  cacheLogos = {
    j2aClaro: toUri('j2a-claro.jpg', 'image/jpeg'),
    j2aEscuro: toUri('j2a-escuro.png', 'image/png'),
    totvs: toUri('totvs-logo.png', 'image/png'),
    softexpert: toUri('softexpert-logo.png', 'image/png'),
  };
  return cacheLogos;
}

function escaparHtml(valor) {
  return String(valor || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatarDataBr(valor) {
  const s = String(valor || '').trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  return s ? s.slice(0, 24) : 'Atualização';
}

function normalizarSistema(sistema) {
  return /softexpert/i.test(String(sistema || '')) ? 'SoftExpert Suite' : 'TOTVS Protheus';
}

function resumirTexto(texto, limite = 320) {
  const limpo = String(texto || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (limpo.length <= limite) return limpo;
  const corte = limpo.slice(0, limite);
  const ultimoEspaco = corte.lastIndexOf(' ');
  return `${(ultimoEspaco > 140 ? corte.slice(0, ultimoEspaco) : corte).trim()}...`;
}

const PERFIS_POST = {
  boletim: {
    chave: 'boletim',
    tag: 'BOLETIM TÉCNICO • ATUALIZAÇÃO',
    bloco1: 'O que você precisa saber',
    bloco2: 'Na prática',
    corClaro: '#2563eb',
    corEscuro: '#38bdf8',
    focoIA: arteGrupos.obterGrupo('boletim').focoIA,
  },
  migracao: {
    chave: 'migracao',
    tag: 'ATUALIZAÇÃO • MIGRAÇÃO DE VERSÃO',
    bloco1: 'Novidades e requisitos',
    bloco2: 'Como preparar o ambiente',
    corClaro: '#4f46e5',
    corEscuro: '#818cf8',
    focoIA: arteGrupos.obterGrupo('migracao').focoIA,
  },
  marketing: {
    chave: 'marketing',
    tag: 'PRODUTO & INOVAÇÃO • VALOR',
    bloco1: 'O que há de novo',
    bloco2: 'Ganho para sua operação',
    corClaro: '#059669',
    corEscuro: '#34d399',
    focoIA: arteGrupos.obterGrupo('marketing').focoIA,
  },
  urgente: {
    chave: 'urgente',
    tag: 'COMUNICADO IMPORTANTE • PRAZO E ATENÇÃO',
    bloco1: 'Impacto na operação',
    bloco2: 'Ações necessárias',
    corClaro: '#dc2626',
    corEscuro: '#f87171',
    focoIA: arteGrupos.obterGrupo('urgente').focoIA,
  },
  curiosidade: {
    chave: 'curiosidade',
    tag: 'CURIOSIDADE & DÚVIDA • NA PRÁTICA',
    bloco1: 'Contexto / A dúvida',
    bloco2: 'Como funciona na prática',
    corClaro: '#7c3aed',
    corEscuro: '#a78bfa',
    focoIA: arteGrupos.obterGrupo('curiosidade').focoIA,
  },
};

function obterPerfilPost(chave) {
  return PERFIS_POST[chave] || PERFIS_POST.boletim;
}

function montarHtmlEditorial({ sistema, tema, perfilPost = 'boletim', chamada = '', rodapeTitulo = '', rodapeTexto = '', titulo, resumo, dataLabel, fonteNome, modelo = null }) {
  const logos = carregarLogos();
  const ehSoftExpert = normalizarSistema(sistema) === 'SoftExpert Suite';
  const ehEscuro = (modelo?.temaBase || tema) === 'escuro';
  const perfil = obterPerfilPost(perfilPost);

  const tituloSafe = escaparHtml(String(titulo || '').trim().slice(0, 180) || 'Atualização técnica');
  const resumoLimpo = resumirTexto(resumo, 480) || 'Confira os detalhes técnicos desta atualização no link oficial.';
  const paragrafos = resumoLimpo.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
  const p1 = escaparHtml(paragrafos[0] || resumoLimpo);
  const p2 = paragrafos.length > 1 ? escaparHtml(paragrafos.slice(1).join('\n\n')) : '';

  const dataSafe = escaparHtml(formatarDataBr(dataLabel));
  const fonteSafe = escaparHtml(String(fonteNome || (ehSoftExpert ? 'Release Notes SoftExpert' : 'Central de Atendimento TOTVS')).slice(0, 80));
  const j2aUri = modelo?.logoEmpresaDataUri || (ehEscuro ? logos.j2aEscuro : logos.j2aClaro);
  const marcaSistemaUri = modelo?.logoSistemaDataUri || (ehSoftExpert ? logos.softexpert : logos.totvs);
  const subtituloSistema = ehSoftExpert ? 'Suite' : 'Protheus';

  const accent = modelo?.corDestaque || (ehEscuro ? perfil.corEscuro : perfil.corClaro);
  const accentSoftBg = ehEscuro ? 'rgba(56, 189, 248, 0.12)' : '#e0f2fe';
  const accentText = ehEscuro ? accent : accent;
  const corTexto = modelo?.corTexto || (ehEscuro ? '#f8fafc' : '#0f172a');
  const corSub = ehEscuro ? '#94a3b8' : '#64748b';
  const cardBg = ehEscuro ? 'rgba(255, 255, 255, 0.045)' : '#ffffff';
  const cardBorder = ehEscuro ? 'rgba(255, 255, 255, 0.12)' : '#e2e8f0';
  const card2Bg = ehEscuro ? 'rgba(56, 189, 248, 0.08)' : '#eff6ff';
  const card2Border = ehEscuro ? 'rgba(56, 189, 248, 0.28)' : '#bfdbfe';
  const footerBg = ehEscuro ? '#1b2856' : '#ffffff';
  const footerBorder = ehEscuro ? 'rgba(255,255,255,0.14)' : '#e2e8f0';
  const bg = modelo?.imagemFundoDataUri
    ? `url('${modelo.imagemFundoDataUri}') center/cover no-repeat`
    : (modelo?.corFundo
      ? modelo.corFundo
      : (ehEscuro
        ? 'radial-gradient(circle at 88% 12%, rgba(56, 189, 248, 0.16), transparent 42%), radial-gradient(circle at 12% 85%, rgba(37, 99, 235, 0.18), transparent 45%), #090e1a'
        : 'radial-gradient(circle at 90% 8%, rgba(37, 99, 235, 0.10), transparent 40%), radial-gradient(circle at 10% 88%, rgba(14, 165, 233, 0.08), transparent 42%), #f8fafc'));

  const fontSizeTitulo = tituloSafe.length > 95 ? 42 : tituloSafe.length > 65 ? 46 : 54;
  const fontSizeBody = p2 ? (resumoLimpo.length > 260 ? 24 : 26) : (resumoLimpo.length > 260 ? 26 : 29);
  const badgeBg = ehSoftExpert ? '#ffffff' : '#0f172a';
  const badgeBorder = ehSoftExpert ? '1.5px solid #dbeafe' : '1px solid rgba(255,255,255,0.14)';
  const badgeSep = ehSoftExpert ? '#cbd5e1' : 'rgba(255,255,255,0.25)';
  const badgeTxt = ehSoftExpert ? '#1d4ed8' : '#38bdf8';

  const chamadaCustom = String(chamada || '').trim().slice(0, 180);
  const eyebrow = escaparHtml(chamadaCustom || modelo?.kicker || perfil.tag);
  const estiloChamadaCustom = chamadaCustom
    ? `text-transform: none; letter-spacing: 0.02em; ${chamadaCustom.length > 75 ? 'font-size: 21px;' : 'font-size: 25px;'}`
    : '';
  const rodapeTituloCustom = String(rodapeTitulo || '').trim().slice(0, 80);
  const rodapeTextoCustom = String(rodapeTexto || '').trim().slice(0, 120);
  const ctaTitulo = escaparHtml(rodapeTituloCustom || modelo?.ctaTitulo || 'J2A Consultoria');
  const ctaTexto = escaparHtml(rodapeTextoCustom || modelo?.ctaTexto || (ehSoftExpert
    ? 'Apoio especializado SoftExpert para sua equipe'
    : 'Apoio especializado Protheus para sua equipe'));

  const ehMigracao = perfil.chave === 'migracao';
  const ehMarketing = perfil.chave === 'marketing';
  const ehUrgente = perfil.chave === 'urgente';

  const cssExtraPerfil = ehMarketing
    ? `
      body { padding: 0; flex-direction: row; }
      .split-side {
        width: 290px; flex: 0 0 290px; padding: 54px 36px;
        background: ${ehEscuro ? 'linear-gradient(180deg, #065f46 0%, #0f172a 100%)' : 'linear-gradient(180deg, #059669 0%, #0284c7 100%)'};
        color: #ffffff; display: flex; flex-direction: column; justify-content: space-between;
      }
      .split-side .brand-pill { flex-direction: column; align-items: flex-start; gap: 10px; width: 100%; }
      .split-side .split-tag {
        font-size: 22px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase;
        line-height: 1.35; color: #d1fae5; margin-top: 24px; white-space: pre-wrap; overflow-wrap: anywhere;
        ${estiloChamadaCustom}
      }
      .split-side .split-date { font-family: 'Consolas', monospace; font-size: 20px; font-weight: 700; opacity: 0.9; }
      .split-main { flex: 1; padding: 54px 52px 48px; display: flex; flex-direction: column; justify-content: space-between; min-width: 0; }
      .split-main h1 { font-size: ${Math.max(36, fontSizeTitulo - 6)}px; }
    `
    : (ehMigracao
      ? `
        .mig-window {
          background: ${cardBg}; border: 1.5px solid ${cardBorder}; border-radius: 22px; overflow: hidden;
          box-shadow: ${ehEscuro ? '0 18px 40px rgba(0,0,0,0.3)' : '0 16px 38px rgba(15,23,42,0.06)'};
        }
        .mig-win-bar {
          display: flex; align-items: center; justify-content: space-between; gap: 14px;
          padding: 14px 24px; background: ${ehEscuro ? 'rgba(255,255,255,0.05)' : '#f1f5f9'};
          border-bottom: 1px solid ${cardBorder};
        }
        .mig-dots { display: flex; gap: 8px; }
        .mig-dots i { width: 11px; height: 11px; border-radius: 50%; display: block; background: ${ehEscuro ? 'rgba(255,255,255,0.22)' : '#cbd5e1'}; }
        .mig-win-body { padding: 32px 34px; display: flex; flex-direction: column; gap: 28px; }
        .mig-cols { display: grid; grid-template-columns: ${p2 ? '1fr 1fr' : '1fr'}; gap: 24px; }
        .mig-col {
          background: ${ehEscuro ? 'rgba(255,255,255,0.04)' : '#f8fafc'};
          border: 1.5px solid ${cardBorder}; border-radius: 16px; padding: 24px;
        }
        .mig-col.prep {
          background: ${ehEscuro ? 'rgba(99, 102, 241, 0.14)' : '#eef2ff'};
          border-color: ${ehEscuro ? 'rgba(129, 140, 248, 0.4)' : '#c7d2fe'};
        }
        .mig-col strong { display: block; font-size: 16px; text-transform: uppercase; letter-spacing: 0.08em; color: ${accentText}; margin-bottom: 10px; }
        .mig-col p { font-size: ${p2 ? 23 : 27}px; line-height: 1.44; color: ${ehEscuro ? '#e2e8f0' : '#1e293b'}; white-space: pre-wrap; }
      `
      : (ehUrgente
        ? `
          body { padding: 0; }
          .urg-hero {
            background: ${ehEscuro
              ? 'linear-gradient(145deg, #7f1d1d 0%, #b91c1c 55%, #450a0a 100%)'
              : 'linear-gradient(145deg, #dc2626 0%, #b91c1c 65%, #991b1b 100%)'};
            color: #ffffff; padding: 52px 64px 44px;
            display: flex; flex-direction: column; gap: 24px;
          }
          .urg-hero .header-bar { border-bottom-color: rgba(255,255,255,0.22); padding-bottom: 20px; }
          .urg-hero .meta-top { color: rgba(255,255,255,0.88); }
          .urg-hero .meta-top .dot { background: #fde047; }
          .urg-pill {
            align-self: flex-start; background: #fde047; color: #7f1d1d;
            font-size: 22px; font-weight: 900; letter-spacing: 0.08em; text-transform: uppercase;
            padding: 10px 20px; border-radius: 8px; white-space: pre-wrap; line-height: 1.35; overflow-wrap: anywhere;
            ${estiloChamadaCustom}
          }
          .urg-hero h1 { color: #ffffff; font-size: ${Math.max(38, fontSizeTitulo - 2)}px; }
          .urg-p1 { font-size: 26px; line-height: 1.44; color: rgba(255,255,255,0.94); white-space: pre-wrap; }
          .urg-bottom {
            flex: 1; padding: 36px 64px 48px;
            display: flex; flex-direction: column; justify-content: space-between; gap: 20px;
          }
          .urg-action {
            background: ${ehEscuro ? 'rgba(248,113,113,0.1)' : '#ffffff'};
            border: 2px solid ${ehEscuro ? 'rgba(248,113,113,0.45)' : '#fecaca'};
            border-radius: 20px; padding: 28px 34px;
            box-shadow: ${ehEscuro ? 'none' : '0 14px 32px rgba(220,38,38,0.08)'};
          }
          .urg-action strong { display: block; font-size: 18px; text-transform: uppercase; letter-spacing: 0.08em; color: ${ehEscuro ? '#fca5a5' : '#dc2626'}; margin-bottom: 8px; }
          .urg-action p { font-size: 26px; line-height: 1.44; color: ${ehEscuro ? '#f8fafc' : '#1e293b'}; white-space: pre-wrap; }
        `
        : ''));

  const corpoHtml = ehMarketing
    ? `
      <aside class="split-side">
        <div>
          <div class="brand-pill"><img src="${marcaSistemaUri}" alt="${escaparHtml(sistema)}"><span>${subtituloSistema}</span></div>
          <div class="split-tag">${eyebrow}</div>
        </div>
        <div class="split-date">${dataSafe}<br>${subtituloSistema.toUpperCase()}</div>
      </aside>
      <div class="split-main">
        <div class="main" style="margin:auto 0;padding:0">
          <h1>${tituloSafe}</h1>
          <div class="blocks">
            <div class="block">
              <div class="num">01</div>
              <div class="block-body"><strong>${escaparHtml(perfil.bloco1)}</strong><p>${p1}</p></div>
            </div>
            ${p2 ? `<div class="block destaque"><div class="num">02</div><div class="block-body"><strong>${escaparHtml(perfil.bloco2)}</strong><p>${p2}</p></div></div>` : ''}
          </div>
          <div class="source-line"><span>Fonte: <strong>${fonteSafe}</strong></span><span>Link na legenda ↗</span></div>
        </div>
        <div class="footer">
          <div class="footer-left"><span>${ctaTitulo}</span><strong>${ctaTexto}</strong></div>
          <img src="${j2aUri}" alt="J2A Consultoria">
        </div>
      </div>
    `
    : (ehMigracao
      ? `
        <div class="header-bar">
          <div class="brand-pill"><img src="${marcaSistemaUri}" alt="${escaparHtml(sistema)}"><div class="sep"></div><span>${subtituloSistema}</span></div>
          <div class="meta-top"><span class="dot"></span>${dataSafe} • RELEASE</div>
        </div>
        <div class="main">
          <div class="mig-window">
            <div class="mig-win-bar">
              <div class="mig-dots"><i></i><i></i><i></i></div>
              <span style="font-family:Consolas,monospace;font-size:${chamadaCustom.length > 75 ? 18 : 20}px;font-weight:700;color:${accentText};white-space:pre-wrap;line-height:1.35;text-align:right;overflow-wrap:anywhere">${eyebrow}</span>
            </div>
            <div class="mig-win-body">
              <h1>${tituloSafe}</h1>
              <div class="mig-cols">
                <div class="mig-col"><strong>01 • ${escaparHtml(perfil.bloco1)}</strong><p>${p1}</p></div>
                ${p2 ? `<div class="mig-col prep"><strong>02 → ${escaparHtml(perfil.bloco2)}</strong><p>${p2}</p></div>` : ''}
              </div>
            </div>
          </div>
          <div class="source-line"><span>Fonte: <strong>${fonteSafe}</strong></span><span>Link oficial na legenda ↗</span></div>
        </div>
        <div class="footer">
          <div class="footer-left"><span>${ctaTitulo}</span><strong>${ctaTexto}</strong></div>
          <img src="${j2aUri}" alt="J2A Consultoria">
        </div>
      `
      : (ehUrgente
        ? `
          <section class="urg-hero">
            <div class="header-bar">
              <div class="brand-pill"><img src="${marcaSistemaUri}" alt="${escaparHtml(sistema)}"><div class="sep"></div><span>${subtituloSistema}</span></div>
              <div class="meta-top"><span class="dot"></span>${dataSafe} • URGENTE</div>
            </div>
            <div class="urg-pill">⚠ ${eyebrow}</div>
            <h1>${tituloSafe}</h1>
            <p class="urg-p1">${p1}</p>
          </section>
          <div class="urg-bottom">
            ${p2 ? `<div class="urg-action"><strong>→ ${escaparHtml(perfil.bloco2)}</strong><p>${p2}</p></div>` : ''}
            <div class="source-line"><span>Fonte: <strong>${fonteSafe}</strong></span><span>Link oficial na legenda ↗</span></div>
            <div class="footer">
              <div class="footer-left"><span>${ctaTitulo}</span><strong>${ctaTexto}</strong></div>
              <img src="${j2aUri}" alt="J2A Consultoria">
            </div>
          </div>
        `
        : `
          <div class="header-bar">
            <div class="brand-pill"><img src="${marcaSistemaUri}" alt="${escaparHtml(sistema)}"><div class="sep"></div><span>${subtituloSistema}</span></div>
            <div class="meta-top"><span class="dot"></span>${dataSafe} • ${subtituloSistema.toUpperCase()}</div>
          </div>
          <div class="main">
            <div class="eyebrow">${eyebrow}</div>
            <h1>${tituloSafe}</h1>
            <div class="blocks">
              <div class="block">
                <div class="num">01</div>
                <div class="block-body"><strong>${escaparHtml(perfil.bloco1)}</strong><p>${p1}</p></div>
              </div>
              ${p2 ? `<div class="block destaque"><div class="num">02</div><div class="block-body"><strong>${escaparHtml(perfil.bloco2)}</strong><p>${p2}</p></div></div>` : ''}
            </div>
            <div class="source-line"><span>Fonte: <strong>${fonteSafe}</strong></span><span>Link oficial na legenda ↗</span></div>
          </div>
          <div class="footer">
            <div class="footer-left"><span>${ctaTitulo}</span><strong>${ctaTexto}</strong></div>
            <img src="${j2aUri}" alt="J2A Consultoria">
          </div>
        `));

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="UTF-8"><style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1080px; height: 1350px;
    font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, sans-serif;
    background: ${bg}; color: ${corTexto};
    display: flex; flex-direction: column; justify-content: space-between;
    padding: 58px 66px 52px; position: relative; overflow: hidden;
  }
  .header-bar {
    display: flex; justify-content: space-between; align-items: center;
    padding-bottom: 24px; border-bottom: 1.5px solid ${cardBorder};
  }
  .brand-pill {
    display: inline-flex; align-items: center; gap: 14px;
    background: ${badgeBg}; padding: 11px 22px; border-radius: 12px; border: ${badgeBorder};
  }
  .brand-pill img { height: ${ehSoftExpert ? 30 : 26}px; width: auto; display: block; image-rendering: -webkit-optimize-contrast; }
  .brand-pill .sep { width: 1.5px; height: 22px; background: ${badgeSep}; }
  .brand-pill span { font-size: 19px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; color: ${badgeTxt}; }
  .meta-top {
    display: flex; align-items: center; gap: 12px;
    font-family: 'Consolas', 'Courier New', monospace; font-size: 20px; font-weight: 700; color: ${corSub};
  }
  .meta-top .dot { width: 10px; height: 10px; border-radius: 50%; background: ${accent}; }
  .main { flex: 1; padding: 20px 0; display: flex; flex-direction: column; justify-content: space-evenly; gap: 28px; }
  .eyebrow {
    display: inline-flex; align-items: center; align-self: flex-start;
    background: ${accentSoftBg}; color: ${accentText}; font-size: 22px; font-weight: 800;
    letter-spacing: 0.08em; text-transform: uppercase; padding: 11px 22px; border-radius: 10px;
    white-space: pre-wrap; line-height: 1.35; overflow-wrap: anywhere; margin-bottom: 6px;
    ${estiloChamadaCustom}
  }
  h1 { font-size: ${fontSizeTitulo}px; line-height: 1.14; font-weight: 800; letter-spacing: -0.025em; color: ${corTexto}; overflow-wrap: break-word; margin-bottom: 4px; }
  .blocks { display: flex; flex-direction: column; gap: 24px; }
  .block {
    background: ${cardBg}; border: 1.5px solid ${cardBorder}; border-radius: 20px; padding: 26px 32px;
    display: flex; gap: 20px; align-items: flex-start;
    box-shadow: ${ehEscuro ? '0 14px 32px rgba(0,0,0,0.22)' : '0 10px 30px rgba(15,23,42,0.04)'};
  }
  .block.destaque { background: ${card2Bg}; border-color: ${card2Border}; }
  .num {
    flex: 0 0 auto; width: 44px; height: 44px; border-radius: 12px; background: ${accent};
    color: ${ehEscuro ? '#090e1a' : '#ffffff'}; display: grid; place-items: center;
    font-family: 'Consolas', monospace; font-size: 20px; font-weight: 800; margin-top: 2px;
  }
  .block-body strong { display: block; font-size: 17px; text-transform: uppercase; letter-spacing: 0.08em; color: ${accentText}; margin-bottom: 6px; }
  .block-body p { font-size: ${fontSizeBody}px; line-height: 1.44; color: ${ehEscuro ? '#e2e8f0' : '#1e293b'}; white-space: pre-wrap; overflow-wrap: break-word; }
  .source-line { font-size: 20px; color: ${corSub}; display: flex; justify-content: space-between; align-items: center; }
  .source-line strong { color: ${corTexto}; font-weight: 700; }
  .footer {
    background: ${footerBg}; border: 1.5px solid ${footerBorder}; border-radius: 20px; padding: 20px 30px;
    display: flex; justify-content: space-between; align-items: center;
    box-shadow: ${ehEscuro ? '0 14px 34px rgba(0,0,0,0.28)' : '0 10px 26px rgba(15,23,42,0.05)'};
  }
  .footer-left span { display: block; font-size: 17px; text-transform: uppercase; letter-spacing: 0.09em; color: ${ehEscuro ? '#93c5fd' : '#64748b'}; font-weight: 700; margin-bottom: 4px; }
  .footer-left strong { font-size: 25px; color: ${ehEscuro ? '#ffffff' : '#0f172a'}; font-weight: 800; }
  .footer img { height: 74px; width: auto; display: block; image-rendering: -webkit-optimize-contrast; }
  ${cssExtraPerfil}
</style></head>
<body>
  ${corpoHtml}
</body>
</html>`;
}

const TEMPLATES_DIR = path.join(ASSETS_DIR, 'templates');
const cacheTemplatesHtml = new Map();

const NOVOS_TEMPLATES = {
  'editorial-evolution': { arquivo: 'editorial-evolution-claro.html', tema: 'claro', perfilPadrao: 'migracao' },
  'digital-forward': { arquivo: 'digital-forward-escuro.html', tema: 'escuro', perfilPadrao: 'migracao' },
  'evolution-roadmap': { arquivo: 'evolution-roadmap-claro.html', tema: 'claro', perfilPadrao: 'migracao' },
  'digital-workspace': { arquivo: 'digital-workspace-escuro.html', tema: 'escuro', perfilPadrao: 'migracao' },
  'compliance-alert': { arquivo: 'compliance-alert-claro.html', tema: 'claro', perfilPadrao: 'urgente' },
  'red-alert-premium': { arquivo: 'red-alert-premium-escuro.html', tema: 'escuro', perfilPadrao: 'urgente' },
  'insight-spotlight': { arquivo: 'insight-spotlight-claro.html', tema: 'claro', perfilPadrao: 'curiosidade' },
  'insight-spotlight-dark': { arquivo: 'insight-spotlight-escuro.html', tema: 'escuro', perfilPadrao: 'curiosidade' },
};

function carregarTemplateHtml(arquivo) {
  if (!cacheTemplatesHtml.has(arquivo)) {
    cacheTemplatesHtml.set(arquivo, fs.readFileSync(path.join(TEMPLATES_DIR, arquivo), 'utf8'));
  }
  return cacheTemplatesHtml.get(arquivo);
}

function montarHtmlTemplateArquivo(templateId, { sistema, perfilPost, chamada = '', rodapeTitulo = '', rodapeTexto = '', titulo, resumo, dataLabel, fonteNome, modelo = null }) {
  const meta = NOVOS_TEMPLATES[templateId];
  const logos = carregarLogos();
  const ehSoftExpert = normalizarSistema(sistema) === 'SoftExpert Suite';
  const ehEscuro = meta.tema === 'escuro';
  const perfil = obterPerfilPost(perfilPost || meta.perfilPadrao);

  const tituloLimpo = String(titulo || '').trim().slice(0, 180) || 'Atualização técnica';
  const resumoBruto = resumirTexto(resumo, 980) || 'Confira os detalhes técnicos desta atualização no link oficial.';
  const partes = resumoBruto.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
  const b1 = partes[0] ? partes[0].slice(0, 480) : resumoBruto.slice(0, 480);
  const b2 = partes.length > 1 ? partes.slice(1).join('\n\n').slice(0, 480) : '';

  const totalChars = tituloLimpo.length + b1.length + b2.length;
  const quebras = (b1.match(/\n/g) || []).length + (b2.match(/\n/g) || []).length;
  const classeDensidade = (totalChars > 560 || quebras >= 5)
    ? 'densidade-alta'
    : ((totalChars > 320 || quebras >= 3) ? 'densidade-media' : '');

  const j2aUri = modelo?.logoEmpresaDataUri || (ehEscuro ? logos.j2aEscuro : logos.j2aClaro);
  const marcaSistemaUri = modelo?.logoSistemaDataUri || (ehSoftExpert ? logos.softexpert : logos.totvs);
  const subtituloSistema = ehSoftExpert ? 'SUITE' : 'PROTHEUS';
  const fonteSafe = escaparHtml(String(fonteNome || (ehSoftExpert ? 'Release Notes SoftExpert' : 'Central de Atendimento TOTVS')).slice(0, 80));

  const chamadaCustom = String(chamada || '').trim().slice(0, 180);
  const rodapeTituloCustom = String(rodapeTitulo || '').trim().slice(0, 80);
  const rodapeTextoCustom = String(rodapeTexto || '').trim().slice(0, 120);
  const substituicoes = {
    '{{classeDensidade}}': classeDensidade,
    '{{classeSistema}}': ehSoftExpert ? 'softexpert' : 'protheus',
    '{{classeBloco2}}': b2 ? '' : 'oculto',
    '{{classeGrid}}': b2 ? '' : 'so-bloco1',
    '{{logoSistema}}': `<img src="${marcaSistemaUri}" alt="${escaparHtml(sistema)}">`,
    '{{sistemaSubtitulo}}': subtituloSistema,
    '{{data}}': escaparHtml(formatarDataBr(dataLabel)),
    '{{categoria}}': escaparHtml(chamadaCustom || modelo?.kicker || perfil.tag),
    '{{titulo}}': escaparHtml(tituloLimpo),
    '{{bloco1Titulo}}': escaparHtml(perfil.bloco1),
    '{{bloco1Texto}}': escaparHtml(b1),
    '{{bloco2Titulo}}': escaparHtml(perfil.bloco2),
    '{{bloco2Texto}}': escaparHtml(b2),
    '{{fonte}}': fonteSafe,
    '{{rodapeTitulo}}': escaparHtml(rodapeTituloCustom || modelo?.ctaTitulo || 'J2A Consultoria'),
    '{{rodapeTexto}}': escaparHtml(rodapeTextoCustom || modelo?.ctaTexto || (ehSoftExpert
      ? 'Apoio especializado SoftExpert para sua equipe'
      : 'Apoio especializado Protheus para sua equipe')),
    '{{logoEmpresa}}': `<img src="${j2aUri}" alt="J2A Consultoria">`,
  };

  let html = carregarTemplateHtml(meta.arquivo);
  for (const [chave, valor] of Object.entries(substituicoes)) {
    html = html.split(chave).join(valor);
  }
  if (chamadaCustom) {
    const fsTag = chamadaCustom.length > 75 ? 'font-size: 21px;' : 'font-size: 25px;';
    const overrideCss = `<style>.cat-tag, .red-pill, .alert-banner, .alert-banner span { text-transform: none; letter-spacing: 0.02em; white-space: pre-wrap; line-height: 1.35; overflow-wrap: anywhere; ${fsTag} } .callout-wrap, .cat-tag, .red-pill, .alert-banner { margin-bottom: 6px; }</style>`;
    html = html.replace('</head>', `${overrideCss}\n</head>`);
  }
  return html;
}

// Regra de densidade dos layouts por grupo: o título conta em dobro (sugestão do guia dos layouts).
function calcularDensidadeGrupo(titulo, b1, b2, destaque = '') {
  const extraDestaque = destaque.length > 25 ? destaque.length : 0;
  const total = (titulo.length * 2) + b1.length + b2.length + extraDestaque;
  const quebras = (b1.match(/\n/g) || []).length + (b2.match(/\n/g) || []).length + (destaque.match(/\n/g) || []).length;
  if (total > 620 || quebras >= 5) return 'densidade-alta';
  if (total > 380 || quebras >= 3) return 'densidade-media';
  return '';
}

function gerarCssDestaqueLongo(destaque) {
  const len = String(destaque || '').trim().length;
  if (len <= 20) return '';
  if (len <= 55) {
    return '<style id="estilo-destaque-longo">body { --fs-prazo: 48px !important; } .prazo-data { line-height: 1.15 !important; letter-spacing: -0.01em !important; } .faixa-valor, .quando-valor { font-size: 32px !important; line-height: 1.2 !important; }</style>';
  }
  if (len <= 120) {
    return '<style id="estilo-destaque-longo">body { --fs-prazo: 34px !important; } .prazo-data { line-height: 1.22 !important; letter-spacing: -0.01em !important; font-weight: 700 !important; } .faixa-valor, .quando-valor, .chip-valor { font-size: 24px !important; line-height: 1.25 !important; }</style>';
  }
  return '<style id="estilo-destaque-longo">body { --fs-prazo: 26px !important; } .prazo-data { line-height: 1.28 !important; letter-spacing: normal !important; font-weight: 700 !important; } .faixa-valor, .quando-valor, .chip-valor { font-size: 21px !important; line-height: 1.28 !important; }</style>';
}

// Monta a arte de um dos 7 grupos. Todo texto visível vem de `conteudo` (editável pelo usuário);
// o que não vier usa o padrão do grupo, do modelo personalizado ou da notícia.
function gerarCssEstilosTags(estilosBruto) {
  const estilos = arteGrupos.normalizarEstilosArte(estilosBruto);
  if (!estilos) return '';
  const regras = [];

  if (estilos.capa) {
    const { bg, fg } = estilos.capa;
    if (bg) {
      regras.push(`.release-cab, .cartaz, .pergunta { background: ${bg} !important; border-color: ${bg} !important; }`);
      regras.push(`body:not(.g-atualizacao):not(.g-informativo):not(.g-curiosidade) .grupo-titulo { background: ${bg} !important; padding: 18px 22px !important; border-radius: 16px !important; }`);
    }
    if (fg) {
      regras.push(`.release-cab .categoria, .release-cab .titulo, .cartaz .categoria, .cartaz .titulo, .pergunta .categoria, .pergunta .titulo, .grupo-titulo .categoria, .grupo-titulo .titulo { color: ${fg} !important; }`);
    }
  }

  if (estilos.chamada) {
    const { bg, fg, negrito, escala } = estilos.chamada;
    if (bg) {
      regras.push(`body:not(.g-alerta) .categoria, body.g-alerta .alerta-cat { background: ${bg} !important; padding: 8px 18px !important; border-radius: 10px !important; display: inline-flex !important; align-items: center !important; gap: 10px !important; width: fit-content !important; }`);
    }
    if (fg) regras.push(`.categoria, .alerta-cat, .alerta-cat svg, .categoria svg { color: ${fg} !important; }`);
    if (typeof negrito === 'boolean') regras.push(`.categoria { font-weight: ${negrito ? '800' : '500'} !important; }`);
    if (escala) regras.push(`.categoria { font-size: calc(var(--fs-cat) * ${(escala / 100).toFixed(2)}) !important; }`);
  }

  if (estilos.titulo) {
    const { bg, fg, negrito, escala } = estilos.titulo;
    if (bg) regras.push(`.titulo { background: ${bg} !important; padding: 10px 18px !important; border-radius: 12px !important; }`);
    if (fg) regras.push(`.titulo { color: ${fg} !important; }`);
    if (typeof negrito === 'boolean') regras.push(`.titulo { font-weight: ${negrito ? '800' : '500'} !important; }`);
    if (escala) regras.push(`.titulo { font-size: calc(var(--fs-titulo) * ${(escala / 100).toFixed(2)}) !important; }`);
  }

  if (estilos.destaque) {
    const { bg, fg, negrito, escala } = estilos.destaque;
    const selBox = '.destaque-linha, .bloco-prazo, .chip-versao, .doc-ref, .faixa-versao, .quando';
    if (bg) {
      regras.push(`${selBox} { background: ${bg} !important; border-color: ${bg} !important; }`);
      regras.push(`.destaque-linha, .doc-ref { padding: 8px 16px !important; border-radius: 10px !important; display: inline-flex !important; align-items: center !important; gap: 6px !important; width: fit-content !important; }`);
    }
    if (fg) {
      regras.push(`${selBox}, ${selBox} strong, ${selBox} span, ${selBox} svg { color: ${fg} !important; }`);
    }
    if (typeof negrito === 'boolean') {
      regras.push(`${selBox}, ${selBox} strong, ${selBox} span { font-weight: ${negrito ? '800' : '500'} !important; }`);
    }
    if (escala) {
      const f = (escala / 100).toFixed(2);
      regras.push(`.destaque-linha, .chip-versao, .doc-ref, .quando-valor { font-size: calc(var(--fs-rotulo) * ${f}) !important; }`);
      regras.push(`.bloco-prazo .prazo-data { font-size: calc(var(--fs-prazo) * ${f}) !important; }`);
    }
  }

  const aplicarBloco = (sel, est, varBase) => {
    if (!est) return;
    const { bg, fg, negrito, escala } = est;
    if (bg) regras.push(`${sel} { background: ${bg} !important; padding: var(--pad, 20px 24px) !important; border-radius: var(--raio-p, 12px) !important; }`);
    if (fg) regras.push(`${sel} .rotulo, ${sel} .txt, ${sel} .lista-itens li { color: ${fg} !important; }`);
    if (typeof negrito === 'boolean') regras.push(`${sel} .txt, ${sel} .lista-itens li { font-weight: ${negrito ? '700' : '400'} !important; }`);
    if (escala) regras.push(`${sel} .txt, ${sel} .lista-itens li { font-size: calc(${varBase} * ${(escala / 100).toFixed(2)}) !important; }`);
  };

  aplicarBloco('.lead, .linha-alerta:not(.acao), .lista-novidades, .doc-secao:first-of-type, .resposta, .comunicado, .col:not(.col2)', estilos.bloco1, 'var(--fs-lead, var(--fs-bloco))');
  aplicarBloco('.importa, .linha-alerta.acao, .ganho, .doc-secao:nth-of-type(2), .dica, .comunicado2, .col.col2', estilos.bloco2, 'var(--fs-bloco)');

  if (estilos.rodape) {
    const { bg, fg, negrito, escala } = estilos.rodape;
    if (bg) regras.push(`.rodape { background: ${bg} !important; border-color: ${bg} !important; }`);
    if (fg) regras.push(`.rodape-titulo, .rodape-texto { color: ${fg} !important; }`);
    if (typeof negrito === 'boolean') regras.push(`.rodape-titulo, .rodape-texto { font-weight: ${negrito ? '800' : '500'} !important; }`);
    if (escala) {
      const f = (escala / 100).toFixed(2);
      regras.push(`.rodape-titulo { font-size: calc(18px * ${f}) !important; } .rodape-texto { font-size: calc(24px * ${f}) !important; }`);
    }
  }

  return regras.length ? `<style id="estilos-tags-usuario">\n${regras.join('\n')}\n</style>` : '';
}

function montarHtmlGrupo({ grupo, tema, sistema, conteudo = {}, titulo = '', resumo = '', dataLabel = '', fonteNome = '', modelo = null }) {
  const g = arteGrupos.obterGrupo(grupo);
  const c = conteudo || {};
  const logos = carregarLogos();
  const ehSoftExpert = normalizarSistema(sistema) === 'SoftExpert Suite';
  const ehEscuro = tema === 'escuro';
  const lim = arteGrupos.LIMITES_CONTEUDO;
  const texto = (campo, padrao) => {
    const v = c[campo];
    const final = (v === undefined || v === null) ? padrao : v;
    return String(final || '').replace(/\r\n?/g, '\n').trim().slice(0, lim[campo] || 480);
  };
  // Regra da tela: campo vazio = padrão. Só Bloco 2 e Destaque vazios escondem o elemento.
  const rotulo = (campo, padrao) => texto(campo, '') || String(padrao || '').trim().slice(0, lim[campo] || 480);

  const blocosResumo = arteGrupos.dividirResumoEmBlocos(resumirTexto(resumo, 980));
  const tituloFinal = rotulo('titulo', String(titulo || '').trim()) || 'Atualização técnica';
  const b1 = rotulo('bloco1Texto', blocosResumo.bloco1Texto) || 'Confira os detalhes no link oficial.';
  const b2 = texto('bloco2Texto', blocosResumo.bloco2Texto);
  const destaque = g.usaDestaque ? texto('destaque', '') : '';
  const mostrarSistema = c.mostrarSistema !== undefined ? Boolean(c.mostrarSistema) : g.mostrarSistemaPadrao !== false;

  const j2aUri = modelo?.logoEmpresaDataUri || (ehEscuro ? logos.j2aEscuro : logos.j2aClaro);
  const marcaSistemaUri = modelo?.logoSistemaDataUri || (ehSoftExpert ? logos.softexpert : logos.totvs);
  const fontePadrao = fonteNome || (ehSoftExpert ? 'Release Notes SoftExpert' : 'Central de Atendimento TOTVS');
  const rodapePadrao = ehSoftExpert ? 'Apoio especializado SoftExpert para sua equipe' : 'Apoio especializado Protheus para sua equipe';

  const substituicoes = {
    '{{classeTema}}': ehEscuro ? 'tema-escuro' : 'tema-claro',
    '{{classeDensidade}}': calcularDensidadeGrupo(tituloFinal, b1, b2, destaque),
    '{{classeSistema}}': mostrarSistema ? (ehSoftExpert ? 'softexpert' : 'protheus') : 'institucional',
    '{{classeBloco2}}': b2 ? '' : 'oculto',
    '{{classeGrid}}': b2 ? '' : 'so-bloco1',
    '{{classeDestaque}}': destaque ? '' : 'oculto',
    '{{logoSistema}}': mostrarSistema ? `<img src="${marcaSistemaUri}" alt="${escaparHtml(sistema)}">` : '',
    '{{sistemaSubtitulo}}': mostrarSistema ? (ehSoftExpert ? 'SUITE' : 'PROTHEUS') : '',
    '{{data}}': escaparHtml(rotulo('data', formatarDataBr(dataLabel))),
    '{{categoria}}': escaparHtml(rotulo('chamada', modelo?.kicker || g.chamada)),
    '{{titulo}}': escaparHtml(tituloFinal),
    '{{destaque}}': escaparHtml(destaque),
    '{{destaqueRotulo}}': escaparHtml(destaque ? rotulo('destaqueRotulo', g.destaqueRotulo) : ''),
    '{{bloco1Titulo}}': escaparHtml(rotulo('bloco1Titulo', g.bloco1)),
    '{{bloco1Texto}}': escaparHtml(b1),
    '{{bloco2Titulo}}': escaparHtml(b2 ? rotulo('bloco2Titulo', g.bloco2) : ''),
    '{{bloco2Texto}}': escaparHtml(b2),
    '{{fonte}}': escaparHtml(rotulo('fonte', fontePadrao)),
    '{{rodapeTitulo}}': escaparHtml(rotulo('rodapeTitulo', modelo?.ctaTitulo || 'J2A Consultoria')),
    '{{rodapeTexto}}': escaparHtml(rotulo('rodapeTexto', modelo?.ctaTexto || rodapePadrao)),
    '{{logoEmpresa}}': `<img src="${j2aUri}" alt="J2A Consultoria">`,
    '{{selo}}': escaparHtml(rotulo('selo', arteGrupos.TEXTOS_COMUNS.selo)),
    '{{fonteRotulo}}': escaparHtml(rotulo('fonteRotulo', arteGrupos.TEXTOS_COMUNS.fonteRotulo)),
    '{{linkTexto}}': escaparHtml(rotulo('linkTexto', arteGrupos.TEXTOS_COMUNS.linkTexto)),
    '{{assuntoRotulo}}': escaparHtml(rotulo('assuntoRotulo', arteGrupos.TEXTOS_COMUNS.assuntoRotulo)),
  };

  let html = carregarTemplateHtml(path.join('grupos', `${g.chave}.html`));
  for (const [chave, valor] of Object.entries(substituicoes)) {
    html = html.split(chave).join(valor);
  }
  // Em Atualização, texto corrido (1 linha) vira parágrafo normal; 2+ linhas viram lista real (1 check por item).
  if (g.chave === 'atualizacao') {
    const linhasB1 = b1.split('\n').map(l => l.trim()).filter(Boolean);
    if (linhasB1.length >= 2) {
      const lis = linhasB1.map(l => `<li>${escaparHtml(l)}</li>`).join('');
      html = html.replace(/<p class="txt">[\s\S]*?<\/p>/, `<ul class="lista-itens">${lis}</ul>`);
    }
  }
  // Modelo personalizado: só a cor de destaque substitui a cor do grupo.
  // Cor de fundo, cor de texto e imagem de fundo não se aplicam aos layouts por grupo (contraste e silhueta).
  const cor = /^#[0-9a-fA-F]{6}$/.test(String(modelo?.corDestaque || '')) ? modelo.corDestaque : '';
  if (cor) {
    const css = `<style>body.tema-claro, body.tema-escuro { --cor-grupo: ${cor} !important; --cor-grupo-texto: ${cor} !important; --cor-grupo-preenchido: ${cor} !important; --cor-grupo-suave: color-mix(in srgb, ${cor} 12%, transparent) !important; --cor-grupo-borda: color-mix(in srgb, ${cor} 40%, transparent) !important; }</style>`;
    html = html.replace('</head>', `${css}\n</head>`);
  }
  const cssDestaqueLongo = gerarCssDestaqueLongo(destaque);
  if (cssDestaqueLongo) {
    html = html.replace('</head>', `${cssDestaqueLongo}\n</head>`);
  }
  const cssTags = gerarCssEstilosTags(c.estilos);
  if (cssTags) {
    html = html.replace('</head>', `${cssTags}\n</head>`);
  }
  return html;
}

function montarHtmlCard(opcoes) {
  if (opcoes?.grupo) {
    return montarHtmlGrupo(opcoes);
  }
  if (opcoes?.estilo && NOVOS_TEMPLATES[opcoes.estilo]) {
    return montarHtmlTemplateArquivo(opcoes.estilo, opcoes);
  }
  if (opcoes?.estilo === 'editorial') {
    return montarHtmlEditorial(opcoes);
  }
  const { sistema, tema, perfilPost = 'boletim', chamada = '', rodapeTitulo = '', rodapeTexto = '', titulo, resumo, dataLabel, fonteNome, modelo = null } = opcoes;
  const perfil = obterPerfilPost(perfilPost);
  const logos = carregarLogos();
  const ehSoftExpert = normalizarSistema(sistema) === 'SoftExpert Suite';
  const temaEfetivo = modelo?.temaBase || tema;
  const ehEscuro = temaEfetivo === 'escuro';

  const tituloSafe = escaparHtml(String(titulo || '').trim().slice(0, 180) || 'Atualização técnica');
  const resumoSafe = escaparHtml(resumirTexto(resumo, 480) || 'Confira os detalhes técnicos desta atualização no link oficial.');
  const dataSafe = escaparHtml(formatarDataBr(dataLabel));
  const fonteSafe = escaparHtml(String(fonteNome || (ehSoftExpert ? 'Release Notes SoftExpert' : 'Central de Atendimento TOTVS')).slice(0, 80));

  const fontSizeTitulo = tituloSafe.length > 95 ? 44 : tituloSafe.length > 65 ? 50 : 58;
  const fontSizeResumo = resumoSafe.length > 260 ? 25 : resumoSafe.length > 180 ? 27 : 30;
  const j2aUri = modelo?.logoEmpresaDataUri || (ehEscuro ? logos.j2aEscuro : logos.j2aClaro);
  const marcaSistemaUri = modelo?.logoSistemaDataUri || (ehSoftExpert ? logos.softexpert : logos.totvs);
  const subtituloSistema = ehSoftExpert ? 'Suite' : 'Protheus';
  const chamadaCustom = String(chamada || '').trim().slice(0, 180);
  const rodapeTituloCustom = String(rodapeTitulo || '').trim().slice(0, 80);
  const rodapeTextoCustom = String(rodapeTexto || '').trim().slice(0, 120);
  const kicker = escaparHtml(chamadaCustom || modelo?.kicker || (opcoes?.perfilPost ? perfil.tag : (ehSoftExpert ? 'Release Notes • Novidades' : 'Boletim Técnico • Atualização')));
  const ctaTitulo = escaparHtml(rodapeTituloCustom || modelo?.ctaTitulo || 'J2A Consultoria');
  const ctaTexto = escaparHtml(rodapeTextoCustom || modelo?.ctaTexto || (ehSoftExpert
    ? 'Quer aplicar essas novidades? Fale com a J2A'
    : 'Precisa de apoio na atualização? Fale conosco'));

  const bgBody = modelo?.imagemFundoDataUri
    ? `url('${modelo.imagemFundoDataUri}') center/cover no-repeat`
    : (modelo?.corFundo
      ? modelo.corFundo
      : (ehEscuro ? 'linear-gradient(155deg, #0b1635 0%, #132554 55%, #0e1d44 100%)' : '#f8fafc'));
  const corTexto = modelo?.corTexto || (ehEscuro ? '#ffffff' : '#0f172a');
  const corResumo = modelo?.corTexto || (ehEscuro ? '#e2e8f0' : '#334155');
  const corMeta = ehEscuro ? '#cbd5e1' : '#64748b';
  const corMetaForte = modelo?.corTexto || (ehEscuro ? '#e2e8f0' : '#1e293b');
  const corKicker = modelo?.corDestaque || (ehEscuro ? '#38bdf8' : '#0284c7');
  const corBordaCard = modelo?.corDestaque || (ehEscuro ? '#00aeef' : (ehSoftExpert ? '#2563eb' : '#0284c7'));
  const bgCard = ehEscuro ? 'rgba(15, 23, 42, 0.58)' : 'rgba(255, 255, 255, 0.94)';
  const bordaCard = ehEscuro ? 'rgba(255, 255, 255, 0.16)' : '#e2e8f0';

  const badgeBg = ehSoftExpert
    ? '#ffffff'
    : (ehEscuro ? 'rgba(255, 255, 255, 0.08)' : '#0f172a');
  const badgeBorder = ehSoftExpert
    ? '1.5px solid #dbeafe'
    : (ehEscuro ? '1.5px solid rgba(56, 189, 248, 0.35)' : 'none');
  const badgeSepColor = ehSoftExpert ? '#cbd5e1' : 'rgba(255, 255, 255, 0.28)';
  const badgeTextColor = ehSoftExpert ? '#1d4ed8' : (ehEscuro ? '#7dd3fc' : '#38bdf8');

  const decoracaoFundo = modelo?.imagemFundoDataUri
    ? ''
    : (ehSoftExpert
      ? `<svg style="position:absolute;top:-90px;right:-90px;width:460px;height:460px;opacity:${ehEscuro ? '0.08' : '0.08'};pointer-events:none" viewBox="0 0 100 100"><polygon points="50,3 93,27 93,73 50,97 7,73 7,27" fill="${ehEscuro ? '#38bdf8' : '#1d4ed8'}"/></svg>
         <svg style="position:absolute;bottom:110px;left:-120px;width:340px;height:340px;opacity:0.06;pointer-events:none" viewBox="0 0 100 100"><polygon points="50,3 93,27 93,73 50,97 7,73 7,27" fill="${ehEscuro ? '#2563eb' : '#0284c7'}"/></svg>`
      : `<div style="position:absolute;inset:0;background-image:linear-gradient(rgba(${ehEscuro ? '56,189,248,0.06' : '14,165,233,0.05'}) 1px,transparent 1px),linear-gradient(90deg,rgba(${ehEscuro ? '56,189,248,0.06' : '14,165,233,0.05'}) 1px,transparent 1px);background-size:54px 54px;pointer-events:none"></div>`);

  const footerStyle = ehEscuro
    ? 'background:#1b2856;border:1.5px solid rgba(255,255,255,0.14);border-radius:22px;padding:22px 32px;box-shadow:0 12px 32px rgba(0,0,0,0.22);'
    : 'background:#ffffff;border:1.5px solid #e2e8f0;border-radius:22px;padding:24px 34px;box-shadow:0 10px 28px rgba(15,23,42,0.04);';

  const logoBoxStyle = '';

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="UTF-8"><style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1080px; height: 1350px;
    font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, sans-serif;
    background: ${bgBody}; color: ${corTexto};
    position: relative; overflow: hidden;
    display: flex; flex-direction: column; justify-content: space-between;
    padding: 58px 68px 52px;
  }
  .top-stripe {
    position: absolute; top: 0; left: 0; right: 0; height: 14px;
    background: linear-gradient(90deg, #0284c7 0%, #2563eb 60%, #e11d48 100%);
  }
  .top-row { position: relative; z-index: 2; display: flex; justify-content: space-between; align-items: center; }
  .badge-sistema {
    display: inline-flex; align-items: center; gap: 14px;
    background: ${badgeBg}; border: ${badgeBorder};
    padding: 13px 24px; border-radius: 14px;
    box-shadow: 0 8px 20px rgba(15, 23, 42, 0.12);
  }
  .badge-sistema img { height: ${ehSoftExpert ? 34 : 30}px; width: auto; display: block; image-rendering: -webkit-optimize-contrast; }
  .badge-sep { width: 1.5px; height: 26px; background: ${badgeSepColor}; }
  .badge-sistema span {
    font-size: 22px; font-weight: 800; letter-spacing: 0.06em;
    text-transform: uppercase; color: ${badgeTextColor};
  }
  .date-pill {
    font-size: 22px; font-weight: 600;
    color: ${ehEscuro ? '#cbd5e1' : '#475569'};
    background: ${ehEscuro ? 'rgba(255,255,255,0.08)' : '#ffffff'};
    border: 1.5px solid ${ehEscuro ? 'rgba(255,255,255,0.16)' : '#e2e8f0'};
    padding: 12px 24px; border-radius: 12px;
  }
  .content { position: relative; z-index: 2; flex: 1; display: flex; flex-direction: column; justify-content: space-evenly; padding: 20px 0; }
  .kicker {
    font-size: ${chamadaCustom.length > 75 ? 23 : 26}px; font-weight: 800; text-transform: ${chamadaCustom ? 'none' : 'uppercase'};
    letter-spacing: ${chamadaCustom ? '0.02em' : '0.1em'}; color: ${corKicker}; margin-bottom: 24px;
    white-space: pre-wrap; line-height: 1.35; overflow-wrap: anywhere;
  }
  h1 {
    font-size: ${fontSizeTitulo}px; line-height: 1.15; font-weight: 800;
    letter-spacing: -0.02em; color: ${corTexto}; margin-bottom: 34px;
    overflow-wrap: break-word;
  }
  .card-resumo {
    position: relative; overflow: hidden;
    background: ${bgCard}; border: 1.5px solid ${bordaCard};
    border-radius: 22px;
    padding: 36px 40px 36px 46px; min-height: 240px;
    display: flex; align-items: center;
    box-shadow: ${ehEscuro ? '0 14px 36px rgba(0, 0, 0, 0.22)' : '0 20px 45px rgba(15, 23, 42, 0.06)'};
  }
  .card-resumo::before {
    content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 9px;
    background: ${corBordaCard};
  }
  .card-resumo p { font-size: ${fontSizeResumo}px; line-height: 1.48; color: ${corResumo}; font-weight: 400; overflow-wrap: break-word; white-space: pre-wrap; width: 100%; }
  .meta-fonte { margin-top: 28px; font-size: 22px; color: ${corMeta}; font-weight: 500; }
  .meta-fonte strong { color: ${corMetaForte}; font-weight: 700; }
  .footer { position: relative; z-index: 2; display: flex; justify-content: space-between; align-items: center; ${footerStyle} }
  .footer-cta { display: flex; flex-direction: column; gap: 6px; padding-right: 16px; }
  .footer-cta span { font-size: 19px; color: ${corMeta}; text-transform: uppercase; letter-spacing: 0.08em; font-weight: 700; }
  .footer-cta strong { font-size: 26px; color: ${corTexto}; font-weight: 800; }
  .logo-box { ${logoBoxStyle} }
  .logo-box img { height: 78px; width: auto; display: block; image-rendering: -webkit-optimize-contrast; }
</style></head>
<body>
  <div class="top-stripe"></div>
  ${decoracaoFundo}
  <div class="top-row">
    <div class="badge-sistema">
      <img src="${marcaSistemaUri}" alt="${escaparHtml(sistema)}">
      <div class="badge-sep"></div>
      <span>${subtituloSistema}</span>
    </div>
    <div class="date-pill">${dataSafe}</div>
  </div>
  <div class="content">
    <div class="kicker">${kicker}</div>
    <h1>${tituloSafe}</h1>
    <div class="card-resumo"><p>${resumoSafe}</p></div>
    <div class="meta-fonte">Fonte oficial: <strong>${fonteSafe}</strong> • Link completo na legenda</div>
  </div>
  <div class="footer">
    <div class="footer-cta">
      <span>${ctaTitulo}</span>
      <strong>${ctaTexto}</strong>
    </div>
    <div class="logo-box"><img src="${j2aUri}" alt="J2A Consultoria"></div>
  </div>
</body>
</html>`;
}

function navegadoresInstalados() {
  const encontrados = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean).filter(p => { try { return fs.existsSync(p); } catch (_) { return false; } });
  return [...new Set(encontrados), null];
}

async function abrirNavegador() {
  const falhas = [];
  for (const executablePath of navegadoresInstalados()) {
    try {
      return await puppeteer.launch({
        headless: 'new',
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--no-first-run', '--disable-extensions'],
        ...(executablePath ? { executablePath } : {}),
      });
    } catch (err) {
      falhas.push(`${executablePath || 'puppeteer'}: ${String(err.message).split('\n')[0]}`);
    }
  }
  throw Object.assign(new Error(`Nenhum navegador disponível para gerar a arte (${falhas.join('; ')}).`), { status: 500 });
}

const SELETORES_REGIOES_ARTE = Object.freeze({
  logoSistema: '.pilula-sistema',
  data: '.data',
  capa: '.release-cab, .cartaz, .pergunta, body:not(.g-atualizacao):not(.g-informativo):not(.g-curiosidade) .grupo-titulo',
  chamada: 'body:not(.g-alerta) .categoria, body.g-alerta .alerta-cat',
  titulo: '.titulo',
  destaque: '.destaque-linha, .bloco-prazo, .chip-versao, .doc-ref, .faixa-versao, .quando',
  bloco1: '.lead, .linha-alerta:not(.acao), .lista-novidades, .doc-secao:first-of-type, .resposta, .comunicado, .col:not(.col2)',
  bloco2: '.importa, .linha-alerta.acao, .ganho, .doc-secao:nth-of-type(2), .dica, .comunicado2, .col.col2',
  fonte: '.linha-fonte',
  rodape: '.rodape',
  rodapeTxt: '.rodape-txt',
  logoEmpresa: '.rodape-logo',
});

async function coletarRegioesArte(page) {
  return page.evaluate((seletores) => {
    const W = 1080;
    const H = 1350;
    const pct = (val, total) => Math.round((val / total) * 10000) / 100;
    const saida = {};
    for (const [chave, sel] of Object.entries(seletores)) {
      const el = document.querySelector(sel);
      if (!el || el.classList.contains('oculto')) continue;
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) continue;
      saida[chave] = {
        x: Math.max(0, pct(r.left, W)),
        y: Math.max(0, pct(r.top, H)),
        w: Math.min(100, pct(r.width, W)),
        h: Math.min(100, pct(r.height, H)),
      };
    }
    return saida;
  }, SELETORES_REGIOES_ARTE);
}

// Executado pelo Chromium. A largura das letras e as quebras de linha variam
// mesmo entre textos com o mesmo número de caracteres.
function ajustarTextosDaArte() {
  if (!document.querySelector('body[class*="g-"] .miolo')) return '';
  const areas = document.querySelectorAll('.topo, .miolo, .linha-fonte, .rodape');
  function excesso() {
    for (const area of areas) {
      const limite = area.getBoundingClientRect();
      const textos = document.createTreeWalker(area, NodeFilter.SHOW_TEXT);
      const faixa = document.createRange();
      while (textos.nextNode()) {
        const no = textos.currentNode;
        if (!no.textContent.trim() || no.parentElement.closest('[aria-hidden="true"]')) continue;
        faixa.selectNodeContents(no);
        for (const r of faixa.getClientRects()) {
          if (r.width && (r.left < limite.left - 2 || r.right > limite.right + 2 ||
              r.top < limite.top - 2 || r.bottom > limite.bottom + 2)) {
            return no.parentElement;
          }
        }
      }
    }
    return null;
  }
  if (!excesso()) return '';
  document.body.classList.remove('densidade-media');
  document.body.classList.add('densidade-alta');
  if (!excesso()) return '';
  const estilo = document.createElement('style');
  estilo.textContent = 'body .miolo { padding-block: 6px } .miolo .esp { min-height: 6px } .miolo .txt { line-height: 1.28 !important } .linha-fonte .link { white-space: normal; max-width: 50%; overflow-wrap: anywhere } .rodape-txt { gap: 2px } .rodape-texto { font-size: 21px; line-height: 1.15 }';
  document.head.append(estilo);
  const fora = excesso();
  if (!fora) return '';
  if (fora.closest('.rodape')) return 'do rodapé';
  if (fora.closest('.linha-fonte')) return 'da fonte ou do link';
  if (fora.closest('.topo')) return 'do cabeçalho';
  return 'do título, do destaque ou dos blocos';
}

async function renderizarArteComRegioes(opcoes) {
  const html = montarHtmlCard(opcoes);
  const browser = await abrirNavegador();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1080, height: 1350, deviceScaleFactor: 2 });
    await page.setContent(html, { waitUntil: 'load' });
    const excesso = await page.evaluate(ajustarTextosDaArte);
    if (excesso) throw Object.assign(new Error('O texto não cabe na imagem. Reduza o conteúdo ' + excesso + ' ou as quebras de linha e atualize a prévia.'), { status: 400 });
    const [png, regioes] = await Promise.all([
      page.screenshot({ type: 'png' }),
      coletarRegioesArte(page),
    ]);
    return { png, regioes };
  } finally {
    await browser.close();
  }
}

async function renderizarImagemPng(opcoes) {
  const { png } = await renderizarArteComRegioes(opcoes);
  return png;
}

function ehAtualizacao(titulo) {
  const texto = String(titulo || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return /\b(patch|release|atualizacao)\b/.test(texto)
    && !/\b(fim|final|termino|encerramento|descontinua\w*|expira\w*|migracao|fora de suporte|sem suporte)\b/.test(texto);
}

function textoRespostaIA(resposta) {
  if (resposta?.truncado) return '';
  const texto = typeof resposta === 'string' ? resposta : resposta?.texto;
  return typeof texto === 'string' ? texto.trim() : '';
}

// A fonte do registro é a referência para o link, inclusive na reescrita.
function finalizarLegenda(texto, registro) {
  if (typeof texto !== 'string') return '';
  const link = String(registro?.url || '').trim();
  const soft = normalizarSistema(registro?.sistema) === 'SoftExpert Suite';
  const tags = new Map();
  function incluir(tag) {
    const chave = tag.toLowerCase();
    if (!tags.has(chave) && tags.size < 5) tags.set(chave, tag);
  }
  incluir('#J2AConsultoria');
  if (!soft) incluir('#TOTVS');
  incluir(soft ? '#SoftExpertSuite' : '#Protheus');
  const corpo = texto.replace(/https?:\/\/\S+/gi, '')
    .replace(/^[ \t]*🔗.*$/gm, '')
    .replace(/(^|\s)(#[\p{L}][\p{L}\p{N}_]*)/gu, (_, espaco, tag) => {
      incluir(tag);
      return espaco;
    })
    .replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  if (!/\p{L}/u.test(corpo)) return '';
  if (ehAtualizacao(registro?.titulo) && tags.size < 4) incluir('#AtualizacaoDeSistema');
  if (soft && tags.size < 4) incluir('#SoftExpert');
  if (tags.size < 4) incluir('#SuporteTecnico');
  return [corpo, link ? '🔗 Confira os detalhes na fonte oficial\n' + link : '', [...tags.values()].join(' ')].filter(Boolean).join('\n\n');
}

function gerarLegendaPadrao(registro) {
  const sistema = normalizarSistema(registro?.sistema);
  const titulo = String(registro?.titulo || '').trim();
  const conteudo = String(registro?.conteudo || '').trim();
  const repeteTitulo = conteudo === titulo || conteudo.startsWith(titulo + '\n') || conteudo.startsWith(titulo + '\r\n');
  const resumo = require('./noticias-texto-artigo').resumoCartao(repeteTitulo ? conteudo.slice(titulo.length) : conteudo, titulo, 1400);
  const data = registro?.publicada_em ? formatarDataBr(registro.publicada_em) : '';
  const atualizacao = ehAtualizacao(titulo);
  const assunto = titulo.replace(new RegExp('^' + sistema + '\\s*[|–—:-]\\s*', 'i'), '')
    .replace(/^patch\s+(?=\d)/i, 'Atualização ');
  const cabecalho = assunto.toLowerCase().startsWith(sistema.toLowerCase())
    ? assunto : [sistema, assunto].filter(Boolean).join(' | ');
  return finalizarLegenda([
    `${atualizacao ? '🚀' : '📌'} ${cabecalho}${data && !titulo.includes(data) ? ' (' + data + ')' : ''}`,
    resumo,
    atualizacao ? 'Antes de atualizar, confira se a mudança afeta as rotinas que você usa e teste essas rotinas em homologação.' : '',
    '🤝 Quer entender o que isso muda no seu dia a dia? Conte com a equipe da J2A Consultoria!',
  ].filter(Boolean).join('\n\n'), registro);
}

const VOZ_J2A = 'Escreva em português do Brasil como alguém da equipe técnica da J2A Consultoria conversando com você, cliente. Use frases curtas, voz ativa e palavras simples. Evite propaganda, jargão comercial e promessas.';
const PRECISAO_J2A = 'Use apenas fatos da fonte. Preserve versões, datas relevantes, módulos, condições e exceções. Não invente benefícios, urgência, obrigações ou garantias. Explique siglas pouco conhecidas quando possível.';

function regrasLegendaIA(sistema, link) {
  return [
    'Legenda para LinkedIn e Instagram, em texto simples, sem asteriscos, com parágrafos curtos separados por uma linha em branco. Use até 2.200 caracteres incluindo link e hashtags, sem preencher espaço com repetições.',
    `- Abra com um emoji adequado e um título curto no formato "${sistema} | assunto". Para um patch, use 🚀 e "Atualização" com a versão exata.`,
    '- Comece pelo que interessa a quem usa o sistema. Em uma atualização, diga quem a disponibilizou e o que mudou. Em outros temas, vá direto ao fato, à dúvida ou ao prazo.',
    '- Explique em que situação isso afeta você. Para uma correção, descreva o problema observado, quem era afetado e o que foi corrigido, quando informado.',
    '- Se houver uma ação útil, sugira um próximo passo específico. Diferencie recomendação da J2A de exigência da fonte. Para atualizações, sugira testar a rotina afetada em homologação antes de atualizar a produção.',
    '- Feche com 🤝 e uma pergunta ligada ao assunto, oferecendo ajuda de forma natural. Exemplo de tom: “Precisa de ajuda para testar essa mudança? Conte com a nossa equipe!” Varie conforme o tema.',
    link ? `- Antes das hashtags, use 🔗 com um convite breve e na linha seguinte este link oficial uma única vez: ${link}` : '- Sem link disponível, omita o convite à leitura e não inclua URLs.',
    '- Termine com 4 a 5 hashtags relevantes, incluindo #J2AConsultoria, o produto e o tema.',
  ];
}

async function reescreverLegendaComIA(empresaId, registro, legendaAtual) {
  const { keys, cfg } = aiConfig.resolverKeysEOrdem(empresaId);
  if (!Object.values(keys).some(Boolean)) {
    throw Object.assign(new Error('Nenhum provedor de IA configurado para esta empresa.'), { status: 400 });
  }
  const sistema = normalizarSistema(registro?.sistema);
  const link = String(registro?.url || '').trim();
  const systemPrompt = [
    VOZ_J2A,
    PRECISAO_J2A,
    'Reescreva o rascunho atual. Preserve os detalhes úteis compatíveis com a fonte, mesmo ao substituir uma abertura ou um encerramento comercial.',
    ...regrasLegendaIA(sistema, link),
    '- Retorne APENAS o texto final da legenda, sem aspas ou explicações.',
  ].filter(Boolean).join('\n');

  const userPrompt = JSON.stringify({
    sistema,
    titulo: registro?.titulo || '',
    data: registro?.publicada_em ? formatarDataBr(registro.publicada_em) : '',
    conteudo: limparConteudoBruto(registro?.conteudo, registro?.titulo).slice(0, 4500),
    rascunhoAtual: String(legendaAtual || ''),
  });

  const resposta = await aiProvider.chamarIA(keys, cfg, systemPrompt, userPrompt, [], {
    maxTokens: 1350,
    temperature: 0.4,
    timeoutMs: 25000,
    totalTimeoutMs: 35000,
    maxProviderRounds: 1,
  });
  const texto = finalizarLegenda(textoRespostaIA(resposta), registro);
  if (!texto || texto.length > 2200) throw Object.assign(new Error('A IA não retornou uma legenda válida de até 2.200 caracteres. Tente novamente.'), { status: 502 });
  return texto;
}

function extrairJsonObjeto(texto) {
  const m = /\{[\s\S]*\}/.exec(String(texto || ''));
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch (_) { return null; }
}

function limparConteudoBruto(conteudo, titulo) {
  // Remove menu/navegação da Central de Atendimento TOTVS e o "Tempo aproximado para leitura".
  return require('./noticias-texto-artigo').limparTextoArtigo(conteudo, titulo);
}

async function prepararPostComIA(empresaId, registro, grupoChave = 'boletim') {
  const sistema = normalizarSistema(registro?.sistema);
  const grupo = arteGrupos.obterGrupo(grupoChave);
  const titulo = String(registro?.titulo || '').trim();
  const link = String(registro?.url || '').trim();
  const conteudoLimpo = limparConteudoBruto(registro?.conteudo || '', titulo);

  const { keys, cfg } = aiConfig.resolverKeysEOrdem(empresaId);
  const semIA = () => {
    const resumoCard = require('./noticias-texto-artigo').resumoCartao(conteudoLimpo || titulo, titulo, arteGrupos.LIMITES_CONTEUDO.bloco1Texto);
    return {
      usouIA: false,
      resumoCard,
      ...arteGrupos.dividirResumoEmBlocos(resumoCard),
      destaque: '',
      legenda: gerarLegendaPadrao(registro),
    };
  };
  if (!Object.values(keys).some(Boolean)) return semIA();

  const systemPrompt = [
    VOZ_J2A,
    PRECISAO_J2A,
    `Analise o documento abaixo sobre ${sistema} para uma arte do grupo "${grupo.nome}" e retorne APENAS um objeto JSON válido:`,
    '{"tituloCard":"...","destaque":"...","bloco1":"...","bloco2":"...","legenda":"..."}',
    '',
    ...regrasBlocosIA(grupo),
    '',
    'Regras para "legenda" (texto que acompanha o post no LinkedIn e Instagram):',
    ...regrasLegendaIA(sistema, link),
  ].filter(Boolean).join('\n');

  const userPrompt = JSON.stringify({
    sistema,
    titulo,
    data: registro?.publicada_em ? formatarDataBr(registro.publicada_em) : '',
    conteudo: conteudoLimpo.slice(0, 4500),
  });

  try {
    const resposta = await aiProvider.chamarIA(keys, cfg, systemPrompt, userPrompt, [], {
      maxTokens: 2100,
      temperature: 0.3,
      timeoutMs: 25000,
      totalTimeoutMs: 35000,
      maxProviderRounds: 1,
    });
    const parsed = extrairJsonObjeto(textoRespostaIA(resposta));
    const blocos = extrairBlocosIA(parsed, grupo);
    const legenda = finalizarLegenda(parsed?.legenda, registro);
    if (blocos.bloco1Texto && legenda && legenda.length <= 2200) {
      return {
        usouIA: true,
        ...blocos,
        tituloCard: blocos.tituloCard || resumirTexto(titulo, arteGrupos.LIMITES_CONTEUDO.titulo - 3),
        resumoCard: [blocos.bloco1Texto, blocos.bloco2Texto].filter(Boolean).join('\n\n'),
        legenda,
      };
    }
  } catch (err) {
    console.warn('[IA Service] Falha ao preparar post com IA, usando fallback:', err.message);
  }

  return semIA();
}

// A arte precisa fazer sentido mesmo para quem não abriu a legenda.
function regrasBlocosIA(grupo) {
  const limites = arteGrupos.LIMITES_CONTEUDO;
  return [
    'Regras para a imagem. Escreva para quem usa o sistema no trabalho e pode não conhecer os termos da equipe técnica.',
    `- Em "tituloCard", nomeie a tarefa ou a dúvida e a mudança principal em até ${limites.titulo} caracteres. Evite títulos que tragam apenas códigos ou versões. Use um título completo, sem reticências.`,
    `- "bloco1" corresponde a "${grupo.bloco1}" e "bloco2" a "${grupo.bloco2}".`,
    `- ${grupo.focoIA}`,
    '- Use uma ou duas frases completas por bloco. Ligue a explicação à rotina do leitor. Substitua expressões vagas como "otimiza processos" pela tarefa concreta que mudou.',
    '- Explique o termo técnico pelo que ele faz na rotina. Preserve os nomes que o leitor precisa reconhecer na tela.',
    '- A imagem deve ser compreensível sem a legenda. O segundo bloco deve acrescentar informação. Se faltar base na fonte, deixe "bloco2" vazio em vez de repetir o primeiro ou inventar instruções.',
    '- Sem emojis, hashtags ou convite comercial na imagem.',
    `- Use até ${limites.bloco1Texto} caracteres no bloco 1 e ${limites.bloco2Texto} no bloco 2. Aproveite o espaço para explicar condições e exemplos úteis, sem repetições, excesso de maiúsculas ou linhas vazias.`,
    '- Ignore completamente menus de site, breadcrumbs, listas de produtos (ex.: Cloud E-learning, Fluig, CMNET, Datasul, Logix) ou cabeçalhos de navegação.',
    grupo.usaDestaque
      ? `- "destaque": até ${limites.destaque} caracteres, apenas se o documento trouxer um dado que corresponda ao rótulo "${grupo.destaqueRotulo || 'Destaque'}". Caso contrário, retorne "". A data de publicação, por si só, não indica prazo ou disponibilidade.`
      : '- "destaque": retorne "".',
  ];
}

function extrairBlocosIA(parsed, grupo) {
  if (!parsed || typeof parsed !== 'object') return { bloco1Texto: '', bloco2Texto: '', destaque: '' };
  // Compatibilidade: respostas no formato antigo (resumoCard em 2 parágrafos).
  const antigo = typeof parsed.resumoCard === 'string' ? arteGrupos.dividirResumoEmBlocos(parsed.resumoCard) : null;
  const b1 = parsed.bloco1 ?? antigo?.bloco1Texto ?? '';
  const b2 = parsed.bloco2 ?? antigo?.bloco2Texto ?? '';
  const destaque = grupo.usaDestaque ? (parsed.destaque ?? '') : '';
  if (![b1, b2, destaque].every(v => typeof v === 'string')) return {};
  const bloco1Texto = b1.trim();
  const bloco2Texto = b2.trim();
  const limites = arteGrupos.LIMITES_CONTEUDO;
  if (bloco1Texto.length > limites.bloco1Texto || bloco2Texto.length > limites.bloco2Texto || destaque.trim().length > limites.destaque) {
    throw Object.assign(new Error('A IA gerou texto demais para a arte. Tente gerar novamente.'), { status: 502 });
  }
  const tituloCard = typeof parsed.tituloCard === 'string' ? parsed.tituloCard.trim() : '';
  const valido = tituloCard && tituloCard.length <= limites.titulo && !/(?:…|\.{3})$/.test(tituloCard);
  return { ...(valido ? { tituloCard } : {}), bloco1Texto, bloco2Texto, destaque: destaque.trim() };
}

async function gerarResumoCardComIA(empresaId, registro, grupoChave = 'boletim') {
  const { keys, cfg } = aiConfig.resolverKeysEOrdem(empresaId);
  if (!Object.values(keys).some(Boolean)) {
    throw Object.assign(new Error('Nenhum provedor de IA configurado para esta empresa.'), { status: 400 });
  }
  const sistema = normalizarSistema(registro?.sistema);
  const grupo = arteGrupos.obterGrupo(grupoChave);
  const systemPrompt = [
    VOZ_J2A,
    PRECISAO_J2A,
    `Leia o documento e escreva os textos de uma arte do grupo "${grupo.nome}". Retorne APENAS um objeto JSON válido:`,
    '{"tituloCard":"...","destaque":"...","bloco1":"...","bloco2":"..."}',
    '',
    ...regrasBlocosIA(grupo),
  ].join('\n');
  const userPrompt = JSON.stringify({
    sistema,
    titulo: registro?.titulo || '',
    conteudo: limparConteudoBruto(registro?.conteudo, registro?.titulo).slice(0, 4500),
  });
  const resposta = await aiProvider.chamarIA(keys, cfg, systemPrompt, userPrompt, [], {
    maxTokens: 1100,
    temperature: 0.3,
    timeoutMs: 25000,
    totalTimeoutMs: 35000,
    maxProviderRounds: 1,
  });
  const blocos = extrairBlocosIA(extrairJsonObjeto(textoRespostaIA(resposta)), grupo);
  if (!blocos.bloco1Texto) throw Object.assign(new Error('A IA não retornou um texto válido para os blocos.'), { status: 502 });
  return { ...blocos, resumoCard: [blocos.bloco1Texto, blocos.bloco2Texto].filter(Boolean).join('\n\n') };
}

module.exports = {
  PERFIS_POST,
  NOVOS_TEMPLATES,
  normalizarSistema,
  resumirTexto,
  montarHtmlCard,
  montarHtmlEditorial,
  montarHtmlTemplateArquivo,
  montarHtmlGrupo,
  renderizarImagemPng,
  renderizarArteComRegioes,
  gerarLegendaPadrao,
  reescreverLegendaComIA,
  prepararPostComIA,
  gerarResumoCardComIA,
};
