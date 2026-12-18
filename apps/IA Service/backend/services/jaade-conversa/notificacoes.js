'use strict';

/**
 * F09.1 + F09.2 — Planejamento, entrega com rastreio, retentativas controladas,
 * escalonamento e correlação de respostas a notificações (em simulação).
 *
 * Regras obrigatórias (Contrato v1.1 + Quarta Auditoria):
 * - NOT1: Exigir ativação explícita da política (politica.habilitada === true) antes de sugerir envio.
 * - NOT2: Deduplicação isolada por empresa + origem autorizada; validar empresa da política.
 * - NOT3: Exigir destinatário válido e autorizado para o chamado.
 * - NOT4: Aplicar janela e contingência no fuso da empresa, bloquear data inválida e diasPermitidos vazio,
 *         preservando fato histórico sem mudar responsável.
 * - F09.2: Entrega com rastreio, tentativas controladas, escalonamento e resposta vinculada ao chamado correto,
 *          mantendo entrega real bloqueada por padrão e sem duplicar expiração do IA Talk.
 */

const EVENTOS_NOTIFICACAO = Object.freeze({
  TRANSFERENCIA_ACEITA: 'transferencia.aceita',
  TRANSFERENCIA_RECUSADA: 'transferencia.recusada',
  TRANSFERENCIA_EXPIRADA: 'transferencia.expirada',
  TRANSFERENCIA_CANCELADA: 'transferencia.cancelada',
  CHAMADO_POSICIONAMENTO_PUBLICO: 'chamado.posicionamento_publico',
  CHAMADO_AGUARDANDO_INFORMACAO: 'chamado.aguardando_informacao',
  CHAMADO_STATUS_ALTERADO: 'chamado.status_alterado',
  CHAMADO_SEM_ACEITE_SLA: 'chamado.sem_aceite_sla',
});

const DESTINATARIOS = Object.freeze({
  CLIENTE: 'cliente',
  CONSULTOR: 'consultor',
  COORDENADOR: 'coordenador',
});

const ESTADOS_ENTREGA = Object.freeze({
  PENDENTE: 'pendente',
  AGUARDANDO_JANELA: 'aguardando_janela',
  ENTREGUE: 'entregue',
  FALHA_TEMPORARIA: 'falha_temporaria',
  ESGOTADO: 'esgotado',
  CANCELADO: 'cancelado',
});

const MAPA_DIAS_EN = Object.freeze({
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
});

function criarPoliticaNotificacao(config = {}) {
  return {
    empresa: config.empresa || null,
    janelaHorario: config.janelaHorario || null,
    contingenciaForaHorario: config.contingenciaForaHorario || 'enfileirar_proximo_horario_util',
    prazoAceiteMinutos: config.prazoAceiteMinutos ?? null,
    coordenadorId: config.coordenadorId || null,
    notificarClienteNoAceite: Boolean(config.notificarClienteNoAceite),
    habilitada: Boolean(config.habilitada),
  };
}

/**
 * Avalia janela de horário no fuso da empresa (NOT4).
 * Bloqueia data inválida e lista vazia de diasPermitidos.
 */
function verificarJanelaHorario(janelaHorario, instanteIso) {
  if (!janelaHorario || !janelaHorario.inicio || !janelaHorario.fim) {
    return { configurada: false, dentro: true };
  }

  if (!instanteIso) {
    return { configurada: true, dentro: false, dataInvalida: true, motivo: 'data_ausente' };
  }

  const data = new Date(instanteIso);
  if (Number.isNaN(data.getTime())) {
    return { configurada: true, dentro: false, dataInvalida: true, motivo: 'data_invalida' };
  }

  const fuso = janelaHorario.fuso || 'America/Sao_Paulo';
  let diaSemana;
  let horaAtual;

  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: fuso,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const partes = fmt.formatToParts(data);
    const weekday = partes.find((p) => p.type === 'weekday')?.value;
    let hour = partes.find((p) => p.type === 'hour')?.value || '00';
    if (hour === '24') hour = '00';
    const minute = partes.find((p) => p.type === 'minute')?.value || '00';
    diaSemana = MAPA_DIAS_EN[weekday];
    horaAtual = `${hour}:${minute}`;
  } catch {
    return { configurada: true, dentro: false, dataInvalida: true, motivo: 'fuso_invalido' };
  }

  if (Array.isArray(janelaHorario.diasPermitidos)) {
    if (janelaHorario.diasPermitidos.length === 0 || !janelaHorario.diasPermitidos.includes(diaSemana)) {
      return { configurada: true, dentro: false, motivo: 'fora_dia_permitido' };
    }
  }

  const dentro = horaAtual >= janelaHorario.inicio && horaAtual <= janelaHorario.fim;
  return {
    configurada: true,
    dentro,
    motivo: dentro ? 'dentro_horario' : 'fora_horario_atendimento',
  };
}

