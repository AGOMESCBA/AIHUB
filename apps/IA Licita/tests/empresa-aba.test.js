'use strict';

// Empresa por aba no IA Licita: servidor (isolamento e permissões) e shell no navegador.
// Banco em memória, segredo de teste, sem processador e sem rede externa.
process.env.IA_LICITA_SESSION_SECRET = 'segredo-de-teste';
delete process.env.IA_LICITA_DEV_AUTH;
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');
const { abrirBanco } = require('../backend/database');
const { criarAplicacao, autenticarSocket } = require('../backend/servidor');
const { assinarSessaoCookie } = require('../backend/acesso/ticket-hub');

let db, srv, base;
const EMPRESAS = [{ id: '1', nome: 'Empresa A', rotinas: ['licita-perfis'] }, { id: '2', nome: 'Empresa B', rotinas: ['licita-triagem'] }, { id: '3', nome: 'Empresa C', rotinas: ['licita-perfis', 'licita-segmentos'] }];
const sessao = (extra = {}) => assinarSessaoCookie({ empresa_id: '1', nome_empresa: 'Empresa A', usuario_id: '9', nome_usuario: 'Bia', papel: 'gestor', rotinas: ['licita-perfis'], empresas_disponiveis: EMPRESAS, ...extra });
const admin = () => sessao({ papel: 'admin', rotinas: null, empresas_disponiveis: EMPRESAS.map(e => ({ ...e, rotinas: null })) });
const pedir = async (cookie, caminho, aba, op = {}) => {
  const r = await fetch(`${base}/api${caminho}`, { method: op.metodo || 'GET', headers: { cookie: `licita.sid=${encodeURIComponent(cookie)}`, 'Content-Type': 'application/json', ...(aba ? { 'X-Licita-Empresa': aba } : {}) }, body: op.corpo && JSON.stringify(op.corpo) });
  return { status: r.status, corpo: await r.json().catch(() => null) };
};

