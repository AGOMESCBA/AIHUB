'use strict';

// N8 (CENTRAL-V5, docs/PROMPT-CENTRAL-INTEGRACOES-IA-TALK-V5-CORRECOES.md) — J2A Consultoria.
// Vista "Mensagens sem decisão" dentro de Canais (rotina talk-canais; exclusão só admin).
// Nunca exibe texto nem arquivo; segue docs/padrao-telas-listagem.md.

window.TalkPendentesDecisao = (function () {
  const { esc, dataHora, contagem, toast, estado, estadoDoErro } = window.TalkUI;

  const ROTULO_SITUACAO = {
    aguardando_decisao: 'Aguardando decisão',
    sem_decisao: 'Sem decisão',
    nova_tentativa: 'Nova tentativa de gravação',
  };

  const CLASSE_SITUACAO = {
    aguardando_decisao: 'badge badge-blue',
    sem_decisao: 'badge badge-yellow',
    nova_tentativa: 'badge badge-purple',
  };
  const LIMITE_EXCLUIR_LOTE = 500;
  const LIMITE_TENTAR_LOTE = 200;

  const ROTULO_TIPO = {
    texto: 'Texto',
    imagem: 'Imagem',
    documento: 'Documento',
    audio: 'Áudio',
    video: 'Vídeo',
  };

  function formatarDuracao(ms) {
    const min = Math.floor(Math.max(0, Number(ms) || 0) / 60000);
    if (min < 60) return `${min} min`;
    const h = Math.floor(min / 60);
    const r = min % 60;
    if (h < 24) return r ? `${h} h ${r} min` : `${h} h`;
    const d = Math.floor(h / 24);
    const rh = h % 24;
    return rh ? `${d} d ${rh} h` : `${d} d`;
  }

  function chaveItem(it) {
    return `${it.canal_id}|${it.mensagem_id}`;
  }

  function montar(raiz, { aoVoltar } = {}) {
    if (!raiz) return null;

    let tabela = null;
    let painelGrupo = null;
    let telaCheiaCtrl = null;
    let itensAtuais = [];
    let selecionados = new Map(); // chave -> { canal_id, mensagem_id }
    let acaoPendente = null; // { tipo: 'excluir' | 'tentar', itens: [...], ehNovaTentativa?: boolean }
    let podeExcluir = false;
    let iniciado = false;

    const $ = (sel) => raiz.querySelector(sel);

    async function carregarSessao() {
      try {
        const s = await window.TalkApi.get('/sessao');
        const papel = s?.papel || '';
        const ehPlat = !!s?.usuario?.administrador_plataforma;
        podeExcluir = ehPlat || papel === 'admin_empresa';
      } catch (_) {
        podeExcluir = false;
      }
    }

    function itensVisiveis() {
      return tabela ? tabela.getData('active') : itensAtuais;
    }

    function atualizarBotoesLote(dadosAtivos = null) {
      const btnExcluirLote = $('#pd-btn-excluir-lote');
      const btnTentarLote = $('#pd-btn-tentar-lote');
      const qtd = selecionados.size;
      if (btnExcluirLote) {
        btnExcluirLote.hidden = !podeExcluir;
        btnExcluirLote.disabled = qtd === 0;
        btnExcluirLote.textContent = qtd ? `Excluir (${qtd})` : 'Excluir selecionadas';
      }
      if (btnTentarLote) {
        btnTentarLote.disabled = qtd === 0;
        btnTentarLote.textContent = qtd ? `Tentar novamente (${qtd})` : 'Tentar novamente';
      }
      const chkTodos = $('#pd-chk-todos');
      if (chkTodos) {
        const elegiveis = (dadosAtivos || itensVisiveis()).filter((i) => i.pode_marcar_lote);
        chkTodos.disabled = elegiveis.length === 0;
        chkTodos.checked = elegiveis.length > 0 && elegiveis.every((i) => selecionados.has(chaveItem(i)));
      }
    }

    function fecharConfirmacao() {
      acaoPendente = null;
      const box = $('#pd-confirmacao');
      if (box) { box.hidden = true; box.innerHTML = ''; }
    }

    function pedirConfirmacao(tipo, itens, { ehNovaTentativa = false } = {}) {
      acaoPendente = { tipo, itens, ehNovaTentativa };
      const box = $('#pd-confirmacao');
      if (!box) return;
      const qtd = itens.length;
      if (tipo === 'excluir') {
        const blocos = Math.ceil(qtd / LIMITE_EXCLUIR_LOTE);
        const avisoLote = blocos > 1 ? ` Como há mais de ${LIMITE_EXCLUIR_LOTE} mensagens, o envio será dividido em ${blocos} lotes.` : '';
        const avisoPerda = ehNovaTentativa
          ? ' Atenção: esta é uma mensagem de cliente em nova tentativa de gravação e será perdida definitivamente.'
          : ' A exclusão é definitiva, não responde ao cliente e não envia nenhuma mensagem.';
        box.className = 'tlk-alerta tlk-alerta--perigo';
        box.innerHTML = `
          <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;">
            <span><strong>Confirmar exclusão de ${qtd} ${qtd === 1 ? 'mensagem' : 'mensagens'}?</strong>${esc(avisoPerda + avisoLote)}</span>
            <div style="display:flex;gap:8px;">
              <button class="btn btn-ghost btn-sm" type="button" id="pd-conf-cancelar">Cancelar</button>
              <button class="btn btn-perigo btn-sm" type="button" id="pd-conf-confirmar">Confirmar exclusão (${qtd})</button>
            </div>
          </div>`;
      } else {
        const blocos = Math.ceil(qtd / LIMITE_TENTAR_LOTE);
        const avisoLote = blocos > 1 ? ` O envio será dividido em ${blocos} lotes de até ${LIMITE_TENTAR_LOTE}.` : '';
        box.className = 'tlk-alerta tlk-alerta--aviso';
        box.innerHTML = `
          <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;">
            <span><strong>Tentar novamente para ${qtd} ${qtd === 1 ? 'mensagem' : 'mensagens'}?</strong> A pergunta será reenviada ao IA Command. O cliente pode já ter sido respondido por outro meio.${esc(avisoLote)}</span>
            <div style="display:flex;gap:8px;">
              <button class="btn btn-ghost btn-sm" type="button" id="pd-conf-cancelar">Cancelar</button>
              <button class="btn btn-primary btn-sm" type="button" id="pd-conf-confirmar">Confirmar envio (${qtd})</button>
            </div>
          </div>`;
      }
      box.hidden = false;
      $('#pd-conf-cancelar')?.addEventListener('click', fecharConfirmacao);
      $('#pd-conf-confirmar')?.addEventListener('click', executarAcaoConfirmada);
    }

    async function executarAcaoConfirmada() {
      if (!acaoPendente) return;
      const { tipo, itens } = acaoPendente;
      const btn = $('#pd-conf-confirmar');
      if (btn) btn.disabled = true;
      try {
        if (tipo === 'excluir') {
          let excluidos = 0; let ignorados = 0; let recusados = 0;
          for (let i = 0; i < itens.length; i += LIMITE_EXCLUIR_LOTE) {
            const r = await window.TalkApi.post('/recebimento/pendentes-decisao/excluir', {
              itens: itens.slice(i, i + LIMITE_EXCLUIR_LOTE),
            });
            excluidos += r.excluidos || 0;
            ignorados += r.ignorados || 0;
            recusados += r.recusados || 0;
          }
          const msg = `${excluidos} mensagem(ns) excluída(s)` + (ignorados ? `, ${ignorados} já tratada(s)` : '') + (recusados ? `, ${recusados} protegida(s)` : '') + '.';
          toast(msg, 'ok');
          selecionados.clear();
        } else {
          let tentados = 0;
          for (let i = 0; i < itens.length; i += LIMITE_TENTAR_LOTE) {
            const r = await window.TalkApi.post('/recebimento/pendentes-decisao/tentar-novamente', {
              itens: itens.slice(i, i + LIMITE_TENTAR_LOTE),
            });
            tentados += r.tentados || 0;
          }
          toast(`Nova consulta enviada para ${tentados} mensagem(ns).`, 'ok');
          selecionados.clear();
        }
        fecharConfirmacao();
        await carregar();
      } catch (err) {
        toast(err?.message || 'Não foi possível concluir a operação.', 'erro');
        if (btn) btn.disabled = false;
      }
    }

    function criarGrade() {
      if (tabela || !window.Tabulator) return;
      const elTabela = $('#pd-tabela');
      tabela = new window.Tabulator(elTabela, {
        data: [],
        layout: 'fitDataFill',
        movableColumns: true,
        placeholder: '',
        initialSort: [{ column: 'recebida_em', dir: 'asc' }],
        columns: [
          {
            title: '<input type="checkbox" id="pd-chk-todos" aria-label="Marcar todas as mensagens sem decisão">',
            field: '_sel',
            width: 44,
            hozAlign: 'center',
            headerSort: false,
            resizable: false,
            formatter: (cell) => {
              const d = cell.getRow().getData();
              if (!d.pode_marcar_lote) return '<span class="tlk-muted" title="Apenas mensagens Sem decisão podem ser marcadas em lote">—</span>';
              const k = chaveItem(d);
              const checked = selecionados.has(k) ? 'checked' : '';
              return `<input type="checkbox" class="pd-chk-item" data-chave="${esc(k)}" aria-label="Selecionar mensagem de ${esc(d.telefone_mascarado)}" ${checked}>`;
            },
          },
          { title: 'Canal', field: 'canal_nome', minWidth: 130, headerFilter: 'input' },
          { title: 'Telefone', field: 'telefone_mascarado', minWidth: 145, headerFilter: 'input' },
          {
            title: 'Situação', field: 'situacao', minWidth: 175, headerFilter: 'input',
            headerFilterFunc: (termo, valor) => (ROTULO_SITUACAO[valor] || String(valor || '')).toLowerCase().includes(String(termo || '').trim().toLowerCase()),
            formatter: (c) => {
              const v = c.getValue();
              return `<span class="${CLASSE_SITUACAO[v] || 'badge'}">${esc(ROTULO_SITUACAO[v] || v)}</span>`;
            },
          },
          {
            title: 'Tipo', field: 'tipo', minWidth: 95, headerFilter: 'input',
            headerFilterFunc: (termo, valor) => (ROTULO_TIPO[valor] || String(valor || '')).toLowerCase().includes(String(termo || '').trim().toLowerCase()),
            formatter: (c) => esc(ROTULO_TIPO[c.getValue()] || c.getValue()),
          },
          {
            title: 'Recebida em', field: 'recebida_em', minWidth: 150, headerFilter: 'input',
            headerFilterFunc: (termo, valor) => dataHora(valor).toLowerCase().includes(String(termo || '').trim().toLowerCase()),
            formatter: (c) => esc(dataHora(c.getValue())),
          },
          {
            title: 'Tempo parada', field: 'tempo_parada_ms', minWidth: 120, headerFilter: 'input',
            headerFilterFunc: (termo, valor) => formatarDuracao(valor).toLowerCase().includes(String(termo || '').trim().toLowerCase()),
            formatter: (c) => esc(formatarDuracao(c.getValue())),
          },
          { title: 'Tentativas', field: 'tentativas', width: 105, hozAlign: 'right', headerFilter: 'input' },
          {
            title: 'Última tentativa', field: 'ultima_tentativa_em', minWidth: 150, headerFilter: 'input',
            headerFilterFunc: (termo, valor) => (valor ? dataHora(valor) : '—').toLowerCase().includes(String(termo || '').trim().toLowerCase()),
            formatter: (c) => esc(c.getValue() ? dataHora(c.getValue()) : '—'),
          },
          {
            title: 'Ações',
            field: '_acoes',
            width: 96,
            hozAlign: 'left',
            headerSort: false,
            frozen: true,
            formatter: (cell) => {
              const d = cell.getRow().getData();
              const k = chaveItem(d);
              const btns = [];
              if (d.pode_tentar_novamente) {
                btns.push(`<button class="btn btn-ghost btn-sm tlk-btn-icone pd-acao-tentar" type="button" data-chave="${esc(k)}" title="Tentar novamente: reenvia a pergunta ao IA Command" aria-label="Tentar novamente mensagem de ${esc(d.telefone_mascarado)}">${window.TalkIcones?.svg?.('atualizar', 16) || '↻'}</button>`);
              }
              if (podeExcluir && d.pode_excluir_individual) {
                btns.push(`<button class="btn btn-ghost btn-sm tlk-btn-icone pd-acao-excluir" type="button" data-chave="${esc(k)}" style="color:var(--error);" title="Excluir mensagem pendente definitivamente" aria-label="Excluir mensagem de ${esc(d.telefone_mascarado)}">${window.TalkIcones?.svg?.('lixeira', 16) || '🗑'}</button>`);
              }
              return btns.length ? `<div class="tlk-acoes-linha">${btns.join('')}</div>` : '<span class="tlk-muted">—</span>';
            },
          },
        ],
      });

      tabela.on('dataFiltered', (_filters, rows) => {
        const dadosAtivos = rows.map((r) => r.getData());
        const chavesVisiveis = new Set(dadosAtivos.map((d) => chaveItem(d)));
        for (const k of [...selecionados.keys()]) {
          if (!chavesVisiveis.has(k)) selecionados.delete(k);
        }
        fecharConfirmacao();
        atualizarBotoesLote(dadosAtivos);
      });

      if (window.GridGroupPanel) {
        painelGrupo = window.GridGroupPanel.create({
          table: tabela,
          chipsEl: $('#pd-gp-chips'),
          dropzoneEl: $('#pd-dz'),
          statusEl: $('#pd-grupo-status'),
          fields: [
            { field: 'canal_nome', label: 'Canal' },
            { field: 'situacao', label: 'Situação' },
            { field: 'tipo', label: 'Tipo' },
          ],
        });
      }

      elTabela.addEventListener('change', (e) => {
        if (e.target.id === 'pd-chk-todos') {
          const marcar = e.target.checked;
          const elegiveis = itensVisiveis().filter((i) => i.pode_marcar_lote);
          for (const it of elegiveis) {
            const k = chaveItem(it);
            if (marcar) selecionados.set(k, { canal_id: it.canal_id, mensagem_id: it.mensagem_id });
            else selecionados.delete(k);
          }
          elTabela.querySelectorAll('.pd-chk-item').forEach((chk) => { chk.checked = marcar; });
          fecharConfirmacao();
          atualizarBotoesLote();
          return;
        }
        const chk = e.target.closest('.pd-chk-item');
        if (chk) {
          const k = chk.dataset.chave;
          const it = itensAtuais.find((x) => chaveItem(x) === k);
          if (!it || !it.pode_marcar_lote) { chk.checked = false; return; }
          if (chk.checked) selecionados.set(k, { canal_id: it.canal_id, mensagem_id: it.mensagem_id });
          else selecionados.delete(k);
          fecharConfirmacao();
          atualizarBotoesLote();
        }
      });

      elTabela.addEventListener('click', (e) => {
        const btnTentar = e.target.closest('.pd-acao-tentar');
        if (btnTentar) {
          const it = itensAtuais.find((x) => chaveItem(x) === btnTentar.dataset.chave);
          if (it) pedirConfirmacao('tentar', [{ canal_id: it.canal_id, mensagem_id: it.mensagem_id }]);
          return;
        }
        const btnExcluir = e.target.closest('.pd-acao-excluir');
        if (btnExcluir) {
          const it = itensAtuais.find((x) => chaveItem(x) === btnExcluir.dataset.chave);
          if (it) {
            pedirConfirmacao('excluir', [{ canal_id: it.canal_id, mensagem_id: it.mensagem_id }], {
              ehNovaTentativa: it.situacao === 'nova_tentativa',
            });
          }
        }
      });
    }

    async function carregarCanaisFiltro() {
      const sel = $('#pd-f-canal');
      if (!sel || sel.dataset.carregado) return;
      try {
        const resp = await window.TalkApi.get('/canais', { limite: 100 });
        const lista = resp?.itens || [];
        for (const c of lista) {
          const opt = document.createElement('option');
          opt.value = c.id;
          opt.textContent = c.nome;
          sel.appendChild(opt);
        }
        sel.dataset.carregado = '1';
      } catch (_) {}
    }

    async function carregar() {
      await carregarSessao();
      criarGrade();
      await carregarCanaisFiltro();
      fecharConfirmacao();
      const estadoEl = $('#pd-estado');
      const tabelaEl = $('#pd-tabela');
      estado(estadoEl, 'carregando', { titulo: 'Carregando mensagens sem decisão…' });
      estadoEl.hidden = false;
      tabelaEl.hidden = true;

      const params = {};
      const canal = $('#pd-f-canal')?.value;
      const sit = $('#pd-f-situacao')?.value;
      const de = $('#pd-f-de')?.value;
      const ate = $('#pd-f-ate')?.value;
      if (canal) params.canal_id = canal;
      if (sit) params.situacao = sit;
      if (de) params.de = new Date(`${de}T00:00:00`).toISOString();
      if (ate) params.ate = new Date(`${ate}T23:59:59.999`).toISOString();

      try {
        const resp = await window.TalkApi.get('/recebimento/pendentes-decisao', params);
        itensAtuais = resp?.itens || [];
        // Preserva apenas seleções que ainda existem e continuam elegíveis.
        const validas = new Map();
        for (const it of itensAtuais) {
          const k = chaveItem(it);
          if (it.pode_marcar_lote && selecionados.has(k)) validas.set(k, selecionados.get(k));
        }
        selecionados = validas;

        const cnt = $('#pd-contador');
        if (cnt) cnt.textContent = contagem(itensAtuais.length, resp?.total ?? itensAtuais.length, ['mensagem', 'mensagens']);
        const antigaEl = $('#pd-mais-antiga');
        if (antigaEl) {
          antigaEl.textContent = resp?.mais_antiga_em
            ? `Mais antiga: ${dataHora(resp.mais_antiga_em)}`
            : 'Nenhuma mensagem parada.';
        }

        if (!itensAtuais.length) {
          const temFiltro = Boolean(canal || sit || de || ate);
          estado(estadoEl, 'vazio', {
            titulo: temFiltro ? 'Nenhuma mensagem para este filtro' : 'Nenhuma mensagem sem decisão',
            texto: temFiltro
              ? 'Ajuste ou limpe os filtros acima para visualizar outras mensagens pendentes.'
              : 'Todas as mensagens recebidas já foram decididas ou gravadas.',
          });
          estadoEl.hidden = false;
          tabelaEl.hidden = true;
        } else {
          estadoEl.hidden = true;
          tabelaEl.hidden = false;
          tabela?.setData(itensAtuais);
        }
        atualizarBotoesLote();
      } catch (err) {
        estadoDoErro(estadoEl, err, carregar);
        estadoEl.hidden = false;
        tabelaEl.hidden = true;
      }
    }

    function ligarEventos() {
      if (iniciado) return;
      iniciado = true;
      $('#pd-btn-voltar')?.addEventListener('click', () => {
        if (typeof aoVoltar === 'function') aoVoltar();
      });
      $('#pd-btn-atualizar')?.addEventListener('click', carregar);
      $('#pd-filtros')?.addEventListener('change', carregar);
      $('#pd-btn-limpar-filtros')?.addEventListener('click', () => {
        if ($('#pd-f-canal')) $('#pd-f-canal').value = '';
        if ($('#pd-f-situacao')) $('#pd-f-situacao').value = '';
        if ($('#pd-f-de')) $('#pd-f-de').value = '';
        if ($('#pd-f-ate')) $('#pd-f-ate').value = '';
        carregar();
      });
      $('#pd-btn-agrupar')?.addEventListener('click', () => {
        const area = $('#pd-grupo-area');
        const btn = $('#pd-btn-agrupar');
        const aberto = !area.classList.contains('aberta');
        area.classList.toggle('aberta', aberto);
        btn.setAttribute('aria-expanded', String(aberto));
      });
      $('#pd-btn-excluir-lote')?.addEventListener('click', () => {
        if (selecionados.size) pedirConfirmacao('excluir', [...selecionados.values()]);
      });
      $('#pd-btn-tentar-lote')?.addEventListener('click', () => {
        if (selecionados.size) pedirConfirmacao('tentar', [...selecionados.values()]);
      });
      const btnTelaCheia = $('#pd-btn-tela-cheia');
      const gradeEl = $('#pd-grade');
      if (btnTelaCheia && gradeEl) {
        const alternar = (forcar) => {
          const ativo = typeof forcar === 'boolean' ? forcar : !gradeEl.classList.contains('tlk-tela-cheia');
          gradeEl.classList.toggle('tlk-tela-cheia', ativo);
          btnTelaCheia.setAttribute('aria-label', ativo ? 'Sair da tela cheia' : 'Tela cheia');
          btnTelaCheia.setAttribute('title', ativo ? 'Sair da tela cheia (Esc)' : 'Tela cheia: expandir a grade (Esc para voltar)');
          tabela?.redraw(true);
        };
        btnTelaCheia.addEventListener('click', () => alternar());
        document.addEventListener('keydown', (e) => {
          if (e.key === 'Escape' && gradeEl.classList.contains('tlk-tela-cheia')) alternar(false);
        });
        telaCheiaCtrl = alternar;
      }
    }

    return {
      abrir: async () => {
        ligarEventos();
        await carregar();
      },
      recarregar: carregar,
    };
  }

  return { montar };
})();
