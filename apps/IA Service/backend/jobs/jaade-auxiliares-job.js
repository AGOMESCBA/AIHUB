'use strict';

// Tarefas auxiliares da Jaade como jobs do IAHub-Jobs (18/12/2026): coleta de
// Error.log, abertura por e-mail e abertura/avisos do WhatsApp. Uma instância por
// empresa+fonte, processo filho próprio, prazo, histórico e recuperação do
// supervisor. Cedem capacidade: só ocupam vaga que não esteja guardada para o
// Primeiro Atendimento (ia-service.jade-pa). No modo Site quem agenda é o próprio
// site (services/jaade-auxiliares.js), com a mesma concessão.
//
// Idempotente: a coleta só avança o cursor da caixa junto com a mensagem; as
// aberturas reservam por chave e reconciliam antes de repetir; o aviso só sai
// para solicitação com número gravado e aviso pendente.
const database = require('../database');

let _schemaConferido = false;

function _aux() {
  // Carregado só quando usado: o supervisor não precisa dos serviços pesados.
  return require('../services/jaade-auxiliares');
}

function _preparar() {
  try {
    database.getDB();
  } catch (_) {
    database.abrirDBSemMigrar();
  }
  if (_schemaConferido) return;
  const pendentes = database.migracoesPendentes();
  if (pendentes.length) throw new Error(`banco do IA Service com migração pendente (v${pendentes.join(', v')}); aguardando o site aplicar.`);
  _schemaConferido = true;
}

function _nomeEmpresa(empresaId) {
  try {
    return require('../../../IAHUB/backend/empresas/database').buscarPorId(empresaId)?.razao_social || `Empresa ${empresaId}`;
  } catch (_) {
    return `Empresa ${empresaId}`;
  }
}

function definicao(id) {
  // Metadados estáticos: lidos sem carregar o serviço.
  const META = {
    'ia-service.jaade-radar-coleta': { nome: 'Jaade · Coleta de Error.log', descricao: 'Lê a caixa de e-mail do Radar de Erros e grava os Error.log recebidos.', timeoutMs: 3 * 60000 },
    'ia-service.jaade-radar-abertura': { nome: 'Jaade · Abertura de chamados por e-mail', descricao: 'Abre no SoftExpert os chamados dos e-mails do Radar e reconcilia as aberturas pendentes do canal IA-EMAIL.', timeoutMs: 15 * 60000 },
    'ia-service.jaade-whatsapp-abertura': { nome: 'Jaade · Abertura e avisos do WhatsApp', descricao: 'Abre no SoftExpert as solicitações confirmadas pelo WhatsApp, envia o aviso do número e reconcilia as aberturas IA-WHATSAPP.', timeoutMs: 15 * 60000 },
  }[id];
  return {
    id,
    ...META,
    idempotente: true,
    cedeCapacidade: true,
    prioridade: 0,
    preparar: _preparar,
    instancias(agora) { return _aux().listarInstancias(_aux().tarefa(id), agora); },
    empresaDaInstancia(instancia) { return _aux().partes(instancia).empresaId || null; },
    descreverInstancia(instancia) {
      const { empresaId, fonteId } = _aux().partes(instancia);
      const empresa = _nomeEmpresa(empresaId);
      let fonte = fonteId;
      try { fonte = require('../repositories/agente-local-repository').getFonte(empresaId, fonteId)?.nome || fonteId; } catch (_) { /* fonte excluída */ }
      return { empresaId, empresa, rotulo: `${empresa} · ${fonte}` };
    },
    instanciaValida(instancia) {
      if (!/^\d+:.+$/.test(String(instancia))) return false;
      const { empresaId, fonteId } = _aux().partes(instancia);
      return !!require('../repositories/jade-pa-repository').getConfig(empresaId, fonteId).atualizadoEm;
    },
    async executar(instancia, { origem, execId }) {
      const aux = _aux();
      const t = aux.tarefa(id);
      const { empresaId, fonteId } = aux.partes(instancia);
      const jobsRepo = require('../../../../modules/jobs/repositorio');
      const continuar = aux.criarContinuar(t, empresaId, fonteId, { posse: () => jobsRepo.concessaoVigente(execId), origem });
      if (origem === 'evento' && (process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS?.trim() === '1' ||
          !require('../services/jaade-abertura-imediata').permitido(t, empresaId, fonteId))) {
        return { resultado: 'vazio', resumo: { motivo: 'Abertura automática indisponível.' } };
      }
      if (!continuar()) return { resultado: 'vazio', resumo: { motivo: 'Tarefa desligada, pausada ou sem posse.' } };
      if (origem === 'agendado' && !require('../services/jaade-agendas').iniciarAuxiliar(empresaId, fonteId, id, Date.now(), execId)) {
        return { resultado: 'vazio', resumo: { motivo: 'Agenda alterada antes da execução.' } };
      }
      try {
        return await aux.executarTarefa(t, empresaId, fonteId, { continuar, imediato: origem === 'evento' });
      } catch (err) {
        // Para o histórico (serviço e site) só sai a mensagem própria da tarefa, sem pilha
        // nem conteúdo do IMAP, do SoftExpert ou do cliente; o detalhe fica no log do processo.
        if (!err?.auxiliar) console.error(`[IA Service] Jaade ${id} ${instancia}:`, err?.message);
        const seguro = new Error(err?.auxiliar ? err.message : 'Falha na tarefa auxiliar da Jaade. Confira o log do processo.');
        seguro.stack = seguro.message;
        throw seguro;
      }
    },
    // Nada a liberar: o estado de cada tarefa fica nas próprias tabelas (cursor da
    // caixa, reservas da abertura) e é retomado pela próxima execução.
  };
}

module.exports = [
  definicao('ia-service.jaade-radar-coleta'),
  definicao('ia-service.jaade-radar-abertura'),
  definicao('ia-service.jaade-whatsapp-abertura'),
];
