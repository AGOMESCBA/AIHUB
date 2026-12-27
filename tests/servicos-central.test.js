// node --test tests/servicos-central.test.js
// APIs de serviço da Central (e-mail, Telegram, IA, Agente Local, dados lidos, redes sociais e IA Command).
// Banco temporário e destinos de mentira: nenhuma saída de rede, nenhum envio.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net'), path = require('node:path'), express = require('express'), Database = require('better-sqlite3');
const db = new Database(':memory:'); db.pragma('foreign_keys = ON');
const falso = (rel, exports) => { const f = require.resolve(rel); require.cache[f] = { id: f, filename: f, loaded: true, exports }; };
falso('../apps/IAHUB/backend/platform-store', { getDB: () => db });
falso('../apps/IAHUB/backend/empresas/database', { buscarPorId: (id) => ([1, 2].includes(Number(id)) ? { id } : null), listar: () => [{ id: 1, razao_social: 'Um' }, { id: 2, razao_social: 'Dois' }] });
falso('../apps/IAHUB/backend/auth/database', { registrarAuditoria: () => {} });
// Só a própria máquina: qualquer outra conexão derruba o teste.
const conectar = net.Socket.prototype.connect; const saidas = [];
net.Socket.prototype.connect = function (...a) { const o = Array.isArray(a[0]) ? a[0][0] : a[0], h = o?.host || o?.hostname || 'localhost'; if (!['127.0.0.1', 'localhost', '::1'].includes(h)) { saidas.push(h); throw new Error(`Saída bloqueada: ${h}`); } return conectar.apply(this, a); };

const lib = require('../packages/integracoes');
const pasta = '../apps/IAHUB/backend/central-apis/';
const servicos = require(`${pasta}servicos`), porta = require(`${pasta}porta-banco`), consultas = require(`${pasta}consultas`), publicacoes = require(`${pasta}publicacoes`), catalogo = require(`${pasta}catalogo`), proprias = require(`${pasta}proprias`), limites = require(`${pasta}limites`);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]).toString('base64');
const feito = []; let uso = { prompt_tokens: 10, completion_tokens: 5 }, falhaIa = null;
const nota = (nome, r) => (...a) => { feito.push([nome, ...a]); if (r instanceof Error) throw r; return typeof r === 'function' ? r(...a) : r; };
Object.assign(servicos.dep, {
  parametros: (e) => (e === 1 ? { 'alertas.email.smtp_host': 's', 'alertas.email.usuario': 'u', 'alertas.email.senha': 'x', 'alertas.telegram.token': 't' } : {}),
  ia: (e) => (e === 1 ? { openaiApiKey: 'sk-segredo', openaiModelo: 'gpt-5.4', groqApiKey: 'gsk' } : null),
  agente: (e) => (e === 1 ? { url: 'https://a', token: 'tk' } : null),
  email: nota('email', { accepted: ['ana@ok.com'], rejected: [] }), telegram: nota('telegram'),
  gerarTexto: async (...a) => { feito.push(['ia', ...a]); if (falhaIa) throw falhaIa; return { texto: 'Olá', usage: uso, truncado: false }; }, modeloPadrao: () => 'm',
  transcrever: async (f) => { assert.ok(require('node:fs').existsSync(f)); feito.push(['audio', f]); return 'oi'; },
  conexoes: async () => [{ connection_key: 'k', nome: 'Protheus', ativo: 1, empresa_id: '1', host: '10.0.0.1', senha_configurada: true }],
  consultar: nota('consulta', async (_g, _e, p) => Array.from({ length: Math.min(p.limit, 3) }, (_, i) => ({ i }))),
  chamado: (e, n) => (n === '037443' ? { id: 'c1' } : null),
  anexos: async () => [{ oid: 'a1', nome: 'log.txt', tamanho: 4 }, { oid: 'a2', nome: 'x.exe', tamanho: 4 }, { oid: 'a3', nome: 'g.pdf', tamanho: 90 * 1048576 }],
  anexo: async () => ({ nome: 'log.txt', mimeType: 'text/plain', buffer: Buffer.from('erro') }),
  redes: () => ({ instagram_access_token: 't', instagram_business_id: 'i' }),
  candidaturas: (e) => (e === 1 ? [{ id: 1, vaga_id: 9, curriculo_id: 3, canal: 'email', candidato_nome: 'Ana', candidato_email: 'ana@x.com', data: '2026-12-20T10:00:00Z' }, { id: 2, canal: 'site', data: '2026-12-20' }] : []),
  permissoes: (cel, e) => (cel === '5565999990000' && e === 1 ? [{ filial_atual: '01', empresasPermitidas: [{ empresaId: 1, codigoProtheus: '01' }, { empresaId: 2 }], filiaisPermitidas: [] }] : []),
  sessao: (p) => { feito.push(['sessao', p]); return { token: 'tk-interno' }; },
});
let servidor, url;
before(async () => {
  const app = express(); require(`${pasta}porta`).registrar(app); app.use(express.json());
  const papel = (q, r, n) => (q.get('x-papel') === 'admin' ? n() : r.status(403).json({}));
  require(`${pasta}rotas`).registrar(app, { requireAuth: (_q, _r, n) => n(), requireAdmin: papel, requireAdminPage: papel });
  await new Promise(ok => { servidor = app.listen(0, '127.0.0.1', ok); }); url = `http://127.0.0.1:${servidor.address().port}`;
  porta.configurar({ ligada: true });
});
after(() => { servidor.closeAllConnections(); servidor.close(); db.close(); assert.deepEqual(saidas, []); });
const VALIDAS = new Map(servicos.IDS.map(i => [i, 1]));
const sistema = (apis, extra = {}) => { const s = porta.salvar({ nome: 'Portal', empresa_id: 1, modo: 'ligado', limite_minuto: null, limite_dia: 100, limite_ia_dia: 5000, apis: apis.map(([api, permitidos = {}]) => ({ api, fixos: {}, permitidos })), ...extra }, 't', VALIDAS); return { ...s, token: porta.gerarToken(s.id, 't') }; };
let nChave = 0;
const chama = async (s, api, dados, chave = `chave-${++nChave}-abc`) => { const r = await fetch(`${url}/api/central/v1/${api}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.token}`, 'Idempotency-Key': chave }, body: JSON.stringify({ dados }) }); const j = await r.json(); return { http: r.status, cod: j.erro?.codigo, ...j }; };
const quantos = (nome) => feito.filter(f => f[0] === nome).length;

