'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {central}=require('../../backend/pessoas/central');
const {abrirDestino}=require('../../backend/pessoas/destino');
const {fontes}=require('./cenario');
const {chave}=require('../../backend/pessoas/previa');
const json=require('../../backend/crud/usuarios-json');
function ambiente(t,habilitada=true){
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'hub34-'));
  const arquivo=path.join(dir,'usuarios.json');
  const [f]=fontes(1),empresa=f.base.empresa;
  f.provas.clear();
  const r=f.base.registros.find(r=>r.sistema==='IAHub');
  r.id='7'; r.campos.Conta.Perfil='usuario';
  f.base.registros=[r];
  f.exclusivas=new Set([chave(r)]);
  const original=[{id:7,ativo:true,role:'usuario',nome:r.nome,empresas:[empresa],celular:r.telefone,
    senha_hash:'sintetico',usuario:'teste',erp_tipo:'vendedor',extra:{papeis:[1,2]}},{id:8,nome:'Controle',empresas:['outra']}];
  fs.writeFileSync(arquivo,JSON.stringify(original));
  const usuarios=()=>json.ler(arquivo).lista;
  const db=abrirDestino();
  const c=central(()=>{r.nome=usuarios()[0].nome;return f;},null,db,{somenteImportados:true,arquivoUsuarios:habilitada?arquivo:null});
  t.after(()=>{c.fechar();for(const n of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,n));fs.rmdirSync(dir);});
  const s={autor:'Teste',sistema:'ia-admin',escopos:new Map([[empresa,{total:true}]])};
  const call=(acao,corpo={})=>c.executar(s,{empresa,acao,corpo});
  const ler=()=>call('Listar');
  const salvar=(acao,corpo)=>call(acao,{referencia:ler().referencia,...corpo});
  salvar('Confirmar no destino isolado');
  const nav=modo=>salvar('Alterar chave',{id:'hub-contas',modo});
  const ligar=(ligada=true,id='hub-contas')=>salvar('Alterar gravação',{id,ligada,confirmado:true});
  const preparar=(retorno)=>{
    const dados=ler();
    const req={id:dados.pessoas[0].id,referencia:dados.referencia,...(retorno?{retorno}:{nome:'Nome conferido'})};
    const pre=call(retorno?'Prévia de reversão':'Prévia de gravação',req);
    return {...req,operacao:pre.operacao,confirmado:true};
  };
  return {call,ler,ligar,nav,preparar,original,usuarios,arquivo,s,db,empresa};
}
test('3.4 · desligada por padrão, isolada por rotina e desligada ao voltar para Antigo',t=>{
  const {ler,ligar,nav,preparar,usuarios,original}=ambiente(t);
  assert.ok(ler().fase2.chaves.every(c=>c.gravacao===false));
  assert.throws(()=>ligar(),{status:403});
  nav('novo');
  assert.throws(()=>preparar(),{status:403});
  assert.throws(()=>ligar(true,'talk-usuarios'),{status:422});
  ligar();
  assert.deepEqual(ler().fase2.chaves.filter(c=>c.gravacao).map(c=>c.id),['hub-contas']);
  nav('antigo');nav('novo');
  assert.throws(()=>preparar(),{status:403});
  assert.deepEqual(usuarios(),original);
});
test('3.4 · sem liberação local o servidor rejeita a ativação',t=>{
  const {nav,ligar}=ambiente(t,false);
  nav('novo');assert.throws(()=>ligar(),{status:403});
});
test('3.4 · gravar, repetir, auditar e reverter preserva todos os demais campos',t=>{
  const {ler,ligar,nav,preparar,call,original,usuarios,s}=ambiente(t);
  nav('novo');ligar();
  const req=preparar();
  assert.throws(()=>call('Confirmar gravação',{...req,confirmado:false}),{status:422});
  assert.throws(()=>call('Confirmar gravação',{...req,ativo:false}),{status:422});
  assert.throws(()=>call('Confirmar gravação',{...req,nome:'Mudou'}),{status:409});
  assert.throws(()=>call('Confirmar gravação',{...req,nome:undefined}),{status:422});
  s.sistema='ia-talk';assert.throws(()=>call('Confirmar gravação',req),{status:403});
  s.sistema='ia-admin';s.autor='Outro';assert.throws(()=>call('Confirmar gravação',req),{status:409});s.autor='Teste';
  assert.deepEqual(usuarios(),original);
  assert.equal(call('Confirmar gravação',req).repetida,false);
  assert.equal(call('Confirmar gravação',req).repetida,true);
  assert.deepEqual(usuarios(),[{...original[0],nome:req.nome},original[1]]);
  assert.equal(ler().pessoas[0].reverterNome,req.operacao);
  const volta=preparar(req.operacao);
  call('Confirmar reversão',volta);
  assert.ok(call('Confirmar reversão',volta).repetida);
  assert.deepEqual(usuarios(),original);
  assert.equal(ler().fase2.eventos.filter(e=>e.detalhe.includes('aplicada')).length,2);
});
test('3.4 · alterações pelo gravador antigo bloqueiam a aplicação e a reversão',t=>{
  const {ligar,nav,preparar,call,arquivo,usuarios}=ambiente(t);
  nav('novo');ligar();
  const alterar=email=>json.editar(arquivo,lista=>{lista[0].email=email;return true;});
  const req=preparar();
  alterar('a@example.invalid');
  assert.throws(()=>call('Confirmar gravação',req),{status:409});
  const atual=preparar();
  call('Confirmar gravação',atual);
  alterar('b@example.invalid');
  assert.throws(()=>preparar(atual.operacao),{status:409});
  assert.equal(usuarios()[0].email,'b@example.invalid');
});
test('3.4 · desligar invalida a prévia mesmo após reativar. Expiração, sessão e empresa são verificadas',t=>{
  const {nav,ligar,preparar,call,usuarios,original,s,empresa,db}=ambiente(t);
  nav('novo');ligar();
  const req=preparar();
  s.escopos.delete(empresa);
  assert.throws(()=>call('Confirmar gravação',req),{status:403});
  s.escopos.set(empresa,{total:true});
  ligar(false);
  assert.throws(()=>call('Confirmar gravação',req),{status:403});
  ligar();
  assert.throws(()=>call('Confirmar gravação',req),{status:409});
  const vencida=preparar();
  db.gravarSql('UPDATE HUB_OperacaoNome SET expira=0 WHERE id=?',vencida.operacao);
  assert.throws(()=>call('Confirmar gravação',vencida),{status:409});
  assert.deepEqual(usuarios(),original);
});

