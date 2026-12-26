'use strict';

// Uma solicitação durável por canal/empresa/fonte. O registro de negócio continua
// sendo a fila: se o Jobs estiver indisponível, a contingência o encontrará.
const jobs = require('../../../../modules/jobs/repositorio');
const ids = new Map([
  ['IA-EMAIL', 'ia-service.jaade-radar-abertura'],
  ['IA-WHATSAPP', 'ia-service.jaade-whatsapp-abertura'],
]);

function permitido(t, e, f) {
  const cfg = require('../repositories/jade-pa-repository').getConfig(e, f);
  return cfg.modo === 'publicar' && cfg[t.chave] && cfg.ativo && !cfg.agendaPausada &&
    !require('./jaade-agendas').ler(e, f, t.id)?.pausada &&
    !jobs.pausa(t.id, e + ':' + f) && t.habilitada(cfg, e, f) &&
    require('./softexpert-abertura-service').habilitada(e);
}

function solicitar(empresa, fonte, canal) {
  if (process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS?.trim() === '1') return;
  try {
    const aux = require('./jaade-auxiliares');
    const t = aux.tarefa(ids.get(canal));
    if (!t || !permitido(t, empresa, fonte)) return;
    return jobs.criarPedido(t.id, aux.instanciaDe(empresa, fonte), { origem: 'evento' });
  } catch {
    console.warn('[Jaade] Disparo imediato indisponível. Registro mantido para contingência.', canal);
  }
}

// O serviço consome os pedidos pelo supervisor. No modo site usamos a mesma
// concessão e o mesmo executor, sem executar pedidos administrativos.
function processarNoSite() {
  if (process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS?.trim() === '1' ||
      require('../../../../modules/jobs/modo').servicoNoComando()) return [];
  const aux = require('./jaade-auxiliares');
  const tarefas = [];
  for (const p of jobs.listarPedidosAbertos()) {
    if (p.origem !== 'evento' || p.tipo !== 'executar' || ![...ids.values()].includes(p.jobId)) continue;
    const t = aux.tarefa(p.jobId);
    const { empresaId, fonteId } = aux.partes(p.instancia);
    if (!permitido(t, empresaId, fonteId)) {
      jobs.atenderPedido(p.id, { recusa: 'Abertura pausada ou indisponível.' });
      continue;
    }
    const execucao = aux.executarEventoNoSite(t, empresaId, fonteId, p.id);
    if (execucao) tarefas.push(execucao);
  }
  return tarefas;
}

module.exports = { solicitar, permitido, processarNoSite };
