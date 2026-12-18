'use strict';
const {test,beforeEach,afterEach}=require('node:test');
const assert=require('node:assert/strict');
const dbs=require('../backend/database');
const fila=require('../backend/services/jaade-whatsapp-se');
const se=require('../backend/services/softexpert-abertura-service');
const solicitacoes=require('../backend/services/jaade-solicitacoes');
const contatos=require('../backend/services/jaade-talk-contatos');
const clientes=require('../backend/services/radar-clientes-service');
let db,cfg,avisos,aberturas,resposta,origem;
const ler=()=>db.prepare('SELECT * FROM jaade_solicitacoes').get();
const ciclo=()=>fila.ciclo(1,'f',()=>true);
const identidade={status:'verificado',fonte:'f',cliente:'Teste',solicitante:{id:'3',iduser:'mat3',cddepartment:'7',nome:'Ana'}};
async function confirmar(antesDeConfirmar=()=>{}) {
  const ctx={empresa:1,aplicacao:'a',canal:'c',conversa:'cv',contato:'ct',responsavel_versao:1,evento:'x',texto:'Erro em produção'};
  const r={rascunhoVersao:1,dadosConhecidos:{sistema:'TOTVS Protheus',ambiente:'produção',relato:'Erro ao faturar'},respostaTexto:'Resumo',proximoPasso:'apresentar_previa_para_confirmacao'};
  const previa=await solicitacoes.registrar(ctx,identidade,r);
  if (cfg.aberturaWhatsapp) assert.match(previa,/fila para abrir/);
  antesDeConfirmar();
  return solicitacoes.registrar({...ctx,evento:'y',texto:'sim'},identidade,{...r,proximoPasso:'confirmar_registro_local'});
}
beforeEach(t=>{
  process.env.SVC_DATA_CRYPTO_KEY=require('node:crypto').randomBytes(32).toString('hex');
  db=dbs.inicializarDB(':memory:');
  db.prepare("INSERT INTO jaade_talk_responsaveis VALUES(1,'a','c','cv',1,'jaade')").run();
  cfg={ativo:true,modo:'publicar',aberturaWhatsapp:true,aberturaModuloPadrao:{nome:'Fiscal',familia:'F'},intervaloMinutos:10};
  const stub=(mod,k,v)=>t.mock.method(mod,k,()=>v);
  stub(require('../backend/repositories/jade-pa-repository'),'getConfig',cfg);
  stub(require('../backend/repositories/agente-local-repository'),'getFonte',{ativo:true});
  stub(require('../../IAHUB/backend/parametros/store'),'valores',{'iatalk.jaade.atendimento':true});
  stub(contatos,'identificar',identidade);
  stub(contatos,'referencia','ref');
  stub(contatos,'vigente',true);
  stub(clientes,'buscar',[{cduser:'3',iduser:'mat3',cddepartment:'7',solicitante:'Ana',email:'teste@example.org',cliente:'Teste',documento:'123',area:'52'}]);
  stub(clientes,'catalogoProtheus',{modulos:[{...cfg.aberturaModuloPadrao,papel:'F'}]});
  stub(clientes,'servicoPorOid',{oid:'servico',nome:'Serviço',horas:4,sla:'4h',nivel:'1'});
  stub(se,'habilitada',true);
  stub(se,'coordenador','coord');
  origem={existe:true,protocolo:'000123',idprocess:'000123',canal:'IA-WHATSAPP'};
  stub(se,'conferir',origem);
  avisos=[]; aberturas=[]; resposta={sucesso:true,status:202};
  t.mock.method(se,'abrir',async x=>{aberturas.push(x);return {estado:'concluida',protocolo:'000123'};});
  stub(require('../backend/services/iatalk-envio-service'),'criarTransporteJaade',{enviarResposta:async x=>{
    assert.equal(ler().idprocess,'000123');
    avisos.push(x);return resposta;
  }});
});
afterEach(()=>dbs.fecharDB());
test('ligar depois da prévia não autoriza a abertura automática',async()=>{
  cfg.aberturaWhatsapp=false;
  await confirmar(()=>{cfg.aberturaWhatsapp=true;});
  await ciclo();
  assert.equal(ler().integracao,'manual');
  assert.equal(aberturas.length,0);
});
test('fila automática, PA, IDPROCESS antes do aviso e reenvio isolado',async()=>{
  assert.match(await confirmar(),/a cada 10 min/);
  resposta={sucesso:false,status:503};
  await ciclo();
  assert.equal(ler().aviso,'pendente');
  resposta={sucesso:true,status:202};
  await ciclo();await ciclo();
  assert.equal(aberturas.length,1);
  assert.equal(aberturas[0].campos.idslapa,'PA');
  assert.equal(aberturas[0].campos.matrilogado,'mat3');
  assert.equal(aberturas[0].campos.cdusat,'mat3');
  assert.match(aberturas[0].arquivo.conteudo.toString(),/Erro ao faturar/);
  assert.equal(avisos.length,2);
  assert.equal(avisos[0].idempotencyKey,avisos[1].idempotencyKey);
  assert.match(avisos[0].texto,/000123/);
  assert.equal(ler().aviso,'enfileirado');
  assert.equal(solicitacoes.consultar(1,'f',1).chamadoSoftExpert,'000123');
});
test('manual exige prévia da empresa e não importa retroativamente',async()=>{
  cfg.aberturaWhatsapp=false;
  assert.doesNotMatch(await confirmar(),/entrou na fila/);
  cfg.aberturaWhatsapp=true;await ciclo();
  assert.equal(aberturas.length,0);
  await assert.rejects(fila.previa(2,'f',1));
  await assert.rejects(fila.executar(1,'f',1,{confirmar:true,assinatura:'velha'}));
  const p=await fila.previa(1,'f',1);
  const abrir=()=>fila.executar(1,'f',1,{confirmar:true,assinatura:p.assinatura});
  await Promise.allSettled([abrir(),abrir()]);
  assert.equal(aberturas.length,1);
  assert.equal(avisos.length,1);
});
test('IDPROCESS divergente exige conferência e não gera aviso ou nova abertura',async()=>{
  await confirmar();origem.idprocess='outro';await ciclo();await ciclo();
  assert.equal(ler().integracao,'revisar');
  assert.equal(ler().idprocess,null);
  assert.equal(avisos.length,0);assert.equal(aberturas.length,1);
});
test('em simulação e sem posse do ciclo não abre. Troca para humano bloqueia o aviso',async()=>{
  await confirmar();cfg.modo='simulacao';await ciclo();cfg.modo='publicar';
  await fila.ciclo(1,'f',()=>false);assert.equal(aberturas.length,0);
  db.exec("UPDATE jaade_talk_responsaveis SET dono='humano',versao=2");
  await ciclo();assert.equal(ler().aviso,'revisar');assert.equal(avisos.length,0);
});
