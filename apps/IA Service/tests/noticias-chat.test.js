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
  for (const versao of [73,74,75,76,77,78,79,80,81,82,83,101,102]) banco.exec(require('../backend/database/migrations').find(m=>m.version===versao).sql);
  banco.exec('ALTER TABLE noticias_fontes ADD COLUMN enviar_sem_data INTEGER NOT NULL DEFAULT 0 CHECK (enviar_sem_data IN (0,1));');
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

test('chat ordena notícias por data da mais recente para a mais antiga e deixa sem data por último', async () => {
  const banco = new Database(':memory:');
  for (const versao of [73,74,75,76,77,78,79,80,81,82,83,101,102]) banco.exec(require('../backend/database/migrations').find(m=>m.version===versao).sql);
  banco.exec('ALTER TABLE noticias_fontes ADD COLUMN enviar_sem_data INTEGER NOT NULL DEFAULT 0 CHECK (enviar_sem_data IN (0,1));');
  const database = require('../backend/database'), getOriginal=database.getDB; database.getDB=()=>banco;
  try {
    const fonteId = Number(banco.prepare("INSERT INTO noticias_fontes (empresa_id,sistema,nome,url,criado_em,atualizado_em) VALUES (1,'SoftExpert Suite','Fonte','https://example.com','2026','2026')").run().lastInsertRowid);
    const ins = banco.prepare("INSERT INTO noticias_registros (empresa_id,fonte_id,url,titulo,conteudo,links_json,hash,criado_em,atualizado_em,ativa,publicada_em) VALUES (1,?,?,?,'C','[]','h','2026-12-01','2026-12-01',1,?)");
    ins.run(fonteId,'https://example.com/sem-data','Sem data',null);
    ins.run(fonteId,'https://example.com/antiga','Antiga','2026-10-01');
    ins.run(fonteId,'https://example.com/recente','Recente','2026-12-05');
    ins.run(fonteId,'https://example.com/vazia','Data vazia','');
    const res = require('../backend/repositories/noticias-chat-repository').listar(1, 0);
    assert.deepEqual(res.itens.map(i=>i.titulo), ['Recente','Antiga','Data vazia','Sem data']);
  } finally { database.getDB=getOriginal; banco.close(); }

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage(); await page.setContent('<main id="news"></main>');
    await page.addScriptTag({ content: fs.readFileSync(path.join(__dirname,'../frontend/j2a/assets/noticias-chat.js'),'utf8') });
    await page.evaluate(async()=>{ const view=window.IaNoticiasChat.criar({alvo:document.querySelector('#news'),buscar:async()=>({itens:[{sistema:'SoftExpert Suite',titulo:'Antiga',publicada_em:'2026-10-01',links:[]},{sistema:'SoftExpert Suite',titulo:'Sem data',publicada_em:null,links:[]},{sistema:'SoftExpert Suite',titulo:'Recente',publicada_em:'2026-12-05',links:[]}],mais:false,proximoOffset:50})}); await view.carregar(); });
    const titulos = await page.locator('.news-card h3').allTextContents();
    assert.deepEqual(titulos, ['Recente', 'Antiga', 'Sem data']);
  } finally { await browser.close(); }
});

