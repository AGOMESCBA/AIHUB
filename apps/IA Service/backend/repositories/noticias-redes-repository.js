'use strict';

const database = require('../database');
const { normalizarConteudoArte } = require('../services/noticias-arte-grupos');

function mascararSegredo(valor) {
  const s = String(valor || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '••••••••';
  return `${s.slice(0, 4)}••••••••${s.slice(-4)}`;
}

function ehMascarado(valor) {
  return typeof valor === 'string' && valor.includes('••••');
}

function obterConfigBruta(empresaId) {
  const db = database.getDB();
  return db.prepare('SELECT * FROM noticias_redes_config WHERE empresa_id = ?').get(empresaId) || null;
}

function obterConfigPublica(empresaId) {
  const row = obterConfigBruta(empresaId);
  const igToken = row?.instagram_access_token || '';
  const liSecret = row?.linkedin_client_secret || '';
  const liToken = row?.linkedin_access_token || '';
  return {
    instagramBusinessId: row?.instagram_business_id || '',
    instagramUsername: row?.instagram_username || '',
    instagramTokenMascarado: mascararSegredo(igToken),
    temInstagramToken: Boolean(igToken),
    urlPublicaBase: row?.url_publica_base || '',
    linkedinClientId: row?.linkedin_client_id || '',
    linkedinSecretMascarado: mascararSegredo(liSecret),
    temLinkedinSecret: Boolean(liSecret),
    linkedinOrganizationUrn: row?.linkedin_organization_urn || '',
    linkedinNomePagina: row?.linkedin_nome_pagina || '',
    temLinkedinToken: Boolean(liToken),
    linkedinTokenExpiraEm: row?.linkedin_token_expira_em || '',
    atualizadoEm: row?.atualizado_em || null,
  };
}

function salvarConfigInstagram(empresaId, dados) {
  const db = database.getDB();
  const atual = obterConfigBruta(empresaId);
  const agora = new Date().toISOString();
  const tokenNovo = String(dados?.instagramAccessToken || '').trim();
  const tokenFinal = !tokenNovo || ehMascarado(tokenNovo)
    ? (atual?.instagram_access_token || '')
    : tokenNovo;

  const businessId = String(dados?.instagramBusinessId ?? atual?.instagram_business_id ?? '').trim();
  const username = String(dados?.instagramUsername ?? atual?.instagram_username ?? '').trim().replace(/^@+/, '');
  const urlBase = String(dados?.urlPublicaBase ?? atual?.url_publica_base ?? '').trim().replace(/\/+$/, '');

  if (urlBase && !/^https:\/\/[^/\s]+/i.test(urlBase)) {
    throw Object.assign(new Error('A URL pública base deve começar com https:// (ex.: https://iahub.j2aconsultoria.com.br).'), { status: 400 });
  }

  db.prepare(`
    INSERT INTO noticias_redes_config (
      empresa_id, instagram_business_id, instagram_access_token, instagram_username, url_publica_base, atualizado_em
    ) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(empresa_id) DO UPDATE SET
      instagram_business_id = excluded.instagram_business_id,
      instagram_access_token = excluded.instagram_access_token,
      instagram_username = excluded.instagram_username,
      url_publica_base = excluded.url_publica_base,
      atualizado_em = excluded.atualizado_em
  `).run(empresaId, businessId, tokenFinal, username, urlBase, agora);

  return obterConfigPublica(empresaId);
}

function salvarConfigLinkedin(empresaId, dados) {
  const db = database.getDB();
  const atual = obterConfigBruta(empresaId);
  const agora = new Date().toISOString();
  const secretNovo = String(dados?.linkedinClientSecret || '').trim();
  const secretFinal = !secretNovo || ehMascarado(secretNovo)
    ? (atual?.linkedin_client_secret || '')
    : secretNovo;

  const clientId = String(dados?.linkedinClientId ?? atual?.linkedin_client_id ?? '').trim();
  const orgUrn = String(dados?.linkedinOrganizationUrn ?? atual?.linkedin_organization_urn ?? '').trim();
  const nomePagina = String(dados?.linkedinNomePagina ?? atual?.linkedin_nome_pagina ?? '').trim();

  if (orgUrn && !/^urn:li:(organization|person):[A-Za-z0-9_-]+$/.test(orgUrn)) {
    throw Object.assign(new Error('URN inválida. Use o formato urn:li:organization:12345678.'), { status: 400 });
  }

  db.prepare(`
    INSERT INTO noticias_redes_config (
      empresa_id, linkedin_client_id, linkedin_client_secret, linkedin_organization_urn, linkedin_nome_pagina, atualizado_em
    ) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(empresa_id) DO UPDATE SET
      linkedin_client_id = excluded.linkedin_client_id,
      linkedin_client_secret = excluded.linkedin_client_secret,
      linkedin_organization_urn = excluded.linkedin_organization_urn,
      linkedin_nome_pagina = excluded.linkedin_nome_pagina,
      atualizado_em = excluded.atualizado_em
  `).run(empresaId, clientId, secretFinal, orgUrn, nomePagina, agora);

  return obterConfigPublica(empresaId);
}

function salvarTokensLinkedin(empresaId, { accessToken, refreshToken, expiraEm }) {
  const db = database.getDB();
  const agora = new Date().toISOString();
  db.prepare(`
    INSERT INTO noticias_redes_config (
      empresa_id, linkedin_access_token, linkedin_refresh_token, linkedin_token_expira_em, atualizado_em
    ) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(empresa_id) DO UPDATE SET
      linkedin_access_token = excluded.linkedin_access_token,
      linkedin_refresh_token = COALESCE(NULLIF(excluded.linkedin_refresh_token, ''), noticias_redes_config.linkedin_refresh_token),
      linkedin_token_expira_em = excluded.linkedin_token_expira_em,
      atualizado_em = excluded.atualizado_em
  `).run(empresaId, accessToken || '', refreshToken || '', expiraEm || '', agora);
}

function registrarPublicacao(empresaId, item) {
  const db = database.getDB();
  const agora = new Date().toISOString();
  const info = db.prepare(`
    INSERT INTO noticias_publicacoes_sociais (
      empresa_id, registro_id, sistema, titulo, tema, rede, situacao, post_id_externo, url_post, erro, usuario_nome, criado_em
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    empresaId,
    Number(item.registroId),
    String(item.sistema || ''),
    String(item.titulo || '').slice(0, 300),
    String(item.tema || 'claro'),
    String(item.rede || ''),
    String(item.situacao || 'publicado'),
    String(item.postIdExterno || ''),
    String(item.urlPost || ''),
    String(item.erro || '').slice(0, 500),
    String(item.usuarioNome || ''),
    agora
  );
  return { id: info.lastInsertRowid, criadoEm: agora };
}

function listarPublicacoes(empresaId, limite = 50) {
  const db = database.getDB();
  return db.prepare(`
    SELECT id, registro_id, sistema, titulo, tema, rede, situacao, post_id_externo, url_post, erro, usuario_nome, criado_em
    FROM noticias_publicacoes_sociais
    WHERE empresa_id = ?
    ORDER BY id DESC
    LIMIT ?
  `).all(empresaId, Math.min(Number(limite) || 50, 200));
}

function mapearRedesPorRegistro(empresaId) {
  const db = database.getDB();
  const rows = db.prepare(`
    SELECT registro_id, rede
    FROM noticias_publicacoes_sociais
    WHERE empresa_id = ? AND situacao = 'publicado'
    ORDER BY id DESC
  `).all(empresaId);
  const mapa = {};
  for (const r of rows) {
    if (!mapa[r.registro_id]) mapa[r.registro_id] = [];
    if (!mapa[r.registro_id].includes(r.rede)) mapa[r.registro_id].push(r.rede);
  }
  return mapa;
}

function obterRascunho(empresaId, registroId) {
  const db = database.getDB();
  const row = db.prepare(`
    SELECT registro_id, tema, modelo_id, titulo, resumo, legenda, conteudo_arte, atualizado_em
    FROM noticias_rascunhos_sociais
    WHERE empresa_id = ? AND registro_id = ?
  `).get(empresaId, Number(registroId));
  if (!row) return null;
  let conteudoArte = null;
  if (row.conteudo_arte) {
    try { conteudoArte = normalizarConteudoArte(JSON.parse(row.conteudo_arte)); } catch (_) { conteudoArte = null; }
  }
  const { conteudo_arte: _bruto, ...resto } = row;
  return { ...resto, conteudoArte };
}

function salvarRascunho(empresaId, registroId, dados) {
  const db = database.getDB();
  const agora = new Date().toISOString();
  const tema = dados?.tema === 'escuro' ? 'escuro' : 'claro';
  const modeloId = dados?.modeloId ? Number(dados.modeloId) : null;
  const titulo = String(dados?.titulo || '').slice(0, 300);
  const resumo = String(dados?.resumo || '').slice(0, 1000);
  const legenda = String(dados?.legenda || '').slice(0, 5000);
  // Conteúdo da arte: se não vier na chamada, mantém o que já estava salvo.
  const conteudo = normalizarConteudoArte(dados?.conteudoArte);
  const conteudoJson = conteudo ? JSON.stringify(conteudo) : null;
  db.prepare(`
    INSERT INTO noticias_rascunhos_sociais (
      empresa_id, registro_id, tema, modelo_id, titulo, resumo, legenda, conteudo_arte, atualizado_em
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(empresa_id, registro_id) DO UPDATE SET
      tema = excluded.tema,
      modelo_id = excluded.modelo_id,
      titulo = excluded.titulo,
      resumo = excluded.resumo,
      legenda = excluded.legenda,
      conteudo_arte = COALESCE(excluded.conteudo_arte, noticias_rascunhos_sociais.conteudo_arte),
      atualizado_em = excluded.atualizado_em
  `).run(empresaId, Number(registroId), tema, modeloId, titulo, resumo, legenda, conteudoJson, agora);
  return obterRascunho(empresaId, registroId);
}

module.exports = {
  obterConfigBruta,
  obterConfigPublica,
  salvarConfigInstagram,
  salvarConfigLinkedin,
  salvarTokensLinkedin,
  registrarPublicacao,
  listarPublicacoes,
  mapearRedesPorRegistro,
  obterRascunho,
  salvarRascunho,
};
