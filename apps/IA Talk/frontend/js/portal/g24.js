// IA Talk · G24 — interações exclusivas do portal do atendente.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const KEY_TOUR = 'talk_portal_g24_tour_visto';
  const passos = [
    ['Suas conversas', 'Use Minhas, Fila e Encerradas para encontrar rapidamente o que precisa de atenção.'],
    ['Atenda com um toque', 'Na Fila, abra a conversa e escolha “Atender esta conversa”.'],
    ['Converse com segurança', 'Alterne entre Mensagem e Nota interna. A cor muda para deixar claro quem verá o texto.'],
    ['Ajuda sempre à mão', 'Abra Ajuda no menu para rever recursos, anexos e atalhos.'],
  ];
  let passoTour = 0;

  // Exibe o guia lateral e leva o foco ao controle de fechamento.
  function abrirGuia() { $('ptl-gaveta-fundo').hidden = false; $('ptl-guia').hidden = false; $('btn-fechar-guia').focus(); }
  // Fecha o guia e devolve o foco ao item que o abriu.
  function fecharGuia() { $('ptl-gaveta-fundo').hidden = true; $('ptl-guia').hidden = true; $('btn-guia-portal')?.focus(); }
  // Fecha o menu contextual e sincroniza seu estado acessível.
  function fecharMenuAcoes() { $('ptl-menu-acoes').hidden = true; $('btn-acoes-conversa').setAttribute('aria-expanded', 'false'); }

  // Abre os dados do contato sem transformar a ação do menu em um fechamento acidental.
  function abrirDadosContato(alvo) {
    const painelJaAberto = matchMedia('(min-width: 1280px)').matches
      ? !$('workspace').classList.contains('lateral-recolhida')
      : $('workspace').classList.contains('gaveta-aberta');
    if (!painelJaAberto && alvo && !alvo.hidden && !alvo.disabled) alvo.click();
  }

  // Recria o menu com as ações atualmente disponíveis para a conversa.
  function renderizarMenuAcoes() {
    const menu = $('ptl-menu-acoes');
    const acoes = [
      ['btn-transferir', 'Transferir', 'Move para outro setor ou atendente.'],
      ['btn-devolver', 'Devolver à fila', 'Deixa a conversa disponível para a equipe.'],
      ['btn-encerrar', 'Encerrar', 'Finaliza o atendimento e registra o motivo.'],
      [matchMedia('(max-width: 760px)').matches ? 'btn-abrir-sheet' : 'btn-seta-lateral', 'Ver dados do contato', 'Abre dados e conversas anteriores.'],
    ];
    menu.innerHTML = acoes.filter(([id]) => { const el = $(id); return el && !el.hidden; }).map(([id, rotulo, texto]) =>
      `<button type="button" role="menuitem" data-acao-original="${id}"><strong>${rotulo}</strong><small>${texto}</small></button>`).join('');
    $('btn-acoes-conversa').hidden = !menu.children.length;
  }

  // Atualiza o conteúdo e o progresso da etapa corrente do tour.
  function renderizarTour() {
    const [titulo, texto] = passos[passoTour];
    $('ptl-tour-passo').textContent = `${passoTour + 1} de ${passos.length}`;
    $('ptl-tour-titulo').textContent = titulo;
    $('ptl-tour-texto').textContent = texto;
    $('btn-avancar-tour').textContent = passoTour === passos.length - 1 ? 'Começar' : 'Próximo';
  }
  // Encerra o tour e registra a escolha no navegador quando possível.
  function encerrarTour() { $('ptl-tour').hidden = true; try { localStorage.setItem(KEY_TOUR, '1'); } catch (_) {} }
  // Reinicia e apresenta o tour de boas-vindas.
  function abrirTour() { passoTour = 0; renderizarTour(); $('ptl-tour').hidden = false; }

  // Liga os controles complementares do portal após o DOM estar pronto.
  function iniciar() {
    $('btn-guia-portal').addEventListener('click', abrirGuia);
    $('btn-fechar-guia').addEventListener('click', fecharGuia);
    $('ptl-gaveta-fundo').addEventListener('click', fecharGuia);
    $('btn-rever-tour').addEventListener('click', abrirTour);
    $('btn-acoes-conversa').addEventListener('click', () => {
      renderizarMenuAcoes();
      const abrir = $('ptl-menu-acoes').hidden;
      $('ptl-menu-acoes').hidden = !abrir;
      $('btn-acoes-conversa').setAttribute('aria-expanded', String(abrir));
    });
    $('ptl-menu-acoes').addEventListener('click', (e) => {
      const item = e.target.closest('[data-acao-original]');
      if (!item) return;
      fecharMenuAcoes();
      const alvo = $(item.dataset.acaoOriginal);
      if (item.dataset.acaoOriginal === 'btn-seta-lateral') abrirDadosContato(alvo);
      else if (alvo && !alvo.hidden && !alvo.disabled) alvo.click();
    });
    document.addEventListener('click', (e) => { if (!e.target.closest('#ptl-menu-acoes, #btn-acoes-conversa')) fecharMenuAcoes(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { fecharMenuAcoes(); if (!$('ptl-guia').hidden) fecharGuia(); } });

    const campo = $('campo-msg');
    campo.addEventListener('input', () => { campo.style.height = 'auto'; campo.style.height = `${Math.min(140, Math.max(46, campo.scrollHeight))}px`; });
    const observador = new MutationObserver(renderizarMenuAcoes);
    ['btn-transferir', 'btn-devolver', 'btn-encerrar', 'btn-gaveta', 'btn-abrir-sheet'].forEach((id) => {
      if ($(id)) observador.observe($(id), { attributes: true, attributeFilter: ['hidden', 'disabled'] });
    });
    renderizarMenuAcoes();
    $('btn-pular-tour').addEventListener('click', encerrarTour);
    $('btn-avancar-tour').addEventListener('click', () => { if (passoTour === passos.length - 1) encerrarTour(); else { passoTour += 1; renderizarTour(); } });
    let visto = false;
    try { visto = localStorage.getItem(KEY_TOUR) === '1'; } catch (_) {}
    if (!visto) setTimeout(abrirTour, 900);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar); else iniciar();
})();
