'use strict';
const database = require('../database');
const horarios = require('./noticias-horarios');
const coleta = require('./noticias-coleta-service');
const fontes = require('../repositories/noticias-fontes-repository');
const talk = require('./iatalk-envio-service');
const crypto = require('crypto');
const numerosAutorizados = require('../../../IAHUB/backend/platform-numeros-ia-service');
const { formatarPublicacao } = require('./noticias-data-publicacao');
const { resumoCartao } = require('./noticias-texto-artigo');
const selecao = require('./noticias-agenda-fontes');
const listasService = require('./listas-destinatarios-service');

const digitos = valor => String(valor || '').replace(/\D/g, '');
function listarPessoas(empresa) {
  return numerosAutorizados.listar(empresa).filter(p => p.situacao === 'ativo' && /^\d{12,15}$/.test(digitos(p.numero)))
    .map(p => ({ id: String(p.id), nome: String(p.nome || '').trim(), telefone: digitos(p.numero) }));
}

function converter(r) {
  return { id:r.id, nome:r.nome, assunto:r.assunto, ativa:!!r.ativa, intervaloMinutos:r.intervalo_minutos, proximaEm:r.proxima_em, destinatarios:JSON.parse(r.destinatarios_json), grupos:JSON.parse(r.grupos_json), talkModelo:!!r.talk_modelo, modeloCodigo:r.modelo_codigo || 'msg_iaservice_noticia', talkGrupos:JSON.parse(r.talk_grupos_json), tipo:r.schedule_tipo, horario:JSON.parse(r.schedule_json), timezone:r.timezone, fontesIds:r.fontes_ids_json===null?null:JSON.parse(r.fontes_ids_json) };
}
function listar(empresa) { return database.getDB().prepare(`SELECT a.*,
  (SELECT situacao FROM noticias_agenda_execucoes e WHERE e.empresa_id=a.empresa_id AND e.agenda_id=a.id ORDER BY e.id DESC LIMIT 1) AS ultimo_status,
  (SELECT inicio FROM noticias_agenda_execucoes e WHERE e.empresa_id=a.empresa_id AND e.agenda_id=a.id ORDER BY e.id DESC LIMIT 1) AS ultima_execucao_em
  FROM noticias_agendas a WHERE a.empresa_id=? AND a.excluida=0 ORDER BY a.id`).all(empresa).map(r => ({ ...converter(r), ultimoStatus: r.ultimo_status || null, ultimaExecucaoEm:r.ultima_execucao_em || null })); }
