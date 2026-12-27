'use strict';

// Pedidos de publicação em rede social feitos por sistemas. O sistema só pede; quem publica é uma
// pessoa, na aba Publicações. Cada pedido é publicado no máximo uma vez.
const crypto = require('node:crypto');
const platform = require('../platform-store');
const erro = (mensagem, status = 400) => Object.assign(new Error(mensagem), { status });
const REDES = { 'meta-instagram': { nome: 'Instagram', legenda: 2200 }, 'linkedin-post': { nome: 'LinkedIn', legenda: 3000 } };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const agora = () => new Date().toISOString();
let _db = null;

function db() {
  const d = platform.getDB();
  if (_db !== d) {
    d.exec(`CREATE TABLE IF NOT EXISTS central_apis_publicacoes (
      id TEXT PRIMARY KEY, empresa_id INTEGER NOT NULL, sistema_id INTEGER, origem TEXT NOT NULL, api TEXT NOT NULL, legenda TEXT NOT NULL, titulo TEXT NOT NULL DEFAULT '', imagem BLOB,
      estado TEXT NOT NULL DEFAULT 'aguardando' CHECK (estado IN ('aguardando','publicando','publicado','recusado','falhou','duvida')),
      endereco TEXT, motivo TEXT, criado_em TEXT NOT NULL, decidido_em TEXT, decidido_por TEXT)`);
    _db = d;
  }
  return d;
}

function validar(api, d) {
  const legenda = String(d.legenda ?? '').trim(), titulo = String(d.titulo ?? '').trim(), max = REDES[api].legenda;
  if (!legenda || legenda.length > max) throw erro(`Informe "legenda", com até ${max} caracteres.`);
  if (titulo.length > 200) throw erro('"titulo" aceita até 200 caracteres.');
  const b64 = String(d.imagem_base64 ?? '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw erro('Informe "imagem_base64", uma imagem PNG em base64.');
  const imagem = Buffer.from(b64, 'base64');
  if (!imagem.subarray(0, 8).equals(PNG)) throw erro('A imagem precisa ser PNG.');
  return { legenda, titulo, imagem };
}
function criar(api, empresaId, { legenda, titulo, imagem }, { sistemaId = null, origem }) {
  const id = crypto.randomUUID();
  db().prepare('INSERT INTO central_apis_publicacoes (id, empresa_id, sistema_id, origem, api, legenda, titulo, imagem, criado_em) VALUES (?,?,?,?,?,?,?,?,?)').run(id, Number(empresaId), sistemaId, origem, api, legenda, titulo, imagem, agora());
  return { pedido: id, estado: 'aguardando' };
}
const CAMPOS = 'id, empresa_id, sistema_id, origem, api, legenda, titulo, estado, endereco, motivo, criado_em, decidido_em, decidido_por';
const listar = (empresaId) => db().prepare(`SELECT ${CAMPOS} FROM central_apis_publicacoes WHERE empresa_id = ? ORDER BY criado_em DESC LIMIT 300`).all(Number(empresaId)).map(p => ({ ...p, rede: REDES[p.api].nome }));
const imagem = (empresaId, id) => { const l = db().prepare('SELECT imagem FROM central_apis_publicacoes WHERE id = ? AND empresa_id = ?').get(String(id), Number(empresaId)); if (!l?.imagem) throw erro('Imagem não encontrada.', 404); return l.imagem; };
/** Cada sistema só vê o próprio pedido. */
function situacao(empresaId, sistemaId, id) {
  const l = db().prepare(`SELECT ${CAMPOS} FROM central_apis_publicacoes WHERE id = ? AND empresa_id = ? AND sistema_id IS ?`).get(String(id), Number(empresaId), sistemaId);
  if (!l) throw erro('Pedido não encontrado.');
  return { pedido: l.id, rede: REDES[l.api].nome, estado: l.estado, endereco: l.endereco, motivo: l.motivo, criado_em: l.criado_em, decidido_em: l.decidido_em };
}

// Só um clique ganha: a troca de estado é a trava.
function _decidir(empresaId, id, estado, usuario) {
  const r = db().prepare("UPDATE central_apis_publicacoes SET estado=?, decidido_em=?, decidido_por=? WHERE id=? AND empresa_id=? AND estado='aguardando'").run(estado, agora(), usuario, String(id), Number(empresaId));
  if (!r.changes) throw erro('Este pedido não está mais aguardando. Atualize a tela.', 409);
}
const recusar = (empresaId, id, usuario) => { _decidir(empresaId, id, 'recusado', usuario); db().prepare('UPDATE central_apis_publicacoes SET imagem=NULL WHERE id=?').run(String(id)); };
const redes = { publicar: (api, empresaId, dados) => { const s = require('../../../IA Service/backend/services/noticias-social-service'); return api === 'linkedin-post' ? s.publicarNoLinkedin(empresaId, dados) : s.publicarNoInstagram(empresaId, dados); } };
async function aprovar(empresaId, id, usuario, { urlPublica } = {}) {
  _decidir(empresaId, id, 'publicando', usuario);
  const p = db().prepare('SELECT * FROM central_apis_publicacoes WHERE id=?').get(String(id));
  const fim = (estado, endereco, motivo) => db().prepare('UPDATE central_apis_publicacoes SET estado=?, endereco=?, motivo=?, imagem=CASE WHEN ?=\'publicado\' THEN NULL ELSE imagem END WHERE id=?').run(estado, endereco || null, motivo || null, estado, p.id);
  try {
    const r = await redes.publicar(p.api, p.empresa_id, { bufferPng: p.imagem, legenda: p.legenda, titulo: p.titulo, urlPublicaFallback: urlPublica });
    fim('publicado', r.urlPost, null);
  } catch (e) {
    // Sem resposta da rede social não dá para saber se saiu: nunca publica de novo sozinho.
    const duvida = !e.status && (e instanceof TypeError || ['TimeoutError', 'AbortError'].includes(e.name));
    console.error('[Central de APIs] Publicação não concluída:', e.message);
    fim(duvida ? 'duvida' : 'falhou', null, duvida ? 'A rede social não respondeu. Confira nela se a publicação saiu antes de pedir de novo.' : String(e.message).slice(0, 300));
  }
}

module.exports = { REDES, validar, criar, listar, imagem, situacao, recusar, aprovar, redes };
