'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ESTADOS,
  FLUXOS,
  RESPONSAVEIS,
  OrquestradorJaade,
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
    evento: `M-${Math.random().toString(36).slice(2, 8)}`,
    correlacao: 'R1',
    instante: '2026-12-16T16:30:00-04:00',
    tipo: 'texto',
    texto: 'Olá',
    donoCanal: 'talk',
    responsavel: 'jaade',
    responsavel_versao: 1,
    ...overrides,
  };
}

test('A1: envia setor, consultor e responsavel_versao; trata HTTP 202 como fila e nao_enviada sem falhar', async () => {
  let payloadTransferencia = null;
  const orq = new OrquestradorJaade({
    capacidades: {
      consultarConsultoresReal: true,
      transferirHumanoReal: true,
    },
    adaptadores: {
      consultarConsultores: async ({ setor }) => ({
        sucesso: true,
        itens: [{
          id: 'usr_rafael',
          nome: 'Rafael Souza',
          telefone: '+55 65 9••••-0001',
          setores: [{ codigo: setor, nome: 'Suporte' }],
          disponibilidade: 'desconhecida',
        }],
        setor: { codigo: setor, nome: 'Suporte' },
      }),
      transferirHumano: async (payload) => {
        payloadTransferencia = payload;
        return {
          status: 202,
          resultado: 'aguardando',
          responsavel_versao: 2,
          consultor: { id: 'usr_rafael', nome: 'Rafael Souza' },
          notificacao: { situacao: 'nao_enviada', motivo: 'sem_permissao' },
        };
      },
    },
  });

  const r = await orq.processarMensagem(entrada({
    evento: 'M-A1',
    setorTransferencia: 'suporte',
    texto: 'Quero falar com o consultor Rafael',
  }));

  assert.equal(payloadTransferencia.setor, 'suporte');
  assert.equal(payloadTransferencia.consultor, 'usr_rafael');
  assert.equal(payloadTransferencia.responsavel_versao, 1);
  assert.equal(r.estado, ESTADOS.AGUARDANDO_CONSULTOR);
  assert.equal(r.responsavel, RESPONSAVEIS.AGUARDANDO_HUMANO);
  assert.equal(r.responsavel_versao, 2);
  assert.equal(r.notificacaoSituacao, 'nao_enviada');
  assert.equal(r.proximoPasso, 'aguardar_fila_notificacao_nao_enviada');
});

test('A2: falha definitiva na transferência mantém conversa com Jaade; resultado incerto exige reconciliação', async () => {
  // 1. Falha definitiva
  const orqDefinitivo = new OrquestradorJaade({
    capacidades: { transferirHumanoReal: true },
    adaptadores: {
      transferirHumano: async () => ({
        sucesso: false,
        status: 400,
        recusaDefinitiva: true,
        motivo: 'setor_invalido',
      }),
    },
  });

  const r1 = await orqDefinitivo.processarMensagem(entrada({
    evento: 'M-A2-1',
    texto: 'Quero falar com um consultor',
  }));
  assert.equal(r1.acaoExternaIndisponivel, true);
  assert.equal(r1.responsavel, RESPONSAVEIS.JAADE);
  assert.equal(r1.estado, ESTADOS.EM_ATENDIMENTO);

  const r2 = await orqDefinitivo.processarMensagem(entrada({
    evento: 'M-A2-2',
    texto: 'Tudo bem, quero abrir um chamado então',
  }));
  assert.equal(r2.status, 'aceita');
  assert.equal(r2.fluxo, FLUXOS.ABERTURA);

  // 2. Resultado incerto -> reconciliacaoPendente bloqueia próximas mensagens até reconciliar
  const orqIncerto = new OrquestradorJaade({
    capacidades: { transferirHumanoReal: true },
    adaptadores: {
      transferirHumano: async () => ({
        sucesso: false,
        resultadoIncerto: true,
        motivo: 'timeout_rede',
      }),
    },
  });

  const rInc1 = await orqIncerto.processarMensagem(entrada({
    evento: 'M-A2-INC-1',
    texto: 'Quero falar com um atendente',
  }));
  assert.equal(rInc1.estado, ESTADOS.FALHA_PENDENTE);
  assert.equal(rInc1.reconciliacaoPendente, true);

  const rInc2 = await orqIncerto.processarMensagem(entrada({
    evento: 'M-A2-INC-2',
    texto: 'Oi?',
  }));
  assert.equal(rInc2.status, 'ignorada');
  assert.equal(rInc2.motivo, 'reconciliacao_pendente');
  assert.equal(rInc2.respostaTexto, null);
});

