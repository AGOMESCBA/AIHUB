'use strict';

// Gera as evidências visuais do G24 em temas e larguras representativos.

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { criarServidorSimulado } = require('../../backend/simulado/servidor-simulado');
const DIR = path.join(__dirname, 'capturas');

// Abre um cenário isolado, executa sua preparação e grava a captura final.
async function captura(browser, base, nome, tema, viewport, preparar) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  await page.addInitScript(({ tema }) => {
    try {
      localStorage.setItem('talk_portal_g24_tour_visto', '1');
      if (tema === 'dark') localStorage.setItem('talk_tema', 'dark'); else localStorage.removeItem('talk_tema');
    } catch (_) {}
  }, { tema });
  await page.goto(`${base}/j2a/atendimento?simular=atendente`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#lista-conversas .atd-conv-item');
  if (preparar) await preparar(page);
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(DIR, `g24-${nome}-${tema}.png`) });
  await ctx.close();
}

(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  const sim = criarServidorSimulado({ intervaloLogMs: 60000, intervaloQrMs: 60000, intervaloConversaMs: 0 });
  const addr = await sim.iniciar(0, '127.0.0.1');
  const base = `http://127.0.0.1:${addr.port}/app/ia-talk`;
  const browser = await chromium.launch({ headless: true });
  const desktop = { width: 1440, height: 900 };
  const celular = { width: 390, height: 844 };
  try {
    for (const tema of ['light', 'dark']) {
      await captura(browser, base, 'lista', tema, desktop, async (p) => p.click('#lista-visoes [data-visao="fila"]'));
      await captura(browser, base, 'conversa', tema, desktop, async (p) => {
        await p.goto(`${base}/j2a/atendimento?simular=atendente&conversa=cv_ex02`, { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#chat-ativo:not([hidden])');
      });
      await captura(browser, base, 'nota', tema, desktop, async (p) => {
        await p.goto(`${base}/j2a/atendimento?simular=atendente&conversa=cv_ex02`, { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#chat-ativo:not([hidden])');
        if (await p.isVisible('#btn-assumir')) { await p.click('#btn-assumir'); await p.waitForTimeout(200); }
        await p.click('#btn-modo-nota');
        await p.fill('#campo-msg', 'Contexto interno para a equipe — o cliente não verá esta nota.');
      });
      await captura(browser, base, 'guia', tema, desktop, async (p) => { await p.click('#btn-menu-portal'); await p.click('#btn-guia-portal'); });
      await captura(browser, base, 'tour', tema, desktop, async (p) => { await p.click('#btn-menu-portal'); await p.click('#btn-rever-tour'); });
      await captura(browser, base, 'laterais', tema, desktop, async (p) => {
        await p.goto(`${base}/j2a/atendimento?simular=atendente&conversa=cv_ex02`, { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#chat-ativo:not([hidden])');
        await p.click('#btn-seta-lista');
        await p.click('#btn-seta-lateral');
        await p.waitForSelector('#painel-lateral');
      });
      await captura(browser, base, 'celular', tema, celular, null);
    }
    const arquivos = fs.readdirSync(DIR).filter((f) => f.startsWith('g24-') && f.endsWith('.png')).sort();
    console.log(`Capturas G24 geradas (${arquivos.length}): ${arquivos.join(', ')}`);
  } finally { await browser.close(); await sim.fechar(); }
})().catch((err) => { console.error(err); process.exit(1); });
