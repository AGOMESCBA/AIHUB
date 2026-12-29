'use strict';
// Eventos exclusivos do cadastro local. Nenhum deles altera os contratos de autenticação.
const {randomUUID,createHash}=require('node:crypto');
const {chave:chaveOrigem,historicoPares}=require('./previa');
const rotinas=[
  ['hub-contas','IAHub','Usuários e permissões','2.4'],
  ['service-numeros','IA Service','Números autorizados','2.5'],
  ['service-consultores','IA Service','Consultores e SoftExpert','2.5'],
  ['talk-usuarios','IA Talk','Usuários e papéis','2.6'],
  ['command-numeros','IA Command','Números autorizados','2.7'],
  ['command-modulos','IA Command','Permissões por módulo','2.7'],
  ['command-empresas','IA Command','Empresas e filiais','2.7']
];
const esquema={
  'IAHub':{Login:{obrigatorio:true},Perfil:{opcoes:['Usuário','Administrador'],obrigatorio:true},Sistemas:{},Permissões:{}},
  'IA Service':{
    'ID SoftExpert':{max:40},Papel:{opcoes:['Analista','Gestor','Consultor'],obrigatorio:true},
    'Usuário IAHub':{catalogo:'usuarios'},'Pré-análise':{opcoes:['Sim','Não']},'Chat web':{opcoes:['Ativo','Inativo']},
    Grupos:{lista:true,catalogo:'grupos'},Preferências:{opcoes:['NATURAL','ORIGINAL']}
  },
  'IA Talk':{Papel:{opcoes:['Atendente','Supervisor','Administrador da empresa','Auditor'],obrigatorio:true},Setores:{quando:['Papel','Atendente']},Equipes:{}},
  'IA Command':{
    ERP:{opcoes:['Protheus','SoftExpert'],obrigatorio:true},
    Módulos:{obrigatorio:true,lista:true},
    Papel:{obrigatorio:true,porERP:{Protheus:['Vendedor','Aprovador','Cliente','Gestor'],SoftExpert:['Cliente','Cliente gestor','Analista','Gestor']}},
    'Código do vendedor':{quando:['Papel','Vendedor']},'Código do aprovador':{quando:['Papel','Aprovador']},
    Cliente:{quando:['Papel','Cliente'],erp:'Protheus'},Loja:{erp:'Protheus'},
    'Código da identidade':{quando:['ERP','SoftExpert']},
    Liberado:{opcoes:['Sim','Não'],obrigatorio:true},
    'Chat web':{erp:'Protheus',opcoes:['Ativo','Inativo']},
    Empresas:{quando:['Chat web','Ativo'],erp:'Protheus',lista:true},
    Filiais:{quando:['Chat web','Ativo'],erp:'Protheus',lista:true}
  }
};
const repetiveis=['IA Command','IA Service'];
const acoes=['Salvar ficha','Unificar pessoas','Desfazer unificação','Alterar chave'];
const digitos=v=>String(v||'').replace(/\D/g,'');
const celular=v=>{
  const n=digitos(v);
  return [10,11].includes(n.length)?'55'+n:n;
};
const nome=v=>String(v||'').trim().toLocaleLowerCase('pt-BR');
const unico=xs=>[...new Set(xs)];
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const objeto=x=>x && typeof x==='object' && !Array.isArray(x);
function validar(ok,msg,status=422) {
  if(!ok) throw Object.assign(new Error(msg),{status});
}
function texto(v,max=120) {
  validar(typeof v==='string' && v.trim().length<=max && !/[\u0000-\u001f]/.test(v),'Valor inválido ou longo demais.');
  return v.trim();
}
function motivo(v) {
  const s=texto(v||'',300);
  validar(s.length>=5,'Registre uma justificativa com pelo menos 5 caracteres.');
  return s;
}
function campos(obj,permitidos) {
  validar(objeto(obj)&&Object.keys(obj).every(k=>permitidos.includes(k)),'Campo não permitido.');
}
function validarVinculo(s,entrada,usuarios){
  const modelo=esquema[s];
  campos(entrada,Object.keys(modelo));
  const valores={};
  for(const [k,d] of Object.entries(modelo)){
    const bruto=entrada[k]??'';
    const v=d.lista&&Array.isArray(bruto)?bruto.map(x=>texto(x)).join(','):texto(bruto,d.max||120);
    const aplicavel=(!d.erp||d.erp===valores.ERP)&&(!d.quando||valores[d.quando[0]]===d.quando[1]);
    validar(aplicavel||!v,s+' · Campo incompatível: '+k+'.');
    if(aplicavel&&(d.obrigatorio||d.quando)&&!(k==='Código da identidade'&&valores.Papel==='Gestor')) validar(v,s+' · Preencha '+k+'.');
    if(!v) continue;
    const opcoes=d.porERP?.[valores.ERP]||d.opcoes;
    validar(!opcoes||opcoes.includes(v),s+' · Confira '+k+'.');
    if(d.lista){
      const itens=v.split(',').map(x=>x.trim());
      validar(itens.length<=100&&itens.every(Boolean)&&unico(itens.map(nome)).length===itens.length,s+' · Revise '+k+'.');
      valores[k]=itens;
    }else valores[k]=v;
  }
  if(s==='IA Service'&&valores['Chat web']==='Ativo'){
    validar(valores['ID SoftExpert'],'Informe ID SoftExpert para Chat web.');
    validar(valores.Papel!=='Consultor','Para Chat web, informe Analista ou Gestor em um vínculo próprio.');
  }
  if(valores['Usuário IAHub']) validar(usuarios.has(valores['Usuário IAHub']),'Usuário IAHub indisponível nesta empresa.');
  return valores;
}
function validarFicha(f,produtos,sistemaAtual,usuarios,grupos) {
  campos(f,['nome','telefone','email','ativo','tipos','vinculos']);
  const {ativo,tipos}=f;
  const ficha={nome:texto(f.nome),telefone:texto(f.telefone||'',30),email:texto(f.email||'',254).toLowerCase(),ativo,tipos,vinculos:{}};
  validar(ficha.nome && typeof ativo==='boolean','Informe o nome e a situação.');
  validar(Array.isArray(tipos)&&tipos.length>0&&unico(tipos).length===tipos.length&&tipos.every(t=>['Colaboradores','Clientes'].includes(t)),'Escolha o tipo de vínculo.');
  validar(ficha.email||ficha.telefone,'Informe um celular ou e-mail.');
  validar(!ficha.email||/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ficha.email),'Confira o e-mail.');
  validar(!ficha.telefone||(/^\+?[\d ().-]+$/.test(ficha.telefone)&&/^\d{10,15}$/.test(digitos(ficha.telefone))),'Informe um celular com DDD.');
  if(sistemaAtual) validar(ficha.telefone,sistemaAtual+' exige celular.');
  campos(f.vinculos,produtos);
  for(const [s,entrada] of Object.entries(f.vinculos)){
    if(s!=='IAHub') validar(ficha.telefone,s+' exige celular.');
    const multiplo=repetiveis.includes(s);
    const itens=multiplo&&Array.isArray(entrada)?entrada:[entrada];
    validar(itens.length>0&&itens.length<=100,'Revise os vínculos de '+s+'.');
    const vistos=new Map();
    const linhas=itens.map(item=>{
      const v=validarVinculo(s,item,usuarios);
      if(s==='IA Service'){
        // Uma pessoa pode ser consultor e também ter um papel de chat.
        if(v['Usuário IAHub']){
          const conta='conta:'+v['Usuário IAHub']+':'+(v.Papel==='Consultor'?'consultor':'chat');
          validar(!vistos.has(conta),'Usuário IAHub já vinculado a este papel na empresa.');
          vistos.set(conta,true);
        }
        const id=nome(v['ID SoftExpert']);
        validar((v.Grupos||[]).every(id=>grupos.has(id)),'Grupo indisponível nesta empresa.');
        if(id){
          const anterior=vistos.get('se:'+id);
          validar(!anterior||(v['Usuário IAHub']&&anterior['Usuário IAHub']===v['Usuário IAHub']&&
            (v.Papel==='Consultor')!==(anterior.Papel==='Consultor')),'ID SoftExpert repetido.');
          vistos.set('se:'+id,v);
        }
      }
      if(s==='IA Command') for(const modulo of v.Módulos){
        const id=v.ERP+'|'+nome(modulo);
        const anterior=vistos.get(id);
        validar(!anterior||(v.ERP==='Protheus'&&anterior.liberado===v.Liberado&&!anterior.papeis.has(v.Papel)),
          'Módulo repetido ou com liberações divergentes.');
        const linha=anterior||{liberado:v.Liberado,papeis:new Set()};
        linha.papeis.add(v.Papel);
        vistos.set(id,linha);
      }
      return v;
    });
    ficha.vinculos[s]=multiplo?linhas:linhas[0];
  }
  validarPerfil(ficha.vinculos['IA Command']||[]);
  return ficha;
}

