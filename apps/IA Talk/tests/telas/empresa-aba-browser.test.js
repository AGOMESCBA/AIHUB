'use strict';

// Empresa por aba no shell do IA Talk, contra o servidor simulado.
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { criarServidorSimulado } = require('../../backend/simulado/servidor-simulado');

let sim, base, browser;
test.before(async () => {
  sim = criarServidorSimulado({ intervaloLogMs: 60000, intervaloQrMs: 60000 });
  base = `http://127.0.0.1:${(await sim.iniciar(0, '127.0.0.1')).port}/app/ia-talk`;
  browser = await chromium.launch({ headless: true });
});
test.after(async () => { await browser?.close(); await sim?.fechar(); });

async function abrirShell(viewport = { width: 1440, height: 900 }) {
  const page = await (await browser.newContext({ viewport })).newPage();
  const erros = [], pedidos = [];
  page.on('pageerror', e => erros.push(e.message));
  page.on('request', r => { if (r.url().includes('/api/admin/')) pedidos.push([new URL(r.url()).pathname.split('/api/admin')[1], r.headers()['x-talk-empresa'] || '']); });
  await page.goto(`${base}/shell.html`);
  await page.waitForFunction(() => window._talkSessao && document.querySelector('#sidebar a.nav-item'));
  const menu = (rotina) => page.evaluate(r => document.querySelector(`#sidebar a[data-rotina="${r}"]`).click(), rotina);
  const abas = () => page.$$eval('.mdi-iframe', fs => fs.map(f => [new URL(f.src).pathname.split('/').pop(), f.dataset.empresa, f.classList.contains('active')]));
  const trocar = async (nome) => { await page.click('#mdi-emp-btn'); await page.click(`#mdi-emp-menu button:has-text("${nome}")`); };
  return { page, erros, pedidos, menu, abas, trocar };
}

test('cada aba tem a sua empresa; o cabeçalho muda todas; recarregar mantém', async () => {
  const { page, erros, pedidos, menu, abas, trocar } = await abrirShell();
  assert.equal(await page.isHidden('#mdi-emp-bar'), true, 'Início não tem faixa');
  await menu('talk-usuarios');
  await page.waitForSelector('#mdi-emp-bar:not([hidden])');
  assert.match(await page.innerText('#mdi-emp-btn'), /J2A Consultoria/);
  await menu('talk-setores');
  await page.waitForTimeout(500);
  pedidos.length = 0;
  await trocar('Plantivo');
  await page.waitForTimeout(700);
  assert.match(await page.innerText('#mdi-emp-btn'), /Plantivo/);
  assert.match(await page.innerText('#btn-empresa'), /J2A/, 'cabeçalho não muda');
  assert.deepEqual(await abas(), [['usuarios.html', 'emp_j2a', false], ['setores.html', 'emp_plantivo', true]]);
  assert.ok(pedidos.length && pedidos.every(p => p[1] === 'emp_plantivo'), JSON.stringify(pedidos));

  // Mesma tela pelo menu: abre na empresa do cabeçalho, ao lado da outra.
  await menu('talk-setores');
  assert.equal((await abas()).length, 3);
  // Uma tela que abre outra leva a empresa da aba.
  await page.click('.mdi-tab >> nth=1');
  await page.evaluate(() => TalkAbas.abrir('/app/ia-talk/canais.html?id=x', 'Canais', '📱'));
  assert.deepEqual((await abas()).pop(), ['canais.html', 'emp_plantivo', true]);

  await page.reload();
  await page.waitForSelector('#mdi-emp-bar:not([hidden])');
  assert.deepEqual((await abas()).map(a => a[1]), ['emp_j2a', 'emp_plantivo', 'emp_j2a', 'emp_plantivo']);
  assert.match(await page.innerText('#mdi-emp-btn'), /Plantivo/);

  // Trocar para uma empresa em que a mesma tela já está aberta não deixa aba repetida.
  await page.click('.mdi-tab >> nth=1'); await trocar('J2A Consultoria');
  assert.equal((await abas()).length, 3);

  await page.click('#btn-empresa');
  await Promise.all([page.waitForNavigation(), page.click('#menu-empresas button:has-text("Plantivo")')]);
  await page.waitForSelector('#mdi-emp-bar:not([hidden])');
  const fim = await abas();
  assert.ok(fim.length === 3 && fim.every(a => a[1] === 'emp_plantivo'), JSON.stringify(fim));
  assert.deepEqual(erros, []);
  await page.context().close();
});

