(function () {
  const visao = document.body.dataset.visao || 'noticias';
  if (visao !== 'noticias') document.getElementById('titulo-visao').textContent = visao === 'agenda' ? 'Agendamento de notícias' : 'Histórico de coletas';
  const ajudas = {
    'form.sistema': ['Sistema', 'Identifica o produto monitorado.', 'Informe o nome do sistema.', 'TOTVS Protheus'],
    'form.nome': ['Nome da fonte', 'Identifica o portal na lista.', 'Use um nome descritivo.', 'Central de Atendimento TOTVS'],
    'form.url': ['URL HTTPS', 'Endereço inicial consultado na coleta.', 'Informe o endereço HTTPS público da página oficial.', 'https://centraldeatendimento.totvs.com/'],
    'form.observacao': ['Observações', 'Registra informações úteis sobre a fonte.', 'Descreva o conteúdo ou limitações conhecidas.', 'Notas de atualização do RH.'],
    'form.ativa': ['Fonte ligada', 'Inclui a fonte nas coletas agendadas e no botão Coletar Fontes.', 'Desmarque para pausar uma fonte sem perdê-la (ex.: feed aguardando renovação de plano).', 'Desligada, a fonte e as notícias já coletadas continuam cadastradas; o botão Coletar agora do cartão continua disponível para teste.'],
    'agenda.ativa': ['Agendamento ligado', 'Habilita a coleta agendada e os avisos pendentes.', 'Confira fontes, horários e destinatários antes de ligar.', 'Desligado impede o processamento agendado.'],
    'agenda.tipo': ['Recorrência', 'Define como os horários são calculados.', 'Escolha intervalo ou frequência diária, semanal ou mensal.', 'Semanal para dias específicos.'],
    'agenda.intervaloMinutos': ['Intervalo', 'Define o tempo entre execuções por intervalo.', 'Informe de 60 a 43200 minutos.', '1440 minutos correspondem a um dia.'],
    'agenda.horarios': ['Horários', 'Define os horários das recorrências por calendário.', 'Separe horários no formato de 24 horas por vírgulas.', '08:00, 14:00'],
    'agenda.dias': ['Dias da semana', 'Seleciona os dias da recorrência semanal.', 'Separe por vírgulas: 0 é domingo e 6 é sábado.', '1, 2, 3, 4, 5'],
    'agenda.diaMes': ['Dia do mês', 'Define o dia da recorrência mensal.', 'Informe um número de 1 a 31.', '15'],
    'agenda.timezone': ['Fuso horário', 'Define o fuso usado para calcular o agendamento.', 'Use um identificador de fuso reconhecido pelo servidor.', 'America/Manaus'],
    'agenda.destinatarios': ['Destinatários', 'Define as pessoas que recebem avisos pelo IA Talk.', 'Informe uma pessoa por linha: nome; telefone com DDI e DDD.', 'Ana; 5592999999999'],
    'agenda.talkModelo': ['Modelo do IA Talk', 'Usa o modelo de notícia para mensagens individuais e grupos do WhatsApp.', 'Crie o modelo pronto Notícia de sistema no IA Talk e autorize o canal e a aplicação.', 'Modelo msg_iaservice_noticia.'],
    'agenda.talkGrupos': ['Grupos do WhatsApp', 'Define grupos corporativos que recebem notícias pelo IA Talk.', 'Informe um código de integração por linha e autorize a aplicação no grupo.', 'noticias_suporte'],
    'agenda.grupos': ['Grupos de destinatários', 'Seleciona listas cadastradas no IA Command.', 'Marque as listas que devem receber os avisos.', 'Cada pessoa da lista recebe sua própria mensagem.']
  };
  const ajudaDialog = document.getElementById('ajuda-dialog');
  Object.entries(ajudas).forEach(([chave, dados]) => {
    const [formulario, campo] = chave.split('.');
    const controle = document.querySelector(`#${formulario} [name="${campo}"]`);
    const alvo = campo === 'grupos' ? document.querySelector('#agenda legend') : controle?.closest('label');
    if (!alvo) return;
    const botao = document.createElement('button');
    botao.type = 'button'; botao.className = 'ajuda-campo'; botao.textContent = '?';
    botao.setAttribute('aria-label', `Ajuda: ${dados[0]}`); botao.title = `Ajuda: ${dados[0]}`;
    botao.addEventListener('click', e => {
      e.preventDefault(); e.stopPropagation();
      document.getElementById('ajuda-titulo').textContent = dados[0];
      const corpo = document.getElementById('ajuda-conteudo'); corpo.replaceChildren();
      ['Para que serve', 'Como preencher', 'Exemplo'].forEach((titulo, i) => {
        const h = document.createElement('h3'); h.textContent = titulo;
        const p = document.createElement('p'); p.textContent = dados[i + 1]; corpo.append(h, p);
      });
      ajudaDialog.showModal();
    });
    if (controle && controle.parentElement === alvo && controle.type !== 'checkbox') alvo.insertBefore(botao, controle);
    else alvo.appendChild(botao);
  });
  document.getElementById('ajuda-fechar').addEventListener('click', () => ajudaDialog.close());
  document.getElementById('abrir-ajuda-whatsapp')?.addEventListener('click', () => document.getElementById('ajuda-whatsapp').showModal());
  document.getElementById('fechar-ajuda-whatsapp')?.addEventListener('click', () => document.getElementById('ajuda-whatsapp').close());
  function ativarAbaNoticias(nome) {
    // Só as abas (data-aba): Atualizar/Limpar/Publicar avulsa também usam o visual
    // de aba na barra, mas não podem trocar de aba nem esconder a lista.
    document.querySelectorAll('.noticias-tab[data-aba]').forEach(b => {
      const ativo = b.dataset.aba === nome;
      b.classList.toggle('ativo', ativo);
      b.setAttribute('aria-selected', String(ativo));
    });
    const pNoticias = document.getElementById('painel-aba-noticias');
    const pFontes = document.getElementById('painel-aba-fontes');
    const pRedes = document.getElementById('painel-aba-redes');
    const pModelos = document.getElementById('painel-aba-modelos');
    const pPublicar = document.getElementById('painel-publicar-redes');
    const pEditorModelo = document.getElementById('painel-editor-modelo');
    const pAvulsa = document.getElementById('painel-noticia-avulsa');
    if (pPublicar) pPublicar.hidden = true;
    if (pEditorModelo) pEditorModelo.hidden = true;
    if (pAvulsa) pAvulsa.hidden = true;
    const tabsBar = document.querySelector('.noticias-tabs');
    if (tabsBar) tabsBar.hidden = false;
    if (pNoticias) pNoticias.hidden = nome !== 'noticias';
    if (pFontes) pFontes.hidden = nome !== 'fontes';
    if (pRedes) pRedes.hidden = nome !== 'redes';
    if (pModelos) pModelos.hidden = nome !== 'modelos';
    if (nome === 'redes' && typeof window.carregarRedesSociais === 'function') window.carregarRedesSociais();
    if (nome === 'modelos' && typeof window.carregarModelosArte === 'function') window.carregarModelosArte();
  }
  window.ativarAbaNoticias = ativarAbaNoticias;
  window.redesenharNoticiasCards = desenharRegistros;
  document.querySelectorAll('.noticias-tab[data-aba]').forEach(b => b.addEventListener('click', () => ativarAbaNoticias(b.dataset.aba)));
  const menuNoticiasBtn = document.getElementById('menu-noticias-btn');
  const menuNoticiasLista = document.getElementById('menu-noticias-lista');
  if (menuNoticiasBtn && menuNoticiasLista) {
    const fecharMenuNoticias = () => {
      menuNoticiasLista.hidden = true;
      menuNoticiasBtn.setAttribute('aria-expanded', 'false');
    };
    menuNoticiasBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const abrir = menuNoticiasLista.hidden;
      menuNoticiasLista.hidden = !abrir;
      menuNoticiasBtn.setAttribute('aria-expanded', String(abrir));
    });
    menuNoticiasLista.addEventListener('click', () => fecharMenuNoticias());
    document.addEventListener('click', (ev) => {
      if (!menuNoticiasLista.hidden && !menuNoticiasBtn.contains(ev.target) && !menuNoticiasLista.contains(ev.target)) {
        fecharMenuNoticias();
      }
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && !menuNoticiasLista.hidden) fecharMenuNoticias();
    });
  }
  document.querySelectorAll('.lista-noticias').forEach(secao => {
    const botaoGrade = secao.querySelector('[data-tela-cheia-grade]');
    if (botaoGrade && window.IaServiceGrade) {
      window.IaServiceGrade.telaCheia(secao, botaoGrade);
      return;
    }
    const botao = secao.querySelector('.expandir');
    if (!botao) return;
    function rotular(ativo) {
      const icone = window.IaServiceGrade?.botaoIcone;
      if (!icone) { botao.textContent = ativo ? '⤢ Restaurar (Esc)' : '⛶ Tela cheia'; return; }
      icone(botao, ativo
        ? { icone: 'sair_tela_cheia', nome: 'Sair da tela cheia', dica: 'Sair da tela cheia (Esc)' }
        : { icone: 'tela_cheia', nome: 'Tela cheia', dica: 'Tela cheia: expandir a lista (Esc para voltar)' });
    }
    function alternar(ativo) {
      secao.classList.toggle('lista-cheia', ativo);
      rotular(ativo);
      botao.setAttribute('aria-pressed', String(ativo));
      window.dispatchEvent(new Event('resize'));
    }
    rotular(false);
    botao.setAttribute('aria-pressed', 'false');
    botao.addEventListener('click', () => alternar(!secao.classList.contains('lista-cheia')));
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && secao.classList.contains('lista-cheia')) alternar(false); });
  });
  const base = '/api/ia-service/noticias/fontes';
  const lista = document.getElementById('fontes');
  const mensagem = document.getElementById('mensagem');
  const editor = document.getElementById('editor');
  const form = document.getElementById('form');
  const agendaForm = document.getElementById('agenda');
  let gruposDisponiveis = [];
  let editando = null;
  let fontesCarregadas = [], registrosCarregados = [];
  const gruposNoticias=new Map(), gruposFontes=new Map();
  let existemMais = false;
  const filtroSistema = document.getElementById('filtro-sistema');
  const filtroSituacao = document.getElementById('filtro-situacao');
  const filtroTexto = document.getElementById('filtro-texto');
  filtroTexto?.addEventListener('focus', () => { filtroTexto.readOnly = false; }, { once: true });
  const filtroIdade = document.getElementById('filtro-idade');
  const filtroDataInicio = document.getElementById('filtro-data-inicio');
  const filtroDataFim = document.getElementById('filtro-data-fim');
  const criterioDias = document.getElementById('criterio-dias');
  if (criterioDias) {
    try { const salvo = localStorage.getItem('ias-noticias-idade-dias'); if (['5', '10', '15', '20', '30'].includes(salvo)) criterioDias.value = salvo; } catch (_) { /* preferência opcional */ }
  }
  function idadeNoticia(r) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.publicada_em || '')) return 'sem-data';
    const data = Date.parse(`${r.publicada_em}T00:00:00Z`);
    if (!Number.isFinite(data)) return 'sem-data';
    const hoje = new Date();
    const dataHoje = Date.UTC(hoje.getFullYear(), hoje.getMonth(), hoje.getDate());
    return (dataHoje - data) / 86400000 > Number(criterioDias?.value || 30) ? 'antiga' : 'nova';
  }
  async function api(url, options) {
    const r = await fetch(url, options);
    const bruto = await r.text();
    let corpo = {};
    if (bruto) {
      try { corpo = JSON.parse(bruto); }
      catch (_) { throw new Error(r.ok ? 'Resposta inesperada do servidor.' : `Servidor indisponível ou reiniciando (HTTP ${r.status}). Tente novamente em instantes.`); }
    }
    if (!r.ok) throw new Error(corpo.error || `Não foi possível concluir a operação (HTTP ${r.status}).`);
    return corpo;
  }
  function texto(tag, valor, classe) {
    const el = document.createElement(tag); el.textContent = valor; if (classe) el.className = classe; return el;
  }
  function enderecoSeguro(valor) {
    try { const u = new URL(valor); return u.protocol === 'https:' && !u.username && !u.password ? u.href : null; }
    catch (_) { return null; }
  }
  async function carregar() {
    try {
      fontesCarregadas = await api(base); atualizarSistemas(); desenharFontes();
    } catch (e) { mensagem.textContent = e.message; }
  }
  function atualizarSistemas() {
    if (!filtroSistema) return;
    const escolhido = filtroSistema.value;
    const sistemas = [...new Set([...fontesCarregadas, ...registrosCarregados].map(item => item.sistema).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    filtroSistema.replaceChildren(new Option('Todos os sistemas', ''), ...sistemas.map(s => new Option(s, s)));
    filtroSistema.value = sistemas.includes(escolhido) ? escolhido : '';
  }
  async function carregarSistemasDasFontes() {
    const sistemas = await api(base + '/sistemas');
    document.getElementById('sistemas-fonte')?.replaceChildren(...sistemas.map(nome => new Option(nome, nome)));
    return sistemas;
  }
  function abrirEditorFonte() {
    editor.showModal();
    carregarSistemasDasFontes().catch(() => {}); // O cadastro manual aceita o nome quando a lista estiver indisponível.
  }
  function atualizarBotaoGruposFontes() {
    const botao=document.getElementById('alternar-grupos-fontes');if(!botao)return;
    const grupos=[...lista.querySelectorAll('.grupo-fontes')],abertos=grupos.length>0&&grupos.every(g=>g.open);
    botao.disabled=!grupos.length;botao.textContent=abertos?'▾ Recolher sistemas':'▸ Expandir sistemas';botao.setAttribute('aria-expanded',String(abertos));
  }
  function desenharFontes() {
      const alternar=document.getElementById('alternar-fontes');
      if(alternar) { const ligar=fontesCarregadas.some(f=>!f.ativa); alternar.disabled=!fontesCarregadas.length; alternar.textContent=ligar?'Ligar fontes':'Desligar fontes'; alternar.title='Altera todas as fontes da empresa, inclusive as ocultas pelo filtro de sistema.'; }
      const fontes = fontesCarregadas.filter(f => !filtroSistema?.value || f.sistema === filtroSistema.value); lista.replaceChildren();
      if (!fontes.length) lista.append(texto('p', 'Nenhuma fonte cadastrada para esta empresa.', 'descricao'));
      const secoes=new Map();
      for (const f of fontes) {
        if(!secoes.has(f.sistema)) {const grupo=document.createElement('details');grupo.className='grupo-fontes';grupo.open=gruposFontes.get(f.sistema)===true;const quantidade=fontes.filter(item=>item.sistema===f.sistema).length;grupo.append(texto('summary',`${f.sistema} · ${quantidade} fonte(s)`));const grade=document.createElement('div');grade.className='cartoes';grupo.append(grade);grupo.addEventListener('toggle',()=>{gruposFontes.set(f.sistema,grupo.open);atualizarBotaoGruposFontes();});secoes.set(f.sistema,grade);lista.append(grupo);}
        const card = document.createElement('article'); card.className = 'cartao cartao-noticia cartao-fonte';
        const faixa=document.createElement('div'); faixa.className='noticia-cab'; faixa.append(texto('span',/protheus/i.test(f.sistema)?'\u25c8':'\u2726','noticia-icone'),texto('div',f.sistema,'etiqueta'));
        card.append(faixa, texto('h2', f.nome));
        const opcoes = f.opcoes || [];
        const descricaoAntiga = /^Feed RSS do (?:Instagram|LinkedIn) da (?:SoftExpert|TOTVS) filtrado por IA para publicações técnicas(?: do ERP Protheus)?\.$/i.test(f.observacao || '');
        if (!opcoes.length || (f.observacao && !descricaoAntiga)) {
          card.append(texto('p', f.observacao || 'Sem descrição cadastrada.', 'noticia-resumo'));
        }
        if (opcoes.length) {
          const selecoes = document.createElement('ul');
          for (const opcao of opcoes) selecoes.append(texto('li', opcao.nome));
          card.append(texto('strong', 'Opções no agendamento'), selecoes);
        }
        const urlFonte = enderecoSeguro(f.url); const link = texto('a', urlFonte || 'Endereço inválido'); if (urlFonte) link.href = urlFonte; link.title = 'Abrir fonte'; link.target = '_blank'; link.rel = 'noopener noreferrer';
        const editar = texto('button', 'Editar', 'btn'); editar.type = 'button';
        editar.addEventListener('click', () => {
          editando = f;
          for (const nome of ['sistema', 'nome', 'url', 'observacao']) form.elements[nome].value = f[nome] || '';
          // Sem isso o select abria em "Site ou feed técnico" e salvar apagava a rede social da fonte.
          if (form.elements.rede_social) form.elements.rede_social.value = f.rede_social || '';
          atualizarDicaTipoFonte();
          form.elements.ativa.checked = Boolean(f.ativa);
          form.elements.enviarSemData.checked = Boolean(f.enviar_sem_data);
          abrirEditorFonte();
        });
        const coletar = texto('button', 'Coletar agora', 'btn'); coletar.type = 'button'; coletar.title = 'Buscar publicações relacionadas nesta fonte';
        coletar.addEventListener('click', async () => {
          coletar.disabled = true; mensagem.textContent = 'Coleta em andamento. Isso pode levar alguns minutos.';
          try {
            const r = await api(`${base}/${f.id}/coletar`, { method: 'POST' });
            mensagem.textContent = `Coleta ${r.situacao}: ${r.total} registro(s) novo(s) ou atualizado(s), ${r.filaRestante} link(s) pendente(s), ${r.erros.length} aviso(s).`;
            const resultado = document.getElementById('resultado-coleta');
            if (resultado) {
              const conteudo=painelResultado(`${f.nome}: ${r.total} notícia(s) coletada(s).`);
              conteudo.append(texto('p', r.filaRestante ? `${r.filaRestante} página(s) aguardam a próxima coleta.` : 'A consulta desta fonte foi concluída.'));
              if(r.antigasIgnoradas) conteudo.append(texto('p',`${r.antigasIgnoradas} notícia(s) fora do período de ${r.periodoDias} dias não foram importadas.`));
              if(r.semDataAguardando) conteudo.append(texto('p',`${r.semDataAguardando} notícia(s) sem data foram importadas para consulta e aguardam autorização da fonte para envio.`));
              exibirAvisosColeta(conteudo, r.erros);
              if (!r.total) conteudo.append(texto('p', 'Nenhuma notícia nova encontrada. Publicações já importadas não são lidas novamente.'));
            }
          } catch (err) { mensagem.textContent = err.message; const resultado = document.getElementById('resultado-coleta'); if (resultado) resultado.textContent = `Não foi possível coletar ${f.nome}: ${err.message}`; }
          finally { coletar.disabled = false; await carregarRegistros(); }
        });
        const alternarFonte=texto('button',f.ativa?'⏸ Desligar':'▶ Ligar','btn'); alternarFonte.type='button'; alternarFonte.title=(f.ativa?'Desligar ':'Ligar ')+f.nome+(f.ativa?' (fica fora do agendamento e do Coletar Fontes)':' (volta ao agendamento e ao Coletar Fontes)'); alternarFonte.setAttribute('aria-label',alternarFonte.title);
        alternarFonte.addEventListener('click',async()=>{ alternarFonte.disabled=true; try { await api(`${base}/${f.id}/situacao`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({ativa:!f.ativa})}); await carregar(); mensagem.textContent=`Fonte “${f.nome}” ${f.ativa?'desligada: fica fora do agendamento e do Coletar Fontes':'ligada'}.`; } catch(err) { mensagem.textContent=err.message; alternarFonte.disabled=false; } });
        const situacao=texto('span',f.ativa?'Ligada':'Desligada','fonte-status '+(f.ativa?'fonte-ativa':'fonte-desligada'));
        const permiteSemData = Boolean(f.enviar_sem_data ?? f.enviarSemData);
        const semDataStatus=texto('span',permiteSemData?'Envia sem data':'Não envia sem data','fonte-sem-data '+(permiteSemData?'fonte-ativa':'fonte-desligada'));
        const badges=document.createElement('div'); badges.className='fonte-badges'; badges.append(situacao,semDataStatus);
        const excluir=texto('button','Excluir','btn'); excluir.type='button';
        excluir.addEventListener('click',async()=>{if(!window.confirm(`Confirma a exclusão da fonte “${f.nome}”? As notícias coletadas por ela e links pendentes também serão removidos.`))return;excluir.disabled=true;try{await api(`${base}/${f.id}`,{method:'DELETE'});fontesCarregadas=fontesCarregadas.filter(x=>x.id!==f.id);atualizarSistemas();desenharFontes();mensagem.textContent=`Fonte “${f.nome}” excluída.`;await carregar();await carregarRegistros();}catch(err){mensagem.textContent=err.message;mensagem.scrollIntoView({behavior:'smooth',block:'center'});excluir.disabled=false;}});
        const acoes=document.createElement('div'); acoes.className='acoes fonte-acoes'; acoes.append(editar,alternarFonte,coletar,excluir); link.className='fonte-link'; card.append(badges,link,acoes); secoes.get(f.sistema).append(card);
      }
      atualizarBotaoGruposFontes();
  }
  document.getElementById('alternar-grupos-fontes')?.addEventListener('click',()=>{const grupos=[...lista.querySelectorAll('.grupo-fontes')],abrir=!grupos.every(g=>g.open);for(const g of grupos)g.open=abrir;atualizarBotaoGruposFontes();});
  async function carregarRegistros() {
    try {
      const [registros, historico] = await Promise.all([api('/api/ia-service/noticias/registros'), api('/api/ia-service/noticias/coletas')]);
      registrosCarregados = registros; existemMais = registros.length === 200; atualizarSistemas(); desenharRegistros();
      const h = document.getElementById('historico'); h.replaceChildren();
      if (!historico.length) h.append(texto('p', 'Nenhuma coleta realizada.', 'descricao'));
      for (const r of historico) {
        const card = document.createElement('article'); card.className = 'cartao';
        card.append(texto('strong', `${r.situacao} · ${r.total} registro(s)`), texto('p', r.inicio, 'estado'), texto('p', r.mensagem, 'descricao')); h.append(card);
      }
      return true;
    } catch (e) { mensagem.textContent = e.message; return false; }
  }
  function atualizarBotaoSistemas() {
    const botao=document.getElementById('alternar-sistemas'); if(!botao)return;
    const grupos=[...document.querySelectorAll('#registros .grupo-noticias')], todosAbertos=grupos.length>0&&grupos.every(g=>g.open);
    botao.disabled=grupos.length===0; botao.textContent=todosAbertos?'▾ Recolher sistemas':'▸ Expandir sistemas'; botao.setAttribute('aria-expanded',String(todosAbertos));
  }
  function chaveDataNoticia(v) { return /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : ''; }
  function compararNoticiasPorDataDesc(a, b) {
    const da = chaveDataNoticia(a.publicada_em), db = chaveDataNoticia(b.publicada_em);
    if (da === db) return 0;
    if (!da) return 1;
    if (!db) return -1;
    return db < da ? -1 : 1;
  }
  function desenharRegistros() {
      const area = document.getElementById('registros'); area.replaceChildren();
      const termo = (filtroTexto?.value || '').trim().toLocaleLowerCase('pt-BR');
      const dataIni = filtroDataInicio?.value || '', dataFim = filtroDataFim?.value || '';
      const registros = registrosCarregados.filter(r => {
        if (/totvs\s+protheus/i.test(r.sistema) &&
            !/protheus|\/display\/(?:public\/)?PROT(?:\/|\?)/i.test(`${r.titulo} ${r.url}`) &&
            !/\bprotheus\b/i.test(r.conteudo || '')) return false;
        if (filtroSistema?.value && r.sistema !== filtroSistema.value) return false;
        if (filtroSituacao?.value !== 'todas' && (filtroSituacao?.value === 'inativas' ? r.ativa !== 0 : r.ativa === 0)) return false;
        if (filtroIdade?.value && filtroIdade.value !== 'todas' && filtroIdade.value !== idadeNoticia(r)) return false;
        if (dataIni || dataFim) {
          const pub = chaveDataNoticia(r.publicada_em);
          if (!pub || (dataIni && pub < dataIni) || (dataFim && pub > dataFim)) return false;
        }
        if (termo && !`${r.titulo} ${r.fonte} ${r.conteudo}`.toLocaleLowerCase('pt-BR').includes(termo)) return false;
        return true;
      });
      const total = document.getElementById('total-noticias'); if (total) total.textContent = `${registros.length} notícia(s) exibida(s)`;
      const mais = document.getElementById('mais-noticias'); if (mais) mais.hidden = !existemMais;
      const aviso = document.getElementById('aviso-limite'); if (aviso) aviso.hidden = !existemMais;
      if (!registros.length) area.append(texto('p', 'Nenhuma notícia encontrada para os filtros selecionados.', 'descricao'));
      const gruposPorSistema = new Map();
      for (const r of registros) {
        if (!gruposPorSistema.has(r.sistema)) gruposPorSistema.set(r.sistema, []);
        gruposPorSistema.get(r.sistema).push(r);
      }
      const secoes = new Map();
      for (const [sistema, listaSistema] of gruposPorSistema) {
        listaSistema.sort(compararNoticiasPorDataDesc);
        const grupo = document.createElement('details'); grupo.className = 'grupo-noticias'; grupo.open = gruposNoticias.get(sistema) === true;
        grupo.append(texto('summary', `${sistema} · ${listaSistema.length} notícia(s)`));
        const grade = document.createElement('div'); grade.className = 'cartoes'; grupo.append(grade);
        grupo.addEventListener('toggle', () => { gruposNoticias.set(sistema, grupo.open); atualizarBotaoSistemas(); });
        secoes.set(sistema, grade); area.append(grupo);
      }
      for (const [sistema, listaSistema] of gruposPorSistema) for (const r of listaSistema) {
        const card = document.createElement('article'); card.className = 'cartao';
        card.classList.add('cartao-noticia');
        const detalhes = document.createElement('details');
        detalhes.append(texto('summary', 'Conteúdo e documentos'), texto('p', r.conteudo, 'descricao'));
        const documentos = document.createElement('div'); documentos.className = 'documentos';
        documentos.append(texto('strong', 'Links e documentos da publicação'));
        let quantidadeLinks = 0;
        for (const l of r.links) {
          const url = enderecoSeguro(l.url); if (!url) continue;
          const a = texto('a', l.titulo); a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
          documentos.append(a); quantidadeLinks++;
        }
        if (!quantidadeLinks) documentos.append(texto('p', 'Nenhum documento ou link adicional encontrado. Consulte a publicação original.', 'estado'));
        else documentos.append(texto('p', 'Os links abrem os documentos na fonte original.', 'estado'));
        detalhes.append(documentos);
        const urlOriginal = enderecoSeguro(r.url);
        let data = /^\d{4}-\d{2}-\d{2}$/.test(r.publicada_em || '') ? r.publicada_em.split('-').reverse().join('/') : 'Data não informada pela fonte';
        const hora=/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(r.publicada_data_hora||'');
        if(hora && hora[1]===r.publicada_em) {const fuso=hora[3]?.toUpperCase()==='Z'?'UTC':hora[3]?`UTC${hora[3]}`:'fuso não informado';data+=`, ${hora[2]} (${fuso})`;}
        const idade = { nova: 'Nova', antiga: 'Antiga', 'sem-data': 'Sem data' }[idadeNoticia(r)];
        const metadados = texto('div', `Fonte: ${r.fonte} · ${data} · ${idade} · ${r.ativa === 0 ? 'Inativa' : 'Ativa'}`, 'metadados');
        const acoes = document.createElement('div'); acoes.className = 'acoes';
        const situacao = texto('button', r.ativa === 0 ? 'Reativar notícia' : 'Inativar notícia', 'btn'); situacao.type = 'button';
        situacao.addEventListener('click', async () => {
          situacao.disabled = true;
          try { await api(`/api/ia-service/noticias/registros/${r.id}/situacao`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ativa: r.ativa === 0 }) }); r.ativa = r.ativa === 0 ? 1 : 0; mensagem.textContent = r.ativa ? 'Notícia reativada.' : 'Notícia inativada. Use o filtro de situação para encontrá-la.'; desenharRegistros(); }
          catch (e) { mensagem.textContent = e.message; situacao.disabled = false; }
        });
        const btnPublicar = texto('button', '📣 Publicar nas redes', 'btn'); btnPublicar.type = 'button';
        btnPublicar.addEventListener('click', () => {
          if (typeof window.abrirPublicacaoRedes === 'function') window.abrirPublicacaoRedes(r);
        });
        acoes.append(btnPublicar, situacao);
        const faixa=document.createElement('div'); faixa.className='noticia-cab';
        const urlFonte = enderecoSeguro(r.fonte_url);
        const fonteTag = urlFonte ? texto('a', r.fonte, 'etiqueta-fonte') : texto('span', r.fonte, 'etiqueta-fonte');
        if (urlFonte) { fonteTag.href = urlFonte; fonteTag.target = '_blank'; fonteTag.rel = 'noopener noreferrer'; }
        fonteTag.title = `Fonte cadastrada: ${r.fonte}`;
        faixa.append(texto('span',/protheus/i.test(r.sistema)?'◈':'✦','noticia-icone'),texto('div',r.sistema,'etiqueta'), fonteTag);
        const redesPub = window._noticiasPublicadasMapa?.[r.id];
        if (Array.isArray(redesPub) && redesPub.length) {
          faixa.append(texto('span', `Publicado: ${redesPub.join(', ')}`, 'badge-publicado'));
        }
        if (urlOriginal) {
          const linkTopo = document.createElement('a');
          linkTopo.className = 'link-original-topo';
          linkTopo.href = urlOriginal;
          linkTopo.target = '_blank';
          linkTopo.rel = 'noopener noreferrer';
          linkTopo.title = 'Abrir publicação original no site da fonte (nova aba)';
          linkTopo.setAttribute('aria-label', 'Abrir publicação original');
          linkTopo.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6"/><path d="M10 14 21 3"/></svg>';
          faixa.append(linkTopo);
        }
        // resumoCartao vem do servidor já sem o menu/navegação da página de origem.
        const trecho=String(r.resumoCartao||r.conteudo||'').trim().replace(/\s+/g,' '); const resumo=trecho ? (trecho.length>210?`${trecho.slice(0,207).trimEnd()}…`:trecho) : 'Resumo não disponibilizado pela fonte.';
        card.append(faixa, texto('h2', r.titulo), texto('p',resumo,'noticia-resumo'), metadados);
        if(r.aguarda_data) card.append(texto('p','Sem data: aguardando autorização da fonte para envio.','estado'));
        if (r.conteudo_limitado) card.append(texto('p', 'Conteúdo ou links foram limitados. Consulte a fonte original.', 'estado'));
        card.append(detalhes, acoes); secoes.get(r.sistema).append(card);
      }
      atualizarBotaoSistemas();
  }
  filtroSistema?.addEventListener('change', () => { desenharFontes(); desenharRegistros(); });
  filtroSituacao?.addEventListener('change', desenharRegistros);
  filtroTexto?.addEventListener('input', desenharRegistros);
  document.getElementById('alternar-sistemas')?.addEventListener('click',()=>{const grupos=[...document.querySelectorAll('#registros .grupo-noticias')], abrir=!grupos.every(g=>g.open); for(const g of grupos)g.open=abrir; atualizarBotaoSistemas();});
  filtroIdade?.addEventListener('change', desenharRegistros);
  filtroDataInicio?.addEventListener('change', desenharRegistros);
  filtroDataFim?.addEventListener('change', desenharRegistros);
  criterioDias?.addEventListener('change', () => { try { localStorage.setItem('ias-noticias-idade-dias', criterioDias.value); } catch (_) { /* preferência opcional */ } desenharRegistros(); });
  document.getElementById('mais-noticias')?.addEventListener('click', async e => {
    const botao = e.currentTarget; botao.disabled = true;
    try {
      const proximos = await api(`/api/ia-service/noticias/registros?offset=${registrosCarregados.length}`);
      const ids = new Set(registrosCarregados.map(r => r.id));
      registrosCarregados.push(...proximos.filter(r => !ids.has(r.id)));
      existemMais = proximos.length === 200; atualizarSistemas(); desenharRegistros();
    } catch (err) { mensagem.textContent = err.message; }
    finally { botao.disabled = false; }
  });
  async function carregarAgenda() {
    try {
      const a = await api('/api/ia-service/noticias/agenda');
      agendaForm.elements.ativa.checked = a.ativa;
      agendaForm.elements.intervaloMinutos.value = a.intervaloMinutos;
      agendaForm.elements.tipo.value = a.tipo;
      agendaForm.elements.horarios.value = (a.horario.times || []).join(', ');
      agendaForm.elements.dias.value = (a.horario.weekdays || []).join(', ');
      agendaForm.elements.diaMes.value = a.horario.month_day || 1;
      agendaForm.elements.timezone.value = a.timezone;
      agendaForm.elements.destinatarios.value = a.destinatarios.map(d => `${d.nome}; ${d.telefone}`).join('\n');
      agendaForm.elements.talkModelo.checked = !!a.talkModelo;
      agendaForm.elements.talkGrupos.value = (a.talkGrupos || []).join('\n');
      const area = document.getElementById('grupos'); area.replaceChildren();
      try {
        gruposDisponiveis = await api('/api/ia-service/noticias/grupos');
        for (const grupo of gruposDisponiveis) {
          const label = document.createElement('label'); const cb = document.createElement('input');
          cb.type = 'checkbox'; cb.name = 'grupo'; cb.value = String(grupo.id); cb.checked = a.grupos.includes(String(grupo.id)); cb.style.cssText = 'display:inline;width:auto;margin-right:6px';
          label.append(cb, document.createTextNode(grupo.nome)); area.append(label, document.createElement('br'));
        }
        if (!gruposDisponiveis.length) area.textContent = 'Nenhum grupo ativo cadastrado.';
      } catch (_) { area.textContent = 'Grupos indisponíveis. O cadastro atual será preservado.'; gruposDisponiveis = null; }
      agendaForm.dataset.gruposAnteriores = JSON.stringify(a.grupos);
      document.getElementById('proxima').textContent = a.proximaEm ? `Próxima execução: ${new Date(a.proximaEm).toLocaleString('pt-BR')}` : 'Agendamento desligado.';
      if (visao !== 'historico') return;
      const envios = await api('/api/ia-service/noticias/envios');
      const areaEnvios = document.getElementById('envios'); areaEnvios.replaceChildren();
      for (const [tipo, itens] of Object.entries(envios)) for (const item of itens) {
        const card = document.createElement('article'); card.className = 'cartao';
        card.append(texto('strong', `${item.tipo || tipo} · notícia #${item.registro_id} · ${item.situacao}`), texto('p', [item.agenda_nome, item.nome, item.telefone].filter(Boolean).join(' · '), 'descricao'), texto('p', item.resultado || item.erro || '', 'descricao'), texto('p', item.atualizado_em, 'estado')); areaEnvios.append(card);
      }
    } catch (e) { mensagem.textContent = e.message; }
  }
  agendaForm.onsubmit = async e => {
    e.preventDefault();
    try {
      const linhas = agendaForm.elements.destinatarios.value.split('\n').map(x => x.trim()).filter(Boolean);
      const destinatarios = linhas.map(linha => { const [nome, telefone] = linha.split(';'); return { nome, telefone }; });
      const grupos = gruposDisponiveis ? [...document.querySelectorAll('#grupos input:checked')].map(cb => cb.value) : JSON.parse(agendaForm.dataset.gruposAnteriores || '[]');
      const horario = { times: agendaForm.elements.horarios.value.split(',').map(s => s.trim()).filter(Boolean), weekdays: agendaForm.elements.dias.value.split(',').map(s => s.trim()).filter(Boolean).map(Number), month_day: Number(agendaForm.elements.diaMes.value) };
      const talkModelo = agendaForm.elements.talkModelo.checked;
      const talkGrupos = agendaForm.elements.talkGrupos.value.split('\n').map(s => s.trim()).filter(Boolean);
      await api('/api/ia-service/noticias/agenda', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ativa: agendaForm.elements.ativa.checked, intervaloMinutos: Number(agendaForm.elements.intervaloMinutos.value), tipo: agendaForm.elements.tipo.value, timezone: agendaForm.elements.timezone.value, horario, destinatarios, grupos, talkModelo, talkGrupos }) });
      mensagem.textContent = 'Agendamento salvo.'; await carregarAgenda();
    } catch (err) { mensagem.textContent = err.message; }
  };
  document.getElementById('sincronizar-envios').onclick = async () => {
    try { const r = await api('/api/ia-service/noticias/envios/sincronizar', { method: 'POST' }); mensagem.textContent = `${r.consultadas} mensagem(ns) consultada(s); ${r.indisponiveis || 0} sem situação disponível.`; await carregarAgenda(); }
    catch (e) { mensagem.textContent = e.message; }
  };
  // A dica abaixo de "Tipo de fonte" acompanha a opção escolhida.
  const DICAS_TIPO_FONTE = {
    '': 'Informe a página de novidades, a documentação ou o feed (RSS, Atom ou JSON Feed) do fornecedor.',
    linkedin: 'Informe a URL do feed do perfil do LinkedIn (RSS, Atom ou JSON Feed), por exemplo gerado pelo rss.app.',
    instagram: 'Informe a URL do perfil (ex.: https://www.instagram.com/softexpert/), lida pela API oficial com a conta da aba Redes Sociais, ou a URL de um feed RSS do perfil.'
  };
  function atualizarDicaTipoFonte() {
    const dica = document.getElementById('dica-tipo-fonte');
    if (dica && form.elements.rede_social) dica.textContent = DICAS_TIPO_FONTE[form.elements.rede_social.value] ?? DICAS_TIPO_FONTE[''];
  }
  form.elements.rede_social?.addEventListener('change', atualizarDicaTipoFonte);
  document.getElementById('nova').onclick = () => { editando = null; form.reset(); atualizarDicaTipoFonte(); abrirEditorFonte(); };
  document.getElementById('limpar-noticias')?.addEventListener('click',()=>{
    const sistemasDisponiveis = [...new Set([...fontesCarregadas, ...registrosCarregados].map(item => item.sistema).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const dialog=document.createElement('dialog'); dialog.className='limpeza-dialog'; dialog.innerHTML='<form method="dialog"><h2>Limpar notícias</h2><p>Escolha os sistemas e todas as notícias ou um período pela data de publicação. Notícias sem data só são incluídas na limpeza total. Os envios pendentes serão removidos; o histórico de execuções será preservado. A coleta futura poderá importar as notícias novamente.</p><div class="desativar-bloco"><strong>1. Sistemas</strong><label class="limpeza-todas"><input type="checkbox" name="todosSistemas" checked> <span>Todos os sistemas</span></label><div class="desativar-sistemas" data-sistemas></div></div><div class="desativar-bloco"><strong>2. Período</strong><label class="limpeza-todas"><input type="checkbox" name="todas"> <span>Limpar todas as notícias</span></label><div class="limpeza-datas" style="margin:10px 0 0"><label>Publicadas a partir de<input name="inicio" type="date"></label><label>Até<input name="fim" type="date"></label></div></div><p class="estado" data-erro role="alert" style="color:var(--error,#dc2626);font-weight:600"></p><div class="acoes"><button type="button" class="btn" data-cancelar>Cancelar</button><button type="submit" class="btn btn-primary">Limpar notícias</button></div></form>';
    const lerSistemas = montarSeletorSistemas(dialog, sistemasDisponiveis);
    const erroLimpeza = dialog.querySelector('[data-erro]');
    document.body.append(dialog); dialog.addEventListener('close',()=>dialog.remove()); dialog.querySelector('[data-cancelar]').onclick=()=>dialog.close();
    dialog.querySelector('form').onsubmit=async ev=>{ev.preventDefault(); erroLimpeza.textContent=''; const campos=ev.currentTarget.elements, sel=lerSistemas(); if(!sel.todos && !sel.sistemas.length){erroLimpeza.textContent='Selecione ao menos um sistema ou marque Todos os sistemas.';return;} const dados={todas:campos.todas.checked,inicio:campos.inicio.value,fim:campos.fim.value}; if(!sel.todos) dados.sistemas=sel.sistemas; if(!dados.todas&&(!dados.inicio||!dados.fim||dados.inicio>dados.fim)){erroLimpeza.textContent='Informe um período válido ou marque todas as notícias.';return;} if(!window.confirm('Confirma a remoção das notícias e dos envios pendentes selecionados? A próxima coleta poderá importá-las novamente.'))return; const botao=ev.submitter;botao.disabled=true;try{const r=await api('/api/ia-service/noticias/registros/limpar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(dados)});dialog.close();mensagem.textContent=`${r.removidas} notícia(s) removida(s). Execute a coleta com as fontes desejadas ativas.`;await carregarRegistros();}catch(e){erroLimpeza.textContent=e.message;botao.disabled=false;}}; dialog.showModal();
  });
  function montarSeletorSistemas(dialog, listaSistemas) {
    const areaSistemas = dialog.querySelector('[data-sistemas]');
    const cbTodosSistemas = dialog.querySelector('input[name=todosSistemas]');
    if (!listaSistemas.length) areaSistemas.append(texto('span', 'Nenhum sistema carregado.', 'estado'));
    for (const s of listaSistemas) {
      const lbl = document.createElement('label');
      const cb = document.createElement('input');
      cb.type = 'checkbox'; cb.name = 'sistema'; cb.value = s; cb.checked = true; cb.disabled = true;
      lbl.append(cb, document.createTextNode(s));
      areaSistemas.append(lbl);
    }
    const cbsSistemas = () => [...areaSistemas.querySelectorAll('input[name=sistema]')];
    cbTodosSistemas.addEventListener('change', () => {
      const todos = cbTodosSistemas.checked;
      for (const cb of cbsSistemas()) { cb.disabled = todos; if (todos) cb.checked = true; }
    });
    return () => {
      if (cbTodosSistemas.checked) return { todos: true, sistemas: [] };
      const escolhidos = cbsSistemas().filter(c => c.checked).map(c => c.value);
      return { todos: false, sistemas: escolhidos };
    };
  }
  document.getElementById('desativar-noticias')?.addEventListener('click', () => {
    const sistemasDisponiveis = [...new Set([...fontesCarregadas, ...registrosCarregados].map(item => item.sistema).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const dialog = document.createElement('dialog');
    dialog.className = 'limpeza-dialog';
    dialog.innerHTML = '<form method="dialog"><h2>Desativar notícias</h2><p>Escolha os sistemas e o critério para desativar notícias ativas. Elas continuam salvas no filtro de inativas e não são reimportadas.</p><div class="desativar-bloco"><strong>1. Sistemas</strong><label class="limpeza-todas"><input type="checkbox" name="todosSistemas" checked> <span>Todos os sistemas</span></label><div class="desativar-sistemas" data-sistemas></div></div><div class="desativar-bloco"><strong>2. Critério</strong><label class="limpeza-todas"><input type="checkbox" name="todas"> <span>Desativar todas as notícias</span></label><label class="limpeza-todas"><input type="checkbox" name="semData"> <span>Desativar notícias sem data</span></label><div class="limpeza-datas" style="margin:10px 0 0"><label>Publicadas a partir de<input name="inicio" type="date"></label><label>Até<input name="fim" type="date"></label></div></div><div class="acoes"><button type="button" class="btn" data-cancelar>Cancelar</button><button type="submit" class="btn btn-primary">Desativar notícias</button></div></form>';
    const lerSistemas = montarSeletorSistemas(dialog, sistemasDisponiveis);
    document.body.append(dialog);
    dialog.addEventListener('close', () => dialog.remove());
    dialog.querySelector('[data-cancelar]').onclick = () => dialog.close();
    const formDesativar = dialog.querySelector('form');
    const cbTodas = formDesativar.elements.todas;
    const cbSemData = formDesativar.elements.semData;
    const dtInicio = formDesativar.elements.inicio;
    const dtFim = formDesativar.elements.fim;
    const alternarOpcoes = () => {
      const bloquear = cbTodas.checked;
      cbSemData.disabled = bloquear;
      dtInicio.disabled = bloquear;
      dtFim.disabled = bloquear;
    };
    cbTodas.addEventListener('change', alternarOpcoes);
    formDesativar.onsubmit = async ev => {
      ev.preventDefault();
      const sel = lerSistemas();
      if (!sel.todos && !sel.sistemas.length) { mensagem.textContent = 'Selecione ao menos um sistema ou marque Todos os sistemas.'; return; }
      const dados = { todas: cbTodas.checked, semData: cbSemData.checked, inicio: dtInicio.value, fim: dtFim.value, ...(sel.sistemas.length ? { sistemas: sel.sistemas } : {}) };
      const temPeriodo = Boolean(dados.inicio || dados.fim);
      if (!dados.todas && !dados.semData && !temPeriodo) { mensagem.textContent = 'Escolha ao menos uma opção para desativar.'; return; }
      if (!dados.todas && temPeriodo && (!dados.inicio || !dados.fim || dados.inicio > dados.fim)) { mensagem.textContent = 'Informe um período válido (data inicial e final).'; return; }
      if (!window.confirm('Confirma a desativação das notícias selecionadas?')) return;
      const botao = ev.submitter; botao.disabled = true;
      try {
        const r = await api('/api/ia-service/noticias/registros/desativar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dados) });
        dialog.close();
        mensagem.textContent = `${r.desativadas} notícia(s) desativada(s).`;
        await carregarRegistros();
      } catch (e) { mensagem.textContent = e.message; botao.disabled = false; }
    };
    dialog.showModal();
  });
  function painelResultado(titulo) { const area=document.getElementById('resultado-coleta'), detalhes=document.createElement('details'), fechar=texto('button','Fechar','btn pequeno'); detalhes.open=true; detalhes.append(texto('summary',titulo)); fechar.type='button'; fechar.addEventListener('click',()=>{area.replaceChildren();mensagem.textContent='';}); area.replaceChildren(fechar,detalhes); return detalhes; }
  function criarProgressoColeta(detalhes, totalFontes) {
    const wrap = document.createElement('div'); wrap.className = 'coleta-progresso ativa';
    const info = document.createElement('div'); info.className = 'coleta-progresso-info';
    const textoStatus = texto('span', `⏳ Iniciando coleta de ${totalFontes} fonte(s)...`);
    const textoPct = texto('span', '0%');
    info.append(textoStatus, textoPct);
    const trilho = document.createElement('div'); trilho.className = 'coleta-progresso-trilho'; trilho.setAttribute('role', 'progressbar'); trilho.setAttribute('aria-valuemin', '0'); trilho.setAttribute('aria-valuemax', '100'); trilho.setAttribute('aria-valuenow', '0');
    const barra = document.createElement('div'); barra.className = 'coleta-progresso-barra';
    trilho.append(barra); wrap.append(info, trilho); detalhes.append(wrap);
    return {
      etapa(atual, nome) {
        const pct = totalFontes ? Math.round(((atual - 1) / totalFontes) * 100) : 0;
        textoStatus.textContent = `⏳ Processando fonte ${atual} de ${totalFontes}: ${nome}...`;
        textoPct.textContent = `${pct}%`;
        barra.style.width = `${Math.max(4, pct)}%`;
        trilho.setAttribute('aria-valuenow', String(pct));
      },
      avancar(concluidas) {
        const pct = totalFontes ? Math.round((concluidas / totalFontes) * 100) : 100;
        textoPct.textContent = `${pct}%`;
        barra.style.width = `${pct}%`;
        trilho.setAttribute('aria-valuenow', String(pct));
      },
      concluir(resumo) {
        wrap.classList.remove('ativa');
        textoStatus.textContent = `✅ ${resumo}`;
        textoPct.textContent = '100%';
        barra.style.width = '100%';
        trilho.setAttribute('aria-valuenow', '100');
      }
    };
  }
  function exibirAvisosColeta(destino, erros) {
    const grupos = new Map();
    for (const erro of erros) {
      const m = /^(https:\/\/tdn\.totvs\.com\/\S+): (HTTP 403\b.*)$/.exec(erro);
      if (!m) {
        destino.append(texto('div', erro));
        continue;
      }
      if (!grupos.has(m[2])) grupos.set(m[2], []);
      grupos.get(m[2]).push(m[1]);
    }
    for (const [motivo, urls] of grupos) {
      const detalhes = document.createElement('details');
      detalhes.append(texto('summary', `TDN recusou o acesso a ${urls.length} página(s) (HTTP 403). Ver links`));
      const lista = document.createElement('ul');
      for (const url of urls) lista.append(texto('li', url));
      detalhes.append(texto('p', motivo), lista);
      destino.append(detalhes);
    }
  }
  async function executarColetaLote(botao, listaFontes, tituloPainel, desligadas = []) {
    botao.disabled = true;
    const resultado = painelResultado(tituloPainel);
    const progresso = criarProgressoColeta(resultado, listaFontes.length);
    const listaResultados = document.createElement('ul'); resultado.append(listaResultados);
    if (desligadas.length) resultado.append(texto('p', `Fonte(s) desligada(s), não coletada(s): ${desligadas.map(f => f.nome).join(', ')}.`, 'estado'));
    let total = 0, avisos = 0;
    try {
      for (const [i, fonte] of listaFontes.entries()) {
        mensagem.textContent = `Coletando fonte ${i + 1} de ${listaFontes.length}: ${fonte.nome}.`;
        progresso.etapa(i + 1, fonte.nome);
        try {
          const r = await api(`${base}/${fonte.id}/coletar`, { method: 'POST' });
          total += r.total; avisos += r.erros.length;
          const item = texto('li', `${fonte.nome}: ${r.total} registro(s); ${r.filaRestante} link(s) pendente(s).${r.antigasIgnoradas ? ` ${r.antigasIgnoradas} fora do período de ${r.periodoDias} dias.` : ''}${r.semDataAguardando ? ` ${r.semDataAguardando} sem data aguardam autorização para envio.` : ''}`);
          exibirAvisosColeta(item, r.erros);
          listaResultados.append(item);
        } catch (err) { avisos++; listaResultados.append(texto('li', `${fonte.nome}: ${err.message}`)); }
        progresso.avancar(i + 1);
      }
      progresso.concluir(`Coleta concluída (${listaFontes.length} de ${listaFontes.length} fonte(s)) · ${total} registro(s), ${avisos} aviso(s).`);
      mensagem.textContent = `Coleta concluída: ${total} registro(s) novo(s) ou atualizado(s), ${avisos} aviso(s). A coleta manual não envia mensagens imediatamente.`;
      await carregarRegistros();
    } finally { botao.disabled = false; }
  }
  document.getElementById('coletar-todos')?.addEventListener('click', async e => {
    const botao = e.currentTarget;
    const sistemasDisponiveis = [...new Set(fontesCarregadas.map(f => f.sistema).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    let configAtual = { periodoDias: 30, periodoChatDias: 10 };
    try { configAtual = await api('/api/ia-service/noticias/configuracao'); } catch (err) { mensagem.textContent = err.message; return; }
    const opcoesDias = '<option value="5">5 dias</option><option value="10">10 dias</option><option value="15">15 dias</option><option value="20">20 dias</option><option value="30">30 dias</option>';
    const dialog = document.createElement('dialog');
    dialog.className = 'limpeza-dialog';
    dialog.id = 'modal-coletar-fontes';
    dialog.innerHTML = `<form method="dialog"><header class="fonte-editor-cab"><div><h2>Coletar fontes e configurar período</h2><p class="editor-sub">Escolha os sistemas para coletar agora e ajuste os períodos válidos para toda a empresa.</p></div></header><div class="desativar-bloco"><strong>1. Sistemas</strong><label class="limpeza-todas"><input type="checkbox" name="todosSistemas" checked> <span>Todos os sistemas</span></label><div class="desativar-sistemas" data-sistemas></div></div><div class="desativar-bloco"><strong>2. Configuração de período</strong><div class="coleta-periodos-grid"><label>Importar notícias publicadas nos últimos<select name="periodoDias">${opcoesDias}</select></label><label>Exibir no Chat por padrão os últimos<select name="periodoChatDias">${opcoesDias}</select></label></div><p class="estado" style="margin:8px 0 0">Notícias sem data são exibidas para consulta e só entram na fila se a fonte permitir o envio sem data.</p></div><p class="estado" data-erro role="alert" style="color:var(--error,#dc2626);font-weight:600"></p><div class="acoes"><button type="button" class="btn" data-cancelar>Cancelar</button><button type="button" class="btn" data-salvar-config>Salvar configuração</button><button type="submit" class="btn btn-primary"${fontesCarregadas.length ? '' : ' disabled'}>Iniciar coleta</button></div></form>`;
    const lerSistemas = montarSeletorSistemas(dialog, sistemasDisponiveis);
    const formColeta = dialog.querySelector('form');
    formColeta.elements.periodoDias.value = String(configAtual.periodoDias || 30);
    formColeta.elements.periodoChatDias.value = String(configAtual.periodoChatDias || 10);
    const erroEl = dialog.querySelector('[data-erro]');
    document.body.append(dialog);
    dialog.addEventListener('close', () => dialog.remove());
    dialog.querySelector('[data-cancelar]').onclick = () => dialog.close();
    const salvarConfiguracao = async () => {
      erroEl.textContent = '';
      return api('/api/ia-service/noticias/configuracao', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          periodoDias: Number(formColeta.elements.periodoDias.value),
          periodoChatDias: Number(formColeta.elements.periodoChatDias.value),
        }),
      });
    };
    dialog.querySelector('[data-salvar-config]').onclick = async ev => {
      const b = ev.currentTarget; b.disabled = true;
      try {
        const p = await salvarConfiguracao();
        dialog.close();
        mensagem.textContent = `Período atualizado: coleta de ${p.periodoDias} dias e exibição no Chat de ${p.periodoChatDias ?? 10} dias.`;
      } catch (err) { erroEl.textContent = err.message; b.disabled = false; }
    };
    formColeta.onsubmit = async ev => {
      ev.preventDefault();
      const sel = lerSistemas();
      if (!sel.todos && !sel.sistemas.length) { erroEl.textContent = 'Selecione ao menos um sistema ou marque Todos os sistemas.'; return; }
      const doSistema = sel.todos ? [...fontesCarregadas] : fontesCarregadas.filter(f => sel.sistemas.includes(f.sistema));
      if (!doSistema.length) { erroEl.textContent = 'Nenhuma fonte encontrada para os sistemas selecionados.'; return; }
      // Fonte desligada fica fora da coleta em lote; "Coletar agora" no cartão continua disponível para teste.
      const listaFontes = doSistema.filter(f => f.ativa);
      const desligadas = doSistema.filter(f => !f.ativa);
      if (!listaFontes.length) { erroEl.textContent = 'Todas as fontes selecionadas estão desligadas. Ligue a fonte ou use “Coletar agora” no cartão dela.'; return; }
      const bSubmit = ev.submitter; if (bSubmit) bSubmit.disabled = true;
      try {
        await salvarConfiguracao();
        dialog.close();
        await executarColetaLote(botao, listaFontes, sel.todos ? 'Coleta de todas as fontes' : `Coleta: ${sel.sistemas.join(', ')}`, desligadas);
      } catch (err) { erroEl.textContent = err.message; if (bSubmit) bSubmit.disabled = false; }
    };
    dialog.showModal();
  });
  document.getElementById('cancelar').onclick = () => editor.close();
  const buscaFontes=document.getElementById('busca-fontes'), formBusca=document.getElementById('form-busca-fontes'), resultadosBusca=document.getElementById('busca-fontes-resultados'), estadoBusca=document.getElementById('busca-fontes-estado'), adicionarFontes=document.getElementById('adicionar-fontes');
  const OUTRO_SISTEMA = ' ';
  function atualizarCampoOutroSistema() {
    const campo = formBusca.elements.nomeSistema;
    const outro = formBusca.elements.sistema.value === OUTRO_SISTEMA;
    campo.closest('label').hidden = !outro;
    campo.disabled = !outro;
    campo.required = outro;
  }
  let encontradas=[], sistemaPesquisado='', revisaoBusca=0, aberturaBusca=0;
  document.getElementById('buscar-fontes')?.addEventListener('click', async () => {
    const abertura = ++aberturaBusca;
    const seletor = formBusca.elements.sistema;
    const eraOutro = seletor.value === OUTRO_SISTEMA;
    const escolhido = eraOutro ? formBusca.elements.nomeSistema.value.trim() : seletor.value || filtroSistema?.value || '';
    const botao = formBusca.querySelector('[type=submit]');
    revisaoBusca++;
    encontradas = [];
    seletor.replaceChildren(new Option('Selecione o sistema', ''));
    atualizarCampoOutroSistema();
    const contagemBusca = document.getElementById('busca-fontes-contagem');
    const vazioBusca = () => {
      const p = texto('p', 'Selecione um sistema acima e clique em Buscar fontes para ver sugestões.', 'busca-vazio');
      resultadosBusca.replaceChildren(p);
      if (contagemBusca) contagemBusca.textContent = '';
    };
    vazioBusca();
    seletor.disabled = botao.disabled = adicionarFontes.disabled = true;
    estadoBusca.textContent = 'Carregando sistemas…';
    buscaFontes.showModal();
    try {
      const sistemas = await carregarSistemasDasFontes();
      if (abertura !== aberturaBusca) return;
      seletor.append(...sistemas.map(nome => new Option(nome, nome)), new Option('Outro sistema', OUTRO_SISTEMA));
      if (sistemas.includes(escolhido)) seletor.value = escolhido;
      else if (eraOutro) seletor.value = OUTRO_SISTEMA;
      atualizarCampoOutroSistema();
      seletor.disabled = botao.disabled = false;
      estadoBusca.textContent = '';
    } catch (err) {
      if (abertura !== aberturaBusca) return;
      seletor.append(new Option('Outro sistema', OUTRO_SISTEMA));
      seletor.disabled = botao.disabled = false;
      estadoBusca.textContent = 'A lista não pôde ser carregada. Use “Outro sistema” ou reabra a busca.';
    }
  });
  document.getElementById('expandir-busca-fontes')?.addEventListener('click',e=>{const ativo=buscaFontes.classList.toggle('modal-cheia');e.currentTarget.textContent=ativo?'⤢ Restaurar':'⛶ Tela cheia';e.currentTarget.setAttribute('aria-pressed',String(ativo));});
  document.getElementById('fechar-busca-fontes')?.addEventListener('click',()=>{buscaFontes.classList.remove('modal-cheia');const b=document.getElementById('expandir-busca-fontes');if(b){b.textContent='⛶ Tela cheia';b.setAttribute('aria-pressed','false');}buscaFontes.close();});
  formBusca?.addEventListener('submit', async e => {
    e.preventDefault();
    const botao = formBusca.querySelector('[type=submit]');
    if (botao.disabled) return;
    const selecionado = formBusca.elements.sistema.value;
    const sistema = (selecionado === OUTRO_SISTEMA ? formBusca.elements.nomeSistema.value : selecionado).trim();
    if (!sistema) {
      estadoBusca.textContent = 'Informe o nome do sistema.';
      return;
    }
    const siteFornecedor = formBusca.elements.siteFornecedor.value.trim();
    const revisao = ++revisaoBusca;
    const abertura = aberturaBusca;
    botao.disabled = adicionarFontes.disabled = true;
    const contagemBusca = document.getElementById('busca-fontes-contagem');
    if (contagemBusca) contagemBusca.textContent = '';
    resultadosBusca.replaceChildren(texto('p', 'Buscando sugestões de fontes…', 'busca-vazio'));
    estadoBusca.textContent = 'Buscando fontes…';
    try {
      const r = await api(base+'/buscar', {
        method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ sistema, siteFornecedor })
      });
      if (revisao !== revisaoBusca) return;
      sistemaPesquisado = sistema;
      encontradas = r.fontes;
      const orientacao = encontradas.length
        ? `${encontradas.length} fonte(s) encontrada(s). Selecione até 10 para adicionar.`
        : 'Nenhuma fonte técnica nova encontrada. Confira o nome do sistema e o site do fornecedor.';
      estadoBusca.textContent = orientacao;
      if (contagemBusca) contagemBusca.textContent = encontradas.length ? `${encontradas.length} sugestão(ões)` : '';
      resultadosBusca.replaceChildren();
      if (!encontradas.length) {
        resultadosBusca.append(texto('p', 'Nenhuma sugestão encontrada para esta pesquisa.', 'busca-vazio'));
      }
      for (const [i, f] of encontradas.entries()) {
        const endereco = enderecoSeguro(f.url);
        if (!endereco) continue;
        const linha = texto('div', '', 'fonte-encontrada'), check = document.createElement('input');
        const conteudo = document.createElement('div'), link = texto('a', endereco);
        check.type = 'checkbox';
        check.value = String(i);
        check.setAttribute('aria-label', `Selecionar ${f.nome}`);
        check.onchange = () => {
          const total = resultadosBusca.querySelectorAll('input:checked').length;
          adicionarFontes.disabled = !total || total > 10;
          estadoBusca.textContent = total > 10 ? 'Selecione até 10 fontes por vez.' : orientacao;
        };
        link.href = endereco;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        const tituloEl = texto('strong', f.nome);
        if (f.noSiteInformado) tituloEl.append(texto('span', 'No domínio informado', 'fonte-encontrada-badge'));
        conteudo.append(tituloEl, document.createElement('br'), link);
        if (f.descricao) conteudo.append(texto('p', f.descricao));
        linha.append(check, conteudo);
        resultadosBusca.append(linha);
      }
    } catch (err) {
      if (revisao === revisaoBusca) estadoBusca.textContent = err.message;
    } finally {
      if (abertura === aberturaBusca) botao.disabled = formBusca.elements.sistema.disabled;
    }
  });
  formBusca?.addEventListener('input', e => {
    if (!['sistema', 'nomeSistema', 'siteFornecedor'].includes(e.target.name)) return;
    if (e.target.name === 'sistema') atualizarCampoOutroSistema();
    revisaoBusca++;
    encontradas = [];
    resultadosBusca.replaceChildren(texto('p', 'Selecione um sistema acima e clique em Buscar fontes para ver sugestões.', 'busca-vazio'));
    const contagemBusca = document.getElementById('busca-fontes-contagem');
    if (contagemBusca) contagemBusca.textContent = '';
    adicionarFontes.disabled = true;
    if (!formBusca.elements.sistema.disabled) estadoBusca.textContent = '';
  });
  adicionarFontes?.addEventListener('click',async()=>{const selecionadas=[...resultadosBusca.querySelectorAll('input:checked')].map(c=>encontradas[Number(c.value)]);if(!selecionadas.length)return;adicionarFontes.disabled=true;try{const r=await api(base+'/adicionar-encontradas',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sistema:sistemaPesquisado,fontes:selecionadas})});buscaFontes.close();await carregar();ativarAbaNoticias('fontes');mensagem.textContent=`${r.incluidos} fonte(s) adicionada(s) desligada(s).${r.repetidos?` ${r.repetidos} já cadastrada(s).`:''}`;}catch(err){estadoBusca.textContent=err.message;adicionarFontes.disabled=false;}});
  document.getElementById('exemplos').onclick = async () => {
    try { const r = await api(base + '/exemplos', { method: 'POST' }); mensagem.textContent = `${r.incluidos} fonte(s) padrão e ${r.noticiasIncluidas} registro(s) importados.`; await carregar(); await carregarRegistros(); }
    catch (e) { mensagem.textContent = e.message; }
  };
  form.onsubmit = async e => {
    e.preventDefault();
    try {
      const dados = Object.fromEntries(new FormData(form));
      dados.ativa = form.elements.ativa.checked;
      dados.enviarSemData = form.elements.enviarSemData.checked;
      await api(editando ? `${base}/${editando.id}` : base, { method: editando ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dados) });
      editor.close(); mensagem.textContent = 'Fonte cadastrada.'; await carregar();
    } catch (err) { mensagem.textContent = err.message; editor.close(); }
  };
  document.getElementById('alternar-fontes')?.addEventListener('click', async e => {
    const botao=e.currentTarget, ligar=fontesCarregadas.some(f=>!f.ativa), quantidade=fontesCarregadas.filter(f=>Boolean(f.ativa)!==ligar).length;
    if(!quantidade || !window.confirm((ligar?'Ligar ':'Desligar ')+quantidade+' fonte(s) desta empresa para o agendamento? A alteração inclui fontes de todos os sistemas.')) return;
    botao.disabled=true;
    try { const resultado=await api(base+'/situacao-em-lote',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({ativa:ligar})}); fontesCarregadas=resultado.fontes; atualizarSistemas(); desenharFontes(); mensagem.textContent=resultado.alteradas+' fonte(s) '+(ligar?'ligada(s)':'desligada(s)')+'.'; }
    catch(err) { mensagem.textContent=err.message; await carregar(); }
  });
  document.getElementById('atualizar-noticias')?.addEventListener('click', async e => { const botao=e.currentTarget; botao.disabled=true; mensagem.textContent='Atualizando not\u00edcias...'; try { if(await carregarRegistros()) mensagem.textContent='Not\u00edcias atualizadas. Essa a\u00e7\u00e3o consulta os registros existentes; use Coletar todos para buscar novas publica\u00e7\u00f5es.'; } finally { botao.disabled=false; } });
  if (visao === 'noticias') { carregar(); carregarRegistros(); }
  else if (visao === 'agenda') carregarAgenda();
  else if (visao === 'historico') api('/api/ia-service/noticias/coletas').then(historico => {
    const area=document.getElementById('historico'); area.replaceChildren();
    document.getElementById('total-coletas').textContent = `${historico.length} coleta(s)`;
    if (!historico.length) { area.append(texto('p','Nenhuma coleta realizada.','descricao')); return; }
    const tabela=document.createElement('table'); tabela.className='historico-tabela'; tabela.dataset.agruparGrade='';
    const head=document.createElement('thead'), cab=document.createElement('tr');
    for(const nome of ['Data e hora','Sistema','Fonte','Situa\u00e7\u00e3o','Not\u00edcias','Detalhes']) cab.append(texto('th',nome)); head.append(cab); tabela.append(head);
    const corpo=document.createElement('tbody');
    for(const r of historico) {
      const linha=document.createElement('tr'), data=new Date(r.inicio), dataFormatada=Number.isNaN(data.getTime())?'Data indispon\u00edvel':new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short'}).format(data);
      for(const valor of [dataFormatada,r.sistema||'Sistema indispon\u00edvel',r.fonte||'Fonte removida ou indispon\u00edvel']) linha.append(texto('td',valor));
      const situacao=document.createElement('td'), classe=['concluida','aviso','erro'].includes(r.situacao)?r.situacao:'', rotulo={concluida:'Conclu\u00edda',aviso:'Com aviso',erro:'Erro',executando:'Em andamento'}[r.situacao]||r.situacao; situacao.append(texto('span',rotulo,'historico-situacao '+classe)); linha.append(situacao,texto('td',String(r.total??0)));
      const detalhes=document.createElement('td'); if(r.mensagem) {const box=document.createElement('details');box.className='historico-detalhe';box.append(texto('summary','Ver detalhes'));let orientacao='';if(/HTTP 403/i.test(r.mensagem))orientacao='A fonte recusou o acesso. Confira se a p\u00e1gina exige permiss\u00e3o ou bloqueia a consulta autom\u00e1tica.';else if(/timeout|tempo esgotado/i.test(r.mensagem))orientacao='A fonte demorou para responder. Tente novamente e confira a disponibilidade do portal.';if(orientacao)box.append(texto('p',orientacao));box.append(texto('p',r.mensagem));detalhes.append(box);}else detalhes.textContent='Sem avisos'; linha.append(detalhes); corpo.append(linha);
    }
    tabela.append(corpo);area.append(tabela);
  }).catch(e => { mensagem.textContent = e.message; });
})();