test.before(async () => {
  db = abrirBanco(':memory:');
  srv = http.createServer(criarAplicacao({ db }));
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}/app/ia-licita`;
});
test.after(() => { srv.closeAllConnections(); srv.close(); });

test('a aba usa a empresa e as rotinas dela; fora da lista assinada, recusa', async () => {
  const c = sessao();
  assert.equal((await pedir(c, '/sessao')).corpo.sessao.empresa_id, '1');
  const naC = (await pedir(c, '/sessao', '3')).corpo.sessao;
  assert.deepEqual([naC.empresa_id, naC.nome_empresa, naC.rotinas], ['3', 'Empresa C', ['licita-perfis', 'licita-segmentos']]);
  assert.equal((await pedir(c, '/perfis')).status, 200);
  assert.equal((await pedir(c, '/perfis', '2')).status, 403, 'rotina de A não vale em B');
  assert.equal((await pedir(c, '/sessao', '7')).status, 403);
  assert.equal((await pedir(c, '/sessao?empresa_aba=7')).status, 403);
  assert.equal((await pedir(c, '/sessao?empresa_aba=3')).corpo.sessao.empresa_id, '3');
  const antiga = sessao({ empresas_disponiveis: EMPRESAS.map(({ id, nome }) => ({ id, nome })) });
  assert.equal((await pedir(antiga, '/sessao', '3')).status, 403, 'sessão antiga pede nova entrada');
  assert.equal((await pedir('falso.falso', '/sessao', '3')).status, 401);
});

test('gravação da aba fica na empresa da aba', async () => {
  const c = admin();
  const r = await pedir(c, '/segmentos', '3', { metodo: 'POST', corpo: { nome: 'Só da C' } });
  assert.equal(r.status, 201);
  const tem = async (aba) => (await pedir(c, '/segmentos', aba)).corpo.itens.some(s => s.nome === 'Só da C');
  assert.deepEqual([await tem('3'), await tem('1'), await tem(null)], [true, false, false]);
});

test('troca no cabeçalho leva as rotinas da nova empresa; socket segue a aba', async () => {
  const c = sessao();
  assert.deepEqual((await pedir(c, '/sessao/empresa', null, { metodo: 'POST', corpo: { empresa_id: '2' } })).corpo.sessao.rotinas, ['licita-triagem']);
  assert.equal((await pedir(c, '/sessao/empresa', null, { metodo: 'POST', corpo: { empresa_id: '7' } })).status, 404);
  const conectar = (empresa) => { const s = { handshake: { headers: { cookie: `licita.sid=${encodeURIComponent(c)}` }, auth: { empresa } } }; let erro; autenticarSocket(s, (e) => { erro = e; }); return erro ? erro.message : s.data.ctx.empresa_id; };
  assert.deepEqual([conectar(''), conectar('3'), conectar('7')], ['1', '3', 'sem_permissao']);
});

test('shell: cada aba com a sua empresa', async () => {
  const b = await chromium.launch();
  try {
    const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addCookies([{ name: 'licita.sid', value: encodeURIComponent(admin()), url: base }]);
    const p = await ctx.newPage(), erros = [], pedidos = [];
    p.on('pageerror', e => erros.push(e.message));
    p.on('request', r => { if (r.frame() !== p.mainFrame() && r.url().includes('/app/ia-licita/api/')) pedidos.push([new URL(r.url()).pathname.split('/api')[1], r.headers()['x-licita-empresa']]); });
    await p.route(u => u.hostname !== '127.0.0.1', r => (/tabulator.*\.(js|css)$/.test(r.request().url())
      ? r.fulfill({ path: path.join(__dirname, '../../IA Talk/frontend/vendor/tabulator', `tabulator.min.${r.request().url().split('.').pop()}`) }) : r.abort()));
    await p.route('**/iahub/**', r => r.fulfill({ contentType: 'text/html', body: '<p>IAHub</p>' }));
    await p.goto(`${base}/shell.html`);
    await p.waitForFunction(() => window._licitaSessao);
    const menu = (tela) => p.evaluate(t => [...document.querySelectorAll('#sidebar-nav a')].find(a => (a.dataset.tabId || a.dataset.rotina) === t).click(), tela);
    const abas = () => p.$$eval('.mdi-iframe', fs => fs.map(f => [new URL(f.src).pathname.split('/').pop(), f.dataset.empresa, f.classList.contains('active')]));
    const trocar = async (nome) => { await p.click('#mdi-emp-btn'); await p.click(`#mdi-emp-menu button:has-text("${nome}")`); };
    assert.equal(await p.isHidden('#mdi-emp-bar'), true);
    await menu('licita-segmentos'); await p.waitForTimeout(400);
    assert.match(await p.innerText('#mdi-emp-btn'), /Empresa A/);
    pedidos.length = 0;
    await trocar('Empresa C'); await p.waitForTimeout(600);
    assert.ok(pedidos.length && pedidos.every(x => x[1] === '3'), JSON.stringify(pedidos));
    assert.match(await p.innerText('#badge-empresa'), /Empresa A/, 'cabeçalho não muda');
    assert.ok(await p.frames().at(-1).getByText('Só da C').first().isVisible());
    await menu('licita-segmentos');
    assert.deepEqual(await abas(), [['segmentos.html', '3', false], ['segmentos.html', '1', true]]);
    await p.click('.mdi-tab >> nth=0');
    await p.evaluate(() => abrirAbaLicita('edital_x', 'Edital', '/app/ia-licita/edital.html?id=x'));
    assert.deepEqual((await abas()).pop(), ['edital.html', '3', true], 'tela que abre outra leva a empresa da aba');
    await menu('iahub-central-apis');
    assert.match(await p.$eval('.mdi-iframe.active', f => f.src), /empresa_id=1$/);
    await trocar('Empresa B');
    assert.match(await p.$eval('.mdi-iframe.active', f => f.src), /empresa_id=2$/);
    await p.click('.mdi-tab >> nth=1'); await trocar('Empresa C');
    assert.equal((await abas()).filter(a => a[0] === 'segmentos.html').length, 1, 'sem aba repetida');
    await p.click('.mdi-tab.active .mdi-tab-close'); assert.equal((await abas()).length, 2);
    await p.setViewportSize({ width: 390, height: 844 });
    await p.click('#mdi-emp-btn');
    const c = await p.locator('#mdi-emp-menu').boundingBox();
    assert.ok(c.x >= 0 && c.x + c.width <= 390);
    assert.deepEqual(erros, []);
  } finally { await b.close(); }
});
