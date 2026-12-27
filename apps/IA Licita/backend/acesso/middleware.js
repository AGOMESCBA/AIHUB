'use strict';

// J2A Consultoria — Middleware de autenticação e isolamento multiempresa (padrão IAHub / IA Talk).

const { erro } = require('../erros');
const { lerSessaoCookie } = require('./ticket-hub');
const config = require('../config');

/**
 * Mesma sessão vista em outra empresa, com as rotinas do usuário LÁ. Só empresas da lista assinada
 * pelo IAHub no ticket. Lança erro se não puder; nunca devolve a empresa anterior no lugar.
 */
function ctxDaEmpresa(ctx, empresaId) {
  const destino = (Array.isArray(ctx.empresas_disponiveis) ? ctx.empresas_disponiveis : []).find((e) => String(e.id) === String(empresaId));
  if (!destino) throw erro('sem_permissao', 'Você não tem acesso a esta empresa no IA Licita.');
  let rotinas = null; // administrador: sem restrição
  if (ctx.papel !== 'admin') {
    // Sessão antiga sem essa informação: pede nova entrada em vez de levar as permissões da outra empresa.
    if (!Array.isArray(destino.rotinas)) throw erro('sem_permissao', 'Para trocar de empresa, entre novamente no IA Licita pelo card do IAHub.');
    rotinas = destino.rotinas;
  }
  return { ...ctx, empresa_id: String(destino.id), nome_empresa: String(destino.nome || ''), rotinas };
}

/**
 * Empresa da aba: cabeçalho X-Licita-Empresa ou ?empresa_aba= (links de arquivo). Vale só para o
 * pedido e só para empresa da lista assinada; fora dela o pedido é recusado.
 */
function aplicarEmpresaDaAba(req) {
  if (!String(req.originalUrl || '').startsWith(`${config.API_BASE}/`)) return;
  const id = String(req.headers['x-licita-empresa'] || req.query?.empresa_aba || '');
  if (id && id !== req.ctx.empresa_id) req.ctx = ctxDaEmpresa(req.ctx, id);
}

/**
 * Carrega contexto de sessão do cookie assinado `licita.sid` (criado via ticket Ed25519 do IAHub)
 * ou modo dev explícito via IA_LICITA_DEV_AUTH=1. A empresa da aba é conferida na lista assinada.
 */
function carregarSessao(req, _res, next) {
  const cookieCtx = lerSessaoCookie(req.headers.cookie);
  if (cookieCtx && cookieCtx.empresa_id && cookieCtx.usuario_id) {
    req.ctx = cookieCtx;
    try { aplicarEmpresaDaAba(req); } catch (e) { return next(e); }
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

module.exports = { ctxDaEmpresa, carregarSessao, exigirAutenticacao, exigirPapel, exigirRotina };
