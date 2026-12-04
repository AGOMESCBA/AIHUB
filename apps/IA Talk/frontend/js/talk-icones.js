// IA Talk · Etapa G10 — catálogo único de ícones SVG de linha (16 px).
// Padrão alinhado a shell.html e talk-ui.js: viewBox 0 0 24 24, stroke="currentColor",
// traço 1.9, pontas e junções arredondadas. Sem biblioteca externa nem CDN.
//
// Uso declarativo no HTML:
//   <button ...><span data-ico="atualizar" data-giro="1"></span> Atualizar</button>
// Uso dinâmico em JS:
//   TalkIcones.svg('atualizar', { girar: true })
//   TalkIcones.definirBotao(btn, { icone: 'menos', texto: 'Ocultar agrupamento' })
(function () {
  const PATHS = {
    atualizar: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/>',
    restaurar: '<path d="M3 12a9 9 0 1 0 2.64-6.36"/><polyline points="3 3 3 9 9 9"/>',
    tela_cheia: '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><path d="M21 3l-7 7M3 21l7-7"/>',
    sair_tela_cheia: '<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><path d="M14 10l7-7M3 21l7-7"/>',
    mais: '<path d="M12 5v14M5 12h14"/>',
    menos: '<path d="M5 12h14"/>',
    voltar: '<path d="M19 12H5"/><polyline points="12 19 5 12 12 5"/>',
    avancar: '<path d="M5 12h14"/><polyline points="12 5 19 12 12 19"/>',
    externo: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    play: '<polygon points="6 4 20 12 6 20 6 4"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    qr: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM18 18h3v3h-3zM14 20h1M20 14h1"/>',
    lixeira: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
    limpar: '<path d="m7 21-4.3-4.3a2 2 0 0 1 0-2.8L13.6 3a2 2 0 0 1 2.8 0l4.9 4.9a2 2 0 0 1 0 2.8L12 21H7z"/><path d="M22 21H7"/><path d="m5 11 9 9"/>',
    copiar: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
    enviar: '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
    salvar: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>',
    confirmar: '<polyline points="20 6 9 17 4 12"/>',
    cancelar: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
    painel_lateral: '<rect x="3" y="4" width="18" height="16" rx="2"/><line x1="9" y1="4" x2="9" y2="20"/>',
    seta_baixo: '<path d="M12 5v14"/><polyline points="19 12 12 19 5 12"/>',
    chevron_esq: '<polyline points="15 18 9 12 15 6"/>',
    chevron_dir: '<polyline points="9 18 15 12 9 6"/>',
    chevron_cima: '<polyline points="18 15 12 9 6 15"/>',
    chevron_baixo: '<polyline points="6 9 12 15 18 9"/>',
    pausa: '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
    filtro: '<polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>',
    agrupar: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 12 12 17 22 12"/><polyline points="2 17 12 22 22 17"/>',
    olho: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
    olho_fechado: '<path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.5 0-10-7-10-7a21.8 21.8 0 0 1 5.06-5.94"/><path d="M9.9 4.24A10.94 10.94 0 0 1 12 5c6.5 0 10 7 10 7a21.8 21.8 0 0 1-3.17 4.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="2" y1="2" x2="22" y2="22"/>',
    chave: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
    alerta: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    editar: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    ban: '<circle cx="12" cy="12" r="9"/><line x1="5.6" y1="5.6" x2="18.4" y2="18.4"/>',
    sino: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
    som_on: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
    som_off: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/>',
    sair: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
    menu: '<line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/>',
    tema: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
    mensagem: '<path d="M21 11.5a8.4 8.4 0 0 1-12.2 7.5L4 20l1-4.5A8.4 8.4 0 1 1 21 11.5z"/>',
    clipe: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
    microfone: '<rect x="9" y="2" width="6" height="11" rx="3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="8" y1="22" x2="16" y2="22"/>',
    arquivo: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/>',
    planilha: '<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="15" y1="3" x2="15" y2="21"/>',
    imagem: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
    ampliar: '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/>',
    celular: '<rect x="7" y="2" width="10" height="20" rx="2"/><line x1="11" y1="18" x2="13" y2="18"/>',
    historico: '<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/>',
  };

  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));

  function injetarEstilo() {
    if (document.getElementById('tlk-icones-css')) return;
    const style = document.createElement('style');
    style.id = 'tlk-icones-css';
    style.textContent = [
      '.tlk-ico{width:16px;height:16px;flex:none;display:inline-block;vertical-align:middle;}',
      '.btn .tlk-ico,.tlk-pass-btn .tlk-ico{pointer-events:none;}',
      '.tlk-pass-btn{display:inline-flex;align-items:center;justify-content:center;}',
    ].join('\n');
    document.head.appendChild(style);
  }

  function svg(nome, { girar = false, classe = '' } = {}) {
    const corpo = PATHS[nome];
    if (!corpo) return '';
    const classes = ['tlk-ico'];
    if (girar) classes.push('tlk-ico-giro');
    if (classe) classes.push(classe);
    return `<svg class="${esc(classes.join(' '))}" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${corpo}</svg>`;
  }

  function aplicar(raiz = document) {
    injetarEstilo();
    const nos = raiz.querySelectorAll('[data-ico]');
    for (const no of nos) {
      const nome = no.getAttribute('data-ico');
      const girar = no.hasAttribute('data-giro') && no.getAttribute('data-giro') !== '0';
      const classe = no.getAttribute('data-ico-classe') || '';
      const html = svg(nome, { girar, classe });
      if (!html) continue;
      const tpl = document.createElement('template');
      tpl.innerHTML = html;
      no.replaceWith(tpl.content.firstElementChild);
    }
  }

  function definirBotao(btn, { icone, texto = '', girar = false, direita = false, title, ariaLabel } = {}) {
    if (!btn) return;
    const icoHtml = icone ? svg(icone, { girar }) : '';
    const txtHtml = texto ? `<span>${esc(texto)}</span>` : '';
    btn.innerHTML = direita ? `${txtHtml}${icoHtml}` : `${icoHtml}${txtHtml}`;
    if (title !== undefined) btn.title = title;
    if (ariaLabel !== undefined) btn.setAttribute('aria-label', ariaLabel);
  }

  injetarEstilo();
  aplicar(document);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => aplicar(document), { once: true });
  }

  window.TalkIcones = {
    svg,
    aplicar,
    definirBotao,
    NOMES: Object.keys(PATHS),
  };
})();
