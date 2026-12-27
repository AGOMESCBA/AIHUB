'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const {chromium}=require('playwright');
const {LEGACY_STATIC_DIRS}=require('../../../registry');
const {registrar}=require('../../backend/pessoas/rotas');
const {central}=require('../../backend/pessoas/central');
const {fontes}=require('./cenario');
const auth=require('../../backend/auth');

test('IA Gestão · sessão, menu, escopo e gravação no destino isolado',async t=>{
  const app=express();
  const bases=fontes(1);
  bases[0].base.empresa='1';
  bases[0].base.registros.forEach(r=>r.empresa='1');
  bases[0].provas.clear();
  const servico=central(bases);
  const sessao={authenticated:true,user_id:77,role:'admin',empresa_id:1,system_code:'ia-admin'};
  let ativo=false;
  app.use(express.json(),(req,res,next)=>{req.session=sessao;next();});
  registrar(app,auth,{ativo:()=>ativo,verificar:(u,id)=>u===77 && id===1,servico});
  for(const pasta of LEGACY_STATIC_DIRS) app.use(express.static(pasta));
  app.use('/vendor/tabulator',express.static('apps/IA Talk/frontend/vendor/tabulator'));
  app.use('/app/ia-administracao',express.static('apps/IA Administracao/frontend'));
  const respostas={
    '/api/me':{user:'Teste',nome:'Operador',role:'admin',user_id:77},
    '/api/session/empresa':{empresa_id:1,empresa_nome:'Oficina 1'},
    '/api/empresas/minhas':[{id:1,nome:'Oficina 1'}],'/api/minhas-rotinas':{rotinas:null}
  };
  app.use((req,res)=>res.json(respostas[req.path]||[]));
  const server=await new Promise(ok=>{const s=app.listen(0,'127.0.0.1',()=>ok(s));});
  t.after(()=>{server.close();servico.fechar();});
  const origem='http://127.0.0.1:'+server.address().port;
  const api=origem+'/api/iahub/pessoas';
  const status=async()=> (await fetch(api)).status;
  assert.equal(await status(),404);
  ativo=true;
  sessao.authenticated=false;
  assert.equal(await status(),401);
  sessao.authenticated=true;
  sessao.role='usuario';
  assert.equal(await status(),403);
  sessao.role='admin';
  assert.equal(await status(),200);
  assert.equal((await fetch(api+'?empresa_id=2')).status,403);
  const enviar=(empresa,origin)=>fetch(api,{method:'POST',headers:{'Content-Type':'application/json','X-IAHub-Pessoas':'1',origin},
    body:JSON.stringify({acao:'Listar',empresa})});
  assert.equal((await enviar('2',origem)).status,403);
  assert.equal((await enviar('1','http://outra.invalid')).status,403);
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({serviceWorkers:'block'});
  const erros=[];
  page.on('pageerror',e=>erros.push(e.message));
  page.on('response',r=>{if(r.status()>=400) erros.push(r.url()+' '+r.status());});
  await page.addInitScript(()=>sessionStorage.setItem('iahub_browser_session_active','1'));
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.hostname==='unpkg.com' && /tabulator.min\.(css|js)$/.test(url.pathname))
      return route.fulfill({path:'apps/IA Talk/frontend/vendor/tabulator/'+url.pathname.split('/').pop()});
    return url.origin===origem?route.continue():route.abort();
  });
  page.setDefaultTimeout(4500);
  await page.goto(origem+'/app/ia-administracao/administracao.html');
  const f=page.frameLocator('#adm-pessoas-frame');
  try {
    await page.locator('.ini-card').filter({hasText:'Pessoas e acessos'}).click();
    await f.locator('.tabulator-row').first().waitFor();
    const clicar=name=>f.getByRole('button',{name,exact:true}).first().click();
    await clicar('Órbita');
    for(const width of [1440,1826,390]) {
      await page.setViewportSize({width,height:900});
      const dimensoes=await f.locator('.pa-dupla').evaluate(el=>({
        sobra:innerHeight-el.getBoundingClientRect().bottom,
        excesso:document.documentElement.scrollWidth-innerWidth,
      }));
      if(width>760) assert.ok(dimensoes.sobra>=0 && dimensoes.sobra<16,JSON.stringify(dimensoes));
      assert.ok(dimensoes.excesso<=1,JSON.stringify(dimensoes));
    }
    await page.setViewportSize({width:1440,height:900});
    await clicar('Padrão');
    await clicar('Novo colaborador');
    await f.getByLabel('Nome',{exact:true}).fill('Pessoa teste');
    await f.getByLabel('Telefone',{exact:true}).fill('00000000000');
    await clicar('Revisar alterações');
    await clicar('Registrar proposta');
    await clicar('Propostas (1)');
    await f.getByText('Pessoa teste',{exact:true}).waitFor();
    servico.db.reabrir();
    assert.equal(servico.db.estado('1').historico.length,1);
    assert.deepEqual(erros,[]);
  } catch(e) {console.log(erros,await f.locator('body').innerText({timeout:500}).then(x=>x.slice(0,150)).catch(()=>''));throw e;}
});
