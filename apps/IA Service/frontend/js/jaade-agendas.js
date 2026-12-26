'use strict';

// Um só relógio visual, acionado pelo ciclo de atualização do painel da Jaade.
// As datas, permissões e decisões de execução vêm do servidor.
function criarTimersJaade({ api, empresaIdAtual, escapeHtml: esc, formatarDataHora, _mmss, recarregar, showInfo, showError }) {
  const el = id => document.getElementById('jt-' + id);
  const fonte = document.getElementById('jade-fonte');
  const relogios = el('relogios'), paginas = el('paginas'), lista = el('lista');
  const dialogo = el('dialogo'), corpo = el('corpo');
  const abas = [...el('abas').children];
  const pa = 'ia-service.jade-pa';
  const nomes = {
    [pa]: 'Analisar chamados no SE',
    'ia-service.jaade-radar-coleta': 'Coletar e-mails de erro',
    'ia-service.jaade-radar-abertura': 'Abrir chamado por e-mail',
    'ia-service.jaade-whatsapp-abertura': 'Abrir chamado por WhatsApp',
  };
  const intervalos = new Map([
    [pa,5], ['ia-service.jaade-radar-coleta',5],
    ['ia-service.jaade-radar-abertura',30], ['ia-service.jaade-whatsapp-abertura',15],
  ]);
  const finalidade = t => ['ia-service.jaade-radar-abertura','ia-service.jaade-whatsapp-abertura'].includes(t.id)
    ? 'Contingência' : 'Processamento normal';
  const titulo = t => nomes[t.id] || t.nome;
  const tempo = () => Date.now() + diferenca;
  const hora = iso => iso ? new Date(iso).toLocaleTimeString('pt-BR') : '—';
  const formato = min => min === 60 ? '1 hora' : min + ' min';
  const permite = t => painel.agendas.admin || t.id === pa;
  let empresa, fonteId, painel, diferenca = 0, pagina = 0, tamanho = 0;
  let indisponivel = false, enviando = false, foco = null, aviso, versaoDetalhes;
  const endpoint = () => '/api/ia-service/base-historica/fontes/' + encodeURIComponent(fonteId) + '/jade-pa/agendas';
  const consulta = () => '?empresa_id=' + encodeURIComponent(empresa);
  const mesmoContexto = () => empresa === empresaIdAtual() && fonteId === fonte.value;

  function contexto(e, f) {
    if (e === empresa && f === fonteId) return false;
    empresa = e;
    fonteId = f;
    pagina = 0;
    painel = null;
    indisponivel = false;
    if (dialogo.open) dialogo.close();
    limpar(f ? 'Consultando agendas…' : 'Selecione uma fonte SoftExpert.');
    return true;
  }

  function limpar(texto) {
    paginas.hidden = relogios.hidden = el('novo').hidden = el('geral').hidden = true;
    el('qtd').textContent = el('fonte').textContent = '';
    lista.textContent = texto;
    relogios.replaceChildren();
  }

  abas.forEach((botao,i) => botao.onclick = () => {
    abas.forEach(b => b.setAttribute('aria-pressed',String(b === botao)));
    el('config').hidden = i === 1;
    el('painel').hidden = i === 0;
  });
  paginas.firstElementChild.onclick = () => { pagina--; montarRelogios(); };
  paginas.lastElementChild.onclick = () => { pagina++; montarRelogios(); };

  function montarRelogios() {
    if (!painel?.agendas || indisponivel) return;
    const itens = painel.agendas.itens;
    const largura = relogios.clientWidth;
    const colunas = Math.min(5, Math.max(1, Math.floor((largura + 8) / 218)));
    const compacto = itens.length > colunas;
    tamanho = colunas * 2;
    pagina = Math.max(0, Math.min(pagina, Math.ceil(itens.length / tamanho) - 1));
    const inicio = pagina * tamanho;
    paginas.hidden = itens.length <= tamanho;
    paginas.children[1].textContent = (inicio + 1) + ' de ' + itens.length;
    paginas.firstElementChild.disabled = !pagina;
    paginas.lastElementChild.disabled = inicio + tamanho >= itens.length;
    relogios.classList.toggle('jt-compacto', compacto);
    const n = compacto ? Math.min(colunas,Math.ceil(itens.length / 2)) : itens.length;
    relogios.style.setProperty('--jt-colunas',Math.max(1,n));
    relogios.innerHTML = itens.slice(inicio,inicio+tamanho).map((t,i) =>
      '<button type="button" class="jt-cartao" data-acao="detalhes" data-i="'+(inicio+i)+'">' +
      '<span class="jt-anel" aria-hidden="true"></span><span class="jt-nome">'+esc(titulo(t))+'</span>' +
      '<strong>--:--</strong><small>'+(finalidade(t)==='Contingência' ? 'Contingência · ' : 'A cada ')+formato(t.minutos)+'</small><span class="jt-estado"></span></button>').join('');
    desenhar();
  }
  let larguraAnterior = 0;
  new ResizeObserver(([entrada]) => {
    const largura = Math.round(entrada.contentRect.width);
    if (largura && largura !== larguraAnterior) { larguraAnterior = largura; montarRelogios(); }
  }).observe(el('topo'));

  function situacao(t) {
    if (t.ocupada) return 'Em execução';
    if (t.pendente) return 'Pedido enviado';
    if (t.bloqueio) return t.bloqueio;
    if (!t.proxima || Date.parse(t.proxima) <= tempo()) return 'Aguardando início';
    return 'Às ' + hora(t.proxima);
  }

  function contador(t) {
    if (t.ocupada) return t.inicio ? '↑ ' + _mmss(tempo()-Date.parse(t.inicio)) : '—';
    return t.bloqueio || t.pendente ? '--:--' : _mmss(t.proxima ? Date.parse(t.proxima)-tempo() : 0);
  }

  function desenhar() {
    if (!painel?.agendas || indisponivel) return;
    const itens = painel.agendas.itens;
    const proxima = Math.min(...itens.filter(t => !t.ocupada && !t.pendente && t.proxima).map(t => Date.parse(t.proxima)));
    for (const btn of relogios.children) {
      const t = itens[btn.dataset.i];
      const falta = t.proxima ? Date.parse(t.proxima) - tempo() : 0;
      const valor = contador(t);
      const falhou = ['erro','timeout','interrompido'].includes(t.resultado);
      const destaque = !t.ocupada && !t.pendente && Date.parse(t.proxima) === proxima;
      btn.classList.toggle('jt-proximo', destaque);
      btn.dataset.estado = t.ocupada ? 'ativo' : t.bloqueio ? 'parado' : falhou ? 'erro' : falta <= 30000 ? 'perto' : '';
      btn.style.setProperty('--jt-progresso', (t.ocupada ? 100 : t.bloqueio ? 0 : Math.max(0, Math.min(100, 100 - falta / (t.minutos * 600)))) + '%');
      btn.querySelector('strong').textContent = valor;
      btn.querySelector('.jt-estado').textContent = (falhou ? 'Falha · ' : '') + situacao(t);
      btn.title = titulo(t) + ' · ' + finalidade(t) + ' · A cada ' + formato(t.minutos) + ' · Abrir opções';
    }
    const vivo = dialogo.open && el('ao-vivo');
    if (vivo) {
      const t = itens.find(item => item.id === vivo.dataset.id);
      if (!t) return dialogo.close();
      el('contador').textContent = contador(t);
      el('horario').textContent = situacao(t);
      const estado = el('estado');
      estado.textContent = t.ocupada ? 'Em execução' : t.pendente ? 'Pendente' : t.pausada || painel.agendas.pausada || /pausado/i.test(t.bloqueio) ? 'Pausado' : t.bloqueio ? 'Parado' : 'Ativo';
      estado.dataset.parado = String(!!t.bloqueio || t.pausada || painel.agendas.pausada === true);
    }
  }

  const icones = {
    executar: 'M7 4v16l13-8Z', retomar: 'M7 4v16l13-8Z', pausar: 'M8 5v14M16 5v14',
    reiniciar: 'M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v5l3 2',
    editar: 'M14 5l5 5M4 20l4-1L21 6l-4-4L4 15Z',
    controle: 'M3 7h4m4 0h10M3 17h10m4 0h4M7 4v6h4V4ZM13 14v6h4v-6Z',
    historico: 'M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v5l3 2',
    agenda: 'M4 5h16v16H4zM8 3v4m8-4v4M4 10h16M8 14h2m4 0h2M8 17h2',
  };
  const icone = nome => '<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+icones[nome]+'"/></svg>';
  function botao(acao, texto, i, ativo = true, card = false) {
    return '<button type="button" class="btn btn-ghost" data-acao="'+acao+'" data-i="'+i+'"'+(ativo ? '' : ' disabled')+'>'+(card ? icone(acao) : '')+texto+'</button>';
  }
  function acoes(t,i,card = false) {
    if (!permite(t)) return '<small>Controle administrativo</small>';
    return botao('executar','Executar agora',i,t.podeExecutar,card) +
      botao('reiniciar','Reiniciar contador',i,t.podeReiniciar,card) +
      botao(t.pausada?'retomar':'pausar',t.pausada?'Retomar':'Pausar',i,true,card) +
      botao('editar',card?'Editar agendamento':'Editar',i,true,card) + (card?'':botao('historico','Histórico',i));
  }
  function preencher() {
    const { itens, disponiveis, pausada, admin } = painel.agendas;
    el('qtd').textContent = itens.length;
    el('fonte').textContent = 'Agendamentos · ' + (fonte.selectedOptions[0]?.textContent || fonteId);
    el('geral').hidden = !admin || !itens.length;
    el('geral').textContent = pausada ? 'Retomar agenda' : 'Pausar agenda';
    el('novo').hidden = !admin;
    el('novo').disabled = !disponiveis.length;
    el('novo').title = disponiveis.length ? 'Configurar outro processo' : 'Não há processos disponíveis sem agenda nesta fonte.';
    if (!itens.length) {
      lista.textContent = 'Salve primeiro as configurações da Jaade nesta fonte.';
      return;
    }
    lista.innerHTML = itens.map((t,i) =>
      '<div class="jt-linha"><div><b>'+esc(titulo(t))+'</b><small>'+finalidade(t)+' · A cada '+formato(t.minutos)+'</small></div>' +
      '<div>Último início<small>'+(t.ultimoInicio ? esc(formatarDataHora(t.ultimoInicio)) : '—')+'</small></div>' +
      '<div>Próximo início<small>'+ (t.proxima ? esc(formatarDataHora(t.proxima)) : '—')+'</small></div>' +
      '<div><b>'+esc(t.bloqueio || t.pendente || t.ocupada || !t.proxima ? situacao(t) : 'Aguardando')+'</b><small>'+esc(t.resultado || '')+'</small></div>' +
      '<div class="jt-acoes">'+acoes(t,i)+'</div></div>').join('');
  }

  function atualizar(novo, deslocamento) {
    if (!novo) return;
    if (!mesmoContexto()) {
      // Só o carregamento da nova fonte pode aceitar um painel nesse contexto.
      if (dialogo.open) dialogo.close();
      limpar('A fonte mudou. Atualize os agendamentos.');
      return;
    }
    if (painel !== novo) {
      const ativo = document.activeElement;
      const restaurar = ativo?.closest('#jt-relogios,#jt-lista') ? [ativo.dataset.acao,ativo.dataset.i] : null;
      painel = novo;
      diferenca = deslocamento;
      indisponivel = !novo.agendas;
      if (indisponivel) {
        if (dialogo.open) dialogo.close();
        limpar('Agendas indisponíveis. Atualize para tentar novamente.');
      }
      else {
        relogios.hidden = !novo.agendas.itens.length;
        preencher();
        montarRelogios();
        if (dialogo.open) {
          el('form')?.oninput?.();
          const id = el('ao-vivo')?.dataset.id;
          const i = novo.agendas.itens.findIndex(t => t.id === id);
          if (i >= 0) atualizarDetalhes(novo.agendas.itens[i], i);
        }
        if (restaurar) document.querySelector('[data-acao="'+restaurar[0]+'"][data-i="'+restaurar[1]+'"]')?.focus({preventScroll:true});
      }
    }
    desenhar();
  }

  function abrir(titulo, html) {
    if (!dialogo.open) foco = document.activeElement;
    el('titulo').textContent = titulo;
    el('erro').textContent = '';
    corpo.innerHTML = html;
    if (!dialogo.open) dialogo.showModal();
    dialogo.scrollTop = 0;
    el('fechar').focus();
  }
  el('fechar').onclick = () => dialogo.close();
  dialogo.addEventListener('close', () => {
    if (foco?.isConnected) foco.focus({ preventScroll:true });
    else el('abas').querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
  });

  async function enviar(dados) {
    if (enviando || !mesmoContexto() || indisponivel || !painel?.agendas) return;
    const chave = endpoint()+consulta();
    enviando = true;
    try {
      await api(chave, { method:'POST', body:JSON.stringify({ versao:painel.agendas.versao, ...dados }) });
      if (chave !== endpoint()+consulta() || !mesmoContexto()) return;
      dialogo.close();
      showInfo(dados.acao === 'executar' ? 'Pedido registrado. Acompanhe o início pelo relógio.' : 'Agenda atualizada.');
      clearTimeout(aviso);
      aviso = setTimeout(() => {
        const banner = document.getElementById('info-banner');
        if (banner.textContent === 'Agenda atualizada.' || banner.textContent.startsWith('Pedido registrado.')) banner.style.display = 'none';
      }, 5000);
      await recarregar();
    } catch (err) {
      if (chave !== endpoint()+consulta()) return;
      if (dialogo.open) el('erro').textContent = err.message;
      else showError(err.message);
      await recarregar();
    } finally { enviando = false; }
  }

  function editar(t) {
    const opcoes = t ? [t] : painel.agendas.disponiveis;
    if (!opcoes.length) return;
    const versao = painel.agendas.versao;
    abrir(t?'Editar agendamento':'Novo agendamento',
      '<form id="jt-form"><p>'+esc(window._iahubEmpresa?.nome || 'Empresa '+empresa)+' · '+esc(fonte.selectedOptions[0]?.textContent)+'</p>'+
      '<label>Processo<select class="form-control" id="jt-processo" '+(t?'disabled':'')+'>'+
      opcoes.map(o=>'<option value="'+esc(o.id)+'">'+esc(titulo(o))+'</option>').join('')+'</select></label>'+
      '<small>A agenda respeita as habilitações da fonte e de cada canal.</small>'+
      '<label>Executar a cada (minutos)<input class="form-control" type="number" min="1" max="60" step="1" required id="jt-min" value="'+(t?.minutos ?? intervalos.get(opcoes[0].id) ?? 15)+'"></label>'+
      '<div class="jt-acoes">'+[5,10,15,30,60].map(m=>'<button type="button" class="btn btn-ghost" data-min="'+m+'">'+formato(m)+'</button>').join('')+'</div>'+
      '<label>Estado após salvar<select class="form-control" id="jt-modo"><option value="ativa">Ativo</option><option value="pausa">Pausado</option></select></label>'+
      '<div id="jt-previa"></div><button class="btn btn-primary">Salvar agendamento</button></form>');
    el('modo').value = t?.pausada ? 'pausa' : 'ativa';
    const previa = () => {
      const passo = el('min').valueAsNumber * 60000;
      const alvo = el('previa');
      if (!el('min').validity.valid) alvo.textContent = 'Informe entre 1 e 60 minutos inteiros.';
      else if (painel.agendas.itens.find(item => item.id === el('processo').value)?.bloqueio === 'Pausado em Jobs')
        alvo.textContent = 'Pausado em Jobs. A contagem depende da retomada no painel Jobs.';
      else if (el('modo').value === 'pausa' || painel.agendas.pausada || !painel.config.ativo)
        alvo.textContent = 'A contagem ficará parada até a retomada.';
      else {
        const manter = t && t.minutos === passo/60000;
        const inicio = manter ? (t.proxima ? Date.parse(t.proxima) : tempo() + (t.saldo ?? 0)) : tempo()+passo;
        alvo.innerHTML = 'Próximas execuções com a rotina habilitada<br><strong>'+[0,1,2].map(i=>esc(hora(inicio+i*passo))).join(' · ')+'</strong>';
      }
    };
    corpo.querySelectorAll('[data-min]').forEach(b=>b.onclick=()=>{el('min').value=b.dataset.min;previa();});
    if (!t) el('processo').onchange = () => {
      el('min').value = intervalos.get(el('processo').value) ?? 15;
      previa();
    };
    el('form').oninput = previa;
    previa();
    el('form').onsubmit = ev => {
      ev.preventDefault();
      enviar({acao:t?'salvar':'criar', id:el('processo').value, minutos:el('min').valueAsNumber, pausada:el('modo').value==='pausa',versao});
    };
  }

  el('novo').onclick = () => editar(null);
  el('geral').onclick = () => enviar({acao:painel.agendas.pausada?'retomarAgenda':'pausarAgenda'});
  function atualizarDetalhes(t, i) {
    versaoDetalhes = painel.agendas.versao;
    el('intervalo').textContent = 'A cada ' + formato(t.minutos);
    const controles = el('controles');
    const html = acoes(t, i, true);
    if (controles.dataset.modelo !== html) {
      controles.innerHTML = html;
      controles.dataset.modelo = html;
    }
    el('grupo-historico').hidden = !permite(t);
    el('informacoes').innerHTML = [
      ['Último início', t.ultimoInicio && formatarDataHora(t.ultimoInicio)],
      ['Próximo início', !t.bloqueio && t.proxima && formatarDataHora(t.proxima)],
      ['Último resultado', t.resultado],
    ].map(([nome, valor]) => '<div><dt>'+nome+'</dt><dd>'+esc(valor || '—')+'</dd></div>').join('');
  }

  async function historico(t, alvo) {
    const chave = endpoint() + '/historico' + consulta() + '&job=' + encodeURIComponent(t.id);
    const espera = document.createElement('p');
    espera.textContent = 'Consultando…';
    alvo.replaceChildren(espera);
    try {
      const linhas = await api(chave);
      if (!dialogo.open || !espera.isConnected || !mesmoContexto()) return;
      alvo.innerHTML = linhas.map(l => '<p><b>'+esc(formatarDataHora(l.inicio))+' · '+esc(l.origem)+'</b><br>'+
        esc(l.resultado || 'Em execução')+(l.fim?' · Fim '+esc(formatarDataHora(l.fim)):'')+
        (l.duracaoMs!=null?' · '+_mmss(l.duracaoMs):'')+'</p>').join('') || 'Nenhuma execução registrada.';
    } catch { espera.textContent = 'Não foi possível consultar o histórico.'; }
  }

  async function agir(ev) {
    const b = ev.target.closest('[data-acao]');
    if (!b || b.disabled || !painel?.agendas || indisponivel || !mesmoContexto()) return;
    const { acao, i } = b.dataset;
    const t = painel.agendas.itens[i];
    if (!t || (dialogo.open && el('ao-vivo')?.dataset.id !== t.id)) return;
    if (acao === 'detalhes') {
      abrir(titulo(t), `
        <div id="jt-ao-vivo" data-id="${esc(t.id)}">
          <strong id="jt-contador"></strong><span id="jt-estado"></span>
          <span id="jt-intervalo"></span><span id="jt-horario"></span>
        </div>
        <details class="jt-grupo">
          <summary>${icone('controle')}Controle da execução</summary>
          <div id="jt-controles"></div>
          <p>Executar agora mantém o horário automático. Reiniciar contador inicia um novo intervalo sem executar a rotina.</p>
        </details>
        <details class="jt-grupo" id="jt-grupo-historico">
          <summary>${icone('historico')}Histórico de execuções</summary>
          <div id="jt-historico" role="status"></div>
        </details>
        <details class="jt-grupo">
          <summary>${icone('agenda')}Informações do agendamento</summary>
          <dl id="jt-informacoes"></dl>
        </details>`);
      atualizarDetalhes(t, i);
      const grupo = el('grupo-historico');
      grupo.ontoggle = () => {
        if (grupo.open && grupo.isConnected && !grupo.hidden && mesmoContexto()) historico(t, el('historico'));
      };
      desenhar();
    } else if (acao === 'editar') editar(t);
    else if (acao === 'historico') {
      abrir('Histórico · '+titulo(t), '');
      await historico(t, corpo);
    } else enviar({acao,id:t.id,versao:dialogo.open ? versaoDetalhes : painel.agendas.versao});
  }
  for (const root of [relogios, lista, corpo]) root.addEventListener('click', agir);
  const retomar = () => { if (fonteId && !document.hidden && mesmoContexto()) recarregar(); };
  document.addEventListener('visibilitychange',retomar);
  window.addEventListener('online',retomar);
  return {
    contexto, atualizar,
    urgente: () => indisponivel || painel?.agendas?.itens.some(t=>t.ocupada || t.pendente || (!t.bloqueio && (!t.proxima || Date.parse(t.proxima)<=tempo()))),
    falha() {
      indisponivel = true;
      if (dialogo.open) dialogo.close();
      limpar('Sem comunicação com o servidor. Atualize a tela.');
      relogios.hidden = false;
      relogios.textContent = 'Relógios indisponíveis';
    },
  };
}
