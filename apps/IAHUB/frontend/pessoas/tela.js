// Recebe uma projeção já limitada à empresa e aos produtos visíveis.
window.montarPessoas = function (raiz, dados, executar) {
  const { botao, abas, cabecalho } = HubRotina;
  const el = (tag, texto = '', classe = '') => {
    const n = document.createElement(tag);
    n.textContent = texto;
    n.className = classe;
    return n;
  };
  const painel = () => el('section', '', 'pa-painel');
  const dica = texto => el('p', texto, 'pa-dica');
  const principal = (texto, fn) => botao(texto, fn, 'btn btn-primary');
  const secoes = ['Colaboradores', 'Clientes', 'Conferência'];
  let recursos, secao = 0, modelo = 0, tabela, fechar, anterior, rolagem;
  const lista = el('div','','pa-listagem'), detalhe = el('div');
  raiz.id = 'pessoas';
  raiz.replaceChildren(lista, detalhe);
  const voltar = () => {
    detalhe.replaceChildren();
    lista.hidden = false;
    anterior?.focus({preventScroll:true});
    raiz.parentElement.scrollTop = rolagem;
  };

  function pagina(titulo, ...nos) {
    if (!lista.hidden) {
      anterior = document.activeElement;
      rolagem = raiz.parentElement.scrollTop;
      fechar?.();
    }
    lista.hidden = true;
    const voltarBtn = botao('← Voltar', ()=>{if(nos[0]?.podeSair?.()!==false) voltar();});
    detalhe.replaceChildren(voltarBtn, el('h2',titulo), ...nos);
    voltarBtn.focus();
    raiz.parentElement.scrollTop = 0;
  }

  function campos(obj, comparar) {
    const bloco = el('div','','pa-campos');
    for (const [k,v] of Object.entries(obj)) {
      const item = el('div');
      item.append(dica(k), el(comparar && comparar[k] !== v ? 'mark' : 'strong',v));
      bloco.append(item);
    }
    return bloco;
  }

  function comando(acao, corpo) {
    const erro = el('p', '');
    erro.hidden = true;
    const b = principal(acao, async () => {
      b.disabled = true;
      erro.hidden = true;
      try {
        await executar(acao,{referencia:dados.referencia,...corpo});
        await atualizar();
      } catch (e) {
        erro.textContent = e.message;
        erro.hidden = false;
        if (!erro.isConnected) b.after(erro);
        b.disabled = false;
      }
    });
    if (!executar || !dados.editar) {
      b.disabled = true;
      b.title = 'Somente leitura nesta demonstração';
    }
    return b;
  }

  function ficha(p) {
    if(recursos) return recursos.ficha(p,secoes[secao]);
    const novo = !p;
    const proposta = { Nome:p?.nome || '', Telefone:p?.telefone || '' };
    const corpo = painel();
    const nav = el('div');
    const sistemas=p?.sistemas || dados.modelo;
    const alteracoes=new Map();
    const titulos = ['Identificação', ...Object.keys(sistemas), 'Histórico'];
    const revisar=()=>principal('Revisar alterações', () => {
      if (!proposta.Nome || !proposta.Telefone) {
        mostrar(0);
        corpo.prepend(dica('Informe nome e telefone.'));
        return;
      }
      const itens=[...alteracoes.values()];
      const resumo=Object.fromEntries(itens.map(a=>[[a.sistema,a.grupo,a.campo].join(' · '),a.valor]));
      pagina('Revisar proposta',campos({...proposta,...resumo}),dica('Somente no destino de teste. Nenhum acesso será alterado.'),
        botao('Continuar editando',abrir),comando('Registrar proposta',{id:p?.id,tipo:secoes[secao],proposta,alteracoes:itens}));
    });
    function mostrar(i, sub = 0) {
      const titulo = titulos[i];
      nav.replaceChildren(abas(titulos,i,mostrar,'Ficha'));
      corpo.replaceChildren();
      if (i===0) {
        if (p) corpo.append(dica('Espelho de origem'),campos({Nome:p.nome,Telefone:p.telefone,Vínculo:p.tipos.join(', ')}));
        if(!dados.editar) return;
        corpo.append(el('h3','Proposta de alteração'),dica('Sem efeito sobre contas, acessos ou sistemas de origem.'));
        for (const chave of Object.keys(proposta)) {
          const label = el('label',chave);
          const input = el('input');
          input.value = proposta[chave];
          input.maxLength = 100;
          input.oninput = () => {proposta[chave] = input.value.trim();};
          label.append(input);
          corpo.append(label);
        }
        corpo.append(revisar());
      } else if (titulo==='Histórico') {
        corpo.append(...(p?.historico || ['Cadastro ainda não proposto.']).map(h=>el('p',h)));
      } else {
        const grupos = sistemas[titulo];
        const nomes = Object.keys(grupos);
        const grupo=nomes[sub];
        corpo.append(abas(nomes,sub,j=>mostrar(i,j),'Detalhes do sistema'));
        if(p) corpo.append(dica('Espelho de origem · somente leitura'),campos(grupos[grupo]));
        if(!dados.editar) return;
        const bloco=el('div','','pa-campos');
        for(const [campo,original] of Object.entries(grupos[grupo])) {
          const chave=JSON.stringify([titulo,grupo,campo]);
          const label=el('label',campo);
          const input=el('input');
          input.maxLength=100;
          input.placeholder=campo==='Papéis'?'Separe os papéis por vírgula':'Sem proposta';
          input.value=alteracoes.get(chave)?.valor || '';
          input.oninput=()=>{
            const valor=input.value.trim();
            if(valor && valor!==original) alteracoes.set(chave,{sistema:titulo,grupo,campo,valor});
            else alteracoes.delete(chave);
          };
          label.append(input);
          bloco.append(label);
        }
        corpo.append(el('h3','Proposta por campo'),dica('Preencha apenas o que pretende propor. Não inclua credenciais.'),bloco,revisar());
      }
    }
    function abrir() {
      pagina(novo ? (secao?'Novo cliente':'Novo colaborador') : p.nome,nav,corpo);
      mostrar(0);
    }
    abrir();
  }

  async function atualizar() {
    dados=await executar('Listar');
    detalhe.replaceChildren();
    lista.hidden=false;
    montar();
  }

  async function importar(sistemaIdx = 0) {
    let info;
    try {info=await executar('Listar importação');}
    catch(e){pagina('Importação indisponível',dica(e.message));return;}
    const selecionados=new Set();
    let filtroTexto='', filtroStatus='todos', alterou=false;
    if (!lista.hidden) {
      anterior = document.activeElement;
      rolagem = raiz.parentElement.scrollTop;
      fechar?.();
    }
    lista.hidden = true;

    const navSistemas=el('div'), barraAcoes=el('div','','pa-imp-acoes'), topo=el('div','','pa-imp-topo');
    topo.append(navSistemas,barraAcoes);
    const corpoAba=painel();
    const progressoBox=el('div','','pa-imp-progresso');
    progressoBox.hidden=true;
    const avisoAcao=el('div','','pa-imp-aviso');
    avisoAcao.hidden=true;
    const voltarImportacao=()=>alterou?atualizar():voltar();
    const sairBtn=botao('← Voltar',voltarImportacao);

    function mostrarProgresso(texto, pct, estado = 'ativa') {
      progressoBox.hidden=false;
      progressoBox.className='pa-imp-progresso '+estado;
      const cab=el('div','','pa-imp-progresso-info');
      cab.append(el('span',texto),el('span',pct+'%'));
      const trilho=el('div','','pa-imp-progresso-trilho');
      const barra=el('div','','pa-imp-progresso-barra');
      barra.style.width=pct+'%';
      trilho.append(barra);
      progressoBox.replaceChildren(cab,trilho);
    }

    function mostrarAviso(texto, tipo = 'ok') {
      avisoAcao.hidden=false;
      avisoAcao.className='pa-imp-aviso pa-imp-aviso-'+tipo;
      avisoAcao.textContent=texto;
    }

    async function recarregar(idx) {
      alterou=true;
      dados=await executar('Listar');
      info=await executar('Listar importação');
      selecionados.clear();
      sistemaIdx=idx;
      renderizar();
    }

    function renderizar() {
      if(!info.produtos.length) {
        barraAcoes.replaceChildren(sairBtn);
        corpoAba.replaceChildren(dica('Nenhum sistema ativo encontrado para esta empresa.'));
        return;
      }
      const sistema=info.produtos[sistemaIdx] || info.produtos[0];
      const itensSistema=info.sistemas[sistema] || [];
      const indisponivel=info.ausentes?.includes(sistema);
      const rotulos=info.produtos.map(s=>s+' ('+info.importadosPorSistema[s]+'/'+info.sistemas[s].length+')');
      navSistemas.replaceChildren(abas(rotulos,sistemaIdx,i=>{
        if(i!==sistemaIdx) selecionados.clear();
        sistemaIdx=i;
        filtroTexto='';
        progressoBox.hidden=true;
        avisoAcao.hidden=true;
        renderizar();
      },'Sistemas'));

      const busca=el('input');
      busca.type='search';
      busca.placeholder='Buscar nome, telefone ou papel em '+sistema;
      busca.value=filtroTexto;

      const selStatus=el('select');
      selStatus.add(new Option('Todos ('+itensSistema.length+')','todos'));
      selStatus.add(new Option('Pendentes (Novos/Atualizados)','pendentes'));
      selStatus.add(new Option('Já importados','importados'));
      selStatus.value=filtroStatus;

      const controles=el('div','','pa-imp-controles');
      const btnMarcar=botao('Marcar visíveis',()=>{
        filtrados().forEach(r=>selecionados.add(r.chave));
        desenharLista();
      });
      const btnDesmarcar=botao('Desmarcar visíveis',()=>{
        filtrados().forEach(r=>selecionados.delete(r.chave));
        desenharLista();
      });
      controles.append(busca,selStatus,btnMarcar,btnDesmarcar);

      const resumo=dica(indisponivel
        ? 'Fonte indisponível no momento.'
        : info.importadosPorSistema[sistema]+' de '+itensSistema.length+' registro(s) já importado(s) para '+sistema+'.');

      const tabelaWrap=el('div','','pa-imp-tabela-wrap');
      const confirmacao=el('div','','pa-painel');
      confirmacao.hidden=true;

      const filtrados=()=>itensSistema.filter(r=>{
        if(filtroStatus==='pendentes' && r.status==='Importado') return false;
        if(filtroStatus==='importados' && !r.importado) return false;
        if(filtroTexto) {
          const t=(r.nome+' '+r.telefone+' '+r.papel+' '+r.vinculo).toLowerCase();
          if(!t.includes(filtroTexto.toLowerCase())) return false;
        }
        return true;
      });

      const atualizarBotoes=()=>{
        btnImportarSel.textContent='Importar selecionados ('+selecionados.size+')';
        btnImportarSel.disabled=selecionados.size===0;
      };

      const btnImportarSel=principal('Importar selecionados (0)',async()=>{
        if(!selecionados.size) return;
        const qtd=selecionados.size;
        btnImportarSel.disabled=true;
        btnImportarTudo.disabled=true;
        avisoAcao.hidden=true;
        mostrarProgresso('Importando '+qtd+' registro(s) selecionado(s)...',55,'ativa');
        try {
          const msg=await executar('Importar seleção',{referencia:info.referencia,sistema,chaves:[...selecionados]});
          mostrarProgresso('Importação concluída',100,'concluida');
          mostrarAviso(msg,'ok');
          await recarregar(sistemaIdx);
        } catch(e) {
          mostrarProgresso('Falha na importação',100,'erro');
          mostrarAviso(e.message,'erro');
          atualizarBotoes();
          btnImportarTudo.disabled=indisponivel || !itensSistema.length;
        }
      });

      const btnImportarTudo=botao('Importar todo o sistema',async()=>{
        btnImportarSel.disabled=true;
        btnImportarTudo.disabled=true;
        avisoAcao.hidden=true;
        mostrarProgresso('Importando todos os registros de '+sistema+'...',55,'ativa');
        try {
          const msg=await executar('Importar seleção',{referencia:info.referencia,sistema,todos:true});
          mostrarProgresso('Importação de '+sistema+' concluída',100,'concluida');
          mostrarAviso(msg,'ok');
          await recarregar(sistemaIdx);
        } catch(e) {
          mostrarProgresso('Falha ao importar '+sistema,100,'erro');
          mostrarAviso(e.message,'erro');
          atualizarBotoes();
          btnImportarTudo.disabled=indisponivel || !itensSistema.length;
        }
      });
      if(indisponivel || !itensSistema.length) btnImportarTudo.disabled=true;

      const acoesTopo=[sairBtn,btnImportarSel,btnImportarTudo];
      if(info.importadosPorSistema[sistema]>0) {
        const btnExcluir=botao('Excluir importação de '+sistema,()=>{
          confirmacao.hidden=false;
          confirmacao.replaceChildren(
            el('strong','Confirmar exclusão de '+sistema+'?'),
            dica('Remove apenas os '+info.importadosPorSistema[sistema]+' registro(s) importado(s) de '+sistema+' na empresa ativa. Os demais sistemas e as bases originais não são afetados.'),
            principal('Confirmar exclusão de '+sistema,async()=>{
              confirmacao.hidden=true;
              mostrarProgresso('Excluindo importação de '+sistema+'...',55,'ativa');
              try {
                const msg=await executar('Excluir sistema',{referencia:info.referencia,sistema});
                mostrarProgresso('Exclusão de '+sistema+' concluída',100,'concluida');
                mostrarAviso(msg,'ok');
                await recarregar(sistemaIdx);
              } catch(e){
                mostrarProgresso('Falha ao excluir '+sistema,100,'erro');
                mostrarAviso(e.message,'erro');
              }
            }),
            botao('Cancelar',()=>{confirmacao.hidden=true;})
          );
        },'btn pa-btn-perigo');
        acoesTopo.push(btnExcluir);
      }
      barraAcoes.replaceChildren(...acoesTopo);

      function desenharLista() {
        const listaItens=filtrados().sort((a,b)=>a.nome.localeCompare(b.nome,'pt-BR',{sensitivity:'base'}));
        if(!listaItens.length) {
          tabelaWrap.replaceChildren(dica('Nenhum registro encontrado com os filtros atuais.'));
          atualizarBotoes();
          return;
        }
        const table=el('table','','pa-imp-tabela');
        const thead=el('thead'), trHead=el('tr');
        const thCheck=el('th'), checkAll=el('input');
        checkAll.type='checkbox';
        checkAll.setAttribute('aria-label','Selecionar todos visíveis');
        checkAll.checked=listaItens.length>0 && listaItens.every(r=>selecionados.has(r.chave));
        checkAll.onchange=()=>{
          if(checkAll.checked) listaItens.forEach(r=>selecionados.add(r.chave));
          else listaItens.forEach(r=>selecionados.delete(r.chave));
          desenharLista();
        };
        thCheck.append(checkAll);
        trHead.append(thCheck);
        for(const h of ['Nome','Telefone','Vínculo','Papel / Perfil','Situação','Status']) trHead.append(el('th',h));
        thead.append(trHead);
        const tbody=el('tbody');
        for(const r of listaItens) {
          const tr=el('tr');
          const tdCheck=el('td'), cb=el('input');
          cb.type='checkbox';
          cb.checked=selecionados.has(r.chave);
          cb.setAttribute('aria-label','Selecionar '+r.nome);
          cb.onchange=()=>{
            if(cb.checked) selecionados.add(r.chave);
            else selecionados.delete(r.chave);
            atualizarBotoes();
          };
          tdCheck.append(cb);
          tr.append(tdCheck,el('td',r.nome),el('td',r.telefone || '—'),el('td',r.vinculo || '—'),
            el('td',r.papel || '—'),el('td',r.ativo?'Ativo':'Inativo'),el('td',r.status));
          tbody.append(tr);
        }
        table.append(thead,tbody);
        tabelaWrap.replaceChildren(table);
        atualizarBotoes();
      }

      busca.oninput=()=>{filtroTexto=busca.value;desenharLista();};
      selStatus.onchange=()=>{filtroStatus=selStatus.value;desenharLista();};
      corpoAba.replaceChildren(resumo,progressoBox,avisoAcao,confirmacao,controles,tabelaWrap);
      desenharLista();
    }

    detalhe.replaceChildren(el('h2','Importar dados por sistema'),
      dica('Selecione o sistema na aba e marque os registros desejados para importar de forma gradativa ou total.'),
      topo,corpoAba);
    raiz.parentElement.scrollTop = 0;
    renderizar();
    sairBtn.focus();
  }

  function propostas() {
    const itens=dados.propostas.map(p=>{
      const card=painel();
      card.append(el('h3',p.novo?'Novo cadastro':'Alteração proposta'),dica(p.legenda),
        campos({Nome:p.Nome,Telefone:p.Telefone,Vínculo:p.tipo,...p.campos}));
      return card;
    });
    pagina('Propostas registradas',dica('Somente neste laboratório. Nenhum acesso concedido.'),...itens);
  }

  function conferir(p,indice=0) {
    if(p.maisPares&&dados.fase2){
      const atual=dados;
      return executar('Comparar fichas',{id:p.id,referencia:dados.referencia})
        .then(pares=>{if(dados===atual&&secao===2) conferir({...p,pares,maisPares:false});})
        .catch(e=>pagina('Conferência',el('p',e.message)));
    }
    const escolhido=p.pares?.[indice];
    const filtro=el('label','Comparar com');
    const opcoes=el('select');
    p.pares?.forEach(x=>opcoes.add(new Option(x.origem.fonte+(x.separado?' · Separado':''))));
    opcoes.selectedIndex=indice;
    opcoes.onchange=()=>conferir(p,opcoes.selectedIndex);
    filtro.append(opcoes);
    const alvo={id:p.id,par:escolhido?.par};
    const origens=escolhido?[p.origens[0],escolhido.origem]:p.origens;
    const lados = el('div','','pa-campos');
    origens.forEach((o,i) => {
      const card = painel();
      card.append(el('h3',o.fonte),campos(o.valores,origens[1-i]?.valores));
      lados.append(card);
    });
    const acoesClassificar=[];
    if(!p.tipos.length&&!(p.membros?.length>1)) {
      const controles=el('div','','pa-imp-controles');
      for(const [texto,tipos] of [['Colaborador',['Colaboradores']],['Cliente',['Clientes']],['ambos',['Colaboradores','Clientes']]]) {
        const b=comando('Classificar vínculo',{id:p.id,tipos});
        b.textContent='Definir como '+texto;
        controles.append(b);
      }
      acoesClassificar.push(controles);
    }
    pagina('Conferência de titularidade',dica(p.motivo),...(p.pares?.length>1?[filtro]:[]),lados,
      ...(acoesClassificar.length?[dica('Classifica este registro apenas no cadastro novo (homologação). A origem não é alterada.'),...acoesClassificar]:[]),
      ...(recursos?[botao('Abrir ficha',()=>ficha(p))]:[]),
      ...(recursos&&escolhido&&!escolhido.separado?[botao('Unificar',()=>recursos.unificar(p,escolhido.id))]:[]),
      ...(escolhido?.separado?[]:[comando('Deixar pendente',alvo)]),
      ...(escolhido?[comando(escolhido.separado?'Desfazer separação':'Manter separados',alvo)]:[]),...p.historico.map(dica));
  }

  async function previa() {
    let r;
    try {r=await executar('Prévia');}
    catch(e){pagina('Histórico indisponível',dica(e.message));return;}
    pagina('Histórico de importações',el('h3',dados.nome+' · '+r.data),
      dica('Resumo da empresa ativa inteira. Para importar por sistema ou registro, use o botão Importar dados.'),
      el('h2','Registros por origem'),campos(r.fontes),el('h2','Reconciliação'),campos(r.totais),
      dica(r.explicacao),dica('Ausentes desde o lote anterior · '+(r.removidos??'Não apurado')),
      r.bloqueado?el('strong','Fonte indisponível ou inválida. Confirmação bloqueada.'):
        comando('Confirmar no destino isolado',{referencia:r.referencia}),
      ...(dados.lote?[botao('Revisar reversão',()=>pagina('Reverter o lote vigente?',
        dica('O espelho anterior será restaurado. Propostas e decisões serão preservadas.'),
        comando('Reverter lote',{lote:dados.lote})))]:[]),
      el('h2','Histórico da empresa'),...dados.auditoria.map(dica));
  }

  function montar() {
    fechar?.();
    tabela?.destroy();
    tabela = fechar = null;
    recursos=dados.fase2?window.PessoasFase2({dados,el,botao,principal,dica,painel,campos,abas,pagina,executar,atualizar}):null;
    const extra=secao>=4?recursos.grade(secao===5):null;
    raiz.classList.toggle('orbita',!!modelo&&!extra);
    const pendencias = dados.pessoas.filter(p=>p.motivo && !p.separado).length;
    const linhas = extra?.linhas || dados.pessoas.filter(p=>secao===2?p.motivo:p.tipos.includes(secoes[secao])).map(p=>({
      ...p,identificacao:[p.nome,p.telefone,p.email].filter(Boolean).join('\n'),vinculo:p.tipos.join(', '),
      situacao:p.ativo?'Ativo':'Inativo',estado:p.separado?'Separado':p.motivo?'Pendente':'Conferido',
      motivoTexto:p.motivo || '—',
      ...Object.fromEntries(dados.produtos.map(s=>[s,p.resumo[s] || '—']))
    })).sort((a,b)=>a.nome.localeCompare(b.nome,'pt-BR',{sensitivity:'base'}));
    const ajuda = el('details','','listagem-ajuda');
    ajuda.innerHTML = '<summary>Ajuda</summary><div class="listagem-ajuda-texto"><h3>Como usar</h3><p>Confira os espelhos de cada sistema. Uma proposta não concede acesso. Em Conferência, veja o motivo da pendência antes de decidir. O telefone pode ser compartilhado.</p></div>';
    const acao = secao===2 ? botao('Histórico de importações',previa) : principal(secao?'Novo cliente':'Novo colaborador',()=>ficha());
    const titulos=[...secoes.slice(0,2),...(dados.editar?['Conferência '+pendencias]:[]),...(recursos?['Importar dados','Chaves','Auditoria']:[])];
    const abasLista=abas(titulos,secao,i=>{if(i===3) return importar();secao=i;montar();});
    if(extra){
      const topo=el('div','','pa-imp-topo');
      topo.append(el('h3',titulos[secao]),dica(secao===4?'As chaves controlam a abertura dos cadastros da IA Gestão, IA Service, IA Talk e IA Command nesta empresa.':'Movimentações da empresa ativa.'),
        botao('↻ Atualizar',()=>atualizar().catch(e=>pagina('Falha ao atualizar',dica(e.message)))));
      lista.replaceChildren(abasLista,topo);
    } else lista.replaceChildren(abasLista,cabecalho(secoes[secao],ajuda,modelo,i=>{modelo=i;montar();},
      botao('↻ Atualizar',()=>atualizar().catch(e=>pagina('Falha ao atualizar',dica(e.message)))),
      ...(recursos?recursos.atalhosTalk():[]),
      ...(recursos?recursos.atalhosService():[]),
      ...(recursos?recursos.atalhosCommand():[]),
      ...(recursos?.contas&&secao===0?[botao('Contas e permissões do IAHub',()=>recursos.contas())]:[]),
      ...(recursos&&secao===2?[principal('Unificações',()=>recursos.unificar())]:[]),
      ...(dados.editar&&!recursos?[botao('Importar dados',()=>importar())]:[]),
      ...(dados.propostas?.length?[botao('Propostas ('+dados.propostas.length+')',propostas)]:[]),
      ...(dados.editar?[acao]:[])));
    IAHubAjudaTela.montar(lista);
    const abrir = p=>secao===2?conferir(p):ficha(p);
    const total = el('span');
    total.setAttribute('aria-live','polite');
    const contar = n=>{total.textContent=(n===linhas.length?'':n+' de ')+linhas.length+(linhas.length===1?' registro':' registros');};
    contar(linhas.length);
    const colunas = extra?.colunas || {identificacao:recursos?'Nome / contato':'Nome / telefone',vinculo:'Vínculo',...Object.fromEntries(dados.produtos.map(s=>[s,s])),
      estado:'Conferência',...(secao===2?{motivoTexto:'O que conferir'}:{}),situacao:'Situação'};
    const grade=el('div','',modelo&&!extra?'pa-orbita':'pa-grade'), barra=el('div','','pa-barra iasvc-grade-barra'), tela=botao('');
    barra.append(total,tela);
    if(secao===4) barra.prepend(el('small','Deslize para ver as demais colunas →','pa-rolagem'));
    grade.append(barra);
    lista.append(grade);
    if (modelo&&!extra) {
      const dupla = el('div','','pa-dupla'), busca = el('input'), esquerda = painel(), direita = painel();
      busca.type='search';
      busca.placeholder=recursos?'Buscar nome, celular ou e-mail':'Buscar nome ou telefone';
      busca.setAttribute('aria-label',busca.placeholder);
      const opcoes = el('div','','pa-lista');
      esquerda.append(busca,opcoes);
      dupla.append(esquerda,direita);
      grade.append(dupla);
      let grupos=[], selecionada;
      function agrupar(itens, nivel=0) {
        if (nivel===grupos.length) return itens.map(p=>{
          const b = botao('',()=>{
            opcoes.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed','false');
            b.setAttribute('aria-pressed','true');
            selecionada=p;
            direita.replaceChildren(dica('Resumo de acessos · '+p.situacao),el('h2',p.nome),el('p',p.telefone||p.email),
              ...(secao===2 && p.motivo?[el('div','O que conferir: '+p.motivo,'pa-imp-aviso pa-imp-aviso-ok')]:[]),
              campos(Object.fromEntries(dados.produtos.map(s=>[s,p[s]]))),principal(secao===2?'Conferir':recursos?'Editar ficha':'Editar proposta',()=>abrir(p)));
          },'btn pa-item');
          b.setAttribute('aria-pressed',String(selecionada===p));
          b.append(el('span',p.nome?.[0] || '?','pa-avatar'),el('strong',p.nome),el('small',p.telefone||p.email));
          return b;
        });
        const campo=grupos[nivel], blocos=new Map();
        for(const p of itens) {
          const valor=p[campo] || '—';
          if(!blocos.has(valor)) blocos.set(valor,[]);
          blocos.get(valor).push(p);
        }
        return [...blocos].map(([valor,registros])=>{
          const grupo=el('details','','pa-grupo');
          grupo.open=true;
          grupo.append(el('summary',colunas[campo]+' · '+valor+' ('+registros.length+')'),...agrupar(registros,nivel+1));
          return grupo;
        });
      }
      function filtrar() {
        const itens = linhas.filter(p=>p.identificacao.toLowerCase().includes(busca.value.toLowerCase()));
        contar(itens.length);
        direita.replaceChildren(dica('Nenhum registro encontrado.'));
        opcoes.replaceChildren(...agrupar(itens));
        const atual=opcoes.querySelector('[aria-pressed=true]') || opcoes.querySelector('.pa-item');
        atual?.click();
      }
      IaServiceGrade.painel({grade,barra,campos:Object.entries(colunas),selecionados:[],aplicar:keys=>{
        grupos=keys;
        filtrar();
        const ativo=opcoes.querySelector('[aria-pressed=true]');
        if(ativo) {
          const item=ativo.getBoundingClientRect(), listaVisivel=opcoes.getBoundingClientRect();
          if(item.top<listaVisivel.top || item.bottom>listaVisivel.bottom) opcoes.scrollTop+=item.top-listaVisivel.top-36;
        }
      }});
      fechar=IaServiceGrade.telaCheia(grade,tela);
      busca.oninput=filtrar;
      filtrar();
      return;
    }
    const area=el('div');
    grade.append(area);
    tabela = new Tabulator(area,{
      data:linhas,layout:'fitColumns',placeholder:'Nenhum registro encontrado',height:'100%',
      groupHeader:(valor,n)=>el('strong',valor+' ('+n+')'),
      columns:[...Object.entries(colunas).map(([field,title])=>({
        field,title,headerFilter:'input',minWidth:field==='identificacao'?180:extra?165:130,
        formatter:extra?.formatadores?.[field] || (c=>el('span',c.getValue(),'pa-dados'))
      })),...(extra?[]:[{title:'Ações',width:75,headerSort:false,frozen:true,formatter:c=>{
        const p=c.getRow().getData();
        const nome=(secao===2?'Conferir ':'Editar ')+p.nome;
        const b=IaServiceGrade.botaoAcao({icone:'editar',nome,dica:nome});
        b.onclick=()=>abrir(p);
        return b;
      }}])]
    });
    tabela.on('dataFiltered',(_,rows)=>contar(rows.length));
    IaServiceGrade.painel({grade,barra,campos:Object.entries(colunas),selecionados:[],aplicar:keys=>tabela.setGroupBy(keys.length?keys:false)});
    fechar=IaServiceGrade.telaCheia(grade,tela,()=>tabela.redraw(true));
  }
  montar();
  return ()=>{fechar?.();tabela?.destroy();};
};
