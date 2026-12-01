'use strict';

// Exercita o protótipo offline sem servidor, rede ou banco.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const { chromium } = require('playwright');
let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { if (browser) await browser.close(); });

test('associação fictícia, divergência externa, bloqueio e responsividade', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.route('**/*', route => route.request().url().startsWith('file:') ? route.continue() : route.abort());
  await page.goto(pathToFileURL(path.resolve(__dirname, '../../prototipos/associacao-atendimento/index.html')).href);
  assert.equal(await page.locator('#confirmar').isDisabled(), true);
  await page.locator('input[value="estoque"]').check();
  await page.locator('#confirmar').click();
  assert.match(await page.locator('#resultado').innerText(), /#1048.*Nada foi gravado/);
  await page.selectOption('#cenario', 'externo');
  assert.match(await page.locator('#aviso').innerText(), /trat.*manualmente/i);
  await page.selectOption('#cenario', 'negado');
  assert.equal(await page.locator('#confirmar').isDisabled(), true);
  assert.equal(await page.locator('#negado').isVisible(), true);
  await page.selectOption('#cenario', 'vazio');
  assert.equal(await page.locator('#vazio').isVisible(), true);
  await page.locator('#tema').click();
  assert.equal(await page.locator('html').getAttribute('data-tema'), 'escuro');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.setViewportSize({ width: 1440, height: 900 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.close();
});
