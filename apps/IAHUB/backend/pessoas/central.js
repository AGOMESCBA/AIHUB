'use strict';
const {createHash,randomUUID}=require('node:crypto');
const {prever,chave,historicoPares}=require('./previa');
const {abrirDestino}=require('./destino');
const fase2=require('./fase2');
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const exigir=(ok,status=403,msg='Operação não autorizada.')=>{
  if(!ok) throw Object.assign(Error(msg),{status});
};
const contrato={
  IAHub:{Conta:['Perfil','Situação','Papéis de plataforma']},
  'IA Command':{'Perfil e ERP':['Papéis','Cliente','Loja','Vendedor','Aprovador','Gestor'],
    Módulos:['Financeiro','Compras','Por ERP','Legado'],'Empresas e filiais':['Empresa','Filiais'],Agendamentos:['Ativos'],WhatsApp:['Vínculo LID','Tipo ERP']},
  'IA Talk':{Perfil:['Papel','Administrador','Consultor'],Setores:['Equipes'],Canais:['Atendimento','Empresa atendida']},
  'IA Service':{'Analista e SoftExpert':['Papel','ID SoftExpert','Chat web','Usuário IAHub','Pré-análise'],Grupos:['Participação'],Preferências:['Resposta']}
};

// Projeção positiva dos adaptadores de amostra. Não repassar metadados livres.
function ler(base,escopo) {
  const {empresa,nome}=base;
  const produtos=base.produtos.filter(s=>escopo.total===true || escopo.produtos?.includes(s));
  exigir(produtos.length);
  const registros=[];
  for(const r of base.registros) {
    exigir(r.empresa===empresa);
    if(!produtos.includes(r.sistema)) continue;
    if(escopo.total!==true && r.sistema==='IA Command') {
      const valor=r.campos['Empresas e filiais']?.Filiais;
      if(typeof valor!=='string') continue;
      let filiais;
      try {
        const itens=valor.trim().startsWith('[')?JSON.parse(valor):valor.split(',');
        if(!Array.isArray(itens)||!itens.every(x=>typeof x==='string')) continue;
        filiais=itens.map(f=>f.trim());
      }catch {continue;}
      if(!filiais?.length || !filiais.every(f=>f && !['Não informado','Ambíguo','—','*'].includes(f) && escopo.filiais?.includes(f))) continue;
    }
    const {sistema,entidade,id,versao,ativo,telefone,tipos}=r;
    exigir(Object.hasOwn(contrato,sistema) && [entidade,id,telefone,r.nome].every(v=>typeof v==='string')
      && typeof ativo==='boolean' && Number.isInteger(versao) && Array.isArray(tipos)
      && tipos.every(t=>['Colaboradores','Clientes'].includes(t)),422,'Origem inválida.');
    const campos={};
    for(const [grupo,lista] of Object.entries(contrato[sistema])) {
      campos[grupo]={};
      for(const campo of lista) {
        const valor=r.campos[grupo]?.[campo] ?? '—';
        exigir(typeof valor==='string',422,'Campo de origem indisponível.');
        campos[grupo][campo]=valor;
      }
    }
    const espelho={empresa,sistema,entidade,id,versao,ativo,nome:r.nome,telefone,tipos:[...tipos],campos};
    if(escopo.total===true && sistema==='IA Talk' && entidade==='membros' && typeof r.usuarioTalk==='string')
      espelho.usuarioTalk=r.usuarioTalk;
    registros.push(espelho);
  }
  return {empresa,nome,produtos,registros};
}

// Somente para gravar o lote parcial. Preserva espelhos de produtos temporariamente
// desabilitados. A leitura da tela continua limitada aos produtos autorizados.
function projetarLoteParcial(ctx,mapa) {
  const registros=[...mapa.values()];
  const produtos=[...new Set([...ctx.base.produtos,...registros.map(r=>r.sistema)])];
  const proj=prever({...ctx.base,produtos,registros},ctx.provas,[],ctx.estado,true);
  exigir(!proj.previa.bloqueado,409,'Seleção inconsistente para importação.');
  return proj;
}

