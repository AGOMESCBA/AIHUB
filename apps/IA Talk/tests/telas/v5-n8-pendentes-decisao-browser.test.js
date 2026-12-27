'use strict';

// N8 (CENTRAL-V5) — J2A Consultoria.
// Testes funcionais em Playwright para a vista "Mensagens sem decisão" em frontend/canais.html
// (contra o servidor simulado), incluindo capturas desktop (1440 px) e celular (390 px), claro/escuro.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { criarServidorSimulado } = require('../../backend/simulado/servidor-simulado');

const DIR_CAPTURAS = process.env.IA_TALK_N8_CAPTURAS || path.join(__dirname, 'capturas');

let sim;
let baseUrl;
let browser;

test.before(async () => {
  fs.mkdirSync(DIR_CAPTURAS, { recursive: true });
  sim = criarServidorSimulado({ intervaloLogMs: 5000, intervaloQrMs: 15000 });
  const addr = await sim.iniciar(0, '127.0.0.1');
  baseUrl = `http://127.0.0.1:${addr.port}/app/ia-talk`;
  browser = await chromium.launch({ headless: true });
});

test.after(async () => {
  await browser?.close();
  await sim?.fechar();
});

async function novaPagina(largura = 1440, altura = 900, opcoesCtx = {}) {
  const ctx = await browser.newContext({ viewport: { width: largura, height: altura }, ...opcoesCtx });
  const page = await ctx.newPage();
  const erros = [];
  page.on('pageerror', (err) => erros.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') erros.push(msg.text());
  });
  return { ctx, page, erros };
}

test('N8 desktop e celular: vista Mensagens sem decisão, seleção só em Sem decisão, confirmação inline e capturas', async () => {
  // 1) Desktop 1440 (claro e escuro + capturas)
  {
    const { ctx, page, erros } = await novaPagina(1440, 900);
    try {
      await page.goto(`${baseUrl}/canais.html`, { waitUntil: 'networkidle' });
      await page.click('#btn-sem-decisao');
      await page.waitForSelector('#vista-sem-decisao:not([hidden])');
      await page.waitForSelector('#pd-tabela .tabulator-row');

      const txt = await page.textContent('#vista-sem-decisao');
      assert.match(txt, /Mensagens sem decisão/);
      assert.match(txt, /texto e o arquivo das mensagens não são exibidos/i);
      assert.match(txt, /Sem decisão/);
      assert.match(txt, /Aguardando decisão/);
      assert.match(txt, /Nova tentativa de gravação/);
      assert.match(txt, /Mais antiga:/);

      const med = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      assert.ok(med.sw <= med.iw + 1, `overflow horizontal em 1440px: ${med.sw} > ${med.iw}`);

      await page.screenshot({ path: path.join(DIR_CAPTURAS, 'v5-n8-sem-decisao-1440-claro.png'), fullPage: true });
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(DIR_CAPTURAS, 'v5-n8-sem-decisao-1440-escuro.png'), fullPage: true });

      assert.deepEqual(erros, [], `Erros em 1440px: ${erros.join('; ')}`);
    } finally {
      await ctx.close();
    }
  }

  // 2) Celular 390 (claro e escuro + capturas)
  {
    const { ctx, page, erros } = await novaPagina(390, 844);
    try {
      await page.goto(`${baseUrl}/canais.html?vista=sem-decisao`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#pd-tabela .tabulator-row');

      const med = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      assert.ok(med.sw <= med.iw + 1, `overflow horizontal em 390px: ${med.sw} > ${med.iw}`);

      await page.screenshot({ path: path.join(DIR_CAPTURAS, 'v5-n8-sem-decisao-390-claro.png'), fullPage: true });
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(DIR_CAPTURAS, 'v5-n8-sem-decisao-390-escuro.png'), fullPage: true });

      assert.deepEqual(erros, [], `Erros em 390px: ${erros.join('; ')}`);
    } finally {
      await ctx.close();
    }
  }
});

test('N8 ajuste 1: confirmação aberta fecha ao filtrar a grade ou alterar a seleção', async () => {
  const { ctx, page, erros } = await novaPagina(1440, 900);
  try {
    await page.goto(`${baseUrl}/canais.html?vista=sem-decisao`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#pd-tabela .tabulator-row');

    // Marca todas (2 Sem decisão) e abre a confirmação de exclusão
    await page.click('#pd-chk-todos');
    await page.click('#pd-btn-excluir-lote');
    await page.waitForSelector('#pd-confirmacao:not([hidden])');
    assert.match(await page.textContent('#pd-confirmacao'), /Confirmar exclusão de 2 mensagens/);

    // Filtrar a grade deve fechar a confirmação aberta
    const filtroTel = page.locator('#pd-tabela .tabulator-col[tabulator-field="telefone_mascarado"] .tabulator-header-filter input');
    await filtroTel.click();
    await filtroTel.fill('1001');
    await filtroTel.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('#pd-tabela .tabulator-row').length === 1);
    await page.waitForSelector('#pd-confirmacao', { state: 'hidden', timeout: 2500 });

    // Reabre confirmação para 1 item e desmarca a seleção: deve fechar também
    await page.click('#pd-btn-excluir-lote');
    await page.waitForSelector('#pd-confirmacao:not([hidden])');
    await page.click('#pd-chk-todos');
    await page.waitForSelector('#pd-confirmacao', { state: 'hidden', timeout: 2500 });

    assert.deepEqual(erros, [], `Erros no ajuste 1: ${erros.join('; ')}`);
  } finally {
    await ctx.close();
  }
});

