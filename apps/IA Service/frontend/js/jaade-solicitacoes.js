(() => {
  'use strict';

  const $ = id => document.getElementById('jw-' + id);
  const helper = window.IaServiceGrade;
  const STORAGE_COLS = 'ia_service_jw_colunas_v1';

  const SITUACOES = {
    rascunho: 'Rascunho',
    confirmada: 'Aguardando triagem',
    cancelada: 'Cancelada',
    expirada: 'Expirada',
  };

  const COLUNAS_DEF = [
    { field: 'protocolo', title: 'Protocolo local', minWidth: 145, visivel: true, fixa: true },
    { field: 'data', title: 'Data e hora', minWidth: 155, visivel: true },
    { field: 'cliente', title: 'Cliente', minWidth: 160, visivel: true },
    { field: 'nome', title: 'Solicitante', minWidth: 150, visivel: true },
    { field: 'canal', title: 'Canal', minWidth: 110, visivel: true },
    { field: 'sistema', title: 'Sistema', minWidth: 125, visivel: true },
    { field: 'ambiente', title: 'Ambiente', minWidth: 120, visivel: true },
    { field: 'assunto', title: 'Assunto / resumo', minWidth: 230, visivel: true },
    { field: 'situacao', title: 'Situação', minWidth: 155, visivel: true },
    { field: 'responsavel', title: 'Responsável', minWidth: 125, visivel: false },
    { field: 'ultimaInteracao', title: 'Última interação', minWidth: 155, visivel: false },
    { field: 'integracaoSE', title: 'SoftExpert', minWidth: 130, visivel: true },
  ];

  const altura = 'max(320px, calc(100dvh - 340px))';
  let grade, sairTelaCheia, sequencia = 0, total = 0, empresaAtual = null, fonteAtual = null, marcados = [], marcarTodos = null, ocupado = false;

  function el(tag, texto, classe = '') {
    const n = document.createElement(tag);
    n.textContent = texto == null ? '' : String(texto);
    if (classe) n.className = classe;
    return n;
  }

  function formatarData(v) {
    if (!v) return '—';
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('pt-BR');
  }

  function lista(id, pares) {
    const cont = $(id);
    if (!cont) return;
    cont.replaceChildren(
      ...pares
        .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '')
        .map(([k, v]) => {
          const grupo = el('div', '');
          grupo.append(el('dt', k), el('dd', v));
          return grupo;
        })
    );
  }

  function contar() {
    if (!grade) {
      if ($('contagem')) $('contagem').textContent = '0 solicitações';
      return;
    }
    const n = grade.getDataCount('active');
    const sel = marcados.length ? ` · ${marcados.length} selecionada${marcados.length > 1 ? 's' : ''}` : '';
    $('contagem').textContent = (n === total ? n : `${n} de ${total}`) + (total === 1 ? ' solicitação' : ' solicitações') + sel;
  }

  function atualizarSelecao() {
    marcados = grade ? grade.getSelectedData() : [];
    const visiveis = grade ? grade.getData('active').length : 0;
    if (marcarTodos) {
      marcarTodos.checked = visiveis > 0 && marcados.length === visiveis;
      marcarTodos.indeterminate = marcados.length > 0 && marcados.length < visiveis;
    }
    const elegiveis = marcados.filter(r => r.estado === 'confirmada' && r.vinculada && !r.chamadoSoftExpert && !r.protocoloSE);
    const unicaPrevia = marcados.length === 1 && elegiveis.length === 1;
    if ($('previa-se')) $('previa-se').disabled = ocupado || !unicaPrevia;
    if ($('integrar-lote')) $('integrar-lote').disabled = ocupado || elegiveis.length === 0;
    contar();
  }

  function limparEstado({ manterErro = false } = {}) {
    total = 0;
    marcados = [];
    if (!manterErro) mostrarErro('');
    if ($('detalhe') && !$('detalhe').hidden) mostrar(null);
    if (grade) {
      grade.deselectRow?.();
      grade.clearData();
    }
    atualizarSelecao();
  }

  function lerColunasVisiveis() {
    try {
      const salvo = JSON.parse(localStorage.getItem(STORAGE_COLS) || 'null');
      if (salvo && typeof salvo === 'object') return salvo;
    } catch (_) {}
    const mapa = {};
    for (const c of COLUNAS_DEF) mapa[c.field] = c.visivel;
    return mapa;
  }

  function salvarColunasVisiveis(mapa) {
    try { localStorage.setItem(STORAGE_COLS, JSON.stringify(mapa)); } catch (_) {}
  }

  function montarPainelColunas() {
    const painel = $('colunas-painel');
    const btn = $('colunas-btn');
    if (!painel || !btn) return;

    const render = () => {
      const visiveis = lerColunasVisiveis();
      painel.replaceChildren();
      painel.append(el('div', 'Colunas visíveis', 'jw-colunas-painel-titulo'));

      for (const col of COLUNAS_DEF) {
        const label = document.createElement('label');
        label.className = 'jw-colunas-item';
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.checked = col.fixa ? true : visiveis[col.field] !== false;
        chk.disabled = Boolean(col.fixa);
        chk.onchange = () => {
          const atual = lerColunasVisiveis();
          atual[col.field] = chk.checked;
          salvarColunasVisiveis(atual);
          if (grade) {
            if (chk.checked) grade.showColumn(col.field);
            else grade.hideColumn(col.field);
            grade.redraw(true);
          }
        };
        label.append(chk, el('span', col.title));
        painel.append(label);
      }

      const rodape = el('div', '', 'jw-colunas-rodape');
      const resetBtn = el('button', 'Restaurar padrão', 'btn btn-ghost');
      resetBtn.type = 'button';
      resetBtn.onclick = () => {
        const padrao = {};
        for (const c of COLUNAS_DEF) padrao[c.field] = c.visivel;
        salvarColunasVisiveis(padrao);
        if (grade) {
          for (const c of COLUNAS_DEF) {
            if (padrao[c.field]) grade.showColumn(c.field);
            else grade.hideColumn(c.field);
          }
          grade.redraw(true);
        }
        render();
      };
      rodape.append(resetBtn);
      painel.append(rodape);
    };

    render();

    btn.onclick = (e) => {
      e.stopPropagation();
      const abrir = painel.hidden;
      painel.hidden = !abrir;
      btn.setAttribute('aria-expanded', String(abrir));
    };

    document.addEventListener('click', (e) => {
      if (!painel.hidden && !painel.contains(e.target) && e.target !== btn) {
        painel.hidden = true;
        btn.setAttribute('aria-expanded', 'false');
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !painel.hidden) {
        painel.hidden = true;
        btn.setAttribute('aria-expanded', 'false');
      }
    });
  }

  function mostrarErro(mensagem) {
    const box = $('status');
    if (!box) return;
    if (!mensagem) {
      box.hidden = true;
      box.replaceChildren();
      return;
    }
    box.hidden = false;
    const tentar = el('button', 'Tentar novamente', 'btn btn-ghost');
    tentar.type = 'button';
    tentar.onclick = () => carregar();
    box.replaceChildren(el('span', mensagem), tentar);
  }

  function criarBolhaChat({ autorTipo, autorNome, texto, em, versao, statusEntrega }) {
    const classeTipo = autorTipo === 'cliente'
      ? 'jw-msg-cliente'
      : autorTipo === 'atendente'
        ? 'jw-msg-atendente'
        : autorTipo === 'evento'
          ? 'jw-msg-evento'
          : 'jw-msg-ia';

    const item = el('section', '', `jw-msg ${classeTipo}`);
    const cab = el('div', '', 'jw-msg-cab');
    cab.append(el('strong', autorNome), el('span', formatarData(em)));

    const corpo = el('p', texto || '—', 'jw-msg-texto');
    const rodape = el('div', '', 'jw-msg-rodape');
    if (versao != null) rodape.append(el('span', `v${versao}`));

    if (statusEntrega) {
      const classeTag = statusEntrega === 'Entregue'
        ? 'entregue'
        : statusEntrega === 'Falha'
          ? 'falha'
          : '';
      rodape.append(el('span', statusEntrega, `jw-tag-entrega ${classeTag}`));
    }

    item.append(cab, corpo, rodape);
    return item;
  }

  function renderizarHistorico(r) {
    const cont = $('historico');
    const hist = Array.isArray(r.historico) ? r.historico : [];
    $('hist-contagem').textContent = hist.length === 1 ? '1 interação' : `${hist.length} interações`;

    if (hist.length === 0) {
      cont.replaceChildren(el('p', 'Nenhuma mensagem registrada nesta conversa até o momento.', 'jw-se-aviso'));
      return;
    }

    const blocos = [];
    for (const h of hist) {
      if (h.texto) {
        const autorTipo = h.autor === 'atendente'
          ? 'atendente'
          : h.autor === 'evento'
            ? 'evento'
            : 'cliente';
        const autorNome = autorTipo === 'atendente'
          ? (h.autorNome || 'Atendente')
          : autorTipo === 'evento'
            ? 'Evento do atendimento'
            : (r.nome || 'Cliente');
        blocos.push(criarBolhaChat({
          autorTipo,
          autorNome,
          texto: h.texto,
          em: h.em,
          versao: h.versao,
          statusEntrega: autorTipo === 'cliente' ? 'Recebida' : null,
        }));
      }

      if (h.resposta) {
        // Nunca apresentar mensagem como entregue sem confirmação explícita do backend
        const entregueConfirmada = h.entregue === true || h.statusEntrega === 'entregue';
        const falhaEntrega = h.statusEntrega === 'falha' || Boolean(h.erroEntrega);
        const statusEntrega = entregueConfirmada
          ? 'Entregue'
          : falhaEntrega
            ? 'Falha'
            : 'Resposta preparada';

        blocos.push(criarBolhaChat({
          autorTipo: 'ia',
          autorNome: 'Jaade IA',
          texto: h.resposta,
          em: h.respostaEm || h.em,
          versao: h.versao,
          statusEntrega,
        }));
      }
    }
    cont.replaceChildren(...blocos);
  }

  const estadosSE = {fila:'Na fila',abrindo:'Em integração',revisar:'Revisar integração',manual:'Abertura manual'};
  function mostrar(r) {
    sairTelaCheia?.();
    $('lista').hidden = !!r;
    $('detalhe').hidden = !r;
    if (!r) {
      grade?.redraw(true);
      return;
    }

    const dados = r.dados || {};
    const sol = r.solicitante || {};
    const fonteLabel = $('fonte')?.selectedOptions?.[0]?.textContent || '—';

    const canalTexto = r.canal || (r.origem === 'whatsapp' ? 'WhatsApp' : r.origem) || '—';

    // Cabeçalho
    $('protocolo').textContent = r.protocolo || '—';
    $('situacao').replaceChildren(el('span', SITUACOES[r.estado] || r.estado || '—', `jw-selo ${r.estado || ''}`));
    $('det-cliente').textContent = `Cliente: ${r.cliente || sol.cddepartment || 'Não informado'}`;
    $('det-data').textContent = r.atualizado
      ? `Atualizado em: ${formatarData(r.atualizado)}`
      : (r.criado ? `Criado em: ${formatarData(r.criado)}` : 'Data não informada');
    $('det-canal').textContent = `Canal: ${canalTexto}`;

    // Informações da solicitação
    const estadoResumo = {
      confirmada: ['Resumo confirmado pelo cliente', 'confirmada'],
      rascunho: ['Aguardando confirmação', 'rascunho'],
      cancelada: ['Atendimento cancelado', 'cancelada'],
      expirada: ['Prazo expirado', 'expirada'],
    };
    const [resumoTexto, resumoClasse] = estadoResumo[r.estado] || ['Situação não informada', ''];
    $('resumo-badge').textContent = resumoTexto;
    $('resumo-badge').className = `jw-selo ${resumoClasse}`.trim();
    $('titulo').textContent = [r.sistema || dados.sistema, r.ambiente || dados.ambiente].filter(Boolean).join(' · ') || 'Relato da solicitação';
    $('relato').textContent = dados.relato || 'Aguardando descrição do problema pelo cliente.';

    lista('info', [
      ['Sistema', r.sistema || dados.sistema],
      ['Ambiente', r.ambiente || dados.ambiente],
      ['Módulo', dados.modulo],
      ['Urgência', dados.urgencia],
      ['Chamado mencionado', dados.chamadoRelacionado],
      ['Versão do rascunho', r.versao != null ? `v${r.versao}` : null],
    ]);

    // Identificação (usar apenas fato explícito do backend; nunca deduzir validação de id/cddepartment)
    const statusVal = r.situacaoValidacao ?? sol.situacaoValidacao;
    let valTexto = 'Não informada';
    let valClasse = '';
    if (statusVal === 'validada' || sol.validado === true) {
      valTexto = 'Validada';
      valClasse = 'verificada';
    } else if (statusVal === 'pendente' || sol.validado === false) {
      valTexto = 'Pendente';
      valClasse = 'rascunho';
    } else if (typeof statusVal === 'string' && statusVal.trim()) {
      valTexto = statusVal.trim();
    }
    $('validacao-selo').textContent = valTexto;
    $('validacao-selo').className = `jw-selo ${valClasse}`.trim();

    lista('pessoa', [
      ['Empresa / Cliente', r.cliente || sol.cddepartment],
      ['Solicitante', r.nome || sol.nome],
      ['Contato autorizado', sol.telefoneMascarado || sol.emailMascarado],
      ['Código do cliente', sol.cddepartment],
      ['Matrícula', sol.iduser],
      ['CDUSER', sol.id],
      ['MATRILOGADO', r.previaAbertura?.MATRILOGADO],
      ['CDUSAT', r.previaAbertura?.CDUSAT],
    ]);

    // Histórico em formato conversa
    renderizarHistorico(r);

    const seNumero = r.chamadoSoftExpert || r.protocoloSE || null;
    $('se-selo').textContent = seNumero ? `SE #${seNumero}` : 'Registro local';
    $('se-selo').className = `jw-selo ${seNumero ? 'confirmada' : 'rascunho'}`;
    $('orientacao').textContent = ({
      confirmada: seNumero ? 'Chamado aberto no SoftExpert.' : !r.vinculada ? 'Registro anterior à integração. Confira o vínculo do solicitante.' : estadosSE[r.integracao],
      cancelada: 'Atendimento cancelado pelo cliente. Mantido apenas para histórico local.',
      expirada: 'O prazo de confirmação expirou antes da conclusão.',
      rascunho: 'Rascunho em andamento, aguardando confirmação do cliente.',
    }[r.estado] || 'Registro local para acompanhamento.');

    lista('registro', [
      ['Protocolo oficial SE', seNumero || 'Ainda não integrado'],
      ['Aviso no WhatsApp', ({pendente:'Envio pendente',enfileirado:'Aceito pelo IA Talk',revisar:'Revisar atendimento'})[r.aviso] || '—'],
      ['Início', formatarData(r.criado)],
      ['Última atualização', formatarData(r.atualizado)],
      ['Fonte', fonteLabel],
      ['Canal', canalTexto],
      ['Conversa', r.conversa],
    ]);

    const btn = $('btn-integrar-se');
    const btnPrevia = $('btn-previa-se');
    btn.disabled = r.estado !== 'confirmada' || !r.vinculada || !!(seNumero && r.aviso !== 'pendente');
    btn.textContent = seNumero ? 'Reenviar aviso' : r.integracao === 'abrindo' ? 'Conferir SE' : 'Integrar SE';
    if (btnPrevia) btnPrevia.disabled = r.estado !== 'confirmada' || !r.vinculada || !!seNumero;
    const ticket = sequencia, fonte = fonteAtual, empresa = empresaAtual;
    const vigente = () => ticket === sequencia && window._iahubEmpresa?.id === empresa && $('fonte').value === fonte;
    if (btnPrevia) {
      btnPrevia.onclick = () => {
        if (vigente() && !btnPrevia.disabled) abrirPreviaModal(r, { recarregarDetalhe: true });
      };
    }
    btn.onclick = async () => {
      if (!vigente() || btn.disabled) return;
      if (!seNumero) return abrirPreviaModal(r, { recarregarDetalhe: true });
      btn.disabled = true;
      const url = '/api/ia-service/base-historica/radar-email/' + encodeURIComponent(fonte) + '/solicitacoes-whatsapp/' + r.id + '/chamado?empresa_id=' + encodeURIComponent(empresa);
      try {
        if (!window.confirm('Tentar enviar o aviso do chamado ' + seNumero + '?')) return;
        btn.textContent = 'Processando…';
        const resp = await fetch(url, {
          cache: 'no-store',
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmar: true }),
        });
        const dados = await resp.json().catch(() => null);
        if (!resp.ok || !dados) throw new Error(dados?.error || 'Não foi possível confirmar a operação. Atualize a tela.');
        if (vigente()) await carregar(r.id);
      } catch (err) { if (vigente()) mostrarErro(err.message); }
      finally { if (vigente()) { btn.disabled = false; btn.textContent = seNumero ? 'Reenviar aviso' : 'Integrar SE'; } }
    };
    $('protocolo').focus();
  }

  function fecharPreviaModal() {
    if ($('previa-modal')) $('previa-modal').hidden = true;
  }

  async function chamarChamadoSE(id, op) {
    const empresa = window._iahubEmpresa?.id;
    const fonte = $('fonte')?.value;
    const url = `/api/ia-service/base-historica/radar-email/${encodeURIComponent(fonte)}/solicitacoes-whatsapp/${id}/chamado?empresa_id=${encodeURIComponent(empresa)}`;
    const resp = await fetch(url, { cache: 'no-store', ...op });
    const dados = await resp.json().catch(() => null);
    if (!resp.ok || !dados) throw new Error(dados?.error || 'Não foi possível consultar a prévia do chamado.');
    return dados;
  }

  async function abrirPreviaModal(r, { recarregarDetalhe = false } = {}) {
    if (!r || ocupado) return;
    ocupado = true;
    atualizarSelecao();
    mostrarErro('');
    try {
      const p = await chamarChamadoSE(r.id);
      $('previa-titulo').textContent = `Prévia do chamado · ${r.protocolo || 'JA'}`;
      $('jw-previa-sub') && ($('jw-previa-sub').textContent = '');
      $('previa-sub').textContent = 'Prévia local. Nenhum chamado foi enviado ao SoftExpert ainda.';
      lista('previa-dados', [
        ['Cliente SE', p.cliente || r.cliente],
        ['Código SE', p.codigoCliente],
        ['Solicitante', p.solicitante || r.nome],
        ['E-mail do solicitante', p.email],
        ['CDUSER / IDUSER', [p.cduser, p.iduser].filter(Boolean).join(' · ')],
        ['Produto', p.produto],
        ['Ambiente', p.ambiente || r.ambiente],
        ['Serviço', p.servico],
        ['Módulo', p.modulo],
        ['Coordenador / Área', p.coordenador],
        ['Título do chamado', p.titulo],
        ['Anexo gerado', p.arquivo],
      ]);
      $('previa-desc').textContent = p.descricao || r.assunto || '—';
      $('previa-confirmar').disabled = false;
      $('previa-confirmar').textContent = 'Abrir chamado no SE';
      $('previa-confirmar').onclick = async () => {
        $('previa-confirmar').disabled = true;
        $('previa-confirmar').textContent = 'Abrindo…';
        try {
          await chamarChamadoSE(r.id, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ confirmar: true, assinatura: p.assinatura }),
          });
          fecharPreviaModal();
          await carregar(recarregarDetalhe ? r.id : undefined);
        } catch (err) {
          mostrarErro(err.message);
          $('previa-confirmar').disabled = false;
          $('previa-confirmar').textContent = 'Abrir chamado no SE';
        }
      };
      $('previa-modal').hidden = false;
    } catch (err) {
      mostrarErro(err.message);
    } finally {
      ocupado = false;
      atualizarSelecao();
    }
  }

  async function integrarSelecionados() {
    const elegiveis = marcados.filter(r => r.estado === 'confirmada' && r.vinculada && !r.chamadoSoftExpert && !r.protocoloSE);
    if (ocupado || !elegiveis.length) return;
    const ignorados = marcados.length - elegiveis.length;
    const qtd = elegiveis.length === 1 ? '1 solicitação' : `${elegiveis.length} solicitações`;
    if (!window.confirm(
      `Abrir chamado no SoftExpert para ${qtd}?\n\nUm chamado por solicitação confirmada, com envio automático do protocolo ao cliente no WhatsApp.${ignorados ? `\n\n${ignorados} solicitação(ões) não elegível(is) ficam de fora.` : ''}`
    )) return;

    ocupado = true;
    atualizarSelecao();
    const resumo = [];
    for (const [i, r] of elegiveis.entries()) {
      const box = $('status');
      if (box) {
        box.hidden = false;
        box.replaceChildren(el('span', `Integrando ${i + 1} de ${elegiveis.length} (${r.protocolo})…`));
      }
      try {
        const p = await chamarChamadoSE(r.id);
        await chamarChamadoSE(r.id, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmar: true, assinatura: p.assinatura }),
        });
        resumo.push(`${r.protocolo}: integrado ao SE`);
      } catch (err) {
        resumo.push(`${r.protocolo}: ${err.message}`);
      }
    }
    ocupado = false;
    await carregar();
    const box = $('status');
    if (box) {
      box.hidden = false;
      box.replaceChildren(el('span', resumo.join(' | ')));
    }
  }

  async function carregar(id) {
    const ticket = ++sequencia;
    const empresa = window._iahubEmpresa?.id || null;
    const fonte = $('fonte')?.value || null;
    const mudouContexto = empresa !== empresaAtual || fonte !== fonteAtual;
    empresaAtual = empresa;
    fonteAtual = fonte;

    if (!id || mudouContexto) limparEstado();

    const atual = () => ticket === sequencia && (window._iahubEmpresa?.id || null) === empresa && ($('fonte')?.value || null) === fonte;

    $('atualizar').disabled = true;
    mostrarErro('');

    try {
      if (!empresa || !fonte) throw new Error('Selecione uma fonte disponível para consulta.');

      const base = `/api/ia-service/base-historica/radar-email/${encodeURIComponent(fonte)}/solicitacoes-whatsapp`;
      const linhas = [];
      let lote;

      do {
        const url = `${base}${id ? `/${id}` : ''}?empresa_id=${encodeURIComponent(empresa)}${linhas.length ? `&antes=${linhas.at(-1).id}` : ''}`;
        const resposta = await fetch(url, { cache: 'no-store' });
        if (!resposta.ok) throw new Error('Não foi possível consultar as solicitações. Confira a sessão e a fonte.');
        lote = await resposta.json();
        if (!atual()) return;
        if (id) return mostrar(lote);
        if (!Array.isArray(lote)) throw new Error('Resposta inesperada do serviço.');
        linhas.push(...lote);
      } while (lote.length === 200);

      total = linhas.length;
      await grade.replaceData(linhas.map(r => ({
        ...r,
        protocolo: r.protocolo || '—',
        situacao: SITUACOES[r.estado] || r.estado || '—',
        data: formatarData(r.atualizado),
        canal: r.canal || (r.origem === 'whatsapp' ? 'WhatsApp' : r.origem) || '—',
        responsavel: r.responsavel || '—',
        ultimaInteracao: r.ultimaInteracao ? formatarData(r.ultimaInteracao) : '—',
        integracaoSE: r.chamadoSoftExpert || r.protocoloSE || (r.estado==='confirmada' && estadosSE[r.integracao]) || 'Registro local',
      })));
      contar();
    } catch (e) {
      if (atual()) {
        if (!id) limparEstado({ manterErro: true });
        mostrarErro(e.message || 'Falha ao carregar solicitações.');
      }
    } finally {
      if (ticket === sequencia) $('atualizar').disabled = false;
    }
  }

  function abrir() {
    const origem = document.getElementById('jade-fonte');
    if (origem && $('fonte')) {
      $('fonte').replaceChildren(...[...origem.options].map(op => op.cloneNode(true)));
      $('fonte').value = origem.value;
    }
    limparEstado();
    if (grade) return carregar();

    montarPainelColunas();
    const visiveis = lerColunasVisiveis();

    sairTelaCheia = helper.telaCheia($('cartao'), $('expandir'), ativa => grade.setHeight(ativa ? '100%' : altura));

    grade = new Tabulator('#jw-grade', {
      selectableRows: true,
      selectableRowsPersistence: false,
      rowFormatter: row => {
        const caixa = row.getElement().querySelector('.radar-marcar input');
        if (caixa) caixa.setAttribute('aria-label', 'Selecionar solicitação ' + (row.getData().protocolo || row.getData().id));
      },
      layout: 'fitDataStretch',
      height: altura,
      placeholder: 'Nenhuma solicitação nesta fonte.',
      groupHeader: (v, n) => el('span', `${v || 'Sem valor'} · ${n}`).outerHTML,
      columns: [
        {
          title: '',
          width: 46,
          minWidth: 46,
          frozen: true,
          headerSort: false,
          hozAlign: 'center',
          headerHozAlign: 'center',
          cssClass: 'radar-marcar',
          formatter: 'rowSelection',
          titleFormatter: () => {
            const caixa = document.createElement('input');
            marcarTodos = caixa;
            caixa.type = 'checkbox';
            caixa.title = 'Selecionar todas as solicitações da lista filtrada';
            caixa.setAttribute('aria-label', caixa.title);
            caixa.onchange = () => (caixa.checked ? grade.selectRow('active') : grade.deselectRow());
            return caixa;
          },
        },
        ...COLUNAS_DEF.map(col => ({
          field: col.field,
          title: col.title,
          minWidth: col.minWidth,
          visible: col.fixa ? true : visiveis[col.field] !== false,
          headerFilter: 'input',
          headerFilterPlaceholder: 'Filtrar…',
          titleFormatter: () => {
            const t = el('span', col.title);
            helper.campoArrastavel(t, col.field);
            return t;
          },
          sorter: col.field === 'data'
            ? (_a, _b, a, b) => (a.getData().atualizado || 0) - (b.getData().atualizado || 0)
            : col.field === 'ultimaInteracao'
              ? (_a, _b, a, b) => (a.getData().ultimaInteracao || 0) - (b.getData().ultimaInteracao || 0)
              : 'string',
          formatter: col.field === 'situacao'
            ? c => el('span', c.getValue(), `jw-selo ${c.getRow().getData().estado || ''}`)
            : 'plaintext',
        })),
        {
          title: 'Ações',
          frozen: true,
          width: 74,
          headerSort: false,
          formatter: c => {
            const r = c.getRow().getData();
            const btn = helper.botaoAcao({ icone: 'fila', dica: `Ver solicitação ${r.protocolo || r.id}` });
            btn.onclick = (e) => {
              e.stopPropagation();
              carregar(r.id);
            };
            return btn;
          },
        },
      ],
    });

    grade.on('tableBuilt', () => {
      helper.painel({
        grade: $('cartao'),
        barra: $('barra'),
        campos: COLUNAS_DEF.map(c => [c.field, c.title]),
        aplicar: grupos => grade.setGroupBy(grupos.length ? grupos : false),
      });
      carregar();
    });

    grade.on('rowSelectionChanged', atualizarSelecao);
    grade.on('rowClick', (e, row) => {
      if (e?.target?.closest?.('.radar-marcar, input[type="checkbox"]')) return;
      carregar(row.getData().id);
    });
    grade.on('dataFiltered', () => {
      grade.deselectRow();
      queueMicrotask(atualizarSelecao);
    });
  }

  if ($('previa-se')) $('previa-se').onclick = () => {
    if (marcados.length === 1) abrirPreviaModal(marcados[0]);
  };
  if ($('integrar-lote')) $('integrar-lote').onclick = () => integrarSelecionados();
  if ($('previa-fechar')) $('previa-fechar').onclick = fecharPreviaModal;
  if ($('previa-cancelar')) $('previa-cancelar').onclick = fecharPreviaModal;
  if ($('previa-modal')) $('previa-modal').onclick = (e) => {
    if (e.target === $('previa-modal')) fecharPreviaModal();
  };

  $('voltar').onclick = () => {
    sequencia++;
    mostrar(null);
  };
  $('atualizar').onclick = $('fonte').onchange = () => carregar();

  window.solicitacoesJaade = {
    abrir,
    fechar() {
      sequencia++;
      sairTelaCheia?.();
    },
  };
})();
