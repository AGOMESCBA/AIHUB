'use strict';
// Cadastro de listas e usuários da empresa para envios individuais do IA Talk.
(function () {
  const $=id=>document.getElementById(id), aviso=$('aviso'); let usuarios=[],atual=null,selecionados=new Set();
  /** Cria elemento textual sem interpretar conteúdo cadastrado como HTML. */
  function texto(tag,valor){const e=document.createElement(tag);e.textContent=valor;return e;}
  /** Atualiza as listas, mantendo os filtros da grade e a edição em página. */
  async function carregar() {
    const estado = $('estado-listas');
    $('tabela-listas').hidden = true;
    TalkUI.estado(estado, 'carregando', { titulo: 'Carregando listas…' });
    try {
      const { itens } = await TalkApi.get('/listas-destinatarios');
      await tabela.replaceData(itens.map((item) => ({ ...item, situacao: item.ativa ? 'Ativa' : 'Desligada' })));
      estado.hidden = true;
      $('tabela-listas').hidden = false;
      tabela.redraw();
      aviso.textContent = '';
    } catch (erro) {
      TalkUI.estadoDoErro(estado, erro, carregar);
    }
  }
  /** Apresenta os usuários ativos e conserva a seleção ao filtrar. */
  function desenharMembros(){const area=$('membros'),busca=$('busca').value.trim().toLocaleLowerCase('pt-BR');area.replaceChildren();const visiveis=usuarios.filter(u=>u.nome.toLocaleLowerCase('pt-BR').includes(busca));for(const u of visiveis){const l=document.createElement('label'),c=document.createElement('input'),conteudo=document.createElement('span');c.type='checkbox';c.checked=selecionados.has(u.id);c.onchange=()=>{if(c.checked)selecionados.add(u.id);else selecionados.delete(u.id);};conteudo.append(texto('strong',u.nome),texto('small',u.telefone_mascarado));l.append(c,conteudo);area.append(l);}if(!visiveis.length)area.append(texto('p','Nenhum usuário ativo encontrado.'));}
  /** Abre o editor e obtém a composição mais recente da empresa. */
  async function editar(id){try{const dados=await Promise.all([TalkApi.get('/listas-destinatarios/opcoes'),id?TalkApi.get('/listas-destinatarios/'+encodeURIComponent(id)):Promise.resolve(null)]);usuarios=dados[0].usuarios;atual=dados[1];selecionados=new Set((atual?.membros||[]).filter(m=>m.ativo).map(m=>m.id));$('formulario').elements.nome.value=atual?.nome||'';$('formulario').elements.descricao.value=atual?.descricao||'';$('formulario').elements.ativa.value=String(atual?!!atual.ativa:true);$('busca').value='';$('titulo-editor').textContent=atual?'Editar lista':'Nova lista';aviso.textContent=(atual?.membros||[]).some(m=>!m.ativo)?'Usuários inativos não recebem mensagens e serão retirados ao salvar.':'';desenharMembros();$('visualizacao').hidden=true;$('editor').hidden=false;}catch(e){aviso.textContent=e.message;}}
  $('formulario').onsubmit=async e=>{e.preventDefault();const form=e.currentTarget,b=e.submitter;b.disabled=true;try{const corpo={nome:form.elements.nome.value,descricao:form.elements.descricao.value,ativa:form.elements.ativa.value==='true',membros:[...selecionados]};if(atual)await TalkApi.put('/listas-destinatarios/'+encodeURIComponent(atual.id),corpo);else await TalkApi.post('/listas-destinatarios',corpo);$('editor').hidden=true;$('visualizacao').hidden=false;await carregar();aviso.textContent='Lista salva.';}catch(err){aviso.textContent=err.message;}finally{b.disabled=false;}};
  $('nova').onclick=()=>editar(null);$('cancelar').onclick=()=>{$('editor').hidden=true;$('visualizacao').hidden=false;aviso.textContent='';};$('atualizar').onclick=carregar;$('busca').oninput=desenharMembros;
  let tabela;
  const painelGrupo = TalkUI.agruparGrade('#tabela-listas', 'talk_listas_grupo', () => tabela);
  tabela = new Tabulator('#tabela-listas', {
    movableColumns: true,
    layout: 'fitColumns', maxHeight: 'calc(100vh - 240px)', index: 'id',
    placeholder: () => tabela.getDataCount() ? 'Nenhuma lista com estes filtros.' : 'Nenhuma lista cadastrada. Clique em Nova lista para começar.',
    groupHeader: (valor, total) => `${TalkUI.esc(valor ?? 'Sem valor')} <span>(${total})</span>`,
    columns: [
      { title: 'Lista', field: 'nome', minWidth: 135, headerFilter: 'input', formatter: 'plaintext' },
      { title: 'Descrição', field: 'descricao', minWidth: 145, headerFilter: 'input', formatter: (celula) => TalkUI.esc(celula.getValue() || '—') },
      { title: 'Usuários', field: 'membros_count', minWidth: 90, sorter: 'number', headerFilter: 'input' },
      { title: 'Situação', field: 'situacao', minWidth: 105, headerFilter: 'list', headerFilterParams: { values: ['Ativa', 'Desligada'], clearable: true } },
      {
        title: 'Ações', width: 90, headerSort: false,
        formatter: (celula) => {
          const botao = texto('button', 'Editar');
          botao.type = 'button';
          botao.className = 'btn btn-ghost';
          botao.onclick = () => editar(celula.getRow().getData().id);
          return botao;
        },
      },
    ],
  });
  tabela.on('tableBuilt', () => {
    painelGrupo.refresh();
    painelGrupo.applyToTable();
    carregar();
  });
})();
