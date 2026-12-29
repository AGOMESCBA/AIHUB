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
  assert.match(await dizer('é o Marcos, da Caieira', { acao: 'responder', opcao: 2, destino: 'outro', cliente: 'Caieira', usuario: 'Marcos' }), /Em qual \*sistema\*/);
  assert.equal(gravado().solicitante.nome, 'Marcos Lima');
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
  assert.match(await dizer('chamado pra elson caieira', { acao: 'abrir', cliente: 'elson caieira' }), /Em qual \*sistema\*/);
  assert.equal(gravado().solicitante.nome, 'Elson Silva');
});

// 29/12 (produção): o consultor digitou "J2A" na pergunta do cliente e a Jaade repetiu a pergunta 4 vezes,
// porque a IA leu "chamado da própria empresa" e não devolveu o nome. Nome digitado é sempre pesquisado.
const ateOCliente = async () => {
  await dizer('quero abrir um chamado', { acao: 'abrir' });
  assert.match(await dizer('outro cliente', { acao: 'responder', opcao: 2 }), /Para qual \*cliente\*/);
};
for (const [caso, entendeu] of [
  ['"chamado da própria empresa"', { acao: 'responder', destino: 'proprio' }],
  ['"outro cliente" sem o nome', { acao: 'responder', destino: 'outro' }],
  ['conversa solta', { acao: 'conversa' }],
  ['não entendeu', { acao: 'nao_entendi' }],
]) {
  test(`nome do cliente digitado é pesquisado mesmo quando a IA devolve ${caso}`, async (t) => {
    const busca = t.mock.method(clientes, 'buscarDepartamentos', async () => [{ cddepartment: '7', cliente: 'J2A EMPRESA' }, { cddepartment: '8', cliente: 'J2A Filial' }]);
    await ateOCliente();
    const antes = saidas.at(-1);
    const r = await dizer('J2A', entendeu);
    assert.notEqual(r, antes, 'nunca repete a mesma pergunta');
    assert.equal(busca.mock.calls.at(-1).arguments[2], 'J2A');
    assert.match(r, /1 - J2A EMPRESA/);
  });
}

test('cliente sozinho e o usuário depois, ou os dois juntos: os dois jeitos abrem', async (t) => {
  t.mock.method(clientes, 'buscarDepartamentos', async () => [{ cddepartment: '7', cliente: 'J2A EMPRESA' }]);
  const MURILLO = { ...ELSON, cduser: '501', solicitante: 'Murillo Carvalho', cddepartment: '7', cliente: 'J2A EMPRESA' };
  const JOAO = { ...MURILLO, cduser: '502', solicitante: 'João Souza' };
  t.mock.method(clientes, 'buscarUsuariosDoDepartamento', async (_e, _f, _d, nome) => [MURILLO, JOAO].filter(p => !nome || p.solicitante.toLowerCase().includes(String(nome).toLowerCase())));
  await ateOCliente();
  assert.match(await dizer('J2A', { acao: 'responder', destino: 'proprio' }), /^Quem é o \*solicitante\* na \*J2A EMPRESA\*\?/);
  assert.doesNotMatch(saidas.at(-1), /1 - /, 'sem lista de usuários');
  assert.match(await dizer('Murillo', { acao: 'nao_entendi' }), /Em qual \*sistema\*/);
  assert.equal(gravado().solicitante.nome, 'Murillo Carvalho');
  // Os dois juntos, num chamado novo.
  t.mock.method(clientes, 'buscarPorClienteEUsuario', async () => [JOAO]);
  await dizer('cancelar');
  await ateOCliente();
  assert.match(await dizer('J2A, João', { acao: 'responder', cliente: 'J2A', usuario: 'João' }), /^Em qual \*sistema\*/);
  assert.equal(gravado().solicitante.nome, 'João Souza');
});

test('contou o problema antes do cliente: guarda o relato e pede o cliente avisando', async () => {
  await ateOCliente();
  const r = await dizer('a nota não transmite', { acao: 'responder', relato: 'a nota não transmite' });
  assert.match(r, /^Anotei o que você me contou[\s\S]*\*cliente\*/);
  assert.equal(gravado().dados.relato, 'a nota não transmite');
});

