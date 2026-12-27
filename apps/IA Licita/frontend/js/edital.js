'use strict';

// J2A Consultoria — Tela de Análise do Edital: Visualizador de PDFs + Resumo IA + "Pergunte ao Edital".

(() => {
  const { API, escaparHtml, formatarMoeda, formatarData, requisitar } = window.LicitaUI;
  const params = new URLSearchParams(window.location.search);
  const matchId = params.get('match');
  let tenderId = null;

  if (!matchId) {
    document.getElementById('parecerDetalhado').innerHTML = '<p>Edital não informado na URL.</p>';
    return;
  }

  function mostrarAnexo(anexo) {
    const iframe = document.getElementById('visualizadorPdf');
    const aviso = document.getElementById('avisoAnexoExterno');
    if (anexo.status_download === 'baixado') {
      aviso.hidden = true;
      iframe.hidden = false;
      iframe.src = window.LicitaUI.comEmpresa(`${API}/anexos/${encodeURIComponent(anexo.id)}/download`);
    } else {
      iframe.hidden = true;
      iframe.src = 'about:blank';
      aviso.hidden = false;
      document.getElementById('avisoAnexoNome').textContent = `${anexo.nome_arquivo} — clique abaixo para abrir ou baixar diretamente do portal oficial.`;
      document.getElementById('btnBaixarAnexoExterno').href = anexo.url_origem || '#';
    }
  }

  function renderizarQa(lista) {
    const el = document.getElementById('historicoQa');
    if (!lista || lista.length === 0) {
      el.innerHTML = '<div class="lic-estado-vazio" style="min-height:160px;"><strong>Nenhuma pergunta ainda</strong><span>Clique em uma sugestão acima ou digite sua dúvida sobre o edital.</span></div>';
      return;
    }
    el.innerHTML = lista.map((q) => {
      const cits = (q.citacoes || []).map((c) => `
        <div class="citacao-box">
          <strong>${escaparHtml(c.arquivo)} — Pág. ${escaparHtml(c.pagina)}:</strong> "${escaparHtml(c.trecho)}"
        </div>
      `).join('');
      return `
        <div class="lic-qa-msg">
          <div style="margin-bottom:6px;"><strong>Você:</strong> ${escaparHtml(q.pergunta)}</div>
          <div><strong>IA:</strong> ${escaparHtml(q.resposta)}</div>
          ${cits}
        </div>
      `;
    }).join('');
  }

  async function carregar() {
    const { item } = await requisitar(`/matches/${encodeURIComponent(matchId)}`);
    tenderId = item.tender_id;

    document.getElementById('editalKicker').textContent = `${item.numero_processo}/${item.ano || ''} · ${item.modalidade || 'Licitação'}`;
    document.getElementById('editalTitulo').textContent = item.razao_social_orgao || 'Análise do Edital';

    const acoesTopo = document.getElementById('editalAcoesTopo');
    acoesTopo.innerHTML = `
      <a class="btn btn-ghost" href="/app/ia-licita/triagem.html">← Voltar</a>
      <button class="btn btn-primary" type="button" data-dec="aprovar_kanban">✓ Aprovar p/ Funil</button>
      <button class="btn btn-ghost" type="button" data-dec="favoritar">★ Favoritar</button>
      ${item.url_oficial ? `<a class="btn btn-ghost" href="${escaparHtml(item.url_oficial)}" target="_blank" rel="noopener">Portal ↗</a>` : ''}
    `;
    acoesTopo.querySelectorAll('button[data-dec]').forEach((b) => {
      b.addEventListener('click', async () => {
        await requisitar(`/matches/${encodeURIComponent(matchId)}/decisao`, {
          method: 'PATCH',
          body: JSON.stringify({ decisao: b.dataset.dec }),
        });
        await carregar();
      });
    });

    const listaAnexos = document.getElementById('listaAnexos');
    const anexos = item.anexos || [];
    document.getElementById('anexosResumo').textContent = `${anexos.length} arquivo(s)`;
    if (anexos.length === 0) {
      listaAnexos.innerHTML = '<span style="font-size:12.5px;color:var(--text-lo);">Nenhum anexo encontrado para este edital.</span>';
      document.getElementById('visualizadorPdf').hidden = true;
    } else {
      listaAnexos.innerHTML = anexos.map((a, idx) => `
        <button class="btn ${idx === 0 ? 'btn-primary' : 'btn-ghost'}" type="button" data-idx="${idx}" style="height:30px;padding:0 10px;font-size:12px;">
          ${escaparHtml(a.nome_arquivo)}
        </button>
      `).join('');
      listaAnexos.querySelectorAll('button[data-idx]').forEach((btn) => {
        btn.addEventListener('click', () => {
          listaAnexos.querySelectorAll('button[data-idx]').forEach((x) => {
            x.classList.remove('btn-primary');
            x.classList.add('btn-ghost');
          });
          btn.classList.remove('btn-ghost');
          btn.classList.add('btn-primary');
          mostrarAnexo(anexos[Number(btn.dataset.idx)]);
        });
      });
      const inicial = anexos.find((a) => a.status_download === 'baixado') || anexos[0];
      mostrarAnexo(inicial);
    }

    const ia = item.ai_analysis || {};
    const exigs = (ia.exigencias_habilitacao || [])
      .map((x) => `<li style="padding:5px 0;border-bottom:1px solid var(--border);"><label style="display:flex;gap:8px;align-items:flex-start;font-size:13px;"><input type="checkbox" style="margin-top:3px;" /> <span>${escaparHtml(x)}</span></label></li>`)
      .join('');

    document.getElementById('parecerDetalhado').innerHTML = `
      <div class="lic-meta-grid" style="margin-top:0;">
        <div><span>Localidade</span><strong>${escaparHtml(item.municipio_nome || '—')} / ${escaparHtml(item.uf || '—')}</strong></div>
        <div><span>Valor Estimado</span><strong>${escaparHtml(formatarMoeda(item.valor_estimado, item.valor_sigiloso))}</strong></div>
        <div><span>Abertura</span><strong>${escaparHtml(formatarData(item.data_abertura))}</strong></div>
        <div><span>Nota da IA</span><strong>${item.ai_score !== null && item.ai_score !== undefined ? `${escaparHtml(item.ai_score)}%` : 'Aguardando análise'}</strong></div>
      </div>
      <div class="lic-raiox-secao">
        <h4>Objeto Completo</h4>
        <div class="lic-objeto-box">${escaparHtml(item.objeto)}</div>
      </div>
      <div class="lic-raiox-secao">
        <h4>Parecer Executivo da IA</h4>
        <p style="font-size:13px;line-height:1.6;color:var(--text-md);margin:0;">${escaparHtml(ia.parecer_executivo || 'Ainda sem parecer detalhado da IA para este edital.')}</p>
      </div>
      <div class="lic-raiox-secao">
        <h4>Checklist de Habilitação</h4>
        <ul style="list-style:none;padding-left:0;margin:0;">${exigs || '<li style="color:var(--text-lo);font-size:12.5px;"><em>Sem exigências extraídas ainda.</em></li>'}</ul>
      </div>
    `;

    renderizarItensEdital(item.itens_edital || []);
    renderizarQa(item.perguntas || []);
  }

  function renderizarItensEdital(lista) {
    document.getElementById('cntItensEdital').textContent = String(lista.length);
    const el = document.getElementById('listaItensEdital');
    if (!lista.length) {
      el.innerHTML = '<div class="lic-estado-vazio" style="min-height:160px;"><strong>Nenhum item estruturado encontrado</strong><span>Este portal não forneceu a tabela de itens pela API. Consulte os documentos PDF ao lado.</span></div>';
      return;
    }
    el.innerHTML = `
      <table style="width:100%;border-collapse:collapse;font-size:12.5px;">
        <thead>
          <tr style="border-bottom:2px solid var(--border);text-align:left;color:var(--text-lo);font-size:11px;text-transform:uppercase;">
            <th style="padding:8px 6px;">#</th>
            <th style="padding:8px 6px;">Descrição do Item</th>
            <th style="padding:8px 6px;">Qtd / Unid</th>
            <th style="padding:8px 6px;">Valor Total</th>
          </tr>
        </thead>
        <tbody>
          ${lista.map((it) => `
            <tr style="border-bottom:1px solid var(--border);">
              <td style="padding:8px 6px;font-weight:700;vertical-align:top;">${escaparHtml(it.numero ?? '—')}</td>
              <td style="padding:8px 6px;color:var(--text-hi);line-height:1.45;">${escaparHtml(it.descricao)}<div><small style="color:var(--text-lo);">${escaparHtml(it.tipo || '')}</small></div></td>
              <td style="padding:8px 6px;white-space:nowrap;vertical-align:top;">${escaparHtml(it.quantidade ?? '—')} ${escaparHtml(it.unidade || '')}</td>
              <td style="padding:8px 6px;white-space:nowrap;font-weight:600;vertical-align:top;">${escaparHtml(formatarMoeda(it.valor_total, it.valor_total === null))}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }

  document.querySelectorAll('[data-aba-edital]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-aba-edital]').forEach((b) => b.classList.remove('ativo'));
      btn.classList.add('ativo');
      const aba = btn.dataset.abaEdital;
      document.getElementById('abaEditalResumo').hidden = aba !== 'resumo';
      document.getElementById('abaEditalItens').hidden = aba !== 'itens';
      document.getElementById('abaEditalQa').hidden = aba !== 'qa';
    });
  });

  document.getElementById('chipsPerguntasRapidas').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-q]');
    if (!chip) return;
    document.getElementById('inputPergunta').value = chip.dataset.q;
    document.getElementById('inputPergunta').focus();
  });

  document.getElementById('formPergunta').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!tenderId) return;
    const input = document.getElementById('inputPergunta');
    const btn = document.getElementById('btnPerguntar');
    const pergunta = input.value.trim();
    if (!pergunta) return;
    input.disabled = true;
    btn.disabled = true;
    btn.textContent = 'Consultando...';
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
      btn.disabled = false;
      btn.textContent = 'Perguntar';
    }
  });

  carregar().catch((err) => {
    document.getElementById('parecerDetalhado').innerHTML = `<p>${escaparHtml(err.message)}</p>`;
  });
})();
