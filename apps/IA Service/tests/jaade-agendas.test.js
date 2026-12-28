'use strict';
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const banco = require('../backend/database');
const arquivo = path.join(os.tmpdir(), 'jaade-agendas-' + require('node:crypto').randomUUID() + '.db');
banco.inicializarDB(arquivo);
const jobsDb = require('../../../modules/jobs/database');
jobsDb.inicializarDB(':memory:');
const jobs = require('../../../modules/jobs/repositorio');
const repo = require('../backend/repositories/jade-pa-repository');
const fontes = require('../backend/repositories/agente-local-repository');
const aux = require('../backend/services/jaade-auxiliares');
const agendas = require('../backend/services/jaade-agendas');
const pa = require('../backend/jobs/jade-pa-job');
const [coleta, email, whats] = aux.TAREFAS;
const minuto = 60000;
const criar = (e, nome) => fontes.criarFonte(e, { connectionKey: 'se-' + nome, nome, sistemaOrigem: 'softexpert', adapter: 'softexpert-sqlserver', ativo: true }).id;
const f = criar(1, 'A'), outra = criar(1, 'B'), externa = criar(2, 'C');
let inicio;
const config = () => repo.getConfig(1, f);
const estado = id => agendas.agenda(config(), id);
const agir = (acao, id, tempo = 0, dados = {}) => agendas.comando(1, f,
  { acao, id, versao: config().agendaVersao, ...dados }, 'teste', inicio + tempo * minuto);
const salvar = (id, minutos, tempo = 0) => agir('salvar', id, tempo, { minutos, pausada: false });
const vencimento = id => (Date.parse(estado(id).proxima) - inicio) / minuto;

beforeEach(() => {
  banco.getDB().exec('DELETE FROM jaade_agendas; DELETE FROM jade_pa_config; DELETE FROM jaade_agenda_eventos');
  jobsDb.getDB().exec('DELETE FROM jobs_execucoes; DELETE FROM jobs_controle; DELETE FROM jobs_pedidos; DELETE FROM jobs_concessoes; DELETE FROM jobs_servico; DELETE FROM jobs_config');
  repo.salvarConfig(1, f, { ativo: true, modo: 'publicar', usuarioSoftexpert: '1', coletarLogs: true,
    aberturaEmail: true, aberturaWhatsapp: true, intervaloMinutos: 15,
    aberturaModuloPadrao: { nome: 'Fiscal', familia: 'F' }, aberturaModuloPadraoSe: { nome: 'Processos', familia: 'P' },
    aberturaServicoPadrao: { oid: 'srv-p', nome: 'Apoio' }, aberturaServicoPadraoSe: { oid: 'srv-se', nome: 'Erro Médio' } });
  inicio = Date.parse(config().proximoCicloEm) - 15 * minuto;
});
after(() => banco.fecharDB());

test('migração reaplicável, preserva legado e separa alterações do PA', () => {
  const migracao = require('../backend/database/migrations').find(m => m.version === 131);
  banco.getDB().exec('UPDATE jade_pa_config SET intervalo_aux_original=NULL');
  migracao.run(banco.getDB());
  const original = config().proximoCicloEm;
  migracao.run(banco.getDB());
  assert.equal(config().proximoCicloEm, original);
  repo.salvarConfig(1, f, { intervaloMinutos: 25 });
  assert.equal(estado(coleta.id).minutos, 15);
  assert.equal(estado(pa.id).minutos, 25);
  assert.equal(estado(coleta.id).proxima, null);
  assert.equal(agendas.historico(1, f, pa.id).length, 0);
});

test('v132 preserva relógios já personalizados na v131 e aceita reaplicação', () => {
  const db = new (require('better-sqlite3'))(':memory:');
  try {
    db.exec('CREATE TABLE jade_pa_config (empresa_id INTEGER, fonte_id TEXT, intervalo_minutos INTEGER, PRIMARY KEY(empresa_id,fonte_id))');
    db.exec("INSERT INTO jade_pa_config VALUES (1,'fonte',15)");
    const migracoes = require('../backend/database/migrations');
    migracoes.find(m => m.version === 131).run(db);
    db.prepare("INSERT INTO jaade_agendas VALUES (1,'fonte',?,60,NULL,1,30000)").run(coleta.id);
    const anterior = db.prepare('SELECT * FROM jaade_agendas').get();
    const m = migracoes.find(m => m.version === 132);
    m.run(db);
    m.run(db);
    assert.deepEqual(db.prepare('SELECT * FROM jaade_agendas').get(), {...anterior, execucao_agendada_id:null});
  } finally { db.close(); }
});

