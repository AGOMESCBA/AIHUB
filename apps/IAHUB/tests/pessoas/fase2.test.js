'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {fontes}=require('./cenario');
const {central}=require('../../backend/pessoas/central');

function ambiente(t){
  const bases=fontes(2);
  bases[0].provas.clear();
  bases[0].catalogoService={usuarios:[{id:'77',nome:'Teste'}],grupos:['N1','N2'].map(id=>({id,nome:id}))};
  const c=central(bases,null,undefined,{somenteImportados:true});
  t.after(()=>c.fechar());
  const sessao={autor:'Operador',escopos:new Map(bases.map(x=>[x.base.empresa,{total:true}]))};
  const chamar=(acao,corpo={},empresa='sim-1')=>c.executar(sessao,{empresa,acao,corpo});
  const ler=()=>chamar('Listar');
  const salvar=(acao,corpo={})=>chamar(acao,{referencia:ler().referencia,...corpo});
  return {chamar,ler,salvar,bases,c};
}
const ficha={nome:'Pessoa teste',ativo:true,telefone:'65990001122',email:'exemplo@teste.invalid',tipos:['Colaboradores','Clientes'],vinculos:{}};
test('Chaves por empresa, prontidão, retorno e concorrência',t=>{
  const {chamar,ler,salvar}=ambiente(t);
  const {referencia,fase2}=ler();
  assert.equal(fase2.chaves.length,7);
  assert.ok(fase2.chaves.every(x=>x.modo==='antigo'));
  const id='hub-contas';
  assert.throws(()=>salvar('Alterar chave',{id,modo:'observar'}),/inválida/);
  assert.throws(()=>salvar('Alterar chave',{id:'command-inexistente',modo:'novo'}),/inválida/);
  salvar('Alterar chave',{id,modo:'novo'});
  assert.throws(()=>chamar('Salvar ficha',{referencia,ficha}),/alterados/);
  assert.equal(ler().fase2.chaves[0].modo,'novo');
  assert.equal(chamar('Listar',{},'sim-2').fase2.eventos.length,0);
  salvar('Alterar chave',{id,modo:'antigo'});
  assert.equal(ler().fase2.eventos.length,2);
  assert.equal(ler().fase2.chaves[0].modo,'antigo');
});
test('Cadastro e requisitos condicionais dos quatro sistemas',t=>{
  const {ler,salvar,chamar}=ambiente(t);
  const criar=patch=>salvar('Salvar ficha',{ficha:{...ficha,...patch}});
  assert.throws(()=>criar({email:'invalido'}),/e-mail/);
  assert.throws(()=>criar({tipos:[]}),/vínculo/);
  assert.throws(()=>criar({admin:true}),/permitido/);
  assert.throws(()=>criar({vinculos:{IAHub:{}}}),/Login/);
  assert.throws(()=>criar({vinculos:{'IA Talk':{Papel:'Atendente'}}}),/Setores/);
  assert.throws(()=>criar({vinculos:{'IA Service':{Papel:'Consultor','Chat web':'Ativo'}}}),/SoftExpert/);
  assert.throws(()=>criar({vinculos:{'IA Command':{ERP:'Protheus',Módulos:'Financeiro',Papel:'Cliente'}}}),/Cliente/);
  criar({vinculos:{'IA Talk':{Papel:'Atendente',Setores:'Atendimento'}}});
  assert.throws(()=>criar({telefone:'+55 (65) 99000-1122',email:''}),/justificativa/);
  assert.equal(ler().pessoas[0].tipos.length,2);
  assert.equal(chamar('Contar',{busca:'@teste.invalid'}),1);
  const segunda=chamar('Listar',{},'sim-2');
  assert.equal(segunda.pessoas.length,0);
  assert.throws(()=>chamar('Salvar ficha',{referencia:segunda.referencia,id:ler().pessoas[0].id,ficha},'sim-2'),/encontrada/);
});
test('Unificação reversível, preservação das fichas e das separações',t=>{
  const {ler,salvar}=ambiente(t);
  const justificativa='Titular conferido';
  for(const nome of ['Ana','Bia','Carol']) salvar('Salvar ficha',{ficha:{...ficha,nome},justificativa});
  const [a,b,c]=ler().pessoas;
  const unir=x=>salvar('Unificar pessoas',{principal:a.id,outra:x.id,confirmado:true,justificativa});
  const desfazer=id=>salvar('Desfazer unificação',{id,justificativa});
  salvar('Manter separados',{id:a.id,par:a.pares[0].par});
  assert.throws(()=>unir(b),/separação/);
  salvar('Unificar pessoas',{principal:c.id,outra:b.id,confirmado:true,justificativa});
  assert.throws(()=>unir(c),/separação/);
  desfazer(ler().fase2.unificacoes[0].id);
  salvar('Desfazer separação',{id:a.id,par:a.pares[0].par});
  unir(b);
  unir(c);
  assert.equal(ler().pessoas.length,1);
  assert.equal(ler().pessoas[0].partes.length,3);
  const [u,v]=ler().fase2.unificacoes;
  assert.throws(()=>desfazer(u.id),/recente/);
  desfazer(v.id);
  desfazer(u.id);
  assert.deepEqual(ler().pessoas.map(p=>p.nome),['Ana','Bia','Carol']);
});
test('Mesmo sistema preserva origens e mudança de titular suspende unificação',t=>{
  const {ler,salvar,bases}=ambiente(t);
  const importar=()=>salvar('Confirmar no destino isolado');
  importar();
  const [a,b]=ler().pessoas.filter(x=>x.sistemas.IAHub);
  assert.ok(a.uuid&&b.uuid);
  salvar('Unificar pessoas',{principal:a.id,outra:b.id,confirmado:true,justificativa:'Teste autorizado'});
  const mesclada=ler().pessoas.find(p=>p.id===a.id);
  assert.equal(Object.keys(mesclada.sistemas.IAHub).length,Object.keys(a.sistemas.IAHub).length+Object.keys(b.sistemas.IAHub).length);
  assert.equal(mesclada.resumo.IAHub,[a.resumo.IAHub,b.resumo.IAHub].join(' · '));
  assert.equal(mesclada.partes.filter(x=>x.sistemas.IAHub).length,2);
  const r=bases[0].base.registros.find(x=>x.sistema==='IAHub');
  r.nome='Outro titular';
  r.versao++;
  importar();
  assert.equal(ler().fase2.unificacoes[0].vigente,false);
});

