'use strict';
(async()=>{
  const aviso=document.getElementById('aviso');
  const raiz=document.getElementById('pessoas');
  const tema=()=>document.documentElement.dataset.theme=parent.document.documentElement.dataset.theme || 'light';
  if(parent!==window) {
    tema();
    new MutationObserver(tema).observe(parent.document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  }
  const api='/api/iahub/pessoas';
  const negado='Sessão ou empresa alterada. Reabra a rotina na empresa ativa.';
  try {
    const contexto=await fetch(api,{cache:'no-store'});
    if(!contexto.ok) throw Error(negado);
    const {empresa}=await contexto.json();
    if(parent!==window && String(parent.IAHubEmpresaPessoas ? await parent.IAHubEmpresaPessoas() : parent._iahubEmpresa?.id)!==empresa) throw Error(negado);
    let nome='';
    const mensagem=texto=>{aviso.textContent='Homologação local · '+nome+' · '+texto;};
    async function executar(acao,corpo) {
      const resp=await fetch(api,{method:'POST',headers:{'Content-Type':'application/json','X-IAHub-Pessoas':'1'},
        body:JSON.stringify({empresa,acao,corpo})});
      if([401,403,404].includes(resp.status)) {
        raiz.replaceChildren();
        aviso.textContent=negado;
        throw Error(negado);
      }
      const json=await resp.json();
      if(!resp.ok) throw Error(json.erro || 'Falha na homologação.');
      const r=json.resultado;
      if(typeof r==='string') mensagem(r);
      if(acao==='Listar') {
        nome=r.nome;
        if(r.previa.bloqueado) mensagem('Fontes incompletas. Confira a prévia.');
      }
      return r;
    }
    const dados=await executar('Listar');
    if(!dados.previa.bloqueado) mensagem('Propostas e lotes não alteram acessos.');
    montarPessoas(raiz,dados,executar);
  } catch(e){aviso.textContent=e.message;}
})();