// Auditoria 29/12: o que a correção não pode quebrar.
const MURILLO = { ...ELSON, cduser: '501', solicitante: 'Murillo Carvalho', cddepartment: '7', cliente: 'J2A EMPRESA' };
const comJ2A = (t) => {
  t.mock.method(clientes, 'buscarDepartamentos', async (_e, _f, nome) => (/j2a/i.test(nome) ? [{ cddepartment: '7', cliente: 'J2A EMPRESA' }] : []));
  t.mock.method(clientes, 'buscarUsuariosDoDepartamento', async (_e, _f, _d, nome) => [MURILLO, { ...MURILLO, cduser: '502', solicitante: 'João Souza' }]
    .filter(p => !nome || p.solicitante.toLowerCase().includes(String(nome).toLowerCase())));
};

test('conversa da imagem de ponta a ponta: J2A → Murillo → SoftExpert → relato → só abre no "sim"', async (t) => {
  comJ2A(t);
  await ateOCliente();
  assert.match(await dizer('J2A', { acao: 'responder', destino: 'proprio' }), /solicitante\* na \*J2A EMPRESA\*/);
  assert.match(await dizer('Murillo', { acao: 'responder', usuario: 'Murillo' }), /sistema/);
  assert.match(await dizer('2', null), /o que está acontecendo/);
  const RELATO = 'Preciso de orientação quanto à aplicação de uma funcionalidade no processo';
  assert.match(await dizer(RELATO, { acao: 'responder', relato: RELATO }), /J2A EMPRESA[\s\S]*Murillo Carvalho[\s\S]*SoftExpert[\s\S]*orientação/);
  assert.equal(gravado().estado, 'rascunho');
  assert.match(await dizer('pode abrir', { acao: 'confirmar' }), /chamado registrado/i);
  assert.equal(gravado().estado, 'confirmada');
});

test('"quero abrir um chamado" repetido na pergunta do cliente não vira busca de cliente', async (t) => {
  const busca = t.mock.method(clientes, 'buscarDepartamentos', async () => []);
  await ateOCliente();
  const r = await dizer('quero abrir um chamado', { acao: 'abrir' });
  assert.match(r, /já está em andamento[\s\S]*\*cliente\*/);
  assert.equal(busca.mock.callCount(), 0);
});

test('"o cliente é a J2A" e "jota dois a" no áudio viram a busca por "J2A"', async (t) => {
  comJ2A(t);
  await ateOCliente();
  assert.match(await dizer('o cliente é a J2A', { acao: 'nao_entendi' }), /solicitante\* na \*J2A EMPRESA\*/);
  await dizer('cancelar');
  await ateOCliente();
  assert.match(await dizer('jota dois a', { acao: 'responder', destino: 'proprio' }), /solicitante\* na \*J2A EMPRESA\*/);
});

test('dúvida na pergunta do cliente não é pesquisada: responde e refaz a pergunta', async (t) => {
  const busca = t.mock.method(clientes, 'buscarDepartamentos', async () => []);
  await ateOCliente();
  assert.match(await dizer('queria saber se demora muito pra atender', { acao: 'duvida', comentario: 'Depende da fila do suporte.' }), /Depende da fila[\s\S]*\*cliente\*/);
  assert.equal(busca.mock.callCount(), 0);
});

test('nome digitado na lista de clientes é nova busca; nome inexistente responde "não encontrei"', async (t) => {
  await ateOCliente();
  assert.match(await dizer('Caieira', { acao: 'responder', cliente: 'Caieira' }), /1 - Caieira Ltda[\s\S]*2 - Caieira Sul/);
  t.mock.method(clientes, 'buscarDepartamentos', async () => []);
  const r = await dizer('Zeta', { acao: 'conversa' });
  assert.match(r, /Não encontrei cliente ativo com \*"Zeta"\*/);
});

