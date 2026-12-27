'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const base = path.join(__dirname, '../apps/IA Recruit/backend');

test('IA Recruit: modelos da Groq num lugar só, sem os Llama retirados', () => {
  const m = require(path.join(base, 'ia/modelos'));
  assert.doesNotMatch(`${m.COMPLETO} ${m.RAPIDO}`, /llama/i);
  const p = m.parametros('openai/gpt-oss-20b', 5);
  assert.ok(p.max_tokens > 500, 'resposta curta precisa de folga para o raciocínio');
  assert.equal(p.reasoning_effort, 'low');
  assert.deepEqual(m.parametros('outro', 5), { model: 'outro', max_tokens: 5 });
  assert.equal(m.gemini('gemini-1.5-flash'), m.gemini());
  assert.equal(m.gemini('gemini-9-pro'), 'gemini-9-pro');
  for (const f of ['ia/index.js', 'analisador-curriculos/routes.js']) assert.doesNotMatch(fs.readFileSync(path.join(base, f), 'utf8'), /'llama-|'gemini-/, f);
});
