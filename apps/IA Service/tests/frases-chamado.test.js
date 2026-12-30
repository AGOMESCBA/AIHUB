'use strict';
// A mesma frase (digitada ou falada) precisa abrir chamado nas três pontas: IA Command decide quem
// atende, IA Talk abre a sessão do consultor e a Jaade começa. Uma ponta que não reconhece trava tudo.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pedidoDeChamado, parecePedidoDeChamado } = require('../../../packages/frases-chamado');
const { textoFalado } = require('../backend/services/jaade-voz');
const { pedeAtendimento } = require('../../IA Command/modules/whatsapp/talk-compartilhado');
const { COMANDO_CONSULTOR } = require('../../IA Talk/backend/atendimento/servico');
const { ehPedidoChamado } = require('../backend/services/jaade-talk-consumidor');

const PUROS = [
  "Quero abrir um novo chamado.",
  "Quero abrir um chamado, por favor.",
  "Oi, eu quero abrir um novo chamado.",
  "Olá, bom dia, quero abrir um chamado.",
  "Preciso abrir um chamado para o Protheus.",
  "Abre um chamado pra mim.",
  "Abrir chamado.",
  "Novo chamado.",
  "Jade, quero abrir um chamado.",
  "Eu gostaria de abrir um chamado.",
  "Boa noite, gostaria de abrir um novo chamado, por favor.",
  "Quero abrir mais um chamado.",
  "Pode abrir um chamado para mim?",
  "Quero registrar um chamado.",
  "Vamos abrir um chamado.",
  "Queria fazer a abertura de um chamado.",
  "Quero abrir um chamado no SoftExpert.",
  "Quero falar com a Jade.",
  "Falar com a Jaade",
  "Chamado.",
  "Quero abrir uma chamada.",
  "Oi Jaade, tudo bem? Preciso abrir um chamado.",
  "Você pode abrir um chamado pra mim, por favor?",
  "Quero que você abra um chamado.",
  "Eu preciso de um novo chamado",
  "Abertura de chamado",
  "quero um chamado",
  "É, quero abrir um chamado.",
  "Bom, é... quero abrir um chamado.",
  "Quero abrir um chamado novo.",
  "Quero abrir um chamado urgente.",
  "Gostaria de estar abrindo um chamado."
];
const COM_ASSUNTO = [
  "Quero abrir um chamado porque a nota fiscal não transmite.",
  "Preciso abrir um chamado para a rotina de compras que está travando",
  "Bom dia, preciso abrir um chamado, meu fonte está com problema"
];
const NAO = [
  "Quantos chamados foram abertos hoje?",
  "Qual o status do meu chamado?",
  "Quero o faturamento de hoje.",
  "Quero abrir o pedido 123.",
  "Listar chamados em aberto.",
  "Não quero abrir chamado.",
  "Quero cancelar o chamado.",
  "Abrir o chamado 037620",
  "Chamados abertos por cliente",
  "Preciso abrir a chamada de estoque do dia",
  "Quero ver meus chamados",
  "Quero abrir a nota 10",
  "Total de chamados do mês",
  "A nota fiscal não transmite",
  "Meu chamado não foi aberto",
  "boa noite",
  "novo"
];

test('pedido de chamado é reconhecido nas três pontas', () => {
  for (const f of PUROS) {
    assert.equal(pedidoDeChamado(f), 'puro', f);
    assert.equal(pedidoDeChamado(textoFalado(f)), 'puro', 'fala: ' + f);
    assert.equal(pedeAtendimento(f), true, 'IA Command: ' + f);
    assert.equal(COMANDO_CONSULTOR.test(f), true, 'IA Talk: ' + f);
    assert.equal(ehPedidoChamado(textoFalado(f)), true, 'Jaade: ' + f);
  }
});

test('pedido já com o assunto vai para a Jaade; para o cliente segue como relato', () => {
  for (const f of COM_ASSUNTO) {
    assert.equal(pedidoDeChamado(f), 'com_assunto', f);
    assert.equal(pedeAtendimento(f), true, 'IA Command: ' + f);
    assert.equal(COMANDO_CONSULTOR.test(f), true, 'IA Talk: ' + f);
    assert.equal(ehPedidoChamado(f), false, f);
  }
});

test('erro de digitação ou de transcrição: IA Command e IA Talk decidem igual', () => {
  for (const f of ['Quero abrir um chamdo', 'abrir chamdao', 'Quero abrir dois chamados', 'jade', 'quero falar com a jaad']) {
    assert.equal(parecePedidoDeChamado(f), true, f);
    assert.equal(pedeAtendimento(f), true, 'IA Command: ' + f);
    assert.equal(COMANDO_CONSULTOR.test(f), true, 'IA Talk: ' + f);
  }
  for (const f of ['Quero cancelar um chamado', 'fechar chamado', 'ver chamado', 'novo chamado do cliente travou', 'preciso da lista de chamados abertos']) assert.equal(COMANDO_CONSULTOR.test(f), false, f);
  assert.equal(pedeAtendimento('Quero cancelar um chamado'), true);
  assert.equal(pedeAtendimento('preciso da lista de chamados abertos'), false);
});