test('IA fora do ar na pergunta do cliente: as regras pesquisam o que foi dito', async (t) => {
  comJ2A(t);
  await ateOCliente();
  assert.match(await dizer('J2A', new Error('sem crédito')), /solicitante\* na \*J2A EMPRESA\*/);
});

// Auditoria 2 (29/12): relato em forma de pergunta (a última mensagem da conversa da imagem) é relato,
// mesmo que a IA leia como dúvida ou conversa.
const RELATO_PERGUNTA = 'Preciso de orientação quanto a aplicação de uma funcionalidade no processo. Se aplicar associação seria mais viável que fazer por webservice?';
for (const entendeu of [{ acao: 'duvida', comentario: 'Boa pergunta.' }, { acao: 'conversa' }, { acao: 'nao_entendi' }, { acao: 'responder' }]) {
  test(`relato que é uma pergunta vira relato (IA devolveu ${entendeu.acao})`, async (t) => {
    comJ2A(t);
    await ateOCliente();
    t.mock.method(clientes, 'buscarPorClienteEUsuario', async () => [MURILLO]);
    await dizer('J2A, Murillo', { acao: 'responder', cliente: 'J2A', usuario: 'Murillo' });
    await dizer('2', null);
    const antes = saidas.at(-1);
    const r = await dizer(RELATO_PERGUNTA, entendeu);
    assert.notEqual(r, antes, 'nunca repete a pergunta do relato');
    assert.match(r, /Confira os dados[\s\S]*webservice/);
  });
}

test('pedido de chamado repetido na pergunta do relato (consultor) não vira relato', async (t) => {
  comJ2A(t);
  await ateOCliente();
  await dizer('J2A', { acao: 'responder', cliente: 'J2A' });
  await dizer('Murillo', { acao: 'responder', usuario: 'Murillo' });
  await dizer('2', null);
  assert.match(await dizer('quero abrir um chamado', { acao: 'abrir' }), /já está em andamento[\s\S]*o que está acontecendo/);
  assert.equal(gravado().dados.relato, '');
});

test('sistema dito do jeito da pessoa, com a IA sem separar, segue pelas regras', async (t) => {
  comJ2A(t);
  await ateOCliente();
  await dizer('J2A', { acao: 'responder', cliente: 'J2A' });
  await dizer('Murillo', { acao: 'responder', usuario: 'Murillo' });
  const antes = saidas.at(-1);
  const r = await dizer('é no protheus', { acao: 'conversa' });
  assert.notEqual(r, antes);
  assert.match(r, /o que está acontecendo/);
});

// Varredura: em qualquer leitura da IA sem o dado, o nome do cliente é pesquisado e o relato é aceito.
for (const acao of ['responder', 'confirmar', 'sim', 'nao', 'conversa', 'nao_entendi', 'corrigir']) {
  test(`varredura consultor (${acao}): nome do cliente sempre pesquisado`, async (t) => {
    comJ2A(t);
    await ateOCliente();
    assert.match(await dizer('J2A', { acao }), /solicitante\* na \*J2A EMPRESA\*/);
  });
}
for (const acao of ['responder', 'confirmar', 'sim', 'nao', 'conversa', 'nao_entendi', 'duvida', 'corrigir']) {
  test(`varredura consultor (${acao}): relato sempre aceito e o chamado só abre depois do resumo`, async (t) => {
    comJ2A(t);
    t.mock.method(clientes, 'buscarPorClienteEUsuario', async () => [MURILLO]);
    await ateOCliente();
    await dizer('J2A, Murillo', { acao: 'responder', cliente: 'J2A', usuario: 'Murillo' });
    await dizer('2', null);
    assert.match(await dizer(RELATO_PERGUNTA, { acao }), /Confira os dados[\s\S]*webservice/);
    assert.equal(gravado().estado, 'rascunho');
  });
}

