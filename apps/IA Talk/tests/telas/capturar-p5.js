'use strict';

// P5 — capturas da auditoria de mensagens (contratos §16) em tests/telas/capturas/:
// Limpeza manual (prévia, resultado, vazio, carregando, erro/conflito, sem permissão) e Recebimento
// do canal, em 1440 e 390 px, temas claro e escuro. Servidor simulado, dados fictícios.
//   node "apps/IA Talk/tests/telas/capturar-p5.js"

const path = require('path');
const { chromium } = require('playwright');
const { criarServidorSimulado } = require('../../backend/simulado/servidor-simulado');

const DIR = path.join(__dirname, 'capturas');
const dia = (d) => { const x = new Date(Date.now() + d * 86_400_000); return new Date(x.getTime() - x.getTimezoneOffset() * 60_000).toISOString().slice(0, 10); };

async function capturar(browser, { arquivo, largura, tema, cenario = '', preparar }) {
  const sim = criarServidorSimulado({ intervaloLogMs: 60_000, intervaloQrMs: 60_000, intervaloConversaMs: 600_000, log: { info() {}, warn() {}, error() {}, log() {} } });
  const addr = await sim.iniciar(0, '127.0.0.1');
  const base = `http://127.0.0.1:${addr.port}/app/ia-talk`;
  const ctx = await browser.newContext({ viewport: { width: largura, height: largura > 600 ? 900 : 844 } });
  await ctx.addInitScript(([t, c]) => {
    try {
      if (t === 'dark') localStorage.setItem('talk_tema', 'dark'); else localStorage.removeItem('talk_tema');
      if (c) sessionStorage.setItem('talk_simular', c);
    } catch (_) { /* sem storage */ }
  }, [tema, cenario]);
  const page = await ctx.newPage();
  try {
    await preparar(page, base);
    await page.screenshot({ path: path.join(DIR, arquivo), fullPage: false });
    console.log(`capturas/${arquivo}`);
  } finally { await ctx.close(); await sim.fechar(); }
}

async function previa(page, base) {
  await page.goto(`${base}/mensagens.html?aba=limpeza`, { waitUntil: 'networkidle' });
  await page.check('input[name="escopo"][value="tudo"]');
  await page.fill('#limpeza-de', dia(-30));
  await page.fill('#limpeza-ate', dia(0));
  await page.click('#limpeza-gerar');
  await page.waitForSelector('[data-previa]');
  await page.fill('#limpeza-confirmacao', 'APAGAR');
  await page.locator('#limpeza-previa').scrollIntoViewIfNeeded();
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const largura of [1440, 390]) {
      for (const tema of ['light', 'dark']) {
        const suf = `${largura}-${tema === 'dark' ? 'escuro' : 'claro'}`;
        await capturar(browser, { arquivo: `p5-limpeza-previa-${suf}.png`, largura, tema, preparar: previa });
        await capturar(browser, { arquivo: `p5-recebimento-${suf}.png`, largura, tema, preparar: async (page, base) => {
          await page.goto(`${base}/canais.html?id=cn_suporte`, { waitUntil: 'networkidle' });
          await page.click('#aba-recebimento');
          await page.waitForSelector('.tlk-oco-item');
          await page.locator('#painel-recebimento').scrollIntoViewIfNeeded();
        } });
      }
    }
    await capturar(browser, { arquivo: 'p5-limpeza-resultado-1440-claro.png', largura: 1440, tema: 'light', cenario: 'arquivos_pendentes', preparar: async (page, base) => {
      await previa(page, base);
      await page.click('#limpeza-apagar');
      await page.waitForSelector('[data-pendentes]');
    } });
    await capturar(browser, { arquivo: 'p5-limpeza-conflito-390-escuro.png', largura: 390, tema: 'dark', cenario: 'limpeza_desatualizada', preparar: async (page, base) => {
      await previa(page, base);
      await page.click('#limpeza-apagar');
      await page.waitForSelector('[data-conflito]');
      await page.locator('[data-conflito]').scrollIntoViewIfNeeded();
    } });
    await capturar(browser, { arquivo: 'p5-limpeza-vazio-1440-claro.png', largura: 1440, tema: 'light', cenario: 'vazio', preparar: async (page, base) => {
      await page.goto(`${base}/mensagens.html?aba=limpeza`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#limpeza-historico .tlk-estado--vazio');
    } });
    await capturar(browser, { arquivo: 'p5-limpeza-carregando-390-claro.png', largura: 390, tema: 'light', cenario: 'lento', preparar: async (page, base) => {
      await page.goto(`${base}/mensagens.html?aba=limpeza`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#limpeza-form', { timeout: 15000 });
      await page.fill('#limpeza-de', dia(-30));
      await page.fill('#limpeza-ate', dia(0));
      await page.click('#limpeza-gerar');
      await page.waitForSelector('#limpeza-previa .tlk-girando');
    } });
    await capturar(browser, { arquivo: 'p5-recebimento-erro-1440-escuro.png', largura: 1440, tema: 'dark', preparar: async (page, base) => {
      await page.goto(`${base}/canais.html?id=cn_suporte`, { waitUntil: 'networkidle' });
      await page.evaluate(() => sessionStorage.setItem('talk_simular', '500'));
      await page.click('#aba-recebimento');
      await page.waitForSelector('#oco-resultado .tlk-estado--erro');
    } });
    await capturar(browser, { arquivo: 'p5-mensagem-celular-390-claro.png', largura: 390, tema: 'light', preparar: async (page, base) => {
      await page.goto(`${base}/atendimento.html?conversa=cv_ex07`, { waitUntil: 'networkidle' });
      await page.waitForSelector('[data-fora-da-central]');
      await page.locator('[data-fora-da-central]').scrollIntoViewIfNeeded();
    } });
  } finally { await browser.close(); }
})().catch((err) => { console.error(err); process.exitCode = 1; });