/**
 * Planejador de decisões F09.1 (puro e isolado por empresa e origem).
 */
class PlanejadorNotificacoesJaade {
  constructor() {
    this.eventosProcessados = new Set();
  }

  _validarAutorizacaoEmpresa(evento, politica) {
    if (!politica || !politica.empresa || !evento.empresa) {
      return String(politica && politica.empresa ? politica.empresa : '') === String(evento && evento.empresa ? evento.empresa : '');
    }
    return String(politica.empresa) === String(evento.empresa);
  }

  avaliarEvento(evento, politica) {
    if (!evento || !evento.tipo) {
      return {
        deveNotificar: false,
        acao: 'ignorar_evento_invalido',
        reativaAutomacao: false,
      };
    }

    // NOT2: validar empresa da política vs evento
    if (evento.empresa && politica && politica.empresa && String(evento.empresa) !== String(politica.empresa)) {
      return {
        deveNotificar: false,
        acao: 'empresa_divergente_negada',
        reativaAutomacao: false,
        motivo: 'empresa_evento_diferente_da_politica',
      };
    }

    // NOT2: deduplicação isolada por empresa e origem autorizada
    const empresaChave = String(evento.empresa || (politica && politica.empresa) || '');
    const origemChave = String(evento.origem || 'padrao');
    const chaveIdEvento = evento.chave || `${evento.tipo}:${evento.id || 'sem_id'}`;
    const chaveUnica = `${empresaChave}::${origemChave}::${chaveIdEvento}`;

    if (this.eventosProcessados.has(chaveUnica)) {
      return {
        deveNotificar: false,
        duplicado: true,
        acao: 'suprimir_duplicado',
        reativaAutomacao: false,
      };
    }
    this.eventosProcessados.add(chaveUnica);

    const janela = verificarJanelaHorario(politica && politica.janelaHorario, evento.em);

    // NOT1: sem ativação explícita, nunca sugerir envio; preservar fato histórico quando aplicável
    if (!politica || politica.habilitada !== true) {
      const ehTransferencia = evento.tipo.startsWith('transferencia.');
      return {
        deveNotificar: false,
        acao: ehTransferencia ? 'registrar_fato_historico' : 'politica_desabilitada',
        destinatarioTipo: null,
        destinatarioRef: null,
        reativaAutomacao: false,
        dentroJanelaHorario: janela.dentro,
        motivo: 'politica_notificacao_desabilitada',
      };
    }

    // 1. Eventos de transferência do IA Talk (nunca reativam automação)
    if (evento.tipo === EVENTOS_NOTIFICACAO.TRANSFERENCIA_ACEITA) {
      const trf = (evento.dados && evento.dados.transferencia) || {};
      const conversaId = (evento.dados && evento.dados.conversa && evento.dados.conversa.id) || null;
      const deveNotificarCliente = Boolean(politica.notificarClienteNoAceite && conversaId);

      if (!deveNotificarCliente) {
        return {
          deveNotificar: false,
          acao: 'registrar_fato_historico',
          destinatarioTipo: null,
          destinatarioRef: null,
          reativaAutomacao: false,
          consultorEfetivo: trf.consultor_efetivo || null,
          correlacao: { transferenciaId: trf.id || null, conversaId },
          dentroJanelaHorario: janela.dentro,
          motivo: 'transferencia_aceita_registrada',
        };
      }

      // NOT4: aplicar janela e contingência mesmo no aceite com notificação ao cliente
      if (!janela.dentro) {
        const acaoContingencia = politica.contingenciaForaHorario === 'enfileirar_proximo_horario_util'
          ? 'aguardar_janela_horario'
          : 'registrar_fato_historico';
        return {
          deveNotificar: acaoContingencia === 'aguardar_janela_horario',
          acao: acaoContingencia,
          destinatarioTipo: DESTINATARIOS.CLIENTE,
          destinatarioRef: conversaId,
          reativaAutomacao: false,
          consultorEfetivo: trf.consultor_efetivo || null,
          correlacao: { transferenciaId: trf.id || null, conversaId },
          dentroJanelaHorario: false,
          motivo: janela.dataInvalida ? 'data_invalida_bloqueada' : 'transferencia_aceita_fora_horario',
        };
      }

      return {
        deveNotificar: true,
        acao: 'notificar_destinatario',
        destinatarioTipo: DESTINATARIOS.CLIENTE,
        destinatarioRef: conversaId,
        reativaAutomacao: false,
        consultorEfetivo: trf.consultor_efetivo || null,
        correlacao: { transferenciaId: trf.id || null, conversaId },
        dentroJanelaHorario: true,
        motivo: 'transferencia_aceita_notificar_cliente',
      };
    }

    if (evento.tipo === EVENTOS_NOTIFICACAO.TRANSFERENCIA_CANCELADA) {
      const trf = (evento.dados && evento.dados.transferencia) || {};
      return {
        deveNotificar: false,
        acao: 'registrar_fato_historico',
        destinatarioTipo: null,
        destinatarioRef: null,
        reativaAutomacao: false,
        cancelamentoMotivo: trf.cancelamento_motivo || null,
        correlacao: {
          transferenciaId: trf.id || null,
          conversaId: (evento.dados && evento.dados.conversa && evento.dados.conversa.id) || null,
        },
        dentroJanelaHorario: janela.dentro,
        motivo: 'transferencia_cancelada_sem_reativar_bot',
      };
    }

    if (
      evento.tipo === EVENTOS_NOTIFICACAO.TRANSFERENCIA_RECUSADA ||
      evento.tipo === EVENTOS_NOTIFICACAO.TRANSFERENCIA_EXPIRADA
    ) {
      const trf = (evento.dados && evento.dados.transferencia) || {};
      const naFila = Boolean(evento.dados && evento.dados.na_fila);

      if (!naFila) {
        return {
          deveNotificar: false,
          acao: 'registrar_fato_historico',
          destinatarioTipo: null,
          reativaAutomacao: false,
          motivo: 'conversa_nao_esta_mais_na_fila',
        };
      }

      if (!janela.dentro && politica.contingenciaForaHorario === 'enfileirar_proximo_horario_util') {
        return {
          deveNotificar: Boolean(politica.coordenadorId),
          acao: politica.coordenadorId ? 'aguardar_janela_horario' : 'manter_contingencia_fila',
          destinatarioTipo: politica.coordenadorId ? DESTINATARIOS.COORDENADOR : null,
          destinatarioRef: politica.coordenadorId || null,
          reativaAutomacao: false,
          dentroJanelaHorario: false,
          correlacao: {
            transferenciaId: trf.id || null,
            conversaId: (evento.dados && evento.dados.conversa && evento.dados.conversa.id) || null,
          },
          motivo: `${evento.tipo}_fora_do_horario`,
        };
      }

      return {
        deveNotificar: Boolean(politica.coordenadorId),
        acao: politica.coordenadorId ? 'escalonar_coordenador' : 'manter_contingencia_fila',
        destinatarioTipo: politica.coordenadorId ? DESTINATARIOS.COORDENADOR : null,
        destinatarioRef: politica.coordenadorId || null,
        reativaAutomacao: false,
        dentroJanelaHorario: janela.dentro,
        correlacao: {
          transferenciaId: trf.id || null,
          conversaId: (evento.dados && evento.dados.conversa && evento.dados.conversa.id) || null,
        },
        motivo: evento.tipo === EVENTOS_NOTIFICACAO.TRANSFERENCIA_EXPIRADA
          ? 'escalonamento_por_expiracao_do_talk'
          : 'escalonamento_por_recusa_consultor',
      };
    }

    // 2. Eventos de mudança de chamado (Codex -> Anthropic)
    if (
      evento.tipo === EVENTOS_NOTIFICACAO.CHAMADO_POSICIONAMENTO_PUBLICO ||
      evento.tipo === EVENTOS_NOTIFICACAO.CHAMADO_AGUARDANDO_INFORMACAO ||
      evento.tipo === EVENTOS_NOTIFICACAO.CHAMADO_STATUS_ALTERADO
    ) {
      const dados = evento.dados || {};
      const destinatarioRef = dados.contato || dados.destinatarioRef || null;

      // NOT3: exigir destinatário válido e autorizado
      if (!destinatarioRef || dados.autorizado === false) {
        return {
          deveNotificar: false,
          acao: 'destinatario_invalido_ou_nao_autorizado',
          destinatarioTipo: null,
          destinatarioRef: null,
          reativaAutomacao: false,
          dentroJanelaHorario: janela.dentro,
          motivo: 'destinatario_ausente_ou_nao_autorizado',
        };
      }

      const notificacaoId = dados.notificacaoId || `ntf-${empresaChave}-${evento.id || Date.now()}`;

      if (!janela.dentro) {
        return {
          deveNotificar: politica.contingenciaForaHorario === 'enfileirar_proximo_horario_util',
          acao: politica.contingenciaForaHorario === 'enfileirar_proximo_horario_util'
            ? 'aguardar_janela_horario'
            : 'suprimir_fora_janela',
          destinatarioTipo: DESTINATARIOS.CLIENTE,
          destinatarioRef,
          reativaAutomacao: false,
          dentroJanelaHorario: false,
          correlacao: {
            notificacaoId,
            chamado: dados.chamado || null,
            conversaId: dados.conversa || null,
            contato: destinatarioRef,
          },
          motivo: janela.dataInvalida ? 'data_invalida_bloqueada' : 'mudanca_chamado_fora_do_horario',
        };
      }

      return {
        deveNotificar: true,
        acao: 'notificar_destinatario',
        destinatarioTipo: DESTINATARIOS.CLIENTE,
        destinatarioRef,
        reativaAutomacao: false,
        dentroJanelaHorario: true,
        correlacao: {
          notificacaoId,
          chamado: dados.chamado || null,
          conversaId: dados.conversa || null,
          contato: destinatarioRef,
        },
        motivo: evento.tipo,
      };
    }

    if (evento.tipo === EVENTOS_NOTIFICACAO.CHAMADO_SEM_ACEITE_SLA) {
      const dados = evento.dados || {};
      const destRef = politica.coordenadorId || dados.consultorId || null;
      if (!destRef) {
        return {
          deveNotificar: false,
          acao: 'destinatario_invalido_ou_nao_autorizado',
          destinatarioTipo: null,
          destinatarioRef: null,
          reativaAutomacao: false,
          motivo: 'destinatario_ausente_ou_nao_autorizado',
        };
      }
      return {
        deveNotificar: true,
        acao: politica.coordenadorId ? 'escalonar_coordenador' : 'notificar_destinatario',
        destinatarioTipo: politica.coordenadorId ? DESTINATARIOS.COORDENADOR : DESTINATARIOS.CONSULTOR,
        destinatarioRef: destRef,
        reativaAutomacao: false,
        dentroJanelaHorario: janela.dentro,
        correlacao: {
          chamado: dados.chamado || null,
        },
        motivo: 'alerta_sem_aceite_conforme_cadastro',
      };
    }

    return {
      deveNotificar: false,
      acao: 'evento_nao_mapeado',
      reativaAutomacao: false,
    };
  }
}

