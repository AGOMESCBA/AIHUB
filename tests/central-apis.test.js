// node --test tests/central-apis.test.js
// Central de APIs (IAHub, 2026-12-27): biblioteca comum, cadastro, segredos por empresa, catálogo em
// dia com o código e prova de que o XML sai igual ao do motor do IA Recruit. Sem rede externa e sem
// tocar no banco real: só um servidor local de mentira.
const { test, after, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { execFileSync } = require('node:child_process');
const Database = require('better-sqlite3');

const RAIZ = path.join(__dirname, '..');
const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'iahub-central-'));
const db = new Database(path.join(pasta, 'p.db'));
db.pragma('foreign_keys = ON');
const falso = (rel, exports) => { const f = require.resolve(rel); require.cache[f] = { id: f, filename: f, loaded: true, exports }; };
falso('../apps/IAHUB/backend/platform-store', { getDB: () => db });
falso('../apps/IAHUB/backend/empresas/database', { buscarPorId: (id) => ([1, 2].includes(Number(id)) ? { id } : null), listar: () => [{ id: 1, razao_social: 'Empresa Um' }, { id: 2, razao_social: 'Empresa Dois' }] });
const auditoria = [];
falso('../apps/IAHUB/backend/auth/database', { registrarAuditoria: (a) => auditoria.push(a) });
process.env.IAHUB_PLATFORM_CRYPTO_KEY = 'chave-de-teste';

// Trava: qualquer conexão fora desta máquina derruba o teste.
const externas = [], conectar = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...a) {
  const o = Array.isArray(a[0]) ? a[0][0] : a[0], h = o?.host || '127.0.0.1';
  if (!['127.0.0.1', 'localhost', '::1'].includes(h)) { externas.push(h); throw new Error(`rede bloqueada: ${h}`); }
  return conectar.apply(this, a);
};

const lib = require('../packages/integracoes');
const banco = require('../apps/IAHUB/backend/central-apis/banco');
const executor = require('../apps/IAHUB/backend/central-apis/executor');
const catalogo = require('../apps/IAHUB/backend/central-apis/catalogo');
const recruit = require('../apps/IAHUB/backend/central-apis/recruit');
const parametros = require('../apps/IAHUB/backend/parametros/store');

let destino, porta, responder = (_q, r) => r.end('{}');
before(async () => { destino = http.createServer((q, r) => { let c = ''; q.on('data', d => { c += d; }); q.on('end', () => responder(q, r, c)); }); await new Promise(ok => destino.listen(0, '127.0.0.1', ok)); porta = destino.address().port; });
after(() => { destino.closeAllConnections(); destino.close(); net.Socket.prototype.connect = conectar; db.close(); fs.rmSync(pasta, { recursive: true, force: true }); assert.deepEqual(externas, []); });

const DEF = { nome: 'Cadastrar cliente', objetivo: 'Envia o cadastro do cliente.', fornecedor: 'Teste', metodo: 'POST', caminho: '/clientes/{{codigo}}', formato: 'json', cabecalhos: [{ nome: 'Authorization', valor: 'Bearer {{segredo.token}}' }], corpo: '{"nome":"{{nome}}","idade":{{idade}}}', exemplo: { codigo: '1', nome: 'Ana', idade: 30 }, sucesso: {}, leitura: false };
const monta = (def, dados, extra) => lib.montar(def, { base: 'https://exemplo.com/api', dados, segredos: { token: 'segredo-123' }, ...extra });

test('monta JSON, XML e endereço sem deixar o valor alterar a estrutura', () => {
  const c = monta(DEF, { codigo: 'a/b?c', nome: '"},{$& {{idade}}\n', idade: null });
  assert.equal(c.url, 'https://exemplo.com/api/clientes/a%2Fb%3Fc');
  assert.deepEqual(JSON.parse(c.corpo), { nome: '"},{$& {{idade}}\n', idade: null });
  const x = { metodo: 'POST', formato: 'xml', corpo: '<a>{{v}}</a>{{#itens}}<i>{{n}}-{{v}}</i>{{/itens}}' };
  assert.equal(monta(x, { v: '<{{n}}>&', itens: [{ n: 1 }, { n: "'2'" }] }).corpo, '<a>&lt;{{n}}&gt;&amp;</a><i>1-&lt;{{n}}&gt;&amp;</i><i>&apos;2&apos;-&lt;{{n}}&gt;&amp;</i>');
  assert.deepEqual(monta(x, { v: 1, itens: [{ n: 1 }, {}] }).faltando, ['itens.n'], 'item incompleto não sai com {{n}} escrito');
  assert.deepEqual(monta(DEF, { codigo: 1 }, { segredos: {} }).faltando, ['nome', 'idade', 'segredo.token']);
});

