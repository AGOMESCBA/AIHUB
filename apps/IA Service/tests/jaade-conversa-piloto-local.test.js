'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ESTADOS,
  OrquestradorJaade,
  sanearTextoLivre,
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
    instante: '2026-12-17T09:00:00-04:00',
    tipo: 'texto',
    texto: 'Olá',
    donoCanal: 'talk',
    responsavel: 'jaade',
    responsavel_versao: 1,
    ...overrides,
  };
}

test('Prioridade 17/12: exporta snapshot sanitizado e restaura rascunho versionado após reinício', async () => {
  let relogioMs = Date.parse('2026-12-17T09:00:00-04:00');

  const orq1 = new OrquestradorJaade({
    rascunhoTtlMs: 5 * 60 * 1000,
    agoraProvider: () => relogioMs,
    capacidades: { identificarContatoReal: true },
    adaptadores: {
      identificarContato: async () => ({
        status: 'verificado',
        solicitante: {
          id: 'P1',
          nome: 'Maria Silva',
          telefone: '+5565999990000',
          email: 'maria@empresa.com',
          codigoVerificacao: '123456',
        },
        produtoPadrao: 'TOTVS Protheus',
        ambientePadrao: 'producao',
      }),
    },
  });

  await orq1.processarMensagem(entrada({
    evento: 'M-EXP-1',
    texto: 'Erro ao faturar pedidos',
  }));
  await orq1.processarMensagem(entrada({
    evento: 'M-EXP-2',
    texto: 'Corrigir para SoftExpert',
  }));

  const snap = orq1.exportarEstadoConversa({
    empresa: 'E1',
    canal: 'C1',
    conversa: 'V1',
    contato: 'P1',
  });
  assert.equal(snap.encontrado, true);
  assert.equal(snap.rascunho.versao, 2);

  // Snapshot não deve vazar telefone, e-mail, código ou segredos
  const jsonSnap = JSON.stringify(snap);
  assert.doesNotMatch(jsonSnap, /999990000/);
  assert.doesNotMatch(jsonSnap, /maria@empresa\.com/);
  assert.doesNotMatch(jsonSnap, /123456/);

  // Simula reinício em nova instância
  let contadorLocal = 0;
  const orq2 = new OrquestradorJaade({
    rascunhoTtlMs: 5 * 60 * 1000,
    agoraProvider: () => relogioMs,
    capacidades: { abrirChamadoReal: true },
    adaptadores: {
      abrirChamado: async () => {
        contadorLocal += 1;
        return {
          sucesso: true,
          modoRegistro: 'local',
          protocoloLocal: `JA-2026-000${contadorLocal}`,
        };
      },
    },
  });

  // Bloqueia restauração se empresa, fonte, aplicacao, contato, conversa ou versao divergirem
  assert.equal(orq2.restaurarEstadoConversa(snap, { empresa: 'E2' }).restaurado, false);
  assert.equal(orq2.restaurarEstadoConversa(snap, { fonte: 'S2' }).restaurado, false);
  assert.equal(orq2.restaurarEstadoConversa(snap, { aplicacao: 'A2' }).restaurado, false);
  assert.equal(orq2.restaurarEstadoConversa(snap, { contato: 'P2' }).restaurado, false);
  assert.equal(orq2.restaurarEstadoConversa(snap, { conversa: 'V2' }).restaurado, false);
  assert.equal(orq2.restaurarEstadoConversa(snap, { responsavel_versao: 2 }).restaurado, false);

  // Restauração válida no escopo exato
  const rest = orq2.restaurarEstadoConversa(snap, {
    empresa: 'E1',
    fonte: 'S1',
    aplicacao: 'A1',
    canal: 'C1',
    conversa: 'V1',
    contato: 'P1',
    responsavel_versao: 1,
  });
  assert.equal(rest.restaurado, true);
  assert.equal(rest.rascunhoVersao, 2);
  assert.equal(rest.expirado, false);

  // Confirmação antiga (v1) recusada após reinício
  const rAntiga = await orq2.processarMensagem(entrada({
    evento: 'M-CONF-ANT',
    texto: 'sim v1',
  }));
  assert.equal(rAntiga.proximoPasso, 'confirmacao_versao_antiga_recusada');

  // Confirmação dupla concorrente (v2) gera apenas 1 registro local, sem anunciar SE
  const [c1, c2] = await Promise.all([
    orq2.processarMensagem(entrada({ evento: 'M-CONF-2A', texto: 'sim v2' })),
    orq2.processarMensagem(entrada({ evento: 'M-CONF-2B', texto: 'sim v2' })),
  ]);
  assert.equal(contadorLocal, 1);
  const registrado = [c1, c2].find((r) => r.proximoPasso === 'solicitacao_registrada_localmente');
  assert.ok(registrado);
  assert.equal(registrado.registroLocal, true);
  assert.equal(registrado.chamadoSoftExpert, false);
  assert.equal(registrado.protocoloLocal, 'JA-2026-0001');
  assert.match(registrado.respostaTexto, /JA-2026-0001/);
  assert.match(registrado.respostaTexto, /não cria chamado no SoftExpert/i);
});