/**
 * F09.2 — Gerenciador simulado de entrega com rastreio, retentativas controladas,
 * escalonamento e correlação segura de respostas a notificações.
 * Mantém envio real bloqueado por padrão (entregaRealHabilitada = false).
 */
class GerenciadorNotificacoesJaade {
  constructor(opcoes = {}) {
    this.planejador = new PlanejadorNotificacoesJaade();
    this.entregaRealHabilitada = Boolean(opcoes.entregaRealHabilitada);
    this.adaptadorEnvio = typeof opcoes.adaptadorEnvio === 'function' ? opcoes.adaptadorEnvio : null;
    this.maxTentativas = Number.isFinite(opcoes.maxTentativas) ? opcoes.maxTentativas : 3;
    this.backoffBaseMs = Number.isFinite(opcoes.backoffBaseMs) ? opcoes.backoffBaseMs : 30 * 1000;
    this.agoraProvider = typeof opcoes.agoraProvider === 'function' ? opcoes.agoraProvider : () => Date.now();

    this.fila = [];
    this.rastreioPorId = new Map();
    this.correlacoesPorNotificacao = new Map();
    this.correlacoesPorMensagem = new Map();
  }

  _agoraMs() {
    const v = this.agoraProvider();
    if (v instanceof Date) return v.getTime();
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string') return Date.parse(v) || Date.now();
    return Date.now();
  }

