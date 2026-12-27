'use strict';
// SoftExpert como componente comum: XML, resposta, conexão por empresa, gravação desligada e listas da
// porta de entrada. Banco em memória e envio de mentira: nada sai da máquina.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const Database = require('better-sqlite3');
const { SaxesParser } = require('saxes');
const R = path.join(__dirname, '..'), H = path.join(R, 'apps/IAHUB/backend');
const db = new Database(':memory:'); db.pragma('foreign_keys = ON');
const falso = (f, exports) => { f = require.resolve(f); require.cache[f] = { id: f, filename: f, loaded: true, exports }; };
falso(path.join(H, 'platform-store'), { getDB: () => db });
process.env.IAHUB_PLATFORM_CRYPTO_KEY = 'chave-de-teste';
const lib = require('../packages/integracoes'), se = require('../packages/softexpert');
const soapReal = (op, miolo) => `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><r:${op}Response xmlns:r="urn:workflow">${miolo}</r:${op}Response></s:Body></s:Envelope>`;
const CERTO = soapReal('x', '<Status>SUCCESS</Status><Code>1</Code><RecordID>000123</RecordID>');
const enviados = []; let destino = () => ({ ok: true, status: 200, corpo: CERTO, ms: 1, motivo: null, indeterminado: false });
lib.enviar = async (c, o) => { enviados.push({ ...c, opcoes: o }); return destino(c); };
const parametros = require(path.join(H, 'parametros/store')), executor = require(path.join(H, 'central-apis/executor')), banco = require(path.join(H, 'central-apis/banco')), porta = require(path.join(H, 'central-apis/porta-banco'));
const { APIS } = require(path.join(H, 'central-apis/catalogo'));
const SE = APIS.filter(a => a.fornecedor === 'softexpert'), exemplo = (id) => structuredClone(APIS.find(a => a.id === id).exemplos[0].corpo);
require(path.join(H, 'central-apis/softexpert-conexao')).origens.pasta = path.join(__dirname, 'nao-existe'); // sem herdar da base local
const CHAVE = 'eyJ.chave-de-teste.' + 'x'.repeat(700);
const salvar = (e, a) => { const r = parametros.salvar(e, { alteracoes: a }, { usuario: 't' }); return r; };
/** Árvore sem espaço nem prefixo, para comparar XML pelo significado. */
function arvore(xml) {
  const p = new SaxesParser({ xmlns: true }), pilha = [{ f: [], t: '' }];
  p.on('opentag', n => pilha.push({ n: `${n.uri}|${n.local}`, f: [], t: '' })); p.on('text', x => { pilha.at(-1).t += x; });
  p.on('closetag', () => { const n = pilha.pop(); pilha.at(-1).f.push(n.f.length ? [n.n, n.f] : [n.n, n.t]); });
  p.write(xml).close(); return pilha[0].f;
}
let servidor, url;
before(async () => { const app = express(); require(path.join(H, 'central-apis/porta')).registrar(app); await new Promise(ok => { servidor = app.listen(0, '127.0.0.1', ok); }); url = `http://127.0.0.1:${servidor.address().port}`; });
after(() => { servidor.closeAllConnections(); servidor.close(); });

test('as 11 operações estão na Central, prontas e públicas', () => {
  assert.equal(SE.length, 11); assert.equal(Object.keys(se.OPERACOES).length, 11);
  for (const a of SE) {
    assert.ok(executor.ehNativa(a.id) && a.pronta && a.publica.sim, a.id); assert.equal(executor.nativaLeitura(a.id), a.leitura, a.id);
    // O modelo mostrado na tela é o mesmo XML que sai.
    if (a.id === 'se-newTableRecord') continue; // este sai com as listas vazias que o serviço exige
    assert.deepEqual(arvore(se.montar(a.id.slice(3), exemplo(a.id))), arvore(lib.montar({ metodo: 'POST', formato: 'xml', corpo: a.modelo }, { base: 'https://a.com', dados: exemplo(a.id) }).corpo), a.id);
  }
});

