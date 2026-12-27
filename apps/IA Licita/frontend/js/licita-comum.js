'use strict';

// J2A Consultoria — Helpers compartilhados do frontend do IA Licita.

window.LicitaUI = (() => {
  const API = '/app/ia-licita/api';

  function escaparHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatarMoeda(valor, sigiloso = false) {
    if (sigiloso || valor === null || valor === undefined) return 'Sigiloso / N/I';
    return Number(valor).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function formatarData(iso) {
    if (!iso) return '—';
    const norm = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(iso))
      ? `${String(iso).replace(' ', 'T')}Z`
      : iso;
    const d = new Date(norm);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  }

  // Empresa da aba (o shell grava no iframe). Lida uma vez: se a aba trocar de empresa, ela recarrega.
  let empresaDaAba = '';
  try { empresaDaAba = window.frameElement?.dataset.empresa || ''; } catch (_) { /* fora do shell */ }
  /** Endereço de arquivo aberto direto pelo navegador (link, iframe), com a empresa da aba. */
  const comEmpresa = (url) => (empresaDaAba ? `${url}${url.includes('?') ? '&' : '?'}empresa_aba=${encodeURIComponent(empresaDaAba)}` : url);
  /** Opções do socket com a empresa da aba. */
  const opcoesSocket = (extra = {}) => ({ path: '/app/ia-licita/socket.io', forceNew: true, auth: { empresa: empresaDaAba }, ...extra });

  async function requisitar(caminho, opcoes = {}) {
    const resp = await fetch(`${API}${caminho}`, {
      ...opcoes,
      headers: { 'Content-Type': 'application/json', ...(opcoes.headers || {}), ...(empresaDaAba ? { 'X-Licita-Empresa': empresaDaAba } : {}) },
    });
    const dados = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(dados?.erro?.mensagem || `Erro HTTP ${resp.status}`);
    }
    return dados;
  }

  // Multiempresa / multiusuário: preferências de tela (seções recolhidas, agrupamentos) ficam
  // separadas por empresa + usuário. O shell grava o escopo ao carregar a sessão.
  function escopoPreferencias() {
    try {
      const escopo = sessionStorage.getItem('licita_escopo') || 'sem-escopo';
      return empresaDaAba && escopo.includes(':') ? `${empresaDaAba}:${escopo.slice(escopo.indexOf(':') + 1)}` : escopo;
    } catch (_) { return 'sem-escopo'; }
  }

  function chavePreferencia(base) {
    return `${base}:${escopoPreferencias()}`;
  }

  function chaveBloco(bloco, idx) {
    const id = bloco.id || `bloco_${idx}`;
    return chavePreferencia(`licita:colapsado:${location.pathname}:${id}`);
  }

  function iniciarColapsaveis() {
    document.querySelectorAll('.lic-bloco').forEach((bloco, idx) => {
      const btn = bloco.querySelector('.lic-bloco-hdr');
      if (!btn) return;
      const chave = chaveBloco(bloco, idx);

      try {
        if (localStorage.getItem(chave) === '1') {
          bloco.classList.add('colapsado');
          btn.setAttribute('aria-expanded', 'false');
        }
      } catch (_) {}

      btn.addEventListener('click', () => {
        const colapsado = bloco.classList.toggle('colapsado');
        btn.setAttribute('aria-expanded', String(!colapsado));
        try {
          if (colapsado) localStorage.setItem(chave, '1');
          else localStorage.removeItem(chave);
        } catch (_) {}
      });
    });
  }

  function iniciarAgrupamentoGrid({ btnId = 'btn-grupo', areaId = 'grupo-area', statusId = 'grupo-status', chipsRowId = 'gp-chips-row', dropZoneId = 'dz', storageKey, allFields, getTable }) {
    const btn = document.getElementById(btnId);
    const area = document.getElementById(areaId);
    const status = document.getElementById(statusId);
    if (!btn || !area || typeof createGroupPanel !== 'function') return null;

    storageKey = chavePreferencia(storageKey);
    const chaveAberta = `${storageKey}:aberto`;
    const aplicarEstado = (aberta) => {
      area.style.display = aberta ? 'block' : 'none';
      btn.textContent = aberta ? '− Ocultar agrupamento' : '+ Mostrar agrupamento';
    };

    try {
      aplicarEstado(localStorage.getItem(chaveAberta) === '1');
    } catch (_) {
      aplicarEstado(false);
    }

    btn.addEventListener('click', () => {
      const aberta = area.style.display === 'none';
      aplicarEstado(aberta);
      try {
        if (aberta) localStorage.setItem(chaveAberta, '1');
        else localStorage.removeItem(chaveAberta);
      } catch (_) {}
    });

    return createGroupPanel({
      chipsRowId,
      dropZoneId,
      storageKey,
      allFields,
      getTable,
      onChange: (campos) => {
        if (status) {
          status.textContent = campos && campos.length ? `Agrupado por: ${campos.join(' › ')}` : 'Sem agrupamento ativo';
        }
      },
    });
  }

  function abrirCaixaInfo({ titulo, html }) {
    let bd = document.getElementById('licInfoBackdrop');
    if (!bd) {
      bd = document.createElement('div');
      bd.id = 'licInfoBackdrop';
      bd.className = 'lic-modal-backdrop';
      bd.innerHTML = `
        <div class="lic-modal" style="max-width:560px;" role="dialog" aria-modal="true">
          <div class="lic-modal-hdr">
            <h2 id="licInfoTitulo"></h2>
            <button class="btn btn-ghost" type="button" id="licInfoFechar">✕</button>
          </div>
          <div class="lic-modal-body" id="licInfoCorpo"></div>
          <div class="lic-modal-ftr">
            <button class="btn btn-primary" type="button" id="licInfoOk">Entendi</button>
          </div>
        </div>
      `;
      document.body.appendChild(bd);
      const fechar = () => { bd.hidden = true; };
      bd.querySelector('#licInfoFechar').addEventListener('click', fechar);
      bd.querySelector('#licInfoOk').addEventListener('click', fechar);
      bd.addEventListener('click', (e) => { if (e.target === bd) fechar(); });
    }
    bd.querySelector('#licInfoTitulo').textContent = titulo;
    bd.querySelector('#licInfoCorpo').innerHTML = html;
    bd.hidden = false;
  }

  function iniciarAjudaCampos(mapaAjuda) {
    document.querySelectorAll('.lic-help-btn[data-ajuda]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        const info = mapaAjuda[btn.dataset.ajuda];
        if (!info) return;
        abrirCaixaInfo({
          titulo: info.titulo,
          html: `
            <div class="lic-help-secao"><b>Para que serve (Objetivo)</b><p>${escaparHtml(info.objetivo)}</p></div>
            <div class="lic-help-secao"><b>Como configurar</b><p>${escaparHtml(info.como)}</p></div>
            <div class="lic-help-secao"><b>Exemplos</b><p><code>${escaparHtml(info.exemplo)}</code></p></div>
          `,
        });
      });
    });
  }

  // ── Ícones (traço único, 14px, cor do texto) ─────────────────────────────
  const SVG_ABRE = '<svg class="lic-ico-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">';
  const ICONES = {
    atualizar: '<polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>',
    voltar: '<line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>',
    avancar: '<line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>',
    fechar: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
    salvar: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>',
    novo: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
    historico: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    editar: '<path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/>',
    excluir: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
    executar: '<polygon points="5 3 19 12 5 21 5 3"/>',
    pausar: '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>',
    coletar: '<polyline points="8 17 12 21 16 17"/><line x1="12" y1="12" x2="12" y2="21"/><path d="M20.88 18.09A5 5 0 0 0 18 9h-1.26A8 8 0 1 0 3 16.29"/>',
    agrupar: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
    cards: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/>',
    tabela: '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>',
    buscar: '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
    confirmar: '<polyline points="20 6 9 17 4 12"/>',
    favoritar: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
    descartar: '<circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/>',
    abrir: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>',
    expandir: '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>',
    reduzir: '<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/>',
    documento: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>',
    ver: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
    testar: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
    perguntar: '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>',
    calcular: '<line x1="12" y1="20" x2="12" y2="10"/><line x1="18" y1="20" x2="18" y2="4"/><line x1="6" y1="20" x2="6" y2="16"/>',
    calendario: '<rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
    marcar: '<polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
    desmarcar: '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>',
  };

  function svgIcone(nome) {
    return `${SVG_ABRE}${ICONES[nome] || ''}</svg>`;
  }

  // Ícone por atributo de ação (botões gerados nas grades) e, na falta, pelo texto do botão.
  const ICONE_POR_ATRIBUTO = [
    ['data-acao', { editar: 'editar', excluir: 'excluir', historico: 'historico', executar: 'executar', coletar: 'coletar', detalhe: 'ver', 'ver-editais': 'ver', 'ver-tecnico': 'documento', testar: 'testar' }],
    ['data-decisao', { aprovar_kanban: 'confirmar', favoritar: 'favoritar', descartar: 'descartar' }],
    ['data-dec', { aprovar_kanban: 'confirmar', favoritar: 'favoritar', descartar: 'descartar' }],
    ['data-card-decisao', { aprovar_kanban: 'confirmar', favoritar: 'favoritar', descartar: 'descartar' }],
    ['data-aba-edital', { resumo: 'documento', itens: 'tabela', qa: 'perguntar' }],
  ];
  const ICONE_POR_TEXTO = [
    [/\.\.\.$|…$/, 'carregando'],
    [/^(atualizar|recarregar)/, 'atualizar'],
    [/^(voltar|anterior)/, 'voltar'],
    [/^pr[oó]ximo/, 'avancar'],
    [/^(cancelar|fechar)/, 'fechar'],
    [/^salvar/, 'salvar'],
    [/^(incluir|novo|nova)\b/, 'novo'],
    [/agrupa/, 'agrupar'],
    [/hist[oó]rico/, 'historico'],
    [/^(excluir|limpar|executar limpeza)/, 'excluir'],
    [/^editar/, 'editar'],
    [/^(desligar|pausar)/, 'pausar'],
    [/^(rodar|executar|ativar|ligar)/, 'executar'],
    [/coletar/, 'coletar'],
    [/^cards/, 'cards'],
    [/^tabela/, 'tabela'],
    [/^(analisar e preencher|buscar|pesquisar)/, 'buscar'],
    [/tela dedicada|^analisar/, 'documento'],
    [/^(abrir|ler completo)/, 'abrir'],
    [/% tela/, 'expandir'],
    [/^reduzir/, 'reduzir'],
    [/^calcular/, 'calcular'],
    [/^perguntar/, 'perguntar'],
    [/^(entendi|ok)\b/, 'confirmar'],
    [/^(funil|aprovar)/, 'confirmar'],
    [/^favoritar/, 'favoritar'],
    [/^descartar/, 'descartar'],
    [/^ver\b/, 'ver'],
    [/^testar/, 'testar'],
    [/^(seg a sex|todos os dias)/, 'calendario'],
    [/^marcar/, 'marcar'],
    [/^desmarcar/, 'desmarcar'],
    [/\/dia\b/, 'historico'],
  ];
  // Símbolos de texto antigos que o ícone substitui (início ou fim do rótulo).
  const SIMBOLOS_ANTIGOS = /^[\s▶⏸⟳↻✎◷✕✓★⤢⤡←→▤☰+−-]+|[\s⤢⤡→]+$/gu;
  const EMOJIS_ANTIGOS = /📄|🔍/gu;

  function nomeIconeBotao(btn, rotulo) {
    for (const [attr, mapa] of ICONE_POR_ATRIBUTO) {
      const v = btn.getAttribute(attr);
      if (v && mapa[v]) return mapa[v];
    }
    if (btn.hasAttribute('data-idx')) return 'documento';
    const t = rotulo.toLowerCase();
    for (const [re, nome] of ICONE_POR_TEXTO) {
      if (re.test(t)) return nome;
    }
    return null;
  }

  function decorarBotao(btn) {
    if (!btn || btn.tagName !== 'BUTTON') return;
    if (btn.matches('.lic-help-btn, .lic-tab-pill, .lic-bloco-hdr, .lic-btn-expandir, [data-q], [data-sem-icone]')) return;
    if (btn.closest('.gp-chips-row, #dz, [id^="gpDz_"], .tabulator-header')) return;
    if (btn.querySelector('svg')) return; // já tem ícone (próprio ou nosso)

    btn.querySelectorAll('.lic-spin').forEach((s) => s.remove());
    const rotulo = (btn.textContent || '').replace(EMOJIS_ANTIGOS, '').replace(SIMBOLOS_ANTIGOS, '').replace(/\s+/g, ' ').trim();
    const nome = nomeIconeBotao(btn, rotulo);
    if (!nome) return;

    const girando = nome === 'carregando';
    const ico = document.createElement('span');
    ico.className = `lic-ico${nome === 'atualizar' ? ' lic-ico-giro' : ''}${girando ? ' lic-ico-giro lic-ico-girando' : ''}`;
    ico.innerHTML = svgIcone(girando ? 'atualizar' : nome);

    btn.textContent = '';
    btn.appendChild(ico);
    if (rotulo) {
      const span = document.createElement('span');
      span.className = 'lic-btn-rotulo';
      span.textContent = rotulo;
      btn.appendChild(span);
    } else {
      btn.classList.add('lic-btn-so-icone');
      if (!btn.getAttribute('aria-label') && btn.title) btn.setAttribute('aria-label', btn.title);
    }
    btn.classList.add(`lic-btn-${nome}`);
  }

  function decorarBotoes(raiz = document) {
    if (raiz.tagName === 'BUTTON') decorarBotao(raiz);
    if (raiz.querySelectorAll) raiz.querySelectorAll('button').forEach(decorarBotao);
  }

  // Observa botões criados/trocados depois (grades, gavetas, textos que mudam no clique).
  function observarBotoes() {
    if (typeof MutationObserver !== 'function') return;
    const obs = new MutationObserver((mutacoes) => {
      for (const m of mutacoes) {
        const alvoBtn = m.target.closest ? m.target.closest('button') : null;
        if (alvoBtn) decorarBotao(alvoBtn);
        m.addedNodes.forEach((n) => { if (n.nodeType === 1) decorarBotoes(n); });
      }
    });
    obs.observe(document.body, { childList: true, subtree: true });
  }

  // Atualização manual com giro (padrão do IA Talk): ícone gira até a carga terminar (mín. 0,5 s),
  // botão travado contra clique duplo.
  async function comGiro(botao, fn) {
    if (!botao || botao.classList.contains('lic-btn-girando')) return;
    botao.classList.add('lic-btn-girando');
    botao.disabled = true;
    botao.setAttribute('aria-busy', 'true');
    try {
      await Promise.all([Promise.resolve().then(fn), new Promise((r) => setTimeout(r, 500))]);
    } finally {
      botao.classList.remove('lic-btn-girando');
      botao.disabled = false;
      botao.removeAttribute('aria-busy');
    }
  }

  // ── Filtro por coluna (cabeçalho da grade) ───────────────────────────────
  function normalizarBusca(v) {
    return String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  }

  // Filtro de texto que procura em vários campos da linha (colunas compostas), sem acento.
  // Campos de data ("..._em" ou "data_...") são comparados também pela data formatada (dd/mm/aaaa hh:mm).
  function filtroCampos(...campos) {
    return (valorFiltro, _valorCelula, dados) => {
      const alvo = normalizarBusca(valorFiltro).trim();
      if (!alvo) return true;
      const texto = campos.map((c) => {
        const v = dados ? dados[c] : '';
        return /(_em$|^data_)/.test(c) ? `${v ?? ''} ${formatarData(v)}` : v;
      }).map(normalizarBusca).join(' ');
      return alvo.split(/\s+/).every((p) => texto.includes(p));
    };
  }

  // Editor de filtro com <select> nativo. Não usamos o editor "list" do Tabulator 6.3: na Caixa de
  // Entrada ele entrava em laço de redesenho do cabeçalho e travava a página.
  function editorSelectFiltro(valores) {
    return (cell, _onRendered, success) => {
      const sel = document.createElement('select');
      sel.innerHTML = Object.entries({ '': 'Todos', ...valores })
        .map(([v, r]) => `<option value="${escaparHtml(v)}">${escaparHtml(r)}</option>`).join('');
      sel.addEventListener('change', () => {
        // O retorno "success" do editor não aplica o filtro no Tabulator 6.3; a API pública aplica.
        const coluna = cell && typeof cell.getColumn === 'function' ? cell.getColumn() : null;
        if (coluna && typeof coluna.setHeaderFilterValue === 'function') coluna.setHeaderFilterValue(sel.value);
        else success(sel.value);
      });
      return sel;
    };
  }

  // Filtro de lista no cabeçalho. Compara como texto: true/1/'ok' funcionam igual vindo do banco ou do select.
  function filtroLista(valores) {
    return {
      headerFilter: editorSelectFiltro(valores),
      headerFilterFunc: (hv, rv) => hv === '' || hv === null || hv === undefined || String(rv) === String(hv),
    };
  }

  // Filtro Sim/Não para campos ativo (aceita true/false, 1/0 e '1'/'0').
  function filtroAtivo(rotuloSim = 'Ativo', rotuloNao = 'Pausado') {
    const ligado = (v) => v === true || v === 1 || v === '1' || v === 'true';
    return {
      headerFilter: editorSelectFiltro({ 1: rotuloSim, 0: rotuloNao }),
      headerFilterFunc: (hv, rv) => hv === '' || hv === null || hv === undefined || (ligado(rv) ? '1' : '0') === String(hv),
    };
  }

  // Título legível dos grupos (valores crus como true/ok/selecionadas viram texto) + quantidade.
  const ROTULOS_GRUPO = {
    true: 'Ativo', false: 'Desligado / Pausado', 1: 'Ativo', 0: 'Desligado / Pausado',
    ok: 'Sucesso', erro: 'Erro', parcial: 'Parcial', executando: 'Executando', pendente: 'Pendente',
    selecionadas: 'Fontes selecionadas', todas_ativas: 'Todas as ativas',
    intervalo: 'A cada X horas', horarios: 'Horários fixos',
    api: 'API', scraper: 'Scraper',
  };
  function cabecalhoGrupo(rotulosExtras = {}) {
    return (valor, qtd) => {
      const chave = String(valor);
      const vazio = valor === null || valor === undefined || valor === '';
      const texto = vazio ? '(sem valor)' : (rotulosExtras[chave] ?? ROTULOS_GRUPO[chave] ?? chave);
      return `${escaparHtml(texto)} <span style="color:var(--text-lo);font-weight:500;margin-left:6px;">(${qtd})</span>`;
    };
  }

  // ── Barra da grade: Agrupar (esquerda) + Tela cheia (direita) ───────────
  function garantirBarra(grade) {
    let barra = grade.querySelector(':scope > .lic-grade-barra');
    if (!barra) {
      barra = document.createElement('div');
      barra.className = 'lic-grade-barra';
      grade.insertBefore(barra, grade.firstChild);
    }
    return barra;
  }

  // Agrupamento recolhível dentro da própria grade (modelo Histórico de Interpretações do IA Command).
  function agrupamentoNaGrade({ gradeId, storageKey, allFields, getTable }) {
    const alvo = document.getElementById(gradeId);
    const grade = alvo ? alvo.closest('.grade, .lic-inbox-lista') : null;
    if (!grade || typeof createGroupPanel !== 'function') return null;
    const barra = garantirBarra(grade);
    const s = gradeId;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-ghost lic-btn-grupo';
    btn.id = `btnGrupo_${s}`;
    barra.insertBefore(btn, barra.firstChild);

    const area = document.createElement('div');
    area.className = 'lic-grupo-area';
    area.id = `grupoArea_${s}`;
    area.innerHTML = `
      <div class="lic-grupo-topo"><span class="lic-grupo-status" id="grupoStatus_${s}">Sem agrupamento ativo</span></div>
      <div class="gp-chips-row" id="gpChips_${s}"><span class="gp-label">Agrupar por:</span></div>
      <div id="gpDz_${s}"></div>`;
    barra.insertAdjacentElement('afterend', area);

    return iniciarAgrupamentoGrid({
      btnId: btn.id,
      areaId: area.id,
      statusId: `grupoStatus_${s}`,
      chipsRowId: `gpChips_${s}`,
      dropZoneId: `gpDz_${s}`,
      storageKey,
      allFields,
      getTable,
    });
  }

  // ── Tela cheia ───────────────────────────────────────────────────────────
  const ICO_TELA_CHEIA = svgIcone('expandir');
  const ICO_SAIR_TELA_CHEIA = svgIcone('reduzir');

  function rotularBotaoTelaCheia(btn, ativo) {
    btn.innerHTML = `<span class="lic-ico">${ativo ? ICO_SAIR_TELA_CHEIA : ICO_TELA_CHEIA}</span><span>${ativo ? 'Restaurar (Esc)' : 'Tela cheia'}</span>`;
    btn.title = ativo ? 'Restaurar: volta a grade ao tamanho normal (Esc)' : 'Expandir grade para tela cheia (Esc para sair)';
    btn.setAttribute('aria-label', ativo ? 'Restaurar a grade ao tamanho normal' : 'Expandir grade para tela cheia');
  }

  // Monitor inteiro quando o navegador permitir (a aba do shell libera "fullscreen");
  // senão, a grade ocupa só a área da aba, como antes.
  function entrarTelaCheiaNavegador() {
    const raiz = document.documentElement;
    if (document.fullscreenElement || !document.fullscreenEnabled || typeof raiz.requestFullscreen !== 'function') return;
    raiz.requestFullscreen().catch(() => {});
  }

  function sairTelaCheiaNavegador() {
    if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
      document.exitFullscreen().catch(() => {});
    }
  }

  function iniciarExpandirGrades() {
    const grades = document.querySelectorAll('.grade, .lic-inbox-lista');
    const botoes = new Map();

    const aplicar = (grade, ativo) => {
      grade.classList.toggle('lic-grade-cheia', ativo);
      const btn = botoes.get(grade);
      if (btn) rotularBotaoTelaCheia(btn, ativo);
      window.dispatchEvent(new Event('resize'));
    };

    grades.forEach((grade) => {
      if (grade.querySelector(':scope > .lic-grade-barra .lic-btn-expandir')) return;
      const barra = garantirBarra(grade);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-ghost lic-btn-expandir';
      rotularBotaoTelaCheia(btn, false);
      barra.appendChild(btn);
      botoes.set(grade, btn);

      btn.addEventListener('click', () => {
        const ativo = !grade.classList.contains('lic-grade-cheia');
        aplicar(grade, ativo);
        if (ativo) entrarTelaCheiaNavegador();
        else sairTelaCheiaNavegador();
      });
    });

    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      botoes.forEach((_btn, grade) => {
        if (grade.classList.contains('lic-grade-cheia')) {
          aplicar(grade, false);
          sairTelaCheiaNavegador();
        }
      });
    });

    // Esc do navegador sai do modo monitor inteiro sem passar pelo keydown: volta a grade junto.
    document.addEventListener('fullscreenchange', () => {
      if (document.fullscreenElement) return;
      botoes.forEach((_btn, grade) => {
        if (grade.classList.contains('lic-grade-cheia')) aplicar(grade, false);
      });
    });
  }

  // Celular (mesmo limite de 900px de css/licita-mobile.css e do shell).
  function ehCelular() {
    return window.matchMedia('(max-width: 900px)').matches;
  }

  // Colunas do Tabulator: a chave "celular" (só nossa, removida aqui) vale apenas no celular:
  // false = esconde a coluna; objeto = sobrepõe propriedades (ex.: { width: 150 }). No desktop nada muda.
  function colunasParaTela(colunas) {
    const cel = ehCelular();
    return colunas.map(({ celular, ...col }) => {
      if (!cel || celular === undefined) return col;
      if (celular === false) return { ...col, visible: false };
      return { ...col, ...celular };
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    iniciarColapsaveis();
    iniciarExpandirGrades();
    decorarBotoes(document);
    observarBotoes();
  });

  return {
    API, comEmpresa, opcoesSocket, escaparHtml, formatarMoeda, formatarData, requisitar, iniciarColapsaveis, iniciarExpandirGrades,
    iniciarAgrupamentoGrid, agrupamentoNaGrade, filtroCampos, filtroLista, filtroAtivo, cabecalhoGrupo, comGiro, chavePreferencia,
    iniciarAjudaCampos, abrirCaixaInfo, ehCelular, colunasParaTela,
  };
})();
