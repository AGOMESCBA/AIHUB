'use strict';

// Motor de transcrição de áudio compartilhado (Fase 4, decisão D-2) — J2A Consultoria.
//
// Extraído de apps/IA Command/modules/ai/transcription-service.js. NÃO lê banco nem variável de
// ambiente: quem chama resolve as chaves (o IA Command no ai_config dele; o IA Talk no cadastro
// cifrado transcricao_config) e as passa por parâmetro. Assim o IA Talk transcreve sem depender do
// IA Command.
//
// Ordem padrão Groq → OpenAI → Gemini: Groq e OpenAI usam ASR dedicado (transcrição literal);
// Gemini transcreve por prompt num LLM e fica por último. Qualquer erro cai para o próximo provedor.

const https = require('https');
const tls = require('tls');
const fs = require('fs');
const path = require('path');
const FormData = require('form-data');

const MODELOS_PADRAO = Object.freeze({ groq: 'whisper-large-v3', openai: 'whisper-1', gemini: 'gemini-3.5-flash' });
const ORDEM_PADRAO = Object.freeze(['groq', 'openai', 'gemini']);
const PROVEDORES = ORDEM_PADRAO;

let _httpsAgent = null;
function _agente() {
  if (_httpsAgent) return _httpsAgent;
  _httpsAgent = new https.Agent({ ca: [...tls.getCACertificates('default'), ...tls.getCACertificates('system')] });
  return _httpsAgent;
}

function _ext(audioPath) {
  return path.extname(audioPath).replace('.', '') || 'ogg';
}

// Prazo opcional por provedor (o IA Command não passa: comportamento igual ao de antes).
function _comPrazo(req, timeoutMs) {
  if (!timeoutMs) return;
  // O destroy com erro dispara 'error' no req, que já rejeita a promessa.
  req.setTimeout(timeoutMs, () => { req.destroy(new Error(`Tempo esgotado (${Math.round(timeoutMs / 1000)} s).`)); });
}

// Groq e OpenAI: mesmo formato de endpoint (multipart/form-data, resposta { text }).
function _whisperCompat(hostname, endpointPath, apiKey, audioPath, model, language, timeoutMs) {
  const form = new FormData();
  form.append('file', fs.createReadStream(audioPath), { filename: path.basename(audioPath), contentType: `audio/${_ext(audioPath)}` });
  form.append('model', model);
  if (language) form.append('language', language);
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname, path: endpointPath, method: 'POST', agent: _agente(),
      headers: { Authorization: `Bearer ${apiKey}`, ...form.getHeaders() },
    }, (res) => {
      let raw = '';
      res.setEncoding?.('utf8'); res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(raw);
          if (parsed.error) return reject(new Error(parsed.error.message || parsed.error || 'Erro na transcricao'));
          resolve(String(parsed.text || '').trim());
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    _comPrazo(req, timeoutMs);
    form.pipe(req);
  });
}

function _groq(audioPath, cfg) {
  if (!cfg.keys.groq) throw Object.assign(new Error('Chave Groq nao configurada.'), { _semChave: true });
  return _whisperCompat('api.groq.com', '/openai/v1/audio/transcriptions', cfg.keys.groq, audioPath, cfg.model.groq, cfg.language, cfg.timeoutMs);
}

function _openai(audioPath, cfg) {
  if (!cfg.keys.openai) throw Object.assign(new Error('Chave OpenAI nao configurada.'), { _semChave: true });
  return _whisperCompat('api.openai.com', '/v1/audio/transcriptions', cfg.keys.openai, audioPath, cfg.model.openai, cfg.language, cfg.timeoutMs);
}

