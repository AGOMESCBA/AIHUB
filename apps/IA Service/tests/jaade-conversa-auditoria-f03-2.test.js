'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ESTADOS,
  RESPONSAVEIS,
  OrquestradorJaade,
} = require('../backend/services/jaade-conversa');

function entradaSintetica(overrides = {}) {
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
    instante: '2026-12-16T15:45:00-04:00',
    tipo: 'texto',
    texto: 'Olá',
    donoCanal: 'talk',
    responsavel: 'jaade',
    responsavel_versao: 1,
    ...overrides,
  };
}

test('Auditoria 1: Promise.all com duas chamadas iguais de M1 produz apenas uma aceita e uma duplicada sem resposta', async () => {
  const orq = new OrquestradorJaade({
    capacidades: { identificarContatoReal: true },
    adaptadores: {
      identificarContato: async () => {
        await new Promise((r) => setTimeout(r, 15));
        return { status: 'verificado', solicitante: { id: 'P1' } };
      },
    },
  });

  const [r1, r2] = await Promise.all([
    orq.processarMensagem(entradaSintetica()),
    orq.processarMensagem(entradaSintetica()),
  ]);

  const aceitas = [r1, r2].filter((r) => r.status === 'aceita');
  const duplicadas = [r1, r2].filter((r) => r.status === 'duplicada');
  assert.equal(aceitas.length, 1);
  assert.equal(duplicadas.length, 1);
  assert.equal(duplicadas[0].respostaTexto, null);
});

test('Auditoria 2: reusar M1 com conversa/contato, fonte ou aplicacao divergente retorna conflito sem vazar dados', async () => {
  const orq = new OrquestradorJaade();
  const primeiro = await orq.processarMensagem(entradaSintetica());
  assert.equal(primeiro.status, 'aceita');

  const conflitoConversaContato = await orq.processarMensagem(entradaSintetica({
    conversa: 'V2',
    contato: 'P2',
  }));
  assert.equal(conflitoConversaContato.status, 'conflito');
  assert.equal(conflitoConversaContato.respostaTexto, null);
  assert.equal(conflitoConversaContato.contato, undefined);

  const conflitoFonte = await orq.processarMensagem(entradaSintetica({ fonte: 'S2' }));
  assert.equal(conflitoFonte.status, 'conflito');

  const conflitoAplicacao = await orq.processarMensagem(entradaSintetica({ aplicacao: 'A2' }));
  assert.equal(conflitoAplicacao.status, 'conflito');
});

test('Auditoria 3: remover donoCanal bloqueia entrada sem resposta', async () => {
  const orq = new OrquestradorJaade();
  const entrada = entradaSintetica();
  delete entrada.donoCanal;

  const r = await orq.processarMensagem(entrada);
  assert.equal(r.status, 'ignorada');
  assert.equal(r.motivo, 'canal_sem_arbitragem_confirmada');
  assert.equal(r.respostaTexto, null);
});

test('Auditoria 4: pedir consultor e depois enviar M2 com humano versao 2 mantém silêncio obrigatório', async () => {
  const orq = new OrquestradorJaade();
  const r1 = await orq.processarMensagem(entradaSintetica({
    evento: 'M1',
    texto: 'Quero falar com o consultor',
  }));
  assert.equal(r1.estado, ESTADOS.AGUARDANDO_CONSULTOR);
  assert.equal(r1.responsavel, RESPONSAVEIS.AGUARDANDO_HUMANO);

  const r2 = await orq.processarMensagem(entradaSintetica({
    evento: 'M2',
    texto: 'Olá',
    responsavel: 'humano',
    responsavel_versao: 2,
  }));
  assert.equal(r2.status, 'ignorada');
  assert.equal(r2.estado, ESTADOS.ATENDIMENTO_HUMANO);
  assert.equal(r2.responsavel, RESPONSAVEIS.HUMANO);
  assert.equal(r2.respostaTexto, null);
});

