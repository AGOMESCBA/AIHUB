'use strict';

// Cliente único das rotas internas do IA Command (só chamada no próprio servidor, com o segredo do
// serviço externo). Serve ao IAHub e aos processos separados. Nunca repete: envio em dúvida é
// decisão de quem chamou.
async function chamar(caminho, { corpo = null, timeoutMs = 30_000, env = process.env, fetchFn = fetch } = {}) {
  // Mesma ordem que o IA Command confere (servico-externo-routes).
  const segredo = String(env.IAC_WHATSAPP_SERVICO_EXTERNO_SECRET || env.SVC_WHATSAPP_OTP_SECRET || '').trim();
  if (!segredo) throw new Error('Envio de WhatsApp não configurado (segredo do serviço externo ausente).');
  const base = (env.IA_COMMAND_INTERNAL_URL || `http://127.0.0.1:${env.PORT || 3000}`).replace(/\/+$/, '');
  const r = await fetchFn(`${base}${caminho}`, {
    method: corpo ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'x-servico-externo-secret': segredo },
    body: corpo ? JSON.stringify(corpo) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(json.error || `IA Command respondeu HTTP ${r.status}.`);
  return json;
}

const CAMINHOS = {
  pessoa: '/api/ia-command/whatsapp/enviar-servico-externo',
  grupo: '/api/ia-command/whatsapp/enviar-grupo-servico-externo',
};

module.exports = { chamar, CAMINHOS };
