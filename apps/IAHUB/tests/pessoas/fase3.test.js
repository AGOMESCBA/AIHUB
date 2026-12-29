'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {fontes}=require('./cenario');
const {central}=require('../../backend/pessoas/central');
const {chave}=require('../../backend/pessoas/previa');

function preparar(t){
  const [f]=fontes(1);
  f.provas.clear();
  const r=f.base.registros.find(x=>x.sistema==='IAHub');
  f.base.registros=[r];
  f.exclusivas=new Set([chave(r)]);
  const empresa=f.base.empresa;
  const c=central([f],null,undefined,{somenteImportados:true});
  t.after(()=>c.fechar());
  const s={autor:'Operador',sistema:'ia-admin',escopos:new Map([[empresa,{total:true}]])};
  const executar=(acao,corpo)=>c.executar(s,{empresa,acao,corpo});
  const ler=()=>executar('Listar');
  executar('Confirmar no destino isolado',{referencia:ler().referencia});
  const id=ler().pessoas[0].id;
  const pedido=()=>({referencia:ler().referencia,id,nome:'Nome corrigido'});
  const prever=(corpo=pedido())=>executar('Prévia de alteração',corpo);
  const aplicar=corpo=>executar('Simular alteração',corpo);
  return {r,f,s,ler,pedido,prever,aplicar,c,empresa};
}

test('3.1 · conflito, igualdade, ausência, exclusividade e campos permitidos',t=>{
  const {r,f,pedido,prever}=preparar(t);
  assert.equal(prever().estado,'pronta');
  for(const k of ['perfil','senha','telefone','empresa','ativo','vinculos']) assert.throws(()=>prever({...pedido(),[k]:'x'}),{status:422});
  for(const nome of ['','  ',null,'x'.repeat(121)]) assert.throws(()=>prever({...pedido(),nome}),{status:422});
  assert.throws(()=>prever({...pedido(),id:'ausente'}),{status:409});
  f.exclusivas.clear();
  assert.match(prever().motivo,/compartilhada/);
  f.exclusivas.add(chave(r));
  r.nome='Alterado por terceiro';
  r.versao++;
  assert.match(prever().motivo,/mudou/);
  r.nome=pedido().nome;
  assert.equal(prever().estado,'igual');
  f.base.registros=[];
  assert.equal(prever().estado,'bloqueada');
});

test('3.2 · retorno, repetição, recuperação e edição posterior sem gravar na central',t=>{
  const {r,ler,pedido,prever,aplicar,c,empresa}=preparar(t);
  const antes=structuredClone(r),estado=c.db.estado(empresa),ref=ler().referencia;
  for(const cenario of ['normal','antes','depois','concorrencia','arquivo']){
    const req={...pedido(),operacao:prever().operacao,cenario};
    const resultado=aplicar(req);
    assert.equal(resultado.revertida,cenario!=='concorrencia');
    assert.equal(resultado.gravacoesOficiais,0);
    assert.deepEqual(aplicar(req),resultado);
    assert.throws(()=>aplicar({...req,cenario:cenario==='normal'?'antes':'normal'}),{status:409});
    if(['antes','depois'].includes(cenario)) assert.match(resultado.etapas.join(' '),/reaberta/);
  }
  assert.deepEqual(r,antes);
  assert.deepEqual(c.db.estado(empresa),estado);
  assert.equal(ler().referencia,ref);
});

test('3.2 · revalida contexto, operação, conta e proposta a cada pedido',t=>{
  const {s,r,f,pedido,prever,aplicar,empresa}=preparar(t);
  const req={...pedido(),operacao:prever().operacao,cenario:'normal'};
  assert.throws(()=>aplicar({...req,nome:'Substituído'}),{status:409});
  assert.throws(()=>aplicar({...req,operacao:'inválida'}),{status:409});
  assert.throws(()=>aplicar({...req,cenario:'real'}),{status:422});
  s.sistema='ia-service';
  assert.throws(()=>aplicar(req),{status:409});
  s.sistema='ia-admin';
  s.autor='Outro';
  assert.throws(()=>aplicar({...req,...pedido()}),{status:409});
  s.autor='Operador';
  s.escopos.get(empresa).total=false;
  assert.throws(()=>aplicar(req),{status:403});
  s.escopos.get(empresa).total=true;
  f.exclusivas.clear();
  assert.throws(()=>aplicar(req),{status:409});
  f.exclusivas.add(chave(r));
  r.nome='Outro titular';
  r.versao++;
  assert.throws(()=>aplicar(req),{status:409});
});

