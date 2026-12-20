'use strict';

// J2A Consultoria — Parte A (GET /v1/setores, transferência elegível), Parte B (automação do setor
// só por administrador, auditoria sem telefones, desligar devolve conversas) e tela setores.html.
// Banco em memória, dados fictícios, sem rede real.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { novoId, agora } = require('../backend/ids');
const { Atendimento } = require('../backend/atendimento/servico');
const { DespachanteWebhooks } = require('../backend/webhooks/despachante');
const { Despachante } = require('../backend/mensagens/despachante');
const tokensAplicacao = require('../backend/acesso/tokens-aplicacao');
const sessoes = require('../backend/acesso/sessoes');
const { criarApp } = require('../backend/servidor');

cifra.definirChaveParaTeste(crypto.randomBytes(32));

const CLIENTE = '5565900000001';
const CONSULTOR = '5565900000002';
let db; let atendimento; let webhooks; let despachante; let servidor; let base;
const ids = {}; const tk = {}; const cookieSessao = {};

async function v1(caminho, { metodo = 'GET', corpo, token = tk.jaade, chave } = {}) {
  const r = await fetch(`${base}/app/ia-talk/api/v1${caminho}`, {
    method: metodo,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(chave ? { 'Idempotency-Key': chave } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  return { status: r.status, corpo: await r.json().catch(() => null) };
}

async function adminApi(caminho, { metodo = 'GET', corpo, cookie = cookieSessao.admin } = {}) {
  const r = await fetch(`${base}/app/ia-talk/api/admin${caminho}`, {
    method: metodo,
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  return { status: r.status, corpo: await r.json().catch(() => null) };
}

test.before(async () => {
  db = abrirBanco({ arquivo: ':memory:' });
  const t = agora();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ids.e1 = novoId('empresa'); ids.e2 = novoId('empresa');
  ins("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'J2A', 'j2a', ?, ?)", ids.e1, t, t);
  ins("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'Outra', 'outra', ?, ?)", ids.e2, t, t);

  ids.jaade = novoId('setor'); ids.pro = novoId('setor'); ids.se = novoId('setor');
  ids.semMenu = novoId('setor'); ids.semMembro = novoId('setor'); ids.inativo = novoId('setor'); ids.e2Setor = novoId('setor');
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, situacao, criado_em, atualizado_em) VALUES (?, ?, 'jaade', 'Atendimento Jaade', 'ativo', ?, ?)", ids.jaade, ids.e1, t, t);
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, situacao, menu, criado_em, atualizado_em) VALUES (?, ?, 'protheus', 'Suporte Protheus', 'ativo', ?, ?, ?)",
    ids.pro, ids.e1, JSON.stringify({ aparece: true, ordem: 2, texto: 'Protheus' }), t, t);
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, situacao, menu, criado_em, atualizado_em) VALUES (?, ?, 'softexpert', 'Suporte SoftExpert', 'ativo', ?, ?, ?)",
    ids.se, ids.e1, JSON.stringify({ aparece: true, ordem: 1, texto: '' }), t, t);
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, situacao, menu, criado_em, atualizado_em) VALUES (?, ?, 'sem-menu', 'Interno', 'ativo', ?, ?, ?)",
    ids.semMenu, ids.e1, JSON.stringify({ aparece: false, ordem: 3 }), t, t);
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, situacao, menu, criado_em, atualizado_em) VALUES (?, ?, 'vazio', 'Sem Membros', 'ativo', ?, ?, ?)",
    ids.semMembro, ids.e1, JSON.stringify({ aparece: true, ordem: 4 }), t, t);
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, situacao, menu, criado_em, atualizado_em) VALUES (?, ?, 'antigo', 'Antigo', 'inativo', ?, ?, ?)",
    ids.inativo, ids.e1, JSON.stringify({ aparece: true, ordem: 5 }), t, t);
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, situacao, menu, criado_em, atualizado_em) VALUES (?, ?, 'fin-e2', 'Financeiro E2', 'ativo', ?, ?, ?)",
    ids.e2Setor, ids.e2, JSON.stringify({ aparece: true, ordem: 1 }), t, t);

  ids.canal = novoId('canal');
  ins("INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, modo_teste, numeros_teste, sessao_id, uso, criado_em, atualizado_em) VALUES (?, ?, 'Canal J2A', '5565900009999', 'wweb', 'conectado', ?, 1, 0, '[]', 'ses_j11', 'atendimento', ?, ?)",
    ids.canal, ids.e1, t, t, t);
  ins('INSERT INTO canal_empresas (canal_id, empresa_id, padrao) VALUES (?, ?, 1)', ids.canal, ids.e1);
  ins('UPDATE canais SET setor_padrao_id = ?, atendimento_empresa_id = ? WHERE id = ?', ids.jaade, ids.e1, ids.canal);

  ids.app = novoId('aplicacao');
  ins("INSERT INTO aplicacoes (id, empresa_id, nome, situacao, escopos, webhook_url, webhook_ativo, webhook_segredo_cifrado, criado_em, atualizado_em) VALUES (?, ?, 'Jaade', 'ativa', ?, 'https://jaade.local/wh', 1, ?, ?, ?)",
    ids.app, ids.e1, JSON.stringify(['atendimento:transferir', 'atendimento:responder']), cifra.cifrar('segredo_j11'), t, t);
  ins('INSERT INTO aplicacao_canais (aplicacao_id, canal_id) VALUES (?, ?)', ids.app, ids.canal);
  tk.jaade = tokensAplicacao.gerar(db, { aplicacaoId: ids.app, empresaId: ids.e1 }).token;

  ins('UPDATE setores SET automacao_aplicacao_id = ?, distribuicao = ? WHERE id = ?',
    ids.app, JSON.stringify({ automacao_contatos: [CLIENTE], automacao_contingencia_min: 10 }), ids.jaade);

  ids.admin = novoId('usuario'); ids.superv = novoId('usuario'); ids.atd = novoId('usuario'); ids.uE2 = novoId('usuario');
  ins("INSERT INTO usuarios (id, nome, telefone, situacao, administrador_plataforma, criado_em, atualizado_em) VALUES (?, 'Admin J2A', '5565900000010', 'ativo', 0, ?, ?)", ids.admin, t, t);
  ins("INSERT INTO membros (id, empresa_id, usuario_id, papel, situacao, criado_em, atualizado_em) VALUES (?, ?, ?, 'admin_empresa', 'ativo', ?, ?)", novoId('membro'), ids.e1, ids.admin, t, t);
  ins("INSERT INTO usuarios (id, nome, telefone, situacao, administrador_plataforma, criado_em, atualizado_em) VALUES (?, 'Supervisor J2A', ?, 'ativo', 0, ?, ?)", ids.superv, CONSULTOR, t, t);
  ins("INSERT INTO membros (id, empresa_id, usuario_id, papel, situacao, criado_em, atualizado_em) VALUES (?, ?, ?, 'supervisor', 'ativo', ?, ?)", novoId('membro'), ids.e1, ids.superv, t, t);
  ins("INSERT INTO usuarios (id, nome, telefone, situacao, administrador_plataforma, criado_em, atualizado_em) VALUES (?, 'Atendente E2', '5565900000020', 'ativo', 0, ?, ?)", ids.uE2, t, t);
  ins("INSERT INTO membros (id, empresa_id, usuario_id, papel, situacao, criado_em, atualizado_em) VALUES (?, ?, ?, 'atendente', 'ativo', ?, ?)", novoId('membro'), ids.e2, ids.uE2, t, t);

  for (const s of [ids.pro, ids.se, ids.semMenu, ids.inativo]) ins('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)', s, ids.superv);
  ins('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)', ids.e2Setor, ids.uE2);

  cookieSessao.admin = `${sessoes.COOKIE}=${sessoes.criar(db, { usuarioId: ids.admin, empresaId: ids.e1, origem: 'hub' })}`;
  cookieSessao.superv = `${sessoes.COOKIE}=${sessoes.criar(db, { usuarioId: ids.superv, empresaId: ids.e1, origem: 'hub' })}`;

  webhooks = new DespachanteWebhooks({ db, fetchFn: async () => ({ status: 202 }), log: { error() {} } });
  webhooks.acordar = () => {};
  despachante = new Despachante({ db, supervisor: { filhos: new Map([[ids.canal, {}]]), enviar: async () => ({ ok: true }) }, intervaloMinimoMs: 0, variacaoMs: 0, esperas: [10] });
  atendimento = new Atendimento({ db, despachante: { acordar() {} }, webhooksDespachante: webhooks });
  servidor = http.createServer(criarApp({ db, log: { error() {} }, atendimento }));
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}`;
});

test.after(async () => { if (servidor) await new Promise(r => servidor.close(r)); });

test('GET /v1/setores devolve apenas setores ativos, no menu, com membro ativo, sem automação e da própria empresa', async () => {
  const r = await v1('/setores');
  assert.equal(r.status, 200);
  assert.deepEqual(r.corpo.itens, [
    { codigo: 'softexpert', texto: 'Suporte SoftExpert', ordem: 1 },
    { codigo: 'protheus', texto: 'Protheus', ordem: 2 },
  ]);
  const json = JSON.stringify(r.corpo);
  assert.ok(!json.includes(CONSULTOR) && !json.includes(CLIENTE) && !json.includes('Financeiro E2'));
});

test('POST /v1/conversas/:id/transferir recusa setor sem membro ativo, com automação, inativo ou de outra empresa', async () => {
  atendimento.receber(ids.canal, {
    id_provedor: 'm_1', id_decisao: '1', de: { tipo: 'telefone', valor: CLIENTE }, tipo: 'texto', texto: 'Olá', nome: 'Cli', em: agora(),
  });
  const cv = db.prepare('SELECT * FROM conversas ORDER BY aberta_em DESC LIMIT 1').get();
  for (const setor of ['vazio', 'jaade', 'antigo', 'fin-e2']) {
    const r = await v1(`/conversas/${cv.id}/transferir`, {
      metodo: 'POST', chave: `k-${setor}`,
      corpo: { setor, motivo: 'teste', responsavel_versao: cv.responsavel_versao },
    });
    assert.equal(r.status, 400, `setor ${setor} deve ser recusado`);
  }
  db.prepare("UPDATE conversas SET situacao = 'encerrada' WHERE id = ?").run(cv.id);
});

test('Parte B: automação do setor só para admin; PUT /setores recusa automacao_contatos; auditoria sem telefones; desligar devolve fila', async () => {
  assert.equal((await adminApi(`/setores/${ids.jaade}/automacao`, { cookie: cookieSessao.superv })).status, 403);
  assert.equal((await adminApi(`/setores/${ids.jaade}/automacao`, {
    metodo: 'PUT', cookie: cookieSessao.superv, corpo: { aplicacao_id: ids.app, contatos: [CLIENTE], contingencia_min: 5 },
  })).status, 403);

  const putSetor = await adminApi(`/setores/${ids.jaade}`, {
    metodo: 'PUT', corpo: { versao: 1, distribuicao: { automacao_contatos: [CLIENTE] } },
  });
  assert.equal(putSetor.status, 400);

  atendimento.receber(ids.canal, {
    id_provedor: 'm_2', id_decisao: '2', de: { tipo: 'telefone', valor: CLIENTE }, tipo: 'texto', texto: 'Preciso de suporte', nome: 'Cli', em: agora(),
  });
  const cv = db.prepare('SELECT * FROM conversas ORDER BY aberta_em DESC LIMIT 1').get();
  assert.equal(cv.automacao_aplicacao_id, ids.app);

  const desligar = await adminApi(`/setores/${ids.jaade}/automacao`, {
    metodo: 'PUT', corpo: { aplicacao_id: null, contatos: [CLIENTE], contingencia_min: 5 },
  });
  assert.equal(desligar.status, 200);
  assert.equal(desligar.corpo.desligou, true);
  assert.equal(desligar.corpo.devolvidas, 1);

  const cvDepois = db.prepare('SELECT automacao_aplicacao_id, responsavel_id FROM conversas WHERE id = ?').get(cv.id);
  assert.deepEqual([cvDepois.automacao_aplicacao_id, cvDepois.responsavel_id], [null, null]);

  const aud = db.prepare("SELECT resumo FROM auditoria WHERE acao = 'setor.automacao_alterada' ORDER BY em DESC LIMIT 1").get();
  assert.ok(aud && !aud.resumo.includes(CLIENTE), 'auditoria não grava telefones');
  assert.ok(aud.resumo.includes('contatos: 1'), 'auditoria registra apenas quantidade');
});

test('Tela setores.html possui os 5 grupos recolhíveis, resumos e abertura automática de grupo com erro', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'setores.html'), 'utf8');
  for (const id of ['grupo-dados', 'grupo-horario', 'grupo-entrada', 'grupo-acompanhamento', 'grupo-pesquisa']) {
    assert.ok(html.includes(`id="${id}"`), `falta ${id}`);
  }
  assert.ok(html.includes('id="secao-automacao"'));
  assert.ok(html.includes('id="s-auto-modo-todos"') && html.includes('disabled'));
  assert.ok(html.includes('destacarErrosSecoes') && html.includes('abrirGrupoSetor(gId, true)'));
  assert.ok(html.includes('atualizarResumosSetor'));
});

test('selo Pronta confere a autorização nos canais por onde o setor recebe conversa', async () => {
  const info = async (setor) => (await adminApi(`/setores/${setor}/automacao`)).corpo.aplicacoes.find(a => a.id === ids.app);
  // Setor padrão do canal autorizado: pronta.
  assert.equal((await info(ids.jaade)).pronta, true);
  // Outro canal de atendimento da empresa, sem autorização da aplicação.
  const c2 = novoId('canal'); const t = agora();
  db.prepare("INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, modo_teste, numeros_teste, sessao_id, uso, criado_em, atualizado_em) VALUES (?, ?, 'Canal Dois', '5565900008888', 'wweb', 'conectado', ?, 1, 0, '[]', 'ses_j11b', 'atendimento', ?, ?)").run(c2, ids.e1, t, t, t);
  db.prepare('INSERT INTO canal_empresas (canal_id, empresa_id, padrao) VALUES (?, ?, 0)').run(c2, ids.e1);
  try {
    assert.equal((await info(ids.jaade)).pronta, true, 'o setor só é padrão do canal autorizado');
    db.prepare('UPDATE canais SET setor_padrao_id = ? WHERE id = ?').run(ids.jaade, c2);
    const a = await info(ids.jaade);
    assert.equal(a.pronta, false);
    assert.ok(a.pendencias.includes('sem autorização no canal Canal Dois'));
  } finally {
    db.prepare('DELETE FROM canal_empresas WHERE canal_id = ?').run(c2);
    db.prepare('DELETE FROM canais WHERE id = ?').run(c2);
  }
});
