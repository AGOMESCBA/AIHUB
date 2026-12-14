'use strict';

const database = require('../database');
const { normalizarGrupo } = require('../services/noticias-arte-grupos');

const SISTEMAS_VALIDOS = new Set(['TOTVS Protheus', 'SoftExpert Suite', 'Ambos']);
const TEMAS_VALIDOS = new Set(['claro', 'escuro']);
const ESTILOS_VALIDOS = new Set([
  'editorial', 'classico',
  'editorial-evolution', 'digital-forward', 'evolution-roadmap',
  'digital-workspace', 'compliance-alert', 'red-alert-premium',
  'insight-spotlight', 'insight-spotlight-dark',
]);
const MAX_DATA_URI_LEN = 2 * 1024 * 1024; // ~2MB

function validarCorHex(valor) {
  const s = String(valor || '').trim();
  if (!s) return '';
  if (!/^#[0-9a-fA-F]{6}$/.test(s)) {
    throw Object.assign(new Error('Informe cores válidas no formato hexadecimal (#RRGGBB).'), { status: 400 });
  }
  return s;
}

function validarDataUri(valor, nomeCampo) {
  const s = String(valor || '').trim();
  if (!s) return '';
  if (s.length > MAX_DATA_URI_LEN) {
    throw Object.assign(new Error(`${nomeCampo} excede o tamanho máximo permitido (2 MB).`), { status: 400 });
  }
  if (!/^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(s)) {
    throw Object.assign(new Error(`${nomeCampo} deve ser uma imagem PNG, JPG, WebP ou SVG válida.`), { status: 400 });
  }
  return s;
}

function normalizarEntrada(dados) {
  const nome = String(dados?.nome || '').trim().slice(0, 80);
  if (!nome) throw Object.assign(new Error('Informe o nome do modelo de arte.'), { status: 400 });
  const sistema = SISTEMAS_VALIDOS.has(dados?.sistema) ? dados.sistema : 'Ambos';
  const temaBase = TEMAS_VALIDOS.has(dados?.temaBase) ? dados.temaBase : 'claro';
  const estilo = ESTILOS_VALIDOS.has(dados?.estilo) ? dados.estilo : 'editorial';
  // A coluna perfil_post guarda o grupo da arte (chaves antigas são convertidas).
  const perfilPost = normalizarGrupo(dados?.grupo || dados?.perfilPost);
  return {
    nome,
    sistema,
    temaBase,
    estilo,
    perfilPost,
    corFundo: validarCorHex(dados?.corFundo),
    corDestaque: validarCorHex(dados?.corDestaque),
    corTexto: validarCorHex(dados?.corTexto),
    kicker: String(dados?.kicker || '').trim().slice(0, 80),
    ctaTitulo: String(dados?.ctaTitulo || '').trim().slice(0, 80),
    ctaTexto: String(dados?.ctaTexto || '').trim().slice(0, 120),
    logoEmpresaDataUri: validarDataUri(dados?.logoEmpresaDataUri, 'Logo da empresa'),
    logoSistemaDataUri: validarDataUri(dados?.logoSistemaDataUri, 'Logo do sistema'),
    imagemFundoDataUri: validarDataUri(dados?.imagemFundoDataUri, 'Imagem de fundo'),
    ativo: dados?.ativo === false || dados?.ativo === 0 ? 0 : 1,
  };
}

// Modelos antigos: o perfil 'boletim' era o padrão da coluna; se o estilo visual escolhido
// indica outro grupo (ex.: alerta vermelho), o estilo prevalece.
function grupoDoModelo(row) {
  const perfil = String(row.perfil_post || '').trim();
  const pelaEstilo = normalizarGrupo(row.estilo, '');
  if ((!perfil || perfil === 'boletim') && pelaEstilo) return pelaEstilo;
  return normalizarGrupo(perfil || 'boletim');
}

