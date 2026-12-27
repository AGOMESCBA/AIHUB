const test=require('node:test');
const assert=require('node:assert/strict');
const amostra=require('./amostra');
const {prever,chave}=require('../../backend/pessoas/previa');
const cenarios=require('./cenario');

test('P01/P02 · papéis, códigos e filiais do espelho sem conta',()=>{
  const p=cenarios[0].pessoas.find(p=>p.nome==='Davi Reis');
  assert.deepEqual(Object.keys(p.sistemas),['IA Command']);
  const cmd=p.sistemas['IA Command'];
  assert.equal(cmd['Perfil e ERP'].Papéis,'Cliente, Vendedor, Aprovador');
  assert.deepEqual([cmd['Perfil e ERP'].Cliente,cmd['Perfil e ERP'].Vendedor,cmd['Perfil e ERP'].Aprovador],['C002','V04','A09']);
  assert.equal(cmd['Empresas e filiais'].Filiais,'01');
});

test('P03 · quatro empresas, mesmo número, tipos independentes e sem vínculo',()=>{
  const bases=amostra();
  const ler=()=>bases.map(b=>prever(b).pessoas.find(p=>p.telefone==='(00) 90000-0000')?.tipos);
  assert.deepEqual(ler(),[['Colaboradores'],['Clientes'],['Colaboradores','Clientes'],undefined]);
  bases[0].registros=bases[0].registros.filter(r=>r.telefone!=='(00) 90000-0000');
  assert.deepEqual(ler(),[undefined,['Clientes'],['Colaboradores','Clientes'],undefined]);
  assert.throws(()=>prever({...bases[0],registros:bases[1].registros}),/Escopo/);
  assert.throws(()=>prever({...bases[1],empresa:null}),/Escopo/);
});

test('P04 · variantes, homônimos, compartilhamento, reciclagem e IDs iguais ficam separados',()=>{
  const b=amostra()[0];
  ['+5500900000000','0080000000','000@lid','000@c.us'].forEach((t,i)=>b.registros[i].telefone=t);
  const p=prever(b);
  assert.equal(new Set(p.pessoas.map(p=>p.id)).size,b.registros.length);
  assert.equal(p.previa.totais['Pessoas distintas comprovadas'],0);
  assert.ok(p.pessoas.slice(0,4).every(p=>p.motivo));
  assert.equal(cenarios[0].previa.totais['Pessoas distintas comprovadas'],7);
});

test('P06/P07/P10 · referência, ausência, inativação, decisão e duplicata na leitura',()=>{
  const b=amostra()[1], r=b.registros[1];
  const provas=new Map([[chave(r),{pessoa:'X',justificativa:'Amostra',versao:1}]]);
  const ler=()=>prever(b,provas).previa;
  const a=ler();
  assert.equal(a.totais['Já vinculados'],1);
  r.versao++;
  assert.notEqual(ler().referencia,a.referencia);
  assert.equal(ler().totais.Atualizados,1);
  provas.get(chave(r)).separado=true;
  assert.equal(ler().totais.Separados,1);
  const parcial=prever(b,provas,b.produtos).previa;
  assert.ok(parcial.bloqueado);
  assert.equal(parcial.fontes['IA Command'],'Indisponível');
  b.registros.push(r);
  assert.equal(ler().totais.Erros,2);
  assert.ok(ler().bloqueado);
});

for(const n of [30,50,100]) test('Reconciliação em '+n+' empresas sem modificar origens',()=>{
  const bases=amostra(n);
  const copia=structuredClone(bases);
  const inicio=performance.now();
  const saida=bases.map(b=>prever(b));
  const ms=performance.now()-inicio;
  assert.deepEqual(bases,copia);
  let registros=0;
  for(const [i,{previa,produtos}] of saida.entries()) {
    const total=bases[i].registros.length;
    registros+=total;
    assert.deepEqual(Object.keys(previa.fontes),produtos);
    assert.equal(Object.values(previa.fontes).reduce((a,b)=>a+b,0),total);
    const {'Pessoas distintas comprovadas':p,...classes}=previa.totais;
    assert.equal(Object.values(classes).reduce((a,b)=>a+b,0),total);
    assert.deepEqual(prever(bases[i]).previa,previa);
  }
  console.log(n+' empresas, '+registros+' registros, '+ms.toFixed(2)+' ms');
});
