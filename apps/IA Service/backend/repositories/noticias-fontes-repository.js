const { getDB } = require('../database');
const exemplos = require('../services/noticias-fontes-exemplo.json');
const noticiasExemplo = require('../services/noticias-registros-exemplo.json');
const crypto = require('crypto');

function validar(dados) {
  const sistema = String(dados.sistema || '').trim();
  const nome = String(dados.nome || '').trim();
  const observacao = String(dados.observacao || '').trim();
  let url;
  try { url = new URL(String(dados.url || '').trim()); } catch (_) { throw new Error('URL inválida.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) throw new Error('A URL deve usar HTTPS, sem credenciais ou porta.');
  if (!sistema || sistema.length > 120 || !nome || nome.length > 200 || observacao.length > 2000 || url.href.length > 2048) {
    throw new Error('Nome e sistema são obrigatórios e devem respeitar os limites de tamanho.');
  }
  url.hash = '';
  return { sistema, nome, url: url.href, observacao };
}

function listar(empresaId) {
  return getDB().prepare('SELECT id, sistema, nome, url, observacao, ativa, enviar_sem_data, criado_em, atualizado_em FROM noticias_fontes WHERE empresa_id = ? ORDER BY sistema, nome').all(empresaId);
}

function criar(empresaId, dados) {
  const fonte = validar(dados);
  const agora = new Date().toISOString();
  try {
    if(dados.enviarSemData!==undefined && typeof dados.enviarSemData!=='boolean') throw new Error('Opção de notícias sem data inválida.');
    const r = getDB().prepare('INSERT INTO noticias_fontes (empresa_id, sistema, nome, url, observacao, ativa, enviar_sem_data, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(empresaId, fonte.sistema, fonte.nome, fonte.url, fonte.observacao, dados.ativa === true ? 1 : 0, dados.enviarSemData === true ? 1 : 0, agora, agora);
    return listar(empresaId).find(f => f.id === Number(r.lastInsertRowid));
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new Error('Já existe uma fonte com esta URL nesta empresa.');
    throw err;
  }
}

function importarExemplos(empresaId) {
  const db = getDB();
  return db.transaction(() => {
    let incluidos = 0;
    for (const exemplo of exemplos) {
      const f = validar(exemplo);
      const agora = new Date().toISOString();
      incluidos += db.prepare('INSERT OR IGNORE INTO noticias_fontes (empresa_id, sistema, nome, url, observacao, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?, ?)').run(empresaId, f.sistema, f.nome, f.url, f.observacao, agora, agora).changes;
    }
    let noticiasIncluidas = 0;
    for (const noticia of noticiasExemplo) {
      const fonte = db.prepare('SELECT id FROM noticias_fontes WHERE empresa_id=? AND url=?').get(empresaId, noticia.fonteUrl);
      if (!fonte) continue;
      const agora = new Date().toISOString();
      const hash = crypto.createHash('sha256').update(JSON.stringify([noticia.titulo, noticia.conteudo, noticia.links])).digest('hex');
      noticiasIncluidas += db.prepare('INSERT OR IGNORE INTO noticias_registros (empresa_id, fonte_id, url, titulo, conteudo, links_json, hash, criado_em, atualizado_em, publicada_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(empresaId, fonte.id, noticia.url, noticia.titulo, noticia.conteudo, JSON.stringify(noticia.links), hash, agora, agora, noticia.publicadaEm || null).changes;
    }
    return { incluidos, noticiasIncluidas, fontes: listar(empresaId) };
  })();
}

function atualizar(empresaId, id, dados) {
  const fonte = validar(dados);
  if (typeof dados.ativa !== 'boolean') throw new Error('Situação da fonte inválida.');
  if(dados.enviarSemData!==undefined && typeof dados.enviarSemData!=='boolean') throw new Error('Opção de notícias sem data inválida.');
  try {
    const db = getDB();
    return db.transaction(() => {
      const anterior = db.prepare('SELECT url,enviar_sem_data FROM noticias_fontes WHERE empresa_id=? AND id=?').get(empresaId, id);
      if (!anterior) return null;
      if (db.prepare('SELECT 1 FROM noticias_travas WHERE empresa_id=? AND fonte_id=? AND expira_em>?').get(empresaId, id, new Date().toISOString())) {
        throw Object.assign(new Error('Não é possível editar a fonte durante uma coleta.'), { status: 409 });
      }
      db.prepare('UPDATE noticias_fontes SET sistema = ?, nome = ?, url = ?, observacao = ?, ativa = ?, enviar_sem_data = ?, atualizado_em = ? WHERE empresa_id = ? AND id = ?').run(fonte.sistema, fonte.nome, fonte.url, fonte.observacao, dados.ativa ? 1 : 0, dados.enviarSemData===undefined?anterior.enviar_sem_data:(dados.enviarSemData?1:0), new Date().toISOString(), empresaId, id);
      if (anterior.url !== fonte.url) db.prepare('DELETE FROM noticias_fila WHERE empresa_id=? AND fonte_id=?').run(empresaId, id);
      return listar(empresaId).find(f => f.id === Number(id));
    })();
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new Error('Já existe uma fonte com esta URL nesta empresa.');
    throw err;
  }
}

function alterarSituacao(empresaId,id,ativa) {
  if(typeof ativa!=='boolean' || !Number.isSafeInteger(Number(id)) || Number(id)<1) throw Object.assign(new Error('Situação ou fonte inválida.'),{status:400});
  const db=getDB(); return db.transaction(()=>{
    const anterior=db.prepare('SELECT id FROM noticias_fontes WHERE empresa_id=? AND id=?').get(empresaId,id); if(!anterior)return null;
    const agora=new Date().toISOString();
    if(db.prepare('SELECT 1 FROM noticias_travas WHERE empresa_id=? AND fonte_id=? AND expira_em>?').get(empresaId,id,agora)) throw Object.assign(new Error('Aguarde a coleta em andamento antes de alterar a fonte.'),{status:409});
    db.prepare('UPDATE noticias_fontes SET ativa=?,atualizado_em=? WHERE empresa_id=? AND id=?').run(ativa?1:0,agora,empresaId,id);
    return listar(empresaId).find(f=>f.id===Number(id));
  }).immediate();
}

function alterarSituacaoEmLote(empresaId, ativa) {
  if (typeof ativa !== 'boolean') throw Object.assign(new Error('Situação inválida.'), {status:400});
  const db=getDB();
  return db.transaction(() => {
    const agora=new Date().toISOString();
    const bloqueada=db.prepare('SELECT 1 FROM noticias_travas t JOIN noticias_fontes f ON f.empresa_id=t.empresa_id AND f.id=t.fonte_id WHERE f.empresa_id=? AND f.ativa<>? AND t.expira_em>? LIMIT 1').get(empresaId,ativa?1:0,agora);
    if(bloqueada) throw Object.assign(new Error('Aguarde a coleta em andamento antes de alterar as fontes.'),{status:409});
    const alteradas=db.prepare('UPDATE noticias_fontes SET ativa=?,atualizado_em=? WHERE empresa_id=? AND ativa<>?').run(ativa?1:0,agora,empresaId,ativa?1:0).changes;
    return {alteradas,ativa,fontes:listar(empresaId)};
  }).immediate();
}

module.exports = { validar, listar, criar, atualizar, importarExemplos, alterarSituacaoEmLote, alterarSituacao };
