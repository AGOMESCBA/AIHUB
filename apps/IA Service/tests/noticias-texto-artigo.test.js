'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { limparTextoArtigo, resumoCartao } = require('../backend/services/noticias-texto-artigo');

// Texto como a coleta grava hoje uma página da Central de Atendimento TOTVS (amostra real de 14/12/2026).
const TOTVS = 'Cloud E-learning Totvs SAC Fly01 --> --> Central de Atendimento TOTVS Cross Segmentos TOTVS Backoffice (Linha Protheus) '
  + 'Customizações (ADVPL) ADVPL - Web Service Central do Cliente CMNET CMNET Reservas e Higs CoreBanking Datasul Financial Services '
  + 'Fluig Fly01 Hotal Full Hotal Special Logix PIMS Protheus RM RMS SARA Sisjuri TAF TSA TSS Virtual Age '
  + 'Não é possível utilizar a chave PUBLIC para retirar a autenticação de rotas de endpoints do APIs REST. '
  + 'Essa configuração foi descontinuada por questões de segurança e conformidade arquitetural da plataforma. '
  + 'Tempo aproximado para leitura: 00:02:00 min Dúvida É possível realizar a requisição de uma API REST sem autenticação '
  + 'utilizando a chave PUBLIC no arquivo Appserver.ini ? Ambiente Cross Segmento - TOTVS Backoffice (Linha Protheus) - ADVPL - Todas as versões.';

test('cartão: remove menu e lista de produtos da Central de Atendimento TOTVS', () => {
  const resumo = resumoCartao(TOTVS, 'Chave Public');
  assert.match(resumo, /^Não é possível utilizar a chave PUBLIC/);
  assert.doesNotMatch(resumo, /Cloud E-learning|Central do Cliente|Virtual Age|Tempo aproximado/);
  assert.ok(resumo.length <= 220, `resumo com ${resumo.length} caracteres`);
  assert.match(resumo, /plataforma\.$/, 'termina em frase inteira');
});

test('texto para a IA: sem menu e sem tempo de leitura, artigo preservado', () => {
  const limpo = limparTextoArtigo(TOTVS, '');
  assert.match(limpo, /^Não é possível/);
  assert.doesNotMatch(limpo, /Tempo aproximado/);
  assert.match(limpo, /Appserver\.ini \? Ambiente/);
});

test('notícia sem menu TOTVS fica igual', () => {
  const texto = 'A TOTVS liberou o pacote 12.1.2510 com melhorias no módulo fiscal. Veja os detalhes no link.';
  assert.equal(limparTextoArtigo(texto), texto);
  assert.equal(resumoCartao(texto), texto);
});

test('resumo não corta "Appserver.ini" ou versão como se fosse fim de frase', () => {
  const texto = 'Configure o arquivo Appserver.ini na versão 12.1.2510 para habilitar o recurso novo do REST com segurança reforçada. '
    + 'Depois reinicie o serviço e valide as rotas publicadas no ambiente de homologação antes de liberar em produção para todos.';
  const resumo = resumoCartao(texto);
  assert.doesNotMatch(resumo, /^ini|^2510/);
  assert.ok(resumo.startsWith('Configure o arquivo Appserver.ini na versão 12.1.2510'));
});

test('vazio não quebra', () => {
  assert.equal(resumoCartao(''), '');
  assert.equal(resumoCartao(null), '');
});
