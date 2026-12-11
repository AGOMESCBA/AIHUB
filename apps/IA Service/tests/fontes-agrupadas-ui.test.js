'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');

test('fontes são agrupadas por sistema e mantêm o estado ao atualizar',async()=>{
  const browser=await chromium.launch({headless:true});
  try {
    const page=await browser.newPage(),frontend=path.join(__dirname,'../frontend');
    const fontes=[
      {id:1,sistema:'SoftExpert Suite',nome:'SoftExpert — Instagram',url:'https://example.com/a',ativa:true,
        observacao:'Feed RSS do Instagram da SoftExpert filtrado por IA para publicações técnicas.',opcoes:[
          {nome:'SoftExpert — Instagram — Técnico'},{nome:'SoftExpert — Instagram — Marketing'}
        ]},
      {id:2,sistema:'SoftExpert Suite',nome:'Boletins',url:'https://example.com/b',ativa:true},
      {id:3,sistema:'TOTVS Protheus',nome:'Protheus',url:'https://example.com/c',ativa:false}
    ];
    await page.route('**/*',async route=>{const u=new URL(route.request().url());
      if(u.pathname==='/noticias.html')return route.fulfill({contentType:'text/html',body:fs.readFileSync(path.join(frontend,'noticias.html'))});
      if(u.pathname.endsWith('/js/noticias.js'))return route.fulfill({contentType:'text/javascript',body:fs.readFileSync(path.join(frontend,'js/noticias.js'))});
      if(u.pathname==='/api/ia-service/noticias/fontes')return route.fulfill({json:fontes});
      if(['/api/ia-service/noticias/registros','/api/ia-service/noticias/coletas'].includes(u.pathname))return route.fulfill({json:[]});
      return route.fulfill({status:200,body:''});
    });
    await page.goto('https://test.invalid/noticias.html');await page.getByRole('tab',{name:/Fontes/}).click();
    await page.waitForFunction(()=>document.querySelectorAll('#fontes .grupo-fontes').length===2);
    const grupos=page.locator('#fontes .grupo-fontes');assert.match(await grupos.nth(0).locator('summary').textContent(),/SoftExpert Suite · 2 fonte/);assert.match(await grupos.nth(1).locator('summary').textContent(),/TOTVS Protheus · 1 fonte/);
    // Grupos iniciam recolhidos (51ab1404); o clique abre só o grupo escolhido.
    assert.equal(await page.locator('#fontes .grupo-fontes[open]').count(),0);
    await grupos.nth(0).locator('summary').click();assert.equal(await grupos.nth(0).evaluate(e=>e.open),true);
    const rede = grupos.nth(0).locator('.cartao-fonte').filter({ hasText: 'Opções no agendamento' });
    assert.deepEqual(await rede.locator('li').allTextContents(), ['SoftExpert — Instagram — Técnico','SoftExpert — Instagram — Marketing']);
    assert.equal(await rede.getByText('filtrado por IA', {exact:false}).count(),0);
    await page.locator('#alternar-grupos-fontes').click();assert.equal(await page.locator('#fontes .grupo-fontes[open]').count(),2);
    await page.locator('#alternar-grupos-fontes').click();assert.equal(await page.locator('#fontes .grupo-fontes[open]').count(),0);
    await page.getByRole('tab',{name:/Notícias/}).click();await page.getByText('Filtros de notícias',{exact:true}).click();await page.locator('#filtro-sistema').selectOption('SoftExpert Suite');await page.getByRole('tab',{name:/Fontes/}).click();
    assert.equal(await page.locator('#fontes .grupo-fontes').count(),1);assert.equal(await page.locator('#fontes .grupo-fontes').evaluate(e=>e.open),false);
    await page.locator('#alternar-grupos-fontes').click();assert.equal(await page.locator('#fontes .grupo-fontes[open]').count(),1);
  } finally {await browser.close();}
});
