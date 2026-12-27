'use strict';
// Chave mascarada ou preenchida pelo navegador não pode ir ao provedor nem substituir a salva. Sem banco e sem rede.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const base = path.join(__dirname, '..');

test('IAHub Platform recusa chave mascarada e deixa passar a vazia e a normal', () => {
  const rotas = [];
  const app = new Proxy({}, { get: (_a, m) => (...x) => { if (m === 'post' && Array.isArray(x[0])) rotas.push(x); } });
  const passa = (_q, _r, n) => n();
  require(path.join(base, 'apps/IAHUB/backend/platform-routes'))(app, { requireAuth: passa, requireAdmin: passa, contextoEmpresa: passa });
  const [caminhos, conferir] = rotas.find(([c]) => c.includes('/api/iahub/platform/ai-config'));
  assert.equal(caminhos.length, 4);
  const usar = (body) => { let r = 'seguiu'; conferir({ body }, { status: (s) => ({ json: (j) => { r = [s, j.erro]; } }) }, () => {}); return r; };
  assert.equal(usar({ groq_api_key: 'WPL_••••••••SA==' })[0], 400);
  assert.equal(usar({ serper_api_key: '••••' })[0], 400);
  for (const b of [undefined, {}, { groq_api_key: '' }, { groq_api_key: ' chave-normal_1.2 ' }, { loginExternoApelido: 'Ação' }]) assert.equal(usar(b), 'seguiu');
});

test('Campos de chave da tela não aceitam senha salva no navegador', () => {
  const html = fs.readFileSync(path.join(base, 'apps/IA Administracao/frontend/platform-config.html'), 'utf8');
  for (const campo of html.match(/<input type="password"[^>]*>/g)) assert.match(campo, /autocomplete="new-password"/);
});
