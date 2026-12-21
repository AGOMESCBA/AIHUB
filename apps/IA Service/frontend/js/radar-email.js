(() => {
  'use strict';
  const $ = id => document.getElementById(id === 'fonte' ? 'jade-fonte' : id);
  const trocar = vista => window.abrirAreaJaade
    ? window.abrirAreaJaade(vista)
    : document.querySelector('.jade-abas [data-vista="' + vista + '"]').click();
  let fonteAtual, carregou = false, selecionado, marcarTodos;
  let marcados = [];
  const helper = window.IaServiceGrade;
  const base = '/api/ia-service/base-historica/radar-email';
  let grade, fecharGrade, config, empresa, total = 0;
  let origemVinculo;
  const clientes = window.criarClientesRadar({ api, executar, mostrar, aviso, alterado:()=>{ carregou=false; },
    retornar:()=>trocar('radar') });
  const campos = ['email','senha','imap','portaImap','pasta','smtp','portaSmtp'];
  const situacoes = { identificacao_pendente: 'Identificação pendente', duplicado: 'Duplicado', ignorado: 'Ignorado' };
  const motivos = { texto_inline: 'Texto no corpo da mensagem', limite_de_bytes: 'Limite de tamanho excedido',
    excesso_de_anexos: 'Mais de cinco anexos', log_invalido_ou_excessivo: 'Arquivo inválido ou acima do limite',
    sem_thread_error: 'Sem cabeçalho THREAD ERROR' };
  function url(caminho) {
    const fonte = caminho ? '/' + encodeURIComponent(fonteAtual) : '';
    return base + fonte + caminho + (caminho.includes('?') ? '&' : '?') + 'empresa_id=' + encodeURIComponent(empresa);
  }
  async function api(caminho, method = 'GET', body) {
    const r = await fetch(url(caminho), { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const operacao = caminho === '/visualizar-senha' ? 'Consulta da senha'
      : caminho === '/teste' ? (body.enviar ? 'Teste SMTP' : 'Teste IMAP')
      : caminho.startsWith('/config') ? ({ GET:'Consulta da conta', PUT:'Salvamento da conta', DELETE:'Exclusão da conta' })[method]
      : caminho === '/ler' ? 'Leitura da caixa' : caminho === '/emails/excluir' ? 'Exclusão de e-mails' : caminho.includes('/chamado') && method === 'POST' ? 'Abertura do chamado' : 'Consulta de e-mails';
    let dados;
    if (r.status === 504 && caminho === '/teste' && body.enviar) {
      throw new Error('Teste SMTP sem confirmação (HTTP 504). O tempo de resposta expirou. Confira a caixa de entrada antes de repetir o envio.');
    }
    try { dados = await r.json(); }
    catch {
      const motivo = r.status === 401 || r.redirected ? 'Verifique sua sessão e entre novamente se necessário.'
        : [502,503,504].includes(r.status) ? 'O serviço não respondeu a tempo ou está indisponível.'
        : 'O servidor devolveu uma resposta inesperada.';
      throw new Error(operacao + ' sem confirmação (HTTP ' + r.status + '). ' + motivo);
    }
    if (!r.ok) throw new Error(dados.error || 'Falha ao consultar o Radar.');
    return dados;
  }
  function aviso(texto, erro = false) {
    const el = $(!$('rc-form').hidden ? 'rc-feedback' : !$('rc-lista').hidden ? 'rc-status' : $('editor').hidden ? 'status' : 'feedback');
    el.classList.toggle('erro', erro);
    el.textContent = texto;
  }
  let ocupado = false;
  async function executar(fn) {
    if (ocupado) return;
    ocupado = true;
    const botoes = [...document.querySelectorAll('#jade-email .acoes button,#editor button,#editor input,#editor select,#rc-form button,#rc-form input,#rc-form select,#rc-grade button,.jade-abas button,#jade-fonte')];
    botoes.forEach(b => b.disabled = true);
    aviso('');
    try { await fn(); } catch (e) { aviso(e.message, true); }
    finally {
      ocupado = false;
      botoes.forEach(b => b.disabled = false);
      atualizarSelecao(marcados);
      for (const id of ['ler','configurar','btn-atualizar']) $(id).disabled = !$('fonte').value;
    }
  }
  function mostrar(id) {
    visibilidadeSenha(false);
    fecharGrade?.();
    clientes.fechar();
    for (const tela of ['lista','editor','detalhes','rc-lista','rc-form']) $(tela).hidden = tela !== id;
    if (id === 'lista') grade?.redraw(true);
  }
  function preencher(c) {
    visibilidadeSenha(false);
    limparTestes();
    config = c;
    const padrao = { pasta: 'INBOX', portaImap: 993, portaSmtp: 465 };
    for (const k of campos) $(k).value = c[k] ?? padrao[k] ?? '';
    $('senha').placeholder = c.temSenha ? '••••••••  Senha salva' : 'Senha de aplicativo';
    $('senha').required = !c.temSenha;
    $('excluir').hidden = !c.versao;
    $('titulo').textContent = c.versao ? 'Editar configuração de e-mail' : 'Nova configuração de e-mail';
    $('sub').textContent = $('fonte').selectedOptions[0].textContent;
    $('origem').textContent = c.temSenha ? 'Ao trocar a conta ou o servidor, informe novamente a senha.' : 'Informe a conta de monitoramento, teste os servidores e salve a configuração.';
  }
  function dados() {
    const d = Object.fromEntries(campos.map(k => [k, $(k).value]));
    if ($('senha').readOnly) d.senha = '';
    return { ...d, tls: d.portaSmtp === '465', versao: config.versao };
  }
  function data(v) { return v ? new Date(v).toLocaleString('pt-BR') : '—'; }
  async function carregar() {
    grade.deselectRow();
    atualizarSelecao([]);
    const linhas = [];
    let lote;
    do {
      lote = await api('/emails' + (linhas.length ? '?antes=' + linhas.at(-1).id : ''));
      linhas.push(...lote);
    } while (lote.length === 500);
    total = linhas.length;
    await grade.replaceData(linhas.map(r => ({ ...r, situacao: r.cliente && r.situacao === 'identificacao_pendente' ? 'Vínculo encontrado' : situacoes[r.situacao] || r.situacao,
      origemLog:r.corpos ? (r.anexos ? 'Anexo e corpo' : 'Corpo do e-mail') : r.anexos ? 'Anexo' : '—',
      // Número do chamado (IDPROCESS) gravado no e-mail; pendência do job fica como dica.
      chamado: r.chamado ? r.chamado + (r.chamado_repeticao ? ' (repetição)' : '') : r.chamado_pendencia ? (/^Simulação:/.test(r.chamado_pendencia) ? 'Simulação' : 'Pendente') : '',
      data: data(r.recebido_em || r.processado_em), motivo: motivos[r.motivo] || r.motivo || '—' })));
    carregou = true;
    contar();
  }
  function contar() {
    const n = grade.getDataCount('active');
    const qtd = marcados.length;
    $('contagem').textContent = (n === total ? total : n + ' de ' + total) + (total === 1 ? ' e-mail' : ' e-mails') +
      (qtd ? ' · '+qtd+(qtd === 1 ? ' selecionado' : ' selecionados') : '');
    if (marcarTodos) {
      marcarTodos.checked = n>0 && qtd===n;
      marcarTodos.indeterminate = qtd>0 && qtd<n;
      marcarTodos.disabled = !n || ocupado;
    }
  }
  function atualizarSelecao(registros) {
    marcados = registros;
    selecionado = registros.length===1 ? registros[0] : null;
    $('rc-vincular').disabled = ocupado || !selecionado?.remetente;
    $('integrar-se').disabled = ocupado || !selecionado?.erros;
    $('radar-excluir').disabled = ocupado || !registros.length;
    $('radar-chamado').disabled = ocupado || !registros.some(r => r.erros);
    $('rc-vincular').title = selecionado?.remetente ? 'Vincular cliente ao remetente selecionado' :
      'Selecione apenas um e-mail com remetente ou use o lápis na linha';
    if (grade) contar();
  }
  function elemento(tag, texto) {
    const el = document.createElement(tag);
    el.textContent = texto;
    return el;
  }
  async function abrirDetalhes(r, previa = false) {
    const itens = await api('/emails/' + r.id);
    $('assunto').textContent = r.assunto || 'E-mail ' + r.id;
    $('remetente').textContent = [r.cliente, r.identificacao, r.remetente, r.data, r.origemLog, r.situacao, r.motivo !== '—' && r.motivo].filter(Boolean).join(' · ');
    const el = $('conteudo');
    el.replaceChildren();
    if (!itens.length && r.situacao === situacoes.ignorado) {
      const painel = document.createElement('article');
      const info = elemento('p', 'O anexo não foi armazenado. Você pode buscar esta mensagem novamente na pasta original.');
      info.setAttribute('role','status');
      const botao = elemento('button', 'Reprocessar e-mail');
      botao.className = 'btn btn-primary';
      botao.type = 'button';
      botao.onclick = () => executar(async () => {
        info.textContent = 'Buscando a mensagem e analisando os anexos…';
        botao.disabled = $('fechar').disabled = true;
        try {
          const resultado = await api('/emails/' + r.id + '/reprocessar','POST',{});
          await carregar();
          const atualizado = grade.getData().find(item => item.id === r.id);
          if (atualizado) await abrirDetalhes(atualizado);
          else mostrar('lista');
          if (resultado.salvos) el.prepend(elemento('p', 'Reprocessamento concluído. ' + resultado.ocorrencias + ' ocorrência(s).' +
            (resultado.falhasMarcacao ? ' Não foi possível marcar o e-mail como lido.' : '')));
        } catch (e) {
          info.textContent = e.message;
        } finally {
          botao.disabled = $('fechar').disabled = false;
        }
      });
      painel.append(info, botao);
      el.append(painel);
    } else if (!itens.length) el.append(elemento('p', r.situacao === situacoes.duplicado
      ? 'O log já foi armazenado em outra mensagem.' : 'Nenhum anexo armazenado nesta mensagem.'));
    if (itens.length) window.visualizarLogJaade(el, itens, api, url, r, vincular, previa);
    mostrar('detalhes');
  }
  function iniciar() {

    const colunas = [['data','Recebido em',175],['cliente','Cliente SE',180],['identificacao','Identificação',140],['remetente','Remetente',205],['assunto','Assunto',220],['origemLog','Origem do log',145],
      ['ambientes','Ambientes',155],['anexos','Anexos',95],['erros','Erros',85],['chamado','Chamado SE',120],['situacao','Situação',190],['motivo','Observação',175]];
    fecharGrade = helper.telaCheia($('cartao'), $('expandir'), ativa => grade.setHeight(ativa ? '100%' : 'max(320px, calc(100dvh - 174px))'));
    grade = new Tabulator('#grade', {
      movableColumns: true,
      persistenceID: 'ia_service_re_tab_v1',
      persistence: { columns: true },
      selectableRows: true, selectableRowsPersistence: false,
      rowFormatter: row => {
        const caixa = row.getElement().querySelector('.radar-marcar input');
        if (caixa) caixa.setAttribute('aria-label','Selecionar e-mail '+row.getData().id);
      },
      layout: 'fitColumns', height: 'max(320px, calc(100dvh - 174px))', placeholder: 'Nenhum e-mail encontrado.',
      groupHeader: (v, n) => elemento('span', (v === '' || v == null ? 'Sem valor' : v) + ' · ' + n).outerHTML,
      columns: [{title:'',width:46,minWidth:46,frozen:true,headerSort:false,hozAlign:'center',headerHozAlign:'center',
        cssClass:'radar-marcar',formatter:'rowSelection', titleFormatter:()=>{
          const caixa = document.createElement('input');
          marcarTodos = caixa;
          caixa.type = 'checkbox';
          caixa.title = 'Selecionar todos os e-mails da lista filtrada';
          caixa.setAttribute('aria-label',caixa.title);
          caixa.onchange = () => caixa.checked ? grade.selectRow('active') : grade.deselectRow();
          return caixa;
        }}, ...colunas.map(([field,title,minWidth]) => ({
        field,title,minWidth,headerFilter:'input',headerFilterPlaceholder:'Filtrar…',
        // Chamado SE: o motivo da pendência (ou o que a simulação faria) aparece ao passar o mouse.
        ...(field === 'chamado' ? { tooltip:(e, cell) => cell.getRow().getData().chamado_pendencia || '' } : {}),
        formatter: field === 'situacao' ? cell => { const s = elemento('span',cell.getValue()); s.className = 'badge'; return s; } : 'plaintext',
        sorter: field === 'data' ? (a,b,ra,rb) => {
          const hora = row => Date.parse(row.getData().recebido_em || row.getData().processado_em);
          return hora(ra) - hora(rb);
        } : ['anexos','erros'].includes(field) ? 'number' : 'string',
        titleFormatter: () => { const el = elemento('span',title); helper.campoArrastavel(el,field); return el; }
      })), { title:'Ações', width:100, frozen:true, headerSort:false, cssClass:'td-acoes',
        formatter: cell => {
          const r = cell.getRow().getData();
          const b = helper.botaoAcao({ icone:'fila', dica:'Ver detalhes do e-mail ' + r.id });
          b.onclick = evento => { evento.stopPropagation(); executar(() => abrirDetalhes(r)); };
          const acoes = document.createElement('div');
          acoes.append(b);
          if (r.remetente && !r.cliente) {
            const link = helper.botaoAcao({icone:'editar',dica:'Vincular cliente ao e-mail '+r.id});
            link.onclick = evento => { evento.stopPropagation(); vincular(r); };
            acoes.append(link);
          }
          return acoes;
        } }]
    });
    grade.on('rowSelectionChanged', atualizarSelecao);
    grade.on('dataFiltered', () => {
      grade.deselectRow();
      queueMicrotask(contar);
    });
    grade.on('tableBuilt', () => {
      const agruparDia = campo => row => { const m = /\d{2}\/\d{2}\/\d{4}/.exec(String(row?.[campo] || '')); return m ? m[0] : (row?.[campo] || 'Sem data'); };
      helper.painel({ grade:$('cartao'), barra:$('barra'), campos:colunas.map(c => c.slice(0,2)),
        chave: 'ia_service_re_agrup_v1',
        aplicar: campos => grade.setGroupBy(campos.length ? campos.map(c => c === 'data' ? agruparDia(c) : c) : false) });
      executar(carregar);
    });
  }

  function abrir(vista) {
    const mudouEmpresa = empresa !== window._iahubEmpresa?.id;
    empresa = window._iahubEmpresa?.id;
    if (mudouEmpresa || fonteAtual !== $('fonte').value) {
      fonteAtual = $('fonte').value;
      config = null;
      clientes.limpar();
      origemVinculo = null;
      carregou = false;
      atualizarSelecao([]);
      $('editor').reset();
      $('conteudo').replaceChildren();
      grade?.clearData();
      $('integrar-se').disabled = true;
      aviso('');
    }
    $('nome-fonte-radar').textContent = $('fonte').selectedOptions[0]?.textContent || '';
    if (!empresa || !fonteAtual) {
      mostrar('lista');
      aviso('Selecione uma fonte SoftExpert em Agendamento.', true);
      for (const id of ['ler','configurar','btn-atualizar','integrar-se','rc-vincular','radar-excluir','radar-chamado']) $(id).disabled = true;
      return;
    }
    if (vista === 'clientes') {
      clientes.abrir($('nome-fonte-radar').textContent,origemVinculo);
      origemVinculo = null;
    } else if (vista === 'email') {
      if (config) { mostrar('editor'); return; }
      mostrar('lista');
      executar(async () => {
        const c = await api('/config');
        mostrar('editor');
        aviso('');
        preencher(c);
      });
    } else {
      mostrar('lista');
      if (!grade) iniciar();
      else if (!carregou) executar(carregar);
    }
  }
  window.radarJaade = { abrir };
  function vincular(r, ambiente) {
    if (ocupado || !r?.remetente) return;
    origemVinculo = { ...r, ambiente };
    trocar('clientes');
  }
  $('rc-vincular').onclick = () => vincular(selecionado);
  $('integrar-se').onclick = () => {
    if (selecionado?.erros) executar(() => abrirDetalhes(selecionado,true));
  };
  $('radar-excluir').onclick = () => {
    const ids = marcados.map(r => r.id);
    if (ocupado || !ids.length) return;
    const qtd = ids.length === 1 ? '1 e-mail' : ids.length + ' e-mails';
    if (!confirm('Excluir ' + qtd + ' do Radar?\n\nOs logs, anexos e ocorrências serão apagados do IA Service e não poderão ser recuperados. ' +
      'A caixa de e-mail não é alterada e essas mensagens não serão lidas de novo.')) return;
    executar(async () => {
      const r = await api('/emails/excluir', 'POST', { ids });
      await carregar();
      aviso(r.emails === 1 ? '1 e-mail excluído.' : r.emails + ' e-mails excluídos.');
    });
  };
  // Um chamado por e-mail marcado, em sequência. E-mail que já gerou chamado só gera
  // outro se o usuário confirmar; bloqueio (vínculo, módulo, arquivo) pula o e-mail.
  $('radar-chamado').onclick = () => {
    const lista = marcados.filter(r => r.erros);
    if (ocupado || !lista.length) return;
    const ignorados = marcados.length - lista.length;
    const qtd = lista.length === 1 ? '1 e-mail' : lista.length + ' e-mails';
    if (!confirm('Abrir chamado no SoftExpert para ' + qtd + '?\n\nUm chamado por e-mail, com o error.log anexado e a descrição completa. ' +
      'E-mail que já tem chamado será perguntado antes.' + (ignorados ? '\n\n' + ignorados + ' e-mail(s) sem erro identificado ficam de fora.' : ''))) return;
    executar(async () => {
      const linhas = [];
      for (const [i, r] of lista.entries()) {
        const ref = 'E-mail ' + r.id + (r.cliente ? ' (' + r.cliente + ')' : '');
        aviso('Abrindo chamado ' + (i + 1) + ' de ' + lista.length + '…');
        try {
          let p = await api('/emails/' + r.id + '/chamado');
          let repetir = false;
          if (p.jaGerado?.length) {
            if (!confirm(ref + ' recebido em ' + r.data + ' já gerou o chamado ' + p.jaGerado.map(c => c.protocolo).join(', ') +
              '.\n\nGerar outro chamado para este e-mail?')) { linhas.push(ref + ': mantido o chamado ' + p.jaGerado.map(c => c.protocolo).join(', ') + '.'); continue; }
            repetir = true;
            p = await api('/emails/' + r.id + '/chamado?repetir=1');
            // Os erros deste e-mail já estão num chamado em andamento: avisa antes de duplicar.
            if (p.mesmoProblema && !confirm('Atenção: o erro de ' + ref + ' já está no chamado ' + p.mesmoProblema.protocolo +
              ', que está em andamento.\n\nAbrir mesmo assim um chamado novo?')) { linhas.push(ref + ': não aberto (já no chamado ' + p.mesmoProblema.protocolo + ' em andamento).'); continue; }
          } else if (p.mesmoProblema) {
            // Mesmo erro do mesmo cliente com chamado em andamento: não abre outro.
            const n = p.mesmoProblema.protocolo;
            if (!confirm(ref + ' recebido em ' + r.data + ' é o mesmo problema do chamado ' + n + ', que está em andamento.\n\n' +
              'Ligar este e-mail ao chamado ' + n + ' e anexar o novo error.log nele (no máximo um anexo por dia)?')) { linhas.push(ref + ': não ligado (mesmo problema do chamado ' + n + ').'); continue; }
            const v = await api('/emails/' + r.id + '/chamado/vincular', 'POST', { confirmar:true, assinatura:p.assinatura });
            linhas.push(ref + ': ligado ao chamado ' + v.chamado + (v.anexo?.anexado ? ', log anexado.' : '. Log não anexado' + (v.anexo?.motivo ? ': ' + v.anexo.motivo : '.')));
            continue;
          }
          if (!p.pode) {
            const escolher = p.bloqueios.some(b => /Escolha o módulo/.test(b)) ? ' Use "Prévia do chamado" para escolher o módulo.' : '';
            linhas.push(ref + ': não aberto. ' + p.bloqueios.join(' ') + escolher);
            continue;
          }
          const x = await api('/emails/' + r.id + '/chamado', 'POST', { confirmar:true, repetir, assinatura:p.assinatura });
          const a = x.abertura || {};
          linhas.push(ref + ': ' + (a.protocolo ? 'chamado ' + a.protocolo : 'sem número confirmado') +
            (a.estado === 'concluida' ? '.' : ' (' + a.estado + (a.ultimoErro ? ': ' + a.ultimoErro : '') + ').'));
        } catch (e) { linhas.push(ref + ': ' + e.message); }
      }
      await carregar();
      aviso(linhas.join('\n'), linhas.some(l => !/: chamado \d+\.$|: mantido|: ligado ao chamado \d+, log anexado\.$/.test(l)));
    });
  };
  $('btn-atualizar').onclick = () => executar(carregar);
  $('configurar').onclick = () => trocar('email');
  $('fechar').onclick = () => mostrar('lista');
  function voltar() {
    config = null;
    $('editor').reset();
    trocar('radar');
  }
  $('voltar').onclick = voltar;
  $('editor').onsubmit = e => {
    e.preventDefault();
    executar(async () => {
      preencher(await api('/config','PUT',dados()));
      aviso('Configuração salva. O agendamento permanece como estava.');
    });
  };
  $('excluir').onclick = () => {
    if (confirm('Excluir a configuração salva desta fonte? Os e-mails e anexos serão preservados.')) executar(async () => {
      await api('/config','DELETE',{ versao:config.versao });
      preencher(await api('/config'));
      aviso('Configuração excluída.');
    });
  };
  let ocultarSenha, consultaSenha = 0;
  function visibilidadeSenha(visivel) {
    clearTimeout(ocultarSenha);
    if (!visivel) {
      consultaSenha++;
      $('aviso-senha').textContent = '';
      if ($('senha').readOnly) {
        $('senha').value = '';
        $('senha').readOnly = false;
      }
    }
    $('senha').type = visivel ? 'text' : 'password';
    const rotulo = visivel ? 'Ocultar senha' : 'Mostrar senha';
    $('ver-senha').title = rotulo;
    $('ver-senha').setAttribute('aria-label', rotulo);
  }
  $('ver-senha').onclick = () => {
    const senha = $('senha');
    if (senha.type === 'password' && !senha.value && config?.temSenha) {
      executar(async () => {
        const consulta = ++consultaSenha;
        const avisoSenha = $('aviso-senha');
        avisoSenha.classList.remove('erro');
        avisoSenha.textContent = 'Consultando senha…';
        const { versao, email, imap, smtp } = dados();
        try {
          const r = await api('/visualizar-senha', 'POST', { versao, email, imap, smtp });
          if (consulta !== consultaSenha || document.hidden || empresa !== window._iahubEmpresa?.id) return;
          if (!r.senha) throw new Error('Senha indisponível.');
          senha.readOnly = true;
          senha.value = r.senha;
          visibilidadeSenha(true);
          avisoSenha.textContent = 'Visível por 15 segundos. Oculte para editar.';
          ocultarSenha = setTimeout(() => visibilidadeSenha(false), 15000);
        } catch (e) {
          if (consulta !== consultaSenha) return;
          avisoSenha.classList.add('erro');
          avisoSenha.textContent = e.message;
        }
      });
      return;
    }
    visibilidadeSenha(senha.type === 'password');
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden) visibilidadeSenha(false); });
  window.addEventListener('pagehide', () => visibilidadeSenha(false));
  document.querySelector('.jade-abas').addEventListener('click', () => visibilidadeSenha(false));
  $('editor').addEventListener('input', e => {
    if (['email','imap','smtp'].includes(e.target.id)) visibilidadeSenha(false);
  });
  function limparTestes() {
    for (const id of ['testar','enviar']) $('resultado-' + id).textContent = '';
  }
  $('editor').addEventListener('input', limparTestes);
  for (const id of ['testar','enviar']) $(id).onclick = () => {
    if (!$('editor').reportValidity()) return;
    executar(async () => {
      visibilidadeSenha(false);
      const botao = $(id), resultado = $('resultado-' + id), enviar = id === 'enviar';
      const alvo = botao.querySelector('.btn-rotulo') || botao;
      const original = alvo.textContent;
      botao.setAttribute('aria-busy', 'true');
      alvo.textContent = enviar ? 'Enviando teste…' : 'Testando IMAP…';
      resultado.className = 'aviso';
      resultado.textContent = enviar ? 'Aguardando confirmação do servidor SMTP…' : 'Verificando o acesso à pasta…';
      try {
        const resposta = await api('/teste','POST',{ ...dados(), enviar });
        resultado.classList.add('sucesso');
        resultado.textContent = resposta.mensagem;
      } catch (e) {
        resultado.classList.add('erro');
        resultado.textContent = e instanceof TypeError ? 'Conexão interrompida. Não foi possível confirmar o teste.' : e.message;
      } finally {
        botao.removeAttribute('aria-busy');
        alvo.textContent = original;
      }
    });
  };
  $('ler').onclick = () => executar(async () => {
    aviso('Consultando a pasta…');
    const r = await api('/ler','POST',{});
    await carregar();
    aviso((r.emails ? 'Última leitura · ' + r.emails + ' e-mail(s), ' + r.anexos + ' anexo(s), ' + (r.corpos || 0) + ' log(s) no corpo, ' + r.ocorrencias + ' ocorrência(s).' :
      'Nenhum e-mail novo registrado nesta leitura. Histórico da fonte com '+total+' e-mail(s).') +
      (r.pendente ? ' Há mais mensagens para consultar.' : '') +
      (r.corposExcedidos ? ' Leitura do corpo incompleta por limite de tamanho em '+r.corposExcedidos+' mensagem(ns). Confira a caixa IMAP.' : '') +
      (r.falhasMarcacao ? ' Falha ao marcar como lidos: '+r.falhasMarcacao+'. Os registros foram salvos.' : ''));
  });

})();