test('recusa o que levaria a chamada ou o segredo para o lugar errado', () => {
  const recusa = (def, codigo, dados = { codigo: 1, nome: 'x', idade: 1 }) => assert.throws(() => monta({ ...DEF, ...def }, dados), { codigo });
  recusa({ caminho: '/x?t={{segredo.token}}' }, 'segredo_no_endereco');
  recusa({ caminho: 'https://outro.com/' }, 'caminho_invalido');
  recusa({ caminho: '//outro.com' }, 'caminho_invalido');
  recusa({}, 'caminho_invalido', { codigo: '..', nome: 'x', idade: 1 });
  recusa({ cabecalhos: [{ nome: 'X', valor: '{{nome}}' }] }, 'cabecalho_invalido', { codigo: 1, nome: 'a\r\nHost: b', idade: 1 });
  recusa({ corpo: '{"a":{{nome}' }, 'corpo_invalido');
  for (const b of ['http://exemplo.com', 'https://u:s@exemplo.com', 'https://exemplo.com/?a=1', 'arquivo']) assert.throws(() => lib.conferirBase(b));
  assert.equal(monta(DEF, { codigo: 1, nome: 'x', idade: 1 }, { mascarar: true }).cabecalhos.Authorization, 'Bearer ••••••');
});

test('rede interna é recusada no IP', async () => {
  for (const ip of ['127.0.0.1', '10.1.1.1', '192.168.0.5', '172.20.0.1', '169.254.169.254', '100.64.0.1', '::1', '::ffff:10.0.0.1', 'fd00::1', 'fe80::1', '2002:a00:1::']) assert.equal(lib.ipInterno(ip), true, ip);
  for (const ip of ['8.8.8.8', '2606:4700::1111']) assert.equal(lib.ipInterno(ip), false, ip);
  await assert.rejects(lib.enviar(lib.montar({ metodo: 'GET' }, { base: 'https://192.168.0.5' })), { codigo: 'endereco_interno' });
  const r = await lib.enviar(lib.montar({ metodo: 'GET' }, { base: `https://localhost:${porta}` }));
  assert.equal(r.ok, false); assert.match(r.motivo, /rede interna/); assert.equal(r.indeterminado, false);
});

test('envio: sucesso, recusa, dúvida e falta de resposta', async () => {
  const enviar = (metodo, op = {}) => lib.enviar(lib.montar({ metodo, formato: metodo === 'GET' ? 'nenhum' : 'json', corpo: '{}' }, { base: `http://127.0.0.1:${porta}`, interno: true }), { interno: true, ...op });
  const com = (status, corpo, h = {}) => { responder = (_q, r) => { r.writeHead(status, h); r.end(corpo); }; };
  com(200, '{"dados":{"situacao":"ok"}}');
  assert.equal((await enviar('POST', { sucesso: { campo: 'dados.situacao', valor: 'ok' } })).ok, true);
  assert.deepEqual((({ ok, indeterminado }) => ({ ok, indeterminado }))(await enviar('POST', { sucesso: { campo: 'dados.situacao', valor: 'x' } })), { ok: false, indeterminado: true });
  com(422, '{}'); assert.equal((await enviar('POST')).indeterminado, false, '4xx é recusa clara');
  com(500, '{}'); assert.equal((await enviar('POST')).indeterminado, true); assert.equal((await enviar('GET')).indeterminado, false);
  com(302, '', { Location: 'https://outro.com' }); assert.equal((await enviar('GET')).status, 302, 'não segue redirecionamento');
  com(200, '<s:Envelope><s:Body><s:Fault><faultstring>x</faultstring></s:Fault></s:Body></s:Envelope>'); assert.match((await enviar('POST')).motivo, /SOAP/);
  com(200, 'x'.repeat(5000)); assert.match((await enviar('GET', { maxResposta: 4000 })).motivo, /tamanho/);
  let vezes = 0; responder = () => { vezes++; };
  const r = await enviar('POST', { timeoutMs: 80 });
  assert.match(r.motivo, /a tempo/); assert.equal(r.indeterminado, true); assert.equal(vezes, 1, 'nunca repete');
});