test('Sistema da sessão define o contexto e invalida edição em outra aba',t=>{
  const {ler,c}=ambiente(t);
  const empresa='sim-1';
  const sessao={autor:'Operador',escopos:new Map([[empresa,{total:true}]]),sistema:'ia-talk'};
  const salvar=referencia=>c.executar(sessao,{empresa,acao:'Salvar ficha',corpo:{referencia,ficha:{...ficha,telefone:''}}});
  assert.throws(()=>salvar(ler().referencia),/alterados/);
  const atual=c.executar(sessao,{empresa,acao:'Listar'});
  assert.equal(atual.fase2.sistemaAtual,'IA Talk');
  assert.throws(()=>salvar(atual.referencia),/IA Talk exige celular/);
});
test('Corrigir contato mantém a decisão reversível',t=>{
  const {ler,salvar}=ambiente(t);
  salvar('Salvar ficha',{ficha});
  salvar('Salvar ficha',{ficha:{...ficha,nome:'Outra pessoa'},justificativa:'Contato compartilhado'});
  const [a]=ler().pessoas;
  const alvo={id:a.id,par:a.pares[0].par};
  salvar('Manter separados',alvo);
  salvar('Salvar ficha',{id:a.id,ficha:{...ficha,telefone:'11999990000',email:''}});
  assert.equal(ler().pessoas[0].separado,true);
  salvar('Desfazer separação',alvo);
  assert.equal(ler().pessoas[0].pares.length,0);
});

