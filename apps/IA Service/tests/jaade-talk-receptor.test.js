'use strict';
const {test,beforeEach,afterEach}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const express=require('express');
const banco=require('../backend/database');
const parametros=require('../../IAHUB/backend/parametros/store');
const {gerarSegredo,assinar}=require('../../IA Talk/backend/lib/assinatura');
const fila=require('../backend/services/jaade-talk-fila');
const contatos=require('../backend/services/jaade-talk-contatos');
const agente=require('../backend/services/agente-local-service');
const fontes=require('../backend/repositories/agente-local-repository');
const correio=require('../backend/services/radar-email-service');
let db,url,server,p,ctx,codigo,usuario;
const cv={id:'cv_1',canal:'cn_demo',situacao:'aberta'};
const troca=(v,ativo=true)=>({id:'evt_t'+v,tipo:'conversa.responsavel_alterado',em:'2026-01-01T00:00:00Z',
  dados:{conversa:cv,responsavel_versao:v,com_esta_aplicacao:ativo,
    responsavel:ativo?{tipo:'automacao',aplicacao_id:'app_teste'}:{tipo:'pessoa'}}});
const msg=(v=1)=>({id:'evt_m'+v,tipo:'mensagem.recebida',em:'2026-01-01T00:00:01Z',
  dados:{conversa:{...cv,responsavel_versao:v},contato:{id:'ct_1',telefone:'5592999999999'},
    mensagem:{id:'msg_1',tipo:'texto',texto:'Relato sigiloso'}}});
async function post(ev,op={}) {
  const corpo=JSON.stringify(ev,null,2), timestamp=Math.floor(Date.now()/1000)+(op.delta||0);
  const assinatura=assinar({segredo:p['iatalk.jaade.segredo'],timestamp,corpo});
  return (await fetch(url+(op.empresa||1),{method:'POST',headers:{'Content-Type':'application/json',
    'X-Talk-Assinatura':assinatura,'X-Talk-Timestamp':String(timestamp),'X-Talk-Evento-Id':op.id||ev.id},
    body:corpo+(op.alterar?' ':'')})).status;
}
beforeEach(async t=>{
  process.env.SVC_DATA_CRYPTO_KEY=crypto.randomBytes(32).toString('hex');
  db=banco.inicializarDB(':memory:');
  const fonte=fontes.criarFonte(1,{connectionKey:'se',nome:'SE',sistemaOrigem:'softexpert',adapter:'softexpert-sqlserver',ativo:true}).id;
  ctx={empresa:1,fonte,canal:cv.canal,aplicacao:'app_teste',contato:'ct_1',telefone:'5592999999999'};
  p={'iatalk.jaade.ativo':true,'iatalk.jaade.segredo':gerarSegredo(),'iatalk.envio.canal':cv.canal,'iatalk.jaade.aplicacao':ctx.aplicacao};
  t.mock.method(parametros,'valores',e=>e===1?p:{});
  usuario={CDUSER:3,IDUSER:'id3',NMUSER:'Pessoa',CDDEPARTMENT:4,DSUSEREMAIL:'pessoa@example.org'};
  t.mock.method(agente,'executarSelectNaFonte',async(e,f,{params})=>{
    assert.equal(e,1); assert.equal(f,fonte);
    return usuario && (params.email===usuario.DSUSEREMAIL || params.termo==='3')?[usuario]:[];
  });
  codigo=null;
  t.mock.method(correio,'enviarCodigo',async(e,f,email,c)=>{assert.equal(email,'pessoa@example.org');codigo=c;});
  const app=express();
  require('../backend/routes/jaade-talk-webhook')(app);
  app.use((req,res,next)=>{
    req.svcEmpresaId=Number(req.get('x-empresa-teste')||1);
    req.session={role:req.get('x-perfil-teste')};
    next();
  });
  require('../backend/routes/radar-email-routes')(app);
  await new Promise(r=>{server=app.listen(0,'127.0.0.1',r);});
  url='http://127.0.0.1:'+server.address().port+'/api/ia-service/jaade/talk/';
});
afterEach(()=>{server.close();banco.fecharDB();});

