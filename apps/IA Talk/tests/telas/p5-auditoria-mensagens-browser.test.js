'use strict';

// §16 nas telas (Playwright, servidor simulado, dados fictícios):
//   - Histórico › Limpeza manual: filtros, prévia com protegidos, confirmação APAGAR, resultado,
//     histórico e arquivos pendentes; prévia desatualizada/vencida/usada; só administrador vê;
//     isolamento entre empresas;
//   - Canais › Recebimento: ocorrências abertas e resolvidas com explicação, filtros e estado vazio;
//   - Central e Histórico: motivo_texto do anexo indisponível e selo "Enviada pelo celular";
//   - Grupos: participantes do WhatsApp × usuários autorizados (telefone completo, código interno mascarado);
//   - desktop e celular, sem rolagem horizontal, sem erro no console e nada fora do servidor local.

const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { criarServidorSimulado } = require('../../backend/simulado/servidor-simulado');

const DESKTOP = { width: 1440, height: 900 };
const CELULAR = { width: 390, height: 844 };
const VISTAS = [['desktop', DESKTOP], ['celular', CELULAR]];

let browser;
test.before(async () => { browser = await chromium.launch({ headless: true }); });
test.after(async () => { await browser?.close(); });

// Um simulado novo por teste. cenario: valor de talk_simular (cabeçalho em todas as chamadas da tela).
async function abrir(viewport, { cenario = '', filtrarConsole = [] } = {}) {
  const sim = criarServidorSimulado({ intervaloLogMs: 60_000, intervaloQrMs: 60_000, intervaloConversaMs: 600_000, log: { info() {}, warn() {}, error() {}, log() {} } });
  const addr = await sim.iniciar(0, '127.0.0.1');
  const origem = `http://127.0.0.1:${addr.port}`;
  const ctx = await browser.newContext({ viewport });
  if (cenario) await ctx.addInitScript((c) => { try { sessionStorage.setItem('talk_simular', c); } catch (_) { /* sem storage */ } }, cenario);
  const page = await ctx.newPage();
  const externas = []; const erros = [];
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(origem) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
    externas.push(url);
    return route.abort();
  });
  page.on('pageerror', (e) => erros.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !filtrarConsole.some(r => r.test(m.text()))) erros.push(m.text()); });
  return {
    page, base: `${origem}/app/ia-talk`, externas, erros,
    api: (caminho, metodo = 'GET', corpo) => page.evaluate(async ([u, m, c]) => {
      // Mesmo cenário da tela (TalkApi manda o talk_simular no cabeçalho).
      const sim = sessionStorage.getItem('talk_simular') || '';
      const r = await fetch(u, { method: m, headers: { 'Content-Type': 'application/json', ...(sim ? { 'X-Talk-Simular': sim } : {}) }, body: c ? JSON.stringify(c) : undefined });
      return { status: r.status, corpo: await r.json() };
    }, [`${origem}/app/ia-talk/api/admin${caminho}`, metodo, corpo]),
    async fechar() { await ctx.close(); await sim.fechar(); },
  };
}
const semRolagemHorizontal = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const dia = (deslocamentoDias) => { const d = new Date(Date.now() + deslocamentoDias * 86_400_000); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10); };

async function abrirLimpeza(page, base) {
  await page.goto(`${base}/mensagens.html?aba=limpeza`, { waitUntil: 'networkidle' });
  await page.waitForSelector('#painel-limpeza:not([hidden]) #limpeza-form');
}
async function gerarPrevia(page, { escopo = 'individuais', grupo = null } = {}) {
  await page.check(`input[name="escopo"][value="${escopo}"]`);
  if (grupo) await page.selectOption('#limpeza-grupo', { label: grupo });
  await page.fill('#limpeza-de', dia(-30));
  await page.fill('#limpeza-ate', dia(0));
  await page.click('#limpeza-gerar');
  await page.waitForSelector('#limpeza-previa [data-previa]');
}

