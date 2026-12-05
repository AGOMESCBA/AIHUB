'use strict';
// Valida navegação e exemplos JSON da referência de integração.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

test('guia de API é legível em celular e contém exemplos JSON válidos', async () => {
  const browser=await chromium.launch({headless:true});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844}});
    await page.goto('file:///'+path.resolve(__dirname,'../../frontend/guia-api.html').replace(/\\/g,'/'));
    assert.equal(await page.title(),'Guia de API · IA Talk');
    for(const id of ['inicio','mensagens','lotes','listas','canais','conversas','erros']) assert.equal(await page.locator(`#${id}`).count(),1);
    const exemplos=await page.locator('pre').allTextContents();
    for(const exemplo of exemplos.filter(x=>x.trim().startsWith('{'))) assert.doesNotThrow(()=>JSON.parse(exemplo));
    assert.ok(exemplos.length>=10);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  } finally { await browser.close(); }
});
