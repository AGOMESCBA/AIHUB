'use strict';

// Mensageria (contratos §17) no servidor real: POST/GET /v1/lotes com token de aplicação,
// modelos e versões, pessoa e grupo, anexos (ordem, legenda, falha parcial), idempotência,
// isolamento entre empresas, canal desligado/parado, resultado desconhecido, reinício do
// serviço e limpeza manual. O WhatsApp é um supervisor falso que decide o resultado de cada envio.

const fs = require('fs');
const os = require('os');
const path = require('path');
const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-m2-'));
process.env.IA_TALK_DATA_DIR = pasta; // anexos vão para a pasta do teste

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { criarApp } = require('../backend/servidor');
const { Despachante } = require('../backend/mensagens/despachante');
const { RegistroGrupos } = require('../backend/grupos/registro-grupo');
const { AMOSTRAS } = require('../backend/simulado/midia-simulada');
const { executar: primeiroAcesso } = require('../backend/cli/primeiro-acesso');
const { LIMITES } = require('../backend/mensageria/lotes');
cifra.definirChaveParaTeste(crypto.randomBytes(32));

const PNG = AMOSTRAS.imagem().dados.toString('base64');
const PDF = AMOSTRAS.pdf().dados.toString('base64');
const CLIENTE = '+5565999990010';
const GRUPO_REF = '120363000000000001@g.us';

let db; let servidor; let base; let despachante; let supervisor; let seq = 0; const enviados = []; let responder = () => null;
const A = {}; const B = {}; // empresas

const agoraIso = () => new Date().toISOString();
async function http_(caminho, { metodo = 'GET', corpo, cookie, token, chave, cabecalhos = {} } = {}) {
  const r = await fetch(`${base}${caminho}`, { method: metodo, redirect: 'manual', headers: { 'Content-Type': 'application/json',
    ...(cookie ? { Cookie: cookie } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(chave ? { 'Idempotency-Key': chave } : {}), ...cabecalhos },
  body: corpo === undefined ? undefined : JSON.stringify(corpo) });
  const tipo = r.headers.get('content-type') || '';
  return { status: r.status, headers: r.headers, corpo: tipo.includes('json') ? await r.json() : await r.text() };
}
const admin = (e, caminho, metodo = 'GET', corpo) => http_(`/api/admin${caminho}`, { metodo, corpo, cookie: e.cookie });
const lote = (e, mensagens, chave, extra = {}) => http_('/api/v1/lotes', { metodo: 'POST', corpo: { mensagens }, token: e.token, chave, ...extra });
const consultar = (e, id) => http_(`/api/v1/lotes/${id}`, { token: e.token });
const rodada = async (n = 1) => { for (let i = 0; i < n; i += 1) { despachante.acordar(); await new Promise(r => setTimeout(r, 25)); } };
// Canal fora do processo: o despachante não envia (controla o momento da saída no teste).
const pausar = () => supervisor.filhos.delete('cn_a');
const retomar = () => supervisor.filhos.set('cn_a', {});
const estado = (id) => db.prepare('SELECT estado FROM mensagens WHERE id = ?').get(id)?.estado;

function canal(e, id, { estado: est = 'conectado', ligado = 1, envio = 'qualquer' } = {}) {
  const t = agoraIso();
  db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, numeros_teste, envio_modo, recebimento_modo, criado_em, atualizado_em)
    VALUES (?, ?, ?, ?, 'wweb', ?, ?, ?, ?, '[]', ?, 'teste', ?, ?)`).run(id, e.id, `Canal ${id}`, `55659000${String(Math.random()).slice(2, 7)}`, est, t, ligado, `s_${id}`, envio, t, t);
}

async function empresa(e, { nome, apelido, telefone }) {
  const { link } = primeiroAcesso({ db, nome: 'Admin', telefone, empresa: nome, apelido });
  e.cookie = (await fetch(`${base}${link.slice(link.indexOf('/api/publico'))}`, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  e.id = db.prepare('SELECT id FROM empresas WHERE apelido = ?').get(apelido).id;
}

test.before(async () => {
  db = abrirBanco({ arquivo: ':memory:' });
  supervisor = {
    filhos: new Map(),
    async enviar(canalId, env) {
      const r = responder(env) || { ok: true, id_provedor: `wa_${++seq}` };
      enviados.push({ canalId, ...env, id_provedor: r.id_provedor });
      return r;
    },
    log() {},
  };
  despachante = new Despachante({ db, supervisor, emitir: () => {}, intervaloMinimoMs: 0, variacaoMs: 0, esperas: [10, 10], grupos: new RegistroGrupos({ db }) });
  servidor = http.createServer(criarApp({ db, log: { error() {} }, despachante, transportes: { whatsapp: async () => ({ ok: false }) } }));
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}/app/ia-talk`;

  await empresa(A, { nome: 'Alfa', apelido: 'alfa', telefone: '5565999990001' });
  await empresa(B, { nome: 'Beta', apelido: 'beta', telefone: '5565999990002' });
  canal(A, 'cn_a'); canal(A, 'cn_a_parado', { ligado: 0 }); canal(A, 'cn_a_desligado', { envio: 'desligado' });
  canal(B, 'cn_b');
  for (const c of ['cn_a', 'cn_a_parado', 'cn_a_desligado', 'cn_b']) supervisor.filhos.set(c, {});

  // Grupo corporativo da empresa A, observado pelo cn_a.
  const t = agoraIso();
  db.prepare(`INSERT INTO conversas_whatsapp (id, empresa_id, tipo, grupo_ref, nome, importacao, situacao, criada_em, atualizada_em)
    VALUES ('cwg_a', ?, 'grupo', ?, 'Suporte Alfa', 'corporativa', 'ativa', ?, ?)`).run(A.id, GRUPO_REF, t, t);
  db.prepare("INSERT INTO conversa_canais (conversa_whatsapp_id, canal_id, participa, observa, primeira_vez_em, ultima_vez_em) VALUES ('cwg_a', 'cn_a', 1, 1, ?, ?)").run(t, t);

  for (const [e, canais] of [[A, ['cn_a', 'cn_a_parado', 'cn_a_desligado']], [B, ['cn_b']]]) {
    const app = (await admin(e, '/aplicacoes', 'POST', { nome: 'ERP', escopos: ['mensagens:enviar', 'mensagens:ler'], canais_autorizados: canais })).corpo;
    e.app = app.id;
    e.token = (await admin(e, `/aplicacoes/${app.id}/tokens`, 'POST')).corpo.token;
  }
  const r = await admin(A, '/modelos', 'POST', { codigo: 'aviso_geral', nome: 'Aviso geral', canal_id: 'cn_a',
    texto: '*Protocolo:* {{protocolo}}\n*Mensagem:* {{mensagem}}\n*Retorno:* {{retorno}}',
    variaveis: [{ nome: 'protocolo', obrigatoria: true, exemplo: '36901' }, { nome: 'mensagem', obrigatoria: true, exemplo: 'Atualizado.' }, { nome: 'retorno' }] });
  assert.equal(r.status, 201, JSON.stringify(r.corpo));
  A.modelo = r.corpo.id;
});
test.after(async () => {
  despachante.parar();
  await new Promise(r => servidor.close(r));
  fs.rmSync(pasta, { recursive: true, force: true });
});
// Cada teste começa com o canal pausado e a fila do cn_a vazia (o que sobrou de outro teste não interfere).
test.beforeEach(() => {
  responder = () => null; enviados.length = 0; pausar();
  db.prepare("UPDATE mensagens SET estado = 'falhou' WHERE canal_id = 'cn_a' AND estado IN ('aceita', 'aguardando')").run();
});

test('modelos de notícias respeitam empresa, canal autorizado e variáveis compatíveis', async () => {
  const variaveis=['sistema','titulo','url'].map(nome=>({nome,obrigatoria:true}));
  const criar=(e,codigo,canal_id)=>admin(e,'/modelos','POST',{codigo,nome:codigo,canal_id,texto:'{{sistema}} {{titulo}} {{url}}',variaveis});
  assert.equal((await criar(A,'noticia_alfa','cn_a')).status,201);
  assert.equal((await criar(B,'noticia_beta','cn_b')).status,201);
  canal(A,'cn_a_nao_autorizado');
  assert.equal((await criar(A,'noticia_restrita','cn_a_nao_autorizado')).status,201);
  const resposta=await http_('/api/v1/modelos-noticias',{token:A.token});
  assert.equal(resposta.status,200);
  assert.deepEqual(resposta.corpo.itens.map(x=>x.codigo),['noticia_alfa']);
  assert.deepEqual((await http_('/api/v1/modelos-noticias',{token:B.token})).corpo.itens.map(x=>x.codigo),['noticia_beta']);
  assert.equal((await http_('/api/v1/modelos-noticias')).status,401);
});

test('estrutura: chave obrigatória, lista vazia, acima do limite e campo fora do contrato recusam o lote inteiro', async () => {
  const item = { canal: 'cn_a', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'Oi' };
  assert.equal((await lote(A, [item])).status, 400);
  assert.equal((await lote(A, [], 'estrut-0001')).status, 400);
  assert.equal((await lote(A, Array(LIMITES.itens + 1).fill(item), 'estrut-0002')).status, 400);
  const extra = await http_('/api/v1/lotes', { metodo: 'POST', corpo: { mensagens: [item], empresa_id: B.id }, token: A.token, chave: 'estrut-0003' });
  assert.equal(extra.status, 400, 'empresa nunca vem do corpo');
  assert.equal((await http_('/api/v1/lotes', { metodo: 'POST', corpo: { mensagens: [item] }, chave: 'estrut-0004' })).status, 401);
});

