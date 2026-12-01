'use strict';

// Exercita a interface local de transferência com respostas fictícias e rede bloqueada.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

test('interface confere e transfere lote sem chamadas externas', async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.route('**/*', route => route.abort());
    await page.setContent('<main id="tela"></main>');
    await page.evaluate(() => {
      window.chamadas = [];
      window.TalkApi = {
        get: async () => ({ itens: [{ id: 'cv_1', protocolo: 'P001', contato: { nome: 'Cliente', telefone_mascarado: '••••0000' },
          setor: { nome: 'Suporte' }, canal: { nome: 'Central' }, numero: { tipo: 'institucional' }, aviso: null }],
        destinatarios: [{ id: 'usr_2', nome: 'Bruno', setores: [{ nome: 'Suporte' }] }] }),
        post: async (_url, corpo) => { window.chamadas.push(corpo); return { transferidos: [{ protocolo: 'P001' }], destino: { nome: 'Bruno' } }; },
      };
    });
    await page.addScriptTag({ path: path.resolve(__dirname, '../../frontend/js/talk-transferencia-lote.js') });
    await page.evaluate(() => window.TalkTransferenciaLote.abrir(document.getElementById('tela'), { id: 'usr_1', nome: 'Ana' }));
    await page.locator('input[data-id="cv_1"]').check();
    await page.selectOption('#tl-destino', 'usr_2');
    await page.getByRole('button', { name: 'Conferir' }).click();
    assert.match(await page.locator('[role="status"]').innerText(), /Nada foi gravado/);
    await page.getByRole('button', { name: 'Transferir selecionados' }).click();
    await page.waitForFunction(() => window.chamadas.length === 2);
    assert.deepEqual(await page.evaluate(() => window.chamadas.map(c => c.conferir)), [true, false]);
    assert.match(await page.locator('[role="status"]').innerText(), /transferido/);
  } finally {
    await browser.close();
  }
});

test('pendência é exibida sem indicar transferência e dados da API não viram HTML', async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.route('**/*', route => route.abort());
    await page.setContent('<main id="tela"></main>');
    await page.evaluate(() => {
      window.TalkApi = {
        get: async () => ({ itens: [{ id: 'cv_1', protocolo: 'P001', contato: { nome: '<img src=x onerror=alert(1)>', telefone_mascarado: '••••0000' },
          setor: { nome: 'Suporte' }, canal: { nome: 'Central' }, numero: { tipo: 'institucional' }, aviso: null }],
        destinatarios: [{ id: 'usr_2', nome: 'Bruno', setores: [{ nome: 'Suporte' }] }] }),
        post: async () => { const e = new Error('Nenhum atendimento foi transferido.');
          e.detalhe = { pendencias: [{ protocolo: 'P001', mensagens: ['Sem meio autorizado.'] }] }; throw e; },
      };
    });
    await page.addScriptTag({ path: path.resolve(__dirname, '../../frontend/js/talk-transferencia-lote.js') });
    await page.evaluate(() => window.TalkTransferenciaLote.abrir(document.getElementById('tela'), { id: 'usr_1', nome: 'Ana' }));
    await page.locator('input[data-id="cv_1"]').check();
    await page.selectOption('#tl-destino', 'usr_2');
    await page.getByRole('button', { name: 'Transferir selecionados' }).click();
    const alerta = page.locator('[role="status"]');
    await alerta.waitFor({ state: 'visible' });
    assert.match(await alerta.innerText(), /Nenhum atendimento foi transferido/);
    assert.match(await alerta.innerText(), /Sem meio autorizado/);
    assert.equal(await page.locator('#tela img').count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Transferir selecionados' }).isEnabled(), true);
  } finally {
    await browser.close();
  }
});

test('sem atendimentos não oferece transferência', async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.route('**/*', route => route.abort());
    await page.setContent('<main id="tela"></main>');
    await page.evaluate(() => { window.TalkApi = { get: async () => ({ itens: [], destinatarios: [] }) }; });
    await page.addScriptTag({ path: path.resolve(__dirname, '../../frontend/js/talk-transferencia-lote.js') });
    await page.evaluate(() => window.TalkTransferenciaLote.abrir(document.getElementById('tela'), { id: 'usr_1', nome: 'Ana' }));
    await page.getByText('Ana não tem atendimentos em andamento. Já pode inativar.').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Transferir selecionados' }).isDisabled(), true);
  } finally {
    await browser.close();
  }
});
