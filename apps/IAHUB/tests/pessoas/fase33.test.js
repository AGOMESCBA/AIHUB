'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const exec=require('node:util').promisify(require('node:child_process').execFile);
const piloto=require('../../backend/pessoas/piloto-arquivo');
const pedido={id:'7',empresa:'2',operacao:'teste',atual:'Antes',proposto:'Depois'};
const conta={id:7,nome:'Antes',ativo:true,role:'usuario',empresas:[2],senha:'fictícia',novo:{a:[1,null]}};
const contas=[conta,{...conta,id:8,empresas:[3]}];
function ambiente(t){
  const token=piloto.preparar(contas,pedido);
  t.after(()=>piloto.descartar(token));
  const arquivo=path.join(os.tmpdir(),token,'usuarios.json');
  return {token,arquivo,ler:()=>JSON.parse(fs.readFileSync(arquivo,'utf8'))};
}
async function filho(token,voltar,ponto){
  const codigo=`const [token,pedido,voltar,ponto]=process.argv.slice(1);
    const p=require('../../backend/pessoas/piloto-arquivo');
    console.log(p.executar(token,JSON.parse(pedido),voltar==='true',etapa=>{
      if(etapa===ponto) process.exit(17);
    }));`;
  const r=await exec(process.execPath,['-e',codigo,token,JSON.stringify(pedido),String(voltar),ponto],
    {cwd:__dirname,windowsHide:true,timeout:15000});
  return r.stdout.trim();
}
for(const etapa of ['antes','depois']) test('3.3 · interrupção '+etapa+' da troca do JSON ao aplicar e desfazer',async t=>{
  const {token,ler}=ambiente(t);
  for(const voltar of [false,true]){
    await assert.rejects(filho(token,voltar,etapa),{code:17});
    assert.equal(await filho(token,voltar,'normal'),String(etapa==='antes'));
    assert.equal(piloto.executar(token,pedido,voltar),false);
    assert.deepEqual(ler(),voltar?contas:[{...conta,nome:'Depois'},contas[1]]);
  }
  assert.throws(()=>piloto.executar(token,pedido),{status:409});
});
test('3.3 · duas instâncias e edição posterior de outra conta',async t=>{
  const {token,arquivo,ler}=ambiente(t);
  const resultados=await Promise.all([filho(token,false,'normal'),filho(token,false,'normal')]);
  assert.deepEqual(resultados.sort(),['false','true']);
  const externo=ler();
  externo[1].nome='Outro';
  fs.writeFileSync(arquivo,JSON.stringify(externo,null,2));
  assert.throws(()=>piloto.executar(token,pedido,true),{status:409});
  assert.deepEqual(ler(),externo);
});
test('3.3 · identidade, exclusividade, operação, proposta e arquivo divergente',t=>{
  for(const patch of [{ativo:false},{role:'admin'},{empresas:'all'},{empresas:[2,3]},{empresas:[3]},{nome:'Mudou'}])
    assert.throws(()=>piloto.preparar([{...conta,...patch}],pedido),{status:409});
  assert.throws(()=>piloto.preparar([conta,conta],pedido),{status:409});
  const {token,arquivo,ler}=ambiente(t);
  for(const patch of [{id:8},{empresa:'3'},{operacao:'outra'},{proposto:'Outro'}])
    assert.throws(()=>piloto.executar(token,{...pedido,...patch}),{status:409});
  assert.deepEqual(ler(),contas);
  assert.throws(()=>piloto.executar(token,pedido,false,()=>fs.writeFileSync(arquivo,'[]')),{status:409});
  assert.deepEqual(ler(),[]);
});
