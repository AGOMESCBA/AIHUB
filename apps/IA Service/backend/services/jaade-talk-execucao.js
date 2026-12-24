'use strict';

// Jaade · piloto 1.0 (WhatsApp) — J2A Consultoria.
// Composição permanente: webhook assinado → fila → consumidor → orquestrador (jaade-conversa) → resposta
// pelo IA Talk. Tempo real: o webhook acorda a empresa logo após o aceite (HTTP 202). Uma varredura curta
// retoma o que ficou pendente (reinício, falha temporária, prazo de nova tentativa).
//
// Desligado por padrão. Uma empresa só é processada com as DUAS chaves dos Parâmetros por Empresa:
//   iatalk.jaade.ativo        — recepção do webhook (já existia, padrão false);
//   iatalk.jaade.atendimento  — resposta pela Jaade (novo, padrão false).
// Com a recepção ligada e o atendimento desligado, os eventos ficam guardados na fila (nada se perde) e o
// IA Talk devolve a conversa à fila humana pelo prazo de contingência do setor. Registro só local: nenhum
// cliente de escrita do SoftExpert é carregado aqui.
// Logs: só empresa e motivo técnico. Nunca telefone, texto, e-mail ou token.

const fila = require('./jaade-talk-fila');
const parametros = require('../../../IAHUB/backend/parametros/store');
const { criarConsumidor } = require('./jaade-talk-consumidor');
const envio = require('./iatalk-envio-service');
const { getDB } = require('../database');

const INTERVALO_MS = 5000;
const LOTE = 50;
const aceito = r => r?.sucesso === true && (r.status === 202 || r.status === 200);
// 409 responsavel_alterado: uma pessoa ou a contingência assumiu. A resposta é descartada, não reenviada
// com versão nova (contrato §5). idempotencia_conflito: a mesma chave já levou outro texto ao Talk.
const descartada = r => ['responsavel_alterado', 'idempotencia_conflito'].includes(r?.motivo);

function setorHumano(empresa) {
  const v = String(parametros.valores(empresa)['iatalk.jaade.setor_humano'] || '').trim();
  return /^[\w.-]{1,64}$/.test(v) ? v : null;
}

function ligada(empresa) {
  const p = parametros.valores(empresa);
  return (p['iatalk.jaade.atendimento'] === true || p['iatalk.jaade.abertura_consultor'] === true) && !!fila.configuracao(empresa);
}

function avisar(empresa, motivo) {
  console.warn(`[Jaade WhatsApp] empresa ${empresa}: ${motivo}`);
}

// Adaptadores reais. Recebem o transporte por injeção nos testes.
function criarAdaptadores({ transporte = envio.criarTransporteJaade, listarSetoresApi = envio.listarSetoresJaade } = {}) {
  const cacheSetores = new Map();
  return {
    async entregar(x) {
      const r = await transporte(x).enviarResposta(x);
      if (aceito(r)) return true;
      if (descartada(r)) { avisar(x.empresa, 'resposta descartada (' + r.motivo + ')'); return true; }
      avisar(x.empresa, 'resposta não entregue ao IA Talk (' + (r?.motivo || r?.status || 'sem resultado') + ')');
      return false;
    },
    async listarSetores(empresa) {
      const agora = Date.now();
      const cached = cacheSetores.get(empresa);
      if (cached && cached.ate > agora) return cached.itens;
      const r = await listarSetoresApi(empresa);
      if (!r?.sucesso) return cached?.itens || [];
      const itens = Array.isArray(r.itens) ? r.itens : [];
      cacheSetores.set(empresa, { ate: agora + 60000, itens });
      return itens;
    },
    async encaminharHumano(x) {
      const setor = x.setor || setorHumano(x.empresa);
      if (!setor) return false;
      const r = await transporte(x).transferirHumano({ ...x, setor, consultor: null });
      if (aceito(r) || r?.motivo === 'responsavel_alterado') return true;
      avisar(x.empresa, 'encaminhamento humano não aceito (' + (r?.motivo || r?.status || 'sem resultado') + ')');
      return false;
    },
    humanoDisponivel: empresa => !!setorHumano(empresa),
    // F09 desligada no piloto: decisões de transferência são fatos históricos, sem aviso ao cliente.
    registrarDecisao: async () => true,
  };
}

