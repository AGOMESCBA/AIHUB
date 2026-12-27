'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {iniciar}=require('./servidor');
const {central}=require('../../backend/pessoas/central');
const {fontes}=require('./cenario');
const empresa='sim-1';
const sessao={autor:'Teste',escopos:new Map([[empresa,{total:true}]])};
const confirmar='Confirmar no destino isolado';

async function post(s,acao,corpo={},token=s.token,id=empresa) {
  const r=await fetch(s.origem+'/laboratorio',{method:'POST',
    headers:{'Content-Type':'application/json','X-Laboratorio':token},
    body:JSON.stringify({acao,empresa:id,corpo})});
  return {status:r.status,valor:r.ok?(await r.json()).resultado:await r.text()};
}

test('P11 · autorização antes de busca, contagem, relatório e ação direta',async t=>{
  const s=await iniciar();
  t.after(()=>s.fechar());
  const local=s.criarSessao('Restrito',new Map([[empresa,{produtos:['IA Command'],filiais:['01']}]]));
  const negado=s.criarSessao('Outra filial',new Map([[empresa,{produtos:['IA Command'],filiais:['99']}]]));
  assert.equal((await post(s,'Listar',{},'')).status,401);
  for(const acao of ['Listar','Pesquisar','Contar','Relatório','Prévia',confirmar,'Registrar proposta','Manter separados']) {
    for(const id of ['sim-2','inexistente',null])
      assert.equal((await post(s,acao,{},local,id)).status,403);
  }
  for(const acao of ['Relatório','Prévia',confirmar,'Registrar proposta','Reverter lote'])
    assert.equal((await post(s,acao,{total:true,autor:'admin'},local)).status,403);
  assert.equal((await post(s,'Contar',{},negado)).valor,0);
  assert.equal((await post(s,'Contar',{busca:'Lia'},local)).valor,2);
  const lista=(await post(s,'Listar',{},local)).valor;
  assert.deepEqual(lista.produtos,['IA Command']);
  assert.doesNotMatch(JSON.stringify(lista),/IA Talk|IA Service|SoftExpert|IAHub|auditoria/);
  assert.equal((await post(s,'Pesquisar',{busca:'Davi'},local)).valor.length,1);
  assert.equal((await post(s,'Relatório')).valor.length,8);
  assert.equal(s.lab.db.estado(empresa).historico.length,0);
});

test('P06/P10 · duas edições concorrentes, campos indevidos e prévia desatualizada',async t=>{
  const s=await iniciar();
  t.after(()=>s.fechar());
  const antes=structuredClone(s.lab.bases);
  const {referencia,pessoas}= (await post(s,'Listar')).valor;
  const proposta={Nome:'Nome proposto',Telefone:'(00) 1234-0000'};
  const corpo={referencia,id:pessoas[0].id,tipo:'Colaboradores',proposta};
  const salvar='Registrar proposta';
  const alteracoes=[{sistema:'IA Talk',grupo:'Perfil',campo:'senha',valor:'indevido'}];
  assert.equal((await post(s,salvar,{...corpo,alteracoes})).status,403);
  assert.equal((await post(s,salvar,{...corpo,proposta:{...proposta,admin:true}})).status,422);
  const rs=await Promise.all([post(s,salvar,corpo),post(s,salvar,corpo)]);
  assert.deepEqual(rs.map(r=>r.status).sort(),[200,409]);
  assert.equal((await post(s,confirmar,{referencia})).status,409);
  const depois=(await post(s,'Listar')).valor;
  assert.equal(depois.propostas.length,1);
  assert.equal(depois.pessoas[0].nome,pessoas[0].nome);
  assert.deepEqual(s.lab.bases,antes);
});

function preparar(t,aposCheckpoint) {
  const c=central(fontes(),aposCheckpoint);
  t.after(()=>c.fechar());
  const pedir=(acao,corpo={})=>c.executar(sessao,{empresa,acao,corpo});
  const previa=()=>pedir('Prévia');
  const aplicar=()=>pedir(confirmar,{referencia:previa().referencia});
  return {c,pedir,previa,aplicar,base:c.bases[0].base,db:c.db};
}