test('estrutura única: aceite, lote recusado e erro do pedido inteiro têm os mesmos campos (decide por "ok")', async () => {
  const CAMPOS = ['aviso', 'criado_em', 'desc_lote', 'erro', 'itens', 'lote_id', 'ok', 'resumo'];
  const item = { id_mensagem: 'EST-1', canal: 'cn_a', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'Oi' };
  const aceito = await lote(A, [item], 'unica-0001', { corpo: { desc_lote: 'EST-1', mensagens: [item] } });
  assert.equal(aceito.status, 202);
  assert.deepEqual(Object.keys(aceito.corpo).sort(), CAMPOS);
  assert.deepEqual([aceito.corpo.ok, aceito.corpo.erro, aceito.corpo.desc_lote], [true, null, 'EST-1']);

  const ruim = { ...item, canal: 'cn_a_parado' };
  const recusado = await lote(A, [ruim], 'unica-0002', { corpo: { desc_lote: 'EST-2', mensagens: [ruim] } });
  assert.equal(recusado.status, 422);
  assert.deepEqual(Object.keys(recusado.corpo).sort(), CAMPOS);
  assert.deepEqual([recusado.corpo.ok, recusado.corpo.lote_id, recusado.corpo.desc_lote], [false, null, 'EST-2']);
  assert.deepEqual(recusado.corpo.resumo, { itens: 1, aceitos: 0, recusados: 1 });
  assert.deepEqual([recusado.corpo.itens[0].id_mensagem, recusado.corpo.itens[0].situacao], ['EST-1', 'recusado']);
  // Uma mensagem só: o motivo dela é o erro principal (o sistema de origem lê só erro.codigo).
  assert.deepEqual(recusado.corpo.erro, recusado.corpo.itens[0].erro);
  assert.equal(recusado.corpo.erro.codigo, 'canal_desconectado');
  assert.equal(recusado.corpo.erro.detalhe, undefined, 'itens só na raiz, como no aceite');
  // Várias mensagens: erro principal "lote_recusado" e o motivo de cada uma no seu item.
  const varios = await lote(A, [ruim, { ...ruim, id_mensagem: 'EST-1b' }], 'unica-0005');
  assert.equal(varios.status, 422);
  assert.deepEqual([varios.corpo.erro.codigo, varios.corpo.resumo.recusados], ['lote_recusado', 2]);

  // Pedido inteiro: sem chave (400), sem token (401), JSON quebrado (400): itens vazio e o motivo em erro.
  const semChave = await lote(A, [item], undefined, { corpo: { desc_lote: 'EST-3', mensagens: [item] } });
  const semToken = await http_('/api/v1/lotes', { metodo: 'POST', corpo: { mensagens: [item] }, chave: 'unica-0003' });
  const quebrado = await fetch(`${base}/api/v1/lotes`, { method: 'POST', body: '{"mensagens": [',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${A.token}`, 'Idempotency-Key': 'unica-0004' } });
  for (const [status, esperado, corpo] of [[semChave.status, 400, semChave.corpo], [semToken.status, 401, semToken.corpo], [quebrado.status, 400, await quebrado.json()]]) {
    assert.equal(status, esperado);
    assert.deepEqual(Object.keys(corpo).sort(), CAMPOS, JSON.stringify(corpo));
    assert.equal(corpo.ok, false);
    assert.deepEqual([corpo.itens, corpo.resumo.itens], [[], 0]);
    assert.ok(corpo.erro.codigo && corpo.erro.mensagem && corpo.erro.repetir);
  }
  assert.equal(semChave.corpo.desc_lote, 'EST-3');
  assert.equal(semToken.corpo.erro.codigo, 'nao_autenticado');
  // As outras rotas da API v1 seguem com { erro }.
  assert.deepEqual(Object.keys((await http_('/api/v1/lotes/lt_nao_existe', { token: A.token })).corpo), ['erro']);
});

test('modelo para uma pessoa: texto montado sem a linha opcional, versão registrada, envio até "lida"', async () => {
  const r = await lote(A, [{ id_mensagem: 'origem-001', modelo: 'aviso_geral', destino: { tipo: 'telefone', numero: CLIENTE },
    variaveis: { protocolo: '36901', mensagem: 'Sua solicitação foi atualizada.' } }], 'pessoa-0001');
  assert.equal(r.status, 202, JSON.stringify(r.corpo));
  assert.deepEqual(r.corpo.resumo, { itens: 1, aceitos: 1, recusados: 0 });
  const [it] = r.corpo.itens;
  assert.equal(it.situacao, 'aceito');
  assert.equal(it.envios.length, 1);
  assert.equal(it.envios[0].estado, 'aceita');
  const linha = db.prepare('SELECT * FROM lote_itens WHERE id = ?').get(it.item_id);
  assert.equal(linha.conteudo, '*Protocolo:* 36901\n*Mensagem:* Sua solicitação foi atualizada.');
  assert.deepEqual([linha.modelo_codigo, linha.modelo_versao, linha.destino_tipo], ['aviso_geral', 1, 'telefone']);
  retomar();
  await rodada();
  assert.equal(enviados[0].texto, linha.conteudo);
  despachante.aoRecibo('cn_a', { id_provedor: enviados[0].id_provedor, estado: 'entregue' });
  const c = await consultar(A, r.corpo.lote_id);
  assert.equal(c.status, 200);
  assert.equal(c.corpo.itens[0].resultado, 'enviado');
  assert.equal(c.corpo.itens[0].envios[0].estado, 'entregue');
  assert.match(c.corpo.itens[0].destino.numero_mascarado, /••••/);
  assert.equal(c.corpo.itens[0].conteudo, undefined, 'a API não devolve o texto');
  assert.equal((await http_(`/api/v1/mensagens/${it.envios[0].id}`, { token: A.token })).corpo.correlacao_id, 'origem-001', 'consulta individual preservada');
});

test('lote com pessoa, grupo e item inválido: aceite parcial com erro identificável por item', async () => {
  const semAutorizacao = await lote(A, [{ canal: 'cn_a', destino: { tipo: 'grupo', id: 'cwg_a' }, texto: 'Oi grupo' }], 'grupo-0001');
  assert.equal(semAutorizacao.status, 422, 'grupo não liberado para a API');
  assert.equal(semAutorizacao.corpo.itens[0].erro.codigo, 'sem_permissao');
  assert.equal(semAutorizacao.corpo.itens[0].erro.repetir, 'nao_repetir');
  assert.equal(semAutorizacao.corpo.erro.repetir, 'nao_repetir', 'lote recusado herda o repetir do único motivo');

  assert.equal((await admin(A, '/grupos-integracao/cwg_a', 'PUT', { api_liberado: true })).status, 400, 'liberar exige código');
  assert.equal((await admin(A, '/grupos-integracao/cwg_a', 'PUT', { codigo: 'grupo_suporte', api_liberado: true })).status, 200);
  const g = (await admin(A, '/grupos-integracao')).corpo.itens.find(x => x.id === 'cwg_a');
  assert.equal(g.api_liberado, true);
  assert.equal(g.codigo_integracao, 'grupo_suporte');
  assert.ok(db.prepare("SELECT 1 FROM auditoria WHERE acao = 'grupo.api_alterado' AND resumo LIKE '%liberado para a API%'").get());
  // Liberado (chave geral) não basta: a aplicação precisa estar autorizada no grupo (§17.4).
  const semApp = await lote(A, [{ canal: 'cn_a', destino: { tipo: 'grupo', codigo: 'grupo_suporte' }, texto: 'x' }], 'grupo-0002');
  assert.equal(semApp.status, 422, 'liberado, mas a aplicação não foi autorizada no grupo');
  assert.equal(semApp.corpo.itens[0].erro.codigo, 'sem_permissao');
  assert.ok(semApp.corpo.itens[0].erro.campos['destino.codigo']);
  assert.equal((await admin(A, '/grupos-integracao/cwg_a/autorizacoes', 'POST', { aplicacao_id: A.app })).status, 201);

  const r = await lote(A, [
    { id_mensagem: 'origem-001', modelo: 'aviso_geral', destino: { tipo: 'telefone', numero: CLIENTE }, variaveis: { protocolo: '1', mensagem: 'A' } },
    { id_mensagem: 'origem-002', modelo: 'aviso_geral', destino: { tipo: 'grupo', codigo: 'grupo_suporte' }, variaveis: { protocolo: '2', mensagem: 'B', retorno: 'Ok' } },
    { id_mensagem: 'origem-003', modelo: 'aviso_geral', destino: { tipo: 'telefone', numero: CLIENTE }, variaveis: { mensagem: 'sem protocolo' } },
    { id_mensagem: 'origem-004', modelo: 'aviso_geral', texto: 'ambíguo', destino: { tipo: 'telefone', numero: CLIENTE } },
    { id_mensagem: 'origem-005', canal: 'cn_a', destino: { tipo: 'grupo', codigo: 'inexistente' }, texto: 'x' },
  ], 'misto-0001');
  assert.equal(r.status, 202);
  assert.deepEqual(r.corpo.itens.map(i => i.situacao), ['aceito', 'aceito', 'recusado', 'recusado', 'recusado']);
  assert.ok(r.corpo.itens[2].erro.campos['variaveis.protocolo']);
  assert.ok(r.corpo.itens[3].erro.campos.modelo);
  assert.equal(r.corpo.itens[4].erro.codigo, 'nao_encontrado');
  retomar();
  await rodada(2);
  const paraGrupo = enviados.find(e => e.destinatario.tipo === 'grupo');
  assert.equal(paraGrupo.destinatario.valor, GRUPO_REF);
  const c = (await consultar(A, r.corpo.lote_id)).corpo;
  assert.deepEqual(c.itens[1].destino, { tipo: 'grupo', id: 'cwg_a', codigo: 'grupo_suporte', nome: 'Suporte Alfa' });
  assert.equal(c.itens[1].envios[0].estado, 'encaminhada');
  despachante.aoRecibo('cn_a', { id_provedor: paraGrupo.id_provedor, estado: 'lida' });
  assert.equal((await consultar(A, r.corpo.lote_id)).corpo.itens[1].envios[0].estado, 'lida', 'grupo: estado como o WhatsApp informou (opção A)');
});

test('grupo revogado depois do aceite: não sai e fica "falhou" com o motivo', async () => {
  const r = await lote(A, [{ canal: 'cn_a', destino: { tipo: 'grupo', codigo: 'grupo_suporte' }, texto: 'Depois revogo' }], 'revoga-0001');
  assert.equal(r.status, 202);
  await admin(A, '/grupos-integracao/cwg_a', 'PUT', { api_liberado: false });
  retomar();
  await rodada();
  assert.equal(enviados.length, 0);
  assert.equal(estado(r.corpo.itens[0].envios[0].id), 'falhou');
  assert.equal((await consultar(A, r.corpo.lote_id)).corpo.itens[0].resultado, 'falhou');
  await admin(A, '/grupos-integracao/cwg_a', 'PUT', { api_liberado: true });
});

test('autorização por aplicação: outra aplicação da mesma empresa e outra empresa não alcançam o grupo', async () => {
  const app2 = (await admin(A, '/aplicacoes', 'POST', { nome: 'Portal', escopos: ['mensagens:enviar', 'mensagens:ler'], canais_autorizados: ['cn_a'] })).corpo;
  const tk2 = { token: (await admin(A, `/aplicacoes/${app2.id}/tokens`, 'POST')).corpo.token };
  const paraGrupo = [{ canal: 'cn_a', destino: { tipo: 'grupo', codigo: 'grupo_suporte' }, texto: 'Outra aplicação' }];
  const negado = await lote(tk2, paraGrupo, 'aut-app-0001');
  assert.equal(negado.status, 422, 'mesma empresa, mesmo canal, aplicação não autorizada');
  assert.equal(negado.corpo.itens[0].erro.codigo, 'sem_permissao');
  assert.match(negado.corpo.itens[0].erro.mensagem, /aplicação está autorizad/);
  // Token geral usando um modelo continua sendo a aplicação: autorizar o modelo não libera a aplicação.
  const viaModelo = await lote(tk2, [{ modelo: 'aviso_geral', destino: { tipo: 'grupo', codigo: 'grupo_suporte' }, variaveis: { protocolo: '9', mensagem: 'x' } }], 'aut-app-0002');
  assert.equal(viaModelo.status, 422);
  // Opções da tela: só aplicações e modelos da própria empresa, sem token.
  const op = (await admin(A, '/grupos-integracao/opcoes')).corpo;
  assert.ok(op.aplicacoes.some(a => a.id === app2.id) && !op.aplicacoes.some(a => a.id === B.app));
  assert.ok(op.aplicacoes.every(a => Object.keys(a).sort().join() === 'id,nome,situacao'));
  // Pedidos inválidos e entre empresas.
  assert.equal((await admin(A, '/grupos-integracao/cwg_a/autorizacoes', 'POST', { aplicacao_id: A.app })).status, 409, 'já autorizada');
  assert.equal((await admin(A, '/grupos-integracao/cwg_a/autorizacoes', 'POST', { aplicacao_id: A.app, modelo_id: A.modelo })).status, 400);
  assert.equal((await admin(A, '/grupos-integracao/cwg_a/autorizacoes', 'POST', { aplicacao_id: B.app })).status, 404, 'aplicação de outra empresa');
  assert.equal((await admin(B, '/grupos-integracao/cwg_a/autorizacoes', 'POST', { aplicacao_id: B.app })).status, 404, 'grupo de outra empresa');
  assert.equal((await lote(B, [{ canal: 'cn_b', destino: { tipo: 'grupo', codigo: 'grupo_suporte' }, texto: 'x' }], 'aut-app-0003')).corpo.itens[0].erro.codigo, 'nao_encontrado');
  assert.throws(() => db.prepare(`INSERT INTO grupo_api_autorizacoes (id, conversa_whatsapp_id, empresa_id, aplicacao_id, concedida_em)
    VALUES ('gaa_x', 'cwg_a', ?, ?, ?)`).run(A.id, B.app, agoraIso()), /credencial_fora_da_empresa/, 'o banco recusa credencial de outra empresa');
  // Autorizada, a segunda aplicação passa; a lista do grupo mostra as duas.
  assert.equal((await admin(A, '/grupos-integracao/cwg_a/autorizacoes', 'POST', { aplicacao_id: app2.id })).status, 201);
  assert.equal((await lote(tk2, paraGrupo, 'aut-app-0004')).status, 202);
  const g = (await admin(A, '/grupos-integracao')).corpo.itens.find(x => x.id === 'cwg_a');
  assert.deepEqual(g.autorizacoes.map(a => [a.tipo, a.nome]).sort(), [['aplicacao', 'ERP'], ['aplicacao', 'Portal']]);
  const aut2 = g.autorizacoes.find(a => a.alvo_id === app2.id);
  assert.equal((await admin(A, `/grupos-integracao/cwg_a/autorizacoes/${aut2.id}`, 'DELETE')).status, 200);
  assert.equal((await lote(tk2, paraGrupo, 'aut-app-0005')).status, 422, 'revogada: volta a recusar');
  assert.ok(db.prepare("SELECT 1 FROM auditoria WHERE acao = 'grupo.api_autorizado' AND resumo LIKE '%Portal%'").get());
  assert.ok(db.prepare("SELECT 1 FROM auditoria WHERE acao = 'grupo.api_revogado' AND resumo LIKE '%Portal%'").get());
  assert.ok(db.prepare('SELECT revogada_em FROM grupo_api_autorizacoes WHERE id = ?').get(aut2.id).revogada_em, 'revogar mantém a linha');
});

test('autorização por modelo: token do modelo só alcança o grupo com o modelo autorizado; revogar depois do aceite derruba o envio', async () => {
  const md = (await admin(A, '/modelos', 'POST', { codigo: 'aviso_grupo', nome: 'Aviso ao grupo', canal_id: 'cn_a', texto: 'Aviso {{protocolo}}: {{mensagem}}',
    variaveis: [{ nome: 'protocolo', obrigatoria: true }, { nome: 'mensagem', obrigatoria: true }] })).corpo;
  const tk = { token: (await admin(A, `/modelos/${md.id}/tokens`, 'POST', { apelido: 'Grupo' })).corpo.token };
  const item = [{ modelo: 'aviso_grupo', destino: { tipo: 'grupo', codigo: 'grupo_suporte' }, variaveis: { protocolo: '7', mensagem: 'Pelo modelo' } }];
  const negado = await lote(tk, item, 'aut-mod-0001');
  assert.equal(negado.status, 422, 'a aplicação ERP está autorizada, mas isso não vale para o token do modelo');
  assert.match(negado.corpo.itens[0].erro.mensagem, /o modelo está autorizad/);
  const aut = await admin(A, '/grupos-integracao/cwg_a/autorizacoes', 'POST', { modelo_id: md.id });
  assert.equal(aut.status, 201);
  const ok = await lote(tk, item, 'aut-mod-0002');
  assert.equal(ok.status, 202, JSON.stringify(ok.corpo));
  // Revogada depois do aceite e antes do despacho: não sai.
  const idAut = aut.corpo.autorizacoes.find(a => a.tipo === 'modelo').id;
  assert.equal((await admin(A, `/grupos-integracao/cwg_a/autorizacoes/${idAut}`, 'DELETE')).status, 200);
  retomar();
  await rodada();
  assert.equal(enviados.length, 0);
  const envio = db.prepare('SELECT estado FROM mensagens WHERE id = ?').get(ok.corpo.itens[0].envios[0].id);
  assert.equal(envio.estado, 'falhou');
  assert.match(JSON.stringify((await consultar(tk, ok.corpo.lote_id)).corpo.itens[0]), /autoriza/);
});

test('grupo em canal de teste: a API não envia (aceite recusa e despacho derruba); pessoa da lista segue valendo', async () => {
  const paraGrupo = [{ canal: 'cn_a', destino: { tipo: 'grupo', codigo: 'grupo_suporte' }, texto: 'Teste' }];
  db.prepare("UPDATE canais SET envio_modo = 'teste', numeros_teste = ? WHERE id = 'cn_a'").run(JSON.stringify([CLIENTE]));
  try {
    const r = await lote(A, [...paraGrupo, { canal: 'cn_a', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'Pessoa da lista' }], 'teste-grp-0001');
    assert.equal(r.status, 202);
    assert.deepEqual(r.corpo.itens.map(i => i.situacao), ['recusado', 'aceito']);
    assert.equal(r.corpo.itens[0].erro.codigo, 'sem_permissao');
    assert.match(r.corpo.itens[0].erro.mensagem, /modo de teste/);
    assert.ok(r.corpo.itens[0].erro.campos.destino);
  } finally { db.prepare("UPDATE canais SET envio_modo = 'qualquer', numeros_teste = '[]' WHERE id = 'cn_a'").run(); }
  // Aceito com o canal liberado; o canal volta a teste antes de sair.
  const ok = await lote(A, paraGrupo, 'teste-grp-0002');
  assert.equal(ok.status, 202);
  db.prepare("UPDATE canais SET envio_modo = 'teste' WHERE id = 'cn_a'").run();
  try {
    retomar();
    await rodada(3);
    assert.ok(!enviados.some(e => e.destinatario.tipo === 'grupo'));
    assert.equal(estado(ok.corpo.itens[0].envios[0].id), 'falhou');
    assert.match(JSON.stringify((await consultar(A, ok.corpo.lote_id)).corpo.itens[0]), /modo de teste/);
  } finally { db.prepare("UPDATE canais SET envio_modo = 'qualquer' WHERE id = 'cn_a'").run(); }
});

test('anexos: legenda no primeiro, ordem garantida, parte seguinte espera nova tentativa e cai se a anterior falhar', async () => {
  const r = await lote(A, [
    { id_mensagem: 'anx-1', canal: 'cn_a', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'Segue o relatório',
      arquivos: [{ nome: 'print.png', base64: PNG }, { nome: 'relatorio.pdf', base64: PDF }] },
    { id_mensagem: 'anx-2', canal: 'cn_a', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'x'.repeat(1500), arquivos: [{ base64: PDF }] },
    { id_mensagem: 'anx-3', canal: 'cn_a', destino: { tipo: 'telefone', numero: CLIENTE }, arquivos: [{ base64: Buffer.from('MZ' + 'a'.repeat(300)).toString('base64') }] },
  ], 'anexos-0001');
  assert.equal(r.status, 202);
  const [um, dois, tres] = r.corpo.itens;
  assert.deepEqual(um.envios.map(e => e.tipo), ['imagem', 'documento']);
  assert.deepEqual(dois.envios.map(e => e.tipo), ['texto', 'documento'], 'texto longo sai antes, sem legenda');
  assert.equal(tres.situacao, 'recusado');
  assert.equal(tres.erro.codigo, 'tipo_nao_suportado');

  // 1ª parte do item 1 com erro temporário: a 2ª não pode passar na frente.
  let primeira = true;
  responder = (env) => (env.id === um.envios[0].id && primeira ? (primeira = false, { ok: false, tipo: 'temporario', mensagem: 'Oscilou.' }) : null);
  retomar();
  await rodada();
  assert.equal(estado(um.envios[0].id), 'aguardando');
  await rodada(4);
  const ordem = enviados.filter(e => um.envios.some(x => x.id === e.id)).map(e => e.id);
  assert.deepEqual(ordem, [um.envios[0].id, um.envios[0].id, um.envios[1].id], 'a 2ª parte só saiu depois da 1ª');
  assert.equal(enviados.find(e => e.id === um.envios[0].id && e.arquivo).legenda, 'Segue o relatório');

  // Item 2: a 1ª parte (texto) falha de vez → a 2ª não sai e o item fica "falhou".
  pausar();
  const r2 = await lote(A, [{ canal: 'cn_a', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'y'.repeat(1500), arquivos: [{ base64: PDF }] }], 'anexos-0002');
  const [p1, p2] = r2.corpo.itens[0].envios;
  responder = (env) => (env.id === p1.id ? { ok: false, tipo: 'permanente', mensagem: 'Número não encontrado no WhatsApp.' } : null);
  retomar();
  enviados.length = 0;
  await rodada(4);
  assert.equal(estado(p1.id), 'falhou');
  assert.equal(estado(p2.id), 'falhou');
  assert.equal(enviados.some(e => e.id === p2.id), false);
  assert.match(db.prepare('SELECT detalhe FROM mensagem_estados WHERE mensagem_id = ? ORDER BY id DESC').get(p2.id).detalhe, /parte 1/);
});

test('resultado desconhecido não é reenviado; reinício no meio do envio vira "desconhecida"', async () => {
  const r = await lote(A, [{ canal: 'cn_a', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'z'.repeat(1500), arquivos: [{ base64: PDF }] }], 'incerto-0001');
  const [p1, p2] = r.corpo.itens[0].envios;
  responder = () => ({ ok: false, tipo: 'desconhecido', mensagem: 'Sem confirmação.' });
  retomar();
  await rodada(3);
  assert.equal(estado(p1.id), 'desconhecida');
  assert.equal(estado(p2.id), 'falhou');
  assert.equal(enviados.filter(e => e.id === p1.id).length, 1, 'nunca reenviado sozinho');
  assert.equal((await consultar(A, r.corpo.lote_id)).corpo.itens[0].resultado, 'incerto');

  // Reinício: parte "encaminhada" sem id do provedor.
  pausar();
  const r2 = await lote(A, [{ canal: 'cn_a', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'w'.repeat(1500), arquivos: [{ base64: PDF }] }], 'reinicio-0001');
  const [q1, q2] = r2.corpo.itens[0].envios;
  db.prepare("UPDATE mensagens SET estado = 'encaminhada' WHERE id = ?").run(q1.id);
  const novo = new Despachante({ db, supervisor: { filhos: new Map(), enviar: async () => ({ ok: true }), log() {} }, emitir: () => {} });
  novo._recuperarAposQueda();
  assert.equal(estado(q1.id), 'desconhecida');
  assert.equal(estado(q2.id), 'falhou');
});

test('canal parado, envio desligado e URL interna: item recusado com o código do contrato', async () => {
  const r = await lote(A, [
    { canal: 'cn_a_parado', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'a' },
    { canal: 'cn_a_desligado', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'b' },
    { canal: 'cn_a', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'c', arquivos: [{ url: 'https://127.0.0.1/x.pdf' }] },
    { canal: 'cn_b', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'canal de outra empresa' },
  ], 'canais-0001');
  assert.equal(r.status, 422);
  assert.deepEqual(r.corpo.itens.map(i => i.erro.codigo), ['canal_desconectado', 'envio_desligado', 'destino_bloqueado', 'canal_nao_autorizado']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM lotes WHERE chave = ?').get('canais-0001').n, 0, 'nada gravado');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM midias WHERE direcao = 'saida' AND id NOT IN (SELECT midia_id FROM mensagens WHERE midia_id IS NOT NULL)").get().n, 0, 'nenhum arquivo órfão');
});

test('idempotência: repetição devolve a mesma resposta sem novo envio; outro corpo = 409; 422 libera a chave', async () => {
  const itens = [{ id_mensagem: 'idem', canal: 'cn_a', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'Uma vez', arquivos: [{ base64: PNG }] }];
  const r1 = await lote(A, itens, 'idem-0001');
  const r2 = await lote(A, itens, 'idem-0001');
  assert.equal(r2.status, 202);
  assert.equal(r2.headers.get('idempotent-replayed'), 'true');
  assert.deepEqual(r2.corpo, r1.corpo);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM lote_itens WHERE referencia_externa = ?').get('idem').n, 1);
  assert.equal((await lote(A, [{ ...itens[0], texto: 'Outro' }], 'idem-0001')).status, 409);

  const ruim = [{ canal: 'cn_a', destino: { tipo: 'telefone', numero: '123' }, texto: 'x' }];
  assert.equal((await lote(A, ruim, 'idem-0002')).status, 422);
  const certo = await lote(A, [{ ...ruim[0], destino: { tipo: 'telefone', numero: CLIENTE } }], 'idem-0002');
  assert.equal(certo.status, 202, 'mesma chave depois de 422');

  // Vencida (24 h): a chave volta a valer e o lote antigo continua para auditoria.
  db.prepare("UPDATE lotes SET criado_em = '2000-01-01T00:00:00.000Z' WHERE chave = 'idem-0001'").run();
  const depois = await lote(A, [{ ...itens[0], texto: 'Outro' }], 'idem-0001');
  assert.equal(depois.status, 202);
  assert.notEqual(depois.corpo.lote_id, r1.corpo.lote_id);
  assert.equal(db.prepare('SELECT chave FROM lotes WHERE id = ?').get(r1.corpo.lote_id).chave, null);
});

test('isolamento: modelo, grupo e lote de outra empresa não existem para a aplicação ou a tela', async () => {
  const r = await lote(B, [
    { modelo: 'aviso_geral', destino: { tipo: 'telefone', numero: CLIENTE }, variaveis: { protocolo: '1', mensagem: 'x' } },
    { canal: 'cn_b', destino: { tipo: 'grupo', id: 'cwg_a' }, texto: 'x' },
    { canal: 'cn_b', destino: { tipo: 'grupo', codigo: 'grupo_suporte' }, texto: 'x' },
  ], 'iso-0001');
  assert.equal(r.status, 422);
  assert.deepEqual(r.corpo.itens.map(i => i.erro.codigo), ['nao_encontrado', 'nao_encontrado', 'nao_encontrado']);
  const deA = db.prepare('SELECT id FROM lotes WHERE empresa_id = ? LIMIT 1').get(A.id).id;
  assert.equal((await consultar(B, deA)).status, 404);
  assert.equal((await admin(B, `/lotes/${deA}`)).status, 404);
  assert.equal((await admin(B, `/modelos/${A.modelo}`)).status, 404);
  assert.equal((await admin(B, '/grupos-integracao/cwg_a', 'PUT', { codigo: 'roubo' })).status, 404);
});

test('modelo editado depois do aceite: item guarda o texto e a versão; novo lote usa a versão nova', async () => {
  const r1 = await lote(A, [{ modelo: 'aviso_geral', destino: { tipo: 'telefone', numero: CLIENTE }, variaveis: { protocolo: '7', mensagem: 'Antes' } }], 'versao-0001');
  const e = await admin(A, `/modelos/${A.modelo}`, 'PUT', { texto: 'Protocolo {{protocolo}}: {{mensagem}}\n{{retorno}}' });
  assert.equal(e.status, 200);
  assert.equal(e.corpo.versao, 2);
  assert.equal((await admin(A, `/modelos/${A.modelo}`, 'PUT', { codigo: 'outro' })).status, 400, 'código não muda');
  const antigo = db.prepare('SELECT conteudo, modelo_versao FROM lote_itens WHERE id = ?').get(r1.corpo.itens[0].item_id);
  assert.deepEqual(antigo, { conteudo: '*Protocolo:* 7\n*Mensagem:* Antes', modelo_versao: 1 });
  const r2 = await lote(A, [{ modelo: 'aviso_geral', destino: { tipo: 'telefone', numero: CLIENTE }, variaveis: { protocolo: '8', mensagem: 'Depois' } }], 'versao-0002');
  const novo = db.prepare('SELECT conteudo, modelo_versao FROM lote_itens WHERE id = ?').get(r2.corpo.itens[0].item_id);
  assert.deepEqual(novo, { conteudo: 'Protocolo 8: Depois', modelo_versao: 2 });
  const det = (await admin(A, `/modelos/${A.modelo}`)).corpo;
  assert.deepEqual(det.versoes.map(v => v.versao), [2, 1]);
  const prev = await admin(A, '/modelos/previa', 'POST', { texto: 'Oi {{nome}}', variaveis: [{ nome: 'nome', exemplo: 'Ana' }] });
  assert.deepEqual(prev.corpo, { texto: 'Oi Ana' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM mensagens WHERE conteudo = ?').get('Oi Ana').n, 0, 'prévia não envia');
  assert.ok(db.prepare("SELECT 1 FROM auditoria WHERE acao = 'modelo.alterado' AND resumo LIKE '%versão 1 → 2%'").get());

  // Só as 10 últimas versões ficam na base; o item já enviado não depende delas. A última volta ao texto da v2.
  const textoV2 = 'Protocolo {{protocolo}}: {{mensagem}}\n{{retorno}}';
  for (let v = 3; v <= 12; v++) {
    const s = await admin(A, `/modelos/${A.modelo}`, 'PUT', { texto: v < 12 ? `Protocolo {{protocolo}}: {{mensagem}} (v${v})\n{{retorno}}` : textoV2 });
    assert.equal(s.corpo.versao, v);
  }
  const depois = (await admin(A, `/modelos/${A.modelo}`)).corpo;
  assert.deepEqual(depois.versoes.map(v => v.versao), [12, 11, 10, 9, 8, 7, 6, 5, 4, 3], 'ficam as 10 últimas');
  assert.deepEqual(db.prepare('SELECT conteudo, modelo_versao FROM lote_itens WHERE id = ?').get(r1.corpo.itens[0].item_id),
    { conteudo: '*Protocolo:* 7\n*Mensagem:* Antes', modelo_versao: 1 }, 'envio antigo guarda o próprio texto');
  assert.ok(db.prepare("SELECT 1 FROM auditoria WHERE acao = 'modelo.alterado' AND resumo LIKE '%apagada(s), ficam as 10 últimas%'").get());
});

test('auditoria e limpeza: tela mostra o conteúdo; apagar o envio limpa o texto e os nomes do item', async () => {
  const r = await lote(A, [{ id_mensagem: 'limpa', canal: 'cn_a', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'Confidencial', arquivos: [{ nome: 'segredo.png', base64: PNG }] }], 'limpa-0001');
  const tela = (await admin(A, `/lotes/${r.corpo.lote_id}`)).corpo;
  assert.equal(tela.itens[0].conteudo, 'Confidencial');
  assert.equal(tela.itens[0].arquivos[0].nome, 'segredo.png');
  assert.deepEqual([tela.enviado_por.tipo, tela.enviado_por.nome], ['aplicacao', 'ERP']);
  const lista = (await admin(A, '/lotes?id_mensagem=limpa')).corpo;
  assert.equal(lista.itens.length, 1);
  db.prepare('DELETE FROM mensagens WHERE lote_item_id = ?').run(tela.itens[0].item_id);
  const item = db.prepare('SELECT conteudo, arquivos, limpo_em FROM lote_itens WHERE id = ?').get(tela.itens[0].item_id);
  assert.equal(item.conteudo, null);
  assert.ok(item.limpo_em);
  assert.equal(JSON.parse(item.arquivos)[0].nome, undefined);
  assert.equal((await consultar(A, r.corpo.lote_id)).corpo.itens[0].resultado, 'removido');
});

test('rotinas: sem talk-modelos/talk-envios-api a tela recusa; fila cheia recusa só o item', async () => {
  // Administrador de B vira auditor (papel sem talk-modelos) e deixa de ser da plataforma.
  db.prepare("UPDATE usuarios SET administrador_plataforma = 0 WHERE telefone = '5565999990002'").run();
  db.prepare("UPDATE membros SET papel = 'auditor' WHERE empresa_id = ?").run(B.id);
  const semRotina = await admin(B, '/modelos');
  assert.equal(semRotina.status, 403);
  assert.equal((await admin(B, '/lotes')).status, 200, 'auditor acompanha os envios');

  const t = agoraIso();
  const ins = db.prepare(`INSERT INTO mensagens (id, empresa_id, canal_id, origem, destino, tipo, conteudo, estado, criada_em, atualizada_em)
    VALUES (?, ?, 'cn_a', 'api', '5565999990010', 'texto', 'x', 'aguardando', ?, ?)`);
  db.transaction(() => { for (let i = 0; i < LIMITES.filaPorCanal; i += 1) ins.run(`msg_fila_${i}`, A.id, t, t); })();
  const r = await lote(A, [{ canal: 'cn_a', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'cheia' }], 'fila-0001');
  assert.equal(r.status, 422);
  assert.equal(r.corpo.itens[0].erro.codigo, 'fila_cheia');
  db.prepare("DELETE FROM mensagens WHERE id LIKE 'msg_fila_%'").run();
});

test('Guia: os JSONs do exemplo do SoftExpert (data-exemplo-lote) são aceitos exatamente como estão', async () => {
  const guia = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'guia.html'), 'utf8');
  const exemplos = [...guia.matchAll(/<code[^>]*data-exemplo-lote="([^"]+)"[^>]*>([\s\S]*?)<\/code>/g)].map(m => ({ nome: m[1], json: m[2] }));
  assert.deepEqual(exemplos.map(e => e.nome), ['pessoa', 'grupo', 'lote']);

  // Cenário do Guia: msg_se_chamado criado pelo catálogo de modelos prontos, token do modelo
  // com apelido SoftExpert e grupo suporte_cliente_alfa liberado para a API.
  const opcoes = (await admin(A, '/modelos/opcoes')).corpo;
  assert.equal(opcoes.prontos.find(x => x.codigo === 'msg_se_chamado').ja_criado, false);
  const m = await admin(A, '/modelos', 'POST', { pronto: 'msg_se_chamado', canal_id: 'cn_a' });
  assert.equal(m.status, 201, JSON.stringify(m.corpo));
  assert.deepEqual([m.corpo.codigo, m.corpo.nome, m.corpo.versao], ['msg_se_chamado', 'Chamado do SoftExpert', 1]);
  assert.equal((await admin(A, '/modelos/opcoes')).corpo.prontos.find(x => x.codigo === 'msg_se_chamado').ja_criado, true);
  const repetido = await admin(A, '/modelos', 'POST', { pronto: 'msg_se_chamado', canal_id: 'cn_a' });
  assert.equal(repetido.status, 201);
  assert.equal(repetido.corpo.codigo, 'msg_se_chamado_2');
  const copia = await admin(A, '/modelos', 'POST', { copiar_de: m.corpo.id });
  assert.equal(copia.status, 201);
  assert.equal(copia.corpo.codigo, 'msg_se_chamado_3');
  assert.equal(copia.corpo.texto, m.corpo.texto);
  assert.notEqual((await admin(B, '/modelos', 'POST', { copiar_de: m.corpo.id })).status, 201);
  assert.equal((await admin(A, '/modelos', 'POST', { pronto: 'nao_existe', canal_id: 'cn_a' })).status, 400);
  const tokenSE = (await admin(A, `/modelos/${m.corpo.id}/tokens`, 'POST', { apelido: 'SoftExpert' })).corpo.token;
  const t = agoraIso();
  db.prepare(`INSERT INTO conversas_whatsapp (id, empresa_id, tipo, grupo_ref, nome, importacao, situacao, criada_em, atualizada_em)
    VALUES ('cwg_alfa', ?, 'grupo', '120363000000000002@g.us', 'Suporte — Cliente Alfa', 'corporativa', 'ativa', ?, ?)`).run(A.id, t, t);
  db.prepare("INSERT INTO conversa_canais (conversa_whatsapp_id, canal_id, participa, observa, primeira_vez_em, ultima_vez_em) VALUES ('cwg_alfa', 'cn_a', 1, 1, ?, ?)").run(t, t);
  assert.equal((await admin(A, '/grupos-integracao/cwg_alfa', 'PUT', { codigo: 'suporte_cliente_alfa', api_liberado: true })).status, 200);
  assert.equal((await admin(A, '/grupos-integracao/cwg_alfa/autorizacoes', 'POST', { modelo_id: m.corpo.id })).status, 201, 'Guia: autorizar o modelo no grupo');

  for (const [i, e] of exemplos.entries()) {
    const corpo = JSON.parse(e.json.replace('CONTEUDO_BASE64_DO_ARQUIVO', PDF));
    const r = await http_('/api/v1/lotes', { metodo: 'POST', corpo, token: tokenSE, chave: `se-36901-ret-000${i + 3}` });
    assert.equal(r.status, 202, `${e.nome}: ${JSON.stringify(r.corpo)}`);
    assert.equal(r.corpo.resumo.recusados, 0, e.nome);
  }
  // OpenAPI (docs/openapi-v1.yaml): os exemplos de POST /lotes vão à API real como estão; só o canal de
  // exemplo (cn_suporte) vira o canal deste teste. Modelo → token do modelo; texto pronto → token geral.
  const openapi = fs.readFileSync(path.join(__dirname, '..', 'docs', 'openapi-v1.yaml'), 'utf8');
  const doOpenapi = [...openapi.matchAll(/# exemplo-lote: (\w+)[^\n]*\r?\n\s*value: (\{.*\})\r?$/gm)].map(m => ({ nome: m[1], json: m[2] }));
  assert.deepEqual(doOpenapi.map(e => e.nome), ['modeloParaPessoa', 'modeloParaGrupo', 'textoComArquivo']);
  for (const [i, e] of doOpenapi.entries()) {
    const corpo = JSON.parse(e.json.replace('CONTEUDO_BASE64_DO_ARQUIVO', PDF).replace('"cn_suporte"', '"cn_a"'));
    const token = corpo.mensagens.some(x => x.modelo) ? tokenSE : A.token;
    const r = await http_('/api/v1/lotes', { metodo: 'POST', corpo, token, chave: `openapi-exemplo-000${i}` });
    assert.equal(r.status, 202, `OpenAPI ${e.nome}: ${JSON.stringify(r.corpo)}`);
    assert.equal(r.corpo.resumo.recusados, 0, `OpenAPI ${e.nome}`);
  }
  const semRetorno = db.prepare("SELECT conteudo FROM lote_itens WHERE referencia_externa = 'SE-36901-4'").get().conteudo;
  assert.equal(semRetorno, '*Chamado:* 36901\n*Cliente:* Empresa Exemplo\n*Usuário:* Maria Silva\n*Descrição:* Erro ao acessar o sistema');
  const comPdf = db.prepare("SELECT m.tipo, m.conteudo FROM mensagens m JOIN lote_itens i ON i.id = m.lote_item_id WHERE i.referencia_externa = 'SE-36901-5'").all();
  assert.deepEqual(comPdf.map(x => x.tipo), ['documento'], 'texto vai como legenda do PDF');
});

test('modelo pronto de notícias aceita pessoa e grupo autorizado pela aplicação', async () => {
  const opcoes = (await admin(A, '/modelos/opcoes')).corpo;
  assert.ok(opcoes.prontos.some(x => x.codigo === 'msg_iaservice_noticia'));
  const criado = await admin(A, '/modelos', 'POST', { pronto: 'msg_iaservice_noticia', canal_id: 'cn_a' });
  assert.equal(criado.status, 201, JSON.stringify(criado.corpo));
  const autorizacao = await admin(A, '/grupos-integracao/cwg_alfa/autorizacoes', 'POST', { aplicacao_id: A.app });
  assert.equal(autorizacao.status, 201, JSON.stringify(autorizacao.corpo));
  const variaveis = { sistema: 'TOTVS Protheus', titulo: 'Atualização fiscal', url: 'https://exemplo.com/noticia' };
  const corpo = { mensagens: [
    { id_mensagem: 'noticia-pessoa', modelo: 'msg_iaservice_noticia', destino: { tipo: 'telefone', numero: CLIENTE }, variaveis },
    { id_mensagem: 'noticia-grupo', modelo: 'msg_iaservice_noticia', destino: { tipo: 'grupo', codigo: 'suporte_cliente_alfa' }, variaveis },
  ] };
  const resposta = await http_('/api/v1/lotes', { metodo: 'POST', token: A.token, chave: 'noticias-modelo-0001', corpo });
  assert.equal(resposta.status, 202, JSON.stringify(resposta.corpo));
  assert.equal(resposta.corpo.resumo.aceitos, 2);
  assert.ok(resposta.corpo.itens.every(item => item.envios[0].id));
});

test('codificação: ISO-8859-1 declarado chega com acentos certos; ISO-8859-1 sem declarar é recusado (nunca vai corrompido)', async () => {
  const json = JSON.stringify({ mensagens: [{ id_mensagem: 'latin', canal: 'cn_a', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'Usuário: João — ação concluída' }] });
  const enviar = (ct, chave) => fetch(`${base}/api/v1/lotes`, { method: 'POST', body: Buffer.from(json.replace('—', '-'), 'latin1'),
    headers: { 'Content-Type': ct, Authorization: `Bearer ${A.token}`, 'Idempotency-Key': chave } });
  const ok = await enviar('application/json; charset=ISO-8859-1', 'latin-0001');
  assert.equal(ok.status, 202);
  assert.equal(db.prepare("SELECT conteudo FROM lote_itens WHERE referencia_externa = 'latin'").get().conteudo, 'Usuário: João - ação concluída');
  const semDeclarar = await enviar('application/json', 'latin-0002');
  assert.equal(semDeclarar.status, 400);
  assert.match((await semDeclarar.json()).erro.mensagem, /UTF-8/);
  const outro = await enviar('application/json; charset=shift_jis', 'latin-0003');
  assert.equal(outro.status, 415);
});

test('token do modelo: vários por modelo com apelido; só envia o próprio modelo; geral continua valendo; revogado = 401', async () => {
  const gerar = (apelido) => admin(A, `/modelos/${A.modelo}/tokens`, 'POST', { apelido });
  const se = await gerar('SoftExpert');
  assert.equal(se.status, 201);
  assert.match(se.corpo.token, /^tk_live_/);
  assert.equal(se.corpo.registro.apelido, 'SoftExpert');
  assert.equal((await gerar('SoftExpert')).status, 409, 'apelido repetido no modelo');
  const portal = (await gerar('Portal')).corpo;
  const lista = (await admin(A, `/modelos/${A.modelo}/tokens`)).corpo.itens;
  assert.deepEqual(lista.map(t => t.apelido).sort(), ['Portal', 'SoftExpert']);
  assert.ok(lista.every(t => !('token' in t) && !('token_hash' in t) && !('token_cifrado' in t)), 'lista nunca traz o token completo');
  // Olho: revela o completo (cifrado no banco), registra na auditoria; token antigo sem cópia = 409.
  const tokSE = lista.find(t => t.apelido === 'SoftExpert');
  assert.equal(tokSE.pode_ver, true);
  assert.ok(!db.prepare('SELECT token_cifrado FROM modelo_tokens WHERE id = ?').get(tokSE.id).token_cifrado.includes(se.corpo.token), 'no banco cifrado');
  const visto = await admin(A, `/modelos/${A.modelo}/tokens/${tokSE.id}/revelar`, 'POST', {});
  assert.equal(visto.status, 200);
  assert.equal(visto.corpo.token, se.corpo.token);
  assert.ok(db.prepare("SELECT 1 FROM auditoria WHERE acao = 'modelo.token_visualizado'").get(), 'ver fica na auditoria');
  const tokPortal = lista.find(t => t.apelido === 'Portal');
  db.prepare('UPDATE modelo_tokens SET token_cifrado = NULL WHERE id = ?').run(tokPortal.id); // como um token anterior à migração 23
  assert.equal((await admin(A, `/modelos/${A.modelo}/tokens/${tokPortal.id}/revelar`, 'POST', {})).status, 409);
  assert.equal((await admin(A, `/modelos/${A.modelo}/tokens`)).corpo.itens.find(t => t.id === tokPortal.id).pode_ver, false);
  db.prepare("UPDATE membros SET papel = 'admin_empresa' WHERE empresa_id = ?").run(B.id);
  assert.equal((await admin(B, `/modelos/${A.modelo}/tokens/${tokSE.id}/revelar`, 'POST', {})).status, 404, 'outra empresa não vê');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM modelo_tokens WHERE token_hash = ?').get(se.corpo.token).n, 0, 'no banco só o hash');

  const TK = { token: se.corpo.token };
  const pessoa = { tipo: 'telefone', numero: CLIENTE };
  const ok = await lote(TK, [{ modelo: 'aviso_geral', destino: pessoa, variaveis: { protocolo: '1', mensagem: 'Pelo token do modelo' } }], 'tkmod-0001');
  assert.equal(ok.status, 202, JSON.stringify(ok.corpo));
  const r = await lote(TK, [
    { modelo: 'aviso_geral', destino: pessoa, variaveis: { protocolo: '2', mensagem: 'ok' } },
    { canal: 'cn_a', destino: pessoa, texto: 'texto livre' },
    { modelo: 'chamado_retorno', destino: pessoa, variaveis: {} },
  ], 'tkmod-0002');
  assert.equal(r.status, 202);
  assert.deepEqual(r.corpo.itens.map(i => i.situacao), ['aceito', 'recusado', 'recusado']);
  assert.deepEqual(r.corpo.itens.slice(1).map(i => [i.erro.codigo, i.erro.repetir]), [['token_nao_autorizado', 'nao_repetir'], ['token_nao_autorizado', 'nao_repetir']]);
  // Só lotes; outras rotas da API recusam.
  const outra = await http_('/api/v1/mensagens', { metodo: 'POST', token: TK.token, chave: 'tkmod-0003', corpo: { canal: 'cn_a', para: CLIENTE, texto: 'x' } });
  assert.equal(outra.status, 403);
  assert.equal(outra.corpo.erro.codigo, 'token_nao_autorizado');
  // Cada token só vê os próprios lotes; a tela mostra quem enviou.
  assert.equal((await consultar(TK, ok.corpo.lote_id)).status, 200);
  assert.equal((await consultar({ token: portal.token }, ok.corpo.lote_id)).status, 404);
  assert.equal((await consultar(A, ok.corpo.lote_id)).status, 404, 'token geral não vê lote do token do modelo');
  const tela = (await admin(A, `/lotes/${ok.corpo.lote_id}`)).corpo;
  assert.deepEqual([tela.enviado_por.tipo, tela.enviado_por.nome], ['token_modelo', 'aviso_geral · SoftExpert']);
  // Histórico de mensagens também mostra quem enviou (antes saía "Sem aplicação").
  const msgId = db.prepare('SELECT m.id FROM mensagens m JOIN lote_itens li ON li.id = m.lote_item_id WHERE li.lote_id = ?').get(ok.corpo.lote_id).id;
  const detalhe = (await admin(A, `/mensagens/${msgId}`)).corpo;
  assert.deepEqual(detalhe.aplicacao, { id: null, nome: 'aviso_geral · SoftExpert', tipo: 'token_modelo' });
  const listaMsg = (await admin(A, '/mensagens?limite=200')).corpo.itens.find(m => m.id === msgId);
  assert.equal(listaMsg?.aplicacao?.nome, 'aviso_geral · SoftExpert');
  // Revogado: 401. Token de modelo de outra empresa não existe para esta.
  assert.equal((await admin(A, `/modelos/${A.modelo}/tokens/${se.corpo.registro.id}`, 'DELETE')).status, 200);
  assert.equal((await lote(TK, [{ modelo: 'aviso_geral', destino: pessoa, variaveis: { protocolo: '3', mensagem: 'x' } }], 'tkmod-0004')).status, 401);
  db.prepare("UPDATE membros SET papel = 'admin_empresa' WHERE empresa_id = ?").run(B.id); // um teste anterior o deixou auditor
  assert.equal((await admin(B, `/modelos/${A.modelo}/tokens`, 'POST', { apelido: 'Invasor' })).status, 404);
  assert.ok(db.prepare("SELECT 1 FROM auditoria WHERE acao = 'modelo.token_revogado'").get());
});

test('desc_lote e formato da resposta: mensagem em todo item, repetir em todo erro, busca pela referência', async () => {
  const r = await lote(A, [
    { id_mensagem: 'fmt-1', canal: 'cn_a', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'Oi' },
    { id_mensagem: 'fmt-2', canal: 'cn_a_parado', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'Oi' },
  ], 'fmt-00001', { corpo: { desc_lote: '2026-12-02 14:30:15', mensagens: [
    { id_mensagem: 'fmt-1', canal: 'cn_a', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'Oi' },
    { id_mensagem: 'fmt-2', canal: 'cn_a_parado', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'Oi' },
  ] } });
  assert.equal(r.status, 202, JSON.stringify(r.corpo));
  assert.equal(r.corpo.desc_lote, '2026-12-02 14:30:15');
  assert.equal(r.corpo.itens[0].mensagem, 'Aceito para envio: 1 envio na fila.');
  assert.match(r.corpo.itens[1].mensagem, /^Recusado: /);
  assert.equal(r.corpo.itens[1].erro.repetir, 'tentar_depois', 'canal parado: tentar depois');
  const c = (await consultar(A, r.corpo.lote_id)).corpo;
  assert.equal(c.desc_lote, '2026-12-02 14:30:15');
  assert.equal(c.itens[0].mensagem, 'Na fila ou sendo enviada.');
  const achados = (await http_(`/api/v1/lotes?desc_lote=${encodeURIComponent('2026-12-02 14:30:15')}`, { token: A.token })).corpo.itens;
  assert.deepEqual(achados.map(l => l.lote_id), [r.corpo.lote_id]);
  // Gerar a referência de novo numa nova tentativa muda o corpo: mesma chave = 409.
  const outra = await http_('/api/v1/lotes', { metodo: 'POST', token: A.token, chave: 'fmt-00001', corpo: { desc_lote: '2026-12-02 14:31:00', mensagens: [{ canal: 'cn_a', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'Oi' }] } });
  assert.equal(outra.status, 409);
  assert.equal(outra.corpo.erro.repetir, 'corrigir');
  assert.equal((await http_('/api/v1/lotes', { metodo: 'POST', token: A.token, chave: 'fmt-00002', corpo: { desc_lote: 5, mensagens: [] } })).status, 400);
  const semToken = await http_('/api/v1/lotes', { metodo: 'POST', chave: 'fmt-00003', corpo: { mensagens: [] } });
  assert.equal(semToken.corpo.erro.repetir, 'nao_repetir');
  const quebrado = await fetch(`${base}/api/v1/lotes`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${A.token}`, 'Idempotency-Key': 'fmt-00004' }, body: '{ "mensagens": [' });
  assert.equal(quebrado.status, 400);
  assert.deepEqual((await quebrado.json()).erro, { codigo: 'requisicao_invalida', mensagem: 'O corpo da requisição não é um JSON válido.', repetir: 'corrigir' });
});