// Gemini: sem endpoint dedicado — áudio inline (base64) em generateContent com instrução de transcrição literal.
function _gemini(audioPath, cfg) {
  if (!cfg.keys.gemini) throw Object.assign(new Error('Chave Gemini nao configurada.'), { _semChave: true });
  const idiomaTexto = cfg.language === 'pt' ? 'portugues do Brasil' : cfg.language;
  const bodyStr = JSON.stringify({
    contents: [{
      parts: [
        { text: `Transcreva literalmente o audio a seguir em ${idiomaTexto}. Responda APENAS com o texto transcrito, sem comentarios, sem resumir, sem corrigir ou parafrasear o que foi dito.` },
        { inline_data: { mime_type: `audio/${_ext(audioPath)}`, data: fs.readFileSync(audioPath).toString('base64') } },
      ],
    }],
    generationConfig: { temperature: 0 },
  });
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'generativelanguage.googleapis.com',
      path: `/v1beta/models/${cfg.model.gemini}:generateContent?key=${encodeURIComponent(cfg.keys.gemini)}`,
      method: 'POST', agent: _agente(),
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bodyStr) },
    }, (res) => {
      let raw = '';
      res.setEncoding?.('utf8'); res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(raw);
          if (parsed.error) return reject(new Error(parsed.error.message || 'Erro na transcricao (Gemini)'));
          const texto = parsed.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('\n').trim();
          if (!texto) return reject(new Error('Resposta vazia do Gemini.'));
          resolve(texto);
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    _comPrazo(req, cfg.timeoutMs);
    req.write(bodyStr);
    req.end();
  });
}

const TRANSCRITORES = { groq: _groq, openai: _openai, gemini: _gemini };

/** Ordem válida a partir de "groq,openai,gemini" ou array; provedores desconhecidos ou repetidos saem. */
function normalizarOrdem(ordem) {
  const lista = Array.isArray(ordem) ? ordem : String(ordem || '').split(',');
  const vistos = [];
  for (const p of lista.map(x => String(x || '').trim().toLowerCase())) if (PROVEDORES.includes(p) && !vistos.includes(p)) vistos.push(p);
  return vistos.length ? vistos : [...ORDEM_PADRAO];
}

/**
 * Transcreve um arquivo de áudio tentando os provedores na ordem.
 * @param {string} audioPath caminho do arquivo (a extensão define o mime enviado)
 * @param {object} opcoes
 * @param {{groq?:string|null,openai?:string|null,gemini?:string|null}} opcoes.keys chaves já resolvidas
 * @param {string[]|string} [opcoes.ordem] padrão groq,openai,gemini
 * @param {{groq?:string,openai?:string,gemini?:string}} [opcoes.model] modelos (padrão MODELOS_PADRAO)
 * @param {string} [opcoes.language] padrão 'pt'
 * @param {number} [opcoes.timeoutMs] prazo por provedor (sem prazo se omitido)
 * @param {object} [opcoes.transcritores] só para testes
 * @returns {Promise<string>} texto transcrito; lança se nenhum provedor conseguir
 */
async function transcrever(audioPath, { keys = {}, ordem = ORDEM_PADRAO, model = {}, language = 'pt', timeoutMs = 0, transcritores = TRANSCRITORES } = {}) {
  const cfg = {
    keys: { groq: keys.groq || null, openai: keys.openai || null, gemini: keys.gemini || null },
    model: { ...MODELOS_PADRAO, ...Object.fromEntries(Object.entries(model || {}).filter(([, v]) => v)) },
    language: language || 'pt',
    timeoutMs: Number(timeoutMs) > 0 ? Number(timeoutMs) : 0,
  };
  const erros = [];
  for (const provedor of normalizarOrdem(ordem)) {
    if (!cfg.keys[provedor]) continue;
    try {
      return await transcritores[provedor](audioPath, cfg);
    } catch (e) {
      erros.push(`${provedor}: ${e.message || e}`);
    }
  }
  if (erros.length === 0) throw Object.assign(new Error('Nenhuma chave de IA (Groq, OpenAI ou Gemini) configurada para transcricao de audio.'), { semChave: true });
  throw new Error(`Falha na transcricao em todos os providers disponiveis — ${erros.join(' | ')}`);
}

module.exports = { transcrever, normalizarOrdem, MODELOS_PADRAO, ORDEM_PADRAO, PROVEDORES };
