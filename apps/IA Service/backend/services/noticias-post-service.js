'use strict';

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');
const aiConfig = require('./ai-config-service');
const aiProvider = require('./ai-provider-client');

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

function resumirTexto(texto, limite = 260) {
  const limpo = String(texto || '').replace(/\s+/g, ' ').trim();
  if (limpo.length <= limite) return limpo;
  const corte = limpo.slice(0, limite);
  const ultimoEspaco = corte.lastIndexOf(' ');
  return `${(ultimoEspaco > 140 ? corte.slice(0, ultimoEspaco) : corte).trim()}...`;
}

function montarHtmlCard({ sistema, tema, titulo, resumo, dataLabel, fonteNome, modelo = null }) {
  const logos = carregarLogos();
  const ehSoftExpert = normalizarSistema(sistema) === 'SoftExpert Suite';
  const temaEfetivo = modelo?.temaBase || tema;
  const ehEscuro = temaEfetivo === 'escuro';

  const tituloSafe = escaparHtml(String(titulo || '').trim().slice(0, 180) || 'Atualização técnica');
  const resumoSafe = escaparHtml(resumirTexto(resumo, 280) || 'Confira os detalhes técnicos desta atualização no link oficial.');
  const dataSafe = escaparHtml(formatarDataBr(dataLabel));
  const fonteSafe = escaparHtml(String(fonteNome || (ehSoftExpert ? 'Release Notes SoftExpert' : 'Central de Atendimento TOTVS')).slice(0, 80));

  const fontSizeTitulo = tituloSafe.length > 95 ? 46 : tituloSafe.length > 65 ? 52 : 60;
  const j2aUri = modelo?.logoEmpresaDataUri || (ehEscuro ? logos.j2aEscuro : logos.j2aClaro);
  const marcaSistemaUri = modelo?.logoSistemaDataUri || (ehSoftExpert ? logos.softexpert : logos.totvs);
  const subtituloSistema = ehSoftExpert ? 'Suite' : 'Protheus';
  const kicker = escaparHtml(modelo?.kicker || (ehSoftExpert ? 'Release Notes • Novidades' : 'Boletim Técnico • Atualização'));
  const ctaTitulo = escaparHtml(modelo?.ctaTitulo || (ehSoftExpert ? 'Curadoria Técnica J2A Consultoria' : 'Alerta Técnico J2A Consultoria'));
  const ctaTexto = escaparHtml(modelo?.ctaTexto || (ehSoftExpert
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
    ? 'padding-top:34px;border-top:1px solid rgba(255,255,255,0.16);'
    : 'background:#ffffff;border:1.5px solid #e2e8f0;border-radius:22px;padding:24px 34px;box-shadow:0 10px 28px rgba(15,23,42,0.04);';

  const logoBoxStyle = ehEscuro
    ? 'background:#1b2856;padding:12px 22px;border-radius:16px;border:1px solid rgba(255,255,255,0.14);'
    : '';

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
    padding: 72px 76px 60px;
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
  .badge-sistema img { height: ${ehSoftExpert ? 34 : 30}px; width: auto; display: block; }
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
  .content { position: relative; z-index: 2; margin: auto 0; padding: 28px 0; }
  .kicker {
    font-size: 22px; font-weight: 800; text-transform: uppercase;
    letter-spacing: 0.1em; color: ${corKicker}; margin-bottom: 20px;
  }
  h1 {
    font-size: ${fontSizeTitulo}px; line-height: 1.16; font-weight: 800;
    letter-spacing: -0.02em; color: ${corTexto}; margin-bottom: 36px;
    overflow-wrap: break-word;
  }
  .card-resumo {
    background: ${bgCard}; border: 1.5px solid ${bordaCard};
    border-left: 9px solid ${corBordaCard}; border-radius: 22px;
    padding: 40px 42px;
    box-shadow: ${ehEscuro ? 'none' : '0 20px 45px rgba(15, 23, 42, 0.06)'};
  }
  .card-resumo p { font-size: 31px; line-height: 1.52; color: ${corResumo}; font-weight: 400; overflow-wrap: break-word; }
  .meta-fonte { margin-top: 28px; font-size: 22px; color: ${corMeta}; font-weight: 500; }
  .meta-fonte strong { color: ${corMetaForte}; font-weight: 700; }
  .footer { position: relative; z-index: 2; display: flex; justify-content: space-between; align-items: center; ${footerStyle} }
  .footer-cta { display: flex; flex-direction: column; gap: 6px; padding-right: 16px; }
  .footer-cta span { font-size: 19px; color: ${corMeta}; text-transform: uppercase; letter-spacing: 0.08em; font-weight: 700; }
  .footer-cta strong { font-size: 26px; color: ${corTexto}; font-weight: 800; }
  .logo-box { ${logoBoxStyle} }
  .logo-box img { height: 78px; width: auto; display: block; }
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

async function renderizarImagemPng(opcoes) {
  const html = montarHtmlCard(opcoes);
  const browser = await abrirNavegador();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1080, height: 1350, deviceScaleFactor: 1 });
    await page.setContent(html, { waitUntil: 'load' });
    return await page.screenshot({ type: 'png' });
  } finally {
    await browser.close();
  }
}

