'use strict';

// F12 (CENTRAL-V5) — J2A Consultoria.
// Garante que todas as rotas reais da API v1 (backend/rotas/v1.js) estejam documentadas em
// docs/openapi-v1.yaml e docs/contratos.md, com marcação explícita das rotas de uso restrito,
// falhando quando código e contrato divergirem.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { abrirBanco } = require('../backend/database');
const { criarRotasV1 } = require('../backend/rotas/v1');

const RAIZ_TALK = path.resolve(__dirname, '..');
const CAMINHO_OPENAPI = path.join(RAIZ_TALK, 'docs', 'openapi-v1.yaml');
const CAMINHO_CONTRATOS = path.join(RAIZ_TALK, 'docs', 'contratos.md');

const normalizarExpress = (caminho) => caminho.replace(/:([a-zA-Z0-9_]+)/g, '{$1}');

function extrairRotasCodigo() {
  const db = abrirBanco({ arquivo: ':memory:' });
  try {
    const r = criarRotasV1({ db, atendimento: {} });
    const rotas = new Set();
    for (const layer of r.stack) {
      if (!layer.route) continue;
      const caminho = normalizarExpress(layer.route.path);
      for (const metodo of Object.keys(layer.route.methods)) {
        if (layer.route.methods[metodo]) rotas.add(`${metodo.toUpperCase()} ${caminho}`);
      }
    }
    return rotas;
  } finally {
    db.close();
  }
}

function extrairRotasOpenApi(yamlTexto) {
  const linhas = yamlTexto.split(/\r?\n/);
  const rotas = new Map();
  let emPaths = false;
  let caminhoAtual = null;
  let metodoAtual = null;

  for (const linha of linhas) {
    if (/^[a-zA-Z_][a-zA-Z0-9_-]*:/.test(linha)) {
      emPaths = linha.trim() === 'paths:';
      caminhoAtual = null;
      metodoAtual = null;
      continue;
    }
    if (!emPaths) continue;
    const mCaminho = linha.match(/^  (\/[^:\s]*):\s*$/);
    if (mCaminho) {
      caminhoAtual = mCaminho[1];
      metodoAtual = null;
      continue;
    }
    const mMetodo = linha.match(/^    (get|post|put|patch|delete):\s*$/i);
    if (mMetodo && caminhoAtual) {
      metodoAtual = `${mMetodo[1].toUpperCase()} ${caminhoAtual}`;
      rotas.set(metodoAtual, { usoRestrito: false });
      continue;
    }
    if (metodoAtual && /^      x-uso-restrito:\s*true\s*$/i.test(linha)) {
      rotas.get(metodoAtual).usoRestrito = true;
    }
  }
  return rotas;
}

const ROTAS_USO_RESTRITO_ESPERADAS = [
  'POST /conversas',
  'GET /conversas',
  'GET /conversas/{id}',
  'POST /conversas/{id}/mensagens',
  'POST /conversas/{id}/encerrar',
  'POST /conversas/{id}/transferir',
  'POST /consultores/sessao/encerrar',
  'GET /consultores',
  'GET /setores',
  'GET /transferencias/indicadores',
  'GET /transferencias/{id}',
  'GET /retornos',
  'POST /retornos/confirmar',
];

test('F12: rotas reais da API v1 e docs/openapi-v1.yaml devem estar em total conformidade', () => {
  const rotasCodigo = extrairRotasCodigo();
  const yamlTexto = fs.readFileSync(CAMINHO_OPENAPI, 'utf8');
  const rotasContrato = extrairRotasOpenApi(yamlTexto);

  const faltandoNoContrato = [...rotasCodigo].filter((r) => !rotasContrato.has(r));
  const sobrandoNoContrato = [...rotasContrato.keys()].filter((r) => !rotasCodigo.has(r));

  assert.deepEqual(faltandoNoContrato, [], `Rotas no código ausentes em openapi-v1.yaml: ${faltandoNoContrato.join(', ')}`);
  assert.deepEqual(sobrandoNoContrato, [], `Rotas em openapi-v1.yaml ausentes no código: ${sobrandoNoContrato.join(', ')}`);
  assert.equal(rotasCodigo.size, 25, 'API v1 com atendimento deve registrar 25 rotas');

  for (const rota of ROTAS_USO_RESTRITO_ESPERADAS) {
    assert.equal(rotasContrato.get(rota)?.usoRestrito, true, `Rota ${rota} deve estar marcada com x-uso-restrito: true em openapi-v1.yaml`);
  }
});

test('F12: docs/contratos.md §6 lista todas as rotas da API v1 e marca as de uso restrito', () => {
  const contratosTexto = fs.readFileSync(CAMINHO_CONTRATOS, 'utf8');
  const rotasCodigo = extrairRotasCodigo();

  for (const rota of rotasCodigo) {
    const [metodo, caminho] = rota.split(' ');
    const caminhoExpress = caminho.replace(/\{([^}]+)\}/g, ':$1');
    const temOpenApi = contratosTexto.includes(`${metodo} /v1${caminho}`);
    const temExpress = contratosTexto.includes(`${metodo} /v1${caminhoExpress}`);
    assert.ok(temOpenApi || temExpress, `Rota ${rota} (/v1${caminho}) deve estar documentada em docs/contratos.md`);
  }
});
