'use strict';
// HTML e componentes locais. Todo tráfego do navegador é interceptado.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');
const front = path.resolve(__dirname,'../frontend');
const banco = require('../backend/database');
banco.inicializarDB(':memory:');
require('../../../modules/jobs/database').inicializarDB(':memory:');
const repo = require('../backend/repositories/jade-pa-repository');
const fonte = require('../backend/repositories/agente-local-repository').criarFonte(1,{
  connectionKey:'teste', nome:'SE ITSM', sistemaOrigem:'softexpert', adapter:'softexpert-sqlserver', ativo:true,
});
const agendas = require('../backend/services/jaade-agendas');
const base = '/app/ia-service/';
const html = base+'jaade-primeiro-atendimento.html';
const recursos = {
  [html]:path.join(front,'base-historica.html'),
  '/js/ajuda-tela.js':path.resolve(__dirname,'../../../packages/ui/frontend/js/ajuda-tela.js'),
  '/css/iahub.css':path.resolve(__dirname,'../../../packages/ui/frontend/css/iahub.css'),
  '/iaservice/assets/grade-agrupamento.js':path.join(front,'j2a/assets/grade-agrupamento.js'),
  '/images/jaade-whatsapp.png':path.resolve(__dirname,'../../../packages/ui/frontend/images/jaade-whatsapp.png'),
};
for (const ext of ['css','js']) recursos['/vendor/tabulator/tabulator.min.'+ext]=path.resolve(__dirname,'../../IA Talk/frontend/vendor/tabulator/tabulator.min.'+ext);