test('site com coleta de 60 minutos falhando respeita a espera sorteada pelo supervisor', async t => {
  const radar = require('../backend/services/radar-log-service');
  t.mock.method(radar,'configuracao',()=>({}));
  t.mock.method(radar,'coletar',async()=>{throw new Error('IMAP indisponível');});
  const anterior = aux._test.usarFilho(aux._test.filhoNoProcesso);
  t.after(()=>aux._test.usarFilho(anterior));
  salvar(coleta.id,60,-61);
  const r = await aux.executarNoSite(coleta,1,f);
  assert.equal(r.resultado,'erro');
  const alvo = Date.parse(jobsDb.getDB().prepare('SELECT aguardar_ate FROM jobs_concessoes WHERE execucao_id=?').get(r.execId).aguardar_ate);
  const espera = alvo - Date.parse(jobs.getExecucao(r.execId).fim);
  assert.ok(espera>=24000 && espera<=36000);
  assert.equal(Date.parse(estado(coleta.id).proxima),alvo);
  assert.equal(aux.listarInstancias(coleta,new Date(alvo-1))[0].devida,false);
  assert.equal(aux.listarInstancias(coleta,new Date(alvo))[0].devida,true);
});

for (const motivo of ['erro','timeout','cedeu_vaga','tela','edicao']) {
  test('agenda de 60 minutos após '+motivo, () => {
    const id = coleta.id, instancia = aux.instanciaDe(1,f);
    salvar(id,60);
    const iniciar = agora => {
      const ficha = jobs.tomarConcessao(id,instancia,'teste',{duracaoMs:minuto,agora});
      assert.ok(ficha);
      const execId = jobs.abrirExecucao({jobId:id,instancia,origem:'agendado',ficha,dono:'teste',empresaId:1,agora});
      assert.ok(agendas.iniciarAuxiliar(1,f,id,+agora,execId));
      return {ficha,execId};
    };
    const {ficha,execId} = iniciar(new Date(inicio+60*minuto));
    if (motivo==='edicao') salvar(id,20,60);
    if (motivo==='erro') salvar(id,60,60);
    const falhou = !['cedeu_vaga','tela'].includes(motivo);
    const resultado = falhou ? (motivo==='timeout'?'timeout':'erro') : 'interrompido';
    const agora = new Date(inicio+60*minuto+5000);
    jobs.fecharExecucao(execId,{resultado,agora,resumo:{motivoEncerramento:motivo}});
    jobs.devolverConcessao(id,instancia,ficha,{falhou,esperaMs:30000,agora});
    if (motivo==='edicao') return assert.equal(vencimento(id),80);
    if (motivo==='tela') return assert.equal(vencimento(id),120);
    const alvo = +agora+(falhou?30000:0);
    assert.equal(Date.parse(agendas.painel(1,f).itens.find(i=>i.id===id).proxima),alvo);
    assert.equal(aux.listarInstancias(coleta,new Date(alvo))[0].devida,true);
    if (falhou) assert.equal(agendas.iniciarAuxiliar(1,f,id,alvo-1),false);
    const nova = iniciar(new Date(alvo));
    jobs.fecharExecucao(nova.execId,{resultado:'ok',agora:new Date(alvo+1000)});
    jobs.devolverConcessao(id,instancia,nova.ficha,{falhou:false,agora:new Date(alvo+1000)});
    assert.equal(vencimento(id),120);
  });
}

