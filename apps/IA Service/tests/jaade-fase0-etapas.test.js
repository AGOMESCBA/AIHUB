'use strict';

// Fase 0 da estabilização do chamado pelo WhatsApp (23/12/2026): etapas no consumidor (B2–B6),
// confirmação que não perde a etapa (C1), coleta sem mistura no relato (C2), ambiente fixo (C5)
// e assunto por IA (F1). Orquestrador real, registro local real, Talk e SoftExpert simulados.

const test = require('node:test');
const assert = require('node:assert/strict');
const { inicializarDB, getDB } = require('../backend/database');

process.env.SVC_DATA_CRYPTO_KEY = process.env.SVC_DATA_CRYPTO_KEY || Buffer.alloc(32, 7).toString('hex');
test.before(() => inicializarDB(':memory:'));

let seqFonte = 0;
async function ambiente(t, conversa) {
  const { criarConsumidor } = require('../backend/services/jaade-talk-consumidor');
  const { OrquestradorJaade } = require('../backend/services/jaade-conversa/orquestrador');
  const contatos = require('../backend/services/jaade-talk-contatos');
  const fontesRepo = require('../backend/repositories/agente-local-repository');
  const solicitacoes = require('../backend/services/jaade-solicitacoes');
  const db = getDB();
  const fonte = fontesRepo.criarFonte(1, { connectionKey: 'f0-' + (++seqFonte), nome: 'SE', sistemaOrigem: 'softexpert', adapter: 'softexpert-sqlserver', ativo: true });
  db.prepare(`INSERT OR IGNORE INTO jaade_talk_responsaveis (empresa, aplicacao, canal, conversa, dono, versao)
    VALUES (1, 'app1', 'can1', ?, 'jaade', 1)`).run(conversa);
  const id = { status: 'verificado', fonte: fonte.id, cliente: 'Cliente Teste',
    solicitante: { id: '160', cduser: '160', iduser: '001', cddepartment: '52', nome: 'Pessoa Teste' } };
  t.mock.method(contatos, 'identificar', async () => id);
  // 23/12: as chaves da Jaade nascem ligadas; este teste cobre o fluxo com elas desligadas (quem desligar na tela).
  { const store = require('../../IAHUB/backend/parametros/store'); const orig = store.valores;
    t.mock.method(store, 'valores', (e) => ({ ...orig.call(store, e), 'iatalk.jaade.maquina_v2': false, 'iatalk.jaade.dialogo_ia': false, 'iatalk.jaade.consulta': false })); }
  const enviadas = [];
  const criar = () => criarConsumidor({ OrquestradorJaade, registroLocal: true, resolver: async () => id,
    registrarDecisao: async () => true, entregar: async ({ texto }) => { enviadas.push(texto); return true; },
    encaminharHumano: async () => true, humanoDisponivel: () => true });
  let c = criar();
  let seq = 0;
  const enviar = async (texto, { tipo, midia = null } = {}) => {
    seq += 1;
    const ok = await c.tratar('mensagem.recebida', { empresa: 1, aplicacao: 'app1', canal: 'can1', conversa,
      contato: 'ct-' + conversa, evento: `${conversa}-${seq}`, responsavel: 'jaade', donoCanal: 'talk', responsavel_versao: 1,
      tipo: tipo || (midia ? 'imagem' : 'texto'), texto, midia, instante: Date.now() }, '5565999875116');
    assert.equal(ok, true);
    return enviadas.at(-1);
  };
  const registros = () => solicitacoes.consultar(1, fonte.id).filter(r => r).sort((a, b) => a.id - b.id);
  const ultimo = () => { const l = registros().at(-1); return l && solicitacoes.consultar(1, fonte.id, l.id); };
  return { enviar, enviadas, reiniciar: () => { c = criar(); }, registros, ultimo };
}

const RELATO = 'O relatório de vendas do IREPORT aborta quando clico em imprimir.';
const imagem = (n = 'm1', extra = {}) => ({ id: n, nome: 'print.jpg', mime: 'image/jpeg', disponivel: true, tamanho: 1000, ...extra });
async function ateAnexo(a) {
  assert.match(await a.enviar('1'), /Em qual \*sistema\*/);
  assert.match(await a.enviar('1'), /pode me contar/i);
  assert.match(await a.enviar(RELATO), /gostaria de enviar um arquivo/);
}
async function ateConfirmacao(a) {
  await ateAnexo(a);
  const resumo = await a.enviar('não');
  assert.match(resumo, /Confira os dados para abertura do chamado/);
  return resumo;
}