test('cadastro: valida, versiona e barra senha escrita e alteração simultânea', () => {
  assert.throws(() => banco.criar({ ...DEF, nome: 'a', objetivo: '' }, 'ana'), (e) => !!e.erros.nome && !!e.erros.objetivo);
  assert.throws(() => banco.criar({ ...DEF, cabecalhos: [{ nome: 'X-Api-Key', valor: 'abc123' }] }, 'ana'), (e) => /segredo/.test(e.erros.cabecalhos));
  assert.throws(() => banco.criar({ ...DEF, corpo: '{"a":' }, 'ana'), (e) => !!e.erros.corpo);
  const a = banco.criar(DEF, 'ana');
  assert.equal(a.situacao, 'rascunho'); assert.deepEqual(a.variaveis, { dados: ['codigo', 'nome', 'idade'], listas: [], segredos: ['token'] });
  assert.equal(banco.alterar(a.id, { ...DEF, nome: 'Cadastrar cliente novo', versao: 1 }, 'bia').versao, 2);
  assert.throws(() => banco.alterar(a.id, { ...DEF, versao: 1 }, 'ana'), { status: 409 });
  assert.deepEqual(banco.versoes(a.id).map(v => [v.versao, v.por]), [[2, 'bia'], [1, 'ana']]);
  assert.throws(() => banco.excluir(banco.mudarSituacao(a.id, 'ativa', 2, 'ana').id), { status: 409 });
});

test('conexão: segredo cifrado, só da empresa, e descartado ao trocar de servidor', async () => {
  const a = banco.criar({ ...DEF, nome: 'Com segredo' }, 'ana');
  const tela = banco.salvarConexao(a.id, 1, { base: 'https://um.com/api/', segredos: { token: 'super-secreto', outro: 'x' } }, 'ana');
  assert.deepEqual(tela.segredos, [{ nome: 'token', definido: true }]);
  assert.ok(!JSON.stringify([tela, banco.listar(), banco.versoes(a.id)]).includes('super-secreto'));
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM central_apis_conexoes').all()).includes('super-secreto'));
  assert.equal(banco.conexaoParaUso(a.id, 1).segredos.token, 'super-secreto');
  assert.equal(banco.conexaoParaUso(a.id, 2), null);
  await assert.rejects(executor.executar({ api: a.id, empresaId: 2, origem: 't', teste: true, dados: DEF.exemplo }), /não tem conexão/);
  await assert.rejects(executor.executar({ api: a.id, empresaId: 1, origem: 't', dados: DEF.exemplo }), /não está ativa/);
  assert.ok(!JSON.stringify(executor.previa({ api: a.id, empresaId: 1, dados: DEF.exemplo })).includes('super-secreto'));
  assert.equal(banco.salvarConexao(a.id, 1, { base: 'https://um.com/v2' }, 'ana').segredos[0].definido, true);
  assert.equal(banco.salvarConexao(a.id, 1, { base: 'https://outro.com' }, 'ana').segredos[0].definido, false);
  banco.excluir(a.id);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM central_apis_conexoes').get().n, 0);
});

test('piloto do IA Talk: usa o token da empresa e registra sem conteúdo', async () => {
  process.env.IA_TALK_INTERNAL_URL = `http://127.0.0.1:${porta}`;
  await assert.rejects(executor.executar({ api: 'iatalk-get-canais', empresaId: 1, origem: 't' }), /Falta o segredo.*Parâmetros/);
  const antes = parametros.valores; parametros.valores = (id) => (id === 1 ? { 'iatalk.envio.token': 'tok-da-um' } : {});
  let visto; responder = (q, r) => { visto = [q.method, q.url, q.headers.authorization]; r.end('{"dados":[],"eco":"tok-da-um"}'); };
  try {
    const r = await executor.executar({ api: 'iatalk-get-canais', empresaId: 1, origem: 'Teste', usuario: 'ana' });
    assert.equal(r.ok, true); assert.ok(!r.corpo.includes('tok-da-um'));
    assert.deepEqual(visto, ['GET', '/app/ia-talk/api/v1/canais', 'Bearer tok-da-um']);
    await assert.rejects(executor.executar({ api: 'iatalk-get-canais', empresaId: 2, origem: 't' }), /Falta o segredo/);
  } finally { parametros.valores = antes; }
  assert.equal(banco.chamadas(1).length, 1); assert.equal(banco.chamadas(2).length, 0);
  assert.ok(!/tok-da-um|dados/.test(JSON.stringify(banco.chamadas(1))));
});

