'use strict';

// J2A Consultoria — Middleware de autenticação e isolamento multiempresa (padrão IAHub / IA Talk).

const { erro } = require('../erros');
const { lerSessaoCookie } = require('./ticket-hub');

/**
 * Carrega contexto de sessão do cookie assinado `licita.sid` (criado via ticket Ed25519 do IAHub)
 * ou modo dev explícito via IA_LICITA_DEV_AUTH=1. Nunca aceita empresa_id do corpo ou query string.
 */
function carregarSessao(req, _res, next) {
  const cookieCtx = lerSessaoCookie(req.headers.cookie);
  if (cookieCtx && cookieCtx.empresa_id && cookieCtx.usuario_id) {
    req.ctx = cookieCtx;
    return next();
  }

  if (process.env.IA_LICITA_DEV_AUTH === '1') {
    req.ctx = {
      empresa_id: String(req.headers['x-dev-empresa'] || process.env.IA_LICITA_DEV_EMPRESA || 'emp_local'),
      usuario_id: String(req.headers['x-dev-usuario'] || 'usr_dev'),
      papel: String(req.headers['x-dev-papel'] || 'admin'),
      nome_usuario: 'Desenvolvedor Local',
      nome_empresa: 'Empresa Local (Dev)',
      rotinas: null,
      empresas_disponiveis: [],
    };
  }

  return next();
}

function exigirAutenticacao(req, _res, next) {
  if (!req.ctx || !req.ctx.empresa_id || !req.ctx.usuario_id) {
    return next(erro('nao_autenticado', 'Sessão expirada ou não autenticada. Acesse pelo card do IAHub.'));
  }
  return next();
}

function exigirPapel(...papeisPermitidos) {
  return (req, _res, next) => {
    if (!req.ctx) return next(erro('nao_autenticado', 'Sessão não autenticada.'));
    if (req.ctx.papel === 'admin' || papeisPermitidos.includes(req.ctx.papel)) {
      return next();
    }
    return next(erro('sem_permissao', 'Seu perfil não tem permissão para esta operação.'));
  };
}

function exigirRotina(rotina) {
  return (req, _res, next) => {
    if (!req.ctx) return next(erro('nao_autenticado', 'Sessão não autenticada.'));
    if (req.ctx.papel === 'admin' || req.ctx.rotinas === null) return next();
    if (Array.isArray(req.ctx.rotinas) && req.ctx.rotinas.includes(rotina)) return next();
    return next(erro('sem_permissao', 'Você não possui permissão para esta rotina nesta empresa.'));
  };
}

module.exports = { carregarSessao, exigirAutenticacao, exigirPapel, exigirRotina };
