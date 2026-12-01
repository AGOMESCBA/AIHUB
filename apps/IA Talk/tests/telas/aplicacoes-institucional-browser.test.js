'use strict';

// Tela Aplicações na primeira homologação do modelo híbrido (contratos.md §3 e §14):
// só número institucional é autorizável; vínculo antigo com individual aparece como
// incompatível e sai ao salvar. Navegador real (Playwright) contra o servidor simulado,
// um servidor novo por teste (os testes alteram o estado em memória).

const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { criarServidorSimulado } = require('../../backend/simulado/servidor-simulado');

let browser;
let sim;
let baseUrl;
let origem;

test.before(async () => { browser = await chromium.launch({ headless: true }); });
test.after(async () => { await browser?.close(); });
test.beforeEach(async () => {
  sim = criarServidorSimulado({ intervaloLogMs: 60000, intervaloQrMs: 60000, intervaloConversaMs: 600000, log: { info() {}, warn() {}, error() {} } });
  const addr = await sim.iniciar(0, '127.0.0.1');
  origem = `http://127.0.0.1:${addr.port}`;
  baseUrl = `${origem}/app/ia-talk`;
});
test.afterEach(async () => { await sim?.fechar(); });

const MOVEL = { width: 390, height: 844 };

// A tela carrega o Tabulator do unpkg. Para o teste não sair da máquina, o arquivo é trocado
// por este substituto mínimo (linhas clicáveis da lista); métodos não usados viram no-op.
const TABULATOR_FALSO = `window.Tabulator = class {
  constructor(sel, opcoes) {
    this.el = document.querySelector(sel); this.opcoes = opcoes; this.ouvintes = {};
    setTimeout(() => this.emitir('tableBuilt'), 0);
    return new Proxy(this, { get: (t, k) => (k in t ? t[k] : () => []) });
  }
  on(evento, fn) { (this.ouvintes[evento] ||= []).push(fn); }
  emitir(evento, ...args) { (this.ouvintes[evento] || []).forEach((fn) => fn(...args)); }
  replaceData(itens) { this.el.innerHTML = ''; return this.addData(itens); }
  addData(itens) {
    for (const dado of itens) {
      const el = document.createElement('div');
      el.className = 'tabulator-row';
      el.textContent = dado.nome;
      const linha = { getData: () => dado, getElement: () => el };
      el.addEventListener('click', (ev) => this.emitir('rowClick', ev, linha));
      this.el.appendChild(el);
    }
    return Promise.resolve();
  }
};`;

async function novaPagina(viewport = { width: 1440, height: 900 }) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(origem)) return route.continue();
    if (/tabulator-tables@[\d.]+\/dist\/js\/tabulator\.min\.js$/.test(url)) return route.fulfill({ contentType: 'text/javascript', body: TABULATOR_FALSO });
    if (/tabulator-tables@[\d.]+\/dist\/css\/tabulator\.min\.css$/.test(url)) return route.fulfill({ contentType: 'text/css', body: '' });
    return route.abort();
  });
  const erros = [];
  const externas = [];
  const corpos = [];
  page.on('pageerror', (err) => erros.push(err.message));
  page.on('console', (msg) => { if (msg.type() === 'error') erros.push(msg.text()); });
  page.on('request', (req) => {
    const url = req.url();
    // Nada fora do próprio simulado (fora o Tabulator, servido localmente acima) e nada para o IA Command.
    const tabulator = /^https:\/\/unpkg\.com\/tabulator-tables@/.test(url);
    // (app_iacommand é só o id de um cadastro do próprio Talk; rota do IA Command seria /ia-command/ ou /api/ia-command.)
    if ((!url.startsWith(origem) && !tabulator) || /\/ia-command(\/|$)/i.test(new URL(url).pathname)) externas.push(url);
    if (/\/api\/admin\/aplicacoes/.test(url) && ['POST', 'PUT'].includes(req.method())) corpos.push({ metodo: req.method(), url, corpo: req.postDataJSON() });
  });
  return { ctx, page, erros, externas, corpos };
}

async function api(caminho, opcoes = {}) {
  const r = await fetch(`${baseUrl}/api/admin${caminho}`, {
    method: opcoes.method || 'GET', headers: { 'Content-Type': 'application/json' },
    body: opcoes.corpo ? JSON.stringify(opcoes.corpo) : undefined,
  });
  return { status: r.status, corpo: await r.json() };
}

const opcoesDeCanal = (page) => page.$$eval('#lista-canais input[data-canal]', (els) => els.map((e) => e.dataset.canal));
const semRolagemHorizontal = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