test('uma hora de ciclos pelo catálogo real, sem navegador ou rede', () => {
  const totais = [0,0,0,0];
  const processos = [pa,coleta,email,whats];
  processos.forEach((t,i) => salvar(t.id,[15,60,60,5][i]));
  for (let m=1; m<=60; m++) {
    const agora = new Date(inicio + m * minuto);
    if (pa.instancias(agora)[0].devida) {
      totais[0]++;
      assert.ok(repo.tentarTravarCiclo(1,f,{agora,travaMs:minuto,dono:'relogio'}));
      assert.ok(repo.liberarCiclo(1,f,{},{agora:+agora,dono:'relogio'}));
    }
    for (const [i,t] of aux.TAREFAS.entries()) {
      if (aux.listarInstancias(t,agora)[0].devida) {
        assert.ok(agendas.iniciarAuxiliar(1,f,t.id,+agora));
        assert.equal(agendas.iniciarAuxiliar(1,f,t.id,+agora),false);
        totais[i+1]++;
      }
    }
  }
  assert.deepEqual(totais,[4,1,1,12]);
  assert.ok(agendas.iniciarAuxiliar(1,f,whats.id,inicio+94*minuto));
  assert.equal(vencimento(whats.id),95);
});

test('pausa do PA, pausa geral sobreposta e reabertura do banco preservam saldos', async () => {
  const { Supervisor } = require('../../../modules/jobs/supervisor');
  const def = require('../backend/jobs/jaade-auxiliares-job')[0];
  const catalogo = require('../../../modules/jobs/catalogo').montar([pa,def]);
  const supervisor = new Supervisor({ catalogo, repo:jobs, modoServico:()=>true,
    iniciarFilho:()=>assert.fail('Este teste só consulta a reserva de capacidade') });
  const cabe = () => supervisor._respeitaReserva(def,new Date(inicio),{max:1,pausado:()=>false});
  salvar(coleta.id,30);
  assert.equal(await cabe(),false);
  agir('pausar',pa.id,3);
  assert.equal(await cabe(),true);
  assert.deepEqual(pa.instancias(new Date(inicio+3*minuto)),[]);
  assert.equal(repo.tentarTravarCiclo(1,f,{travaMs:1000,forcar:true}),false);
  assert.ok(aux.listarInstancias(coleta,new Date(inicio+31*minuto))[0].devida);
  agir('pausarAgenda',null,5);
  assert.equal(aux.listarInstancias(coleta).length,0);
  banco.fecharDB();
  banco.inicializarDB(arquivo);
  assert.equal(estado(pa.id).saldo,12*minuto);
  agir('retomarAgenda',null,20);
  assert.equal(vencimento(coleta.id),45);
  assert.ok(config().paPausado);
  agir('retomar',pa.id,22);
  assert.equal(await cabe(),false);
  assert.equal(pa.instancias(new Date(inicio+22*minuto))[0].instancia,'1:'+f);
  assert.equal(vencimento(pa.id),34);
  assert.equal(estado(pa.id).saldo,null);
});

test('editar durante um ciclo do PA protege a nova agenda de conclusão antiga', () => {
  assert.ok(repo.tentarTravarCiclo(1,f,{travaMs:60000,forcar:true,dono:'A'}));
  assert.throws(()=>agir('reiniciar',pa.id),/reiniciar/);
  salvar(pa.id,45,2);
  assert.ok(repo.liberarCiclo(1,f,{}, {dono:'A'}));
  assert.equal(vencimento(pa.id),47);
  salvar(pa.id,45,3);
  assert.equal(vencimento(pa.id),47);
});

test('a execução manual não desloca a auxiliar, nem mesmo sem personalização', () => {
  const instancia = aux.instanciaDe(1,f);
  for (const [origem,m] of [['agendado',0],['manual',2]]) {
    const agora = new Date(inicio+m*minuto);
    const id = jobs.abrirExecucao({jobId:coleta.id,instancia,ficha:1,dono:'teste',empresaId:1,origem,agora});
    jobs.fecharExecucao(id,{resultado:'ok',agora});
  }
  assert.equal(vencimento(coleta.id),15);
  agir('reiniciar',coleta.id,8);
  assert.equal(vencimento(coleta.id),23);
  assert.equal(agendas.historico(1,f,coleta.id).length,2);
  assert.equal(agendas.historico(1,outra,coleta.id).length,0);
});