test('Prioridade 17/12: nova intenção na mesma conversa após registro local, expiração na restauração e cancelamento', async () => {
  let relogioMs = Date.parse('2026-12-17T09:00:00-04:00');
  let seq = 0;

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
        solicitante: { id: 'P1', nome: 'Carlos' },
      }),
      abrirChamado: async () => {
        seq += 1;
        return {
          sucesso: true,
          modoRegistro: 'local',
          protocoloLocal: `JA-2026-010${seq}`,
        };
      },
    },
  });

  // 1. Primeira solicitação -> registro local
  await orq.processarMensagem(entrada({
    evento: 'M-N1',
    texto: 'Erro no faturamento do Protheus em produção',
  }));
  const r1 = await orq.processarMensagem(entrada({
    evento: 'M-N2',
    texto: 'sim',
  }));
  assert.equal(r1.protocoloLocal, 'JA-2026-0101');

  // 2. Nova solicitação na mesma conversa cria novo rascunho v1 e novo protocolo
  const rNova = await orq.processarMensagem(entrada({
    evento: 'M-N3',
    texto: 'Estou com outro problema no fiscal do Protheus em homologação',
  }));
  assert.equal(rNova.estado, ESTADOS.AGUARDANDO_CONFIRMACAO);
  assert.equal(rNova.rascunhoVersao, 1);

  const r2 = await orq.processarMensagem(entrada({
    evento: 'M-N4',
    texto: 'sim',
  }));
  assert.equal(r2.protocoloLocal, 'JA-2026-0102');
  assert.equal(seq, 2);

  // 3. Exporta nova intenção, avança relógio além do TTL e restaura -> já nasce EXPIRADO
  await orq.processarMensagem(entrada({
    evento: 'M-N5',
    texto: 'Falha no estoque do Protheus em produção',
  }));
  const snapExp = orq.exportarEstadoConversa({
    empresa: 'E1',
    canal: 'C1',
    conversa: 'V1',
    contato: 'P1',
  });
  relogioMs += 120 * 1000;

  const orqReiniciado = new OrquestradorJaade({ agoraProvider: () => relogioMs });
  const restExp = orqReiniciado.restaurarEstadoConversa(snapExp);
  assert.equal(restExp.restaurado, true);
  assert.equal(restExp.expirado, true);
  assert.equal(restExp.estado, ESTADOS.EXPIRADO);
});

