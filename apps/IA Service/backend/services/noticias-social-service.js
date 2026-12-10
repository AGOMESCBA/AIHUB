'use strict';

const crypto = require('crypto');
const redesRepo = require('../repositories/noticias-redes-repository');

const MIDIAS_TEMPORARIAS = new Map();
const TTL_MIDIA_MS = 10 * 60 * 1000;
const LINKEDIN_VERSION = '202501';

function registrarMidiaTemporaria(bufferPng) {
  const token = crypto.randomBytes(24).toString('hex');
  const timer = setTimeout(() => MIDIAS_TEMPORARIAS.delete(token), TTL_MIDIA_MS);
  if (typeof timer.unref === 'function') timer.unref();
  MIDIAS_TEMPORARIAS.set(token, { buffer: bufferPng, timer });
  return token;
}

function obterMidiaTemporaria(token) {
  if (!/^[a-f0-9]{48}$/.test(String(token || ''))) return null;
  return MIDIAS_TEMPORARIAS.get(token)?.buffer || null;
}

function removerMidiaTemporaria(token) {
  const item = MIDIAS_TEMPORARIAS.get(token);
  if (item?.timer) clearTimeout(item.timer);
  MIDIAS_TEMPORARIAS.delete(token);
}

async function testarInstagram(empresaId) {
  const cfg = redesRepo.obterConfigBruta(empresaId);
  const igId = cfg?.instagram_business_id;
  const token = cfg?.instagram_access_token;
  if (!igId || !token) {
    throw Object.assign(new Error('Preencha e salve o ID da Conta Comercial e o Token de Acesso do Instagram antes de testar.'), { status: 400 });
  }
  const url = `https://graph.facebook.com/v21.0/${encodeURIComponent(igId)}?fields=id,username,name&access_token=${encodeURIComponent(token)}`;
  const resp = await fetch(url);
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok || json.error) {
    throw Object.assign(new Error(json.error?.message || `Falha na Meta Graph API (HTTP ${resp.status}).`), { status: 400 });
  }
  if (json.username) {
    redesRepo.salvarConfigInstagram(empresaId, { instagramUsername: json.username });
  }
  return { ok: true, id: json.id, username: json.username || '', name: json.name || '' };
}

async function publicarNoInstagram(empresaId, { bufferPng, legenda, urlPublicaFallback }) {
  const cfg = redesRepo.obterConfigBruta(empresaId);
  const igId = cfg?.instagram_business_id;
  const token = cfg?.instagram_access_token;
  const urlBase = (cfg?.url_publica_base || urlPublicaFallback || '').replace(/\/+$/, '');

  if (!igId || !token) {
    throw Object.assign(new Error('Instagram não configurado na aba Redes Sociais.'), { status: 400 });
  }
  if (!/^https:\/\/[^/\s]+/i.test(urlBase)) {
    throw Object.assign(new Error('Configure a URL Pública Base (HTTPS) do IAHub para publicar no Instagram.'), { status: 400 });
  }

  const midiaToken = registrarMidiaTemporaria(bufferPng);
  const imageUrl = `${urlBase}/api/ia-service/noticias/midia-publica/${midiaToken}.png`;

  try {
    const createResp = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igId)}/media`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        image_url: imageUrl,
        caption: legenda,
        access_token: token,
      }),
    });
    const createJson = await createResp.json().catch(() => ({}));
    if (!createResp.ok || !createJson.id) {
      throw new Error(createJson.error?.message || `Erro ao criar mídia no Instagram (HTTP ${createResp.status}).`);
    }

    const pubResp = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(igId)}/media_publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        creation_id: createJson.id,
        access_token: token,
      }),
    });
    const pubJson = await pubResp.json().catch(() => ({}));
    if (!pubResp.ok || !pubJson.id) {
      throw new Error(pubJson.error?.message || `Erro ao publicar mídia no Instagram (HTTP ${pubResp.status}).`);
    }

    return { postId: String(pubJson.id), urlPost: '' };
  } finally {
    removerMidiaTemporaria(midiaToken);
  }
}

function gerarUrlAutorizacaoLinkedin(empresaId, redirectUri, state) {
  const cfg = redesRepo.obterConfigBruta(empresaId);
  if (!cfg?.linkedin_client_id) {
    throw Object.assign(new Error('Salve o Client ID e o Client Secret do LinkedIn antes de autorizar.'), { status: 400 });
  }
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: cfg.linkedin_client_id,
    redirect_uri: redirectUri,
    state,
    scope: 'w_organization_social r_organization_social rw_organization_admin w_member_social',
  });
  return `https://www.linkedin.com/oauth/v2/authorization?${params.toString()}`;
}