test('tela real: configurações, cadastro, relógios, atalhos, paginação e falha de rede', async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:1787,height:940}});
  const erros=[];
  p.on('pageerror',err=>{erros.push(err.message); console.error(err.stack);});
  p.setDefaultTimeout(4000);
  let quantidade=0, falhar=false, admin=true, historicos=0;
  await p.addInitScript(()=>{window._iahubEmpresa={id:1,nome:'Teste'};window._iahubUser={role:'admin'};});
  await p.route('**/*',async route=>{
    const u=new URL(route.request().url()),s=u.pathname;
    if(s==='/api/ia-service/base-historica/fontes') return route.fulfill({json:[fonte]});
    if(s.endsWith('/jade-pa')){
      if(falhar)return route.fulfill({status:503,json:{error:'Indisponível'}});
      const a=agendas.painel(1,fonte.id);
      a.admin=admin;
      while(a.itens.length<quantidade)a.itens.push({...a.itens[0],id:'teste'+a.itens.length,nome:'Rotina '+(a.itens.length+1)});
      return route.fulfill({json:{config:repo.getConfig(1,fonte.id),agendas:a,agora:new Date().toISOString(),lotes:[],semLote:[],servicoJobs:{modo:'site'}}});
    }
    if(s.endsWith('/agendas/historico')){
      historicos++;
      return route.fulfill({json:[{inicio:new Date().toISOString(),origem:'teste',resultado:'Concluído'}]});
    }
    if(s.endsWith('/agendas')){
      const dados=route.request().postDataJSON();
      agendas.comando(1,fonte.id,dados,'teste');
      return route.fulfill({json:{ok:true}});
    }
    if(s.startsWith('/api/'))return route.fulfill({json:[]});
    let arquivo=recursos[s];
    if(s.startsWith(base+'css/') || ['js/jaade-agendas.js','js/sidebar.js','js/mobile-viewport.js'].includes(s.slice(base.length))) arquivo=path.join(front,s.slice(base.length));
    if(arquivo && fs.existsSync(arquivo))return route.fulfill({path:arquivo});
    return route.fulfill({body:'',contentType:'application/javascript'});
  });
  await p.goto('http://jaade.test'+html);
  await p.click('button[data-vista=agenda]');
  await p.click('#jt-abas button:last-child');
  await p.waitForSelector('#jt-lista:text("Salve primeiro")');
  repo.salvarConfig(1,fonte.id,{ativo:true,intervaloMinutos:15});
  const atualizar=()=>p.evaluate(()=>carregarJadePa({manterFormulario:true}));
  await p.evaluate(async ()=>{
    Object.defineProperty(document,'activeElement',{configurable:true,get:()=>null});
    try { await carregarJadePa({manterFormulario:true}); }
    finally { delete document.activeElement; }
  });
  assert.equal(await p.locator('.jt-cartao').count(),1);
  await p.click('#jt-novo');
  if(process.env.JAADE_PREVIAS)await p.screenshot({path:path.join(process.env.JAADE_PREVIAS,'jaade-real-cadastro.png')});
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('.jt-cartao').count(),1);
  await p.click('#jt-novo');
  assert.equal(await p.inputValue('#jt-min'),'5');
  await p.selectOption('#jt-processo','ia-service.jaade-radar-abertura');
  assert.equal(await p.inputValue('#jt-min'),'30');
  await p.selectOption('#jt-processo','ia-service.jaade-whatsapp-abertura');
  assert.equal(await p.inputValue('#jt-min'),'15');
  await p.selectOption('#jt-processo','ia-service.jaade-radar-coleta');
  await p.click('[data-min="60"]');
  await p.click('#jt-form button.btn-primary');
  await p.waitForSelector('.jt-cartao:nth-child(2)');
  await p.click('#jt-abas button:first-child');
  await p.evaluate(()=>{const campo=document.getElementById('jade-limite');campo.value='123';campo.dispatchEvent(new Event('input',{bubbles:true}));});
  await p.click('.jt-cartao:first-child');
  assert.equal(await p.locator('#jt-corpo details:not([open])').count(),3);
  assert.equal(historicos,0);
  await p.click('#jt-grupo-historico summary');
  await p.waitForSelector('#jt-historico p:has-text("Concluído")');
  assert.equal(historicos,1);
  await p.click('#jt-corpo details:first-of-type summary');
  await p.click('#jt-corpo details:last-of-type summary');
  await atualizar();
  assert.equal(await p.locator('#jt-corpo details[open]').count(),3);
  assert.equal(await p.locator('#jt-controles button').count(),4);
  assert.ok(await p.isVisible('#jt-contador'));
  await p.click('#jt-corpo [data-acao=editar]');
  const jobs=require('../../../modules/jobs/repositorio');
  jobs.salvarControle('ia-service.jade-pa','1:'+fonte.id,{pausado:true});
  await atualizar();
  assert.match(await p.innerText('#jt-previa'),/Pausado em Jobs/);
  await p.fill('#jt-min','12');
  assert.doesNotMatch(await p.innerText('#jt-previa'),/\d\d:\d\d/);
  jobs.salvarControle('ia-service.jade-pa','1:'+fonte.id,{pausado:false});
  await atualizar();
  assert.match(await p.innerText('#jt-previa'),/Próximas execuções/);
  await p.click('#jt-form button.btn-primary');
  await p.waitForSelector('#jt-dialogo',{state:'hidden'});
  assert.equal(repo.getConfig(1,fonte.id).intervaloMinutos,12);
  assert.equal(await p.inputValue('#jade-limite'),'123');
  await p.evaluate(()=>{
    const campo=document.getElementById('jade-fonte');
    campo.add(new Option('Outra fonte','outra'));
  });
  await p.click('[data-grupo=conexao] .jade-grupo-cab');
  p.once('dialog',d=>d.dismiss());
  await p.selectOption('#jade-fonte','outra');
  assert.equal(await p.inputValue('#jade-fonte'),String(fonte.id));
  assert.equal(await p.inputValue('#jade-limite'),'123');
  await p.click('#jt-abas button:last-child');
  await p.click('#jt-lista [data-acao=pausar][data-i="0"]');
  await p.waitForSelector('#jt-lista [data-acao=retomar][data-i="0"]');
  await p.click('#jt-geral');
  await p.waitForSelector('#jt-geral:text("Retomar")');
  await p.click('#jt-geral');
  await p.waitForSelector('#jt-geral:text("Pausar")');
  assert.equal(repo.getConfig(1,fonte.id).paPausado,true);
  await p.click('#jt-lista [data-acao=retomar][data-i="0"]');
  await p.waitForSelector('#jt-lista [data-acao=pausar][data-i="0"]');
  repo.salvarConfig(1,fonte.id,{modo:'publicar',usuarioSoftexpert:'1',coletarLogs:true,aberturaEmail:true,aberturaWhatsapp:true,
    aberturaModuloPadrao:{nome:'Fiscal',familia:'F'},aberturaModuloPadraoSe:{nome:'Processos',familia:'P'},
    aberturaServicoPadrao:{oid:'srv-p',nome:'Apoio'},aberturaServicoPadraoSe:{oid:'srv-se',nome:'Erro Médio'}});
  for (const t of agendas.painel(1,fonte.id).itens) {
    agendas.comando(1,fonte.id,{acao:'salvar',id:t.id,versao:repo.getConfig(1,fonte.id).agendaVersao,
      minutos:t.id.includes('whatsapp')?5:t.id.endsWith('jade-pa')?15:60,pausada:false},'teste');
  }
  for(const width of [1787,1366,1200,390]){
    await p.setViewportSize({width,height:930});
    await p.mouse.move(width-20,100);
    await p.waitForTimeout(350);
    for(quantidade of [4,5,6,7,8,9,10]){
      await atualizar();
      await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      const info=await p.evaluate(()=>{const c=document.getElementById('jt-relogios');return [c.clientWidth,c.scrollWidth,c.children.length, ...[...c.children].filter(x=>x.scrollWidth>x.clientWidth+1).map(x=>x.innerText)];});
      assert.ok(info[1]<=info[0]+1 && info.length===3,JSON.stringify({width,quantidade,info}));
      if(quantidade===4){
        assert.ok(await p.isHidden('.jade-identidade .head-title'));
        assert.ok(await p.isHidden('.jade-identidade .page-kicker'));
        assert.match(await p.title(), /Jaade IA - Atendimento Inteligente/);
        const marca=await p.locator('.jade-identidade').evaluate(el=>{
          const img=el.querySelector('img.jade-arte');
          return img.naturalWidth>0 && img.width===96 && Math.abs(img.width/img.height-img.naturalWidth/img.naturalHeight)<0.05 && el.scrollWidth<=el.clientWidth+1;
        });
        assert.ok(marca,'Imagem ajustada em '+width);
        if(width===1366) {
          assert.deepEqual(await p.locator('.jt-nome').allTextContents(),['Analisar chamados no SE','Coletar e-mails de erro','Abrir chamado por e-mail','Abrir chamado por WhatsApp']);
          assert.match(await p.innerText('[aria-controls="jt-painel"]'),/Rotinas e horários/);
          assert.match(await p.locator('.jt-cartao').last().getAttribute('title'),/Contingência/);
        }
        const ajuda=await p.locator('.jade-abas .ajuda-tela-botao').boundingBox();
        const relogios=await p.locator('#jt-relogios').boundingBox();
        if(width>=900){
          const arte=await p.locator('.jade-arte').boundingBox();
          assert.ok(Math.abs(arte.y-relogios.y)<2 && Math.abs(arte.x+arte.width-relogios.x)<16,JSON.stringify({arte,relogios}));
        }
        const abas=await p.locator('.jade-abas').boundingBox();
        assert.ok(ajuda.y>=abas.y && Math.abs(ajuda.x+ajuda.width-abas.x-abas.width)<2,'Ajuda à direita das abas');
        if(width===1366){
          assert.ok(relogios.height<=98 && abas.height<50);
          await p.click('.jade-abas .ajuda-tela-botao');
          assert.equal(await p.getAttribute('.jade-abas .ajuda-tela-botao','aria-expanded'),'true');
          await p.keyboard.press('Escape');
        }
      }
      if(width===1787)assert.equal(info[2],quantidade);
      if(width===1200 && quantidade===10){
        assert.equal(info[2],8);
        await p.click('#jt-paginas button:last-child');
        assert.equal(await p.innerText('#jt-paginas strong'),'9 de 10');
        await p.click('#jt-paginas button:first-child');
      }
      if(process.env.JAADE_PREVIAS && [4,10].includes(quantidade))await p.screenshot({path:path.join(process.env.JAADE_PREVIAS,'jaade-real-'+width+'-'+quantidade+'.png')});
    }
  }
  quantidade=4;
  await atualizar();
  for(let i=0;i<4;i++){
    if(i===2) await p.click('#jt-paginas button:last-child');
    await p.click('.jt-cartao[data-i="'+i+'"]');
    assert.equal(await p.locator('#jt-corpo details[open]').count(),0);
    await p.click('#jt-corpo details:first-of-type summary');
    const medidas=await p.locator('#jt-controles button').evaluateAll(bs=>bs.map(b=>[b.offsetWidth,b.offsetHeight,b.offsetTop]));
    assert.equal(medidas.length,4);
    assert.equal(medidas[0][2],medidas[1][2]);
    assert.ok(medidas[2][2]>medidas[0][2]);
    assert.ok(medidas.every(([w,h])=>Math.abs(w-medidas[0][0])<=1 && h===medidas[0][1]));
    assert.ok(await p.locator('#jt-dialogo').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
    await p.keyboard.press('Escape');
  }
  // Falha temporária de um catálogo bloqueia o envio e permite repetir apenas a consulta que falhou.
  await p.route('**/catalogo-softexpert?*',route=>route.fulfill({status:503,json:{error:'Indisponível'}}));
  await p.evaluate(()=>carregarJadePa());
  await p.waitForFunction(()=>!document.querySelector('#jade-catalogo-falha').hidden);
  assert.ok(await p.isDisabled('#btn-jade-salvar'));
  await p.unroute('**/catalogo-softexpert?*');
  await p.evaluate(()=>document.querySelector('#jade-catalogo-falha button').click());
  await p.waitForFunction(()=>!document.querySelector('#btn-jade-salvar').disabled);
  assert.equal(await p.evaluate(()=>document.querySelector('#jade-catalogo-falha').hidden),true);
  const corrida=await p.evaluate(async()=>{
    const apiOriginal=api,fetchOriginal=window.fetch,fonte=document.querySelector('#jade-fonte'),a=fonte.value;
    const retornos=[];
    const aguardar=()=>new Promise(resolve=>retornos.push(resolve));
    const mudar=valor=>{
      fonte.value=valor;
      formularioJade={empresa:empresaIdAtual(),fonte:valor,iniciado:true,pronto:true};
      return Promise.all([carregarSetoresTalkJade(),carregarUsuariosTalkAvisoJade(),carregarGruposAvisoJade(),carregarParametrosWhatsappJaade()]);
    };
    const responder=(i,nome)=>{
      retornos[i]({setor_reserva:nome,pode_alterar:true});
      retornos[i+1]([{nome}]);
      retornos[i+2]([{nome}]);
      retornos[i+3]({ok:true,json:async()=>({parametros:[{chave:'iatalk.jaade.aplicacao',valor:nome}]})});
    };
    const b=new Option('B','outra');
    fonte.add(b);
    try{
      api=aguardar;
      window.fetch=aguardar;
      const primeira=mudar(a),segunda=mudar('outra'),terceira=mudar(a);
      responder(8,'Atual');await terceira;
      responder(4,'B');await segunda;
      responder(0,'Anterior');await primeira;
      return [jadeSetoresTalk.setor_reserva,jadeTalkUsuarios[0].nome,jadeGruposAviso[0].nome,document.querySelector('#jade-wa-aplicacao').value];
    }finally{api=apiOriginal;window.fetch=fetchOriginal;b.remove();}
  });
  assert.deepEqual(corrida,['Atual','Atual','Atual','Atual']);
  // Duas consultas da mesma fonte, com a primeira chegando por último.
  const resultado=await p.evaluate(async()=>{
    const original=api,esperas=[],envios=[];
    const sel=id=>document.getElementById(id);
    try{
      api=async (url,opts)=>{
        if(opts?.method==='PUT'){envios.push(JSON.parse(opts.body));throw new Error('Teste sem gravação');}
        if(url.includes('/catalogo-'))return new Promise(resolve=>esperas.push(resolve));
        return original(url,opts);
      };
      await carregarJadePa();
      const travado=sel('btn-jade-salvar').disabled;
      await salvarJadePa();
      await carregarJadePa();
      const cat=nome=>({modulos:[{nome:'Fiscal',familia:'F',papel:'F'}],
        servicos:[{oid:'srv-p',nome,nivel:'1',sla:'A',horas:4}]});
      for(const ok of esperas.slice(2))ok(cat('Atual'));
      await new Promise(r=>setTimeout(r,20));
      for(const ok of esperas.slice(0,2))ok(cat('Antigo'));
      await new Promise(r=>setTimeout(r,20));
      const serv=sel('jade-abertura-servico-protheus');
      const nome=JSON.parse(serv.value).nome;
      serv.value='';
      await salvarJadePa();
      sel('jade-previa-se').hidden=true;
      await salvarJadePa();
      sel('jade-previa-se').hidden=false;
      return {travado,nome,total:envios.length,limpo:envios[0]?.aberturaServicoPadrao,
        omitido:!Object.keys(envios[1]||{}).some(k=>k.startsWith('abertura'))};
    }finally{api=original;}
  });
  assert.deepEqual(resultado,{travado:true,nome:'Atual',total:2,limpo:null,omitido:true});
  quantidade=0;admin=false;
  await p.evaluate(()=>document.documentElement.dataset.theme='dark');
  await atualizar();
  assert.ok(await p.isHidden('#jt-novo'));
  assert.equal(await p.locator('#jt-lista [data-i="1"]').count(),0);
  falhar=true;
  await atualizar();
  assert.ok(await p.isVisible('#jt-lista:text("Sem comunicação")'));
  assert.equal(await p.locator('.jt-cartao').count(),0);
  assert.deepEqual(erros,[]);
});
