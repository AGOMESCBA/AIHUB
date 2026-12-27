'use strict';
const {createHash} = require('node:crypto');
const chave = r => JSON.stringify([r.empresa,r.sistema,r.entidade,r.id]);

// Associações vêm de evidências prévias explícitas por origem.
// Sem evidência, cada linha conserva uma referência própria, mesmo em colisões.
function prever({empresa,nome,produtos,registros}, provas = new Map(), indisponiveis = [], destino) {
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
    // Uma origem por produto nesta projeção. Bloquear se a projeção perder informação.
    if(Object.hasOwn(p.sistemas,r.sistema) || p.nome!==r.nome || p.telefone!==r.telefone) {
      totais.Erros++;
      continue;
    }
    if(comprovado) confirmados.add(id);
    p.chaves.push(origem);
    p.tipos=[...new Set([...p.tipos,...r.tipos])];
    p.ativo ||= r.ativo;
    p.sistemas[r.sistema]=r.campos;
    p.resumo[r.sistema]=r.ativo?Object.values(Object.values(r.campos)[0])[0]:'Inativo';
    p.historico.push(r.sistema+' · versão '+r.versao+' · '+(prova?.justificativa || 'Origem independente'));
    p.origens.push({fonte:r.sistema+' · '+r.entidade+' #'+r.id,
      valores:{Nome:r.nome,Telefone:r.telefone,Vínculo:r.tipos.join(', '),Papel:p.resumo[r.sistema]}});
    mapa.set(id,p);
    linhas.push({p,r,prova,comprovado});
  }
  const pessoas=[...mapa.values()];
  const digitos=v=>v.replace(/\D/g,'');
  for(const p of pessoas) {
    if(!p.tipos.length) p.motivo='Vínculo não comprovado. Revise o cadastro de origem.';
    const candidatas=pessoas.filter(o=>o!==p && ((p.nome!=='Sem nome' && o.nome===p.nome) ||
      (digitos(p.telefone) && digitos(p.telefone)===digitos(o.telefone))));
    if(candidatas.length) {
      p.pares=candidatas.map(o=>{
        const par=JSON.stringify([p.id,o.id].sort());
        return {par,origem:o.origens[0],separado:!!destino?.separados.has(par)};
      }).sort((a,b)=>Number(a.separado)-Number(b.separado));
      p.par=p.pares[0].par;
      p.separado=p.tipos.length>0 && p.pares.every(x=>x.separado);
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
module.exports={prever,chave};