test('modelo inativo: token do modelo recebe 403 com o motivo; lote recusado herda o "repetir" dos itens', async () => {
  const md = db.prepare("SELECT id FROM modelos_mensagem WHERE codigo = 'msg_se_chamado'").get();
  const tk = (await admin(A, `/modelos/${md.id}/tokens`, 'POST', { apelido: 'Teste inativo' })).corpo.token;
  await admin(A, `/modelos/${md.id}`, 'PUT', { situacao: 'inativo' });
  const r = await http_('/api/v1/lotes', { metodo: 'POST', token: tk, chave: 'inativo-0001', corpo: { mensagens: [{ modelo: 'msg_se_chamado', destino: { tipo: 'telefone', numero: CLIENTE }, variaveis: {} }] } });
  assert.equal(r.status, 403);
  assert.equal(r.corpo.erro.codigo, 'token_nao_autorizado');
  assert.match(r.corpo.erro.mensagem, /inativo/);
  await admin(A, `/modelos/${md.id}`, 'PUT', { situacao: 'ativo' });

  const parado = await lote(A, [{ canal: 'cn_a_parado', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'a' }], 'repetir-0001');
  assert.equal(parado.status, 422);
  assert.equal(parado.corpo.erro.repetir, 'tentar_depois', 'só canal parado: tentar depois');
});

