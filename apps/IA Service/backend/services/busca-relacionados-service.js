'use strict';

// Busca de chamados relacionados (textual e vetorial): é trabalho síncrono e
// pesado sobre a base inteira. Rodando no processo principal ela trava o
// IAHub todo (IA Command incluído) — causa provável da faixa "servidor não
// respondeu" na Jaade IA (#037219, 2026-12-10).
//
// - Limite de execuções simultâneas (SVC_BUSCA_RELACIONADOS_SIMULTANEAS, padrão 2),
//   com uma pausa (setImmediate) antes de cada uma para o servidor atender o
//   que estiver na fila.
// - Com IA_SERVICE_BUSCA_WORKER=1, a busca roda em worker_threads com conexão
//   própria somente leitura. DESLIGADO por padrão: sem a chave, o comportamento
//   é exatamente o de antes (mesma função, no processo principal).
// - Worker que falha ou passa do prazo é encerrado e recriado; quem chamou
//   recebe erro e cai no tratamento de "busca indisponível" que já existe.

const path = require('path');
const { Worker } = require('worker_threads');

const TAREFAS = {
  textual: () => require('../repositories/chamado-repository').listarChamadosRelacionados,
  vetorial: () => require('./base-conhecimento-vetores-service').compararComIndice,
};

const workerAtivo = () => process.env.IA_SERVICE_BUSCA_WORKER === '1';
const maximoSimultaneas = () => Math.max(1, Math.min(Number(process.env.SVC_BUSCA_RELACIONADOS_SIMULTANEAS) || 2, 4));
const prazoMs = () => Math.max(1, Number(process.env.SVC_BUSCA_RELACIONADOS_PRAZO_MS) || 20000);

let ativos = 0;
const fila = [];
function _proximo() {
  if (ativos >= maximoSimultaneas() || !fila.length) return;
  ativos += 1;
  const { fn, ok, falha } = fila.shift();
  // setImmediate: deixa o servidor atender requisições pendentes entre buscas.
  setImmediate(() => {
    Promise.resolve().then(fn).then(ok, falha).finally(() => { ativos -= 1; _proximo(); });
  });
}
function _limitar(fn) {
  return new Promise((ok, falha) => { fila.push({ fn, ok, falha }); _proximo(); });
}

// ── Pool de workers ──────────────────────────────────────────────────────────
const livres = [];
let total = 0;
let sequencia = 0;

function _caminhoBanco() {
  const nome = require('../database').getDB().name;
  // Banco em memória não é compartilhável entre threads.
  return nome && nome !== ':memory:' && !nome.startsWith('file::memory:') ? nome : null;
}

function _novoWorker(dbPath) {
  const worker = new Worker(path.join(__dirname, 'busca-relacionados-worker.js'), { workerData: { dbPath } });
  worker.unref();
  worker.dbPath = dbPath;
  total += 1;
  worker.once('exit', () => { total -= 1; const i = livres.indexOf(worker); if (i >= 0) livres.splice(i, 1); });
  return worker;
}

function _noWorker(tarefa, args, dbPath) {
  return new Promise((ok, falha) => {
    let worker = livres.pop();
    if (worker && worker.dbPath !== dbPath) { worker.terminate(); worker = null; }
    if (!worker) worker = _novoWorker(dbPath);
    const id = ++sequencia;
    let terminou = false;
    const encerrar = (erro, valor, descartar) => {
      if (terminou) return;
      terminou = true;
      clearTimeout(prazo);
      worker.off('message', aoResponder);
      worker.off('error', aoFalhar);
      worker.off('exit', aoSair);
      if (descartar) worker.terminate().catch(() => {});
      else livres.push(worker);
      erro ? falha(erro) : ok(valor);
    };
    const aoResponder = msg => {
      if (msg?.id !== id) return;
      encerrar(msg.erro ? new Error(msg.erro) : null, msg.resultado, false);
    };
    const aoFalhar = err => encerrar(err, null, true);
    const aoSair = () => encerrar(new Error('Worker de busca encerrado.'), null, true);
    const prazo = setTimeout(() => encerrar(new Error(`Busca de relacionados passou de ${prazoMs()} ms.`), null, true), prazoMs());
    worker.on('message', aoResponder);
    worker.once('error', aoFalhar);
    worker.once('exit', aoSair);
    worker.postMessage({ id, tarefa, args });
  });
}

function executar(tarefa, args) {
  if (!TAREFAS[tarefa]) return Promise.reject(new Error(`Tarefa de busca desconhecida: ${tarefa}`));
  return _limitar(() => {
    const dbPath = workerAtivo() ? _caminhoBanco() : null;
    return dbPath ? _noWorker(tarefa, args, dbPath) : TAREFAS[tarefa]()(...args);
  });
}

async function encerrarWorkers() {
  await Promise.all(livres.splice(0).map(w => w.terminate().catch(() => {})));
}

module.exports = { executar, encerrarWorkers, TAREFAS, _estado: () => ({ ativos, fila: fila.length, workers: total, livres: livres.length }) };