// Um número Protheus possui um único nível de acesso e códigos compartilhados pelos módulos.
function validarPerfil(linhas){
  const perfil=new Map();
  for(const v of linhas.flat().filter(x=>x.ERP==='Protheus')){
    const campos={Tipo:v.Papel==='Gestor'?'Gestor':'Restrito'};
    if(!v.espelho) campos['Chat web']=v['Chat web']||'Inativo';
    for(const k of ['Código do vendedor','Código do aprovador','Cliente','Loja','Empresas','Filiais'])
      if(v[k]) campos[k]=Array.isArray(v[k])?JSON.stringify([...v[k]].sort()):v[k];
    for(const [k,valor] of Object.entries(campos)){
      validar(!perfil.has(k)||perfil.get(k)===valor,'Protheus · '+k+' divergente para o mesmo número.');
      perfil.set(k,valor);
    }
  }
}

const integradas=new Map([['hub-contas','ia-admin'],['talk-usuarios','ia-talk'],['service-numeros','ia-service'],['service-consultores','ia-service'],
  ['command-numeros','ia-command'],['command-modulos','ia-command'],['command-empresas','ia-command']]);
const modoAtual=dados=>dados?.modo==='novo'?'novo':'antigo';

function abrirRotina(db,empresa,autor,sistema,id,registrar=true){
  validar(integradas.get(id)===sistema&&!!sistema,'Operação não autorizada.',403);
  return db.atomico(()=>{
    const [linha]=db.consultar("SELECT dados FROM HUB_Evento WHERE empresa=? AND tipo='Alterar chave' AND alvo=? ORDER BY seq DESC LIMIT 1",empresa,id);
    const caminho=modoAtual(linha&&JSON.parse(linha.dados));
    if(registrar) db.evento(empresa,autor,'Uso da rotina',id,{caminho});
    return {empresa,id,caminho};
  });
}