test('parecer 27/12: palavra parecida ou chamado que já existe não abre; cliente e consultor decidem igual', () => {
  for (const f of ['chamar', 'chamada', 'chama o suporte', 'falar do chamado', 'dois chamados']) {
    assert.equal(parecePedidoDeChamado(f), false, f);
    assert.equal(ehPedidoChamado(f), false, f);
  }
  for (const f of ['chamado urgente', 'quero abrir um tiket', 'abrir dois chamados', 'novo chamdo']) {
    assert.equal(parecePedidoDeChamado(f), true, f);
    assert.equal(ehPedidoChamado(f), true, 'cliente: ' + f);
  }
});

test('texto muito longo não trava a regra', () => {
  const inicio = Date.now();
  for (const t of ['quero abrir um chamado '.repeat(5000), 'oi '.repeat(50000), 'preciso de '.repeat(20000)]) parecePedidoDeChamado(t);
  assert.ok(Date.now() - inicio < 1000);
});

test('consultas do ERP e outros assuntos não são pedido de abertura', () => {
  const CONSULTAS = ['Quero ver meus chamados'];
  for (const f of NAO) {
    assert.equal(pedidoDeChamado(f), null, f);
    // Consulta dos próprios chamados vai à Jaade (29/12), mas não é pedido de abertura.
    assert.equal(COMANDO_CONSULTOR.test(f), CONSULTAS.includes(f), 'IA Talk: ' + f);
  }
  for (const f of ['Quantos chamados foram abertos hoje?', 'Qual o status do meu chamado?', 'Quero o faturamento de hoje.', 'Quero abrir o pedido 123.', 'Listar chamados em aberto.', 'Não quero abrir chamado.', 'Total de chamados do mês'])
    assert.equal(pedeAtendimento(f), false, 'IA Command: ' + f);
});

test('pedido com tudo dito numa frase só chega à Jaade; consulta e relato que citam chamado não', () => {
  const { parecePedidoDeChamado: pede } = require('../../../packages/frases-chamado');
  for (const f of ['Oi Jaade, bom dia, abre um chamado aí pra Caieira, o usuário é o Elson, a nota não transmite', 'Preciso de um chamado pra Sementes Maná, a Ana, erro no workflow',
    'chamado pra Julia da Plantivo, não gera o boleto', 'Oi Jade, a nota fiscal não transmite', 'O cliente me ligou, a nota não sai, abre um chamado pra Caieira']) assert.ok(pede(f), f);
  for (const f of ['Quantos chamados foram abertos hoje?', 'me mostra o chamado aberto mais antigo', 'Quero ver o chamado da Caieira', 'Vendas da Jade em dezembro', 'Não preciso de chamado',
    'novo chamado do cliente travou', 'quero o relatório de chamado por cliente', 'Quero abrir o chamado 037620', 'Clientes que mais compraram, abre por filial']) assert.ok(!pede(f), f);
});

test('consulta de chamados: lista com cliente ou período vai à Jaade; assunto do ERP fica no IA Command', () => {
  const { ehConsultaChamado } = require('../../../packages/frases-chamado');
  for (const f of ['meus chamados', 'lista de chamados em aberto da CAIEIRA', 'a relação de chamados em aberto da Caieira', 'me passa os chamados da Caieira',
    'chamados de dezembro', 'chamados encerrados este mês', 'chamados fechados no mês passado', 'tem algum chamado da Aprosoja?', 'listar chamados em aberto da Caieira',
    'quais chamados encerrados da Aprosoja em novembro de 2026?', 'me passa os chamados da Caieira, por favor']) assert.equal(ehConsultaChamado(f), true, f);
  for (const f of ['ticket médio de vendas', 'qual o ticket médio por vendedor em dezembro', 'ticket de abastecimento da frota', 'vendas com ticket acima de 500',
    'protocolo da nota fiscal 1234', 'cadê o protocolo da nota 5566', 'cadê o número da nota 5566', 'notas sem protocolo de autorização', 'fechar chamado', 'encerrar meu chamado',
    'chamados abertos por empresa', 'listar chamados da filial 02', 'listar chamados em aberto', 'preciso da lista de chamados abertos', 'chamado da nota fiscal',
    'os chamados da Caieira não abrem', 'quantos chamados em aberto da CAIEIRA temos']) {
    assert.equal(ehConsultaChamado(f), false, f);
  }
  const inicio = Date.now();
  for (const f of ['chamados ' + 'da a '.repeat(22), 'chamados da ' + 'em 2026 '.repeat(13)]) ehConsultaChamado(f);
  assert.ok(Date.now() - inicio < 200);
});