function central(bases,aposCheckpoint,db=abrirDestino(),opcoes={}) {
  const pedidos=opcoes.registroSimulacoes||db.registroSimulacoes();
  const ensaiar=require('./fase3').laboratorio(pedidos);
  const gravacao=require('./gravacao-nome');
  const gravacaoHub=require('./gravacao-hub');
  const gravacaoService=require('./gravacao-service');
  const gravacaoTalk=require('./gravacao-talk');
  const gravacaoCommand=require('./gravacao-command');
  const piloto=gravacao.piloto(db,opcoes.arquivoUsuarios);
  const hub=gravacaoHub.gravacaoHub(db,opcoes.arquivoUsuariosHub);
  const service=gravacaoService.gravacaoService(db,{getPlatformDb:opcoes.getPlatformDb,getServiceDb:opcoes.getServiceDb});
  const talk=gravacaoTalk.gravacaoTalk(db,{getTalkDb:opcoes.getTalkDb});
  const command=gravacaoCommand.gravacaoCommand(db,{getCommandDb:opcoes.getCommandDb});
  const emUso=new Set();
  const somenteImportados=!!opcoes.somenteImportados;
  function executar(sessao,req) {
    exigir(sessao?.autor && sessao.escopos instanceof Map);
    const {empresa,acao,corpo={}}=req;
    if(acao==='Empresas' && Array.isArray(bases)) return bases.filter(f=>sessao.escopos.has(f.base.empresa))
      .map(({base})=>({empresa:base.empresa,nome:base.nome}));
    const escopo=sessao.escopos.get(empresa);
    exigir(escopo && typeof empresa==='string');
    const autor=sessao.autor;
    const total=escopo.total===true;
    if(acao==='Abrir usuários'){
      exigir(total && somenteImportados && sessao.sistema==='ia-admin');
      return fase2.abrirRotina(db,empresa,autor,sessao.sistema,'hub-contas');
    }
    if(acao==='Abrir rotina do Command'||acao==='Consultar rotina do Command'){
      exigir(total&&somenteImportados&&sessao.sistema==='ia-command');
      return fase2.abrirRotina(db,empresa,autor,sessao.sistema,corpo?.id,acao==='Abrir rotina do Command');
    }
    if(acao==='Abrir rotina do Service'||acao==='Consultar rotina do Service'){
      exigir(total&&somenteImportados&&sessao.sistema==='ia-service');
      return fase2.abrirRotina(db,empresa,autor,sessao.sistema,corpo?.id,acao==='Abrir rotina do Service');
    }
    if(acao==='Abrir rotina do Talk'||acao==='Consultar rotina do Talk'){
      exigir(total && somenteImportados && sessao.sistema==='ia-talk');
      return fase2.abrirRotina(db,empresa,autor,sessao.sistema,corpo?.id,acao==='Abrir rotina do Talk');
    }
    const lerAtual=()=>{
      const fonte=typeof bases==='function'?bases(empresa):bases.find(f=>f.base.empresa===empresa);
      exigir(fonte && fonte.base.empresa===empresa);
      const base=ler(fonte.base,escopo);
      const estado=db.estado(empresa);
      // Uma classificação local só vale para a mesma origem e titular.
      // Vínculos explícitos da fonte prevalecem sobre a classificação local.
      if(somenteImportados && total) for(const r of base.registros) {
        if(r.tipos.length) continue;
        const anterior=estado.anteriores.get(chave(r));
        if(anterior?.tipos.length && anterior.nome===r.nome && anterior.telefone===r.telefone &&
           (anterior.classificado || anterior.versao===r.versao)) {
          r.tipos=[...anterior.tipos];
          if(anterior.classificado) r.classificado=true;
        }
      }
      const ausentes=fonte.indisponiveis.filter(s=>base.produtos.includes(s));
      const baseVisivel=somenteImportados && total
        ? {...base,registros:[...estado.anteriores.values()].filter(r=>base.produtos.includes(r.sistema))}
        : base;
      const dados=prever(baseVisivel,total?fonte.provas:new Map(),somenteImportados && total?[]:ausentes,total?estado:undefined,somenteImportados&&total);
      const previaCompleta=somenteImportados && total ? prever(base,fonte.provas,ausentes,estado,true) : dados;
      const assinatura=previaCompleta.previa.referencia;
      const referencia=hash([autor,empresa,assinatura,estado.versao,sessao.sistema]);
      if(somenteImportados && total) dados.previa=previaCompleta.previa;
      dados.previa.referencia=referencia;
      dados.previa.data=new Date().toLocaleString('pt-BR');
      dados.referencia=referencia;
      dados.editar=total;
      if(!total) {
        delete dados.previa;
        delete dados.referencia;
      } else {
        const presentes=new Set(base.registros.map(chave));
        dados.previa.removidos=ausentes.length?null:[...estado.anteriores.keys()].filter(k=>!presentes.has(k)).length;
        dados.lote=estado.atual?.id;
        dados.propostas=[];
        dados.modelo=Object.fromEntries(base.produtos.map(s=>[s,Object.fromEntries(
          Object.entries(contrato[s]).map(([grupo,campos])=>[grupo,Object.fromEntries(campos.map(k=>[k,'']))]))]));
        const fichas=new Map(dados.pessoas.map(p=>[p.id,p]));
        for(const e of estado.historico) {
          const p=fichas.get(e.alvo);
          const legenda=e.instante+' · '+e.operador+' · '+e.tipo;
          if(e.tipo==='Registrar proposta') {
            dados.propostas.push({...e.dados,legenda});
            p?.historico.push(legenda+' · '+e.dados.Nome+' · '+e.dados.Telefone);
          }
          else {
            p?.historico.push(legenda);
          }
        }
        if(!somenteImportados) historicoPares(fichas,estado.historico);
        dados.auditoria=estado.historico.filter(e=>e.tipo!=='Registrar proposta')
          .map(e=>e.instante+' · '+e.operador+' · '+e.tipo+' · '+e.alvo);
      }
      const cadastro=somenteImportados && total ? fase2.projetar(dados,estado,db,sessao.sistema,fonte.base.registros,fonte.catalogoService) : null;
      const ctx={dados,base,estado,ausentes,assinatura,referencia,provas:fonte.provas,cadastro,exclusivas:fonte.exclusivas};
      if(cadastro){piloto.apresentar(ctx,sessao.sistema);hub.apresentar(ctx,sessao.sistema);service.apresentar(ctx,sessao.sistema);talk.apresentar(ctx,sessao.sistema);command.apresentar(ctx,sessao.sistema);}
      return ctx;
    };
    if(gravacao.acoes.includes(acao)){
      exigir(total&&somenteImportados&&sessao.sistema==='ia-admin');
      exigir(!emUso.has(empresa),409,'Empresa em processamento.');
      emUso.add(empresa);
      try{return piloto.executar(lerAtual,empresa,autor,acao,corpo,sessao.usuarioId);}
      finally{emUso.delete(empresa);}
    }
    if(gravacaoHub.acoes.includes(acao)){
      exigir(total&&somenteImportados&&sessao.sistema==='ia-admin');
      exigir(!emUso.has(empresa),409,'Empresa em processamento.');
      emUso.add(empresa);
      try{return hub.executar(lerAtual,empresa,autor,acao,corpo,sessao.usuarioId);}
      finally{emUso.delete(empresa);}
    }
    if(gravacaoService.acoes.includes(acao)){
      exigir(total&&somenteImportados&&sessao.sistema==='ia-service');
      exigir(!emUso.has(empresa),409,'Empresa em processamento.');
      emUso.add(empresa);
      try{return service.executar(lerAtual,empresa,autor,acao,corpo);}
      finally{emUso.delete(empresa);}
    }
    if(gravacaoTalk.acoes.includes(acao)){
      exigir(total&&somenteImportados&&sessao.sistema==='ia-talk');
      exigir(!emUso.has(empresa),409,'Empresa em processamento.');
      emUso.add(empresa);
      try{return talk.executar(lerAtual,empresa,autor,acao,corpo);}
      finally{emUso.delete(empresa);}
    }
    if(gravacaoCommand.acoes.includes(acao)){
      exigir(total&&somenteImportados&&sessao.sistema==='ia-command');
      exigir(!emUso.has(empresa),409,'Empresa em processamento.');
      emUso.add(empresa);
      try{return command.executar(lerAtual,empresa,autor,acao,corpo);}
      finally{emUso.delete(empresa);}
    }
    if(acao==='Prévia de alteração'||acao==='Simular alteração'){
      exigir(total&&somenteImportados&&sessao.sistema);
      exigir(!emUso.has(empresa),409,'Empresa em processamento.');
      emUso.add(empresa);
      try{
        const ctx=lerAtual();
        exigir(ctx.dados.produtos.includes('IAHub'));
        return ensaiar(ctx,acao,corpo,hash([empresa,autor]));
      }finally{emUso.delete(empresa);}
    }
    if(acao==='Comparar fichas'){
      exigir(total&&somenteImportados);
      const ctx=lerAtual();
      exigir(corpo?.referencia===ctx.referencia,409,'Dados alterados. Atualize a tela.');
      const p=ctx.cadastro.porId.get(corpo.id);
      exigir(p);
      return ctx.cadastro.comparar(p,true).pares;
    }
    if(['Listar','Pesquisar','Contar','Relatório','Prévia','Listar importação'].includes(acao)) {
      if(['Prévia','Relatório','Listar importação'].includes(acao)) exigir(total);
      const {dados,base,estado,ausentes,referencia}=lerAtual();
      if(acao==='Prévia') return dados.previa;
      if(acao==='Listar importação') {
        const sistemas={};
        for(const s of base.produtos) sistemas[s]=[];
        for(const r of base.registros) {
          const k=chave(r);
          const anterior=estado.anteriores.get(k);
          sistemas[r.sistema].push({
            chave:k,sistema:r.sistema,entidade:r.entidade,id:r.id,
            nome:r.nome,telefone:r.telefone,vinculo:r.tipos.join(', '),
            papel:r.ativo?Object.values(Object.values(r.campos)[0])[0]:'Inativo',
            ativo:r.ativo,importado:!!anterior,
            status:!anterior?'Novo':JSON.stringify(anterior)===JSON.stringify(r)?'Importado':'Atualizado'
          });
        }
        const importadosPorSistema=Object.fromEntries(base.produtos.map(s=>[s,
          [...estado.anteriores.values()].filter(r=>r.sistema===s).length]));
        return {referencia,empresa,nome:base.nome,produtos:base.produtos,ausentes,sistemas,importadosPorSistema};
      }
      const busca=String(corpo.busca || '').toLowerCase();
      const itens=dados.pessoas.filter(p=>([p.nome,p.telefone,p.email].join(' ')).toLowerCase().includes(busca));
      if(acao==='Contar') return itens.length;
      if(acao==='Listar') return dados;
      return itens.map(({id,nome,telefone,tipos,resumo})=>({id,nome,telefone,tipos,resumo}));
    }
    const daFicha=fase2.acoes.includes(acao);
    exigir(total && ((daFicha && somenteImportados) || ['Confirmar no destino isolado','Reverter lote','Registrar proposta',
      'Manter separados','Desfazer separação','Deixar pendente','Importar seleção','Excluir sistema','Classificar vínculo'].includes(acao)));
    exigir(!emUso.has(empresa),409,'Empresa em processamento.');
    emUso.add(empresa);
    try {
      if(daFicha) return db.atomico(()=>{
        const ctx=lerAtual();
        exigir(corpo?.referencia===ctx.referencia,409,'Dados alterados. Atualize a tela e revise novamente.');
        return fase2.executar(ctx,db,autor,acao,corpo);
      });
      const validar=()=>{
        const ctx=lerAtual();
        exigir(!ctx.dados.previa.bloqueado,409,'Origem indisponível ou inconsistente.');
        exigir(corpo.referencia===ctx.referencia,409,'Dados alterados. Atualize a tela e revise novamente.');
        return ctx;
      };
      if(acao==='Confirmar no destino isolado') {
        const {dados,base,assinatura,referencia,provas,ausentes}=validar();
        const alvo=somenteImportados?prever(base,provas,ausentes,db.estado(empresa),true):dados;
        return db.confirmar({empresa,autor,referencia,assinatura,pessoas:alvo.pessoas,
          registros:new Map(base.registros.map(r=>[chave(r),r])),provas},validar,aposCheckpoint);
      }
      if(acao==='Importar seleção') {
        const ctx=lerAtual();
        exigir(corpo.referencia===ctx.referencia,409,'Dados alterados. Atualize a tela e revise novamente.');
        const porChave=new Map(ctx.base.registros.map(r=>[chave(r),r]));
        let selecionados=[];
        if(corpo.todos===true && typeof corpo.sistema==='string') {
          exigir(ctx.base.produtos.includes(corpo.sistema) && !ctx.ausentes.includes(corpo.sistema),409,'Sistema indisponível.');
          selecionados=ctx.base.registros.filter(r=>r.sistema===corpo.sistema).map(chave);
        } else {
          exigir(Array.isArray(corpo.chaves) && corpo.chaves.length>0,422,'Selecione ao menos um registro para importar.');
          selecionados=[...new Set(corpo.chaves)];
          const sistema=corpo.sistema ?? porChave.get(selecionados[0])?.sistema;
          exigir(sistema && selecionados.every(k=>porChave.get(k)?.sistema===sistema),422,'Selecione registros de um único sistema.');
          exigir(!ctx.ausentes.includes(sistema),409,'Sistema indisponível.');
        }
        const mapa=new Map(ctx.estado.anteriores);
        let alterados=0;
        for(const k of selecionados) {
          const r=porChave.get(k);
          exigir(r,422,'Registro selecionado inválido.');
          if(!mapa.has(k) || JSON.stringify(mapa.get(k))!==JSON.stringify(r)) alterados++;
          mapa.set(k,r);
        }
        if(!alterados) return 'Nenhuma alteração pendente nos registros selecionados.';
        const proj=projetarLoteParcial(ctx,mapa);
        const msg=db.gravarLote({empresa,autor,referencia:ctx.referencia,assinatura:proj.previa.referencia,
          pessoas:proj.pessoas,registros:mapa,provas:ctx.provas,eventoTipo:'Importação seletiva',
          eventoDados:{selecionados:selecionados.length,alterados,sistema:corpo.sistema || 'Misto'}});
        return msg || 'Importação concluída: '+alterados+' registro(s) incorporado(s).';
      }
      if(acao==='Excluir sistema') {
        const ctx=lerAtual();
        exigir(corpo.referencia===ctx.referencia,409,'Dados alterados. Atualize a tela e revise novamente.');
        const {sistema}=corpo;
        exigir(typeof sistema==='string' && ctx.base.produtos.includes(sistema),422,'Sistema inválido.');
        const mapa=new Map();
        let removidos=0;
        for(const [k,r] of ctx.estado.anteriores.entries()) {
          if(r.sistema===sistema) removidos++;
          else mapa.set(k,r);
        }
        if(!removidos) return 'Nenhum registro importado para '+sistema+'.';
        const proj=projetarLoteParcial(ctx,mapa);
        db.gravarLote({empresa,autor,referencia:ctx.referencia,assinatura:proj.previa.referencia,
          pessoas:proj.pessoas,registros:mapa,provas:ctx.provas,eventoTipo:'Exclusão de sistema',
          eventoDados:{sistema,removidos}});
        return 'Importação de '+sistema+' excluída ('+removidos+' registro(s) removido(s)).';
      }
      if(acao==='Classificar vínculo') {
        const ctx=lerAtual();
        exigir(corpo.referencia===ctx.referencia,409,'Dados alterados. Atualize a tela e revise novamente.');
        const p=ctx.dados.pessoas.find(x=>x.id===corpo.id);
        exigir(p && !p.tipos.length && !(p.membros?.length>1) && Array.isArray(corpo.tipos) && corpo.tipos.length>0 &&
          corpo.tipos.every(t=>['Colaboradores','Clientes'].includes(t)),422,'Informe um vínculo válido.');
        const mapa=new Map(ctx.estado.anteriores);
        let atualizados=0;
        for(const k of p.chaves) {
          const r=mapa.get(k);
          if(r) {
            mapa.set(k,{...r,tipos:[...new Set(corpo.tipos)],classificado:true});
            atualizados++;
          }
        }
        exigir(atualizados>0,409,'Importe o registro antes de classificar o vínculo.');
        const proj=projetarLoteParcial(ctx,mapa);
        db.gravarLote({empresa,autor,referencia:ctx.referencia,assinatura:proj.previa.referencia,
          pessoas:proj.pessoas,registros:mapa,provas:ctx.provas,eventoTipo:'Vínculo classificado',
          eventoDados:{id:p.id,tipos:corpo.tipos}});
        return 'Vínculo definido como '+corpo.tipos.join(', ')+' no cadastro de homologação.';
      }
      return db.atomico(()=>{
        const {dados,cadastro}=validar();
        if(acao==='Reverter lote') {
          exigir(dados.lote && corpo.lote===dados.lote,409,'Lote desatualizado.');
          db.reverter(empresa,autor,corpo.lote);
          return 'Lote revertido. Histórico preservado.';
        }
        const p=dados.pessoas.find(p=>p.id===corpo.id);
        if(acao==='Registrar proposta') {
          exigir(corpo.id===undefined || p);
          const {proposta,tipo,alteracoes=[]}=corpo;
          exigir((p?p.tipos:['Colaboradores','Clientes']).includes(tipo));
          exigir(proposta && Object.keys(proposta).length===2 &&
            ['Nome','Telefone'].every(k=>typeof proposta[k]==='string' && proposta[k].trim() && proposta[k].length<=100)
            && /^[+() 0-9.-]+$/.test(proposta.Telefone),422,'Revise nome e telefone.');
          exigir(Array.isArray(alteracoes) && alteracoes.length<=40);
          const campos={};
          for(const item of alteracoes) {
            const {sistema,grupo,campo,valor}=item || {};
            const modelo=p?.sistemas || dados.modelo;
            exigir([sistema,grupo,campo,valor].every(v=>typeof v==='string' && v.trim() && v.length<=100));
            exigir(Object.hasOwn(modelo,sistema) && Object.hasOwn(modelo[sistema],grupo)
              && Object.hasOwn(modelo[sistema][grupo],campo));
            campos[[sistema,grupo,campo].join(' · ')]=valor.trim();
          }
          db.evento(empresa,autor,acao,p?.id || randomUUID(),{Nome:proposta.Nome,Telefone:proposta.Telefone,tipo,novo:!p,campos});
          return 'Proposta registrada sem alterar a origem.';
        }
        const pares=p?.maisPares&&cadastro?cadastro.comparar(p,true).pares:p?.pares;
        const par=pares?.find(x=>x.par===(corpo.par ?? p.par));
        exigir(p?.motivo && (par || (!p.par && acao==='Deixar pendente')) &&
          !!par?.separado===(acao==='Desfazer separação'));
        db.evento(empresa,autor,acao,par?.par || p.id);
        return 'Decisão registrada.';
      });
    } finally {emUso.delete(empresa);}
  }
  return {executar,db,bases,fechar:()=>{pedidos.fechar();db.fechar();}};
}
module.exports={central};
