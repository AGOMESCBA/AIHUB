// Aviso antes do bloqueio e mensagem depois dele, no POST /api/login.
// Executar: node apps/IAHUB/tests/login-tentativas.test.js
const assert = require('assert');
const path = require('path');
const express = require('express');

const AUTH = path.join(__dirname, '..', 'backend', 'auth');
const trocarModulo = (arquivo, exports) => {
  const id = require.resolve(arquivo);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
trocarModulo(path.join(AUTH, 'index.js'), {
  verificarCredenciais: async (u, p) => (u === 'ana' && p === 'certa' ? { id: 1, usuario: 'ana', role: 'user', empresas: [1] } : null),
  requireAuth: (_req, _res, next) => next(),
});
trocarModulo(path.join(AUTH, 'database.js'), { registrarAuditoria() {} });
trocarModulo(path.join(AUTH, '..', 'usuarios', 'database.js'), { buscarPorId: () => null });
let config = { login_max_tentativas: 5, login_bloqueio_min: 15 };
trocarModulo(path.join(AUTH, '..', 'seguranca', 'database.js'), { getConfig: () => config });

(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { regenerate: (f) => f(), save: (f) => f() }; next(); });
  require('../backend/auth/routes')(app);
  const servidor = app.listen(0, '127.0.0.1');
  await new Promise((r) => servidor.once('listening', r));
  const entrar = async (ip, user, pass) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
      body: JSON.stringify({ user, pass }),
    });
    const { error } = await r.json();
    return [r.status, error];
  };
  try {
    const invalida = 'Usuário ou senha inválidos';
    assert.deepStrictEqual(await entrar('a', 'ana', 'errada'), [401, invalida]);
    assert.deepStrictEqual(await entrar('a', 'ninguem', 'errada'), [401, invalida]);
    assert.deepStrictEqual(await entrar('a', 'ana', 'errada'), [401, `${invalida}. Restam 2 tentativas antes do bloqueio.`]);
    assert.deepStrictEqual(await entrar('a', 'ninguem', 'errada'), [401, `${invalida}. Resta 1 tentativa antes do bloqueio.`]);
    const bloqueio = [429, 'Acesso bloqueado por tentativas excessivas. Tente novamente em 15 minutos.'];
    assert.deepStrictEqual(await entrar('a', 'ana', 'errada'), bloqueio, 'a falha que bloqueia já diz o tempo');
    assert.deepStrictEqual(await entrar('a', 'ana', 'certa'), bloqueio, 'bloqueado: nem a senha certa entra');

    for (let i = 0; i < 4; i++) await entrar('b', 'ana', 'errada');
    assert.strictEqual((await entrar('b', 'ana', 'certa'))[0], 200, 'outro endereço não é afetado');
    assert.deepStrictEqual(await entrar('b', 'ana', 'errada'), [401, invalida], 'entrar zera a contagem');

    config = { login_max_tentativas: 1, login_bloqueio_min: 1 };
    assert.deepStrictEqual(await entrar('c', 'ana', 'errada'), [429, 'Acesso bloqueado por tentativas excessivas. Tente novamente em 1 minuto.']);

    // Endereço inventado no cabeçalho não escapa: vale o que o proxy acrescentou no fim, sem a porta.
    config = { login_max_tentativas: 3, login_bloqueio_min: 5 };
    await entrar('1.1.1.1, 200.0.0.9:5001', 'ana', 'errada');
    await entrar('2.2.2.2, 200.0.0.9:5002', 'ana', 'errada');
    assert.strictEqual((await entrar('3.3.3.3, 200.0.0.9:5003', 'ana', 'errada'))[0], 429, 'trocar o começo do cabeçalho não zera a contagem');
    assert.strictEqual((await entrar('200.0.0.10:5004', 'ana', 'certa'))[0], 200, 'outra pessoa continua entrando');

    const { ipDoCliente } = require('../backend/auth/ip-cliente');
    const de = (conexao, xff) => ipDoCliente({ socket: { remoteAddress: conexao }, headers: xff ? { 'x-forwarded-for': xff } : {} });
    assert.strictEqual(de('::ffff:127.0.0.1', '9.9.9.9, 200.1.1.1:443'), '200.1.1.1');
    assert.strictEqual(de('::1', '200.1.1.1, 127.0.0.1'), '200.1.1.1', 'dois proxies na mesma máquina');
    assert.strictEqual(de('127.0.0.1', '[2001:db8::5]:4433'), '2001:db8::5');
    assert.strictEqual(de('127.0.0.1', '2001:db8::5'), '2001:db8::5');
    assert.strictEqual(de('127.0.0.1'), '127.0.0.1');
    assert.strictEqual(de('::ffff:10.0.0.7', '9.9.9.9'), '10.0.0.7', 'conexão direta: o cabeçalho não vale');

    // O segundo limite (20 em 15 minutos, index.js) é por pessoa, e não dividido por todos.
    const indice = require('fs').readFileSync(path.join(__dirname, '..', '..', '..', 'index.js'), 'utf8');
    assert.match(indice, /'\/api\/login', rateLimit\(\{[\s\S]{0,400}keyGenerator: require\('\.\/apps\/IAHUB\/backend\/auth\/ip-cliente'\)\.ipDoCliente/);
    console.log('login-tentativas: OK');
  } finally { servidor.close(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