test('P1, P2 e P3: valida schema/escopo na restauração, saneia relato livre e usa linguagem local em prévia/correção/retomada', async () => {
  const orq = new OrquestradorJaade({
    capacidades: { identificarContatoReal: true },
    adaptadores: {
      identificarContato: async () => ({
        status: 'verificado',
        solicitante: { id: 'P1', nome: 'Teste' },
      }),
    },
  });

  // P2: relato livre com e-mail e código de verificação + número legítimo de NF
  const rPrevia = await orq.processarMensagem(entrada({
    evento: 'M-P2-1',
    texto: 'Erro no Protheus em producao NF 987654 solicitante ficticio teste@example.invalid codigo 543210',
  }));
  assert.equal(rPrevia.estado, ESTADOS.AGUARDANDO_CONFIRMACAO);
  assert.doesNotMatch(rPrevia.respostaTexto, /teste@example\.invalid/);
  assert.doesNotMatch(rPrevia.respostaTexto, /543210/);
  assert.match(rPrevia.respostaTexto, /987654/); // número legítimo de documento preservado
  // P3 (atualizado 23/12/2026): a prévia pede conferência e nunca anuncia chamado aberto nem protocolo
  assert.match(rPrevia.respostaTexto, /Confira/i);
  assert.doesNotMatch(rPrevia.respostaTexto, /chamado (?:aberto|registrado|criado)|protocolo/i);

  const snap = orq.exportarEstadoConversa({
    empresa: 'E1',
    canal: 'C1',
    conversa: 'V1',
    contato: 'P1',
  });
  const snapJson = JSON.stringify(snap);
  assert.doesNotMatch(snapJson, /teste@example\.invalid/);
  assert.doesNotMatch(snapJson, /543210/);
  assert.match(snapJson, /987654/);

  // P1: rejeita versaoSchema 2, fonte ausente, aplicacao ausente e responsavelVersao 4 quando esperado 1
  const orqRest = new OrquestradorJaade();
  assert.equal(orqRest.restaurarEstadoConversa({ ...snap, versaoSchema: 2 }).restaurado, false);
  assert.equal(orqRest.restaurarEstadoConversa({ ...snap, fonte: null }).restaurado, false);
  assert.equal(orqRest.restaurarEstadoConversa({ ...snap, aplicacao: null }).restaurado, false);
  assert.equal(
    orqRest.restaurarEstadoConversa({ ...snap, responsavelVersao: 4 }, { responsavel_versao: 1 }).restaurado,
    false
  );

  // P3: correção e retomada mantêm linguagem de solicitação local
  const rCorr = await orq.processarMensagem(entrada({
    evento: 'M-P3-CORR',
    texto: 'Corrigir para SoftExpert',
  }));
  assert.match(rCorr.respostaTexto, /solicitação local/i);
  assert.doesNotMatch(rCorr.respostaTexto, /chamado (?:aberto|registrado|criado)|protocolo/i);

  const rRet = await orq.processarMensagem(entrada({
    evento: 'M-P3-RET',
    texto: 'retomar',
  }));
  assert.match(rRet.respostaTexto, /solicitação local/i);
  assert.doesNotMatch(rRet.respostaTexto, /chamado (?:aberto|registrado|criado)|protocolo/i);
});

test('P2.1: sanearTextoLivre é idempotente e mantém relato idêntico entre prévia, exportação, restauração e adaptador', async () => {
  const bruto = 'Erro no Protheus em producao NF 987654 codigo 543210';
  const saneado1 = sanearTextoLivre(bruto);
  const saneado2 = sanearTextoLivre(saneado1);
  assert.equal(saneado2, saneado1);
  assert.match(saneado1, /NF 987654/);
  assert.doesNotMatch(saneado1, /543210/);

  const agoraFixo = Date.parse('2026-12-17T09:00:00-04:00');
  const orq1 = new OrquestradorJaade({
    agoraProvider: () => agoraFixo,
    capacidades: { identificarContatoReal: true },
    adaptadores: {
      identificarContato: async () => ({
        status: 'verificado',
        solicitante: { id: 'P1', nome: 'Ana' },
      }),
    },
  });

  const rPrevia = await orq1.processarMensagem(entrada({
    evento: 'M-P21-1',
    texto: bruto,
  }));
  assert.equal(rPrevia.dadosConhecidos.relato, saneado1);

  const snap = orq1.exportarEstadoConversa({
    empresa: 'E1',
    canal: 'C1',
    conversa: 'V1',
    contato: 'P1',
  });
  assert.equal(snap.rascunho.dados.relato, saneado1);

  let relatoEnviadoAdaptador = null;
  const orq2 = new OrquestradorJaade({
    agoraProvider: () => agoraFixo,
    capacidades: { abrirChamadoReal: true },
    adaptadores: {
      abrirChamado: async (payload) => {
        relatoEnviadoAdaptador = payload.dados.relato;
        return {
          sucesso: true,
          modoRegistro: 'local',
          protocoloLocal: 'JA-2026-0999',
        };
      },
    },
  });

  const rest = orq2.restaurarEstadoConversa(snap, {
    empresa: 'E1',
    fonte: 'S1',
    aplicacao: 'A1',
    canal: 'C1',
    conversa: 'V1',
    contato: 'P1',
    responsavel_versao: 1,
  });
  assert.equal(rest.restaurado, true);

  const rConf = await orq2.processarMensagem(entrada({
    evento: 'M-P21-2',
    texto: 'sim',
  }));
  assert.equal(rConf.proximoPasso, 'solicitacao_registrada_localmente');
  assert.equal(rConf.protocoloLocal, 'JA-2026-0999');
  assert.equal(relatoEnviadoAdaptador, saneado1);
});

