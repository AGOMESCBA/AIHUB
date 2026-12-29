'use strict';
window.addEventListener('beforeunload',evento=>{
  if(!document.querySelector('[data-ficha-pendente]')) return;
  evento.preventDefault();
  evento.returnValue='';
});
window.PessoasFase2=function({dados,el,botao,principal,dica,painel,campos,abas,pagina,executar,atualizar}){
  const {esquema,chaves,unificacoes,eventos,sistemaAtual}=dados.fase2;
  const contas=chaves.some(c=>c.id==='hub-contas'&&c.modo==='novo') &&
    typeof parent.admContasOficiais==='function' ? conta=>parent.admContasOficiais(dados.empresa,conta) : null;
  function atalhosCommand(){
    if(sistemaAtual!=='IA Command'||!parent.PessoasCommand) return [];
    return chaves.filter(c=>c.sistema==='IA Command'&&c.modo==='novo'&&parent.PessoasCommand.permitida(c.id))
      .map(c=>botao(c.rotina,()=>parent.PessoasCommand.oficial(c.id,dados.empresa)));
  }
  function atalhosService(){
    if(sistemaAtual!=='IA Service'||!parent.PessoasService) return [];
    return chaves.filter(c=>c.sistema==='IA Service'&&c.modo==='novo'&&parent.PessoasService.permitida(c.id))
      .map(c=>botao(c.rotina,()=>parent.PessoasService.oficial(c.id,dados.empresa)));
  }
  function atalhosTalk(p){
    if(sistemaAtual!=='IA Talk'||parent._talkSessao?.origem!=='hub'||!parent.TalkAbas?.abrirCadastro) return [];
    const botoes=[];
    for(const c of chaves){
      if(c.sistema!=='IA Talk'||c.modo!=='novo'||!parent._talkSessao?.rotinas?.includes(c.id)) continue;
      const abrir=id=>parent.TalkAbas.abrirCadastro(c.id,dados.empresa,id);
      botoes.push(botao(c.rotina,()=>abrir()));
      if(c.id==='talk-usuarios') for(const conta of p?.contasTalk||[]){
        botoes.push(botao('Administrar no Talk · '+conta.nome,()=>abrir(conta.id)));
      }
    }
    return botoes;
  }
  function campo(pai,nome,valor='',opcoes){
    const label=el('label',nome,'pa-campo');
    const input=el(opcoes?'select':'input','','form-control');
    if(opcoes) for(const x of new Set(['',...opcoes])) input.add(new Option(x||'Selecione',x));
    else input.maxLength=120;
    input.setAttribute('aria-label',nome);
    input.value=valor;
    label.append(input);
    pai.append(label);
    return input;
  }
  function marcar(pai,nome,ativo){
    const label=el('label',nome,'pa-marcar'), input=el('input');
    input.type='checkbox';
    input.checked=!!ativo;
    label.prepend(input);
    pai.append(label);
    return input;
  }
  function salvar(acao,ler,rotulo=acao){
    const bloco=el('div','','pa-rodape');
    const erro=el('strong','','pa-erro');
    erro.setAttribute('role','alert');
    const b=principal(rotulo,async()=>{
      b.disabled=true;
      erro.textContent='';
      try {
        const corpo=ler();
        await executar(acao,{referencia:dados.referencia,...corpo});
        if(acao==='Alterar chave'&&sistemaAtual==='IA Command') parent.PessoasCommand?.atualizarMenu();
        if(acao==='Alterar chave'&&sistemaAtual==='IA Service') parent.PessoasService?.atualizarMenu();
        await atualizar();
      } catch(e){
        erro.textContent=e.message;
        b.disabled=false;
      }
    });
    bloco.append(erro,b);
    return bloco;
  }
  function laboratorio(p,nome){
    const box=el('section'),resultado=el('div'),linha=el('div','','pa-imp-controles');
    const aviso=el('p','','pa-dica');
    box.dataset.simulacao='1';
    function mensagem(texto,estado){
      aviso.setAttribute('role',estado==='erro'?'alert':'status');
      aviso.className=estado?'pa-imp-aviso pa-imp-aviso-'+estado:'pa-dica';
      aviso.textContent=texto;
    }
    const origem=campo(linha,'Conta para simular','',[]);
    origem.replaceChildren();
    if(p) origem.add(new Option('Conta desta ficha','ficha'));
    origem.add(new Option('Exemplo fictício · exclusiva','exclusiva'));
    origem.add(new Option('Exemplo fictício · compartilhada','compartilhada'));
    const exemplo=campo(linha,'Nome fictício proposto','Ana Exemplo Silva');
    exemplo.maxLength=120;
    const proposta=campo(linha,'Nome proposto na ficha',nome.value);
    proposta.maxLength=120;
    const cenario=campo(linha,'Cenário','normal',[]);
    cenario.replaceChildren();
    for(const [id,titulo] of Object.entries({normal:'Aplicar e desfazer',arquivo:'Aplicar e desfazer em arquivo',antes:'Falha antes de confirmar',
      depois:'Resposta perdida',concorrencia:'Outra edição antes de desfazer',conflito:'Outra edição antes de aplicar'})) cenario.add(new Option(titulo,id));
    let pedido,versao=0;
    function limpar(){
      versao++;
      pedido=null;
      resultado.replaceChildren();
      mensagem('');
      simular.disabled=true;
      prever.disabled=false;
    }
    async function executarEtapa(confirmar){
      const turno=++versao;
      prever.disabled=simular.disabled=true;
      mensagem(confirmar?'Simulando na cópia…':'Conferindo a origem…');
      const corpo=origem.value==='ficha'?{id:p.id,nome:nome.value}:{exemplo:origem.value,nome:exemplo.value};
      corpo.referencia=dados.referencia;
      if(confirmar) Object.assign(corpo,{operacao:pedido,cenario:cenario.value});
      try{
        const r=await executar(confirmar?'Simular alteração':'Prévia de alteração',corpo);
        if(turno!==versao) return;
        if(!confirmar){
          pedido=r.operacao;
          resultado.replaceChildren(campos({'Nome importado':r.importado||'—','Nome atual':r.atual||'—','Nome proposto':r.proposto}));
          mensagem(r.motivo,r.estado==='bloqueada'?'erro':'ok');
          simular.disabled=!pedido;
        }else{
          pedido=null;
          const lista=el('ol');
          for(const etapa of r.etapas) lista.append(el('li',etapa));
          resultado.append(lista);
          mensagem((r.revertida?'Retorno confirmado.':'Retorno bloqueado na cópia.')+' Nenhuma gravação oficial.',r.revertida?'ok':'erro');
        }
      }catch(e){
        if(turno===versao){resultado.replaceChildren();mensagem(e.message,'erro');pedido=null;}
      }finally{if(turno===versao) prever.disabled=false;}
    }
    const prever=botao('Gerar prévia',()=>executarEtapa(false));
    const simular=botao('Simular na cópia',()=>executarEtapa(true));
    simular.disabled=true;
    nome.addEventListener('input',()=>{proposta.value=nome.value;limpar();});
    proposta.addEventListener('input',()=>{
      nome.value=proposta.value;
      nome.dispatchEvent(new Event('input',{bubbles:true}));
    });
    exemplo.addEventListener('input',limpar);
    cenario.onchange=limpar;
    origem.onchange=()=>{
      exemplo.parentElement.hidden=origem.value==='ficha';
      exemplo.disabled=origem.value==='ficha';
      proposta.disabled=!exemplo.disabled;
      proposta.parentElement.hidden=proposta.disabled;
      limpar();
    };
    origem.onchange();
    linha.append(prever,simular);
    box.append(el('h3','Simulação de alteração do nome'),dica('IAHub · '+dados.nome+
      '. '+(p?'O nome proposto é o mesmo da aba Identificação. ':'Use um exemplo fictício para testar sem importar uma conta. ')+'A simulação não salva a ficha nem altera a conta oficial.'),linha,aviso,resultado);
    return box;
  }
  function editarNome(p,voltar){
    const caixa=painel(),linha=el('div','','pa-imp-controles'),resultado=el('div'),aviso=dica('');
    const conta=p.contasHub[0],acao=voltar?'reversão':'gravação';
    const nome=voltar?null:campo(linha,'Novo nome na conta IAHub',conta.nome);
    let operacao,ocupado=false;
    aviso.setAttribute('role','status');
    caixa.podeSair=()=>!ocupado&&(!caixa.dataset.fichaPendente||window.confirm('Descartar a alteração de nome?'));
    const conferir=botao('Conferir alteração',()=>enviar(false));
    const confirmar=principal(voltar?'Confirmar reversão':'Confirmar gravação',()=>enviar(true));
    confirmar.hidden=true;
    nome?.addEventListener('input',()=>{
      caixa.dataset.fichaPendente='1';
      operacao=null;
      resultado.replaceChildren();
      confirmar.hidden=true;
      aviso.textContent='';
    });
    async function enviar(aplicar){
      if(ocupado||aplicar&&!operacao)return;
      const corpo={referencia:dados.referencia,id:p.id,...(voltar?{retorno:p.reverterNome}:{nome:nome.value})};
      ocupado=conferir.disabled=confirmar.disabled=true;
      if(nome)nome.disabled=true;
      aviso.className='pa-dica';
      aviso.setAttribute('role','status');
      aviso.textContent=aplicar?'Processando…':'Conferindo a conta…';
      try{
        if(!aplicar){
          const pre=await executar('Prévia de '+acao,corpo);
          operacao=pre.operacao;
          resultado.replaceChildren(campos({'Empresa':dados.nome,'Conta IAHub':'#'+pre.conta,'Nome atual':pre.atual,'Nome após confirmar':pre.proposto}));
          confirmar.hidden=false;
          aviso.textContent='Confira os dois nomes. Ao confirmar, a conta do IAHub será alterada.';
        }else{
          const r=await executar('Confirmar '+acao,{...corpo,operacao,confirmado:true});
          delete caixa.dataset.fichaPendente;
          linha.replaceChildren();
          confirmar.remove();
          aviso.textContent=(voltar?'Nome restaurado.':'Nome gravado.')+' Operação '+r.operacao+
            '. Atualize a importação para refletir o nome na ficha local.';
          caixa.podeSair=()=>{
            atualizar().catch(e=>{
              aviso.className='pa-erro';
              aviso.setAttribute('role','alert');
              aviso.textContent=e.message+' Clique em Voltar novamente para sair sem atualizar.';
              caixa.podeSair=()=>true;
            });
            return false;
          };
        }
      }catch(e){
        aviso.className='pa-erro';
        aviso.textContent=e.message;
        aviso.setAttribute('role','alert');
      }finally{
        ocupado=conferir.disabled=confirmar.disabled=false;
        if(nome)nome.disabled=false;
      }
    }
    linha.append(conferir);
    caixa.append(dica(dados.nome+' · Conta #'+conta.id+' · Somente o nome será alterado. Esta operação é independente da ficha local.'),linha,resultado,aviso,confirmar);
    pagina(voltar?'Reverter nome do IAHub':'Alterar nome do IAHub',caixa);
    if(voltar)enviar(false);
  }
  function abrirGravacaoSistema({ titulo, subtitulo, acaoPrevia, acaoConfirmar, atuais, camposLista, retornoId, fichaId }) {
    const caixa = painel(), linha = el('div', '', 'pa-imp-controles'), resultado = el('div'), aviso = dica('');
    const voltar = !!retornoId;
    const entradas = {};
    if (!voltar) {
      for (const [k, rotulo, valorInicial, opcoes] of camposLista) {
        const inicial = atuais ? atuais[k] : valorInicial;
        if (k === 'usuarioIdIahub') {
          const usuarios = dados.fase2.catalogoService?.usuarios || [];
          const select = campo(linha,rotulo,'',[]);
          select.options[0].text = 'Sem vínculo';
          for (const u of usuarios) select.add(new Option(u.nome+' (#'+u.id+')',String(u.id)));
          if (inicial != null && !usuarios.some(u=>String(u.id)===String(inicial)))
            select.add(new Option('Acesso indisponível (#'+inicial+')',String(inicial)));
          select.value = String(inicial ?? '');
          entradas[k] = select;
        } else {
          entradas[k] = campo(linha, rotulo, typeof inicial === 'boolean' ? (inicial ? 'Sim':'Não') : inicial ?? '', opcoes);
        }
      }
    }
    const iniciais = Object.fromEntries(Object.entries(entradas).map(([k,n]) => [k,n.value]));
    let operacao, ocupado = false;
    aviso.setAttribute('role', 'status');
    caixa.podeSair = () => !ocupado && (!caixa.dataset.fichaPendente || window.confirm('Descartar alteração operacional pendente?'));
    const conferir = botao('Conferir alteração', () => enviar(false));
    const confirmar = principal(voltar ? 'Confirmar reversão' : 'Confirmar gravação', () => enviar(true));
    confirmar.hidden = true;
    for (const n of Object.values(entradas)) {
      n.addEventListener('input', () => {
        caixa.dataset.fichaPendente = '1';
        operacao = null;
        resultado.replaceChildren();
        confirmar.hidden = true;
        aviso.textContent = '';
      });
    }
    async function enviar(aplicar) {
      if (ocupado || (aplicar && !operacao)) return;
      const corpo = { referencia: dados.referencia, fichaId };
      if (voltar) corpo.retorno = retornoId;
      else {
        const dadosEnvio = {};
        for (const [k] of camposLista) {
          const v = entradas[k].value;
          if (atuais && iniciais[k] !== v && !v && ['ativo','liberado','preAnaliseAutomatica','estiloResposta','papel','situacao','idSoftexpert','nome'].includes(k)) {
            aviso.className='pa-erro';
            aviso.setAttribute('role','alert');
            aviso.textContent = 'Preencha o campo ' + entradas[k].getAttribute('aria-label') + '.';
            return;
          }
          if (atuais && v === iniciais[k]) continue;
          if (k === 'ativo' || k === 'liberado' || k === 'preAnaliseAutomatica') dadosEnvio[k] = v === 'Sim' || v === 'Ativo' || v === 'true';
          else if (k === 'empresas_permitidas' || k === 'filiais_permitidas') {
            const itens = v.split(',').map(x => x.trim()).filter(Boolean);
            if (!itens.length) {
              aviso.className='pa-erro';
              aviso.setAttribute('role','alert');
              aviso.textContent = 'Informe o escopo permitido. A lista não pode ficar vazia.';
              return;
            }
            dadosEnvio[k] = itens;
          } else if (k === 'usuarioIdIahub') {
            dadosEnvio[k] = v.trim() ? Number(v.trim()) : null;
          } else if (v.trim() || k === 'celular' || k === 'email' || k === 'erp_tipo' || k === 'erp_id' || k === 'cod_aprov_erp' || k === 'cod_cliente_erp') {
            dadosEnvio[k] = v.trim();
          }
        }
        if (!Object.keys(dadosEnvio).length) {
          aviso.className='pa-erro';
          aviso.setAttribute('role','alert');
          aviso.textContent = 'Altere algum campo antes de conferir.';
          return;
        }
        if (acaoPrevia.includes('atualização IAHub')) corpo.patch = dadosEnvio;
        else corpo.dados = dadosEnvio;
      }
      ocupado = conferir.disabled = confirmar.disabled = true;
      aviso.className = 'pa-dica';
      aviso.setAttribute('role', 'status');
      aviso.textContent = aplicar ? 'Processando…' : 'Conferindo registro oficial…';
      try {
        if (!aplicar) {
          const pre = await executar(acaoPrevia, corpo);
          operacao = pre.operacao;
          resultado.replaceChildren(campos({ Empresa: dados.nome, Operação: pre.operacao, Alvo: String(pre.alvo || pre.conta || pre.usuario || fichaId) }));
          const rotulos = {nome:'Nome',usuario:'Login',celular:'Celular',email:'E-mail',ativo:'Ativo',situacao:'Situação',
            papel:'Papel',telefone:'Telefone',liberado:'Liberado',preAnaliseAutomatica:'Pré-análise automática',estiloResposta:'Estilo de resposta',
            idSoftexpert:'ID SoftExpert',usuarioIdIahub:'Usuário IAHub',erp_tipo:'Tipo ERP',erp_id:'Código vendedor',
            cod_aprov_erp:'Código aprovador',cod_cliente_erp:'Código cliente',empresas_permitidas:'Empresas',filiais_permitidas:'Filiais',modulos:'Módulos'};
          const exibir = v => {
            if (Array.isArray(v)) return v.map(exibir).join(' / ') || '—';
            if (v && typeof v === 'object') {
              if (v.modulo) return [v.erp,v.modulo,v.papel,v.codigo_identidade,v.liberado?'Liberado':'Bloqueado'].filter(Boolean).join(' · ');
              return [v.codigoProtheus || v.codigo_protheus || v.empresaId, v.filiais?.join(', ')].filter(Boolean).join(' · ') || '—';
            }
            return typeof v === 'boolean' ? (v?'Sim':'Não') : String(v ?? '') || '—';
          };
          const mudancas = {};
          for (const [k,v] of Object.entries(pre.depois || corpo.dados || {})) {
            const antes = exibir(pre.antes?.[k]), depois = exibir(v);
            if (antes !== depois) mudancas[rotulos[k] || k] = antes + ' → ' + depois;
          }
          if (!Object.keys(mudancas).length) throw new Error('A prévia não identificou mudança. Confira os campos.');
          resultado.append(el('h3','Atual → Proposto'),campos(mudancas));
          confirmar.hidden = false;
          aviso.textContent = 'Prévia conferida. Ao confirmar, o cadastro oficial será atualizado.';
        } else {
          const r = await executar(acaoConfirmar, { ...corpo, operacao, confirmado: true });
          delete caixa.dataset.fichaPendente;
          linha.replaceChildren();
          confirmar.remove();
          aviso.textContent = (voltar ? 'Reversão aplicada.' : 'Gravação aplicada.') + ' Operação ' + r.operacao + '.';
          caixa.podeSair = () => {
            atualizar().catch(e => {
              aviso.className = 'pa-erro';
              aviso.setAttribute('role', 'alert');
              aviso.textContent = e.message + ' Clique em Voltar novamente para sair sem atualizar.';
              caixa.podeSair = () => true;
            });
            return false;
          };
        }
      } catch (e) {
        aviso.className = 'pa-erro';
        aviso.setAttribute('role', 'alert');
        aviso.textContent = e.message;
      } finally {
        ocupado = conferir.disabled = confirmar.disabled = false;
      }
    }
    linha.append(conferir);
    caixa.append(dica(subtitulo), linha, resultado, aviso, confirmar);
    pagina(titulo, caixa);
    if (voltar) enviar(false);
  }
  function ficha(p,tipo,revisao){
    let alterada=false;
    function marcarAlterada(){
      alterada=true;
      nav.dataset.fichaPendente='1';
    }
    const podeSair=()=>!alterada||window.confirm('Descartar as alterações não salvas desta ficha?');
    const atual=p?.partes[0];
    const base=revisao==='reaplicar'?{...atual,email:p.fichaAnterior.email,tipos:p.fichaAnterior.tipos,vinculos:p.fichaAnterior.vinculos}:atual;
    const titulos=['Identificação',...Object.keys(esquema),'Origens','Histórico'];
    const nav=el('div'),paineis=titulos.map(painel);
    function mostrar(i){
      nav.replaceChildren(abas(titulos,i,mostrar,'Ficha'));
      paineis.forEach((n,j)=>n.hidden=i!==j);
    }
    const inicio=paineis[0],linha=el('div','','pa-campos'),tipos=el('div','','pa-imp-controles');
    inicio.append(dica((sistemaAtual?sistemaAtual+' exige celular.':'Informe celular ou e-mail.')+' Os vínculos locais não concedem acesso.'),linha,tipos);
    if(p?.revisao) inicio.prepend(el('strong',p.revisao));
    if(p?.fichaAnterior){
      inicio.append(dica('Ficha anterior de '+p.fichaAnterior.nome+'. Confira a titularidade antes de reaplicar e-mail e vínculos. O nome e celular atuais serão mantidos.'),
        botao('Reaplicar dados locais',()=>podeSair()&&ficha(p,tipo,'reaplicar')),
        botao('Começar sem os dados anteriores',()=>podeSair()&&ficha(p,tipo,'descartar')));
      if(revisao) inicio.append(dica(revisao==='reaplicar'?'Confira os dados recuperados antes de salvar.':'Os dados anteriores ficarão apenas no histórico ao salvar.'));
    }
    if(p?.partes.length>1) inicio.prepend(dica('As outras fichas permanecem em Origens. Seus vínculos são mantidos ao editar a principal.'));
    const nome=campo(linha,'Nome *',base?.nome);
    nome.required=true;
    const telefone=campo(linha,'Celular',base?.telefone);
    telefone.type='tel';
    telefone.required=!!sistemaAtual;
    telefone.maxLength=30;
    const email=campo(linha,'E-mail',base?.email);
    email.type='email';
    email.maxLength=254;
    const ativo=marcar(tipos,'Ativo',base?.ativo??true);
    const vinculo=['Colaboradores','Clientes'].map(t=>[t,marcar(tipos,t,(base?.tipos||[tipo]).includes(t))]);
    const motivo=campo(inicio,'Justificativa se o contato também pertence a outra ficha');
    motivo.maxLength=300;
    const sistemas=[];
    for(const [s,modelo] of Object.entries(esquema)){
      const i=titulos.indexOf(s),area=paineis[i],registro=base?.vinculos[s];
      if(s==='IA Command'){
        const acoes=atalhosCommand();
        if(acoes.length) area.append(dica('A ficha local não altera acessos. No cadastro oficial, edite os módulos em Números Autorizados e o escopo de empresas e filiais em Usuários Protheus.'),...acoes);
      }
      if(s==='IA Service'){
        const acoes=atalhosService();
        if(acoes.length) area.append(dica('Os vínculos desta ficha são locais. Para alterar o acesso efetivo, use o cadastro oficial do IA Service.'),...acoes);
      }
      if(s==='IA Talk'){
        const acoes=atalhosTalk(p);
        if(acoes.length) area.append(dica('Use as telas oficiais para alterar acessos do Talk. A ficha local não altera permissões.'),...acoes);
      }
      if(s==='IAHub'){
        const controle=chaves.find(c=>c.id==='hub-contas');
        if(controle?.podeGravar&&controle.gravacao&&!p?.criadaHub&&p?.contasHub?.length===1){
          area.append(el('h3','Conta do IAHub'),botao('Alterar nome do IAHub',()=>podeSair()&&editarNome(p,false)));
          if(p.reverterNome)area.append(botao('Reverter nome do IAHub',()=>podeSair()&&editarNome(p,true)));
        }
        if(controle?.podeGravarHub&&controle.gravacaoHub&&p?.id){
          if(p.contasHub?.length===1 && p.atualHub){
            if (p.criadaHub) area.append(dica('Conta criada por esta ficha. Para suspender o acesso, atualize a conta e selecione Não em Ativo. O vínculo será mantido.'));
            area.append(botao('Atualizar conta no IAHub',()=>podeSair()&&abrirGravacaoSistema({
              titulo:'Atualizar conta no IAHub',subtitulo:dados.nome+' · Conta #'+p.contasHub[0].id,
              atuais:p.atualHub,acaoPrevia:'Prévia de atualização IAHub',acaoConfirmar:'Confirmar atualização IAHub',fichaId:p.id,
              camposLista:[['nome','Nome *',p.nome],['celular','Celular',p.telefone],['email','E-mail',p.email||''],['ativo','Ativo',p.ativo?'Sim':'Não',['Sim','Não']]]
            })));
            if(p.reverterHub)area.append(botao('Reverter atualização IAHub',()=>podeSair()&&abrirGravacaoSistema({
              titulo:'Reverter atualização IAHub',subtitulo:dados.nome+' · Conta #'+p.contasHub[0].id,
              acaoPrevia:'Prévia de reversão IAHub',acaoConfirmar:'Confirmar reversão IAHub',fichaId:p.id,retornoId:p.reverterHub
            })));
          }else if(p.contasHub?.length===0 && !p.criadaHub && !p.criacaoPendente){
            area.append(botao('Criar conta no IAHub',()=>podeSair()&&abrirGravacaoSistema({
              titulo:'Criar conta no IAHub',subtitulo:dados.nome+' · Nova conta vinculada à empresa',
              acaoPrevia:'Prévia de criação IAHub',acaoConfirmar:'Confirmar criação IAHub',fichaId:p.id,
              camposLista:[['nome','Nome *',p.nome],['usuario','Login *',''],['celular','Celular',p.telefone],['email','E-mail',p.email||'']]
            })));
          }
        }
        area.append(laboratorio(p,nome));
      }
      if(s==='IA Service'){
        const controle=chaves.find(c=>c.id==='service-numeros');
        if(controle?.podeGravarService&&controle.gravacaoService&&p?.id&&p.atualService){
          area.append(botao('Gravar no IA Service',()=>podeSair()&&abrirGravacaoSistema({
            titulo:'Gravar no IA Service',subtitulo:dados.nome+(p.consultorService?' · Consultor vinculado':' · A gravação criará o vínculo de consultor'),
            atuais:p.atualService,acaoPrevia:'Prévia de gravação Service',acaoConfirmar:'Confirmar gravação Service',fichaId:p.id,
            camposLista:[['idSoftexpert','ID SoftExpert *',''],['papel','Papel no chat web *','',['analista','gestor']],
              ['email','E-mail',p.email||''],['usuarioIdIahub','Usuário IAHub',''],
              ['preAnaliseAutomatica','Pré-análise automática','',['Sim','Não']],
              ['estiloResposta','Estilo de resposta','',['ORIGINAL','NATURAL']],
              ['liberado','Liberado','',['Sim','Não']]]
          })));
          if(p.reverterService)area.append(botao('Reverter IA Service',()=>podeSair()&&abrirGravacaoSistema({
            titulo:'Reverter IA Service',subtitulo:dados.nome+' · Restaurar estado anterior',
            acaoPrevia:'Prévia de reversão Service',acaoConfirmar:'Confirmar reversão Service',fichaId:p.id,retornoId:p.reverterService
          })));
        }
      }
      if(s==='IA Talk'){
        const controle=chaves.find(c=>c.id==='talk-usuarios');
        if(controle?.podeGravarTalk&&controle.gravacaoTalk&&p?.id&&p.atualTalk){
          area.append(botao('Gravar no IA Talk',()=>podeSair()&&abrirGravacaoSistema({
            titulo:'Gravar no IA Talk',subtitulo:dados.nome+' · Usuário e papel',
            atuais:p.atualTalk,acaoPrevia:'Prévia de gravação Talk',acaoConfirmar:'Confirmar gravação Talk',fichaId:p.id,
            camposLista:[['papel','Papel *','',['atendente','supervisor','admin_empresa','auditor']],['situacao','Situação *','ativo',['ativo','inativo']]]
          })));
          if(p.reverterTalk)area.append(botao('Reverter IA Talk',()=>podeSair()&&abrirGravacaoSistema({
            titulo:'Reverter IA Talk',subtitulo:dados.nome+' · Restaurar estado anterior',
            acaoPrevia:'Prévia de reversão Talk',acaoConfirmar:'Confirmar reversão Talk',fichaId:p.id,retornoId:p.reverterTalk
          })));
        }
      }
      if(s==='IA Command'){
        const controle=chaves.find(c=>c.id==='command-numeros');
        if(controle?.podeGravarCommand&&controle.gravacaoCommand&&p?.id&&p.atualCommand){
          area.append(botao('Gravar no IA Command',()=>podeSair()&&abrirGravacaoSistema({
            titulo:'Gravar no IA Command',subtitulo:dados.nome+' · Número autorizado e Protheus',
            atuais:p.atualCommand,acaoPrevia:'Prévia de gravação Command',acaoConfirmar:'Confirmar gravação Command',fichaId:p.id,
            camposLista:[['erp_tipo','Tipo ERP','',['','usuario','gestor']],['erp_id','Código vendedor',''],['cod_aprov_erp','Código aprovador',''],['cod_cliente_erp','Código cliente',''],['empresas_permitidas','Empresas (vírgula)',''],['filiais_permitidas','Filiais (vírgula)','']]
          })));
          if(p.reverterCommand)area.append(botao('Reverter IA Command',()=>podeSair()&&abrirGravacaoSistema({
            titulo:'Reverter IA Command',subtitulo:dados.nome+' · Restaurar estado anterior',
            acaoPrevia:'Prévia de reversão Command',acaoConfirmar:'Confirmar reversão Command',fichaId:p.id,retornoId:p.reverterCommand
          })));
        }
      }
      if(s==='IAHub'&&contas){
        area.append(dica('A conta oficial pode atender várias empresas. Salvar a ficha local não altera senha nem permissões.'));
        for(const conta of p?.contasHub||[]){
          area.append(botao('Administrar conta #'+conta.id+' · '+conta.nome,()=>contas(conta)));
        }
      }
      const usar=marcar(area,'Configurar vínculo local em '+s,registro);
      const multiplo=dados.fase2.repetiveis.includes(s);
      const lista=el('div');
      const linhas=[];
      area.append(lista);
      const comuns={},perfil=el('div','','pa-campos'),titulo=el('h3','Protheus · Perfil único do número na empresa');
      if(s==='IA Command'){
        const anteriores=[registro||[]].flat().filter(x=>x.ERP==='Protheus');
        lista.append(titulo,perfil);
        comuns.Tipo=campo(perfil,'Tipo Protheus',anteriores.some(v=>v.Papel==='Gestor')?'Gestor':'Usuário',['Usuário','Gestor']);
        for(const k of ['Código do vendedor','Código do aprovador','Cliente','Loja','Chat web','Empresas','Filiais']){
          const d=modelo[k],valores=[...new Set(anteriores.map(v=>String(v[k]||'')).filter(Boolean))];
          comuns[k]=campo(perfil,k+(d.quando?' *':''),valores.length===1?valores[0]:'',d.opcoes);
          if(d.lista) comuns[k].placeholder='Separe os valores por vírgula';
          if(valores.length>1) perfil.before(dica(k+' divergente nos vínculos anteriores. Revise antes de salvar.'));
        }
      }
      function atualizarPerfil(){
        if(!comuns.Tipo) return;
        const pro=linhas.filter(l=>l.entradas.ERP.value==='Protheus');
        perfil.hidden=titulo.hidden=!pro.length;
        for(const [k,n] of Object.entries(comuns)){
          const cond=modelo[k]?.quando;
          const visivel=!cond||(cond[0]==='Papel'?pro.some(l=>l.entradas.Papel.value===cond[1]):comuns[cond[0]].value===cond[1]);
          n.parentElement.hidden=!visivel;
          n.disabled=!usar.checked||!pro.length||!visivel;
          n.required=k==='Tipo'||!!cond;
        }
      }
      perfil.onchange=()=>linhas.forEach(l=>l.refletir());
      function adicionar(item={}){
        const bloco=el('div');
        const grupo=el('div','','pa-campos');
        lista.append(bloco);
        bloco.append(grupo);
        const entradas={};
        for(const [k,d] of Object.entries(modelo)){
          if(comuns[k]) continue;
          if(d.catalogo){
            const n=entradas[k]=campo(grupo,k,'',[]);
            if(d.lista){n.multiple=true;n.replaceChildren();}
            const selecionados=[item[k]||[]].flat();
            for(const x of dados.fase2.catalogoService[d.catalogo]) n.add(new Option(x.nome,x.id,false,selecionados.includes(x.id)));
            for(const id of selecionados) if(![...n.options].some(o=>o.value===id)) n.add(new Option('Indisponível · '+id,id,false,true));
            continue;
          }
          const opcoes=d.porERP?d.porERP[item.ERP]||[]:d.opcoes;
          entradas[k]=campo(grupo,k+(d.obrigatorio||d.quando?' *':''),item[k],opcoes);
          if(d.max) entradas[k].maxLength=d.max;
          if(d.lista) entradas[k].placeholder='Separe os valores por vírgula';
        }
        function refletir(){
          lista.hidden=!usar.checked;
          if(s==='IA Service'){
            const chat=entradas['Chat web'];
            chat.setCustomValidity(entradas.Papel.value==='Consultor'&&chat.value==='Ativo'
              ?'Escolha Analista ou Gestor para Chat web ativo. Para Consultor, mantenha o Chat web inativo.':'');
          }
          for(const [k,d] of Object.entries(modelo)){
            if(comuns[k]) continue;
            const erp=entradas.ERP?.value;
            const filtro=erp==='Protheus'?comuns.Tipo.value:'';
            if(d.porERP&&entradas[k].dataset.erp!==erp+filtro){
              const atual=entradas[k].value;
              entradas[k].replaceChildren(new Option('Selecione',''));
              for(const valor of d.porERP[erp]||[]){
                if(erp==='Protheus'&&((valor==='Gestor')!==(filtro==='Gestor'))) continue;
                entradas[k].add(new Option(valor,valor));
              }
              entradas[k].value=atual;
              entradas[k].dataset.erp=erp+filtro;
            }
            const visivel=(!d.erp||d.erp===erp)&&(!d.quando||entradas[d.quando[0]].value===d.quando[1]);
            entradas[k].parentElement.hidden=!visivel;
            entradas[k].disabled=!usar.checked||!visivel;
            entradas[k].required=k==='ID SoftExpert'?entradas['Chat web'].value==='Ativo':
              k==='Código da identidade'?entradas.Papel.value!=='Gestor':!!(d.obrigatorio||d.quando);
            if(k==='Código da identidade'||k==='ID SoftExpert'){
              const rotulo=k+(entradas[k].required?' *':'');
              entradas[k].parentElement.firstChild.textContent=rotulo;
              entradas[k].setAttribute('aria-label',rotulo);
            }
          }
          atualizarPerfil();
        }
        grupo.onchange=refletir;
        const linha={entradas,refletir};
        linhas.push(linha);
        if(multiplo) bloco.append(botao('Remover vínculo',()=>{
          marcarAlterada();
          linhas.splice(linhas.indexOf(linha),1);
          bloco.remove();
          atualizarPerfil();
          if(!linhas.length){usar.checked=false;adicionar();}
        }));
        refletir();
      }
      if(multiplo) lista.append(botao('Adicionar vínculo',()=>{marcarAlterada();adicionar();}));
      for(const item of Array.isArray(registro)?registro:[registro]) adicionar(item);
      usar.onchange=()=>linhas.forEach(l=>l.refletir());
      sistemas.push({s,usar,linhas,multiplo,comuns,modelo});
      if(s==='IA Talk'&&p?.talkDesatualizado) area.append(dica('Vínculo do Talk ausente ou alterado. Atualize a importação para abrir a conta específica.'));
      for(const parte of p?.partes||[]){
        if(parte.sistemas[s]){
          area.append(el('h3',parte.nome+' · Origem em '+s));
          for(const [grupo,valores] of Object.entries(parte.sistemas[s])) area.append(dica(grupo),campos(valores));
        }
        if(parte!==base&&parte.vinculos[s]) for(const v of [parte.vinculos[s]].flat()) area.append(el('h3',parte.nome+' · Vínculo preservado'),campos(v));
      }
    }
    for(const parte of p?.partes||[]) paineis.at(-2).append(el('h3',parte.nome),campos({Celular:parte.telefone,'E-mail':parte.email,Vínculo:parte.tipos.join(', '),Situação:parte.ativo?'Ativo':'Inativo'}));
    for(const o of p?.origens||[]) paineis.at(-2).append(dica(o.fonte),campos(o.valores));
    if(!p) paineis.at(-2).append(dica('Ficha local sem importação.'));
    paineis.at(-1).append(...(p?.historico.length?p.historico:['Sem movimentações.']).map(dica));
    function ler(){
      const exigeCelular=sistemas.find(x=>x.usar.checked&&x.s!=='IAHub');
      if(!telefone.value.trim()&&(!email.value.trim()||exigeCelular||sistemaAtual)){
        mostrar(0);
        telefone.focus();
        throw Error(exigeCelular||sistemaAtual?(sistemaAtual||exigeCelular.s)+' exige celular.':'Informe celular ou e-mail.');
      }
      if(!vinculo.some(([,input])=>input.checked)){
        mostrar(0);
        vinculo[0][1].focus();
        throw Error('Escolha Colaboradores, Clientes ou ambos.');
      }
      for(const [i,painel] of paineis.entries()){
        const invalido=painel.querySelector(':invalid');
        if(invalido){
          mostrar(i);
          invalido.reportValidity();
          throw Error('Revise os campos em '+titulos[i]+'.');
        }
      }
      const vinculos={};
      for(const {s,usar,linhas,multiplo,comuns,modelo} of sistemas) if(usar.checked){
        const registros=linhas.map(({entradas})=>Object.fromEntries(Object.entries(entradas)
          .filter(([,n])=>!n.disabled).map(([k,n])=>[k,n.multiple?[...n.selectedOptions].map(o=>o.value):n.value])));
        for(const v of registros) if(v.ERP==='Protheus'){
          for(const [k,n] of Object.entries(comuns)){
            if(k==='Tipo'||n.disabled) continue;
            const cond=modelo[k].quando;
            if(cond?.[0]==='Papel'&&v.Papel!==cond[1]) continue;
            v[k]=n.value;
          }
        }
        vinculos[s]=multiplo?registros:registros[0];
      }
      return {id:p?.id,revisao,justificativa:motivo.value,ficha:{nome:nome.value,telefone:telefone.value,email:email.value,
        ativo:ativo.checked,tipos:vinculo.filter(([,n])=>n.checked).map(([t])=>t),vinculos}};
    }
    const rodape=salvar('Salvar ficha',ler);
    nav.podeSair=podeSair;
    for(const bloco of paineis) bloco.addEventListener('input',e=>{
      if(!e.target.closest('[data-simulacao]')) marcarAlterada();
      rodape.querySelector('.pa-erro').textContent='';
    });
    pagina(p?.nome||(tipo==='Clientes'?'Novo cliente':'Novo colaborador'),nav,...paineis,rodape);
    mostrar(0);
  }
  function unificar(p,id){
    const bloco=painel(),linha=el('div','','pa-campos');
    bloco.append(dica('A ficha principal fornece nome, contato e situação. As demais origens e vínculos ficam disponíveis para consulta. Confira a titularidade antes de confirmar.'),linha);
    function selecionar(titulo,inicial){
      const caixa=el('div'),resumo=el('div');
      linha.append(caixa);
      const n=campo(caixa,titulo,'',[]);
      caixa.append(resumo);
      for(const x of dados.pessoas) n.add(new Option([x.nome,x.telefone,x.email,x.origens[0].fonte].filter(Boolean).join(' · '),x.id));
      n.onchange=()=>{
        const x=dados.pessoas.find(x=>x.id===n.value);
        resumo.replaceChildren();
        if(x) resumo.append(campos({Nome:x.nome,Celular:x.telefone,'E-mail':x.email,Origens:x.origens.map(o=>o.fonte).join(', ')}));
      };
      n.value=inicial||'';
      n.onchange();
      return n;
    }
    const a=selecionar('Ficha principal',p?.id),b=selecionar('Ficha a incorporar',id);
    const motivo=campo(bloco,'Justificativa da unificação *');
    motivo.maxLength=300;
    const confirmar=marcar(bloco,'Confirmei que as duas fichas pertencem à mesma pessoa.');
    a.addEventListener('change',()=>confirmar.checked=false);
    b.addEventListener('change',()=>confirmar.checked=false);
    bloco.append(salvar('Unificar pessoas',()=>({principal:a.value,outra:b.value,justificativa:motivo.value,confirmado:confirmar.checked})));
    const historico=unificacoes.slice().reverse().map(x=>{
      const card=painel();
      card.append(el('strong',x.principal+' ← '+x.outra),dica((x.vigente?'Vigente':'Suspensa')+' · '+x.instante+' · '+x.justificativa));
      const razao=campo(card,'Justificativa da reversão *');
      razao.maxLength=300;
      card.append(salvar('Desfazer unificação',()=>({id:x.id,justificativa:razao.value})));
      return card;
    });
    pagina('Unificação de pessoas',bloco,...historico);
  }
  function seletor(c){
    const box=el('div','','pa-seletor');
    for(const valor of ['Antigo','Novo']){
      const modo=valor.toLowerCase();
      const b=botao(valor,()=>pagina('Alterar chave',campos({Sistema:c.sistema,Rotina:c.rotina,Destino:valor}),
        dica(modo==='novo'?c.rotina+' abrirá Pessoas e acessos nesta empresa. As alterações operacionais continuam no formulário oficial.':['command-modulos','service-consultores'].includes(c.id)?'O atalho adicional será retirado do menu nesta empresa.':c.rotina+' voltará a abrir a tela original nesta empresa.'+(c.gravacao?' A gravação do nome no IAHub também será desligada.':'')),
        salvar('Alterar chave',()=>({id:c.id,modo}))),modo==='novo'?'lig':'');
      b.setAttribute('aria-pressed',String(c.modo===modo));
      b.disabled=c.modo===modo||(!c.pronta&&modo==='novo');
      if (!c.pronta&&modo==='novo') b.title=c.disponivel?'Disponível após a integração da etapa '+c.etapa:'Sistema indisponível nesta empresa';
      box.append(b);
    }
    return box;
  }
  function gravacao(c){
    const mapa={
      'hub-contas':{campo:'gravacao',pode:'podeGravar',acao:'Alterar gravação',titulo:'Gravação do nome no IAHub',dicaLigar:'Permite confirmar a alteração do nome de contas exclusivas desta empresa. Cada alteração exige uma prévia.',dicaDesligar:'Novas gravações e reversões ficarão bloqueadas. Os nomes já gravados serão preservados.'},
      'service-numeros':{campo:'gravacaoService',pode:'podeGravarService',acao:'Alterar gravação Service',titulo:'Gravação no IA Service',dicaLigar:'Permite gravar alterações de números autorizados e consultores no IA Service.',dicaDesligar:'Novas gravações e reversões do IA Service ficarão bloqueadas.'},
      'talk-usuarios':{campo:'gravacaoTalk',pode:'podeGravarTalk',acao:'Alterar gravação Talk',titulo:'Gravação no IA Talk',dicaLigar:'Permite gravar papéis e situação de usuários no IA Talk.',dicaDesligar:'Novas gravações e reversões do IA Talk ficarão bloqueadas.'},
      'command-numeros':{campo:'gravacaoCommand',pode:'podeGravarCommand',acao:'Alterar gravação Command',titulo:'Gravação no IA Command',dicaLigar:'Permite gravar números autorizados e escopo Protheus no IA Command.',dicaDesligar:'Novas gravações e reversões do IA Command ficarão bloqueadas.'}
    };
    const cfg=mapa[c.id];
    if(!cfg)return el('span','Desligada','pa-selo');
    const wrap=el('div','','pa-imp-controles');
    const ligada=Boolean(c[cfg.campo]);
    const pode=Boolean(c[cfg.pode]);
    const b=botao(ligada?'Ligada':'Desligada',()=>pagina(cfg.titulo,
      campos({Empresa:dados.nome,Rotina:c.rotina,Gravação:!ligada?'Ligar':'Desligar'}),
      dica(!ligada?cfg.dicaLigar:cfg.dicaDesligar),
      salvar(cfg.acao,()=>({id:c.id,ligada:!ligada,confirmado:true}),!ligada?'Ligar gravação':'Desligar gravação')));
    b.disabled=!pode||c.modo!=='novo';
    b.title=!pode?'Indisponível neste ambiente ou sistema':c.modo!=='novo'?'Selecione Novo primeiro':'Controlar gravação';
    wrap.append(b);
    if(c.id==='hub-contas'&&c.podeGravarHub){
      const hubLig=Boolean(c.gravacaoHub);
      const bHub=botao('IAHub completo: '+(hubLig?'Ligada':'Desligada'),()=>pagina('Gravação completa no IAHub',
        campos({Empresa:dados.nome,Rotina:c.rotina,Gravação:!hubLig?'Ligar':'Desligar'}),
        dica(!hubLig?'Permite criar e atualizar contas exclusivas do IAHub preservando senhas.':'Novas gravações completas no IAHub ficarão bloqueadas.'),
        salvar('Alterar gravação IAHub',()=>({id:c.id,ligada:!hubLig,confirmado:true}),!hubLig?'Ligar gravação':'Desligar gravação')));
      bHub.disabled=c.modo!=='novo';
      wrap.append(bHub);
    }
    return wrap;
  }
  function grade(auditoria){
    if(auditoria) return {linhas:eventos.map(e=>({...e,data:new Date(e.data).toLocaleString('pt-BR')})),colunas:{data:'Data',operador:'Operador',acao:'Ação',detalhe:'Detalhes'}};
    const compacto=matchMedia('(max-width:620px)').matches;
    return {linhas:chaves.map(c=>({...c,gravacaoTexto:c.gravacao?'Ligada':'Desligada',estado:!c.disponivel?'Fora da empresa':c.pronta?'Disponível':'Aguarda '+c.etapa})),
      colunas:{...(compacto?
        {rotina:'Rotina',modo:'Cadastro',sistema:'Sistema'}:{sistema:'Sistema',rotina:'Rotina',modo:'Cadastro'}),gravacaoTexto:'Gravação',etapa:'Etapa',estado:'Prontidão',alteracao:'Última alteração',uso:'Último uso'},
      formatadores:{gravacaoTexto:c=>gravacao(c.getRow().getData()),rotina:c=>el('span',(compacto?c.getRow().getData().sistema+' · ':'')+c.getValue(),'pa-dados'),modo:c=>seletor(c.getRow().getData()),estado:c=>el('span',c.getValue(),'pa-selo')}};
  }
  return {ficha,unificar,grade,contas,atalhosTalk,atalhosService,atalhosCommand};
};
