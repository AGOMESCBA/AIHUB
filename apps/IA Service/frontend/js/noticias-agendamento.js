(function () {
  'use strict';
  const $ = id => document.getElementById(id), form = $('agenda'), mensagem = $('mensagem');
  let atual, gruposDisponiveis, pessoasDisponiveis = null, modelosDisponiveis = null, selecionadas = new Map(), dias = new Set(), agendas = [];
  const solicitacoes=new Set(); let atualizandoGrade=false;
  const tipos = { intervalo: 'Por intervalo', daily: 'Diária', weekly: 'Semanal', monthly: 'Mensal' };
  // Ações da linha da agenda: ícone leve + dica que explica o botão.
  const ICONES_ACAO = {
    'Executar agora': ['executar', 'Executar agora: roda a coleta e o envio deste agendamento imediatamente'],
    'Testar com notícia existente': ['testar', 'Testar: envia uma notícia já coletada só para conferir a mensagem'],
    Pausar: ['pausar', 'Pausar: o agendamento deixa de rodar até ser ativado de novo'],
    Ativar: ['ativar', 'Ativar: o agendamento volta a rodar nos horários definidos'],
    'Fila de envios': ['fila', 'Fila de envios: ver e cancelar os envios pendentes'],
    Histórico: ['historico', 'Histórico: execuções anteriores e entregas por destinatário'],
    Editar: ['editar', 'Editar: alterar horários, fontes e destinatários'],
    Duplicar: ['duplicar', 'Duplicar: criar uma cópia deste agendamento'],
    Excluir: ['excluir', 'Excluir: apagar este agendamento'],
  };
  async function api(url, options) { const r = await fetch(url, options); const body = await r.json(); if (!r.ok) throw new Error(body.error || 'Não foi possível concluir a operação.'); return body; }
  function data(valor, fuso) { if (!valor) return '—'; try { return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: fuso }).format(new Date(valor)); } catch (_) { return '—'; } }
  function legenda(a) { return a.tipo === 'intervalo' ? `A cada ${a.intervaloMinutos} min` : `${tipos[a.tipo] || a.tipo}${a.horario?.times?.length ? ' · ' + a.horario.times.join(', ') : ''}`; }
  function totais(a) { return `${(a.destinatarios || []).length} pessoa(s) · ${(a.grupos || []).length} lista(s)`; }
  function lista() {
    $('total-ativos').textContent=agendas.filter(a=>a.ativa).length; $('total').textContent=agendas.length;
    $('total-falhas').textContent=agendas.filter(a=>['erro','aviso','interrompida'].includes(a.ultimoStatus)).length;
    const proxima=agendas.filter(a=>a.ativa&&a.proximaEm).sort((a,b)=>a.proximaEm.localeCompare(b.proximaEm))[0]; $('proxima').textContent=proxima?data(proxima.proximaEm,proxima.timezone):'—';
    const corpo=$('linhas'); corpo.replaceChildren(); const busca=$('filtro-agendas').value.trim().toLocaleLowerCase('pt-BR'); const linhas=agendas.filter(a=>a.nome.toLocaleLowerCase('pt-BR').includes(busca));
    if(!linhas.length) { const tr=document.createElement('tr'), td=document.createElement('td'); td.colSpan=7; td.textContent=agendas.length?'Nenhum agendamento encontrado.':'Nenhum agendamento cadastrado. Clique em Novo agendamento para começar.'; tr.append(td); corpo.append(tr); }
    for(const a of linhas) {
      const tr=document.createElement('tr'), nome=document.createElement('td'), dot=document.createElement('i'), strong=document.createElement('strong'); dot.className=`ponto ${a.ativa?'ativo':''}`; strong.textContent=a.nome; nome.append(dot,strong); tr.append(nome);
      const situacao=document.createElement('td'), selo=document.createElement('span'); selo.className=`status${a.ativa?' ativo':''}`; selo.textContent=a.ativa?'Ativo':'Desligado'; situacao.append(selo); tr.append(situacao);
      const estado=solicitacoes.has(a.id)?'Solicitando execução…':a.estadoExecutor==='aguardando'?'Aguardando execução':a.estadoExecutor==='executando'?'Executando…':a.estadoExecutor==='indisponivel'?'Situação indisponível':a.ultimoStatus==='executando'?'Executando…':a.ultimoStatus || 'Sem execução';
      for(const value of [legenda(a),data(a.proximaEm,a.timezone),totais(a)]) { const td=document.createElement('td'); td.textContent=value; tr.append(td); }
      const ultimo=document.createElement('td'), rotulo=document.createElement('span'); rotulo.textContent=estado; if(solicitacoes.has(a.id)||['aguardando','executando'].includes(a.estadoExecutor)||a.ultimoStatus==='executando') rotulo.className='status execucao-andamento'; ultimo.setAttribute('aria-live','polite'); ultimo.append(rotulo); if(a.ultimaExecucaoEm) {const quando=document.createElement('small'); quando.textContent=`Última: ${data(a.ultimaExecucaoEm,a.timezone)}`; ultimo.append(quando);} tr.append(ultimo);
      const td=document.createElement('td'); td.className='acoes-grade';
      for(const [icone,rotulo,acao] of [['▶','Executar agora',()=>executarAgora(a)],['📰','Testar com notícia existente',()=>testarNoticia(a)],[a.ativa?'Ⅱ':'▶',a.ativa?'Pausar':'Ativar',()=>alternar(a)],['\u2637','Fila de envios',()=>abrirFila(a)],['◷','Histórico',()=>historico(a)],['✎','Editar',()=>editar(a)],['⧉','Duplicar',()=>duplicar(a)],['✕','Excluir',()=>excluir(a)]]) { const b=document.createElement('button'); b.type='button'; b.className='acao-icone'; b.textContent=icone; b.title=rotulo; const svg=ICONES_ACAO[rotulo]; if(svg&&window.IaServiceGrade?.botaoIcone) window.IaServiceGrade.botaoIcone(b,{icone:svg[0],nome:rotulo,dica:svg[1]}); b.setAttribute('aria-label',`${rotulo} ${a.nome}`); if(rotulo==='Executar agora') b.disabled=solicitacoes.has(a.id)||['aguardando','executando'].includes(a.estadoExecutor); b.addEventListener('click',acao); td.append(b); } tr.append(td); corpo.append(tr);
    }
  }
  async function atualizarGrade() { if(atualizandoGrade)return; atualizandoGrade=true; try { const novas=await api('/api/ia-service/noticias/agendas'); if(JSON.stringify(novas)!==JSON.stringify(agendas)){agendas=novas;lista();} } finally {atualizandoGrade=false;} }
  async function executarAgora(a) { if(!a.ativa) { mensagem.textContent='Ative o agendamento antes de executar.'; return; } if(!window.confirm(`Executar agora “${a.nome}”? O próximo horário será mantido.`)) return; solicitacoes.add(a.id); lista(); try { await api(`/api/ia-service/noticias/agendas/${a.id}/executar`,{method:'POST'}); mensagem.textContent='Execução solicitada. Acompanhe a situação na grade.'; } catch(e) { mensagem.textContent=e.message; } finally {solicitacoes.delete(a.id);try {await atualizarGrade();}catch(_) {mensagem.textContent+=' Não foi possível atualizar a situação; use Atualizar.';}lista();} }
  setInterval(()=>{if(!document.hidden&&!$('visao-lista').hidden) atualizarGrade().catch(()=>{});},3000);
  async function testarNoticia(a) {
    try {
      const noticias=await api(`/api/ia-service/noticias/agendas/${a.id}/noticias-teste`);
      if(!noticias.length) { mensagem.textContent='Não há notícias ativas para testar.'; return; }
      const dialog=document.createElement('dialog'), titulo=document.createElement('h2'), texto=document.createElement('p'), select=document.createElement('select'), enviar=document.createElement('button'), cancelar=document.createElement('button'), cab=document.createElement('div'), corpo=document.createElement('div'), rodape=document.createElement('div'), label=document.createElement('label'), resumo=document.createElement('div');
      dialog.className='teste-dialog'; cab.className='teste-cab'; corpo.className='teste-corpo'; rodape.className='teste-rodape'; resumo.className='teste-resumo'; titulo.textContent='Testar envio de notícia'; texto.textContent='Selecione uma notícia para enviar agora. Cada teste gera novas mensagens.'; resumo.textContent=`${a.nome} · ${totais(a)}. As listas do IA Talk enviam mensagens individuais.`; select.setAttribute('aria-label','Notícia para teste'); label.textContent='NOTÍCIA'; label.append(select);
      for(const n of noticias) { const o=document.createElement('option'); o.value=n.id; o.textContent=`${n.sistema} — ${n.titulo}`; select.append(o); }
      enviar.type='button'; enviar.className='btn btn-primary'; enviar.textContent='Enviar teste'; cancelar.type='button'; cancelar.className='btn btn-ghost'; cancelar.textContent='Cancelar'; cab.append(titulo,texto); corpo.append(resumo,label); rodape.append(cancelar,enviar); dialog.append(cab,corpo,rodape); document.body.append(dialog); dialog.addEventListener('close',()=>dialog.remove()); cancelar.onclick=()=>dialog.close();
      enviar.onclick=async()=>{ if(!window.confirm('Enviar esta notícia agora para os destinatários configurados?')) return; enviar.disabled=true; cancelar.disabled=true; try { const r=await api(`/api/ia-service/noticias/agendas/${a.id}/testar-noticia`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({registroId:Number(select.value)})}); dialog.close(); mensagem.textContent=`Teste concluído: ${r.processados} aviso(s) aceito(s). Confira os detalhes no histórico.`; await historico(a); } catch(e) { mensagem.textContent=`Não foi possível concluir o teste: ${e.message}. Confira o histórico antes de repetir.`; dialog.close(); } };
      dialog.showModal();
    } catch(e) { mensagem.textContent=e.message; }
  }
  function duplicar(a) { editar({...a,id:null,nome:`${a.nome} (cópia)`,ativa:false,talkGrupos:[]}); }
  async function excluir(a) { if(!window.confirm(`Excluir o agendamento “${a.nome}”? O histórico será preservado.`)) return; try { await api(`/api/ia-service/noticias/agendas/${a.id}`,{method:'DELETE'}); await carregar(); mensagem.textContent='Agendamento excluído.'; } catch(e) { mensagem.textContent=e.message; } }
  async function alternar(a) { try { await api(`/api/ia-service/noticias/agendas/${a.id}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({...a,ativa:!a.ativa})}); await carregar(); mensagem.textContent=a.ativa?'Agendamento pausado.':'Agendamento ativado.'; } catch(e) { mensagem.textContent=e.message; } }
  function linha(area, campos) { const row = document.createElement('div'); row.className = 'linha-dinamica'; for (const campo of campos) { const label = document.createElement('label'); const input = document.createElement('input'); input.type = campo.type || 'text'; input.value = campo.value || ''; input.placeholder = campo.placeholder || ''; input.className = campo.classe; input.setAttribute('aria-label', campo.label); label.append(input); row.append(label); } const remover = document.createElement('button'); remover.type = 'button'; remover.className = 'btn pequeno'; remover.textContent = 'Remover'; remover.addEventListener('click', () => { row.remove(); resumo(); }); row.append(remover); $(area).append(row); }
  function desenharPessoas() {
    const area=$('pessoas'), busca=$('buscar-pessoas').value.trim().toLocaleLowerCase('pt-BR'); area.replaceChildren();
    if (!pessoasDisponiveis) { const p=document.createElement('p'); p.className='pessoas-vazio'; p.textContent='Números autorizados indisponíveis. A seleção salva será preservada; tente atualizar.'; area.append(p); return; }
    const disponiveis=new Map(pessoasDisponiveis.map(p=>[p.telefone,p]));
    const itens=[...pessoasDisponiveis.map(p=>({...p,disponivel:true})), ...[...selecionadas.values()].filter(p=>!disponiveis.has(p.telefone) || (p.id && disponiveis.get(p.telefone).id!==p.id)).map(p=>({...p,disponivel:false}))];
    const visiveis=itens.filter(p=>`${p.nome} ${p.telefone}`.toLocaleLowerCase('pt-BR').includes(busca));
    if (!visiveis.length) { const p=document.createElement('p'); p.className='pessoas-vazio'; p.textContent='Nenhum número autorizado para este filtro. Cadastre ou ative números em Números Autorizados.'; area.append(p); return; }
    for (const p of visiveis) { const label=document.createElement('label'); label.className='pessoa-opcao'+(p.disponivel?'':' pessoa-indisponivel'); const cb=document.createElement('input'); cb.type='checkbox'; cb.checked=selecionadas.has(p.telefone); cb.disabled=!p.disponivel&&!cb.checked; cb.setAttribute('aria-label', `${p.nome} ${p.telefone}`); const corpo=document.createElement('span'), nome=document.createElement('strong'), meta=document.createElement('small'); nome.textContent=p.nome; meta.textContent=`+${p.telefone}${p.disponivel?'':' · Indisponível ou inativo; remova para atualizar'}`; corpo.append(nome,meta); label.append(cb,corpo); cb.addEventListener('change',()=>{ if(cb.checked) selecionadas.set(p.telefone,{id:p.id,nome:p.nome,telefone:p.telefone}); else selecionadas.delete(p.telefone); desenharPessoas(); resumo(); }); area.append(label); }
  }
  function horario(valor = '') { linha('horarios', [{ label: 'Horário', classe: 'hora', value: valor, type: 'time' }]); }
  function dados() {
    const grupos = gruposDisponiveis ? [...$('grupos').querySelectorAll('input:checked')].map(x => x.value) : atual.grupos;
    const selecaoIndividual = fontesAlteradas && !$('todas-fontes-agenda').checked;
    const fontesIds = fontesAlteradas ? (selecaoIndividual ? [...fontesSelecionadas] : null) : atual.fontesIds ?? null;
    return { nome:form.elements.nome.value.trim(), ativa: form.elements.ativa.value === 'true', tipo: form.elements.tipo.value, intervaloMinutos: Number(form.elements.intervaloMinutos.value), timezone: form.elements.timezone.value.trim(), horario: { times: [...$('horarios').querySelectorAll('.hora')].map(x => x.value), weekdays: [...dias], month_day: Number(form.elements.diaMes.value) }, destinatarios: [...selecionadas.values()], talkModelo: form.elements.talkModelo.checked, modeloCodigo: form.elements.modeloCodigo.value, talkGrupos: atual.talkGrupos || [], grupos, assunto: selecaoIndividual ? 'tecnico' : atual.assunto || 'tecnico', fontesIds, fontesExplicitas: true };
  }
  function resumo() { const a = dados(); $('resumo-nome').textContent=a.nome||'Novo agendamento'; $('resumo-status').textContent = a.ativa ? 'Ativo' : 'Desligado'; $('resumo-agenda').textContent = legenda(a); $('resumo-destinos').textContent = totais(a); }
  function recorrencia() { const tipo = form.elements.tipo.value; $('campo-intervalo').hidden = tipo !== 'intervalo'; $('campo-horarios').hidden = tipo === 'intervalo'; $('campo-dias').hidden = tipo !== 'weekly'; $('campo-mes').hidden = tipo !== 'monthly'; resumo(); }
  const abasEditor=['agenda','fontes','destinatarios'];
  function selecionarAba(nome) { for(const n of abasEditor) { const ativo=n===nome; $('aba-'+n).setAttribute('aria-selected',String(ativo)); $('aba-'+n).tabIndex=ativo?0:-1; $('painel-'+n).hidden=!ativo; } }
  let fontesSelecionadas = new Set(), fontesAlteradas = false;
  async function prepararFontes(a) {
    fontesSelecionadas = new Set(a.fontesIds || []);
    fontesAlteradas = false;
    const area = $('fontes-agenda'), todas = $('todas-fontes-agenda');
    todas.checked = a.fontesIds == null;
    todas.disabled = true;
    $('rotulo-todas-fontes').textContent = a.assunto === 'marketing' ? 'Todas as fontes de Marketing' : 'Todas as fontes técnicas';
    area.textContent = 'Carregando fontes…';
    try {
      const fontes = await api('/api/ia-service/noticias/agendas/fontes');
      if (atual !== a) return;
      area.replaceChildren();
      const grupos = new Map(), ids = new Set();
      for (const fonte of fontes) {
        if (!grupos.has(fonte.sistema)) {
          const grupo = document.createElement('fieldset'), legenda = document.createElement('legend');
          legenda.textContent = fonte.sistema;
          grupo.append(legenda);
          grupos.set(fonte.sistema, grupo);
          area.append(grupo);
        }
        const assuntoLegado = a.assunto || 'tecnico';
        const opcoes = fonte.opcoes || [fonte];
        if (fontesSelecionadas.delete(fonte.id)) {
          const legada = opcoes.find(opcao => (opcao.assunto || 'tecnico') === assuntoLegado);
          if (legada) fontesSelecionadas.add(legada.id);
        }
        for (const opcao of opcoes) {
          ids.add(opcao.id);
          const label = document.createElement('label'), cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = fontesSelecionadas.has(opcao.id);
          cb.onchange = () => {
            fontesAlteradas = true;
            todas.checked = false;
            if (cb.checked) fontesSelecionadas.add(opcao.id);
            else fontesSelecionadas.delete(opcao.id);
          };
          label.append(cb, document.createTextNode(opcao.nome + (fonte.ativa ? '' : ' · Desligada')));
          grupos.get(fonte.sistema).append(label);
        }
      }
      for (const id of fontesSelecionadas) {
        if (ids.has(id)) continue;
        const label = document.createElement('label'), cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = true;
        cb.onchange = () => { fontesAlteradas = true; fontesSelecionadas.delete(id); label.remove(); };
        label.append(cb, document.createTextNode('Fonte indisponível · remova da seleção'));
        area.append(label);
      }
      todas.disabled = false;
      todas.onchange = () => {
        fontesAlteradas = true;
        if (todas.checked) {
          fontesSelecionadas.clear();
          for (const cb of area.querySelectorAll('input[type=checkbox]')) cb.checked = false;
        }
      };
      if (!fontes.length && !fontesSelecionadas.size) area.textContent = 'Nenhuma fonte cadastrada. Cadastre fontes na Central de Notícias.';
    } catch (e) { if (atual === a) area.textContent = 'Não foi possível carregar as fontes. A seleção salva será preservada.'; }
  }
  for(const n of abasEditor) { $('aba-'+n).onclick=()=>selecionarAba(n); $('aba-'+n).onkeydown=e=>{if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();const i=abasEditor.indexOf(n), proxima=abasEditor[(i+(e.key==='ArrowRight'?1:-1)+abasEditor.length)%abasEditor.length];selecionarAba(proxima);$('aba-'+proxima).focus();}}; }
  form.addEventListener('invalid',e=>{const painel=e.target.closest('[role=tabpanel]');if(painel)selecionarAba(painel.id.replace('painel-',''));},true);
  function editar(a) { selecionarAba('agenda'); atual=a; prepararFontes(a); form.elements.nome.value=atual.nome||''; form.elements.ativa.value = String(atual.ativa); form.elements.tipo.value = atual.tipo; form.elements.intervaloMinutos.value = atual.intervaloMinutos; const fuso = form.elements.timezone; fuso.querySelector('[data-fuso-salvo]')?.remove(); if (atual.timezone && ![...fuso.options].some(opcao => opcao.value === atual.timezone)) { const opcao = new Option(`${atual.timezone} (fuso salvo)`, atual.timezone); opcao.dataset.fusoSalvo = 'true'; fuso.add(opcao); } fuso.value = atual.timezone || 'America/Manaus'; form.elements.diaMes.value = atual.horario.month_day || 1; form.elements.talkModelo.checked = atual.talkModelo; desenharModelos(atual.modeloCodigo || 'msg_iaservice_noticia'); selecionadas = new Map(atual.destinatarios.map(p=>[p.telefone,p])); $('buscar-pessoas').value=''; desenharPessoas(); $('horarios').replaceChildren(); (atual.horario.times?.length ? atual.horario.times : ['08:00']).forEach(horario); dias = new Set(atual.horario.weekdays || []); desenharDias(); if(gruposDisponiveis) { for(const antigo of $('grupos').querySelectorAll('[data-indisponivel]')) antigo.remove(); for(const id of atual.grupos.filter(x=>x.startsWith('svc:')&&!gruposDisponiveis.some(g=>String(g.id)===x))) { const l=document.createElement('label'),cb=document.createElement('input');l.dataset.indisponivel='1';cb.type='checkbox';cb.value=id;l.append(cb,document.createTextNode('Lista do IA Service indisponível (desmarque para remover)'));$('grupos').append(l); } } for (const cb of $('grupos').querySelectorAll('input')) cb.checked = atual.grupos.includes(cb.value); $('aviso-listas-antigas').hidden=!atual.grupos.some(x=>!x.startsWith('svc:')); $('historico-atual').disabled=!atual.id; $('visao-lista').hidden = true; $('visao-editor').hidden = false; mensagem.textContent = ''; recorrencia(); }
  function desenharModelos(codigo) { const select=$('modelo-codigo'); select.replaceChildren(); for(const m of modelosDisponiveis || []) select.add(new Option(`${m.nome} (${m.codigo})`,m.codigo)); if(![...select.options].some(o=>o.value===codigo)) select.add(new Option(`${codigo} (modelo salvo ou indisponível)`,codigo)); select.value=codigo; $('modelos-situacao').textContent=!modelosDisponiveis ? 'Não foi possível consultar o IA Talk. O modelo salvo será preservado; confira a conexão e atualize.' : !modelosDisponiveis.length ? 'Nenhum modelo compatível e autorizado foi encontrado. Crie ou ative um modelo de notícia no IA Talk e autorize seu canal na aplicação.' : 'O canal é definido no modelo. São exibidos modelos autorizados com as variáveis sistema, titulo e url.'; }
  function desenharDias() { $('dias').replaceChildren(); ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].forEach((dia, i) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = dia; b.setAttribute('aria-pressed', String(dias.has(i))); b.addEventListener('click', () => { dias.has(i) ? dias.delete(i) : dias.add(i); desenharDias(); resumo(); }); $('dias').append(b); }); }
  async function carregar() { $('novo').disabled = true; try { agendas = await api('/api/ia-service/noticias/agendas'); try { pessoasDisponiveis = await api('/api/ia-service/noticias/destinatarios'); if (!Array.isArray(pessoasDisponiveis)) throw new Error('Lista inválida.'); } catch (_) { pessoasDisponiveis = null; } try { modelosDisponiveis=await api('/api/ia-service/noticias/modelos-iatalk'); if(!Array.isArray(modelosDisponiveis)) throw new Error('Lista inválida.'); } catch (_) { modelosDisponiveis=null; } try { gruposDisponiveis = await api('/api/ia-service/noticias/grupos'); $('grupos').replaceChildren(); for (const g of gruposDisponiveis) { const l = document.createElement('label'), cb = document.createElement('input'); cb.type = 'checkbox'; cb.value = String(g.id); l.append(cb, document.createTextNode(g.nome)); $('grupos').append(l); } if (!gruposDisponiveis.length) $('grupos').textContent = 'Nenhuma lista ativa cadastrada.'; } catch (_) { gruposDisponiveis = null; $('grupos').textContent = 'Listas do IA Service indisponíveis. A seleção salva será preservada.'; } lista(); await verificarExecutor(); $('novo').disabled = false; return true; } catch (e) { mensagem.textContent = e.message; return false; } }
  async function verificarExecutor() {
    const area=$('estado-executor');
    try { const estado=await api('/api/ia-service/noticias/estado-executor'); if(!estado.ativo) { area.textContent='Executor de jobs sem sinal: as agendas não serão executadas automaticamente. Verifique IAHub-Jobs.'; area.hidden=false; } else if(estado.pausadas?.length) {area.textContent=`O executor está ativo, mas ${estado.pausadas.length} agendamento(s) estão pausados na tela Jobs.`;area.hidden=false;} else { area.textContent='';area.hidden=true; } }
    catch(_) { area.textContent='Não foi possível verificar o executor de jobs.';area.hidden=false; }
  }
  let agendaHistorico=null, origemHistorico='lista';
  const el=(tag,classe,valor)=>{ const n=document.createElement(tag); if(classe)n.className=classe; if(valor!=null)n.textContent=valor; return n; };
  let agendaFila=null;
  async function abrirFila(a=null) {
    agendaFila=a; restaurarGrades(); $('visao-lista').hidden=true; $('visao-fila').hidden=false;
    $('fila-titulo').textContent=a?'Fila de envios · '+a.nome:'Fila de envios pendentes';
    const area=$('fila-conteudo'); area.textContent='Carregando fila...';
    try {
      const dados=await api('/api/ia-service/noticias/fila-pendente'+(a?'?agenda_id='+encodeURIComponent(a.id):'')); area.replaceChildren();
      if(dados.aviso) area.append(el('p','nota',dados.aviso));
      const sec=el('section','painel historico-painel grade-cheia'), barra=el('div','grade-barra');
      barra.append(el('strong',null,dados.itens.length+' envio(s) pendente(s)'+(dados.mais?' · lista limitada, atualize após processar os primeiros':'')));
      const remover=el('button','btn pequeno','Remover selecionados'); remover.type='button'; remover.disabled=true; barra.append(remover);
      const tela=botaoTelaCheia(); tela.type='button'; tela.setAttribute('aria-pressed','false'); barra.append(tela); sec.append(barra);
      sec.append(el('p','nota','Selecione os envios que deseja cancelar. A notícia permanece cadastrada. Itens já encaminhados não podem ser cancelados nesta tela.'));
      const wrap=el('div','tabela-area'), tabela=el('table'), head=el('thead'), tr=el('tr'), corpo=el('tbody');
      const th=el('th'), todos=document.createElement('input'); todos.type='checkbox'; todos.setAttribute('aria-label','Selecionar todos os envios'); th.append(todos); tr.append(th);
      for(const t of ['AGENDAMENTO','SISTEMA','NOTÍCIA','DESTINATÁRIO','SITUAÇÃO','AGUARDANDO DESDE']) tr.append(el('th',null,t)); head.append(tr); tabela.append(head,corpo);
      const selecoes=[]; const atualizarSelecao=()=>{ const marcados=selecoes.filter(x=>x.cb.checked); remover.disabled=!marcados.length; remover.textContent=marcados.length?'Remover selecionados ('+marcados.length+')':'Remover selecionados'; todos.checked=!!selecoes.length&&marcados.length===selecoes.length; todos.indeterminate=marcados.length>0&&marcados.length<selecoes.length; };
      for(const item of dados.itens) {
        const row=el('tr'), cel=el('td'), cb=document.createElement('input'); cb.type='checkbox'; cel.append(cb); row.append(cel); selecoes.push({cb,item}); cb.onchange=atualizarSelecao;
        const destino=item.tipo==='lista_command'?'Lista: '+(gruposDisponiveis?.find(g=>String(g.id)===String(item.lista_id))?.nome||item.nome):item.tipo==='pessoa_lista'?nomeLista({tipo:item.tipo,destinatario:item.nome}):item.nome, fuso=agendas.find(x=>x.id===item.agenda_id)?.timezone;
        cb.setAttribute('aria-label','Selecionar '+item.titulo+' para '+destino);
        for(const v of [item.agenda,item.sistema,item.titulo,destino,item.agenda_ativa?'Pendente':'Agenda desligada',data(item.atualizado_em,fuso)]) row.append(el('td',null,v||'—')); corpo.append(row);
      }
      todos.onchange=()=>{for(const x of selecoes)x.cb.checked=todos.checked; atualizarSelecao();};
      remover.onclick=async()=>{const escolhidos=selecoes.filter(x=>x.cb.checked), idsAgenda=[...new Set(escolhidos.map(x=>x.item.agenda_id))]; if(!window.confirm('Cancelar '+escolhidos.length+' envio(s) pendente(s)?'))return; remover.disabled=true; let removidas=0, naoRemovidas=0; const erros=[]; for(const id of idsAgenda) {const grupo=escolhidos.filter(x=>x.item.agenda_id===id), locais=grupo.filter(x=>x.item.etapa!=='talk'); if(locais.length) try {const r=await api('/api/ia-service/noticias/fila-pendente/remover',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({agendaId:id,ids:locais.map(x=>x.item.fila_id)})}); removidas+=r.removidas; naoRemovidas+=r.naoRemovidas;}catch(e){erros.push(e.message);} for(const x of grupo.filter(x=>x.item.etapa==='talk')) try {await api('/api/ia-service/noticias/fila-pendente/cancelar-mensagem',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({agendaId:id,mensagemId:x.item.mensagem_id})});removidas++;}catch(e){naoRemovidas++;erros.push(`${x.item.nome}: ${e.message}`);} } await abrirFila(agendaFila); mensagem.textContent=removidas+' envio(s) removido(s).'+(naoRemovidas?' '+naoRemovidas+' não puderam ser cancelado(s).':'')+(erros.length?' '+erros.join(' '):''); };
      if(!dados.itens.length){const row=el('tr'),td=el('td',null,'Nenhum envio pendente.');td.colSpan=7;row.append(td);corpo.append(row);} wrap.append(tabela);sec.append(wrap);area.append(sec);
      return true;
    } catch(e) { area.textContent=e.message; mensagem.textContent=e.message; return false; }
  }
  $('abrir-fila').onclick=()=>abrirFila(); $('atualizar-fila').onclick=async()=>{const b=$('atualizar-fila');b.disabled=true;mensagem.textContent='Atualizando fila...';try{if(await abrirFila(agendaFila))mensagem.textContent='Fila de envios atualizada.';}finally{b.disabled=false;}}; $('voltar-fila').onclick=()=>{restaurarGrades();$('visao-fila').hidden=true;$('visao-lista').hidden=false;};
  function resumoExecucao(item) { try { return JSON.parse(item.resumo); } catch (_) { return {observacoes:[item.resumo||'Sem detalhes registrados.']}; } }
  function notasExecucao(r) {
    const notas=[...(r.observacoes||[]).filter(n=>!(/IA Talk aceitou a mensagem|^Lista .+: envio aceito\./.test(n))),...(r.erros||[])];
    if(!r.fontes&&!notas.length&&!r.teste) notas.push('Nenhuma fonte foi processada; confira as fontes ativas.');
    return notas;
  }
  function descricaoExecucao(r) {
    const notas=notasExecucao(r);
    return (r.teste?'Teste de envio':'Coleta e avisos')+' \u00b7 '+(r.fontes||0)+' fonte(s) consultada(s) \u00b7 '+(r.processados||0)+' aviso(s) processado(s)'+(notas.length?` \u00b7 ${notas.length} ocorrência(s)`:'');
  }
  function nomeLista(d) { const nome=id=>gruposDisponiveis?.find(g=>String(g.id)===String(id))?.nome||(String(id).startsWith('talk:')?'Lista antiga do IA Talk':String(id).startsWith('svc:')?'Lista do IA Service indisponível':id); if(d.tipo==='lista_command') return `Lista: ${nome(d.destinatario)}`; if(d.tipo==='pessoa_lista') { const partes=d.destinatario.split(' · '), id=partes.pop(); return `${partes.join(' · ')} · ${nome(id)}`; } return d.destinatario; }
  function detalheExecucao(a,item,detalhes,voltar) {
    restaurarGrades();
    const area=$('historico-conteudo'), r=resumoExecucao(item), relacionados=detalhes.filter(d=>d.execucao_id===item.id); area.replaceChildren();
    if(!relacionados.length && r.teste) for(const obs of r.observacoes||[]) { let m=/^(.+): IA Talk aceitou a mensagem \((msg_[A-Za-z0-9_-]+)\)/.exec(obs); if(m) relacionados.push({tipo:'pessoa',destinatario:m[1],noticia:r.noticia,situacao:'aceita',mensagem_id:m[2],detalhe:'Registrado no resumo antigo; consulte o IA Talk para confirmar a entrega.'}); else {m=/^Lista (.+): envio aceito\./.exec(obs); if(m) relacionados.push({tipo:'lista_command',destinatario:m[1],noticia:r.noticia,situacao:'aceita',detalhe:'O pedido foi aceito; este registro antigo não identifica os integrantes nem comprova a entrega individual.'});} }
    const cacheMensagens=new Map();
    const barra=el('div','detalhe-barra'), titulo=el('div'); titulo.append(el('h2',null,`Execução · ${a.nome}`),el('p','nota',`${data(item.inicio,a.timezone)} · ${item.situacao} · ${r.teste?'Teste de envio':'Coleta e avisos'}`)); const btn=el('button','btn','← Voltar ao histórico'); btn.type='button'; btn.onclick=()=>{restaurarGrades();voltar();}; barra.append(titulo,btn); area.append(barra);
    const painel=el('details','painel historico-painel historico-recolhivel'); painel.open=false; const cab=el('summary','painel-cab','Resumo da execução'); const corpo=el('div','painel-corpo'); corpo.append(el('p','detalhe-texto',descricaoExecucao(r))); if(r.noticia) corpo.append(el('p','detalhe-texto',`Notícia: ${r.noticia}`)); const notas=notasExecucao(r); if(notas.length) { const ul=el('ul','detalhe-lista'); for(const nota of notas) ul.append(el('li','detalhe-texto',nota)); corpo.append(ul); } painel.append(cab,corpo); area.append(painel);
    if(r.fontesDetalhes?.length) { const fontes=el('details','painel historico-painel historico-recolhivel'); fontes.open=false; fontes.append(el('summary','painel-cab',`Fontes consultadas (${r.fontesDetalhes.length})`)); const listaFontes=el('div','painel-corpo'); for(const f of r.fontesDetalhes) listaFontes.append(el('p','detalhe-texto',`${f.nome} · ${f.situacao} · ${f.total||0} notícia(s) nova(s) ou atualizada(s) · ${f.pendentes||0} link(s) pendente(s)${f.erros?.length?' · '+f.erros.join('; '):''}`)); fontes.append(listaFontes); area.append(fontes); }
    const listaAuditoria = Array.isArray(r.auditoriaBase) && r.auditoriaBase.length ? r.auditoriaBase : (
      Array.isArray(r.noticiasProcessadas) && r.noticiasProcessadas.length
        ? r.noticiasProcessadas.map(n => ({
            id: n.id,
            titulo: n.titulo,
            fonte: n.fonte || '—',
            data: '',
            origem: n.origem || 'base',
            situacao: n.aceitas ? 'Enviada nesta execução' : n.pendentes ? 'Aguardando envio (pendente)' : n.recusadas ? 'Recusada' : 'Processada',
            resumo: [n.aceitas ? `${n.aceitas} enviada(s)` : null, n.recusadas ? `${n.recusadas} recusada(s)` : null, n.pendentes ? `${n.pendentes} pendente(s)` : null, n.canceladas ? `${n.canceladas} cancelada(s)/bloqueada(s)` : null].filter(Boolean).join(' · ') || '—',
          }))
        : (() => {
            const m = new Map();
            for (const d of relacionados) {
              const chaveN = d.registro_id || d.noticia || 'sem-id';
              if (!m.has(chaveN)) m.set(chaveN, { id: d.registro_id, titulo: d.noticia || `Notícia #${d.registro_id}`, fonte: '—', data: '', origem: 'registro', aceitas: 0, recusadas: 0, pendentes: 0, canceladas: 0 });
              const itemN = m.get(chaveN);
              if (['aceita', 'entregue', 'lida'].includes(d.situacao)) itemN.aceitas++;
              else if (d.situacao === 'recusada' || d.situacao === 'falhou') itemN.recusadas++;
              else if (d.situacao === 'pendente') itemN.pendentes++;
              else itemN.canceladas++;
            }
            return [...m.values()].map(n => ({
              ...n,
              situacao: n.aceitas ? 'Enviada' : n.recusadas ? 'Recusada' : n.pendentes ? 'Pendente' : 'Cancelada/bloqueada',
              resumo: [n.aceitas ? `${n.aceitas} enviada(s)` : null, n.recusadas ? `${n.recusadas} recusada(s)` : null, n.pendentes ? `${n.pendentes} pendente(s)` : null, n.canceladas ? `${n.canceladas} cancelada(s)/bloqueada(s)` : null].filter(Boolean).join(' · ') || '—',
            }));
          })()
    );
    const secAud=el('section','painel historico-painel grade-cheia'), detAud=el('details','historico-recolhivel');
    detAud.open=false;
    const sumAud=el('summary','painel-cab grade-barra');
    sumAud.append(el('span',null,`Auditoria das notícias da base (${listaAuditoria.length})`));
    const btnTelaAud=botaoTelaCheia(); btnTelaAud.type='button'; btnTelaAud.setAttribute('aria-pressed','false');
    sumAud.append(btnTelaAud); detAud.append(sumAud);
    if (!listaAuditoria.length) {
      const corpoVazio=el('div','painel-corpo');
      corpoVazio.append(el('p','nota','Nenhuma notícia encontrada na base para as fontes desta agenda.'));
      detAud.append(corpoVazio);
    } else {
      const wrapAud=el('div','tabela-area'), tabAud=el('table'), thAud=el('thead'), trAud=el('tr'), tbAud=el('tbody');
      for (const col of ['NOTÍCIA','FONTE','ORIGEM','DATA','SITUAÇÃO NA AGENDA','RESUMO DOS ENVIOS']) trAud.append(el('th',null,col));
      thAud.append(trAud); tabAud.append(thAud, tbAud);
      for (const n of listaAuditoria) {
        const tr=el('tr');
        const orig = n.origem==='coleta' ? 'Coletada agora' : n.origem==='base' ? 'Já estava na base' : 'Registro';
        const dataFmt = n.data ? (/^\d{4}-\d{2}-\d{2}/.test(String(n.data)) ? data(n.data, a.timezone) : String(n.data)) : '—';
        for (const v of [n.titulo || `Notícia #${n.id}`, n.fonte || '—', orig, dataFmt, n.situacao || '—', n.resumo || '—']) tr.append(el('td',null,v));
        tbAud.append(tr);
      }
      wrapAud.append(tabAud); detAud.append(wrapAud);
    }
    secAud.append(detAud);
    area.append(secAud);
    const sec=el('section','painel historico-painel grade-cheia'), detSec=el('details','historico-recolhivel'); detSec.open=false; const head=el('summary','painel-cab grade-barra'); head.append(el('span',null,`Entregas por destinatário (${relacionados.length})`), botaoTelaCheia()); head.lastChild.type='button'; head.lastChild.setAttribute('aria-pressed','false'); detSec.append(head); const lista=el('div','painel-corpo tabela-area'); lista.append(el('p','nota','Aceita indica apenas que o IA Talk recebeu o pedido. Entregue e lida são estados informados pelo provedor; confira o número de destino.'));
    if(!relacionados.length) lista.append(el('p','nota','Não há detalhes individuais para esta execução. Execuções anteriores à atualização mantêm apenas o resumo original.'));
    for(const d of relacionados) { const row=el('div','entrega-item'), info=el('div'); info.append(el('strong',null,nomeLista(d)),el('small',null,d.noticia||`Notícia #${d.registro_id}`)); const estado=el('span','status',d.situacao); const det=el('div','nota',d.detalhe||'—'); if(d.mensagem_id) det.append(el('small',null,`Mensagem: ${d.mensagem_id}`)); if(d.texto||d.mensagem_id) { const caixa=el('details','mensagem-enviada'), sum=el('summary',null,'Ver mensagem'), conteudo=el('pre',null,d.texto||'Carregando mensagem do IA Talk...'); caixa.append(sum,conteudo); caixa.addEventListener('toggle',async()=>{if(!caixa.open||d.texto||!d.mensagem_id)return; try { let prom=cacheMensagens.get(d.mensagem_id); if(!prom){ prom=api(`/api/ia-service/noticias/agendas/${a.id}/execucoes/${item.id}/mensagens?mensagemId=${encodeURIComponent(d.mensagem_id)}`); cacheMensagens.set(d.mensagem_id,prom); } const resposta=await prom, m=resposta.mensagens.find(x=>x.id===d.mensagem_id); conteudo.textContent=m?.texto||'Conteúdo indisponível para esta aplicação no IA Talk. Confira o histórico do IA Talk.'; if(m?.estado) estado.textContent=m.estado; if(m?.destinatario) det.append(el('small',null,`Destino informado pelo IA Talk: ${m.destinatario}`)); } catch(e){cacheMensagens.delete(d.mensagem_id);conteudo.textContent=`Não foi possível consultar o IA Talk: ${e.message}`;} }); det.append(caixa); } row.append(info,estado,det); lista.append(row); } detSec.append(lista); sec.append(detSec); area.append(sec);
  }
  function limparHistorico(a,execucaoId=null) {
    const todas=execucaoId===null, dialog=$('confirmar-limpeza-historico'), botao=$('confirmar-limpeza-historico-acao');
    $('limpeza-historico-titulo').textContent=todas?'Limpar histórico':'Excluir execução';
    $('limpeza-historico-descricao').textContent=todas?`Excluir todas as execuções e os detalhes do agendamento “${a.nome}”?`:'Excluir esta execução e seus detalhes?';
    $('limpeza-fila-opcao').hidden=!todas; $('limpeza-fila').checked=false; $('limpeza-fila-aviso').hidden=true;
    $('limpeza-fila').onchange=()=>{$('limpeza-fila-aviso').hidden=!$('limpeza-fila').checked;};
    $('cancelar-limpeza-historico').onclick=()=>dialog.close();
    botao.onclick=async()=>{botao.disabled=true;try { const limparFila=todas&&$('limpeza-fila').checked; const r=await api(`/api/ia-service/noticias/agendas/${a.id}/historico/limpar`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(todas?(limparFila?{todas:true,limparFila:true}:{todas:true}):{execucaoId})}); dialog.close(); await historico(a); mensagem.textContent=`${r.removidas} execução(ões) removida(s) do histórico.${limparFila?` ${r.filaRemovida} registro(s) removido(s) da fila.`:''}`; } catch(e) { dialog.close(); mensagem.textContent=e.message; } finally {botao.disabled=false;} };
    dialog.showModal();
  }
  async function historico(a) {
    restaurarGrades();
    agendaHistorico=a; if($('visao-historico').hidden) origemHistorico=$('visao-editor').hidden?'lista':'editor'; $('visao-lista').hidden=true; $('visao-editor').hidden=true; $('visao-historico').hidden=false;
    $('historico-titulo').textContent=`Histórico · ${a.nome}`; $('historico-fuso').textContent=`Fuso da agenda: ${a.timezone || 'não informado'}.`; const area=$('historico-conteudo'); area.textContent='Carregando...';
    try { const h=await api(`/api/ia-service/noticias/agendas/${a.id}/historico`); const execucoes=h.execucoes||[], detalhes=h.detalhes||[], anteriores=(h.entregas||[]).filter(d=>d.situacao!=='pendente');
      const desenhar=()=>{ area.replaceChildren(); const indicadores=$('historico-indicadores'); indicadores.replaceChildren(); for(const [label,valor] of [['TOTAL',execucoes.length],['CONCLUÍDAS',execucoes.filter(x=>x.situacao==='concluida').length],['AVISOS',execucoes.filter(x=>x.situacao==='aviso').length],['ENTREGAS',detalhes.length]]) { const item=el('span',null,`${label} `); item.append(el('strong',null,String(valor))); indicadores.append(item); }
        const sec=el('section','painel historico-painel grade-cheia historico-grade'), cab=el('div','grade-barra'); cab.append(el('strong',null,`Execuções (${execucoes.length})`)); const fullscreen=botaoTelaCheia(); fullscreen.type='button'; fullscreen.setAttribute('aria-pressed','false'); cab.append(fullscreen); sec.append(cab);
        const filtro=el('input','historico-filtro'); filtro.type='search'; filtro.autocomplete='off'; filtro.readOnly=true; filtro.addEventListener('focus',()=>{filtro.readOnly=false;},{once:true}); filtro.placeholder='Buscar resultado ou situação'; filtro.setAttribute('aria-label','Filtrar histórico'); const filtros=el('div','historico-filtros'), filtroEstado=document.createElement('select'), filtroAcionamento=document.createElement('select'); filtroEstado.setAttribute('aria-label','Filtrar situação'); filtroAcionamento.setAttribute('aria-label','Filtrar acionamento'); for(const [valor,nome] of [['','Todas as situações'],['concluida','Concluída'],['aviso','Com aviso'],['erro','Erro'],['executando','Executando']]) filtroEstado.add(new Option(nome,valor)); for(const [valor,nome] of [['','Todos os acionamentos'],['teste','Teste'],['agenda','Agendamento']]) filtroAcionamento.add(new Option(nome,valor)); filtros.append(filtro,filtroEstado,filtroAcionamento); sec.append(filtros); const wrap=el('div','tabela-area'), tabela=el('table'), head=el('thead'), trh=el('tr'), body=el('tbody'); for(const c of ['INÍCIO','FIM','SITUAÇÃO','ACIONAMENTO','ENTREGAS','RESULTADO','AÇÕES']) trh.append(el('th',null,c)); head.append(trh); tabela.append(head,body); wrap.append(tabela); sec.append(wrap); area.append(sec);
        const linhas=()=>{ body.replaceChildren(); const busca=filtro.value.toLocaleLowerCase('pt-BR'); for(const item of execucoes) { const r=resumoExecucao(item), desc=descricaoExecucao(r); if(!`${item.situacao} ${desc}`.toLocaleLowerCase('pt-BR').includes(busca) || (filtroEstado.value && item.situacao!==filtroEstado.value) || (filtroAcionamento.value && filtroAcionamento.value!==(r.teste?'teste':'agenda'))) continue; const tr=el('tr'); for(const v of [data(item.inicio,a.timezone),data(item.fim,a.timezone),item.situacao,r.teste?'Teste':'Agendamento',String(detalhes.filter(d=>d.execucao_id===item.id).length),desc]) tr.append(el('td',null,v)); const td=el('td'), botao=el('button','btn pequeno','Ver detalhes'); botao.type='button'; botao.onclick=()=>detalheExecucao(a,item,detalhes,desenhar); const apagar=el('button','btn pequeno','Excluir'); apagar.type='button'; apagar.setAttribute('aria-label','Excluir execu\u00e7\u00e3o '+data(item.inicio,a.timezone)); if(window.IaServiceGrade?.botaoIcone){ window.IaServiceGrade.botaoIcone(apagar,{icone:'excluir',nome:apagar.getAttribute('aria-label'),dica:'Excluir esta execu\u00e7\u00e3o do hist\u00f3rico'}); apagar.classList.add('iasvc-acao','iasvc-acao-perigo'); } apagar.disabled=item.situacao==='executando'; apagar.onclick=()=>limparHistorico(a,item.id); td.append(botao,apagar); tr.append(td); body.append(tr); } if(!body.children.length){const tr=el('tr'),td=el('td',null,'Nenhuma execução encontrada.');td.colSpan=7;tr.append(td);body.append(tr);} }; filtro.oninput=linhas; filtroEstado.onchange=linhas; filtroAcionamento.onchange=linhas; linhas();

        if(anteriores.length) {
          const painelAnterior=el('section','painel historico-painel grade-cheia'), barraAnterior=el('div','grade-barra');
          const tituloAnterior=el('strong',null,'Registros da fila'); const alternarAnterior=el('button','btn pequeno','Ver registros da fila'); alternarAnterior.type='button'; alternarAnterior.setAttribute('aria-expanded','false'); const acoesAnteriores=el('div','acoes'); const telaAnterior=botaoTelaCheia(); telaAnterior.type='button'; telaAnterior.setAttribute('aria-pressed','false'); acoesAnteriores.append(alternarAnterior,telaAnterior); barraAnterior.append(tituloAnterior,acoesAnteriores); painelAnterior.append(barraAnterior);
          const conteudo=el('div','painel-corpo'); conteudo.hidden=true; conteudo.append(el('p','nota','Registros que não estão pendentes; a situação indicada não comprova, por si só, a entrega ao destinatário. Mostrando até 100 registros.'));
          const excluirSelecionados=el('button','btn pequeno','Excluir selecionados'); excluirSelecionados.type='button'; excluirSelecionados.disabled=true; conteudo.append(excluirSelecionados);
          const wrapAnterior=el('div','tabela-area'), tabelaAnterior=el('table'), thAnterior=el('thead'), linhaCab=el('tr'), corpoAnterior=el('tbody');
          const selecaoCab=el('th'), todosAnteriores=document.createElement('input'); todosAnteriores.type='checkbox'; todosAnteriores.setAttribute('aria-label','Selecionar todos os registros da fila'); selecaoCab.append(todosAnteriores); linhaCab.append(selecaoCab); const selecoesAnteriores=[];
          for(const nome of ['Notícia','Destinatário','Situação','Atualizado','Detalhes']) linhaCab.append(el('th',null,nome)); thAnterior.append(linhaCab); tabelaAnterior.append(thAnterior,corpoAnterior);
          const atualizarSelecaoAnterior=()=>{const qtd=selecoesAnteriores.filter(s=>s.cb.checked).length;excluirSelecionados.disabled=!qtd;excluirSelecionados.textContent=qtd?`Excluir selecionados (${qtd})`:'Excluir selecionados';todosAnteriores.checked=!!selecoesAnteriores.length&&qtd===selecoesAnteriores.length;todosAnteriores.indeterminate=qtd>0&&qtd<selecoesAnteriores.length;};
          for(const d of anteriores) { const tr=el('tr'), destino=d.tipo==='lista_command'?nomeLista({tipo:'lista_command',destinatario:d.lista_id||d.nome}):(d.nome||d.tipo), cel=el('td'), cb=document.createElement('input');cb.type='checkbox';cb.setAttribute('aria-label',`Selecionar registro ${d.noticia||`Notícia #${d.registro_id}`} para ${destino}`);cb.disabled=!Number.isSafeInteger(d.fila_id)||!['entregue','lida','falhou','cancelado','cancelada','recusada'].includes(d.situacao);if(cb.disabled)cb.title='Disponível somente para registros finalizados.';else selecoesAnteriores.push({cb,id:d.fila_id});cb.onchange=atualizarSelecaoAnterior;cel.append(cb);tr.append(cel);for(const valor of [d.noticia||`Notícia #${d.registro_id}`,destino,d.situacao,data(d.atualizado_em,a.timezone),d.erro||'—']) tr.append(el('td',null,valor)); corpoAnterior.append(tr); }
          todosAnteriores.disabled=!selecoesAnteriores.length;todosAnteriores.onchange=()=>{for(const s of selecoesAnteriores)s.cb.checked=todosAnteriores.checked;atualizarSelecaoAnterior();};
          excluirSelecionados.onclick=async()=>{const ids=selecoesAnteriores.filter(s=>s.cb.checked).map(s=>s.id);if(!ids.length||!window.confirm(`Excluir ${ids.length} registro(s) da fila? Notícias poderão ser enfileiradas novamente em uma coleta futura.`))return;excluirSelecionados.disabled=true;try{const r=await api(`/api/ia-service/noticias/agendas/${a.id}/historico/fila/remover`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids})});await historico(a);mensagem.textContent=`${r.removidas} registro(s) da fila excluído(s).${r.naoRemovidas?` ${r.naoRemovidas} não puderam ser excluídos.`:''}`;}catch(e){mensagem.textContent=e.message;excluirSelecionados.disabled=false;}};
          wrapAnterior.append(tabelaAnterior);conteudo.append(wrapAnterior);painelAnterior.append(conteudo);alternarAnterior.onclick=()=>{conteudo.hidden=!conteudo.hidden;alternarAnterior.textContent=conteudo.hidden?'Ver registros anteriores':'Ocultar registros da fila';alternarAnterior.setAttribute('aria-expanded',String(!conteudo.hidden));};area.append(painelAnterior);
        }

      }; desenhar(); return true;
    } catch(e) { area.textContent=e.message; mensagem.textContent=e.message; return false; }
  }
  $('novo').onclick = () => editar({nome:'',ativa:false,tipo:'daily',intervaloMinutos:1440,timezone:'America/Manaus',horario:{},destinatarios:[],grupos:[],talkGrupos:[],talkModelo:true,fontesIds:[]}); $('atualizar').onclick = async()=>{const b=$('atualizar');b.disabled=true;mensagem.textContent='Atualizando agendamentos...';try{if(await carregar())mensagem.textContent='Agendamentos atualizados.';}finally{b.disabled=false;}}; $('voltar').onclick = () => { $('visao-editor').hidden = true; $('visao-lista').hidden = false; mensagem.textContent = ''; }; $('historico-atual').onclick=()=>historico(atual); $('limpar-historico').onclick=()=>limparHistorico(agendaHistorico); $('fechar-historico').onclick=()=>{ $('visao-historico').hidden=true; $(origemHistorico==='editor'?'visao-editor':'visao-lista').hidden=false; }; $('atualizar-historico').onclick=async()=>{const b=$('atualizar-historico');b.disabled=true;mensagem.textContent='Atualizando hist\u00f3rico...';try{if(await historico(agendaHistorico))mensagem.textContent='Hist\u00f3rico atualizado.';}finally{b.disabled=false;}}; $('filtro-agendas').addEventListener('input',lista); $('alternar-legenda').onclick=()=>{ const legenda=$('legenda'); legenda.hidden=!legenda.hidden; $('alternar-legenda').setAttribute('aria-expanded',String(!legenda.hidden)); $('alternar-legenda').textContent=legenda.hidden?'ⓘ Mostrar legenda':'ⓘ Ocultar legenda'; };
  $('buscar-pessoas').addEventListener('input', desenharPessoas); $('marcar-pessoas').onclick = () => { if (!pessoasDisponiveis) return; const busca=$('buscar-pessoas').value.trim().toLocaleLowerCase('pt-BR'); for(const p of pessoasDisponiveis.filter(p=>`${p.nome} ${p.telefone}`.toLocaleLowerCase('pt-BR').includes(busca))) selecionadas.set(p.telefone,p); desenharPessoas(); resumo(); }; $('limpar-pessoas').onclick = () => { selecionadas.clear(); desenharPessoas(); resumo(); }; $('adicionar-horario').onclick = () => { if ($('horarios').children.length < 10) horario(); };
  form.addEventListener('input', resumo); form.addEventListener('change', recorrencia);
  $('filtro-agendas').addEventListener('focus',()=>{$('filtro-agendas').readOnly=false;},{once:true});
  $('sincronizar-historico').onclick=async()=>{ const botao=$('sincronizar-historico'); botao.disabled=true; try { const r=await api('/api/ia-service/noticias/envios/sincronizar',{method:'POST'}); mensagem.textContent=`${r.consultadas} mensagem(ns) consultada(s) no IA Talk; ${r.indisponiveis||0} indisponível(is).`; await historico(agendaHistorico); } catch(e) { mensagem.textContent=`Não foi possível atualizar as entregas: ${e.message}`; } finally { botao.disabled=false; } };
  // Botão de tela cheia das grades secundárias: ícone leve + dica, igual às grades principais.
  function rotularTelaCheia(b,ativo){ if(window.IaServiceGrade?.botaoIcone) window.IaServiceGrade.botaoIcone(b, ativo ? { icone:'sair_tela_cheia', nome:'Sair da tela cheia', dica:'Sair da tela cheia (Esc)' } : { icone:'tela_cheia', nome:'Tela cheia', dica:'Tela cheia: expandir a grade (Esc para voltar)' }); else b.textContent = ativo ? '⤢ Restaurar' : '⛶ Tela cheia'; }
  function botaoTelaCheia(){ const b=el('button','btn pequeno tela-cheia'); rotularTelaCheia(b,false); return b; }
  function restaurarGrades() { for(const grade of document.querySelectorAll('.grade-cheia.ampliada')) { grade.classList.remove('ampliada'); const b=grade.querySelector('.tela-cheia'); if(b){rotularTelaCheia(b,false);b.setAttribute('aria-pressed','false');} } }
  document.addEventListener('click',ev=>{ const b=ev.target.closest('.tela-cheia'); if(!b)return; ev.preventDefault(); ev.stopPropagation(); const grade=b.closest('.grade-cheia'), abrir=!grade.classList.contains('ampliada'); restaurarGrades(); if(abrir){grade.classList.add('ampliada');rotularTelaCheia(b,true);b.setAttribute('aria-pressed','true'); const d=grade.querySelector('details.historico-recolhivel'); if(d) d.open=true;} });
  document.addEventListener('keydown',ev=>{ if(ev.key==='Escape') restaurarGrades(); });
  form.onsubmit = async e => { e.preventDefault(); const botao = document.querySelector('[form=agenda]'); botao.disabled = true; try { const payload = dados(); if(atual.grupos.some(g=>!g.startsWith('svc:')&&!payload.grupos.includes(g))&&!window.confirm('As listas antigas serão removidas deste agendamento. Confira as novas listas selecionadas antes de continuar.'))return; await api(`/api/ia-service/noticias/agendas${atual.id?'/'+atual.id:''}`, { method: atual.id?'PUT':'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }); $('visao-editor').hidden = true; $('visao-lista').hidden = false; await carregar(); mensagem.textContent = 'Agendamento salvo.'; } catch (err) { mensagem.textContent = err.message; mensagem.scrollIntoView(); } finally { botao.disabled = false; } };
  carregar();
})();