test('todas têm explicação, exemplo que valida e entram na porta', () => {
  for (const id of servicos.IDS) {
    const a = catalogo.APIS.find(x => x.id === id), s = servicos.SERVICOS[id];
    assert.ok(a.publica.sim && a.pronta && a.cuidados[0] === s.nota, id); assert.equal(a.leitura, s.leitura, id);
    assert.equal(proprias.eh(id), true);
    if (!['agente-execute', 'meta-instagram', 'linkedin-post'].includes(id)) s.validar(s.exemplo);
  }
  assert.deepEqual(catalogo.APIS.filter(a => !a.publica.sim && !a.publica.equivalente), []);
});

test('e-mail: só destino liberado, conta da empresa, repetição não envia de novo', async () => {
  assert.throws(() => sistema([['email-smtp']]), /Informe e-mails/);
  const s = sistema([['email-smtp', { para: ['@ok.com', 'chefe@fora.com'] }]]), d = { para: 'Ana@ok.com; chefe@fora.com', assunto: 'A', texto: 'B' };
  assert.equal((await chama(s, 'email-smtp', d, 'pedido-0001')).http, 200);
  assert.deepEqual(feito.at(-1), ['email', 1, { para: ['ana@ok.com', 'chefe@fora.com'], assunto: 'A', texto: 'B' }]);
  const n = quantos('email');
  assert.equal((await chama(s, 'email-smtp', d, 'pedido-0001')).repetido, true);
  for (const para of ['ana@outra.com', 'ana@ok.com,x@outra.com', ['ana@ok.com', 'b@sub.ok.com'], 'a@ok.com.br']) assert.equal((await chama(s, 'email-smtp', { ...d, para })).cod, 'valor_nao_permitido', String(para));
  for (const ruim of [{ para: 'ana@ok.com\nBcc: x@y.com' }, { assunto: 'a\r\nBcc: x@y.com' }, { texto: '' }, { de: 'x@ok.com' }]) assert.equal((await chama(s, 'email-smtp', { ...d, ...ruim })).cod, 'dados_invalidos', JSON.stringify(ruim));
  assert.equal(quantos('email'), n);
  const certo = servicos.dep.email;
  servicos.dep.email = async () => { throw Object.assign(new Error('senha abc'), { code: 'EAUTH' }); }; let r = await chama(s, 'email-smtp', d); assert.equal(r.indeterminado, false); assert.ok(!JSON.stringify(r).includes('abc'));
  servicos.dep.email = async () => { throw Object.assign(new Error('x'), { code: 'ETIMEDOUT' }); }; r = await chama(s, 'email-smtp', d); assert.equal(r.cod, 'resultado_em_duvida');
  servicos.dep.email = certo;
});

