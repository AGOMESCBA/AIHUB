'use strict';
const {createHash}=require('node:crypto');
const {simular}=require('./simulador');
const {chave}=require('./previa');

function exigir(ok,msg,status=422){
  if(!ok) throw Object.assign(new Error(msg),{status});
}

function demonstrar(ctx,tipo,proposto){
  const empresa=ctx.dados.empresa,id='exemplo';
  const conta={empresa,sistema:'IAHub',entidade:'usuarios',id,nome:'Ana Exemplo',ativo:true,
    versao:1,telefone:'',campos:{Conta:{Perfil:'usuario'}}};
  const origem=chave(conta);
  const pessoa={chaves:[origem],contasHub:[{id}],membros:[id]};
  const exemplo={dados:{empresa,previa:{}},cadastro:{porId:new Map([[id,pessoa]]),contatoEmConflito:()=>false},
    estado:{anteriores:new Map([[origem,conta]])},base:{registros:[conta]},ausentes:[],
    exclusivas:new Set(tipo==='exclusiva'?[origem]:[])};
  return {...comparar(exemplo,id,proposto),exemplo:tipo};
}

function comparar(ctx,id,proposto){
  const {dados,cadastro,estado,base}=ctx;
  const pessoa=cadastro.porId.get(id);
  exigir(pessoa,'Ficha indisponível nesta empresa.',409);
  const previa={empresa:dados.empresa,sistema:'IAHub',campo:'Nome',proposto};
  const bloquear=motivo=>({...previa,estado:'bloqueada',motivo});
  if(pessoa.contasHub.length!==1) return bloquear('É necessária uma única conta importada do IAHub.');
  if(pessoa.revisao||pessoa.membros.length!==1||pessoa.chaves.length!==1)
    return bloquear('Revise a titularidade e os vínculos antes de prosseguir.');
  const origem=pessoa.chaves[0], espelho=estado.anteriores.get(origem);
  if(!espelho||espelho.sistema!=='IAHub'||espelho.entidade!=='usuarios'||espelho.empresa!==dados.empresa)
    return bloquear('O vínculo de origem não pôde ser confirmado.');
  previa.importado=espelho.nome;
  const contas=base.registros.filter(r=>chave(r)===origem);
  if(contas.length!==1||ctx.ausentes.includes('IAHub')) return bloquear('Conta ausente, duplicada ou indisponível na origem.');
  const atual=contas[0];
  previa.atual=atual.nome;
  if(!ctx.exclusivas?.has(origem)) return bloquear('Conta global, compartilhada ou sem exclusividade comprovada. A alteração pode afetar outras empresas.');
  if(!atual.ativo||!espelho.ativo) return bloquear('Conta inativa. Confira a situação na origem.');
  if(atual.telefone!==espelho.telefone||atual.campos.Conta.Perfil!==espelho.campos.Conta.Perfil)
    return bloquear('O contato ou perfil mudou na origem. Atualize a importação.');
  if(atual.nome===proposto) return {...previa,estado:'igual',motivo:'O nome proposto já consta na origem.'};
  if(atual.nome!==espelho.nome||atual.versao!==espelho.versao) return bloquear('A conta mudou na origem. Atualize a importação.');
  const homonimo=!!pessoa.motivo&&!pessoa.separado;
  if(dados.previa.bloqueado||(homonimo&&!pessoa.tipos?.length)||cadastro.contatoEmConflito(pessoa)) return bloquear('Resolva as pendências de importação ou de titularidade em Conferência.');
  return {...previa,estado:'pronta',motivo:'Apenas o nome será alterado na cópia descartável.'+(homonimo?' Há outra pessoa com o mesmo nome. Confira a conta selecionada.':'')};
}

function laboratorio(pedidos){
  return function executar(ctx,acao,corpo,operador){
    const confirmar=acao==='Simular alteração';
    const exemplo=corpo?.exemplo;
    const aceitos=['nome','referencia',exemplo?'exemplo':'id'];
    if(confirmar) aceitos.push('operacao','cenario');
    exigir(corpo&&Object.keys(corpo).every(k=>aceitos.includes(k))&&(exemplo?['exclusiva','compartilhada'].includes(exemplo):typeof corpo.id==='string'),'Informe somente a ficha e o nome do piloto.');
    exigir(typeof corpo.nome==='string'&&corpo.nome.trim()&&corpo.nome.length<=120&&!/[\x00-\x1f]/.test(corpo.nome),'Informe um nome válido de até 120 caracteres.');
    exigir(corpo.referencia===ctx.referencia,'Dados alterados. Atualize a ficha e gere nova prévia.',409);
    const previa=exemplo?demonstrar(ctx,exemplo,corpo.nome.trim()):comparar(ctx,corpo.id,corpo.nome.trim());
    const resumo=createHash('sha256').update(JSON.stringify([ctx.referencia,corpo.id,previa])).digest('hex');
    const empresa=ctx.dados.empresa;
    if(!confirmar){
      if(previa.estado==='pronta') previa.operacao=pedidos.iniciar(empresa,operador,resumo);
      return previa;
    }
    const {operacao,cenario}=corpo;
    exigir(previa.estado==='pronta'&&typeof operacao==='string','Prévia indisponível ou alterada. Gere outra prévia.',409);
    exigir(['normal','antes','depois','concorrencia','conflito','arquivo'].includes(cenario),'Cenário inválido.');
    return pedidos.executar(empresa,operador,resumo,operacao,cenario,
      ()=>simular({...previa,id:exemplo?'exemplo':corpo.id,operacao},cenario));
  };
}
module.exports={laboratorio,comparar};
