'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

test('cadastro de listas seleciona usuários e permite ampliar a grade', async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage({viewport:{width:390,height:844}});
    const frontend=path.join(__dirname,'../../frontend');
    let salvo;
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url()), pathname=url.pathname;
      if(pathname.endsWith('/listas-destinatarios.html')) return route.fulfill({contentType:'text/html',body:fs.readFileSync(path.join(frontend,'listas-destinatarios.html'))});
      if(pathname.endsWith('/js/listas-destinatarios.js')) return route.fulfill({contentType:'text/javascript',body:fs.readFileSync(path.join(frontend,'js/listas-destinatarios.js'))});
      if(pathname.endsWith('/js/talk-api.js')) return route.fulfill({contentType:'text/javascript',body:fs.readFileSync(path.join(frontend,'js/talk-api.js'))});
      if(pathname.endsWith('/api/admin/listas-destinatarios/opcoes')) return route.fulfill({json:{usuarios:[{id:'usr_1',nome:'Ana',telefone_mascarado:'***1234'}]}});
      if(pathname.endsWith('/api/admin/listas-destinatarios')) {
        if(route.request().method()==='POST') { salvo=route.request().postDataJSON(); return route.fulfill({status:201,json:{id:'lst_1'}}); }
        return route.fulfill({json:{itens:salvo?[{...salvo,id:'lst_1',membros_count:salvo.membros.length}]:[]}});
      }
      return route.fulfill({status:404,body:''});
    });
    await page.goto('https://test.invalid/app/ia-talk/listas-destinatarios.html');
    await page.getByText('Nenhuma lista cadastrada.',{exact:false}).waitFor();
    await page.locator('#tela-cheia').click();
    assert.equal(await page.locator('#painel-grade').evaluate(e=>e.classList.contains('listas-cheia')),true);
    await page.keyboard.press('Escape');
    await page.locator('#nova').click();
    await page.locator('[name=nome]').fill('Equipe de suporte');
    await page.getByText('Ana',{exact:true}).click();
    await page.locator('#formulario button[type=submit]').click();
    await page.getByText('Lista salva.').waitFor();
    assert.deepEqual(salvo.membros,['usr_1']);
    assert.equal(await page.getByText('Equipe de suporte',{exact:true}).count(),1);
  } finally { await browser.close(); }
});
