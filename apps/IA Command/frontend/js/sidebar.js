(function () {
  const PIN_KEY = 'iac_sidebar_pinned';

  const MENU = [
    {
      id: 'operacao', label: 'Operação', icon: '⚡', defaultOpen: false,
      items: [
        { id: 'iac-dashboard',           label: 'Visão geral',          href: '/app/ia-command/dashboard.html',          icon: '⊞' },
        { id: 'iac-whatsapp-services',   label: 'WhatsApp Services',    href: '/app/ia-command/whatsapp-services.html',  icon: '📡' },
        { id: 'iac-monitor-whatsapp',    label: 'Monitor WhatsApp',      href: '/app/ia-command/monitor.html',            icon: '💬' },
      ],
    },
    {
      id: 'auditoria-diagnostico', label: 'Auditoria e Diagnóstico', icon: '🔍', defaultOpen: false,
      items: [
        { id: 'iac-admin-auditoria',      label: 'Histórico de Interpretações', href: '/app/ia-command/admin-interpretacoes-v2.html',        icon: '🧭' },
        { id: 'iac-admin-auditoria',      label: 'Auditoria',                   href: '/app/ia-command/admin-auditoria.html',                icon: '🔍' },
        { id: 'iac-admin-execucoes',      label: 'Auditoria de Consultas IA',   href: '/app/ia-command/admin-execucoes.html',                icon: '📋' },
        { id: 'iac-admin-logs-consultas', label: 'Log de Consultas',            href: '/app/ia-command/admin-logs-consultas.html',           icon: '📋' },
        { id: 'iac-admin-execucoes',      label: 'Consumo IA',                  href: '/app/ia-command/admin-consumo-ia.html',               icon: '$' },
        { id: 'iac-console-servidor',     label: 'Console do Servidor',         href: '/app/ia-command/console-servidor.html',               icon: '🖥' },
      ],
    },
    {
      id: 'whatsapp', label: 'WhatsApp', icon: '💬', defaultOpen: false,
      items: [
        { id: 'iac-admin-canais-whatsapp',        label: 'Canais',              href: '/app/ia-command/admin-canais-whatsapp.html',        icon: '📡' },
        { id: 'iac-admin-numeros-whatsapp',       label: 'Números Autorizados', href: '/app/ia-command/admin-numeros-whatsapp.html',       icon: '📱' },
        { id: 'iac-admin-grupos-whatsapp',        label: 'Grupos',              href: '/app/ia-command/admin-grupos-whatsapp.html',        icon: '👥' },
        { id: 'iac-admin-mensagens-whatsapp',     label: 'Mensagens',           href: '/app/ia-command/admin-mensagens-whatsapp.html',     icon: '✉️' },
        { id: 'iac-admin-whatsapp-response-config', label: 'Modelos de Resposta', href: '/app/ia-command/admin-whatsapp-response-config.html', icon: '📎' },
        { id: 'iac-financeiro-whatsapp',          label: 'Relatório Financeiro WhatsApp', href: '/app/ia-command/admin-financeiro-whatsapp.html', icon: '💰' },
        { id: 'iac-admin-auditoria',              label: 'Encaminhamentos',      href: '/app/ia-command/admin-protheus-chat-encaminhamentos.html', icon: '->' },
      ],
    },
    {
      id: 'conhecimento-ia', label: 'Conhecimento da IA', icon: '🧠', defaultOpen: false,
      items: [
        { id: 'iac-admin-modulos',       label: 'Módulos',                 href: '/app/ia-command/admin-modulos.html',        icon: '📂' },
        { id: 'iac-admin-intencoes',     label: 'Intenções',               href: '/app/ia-command/admin-intencoes.html',      icon: '🧠' },
        { id: 'iac-admin-sinonimos',     label: 'Equivalências',           href: '/app/ia-command/admin-sinonimos.html',      icon: '🔤' },
        { id: 'iac-admin-normalizacao',  label: 'Normalização Linguística', href: '/app/ia-command/admin-normalizacao.html',   icon: '🧹' },
        { id: 'iac-admin-spec-feedback', label: 'Feedback Técnico da IA',    href: '/app/ia-command/admin-spec-feedback.html',  icon: '🛠️' },
        { id: 'iac-admin-glossario',     label: 'Glossário de Conceitos',   href: '/app/ia-command/admin-glossario.html',      icon: '📖' },
      ],
    },
    {
      id: 'configuracao', label: 'Configuração', icon: '⚙', defaultOpen: false,
      items: [
        { id: 'iac-admin-datasets',   label: 'Datasets ERP',            href: '/app/ia-command/admin-datasets.html',             icon: '📊' },
        { id: 'iac-config-ia',        label: 'Configuração de IA',       href: '/app/ia-command/config-ia.html',                  icon: '🤖' },
        { id: 'iac-migrar-dados',     label: 'Migrar Dados',             href: '/app/ia-command/migrar-dados.html',               icon: '⇄' },
      ],
    },
    {
      id: 'integracao', label: 'Integrações', icon: '🔗', defaultOpen: false,
      items: [
        { id: 'iac-config-conexoes',  label: 'Conexões ERP',            href: '/app/ia-command/config-conexoes.html',            icon: '🔌' },
        {
          type: 'group', id: 'erp-protheus', label: 'ERP Protheus', icon: '🏭',
          items: [
            { id: 'iac-admin-protheus-sx2',             label: 'Tabelas Protheus (SX2)',               href: '/app/ia-command/admin-protheus-sx2.html',             icon: '📖' },
            { id: 'iac-admin-protheus-sx3',             label: 'Campos Protheus (SX3)',                href: '/app/ia-command/admin-protheus-sx3.html',             icon: '📑' },
            { id: 'iac-admin-protheus-sys-company',     label: 'Empresas Protheus',                    href: '/app/ia-command/admin-protheus-sys-company.html',     icon: '🏢' },
            { id: 'iac-admin-protheus-sys-company-cfg', label: 'Configuração de Empresas Protheus',     href: '/app/ia-command/admin-protheus-sys-company-cfg.html', icon: '🧭' },
            { id: 'iac-admin-usuarios-protheus-web',    label: 'Usuários Protheus',                    href: '/app/ia-command/admin-protheus-web-users.html',       icon: '🏭' },
            { id: 'iac-config-middleware', label: 'Middleware SQL Protheus', href: '/app/ia-command/config-middleware-protheus.html', icon: '🛡' },
          ],
        },
        {
          type: 'group', id: 'agente-local', label: 'Agente Local', icon: '🤖',
          items: [
            { id: 'iac-agente-local-cargas', label: 'Cargas', href: '/app/ia-command/admin-agente-local-cargas.html', icon: '📤' },
            { id: 'iac-admin-instalador-agente',  label: 'Instalador do Agente Local', href: '/app/ia-command/admin-instalador-agente.html', icon: '📦' },
          ],
        },
        // Mesma tela da IA Gestão, igual em todos os sistemas. Só administrador do IAHub.
        { id: 'iac-central-apis', somenteAdmin: true, label: 'Central de APIs', href: '/iahub/central-apis?embedded=1', icon: '🔌' },
      ],
    },
    {
      id: 'agendamento', label: 'Agendamento', icon: '⏱', defaultOpen: false,
      items: [
        { id: 'iac-admin-agendamento', label: 'Perguntas Agendadas', href: '/app/ia-command/admin-agendamento.html', icon: '⏱' },
        { id: 'iac-admin-agendamento', label: 'Histórico de Execuções', href: '/app/ia-command/admin-agendamento-historico.html', icon: '◷' },
        { id: 'iac-admin-chat-favoritos', label: 'Favoritos do Chat', href: '/app/ia-command/admin-chat-favoritos.html', icon: '★' },
      ],
    },
    {
      id: 'aprendizado-nlsql', label: 'Aprendizado NL-SQL', icon: '◈', defaultOpen: false,
      items: [
        { id: 'iac-admin-auditoria', label: 'Saúde do Aprendizado', href: '/app/ia-command/admin-nlsql-saude.html?v=20260727-scroll', icon: '◎' },
        { id: 'iac-admin-auditoria', label: 'Shadow Mode', href: '/app/ia-command/admin-nlsql-shadow.html', icon: '◐' },
        { id: 'iac-admin-auditoria', label: 'Decisões Automáticas', href: '/app/ia-command/admin-nlsql-politicas.html', icon: '◇' },
        { id: 'iac-admin-auditoria', label: 'Calibração', href: '/app/ia-command/admin-nlsql-calibracao.html', icon: '◌' },
        { id: 'iac-admin-auditoria', label: 'Embeddings', href: '/app/ia-command/admin-nlsql-embeddings.html', icon: '◍' },
        { id: 'iac-admin-auditoria', label: 'Backfill', href: '/app/ia-command/admin-nlsql-backfill.html', icon: '↻' },
      ],
    },
    {
      id: 'administracao', label: 'Administração', icon: '🛠', defaultOpen: false,
      items: [
        { id: 'iac-admin-dialogos',           label: 'Diálogos Conversacionais', href: '/app/ia-command/admin-dialogos.html',            icon: '💬' },
      ],
    },
  ];

  const curPath = location.pathname;

  function isActive(href) {
    const hrefPath = href.split('?')[0];
    return curPath === hrefPath || curPath.endsWith(hrefPath);
  }

  function itemsContainActive(items) {
    return items.some(i =>
      (i.href && isActive(i.href)) ||
      (i.items && itemsContainActive(i.items))
    );
  }

  function filtrarMenu(rotinas) {
    const admin = window._iahubUser?.role === 'admin';
    return MENU.map(section => ({
      ...section,
      items: section.items
        .map(item => {
          if (item.somenteAdmin) return admin ? item : null;
          if (rotinas === null) return item;
          if (item.type === 'group') {
            const filteredItems = item.items.filter(gi =>
              rotinas.includes(gi.id) || (gi.aliases || []).some(a => rotinas.includes(a))
            );
            return filteredItems.length ? { ...item, items: filteredItems } : null;
          }
          return (rotinas.includes(item.id) || (item.aliases || []).some(a => rotinas.includes(a))) ? item : null;
        })
        .filter(Boolean),
    })).filter(section => section.items.length > 0);
  }

  function navItemHtml(item) {
    if (item.type === 'group') return groupHtml(item);
    const active = item.href && isActive(item.href);
    const cls = ['nav-item', 'sub', active ? 'active' : ''].filter(Boolean).join(' ');
    return `<a href="${item.href}" class="${cls}">
      <span class="nav-icon">${item.icon}</span>
      <span class="nav-label">${item.label}</span>
    </a>`;
  }

  function groupItemHtml(item) {
    const active = item.href && isActive(item.href);
    const cls = ['nav-item', 'sub2', active ? 'active' : ''].filter(Boolean).join(' ');
    return `<a href="${item.href}" class="${cls}">
      <span class="nav-icon">${item.icon}</span>
      <span class="nav-label">${item.label}</span>
    </a>`;
  }

  function groupHtml(group) {
    const hasActive = itemsContainActive(group.items);
    const openCls = hasActive ? ' open' : '';
    const itemsHtml = group.items.map(gi => groupItemHtml(gi)).join('');
    return `
      <div class="nav-parent${openCls}" onclick="toggleGroup('${group.id}')">
        <span class="nav-icon">${group.icon}</span>
        <span class="nav-label">${group.label}</span>
        <span class="nav-arrow">▾</span>
      </div>
      <div class="submenu${openCls}" id="group-${group.id}">
        ${itemsHtml}
      </div>`;
  }

  function sectionHtml(section, isOpen) {
    const openCls    = isOpen ? ' open' : '';
    const hdrOpenCls = isOpen ? ' open' : '';
    const itemsHtml  = section.items.map(item => navItemHtml(item)).join('');
    return `
      <div class="nav-section-hdr${hdrOpenCls}" onclick="toggleSection('${section.id}')">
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

  function toggleGroup(id) {
    const body = document.getElementById('group-' + id);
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
    localStorage.removeItem(PIN_KEY);
    applyPin(false);
    window.addEventListener('resize', () => {
      if (!isDrawerMode()) setDrawer(false);
    });
  }

  window._sidebarSair = sair;

  window.toggleSidebar = toggle;
  window.closeSidebarDrawer = closeDrawer;
  window.toggleSection = toggleSection;
  window.toggleGroup   = toggleGroup;
  window.MENU = MENU;

  function garantirEstiloExpandirGrades() {
    if (document.getElementById('iac-grade-expandir-css')) return;
    const style = document.createElement('style');
    style.id = 'iac-grade-expandir-css';
    style.textContent = `
      .iac-grade-box { display: flex; flex-direction: column; width: 100%; position: relative; }
      .iac-grade-barra { display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding: 5px 10px; border-bottom: 1px solid var(--border, #e2e8f0); background: var(--bg-base, #f8fafc); flex-shrink: 0; }
      .iac-btn-expandir { height: 26px; padding: 0 9px; font-size: 11.5px; font-weight: 700; border-radius: 6px; border: 1px solid var(--border, #e2e8f0); background: transparent; color: var(--text-md, #475569); cursor: pointer; font-family: inherit; display: inline-flex; align-items: center; gap: 5px; }
      .iac-btn-expandir:hover { background: var(--bg-hover, #f1f5f9); color: var(--text-hi, #0f172a); border-color: var(--accent, #7c3aed); }
      .iac-grade-box.iac-grade-cheia { position: fixed !important; inset: 10px !important; z-index: 950; background: var(--bg-card, #ffffff); border: 1px solid var(--border, #e2e8f0); border-radius: var(--radius, 10px); box-shadow: 0 20px 60px rgba(15, 23, 42, .35); overflow: hidden; }
      .iac-grade-box.iac-grade-cheia > .tabulator { flex: 1; min-height: 0; height: calc(100vh - 60px) !important; max-height: none !important; }
      .iac-grade-box.iac-grade-cheia > .table-wrap,
      .iac-grade-box.iac-grade-cheia > .tabela-wrap,
      .iac-grade-box.iac-grade-cheia > .iac-table-wrap { flex: 1; min-height: 0; height: auto !important; max-height: none !important; overflow: auto !important; }
    `;
    document.head.appendChild(style);
  }

  const ICO_TELA_CHEIA = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><path d="M21 3l-7 7M3 21l7-7"/></svg>';
  const ICO_SAIR_TELA_CHEIA = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><path d="M14 10l7-7M3 21l7-7"/></svg>';

  function rotularBotaoTelaCheia(btn, ativo) {
    btn.innerHTML = `${ativo ? ICO_SAIR_TELA_CHEIA : ICO_TELA_CHEIA}<span>${ativo ? 'Restaurar (Esc)' : 'Tela cheia'}</span>`;
    btn.title = ativo ? 'Restaurar: volta a grade ao tamanho normal (Esc)' : 'Expandir grade para tela cheia (Esc para sair)';
    btn.setAttribute('aria-label', ativo ? 'Restaurar a grade ao tamanho normal' : 'Expandir grade para tela cheia');
  }

  function envolverGrade(alvo, usarTableWrap) {
    if (!alvo || !alvo.parentNode) return;
    if (alvo.closest('.iac-grade-box') || alvo.closest('[data-sem-tela-cheia]')) return;
    if (alvo.closest('.modal, .modal-backdrop, dialog, [role="dialog"]')) return;

    const box = document.createElement('div');
    box.className = 'iac-grade-box';
    alvo.parentNode.insertBefore(box, alvo);

    const barra = document.createElement('div');
    barra.className = 'iac-grade-barra';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'iac-btn-expandir';
    rotularBotaoTelaCheia(btn, false);
    barra.appendChild(btn);
    box.appendChild(barra);

    if (usarTableWrap) {
      const wrap = document.createElement('div');
      wrap.className = 'iac-table-wrap';
      wrap.appendChild(alvo);
      box.appendChild(wrap);
    } else {
      box.appendChild(alvo);
    }

    btn.addEventListener('click', () => {
      const ativo = !box.classList.contains('iac-grade-cheia');
      box.classList.toggle('iac-grade-cheia', ativo);
      rotularBotaoTelaCheia(btn, ativo);
      window.dispatchEvent(new Event('resize'));
    });
  }

  function iniciarExpandirGrades() {
    garantirEstiloExpandirGrades();

    document.querySelectorAll('.tabulator').forEach((el) => envolverGrade(el, false));
    document.querySelectorAll('.table-wrap, .tabela-wrap').forEach((el) => {
      if (!el.closest('.tabulator')) envolverGrade(el, false);
    });
    document.querySelectorAll('table').forEach((el) => {
      if (!el.closest('.tabulator, .table-wrap, .tabela-wrap')) envolverGrade(el, true);
    });
  }

  function observarGradesDinamicas() {
    if (window._iacGradesObserver || !document.body) return;
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      const abertas = document.querySelectorAll('.iac-grade-box.iac-grade-cheia');
      if (!abertas.length) return;
      abertas.forEach((box) => {
        box.classList.remove('iac-grade-cheia');
        const btn = box.querySelector(':scope > .iac-grade-barra > .iac-btn-expandir');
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
      });
    });
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    window._iacGradesObserver = obs;
  }

  document.addEventListener('DOMContentLoaded', async () => {
    await (window._iahubRotinasReady || Promise.resolve(null));
    init();
    iniciarExpandirGrades();
    observarGradesDinamicas();
  });
})();