test('Painel: movimento junta envios, pedidos da API e log do canal; filtros, permissões e indicadores da API', async () => {
  db.prepare("UPDATE membros SET papel = 'admin_empresa' WHERE empresa_id IN (?, ?)").run(A.id, B.id);
  retomar();
  const r = await lote(A, [
    { canal: 'cn_a', destino: { tipo: 'telefone', numero: CLIENTE }, texto: 'Movimento do painel' },
    { canal: 'cn_a', destino: { tipo: 'telefone', numero: '123' }, texto: 'número errado' },
  ], 'painel-mov-0001');
  assert.equal(r.status, 202);
  await rodada(3);
  db.prepare("INSERT INTO canal_log (canal_id, em, tipo, mensagem) VALUES ('cn_a', ?, 'received', 'Mensagem (texto) recebida de +55 65 9****-**01.')").run(agoraIso());
  db.prepare("INSERT INTO canal_log (canal_id, em, tipo, mensagem) VALUES ('cn_b', ?, 'received', 'Recebida na empresa B.')").run(agoraIso());

  const mov = await admin(A, '/painel/movimento');
  assert.equal(mov.status, 200, JSON.stringify(mov.corpo));
  const itens = mov.corpo.itens;
  const pedido = itens.find(i => i.id === `lote:${r.corpo.lote_id}`);
  assert.ok(pedido, 'pedido da API aparece');
  assert.deepEqual([pedido.situacao, pedido.gravidade, pedido.quem], ['parcial', 'aviso', 'ERP']);
  const envio = itens.find(i => i.tipo === 'envio' && i.origem === 'api');
  assert.ok(envio && envio.quem === 'ERP' && /•/.test(envio.para), 'envio com quem enviou e contato mascarado');
  assert.ok(!JSON.stringify(itens).includes('Movimento do painel'), 'texto da mensagem nunca vai no movimento');
  assert.ok(itens.some(i => i.tipo === 'recebida' && i.canal.id === 'cn_a'), 'recebida do canal da empresa');
  assert.ok(!itens.some(i => /empresa B/.test(i.resumo)), 'log de canal de outra empresa não aparece');
  assert.ok(itens.every((x, k) => k === 0 || itens[k - 1].em >= x.em), 'mais recente primeiro');

  const soApi = (await admin(A, '/painel/movimento?origem=api')).corpo.itens;
  assert.ok(soApi.length && soApi.every(i => i.origem === 'api'));
  const problemas = (await admin(A, '/painel/movimento?apenas_problemas=1')).corpo.itens;
  assert.ok(problemas.every(i => ['erro', 'aviso'].includes(i.gravidade)), JSON.stringify(problemas.map(i => i.gravidade)));
  const pagina = await admin(A, '/painel/movimento?limite=1');
  assert.equal(pagina.corpo.itens.length, 1);
  assert.ok(pagina.corpo.proximo, 'cursor para carregar mais');
  const seguinte = (await admin(A, `/painel/movimento?limite=1&antes=${encodeURIComponent(pagina.corpo.proximo)}`)).corpo.itens;
  assert.ok(seguinte.every(i => i.em < pagina.corpo.proximo));
  assert.equal((await admin(A, '/painel/movimento?de=2026-01-01&ate=2026-01-20')).status, 400, 'até 7 dias');
  assert.equal((await admin(A, '/painel/movimento?origem=xyz')).status, 400);

  // Indicadores: pedidos da API de hoje e pendência dos recusados.
  const painel = (await admin(A, '/painel')).corpo;
  assert.ok(painel.api_hoje.pedidos >= 1 && painel.api_hoje.itens_recusados >= 1);
  assert.ok(painel.pendencias.some(p => p.tipo === 'api_recusados'));
  assert.ok('entregues' in painel.mensagens_hoje);

  // Auditor sem talk-envios-api no IAHub não vê pedidos; sem talk-mensagens não vê o movimento.
  db.prepare("UPDATE usuarios SET administrador_plataforma = 0 WHERE telefone = '5565999990001'").run();
  db.prepare("UPDATE sessoes SET rotinas_hub = ? WHERE id IN (SELECT id FROM sessoes WHERE usuario_id IN (SELECT usuario_id FROM membros WHERE empresa_id = ?))")
    .run(JSON.stringify(['talk-painel', 'talk-mensagens']), A.id);
  const semApi = (await admin(A, '/painel/movimento')).corpo.itens;
  assert.ok(!semApi.some(i => i.tipo === 'lote'), 'sem talk-envios-api não vê pedidos');
  assert.ok(!('api_hoje' in (await admin(A, '/painel')).corpo));
  db.prepare("UPDATE sessoes SET rotinas_hub = ? WHERE id IN (SELECT id FROM sessoes WHERE usuario_id IN (SELECT usuario_id FROM membros WHERE empresa_id = ?))")
    .run(JSON.stringify(['talk-painel']), A.id);
  assert.equal((await admin(A, '/painel/movimento')).status, 403);
  db.prepare("UPDATE sessoes SET rotinas_hub = NULL WHERE id IN (SELECT id FROM sessoes WHERE usuario_id IN (SELECT usuario_id FROM membros WHERE empresa_id = ?))").run(A.id);
  db.prepare("UPDATE usuarios SET administrador_plataforma = 1 WHERE telefone = '5565999990001'").run();
});

