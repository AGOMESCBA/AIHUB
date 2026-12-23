// Fase 4 (D-2): o motor (Groq/OpenAI/Gemini) mora em packages/transcricao, compartilhado com o IA Talk.
// Aqui fica só a resolução das chaves do IA Command (ai_config → chaves gerais do IAHub → env),
// exatamente como antes; o motor recebe as chaves por parâmetro e não lê banco.
const motor = require('../../../../packages/transcricao');

const WHISPER_MODEL_GROQ   = 'whisper-large-v3';
const WHISPER_MODEL_OPENAI = 'whisper-1';
const GEMINI_MODEL         = 'gemini-3.5-flash';

// Ordem de fallback de transcrição: mesma filosofia do fallback de texto em
// ai-provider-client.js — tenta na ordem, qualquer erro cai para o próximo.
// Groq e OpenAI usam ASR dedicado (transcrição literal garantida). Gemini
// transcreve via prompt num LLM generativo — fica por último por não ter a
// mesma garantia de fidelidade literal do áudio.
const ORDEM_TRANSCRICAO = ['groq', 'openai', 'gemini'];

async function _resolveTranscriptionConfig(empresaId) {
  const cfg = {
    keys: { groq: null, openai: null, gemini: null },
    model: { groq: WHISPER_MODEL_GROQ, openai: WHISPER_MODEL_OPENAI, gemini: GEMINI_MODEL },
    language: 'pt',
  };

  try {
    const { getDB } = require('../database');
    const db = getDB();
    const row = db.prepare(`
      SELECT groq_api_key, openai_api_key, gemini_api_key, whisper_model, audio_idioma
      FROM ai_config
      WHERE empresa_id = ?
      LIMIT 1
    `).get(empresaId);
    if (row?.groq_api_key)   cfg.keys.groq   = row.groq_api_key;
    if (row?.openai_api_key) cfg.keys.openai = row.openai_api_key;
    if (row?.gemini_api_key) cfg.keys.gemini = row.gemini_api_key;
    if (row?.whisper_model)  cfg.model.groq  = row.whisper_model;
    if (row?.audio_idioma)   cfg.language    = row.audio_idioma;
  } catch (_) {}

  // Fallback: chaves gerais do IAHub (mesmo padrão usado para os providers de texto)
  for (const provedor of ['groq', 'openai', 'gemini']) {
    if (cfg.keys[provedor]) continue;
    try {
      const { getApiKey } = require('../../../../modules/configuracoes/database');
      const key = await getApiKey(`${provedor}_api_key`, empresaId);
      if (key) cfg.keys[provedor] = key;
    } catch (_) {}
  }

  if (!cfg.keys.groq)   cfg.keys.groq   = process.env.GROQ_API_KEY   || null;
  if (!cfg.keys.openai) cfg.keys.openai = process.env.OPENAI_API_KEY || null;
  if (!cfg.keys.gemini) cfg.keys.gemini = process.env.GEMINI_API_KEY || null;

  return cfg;
}

// Transcreve tentando cada provider configurado na ordem ORDEM_TRANSCRICAO.
// Mesmo critério do fallback de texto (ai-provider-client.js): qualquer erro
// (chave ausente, cota, rede, timeout) faz cair para o próximo provider.
async function transcrever(audioPath, empresaId) {
  const cfg = await _resolveTranscriptionConfig(empresaId);
  return motor.transcrever(audioPath, { keys: cfg.keys, ordem: ORDEM_TRANSCRICAO, model: cfg.model, language: cfg.language });
}

module.exports = { transcrever, _resolveTranscriptionConfig, ORDEM_TRANSCRICAO };