test('2.4 a 2.7 · sete chaves, IAHub, Service, Talk e Command, decisão por empresa e uso sem invalidar edição',t=>{
  const {c,bases,ler,salvar,chamar}=ambiente(t);
  const sessao={autor:'Operador',sistema:'ia-admin',escopos:new Map(bases.map(x=>[x.base.empresa,{total:true}]))};
  const abrir=empresa=>c.executar(sessao,{empresa,acao:'Abrir usuários',corpo:{modo:'novo'}});
  const id='hub-contas';
  const {fase2,referencia}=ler();
  assert.deepEqual(fase2.chaves.filter(x=>x.pronta).map(x=>x.id),[id,'service-numeros','service-consultores','talk-usuarios','command-numeros','command-modulos','command-empresas']);
  for(const item of fase2.chaves.filter(x=>!x.pronta)){
    for(const modo of ['novo','antigo']) assert.throws(()=>salvar('Alterar chave',{id:item.id,modo}),/liberada/);
  }
  const outra=chamar('Listar',{},'sim-2');
  assert.equal(outra.fase2.chaves.length,7);
  assert.deepEqual(outra.fase2.chaves.filter(x=>x.pronta).map(x=>x.sistema),Array(3).fill('IA Command'));
  assert.throws(()=>chamar('Alterar chave',{referencia:outra.referencia,id:'service-numeros',modo:'novo'},'sim-2'),/liberada/);
  assert.equal(abrir('sim-1').caminho,'antigo');
  assert.equal(ler().referencia,referencia);
  salvar('Alterar chave',{id,modo:'novo'});
  c.db.reabrir();
  assert.equal(abrir('sim-1').caminho,'novo');
  assert.equal(abrir('sim-2').caminho,'antigo');
  assert.match(ler().fase2.chaves[0].uso,/novo/);
  salvar('Alterar chave',{id,modo:'antigo'});
  assert.equal(abrir('sim-1').caminho,'antigo');
  sessao.sistema='ia-talk';
  assert.throws(()=>abrir('sim-1'),/autorizada/);
});

test('2.6 · apenas usuários, sem inferir identidade nem reutilizar vínculo alterado',t=>{
  const {c,bases,ler,salvar}=ambiente(t);
  const empresa='sim-1';
  const sessao={autor:'Teste',sistema:'ia-talk',escopos:new Map([[empresa,{total:true}]])};
  const abrir=id=>c.executar(sessao,{empresa,acao:'Abrir rotina do Talk',corpo:{id}});
  const ficha=()=>c.executar(sessao,{empresa,acao:'Listar'}).pessoas.flatMap(p=>p.contasTalk);
  const membro=bases[0].base.registros.find(r=>r.sistema==='IA Talk');
  membro.usuarioTalk='usuario-distinto';
  salvar('Confirmar no destino isolado');
  assert.deepEqual(ficha().map(x=>x.id),['usuario-distinto']);
  assert.ok(ler().pessoas.every(p=>!p.contasTalk.length));
  membro.versao++;
  assert.equal(ficha().length,1);
  membro.usuarioTalk='outro-usuario';
  assert.equal(ficha().length,0);
  membro.usuarioTalk='usuario-distinto';
  membro.nome='Titular alterado';
  assert.equal(ficha().length,0);
  assert.throws(()=>abrir('hub-contas'),/autorizada/);
  assert.throws(()=>abrir('command-modulos'),/autorizada/);
  assert.throws(()=>abrir('talk-setores'),/autorizada/);
  assert.throws(()=>salvar('Alterar chave',{id:'talk-setores',modo:'novo'}),/inválida/);
  {
    const id='talk-usuarios';
    assert.equal(abrir(id).caminho,'antigo');
    salvar('Alterar chave',{id,modo:'novo'});
    assert.equal(abrir(id).caminho,'novo');
    salvar('Alterar chave',{id,modo:'antigo'});
    assert.equal(abrir(id).caminho,'antigo');
  }
});

test('Interromper o Talk não bloqueia a atualização parcial de outro sistema nem apaga os vínculos',t=>{
  const {bases,salvar,ler}=ambiente(t);
  const {base}=bases[0];
  salvar('Importar seleção',{todos:true,sistema:'IA Talk'});
  const n=ler().pessoas.length;
  const produtos=base.produtos;
  base.produtos=produtos.filter(x=>x!=='IA Talk');
  assert.equal(ler().pessoas.length,0);
  assert.throws(()=>salvar('Alterar chave',{id:'talk-usuarios',modo:'novo'}),/liberada/);
  salvar('Importar seleção',{todos:true,sistema:'IAHub'});
  assert.ok(ler().pessoas.every(x=>!x.sistemas['IA Talk']));
  salvar('Excluir sistema',{sistema:'IAHub'});
  assert.equal(ler().pessoas.length,0);
  base.produtos=produtos;
  assert.equal(ler().pessoas.length,n);
});