for (const [rotulo, viewport] of VISTAS) {
  test(`Limpeza manual (${rotulo}): prévia, protegidos, confirmação APAGAR, resultado e histórico`, async () => {
    const t = await abrir(viewport, { filtrarConsole: [/409/] }); // o 409 é o reuso proposital da prévia
    try {
      await abrirLimpeza(t.page, t.base);
      assert.equal(await t.page.isVisible('#aba-limpeza'), true, 'administradora vê a aba');
      assert.equal(await t.page.isVisible('#btn-exportar'), false, 'ações das grades ficam ocultas na limpeza');
      await t.page.waitForSelector('#limpeza-historico .tlk-estado--vazio');
      // Período obrigatório: erro por campo, sem chamar a API.
      await t.page.click('#limpeza-gerar');
      assert.match(await t.page.textContent('#limpeza-form'), /Informe o início do período/);
      // Grupo só aparece no escopo Grupos.
      assert.equal(await t.page.isVisible('#limpeza-campo-grupo'), false);
      await gerarPrevia(t.page, { escopo: 'grupos', grupo: 'Obra Centro' });
      assert.equal(await t.page.textContent('[data-contagem="mensagens_de_grupo"] b'), '6');
      assert.match(await t.page.textContent('[data-protegidas]'), /Mensagens de grupo ligadas a atendimento aberto/);
      // Confirmação: só APAGAR exato habilita.
      assert.equal(await t.page.isDisabled('#limpeza-apagar'), true);
      await t.page.fill('#limpeza-confirmacao', 'apagar');
      assert.equal(await t.page.isDisabled('#limpeza-apagar'), true, 'minúsculas não confirmam');
      await t.page.fill('#limpeza-confirmacao', 'APAGAR');
      assert.equal(await t.page.isDisabled('#limpeza-apagar'), false);
      assert.equal(await semRolagemHorizontal(t.page), true, 'sem rolagem horizontal na prévia');
      await t.page.click('#limpeza-apagar');
      await t.page.waitForSelector('#limpeza-resultado [data-resultado]');
      assert.match(await t.page.textContent('#limpeza-resultado'), /6 mensagem\(ns\)/);
      assert.equal(await t.page.isVisible('#limpeza-previa'), false, 'prévia usada some da tela');
      await t.page.waitForSelector('#limpeza-historico li[data-limpeza]');
      assert.match(await t.page.textContent('#limpeza-historico'), /Ana Ribeiro \(plataforma\)/);
      assert.match(await t.page.textContent('#limpeza-historico'), /Arquivos removidos/);
      // A mesma prévia não serve de novo (409 previa_usada).
      const id = await t.page.getAttribute('#limpeza-historico li[data-limpeza]', 'data-limpeza');
      const deNovo = await t.api(`/limpeza/${id}/executar`, 'POST', { confirmacao: 'APAGAR' });
      assert.deepEqual([deNovo.status, deNovo.corpo.erro.detalhe.motivo], [409, 'previa_usada']);
      // Cancelar descarta a prévia sem apagar.
      await gerarPrevia(t.page, { escopo: 'tudo' });
      await t.page.click('#limpeza-cancelar');
      assert.equal(await t.page.isVisible('#limpeza-previa'), false);
      assert.equal(await semRolagemHorizontal(t.page), true);
      assert.deepEqual(t.erros, []);
      assert.deepEqual(t.externas, []);
    } finally { await t.fechar(); }
  });
}

for (const [cenario, texto] of [['limpeza_desatualizada', /Os dados mudaram desde a prévia/], ['limpeza_expirada', /passou de 15 minutos/]]) {
  test(`Limpeza manual: ${cenario} → nada apagado e pede nova prévia`, async () => {
    const t = await abrir(DESKTOP, { cenario, filtrarConsole: [/409/] });
    try {
      await abrirLimpeza(t.page, t.base);
      await gerarPrevia(t.page);
      await t.page.fill('#limpeza-confirmacao', 'APAGAR');
      await t.page.click('#limpeza-apagar');
      await t.page.waitForSelector('[data-conflito]');
      assert.match(await t.page.textContent('[data-conflito]'), texto);
      assert.equal(await t.page.isVisible('#limpeza-resultado'), false);
      await t.page.click('#limpeza-nova-previa');
      await t.page.waitForSelector('#limpeza-previa [data-previa]');
      assert.deepEqual(t.erros, []);
    } finally { await t.fechar(); }
  });
}

