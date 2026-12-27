'use strict';

// CENTRAL-V5, F13 e N5: uma aplicação não lê mensagem nem arquivo de outra, e o anexo da Jaade nunca falha.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
process.env.IA_TALK_DATA_DIR = process.env.IA_TALK_DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'talk-f13-'));
const cifra = require('../backend/seguranca/cifra');
cifra.definirChaveParaTeste(crypto.randomBytes(32));
const { abrirBanco, aplicarMigracoes } = require('../backend/database');
const MIGRACOES = require('../backend/database/migrations');
const { criarApp } = require('../backend/servidor');
const { executar: primeiroAcesso } = require('../backend/cli/primeiro-acesso');
const tokens = require('../backend/acesso/tokens-aplicacao');
const webhooks = require('../backend/webhooks');
const armazem = require('../backend/midias/armazem');
const { agora } = require('../backend/ids');

let db, base, servidor, adm, empresa; const tk = {};
const inserir = (tabela, d) => db.prepare(`INSERT INTO ${tabela} (${Object.keys(d)}) VALUES (${Object.keys(d).map(k => '@' + k)})`).run(d);
const ts = agora(), datas = { criado_em: ts, atualizado_em: ts };
const ler = async (app, caminho) => { const r = await fetch(`${base}/api/v1${caminho}`, { headers: { Authorization: `Bearer ${tk[app]}` } }); return { status: r.status, corpo: await r.json() }; };
const definir = estado => adm('/api/admin/protecao-leitura', { metodo: 'PUT', corpo: { estado } });
const contagem = () => db.prepare('SELECT aplicacao_id, operacao, estado, total FROM protecao_leitura_contagem ORDER BY 1, 2, 3').all();
function aplicacao(id, { escopos = ['mensagens:ler', 'mensagens:enviar'], emp = empresa, webhook = false } = {}) {
  inserir('aplicacoes', { id, empresa_id: emp, nome: id, situacao: 'ativa', escopos: JSON.stringify(escopos), webhook_url: webhook ? 'http://127.0.0.1:9/x' : null, webhook_ativo: webhook ? 1 : 0, ...datas });
  tk[id] = tokens.gerar(db, { aplicacaoId: id, empresaId: emp }).token;
}
const arquivo = (conversaId, extra = {}) => armazem.guardar(db, { empresaId: empresa, canalId: 'cn_1', conversaId, direcao: 'entrada', nome: 'a.txt', dados: Buffer.from('conteudo ' + crypto.randomUUID()), recebido: true, ...extra });
let n = 0;
const mensagem = (app, extra = {}) => { const id = `msg_${++n}`; inserir('mensagens', { id, empresa_id: empresa, canal_id: 'cn_1', aplicacao_id: app, origem: 'api', direcao: 'saida', destino: '5565999990009', tipo: 'texto', conteudo: 'x', estado: 'enviada', criada_em: ts, atualizada_em: ts, ...extra }); return id; };
const entregar = (app, md, conversaId = null) => webhooks.enfileirar(db, { aplicacaoId: app, empresaId: empresa, tipo: conversaId ? 'mensagem.recebida' : 'consultor.chamado', chave: `k${++n}`, conversaId, dados: { mensagem: { midia: { id: md.id } } } });