test('Telegram: só a conversa liberada; empresa sem robô é recusada; teste não envia', async () => {
  const s = sistema([['telegram', { conversa: ['-1001'] }]]), n = quantos('telegram');
  assert.equal((await chama(s, 'telegram', { conversa: '-1001', texto: 'oi' })).http, 200); assert.equal(quantos('telegram'), n + 1);
  assert.equal((await chama(s, 'telegram', { conversa: '-1002', texto: 'oi' })).cod, 'valor_nao_permitido');
  assert.equal((await chama(s, 'telegram', { texto: 'oi' })).cod, 'valor_nao_permitido');
  const outra = sistema([['telegram', { conversa: ['-1001'] }]], { empresa_id: 2 }); assert.equal((await chama(outra, 'telegram', { conversa: '-1001', texto: 'oi' })).cod, 'api_indisponivel');
  const ensaio = sistema([['telegram', { conversa: ['-1001'] }]], { modo: 'teste' }); assert.equal((await chama(ensaio, 'telegram', { conversa: '-1001', texto: 'oi' })).teste, true);
  assert.equal(quantos('telegram'), n + 1);
});

test('IA: teto obrigatório, reserva antes e acerto depois, sem mostrar a chave', async () => {
  assert.throws(() => sistema([['ia-chat']], { limite_dia: null }), /chamadas por dia/); assert.throws(() => sistema([['ia-chat']], { limite_ia_dia: null }), /tokens de IA/);
  sistema([['ia-transcricao']], { limite_ia_dia: null });
  const s = sistema([['ia-chat'], ['ia-claude']], { limite_ia_dia: 1000 }), gasto = () => porta.obter(s.id).ia_hoje;
  let r = await chama(s, 'ia-chat', { pergunta: 'oi', max_tokens: 100 });
  assert.equal(r.resposta.texto, 'Olá'); assert.equal(feito.at(-1)[6].model, 'gpt-5.4'); assert.equal(gasto(), 15);
  assert.equal((await chama(s, 'ia-chat', { pergunta: 'oi', max_tokens: 990 })).cod, 'limite_de_ia'); assert.equal(gasto(), 15);
  falhaIa = new Error('Incorrect API key provided: sk-segredo'); r = await chama(s, 'ia-chat', { pergunta: 'oi', max_tokens: 100 }); assert.equal(r.http, 502); assert.ok(!JSON.stringify(r).includes('sk-')); assert.equal(gasto(), 15);
  falhaIa = new Error('Timeout de 120s excedido.'); await chama(s, 'ia-chat', { pergunta: 'oi', max_tokens: 100 }); assert.ok(gasto() > 100, 'sem resposta: o gasto reservado fica'); falhaIa = null;
  assert.equal((await chama(s, 'ia-claude', { pergunta: 'oi', max_tokens: 100 })).cod, 'api_indisponivel');
  assert.equal((await chama(s, 'ia-chat', { pergunta: 'oi', modelo: 'caro' })).cod, 'dados_invalidos');
  const t = sistema([['ia-chat']], { limite_ia_dia: 1000 }), l = await Promise.all([1, 2, 3].map(() => chama(t, 'ia-chat', { pergunta: 'oi', max_tokens: 600 }))); assert.ok(l.some(x => x.http === 200));
});