function obter(empresa,id) { const row = database.getDB().prepare('SELECT * FROM noticias_agendas WHERE empresa_id=? AND id=? AND excluida=0').get(empresa,id); if (!row) { const e = new Error('Agendamento não encontrado.'); e.status=404; throw e; } return converter(row); }
function salvar(empresa,id,dados) {
  const nome=String(dados.nome || '').trim().slice(0,120), minutos=Number(dados.intervaloMinutos);
  if (!nome || typeof dados.ativa !== 'boolean' || !Number.isInteger(minutos) || minutos<60 || minutos>43200) throw new Error('Nome ou intervalo inválido.');
  const assunto = dados.assunto === undefined ? (id ? obter(empresa,id).assunto : 'tecnico') : dados.assunto;
  if (!['tecnico', 'marketing'].includes(assunto)) throw Object.assign(new Error('Assunto inválido.'), {status:400});
  const modeloCodigo=String(dados.modeloCodigo || (id ? obter(empresa,id).modeloCodigo : 'msg_iaservice_noticia'));
  const selecaoFontes=dados.fontesIds===undefined?(id?obter(empresa,id).fontesIds:null):dados.fontesIds;
  const fontesIds = Array.isArray(dados.fontesIds) && !dados.fontesIds.length && dados.fontesExplicitas !== true ? null : selecaoFontes;
  if (fontesIds !== null) {
    if (!Array.isArray(fontesIds) || fontesIds.length > 500 || new Set(fontesIds).size !== fontesIds.length || fontesIds.some(ref => !selecao.idDaFonte(ref))) {
      throw Object.assign(new Error('Seleção de fontes inválida.'), { status: 400 });
    }
    const conhecidas = new Map(fontes.listar(empresa).map(f => [f.id, f]));
    if (fontesIds.some(ref => {
      const fonte = conhecidas.get(selecao.idDaFonte(ref));
      return !fonte || (typeof ref === 'string' && !fonte.rede_social);
    })) throw Object.assign(new Error('Selecione apenas fontes válidas cadastradas nesta empresa.'), { status: 400 });
  }
  if (!/^[a-z][a-z0-9_]{1,59}$/.test(modeloCodigo)) throw new Error('Código do modelo inválido.');
  if (!Array.isArray(dados.destinatarios) || dados.destinatarios.length>30 || !Array.isArray(dados.grupos) || dados.grupos.length>30 || !Array.isArray(dados.talkGrupos) || dados.talkGrupos.length>30 || typeof dados.talkModelo !== 'boolean') throw new Error('Destinatários inválidos.');
  if (dados.grupos.some(g=>typeof g!=='string'||(!g.startsWith('talk:')&&!/^svc:[1-9]\d*$/.test(g)))) throw Object.assign(new Error('Selecione somente listas válidas.'),{status:400});
  if (dados.grupos.length && !dados.talkModelo) throw Object.assign(new Error('Para enviar a listas, selecione um modelo do IA Talk.'),{status:400});
  if (dados.talkGrupos.some(x=>typeof x!=='string'||!/^[a-z0-9][a-z0-9_-]{1,59}$/.test(x)) || dados.grupos.some(x=>typeof x!=='string'||!x||x.length>100)) throw new Error('Grupos inválidos.');
  const gruposAnteriores=id ? obter(empresa,id).talkGrupos : [];
  if (dados.talkGrupos.some(g=>!gruposAnteriores.includes(g))) throw Object.assign(new Error('Grupos do WhatsApp não estão disponíveis neste agendamento.'), { status:400 });
  const telefones=new Set(), anteriores=id ? obter(empresa,id).destinatarios : [], autorizados=dados.destinatarios.length ? listarPessoas(empresa) : [];
  const destinatarios=dados.destinatarios.map(d=>{
    const telefone=digitos(d.telefone), identidade=d.id ? String(d.id) : '';
    if (!/^\d{12,15}$/.test(telefone)||telefones.has(telefone)) throw new Error('Destinatário inválido ou duplicado.');
    telefones.add(telefone);
    const autorizado=autorizados.find(p=>p.telefone===telefone && (!identidade || p.id===identidade));
    if (autorizado) return autorizado;
    const anterior=anteriores.find(p=>p.telefone===telefone && (!identidade || String(p.id || '')===identidade));
    if (anterior) return anterior;
    throw new Error('Destinatário inválido: selecione um número autorizado ativo desta empresa.');
  });
  const calendario=horarios.validar(dados.tipo,dados.horario||{},dados.timezone), proxima=dados.ativa?horarios.calcular({tipo:dados.tipo,intervaloMinutos:minutos,...calendario}):null, agora=new Date().toISOString();
  const valores=[nome,dados.ativa?1:0,minutos,proxima,JSON.stringify(destinatarios),JSON.stringify([...new Set(dados.grupos)]),dados.tipo,JSON.stringify(calendario.horario),calendario.timezone,dados.talkModelo?'msg_iaservice_noticia':'',JSON.stringify([...new Set(dados.talkGrupos)]),agora,modeloCodigo,fontesIds===null?null:JSON.stringify(fontesIds),assunto];
  const db=database.getDB(); if(id) { obter(empresa,id); db.prepare('UPDATE noticias_agendas SET nome=?,ativa=?,intervalo_minutos=?,proxima_em=?,destinatarios_json=?,grupos_json=?,schedule_tipo=?,schedule_json=?,timezone=?,talk_modelo=?,talk_grupos_json=?,atualizado_em=?,modelo_codigo=?,fontes_ids_json=?,assunto=? WHERE empresa_id=? AND id=? AND excluida=0').run(...valores,empresa,id); }
  else id=Number(db.prepare('INSERT INTO noticias_agendas (nome,ativa,intervalo_minutos,proxima_em,destinatarios_json,grupos_json,schedule_tipo,schedule_json,timezone,talk_modelo,talk_grupos_json,atualizado_em,modelo_codigo,fontes_ids_json,assunto,empresa_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(...valores,empresa).lastInsertRowid);
  return obter(empresa,id);
}
function _noticiaJaNaFilaOuEnviada(db, empresa, agendaId, registroId, url, tipo, destino) {
  const urlStr = String(url || '').trim();
  return Boolean(db.prepare(`
    SELECT 1 FROM noticias_agenda_envios e
    LEFT JOIN noticias_registros r ON r.empresa_id=e.empresa_id AND r.id=e.registro_id
    WHERE e.empresa_id=? AND e.tipo=? AND e.destino=?
      AND (
        e.situacao IN ('enviando','aceita','entregue','lida')
        OR (e.situacao='pendente' AND e.agenda_id=?)
      )
      AND (e.registro_id=? OR (? <> '' AND r.url=?))
    LIMIT 1
  `).get(empresa, tipo, destino, agendaId, registroId, urlStr, urlStr));
}

function _noticiaJaEnviadaAntes(db, empresa, agendaId, registroId, hash, url, tipo, destino) {
  const urlStr = String(url || '').trim();
  return Boolean(db.prepare(`
    SELECT 1 FROM noticias_agenda_envios e
    LEFT JOIN noticias_registros r ON r.empresa_id=e.empresa_id AND r.id=e.registro_id
    WHERE e.empresa_id=? AND e.tipo=? AND e.destino=?
      AND (
        e.situacao IN ('aceita','entregue','lida')
        OR (e.situacao='enviando' AND NOT (e.agenda_id=? AND e.registro_id=? AND e.hash=?))
      )
      AND (e.registro_id=? OR (? <> '' AND r.url=?))
    LIMIT 1
  `).get(empresa, tipo, destino, agendaId, registroId, hash, registroId, urlStr, urlStr));
}

function enfileirar(db, empresa, registro, hash, agora) {
  const inserir=db.prepare("INSERT OR IGNORE INTO noticias_agenda_envios (empresa_id,agenda_id,registro_id,hash,tipo,destino,nome,situacao,atualizado_em,listas_origem_json) VALUES (?,?,?,?,?,?,?,'pendente',?,?)");
  const noticia=db.prepare('SELECT fonte_id,url,assunto FROM noticias_registros WHERE empresa_id=? AND id=?').get(empresa,registro);
  if(!noticia) return;
  for (const a of listar(empresa).filter(x => x.ativa && selecao.incluiNoticia(x, noticia.fonte_id, noticia.assunto))) {
    const pessoas=new Map(a.destinatarios.map(d=>[d.telefone,{nome:d.nome,origens:[]}]));
    for(const g of a.grupos.filter(x=>x.startsWith('svc:'))) { let lista;try{lista=listasService.obter(empresa,Number(g.slice(4)));}catch(e){if(e.status===404)continue;throw e;} if(!lista.ativa) continue; for(const m of lista.membros) { const telefone=digitos(m.numero); if(!m.ativo||!/^\d{12,15}$/.test(telefone))continue; if(!pessoas.has(telefone))pessoas.set(telefone,{nome:m.nome,origens:[]}); pessoas.get(telefone).origens.push({id:g,nome:lista.nome}); } }
    for(const [telefone,p] of pessoas) {
      if (_noticiaJaNaFilaOuEnviada(db, empresa, a.id, registro, noticia.url, 'pessoa', telefone)) continue;
      inserir.run(empresa,a.id,registro,hash,'pessoa',telefone,p.nome,agora,JSON.stringify(p.origens));
    }
    for(const g of a.grupos.filter(x=>x.startsWith('talk:'))) {
      if (_noticiaJaNaFilaOuEnviada(db, empresa, a.id, registro, noticia.url, 'lista_command', g)) continue;
      inserir.run(empresa,a.id,registro,hash,'lista_command',g,g,agora,'[]');
    }
  }
}
function excluir(empresa,id) {
  obter(empresa,id);
  database.getDB().prepare('UPDATE noticias_agendas SET excluida=1,ativa=0,proxima_em=NULL,atualizado_em=? WHERE empresa_id=? AND id=? AND excluida=0').run(new Date().toISOString(),empresa,id);
}
/** Envia uma notícia pela API do IA Talk, mantendo a idempotência por lista. */
async function enviarLista(empresa, grupo, noticia, chave, modelo) {
  if(!grupo.startsWith('talk:')) throw Object.assign(new Error('Lista antiga do IA Command: cadastre e selecione uma lista do IA Talk.'),{configuracao:true});
  return talk.enviarListaNoticias(empresa,grupo.slice(5),noticia,chave,modelo);
}
function iniciarDetalhe(db,empresa,agenda,exec,registro,noticia,tipo,destinatario,texto=null) {
  return Number(db.prepare("INSERT INTO noticias_agenda_execucao_entregas (empresa_id,agenda_id,execucao_id,registro_id,noticia,tipo,destinatario,situacao,atualizado_em,texto) VALUES (?,?,?,?,?,?,?,'enviando',?,?)").run(empresa,agenda,exec,registro,noticia,tipo,destinatario,new Date().toISOString(),texto).lastInsertRowid);
}
function finalizarDetalhe(db,empresa,detalheId,situacao,mensagemId,detalhe) {
  db.prepare('UPDATE noticias_agenda_execucao_entregas SET situacao=?,mensagem_id=?,detalhe=?,atualizado_em=? WHERE empresa_id=? AND id=?').run(situacao,mensagemId||null,detalhe||null,new Date().toISOString(),empresa,detalheId);
}
function registrarDestinatariosLista(db,empresa,agenda,exec,registro,noticia,lista,texto,resultado) {
  for(const pessoa of resultado?.destinatarios||[]) {
    const detalheId=iniciarDetalhe(db,empresa,agenda,exec,registro,noticia,'pessoa_lista',`${pessoa.nome} · ${lista}`,texto);
    finalizarDetalhe(db,empresa,detalheId,pessoa.situacao==='aceita'?'aceita':'recusada',pessoa.mensagemId||null,pessoa.erro||'Aceita pelo IA Talk; a entrega deve ser confirmada.');
  }
}
function diagnosticarFalha(e,tipo) {
  const motivo=String(e?.message||'Erro não informado.').slice(0,1200), status=Number(e?.status)||0;
  const origem=tipo==='lista_command'?'IA Talk / lista':'IA Talk / pessoa';
  let orientacao='Confira a configuração, os detalhes desta execução e o serviço responsável.';
  if(e?.configuracao) orientacao='Confira o token e o canal do IA Talk nos parâmetros da empresa.';
  else if(status===401||status===403) orientacao='Confira o token da aplicação, as permissões, o canal e a empresa autorizada.';
  else if(status===400||status===404||status===422) orientacao=tipo==='lista_command'?'Confira se a lista e seus integrantes estão ativos e autorizados.':'Confira o modelo de mensagem, o canal e o número do destinatário.';
  else if(status===429) orientacao='O serviço atingiu o limite; confira a fila e as regras antes de repetir.';
  else if(e?.indisponivel||!status) orientacao='Confira a disponibilidade e o histórico do serviço. Se o resultado estiver incerto, verifique o destino antes de repetir.';
  return `${origem}: ${motivo} ${orientacao}`.slice(0,2000);
}
// Mesmo resumo do cartão da Central de Notícias: sem o menu/navegação da página
// de origem (ex.: Central de Atendimento TOTVS) e cortado em frase inteira.
function resumoNoticia(conteudo, titulo = '') {
  return resumoCartao(conteudo, titulo);
}
function textoNoticia(titulo, conteudo, url, { sistema, fonteNome, publicadaEm, publicadaDataHora } = {}) {
  const resumo = resumoNoticia(conteudo, titulo);
  const dataFmt = formatarPublicacao(publicadaEm, publicadaDataHora);
  const meta = [sistema, fonteNome ? `Fonte: ${fonteNome}` : '', dataFmt ? `Publicado em ${dataFmt}` : ''].filter(Boolean).join(' · ');
  return `📰 *Notícia de sistema*${meta ? `\n_${meta}_` : ''}\n\n*${titulo}*${resumo ? `\n${resumo}` : ''}\n\n${url}`;
}
async function executar(empresa,id, deps={}) {
  const db=database.getDB(), inicio=new Date().toISOString();
  db.prepare("UPDATE noticias_agenda_execucoes SET fim=?,situacao='interrompida',resumo='Execução interrompida; confira as entregas.' WHERE empresa_id=? AND agenda_id=? AND situacao='executando' AND inicio<?").run(inicio,empresa,id,new Date(Date.now()-2*60*60*1000).toISOString());
  db.prepare("UPDATE noticias_agenda_execucao_entregas SET situacao='incerto',detalhe='Execução interrompida; confira o destino antes de repetir.',atualizado_em=? WHERE empresa_id=? AND agenda_id=? AND situacao='enviando' AND execucao_id IN (SELECT id FROM noticias_agenda_execucoes WHERE empresa_id=? AND agenda_id=? AND situacao='interrompida')").run(inicio,empresa,id,empresa,id);
  const exec=Number(db.prepare("INSERT INTO noticias_agenda_execucoes (empresa_id,agenda_id,inicio,situacao) VALUES (?,?,?,'executando')").run(empresa,id,inicio).lastInsertRowid), erros=[], observacoes=[], fontesDetalhes=[], noticiasMapa=new Map(); let processados=0, fontesConsultadas=0;
  const _registrarNoticia = (p, campo) => {
    let item = noticiasMapa.get(p.registro_id);
    if (!item) {
      item = { id: p.registro_id, titulo: p.titulo, fonte: p.fonte_nome, origem: p.criado_em && p.criado_em >= inicio ? 'coleta' : 'base', aceitas: 0, recusadas: 0, pendentes: 0, canceladas: 0, incertas: 0 };
      noticiasMapa.set(p.registro_id, item);
    }
    if (campo && typeof item[campo] === 'number') item[campo]++;
  };
  try {
    const configuracao=obter(empresa,id);
    if(!configuracao.destinatarios.length&&!configuracao.grupos.length) observacoes.push('Nenhum destinatário configurado. Edite a agenda e selecione pessoas autorizadas ou listas.');
    if(configuracao.grupos.some(g=>!g.startsWith('svc:'))) observacoes.push('Esta agenda usa listas antigas. Cadastre e selecione listas do IA Service.');
    for(const grupo of configuracao.grupos.filter(g=>g.startsWith('svc:'))) { try {const l=listasService.obter(empresa,Number(grupo.slice(4)));if(!l.ativa)observacoes.push(`Lista ${l.nome} está desligada e não receberá avisos.`);else if(!l.membros.length)observacoes.push(`Lista ${l.nome} está vazia e não receberá avisos.`);for(const m of l.membros.filter(p=>!p.ativo||!/^\d{12,15}$/.test(digitos(p.numero))))observacoes.push(`Lista ${l.nome}: ${m.nome} não possui número autorizado ativo e válido.`);}catch(e){observacoes.push(`Lista ${grupo}: ${e.message}`);} }
    const fontesAtivas = fontes.listar(empresa).filter(x => x.ativa && selecao.incluiFonte(configuracao, x.id));
    if (!fontesAtivas.length) observacoes.push('Nenhuma fonte selecionada está ativa para este agendamento. Confira a seleção e ative as fontes na tela de notícias.');
    for(const fonte of fontesAtivas) { if(!obter(empresa,id).ativa) break; try { const r=await coleta.executar(empresa,fonte.id); fontesConsultadas++; const notas=[...(r.erros||[]),...(r.antigasIgnoradas?[`${r.antigasIgnoradas} notícia(s) fora do período de ${r.periodoDias} dias.`]:[]),...(r.semDataAguardando?[`${r.semDataAguardando} notícia(s) sem data aguardam autorização da fonte para envio.`]:[])]; fontesDetalhes.push({nome:fonte.nome,situacao:r.situacao,total:r.total,pendentes:r.filaRestante,erros:notas}); erros.push(...(r.erros||[])); if(r.semDataAguardando) observacoes.push(`${fonte.nome}: ${r.semDataAguardando} notícia(s) sem data aguardam autorização da fonte para envio.`); } catch(e) { fontesDetalhes.push({nome:fonte.nome,situacao:'erro',erros:[e.message]}); erros.push(e.message); } }
    db.prepare("UPDATE noticias_agenda_envios SET situacao='incerto',erro='Envio interrompido; confira antes de reenviar.',atualizado_em=? WHERE empresa_id=? AND agenda_id=? AND situacao='enviando' AND atualizado_em<?").run(new Date().toISOString(),empresa,id,new Date(Date.now()-300000).toISOString());
    const politica=require('./noticias-politica'), prazo=politica.obter(empresa).periodoDias;
    const bloqueados=db.prepare("SELECT e.rowid,r.publicada_em,f.enviar_sem_data FROM noticias_agenda_envios e JOIN noticias_registros r ON r.empresa_id=e.empresa_id AND r.id=e.registro_id JOIN noticias_fontes f ON f.empresa_id=r.empresa_id AND f.id=r.fonte_id WHERE e.empresa_id=? AND e.agenda_id=? AND e.situacao='bloqueado_politica'").all(empresa,id);
    const liberar=db.prepare("UPDATE noticias_agenda_envios SET situacao='pendente',erro=NULL,atualizado_em=? WHERE rowid=? AND empresa_id=? AND agenda_id=? AND situacao='bloqueado_politica'");
    for(const b of bloqueados) if(politica.avaliar(b.publicada_em,prazo,!!b.enviar_sem_data)==='permitida') liberar.run(new Date().toISOString(),b.rowid,empresa,id);
    const pendentes=db.prepare("SELECT e.*,r.fonte_id,r.titulo,r.conteudo,r.url,r.publicada_em,r.publicada_data_hora,r.assunto,r.criado_em,r.hash AS hash_atual,f.sistema,f.nome AS fonte_nome,f.enviar_sem_data FROM noticias_agenda_envios e JOIN noticias_registros r ON r.empresa_id=e.empresa_id AND r.id=e.registro_id JOIN noticias_fontes f ON f.empresa_id=r.empresa_id AND f.id=r.fonte_id WHERE e.empresa_id=? AND e.agenda_id=? AND e.situacao='pendente' ORDER BY COALESCE(r.publicada_em, r.criado_em) ASC, e.registro_id ASC").all(empresa,id);
    if (!pendentes.length) { observacoes.push('Não havia notícias pendentes de envio para esta agenda. Notícias já processadas não são reenviadas automaticamente.'); const cancelados=db.prepare("SELECT COUNT(*) n FROM noticias_agenda_envios WHERE empresa_id=? AND agenda_id=? AND situacao='cancelado' AND erro='Removida da fila pelo usuário.'").get(empresa,id).n; if(cancelados) observacoes.push(`${cancelados} envio(s) foram removidos da fila e não serão reenviados. Para testar, use Testar com notícia existente.`); }
    const claim=db.prepare("UPDATE noticias_agenda_envios SET situacao='enviando',atualizado_em=? WHERE empresa_id=? AND agenda_id=? AND registro_id=? AND hash=? AND tipo=? AND destino=? AND situacao='pendente'");
    const fim=db.prepare("UPDATE noticias_agenda_envios SET situacao=?,mensagem_id=?,erro=?,atualizado_em=? WHERE empresa_id=? AND agenda_id=? AND registro_id=? AND hash=? AND tipo=? AND destino=? AND situacao='enviando'");
    const verificarAssunto = db.prepare('SELECT assunto FROM noticias_registros WHERE empresa_id=? AND id=? AND ativa=1');
    const { normalizar } = fontes.catalogoSistemas(empresa);
    for (const pendente of pendentes) {
      const p = { ...pendente, sistema: normalizar(pendente.sistema) };
      const a=obter(empresa,id); if(!a.ativa) break;
      const origens=JSON.parse(p.listas_origem_json||'[]');
      let pessoa=p.tipo==='pessoa' ? a.destinatarios.find(x=>x.telefone===p.destino) : null;
      if(p.tipo==='pessoa'&&!pessoa) for(const origem of origens) { if(!a.grupos.includes(origem.id))continue; try {const l=listasService.obter(empresa,Number(origem.id.slice(4)));const m=l.ativa&&l.membros.find(x=>x.ativo&&digitos(x.numero)===p.destino);if(m){pessoa={id:m.id,nome:m.nome,telefone:p.destino};break;}}catch(e){if(e.status!==404)throw e;} }
      let pessoaAtiva=p.tipo!=='pessoa';
      if(p.tipo==='pessoa'&&pessoa) { try { pessoaAtiva=listarPessoas(empresa).some(x=>x.telefone===p.destino && (!pessoa.id || x.id===String(pessoa.id))); } catch(e) { erros.push(`Não foi possível verificar os números autorizados para ${p.nome||'o destinatário'}: ${e.message}. O envio continua pendente.`); break; } }
      const chave=[empresa,id,p.registro_id,p.hash,p.tipo,p.destino]; if(!claim.run(new Date().toISOString(),...chave).changes) continue;
      const texto=textoNoticia(p.titulo,p.conteudo,p.url,{sistema:p.sistema,fonteNome:p.fonte_nome,publicadaEm:p.publicada_em,publicadaDataHora:p.publicada_data_hora});
      const resumo=resumoNoticia(p.conteudo,p.titulo);
      const detalheId=iniciarDetalhe(db,empresa,id,exec,p.registro_id,p.titulo,origens.length?'pessoa_lista':p.tipo,origens.length?`${p.nome||p.destino} · ${origens.map(x=>x.nome).join(', ')}`:(p.nome||p.destino),!a.talkModelo?texto:null);
      const assuntoAtual = verificarAssunto.get(empresa,p.registro_id)?.assunto;
      if (!selecao.incluiNoticia(a, p.fonte_id, assuntoAtual)) { const motivo = selecao.incluiFonte(a,p.fonte_id) ? 'O assunto desta notícia não corresponde ao agendamento.' : 'A fonte desta notícia não está selecionada neste agendamento.'; fim.run('cancelado',null,motivo,new Date().toISOString(),...chave); finalizarDetalhe(db,empresa,detalheId,'cancelado',null,motivo); observacoes.push(`${p.titulo}: ${motivo}`); _registrarNoticia(p,'canceladas'); continue; }
      const elegibilidade=politica.avaliar(p.publicada_em,prazo,!!p.enviar_sem_data);
      if(elegibilidade!=='permitida') { const motivo=elegibilidade==='sem_data'?'Notícia sem data: autorize o envio sem data na fonte.':`Notícia fora do período de ${prazo} dias configurado para coleta.`; fim.run('bloqueado_politica',null,motivo,new Date().toISOString(),...chave); finalizarDetalhe(db,empresa,detalheId,'bloqueado_politica',null,motivo); observacoes.push(`${p.titulo}: ${motivo}`); _registrarNoticia(p,'canceladas'); continue; }
      const permitido=p.hash===p.hash_atual && (p.tipo==='pessoa'?pessoaAtiva:p.tipo==='grupo_talk'?false:p.destino.startsWith('talk:')&&a.talkModelo&&a.grupos.includes(p.destino));
      if(!permitido) { const motivo=p.hash!==p.hash_atual?'Notícia alterada após entrar na fila; confira a versão atual.':p.tipo==='grupo_talk'?'Envio para grupos do WhatsApp desativado nesta rotina.':p.tipo==='pessoa'?'Destinatário removido da agenda ou número autorizado inativo; confira Números Autorizados e os destinatários da agenda.':!p.destino.startsWith('talk:')?'Lista antiga do IA Command: cadastre e selecione uma lista do IA Talk.':!a.talkModelo?'Selecione um modelo do IA Talk para enviar à lista.':'Lista removida da agenda; confira os destinatários configurados.'; fim.run('cancelado',null,motivo,new Date().toISOString(),...chave); finalizarDetalhe(db,empresa,detalheId,'cancelado',null,motivo); erros.push(`${p.tipo==='pessoa'?(p.nome||'Pessoa'):'Lista'} · ${p.titulo}: ${motivo}`); _registrarNoticia(p,'canceladas'); continue; }
      if(_noticiaJaEnviadaAntes(db,empresa,id,p.registro_id,p.hash,p.url,p.tipo,p.destino)) { const motivo='Notícia já enviada anteriormente para este destinatário.'; fim.run('cancelado',null,motivo,new Date().toISOString(),...chave); finalizarDetalhe(db,empresa,detalheId,'cancelado',null,motivo); observacoes.push(`${p.titulo}: ${motivo}`); _registrarNoticia(p,'canceladas'); continue; }
      try {
        if(!deps.enviarModelo&&!deps.enviarPessoas&&!deps.enviarLista&&processados>=40) await new Promise(r=>setTimeout(r,550));
        const chaveId=`noticia-${id}-${p.registro_id}-${crypto.createHash('sha256').update(p.hash+p.tipo+p.destino).digest('hex').slice(0,32)}`; let resultado;
        if(p.tipo==='lista_command') { const lista=await (deps.enviarLista||enviarLista)(empresa,p.destino,{id:p.registro_id,titulo:p.titulo,resumo,sistema:p.sistema,fonteNome:p.fonte_nome,publicadaEm:p.publicada_em,publicadaDataHora:p.publicada_data_hora,url:p.url},chaveId,a.modeloCodigo); registrarDestinatariosLista(db,empresa,id,exec,p.registro_id,p.titulo,p.nome||p.destino,null,lista); fim.run('aceita',null,null,new Date().toISOString(),...chave); finalizarDetalhe(db,empresa,detalheId,'aceita',null,`${lista.enviados} de ${lista.total} mensagens aceitas pelo IA Talk; confira a entrega por pessoa.`); _registrarNoticia(p,'aceitas'); }
        else { if(a.talkModelo) resultado=await (deps.enviarModelo||talk.enviarNoticiaModelo)(empresa,p.tipo==='pessoa'?{tipo:'telefone',numero:`+${p.destino}`}:{tipo:'grupo',codigo:p.destino},{id:p.registro_id,titulo:p.titulo,resumo,sistema:p.sistema,fonteNome:p.fonte_nome,publicadaEm:p.publicada_em,publicadaDataHora:p.publicada_data_hora,url:p.url},chaveId,a.modeloCodigo); else resultado=(await (deps.enviarPessoas||talk.enviarParaPessoas)(empresa,[{nome:p.nome,telefone:p.destino}],texto,{chaveBase:chaveId,origem:'iaservice-noticias'})).destinatarios?.[0]; if(!resultado?.mensagemId) { const e=new Error(resultado?.erro||'Mensagem recusada.'); e.status=400; throw e; } fim.run('aceita',resultado.mensagemId,null,new Date().toISOString(),...chave); finalizarDetalhe(db,empresa,detalheId,'aceita',resultado.mensagemId,'Aceita pelo IA Talk; a entrega deve ser confirmada.'); _registrarNoticia(p,'aceitas'); } processados++;
      } catch(e) {
        if(p.tipo==='lista_command') registrarDestinatariosLista(db,empresa,id,exec,p.registro_id,p.titulo,p.nome||p.destino,null,e.resultadoLista);
        if(e.status===429) {
          const motivo=diagnosticarFalha(e,p.tipo);
          fim.run('pendente',null,null,new Date().toISOString(),...chave);
          finalizarDetalhe(db,empresa,detalheId,'pendente',null,motivo);
          _registrarNoticia(p,'pendentes');
          erros.push(`${p.tipo==='pessoa'?(p.nome||'Pessoa'):'Lista'} · ${p.titulo}: ${motivo}`);
          erros.push('Limite de envios por minuto do IA Talk atingido; os demais itens permaneceram pendentes para a próxima execução.');
          break;
        }
        const situacao=e.configuracao||(e.status>=400&&e.status<500)?'recusada':'incerto', motivo=diagnosticarFalha(e,p.tipo);
        fim.run(situacao,null,motivo.slice(0,1000),new Date().toISOString(),...chave);
        finalizarDetalhe(db,empresa,detalheId,situacao,null,motivo);
        _registrarNoticia(p,situacao==='recusada'?'recusadas':'incertas');
        erros.push(`${p.tipo==='pessoa'?(p.nome||'Pessoa'):'Lista'} · ${p.titulo}: ${motivo}`);
        if(situacao==='incerto') { erros.push('Os demais itens continuam pendentes; confira o resultado incerto antes de repetir.'); break; }
      }
    }
    try { await sincronizar(empresa, deps.consultar || talk.situacaoDasMensagens); const falhasDestaExecucao=db.prepare("SELECT COUNT(*) n FROM noticias_agenda_execucao_entregas WHERE empresa_id=? AND agenda_id=? AND execucao_id=? AND situacao IN ('falhou','desconhecida')").get(empresa,id,exec).n; if(falhasDestaExecucao) erros.push(`${falhasDestaExecucao} mensagem(ns) apresentou(aram) falha ou resultado desconhecido no IA Talk. Consulte as entregas por destinatário.`); } catch(e) { erros.push(`Não foi possível atualizar entregas: ${e.message}`); }
  } catch(e) { erros.push(e.message); }
  const auditoriaBase = (() => {
    try {
      const cfg = obter(empresa, id);
      const filtro = selecao.filtroNoticias(cfg);
      const regs = db.prepare(`
        SELECT r.id, r.fonte_id, r.titulo, r.publicada_em, r.criado_em, r.aguarda_data, f.nome AS fonte_nome
        FROM noticias_registros r
        JOIN noticias_fontes f ON f.empresa_id=r.empresa_id AND f.id=r.fonte_id
        WHERE r.empresa_id=? AND r.ativa=1 AND (${filtro.sql})
        ORDER BY COALESCE(r.publicada_em, r.criado_em) DESC, r.id DESC
        LIMIT 120
      `).all(empresa, ...filtro.parametros);
      const resumoStmt = db.prepare(`
        SELECT situacao, COUNT(*) AS n
        FROM noticias_agenda_envios
        WHERE empresa_id=? AND agenda_id=? AND registro_id=?
        GROUP BY situacao
      `);
      return regs.map(r => {
        const counts = Object.fromEntries(resumoStmt.all(empresa, id, r.id).map(x => [x.situacao, x.n]));
        const execItem = noticiasMapa.get(r.id);
        const aceitas = (counts.aceita || 0) + (counts.entregue || 0) + (counts.lida || 0);
        const recusadas = (counts.recusada || 0) + (counts.falhou || 0);
        const pendentes = counts.pendente || 0;
        const bloqueadas = counts.bloqueado_politica || 0;
        const canceladas = counts.cancelado || counts.cancelada || 0;
        let situacaoBase = 'Nunca entrou na fila desta agenda';
        if (execItem?.aceitas) situacaoBase = 'Enviada nesta execução';
        else if (aceitas) situacaoBase = 'Já enviada anteriormente (não reenviada)';
        else if (pendentes) situacaoBase = 'Aguardando envio (pendente)';
        else if (recusadas) situacaoBase = 'Recusada em execução anterior';
        else if (bloqueadas) situacaoBase = 'Bloqueada por política / período';
        else if (r.aguarda_data) situacaoBase = 'Sem data (aguarda autorização na fonte)';
        else if (canceladas) situacaoBase = 'Cancelada / removida da fila';
        const resumoEnvios = [
          aceitas ? `${aceitas} aceita(s)/entregue(s)` : null,
          pendentes ? `${pendentes} pendente(s)` : null,
          recusadas ? `${recusadas} recusada(s)` : null,
          bloqueadas ? `${bloqueadas} bloqueada(s)` : null,
          canceladas ? `${canceladas} cancelada(s)` : null,
        ].filter(Boolean).join(' · ') || 'Sem envios registrados';
        return {
          id: r.id,
          titulo: r.titulo,
          fonte: r.fonte_nome,
          data: r.publicada_em || r.criado_em || '',
          origem: r.criado_em && r.criado_em >= inicio ? 'coleta' : 'base',
          situacao: situacaoBase,
          resumo: resumoEnvios,
        };
      });
    } catch (_) { return []; }
  })();
  const situacao=erros.length||observacoes.length?'aviso':'concluida'; db.prepare('UPDATE noticias_agenda_execucoes SET fim=?,situacao=?,resumo=? WHERE empresa_id=? AND id=?').run(new Date().toISOString(),situacao,JSON.stringify({fontes:fontesConsultadas,fontesDetalhes,noticiasProcessadas:[...noticiasMapa.values()],auditoriaBase,processados,erros,observacoes}),empresa,exec); return {situacao,fontes:fontesConsultadas,processados,erros,observacoes};
}
async function testarNoticia(empresa,id,registroId,deps={}) {
  const db=database.getDB(), agenda=obter(empresa,id);
  const noticia=db.prepare('SELECT r.id,r.fonte_id,r.titulo,r.conteudo,r.url,r.publicada_em,r.publicada_data_hora,r.assunto,f.sistema,f.nome AS fonte_nome FROM noticias_registros r JOIN noticias_fontes f ON f.empresa_id=r.empresa_id AND f.id=r.fonte_id WHERE r.empresa_id=? AND r.id=? AND r.ativa=1').get(empresa,registroId);
  if (!noticia) throw Object.assign(new Error('Notícia ativa não encontrada nesta empresa.'),{status:404});
  noticia.sistema = fontes.catalogoSistemas(empresa).normalizar(noticia.sistema);
  noticia.resumo = resumoNoticia(noticia.conteudo, noticia.titulo);
  noticia.fonteNome = noticia.fonte_nome;
  noticia.publicadaEm = noticia.publicada_em;
  noticia.publicadaDataHora = noticia.publicada_data_hora;
  if (!selecao.incluiFonte(agenda, noticia.fonte_id)) throw Object.assign(new Error('A fonte desta notícia não está selecionada neste agendamento.'), {status:400});
  if (!selecao.incluiNoticia(agenda, noticia.fonte_id, noticia.assunto)) throw Object.assign(new Error('O assunto desta notícia não corresponde ao agendamento.'), {status:400});
  if (!agenda.destinatarios.length && !agenda.grupos.length) throw Object.assign(new Error('Configure destinatários antes de testar.'),{status:400});
  const autorizados=listarPessoas(empresa), inicio=new Date().toISOString();
  const exec=Number(db.prepare("INSERT INTO noticias_agenda_execucoes (empresa_id,agenda_id,inicio,situacao,resumo) VALUES (?,?,?,'executando',?)").run(empresa,id,inicio,JSON.stringify({teste:true,noticia:noticia.titulo})).lastInsertRowid);
  const observacoes=[], erros=[]; let processados=0;
  const textoTeste=textoNoticia(noticia.titulo,noticia.conteudo,noticia.url,{sistema:noticia.sistema,fonteNome:noticia.fonteNome,publicadaEm:noticia.publicadaEm,publicadaDataHora:noticia.publicadaDataHora});
  const testePessoas=new Map(agenda.destinatarios.map(p=>[p.telefone,{...p}]));
  for(const grupo of agenda.grupos.filter(g=>g.startsWith('svc:'))) { try {const l=listasService.obter(empresa,Number(grupo.slice(4)));if(!l.ativa)throw new Error(`Lista ${l.nome} está desligada.`);for(const m of l.membros.filter(x=>x.ativo)){const telefone=digitos(m.numero);if(/^\d{12,15}$/.test(telefone)&&!testePessoas.has(telefone))testePessoas.set(telefone,{id:m.id,nome:m.nome,telefone,lista:l.nome});}}catch(e){erros.push(e.message);} }
  for (const pessoa of testePessoas.values()) {
    const detalheId=iniciarDetalhe(db,empresa,id,exec,noticia.id,noticia.titulo,pessoa.lista?'pessoa_lista':'pessoa',pessoa.lista?`${pessoa.nome} · ${pessoa.lista}`:pessoa.nome,agenda.talkModelo?null:textoTeste);
    if (!autorizados.some(p=>p.telefone===pessoa.telefone && (!pessoa.id || p.id===String(pessoa.id)))) { erros.push(`${pessoa.nome}: número não está autorizado ou está inativo.`); finalizarDetalhe(db,empresa,detalheId,'cancelado',null,'Número não autorizado ou inativo.'); continue; }
    try {
      const chave=`teste-noticia-${exec}-${crypto.randomBytes(12).toString('hex')}`;
      let resultado;
      if (agenda.talkModelo) resultado=await (deps.enviarModelo||talk.enviarNoticiaModelo)(empresa,{tipo:'telefone',numero:`+${pessoa.telefone}`},noticia,chave,agenda.modeloCodigo);
      else resultado=(await (deps.enviarPessoas||talk.enviarParaPessoas)(empresa,[pessoa],textoTeste,{chaveBase:chave,origem:'iaservice-noticias-teste'})).destinatarios?.[0];
      if (!resultado?.mensagemId) throw new Error(resultado?.erro || 'O IA Talk não confirmou o recebimento.');
      processados++; observacoes.push(`${pessoa.nome}: IA Talk aceitou a mensagem (${resultado.mensagemId}); confira a entrega no IA Talk.`); finalizarDetalhe(db,empresa,detalheId,'aceita',resultado.mensagemId,'Aceita pelo IA Talk; a entrega deve ser confirmada.');
    } catch(e) { const motivo=diagnosticarFalha(e,'pessoa'); erros.push(`${pessoa.nome}: ${motivo}`); finalizarDetalhe(db,empresa,detalheId,e.configuracao||(e.status>=400&&e.status<500)?'recusada':'incerto',null,motivo); }
  }
  for (const grupo of agenda.grupos.filter(g=>!g.startsWith('svc:'))) {
    const detalheId=iniciarDetalhe(db,empresa,id,exec,noticia.id,noticia.titulo,'lista_command',grupo,agenda.talkModelo?null:textoTeste);
    try { if(!grupo.startsWith('talk:')||!agenda.talkModelo) throw Object.assign(new Error('Selecione uma lista e um modelo do IA Talk nesta agenda.'),{configuracao:true}); const chave=`teste-lista-${exec}-${crypto.randomBytes(12).toString('hex')}`; const lista=await (deps.enviarLista||enviarLista)(empresa,grupo,noticia,chave,agenda.modeloCodigo); registrarDestinatariosLista(db,empresa,id,exec,noticia.id,noticia.titulo,grupo,null,lista); processados++; observacoes.push(`Lista ${grupo}: envio aceito.`); finalizarDetalhe(db,empresa,detalheId,'aceita',null,`${lista.enviados} de ${lista.total} mensagens aceitas pelo IA Talk; confira a entrega por pessoa.`); }
    catch(e) { registrarDestinatariosLista(db,empresa,id,exec,noticia.id,noticia.titulo,grupo,null,e.resultadoLista); const motivo=diagnosticarFalha(e,'lista_command'); erros.push(`Lista ${grupo}: ${motivo}`); finalizarDetalhe(db,empresa,detalheId,e.configuracao||(e.status>=400&&e.status<500)?'recusada':'incerto',null,motivo); }
  }
  const situacao=erros.length?'aviso':'concluida', resumo={teste:true,noticia:noticia.titulo,fontes:0,processados,erros,observacoes};
  db.prepare('UPDATE noticias_agenda_execucoes SET fim=?,situacao=?,resumo=? WHERE empresa_id=? AND id=?').run(new Date().toISOString(),situacao,JSON.stringify(resumo),empresa,exec);
  return {situacao,...resumo};
}
async function sincronizar(empresa, consultar=talk.situacaoDasMensagens) {
  const db=database.getDB();
  const rows=db.prepare("SELECT mensagem_id FROM (SELECT mensagem_id FROM noticias_agenda_envios WHERE empresa_id=? AND mensagem_id IS NOT NULL AND situacao NOT IN ('lida','falhou','cancelado','cancelada') UNION SELECT mensagem_id FROM noticias_agenda_execucao_entregas WHERE empresa_id=? AND mensagem_id IS NOT NULL AND situacao NOT IN ('lida','falhou','cancelado','cancelada')) LIMIT 60").all(empresa,empresa);
  if(!rows.length) return {consultadas:0,atualizadas:0,indisponiveis:0,falhas:0};
  const estados=await consultar(empresa,rows.map(r=>r.mensagem_id)), permitidos=new Set(['aceita','aguardando','encaminhada','enviada','entregue','lida','falhou','desconhecida','cancelada']); let atualizadas=0, indisponiveis=0, falhas=0;
  const update=db.prepare("UPDATE noticias_agenda_envios SET situacao=?,erro=?,atualizado_em=? WHERE empresa_id=? AND mensagem_id=? AND situacao NOT IN ('lida','falhou')");
  const atualizarDetalhe=db.prepare("UPDATE noticias_agenda_execucao_entregas SET situacao=?,detalhe=?,atualizado_em=? WHERE empresa_id=? AND mensagem_id=? AND situacao NOT IN ('lida','falhou')");
  const marcarAviso=db.prepare("UPDATE noticias_agenda_execucoes SET situacao='aviso' WHERE empresa_id=? AND situacao='concluida' AND id IN (SELECT execucao_id FROM noticias_agenda_execucao_entregas WHERE empresa_id=? AND mensagem_id=?)");
  for(const row of rows) { const retorno=estados[row.mensagem_id], estado=retorno?.estado; if(permitidos.has(estado)) { const detalhe=(estado==='falhou'||estado==='desconhecida')?`Situação no IA Talk: ${estado}. ${retorno.detalhe||'O serviço não informou o motivo; consulte o histórico da mensagem no IA Talk.'}`:`Situação consultada no IA Talk: ${estado}.`; const agora=new Date().toISOString(); atualizadas+=update.run(estado,(estado==='falhou'||estado==='desconhecida')?detalhe:null,agora,empresa,row.mensagem_id).changes; atualizarDetalhe.run(estado,detalhe,agora,empresa,row.mensagem_id); if(estado==='falhou'||estado==='desconhecida') {falhas++;marcarAviso.run(empresa,empresa,row.mensagem_id);} } else indisponiveis++; }
  return {consultadas:rows.length,atualizadas,indisponiveis,falhas};
}
function limparHistorico(empresa,id,execucaoId=null,{limparFila=false}={}) {
  if(!Number.isSafeInteger(Number(id))||Number(id)<1||(execucaoId!==null&&(!Number.isSafeInteger(execucaoId)||execucaoId<1))) throw Object.assign(new Error('Seleção de histórico inválida.'),{status:400});
  if(typeof limparFila!=='boolean'||(limparFila&&execucaoId!==null)) throw Object.assign(new Error('A fila só pode ser limpa junto com todo o histórico do agendamento.'),{status:400});
  const db=database.getDB(); return db.transaction(()=>{
    obter(empresa,id);
    const parametros=[empresa,Number(id),execucaoId,execucaoId], filtro='empresa_id=? AND agenda_id=? AND (? IS NULL OR id=?)';
    if(db.prepare('SELECT 1 FROM noticias_agenda_execucoes WHERE '+filtro+" AND situacao='executando' LIMIT 1").get(...parametros)) throw Object.assign(new Error('Aguarde a execução em andamento antes de limpar o histórico.'),{status:409});
    if(execucaoId!==null&&!db.prepare('SELECT 1 FROM noticias_agenda_execucoes WHERE '+filtro).get(...parametros)) throw Object.assign(new Error('Execução não encontrada.'),{status:404});
    if(limparFila&&db.prepare("SELECT 1 FROM noticias_agenda_envios WHERE empresa_id=? AND agenda_id=? AND situacao='enviando' LIMIT 1").get(empresa,Number(id))) throw Object.assign(new Error('Aguarde o envio em andamento antes de limpar a fila.'),{status:409});
    // Preserva o vínculo enquanto a mensagem pode estar na fila do serviço de envio.
    db.prepare("DELETE FROM noticias_agenda_execucao_entregas WHERE empresa_id=? AND agenda_id=? AND NOT (mensagem_id IS NOT NULL AND situacao IN ('aceita','aguardando')) AND execucao_id IN (SELECT id FROM noticias_agenda_execucoes WHERE "+filtro+')').run(empresa,Number(id),...parametros);
    const removidas=db.prepare('DELETE FROM noticias_agenda_execucoes WHERE '+filtro).run(...parametros).changes;
    const filaRemovida=limparFila?db.prepare('DELETE FROM noticias_agenda_envios WHERE empresa_id=? AND agenda_id=?').run(empresa,Number(id)).changes:0;
    return {removidas,filaRemovida};
  }).immediate();
}
module.exports={listar,obter,salvar,enfileirar,executar,sincronizar,listarPessoas,excluir,testarNoticia,limparHistorico};
