'use strict';

// J2A Consultoria · 20/12/2026
// Testes de navegador real (Playwright + Express) para o módulo compartilhado seletor-sistemas.js
// e sua integração com packages/auth/frontend/js/auth.js.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');

test('seletor de sistemas: lista, ordem, escape HTML, troca de sistema (fecha anterior), erro 403, teclado e modo monitor', async (t) => {
  const app = express();
  app.use(express.json());
  app.use(express.static(path.join(__dirname, '../../../packages/ui/frontend')));
  app.use(express.static(path.join(__dirname, '../../../packages/auth/frontend')));

  let empresaAtual = { empresa_id: 1, empresa_nome: 'J2A Consultoria' };
  let responderErro403 = false;
  let sistemasPorEmpresa = {
    1: [
      { code: 'ia-command', name: 'IA Command', sort_order: 2, url: '/app/ia-command/shell.html' },
      { code: 'ia-service', name: 'IA Service', sort_order: 3, url: '/app/ia-service/shell.html' },
      { code: 'ia-admin', name: '<b>IA Gestão</b>', sort_order: 5, url: '/administracao.html' },
    ],
    2: [
      { code: 'ia-service', name: 'IA Service', sort_order: 3, url: '/app/ia-service/shell.html' },
      { code: 'ia-admin', name: 'IA Gestão', sort_order: 1, url: '/administracao.html' },
    ],
  };
  let semSessao = false;
  const selecoes = [];

  app.get('/api/me', (_req, res) => {
    if (semSessao) return res.status(401).json({ error: 'Não autenticado' });
    res.json({ user_id: 1, user: 'teste', nome: 'Teste', email: 'teste@example.org', role: 'admin' });
  });
  app.get('/api/minhas-rotinas', (_req, res) => res.json({ rotinas: ['*'] }));
  app.get('/api/session/empresa', (_req, res) => res.json(semSessao ? {} : empresaAtual));
  app.get('/api/empresas/minhas', (_req, res) => res.json(semSessao ? [] : [
    { id: 1, nome: 'J2A Consultoria' },
    { id: 2, nome: 'Empresa B' },
  ]));
  app.get('/api/sistemas/disponiveis', (_req, res) => {
    if (semSessao) return res.status(401).json({ error: 'Não autenticado' });
    res.json(sistemasPorEmpresa[empresaAtual.empresa_id] || []);
  });
  app.post('/api/sistemas/selecionar', (req, res) => {
    selecoes.push(req.body);
    if (responderErro403) return res.status(403).json({ error: 'Acesso negado.' });
    res.json({ redirectUrl: '/app/ia-command/shell.html' });
  });

  const pagina = (titulo) => `<!DOCTYPE html><html><head><link rel="stylesheet" href="/css/iahub.css"></head>
    <body><div class="topbar"><span class="topbar-title">${titulo}</span></div>
    <script src="/js/seletor-sistemas.js"></script><script src="/js/auth.js"></script></body></html>`;
  app.get('/app/ia-service/shell.html', (_req, res) => res.type('html').send(pagina('IA Service')));
  app.get('/app/ia-command/shell.html', (_req, res) => res.type('html').send(pagina('IA Command')));
  // Sistema com servidor próprio (IA Talk/IA Licita): só o módulo, sem auth.js do IAHub.
  app.get('/app/ia-talk/shell.html', (_req, res) => res.type('html').send(`<!DOCTYPE html><html><head><link rel="stylesheet" href="/css/iahub.css"></head>
    <body><div class="topbar"><span class="seletor-sistema-slot" id="btn-iahub"></span></div><script src="/js/seletor-sistemas.js"></script>
    <script>window.IAHSeletorSistemas.montarSeletorSistemas({ container: document.getElementById('btn-iahub'), semSessao: 'esconder' });</script></body></html>`));

  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const browser = await chromium.launch({ headless: true });
  t.after(async () => { await browser.close(); await new Promise((resolve) => server.close(resolve)); });

  const base = `http://127.0.0.1:${server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(() => { sessionStorage.setItem('iahub_browser_session_active', '1'); });

  // 1) Carrega IA Service: verifica botão, ordem, destaque e escape HTML
  await page.goto(`${base}/app/ia-service/shell.html`);
  await page.waitForSelector('.seletor-sistema-btn');
  assert.equal(await page.getAttribute('.seletor-sistema-btn', 'aria-expanded'), 'false');
  assert.match(await page.textContent('.seletor-sistema-btn'), /IA Service/);

  // 2) Teclado: ArrowDown abre, navega e Escape fecha devolvendo foco
  await page.focus('.seletor-sistema-btn');
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.getAttribute('.seletor-sistema-btn', 'aria-expanded'), 'true');
  const codigos = await page.$$eval('.seletor-sistema-painel button[data-system-code]', (els) => els.map((e) => e.dataset.systemCode));
  assert.deepEqual(codigos, ['ia-admin', 'ia-command']);
  assert.equal(await page.$('.seletor-sistema-painel button[data-system-code="ia-admin"] b'), null);
  assert.match(await page.textContent('.seletor-sistema-painel button[data-system-code="ia-admin"]'), /<b>IA Gestão<\/b>/);
  assert.match(await page.textContent('.seletor-sistema-painel .seletor-empresa-ativa'), /IA Service/);

  await page.keyboard.press('Escape');
  assert.equal(await page.getAttribute('.seletor-sistema-btn', 'aria-expanded'), 'false');

  // 3) Erro 403 mostra aviso e não navega
  responderErro403 = true;
  await page.click('.seletor-sistema-btn');
  await page.click('.seletor-sistema-painel button[data-system-code="ia-command"]');
  await page.waitForSelector('#_seletor-sistema-aviso:not([hidden])');
  assert.match(await page.textContent('#_seletor-sistema-aviso'), /Acesso negado\./);
  assert.ok(page.url().includes('/app/ia-service/shell.html'));

  // 4) Trocar empresa atualiza lista (sem reload via _iahubAtualizarEmpresaBadge)
  empresaAtual = { empresa_id: 2, empresa_nome: 'Empresa B' };
  await page.evaluate(() => window._iahubAtualizarEmpresaBadge({ id: 2, nome: 'Empresa B' }));
  await page.waitForFunction(() => !document.querySelector('.seletor-sistema-painel button[data-system-code="ia-command"]'));

  // 5) Clique válido fecha o sistema anterior e navega para o novo (IA Command)
  empresaAtual = { empresa_id: 1, empresa_nome: 'J2A Consultoria' };
  await page.evaluate(() => window._iahubAtualizarEmpresaBadge({ id: 1, nome: 'J2A Consultoria' }));
  await page.waitForFunction(() => !!document.querySelector('.seletor-sistema-painel button[data-system-code="ia-command"]'));
  responderErro403 = false;
  await page.click('.seletor-sistema-btn');
  await Promise.all([
    page.waitForURL('**/app/ia-command/shell.html'),
    // Ctrl+clique também troca na mesma janela (o sistema fica na sessão, compartilhada pelas abas).
    page.click('.seletor-sistema-painel button[data-system-code="ia-command"]', { modifiers: ['Control'] }),
  ]);
  assert.equal(page.context().pages().length, 1, 'não abre nova aba');
  assert.match(await page.textContent('.topbar-title'), /IA Command/);
  assert.deepEqual(selecoes[selecoes.length - 1], { system_code: 'ia-command', empresa_id: 1 });

  // 6) Modo monitor (?empresa=1): não mostra o seletor
  await page.goto(`${base}/app/ia-service/shell.html?empresa=1`);
  await page.waitForSelector('#_empresa-badge');
  assert.equal(await page.$('.seletor-sistema-btn'), null);

  // 7) Sem sessão do IAHub (login externo / portal / sem empresas): não mostra o seletor
  semSessao = true;
  await page.goto(`${base}/app/ia-service/shell.html?empresa=1`);
  await page.waitForTimeout(100);
  assert.equal(await page.$('.seletor-sistema-btn'), null);
  await page.goto(`${base}/app/ia-service/shell.html`);
  await page.waitForTimeout(300);
  assert.equal(await page.$('.seletor-sistema-btn'), null, 'sem sessão e sem modo monitor também não aparece');

  // 8) IA Talk/IA Licita: sem sessão do IAHub (atendente externo) não aparece nada, nem o botão IAHub.
  await page.goto(`${base}/app/ia-talk/shell.html`);
  await page.waitForTimeout(300);
  assert.equal(await page.$('.seletor-sistema-btn'), null);
  assert.equal(await page.$('#btn-iahub a'), null);
  // Com sessão do IAHub: seletor normal, trocando com a empresa da sessão do IAHub.
  semSessao = false;
  await page.goto(`${base}/app/ia-talk/shell.html`);
  await page.waitForSelector('.seletor-sistema-btn');
  await page.click('.seletor-sistema-btn');
  await Promise.all([
    page.waitForURL('**/app/ia-command/shell.html'),
    page.click('.seletor-sistema-painel button[data-system-code="ia-command"]'),
  ]);
  assert.deepEqual(selecoes[selecoes.length - 1], { system_code: 'ia-command', empresa_id: 1 });
});