test('A3: atualizarResponsavel antes da primeira mensagem guarda restrição prévia e bloqueia v1', async () => {
  const orq = new OrquestradorJaade();

  const pre = orq.atualizarResponsavel({
    empresa: 'E1',
    aplicacao: 'A1',
    canal: 'C1',
    conversa: 'V-PRE',
    responsavel: 'humano',
    responsavel_versao: 3,
  });
  assert.equal(pre.atualizado, true);
  assert.equal(pre.pendenteCriacaoContexto, true);

  const r = await orq.processarMensagem(entrada({
    evento: 'M-A3',
    conversa: 'V-PRE',
    responsavel: 'jaade',
    responsavel_versao: 1,
    texto: 'Olá',
  }));
  assert.equal(r.status, 'ignorada');
  assert.equal(r.responsavel, RESPONSAVEIS.HUMANO);
  assert.equal(r.responsavel_versao, 3);
  assert.equal(r.respostaTexto, null);
});

test('A4: nunca fabrica versao em atualizarResponsavel quando responsavel_versao for null/ausente', async () => {
  const orq = new OrquestradorJaade();
  await orq.processarMensagem(entrada({
    evento: 'M-A4-1',
    responsavel: 'humano',
    responsavel_versao: 3,
  }));

  const ret = orq.atualizarResponsavel({
    empresa: 'E1',
    aplicacao: 'A1',
    canal: 'C1',
    conversa: 'V1',
    responsavel: 'jaade',
    responsavel_versao: null,
  });
  assert.equal(ret.atualizado, false);
  assert.equal(ret.motivo, 'versao_responsavel_obrigatoria');

  const r = await orq.processarMensagem(entrada({
    evento: 'M-A4-2',
    responsavel: 'jaade',
    responsavel_versao: 3,
    texto: 'Oi',
  }));
  assert.equal(r.status, 'ignorada');
  assert.equal(r.respostaTexto, null);
});

test('A5: bloqueia "sim" ambíguo após correção, resposta atrasada, expiração por relógio injetável e confirmações concorrentes', async () => {
  let relogioMs = Date.parse('2026-12-16T10:00:00-04:00');
  let aberturasChamadas = 0;

  const orq = new OrquestradorJaade({
    rascunhoTtlMs: 60 * 1000,
    agoraProvider: () => relogioMs,
    capacidades: {
      identificarContatoReal: true,
      abrirChamadoReal: true,
    },
    adaptadores: {
      identificarContato: async () => ({
        status: 'verificado',
        solicitante: { id: 'P1' },
        produtoPadrao: 'TOTVS Protheus',
        ambientePadrao: 'producao',
      }),
      abrirChamado: async () => {
        aberturasChamadas += 1;
        await new Promise((r) => setTimeout(r, 15));
        return { sucesso: true, protocolo: 'SE-2026-0001' };
      },
    },
  });

  // 1. Entrada completa -> prévia v1
  const r1 = await orq.processarMensagem(entrada({
    evento: 'M-A5-1',
    texto: 'Erro ao faturar pedidos',
  }));
  assert.equal(r1.estado, ESTADOS.AGUARDANDO_CONFIRMACAO);
  assert.equal(r1.rascunhoVersao, 1);

  // 2. Correção -> prévia v2
  relogioMs += 10 * 1000;
  const r2 = await orq.processarMensagem(entrada({
    evento: 'M-A5-2',
    texto: 'Corrigir para homologação',
  }));
  assert.equal(r2.rascunhoVersao, 2);

  // 3. "sim" ambíguo sem versão após correção deve ser recusado e reapresentar prévia v2
  relogioMs += 5 * 1000;
  const rAmbiguo = await orq.processarMensagem(entrada({
    evento: 'M-A5-3',
    texto: 'sim',
  }));
  assert.equal(rAmbiguo.proximoPasso, 'reapresentar_previa_por_ambiguidade');
  assert.equal(aberturasChamadas, 0);

  // 4. Resposta atrasada (mensagemEm anterior à emissão da prévia v2) deve ser recusada
  relogioMs += 5 * 1000;
  const rAtrasada = await orq.processarMensagem(entrada({
    evento: 'M-A5-4',
    texto: 'sim v2',
    mensagemEm: '2026-12-16T10:00:05-04:00',
  }));
  assert.equal(rAtrasada.proximoPasso, 'confirmacao_versao_antiga_recusada');
  assert.equal(aberturasChamadas, 0);

  // 5. Duas confirmações concorrentes válidas para v2 -> apenas 1 abertura real
  relogioMs += 5 * 1000;
  const [c1, c2] = await Promise.all([
    orq.processarMensagem(entrada({ evento: 'M-A5-CONF-1', texto: 'sim v2' })),
    orq.processarMensagem(entrada({ evento: 'M-A5-CONF-2', texto: 'sim v2' })),
  ]);
  assert.equal(aberturasChamadas, 1);
  const passos = [c1.proximoPasso, c2.proximoPasso].sort();
  assert.deepEqual(passos, ['chamado_ja_registrado_sem_duplicidade', 'chamado_registrado']);

  // 6. Expiração validada pelo relógio confiável injetável mesmo com instante antigo no payload
  const orqExp = new OrquestradorJaade({
    rascunhoTtlMs: 30 * 1000,
    agoraProvider: () => relogioMs,
    capacidades: { identificarContatoReal: true },
    adaptadores: {
      identificarContato: async () => ({
        status: 'verificado',
        solicitante: { id: 'P1' },
        produtoPadrao: 'TOTVS Protheus',
        ambientePadrao: 'producao',
      }),
    },
  });
  await orqExp.processarMensagem(entrada({
    evento: 'M-EXP-1',
    conversa: 'V-EXP',
    texto: 'Erro no faturamento',
  }));
  relogioMs += 60 * 1000; // avança relógio confiável além do TTL
  const rExp = await orqExp.processarMensagem(entrada({
    evento: 'M-EXP-2',
    conversa: 'V-EXP',
    instante: '2026-12-16T10:00:01-04:00', // payload com hora antiga não engana o relógio
    texto: 'sim',
  }));
  assert.equal(rExp.estado, ESTADOS.EXPIRADO);
});

