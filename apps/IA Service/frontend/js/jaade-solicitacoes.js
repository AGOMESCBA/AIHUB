(() => {
  'use strict';

  const $ = id => document.getElementById('jw-' + id);
  const helper = window.IaServiceGrade;
  const STORAGE_COLS = 'ia_service_jw_colunas_v2';

  const SITUACOES = {
    rascunho: 'Rascunho',
    confirmada: 'Aguardando triagem',
    cancelada: 'Cancelada',
    expirada: 'Expirada',
  };
  const temChamadoSE = r => !!(r?.chamadoSoftExpert || r?.protocoloSE || r?.integracao === 'aberta');
  const situacaoTexto = r => temChamadoSE(r) ? 'Chamado aberto' : (SITUACOES[r?.estado] || r?.estado || '—');
  const situacaoClasse = r => temChamadoSE(r) ? 'aberta' : (r?.estado || '');

  const COLUNAS_DEF = [
    { field: 'protocolo', title: 'Protocolo', minWidth: 105, visivel: true, fixa: true },
    { field: 'data', title: 'Recebido em', minWidth: 125, visivel: true },
    { field: 'cliente', title: 'Cliente SE', minWidth: 120, visivel: true },
    { field: 'nome', title: 'Solicitante', minWidth: 115, visivel: true },
    { field: 'canal', title: 'Canal', minWidth: 85, visivel: false },
    { field: 'sistema', title: 'Sistema', minWidth: 105, visivel: true },
    { field: 'ambiente', title: 'Ambiente', minWidth: 90, visivel: true },
    { field: 'assunto', title: 'Assunto / resumo', minWidth: 165, visivel: true },
    { field: 'situacao', title: 'Situação', minWidth: 120, visivel: true },
    { field: 'responsavel', title: 'Responsável', minWidth: 110, visivel: false },
    { field: 'ultimaInteracao', title: 'Última interação', minWidth: 125, visivel: false },
    { field: 'integracaoSE', title: 'Chamado SE', minWidth: 115, visivel: true },
    { field: 'retornoWhatsapp', title: 'Retorno WhatsApp', minWidth: 130, visivel: true },
  ];

  const ROTULOS_ENTREGA = {
    entregue: 'Entregue',
    lida: 'Lida',
    enviada: 'Enviada',
    enfileirado: 'Na fila do Talk',
    aceita: 'Aceito pelo Talk',
    pendente: 'Envio pendente',
    revisar: 'Revisar envio',
    falhou: 'Falha no envio',
    recusada: 'Recusada',
    sem_telefone: 'Sem telefone no SE',
    mesmo_consultor: 'Mesmo número do consultor',
  };
  function formatarRetornoWhatsapp(r) {
    if (!temChamadoSE(r)) return '—';
    const st = r?.avisoClienteStatus;
    if (st && ROTULOS_ENTREGA[st]) return ROTULOS_ENTREGA[st];
    if (st) return st;
    return ({ pendente: 'Envio pendente', enfileirado: 'Na fila do Talk', revisar: 'Revisar envio' })[r?.aviso] || '—';
  }

  // Situação própria do anexo (D-3): o chamado abre mesmo sem o arquivo.
  const ROTULOS_ANEXO = { pendente: 'Anexo pendente', enviando: 'Enviando anexo', enviado: 'Anexo no chamado', falhou: 'Anexo não incluído' };
  const rotuloAnexo = r => ROTULOS_ANEXO[r?.anexoStatus] || null;
  const podeReenviarAnexo = r => !!((r?.chamadoSoftExpert || r?.protocoloSE) && ['pendente', 'falhou'].includes(r?.anexoStatus));

  const altura = 'max(320px, calc(100dvh - 174px))';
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
    const reenfileiraveis = elegiveis.filter(r => r.integracao === 'revisar' || r.integracao === 'manual');
    const unicaPrevia = marcados.length === 1 && elegiveis.length === 1;
    if ($('previa-se')) $('previa-se').disabled = ocupado || !unicaPrevia;
    if ($('integrar-lote')) $('integrar-lote').disabled = ocupado || elegiveis.length === 0;
    if ($('reenviar-fila')) $('reenviar-fila').disabled = ocupado || reenfileiraveis.length === 0;
    if ($('excluir-lote')) $('excluir-lote').disabled = ocupado || marcados.length === 0;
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
    box.classList.remove('sucesso');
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
    if (Array.isArray(r.anexos) && r.anexos.length && fonteAtual && empresaAtual) {
      const box = document.createElement('div');
      box.style.cssText = 'margin-top:10px;padding:10px 12px;border:1px solid var(--border,#e5e7eb);border-radius:8px;background:var(--surface-2,#f8fafc)';
      const tit = document.createElement('div');
      tit.style.cssText = 'font-weight:600;font-size:13px;margin-bottom:6px';
      tit.textContent = `Anexos recebidos (${r.anexos.length})`;
      box.append(tit);
      for (const ax of r.anexos) {
        const linha = document.createElement('div');
        linha.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 0;font-size:13px';
        const nomeEl = document.createElement('span');
        nomeEl.textContent = ax.nome || ax.id;
        const link = document.createElement('a');
        link.href = `/api/ia-service/base-historica/radar-email/${encodeURIComponent(fonteAtual)}/solicitacoes-whatsapp/${r.id}/anexos/${encodeURIComponent(ax.id)}?empresa_id=${encodeURIComponent(empresaAtual)}`;
        link.target = '_blank';
        link.rel = 'noopener';
        link.className = 'btn btn-ghost';
        link.style.cssText = 'padding:3px 10px;font-size:12px;text-decoration:none';
        link.textContent = 'Baixar / Abrir';
        linha.append(nomeEl, link);
        box.append(linha);
      }
      if (rotuloAnexo(r)) {
        const sit = document.createElement('div');
        sit.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px;font-size:13px';
        const txt = document.createElement('span');
        txt.textContent = rotuloAnexo(r) + (r.anexoErro && r.anexoStatus !== 'enviado' ? ` · ${r.anexoErro}` : '');
        if (r.anexoStatus === 'falhou') txt.style.color = 'var(--warning-text)';
        sit.append(txt);
        if (podeReenviarAnexo(r)) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'btn btn-ghost';
          b.id = 'btn-reenviar-anexo';
          b.style.cssText = 'padding:3px 10px;font-size:12px';
          b.textContent = 'Reenviar anexo';
          const fonte = fonteAtual, empresa = empresaAtual, ticket = sequencia;
          b.onclick = async () => {
            if (b.disabled || !window.confirm('Enviar de novo o anexo para o chamado ' + (r.chamadoSoftExpert || r.protocoloSE) + '?')) return;
            b.disabled = true;
            b.textContent = 'Enviando…';
            try {
              const resp = await fetch('/api/ia-service/base-historica/radar-email/' + encodeURIComponent(fonte) + '/solicitacoes-whatsapp/' + r.id + '/reenviar-anexo?empresa_id=' + encodeURIComponent(empresa),
                { cache: 'no-store', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
              const dados = await resp.json().catch(() => null);
              if (!resp.ok || !dados) throw new Error(dados?.error || 'Não foi possível reenviar o anexo.');
              if (ticket === sequencia) await carregar(r.id);
            } catch (err) { if (ticket === sequencia) mostrarErro(err.message); }
            finally { b.disabled = false; b.textContent = 'Reenviar anexo'; }
          };
          sit.append(b);
        }
        box.append(sit);
      }
      blocos.push(box);
    }
    cont.replaceChildren(...blocos);
  }

  const estadosSE = {fila:'Na fila',abrindo:'Em integração',revisar:'Revisar integração',manual:'Abertura manual'};
  function mostrar(r, { aba = 'detalhes' } = {}) {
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
    const seNumeroCab = r.chamadoSoftExpert || r.protocoloSE;
    const seBadge = $('chamado-se');
    if (seBadge) {
      seBadge.hidden = !seNumeroCab;
      seBadge.textContent = seNumeroCab ? `Chamado SE #${seNumeroCab}` : '';
    }
    $('situacao').replaceChildren(el('span', situacaoTexto(r), `jw-selo ${situacaoClasse(r)}`));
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
      ['Aviso ao cliente', formatarRetornoWhatsapp(r)],
      ['Aviso cliente em', r.avisoClienteEm ? formatarData(r.avisoClienteEm) : null],
      ['Aviso ao consultor', r.avisoConsultorStatus ? (ROTULOS_ENTREGA[r.avisoConsultorStatus] || r.avisoConsultorStatus) : null],
      ['Aviso consultor em', r.avisoConsultorEm ? formatarData(r.avisoConsultorEm) : null],
      ['Consultor (emergencial)', r.consultorNome || null],
      ['Aviso no WhatsApp', ({pendente:'Envio pendente',enfileirado:'Aceito pelo IA Talk',revisar:'Revisar atendimento'})[r.aviso] || '—'],
      ['Anexo', rotuloAnexo(r) ? `${rotuloAnexo(r)}${r.anexoTentativas ? ` (${r.anexoTentativas} tentativa${r.anexoTentativas > 1 ? 's' : ''})` : ''}` : null],
      ['Motivo do anexo', ['pendente', 'falhou'].includes(r.anexoStatus) ? r.anexoErro : null],
      // Sem espera (23/12): o job tenta o anexo em toda execução; o campo guarda a última tentativa.
      ['Última tentativa do anexo', ['pendente', 'falhou'].includes(r.anexoStatus) && r.anexoProximaEm ? formatarData(r.anexoProximaEm) : null],
      ['Motivo da revisão', !seNumero && r.integracao === 'revisar' ? r.erro : null],
      ['Início', formatarData(r.criado)],
      ['Última atualização', formatarData(r.atualizado)],
      ['Fonte', fonteLabel],
      ['Canal', canalTexto],
      ['Conversa', r.conversa],
    ]);

    const btn = $('btn-integrar-se');
    const btnPrevia = $('btn-previa-se');
    const rotulo = (b, t) => { const s = b?.querySelector('.btn-rotulo'); if (s) s.textContent = t; else if (b) b.textContent = t; };
    btn.disabled = r.estado !== 'confirmada' || !r.vinculada || !!(seNumero && r.aviso !== 'pendente');
    rotulo(btn, seNumero ? 'Reenviar aviso' : r.integracao === 'abrindo' ? 'Conferir SE' : 'Integrar SE');
    if (btnPrevia) btnPrevia.disabled = r.estado !== 'confirmada' || !r.vinculada || !!seNumero;
    const ticket = sequencia, fonte = fonteAtual, empresa = empresaAtual;
    const vigente = () => ticket === sequencia && window._iahubEmpresa?.id === empresa && $('fonte').value === fonte;
    if (btnPrevia) {
      btnPrevia.onclick = () => {
        if (vigente() && !btnPrevia.disabled) abrirPreviaInline(r);
      };
    }
    if ($('aba-detalhes')) {
      $('aba-detalhes').onclick = () => alternarAbaDetalhe('detalhes', r);
    }
    if ($('aba-previa')) {
      $('aba-previa').onclick = () => abrirPreviaInline(r);
    }
    btn.onclick = async () => {
      if (!vigente() || btn.disabled) return;
      if (!seNumero) return abrirPreviaInline(r);
      btn.disabled = true;
      const url = '/api/ia-service/base-historica/radar-email/' + encodeURIComponent(fonte) + '/solicitacoes-whatsapp/' + r.id + '/chamado?empresa_id=' + encodeURIComponent(empresa);
      try {
        if (!window.confirm('Tentar enviar o aviso do chamado ' + seNumero + '?')) return;
        rotulo(btn, 'Processando…');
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
      finally { if (vigente()) { btn.disabled = false; rotulo(btn, seNumero ? 'Reenviar aviso' : 'Integrar SE'); } }
    };
    if (aba === 'previa') abrirPreviaInline(r);
    else alternarAbaDetalhe('detalhes', r);
    $('protocolo').focus();
  }

  function alternarAbaDetalhe(aba) {
    const ehPrevia = aba === 'previa';
    if ($('painel-detalhes')) $('painel-detalhes').hidden = ehPrevia;
    if ($('painel-previa')) $('painel-previa').hidden = !ehPrevia;
    if ($('aba-detalhes')) {
      $('aba-detalhes').classList.toggle('ativo', !ehPrevia);
      $('aba-detalhes').setAttribute('aria-selected', String(!ehPrevia));
    }
    if ($('aba-previa')) {
      $('aba-previa').classList.toggle('ativo', ehPrevia);
      $('aba-previa').setAttribute('aria-selected', String(ehPrevia));
    }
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

  async function abrirPreviaInline(r) {
    if (!r || ocupado) return;
    alternarAbaDetalhe('previa');
    $('previa-titulo').textContent = `Prévia do chamado · ${r.protocolo || 'JA'}`;
    $('previa-sub').textContent = 'Carregando prévia do chamado…';
    $('previa-dados').replaceChildren();
    $('previa-desc').textContent = '';
    $('previa-confirmar').disabled = true;

    ocupado = true;
    atualizarSelecao();
    mostrarErro('');
    try {
      const p = await chamarChamadoSE(r.id);
      $('previa-sub').textContent = p.bloqueio || 'Prévia local. Nenhum chamado foi enviado ao SoftExpert ainda.';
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
        ['Anexos', p.arquivo],
        ['Título do chamado', p.titulo],
      ]);
      const tituloItem = [...($('previa-dados')?.children || [])].find(el => el.querySelector('dt')?.textContent === 'Título do chamado');
      if (tituloItem) tituloItem.style.gridColumn = '1 / -1';
      const descTexto = String(p.descricao || r.assunto || '—');
      const descEsc = descTexto.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      $('previa-desc').innerHTML = descEsc.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      const btnConf = $('previa-confirmar');
      const rotConf = t => { const s = btnConf?.querySelector('.btn-rotulo'); if (s) s.textContent = t; else if (btnConf) btnConf.textContent = t; };
      btnConf.disabled = p.pode === false;
      rotConf(p.pode === false ? 'Abertura desativada' : 'Abrir chamado no SE');
      btnConf.onclick = async () => {
        btnConf.disabled = true;
        rotConf('Abrindo…');
        try {
          await chamarChamadoSE(r.id, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ confirmar: true, assinatura: p.assinatura }),
          });
          await carregar(r.id);
        } catch (err) {
          mostrarErro(err.message);
          btnConf.disabled = false;
          rotConf('Abrir chamado no SE');
        }
      };
    } catch (err) {
      $('previa-sub').textContent = err.message;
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
    let falhou = false;
    for (const [i, r] of elegiveis.entries()) {
      const box = $('status');
      if (box) {
        box.hidden = false;
        box.classList.remove('sucesso');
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
        falhou = true;
        resumo.push(`${r.protocolo}: ${err.message}`);
      }
    }
    ocupado = false;
    await carregar();
    const box = $('status');
    if (box) {
      box.hidden = false;
      box.classList.toggle('sucesso', !falhou);
      box.replaceChildren(el('span', resumo.join(' | ')));
    }
  }

  async function excluirSelecionados() {
    const ids = marcados.map(r => r.id).filter(Boolean);
    if (ocupado || !ids.length) return;
    const qtd = ids.length === 1 ? '1 solicitação' : `${ids.length} solicitações`;
    if (!window.confirm(`Excluir ${qtd} de Solicitações WhatsApp?\n\nOs registros selecionados serão removidos da lista local e não serão integrados pelo job.`)) return;

    ocupado = true;
    atualizarSelecao();
    try {
      const empresa = window._iahubEmpresa?.id;
      const fonte = $('fonte')?.value;
      const url = `/api/ia-service/base-historica/radar-email/${encodeURIComponent(fonte)}/solicitacoes-whatsapp/excluir?empresa_id=${encodeURIComponent(empresa)}`;
      const resp = await fetch(url, {
        cache: 'no-store',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      const dados = await resp.json().catch(() => null);
      if (!resp.ok || !dados) throw new Error(dados?.error || 'Não foi possível excluir as solicitações.');
      await carregar();
      const box = $('status');
      if (box) {
        box.hidden = false;
        box.replaceChildren(el('span', dados.excluidas === 1 ? '1 solicitação excluída.' : `${dados.excluidas} solicitações excluídas.`));
      }
    } catch (err) {
      mostrarErro(err.message);
    } finally {
      ocupado = false;
      atualizarSelecao();
    }
  }

  async function reenviarParaFilaSelecionados() {
    if (ocupado) return;
    const ids = marcados
      .filter(r => r.estado === 'confirmada' && (r.integracao === 'revisar' || r.integracao === 'manual') && !r.chamadoSoftExpert && !r.protocoloSE)
      .map(r => r.id);
    if (!ids.length) return;
    ocupado = true;
    atualizarSelecao();
    try {
      const empresa = window._iahubEmpresa?.id;
      const fonte = $('fonte')?.value;
      const url = `/api/ia-service/base-historica/radar-email/${encodeURIComponent(fonte)}/solicitacoes-whatsapp/reenviar-fila?empresa_id=${encodeURIComponent(empresa)}`;
      const resp = await fetch(url, {
        cache: 'no-store',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      const dados = await resp.json().catch(() => null);
      if (!resp.ok || !dados) throw new Error(dados?.error || 'Não foi possível reenviar para a fila.');
      await carregar();
      const box = $('status');
      if (box) {
        box.hidden = false;
        box.classList.add('sucesso');
        box.replaceChildren(el('span', dados.reenfileiradas === 1 ? '1 solicitação recolocada na fila do job.' : `${dados.reenfileiradas} solicitações recolocadas na fila do job.`));
      }
    } catch (err) {
      mostrarErro(err.message);
    } finally {
      ocupado = false;
      atualizarSelecao();
    }
  }

  async function carregar(id, { aba = 'detalhes' } = {}) {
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
        if (id) return mostrar(lote, { aba });
        if (!Array.isArray(lote)) throw new Error('Resposta inesperada do serviço.');
        linhas.push(...lote);
      } while (lote.length === 200);

      total = linhas.length;
      await grade.replaceData(linhas.map(r => ({
        ...r,
        protocolo: r.protocolo || '—',
        situacao: situacaoTexto(r),
        situacaoClasse: situacaoClasse(r),
        data: formatarData(r.atualizado),
        canal: r.canal || (r.origem === 'whatsapp' ? 'WhatsApp' : r.origem) || '—',
        responsavel: r.responsavel || '—',
        ultimaInteracao: r.ultimaInteracao ? formatarData(r.ultimaInteracao) : '—',
        integracaoSE: (r.chamadoSoftExpert || r.protocoloSE || (r.estado==='confirmada' && estadosSE[r.integracao]) || 'Registro local')
          + (['pendente', 'enviando', 'falhou'].includes(r.anexoStatus) ? ` · ${rotuloAnexo(r)}` : ''),
        retornoWhatsapp: formatarRetornoWhatsapp(r),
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
      const varias = $('fonte').options.length > 1;
      $('fonte').hidden = !varias;
      if ($('nome-fonte')) {
        $('nome-fonte').hidden = varias;
        $('nome-fonte').textContent = $('fonte').selectedOptions?.[0]?.textContent || '';
      }
      if ($('fonte-nome')) $('fonte-nome').textContent = origem.selectedOptions[0]?.textContent || '';
    }
    limparEstado();
    if (grade) return carregar();

    montarPainelColunas();
    const visiveis = lerColunasVisiveis();

    sairTelaCheia = helper.telaCheia($('cartao'), $('expandir'), ativa => grade.setHeight(ativa ? '100%' : altura));

    grade = new Tabulator('#jw-grade', {
      movableColumns: true,
      persistenceID: 'ia_service_jw_tab_v1',
      persistence: { columns: true },
      selectableRows: true,
      selectableRowsPersistence: false,
      rowFormatter: row => {
        const caixa = row.getElement().querySelector('.radar-marcar input');
        if (caixa) caixa.setAttribute('aria-label', 'Selecionar solicitação ' + (row.getData().protocolo || row.getData().id));
      },
      layout: 'fitColumns',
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
            ? c => el('span', c.getValue(), `jw-selo ${c.getRow().getData().situacaoClasse || c.getRow().getData().estado || ''}`)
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
      const agruparDia = campo => row => { const m = /\d{2}\/\d{2}\/\d{4}/.exec(String(row?.[campo] || '')); return m ? m[0] : (row?.[campo] || 'Sem data'); };
      helper.painel({
        grade: $('cartao'),
        barra: $('barra'),
        campos: COLUNAS_DEF.map(c => [c.field, c.title]),
        chave: 'ia_service_jw_agrup_v1',
        aplicar: grupos => grade.setGroupBy(grupos.length ? grupos.map(c => (c === 'data' || c === 'ultimaInteracao') ? agruparDia(c) : c) : false),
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
    if (marcados.length === 1) carregar(marcados[0].id, { aba: 'previa' });
  };
  if ($('integrar-lote')) $('integrar-lote').onclick = () => integrarSelecionados();
  if ($('reenviar-fila')) $('reenviar-fila').onclick = () => reenviarParaFilaSelecionados();
  if ($('excluir-lote')) $('excluir-lote').onclick = () => excluirSelecionados();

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
