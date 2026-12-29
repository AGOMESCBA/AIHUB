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
  const membro=bases[0].base.registros.find(x=>x.sistema==='IA Talk');
  membro.nome='Pessoa do Talk';
  membro.usuarioTalk='usuario-42';
  bases.push({base:{empresa:'2',nome:'Oficina 2',produtos:['IAHub','IA Talk','IA Command','IA Service'],registros:[]},provas:new Map(),indisponiveis:[]});
  const servico=central(bases,null,undefined,{somenteImportados:true});
  const admin={autor:'Operador',escopos:new Map([['1',{total:true}]])};
  const {referencia}=servico.executar(admin,{empresa:'1',acao:'Listar'});
  servico.executar(admin,{empresa:'1',acao:'Confirmar no destino isolado',corpo:{referencia}});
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
  let recusar=false;
  app.post('/api/empresas/selecionar',(req,res)=>{
    if(recusar||!['ia-talk','ia-command','ia-service'].includes(req.body.system_code)||![1,2].includes(req.body.empresa_id)) return res.sendStatus(403);
    sessao.empresa_id=req.body.empresa_id;
    res.json({ok:true,empresa_id:sessao.empresa_id});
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
  const empresas=[1,2].map(n=>({id:'e'+n,nome:'Oficina '+n,hub_empresa_id:n}));
  let empresa=empresas[0];
  talk.post('/app/ia-talk/api/admin/sessao/empresa',express.json(),(req,res)=>{
    empresa=empresas.find(e=>e.id===req.body.empresa_id);
    res.json({ok:true});
  });
  talk.get('/app/ia-talk/api/admin/empresas/e2',(req,res)=>res.json({vinculo_hub:{empresa_hub_id:2}}));
  const usuario={nome:'Teste',administrador_plataforma:true};
  const rotinasTalk=['talk-usuarios','talk-setores'];
  talk.get('/app/ia-talk/api/admin/sessao',(req,res)=>res.json({origem:'hub',usuario,empresa,empresas,empresas_disponiveis:empresas,rotinas:rotinasTalk}));
  talk.get('/app/ia-talk/api/admin/empresas/e1',(req,res)=>res.json({vinculo_hub:{empresa_hub_id:1}}));
  let empresaEditor;
  talk.get('/app/ia-talk/api/admin/papeis',(_,res)=>res.json({itens:[]}));
  talk.get('/app/ia-talk/api/admin/usuarios',(_,res)=>res.json({itens:[]}));
  talk.get('/app/ia-talk/api/admin/usuarios/usuario-42',(req,res)=>{
    empresaEditor=req.get('X-Talk-Empresa');
    res.json({id:'usuario-42',nome:membro.nome,telefone:'',situacao:'ativo',papel:'atendente'});
  });
  talk.post('/app/ia-talk/api/admin/sair',(req,res)=>{
    saidasTalk++;
    res.json({ok:true,redirecionar:'/login.html'});
  });
  const local=await new Promise(ok=>{const s=talk.listen(0,'127.0.0.1',()=>ok(s));});
  t.after(()=>local.close());
  require('../../../../scripts/iahub-rotas-locais.cjs').conectarHub(local,server.address().port);
  const outra='http://127.0.0.1:'+local.address().port;
  const ipv6=await new Promise((ok,falha)=>{
    const s=express().listen(0,'::1',()=>ok(s));
    s.once('error',falha);
  });
  t.after(()=>ipv6.close());
  require('../../../../scripts/iahub-rotas-locais.cjs').conectarHub(ipv6,server.address().port);
  const origem6='http://[::1]:'+ipv6.address().port;
  assert.equal((await fetch(origem6+'/api/iahub/pessoas')).status,200);
  assert.equal((await fetch(origem6+'/api/iahub/pessoas',{headers:{Forwarded:'for=localhost'}})).status,403);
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
    page.setDefaultNavigationTimeout(20000);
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
      await link.waitFor({state:'attached',timeout:15000});
      assert.match(await link.evaluate(el=>el.previousElementSibling.textContent),sistema==='master-crypto'?/Parametros & Risco/:/Central de APIs/);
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
      await frame.getByRole('button',{name:'Chaves',exact:true}).waitFor({timeout:15000});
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
    if(['ia-command','ia-service'].includes(sistema)){
      const nome=sistema==='ia-command'?'admin-numeros-whatsapp':'numeros-autorizados';
      const interceptar=async route=>{
        const {corpo}=route.request().postDataJSON();
        await new Promise(resolve=>setTimeout(resolve,1000));
        await route.fulfill({json:{resultado:{empresa:'1',id:corpo.id,caminho:'novo'}}});
      };
      const api='**/api/iahub/pessoas';
      await page.route(api,interceptar);
      for(const direto of [false,true]){
        const resposta=page.waitForResponse(r=>r.url().endsWith('/api/iahub/pessoas')&&r.request().method()==='POST');
        await page.locator('#sidebar a[href$="/'+nome+'.html"]').evaluate(a=>a.click());
        await page.evaluate(direto=>{
          if(direto) window.openTab('/anterior.html','Rotina anterior','📄');
          else {
            const a=document.createElement('a');
            a.className='nav-item';
            a.href='/anterior.html';
            document.querySelector('#sidebar').append(a);
            a.click();
            a.remove();
          }
        },direto);
        await (await resposta).finished();
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        assert.ok(await page.locator('iframe.mdi-iframe.active[src^="/anterior.html"]').count());
        assert.equal(await page.locator('iframe[src^="/iahub/pessoas"]').count(),0);
      }
      await page.unroute(api,interceptar);
    }
    if(sistema==='ia-command'){
      const antes=selecoes.length;
      const alterar=(id,modo)=>servico.executar(admin,{empresa:'1',acao:'Alterar chave',corpo:{
        id,modo,referencia:servico.executar(admin,{empresa:'1',acao:'Listar'}).referencia
      }});
      const fechar=()=>page.locator('.mdi-tab.active .mdi-tab-close').click();
      const numeros='admin-numeros-whatsapp', empresas='admin-protheus-web-users';
      const menu=tela=>page.locator('#sidebar a[href$="'+tela+'.html"]:not([data-pessoas-extra])').evaluate(a=>a.click());
      const oficial=(tela,id=1)=>page.locator('iframe.active[src^="/app/ia-command/'+tela+'.html?empresa_id='+id+'"]');
      const central=page.frameLocator('iframe.active[src^="/iahub/pessoas?empresa_id=1"]');
      const extra=page.locator('#sidebar [data-pessoas-extra="command-modulos"]');
      assert.equal(await extra.count(),0);
      await menu(numeros);
      await oficial(numeros).waitFor();
      alterar('command-numeros','novo');
      alterar('command-modulos','novo');
      await page.reload();
      await central.getByRole('button',{name:'Números autorizados',exact:true}).click({timeout:15000});
      await oficial(numeros).waitFor();
      await fechar();
      await fechar();
      await extra.evaluate(a=>a.click());
      await central.getByRole('button',{name:'Permissões por módulo',exact:true}).click({timeout:15000});
      await oficial(numeros).waitFor();
      await fechar();
      await fechar();
      await menu(empresas);
      await oficial(empresas).waitFor();
      await fechar();
      alterar('command-empresas','novo');
      await menu(empresas);
      await central.getByRole('button',{name:'Empresas e filiais',exact:true}).click({timeout:15000});
      await oficial(empresas).waitFor();
      await fechar();
      respostas['/api/empresas/minhas'].push({id:2,nome:'Oficina 2'});
      await page.evaluate(()=>window._trocarEmpresa(2));
      await oficial(empresas,2).waitFor({timeout:15000});
      assert.equal(await extra.count(),0);
      await page.evaluate(()=>window._trocarEmpresa(1));
      await central.getByRole('button',{name:'Empresas e filiais',exact:true}).waitFor({timeout:15000});
      respostas['/api/empresas/minhas'].pop();
      for(const id of ['command-numeros','command-modulos','command-empresas']) alterar(id,'antigo');
      await page.reload();
      await oficial(empresas).waitFor({timeout:15000});
      assert.equal(sessao.system_code,'ia-command');
      assert.equal(selecoes.length,antes);
      await page.route('**/api/iahub/pessoas',route=>route.fulfill({status:503}));
      await menu(numeros);
      await oficial(numeros).waitFor();
    }
    if(sistema==='ia-service'){
      const alterar=(id,modo)=>servico.executar(admin,{empresa:'1',acao:'Alterar chave',corpo:{
        id,modo,referencia:servico.executar(admin,{empresa:'1',acao:'Listar'}).referencia
      }});
      const fechar=()=>page.locator('.mdi-tab.active .mdi-tab-close').click();
      const abrir=tela=>page.locator('#sidebar a[href="/app/ia-service/'+tela+'.html"]').evaluate(a=>a.click());
      const oficial=tela=>page.locator('iframe.active[src^="/app/ia-service/'+tela+'.html?empresa_id=1"]');
      const central=page.frameLocator('iframe.active[src^="/iahub/pessoas?empresa_id=1"]');
      const numeros='numeros-autorizados';
      const consultores=page.locator('#sidebar [data-pessoas-extra="service-consultores"]');
      assert.equal(await consultores.count(),0);
      await abrir(numeros);
      await oficial(numeros).waitFor();
      alterar('service-numeros','novo');
      await page.reload();
      await central.getByRole('button',{name:'Números autorizados',exact:true}).click({timeout:15000});
      await oficial(numeros).waitFor();
      await fechar();
      respostas['/api/empresas/minhas'].push({id:2,nome:'Oficina 2'});
      await page.evaluate(()=>window._trocarEmpresa(2));
      await page.locator('iframe.active[src^="/app/ia-service/numeros-autorizados.html?empresa_id=2"]').waitFor({timeout:15000});
      await page.evaluate(()=>window._trocarEmpresa(1));
      await central.getByRole('button',{name:'Números autorizados',exact:true}).waitFor({timeout:15000});
      respostas['/api/empresas/minhas'].pop();
      alterar('service-numeros','antigo');
      alterar('service-consultores','novo');
      await page.reload();
      await oficial(numeros).waitFor({timeout:15000});
      await consultores.waitFor({state:'attached'});
      await abrir('consultores');
      await central.getByRole('button',{name:'Consultores e SoftExpert',exact:true}).click({timeout:15000});
      await oficial('consultores').waitFor();
      await fechar();
      await fechar();
      alterar('service-consultores','antigo');
      await page.reload();
      await page.locator('#sidebar a[href$="numeros-autorizados.html"]').waitFor({state:'attached'});
      await page.route('**/api/iahub/pessoas',route=>route.fulfill({status:503}));
      await abrir(numeros);
      await oficial(numeros).waitFor();
      assert.equal(await consultores.count(),0);
      assert.equal(sessao.system_code,'ia-service');
    }
    if(sistema==='ia-talk'){
      const alterar=(id,modo)=>servico.executar(admin,{empresa:'1',acao:'Alterar chave',corpo:{
        id,modo,referencia:servico.executar(admin,{empresa:'1',acao:'Listar'}).referencia
      }});
      const fechar=()=>page.locator('.mdi-tab.active .mdi-tab-close').click();
      await page.locator('a[data-rotina="talk-setores"]').evaluate(a=>a.click());
      await page.locator('iframe.active[src="/app/ia-talk/setores.html"]').waitFor();
      await fechar();
      {
        const [id,rotulo,tela]=['talk-usuarios','Usuários e papéis','usuarios'];
        const menu=()=>page.locator('a[data-rotina="'+id+'"]').evaluate(a=>a.click());
        const oficial=page.locator('iframe.active[src="/app/ia-talk/'+tela+'.html"]');
        alterar(id,'novo');
        await menu();
        const centralTalk=page.frameLocator('iframe.active[src^="/iahub/pessoas"]');
        await centralTalk.getByRole('button',{name:rotulo,exact:true}).click({timeout:15000});
        await oficial.waitFor();
        assert.equal(await oficial.getAttribute('data-empresa'),'e1');
        await fechar();
        if(id==='talk-usuarios'){
          const clicar=nome=>centralTalk.getByRole('button',{name:nome,exact:true}).click();
          await clicar('Órbita');
          await centralTalk.locator('.pa-item').filter({hasText:membro.nome}).click();
          await clicar('Editar ficha');
          await clicar('IA Talk');
          await clicar('Administrar no Talk · '+membro.nome);
          const conta=page.frameLocator('iframe.active[src$="usuarios.html?id=usuario-42"]');
          await conta.locator('#titulo-detalhe').filter({hasText:membro.nome}).waitFor({timeout:15000});
          assert.equal(empresaEditor,'e1');
          await fechar();
        }
        await fechar();
        alterar(id,'antigo');
        await menu();
        await oficial.waitFor();
        await fechar();
      }
      rotinasTalk.shift();
      await page.evaluate(()=>{
        const url='/app/ia-talk/setores.html';
        sessionStorage.setItem('talk_abas',JSON.stringify({ativa:url,abas:[
          {url:'/app/ia-talk/usuarios.html?id=usuario-42',empresa:'e1',oficial:true,rotulo:'Conta'},
          {url,empresa:'e1',rotulo:'Setores'}
        ]}));
      });
      await page.reload();
      await page.locator('iframe.active[src="/app/ia-talk/setores.html"]').waitFor({timeout:15000});
      assert.equal(await page.locator('iframe[src*="usuarios.html"]').count(),0);
      rotinasTalk.unshift('talk-usuarios');
      await fechar();
      await page.reload();
      const centralAtiva=page.frameLocator('iframe.active[src^="/iahub/pessoas"]');
      const oficialUsuarios=page.locator('iframe.active[src="/app/ia-talk/usuarios.html"]');
      await page.locator('a[data-rotina="talk-usuarios"]').evaluate(a=>a.click());
      await oficialUsuarios.waitFor();
      const usos=()=>servico.executar(admin,{empresa:'1',acao:'Listar'}).fase2.eventos.filter(e=>e.acao==='Uso da rotina').length;
      const antesF5=usos();
      alterar('talk-usuarios','novo');
      await page.reload();
      await centralAtiva.getByRole('button',{name:'Chaves'}).waitFor({timeout:15000});
      alterar('talk-usuarios','antigo');
      await page.reload();
      await oficialUsuarios.waitFor({timeout:15000});
      assert.equal(usos(),antesF5);
      await fechar();
      await page.locator('[data-atalho-pessoas]').first().evaluate(a=>a.click());
      const conferir=n=>centralAtiva.locator('#aviso').filter({hasText:'Oficina '+n}).waitFor({timeout:15000});
      await conferir(1);
      const trocar=async n=>{
        await page.click('#btn-empresa');
        await page.click('#menu-empresas [data-id="e'+n+'"]');
      };
      recusar=true;
      await trocar(2);
      await page.waitForSelector('#btn-empresa:enabled');
      assert.equal(empresa.id,'e1');
      assert.equal(sessao.empresa_id,1);
      recusar=false;
      for(const n of [2,1]){
        await trocar(n);
        await conferir(n);
        assert.equal(sessao.empresa_id,n);
        assert.equal(empresa.id,'e'+n);
      }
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
