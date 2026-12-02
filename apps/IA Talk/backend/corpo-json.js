'use strict';

// Corpo JSON da API v1 em outra codificação — J2A Consultoria.
// Sistemas como o SoftExpert trabalham em ISO-8859-1. Sem este tratamento, um corpo declarado
// em ISO-8859-1 era recusado com "erro interno" e um corpo em ISO-8859-1 sem declaração era
// aceito com os acentos trocados por "�" — e o texto corrompido seguia para o WhatsApp.
//  - charset ISO-8859-1/latin1/Windows-1252 declarado: decodifica corretamente (Windows-1252);
//  - sem charset e bytes que não são UTF-8 válido: recusa (400) em vez de enviar texto corrompido.
// Vale só para a API v1; as telas do IA Talk continuam em UTF-8.

const express = require('express');
const { erro } = require('./erros');

const CHARSETS_LATINOS = new Set(['iso-8859-1', 'latin1', 'latin-1', 'iso8859-1', 'windows-1252', 'cp1252']);

const charsetDe = (req) => (/charset\s*=\s*"?([^";\s]+)/i.exec(String(req.headers['content-type'] || ''))?.[1] || '').toLowerCase();
const ehJson = (req) => /^application\/(?:[\w.+-]+\+)?json\b/i.test(String(req.headers['content-type'] || ''));
const naApiV1 = (req, prefixo) => String(req.originalUrl || req.url || '').startsWith(prefixo);

/**
 * Middleware que lê o corpo JSON declarado em codificação latina, antes do express.json
 * (que só aceita UTF-8). Marca req._body, então o express.json não lê de novo.
 * @param {{prefixo:string, limite:string}} opcoes prefixo da API v1 e limite do corpo
 */
function jsonLatino({ prefixo, limite }) {
  const bruto = express.raw({ type: (req) => naApiV1(req, prefixo) && ehJson(req) && CHARSETS_LATINOS.has(charsetDe(req)), limit: limite });
  return (req, res, next) => bruto(req, res, (err) => {
    if (err) return next(err);
    if (!Buffer.isBuffer(req.body)) return next();
    try {
      const texto = new TextDecoder('windows-1252').decode(req.body);
      req.body = texto.trim() ? JSON.parse(texto) : {};
      return next();
    } catch (_) {
      return next(erro('requisicao_invalida', 'O corpo da requisição não é um JSON válido.'));
    }
  });
}

/**
 * verify do express.json: na API v1, sem charset declarado, recusa bytes que não são UTF-8.
 * @returns {(req, res, buf:Buffer) => void}
 */
function exigirUtf8({ prefixo }) {
  const decodificador = new TextDecoder('utf-8', { fatal: true });
  return (req, _res, buf) => {
    if (!naApiV1(req, prefixo) || charsetDe(req)) return;
    try { decodificador.decode(buf); } catch (_) {
      throw erro('requisicao_invalida', 'O corpo não está em UTF-8. Envie em UTF-8 ou declare "Content-Type: application/json; charset=ISO-8859-1".', { status: 400 });
    }
  };
}

module.exports = { jsonLatino, exigirUtf8, CHARSETS_LATINOS };
