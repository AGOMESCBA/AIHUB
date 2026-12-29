'use strict';
// Chave "Consulta de chamados pelo WhatsApp" em Jaade > Configurações. Página real; API simulada.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');

const front = path.resolve(__dirname, '../frontend');
const ui = path.resolve(__dirname, '../../../packages/ui/frontend');
const base = '/app/ia-service/';
const CHAVE = 'iatalk.jaade.consulta';

test('a chave aparece ligada por padrão, é salva e volta como ficou', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const p = await browser.newPage({ viewport: { width: 1500, height: 900 } });
  p.setDefaultTimeout(5000);
  const valores = {}; // vazio: a API devolve a chave sem valor gravado
  const gravados = [];
  await p.addInitScript(() => { window._iahubEmpresa = { id: 1, nome: 'Teste' }; window._iahubUser = { role: 'admin' }; });
  await p.route('**/*', async (route) => {
    const s = new URL(route.request().url()).pathname;
    if (s === '/api/iahub/parametros') {
      if (route.request().method() === 'PUT') { const c = route.request().postDataJSON(); gravados.push(c); Object.assign(valores, c.alteracoes); return route.fulfill({ json: { ok: true } }); }
      return route.fulfill({ json: { parametros: Object.entries(valores).map(([chave, valor]) => ({ chave, valor })) } });
    }
    if (s.startsWith('/api/')) return route.fulfill({ json: [] });
    const arquivo = s === base + 'jaade-primeiro-atendimento.html' ? path.join(front, 'base-historica.html')
      : s === '/css/iahub.css' ? path.join(ui, 'css/iahub.css')
        : s.startsWith(base + 'css/') ? path.join(front, s.slice(base.length)) : '';
    if (arquivo && fs.existsSync(arquivo)) return route.fulfill({ path: arquivo });
    return route.fulfill({ body: '', contentType: 'application/javascript' });
  });
  await p.goto('http://jaade.test' + base + 'jaade-primeiro-atendimento.html');
  await p.waitForTimeout(300);
  // Fonte escolhida: a tela só preenche os parâmetros com o formulário da empresa aberto.
  await p.evaluate(() => { formularioJade = { empresa: empresaIdAtual(), fonte: document.getElementById('jade-fonte').value, pronto: true, iniciado: true }; });
  const ler = async () => { await p.evaluate(() => carregarParametrosWhatsappJaade()); return p.inputValue('#jade-wa-consulta'); };
  assert.equal(await p.locator('section[data-grupo="whatsapp"] #jade-wa-consulta').count(), 1, 'fica em Atendimento pelo WhatsApp');
  assert.equal(await ler(), '1', 'sem valor gravado, ligada');

  await p.evaluate(() => { document.getElementById('jade-wa-consulta').value = '0'; return salvarParametrosWhatsappJaade({ lancarErro: true }); });
  assert.equal(gravados.at(-1).empresaId, 1);
  assert.equal(gravados.at(-1).alteracoes[CHAVE], false);
  assert.equal(await ler(), '0', 'desligada continua desligada');

  await p.evaluate(() => { document.getElementById('jade-wa-consulta').value = '1'; return salvarParametrosWhatsappJaade({ lancarErro: true }); });
  assert.equal(valores[CHAVE], true);
  assert.equal(await ler(), '1');

  if (process.env.JAADE_PREVIAS) {
    await p.evaluate(() => { for (let e = document.getElementById('jade-wa-consulta'); e; e = e.parentElement) { e.hidden = false; e.classList?.remove('recolhido'); if (getComputedStyle(e).display === 'none') e.style.display = 'block'; } });
    await p.locator('section[data-grupo="whatsapp"]').screenshot({ path: path.join(process.env.JAADE_PREVIAS, 'jaade-chave-consulta.png') });
  }
});
