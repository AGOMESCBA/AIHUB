// IA Talk — abas internas do shell (mesmo visual e classes .mdi-* do IA
// Service/IA Command). Versão enxuta: abrir, ativar, fechar, reordenar
// arrastando e lembrar as abas na sessão do navegador.
//
// Empresa por aba, como no IA Command e no IA Service: cada aba tem a sua
// (faixa "🏢 Nome ▼" abaixo das abas) e a mesma tela pode ficar aberta em duas
// empresas. Trocar na faixa muda só aquela aba; trocar no cabeçalho muda todas.
// O iframe leva a empresa em data-empresa; talk-api.js a envia em toda chamada
// e o servidor confere o acesso. Tela do IAHub recebe ?empresa_id= (id do IAHub).
//
// Dentro de uma tela (iframe): window.top.TalkAbas.abrir(url, rotulo, icone)
(function () {
  const CHAVE = 'talk_abas';
  const SEGUE_CABECALHO = ['/iahub/pessoas']; // o IAHub decide a empresa pela sessão: não troca na aba
  const abas = [];   // { url, rotulo, icone, empresaId, iframe, botao }
  let ativa = null;

  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  // As do IA Talk e, depois, as demais da pessoa no IAHub ("hub:<id>"): estas só abrem tela do IAHub.
  const empresas = () => {
    const doTalk = window._talkSessao?.empresas_disponiveis || [];
    const conhecidas = new Set(doTalk.map(e => Number(e.hub_empresa_id)));
    return [...doTalk, ...(window._empresasHub || []).filter(e => !conhecidas.has(e.id)).map(e => ({ id: `hub:${e.id}`, nome: e.nome, hub_empresa_id: e.id }))];
  };
  const podeAbrir = (url, empresaId) => !String(empresaId).startsWith('hub:') || url.startsWith('/iahub/');
  const doCabecalho = () => String(window._talkSessao?.empresa?.id || '');
  const empresaDe = (id) => empresas().find(e => String(e.id) === String(id)) || (String(id) === doCabecalho() ? window._talkSessao.empresa : null);
  const segueCabecalho = (url) => SEGUE_CABECALHO.includes(url.split('?')[0]);
  const achar = (url, empresaId) => abas.find(a => a.url === url && a.empresaId === empresaId);

  function enderecoDe(aba) {
    if (!aba.url.startsWith('/iahub/') || segueCabecalho(aba.url)) return aba.url;
    // Sem vínculo com o IAHub vai 0: a tela avisa, em vez de usar outra empresa.
    return `${aba.url}${aba.url.includes('?') ? '&' : '?'}empresa_id=${empresaDe(aba.empresaId)?.hub_empresa_id || 0}`;
  }

  function carregar(aba) {
    aba.iframe.dataset.empresa = aba.empresaId;
    aba.iframe.src = enderecoDe(aba);
  }

  // ── Faixa da empresa da aba ────────────────────────────────────────────────
  function menuEmpresa(aberto, devolverFoco = false) {
    $('mdi-emp-menu').hidden = !aberto;
    $('mdi-emp-btn').setAttribute('aria-expanded', String(aberto));
    if (aberto) $('mdi-emp-menu').querySelector('button')?.focus();
    else if (devolverFoco) $('mdi-emp-btn').focus();
  }

  function atualizarFaixa() {
    menuEmpresa(false);
    const atual = ativa && empresaDe(ativa.empresaId);
    $('mdi-emp-bar').hidden = !atual;
    if (!atual) return;
    const fixa = segueCabecalho(ativa.url);
    const btn = $('mdi-emp-btn');
    btn.disabled = fixa;
    btn.title = !fixa ? `${atual.nome}: clique para trocar a empresa desta aba` : `Empresa desta aba: ${atual.nome}`;
    btn.innerHTML = `<span aria-hidden="true">🏢</span><span class="mdi-emp-nome">${esc(atual.nome)}</span>${!fixa ? '<span class="mdi-emp-seta" aria-hidden="true">▼</span>' : ''}`;
    $('mdi-emp-menu').innerHTML = window.IAHEmpresaAba.itens(empresas().map(e => ({ ...e, motivo: podeAbrir(ativa.url, e.id) ? '' : 'IA Talk não liberado para esta empresa' })), ativa.empresaId);
  }

  function trocarEmpresa(aba, empresaId) {
    menuEmpresa(false);
    if (aba.empresaId === empresaId || !podeAbrir(aba.url, empresaId)) return;
    if (aba.iframe.contentWindow?._podeTrocarEmpresa?.() === false) return; // tela com alteração não salva
    const repetida = achar(aba.url, empresaId);
    aba.empresaId = empresaId;
    carregar(aba);
    if (repetida) fechar(repetida);
    ativar(aba);
  }

  // Troca no cabeçalho: todas as abas acompanham (o shell recarrega em seguida).
  function trocarTodas(empresaId) {
    const vistas = new Set();
    const lista = [ativa, ...abas.filter(a => a !== ativa)].filter(a => a && !vistas.has(a.url) && vistas.add(a.url));
    for (const a of abas) a.empresaId = String(empresaId);
    salvar(abas.filter(a => lista.includes(a)));
  }

  function salvar(lista = abas) {
    try {
      sessionStorage.setItem(CHAVE, JSON.stringify({ abas: lista.map(a => ({ url: a.url, rotulo: a.rotulo, icone: a.icone, empresa: a.empresaId, rotina: a.rotina, oficial: a.oficial })), ativa: ativa?.url || null, ativaEmpresa: ativa?.empresaId || null }));
    } catch (_) { /* sem sessionStorage */ }
  }

  function tema(iframe) {
    try {
      const escuro = document.documentElement.getAttribute('data-theme') === 'dark';
      const doc = iframe.contentDocument;
      if (escuro) doc.documentElement.setAttribute('data-theme', 'dark');
      else doc.documentElement.removeAttribute('data-theme');
    } catch (_) { /* outra origem: não ocorre no Talk */ }
  }

  // Sem aba ativa = tela Início (cards do menu, packages/ui/frontend/js/inicio-sistemas.js).
  function atualizarVazio() {
    $('mdi-empty').hidden = !!ativa;
    const tit = $('shell-title');
    if (tit) tit.textContent = ativa ? ativa.rotulo : 'Início';
    document.title = ativa ? `${ativa.rotulo} · IA Talk` : 'IA Talk';
    atualizarFaixa();
    atualizarRolagem();
  }

  function mostrarInicio() { ativar(null); }

  function ativar(aba) {
    ++navegacao; // Uma consulta lenta da chave não deve reabrir uma rotina após outro clique.
    ativa = aba;
    for (const a of abas) {
      const sel = a === aba;
      a.iframe.classList.toggle('active', sel);
      a.botao.classList.toggle('active', sel);
      a.botao.setAttribute('aria-selected', String(sel));
    }
    aba?.botao.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    document.querySelectorAll('#sidebar a.nav-item').forEach(l => l.classList.toggle('active', !!aba && new URL(l.href, location.origin).pathname + new URL(l.href, location.origin).search === aba.url));
    atualizarVazio();
    salvar();
  }

  function fechar(aba) {
    const i = abas.indexOf(aba);
    if (i < 0) return;
    abas.splice(i, 1);
    aba.iframe.remove();
    aba.botao.remove();
    if (ativa === aba) ativar(abas[i] || abas[i - 1] || null);
    else { atualizarVazio(); salvar(); }
  }

  // Sem empresa informada: a da aba ativa (uma tela abrindo outra). O menu informa a do cabeçalho.
  function abrir(url, rotulo, icone = '📄', { ativarAba = true, empresa, rotina, oficial } = {}) {
    const pedida = segueCabecalho(url) ? doCabecalho() : String(empresa || ativa?.empresaId || doCabecalho());
    const empresaId = empresaDe(pedida) && podeAbrir(url, pedida) ? pedida : doCabecalho();
    const existente = achar(url, empresaId);
    if (existente) {
      if (rotina || oficial) Object.assign(existente,{rotina,oficial});
      if (ativarAba) ativar(existente); return existente; }

    const iframe = document.createElement('iframe');
    iframe.className = 'mdi-iframe';
    iframe.title = rotulo;
    iframe.addEventListener('load', () => tema(iframe));

    const botao = document.createElement('div');
    botao.className = 'mdi-tab';
    botao.setAttribute('role', 'tab');
    botao.tabIndex = 0;
    botao.draggable = true;
    botao.innerHTML = `<span class="mdi-tab-icon" aria-hidden="true">${esc(icone)}</span><span class="mdi-tab-label">${esc(rotulo)}</span>
      <span class="mdi-tab-close" role="button" aria-label="Fechar ${esc(rotulo)}" title="Fechar">×</span>`;
    $('mdi-tabbar').appendChild(botao);

    const aba = { url, rotulo, icone, empresaId, iframe, botao, rotina, oficial };
    abas.push(aba);
    carregar(aba);
    $('mdi-content').appendChild(iframe);
    botao.addEventListener('click', (e) => { if (e.target.closest('.mdi-tab-close')) fechar(aba); else ativar(aba); });
    botao.addEventListener('auxclick', (e) => { if (e.button === 1) fechar(aba); });
    botao.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ativar(aba); }
      if (e.key === 'Delete') fechar(aba);
    });
    botao.addEventListener('dragstart', () => { botao.classList.add('dragging'); });
    botao.addEventListener('dragend', () => {
      botao.classList.remove('dragging');
      const ordem = [...$('mdi-tabbar').children];
      abas.sort((a, b) => ordem.indexOf(a.botao) - ordem.indexOf(b.botao));
      salvar();
    });
    if (ativarAba) ativar(aba); else { atualizarVazio(); salvar(); }
    return aba;
  }

  function atualizarRolagem() {
    const barra = $('mdi-tabbar');
    const sobra = barra.scrollWidth > barra.clientWidth + 1;
    $('mdi-scroll-left').style.display = sobra ? 'flex' : 'none';
    $('mdi-scroll-right').style.display = sobra ? 'flex' : 'none';
  }

  const cadastros = {
    'talk-usuarios': ['/app/ia-talk/usuarios.html','Usuários e papéis','👥'],
  };
  let navegacao = 0;
  async function centralAtiva(id, empresa, signal, uso) {
    const sessao = window._talkSessao;
    if (!sessao.rotinas?.includes(id) || !window.IAHubEmpresaPessoas) return false;
    const hub = await window.IAHubEmpresaPessoas();
    if (signal.aborted || !hub || empresa !== doCabecalho()) return false;
    const resp = await fetch('/api/iahub/pessoas', {
      method:'POST', signal, headers:{'Content-Type':'application/json','X-IAHub-Pessoas':'1'},
      body:JSON.stringify({empresa:String(hub),acao:uso?'Abrir rotina do Talk':'Consultar rotina do Talk',corpo:{id}}),
    });
    const decisao = resp.ok && (await resp.json()).resultado;
    return decisao?.empresa === String(hub) && decisao.id === id && decisao.caminho === 'novo';
  }

  // Volta ao formulário oficial pela aba da mesma empresa, sem passar novamente pelo menu.
  async function abrirCadastro(id, hub, usuario) {
    const empresa = doCabecalho();
    if (window._talkSessao?.origem !== 'hub' || !Object.hasOwn(cadastros,id) ||
        !window._talkSessao.rotinas?.includes(id)) return;
    const seq = ++navegacao;
    const codigo = await window.IAHubEmpresaPessoas().catch(() => null);
    if (seq !== navegacao) return;
    if (!codigo || String(codigo) !== hub || empresa !== doCabecalho()) {
      alert('Confira a empresa ativa e reabra Pessoas e acessos.');
      return;
    }
    const [url, titulo, icone] = cadastros[id];
    const consulta = id === 'talk-usuarios' && usuario ? '?id=' + encodeURIComponent(usuario) : '';
    abrir(url + consulta, titulo, icone, {empresa,oficial:true});
  }

  const disponivelCentral = async () => {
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
  const usaCentral = () => window._talkSessao?.origem === 'hub' &&
    window._talkSessao.usuario?.administrador_plataforma;
  async function consultarChave(id,empresa,uso=false){
    if (!(await disponivelCentral())) return false;
    const limite = new AbortController();
    let timer;
    try {
      return await Promise.race([
        centralAtiva(id,empresa,limite.signal,uso).catch(() => false),
        new Promise(resolve => { timer = setTimeout(() => resolve(false),4000); }),
      ]);
    } finally {
      clearTimeout(timer);
      limite.abort();
    }
  }
  async function restaurar(salvo){
    const seq = navegacao;
    const empresa = doCabecalho();
    const lista = await Promise.all(salvo.abas.map(async a=>{
      const rota=String(a.url).split(/[?#]/)[0];
      const id=rota==='/iahub/pessoas'?a.rotina:rota==='/app/ia-talk/setores.html'?'talk-setores':
        Object.keys(cadastros).find(k=>cadastros[k][0]===rota);
      if(!id) return a;
      if(!window._talkSessao.rotinas?.includes(id)) return null;
      if(id==='talk-setores'&&rota==='/iahub/pessoas')
        return {...a,url:'/app/ia-talk/setores.html',rotulo:'Setores e respostas',icone:'🗂'};
      if(a.oficial || a.url!==rota || !Object.hasOwn(cadastros,id) || String(a.empresa||empresa)!==empresa) return a;
      if(await consultarChave(id,empresa)) return {...a,url:'/iahub/pessoas',rotulo:'Pessoas e acessos',icone:'👥',rotina:id};
      const [url,rotulo,icone]=cadastros[id];
      return {...a,url,rotulo,icone,rotina:id};
    }));
    if(seq!==navegacao || empresa!==doCabecalho()) return;
    let destino=null;
    for(const [i,a] of lista.entries()){
      if(!a) continue;
      const aba=abrir(a.url,a.rotulo,a.icone,{ativarAba:false,empresa:a.empresa||empresa,rotina:a.rotina,oficial:a.oficial});
      if(salvo.abas[i].url===salvo.ativa && (!salvo.ativaEmpresa||String(a.empresa)===String(salvo.ativaEmpresa))) destino=aba;
    }
    ativar(destino);
  }

  function iniciar({ inicial } = {}) {
    const barra = $('mdi-tabbar');
    barra.addEventListener('dragover', (e) => {
      e.preventDefault();
      const arrastando = barra.querySelector('.dragging');
      const depois = [...barra.querySelectorAll('.mdi-tab:not(.dragging)')].find(t => e.clientX < t.getBoundingClientRect().left + t.offsetWidth / 2);
      if (arrastando) barra.insertBefore(arrastando, depois || null);
    });
    $('mdi-scroll-left').addEventListener('click', () => barra.scrollBy({ left: -240, behavior: 'smooth' }));
    $('mdi-scroll-right').addEventListener('click', () => barra.scrollBy({ left: 240, behavior: 'smooth' }));
    window.addEventListener('resize', atualizarRolagem);

    $('mdi-emp-btn').addEventListener('click', () => menuEmpresa($('mdi-emp-menu').hidden));
    $('mdi-emp-menu').addEventListener('click', (e) => { const id = e.target.closest('button[data-id]')?.dataset.id; if (id && ativa) trocarEmpresa(ativa, id); });
    document.addEventListener('click', (e) => { if (!e.target.closest('#mdi-emp-bar') && !$('mdi-emp-menu').hidden) menuEmpresa(false); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('mdi-emp-menu').hidden) menuEmpresa(false, true); });
    window.addEventListener('blur', () => menuEmpresa(false)); // clique dentro da tela (iframe)

    // Clique no menu abre aba (em vez de navegar a janela).
    document.getElementById('sidebar').addEventListener('click', async (e) => {
      const link = e.target.closest('a.nav-item');
      if (!link) return;
      e.preventDefault();
      const u = new URL(link.href, location.origin);
      const seq = ++navegacao;
      const empresa = doCabecalho();
      const id = link.dataset.rotina;
      // A sessão por telefone e o ambiente publicado mantêm a abertura síncrona original.
      if (usaCentral() && Object.hasOwn(cadastros,id) && u.pathname === cadastros[id][0] && !u.search) {
        const novo = await consultarChave(id,empresa,true);
        if (seq !== navegacao || empresa !== doCabecalho()) return;
        if (novo) {
          abrir('/iahub/pessoas','Pessoas e acessos','👥',{empresa,rotina:id});
          window.closeSidebarDrawer?.();
          return;
        }
      }
      abrir(u.pathname + u.search, link.querySelector('.nav-label')?.textContent.trim() || u.pathname, link.querySelector('.nav-icon')?.textContent.trim(), { empresa: doCabecalho() });
      window.closeSidebarDrawer?.();
    });

    let salvo = null;
    try { salvo = JSON.parse(sessionStorage.getItem(CHAVE) || 'null'); } catch (_) { /* nada salvo */ }
    if (salvo?.abas?.length) {
      if(usaCentral()) { restaurar(salvo); return; }
      salvo.abas.forEach(a => abrir(a.url, a.rotulo, a.icone, { ativarAba: false, empresa: a.empresa || doCabecalho() }));
      ativar(salvo.ativa ? (achar(salvo.ativa, String(salvo.ativaEmpresa)) || abas.find(a => a.url === salvo.ativa) || null) : null);
    } else if (inicial) {
      abrir(inicial.url, inicial.rotulo, inicial.icone);
    }
    atualizarVazio();
  }

  function recarregarTodas() { abas.forEach(carregar); }
  function propagarTema() { abas.forEach(a => tema(a.iframe)); }

  window.mostrarInicio = mostrarInicio; // mesmo nome dos outros produtos
  window.TalkAbas = { iniciar, abrir, abrirCadastro, mostrarInicio, fechar: (url) => { const a = abas.find(x => x.url === url); if (a) fechar(a); }, recarregarTodas, trocarTodas, propagarTema };
})();
