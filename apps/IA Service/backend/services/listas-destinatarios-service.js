'use strict';

const database = require('../database');
const numeros = require('../../../IAHUB/backend/platform-numeros-ia-service');
const erro = (status, mensagem) => Object.assign(new Error(mensagem), { status });

function listar(empresa) {
  return database.getDB().prepare(`SELECT l.id,l.nome,l.descricao,l.ativa,l.criado_em,l.atualizado_em,
    (SELECT count(*) FROM svc_listas_destinatarios_membros m WHERE m.empresa_id=l.empresa_id AND m.lista_id=l.id) AS membros_count
    FROM svc_listas_destinatarios l WHERE l.empresa_id=? ORDER BY l.nome COLLATE NOCASE`).all(empresa);
}
function obter(empresa, id) {
  const db=database.getDB();
  const lista=db.prepare('SELECT id,nome,descricao,ativa,criado_em,atualizado_em FROM svc_listas_destinatarios WHERE empresa_id=? AND id=?').get(empresa,id);
  if (!lista) throw erro(404,'Lista de destinatários não encontrada.');
  const identidades=db.prepare('SELECT identidade_id FROM svc_listas_destinatarios_membros WHERE empresa_id=? AND lista_id=?').all(empresa,id);
  const pessoas=new Map(numeros.listar(empresa).map(p=>[String(p.id),p]));
  return {...lista,membros:identidades.map(({identidade_id:id})=>{const p=pessoas.get(id);return {id,nome:p?.nome || 'Número indisponível',numero:p?.numero || null,ativo:p?.situacao==='ativo'};})};
}
function salvar(empresa,id,dados) {
  const nome=String(dados?.nome||'').trim(),descricao=String(dados?.descricao||'').trim(),membros=dados?.membros;
  if (!nome || nome.length>120 || descricao.length>500 || typeof dados?.ativa!=='boolean' || !Array.isArray(membros) || membros.length>100 || membros.some(x=>typeof x!=='string'||!x) || new Set(membros).size!==membros.length) throw erro(400,'Informe nome, situação e até 100 números sem repetição.');
  const disponiveis=new Set(numeros.listar(empresa).filter(p=>p.situacao==='ativo').map(p=>String(p.id)));
  if(membros.some(x=>!disponiveis.has(x))) throw erro(400,'Selecione apenas números autorizados ativos desta empresa.');
  const db=database.getDB(), agora=new Date().toISOString();
  try { return db.transaction(()=>{
    let listaId=id;
    if(id) {obter(empresa,id);db.prepare('UPDATE svc_listas_destinatarios SET nome=?,descricao=?,ativa=?,atualizado_em=? WHERE empresa_id=? AND id=?').run(nome,descricao,dados.ativa?1:0,agora,empresa,id);}
    else listaId=Number(db.prepare('INSERT INTO svc_listas_destinatarios (empresa_id,nome,descricao,ativa,criado_em,atualizado_em) VALUES (?,?,?,?,?,?)').run(empresa,nome,descricao,dados.ativa?1:0,agora,agora).lastInsertRowid);
    db.prepare('DELETE FROM svc_listas_destinatarios_membros WHERE empresa_id=? AND lista_id=?').run(empresa,listaId);
    const inserir=db.prepare('INSERT INTO svc_listas_destinatarios_membros (empresa_id,lista_id,identidade_id) VALUES (?,?,?)');
    for(const membro of membros) inserir.run(empresa,listaId,membro);
    return obter(empresa,listaId);
  }).immediate(); } catch(e) {if(e.code==='SQLITE_CONSTRAINT_UNIQUE') throw erro(409,'Já existe uma lista com esse nome nesta empresa.');throw e;}
}
function gruposPorPessoa(empresa) {
  const rows=database.getDB().prepare(`SELECT m.identidade_id,l.id,l.nome,l.ativa FROM svc_listas_destinatarios_membros m
    JOIN svc_listas_destinatarios l ON l.empresa_id=m.empresa_id AND l.id=m.lista_id WHERE m.empresa_id=? ORDER BY l.nome COLLATE NOCASE`).all(empresa);
  const grupos={};for(const r of rows)(grupos[r.identidade_id] ||= []).push({id:r.id,nome:r.nome,ativa:!!r.ativa});return grupos;
}
// Grupos de uma pessoa escolhidos no cadastro de Números Autorizados (2026-12-09).
// Mexe só nas participações dessa pessoa; os demais membros de cada grupo ficam como estão.
const MAX_MEMBROS=100;
function _normalizarGrupoIds(grupoIds) {
  if(!Array.isArray(grupoIds) || grupoIds.length>200 || grupoIds.some(x=>!Number.isSafeInteger(x)||x<1) || new Set(grupoIds).size!==grupoIds.length) throw erro(400,'Grupos inválidos.');
  return grupoIds;
}
function _conferirGrupos(db,empresa,identidadeId,ids) {
  const grupos=new Map(db.prepare('SELECT id,nome FROM svc_listas_destinatarios WHERE empresa_id=?').all(empresa).map(g=>[g.id,g]));
  if(ids.some(id=>!grupos.has(id))) throw erro(400,'Selecione apenas grupos desta empresa.');
  const atuais=new Set(identidadeId ? db.prepare('SELECT lista_id FROM svc_listas_destinatarios_membros WHERE empresa_id=? AND identidade_id=?').all(empresa,String(identidadeId)).map(r=>r.lista_id) : []);
  const contar=db.prepare('SELECT count(*) AS n FROM svc_listas_destinatarios_membros WHERE empresa_id=? AND lista_id=?');
  for(const id of ids) if(!atuais.has(id) && contar.get(empresa,id).n>=MAX_MEMBROS) throw erro(409,`O grupo "${grupos.get(id).nome}" já tem ${MAX_MEMBROS} usuários.`);
  return atuais;
}
function conferirGruposDaPessoa(empresa,identidadeId,grupoIds) {
  _conferirGrupos(database.getDB(),empresa,identidadeId,_normalizarGrupoIds(grupoIds));
}
function definirGruposDaPessoa(empresa,identidadeId,grupoIds) {
  const ids=_normalizarGrupoIds(grupoIds), pessoa=String(identidadeId||'');
  if(!pessoa) throw erro(400,'Número inválido.');
  const db=database.getDB();
  db.transaction(()=>{
    const atuais=_conferirGrupos(db,empresa,pessoa,ids), novos=new Set(ids);
    const tirar=db.prepare('DELETE FROM svc_listas_destinatarios_membros WHERE empresa_id=? AND lista_id=? AND identidade_id=?');
    const por=db.prepare('INSERT INTO svc_listas_destinatarios_membros (empresa_id,lista_id,identidade_id) VALUES (?,?,?)');
    for(const id of atuais) if(!novos.has(id)) tirar.run(empresa,id,pessoa);
    for(const id of ids) if(!atuais.has(id)) por.run(empresa,id,pessoa);
  }).immediate();
  return gruposPorPessoa(empresa)[pessoa]||[];
}
function excluir(empresa,id) {
  if(!Number.isSafeInteger(id)||id<1) throw erro(400,'Grupo inválido.');
  const db=database.getDB();
  return db.transaction(()=>{
    const grupo=db.prepare('SELECT id,nome FROM svc_listas_destinatarios WHERE empresa_id=? AND id=?').get(empresa,id);
    if(!grupo) throw erro(404,'Grupo de usuários não encontrado.');
    const emUso=db.prepare("SELECT nome FROM noticias_agendas WHERE empresa_id=? AND excluida=0 AND EXISTS (SELECT 1 FROM json_each(noticias_agendas.grupos_json) WHERE value=?) ORDER BY nome LIMIT 3").all(empresa,`svc:${id}`);
    if(emUso.length) throw erro(409,`Este grupo está selecionado em agendamento(s): ${emUso.map(a=>a.nome).join(', ')}. Remova-o das agendas antes de excluir.`);
    db.prepare('DELETE FROM svc_listas_destinatarios_membros WHERE empresa_id=? AND lista_id=?').run(empresa,id);
    db.prepare('DELETE FROM svc_listas_destinatarios WHERE empresa_id=? AND id=?').run(empresa,id);
    return grupo;
  }).immediate();
}
module.exports={listar,obter,salvar,gruposPorPessoa,conferirGruposDaPessoa,definirGruposDaPessoa,excluir};