test('AUD-03/04/05 · vínculos locais simultâneos, grupos e matriz por ERP',t=>{
  const {ler,salvar}=ambiente(t);
  const service={'ID SoftExpert':'SE1',Papel:'Gestor','Pré-análise':'Não',Grupos:['N1','N2']};
  const pro={ERP:'Protheus',Módulos:['compras'],Papel:'Cliente',Cliente:'001',Liberado:'Sim'};
  const se={ERP:'SoftExpert',Módulos:['suporte'],Papel:'Analista','Código da identidade':'123',Liberado:'Não'};
  const incluir=vinculos=>salvar('Salvar ficha',{ficha:{...ficha,vinculos}});
  assert.throws(()=>incluir({'IA Service':{...service,Papel:'Consultor','Chat web':'Ativo'}}),/Analista ou Gestor/);
  assert.throws(()=>incluir({'IA Service':{...service,Grupos:['inativo']}}),/Grupo/);
  assert.throws(()=>incluir({'IA Service':{...service,'Usuário IAHub':'inexistente'}}),/empresa/);
  assert.throws(()=>incluir({'IA Command':[pro,{...pro,Papel:'Aprovador'}]}),/aprovador/);
  assert.throws(()=>incluir({'IA Command':[pro,{...pro,'Chat web':'Ativo'}]}),/Empresas/);
  assert.throws(()=>incluir({'IA Command':[se,se]}),/repetido/);
  assert.throws(()=>incluir({'IA Command':[pro,{...pro,Módulos:['vendas'],Papel:'Gestor',Cliente:''}]}),/Tipo divergente/);
  assert.throws(()=>incluir({'IA Command':[pro,{...pro,Módulos:['vendas'],Cliente:'002'}]}),/Cliente divergente/);
  assert.throws(()=>incluir({'IA Service':Array(2).fill({Papel:'Consultor','Usuário IAHub':'77'})}),/empresa/);
  incluir({'IA Service':[service,{...service,Papel:'Analista','ID SoftExpert':'SE2'}],
    'IA Command':[pro,{...pro,Cliente:'',Papel:'Aprovador','Código do aprovador':'A1'},
      {...pro,Cliente:'',Papel:'Vendedor','Código do vendedor':'V1'},se]});
  const v=ler().pessoas[0].vinculos;
  assert.equal(v['IA Command'].length,4);
  assert.deepEqual(v['IA Service'][0].Grupos,['N1','N2']);
  assert.equal(v['IA Service'].length,2);
});
test('AUD-03 · prova explícita conserva duas origens do mesmo sistema sem aceitar duplicata',t=>{
  const {bases,ler,salvar}=ambiente(t);
  const {chave}=require('../../backend/pessoas/previa');
  const f=bases[0],a=f.base.registros.find(r=>r.sistema==='IA Service');
  const b={...structuredClone(a),entidade:'consultores'};
  b.campos['Analista e SoftExpert'].Papel='Consultor';
  f.base.registros=[a,b];
  for(const r of [a,b]) f.provas.set(chave(r),{pessoa:'x',justificativa:'Evidência de teste',versao:1});
  salvar('Confirmar no destino isolado');
  const [p]=ler().pessoas;
  assert.equal(p.origens.length,2);
  assert.ok(Object.keys(p.sistemas['IA Service']).some(k=>k.includes('consultores')));
  f.base.registros.push(a);
  assert.ok(ler().previa.bloqueado);
});

test('Conferência recupera pares fora da amostra e preserva a decisão',t=>{
  const {bases,ler,salvar}=ambiente(t);
  const base=bases[0].base;
  base.registros=Array.from({length:32},(_,i)=>({...base.registros[0],id:String(i)}));
  salvar('Confirmar no destino isolado');
  const p=ler().pessoas[0],id=p.id;
  assert.equal(p.pares.length,10);
  const pares=()=>salvar('Comparar fichas',{id});
  assert.equal(pares().length,31);
  const par=pares().at(-1).par;
  salvar('Manter separados',{id,par});
  assert.ok(pares().find(x=>x.par===par).separado);
  for(const id of JSON.parse(par)) assert.equal(ler().pessoas.find(p=>p.id===id).historico.filter(h=>h.includes('Manter separados')).length,1);
  salvar('Desfazer separação',{id,par});
  assert.ok(!pares().find(x=>x.par===par).separado);
  for(const id of JSON.parse(par)) assert.equal(ler().pessoas.find(p=>p.id===id).historico.filter(h=>h.includes('Desfazer separação')).length,1);
});

