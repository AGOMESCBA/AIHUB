'use strict';

// Thread da busca de relacionados (ver busca-relacionados-service.js).
// Conexão própria SOMENTE LEITURA: nada aqui grava no banco.
const { parentPort, workerData } = require('worker_threads');
const database = require('../database');

database.abrirDBSomenteLeitura(workerData.dbPath);
const { TAREFAS } = require('./busca-relacionados-service');

parentPort.on('message', ({ id, tarefa, args }) => {
  try {
    const fn = TAREFAS[tarefa];
    if (!fn) throw new Error(`Tarefa de busca desconhecida: ${tarefa}`);
    parentPort.postMessage({ id, resultado: fn()(...args) });
  } catch (err) {
    parentPort.postMessage({ id, erro: String(err?.message || err) });
  }
});