async function trocarCodigoLinkedin(empresaId, code, redirectUri) {
  const cfg = redesRepo.obterConfigBruta(empresaId);
  if (!cfg?.linkedin_client_id || !cfg?.linkedin_client_secret) {
    throw Object.assign(new Error('Client ID ou Client Secret do LinkedIn não configurado.'), { status: 400 });
  }
  const resp = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: cfg.linkedin_client_id,
      client_secret: cfg.linkedin_client_secret,
    }),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok || !json.access_token) {
    throw new Error(json.error_description || json.error || `Falha no OAuth do LinkedIn (HTTP ${resp.status}).`);
  }
  const expiraEm = json.expires_in ? new Date(Date.now() + Number(json.expires_in) * 1000).toISOString() : '';
  redesRepo.salvarTokensLinkedin(empresaId, {
    accessToken: json.access_token,
    refreshToken: json.refresh_token || '',
    expiraEm,
  });
  return { ok: true, expiraEm };
}

async function publicarNoLinkedin(empresaId, { bufferPng, legenda, titulo }) {
  const cfg = redesRepo.obterConfigBruta(empresaId);
  const accessToken = cfg?.linkedin_access_token;
  const authorUrn = cfg?.linkedin_organization_urn;
  if (!accessToken || !authorUrn) {
    throw Object.assign(new Error('LinkedIn não autorizado ou URN da página não informada na aba Redes Sociais.'), { status: 400 });
  }

  const headersBase = {
    Authorization: `Bearer ${accessToken}`,
    'LinkedIn-Version': LINKEDIN_VERSION,
    'X-Restli-Protocol-Version': '2.0.0',
  };

  const initResp = await fetch('https://api.linkedin.com/rest/images?action=initializeUpload', {
    method: 'POST',
    headers: { ...headersBase, 'Content-Type': 'application/json' },
    body: JSON.stringify({ initializeUploadRequest: { owner: authorUrn } }),
  });
  const initJson = await initResp.json().catch(() => ({}));
  const uploadUrl = initJson?.value?.uploadUrl;
  const imageUrn = initJson?.value?.image;
  if (!initResp.ok || !uploadUrl || !imageUrn) {
    throw new Error(initJson.message || `Erro ao iniciar upload de imagem no LinkedIn (HTTP ${initResp.status}).`);
  }

  const putResp = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': 'image/png' },
    body: bufferPng,
  });
  if (!putResp.ok) {
    throw new Error(`Falha ao enviar imagem para o LinkedIn (HTTP ${putResp.status}).`);
  }

  const postResp = await fetch('https://api.linkedin.com/rest/posts', {
    method: 'POST',
    headers: { ...headersBase, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      author: authorUrn,
      commentary: legenda,
      visibility: 'PUBLIC',
      distribution: {
        feedDistribution: 'MAIN_FEED',
        targetEntities: [],
        thirdPartyDistributionChannels: [],
      },
      content: {
        media: {
          title: String(titulo || 'Atualização técnica').slice(0, 200),
          id: imageUrn,
        },
      },
      lifecycleState: 'PUBLISHED',
      isReshareDisabledByAuthor: false,
    }),
  });

  if (!postResp.ok) {
    const errJson = await postResp.json().catch(() => ({}));
    throw new Error(errJson.message || `Erro ao criar post no LinkedIn (HTTP ${postResp.status}).`);
  }

  const postId = postResp.headers.get('x-restli-id') || '';
  const urlPost = postId ? `https://www.linkedin.com/feed/update/${encodeURIComponent(postId)}` : '';
  return { postId, urlPost };
}

module.exports = {
  registrarMidiaTemporaria,
  obterMidiaTemporaria,
  removerMidiaTemporaria,
  testarInstagram,
  publicarNoInstagram,
  gerarUrlAutorizacaoLinkedin,
  trocarCodigoLinkedin,
  publicarNoLinkedin,
};