test('N8 ajuste 2: filtro De/Até converte dia local do navegador (America/Cuiaba) para ISO UTC', async () => {
  const { ctx, page, erros } = await novaPagina(1440, 900, { timezoneId: 'America/Cuiaba' });
  try {
    await page.goto(`${baseUrl}/canais.html?vista=sem-decisao`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#pd-tabela .tabulator-row');

    const reqPromise = page.waitForRequest((req) =>
      req.url().includes('/recebimento/pendentes-decisao') && req.url().includes('de=') && req.url().includes('ate=')
    );
    await page.fill('#pd-f-de', '2026-12-25');
    await page.fill('#pd-f-ate', '2026-12-25');
    await page.dispatchEvent('#pd-f-ate', 'change');

    const req = await reqPromise;
    const u = new URL(req.url());
    assert.equal(u.searchParams.get('de'), '2026-12-25T04:00:00.000Z');
    assert.equal(u.searchParams.get('ate'), '2026-12-26T03:59:59.999Z');

    assert.deepEqual(erros, [], `Erros no ajuste 2: ${erros.join('; ')}`);
  } finally {
    await ctx.close();
  }
});

test('N8 ações: marcar só Sem decisão, tentar novamente, excluir com confirmação inline, vazio e supervisor', async () => {
  const { ctx, page, erros } = await novaPagina(1440, 900);
  try {
    await page.goto(`${baseUrl}/canais.html?vista=sem-decisao`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#pd-tabela .tabulator-row');

    // Item 6: com filtro no cabeçalho, "Marcar todas" não pode selecionar mensagem escondida
    const filtroTel = page.locator('#pd-tabela .tabulator-col[tabulator-field="telefone_mascarado"] .tabulator-header-filter input');
    await filtroTel.click();
    await filtroTel.fill('1001');
    await filtroTel.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('#pd-tabela .tabulator-row').length === 1);
    await page.click('#pd-chk-todos');
    assert.match(await page.textContent('#pd-btn-excluir-lote'), /Excluir \(1\)/);
    await filtroTel.fill('');
    await filtroTel.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('#pd-tabela .tabulator-row').length === 4);
    assert.equal(await page.locator('#pd-tabela .pd-chk-item:checked').count(), 1, 'mensagem que estava escondida não pode ter sido marcada');

    // Marcar todas sem filtro marca apenas as 2 linhas Sem decisão
    await page.click('#pd-chk-todos');
    const marcadas = await page.locator('#pd-tabela .pd-chk-item:checked').count();
    assert.equal(marcadas, 2);
    assert.match(await page.textContent('#pd-btn-excluir-lote'), /Excluir \(2\)/);
    assert.match(await page.textContent('#pd-btn-tentar-lote'), /Tentar novamente \(2\)/);

    // Tentar novamente mostra aviso de que o cliente pode já ter sido respondido
    await page.click('#pd-btn-tentar-lote');
    await page.waitForSelector('#pd-confirmacao:not([hidden])');
    assert.match(await page.textContent('#pd-confirmacao'), /respondido por outro meio/i);
    await page.click('#pd-conf-confirmar');
    await page.waitForSelector('#pd-confirmacao', { state: 'hidden' });

    // Excluir em lote exige confirmação inline e remove as 2 Sem decisão
    await page.click('#pd-chk-todos');
    await page.click('#pd-btn-excluir-lote');
    await page.waitForSelector('#pd-confirmacao:not([hidden])');
    assert.match(await page.textContent('#pd-confirmacao'), /exclusão é definitiva/i);
    await page.click('#pd-conf-confirmar');
    await page.waitForSelector('#pd-confirmacao', { state: 'hidden' });
    await page.waitForFunction(() => document.querySelectorAll('#pd-tabela .tabulator-row').length === 2);

    // Estado vazio
    await page.evaluate(() => sessionStorage.setItem('talk_simular', 'vazio'));
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#pd-estado:not([hidden])');
    assert.match(await page.textContent('#pd-estado'), /Nenhuma mensagem sem decisão/);

    // Supervisor não vê botão de exclusão
    await page.evaluate(() => sessionStorage.setItem('talk_simular', 'supervisor'));
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#pd-tabela .tabulator-row');
    assert.equal(await page.isVisible('#pd-btn-excluir-lote'), false);
    assert.equal(await page.locator('#pd-tabela .pd-acao-excluir').count(), 0);

    assert.deepEqual(erros, [], `Erros nas ações do N8: ${erros.join('; ')}`);
  } finally {
    await ctx.close();
  }
});
