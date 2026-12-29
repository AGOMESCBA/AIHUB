'use strict';
const {createHash} = require('node:crypto');
const chave = r => JSON.stringify([r.empresa,r.sistema,r.entidade,r.id]);

// Associações vêm de evidências prévias explícitas por origem.
// Sem evidência, cada linha conserva uma referência própria, mesmo em colisões.
function prever({empresa,nome,produtos,registros}, provas = new Map(), indisponiveis = [], destino, limitar=false) {
  if (!empresa || !produtos.length || registros.some(r=>r.empresa!==empresa || !produtos.includes(r.sistema)))
    throw Error('Escopo inválido');
  const fontes = Object.fromEntries(produtos.map(p=>[p,indisponiveis.includes(p)?'Indisponível':0]));
  const totais = {Novos:0,'Já vinculados':0,Atualizados:0,Divergentes:0,Inativos:0,Separados:0,Erros:0};
  const lidos = registros.filter(r=>!indisponiveis.includes(r.sistema));
  const repetidos = new Set(), ids = new Set();
  for(const r of lidos) {
    if(ids.has(chave(r))) repetidos.add(chave(r));
    ids.add(chave(r));
  }
  const primeiraOrigem=new WeakMap();
  const mapa = new Map(), confirmados = new Set(), linhas = [];
  for(const r of lidos) {
    fontes[r.sistema]++;
    const origem = chave(r);
    if(!r.id || !r.versao || !r.entidade || !Array.isArray(r.tipos) || repetidos.has(origem)) {
      totais.Erros++;
      continue;
    }
    const prova = provas.get(origem);
    const comprovado = prova?.pessoa && prova.justificativa && !prova.separado;
    const id = comprovado ? JSON.stringify([empresa,prova.pessoa]) : origem;
    const p = mapa.get(id) || {id,nome:r.nome,telefone:r.telefone,tipos:[],ativo:false,chaves:[],
      sistemas:{},resumo:{},historico:[],origens:[],separado:!!prova?.separado};
    // Uma prova pode reunir várias origens, inclusive do mesmo produto.
    // A chave repetida já foi rejeitada antes de constituir a ficha.
    if(p.nome!==r.nome || p.telefone!==r.telefone) {
      totais.Erros++;
      continue;
    }
    if(comprovado) confirmados.add(id);
    p.chaves.push(origem);
    p.tipos=[...new Set([...p.tipos,...r.tipos])];
    p.ativo ||= r.ativo;
    const papel=r.ativo?Object.values(Object.values(r.campos)[0])[0]:'Inativo';
    if(Object.hasOwn(p.sistemas,r.sistema)){
      const anteriores=p.sistemas[r.sistema];
      const primeira=primeiraOrigem.get(anteriores);
      const identificar=(campos,fonte)=>Object.fromEntries(Object.entries(campos).map(([k,v])=>[k+' · '+fonte,v]));
      const grupos=primeira?identificar(anteriores,primeira):anteriores;
      Object.assign(grupos,identificar(r.campos,r.entidade+' #'+r.id));
      p.sistemas[r.sistema]=grupos;
      p.resumo[r.sistema]+=' · '+papel;
    }else{
      p.sistemas[r.sistema]={...r.campos};
      primeiraOrigem.set(p.sistemas[r.sistema],r.entidade+' #'+r.id);
      p.resumo[r.sistema]=papel;
    }
    p.historico.push(r.sistema+' · versão '+r.versao+' · '+(prova?.justificativa || 'Origem independente'));
    p.origens.push({fonte:r.sistema+' · '+r.entidade+' #'+r.id,
      valores:{Nome:r.nome,Telefone:r.telefone,Vínculo:r.tipos.join(', '),Papel:papel}});
    mapa.set(id,p);
    linhas.push({p,r,prova,comprovado});
  }
  const pessoas=[...mapa.values()];
  const indice=new Map();
  function sinais(p){
    const tel=p.telefone.replace(/\D/g,'');
    return [p.nome&&p.nome!=='Sem nome'&&'n:'+p.nome.trim().toLocaleLowerCase('pt-BR'),
      tel&&'t:'+([10,11].includes(tel.length)?'55':'')+tel].filter(Boolean);
  }
  for(const p of pessoas){
    for(const sinal of sinais(p)){
      if(!indice.has(sinal)) indice.set(sinal,[]);
      indice.get(sinal).push(p);
    }
  }
  for(const p of pessoas) {
    if(!p.tipos.length) p.motivo='Vínculo não comprovado. Revise o cadastro de origem.';
    const pares=new Set();
    busca: for(const sinal of sinais(p)) for(const o of indice.get(sinal)){
      if(o!==p) pares.add(o);
      if(limitar&&pares.size>10){p.maisPares=true;break busca;}
    }
    const candidatas=[...pares];
    if(candidatas.length) {
      p.pares=candidatas.map(o=>{
        const par=JSON.stringify([p.id,o.id].sort());
        return {par,origem:o.origens[0],separado:!!destino?.separados.has(par)};
      }).sort((a,b)=>Number(a.separado)-Number(b.separado));
      p.par=p.pares[0].par;
      p.separado=!p.maisPares && p.tipos.length>0 && p.pares.every(x=>x.separado);
      p.motivo=(p.motivo || '')+' Nome ou telefone coincidente. A titularidade comum não foi comprovada.';
      p.origens=[p.origens[0],p.pares[0].origem];
    }
  }
  for(const {p,r,prova,comprovado} of linhas) {
    const anterior=destino?.anteriores.get(chave(r));
    const classe = !r.ativo?'Inativos':p.separado?'Separados':p.motivo?'Divergentes':
      destino ? (!anterior?'Novos':JSON.stringify(anterior)===JSON.stringify(r)?'Já vinculados':'Atualizados') :
      !comprovado?'Novos':prova.versao===r.versao?'Já vinculados':'Atualizados';
    totais[classe]++;
  }
  const soma=Object.values(totais).reduce((a,b)=>a+b,0);
  const referencia=createHash('sha256').update(JSON.stringify([empresa,fontes,lidos,
    lidos.map(r=>provas.get(chave(r)))])).digest('hex');
  return {empresa,nome,produtos,pessoas,previa:{referencia,data:'Amostra de 26/12/2026',fontes,
    bloqueado:indisponiveis.length>0 || totais.Erros>0,
    totais:{...totais,'Pessoas distintas comprovadas':confirmados.size},
    explicacao:soma+' registros lidos, cada um em uma categoria. Pessoas comprovadas são contadas à parte. O total exclui fontes indisponíveis.'}};
}
// O histórico depende do alvo gravado, nunca da amostra exibida na listagem.
function historicoPares(fichas,eventos){
  for(const e of eventos){
    if(!['Manter separados','Desfazer separação','Deixar pendente'].includes(e.tipo)) continue;
    if(fichas.has(e.alvo)||!e.alvo.startsWith('[')) continue;
    const ids=JSON.parse(e.alvo);
    if(ids.length!==2) continue;
    const [a,b]=ids.map(id=>fichas.get(id));
    if(!a&&!b) continue;
    const legenda=e.instante+' · '+e.operador+' · '+e.tipo+' · ';
    a?.historico.push(legenda+(b?.origens[0]?.fonte||'Outra ficha indisponível'));
    b?.historico.push(legenda+(a?.origens[0]?.fonte||'Outra ficha indisponível'));
  }
}
module.exports={prever,chave,historicoPares};
