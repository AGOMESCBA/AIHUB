/*
 * Botão "Atualizar" com animação — componente único do IAHub.
 *
 * Qualquer botão de atualizar (texto "Atualizar", ícone ↻ ou ⟳, id atualizar/refresh
 * ou o atributo data-atualizar) gira o ícone enquanto a tela busca os dados:
 * começa no clique e para quando as requisições abertas depois dele terminam
 * (mínimo de 0,6 s para o giro ser visto; máximo de 20 s).
 * Não muda o que o botão faz: só acompanha o fetch que a própria tela dispara.
 */
(function () {
  if (window.IAHubBotaoAtualizar) return;

  const estilo = document.createElement('style');
  estilo.textContent = `
    @keyframes iahub-girar { to { transform: rotate(360deg); } }
    .iahub-giro { display:inline-block; line-height:1; }
    .iahub-atualizando { cursor:progress !important; }
    .iahub-atualizando .iahub-giro, .iahub-atualizando > svg { animation: iahub-girar .8s linear infinite; transform-origin:50% 50%; }
    @media (prefers-reduced-motion: reduce) { .iahub-atualizando .iahub-giro, .iahub-atualizando > svg { animation-duration: 2s; } }
  `;
  document.head.appendChild(estilo);

  // Conta as requisições em andamento (a tela continua chamando fetch normalmente).
  let pendentes = 0;
  const fetchOriginal = window.fetch;
  if (typeof fetchOriginal === 'function') {
    window.fetch = function (...args) {
      pendentes += 1;
      let resposta;
      try { resposta = fetchOriginal.apply(this, args); } catch (erro) { pendentes -= 1; throw erro; }
      return Promise.resolve(resposta).finally(() => { pendentes = Math.max(0, pendentes - 1); });
    };
  }

  const ID_ATUALIZAR = /^(btn-?)?(atualizar|refresh|recarregar)(-|$)/i;
  function ehBotaoAtualizar(botao) {
    if (!botao || botao.matches('[data-sem-animacao]')) return false;
    if (botao.matches('[data-atualizar]')) return true;
    if (ID_ATUALIZAR.test(botao.id || '')) return true;
    const texto = (botao.textContent || '').replace(/\s+/g, ' ').trim();
    if (/^[↻⟳]/.test(texto) || /^atualizar\b/i.test(texto)) return true;
    const rotulo = `${botao.getAttribute('aria-label') || ''} ${botao.title || ''}`.trim();
    return /^atualizar\b/i.test(rotulo);
  }

  // Ícone que gira: o SVG do botão ou o caractere ↻ (envolvido num span uma vez).
  function prepararIcone(botao) {
    if (botao.querySelector(':scope > svg, .iahub-giro')) return;
    const no = Array.from(botao.childNodes).find((n) => n.nodeType === Node.TEXT_NODE && /[↻⟳]/.test(n.textContent));
    if (!no) return;
    const [antes, simbolo, depois] = no.textContent.split(/([↻⟳])(.*)/s);
    const giro = document.createElement('span');
    giro.className = 'iahub-giro';
    giro.setAttribute('aria-hidden', 'true');
    giro.textContent = simbolo;
    const frag = document.createDocumentFragment();
    if (antes) frag.append(antes);
    frag.append(giro);
    if (depois) frag.append(depois);
    no.replaceWith(frag);
  }

  function girar(botao) {
    if (botao.classList.contains('iahub-atualizando')) return;
    prepararIcone(botao);
    botao.classList.add('iahub-atualizando');
    botao.setAttribute('aria-busy', 'true');
    const inicio = Date.now();
    const vigia = setInterval(() => {
      const passou = Date.now() - inicio;
      if ((passou >= 600 && pendentes === 0) || passou >= 20000) {
        clearInterval(vigia);
        botao.classList.remove('iahub-atualizando');
        botao.removeAttribute('aria-busy');
      }
    }, 100);
  }

  document.addEventListener('click', (ev) => {
    const botao = ev.target.closest?.('button, .btn, [role="button"]');
    if (botao && !botao.disabled && ehBotaoAtualizar(botao)) girar(botao);
  }, true);

  window.IAHubBotaoAtualizar = { girar, ehBotaoAtualizar };
})();