test('P10 · queda entre checkpoints, exclusão mútua, retomada e repetição',t=>{
  let falhar=true, verificar;
  const {c,db,aplicar,previa}=preparar(t,n=>{
    if(falhar) {
      falhar=false;
      assert.equal(n,4);
      verificar();
      throw Error('Interrupção simulada');
    }
  });
  verificar=()=>assert.throws(aplicar,/processamento/);
  const originais=structuredClone(c.bases);
  const leitura=previa();
  assert.deepEqual(db.estado(empresa).historico,[]);
  assert.throws(aplicar,/Interrupção/);
  db.reabrir();
  assert.equal(db.lote(empresa,'preparando').checkpoint,4);
  assert.equal(db.lote(empresa),undefined);
  assert.equal(previa().referencia,leitura.referencia);
  aplicar();
  const atual=db.lote(empresa);
  assert.equal(atual.checkpoint,8);
  assert.equal(db.estado(empresa).anteriores.size,26);
  assert.match(aplicar(),/Sem diferenças/);
  assert.equal(db.consultar('SELECT * FROM HUB_Lote').length,1);
  assert.equal(db.consultar('SELECT * FROM HUB_Pessoa').length,8);
  assert.equal(db.consultar('SELECT * FROM HUB_Vinculo').length,8);
  assert.equal(db.consultar('SELECT * FROM HUB_Titularidade').length,8);
  assert.equal(previa().totais.Novos,0);
  assert.deepEqual(c.bases,originais);
});

test('P04/P07/P09/P12 · remoção, inativação e revogação sem alterar as fontes, reversão e decisão manual',t=>{
  const {c,base,pedir,db,aplicar,previa}=preparar(t);
  const p=pedir('Listar').pessoas.find(p=>p.motivo);
  pedir('Manter separados',{id:p.id,referencia:previa().referencia});
  aplicar();
  const primeiro=db.estado(empresa);
  const r=base.registros.find(r=>r.nome==='Davi Reis');
  const ref=previa().referencia;
  r.campos.Módulos.Compras='Sem liberação';
  r.versao++;
  assert.throws(()=>pedir(confirmar,{referencia:ref}),/Dados alterados/);
  assert.equal(previa().totais.Atualizados,1);
  base.registros.at(-2).ativo=false;
  base.registros.pop();
  c.bases[0].indisponiveis=['IA Service'];
  assert.equal(previa().fontes['IA Service'],'Indisponível');
  assert.equal(previa().removidos,null);
  assert.throws(aplicar,/indisponível/);
  c.bases[0].indisponiveis=[];
  assert.equal(previa().removidos,1);
  const antes=structuredClone(c.bases);
  aplicar();
  const segundo=db.estado(empresa);
  assert.equal(segundo.anteriores.size,25);
  assert.ok(segundo.separados.has(p.par));
  assert.equal([...segundo.anteriores.values()].find(x=>x.nome==='Davi Reis').campos.Módulos.Compras,'Sem liberação');
  pedir('Reverter lote',{lote:segundo.atual.id,referencia:previa().referencia});
  assert.deepEqual(db.estado(empresa).anteriores,primeiro.anteriores);
  pedir('Desfazer separação',{id:p.id,referencia:previa().referencia});
  assert.ok(!db.estado(empresa).separados.has(p.par));
  assert.equal(db.estado(empresa).historico.length,5);
  assert.deepEqual(antes,c.bases);
});

test('P05/P08 · telefone de membro, fontes únicas e separação de campos sensíveis',t=>{
  const {c,base,aplicar,db}=preparar(t);
  const outro=structuredClone(c.bases[2]);
  const r=base.registros.find(x=>x.sistema==='IA Talk');
  r.campos.Perfil.token='segredo';
  r.conversas=['segredo'];
  aplicar();
  assert.doesNotMatch(JSON.stringify([...db.estado(empresa).anteriores]),/segredo/);
  assert.deepEqual(outro,c.bases[2]);
  assert.equal(db.estado('sim-3').anteriores.size,0);
});

test('Conferência · decisão só vale para o par escolhido',t=>{
  const {pedir,base,previa}=preparar(t);
  const r=base.registros.find(r=>r.nome==='Davi Reis');
  r.telefone=base.registros[0].telefone;
  const ficha=()=>pedir('Listar').pessoas.find(p=>p.id.includes('ficha-a'));
  const p=ficha();
  assert.equal(p.pares.length,2);
  const par=p.pares[1].par;
  pedir('Manter separados',{id:p.id,par,referencia:previa().referencia});
  assert.equal(ficha().separado,false);
  assert.equal(ficha().pares.find(x=>x.par===par).separado,true);
  assert.throws(()=>pedir('Manter separados',{id:p.id,par:'desconhecido',referencia:previa().referencia}),/autorizada/);
});

