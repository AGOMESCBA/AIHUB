'use strict';

// Listas de usuários da empresa para envios individuais pelo IA Talk.
const { escopo } = require('../repositorios/base');
const { novoId, agora } = require('../ids');
const { erro } = require('../erros');
const telefone = require('../seguranca/telefone');

/** Lista as listas da empresa, sem números de telefone. */
function listar(db, contexto, somenteAtivas = false) {
  return escopo(db, contexto).todos(`SELECT l.id,l.nome,l.descricao,l.ativa,l.criado_em,l.atualizado_em,
    (SELECT COUNT(*) FROM listas_destinatarios_membros lm WHERE lm.empresa_id=l.empresa_id AND lm.lista_id=l.id) AS membros_count
    FROM listas_destinatarios l WHERE l.empresa_id=@empresa_id ${somenteAtivas ? 'AND l.ativa=1' : ''} ORDER BY l.nome COLLATE NOCASE`);
}

/** Consulta uma lista da empresa e seus integrantes, retornando 404 fora do escopo. */
function obter(db, contexto, id) {
  const e=escopo(db,contexto), lista=e.um('SELECT * FROM listas_destinatarios WHERE empresa_id=@empresa_id AND id=@id',{id});
  if(!lista) throw erro('nao_encontrado','Lista não encontrada.');
  const membros=e.todos(`SELECT u.id,u.nome,u.telefone,u.situacao,m.situacao AS vinculo
    FROM listas_destinatarios_membros lm JOIN usuarios u ON u.id=lm.usuario_id
    JOIN membros m ON m.empresa_id=lm.empresa_id AND m.usuario_id=u.id
    WHERE lm.empresa_id=@empresa_id AND lm.lista_id=@id ORDER BY u.nome COLLATE NOCASE`,{id});
  return { ...lista, membros:membros.map(x=>({id:x.id,nome:x.nome,telefone_mascarado:telefone.mascarar(x.telefone),ativo:x.situacao==='ativo'&&x.vinculo==='ativo'})) };
}

/** Relaciona os usuários ativos disponíveis para composição da lista. */
function opcoes(db, contexto) {
  return escopo(db,contexto).todos(`SELECT u.id,u.nome,u.telefone FROM membros m JOIN usuarios u ON u.id=m.usuario_id
    WHERE m.empresa_id=@empresa_id AND m.situacao='ativo' AND u.situacao='ativo' ORDER BY u.nome COLLATE NOCASE`)
    .map(x=>({id:x.id,nome:x.nome,telefone_mascarado:telefone.mascarar(x.telefone)}));
}

/** Salva a lista e seus integrantes atomicamente, respeitando o vínculo com a empresa. */
function salvar(db,contexto,id,dados) {
  const nome=String(dados?.nome||'').trim(),descricao=String(dados?.descricao||'').trim(),membros=dados?.membros;
  if(!nome||nome.length>120||descricao.length>500||typeof dados?.ativa!=='boolean'||!Array.isArray(membros)||membros.length>50||membros.some(v=>typeof v!=='string'||!v)||new Set(membros).size!==membros.length)
    throw erro('requisicao_invalida','Informe nome, situação e até 50 usuários sem repetição.');
  const e=escopo(db,contexto), empresa=e.empresaId, instante=agora(), listaId=id||novoId('lista');
  try {
    return db.transaction(()=>{
      if(id) obter(db,contexto,id);
      for(const usuario of membros) if(!e.um(`SELECT u.id FROM usuarios u JOIN membros m ON m.usuario_id=u.id
        WHERE m.empresa_id=@empresa_id AND u.id=@id AND m.situacao='ativo' AND u.situacao='ativo'`,{id:usuario})) throw erro('requisicao_invalida','Escolha somente usuários ativos desta empresa.');
      if(id) e.executar('UPDATE listas_destinatarios SET nome=@nome,descricao=@descricao,ativa=@ativa,atualizado_em=@em WHERE empresa_id=@empresa_id AND id=@id',{nome,descricao,ativa:ativaNumero(dados.ativa),em:instante,id});
      else e.executar('INSERT INTO listas_destinatarios (id,empresa_id,nome,descricao,ativa,criado_em,atualizado_em) VALUES (@id,@empresa_id,@nome,@descricao,@ativa,@em,@em)',{id:listaId,nome,descricao,ativa:ativaNumero(dados.ativa),em:instante});
      e.executar('DELETE FROM listas_destinatarios_membros WHERE empresa_id=@empresa_id AND lista_id=@id',{id:listaId});
      for(const usuario of membros) db.prepare('INSERT INTO listas_destinatarios_membros (lista_id,empresa_id,usuario_id,criado_em) VALUES (?,?,?,?)').run(listaId,empresa,usuario,instante);
      return obter(db,contexto,listaId);
    }).immediate();
  } catch(e2) { if(e2.code==='SQLITE_CONSTRAINT_UNIQUE') throw erro('requisicao_invalida','Já existe uma lista com esse nome nesta empresa.'); throw e2; }
}

/** Converte a situação para a representação do banco. */
function ativaNumero(valor) { return valor?1:0; }

/** Obtém os números ativos somente no servidor para compor um lote do IA Talk. */
function destinatariosParaEnvio(db,contexto,id) {
  const lista=obter(db,contexto,id);
  if(!lista.ativa) throw erro('requisicao_invalida','A lista de destinatários está desligada.');
  const inativos=lista.membros.filter(m=>!m.ativo);
  if(inativos.length) throw erro('requisicao_invalida',`A lista contém usuários inativos: ${inativos.map(m=>m.nome).join(', ')}. Atualize a lista antes de enviar.`);
  return escopo(db,contexto).todos(`SELECT u.id,u.nome,u.telefone FROM listas_destinatarios_membros lm
    JOIN usuarios u ON u.id=lm.usuario_id JOIN membros m ON m.empresa_id=lm.empresa_id AND m.usuario_id=u.id
    WHERE lm.empresa_id=@empresa_id AND lm.lista_id=@id AND m.situacao='ativo' AND u.situacao='ativo' ORDER BY u.id`,{id});
}

module.exports={listar,obter,opcoes,salvar,destinatariosParaEnvio};
