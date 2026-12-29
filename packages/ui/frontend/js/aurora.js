// IAHub · skin Aurora 1.1. Camada sobre as telas da Clássica: não substitui abas, menus, empresa por aba,
// mensagens nem sessão. Os botões novos acionam os originais, que continuam na página (só fora da vista);
// por isso uma função nova na Clássica já vale aqui. O que a barra do topo e o rodapé do menu tiverem e
// este arquivo não conhecer aparece sozinho no menu da conta (ver itensDaConta).
(function () {
  'use strict';
  const raiz = document.documentElement;
  const TELA = document.currentScript?.dataset.tela || raiz.dataset.auTela;
  raiz.dataset.skin = 'aurora';
  raiz.dataset.auTela = TELA;

  const P = {
    casa: '<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>', busca: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>', baixo: '<path d="M6 9l6 6 6-6"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>', mais: '<path d="M12 5v14M5 12h14"/>',
    estrela: '<path d="M12 4l2.500 5.200 5.700.700-4.200 3.900 1.100 5.700L12 16.700l-5.100 2.800L8 13.800 3.800 9.900l5.700-.700z"/>', predio: '<path d="M4 21h16M6 21V5l8-2v18M14 9h4v12M9 8h2M9 12h2M9 16h2"/>', menu: '<path d="M4 7h16M4 12h16M4 17h16"/>', janelas: '<rect x="4" y="8" width="12" height="12" rx="2"/><path d="M8 8V4h12v12h-4"/>',
    sol: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600l1.400 1.400M17 17l1.400 1.400M18.400 5.600L17 7M7 17l-1.400 1.400"/>', lua: '<path d="M20 14.500A8.500 8.500 0 0 1 9.500 4a8.500 8.500 0 1 0 10.500 10.500z"/>', balao: '<path d="M4 5h16v11H10l-5 4v-4H4z"/>', livro: '<path d="M4 5c3-1 6 0 8 2 2-2 5-3 8-2v13c-3-1-6 0-8 2-2-2-5-3-8-2zM12 7v13"/>', chave: '<circle cx="8" cy="15" r="4"/><path d="M11 12l8-8M16 7l3 3"/>', sair: '<path d="M10 4H5v16h5M14 8l4 4-4 4M18 12H9"/>',
    radar: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.500"/><path d="M12 12l6.200-6.200"/>', robo: '<rect x="4" y="8" width="16" height="11" rx="4"/><path d="M12 8V4M9 13v1.500M15 13v1.500M2 13v2M22 13v2"/>', fones: '<path d="M4 15v-2a8 8 0 0 1 16 0v2M4 13.500h3v5H4zM17 13.500h3v5h-3zM19 18.500c0 2-2 2.500-5 2.500"/>', certo: '<circle cx="12" cy="12" r="9"/><path d="M8 12.500l3 3 5.500-6"/>', pulso: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4M7 10h2.500l1.500-3 2 5 1.500-2H17"/>', historico: '<path d="M4 12a8 8 0 1 0 2.500-5.800L4 8.500M4 4v4.500h4.500M12 8v4.500l3 2"/>', console: '<rect x="3" y="4" width="18" height="16" rx="2.500"/><path d="M7 9l3 3-3 3M13 15h4"/>', celular: '<rect x="7" y="3" width="10" height="18" rx="2.500"/><path d="M10.500 17.500h3M10 9.500l1.500 1.500L14 8.500"/>', agenda: '<rect x="4" y="5" width="16" height="15" rx="2.500"/><path d="M4 10h16M8 3v4M16 3v4M12 13v2.500l1.500 1"/>', base: '<ellipse cx="12" cy="6" rx="7.500" ry="3"/><path d="M4.500 6v12c0 1.700 3.400 3 7.500 3s7.500-1.300 7.500-3V6M4.500 12c0 1.700 3.400 3 7.500 3s7.500-1.300 7.500-3"/>', tomada: '<path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/>', limpar: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>', faisca: '<path d="M12 3l1.900 5.100L19 10l-5.100 1.900L12 17l-1.900-5.100L5 10l5.100-1.900zM19 16v4M17 18h4"/>', grafico: '<path d="M4 4v16h16M8 16v-4M12 16V8M16 16v-6"/>', mala: '<rect x="3" y="8" width="18" height="12" rx="2"/><path d="M9 8V5h6v3M3 13h18"/>', envelope: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M4 7l8 6 8-6"/>', envio: '<path d="M20 4L3 11l7 3 3 7zM10 14l4-4"/>', funil: '<path d="M4 5h16l-6 8v6l-4-2v-4z"/>', tabela: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 10h16M4 14.500h16M10 10v9"/>', repetir: '<path d="M5 9a7.500 7.500 0 0 1 13-2l2 2M20 4v5h-5M19 15a7.500 7.500 0 0 1-13 2l-2-2M4 20v-5h5"/>',
    raio: '<path d="M13 3L5 14h6l-1 7 8-11h-6z"/>', escudo: '<path d="M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z"/>', jornal: '<path d="M4 5h13v14H6a2 2 0 0 1-2-2zM17 9h3v8a2 2 0 0 1-3 2M7 9h7M7 13h7"/>', elo: '<path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1"/>', ajuste: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>', fala: '<path d="M20 12a8 8 0 0 1-11.600 7L4 20l1-4.500A8 8 0 1 1 20 12z"/>', pessoas: '<circle cx="9" cy="8" r="3.500"/><path d="M3 20c0-4 3-6 6-6s6 2 6 6M16 5a3.500 3.500 0 0 1 0 6.500M18 14.500c2 1 3 3 3 5.500"/>', doc: '<path d="M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6"/>', relogio: '<circle cx="12" cy="12" r="8.500"/><path d="M12 7v5l3 2"/>', grade: '<rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/>',
  };
  const ic = (n) => `<svg class="au-i" viewBox="0 0 24 24" aria-hidden="true">${P[n] || P.grade}</svg>`;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const liso = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const $ = (q, r = document) => r.querySelector(q);
  const $$ = (q, r = document) => [...r.querySelectorAll(q)];
  const novo = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  const larga = () => window.innerWidth > 900;
  const CORES = { 'ia-admin': '#47536b', 'ia-command': '#6a2fd0', 'ia-licita': '#0b6b64', 'ia-service': '#0a4bc4', 'ia-talk': '#13773a', recrutamento: '#bd1f62', 'master-crypto': '#8a5a00' };

  const CASA = [['/app/ia-command', 'ia-command'], ['/app/ia-service', 'ia-service'], ['/app/ia-recruit', 'recrutamento'], ['/app/recrutamento', 'recrutamento'], ['/app/ia-talk', 'ia-talk'], ['/app/ia-licita', 'ia-licita'], ['/app/ia-administracao', 'ia-admin'], ['/administracao.html', 'ia-admin']];
  const SISTEMA = CASA.find(([p]) => location.pathname.startsWith(p))?.[1] || '';
  if (SISTEMA) raiz.dataset.auSistema = SISTEMA;

  // IA Gestão e IA Recruit não têm tema escuro na Clássica (auth.js). Na Aurora a camada guarda a escolha,
  // separada por sistema como nos outros, e repassa às telas internas. Nos demais sistemas o auth.js já troca
  // a rotina (nível 1); a camada só alcança as telas embutidas dentro dela (nível 2 em diante).
  const TEMA_PROPRIO = { 'ia-admin': 'aurora_tema_gestao', recrutamento: 'aurora_tema_recruit' }[SISTEMA] || '';
  if (TEMA_PROPRIO) { try { if (localStorage.getItem(TEMA_PROPRIO) === 'dark') raiz.setAttribute('data-theme', 'dark'); } catch (_) {} }
  const temaEscuro = () => raiz.dataset.theme === 'dark';
  function repassarTema(doc, nivel = 0) {
    if (!doc?.documentElement) return;
    if (nivel > (TEMA_PROPRIO ? 0 : 1)) doc.documentElement.setAttribute('data-theme', temaEscuro() ? 'dark' : 'light');
    $$('iframe', doc).forEach((f) => { try { repassarTema(f.contentDocument, nivel + 1); } catch (_) { /* outro endereço */ } });
  }
  const temTema = () => !!TEMA_PROPRIO || !!$(TEMA);
  function trocarTema() {
    if (!TEMA_PROPRIO) { $(TEMA)?.click(); setTimeout(() => repassarTema(document), 0); return; }
    const escuro = !temaEscuro();
    try { localStorage.setItem(TEMA_PROPRIO, escuro ? 'dark' : 'light'); } catch (_) {}
    raiz.setAttribute('data-theme', escuro ? 'dark' : 'light');
    repassarTema(document);
  }

  // ── Preferências ──────────────────────────────────────────────────────────────
  // Sem sessão do IAHub (atendente que entrou no IA Talk por telefone): pesquisa e menu seguem só com o
  // que está no menu da própria tela; favoritas e recentes ficam escondidas.
  let eu = { favoritas: [], recentes: [], rotinas: [], sistemas: [] };
  let temHub = false;
  let lido = false;
  let redesenharBusca = null; // pesquisa aberta antes de as rotinas chegarem
  async function lerPreferencias() {
    try {
      const r = await fetch('/api/aparencia/minha', { cache: 'no-store' });
      if (!r.ok) return;
      eu = await r.json();
      temHub = true;
    } catch (_) { /* segue só com o menu local */ } finally { lido = true; redesenharBusca?.(); }
  }
  const gravar = (url, metodo, corpo) => fetch(url, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
  const iconeSis = (s) => (s.code === 'ia-licita' ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P.doc}</svg>` : window.IAHSeletorSistemas?.systemIcon?.(s) || ic('grade'));
  const nomeSistema = (code) => eu.sistemas.find((s) => s.code === code)?.name || '';
  const saudacao = () => { const h = new Date().getHours(); return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite'; };

  // ── Menu da tela ──────────────────────────────────────────────────────────────
  const nomeDoLink = (a) => ($('.nav-label', a)?.textContent || a.title || '').replace(/\s+/g, ' ').trim();
  function linksDaTela() {
    return $$('.sidebar-nav a.nav-item').map((el) => {
      const nome = nomeDoLink(el);
      const secao = $('.nav-label', el.closest('.nav-section-body')?.previousElementSibling || el)?.textContent.trim() || '';
      const iguais = eu.rotinas.filter((r) => r.sistema === SISTEMA && liso(r.nome) === liso(nome));
      const achada = iguais.find((r) => liso(r.secao) === liso(secao)) || iguais[0];
      return { nome, secao, el, sistema: SISTEMA, chave: achada?.chave || '' };
    }).filter((l) => l.nome);
  }
  function linkAtivo(todos = linksDaTela()) {
    const guia = TELA === 'shell' ? $('.mdi-tab.active') : null;
    if (TELA === 'shell' && !guia) return null;
    const ativos = todos.filter((l) => l.el.classList.contains('active'));
    const nome = liso($('.mdi-tab-label', guia || document)?.textContent);
    return ativos.find((l) => liso(l.nome) === nome) || ativos[0] || todos.find((l) => nome && liso(l.nome) === nome) || null;
  }

  // ── Abrir rotina, inclusive de outro sistema ─────────────────────────────────
  // A sessão guarda um sistema por vez: abrir rotina de outro sistema troca de sistema, como hoje, e a
  // rotina pedida é clicada no menu de lá. As guias daquele sistema voltam como estavam.
  const PEDIDO = 'aurora_abrir';
  async function abrirRotina(chave) {
    const [sistema] = chave.split('|');
    if (sistema === SISTEMA) {
      const l = linksDaTela().find((x) => x.chave === chave);
      if (l) { l.el.click(); return; }
    }
    const r = eu.rotinas.find((x) => x.chave === chave);
    try { sessionStorage.setItem(PEDIDO, JSON.stringify({ chave, nome: r?.nome, secao: r?.secao, em: Date.now() })); } catch (_) {}
    // Se o sistema abrir na Clássica, este aviso faz o servidor incluir o aurora-pedido.js só nessa abertura.
    document.cookie = 'aurora_abrir=1; Path=/; Max-Age=60; SameSite=Lax';
    const foi = await abrirSistema(sistema);
    if (!foi) { document.cookie = 'aurora_abrir=; Path=/; Max-Age=0; SameSite=Lax'; try { sessionStorage.removeItem(PEDIDO); } catch (_) {} }
  }
  async function abrirSistema(code) {
    let empresaId = window._iahubEmpresa?.id;
    if (!empresaId) empresaId = (await fetch('/api/session/empresa').then((r) => r.json()).catch(() => null))?.empresa_id;
    return window.IAHSeletorSistemas.selecionarSistema(code, { empresaId });
  }
  // Guias que cada sistema deixou guardadas nesta janela do navegador.
  const GUIAS = { 'ia-service': 'iasvc_mdi_state', 'ia-command': 'iac_mdi_state', recrutamento: 'iahub_mdi_state', 'ia-talk': 'talk_abas' };
  // O sistema desiste de reabrir as guias guardadas se uma rotina abrir antes delas: o pedido espera a volta.
  async function guiasDeVolta() {
    let d = null;
    try { d = JSON.parse(sessionStorage.getItem(GUIAS[SISTEMA]) || 'null'); } catch (_) {}
    if (!(d?.tabs || d?.abas)?.length) return;
    for (let i = 0; i < 50 && !$('.mdi-tabbar .mdi-tab'); i++) await new Promise((r) => { setTimeout(r, 100); });
  }
  // Devolve true enquanto a rotina pedida ainda não apareceu no menu.
  function atenderPedido() {
    let p = null;
    try { p = JSON.parse(sessionStorage.getItem(PEDIDO) || 'null'); } catch (_) {}
    if (!p || !p.chave.startsWith(`${SISTEMA}|`)) return false;
    const l = linksDaTela().find((x) => x.chave === p.chave);
    const velho = Date.now() - p.em > 60000;
    if (l || velho) sessionStorage.removeItem(PEDIDO);
    if (!l || velho) return !velho;
    if (l.el.target !== '_blank') { l.el.click(); return false; }
    // Rotina que abre em outra janela (ex.: Radar): sem um clique da pessoa o navegador bloqueia.
    const no = novo(`<div class="au-painel au-busca" role="dialog" aria-label="Abrir rotina"><p>${esc(l.nome)} abre em uma nova janela.</p><div class="au-lista"><button type="button" class="au-b sel">${ic('janelas')}<strong>Abrir ${esc(l.nome)}</strong></button></div></div>`);
    $('button', no).addEventListener('click', () => { fechar(); l.el.click(); });
    mostrar(no, null, true);
    return false;
  }

  // ── Painéis da Aurora ─────────────────────────────────────────────────────────
  let painel = null;
  function fechar(devolver) {
    if (!painel) return;
    const { nos, dono } = painel;
    painel = null;
    nos.forEach((n) => n.remove());
    dono?.setAttribute('aria-expanded', 'false');
    if (devolver) dono?.focus();
  }
  function mostrar(no, dono, veu) {
    fechar();
    const nos = veu ? [novo('<div class="au-veu"></div>'), no] : [no];
    if (veu) no.setAttribute('aria-modal', 'true');
    document.body.append(...nos);
    painel = { nos, no, dono };
    dono?.setAttribute('aria-expanded', 'true');
    ($('input', no) || $('button', no))?.focus();
  }
  document.addEventListener('pointerdown', (e) => { if (painel && !painel.no.contains(e.target) && !painel.dono?.contains(e.target)) fechar(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && painel) { e.stopPropagation(); fechar(true); }
    // Com o fundo coberto, o Tab dá a volta dentro do painel.
    if (e.key === 'Tab' && painel?.no.getAttribute('aria-modal')) {
      const f = $$('input, button', painel.no);
      const i = f.indexOf(document.activeElement);
      if (i < 0 || i === (e.shiftKey ? 0 : f.length - 1)) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }
    }
    atalho(e);
  }, true);
  window.addEventListener('blur', () => { if (painel && !painel.no.classList.contains('au-busca')) fechar(); });
  function atalho(e) {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); buscar(); }
  }
  const alternar = (dono, abre) => () => (painel?.dono === dono ? fechar() : abre(dono));

  function buscar(dono) {
    const no = novo(`<div class="au-painel au-busca" role="dialog" aria-label="Buscar rotina"><label>${ic('busca')}<input placeholder="Digite o nome da rotina" autocomplete="off" aria-label="Nome da rotina"></label><div class="au-lista"></div></div>`);
    const lista = $('.au-lista', no);
    // O menu da tela manda no sistema atual; o servidor informa os outros sistemas liberados.
    function desenhar() {
      if (redesenharBusca === desenhar && !no.isConnected && lido) return;
      const daqui = TELA === 'hub' ? [] : linksDaTela();
      const todas = [...daqui, ...eu.rotinas.filter((r) => r.sistema !== SISTEMA)];
      const usadas = eu.recentes.map((r) => r.chave);
      const q = liso($('input', no).value);
      const achadas = q
        ? todas.filter((t) => q.split(' ').every((p) => liso(`${t.nome} ${t.secao} ${nomeSistema(t.sistema)}`).includes(p))).sort((a, b) => liso(b.nome).startsWith(q) - liso(a.nome).startsWith(q))
        : [...eu.favoritas, ...usadas.filter((c) => !eu.favoritas.includes(c))].map((c) => todas.find((t) => t.chave === c)).filter(Boolean);
      const itens = (q || achadas.length ? achadas : daqui).slice(0, 12);
      lista.replaceChildren(...itens.map((t, i) => {
        const b = novo(`<button type="button" class="au-b${i ? '' : ' sel'}">${ic(eu.favoritas.includes(t.chave) ? 'estrela' : 'doc')}<span>${esc(t.nome)}</span><small>${esc([nomeSistema(t.sistema), t.secao].filter(Boolean).join(' · '))}</small></button>`);
        b.addEventListener('click', () => { fechar(); if (t.el?.isConnected) t.el.click(); else abrirRotina(t.chave); });
        return b;
      }));
      if (!itens.length) lista.innerHTML = `<p>${!lido ? 'Carregando suas rotinas…' : q ? 'Nenhuma rotina liberada com esse nome.' : 'Digite para procurar em todos os seus sistemas.'}</p>`;
    }
    $('input', no).addEventListener('input', desenhar);
    no.addEventListener('keydown', (e) => {
      const bs = $$('.au-b', lista);
      const i = bs.findIndex((b) => b.classList.contains('sel'));
      if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); bs[i]?.click(); }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const j = Math.max(0, Math.min(bs.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
      bs.forEach((b, k) => b.classList.toggle('sel', k === j));
      bs[j]?.scrollIntoView({ block: 'nearest' });
    });
    desenhar();
    redesenharBusca = desenhar;
    mostrar(no, dono, true);
  }

  // Aciona um botão original depois que o clique atual termina: os painéis da Clássica fecham em
  // qualquer clique no documento. Se o painel já estava aberto, o clique só fecha.
  function acionar(botao, alvo, aberto) {
    let estava = false;
    botao.addEventListener('pointerdown', () => { estava = !!aberto?.(); });
    botao.addEventListener('click', () => { const ja = estava; estava = false; if (!ja) setTimeout(() => alvo()?.click(), 0); });
  }
  const visivel = (el) => !!el && !el.hidden && getComputedStyle(el).display !== 'none' && el.isConnected;

  // ── Conta ─────────────────────────────────────────────────────────────────────
  const TEMA = '.theme-toggle-btn, #btn-tema';
  const JA_NA_TELA = `.topbar-menu-btn, .inicio-home, ${TEMA}, .seletor-sistema-slot *, #_sistemas-wrap *, #_empresa-badge *, #btn-empresa, #badge-empresa, #menu-empresas *, a[href="/iahub.html"], .topbar-title *`;
  const escondido = (el) => !!el.closest('[hidden]') || el.style.display === 'none';
  function textoDe(el) {
    const c = el.cloneNode(true);
    $$('svg, .nav-icon, [class*="badge"], [id*="qtd"]', c).forEach((x) => x.remove());
    return c.textContent.replace(/\s+/g, ' ').trim() || el.title || el.getAttribute('aria-label') || '';
  }
  // Botão de tema sempre à vista. Quem troca é o botão da própria tela ou, sem ele, a camada (trocarTema).
  function botaoTema() {
    const b = novo('<button type="button" class="au-b au-tema" hidden></button>');
    b.addEventListener('click', () => { trocarTema(); setTimeout(() => pintarTema(b), 0); });
    return b;
  }
  function pintarTema(b) {
    const escuro = raiz.dataset.theme === 'dark';
    b.hidden = !temTema();
    trocar(b, ic(escuro ? 'sol' : 'lua'));
    b.title = escuro ? 'Usar tema claro' : 'Usar tema escuro';
    b.setAttribute('aria-label', b.title);
  }
  function itensDaConta() {
    const vistos = new Set();
    const alvos = [...$$('.main > .topbar :is(a, button), .hub-topbar :is(a, button)').filter((el) => !el.matches(JA_NA_TELA)), ...$$('.sidebar-footer :is(a, button)')];
    const lista = alvos.filter((el) => !escondido(el)).map((el) => ({ el, nome: textoDe(el), qtd: $('[class*="badge"]:not([hidden])', el)?.textContent.trim() || '' }))
      .filter((i) => i.nome && !vistos.has(liso(i.nome)) && vistos.add(liso(i.nome)));
    const sai = (i) => liso(i.nome) === 'sair';
    return [...lista.filter((i) => !sai(i)), ...lista.filter(sai)];
  }
  const iconeDaConta = (n) => (/mensage/.test(n) ? 'balao' : /guia|api|ajuda/.test(n) ? 'livro' : /senha/.test(n) ? 'chave' : n === 'sair' ? 'sair' : 'grade');
  function pessoa() {
    const nome = window._iahubUser?.nome || window._iahubUser?.user || window._talkSessao?.usuario?.nome || window._licitaSessao?.nome_usuario || '';
    const ps = nome.replace(/[._]/g, ' ').split(' ').filter(Boolean);
    return { nome: nome || 'Sua conta', primeiro: ps[0] || '', iniciais: ((ps[0]?.[0] || '') + (ps.length > 1 ? ps.at(-1)[0] : '')).toUpperCase() || '•' };
  }
  const empresaGeral = () => ($('#_empresa-nome') || $('#btn-empresa > span') || $('#badge-empresa'))?.textContent.trim() || '';
  const botaoGeral = () => $('#_empresa-btn') || $('#btn-empresa') || $('#badge-empresa');
  const aberta = (q) => () => visivel($(q));
  const geralAberta = () => aberta('#_empresa-dropdown')() || aberta('#menu-empresas')();

  async function voltarClassica() {
    // A tela recarrega: o que estiver digitado e não salvo nas rotinas abertas se perde.
    if ((TELA === 'gestao' || $('.mdi-tabbar .mdi-tab')) && !window.confirm('A tela será recarregada na aparência Clássica. O que não foi salvo nas rotinas abertas será perdido. Continuar?')) return;
    const r = await gravar('/api/aparencia/minha', 'PUT', { skin: 'classica' }).catch(() => null);
    if (r?.ok) { location.reload(); return; }
    const msg = (await r?.json().catch(() => null))?.error;
    window.IAHSeletorSistemas?.mostrarAvisoSeletor?.(msg || 'Não foi possível trocar a aparência. Tente de novo.');
  }

  // Na página inicial, que é igual para todos, a escolha vale para dentro dos sistemas: nada recarrega.
  async function escolherAparencia() {
    const skin = eu.skin === 'aurora' ? 'classica' : 'aurora';
    const r = await gravar('/api/aparencia/minha', 'PUT', { skin }).catch(() => null);
    const erro = r?.ok ? '' : (await r?.json().catch(() => null))?.error || 'Não foi possível trocar a aparência. Tente de novo.';
    if (!erro) eu.skin = skin;
    $('.au-aviso')?.remove();
    const no = novo(`<div class="au-aviso" role="status">${esc(erro || (skin === 'aurora' ? 'Pronto. Os sistemas agora abrem na nova aparência.' : 'Pronto. Os sistemas agora abrem na aparência Clássica.'))}</div>`);
    document.body.append(no);
    setTimeout(() => no.remove(), 6000);
  }

  function conta(dono) {
    const p = pessoa();
    const no = novo(`<div class="au-painel au-conta" role="dialog" aria-label="Sua conta"><div class="au-quem"><span class="au-av">${esc(p.iniciais)}</span><span><strong>${esc(p.nome)}</strong><small>${esc(empresaGeral())}</small></span></div></div>`);
    if (temTema()) {
      const t = novo(`<button type="button" class="au-b au-astro" aria-label="Trocar entre tema claro e escuro" title="Claro ou escuro"><span>${ic('sol')}</span><span>${ic('lua')}</span></button>`);
      t.addEventListener('click', trocarTema);
      $('.au-quem', no).append(t);
    }
    if (TELA !== 'hub' && botaoGeral()) {
      const b = novo(`<button type="button" class="au-b">${ic('predio')}<strong>${TELA === 'shell' ? 'Trocar a empresa de todas as guias' : 'Trocar a empresa'}</strong></button>`);
      acionar(b, botaoGeral, geralAberta);
      b.addEventListener('click', () => fechar());
      no.append(b);
    }
    itensDaConta().forEach((i) => {
      const n = liso(i.nome);
      const b = novo(`<button type="button" class="au-b${n === 'sair' ? ' au-sai' : ''}">${ic(iconeDaConta(n))}<strong>${esc(i.nome)}</strong>${i.qtd ? `<i class="au-bola">${esc(i.qtd)}</i>` : ''}</button>`);
      b.addEventListener('click', () => { fechar(); i.el.click(); });
      no.append(b);
    });
    if (eu.pode_trocar) {
      const b = novo(`<button type="button" class="au-b">${ic('janelas')}<strong>${TELA !== 'hub' ? 'Voltar à aparência Clássica' : eu.skin === 'aurora' ? 'Usar a aparência Clássica nos sistemas' : 'Usar a nova aparência nos sistemas'}</strong></button>`);
      b.addEventListener('click', () => { fechar(); if (TELA === 'hub') escolherAparencia(); else voltarClassica(); });
      const sair = $('.au-sai', no);
      if (sair) sair.before(b); else no.append(b);
    }
    const r = dono.getBoundingClientRect();
    if (r.top > innerHeight / 2) Object.assign(no.style, { left: '10px', bottom: `${innerHeight - r.top + 6}px` });
    else Object.assign(no.style, { right: '14px', top: `${r.bottom + 8}px` });
    mostrar(no, dono);
  }
  function pintarPessoa() {
    const p = pessoa();
    const qtd = $('#shell-mensagens:not([hidden]) #shell-mensagens-qtd:not([hidden])')?.textContent.trim() || '';
    const html = `${esc(p.iniciais)}${qtd ? `<i class="au-bola" aria-hidden="true">${esc(qtd)}</i>` : ''}`;
    $$('.au-eu, .au-lk-eu').forEach((b) => {
      trocar($('.au-av', b), html);
      b.setAttribute('aria-label', `${p.nome}: sua conta${qtd ? `, ${qtd} mensagens novas` : ''}`);
      const s = $('.au-nome', b);
      if (s) trocar(s, `${esc(p.nome)}<small>${esc(empresaGeral())}</small>`);
    });
  }
  function trocar(el, html) { if (el && el._html !== html) { el.innerHTML = html; el._html = html; } }

  // ── Favoritas e recentes ──────────────────────────────────────────────────────
  async function favoritar(chave) {
    const marcada = !eu.favoritas.includes(chave);
    const antes = eu.favoritas;
    eu.favoritas = marcada ? [...antes, chave] : antes.filter((f) => f !== chave);
    atualizar();
    const r = await gravar('/api/aparencia/favoritas', 'PUT', { chave, marcada }).catch(() => null);
    if (r?.ok) return;
    eu.favoritas = antes;
    atualizar();
    window.IAHSeletorSistemas?.mostrarAvisoSeletor?.('Não foi possível salvar a favorita. Tente de novo.');
  }
  let ultimaRotina = '';
  function lembrar(chave) {
    if (!temHub || !chave || chave === ultimaRotina) return;
    ultimaRotina = chave;
    eu.recentes = [{ chave }, ...eu.recentes.filter((r) => r.chave !== chave)];
    gravar('/api/aparencia/recentes', 'POST', { chave }).catch(() => {});
  }

  // ── Casca com guias (IA Service, IA Command, IA Recruit, IA Talk, IA Licita) e IA Gestão ──
  const ICONES = [[/opera|monitor|atendimento/, 'raio'], [/audit|seguran|controle/, 'escudo'], [/notic|mensag/, 'jornal'], [/whats/, 'fala'], [/integra/, 'elo'], [/config|admin|platafor/, 'ajuste'], [/conhec/, 'livro'], [/recrut|pessoa|acesso/, 'pessoas'], [/analis|relat/, 'doc'], [/agend/, 'relogio'], [/organiz|empresa/, 'predio']];
  // Vale a primeira regra que combinar com o nome da rotina; sem nenhuma, fica o quadriculado.
  const ICONES_ROTINA = [
    [/^radar/, 'radar'], [/jaade/, 'robo'], [/console|log de/, 'console'], [/central de apis|webhook|conexoes|middleware|conector|integrac|configurador/, 'tomada'], [/whatsapp services|^canais/, 'celular'], [/monitor e-mail|e-mail/, 'envelope'], [/monitor/, 'pulso'],
    [/numeros autorizados|celular/, 'celular'], [/feedback|dialogo|atendimento \(|^mensagens|modelos de|resposta/, 'fala'], [/^atendimento/, 'fones'], [/homolog|calibrac|saude/, 'certo'], [/agend|jobs/, 'agenda'], [/historico|backfill/, 'historico'], [/noticia/, 'jornal'], [/envios|encaminh/, 'envio'],
    [/reset|limpeza/, 'limpar'], [/migrar|equival|normaliz|cargas|sync/, 'repetir'], [/auditoria|seguranca/, 'escudo'], [/token|acesso/, 'chave'], [/empresa/, 'predio'], [/grupo|usuario|pessoas|curriculo/, 'pessoas'], [/consumo|dashboard|relatorio|painel|visao|financeiro/, 'grafico'],
    [/vaga|funcoes/, 'mala'], [/segmento|perfis|processo|intenc/, 'funil'], [/favorito/, 'estrela'], [/tabela|campos|datasets/, 'tabela'], [/base|embedding/, 'base'], [/glossario/, 'livro'], [/edital|editais/, 'doc'], [/configurac|parametro|identidade/, 'ajuste'], [/\bia\b|analisador|decis|shadow|aprendizado/, 'faisca'], [/instalador|agente/, 'janelas'],
  ];
  const iconeDaRotina = (n) => ICONES_ROTINA.find(([re]) => re.test(liso(n)))?.[1] || 'grade';
  const iconeDaSecao = (n) => ICONES.find(([re]) => re.test(liso(n)))?.[1] || 'grade';
  const irInicio = () => (TELA === 'gestao' ? $('.sidebar-nav a[data-admin-tab="inicio"]')?.click() : window.mostrarInicio?.());
  const temInicio = () => TELA === 'gestao' || typeof window.mostrarInicio === 'function';
  let au = {};

  function quadroAtivo() {
    const f = $('#mdi-content iframe.active') || $$('#mdi-content iframe').find(visivel);
    try { return f?.contentDocument || null; } catch (_) { return null; }
  }
  // Empresa da guia: botão dentro da rotina (IA Service, IA Command, IA Recruit) ou da casca (IA Talk, IA Licita).
  function botaoDaGuia() {
    if (!$('.mdi-tab.active') && TELA === 'shell') return null;
    const daCasca = $('#mdi-emp-bar:not([hidden]) #mdi-emp-btn');
    return daCasca || (TELA === 'shell' ? quadroAtivo()?.getElementById('_mdi-emp-btn') : null) || null;
  }
  // Rotina que segue a empresa geral (ex.: Pessoas e acessos) trava o botão dela: quem troca é o geral.
  const trocadorDeEmpresa = () => { const g = botaoDaGuia(); return g && !g.disabled ? g : botaoGeral() || g; };
  // No IA Command e no IA Recruit a lista de empresas da guia não tem id.
  const listaDaGuia = () => $('#_mdi-seletor-empresa') || $$('body > div[style*="max-content"]').find((d) => $('button[data-id]', d));
  // Essa lista sem id recebe a mesma aparência das outras (aurora.css); a atual é a que tem o ✓.
  function vestirListaDaGuia() {
    const d = listaDaGuia();
    if (!d || d.id || d.classList.contains('au-lista-emp')) return;
    d.classList.add('au-lista-emp');
    $$('button[data-id]', d).forEach((b) => b.classList.toggle('atual', b.children.length > 2));
  }
  const nomeDaGuia = (b) => ($('._mdi-emp-name, .mdi-emp-nome', b)?.textContent || '').trim();

  const TOM = ':root[data-theme="dark"]{--bg-base:#0e1526;--bg-card:#131c31;--bg-sidebar:#131c31;--bg-hover:#1c2743;--border:#263250;--border-hi:#364568}:root[data-theme="dark"] .con-badge.connected{background:#14532d;color:#bbf7d0}:root[data-theme="dark"] .con-badge.waiting{background:#5b3a0a;color:#fde68a}:root[data-theme="dark"] .btn-ghost[style*="#1e3a8a"]{color:#a9c3f5!important}';
  // Tela embutida dentro da rotina (Jobs, Atendimento do IA Talk): só o mesmo tom no tema escuro.
  function pintarInterno(f) {
    try {
      const d = f.contentDocument;
      if (!d?.head || d.getElementById('_aurora-tom')) return;
      repassarTema(d, 2);
      const s = d.createElement('style');
      s.id = '_aurora-tom';
      s.textContent = TOM;
      d.head.append(s);
    } catch (_) { /* outro endereço: fica como está */ }
  }
  function vestirQuadros() {
    $$('#mdi-content iframe, .adm-tab-content iframe').forEach((f) => {
      try {
        const doc = f.contentDocument;
        if (!doc?.head || doc.getElementById('_aurora')) return;
        repassarTema(doc, 1);
        $$('iframe', doc).forEach(pintarInterno);
        doc.addEventListener('load', (e) => { if (e.target.tagName === 'IFRAME') pintarInterno(e.target); }, true);
        const s = doc.createElement('style');
        s.id = '_aurora';
        s.textContent = '#_mdi-emp-bar{position:fixed!important;top:0!important;right:12px!important;left:auto!important;width:auto!important;height:0!important;min-height:0!important;margin:0!important;padding:0!important;border:0!important;overflow:hidden!important;visibility:hidden!important}#_mdi-emp-btn{height:0!important;min-height:0!important;padding:0!important;border:0!important}.jobs-frame{height:calc(100vh - 32px)!important}' + TOM;
        doc.head.append(s);
        doc.addEventListener('keydown', atalho, true);
        doc.addEventListener('pointerdown', () => fechar(), true);
      } catch (_) { /* rotina de outro endereço: fica como está */ }
    });
  }

  // IA Licita e IA Gestão não têm o botão de fixar o menu que os outros sistemas têm.
  function fixarMenu(sb, logo) {
    if (SISTEMA === 'ia-command') { lembrarMenuFixo(sb, logo); return; }
    const CHAVE = { 'ia-licita': 'licita_menu_fixo', 'ia-admin': 'gestao_menu_fixo' }[SISTEMA];
    if (!CHAVE) return;
    const b = novo('<button type="button" class="sidebar-pin-btn"></button>');
    const aplicar = (fixo) => {
      sb.classList.toggle('pinned', fixo);
      $('.layout').classList.toggle('sidebar-pinned', fixo);
      b.textContent = fixo ? '◀' : '▶';
      b.title = fixo ? 'Recolher menu' : 'Fixar menu';
      b.setAttribute('aria-label', b.title);
    };
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const fixo = !sb.classList.contains('pinned');
      try { localStorage.setItem(CHAVE, fixo ? '1' : '0'); } catch (_) {}
      aplicar(fixo);
    });
    logo.append(b);
    // No IA Gestão, clicar no alto do menu também fixa e solta: a seta e a memória acompanham.
    if (SISTEMA === 'ia-admin') {
      logo.addEventListener('click', () => setTimeout(() => {
        const agora = sb.classList.contains('pinned');
        try { localStorage.setItem(CHAVE, agora ? '1' : '0'); } catch (_) {}
        aplicar(agora);
      }, 0));
    }
    let fixo = false;
    try { fixo = localStorage.getItem(CHAVE) === '1'; } catch (_) {}
    aplicar(fixo);
  }

  // O IA Command tem o botão, mas solta o menu toda vez que abre: aqui só se guarda e repõe a escolha.
  function lembrarMenuFixo(sb, logo) {
    const CHAVE = 'command_menu_fixo';
    const pronto = () => {
      let fixo = sb.classList.contains('pinned');
      try {
        if (localStorage.getItem(CHAVE) === '1' && !fixo && !window.matchMedia('(max-width: 900px)').matches) { window.toggleSidebar?.(); fixo = sb.classList.contains('pinned'); }
      } catch (_) {}
      new MutationObserver(() => {
        const agora = sb.classList.contains('pinned');
        if (agora === fixo) return;
        fixo = agora;
        try { localStorage.setItem(CHAVE, fixo ? '1' : '0'); } catch (_) {}
      }).observe(sb, { attributes: true, attributeFilter: ['class'] });
    };
    if ($('.sidebar-pin-btn', logo)) { pronto(); return; }
    // O botão entra no fim da montagem do menu, no mesmo passo em que ele é solto.
    const espera = new MutationObserver(() => { if ($('.sidebar-pin-btn', logo)) { espera.disconnect(); pronto(); } });
    espera.observe(logo, { childList: true });
  }

  function montarCasca() {
    const sb = $('#sidebar');
    const logo = $('.sidebar-logo', sb);
    const propria = typeof window.closeSidebarDrawer !== 'function';
    // A página inicial do IAHub continua no fim da lista de sistemas que este botão abre.
    const sis = novo(`<button type="button" class="au-b au-sis" aria-haspopup="menu" title="Trocar de sistema"><i></i><span><strong></strong><small>Trocar de sistema</small></span>${ic('baixo')}</button>`);
    // O alto do menu fixa e solta o menu ao clicar: trocar de sistema não pode acionar isso.
    sis.addEventListener('click', (e) => e.stopPropagation());
    logo.prepend(sis);
    fixarMenu(sb, logo);

    const topo = novo(`<div class="au-topo">
      <button type="button" class="au-b au-proc" title="Buscar rotina (Ctrl+K)">${ic('busca')}<span>Buscar</span><kbd>Ctrl K</kbd></button>
      <button type="button" class="au-b au-ini" title="Início">${ic('casa')}<span>Início</span></button>
      <div class="au-favs" hidden><button type="button" class="au-b au-favs-cab" title="Favoritas">${ic('estrela')}<span>Favoritas</span><span class="nav-arrow" aria-hidden="true">▾</span></button><div class="au-favs-l"></div></div>
      <div class="au-rot">Rotinas</div></div>`);
    $('.sidebar-nav', sb).before(topo);
    // Abre e fecha como os grupos do menu; a escolha vale para todos os sistemas neste navegador.
    const cab = $('.au-favs-cab', topo);
    const abrirFavs = (sim) => { $('.au-favs', topo).classList.toggle('open', sim); cab.setAttribute('aria-expanded', String(sim)); };
    let favsFechadas = false;
    try { favsFechadas = localStorage.getItem('aurora_favoritas_fechadas') === '1'; } catch (_) {}
    abrirFavs(!favsFechadas);
    cab.addEventListener('click', () => {
      const abrir = !$('.au-favs', topo).classList.contains('open');
      try { localStorage.setItem('aurora_favoritas_fechadas', abrir ? '0' : '1'); } catch (_) {}
      abrirFavs(abrir);
    });
    const pe = novo('<button type="button" class="au-b au-eu" aria-haspopup="dialog"><span class="au-av"></span><span class="au-nome"></span></button>');
    sb.append(pe);
    pe.addEventListener('click', alternar(pe, conta));
    // Só mudam de lugar na tela: quem abre a lista e troca de sistema é o seletor de hoje.
    acionar(sis, () => $('.seletor-sistema-btn, #_sistemas-btn, #btn-seletor-sistemas') || { click: () => { location.href = '/iahub.html'; } }, () => visivel($('.seletor-sistema-painel')) || visivel($('#_sistemas-dropdown')));
    $('.au-proc', topo).addEventListener('click', () => buscar($('.au-proc', topo)));
    $('.au-ini', topo).addEventListener('click', () => { irInicio(); window.closeSidebarDrawer?.(); });

    const dir = novo(`<div class="au-dir"><button type="button" class="au-b au-fav" aria-pressed="false" hidden>${ic('estrela')}</button><button type="button" class="au-emp" hidden>${ic('predio')}<span></span>${ic('baixo')}</button></div>`);
    const tit = novo('<div class="au-tit"></div>');
    if (TELA === 'shell') {
      const faixa = $('.mdi-tabbar-wrap');
      const casa = novo(`<button type="button" class="au-b au-aba" title="Início" aria-label="Início">${ic('casa')}</button>`);
      casa.addEventListener('click', irInicio);
      const mais = novo(`<button type="button" class="au-b au-mais" title="Abrir rotina (Ctrl+K)" aria-label="Abrir rotina">${ic('mais')}</button>`);
      mais.addEventListener('click', () => buscar(mais));
      faixa.prepend(casa);
      const qtd = novo(`<button type="button" class="au-b au-qtd" aria-haspopup="dialog" hidden><span></span>${ic('baixo')}</button>`);
      qtd.addEventListener('click', alternar(qtd, listaDeAbas));
      faixa.append(qtd, mais, tit, dir);
      au.casa = casa;
      au.qtd = qtd;
      // A roda do mouse percorre as guias quando não cabem todas.
      $('.mdi-tabbar').addEventListener('wheel', (e) => { if (!e.deltaX) $('.mdi-tabbar').scrollLeft += e.deltaY; }, { passive: true });
    } else {
      const faixa = novo('<div class="au-faixa"></div>');
      faixa.append(tit, dir);
      $('.main').prepend(faixa);
    }
    const tema = botaoTema();
    $('.au-emp', dir).before(tema);
    const fav = $('.au-fav', dir);
    fav.addEventListener('click', () => { const l = linkAtivo(); if (l?.chave) favoritar(l.chave); });
    const emp = $('.au-emp', dir);
    acionar(emp, trocadorDeEmpresa, () => visivel(listaDaGuia()) || visivel($('#mdi-emp-menu')) || geralAberta());

    const barra = novo(`<nav class="au-barra" aria-label="Navegação">
      <button type="button" class="au-b" data-b="ini">${ic('casa')}<span>Início</span></button><button type="button" class="au-b" data-b="busca">${ic('busca')}<span>Buscar</span></button>
      ${TELA === 'shell' ? `<button type="button" class="au-b" data-b="abertas">${ic('janelas')}<span>Abertas</span></button>` : ''}<button type="button" class="au-b" data-b="menu">${ic('menu')}<span>Menu</span></button></nav>`);
    barra.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b?.dataset.b === 'ini') { if (temInicio()) irInicio(); else location.href = '/iahub.html'; }
      if (b?.dataset.b === 'busca') buscar(b);
      if (b?.dataset.b === 'abertas') alternar(b, abertas)();
      if (b?.dataset.b === 'menu') { if (propria) sb.classList.toggle('drawer-open'); else window.toggleSidebar?.(); }
    });
    document.body.append(barra);
    if (['ia-command', 'recrutamento'].includes(SISTEMA)) new MutationObserver(vestirListaDaGuia).observe(document.body, { childList: true });
    // No celular o menu é uma gaveta. IA Recruit e IA Gestão não têm uma; a do IA Talk não tem estilo.
    const estreita = () => window.matchMedia('(max-width: 900px)').matches;
    if (propria) window.closeSidebarDrawer = () => sb.classList.remove('drawer-open');
    if (propria || SISTEMA === 'ia-talk') {
      raiz.dataset.auGaveta = '';
      const veu = novo('<div class="au-veu-menu"></div>');
      veu.addEventListener('click', () => window.closeSidebarDrawer());
      document.body.append(veu);
      // Sem isto, tocar no alto do menu fixaria o menu do computador.
      logo.addEventListener('click', (e) => { if (estreita() && !e.target.closest('a, .au-sis')) { e.stopPropagation(); window.closeSidebarDrawer(); } }, true);
    }
    $('.sidebar-nav', sb).addEventListener('click', (e) => { if (estreita() && e.target.closest('a.nav-item')) window.closeSidebarDrawer?.(); });
    au = { ...au, sb, sis, topo, dir, tit, fav, emp, tema, barra };
  }

  // Lista das abas abertas, com o nome inteiro de cada uma (computador; no celular é o "Abertas" da barra).
  const abasAbertas = () => $$('.mdi-tabbar .mdi-tab');
  function listaDeAbas(dono) {
    const no = novo('<div class="au-painel au-lista-abas" role="dialog" aria-label="Abas abertas"><div class="au-la-cab"><strong></strong><button type="button" class="au-b">Fechar as outras</button></div><div></div></div>');
    const outras = $('.au-la-cab button', no);
    const desenhar = () => {
      const abas = abasAbertas();
      if (!abas.length) { fechar(); return; }
      const nome = (t) => $('.mdi-tab-label', t).textContent.trim();
      let guardadas = [];
      try { guardadas = JSON.parse(sessionStorage.getItem(GUIAS[SISTEMA]) || 'null')?.tabs || []; } catch (_) {}
      $('.au-la-cab strong', no).textContent = abas.length === 1 ? '1 aba aberta' : `${abas.length} abas abertas`;
      outras.hidden = abas.length < 2 || !abas.some((t) => t.classList.contains('active'));
      no.lastElementChild.replaceChildren(...abas.map((t) => {
        // A mesma rotina aberta para empresas diferentes: o nome da empresa separa uma da outra.
        const empresa = abas.some((o) => o !== t && nome(o) === nome(t)) ? guardadas.find((g) => g.k === t.dataset.url)?.empresaNome || '' : '';
        const l = novo(`<div class="au-la${t.classList.contains('active') ? ' on' : ''}"><button type="button" class="au-b"><span>${esc(nome(t))}</span>${empresa ? `<small>${esc(empresa)}</small>` : ''}</button><button type="button" class="au-b" aria-label="Fechar ${esc(nome(t))}" title="Fechar">${ic('x')}</button></div>`);
        l.children[0].addEventListener('click', () => { fechar(); t.click(); });
        l.children[1].addEventListener('click', () => { $('.mdi-tab-close', t).click(); setTimeout(desenhar, 0); });
        return l;
      }));
    };
    outras.addEventListener('click', () => { abasAbertas().filter((t) => !t.classList.contains('active')).forEach((t) => $('.mdi-tab-close', t).click()); fechar(); });
    desenhar();
    const r = dono.getBoundingClientRect();
    Object.assign(no.style, { top: `${r.bottom + 6}px`, left: `${Math.max(12, Math.min(r.right - 360, innerWidth - 372))}px`, maxHeight: `calc(100dvh - ${Math.round(r.bottom) + 18}px)` });
    mostrar(no, dono);
    $('.on button', no)?.scrollIntoView({ block: 'nearest' });
  }
  // A aba em uso nunca fica cortada: a faixa anda até ela quando a aba, a quantidade ou a largura muda.
  let vista = '';
  function mostrarAbaAtiva() {
    const faixa = $('.mdi-tabbar');
    const t = $('.mdi-tab.active', faixa);
    const agora = t ? [t.dataset.url || t.textContent, faixa.children.length, faixa.clientWidth].join('|') : '';
    if (agora === vista) return;
    vista = agora;
    if (!t) return;
    const f = faixa.getBoundingClientRect(), a = t.getBoundingClientRect();
    if (a.left < f.left) faixa.scrollLeft -= f.left - a.left;
    else if (a.right > f.right) faixa.scrollLeft += Math.ceil(a.right - f.right);
  }

  function abertas(dono) {
    const no = novo('<div class="au-painel au-abertas" role="dialog" aria-label="Rotinas abertas"></div>');
    $$('.mdi-tabbar .mdi-tab').forEach((t) => {
      const l = novo(`<div class="${t.classList.contains('active') ? 'on' : ''}"><button type="button" class="au-b">${esc($('.mdi-tab-label', t).textContent)}</button><button type="button" class="au-b" aria-label="Fechar">${ic('x')}</button></div>`);
      l.children[0].addEventListener('click', () => { fechar(); t.click(); });
      l.children[1].addEventListener('click', () => { fechar(); $('.mdi-tab-close', t).click(); });
      no.append(l);
    });
    if (!no.children.length) no.innerHTML = '<p>Nenhuma rotina aberta.</p>';
    mostrar(no, dono);
  }

  // IA Gestão: o menu de hoje é uma lista só. Os mesmos links são distribuídos nos grupos da tela Início.
  function agruparGestao() {
    const nav = $('.sidebar-nav');
    if (TELA !== 'gestao' || typeof INI_GRUPOS === 'undefined' || !$('a[data-admin-tab]', nav) || $('.au-grupo', nav)) return;
    const antigo = [...nav.children];
    INI_GRUPOS.forEach((g) => {
      const links = g.itens.map(([id]) => $(`a[data-admin-tab="${id}"]`, nav)).filter(Boolean);
      if (!links.length) return;
      const cab = novo(`<div class="nav-section-hdr au-grupo open"><span class="nav-label">${esc(g.titulo)}</span><span class="nav-arrow">▾</span></div>`);
      const corpo = novo('<div class="nav-section-body open"></div>');
      corpo.append(...links);
      cab.addEventListener('click', () => { const aberto = corpo.classList.toggle('open'); cab.classList.toggle('open', aberto); });
      nav.append(cab, corpo);
    });
    // O que sobrou (Início e o que ainda não estiver em grupo) continua no menu.
    if (!$$('a[data-admin-tab]:not([data-admin-tab="inicio"])', antigo[1]).length) antigo[0].hidden = true;
    const frase = $$('#adm-tab-inicio *').find((e) => !e.children.length && e.textContent.includes('ou use as abas acima'));
    if (frase) frase.textContent = frase.textContent.replace('ou use as abas acima', 'ou use o menu');
  }

  // Início do sistema: saudação e pesquisa, as rotinas da pessoa em destaque e todas as rotinas em colunas.
  // O inicio-sistemas.js redesenha a tela quando o menu muda ou em "Recolher tudo"; aqui ela é vestida de novo.
  const ONDAS = Array.from({ length: 15 }, (_, k) => `<path opacity="${(0.06 + k * 0.014).toFixed(3)}" d="M0 ${150 + k * 7}C380 ${40 + k * 17} 720 ${290 - k * 7} 1080 ${120 + k * 9}S1620 ${k * 20 - 20} 1900 ${70 + k * 11}"/>`).join('');
  function vestirInicio() {
    const inicio = $('#mdi-empty');
    const barra = inicio && $(':scope > .inicio-barra', inicio);
    if (!barra) return;
    const topo = novo(`<div class="au-abre"><svg viewBox="0 0 1900 260" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">${ONDAS}</svg><div><h1></h1><p></p></div>
      <button type="button" class="au-b au-campo">${ic('busca')}<span>O que você quer abrir?</span><kbd>Ctrl K</kbd></button></div>`);
    $('.au-campo', topo).addEventListener('click', (e) => buscar(e.currentTarget));
    const corpo = novo('<div class="au-corpo"><div class="au-dest" role="group" aria-label="Suas rotinas" hidden></div></div>');
    const soltos = $$(':scope > .inicio-grupo', inicio);
    const grupos = novo('<div class="au-grupos"></div>');
    grupos.append(...soltos);
    $('h1', barra).replaceWith(novo('<h2>Todas as rotinas</h2>'));
    barra.hidden = !soltos.length;
    corpo.append(barra, grupos);
    corpo.append(...inicio.children);
    inicio.replaceChildren(topo, corpo);
  }
  // Primeiro as favoritas; se faltar, as últimas usadas. Sempre dentro do que está no menu da pessoa.
  function pintarInicio(links, favs, nome) {
    const topo = $('#mdi-empty > .au-abre');
    if (!topo) return;
    const quem = pessoa().primeiro;
    trocar($('h1', topo), esc(`${saudacao()}${quem ? `, ${quem}` : ''}`));
    trocar($('p', topo), esc([nome, empresaGeral()].filter(Boolean).join(' · ')));
    const usadas = eu.recentes.map((r) => links.find((l) => l.chave === r.chave)).filter((l) => l && !favs.includes(l));
    const itens = [...favs.slice(-5), ...usadas].slice(0, 5);
    const dest = $('#mdi-empty .au-dest');
    const assina = JSON.stringify(itens.map((l) => [l.chave, l.nome, favs.includes(l)]));
    if (dest._assina === assina) return;
    dest._assina = assina;
    dest.hidden = !itens.length;
    dest.replaceChildren(...itens.map((l) => {
      const b = novo(`<button type="button" class="au-b" title="${esc(l.nome)}"><i>${ic(iconeDaRotina(l.nome))}</i>${favs.includes(l) ? ic('estrela') : ''}<span><strong>${esc(l.nome)}</strong><small>${esc(l.secao)}</small></span></button>`);
      b.addEventListener('click', () => linksDaTela().find((x) => x.chave === l.chave)?.el.click());
      return b;
    }));
  }

  function atualizar() {
    if (!au.sb) return;
    agruparGestao();
    $$('.nav-section-hdr', au.sb).forEach((h) => {
      if ($('.au-i', h)) return;
      const nome = $('.nav-label', h)?.textContent.trim() || '';
      h.prepend(novo(ic(iconeDaSecao(nome))));
      h.title ||= nome;
    });
    $$('.nav-section-hdr, .nav-parent', au.sb).forEach((h) => { if (!h.hasAttribute('tabindex')) { h.tabIndex = 0; h.setAttribute('role', 'button'); h._au = true; } if (h._au) h.setAttribute('aria-expanded', String(h.classList.contains('open'))); });

    $$('.inicio-grupo-cab').forEach((h) => {
      if ($('.au-i', h)) return;
      const nome = h.textContent.replace(/^[^\p{L}\p{N}]+/u, '').trim();
      h.innerHTML = `${ic(iconeDaSecao(nome))}<span>${esc(nome)}</span><small aria-hidden="true">${$$('.inicio-card', h.parentElement).length}</small>`;
    });

    vestirInicio();
    $$('.inicio-card').forEach((k) => {
      const i = $('.inicio-card-icon', k);
      if (i && !$('.au-i', i)) i.innerHTML = ic(iconeDaRotina($('strong', k)?.textContent));
    });
    pintarTema(au.tema);

    const sis = au.sis;
    const nome = nomeSistema(SISTEMA) || $('.sidebar-logo .logo-text')?.textContent.trim() || 'IAHub';
    trocar($('i', sis), iconeSis({ code: SISTEMA }).replace('<svg', '<svg width="24" height="24"'));
    trocar($('strong', sis), esc(SISTEMA === 'ia-admin' ? 'IA Gestão' : nome));

    const links = linksDaTela();
    const favs = eu.favoritas.map((c) => links.find((l) => l.chave === c)).filter(Boolean);
    pintarInicio(links, favs, nome);
    const caixa = $('.au-favs', au.topo);
    caixa.hidden = !favs.length;
    const lista = $('.au-favs-l', caixa);
    const assina = favs.map((f) => f.chave).join();
    if (lista._assina !== assina) {
      lista._assina = assina;
      lista.replaceChildren(...favs.map((f) => {
        const b = novo(`<button type="button" class="au-b" title="${esc(f.nome)}"><span>${esc(f.nome)}</span></button>`);
        b.addEventListener('click', () => linksDaTela().find((l) => l.chave === f.chave)?.el.click());
        return b;
      }));
    }

    const guia = $('.mdi-tab.active');
    const atual = linkAtivo(links);
    const noInicio = TELA === 'gestao' ? atual?.el.dataset.adminTab === 'inicio' : !guia;
    au.casa?.classList.toggle('on', noInicio);
    if (au.casa) au.casa.hidden = !temInicio();
    $('.au-ini', au.topo).hidden = !temInicio();
    $('.au-ini', au.topo).classList.toggle('on', noInicio);
    $('[data-b="ini"]', au.barra).classList.toggle('on', noInicio);
    if (TELA === 'shell') trocar($('[data-b="abertas"] span', au.barra), `Abertas ${$$('.mdi-tabbar .mdi-tab').length}`);
    if (au.qtd) {
      const n = abasAbertas().length;
      au.qtd.hidden = n < 2;
      trocar($('span', au.qtd), String(n));
      au.qtd.title = `Ver as ${n} abas abertas`;
      au.qtd.setAttribute('aria-label', au.qtd.title);
      mostrarAbaAtiva();
    }
    trocar(au.tit, esc(guia ? $('.mdi-tab-label', guia).textContent : atual?.nome || 'Início'));

    const podeFav = temHub && !noInicio && !!atual?.chave;
    au.fav.hidden = !podeFav;
    if (podeFav) {
      const on = eu.favoritas.includes(atual.chave);
      au.fav.setAttribute('aria-pressed', String(on));
      au.fav.title = on ? 'Tirar das favoritas' : 'Marcar como favorita';
      au.fav.setAttribute('aria-label', `${au.fav.title}: ${atual.nome}`);
      lembrar(atual.chave);
    }
    const bg = botaoDaGuia();
    const texto = (bg && nomeDaGuia(bg)) || empresaGeral();
    au.emp.hidden = !texto;
    au.emp.disabled = !!trocadorDeEmpresa()?.disabled;
    au.emp.title = bg && !bg.disabled ? `Empresa desta guia: ${texto}` : `Empresa: ${texto}`;
    trocar($('span', au.emp), esc(texto));
    vestirQuadros();
    pintarPessoa();
  }

  async function iniciarCasca() {
    montarCasca();
    let marcado = false;
    const logo = () => { if (!marcado) { marcado = true; requestAnimationFrame(() => { marcado = false; atualizar(); }); } };
    const olho = new MutationObserver(logo);
    const nav = $('.sidebar-nav');
    olho.observe(nav, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    if ($('.mdi-tabbar')) olho.observe($('.mdi-tabbar'), { childList: true, subtree: true, attributes: true, attributeFilter: ['class'], characterData: true });
    if ($('#mdi-content')) olho.observe($('#mdi-content'), { childList: true });
    if ($('#mdi-empty')) olho.observe($('#mdi-empty'), { childList: true });
    if ($('#mdi-emp-btn')) olho.observe($('#mdi-emp-btn'), { childList: true });
    $$('.adm-tab-content').forEach((t) => olho.observe(t, { attributes: true, attributeFilter: ['class'] }));
    document.addEventListener('load', (e) => { if (e.target.tagName === 'IFRAME') { vestirQuadros(); logo(); } }, true);
    nav.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target._au) { e.preventDefault(); e.target.click(); } });
    // Nome da empresa e quantidade de mensagens mudam dentro das rotinas e por consulta periódica.
    setInterval(() => { if (!document.hidden) atualizar(); }, 1000);
    atualizar();
    await lerPreferencias();
    atualizar();
    if (temHub) {
      if (sessionStorage.getItem(PEDIDO)) await guiasDeVolta();
      const espera = new MutationObserver(() => { if (!atenderPedido()) espera.disconnect(); });
      if (atenderPedido()) espera.observe(nav, { childList: true });
    }
  }

  // ── Início do IAHub ───────────────────────────────────────────────────────────
  // Rotinas abertas nos sistemas. Só entram as liberadas para a pessoa.
  function guiasGuardadas() {
    return Object.entries(GUIAS).flatMap(([sistema, guarda]) => {
      let d = null;
      try { d = JSON.parse(sessionStorage.getItem(guarda) || 'null'); } catch (_) {}
      const talk = sistema === 'ia-talk';
      return ((talk ? d?.abas : d?.tabs) || []).flatMap((t) => {
        const nome = (talk ? t.rotulo : t.label) || '';
        if (!eu.rotinas.some((r) => r.sistema === sistema && liso(r.nome) === liso(nome))) return [];
        return [{ nome, sistema, detalhe: t.empresaNome || '', abre: () => {
          // O sistema reabre as guias guardadas; aqui só muda qual delas vem à frente.
          if (talk) Object.assign(d, { ativa: t.url, ativaEmpresa: t.empresa ?? null }); else d.active = t.k;
          try { sessionStorage.setItem(guarda, JSON.stringify(d)); } catch (_) {}
          abrirSistema(sistema);
        } }];
      });
    });
  }
  function painelDeRotinas(dono, titulo, itens, vazio) {
    const no = novo(`<div class="au-painel au-solto" role="dialog" aria-label="${esc(titulo)}"><h3>${esc(titulo)}</h3><div class="au-lista"></div></div>`);
    $('.au-lista', no).replaceChildren(...itens.map((i) => {
      const b = novo(`<button type="button" class="au-b">${ic(iconeDaRotina(i.nome))}<span><strong>${esc(i.nome)}</strong><small>${esc([nomeSistema(i.sistema), i.detalhe].filter(Boolean).join(', '))}</small></span></button>`);
      b.addEventListener('click', () => { fechar(); i.abre(); });
      return b;
    }));
    if (!itens.length) $('.au-lista', no).innerHTML = `<p>${esc(vazio)}</p>`;
    const r = dono.getBoundingClientRect();
    Object.assign(no.style, { top: `${r.bottom + 8}px`, left: `${Math.max(12, Math.min(r.left, innerWidth - 402))}px` });
    mostrar(no, dono);
  }
  // Todas as rotinas liberadas, por sistema e seção.
  let sistemaDoMega = '';
  function todasAsRotinas(dono) {
    const lista = window.IAHSeletorSistemas.ordenarSistemas(eu.sistemas).filter((s) => eu.rotinas.some((r) => r.sistema === s.code));
    const no = novo('<div class="au-painel au-mega" role="dialog" aria-label="Todas as rotinas"><div class="au-abas"></div><div class="au-cols"></div></div>');
    const desenhar = (code) => {
      sistemaDoMega = code;
      no.style.setProperty('--c', CORES[code] || '#0a4bc4');
      $$('.au-abas .au-b', no).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.s === code)));
      const secoes = new Map();
      eu.rotinas.filter((r) => r.sistema === code).forEach((r) => secoes.set(r.secao, [...(secoes.get(r.secao) || []), r]));
      $('.au-cols', no).replaceChildren(...[...secoes].map(([nome, rs]) => {
        const s = novo(`<section><h3>${ic(iconeDaSecao(nome))}${esc(nome || nomeSistema(code))}</h3></section>`);
        rs.forEach((r) => { const b = novo(`<button type="button" class="au-b">${esc(r.nome)}</button>`); b.addEventListener('click', () => { fechar(); abrirRotina(r.chave); }); s.append(b); });
        return s;
      }));
    };
    $('.au-abas', no).replaceChildren(...lista.map((s) => { const b = novo(`<button type="button" class="au-b" data-s="${esc(s.code)}">${esc(s.name)}</button>`); b.addEventListener('click', () => desenhar(s.code)); return b; }));
    if (lista.length) desenhar(lista.some((s) => s.code === sistemaDoMega) ? sistemaDoMega : lista[0].code);
    else $('.au-cols', no).innerHTML = `<p>${lido ? 'Nenhuma rotina liberada para esta empresa.' : 'Carregando suas rotinas…'}</p>`;
    const topo = Math.round(dono.closest('header').getBoundingClientRect().bottom);
    Object.assign(no.style, { top: `${topo}px`, maxHeight: `calc(100dvh - ${topo}px)` });
    mostrar(no, dono);
  }

  async function iniciarHub() {
    const tela = novo(`<div class="au-hub"><header class="au-hub-topo"><a class="au-marca" href="/iahub.html" aria-label="IAHub"><i></i><span>IAHub</span></a>
      <button type="button" class="au-b au-lk opc" data-b="inicio" aria-current="page">Início</button>
      <button type="button" class="au-b au-lk" data-b="rotinas" aria-haspopup="dialog" aria-label="Rotinas"><span>Rotinas${ic('baixo')}</span><i>${ic('menu')}</i></button>
      <button type="button" class="au-b au-lk opc" data-b="favoritas" aria-haspopup="dialog">Favoritas${ic('baixo')}</button><span class="au-vao"></span>
      <button type="button" class="au-b au-lk" data-b="busca" title="Buscar rotina (Ctrl+K)" aria-label="Buscar rotina">${ic('busca')}<span>Buscar</span></button>
      <button type="button" class="au-b au-lk opc" data-b="abertas" aria-haspopup="dialog" title="Rotinas que ficaram abertas nos sistemas">Abertas <em>0</em></button>
      <button type="button" class="au-emp" title="Trocar a empresa" hidden>${ic('predio')}<span></span>${ic('baixo')}</button>
      <button type="button" class="au-b au-lk-eu" aria-haspopup="dialog"><span class="au-av"></span></button></header>
      <section class="au-heroi"><svg viewBox="0 0 1360 380" preserveAspectRatio="xMinYMax slice" aria-hidden="true"><g fill="none" stroke="#fff"><circle cx="286" cy="190" r="190" opacity=".16"/><circle cx="286" cy="190" r="270" opacity=".1"/><circle cx="286" cy="190" r="360" opacity=".07"/></g><path d="M-10 312C240 392 620 402 1010 384H-10z" fill="#06276f" opacity=".7"/><path d="M-10 296C220 384 620 398 1000 384C620 378 250 352-10 296z" fill="#e0121b"/></svg>
      <div class="au-placa"></div><div class="au-fala"><h1></h1><p></p><button type="button" class="au-b au-campo">${ic('busca')}O que você quer abrir?<kbd>Ctrl K</kbd></button><div class="au-atalhos"></div></div></section>
      <section class="au-siss" aria-label="Seus sistemas"></section>
      <div class="au-dois"><section class="au-precisa" hidden><h2>Precisa de você</h2><div><p>Consultando…</p></div></section><section class="au-parou" hidden><h2>Continue de onde parou</h2><div class="au-cont"></div></section></div>
      <footer class="au-pe"><b>IAHub, da J2A Consultoria</b><span></span><span>Política de Privacidade</span></footer></div>`);
    document.body.prepend(tela);
    const buscaB = $('[data-b="busca"]', tela);
    buscaB.addEventListener('click', () => buscar(buscaB));
    $('.au-campo', tela).addEventListener('click', (e) => buscar(e.currentTarget));
    $('[data-b="inicio"]', tela).addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
    const rotinasB = $('[data-b="rotinas"]', tela);
    rotinasB.addEventListener('click', alternar(rotinasB, todasAsRotinas));
    const favoritasB = $('[data-b="favoritas"]', tela);
    favoritasB.addEventListener('click', alternar(favoritasB, (b) => painelDeRotinas(b, 'Favoritas', eu.favoritas.map((c) => eu.rotinas.find((r) => r.chave === c)).filter(Boolean).map((r) => ({ nome: r.nome, sistema: r.sistema, detalhe: r.secao, abre: () => abrirRotina(r.chave) })), 'Marque a estrela em uma rotina, dentro do sistema, e ela aparece aqui.')));
    const abertasB = $('[data-b="abertas"]', tela);
    abertasB.addEventListener('click', alternar(abertasB, (b) => painelDeRotinas(b, 'Rotinas abertas', guiasGuardadas(), 'Nenhuma rotina aberta.')));
    const contaB = $('.au-lk-eu', tela);
    contaB.addEventListener('click', alternar(contaB, conta));
    const emp = $('.au-emp', tela);
    const tema = botaoTema();
    emp.before(tema);
    pintarTema(tema);
    new MutationObserver(() => pintarTema(tema)).observe(raiz, { attributes: true, attributeFilter: ['data-theme'] });
    acionar(emp, botaoGeral, geralAberta);

    await Promise.all([window._iahubAuthReady, lerPreferencias()]);
    pintarTema(tema);
    // Sem resposta do servidor não se sabe o que está liberado: melhor a Clássica do que um Início vazio.
    if (!temHub) throw new Error('preferências indisponíveis');
    const [empresas, cfg] = await Promise.all([fetch('/api/empresas/minhas').then((r) => r.json()).catch(() => []), fetch('/api/config/publico').then((r) => r.json()).catch(() => ({}))]);
    const e = Array.isArray(empresas) ? empresas.find((x) => x.id === window._iahubEmpresa?.id) : null;
    const nomeEmp = e?.razao_social || e?.nome || '';
    const placa = $('.au-placa', tela);
    // Logo para fundo escuro; sem ela, a da tela de entrada; sem nenhuma, ou se os arquivos falharem, o nome.
    const logos = [e?.logo_fundo_escuro_url, e?.login_logo_url].filter(Boolean);
    const mostrarLogo = () => {
      const url = logos.shift();
      placa.innerHTML = url ? `<img src="${esc(url)}" alt="${esc(nomeEmp)}">` : `<strong>${esc(nomeEmp || 'IAHub')}</strong>`;
      $('img', placa)?.addEventListener('error', mostrarLogo);
    };
    mostrarLogo();
    $('h1', tela).textContent = `${saudacao()}${pessoa().primeiro ? `, ${pessoa().primeiro}` : ''}`;
    $('.au-fala p', tela).textContent = eu.sistemas.length ? 'Escolha um sistema ou procure a rotina pelo nome.' : e ? 'Nenhum sistema liberado para esta empresa. Fale com o administrador.' : 'Escolha a empresa no alto da tela para começar.';
    $('.au-pe span', tela).textContent = [cfg.sistema_nome || 'IAHub', cfg.sistema_versao].filter(Boolean).join(' ');

    const achar = (c) => eu.rotinas.find((r) => r.chave === c);
    const sistemas = window.IAHSeletorSistemas.ordenarSistemas(eu.sistemas);
    $('.au-siss', tela).replaceChildren(...sistemas.map((s) => {
      const b = novo(`<button type="button" class="au-b${s.image_url ? ' foto' : ''}" style="--c:${CORES[s.code] || '#0a4bc4'}">${s.image_url ? '' : iconeSis(s)}<strong>${esc(s.name)}</strong><span>${esc(s.description || '')}</span></button>`);
      // Imagem configurada em IA Gestão › Sistemas.
      if (s.image_url) b.style.setProperty('--foto', `url("${encodeURI(s.image_url).replace(/"/g, '%22')}")`);
      b.addEventListener('click', () => abrirSistema(s.code));
      return b;
    }));
    $('.au-atalhos', tela).replaceChildren(...eu.favoritas.map(achar).filter(Boolean).slice(-4).map((r) => {
      const b = novo(`<button type="button" class="au-b" title="${esc(nomeSistema(r.sistema))}">${esc(r.nome)}</button>`);
      b.addEventListener('click', () => abrirRotina(r.chave));
      return b;
    }));
    trocar($('em', abertasB), String(guiasGuardadas().length));
    // Pé da página: as mesmas ações do menu da conta.
    itensDaConta().filter((i) => ['alterar senha', 'sair'].includes(liso(i.nome))).forEach((i) => {
      const b = novo(`<button type="button" class="au-b">${esc(i.nome)}</button>`);
      b.addEventListener('click', () => i.el.click());
      $('.au-pe', tela).append(b);
    });
    let recentes = eu.recentes.map((r) => achar(r.chave)).filter(Boolean).slice(0, 4);
    if (!recentes.length) {
      // Primeiro acesso: uma rotina de cada sistema, para a área não ficar vazia.
      recentes = sistemas.map((s) => eu.rotinas.find((r) => r.sistema === s.code)).filter(Boolean).slice(0, 4);
      $('.au-parou h2', tela).textContent = 'Comece por aqui';
    }
    $('.au-parou', tela).hidden = !recentes.length;
    $('.au-precisa', tela).hidden = !recentes.length;
    $('.au-cont', tela).replaceChildren(...recentes.map((r) => {
      const b = novo(`<button type="button" class="au-b" style="--c:${CORES[r.sistema] || '#0a4bc4'}"><i>${iconeSis({ code: r.sistema })}</i><span><strong>${esc(r.nome)}</strong><small>${esc(nomeSistema(r.sistema))}, ${esc(r.secao)}</small></span></button>`);
      b.addEventListener('click', () => abrirRotina(r.chave));
      return b;
    }));
    const topo = () => { const n = empresaGeral(); emp.hidden = !n; trocar($('span', emp), esc(n)); pintarPessoa(); };
    topo();
    setInterval(topo, 1000);

    const pend = await fetch('/api/aparencia/pendencias', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!Array.isArray(pend) || !pend.length) {
      $('.au-precisa div', tela).innerHTML = `<p>${Array.isArray(pend) ? 'Tudo em dia: nada esperando por você agora.' : 'Não foi possível consultar as pendências agora.'}</p>`;
      return;
    }
    $('.au-precisa', tela).hidden = false;
    $('.au-precisa div', tela).replaceChildren(...pend.map((p) => {
      const b = novo(`<button type="button" class="au-b au-pend${p.urgente ? ' quente' : ''}"><b>${esc(p.quantidade)}</b><span><strong>${esc(p.titulo)}</strong><small>${esc(p.detalhe)}</small></span></button>`);
      b.addEventListener('click', () => abrirRotina(p.chave));
      return b;
    }));
  }

  // ── Login ─────────────────────────────────────────────────────────────────────
  // O caminho é o mesmo da Clássica (validação, bloqueio, administrador sem empresa e ?next=). Só muda a
  // escolha da empresa: entra na última usada; "Trocar" mostra a lista de sempre.
  function iniciarLogin() {
    const visual = $('#login-visual');
    visual.prepend(novo('<img src="/images/j2a-branca.png" alt="J2A Consultoria">'));
    visual.prepend(novo('<svg viewBox="0 0 800 800" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><g fill="none" stroke="#7fa8ff"><circle cx="400" cy="370" r="270" opacity=".22"/><circle cx="400" cy="370" r="370" opacity=".15"/><circle cx="400" cy="370" r="480" opacity=".1"/></g><path d="M-60 560C120 760 420 850 860 640V860H-60z" fill="#2f6bea" opacity=".3"/><path d="M-60 640C160 810 470 860 860 700V860H-60z" fill="#1c49b0" opacity=".75"/><path d="M-60 590C150 800 470 850 860 668C480 822 170 772-60 590z" fill="#e0121b"/><path d="M560-40C700 40 800 170 850 330V-40z" fill="#2f6bea" opacity=".28"/></svg>'));
    $('.login-card').prepend(novo('<div><div class="au-marca"><i></i><span>IAHub</span></div><div class="au-ola"><h1>Que bom ter você aqui</h1><p>Entre para continuar de onde parou.</p></div></div>'));
    const pe = novo('<div class="au-login-pe"></div>');
    $('.login-card').append(pe);
    const rodape = () => trocar(pe, `${esc($('#footer-system-name').textContent)} · Política de Privacidade · ${esc($('#footer-system-version').textContent)}`);
    rodape();
    new MutationObserver(rodape).observe($('.login-footer'), { childList: true, subtree: true, characterData: true });
    window.aplicarIdentidadeLogin = () => {};

    const sel = $('#empresa-select');
    const campo = sel.closest('.form-group');
    const aviso = novo('<p class="au-ultima" hidden></p>');
    campo.after(aviso);
    campo.hidden = true;
    const esconder = () => { aviso.hidden = true; campo.hidden = true; };
    $('#user').addEventListener('input', esconder);
    $('#pass').addEventListener('input', () => { if (sel.disabled) esconder(); });

    const original = window.carregarEmpresas;
    window.carregarEmpresas = async function (...args) {
      await original.apply(this, args);
      const opcoes = [...sel.options].filter((o) => o.value && o.value !== '__admin__');
      if (opcoes.length < 2) { campo.hidden = opcoes.length === 1; return; }
      const minha = await fetch('/api/aparencia/minha').then((r) => (r.ok ? r.json() : null)).catch(() => null);
      const ultima = opcoes.find((o) => Number(o.value) === minha?.ultima_empresa_id);
      campo.hidden = !!ultima;
      if (!ultima) return;
      sel.value = ultima.value;
      aviso.innerHTML = `Abre em <b>${esc(ultima.textContent)}</b>, a última usada. <button type="button" class="au-b">Trocar</button>`;
      aviso.hidden = false;
      $('button', aviso).addEventListener('click', () => { aviso.hidden = true; campo.hidden = false; sel.focus(); });
    };
  }

  const inicio = { login: iniciarLogin, hub: iniciarHub, shell: iniciarCasca, gestao: iniciarCasca }[TELA];
  // Se a camada falhar, a pessoa volta para a Clássica em vez de ficar com a tela pela metade.
  const seguro = async () => {
    try { await inicio(); } catch (e) {
      console.error('[aurora] falhou, voltando à Clássica:', e);
      const u = new URL(location.href);
      if (u.searchParams.get('skin') !== 'classica') { u.searchParams.set('skin', 'classica'); location.replace(u); }
    }
  };
  if (inicio) { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', seguro); else seguro(); }
})();