test('Auditoria 5: impede retorno por responsavel_versao obsoleta e descarta resposta se trocar durante await', async () => {
  const orq = new OrquestradorJaade();
  await orq.processarMensagem(entradaSintetica({
    evento: 'M1',
    responsavel: 'humano',
    responsavel_versao: 3,
  }));

  const retornoObsoleto = orq.atualizarResponsavel({
    empresa: 'E1',
    aplicacao: 'A1',
    canal: 'C1',
    conversa: 'V1',
    responsavel: 'jaade',
    responsavel_versao: 2,
  });
  assert.equal(retornoObsoleto.atualizado, false);
  assert.equal(retornoObsoleto.motivo, 'versao_responsavel_obsoleta');

  const rAntigo = await orq.processarMensagem(entradaSintetica({
    evento: 'M2',
    responsavel: 'jaade',
    responsavel_versao: 2,
    texto: 'Olá',
  }));
  assert.equal(rAntigo.status, 'ignorada');
  assert.equal(rAntigo.respostaTexto, null);

  // Troca durante processamento assíncrono descarta resposta pendente
  let liberarIdentificacao;
  const orqConcorrente = new OrquestradorJaade({
    capacidades: { identificarContatoReal: true },
    adaptadores: {
      identificarContato: () => new Promise((resolve) => {
        liberarIdentificacao = () => resolve({ status: 'verificado', solicitante: { id: 'P1' } });
      }),
    },
  });

  const promessaMsg = orqConcorrente.processarMensagem(entradaSintetica({
    evento: 'M-ASYNC',
    texto: 'Olá',
  }));
  await new Promise((r) => setTimeout(r, 10));

  const assuncao = orqConcorrente.atualizarResponsavel({
    empresa: 'E1',
    aplicacao: 'A1',
    canal: 'C1',
    conversa: 'V1',
    responsavel: 'humano',
    responsavel_versao: 2,
  });
  assert.equal(assuncao.atualizado, true);

  liberarIdentificacao();
  const rFinal = await promessaMsg;
  assert.equal(rFinal.status, 'descartada');
  assert.equal(rFinal.motivo, 'responsavel_alterado_durante_processamento');
  assert.equal(rFinal.respostaTexto, null);
});

test('Auditoria 6: transferirHumanoReal habilitado sem adaptador não anuncia encaminhamento', async () => {
  const orq = new OrquestradorJaade({
    capacidades: { transferirHumanoReal: true },
  });

  const r = await orq.processarMensagem(entradaSintetica({
    texto: 'Quero falar com o consultor',
  }));
  assert.equal(r.acaoExternaIndisponivel, true);
  assert.equal(r.proximoPasso, 'transferencia_indisponivel');
  assert.doesNotMatch(r.respostaTexto, /encaminhei sua solicita/i);
});

test('Auditoria 7: consultarChamadoReal habilitado sem adaptador não anuncia sucesso', async () => {
  const orq = new OrquestradorJaade({
    capacidades: {
      identificarContatoReal: true,
      consultarChamadoReal: true,
    },
    adaptadores: {
      identificarContato: async () => ({
        status: 'verificado',
        solicitante: { id: 'P1', nome: 'Solicitante' },
      }),
    },
  });

  const r = await orq.processarMensagem(entradaSintetica({
    texto: 'Alguma novidade sobre meu chamado?',
  }));
  assert.equal(r.acaoExternaIndisponivel, true);
  assert.equal(r.proximoPasso, 'consulta_indisponivel');
  assert.doesNotMatch(r.respostaTexto, /sucesso/i);
});

test('Contrato v1.1: HTTP 409 responsavel_alterado descarta resposta, suspende automação e marca reconciliação', async () => {
  const orq = new OrquestradorJaade({
    capacidades: { enviarMensagemReal: true },
    adaptadores: {
      enviarResposta: async () => ({
        sucesso: false,
        status: 409,
        motivo: 'responsavel_alterado',
      }),
    },
  });

  const r = await orq.processarMensagem(entradaSintetica({
    evento: 'M-409',
    texto: 'Olá',
  }));
  assert.equal(r.status, 'descartada');
  assert.equal(r.motivo, 'http_409_responsavel_alterado');
  assert.equal(r.estado, ESTADOS.ATENDIMENTO_HUMANO);
  assert.equal(r.responsavel, RESPONSAVEIS.HUMANO);
  assert.equal(r.reconciliacaoPendente, true);
  assert.equal(r.respostaTexto, null);
});