function mapearLinha(row) {
  if (!row) return null;
  return {
    id: row.id,
    nome: row.nome,
    sistema: row.sistema,
    temaBase: row.tema_base,
    estilo: row.estilo || 'editorial',
    perfilPost: row.perfil_post || 'boletim',
    grupo: grupoDoModelo(row),
    corFundo: row.cor_fundo || '',
    corDestaque: row.cor_destaque || '',
    corTexto: row.cor_texto || '',
    kicker: row.kicker || '',
    ctaTitulo: row.cta_titulo || '',
    ctaTexto: row.cta_texto || '',
    logoEmpresaDataUri: row.logo_empresa_data_uri || '',
    logoSistemaDataUri: row.logo_sistema_data_uri || '',
    imagemFundoDataUri: row.imagem_fundo_data_uri || '',
    ativo: row.ativo === 1,
    criadoEm: row.criado_em,
    atualizadoEm: row.atualizado_em,
  };
}

function listar(empresaId, { apenasAtivos = false } = {}) {
  const db = database.getDB();
  const filtro = apenasAtivos ? 'AND ativo = 1' : '';
  const rows = db.prepare(`
    SELECT * FROM noticias_modelos_arte
    WHERE empresa_id = ? ${filtro}
    ORDER BY id DESC
  `).all(empresaId);
  return rows.map(mapearLinha);
}

function obterPorId(empresaId, id) {
  const db = database.getDB();
  const row = db.prepare('SELECT * FROM noticias_modelos_arte WHERE empresa_id = ? AND id = ?').get(empresaId, Number(id));
  return mapearLinha(row);
}

function criar(empresaId, dados) {
  const db = database.getDB();
  const n = normalizarEntrada(dados);
  const agora = new Date().toISOString();
  const info = db.prepare(`
    INSERT INTO noticias_modelos_arte (
      empresa_id, nome, sistema, tema_base, estilo, perfil_post, cor_fundo, cor_destaque, cor_texto,
      kicker, cta_titulo, cta_texto, logo_empresa_data_uri, logo_sistema_data_uri,
      imagem_fundo_data_uri, ativo, criado_em, atualizado_em
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    empresaId, n.nome, n.sistema, n.temaBase, n.estilo, n.perfilPost, n.corFundo, n.corDestaque, n.corTexto,
    n.kicker, n.ctaTitulo, n.ctaTexto, n.logoEmpresaDataUri, n.logoSistemaDataUri,
    n.imagemFundoDataUri, n.ativo, agora, agora
  );
  return obterPorId(empresaId, info.lastInsertRowid);
}

function atualizar(empresaId, id, dados) {
  const db = database.getDB();
  const existente = obterPorId(empresaId, id);
  if (!existente) return null;
  const n = normalizarEntrada(dados);
  const agora = new Date().toISOString();
  db.prepare(`
    UPDATE noticias_modelos_arte
    SET nome = ?, sistema = ?, tema_base = ?, estilo = ?, perfil_post = ?, cor_fundo = ?, cor_destaque = ?, cor_texto = ?,
        kicker = ?, cta_titulo = ?, cta_texto = ?, logo_empresa_data_uri = ?,
        logo_sistema_data_uri = ?, imagem_fundo_data_uri = ?, ativo = ?, atualizado_em = ?
    WHERE empresa_id = ? AND id = ?
  `).run(
    n.nome, n.sistema, n.temaBase, n.estilo, n.perfilPost, n.corFundo, n.corDestaque, n.corTexto,
    n.kicker, n.ctaTitulo, n.ctaTexto, n.logoEmpresaDataUri,
    n.logoSistemaDataUri, n.imagemFundoDataUri, n.ativo, agora,
    empresaId, Number(id)
  );
  return obterPorId(empresaId, id);
}

function excluir(empresaId, id) {
  const db = database.getDB();
  const info = db.prepare('DELETE FROM noticias_modelos_arte WHERE empresa_id = ? AND id = ?').run(empresaId, Number(id));
  return info.changes > 0;
}

module.exports = {
  listar,
  obterPorId,
  criar,
  atualizar,
  excluir,
};