test('Consultor e gestor SoftExpert sem código, unicidade por empresa',t=>{
  const {salvar}=ambiente(t);
  const vinculos={'IA Service':{Papel:'Consultor','Usuário IAHub':'77'},'IA Command':{ERP:'SoftExpert',Papel:'Gestor',Módulos:['compras'],Liberado:'Sim'}};
  salvar('Salvar ficha',{ficha:{...ficha,vinculos}});
  assert.throws(()=>salvar('Salvar ficha',{ficha:{...ficha,vinculos}}),/empresa/);
});

test('Mudança na origem exige decisão explícita e permite recuperar dados locais',t=>{
  const {ler,salvar,bases}=ambiente(t);
  const base=bases[0].base;
  base.registros=[base.registros[0]];
  salvar('Confirmar no destino isolado');
  const id=ler().pessoas[0].id;
  const local={...ficha,vinculos:{'IA Talk':{Papel:'Supervisor'}}};
  salvar('Salvar ficha',{id,ficha:local});
  base.registros[0].nome='Identificação corrigida';
  base.registros[0].versao++;
  salvar('Confirmar no destino isolado');
  const p=ler().pessoas[0];
  assert.equal(p.fichaAnterior.email,local.email);
  assert.throws(()=>salvar('Salvar ficha',{id,ficha:local}),/revisão/);
  salvar('Salvar ficha',{id,revisao:'reaplicar',ficha:{...p.fichaAnterior,nome:p.nome}});
  assert.deepEqual(ler().pessoas[0].vinculos,local.vinculos);
});

test('2.5 · chaves independentes do Service, consulta sem uso e retorno',t=>{
  const {c,ler,salvar}=ambiente(t);
  const empresa='sim-1',sessao={autor:'Teste',sistema:'ia-service',escopos:new Map([[empresa,{total:true}]])};
  const abrir=(id,acao='Abrir rotina do Service')=>c.executar(sessao,{empresa,acao,corpo:{id}});
  const ids=['service-numeros','service-consultores'];
  for(const id of ids){
    const n=ler().fase2.eventos.length;
    assert.equal(abrir(id,'Consultar rotina do Service').caminho,'antigo');
    assert.equal(ler().fase2.eventos.length,n);
    salvar('Alterar chave',{id,modo:'novo'});
    assert.equal(abrir(id).caminho,'novo');
    assert.equal(abrir(ids.find(x=>x!==id)).caminho,'antigo');
    salvar('Alterar chave',{id,modo:'antigo'});
    assert.equal(abrir(id).caminho,'antigo');
  }
  assert.throws(()=>abrir('talk-usuarios'),{status:403});
  sessao.sistema='ia-talk';
  assert.throws(()=>abrir(ids[0]),{status:403});
  sessao.sistema='ia-service';
  sessao.escopos.get(empresa).total=false;
  assert.throws(()=>abrir(ids[0]),{status:403});
});

test('2.7 · decisões independentes por empresa, rotina e sistema de origem',t=>{
  const {c,ler,salvar}=ambiente(t);
  const sessao={autor:'Teste',sistema:'ia-command',escopos:new Map(['sim-1','sim-2'].map(e=>[e,{total:true}]))};
  const abrir=(id,empresa='sim-1',acao='Abrir rotina do Command')=>c.executar(sessao,{empresa,acao,corpo:{id}});
  const ids=['command-numeros','command-modulos','command-empresas'];
  for(const id of ids){
    const n=ler().fase2.eventos.length;
    assert.equal(abrir(id,'sim-1','Consultar rotina do Command').caminho,'antigo');
    assert.equal(ler().fase2.eventos.length,n);
    salvar('Alterar chave',{id,modo:'novo'});
    for(const outro of ids) assert.equal(abrir(outro).caminho,outro===id?'novo':'antigo');
    assert.equal(abrir(id,'sim-2').caminho,'antigo');
    salvar('Alterar chave',{id,modo:'antigo'});
    assert.equal(abrir(id).caminho,'antigo');
  }
  assert.throws(()=>abrir('service-numeros'),{status:403});
  assert.throws(()=>abrir(ids[0],'sim-3'),{status:403});
  sessao.sistema='ia-service';
  assert.throws(()=>abrir(ids[0]),{status:403});
  sessao.sistema='ia-command';
  sessao.escopos.get('sim-1').total=false;
  assert.throws(()=>abrir(ids[0]),{status:403});
});

