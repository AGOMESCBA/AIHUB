'use strict';
// Conversa livre com a Jaade (chave iatalk.jaade.entendimento_ia). Modelo simulado: aqui se prova o que o
// CÓDIGO faz com o que a IA entendeu. A interpretação em si é avaliada com a IA real, fora da suíte.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
process.env.SVC_DATA_CRYPTO_KEY = crypto.randomBytes(32).toString('hex');
const ia = require('../backend/services/jaade-entendimento-ia');
const clientes = require('../backend/services/radar-clientes-service');
const consultorSvc = require('../backend/services/jaade-consultor-whatsapp');
const { decryptSecret } = require('../backend/services/crypto-envelope');

const ELSON = { cduser: '444', iduser: '1', solicitante: 'Elson Silva', cddepartment: '65', cliente: 'Caieira Ltda', telefone: '65999991111' };
const MARCOS = { ...ELSON, cduser: '445', solicitante: 'Marcos Lima' };
let db, valores, chamadas, respostas, saidas, n;
beforeEach((t) => {
  db = require('../backend/database').inicializarDB(':memory:');
  valores = { 'iatalk.jaade.abertura_consultor': true, 'iatalk.jaade.maquina_v2': true, 'iatalk.jaade.entendimento_ia': true };
  chamadas = []; respostas = []; saidas = []; n = 0;
  t.mock.method(require('../../IAHUB/backend/parametros/store'), 'valores', () => valores);
  t.mock.method(require('../backend/repositories/agente-local-repository'), 'listarFontes', () => [{ id: 'f', nome: 'SE', sistemaOrigem: 'softexpert', ativo: true }]);
  t.mock.method(require('../backend/services/jaade-talk-contatos'), 'localizarPorTelefone', async () => [{ CDUSER: '900' }]);
  t.mock.method(require('../backend/services/iatalk-envio-service'), 'encerrarSessaoConsultor', async () => ({}));
  t.mock.method(require('../backend/services/jaade-whatsapp-se'), 'intervalo', () => null);
  t.mock.method(clientes, 'buscar', async () => [{ ...ELSON, cduser: '900', solicitante: 'Carlos', cliente: 'J2A Consultoria', cddepartment: '1' }]);
  t.mock.method(clientes, 'buscarPorClienteEUsuario', async (_e, _f, _c, u) => [ELSON, MARCOS].filter(p => p.solicitante.toLowerCase().includes(u.toLowerCase())));
  t.mock.method(clientes, 'buscarDepartamentos', async () => [{ cddepartment: '65', cliente: 'Caieira Ltda' }, { cddepartment: '66', cliente: 'Caieira Sul' }]);
  t.mock.method(clientes, 'buscarUsuarioEmTodos', async () => []);
  ia._definir({ modelo: async (_e, _s, user) => { chamadas.push(JSON.parse(user)); const r = respostas.shift(); if (r instanceof Error) throw r; return typeof r === 'string' ? r : JSON.stringify({ certeza: 'alta', comentario: '', ...r }); } });
});
afterEach(() => ia._definir());

const dizer = async (texto, entendeu, midia = null) => {
  if (entendeu) respostas.push(entendeu);
  const mensagem = midia ? { tipo: 'documento', texto, midia } : { tipo: 'audio', texto: '', midia: { id: 'v', voz: true, mime: 'audio/ogg', disponivel: true, tamanho: 900 }, transcricao: { status: 'ok', texto } };
  await consultorSvc.tratarEvento({ empresa: 1, aplicacao: 'a', canal: 'c', evento: 'e' + (++n), consultor: { id: 'u1', nome: 'Carlos', telefone: '5565988887777' }, mensagem },
    { envioFn: async (_e, _c, _v, t) => saidas.push(t) });
  return saidas.at(-1);
};
const gravado = () => { const r = db.prepare('SELECT * FROM jaade_solicitacoes ORDER BY id DESC').get(); return { estado: r.estado, ...JSON.parse(decryptSecret(r.conteudo)) }; };
const TUDO = { acao: 'abrir', cliente: 'Caieira', usuario: 'Elson', sistema: 'Protheus', relato: 'a nota não transmite' };
const FALA = 'abre um chamado pra Caieira, usuário Elson, a nota não transmite no Protheus';