function chaves(produtos,historico) {
  return rotinas.map(([id,sistema,rotina,etapa])=>{
    const eventos=historico.filter(e=>e.alvo===id);
    const troca=eventos.filter(e=>e.tipo==='Alterar chave').at(-1);
    const uso=eventos.filter(e=>e.tipo==='Uso da rotina').at(-1);
    const disponivel=produtos.includes(sistema);
    const pronta=disponivel&&integradas.has(id);
    const modo=pronta?modoAtual(troca?.dados):'antigo';
    const escrita=eventos.findLast(e=>e.tipo==='Alterar gravação');
    const ligada=id==='hub-contas'&&modo==='novo'&&escrita?.seq>troca?.seq&&escrita.dados.ligada===true;
    const escritaHub=eventos.findLast(e=>e.tipo==='Alterar gravação IAHub');
    const ligadaHub=id==='hub-contas'&&modo==='novo'&&escritaHub?.seq>troca?.seq&&escritaHub.dados.ligada===true;
    const escritaService=eventos.findLast(e=>e.tipo==='Alterar gravação Service');
    const ligadaService=id==='service-numeros'&&modo==='novo'&&escritaService?.seq>troca?.seq&&escritaService.dados.ligada===true;
    const escritaTalk=eventos.findLast(e=>e.tipo==='Alterar gravação Talk');
    const ligadaTalk=id==='talk-usuarios'&&modo==='novo'&&escritaTalk?.seq>troca?.seq&&escritaTalk.dados.ligada===true;
    const escritaCommand=eventos.findLast(e=>e.tipo==='Alterar gravação Command');
    const ligadaCommand=id==='command-numeros'&&modo==='novo'&&escritaCommand?.seq>troca?.seq&&escritaCommand.dados.ligada===true;
    return {id,sistema,rotina,etapa,disponivel,pronta,modo,gravacao:ligada,geracao:ligada?escrita.seq:0,
      gravacaoHub:ligadaHub,geracaoHub:ligadaHub?escritaHub.seq:0,
      gravacaoService:ligadaService,geracaoService:ligadaService?escritaService.seq:0,
      gravacaoTalk:ligadaTalk,geracaoTalk:ligadaTalk?escritaTalk.seq:0,
      gravacaoCommand:ligadaCommand,geracaoCommand:ligadaCommand?escritaCommand.seq:0,
      alteracao:troca?troca.instante+' · '+troca.operador:'Sem alterações',
      uso:uso?uso.instante+' · '+uso.dados.caminho:'Sem uso registrado'};
  });
}