test('aba Grupos do modelo: situação por grupo (pronto/pendente/não autorizado), lote com auditoria, permissões e isolamento', async () => {
  db.prepare("UPDATE membros SET papel = 'admin_empresa' WHERE empresa_id IN (?, ?)").run(A.id, B.id);
  db.prepare("UPDATE usuarios SET administrador_plataforma = 0 WHERE telefone = '5565999990001'").run();
  const t = agoraIso();
  // Grupo sem código e com o número do modelo (cn_a); grupo com código mas sem o número do modelo.
  db.prepare(`INSERT INTO conversas_whatsapp (id, empresa_id, tipo, grupo_ref, nome, importacao, situacao, criada_em, atualizada_em)
    VALUES ('cwg_m1', ?, 'grupo', '120363000000000901@g.us', 'Cliente Sem Código', 'corporativa', 'ativa', ?, ?),
           ('cwg_m2', ?, 'grupo', '120363000000000902@g.us', 'Cliente Fora', 'corporativa', 'ativa', ?, ?)`).run(A.id, t, t, A.id, t, t);
  db.prepare("INSERT INTO conversa_canais (conversa_whatsapp_id, canal_id, participa, observa, primeira_vez_em, ultima_vez_em) VALUES ('cwg_m1', 'cn_a', 1, 1, ?, ?)").run(t, t);
  db.prepare("UPDATE conversas_whatsapp SET codigo_integracao = 'cliente_fora', api_liberado = 1 WHERE id = 'cwg_m2'").run();
  await admin(A, '/grupos-integracao/cwg_a', 'PUT', { codigo: 'grupo_suporte', api_liberado: true });

  const md = db.prepare("SELECT id FROM modelos_mensagem WHERE codigo = 'aviso_geral'").get();
  const lista = async () => (await admin(A, `/modelos/${md.id}/grupos`)).corpo;
  const situacao = (r, id) => r.itens.find(g => g.id === id);
  // Revoga o que testes anteriores deixaram, para começar limpo.
  await admin(A, `/modelos/${md.id}/grupos/revogar`, 'POST', { grupos: ['cwg_a', 'cwg_m1', 'cwg_m2'] });

  let r = await lista();
  assert.equal(r.canal.id, 'cn_a');
  assert.ok(['cwg_a', 'cwg_m1', 'cwg_m2'].every(id => situacao(r, id).situacao === 'nao_autorizado'));

  const aut = await admin(A, `/modelos/${md.id}/grupos/autorizar`, 'POST', { grupos: ['cwg_a', 'cwg_m1', 'cwg_m2', 'cwg_a'] });
  assert.equal(aut.status, 200, JSON.stringify(aut.corpo));
  assert.equal(aut.corpo.autorizados, 3, 'repetido no pedido conta uma vez');
  r = aut.corpo;
  assert.equal(situacao(r, 'cwg_a').situacao, 'pronto');
  assert.deepEqual(situacao(r, 'cwg_m1').pendencias.map(p => p.codigo), ['sem_codigo', 'envios_pausados']);
  assert.deepEqual(situacao(r, 'cwg_m2').pendencias.map(p => p.codigo), ['canal_fora_do_grupo']);
  assert.equal(situacao(r, 'cwg_m2').situacao, 'pendente');
  // De novo: nada duplica.
  assert.equal((await admin(A, `/modelos/${md.id}/grupos/autorizar`, 'POST', { grupos: ['cwg_a'] })).corpo.ja_estavam, 1);
  const audit = db.prepare("SELECT COUNT(*) AS n FROM auditoria WHERE acao = 'grupo.api_autorizado' AND alvo_id IN ('cwg_a', 'cwg_m1', 'cwg_m2') AND resumo LIKE '%aviso_geral%'").get().n;
  assert.ok(audit >= 3, 'uma linha de auditoria por grupo');
  // O grupo pronto recebe mesmo: a regra da tela é a mesma do envio.
  const env = await lote({ token: (await admin(A, `/modelos/${md.id}/tokens`, 'POST', { apelido: 'Aba grupos' })).corpo.token },
    [{ modelo: 'aviso_geral', destino: { tipo: 'grupo', codigo: 'grupo_suporte' }, variaveis: { protocolo: '9', mensagem: 'ok' } },
     { modelo: 'aviso_geral', destino: { tipo: 'grupo', codigo: 'cliente_fora' }, variaveis: { protocolo: '9', mensagem: 'ok' } }], 'aba-grupos-0001');
  assert.deepEqual(env.corpo.itens.map(i => i.situacao), ['aceito', 'recusado'], 'pendente não recebe');
  // Canal em teste: o pronto vira pendente.
  db.prepare("UPDATE canais SET envio_modo = 'teste' WHERE id = 'cn_a'").run();
  assert.ok(situacao(await lista(), 'cwg_a').pendencias.some(p => p.codigo === 'canal_em_teste'));
  db.prepare("UPDATE canais SET envio_modo = 'qualquer' WHERE id = 'cn_a'").run();
  // Detalhe do grupo também mostra a pendência do número do modelo.
  const det = (await admin(A, '/grupos-integracao/cwg_m2')).corpo;
  assert.ok(det.autorizacoes.find(a => a.alvo_id === md.id).pendencias.some(p => p.codigo === 'canal_fora_do_grupo'));
  assert.ok(Array.isArray(det.canais));

  // Revogar em lote.
  const rev = await admin(A, `/modelos/${md.id}/grupos/revogar`, 'POST', { grupos: ['cwg_m1', 'cwg_m2'] });
  assert.equal(rev.corpo.revogados, 2);
  assert.equal(situacao(rev.corpo, 'cwg_m1').situacao, 'nao_autorizado');
  // Validação, isolamento (grupo de outra empresa derruba o pedido inteiro) e permissões.
  assert.equal((await admin(A, `/modelos/${md.id}/grupos/autorizar`, 'POST', { grupos: [] })).status, 400);
  db.prepare(`INSERT INTO conversas_whatsapp (id, empresa_id, tipo, grupo_ref, nome, importacao, situacao, criada_em, atualizada_em)
    VALUES ('cwg_b1', ?, 'grupo', '120363000000000903@g.us', 'Grupo da B', 'corporativa', 'ativa', ?, ?)`).run(B.id, t, t);
  assert.equal((await admin(A, `/modelos/${md.id}/grupos/autorizar`, 'POST', { grupos: ['cwg_m1', 'cwg_b1'] })).status, 404);
  assert.equal(situacao(await lista(), 'cwg_m1').situacao, 'nao_autorizado', 'nada gravado quando um grupo não existe');
  assert.equal((await admin(B, `/modelos/${md.id}/grupos`)).status, 404, 'modelo de outra empresa');
  const sessoesA = "SELECT id FROM sessoes WHERE usuario_id IN (SELECT usuario_id FROM membros WHERE empresa_id = ?)";
  db.prepare(`UPDATE sessoes SET rotinas_hub = ? WHERE id IN (${sessoesA})`).run(JSON.stringify(['talk-modelos']), A.id);
  assert.equal((await admin(A, `/modelos/${md.id}/grupos`)).status, 403, 'sem talk-canais não autoriza grupo');
  db.prepare(`UPDATE sessoes SET rotinas_hub = NULL WHERE id IN (${sessoesA})`).run(A.id);
  db.prepare("UPDATE usuarios SET administrador_plataforma = 1 WHERE telefone = '5565999990001'").run();
});