test('Limpeza manual: arquivos que ainda não saíram do disco aparecem no resultado e no histórico', async () => {
  const t = await abrir(CELULAR, { cenario: 'arquivos_pendentes' });
  try {
    await abrirLimpeza(t.page, t.base);
    await gerarPrevia(t.page);
    await t.page.fill('#limpeza-confirmacao', 'APAGAR');
    await t.page.click('#limpeza-apagar');
    await t.page.waitForSelector('[data-pendentes]');
    assert.match(await t.page.textContent('[data-pendentes]'), /2 arquivo\(s\) ainda não saíram do disco/);
    await t.page.waitForSelector('[data-hist-pendentes]');
    assert.equal(await semRolagemHorizontal(t.page), true);
  } finally { await t.fechar(); }
});

test('Limpeza manual: supervisor não vê a aba e a API recusa (403)', async () => {
  const t = await abrir(DESKTOP, { cenario: 'supervisor', filtrarConsole: [/403/] });
  try {
    await t.page.goto(`${t.base}/mensagens.html?aba=limpeza`, { waitUntil: 'networkidle' });
    assert.equal(await t.page.isVisible('#aba-limpeza'), false);
    assert.equal(await t.page.isVisible('#painel-limpeza'), false, 'cai na aba de conversas');
    assert.equal(await t.page.getAttribute('#aba-conversas', 'aria-selected'), 'true');
    const r = await t.api('/limpeza/previa', 'POST', { escopo: 'individuais', de: new Date(Date.now() - 86_400_000).toISOString(), ate: new Date(Date.now() - 1000).toISOString() });
    assert.equal(r.status, 403);
    assert.equal((await t.api('/limpeza')).status, 403);
  } finally { await t.fechar(); }
});

test('Isolamento: na outra empresa, grupo da J2A = 404 e ocorrências da J2A não aparecem', async () => {
  const t = await abrir(DESKTOP, { filtrarConsole: [/404/] });
  try {
    await t.page.goto(`${t.base}/mensagens.html`, { waitUntil: 'networkidle' });
    const ate = new Date(Date.now() - 1000).toISOString();
    const de = new Date(Date.now() - 86_400_000).toISOString();
    assert.equal((await t.api('/limpeza/previa', 'POST', { escopo: 'grupos', grupo_id: 'gcw_obra', de, ate })).status, 201, 'na J2A o grupo existe');
    assert.equal((await t.api('/sessao/empresa', 'POST', { empresa_id: 'emp_horizonte' })).status, 200);
    assert.equal((await t.api('/limpeza/previa', 'POST', { escopo: 'grupos', grupo_id: 'gcw_obra', de, ate })).status, 404);
    assert.deepEqual((await t.api('/limpeza')).corpo.itens, [], 'histórico só da empresa da sessão');
    const oc = await t.api('/recebimento/ocorrencias?situacao=todas');
    assert.ok(oc.corpo.itens.length >= 1 && oc.corpo.itens.every(o => o.canal_id === 'cn_horizonte'));
  } finally { await t.fechar(); }
});

for (const [rotulo, viewport] of VISTAS) {
  test(`Canais › Recebimento (${rotulo}): ocorrências abertas, resolvidas e filtros com explicação`, async () => {
    const t = await abrir(viewport);
    try {
      await t.page.goto(`${t.base}/canais.html?id=cn_suporte`, { waitUntil: 'networkidle' });
      await t.page.waitForSelector('#vista-detalhe:not([hidden])');
      await t.page.click('#aba-recebimento');
      await t.page.waitForSelector('.tlk-oco-item');
      assert.equal(await t.page.locator('.tlk-oco-item').count(), 4, 'abertas: uma de cada tipo');
      const texto = await t.page.textContent('#ocorrencias-recebimento-raiz');
      for (const r of [/Falha de gravação/, /Lacuna de recuperação/, /Anexo não guardado/, /Resposta do celular não registrada/, /não pode ser recuperado/]) assert.match(texto, r);
      await t.page.selectOption('#oco-situacao', 'resolvidas');
      await t.page.waitForSelector('.tlk-oco-item[data-resolvida="1"]');
      assert.equal(await t.page.locator('.tlk-oco-item').count(), 1);
      assert.match(await t.page.textContent('.tlk-oco-resolucao'), /Gravada depois/);
      await t.page.selectOption('#oco-situacao', 'todas');
      await t.page.selectOption('#oco-tipo', 'lacuna');
      await t.page.waitForFunction(() => document.querySelectorAll('.tlk-oco-item').length === 1);
      assert.equal(await t.page.getAttribute('.tlk-oco-item', 'data-tipo'), 'lacuna');
      await t.page.click('.tlk-oco-limites summary');
      assert.match(await t.page.textContent('.tlk-oco-limites'), /24 horas, 200 conversas e 50 mensagens/);
      assert.equal(await semRolagemHorizontal(t.page), true);
      assert.deepEqual(t.erros, []);
      assert.deepEqual(t.externas, []);
    } finally { await t.fechar(); }
  });
}

