(function () {
  const chave = 'inicio-grupos-fechados:' + location.pathname;
  function fechados() {
    try { return new Set(JSON.parse(localStorage.getItem(chave) || '[]')); } catch (_) { return new Set(); }
  }
  function guardar(ids) {
    try { localStorage.setItem(chave, JSON.stringify([...ids])); } catch (_) {}
  }
  const apenasMenu = document.currentScript?.hasAttribute('data-apenas-menu');
  const sistema = location.pathname.split('/')[2];
  const referencias = {
    'ia-command': '/app/ia-command/admin-numeros-whatsapp.html',
    'ia-service': '/app/ia-service/numeros-autorizados.html',
    'ia-talk': '/app/ia-talk/usuarios.html',
    'ia-recruit': '/configuracoes.html',
    'master-crypto': '/app/master-crypto/configuracoes.html',
    'ia-licita': '/iahub/console-servidor?embedded=1',
  };

  async function empresaPessoas() {
    if (sistema === 'ia-talk') {
      const sessao = await window.TalkApi.get('/sessao');
      if (!sessao.usuario?.administrador_plataforma || sessao.empresa.id !== window._talkSessao?.empresa?.id) return null;
      const cadastro = await window.TalkApi.get('/empresas/' + encodeURIComponent(sessao.empresa.id));
      return cadastro.vinculo_hub?.empresa_hub_id;
    }
    if (sistema === 'ia-licita') {
      const r = await fetch('/app/ia-licita/api/sessao', {cache:'no-store'});
      const {sessao} = await r.json();
      return sessao?.papel === 'admin' ? sessao.empresa_id : null;
    }
    return window._iahubEmpresa?.id;
  }

  window.IAHubPessoasDisponivel = async function() {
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

  // Cada produto abre a rotina no próprio gerenciador de abas. O IAHub
  // autoriza o acesso e determina a empresa em todas as requisições.
  async function adicionarPessoas(nav) {
    if (!Object.hasOwn(referencias, sistema)) return;
    if (!(await window.IAHubPessoasDisponivel())) return;
    const anterior = nav.querySelector('a.nav-item[href^="/iahub/central-apis"]') ||
      nav.querySelector('a.nav-item[href="' + referencias[sistema] + '"]');
    if (!anterior || nav.querySelector('[data-atalho-pessoas]')) return;
    const admin = sistema === 'ia-talk' ? window._talkSessao?.usuario?.administrador_plataforma :
      sistema === 'ia-licita' ? window._licitaSessao?.papel === 'admin' : window._iahubUser?.role === 'admin';
    if (!admin) return;
    try {
      const acesso = await fetch('/api/iahub/pessoas', {cache:'no-store'});
      if (!acesso.ok || !(await acesso.json())?.empresa || !anterior.isConnected || nav.querySelector('[data-atalho-pessoas]')) return;
    } catch { return; }

    const link = document.createElement('a');
    link.className = 'nav-item sub';
    link.dataset.atalhoPessoas = sistema;
    link.dataset.tabId = 'iahub-pessoas';
    link.href = '/iahub/pessoas';
    link.title = 'Pessoas e acessos';
    link.innerHTML = '<span class="nav-icon" aria-hidden="true">👥</span><span class="nav-label">Pessoas e acessos</span>';
    link.addEventListener('click', async e => {
      e.preventDefault();
      e.stopPropagation();
      if (link.hasAttribute('aria-busy')) return;
      link.setAttribute('aria-busy', 'true');
      try {
        const empresa = await empresaPessoas();
        const acesso = await fetch('/api/iahub/pessoas', {cache:'no-store'});
        if (!acesso.ok) return alert('Confira a sessão e a permissão de acesso no IAHub.');
        if (!empresa || String(empresa) !== (await acesso.json()).empresa) {
          return alert('Selecione a mesma empresa no IAHub e no sistema atual antes de abrir Pessoas e acessos.');
        }
        if (sistema === 'ia-licita') window.abrirAbaLicita(link.dataset.tabId, link.title, link.pathname);
        else if (sistema === 'ia-talk') window.TalkAbas.abrir(link.pathname, link.title, '👥');
        else window.openTab(link.pathname, link.title, '👥');
        window.closeSidebarDrawer?.();
      } catch {
        alert('Não foi possível acessar o IAHub. Confira a sessão e tente novamente.');
      } finally { link.removeAttribute('aria-busy'); }
    });
    anterior.after(link);
    if (!apenasMenu) desenhar();
  }

  window.IAHubEmpresaPessoas = empresaPessoas;
  function desenhar() {
    const painel = document.getElementById('mdi-empty');
    const nav = document.querySelector('.sidebar-nav');
    if (!painel || !nav) return;
    adicionarPessoas(nav);
    if (apenasMenu) return;
    painel.replaceChildren();
    const estado = fechados();
    const barra = document.createElement('div');
    barra.className = 'inicio-barra';
    const titulo = document.createElement('h1');
    titulo.textContent = 'Início';
    barra.appendChild(titulo);
    const todos = document.createElement('button');
    todos.type = 'button';
    todos.className = 'inicio-todos';
    barra.appendChild(todos);
    painel.appendChild(barra);
    const grupos = [];
    function atualizarTodos() {
      todos.hidden = !grupos.length;
      todos.textContent = grupos.every(g => g.fechado) ? '⇕ Expandir tudo' : '⇳ Recolher tudo';
    }
    let total = 0;
    nav.querySelectorAll('.nav-section-body').forEach(body => {
      const links = [...body.querySelectorAll('a.nav-item')];
      if (!links.length) return;
      total += links.length;
      const section = document.createElement('section');
      section.className = 'inicio-grupo';
      const id = body.id;
      const grupo = { id, fechado: estado.has(id) };
      grupos.push(grupo);
      const heading = document.createElement('button');
      heading.type = 'button';
      heading.className = 'inicio-grupo-cab';
      const cabecalho = body.previousElementSibling;
      heading.textContent = (cabecalho?.querySelector('.nav-icon')?.textContent || '') + ' ' + (cabecalho?.querySelector('.nav-label')?.textContent || '');
      section.appendChild(heading);
      const grid = document.createElement('div');
      grid.className = 'inicio-cards';
      function atualizarGrupo() {
        grid.hidden = grupo.fechado;
        heading.setAttribute('aria-expanded', String(!grupo.fechado));
      }
      heading.addEventListener('click', () => {
        grupo.fechado = !grupo.fechado;
        if (grupo.fechado) estado.add(id); else estado.delete(id);
        guardar(estado);
        atualizarGrupo();
        atualizarTodos();
      });
      atualizarGrupo();
      links.forEach(link => {
        const card = document.createElement('a');
        card.className = 'inicio-card';
        card.href = link.href;
        if (link.target) { card.target = link.target; card.rel = 'noopener'; }
        const icon = document.createElement('span');
        icon.className = 'inicio-card-icon';
        icon.textContent = link.querySelector('.nav-icon')?.textContent || '';
        const text = document.createElement('span');
        text.className = 'inicio-card-text';
        const nome = document.createElement('strong');
        nome.textContent = link.querySelector('.nav-label')?.textContent || '';
        text.appendChild(nome);
        const submenu = link.closest('.submenu');
        if (submenu) {
          const sub = document.createElement('small');
          sub.textContent = submenu.previousElementSibling?.querySelector('.nav-label')?.textContent || '';
          text.appendChild(sub);
        }
        const arrow = document.createElement('span');
        arrow.textContent = '→';
        arrow.setAttribute('aria-hidden', 'true');
        card.append(icon, text, arrow);
        if (!link.target) card.addEventListener('click', e => { e.preventDefault(); link.click(); });
        grid.appendChild(card);
      });
      section.appendChild(grid);
      painel.appendChild(section);
    });
    todos.addEventListener('click', () => {
      const recolher = grupos.some(g => !g.fechado);
      grupos.forEach(g => { if (recolher) estado.add(g.id); else estado.delete(g.id); });
      guardar(estado);
      desenhar();
    });
    atualizarTodos();
    if (!total) {
      const vazio = document.createElement('p');
      vazio.textContent = 'Nenhuma rotina disponível. Contate o administrador.';
      painel.appendChild(vazio);
    }
  }
  document.addEventListener('DOMContentLoaded', async () => {
    await (window._iahubRotinasReady || Promise.resolve());
    const nav = document.querySelector('.sidebar-nav');
    document.addEventListener('licita:sessao', desenhar);
    if (['ia-service','ia-command'].includes(sistema)) document.addEventListener('iahub:menu-pessoas', desenhar);
    if (nav) { new MutationObserver(desenhar).observe(nav, { childList: true }); desenhar(); }
  });
})();