for(const n of [30,50,100]) test('Carga e reexecução em '+n+' empresas',t=>{
  const c=central(fontes(n));
  t.after(()=>c.fechar());
  const operador={autor:'Escala',escopos:new Map(c.bases.map(f=>[f.base.empresa,{total:true}]))};
  const antes=structuredClone(c.bases);
  const inicio=performance.now();
  for(let i=0;i<2;i++) for(const {base:{empresa}} of c.bases) {
    const {referencia}=c.executar(operador,{empresa,acao:'Prévia'});
    c.executar(operador,{empresa,acao:confirmar,corpo:{referencia}});
  }
  const tempo=performance.now()-inicio;
  const total=c.bases.reduce((n,f)=>n+f.base.registros.length,0);
  assert.equal(c.db.consultar('SELECT COUNT(*) n FROM HUB_Origem')[0].n,total);
  assert.equal(c.db.consultar('SELECT COUNT(*) n FROM HUB_Lote')[0].n,n);
  assert.deepEqual(c.bases,antes);
  console.log(n+' empresas, '+total+' origens, '+tempo.toFixed(1)+' ms');
});

test('Importação parcial mostra a prévia completa e recusa misturar sistemas',t=>{
  const c=central(fontes(),undefined,undefined,{somenteImportados:true});
  t.after(()=>c.fechar());
  const pedir=(acao,corpo={})=>c.executar(sessao,{empresa,acao,corpo});
  const {sistemas,referencia}=pedir('Listar importação');
  const service=sistemas['IA Service'][0].chave, talk=sistemas['IA Talk'][0].chave;
  const previa=pedir('Prévia');
  const soma=Object.entries(previa.totais).filter(([k])=>k!=='Pessoas distintas comprovadas').reduce((n,[,v])=>n+v,0);
  assert.equal(soma,Object.values(sistemas).flat().length);
  for(const chaves of [[service,talk],[talk],[null]]) {
    assert.throws(()=>pedir('Importar seleção',{referencia,sistema:'IA Service',chaves}),{status:422});
  }
  assert.equal(pedir('Listar').pessoas.length,0);
});

test('Classificação manual resiste a nova importação e não passa para outro titular',t=>{
  const amostra=fontes(1);
  const {base,provas}=amostra[0];
  provas.clear();
  const r=base.registros[0];
  base.registros=[r];
  r.tipos=[];
  const c=central(amostra,undefined,undefined,{somenteImportados:true});
  t.after(()=>c.fechar());
  const pedir=(acao,corpo={})=>c.executar(sessao,{empresa,acao,corpo});
  const importar=()=>pedir('Importar seleção',{referencia:pedir('Listar').referencia,sistema:r.sistema,todos:true});
  importar();
  const {pessoas,referencia}=pedir('Listar');
  const id=pessoas[0].id;
  pedir('Classificar vínculo',{id,referencia,tipos:['Clientes']});
  assert.equal(pedir('Listar importação').sistemas[r.sistema][0].status,'Importado');
  assert.throws(()=>pedir('Classificar vínculo',{id,referencia:pedir('Listar').referencia,tipos:['Colaboradores']}),{status:422});
  r.versao++;
  importar();
  assert.deepEqual(pedir('Listar').pessoas[0].tipos,['Clientes']);
  pedir(confirmar,{referencia:pedir('Prévia').referencia});
  assert.deepEqual(pedir('Listar').pessoas[0].tipos,['Clientes']);
  r.nome='Outro titular';
  r.versao++;
  importar();
  assert.deepEqual(pedir('Listar').pessoas[0].tipos,[]);
  assert.deepEqual(r.tipos,[]);
});

test('Importação gradativa por sistema e exclusão isolada por sistema',t=>{
  const c=central(fontes(),undefined,undefined,{somenteImportados:true});
  t.after(()=>c.fechar());
  const pedir=(acao,corpo={})=>c.executar(sessao,{empresa,acao,corpo});
  assert.equal(pedir('Listar').pessoas.length,0);
  const imp1=pedir('Listar importação');
  assert.equal(imp1.importadosPorSistema['IA Service'],0);
  const primeiroService=imp1.sistemas['IA Service'][0];
  const msg1=pedir('Importar seleção',{referencia:imp1.referencia,chaves:[primeiroService.chave]});
  assert.match(msg1,/1 registro/);
  assert.equal(pedir('Listar').pessoas.length,1);
  const imp2=pedir('Listar importação');
  assert.equal(imp2.importadosPorSistema['IA Service'],1);
  pedir('Importar seleção',{referencia:imp2.referencia,sistema:'IA Talk',todos:true});
  const imp3=pedir('Listar importação');
  assert.ok(imp3.importadosPorSistema['IA Talk']>0);
  assert.equal(imp3.importadosPorSistema['IA Service'],1);
  const msgDel=pedir('Excluir sistema',{referencia:imp3.referencia,sistema:'IA Service'});
  assert.match(msgDel,/excluída/);
  const imp4=pedir('Listar importação');
  assert.equal(imp4.importadosPorSistema['IA Service'],0);
  assert.equal(imp4.importadosPorSistema['IA Talk'],imp3.importadosPorSistema['IA Talk']);
});
