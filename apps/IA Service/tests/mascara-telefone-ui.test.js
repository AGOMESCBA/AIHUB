'use strict';
// Máscara de telefone compartilhada (packages/ui/frontend/js/mascara-telefone.js, 2026-12-09).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const SCRIPT = fs.readFileSync(path.join(__dirname, '../../../packages/ui/frontend/js/mascara-telefone.js'), 'utf8');

test('máscara formata enquanto digita, aceita colar e devolve só dígitos', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<input id="t" data-mascara="telefone" value="65999990000"><input id="v" data-mascara="telefone"><script>${SCRIPT}</script>`);

    // Valor salvo sem DDI (10/11 dígitos) ganha o 55 ao exibir.
    assert.equal(await page.inputValue('#t'), '+55 (65) 99999-0000');
    assert.equal(await page.getAttribute('#v', 'inputmode'), 'tel');

    const passos = [];
    for (const c of '5565999875116') { await page.type('#v', c); passos.push(await page.inputValue('#v')); }
    assert.deepEqual(passos, ['+5', '+55', '+55 (6', '+55 (65', '+55 (65) 9', '+55 (65) 99', '+55 (65) 999', '+55 (65) 9998',
      '+55 (65) 9998-7', '+55 (65) 9998-75', '+55 (65) 9998-751', '+55 (65) 9998-7511', '+55 (65) 99987-5116']);

    // Apagar um dígito no meio mantém o cursor no lugar.
    await page.focus('#v');
    await page.evaluate(() => { const i = document.getElementById('v'); i.setSelectionRange(10, 10); });
    await page.keyboard.press('Backspace');
    assert.equal(await page.inputValue('#v'), '+55 (65) 9987-5116');
    assert.equal(await page.evaluate(() => document.getElementById('v').selectionStart), 9);

    // Fixo (8 dígitos) e outro país.
    assert.equal(await page.evaluate(() => IAHubTelefone.formatar('556533221100')), '+55 (65) 3322-1100');
    assert.equal(await page.evaluate(() => IAHubTelefone.formatar('351912345678')), '+351912345678');
    assert.equal(await page.evaluate(() => IAHubTelefone.exibir('+55 (65) 99999-0000')), '+55 (65) 99999-0000');
    assert.equal(await page.evaluate(() => IAHubTelefone.digitos('+55 (65) 99999-0000')), '5565999990000');
    assert.equal(await page.evaluate(() => IAHubTelefone.digitos('1'.repeat(20)).length), 15);

    // Colar em formato local no campo vazio.
    await page.fill('#v', '');
    await page.focus('#v');
    await page.evaluate(() => {
      const dt = new DataTransfer(); dt.setData('text', '(65) 98111-2082');
      document.getElementById('v').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    assert.equal(await page.inputValue('#v'), '+55 (65) 98111-2082');
  } finally { await browser.close(); }
});

test('Números Autorizados: campo com máscara envia só os dígitos', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const front = (p) => fs.readFileSync(path.join(__dirname, '../frontend', p));
    let corpo;
    await page.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === '/numeros-autorizados.html') return route.fulfill({ contentType: 'text/html', body: front('numeros-autorizados.html') });
      if (u.pathname === '/js/mascara-telefone.js') return route.fulfill({ contentType: 'text/javascript', body: SCRIPT });
      if (u.pathname === '/iaservice/assets/grade-agrupamento.js') return route.fulfill({ contentType: 'text/javascript', body: front('j2a/assets/grade-agrupamento.js') });
      if (u.pathname === '/vendor/tabulator/tabulator.min.js') return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(__dirname, '../../IA Talk/frontend/vendor/tabulator/tabulator.min.js')) });
      if (u.pathname === '/api/ia-service/numeros-autorizados/opcoes') return route.fulfill({ json: { empresa: { id: 1 }, linkAcesso: '/j', tecnicos: [], usuarios: [], grupos: [] } });
      if (u.pathname === '/api/ia-service/numeros-autorizados') {
        if (route.request().method() === 'POST') { corpo = route.request().postDataJSON(); return route.fulfill({ json: { id: 'n', criado: true } }); }
        return route.fulfill({ json: [] });
      }
      return route.fulfill({ status: 200, body: '' });
    });
    await page.goto('https://test.invalid/numeros-autorizados.html');
    await page.locator('#btn-novo').click();
    await page.locator('#f-nome').fill('Ana');
    await page.locator('#f-numero').pressSequentially('5565999990000');
    assert.equal(await page.inputValue('#f-numero'), '+55 (65) 99999-0000');
    await page.getByRole('tab', { name: 'Acesso ao chat' }).click();
    await page.locator('#f-idse').fill('10');
    await page.locator('#f-salvar').click();
    await page.getByText('Número salvo.').waitFor();
    assert.equal(corpo.numero, '5565999990000');
  } finally { await browser.close(); }
});
