'use strict';

// Apenas registro interno. Nenhum cliente de escrita do SoftExpert é carregado.
const {createHash}=require('node:crypto');
const {getDB}=require('../database');
const {encryptSecret,decryptSecret}=require('./crypto-envelope');
const contatos=require('./jaade-talk-contatos');
const protocolo=r=>r.estado==='confirmada' ? 'JA-'+String(r.id).padStart(8,'0') : null;
const ler=r=>JSON.parse(decryptSecret(r.conteudo));
// Credenciais e e-mail (jaade-protecao.js, P2.2): a marca não contém o nome da credencial, para que
// restaurar e sanear novamente nunca altere a versão do relato que o solicitante confirmou. Aplicada no
// texto, nos campos, no histórico e na resposta antes de gravar, e de novo na leitura pelo analista.
const {protegerTexto:protegerRelato,protegerCampos}=require('./jaade-protecao');

function camposIniciais(solicitante) {
  const matricula=String(solicitante?.iduser??'').trim();
  return matricula ? {MATRILOGADO:matricula,CDUSAT:matricula} : null;
}
const campos=['sistema','ambiente','relato','urgencia','chamadoRelacionado'];
const separar=d=>Object.fromEntries(campos.map(k=>[k,protegerRelato(String(d?.[k]??'').trim())]));
// Estado do orquestrador guardado para retomada: protege só os textos livres (campos do atendimento e
// dados do rascunho); identificadores e versões conferidos na restauração não mudam.
function protegerSnapshot(s) {
  if (!s || typeof s!=='object') return s;
  const dc=s.dadosConhecidos;
  return {...s,
    ...(dc && typeof dc==='object' ? {dadosConhecidos:{...dc,...protegerCampos(Object.fromEntries(
      campos.filter(k=>typeof dc[k]==='string').map(k=>[k,dc[k]])))}} : {}),
    ...(s.rascunho && typeof s.rascunho==='object' ? {rascunho:{...s.rascunho,dados:protegerCampos(s.rascunho.dados)}} : {})};
}
const previas=new Set(['apresentar_previa_para_confirmacao','reapresentar_previa_corrigida',
  'retomar_previa_preservada']);

function chave(ctx,id) {
  const {empresa,aplicacao,canal,conversa,contato,responsavel_versao}=ctx;
  return createHash('sha256').update(JSON.stringify([empresa,id.fonte,aplicacao,canal,conversa,
    contato,responsavel_versao,id.solicitante.id,id.solicitante.cddepartment])).digest('hex');
}

// Apenas para o consumidor, depois de revalidar a identidade do evento assinado.
function recuperar(ctx,id) {
  const db=getDB(), filtro=[ctx.empresa,id.fonte,chave(ctx,id)];
  const base='SELECT * FROM jaade_solicitacoes WHERE empresa=? AND fonte=? AND escopo=?';
  const anterior=db.prepare(base+' AND evento=?').get(...filtro,ctx.evento);
  if (anterior) return {repetido:true,resposta:ler(anterior).resposta};
  const r=db.prepare(base+" AND estado='rascunho'").get(...filtro);
  if (!r) return {};
  const salvo=ler(r), {snapshot}=salvo;
  if (!snapshot || snapshot.versaoSchema!==1 || snapshot.empresa!==ctx.empresa ||
      snapshot.fonte!==id.fonte || snapshot.aplicacao!==ctx.aplicacao || snapshot.canal!==ctx.canal ||
      snapshot.conversa!==ctx.conversa || snapshot.contato!==ctx.contato ||
      snapshot.responsavelVersao!==ctx.responsavel_versao || snapshot.responsavel!=='jaade' ||
      snapshot.dadosConhecidos?.solicitante?.id!==id.solicitante.id ||
      snapshot.rascunho?.versao!==r.versao || !Number.isFinite(snapshot.rascunho.expiraEmMs))
    throw new Error('Rascunho incompatível com a identificação atual.');
  if (snapshot.rascunho.expiraEmMs<=Date.now()) {
    db.prepare("UPDATE jaade_solicitacoes SET estado='cancelada',conteudo=?,atualizado=? WHERE id=? AND evento=? AND estado='rascunho'")
      .run(encryptSecret(JSON.stringify({...salvo,expirado:true,snapshot:null})),Date.now(),r.id,r.evento);
    return {expirado:true};
  }
  // Só o rascunho vigente, depois de conferir todo o escopo e a validade.
  return {snapshot,historico:(salvo.historico||[]).slice(-4).map(h=>({
    texto:protegerRelato(h.texto),resposta:protegerRelato(h.resposta)
  }))};
}

