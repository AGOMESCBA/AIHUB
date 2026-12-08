'use strict';
const database = require('../database');

function listar(empresaId, offset = 0) {
  const inicio = Math.max(0, Math.min(1000000, Number.parseInt(offset, 10) || 0));
  const rows = database.getDB().prepare(`SELECT r.id, r.titulo, r.conteudo, r.links_json, r.url, r.publicada_em,
      r.conteudo_limitado, f.nome AS fonte, f.sistema
    FROM noticias_registros r JOIN noticias_fontes f ON f.id=r.fonte_id AND f.empresa_id=r.empresa_id
    WHERE r.empresa_id=? AND r.ativa=1
      AND (lower(f.sistema) NOT LIKE '%totvs protheus%' OR lower(r.titulo) LIKE '%protheus%' OR lower(r.url) LIKE '%protheus%' OR lower(r.url) LIKE '%/display/public/prot/%' OR lower(r.url) LIKE '%/display/prot/%')
    ORDER BY (r.publicada_em IS NULL OR r.publicada_em = '') ASC, r.publicada_em DESC, r.id DESC LIMIT 51 OFFSET ?`).all(empresaId, inicio);
  return { itens: rows.slice(0, 50).map(({ links_json, ...r }) => ({ ...r, links: JSON.parse(links_json) })), mais: rows.length > 50, proximoOffset: inicio + 50 };
}
function listarFontes(empresaId) {
  const itens = database.getDB().prepare(`SELECT id, sistema, nome, url, observacao, ativa, enviar_sem_data
    FROM noticias_fontes
    WHERE empresa_id=?
    ORDER BY sistema, nome, id`).all(empresaId);
  return { itens: itens.map(f => ({ id: f.id, sistema: f.sistema, nome: f.nome, url: f.url, observacao: f.observacao, ativa: !!f.ativa, enviarSemData: !!f.enviar_sem_data })) };
}
module.exports = { listar, listarFontes };
