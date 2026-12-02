'use strict';

// J2A Consultoria — Padronização de erros HTTP do IA Licita conforme docs/contratos.md.

const STATUS_PADRAO = {
  requisicao_invalida: 400,
  nao_autenticado: 401,
  sem_permissao: 403,
  nao_encontrado: 404,
  conflito: 409,
  recurso_nao_suportado: 422,
  limite_excedido: 429,
  erro_interno: 500,
};

class ErroAplicacao extends Error {
  constructor(codigo, mensagem, { status, campos, detalhe } = {}) {
    super(mensagem);
    this.name = 'ErroAplicacao';
    this.codigo = codigo || 'erro_interno';
    this.status = status || STATUS_PADRAO[this.codigo] || 500;
    if (campos) this.campos = campos;
    if (detalhe) this.detalhe = detalhe;
  }
}

function erro(codigo, mensagem, opcoes) {
  return new ErroAplicacao(codigo, mensagem, opcoes);
}

function middlewareErros(err, _req, res, _next) {
  if (err instanceof ErroAplicacao) {
    const corpo = { erro: { codigo: err.codigo, mensagem: err.message } };
    if (err.campos) corpo.erro.campos = err.campos;
    if (err.detalhe) corpo.erro.detalhe = err.detalhe;
    return res.status(err.status).json(corpo);
  }
  console.error('[IA Licita] Erro inesperado:', err && err.message ? err.message : err);
  return res.status(500).json({
    erro: {
      codigo: 'erro_interno',
      mensagem: 'Ocorreu uma falha interna ao processar a solicitação.',
    },
  });
}

module.exports = { ErroAplicacao, erro, middlewareErros };