test('Enviar teste pela Prévia: envia pelo caminho da API como "Teste pela tela"; recusas voltam com o motivo (200)', async () => {
  const testar = (e, id, corpo) => admin(e, `/modelos/${id}/enviar-teste`, 'POST', corpo);
  const vars = { protocolo: '9', mensagem: 'Teste da tela' };
  {
    // Aceito: lote sem aplicação nem token, com o usuário que testou; envio na fila como os da API.
    const ok = await testar(A, A.modelo, { destino: { tipo: 'telefone', numero: CLIENTE }, variaveis: vars, desc_lote: 'TELA-1', id_mensagem: 'TELA-1' });
    assert.equal(ok.corpo.ok, true, JSON.stringify(ok.corpo));
    assert.equal(ok.corpo.resultado.resumo.aceitos, 1);
    const lote = db.prepare('SELECT * FROM lotes WHERE id = ?').get(ok.corpo.resultado.lote_id);
    assert.deepEqual([lote.aplicacao_id, lote.modelo_token_id, lote.referencia_lote], [null, null, 'TELA-1']);
    assert.ok(lote.teste_usuario_id);
    const item = db.prepare('SELECT * FROM lote_itens WHERE lote_id = ?').get(lote.id);
    assert.deepEqual([item.modelo_codigo, item.destino_tipo], ['aviso_geral', 'telefone']);
    assert.match(item.conteudo, /9: Teste da tela/);
    const det = (await admin(A, `/lotes/${lote.id}`)).corpo;
    assert.deepEqual(det.enviado_por, { tipo: 'teste_tela', id: null, nome: 'Teste pela tela · Admin' });
    const msg = db.prepare('SELECT id FROM mensagens WHERE lote_item_id = ?').get(item.id);
    assert.equal((await admin(A, `/mensagens/${msg.id}`)).corpo.aplicacao.nome, 'Teste pela tela · Admin', 'Histórico mostra quem testou');
    const aud = db.prepare("SELECT resumo FROM auditoria WHERE acao = 'modelo.teste_enviado' ORDER BY rowid DESC").get();
    assert.match(aud.resumo, /aceito$/);
    assert.ok(!aud.resumo.includes(CLIENTE.slice(1)), 'auditoria não guarda o número completo');

    // Recusas chegam com 200 e o motivo (o IIS da produção esconde o corpo dos 4xx).
    const falta = await testar(A, A.modelo, { destino: { tipo: 'telefone', numero: CLIENTE }, variaveis: { protocolo: '9' } });
    assert.equal(falta.status, 200);
    assert.equal(falta.corpo.ok, false);
    assert.equal(falta.corpo.http, 422);
    assert.equal(falta.corpo.resultado.erro.codigo, 'requisicao_invalida', 'mesmo corpo da API: motivo da única mensagem');
    assert.ok(falta.corpo.resultado.erro.campos['variaveis.mensagem']);
    assert.match(falta.corpo.resultado.itens[0].mensagem, /Recusado/);
    const semDdi = await testar(A, A.modelo, { destino: { tipo: 'telefone', numero: '65999990010' }, variaveis: vars });
    assert.equal(semDdi.corpo.ok, false);
    const grupo = await testar(A, A.modelo, { destino: { tipo: 'grupo', codigo: 'nao_existe' }, variaveis: vars });
    assert.equal(grupo.corpo.ok, false);
    // Outra empresa: o modelo não existe para ela.
    assert.equal((await testar(B, A.modelo, { destino: { tipo: 'telefone', numero: CLIENTE }, variaveis: vars })).status, 404);
  }
});