  /**
   * Avalia um evento e, se aplicável, enfileira a notificação com rastreio.
   */
  enfileirarDeEvento(evento, politica, textoMensagem = '') {
    const decisao = this.planejador.avaliarEvento(evento, politica);
    if (!decisao.deveNotificar) {
      return { enfileirada: false, decisao };
    }

    const agoraMs = this._agoraMs();
    const notificacaoId = (decisao.correlacao && decisao.correlacao.notificacaoId) ||
      `ntf-${evento.empresa || 'E'}-${evento.id || agoraMs}`;

    const item = {
      notificacaoId,
      empresa: evento.empresa || politica.empresa,
      origem: evento.origem || 'padrao',
      eventoId: evento.id || null,
      eventoTipo: evento.tipo,
      destinatarioTipo: decisao.destinatarioTipo,
      destinatarioRef: decisao.destinatarioRef,
      chamado: (decisao.correlacao && decisao.correlacao.chamado) || null,
      conversaId: (decisao.correlacao && decisao.correlacao.conversaId) || null,
      texto: textoMensagem,
      estado: decisao.acao === 'aguardar_janela_horario'
        ? ESTADOS_ENTREGA.AGUARDANDO_JANELA
        : ESTADOS_ENTREGA.PENDENTE,
      tentativas: 0,
      maxTentativas: this.maxTentativas,
      proximaTentativaEmMs: agoraMs,
      mensagemIdProvedor: null,
      ultimoErro: null,
      historico: [{ estado: ESTADOS_ENTREGA.PENDENTE, emMs: agoraMs, acao: decisao.acao }],
    };

    this.fila.push(item);
    this.rastreioPorId.set(notificacaoId, item);

    // Registra correlação para vincular respostas futuras ao chamado correto
    if (item.chamado || item.conversaId) {
      this.correlacoesPorNotificacao.set(notificacaoId, {
        notificacaoId,
        empresa: item.empresa,
        contato: item.destinatarioRef,
        chamado: item.chamado,
        conversaId: item.conversaId,
        criadaEmMs: agoraMs,
      });
    }

    return { enfileirada: true, notificacaoId, item, decisao };
  }

