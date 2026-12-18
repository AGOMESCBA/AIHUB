'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ESTADOS,
  RESPONSAVEIS,
  OrquestradorJaade,
  EVENTOS_NOTIFICACAO,
  ESTADOS_ENTREGA,
  criarPoliticaNotificacao,
  verificarJanelaHorario,
  PlanejadorNotificacoesJaade,
  GerenciadorNotificacoesJaade,
} = require('../backend/services/jaade-conversa');

function entradaBase(overrides = {}) {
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
    instante: '2026-12-16T12:00:00Z',
    tipo: 'texto',
    texto: 'Quero falar com o consultor',
    donoCanal: 'talk',
    setorTransferencia: 'suporte',
    responsavel: 'jaade',
    responsavel_versao: 1,
    ...overrides,
  };
}

test('B5: falha definitiva encerra intenção e nova intenção gera chave nova; resultado incerto preserva pedido; devolução com versão nova gera nova chave', async () => {
  const chavesEnviadas = [];
  let modo = 'falha_400';

  const orq = new OrquestradorJaade({
    capacidades: { transferirHumanoReal: true },
    adaptadores: {
      transferirHumano: async (payload) => {
        chavesEnviadas.push(payload.idempotencyKey);
        if (modo === 'falha_400') {
          return { sucesso: false, status: 400, recusaDefinitiva: true, motivo: 'setor_invalido' };
        }
        if (modo === 'incerto') {
          return { sucesso: false, resultadoIncerto: true, motivo: 'timeout' };
        }
        return {
          status: 202,
          resultado: 'aguardando',
          responsavel_versao: payload.responsavel_versao + 1,
          notificacao: { situacao: 'enfileirada' },
        };
      },
    },
  });

  // 1. M1 para suporte com falha definitiva 400 -> encerra intenção
  await orq.processarMensagem(entradaBase({ evento: 'M1', setorTransferencia: 'suporte' }));
  // 2. M2 para financeiro -> deve gerar chave NOVA (não reutilizar M1)
  modo = 'sucesso_202';
  await orq.processarMensagem(entradaBase({ evento: 'M2', setorTransferencia: 'financeiro' }));

  assert.equal(chavesEnviadas[0], 'trf:E1:C1:V1:M1');
  assert.equal(chavesEnviadas[1], 'trf:E1:C1:V1:M2');
  assert.notEqual(chavesEnviadas[0], chavesEnviadas[1]);

  // 3. Devolução à Jaade com versão nova (3) -> nova intenção M3 gera chave nova
  const dev = orq.atualizarResponsavel({
    empresa: 'E1',
    aplicacao: 'A1',
    canal: 'C1',
    conversa: 'V1',
    responsavel: 'jaade',
    responsavel_versao: 3,
  });
  assert.equal(dev.atualizado, true);
  assert.equal(dev.responsavel, RESPONSAVEIS.JAADE);

  await orq.processarMensagem(entradaBase({
    evento: 'M3',
    setorTransferencia: 'suporte',
    responsavel: 'jaade',
    responsavel_versao: 3,
  }));
  assert.equal(chavesEnviadas[2], 'trf:E1:C1:V1:M3');

  // 4. Resultado incerto preserva pedido original para conciliação
  const orqInc = new OrquestradorJaade({
    capacidades: { transferirHumanoReal: true },
    adaptadores: {
      transferirHumano: async () => ({ sucesso: false, resultadoIncerto: true, motivo: 'timeout' }),
    },
  });
  await orqInc.processarMensagem(entradaBase({ evento: 'M-INC' }));
  const ctxInc = orqInc.contextos.get('E1::C1::V1::P1');
  assert.equal(ctxInc.reconciliacaoPendente, true);
  assert.equal(ctxInc.transferenciaPendente.idempotencyKey, 'trf:E1:C1:V1:M-INC');
});

test('NOT1: exige ativação explícita (politica.habilitada === true) antes de qualquer envio', () => {
  const planejador = new PlanejadorNotificacoesJaade();
  const politicaDesligada = criarPoliticaNotificacao({
    empresa: 'E1',
    habilitada: false,
  });

  const dec = planejador.avaliarEvento({
    id: 'M1',
    empresa: 'E1',
    tipo: EVENTOS_NOTIFICACAO.CHAMADO_STATUS_ALTERADO,
    em: '2026-12-16T12:00:00Z',
    dados: { contato: 'P1', chamado: 'SE-100' },
  }, politicaDesligada);

  assert.equal(dec.deveNotificar, false);
  assert.equal(dec.acao, 'politica_desabilitada');
});