test('rotas: só administrador, com cabeçalho próprio e confirmação para gravar', async () => {
  const express = require('express'), app = express(); app.use(express.json());
  const nao = (req, res, next) => (req.get('x-papel') === 'admin' ? next() : res.status(403).json({ error: 'não' }));
  require('../apps/IAHUB/backend/central-apis/rotas').registrar(app, { requireAuth: (_q, _r, n) => n(), requireAdmin: nao, requireAdminPage: nao });
  const s = app.listen(0, '127.0.0.1'); await new Promise(ok => s.once('listening', ok));
  const u = `http://127.0.0.1:${s.address().port}`, admin = { 'x-papel': 'admin' }, posta = { ...admin, 'X-IAHub-Central': '1', 'Content-Type': 'application/json' };
  const post = (rota, corpo, h = posta) => fetch(`${u}/api/iahub/central-apis/${rota}`, { method: 'POST', headers: h, body: JSON.stringify(corpo) });
  try {
    for (const p of ['/iahub/central-apis', '/iahub/central-apis/tela.js', '/api/iahub/central-apis/dados', '/api/iahub/central-apis/chamadas?empresa_id=1']) assert.equal((await fetch(u + p)).status, 403, p);
    for (const p of ['', '/tela.js', '/tela.css', '/grade.js']) assert.equal((await fetch(`${u}/iahub/central-apis${p}`, { headers: admin })).status, 200, p);
    const d = await (await fetch(`${u}/api/iahub/central-apis/dados`, { headers: admin })).json();
    assert.equal(d.APIS.length, catalogo.APIS.length); assert.equal(d.empresas.length, 2); assert.equal(d.FORA_DO_MAPA, undefined);
    assert.equal((await post('salvar', { definicao: DEF }, { ...admin, 'Content-Type': 'application/json' })).status, 403);
    const criada = await (await post('salvar', { definicao: { ...DEF, nome: 'Pela rota' } })).json();
    assert.equal((await post('conexao', { api: criada.id, empresa_id: 9, base: 'https://x.com' })).status, 400);
    assert.equal((await post('conexao', { api: criada.id, empresa_id: 1, base: 'https://x.com', segredos: { token: 'nao-aparece' } })).status, 200);
    assert.equal((await post('testar', { api: criada.id, empresa_id: 1, dados: DEF.exemplo })).status, 409, 'gravação pede confirmação');
    assert.equal((await fetch(`${u}/api/iahub/central-apis/chaves`)).status, 403);
    assert.equal((await post('chave', { rotina: 'jobs-alerta', empresa_id: 1, modo: 'novo' }, { ...admin, 'Content-Type': 'application/json' })).status, 403);
    for (const [corpo, status] of [[{ rotina: 'x', empresa_id: 1, modo: 'novo' }, 404], [{ rotina: 'jobs-alerta', empresa_id: 9, modo: 'novo' }, 400], [{ rotina: 'jobs-alerta', empresa_id: 1, modo: 'outro' }, 400]]) assert.equal((await post('chave', corpo)).status, status);
    const ch = await (await post('chave', { rotina: 'jobs-alerta', empresa_id: 1, modo: 'novo' })).json();
    assert.deepEqual(ch.chaves.map(c => [c.rotina, c.empresa_id, c.modo]), [['jobs-alerta', 1, 'novo']]);
    assert.ok(auditoria.some(a => a.acao === 'central_api_chave' && a.empresa_id === 1));
    assert.ok(!JSON.stringify(auditoria).includes('nao-aparece'));
    assert.equal((await post('previa', { definicao: { metodo: 'GET', caminho: '/{{a}}' } })).status, 200);
    for (const empresaId of [1, 1, 2]) banco.registrarChamada({ empresaId, api: 'x', origem: 't', ok: true });
    const daUm = banco.chamadas(1).slice(0, 2).map(c => c.id), daDois = banco.chamadas(2)[0].id, restam = banco.chamadas(1).length - 2;
    assert.equal((await post('chamadas/excluir', { empresa_id: 1, ids: daUm }, { ...admin, 'Content-Type': 'application/json' })).status, 403);
    for (const ids of [undefined, [], ['1'], [0], [1.5], '1 OR 1=1']) assert.equal((await post('chamadas/excluir', { empresa_id: 1, ids })).status, 400);
    assert.deepEqual(await (await post('chamadas/excluir', { empresa_id: 1, ids: [...daUm, daDois] })).json(), { excluidas: 2 }, 'a de outra empresa fica');
    assert.equal(banco.chamadas(1).length, restam); assert.ok(banco.chamadas(2).some(c => c.id === daDois));
    assert.ok(auditoria.some(a => a.acao === 'central_api_chamadas_excluir' && a.empresa_id === 1));
  } finally { s.closeAllConnections(); s.close(); }
});