test('IA pela OpenAI direta: vetores, pesquisa com fontes e áudio apagado', async () => {
  const original = lib.enviar, vistas = []; let corpo;
  lib.enviar = async (c) => { vistas.push(c); return { ok: true, status: 200, corpo: JSON.stringify(corpo) }; };
  try {
    corpo = { data: [{ embedding: [1, 2] }], usage: { total_tokens: 3 } };
    const v = await servicos.executar('ia-embeddings', 1, { texto: 'a "b"\n{{segredo.chave}}' }); assert.equal(v.r.consumo, 3); assert.equal(JSON.parse(vistas[0].corpo).input, 'a "b"\n{{segredo.chave}}');
    corpo = { output: [{ type: 'web_search_call' }, { type: 'message', content: [{ type: 'output_text', text: 'R', annotations: [{ type: 'url_citation', url: 'https://f', title: 'F' }, { type: 'url_citation', url: 'https://f' }, { type: 'url_citation', url: 'javascript:1' }] }] }], usage: { input_tokens: 5, output_tokens: 6 } };
    const p = await servicos.executar('ia-pesquisa', 1, { pergunta: 'x' }); assert.equal(JSON.parse(p.r.corpo).fontes.length, 1); assert.equal(p.r.consumo, 11);
  } finally { lib.enviar = original; }
  const a = await servicos.executar('ia-transcricao', 1, { audio_base64: 'T2dnUw==', formato: '.OGG' }); assert.equal(JSON.parse(a.r.corpo).texto, 'oi');
  assert.equal(require('node:fs').existsSync(path.dirname(feito.at(-1)[1])), false);
  assert.throws(() => servicos.previa('ia-transcricao', 1, { audio_base64: 'T2dnUw==', formato: '../x' }), /formato/);
});

test('consultas prontas: só leitura, valor nunca vira comando, só a empresa e o código liberados', async () => {
  const campos = [{ nome: 'filial', tipo: 'texto' }, { nome: 'de', tipo: 'data' }, { nome: 'n', tipo: 'numero' }], sql = "SELECT * FROM SC7010 WHERE D_E_L_E_T_ = ' ' AND C7_FILIAL = @filial AND C7_EMISSAO >= @de AND C7_ITEM > @n";
  const base = { codigo: 'pedidos', nome: 'Pedidos', conexao: 'k', sql, campos, ativa: true };
  for (const ruim of ['DELETE FROM X', 'SELECT 1; DROP TABLE X', 'SELECT * INTO y FROM x', 'SELECT 1 -- x', 'SELECT /*x*/ 1', "SELECT * FROM x WHERE a = '@filial'", 'SELECT @outro', "SELECT 'x", 'WITH a AS (SELECT 1 b) UPDATE a SET b=2', "SELECT * FROM OPENROWSET('x')", 'SELECT @@version', 'EXEC xp_cmdshell'])
    assert.throws(() => consultas.salvar(1, { ...base, sql: ruim }, 't'), { status: 400 }, ruim);
  const q = consultas.salvar(1, base, 't');
  const s = sistema([['agente-execute', { consulta: ['pedidos'] }]]), v = { filial: "01' OR 1=1 --@de", de: '2026-12-01', n: 5 };
  const r = await chama(s, 'agente-execute', { consulta: 'pedidos', campos: v }); assert.equal(r.http, 200); assert.equal(r.resposta.total, 3);
  assert.equal(feito.at(-1)[3].sql, sql.replace('@filial', "'01'' OR 1=1 --@de'").replace('@de A', "'20261201' A").replace('@n', '5'));
  for (const [k, x] of [['n', '5 OR 1=1'], ['n', 'NaN'], ['de', '2026-02-31'], ['de', "x'"], ['filial', 'a\nb'], ['filial', { a: 1 }], ['filial', '']]) assert.equal((await chama(s, 'agente-execute', { consulta: 'pedidos', campos: { ...v, [k]: x } })).cod, 'dados_invalidos', `${k}=${x}`);
  assert.equal((await chama(s, 'agente-execute', { consulta: 'outra', campos: {} })).cod, 'valor_nao_permitido');
  assert.equal((await chama(s, 'agente-execute', { consulta: 'pedidos', campos: v, sql: 'SELECT 1' })).cod, 'dados_invalidos');
  consultas.salvar(1, { ...base, id: q.id, ativa: false }, 't'); assert.equal((await chama(s, 'agente-execute', { consulta: 'pedidos', campos: v })).cod, 'dados_invalidos');
  assert.deepEqual(consultas.listar(2), []); assert.throws(() => consultas.excluir(2, q.id), { status: 404 }); assert.throws(() => consultas.salvar(2, { ...base, id: q.id }, 't'), { status: 404 });
});