test('exclusão de modelo exige empresa e preserva modelos com uso registrado', async () => {
  const novo=await admin(A,'/modelos','POST',{codigo:'modelo_exclusao',nome:'Temporário',canal_id:'cn_a',texto:'Olá',variaveis:[]});
  assert.equal(novo.status,201,JSON.stringify(novo.corpo));
  assert.equal((await admin(B,`/modelos/${novo.corpo.id}`,'DELETE')).status,404);
  assert.equal((await admin(A,`/modelos/${novo.corpo.id}`,'DELETE')).status,204);
  assert.equal((await admin(A,`/modelos/${A.modelo}`,'DELETE')).status,409);
  const comToken=await admin(A,'/modelos','POST',{codigo:'modelo_com_token',nome:'Com token',canal_id:'cn_a',texto:'Olá',variaveis:[]});
  assert.equal(comToken.status,201);
  assert.equal((await admin(A,`/modelos/${comToken.corpo.id}/tokens`,'POST',{apelido:'Sistema'})).status,201);
  const impedida=await admin(A,`/modelos/${comToken.corpo.id}`,'DELETE');
  assert.equal(impedida.status,409);
  assert.match(impedida.corpo.erro.mensagem,/tokens/);
});

test('listas próprias isolam empresas e enviam a cada usuário pelo modelo com idempotência', async () => {
  const usuarioA = db.prepare('SELECT usuario_id FROM membros WHERE empresa_id=? LIMIT 1').get(A.id).usuario_id;
  const usuarioB = db.prepare('SELECT usuario_id FROM membros WHERE empresa_id=? LIMIT 1').get(B.id).usuario_id;
  const estrangeiro = await admin(A, '/listas-destinatarios', 'POST', {nome:'Não permitida',descricao:'',ativa:true,membros:[usuarioB]});
  assert.equal(estrangeiro.status,400);
  const criada = await admin(A, '/listas-destinatarios', 'POST', {nome:'Equipe de testes',descricao:'',ativa:true,membros:[usuarioA]});
  assert.equal(criada.status,201,JSON.stringify(criada.corpo));
  const id=criada.corpo.id;
  db.prepare('UPDATE usuarios SET administrador_plataforma=0 WHERE id=?').run(usuarioA);
  db.prepare('UPDATE sessoes SET rotinas_hub=? WHERE empresa_id=?').run(JSON.stringify(['talk-usuarios']),A.id);
  try {
    assert.equal((await admin(A,'/listas-destinatarios')).status,403, 'usuários sem a nova rotina não administram listas');
    db.prepare('UPDATE sessoes SET rotinas_hub=? WHERE empresa_id=?').run(JSON.stringify(['talk-listas-destinatarios']),A.id);
    assert.equal((await admin(A,'/listas-destinatarios')).status,200, 'a rotina própria libera listas');
  } finally { db.prepare('UPDATE sessoes SET rotinas_hub=NULL WHERE empresa_id=?').run(A.id); db.prepare('UPDATE usuarios SET administrador_plataforma=1 WHERE id=?').run(usuarioA); }
  assert.equal((await admin(B, `/listas-destinatarios/${id}`)).status,404);
  const listasA=await http_('/api/v1/listas-destinatarios',{token:A.token});
  assert.ok(listasA.corpo.itens.some(x=>x.id===id));
  assert.equal(JSON.stringify(listasA.corpo).includes('telefone'),false);
  assert.equal((await http_('/api/v1/listas-destinatarios',{token:B.token})).corpo.itens.some(x=>x.id===id),false);
  const corpo={modelo:'aviso_geral',variaveis:{protocolo:'123',mensagem:'Aviso',retorno:'OK'}};
  const enviar=(token,chave)=>http_(`/api/v1/listas-destinatarios/${id}/enviar`,{metodo:'POST',token,chave,corpo});
  const primeira=await enviar(A.token,'lista-teste-001');
  assert.equal(primeira.status,202,JSON.stringify(primeira.corpo));
  assert.equal(primeira.corpo.itens[0].situacao,'aceito');
  assert.ok(primeira.corpo.itens[0].mensagem_id);
  assert.equal(JSON.stringify(primeira.corpo).includes('telefone'),false);
  const repetida=await enviar(A.token,'lista-teste-001');
  assert.equal(repetida.corpo.itens[0].mensagem_id,primeira.corpo.itens[0].mensagem_id);
  const mensagemId=primeira.corpo.itens[0].mensagem_id;
  assert.equal((await http_(`/api/v1/mensagens/${mensagemId}/cancelar`,{metodo:'POST',token:B.token})).status,404);
  db.prepare("UPDATE mensagens SET estado='encaminhada' WHERE id=?").run(mensagemId);
  assert.equal((await http_(`/api/v1/mensagens/${mensagemId}/cancelar`,{metodo:'POST',token:A.token})).status,409);
  db.prepare("UPDATE mensagens SET estado='aguardando' WHERE id=?").run(mensagemId);
  const cancelada=await http_(`/api/v1/mensagens/${mensagemId}/cancelar`,{metodo:'POST',token:A.token});
  assert.equal(cancelada.status,200,JSON.stringify(cancelada.corpo));
  assert.equal(estado(mensagemId),'cancelada');
  assert.equal((await http_(`/api/v1/mensagens/${mensagemId}/cancelar`,{metodo:'POST',token:A.token})).status,409);
  assert.equal((await enviar(B.token,'lista-teste-002')).status,404);
  const recusada=await http_(`/api/v1/listas-destinatarios/${id}/enviar`,{metodo:'POST',token:A.token,chave:'lista-teste-erro',corpo:{...corpo,modelo:'modelo_inexistente'}});
  assert.equal(recusada.status,422);
  assert.equal(recusada.corpo.erro.detalhe.itens[0].nome,'Admin');
  assert.ok(recusada.corpo.erro.detalhe.itens[0].erro);
  assert.equal(JSON.stringify(recusada.corpo).includes('telefone'),false);
  db.prepare("UPDATE membros SET situacao='inativo' WHERE empresa_id=? AND usuario_id=?").run(A.id,usuarioA);
  try { const inativo=await enviar(A.token,'lista-teste-003'); assert.equal(inativo.status,400); assert.match(JSON.stringify(inativo.corpo),/inativ/); }
  finally { db.prepare("UPDATE membros SET situacao='ativo' WHERE empresa_id=? AND usuario_id=?").run(A.id,usuarioA); }
});