// Auditoria 3 (29/12): consultor que também tem cadastro ("Para quem é o chamado? 1 - seu cadastro / 2 - outro").
const naPerguntaDestino = async () => assert.match(await dizer('quero abrir um chamado', { acao: 'abrir' }), /Para quem é o chamado/);
for (const [caso, entendeu] of [['"outro" sem o nome', { acao: 'responder', destino: 'outro' }], ['conversa', { acao: 'conversa' }], ['não entendeu', { acao: 'nao_entendi' }]]) {
  test(`nome de cliente na pergunta "para quem é" é pesquisado (IA: ${caso})`, async () => {
    await naPerguntaDestino();
    assert.match(await dizer('Caieira', entendeu), /1 - Caieira Ltda[\s\S]*2 - Caieira Sul/);
  });
}

test('"é pra outro cliente" e "2" na pergunta "para quem é" pedem o nome do cliente', async () => {
  await naPerguntaDestino();
  assert.match(await dizer('é pra outro cliente', { acao: 'responder', destino: 'outro' }), /Para qual \*cliente\*/);
  await dizer('cancelar');
  await naPerguntaDestino();
  assert.match(await dizer('2', null), /Para qual \*cliente\*/);
});

test('o próprio cadastro dito pelo nome, com a IA sem separar, abre para o próprio cadastro', async () => {
  await naPerguntaDestino();
  assert.match(await dizer('J2A Consultoria', { acao: 'conversa' }), /sistema/);
  assert.equal(gravado().cliente, 'J2A Consultoria');
});

test('lista de usuários de vários clientes: nome digitado é nova busca, sem repetir a lista', async (t) => {
  t.mock.method(clientes, 'buscarDepartamentos', async () => []);
  const busca = t.mock.method(clientes, 'buscarUsuarioEmTodos', async (_e, _f, nome) => (/elson/i.test(nome) ? [ELSON, { ...ELSON, cduser: '446', cliente: 'Outra Ltda' }] : /marcos/i.test(nome) ? [MARCOS] : []));
  await ateOCliente();
  const lista = await dizer('Elson', { acao: 'responder', usuario: 'Elson' });
  assert.match(lista, /1 - Elson Silva \(Caieira Ltda\)/);
  const r = await dizer('Marcos', { acao: 'nao_entendi' });
  assert.notEqual(r, lista);
  assert.equal(busca.mock.calls.at(-1).arguments[2], 'Marcos');
});

test('IA fora do ar na pergunta "para quem é": nome pesquisado, "outro" pede o cliente, "sim" pede 1 ou 2', async () => {
  await naPerguntaDestino();
  assert.match(await dizer('é pra outro cliente', new Error('sem crédito')), /Para qual \*cliente\*/);
  await dizer('cancelar');
  await naPerguntaDestino();
  assert.match(await dizer('Caieira', new Error('sem crédito')), /1 - Caieira Ltda/);
  await dizer('cancelar');
  await naPerguntaDestino();
  assert.match(await dizer('sim', new Error('sem crédito')), /Responda \*1\*[\s\S]*\*2\*/);
});

for (const frase of ['é de outra empresa', 'não, é outro']) {
  test(`IA fora do ar: "${frase}" na pergunta "para quem é" pede o cliente (nunca vira busca)`, async (t) => {
    const busca = t.mock.method(clientes, 'buscarDepartamentos', async () => []);
    await naPerguntaDestino();
    assert.match(await dizer(frase, new Error('sem crédito')), /Para qual \*cliente\*/);
    assert.equal(busca.mock.callCount(), 0);
  });
}

test('"talvez" na pergunta "para quem é": sem cliente com esse nome, volta o 1/2 avisando (nunca trava)', async (t) => {
  t.mock.method(clientes, 'buscarDepartamentos', async () => []);
  await naPerguntaDestino();
  assert.match(await dizer('talvez', { acao: 'nao_entendi' }), /Não encontrei cliente com \*"talvez"\*[\s\S]*Responda \*1\*/);
  t.mock.method(clientes, 'buscarDepartamentos', async () => { const e = new Error('SE fora'); e.radar = true; throw e; });
  assert.match(await dizer('Caieira', { acao: 'conversa' }), /Responda \*1\*/);
  assert.match(await dizer('1', null), /sistema/);
});

