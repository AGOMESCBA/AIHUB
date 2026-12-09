// Máscara de telefone (WhatsApp) compartilhada pelos sistemas do IAHub (2026-12-09).
// Formata enquanto a pessoa digita: +55 (65) 99999-9999. Outro DDI fica "+DDI número".
// O servidor recebe SEMPRE só os dígitos: use IAHubTelefone.digitos(campo.value) ao salvar.
//
// Uso: <input type="tel" data-mascara="telefone"> + <script src="/js/mascara-telefone.js">
// (no IA Talk: /app/ia-talk/ui/js/mascara-telefone.js). Campos criados depois:
// IAHubTelefone.aplicar(input). Ao preencher um valor salvo: campo.value = IAHubTelefone.exibir(valor).
(function () {
  'use strict';
  if (window.IAHubTelefone) return;

  const MAX = 15; // E.164
  const digitos = (v) => String(v ?? '').replace(/\D/g, '').slice(0, MAX);

  // Formata o que já foi digitado, sem esperar o número completo.
  function formatar(v) {
    const d = digitos(v);
    if (!d) return '';
    if (!d.startsWith('55')) return `+${d}`;
    if (d.length <= 2) return `+${d}`;
    const ddd = d.slice(2, 4);
    if (d.length <= 4) return `+55 (${ddd}`;
    const local = d.slice(4, 13);
    const corte = local.length > 8 ? 5 : 4; // celular 9 dígitos; fixo 8
    const parte = local.length > corte ? `${local.slice(0, corte)}-${local.slice(corte)}` : local;
    return `+55 (${ddd}) ${parte}${d.length > 13 ? d.slice(13) : ''}`;
  }

  // Valor já salvo: número brasileiro guardado sem DDI (10 ou 11 dígitos) ganha o 55.
  function exibir(v) {
    const d = digitos(v);
    return formatar((d.length === 10 || d.length === 11) && !d.startsWith('55') ? `55${d}` : d);
  }

  function aplicar(input) {
    if (!input || input.dataset.mascaraTelefoneAplicada) return input;
    input.dataset.mascaraTelefoneAplicada = '1';
    if (!input.getAttribute('inputmode')) input.setAttribute('inputmode', 'tel');
    if (input.value) input.value = exibir(input.value);
    input.addEventListener('input', () => {
      const cursor = input.selectionStart ?? input.value.length;
      const antes = digitos(input.value.slice(0, cursor)).length;
      input.value = formatar(input.value);
      let pos = input.value.length;
      if (antes === 0) pos = input.value.startsWith('+') ? 1 : 0;
      else for (let i = 0, vistos = 0; i < input.value.length; i++) {
        if (/\d/.test(input.value[i]) && ++vistos === antes) { pos = i + 1; break; }
      }
      // Cursor logo depois do DDD ou do prefixo: pula ") " / "-" até o próximo dígito.
      let prox = pos;
      while (prox < input.value.length && !/\d/.test(input.value[prox])) prox++;
      if (antes > 0 && prox < input.value.length) pos = prox;
      try { input.setSelectionRange(pos, pos); } catch (_) { /* campo sem seleção */ }
    });
    // Colar em qualquer formato ("(65) 9...", "+55 65 ...", "5565..."): número local ganha o 55.
    input.addEventListener('paste', (e) => {
      const texto = e.clipboardData?.getData('text');
      if (!texto || input.selectionStart !== 0 || input.selectionEnd !== input.value.length) return;
      e.preventDefault();
      input.value = exibir(texto);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    return input;
  }

  function aplicarTodos(raiz) {
    (raiz || document).querySelectorAll('input[data-mascara="telefone"]').forEach(aplicar);
  }

  window.IAHubTelefone = { digitos, formatar, exibir, aplicar, aplicarTodos };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => aplicarTodos());
  else aplicarTodos();
})();