test.before(async () => {
  db = abrirBanco({ arquivo: ':memory:' });
  servidor = http.createServer(criarApp({ db, log: { error() {}, log() {}, warn() {} }, transportes: {}, testarEmail: async () => [], chavePublicaHub: () => null }));
  await new Promise(r => servidor.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${servidor.address().port}/app/ia-talk`;
  const { link } = primeiroAcesso({ db, nome: 'Ana', telefone: '5565999990001', empresa: 'J2A', apelido: 'j2a' });
  const cookie = (await fetch(base + link.slice(link.indexOf('/api/publico')), { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  adm = async (c, { metodo = 'GET', corpo } = {}) => { const r = await fetch(base + c, { method: metodo, headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: corpo && JSON.stringify(corpo) }); return { status: r.status, corpo: await r.json() }; };
  empresa = db.prepare('SELECT id FROM empresas').get().id;
  inserir('empresas', { id: 'emp_b', nome: 'B', apelido: 'b', ...datas });
  inserir('setores', { id: 'set_1', empresa_id: empresa, codigo: 's', nome: 'S', situacao: 'ativo', ...datas });
  inserir('canais', { id: 'cn_1', empresa_dona_id: empresa, nome: 'C', provedor: 'wweb', estado: 'conectado', estado_desde: ts, sessao_id: 's1', ...datas });
  aplicacao('envio'); aplicacao('jaade', { webhook: true }); aplicacao('outra'); aplicacao('alheia', { emp: 'emp_b' });
  for (const a of ['envio', 'jaade', 'outra']) inserir('aplicacao_canais', { aplicacao_id: a, canal_id: 'cn_1' });
  for (const n of [1, 2]) inserir('contatos', { id: `ct_${n}`, empresa_id: empresa, telefone: `556599999000${n}`, nome: 'Cli', ...datas });
  for (const id of ['cv_1', 'cv_2']) inserir('conversas', { id, empresa_id: empresa, protocolo: id, canal_id: 'cn_1', contato_id: id.replace('cv', 'ct'), setor_id: 'set_1', automacao_aplicacao_id: id === 'cv_1' ? 'jaade' : null, aberta_em: ts, atualizada_em: ts });
});
test.after(() => new Promise(r => { servidor.close(r); servidor.closeAllConnections(); }));
test.beforeEach(() => db.exec('DELETE FROM protecao_leitura; DELETE FROM protecao_leitura_contagem'));

test('nasce desligada: tudo como antes e nada é contado; observar não recusa, só conta', async () => {
  const m = mensagem('envio'), md = arquivo('cv_1');
  assert.equal((await adm('/api/admin/protecao-leitura')).corpo.estado, 'desligado');
  for (const estado of ['desligado', 'observar']) {
    assert.equal((await definir(estado)).status, 200);
    assert.equal((await ler('outra', `/mensagens/${m}`)).status, 200); assert.equal((await ler('outra', `/midias/${md.id}`)).status, 200);
    assert.equal(contagem().length, estado === 'desligado' ? 0 : 2);
  }
  await ler('envio', `/mensagens/${m}`); await ler('jaade', `/midias/${md.id}`);
  assert.deepEqual(contagem(), [{ aplicacao_id: 'outra', operacao: 'arquivo', estado: 'observar', total: 1 }, { aplicacao_id: 'outra', operacao: 'mensagem', estado: 'observar', total: 1 }]);
  const tela = (await adm('/api/admin/protecao-leitura')).corpo;
  assert.equal(tela.ocorrencias[0].aplicacao, 'outra'); assert.ok(!JSON.stringify(tela).includes(m));
});

test('ligada: mensagem só para quem enviou ou tem vínculo com a conversa; recusa igual a inexistente', async () => {
  await definir('ligado');
  const minha = mensagem('envio'), daConversa = mensagem(null, { origem: 'atendimento' }), lote = mensagem('jaade');
  inserir('conversa_itens', { id: 'it_1', conversa_id: 'cv_1', categoria: 'mensagem', direcao: 'saida', autor_tipo: 'atendente', autor_nome: 'Bia', tipo: 'texto', mensagem_id: daConversa, em: ts });
  assert.equal((await ler('envio', `/mensagens/${minha}`)).status, 200); assert.equal((await ler('jaade', `/mensagens/${lote}`)).status, 200);
  assert.equal((await ler('jaade', `/mensagens/${daConversa}`)).status, 200);
  const negada = await ler('outra', `/mensagens/${daConversa}`), inexistente = await ler('outra', '/mensagens/msg_nada');
  assert.equal(negada.status, 404); assert.deepEqual(negada.corpo, inexistente.corpo);
  assert.equal((await ler('alheia', `/mensagens/${minha}`)).status, 404);
  assert.ok(contagem().every(c => c.aplicacao_id === 'outra'), 'recurso de outra empresa não é contado');
});

test('token novo da mesma aplicação continua lendo mensagens antigas', async () => {
  await definir('ligado'); const m = mensagem('envio');
  tk.envio = tokens.gerar(db, { aplicacaoId: 'envio', empresaId: empresa }).token;
  assert.equal((await ler('envio', `/mensagens/${m}`)).status, 200);
});

test('ligada: arquivo por vínculo atual, último vínculo, referência ou entrega; os outros não', async () => {
  await definir('ligado');
  const md = arquivo('cv_1'), md2 = arquivo('cv_2');
  assert.equal((await ler('jaade', `/midias/${md.id}`)).status, 200);
  const negada = await ler('outra', `/midias/${md.id}`); assert.equal(negada.status, 404); assert.deepEqual(negada.corpo, (await ler('outra', '/midias/md_nada')).corpo);
  assert.equal((await ler('jaade', `/midias/${md2.id}`)).status, 404);
  db.prepare("UPDATE conversas SET automacao_ultima_aplicacao_id = 'jaade' WHERE id = 'cv_2'").run(); assert.equal((await ler('jaade', `/midias/${md2.id}`)).status, 200);
  inserir('conversa_referencias', { conversa_id: 'cv_2', aplicacao_id: 'outra', sistema: 's', ref_id: '1', criado_em: ts }); assert.equal((await ler('outra', `/midias/${md2.id}`)).status, 200);
  const saida = arquivo(null, { direcao: 'saida' }); mensagem('envio', { midia_id: saida.id });
  assert.equal((await ler('envio', `/midias/${saida.id}`)).status, 200); assert.equal((await ler('outra', `/midias/${saida.id}`)).status, 404);
});

test('anexo do consultor não tem conversa: vale a entrega, mesmo depois de o evento ser apagado', async () => {
  await definir('ligado');
  const md = arquivo(null); entregar('jaade', md);
  db.exec('DELETE FROM webhook_eventos');
  assert.equal((await ler('jaade', `/midias/${md.id}`)).status, 200); assert.equal((await ler('envio', `/midias/${md.id}`)).status, 404);
});

test('IA Service baixa o anexo com os dois tokens: mesma aplicação e aplicações diferentes', async t => {
  await definir('ligado');
  const store = require('../../IAHUB/backend/parametros/store');
  const servico = require('../../IA Service/backend/services/iatalk-envio-service');
  const anterior = process.env.IA_TALK_INTERNAL_URL; process.env.IA_TALK_INTERNAL_URL = new URL(base).origin;
  t.after(() => { if (anterior === undefined) delete process.env.IA_TALK_INTERNAL_URL; else process.env.IA_TALK_INTERNAL_URL = anterior; });
  let par; t.mock.method(store, 'valores', () => ({ 'iatalk.envio.token': tk[par[0]], 'iatalk.jaade.token': tk[par[1]] }));
  const daConversa = arquivo('cv_1'), doConsultor = arquivo(null); entregar('jaade', daConversa, 'cv_1'); entregar('jaade', doConsultor);
  for (par of [['jaade', 'jaade'], ['envio', 'jaade'], ['jaade', 'envio']]) for (const md of [daConversa, doConsultor]) {
    const r = await servico.baixarMidia(1, md.id); assert.match(r.conteudo.toString(), /^conteudo/, par.join());
  }
  assert.equal((await servico.conferirLeituraMidia(1)).ok, true);
});

test('não deixa ligar se quem recebe mensagens não pode baixar arquivos; só aceita os três estados', async () => {
  db.prepare("UPDATE aplicacoes SET escopos = '[\"mensagens:enviar\"]' WHERE id = 'jaade'").run();
  assert.deepEqual((await adm('/api/admin/protecao-leitura')).corpo.sem_leitura, ['jaade']);
  const r = await definir('ligado'); assert.equal(r.status, 409); assert.match(JSON.stringify(r.corpo), /mensagens:ler/);
  assert.equal((await definir('observar')).status, 200); assert.equal((await definir('talvez')).status, 400);
  db.prepare("UPDATE aplicacoes SET escopos = '[\"mensagens:ler\"]' WHERE id = 'jaade'").run();
  assert.equal((await definir('ligado')).status, 200);
  assert.ok(db.prepare("SELECT 1 FROM auditoria WHERE acao = 'protecao_leitura.alterada'").get());
});

test('migração 201: anexos antigos continuam liberados a quem já os recebia, e a chave nasce desligada', () => {
  const antigo = abrirBanco({ arquivo: ':memory:', migracoes: MIGRACOES.filter(m => m.versao < 201) });
  const em = (t, d) => antigo.prepare(`INSERT INTO ${t} (${Object.keys(d)}) VALUES (${Object.keys(d).map(k => '@' + k)})`).run(d);
  em('empresas', { id: 'e', nome: 'E', apelido: 'e', ...datas }); em('canais', { id: 'c', empresa_dona_id: 'e', nome: 'C', provedor: 'wweb', estado: 'conectado', estado_desde: ts, sessao_id: 's1', ...datas });
  for (const [id, url] of [['jaade', 'http://x'], ['jaade2', 'http://y'], ['envio', null]]) { em('aplicacoes', { id, empresa_id: 'e', nome: id, situacao: 'ativa', escopos: '[]', webhook_url: url, ...datas }); em('aplicacao_canais', { aplicacao_id: id, canal_id: 'c' }); }
  for (const id of ['com_evento', 'sem_evento']) em('midias', { id, empresa_id: 'e', canal_id: 'c', direcao: 'entrada', nome: 'a', criada_em: ts, expira_em: ts });
  em('webhook_eventos', { id: 'ev', aplicacao_id: 'jaade', empresa_id: 'e', tipo: 'consultor.chamado', chave: '1', corpo: JSON.stringify({ dados: { mensagem: { midia: { id: 'com_evento' } } } }), proxima_em: ts, criado_em: ts });
  em('webhook_eventos', { id: 'ev2', aplicacao_id: 'jaade', empresa_id: 'e', tipo: 'x', chave: '2', corpo: 'ilegivel', proxima_em: ts, criado_em: ts });
  assert.deepEqual(aplicarMigracoes(antigo), [201, 202]); assert.deepEqual(aplicarMigracoes(antigo), []);
  assert.deepEqual(antigo.prepare('SELECT midia_id m, aplicacao_id a FROM midia_entregas ORDER BY 1, 2').all(), [{ m: 'com_evento', a: 'jaade' }, { m: 'sem_evento', a: 'jaade' }, { m: 'sem_evento', a: 'jaade2' }]);
  assert.equal(antigo.prepare('SELECT COUNT(*) t FROM protecao_leitura').get().t, 0); antigo.close();
});
