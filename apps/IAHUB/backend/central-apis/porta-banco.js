'use strict';

// Sistemas de fora que usam a porta de entrada: token (só o hash fica no banco), APIs permitidas e
// limites. Cada sistema é de uma empresa.
const crypto = require('node:crypto');
const platform = require('../platform-store');
const limites = require('./limites');
const proprias = require('./proprias');

const MODOS = ['desligado', 'teste', 'ligado'];
const PREFIXO = 'cen_';
const DIAS_CHAVE = 30;
let _db = null;
const erro = (mensagem, status = 400) => Object.assign(new Error(mensagem), { status });
const agora = () => new Date().toISOString();
const hash = (v) => crypto.createHash('sha256').update(v).digest('hex');

function db() {
  const d = platform.getDB();
  if (_db !== d) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS central_apis_config (chave TEXT PRIMARY KEY, valor INTEGER);
      CREATE TABLE IF NOT EXISTS central_apis_sistemas (
        id INTEGER PRIMARY KEY AUTOINCREMENT, nome TEXT NOT NULL, empresa_id INTEGER NOT NULL, modo TEXT NOT NULL DEFAULT 'desligado' CHECK (modo IN ('desligado','teste','ligado')),
        limite_minuto INTEGER, limite_dia INTEGER, token_hash TEXT UNIQUE, token_prefixo TEXT, token_em TEXT, valido_ate TEXT, ultimo_uso_em TEXT,
        criado_em TEXT NOT NULL, criado_por TEXT, atualizado_em TEXT NOT NULL, atualizado_por TEXT);
      CREATE TABLE IF NOT EXISTS central_apis_permissoes (
        sistema_id INTEGER NOT NULL REFERENCES central_apis_sistemas(id) ON DELETE CASCADE, api TEXT NOT NULL, fixos TEXT NOT NULL DEFAULT '{}', PRIMARY KEY (sistema_id, api));
      CREATE TABLE IF NOT EXISTS central_apis_uso (
        sistema_id INTEGER NOT NULL REFERENCES central_apis_sistemas(id) ON DELETE CASCADE, dia TEXT NOT NULL, total INTEGER NOT NULL, PRIMARY KEY (sistema_id, dia));
      CREATE TABLE IF NOT EXISTS central_apis_repeticao (
        sistema_id INTEGER NOT NULL REFERENCES central_apis_sistemas(id) ON DELETE CASCADE, chave TEXT NOT NULL, impressao TEXT NOT NULL, estado TEXT NOT NULL DEFAULT 'andamento',
        ok INTEGER, status INTEGER, indeterminado INTEGER, em TEXT NOT NULL, PRIMARY KEY (sistema_id, chave));`);
    if (!d.pragma('table_info(central_apis_permissoes)').some(c => c.name === 'permitidos')) d.exec("ALTER TABLE central_apis_permissoes ADD COLUMN permitidos TEXT NOT NULL DEFAULT '{}'");
    if (!d.pragma('table_info(central_apis_sistemas)').some(c => c.name === 'limite_ia_dia')) d.exec('ALTER TABLE central_apis_sistemas ADD COLUMN limite_ia_dia INTEGER');
    if (!d.pragma('table_info(central_apis_uso)').some(c => c.name === 'ia_tokens')) d.exec('ALTER TABLE central_apis_uso ADD COLUMN ia_tokens INTEGER NOT NULL DEFAULT 0');
    _db = d;
  }
  return d;
}

// ── Configuração ─────────────────────────────────────────────────────────────
const ligada = () => db().prepare("SELECT valor FROM central_apis_config WHERE chave = 'porta_ligada'").get()?.valor === 1;
function configurar({ ligada: nova, limites: novos = {} }) {
  if (nova !== undefined && typeof nova !== 'boolean') throw erro('Informe se a porta fica ligada ou desligada.');
  const valores = Object.entries(novos).map(([k, v]) => { if (!Object.hasOwn(limites.LIMITES, k)) throw erro('Limite desconhecido.'); return [k, limites.conferir(k, v)]; });
  if (nova !== undefined) valores.push(['porta_ligada', nova ? 1 : 0]);
  const g = db().prepare('INSERT INTO central_apis_config (chave, valor) VALUES (?,?) ON CONFLICT (chave) DO UPDATE SET valor = excluded.valor');
  db().transaction(() => { for (const v of valores) g.run(...v); }).immediate();
  limites.esquecer();
}

// ── Sistemas ─────────────────────────────────────────────────────────────────
function listar() {
  const p = db().prepare('SELECT api, fixos, permitidos FROM central_apis_permissoes WHERE sistema_id = ? ORDER BY api'), u = db().prepare('SELECT total, ia_tokens FROM central_apis_uso WHERE sistema_id = ? AND dia = ?');
  return db().prepare('SELECT * FROM central_apis_sistemas ORDER BY nome').all().map(({ token_hash, ...s }) => ({ ...s, tem_token: !!token_hash, usadas_hoje: u.get(s.id, diaLocal())?.total || 0, ia_hoje: u.get(s.id, diaLocal())?.ia_tokens || 0, apis: p.all(s.id).map(x => ({ api: x.api, fixos: JSON.parse(x.fixos), permitidos: JSON.parse(x.permitidos) })) }));
}
const obter = (id) => { const s = listar().find(x => x.id === Number(id)); if (!s) throw erro('Sistema não encontrado.', 404); return s; };

function limiteDoSistema(v, max, nome) {
  if (v === null) return null;
  if (!Number.isInteger(v) || v < 1 || v > max) throw erro(`${nome}: informe um número a partir de 1 ou marque Sem limite.`);
  return v;
}
/** `apisValidas`: Map código → existe na Central. */
function salvar(e, usuario, apisValidas) {
  const atual = e.id ? obter(e.id) : null, em = agora();
  const nome = String(e.nome || '').trim().slice(0, 80);
  if (nome.length < 3) throw erro('Dê um nome ao sistema, com pelo menos 3 letras.');
  if (!MODOS.includes(e.modo)) throw erro('Escolha Desligado, Teste ou Ligado.');
  const empresaId = atual ? atual.empresa_id : Number(e.empresa_id); // o token já entregue é desta empresa: não muda
  const minuto = limiteDoSistema(e.limite_minuto, limites.LIMITES.padrao_minuto.max, 'Chamadas por minuto'), dia = limiteDoSistema(e.limite_dia, limites.LIMITES.padrao_dia.max, 'Chamadas por dia'), iaDia = limiteDoSistema(e.limite_ia_dia ?? null, limites.LIMITES.padrao_ia_dia.max, 'Tokens de IA por dia');
  const validoAte = e.valido_ate ? String(e.valido_ate) : null;
  if (validoAte && (!/^\d{4}-\d{2}-\d{2}$/.test(validoAte) || Number.isNaN(Date.parse(validoAte)))) throw erro('Validade inválida.');
  const apis = Array.isArray(e.apis) ? e.apis : [], vistas = new Set();
  for (const a of apis) {
    if (!apisValidas.has(a?.api) || vistas.has(a.api)) throw erro('Lista de APIs inválida. Recarregue a tela.');
    vistas.add(a.api);
    if (!a.fixos || typeof a.fixos !== 'object' || Array.isArray(a.fixos) || JSON.stringify(a.fixos).length > 5000) throw erro('Os valores fixos precisam ser um objeto JSON.');
    a.permitidos = proprias.conferirListas(a.api, a.permitidos);
  }
  // API que gasta dinheiro nunca fica sem teto.
  if (apis.some(a => proprias.custo(a.api)) && dia === null) throw erro('Há API com custo marcada. Defina o limite de chamadas por dia.');
  if (apis.some(a => proprias.custo(a.api) === 'tokens') && iaDia === null) throw erro('Há API de inteligência artificial marcada. Defina o limite de tokens de IA por dia.');
  return db().transaction(() => {
    let id = atual?.id;
    if (id) db().prepare('UPDATE central_apis_sistemas SET nome=?, modo=?, limite_minuto=?, limite_dia=?, limite_ia_dia=?, valido_ate=?, atualizado_em=?, atualizado_por=? WHERE id=?').run(nome, e.modo, minuto, dia, iaDia, validoAte, em, usuario, id);
    else id = db().prepare('INSERT INTO central_apis_sistemas (nome, empresa_id, modo, limite_minuto, limite_dia, limite_ia_dia, valido_ate, criado_em, criado_por, atualizado_em, atualizado_por) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(nome, empresaId, e.modo, minuto, dia, iaDia, validoAte, em, usuario, em, usuario).lastInsertRowid;
    db().prepare('DELETE FROM central_apis_permissoes WHERE sistema_id = ?').run(id);
    for (const a of apis) db().prepare('INSERT INTO central_apis_permissoes (sistema_id, api, fixos, permitidos) VALUES (?,?,?,?)').run(id, a.api, JSON.stringify(a.fixos), JSON.stringify(a.permitidos));
    return obter(id);
  }).immediate();
}
/** Gera ou troca o token. O anterior para na hora. Só aqui o token completo aparece. */
function gerarToken(id, usuario) {
  obter(id);
  const token = PREFIXO + crypto.randomBytes(32).toString('base64url');
  db().prepare('UPDATE central_apis_sistemas SET token_hash=?, token_prefixo=?, token_em=?, atualizado_em=?, atualizado_por=? WHERE id=?').run(hash(token), token.slice(0, 10), agora(), agora(), usuario, Number(id));
  return token;
}
function cancelarToken(id, usuario) {
  obter(id);
  db().prepare('UPDATE central_apis_sistemas SET token_hash=NULL, token_prefixo=NULL, token_em=NULL, atualizado_em=?, atualizado_por=? WHERE id=?').run(agora(), usuario, Number(id));
}
function excluir(id) {
  if (obter(id).modo !== 'desligado') throw erro('Desligue o sistema antes de excluir.', 409);
  db().transaction(() => {
    for (const t of ['permissoes', 'uso', 'repeticao']) db().prepare(`DELETE FROM central_apis_${t} WHERE sistema_id = ?`).run(Number(id));
    db().prepare('DELETE FROM central_apis_sistemas WHERE id = ?').run(Number(id));
  }).immediate();
}

// ── Uso pela porta ───────────────────────────────────────────────────────────
function porToken(token) {
  if (!String(token || '').startsWith(PREFIXO)) return null;
  const s = db().prepare('SELECT * FROM central_apis_sistemas WHERE token_hash = ?').get(hash(token));
  if (s) delete s.token_hash;
  return s || null;
}
const permissao = (sistemaId, api) => { const p = db().prepare('SELECT fixos, permitidos FROM central_apis_permissoes WHERE sistema_id = ? AND api = ?').get(sistemaId, api); return p ? { fixos: JSON.parse(p.fixos), permitidos: JSON.parse(p.permitidos) } : null; };
const marcarUso = (id) => db().prepare('UPDATE central_apis_sistemas SET ultimo_uso_em = ? WHERE id = ?').run(agora(), id);
// O dia vira à meia-noite do servidor.
const diaLocal = () => new Date().toLocaleDateString('sv-SE');
/** Conta a chamada do dia. false = passou do limite (e não conta). */
function contarDia(s) {
  return db().transaction(() => {
    const dia = diaLocal(), total = db().prepare('SELECT total FROM central_apis_uso WHERE sistema_id = ? AND dia = ?').get(s.id, dia)?.total || 0;
    if (s.limite_dia !== null && total >= s.limite_dia) return false;
    db().prepare('INSERT INTO central_apis_uso (sistema_id, dia, total) VALUES (?,?,1) ON CONFLICT (sistema_id, dia) DO UPDATE SET total = total + 1').run(s.id, dia);
    if (!total) db().prepare('DELETE FROM central_apis_uso WHERE dia < ?').run(new Date(Date.now() - 90 * 86400000).toLocaleDateString('sv-SE'));
    return true;
  }).immediate();
}
/** Separa os tokens de IA antes da chamada. null = passaria do limite do dia. */
function reservarIa(s, tokens) {
  return db().transaction(() => {
    const dia = diaLocal(), usados = db().prepare('SELECT ia_tokens FROM central_apis_uso WHERE sistema_id = ? AND dia = ?').get(s.id, dia)?.ia_tokens || 0;
    if (s.limite_ia_dia === null || usados + tokens > s.limite_ia_dia) return null;
    db().prepare('INSERT INTO central_apis_uso (sistema_id, dia, total, ia_tokens) VALUES (?,?,0,?) ON CONFLICT (sistema_id, dia) DO UPDATE SET ia_tokens = ia_tokens + excluded.ia_tokens').run(s.id, dia, tokens);
    return { sistema: s.id, dia, tokens };
  }).immediate();
}
const acertarIa = (r, real) => db().prepare('UPDATE central_apis_uso SET ia_tokens = MAX(0, ia_tokens + ?) WHERE sistema_id = ? AND dia = ?').run(real - r.tokens, r.sistema, r.dia);
/** Reserva a chave de repetição. Devolve o registro anterior, se a chave já foi usada. */
function reservar(sistemaId, chave, pedido) {
  const impressao = hash(pedido);
  return db().transaction(() => {
    db().prepare('DELETE FROM central_apis_repeticao WHERE em < ?').run(new Date(Date.now() - DIAS_CHAVE * 86400000).toISOString());
    const r = db().prepare('SELECT * FROM central_apis_repeticao WHERE sistema_id = ? AND chave = ?').get(sistemaId, chave);
    if (r) return { ...r, mesmo: r.impressao === impressao };
    db().prepare('INSERT INTO central_apis_repeticao (sistema_id, chave, impressao, em) VALUES (?,?,?,?)').run(sistemaId, chave, impressao, agora());
    return null;
  }).immediate();
}
const concluir = (sistemaId, chave, r) => db().prepare("UPDATE central_apis_repeticao SET estado='fim', ok=?, status=?, indeterminado=? WHERE sistema_id=? AND chave=?").run(r.ok ? 1 : 0, r.status, r.indeterminado ? 1 : 0, sistemaId, chave);
const liberar = (sistemaId, chave) => db().prepare('DELETE FROM central_apis_repeticao WHERE sistema_id = ? AND chave = ?').run(sistemaId, chave);

module.exports = { ligada, configurar, listar, obter, salvar, gerarToken, cancelarToken, excluir, porToken, permissao, marcarUso, contarDia, reservarIa, acertarIa, reservar, concluir, liberar };
