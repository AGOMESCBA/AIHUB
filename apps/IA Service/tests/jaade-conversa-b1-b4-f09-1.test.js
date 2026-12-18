'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ESTADOS,
  RESPONSAVEIS,
  OrquestradorJaade,
  EVENTOS_NOTIFICACAO,
  DESTINATARIOS,
  criarPoliticaNotificacao,
  PlanejadorNotificacoesJaade,
} = require('../backend/services/jaade-conversa');

function entrada(overrides = {}) {
  return {
    versao: '1.1',
    empresa: 'E1',
    fonte: 'S1',
    aplicacao: 'A1',
    canal: 'C1',
    conversa: 'V1',
    contato: 'P1',
    evento: 'M1',
    correlacao: 'R1',
    instante: '2026-12-16T17:00:00-04:00',
    tipo: 'texto',
    texto: 'Quero falar com o consultor',
    donoCanal: 'talk',
    setorTransferencia: 'suporte',
    responsavel: 'jaade',
    responsavel_versao: 1,
    ...overrides,
  };
}

test('B1: gera e envia idempotencyKey estável na transferência', async () => {
  let recebido = null;
  const orq = new OrquestradorJaade({
    capacidades: { transferirHumanoReal: true },
    adaptadores: {
      transferirHumano: async (payload) => {
        recebido = payload;
        return {
          status: 202,
          resultado: 'aguardando',
          responsavel_versao: 2,
          notificacao: { situacao: 'enfileirada', mensagem_id: 'msg_1' },
        };
      },
    },
  });

  const r = await orq.processarMensagem(entrada());
  assert.ok(recebido.idempotencyKey && typeof recebido.idempotencyKey === 'string');
  assert.equal(r.notificacaoSituacao, 'enfileirada');
  assert.equal(r.estado, ESTADOS.AGUARDANDO_CONSULTOR);
});

test('B2: 202 aguardando sem notificacao preserva notificacaoSituacao null sem inferir aceite', async () => {
  const orq = new OrquestradorJaade({
    capacidades: { transferirHumanoReal: true },
    adaptadores: {
      transferirHumano: async () => ({
        status: 202,
        resultado: 'aguardando',
        responsavel_versao: 2,
      }),
    },
  });

  const r = await orq.processarMensagem(entrada());
  assert.equal(r.estado, ESTADOS.AGUARDANDO_CONSULTOR);
  assert.equal(r.notificacaoSituacao, null);
});

test('B3: 409 idempotencia_conflito entra em FALHA_PENDENTE e reconcilia sem declarar ATENDIMENTO_HUMANO', async () => {
  const orq = new OrquestradorJaade({
    capacidades: { transferirHumanoReal: true },
    adaptadores: {
      transferirHumano: async () => ({
        sucesso: false,
        status: 409,
        erro: 'idempotencia_conflito',
      }),
    },
  });

  const r = await orq.processarMensagem(entrada());
  assert.equal(r.estado, ESTADOS.FALHA_PENDENTE);
  assert.equal(r.reconciliacaoPendente, true);
  assert.notEqual(r.estado, ESTADOS.ATENDIMENTO_HUMANO);
  assert.notEqual(r.responsavel, RESPONSAVEIS.HUMANO);
  assert.equal(r.proximoPasso, 'reconciliar_conflito_idempotencia_transferencia');
  assert.equal(r.respostaTexto, null);
});

test('B4: 200 repetido trata aceita, aguardando, recusada, expirada e cancelada sem repetir avisos nem reativar bot', async () => {
  const cenarios = [
    { resultado: 'aceita', estadoEsperado: ESTADOS.ATENDIMENTO_HUMANO, respEsperado: RESPONSAVEIS.HUMANO },
    { resultado: 'aguardando', estadoEsperado: ESTADOS.AGUARDANDO_CONSULTOR, respEsperado: RESPONSAVEIS.AGUARDANDO_HUMANO },
    { resultado: 'recusada', estadoEsperado: ESTADOS.AGUARDANDO_CONSULTOR, respEsperado: RESPONSAVEIS.AGUARDANDO_HUMANO },
    { resultado: 'expirada', estadoEsperado: ESTADOS.AGUARDANDO_CONSULTOR, respEsperado: RESPONSAVEIS.AGUARDANDO_HUMANO },
    { resultado: 'cancelada', estadoEsperado: ESTADOS.ATENDIMENTO_HUMANO, respEsperado: RESPONSAVEIS.HUMANO },
  ];

  for (const c of cenarios) {
    const orq = new OrquestradorJaade({
      capacidades: { transferirHumanoReal: true },
      adaptadores: {
        transferirHumano: async () => ({
          sucesso: true,
          status: 200,
          resultado: c.resultado,
          responsavel_versao: 4,
          notificacao: { situacao: 'repetido' },
        }),
      },
    });

    const r = await orq.processarMensagem(entrada({ evento: `M-B4-${c.resultado}` }));
    assert.equal(r.estado, c.estadoEsperado, `falha estado para ${c.resultado}`);
    assert.equal(r.responsavel, c.respEsperado, `falha responsavel para ${c.resultado}`);
    assert.notEqual(r.responsavel, RESPONSAVEIS.JAADE, `não pode reativar bot em ${c.resultado}`);
    assert.equal(r.respostaTexto, null, `não pode repetir aviso em ${c.resultado}`);
  }
});

