(function () {
  const PIN_KEY = 'iasvc_sidebar_pinned';

  // Ajuda das telas: botão "Ajuda" + gaveta lateral (padrão IA Command),
  // componente único em packages/ui (/js/ajuda-tela.js). A classe no <html>
  // esconde o <details> antigo até o componente montar; se falhar, ele volta.
  if (!window.IAHubAjudaTela && !document.querySelector('script[data-ajuda-tela]')) {
    document.documentElement.classList.add('ajuda-tela-carregando');
    const s = document.createElement('script');
    s.src = '/js/ajuda-tela.js?v=20261210';
    s.dataset.ajudaTela = '1';
    const liberar = () => document.documentElement.classList.remove('ajuda-tela-carregando');
    s.onload = liberar; s.onerror = liberar;
    document.head.appendChild(s);
  }
  // Botões "Atualizar" giram o ícone enquanto a tela busca os dados (componente único).
  if (!window.IAHubBotaoAtualizar && !document.querySelector('script[data-botao-atualizar]')) {
    const s = document.createElement('script');
    s.src = '/js/botao-atualizar.js?v=20261211';
    s.dataset.botaoAtualizar = '1';
    document.head.appendChild(s);
  }

  // Radar SEMPRE abre pela tela de login externo por WhatsApp (2026-09,
  // decisão explícita do usuário) — mesmo para quem já está logado no
  // IAHub. Motivo: o cookie de sessão do Hub não é confiavelmente enviado
  // ao abrir uma nova aba via target="_blank" em todos os navegadores
  // testados (bug nunca resolvido trocando sameSite strict->lax), então a
  // nova aba caía em /login.html sem sessão. O login externo (token próprio
  // do IA Service, já validado ponta a ponta) não depende de cookie
  // cruzando abas — sempre funciona, ao custo de pedir o código do
  // WhatsApp mais uma vez ao abrir o Radar numa aba nova.
  //
  // 2026-09 (2ª mudança): a URL deixou de levar a empresa no path
  // (/entrar-servico/:slug) — login é só por telefone agora, o próprio
  // sistema descobre a(s) empresa(s) daquele número (ver
  // login-externo-service.listarEmpresasDoTelefone) e permite trocar dentro
  // do chat. Não depende mais de window._iahubEmpresa para montar o link.
  function radarHref() {
    return '/entrar-servico';
  }

  const MENU = [
    {
      id: 'operacao', label: 'Operação', icon: '⚡', defaultOpen: true,
      items: [
        // href resolvido em navItemHtml() (chamado de dentro de buildNav,
        // já depois de window._iahubEmpresa estar populado) — calcular aqui
        // no topo do módulo sempre cairia no fallback, pois auth.js ainda
        // não terminou o fetch assíncrono da empresa neste ponto.
        { id: 'svc-radar',        label: 'Radar de Chamados', hrefDinamico: radarHref,                    icon: '📡', novaGuia: true },
        // Mesma permissão da Base Histórica (as APIs da Jaade ficam em /api/ia-service/base-historica).
        { id: 'svc-jaade-pa', rotina: 'svc-base-historica', label: 'Jaade - Atendimento Inteligente', href: '/app/ia-service/jaade-primeiro-atendimento.html', icon: '🤖' },
        { id: 'svc-ia-talk-atendimento', rotina: 'svc-atendimentos', label: 'Atendimento (IA Talk)', href: '/app/ia-service/ia-talk-atendimento.html', icon: '🎧' },
        { id: 'svc-atendimentos', label: 'Atendimentos',      href: '/app/ia-service/atendimentos.html', icon: '💬' },
        { id: 'svc-homologacao',  label: 'Homologação da IA', href: '/app/ia-service/homologacao.html',  icon: '📊' },
      ],
    },
    {
      id: 'auditoria', label: 'Auditoria', icon: '🛡', defaultOpen: false,
      items: [
        { id: 'svc-monitor-acessos', label: 'Monitor de Acessos', href: '/app/ia-service/monitor-acessos.html', icon: '🛰' },
        // Mesma permissão do Monitor (a API do histórico exige svc-monitor-acessos).
        { id: 'svc-historico-acessos', rotina: 'svc-monitor-acessos', label: 'Histórico de Acessos', href: '/app/ia-service/historico-acessos.html', icon: '🕘' },
        { id: 'svc-console-servidor',  somenteAdmin: true,            label: 'Console do Servidor',  href: '/iahub/console-servidor',                  icon: '🖥' },
      ],
    },
    {
      id: 'agendamento', label: 'Notícias e Mensagens', icon: '📰', defaultOpen: false,
      items: [
        { id: 'svc-noticias', label: 'Central de Notícias', href: '/app/ia-service/noticias.html', icon: '📰' },
        { id: 'svc-listas-destinatarios', rotina: 'svc-numeros-autorizados', label: 'Grupos de Usuários', href: '/app/ia-service/grupos-usuarios.html', icon: '👥' },
        { id: 'svc-numeros-autorizados', label: 'Números Autorizados', href: '/app/ia-service/numeros-autorizados.html', icon: '📱' },
        { id: 'svc-noticias-agendamento', label: 'Agendamento', href: '/app/ia-service/noticias-agendamento.html', icon: '⏱' },
      ],
    },
    {
      id: 'integracoes', label: 'Integrações', icon: '🔗', defaultOpen: false,
      items: [
        { id: 'svc-base-historica', label: 'Base Histórica', href: '/app/ia-service/base-historica.html', icon: '🗂' },
        // Mesma tela da IA Gestão, igual em todos os sistemas. Só administrador do IAHub.
        { id: 'svc-central-apis', somenteAdmin: true, label: 'Central de APIs', href: '/iahub/central-apis?embedded=1', icon: '🔌' },
      ],
    },
    {
      id: 'configuracao', label: 'Configuração', icon: '⚙', defaultOpen: false,
      items: [
        // Mesma permissão do Monitor (a API exige svc-monitor-acessos).
        { id: 'svc-limpeza-anexos', rotina: 'svc-monitor-acessos', label: 'Limpeza de Anexos (LGPD)', href: '/app/ia-service/limpeza-anexos.html', icon: '🧹' },
        { id: 'svc-config-ia',   label: 'Configuração de IA', href: '/app/ia-service/config-ia.html', icon: '🤖' },
        // Tela Jobs do serviço IAHub-Jobs (a mesma da IA Gestão, filtrada no IA
        // Service). Controla o servidor inteiro: só administrador do IAHub, não
        // é rotina liberável por empresa (fica fora da tela de permissões).
        { id: 'svc-jobs', somenteAdmin: true, label: 'Jobs', href: '/app/ia-service/jobs.html', icon: '⏱' },
      ],
    },
  ];

  const curPath = location.pathname;

  function isActive(href) {
    const hrefPath = href.split('?')[0];
    return curPath === hrefPath || curPath.endsWith(hrefPath);
  }

  function itemsContainActive(items) {
    return items.some(i => {
      const href = i.hrefDinamico ? i.hrefDinamico() : i.href;
      return href && !i.novaGuia && isActive(href);
    });
  }

  function filtrarMenu(rotinas) {
    const admin = window._iahubUser?.role === 'admin';
    return MENU.map(section => ({
      ...section,
      items: section.items.filter(item => (item.somenteAdmin ? admin : rotinas === null || rotinas.includes(item.rotina || item.id))),
    })).filter(section => section.items.length > 0);
  }

  function navItemHtml(item) {
    // Radar abre em nova guia SEMPRE pela tela de login externo (ver
    // radarHref acima) — não é mais "página do sistema", nunca fica
    // "ativo" no menu (não há como saber se a aba externa está de fato no
    // Radar). Os outros itens continuam navegando na mesma aba.
    const href = item.hrefDinamico ? item.hrefDinamico() : item.href;
    const active = href && isActive(href) && !item.novaGuia;
    const cls = ['nav-item', 'sub', active ? 'active' : ''].filter(Boolean).join(' ');
    const targetAttr = item.novaGuia ? ' target="_blank" rel="noopener"' : '';
    return `<a href="${href}" class="${cls}"${targetAttr}>
      <span class="nav-icon">${item.icon}</span>
      <span class="nav-label"${item.id === 'svc-jaade-pa' ? ' style="white-space:normal;line-height:1.25;text-wrap:balance"' : ''}>${item.label}</span>
    </a>`;
  }

  function sectionHtml(section, isOpen) {
    const openCls    = isOpen ? ' open' : '';
    const itemsHtml  = section.items.map(item => navItemHtml(item)).join('');
    return `
      <div class="nav-section-hdr${openCls}" onclick="toggleSection('${section.id}')">
        <span class="nav-icon">${section.icon}</span>
        <span class="nav-label">${section.label}</span>
        <span class="nav-arrow">▾</span>
      </div>
      <div class="nav-section-body${openCls}" id="section-${section.id}">
        ${itemsHtml}
      </div>`;
  }

  function buildNav() {
    const nav = document.querySelector('.sidebar-nav');
    if (!nav) return;

    const rotinas      = window._iahubRotinas ?? null;
    const menuFiltrado = filtrarMenu(rotinas);

    if (rotinas !== null && menuFiltrado.length === 0) {
      nav.innerHTML = `<div style="padding:24px 16px;text-align:center;color:var(--text-lo);font-size:12px;line-height:1.6">
        <div style="font-size:28px;margin-bottom:8px">🔒</div>Sem acesso às rotinas.<br>Contate o administrador.</div>`;
      return;
    }

    const openSections = new Set(MENU.filter(s => s.defaultOpen).map(s => s.id));
    menuFiltrado.forEach(section => {
      if (itemsContainActive(section.items)) openSections.add(section.id);
    });

    nav.innerHTML = menuFiltrado.map(s => sectionHtml(s, openSections.has(s.id))).join('');
  }

  function toggleSection(id) {
    const body = document.getElementById('section-' + id);
    const hdr  = body?.previousElementSibling;
    if (!body) return;
    const opening = !body.classList.contains('open');
    body.classList.toggle('open', opening);
    hdr?.classList.toggle('open', opening);
  }

  function getSidebar() { return document.getElementById('sidebar'); }
  function getLayout()  { return document.querySelector('.layout'); }
  function getOverlay() { return document.getElementById('sidebar-overlay'); }
  function isDrawerMode() {
    return window.matchMedia?.('(max-width: 900px)').matches;
  }

  function setDrawer(open) {
    const sb = getSidebar();
    if (!sb) return;
    sb.classList.toggle('drawer-open', open);
    getOverlay()?.classList.toggle('open', open);
    document.body?.classList.toggle('sidebar-drawer-open', open);
  }

  function applyPin(pinned) {
    const sb = getSidebar();
    if (!sb) return;
    sb.classList.toggle('pinned', pinned);
    getLayout()?.classList.toggle('sidebar-pinned', pinned);
    const btn = sb.querySelector('.sidebar-pin-btn');
    if (btn) {
      btn.textContent = pinned ? '◀' : '▶';
      btn.title       = pinned ? 'Recolher menu' : 'Fixar menu';
    }
  }

  function toggle() {
    const sb = getSidebar();
    if (!sb) return;
    if (isDrawerMode()) {
      setDrawer(!sb.classList.contains('drawer-open'));
      return;
    }
    const pinned = !sb.classList.contains('pinned');
    applyPin(pinned);
    localStorage.setItem(PIN_KEY, pinned ? '1' : '0');
  }

  function closeDrawer() {
    setDrawer(false);
  }

  async function sair() {
    try {
      await fetch('/api/logout', { method: 'POST' });
    } catch (_) {}
    location.href = '/';
  }

  function buildFooter() {
    const sb = getSidebar();
    if (!sb || sb.querySelector('.sidebar-footer')) return;
    const footer = document.createElement('div');
    footer.className = 'sidebar-footer';
    footer.innerHTML = `
      <button class="nav-item sub sidebar-logout-btn" onclick="window._sidebarSair()" title="Sair do sistema">
        <span class="nav-icon">↩</span>
        <span class="nav-label">Sair</span>
      </button>`;
    sb.appendChild(footer);
  }

  function init() {
    buildNav();
    buildFooter();
    const sb = getSidebar();
    if (sb && !sb.querySelector('.sidebar-pin-btn')) {
      const btn = document.createElement('button');
      btn.className = 'sidebar-pin-btn';
      btn.onclick   = (e) => { e.stopPropagation(); toggle(); };
      sb.querySelector('.sidebar-logo')?.appendChild(btn);
    }
    const salvo = localStorage.getItem(PIN_KEY);
    applyPin(salvo === '1');
    window.addEventListener('resize', () => {
      if (!isDrawerMode()) setDrawer(false);
    });
  }

  window._sidebarSair = sair;

  window.toggleSidebar = toggle;
  window.closeSidebarDrawer = closeDrawer;
  window.toggleSection = toggleSection;
  window.MENU = MENU;

  const ICO_TELA_CHEIA = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><path d="M21 3l-7 7M3 21l7-7"/></svg>';
  const ICO_SAIR_TELA_CHEIA = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><path d="M14 10l7-7M3 21l7-7"/></svg>';

  function rotularBotaoTelaCheia(btn, ativo) {
    btn.innerHTML = `${ativo ? ICO_SAIR_TELA_CHEIA : ICO_TELA_CHEIA}<span>${ativo ? 'Restaurar (Esc)' : 'Tela cheia'}</span>`;
    btn.title = ativo ? 'Restaurar: volta a grade ao tamanho normal (Esc)' : 'Expandir grade para tela cheia (Esc para sair)';
    btn.setAttribute('aria-label', ativo ? 'Restaurar a grade ao tamanho normal' : 'Expandir grade para tela cheia');
  }

  function iniciarExpandirGrades() {
    if (!document.getElementById('iasvc-grade-expandir-css')) {
      const style = document.createElement('style');
      style.id = 'iasvc-grade-expandir-css';
      style.textContent = `
        .iasvc-grade-box { position: relative; display: flex; flex-direction: column; }
        .iasvc-grade-barra { display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding: 5px 10px; border-bottom: 1px solid var(--border); background: var(--bg-base); flex-shrink: 0; }
        .iasvc-btn-expandir { height: 26px; padding: 0 9px; font-size: 11.5px; font-weight: 700; border-radius: 6px; border: 1px solid var(--border); background: transparent; color: var(--text-md); cursor: pointer; font-family: inherit; display: inline-flex; align-items: center; gap: 5px; }
        .iasvc-btn-expandir:hover { background: var(--bg-hover); color: var(--text-hi); border-color: var(--accent); }
        .iasvc-grade-box.iasvc-grade-cheia { position: fixed !important; inset: 10px !important; z-index: 950; background: var(--bg-card); border: 1px solid var(--border); border-radius: var(--radius, 10px); box-shadow: 0 20px 60px rgba(15, 23, 42, .35); overflow: hidden; }
        .iasvc-grade-box.iasvc-grade-cheia > .tabulator { flex: 1; min-height: 0; height: calc(100vh - 60px) !important; max-height: none !important; }
        .iasvc-grade-box.iasvc-grade-cheia > .table-wrap,
        .iasvc-grade-box.iasvc-grade-cheia > .tabela-wrap,
        .iasvc-grade-box.iasvc-grade-cheia > .iasvc-table-wrap { flex: 1; min-height: 0; height: auto !important; max-height: none !important; overflow: auto !important; }
        .iasvc-col-filter-row th { padding: 4px 6px !important; background: var(--bg-base, #f8fafc); border-bottom: 1px solid var(--border, #e2e8f0); font-weight: 400; text-transform: none; letter-spacing: normal; }
        .iasvc-col-filter { width: 100%; min-width: 56px; box-sizing: border-box; height: 26px; padding: 3px 7px; font-size: 11.5px; font-family: inherit; color: var(--text-hi, #0f172a); background: var(--bg-card, #fff); border: 1px solid var(--border, #cbd5e1); border-radius: 5px; outline: none; }
        .iasvc-col-filter:focus { border-color: var(--accent, #2563eb); box-shadow: 0 0 0 2px var(--accent-glow, rgba(37, 99, 235, .15)); }
      `;
      document.head.appendChild(style);
    }

    const envolver = (alvo, usarTableWrap) => {
      if (!alvo || !alvo.parentNode) return;
      if (alvo.closest('.iasvc-grade-box, .grade-cheia, .risco-grid-col, [data-sem-tela-cheia]')) return;
      if (alvo.closest('.modal, .modal-backdrop, dialog, [role="dialog"]')) return;

      const box = document.createElement('div');
      box.className = 'iasvc-grade-box';
      alvo.parentNode.insertBefore(box, alvo);

      const barra = document.createElement('div');
      barra.className = 'iasvc-grade-barra';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'iasvc-btn-expandir';
      rotularBotaoTelaCheia(btn, false);
      barra.appendChild(btn);
      box.appendChild(barra);

      if (usarTableWrap) {
        const wrap = document.createElement('div');
        wrap.className = 'iasvc-table-wrap';
        wrap.appendChild(alvo);
        box.appendChild(wrap);
      } else {
        box.appendChild(alvo);
      }

      if (window.IaServiceGrade) {
        btn.removeAttribute('aria-label');
        btn.removeAttribute('title');
        btn.className = 'btn btn-ghost';
        window.IaServiceGrade.telaCheia(box, btn, () => window.dispatchEvent(new Event('resize')));
      } else {
        btn.addEventListener('click', () => {
          const ativo = !box.classList.contains('iasvc-grade-cheia');
          box.classList.toggle('iasvc-grade-cheia', ativo);
          rotularBotaoTelaCheia(btn, ativo);
          window.dispatchEvent(new Event('resize'));
        });
      }
    };

    document.querySelectorAll('.tabulator').forEach((el) => envolver(el, false));
    document.querySelectorAll('.table-wrap, .tabela-wrap').forEach((wrap) => {
      if (!wrap.closest('.tabulator')) envolver(wrap, false);
    });
    document.querySelectorAll('table').forEach((tbl) => {
      if (!tbl.closest('.tabulator, .table-wrap, .tabela-wrap')) envolver(tbl, true);
    });
  }

  function aplicarFiltroTabela(tbl) {
    const tbody = tbl.tBodies[0];
    const rowFiltro = tbl.tHead?.querySelector('.iasvc-col-filter-row');
    if (!tbody || !rowFiltro) return;
    const totalCols = rowFiltro.cells.length;
    // Só os campos ligados a uma coluna; filtros controlados pela própria tela (sem data-col-idx) ficam de fora.
    const filtros = Array.from(rowFiltro.querySelectorAll('input.iasvc-col-filter[data-col-idx]'))
      .map((inp) => ({ idx: Number(inp.dataset.colIdx), val: inp.value.trim().toLowerCase() }))
      .filter((f) => f.val.length > 0);
    for (const tr of Array.from(tbody.rows)) {
      if (tr.cells.length !== totalCols) continue;
      if (!filtros.length) { tr.style.display = ''; continue; }
      const bate = filtros.every((f) => {
        const celula = tr.cells[f.idx];
        return (celula?.dataset.filtroGrade ?? celula?.textContent ?? '').toLowerCase().includes(f.val);
      });
      tr.style.display = bate ? '' : 'none';
    }
    window.IaServiceGrade?.tabela(tbl);
  }

  function iniciarFiltroColunas() {
    document.querySelectorAll('table').forEach((tbl) => {
      if (tbl.closest('.tabulator') || tbl.hasAttribute('data-sem-filtro')) {
        if (tbl.tHead?.querySelector('.iasvc-col-filter-row')) aplicarFiltroTabela(tbl);
        return;
      }
      const thead = tbl.tHead;
      const tbody = tbl.tBodies[0];
      if (!thead || !tbody || !thead.rows.length) return;
      if (thead.querySelector('.filter-cell, .iasvc-col-filter-row')) {
        const rowExistente = thead.querySelector('.iasvc-col-filter-row');
        if (rowExistente) {
          rowExistente.querySelectorAll('input.iasvc-col-filter[data-col-idx]').forEach((inp) => {
            if (inp.dataset.iasvcBind) return;
            inp.dataset.iasvcBind = '1';
            inp.addEventListener('input', () => aplicarFiltroTabela(tbl));
            inp.addEventListener('click', (e) => e.stopPropagation());
          });
          aplicarFiltroTabela(tbl);
        } else window.IaServiceGrade?.tabela(tbl);
        return;
      }
      const cabRow = thead.rows[thead.rows.length - 1];
      const ths = Array.from(cabRow.cells);
      if (!ths.length || ths.some((th) => th.colSpan > 1 || th.rowSpan > 1)) return;

      const filterRow = document.createElement('tr');
      filterRow.className = 'iasvc-col-filter-row';
      let temCampo = false;
      ths.forEach((th, idx) => {
        const cel = document.createElement('th');
        const temInputProprio = Boolean(th.querySelector('input, select'));
        const titulo = (th.textContent || '').replace(/\s+/g, ' ').trim();
        const ehAcao = /^(acoes|ações)$/i.test(titulo);
        if (!temInputProprio && titulo && !ehAcao) {
          const inp = document.createElement('input');
          inp.type = 'search';
          inp.className = 'iasvc-col-filter';
          inp.dataset.colIdx = String(idx);
          inp.placeholder = 'Filtrar…';
          inp.autocomplete = 'off';
          inp.setAttribute('aria-label', `Filtrar ${titulo}`);
          inp.addEventListener('input', () => aplicarFiltroTabela(tbl));
          inp.addEventListener('click', (e) => e.stopPropagation());
          cel.appendChild(inp);
          if (tbl.hasAttribute('data-agrupar-grade')) cel.dataset.rot = titulo;
          temCampo = true;
        }
        filterRow.appendChild(cel);
      });
      if (temCampo) thead.appendChild(filterRow);
      window.IaServiceGrade?.tabela(tbl);
    });
  }

  function observarGradesDinamicas() {
    if (window._iasvcGradesObserver || !document.body) return;
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      const abertas = document.querySelectorAll('.iasvc-grade-box.iasvc-grade-cheia');
      if (!abertas.length) return;
      abertas.forEach((box) => {
        box.classList.remove('iasvc-grade-cheia');
        const btn = box.querySelector(':scope > .iasvc-grade-barra > .iasvc-btn-expandir');
        if (btn) rotularBotaoTelaCheia(btn, false);
      });
      window.dispatchEvent(new Event('resize'));
    });

    let agendado = false;
    const obs = new MutationObserver(() => {
      if (agendado) return;
      agendado = true;
      requestAnimationFrame(() => {
        agendado = false;
        iniciarExpandirGrades();
        iniciarFiltroColunas();
      });
    });
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    window._iasvcGradesObserver = obs;
  }

  document.addEventListener('DOMContentLoaded', async () => {
    await (window._iahubRotinasReady || Promise.resolve(null));
    init();
    iniciarExpandirGrades();
    iniciarFiltroColunas();
    observarGradesDinamicas();
  });
})();