  /**
   * Processa o próximo item elegível da fila respeitando tentativas controladas,
   * janela de horário e bloqueio de envio real quando desabilitado.
   */
  async processarProximo(politica) {
    const agoraMs = this._agoraMs();
    const item = this.fila.find((i) =>
      (i.estado === ESTADOS_ENTREGA.PENDENTE || i.estado === ESTADOS_ENTREGA.FALHA_TEMPORARIA || i.estado === ESTADOS_ENTREGA.AGUARDANDO_JANELA) &&
      i.proximaTentativaEmMs <= agoraMs
    );

    if (!item) return { processado: false, motivo: 'fila_vazia_ou_aguardando_backoff' };

    if (!politica || politica.habilitada !== true) {
      item.estado = ESTADOS_ENTREGA.CANCELADO;
      item.ultimoErro = 'politica_desabilitada';
      item.historico.push({ estado: item.estado, emMs: agoraMs, erro: item.ultimoErro });
      return { processado: true, estado: item.estado, item };
    }

    const janela = verificarJanelaHorario(politica.janelaHorario, new Date(agoraMs).toISOString());
    if (!janela.dentro) {
      item.estado = ESTADOS_ENTREGA.AGUARDANDO_JANELA;
      item.proximaTentativaEmMs = agoraMs + this.backoffBaseMs;
      return { processado: true, estado: item.estado, motivo: janela.motivo, item };
    }

    if (!this.entregaRealHabilitada || !this.adaptadorEnvio) {
      return {
        processado: false,
        motivo: 'entrega_real_desabilitada',
        item,
      };
    }

    item.tentativas += 1;
    try {
      const res = await this.adaptadorEnvio({
        notificacaoId: item.notificacaoId,
        empresa: item.empresa,
        destinatarioTipo: item.destinatarioTipo,
        destinatarioRef: item.destinatarioRef,
        conversaId: item.conversaId,
        chamado: item.chamado,
        texto: item.texto,
        idempotencyKey: `ntf-envio:${item.empresa}:${item.notificacaoId}`,
      });

      if (res && res.sucesso === true) {
        item.estado = ESTADOS_ENTREGA.ENTREGUE;
        item.mensagemIdProvedor = res.mensagemId || null;
        item.historico.push({ estado: item.estado, emMs: agoraMs, mensagemId: item.mensagemIdProvedor });
        if (item.mensagemIdProvedor && this.correlacoesPorNotificacao.has(item.notificacaoId)) {
          this.correlacoesPorMensagem.set(
            item.mensagemIdProvedor,
            this.correlacoesPorNotificacao.get(item.notificacaoId)
          );
        }
        return { processado: true, estado: item.estado, item };
      }

      throw new Error((res && res.motivo) || 'falha_envio_notificacao');
    } catch (err) {
      item.ultimoErro = err.message;
      if (item.tentativas >= item.maxTentativas) {
        item.estado = ESTADOS_ENTREGA.ESGOTADO;
        item.historico.push({ estado: item.estado, emMs: agoraMs, erro: item.ultimoErro });
        return {
          processado: true,
          estado: item.estado,
          escalonarCoordenador: Boolean(politica.coordenadorId),
          coordenadorId: politica.coordenadorId || null,
          item,
        };
      }

      item.estado = ESTADOS_ENTREGA.FALHA_TEMPORARIA;
      item.proximaTentativaEmMs = agoraMs + (this.backoffBaseMs * item.tentativas);
      item.historico.push({ estado: item.estado, emMs: agoraMs, erro: item.ultimoErro });
      return { processado: true, estado: item.estado, item };
    }
  }

