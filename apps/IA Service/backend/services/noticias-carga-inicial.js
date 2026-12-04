'use strict';
const database = require('../database');
const fontes = require('../repositories/noticias-fontes-repository');
const ID_CARGA = 'exemplos-j2a-v1';

// A lista é injetável para os testes e deve vir do cadastro oficial do IAHub.
function executar(empresas) {
  const candidatas = (Array.isArray(empresas) ? empresas : []).filter(e =>
    String(e.razao_social || '').trim().toLocaleLowerCase('pt-BR') === 'j2a consultoria' && Number.isSafeInteger(Number(e.id)) && Number(e.id) > 0);
  if (candidatas.length !== 1) return { situacao: 'empresa_nao_identificada', encontradas: candidatas.length };
  const empresaId = Number(candidatas[0].id);
  const db = database.getDB();
  return db.transaction(() => {
    if (db.prepare('SELECT 1 FROM noticias_cargas_iniciais WHERE empresa_id=? AND identificador=?').get(empresaId, ID_CARGA)) return { situacao: 'ja_verificada', empresaId };
    const existentes = db.prepare('SELECT (SELECT count(*) FROM noticias_fontes WHERE empresa_id=?) + (SELECT count(*) FROM noticias_registros WHERE empresa_id=?) AS total').get(empresaId, empresaId).total;
    const resultado = existentes ? null : fontes.importarExemplos(empresaId);
    const situacao = existentes ? 'base_existente_preservada' : 'exemplos_inseridos';
    db.prepare('INSERT INTO noticias_cargas_iniciais (empresa_id, identificador, situacao, registrado_em) VALUES (?, ?, ?, ?)').run(empresaId, ID_CARGA, situacao, new Date().toISOString());
    return { situacao, empresaId, fontes: resultado?.incluidos || 0, noticias: resultado?.noticiasIncluidas || 0 };
  }).immediate();
}
module.exports = { executar };
