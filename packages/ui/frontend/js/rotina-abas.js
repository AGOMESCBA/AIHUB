/** Cabeçalho opt-in. Recebe nós para as ações específicas de cada rotina. */
window.HubRotina = (() => {
  function botao(texto, acao, classe = 'btn btn-ghost') {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = texto;
    el.className = classe;
    el.onclick = acao;
    return el;
  }

  function abas(nomes, atual, mudar, rotulo = 'Seções') {
    const nav = document.createElement('nav');
    nav.className = 'hub-abas';
    nav.setAttribute('aria-label', rotulo);
    nomes.forEach((nome, i) => {
      const b = botao(nome, () => mudar(i));
      b.setAttribute('aria-pressed', String(i === atual));
      nav.append(b);
    });
    nav.onkeydown = e => {
      const delta = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (!delta) return;
      e.preventDefault();
      nav.children[([...nav.children].indexOf(e.target) + delta + nomes.length) % nomes.length].focus();
    };
    return nav;
  }

  function cabecalho(titulo, ajuda, modelo, trocar, ...acoes) {
    const faixa = document.createElement('div');
    faixa.className = 'hub-faixa';
    const h = document.createElement('h1');
    h.textContent = titulo;
    const grupo = document.createElement('div');
    grupo.className = 'hub-titulo-modelos';
    const modos = abas(['Padrão', 'Órbita'], modelo, i => {
      if (i === modelo) return;
      const painel = faixa.parentElement;
      trocar(i);
      painel?.querySelector('.hub-modelos [aria-pressed=true]')?.focus({preventScroll:true});
    }, 'Visualização');
    modos.classList.add('hub-modelos');
    const desenhos = [
      '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 10h18M3 15h18M10 10v10"/>',
      '<circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/><ellipse cx="12" cy="12" rx="11" ry="5.5" transform="rotate(-35 12 12)"/><circle cx="20" cy="6" r="2" fill="currentColor" stroke="none"/>',
    ];
    [...modos.children].forEach((b, i) => {
      b.insertAdjacentHTML('afterbegin', `<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8">${desenhos[i]}</svg>`);
    });
    grupo.append(h, modos);
    faixa.append(grupo, ajuda, ...acoes);
    return faixa;
  }
  return { botao, abas, cabecalho };
})();