test('chat separa aba de fontes somente leitura e isola por empresa', async () => {
  const banco = new Database(':memory:');
  for (const versao of [73,74,75,76,77,78,79,80,81,82,83,101,102]) banco.exec(require('../backend/database/migrations').find(m=>m.version===versao).sql);
  banco.exec('ALTER TABLE noticias_fontes ADD COLUMN enviar_sem_data INTEGER NOT NULL DEFAULT 0 CHECK (enviar_sem_data IN (0,1));');
  const database = require('../backend/database'), getOriginal=database.getDB; database.getDB=()=>banco;
  const login=require('../backend/services/login-externo-service'), validarOriginal=login.validarSessaoExterna;
  login.validarSessaoExterna=token=>token==='empresa-1'?{empresaId:1,consultorId:5}:token==='empresa-2'?{empresaId:2,consultorId:6}:null;
  const app=express(); require('../backend/routes/externo-routes')(app);
  const servidor=await new Promise(resolve=>{ const s=http.createServer(app); s.listen(0,'127.0.0.1',()=>resolve(s)); });
  try {
    const f=banco.prepare("INSERT INTO noticias_fontes (empresa_id,sistema,nome,url,observacao,ativa,criado_em,atualizado_em) VALUES (?,?,?,?,?,?,'2026','2026')");
    f.run(1,'TOTVS Protheus','Fonte 1','https://example.com/1','Obs 1',1);
    f.run(2,'SoftExpert Suite','Fonte 2','https://example.com/2','Obs 2',0);
    const urlFontes=`http://127.0.0.1:${servidor.address().port}/api/ia-service-externo/noticias/fontes`;
    assert.equal((await fetch(urlFontes)).status,401);
    const r1=await fetch(urlFontes,{headers:{'x-sessao-externa':'empresa-1'}});
    assert.equal(r1.status,200);
    const d1=await r1.json();
    assert.deepEqual(d1.itens.map(x=>x.nome),['Fonte 1']);
    assert.equal(d1.itens[0].ativa,true);
  } finally { await new Promise(resolve=>servidor.close(resolve)); login.validarSessaoExterna=validarOriginal; database.getDB=getOriginal; banco.close(); }

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage(); await page.setContent('<main id="news"></main>');
    await page.addScriptTag({ content: fs.readFileSync(path.join(__dirname,'../frontend/j2a/assets/noticias-chat.js'),'utf8') });
    await page.evaluate(async()=>{ const view=window.IaNoticiasChat.criar({
      alvo:document.querySelector('#news'),
      buscar:async()=>({itens:[],mais:false,proximoOffset:50}),
      buscarFontes:async()=>({itens:[{sistema:'TOTVS Protheus',nome:'TOTVS Informa — Geral (RSS)',url:'https://informa.totvs.com/feed/',observacao:'Feed oficial.',ativa:true}]})
    }); await view.carregar(); });
    await page.getByRole('tab', { name: 'Fontes' }).click();
    assert.equal(await page.locator('.news-group').count(), 1);
    await page.locator('.news-group summary').first().click();
    assert.equal(await page.getByText('TOTVS Informa — Geral (RSS)').isVisible(), true);
    assert.equal(await page.getByText('Ativa para agendamento').isVisible(), true);
    assert.equal(await page.locator('button:has-text("Excluir"), button:has-text("Editar")').count(), 0);
  } finally { await browser.close(); }
});

test('chat filtra noticias por periodo na barra ao lado das abas e usa criado_em para sem data', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage(); await page.setContent('<main id="news"></main>');
    await page.addScriptTag({ content: fs.readFileSync(path.join(__dirname,'../frontend/j2a/assets/noticias-chat.js'),'utf8') });
    const hoje = new Date().toISOString().slice(0, 10);
    const antiga20d = new Date(Date.now() - 20 * 86400000).toISOString().slice(0, 10);
    await page.evaluate(async ({ dHoje, d20 }) => {
      const view = window.IaNoticiasChat.criar({
        alvo: document.querySelector('#news'),
        buscar: async () => ({ itens: [
          { sistema: 'TOTVS Protheus', titulo: 'Noticia Hoje', publicada_em: dHoje, criado_em: `${dHoje}T10:00:00Z`, links: [] },
          { sistema: 'TOTVS Protheus', titulo: 'Sem Data Recente', publicada_em: null, criado_em: `${dHoje}T09:00:00Z`, links: [] },
          { sistema: 'TOTVS Protheus', titulo: 'Sem Data Antiga', publicada_em: null, criado_em: `${d20}T09:00:00Z`, links: [] },
          { sistema: 'TOTVS Protheus', titulo: 'Noticia Antiga', publicada_em: '2025-01-10', criado_em: '2025-01-10T10:00:00Z', links: [] },
        ], mais: false, proximoOffset: 50, periodoChatDias: 10 }),
        buscarFontes: async () => ({ itens: [] })
      });
      await view.carregar();
    }, { dHoje: hoje, d20: antiga20d });
    assert.equal(await page.locator('.news-filter-select').inputValue(), '10');
    assert.deepEqual(await page.locator('.news-card h3').allTextContents(), ['Noticia Hoje', 'Sem Data Recente']);
    await page.click('.news-toggle-groups');
    assert.equal(await page.locator('.news-group[open]').count(), 1);
    await page.click('.news-toggle-groups');
    assert.equal(await page.locator('.news-group[open]').count(), 0);
    await page.selectOption('.news-filter-select', 'todas');
    assert.equal(await page.locator('.news-card').count(), 4);
  } finally { await browser.close(); }
});
