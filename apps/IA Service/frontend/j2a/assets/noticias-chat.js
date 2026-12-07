(function () {
  'use strict';
  function criar({ alvo, buscar }) {
    let itens = [], offset = 0, mais = false, carregando = false, versao = 0;
    const el = (tag, texto, classe) => { const n=document.createElement(tag); if(texto) n.textContent=texto; if(classe) n.className=classe; return n; };
    function linkSeguro(valor) { try { const u=new URL(valor); return u.protocol==='https:'&&!u.username&&!u.password&&!u.port ? u.href : null; } catch (_) { return null; } }
    function link(titulo,url) { const seguro=linkSeguro(url); if(!seguro) return null; const a=el('a',titulo); a.href=seguro; a.target='_blank'; a.rel='noopener noreferrer'; return a; }
    function cartao(n) {
      const card=el('article',null,'news-card'); card.append(el('h3',n.titulo || 'Sem título'));
      const data=/^\d{4}-\d{2}-\d{2}$/.test(n.publicada_em||'')?n.publicada_em.split('-').reverse().join('/'):'Data não informada';
      card.append(el('div',`${n.fonte || 'Fonte oficial'} · ${data}`,'news-meta'));
      const detalhes=el('details'), resumo=el('summary','Conteúdo e documentos'); detalhes.append(resumo,el('p',n.conteudo || 'Conteúdo não disponível.','news-body'));
      if(n.conteudo_limitado) detalhes.append(el('p','Conteúdo ou links limitados. Consulte a publicação original.','news-warning'));
      const links=el('div',null,'news-links'); for(const item of Array.isArray(n.links)?n.links:[]) { const a=link(item.titulo || 'Documento',item.url); if(a) links.append(a); } if(links.childElementCount) detalhes.append(el('strong','Links e documentos'),links); else detalhes.append(el('p','Nenhum link adicional informado.','news-warning'));
      card.append(detalhes); const original=link('Abrir publicação original ↗',n.url); if(original) card.append(original); return card;
    }
    function chaveData(v) { return /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : ''; }
    function compararDataDesc(a, b) {
      const da = chaveData(a.publicada_em), db = chaveData(b.publicada_em);
      if (da === db) return 0;
      if (!da) return 1;
      if (!db) return -1;
      return db < da ? -1 : 1;
    }
    function renderizar() {
      const abertos=new Set([...alvo.querySelectorAll('.news-group[open]')].map(d=>d.dataset.sistema)); alvo.replaceChildren();
      const hero=el('header',null,'news-hero'); hero.append(el('h2','Notícias de sistemas'),el('p','Atualizações oficiais para consulta, agrupadas por sistema.')); alvo.append(hero);
      if(!itens.length&&!carregando) alvo.append(el('p','Nenhuma notícia ativa encontrada para esta empresa.','news-empty'));
      const grupos=new Map(); for(const n of itens) { const sistema=n.sistema||'Outros sistemas'; if(!grupos.has(sistema)) grupos.set(sistema,[]); grupos.get(sistema).push(n); }
      for(const [sistema,noticias] of grupos) { noticias.sort(compararDataDesc); const grupo=el('details',null,'news-group'); grupo.dataset.sistema=sistema; grupo.open=abertos.has(sistema); const sum=el('summary',sistema); sum.append(el('span',`${noticias.length} notícia(s)`)); const cards=el('div',null,'news-cards'); noticias.forEach(n=>cards.append(cartao(n))); grupo.append(sum,cards); alvo.append(grupo); }
      if(carregando) alvo.append(el('p','Carregando notícias...','news-status'));
      if(mais&&!carregando) { const acoes=el('div',null,'news-actions'), botao=el('button','Carregar mais','secondary-button'); botao.type='button'; botao.addEventListener('click',()=>carregar(false)); acoes.append(botao); alvo.append(acoes); }
    }
    async function carregar(reiniciar=true) {
      if(reiniciar) { versao++; itens=[]; offset=0; mais=false; carregando=false; }
      if(carregando) return; const atual=versao; carregando=true; renderizar();
      try { const resposta=await buscar(offset); if(atual!==versao) return; itens.push(...resposta.itens); offset=resposta.proximoOffset; mais=resposta.mais; }
      catch(e) { if(atual!==versao) return; carregando=false; renderizar(); alvo.append(el('p',`Não foi possível carregar as notícias: ${e.message}`,'news-status')); return; }
      if(atual===versao) { carregando=false; renderizar(); }
    }
    function limpar() { versao++; itens=[]; offset=0; mais=false; carregando=false; alvo.replaceChildren(); }
    return { carregar, limpar };
  }
  window.IaNoticiasChat={ criar };
})();
