'use strict';
(async()=>{
  await window._iahubAuthReady;
  const conteudo=document.querySelector('.page-content');
  const topo=document.querySelector('.topbar-title');
  topo.textContent=innerWidth<650?'Pessoas':'Pessoas e acessos';
  topo.style.fontSize=innerWidth<650?'13px':'15px';
  const seletor=document.createElement('select');
  seletor.setAttribute('aria-label','Empresa da simulação');
  seletor.style.cssText='color:var(--text-hi);background:var(--bg-card);padding:6px;border:1px solid var(--border);border-radius:8px';
  const raiz=document.createElement('div');
  const faixa=document.createElement('div');
  faixa.setAttribute('role','status');
  const informar=(msg='')=>{faixa.textContent='Ambiente isolado · Dados fictícios'+(msg?' · '+msg:'');};
  informar();
  conteudo.replaceChildren(faixa,raiz);
  async function chamar(empresa,acao,corpo) {
    const res=await fetch('/laboratorio',{method:'POST',headers:{'Content-Type':'application/json',
      'X-Laboratorio':sessionStorage.getItem('laboratorio') || ''},body:JSON.stringify({empresa,acao,corpo})});
    if(res.status===401) throw Error('Use o endereço completo exibido pelo servidor local.');
    const json=await res.json();
    if(!res.ok) throw Error(json.erro);
    return json.resultado;
  }
  try {
    const empresas=await chamar(null,'Empresas');
    empresas.forEach(d=>seletor.add(new Option(d.nome,d.empresa)));
    const anterior=document.querySelector('#_empresa-btn');
    if(anterior) anterior.replaceWith(seletor);
    else topo.after(seletor);
    let desmontar, rodada=0;
    seletor.onchange=async()=>{
      desmontar?.();
      raiz.replaceChildren();
      informar();
      const empresa=seletor.value, atual=++rodada;
      try {
        const dados=await chamar(empresa,'Listar');
        if(atual!==rodada) return;
        desmontar=montarPessoas(raiz,dados,async(acao,corpo)=>{
          if(atual!==rodada) return;
          const resultado=await chamar(empresa,acao,corpo);
          if(atual!==rodada) throw Error('Empresa alterada.');
          if(typeof resultado==='string') informar(resultado);
          return resultado;
        });
      } catch(e){if(atual===rodada) informar(e.message);}
    };
    await seletor.onchange();
  } catch(e){informar(e.message);}
})();
