(function () {
  const estilo = document.createElement('style');
  estilo.textContent = `
    .iasvc-grade-barra:has(.iasvc-grade-grupos, [data-tela-cheia-grade]) { display:flex;align-items:flex-start;justify-content:flex-end;gap:8px;padding:5px 10px;background:var(--bg-hover);border-bottom:1px solid var(--border);flex-shrink:0; }
    .iasvc-grade-barra .btn { font-size:12px;padding:5px 10px; }
    .iasvc-grade-barra [data-tela-cheia-grade] { margin-left:auto;flex-shrink:0; }
    .iasvc-grade-grupos { flex:1 1 auto;min-width:48px; }
    .iasvc-grade-grupos summary { display:inline-flex;align-items:center;gap:2px;width:max-content;cursor:pointer;list-style:none; }
    .iasvc-grade-grupos summary::-webkit-details-marker { display:none; }
    .iasvc-grade-grupos summary::marker { content:''; }
    .btn.iasvc-btn-icone.iasvc-btn-icone { display:inline-flex;align-items:center;justify-content:center;gap:2px;min-width:30px;height:30px;padding:0 6px;color:var(--text-md);line-height:1; }
    .btn.iasvc-btn-icone:hover, .btn.iasvc-btn-icone[aria-pressed="true"], .iasvc-grade-grupos[open] > summary { color:var(--accent); }
    .iasvc-btn-icone svg { width:16px;height:16px;flex:none;pointer-events:none; }
    .iasvc-btn-icone .iasvc-seta { width:12px;height:12px;transition:transform .15s; }
    .iasvc-grade-grupos[open] > summary .iasvc-seta { transform:rotate(90deg); }
    .iasvc-grupo-opcoes, .iasvc-grupo-campos, .iasvc-grupo-destino { display:flex;flex-wrap:wrap;align-items:center;gap:6px; }
    .iasvc-grupo-opcoes { margin:8px 0 4px; }
    .iasvc-grupo-campos { flex-basis:100%; }
    .iasvc-grupo-destino { flex:1;min-width:150px;min-height:34px;padding:4px 8px;border:1px dashed var(--border-hi, var(--border));border-radius:7px;color:var(--text-md);font-size:12px; }
    .iasvc-grupo-destino.sobre, .iasvc-grupo-opcoes [aria-pressed="true"] { border-color:var(--accent);background:var(--accent-glow);color:var(--accent); }
    [data-iasvc-campo][draggable="true"] { cursor:grab; }
    .iasvc-grade-grupo-linha > td { background:var(--bg-base);color:var(--text-hi); }
    .iasvc-grade-grupo-linha button { border:0;background:none;color:inherit;font:inherit;font-size:12px;font-weight:700;cursor:pointer;text-align:left; }
    .iasvc-grade-grupo-oculto { display:none !important; }
    .iasvc-grade-box.iasvc-em-tela-cheia, .iasvc-em-tela-cheia { position:fixed !important;inset:0 !important;z-index:950;display:flex;flex-direction:column;margin:0;width:auto;height:auto;max-width:none;max-height:none;background:var(--bg-card);overflow:hidden;border-radius:0; }
    .iasvc-em-tela-cheia > .table-wrap, .iasvc-em-tela-cheia > .tabela-wrap, .iasvc-em-tela-cheia > .iasvc-table-wrap,
    .iasvc-em-tela-cheia > .tabela, .iasvc-em-tela-cheia > .tabela-area, .iasvc-em-tela-cheia > .risco-grid-wrap,
    .iasvc-em-tela-cheia > .historico-scroll { flex:1;min-height:0;height:auto;max-height:none !important;overflow:auto !important; }
    .iasvc-em-tela-cheia .tabulator { flex:1;min-height:0; }
  `;
  document.head.append(estilo);

  function elemento(tag, classe, texto = '') {
    const el = document.createElement(tag);
    el.className = classe;
    el.textContent = texto;
    return el;
  }

  // Botões da barra da grade: ícone leve + dica (title) + nome acessível.
  const ICONES = {
    tela_cheia: '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><path d="M21 3l-7 7M3 21l7-7"/>',
    sair_tela_cheia: '<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><path d="M14 10l7-7M3 21l7-7"/>',
    agrupar: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 12 12 17 22 12"/><polyline points="2 17 12 22 22 17"/>',
    seta: '<polyline points="9 18 15 12 9 6"/>',
  };
  function svgIcone(nome, classe = '') {
    return `<svg${classe ? ` class="${classe}"` : ''} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONES[nome]}</svg>`;
  }
  function botaoIcone(botao, { icone, nome, dica, seta = false }) {
    botao.classList.add('iasvc-btn-icone');
    botao.innerHTML = svgIcone(icone) + (seta ? svgIcone('seta', 'iasvc-seta') : '');
    botao.title = dica;
    botao.setAttribute('aria-label', nome);
  }

  let fecharGradeAberta;
  const botoesTelaCheia = new WeakMap();
  function telaCheia(grade, botao, redimensionar = () => {}) {
    if (botoesTelaCheia.has(botao)) return botoesTelaCheia.get(botao);
    const observarVisibilidade = new MutationObserver(() => {
      if (!grade.getClientRects().length) alternar(false);
    });
    function alternar(ativa) {
      if (ativa) {
        fecharGradeAberta?.();
        for (let el = grade.parentElement; el; el = el.parentElement) {
          observarVisibilidade.observe(el, { attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
        }
      } else observarVisibilidade.disconnect();
      grade.classList.toggle('iasvc-em-tela-cheia', ativa);
      rotular(ativa);
      botao.setAttribute('aria-pressed', String(ativa));
      fecharGradeAberta = ativa ? () => alternar(false) : undefined;
      redimensionar(ativa);
    }
    function rotular(ativa) {
      botaoIcone(botao, ativa
        ? { icone: 'sair_tela_cheia', nome: 'Sair da tela cheia', dica: 'Sair da tela cheia (Esc)' }
        : { icone: 'tela_cheia', nome: 'Tela cheia', dica: 'Tela cheia: expandir a grade (Esc para voltar)' });
    }
    botao.dataset.telaCheiaGrade = '';
    rotular(false);
    botao.setAttribute('aria-pressed', 'false');
    botao.addEventListener('click', () => alternar(!grade.classList.contains('iasvc-em-tela-cheia')));
    const fechar = () => { if (grade.classList.contains('iasvc-em-tela-cheia')) alternar(false); };
    botoesTelaCheia.set(botao, fechar);
    return fechar;
  }
  document.addEventListener('keydown', (evento) => {
    if (evento.key !== 'Escape' || evento.defaultPrevented || !fecharGradeAberta) return;
    const dialogos = document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"]');
    if (!Array.from(dialogos).some((dialogo) => dialogo.getClientRects().length)) fecharGradeAberta();
  });

  function painel({ grade, barra, campos, selecionados = [], aplicar }) {
    const nomes = new Map(campos);
    const detalhes = elemento('details', 'iasvc-grade-grupos');
    const opcoes = elemento('div', 'iasvc-grupo-opcoes');
    const alternativas = elemento('div', 'iasvc-grupo-campos');
    const destino = elemento('div', 'iasvc-grupo-destino');
    const limpar = elemento('button', 'btn btn-ghost', 'Limpar agrupamento');
    const tipoCampo = 'application/x-iasvc-campo';
    let ativos = [...selecionados];
    let arrastado;

    function botaoCampo(campo, ativo = false) {
      const botao = elemento('button', 'btn btn-ghost', nomes.get(campo));
      botao.type = 'button';
      botao.dataset.iasvcCampo = campo;
      botao.draggable = true;
      botao.setAttribute('aria-pressed', String(ativo));
      return botao;
    }

    function desenharSelecao() {
      for (const botao of alternativas.children) botao.setAttribute('aria-pressed', String(ativos.includes(botao.dataset.iasvcCampo)));
      destino.replaceChildren(...(ativos.length ? ativos.map((campo) => botaoCampo(campo, true)) : ['Solte um campo aqui para agrupar']));
      limpar.disabled = !ativos.length;
    }

    function mudar(camposAtivos) {
      ativos = camposAtivos;
      aplicar(ativos);
      desenharSelecao();
    }

    limpar.type = 'button';
    alternativas.append(...Array.from(nomes.keys(), (campo) => botaoCampo(campo)));
    opcoes.append(alternativas, limpar, destino);
    const resumo = elemento('summary', 'btn btn-ghost');
    botaoIcone(resumo, { icone: 'agrupar', nome: 'Agrupar campos', dica: 'Agrupar campos: agrupar as linhas por um ou mais campos', seta: true });
    detalhes.append(resumo, opcoes);
    barra.prepend(detalhes);
    desenharSelecao();

    detalhes.addEventListener('click', (evento) => {
      const campo = evento.target.closest('button[data-iasvc-campo]')?.dataset.iasvcCampo;
      if (!nomes.has(campo)) return;
      mudar(ativos.includes(campo) ? ativos.filter((atual) => atual !== campo) : [...ativos, campo]);
    });
    limpar.addEventListener('click', () => mudar([]));
    grade.addEventListener('dragstart', (evento) => {
      const campo = evento.target.closest('[draggable][data-iasvc-campo]')?.dataset.iasvcCampo;
      if (!nomes.has(campo)) return;
      arrastado = campo;
      detalhes.open = true;
      evento.dataTransfer.setData(tipoCampo, campo);
    });
    grade.addEventListener('dragend', () => {
      arrastado = undefined;
      destino.classList.remove('sobre');
    });
    destino.addEventListener('dragover', (evento) => {
      if (!arrastado || !evento.dataTransfer.types.includes(tipoCampo)) return;
      evento.preventDefault();
      destino.classList.add('sobre');
    });
    destino.addEventListener('dragleave', (evento) => {
      if (!destino.contains(evento.relatedTarget)) destino.classList.remove('sobre');
    });
    destino.addEventListener('drop', (evento) => {
      const campo = evento.dataTransfer.getData(tipoCampo);
      destino.classList.remove('sobre');
      if (!arrastado || campo !== arrastado) return;
      arrastado = undefined;
      evento.preventDefault();
      const alvo = evento.target.closest('button[data-iasvc-campo]')?.dataset.iasvcCampo;
      if (alvo === campo) return;
      const indice = ativos.indexOf(alvo);
      const camposAtivos = ativos.filter((atual) => atual !== campo);
      camposAtivos.splice(indice < 0 ? camposAtivos.length : indice, 0, campo);
      mudar(camposAtivos);
    });
  }

  function campoArrastavel(el, campo) {
    if (!el) return;
    el.draggable = true;
    el.dataset.iasvcCampo = campo;
  }

  const tabelas = new WeakMap();
  function tabela(tbl) {
    if (!tbl.matches('[data-agrupar-grade]')) return;
    const existente = tabelas.get(tbl);
    if (existente) return existente();
    const grade = tbl.closest('[data-grade-principal], .iasvc-grade-box');
    const barra = grade?.querySelector('.iasvc-grade-barra');
    const cabecalhos = Array.from(tbl.tHead?.rows[0]?.cells || []);
    if (!barra || !tbl.tBodies[0] || !cabecalhos.length) return;

    const campos = [];
    cabecalhos.forEach((th, idx) => {
      const rotulo = Array.from(th.childNodes).filter((node) => !node.matches?.('input, select, button')).map((node) => node.textContent).join('').replace(/\s+/g, ' ').trim();
      if (!rotulo || /^(ações|acoes|ação|acao)$/i.test(rotulo)) return;
      campos.push([String(idx), rotulo]);
      campoArrastavel(th, String(idx));
    });
    if (!campos.length) return;
    const rotulos = new Map(campos);
    let ativos = [];
    let ordemOriginal = [];
    let ultimaOrdem = [];
    let ultimaVisibilidade = [];
    const recolhidos = new Set();

    function agrupar(linhas, nivel, caminho, oculto, partes) {
      const campo = ativos[nivel];
      if (campo === undefined) {
        for (const linha of linhas) {
          linha.classList.toggle('iasvc-grade-grupo-oculto', oculto);
          partes.push(linha);
        }
        return;
      }
      const grupos = new Map();
      for (const linha of linhas) {
        const celula = linha.cells[Number(campo)];
        const valor = (celula.dataset.valorGrade ?? celula.textContent).replace(/\s+/g, ' ').trim() || '—';
        if (!grupos.has(valor)) grupos.set(valor, []);
        grupos.get(valor).push(linha);
      }
      for (const [valor, itens] of grupos) {
        const novoCaminho = [...caminho, valor];
        const chave = JSON.stringify(novoCaminho);
        const fechado = recolhidos.has(chave);
        const tr = elemento('tr', 'iasvc-grade-grupo-linha');
        tr.dataset.iasvcGrupo = '';
        if (oculto) tr.classList.add('iasvc-grade-grupo-oculto');
        const td = tr.insertCell();
        td.colSpan = cabecalhos.length;
        const botao = elemento('button', '', `${fechado ? '▸' : '▾'} ${rotulos.get(campo)} · ${valor} (${itens.length})`);
        botao.type = 'button';
        botao.style.marginInlineStart = `${nivel * 14}px`;
        botao.setAttribute('aria-expanded', String(!fechado));
        botao.addEventListener('click', () => {
          if (fechado) recolhidos.delete(chave); else recolhidos.add(chave);
          atualizar(true)?.[partes.indexOf(tr)]?.querySelector('button')?.focus();
        });
        td.append(botao);
        partes.push(tr);
        agrupar(itens, nivel + 1, novoCaminho, oculto || fechado, partes);
      }
    }

    function atualizar(forcar = false) {
      const corpo = tbl.tBodies[0];
      const linhas = Array.from(corpo.rows).filter((linha) => !linha.hasAttribute('data-iasvc-grupo'));
      const mesmaOrdem = linhas.length === ultimaOrdem.length && linhas.every((linha, idx) => linha === ultimaOrdem[idx]);
      if (!mesmaOrdem) ordemOriginal = linhas;
      const registros = ordemOriginal.filter((linha) => linha.cells.length === cabecalhos.length);
      const visiveis = registros.filter((linha) => !linha.hidden && linha.style.display !== 'none');
      if (!forcar && mesmaOrdem && visiveis.length === ultimaVisibilidade.length && visiveis.every((linha, idx) => linha === ultimaVisibilidade[idx])) return;
      ultimaVisibilidade = visiveis;
      const vazio = registros.length > 0 && !visiveis.length;
      if (!ativos.length && !forcar && !vazio && !corpo.querySelector('[data-iasvc-grupo]')) { ultimaOrdem = linhas; return; }
      const partes = [];
      if (ativos.length) {
        const conjunto = new Set(visiveis);
        agrupar(visiveis, 0, [], false, partes);
        for (const linha of ordemOriginal) {
          if (conjunto.has(linha)) continue;
          linha.classList.remove('iasvc-grade-grupo-oculto');
          partes.push(linha);
        }
      } else {
        for (const linha of ordemOriginal) linha.classList.remove('iasvc-grade-grupo-oculto');
        partes.push(...ordemOriginal);
      }
      if (vazio) {
        const linha = elemento('tr', 'iasvc-grade-grupo-linha');
        linha.dataset.iasvcGrupo = '';
        const celula = linha.insertCell();
        celula.colSpan = cabecalhos.length;
        celula.textContent = 'Nenhum resultado com esses filtros.';
        partes.push(linha);
      }
      ultimaOrdem = partes.filter((linha) => !linha.hasAttribute('data-iasvc-grupo'));
      corpo.replaceChildren(...partes);
      return partes;
    }

    painel({ grade, barra, campos, aplicar: (selecionados) => {
      ativos = selecionados;
      recolhidos.clear();
      atualizar(true);
    } });
    const botao = barra.querySelector('[data-tela-cheia-grade]');
    if (botao && !grade.matches('.iasvc-grade-box')) telaCheia(grade, botao);
    tabelas.set(tbl, atualizar);
    atualizar();
  }

  window.IaServiceGrade = { painel, telaCheia, campoArrastavel, tabela, botaoIcone };
})();
