'use strict';

// Fase 4 (áudio, D-2) no servidor REAL: Configurações › Transcrição de áudio.
// Garante: nasce desligada; a chave é gravada cifrada e NUNCA volta (nem na resposta, nem na auditoria);
// ligar sem chave é recusado; só quem tem a rotina de configurações acessa; empresa B não vê a da A.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { criarApp } = require('../backend/servidor');
const { executar: primeiroAcesso } = require('../backend/cli/primeiro-acesso');

cifra.definirChaveParaTeste(crypto.randomBytes(32));
const CHAVE = 'gsk_rota_' + 'x'.repeat(24);

let db; let base; let servidor;
test.before(async () => {
  db = abrirBanco({ arquivo: ':memory:' });
  const transportes = { whatsapp: async () => ({ ok: true }), email: async () => ({ ok: true }) };
  servidor = http.createServer(criarApp({ db, log: { error() {} }, transportes, testarEmail: async () => [], chavePublicaHub: () => null }));
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}/app/ia-talk`;
});
test.after(() => new Promise(r => servidor.close(r)));

function navegador() {
  let cookie = '';
  const ir = async (caminho, { metodo = 'GET', corpo } = {}) => {
    const r = await fetch(`${base}${caminho}`, { method: metodo, redirect: 'manual',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: corpo === undefined ? undefined : JSON.stringify(corpo) });
    const sc = r.headers.get('set-cookie');
    if (sc) cookie = sc.startsWith('talk.sid=;') ? '' : sc.split(';')[0];
    const tipo = r.headers.get('content-type') || '';
    return { status: r.status, corpo: tipo.includes('json') ? await r.json() : await r.text(), bruto: '' };
  };
  return { ir };
}
async function entrar(dados) {
  const nav = navegador();
  const { link } = primeiroAcesso({ db, ...dados });
  assert.equal((await nav.ir(link.slice(link.indexOf('/api/publico')))).status, 302);
  return nav;
}

test('rotas /transcricao: nasce desligada, chave cifrada nunca volta, ligar exige chave, auditoria sem a chave', async () => {
  const a = await entrar({ nome: 'Ana Admin', telefone: '5565999990001', empresa: 'J2A Consultoria', apelido: 'j2a' });
  const inicial = await a.ir('/api/admin/transcricao');
  assert.equal(inicial.status, 200);
  assert.deepEqual(inicial.corpo, { ativa: false, ordem: ['groq', 'openai', 'gemini'], idioma: 'pt', chaves: { groq: false, openai: false, gemini: false }, atualizado_em: null });

  const semChave = await a.ir('/api/admin/transcricao', { metodo: 'PUT', corpo: { ativa: true } });
  assert.equal(semChave.status, 400, 'ligar sem nenhuma chave é recusado');

  const invalida = await a.ir('/api/admin/transcricao', { metodo: 'PUT', corpo: { ativa: 'sim' } });
  assert.equal(invalida.status, 400);

  const ligou = await a.ir('/api/admin/transcricao', { metodo: 'PUT', corpo: { ativa: true, ordem: ['openai', 'groq', 'gemini'], chaves: { groq: CHAVE } } });
  assert.equal(ligou.status, 200);
  assert.equal(ligou.corpo.ativa, true);
  assert.deepEqual(ligou.corpo.ordem, ['openai', 'groq', 'gemini']);
  assert.deepEqual(ligou.corpo.chaves, { groq: true, openai: false, gemini: false });
  assert.ok(!JSON.stringify(ligou.corpo).includes(CHAVE), 'a chave não volta na resposta');
  assert.ok(!JSON.stringify((await a.ir('/api/admin/transcricao')).corpo).includes(CHAVE), 'nem no GET');

  const linha = db.prepare('SELECT groq_chave_cifrada AS c FROM transcricao_config').get();
  assert.ok(linha.c && !linha.c.includes(CHAVE), 'gravada cifrada');

  const aud = (await a.ir('/api/admin/auditoria')).corpo.itens.filter(i => /Transcrição de áudio/.test(String(i.resumo)));
  assert.ok(aud.length >= 1, 'alteração auditada');
  assert.ok(aud.every(i => !JSON.stringify(i).includes(CHAVE)), 'auditoria sem a chave');

  // Máscara mantém; null remove; sem chave nenhuma não pode ficar ligada.
  assert.deepEqual((await a.ir('/api/admin/transcricao', { metodo: 'PUT', corpo: { chaves: { groq: '••••••' } } })).corpo.chaves.groq, true);
  assert.equal((await a.ir('/api/admin/transcricao', { metodo: 'PUT', corpo: { chaves: { groq: null } } })).status, 400, 'remover a única chave com ela ligada é recusado');
  const desligou = await a.ir('/api/admin/transcricao', { metodo: 'PUT', corpo: { ativa: false, chaves: { groq: null } } });
  assert.equal(desligou.status, 200);
  assert.deepEqual(desligou.corpo.chaves, { groq: false, openai: false, gemini: false });

  // Isolamento: a empresa B não vê a configuração da A.
  await a.ir('/api/admin/transcricao', { metodo: 'PUT', corpo: { ativa: true, chaves: { openai: CHAVE } } });
  const b = await entrar({ nome: 'Carlos B', telefone: '5565966660001', empresa: 'Empresa B', apelido: 'empresa-b' });
  const cfgB = (await b.ir('/api/admin/transcricao')).corpo;
  assert.equal(cfgB.ativa, false);
  assert.deepEqual(cfgB.chaves, { groq: false, openai: false, gemini: false });

  assert.equal((await navegador().ir('/api/admin/transcricao')).status, 401, 'sem sessão');
});