// Os UUIDs das origens continuam estáveis no destino. A unificação é uma
// composição reversível e não regrava os lotes importados.
function projetar(dados,estado,db,sistema,origens=[],catalogoService={usuarios:[],grupos:[]}) {
  const {empresa,produtos}=dados;
  const historico=estado.historico;
  const ids=new Map(db.consultar('SELECT chave,uuid FROM HUB_Pessoa WHERE empresa=?',empresa).map(x=>[x.chave,x.uuid]));
  const fichas=new Map(),unioes=new Map(),edicoes=new Map();
  const porId=new Map();
  const membros=new Map();
  if(sistema==='ia-talk'&&produtos.includes('IA Talk')){
    for(const r of origens){
      if(r.empresa===empresa&&r.sistema==='IA Talk'&&r.entidade==='membros'&&r.usuarioTalk)
        membros.set(r.id,r);
    }
  }
  for(const p of dados.pessoas){
    p.uuid=ids.get(p.id);
    p.contasTalk=[];
    for(const k of p.chaves){
      const espelho=estado.anteriores.get(k);
      if(espelho.sistema!=='IA Talk'||espelho.entidade!=='membros') continue;
      const atual=membros.get(espelho.id);
      if(atual&&atual.nome===espelho.nome&&atual.telefone===espelho.telefone&&
        (espelho.usuarioTalk?atual.usuarioTalk===espelho.usuarioTalk:atual.versao===espelho.versao))
        p.contasTalk.push({id:atual.usuarioTalk,nome:atual.nome});
      else if(sistema==='ia-talk') p.talkDesatualizado=true;
    }
    p.contasHub=p.chaves.map(k=>estado.anteriores.get(k))
      .filter(r=>r.sistema==='IAHub'&&r.entidade==='usuarios')
      .map(r=>({id:r.id,nome:r.nome}));
    p.email='';
    p.vinculos={};
    p.origens=p.chaves.map(k=>{
      const r=estado.anteriores.get(k);
      return {fonte:r.sistema+' · '+r.entidade+' #'+r.id,valores:{Nome:r.nome,Telefone:r.telefone,Vínculo:r.tipos.join(', '),Papel:r.ativo?Object.values(Object.values(r.campos)[0])[0]:'Inativo'}};
    });
    p.baseIdentidade=hash([p.uuid,p.nome,p.telefone,[...p.chaves].sort()]);
    porId.set(p.id,p);
  }
  for(const e of historico){
    if(e.tipo==='Salvar ficha'){
      fichas.set(e.alvo,e.dados);
      if(!edicoes.has(e.alvo)) edicoes.set(e.alvo,[]);
      edicoes.get(e.alvo).push(e.instante+' · '+e.operador+' · Ficha salva');
    }
    if(e.tipo==='Unificar pessoas') unioes.set(e.alvo,e);
    if(e.tipo==='Desfazer unificação') unioes.delete(e.alvo);
  }
  for(const [id,registro] of fichas){
    let p=porId.get(id);
    if(!p && registro.local){
      p={id,uuid:id,baseIdentidade:id,contasTalk:[],contasHub:[],chaves:[],origens:[],sistemas:{},resumo:{},historico:[]};
      porId.set(id,p);
    }
    if(!p) continue;
    if(p.baseIdentidade!==registro.baseIdentidade){
      p.fichaAnterior={...registro.ficha,vinculos:Object.fromEntries(Object.entries(registro.ficha.vinculos).filter(([s])=>produtos.includes(s)))};
      p.revisao='A identificação na origem mudou. Revise antes de reaplicar a ficha.';
      continue;
    }
    Object.assign(p,registro.ficha);
    p.vinculos=Object.fromEntries(Object.entries(p.vinculos).filter(([s])=>produtos.includes(s)));
    for(const s of Object.keys(p.vinculos)) p.resumo[s] ||= 'Cadastro local';
  }
  const originais=new Map();
  for(const p of porId.values()){
    p.assinaturaPessoa=p.baseIdentidade;
    p.membros=[p.id];
    if(!p.chaves.length) p.historico.push(...(edicoes.get(p.id)||[]));
    if(!p.origens.length) p.origens=[{fonte:'Cadastro local · '+p.id.slice(0,8),valores:{Nome:p.nome,Telefone:p.telefone,'E-mail':p.email}}];
    originais.set(p.id,{sistemas:p.sistemas,nome:p.nome,telefone:p.telefone,email:p.email,ativo:p.ativo,tipos:p.tipos,vinculos:p.vinculos});
  }
  historicoPares(porId,historico);
  const unificacoes=[];
  for(const [id,e] of unioes){
    const {principal,outra,assinaturas,justificativa}=e.dados;
    const a=porId.get(principal), b=porId.get(outra);
    const vigente=!!(a&&b&&a!==b&&a.assinaturaPessoa===assinaturas[0]&&b.assinaturaPessoa===assinaturas[1]);
    unificacoes.push({id,principal:a?.nome||'Origem indisponível',outra:b?.nome||'Origem indisponível',vigente,justificativa,instante:e.instante});
    if(!vigente){
      for(const p of [a,b]) if(p) p.revisao='Unificação suspensa por mudança de identidade ou origem ausente.';
      continue;
    }
    a.membros.push(...b.membros);
    a.ultimaUniao=id;
    a.tipos=unico([...a.tipos,...b.tipos]);
    a.origens.push(...b.origens);
    a.chaves.push(...b.chaves);
    a.contasHub.push(...b.contasHub);
    a.contasTalk.push(...b.contasTalk);
    a.talkDesatualizado ||= b.talkDesatualizado;
    a.historico.push(...b.historico,e.instante+' · '+e.operador+' · Unificação · '+justificativa);
    // Nunca modificar os grupos das partes originais, usados também na reversão.
    a.sistemas={...a.sistemas};
    for(const [s,grupos] of Object.entries(b.sistemas)){
      if(!a.sistemas[s]) a.sistemas[s]=grupos;
      else {
        const todos={...a.sistemas[s]};
        for(const [k,v] of Object.entries(grupos)){
          let label=k,i=1;
          while(Object.hasOwn(todos,label)) label=k+' · vínculo '+(++i);
          todos[label]=v;
        }
        a.sistemas[s]=todos;
      }
    }
    for(const [s,v] of Object.entries(b.resumo)) a.resumo[s]=[a.resumo[s],v].filter(Boolean).join(' · ');
    a.assinaturaPessoa=hash([a.assinaturaPessoa,b.assinaturaPessoa,id]);
    porId.delete(b.id);
  }
  const pessoas=[...porId.values()];
  const indice=new Map();
  for(const p of pessoas){
    p.partes=p.membros.map(id=>originais.get(id));
    for(const x of p.partes){
      const tokens=[x.email&&'e:'+nome(x.email),celular(x.telefone)&&'t:'+celular(x.telefone),
        x.nome&&x.nome!=='Sem nome'&&'n:'+nome(x.nome)];
      for(const token of tokens.filter(Boolean)){
        if(!indice.has(token)) indice.set(token,new Set());
        indice.get(token).add(p);
      }
    }
    p.pares=[];
    p.par=undefined;
    p.motivo=p.revisao||(!p.tipos.length?'Vínculo não comprovado.':'');
  }
  const grupos=new Map(pessoas.map(p=>[p,[]]));
  for(const grupo of indice.values()) for(const p of grupo) grupos.get(p).push(grupo);
  // Indexar as decisões uma vez. Só materializar os pares pedidos pela tela.
  const decisoes=new Map(pessoas.map(p=>[p,new Set()]));
  for(const par of estado.separados){
    const [a,b]=JSON.parse(par).map(id=>porId.get(id));
    if(a&&b){decisoes.get(a).add(b);decisoes.get(b).add(a);}
  }
  function comparar(p,completa=false){
    const separados=decisoes.get(p),vistos=new Set([p]),pares=[];
    const incluir=(o,separado)=>pares.push({id:o.id,par:JSON.stringify([p.id,o.id].sort()),separado,origem:o.origens[0]});
    if(separados.size<pessoas.length-1){
      busca: for(const grupo of grupos.get(p)) for(const o of grupo){
        if(separados.has(o)||vistos.has(o)) continue;
        vistos.add(o);
        incluir(o,false);
        if(!completa&&pares.length>10) break busca;
      }
    }
    const maisPares=pares.length+separados.size>10;
    if(!completa&&pares.length>10) pares.length=10;
    for(const o of separados){
      if(!completa&&pares.length>=10) break;
      incluir(o,true);
    }
    return completa?{pares}:{pares,maisPares};
  }
  for(const p of pessoas){
    Object.assign(p,comparar(p));
    p.par=p.pares[0]?.par;
    p.separado=!!(p.tipos.length&&!p.revisao&&p.pares.length&&p.pares.every(x=>x.separado));
    if(p.separado) p.motivo='Fichas mantidas separadas por decisão manual.';
    else if(p.pares.length) p.motivo=(p.motivo+' Nome, celular ou e-mail coincidente. Confira a titularidade.').trim();
  }
  dados.pessoas=pessoas;
  const sistemaAtual={'ia-command':'IA Command','ia-service':'IA Service','ia-talk':'IA Talk'}[sistema];
  dados.fase2={sistemaAtual,catalogoService:produtos.includes('IA Service')?catalogoService:undefined,repetiveis,esquema:Object.fromEntries(produtos.map(s=>[s,esquema[s]])),chaves:chaves(produtos,historico),unificacoes,
    eventos:historico.slice().reverse().map(e=>({data:e.instante,operador:e.operador,acao:e.tipo,
      detalhe:e.tipo==='Uso da rotina'?e.alvo+' · '+e.dados.caminho:e.tipo==='Alterar chave'?e.alvo+' · '+e.dados.modo:e.tipo==='Salvar ficha'?e.dados.ficha.nome:
        e.dados.detalhe || e.dados.justificativa || e.dados.sistema || e.tipo}))};
  function contatoEmConflito(p){
    // Uma edição local não apaga coincidências existentes nos espelhos importados.
    const contatos=x=>[x.email&&'e:'+nome(x.email),celular(x.telefone)&&'t:'+celular(x.telefone)].filter(Boolean);
    const espelhos=o=>o.chaves.map(k=>estado.anteriores.get(k));
    const tokens=new Set([...p.partes,...espelhos(p)].flatMap(contatos));
    if(!tokens.size) return false;
    const pendente=o=>o!==p&&!decisoes.get(p).has(o);
    for(const token of tokens) for(const o of indice.get(token)||[]) if(pendente(o)) return true;
    return pessoas.some(o=>pendente(o)&&espelhos(o).some(x=>contatos(x).some(t=>tokens.has(t))));
  }
  return {porId,comparar,contatoEmConflito};
}