test('concorrência, limites, autorização de fonte, auditoria e pausa administrativa', () => {
  const versao = config().agendaVersao;
  for (const n of [0,61,2.5,'2',null]) assert.throws(()=>salvar(pa.id,n),/inteiros/);
  assert.throws(()=>salvar('outro-job',5),/Processo/);
  assert.throws(()=>agendas.comando(1,externa,{acao:'pausarAgenda'},'teste'),/Fonte/);
  assert.throws(()=>agendas.historico(2,f,pa.id),/Fonte/);
  repo.salvarConfig(1,outra,{ativo:true,intervaloMinutos:7});
  salvar(coleta.id,10);
  assert.throws(()=>agir('pausar',coleta.id,0,{versao}),/mudou/);
  assert.equal(agendas.agenda(repo.getConfig(1,outra),coleta.id).minutos,7);
  jobs.salvarControle(coleta.id,aux.instanciaDe(1,f),{pausado:true});
  assert.throws(()=>agir('executar',coleta.id),/bloqueado/);
  assert.equal(banco.getDB().prepare('SELECT count(*) n FROM jaade_agenda_eventos').get().n,1);
});

test('cadastrar uma agenda não ativa a coleta; duplicidade e retomada indevida são impedidas', () => {
  repo.salvarConfig(1,f,{coletarLogs:false});
  const dados = {minutos:7,pausada:true};
  agir('criar',coleta.id,0,dados);
  assert.throws(()=>agir('criar',coleta.id,0,dados),/configurado/);
  agir('retomar',coleta.id,2);
  assert.equal(vencimento(coleta.id),9);
  assert.equal(aux.listarInstancias(coleta).length,0);
  assert.throws(()=>agir('executar',coleta.id),/bloqueado/);
});

test('serviço no comando recebe uma única solicitação manual sem deslocar o relógio', () => {
  jobs.salvarConfigJobs({modo:'servico'});
  jobs.registrarBatimento('simulado',{iniciando:true});
  salvar(coleta.id,45);
  agir('executar',coleta.id);
  assert.equal(jobs.listarPedidosAbertos().length,1);
  assert.equal(jobs.listarPedidosAbertos()[0].instancia,'1:'+f);
  assert.throws(()=>agir('executar',coleta.id),/bloqueado/);
  assert.equal(vencimento(coleta.id),45);
});

test('site usa a execução avulsa com concessão, histórico e coleta simulada', async t => {
  jobs.salvarConfigJobs({modo:'site'});
  const radar = require('../backend/services/radar-log-service');
  const anterior = aux._test.usarFilho(aux._test.filhoNoProcesso);
  t.after(()=>aux._test.usarFilho(anterior));
  t.mock.method(radar,'configuracao',()=>({}));
  const coletar=t.mock.method(radar,'coletar',async()=>({emails:0,anexos:0,ocorrencias:0,rejeitados:0}));
  salvar(coleta.id,45);
  agir('executar',coleta.id);
  assert.throws(()=>agir('executar',coleta.id),/bloqueado/);
  await aux._test.filhoNoProcesso.lista.at(-1).fim;
  const hist = agendas.historico(1,f,coleta.id);
  assert.equal(coletar.mock.callCount(),1);
  assert.equal(hist[0].origem,'manual');
  assert.ok(hist[0].fim);
  assert.equal(vencimento(coleta.id),45);
});

test('pausar um PA em curso não antecipa a próxima leitura ao retomar', () => {
  const agora = inicio + 15*minuto;
  assert.ok(repo.tentarTravarCiclo(1,f,{travaMs:60000,dono:'a',agora:new Date(agora)}));
  agir('pausar',pa.id,15);
  assert.ok(repo.liberarCiclo(1,f,{},{dono:'a',agora:agora+20000}));
  agir('retomar',pa.id,17);
  assert.equal(vencimento(pa.id),32);
});

test('o WhatsApp usa o próprio intervalo; pausar não altera a escolha de fonte do consultor', t => {
  const canal=require('../backend/services/jaade-whatsapp-se');
  t.mock.method(require('../backend/services/softexpert-abertura-service'),'habilitada',()=>true);
  salvar(whats.id,5);
  assert.equal(canal.intervalo(1,f),5);
  agir('pausar',whats.id,1);
  assert.deepEqual(aux.listarInstancias(whats),[]);
  assert.equal(canal.intervalo(1,f),null);
  assert.equal(canal.intervalo(1,f,{ignorarPausa:true}),5);
});