test('F09.1: consome eventos de transferência do Talk sem reativar bot nem duplicar expiração e aplica janela/contingência', () => {
  const planejador = new PlanejadorNotificacoesJaade();
  const politica = criarPoliticaNotificacao({
    empresa: 'E1',
    habilitada: true,
    coordenadorId: 'coord_1',
    janelaHorario: { inicio: '08:00', fim: '18:00', diasPermitidos: [1, 2, 3, 4, 5] },
    contingenciaForaHorario: 'enfileirar_proximo_horario_util',
    notificarClienteNoAceite: false,
  });

  assert.equal(politica.prazoAceiteMinutos, null);

  // 1. transferencia.aceita -> fato histórico sem reativar bot
  const dAceita = planejador.avaliarEvento({
    id: 'evt_1',
    tipo: EVENTOS_NOTIFICACAO.TRANSFERENCIA_ACEITA,
    em: '2026-12-16T10:00:00-04:00',
    dados: {
      transferencia: { id: 'trf_1', consultor_efetivo: { id: 'usr_1', nome: 'Rafael' } },
      conversa: { id: 'cv_1' },
      na_fila: false,
    },
  }, politica);
  assert.equal(dAceita.acao, 'registrar_fato_historico');
  assert.equal(dAceita.reativaAutomacao, false);
  assert.equal(dAceita.deveNotificar, false);

  // 2. transferencia.expirada (emitida pelo IA Talk) dentro do horário -> escalona coordenador
  const dExp = planejador.avaliarEvento({
    id: 'evt_2',
    tipo: EVENTOS_NOTIFICACAO.TRANSFERENCIA_EXPIRADA,
    em: '2026-12-16T10:15:00-04:00',
    dados: {
      transferencia: { id: 'trf_2' },
      conversa: { id: 'cv_2' },
      na_fila: true,
    },
  }, politica);
  assert.equal(dExp.acao, 'escalonar_coordenador');
  assert.equal(dExp.destinatarioTipo, DESTINATARIOS.COORDENADOR);
  assert.equal(dExp.destinatarioRef, 'coord_1');
  assert.equal(dExp.reativaAutomacao, false);

  // 3. transferencia.recusada fora do horário -> contingência aguarda janela
  const dRecFora = planejador.avaliarEvento({
    id: 'evt_3',
    tipo: EVENTOS_NOTIFICACAO.TRANSFERENCIA_RECUSADA,
    em: '2026-12-16T21:30:00-04:00',
    dados: {
      transferencia: { id: 'trf_3' },
      conversa: { id: 'cv_3' },
      na_fila: true,
    },
  }, politica);
  assert.equal(dRecFora.acao, 'aguardar_janela_horario');
  assert.equal(dRecFora.dentroJanelaHorario, false);
  assert.equal(dRecFora.reativaAutomacao, false);

  // 4. Evento de mudança de chamado -> notifica cliente com notificacaoId e suprime duplicado
  const evtChamado = {
    id: 'evt_4',
    tipo: EVENTOS_NOTIFICACAO.CHAMADO_POSICIONAMENTO_PUBLICO,
    em: '2026-12-16T11:00:00-04:00',
    dados: { chamado: 'SE-9988', conversa: 'cv_4', contato: 'P1', notificacaoId: 'ntf_9988' },
  };
  const dChamado = planejador.avaliarEvento(evtChamado, politica);
  assert.equal(dChamado.acao, 'notificar_destinatario');
  assert.equal(dChamado.destinatarioTipo, DESTINATARIOS.CLIENTE);
  assert.equal(dChamado.correlacao.notificacaoId, 'ntf_9988');

  const dDup = planejador.avaliarEvento(evtChamado, politica);
  assert.equal(dDup.duplicado, true);
  assert.equal(dDup.deveNotificar, false);
});