test('F03.3: entrada completa, duas mensagens simultâneas, troca de assunto preservando rascunho e cancelamento', async () => {
  const orq = new OrquestradorJaade({
    capacidades: { identificarContatoReal: true },
    adaptadores: {
      identificarContato: async () => ({
        status: 'verificado',
        solicitante: { id: 'P1' },
      }),
    },
  });

  // 1. Entrada completa em mensagem única (relato + sistema + ambiente) -> vai direto à prévia
  const rCompleta = await orq.processarMensagem(entrada({
    evento: 'M-F033-1',
    conversa: 'V-F033',
    texto: 'Estou com erro no faturamento do Protheus em produção',
  }));
  assert.equal(rCompleta.estado, ESTADOS.AGUARDANDO_CONFIRMACAO);
  assert.deepEqual(rCompleta.dadosFaltantes, []);

  // 2. Troca de assunto no meio da abertura -> preserva o rascunho anterior
  const rTroca = await orq.processarMensagem(entrada({
    evento: 'M-F033-2',
    conversa: 'V-F033',
    texto: 'Aliás, como está meu chamado #9988?',
  }));
  assert.equal(rTroca.fluxo, FLUXOS.CONSULTA);
  assert.equal(rTroca.rascunhoPreservado, true);

  // 3. Retomada recupera a prévia preservada sem repetir perguntas
  const rRetoma = await orq.processarMensagem(entrada({
    evento: 'M-F033-3',
    conversa: 'V-F033',
    texto: 'quero continuar atendimento',
  }));
  assert.equal(rRetoma.estado, ESTADOS.AGUARDANDO_CONFIRMACAO);
  assert.equal(rRetoma.proximoPasso, 'retomar_previa_preservada');

  // 4. Cancelamento impede ação posterior
  const rCancela = await orq.processarMensagem(entrada({
    evento: 'M-F033-4',
    conversa: 'V-F033',
    texto: 'cancelar',
  }));
  assert.equal(rCancela.estado, ESTADOS.CANCELADO);

  const rPosCancela = await orq.processarMensagem(entrada({
    evento: 'M-F033-5',
    conversa: 'V-F033',
    texto: 'sim',
  }));
  assert.equal(rPosCancela.estado, ESTADOS.CANCELADO);
  assert.equal(rPosCancela.proximoPasso, 'solicitar_retomada_apos_expiracao_ou_cancelamento');

  // 5. Duas mensagens simultâneas na mesma conversa executam em ordem serial
  const [s1, s2] = await Promise.all([
    orq.processarMensagem(entrada({ evento: 'M-SIM-1', conversa: 'V-SIM', texto: 'Erro no Protheus' })),
    orq.processarMensagem(entrada({ evento: 'M-SIM-2', conversa: 'V-SIM', texto: 'Em homologação' })),
  ]);
  assert.equal(s1.status, 'aceita');
  assert.equal(s2.status, 'aceita');
  assert.equal(s2.estado, ESTADOS.AGUARDANDO_CONFIRMACAO);
});