test('B2: "sim" na pergunta do anexo pede o arquivo e nunca confirma; "1" após reinício mostra o resumo', async t => {
  const a = await ambiente(t, 'cv-b2');
  await ateAnexo(a);
  assert.match(await a.enviar('sim'), /Pode enviar o arquivo/);
  assert.match(await a.enviar('quero enviar sim'), /Pode enviar o arquivo/);
  assert.match(await a.enviar('cadê?'), /Ainda estou aguardando o arquivo/);
  assert.equal(a.ultimo().estado, 'rascunho');
  a.reiniciar(); // a etapa do anexo vem do banco
  const resumo = await a.enviar('1');
  assert.match(resumo, /Confira os dados/);
  assert.match(resumo, /Anexo:\* sem anexo/);
  assert.equal(a.ultimo().estado, 'rascunho', '"1" na etapa do anexo não confirma');
  assert.ok(!a.enviadas.some(x => /JA-\d/.test(x)));
  assert.match(await a.enviar('1'), /JA-0000/);
  assert.equal(a.ultimo().estado, 'confirmada');
});

test('B6/A3: nota de voz nunca vira anexo nem relato, em nenhuma etapa', async t => {
  const a = await ambiente(t, 'cv-voz');
  const voz = { tipo: 'audio', midia: { id: 'au1', nome: 'audio', mime: 'audio/ogg', voz: true, disponivel: true, tamanho: 900 } };
  assert.match(await a.enviar('1'), /sistema/);
  assert.match(await a.enviar('', voz), /não consigo ouvir áudios/);
  assert.match(await a.enviar('2'), /pode me contar/i, 'etapa do sistema mantida');
  assert.match(await a.enviar('', voz), /não consigo ouvir áudios/);
  assert.match(await a.enviar(RELATO), /gostaria de enviar um arquivo/);
  assert.match(await a.enviar('', voz), /não consigo ouvir áudios[\s\S]*seguir sem anexo/);
  const resumo = await a.enviar('não');
  assert.match(resumo, /Sistema:\* SoftExpert/);
  assert.match(resumo, /Anexo:\* sem anexo/);
  assert.match(await a.enviar('', voz), /não consigo ouvir áudios/);
  const r = a.ultimo();
  assert.deepEqual(r.anexos, []);
  assert.equal(r.dados.relato, RELATO);
});

test('D1/B6: só arquivo indisponível não vira anexo; qualquer tipo guardado vira', async t => {
  const a = await ambiente(t, 'cv-anexo');
  await ateAnexo(a);
  assert.match(await a.enviar('', { midia: imagem('x1', { disponivel: false, motivo: 'falhou' }) }), /Não consegui receber esse arquivo/);
  const { classificarMidia } = require('../backend/services/jaade-talk-consumidor');
  for (const [nome, mime] of [['a.pptx', 'application/vnd.ms-powerpoint'], ['programa.exe', 'application/octet-stream'], ['fonte.prw', 'application/octet-stream'], ['sem_extensao', 'application/octet-stream'], ['gravacao.mp3', 'audio/mpeg']])
    assert.equal(classificarMidia({ tipo: /^audio/.test(mime) ? 'audio' : 'documento', midia: { id: 'q', nome, mime, voz: false, disponivel: true, tamanho: 60 * 1024 * 1024 } }), 'valido', nome);
  assert.equal(classificarMidia({ tipo: 'audio', midia: { id: 'q', nome: 'audio', mime: 'audio/ogg', voz: true, disponivel: true } }), 'voz');
  assert.deepEqual(a.ultimo().anexos, []);
  const resumo = await a.enviar('', { midia: imagem('ok1') });
  assert.match(resumo, /Anexo recebido: print\.jpg/);
  assert.match(resumo, /Anexo:\* print\.jpg/);
  assert.match(resumo, /1 - \*Confirmar abertura\*\n2 - \*Cancelar\*\n3 - \*Corrigir\*/);
  assert.deepEqual(a.ultimo().anexos.map(x => x.id), ['ok1']);
});

test('B4/D5: anexo na confirmação troca o anterior e reenvia o resumo completo', async t => {
  const a = await ambiente(t, 'cv-troca');
  await ateAnexo(a);
  await a.enviar('', { midia: imagem('p1') });
  const resumo = await a.enviar('', { tipo: 'documento', midia: { id: 'p2', nome: 'log.txt', mime: 'text/plain', disponivel: true, tamanho: 50 } });
  assert.match(resumo, /Troquei o anexo anterior por: log\.txt/);
  assert.match(resumo, /Confira os dados/);
  assert.match(resumo, /Anexo:\* log\.txt/);
  assert.deepEqual(a.ultimo().anexos.map(x => x.id), ['p2']);
});

