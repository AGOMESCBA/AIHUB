'use strict';
// SoftExpert na Jaade e no IA Recruit: Antigo e Novo mandam o MESMO pedido e devolvem o mesmo resultado.
// A rede é trocada por um destino de mentira: nada sai da máquina.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const Database = require('better-sqlite3');
const db = new Database(':memory:'), R = path.join(__dirname, '..');
{ const f = require.resolve('../apps/IAHUB/backend/platform-store'); require.cache[f] = { id: f, filename: f, loaded: true, exports: { getDB: () => db } }; }
const banco = require('../apps/IAHUB/backend/central-apis/banco');
const soap = require('../apps/IA Service/backend/services/softexpert-soap-client');
const motor = require('../apps/IA Recruit/backend/integracoes/SEApiConfigurator/engine');
const curriculo = require('../apps/IA Recruit/backend/integracoes/SECurriculo/service');

const pedidos = []; let responder;
https.request = (a, b, c) => {
  const url = a instanceof URL ? a : null, o = url ? b : a, cb = url ? c : b, req = new EventEmitter(), partes = [];
  req.setTimeout = () => {}; req.write = (d) => partes.push(Buffer.from(d));
  req.destroy = () => { if (!req.fim) { req.fim = true; setImmediate(() => { req.emit('error', Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })); req.emit('close'); }); } };
  req.end = (d) => {
    if (d) partes.push(Buffer.from(d));
    const h = Object.fromEntries(Object.entries(o.headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
    pedidos.push({ endereco: url ? url.href : `https://${o.hostname}${o.path}`, metodo: o.method, h, corpo: Buffer.concat(partes).toString('latin1'), confere: o.rejectUnauthorized });
    const r = responder();
    if (r.erro) return setImmediate(() => { req.fim = true; req.emit('error', Object.assign(new Error(r.erro), { code: r.erro })); req.emit('close'); });
    if (r.nunca) return;
    const res = new EventEmitter(); res.statusCode = r.status ?? 200; res.headers = { 'content-type': r.tipo || 'text/xml; charset=utf-8' }; res.setEncoding = () => {};
    setImmediate(() => { cb(res); res.emit('data', Buffer.from(r.corpo ?? '', r.tipo ? 'latin1' : 'utf8')); req.fim = true; res.emit('end'); req.emit('close'); });
  };
  return req;
};
const resposta = (op, miolo) => `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><r:${op}Response xmlns:r="urn:workflow">${miolo}</r:${op}Response></s:Body></s:Envelope>`;
const CERTO = '<Status>SUCCESS</Status><Code>1</Code><Detail>Ação feita</Detail><RecordID>037500</RecordID>', RECUSA = '<Status>FAILURE</Status><Code>-9</Code><Detail>Ana não pode</Detail>';
const CASOS = (op) => [{ corpo: resposta(op, CERTO) }, { corpo: resposta(op, CERTO), tipo: 'text/xml; charset=ISO-8859-1' }, { corpo: resposta(op, RECUSA) }, { status: 500, corpo: 'x' }, { status: 401, corpo: '' }, { corpo: '<html>' }, { erro: 'ECONNRESET' }, { erro: 'ENOTFOUND' }];
const tentar = async (fn) => { try { return { certo: await fn() }; } catch (e) { return { erro: e }; } };
const nosDois = async (rotina, caso, fn) => { responder = () => caso; const r = {}; for (const modo of ['antigo', 'novo']) { banco.mudarChave(rotina, 1, modo, 't'); const n = pedidos.length, x = await tentar(fn); assert.equal(pedidos.length, n + 1, 'um envio só'); r[modo] = { ...x, pedido: pedidos.at(-1), uso: banco.ultimosUsos().find(u => u.rotina === rotina && u.empresa_id === 1) }; assert.equal(r[modo].uso.caminho, modo); } return r; };
const T = { origem: 'https://se.com', apiKey: 'chave', authorizationMode: 'jwt', encoding: 'latin1' };

test('Jaade: mesmo pedido e mesmo resultado em todos os tipos de resposta', async () => {
  const campos = { texto1: 'Ação' };
  for (const [rotina, operacao, xml] of [['svc-jaade-abertura', 'newWorkflowEditData', soap.montarAberturaChamado({ titulo: 'Título', userId: '9', campos })], ['svc-jaade-pa', 'executeActivity', soap.montarExecucaoWorkflowJade({ workflowId: '1', userId: '9' })], ['svc-retorno-se', 'newComment', soap.montarComentario({ workflowId: '1', texto: 'Olá', privado: true })]]) {
    for (const caso of CASOS(operacao)) {
      const { antigo: a, novo: b } = await nosDois(rotina, caso, () => soap.enviarOperacao({ ...T, xml, operacao, rotina, empresaId: 1 })), nome = `${rotina} ${JSON.stringify(caso).slice(0, 60)}`;
      assert.deepEqual(b.pedido, a.pedido, nome); assert.equal(b.pedido.confere, true);
      assert.deepEqual(b.certo, a.certo, nome); assert.equal(b.erro?.message, a.erro?.message, nome);
      for (const k of ['resultadoIndeterminado', 'httpStatus', 'codigoTransporte']) assert.equal(b.erro?.[k], a.erro?.[k], `${nome} ${k}`);
      assert.deepEqual([b.uso.ok, b.uso.indeterminado], [a.uso.ok, a.uso.indeterminado], nome); assert.equal(b.uso.api, `se-${operacao}`);
    }
  }
  assert.ok(!/Ana|037500/.test(JSON.stringify(banco.chamadas(1))));
});

test('Jaade: anexo grande sai inteiro, sem resposta vira dúvida e regra de processo barra antes', async () => {
  const conteudo = Buffer.alloc(12 * 1024 * 1024, 7), xml = soap.montarAnexoGradeAbertura({ workflowId: '037500', nome: 'FOTO.PNG', conteudo, data: '2026-12-27', regra: 'whatsapp' });
  const { antigo: a, novo: b } = await nosDois('svc-jaade-abertura', { corpo: resposta('newChildEntityRecord', CERTO) }, () => soap.enviarOperacao({ ...T, xml, operacao: 'newChildEntityRecord', rotina: 'svc-jaade-abertura', empresaId: 1 }));
  assert.ok(a.pedido.corpo.length > 16e6 && b.pedido.corpo === a.pedido.corpo && b.certo.Status === 'SUCCESS');
  responder = () => ({ nunca: true });
  const lento = await tentar(() => soap.enviarOperacao({ ...T, xml: soap.montarExecucaoAbertura({ workflowId: '1', userId: '9' }), operacao: 'executeActivity', rotina: 'svc-jaade-abertura', empresaId: 1, timeoutMs: 30 }));
  assert.equal(lento.erro.resultadoIndeterminado, true); assert.equal(banco.ultimosUsos().find(u => u.rotina === 'svc-jaade-abertura').indeterminado, 1);
  const n = pedidos.length, outro = await tentar(() => soap.enviarOperacao({ ...T, xml: soap.montarAberturaChamado({ titulo: 'a', userId: '9', campos: { a: '1' } }).replace('ITSM-02', 'RH-01'), operacao: 'newWorkflowEditData', rotina: 'svc-jaade-abertura', empresaId: 1 }));
  assert.match(outro.erro.message, /não permitida/); assert.equal(pedidos.length, n);
});

test('IA Recruit, envio direto: mesmo pedido, retorno e erros', async () => {
  const c = { empresa_id: '1', nome: 'Ana & Bia', email: 'a@b.c', pdf_base64: 'YWJj', pdf_nome: 'cv.pdf' }, cfg = { se_url: 'https://se.com/apigateway/se/ws/fm_ws.php', se_token: 'tok' };
  for (const caso of CASOS('newTableRecord').filter(x => x.corpo !== '<html>' && !x.tipo)) {
    const { antigo: a, novo: b } = await nosDois('rec-se-curriculo', caso, () => curriculo.enviarParaSE(c, cfg)), nome = JSON.stringify(caso).slice(0, 80), sem = ({ confere, ...p }) => p, igual = (x) => x && { ...x, duracao_ms: 0 };
    assert.deepEqual(sem(b.pedido), sem(a.pedido), nome); assert.equal(b.pedido.confere, true); assert.deepEqual(igual(b.certo), igual(a.certo), nome); assert.equal(!!b.erro, !!a.erro, nome);
    for (const k of ['http_status', 'se_status', 'se_code', 'se_detail']) assert.equal(b.erro?.[k] ?? null, a.erro?.[k] ?? null, `${nome} ${k}`);
  }
});

test('IA Recruit, por fluxo: mesmo XML; Novo confere certificado, corrige "$&" e não aceita erro do servidor como certo', async () => {
  let nome = 'Ana & Bia';
  const base = { getConfig: () => ({ id: 1, nome: 'c', ativo: 1, template_id: 1, endpoint: 'https://se.com/apigateway/se/ws/wf_ws.php', method: 'POST' }), listMappings: () => [{ source_field: 'nome', se_field_id: 'NM' }], listHeaders: () => [{ key: 'Authorization', value: 'tok' }],
    getTemplate: () => ({ id: 1, nome: 't', xml_template: '<urn:newWorkflowEditData>{{form_fields}}</urn:newWorkflowEditData>', block_xml_template: '<f>{SE_FIELD_ID}={SE_FIELD_VALUE}</f>' }) };
  const roda = (caso) => nosDois('rec-se-flow', caso, () => motor.executeConfig(base, 1, 1, { nome }));
  let { antigo: a, novo: b } = await roda({ corpo: resposta('newWorkflowEditData', CERTO) });
  assert.equal(b.pedido.corpo, a.pedido.corpo); assert.equal(b.pedido.h.authorization, 'tok'); assert.deepEqual([a.pedido.confere, b.pedido.confere], [false, true]);
  assert.deepEqual({ ...b.certo, duracao_ms: 0 }, { ...a.certo, duracao_ms: 0 });
  ({ antigo: a, novo: b } = await roda({ corpo: resposta('newWorkflowEditData', RECUSA) })); assert.equal(b.erro.message, a.erro.message); assert.equal(b.erro.se_code, '-9');
  ({ antigo: a, novo: b } = await roda({ status: 500, corpo: 'x' })); assert.ok(a.certo); assert.match(b.erro.message, /código 500.*Confira/);
  ({ antigo: a, novo: b } = await roda({ erro: 'ECONNRESET' })); assert.ok(a.erro && b.erro); assert.equal(b.uso.indeterminado, 1);
  nome = 'custo $& ok'; ({ antigo: a, novo: b } = await roda({ corpo: resposta('newWorkflowEditData', CERTO) }));
  assert.ok(b.pedido.corpo.includes('NM=custo $&amp; ok')); assert.ok(!a.pedido.corpo.includes('NM=custo $&amp; ok'));
});

test('IA Recruit, lista em grade: Antigo sai como sempre; Novo usa as etiquetas que o servidor aceita', async () => {
  const base = { getConfig: () => ({ id: 1, nome: 'c', ativo: 1, template_id: 1, endpoint: 'https://se.com/apigateway/se/ws/wf_ws.php', method: 'POST' }), listMappings: () => [{ source_field: 'nome', se_field_id: 'NM' }], listHeaders: () => [],
    getTemplate: () => ({ id: 1, nome: 't', xml_template: '<urn:newChildEntityRecordList><urn:ChildEntityList><urn:ChildEntity>{{form_fields}}</urn:ChildEntity></urn:ChildEntityList></urn:newChildEntityRecordList>', block_xml_template: '<f>{SE_FIELD_VALUE}</f>' }) };
  const { antigo: a, novo: b } = await nosDois('rec-se-flow', { corpo: resposta('newChildEntityRecordList', CERTO) }, () => motor.executeConfig(base, 1, 1, { nome: 'urn:ChildEntity' }));
  assert.match(a.pedido.corpo, /<urn:ChildEntityList><urn:ChildEntity><f>urn:ChildEntity</);
  assert.match(b.pedido.corpo, /<urn:EntityRecordList><urn:EntityRecord><f>urn:ChildEntity<\/f><\/urn:EntityRecord><\/urn:EntityRecordList>/);
});
