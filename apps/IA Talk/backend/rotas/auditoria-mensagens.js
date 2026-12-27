'use strict';

// Auditoria de mensagens (docs/contratos.md §16). J2A Consultoria.
// Rotas de administração, sempre na empresa da sessão (outra empresa = 404 ou lista vazia):
//  - GET  /recebimento/ocorrencias  falhas e lacunas do recebimento (rotina talk-canais);
//  - POST /limpeza/previa           o que seria apagado e o que fica protegido (nada é apagado);
//  - POST /limpeza/:id/executar     apaga a prévia confirmada ({ confirmacao: 'APAGAR' });
//  - GET  /limpeza                  limpezas executadas (quem, quando, quanto).
// Limpeza: só administrador da empresa ou da plataforma (limpeza/index.js), registrada na auditoria.

const express = require('express');
const { erro, middlewareErros } = require('../erros');
const auditoria = require('../repositorios/auditoria');
const { ROTINAS } = require('../acesso/papeis');
const { exigirRotina, exigirSessao, ipDe } = require('../acesso/middleware');
const recebimento = require('../recebimento');
const limpeza = require('../limpeza');
const pendentesDecisao = require('../atendimento/pendentes-decisao');

/** @param {{db:object, atendimento?:object, log?:object}} deps */
function criarRotasAuditoriaMensagens({ db, atendimento = null, log = console }) {
  const r = express.Router();
  const disponivel = (_req, _res, next) => (recebimento.ativo(db) ? next() : next(erro('indisponivel', 'Recurso ainda não disponível neste servidor (migração 20 pendente).')));

  r.get('/recebimento/ocorrencias', exigirRotina(ROTINAS.canais), disponivel, (req, res) => {
    const empresaId = req.contexto.exigirEmpresa();
    const canalId = req.query.canal_id ? String(req.query.canal_id) : null;
    if (canalId && !db.prepare(`SELECT 1 FROM canais c WHERE c.id = ? AND (c.empresa_dona_id = ? OR c.atendimento_empresa_id = ?
        OR EXISTS (SELECT 1 FROM canal_empresas ce WHERE ce.canal_id = c.id AND ce.empresa_id = ?))`).get(canalId, empresaId, empresaId, empresaId)) {
      throw erro('nao_encontrado', 'Canal não encontrado.');
    }
    const situacao = ['abertas', 'resolvidas', 'todas'].includes(req.query.situacao) ? req.query.situacao : 'abertas';
    const itens = recebimento.listar(db, empresaId, { canalId, situacao, tipo: req.query.tipo || null, limite: req.query.limite });
    res.set('Cache-Control', 'no-store');
    res.json({ itens, total: itens.length });
  });

  r.post('/limpeza/previa', exigirSessao, disponivel, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.status(201).json(limpeza.previa(db, req.contexto, req.body || {}, { ip: ipDe(req) }));
  });

  r.post('/limpeza/:id/executar', exigirSessao, disponivel, (req, res) => {
    const auditar = (empresaId, resumo, alvoId) => auditoria.registrar(db, req.contexto, { acao: 'limpeza.executada', alvoTipo: 'limpeza', alvoId, resumo, ip: ipDe(req) });
    res.set('Cache-Control', 'no-store');
    res.json(limpeza.executar(db, req.contexto, req.params.id, req.body || {}, { auditar }));
  });

  r.get('/limpeza', exigirSessao, disponivel, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ itens: limpeza.listar(db, req.contexto, { limite: req.query.limite }) });
  });

  // N8 (CENTRAL-V5): grade "Mensagens sem decisão" (rotina talk-canais; exclusão só admin).
  r.get('/recebimento/pendentes-decisao', exigirRotina(ROTINAS.canais), (req, res) => {
    const empresaId = req.contexto.exigirEmpresa();
    const resLista = pendentesDecisao.listar(db, empresaId, {
      canalId: req.query.canal_id || null,
      situacao: req.query.situacao || null,
      de: req.query.de || null,
      ate: req.query.ate || null,
    });
    res.set('Cache-Control', 'no-store');
    res.json(resLista);
  });

  r.post('/recebimento/pendentes-decisao/excluir', exigirSessao, (req, res) => {
    const auditar = (empresaId, resumo, alvoId) => auditoria.registrar(db, req.contexto, {
      acao: 'pendentes_decisao.excluida',
      alvoTipo: 'canal',
      alvoId,
      resumo,
      ip: ipDe(req),
    });
    const resultado = pendentesDecisao.excluir(db, req.contexto, req.body?.itens, { auditar, porReferencia: true });
    res.set('Cache-Control', 'no-store');
    res.json(resultado);
  });

  r.post('/recebimento/pendentes-decisao/tentar-novamente', exigirRotina(ROTINAS.canais), async (req, res, next) => {
    try {
      const resultado = await pendentesDecisao.tentarNovamente(db, req.contexto, req.body?.itens, { atendimento, porReferencia: true });
      res.set('Cache-Control', 'no-store');
      res.json(resultado);
    } catch (e) {
      next(e);
    }
  });

  r.use(middlewareErros(log));
  return r;
}

module.exports = { criarRotasAuditoriaMensagens };
