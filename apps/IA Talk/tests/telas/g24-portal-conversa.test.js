'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { criarServidorSimulado } = require('../../backend/simulado/servidor-simulado');

let browser;
test.before(async () => { browser = await chromium.launch({ headless: true }); });
test.after(async () => { await browser?.close(); });

async function ambiente(viewport = { width: 1440, height: 900 }) {
  const sim = criarServidorSimulado({ intervaloLogMs: 60000, intervaloQrMs: 60000, intervaloConversaMs: 0 });
  const addr = await sim.iniciar(0, '127.0.0.1');
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  const erros = [];
  page.on('pageerror', (e) => erros.push(e.message));
  await page.addInitScript(() => {
    try { if (sessionStorage.getItem('g24_test_tour') !== 'show') localStorage.setItem('talk_portal_g24_tour_visto', '1'); } catch (_) {}
  });
  return { sim, ctx, page, erros, url: `http://127.0.0.1:${addr.port}/app/ia-talk/j2a/atendimento?simular=atendente` };
}

test('G24: lista, abas, setores, espera, guia e tour lembrado', async () => {
  const a = await ambiente();
  try {
    let filtroSetor = null;
    await a.page.route('**/api/admin/conversas/contadores*', async (route) => {
      const resp = await route.fetch();
      const dados = await resp.json();
      dados.por_setor = [
        { id: 'set_suporte', nome: 'Suporte', abertas: 4, na_fila: 2 },
        { id: 'set_financeiro', nome: 'Financeiro', abertas: 2, na_fila: 1 },
      ];
      await route.fulfill({ response: resp, body: JSON.stringify(dados) });
    });
    a.page.on('request', (req) => {
      if (req.url().includes('/conversas?')) filtroSetor = new URL(req.url()).searchParams.get('setor_id');
    });
    await a.page.goto(a.url, { waitUntil: 'domcontentloaded' });
    await a.page.waitForSelector('#lista-conversas .atd-conv-item');
    const colunas = await a.page.evaluate(() => ['painel-resumo-topo', 'secao-chat-ativa'].map((id) => {
      const r = document.getElementById(id).getBoundingClientRect(); return { x: r.x, width: r.width };
    }).concat([(() => { const r = document.querySelector('.atd-col--lista').getBoundingClientRect(); return { x: r.x, width: r.width }; })()]));
    assert.ok(colunas[0].width >= 180 && colunas[0].x === 0, 'visões e setores ocupam uma coluna própria');
    assert.ok(colunas[2].x >= colunas[0].x + colunas[0].width, 'lista começa depois da navegação');
    assert.ok(colunas[1].x >= colunas[2].x + colunas[2].width, 'conversa começa depois da lista');
    assert.deepEqual(await a.page.locator('#lista-visoes [data-visao]:visible').allTextContents().then((x) => x.map((s) => s.replace(/\d+/g, '').trim())), ['Minhas conversas', 'Sem dono', 'Todas abertas', 'Encerradas']);
    assert.ok(await a.page.locator('#lista-setores .ptl-setor-icone').count() >= 3, 'setores exibem ícones coloridos');
    await a.page.click('#lista-visoes [data-visao="fila"]');
    await a.page.waitForSelector('#lista-conversas .atd-conv-item');
    assert.ok(await a.page.locator('.atd-espera').count() > 0);
    assert.ok(await a.page.locator('#lista-setores [data-setor="set_financeiro"]').isVisible());
    await a.page.click('#lista-setores [data-setor="set_financeiro"]');
    await a.page.waitForFunction(() => localStorage.getItem('talk_portal_setor') === 'set_financeiro');
    assert.equal(filtroSetor, 'set_financeiro');
    await a.page.click('#lista-setores [data-setor=""]');
    await a.page.waitForFunction(() => localStorage.getItem('talk_portal_setor') === '');
    assert.equal(filtroSetor, null);
    await a.page.click('#btn-menu-portal');
    await a.page.click('#btn-guia-portal');
    assert.equal(await a.page.isVisible('#ptl-guia'), true);
    assert.match(await a.page.textContent('#ptl-guia'), /Fila e Minhas/);
    await a.page.click('#btn-fechar-guia');

    await a.page.evaluate(() => { localStorage.removeItem('talk_portal_g24_tour_visto'); sessionStorage.setItem('g24_test_tour', 'show'); });
    await a.page.reload({ waitUntil: 'domcontentloaded' });
    await a.page.waitForSelector('#ptl-tour:not([hidden])');
    const tour = await a.page.locator('.ptl-tour-card').boundingBox();
    assert.ok(tour && tour.width >= 540 && tour.height >= 330, 'apresentação inicial deve ter dimensão de tela informativa');
    await a.page.click('#btn-pular-tour');
    await a.page.evaluate(() => sessionStorage.removeItem('g24_test_tour'));
    await a.page.reload({ waitUntil: 'domcontentloaded' });
    await a.page.waitForTimeout(1100);
    assert.equal(await a.page.isHidden('#ptl-tour'), true);
    assert.deepEqual(a.erros, []);
  } finally { await a.ctx.close(); await a.sim.fechar(); }
});