function configurarFonte(fonte) {
  db.prepare("INSERT INTO radar_email_config (empresa_id,fonte_id,dados,segredo,versao) VALUES (1,?,'{}','teste',1)").run(fonte);
}

test('F04 matrícula inicial mantém zeros e tratamento de credenciais é estável',()=>{
  const {camposIniciais,protegerRelato}=require('../backend/services/jaade-solicitacoes');
  assert.deepEqual(camposIniciais({id:'78',iduser:'00045'}),{MATRILOGADO:'00045',CDUSAT:'00045'});
  assert.equal(camposIniciais({id:'78'}),null);
  const limpo=protegerRelato('NF 987654 teste@example.invalid código 543210 senha: S3nh@Ficticia!');
  assert.equal(protegerRelato(limpo),limpo);
  assert.match(limpo,/NF 987654/);
  assert.doesNotMatch(limpo,/example|543210|Ficticia/);
});

test('F04 local vincula versão e empresa, impede duplicidade, conteúdo alterado e troca de dono',async()=>{
  const {registrar,consultar}=require('../backend/services/jaade-solicitacoes');
  await post(troca(1));
  await contatos.solicitar(ctx,usuario.DSUSEREMAIL);
  const id=await contatos.identificar(ctx,codigo);
  const entrada={...ctx,conversa:cv.id,responsavel_versao:1,evento:'msg_inicio',texto:'Erro no pedido'};
  const previa={rascunhoVersao:1,dadosConhecidos:{relato:entrada.texto,sistema:'Protheus',ambiente:'Produção'},
    proximoPasso:'apresentar_previa_para_confirmacao',respostaTexto:'Confirma?'};
  await registrar(entrada,id,previa);
  const sim={...entrada,evento:'msg_sim',texto:'Sim'};
  const conf={...previa,proximoPasso:'confirmar_registro_local'};
  await registrar(sim,id,{...conf,rascunhoVersao:2});
  await registrar(sim,id,{...conf,dadosConhecidos:{...conf.dadosConhecidos,relato:'Alterado'}});
  assert.equal(consultar(1,ctx.fonte)[0].protocolo,null);
  const [x,y]=await Promise.all([registrar(sim,id,conf),registrar(sim,id,conf)]);
  assert.equal(x,y);
  assert.match(x,/JA-00000001/);
  assert.equal(consultar(1,ctx.fonte).length,1);
  assert.equal(consultar(1,ctx.fonte,1).historico.length,2);
  assert.equal(consultar(2,ctx.fonte,1),null);
  assert.equal(consultar(1,'outra',1),null);
  assert.ok(!db.prepare('SELECT conteudo FROM jaade_solicitacoes').get().conteudo.includes(entrada.texto));
  const api=new URL('/api/ia-service/base-historica/radar-email/'+ctx.fonte+'/solicitacoes-whatsapp',url);
  const headers={'x-perfil-teste':'admin'};
  assert.equal((await fetch(api)).status,403);
  assert.equal((await fetch(api,{headers:{...headers,'x-empresa-teste':'2'}})).status,404);
  const lista=await fetch(api,{headers});
  assert.equal(lista.headers.get('cache-control'),'no-store');
  assert.equal((await lista.json())[0].historico,undefined);
  assert.equal((await (await fetch(api+'/1',{headers})).json()).historico.length,2);
  await post(troca(2,false));
  await assert.rejects(registrar({...entrada,evento:'outro'},id,previa),/Responsável/);
});

