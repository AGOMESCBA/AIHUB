'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  INTENCOES,
  LISTA_INTENCOES,
  ESTADOS,
  FLUXOS,
  RESPONSAVEIS,
  podeTransicionar,
  OrquestradorJaade,
} = require('../backend/services/jaade-conversa');

function eventoBase(overrides = {}) {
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
    instante: '2026-12-16T15:30:00-04:00',
    tipo: 'texto',
    texto: 'Olá',
    donoCanal: 'talk',
    responsavel: 'jaade',
    responsavel_versao: 1,
    ...overrides,
  };
}

test('F03.1: catálogo possui as 16 intenções mínimas e matriz de transições valida regras críticas', () => {
  assert.equal(LISTA_INTENCOES.length, 16);
  assert.equal(podeTransicionar(ESTADOS.INICIAL, ESTADOS.EM_ATENDIMENTO), true);
  assert.equal(podeTransicionar(ESTADOS.ATENDIMENTO_HUMANO, ESTADOS.REGISTRANDO_CHAMADO), false);
  assert.equal(podeTransicionar(ESTADOS.CANCELADO, ESTADOS.REGISTRANDO_CHAMADO), false);
});

test('F03.1: diferencia abertura, consulta, complemento, resposta a aviso, transferência e cancelamento em simulação', async () => {
  const orq = new OrquestradorJaade({
    capacidades: { identificarContatoReal: true },
    adaptadores: {
      identificarContato: async ({ contato }) => ({
        status: 'verificado',
        solicitante: { id: contato, nome: 'Solicitante Simulado' },
        fonte: 'S1',
        produtoPadrao: 'TOTVS Protheus',
        ambientePadrao: 'producao',
      }),
    },
  });

  // 1. Abertura aproveitando dados conhecidos (sistema e ambiente já vêm do cadastro simulado)
  const rAbertura = await orq.processarMensagem(eventoBase({
    evento: 'M-ABERTURA',
    conversa: 'V-ABERTURA',
    texto: 'Não consigo faturar os pedidos',
  }));
  assert.equal(rAbertura.intencao, INTENCOES.NOVA_SOLICITACAO);
  assert.equal(rAbertura.fluxo, FLUXOS.ABERTURA);
  assert.equal(rAbertura.estado, ESTADOS.AGUARDANDO_CONFIRMACAO);
  assert.deepEqual(rAbertura.dadosFaltantes, []);
  assert.equal(rAbertura.acaoExternaDesabilitada, true);
  assert.match(rAbertura.dependenciaExterna, /F04/);

  // 2. Consulta (ação externa desabilitada aguardando F05)
  const rConsulta = await orq.processarMensagem(eventoBase({
    evento: 'M-CONSULTA',
    conversa: 'V-CONSULTA',
    texto: 'Alguma novidade sobre meu chamado?',
  }));
  assert.equal(rConsulta.intencao, INTENCOES.CONSULTA_CHAMADO);
  assert.equal(rConsulta.fluxo, FLUXOS.CONSULTA);
  assert.equal(rConsulta.estado, ESTADOS.CONSULTANDO_CHAMADO);
  assert.equal(rConsulta.acaoExternaDesabilitada, true);
  assert.match(rConsulta.dependenciaExterna, /F05/);

  // 3. Complemento com protocolo
  const rComp = await orq.processarMensagem(eventoBase({
    evento: 'M-COMP',
    conversa: 'V-COMP',
    texto: 'Quero complementar o chamado #12345 com mais detalhes',
  }));
  assert.equal(rComp.intencao, INTENCOES.COMPLEMENTACAO_CHAMADO);
  assert.equal(rComp.fluxo, FLUXOS.COMPLEMENTO);
  assert.equal(rComp.estado, ESTADOS.COMPLEMENTANDO_CHAMADO);
  assert.equal(rComp.dadosConhecidos.chamadoRelacionado, '12345');
  assert.equal(rComp.acaoExternaDesabilitada, true);

  // 4. Resposta a aviso / resolução sem encerrar automaticamente
  const rAviso = await orq.processarMensagem(eventoBase({
    evento: 'M-AVISO',
    conversa: 'V-AVISO',
    texto: 'Obrigado, resolveu o problema!',
  }));
  assert.equal(rAviso.intencao, INTENCOES.INFORMACAO_RESOLUCAO);
  assert.equal(rAviso.fluxo, FLUXOS.RESPOSTA_AVISO);
  assert.equal(rAviso.estado, ESTADOS.RESPONDENDO_AVISO);
  assert.equal(rAviso.proximoPasso, 'registrar_retorno_resolucao_sem_encerrar_automatico');

  // 5. Pedido de humano / transferência
  const rHumano = await orq.processarMensagem(eventoBase({
    evento: 'M-HUMANO',
    conversa: 'V-HUMANO',
    texto: 'Quero falar com o consultor',
  }));
  assert.equal(rHumano.intencao, INTENCOES.SOLICITACAO_CONSULTOR);
  assert.equal(rHumano.fluxo, FLUXOS.TRANSFERENCIA);
  assert.equal(rHumano.estado, ESTADOS.AGUARDANDO_CONSULTOR);
  assert.equal(rHumano.responsavel, RESPONSAVEIS.AGUARDANDO_HUMANO);
  assert.equal(rHumano.acaoExternaDesabilitada, true);

  // 6. Cancelamento e retomada
  const rCancela = await orq.processarMensagem(eventoBase({
    evento: 'M-CANCELA',
    conversa: 'V-ABERTURA',
    texto: 'cancelar',
  }));
  assert.equal(rCancela.intencao, INTENCOES.CANCELAMENTO);
  assert.equal(rCancela.fluxo, FLUXOS.CANCELAMENTO);
  assert.equal(rCancela.estado, ESTADOS.CANCELADO);

  const rRetoma = await orq.processarMensagem(eventoBase({
    evento: 'M-RETOMA',
    conversa: 'V-ABERTURA',
    texto: 'quero retomar o atendimento',
  }));
  assert.equal(rRetoma.intencao, INTENCOES.RETOMADA_ATENDIMENTO);
  assert.equal(rRetoma.estado, ESTADOS.EM_ATENDIMENTO);
});

