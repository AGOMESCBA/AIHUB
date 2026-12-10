/* Ajuda da tela — gaveta lateral no mesmo padrão do IA Command
 * (Histórico de Interpretações): botão "Ajuda" junto das ações da tela e
 * painel à direita com seções em títulos curtos.
 *
 * Fonte do conteúdo: o próprio HTML da tela, num <details class="listagem-ajuda">:
 *   <details class="listagem-ajuda" data-titulo="Ajuda — Números Autorizados"
 *            data-guia="/iaservice/guia#login">
 *     <summary>Ajuda</summary>
 *     <div class="listagem-ajuda-texto"><h3>O que é esta tela</h3><p>…</p></div>
 *   </details>
 * Sem JavaScript o <details> continua abrindo como antes. Com ele, vira botão +
 * gaveta. Texto sem <h3> ganha o título "O que é esta tela".
 * O nó .listagem-ajuda-texto é MOVIDO para a gaveta (não copiado): quem altera o
 * texto por id/classe depois (ex.: Base Histórica no modo Jaade) continua funcionando.
 *
 * API: window.IAHubAjudaTela.montar(raiz?)  — idempotente; abrir(id) / fechar().
 */
(function () {
  'use strict';
  if (window.IAHubAjudaTela) return;

  const ICONE_AJUDA = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
  const ICONE_GUIA = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z"/><path d="M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z"/></svg>';
  const ICONE_EXTERNO = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>';

  let seq = 0;
  let aberta = null;      // gaveta aberta
  let origemFoco = null;  // botão que abriu, para devolver o foco

  function fundo() {
    let f = document.getElementById('ajuda-tela-fundo');
    if (!f) {
      f = document.createElement('div');
      f.id = 'ajuda-tela-fundo';
      f.className = 'ajuda-tela-fundo';
      f.addEventListener('click', fechar);
      document.body.appendChild(f);
    }
    return f;
  }

  function abrir(id, botao) {
    const g = document.getElementById(id);
    if (!g) return;
    if (aberta && aberta !== g) fechar();
    origemFoco = botao || document.activeElement;
    fundo().classList.add('aberta');
    g.hidden = false;
    // força o reflow para a transição acontecer depois do hidden=false
    void g.offsetWidth;
    g.classList.add('aberta');
    g.setAttribute('aria-hidden', 'false');
    if (botao) botao.setAttribute('aria-expanded', 'true');
    aberta = g;
    g.querySelector('.ajuda-tela-fechar')?.focus();
  }

  function fechar() {
    if (!aberta) return;
    const g = aberta;
    aberta = null;
    g.classList.remove('aberta');
    g.setAttribute('aria-hidden', 'true');
    document.getElementById('ajuda-tela-fundo')?.classList.remove('aberta');
    document.querySelectorAll(`[aria-controls="${g.id}"]`).forEach((b) => b.setAttribute('aria-expanded', 'false'));
    setTimeout(() => { if (aberta !== g) g.hidden = true; }, 260);
    if (origemFoco && typeof origemFoco.focus === 'function') origemFoco.focus();
    origemFoco = null;
  }

  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && aberta) fechar(); });

  function nomeDaTela(det) {
    const cab = det.closest('.listagem-cabecalho') || document;
    const t = cab.querySelector('h1, .head-title, .page-title');
    // só o texto próprio do título (sem contagens/selos dentro dele)
    const txt = t ? Array.from(t.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').trim() : '';
    return txt || (t?.textContent || '').trim() || document.title.replace(/\s*[—|-].*$/, '').trim();
  }

  // Onde fica o botão: primeiro item da área de ações do cabeçalho (padrão IA Command).
  function areaDeAcoes(det) {
    const cab = det.closest('.listagem-cabecalho');
    if (!cab) return null;
    const direta = cab.querySelector(':scope > :is(.listagem-acoes, .head-actions, .acoes, .cab-acoes)');
    if (direta) return direta;
    const ultimo = cab.lastElementChild;
    if (ultimo && ultimo !== cab.firstElementChild && !ultimo.contains(det) && !ultimo.matches('button, .btn, a')) return ultimo;
    // Tela sem área de ações: cria uma, para o botão ficar à direita como nas demais.
    const nova = document.createElement('div');
    nova.className = 'listagem-acoes';
    cab.appendChild(nova);
    return nova;
  }

  function montarUma(det) {
    if (det.dataset.ajudaMontada) return;
    const texto = det.querySelector(':scope > .listagem-ajuda-texto');
    if (!texto) return;
    det.dataset.ajudaMontada = '1';
    const id = det.id ? `${det.id}-gaveta` : `ajuda-tela-${++seq}`;
    const titulo = det.dataset.titulo || `Ajuda — ${nomeDaTela(det)}`;

    // Gaveta
    const g = document.createElement('aside');
    g.className = 'ajuda-tela-gaveta';
    g.id = id;
    g.hidden = true;
    g.setAttribute('role', 'dialog');
    g.setAttribute('aria-modal', 'false');
    g.setAttribute('aria-hidden', 'true');
    g.setAttribute('aria-labelledby', `${id}-titulo`);
    g.innerHTML = `<div class="ajuda-tela-cab"><strong id="${id}-titulo"></strong>`
      + '<button class="ajuda-tela-fechar" type="button" title="Fechar a ajuda" aria-label="Fechar a ajuda">&times;</button></div>'
      + '<div class="ajuda-tela-corpo"></div>';
    g.querySelector('strong').textContent = titulo;
    g.querySelector('.ajuda-tela-fechar').addEventListener('click', fechar);
    const corpo = g.querySelector('.ajuda-tela-corpo');
    if (!texto.querySelector('h3')) {
      const h = document.createElement('h3');
      h.textContent = 'O que é esta tela';
      corpo.appendChild(h);
    }
    texto.classList.add('ajuda-tela-texto');
    corpo.appendChild(texto);
    if (det.dataset.guia) {
      const rodape = document.createElement('div');
      rodape.className = 'ajuda-tela-rodape';
      const a = document.createElement('a');
      a.className = 'ajuda-tela-guia';
      a.href = det.dataset.guia;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.title = 'Abre o guia completo do sistema em uma nova aba';
      a.innerHTML = `<span class="ajuda-tela-guia-icone">${ICONE_GUIA}</span>`
        + '<span class="ajuda-tela-guia-texto"><b>Abrir guia completo</b><small>Passo a passo detalhado, em nova aba</small></span>'
        + `<span class="ajuda-tela-guia-seta">${ICONE_EXTERNO}</span>`;
      rodape.appendChild(a);
      g.appendChild(rodape);
    }
    document.body.appendChild(g);

    // Botão
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn btn-ghost ajuda-tela-botao';
    b.title = 'Abrir a ajuda desta tela';
    b.setAttribute('aria-label', 'Ajuda: abrir a ajuda desta tela');
    b.setAttribute('aria-controls', id);
    b.setAttribute('aria-expanded', 'false');
    b.innerHTML = `${ICONE_AJUDA}<span>Ajuda</span>`;
    // Cada sistema pode exigir a sua classe de ícone (IA Talk: tlk-ico), via <html data-ajuda-icone-classe>.
    const classeIcone = document.documentElement.dataset.ajudaIconeClasse;
    if (classeIcone) b.querySelector('svg').classList.add(...classeIcone.split(/s+/).filter(Boolean));
    b.addEventListener('click', () => (aberta?.id === id ? fechar() : abrir(id, b)));
    const acoes = areaDeAcoes(det);
    if (acoes) { acoes.prepend(b); det.remove(); } else det.replaceWith(b);
  }

  function montar(raiz) {
    (raiz || document).querySelectorAll('details.listagem-ajuda').forEach(montarUma);
  }

  window.IAHubAjudaTela = { montar, abrir, fechar };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => montar());
  else montar();
})();