test('XML sai igual ao do motor do IA Recruit, com campos, lista e valor padrão', () => {
  const motor = require('../apps/IA Recruit/backend/integracoes/SEApiConfigurator/engine');
  const map = [{ source_field: 'nome', se_field_id: 'NM' }, { source_field: 'fone', se_field_id: 'TLF' }, { source_field: 'processo', placeholder: 'PROCESSO', default_value: 'RH-01' }];
  const t = { xml_template: '<e><p>{{PROCESSO}}</p>{{form_fields}}</e>', block_xml_template: null }, g = { xml_template: '<e>{{grid_rows}}</e>', block_xml_template: null };
  const dados = { nome: 'Ana & "Bia" <x>', fone: '1' };
  const c = recruit.converter(t, map);
  const nosso = lib.montar({ metodo: 'POST', formato: 'xml', corpo: c.modelo }, { base: 'https://a.com', dados: { ...dados, PROCESSO: 'RH-01' } });
  assert.deepEqual(nosso.faltando, []); assert.equal(c.exemplo.PROCESSO, 'RH-01');
  assert.equal(nosso.corpo, motor.replacePlaceholders(t.xml_template, { PROCESSO: 'RH-01', form_fields: motor.buildFormFieldsBlock(map, dados, null) }, new Set(['form_fields'])));
  const linhas = [dados, { nome: 'Caio', fone: '2' }], l = lib.montar({ metodo: 'POST', formato: 'xml', corpo: recruit.converter(g, map).modelo }, { base: 'https://a.com', dados: { linhas } }).corpo;
  const semEspaco = (s) => s.replace(/>\s+</g, '><');
  assert.equal(semEspaco(l), semEspaco(motor.replacePlaceholders(g.xml_template, { grid_rows: motor.buildGridRowsBlock(map, linhas, null) }, new Set(['grid_rows']))));
});

test('leitura do IA Recruit não devolve valor de cabeçalho e não esconde arquivo ruim', () => {
  fs.writeFileSync(path.join(pasta, 'empresa_1.json'), JSON.stringify({ se_api_configs: [{ id: 1, nome: 'Vaga', template_id: 1, endpoint: 'https://se.x.com/wf_ws.php', ativo: 1 }], se_api_templates: [{ id: 1, nome: 'T', xml_template: '<a>{{A}}</a>' }], se_api_headers: [{ config_id: 1, key: 'Authorization', value: 'nao-vaza' }], se_api_mappings: [{ config_id: 1, source_field: 'a', placeholder: 'A' }] }));
  const [c] = recruit.cadastros(1, pasta);
  assert.equal(c.caminho, '/wf_ws.php'); assert.equal(c.modelo, '<a>{{A}}</a>'); assert.ok(!JSON.stringify(c).includes('nao-vaza'));
  assert.deepEqual(recruit.cadastros(3, pasta), []);
  fs.writeFileSync(path.join(pasta, 'empresa_2.json'), '{'); assert.throws(() => recruit.cadastros(2, pasta), { status: 503 });
});

