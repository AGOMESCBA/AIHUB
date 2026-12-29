// Navegação da homologação. A autorização e a empresa são conferidas novamente no IAHub.
window.criarNavegacaoPessoas = function({produto,rotinas,extra,referencia}) {
  const pessoas = '/iahub/pessoas';
  const empresa = () => String(window._iahubEmpresa?.id || '');
  const disponivel = () => {
    if (!window._iahubPessoasDispPromise) {
      const limite = new AbortController();
      const timer = setTimeout(() => limite.abort(), 1500);
      window._iahubPessoasDispPromise = Promise.race([
        fetch('/api/iahub/pessoas/disponivel', {cache:'no-store', signal:limite.signal})
          .then(r => r.ok ? r.json() : null).then(d => d?.habilitado === true),
        new Promise(resolve => limite.signal.addEventListener('abort', () => resolve(false), {once:true}))
      ]).catch(() => false).finally(() => {
        clearTimeout(timer);
        delete window._iahubPessoasDispPromise;
      });
    }
    return window._iahubPessoasDispPromise;
  };
  const permitida = id => rotinas.has(id) && window._iahubUser?.role === 'admin' &&
    (window._iahubRotinas === null || window._iahubRotinas?.includes(rotinas.get(id)[0]));
  let sequencia = 0, consultaMenu = 0;
  async function consultar(id, atual, uso) {
    if (!permitida(id) || !atual || atual !== empresa()) return null;
    if (!(await disponivel())) return null;
    const limite = new AbortController();
    const timer = setTimeout(() => limite.abort(), 3000);
    try {
      const r = await fetch('/api/iahub/pessoas', {
        method:'POST', signal:limite.signal, cache:'no-store',
        headers:{'Content-Type':'application/json','X-IAHub-Pessoas':'1'},
        body:JSON.stringify({empresa:atual,acao:(uso?'Abrir':'Consultar')+' rotina do '+produto,corpo:{id}})
      });
      if (!r.ok) return null;
      const {resultado} = await r.json();
      return resultado?.empresa === atual && resultado.id === id ? resultado.caminho : null;
    } catch { return null; }
    finally { clearTimeout(timer); }
  }
  async function atualizarMenu() {
    const seq = ++consultaMenu, atual = empresa();
    const novo = await consultar(extra,atual,false) === 'novo';
    if (seq !== consultaMenu || atual !== empresa()) return;
    const anterior = document.querySelector('#sidebar a[href="'+rotinas.get(referencia)[1]+'"]');
    const link = document.querySelector('#sidebar [data-pessoas-extra]');
    if (!novo && link) link.remove();
    else if (novo && anterior && !link) {
      const a = anterior.cloneNode(true);
      a.dataset.pessoasExtra = extra;
      const [,url,label,icon] = rotinas.get(extra);
      a.href = url;
      a.querySelector('.nav-label').textContent = label;
      a.querySelector('.nav-icon').textContent = icon;
      anterior.after(a);
    } else return;
    document.dispatchEvent(new Event('iahub:menu-pessoas'));
  }
  function destino(id, novo) {
    const [,url,label,icon] = rotinas.get(id);
    return novo ? {url:pessoas,label:'Pessoas e acessos',icon:'👥'} : {url,label,icon};
  }
  function menu(url,atalho) {
    const seq = ++sequencia;
    const id = atalho===extra ? extra : [...rotinas].find(([,r])=>r[1]===url)?.[0];
    if (!permitida(id)) return false;
    const atual = empresa();
    consultar(id,atual,true).then(modo=>{
      if (seq !== sequencia || atual !== empresa() || !permitida(id)) return;
      if (id===extra && modo!=='novo') {
        atualizarMenu();
        return;
      }
      const t = destino(id,modo==='novo');
      window.openTab(t.url,t.label,t.icon,atual,null,id);
    });
    return true;
  }
  function oficial(id, atual) {
    ++sequencia;
    if (!permitida(id) || atual !== empresa()) return;
    const t = destino(id,false);
    window.openTab(t.url,t.label,t.icon,atual,null,null,true);
  }
  async function restaurar(saved) {
    const seq = sequencia;
    await Promise.all([window._iahubAuthReady,window._iahubRotinasReady]);
    const atual = empresa();
    const ativa = saved.active;
    const tabs = await Promise.all(saved.tabs.map(async t=>{
      const id = t.url===pessoas ? t.rotina : [...rotinas].find(([,r])=>r[1]===t.url)?.[0];
      if (!rotinas.has(id)) return t.url===pessoas && (t.rotina || !atual || String(t.empresaId)!==atual || window._iahubUser?.role!=='admin') ? null : t;
      if (!permitida(id)) return t.url!==pessoas && !t.rotina && !t.oficial && window._iahubRotinas?.includes(rotinas.get(id)[0]) ? t : null;
      if (t.oficial && t.url!==pessoas) return t;
      if (String(t.empresaId)!==atual) return t.url===pessoas?null:t;
      const modo = await consultar(id,atual,false);
      if (id===extra && modo!=='novo') return null;
      const alvo = destino(id,modo==='novo');
      if (ativa===t.k) saved.active=alvo.url+'?empresa_id='+atual;
      return {...t,...alvo,rotina:id};
    }));
    saved.tabs = tabs.filter(Boolean);
    return seq===sequencia && atual===empresa();
  }

  document.addEventListener('DOMContentLoaded',async()=>{
    await Promise.all([window._iahubAuthReady,window._iahubRotinasReady]);
    await atualizarMenu();
  });
  async function trocarEmpresa(id,abas,fechar,chipHtml) {
    const atuais = [...abas.entries()].filter(([,t])=>t.rotina && !t.oficial);
    if (atuais.length) {
      const saved = {tabs:atuais.map(([k,t])=>({url:t.url,rotina:t.rotina,k,empresaId:id}))};
      await restaurar(saved);
      if (empresa()!==String(id)) return false;
      for (const [k,t] of atuais) {
        if (abas.get(k)!==t || !t.rotina || t.oficial) continue;
        const destino = saved.tabs.find(x=>x.k===k && x.rotina===t.rotina);
        if (!destino) { fechar(k); continue; }
        Object.assign(t,{url:destino.url,label:destino.label,icon:destino.icon});
        t.chip.innerHTML = chipHtml(t.icon,t.label);
      }
    }
    return true;
  }
  return {permitida,menu,oficial,atualizarMenu,restaurar,trocarEmpresa,cancelar:()=>{ sequencia++; }};
};
