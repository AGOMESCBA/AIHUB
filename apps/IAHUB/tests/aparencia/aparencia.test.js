// Skin por usuário (Clássica x Aurora), favoritas, recentes, última empresa e pendências.
// Executar: node apps/IAHUB/tests/aparencia/aparencia.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const express = require('express');

const RAIZ = path.join(__dirname, '..', '..', '..', '..');
const { criarDados } = require('../../backend/aparencia/dados');
const aparencia = require('../../backend/aparencia');
const catalogo = require('../../backend/aparencia/catalogo');

const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'aparencia-'));
const arquivo = path.join(pasta, 'aparencia.json');
const dados = criarDados(() => arquivo);

function armazenamento() {
  assert.strictEqual(dados.skinDe(1), 'classica', 'sem arquivo: Clássica');
  dados.definirSkin(1, 'aurora');
  dados.lembrarEmpresa(1, 7);
  dados.favoritar(1, 'ia-service|a', true);
  dados.favoritar(1, 'ia-service|b', true);
  dados.favoritar(1, 'ia-service|a', false);
  for (let i = 0; i < 20; i++) dados.lembrarRotina(1, `ia-service|r${i}`, 7);
  dados.lembrarRotina(1, 'ia-service|r15', 7);
  const u = dados.doUsuario(1);
  assert.deepStrictEqual([u.skin, u.ultima_empresa_id, u.favoritas], ['aurora', 7, ['ia-service|b']]);
  assert.strictEqual(u.recentes.length, 12);
  assert.deepStrictEqual(u.recentes.slice(0, 2).map((r) => r.chave), ['ia-service|r15', 'ia-service|r19'], 'sem repetir');
  assert.strictEqual(dados.skinDe(2), 'classica', 'um usuário não muda o outro');

  const bom = fs.readFileSync(arquivo, 'utf8');
  fs.writeFileSync(arquivo, '{ quebrado');
  assert.strictEqual(dados.skinDe(1), 'classica', 'arquivo ilegível: Clássica');
  assert.throws(() => dados.definirSkin(2, 'aurora'));
  assert.strictEqual(fs.readFileSync(arquivo, 'utf8'), '{ quebrado', 'arquivo ilegível nunca é sobrescrito');
  fs.writeFileSync(arquivo, '{"usuarios":[]}');
  assert.throws(() => dados.lembrarEmpresa(1, 1), /inválido/, 'lista no lugar do cadastro perderia o que fosse gravado');
  fs.writeFileSync(arquivo, bom);
  assert.strictEqual(dados.skinDe(1), 'aurora');
  assert.deepStrictEqual(fs.readdirSync(pasta), ['aparencia.json'], 'sem arquivo temporário para trás');
}

// Toda rotina que se libera na tela de permissões precisa ser encontrada pela pesquisa.
function listaUnica() {
  const lista = catalogo.rotinas();
  assert.strictEqual(new Set(lista.map((r) => r.chave)).size, lista.length, 'chaves únicas');
  assert.ok(lista.every((r) => r.nome && r.secao && r.permissao), 'rotina sem nome, seção ou permissão');
  const html = fs.readFileSync(path.join(RAIZ, 'apps/IA Administracao/frontend/administracao.html'), 'utf8');
  const trecho = html.slice(html.indexOf('[', html.indexOf('const _USU_ROTINAS_BASE')));
  let nivel = 0; let fim = 0;
  for (; fim < trecho.length; fim++) { if (trecho[fim] === '[') nivel++; else if (trecho[fim] === ']' && --nivel === 0) break; }
  const base = vm.runInNewContext(`(${trecho.slice(0, fim + 1)})`);
  const codigo = (id) => (id === 'ia-recruit' ? 'recrutamento' : id);
  const tem = new Set(lista.filter((r) => !r.somente_admin).map((r) => `${r.sistema}|${r.permissao}`));
  const falta = base.flatMap((g) => g.secoes.flatMap((s) => s.itens.map((i) => `${codigo(g.id)}|${i.id}`))).filter((k) => !tem.has(k));
  assert.deepStrictEqual([...falta], [], 'rotina liberável fora da lista única');
}