test('catálogo: tudo explicado, exemplos que montam e contrato do IA Talk em dia', () => {
  const ids = new Set(catalogo.APIS.map(a => a.id)), forn = new Set(catalogo.FORNECEDORES.map(f => f.id));
  assert.equal(ids.size, catalogo.APIS.length);
  for (const a of catalogo.APIS) {
    assert.ok(forn.has(a.fornecedor) && a.nome && a.objetivo?.length > 9 && a.metodo, a.id);
    assert.ok(a.publica.texto && (a.publica.sim || a.publica.passos.length > 1 || ids.has(a.publica.equivalente)), a.id);
    if (!a.modelo) continue;
    const c = lib.montar({ metodo: a.metodo, formato: a.formato, corpo: a.modelo }, { base: 'https://a.com', dados: a.exemplos[0].corpo });
    assert.deepEqual(c.faltando.filter(f => !f.startsWith('segredo.')), [], a.id);
  }
  for (const id of Object.keys(executor.PILOTO)) assert.ok(ids.has(id), id);
  for (const u of catalogo.USOS) { assert.ok(u.motivo && ['comum', 'especifica'].includes(u.situacao) && (u.situacao === 'comum' || (!u.proximo && u.outros.texto)), u.rotina); for (const a of u.apis) assert.ok(ids.has(a), a); }
  const talk = require('../apps/IAHUB/backend/central-apis/gerar-talk');
  assert.deepEqual(JSON.parse(fs.readFileSync(talk.SAIDA, 'utf8')), JSON.parse(talk.gerar()), 'O contrato mudou. Rode: node apps/IAHUB/backend/central-apis/gerar-talk.js');
});

test('menu: igual em todos os sistemas que usam a Central, só para administrador', () => {
  const ler = (f) => fs.readFileSync(path.join(RAIZ, 'apps', f), 'utf8');
  for (const f of ['IA Command/frontend/js/sidebar.js', 'IA Recruit/frontend/js/sidebar.js', 'IA Service/frontend/js/sidebar.js', 'IA Talk/frontend/js/talk-sidebar.js']) {
    const s = ler(f), linha = s.split('\n').find(l => l.includes('/iahub/central-apis?embedded=1')) || '';
    assert.match(linha, /label: 'Central de APIs'/, f); assert.match(linha, /somenteAdmin: true/, f); assert.match(linha, /icon: '🔌'/, f);
    assert.equal(s.slice(0, s.indexOf(linha)).match(/label: 'Integrações'/g)?.length, 1, f);
  }
  assert.match(ler('IA Licita/frontend/shell.html'), /central-apis\?embedded=1"[^>]*data-somente-admin="1"/);
  const comMenu = new Set(['IA Command', 'IA Recruit', 'IA Service', 'IA Talk', 'IA Licita', 'IA Gestão', 'IAHub',
    'SoftExpert', 'Protheus', 'IAHub-Jobs']); // os três últimos chamam as APIs, mas não têm menu próprio
  for (const u of catalogo.USOS) assert.ok(comMenu.has(u.sistema), `${u.sistema} usa a Central e precisa do item no menu`);
});

test('mapa de uso: arquivos existem e nenhuma chamada externa nova fica de fora', () => {
  const citados = new Set([...catalogo.USOS.flatMap(u => u.arquivos), ...catalogo.COMPONENTES.map(c => c.arquivo), ...catalogo.FORA_DO_MAPA]);
  for (const f of citados) assert.ok(fs.existsSync(path.join(RAIZ, f)), f);
  const rede = /require\(['"](node:)?https?['"]\)|\bfetch\(|require\(['"](axios|openai|undici|nodemailer|imapflow|node-fetch|soap)['"]\)/;
  const fora = execFileSync('git', ['-c', 'core.quotepath=off', 'ls-files', '-co', '--exclude-standard', '--', 'index.js', 'apps/*.js', 'packages/*.js'], { cwd: RAIZ, encoding: 'utf8', maxBuffer: 1e8 }).split('\n')
    .filter(f => f && !/node_modules|\/(frontend|tests?|testes|vendor|simulado|data)\//.test(f) && !citados.has(f) && fs.existsSync(path.join(RAIZ, f)))
    .filter(f => rede.test(fs.readFileSync(path.join(RAIZ, f), 'utf8')));
  assert.deepEqual(fora, [], 'Inclua em USOS (ou FORA_DO_MAPA) de central-apis/catalogo.js');
});