test('XML igual ao que a Jaade envia hoje', () => {
  const j = require('../apps/IA Service/backend/services/softexpert-soap-client'), campos = { texto1: 'Ação & <teste> "ç" 😀', data1: '2026-12-27' }, lista = Object.entries(campos).map(([campo, valor]) => ({ campo, valor })), conteudo = Buffer.from('abc');
  const g = { workflow_id: '1', entidade: 'itsm', grade: 'rel', campos: lista }, gj = { workflowId: '1', mainEntityId: 'itsm', childRelationshipId: 'rel', campos };
  for (const [op, dados, xml] of [
    ['newWorkflowEditData', { processo: 'ITSM-02', titulo: 'Título', usuario: '9', entidade: 'itsm', campos: lista }, j.montarAberturaChamado({ titulo: 'Título', userId: '9', campos })],
    ['executeActivity', { workflow_id: '1', atividade: 'ATV-01', acao: 2, usuario: '9' }, j.montarExecucaoAbertura({ workflowId: '1', userId: '9' })],
    ['editEntityRecord', { workflow_id: '1', entidade: 'itsm', campos: lista }, j.montarEdicaoFormulario({ workflowId: '1', entityId: 'itsm', campos })],
    ['newChildEntityRecord', { ...g, arquivo: { campo: 'arquivo1', nome: 'A.TXT', conteudo: conteudo.toString('base64') } }, j.montarInclusaoGrid({ ...gj, arquivo: { campoId: 'arquivo1', nome: 'A.TXT', conteudo } })],
    ['editChildEntityRecord', { ...g, linha_oid: 'o' }, j.montarEdicaoGrid({ ...gj, childRecordOid: 'o' })],
    ['newAttachment', { workflow_id: '1', atividade: 'ATV-01', arquivo: 'A.TXT', conteudo: conteudo.toString('base64'), usuario: '9' }, j.montarAnexoAbertura({ workflowId: '1', nome: 'A.TXT', conteudo, userId: '9' })],
    ['newComment', { workflow_id: '1', texto: 'Olá', privado: 1 }, j.montarComentario({ workflowId: '1', texto: 'Olá', privado: true })],
    ['getWorkflow', { workflow_id: '1' }, j.montarConsultaWorkflow({ workflowId: '1' })],
    ['getTableRecord', { tabela: 't', campos: lista }, j.montarConsultaTabela({ tableId: 't', filtros: campos })],
  ]) assert.deepEqual(arvore(se.montar(op, dados)), arvore(xml), op);
  assert.ok(/^[\x00-\x7f]*$/.test(se.montar('newComment', { workflow_id: '1', texto: 'çã😀', privado: '0' })));
});

test('dado errado é recusado antes de sair', () => {
  const certo = exemplo('se-editEntityRecord');
  for (const [op, d, msg] of [
    ['cancelWorkflow', {}, /não permitida/], ['editEntityRecord', { ...certo, campos: [] }, /lista/], ['editEntityRecord', { ...certo, campos: [{ campo: 'a><b', valor: '1' }] }, /inválido/],
    ['editEntityRecord', { ...certo, campos: [{ campo: 'a', valor: '1' }, { campo: 'A', valor: '2' }] }, /repetido/], ['editEntityRecord', { ...certo, x: 1 }, /desconhecido/],
    ['getTableRecord', { tabela: 't', campos: [] }, /lista/], ['getTableRecord', { tabela: 't', campos: [{ campo: 'a', valor: ' ' }] }, /filtro/],
    ['newComment', { workflow_id: '1', texto: 'a' }, /privado/], ['executeActivity', { workflow_id: '1', atividade: 'A', acao: 'x' }, /botão/],
    ['newAttachment', { workflow_id: '1', atividade: 'A', arquivo: '../a.txt', conteudo: 'YWJj' }, /arquivo/], ['newAttachment', { workflow_id: '1', atividade: 'A', arquivo: 'a.txt', conteudo: 'não' }, /base64/],
  ]) assert.throws(() => se.montar(op, d), e => e.status === 400 && msg.test(e.message), op);
});

test('resposta: recusa clara, falta de confirmação e queda', async () => {
  const c = se.chamada({ origem: 'https://se.com', chave: 'k', operacao: 'newComment', dados: exemplo('se-newComment') });
  const caso = async (r, leitura = false) => { destino = () => ({ ok: true, status: 200, ms: 1, motivo: null, indeterminado: false, ...r }); const x = await se.enviar(c, { leitura }); return [x.ok, x.indeterminado]; };
  assert.deepEqual(await caso({ corpo: CERTO }), [true, false]);
  assert.deepEqual(await caso({ corpo: soapReal('x', '<Status>SUCCESS</Status><Code>3</Code>') }, true), [true, false]);
  assert.deepEqual(await caso({ corpo: soapReal('x', '<Status>FAILURE</Status><Code>-9</Code><Detail>Ana</Detail>') }), [false, false]);
  assert.deepEqual(await caso({ corpo: '<html/>' }), [false, true]);
  assert.deepEqual(await caso({ ok: false, status: 0, corpo: '', indeterminado: true }), [false, true]);
  destino = () => ({ ok: true, status: 200, corpo: CERTO, ms: 1, motivo: null, indeterminado: false });
  assert.throws(() => se.chamada({ origem: 'https://se.com/outro', chave: 'k', operacao: 'getWorkflow', dados: { workflow_id: '1' } }), /começo do endereço/);
  assert.throws(() => se.chamada({ origem: 'http://se.com', chave: 'k', operacao: 'getWorkflow', dados: { workflow_id: '1' } }), /https/);
});