function criarExecucao({ OrquestradorJaade, adaptadores = criarAdaptadores(), intervaloMs = INTERVALO_MS } = {}) {
  if (typeof OrquestradorJaade !== 'function') throw new Error('Orquestrador da Jaade indisponível.');
  const consumidor = criarConsumidor({ OrquestradorJaade, registroLocal: true, ...adaptadores });
  const ocupadas = new Map(); // empresa → { de novo } (uma drenagem por empresa por processo)
  let relogio = null;

  async function drenar(empresa) {
    if (!ligada(empresa)) return 0;
    const atual = ocupadas.get(empresa);
    if (atual) { atual.deNovo = true; return 0; }
    const estado = { deNovo: false };
    ocupadas.set(empresa, estado);
    let n = 0;
    try {
      do {
        estado.deNovo = false;
        for (let i = 0; i < LOTE && ligada(empresa); i++) {
          let ok = false;
          // Abertura por consultor nasce ligada (23/12): com o atendimento a clientes desligado, só consultor.
          const soConsultor = parametros.valores(empresa)['iatalk.jaade.atendimento'] !== true;
          try { ok = await consumidor.processarProximo(empresa, soConsultor ? { soConsultor: true } : undefined); } catch { ok = false; avisar(empresa, 'falha no processamento'); }
          if (!ok) break;
          n++;
        }
      } while (estado.deNovo && ligada(empresa));
    } finally { ocupadas.delete(empresa); }
    return n;
  }

  // Empresas com evento pendente vencido. A fila guarda 7 dias; a consulta é pequena.
  async function varrer() {
    let empresas = [];
    try {
      empresas = getDB().prepare(`SELECT DISTINCT empresa FROM jaade_talk_eventos
        WHERE estado='pendente' AND (prazo IS NULL OR prazo<=?)`).all(Date.now()).map(r => r.empresa);
    } catch { return 0; }
    let n = 0;
    for (const empresa of empresas) n += await drenar(empresa);
    // Escolha de setor sem resposta no prazo: vai ao setor reserva (J2A Consultoria, 20/12).
    let comPrazo = [];
    try { comPrazo = fila.empresasComEscolhaVencida(Date.now() - 15 * 60000); } catch { comPrazo = []; }
    for (const empresa of comPrazo) {
      // Escolha de setor é do atendimento a clientes: só com ele ligado (o consultor não usa).
      if (!ligada(empresa) || parametros.valores(empresa)['iatalk.jaade.atendimento'] !== true) continue;
      try { n += await consumidor.vencerEscolhas(empresa); } catch { avisar(empresa, 'falha ao vencer escolha de setor'); }
    }
    return n;
  }

  return {
    drenar,
    varrer,
    acordar(empresa) { setImmediate(() => { drenar(empresa).catch(() => {}); }); },
    iniciar() {
      if (relogio) return false;
      relogio = setInterval(() => { varrer().catch(() => {}); }, intervaloMs);
      relogio.unref?.();
      setImmediate(() => { varrer().catch(() => {}); });
      return true;
    },
    parar() { if (relogio) clearInterval(relogio); relogio = null; },
  };
}

// Instância do processo do IAHub (index.js). Sem o módulo jaade-conversa na árvore, fica inerte.
let instancia = null;
function iniciar() {
  if (process.env.IA_SERVICE_JAADE_EXECUCAO === '0' || instancia) return instancia;
  let OrquestradorJaade;
  try { ({ OrquestradorJaade } = require('./jaade-conversa')); } catch { return null; }
  instancia = criarExecucao({ OrquestradorJaade });
  instancia.iniciar();
  return instancia;
}
function acordar(empresa) { instancia?.acordar(empresa); }
// Para a varredura e esquece as sessões em memória (equivale a reiniciar o processo). A fila e os registros ficam.
function parar() { instancia?.parar(); instancia = null; }

module.exports = { criarExecucao, criarAdaptadores, iniciar, acordar, parar, ligada };
