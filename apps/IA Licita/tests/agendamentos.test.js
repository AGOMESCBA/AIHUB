'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { abrirBanco } = require('../backend/database');
const { criarAplicacao } = require('../backend/servidor');
const { ProcessadorLicita } = require('../workers/processador');
const { calcularProximaExecucao, normalizarHorarios } = require('../backend/lib/agendador');

test('normalizarHorarios e calcularProximaExecucao respeitam horários, intervalo e dias da semana', () => {
  assert.deepEqual(normalizarHorarios(['18:00', '8:00', '08:00', '99:99']), ['08:00', '18:00']);

  const ref = new Date(2026, 11, 3, 9, 0, 0); // Quinta-feira 03/12/2026 09:00 local
  const proxHorario = calcularProximaExecucao({
    modo_frequencia: 'horarios',
    horarios: ['08:00', '12:00', '18:00'],
    dias_semana: [4],
  }, ref);
  assert.ok(typeof proxHorario === 'string' && proxHorario.length === 19);

  const proxIntervalo = calcularProximaExecucao({
    modo_frequencia: 'intervalo',
    intervalo_horas: 4,
    dias_semana: [0, 1, 2, 3, 4, 5, 6],
  }, ref);
  assert.ok(proxIntervalo > '2026-12-03');
});

test('Agendamentos CRUD + isolamento multiempresa + execução e histórico (schedule_runs)', async () => {
  const db = abrirBanco(':memory:');
  const proc = new ProcessadorLicita({ db });
  const app = criarAplicacao({ db });
  const srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const devAnterior = process.env.IA_LICITA_DEV_AUTH;

  try {
    process.env.IA_LICITA_DEV_AUTH = '1';
    const headersA = { 'Content-Type': 'application/json', 'x-dev-empresa': 'emp_ag_a', 'x-dev-papel': 'admin' };
    const headersB = { 'Content-Type': 'application/json', 'x-dev-empresa': 'emp_ag_b', 'x-dev-papel': 'admin' };

    const rCriar = await fetch(`${base}/app/ia-licita/api/agendamentos`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({
        nome: 'Coleta 3x ao dia',
        modo_frequencia: 'horarios',
        horarios: ['08:00', '12:00', '18:00'],
        dias_semana: [1, 2, 3, 4, 5],
        escopo_fontes: 'selecionadas',
        fontes_ids: [],
      }),
    });
    assert.equal(rCriar.status, 201);
    const { item } = await rCriar.json();
    assert.equal(item.nome, 'Coleta 3x ao dia');
    assert.equal(item.horarios.length, 3);

    // Isolamento multiempresa (404 para empresa B)
    const rDelB = await fetch(`${base}/app/ia-licita/api/agendamentos/${item.id}`, {
      method: 'DELETE',
      headers: headersB,
    });
    assert.equal(rDelB.status, 404);

    // Execução manual enfileira e gera histórico
    const rExec = await fetch(`${base}/app/ia-licita/api/agendamentos/${item.id}/executar`, {
      method: 'POST',
      headers: headersA,
    });
    assert.equal(rExec.status, 202);
    await proc.processarProximoJob();

    const rHist = await fetch(`${base}/app/ia-licita/api/agendamentos/historico?schedule_id=${item.id}`, {
      headers: headersA,
    });
    assert.equal(rHist.status, 200);
    const jHist = await rHist.json();
    assert.equal(jHist.itens.length, 1);
    assert.equal(jHist.itens[0].status, 'ok');

    const rDelA = await fetch(`${base}/app/ia-licita/api/agendamentos/${item.id}`, {
      method: 'DELETE',
      headers: headersA,
    });
    assert.equal(rDelA.status, 200);
  } finally {
    if (devAnterior === undefined) delete process.env.IA_LICITA_DEV_AUTH;
    else process.env.IA_LICITA_DEV_AUTH = devAnterior;
    srv.close();
    db.close();
  }
});