test('G24: atender, responder, nota, resposta rápida, anexo e menu de ações', async () => {
  const a = await ambiente();
  try {
    await a.page.goto(`${a.url}&conversa=cv_ex02`, { waitUntil: 'domcontentloaded' });
    await a.page.waitForSelector('#chat-ativo:not([hidden])');
    assert.equal(await a.page.textContent('#btn-assumir').then((s) => s.trim()), 'Atender esta conversa');
    await a.page.click('#btn-assumir');
    await a.page.waitForFunction(() => document.getElementById('chat-sub')?.textContent?.includes('Carla Souza'));
    await a.page.fill('#campo-msg', 'Olá! Vou cuidar do seu atendimento.');
    await a.page.click('#btn-enviar');
    await a.page.waitForFunction(() => document.getElementById('lista-mensagens')?.textContent?.includes('Vou cuidar'));
    await a.page.click('#btn-modo-nota');
    await a.page.fill('#campo-msg', 'Nota G24 visível apenas pela equipe.');
    await a.page.click('#btn-enviar');
    await a.page.waitForFunction(() => document.querySelector('.atd-msg--nota')?.textContent?.includes('Nota G24'));
    await a.page.click('#btn-modo-cliente');
    await a.page.fill('#campo-msg', '/saud');
    await a.page.waitForSelector('#slash-menu:not([hidden])');
    assert.ok(await a.page.locator('#slash-menu [data-slash-idx]').count() > 0);
    await a.page.setInputFiles('#input-anexo', { name: 'imagem-g24.png', mimeType: 'image/png', buffer: Buffer.from('89504e470d0a1a0a', 'hex') });
    await a.page.waitForSelector('#painel-previa-anexos:not([hidden])');
    assert.match(await a.page.textContent('#painel-previa-anexos'), /imagem-g24\.png/);
    await a.page.click('#btn-cancelar-anexo');
    await a.page.click('#btn-acoes-conversa');
    assert.match(await a.page.textContent('#ptl-menu-acoes'), /Transferir/);
    assert.match(await a.page.textContent('#ptl-menu-acoes'), /Encerrar/);
    await a.page.click('#ptl-menu-acoes [data-acao-original="btn-transferir"]');
    assert.equal(await a.page.isVisible('#popover-transferir'), true);
    await a.page.click('#btn-cancelar-transferir');
    await a.page.click('#btn-acoes-conversa');
    await a.page.click('#ptl-menu-acoes [data-acao-original="btn-encerrar"]');
    assert.equal(await a.page.isVisible('#popover-encerrar'), true);
    assert.deepEqual(a.erros, []);
  } finally { await a.ctx.close(); await a.sim.fechar(); }
});

test('G24 celular: lista, conversa, voltar e sem rolagem horizontal', async () => {
  const a = await ambiente({ width: 390, height: 844 });
  try {
    await a.page.goto(a.url, { waitUntil: 'domcontentloaded' });
    await a.page.waitForSelector('#lista-conversas .atd-conv-item');
    assert.ok(await a.page.locator('#lista-conversas .atd-conv-item').first().isVisible());
    await a.page.locator('#lista-conversas .atd-conv-item').first().click();
    await a.page.waitForSelector('#chat-ativo:not([hidden])');
    assert.equal(await a.page.isVisible('#secao-chat-ativa'), true);
    await a.page.click('#btn-mobile-lista');
    assert.ok(await a.page.locator('#lista-conversas .atd-conv-item').first().isVisible());
    const overflow = await a.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 1, `rolagem horizontal de ${overflow}px`);
    assert.deepEqual(a.erros, []);
  } finally { await a.ctx.close(); await a.sim.fechar(); }
});

