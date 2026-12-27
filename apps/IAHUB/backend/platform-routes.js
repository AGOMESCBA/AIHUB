const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const { ensurePlatformSchema } = require('./platform-schema');
const { importarNumerosJ2A } = require('./platform-import-ia-command');

const DB_PATH = path.join(__dirname, '..', 'data', 'iahub-platform.db');
const PREFIX = 'iahub-aes-gcm:';
const PROVIDERS = ['groq', 'openai', 'gemini', 'deepseek', 'claude'];
// Este cadastro atende ao IA Service. Outros aplicativos mantêm seus cadastros.
const MODELOS_OPENAI_IA_SERVICE = new Set(['gpt-5.4-2026-03-05', 'gpt-5.4']);
// Claude como reserva do GPT-5.4 (2026-11-04): só modelos testados com streaming.
// claude-opus-4-8 recusa `temperature`; claude-3-5-sonnet-latest foi descontinuado.
const MODELOS_CLAUDE_IA_SERVICE = new Set(['claude-sonnet-4-6', 'claude-haiku-4-5-20251001']);

let db;

function getDB() {
  if (!db) {
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    ensurePlatformSchema(db);
  }
  return db;
}

function key() {
  return crypto.createHash('sha256')
    .update(process.env.IAHUB_PLATFORM_CRYPTO_KEY || process.env.SVC_DATA_CRYPTO_KEY || process.env.SESSION_SECRET || 'iahub-platform-dev-key')
    .digest();
}

function encrypt(value) {
  if (!value) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const encrypted = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return PREFIX + Buffer.concat([iv, tag, encrypted]).toString('base64');
}

