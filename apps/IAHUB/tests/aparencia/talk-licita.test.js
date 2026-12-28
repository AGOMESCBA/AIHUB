// Aurora nos processos próprios: servidor simulado do IA Talk e servidor real do IA Licita (banco em
// memória), com a política de segurança (CSP) deles. O IAHub entra só com os arquivos de tela e a skin.
process.env.IA_LICITA_SESSION_SECRET = 'segredo-de-teste';
delete process.env.IA_LICITA_DEV_AUTH;
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const RAIZ = path.join(__dirname, '..', '..', '..', '..');
const UI = path.join(RAIZ, 'packages/ui/frontend');
const TIPOS = { '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml' };
let browser;
test.before(async () => { browser = await chromium.launch({ headless: true }); });
test.after(async () => { await browser?.close(); });

// Em produção o proxy entrega /css, /js, /fonts e /api/aparencia pelo IAHub, no mesmo endereço.
async function abrir(url, { skin = 'aurora', status = 200, cookies = [] } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  if (cookies.length) await ctx.addCookies(cookies);
  const p = await ctx.newPage();
  const erros = [];
  p.on('pageerror', (e) => erros.push(e.message));
  p.on('console', (m) => { if (/Content Security Policy|\[aurora\]/i.test(m.text())) erros.push(m.text()); });
  await p.route(/\/api\/aparencia\//, (r) => (/minha/.test(r.request().url())
    ? r.fulfill({ status, json: status === 200 ? { skin, favoritas: [], recentes: [], rotinas: [], sistemas: [], pode_trocar: true } : {} })
    : r.fulfill({ json: {} })));
  await p.route((u) => /^\/(css|js|fonts|images)\//.test(u.pathname), (r) => {
    const fp = path.join(UI, new URL(r.request().url()).pathname);
    return fs.existsSync(fp) ? r.fulfill({ body: fs.readFileSync(fp), contentType: TIPOS[path.extname(fp)] || 'text/plain' }) : r.continue();
  });
  await p.goto(url);
  await p.waitForSelector('#sidebar a.nav-item', { state: 'attached' });
  return { p, erros };
}

async function conferir(url, op) {
  const { p, erros } = await abrir(url, op);
  await p.waitForSelector('.au-topo');
  await p.evaluate(() => document.querySelectorAll('#sidebar a.nav-item')[1].click());
  await p.waitForSelector('.mdi-tab.active');
  await p.waitForFunction(() => document.querySelector('.au-emp span')?.textContent);
  assert.equal(await p.evaluate(() => document.fonts.ready.then(() => document.fonts.check('700 18px "Red Hat Display"'))), true, 'fonte carregada');
  const y = await p.evaluate(() => [...document.querySelectorAll('#mdi-content iframe')].find((f) => f.offsetWidth).getBoundingClientRect().y);
  assert.equal(Math.round(y), 42, 'rotina começa logo abaixo das guias');
  await p.mouse.move(700, 400);
  await p.click('.au-emp');
  await p.waitForSelector('#mdi-emp-menu:not([hidden]) button');
  await p.keyboard.press('Escape');
  await p.mouse.click(700, 20);
  await p.click('.au-eu');
  const conta = await p.locator('.au-conta > .au-b').allInnerTexts();
  assert.ok(conta.includes('Sair') && conta.includes('Voltar à aparência Clássica'), conta.join(' | '));
  assert.deepEqual(erros, []);
  await p.context().close();
}

async function classica(url, op) {
  const { p } = await abrir(url, op);
  await p.waitForTimeout(500);
  assert.equal(await p.locator('.au-topo').count(), 0);
  assert.equal(await p.isVisible('.topbar'), true);
  await p.context().close();
}

test('IA Talk', async () => {
  const { criarServidorSimulado } = require(path.join(RAIZ, 'apps/IA Talk/backend/simulado/servidor-simulado'));
  const sim = criarServidorSimulado({ intervaloLogMs: 60000, intervaloQrMs: 60000 });
  const url = `http://127.0.0.1:${(await sim.iniciar(0, '127.0.0.1')).port}/app/ia-talk/shell.html`;
  try {
    await conferir(url);
    await classica(url, { skin: 'classica' });
    await classica(url, { status: 401 }); // entrada por telefone: sem sessão do IAHub
  } finally { await sim.fechar(); }
});

test('IA Licita', async () => {
  const { abrirBanco } = require(path.join(RAIZ, 'apps/IA Licita/backend/database'));
  const { criarAplicacao } = require(path.join(RAIZ, 'apps/IA Licita/backend/servidor'));
  const { assinarSessaoCookie } = require(path.join(RAIZ, 'apps/IA Licita/backend/acesso/ticket-hub'));
  const srv = http.createServer(criarAplicacao({ db: abrirBanco(':memory:') }));
  await new Promise((r) => { srv.listen(0, '127.0.0.1', r); });
  const url = `http://127.0.0.1:${srv.address().port}/app/ia-licita/shell.html`;
  const sessao = assinarSessaoCookie({
    empresa_id: '1', nome_empresa: 'Empresa A', usuario_id: '9', nome_usuario: 'Bia', papel: 'admin', rotinas: null,
    empresas_disponiveis: [{ id: '1', nome: 'Empresa A', rotinas: null }, { id: '2', nome: 'Empresa B', rotinas: null }],
  });
  const cookies = [{ name: 'licita.sid', value: encodeURIComponent(sessao), url }];
  try {
    await conferir(url, { cookies });
    await classica(url, { cookies, skin: 'classica' });
  } finally { srv.closeAllConnections(); srv.close(); }
});