test('C1: mensagens confusas na confirmação mantêm a etapa e nunca mudam o relato', async t => {
  const a = await ambiente(t, 'cv-c1');
  await ateConfirmacao(a);
  for (const texto of ['cadê o resumo', 'não sei', '👍', 'hã?']) {
    const r = await a.enviar(texto);
    assert.match(r, /Confira os dados/, texto);
    assert.equal(a.ultimo().estado, 'rascunho');
    assert.equal(a.ultimo().dados.relato, RELATO, `${texto} não pode entrar no relato`);
  }
  assert.match(await a.enviar('3'), /O que deseja corrigir/);
  assert.equal(a.ultimo().dados.relato, RELATO);
  assert.match(await a.enviar('quero mudar o sistema'), /responda \*Protheus\* ou \*SoftExpert\*/);
  assert.equal(a.ultimo().dados.relato, RELATO, 'C3: o pedido de correção não vira relato');
  assert.match(await a.enviar('SoftExpert'), /Sistema:\* SoftExpert/);
  assert.match(await a.enviar('alterar relato'), /substituir/);
  const novo = 'A tela de aprovação do workflow fica em branco ao abrir.';
  const resumo = await a.enviar(novo);
  assert.match(resumo, /Confira os dados/);
  assert.equal(a.ultimo().dados.relato, novo, 'alterar relato substitui (não soma)');
  assert.match(await a.enviar('na verdade é em homologação'), /ambiente de \*Produção\*/);
  assert.equal(a.ultimo().dados.relato, novo);
  // Depois de correções, o "1" do resumo mais recente confirma (sem exigir "confirmo o resumo N").
  assert.match(await a.enviar('1'), /JA-0000/);
  assert.equal(a.ultimo().estado, 'confirmada');
  assert.equal(a.ultimo().dados.relato, novo);
  assert.equal(a.ultimo().dados.sistema, 'SoftExpert');
});

test('Complemento na confirmação: só entra no relato se o cliente aceitar; pergunta vale após reinício', async t => {
  const a = await ambiente(t, 'cv-compl');
  await ateConfirmacao(a);
  // Recusa: nada muda.
  assert.match(await a.enviar('Só acontece na segunda filial'), /Quer que eu acrescente isto ao relato[\s\S]*segunda filial[\s\S]*1 - \*Sim, acrescentar\*\n2 - \*Não\*/);
  assert.match(await a.enviar('hã?'), /Quer que eu acrescente/, 'resposta vaga repete a pergunta');
  const mantido = await a.enviar('2');
  assert.match(mantido, /Confira os dados/);
  assert.equal(a.ultimo().estado, 'rascunho', '"2" na pergunta do complemento não cancela');
  assert.equal(a.ultimo().dados.relato, RELATO);
  // Pedir o resumo descarta a pergunta: o "1" seguinte não pode virar "acrescentar".
  assert.match(await a.enviar('Também trava no relatório de compras'), /Quer que eu acrescente/);
  assert.match(await a.enviar('cadê o resumo'), /Confira os dados/);
  assert.equal(a.ultimo().dados.relato, RELATO);
  // Aceite com reinício no meio: a pergunta vem do banco.
  assert.match(await a.enviar('Acontece desde a atualização de ontem'), /Quer que eu acrescente/);
  a.reiniciar();
  const somado = await a.enviar('1');
  assert.match(somado, /Confira os dados/);
  assert.match(somado, /Acontece desde a atualização de ontem/);
  assert.equal(a.ultimo().estado, 'rascunho', 'o "1" da pergunta acrescenta, não confirma');
  assert.equal(a.ultimo().dados.relato, RELATO + '\nAcontece desde a atualização de ontem');
  assert.match(await a.enviar('1'), /JA-0000/);
  assert.equal(a.ultimo().estado, 'confirmada');
  assert.equal(a.ultimo().dados.relato, RELATO + '\nAcontece desde a atualização de ontem');
});

test('B3: escolha de sistema inválida mantém a etapa; relato antecipado é guardado e usado', async t => {
  const a = await ambiente(t, 'cv-b3');
  assert.match(await a.enviar('1'), /sistema/);
  assert.match(await a.enviar('hã?'), /me diga: em qual \*sistema\*/);
  assert.match(await a.enviar('ok'), /me diga: em qual \*sistema\*/);
  assert.match(await a.enviar('a tela de pedidos não abre de jeito nenhum'), /Anotei o que você me contou/);
  assert.match(await a.enviar('2'), /gostaria de enviar um arquivo/);
  const resumo = await a.enviar('não');
  assert.match(resumo, /Sistema:\* SoftExpert/);
  assert.match(resumo, /Relato:\* a tela de pedidos não abre de jeito nenhum/);
});