async function conferirOpcoesInstitucionais(page) {
  const ids = await opcoesDeCanal(page);
  assert.deepEqual(ids.sort(), ['cn_financeiro', 'cn_suporte', 'cn_teste'], 'só os institucionais da empresa');
  assert.equal(ids.includes('cn_diretoria'), false, 'individual não é opção');
  assert.equal(ids.includes('cn_horizonte'), false, 'canal de outra empresa não aparece');
  const texto = await page.textContent('#lista-canais');
  assert.doesNotMatch(texto, /Diretoria|Obras Horizonte/);
  for (const card of await page.$$('#lista-canais label.tlk-check-card')) {
    const t = await card.textContent();
    assert.match(t, /Institucional/, 'cada opção diz que é institucional');
    assert.match(t, /••/, 'número mascarado');
    assert.doesNotMatch(t, /5565999\d{6}/, 'número nunca completo');
  }
}

for (const [rotulo, viewport] of [['desktop', undefined], ['celular', MOVEL]]) {
  test(`Aplicações (${rotulo}): criação e edição só oferecem números institucionais da empresa`, async () => {
    const { ctx, page, erros, externas, corpos } = await novaPagina(viewport);
    try {
      // Pré-condição: o simulado tem o individual e o canal de outra empresa, e a API não os lista na J2A.
      const lista = (await api('/canais?limite=200')).corpo.itens;
      assert.equal(lista.find((c) => c.id === 'cn_diretoria')?.tipo_numero, 'individual');
      assert.equal(lista.some((c) => c.id === 'cn_horizonte'), false);

      await page.goto(`${baseUrl}/aplicacoes.html`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.tabulator-row');
      await page.click('#btn-nova');
      await page.waitForSelector('#vista-detalhe:not([hidden])');
      await conferirOpcoesInstitucionais(page);
      assert.equal(await page.isVisible('#aviso-canais-incompativeis'), false);

      await page.fill('#c-nome', 'Sistema de cobrança');
      await page.check('#lista-canais input[data-canal="cn_teste"]');
      await page.click('#btn-salvar');
      await page.waitForSelector('#painel-tokens:not([hidden])');
      assert.deepEqual(corpos.at(-1).corpo.canais_autorizados, ['cn_teste']);
      const criada = (await api('/aplicacoes?limite=50')).corpo.itens.find((a) => a.nome === 'Sistema de cobrança');
      assert.deepEqual(criada.canais_autorizados, ['cn_teste']);

      // Edição de uma aplicação existente (IA Command, ligada ao institucional Suporte).
      await page.goto(`${baseUrl}/aplicacoes.html?id=app_iacommand`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#vista-detalhe:not([hidden])');
      await conferirOpcoesInstitucionais(page);
      assert.equal(await page.isChecked('#lista-canais input[data-canal="cn_suporte"]'), true);
      assert.equal(await semRolagemHorizontal(page), true, 'sem rolagem horizontal');

      assert.deepEqual(externas, []);
      assert.deepEqual(erros, []);
    } finally {
      await ctx.close();
    }
  });

  test(`Aplicações (${rotulo}): vínculo antigo com individual mostra aviso e salvar remove só ele`, async () => {
    const { ctx, page, erros, externas, corpos } = await novaPagina(viewport);
    try {
      const canalAntes = (await api('/canais/cn_diretoria')).corpo;
      const atuacaoAntes = (await api('/canais/cn_diretoria/atuacao')).corpo.canal;

      await page.goto(`${baseUrl}/aplicacoes.html?id=app_legado`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#vista-detalhe:not([hidden])');
      await page.waitForSelector('#aviso-canais-incompativeis');
      const aviso = await page.textContent('#aviso-canais-incompativeis');
      assert.match(aviso, /Configuração incompatível/);
      assert.match(aviso, /Diretoria \(Ana\)/);
      assert.match(aviso, /removido/);
      // Não finge que o individual continua autorizado: não há caixa marcada para ele.
      assert.equal(await page.$('#lista-canais input[data-canal="cn_diretoria"]'), null);
      assert.equal(await page.isChecked('#lista-canais input[data-canal="cn_teste"]'), true);
      assert.equal(await semRolagemHorizontal(page), true, 'sem rolagem horizontal');

      await page.click('#btn-salvar');
      await page.waitForSelector('#aviso-canais-incompativeis', { state: 'detached' });
      assert.deepEqual(corpos.at(-1).corpo.canais_autorizados, ['cn_teste'], 'o corpo leva só o institucional');
      assert.deepEqual((await api('/aplicacoes/app_legado')).corpo.canais_autorizados, ['cn_teste']);

      // O canal, o titular e as autorizações não mudam; a alteração entra na auditoria normal.
      assert.deepEqual((await api('/canais/cn_diretoria')).corpo, canalAntes);
      assert.deepEqual((await api('/canais/cn_diretoria/atuacao')).corpo.canal, atuacaoAntes);
      const auditoria = (await api('/auditoria?acao=aplicacao.alterada&limite=50')).corpo.itens;
      assert.ok(auditoria.some((a) => a.acao === 'aplicacao.alterada' && /Portal legado/.test(a.resumo)));

      assert.deepEqual(externas, []);
      assert.deepEqual(erros, []);
    } finally {
      await ctx.close();
    }
  });
}

test('Aplicações: recusa do backend por canal individual fica no campo, com o formulário aberto e os dados digitados', async () => {
  const { ctx, page, erros, externas } = await novaPagina();
  try {
    await page.goto(`${baseUrl}/aplicacoes.html`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.tabulator-row');
    await page.click('#btn-nova');
    await page.waitForSelector('#vista-detalhe:not([hidden])');
    await page.fill('#c-nome', 'Integração do estoque');
    await page.fill('#c-descricao', 'Avisos de ruptura');
    await page.check('#lista-canais input[data-canal="cn_teste"]');

    // Corrida real: o número vira individual depois que a tela carregou as opções.
    const virou = await api('/canais/cn_teste/atuacao', { method: 'PUT', corpo: { tipo: 'individual', titular_id: 'usr_ana' } });
    assert.equal(virou.status, 200);

    const resposta = page.waitForResponse((r) => /\/api\/admin\/aplicacoes$/.test(r.url()) && r.request().method() === 'POST');
    await page.click('#btn-salvar');
    assert.equal((await resposta).status(), 400);
    await page.waitForSelector('#erro-canais_autorizados');
    assert.match(await page.textContent('#erro-canais_autorizados'), /números individuais/);
    assert.equal(await page.isVisible('#alerta-form'), false, 'sem erro genérico quando há mensagem por campo');
    assert.equal(await page.isVisible('#vista-detalhe'), true, 'formulário continua aberto');
    assert.equal(await page.inputValue('#c-nome'), 'Integração do estoque');
    assert.equal(await page.inputValue('#c-descricao'), 'Avisos de ruptura');
    assert.equal(await page.isChecked('#lista-canais input[data-canal="cn_teste"]'), true);
    assert.equal((await api('/aplicacoes?limite=50')).corpo.itens.some((a) => a.nome === 'Integração do estoque'), false);

    // Esse 400 aparece no console do navegador como recurso com falha; é o esperado aqui.
    assert.deepEqual(erros.filter((e) => !/status of 400/.test(e)), []);
    assert.deepEqual(externas, []);
  } finally {
    await ctx.close();
  }
});

test('Aplicações: tokens, contador de ativos e webhook continuam funcionando na aplicação com vínculo antigo', async () => {
  const { ctx, page, erros, externas } = await novaPagina();
  try {
    await page.goto(`${baseUrl}/aplicacoes.html?id=app_legado`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#vista-detalhe:not([hidden])');
    assert.match(await page.textContent('#sub-detalhe'), /0 token\(s\) ativo\(s\)/);

    await page.click('#aba-tokens');
    await page.waitForSelector('#painel-tokens:not([hidden])');
    await page.click('#btn-gerar-token');
    await page.waitForSelector('#quadro-token-novo:not([hidden])');
    assert.match(await page.textContent('#valor-token-novo'), /^tk_teste_/);
    assert.match(await page.textContent('#sub-detalhe'), /1 token\(s\) ativo\(s\)/);
    await page.click('#btn-ocultar-token');

    await page.click('#aba-webhook');
    await page.waitForSelector('#painel-webhook:not([hidden])');
    await page.fill('#c-wh-url', 'https://exemplo.invalid/webhooks/ia-talk');
    await page.check('#c-wh-ativo');
    await page.click('#btn-salvar-webhook');
    await page.waitForSelector('.tlk-toast--ok');
    const app = (await api('/aplicacoes/app_legado')).corpo;
    assert.deepEqual(app.webhook.url, 'https://exemplo.invalid/webhooks/ia-talk');
    assert.equal(app.webhook.ativo, true);
    // Salvar o webhook não mexe nos canais (o PUT vai sem canais_autorizados).
    assert.deepEqual(app.canais_autorizados, ['cn_teste', 'cn_diretoria']);
    assert.equal(app.tokens.filter((t) => !t.revogado_em).length, 1);

    assert.deepEqual(externas, []);
    assert.deepEqual(erros, []);
  } finally {
    await ctx.close();
  }
});
