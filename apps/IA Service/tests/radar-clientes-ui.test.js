'use strict';
// Radar de Erros › Clientes e remetentes (23/12/2026): marcação e script reais da tela, API simulada.
// - "Vincular cliente" de e-mail de provedor compartilhado não preenche a busca com o domínio;
// - card do solicitante mostra Telefone (sem "Retorno WhatsApp");
// - select próprio dos destinatários não muda o solicitante; avisos abaixo da seção;
// - lista um embaixo do outro: "Nome - Telefone - E-mail".
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const html = fs.readFileSync(path.join(__dirname, '../frontend/base-historica.html'), 'utf8');
const ini = html.indexOf('<section id="rc-lista"');
const fim = html.indexOf('</form>', ini) + '</form>'.length;
const formulario = html.slice(ini, fim);
const script = fs.readFileSync(path.join(__dirname, '../frontend/js/radar-clientes.js'), 'utf8');

const PESSOAS = [
  { cduser: '160', iduser: '00160', solicitante: 'Renner Viana', email: 'renner@aprosoja.com.br', cddepartment: '47', documento: '07265758000109', cliente: 'APROSOJA', telefone: '65999875116' },
  { cduser: '161', iduser: '00161', solicitante: 'Maria Silva', email: 'maria@aprosoja.com.br', cddepartment: '47', documento: '07265758000109', cliente: 'APROSOJA', telefone: '(65) 99911-2233' },
  { cduser: '162', iduser: '00162', solicitante: 'Sem Fone', email: 'semfone@aprosoja.com.br', cddepartment: '47', documento: '07265758000109', cliente: 'APROSOJA', telefone: '' },
];

async function abrir(page, origem) {
  await page.setContent(`<!DOCTYPE html><html><body><div id="avisos"></div>${formulario}</body></html>`);
  await page.addScriptTag({ content: 'window.IaServiceGrade={};window.__chamadas=[];' + script });
  await page.evaluate(({ pessoas, origem }) => {
    const ctl = window.criarClientesRadar({
      api: async (url, metodo, corpo) => { window.__chamadas.push({ url, metodo, corpo }); return url === '/solicitantes' ? pessoas : {}; },
      executar: async fn => { try { await fn(); } catch (e) { document.getElementById('avisos').textContent = e.message; } },
      mostrar: id => { document.getElementById(id).hidden = false; },
      aviso: t => { document.getElementById('avisos').textContent = t; },
      alterado: () => {}, retornar: () => {},
    });
    window.__ctl = ctl;
    ctl.abrir('SE ITSM', origem);
  }, { pessoas: PESSOAS, origem });
}

test('Clientes e remetentes: provedor compartilhado, Telefone no card, select próprio, avisos e lista Nome - Telefone - E-mail', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const erros = [];
    page.on('pageerror', e => erros.push(e.message));

    // 1) e-mail de provedor compartilhado: a busca fica vazia
    await abrir(page, { id: 1, remetente: 'fulano@gmail.com', ambientes: 'PROD' });
    assert.equal(await page.inputValue('#rc-termo'), '');
    // 2) domínio corporativo: a busca recebe o domínio
    await abrir(page, { id: 2, remetente: 'erp@aprosoja.com.br', ambientes: 'PROD' });
    assert.equal(await page.inputValue('#rc-termo'), '@aprosoja.com.br');

    await page.click('#rc-buscar');
    await page.waitForFunction(() => document.querySelectorAll('#rc-pessoa option').length === 4);
    await page.selectOption('#rc-pessoa', '0');
    const card = await page.textContent('#rc-dados');
    assert.match(card, /Telefone\s*65999875116/);
    assert.doesNotMatch(card, /Retorno WhatsApp/);

    // 3) select próprio alimentado pela mesma busca; adicionar não muda o solicitante
    assert.equal(await page.locator('#rc-whats-pessoa option').count(), 4);
    await page.click('#rc-add-whats');
    assert.equal(await page.isVisible('#rc-whats-aviso'), true, 'aviso abaixo da seção');
    assert.match(await page.textContent('#rc-whats-aviso'), /escolha a pessoa/i);
    await page.selectOption('#rc-whats-pessoa', '2');
    await page.click('#rc-add-whats');
    assert.match(await page.textContent('#rc-whats-aviso'), /Sem Fone não tem telefone válido/);
    await page.selectOption('#rc-whats-pessoa', '1');
    await page.click('#rc-add-whats');
    await page.selectOption('#rc-whats-pessoa', '0');
    await page.click('#rc-add-whats');
    assert.equal(await page.inputValue('#rc-pessoa'), '0', 'solicitante do chamado não mudou');
    const linhas = await page.locator('#rc-whats-lista > div > span').allTextContents();
    assert.deepEqual(linhas, ['Maria Silva - 65999112233 - maria@aprosoja.com.br', 'Renner Viana - 65999875116 - renner@aprosoja.com.br']);
    await page.selectOption('#rc-whats-pessoa', '1');
    await page.click('#rc-add-whats');
    assert.match(await page.textContent('#rc-whats-aviso'), /já está na lista/);

    // 4) remover e salvar: o e-mail vai junto
    await page.locator('#rc-whats-lista button').first().click();
    assert.deepEqual(await page.locator('#rc-whats-lista > div > span').allTextContents(), ['Renner Viana - 65999875116 - renner@aprosoja.com.br']);
    await page.fill('#rc-remetente', 'erp@aprosoja.com.br');
    page.on('dialog', d => d.accept());
    await page.evaluate(() => document.getElementById('rc-form').requestSubmit());
    await page.waitForFunction(() => window.__chamadas.some(c => c.url === '/clientes'));
    const salvo = await page.evaluate(() => window.__chamadas.find(c => c.url === '/clientes').corpo);
    assert.deepEqual(salvo.destinatariosWhatsapp, [{ nome: 'Renner Viana', telefone: '65999875116', cduser: '160', email: 'renner@aprosoja.com.br' }]);
    assert.equal(salvo.cduser, '160');
    assert.deepEqual(erros, []);
  } finally {
    await browser.close();
  }
});
