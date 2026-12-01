const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { criarServidorSimulado } = require('../apps/IA Talk/backend/simulado/servidor-simulado');
(async () => {
  const sim = criarServidorSimulado();
  const addr = await sim.iniciar(0, '127.0.0.1');
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [1440, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.goto(`http://127.0.0.1:${addr.port}/app/ia-talk/guia.html`, { waitUntil: 'networkidle' });
      await page.evaluate(() => window.scrollTo(0, 500));
      assert.ok(await page.evaluate(() => window.scrollY > 0), `Página não rola em ${width}px`);
      await page.locator('a[href="#atividade-grupos"]').click();
      assert.equal(await page.locator('#atividade-grupos').evaluate(el => el.open), true);
      await page.locator('#exemplo-consultoria a[href="#exemplo-permissoes"]').click();
      assert.equal(await page.locator('#exemplo-permissoes').evaluate(el => el.open), true);
      assert.match(await page.locator('#exemplo-consultoria').innerText(), /Não para conversar pelo WhatsApp/);
      const dim = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
      assert.ok(dim[0] <= dim[1] + 1, `Rolagem horizontal em ${width}px`);
      if (width === 1440) { await page.evaluate(() => window.scrollTo(0, 0)); await page.screenshot({ path: 'tmp/guia-fluxo-revisado.png' }); }
      await page.close();
    }
    console.log('Fluxo: rolagem, navegação e largura aprovadas em desktop e celular.');
  } finally { await browser.close(); await sim.fechar(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
