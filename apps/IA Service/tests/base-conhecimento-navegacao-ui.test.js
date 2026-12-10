'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '../frontend/j2a');

test('consulta a base sob demanda, recupera uma falha local e navega entre chamados', async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const atual = { id: 'c1', numero: '037000', titulo: 'Chamado atual', descricao: 'Falha técnica' };
  const anterior = { id: 'c2', numero: '036000', titulo: 'Histórico anterior', descricao: 'Falha semelhante', statusEncerramento: 'Encerrado' };
  const outro = { id: 'c3', numero: '037001', titulo: 'Outro chamado da fila', descricao: 'Outro relato' };
  const porId = { c1: atual, c2: anterior, c3: outro };
  const errors = [];
  let pesquisas = 0;
  let liberarResposta;
  const respostaPendente = new Promise(resolve => { liberarResposta = resolve; });
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/api/')) {
      let data = {};
      if (url.pathname.endsWith('/whoami')) data = { empresaNome: 'Teste', consultorNome: 'Consultor' };
      if (url.pathname.endsWith('/fila')) data = { chamados: [atual, outro] };
      if (url.pathname.endsWith('/risco-sla')) data = { consultores: [], chamados: [atual] };
      if (url.pathname.endsWith('/abrir-atendimento')) { const c = porId[url.pathname.split('/').at(-2)]; data = { atendimentoId: `at-${c.id}`, chamado: c, somenteLeitura: c.id === 'c2' }; }
      if (url.pathname.endsWith('/mensagens')) data = url.pathname.includes('/at-c2/')
        ? [{ id: 'p1', papel: 'user', conteudo: 'Posicionamento: solução aplicada; resultado registrado para conferência.', criadoEm: '2026-01-01' }]
        : [{ id: 'm1', papel: 'assistant', conteudo: 'Análise registrada', criadoEm: '2026-01-01', diagnostico: { baseConhecimento: { incluidosNoContexto: [{ numero: '036000' }], omitidosNoContexto: [] } } }];
      if (url.pathname.endsWith('/anexos')) data = [];
      if (url.pathname.endsWith('/anexos-softexpert')) data = { anexos: [] };
      if (url.pathname.endsWith('/pesquisa-tecnica')) {
        if (++pesquisas === 1) return route.fulfill({ status: 502, json: { error: 'Falha simulada na pesquisa técnica' } });
        if (pesquisas === 2) await respostaPendente;
        data = { pesquisa: { resultados: [] }, relacionados: [{ chamado: url.pathname.includes('/c3/') ? atual : anterior, motivos: ['Termo em comum'], registrosResultado: [] }] };
      }
      if (url.pathname.endsWith('/trilha')) data = { trilha: [] };
      return route.fulfill({ json: data });
    }
    if (url.pathname.includes('/socket.io/')) return route.fulfill({ contentType: 'text/javascript', body: 'window.io=()=>({connected:true,on(){},emit(){},disconnect(){}});' });
    const rel = url.pathname.replace(/^\/iaservice\/(?:j2a\/)?assets\//, 'assets/');
    const file = path.resolve(root, rel === '/iaservice/j2a/' ? 'index.html' : rel);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html', body: fs.readFileSync(file) });
  });
  try {
    await page.clock.install();
    await page.addInitScript(() => localStorage.setItem('svc_token_externo', 'teste'));
    await page.goto('http://teste.local/iaservice/j2a/');
    await page.locator('[data-ticket-id="c1"]').first().click();
    await page.waitForFunction(() => document.querySelector('#messages').textContent.includes('Análise registrada'));
    assert.equal(pesquisas, 0);
    await page.getByRole('button', { name: 'Ver candidatos da busca atual' }).click();
    const repetirPesquisa = page.locator('#knowledge-content').getByRole('button', { name: 'Tentar novamente' });
    await repetirPesquisa.waitFor();
    assert.equal(pesquisas, 1);
    assert.equal(await page.locator('.svc-conn.mostrar').count(), 0);
    await Promise.all([
      page.waitForRequest(req => req.url().endsWith('/pesquisa-tecnica')),
      repetirPesquisa.press('Enter'),
    ]);
    await page.clock.fastForward(16000);
    assert.equal(await page.getByText('Consultando a Base de Conhecimento...').isVisible(), true);
    assert.equal(await page.locator('.svc-conn.mostrar').count(), 0);
    liberarResposta();
    const card = page.locator('[data-related-id="c2"]');
    await card.click();
    assert.equal(pesquisas, 2);
    await page.waitForFunction(() => document.querySelector('#case-number').textContent.includes('036000'));
    await page.getByText('Posicionamento: solução aplicada; resultado registrado para conferência.').waitFor();
    await page.locator('#voltar-chamado-base').click();
    await page.waitForFunction(() => document.querySelector('#case-number').textContent.includes('037000'));
    await page.getByRole('button', { name: 'Ver candidatos da busca atual' }).click();
    await card.focus(); await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#case-number').textContent.includes('036000'));
    await page.locator('#voltar-chamado-base').click();
    await page.waitForFunction(() => document.querySelector('#case-number').textContent.includes('037000'));
    await page.getByRole('button', { name: 'Ver candidatos da busca atual' }).click();
    await card.waitFor();
    const pesquisasAntesDaTroca = pesquisas;
    await page.locator('#queue-list [data-ticket-id="c3"]').click();
    await page.locator('#knowledge-content [data-related-id="c1"]').waitFor();
    assert.match(await page.locator('#case-number').textContent(), /037001/);
    assert.equal(pesquisas, pesquisasAntesDaTroca + 1);
    assert.deepEqual(errors, []);
  } finally { liberarResposta(); await context.close(); await browser.close(); }
});