function gerarLegendaPadrao(registro) {
  const ehSoftExpert = normalizarSistema(registro?.sistema) === 'SoftExpert Suite';
  const titulo = String(registro?.titulo || '').trim();
  const resumo = resumirTexto(registro?.conteudo || titulo, 260);
  const link = String(registro?.url || '').trim();
  const data = registro?.publicada_em ? ` (${formatarDataBr(registro.publicada_em)})` : '';

  if (ehSoftExpert) {
    return [
      `Curadoria Técnica J2A Consultoria | SoftExpert Suite`,
      '',
      `Novidade importante para quem utiliza o SoftExpert Suite${data}: ${titulo}.`,
      resumo,
      '',
      'A equipe da J2A Consultoria acompanha cada atualização de perto para ajudar sua empresa a aplicar novos recursos com segurança e governança.',
      link ? `\n🔗 Confira a publicação oficial da SoftExpert:\n${link}` : '',
      '',
      'Quer avaliar como aplicar essas novidades no seu ambiente? Fale com a J2A!',
      '',
      '#J2AConsultoria #SoftExpert #SoftExpertSuite #GestaoEmpresarial #Inovacao',
    ].filter(v => v !== undefined).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  return [
    `Comunicado Técnico J2A Consultoria | TOTVS Protheus`,
    '',
    `Mantendo nossos clientes sempre atualizados${data}: ${titulo}.`,
    resumo,
    '',
    'A J2A Consultoria já está acompanhando essa atualização para garantir que o seu ambiente Protheus siga em conformidade e sem impactos na operação.',
    link ? `\n🔗 Acesse a publicação oficial da TOTVS:\n${link}` : '',
    '',
    'Precisa de apoio para planejar ou executar essa atualização? Fale com nossos especialistas!',
    '',
    '#J2AConsultoria #TOTVS #Protheus #ERP #AtualizacaoProtheus',
  ].filter(v => v !== undefined).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function reescreverLegendaComIA(empresaId, registro, legendaAtual) {
  const { keys, cfg } = aiConfig.resolverKeysEOrdem(empresaId);
  if (!Object.values(keys).some(Boolean)) {
    throw Object.assign(new Error('Nenhum provedor de IA configurado para esta empresa.'), { status: 400 });
  }
  const sistema = normalizarSistema(registro?.sistema);
  const link = String(registro?.url || '').trim();
  const systemPrompt = [
    'Você é especialista em comunicação B2B e marketing técnico da J2A Consultoria.',
    `Escreva uma legenda objetiva, clara e instrutiva para LinkedIn e Instagram sobre uma atualização do sistema ${sistema}.`,
    'Regras obrigatórias:',
    '- Dê ênfase à J2A Consultoria como parceira que mantém os clientes atualizados e oferece apoio técnico.',
    '- Mantenha o texto enxuto (máximo 180 palavras), direto ao ponto e sem exageros.',
    link ? `- Inclua exatamente este link oficial no final antes das hashtags: ${link}` : '',
    '- Inclua de 4 a 5 hashtags relevantes (#J2AConsultoria obrigatória).',
    '- Retorne APENAS o texto final da legenda, sem aspas ou explicações.',
  ].filter(Boolean).join('\n');

  const userPrompt = JSON.stringify({
    sistema,
    titulo: registro?.titulo || '',
    conteudo: String(registro?.conteudo || '').slice(0, 1500),
    rascunhoAtual: String(legendaAtual || '').slice(0, 1500),
  });

  const resposta = await aiProvider.chamarIA(keys, cfg, systemPrompt, userPrompt, [], {
    maxTokens: 700,
    temperature: 0.4,
    timeoutMs: 25000,
    totalTimeoutMs: 35000,
    maxProviderRounds: 1,
  });
  const texto = String(resposta?.texto || resposta || '').trim();
  if (!texto) throw Object.assign(new Error('A IA não retornou uma legenda válida.'), { status: 502 });
  return texto;
}

module.exports = {
  normalizarSistema,
  resumirTexto,
  montarHtmlCard,
  renderizarImagemPng,
  gerarLegendaPadrao,
  reescreverLegendaComIA,
};