test('G24 desktop: barras laterais recolhem e expandem pelas setas', async () => {
  const a = await ambiente();
  try {
    await a.page.goto(`${a.url}&conversa=cv_ex02`, { waitUntil: 'domcontentloaded' });
    await a.page.waitForSelector('#chat-ativo:not([hidden])');

    const setaSetores = await a.page.locator('#btn-toggle-resumo').boundingBox();
    assert.ok(setaSetores && Math.abs((setaSetores.y + setaSetores.height / 2) - 450) <= 2, 'seta dos setores fica centralizada na divisória');
    await a.page.click('#btn-toggle-resumo');
    assert.equal(await a.page.locator('#painel-resumo-topo').evaluate((el) => el.classList.contains('recolhido')), true);
    await a.page.waitForFunction(() => document.getElementById('painel-resumo-topo')?.getBoundingClientRect().width <= 1);
    assert.ok((await a.page.locator('#painel-resumo-topo').boundingBox())?.width <= 1, 'barra de setores fecha completamente');
    assert.equal(await a.page.isHidden('#atd-cards-corpo'), true);
    await a.page.click('#btn-toggle-resumo');
    assert.equal(await a.page.locator('#painel-resumo-topo').evaluate((el) => el.classList.contains('recolhido')), false);

    assert.equal(await a.page.isVisible('#btn-seta-lista'), true);
    await a.page.click('#btn-seta-lista');
    assert.equal(await a.page.locator('#workspace').evaluate((el) => el.classList.contains('lista-compacta')), true);
    assert.equal(await a.page.isHidden('#campo-busca'), true);
    assert.equal(await a.page.locator('#lista-conversas .atd-conv-corpo:visible').count(), 0);
    await a.page.click('#btn-seta-lista');
    assert.equal(await a.page.isVisible('#campo-busca'), true);

    assert.equal(await a.page.locator('#workspace').evaluate((el) => el.classList.contains('lateral-recolhida')), true);
    await a.page.click('#btn-seta-lateral');
    assert.equal(await a.page.locator('#workspace').evaluate((el) => el.classList.contains('lateral-recolhida')), false);
    assert.equal(await a.page.isVisible('#painel-lateral'), true);
    await a.page.click('#btn-fechar-lateral');
    assert.equal(await a.page.locator('#workspace').evaluate((el) => el.classList.contains('lateral-recolhida')), true);

    await a.page.click('#btn-menu-portal');
    await a.page.click('#btn-guia-portal');
    assert.equal(await a.page.isVisible('#ptl-guia'), true);
    await a.page.click('#btn-fechar-guia');
    assert.equal(await a.page.isHidden('#ptl-guia'), true);
    assert.deepEqual(a.erros, []);
  } finally { await a.ctx.close(); await a.sim.fechar(); }
});

test('G24 notebook: painel do contato abre pelo menu sem rolagem horizontal', async () => {
  const a = await ambiente({ width: 1024, height: 768 });
  try {
    await a.page.goto(`${a.url}&conversa=cv_ex02`, { waitUntil: 'domcontentloaded' });
    await a.page.waitForSelector('#chat-ativo:not([hidden])');
    await a.page.click('#btn-acoes-conversa');
    await a.page.click('#ptl-menu-acoes [data-acao-original="btn-seta-lateral"]');
    assert.equal(await a.page.locator('#workspace').evaluate((el) => el.classList.contains('gaveta-aberta')), true);

    await a.page.click('#btn-fechar-lateral');
    assert.equal(await a.page.locator('#workspace').evaluate((el) => el.classList.contains('gaveta-aberta')), false);
    await a.page.click('#btn-acoes-conversa');
    await a.page.click('#ptl-menu-acoes [data-acao-original="btn-seta-lateral"]');
    assert.equal(await a.page.locator('#workspace').evaluate((el) => el.classList.contains('gaveta-aberta')), true);
    const overflow = await a.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 1, `rolagem horizontal de ${overflow}px`);
    assert.deepEqual(a.erros, []);
  } finally { await a.ctx.close(); await a.sim.fechar(); }
});