async function registrar(ctx,id,resultado,snapshot=null) {
  const {empresa,aplicacao,canal,conversa,contato,evento,responsavel_versao:versaoDono}=ctx;
  const {fonte,solicitante:p}=id;
  const atual=await contatos.identificar({...ctx,fonte});
  if (atual.status!=='verificado') {
    throw new Error(`Vínculo não verificado ao registrar solicitação (status=${atual.status}, telefone=${ctx.telefone?'sim':'ausente'}).`);
  }
  if (atual.solicitante.id!==p.id || atual.solicitante.cddepartment!==p.cddepartment) {
    throw new Error('Vínculo divergente do solicitante ou empresa atual ao registrar solicitação.');
  }
  const escopo=chave(ctx,id);
  const db=getDB(), filtro=[empresa,fonte,escopo], agora=Date.now();
  return db.transaction(()=>{
    const dono=db.prepare('SELECT * FROM jaade_talk_responsaveis WHERE empresa=? AND aplicacao=? AND canal=? AND conversa=?')
      .get(empresa,aplicacao,canal,conversa);
    if (dono?.dono!=='jaade' || dono.versao!==versaoDono) throw new Error('Responsável alterado.');
    const base='SELECT * FROM jaade_solicitacoes WHERE empresa=? AND fonte=? AND escopo=?';
    const repetida=db.prepare(base+' AND evento=?').get(...filtro,evento);
    if (repetida) return ler(repetida).resposta;
    const r=db.prepare(base+" AND estado='rascunho'").get(...filtro);
    const passo=resultado.proximoPasso;
    const confirmar=passo==='confirmar_registro_local';
    const cancelar=passo==='encerrar_fluxo_atual';
    const previa=previas.has(passo);
    const versao=resultado.rascunhoVersao;
    const dados=separar(resultado.dadosConhecidos);
    const antigo=r && ler(r);
    if (confirmar && (!r || !antigo.previa || r.versao!==versao || agora-r.atualizado>15*60000 ||
        !dados.relato || !dados.sistema || !dados.ambiente || JSON.stringify(dados)!==JSON.stringify(antigo.dados))) {
      return 'Não consegui confirmar o resumo vigente. Peça para retomar a solicitação e confira os dados.';
    }
    if (!confirmar && !cancelar && !previa && !['perguntar_sistema','perguntar_ambiente','perguntar_detalhe_problema'].includes(passo))
      return protegerRelato(resultado.respostaTexto);
    if (cancelar && !r) return protegerRelato(resultado.respostaTexto);
    if (!cancelar && (!Number.isSafeInteger(versao) || versao<1 || (r && versao<r.versao)))
      throw new Error('Versão indisponível.');
    const estado=confirmar?'confirmada':cancelar?'cancelada':'rascunho';
    const rota=confirmar ? {aplicacao,versaoDono,ref:contatos.referencia({...ctx,fonte})} : null;
    const intervalo=(previa || (rota?.ref && antigo?.ofereceuFila)) &&
      require('./jaade-whatsapp-se').intervalo(empresa,fonte);
    const ofereceuFila=!!(previa && intervalo);
    const minutos=confirmar && intervalo;
    const anexos=[...(Array.isArray(antigo?.anexos)?antigo.anexos:[])];
    const extras=Array.isArray(ctx.anexosExtras)?ctx.anexosExtras:[];
    for (const ax of [...extras, ...(ctx.midia?.id?[ctx.midia]:[])]) {
      if (ax?.id && anexos.length<1 && !anexos.some(a=>a.id===ax.id)) {
        anexos.push({id:ax.id,nome:ax.nome||'anexo',mime:ax.mime||null});
      }
    }
    const resumo = previa
      ? [
          '*Confira os dados para abertura do chamado:*',
          `• *Cliente:* ${atual.cliente || '—'}`,
          `• *Solicitante:* ${atual.solicitante?.nome || '—'}`,
          `• *Sistema:* ${dados.sistema || '—'}`,
          `• *Ambiente:* ${dados.ambiente || '—'}`,
          `• *Relato:* ${dados.relato || '—'}`,
          ...(anexos.length ? [`• *Anexos:* ${anexos.length} arquivo(s) (${anexos.map(a => a.nome).join(', ')})`] : []),
          ...(ofereceuFila ? ['_(Com sua confirmação, a solicitação entra na fila para abrir o chamado no SoftExpert)_'] : []),
          '',
          '1 - *Confirmar abertura*',
          '2 - *Cancelar*',
        ].join('\n')
      : protegerRelato(resultado.respostaTexto||'');
    const resposta=confirmar ? 'Registrei sua solicitação!\nProtocolo local '+protocolo({...r,estado})+
      (minutos ? '\nSua solicitação entrou na fila de abertura (verificada a cada '+minutos+' min) e logo você receberá o número do chamado por aqui.'
        : '\nGuarde esse número para acompanhar o atendimento. Logo você receberá o número do chamado.')
      : resumo;
    const historico=antigo?.historico||[];
    historico.push({em:agora,texto:protegerRelato(ctx.texto),resposta,versao:versao||r?.versao});
    const conteudo=encryptSecret(JSON.stringify({cliente:atual.cliente,solicitante:atual.solicitante,
      conversa,canal,rota,ofereceuFila,dados:cancelar?antigo.dados:dados,anexos,historico,previa,resposta,
      snapshot:estado==='rascunho'?protegerSnapshot(snapshot):null}));
    if (r) db.prepare('UPDATE jaade_solicitacoes SET evento=?,estado=?,versao=?,atualizado=?,conteudo=? WHERE id=?')
      .run(evento,estado,versao||r.versao,agora,conteudo,r.id);
    else db.prepare(`INSERT INTO jaade_solicitacoes(empresa,fonte,escopo,inicio,evento,estado,versao,criado,atualizado,conteudo)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(...filtro,evento,evento,estado,versao,agora,agora,conteudo);
    if (minutos) db.prepare("UPDATE jaade_solicitacoes SET integracao='fila' WHERE id=?").run(r.id);
    return resposta;
  }).immediate();
}

function consultar(empresa,fonte,id,antes) {
  const sql='SELECT * FROM jaade_solicitacoes WHERE empresa=? AND fonte=?';
  const db=getDB();
  function apresentar(r,detalhe) {
    // Leitura pelo analista: protege de novo (cobre registros gravados antes do P2.2). Idempotente.
    const bruto=ler(r);
    const d={...bruto,dados:protegerCampos(bruto.dados),
      historico:(bruto.historico||[]).map(h=>({...h,texto:h.texto==null?h.texto:protegerRelato(h.texto),
        resposta:h.resposta==null?h.resposta:protegerRelato(h.resposta)}))};
    const expirado=d.expirado || (r.estado==='rascunho' && d.snapshot?.rascunho?.expiraEmMs<=Date.now());
    return {id:r.id,protocolo:protocolo(r),chamadoSoftExpert:r.idprocess,integracao:r.integracao,aviso:r.aviso,
      avisoClienteStatus:r.aviso_cliente_status??null,avisoClienteEm:r.aviso_cliente_em??null,
      avisoConsultorStatus:r.aviso_consultor_status??null,avisoConsultorEm:r.aviso_consultor_em??null,
      vinculada:!!(d.rota?.ref || d.rota?.tipo==='consultor'),origem:d.origem||'whatsapp',
      consultorNome:d.consultor?.nome||null,estado:expirado?'expirada':r.estado,versao:r.versao,criado:r.criado,atualizado:r.atualizado,
      cliente:d.cliente||d.solicitante?.cddepartment||'—',nome:d.solicitante?.nome||(d.consultor?.nome?`Consultor: ${d.consultor.nome}`:'—'),
      sistema:d.dados?.sistema||'—',ambiente:d.dados?.ambiente||'—',assunto:String(d.dados?.relato||'').slice(0,160),
      ...(detalhe?{dados:d.dados,anexos:Array.isArray(d.anexos)?d.anexos:[],historico:d.historico,solicitante:d.solicitante,
        previaAbertura:camposIniciais(d.solicitante),conversa:d.conversa,canal:d.canal}:{})};
  }
  if (id!=null) {
    const r=db.prepare(sql+' AND id=?').get(empresa,fonte,id);
    return r?apresentar(r,true):null;
  }
  return db.prepare(sql+' AND id<? ORDER BY id DESC LIMIT 200').all(empresa,fonte,Number(antes)||Number.MAX_SAFE_INTEGER)
    .map(r=>apresentar(r,false));
}
async function confirmar(ctx,id,pedido) {
  if (pedido.empresa!==ctx.empresa || pedido.fonte!==id.fonte || pedido.conversa!==ctx.conversa)
    return {sucesso:false};
  const resposta=await registrar(ctx,id,{proximoPasso:'confirmar_registro_local',
    rascunhoVersao:pedido.rascunhoVersao,dadosConhecidos:pedido.dados});
  const r=getDB().prepare("SELECT id,estado FROM jaade_solicitacoes WHERE empresa=? AND fonte=? AND escopo=? AND evento=? AND estado='confirmada'")
    .get(ctx.empresa,id.fonte,chave(ctx,id),ctx.evento);
  return r ? {sucesso:true,modoRegistro:'local',protocoloLocal:protocolo(r),resposta} : {sucesso:false};
}

function excluir(empresa, fonte, ids) {
  const lista = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0))];
  if (!lista.length) return { excluidas: 0 };
  const db = getDB();
  const placeholders = lista.map(() => '?').join(',');
  const r = db.prepare(`DELETE FROM jaade_solicitacoes WHERE empresa=? AND fonte=? AND id IN (${placeholders}) AND integracao != 'abrindo'`)
    .run(empresa, fonte, ...lista);
  return { excluidas: r.changes };
}

async function anexarMidia(ctx,id) {
  if (!ctx.midia?.id) return null;
  const {empresa,aplicacao,canal,conversa,evento,responsavel_versao:versaoDono}=ctx;
  const {fonte,solicitante:p}=id;
  const atual=await contatos.identificar({...ctx,fonte});
  if (atual.status!=='verificado') {
    throw new Error(`Vínculo não verificado ao anexar mídia (status=${atual.status}, telefone=${ctx.telefone?'sim':'ausente'}).`);
  }
  if (atual.solicitante.id!==p.id || atual.solicitante.cddepartment!==p.cddepartment) {
    throw new Error('Vínculo divergente do solicitante ou empresa atual ao anexar mídia.');
  }
  const escopo=chave(ctx,id);
  const db=getDB(), filtro=[empresa,fonte,escopo], agora=Date.now();
  return db.transaction(()=>{
    const dono=db.prepare('SELECT * FROM jaade_talk_responsaveis WHERE empresa=? AND aplicacao=? AND canal=? AND conversa=?')
      .get(empresa,aplicacao,canal,conversa);
    if (dono?.dono!=='jaade' || dono.versao!==versaoDono) throw new Error('Responsável alterado.');
    const base='SELECT * FROM jaade_solicitacoes WHERE empresa=? AND fonte=? AND escopo=?';
    const repetida=db.prepare(base+' AND evento=?').get(...filtro,evento);
    if (repetida) return {tratado:true,resposta:ler(repetida).resposta};
    const r=db.prepare(base+" AND estado='rascunho'").get(...filtro);
    if (!r || agora-r.atualizado>15*60000) return {tratado:false};
    const antigo=ler(r);
    const anexos=[...(Array.isArray(antigo.anexos)?antigo.anexos:[])];
    const limiteAtingido=anexos.length>=1;
    if (!limiteAtingido && !anexos.some(a=>a.id===ctx.midia.id)) {
      anexos.push({id:ctx.midia.id,nome:ctx.midia.nome||'anexo',mime:ctx.midia.mime||null});
    }
    const nome=ctx.midia.nome||'arquivo';
    const resposta=limiteAtingido
      ? 'Este chamado já possui 1 anexo salvo; pode seguir com a confirmação.'
      : antigo.previa
        ? `Anexo adicionado: ${nome}. Confira o resumo abaixo para confirmar a abertura.`
        : !antigo.dados?.relato
          ? `Recebi o anexo: ${nome}. Agora me descreva em poucas palavras qual é o problema.`
          : `Anexo adicionado: ${nome}. Pode responder para continuarmos.`;
    const historico=[...(antigo.historico||[]),{em:agora,texto:`[anexo: ${nome}]`,resposta,versao:r.versao}];
    const conteudo=encryptSecret(JSON.stringify({...antigo,anexos,historico,resposta}));
    db.prepare('UPDATE jaade_solicitacoes SET evento=?,atualizado=?,conteudo=? WHERE id=?')
      .run(evento,agora,conteudo,r.id);
    const resumoAtualizado=antigo.previa ? [
      '*Confira os dados para abertura do chamado:*',
      `• *Cliente:* ${antigo.cliente || '—'}`,
      `• *Solicitante:* ${antigo.solicitante?.nome || '—'}`,
      `• *Sistema:* ${antigo.dados?.sistema || '—'}`,
      `• *Ambiente:* ${antigo.dados?.ambiente || '—'}`,
      `• *Relato:* ${antigo.dados?.relato || '—'}`,
      ...(anexos.length ? [`• *Anexos:* ${anexos.length} arquivo(s) (${anexos.map(a => a.nome).join(', ')})`] : []),
      ...(antigo.ofereceuFila ? ['_(Com sua confirmação, a solicitação entra na fila para abrir o chamado no SoftExpert)_'] : []),
      '',
      '1 - *Confirmar abertura*',
      '2 - *Cancelar*',
    ].join('\n') : antigo.resposta;
    if (antigo.previa) {
      const conteudoComResumo=encryptSecret(JSON.stringify({...antigo,anexos,historico,resposta:resumoAtualizado}));
      db.prepare('UPDATE jaade_solicitacoes SET conteudo=? WHERE id=?').run(conteudoComResumo,r.id);
    }
    return {tratado:true,limiteAtingido,total:anexos.length,resposta,resumo:resumoAtualizado};
  }).immediate();
}

function resumoPrevia(ctx,id) {
  const escopo=chave(ctx,id);
  const r=getDB().prepare("SELECT * FROM jaade_solicitacoes WHERE empresa=? AND fonte=? AND escopo=? AND estado='rascunho'")
    .get(ctx.empresa,id.fonte,escopo);
  return r ? ler(r).resposta : null;
}

function reenviarParaFila(empresa, fonte, ids) {
  const lista = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0))];
  if (!lista.length) return { reenfileiradas: 0 };
  const db = getDB();
  const placeholders = lista.map(() => '?').join(',');
  const r = db.prepare(`UPDATE jaade_solicitacoes SET integracao='fila', erro=NULL, atualizado=? WHERE empresa=? AND fonte=? AND id IN (${placeholders}) AND estado='confirmada' AND integracao IN ('revisar','manual')`)
    .run(Date.now(), empresa, fonte, ...lista);
  return { reenfileiradas: r.changes };
}

module.exports={registrar,anexarMidia,resumoPrevia,consultar,recuperar,confirmar,excluir,reenviarParaFila,protegerRelato,camposIniciais};
