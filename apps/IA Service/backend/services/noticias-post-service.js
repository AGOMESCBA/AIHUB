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

function montarHtmlCard({ sistema, tema, titulo, resumo, dataLabel, fonteNome, modelo = null }) {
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
  .content { position: relative; z-index: 2; margin: auto 0; padding: 14px 0; }
  .kicker {
    font-size: 21px; font-weight: 800; text-transform: uppercase;
    letter-spacing: 0.1em; color: ${corKicker}; margin-bottom: 16px;
  }
  h1 {
    font-size: ${fontSizeTitulo}px; line-height: 1.15; font-weight: 800;
    letter-spacing: -0.02em; color: ${corTexto}; margin-bottom: 28px;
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

async function renderizarImagemPng(opcoes) {
  const html = montarHtmlCard(opcoes);
  const browser = await abrirNavegador();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1080, height: 1350, deviceScaleFactor: 2 });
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

function extrairJsonObjeto(texto) {
  const m = /\{[\s\S]*\}/.exec(String(texto || ''));
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch (_) { return null; }
}

function limparConteudoBruto(conteudo, titulo) {
  let s = String(conteudo || '').replace(/\r\n?/g, '\n').trim();
  // Remove prefixo típico de menu/breadcrumb da Central de Atendimento TOTVS
  if (/Cloud E-learning|Central de Atendimento TOTVS/i.test(s.slice(0, 350))) {
    const idxTitulo = titulo ? s.indexOf(String(titulo).slice(0, 40)) : -1;
    if (idxTitulo > 0 && idxTitulo < 600) {
      s = s.slice(idxTitulo).trim();
    } else {
      const semNav = s.replace(/^[\s\S]{0,450}?(?:Fluig|Logix|Datasul|CMNET|Central do Cliente)[^\n.]*[.\n]?/i, '').trim();
      if (semNav.length > 60) s = semNav;
    }
  }
  return s;
}

async function prepararPostComIA(empresaId, registro) {
  const sistema = normalizarSistema(registro?.sistema);
  const titulo = String(registro?.titulo || '').trim();
  const link = String(registro?.url || '').trim();
  const conteudoLimpo = limparConteudoBruto(registro?.conteudo || '', titulo);

  const { keys, cfg } = aiConfig.resolverKeysEOrdem(empresaId);
  if (!Object.values(keys).some(Boolean)) {
    return {
      usouIA: false,
      resumoCard: resumirTexto(conteudoLimpo || titulo, 360),
      legenda: gerarLegendaPadrao({ ...registro, conteudo: conteudoLimpo || titulo }),
    };
  }

  const systemPrompt = [
    'Você é especialista em comunicação técnica B2B da J2A Consultoria.',
    `Analise o documento técnico abaixo sobre ${sistema} e retorne APENAS um objeto JSON válido com duas chaves:`,
    '{"resumoCard":"...","legenda":"..."}',
    '',
    'Regras para "resumoCard" (vai aparecer dentro da imagem do post):',
    '- Ignore completamente menus de site, breadcrumbs, listas de produtos (ex.: Cloud E-learning, Fluig, CMNET, Datasul, Logix) ou cabeçalhos de navegação.',
    '- Explique de forma objetiva, clara e instrutiva do que se trata o documento/atualização e qual o impacto prático para quem usa o sistema.',
    '- Máximo de 380 caracteres (2 a 3 frases curtas; pode usar \\n\\n para separar em 2 parágrafos curtos se ajudar na leitura).',
    '',
    'Regras para "legenda" (texto que acompanha o post no LinkedIn e Instagram):',
    '- Dê ênfase à J2A Consultoria como parceira que mantém os clientes atualizados e oferece apoio técnico.',
    '- Seja objetivo e instrutivo (máximo 160 palavras).',
    link ? `- Inclua exatamente este link oficial antes das hashtags: ${link}` : '',
    '- Termine com 4 a 5 hashtags relevantes (#J2AConsultoria obrigatória).',
  ].filter(Boolean).join('\n');

  const userPrompt = JSON.stringify({
    sistema,
    titulo,
    data: formatarDataBr(registro?.publicada_em),
    conteudo: String(registro?.conteudo || '').slice(0, 4500),
  });

  try {
    const resposta = await aiProvider.chamarIA(keys, cfg, systemPrompt, userPrompt, [], {
      maxTokens: 900,
      temperature: 0.3,
      timeoutMs: 25000,
      totalTimeoutMs: 35000,
      maxProviderRounds: 1,
    });
    const parsed = extrairJsonObjeto(resposta?.texto || resposta);
    if (parsed?.resumoCard && parsed?.legenda) {
      return {
        usouIA: true,
        resumoCard: resumirTexto(String(parsed.resumoCard), 480),
        legenda: String(parsed.legenda).trim(),
      };
    }
  } catch (err) {
    console.warn('[IA Service] Falha ao preparar post com IA, usando fallback:', err.message);
  }

  return {
    usouIA: false,
    resumoCard: resumirTexto(conteudoLimpo || titulo, 360),
    legenda: gerarLegendaPadrao({ ...registro, conteudo: conteudoLimpo || titulo }),
  };
}

async function gerarResumoCardComIA(empresaId, registro) {
  const { keys, cfg } = aiConfig.resolverKeysEOrdem(empresaId);
  if (!Object.values(keys).some(Boolean)) {
    throw Object.assign(new Error('Nenhum provedor de IA configurado para esta empresa.'), { status: 400 });
  }
  const sistema = normalizarSistema(registro?.sistema);
  const systemPrompt = [
    `Você é especialista em comunicação técnica B2B da J2A Consultoria para ${sistema}.`,
    'Leia o documento técnico e escreva APENAS um resumo objetivo e instrutivo (máximo 380 caracteres, 2 a 3 frases) explicando do que se trata a publicação e seu impacto prático.',
    'Ignore completamente menus de navegação, breadcrumbs ou listas de produtos do cabeçalho do site.',
    'Retorne APENAS o texto do resumo, sem aspas ou explicações.',
  ].join('\n');
  const userPrompt = JSON.stringify({
    sistema,
    titulo: registro?.titulo || '',
    conteudo: String(registro?.conteudo || '').slice(0, 4500),
  });
  const resposta = await aiProvider.chamarIA(keys, cfg, systemPrompt, userPrompt, [], {
    maxTokens: 450,
    temperature: 0.3,
    timeoutMs: 25000,
    totalTimeoutMs: 35000,
    maxProviderRounds: 1,
  });
  const texto = resumirTexto(String(resposta?.texto || resposta || '').trim(), 480);
  if (!texto) throw Object.assign(new Error('A IA não retornou um resumo válido.'), { status: 502 });
  return texto;
}

module.exports = {
  normalizarSistema,
  resumirTexto,
  montarHtmlCard,
  renderizarImagemPng,
  gerarLegendaPadrao,
  reescreverLegendaComIA,
  prepararPostComIA,
  gerarResumoCardComIA,
};