test('NOT2: isola deduplicação por empresa e origem e valida empresa da política', () => {
  const planejador = new PlanejadorNotificacoesJaade();
  const polE1 = criarPoliticaNotificacao({ empresa: 'E1', habilitada: true });
  const polE2 = criarPoliticaNotificacao({ empresa: 'E2', habilitada: true });

  const d1 = planejador.avaliarEvento({
    id: 'M1',
    empresa: 'E1',
    origem: 'softexpert',
    tipo: EVENTOS_NOTIFICACAO.CHAMADO_STATUS_ALTERADO,
    em: '2026-12-16T12:00:00Z',
    dados: { contato: 'P1', chamado: 'SE-100' },
  }, polE1);
  assert.equal(d1.deveNotificar, true);

  // Mesmo tipo e ID M1 em E2 ativa NÃO é duplicado de E1
  const d2 = planejador.avaliarEvento({
    id: 'M1',
    empresa: 'E2',
    origem: 'softexpert',
    tipo: EVENTOS_NOTIFICACAO.CHAMADO_STATUS_ALTERADO,
    em: '2026-12-16T12:00:00Z',
    dados: { contato: 'P1', chamado: 'SE-200' },
  }, polE2);
  assert.equal(d2.deveNotificar, true);
  assert.equal(d2.duplicado, undefined);

  // Repetição legítima dentro da mesma empresa e origem É suprimida
  const d1Rep = planejador.avaliarEvento({
    id: 'M1',
    empresa: 'E1',
    origem: 'softexpert',
    tipo: EVENTOS_NOTIFICACAO.CHAMADO_STATUS_ALTERADO,
    em: '2026-12-16T12:00:00Z',
    dados: { contato: 'P1', chamado: 'SE-100' },
  }, polE1);
  assert.equal(d1Rep.duplicado, true);
  assert.equal(d1Rep.deveNotificar, false);

  // Empresa do evento divergente da política é negada
  const dDiv = planejador.avaliarEvento({
    id: 'M2',
    empresa: 'E2',
    tipo: EVENTOS_NOTIFICACAO.CHAMADO_STATUS_ALTERADO,
    em: '2026-12-16T12:00:00Z',
    dados: { contato: 'P1', chamado: 'SE-200' },
  }, polE1);
  assert.equal(dDiv.deveNotificar, false);
  assert.equal(dDiv.acao, 'empresa_divergente_negada');
});

test('NOT3: dados vazios ou sem destinatário válido bloqueiam notificação', () => {
  const planejador = new PlanejadorNotificacoesJaade();
  const pol = criarPoliticaNotificacao({ empresa: 'E1', habilitada: true });

  const dec = planejador.avaliarEvento({
    id: 'M2',
    empresa: 'E1',
    tipo: EVENTOS_NOTIFICACAO.CHAMADO_STATUS_ALTERADO,
    em: '2026-12-16T12:00:00Z',
    dados: {},
  }, pol);

  assert.equal(dec.deveNotificar, false);
  assert.equal(dec.destinatarioRef, null);
  assert.equal(dec.acao, 'destinatario_invalido_ou_nao_autorizado');
});

test('NOT4: aplica janela no fuso da empresa, bloqueia data inválida e diasPermitidos vazio e preserva fato histórico', () => {
  const planejador = new PlanejadorNotificacoesJaade();
  const pol = criarPoliticaNotificacao({
    empresa: 'E1',
    habilitada: true,
    notificarClienteNoAceite: true,
    janelaHorario: {
      inicio: '00:00',
      fim: '00:01',
      diasPermitidos: [],
      fuso: 'America/Cuiaba',
    },
    contingenciaForaHorario: 'enfileirar_proximo_horario_util',
  });

  const dec = planejador.avaliarEvento({
    id: 'M3',
    empresa: 'E1',
    tipo: EVENTOS_NOTIFICACAO.TRANSFERENCIA_ACEITA,
    em: '2026-12-16T12:00:00Z',
    dados: {
      transferencia: { id: 'trf_3', consultor_efetivo: { id: 'usr_1', nome: 'Rafael' } },
      conversa: { id: 'V1' },
    },
  }, pol);

  assert.equal(dec.dentroJanelaHorario, false);
  assert.equal(dec.acao, 'aguardar_janela_horario');
  assert.equal(dec.reativaAutomacao, false);

  // Data inválida deve ser bloqueada
  const jInvalida = verificarJanelaHorario({
    inicio: '08:00',
    fim: '18:00',
    diasPermitidos: [1, 2, 3, 4, 5],
    fuso: 'America/Cuiaba',
  }, 'data-invalida');
  assert.equal(jInvalida.dentro, false);
  assert.equal(jInvalida.dataInvalida, true);

  // Fuso America/Cuiaba (UTC-4): 12:00Z = 08:00 local (dentro de 08:00-18:00)
  const jFuso = verificarJanelaHorario({
    inicio: '08:00',
    fim: '18:00',
    diasPermitidos: [3], // 2026-12-16 é quarta-feira (3)
    fuso: 'America/Cuiaba',
  }, '2026-12-16T12:00:00Z');
  assert.equal(jFuso.dentro, true);
});