  /**
   * Vincula a resposta do cliente ao chamado correto via notificacaoId ou mensagemId citada,
   * isolando estritamente por empresa e contato.
   */
  resolverCorrelacaoResposta({ empresa, contato, notificacaoId = null, mensagemIdCitada = null }) {
    let corr = null;
    if (notificacaoId && this.correlacoesPorNotificacao.has(notificacaoId)) {
      corr = this.correlacoesPorNotificacao.get(notificacaoId);
    } else if (mensagemIdCitada && this.correlacoesPorMensagem.has(mensagemIdCitada)) {
      corr = this.correlacoesPorMensagem.get(mensagemIdCitada);
    }

    if (!corr) {
      return { correlacionada: false, motivo: 'correlacao_nao_encontrada', deveAbrirNovoChamado: false };
    }

    if (String(corr.empresa) !== String(empresa || '') || String(corr.contato) !== String(contato || '')) {
      return { correlacionada: false, motivo: 'correlacao_nao_autorizada', deveAbrirNovoChamado: false };
    }

    return {
      correlacionada: true,
      notificacaoId: corr.notificacaoId,
      chamado: corr.chamado,
      conversaId: corr.conversaId,
      deveAbrirNovoChamado: false,
    };
  }

  obterRastreio(notificacaoId) {
    return this.rastreioPorId.get(notificacaoId) || null;
  }
}

module.exports = {
  EVENTOS_NOTIFICACAO,
  DESTINATARIOS,
  ESTADOS_ENTREGA,
  criarPoliticaNotificacao,
  verificarJanelaHorario,
  PlanejadorNotificacoesJaade,
  GerenciadorNotificacoesJaade,
};
