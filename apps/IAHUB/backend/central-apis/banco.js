'use strict';

// Cadastros da Central de APIs, no banco da IAHub Platform. A definição vale para o IAHub todo; o
// endereço e os segredos são de cada empresa. Segredo cifrado e nunca devolvido para a tela.
const platform = require('../platform-store');
const { _cifrar, _decifrar } = require('../parametros/store');
const lib = require('../../../../packages/integracoes');

const DIAS_CHAMADAS = 90;
let _db = null;
const erro = (mensagem, status = 400) => Object.assign(new Error(mensagem), { status });
const agora = () => new Date().toISOString();

function db() {
  const d = platform.getDB();
  if (_db !== d) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS central_apis (
        id INTEGER PRIMARY KEY AUTOINCREMENT, codigo TEXT NOT NULL UNIQUE, situacao TEXT NOT NULL DEFAULT 'rascunho' CHECK (situacao IN ('rascunho','ativa','inativa')),
        versao INTEGER NOT NULL DEFAULT 1, dados TEXT NOT NULL, criado_em TEXT NOT NULL, criado_por TEXT, atualizado_em TEXT NOT NULL, atualizado_por TEXT);
      CREATE TABLE IF NOT EXISTS central_apis_versoes (
        api_id INTEGER NOT NULL REFERENCES central_apis(id) ON DELETE CASCADE, versao INTEGER NOT NULL, situacao TEXT NOT NULL, dados TEXT NOT NULL, em TEXT NOT NULL, por TEXT,
        PRIMARY KEY (api_id, versao));
      CREATE TABLE IF NOT EXISTS central_apis_conexoes (
        api_id INTEGER NOT NULL REFERENCES central_apis(id) ON DELETE CASCADE, empresa_id INTEGER NOT NULL, base TEXT NOT NULL, segredos TEXT NOT NULL DEFAULT '{}',
        atualizado_em TEXT NOT NULL, atualizado_por TEXT, PRIMARY KEY (api_id, empresa_id));
      CREATE TABLE IF NOT EXISTS central_apis_chamadas (
        id INTEGER PRIMARY KEY AUTOINCREMENT, em TEXT NOT NULL, empresa_id INTEGER NOT NULL, api TEXT NOT NULL, versao INTEGER, origem TEXT NOT NULL, usuario TEXT,
        metodo TEXT, servidor TEXT, status INTEGER, ok INTEGER NOT NULL, indeterminado INTEGER NOT NULL DEFAULT 0, ms INTEGER, motivo TEXT, rotina TEXT, caminho TEXT);
      CREATE TABLE IF NOT EXISTS central_apis_chaves (
        rotina TEXT NOT NULL, empresa_id INTEGER NOT NULL, modo TEXT NOT NULL CHECK (modo IN ('antigo','novo')), em TEXT NOT NULL, por TEXT, PRIMARY KEY (rotina, empresa_id));
      CREATE INDEX IF NOT EXISTS idx_central_chamadas ON central_apis_chamadas (empresa_id, id DESC);`);
    const tem = new Set(d.pragma('table_info(central_apis_chamadas)').map(c => c.name));
    for (const c of ['rotina', 'caminho']) if (!tem.has(c)) d.exec(`ALTER TABLE central_apis_chamadas ADD COLUMN ${c} TEXT`);
    _db = d;
  }
  return d;
}

const texto = (v, max) => String(v ?? '').trim().slice(0, max);

/** Confere a definição inteira, montando uma prévia: o que não monta não é gravado. */
function validar(e) {
  const erros = {};
  const d = {
    nome: texto(e.nome, 120), objetivo: texto(e.objetivo, 1000), fornecedor: texto(e.fornecedor, 80), onde_usar: texto(e.onde_usar, 500),
    metodo: texto(e.metodo, 10).toUpperCase(), caminho: texto(e.caminho, 1000), formato: texto(e.formato, 10) || 'nenhum',
    cabecalhos: (Array.isArray(e.cabecalhos) ? e.cabecalhos : []).map(h => ({ nome: texto(h?.nome, 100), valor: texto(h?.valor, 1000) })).filter(h => h.nome || h.valor).slice(0, 30),
    corpo: String(e.corpo ?? '').slice(0, 200000), exemplo: e.exemplo && typeof e.exemplo === 'object' && !Array.isArray(e.exemplo) ? e.exemplo : {},
    resposta_exemplo: String(e.resposta_exemplo ?? '').slice(0, 50000),
    sucesso: { campo: texto(e.sucesso?.campo, 100), valor: texto(e.sucesso?.valor, 200) }, leitura: e.leitura === true || texto(e.metodo, 10).toUpperCase() === 'GET',
  };
  if (d.nome.length < 3) erros.nome = 'Dê um nome com pelo menos 3 letras.';
  if (d.objetivo.length < 10) erros.objetivo = 'Explique para que serve, em uma frase.';
  if (!d.fornecedor) erros.fornecedor = 'Informe de quem é a API.';
  if (!lib.METODOS.includes(d.metodo)) erros.metodo = 'Escolha o método.';
  if (d.metodo === 'GET' && d.formato !== 'nenhum') d.formato = 'nenhum';
  if (d.metodo === 'DELETE') d.leitura = false;
  for (const h of d.cabecalhos) {
    // Senha digitada direto apareceria na tela e no histórico de versões.
    if (/authorization|token|key|secret|senha|password|cookie|assinatura/i.test(h.nome) && !/\{\{\s*segredo\./.test(h.valor)) erros.cabecalhos = `Em ${h.nome}, use {{segredo.nome}} e cadastre o valor na conexão da empresa.`;
  }
  if (JSON.stringify(d.exemplo).length > 100000) erros.exemplo = 'Exemplo grande demais.';
  if (!Object.keys(erros).length) {
    try {
      const v = lib.variaveis(d);
      const dados = { ...Object.fromEntries(v.dados.map(n => [n, 'x'])), ...Object.fromEntries(v.listas.map(n => [n, []])), ...d.exemplo };
      lib.montar(d, { base: 'https://exemplo.com', dados, segredos: Object.fromEntries(v.segredos.map(n => [n, 'x'])) });
    } catch (err) { erros[/cabecalho/.test(err.codigo) ? 'cabecalhos' : /caminho|endereco/.test(err.codigo) ? 'caminho' : 'corpo'] = err.message; }
  }
  if (Object.keys(erros).length) throw Object.assign(erro('Confira os campos destacados.'), { erros });
  return d;
}

function _publica(l) {
  const d = JSON.parse(l.dados);
  return { ...d, id: l.codigo, cadastrada: true, situacao: l.situacao, versao: l.versao, variaveis: lib.variaveis(d), criado_em: l.criado_em, criado_por: l.criado_por, atualizado_em: l.atualizado_em, atualizado_por: l.atualizado_por };
}
const _linha = (codigo) => {
  const l = db().prepare('SELECT * FROM central_apis WHERE codigo = ?').get(String(codigo || ''));
  if (!l) throw erro('API não encontrada.', 404);
  return l;
};
const listar = () => db().prepare('SELECT * FROM central_apis ORDER BY id').all().map(_publica);
const obter = (codigo) => _publica(_linha(codigo));

function _versao(d, id, versao, situacao, dados, usuario) {
  d.prepare('INSERT INTO central_apis_versoes (api_id, versao, situacao, dados, em, por) VALUES (?,?,?,?,?,?)').run(id, versao, situacao, dados, agora(), usuario);
}

function criar(entrada, usuario) {
  const dados = validar(entrada), d = db(), em = agora();
  const raiz = dados.nome.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'api';
  return d.transaction(() => {
    let codigo = `api-${raiz}`;
    for (let n = 2; d.prepare('SELECT 1 FROM central_apis WHERE codigo = ?').get(codigo); n++) codigo = `api-${raiz}-${n}`;
    const json = JSON.stringify(dados);
    const { lastInsertRowid } = d.prepare('INSERT INTO central_apis (codigo, dados, criado_em, criado_por, atualizado_em, atualizado_por) VALUES (?,?,?,?,?,?)').run(codigo, json, em, usuario, em, usuario);
    _versao(d, lastInsertRowid, 1, 'rascunho', json, usuario);
    return obter(codigo);
  }).immediate();
}

function _mudar(codigo, versao, usuario, muda) {
  const d = db();
  return d.transaction(() => {
    const l = _linha(codigo);
    if (l.versao !== Number(versao)) throw erro('Outra pessoa alterou esta API. Abra de novo antes de salvar.', 409);
    const { dados = l.dados, situacao = l.situacao } = muda(l);
    d.prepare('UPDATE central_apis SET dados=?, situacao=?, versao=versao+1, atualizado_em=?, atualizado_por=? WHERE id=?').run(dados, situacao, agora(), usuario, l.id);
    _versao(d, l.id, l.versao + 1, situacao, dados, usuario);
    return obter(codigo);
  }).immediate();
}
const alterar = (codigo, entrada, usuario) => { const dados = JSON.stringify(validar(entrada)); return _mudar(codigo, entrada.versao, usuario, () => ({ dados })); };
function mudarSituacao(codigo, situacao, versao, usuario) {
  if (!['rascunho', 'ativa', 'inativa'].includes(situacao)) throw erro('Situação inválida.');
  return _mudar(codigo, versao, usuario, () => ({ situacao }));
}
function excluir(codigo) {
  const l = _linha(codigo);
  if (l.situacao !== 'rascunho') throw erro('Só rascunho pode ser excluído. Inative a API para parar o uso.', 409);
  db().transaction(() => {
    for (const t of ['central_apis_versoes', 'central_apis_conexoes']) db().prepare(`DELETE FROM ${t} WHERE api_id = ?`).run(l.id);
    db().prepare('DELETE FROM central_apis WHERE id = ?').run(l.id);
  }).immediate();
}
const versoes = (codigo) => db().prepare('SELECT versao, situacao, em, por FROM central_apis_versoes WHERE api_id = ? ORDER BY versao DESC LIMIT 50').all(_linha(codigo).id);

// ── Conexão de cada empresa ──────────────────────────────────────────────────
const _conexao = (id, empresaId) => db().prepare('SELECT * FROM central_apis_conexoes WHERE api_id = ? AND empresa_id = ?').get(id, Number(empresaId));
function conexaoParaTela(codigo, empresaId) {
  const l = _linha(codigo), c = _conexao(l.id, empresaId), guardados = c ? JSON.parse(c.segredos) : {};
  return { base: c?.base || '', atualizado_em: c?.atualizado_em || null, atualizado_por: c?.atualizado_por || null, segredos: lib.variaveis(JSON.parse(l.dados)).segredos.map(nome => ({ nome, definido: !!guardados[nome] })) };
}
function salvarConexao(codigo, empresaId, { base, segredos = {} }, usuario) {
  const l = _linha(codigo), url = lib.conferirBase(base), nomes = lib.variaveis(JSON.parse(l.dados)).segredos;
  const atual = _conexao(l.id, empresaId);
  // Mudou o servidor: os segredos do anterior não podem seguir para o novo.
  const guardados = atual && new URL(atual.base).origin === url.origin ? JSON.parse(atual.segredos) : {};
  for (const n of nomes) {
    const v = String(segredos[n] ?? '').trim();
    if (!v) continue;
    if (!(process.env.IAHUB_PLATFORM_CRYPTO_KEY || process.env.SVC_DATA_CRYPTO_KEY || process.env.SESSION_SECRET)) throw erro('Este servidor não tem chave de criptografia configurada. O segredo não foi gravado.', 503);
    if (v.length > 8000 || /[\r\n\0]/.test(v)) throw erro(`O segredo ${n} tem um formato inválido.`);
    guardados[n] = _cifrar(v);
  }
  for (const n of Object.keys(guardados)) if (!nomes.includes(n)) delete guardados[n];
  db().prepare(`INSERT INTO central_apis_conexoes (api_id, empresa_id, base, segredos, atualizado_em, atualizado_por) VALUES (?,?,?,?,?,?)
    ON CONFLICT (api_id, empresa_id) DO UPDATE SET base=excluded.base, segredos=excluded.segredos, atualizado_em=excluded.atualizado_em, atualizado_por=excluded.atualizado_por`)
    .run(l.id, Number(empresaId), url.href.replace(/\/+$/, ''), JSON.stringify(guardados), agora(), usuario);
  return conexaoParaTela(codigo, empresaId);
}
/** Só para o executor. */
function conexaoParaUso(codigo, empresaId) {
  const c = _conexao(_linha(codigo).id, empresaId);
  if (!c) return null;
  try { return { base: c.base, segredos: Object.fromEntries(Object.entries(JSON.parse(c.segredos)).map(([k, v]) => [k, _decifrar(v)])) }; }
  catch { throw erro('Não foi possível abrir os segredos desta conexão. Cadastre de novo.', 409); }
}

// ── Registro de chamadas: sem corpo, cabeçalho, caminho ou segredo ───────────
function registrarChamada(r) {
  const d = db();
  d.prepare('INSERT INTO central_apis_chamadas (em, empresa_id, api, versao, origem, usuario, metodo, servidor, status, ok, indeterminado, ms, motivo, rotina, caminho) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(agora(), Number(r.empresaId), r.api, r.versao ?? null, r.origem, r.usuario || null, r.metodo ?? null, r.servidor ?? null, r.status ?? null, r.ok ? 1 : 0, r.indeterminado ? 1 : 0, r.ms ?? null, r.motivo || null, r.rotina || null, r.caminho || null);
  d.prepare('DELETE FROM central_apis_chamadas WHERE em < ?').run(new Date(Date.now() - DIAS_CHAMADAS * 86400000).toISOString());
}
const chamadas = (empresaId) => db().prepare('SELECT * FROM central_apis_chamadas WHERE empresa_id IN (?, 0) ORDER BY id DESC LIMIT 500').all(Number(empresaId));
/** Apaga do histórico só o que a empresa enxerga (as dela e as gerais). Devolve quantas saíram. */
function excluirChamadas(empresaId, ids) {
  const lista = Array.isArray(ids) ? [...new Set(ids)] : [];
  if (!lista.length || lista.length > 500 || !lista.every(i => Number.isSafeInteger(i) && i > 0)) throw erro('Selecione de 1 a 500 chamadas.');
  return db().prepare(`DELETE FROM central_apis_chamadas WHERE empresa_id IN (?, 0) AND id IN (${lista.map(() => '?').join(',')})`).run(Number(empresaId), ...lista).changes;
}
/** Último uso real de cada rotina em troca, por empresa: por qual caminho passou e se deu certo. */
const ultimosUsos = () => db().prepare('SELECT rotina, empresa_id, caminho, em, api, ok, indeterminado, motivo FROM central_apis_chamadas WHERE id IN (SELECT MAX(id) FROM central_apis_chamadas WHERE rotina IS NOT NULL GROUP BY rotina, empresa_id)').all();

// ── Chave Antigo/Novo das rotinas em troca (chaves.js lê; aqui a tela lista e grava) ──
const listarChaves = () => db().prepare('SELECT rotina, empresa_id, modo, em, por FROM central_apis_chaves').all();
function mudarChave(rotina, empresaId, modo, usuario) {
  if (!['antigo', 'novo'].includes(modo)) throw erro('Escolha Antigo ou Novo.');
  db().prepare(`INSERT INTO central_apis_chaves (rotina, empresa_id, modo, em, por) VALUES (?,?,?,?,?)
    ON CONFLICT (rotina, empresa_id) DO UPDATE SET modo=excluded.modo, em=excluded.em, por=excluded.por`).run(rotina, empresaId, modo, agora(), usuario);
}

module.exports = { ultimosUsos, listarChaves, mudarChave, validar, listar, obter, criar, alterar, mudarSituacao, excluir, versoes, conexaoParaTela, salvarConexao, conexaoParaUso, registrarChamada, chamadas, excluirChamadas };