function executar(ctx,db,autor,acao,corpo) {
  const {dados}=ctx;
  const {empresa}=dados;
  const {porId}=ctx.cadastro;
  const gravar=(alvo,info)=>db.evento(empresa,autor,acao,alvo,info);
  if(acao==='Alterar chave'){
    const chave=dados.fase2.chaves.find(c=>c.id===corpo.id);
    validar(chave && ['antigo','novo'].includes(corpo.modo),'Chave inválida.');
    validar(chave.pronta,'Integração ainda não liberada para esta rotina.',409);
    if(chave.modo===corpo.modo) return 'Sem alteração.';
    if(chave.gravacao) db.evento(empresa,autor,'Alterar gravação',chave.id,{ligada:false,detalhe:'Nome IAHub · Desligada ao voltar para Antigo'});
    if(chave.gravacaoHub) db.evento(empresa,autor,'Alterar gravação IAHub',chave.id,{ligada:false,detalhe:'IAHub completo · Desligada ao voltar para Antigo'});
    if(chave.gravacaoService) db.evento(empresa,autor,'Alterar gravação Service',chave.id,{ligada:false,detalhe:'IA Service · Desligada ao voltar para Antigo'});
    if(chave.gravacaoTalk) db.evento(empresa,autor,'Alterar gravação Talk',chave.id,{ligada:false,detalhe:'IA Talk · Desligada ao voltar para Antigo'});
    if(chave.gravacaoCommand) db.evento(empresa,autor,'Alterar gravação Command',chave.id,{ligada:false,detalhe:'IA Command · Desligada ao voltar para Antigo'});
    gravar(chave.id,{modo:corpo.modo,anterior:chave.modo});
    return 'Chave atualizada na homologação.';
  }
  if(acao==='Salvar ficha'){
    const p=porId.get(corpo.id);
    validar(corpo.id===undefined || p,'Ficha não encontrada.',409);
    const catalogo=dados.fase2.catalogoService;
    const usuarios=new Set(catalogo?.usuarios.map(u=>u.id));
    for(const r of ctx.base.registros) if(r.sistema==='IA Service'&&!p?.chaves.includes(chaveOrigem(r)))
      usuarios.delete(r.campos['Analista e SoftExpert']?.['Usuário IAHub']);
    const outras=dados.pessoas.filter(o=>o!==p).flatMap(o=>o.partes);
    for(const parte of outras) for(const v of [parte.vinculos['IA Service']||[]].flat())
      usuarios.delete(v['Usuário IAHub']);
    const ficha=validarFicha(corpo.ficha,dados.produtos,dados.fase2.sistemaAtual,usuarios,new Set(catalogo?.grupos.map(g=>g.id)));
    const command=ficha.vinculos['IA Command']||[];
    if(command.some(v=>v.ERP==='Protheus')){
      const numero=celular(ficha.telefone);
      const demaisPartes=outras.concat(p?.partes.slice(1)||[]);
      const perfis=[command,...demaisPartes.filter(x=>celular(x.telefone)===numero).map(x=>x.vinculos['IA Command']||[])];
      // Usar o telefone do espelho mesmo se o contato local foi corrigido ou unificado.
      for(const r of ctx.estado.anteriores.values()){
        if(r.empresa!==empresa||r.sistema!=='IA Command'||celular(r.telefone)!==numero) continue;
        const perfil=r.campos['Perfil e ERP'];
        const tipo=nome(r.campos.WhatsApp?.['Tipo ERP']);
        const gestor=tipo==='gestor'||perfil?.Gestor==='Sim';
        if(gestor||perfil?.Gestor==='Não'||['usuario','vendedor','aprovador','cliente'].includes(tipo))
          perfis.push({ERP:'Protheus',Papel:gestor?'Gestor':'Restrito',espelho:true});
      }
      validarPerfil(perfis);
    }
    if(p?.fichaAnterior){
      validar(['reaplicar','descartar'].includes(corpo.revisao),'Confirme a revisão da ficha anterior.',409);
      if(corpo.revisao==='reaplicar') validar((!p.fichaAnterior.email||ficha.email)&&
        Object.keys(p.fichaAnterior.vinculos).every(s=>ficha.vinculos[s]),'Revise o e-mail e os vínculos da ficha anterior.');
    }
    const duplicado=dados.pessoas.some(o=>o!==p&&o.partes.some(x=>(
      (ficha.email&&nome(x.email)===ficha.email) ||
      (ficha.telefone&&celular(x.telefone)===celular(ficha.telefone)))));
    const mudouContato=!p || p.telefone!==ficha.telefone || p.email!==ficha.email;
    const justificativa=duplicado&&mudouContato?motivo(corpo.justificativa):'';
    const id=p?.id||randomUUID();
    const anterior=ctx.estado.historico.filter(e=>e.tipo==='Salvar ficha'&&e.alvo===id).at(-1);
    if(anterior && (anterior.dados.baseIdentidade===p.baseIdentidade||corpo.revisao==='reaplicar')){
      for(const [s,v] of Object.entries(anterior.dados.ficha.vinculos)){
        if(!dados.produtos.includes(s)) ficha.vinculos[s]=v;
      }
    }
    gravar(id,{ficha,revisao:p?.fichaAnterior?corpo.revisao:undefined,local:!p||id===p.uuid,baseIdentidade:p?.baseIdentidade||id,justificativa});
    return 'Ficha salva na central de homologação. Nenhum acesso operacional foi alterado.';
  }
  if(acao==='Unificar pessoas'){
    const a=porId.get(corpo.principal),b=porId.get(corpo.outra);
    validar(a&&b&&a!==b,'Escolha duas fichas diferentes da mesma empresa.');
    validar(!a.revisao&&!b.revisao,'Resolva as revisões pendentes antes de unificar.',409);
    const separados=a.membros.some(x=>b.membros.some(y=>ctx.estado.separados.has(JSON.stringify([x,y].sort()))));
    validar(!separados,'Desfaça a separação entre as fichas de origem antes de unificar.',409);
    validar(corpo.confirmado===true,'Confirme a titularidade das duas fichas.');
    gravar(randomUUID(),{principal:a.id,outra:b.id,assinaturas:[a.assinaturaPessoa,b.assinaturaPessoa],justificativa:motivo(corpo.justificativa)});
    return 'Unificação registrada. As origens e os acessos foram preservados.';
  }
  if(acao==='Desfazer unificação'){
    const item=dados.fase2.unificacoes.find(x=>x.id===corpo.id);
    validar(item,'Unificação indisponível.',409);
    validar(!item.vigente||dados.pessoas.some(p=>p.ultimaUniao===corpo.id),'Desfaça primeiro a unificação mais recente deste grupo.',409);
    gravar(corpo.id,{justificativa:motivo(corpo.justificativa)});
    return 'Unificação desfeita na central.';
  }
  validar(false,'Ação inválida.');
}
module.exports={acoes,projetar,executar,abrirRotina};