test('rotas HTTP da Jaade validam empresa, fonte, rotina, administrador e versão', async t => {
  const express = require('express');
  const app = express();
  app.use(express.json());
  const sistemas = require('../../../modules/sistemas/database');
  t.mock.method(sistemas,'hasCompanySystem',()=>true);
  t.mock.method(sistemas,'hasUserSystem',()=>true);
  const permissoes = require('../../IAHUB/backend/permissoes/database');
  t.mock.method(permissoes,'getRotinas',id=>id===42?['svc-base-historica']:[]);
  require('../backend/routes')(app,{
    requireAuth(req,res,next) {
      req.session={user_id:Number(req.headers.usuario || 42),role:req.headers.papel || 'user',empresas:[1]};
      next();
    },
    requireIaService(req,res,next){ next(); },
  });
  const server = await new Promise(resolve=>{
    const s=app.listen(0,'127.0.0.1',()=>resolve(s));
  });
  t.after(()=>server.close());
  const url = 'http://127.0.0.1:'+server.address().port+'/api/ia-service/base-historica/fontes/'+f+'/jade-pa/agendas';
  const enviar = (dados,headers={},e=1) => fetch(url+'?empresa_id='+e,{
    method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(dados),
  });
  const cmd = {versao:config().agendaVersao,acao:'pausar',id:pa.id};
  assert.equal((await enviar(cmd,{},2)).status,403);
  assert.equal((await enviar(cmd,{papel:'admin'},2)).status,404);
  assert.equal((await enviar(cmd,{usuario:'99'})).status,403);
  assert.equal((await enviar({...cmd,id:email.id})).status,403);
  assert.equal((await enviar({...cmd,acao:'pausarAgenda'})).status,403);
  assert.equal((await enviar(cmd)).status,200);
  assert.equal((await enviar(cmd)).status,409);
  assert.equal((await enviar({...cmd,id:email.id,versao:config().agendaVersao},{papel:'admin'})).status,200);
  const historico = url+'/historico?empresa_id=1&job='+email.id;
  assert.equal((await fetch(historico)).status,403);
  assert.deepEqual(await (await fetch(historico,{headers:{papel:'admin'}})).json(),[]);
});

test('evento por canal respeita pausas e empresa, agrupa pedidos e mantém os relógios', async t => {
  const e = require('../backend/services/jaade-abertura-imediata');
  const se = require('../backend/services/softexpert-abertura-service');
  const jobs = require('../../../modules/jobs/repositorio');
  const antigo = process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS;
  t.after(() => { if (antigo == null) delete process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS; else process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS = antigo; });
  t.mock.method(se,'habilitada',()=>true);
  const executor = aux._test.usarFilho(aux._test.filhoNoProcesso);
  t.after(()=>aux._test.usarFilho(executor));
  const chamadas = [];
  for (const job of [email,whats]) t.mock.method(job,'executar', async (empresa,fonte,op)=>{
    chamadas.push([empresa,fonte,job.id,op.imediato,op.continuar()]);
    return {resultado:'ok',resumo:{}};
  });
  salvar(email.id,30);
  salvar(whats.id,20);
  const antes = [estado(email.id),estado(whats.id),estado(pa.id)];
  process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS='1';
  assert.equal(e.solicitar(1,f,'IA-EMAIL'),undefined);
  delete process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS;
  assert.equal(e.solicitar(2,f,'IA-EMAIL'),undefined);
  assert.equal(e.solicitar(1,outra,'IA-WHATSAPP'),undefined);
  assert.equal(e.solicitar(1,f,'PA'),undefined);
  const pedido = e.solicitar(1,f,'IA-EMAIL');
  assert.ok(pedido);
  assert.equal(e.solicitar(1,f,'IA-EMAIL'),pedido);
  assert.ok(e.solicitar(1,f,'IA-WHATSAPP'));
  assert.equal(jobs.listarPedidosAbertos().length,2);
  await Promise.all(e.processarNoSite());
  assert.deepEqual(chamadas, [email,whats].map(j=>[1,f,j.id,true,true]));
  assert.equal(jobs.listarPedidosAbertos().length,0);
  assert.deepEqual([estado(email.id),estado(whats.id),estado(pa.id)],antes);
  agir('pausar',email.id);
  assert.equal(e.solicitar(1,f,'IA-EMAIL'),undefined);
  repo.salvarConfig(1,f,{modo:'simulacao'});
  assert.equal(e.solicitar(1,f,'IA-WHATSAPP'),undefined);
});