test('tela do IAHub recebe a empresa da aba pelo código do IAHub; Pessoas segue o cabeçalho', async () => {
  await fetch(`${base}/api/admin/sessao/empresa`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"empresa_id":"emp_j2a"}' });
  const { page } = await abrirShell();
  const r = await page.evaluate(() => {
    window._talkSessao.empresas_disponiveis.forEach(e => { e.hub_empresa_id = e.id === 'emp_j2a' ? 1 : null; });
    const src = (u, empresa) => { TalkAbas.abrir(u, 'X', '🔌', { empresa }); const f = document.querySelector('.mdi-iframe.active'); return f.src.replace(location.origin, ''); };
    return [src('/iahub/central-apis?embedded=1', 'emp_j2a'), src('/iahub/central-apis?embedded=1', 'emp_plantivo'), src('/iahub/pessoas', 'emp_plantivo'), document.querySelector('.mdi-iframe.active').dataset.empresa, document.getElementById('mdi-emp-btn').disabled];
  });
  assert.deepEqual(r, ['/iahub/central-apis?embedded=1&empresa_id=1', '/iahub/central-apis?embedded=1&empresa_id=0', '/iahub/pessoas', 'emp_j2a', true]);
  await page.context().close();
});

test('lista todas as empresas da pessoa no IAHub, com a atual marcada; sem liberação só abre tela do IAHub', async () => {
  const { page, menu } = await abrirShell();
  await page.evaluate(() => {
    window._talkSessao.empresas_disponiveis.forEach((e, i) => { e.hub_empresa_id = i + 1; });
    window._empresasHub = [{ id: 1, nome: 'repetida' }, { id: 77, nome: 'Caieira' }];
  });
  await menu('talk-usuarios');
  await page.click('#mdi-emp-btn');
  const itens = () => page.$$eval('#mdi-emp-menu button', bs => bs.map(b => [b.querySelector('.empresa-aba-nome').firstChild.textContent, b.disabled, b.classList.contains('atual')]));
  const doTalk = await page.evaluate(() => window._talkSessao.empresas_disponiveis.length);
  let l = await itens();
  assert.equal(l.length, doTalk + 1, 'a mesma empresa não aparece duas vezes');
  assert.deepEqual(l.find(i => i[0] === 'Caieira'), ['Caieira', true, false]);
  assert.equal(l.filter(i => i[2]).length, 1);
  await page.keyboard.press('Escape');
  await page.evaluate(() => TalkAbas.abrir('/iahub/central-apis?embedded=1', 'Central de APIs', '🔌'));
  await page.click('#mdi-emp-btn');
  await page.click('#mdi-emp-menu button:has-text("Caieira")');
  assert.match(await page.innerText('#mdi-emp-btn'), /Caieira/);
  assert.match(await page.$eval('.mdi-iframe.active', f => f.src), /empresa_id=77$/);
  await page.evaluate(() => TalkAbas.abrir('/app/ia-talk/canais.html', 'Canais', '📱'));
  assert.doesNotMatch(await page.$eval('.mdi-iframe.active', f => f.dataset.empresa), /^hub:/, 'tela do Talk nunca abre em empresa não liberada');
  await page.context().close();
});

test('celular: a faixa e a lista cabem na tela', async () => {
  const { page, menu } = await abrirShell({ width: 390, height: 844 });
  await menu('talk-usuarios');
  await page.click('#mdi-emp-btn');
  const c = await page.locator('#mdi-emp-menu').boundingBox();
  assert.ok(c.x >= 0 && c.x + c.width <= 390);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.env.CAPTURA) await page.screenshot({ path: process.env.CAPTURA });
  await page.context().close();
});
