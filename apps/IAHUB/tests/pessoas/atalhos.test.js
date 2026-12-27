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

test('Abas locais dos seis sistemas e seletor do Talk em outra porta',async t=>{
  const app=express();
  const bases=fontes(1);
  bases[0].base.empresa='1';
  bases[0].base.registros.forEach(r=>r.empresa='1');
  bases[0].provas.clear();
  const servico=central(bases);
  const sessao={authenticated:true,user_id:77,role:'admin',empresa_id:1,system_code:'ia-admin'};
  const ativo=true;
  app.use(express.json(),(req,res,next)=>{req.session=sessao;next();});
  registrar(app,auth,{ativo:()=>ativo,verificar:(u,id)=>u===77 && [1,2].includes(id),servico});
  app.get('/login.html',(req,res)=>res.send('Login do IAHub'));
  for(const pasta of LEGACY_STATIC_DIRS) app.use(express.static(pasta));
  app.use('/vendor/tabulator',express.static('apps/IA Talk/frontend/vendor/tabulator'));
  app.use('/app/ia-administracao',express.static('apps/IA Administracao/frontend'));
  const respostas={
    '/api/me':{user:'Teste',nome:'Operador',role:'admin',user_id:77,empresa_id:1},
    '/api/session/empresa':{empresa_id:1,empresa_nome:'Oficina 1'},
    '/api/empresas/minhas':[{id:1,nome:'Oficina 1'}],'/api/minhas-rotinas':{rotinas:null}
  };
  const sistemas=['ia-command','ia-service','ia-talk','ia-recruit','master-crypto','ia-licita'];
  app.use('/app/ia-recruit',express.static('apps/IA Recruit/frontend'));
  app.use('/app/master-crypto',express.static('apps/Master Crypto/frontend'));
  for(const nome of ['Command','Service']) app.use('/app/ia-'+nome.toLowerCase(),express.static('apps/IA '+nome+'/frontend'));
  respostas['/api/sistemas/disponiveis']=sistemas.map(code=>({code,name:code==='ia-talk'?'IA Talk':code,url:'/app/'+code}));
  const selecoes=[];
  let saidasHub=0, saidasTalk=0;
  app.post('/api/logout',(req,res)=>{
    saidasHub++;
    if(saidasHub===1) return res.sendStatus(503);
    res.clearCookie('connect.sid').json({ok:true});
  });
  app.post('/api/sistemas/selecionar',(req,res)=>{
    selecoes.push(req.body);
    sessao.system_code=req.body.system_code;
    res.json({ok:true,redirectUrl:'/app/'+sessao.system_code});
  });
  app.use((req,res)=>res.json(respostas[req.path]||[]));
  const server=await new Promise(ok=>{const s=app.listen(0,'127.0.0.1',()=>ok(s));});
  t.after(()=>{server.close();servico.fechar();});
  const origem='http://127.0.0.1:'+server.address().port;
  const talk=express();
  talk.use('/app/ia-licita/ui',express.static('packages/ui/frontend'));
  talk.use('/app/ia-licita',express.static('apps/IA Licita/frontend'));
  talk.get('/app/ia-licita/api/sessao',(req,res)=>res.json({sessao:{papel:'admin',empresa_id:'1',usuario_id:'77',nome_empresa:'Oficina 1',rotinas:null}}));
  talk.use('/app/ia-talk/ui',express.static('packages/ui/frontend'));
  talk.use('/app/ia-talk',express.static('apps/IA Talk/frontend'));
  const empresa={id:'e1',nome:'Oficina 1'};
  const usuario={nome:'Teste',administrador_plataforma:true};
  talk.get('/app/ia-talk/api/admin/sessao',(req,res)=>res.json({usuario,empresa,empresas:[empresa],rotinas:['talk-usuarios']}));
  talk.get('/app/ia-talk/api/admin/empresas/e1',(req,res)=>res.json({vinculo_hub:{empresa_hub_id:1}}));
  talk.post('/app/ia-talk/api/admin/sair',(req,res)=>{
    saidasTalk++;
    res.json({ok:true,redirecionar:'/login.html'});
  });
  const local=await new Promise(ok=>{const s=talk.listen(0,'127.0.0.1',()=>ok(s));});
  t.after(()=>local.close());
  require('../../../../scripts/iahub-rotas-locais.cjs').conectarHub(local,server.address().port);
  const outra='http://127.0.0.1:'+local.address().port;
  assert.equal((await fetch(outra+'/api/sistemas/selecionar',{method:'POST',headers:{origin:'http://fora.invalid'}})).status,403);
  assert.equal((await fetch(outra+'/api/iahub/pessoas',{method:'POST',headers:{origin:'http://fora.invalid'}})).status,403);
  assert.equal((await fetch(outra+'/api/iahub/pessoas?empresa_id=2')).status,403);
  assert.equal((await fetch(origem+'/iahub/pessoas?empresa_id=2')).status,403);
  sessao.system_code='outro';
  assert.equal((await fetch(origem+'/api/iahub/pessoas')).status,403);
  for(const sistema of ['ia-command','ia-service','ia-talk','recrutamento','master-crypto','ia-licita']){
    sessao.system_code=sistema;
    sessao.role='usuario';
    assert.equal((await fetch(outra+'/api/iahub/pessoas')).status,403);
    sessao.role='admin';
    sessao.trocar_senha=true;
    assert.equal((await fetch(origem+'/iahub/pessoas')).status,403);
    sessao.trocar_senha=false;
    assert.equal((await fetch(origem+'/iahub/pessoas?empresa_id=1&_v=123')).status,200);
    assert.equal((await fetch(origem+'/iahub/pessoas?empresa_id=2&_v=123')).status,403);
  }
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  for(const sistema of sistemas){
    sessao.system_code=sistema==='ia-recruit'?'recrutamento':sistema;
    const codigo=sessao.system_code;
    const page=await browser.newPage({serviceWorkers:'block'});
    page.setDefaultTimeout(5000);
    const erros=[];
    page.on('response',r=>{if(r.status()>=400 && r.url().includes('/iahub/pessoas')) erros.push([r.status(),r.url()]);});
    page.on('pageerror',e=>erros.push(e.message));
    page.on('dialog',async d=>{erros.push(d.message());await d.dismiss();});
    await page.addInitScript(()=>sessionStorage.setItem('iahub_browser_session_active','1'));
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.pathname==='/anterior.html') return route.fulfill({contentType:'text/html',body:'<p>Anterior</p>'});
      if(url.hostname==='unpkg.com' && /tabulator.min\.(css|js)$/.test(url.pathname))
        return route.fulfill({path:'apps/IA Talk/frontend/vendor/tabulator/'+url.pathname.split('/').pop()});
      return [origem,outra].includes(url.origin)?route.continue():route.abort();
    });
    try {
      await page.goto((['ia-talk','ia-licita'].includes(sistema)?outra:origem)+'/app/'+sistema+'/shell.html');
      if(sistema==='ia-talk') await page.locator('#btn-iahub').getByText('IA Talk',{exact:true}).first().waitFor();
      const link=page.locator('.sidebar-nav [data-atalho-pessoas]');
      assert.match(await link.evaluate(el=>el.previousElementSibling.textContent),/Números Autorizados|Usuários e papéis|Configurações|Parametros & Risco|Console do Servidor/);
      const endereco=page.url();
      await page.evaluate(()=>{
        const abrir=window.TalkAbas?.abrir || window.openTab;
        if(window.abrirAbaLicita) window.abrirAbaLicita('anterior','Rotina anterior','/anterior.html');
        else abrir('/anterior.html','Rotina anterior','📄');
        document.querySelector('iframe.mdi-iframe.active').dataset.estado='preservado';
      });
      const antes=selecoes.length;
      sessao.empresa_id=2;
      await link.evaluate(el=>el.click());
      await page.waitForSelector('[data-atalho-pessoas]:not([aria-busy])',{state:'attached'});
      assert.match(erros.pop()||'',/mesma empresa/);
      assert.equal(selecoes.length,antes);
      sessao.empresa_id=1;
      await link.evaluate(el=>el.click());
      const frame=page.frameLocator('iframe.mdi-iframe.active[src^="/iahub/pessoas"]');
      await frame.locator('.tabulator-row').first().waitFor();
      assert.equal(await page.locator('.mdi-tab.active').filter({hasText:'Pessoas e acessos'}).count(),1);
      assert.equal(page.url(),endereco);
      assert.equal(sessao.system_code,codigo);
      assert.equal(selecoes.length,antes);
      await page.locator('.mdi-tab.active .mdi-tab-close').click();
      await page.locator('.mdi-tab.active').filter({hasText:'Rotina anterior'}).waitFor();
      assert.equal(await page.locator('iframe.mdi-iframe.active').evaluate(el=>el.dataset.estado),'preservado');
      assert.deepEqual(erros,[]);
    } catch(e) {t.diagnostic(JSON.stringify({sistema,url:page.url(),erros,estado:await page.evaluate(()=>[window._iahubUser?.role,window._iahubRotinas,document.querySelectorAll(".sidebar-nav a").length,document.title])}));throw e;}
    if(sistema==='ia-talk'){
      const shell=outra+'/app/ia-talk/shell.html';
      await page.goto(shell);
      await page.locator('#btn-iahub').getByText('IA Talk',{exact:true}).first().click();
      await page.locator('[data-system-code="ia-service"]').click();
      await page.waitForURL(origem+'/app/ia-service/');
      assert.deepEqual(selecoes.at(-1),{system_code:'ia-service',empresa_id:1});
      await page.goto(shell);
      await page.context().addCookies([{name:'connect.sid',value:'teste',url:origem}]);
      const aviso=page.waitForEvent('dialog');
      await page.locator('#btn-sair').evaluate(el=>el.click());
      assert.match((await aviso).message(),/novamente/);
      await page.locator('#btn-sair').evaluate(el=>el.click());
      await page.waitForURL(origem+'/login.html');
      assert.equal(saidasHub,2);
      assert.equal(saidasTalk,1);
      assert.ok(!(await page.context().cookies()).some(c=>c.name==='connect.sid'));
    }
    await page.close();
  }
});
