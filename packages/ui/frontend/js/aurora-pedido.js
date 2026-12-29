// Abre, num sistema que está na aparência Clássica, a rotina escolhida na página inicial do IAHub: clica no
// item do menu, como a pessoa faria. Só é carregado nessa abertura (backend/aparencia e aurora-porta.js).
(async function () {
  const CASA = { 'ia-command': '/app/ia-command/', 'ia-service': '/app/ia-service/', recrutamento: '/app/(ia-recruit|recrutamento)/', 'ia-talk': '/app/ia-talk/', 'ia-licita': '/app/ia-licita/', 'master-crypto': '/app/master-crypto/', 'ia-admin': '/(app/ia-administracao/)?administracao' };
  let p = null;
  try { p = JSON.parse(sessionStorage.getItem('aurora_abrir') || 'null'); sessionStorage.removeItem('aurora_abrir'); } catch (_) { return; }
  const casa = CASA[String(p?.chave).split('|')[0]];
  if (!p?.nome || !casa || !new RegExp('^' + casa).test(location.pathname) || Date.now() - p.em > 60000) return;
  if (document.readyState === 'loading') await new Promise((r) => { document.addEventListener('DOMContentLoaded', r, { once: true }); });
  await Promise.all([window._iahubAuthReady, window._iahubRotinasReady]).catch(() => {});

  const liso = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const nomeDe = (a) => liso((a.querySelector('.nav-label') || a).textContent || a.title);
  const secaoDe = (a) => liso(a.closest('.nav-section-body')?.previousElementSibling?.querySelector('.nav-label')?.textContent);
  function achar() {
    const iguais = [...document.querySelectorAll('.sidebar-nav a.nav-item')].filter((a) => nomeDe(a) === liso(p.nome));
    return iguais.find((a) => secaoDe(a) === liso(p.secao)) || iguais[0];
  }
  // O menu pode ser montado depois (permissões, sessão do IA Talk).
  let link = achar();
  for (let i = 0; !link && i < 50; i++) { await new Promise((r) => { setTimeout(r, 200); }); link = achar(); }
  if (!link) return;
  // O sistema desiste de reabrir as guias guardadas se uma rotina abrir antes delas: espera a volta.
  let guias = null;
  try { guias = JSON.parse(sessionStorage.getItem({ 'ia-service': 'iasvc_mdi_state', 'ia-command': 'iac_mdi_state', recrutamento: 'iahub_mdi_state', 'ia-talk': 'talk_abas' }[p.chave.split('|')[0]]) || 'null'); } catch (_) { /* sem guias */ }
  for (let i = 0; (guias?.tabs || guias?.abas)?.length && i < 50 && !document.querySelector('.mdi-tabbar .mdi-tab'); i++) await new Promise((r) => { setTimeout(r, 100); });
  if (link.target !== '_blank') { link.click(); return; }
  // Rotina que abre em outra janela (ex.: Radar): sem um clique da pessoa o navegador bloqueia.
  const b = document.createElement('button');
  b.type = 'button';
  b.id = 'aurora-pedido';
  b.textContent = `Abrir ${p.nome} em nova janela`;
  b.style.cssText = 'position:fixed;z-index:10000;left:50%;top:84px;transform:translateX(-50%);padding:14px 22px;border:0;border-radius:12px;background:#0a4bc4;color:#fff;font:700 15px/1.3 inherit;cursor:pointer;box-shadow:0 14px 40px #0006';
  b.addEventListener('click', () => { b.remove(); link.click(); });
  document.body.append(b);
  b.focus();
})();
