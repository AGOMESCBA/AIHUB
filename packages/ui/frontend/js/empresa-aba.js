'use strict';
// Lista da faixa "🏢 Empresa ▼" de cada aba (IA Talk, IA Licita e IA Gestão): todas as empresas da
// pessoa no IAHub, com ✓ na atual, igual ao IA Command e ao IA Service.
(function () {
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  /** Empresas da pessoa no IAHub: [{ id, nome }]. Sem sessão no IAHub: lista vazia. */
  async function doHub() {
    try {
      const r = await fetch('/api/empresas/minhas', { credentials: 'include', signal: AbortSignal.timeout(4000) });
      const lista = r.ok ? await r.json() : [];
      return (Array.isArray(lista) ? lista : []).map(e => ({ id: Number(e.id), nome: e.razao_social || e.nome || `Empresa ${e.id}` }));
    } catch (_) { return []; }
  }

  /** lista: [{ id, nome, motivo }]. Com motivo, a empresa aparece mas não pode ser escolhida. */
  function itens(lista, atualId) {
    const ordenada = [...lista].sort((a, b) => String(a.nome).localeCompare(String(b.nome), 'pt-BR'));
    return `<div class="empresa-aba-lista">${ordenada.map(e => {
      const atual = String(e.id) === String(atualId);
      return `<button type="button" class="empresa-aba-opcao${atual ? ' atual' : ''}" data-id="${esc(e.id)}"${atual ? ' aria-current="true"' : ''}${e.motivo ? ' disabled' : ''}>
        <span aria-hidden="true">🏢</span><span class="empresa-aba-nome">${esc(e.nome)}${e.motivo ? `<small>${esc(e.motivo)}</small>` : ''}</span>${atual ? '<span class="empresa-aba-marca" aria-hidden="true">✓</span>' : ''}</button>`;
    }).join('')}</div>`;
  }

  window.IAHEmpresaAba = { doHub, itens };
})();