test('ACH-04 · conta compartilhada por consultor e analista da mesma pessoa',t=>{
  const {salvar,ler}=ambiente(t);
  const dados={'Usuário IAHub':'77','ID SoftExpert':'A1'};
  const vinculos={'IA Service':[{...dados,Papel:'Consultor'},{...dados,Papel:'Analista','Chat web':'Ativo'}]};
  salvar('Salvar ficha',{ficha:{...ficha,vinculos}});
  assert.deepEqual(ler().pessoas[0].vinculos,vinculos);
  assert.throws(()=>salvar('Salvar ficha',{ficha:{...ficha,telefone:'65999993333',email:'',vinculos}}),/empresa/);
});

test('ACH-06 · espelho importado protege o perfil do mesmo celular nos dois sentidos',t=>{
  const {bases,ler,salvar}=ambiente(t);
  const base=bases[0].base;
  const r=base.registros.find(x=>x.sistema==='IA Command');
  base.registros=[r];
  r.telefone='55'+ficha.telefone;
  const gravar=Papel=>salvar('Salvar ficha',{justificativa:'Contato compartilhado em teste',ficha:{
    ...ficha,vinculos:{'IA Command':[{ERP:'Protheus',Módulos:['vendas'],Liberado:'Sim',Papel,
      ...(Papel==='Vendedor'?{'Código do vendedor':'V04'}:{})}]}}});
  for(const gestor of [false,true]){
    r.campos['Perfil e ERP'].Gestor=gestor?'Sim':'Não';
    r.campos.WhatsApp={'Tipo ERP':gestor?'gestor':'usuario'};
    r.versao++;
    salvar('Confirmar no destino isolado');
    assert.throws(()=>gravar(gestor?'Vendedor':'Gestor'),/Tipo divergente/);
    assert.equal(ler().pessoas.length,1);
  }
  gravar('Gestor');
  assert.equal(ler().pessoas.length,2);
});

test('ACH-03 · histórico de duas fichas locais persiste ao corrigir a coincidência',t=>{
  const {salvar,ler}=ambiente(t);
  salvar('Salvar ficha',{ficha});
  salvar('Salvar ficha',{ficha:{...ficha,email:'',telefone:'65999990000'}});
  const [a,b]=ler().pessoas;
  salvar('Manter separados',{id:a.id,par:a.par});
  salvar('Salvar ficha',{id:a.id,ficha:{...ficha,nome:'Outro nome'}});
  salvar('Desfazer separação',{id:b.id,par:a.par});
  for(const p of ler().pessoas){
    assert.equal(p.historico.filter(h=>h.includes('Manter separados')).length,1);
    assert.equal(p.historico.filter(h=>h.includes('Desfazer separação')).length,1);
  }
});
test('Sete rotinas começam no cadastro antigo e só a ativação explícita muda a empresa escolhida',t=>{
  const {c,ler,salvar}=ambiente(t);
  const origens={'IAHub':['ia-admin','Abrir usuários'],'IA Talk':['ia-talk','Abrir rotina do Talk'],
    'IA Service':['ia-service','Abrir rotina do Service'],'IA Command':['ia-command','Abrir rotina do Command']};
  const chaves=ler().fase2.chaves;
  assert.equal(chaves.length,7);
  function conferir(ativa){
    for(const empresa of ['sim-1','sim-2']) for(const {id,sistema} of chaves){
      const [codigo,acao]=origens[sistema];
      const s={autor:'Operador',sistema:codigo,escopos:new Map([[empresa,{total:true}]])};
      const r=c.executar(s,{empresa,acao,corpo:{id}});
      assert.equal(r.caminho,empresa==='sim-1'&&id===ativa?'novo':'antigo',empresa+' '+id);
    }
  }
  conferir();
  for(const {id} of chaves){
    salvar('Alterar chave',{id,modo:'novo'});
    c.db.reabrir();
    conferir(id);
    salvar('Alterar chave',{id,modo:'antigo'});
    conferir();
  }
});