test('F03.2: rascunho versionado, pergunta mínima, correção invalida confirmação antiga, expiração e retomada', async () => {
  const orq = new OrquestradorJaade({
    rascunhoTtlMs: 60 * 1000,
    capacidades: { identificarContatoReal: true },
    adaptadores: {
      identificarContato: async () => ({
        status: 'verificado',
        solicitante: { id: 'P1' },
      }),
    },
  });

  // Pergunta mínima 1: falta sistema
  const r1 = await orq.processarMensagem(entradaSintetica({
    evento: 'M-1',
    instante: '2026-12-16T10:00:00-04:00',
    texto: 'Erro ao emitir pedido',
  }));
  assert.equal(r1.estado, ESTADOS.COLETANDO_INFORMACOES);
  assert.equal(r1.proximoPasso, 'perguntar_sistema');

  // Pergunta mínima 2: informa sistema -> prévia v1 (D-4: ambiente fixo em Produção, nunca perguntado)
  const r2 = await orq.processarMensagem(entradaSintetica({
    evento: 'M-2',
    instante: '2026-12-16T10:00:10-04:00',
    texto: 'Protheus',
  }));
  assert.equal(r2.estado, ESTADOS.AGUARDANDO_CONFIRMACAO);
  assert.equal(r2.proximoPasso, 'apresentar_previa_para_confirmacao');

  // C1: mensagem confusa na confirmação mantém a etapa, não muda a versão e reapresenta o resumo
  const r3 = await orq.processarMensagem(entradaSintetica({
    evento: 'M-3',
    instante: '2026-12-16T10:00:20-04:00',
    texto: 'Produção',
  }));
  assert.equal(r3.estado, ESTADOS.AGUARDANDO_CONFIRMACAO);
  assert.match(r3.respostaTexto, /Protheus em produção/i);
  assert.doesNotMatch(r3.respostaTexto, /Prévia \(v\d+\)|\[previa/i);
  assert.equal(r3.rascunhoVersao, r2.rascunhoVersao);
  const versaoAntesCorrecao = r3.rascunhoVersao;

  // Correção -> incrementa versão e invalida confirmação antiga
  const r4 = await orq.processarMensagem(entradaSintetica({
    evento: 'M-4',
    instante: '2026-12-16T10:00:30-04:00',
    texto: 'Corrigir para SoftExpert',
  }));
  assert.equal(r4.estado, ESTADOS.AGUARDANDO_CONFIRMACAO);
  assert.equal(r4.rascunhoVersao, versaoAntesCorrecao + 1);
  assert.ok(r4.respostaTexto.includes('confirmo o resumo '+r4.rascunhoVersao));

  // Tentativa de confirmar versão antiga é recusada
  const rConfAntiga = await orq.processarMensagem(entradaSintetica({
    evento: 'M-5',
    instante: '2026-12-16T10:00:35-04:00',
    texto: 'sim',
    versaoRascunho: versaoAntesCorrecao,
  }));
  assert.equal(rConfAntiga.proximoPasso, 'confirmacao_versao_antiga_recusada');

  // Expiração após TTL (> 60s)
  const rExpirado = await orq.processarMensagem(entradaSintetica({
    evento: 'M-6',
    instante: '2026-12-16T10:05:00-04:00',
    texto: 'sim',
  }));
  assert.equal(rExpirado.estado, ESTADOS.EXPIRADO);
  assert.equal(rExpirado.proximoPasso, 'solicitar_retomada_apos_expiracao_ou_cancelamento');

  // Retomada após expiração
  const rRetoma = await orq.processarMensagem(entradaSintetica({
    evento: 'M-7',
    instante: '2026-12-16T10:05:10-04:00',
    texto: 'retomar',
  }));
  assert.equal(rRetoma.estado, ESTADOS.EM_ATENDIMENTO);
});
