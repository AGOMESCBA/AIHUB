'use strict';
const {central}=require('../../backend/pessoas/central');
const {fontes}=require('./cenario');
const assert=require('node:assert/strict');
const stress=process.argv.includes('--stress');
for(const [n,denso] of stress?[[10000,false],[1000,true]]:[[1000,false],[2000,false]]){
  const [f]=fontes(1);
  f.provas.clear();
  const origem=f.base.registros.find(x=>x.sistema==='IAHub');
  f.base.registros=Array.from({length:n},(_,i)=>({...origem,id:String(i),nome:denso?'Mesmo nome':'Pessoa '+i,telefone:String(5599000000000+(denso?0:i))}));
  const empresa=f.base.empresa;
  const s={autor:'Teste',escopos:new Map([[empresa,{total:true}]])};
  const c=central([f],null,undefined,{somenteImportados:true});
  const chamar=(acao,corpo)=>c.executar(s,{empresa,acao,corpo});
  try{
    const inicioLote=performance.now();
    chamar('Confirmar no destino isolado',{referencia:chamar('Listar').referencia});
    console.log(n,{denso,confirmacaoMs:Math.round(performance.now()-inicioLote)});
    const tempos=[];
    for(let i=0;i<4;i++){
      const inicio=performance.now();
      const dados=chamar('Listar');
      const ms=performance.now()-inicio;
      assert.equal(dados.pessoas.length,n);
      if(denso) {
        assert.ok(dados.pessoas.every(p=>p.pares.length===10&&p.maisPares));
        const {id}=dados.pessoas[0];
        assert.equal(chamar('Comparar fichas',{id,referencia:dados.referencia}).length,n-1);
      }
      if(i) tempos.push(Math.round(ms));
    }
    console.log(n,'pessoas · Listar (ms)',tempos,'mediana',tempos.slice().sort((a,b)=>a-b)[1]);
  }finally{c.fechar();}
}