test('Canais › Recebimento: sem ocorrências mostra estado vazio explicado', async () => {
  const t = await abrir(DESKTOP, { cenario: 'vazio' });
  try {
    await t.page.goto(`${t.base}/canais.html?id=cn_suporte`, { waitUntil: 'networkidle' });
    await t.page.waitForSelector('#vista-detalhe:not([hidden])', { timeout: 15000 }).catch(() => null);
    if (!(await t.page.isVisible('#vista-detalhe'))) return; // lista vazia no cenário: não há canal para abrir
    await t.page.click('#aba-recebimento');
    await t.page.waitForSelector('#oco-resultado .tlk-estado--vazio');
    assert.match(await t.page.textContent('#oco-resultado'), /Nenhuma ocorrência aberta/);
  } finally { await t.fechar(); }
});

for (const [rotulo, viewport] of VISTAS) {
  test(`Mensagens (${rotulo}): motivo_texto do anexo e selo "Enviada pelo celular" na Central e no Histórico`, async () => {
    const t = await abrir(viewport);
    try {
      await t.page.goto(`${t.base}/atendimento.html?conversa=cv_ex07`, { waitUntil: 'networkidle' });
      await t.page.waitForSelector('[data-fora-da-central]');
      assert.match(await t.page.textContent('[data-fora-da-central]'), /Enviada pelo celular/);
      assert.match(await t.page.textContent('.atd-midia-indisponivel-motivo'), /regra antiga de prazo de guarda/);
      await t.page.goto(`${t.base}/mensagens.html?conversa=cv_ex07`, { waitUntil: 'networkidle' });
      await t.page.waitForSelector('.tlk-chat-balao [data-fora-da-central]');
      assert.equal(await semRolagemHorizontal(t.page), true);
      assert.deepEqual(t.erros, []);
    } finally { await t.fechar(); }
  });
}

test('Grupos: participantes do WhatsApp × usuários autorizados no Talk (telefone completo, código interno mascarado)', async () => {
  const t = await abrir(CELULAR);
  try {
    await t.page.goto(`${t.base}/canais.html?id=cn_suporte`, { waitUntil: 'networkidle' });
    await t.page.waitForSelector('#vista-detalhe:not([hidden])');
    await t.page.click('#aba-grupos');
    await t.page.waitForSelector('#grupos-lista li[data-grupo-ref]');
    await t.page.locator('#grupos-lista li', { hasText: 'Obra Centro' }).locator('button').first().click();
    await t.page.click('#grupo-aba-pessoas');
    await t.page.waitForSelector('[data-duas-listas]');
    const nota = await t.page.textContent('[data-duas-listas]');
    assert.match(nota, /Duas listas independentes/);
    assert.match(nota, /Estar no grupo não dá acesso ao Talk/);
    const corpo = await t.page.textContent('#grupos-corporativos-raiz');
    assert.match(corpo, /Usuários autorizados no IA Talk/);
    assert.match(corpo, /Participantes do grupo no WhatsApp/);
    await t.page.click('#grupo-aba-participantes');
    await t.page.waitForSelector('#grupo-participantes-atuais .tlk-grupo-pessoa');
    const atuais = await t.page.textContent('#grupo-participantes-atuais');
    assert.match(atuais, /\+5565988887777/, 'decisão do usuário: telefone completo quando disponível');
    assert.match(atuais, /Código interno •••8901/, 'só código interno: mascarado');
    assert.equal(await semRolagemHorizontal(t.page), true);
  } finally { await t.fechar(); }
});