test('F02 e F04 com o orquestrador integrado ou indicado para ensaio local',
  {skip:!process.env.JAADE_MODULO_TESTE && !require('node:fs').existsSync(require('node:path').join(__dirname,'../backend/services/jaade-conversa/index.js'))},async()=>{
    const {OrquestradorJaade}=require(process.env.JAADE_MODULO_TESTE||'../backend/services/jaade-conversa');
    const {consultar}=require('../backend/services/jaade-solicitacoes');
    configurarFonte(ctx.fonte);
    const respostas=[];
    const iniciar=(entregue=true)=>require('../backend/services/jaade-talk-consumidor').criarConsumidor({OrquestradorJaade,registroLocal:true,
      entregar:async x=>{respostas.push(x.texto);return entregue;},registrarDecisao:async()=>true});
    let c=iniciar();
    await post(troca(1));
    await c.processarProximo(1);
    for (const texto of ['Estou com erro no faturamento do Protheus em produção NF 987654 código 543210',usuario.DSUSEREMAIL,()=>codigo,'não','sim','sim v1']) {
      // 'não' responde a pergunta do anexo (B2: só então o resumo aparece); reinício antes de cada passo.
      if (texto==='não' || texto==='sim' || texto==='sim v1') c=iniciar();
      const e=msg();e.id='evt_etapa'+respostas.length;
      e.em=texto==='sim'?'2001-01-01T00:00:00.000Z':new Date().toISOString();
      e.dados.mensagem.texto=typeof texto==='function'?String(texto()):texto;
      assert.equal(await post(e),202);
      assert.equal(await c.processarProximo(1),true);
      if (texto==='sim') assert.equal(consultar(1,ctx.fonte,1).estado,'rascunho');
    }
    assert.match(respostas.at(-1),/Protocolo local JA-/);
    const r=consultar(1,ctx.fonte,1);
    assert.equal(r.estado,'confirmada');
    assert.match(r.dados.relato,/faturamento/);
    assert.match(r.dados.relato,/NF 987654/);
    assert.doesNotMatch(JSON.stringify(r),/543210/);
    assert.deepEqual(r.previaAbertura,{MATRILOGADO:'id3',CDUSAT:'id3'});
    assert.ok(!JSON.stringify(r).includes(usuario.DSUSEREMAIL));
    assert.ok(!r.historico.some(h=>h.texto===String(codigo)));
    // B5: o segundo chamado na mesma sessão pergunta o anexo de novo (não herda a etapa do primeiro).
    for (const texto of ['Erro no estoque do Protheus em produção','não','sim']) {
      const e=msg();e.id='evt_nova'+respostas.length;e.em=new Date().toISOString();e.dados.mensagem.texto=texto;
      await post(e);
      const falha=texto==='sim';
      assert.equal(await iniciar(!falha).processarProximo(1),!falha);
      if (falha) {
        const recibo=respostas.at(-1);
        db.prepare("UPDATE jaade_talk_eventos SET prazo=0 WHERE estado='pendente'").run();
        assert.equal(await iniciar().processarProximo(1),true);
        assert.equal(respostas.at(-1),recibo);
        assert.equal(consultar(1,ctx.fonte).length,2);
      }
    }
    assert.match(respostas.at(-1),/JA-00000002/);
    assert.match(consultar(1,ctx.fonte,2).dados.relato,/estoque/);
    const novo=msg();novo.id='evt_expirar';novo.em=new Date().toISOString();
    novo.dados.mensagem.texto='Erro no Protheus em produção';
    await post(novo);
    assert.equal(await iniciar().processarProximo(1),true);
    const {encryptSecret,decryptSecret}=require('../backend/services/crypto-envelope');
    const salvo=JSON.parse(decryptSecret(db.prepare('SELECT conteudo FROM jaade_solicitacoes WHERE id=3').get().conteudo));
    const gravar=()=>db.prepare('UPDATE jaade_solicitacoes SET conteudo=? WHERE id=3').run(encryptSecret(JSON.stringify(salvo)));
    const recuperar=()=>require('../backend/services/jaade-solicitacoes').recuperar(
      {...ctx,conversa:cv.id,responsavel_versao:1,evento:'outro'}, {fonte:ctx.fonte,solicitante:salvo.solicitante});
    for (const [campo,v] of [['fonte',null],['aplicacao',null],['versaoSchema',2],['responsavelVersao',4]]) {
      const original=salvo.snapshot[campo];
      salvo.snapshot[campo]=v;gravar();
      assert.throws(recuperar,/incompatível/);
      salvo.snapshot[campo]=original;
    }
    salvo.snapshot.rascunho.expiraEmMs=Date.now()-1000;gravar();
    assert.equal(recuperar().expirado,true);
    assert.equal(consultar(1,ctx.fonte,3).estado,'expirada');
  });

