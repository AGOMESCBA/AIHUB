'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const SQLite=require('better-sqlite3');
const executar=require('node:util').promisify(require('node:child_process').execFile);
const {registroSimulacoes}=require('../../backend/pessoas/registro-simulacoes');
function ambiente(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hub-aud33-'));
  t.after(()=>{
    for(const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir,f));
    fs.rmdirSync(dir);
  });
  return dir;
}
function rodar(dir,fn,...args){
  return executar(process.execPath,['-e','('+fn.toString()+')()',dir,...args],
    {cwd:__dirname,windowsHide:true,timeout:15000});
}
function escritor(){
  const [dir,acao,id]=process.argv.slice(1);
  const paths=require('../../backend/data-paths');
  paths.ensureAppDataDir=()=>{};
  paths.appDataFile=nome=>require('node:path').join(dir,nome);
  const crud=require('../../backend/crud');
  if(acao==='alterar')crud.atualizar('usuarios',id,{nome:'Alterado '+id});
  if(acao==='conflito'){
    const antigo=crud.buscarPorId('usuarios',id);
    crud.atualizar('usuarios',id,{celular:'000'});
    require('node:assert/strict').throws(()=>crud.atualizar('usuarios',id,{nome:'Perdido'},antigo),{status:409});
  }
  if(acao==='invalido'){
    require('node:assert/strict').throws(()=>crud.listar('usuarios'));
    require('node:assert/strict').throws(()=>crud.criar('usuarios',{nome:'Não gravar'}));
  }
}
test('Gravador antigo preserva edições paralelas e recusa origem inválida ou desatualizada',async t=>{
  const dir=ambiente(t),fp=path.join(dir,'usuarios.json');
  fs.writeFileSync(fp,JSON.stringify([{id:1,ativo:true},{id:2,ativo:true}]));
  await Promise.all(['1','2'].map(id=>rodar(dir,escritor,'alterar',id)));
  await rodar(dir,escritor,'conflito','1');
  assert.deepEqual(JSON.parse(fs.readFileSync(fp)).map(u=>u.nome),['Alterado 1','Alterado 2']);
  fs.writeFileSync(fp,'[{');
  await rodar(dir,escritor,'invalido');
  assert.equal(fs.readFileSync(fp,'utf8'),'[{');
});
function interromper(){
  const fs=require('node:fs'),SQLite=require('better-sqlite3');
  const db=new SQLite(require('node:path').join(process.argv[1],'registro.db'));
  const r=require('../../backend/pessoas/registro-simulacoes').registroSimulacoes(db);
  const id=r.iniciar('1','op','resumo');
  const renomear=fs.renameSync;
  fs.renameSync=(...args)=>{renomear(...args);process.exit(17);};
  r.executar('1','op','resumo',id,'arquivo');
}
test('Novo processo localiza o ensaio interrompido sem receber o token e limpa a pasta',async t=>{
  const dir=ambiente(t);
  await assert.rejects(rodar(dir,interromper),{code:17});
  const db=new SQLite(path.join(dir,'registro.db'));
  try{
  const {operacao,token}=db.prepare('SELECT * FROM HUB_EnsaioArquivo').get();
  const pasta=path.join(os.tmpdir(),token);
  assert.ok(fs.existsSync(pasta));
  const r=registroSimulacoes(db);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM HUB_EnsaioArquivo').get().n,0);
  assert.ok(!fs.existsSync(pasta));
  assert.ok(r.executar('1','op','resumo',operacao,'arquivo').revertida);
  assert.throws(()=>r.executar('1','outro','resumo',operacao,'arquivo'),{status:409});
  }finally{db.close();}
});
test('Diário ausente ou corrompido exige conferência',()=>{
  const piloto=require('../../backend/pessoas/piloto-arquivo');
  const pedido={empresa:'1',id:1,operacao:'teste',atual:'Antes',proposto:'Depois'};
  const token=piloto.preparar([{id:1,empresas:[1],role:'usuario',ativo:true,nome:'Antes'}],pedido);
  try{
    const diario=path.join(os.tmpdir(),token,'diario.db');
    fs.unlinkSync(diario);
    assert.throws(()=>piloto.executar(token,pedido),{status:409});
    fs.writeFileSync(diario,'inválido');
    assert.throws(()=>piloto.executar(token,pedido),{status:409});
  }finally{piloto.descartar(token);}
});
test('Homologação usa WAL, espera explícita e índice de eventos inclusive após reabertura',()=>{
  const d=require('../../backend/pessoas/destino').abrirDestino();
  try{
    d.reabrir();
    assert.equal(d.consultar('PRAGMA journal_mode')[0].journal_mode,'wal');
    assert.equal(d.consultar('PRAGMA busy_timeout')[0].timeout,2000);
    assert.match(d.consultar('EXPLAIN QUERY PLAN SELECT * FROM HUB_Evento WHERE empresa=? AND seq>? ORDER BY seq','a',0)[0].detail,/HUB_EventoEmpresaSeq/);
  }finally{d.fechar();}
});