// Os dois processos abrem o mesmo destino descartável, sem acesso a data/.
function processo(){
  const [dir,modo]=process.argv.slice(1);
  const fs=require('node:fs'),path=require('node:path');
  const arquivo=path.join(dir,'usuarios.json');
  const pasta=path.join(dir,'banco');
  const mk=fs.mkdtempSync;
  fs.mkdtempSync=p=>p.endsWith('hub-pessoas-')?pasta:mk(p);
  const {central}=require('../../backend/pessoas/central');
  const {fontes}=require('./cenario');
  const {chave}=require('../../backend/pessoas/previa');
  const [f]=fontes(1),empresa=f.base.empresa;
  f.provas.clear();
  const r=f.base.registros.find(x=>x.sistema==='IAHub');
  r.id='7';r.campos.Conta.Perfil='usuario';f.base.registros=[r];f.exclusivas=new Set([chave(r)]);
  if(modo!=='recuperar'){
    fs.mkdirSync(pasta);
    fs.writeFileSync(arquivo,JSON.stringify([{id:7,empresas:[empresa],nome:r.nome,role:'usuario',ativo:true,celular:r.telefone}]));
  }
  const c=central(()=>{r.nome=JSON.parse(fs.readFileSync(arquivo))[0].nome;return f;},null,undefined,{somenteImportados:true,arquivoUsuarios:arquivo});
  const s={autor:'Operador',sistema:'ia-admin',escopos:new Map([[empresa,{total:true}]])};
  const chamar=(acao,corpo)=>c.executar(s,{empresa,acao,corpo});
  if(modo==='recuperar'){
    const estados=c.db.consultar('SELECT estado FROM HUB_OperacaoNome');
    console.log(JSON.stringify({estados,atual:JSON.parse(fs.readFileSync(arquivo))[0].nome}));
    c.fechar();
    return;
  }
  const salvar=(acao,corpo)=>chamar(acao,{referencia:chamar('Listar').referencia,...corpo});
  salvar('Confirmar no destino isolado');
  salvar('Alterar chave',{id:'hub-contas',modo:'novo'});
  salvar('Alterar gravação',{id:'hub-contas',ligada:true,confirmado:true});
  const req={id:chamar('Listar').pessoas[0].id,nome:'Teste de queda'};
  const pre=salvar('Prévia de gravação',req);
  const rename=fs.renameSync;
  fs.renameSync=(de,para)=>{
    if(para===arquivo&&modo==='antes')process.exit(17);
    rename(de,para);
    if(para===arquivo)process.exit(18);
  };
  salvar('Confirmar gravação',{...req,operacao:pre.operacao,confirmado:true});
}
for(const modo of ['antes','depois'])test('3.4 · reinício '+modo+' da troca do JSON reconcilia sem regravar',async t=>{
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'hub34-queda-'));
  t.after(()=>{for(const n of fs.readdirSync(dir))if(fs.statSync(path.join(dir,n)).isFile())fs.unlinkSync(path.join(dir,n));fs.rmdirSync(dir);});
  const rodar=etapa=>require('node:util').promisify(require('node:child_process').execFile)(process.execPath,
    ['-e','('+processo.toString()+')()',dir,etapa],{cwd:__dirname,timeout:15000,windowsHide:true});
  await assert.rejects(rodar(modo),{code:modo==='antes'?17:18});
  const resultado=JSON.parse((await rodar('recuperar')).stdout);
  assert.deepEqual(resultado.estados,[{estado:modo==='antes'?'interrompida':'aplicada'}]);
  assert.equal(resultado.atual==='Teste de queda',modo==='depois');
});

test('3.4 · F34-02 · ordem_aplicacao registra sequência real de confirmação e reversão',t=>{
  const {call,ler,ligar,nav,db}=ambiente(t);
  nav('novo');
  ligar(true);
  const {pessoas:[{id}]}=ler();
  const p1=call('Prévia de gravação',{id,nome:'Nome A',referencia:ler().referencia});
  const r1=call('Confirmar gravação',{id,nome:'Nome A',operacao:p1.operacao,confirmado:true,referencia:ler().referencia});
  const pv1=call('Prévia de reversão',{id,retorno:r1.operacao,referencia:ler().referencia});
  call('Confirmar reversão',{id,retorno:r1.operacao,operacao:pv1.operacao,confirmado:true,referencia:ler().referencia});
  const p2=call('Prévia de gravação',{id,nome:'Nome B',referencia:ler().referencia});
  const r2=call('Confirmar gravação',{id,nome:'Nome B',operacao:p2.operacao,confirmado:true,referencia:ler().referencia});
  assert.equal(ler().pessoas[0].reverterNome,r2.operacao);
  const ordens=db.consultar("SELECT ordem_aplicacao FROM HUB_OperacaoNome WHERE estado='aplicada' ORDER BY ordem_aplicacao").map(x=>x.ordem_aplicacao);
  assert.deepEqual(ordens,[1,2,3]);
});