test('tudo num áudio só: vai direto ao resumo e NÃO abre sem a confirmação', async () => {
  const r = await dizer(FALA, TUDO);
  assert.match(r, /Confira os dados[\s\S]*Caieira Ltda[\s\S]*Elson Silva[\s\S]*a nota não transmite[\s\S]*Posso abrir o chamado\?/);
  assert.equal(gravado().estado, 'rascunho');
  assert.match(await dizer('show, manda bala', { acao: 'confirmar' }), /chamado registrado/i);
  assert.equal(gravado().estado, 'confirmada');
});

test('corrige num segundo áudio: usuário, sistema e relato; sempre volta ao resumo', async () => {
  await dizer(FALA, TUDO);
  assert.match(await dizer('não, é o Marcos', { acao: 'responder', usuario: 'Marcos' }), /Marcos Lima[\s\S]*a nota não transmite/);
  assert.match(await dizer('o sistema é o SoftExpert', { acao: 'responder', sistema: 'SoftExpert' }), /Sistema:\* SoftExpert/);
  assert.match(await dizer('e é só na filial 02', { acao: 'responder', relato: 'só na filial 02', modo_relato: 'acrescentar' }), /a nota não transmite\nsó na filial 02/);
  const r = await dizer('errei, o problema é o boleto', { acao: 'responder', relato: 'o problema é o boleto', modo_relato: 'substituir' });
  assert.match(r, /o problema é o boleto/);
  assert.doesNotMatch(r, /filial 02/);
  assert.equal(gravado().estado, 'rascunho');
});

test('confirmação com ressalva, dúvida ou certeza baixa nunca abre o chamado', async () => {
  await dizer(FALA, TUDO);
  for (const u of [{ acao: 'confirmar', certeza: 'baixa' }, { acao: 'confirmar', relato: 'é urgente', modo_relato: 'acrescentar' }, { acao: 'duvida', comentario: 'Depende da fila.' },
    { acao: 'nao_entendi' }, { acao: 'responder', opcao: 1, certeza: 'baixa' }, { acao: 'cancelar', certeza: 'baixa' }]) {
    assert.match(await dizer('é urgente viu', u), /Confira os dados/, JSON.stringify(u));
    assert.equal(gravado().estado, 'rascunho', JSON.stringify(u));
  }
  assert.match(await dizer('deixa pra lá', { acao: 'cancelar' }), /cancelei/i);
  assert.equal(gravado().estado, 'cancelada');
});

test('escolhe por nome ou número na lista; cliente dito no lugar da opção vale', async () => {
  await dizer('quero abrir um chamado', { acao: 'abrir' });
  assert.match(await dizer('é o Marcos, da Caieira', { acao: 'responder', opcao: 2, destino: 'outro', cliente: 'Caieira', usuario: 'Marcos' }), /Marcos Lima/);
  assert.equal(chamadas.at(-1).opcoes.length, 2);
  assert.match(await dizer('na verdade só sei que é Caieira', { acao: 'responder', cliente: 'Caieira' }), /1 - Caieira Ltda/);
});

test('número da opção e "sim" não gastam IA; IA fora do ar segue pelas regras de sempre', async () => {
  await dizer('quero abrir um chamado', new Error('sem crédito'));
  assert.match(saidas.at(-1), /Para quem é o chamado/);
  await dizer('Um.');
  assert.match(saidas.at(-1), /sistema/);
  assert.equal(chamadas.length, 1);
  await dizer('Protheus', 'isto não é json');
  await dizer('A nota não transmite', new Error('prazo'));
  assert.match(saidas.at(-1), /Confira os dados/);
  await dizer('Sim.');
  assert.equal(gravado().estado, 'confirmada');
});

