'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');

test('grupos de usuários abre grade, cadastra grupo com membros e permite tela cheia',async()=>{
  const browser=await chromium.launch({headless:true});
  try {
    const page=await browser.newPage(), html=fs.readFileSync(path.join(__dirname,'../frontend/grupos-usuarios.html'));let corpoSalvo;
    const pessoa={id:'ana',nome:'Ana',numero:'5565999999999',situacao:'ativo',liberado:true,grupos:[{nome:'Suporte',ativa:true}]};
    await page.route('**/*',async route=>{const u=new URL(route.request().url());
      if(u.pathname==='/grupos-usuarios.html')return route.fulfill({contentType:'text/html',body:html});
      if(u.pathname==='/app/ia-service/js/grupos-usuarios.js')return route.fulfill({contentType:'text/javascript',body:fs.readFileSync(path.join(__dirname,'../frontend/js/grupos-usuarios.js'))});
      if(u.pathname==='/api/ia-service/numeros-autorizados')return route.fulfill({json:[pessoa]});
      if(u.pathname==='/api/ia-service/listas-destinatarios') {if(route.request().method()==='POST')corpoSalvo=route.request().postDataJSON();return route.fulfill({json:route.request().method()==='POST'?{id:1} : []});}
      return route.fulfill({status:200,body:''});
    });
    await page.goto('https://test.invalid/grupos-usuarios.html');await page.getByRole('heading',{name:'Grupos de Usuários'}).waitFor();
    assert.equal(await page.locator('#visao-lista').isVisible(),true);await page.locator('#novo').click();
    await page.locator('#form [name=nome]').fill('Operações');await page.locator('#membros input').check();
    await page.locator('#form button[type=submit]').click();await page.getByText('Grupo salvo.').waitFor();
    assert.deepEqual(corpoSalvo,{nome:'Operações',descricao:'',ativa:true,membros:['ana']});
    await page.locator('#tela-cheia').click();assert.equal(await page.locator('#tela-cheia').getAttribute('aria-pressed'),'true');
  } finally {await browser.close();}
});
