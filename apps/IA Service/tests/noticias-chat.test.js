'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const Database = require('better-sqlite3');
const { chromium } = require('playwright');

test('consulta do chat exige sessão e retorna somente notícias ativas da empresa', async () => {
  const banco = new Database(':memory:');
  for (const versao of [73,74,80,81]) banco.exec(require('../backend/database/migrations').find(m=>m.version===versao).sql);
  const database = require('../backend/database'), getOriginal=database.getDB; database.getDB=()=>banco;
  const login=require('../backend/services/login-externo-service'), validarOriginal=login.validarSessaoExterna;
  login.validarSessaoExterna=token=>token==='empresa-1'?{empresaId:1,consultorId:5}:token==='empresa-2'?{empresaId:2,consultorId:6}:null;
  const app=express(); require('../backend/routes/externo-routes')(app);
  const servidor=await new Promise(resolve=>{ const s=http.createServer(app); s.listen(0,'127.0.0.1',()=>resolve(s)); });
  try {
    const f=banco.prepare("INSERT INTO noticias_fontes (empresa_id,sistema,nome,url,criado_em,atualizado_em) VALUES (?,?,?,?,'2026','2026')");
    const fonte1=Number(f.run(1,'SoftExpert Suite','Fonte A','https://example.com/a').lastInsertRowid), fonte2=Number(f.run(2,'SoftExpert Suite','Fonte B','https://example.com/b').lastInsertRowid);
    const inserir=banco.prepare("INSERT INTO noticias_registros (empresa_id,fonte_id,url,titulo,conteudo,links_json,hash,criado_em,atualizado_em,ativa) VALUES (?,?,?,?,?,'[]','h','2026','2026',?)");
    inserir.run(1,fonte1,'https://example.com/1','Notícia A','Conteúdo',1); inserir.run(1,fonte1,'https://example.com/2','Inativa','Conteúdo',0); inserir.run(2,fonte2,'https://example.com/3','Notícia B','Conteúdo',1);
    const base=`http://127.0.0.1:${servidor.address().port}/api/ia-service-externo/noticias`;
    assert.equal((await fetch(base)).status,401);
    const a=await fetch(`${base}?empresaId=2`,{headers:{'x-sessao-externa':'empresa-1'}}); assert.equal(a.status,200); assert.equal(a.headers.get('cache-control'),'no-store'); assert.deepEqual((await a.json()).itens.map(x=>x.titulo),['Notícia A']);
    const b=await fetch(base,{headers:{'x-sessao-externa':'empresa-2'}}); assert.deepEqual((await b.json()).itens.map(x=>x.titulo),['Notícia B']);
    for(let i=0;i<50;i++) inserir.run(1,fonte1,`https://example.com/pagina-${i}`,`Página ${i}`,'Conteúdo',1);
    const primeira=await (await fetch(base,{headers:{'x-sessao-externa':'empresa-1'}})).json();
    assert.equal(primeira.itens.length,50); assert.equal(primeira.mais,true);
    const segunda=await (await fetch(`${base}?offset=${primeira.proximoOffset}`,{headers:{'x-sessao-externa':'empresa-1'}})).json();
    assert.deepEqual(segunda.itens.map(x=>x.titulo),['Notícia A']); assert.equal(segunda.mais,false);
  } finally { await new Promise(resolve=>servidor.close(resolve)); login.validarSessaoExterna=validarOriginal; database.getDB=getOriginal; banco.close(); }
});

test('cartões agrupam notícias, mostram conteúdo e não executam HTML ou links inseguros', async () => {
  const browser=await chromium.launch({headless:true});
  try {
    const page=await browser.newPage(); await page.setContent('<main id="news"></main>');
    await page.addScriptTag({content:fs.readFileSync(path.join(__dirname,'../frontend/j2a/assets/noticias-chat.js'),'utf8')});
    await page.evaluate(async()=>{ const view=window.IaNoticiasChat.criar({alvo:document.querySelector('#news'),buscar:async()=>({itens:[{sistema:'Protheus',titulo:'<img src=x onerror=alert(1)>',conteudo:'Conteúdo',url:'javascript:alert(1)',links:[{titulo:'Manual',url:'https://example.com/manual.pdf'}]},{sistema:'SoftExpert',titulo:'Atualização',conteudo:'Teste',links:[]}],mais:false,proximoOffset:50})}); await view.carregar(); });
    assert.equal(await page.locator('.news-group').count(),2); assert.equal(await page.locator('img').count(),0); assert.equal(await page.locator('.news-card>a').count(),0);
    await page.locator('.news-group').first().locator('summary').first().click(); await page.locator('.news-card details summary').first().click();
    assert.equal(await page.getByText('Conteúdo',{exact:true}).isVisible(),true); assert.equal(await page.getByRole('link',{name:'Manual'}).getAttribute('href'),'https://example.com/manual.pdf');
    await page.evaluate(async()=>{ let resolver; const view=window.IaNoticiasChat.criar({alvo:document.querySelector('#news'),buscar:()=>new Promise(r=>{resolver=r;})}); const pendente=view.carregar(); view.limpar(); resolver({itens:[{sistema:'Empresa anterior',titulo:'Não exibir'}],mais:false}); await pendente; });
    assert.equal(await page.locator('#news').textContent(),'');
  } finally { await browser.close(); }
});
