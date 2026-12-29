'use strict';
const {randomUUID,createHash}=require('node:crypto');
const json=require('../crud/usuarios-json');
const {alterarNome}=require('../usuarios/alterar-nome');
const {comparar}=require('./fase3');
const hash=u=>createHash('sha256').update(JSON.stringify(u)).digest('hex');
const acoes=['Alterar gravação','Prévia de gravação','Confirmar gravação','Prévia de reversão','Confirmar reversão'];
function exigir(ok,msg='Dados alterados. Atualize a ficha e confira a origem.',status=409){
  if(!ok)throw Object.assign(Error(msg),{status});
}
function campos(c,permitidos){
  exigir(c&&Object.keys(c).every(k=>permitidos.includes(k)),'Campos inválidos para o piloto de nome.',422);
}
function conta(lista,id,empresa){
  const itens=lista.filter(u=>String(u.id)===id);
  const u=itens[0];
  exigir(itens.length===1&&u.ativo===true&&u.role==='usuario'&&Array.isArray(u.empresas)&&
    u.empresas.length===1&&String(u.empresas[0])===empresa,'Conta ausente, duplicada, inativa ou sem exclusividade.');
  return u;
}
function piloto(db,arquivo){
  const consultar=(sql,...args)=>db.consultar(sql,...args)[0];
  const operacao=(id,empresa)=>consultar('SELECT * FROM HUB_OperacaoNome WHERE id=? AND empresa=?',id,empresa);
  const controle=ctx=>ctx.dados.fase2.chaves.find(c=>c.id==='hub-contas');
  function registrar(op,estado){
    if(estado==='aplicada'){
      const ordem=(consultar('SELECT COALESCE(MAX(ordem_aplicacao),0) n FROM HUB_OperacaoNome')?.n||0)+1;
      db.gravarSql('UPDATE HUB_OperacaoNome SET estado=?,ordem_aplicacao=? WHERE id=?',estado,ordem,op.id);
    }else db.gravarSql('UPDATE HUB_OperacaoNome SET estado=? WHERE id=?',estado,op.id);
    const tipo=op.retorno?'Reversão do nome':'Gravação do nome';
    db.evento(op.empresa,op.operador,tipo,op.id,{detalhe:'IAHub · conta '+op.conta+' · '+estado+' · '+op.id,retorno:op.retorno});
  }
  // A intenção é durável antes da troca do JSON. Nunca repetir uma escrita incerta.
  function recuperar(){
    if(!arquivo)return;
    db.atomico(()=>{
      const pendentes=db.consultar("SELECT * FROM HUB_OperacaoNome WHERE estado='aplicando'");
      if(!pendentes.length)return;
      const {lista}=json.ler(arquivo);
      for(const op of pendentes){
        const alvos=lista.filter(u=>String(u.id)===op.conta);
        const atual=alvos.length===1?hash(alvos[0]):null;
        registrar(op,atual===op.depois?'aplicada':atual===op.antes?'interrompida':'conflito');
      }
    });
  }
  function apresentar(ctx,sistema){
    const chave=controle(ctx);
    if(!chave)return;
    chave.podeGravar=!!arquivo&&sistema==='ia-admin';
    if(!chave.podeGravar||!chave.gravacao)return;
    const ultimas=new Map();
    for(const op of db.consultar("SELECT id,conta,retorno FROM HUB_OperacaoNome WHERE empresa=? AND estado='aplicada' ORDER BY COALESCE(ordem_aplicacao,0),rowid",ctx.dados.empresa))
      ultimas.set(op.conta,op.retorno?null:op.id);
    for(const p of ctx.dados.pessoas)if(p.contasHub.length===1)p.reverterNome=ultimas.get(String(p.contasHub[0].id));
  }
  function plano(ctx,corpo,voltar){
    const empresa=ctx.dados.empresa;
    const p=ctx.cadastro.porId.get(corpo.id);
    exigir(p&&p.contasHub.length===1&&p.chaves.length===1&&p.membros.length===1&&!p.revisao);
    const origem=p.chaves[0],id=String(p.contasHub[0].id);
    exigir(ctx.exclusivas?.has(origem)&&!ctx.dados.previa.bloqueado&&!ctx.ausentes.includes('IAHub'));
    const u=conta(json.ler(arquivo).lista,id,empresa);
    let nome=corpo.nome;
    if(voltar){
      const anterior=operacao(corpo.retorno,empresa);
      exigir(anterior&&anterior.estado==='aplicada'&&!anterior.retorno&&anterior.conta===id&&
        anterior.origem===origem&&anterior.depois===hash(u)&&p.reverterNome===anterior.id,
        'Reversão bloqueada. A conta mudou ou esta operação já foi desfeita.');
      const espelho=consultar('SELECT espelho FROM HUB_Origem WHERE lote=? AND origem=?',anterior.lote,origem);
      exigir(espelho);
      nome=JSON.parse(espelho.espelho).nome;
      exigir(hash(alterarNome(u,{nome}))===anterior.antes);
    }else{
      nome=alterarNome(u,{nome}).nome;
      const pre=comparar(ctx,p.id,nome);
      exigir(pre.estado==='pronta',pre.motivo);
      exigir(u.nome===pre.atual&&u.nome===u.nome.trim()&&u.nome.length<=120&&!/[\x00-\x1f]/.test(u.nome));
    }
    return {origem,id,atual:u.nome,nome,antes:hash(u),depois:hash(alterarNome(u,{nome}))};
  }
  function executar(ler,empresa,autor,acao,c,usuarioId){
    const voltar=acao.endsWith('reversão'), confirmar=acao.startsWith('Confirmar');
    function contexto(){
      const ctx=ler(),chave=controle(ctx);
      exigir(arquivo&&chave?.pronta&&chave.modo==='novo','A gravação exige o cadastro Novo e o piloto local disponível.',403);
      if(acao!=='Alterar gravação')exigir(chave.gravacao,'Gravação desligada nesta empresa.',403);
      return ctx;
    }
    const op=db.atomico(()=>{
      const ctx=contexto(),chave=controle(ctx);
      if(acao==='Alterar gravação'){
        campos(c,['referencia','id','ligada','confirmado']);
        exigir(c.referencia===ctx.referencia);
        exigir(c.id==='hub-contas'&&typeof c.ligada==='boolean'&&c.confirmado===true,'Confirme a alteração da gravação do nome.',422);
        if(chave.gravacao!==c.ligada)db.evento(empresa,autor,acao,c.id,{ligada:c.ligada,detalhe:'Nome IAHub · '+(c.ligada?'Ligada':'Desligada')});
        return 'Gravação atualizada.';
      }
      campos(c,['referencia','id',voltar?'retorno':'nome',...(confirmar?['operacao','confirmado']:[])]);
      exigir(typeof c.id==='string'&&(!voltar||typeof c.retorno==='string'),'Ficha inválida.',422);
      if(!voltar)exigir(typeof c.nome==='string','Informe o nome da conta.',422);
      let item;
      if(confirmar){
        exigir(c.confirmado===true&&typeof c.operacao==='string','Confirmação explícita obrigatória.',422);
        item=operacao(c.operacao,empresa);
        exigir(item&&item.operador===autor&&item.ficha===c.id&&item.chave===chave.geracao&&
          item.referencia===c.referencia&&item.retorno===(c.retorno??null)&&!!item.retorno===voltar);
        if(item.estado==='aplicada'){
          exigir(voltar||item.proposta===hash([item.id,c.nome]));
          return {operacao:item.id,estado:'aplicada',repetida:true};
        }
        exigir(item.estado==='prevista'&&item.expira>Date.now(),'Prévia vencida ou encerrada. Gere outra prévia.');
      }
      exigir(ctx.referencia===c.referencia);
      const v=plano(ctx,c,voltar);
      if(!confirmar){
        const id=randomUUID(),agora=Date.now();
        db.gravarSql("DELETE FROM HUB_OperacaoNome WHERE (estado='prevista' AND expira<=?) OR (estado IN ('interrompida','conflito') AND expira<=?)",agora,agora-2592000000);
        exigir(consultar("SELECT count(*) n FROM HUB_OperacaoNome WHERE empresa=? AND operador=? AND estado='prevista'",empresa,autor).n<100,'Limite de prévias. Aguarde a expiração.',429);
        db.gravarSql(`INSERT INTO HUB_OperacaoNome(id,empresa,operador,chave,ficha,conta,lote,origem,referencia,antes,depois,retorno,estado,expira,proposta)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'prevista',?,?)`,id,empresa,autor,chave.geracao,c.id,v.id,ctx.estado.atual.id,v.origem,
          c.referencia,v.antes,v.depois,c.retorno??null,agora+600000,voltar?null:hash([id,c.nome]));
        return {operacao:id,atual:v.atual,proposto:v.nome,conta:v.id};
      }
      exigir(v.antes===item.antes&&v.depois===item.depois&&v.origem===item.origem&&
        (voltar||item.proposta===hash([item.id,c.nome])));
      exigir(!consultar("SELECT id FROM HUB_OperacaoNome WHERE conta=? AND estado='aplicando'",item.conta),'Conta em processamento.');
      db.gravarSql("UPDATE HUB_OperacaoNome SET estado='aplicando' WHERE id=?",item.id);
      return {...item,nome:v.nome,aplicar:true};
    });
    if(!op.aplicar)return op;
    try{
      return db.atomico(()=>{
        const ctx=contexto();
        exigir(op.expira>Date.now(),'A prévia venceu. Confira novamente.');
        exigir(operacao(op.id,empresa).estado==='aplicando'&&ctx.referencia===op.referencia&&controle(ctx).geracao===op.chave);
        json.editar(arquivo,lista=>{
          if(usuarioId!==undefined)exigir(lista.some(u=>u.id===usuarioId&&u.role==='admin'&&u.ativo),
            'A autorização do operador mudou.',403);
          const u=conta(lista,op.conta,empresa);
          exigir(hash(u)===op.antes);
          const novo=alterarNome(u,{nome:op.nome});
          exigir(hash(novo)===op.depois);
          lista[lista.indexOf(u)]=novo;
          return true;
        });
        registrar(op,'aplicada');
        return {operacao:op.id,estado:'aplicada',repetida:false};
      });
    }catch(err){recuperar();throw err;}
  }
  recuperar();
  return {apresentar,executar};
}
module.exports={piloto,acoes};