test('Agente Local: conexões sem dado sensível e arquivo só pelo chamado', async () => {
  const s = sistema([['agente-conexoes'], ['agente-arquivo']]);
  const r = await chama(s, 'agente-conexoes', {}); assert.deepEqual(r.resposta, { responde: true, conexoes: [{ nome: 'Protheus', ativa: true }] });
  const l = await chama(s, 'agente-arquivo', { chamado: '037443' }); assert.deepEqual(l.resposta.arquivos.map(a => a.disponivel), [true, false, false]);
  assert.equal(Buffer.from((await chama(s, 'agente-arquivo', { chamado: '037443', arquivo: 'a1' })).resposta.conteudo_base64, 'base64').toString(), 'erro');
  for (const a of ['a2', 'a3']) assert.equal((await chama(s, 'agente-arquivo', { chamado: '037443', arquivo: a })).http, 502);
  for (const d of [{ chamado: '1' }, { chamado: '037443', arquivo: 'zz' }, { chamado: '../x' }, { chamado: '037443', arquivo: '..\\x' }, { chamado: '037443', pasta: 'C:' }]) assert.equal((await chama(s, 'agente-arquivo', d)).cod, 'dados_invalidos', JSON.stringify(d));
});

test('lidos por e-mail e diários: só resultado, por empresa', async () => {
  const b = new Database(':memory:'); servicos.dep.bancoService = () => b;
  b.exec("CREATE TABLE radar_log_emails (id INTEGER PRIMARY KEY, empresa_id, recebido_em, remetente, assunto, situacao, chamado_softexpert, motivo); INSERT INTO radar_log_emails VALUES (1,1,'2026-12-20T10:00','a@x','Erro','processado','037443','m'),(2,1,'2026-12-21T10:00',NULL,NULL,'fora_radar',NULL,NULL),(3,2,'2026-12-20T10:00','b@x','Outro','processado',NULL,NULL)");
  const s = sistema([['email-imap', { tipo: ['chamados'] }], ['pub-diarios']]);
  let r = await chama(s, 'email-imap', { tipo: 'chamados', data_inicial: '2026-12-20' }); assert.equal(r.resposta.total, 1); assert.equal(r.resposta.itens[0].chamado, '037443'); assert.equal((await chama(s, 'email-imap', { tipo: 'curriculos' })).cod, 'valor_nao_permitido');
  const c = JSON.parse((await servicos.executar('email-imap', 1, { tipo: 'curriculos' })).r.corpo); assert.equal(c.total, 1); assert.ok(!JSON.stringify(c).includes('ana@x.com'));
  const fs = require('node:fs'), f = path.join(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'lic-')), 'l.db'), w = new Database(f);
  w.exec("CREATE TABLE sources (id, codigo); CREATE TABLE tenders (id, source_id, razao_social_orgao, uf, municipio_nome, numero_processo, modalidade, objeto, objeto_normalizado, valor_estimado, data_publicacao, data_abertura, url_oficial); INSERT INTO sources VALUES ('f','dou'); INSERT INTO tenders VALUES ('1','f','O','MT',NULL,'1','P','Licença de Software 100%','licenca de software 100%',1,'2026-12-10',NULL,'https://x'),('2','f','O','SP',NULL,'2','P','Papel','papel',1,'2026-12-11',NULL,'https://x')"); w.close();
  servicos.dep.licita = () => new Database(f, { readonly: true });
  for (const [d, n] of [[{}, 2], [{ busca: 'licença software' }, 1], [{ busca: '%' }, 1], [{ uf: 'mt' }, 1], [{ fonte: 'x' }, 0], [{ data_inicial: '2026-12-11' }, 1]]) assert.equal((await chama(s, 'pub-diarios', d)).resposta.total, n, JSON.stringify(d));
  servicos.dep.licita = () => { throw new Error('sem arquivo'); }; assert.equal((await chama(s, 'pub-diarios', {})).cod, 'api_indisponivel');
  fs.rmSync(path.dirname(f), { recursive: true, force: true }); b.close();
});

