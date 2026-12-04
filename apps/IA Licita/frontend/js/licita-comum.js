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
    const norm = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(iso))
      ? `${String(iso).replace(' ', 'T')}Z`
      : iso;
    const d = new Date(norm);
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

  function abrirCaixaInfo({ titulo, html }) {
    let bd = document.getElementById('licInfoBackdrop');
    if (!bd) {
      bd = document.createElement('div');
      bd.id = 'licInfoBackdrop';
      bd.className = 'lic-modal-backdrop';
      bd.innerHTML = `
        <div class="lic-modal" style="max-width:560px;" role="dialog" aria-modal="true">
          <div class="lic-modal-hdr">
            <h2 id="licInfoTitulo"></h2>
            <button class="btn btn-ghost" type="button" id="licInfoFechar">✕</button>
          </div>
          <div class="lic-modal-body" id="licInfoCorpo"></div>
          <div class="lic-modal-ftr">
            <button class="btn btn-primary" type="button" id="licInfoOk">Entendi</button>
          </div>
        </div>
      `;
      document.body.appendChild(bd);
      const fechar = () => { bd.hidden = true; };
      bd.querySelector('#licInfoFechar').addEventListener('click', fechar);
      bd.querySelector('#licInfoOk').addEventListener('click', fechar);
      bd.addEventListener('click', (e) => { if (e.target === bd) fechar(); });
    }
    bd.querySelector('#licInfoTitulo').textContent = titulo;
    bd.querySelector('#licInfoCorpo').innerHTML = html;
    bd.hidden = false;
  }

  function iniciarAjudaCampos(mapaAjuda) {
    document.querySelectorAll('.lic-help-btn[data-ajuda]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        const info = mapaAjuda[btn.dataset.ajuda];
        if (!info) return;
        abrirCaixaInfo({
          titulo: info.titulo,
          html: `
            <div class="lic-help-secao"><b>Para que serve (Objetivo)</b><p>${escaparHtml(info.objetivo)}</p></div>
            <div class="lic-help-secao"><b>Como configurar</b><p>${escaparHtml(info.como)}</p></div>
            <div class="lic-help-secao"><b>Exemplos</b><p><code>${escaparHtml(info.exemplo)}</code></p></div>
          `,
        });
      });
    });
  }

  function iniciarExpandirGrades() {
    document.querySelectorAll('.grade, .lic-inbox-lista').forEach((grade) => {
      if (grade.querySelector('.lic-grade-barra')) return;
      const barra = document.createElement('div');
      barra.className = 'lic-grade-barra';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-ghost lic-btn-expandir';
      btn.title = 'Expandir grade para tela cheia (Esc para sair)';
      btn.textContent = '⛶ Tela cheia';
      barra.appendChild(btn);
      grade.insertBefore(barra, grade.firstChild);

      const alternar = (forcarSair = false) => {
        const ativo = forcarSair ? false : !grade.classList.contains('lic-grade-cheia');
        grade.classList.toggle('lic-grade-cheia', ativo);
        btn.textContent = ativo ? '⤢ Restaurar (Esc)' : '⛶ Tela cheia';
        window.dispatchEvent(new Event('resize'));
      };

      btn.addEventListener('click', () => alternar(false));
      document.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape' && grade.classList.contains('lic-grade-cheia')) {
          alternar(true);
        }
      });
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    iniciarColapsaveis();
    iniciarExpandirGrades();
  });

  return { API, escaparHtml, formatarMoeda, formatarData, requisitar, iniciarColapsaveis, iniciarExpandirGrades, iniciarAgrupamentoGrid, iniciarAjudaCampos, abrirCaixaInfo };
})();