test('Central: conexão por empresa, consulta liberada e gravação desligada por padrão', async () => {
  const ex = (api, empresaId = 1) => executor.executar({ api, empresaId, dados: exemplo(api), origem: 'Teste' }), n = enviados.length;
  await assert.rejects(ex('se-getWorkflow'), /Cadastre o endereço e a chave/);
  assert.throws(() => salvar(1, { 'softexpert.conexao.endereco': 'http://se.com' }));
  salvar(1, { 'softexpert.conexao.endereco': 'https://se.com', 'softexpert.conexao.chave': CHAVE });
  assert.equal((await ex('se-getWorkflow')).ok, true);
  const c = enviados.at(-1); assert.equal(c.url, 'https://se.com/apigateway/se/ws/wf_ws.php'); assert.equal(c.cabecalhos.Authorization, CHAVE); assert.equal(c.opcoes.leitura, true); assert.equal(c.opcoes.redeInterna, false);
  await assert.rejects(ex('se-getWorkflow', 2), /Cadastre/, 'a conexão é só da empresa 1');
  for (const a of SE.filter(x => !x.leitura)) await assert.rejects(ex(a.id), /gravação no SoftExpert está desligada/, a.id);
  assert.equal(enviados.length, n + 1);
  const p = executor.previa({ api: 'se-newComment', empresaId: 1, dados: exemplo('se-newComment') }); assert.ok(!JSON.stringify(p).includes(CHAVE)); assert.deepEqual(p.faltando, []);
  salvar(1, { 'softexpert.conexao.gravacao': true, 'softexpert.conexao.autenticacao': 'bearer' });
  assert.equal((await ex('se-newComment')).ok, true); assert.equal(enviados.at(-1).cabecalhos.Authorization, `Bearer ${CHAVE}`); assert.equal(enviados.at(-1).opcoes.leitura, false);
  const reg = JSON.stringify(banco.chamadas(1)); assert.ok(!/Cliente confirmou|037443|eyJ/.test(reg)); assert.equal(banco.chamadas(1).length, 2);
});

test('sistema de fora: só o que está nas listas, com código contra repetição', async () => {
  const api = 'se-newWorkflowEditData', validas = new Map(SE.map(a => [a.id, 1])), permitidos = { processo: ['ITSM-02'], entidade: ['itsm'], campos: ['TEXTO1'] };
  const base = { nome: 'Portal', empresa_id: 1, modo: 'ligado', limite_minuto: null, limite_dia: null };
  assert.throws(() => porta.salvar({ ...base, apis: [{ api, fixos: {} }] }, 't', validas), /Informe processos/);
  const s = porta.salvar({ ...base, apis: [{ api, fixos: {}, permitidos }, { api: 'se-newChildEntityRecordList', fixos: {}, permitidos: { entidade: ['vaga'], grade: ['relcandidatos'], campos: ['NM'] } }] }, 't', validas), token = porta.gerarToken(s.id, 't');
  porta.configurar({ ligada: true });
  const chama = async (a, dados, chave) => { const r = await fetch(`${url}/api/central/v1/${a}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(chave ? { 'Idempotency-Key': chave } : {}) }, body: JSON.stringify({ dados }) }); const j = await r.json(); return [r.status, j.erro?.codigo ?? (j.repetido ? 'repetido' : 'ok')]; };
  const { usuario, ...d } = exemplo(api), n = enviados.length, NEGA = [403, 'valor_nao_permitido'];
  assert.deepEqual(await chama(api, { ...d, processo: 'RH-01' }, 'pedido-0001'), NEGA);
  assert.deepEqual(await chama(api, { ...d, campos: [{ campo: 'texto2', valor: '1' }] }, 'pedido-0001'), NEGA);
  assert.deepEqual(await chama(api, { ...d, usuario }, 'pedido-0001'), NEGA, 'matrícula fora da lista');
  assert.deepEqual(await chama('se-newChildEntityRecordList', exemplo('se-newChildEntityRecordList'), 'pedido-0001'), NEGA, 'coluna fora da lista');
  assert.deepEqual(await chama('se-newComment', exemplo('se-newComment'), 'pedido-0001'), [403, 'sem_permissao']);
  assert.deepEqual(await chama(api, d), [400, 'sem_chave_de_repeticao']);
  assert.equal(enviados.length, n);
  assert.deepEqual(await chama(api, d, 'pedido-0001'), [200, 'ok']); assert.deepEqual(await chama(api, d, 'pedido-0001'), [200, 'repetido']);
  assert.equal(enviados.length, n + 1);
  salvar(1, { 'softexpert.conexao.gravacao': false }); assert.deepEqual(await chama(api, d, 'pedido-0002'), [409, 'api_indisponivel']); assert.equal(enviados.length, n + 1);
});
