'use strict';

// J2A Consultoria · 20/12/2026
// Testa persistência e exposição da origem de abertura do chamado (DYNITSM.TEXTO77: manual, IA-EMAIL, IA-WHATSAPP).

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

process.env.SVC_DATA_CRYPTO_KEY = crypto.randomBytes(32).toString('hex');

const banco = require('../backend/database');
const repo = require('../backend/repositories/jade-pa-repository');
const fontes = require('../backend/repositories/agente-local-repository');

test('jade_pa_execucoes grava e devolve origemCanal (manual, IA-EMAIL, IA-WHATSAPP)', () => {
  banco.inicializarDB(':memory:');
  const fonteId = fontes.criarFonte(1, { connectionKey: 'se', nome: 'SE', sistemaOrigem: 'softexpert', adapter: 'softexpert-sqlserver', ativo: true }).id;

  const idManual = repo.registrarDetectado(1, fonteId, '037501', 'manual');
  const idEmail = repo.registrarDetectado(1, fonteId, '037502', 'IA-EMAIL');
  const idWhats = repo.registrarDetectado(1, fonteId, '037503', 'IA-WHATSAPP');
  const idAntigo = repo.registrarDetectado(1, fonteId, '037504');

  assert.equal(repo.getExecucao(idManual).origemCanal, 'manual');
  assert.equal(repo.getExecucao(idEmail).origemCanal, 'IA-EMAIL');
  assert.equal(repo.getExecucao(idWhats).origemCanal, 'IA-WHATSAPP');
  assert.equal(repo.getExecucao(idAntigo).origemCanal, null);
});

test('base-historica.html exibe coluna Origem na grade, selo no modal de auditoria e ícone de nova aba nas áreas da Jaade', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'base-historica.html'), 'utf8');
  assert.ok(html.includes("title: 'Origem', field: 'origemTexto'"));
  assert.ok(html.includes('function _origemCanalJade(origemCanal)'));
  assert.ok(html.includes("ex.origemCanal === 'IA-WHATSAPP'"));
  // Merge 23/12: nova aba pela versão de 22/12 (abrirAbaJaade, botão .jade-aba-nova por área).
  assert.ok(html.includes('function abrirAbaJaade(vista)') || html.includes('function abrirVistaJaadeEmNovaAba(vista, rotulo)'));
  assert.ok(html.includes("new URLSearchParams(location.search).get('vista')"));
  assert.ok(html.includes('jade-aba-nova'));
});
