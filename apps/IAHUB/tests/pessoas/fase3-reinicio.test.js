'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {execFile}=require('node:child_process');
const executar=require('node:util').promisify(execFile);

function trabalhador(){
  const [arquivo,modo,operacao]=process.argv.slice(1);
  const SQLite=require('better-sqlite3');
  const db=new SQLite(arquivo);
  const registro=require('../../backend/pessoas/registro-simulacoes').registroSimulacoes(db);
  const simulador=require('../../backend/pessoas/simulador');
  const original=simulador.simular;
  simulador.simular=(...args)=>{
    if(modo==='antes') process.exit(17);
    if(modo==='repetir') throw Error('Reexecução indevida');
    if(modo==='disputa') return {executor:process.pid};
    return original(...args);
  };
  const ensaiar=require('../../backend/pessoas/fase3').laboratorio(registro);
  const ctx={dados:{empresa:'teste'},referencia:'ref'};
  const corpo={exemplo:'exclusiva',nome:'Nome reservado',referencia:'ref'};
  const resultado=modo==='prever'
    ?ensaiar(ctx,'Prévia de alteração',corpo,'hash').operacao
    :ensaiar(ctx,'Simular alteração',{...corpo,operacao,cenario:'normal'},'hash');
  if(modo==='depois') process.exit(18);
  if(JSON.stringify(db.prepare('SELECT * FROM HUB_SimulacaoNome').all()).includes(corpo.nome)) throw Error('Nome persistido');
  registro.fechar();
  console.log(JSON.stringify(resultado));
}

test('Reinício antes e após o commit e disputa da mesma operação por dois processos',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hub-reinicio-'));
  const arquivo=path.join(dir,'ensaio.db');
  t.after(()=>{for(const sufixo of ['','-journal','-wal','-shm']) if(fs.existsSync(arquivo+sufixo)) fs.unlinkSync(arquivo+sufixo);fs.rmdirSync(dir);});
  async function rodar(modo,id=''){
    const {stdout}=await executar(process.execPath,['-e','('+trabalhador.toString()+')()',arquivo,modo,id],
      {cwd:__dirname,timeout:15000,windowsHide:true});
    return JSON.parse(stdout);
  }
  const op=await rodar('prever');
  await assert.rejects(rodar('antes',op),{code:17});
  await assert.rejects(rodar('depois',op),{code:18});
  const resposta=await rodar('repetir',op);
  assert.equal(resposta.operacao,op);
  assert.equal(resposta.revertida,true);
  const outra=await rodar('prever');
  const [a,b]=await Promise.all([rodar('disputa',outra),rodar('disputa',outra)]);
  assert.ok(a.executor);
  assert.deepEqual(a,b);
});