// 29/12 (usuário): rápido e simples. Solicitante dito ou falado, sem lista; lista só se o nome servir para mais de um.
const comJ2AVarios = (t, usuarios) => {
  t.mock.method(clientes, 'buscarDepartamentos', async (_e, _f, nome) => (/j2a/i.test(nome) ? [{ cddepartment: '7', cliente: 'J2A EMPRESA' }] : []));
  t.mock.method(clientes, 'buscarUsuariosDoDepartamento', async (_e, _f, _d, nome) => usuarios
    .filter(p => !nome || clientes.palavrasBusca(nome).every(w => clientes.palavrasBusca(p.solicitante).some(x => x.includes(w)))));
  t.mock.method(clientes, 'buscarPorClienteEUsuario', async (_e, _f, _c, nome) => usuarios.filter(p => p.solicitante.toLowerCase().includes(String(nome).toLowerCase())));
};
const JOAO_SOUZA = { ...MURILLO, cduser: '502', solicitante: 'João Souza' };
const JOAO_PEDRO = { ...MURILLO, cduser: '503', solicitante: 'João Pedro' };

test('exemplo 1: J2A → "quem é o solicitante?" sem lista → Murillo → sistema → relato → resumo completo → abre no 1', async (t) => {
  comJ2AVarios(t, [MURILLO, JOAO_SOUZA, JOAO_PEDRO]);
  await ateOCliente();
  const p = await dizer('J2A', { acao: 'responder', cliente: 'J2A' });
  assert.equal(p, 'Quem é o *solicitante* na *J2A EMPRESA*? Pode me dizer o nome ou mandar um áudio. 😊');
  assert.equal(await dizer('Murillo', { acao: 'responder', usuario: 'Murillo' }), 'Em qual *sistema* isso aconteceu?\n1 - TOTVS Protheus\n2 - SoftExpert');
  assert.equal(await dizer('2', null), 'Pode me contar com suas palavras o que está acontecendo? Se quiser, pode mandar um arquivo junto. 😊');
  const resumo = await dizer(RELATO_PERGUNTA, { acao: 'responder', relato: RELATO_PERGUNTA });
  assert.match(resumo, /J2A EMPRESA[\s\S]*Murillo Carvalho[\s\S]*SoftExpert[\s\S]*webservice[\s\S]*1 - \*Sim, pode abrir\*\n2 - \*Cancelar\*/);
  assert.equal(gravado().estado, 'rascunho');
  assert.match(await dizer('1', null), /Pronto, chamado registrado! ✅/);
  assert.equal(gravado().estado, 'confirmada');
});

test('exemplo 2: "J2A / Murillo" vai direto à pergunta do sistema', async (t) => {
  comJ2AVarios(t, [MURILLO, JOAO_SOUZA]);
  await ateOCliente();
  assert.equal(await dizer('J2A / Murillo', { acao: 'responder', cliente: 'J2A', usuario: 'Murillo' }), 'Em qual *sistema* isso aconteceu?\n1 - TOTVS Protheus\n2 - SoftExpert');
  assert.equal(gravado().solicitante.nome, 'Murillo Carvalho');
  await dizer('cancelar');
  await ateOCliente();
  // Mesmo sem a IA (regras de sempre), a barra separa cliente e usuário.
  assert.match(await dizer('J2A / Murillo', new Error('sem crédito')), /^Em qual \*sistema\*/);
});

test('nome que serve para mais de um usuário: aí sim mostra as opções; número ou nome escolhe', async (t) => {
  comJ2AVarios(t, [MURILLO, JOAO_SOUZA, JOAO_PEDRO]);
  await ateOCliente();
  await dizer('J2A', { acao: 'responder', cliente: 'J2A' });
  const lista = await dizer('João', { acao: 'responder', usuario: 'João' });
  assert.match(lista, /1 - João Souza\n2 - João Pedro/);
  assert.doesNotMatch(lista, /Murillo/);
  assert.match(await dizer('2', null), /^Em qual \*sistema\*/);
  assert.equal(gravado().solicitante.nome, 'João Pedro');
});