test('F02 preserva relato, separa verificação e revalida antes de repetir resposta',async()=>{
  configurarFonte(ctx.fonte);
  const entradas=[],saidas=[];
  class OrquestradorJaade {
    constructor({adaptadores}) {this.id=adaptadores.identificarContato;}
    async processarMensagem(x) {
      entradas.push([x,await this.id()]);
      return {respostaTexto:'Resumo'};
    }
  }
  const consumidor=require('../backend/services/jaade-talk-consumidor').criarConsumidor({
    OrquestradorJaade,registrarDecisao:async()=>true,
    entregar:async x=>{saidas.push(x);return x.texto!=='Resumo';}
  });
  await post(troca(1));
  assert.equal(await consumidor.processarProximo(1),true);
  async function enviar(n,texto) {
    const e=msg(); e.id='evt_cliente'+n;e.dados.mensagem.texto=texto;
    assert.equal(await post(e),202);
    return consumidor.processarProximo(1);
  }
  assert.equal(await enviar(1,'Erro ao faturar'),true);
  assert.equal(await enviar(2,usuario.DSUSEREMAIL),true);
  assert.ok(codigo);
  assert.equal(await enviar(3,String(codigo)),false);
  assert.equal(entradas.length,1);
  assert.equal(entradas[0][0].texto,'Erro ao faturar');
  assert.equal(entradas[0][0].telefone,undefined);
  assert.equal(entradas[0][1].solicitante.id,'3');
  assert.equal(contatos.revogar(ctx),true);
  db.prepare("UPDATE jaade_talk_eventos SET prazo=0 WHERE estado='pendente'").run();
  assert.equal(await consumidor.processarProximo(1),true);
  assert.equal(saidas.length,3);
});

test('F02 não escolhe uma fonte arbitrária quando o e-mail existe em duas',async()=>{
  configurarFonte(ctx.fonte);
  configurarFonte(fontes.criarFonte(1,{connectionKey:'se2',nome:'SE 2',sistemaOrigem:'softexpert',adapter:'softexpert-sqlserver',ativo:true}).id);
  agente.executarSelectNaFonte.mock.mockImplementation(async()=>[usuario]);
  const r=await contatos.resolver({...ctx,texto:usuario.DSUSEREMAIL});
  assert.equal(r.status,'codigo_solicitado');
  assert.equal(codigo,null);
  usuario.NMDEPARTMENT='Cliente Piloto';
  agente.executarSelectNaFonte.mock.mockImplementation(async(e,f,{params,sql})=>{
    assert.equal(e,1);
    if (params.termo) return [usuario];
    assert.ok(sql.includes('d.NMDEPARTMENT=@cliente'));
    assert.ok(!sql.includes('Cliente Piloto'));
    return f===ctx.fonte && params.cliente===usuario.NMDEPARTMENT?[usuario]:[];
  });
  const selecionar=nome=>contatos.resolver({...ctx,texto:usuario.DSUSEREMAIL+' | '+nome});
  assert.deepEqual(await selecionar('Inexistente'),r);
  assert.equal(codigo,null);
  assert.deepEqual(await selecionar('Cliente Piloto'),r);
  assert.ok(codigo);
  assert.equal((await contatos.identificar(ctx)).status,'verificacao_necessaria');
  const valido=await contatos.resolver({...ctx,texto:String(codigo)});
  assert.equal(valido.status,'verificado');
  assert.equal(valido.fonte,ctx.fonte);
  assert.equal(valido.cliente,'Cliente Piloto');
});

test('F06 chave HTTP estável por intenção, escopo obrigatório e conflito preservado',async t=>{
  const chamadas=[];
  p['iatalk.envio.token']='teste-local';
  t.mock.method(global,'fetch',async(url,opts)=>{
    chamadas.push(opts);
    return chamadas.length===1 ? Response.json({resultado:'aguardando'},{status:202}) :
      Response.json({erro:{codigo:'idempotencia_conflito'}},{status:409});
  });
  const x={...ctx,conversa:cv.id,responsavel_versao:1,setor:'st_1',motivo:'Suporte',idempotencyKey:'trf:'+ 'a'.repeat(145)};
  const tr=require('../backend/services/iatalk-envio-service').criarTransporteJaade(x);
  assert.equal((await tr.transferirHumano(x)).status,202);
  assert.equal((await tr.transferirHumano({...x,motivo:'Outro'})).erro,'idempotencia_conflito');
  assert.equal((await tr.transferirHumano({...x,empresa:2})).sucesso,false);
  assert.equal((await tr.transferirHumano({...x,idempotencyKey:null})).sucesso,false);
  assert.equal(chamadas.length,2);
  const chave=chamadas[0].headers['Idempotency-Key'];
  assert.match(chave,/^[a-zA-Z0-9_-]{8,128}$/);
  assert.equal(chamadas[1].headers['Idempotency-Key'],chave);
});