function decrypt(value) {
  if (!value) return '';
  if (!String(value).startsWith(PREFIX)) return String(value);
  const raw = Buffer.from(String(value).slice(PREFIX.length), 'base64');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const encrypted = raw.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

function now() { return new Date().toISOString(); }
function uuid() { return crypto.randomUUID(); }
function empresaId(req) {
  const requested = req.params.empresaId || req.query.empresaId || req.body?.empresaId;
  if (req.session?.role === 'admin' && requested) return Number(requested);
  return Number(req.session?.empresa_id || requested || 0);
}
function requireEmpresa(req, res, next) {
  if (empresaId(req)) return next();
  res.status(400).json({ error: 'Empresa nao definida.' });
}
function hasSecret(row, col) { return !!(row && row[col]); }
function secretValue(row, col, reveal) {
  if (!reveal) return { configurado: hasSecret(row, col), valor: hasSecret(row, col) ? '***' : null };
  return hasSecret(row, col) ? decrypt(row[col]) : '';
}
function parseJson(value, fallback) {
  try { return value ? JSON.parse(value) : fallback; } catch (_) { return fallback; }
}
function normalizePhone(value) {
  return String(value || '').replace(/\D/g, '');
}
// Mesma regra de slug já usada em apps/IA Service/backend/repositories/
// ai-config-repository.js:_normalizarApelido — minúsculas, só [a-z0-9-],
// sem hífen duplicado/nas pontas. Duplicada aqui de propósito: a Platform
// nunca importa módulos do IA Service em runtime (bancos fisicamente
// separados, regra do projeto).
function normalizarApelido(valor) {
  const limpo = String(valor || '').trim().toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return limpo || null;
}
function mapAi(row, reveal = false) {
  if (!row) return {
    empresaId: null,
    provider: 'groq',
    provedorPrimario: 'groq',
    fallbackOrdem: 'groq,deepseek,gemini,claude,openai',
    confiancaMinima: 0.6,
    whisperModel: 'whisper-large-v3',
    historicoTurnos: 5,
    modelos: {
      groq: 'openai/gpt-oss-20b',
      openai: 'gpt-4o-mini',
      gemini: 'gemini-3.5-flash',
      deepseek: 'deepseek-chat',
      claude: 'claude-haiku-4-5-20251001',
    },
    loginExternoApelido: null,
    secrets: {},
    configurado: false,
  };
  return {
    id: row.id,
    empresaId: row.empresa_id,
    provider: row.provider || 'groq',
    provedorPrimario: row.provedor_primario || row.provider || 'groq',
    fallbackOrdem: row.fallback_ordem || 'groq,deepseek,gemini,claude,openai',
    confiancaMinima: row.confianca_minima ?? 0.6,
    whisperModel: row.whisper_model || 'whisper-large-v3',
    historicoTurnos: row.historico_turnos ?? 5,
    modelos: {
      groq: row.groq_modelo || 'openai/gpt-oss-20b',
      openai: row.openai_modelo || 'gpt-4o-mini',
      gemini: row.gemini_modelo || 'gemini-3.5-flash',
      deepseek: row.deepseek_modelo || 'deepseek-chat',
      claude: row.claude_modelo || 'claude-haiku-4-5-20251001',
    },
    secrets: {
      groq_api_key: secretValue(row, 'groq_api_key_enc', reveal),
      openai_api_key: secretValue(row, 'openai_api_key_enc', reveal),
      gemini_api_key: secretValue(row, 'gemini_api_key_enc', reveal),
      deepseek_api_key: secretValue(row, 'deepseek_api_key_enc', reveal),
      claude_api_key: secretValue(row, 'claude_api_key_enc', reveal),
    },
    loginExternoApelido: row.login_externo_apelido || null,
    configurado: true,
  };
}
function getAiRow(eid) {
  return getDB().prepare('SELECT * FROM platform_ai_configs WHERE empresa_id = ?').get(Number(eid));
}
function getAgentRow(eid) {
  return getDB().prepare('SELECT * FROM platform_agent_configs WHERE empresa_id = ?').get(Number(eid));
}
function getSearchRow(eid) {
  return getDB().prepare('SELECT * FROM platform_search_configs WHERE empresa_id = ?').get(Number(eid));
}
// Pesquisa Web é infraestrutura do Motor de Investigação, não um provider de
// IA conversacional — tabela própria (platform_search_configs), mas MESMO
// conceito de "provedor primário + ordem de fallback" já usado na Config de
// IA (ver mapAi acima): um select de primário + presets de fallback na UI.
// Providers válidos: serper, gemini, openai. Gemini/OpenAI não têm campo de
// chave aqui — reaproveitam a credencial já configurada em
// platform_ai_configs para a mesma empresa (resolvido no IA Service).
const SEARCH_PROVIDERS = ['serper', 'gemini', 'openai'];
function mapSearch(row, reveal = false) {
  if (!row) return {
    empresaId: null,
    provedorPrimario: 'serper',
    fallbackOrdem: 'serper,gemini,openai',
    secrets: {},
    configurado: false,
  };
  return {
    id: row.id,
    empresaId: row.empresa_id,
    provedorPrimario: row.provedor_primario || 'serper',
    fallbackOrdem: row.fallback_ordem || 'serper,gemini,openai',
    secrets: {
      serper_api_key: secretValue(row, 'serper_api_key_enc', reveal),
    },
    configurado: !!row.serper_api_key_enc,
    atualizadoEm: row.atualizado_em,
  };
}

module.exports = function registrarPlatformRoutes(app, { requireAuth, requireAdmin, contextoEmpresa }) {
  require('./platform-access-routes').registrarRotas(app, { requireAuth, requireAdmin, getDB, empresaIdDaReq: empresaId, contextoEmpresa });
  app.get('/api/iahub/platform/ai-config', requireAuth, requireEmpresa, (req, res) => {
    res.json(mapAi(getAiRow(empresaId(req))));
  });

  // Revela as 5 chaves de API (Groq/OpenAI/Gemini/DeepSeek/Claude) já
  // salvas em texto puro — mesmo padrão e justificativa do botão "olhinho"
  // do Agente Local (GET /agent-config/reveal abaixo): ação explícita sob
  // clique do admin, nunca incluída no GET normal de status acima (que só
  // indica "configurado: true/false", nunca o valor). Faltava esta rota —
  // os botões de revelar nas abas Groq/OpenAI/Gemini/DeepSeek/Claude não
  // tinham de onde buscar o valor salvo (bug reportado pelo usuário, 2026-10).
  app.get('/api/iahub/platform/ai-config/reveal', requireAuth, requireAdmin, requireEmpresa, (req, res) => {
    const row = getAiRow(empresaId(req));
    const out = {};
    for (const p of PROVIDERS) {
      out[p] = row ? decrypt(row[`${p}_api_key_enc`]) : '';
    }
    res.json(out);
  });

  // O navegador pode preencher o campo com um valor mascarado de outra tela (caso real: chave do LinkedIn, 27/12/2026).
  app.post(['/api/iahub/platform/ai-config', '/api/iahub/platform/ai-config/test', '/api/iahub/platform/search-config', '/api/iahub/platform/search-config/test'], (req, res, next) => {
    const mascarada = Object.entries(req.body || {}).some(([campo, v]) => /api_key$/.test(campo) && /[^\x21-\x7e]/.test(String(v || '').trim()));
    if (!mascarada) return next();
    res.status(400).json({ ok: false, erro: 'O campo da chave tem um valor inválido, talvez preenchido pelo navegador. Apague o campo para manter a chave salva.' });
  });

  app.post('/api/iahub/platform/ai-config', requireAuth, requireAdmin, requireEmpresa, (req, res) => {
    const eid = empresaId(req);
    const atual = getAiRow(eid);
    const body = req.body || {};

    const modeloOpenai = body.openaiModelo !== undefined ? body.openaiModelo : body.openai_modelo;
    if (modeloOpenai !== undefined && !MODELOS_OPENAI_IA_SERVICE.has(modeloOpenai)) {
      return res.status(400).json({ error: 'Selecione GPT-5.4 na configuração do IA Service. Outros modelos precisam ser homologados antes de serem disponibilizados.' });
    }
    const modeloClaude = body.claudeModelo !== undefined ? body.claudeModelo : body.claude_modelo;
    if (modeloClaude !== undefined && !MODELOS_CLAUDE_IA_SERVICE.has(modeloClaude)) {
      return res.status(400).json({ error: 'Selecione claude-sonnet-4-6 ou claude-haiku-4-5 na configuração do IA Service. Outros modelos Claude precisam ser testados antes de serem disponibilizados.' });
    }

    let apelido = atual?.login_externo_apelido ?? null;
    if (body.loginExternoApelido !== undefined) {
      apelido = normalizarApelido(body.loginExternoApelido);
      if (['assets', 'guia'].includes(apelido) && apelido !== atual?.login_externo_apelido) {
        return res.status(400).json({ error: 'Esse apelido é reservado. Escolha outro apelido para o link de acesso.' });
      }
      if (apelido) {
        const emUso = getDB().prepare(`
          SELECT empresa_id FROM platform_ai_configs WHERE login_externo_apelido = ? AND empresa_id != ?
        `).get(apelido, eid);
        if (emUso) return res.status(409).json({ error: `O apelido "${apelido}" já está em uso por outra empresa.` });
      }
    }

    const data = {
      id: atual?.id || uuid(),
      provider: body.provider || body.provedorPrimario || atual?.provider || 'groq',
      modelo: body.modelo || atual?.modelo || body.groqModelo || 'openai/gpt-oss-20b',
      provedor_primario: body.provedorPrimario || body.provedor_primario || atual?.provedor_primario || 'groq',
      fallback_ordem: body.fallbackOrdem || body.fallback_ordem || atual?.fallback_ordem || 'groq,deepseek,gemini,claude,openai',
      confianca_minima: body.confiancaMinima ?? body.confianca_minima ?? atual?.confianca_minima ?? 0.6,
      whisper_model: body.whisperModel || body.whisper_model || atual?.whisper_model || 'whisper-large-v3',
      historico_turnos: body.historicoTurnos ?? body.historico_turnos ?? atual?.historico_turnos ?? 5,
      groq_modelo: body.groqModelo || body.groq_modelo || atual?.groq_modelo || 'openai/gpt-oss-20b',
      openai_modelo: body.openaiModelo || body.openai_modelo || atual?.openai_modelo || 'gpt-4o-mini',
      gemini_modelo: body.geminiModelo || body.gemini_modelo || atual?.gemini_modelo || 'gemini-3.5-flash',
      deepseek_modelo: body.deepseekModelo || body.deepseek_modelo || atual?.deepseek_modelo || 'deepseek-chat',
      claude_modelo: body.claudeModelo || body.claude_modelo || atual?.claude_modelo || 'claude-sonnet-4-6',
      groq_api_key_enc: body.groq_api_key ? encrypt(body.groq_api_key) : atual?.groq_api_key_enc || null,
      openai_api_key_enc: body.openai_api_key ? encrypt(body.openai_api_key) : atual?.openai_api_key_enc || null,
      gemini_api_key_enc: body.gemini_api_key ? encrypt(body.gemini_api_key) : atual?.gemini_api_key_enc || null,
      deepseek_api_key_enc: body.deepseek_api_key ? encrypt(body.deepseek_api_key) : atual?.deepseek_api_key_enc || null,
      claude_api_key_enc: body.claude_api_key ? encrypt(body.claude_api_key) : atual?.claude_api_key_enc || null,
      atualizado_em: now(),
    };
    if (atual) {
      getDB().prepare(`
        UPDATE platform_ai_configs
           SET provider = ?, modelo = ?, provedor_primario = ?, fallback_ordem = ?, confianca_minima = ?,
               whisper_model = ?, historico_turnos = ?, groq_api_key_enc = ?, openai_api_key_enc = ?,
               gemini_api_key_enc = ?, deepseek_api_key_enc = ?, claude_api_key_enc = ?, groq_modelo = ?,
               openai_modelo = ?, gemini_modelo = ?, deepseek_modelo = ?, claude_modelo = ?,
               login_externo_apelido = ?, atualizado_em = ?
         WHERE empresa_id = ?
      `).run(data.provider, data.modelo, data.provedor_primario, data.fallback_ordem, data.confianca_minima,
        data.whisper_model, data.historico_turnos, data.groq_api_key_enc, data.openai_api_key_enc,
        data.gemini_api_key_enc, data.deepseek_api_key_enc, data.claude_api_key_enc, data.groq_modelo,
        data.openai_modelo, data.gemini_modelo, data.deepseek_modelo, data.claude_modelo, apelido, data.atualizado_em, eid);
    } else {
      getDB().prepare(`
        INSERT INTO platform_ai_configs (
          id, empresa_id, provider, modelo, provedor_primario, fallback_ordem, confianca_minima,
          whisper_model, historico_turnos, groq_api_key_enc, openai_api_key_enc, gemini_api_key_enc,
          deepseek_api_key_enc, claude_api_key_enc, groq_modelo, openai_modelo, gemini_modelo,
          deepseek_modelo, claude_modelo, login_externo_apelido, ativo, criado_em, atualizado_em
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `).run(data.id, eid, data.provider, data.modelo, data.provedor_primario, data.fallback_ordem, data.confianca_minima,
        data.whisper_model, data.historico_turnos, data.groq_api_key_enc, data.openai_api_key_enc, data.gemini_api_key_enc,
        data.deepseek_api_key_enc, data.claude_api_key_enc, data.groq_modelo, data.openai_modelo, data.gemini_modelo,
        data.deepseek_modelo, data.claude_modelo, apelido, data.atualizado_em, data.atualizado_em);
    }
    res.json(mapAi(getAiRow(eid)));
  });

  // Teste de conexão genérico — ANTES reaproveitava classificarIntencao do
  // IA Command, pedindo pro provedor classificar uma pergunta financeira
  // dentro das categorias de intenção do Protheus. A chave até funcionava,
  // mas o resultado ("intencao: desconhecido, confianca: 0") confundia o
  // usuário, pois não fazia sentido fora daquele domínio (bug reportado,
  // 2026-10). Agora só valida se a chave responde, com um prompt mínimo —
  // mesmo mecanismo (ai-provider-client.chamarProvedor) já usado pelo
  // próprio teste de conexão do IA Service.
  app.post('/api/iahub/platform/ai-config/test', requireAuth, requireAdmin, requireEmpresa, async (req, res) => {
    const provedor = PROVIDERS.includes(req.body?.provedor) ? req.body.provedor : 'groq';
    if (req.body?.modelo != null && (typeof req.body.modelo !== 'string' || req.body.modelo.length > 150)) {
      return res.status(400).json({ ok: false, erro: 'Informe um nome de modelo válido.' });
    }
    const row = getAiRow(empresaId(req));
    const field = `${provedor}_api_key_enc`;
    const apiKey = String(req.body?.api_key || '').trim() || decrypt(row?.[field]);
    if (!apiKey) return res.status(400).json({ ok: false, erro: 'Informe uma chave ou salve uma chave para este provedor.' });
    try {
      const aiProviderClient = require('../../IA Service/backend/services/ai-provider-client');
      const modelo = req.body?.modelo?.trim() || row?.[`${provedor}_modelo`] || aiProviderClient.PROVIDER_CONFIGS[provedor].model;
      await aiProviderClient.chamarProvedor(provedor, apiKey, 'Você é um assistente de teste.', 'Responda apenas OK.', [], { model: modelo, maxTokens: 10, timeoutMs: 15000 });
      res.json({ ok: true, modelo });
    } catch (err) {
      res.status(500).json({ ok: false, erro: err.message || 'Falha ao testar provedor.' });
    }
  });

  app.get('/api/iahub/platform/search-config', requireAuth, requireEmpresa, (req, res) => {
    res.json(mapSearch(getSearchRow(empresaId(req))));
  });

  // Revela a chave Serper já salva em texto puro — mesmo padrão e
  // justificativa do botão "olhinho" de ai-config/reveal acima: ação
  // explícita sob clique do admin, nunca incluída no GET normal de status.
  app.get('/api/iahub/platform/search-config/reveal', requireAuth, requireAdmin, requireEmpresa, (req, res) => {
    const row = getSearchRow(empresaId(req));
    res.json({ serper: row ? decrypt(row.serper_api_key_enc) : '' });
  });

  app.post('/api/iahub/platform/search-config', requireAuth, requireAdmin, requireEmpresa, (req, res) => {
    const eid = empresaId(req);
    const atual = getSearchRow(eid);
    const body = req.body || {};

    // Mesmo padrão de fallbackOrdem das IAs: salva a string como veio, sem
    // validar nomes aqui — a filtragem defensiva de providers inválidos
    // acontece em runtime, no consumidor (ver _normalizarOrdemPesquisa no
    // IA Service, espelhando ai-provider-client._normalizarOrdem).
    const data = {
      id: atual?.id || uuid(),
      provedor_primario: body.provedorPrimario || body.provedor_primario || atual?.provedor_primario || 'serper',
      fallback_ordem: body.fallbackOrdem || body.fallback_ordem || atual?.fallback_ordem || 'serper,gemini,openai',
      serper_api_key_enc: body.serper_api_key ? encrypt(body.serper_api_key) : atual?.serper_api_key_enc || null,
      atualizado_em: now(),
    };
    if (atual) {
      getDB().prepare(`
        UPDATE platform_search_configs
           SET provedor_primario = ?, fallback_ordem = ?, serper_api_key_enc = ?, atualizado_em = ?
         WHERE empresa_id = ?
      `).run(data.provedor_primario, data.fallback_ordem, data.serper_api_key_enc, data.atualizado_em, eid);
    } else {
      getDB().prepare(`
        INSERT INTO platform_search_configs (
          id, empresa_id, provedor_primario, fallback_ordem, serper_api_key_enc, ativo, criado_em, atualizado_em
        ) VALUES (?, ?, ?, ?, ?, 1, ?, ?)
      `).run(data.id, eid, data.provedor_primario, data.fallback_ordem, data.serper_api_key_enc, data.atualizado_em, data.atualizado_em);
    }
    res.json(mapSearch(getSearchRow(eid)));
  });

  // Teste de conexão do Serper — consulta mínima e real (num: 1) só para
  // validar que a chave autentica e o serviço responde, sem gastar mais
  // créditos do que o necessário. Mesmo mecanismo de chamada HTTP crua já
  // usado pelo IA Service (technical-research-service._buscarSerper),
  // reaproveitado aqui via require lazy dentro do handler — mesma regra já
  // seguida pelo teste de providers de IA acima: a Platform nunca importa
  // módulos do IA Service em runtime fora de uma chamada pontual como esta.
  app.post('/api/iahub/platform/search-config/test', requireAuth, requireAdmin, requireEmpresa, async (req, res) => {
    const row = getSearchRow(empresaId(req));
    const apiKey = String(req.body?.serper_api_key || '').trim() || decrypt(row?.serper_api_key_enc);
    if (!apiKey) return res.status(400).json({ ok: false, erro: 'Informe uma chave ou salve uma chave do Serper.' });
    try {
      const https = require('https');
      const antigo = () => new Promise((resolve, reject) => {
        const payload = JSON.stringify({ q: 'teste de conexao', num: 1 });
        const r = https.request({
          hostname: 'google.serper.dev',
          path: '/search',
          method: 'POST',
          headers: { 'X-API-KEY': apiKey, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
          timeout: 15000,
        }, (resp) => {
          let raw = '';
          resp.on('data', c => { raw += c; });
          resp.on('end', () => {
            if (resp.statusCode >= 400) {
              let msg = `HTTP ${resp.statusCode}`;
              try { msg = JSON.parse(raw)?.message || msg; } catch (_) { /* mantém msg padrão */ }
              return reject(new Error(msg));
            }
            resolve();
          });
        });
        r.on('timeout', () => r.destroy(new Error('Timeout ao conectar ao Serper.')));
        r.on('error', reject);
        r.write(payload);
        r.end();
      });
      // Caminho novo: a mesma consulta pela biblioteca comum, com a chave digitada ou a salva.
      const novo = async () => {
        const lib = require('../../../packages/integracoes'), serper = require('./central-apis/apis-prontas').PRONTAS['busca-serper'];
        const { dados, ...def } = serper.montar({ busca: 'teste de conexao', quantidade: 1 });
        const r = await lib.enviar(lib.montar(def, { base: serper.base, dados, segredos: { chave: apiKey } }), { leitura: true, timeoutMs: 15000 });
        if (r.ok) return;
        let msg = ''; try { msg = JSON.parse(r.corpo)?.message; } catch (_) { /* resposta sem JSON */ }
        throw new Error(msg || (r.status ? `HTTP ${r.status}` : r.motivo));
      };
      await require('./central-apis/chaves').usar({ rotina: 'gestao-teste-serper', empresaId: empresaId(req), api: 'busca-serper' }, { antigo, novo });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ ok: false, erro: err.message || 'Falha ao testar conexão com o Serper.' });
    }
  });

  // Modelos Gemini confirmados com suporte a grounding via google_search
  // (ai.google.dev/gemini-api/docs/generate-content/google-search, auditoria
  // 2026-10) — "disponível" na UI só é afirmado depois de checar isso, nunca
  // só por existir uma chave Gemini cadastrada (pedido explícito do usuário:
  // "somente considerar disponível depois de validar tecnicamente").
  const GEMINI_MODELOS_COM_GOOGLE_SEARCH = /^gemini-(3\.8|3\.7|3\.6|3\.5|3\.1|2\.5|2\.0)/i;
  app.get('/api/iahub/platform/search-config/capabilities', requireAuth, requireEmpresa, (req, res) => {
    const eid = empresaId(req);
    const aiRow = getAiRow(eid);
    const geminiModelo = aiRow?.gemini_modelo || 'gemini-3.5-flash';
    const geminiCredencial = !!aiRow?.gemini_api_key_enc;
    const openaiCredencial = !!aiRow?.openai_api_key_enc;
    res.json({
      gemini: {
        credencial: geminiCredencial,
        modelo: geminiModelo,
        // OpenAI/Web Search usa a Responses API com modelo fixo (gpt-4o-mini),
        // independente do modelo configurado para chat — por isso só depende
        // de credencial, não do modelo salvo.
        disponivel: geminiCredencial && GEMINI_MODELOS_COM_GOOGLE_SEARCH.test(geminiModelo),
      },
      openai: {
        credencial: openaiCredencial,
        disponivel: openaiCredencial,
      },
    });
  });

  app.get('/api/iahub/platform/agent-config', requireAuth, requireEmpresa, (req, res) => {
    const row = getAgentRow(empresaId(req));
    res.json(row ? {
      id: row.id,
      empresaId: row.empresa_id,
      agenteLocalUrl: row.agente_local_url || '',
      agenteLocalAtivo: !!row.agente_local_ativo,
      agenteLocalTokenConfigurado: !!row.agente_local_token_enc,
      agenteLocalCryptoAtivo: !!row.agente_local_crypto_ativo,
      agenteLocalCryptoKeyConfigurada: !!row.agente_local_crypto_key_enc,
      agenteLocalPastaArquivos: row.agente_local_pasta_arquivos || '',
    } : {});
  });

  // Revela o Token/Crypto Key JÁ SALVOS em texto puro — mesmo padrão e
  // justificativa já usados em agente-local-service.getTokenRevelado do IA
  // Service (botão "olhinho" da tela, ação explícita sob clique do admin,
  // nunca incluído no GET normal acima). Exige requireAdmin (diferente do
  // GET de status, que qualquer usuário da empresa pode ver).
  app.get('/api/iahub/platform/agent-config/reveal', requireAuth, requireAdmin, requireEmpresa, (req, res) => {
    const row = getAgentRow(empresaId(req));
    res.json({
      agenteLocalToken: row ? decrypt(row.agente_local_token_enc) : '',
      agenteLocalCryptoKey: row ? decrypt(row.agente_local_crypto_key_enc) : '',
    });
  });

  app.post('/api/iahub/platform/agent-config', requireAuth, requireAdmin, requireEmpresa, (req, res) => {
    const eid = empresaId(req);
    const atual = getAgentRow(eid);
    const body = req.body || {};

    const pastaArquivos = body.agenteLocalPastaArquivos !== undefined
      ? String(body.agenteLocalPastaArquivos || '').trim()
      : atual?.agente_local_pasta_arquivos || '';
    if (pastaArquivos && (!/^([a-zA-Z]:[\\/]|\\\\[^\\/]|\/)/.test(pastaArquivos) || /(^|[\\/])\.\.([\\/]|$)/.test(pastaArquivos))) {
      return res.status(400).json({ error: 'Pasta de arquivos inválida. Use um caminho completo, como C:\\GED\\C3I ou \\\\servidor\\GED\\C3I.' });
    }

    const data = {
      id: atual?.id || uuid(),
      agente_local_url: body.agenteLocalUrl !== undefined ? String(body.agenteLocalUrl || '').trim() : atual?.agente_local_url || '',
      agente_local_ativo: body.agenteLocalAtivo !== undefined ? (body.agenteLocalAtivo ? 1 : 0) : (atual?.agente_local_ativo ?? 1),
      agente_local_token_enc: body.agenteLocalToken ? encrypt(body.agenteLocalToken) : atual?.agente_local_token_enc || null,
      agente_local_crypto_ativo: body.agenteLocalCryptoAtivo !== undefined ? (body.agenteLocalCryptoAtivo ? 1 : 0) : (atual?.agente_local_crypto_ativo ?? 0),
      agente_local_crypto_key_enc: body.agenteLocalCryptoKey ? encrypt(body.agenteLocalCryptoKey) : atual?.agente_local_crypto_key_enc || null,
      agente_local_pasta_arquivos: pastaArquivos,
      atualizado_em: now(),
    };

    if (atual) {
      getDB().prepare(`
        UPDATE platform_agent_configs
           SET agente_local_url = ?, agente_local_ativo = ?, agente_local_token_enc = ?,
               agente_local_crypto_ativo = ?, agente_local_crypto_key_enc = ?, agente_local_pasta_arquivos = ?, atualizado_em = ?
         WHERE empresa_id = ?
      `).run(data.agente_local_url, data.agente_local_ativo, data.agente_local_token_enc,
        data.agente_local_crypto_ativo, data.agente_local_crypto_key_enc, data.agente_local_pasta_arquivos, data.atualizado_em, eid);
    } else {
      getDB().prepare(`
        INSERT INTO platform_agent_configs (
          id, empresa_id, agente_local_url, agente_local_ativo, agente_local_token_enc,
          agente_local_crypto_ativo, agente_local_crypto_key_enc, agente_local_pasta_arquivos, criado_em, atualizado_em
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(data.id, eid, data.agente_local_url, data.agente_local_ativo, data.agente_local_token_enc,
        data.agente_local_crypto_ativo, data.agente_local_crypto_key_enc, data.agente_local_pasta_arquivos, data.atualizado_em, data.atualizado_em);
    }

    const row = getAgentRow(eid);
    res.json({
      id: row.id,
      empresaId: row.empresa_id,
      agenteLocalUrl: row.agente_local_url || '',
      agenteLocalAtivo: !!row.agente_local_ativo,
      agenteLocalTokenConfigurado: !!row.agente_local_token_enc,
      agenteLocalCryptoAtivo: !!row.agente_local_crypto_ativo,
      agenteLocalCryptoKeyConfigurada: !!row.agente_local_crypto_key_enc,
      agenteLocalPastaArquivos: row.agente_local_pasta_arquivos || '',
    });
  });

  app.get('/api/iahub/platform/whatsapp-identities', requireAuth, requireEmpresa, (req, res) => {
    const eid = empresaId(req);
    const rows = getDB().prepare('SELECT * FROM platform_whatsapp_identities WHERE empresa_id = ? ORDER BY nome COLLATE NOCASE ASC').all(eid);
    const includeRoles = req.query.includeRoles === '1' || req.query.includeRoles === 'true';
    res.json(rows.map(row => {
      const item = {
        id: row.id,
        empresaId: row.empresa_id,
        nome: row.nome,
        numero: row.numero,
        numeroNormalizado: row.numero_normalizado,
        observacoes: row.observacoes || '',
        ativo: !!row.ativo,
        origemSistema: row.origem_sistema || '',
        criadoEm: row.criado_em || null,
        atualizadoEm: row.atualizado_em || null,
        metadata: parseJson(row.metadata_json, {}),
      };
      if (includeRoles) {
        item.roles = getDB().prepare('SELECT * FROM platform_identity_roles WHERE empresa_id = ? AND identity_id = ? ORDER BY sistema, modulo, papel').all(eid, row.id).map(r => ({
          id: r.id,
          sistema: r.sistema,
          modulo: r.modulo,
          papel: r.papel,
          codigoIdentidade: r.codigo_identidade,
          liberado: !!r.liberado,
          origemId: r.origem_id || null,
          metadata: parseJson(r.metadata_json, {}),
        }));
      }
      return item;
    }));
  });

  app.post('/api/iahub/platform/whatsapp-identities', requireAuth, requireAdmin, requireEmpresa, (req, res) => {
    const eid = empresaId(req);
    const body = req.body || {};
    const estiloResposta = body.metadata?.iaService?.estiloResposta;
    if (estiloResposta !== undefined) {
      try { require('./estilos-resposta').validarEstilo(estiloResposta); }
      catch (err) { return res.status(400).json({ error: err.message }); }
    }
    const normalized = normalizePhone(body.numero || body.numeroNormalizado);
    if (!normalized) return res.status(400).json({ error: 'Numero obrigatorio.' });
    const atual = body.id
      ? getDB().prepare('SELECT * FROM platform_whatsapp_identities WHERE empresa_id = ? AND id = ?').get(eid, body.id)
      : getDB().prepare('SELECT * FROM platform_whatsapp_identities WHERE empresa_id = ? AND numero_normalizado = ?').get(eid, normalized);
    const id = atual?.id || body.id || uuid();
    const stamp = now();
    if (atual) {
      // Mescla com o metadata atual: a tela só envia tipo/iaService, e os campos
      // vindos da importação do IA Command (erp_tipo, erp_id...) não podem sumir.
      const anterior = parseJson(atual.metadata_json, {});
      const metadata = { ...anterior, ...(body.metadata || {}) };
      if (body.metadata?.iaService) metadata.iaService = { ...anterior.iaService, ...body.metadata.iaService };
      getDB().prepare('UPDATE platform_whatsapp_identities SET nome=?, numero=?, numero_normalizado=?, observacoes=?, ativo=?, metadata_json=?, atualizado_em=? WHERE empresa_id=? AND id=?')
        .run(body.nome || normalized, body.numero || normalized, normalized, body.observacoes || '', body.ativo === false ? 0 : 1, JSON.stringify(metadata), stamp, eid, id);
    } else {
      getDB().prepare('INSERT INTO platform_whatsapp_identities (id, empresa_id, nome, numero, numero_normalizado, observacoes, ativo, metadata_json, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, eid, body.nome || normalized, body.numero || normalized, normalized, body.observacoes || '', body.ativo === false ? 0 : 1, JSON.stringify(body.metadata || {}), stamp, stamp);
    }
    res.json({ id, empresaId: eid });
  });

  app.put('/api/iahub/platform/whatsapp-identities/:id/roles', requireAuth, requireAdmin, requireEmpresa, (req, res) => {
    const eid = empresaId(req);
    const identityId = req.params.id;
    const roles = Array.isArray(req.body?.roles) ? req.body.roles : [];
    // Sincroniza por diferença em vez de apagar e recriar tudo: apagar/recriar
    // perdia origem_sistema/origem_id/importado_em, e a importação seguinte do
    // IA Command não reconhecia os roles e criava duplicatas a cada rodada.
    // - role com id existente: só é tocado se algo mudou (atualizado_em marca
    //   a edição manual, que a importação passa a respeitar);
    // - role sem id: reaproveita linha idêntica ainda não usada, senão insere;
    // - linhas idênticas repetidas no envio são descartadas;
    // - linhas que não vieram no envio são removidas.
    const tx = getDB().transaction(() => {
      const atuais = getDB().prepare('SELECT * FROM platform_identity_roles WHERE empresa_id = ? AND identity_id = ?').all(eid, identityId);
      const porId = new Map(atuais.map(r => [r.id, r]));
      const chave = r => [r.sistema, r.modulo, r.papel || '', r.codigo_identidade || ''].map(v => String(v).trim().toLowerCase()).join('|');
      const manter = new Set();
      const chavesVistas = new Set();
      const stamp = now();
      for (const role of roles) {
        const dados = {
          sistema: role.sistema || 'ia-service',
          modulo: role.modulo || 'chat-web',
          papel: role.papel || 'analista',
          codigo_identidade: role.codigoIdentidade || null,
        };
        const k = chave(dados);
        if (chavesVistas.has(k)) continue;
        chavesVistas.add(k);

        let atual = role.id && porId.get(role.id) && !manter.has(role.id) ? porId.get(role.id) : null;
        if (!atual) atual = atuais.find(r => !manter.has(r.id) && chave(r) === k) || null;

        if (atual) {
          manter.add(atual.id);
          const liberado = role.liberado === undefined ? (Number(atual.liberado) === 0 ? 0 : 1) : (role.liberado === false ? 0 : 1);
          const metadataJson = role.metadata === undefined ? atual.metadata_json : JSON.stringify({ ...parseJson(atual.metadata_json, {}), ...role.metadata });
          const mudou = chave(atual) !== k || Number(atual.liberado) !== liberado || (atual.metadata_json || '') !== (metadataJson || '');
          if (!mudou) continue;
          getDB().prepare('UPDATE platform_identity_roles SET sistema=?, modulo=?, papel=?, codigo_identidade=?, liberado=?, metadata_json=?, atualizado_em=? WHERE id=?')
            .run(dados.sistema, dados.modulo, dados.papel, dados.codigo_identidade, liberado, metadataJson, stamp, atual.id);
        } else {
          getDB().prepare('INSERT INTO platform_identity_roles (id, identity_id, empresa_id, sistema, modulo, papel, codigo_identidade, liberado, metadata_json, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(uuid(), identityId, eid, dados.sistema, dados.modulo, dados.papel, dados.codigo_identidade, role.liberado === false ? 0 : 1, JSON.stringify(role.metadata || {}), stamp, stamp);
        }
      }
      for (const r of atuais) {
        if (!manter.has(r.id)) getDB().prepare('DELETE FROM platform_identity_roles WHERE id = ?').run(r.id);
      }
    });
    tx();
    res.json({ ok: true });
  });

  app.delete('/api/iahub/platform/whatsapp-identities/:id', requireAuth, requireAdmin, requireEmpresa, (req, res) => {
    const eid = empresaId(req);
    const identityId = req.params.id;
    const tx = getDB().transaction(() => {
      getDB().prepare('DELETE FROM platform_identity_roles WHERE empresa_id = ? AND identity_id = ?').run(eid, identityId);
      const result = getDB().prepare('DELETE FROM platform_whatsapp_identities WHERE empresa_id = ? AND id = ?').run(eid, identityId);
      return result.changes;
    });
    const changes = tx();
    if (!changes) return res.status(404).json({ error: 'Numero nao encontrado.' });
    res.json({ ok: true });
  });

  app.get('/api/iahub/platform/import/runs', requireAuth, requireAdmin, (req, res) => {
    const eid = req.query.empresaId ? Number(req.query.empresaId) : null;
    const rows = eid
      ? getDB().prepare('SELECT * FROM platform_import_runs WHERE empresa_id = ? ORDER BY iniciado_em DESC LIMIT 50').all(eid)
      : getDB().prepare('SELECT * FROM platform_import_runs ORDER BY iniciado_em DESC LIMIT 50').all();
    res.json(rows.map(r => ({
      id: r.id,
      empresaId: r.empresa_id,
      status: r.status,
      resumo: parseJson(r.resumo_json, {}),
      erro: r.erro || '',
      iniciadoEm: r.iniciado_em,
      finalizadoEm: r.finalizado_em,
    })));
  });

  app.post('/api/iahub/platform/import/ia-command-j2a', requireAuth, requireAdmin, (req, res) => {
    try {
      res.json(importarNumerosJ2A());
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message || 'Falha ao importar numeros da J2A.' });
    }
  });
};

// Exposto para o middleware de incorporação (index.js), que roda antes das rotas.
module.exports.getDB = getDB;
