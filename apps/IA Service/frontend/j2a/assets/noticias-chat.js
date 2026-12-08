(function () {
  'use strict';
  function criar({ alvo, buscar, buscarFontes }) {
    let itens = [], offset = 0, mais = false, carregando = false, versao = 0;
    let fontes = [], carregandoFontes = false, fontesCarregadas = false, erroFontes = '', aba = 'noticias';
    const el = (tag, texto, classe) => { const n=document.createElement(tag); if(texto) n.textContent=texto; if(classe) n.className=classe; return n; };
    function linkSeguro(valor) { try { const u=new URL(valor); return u.protocol==='https:'&&!u.username&&!u.password&&!u.port ? u.href : null; } catch (_) { return null; } }
    function link(titulo,url) { const seguro=linkSeguro(url); if(!seguro) return null; const a=el('a',titulo); a.href=seguro; a.target='_blank'; a.rel='noopener noreferrer'; return a; }
    function cartao(n) {
      const card=el('article',null,'news-card'); card.append(el('h3',n.titulo || 'Sem título'));
      const data=/^\d{4}-\d{2}-\d{2}$/.test(n.publicada_em||'')?n.publicada_em.split('-').reverse().join('/'):'Data não informada';
      card.append(el('div',`Fonte: ${n.fonte || 'Fonte oficial'} · ${data}`,'news-meta'));
      const detalhes=el('details'), resumo=el('summary','Conteúdo e documentos'); detalhes.append(resumo,el('p',n.conteudo || 'Conteúdo não disponível.','news-body'));
      if(n.conteudo_limitado) detalhes.append(el('p','Conteúdo ou links limitados. Consulte a publicação original.','news-warning'));
      const links=el('div',null,'news-links'); for(const item of Array.isArray(n.links)?n.links:[]) { const a=link(item.titulo || 'Documento',item.url); if(a) links.append(a); } if(links.childElementCount) detalhes.append(el('strong','Links e documentos'),links); else detalhes.append(el('p','Nenhum link adicional informado.','news-warning'));
      card.append(detalhes); const original=link('Abrir publicação original ↗',n.url); if(original) card.append(original); return card;
    }
    function cartaoFonte(f) {
      const card=el('article',null,'news-card'); card.append(el('h3',f.nome || 'Fonte sem nome'));
      const badges=el('div',null,'news-badges');
      badges.append(
        el('span',f.ativa ? 'Ativa para agendamento' : 'Desligada',`news-badge${f.ativa ? '' : ' inativa'}`),
        el('span',f.enviarSemData ? 'Envia sem data' : 'Não envia sem data',`news-badge${f.enviarSemData ? '' : ' inativa'}`)
      );
      card.append(badges);
      if(f.observacao) card.append(el('p',f.observacao,'news-meta'));
      const original=link(f.url || 'Abrir fonte ↗',f.url); if(original) card.append(original);
      return card;
    }
    function chaveData(v) { return /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : ''; }
    function compararDataDesc(a, b) {
      const da = chaveData(a.publicada_em), db = chaveData(b.publicada_em);
      if (da === db) return 0;
      if (!da) return 1;
      if (!db) return -1;
      return db < da ? -1 : 1;
    }
    function barraAbas() {
      const nav=el('div',null,'news-tabs'); nav.setAttribute('role','tablist');
      const defs=[['noticias','Notícias'],['fontes','Fontes']];
      for(const [id,rotulo] of defs) {
        const b=el('button',rotulo,`news-tab${aba===id?' ativo':''}`);
        b.type='button'; b.setAttribute('role','tab'); b.setAttribute('aria-selected',String(aba===id));
        b.addEventListener('click',()=>{ if(aba===id) return; aba=id; renderizar(); if(aba==='fontes'&&!fontesCarregadas&&!carregandoFontes) carregarFontes(); });
        nav.append(b);
      }
      return nav;
    }
    function renderizar() {
      const abertos=new Set([...alvo.querySelectorAll('.news-group[open]')].map(d=>`${d.dataset.aba||''}:${d.dataset.sistema||''}`)); alvo.replaceChildren();
      const hero=el('header',null,'news-hero'); hero.append(el('h2','Notícias de sistemas'),el('p',aba==='fontes'?'Fontes oficiais cadastradas para monitoramento, agrupadas por sistema.':'Atualizações oficiais para consulta, agrupadas por sistema.')); alvo.append(hero);
      if(typeof buscarFontes==='function') alvo.append(barraAbas());
      if(aba==='fontes') {
        if(!fontes.length&&!carregandoFontes&&!erroFontes) alvo.append(el('p','Nenhuma fonte cadastrada para esta empresa.','news-empty'));
        const grupos=new Map(); for(const f of fontes) { const sistema=f.sistema||'Outros sistemas'; if(!grupos.has(sistema)) grupos.set(sistema,[]); grupos.get(sistema).push(f); }
        for(const [sistema,listaFontes] of grupos) { const grupo=el('details',null,'news-group'); grupo.dataset.aba='fontes'; grupo.dataset.sistema=sistema; grupo.open=abertos.has(`fontes:${sistema}`); const sum=el('summary',sistema); sum.append(el('span',`${listaFontes.length} fonte(s)`)); const cards=el('div',null,'news-cards'); listaFontes.forEach(f=>cards.append(cartaoFonte(f))); grupo.append(sum,cards); alvo.append(grupo); }
        if(carregandoFontes) alvo.append(el('p','Carregando fontes...','news-status'));
        if(erroFontes) alvo.append(el('p',`Não foi possível carregar as fontes: ${erroFontes}`,'news-status'));
        return;
      }
      if(!itens.length&&!carregando) alvo.append(el('p','Nenhuma notícia ativa encontrada para esta empresa.','news-empty'));
      const grupos=new Map(); for(const n of itens) { const sistema=n.sistema||'Outros sistemas'; if(!grupos.has(sistema)) grupos.set(sistema,[]); grupos.get(sistema).push(n); }
      for(const [sistema,noticias] of grupos) { noticias.sort(compararDataDesc); const grupo=el('details',null,'news-group'); grupo.dataset.aba='noticias'; grupo.dataset.sistema=sistema; grupo.open=abertos.has(`noticias:${sistema}`); const sum=el('summary',sistema); sum.append(el('span',`${noticias.length} notícia(s)`)); const cards=el('div',null,'news-cards'); noticias.forEach(n=>cards.append(cartao(n))); grupo.append(sum,cards); alvo.append(grupo); }
      if(carregando) alvo.append(el('p','Carregando notícias...','news-status'));
      if(mais&&!carregando) { const acoes=el('div',null,'news-actions'), botao=el('button','Carregar mais','secondary-button'); botao.type='button'; botao.addEventListener('click',()=>carregar(false)); acoes.append(botao); alvo.append(acoes); }
    }
    async function carregarFontes() {
      if(typeof buscarFontes!=='function'||carregandoFontes) return;
      const atual=versao; carregandoFontes=true; erroFontes=''; renderizar();
      try { const resposta=await buscarFontes(); if(atual!==versao) return; fontes=Array.isArray(resposta?.itens)?resposta.itens:[]; fontesCarregadas=true; }
      catch(e) { if(atual!==versao) return; erroFontes=e.message||'erro inesperado'; }
      if(atual===versao) { carregandoFontes=false; renderizar(); }
    }
    async function carregar(reiniciar=true) {
      if(reiniciar) { versao++; itens=[]; offset=0; mais=false; carregando=false; fontes=[]; carregandoFontes=false; fontesCarregadas=false; erroFontes=''; }
      if(aba==='fontes'&&reiniciar) { await carregarFontes(); return; }
      if(carregando) return; const atual=versao; carregando=true; renderizar();
      try { const resposta=await buscar(offset); if(atual!==versao) return; itens.push(...resposta.itens); offset=resposta.proximoOffset; mais=resposta.mais; }
      catch(e) { if(atual!==versao) return; carregando=false; renderizar(); alvo.append(el('p',`Não foi possível carregar as notícias: ${e.message}`,'news-status')); return; }
      if(atual===versao) { carregando=false; renderizar(); }
    }
    function limpar() { versao++; itens=[]; offset=0; mais=false; carregando=false; fontes=[]; carregandoFontes=false; fontesCarregadas=false; erroFontes=''; aba='noticias'; alvo.replaceChildren(); }
    return { carregar, limpar };
  }
  window.IaNoticiasChat={ criar };
})();
