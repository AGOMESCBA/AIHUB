(() => {
  'use strict';
  const normal = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  const data = v => v?.replace(/^(\d{4})-(\d\d)-(\d\d)/,'$3/$2/$1') || 'Data não informada';
  function origem(p) {
    if (!p) return 'Indeterminada';
    if (p.customizadaProvavel || /^U_/i.test(p.funcao)) return 'Customização provável';
    if (/^(FW|FRAMEWORK\.|TOTVS\.FRAMEWORK\.)/i.test(p.fonte) || /^TOTVS\.FRAMEWORK\./i.test(p.funcao)) return 'Framework provável';
    if (/^(MSFINAL\.|MSGETDAD\.|APLIB\d+\.|BACKOFFICE\.|TOTVS\.|MATA\d+\.|SIGA\w+\.|CLASSREST\.)/i.test(p.fonte)) return 'Padrão provável';
    return 'Indeterminada';
  }
  function no(tag, texto, classe) {
    const el = document.createElement(tag);
    el.textContent = texto;
    if (classe) el.className = classe;
    return el;
  }
  function ficha(dl, campos) {
    dl.replaceChildren();
    for (const [nome, valor, chave] of campos) {
      const par = no('div','');
      const titulo = no('dt', nome);
      if (chave) titulo.title = chave;
      par.append(titulo, no('dd', valor || 'Não informado', valor ? '' : 'log-ausente'));
      dl.append(par);
    }
  }
  function ambiente(m) {
    const dataBuild = m.build?.match(/-(20\d\d)(\d\d)(\d\d)$/);
    return [
      ['AppServer', [
        ['Versão do binário',m.appversion || m['totvs server version']], ['Build',m.build || m['totvs server build']],
        ['Data da build',dataBuild && dataBuild[3]+'/'+dataBuild[2]+'/'+dataBuild[1], 'Sufixo da build'],
        ['Revisão Git',m.revisao], ['Plataforma',m.platform],
        ['Servidor',m['server name'] || m['totvs server name'] || m['appserver name'] || m.CSERVERNAME],
        ['IP do servidor',m['server ip'] || m.serverip || m['appserver ip'] || m['totvs server ip'] || m.CSERVERIP],
        ['Porta do servidor',m['server port'] || m['totvs server port'] || m.NSERVERPORT],
        ['Serviço Protheus',m['service name'] || m.servicename || m['totvs service name'] || m.CSERVICENAME]
      ]],
      ['Sessão e empresa', [
        ['Usuário logado',m.CUSERNAME,'CUSERNAME'],['ID do usuário',m.__CUSERID,'__CUSERID'],
        ['Usuário da thread',m.usuarioThread],['Estação da thread',m.estacaoThread],
        ['Tipo de thread',m.threadtype],['Empresa',m.CEMPANT],['Filial',m.CFILANT],['Módulo',m.CMODULO],['Rotina da sessão',m.CFUNNAME]
      ]],
      ['Repositório e banco de dados', [
        ['Release do RPO',m.CRELEASERPO || m['totvs rpo release'] || m['rpo version']],['RPO',m.rpo],['RPODB',m.rpodb],
        ['Framework',m['totvs framework version']],['Arquivos locais',m.localfiles],['Versão DBAccess',m.dbversion],
        ['DB API',m.dbapiversion],['Build DB API',m.dbapibuild],['Thread do banco',m.dbthread],
        ['Sistema do banco',m.dbso],['Arquitetura',m.dbarch],['Memória',m.memory],['Pico de memória',m['peak memory']]
      ]]
    ];
  }
  window.visualizarLogJaade = (el, itens, api, url, email, vincular, previa) => {
    el.replaceChildren(document.getElementById('radar-visualizador').content.cloneNode(true));
    const get = k => el.querySelector('[data-log="'+k+'"]');
    const lista = get('lista'), painel = get('painel'), busca = get('busca');
    const arquivo = get('arquivo'), filtro = get('ambiente');
    let filtrados, atual, aba = previa ? 'previa' : 'pilha', sequencia = 0;
    const registros = itens.map(i => {
      const pilha = JSON.parse(i.pilha_json), meta = JSON.parse(i.metadados_json);
      const tipo = origem(pilha[0]);
      const texto = normal([i.nome,i.mensagem,i.ambiente,i.thread,data(i.ocorrido_em_local),tipo,
        ...Object.values(meta),...pilha.map(p=>[p.funcao,p.fonte,p.linha,origem(p)].join(' '))].join(' '));
      return {...i, pilha, meta, tipo, texto};
    }).sort((a,b) => (b.ocorrido_em_local || '').localeCompare(a.ocorrido_em_local || '') || b.linha-a.linha);
    const arquivos = new Map(registros.map(i=>[i.id,i.nome]));
    for (const [id,nome] of arquivos) arquivo.add(new Option(nome+' · #'+id,id));
    arquivo.hidden = arquivos.size < 2;
    const ambientes = new Set(registros.map(i=>i.ambiente || 'Sem ambiente'));
    for (const nome of ambientes) filtro.add(new Option(nome,nome));
    filtro.hidden = ambientes.size < 2;
    const abas = ['pilha','meta','trecho','incidente','ia','previa'];
    async function diagnostico(i, pedido, iniciar = false) {
      const vigente = () => pedido === sequencia && painel.isConnected && !el.closest('[hidden]');
      const caminho = '/ocorrencias/'+i.ocorrencia+'/diagnostico';
      const aviso = no('p',iniciar ? 'Analisando a ocorrência…' : 'Consultando diagnóstico…');
      aviso.setAttribute('role','status');
      painel.replaceChildren(aviso);
      try {
        let r = iniciar ? await api(caminho,'POST',{}) : await api(caminho);
        for (let tentativa = 0; vigente() && r.estado === 'analisando' && tentativa < 65; tentativa++) {
          aviso.textContent = 'Analisando a ocorrência… Você pode consultar outra ocorrência enquanto aguarda.';
          await new Promise(resolve => setTimeout(resolve,1500));
          if (!vigente()) return;
          r = await api(caminho);
        }
        if (!vigente()) return;
        if (r.estado === 'concluido') {
          aviso.textContent = (r.reutilizadoDe ? 'Análise reaproveitada da ocorrência #'+r.reutilizadoDe+', gerada em ' : 'Análise gerada em ') + new Date(r.data).toLocaleString('pt-BR') + '. Confira as hipóteses antes de aplicar uma solução.';
          for (const [k,titulo] of Object.entries({ explicacao:'O que aconteceu', causaProvavel:'Causa provável',
            solucoes:'Possíveis soluções', validacao:'Como validar', informacoesFaltantes:'Informações a confirmar' })) {
            painel.append(no('h4',titulo),no('p',r.analise[k],'log-resposta'));
          }
          return;
        }
        if (r.estado === 'analisando') {
          aviso.textContent = 'Análise em andamento. Reabra esta aba para consultar o resultado.';
          return;
        }
        aviso.textContent = r.erro || 'Envie a mensagem do erro, a pilha e as versões técnicas para a IA configurada nesta empresa. Esta ação não abre chamado.';
        const acao = no('button',r.erro ? 'Tentar novamente' : 'Analisar com IA','btn btn-primary');
        acao.type = 'button';
        acao.title = 'Envia a mensagem do erro, a pilha e as versões técnicas para a IA desta empresa e mostra o diagnóstico. Não abre chamado.';
        acao.onclick = () => diagnostico(i, ++sequencia, true);
        painel.append(acao);
      } catch (e) {
        if (vigente()) aviso.textContent = e.message + ' Reabra esta aba para consultar o resultado.';
      }
    }
    function conferirCadastro(v, cliente, pedido, ocorrencia) {
      const botao = no('button','Conferir cadastro no SoftExpert','btn btn-primary');
      const resultado = no('div','');
      const aviso = no('p','A conferência consulta o solicitante ativo e seu departamento padrão.','log-contexto');
      botao.type = 'button';
      botao.title = 'Consulta no SoftExpert se o solicitante está ativo e qual é o departamento padrão dele.';
      botao.onclick = async () => {
        botao.disabled = true;
        resultado.replaceChildren();
        aviso.textContent = 'Consultando cadastro…';
        try {
          const r = await api('/ocorrencias/'+ocorrencia+'/abertura');
          if (pedido !== sequencia) return;
          if (cliente !== r.cliente || Object.keys(v).some(k=>v[k] !== r.vinculo[k])) {
            aviso.textContent = 'O cadastro mudou. Reabra a prévia para atualizar os dados.';
            return;
          }
          aviso.textContent = 'Cadastro conferido. O vínculo por remetente não autentica a origem do log. ' +
            (r.telefone ? 'Telefone cadastrado para conferência: '+r.telefone+'.' : 'Telefone ausente no cadastro.');
          const dl = no('dl','','log-dados');
          ficha(dl,Object.entries(r.abertura));
          resultado.append(no('h4','Dados de abertura'),no('p',['Área '+r.area,r.areaNome,r.funcao].filter(Boolean).join(' · '),'log-contexto'),dl,
            no('p','As duas matrículas começam com o IDUSER do solicitante e podem mudar nas próximas atividades.','log-contexto'));
          if (!r.abertura.FUNC) resultado.append(no('p','Cargo ausente. Confira a posição padrão do solicitante no SoftExpert.'));
        } catch (e) {
          aviso.textContent = e.message;
        } finally { botao.disabled = false; }
      };
      painel.append(botao,aviso,resultado);
    }
    // Serviço e módulo são automáticos (decididos no servidor pelo fonte do erro).
    function classificar(pedido, ocorrencia) {
      const secaoChamado = no('div','');
      classificar.secao = secaoChamado;
      painel.append(secaoChamado);
      chamado(pedido,ocorrencia,null);
    }
    // Prévia completa do chamado, calculada no servidor. Só leitura até a confirmação.
    const ESTADOS = { reservada:'Reservada', enviando:'Enviando', indeterminada:'Sem confirmação do SoftExpert', criada:'Chamado criado · anexo pendente',
      anexada:'Anexo enviado · abertura pendente', concluida:'Aberto e conferido na origem', aguardando_automatica:'Criado · ATV-01 executa automaticamente em até 4 h',
      recusada:'Recusada pelo SoftExpert' };
    async function chamado(pedido, ocorrencia, m) {
      const secao = classificar.secao;
      const consulta = '?' + new URLSearchParams({ modulo:m?.nome || '', familia:m?.familia || '' });
      secao.replaceChildren(no('p','Conferindo a prévia completa no SoftExpert…','log-contexto'));
      let p;
      try { p = await api('/ocorrencias/'+ocorrencia+'/chamado'+consulta); }
      catch (e) { if (pedido === sequencia) secao.replaceChildren(no('p',e.message)); return; }
      if (pedido !== sequencia) return;
      const dl = no('dl','','log-dados');
      ficha(dl,[['Cliente · DP',p.cliente],['CNPJCPF',p.documento],['Solicitante',p.solicitante.nome],['IDUSER · MATRILOGADO · CDUSAT',p.solicitante.iduser],
        ['FUNC',p.solicitante.cargo],['Área superior',p.area+' · '+(p.areaNome || '')],['Coordenador · TEXTO62',p.coordenador],
        ['Produto',p.classificacao.produto],
        ['Tipo de erro',(p.classificacao.customizacao ? 'Customização' : 'Rotina padrão')+(p.classificacao.pontoDoErro ? ' · '+p.classificacao.pontoDoErro : '')],
        ['Serviço',p.servico?.nome],['SLA · CDLEVEL',p.servico ? p.servico.sla+' · '+p.servico.nivel : ''],['Prazo',p.servico?.horas ? p.servico.horas.toLocaleString('pt-BR')+' h' : ''],
        ['Módulo · Família',p.modulo ? p.modulo.nome+' · '+p.modulo.familia+(p.classificacao.moduloNota ? ' ('+p.classificacao.moduloNota+')' : '') : ''],['Papel funcional',p.modulo?.papel],['IDSLAPA','PA'],['TEXTO77','IA-EMAIL'],
        ['Arquivo',p.arquivo ? p.arquivo.nome+' · '+p.arquivo.bytes.toLocaleString('pt-BR')+' bytes' : ''],['SHA-256',p.arquivo?.sha256],
        ['Incidente',p.quantidade+' ocorrência(s) · '+data(p.primeira)+' a '+data(p.ultima)]]);
      const titulo = no('input','','form-control');
      titulo.value = p.sugestao.titulo; titulo.maxLength = 200; titulo.setAttribute('aria-label','Assunto do chamado (TEXTO31)');
      const descricao = no('textarea','','form-control');
      descricao.value = p.sugestao.descricao; descricao.rows = 10; descricao.maxLength = 15000; descricao.setAttribute('aria-label','Descrição do chamado (PARAGRAFO3)');
      // Módulo à mão só quando o fonte do erro não o identifica.
      const escolha = [];
      if (p.modulos.length) {
        const campo = no('select','','form-control');
        campo.setAttribute('aria-label','Módulo do chamado');
        campo.add(new Option('Selecione o módulo',''));
        p.modulos.forEach((opcao,n)=>campo.add(new Option(opcao.nome+' · '+opcao.familia,String(n))));
        const atual = p.modulos.findIndex(o => o.nome === p.modulo?.nome && o.familia === p.modulo?.familia);
        if (atual >= 0) campo.value = String(atual);
        campo.onchange = () => { const o = p.modulos[campo.value]; if (o && pedido === sequencia) chamado(pedido,ocorrencia,o); };
        escolha.push(no('label','O fonte do erro não identifica o módulo. Escolha o módulo'),campo);
      }
      secao.replaceChildren(no('h4','Chamado no SoftExpert · ITSM-02'),dl,...escolha,no('label','Assunto (TEXTO31)'),titulo,no('label','Descrição (PARAGRAFO3)'),descricao,
        no('p','A referência IA Service é acrescentada ao final da descrição para conferir o chamado na origem. Fatos vêm do log; hipóteses não foram confirmadas.','log-contexto'));
      const situacao = p.abertura;
      if (situacao) {
        const linha = no('p','Situação: '+(ESTADOS[situacao.estado] || situacao.estado)+(situacao.protocolo ? ' · Chamado '+situacao.protocolo : '')+
          (situacao.ultimoErro ? ' · '+situacao.ultimoErro : ''),'log-contexto');
        secao.append(linha);
        if (!['concluida','recusada'].includes(situacao.estado)) {
          const retomar = no('button','Conferir e retomar','btn btn-secondary');
          retomar.type = 'button';
          retomar.title = 'Confere no SoftExpert a abertura que não terminou e continua de onde parou, sem criar outro chamado.';
          retomar.onclick = async () => {
            retomar.disabled = true;
            try { await api('/ocorrencias/'+ocorrencia+'/chamado/retomar','POST',{}); } catch (e) { linha.textContent = e.message; }
            if (pedido === sequencia) chamado(pedido,ocorrencia,m);
          };
          secao.append(retomar);
        }
      }
      if (p.bloqueios.length) {
        const lista = no('ul','');
        p.bloqueios.forEach(b => lista.append(no('li',b)));
        secao.append(no('h4','Pendências antes de abrir'),lista);
      }
      const abrir = no('button','Abrir chamado no SoftExpert','btn btn-primary');
      abrir.type = 'button';
      abrir.disabled = !p.pode;
      abrir.title = p.pode ? 'Cria um único chamado no SoftExpert para este incidente, depois de confirmar.' : 'Cria um único chamado no SoftExpert para este incidente. Resolva as pendências acima para liberar.';
      const resultado = no('p','','log-contexto');
      abrir.onclick = async () => {
        if (!confirm('Abrir o chamado no SoftExpert para '+p.cliente+'?\n\nSerá criado um único chamado em Primeiro Atendimento, com o arquivo '+p.arquivo.nome+
          ' anexado. O cliente é notificado pelo próprio processo. Esta ação não pode ser desfeita por aqui.')) return;
        abrir.disabled = true;
        resultado.textContent = 'Abrindo e conferindo na origem…';
        try {
          const r = await api('/ocorrencias/'+ocorrencia+'/chamado','POST',{ confirmar:true, assinatura:p.assinatura,
            modulo:m?.nome || '', familia:m?.familia || '', titulo:titulo.value, descricao:descricao.value });
          resultado.textContent = (ESTADOS[r.abertura.estado] || r.abertura.estado)+(r.abertura.protocolo ? ' · Chamado '+r.abertura.protocolo : '')+
            (r.abertura.ultimoErro ? ' · '+r.abertura.ultimoErro : '');
        } catch (e) { resultado.textContent = e.message; abrir.disabled = false; return; }
        if (pedido === sequencia) setTimeout(()=>chamado(pedido,ocorrencia,m),400);
      };
      secao.append(abrir,resultado);
    }
    function exibirAba(nome) {
      aba = nome;
      const pedido = ++sequencia;
      const i = atual;
      for (const k of abas) get(k).setAttribute('aria-pressed',String(k===aba));
      painel.replaceChildren();
      if (aba === 'ia') return diagnostico(i,pedido);
      if (aba === 'incidente' || aba === 'previa') {
        painel.textContent = 'Consultando recorrências…';
        api('/ocorrencias/'+i.ocorrencia+'/incidente').then(r=>{
          if (pedido !== sequencia) return;
          const dl = no('dl','','log-dados');
          if (aba === 'previa') {
            const v = r.vinculo;
            painel.replaceChildren(no('h4', 'Protheus · '+(i.ambiente || 'Ambiente pendente')+' · '+(i.pilha[0]?.funcao || 'Erro de execução')),
              no('p','Prévia local. Nenhum chamado foi enviado ao SoftExpert.','log-contexto'));
            if (!v || !i.ambiente) painel.append(no('p', !v
              ? 'Sem vínculo único para esta ocorrência. Confira o remetente e o ambiente em Clientes e remetentes.'
              : 'Ambiente ausente no log. Confira a origem antes de prosseguir.'));
            if (!v && email.remetente) {
              const b = no('button','Vincular cliente','btn btn-primary');
              b.type = 'button';
              b.title = 'Liga o remetente deste e-mail ao cliente, para os próximos e-mails dele chegarem identificados.';
              b.onclick = () => vincular(email,i.ambiente);
              painel.append(b);
            }
            ficha(dl,[['Cliente SE · DP',r.cliente],['Código SE',v?.cddepartment],['CNPJCPF · IDDEPARTMENT',v?.documento],['Identificação',v?.identificacao],
              ['Solicitante',v?.solicitante],['CDUSER',v?.cduser],['IDUSER',v?.iduser],['E-mail do solicitante',v?.email],
              ['Origem do log',i.corpo ? 'Corpo do e-mail' : 'Anexo'],['Arquivo',i.nome],
              ['Remetente',email.remetente],['E-mail de origem','#'+email.id],['Ocorrência','#'+i.ocorrencia],
              ['Erro',i.mensagem],['Ambiente',i.ambiente],['Data do erro',data(i.ocorrido_em_local)],
              ['Ocorrências no grupo',r.quantidade],['Primeira ocorrência',data(r.primeira)],['Última ocorrência',data(r.ultima)]]);
            painel.append(dl);
            if (v) {
              conferirCadastro(v,r.cliente,pedido,i.ocorrencia);
              classificar(pedido,i.ocorrencia);
            }
            painel.append(no('p','Escolha serviço e módulo para montar a prévia completa do chamado. A data de abertura é a do envio; a data do erro fica no relato.','log-contexto'));
            return;
          }
          ficha(dl,[['Ocorrências',r.quantidade],['E-mails',r.emails],['Primeira ocorrência',data(r.primeira)],['Última ocorrência',data(r.ultima)]]);
          painel.replaceChildren(no('h4',r.agrupavel ? r.cliente+' · Incidente #'+r.principal : 'Ocorrência individual'),dl);
          painel.append(no('p',r.agrupavel ? 'Após 24 horas sem repetição, o próximo erro inicia outro incidente.' :
            'Para agrupar, confira o vínculo do cliente, o ambiente, a versão e a data do erro.','log-contexto'));
          if (r.quantidade > 50) painel.append(no('p','Mostrando as 50 ocorrências mais recentes.'));
          for (const h of r.historico) {
            const linha = no('div','','log-frame');
            linha.append(no('span',h.id===i.ocorrencia?'●':''), no('strong',data(h.data)+' · Thread '+(h.thread||'—')), no('span','E-mail #'+h.email,'log-tipo'));
            painel.append(linha);
          }
        }).catch(e=>{if (pedido===sequencia) painel.textContent=e.message;});
        return;
      }
      if (aba === 'meta') {
        for (const [titulo, campos] of ambiente(i.meta)) {
          const dl = no('dl','','log-dados');
          ficha(dl,campos);
          painel.append(no('h4',titulo),dl);
        }
      } else if (aba === 'trecho') {
        const pre = no('pre','Carregando trecho…');
        painel.append(no('p','A partir da linha '+i.linha+' · Variáveis omitidas.','log-contexto'),pre);
        api('/ocorrencias/'+i.ocorrencia+'/trecho').then(r=>{
          if (pedido === sequencia) pre.textContent = r.texto;
        }).catch(e=>{ if (pedido === sequencia) pre.textContent = e.message; });
      } else {
        painel.append(no('p','Origem estimada pelo nome da função e do fonte. A primeira linha indica onde o erro foi registrado.','log-contexto'));
        if (!i.pilha.length) painel.append(no('p','Pilha não identificada. Consulte o trecho do log.'));
        i.pilha.forEach((p,n)=>{
          const frame = no('div','','log-frame');
          const nome = no('div','');
          nome.append(no('strong',p.funcao),no('small',[p.fonte,p.linha != null && 'linha '+p.linha,p.dataFonte].filter(Boolean).join(' · ')));
          frame.append(no('span',String(n+1).padStart(2,'0')),nome,no('span',origem(p),'log-tipo'));
          painel.append(frame);
        });
      }
    }
    function selecionar(i) {
      atual = i;
      const pos = filtrados.indexOf(i);
      Array.from(lista.children).forEach((btn,n)=>btn.setAttribute('aria-current',String(n===pos)));
      const btn = lista.children[pos];
      if (btn) lista.scrollTop = Math.max(0,btn.offsetTop - (lista.clientHeight-btn.offsetHeight)/2);
      get('posicao').textContent = (pos+1)+' de '+filtrados.length;
      get('anterior').disabled = !pos;
      get('proxima').disabled = pos === filtrados.length-1;
      get('copiar').textContent = 'Copiar resumo';
      get('baixar').href = url('/anexos/'+i.id);
      get('baixar').textContent = i.corpo ? 'Baixar .LOG' : 'Baixar original';
      get('contexto').textContent = [i.nome,data(i.ocorrido_em_local),'Thread '+(i.thread || '—'),'Linha do log '+i.linha].join('  ·  ');
      get('erro').textContent = i.mensagem;
      const p = i.pilha[0], m = i.meta;
      ficha(get('dados'),[
        ['Rotina',p?.funcao],['Fonte',p?.fonte],['Linha',p?.linha],['Origem',i.tipo],
        ['Ambiente',i.ambiente],['Usuário logado',m.CUSERNAME],['Versão do binário',m.appversion || m['totvs server version']],['Data do fonte',p?.dataFonte]
      ]);
      get('corpo').scrollTop = 0;
      exibirAba(aba);
    }
    function filtrar() {
      const q = normal(busca.value.trim());
      filtrados = registros.filter(i=>(!arquivo.value || String(i.id)===arquivo.value) &&
        (!filtro.value || (i.ambiente || 'Sem ambiente')===filtro.value) && i.texto.includes(q));
      get('total').textContent = filtrados.length===itens.length ? itens.length : filtrados.length+' de '+itens.length;
      lista.replaceChildren();
      get('leitor').hidden = !filtrados.length;
      if (!filtrados.length) { lista.append(no('p','Nenhuma ocorrência encontrada.')); return; }
      for (const i of filtrados) {
        const btn = no('button','');
        btn.type = 'button';
        btn.title = 'Abre esta ocorrência.';
        btn.append(no('small',data(i.ocorrido_em_local)),no('strong',i.mensagem),
          no('small',[i.pilha[0]?.funcao,i.ambiente || 'Sem ambiente'].filter(Boolean).join(' · ')));
        btn.onclick = ()=>selecionar(i);
        lista.append(btn);
      }
      selecionar(filtrados.includes(atual) ? atual : filtrados[0]);
    }
    for (const k of abas) get(k).onclick = ()=>exibirAba(k);
    get('anterior').onclick = ()=>selecionar(filtrados[filtrados.indexOf(atual)-1]);
    get('proxima').onclick = ()=>selecionar(filtrados[filtrados.indexOf(atual)+1]);
    get('copiar').onclick = async () => {
      const i = atual;
      const texto = [i.mensagem,get('contexto').textContent,...Array.from(get('dados').children,c=>c.firstChild.textContent+' — '+c.lastChild.textContent),
        ...i.pilha.map(p=>p.funcao+' ('+p.fonte+') · '+(p.linha ?? '—'))].join('\n');
      try { await navigator.clipboard.writeText(texto); if (atual===i) get('copiar').textContent='Copiado!'; }
      catch { if (atual===i) get('copiar').textContent='Cópia bloqueada'; }
    };
    busca.oninput = arquivo.onchange = filtro.onchange = filtrar;
    filtrar();
  };
})();
