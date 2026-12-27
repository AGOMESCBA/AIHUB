'use strict';
// E-mail: endereço pelo DNS do sistema (caso "queryA ETIMEOUT") e olhinho da senha gravada. Sem rede e sem dados reais.
const test = require('node:test'), assert = require('node:assert/strict');
const nodemailer = require('nodemailer');
const email = require('../packages/email');
const falso = (caminho, exports) => { const f = require.resolve(caminho); require.cache[f] = { id: f, filename: f, loaded: true, exports }; };

test('envio usa o endereço do sistema e mantém o nome no certificado', async () => {
  const vistos = [], criar = (o) => { vistos.push(o); return { sendMail: async () => 'ok' }; };
  const conta = { servidor: 'smtp.exemplo', porta: 465, ssl: true, usuario: 'u', senha: 's' };
  await email.enviar(conta, {}, { criar, buscar: async () => ({ address: '192.0.2.1' }) });
  assert.deepEqual([vistos[0].host, vistos[0].tls], ['192.0.2.1', { servername: 'smtp.exemplo' }]);
  await email.enviar(conta, {}, { criar, buscar: async () => { throw new Error('sem DNS'); } });
  assert.deepEqual([vistos[1].host, vistos[1].tls], ['smtp.exemplo', undefined]);
  await email.enviar({ ...conta, servidor: '192.0.2.9', nomeTls: 'smtp.exemplo' }, {}, { criar, buscar: () => assert.fail('já é IP') });
  assert.equal(vistos[2].host, '192.0.2.9');
  await email.enviar({ ...conta, gmail: true }, {}, { criar, buscar: () => assert.fail('gmail') });
  assert.equal(vistos[3].service, 'gmail');
});

test('teste de envio resolve antes de conectar; senha gravada só para quem tem a tela, com auditoria', async () => {
  const auditoria = [], cfg = { tipo: 'smtp', email: 'a@exemplo', smtp_host: 'localhost', smtp_port: 465, smtp_secure: true };
  falso('../apps/IA Recruit/backend/processo-seletivo/database', { getEmailConfig: () => cfg, getSenhaReal: (e) => (e === 1 ? 'senha-ps' : ''), getSenhaGeralReal: () => 'senha-geral' });
  falso('../apps/IA Recruit/backend/crud', { buscarPorId: () => ({ razao_social: 'Empresa' }) });
  for (const m of ['analisador-curriculos/database', 'whatsapp-curriculo/database', 'processo-seletivo/email-service-manager', 'ia']) falso(`../apps/IA Recruit/backend/${m}`, {});
  falso('../apps/IA Recruit/backend/processo-seletivo/email-imap', class {});
  falso('../apps/IA Recruit/backend/processo-seletivo/envio-email', { enviar: async () => ({}) });
  falso('../apps/IAHUB/backend/auth/database', { registrarAuditoria: (a) => auditoria.push(a) });
  falso('../apps/IAHUB/backend/permissoes/database', { getRotinas: (u, e) => (u === 7 && e === 1 ? ['configuracoes'] : u === 8 ? ['vagas'] : null) });
  const rotas = {}, guardar = (c, ...f) => { rotas[c] = f.at(-1); };
  require('../apps/IA Recruit/backend/processo-seletivo/routes')({ get() {}, post: guardar, put() {}, delete() {}, patch() {}, use() {} }, { requireAuth: null, requireEmpresa: null, registrarLog: () => {}, io: { emit() {}, to: () => ({ emit() {} }), on() {} } });
  const chamar = async (rota, session, body = {}) => {
    const r = { codigo: 200, cab: {}, status(c) { this.codigo = c; return this; }, set(k, v) { this.cab[k] = v; return this; }, json(c) { this.corpo = c; return this; } };
    await rotas[rota]({ session, body, query: {}, ip: '-' }, r); return r;
  };
  const original = nodemailer.createTransport; let opcoes;
  nodemailer.createTransport = (o) => { opcoes = o; return { verify: async () => true }; };
  try { assert.equal((await chamar('/api/ps/email-test', { empresa_id: 1, role: 'admin' })).codigo, 200); } finally { nodemailer.createTransport = original; }
  assert.deepEqual([opcoes.host, opcoes.tls.servername], ['127.0.0.1', 'localhost']);

  for (const [user_id, empresa_id] of [[8, 1], [9, 1], [7, 2]]) assert.equal((await chamar('/api/ps/email-senha', { empresa_id, user_id, role: 'user' })).codigo, 403);
  assert.equal((await chamar('/api/ps/email-senha', { empresa_id: 1, user_id: 7, role: 'user', empresas: [1] }, { empresa_id: 2 })).codigo, 403);
  assert.equal(auditoria.length, 0);
  const ok = await chamar('/api/ps/email-senha', { empresa_id: 1, user_id: 7, role: 'user', user: 'fulano' });
  assert.deepEqual([ok.corpo.senha, ok.cab['Cache-Control']], ['senha-ps', 'no-store']);
  assert.equal((await chamar('/api/ps/email-senha', { empresa_id: 1, role: 'admin' }, { conta: 'geral' })).corpo.senha, 'senha-geral');
  assert.equal((await chamar('/api/ps/email-senha', { empresa_id: 2, role: 'admin' })).codigo, 404);
  assert.deepEqual(auditoria.map((a) => [a.acao, a.empresa_id]), [['email_senha_visualizada', 1], ['email_senha_visualizada', 1]]);
  assert.ok(!JSON.stringify(auditoria).includes('senha-ps'));
});