test('C4 valida bytes, data da assinatura, ID, empresa, canal e ativação',async()=>{
  for(const delta of [-302,302]) assert.equal(await post(troca(1),{delta}),401);
  assert.equal(await post(troca(1),{alterar:true}),401);
  assert.equal(await post(troca(1),{id:'trocado'}),400);
  assert.equal(await post(troca(1),{empresa:2}),404);
  p['iatalk.envio.canal']='cn_outro';
  assert.equal(await post(troca(1)),403);
  p['iatalk.jaade.ativo']=false;
  assert.equal(await post(troca(1)),404);
  assert.equal(db.prepare('SELECT count(*) n FROM jaade_talk_eventos').get().n,0);
});
test('C4 assina novamente o evento antigo, deduplica e entrega na ordem sem dados abertos no banco',async()=>{
  assert.equal(await post(troca(1)),202);
  assert.deepEqual((await Promise.all([post(msg()),post(msg())])).sort(),[202,204]);
  assert.equal(await post({...msg(),em:'2026-02-01T00:00:00Z'}),409);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM jaade_talk_eventos').all()),/sigiloso|5592999999999/);
  const recebidos=[];
  const executar=async(tipo,x,tel)=>{recebidos.push([tipo,x,tel]);return true;};
  assert.equal(await fila.processarProximo(2,executar),false);
  const resultados=await Promise.all([fila.processarProximo(1,executar),fila.processarProximo(1,executar)]);
  assert.deepEqual(resultados,[true,false]);
  assert.equal(await fila.processarProximo(1,executar),true);
  assert.deepEqual(recebidos.map(r=>r[0]),[troca(1).tipo,msg().tipo]);
  assert.equal(recebidos[1][1].donoCanal,'talk');
  assert.equal(recebidos[1][2],ctx.telefone);
  assert.equal(db.prepare('SELECT count(envelope) n FROM jaade_talk_eventos').get().n,0);
});
test('consultor ligado e atendimento desligado (23/12): o executor processa só o consultor; mensagem de cliente fica guardada',async()=>{
  p['iatalk.jaade.abertura_consultor']=true;
  assert.equal(await post(troca(1)),202);
  assert.equal(await post(msg()),202);
  const consultor={id:'evt_c1',tipo:'consultor.chamado',em:new Date().toISOString(),
    dados:{canal:p['iatalk.envio.canal'],consultor:{id:'u_cons',nome:'Carlos',telefone:'5565988887777'},mensagem:{texto:'/chamado'}}};
  assert.equal(await post(consultor),202);
  const recebidos=[];
  const executar=async(tipo)=>{recebidos.push(tipo);return true;};
  while(await fila.processarProximo(1,executar,{soConsultor:true})) {}
  assert.deepEqual(recebidos,['consultor.chamado'],'só o evento do consultor');
  assert.equal(db.prepare("SELECT count(*) n FROM jaade_talk_eventos WHERE estado='pendente'").get().n,2,'mensagens de cliente seguem guardadas');
  // Com o atendimento a clientes ligado (sem o filtro), as guardadas são processadas como sempre.
  while(await fila.processarProximo(1,executar)) {}
  assert.deepEqual(recebidos,['consultor.chamado',troca(1).tipo,msg().tipo]);
});
test('C4 não responde sem atribuição ou após aceite humano, mesmo com evento atrasado',async()=>{
  for(const ev of [msg(0),troca(1),msg(),troca(3,false),troca(2),msg(2)]) assert.equal(await post(ev),202);
  const recebidos=[];
  while(await fila.processarProximo(1,async(t,x)=>{recebidos.push(x.responsavel);return true;})) {}
  assert.deepEqual(recebidos,['humano']);
});
test('C4 preserva falha temporária e não ultrapassa a conversa pendente',async()=>{
  await post(troca(1));await post(msg());
  assert.equal(await fila.processarProximo(1,async()=>{throw Error('simulada');}),false);
  assert.equal(await fila.processarProximo(1,async()=>true),false);
  db.prepare('UPDATE jaade_talk_eventos SET prazo=0').run();
  assert.equal(await fila.processarProximo(1,async()=>true),true);
});
test('F06 recebe decisões uma única vez sem reativar o diálogo',async()=>{
  const itens=[];
  for(const situacao of ['aceita','recusada','expirada','cancelada']){
    const ev={id:'evt_'+situacao,em:new Date().toISOString(),tipo:'transferencia.'+situacao,
      dados:{conversa:{...cv,responsavel_versao:4},na_fila:false,
        transferencia:{id:'trf_'+situacao,situacao,conversa:cv.id}}};
    assert.equal(await post(ev),202);
    assert.equal(await post(ev),204);
    assert.equal(await fila.processarProximo(1,async(t,x)=>{itens.push(x);return true;}),true);
    ev.dados.transferencia.conversa='cv_outra';
    assert.equal(await post(ev),400);
  }
  assert.equal(itens.length,4);
  assert.ok(itens.every(x=>!x.com_esta_aplicacao && x.reconciliacaoPendente));
});
// A identificação verificada fica em cache por 5 min (desempenho, commit 2dffca77): mudança de departamento ou
// remoção do usuário no SoftExpert vale quando o cache vence; revogar limpa na hora. O relógio é avançado para provar isso.
const vencerCacheIdentificacao=t=>t.mock.timers.tick(5*60000+1);
test('contato exige e-mail cadastrado e código único, revalida departamento e revogação',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  await contatos.solicitar(ctx,'outra@example.org');assert.equal(codigo,null);
  await contatos.solicitar(ctx,'Pessoa@example.org');assert.match(codigo,/^\d{6}$/);
  assert.equal((await contatos.identificar(ctx,codigo)).status,'verificado');
  assert.equal((await contatos.identificar(ctx,codigo)).status,'verificacao_necessaria');
  assert.equal((await contatos.identificar(ctx)).solicitante.id,'3');
  usuario.CDDEPARTMENT=5;
  vencerCacheIdentificacao(t);
  assert.equal((await contatos.identificar(ctx)).status,'verificacao_necessaria');
  usuario.CDDEPARTMENT=4;
  assert.equal(contatos.revogar(ctx),true);
  assert.equal((await contatos.identificar(ctx)).status,'verificacao_necessaria');
});
test('contato rejeita outro canal, empresa, telefone, contato, fonte e LID',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  await contatos.solicitar(ctx,usuario.DSUSEREMAIL);
  for(const patch of [{empresa:2},{fonte:'outra'},{canal:'cn_outra'},{aplicacao:'app_outra'},{telefone:'5592999999998'},{telefone:'23@lid'},{contato:'ct_2'}]){
    assert.equal((await contatos.identificar({...ctx,...patch},codigo)).status,'verificacao_necessaria');
  }
  assert.equal((await contatos.identificar(ctx,codigo)).status,'verificado');
  usuario=null;vencerCacheIdentificacao(t);assert.equal((await contatos.identificar(ctx)).status,'verificacao_necessaria');
});
test('contato limita reenvio, tentativas e validade do código',async()=>{
  await contatos.solicitar(ctx,usuario.DSUSEREMAIL);
  await contatos.solicitar(ctx,usuario.DSUSEREMAIL);
  assert.equal(correio.enviarCodigo.mock.callCount(),1);
  for(let n=0;n<5;n++) await contatos.identificar(ctx,'000000');
  assert.equal((await contatos.identificar(ctx,codigo)).status,'verificacao_necessaria');
  db.prepare('UPDATE jaade_talk_contatos SET tentativas=0,expira=0').run();
  assert.equal((await contatos.identificar(ctx,codigo)).status,'verificacao_necessaria');
});
