'use strict';
// Execução manual. As fontes e o espelho local são abertos em modo somente leitura.
const path=require('node:path');
const SQLite=require('better-sqlite3');
const assert=require('node:assert/strict');
const {central}=require('../../backend/pessoas/central');
const {carregar,lista}=require('../../backend/pessoas/fontes');
const {habilitada}=require('../../backend/pessoas/rotas');
assert.ok(habilitada()&&process.argv.includes('--simular'),'Exige homologação local habilitada e --simular.');
const empresas=lista('empresas').map(e=>String(e.id));
const bases=empresas.map(carregar);
const servico=central(bases,null,undefined,{somenteImportados:true});
const origem=path.resolve(__dirname,'../../data/pessoas-homologacao.db');
function testarGravacao(fonte,id,contas){
  const fs=require('node:fs');
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'hub34-base-'));
  const arquivoUsuarios=path.join(dir,'usuarios.json');
  const f=structuredClone(fonte);
  const empresa=f.base.empresa;
  const r=f.base.registros.find(x=>x.sistema==='IAHub'&&x.entidade==='usuarios'&&String(x.id)===String(id));
  const conta=contas.find(x=>String(x.id)===String(id));
  assert.ok(r&&conta);
  conta.nome='Nome de teste';
  const original=JSON.stringify(contas);
  let c;
  try{
    fs.writeFileSync(arquivoUsuarios,original,{flag:'wx',mode:0o600});
    const usuarios=()=>JSON.parse(fs.readFileSync(arquivoUsuarios,'utf8'));
    c=central(()=>{
      r.nome=usuarios().find(x=>String(x.id)===String(id)).nome;
      return f;
    },null,undefined,{somenteImportados:true,arquivoUsuarios});
    const sessao={autor:'Teste 3.4',sistema:'ia-admin',escopos:new Map([[empresa,{total:true}]])};
    const chamar=(acao,corpo)=>c.executar(sessao,{empresa,acao,corpo});
    const ler=()=>chamar('Listar');
    const salvar=(acao,corpo)=>chamar(acao,{referencia:ler().referencia,...corpo});
    assert.ok(ler().fase2.chaves.every(c=>!c.gravacao&&c.modo==='antigo'));
    salvar('Confirmar no destino isolado');
    salvar('Alterar chave',{id:'hub-contas',modo:'novo'});
    salvar('Alterar gravação',{id:'hub-contas',ligada:true,confirmado:true});
    const p=ler().pessoas.find(p=>p.contasHub.some(x=>String(x.id)===String(id)));
    const req={id:p.id,nome:'Novo nome de teste'};
    const pre=salvar('Prévia de gravação',req);
    salvar('Confirmar gravação',{...req,operacao:pre.operacao,confirmado:true});
    assert.ok(JSON.stringify(usuarios())===JSON.stringify(contas.map(x=>x===conta?{...x,nome:req.nome}:x)));
    const retorno={id:p.id,retorno:pre.operacao};
    const rev=salvar('Prévia de reversão',retorno);
    salvar('Confirmar reversão',{...retorno,operacao:rev.operacao,confirmado:true});
    assert.ok(JSON.stringify(usuarios())===original);
    salvar('Alterar chave',{id:'hub-contas',modo:'antigo'});
    assert.ok(ler().fase2.chaves.every(c=>!c.gravacao&&c.modo==='antigo'));
  }finally{
    c?.fechar();
    for(const nome of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,nome));
    fs.rmdirSync(dir);
  }
}
function copiar(){
  const alvo=servico.db.consultar('PRAGMA database_list').find(r=>r.name==='main').file;
  assert.ok(path.basename(alvo)==='teste.sqlite'&&path.resolve(alvo)!==origem);
  const fonte=new SQLite(origem,{readonly:true,fileMustExist:true});
  try{
    fonte.pragma('query_only=ON');
    const copia=new SQLite(alvo,{fileMustExist:true});
    try{
      fonte.transaction(()=>copia.transaction(()=>{
        for(const tabela of ['HUB_Lote','HUB_Pessoa','HUB_Vinculo','HUB_Titularidade','HUB_Origem','HUB_Evento']){
          const linhas=fonte.prepare('SELECT * FROM '+tabela+' ORDER BY rowid').raw().all();
          if(!linhas.length) continue;
          const gravar=copia.prepare('INSERT INTO '+tabela+' VALUES('+linhas[0].map(()=>'?').join(',')+')');
          for(const linha of linhas) gravar.run(linha);
        }
      })())();
    } finally {copia.close();}
  } finally {fonte.close();}
}
try{
  copiar();
  const totais={empresas:0,origens:0,previasNome:0,ensaiosNome:0,arquivos:0,gravacoesRevertidas:0,numerosCommand:0,perfisCommand:0,importadasAntes:0,contasTalk:0,chavesTestadas:0,retornos:0,unificacoes:0,fichas:0};
  for(const {base,indisponiveis} of bases){
    const {empresa,registros}=base;
    const sessao={autor:'Simulação',sistema:'ia-admin',escopos:new Map([[empresa,{total:true}]])};
    const call=(acao,corpo)=>servico.executar(sessao,{empresa,acao,corpo});
    const ler=()=>call('Listar');
    const gravar=(acao,corpo)=>call(acao,{referencia:ler().referencia,...corpo});
    assert.equal(indisponiveis.length,0);
    const antes=ler();
    totais.empresas++;
    totais.origens+=registros.length;
    totais.importadasAntes+=servico.db.estado(empresa).anteriores.size;
    assert.equal(antes.fase2.chaves.length,7);
    assert.ok(antes.fase2.chaves.every(x=>x.modo==='antigo'&&!x.gravacao));
    gravar('Confirmar no destino isolado');
    const completo=ler();
    assert.equal(servico.db.estado(empresa).anteriores.size,registros.length);
    assert.equal(completo.pessoas.reduce((n,p)=>n+p.chaves.length,0),registros.length);
    const espelhos=servico.db.estado(empresa).anteriores;
    for(const r of registros.filter(r=>r.sistema==='IA Command')){
      const espelho=espelhos.get(JSON.stringify([empresa,r.sistema,r.entidade,r.id]));
      assert.ok(espelho&&espelho.empresa===empresa&&espelho.id===r.id);
      assert.ok(espelho.versao===r.versao);
      for(const grupo of ['WhatsApp','Módulos','Empresas e filiais'])
        assert.ok(Object.entries(r.campos[grupo]).every(([k,v])=>espelho.campos[grupo][k]===v));
      totais.numerosCommand++;
    }
    for(const p of completo.pessoas.filter(x=>x.contasHub.length)){
      const pedido={referencia:completo.referencia,id:p.id,nome:'Alteração fictícia do ensaio'};
      const previa=call('Prévia de alteração',pedido);
      totais.previasNome++;
      if(previa.estado==='pronta'){
        assert.equal(p.contasHub.length,1);
        assert.ok(bases.find(f=>f.base.empresa===empresa).exclusivas.has(p.chaves[0]));
        const resultado=call('Simular alteração',{...pedido,operacao:previa.operacao,cenario:'depois'});
        assert.ok(resultado.revertida&&resultado.gravacoesOficiais===0);
        totais.ensaiosNome++;
        const id=p.contasHub[0].id;
        // Manter estrutura e vínculos. Nenhuma credencial ou contato vai ao disco.
        const contas=lista('usuarios').map(u=>Object.fromEntries(Object.entries(u).map(([k,v])=>
          [k,['id','empresas','role','ativo'].includes(k)?v:'fictício-'+k])));
        const ensaio=require('../../backend/pessoas/piloto-arquivo').ensaiar({
          id,empresa,operacao:previa.operacao,atual:'fictício-nome',proposto:pedido.nome},contas);
        assert.ok(ensaio.revertida);
        totais.arquivos++;
        testarGravacao(bases.find(x=>x.base.empresa===empresa),id,contas);
        totais.gravacoesRevertidas++;
      }else assert.ok(!previa.operacao);
    }
    assert.equal(ler().referencia,completo.referencia);
    for(const {id,pronta} of completo.fase2.chaves){
      if(!pronta){
        assert.throws(()=>gravar('Alterar chave',{id,modo:'novo'}),/liberada/);
        continue;
      }
      const talk=id.startsWith('talk-');
      const service=id.startsWith('service-');
      const command=id.startsWith('command-');
      sessao.sistema=command?'ia-command':service?'ia-service':talk?'ia-talk':'ia-admin';
      const abrir=()=>call(command?'Abrir rotina do Command':service?'Abrir rotina do Service':talk?'Abrir rotina do Talk':'Abrir usuários',{id});
      assert.equal(abrir().caminho,'antigo');
      gravar('Alterar chave',{id,modo:'novo'});
      assert.equal(abrir().caminho,'novo');
      assert.ok(ler().fase2.chaves.every(x=>x.id===id||x.modo==='antigo'));
      gravar('Alterar chave',{id,modo:'antigo'});
      assert.equal(abrir().caminho,'antigo');
      totais.chavesTestadas++;
      if(id==='talk-usuarios'){
        const contas=ler().pessoas.flatMap(p=>p.contasTalk);
        assert.equal(contas.length,registros.filter(r=>r.sistema==='IA Talk').length);
        totais.contasTalk+=contas.length;
      }
    }
    sessao.sistema='ia-admin';
    const a=completo.pessoas.find(p=>p.pares.some(x=>!x.separado));
    if(a){
      const b=a.pares.find(x=>!x.separado);
      const justificativa='Simulação em cópia descartável';
      gravar('Unificar pessoas',{principal:a.id,outra:b.id,confirmado:true,justificativa});
      const unido=ler();
      assert.equal(unido.pessoas.length,completo.pessoas.length-1);
      gravar('Desfazer unificação',{id:unido.fase2.unificacoes.at(-1).id,justificativa});
      assert.equal(ler().pessoas.length,completo.pessoas.length);
      totais.unificacoes++;
    }
    if(completo.lote!==antes.lote){
      gravar('Reverter lote',{lote:completo.lote});
      totais.retornos++;
    }
    assert.ok(ler().lote===antes.lote);
    assert.equal(ler().pessoas.length,antes.pessoas.length);
    if(base.produtos.includes('IA Command')){
      sessao.sistema='ia-command';
      const telefone='5599000000001';
      const vendedor={ERP:'Protheus',Papel:'Vendedor','Código do vendedor':'V1',Módulos:['vendas'],Liberado:'Sim'};
      const gestor={ERP:'Protheus',Papel:'Gestor',Módulos:['compras'],Liberado:'Sim'};
      const criar=v=>gravar('Salvar ficha',{justificativa:'Simulação isolada de perfil por telefone',
        ficha:{nome:'Pessoa simulada '+empresa,ativo:true,tipos:['Colaboradores'],telefone,vinculos:{'IA Command':[v]}}});
      criar(vendedor);
      assert.throws(()=>criar(gestor),/Tipo divergente/);
      assert.throws(()=>criar({...vendedor,'Código do vendedor':'V2'}),/divergente/);
      assert.throws(()=>criar({...vendedor,wa_lid:'simulado'}),/permitido/);
      assert.throws(()=>criar({...vendedor,numero_id:'1'}),/permitido/);
      totais.perfisCommand++;
    }
    sessao.sistema='ia-admin';
    const ficha={nome:'Teste de homologação',ativo:true,tipos:['Colaboradores','Clientes'],
      email:'teste-'+empresa+'@example.invalid',telefone:'',vinculos:{IAHub:{Login:'teste-local',Perfil:'Usuário'}}};
    const referencia=ler().referencia;
    gravar('Salvar ficha',{ficha});
    const nova=ler().pessoas.find(p=>p.email===ficha.email);
    assert.ok(nova&&nova.tipos.length===2);
    assert.throws(()=>call('Salvar ficha',{referencia,ficha,id:nova.id}),/alterados/);
    gravar('Salvar ficha',{id:nova.id,ficha:{...ficha,ativo:false}});
    assert.ok(ler().pessoas.some(p=>p.id===nova.id&&!p.ativo));
    for(const outra of empresas.filter(x=>x!==empresa)){
      const outraSessao={...sessao,escopos:new Map([[outra,{total:true}]])};
      const resultado=servico.executar(outraSessao,{empresa:outra,acao:'Listar'});
      assert.ok(!resultado.pessoas.some(p=>p.id===nova.id));
    }
    const conferida=carregar(empresa);
    assert.equal(conferida.indisponiveis.length,0);
    assert.ok(JSON.stringify(conferida.base.registros)===JSON.stringify(registros),'Origem modificada durante a simulação.');
    totais.fichas++;
  }
  console.log('Simulação concluída',totais);
} finally {servico.fechar();}
