'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');

test('grupos de usuários abre grade, cadastra grupo com membros e permite tela cheia',async()=>{
  const browser=await chromium.launch({headless:true});
  try {
    const page=await browser.newPage(), html=fs.readFileSync(path.join(__dirname,'../frontend/grupos-usuarios.html'));let corpoSalvo,grupos=[],falharConsulta=false;
    const pessoa={id:'ana',nome:'Ana',numero:'5565999999999',situacao:'ativo',liberado:true,grupos:[{nome:'Suporte',ativa:true}]};
    await page.route('**/*',async route=>{const u=new URL(route.request().url());
      if(u.pathname==='/grupos-usuarios.html')return route.fulfill({contentType:'text/html',body:html});
      if(u.pathname==='/app/ia-service/js/grupos-usuarios.js')return route.fulfill({contentType:'text/javascript',body:fs.readFileSync(path.join(__dirname,'../frontend/js/grupos-usuarios.js'))});
      if(u.pathname==='/iaservice/assets/grade-agrupamento.js')return route.fulfill({contentType:'text/javascript',body:fs.readFileSync(path.join(__dirname,'../frontend/j2a/assets/grade-agrupamento.js'))});
      if(u.pathname==='/app/ia-service/js/sidebar.js')return route.fulfill({contentType:'text/javascript',body:fs.readFileSync(path.join(__dirname,'../frontend/js/sidebar.js'))});
      if(u.pathname==='/api/ia-service/numeros-autorizados')return route.fulfill({json:[pessoa]});
      if(u.pathname==='/api/ia-service/listas-destinatarios') {if(route.request().method()==='POST'){corpoSalvo=route.request().postDataJSON();const item={...corpoSalvo,id:1,criado_em:'2026-12-05T12:00:00Z',membros:[pessoa],membros_count:1};grupos=[item];return route.fulfill({json:item});}return falharConsulta?route.fulfill({status:503,json:{error:'Falha de consulta'}}):route.fulfill({json:grupos});}
      if(u.pathname==='/api/ia-service/listas-destinatarios/1'&&route.request().method()==='DELETE'){grupos=[];return route.fulfill({json:{ok:true}});}
      return route.fulfill({status:200,body:''});
    });
    await page.goto('https://test.invalid/grupos-usuarios.html');await page.getByRole('heading',{name:'Grupos de Usuários'}).waitFor();
    await page.waitForFunction(()=>Boolean(window._iasvcGradesObserver));assert.equal(await page.locator('#grade .iasvc-btn-expandir').count(),0);
    assert.equal(await page.locator('#visao-lista').isVisible(),true);await page.locator('#novo').click();
    await page.locator('#form [name=nome]').fill('Operações');await page.locator('#membros input').check();
    await page.locator('#form button[type=submit]').click();await page.getByText('Grupo salvo.').waitFor();
    assert.deepEqual(corpoSalvo,{nome:'Operações',descricao:'',ativa:true,membros:['ana']});
    assert.equal(await page.locator('#linhas tr').count(),1);await page.getByText('Operações',{exact:true}).waitFor();
    await page.locator('#busca').click();await page.locator('#busca').fill('outro');assert.equal(await page.getByText('Nenhum grupo encontrado.').isVisible(),true);
    await page.locator('#busca').fill('Opera');await page.getByText('Operações',{exact:true}).waitFor();
    await page.locator('#filtro-descricao').click();await page.locator('#filtro-descricao').fill('inexistente');assert.equal(await page.getByText('Nenhum grupo encontrado.').isVisible(),true);await page.locator('#filtro-descricao').fill('');
    await page.locator('#tela-cheia').click();assert.equal(await page.locator('#tela-cheia').getAttribute('aria-pressed'),'true');
    page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'Excluir grupo Operações'}).click();await page.getByText('Grupo excluído.').waitFor();assert.equal(await page.getByText('Nenhum grupo encontrado.').isVisible(),true);
    await page.locator('#tela-cheia').click();await page.locator('#novo').click();await page.locator('#form [name=nome]').fill('Suporte');await page.locator('#membros input').check();falharConsulta=true;
    await page.locator('#form button[type=submit]').click();await page.getByText(/Grupo salvo, mas não foi possível atualizar a grade/).waitFor();await page.getByText('Suporte',{exact:true}).waitFor();
  } finally {await browser.close();}
});
