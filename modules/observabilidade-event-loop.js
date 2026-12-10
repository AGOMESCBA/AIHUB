const { AsyncLocalStorage } = require('node:async_hooks');
const { monitorEventLoopDelay, performance } = require('node:perf_hooks');

const ativo = process.env.IAHUB_MONITOR_EVENT_LOOP === '1';
const LIMIAR_MS = 1000;
const INTERVALO_MS = 1000;
const INTERVALO_LOG_MS = 30000;
const RESOLUCAO_MS = 20;
const contexto = new AsyncLocalStorage();
const requisicoes = new Set();
const fluxos = new Set();
const ultimoLogFluxo = new Map();
let ultimoLogLoop = -Infinity;
let ultimaRota;
let maiorEtapaSincrona;
let timer;

function rota(req) {
  // O template Express evita registrar IDs, conteúdo de URL e parâmetros.
  return req && `${req.method} ${typeof req.route?.path === 'string' ? req.route.path : '(sem rota resolvida)'}`;
}

function middleware(req, res, next) {
  requisicoes.add(req);
  const concluir = () => {
    if (requisicoes.delete(req)) ultimaRota = rota(req);
  };
  res.once('finish', concluir);
  res.once('close', concluir);
  contexto.run({ req }, next);
}

function iniciar() {
  if (!ativo) return false;
  if (timer) return true;
  const histograma = monitorEventLoopDelay({ resolution: RESOLUCAO_MS });
  histograma.enable();
  let anterior = performance.now();
  timer = setInterval(() => {
    const agora = performance.now();
    const atrasoMs = Math.max(agora - anterior - INTERVALO_MS, histograma.max / 1e6 - RESOLUCAO_MS, maiorEtapaSincrona?.duracaoMs || 0);
    if (atrasoMs > LIMIAR_MS && agora - ultimoLogLoop >= INTERVALO_LOG_MS) {
      ultimoLogLoop = agora;
      console.warn('[IAHub] Event loop atrasado', JSON.stringify({
        atrasoMs: Math.round(atrasoMs), etapaSincrona: maiorEtapaSincrona, ultimaRota,
        rotasEmAndamento: [...new Set([...requisicoes].map(rota))].slice(0, 5),
        etapasEmAndamento: [...new Set([...fluxos].flatMap(fluxo => [...fluxo.pendentes.values()].map(etapa => `${fluxo.nome}.${etapa}`)))].slice(0, 8),
      }));
    }
    anterior = agora;
    ultimaRota = undefined;
    maiorEtapaSincrona = undefined;
    histograma.reset();
  }, INTERVALO_MS);
  timer.unref();
  return true;
}

async function medirFluxo(nome, executar) {
  if (!ativo) return executar();
  const req = contexto.getStore()?.req;
  const fluxo = { req, nome, pendentes: new Map(), tempos: {} };
  const inicio = performance.now();
  fluxos.add(fluxo);
  try {
    return await contexto.run(fluxo, executar);
  } finally {
    fluxos.delete(fluxo);
    const agora = performance.now();
    if (agora - inicio >= LIMIAR_MS && agora - (ultimoLogFluxo.get(nome) ?? -Infinity) >= INTERVALO_LOG_MS) {
      ultimoLogFluxo.set(nome, agora);
      console.info('[IAHub] Desempenho do IA Service', JSON.stringify({
        fluxo: nome, rota: rota(req), totalMs: Math.round(agora - inicio), etapasMs: fluxo.tempos,
      }));
    }
  }
}

function medir(etapa, executar) {
  if (!ativo) return executar();
  const fluxo = contexto.getStore();
  const inicio = performance.now();
  const chamada = Symbol();
  const concluir = () => {
    fluxo?.pendentes?.delete(chamada);
    if (fluxo?.tempos) fluxo.tempos[etapa] = Math.round(performance.now() - inicio);
  };
  fluxo?.pendentes?.set(chamada, etapa);
  let resultado;
  try {
    resultado = executar();
  } catch (erro) {
    concluir();
    throw erro;
  } finally {
    const duracaoMs = Math.round(performance.now() - inicio);
    if (duracaoMs > LIMIAR_MS && duracaoMs > (maiorEtapaSincrona?.duracaoMs || 0)) {
      maiorEtapaSincrona = { fluxo: fluxo?.nome, etapa, rota: rota(fluxo?.req), duracaoMs };
    }
  }
  if (resultado instanceof Promise) return resultado.finally(concluir);
  concluir();
  return resultado;
}

module.exports = { iniciar, middleware, medirFluxo, medir };