test('Homônimo isolado permite o ensaio e coincidência de contato exige conferência',t=>{
  const {f,r,ler,prever,c,empresa,s,pedido}=preparar(t);
  const outro={...r,id:'999',telefone:'11999998888'};
  f.base.registros.push(outro);
  const importar=()=>c.executar({autor:'Operador',sistema:'ia-admin',escopos:new Map([[empresa,{total:true}]])},
    {empresa,acao:'Confirmar no destino isolado',corpo:{referencia:ler().referencia}});
  importar();
  assert.equal(prever().estado,'pronta');
  assert.match(prever().motivo,/mesmo nome/);
  outro.telefone=r.telefone;
  outro.versao++;
  importar();
  assert.equal(prever().estado,'bloqueada');
  const {referencia,id}=pedido();
  c.executar(s,{empresa,acao:'Salvar ficha',corpo:{referencia,id,
    ficha:{nome:'Outro nome',telefone:'65990001122',ativo:true,tipos:['Colaboradores'],vinculos:{}}}});
  assert.equal(prever().estado,'bloqueada','A ficha local não pode ocultar a coincidência na origem');
});

test('Conflito prévio retorna 409 e libera a trava para outro pedido',t=>{
  const {prever,pedido,aplicar}=preparar(t);
  assert.throws(()=>aplicar({...pedido(),operacao:prever().operacao,cenario:'conflito'}),{status:409});
  assert.equal(aplicar({...pedido(),operacao:prever().operacao,cenario:'normal'}).revertida,true);
});

test('Bloqueia reentrada durante a releitura e libera a empresa após falha',t=>{
  const [f]=fontes(1),empresa=f.base.empresa;
  let chamada;
  const c=central(()=>{chamada?.();return f;},null,undefined,{somenteImportados:true});
  t.after(()=>c.fechar());
  const s={autor:'Teste',sistema:'ia-admin',escopos:new Map([[empresa,{total:true}]])};
  const referencia=c.executar(s,{empresa,acao:'Listar'}).referencia;
  const prever=()=>c.executar(s,{empresa,acao:'Prévia de alteração',corpo:{exemplo:'exclusiva',nome:'Teste',referencia}});
  chamada=()=>{chamada=null;assert.throws(prever,{status:409});throw Error('Falha simulada');};
  assert.throws(prever,/Falha simulada/);
  assert.equal(prever().estado,'pronta');
});

test('Alteração parcial preserva inclusive campos desconhecidos e recusa outros dados',()=>{
  const {alterarNome}=require('../../backend/usuarios/alterar-nome');
  const conta=Object.freeze({id:1,nome:'Antes',usuario:'teste',email:'a@example.invalid',role:'admin',empresas:'all',
    celular:'000',ativo:true,senha:'fictícia',trocar_senha:true,erp_tipo:'gestor',erp_id:'X',erp_cpf_cnpj:'0',
    erp_telefone:'000',sistemas:['teste'],novoCampo:{preservar:true}});
  assert.deepEqual(alterarNome(conta,{nome:'Depois'}),{...conta,nome:'Depois'});
  assert.throws(()=>alterarNome(conta,{nome:'Depois',role:'usuario'}),{status:422});
});

test('Cota e expiração independentes por operador e empresa',()=>{
  const {registroSimulacoes}=require('../../backend/pessoas/registro-simulacoes');
  let tempo=1000;
  const registro=registroSimulacoes(undefined,()=>tempo);
  try{
    const id=registro.iniciar('1','operador','resumo');
    for(let i=1;i<500;i++) registro.iniciar('1','operador','resumo');
    assert.throws(()=>registro.iniciar('1','operador','resumo'),{status:429});
    assert.ok(registro.iniciar('2','operador','resumo'));
    assert.ok(registro.iniciar('1','outro','resumo'));
    const usar=()=>registro.executar('1','operador','resumo',id,'normal',()=>({ok:true}));
    assert.ok(usar().ok);
    tempo+=600000;
    assert.throws(usar,{status:409});
    assert.ok(registro.iniciar('1','operador','resumo'));
  }finally{registro.fechar();}
});
