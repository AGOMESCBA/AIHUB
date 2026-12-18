'use strict';

/**
 * Registro explícito de capacidades externas da Jaade IA.
 * Todas as integrações externas reais permanecem DESABILITADAS por padrão,
 * com suporte a adaptadores simulados injetados para testes isolados.
 */
function criarCapacidadesPadrao(overrides = {}) {
  return {
    identificarContatoReal: Boolean(overrides.identificarContatoReal),
    consultarConsultoresReal: Boolean(overrides.consultarConsultoresReal),
    consultarRadarReal: Boolean(overrides.consultarRadarReal),
    prepararPreviaReal: Boolean(overrides.prepararPreviaReal),
    abrirChamadoReal: Boolean(overrides.abrirChamadoReal),
    consultarChamadoReal: Boolean(overrides.consultarChamadoReal),
    complementarChamadoReal: Boolean(overrides.complementarChamadoReal),
    transferirHumanoReal: Boolean(overrides.transferirHumanoReal),
    enviarMensagemReal: Boolean(overrides.enviarMensagemReal),
  };
}

/**
 * Cria o conjunto de adaptadores padrão com ações externas bloqueadas.
 * Contratos alinhados à v1.1 (incluindo GET /v1/consultores e POST /v1/conversas/:id/transferir).
 *
 * @param {object} [adaptadores]
 * @returns {object}
 */
function criarAdaptadores(adaptadores = {}) {
  const bloqueado = (operacao, dependencia) => async () => ({
    sucesso: false,
    motivo: 'acao_externa_indisponivel',
    recusaDefinitiva: true,
    operacao,
    dependencia,
    podeRepetir: false,
  });

  return {
    identificarContato: adaptadores.identificarContato || bloqueado('identificar_contato', 'F02 (Codex)'),
    consultarConsultores: adaptadores.consultarConsultores || bloqueado('consultar_consultores', 'F06.1 (Claude - GET /v1/consultores)'),
    consultarRadar: adaptadores.consultarRadar || bloqueado('consultar_radar', 'F08 (Codex)'),
    prepararPrevia: adaptadores.prepararPrevia || bloqueado('preparar_previa', 'F04 (Codex)'),
    abrirChamado: adaptadores.abrirChamado || bloqueado('confirmar_abertura', 'F04 (Codex)'),
    consultarChamado: adaptadores.consultarChamado || bloqueado('consultar_chamado', 'F05 (Codex)'),
    complementarChamado: adaptadores.complementarChamado || bloqueado('complementar_chamado', 'F05 (Codex)'),
    transferirHumano: adaptadores.transferirHumano || bloqueado('transferir_humano', 'F06.1 (Claude - POST /v1/conversas/:id/transferir)'),
    enviarResposta: adaptadores.enviarResposta || bloqueado('entregar_resposta', 'F01/F06 (Claude - POST /v1/conversas/:id/mensagens)'),
  };
}

module.exports = {
  criarCapacidadesPadrao,
  criarAdaptadores,
};