async function servidor() {
  const { requireAuth, requireAdmin } = require('../../backend/auth');
  const ap = aparencia.criar(dados);
  const auditoria = [];
  const site = path.join(pasta, 'site');
  fs.mkdirSync(site);
  const original = '<!DOCTYPE html>\n<html lang="pt-BR">\n<head><title>x</title></head><body></body></html>';
  fs.writeFileSync(path.join(site, 'shell.html'), original);
  const pessoas = { 1: { id: 1, role: 'admin' }, 2: { id: 2, role: 'usuario' } };

  let sistemas = [{ code: 'ia-service', name: 'IA Service', url: '/segredo' }];
  let pessoasLigado = false;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const p = pessoas[req.headers['x-u']];
    req.session = p ? { authenticated: true, user: `u${p.id}`, user_id: p.id, role: p.role, empresa_id: 1, empresas: p.role === 'admin' ? 'all' : [1] } : {};
    next();
  });
  app.use('/api/empresas/selecionar', ap.lembrarEmpresa);
  app.use('/api/usuarios', ap.esquecerUsuario);
  app.delete('/api/usuarios/:id', requireAuth, requireAdmin, (req, res) => (req.params.id === '404' ? res.status(404).json({}) : res.json({ ok: true })));
  const guarda = (req, res, next) => (req.headers['x-bloqueado'] ? res.status(403).send('negado') : next());
  fs.writeFileSync(path.join(site, 'login.html'), original);
  fs.writeFileSync(path.join(site, 'iahub.html'), original);
  ap.registrarPaginas(app, [{ rotas: ['/login.html'], tela: 'login', arquivo: 'login.html', dirs: [site] }, { rotas: ['/iahub.html'], tela: 'hub', arquivo: 'iahub.html', dirs: [site] },
    { rotas: ['/fora/shell.html'], tela: 'shell', arquivo: 'shell.html', dirs: [site], guarda, soClassica: true }, { rotas: ['/app/shell.html'], tela: 'shell', arquivo: 'shell.html', dirs: [path.join(site, 'nao-existe'), site], guarda }]);
  app.use(['/app', '/fora'], guarda, express.static(site));
  app.use(express.static(site));
  app.post('/api/empresas/selecionar', (req, res) => { if (req.body.negar) return res.status(403).json({}); req.session.empresa_id = req.body.empresa_id; res.json({ ok: true }); });
  ap.registrar(app, {
    requireAuth, requireAdmin,
    sistemasDb: { listarDisponiveis: () => sistemas },
    permissoesDb: { getRotinas: () => ['svc-atendimentos'] },
    usuariosDb: { buscarPorId: (id) => pessoas[id] || null },
    crud: { buscarPorId: (_t, id) => ([1, 7, 9].includes(id) ? { id } : null) },
    registrarAuditoria: (a) => auditoria.push(a),
    pessoasLigado: () => pessoasLigado,
  });
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const pedir = async (u, metodo, url, corpo, extra = {}) => {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}${url}`, { method: metodo, headers: { 'Content-Type': 'application/json', ...(u ? { 'x-u': String(u) } : {}), ...extra }, body: corpo && JSON.stringify(corpo) });
    const t = await r.text();
    let j = null; try { j = JSON.parse(t); } catch (_) { /* html */ }
    return { s: r.status, t, j };
  };
  try {
    // Páginas
    assert.strictEqual((await pedir(2, 'GET', '/app/shell.html')).t, original, 'Clássica: arquivo idêntico');
    assert.strictEqual((await pedir(null, 'GET', '/app/shell.html')).t, original, 'sem sessão: arquivo idêntico');
    const aurora = await pedir(1, 'GET', '/app/shell.html');
    assert.match(aurora.t, /<html data-skin="aurora" data-au-tela="shell" lang/);
    assert.match(aurora.t, /aurora\.css[\s\S]*aurora\.js[\s\S]*<\/head>/);
    assert.strictEqual((await pedir(1, 'GET', '/app/shell.html?skin=classica')).t, original, 'saída de emergência por endereço');
    assert.strictEqual((await pedir(1, 'GET', '/app/shell.html', null, { 'x-bloqueado': '1' })).s, 403, 'a Aurora respeita o acesso ao sistema');
    // Login e página inicial: sempre a nova, para qualquer pessoa e sem sessão
    for (const pagina of ['login', 'iahub']) {
      for (const u of [null, 1, 2]) assert.match((await pedir(u, 'GET', `/${pagina}.html`)).t, /data-skin="aurora"/, `${pagina} ${u}`);
      assert.strictEqual((await pedir(2, 'GET', `/${pagina}.html?skin=classica`)).t, original, 'reserva se a camada falhar');
    }
    // Rotina escolhida na página inicial por quem está na Clássica
    const comPedido = { cookie: 'x=1; aurora_abrir=1' };
    const pedido = await pedir(2, 'GET', '/app/shell.html', null, comPedido);
    assert.match(pedido.t, /aurora-pedido\.js/);
    assert.ok(!/aurora\.(css|js)|data-skin/.test(pedido.t), 'continua na Clássica');
    assert.strictEqual((await pedir(2, 'GET', '/app/shell.html', null, { ...comPedido, 'x-bloqueado': '1' })).s, 403);
    assert.ok(!(await pedir(1, 'GET', '/app/shell.html', null, comPedido)).t.includes('aurora-pedido'), 'na Aurora ela mesma abre');
    assert.strictEqual((await pedir(1, 'GET', '/fora/shell.html')).t, original, 'sistema sem Aurora');
    assert.match((await pedir(1, 'GET', '/fora/shell.html', null, comPedido)).t, /aurora-pedido\.js/);
    process.env.IAHUB_AURORA_DESLIGADA = '1';
    for (const pagina of ['login', 'iahub']) assert.strictEqual((await pedir(2, 'GET', `/${pagina}.html`)).t, original, 'chave geral desliga a entrada');
    assert.strictEqual((await pedir(1, 'GET', '/app/shell.html')).t, original, 'chave geral desliga');
    assert.strictEqual((await pedir(1, 'GET', '/api/aparencia/minha')).j.skin, 'classica');
    delete process.env.IAHUB_AURORA_DESLIGADA;

    // Quem pode o quê
    assert.strictEqual((await pedir(null, 'GET', '/api/aparencia/minha')).s, 401);
    for (const [m, u] of [['GET', 'skins'], ['PUT', 'skins/2']]) assert.strictEqual((await pedir(2, m, `/api/aparencia/${u}`, m === 'PUT' ? { skin: 'aurora' } : undefined)).s, 403, u);
    assert.strictEqual((await pedir(1, 'PUT', '/api/aparencia/skins/99', { skin: 'aurora' })).s, 404);
    assert.strictEqual((await pedir(1, 'PUT', '/api/aparencia/skins/2', { skin: 'outra' })).s, 400);
    assert.strictEqual((await pedir(1, 'PUT', '/api/aparencia/skins/2', { skin: 'aurora' })).s, 200);
    assert.deepStrictEqual((await pedir(1, 'GET', '/api/aparencia/skins')).j, { troca_livre: false, usuarios: { 1: 'aurora', 2: 'aurora' }, desligada: false });
    assert.strictEqual(auditoria.length, 1, 'mudança de aparência fica na auditoria');

    // Troca pela própria pessoa: bloqueada até o administrador liberar; nunca muda a dos outros
    const minha = async (u) => (await pedir(u, 'GET', '/api/aparencia/minha')).j;
    assert.strictEqual((await minha(2)).pode_trocar, false);
    assert.strictEqual((await pedir(2, 'PUT', '/api/aparencia/minha', { skin: 'classica' })).s, 403, 'nasce bloqueada');
    assert.strictEqual((await pedir(2, 'PUT', '/api/aparencia/skins/troca-livre', { livre: true })).s, 403, 'só administrador libera');
    assert.strictEqual((await pedir(1, 'PUT', '/api/aparencia/skins/troca-livre', { livre: 'sim' })).s, 400);
    assert.strictEqual((await pedir(1, 'PUT', '/api/aparencia/skins/troca-livre', { livre: true })).s, 200);
    assert.strictEqual((await pedir(null, 'PUT', '/api/aparencia/minha', { skin: 'classica' })).s, 401);
    assert.strictEqual((await pedir(2, 'PUT', '/api/aparencia/minha', { skin: 'outra' })).s, 400);
    assert.strictEqual((await pedir(2, 'PUT', '/api/aparencia/minha', { skin: 'classica', id: 1 })).s, 200);
    assert.deepStrictEqual([(await minha(2)).skin, (await minha(2)).pode_trocar, (await minha(1)).skin], ['classica', true, 'aurora']);
    assert.strictEqual((await pedir(2, 'PUT', '/api/aparencia/minha', { skin: 'aurora' })).s, 200);
    process.env.IAHUB_AURORA_DESLIGADA = '1';
    assert.strictEqual((await minha(2)).pode_trocar, false, 'chave geral esconde o botão');
    assert.strictEqual((await pedir(2, 'PUT', '/api/aparencia/minha', { skin: 'aurora' })).s, 403);
    delete process.env.IAHUB_AURORA_DESLIGADA;

    // Rotinas: só as liberadas
    const comum = (await pedir(2, 'GET', '/api/aparencia/minha')).j;
    assert.deepStrictEqual([...new Set(comum.rotinas.map((r) => r.nome))].sort(), ['Atendimento (IA Talk)', 'Atendimentos']);
    assert.ok(!JSON.stringify(comum).includes('/segredo'));
    assert.ok((await pedir(1, 'GET', '/api/aparencia/minha')).j.rotinas.length > 15);
    const proibida = catalogo.rotinas().find((r) => r.sistema === 'ia-service' && r.somente_admin).chave;
    assert.strictEqual((await pedir(2, 'PUT', '/api/aparencia/favoritas', { chave: proibida, marcada: true })).s, 403);
    assert.strictEqual((await pedir(2, 'PUT', '/api/aparencia/favoritas', { chave: '<x>', marcada: true })).s, 400);
    assert.strictEqual((await pedir(2, 'POST', '/api/aparencia/recentes', { chave: proibida })).s, 400);
    assert.deepStrictEqual((await pedir(2, 'PUT', '/api/aparencia/favoritas', { chave: 'ia-service|svc-atendimentos', marcada: true })).j.favoritas, ['ia-service|svc-atendimentos']);

    // Pessoas e acessos na pesquisa: mesma condição do menu do IA Gestão
    const temPessoas = async (u, extra) => (await pedir(u, 'GET', '/api/aparencia/minha', undefined, extra)).j.rotinas.some((r) => r.chave === 'ia-admin|pessoas');
    pessoasLigado = true;
    assert.strictEqual(await temPessoas(1), false, 'sem acesso ao IA Gestão');
    sistemas = [...sistemas, { code: 'ia-admin', name: 'IA Gestão' }];
    assert.strictEqual(await temPessoas(1), true);
    assert.strictEqual((await pedir(1, 'PUT', '/api/aparencia/favoritas', { chave: 'ia-admin|pessoas', marcada: true })).s, 200);
    assert.strictEqual(await temPessoas(2), false, 'só administrador');
    assert.strictEqual(await temPessoas(1, { 'x-forwarded-for': '10.0.0.1' }), false, 'só na homologação local');
    pessoasLigado = false;
    assert.strictEqual(await temPessoas(1), false, 'Pessoas desligado');

    // Última empresa
    await pedir(1, 'POST', '/api/empresas/selecionar', { empresa_id: 9 });
    assert.strictEqual((await pedir(1, 'GET', '/api/aparencia/minha')).j.ultima_empresa_id, 9);
    await pedir(1, 'POST', '/api/empresas/selecionar', { empresa_id: 7, negar: true });
    assert.strictEqual(dados.doUsuario(1).ultima_empresa_id, 9, 'seleção negada não conta');
    dados.lembrarEmpresa(2, 7);
    assert.strictEqual((await pedir(2, 'GET', '/api/aparencia/minha')).j.ultima_empresa_id, null, 'acesso retirado: não volta para aquela empresa');
    dados.lembrarEmpresa(1, 55);
    assert.strictEqual((await pedir(1, 'GET', '/api/aparencia/minha')).j.ultima_empresa_id, null, 'empresa excluída');

    // Usuário excluído: o próximo com o mesmo número começa do zero
    dados.definirSkin(3, 'aurora');
    dados.definirSkin(404, 'aurora');
    assert.strictEqual((await pedir(2, 'DELETE', '/api/usuarios/3')).s, 403);
    assert.strictEqual(dados.skinDe(3), 'aurora', 'exclusão negada não apaga');
    await pedir(1, 'DELETE', '/api/usuarios/404');
    await pedir(1, 'DELETE', '/api/usuarios/3');
    assert.deepStrictEqual([dados.skinDe(3), dados.skinDe(404), dados.skinDe(1)], ['classica', 'aurora', 'aurora']);
  } finally { srv.close(); srv.closeAllConnections?.(); }
}

function pendencias() {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE scheduled_question_jobs (id TEXT, empresa_id INTEGER, ativo INTEGER, status TEXT);
    CREATE TABLE scheduled_question_runs (job_id TEXT, empresa_id INTEGER, status TEXT, interpretation_log_id TEXT, criado_em TEXT);
    CREATE TABLE interpretation_log (id TEXT, empresa_id INTEGER, resultado_tipo TEXT);
    INSERT INTO interpretation_log VALUES ('L1',1,'erro');
    INSERT INTO scheduled_question_jobs VALUES ('falhou',1,1,'ativo'),('recuperou',1,1,'ativo'),('ia-errou',1,1,'ativo'),('parada',1,0,'ativo'),('excluida',1,1,'excluido'),('nunca',1,1,'ativo'),('outra-empresa',2,1,'ativo');
    INSERT INTO scheduled_question_runs VALUES ('falhou',1,'erro',NULL,'2'),('falhou',1,'sucesso',NULL,'1'),('recuperou',1,'erro',NULL,'1'),('recuperou',1,'sucesso',NULL,'2'),('ia-errou',1,'sucesso','L1','1'),('parada',1,'erro',NULL,'1'),('excluida',1,'erro',NULL,'1'),('outra-empresa',2,'erro',NULL,'1');`);
  const trocar = (rel, exporta) => { const f = require.resolve(path.join(RAIZ, rel)); require.cache[f] = { id: f, filename: f, loaded: true, exports: exporta }; };
  trocar('apps/IA Command/modules/database/index.js', { getDB: () => db });
  const fila = { chamados: [{ slaPrazo: 'Em atraso' }, { slaPrazo: 'Em dia' }] };
  trocar('apps/IA Service/backend/services/radar-service.js', { getFila: (e, u, o) => { assert.deepStrictEqual([e, u, o.apenasMinha], [1, 5, true]); return fila; } });
  const { listar, FONTES } = require('../../backend/aparencia/pendencias');
  const chaves = new Set(FONTES.map((f) => f.chave));
  const daLista = new Set(catalogo.rotinas().map((r) => r.chave));
  assert.ok([...chaves].every((c) => daLista.has(c)), 'pendência aponta para rotina que existe no menu');
  const l = listar({ empresaId: 1, usuarioId: 5, chaves });
  assert.deepStrictEqual(l.map((p) => [p.quantidade, p.detalhe, p.urgente]), [[2, '1 em atraso', true], [2, 'Na última execução', true]]);
  assert.deepStrictEqual(listar({ empresaId: 1, usuarioId: 5, chaves: new Set() }), [], 'sem permissão, sem pendência');
  db.close();
  const calar = console.error; console.error = () => {};
  assert.strictEqual(listar({ empresaId: 1, usuarioId: 5, chaves }).length, 1, 'fonte com erro não derruba a outra');
  console.error = calar;
}

(async () => {
  armazenamento();
  listaUnica();
  await servidor();
  pendencias();
  fs.rmSync(pasta, { recursive: true, force: true });
  console.log('aparencia.test.js: OK');
})().catch((e) => { console.error(e); process.exit(1); });
