'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');

test('números autorizados permite cadastrar lista e mostra seus grupos',async()=>{
  const browser=await chromium.launch({headless:true});
  try {
    const page=await browser.newPage(), html=fs.readFileSync(path.join(__dirname,'../frontend/numeros-autorizados.html'));let corpoSalvo;
    const pessoa={id:'ana',nome:'Ana',numero:'5565999999999',situacao:'ativo',liberado:true,grupos:[{nome:'Suporte',ativa:true}]};
    await page.route('**/*',async route=>{const u=new URL(route.request().url());
      if(u.pathname==='/numeros.html')return route.fulfill({contentType:'text/html',body:html});
      if(u.pathname==='/api/ia-service/numeros-autorizados')return route.fulfill({json:[pessoa]});
      if(u.pathname==='/api/ia-service/listas-destinatarios') {if(route.request().method()==='POST')corpoSalvo=route.request().postDataJSON();return route.fulfill({json:route.request().method()==='POST'?{id:1} : []});}
      return route.fulfill({status:200,body:''});
    });
    await page.goto('https://test.invalid/numeros.html');await page.getByText('Suporte',{exact:true}).waitFor();
    await page.locator('#btn-listas').click();await page.locator('#listas-nova').click();
    await page.locator('#listas-form [name=nome]').fill('Operações');await page.locator('#listas-pessoas input').check();
    await page.locator('#listas-form button[type=submit]').click();await page.getByText('Lista salva.').waitFor();
    assert.deepEqual(corpoSalvo,{nome:'Operações',descricao:'',ativa:true,membros:['ana']});
    await page.locator('#listas-tela-cheia').click();assert.equal(await page.locator('#listas-tela-cheia').getAttribute('aria-pressed'),'true');
  } finally {await browser.close();}
});
