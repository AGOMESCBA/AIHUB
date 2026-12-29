// IA Talk e IA Licita têm servidor próprio, que não conhece a skin da pessoa. Esta porta pergunta ao
// IAHub e só então carrega a Aurora. Sem sessão do IAHub (entrada por telefone), sem o IAHub no ar ou na
// Clássica, nada muda na tela.
(async function () {
  if (new URLSearchParams(location.search).get('skin') === 'classica') return;
  // Dentro de outra tela do IAHub já existe menu em volta. Dentro de site externo, só a Clássica foi validada.
  if (window.parent !== window) return;
  const versao = document.currentScript?.dataset.v || '1';
  try {
    const r = await fetch('/api/aparencia/minha', { cache: 'no-store' });
    if (!r.ok) return;
    if ((await r.json()).skin !== 'aurora') {
      // Rotina escolhida na página inicial do IAHub: abre aqui, na Clássica.
      if (sessionStorage.getItem('aurora_abrir')) {
        const p = document.createElement('script');
        p.src = `/js/aurora-pedido.js?v=${versao}`;
        document.head.append(p);
      }
      return;
    }
  } catch (_) { return; }
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = `/css/aurora.css?v=${versao}`;
  const js = document.createElement('script');
  js.src = `/js/aurora.js?v=${versao}`;
  js.dataset.tela = 'shell';
  // Primeiro o CSS: a tela muda de uma vez.
  css.onload = () => document.head.append(js);
  document.head.append(css);
})();
