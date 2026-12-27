'use strict';

// Modelos da Groq usados pelo IA Recruit, num lugar só. A Groq retirou os modelos Llama das contas
// (conferido em 27/12/2026: 404 model_not_found); os substitutos são os mesmos adotados no IA Command.
const COMPLETO = process.env.IA_RECRUIT_GROQ_MODELO || 'openai/gpt-oss-120b';
const RAPIDO = process.env.IA_RECRUIT_GROQ_MODELO_RAPIDO || 'openai/gpt-oss-20b';

// Os gpt-oss raciocinam antes de responder e isso consome max_tokens: sem a folga, uma resposta curta
// ("SIM", "pt") volta vazia.
const FOLGA_RACIOCINIO = 1000;
const parametros = (modelo, maxTokens) => (/gpt-oss/.test(modelo)
  ? { model: modelo, max_tokens: maxTokens + FOLGA_RACIOCINIO, reasoning_effort: 'low' }
  : { model: modelo, max_tokens: maxTokens });

// Reserva quando a Groq atinge o limite. Configuração antiga (1.x e 2.0, retirados pelo Google) passa para o atual.
const GEMINI = 'gemini-3.5-flash';
const gemini = (configurado) => (!configurado || /^gemini-(1\.|2\.0)/.test(configurado) ? GEMINI : configurado);

module.exports = { COMPLETO, RAPIDO, parametros, gemini };
