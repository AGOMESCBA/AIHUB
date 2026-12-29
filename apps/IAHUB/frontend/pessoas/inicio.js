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
  function sessaoAlterada(){
    const recarregar=document.createElement('button');
    recarregar.className='btn btn-ghost';
    recarregar.textContent='Recarregar na empresa atual';
    recarregar.onclick=()=>location.reload();
    raiz.replaceChildren(recarregar);
    aviso.textContent=negado;
  }
  const negado='Sessão ou empresa alterada. Reabra a rotina na empresa ativa.';
  try {
    async function consultar(opcoes) {
      const limite = new AbortController();
      const timer = setTimeout(()=>limite.abort(),30000);
      try {
        const resp = await fetch(api,{...opcoes,signal:limite.signal});
        const json = await resp.json().catch(e=>{
          if (limite.signal.aborted) throw e;
          if (resp.ok) throw Error('Resposta inválida. Atualize a tela e confira os dados.');
          return {};
        });
        return {resp,json};
      } catch(e) {
        if (limite.signal.aborted) throw Error('Tempo de espera esgotado. Atualize e confira o resultado antes de repetir a operação.');
        throw e;
      } finally { clearTimeout(timer); }
    }
    const {resp:contexto,json:identificacao}=await consultar({cache:'no-store'});
    if(!contexto.ok) throw Error(negado);
    const {empresa}=identificacao;
    if(parent!==window && String(parent.IAHubEmpresaPessoas ? await parent.IAHubEmpresaPessoas() : parent._iahubEmpresa?.id)!==empresa) throw Error(negado);
    let nome='';
    const mensagem=texto=>{aviso.textContent='Homologação local · '+nome+' · '+texto;};
    async function executar(acao,corpo) {
      const {resp,json}=await consultar({method:'POST',headers:{'Content-Type':'application/json','X-IAHub-Pessoas':'1'},
        body:JSON.stringify({empresa,acao,corpo})});
      if([401,403,404].includes(resp.status)) {
        sessaoAlterada();
        throw Error(negado);
      }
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
    if(!dados.previa.bloqueado) mensagem(dados.fase2?'Fichas e unificações não alteram acessos.':'Propostas e lotes não alteram acessos.');
    montarPessoas(raiz,dados,executar);
  } catch(e){if(e.message===negado) sessaoAlterada(); else aviso.textContent=e.message;}
})();