test('B5: o segundo chamado na mesma sessão pergunta o sistema e o anexo de novo', async t => {
  const a = await ambiente(t, 'cv-b5');
  await ateConfirmacao(a);
  assert.match(await a.enviar('1'), /JA-0000/);
  assert.match(await a.enviar('1'), /Em qual \*sistema\*/);
  assert.match(await a.enviar('2'), /pode me contar/i);
  assert.match(await a.enviar('Outro problema: o login do portal recusa a senha certa.'), /gostaria de enviar um arquivo/);
  const resumo = await a.enviar('não');
  assert.match(resumo, /Sistema:\* SoftExpert/);
  assert.doesNotMatch(resumo, /IREPORT/);
});

test('C5/D-4: "teste" no relato não muda o ambiente; o ambiente é sempre Produção', async t => {
  const a = await ambiente(t, 'cv-c5');
  await a.enviar('1');
  await a.enviar('1');
  await a.enviar('Erro ao fazer testes de faturamento na homologação da filial');
  const resumo = await a.enviar('não');
  assert.match(resumo, /Ambiente:\* Produção/);
  assert.equal(a.ultimo().dados.ambiente, 'Producao');
});

test('C2: na coleta do sistema, resposta vaga não vira relato; sem relato, o texto com conteúdo vira', () => {
  const { identificarIntencao, INTENCOES } = require('../backend/services/jaade-conversa/intencoes');
  const comRelato = { estado: 'COLETANDO_INFORMACOES', rascunho: { dados: { relato: 'Erro X' } }, dadosConhecidos: {} };
  for (const t of ['ok', 'hã?', 'não sei', 'cadê o resumo', 'beleza'])
    assert.notEqual(identificarIntencao({ texto: t, contexto: comRelato }).intencao, INTENCOES.NOVA_SOLICITACAO, t);
  const semRelato = { estado: 'COLETANDO_INFORMACOES', rascunho: { dados: {} }, dadosConhecidos: {} };
  assert.equal(identificarIntencao({ texto: 'o pedido some depois de salvar', contexto: semRelato }).intencao, INTENCOES.NOVA_SOLICITACAO);
  assert.notEqual(identificarIntencao({ texto: 'ok', contexto: semRelato }).intencao, INTENCOES.NOVA_SOLICITACAO);
  assert.equal(identificarIntencao({ texto: 'erro nos testes de faturamento' }).entidades.ambiente, null);
});

test('F1: assunto por IA usa as assinaturas reais; com a IA fora, corte seguro em até 120 caracteres', async t => {
  const aiCfg = require('../backend/services/ai-config-service');
  const aiCli = require('../backend/services/ai-provider-client');
  const { gerarAssuntoCurto } = require('../backend/services/jaade-whatsapp-se');
  const longo = 'Ao emitir a nota fiscal de saída no módulo de faturamento o sistema apresenta rejeição 539 duplicidade de NF-e com diferença na chave de acesso e não deixa transmitir';
  const chamadas = [];
  t.mock.method(aiCfg, 'resolverKeysEOrdem', () => ({ keys: { openai: 'k' }, cfg: { ordem: ['openai'] } }));
  const elegiveis = t.mock.method(aiCli, 'candidatosElegiveis', (keys, cfg) => { chamadas.push(['elegiveis', keys, cfg]); return ['openai']; });
  const ia = t.mock.method(aiCli, 'chamarIA', async (keys, cfg, system, user, imagens, opts) => {
    chamadas.push(['ia', keys, cfg, typeof system, typeof user, imagens, opts]);
    return { texto: '"Rejeição 539 ao transmitir NF-e de saída"' };
  });
  assert.equal(await gerarAssuntoCurto(1, longo), 'Rejeição 539 ao transmitir NF-e de saída');
  assert.deepEqual(chamadas[0], ['elegiveis', { openai: 'k' }, { ordem: ['openai'] }]);
  assert.deepEqual(chamadas[1].slice(0, 6), ['ia', { openai: 'k' }, { ordem: ['openai'] }, 'string', 'string', []]);
  ia.mock.mockImplementation(async () => { throw new Error('fora do ar'); });
  const corte = await gerarAssuntoCurto(1, longo);
  assert.ok(corte.length <= 120 && corte.endsWith('...'), corte);
  elegiveis.mock.restore();
  assert.equal(await gerarAssuntoCurto(1, 'Curto'), 'Curto');
});
