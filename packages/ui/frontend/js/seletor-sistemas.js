// J2A Consultoria · 20/12/2026
// Módulo compartilhado: ícones de sistemas, seleção de sistema (POST /api/sistemas/selecionar)
// e componente de seletor de sistemas no cabeçalho.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.IAHSeletorSistemas = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const SYSTEM_ICONS = {
    'ia-admin': '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
    'ia-command': '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
    'master-crypto': '<path d="M22 7l-8.5 8.5-5-5L2 17"/><polyline points="16 7 22 7 22 13"/>',
    recrutamento: '<path d="M16 21v-2a4 4 0 0 0-8 0v2"/><circle cx="12" cy="8" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.8"/><path d="M16 4.2a4 4 0 0 1 0 7.6"/>',
    'ia-service': '<path d="M12 8v4l3 3"/><circle cx="12" cy="12" r="9"/>',
    'ia-talk': '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/><path d="M8.5 11h7M8.5 14h4.5"/>',
    default: '<rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/>',
  };

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  function systemIcon(system) {
    if (system?.code === 'master-crypto' || system?.code === 'crypto-radar') {
      return '<img src="/img/system-card-crypto-radar-logo.png" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:6px;"/>';
    }
    const paths = SYSTEM_ICONS[system?.code] || SYSTEM_ICONS.default;
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  }

  function ordenarSistemas(lista) {
    const ordem = { 'ia-admin': 0 };
    return (Array.isArray(lista) ? [...lista] : []).sort((a, b) => {
      const oa = ordem[a.code] ?? (a.sort_order ?? 99);
      const ob = ordem[b.code] ?? (b.sort_order ?? 99);
      return oa - ob || String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR');
    });
  }

  const _cachePorEmpresa = new Map();

  function limparCache() {
    _cachePorEmpresa.clear();
  }

  async function carregarSistemasDisponiveis(empresaId, { forcar = false } = {}) {
    const chave = String(empresaId || 'padrao');
    if (!forcar && _cachePorEmpresa.has(chave)) return _cachePorEmpresa.get(chave);
    const r = await fetch('/api/sistemas/disponiveis');
    if (!r.ok) return null;
    const dados = await r.json().catch(() => null);
    if (!Array.isArray(dados)) return null;
    const ordenados = ordenarSistemas(dados);
    _cachePorEmpresa.set(chave, ordenados);
    return ordenados;
  }

  function mostrarAvisoSeletor(msg) {
    try { sessionStorage.setItem('_iahub_aviso', msg); } catch (_) {}
    let box = document.getElementById('_seletor-sistema-aviso');
    if (!box) {
      box = document.createElement('div');
      box.id = '_seletor-sistema-aviso';
      box.className = 'seletor-sistema-aviso';
      box.setAttribute('role', 'alert');
      document.body.appendChild(box);
    }
    box.textContent = msg;
    box.hidden = false;
    clearTimeout(box._timer);
    box._timer = setTimeout(() => { box.hidden = true; }, 5000);
  }

  async function selecionarSistema(systemCode, { empresaId, novaAba = false, onErro, recarregarEmErro = false } = {}) {
    const companyId = empresaId || (typeof window !== 'undefined' ? window._iahubEmpresa?.id : null);
    if (!companyId) {
      const msg = 'Por favor, selecione uma empresa primeiro.';
      if (typeof onErro === 'function') onErro(msg);
      else mostrarAvisoSeletor(msg);
      if (recarregarEmErro) location.reload();
      return false;
    }
    const res = await fetch('/api/sistemas/selecionar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ system_code: systemCode, empresa_id: companyId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data.error || 'Sem acesso ao sistema selecionado.';
      if (typeof onErro === 'function') onErro(msg);
      else mostrarAvisoSeletor(msg);
      if (recarregarEmErro) location.reload();
      return false;
    }
    const destino = data.redirectUrl || '/iahub.html';
    if (novaAba) window.open(destino, '_blank', 'noopener');
    else location.href = destino;
    return true;
  }

  function detectarSistemaAtual(sistemas, pathname = (typeof location !== 'undefined' ? location.pathname : '')) {
    const p = String(pathname || '').toLowerCase();
    const mapa = [
      ['/app/ia-command', 'ia-command'],
      ['/app/ia-service', 'ia-service'],
      ['/app/ia-recruit', 'recrutamento'],
      ['/app/master-crypto', 'master-crypto'],
      ['/app/ia-administracao', 'ia-admin'],
      ['/administracao.html', 'ia-admin'],
      ['/app/ia-talk', 'ia-talk'],
      ['/app/ia-licita', 'ia-licita'],
    ];
    for (const [pref, code] of mapa) {
      if (p.startsWith(pref) || p.includes(pref + '/')) {
        const achado = sistemas.find((s) => s.code === code);
        if (achado) return achado;
      }
    }
    return sistemas.find((s) => s.url && p.startsWith(String(s.url).toLowerCase())) || null;
  }

  function criarBotaoHome() {
    const a = document.createElement('a');
    a.className = 'shell-nav-btn';
    a.href = '/iahub.html';
    a.title = 'Página inicial do IAHub';
    a.setAttribute('aria-label', 'Página inicial do IAHub');
    a.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/></svg><span>IAHub</span>';
    return a;
  }

  // Empresa ativa na sessão do IAHub (sistemas com servidor próprio, como IA Talk e IA Licita, não têm
  // window._iahubEmpresa). Sem sessão do IAHub devolve null.
  async function empresaDaSessaoHub() {
    try {
      const r = await fetch('/api/session/empresa');
      if (!r.ok) return null;
      const d = await r.json().catch(() => null);
      return Number(d?.empresa_id) || null;
    } catch (_) { return null; }
  }

  // semSessao: 'home' (padrão) mostra o botão "IAHub" quando a lista falha; 'esconder' não mostra nada
  // (IA Talk/IA Licita: atendente externo e quem entrou por telefone não têm sessão do IAHub).
  async function montarSeletorSistemas({ container, empresaId, pathname, onErro, semSessao = 'home' } = {}) {
    if (!container) return null;
    if (!empresaId && semSessao === 'esconder') {
      empresaId = await empresaDaSessaoHub();
      if (!empresaId) { container.innerHTML = ''; return null; }
    }
    const sistemas = await carregarSistemasDisponiveis(empresaId).catch(() => null);
    if (!sistemas && semSessao === 'esconder') { container.innerHTML = ''; return null; }
    const atual = Array.isArray(sistemas) ? detectarSistemaAtual(sistemas, pathname) : null;
    const outros = Array.isArray(sistemas) ? sistemas.filter((s) => !atual || s.code !== atual.code) : [];

    container._seletorSistemaLimpar?.();
    container._seletorSistemaLimpar = null;
    container.innerHTML = '';
    if (!sistemas || !sistemas.length || (atual && outros.length === 0)) {
      const home = criarBotaoHome();
      container.appendChild(home);
      return { tipo: 'home', elemento: home };
    }

    const wrap = document.createElement('div');
    wrap.className = 'seletor-sistema';

    const nomeBotao = atual ? atual.name : 'Sistemas';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'shell-nav-btn seletor-sistema-btn';
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-expanded', 'false');
    btn.title = `Sistema atual: ${nomeBotao} (clique para trocar)`;
    btn.setAttribute('aria-label', `Trocar de sistema (atual: ${nomeBotao})`);
    btn.innerHTML = `
      <svg class="seletor-sistema-grade" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <circle cx="5" cy="5" r="2"/><circle cx="12" cy="5" r="2"/><circle cx="19" cy="5" r="2"/>
        <circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/>
        <circle cx="5" cy="19" r="2"/><circle cx="12" cy="19" r="2"/><circle cx="19" cy="19" r="2"/>
      </svg>
      <span class="seletor-sistema-nome">${esc(nomeBotao)}</span>
      <svg class="seletor-sistema-seta" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
    `;

    const painel = document.createElement('div');
    painel.className = 'seletor-sistema-painel seletor-empresa-painel';
    painel.setAttribute('role', 'menu');
    painel.hidden = true;

    let html = '';
    if (atual) {
      html += `
        <div class="seletor-empresa-rotulo">Sistema ativo</div>
        <div class="seletor-empresa-ativa" aria-current="true">
          <span class="seletor-sistema-item-row"><span class="seletor-sistema-ico">${systemIcon(atual)}</span><strong>${esc(atual.name)}</strong></span>
        </div>`;
    }
    html += `<div class="seletor-empresa-rotulo">Trocar de sistema</div><div class="seletor-empresa-lista">`;
    for (const s of outros) {
      html += `
        <button type="button" class="seletor-empresa-opcao" role="menuitem" data-system-code="${esc(s.code)}">
          <span class="seletor-sistema-item-row"><span class="seletor-sistema-ico">${systemIcon(s)}</span><span>${esc(s.name)}</span></span>
          <span aria-hidden="true" style="opacity:.6">›</span>
        </button>`;
    }
    html += `</div>
      <div class="seletor-sistema-sep" role="separator"></div>
      <a class="seletor-empresa-opcao seletor-sistema-home" role="menuitem" href="/iahub.html">
        <span class="seletor-sistema-item-row">
          <span class="seletor-sistema-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/></svg></span>
          <span>Página inicial do IAHub</span>
        </span>
      </a>`;
    painel.innerHTML = html;

    const itensMenu = () => [...painel.querySelectorAll('[role="menuitem"]')];
    function abrir(sim) {
      painel.hidden = !sim;
      btn.setAttribute('aria-expanded', String(sim));
      if (sim) {
        const primeiro = itensMenu()[0];
        if (primeiro) primeiro.focus();
      }
    }

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      abrir(painel.hidden);
    });
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        abrir(true);
      } else if (e.key === 'Escape' && !painel.hidden) {
        e.preventDefault();
        abrir(false);
      }
    });

    painel.addEventListener('keydown', (e) => {
      const itens = itensMenu();
      const idx = itens.indexOf(document.activeElement);
      if (e.key === 'Escape') {
        e.preventDefault();
        abrir(false);
        btn.focus();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        const prox = itens[(idx + 1) % itens.length];
        if (prox) prox.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const ant = itens[(idx - 1 + itens.length) % itens.length];
        if (ant) ant.focus();
      }
    });

    // J2A Consultoria (auditoria 20/12): sempre na MESMA janela. O sistema escolhido fica gravado na sessão
    // (req.session.system_code, compartilhada pelas abas); abrir em nova aba trocaria o sistema da aba atual,
    // e as chamadas dela sem empresa_id passariam a receber "Sistema nao selecionado".
    const disparar = (code) => {
      abrir(false);
      selecionarSistema(code, { empresaId, onErro });
    };
    painel.addEventListener('click', (e) => {
      const op = e.target.closest('button[data-system-code]');
      if (!op) return;
      e.preventDefault();
      disparar(op.dataset.systemCode);
    });

    // Fecha ao clicar fora, também quando o clique cai dentro de um iframe (abas MDI): o foco sai do seletor.
    const aoClicarFora = (e) => {
      if (!wrap.contains(e.target) && !painel.hidden) abrir(false);
    };
    document.addEventListener('click', aoClicarFora);
    const aoSairJanela = () => { if (!painel.hidden) abrir(false); };
    window.addEventListener('blur', aoSairJanela);
    container._seletorSistemaLimpar = () => {
      document.removeEventListener('click', aoClicarFora);
      window.removeEventListener('blur', aoSairJanela);
    };
    wrap.addEventListener('focusout', (e) => {
      if (e.relatedTarget && !wrap.contains(e.relatedTarget) && !painel.hidden) abrir(false);
    });

    wrap.appendChild(btn);
    wrap.appendChild(painel);
    container.appendChild(wrap);
    return { tipo: 'seletor', elemento: wrap, recarregar: (novaEmpresa) => montarSeletorSistemas({ container, empresaId: novaEmpresa, pathname, onErro, semSessao }) };
  }

  return {
    SYSTEM_ICONS,
    systemIcon,
    ordenarSistemas,
    carregarSistemasDisponiveis,
    limparCache,
    selecionarSistema,
    detectarSistemaAtual,
    montarSeletorSistemas,
    mostrarAvisoSeletor,
  };
});
