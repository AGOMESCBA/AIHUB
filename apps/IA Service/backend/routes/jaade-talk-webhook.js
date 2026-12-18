'use strict';

const express = require('express');
const { verificar } = require('../../../IA Talk/backend/lib/assinatura');
const fila = require('../services/jaade-talk-fila');

module.exports = function registrar(app) {
  const bruto = express.raw({ type:'application/json', limit:'256kb', inflate:false });
  app.post('/api/ia-service/jaade/talk/:empresa', (req,res) => {
    res.set('Cache-Control','no-store');
    bruto(req,res,err => {
      if (err || !Buffer.isBuffer(req.body)) return res.sendStatus(err?.status === 413 ? 413 : 400);
      const empresa = Number(req.params.empresa);
      if (!Number.isSafeInteger(empresa) || empresa < 1 || String(empresa)!==req.params.empresa) return res.sendStatus(404);
      try {
        const cfg = fila.configuracao(empresa);
        if (!cfg) return res.sendStatus(404);
        const assinatura = req.get('X-Talk-Assinatura');
        const timestamp = req.get('X-Talk-Timestamp');
        if (!verificar({ segredo:cfg.segredo, corpo:req.body, assinatura, timestamp, toleranciaSeg:300 }).ok) {
          return res.sendStatus(401);
        }
        let ev;
        try { ev = JSON.parse(req.body.toString('utf8')); } catch { return res.sendStatus(400); }
        if (!ev || ev.id !== req.get('X-Talk-Evento-Id')) return res.sendStatus(400);
        const status=fila.receber(cfg,ev,req.body);
        // Tempo real (piloto 1.0): acorda o consumidor logo após o aceite durável. Inerte se a execução
        // não foi iniciada ou se iatalk.jaade.atendimento estiver desligado nesta empresa.
        if (status===202) require('../services/jaade-talk-execucao').acordar(empresa);
        return res.sendStatus(status);
      } catch {
        // Falha transitória: o Talk deve reenviar. Não registrar PII ou segredo.
        return res.sendStatus(503);
      }
    });
  });
};
