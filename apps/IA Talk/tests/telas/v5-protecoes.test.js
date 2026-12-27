'use strict';


const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { criarServidorSimulado } = require('../../backend/simulado/servidor-simulado');

let sim;
let baseUrl;
let browser;

test.before(async () => {
  sim = criarServidorSimulado({ intervaloLogMs: 60000, intervaloQrMs: 60000 });
  const addr = await sim.iniciar(0, '127.0.0.1');
  baseUrl = `http://127.0.0.1:${addr.port}/app/ia-talk`;
  browser = await chromium.launch({ headless: true });
});

test.after(async () => {
  await browser?.close();
  await sim?.fechar();
});

async function novaPagina() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const erros = [];
  page.on('pageerror', (err) => erros.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') erros.push(msg.text());
  });
  return { ctx, page, erros };
}


// CENTRAL-V5, F13/N5: aba Proteções em Configurações.
test('Configurações › Proteções: nasce desligada, salva, mostra a lista e o aviso de permissão', async () => {
  for (const largura of [1366, 390]) {
    const { ctx, page } = await novaPagina(); await page.setViewportSize({ width: largura, height: 850 });
    try {
      const erros = []; page.on('pageerror', e => erros.push(e.message));
      await page.goto(`${baseUrl}/configuracoes.html`, { waitUntil: 'networkidle' });
      await page.getByRole('tab', { name: 'Proteções' }).click();
      const estado = page.getByLabel('Proteção', { exact: true });
      if (largura === 1366) assert.equal(await estado.inputValue(), 'desligado');
      await estado.selectOption('observar'); await page.locator('#btn-salvar-protecoes').click();
      await page.getByText('3 arquivo(s) de outra aplicação seriam recusados', { exact: false }).waitFor();
      await page.getByText('dê a permissão "mensagens:ler"', { exact: false }).waitFor();
      assert.equal(await page.locator('#protecoes-pill').innerText(), 'Observando');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `sem rolagem lateral em ${largura}`);
      if (process.env.CAPTURAS) await page.screenshot({ path: path.join(process.env.CAPTURAS, `protecoes-${largura}.png`) });
      assert.deepEqual(erros, []);
    } finally { await ctx.close(); }
  }
});