test('F09.2: entrega simulada com rastreio, retentativas, escalonamento, bloqueio real padrão e correlação de resposta', async () => {
  let relogioMs = Date.parse('2026-12-16T14:00:00Z'); // 10:00 America/Cuiaba
  const pol = criarPoliticaNotificacao({
    empresa: 'E1',
    habilitada: true,
    coordenadorId: 'coord_1',
    janelaHorario: { inicio: '08:00', fim: '18:00', diasPermitidos: [3], fuso: 'America/Cuiaba' },
  });

  // 1. Entrega real desabilitada por padrão
  const gerBloqueado = new GerenciadorNotificacoesJaade({ agoraProvider: () => relogioMs });
  gerBloqueado.enfileirarDeEvento({
    id: 'EVT-BLQ',
    empresa: 'E1',
    tipo: EVENTOS_NOTIFICACAO.CHAMADO_POSICIONAMENTO_PUBLICO,
    em: '2026-12-16T14:00:00Z',
    dados: { contato: 'P1', chamado: 'SE-500', conversa: 'V1', notificacaoId: 'ntf_500' },
  }, pol, 'Novo posicionamento');
  const resBloq = await gerBloqueado.processarProximo(pol);
  assert.equal(resBloq.processado, false);
  assert.equal(resBloq.motivo, 'entrega_real_desabilitada');

  // 2. Falha temporária -> sucesso na 2ª tentativa + correlação de resposta
  let tentativas = 0;
  const ger = new GerenciadorNotificacoesJaade({
    entregaRealHabilitada: true,
    maxTentativas: 2,
    backoffBaseMs: 30 * 1000,
    agoraProvider: () => relogioMs,
    adaptadorEnvio: async () => {
      tentativas += 1;
      if (tentativas === 1) return { sucesso: false, motivo: 'erro_rede' };
      return { sucesso: true, mensagemId: 'msg_prov_500' };
    },
  });

  ger.enfileirarDeEvento({
    id: 'EVT-1',
    empresa: 'E1',
    tipo: EVENTOS_NOTIFICACAO.CHAMADO_POSICIONAMENTO_PUBLICO,
    em: '2026-12-16T14:00:00Z',
    dados: { contato: 'P1', chamado: 'SE-500', conversa: 'V1', notificacaoId: 'ntf_500' },
  }, pol, 'Novo posicionamento no chamado SE-500');

  const t1 = await ger.processarProximo(pol);
  assert.equal(t1.estado, ESTADOS_ENTREGA.FALHA_TEMPORARIA);

  relogioMs += 31 * 1000;
  const t2 = await ger.processarProximo(pol);
  assert.equal(t2.estado, ESTADOS_ENTREGA.ENTREGUE);
  assert.equal(ger.obterRastreio('ntf_500').mensagemIdProvedor, 'msg_prov_500');

  // Resposta citando mensagemId do provedor vincula ao chamado SE-500 sem abrir novo chamado
  const corrOk = ger.resolverCorrelacaoResposta({
    empresa: 'E1',
    contato: 'P1',
    mensagemIdCitada: 'msg_prov_500',
  });
  assert.equal(corrOk.correlacionada, true);
  assert.equal(corrOk.chamado, 'SE-500');
  assert.equal(corrOk.deveAbrirNovoChamado, false);

  // Isolamento: outro contato/empresa não acessa correlação
  const corrNegada = ger.resolverCorrelacaoResposta({
    empresa: 'E2',
    contato: 'P1',
    notificacaoId: 'ntf_500',
  });
  assert.equal(corrNegada.correlacionada, false);
  assert.equal(corrNegada.deveAbrirNovoChamado, false);

  // 3. Esgotamento de tentativas -> escalona coordenador
  const gerEsgota = new GerenciadorNotificacoesJaade({
    entregaRealHabilitada: true,
    maxTentativas: 2,
    backoffBaseMs: 1000,
    agoraProvider: () => relogioMs,
    adaptadorEnvio: async () => ({ sucesso: false, motivo: 'canal_offline' }),
  });
  gerEsgota.enfileirarDeEvento({
    id: 'EVT-2',
    empresa: 'E1',
    tipo: EVENTOS_NOTIFICACAO.CHAMADO_AGUARDANDO_INFORMACAO,
    em: '2026-12-16T14:00:00Z',
    dados: { contato: 'P1', chamado: 'SE-600', conversa: 'V2', notificacaoId: 'ntf_600' },
  }, pol, 'Precisamos de mais informações');
  await gerEsgota.processarProximo(pol);
  relogioMs += 2000;
  const resEsg = await gerEsgota.processarProximo(pol);
  assert.equal(resEsg.estado, ESTADOS_ENTREGA.ESGOTADO);
  assert.equal(resEsg.escalonarCoordenador, true);
  assert.equal(resEsg.coordenadorId, 'coord_1');
});
