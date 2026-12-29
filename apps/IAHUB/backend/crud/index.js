const fs   = require('fs');
const { APP_DATA_DIR, appDataFile, ensureAppDataDir } = require('../data-paths');

const usuarios = require('./usuarios-json');
ensureAppDataDir();

function _filePath(arquivo) {
  return appDataFile(`${arquivo}.json`);
}

function _ler(arquivo) {
  const fp = _filePath(arquivo);
  if (arquivo === 'usuarios') return usuarios.ler(fp).lista;
  if (!fs.existsSync(fp)) return [];
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')) || []; }
  catch { return []; }
}

function _editar(arquivo, alterar) {
  if (arquivo === 'usuarios') return usuarios.editar(_filePath(arquivo), alterar);
  const lista = _ler(arquivo);
  const resultado = alterar(lista);
  if (resultado) fs.writeFileSync(_filePath(arquivo), JSON.stringify(lista, null, 2), 'utf8');
  return resultado;
}

function _proximoId(lista) {
  if (!lista.length) return 1;
  return Math.max(...lista.map(i => i.id || 0)) + 1;
}

// ── API pública ──────────────────────────────────────────────────────────────

/**
 * Retorna todos os registros, filtrando por campo=valor quando informado.
 * Assinatura compatível com futura migração para SQL (WHERE clause).
 */
function listar(arquivo, filtros = {}) {
  let dados = _ler(arquivo);
  for (const [campo, valor] of Object.entries(filtros)) {
    dados = dados.filter(item => item[campo] === valor);
  }
  return dados;
}

/** Retorna um registro pelo id numérico, ou null se não encontrar. */
function buscarPorId(arquivo, id) {
  return _ler(arquivo).find(item => item.id === Number(id)) ?? null;
}

/** Retorna o primeiro registro onde campo === valor, ou null. */
function buscarPor(arquivo, campo, valor) {
  return _ler(arquivo).find(item => item[campo] === valor) ?? null;
}

/** Insere novo registro com id automático e criado_em. */
function criar(arquivo, dados) {
  return _editar(arquivo, lista => {
    const novo  = { id: _proximoId(lista), ...dados, criado_em: new Date().toISOString() };
    lista.push(novo);
    return novo;
  });
}

/** Atualiza registro pelo id. Retorna registro atualizado ou null. */
function atualizar(arquivo, id, dados, anterior) {
  return _editar(arquivo, lista => {
    const idx   = lista.findIndex(item => item.id === Number(id));
    if (arquivo === 'usuarios' && anterior !== undefined) {
      const atual = lista[idx] ?? null;
      const diverge = anterior && typeof anterior === 'object' && Object.hasOwn(anterior, '_versao_nome')
        ? !atual || atual.nome !== anterior._versao_nome || (atual.atualizado_em ?? null) !== (anterior._versao_atualizado_em ?? null)
        : JSON.stringify(atual) !== JSON.stringify(anterior);
      if (diverge) throw usuarios.conflito();
    }
    if (idx === -1) return null;
    // Protege campos imutáveis
    const { id: _id, criado_em: _c, ...patch } = dados;
    lista[idx] = { ...lista[idx], ...patch, atualizado_em: new Date().toISOString() };
    return lista[idx];
  });
}

/** Remove registro pelo id. Retorna true se removido, false se não encontrado. */
function excluir(arquivo, id, anterior) {
  return _editar(arquivo, lista => {
    const idx   = lista.findIndex(item => item.id === Number(id));
    if (arquivo === 'usuarios' && anterior !== undefined) {
      const atual = lista[idx] ?? null;
      const diverge = anterior && typeof anterior === 'object' && Object.hasOwn(anterior, '_versao_nome')
        ? !atual || atual.nome !== anterior._versao_nome || (atual.atualizado_em ?? null) !== (anterior._versao_atualizado_em ?? null)
        : JSON.stringify(atual) !== JSON.stringify(anterior);
      if (diverge) throw usuarios.conflito();
    }
    if (idx === -1) return false;
    lista.splice(idx, 1);
    return true;
  });
}

module.exports = { listar, buscarPorId, buscarPor, criar, atualizar, excluir };