test('solicitante por áudio, cliente com um usuário só e nome que não existe', async (t) => {
  comJ2AVarios(t, [MURILLO, JOAO_SOUZA]);
  await ateOCliente();
  await dizer('J2A', { acao: 'responder', cliente: 'J2A' });
  // dizer() sem arquivo manda áudio transcrito.
  assert.match(await dizer('é o Murillo', { acao: 'responder', usuario: 'Murillo' }), /^Em qual \*sistema\*/);
  await dizer('cancelar');
  await ateOCliente();
  await dizer('J2A', { acao: 'responder', cliente: 'J2A' });
  const r = await dizer('Zé Ninguém', { acao: 'responder', usuario: 'Zé Ninguém' });
  assert.match(r, /Não encontrei/);
  assert.doesNotMatch(r, /Quem é o \*solicitante\*/);
});

test('cliente com um usuário só pula a pergunta do solicitante', async (t) => {
  comJ2AVarios(t, [MURILLO]);
  await ateOCliente();
  assert.match(await dizer('J2A', { acao: 'responder', cliente: 'J2A' }), /^Em qual \*sistema\*/);
  assert.equal(gravado().solicitante.nome, 'Murillo Carvalho');
});

// 29/12: consultor alternando escrito e áudio na mesma abertura (dizer = áudio transcrito; escrever = digitado).
const escrever = async (texto, entendeu) => {
  if (entendeu) respostas.push(entendeu);
  await consultorSvc.tratarEvento({ empresa: 1, aplicacao: 'a', canal: 'c', evento: 'e' + (++n), consultor: { id: 'u1', nome: 'Carlos', telefone: '5565988887777' }, mensagem: { tipo: 'texto', texto } },
    { envioFn: async (_e, _c, _v, t) => saidas.push(t) });
  return saidas.at(-1);
};

test('consultor: escrito e áudio alternados em cada pergunta, do cliente à confirmação', async (t) => {
  comJ2AVarios(t, [MURILLO, JOAO_SOUZA]);
  await escrever('quero abrir um chamado', { acao: 'abrir' });
  assert.match(await dizer('outro cliente', { acao: 'responder', destino: 'outro' }), /Para qual \*cliente\*/);
  assert.match(await escrever('J2A', { acao: 'responder', destino: 'proprio' }), /solicitante\* na \*J2A EMPRESA\*/);
  assert.match(await dizer('é o Murillo', { acao: 'responder', usuario: 'Murillo' }), /^Em qual \*sistema\*/);
  assert.match(await escrever('2', null), /o que está acontecendo/);
  assert.match(await dizer(RELATO_PERGUNTA, { acao: 'duvida' }), /Confira os dados[\s\S]*Murillo Carvalho[\s\S]*SoftExpert[\s\S]*webservice/);
  assert.equal(gravado().estado, 'rascunho');
  assert.match(await escrever('1', null), /chamado registrado/i);
  assert.equal(gravado().estado, 'confirmada');
});

test('consultor: começa por áudio com tudo junto e confirma escrevendo; IA fora do ar no meio', async (t) => {
  comJ2AVarios(t, [MURILLO, JOAO_SOUZA]);
  assert.match(await dizer('quero abrir um chamado', { acao: 'abrir' }), /Para quem é o chamado/);
  assert.match(await escrever('2', null), /Para qual \*cliente\*/);
  // Sem a IA, "barra" falado não separa: acha a J2A pelo trecho e pergunta o solicitante.
  assert.match(await dizer('jota dois a barra Murillo', new Error('sem crédito')), /solicitante\* na \*J2A EMPRESA\*/);
  assert.match(await escrever('Murillo', new Error('sem crédito')), /^Em qual \*sistema\*/);
  assert.match(await dizer('soft expert', { acao: 'responder', sistema: 'SoftExpert' }), /o que está acontecendo/);
  assert.match(await escrever('O fluxo de aprovação não avança para o gestor', { acao: 'responder', relato: 'O fluxo de aprovação não avança para o gestor' }), /Confira os dados/);
  assert.match(await dizer('pode abrir', { acao: 'confirmar' }), /chamado registrado/i);
  assert.equal(gravado().solicitante.nome, 'Murillo Carvalho');
});
