'use strict';
// Mede a projeção depois da leitura das decisões. Não abre banco nem gera eventos.
const assert=require('node:assert/strict');
const {projetar}=require('../../backend/pessoas/fase2');
const ids=Array.from({length:1000},(_,i)=>String(i).padStart(4,'0'));
const separados=new Set();
for(const [i,id] of ids.entries()) for(let j=i+1;j<ids.length;j++) separados.add(JSON.stringify([id,ids[j]]));
const estado={separados,historico:[],anteriores:new Map()};
const db={consultar:()=>[]};
function medir(pendente){
  const dados={empresa:'simulada',produtos:['IAHub'],pessoas:ids.map(id=>({
    id,nome:'Mesmo nome',telefone:'',chaves:[],tipos:['Colaboradores'],sistemas:{},historico:[],resumo:{}
  }))};
  const inicio=performance.now();
  const {comparar}=projetar(dados,estado,db);
  const ms=Math.round(performance.now()-inicio);
  assert.ok(dados.pessoas.every(p=>p.pares.length===10&&p.maisPares));
  assert.equal(dados.pessoas.filter(p=>!p.separado).length,pendente?2:0);
  const primeira=dados.pessoas[0];
  if(pendente) assert.equal(primeira.pares[0].id,ids.at(-1));
  assert.equal(comparar(primeira,true).pares.length,999);
  console.log({decisoes:separados.size,pendente,ms,amostraPorPessoa:10});
}
medir(false);
separados.delete(JSON.stringify([ids[0],ids.at(-1)]));
medir(true);