test('redes sociais: nada sai sem aprovação, sai uma vez só e cada sistema vê o seu', async () => {
  const publicados = []; publicacoes.redes.publicar = async (api, e, d) => { publicados.push([api, e, d]); return { urlPost: 'https://rede/1' }; };
  const s = sistema([['meta-instagram'], ['publicacao-situacao']]), outro = sistema([['publicacao-situacao']]), d = { legenda: 'Oi', imagem_base64: PNG };
  const r = await chama(s, 'meta-instagram', d, 'post-00001'), pedido = r.resposta.pedido; assert.equal(r.resposta.estado, 'aguardando'); assert.equal(publicados.length, 0);
  assert.equal((await chama(s, 'meta-instagram', d, 'post-00001')).repetido, true); assert.equal(publicacoes.listar(1).length, 1);
  assert.equal((await chama(outro, 'publicacao-situacao', { pedido })).cod, 'dados_invalidos');
  const decidir = (corpo, h = { 'x-papel': 'admin', 'X-IAHub-Central': '1' }) => fetch(`${url}/api/iahub/central-apis/publicacoes/decidir`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...h }, body: JSON.stringify({ id: pedido, empresa_id: 1, aprovar: true, ...corpo }) }).then(x => x.status);
  assert.equal(await decidir({}, { 'X-IAHub-Central': '1' }), 403); assert.equal(await decidir({}, { 'x-papel': 'admin' }), 403); assert.equal(await decidir({ empresa_id: 2 }), 409); assert.equal(publicados.length, 0);
  assert.deepEqual((await Promise.all([decidir({}), decidir({}), decidir({})])).sort(), [200, 409, 409]); assert.equal(publicados.length, 1);
  const sit = (await chama(s, 'publicacao-situacao', { pedido })).resposta; assert.equal(sit.estado, 'publicado'); assert.equal(sit.endereco, 'https://rede/1');
  publicacoes.redes.publicar = async () => { throw new TypeError('fetch failed'); };
  const p2 = (await chama(s, 'meta-instagram', d)).resposta.pedido; await publicacoes.aprovar(1, p2, 't'); assert.equal(publicacoes.situacao(1, s.id, p2).estado, 'duvida'); await assert.rejects(publicacoes.aprovar(1, p2, 't'), { status: 409 });
  const p3 = (await chama(s, 'meta-instagram', d)).resposta.pedido; publicacoes.recusar(1, p3, 't'); await assert.rejects(publicacoes.aprovar(1, p3, 't'), { status: 409 });
  assert.equal((await chama(s, 'meta-instagram', { ...d, imagem_base64: 'PHNjcmlwdD4=' })).cod, 'dados_invalidos');
});

test('perguntar ao IA Command: só celular liberado, com permissão e só na empresa do token', async () => {
  const original = lib.enviar, vistas = []; let volta = { ok: true, status: 200, corpo: JSON.stringify({ sessaoId: 7, resposta: { texto: 'R$ 10', rows: [{ a: 1 }], rowsCount: 1, sql: 'SELECT segredo' } }) };
  lib.enviar = async (c, o) => { vistas.push([c, o]); return volta; };
  try {
    const s = sistema([['cmd-perguntar', { celular: ['+55 65 99999-0000', '5511888887777'] }]]), d = { celular: '(55) 65 99999-0000', pergunta: 'faturamento?' };
    const r = await chama(s, 'cmd-perguntar', d); assert.deepEqual(r.resposta, { conversa: 7, resposta: 'R$ 10', total: 1, linhas: [{ a: 1 }] });
    const p = feito.at(-1)[1]; assert.equal(p.empresaEscopoId, 1); assert.deepEqual(p.empresasPermitidas.map(e => e.empresaId), [1]); assert.equal(JSON.parse(vistas[0][0].corpo).empresaId, 1); assert.ok(!JSON.stringify(r).includes('tk-interno'));
    assert.equal((await chama(s, 'cmd-perguntar', { ...d, celular: '5511777776666' })).cod, 'valor_nao_permitido');
    assert.equal((await chama(s, 'cmd-perguntar', { ...d, celular: '5511888887777' })).http, 502, 'liberado, mas sem permissão no IA Command'); assert.equal(vistas.length, 1);
    assert.equal((await chama(s, 'cmd-perguntar', { ...d, empresaId: 2 })).cod, 'dados_invalidos');
    volta = { ok: false, status: 500, corpo: '{"error":"SQL interno"}' }; assert.ok(!JSON.stringify(await chama(s, 'cmd-perguntar', d)).includes('SQL interno'));
  } finally { lib.enviar = original; }
});

test('SoftExpert: lista em grade no formato aceito pelo servidor (teste real de 27/12)', () => {
  const x = require('../packages/softexpert').chamada({ origem: 'https://a.com', chave: 'k', autenticacao: 'jwt', operacao: 'newChildEntityRecordList', dados: { workflow_id: '1', entidade: 'e', grade: 'g', linhas: [{ A: '1' }, { A: '2' }] } });
  assert.equal(x.corpo.match(/<urn:EntityRecord>/g).length, 2); assert.ok(x.corpo.includes('EntityRecordList') && !x.corpo.includes('ChildEntityList'));
});
