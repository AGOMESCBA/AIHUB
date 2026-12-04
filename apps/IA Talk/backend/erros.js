'use strict';

// Formato único de erro do IA Talk (API administrativa, pública e v1):
//   { "erro": { "codigo": "...", "mensagem": "...", "detalhe"?: ..., "campos"?: { campo: mensagem } } }
// "mensagem" é texto para a pessoa ler, em pt-BR. "codigo" é estável e é o
// que o código cliente deve comparar.

const STATUS_POR_CODIGO = Object.freeze({
  requisicao_invalida: 400,
  nao_autenticado: 401,
  sem_permissao: 403,
  nao_encontrado: 404,
  conflito: 409,
  idempotencia_conflito: 409,
  recurso_nao_suportado: 422,
  canal_desconectado: 422,
  envio_desligado: 422,
  canal_nao_autorizado: 403,
  fora_da_janela_24h: 422,
  limite_excedido: 429,
  erro_interno: 500,
  indisponivel: 503,
  // Mensageria (contratos §17).
  token_nao_autorizado: 403,
  fila_cheia: 429,
  lote_recusado: 422,
});

// API v1 (contratos §17.8): o que o sistema de origem deve fazer com cada erro.
//  corrigir      → o pedido tem dado errado; repetir igual não adianta;
//  tentar_depois → situação passageira; pode repetir (mesma Idempotency-Key e mesmo corpo);
//  nao_repetir   → falta permissão ou configuração no IA Talk; precisa de ação de uma pessoa.
const TENTAR_DEPOIS = new Set(['canal_desconectado', 'fila_cheia', 'limite_excedido', 'indisponivel', 'erro_interno', 'falha_download']);
const NAO_REPETIR = new Set(['nao_autenticado', 'sem_permissao', 'canal_nao_autorizado', 'token_nao_autorizado', 'envio_desligado']);
const repetirDe = (codigo) => (TENTAR_DEPOIS.has(codigo) ? 'tentar_depois' : NAO_REPETIR.has(codigo) ? 'nao_repetir' : 'corrigir');

class ErroTalk extends Error {
  constructor(codigo, mensagem, { detalhe, campos, status } = {}) {
    super(mensagem);
    this.name = 'ErroTalk';
    this.codigo = codigo;
    this.status = status || STATUS_POR_CODIGO[codigo] || 500;
    if (detalhe !== undefined) this.detalhe = detalhe;
    if (campos !== undefined) this.campos = campos;
  }
}

function erro(codigo, mensagem, extra) {
  return new ErroTalk(codigo, mensagem, extra);
}

// comRepetir: só na API v1 — acrescenta "repetir" (o que o sistema de origem deve fazer).
function corpoErro(err, { comRepetir = false } = {}) {
  const corpo = { codigo: err.codigo, mensagem: err.message };
  if (err.detalhe !== undefined) corpo.detalhe = err.detalhe;
  if (err.campos !== undefined) corpo.campos = err.campos;
  if (comRepetir) corpo.repetir = err.repetir || repetirDe(err.codigo); // err.repetir: decidido por quem lançou (lote recusado)
  return { erro: corpo };
}

// Último middleware das rotas de API. Erro não previsto vira 500 sem detalhe
// técnico na resposta (o detalhe vai só para o log, sem dado sensível).
// comRepetir(req): true quando a resposta é da API v1 (ver corpoErro).
// formatar(req, corpo): troca a estrutura do erro numa rota que tem a sua (POST /v1/lotes).
function middlewareErros(log = console, { comRepetir = () => false, formatar = (_req, corpo) => corpo } = {}) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, _next) => {
    const opcoes = { comRepetir: comRepetir(req) };
    const responder = (status, e) => res.status(status).json(formatar(req, corpoErro(e, opcoes)));
    if (err instanceof ErroTalk) return responder(err.status, err);
    if (err?.type === 'entity.parse.failed') return responder(400, erro('requisicao_invalida', 'O corpo da requisição não é um JSON válido.'));
    if (err?.type === 'charset.unsupported' || err?.type === 'encoding.unsupported') {
      return responder(415, erro('requisicao_invalida', 'Codificação do corpo não aceita. Envie o JSON em UTF-8 ou declare charset=ISO-8859-1.', { status: 415 }));
    }
    if (err?.type === 'entity.too.large') return responder(413, erro('requisicao_invalida', 'O corpo da requisição passou do tamanho permitido.', { status: 413 }));
    log.error?.(`[IA Talk] Erro não tratado em ${req.method} ${req.path}: ${err?.stack || err}`);
    return responder(500, erro('erro_interno', 'Não foi possível concluir a operação. Tente de novo em instantes.'));
  };
}

module.exports = { ErroTalk, erro, corpoErro, middlewareErros, repetirDe, STATUS_POR_CODIGO };
