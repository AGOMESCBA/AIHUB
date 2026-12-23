'use strict';

window.criarClientesRadar = ({ api, executar, mostrar, aviso, alterado, retornar }) => {
  // Mesma lista do backend (radar-clientes-service.js): domínio desses provedores não identifica o cliente.
  const PROVEDORES_COMPARTILHADOS = new Set(('gmail.com googlemail.com hotmail.com hotmail.com.br outlook.com outlook.com.br live.com msn.com yahoo.com yahoo.com.br icloud.com me.com proton.me protonmail.com bol.com.br terra.com.br uol.com.br ig.com.br globo.com globomail.com email-ssl.com.br').split(' '));
  const $ = id => document.getElementById('rc-'+id);
  const helper = window.IaServiceGrade;
  const colunas = [
    ['cliente','Cliente',200],['remetente','E-mail ou domínio',215],['ambiente','Ambiente',140],
    ['recebidos','E-mails com log',140],['ultimo','Último recebimento',180],
    ['cddepartment','Código SE',110],['documento','CNPJ / CPF',155],['solicitante','Solicitante',180],
    ['cduser','CDUSER',100],['iduser','IDUSER',105],['email','E-mail do solicitante',210],['destinatariosResumo','Retorno WhatsApp',150],['situacao','Situação',105]
  ];
  let grade, fechar, editando, pessoas = [], total = 0, whatsLista = [];
  function renderWhatsLista() {
    const el = $('whats-lista');
    if (!el) return;
    el.replaceChildren();
    if (!whatsLista.length) {
      const vazio = document.createElement('span');
      vazio.className = 'orientacao';
      vazio.textContent = 'Nenhum destinatário adicional selecionado (somente o solicitante padrão).';
      el.append(vazio);
      return;
    }
    whatsLista.forEach((d, idx) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border:1px solid var(--border,#e5e7eb);border-radius:6px;background:var(--surface-2,#f8fafc);font-size:13px';
      const info = document.createElement('span');
      info.textContent = [d.nome, d.telefone, d.email].filter(Boolean).join(' - ');
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'btn btn-ghost';
      rm.style.cssText = 'padding:2px 8px;font-size:12px';
      rm.textContent = 'Remover';
      rm.setAttribute('aria-label', 'Remover ' + d.nome + ' da lista de retorno');
      rm.onclick = () => { whatsLista.splice(idx, 1); renderWhatsLista(); avisoWhats(''); };
      row.append(info, rm);
      el.append(row);
    });
  }
  function identidade() {
    const p = pessoas[$('pessoa').value];
    const dl = $('dados');
    dl.replaceChildren();
    dl.hidden = !p;
    if (!p) return;
    const campos = colunas.filter(([k])=>!['remetente','ambiente','situacao','recebidos','ultimo','destinatariosResumo'].includes(k));
    campos.push(['telefone','Telefone']);
    for (const [campo,rotulo] of campos) {
      const item = document.createElement('div');
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = campo === 'cddepartment' ? 'Código SE (CDDEPARTMENT)' : rotulo;
      dd.textContent = p[campo] || 'Não informado';
      item.append(dt,dd);
      dl.append(item);
    }
  }
  function opcoes(rows, selecionar = false) {
    pessoas = rows;
    $('pessoa').replaceChildren(new Option('Selecione o solicitante',''));
    rows.forEach((p,i)=>$('pessoa').add(new Option(p.cliente+' · '+p.solicitante+' · '+p.cduser+(p.telefone?' · '+p.telefone:''),i)));
    if (selecionar && rows.length === 1) $('pessoa').value = '0';
    identidade();
    const sel = $('whats-pessoa');
    if (sel) {
      sel.replaceChildren(new Option(rows.length ? 'Escolha a pessoa para adicionar' : 'Busque acima e escolha a pessoa', ''));
      rows.forEach((p,i)=>sel.add(new Option(p.solicitante+' · '+p.cliente+(p.telefone?' · '+p.telefone:' · sem telefone'),i)));
    }
  }
  // Avisos do "+ Adicionar" logo abaixo da seção (o topo da página fica longe).
  function avisoWhats(texto, erro = false) {
    const el = $('whats-aviso');
    if (!el) return erro && texto ? aviso(texto) : undefined;
    el.textContent = texto;
    el.hidden = !texto;
    el.style.color = erro ? 'var(--danger,#b91c1c)' : '';
  }
  let emailOriginal = '', origemRadar;
  function configurarTipo() {
    const amplo = $('tipo').value === 'dominio';
    const campo = $('remetente');
    campo.type = amplo ? 'text' : 'email';
    campo.placeholder = amplo ? 'cliente.com.br' : 'protheus@cliente.com.br';
    $('rotulo').textContent = amplo ? 'Domínio exclusivo do cliente' : 'E-mail do remetente';
    campo.value = amplo ? emailOriginal.split('@').pop() : emailOriginal;
  }
  $('tipo').onchange = ()=>{
    if ($('tipo').value === 'dominio') emailOriginal = $('remetente').value;
    configurarTipo();
  };
  function editar(registro = null, origem = null) {
    origemRadar = origem;
    const voltarRotulo = $('voltar').querySelector('.btn-rotulo');
    if (voltarRotulo) voltarRotulo.textContent = origem ? 'Voltar ao Radar' : 'Voltar à lista';
    else $('voltar').textContent = origem ? '← Voltar ao Radar' : '← Voltar à lista';
    fechar?.();
    editando = registro;
    $('form').reset();
    $('titulo').textContent = registro ? 'Editar vínculo' : 'Novo vínculo';
    $('sub').textContent = $('fonte').textContent;
    const chave = registro?.remetente || origem?.remetente || '';
    const amplo = !!registro && chave.startsWith('@');
    emailOriginal = amplo ? '' : chave;
    $('tipo').value = amplo ? 'dominio' : 'email';
    configurarTipo();
    if (amplo) $('remetente').value = chave.slice(1);
    // Provedor compartilhado (@gmail.com, @hotmail.com...) não identifica o cliente: não vira termo de busca.
    const dominioOrigem = origem?.remetente?.includes('@') ? origem.remetente.slice(origem.remetente.lastIndexOf('@') + 1).toLowerCase() : '';
    if (dominioOrigem && !PROVEDORES_COMPARTILHADOS.has(dominioOrigem)) $('termo').value = '@' + dominioOrigem;
    const ambientes = origem?.ambientes || '';
    $('ambiente').value = registro?.ambiente ?? origem?.ambiente ?? (ambientes.includes(',') ? '' : ambientes);
    $('ativo').value = registro?.ativo === 0 ? '0' : '1';
    whatsLista = Array.isArray(registro?.destinatariosWhatsapp) ? registro.destinatariosWhatsapp.map(d => ({ ...d })) : [];
    renderWhatsLista();
    avisoWhats('');
    opcoes(registro ? [registro] : [],true);
    mostrar('rc-form');
    $('alcance').hidden = !origem;
    $('alcance').textContent = origem ? 'E-mail #'+origem.id+' · Ambientes observados: '+(ambientes || 'nenhum')+
      '. O campo vazio aplica o vínculo a todos os ambientes, inclusive no histórico.' : '';
    aviso('');
    $('remetente').focus();
  }
  function acoes(cell) {
    const r = cell.getRow().getData();
    const el = document.createElement('div');
    for (const [icone,rotulo] of [['editar','Editar'],['excluir','Excluir']]) {
      const btn = helper.botaoAcao({icone,dica:rotulo+' vínculo de '+r.remetente,perigo:icone==='excluir'});
      btn.onclick = () => {
        if (icone === 'editar') return editar(r);
        if (!confirm('Excluir o vínculo de '+r.remetente+' com '+r.cliente+'? Os logs permanecerão no Radar.')) return;
        executar(async()=>{
          await api('/clientes/'+r.id,'DELETE',{versao:r.versao});
          alterado();
          await listar();
          aviso('Vínculo excluído.');
        });
      };
      el.append(btn);
    }
    return el;
  }
  function iniciar() {
    const altura = 'max(320px, calc(100dvh - 174px))';
    fechar = helper.telaCheia($('cartao'),$('expandir'),ativa=>grade.setHeight(ativa?'100%':altura));
    grade = new Tabulator('#rc-grade',{
      movableColumns: true,
      persistenceID: 'ia_service_rc_tab_v1',
      persistence: { columns: true },
      height:altura,layout:'fitColumns',placeholder:'Nenhum vínculo cadastrado para esta fonte.',
      groupHeader:(v,n)=>{const span=document.createElement('span');span.textContent=(v||'Todos')+' · '+n;return span.outerHTML;},
      columns:[...colunas.map(([field,title,minWidth])=>({
        field,title,minWidth,formatter:'plaintext',headerFilter:'input',headerFilterPlaceholder:'Filtrar…',
        titleFormatter:()=>{const s=document.createElement('span');s.textContent=title;helper.campoArrastavel(s,field);return s;}
      })),{title:'Ações',width:96,frozen:true,cssClass:'td-acoes',headerSort:false,formatter:acoes}]
    });
    grade.on('dataFiltered',()=>queueMicrotask(()=>{
      const n = grade.getDataCount('active');
      $('contagem').textContent = (n===total ? total : n+' de '+total)+(total===1?' vínculo':' vínculos');
    }));
    return new Promise(resolve=>grade.on('tableBuilt',()=>{
      const agruparDia = campo => row => { const m = /\d{2}\/\d{2}\/\d{4}/.exec(String(row?.[campo] || '')); return m ? m[0] : (row?.[campo] || 'Sem data'); };
      helper.painel({grade:$('cartao'),barra:$('barra'),campos:colunas.map(c=>c.slice(0,2)),chave:'ia_service_rc_agrup_v1',aplicar:c=>grade.setGroupBy(c.length?c.map(x=>x==='ultimo'?agruparDia(x):x):false)});
      resolve();
    }));
  }
  async function listar() {
    mostrar('rc-lista');
    aviso('');
    if (!grade) await iniciar();
    else grade.redraw(true);
    const rows = await api('/clientes');
    total = rows.length;
    await grade.replaceData(rows.map(r=>({...r,
      destinatariosResumo: Array.isArray(r.destinatariosWhatsapp) && r.destinatariosWhatsapp.length ? r.destinatariosWhatsapp.map(d=>d.nome).join(', ') : '—',
      ultimo:r.ultimo ? new Date(r.ultimo).toLocaleString('pt-BR') : 'Sem registro',situacao:r.ativo?'Ativo':'Inativo'})));
  }
  $('novo').onclick = ()=>editar();
  $('atualizar').onclick = ()=>executar(listar);
  $('voltar').onclick = ()=>origemRadar ? retornar() : executar(listar);
  $('pessoa').onchange = identidade;
  if ($('add-whats')) $('add-whats').onclick = () => {
    const sel = $('whats-pessoa');
    const p = pessoas[sel ? sel.value : $('pessoa').value];
    if (!p) return avisoWhats('Busque no SoftExpert e escolha a pessoa no campo acima do botão.', true);
    const tel = String(p.telefone || '').replace(/\D/g, '');
    if (tel.length < 10) return avisoWhats(`${p.solicitante} não tem telefone válido no SoftExpert (IDPHONE). Cadastre o telefone lá e busque de novo.`, true);
    if (whatsLista.some(d => String(d.telefone).slice(-8) === tel.slice(-8))) return avisoWhats(`${p.solicitante} já está na lista de retorno.`, true);
    whatsLista.push({ nome: p.solicitante, telefone: tel, cduser: p.cduser, ...(p.email ? { email: p.email } : {}) });
    renderWhatsLista();
    if (sel) sel.value = '';
    avisoWhats(`${p.solicitante} adicionado. Clique em Salvar para gravar.`);
  };
  $('termo').onkeydown = e=>{if(e.key==='Enter'){e.preventDefault();$('buscar').click();}};
  $('buscar').onclick = ()=>executar(async()=>{
    opcoes([]);
    aviso('Consultando o SoftExpert…');
    const rows = await api('/solicitantes','POST',{termo:$('termo').value.trim()});
    opcoes(rows.slice(0,50),true);
    aviso(!rows.length ? 'Nenhum solicitante ativo encontrado.' : rows.length>50 ? 'Mostrando os primeiros 50. Refine a busca.' : 'Solicitantes encontrados: '+rows.length);
  });
  $('form').onsubmit = async e=>{
    e.preventDefault();
    let salvo = false;
    await executar(async()=>{
      const p = pessoas[$('pessoa').value];
      if (!p) throw new Error('Selecione o solicitante.');
      const tipo = $('tipo').value, valor = $('remetente').value.trim();
      if (origemRadar && !$('ambiente').value.trim() &&
          !confirm('Aplicar este vínculo a todos os ambientes de '+valor+', inclusive nos e-mails já recebidos?')) return;
      const dados = { tipo, remetente:tipo==='dominio' ? '@'+valor.replace(/^@/,'') : valor, ambiente:$('ambiente').value, ativo:$('ativo').value==='1',
        cduser:p.cduser, cddepartment:p.cddepartment, destinatariosWhatsapp: whatsLista, versao:editando?.versao };
      aviso('Conferindo o solicitante no SoftExpert…');
      await api(editando ? '/clientes/'+editando.id : '/clientes',editando?'PUT':'POST',dados);
      alterado();
      if (origemRadar) { salvo = true; return; }
      await listar();
      aviso('Vínculo salvo. O Radar usará os dados atualizados.');
    });
    if (salvo) retornar();
  };
  return {
    abrir(fonte,origem) {
      $('fonte').textContent = fonte;
      if (origem) editar(null,origem);
      else executar(listar);
    },
    fechar:()=>fechar?.(),
    limpar(){grade?.clearData();opcoes([]);$('form').reset();editando=null;}
  };
};
