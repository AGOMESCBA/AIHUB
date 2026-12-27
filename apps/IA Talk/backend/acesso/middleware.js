'use strict';

// Controle de acesso das rotas administrativas: a sessão vira um Contexto
// (repositorios/base.js), e cada rota declara a rotina que exige.

const sessoes = require('./sessoes');
const { rotinasDaSessao } = require('./papeis');
const { erro, corpoErro } = require('../erros');
const config = require('../config');

const CABECALHO_EMPRESA = 'x-talk-empresa'; // empresa da aba (telas); sem ele vale a do cabeçalho
const SEM_ACESSO = 'Você não tem acesso à empresa escolhida nesta aba. Escolha outra empresa.';

function carregarSessao(db) {
  return (req, res, next) => {
    const token = sessoes.lerCookie(req);
    let s = token ? sessoes.validar(db, token) : null;
    const daAba = String(req.headers[CABECALHO_EMPRESA] || '');
    if (s && daAba && req.path.startsWith(`${config.API_ADMIN}/`)) {
      s = sessoes.paraEmpresa(db, s, daAba);
      if (!s) return res.status(403).json(corpoErro(erro('sem_permissao', SEM_ACESSO)));
    }
    if (s) {
      req.sessao = s;
      req.contexto = sessoes.contextoDaSessao(s);
      req.rotinas = rotinasDaSessao(s);
    }
    next();
  };
}

function exigirSessao(req, _res, next) {
  if (!req.sessao) return next(erro('nao_autenticado', 'Sua sessão terminou. Entre de novo pelo link da sua empresa.'));
  next();
}

function exigirRotina(rotina) {
  return (req, _res, next) => {
    if (!req.sessao) return next(erro('nao_autenticado', 'Sua sessão terminou. Entre de novo pelo link da sua empresa.'));
    if (!req.rotinas.includes(rotina)) return next(erro('sem_permissao', 'Você não tem permissão para esta rotina. Fale com o administrador da empresa.'));
    next();
  };
}

function exigirPlataforma(req, _res, next) {
  if (!req.sessao) return next(erro('nao_autenticado', 'Sua sessão terminou. Entre de novo pelo link da sua empresa.'));
  if (!req.contexto.plataforma) return next(erro('sem_permissao', 'Só a administração da plataforma pode fazer isto.'));
  next();
}

// O IIS (ARR) pode repassar o IP com a porta ("10.0.0.5:25614" ou "[::1]:25614").
// A porta muda a cada conexão: sem tirá-la, os limites por IP nunca somam.
function normalizarIp(valor) {
  const v = String(valor || '').trim().replace(/^::ffff:/, '');
  const m = v.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/) || v.match(/^\[([^\]]+)\]:\d+$/);
  return (m ? m[1] : v).replace(/^::ffff:/, '') || null;
}

// Endereço do cliente para auditoria e limites (proxy na mesma máquina = trust proxy loopback).
function ipDe(req) {
  return normalizarIp(req.ip || req.socket?.remoteAddress);
}

module.exports = { carregarSessao, exigirSessao, exigirRotina, exigirPlataforma, ipDe, normalizarIp };
