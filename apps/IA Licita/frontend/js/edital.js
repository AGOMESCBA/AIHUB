'use strict';

// J2A Consultoria — Tela Lado a Lado: Visualizador de PDFs + Parecer IA + "Pergunte ao Edital".

(() => {
  const { API, escaparHtml, formatarMoeda, formatarData, requisitar } = window.LicitaUI;
  const params = new URLSearchParams(window.location.search);
  const matchId = params.get('match');
  let tenderId = null;

  if (!matchId) {
    document.getElementById('parecerDetalhado').innerHTML = '<p>Match não informado na URL.</p>';
    return;
  }

  function renderizarQa(lista) {
    const el = document.getElementById('historicoQa');
    if (!lista || lista.length === 0) {
      el.innerHTML = '<p><em>Nenhuma pergunta feita ainda para este edital.</em></p>';
      return;
    }
    el.innerHTML = lista.map((q) => {
      const cits = (q.citacoes || []).map((c) => `
        <div class="citacao-box">
          <strong>${escaparHtml(c.arquivo)} — Pág. ${escaparHtml(c.pagina)}:</strong> "${escaparHtml(c.trecho)}"
        </div>
      `).join('');
      return `
        <div style="margin-bottom:14px;">
          <p><strong>Você:</strong> ${escaparHtml(q.pergunta)}</p>
          <p><strong>IA:</strong> ${escaparHtml(q.resposta)}</p>
          ${cits}
        </div>
      `;
    }).join('');
  }

  async function carregar() {
    const { item } = await requisitar(`/matches/${encodeURIComponent(matchId)}`);
    tenderId = item.tender_id;

    const listaAnexos = document.getElementById('listaAnexos');
    if (!item.anexos || item.anexos.length === 0) {
      listaAnexos.innerHTML = '<p><em>Nenhum anexo baixado ainda.</em></p>';
    } else {
      listaAnexos.innerHTML = item.anexos.map((a) => `
        <button type="button" data-anexo="${escaparHtml(a.id)}" style="margin:3px;">
          ${escaparHtml(a.nome_arquivo)} (${escaparHtml(a.status_download)})
        </button>
      `).join('');
      listaAnexos.querySelectorAll('button[data-anexo]').forEach((btn) => {
        btn.addEventListener('click', () => {
          document.getElementById('visualizadorPdf').src = `${API}/anexos/${encodeURIComponent(btn.dataset.anexo)}/download`;
        });
      });
      const primeiroBaixado = item.anexos.find((a) => a.status_download === 'baixado');
      if (primeiroBaixado) {
        document.getElementById('visualizadorPdf').src = `${API}/anexos/${encodeURIComponent(primeiroBaixado.id)}/download`;
      }
    }

    const ia = item.ai_analysis || {};
    const exigs = (ia.exigencias_habilitacao || []).map((x) => `<li><label><input type="checkbox" /> ${escaparHtml(x)}</label></li>`).join('');
    document.getElementById('parecerDetalhado').innerHTML = `
      <h2>${escaparHtml(item.razao_social_orgao)}</h2>
      <p><strong>Objeto:</strong> ${escaparHtml(item.objeto)}</p>
      <p><strong>Valor:</strong> ${escaparHtml(formatarMoeda(item.valor_estimado, item.valor_sigiloso))} • <strong>Abertura:</strong> ${escaparHtml(formatarData(item.data_abertura))}</p>
      <p><strong>Parecer IA (Score ${escaparHtml(item.ai_score ?? '—')}):</strong> ${escaparHtml(ia.parecer_executivo || 'Aguardando análise de IA.')}</p>
      <h4>Checklist de Habilitação</h4>
      <ul style="list-style:none;padding-left:0;">${exigs || '<li><em>Sem exigências extraídas ainda.</em></li>'}</ul>
    `;

    renderizarQa(item.perguntas || []);
  }

  document.getElementById('formPergunta').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!tenderId) return;
    const input = document.getElementById('inputPergunta');
    const pergunta = input.value.trim();
    if (!pergunta) return;
    input.disabled = true;
    try {
      await requisitar(`/editais/${encodeURIComponent(tenderId)}/perguntar`, {
        method: 'POST',
        body: JSON.stringify({ pergunta }),
      });
      input.value = '';
      await carregar();
    } catch (err) {
      window.alert(err.message);
    } finally {
      input.disabled = false;
    }
  });

  carregar().catch((err) => {
    document.getElementById('parecerDetalhado').innerHTML = `<p>${escaparHtml(err.message)}</p>`;
  });
})();