test('P2.2: protege senha com símbolos, token de 44 letras e senha entre aspas com espaços mantendo idempotência e NFs', async () => {
  const token44 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQR';
  assert.equal(token44.length, 44);

  const entradaTexto = [
    'Erro no Protheus em producao NF 987654 chamado #12345',
    'senha: abcd!efgh',
    `token ${token44}`,
    `isolado ${token44}`,
    'senha: "segredo ficticio"',
  ].join(' | ');

  const s1 = sanearTextoLivre(entradaTexto);
  const s2 = sanearTextoLivre(s1);
  assert.equal(s2, s1);

  assert.match(s1, /NF 987654/);
  assert.match(s1, /chamado #12345/);
  assert.doesNotMatch(s1, /abcd!efgh/);
  assert.doesNotMatch(s1, /!efgh/);
  assert.doesNotMatch(s1, new RegExp(token44));
  assert.doesNotMatch(s1, /segredo ficticio/);

  // Fluxo completo: conversa -> prévia -> exportação -> restauração -> registro local
  const agoraFixo = Date.parse('2026-12-17T14:45:00-04:00');
  const orq1 = new OrquestradorJaade({
    agoraProvider: () => agoraFixo,
    capacidades: { identificarContatoReal: true },
    adaptadores: {
      identificarContato: async () => ({
        status: 'verificado',
        solicitante: { id: 'P1', nome: 'Lucas' },
      }),
    },
  });

  const rPrevia = await orq1.processarMensagem(entrada({
    evento: 'M-P22-1',
    texto: entradaTexto,
  }));
  assert.equal(rPrevia.dadosConhecidos.relato, s1);
  assert.doesNotMatch(rPrevia.respostaTexto, /segredo ficticio/);
  assert.doesNotMatch(rPrevia.respostaTexto, /abcd!efgh/);

  const snap = orq1.exportarEstadoConversa({
    empresa: 'E1',
    canal: 'C1',
    conversa: 'V1',
    contato: 'P1',
  });
  assert.equal(snap.rascunho.dados.relato, s1);

  let relatoRegistrado = null;
  const orq2 = new OrquestradorJaade({
    agoraProvider: () => agoraFixo,
    capacidades: { abrirChamadoReal: true },
    adaptadores: {
      abrirChamado: async (payload) => {
        relatoRegistrado = payload.dados.relato;
        return {
          sucesso: true,
          modoRegistro: 'local',
          protocoloLocal: 'JA-2026-1000',
        };
      },
    },
  });

  const rest = orq2.restaurarEstadoConversa(snap, {
    empresa: 'E1',
    fonte: 'S1',
    aplicacao: 'A1',
    canal: 'C1',
    conversa: 'V1',
    contato: 'P1',
    responsavel_versao: 1,
  });
  assert.equal(rest.restaurado, true);

  const rConf = await orq2.processarMensagem(entrada({
    evento: 'M-P22-2',
    texto: 'sim',
  }));
  assert.equal(rConf.proximoPasso, 'solicitacao_registrada_localmente');
  assert.equal(relatoRegistrado, s1);
});

test('P2.2-A e P2.2-C: protege vírgula/ponto-e-vírgula internos, PIN curto, aspas >128, valor >256 e preserva chave numérica 44 dígitos com texto após', async () => {
  const tokenX44 = 'X'.repeat(44);
  const chave44 = '1'.repeat(44);
  const senhaLongaAspas = `"${'a'.repeat(150)} fim"`;
  const tokenMais256 = `${'b'.repeat(260)}SUFIXO256`;

  const textoIsolado = [
    tokenX44,
    'api_key: FICTICIO-ABC',
    `NF ${chave44} rejeitada`,
    'senha: abcd,TESTEFIM',
    'senha: abcd;TESTEPV',
    'pin: 12',
    `senha: ${senhaLongaAspas}`,
    `token: ${tokenMais256}`,
    'ControleXYZ',
    'NF 987654',
    'protocolo JA-2026-0001',
  ].join(' | ');

  const s1 = sanearTextoLivre(textoIsolado);
  const s2 = sanearTextoLivre(s1);
  assert.equal(s2, s1);

  assert.doesNotMatch(s1, new RegExp(tokenX44));
  assert.doesNotMatch(s1, /FICTICIO-ABC/);
  assert.doesNotMatch(s1, /TESTEFIM/);
  assert.doesNotMatch(s1, /TESTEPV/);
  assert.doesNotMatch(s1, /pin:\s*12/);
  assert.doesNotMatch(s1, /a{150}/);
  assert.doesNotMatch(s1, /SUFIXO256/);

  assert.match(s1, new RegExp(`NF ${chave44} rejeitada`));
  assert.match(s1, /ControleXYZ/);
  assert.match(s1, /NF 987654/);
  assert.match(s1, /protocolo JA-2026-0001/);

  // Chave numérica de 44 dígitos no início, meio e fim seguida de palavras
  assert.equal(sanearTextoLivre(`${chave44} rejeitada`), `${chave44} rejeitada`);
  assert.equal(sanearTextoLivre(`inicio ${chave44} fim`), `inicio ${chave44} fim`);
  assert.equal(sanearTextoLivre(`fim ${chave44}`), `fim ${chave44}`);

  // Fluxo completo com o exemplo da reauditoria do Codex
  const agoraFixo = Date.parse('2026-12-17T14:52:00-04:00');
  const relatoReauditoria = [
    'Erro no Protheus em producao',
    tokenX44,
    'api_key: FICTICIO-ABC',
    `NF ${chave44} rejeitada`,
    'senha: abcd,TESTEFIM',
    'ControleXYZ',
  ].join(' | ');

  const orq = new OrquestradorJaade({
    agoraProvider: () => agoraFixo,
    capacidades: { identificarContatoReal: true, abrirChamadoReal: true },
    adaptadores: {
      identificarContato: async () => ({ status: 'verificado', solicitante: { id: 'P1', nome: 'Ana' } }),
      abrirChamado: async (payload) => ({ sucesso: true, modoRegistro: 'local', protocoloLocal: 'JA-2026-2000', relato: payload.dados.relato }),
    },
  });

  const rPrev = await orq.processarMensagem(entrada({ evento: 'M-REAUD-1', texto: relatoReauditoria }));
  assert.doesNotMatch(rPrev.respostaTexto, /TESTEFIM/);
  assert.doesNotMatch(rPrev.respostaTexto, /FICTICIO-ABC/);
  assert.match(rPrev.respostaTexto, new RegExp(chave44));
  assert.match(rPrev.respostaTexto, /ControleXYZ/);

  const snap = orq.exportarEstadoConversa({ empresa: 'E1', canal: 'C1', conversa: 'V1', contato: 'P1' });
  assert.doesNotMatch(JSON.stringify(snap), /TESTEFIM/);
  assert.match(JSON.stringify(snap), new RegExp(chave44));
  assert.match(JSON.stringify(snap), /ControleXYZ/);
});

test('P2.2-E: preserva NFe+44 dígitos, senha expirada, token expirado e código de erro 500 mantendo proteção de credenciais', async () => {
  const nfe44 = `NFe${'3'.repeat(44)}`;
  const relatoNatural = [
    'Erro no Protheus em producao',
    `${nfe44} rejeitada`,
    'senha expirada no login',
    'token expirado na integracao',
    'codigo de erro 500',
    'rotina_faturamento_automatico_padrao',
    'senha: [FIMABC]',
    'senha: abc|FIMDEF',
    'ControleFinal',
  ].join(' | ');

  const s1 = sanearTextoLivre(relatoNatural);
  const s2 = sanearTextoLivre(s1);
  assert.equal(s2, s1);

  assert.match(s1, new RegExp(`${nfe44} rejeitada`));
  assert.match(s1, /senha expirada no login/);
  assert.match(s1, /token expirado na integracao/);
  assert.match(s1, /codigo de erro 500/);
  assert.match(s1, /rotina_faturamento_automatico_padrao/);
  assert.match(s1, /ControleFinal/);

  assert.doesNotMatch(s1, /FIMABC/);
  assert.doesNotMatch(s1, /\babc\b/);
  assert.doesNotMatch(s1, /FIMDEF/);

  // Fluxo completo com prévia, exportação, restauração e confirmação
  const agoraFixo = Date.parse('2026-12-17T15:15:00-04:00');
  const orq1 = new OrquestradorJaade({
    agoraProvider: () => agoraFixo,
    capacidades: { identificarContatoReal: true },
    adaptadores: {
      identificarContato: async () => ({ status: 'verificado', solicitante: { id: 'P1', nome: 'Ana' } }),
    },
  });

  const rPrev = await orq1.processarMensagem(entrada({ evento: 'M-P22E-1', texto: relatoNatural }));
  assert.match(rPrev.respostaTexto, new RegExp(`${nfe44} rejeitada`));
  assert.match(rPrev.respostaTexto, /senha expirada no login/);
  assert.match(rPrev.respostaTexto, /codigo de erro 500/);
  assert.doesNotMatch(rPrev.respostaTexto, /FIMABC/);

  const snap = orq1.exportarEstadoConversa({ empresa: 'E1', canal: 'C1', conversa: 'V1', contato: 'P1' });
  assert.equal(snap.rascunho.dados.relato, s1);

  let relatoConfirmado = null;
  const orq2 = new OrquestradorJaade({
    agoraProvider: () => agoraFixo,
    capacidades: { abrirChamadoReal: true },
    adaptadores: {
      abrirChamado: async (payload) => {
        relatoConfirmado = payload.dados.relato;
        return { sucesso: true, modoRegistro: 'local', protocoloLocal: 'JA-2026-3000' };
      },
    },
  });
  orq2.restaurarEstadoConversa(snap, {
    empresa: 'E1',
    fonte: 'S1',
    aplicacao: 'A1',
    canal: 'C1',
    conversa: 'V1',
    contato: 'P1',
    responsavel_versao: 1,
  });

  const rConf = await orq2.processarMensagem(entrada({ evento: 'M-P22E-2', texto: 'sim' }));
  assert.equal(rConf.proximoPasso, 'solicitacao_registrada_localmente');
  assert.equal(relatoConfirmado, s1);
});

test('Reauditoria D/E: cobre casos colados P2.2-D (barra, aspas+sufixo, colchete) e idempotência', () => {
  const casos = [
    { entrada: 'senha: [FIMABC]', fora: ['FIMABC'] },
    { entrada: 'senha: abc|FIMDEF', fora: ['abc|', 'FIMDEF'] },
    { entrada: 'senha: "abc"DEFCOLADO', fora: ['DEFCOLADO'] },
    { entrada: 'senha [x]YCOLADO', fora: ['YCOLADO'] },
  ];

  for (const c of casos) {
    const s1 = sanearTextoLivre(c.entrada);
    const s2 = sanearTextoLivre(s1);
    assert.equal(s2, s1);
    for (const trecho of c.fora) {
      assert.equal(s1.includes(trecho), false, `Trecho "${trecho}" não deveria permanecer em "${s1}"`);
    }
  }

  // Campos separados por " | " com espaços preservam ControleFinal
  const comEspaco = sanearTextoLivre('Erro no Protheus | senha: abc|FIMDEF | ControleFinal');
  assert.match(comEspaco, /ControleFinal/);
  assert.doesNotMatch(comEspaco, /FIMDEF/);
});

test('P-INT1: falha na gravação preserva erro original, limpa fila e não gera unhandledRejection', async () => {
  const rejeicoes = [];
  const onUnhandled = (motivo) => rejeicoes.push(motivo);
  process.on('unhandledRejection', onUnhandled);

  try {
    const orq = new OrquestradorJaade({
      agoraProvider: () => agoraFixo,
      capacidades: { abrirChamadoReal: true },
      adaptadores: {
        abrirChamado: async () => {
          throw new Error('falha_banco_simulada');
        },
      },
    });

    await assert.rejects(
      () => orq._enfileirarPorConversa('E1:C1:V-ERR', async () => {
        await orq.adaptadores.abrirChamado();
      }),
      /falha_banco_simulada/
    );

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(rejeicoes.length, 0);
    assert.equal(orq.filasConversa.size, 0);

    const retornoDepois = await orq._enfileirarPorConversa('E1:C1:V-ERR', async () => 'ok');
    assert.equal(retornoDepois, 'ok');
    assert.equal(orq.filasConversa.size, 0);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});