test('F03.1: solicita apenas identificação quando contato não foi verificado (F02 pendente)', async () => {
  const orq = new OrquestradorJaade();
  const r = await orq.processarMensagem(eventoBase({
    evento: 'M-SEM-ID',
    texto: 'Estou com erro no faturamento',
  }));
  assert.equal(r.estado, ESTADOS.AGUARDANDO_IDENTIFICACAO);
  assert.ok(r.dadosFaltantes.includes('identificacao_solicitante'));
  assert.equal(r.proximoPasso, 'solicitar_identificacao_para_abertura');
});

test('F03.1: garante idempotência de evento repetido (M1) e isolamento multiempresa (E1 vs E2)', async () => {
  const orq = new OrquestradorJaade();

  const primeiro = await orq.processarMensagem(eventoBase({
    empresa: 'E1',
    canal: 'C1',
    conversa: 'V1',
    contato: 'P1',
    evento: 'M1',
    texto: 'Não consigo faturar',
  }));
  const repetido = await orq.processarMensagem(eventoBase({
    empresa: 'E1',
    canal: 'C1',
    conversa: 'V1',
    contato: 'P1',
    evento: 'M1',
    texto: 'Não consigo faturar',
  }));

  assert.equal(primeiro.duplicada, false);
  assert.equal(repetido.duplicada, true);
  assert.equal(repetido.status, 'duplicada');
  assert.equal(repetido.respostaTexto, null);

  // Mesmo evento/conversa/contato em E2 não pode herdar contexto de E1
  const e2 = await orq.processarMensagem(eventoBase({
    empresa: 'E2',
    canal: 'C1',
    conversa: 'V1',
    contato: 'P1',
    evento: 'M1',
    texto: 'Olá',
  }));
  assert.equal(e2.duplicada, false);
  assert.equal(e2.empresa, 'E2');
  assert.equal(e2.intencao, INTENCOES.SAUDACAO);
  assert.equal(e2.dadosConhecidos.relato, null);
});

test('F03.1: suspende automação quando responsável é humano e respeita donoCanal do IA Command', async () => {
  const orq = new OrquestradorJaade();

  // Mensagem sob responsabilidade do IA Command é ignorada
  const rCmd = await orq.processarMensagem(eventoBase({
    evento: 'M-CMD',
    donoCanal: 'ia_command',
    texto: 'Olá',
  }));
  assert.equal(rCmd.status, 'ignorada');
  assert.equal(rCmd.motivo, 'canal_sob_responsabilidade_ia_command');
  assert.equal(rCmd.respostaTexto, null);

  // Conversa assumida por humano suspende Jaade
  await orq.processarMensagem(eventoBase({
    evento: 'M-INICIO',
    conversa: 'V-RESP',
    texto: 'Olá',
  }));
  const atualizacao = orq.atualizarResponsavel({
    empresa: 'E1',
    canal: 'C1',
    conversa: 'V-RESP',
    contato: 'P1',
    responsavel: 'consultor_42',
    responsavel_versao: 2,
  });
  assert.equal(atualizacao.atualizado, true);
  assert.equal(atualizacao.responsavel, RESPONSAVEIS.HUMANO);
  assert.equal(atualizacao.estado, ESTADOS.ATENDIMENTO_HUMANO);

  const rDuranteHumano = await orq.processarMensagem(eventoBase({
    evento: 'M-DURANTE-HUMANO',
    conversa: 'V-RESP',
    responsavel: 'consultor_42',
    responsavel_versao: 2,
    texto: 'Ainda está aí?',
  }));
  assert.equal(rDuranteHumano.status, 'ignorada');
  assert.equal(rDuranteHumano.motivo, 'automacao_suspensa_atendimento_humano');
  assert.equal(rDuranteHumano.respostaTexto, null);
});
