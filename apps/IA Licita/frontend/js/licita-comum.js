'use strict';

// J2A Consultoria — Helpers compartilhados do frontend do IA Licita.

window.LicitaUI = (() => {
  const API = '/app/ia-licita/api';

  function escaparHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatarMoeda(valor, sigiloso = false) {
    if (sigiloso || valor === null || valor === undefined) return 'Sigiloso / N/I';
    return Number(valor).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function formatarData(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  }

  async function requisitar(caminho, opcoes = {}) {
    const resp = await fetch(`${API}${caminho}`, {
      headers: { 'Content-Type': 'application/json', ...(opcoes.headers || {}) },
      ...opcoes,
    });
    const dados = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(dados?.erro?.mensagem || `Erro HTTP ${resp.status}`);
    }
    return dados;
  }

  function chaveBloco(bloco, idx) {
    const id = bloco.id || `bloco_${idx}`;
    return `licita:colapsado:${location.pathname}:${id}`;
  }

  function iniciarColapsaveis() {
    document.querySelectorAll('.lic-bloco').forEach((bloco, idx) => {
      const btn = bloco.querySelector('.lic-bloco-hdr');
      if (!btn) return;
      const chave = chaveBloco(bloco, idx);

      try {
        if (localStorage.getItem(chave) === '1') {
          bloco.classList.add('colapsado');
          btn.setAttribute('aria-expanded', 'false');
        }
      } catch (_) {}

      btn.addEventListener('click', () => {
        const colapsado = bloco.classList.toggle('colapsado');
        btn.setAttribute('aria-expanded', String(!colapsado));
        try {
          if (colapsado) localStorage.setItem(chave, '1');
          else localStorage.removeItem(chave);
        } catch (_) {}
      });
    });
  }

  function iniciarAgrupamentoGrid({ btnId = 'btn-grupo', areaId = 'grupo-area', statusId = 'grupo-status', chipsRowId = 'gp-chips-row', dropZoneId = 'dz', storageKey, allFields, getTable }) {
    const btn = document.getElementById(btnId);
    const area = document.getElementById(areaId);
    const status = document.getElementById(statusId);
    if (!btn || !area || typeof createGroupPanel !== 'function') return null;

    const chaveAberta = `${storageKey}:aberto`;
    const aplicarEstado = (aberta) => {
      area.style.display = aberta ? 'block' : 'none';
      btn.textContent = aberta ? '− Ocultar agrupamento' : '+ Mostrar agrupamento';
    };

    try {
      aplicarEstado(localStorage.getItem(chaveAberta) === '1');
    } catch (_) {
      aplicarEstado(false);
    }

    btn.addEventListener('click', () => {
      const aberta = area.style.display === 'none';
      aplicarEstado(aberta);
      try {
        if (aberta) localStorage.setItem(chaveAberta, '1');
        else localStorage.removeItem(chaveAberta);
      } catch (_) {}
    });

    return createGroupPanel({
      chipsRowId,
      dropZoneId,
      storageKey,
      allFields,
      getTable,
      onChange: (campos) => {
        if (status) {
          status.textContent = campos && campos.length ? `Agrupado por: ${campos.join(' › ')}` : 'Sem agrupamento ativo';
        }
      },
    });
  }

  document.addEventListener('DOMContentLoaded', iniciarColapsaveis);

  return { API, escaparHtml, formatarMoeda, formatarData, requisitar, iniciarColapsaveis, iniciarAgrupamentoGrid };
})();