test('arquivo a qualquer momento fica no chamado e a conversa continua de onde estava', async () => {
  await dizer('quero abrir um chamado', { acao: 'abrir' });
  const r = await dizer('', null, { id: 'm1', nome: 'error.log', mime: 'text/plain', disponivel: true, tamanho: 900 });
  assert.match(r, /Recebi o arquivo: \*error\.log\*[\s\S]*Para quem é o chamado/);
  assert.match(await dizer('é da Caieira, o Elson, a nota não transmite no Protheus', { ...TUDO, acao: 'responder' }), /Anexos:\* 1 arquivo\(s\) \(error\.log\)/);
  assert.match(await dizer('segue o fonte, é na filial 02', { acao: 'responder', relato: 'é na filial 02', modo_relato: 'acrescentar' }, { id: 'm2', nome: 'fonte.prw', mime: 'text/plain', disponivel: true, tamanho: 900 }),
    /Troquei o arquivo por: \*fonte\.prw\*[\s\S]*filial 02[\s\S]*\(fonte\.prw\)/);
  assert.match(await dizer('', null, { id: 'm3', nome: 'x.log', mime: 'text/plain', disponivel: false, tamanho: 900 }), /Não consegui/i);
  assert.equal(gravado().anexos[0].nome, 'fonte.prw');
});

test('depois de registrar: agradecimento e complemento não começam outro chamado', async () => {
  await dizer(FALA, TUDO);
  await dizer('pode', { acao: 'confirmar' });
  assert.match(await dizer('valeu', { acao: 'conversa', comentario: 'De nada!' }), /De nada![\s\S]*já foi registrado/);
  assert.match(await dizer('esqueci, é na filial 02', { acao: 'responder', relato: 'é na filial 02' }), /já foi registrado/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM jaade_solicitacoes').get().n, 1);
});

test('a IA não inventa relato nem promete abertura; saída fora do formato é descartada', () => {
  const c = (j, mensagem = 'a nota não sai') => ia.conferir(JSON.stringify({ certeza: 'alta', ...j }), { mensagem, opcoes: ['a', 'b'] });
  assert.equal(c({ acao: 'responder', relato: 'Erro crítico de comunicação com o servidor da SEFAZ' }).relato, 'a nota não sai');
  assert.equal(c({ acao: 'responder', opcao: 9 }).opcao, null);
  assert.equal(c({ acao: 'apagar_tudo' }), null);
  assert.equal(c({ acao: 'conversa', comentario: 'Já abri o chamado 037999 para você.' }).comentario, '');
  assert.equal(c({ acao: 'conversa', comentario: 'Entendi. Qual é o sistema?' }).comentario, 'Entendi.');
});

test('chave desligada: nenhuma chamada à IA e textos de hoje', async () => {
  valores['iatalk.jaade.entendimento_ia'] = false;
  assert.match(await dizer('Quero abrir um chamado.'), /Identifiquei que você é consultor/);
  assert.equal(chamadas.length, 0);
});

test('IA fora do ar no pedido que já contava tudo: o que foi dito entra na leitura seguinte', async () => {
  await dizer(FALA, new Error('prazo'));
  assert.match(saidas.at(-1), /Para quem é o chamado/);
  const r = await dizer('pode mandar ver', { ...TUDO, acao: 'responder' });
  assert.deepEqual(chamadas.at(-1).mensagens_anteriores_nao_lidas, [FALA]);
  assert.match(r, /Confira os dados[\s\S]*Elson Silva[\s\S]*a nota não transmite/);
  await dizer('é só na 02', { acao: 'responder', relato: 'é só na 02', modo_relato: 'acrescentar' });
  assert.equal(chamadas.at(-1).mensagens_anteriores_nao_lidas, undefined);
});

test('cliente e usuário ditos juntos, sem separação, são achados nos dois sentidos', async (t) => {
  t.mock.method(clientes, 'buscarDepartamentos', async () => []);
  t.mock.method(clientes, 'buscarPorClienteEUsuario', async (_e, _f, c, u) => (/caieira/i.test(c) && /elson/i.test(u) ? [ELSON] : []));
  assert.match(await dizer('chamado pra elson caieira', { acao: 'abrir', cliente: 'elson caieira' }), /Elson Silva/);
});
