'use strict';

// Jaade · 24/12 (teste real, chamado 037579): depois de entregar o número do chamado, a automação
// encerra a conversa (POST /v1/conversas/:id/encerrar). O que a pessoa escrever depois é começo novo:
// nova conversa no Talk e, no número compartilhado, o menu "1/2/3" do IA Command armado.
// Marca de origem: conversaResumo.encerramento = 'automatico' (encerrada por pessoa = 'atendente').
// Banco em memória, sem WhatsApp e sem rede. Dados fictícios.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { novoId, agora } = require('../backend/ids');
const { Atendimento } = require('../backend/atendimento/servico');
const { DespachanteWebhooks } = require('../backend/webhooks/despachante');
const tokensAplicacao = require('../backend/acesso/tokens-aplicacao');
const repo = require('../backend/atendimento/repositorio');
const { criarApp } = require('../backend/servidor');

cifra.definirChaveParaTeste(crypto.randomBytes(32));

const CLIENTES = ['5565988880011', '5565988880012', '5565988880013', '5565988880014'];
let db; let atendimento; let servidor; let base;
const ids = {}; const tk = {};
const chamadasIaCommand = [];
let seq = 0;

const msg = (de, texto) => ({ id_provedor: `false_${de}@c.us_${++seq}`, id_decisao: String(seq), de: { tipo: 'telefone', valor: de },
  tipo: 'texto', texto, nome: `Cliente ${seq}`, em: agora() });
const conversaDe = (tel) => db.prepare(`SELECT cv.* FROM conversas cv JOIN contatos c ON c.id = cv.contato_id WHERE c.telefone = ? ORDER BY cv.aberta_em DESC, cv.rowid DESC LIMIT 1`).get(tel);

async function api(caminho, { metodo = 'GET', corpo, token = tk.app } = {}) {
  const r = await fetch(`${base}/app/ia-talk/api/v1${caminho}`, { method: metodo,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: corpo ? JSON.stringify(corpo) : undefined });
  return { status: r.status, corpo: await r.json().catch(() => null), cab: r.headers };
}
const encerrar = (cv, corpo = {}, token) => api(`/conversas/${cv.id}/encerrar`, { metodo: 'POST', token,
  corpo: { responsavel_versao: cv.responsavel_versao, motivo: 'Chamado 037579 aberto no SoftExpert pela Jaade (JA-00000018).', ...corpo } });

function novaConversa(tel) {
  atendimento.receber(ids.canal, msg(tel, 'Preciso de ajuda'));
  const cv = conversaDe(tel);
  assert.equal(cv.automacao_aplicacao_id, ids.app);
  return cv;
}

test.before(async () => {
  db = abrirBanco({ arquivo: ':memory:' });
  const t = agora();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ids.e1 = novoId('empresa');
  ins("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'J2A', 'j2a', ?, ?)", ids.e1, t, t);
  for (const [k, cod, nome] of [['jaade', 'jaade', 'Jaade'], ['suporte', 'suporte', 'Suporte']]) {
    ids[k] = novoId('setor');
    ins('INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)', ids[k], ids.e1, cod, nome, t, t);
  }
  ids.canal = novoId('canal');
  ins(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em,
      envio_modo, recebimento_modo, numeros_teste, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES (?, ?, 'J2A', '5565900000000', 'wweb', 'conectado', ?, 1, 's1', ?, ?, 'teste', 'todos', ?, 'atendimento', ?, ?)`,
  ids.canal, ids.e1, t, t, t, JSON.stringify(CLIENTES), ids.e1, ids.jaade);
  ids.rafael = novoId('usuario');
  ins('INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?)', ids.rafael, 'Rafael Souza', '5565999990001', t, t);
  ins("INSERT INTO membros (id, empresa_id, usuario_id, papel, situacao, criado_em, atualizado_em) VALUES (?, ?, ?, 'atendente', 'ativo', ?, ?)",
    novoId('membro'), ids.e1, ids.rafael, t, t);
  ins('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)', ids.suporte, ids.rafael);
  const app = (k, nome, escopos) => {
    ids[k] = novoId('aplicacao');
    ins(`INSERT INTO aplicacoes (id, empresa_id, nome, situacao, escopos, webhook_url, webhook_ativo, webhook_segredo_cifrado, criado_em, atualizado_em)
      VALUES (?, ?, ?, 'ativa', ?, 'https://jaade.teste/webhook', 1, ?, ?, ?)`, ids[k], ids.e1, nome, JSON.stringify(escopos), cifra.cifrar('whsec_teste'), t, t);
    tk[k] = tokensAplicacao.gerar(db, { aplicacaoId: ids[k], empresaId: ids.e1 }).token;
  };
  app('app', 'Jaade', ['mensagens:enviar', 'conversas:ler', 'atendimento:transferir']);
  app('outra', 'Outra automação', ['mensagens:enviar', 'conversas:ler']);
  app('semEscopo', 'Só leitura', ['conversas:ler']);
  ins('INSERT INTO aplicacao_canais (aplicacao_id, canal_id) VALUES (?, ?)', ids.app, ids.canal);
  ins('UPDATE setores SET automacao_aplicacao_id = ? WHERE id = ?', ids.app, ids.jaade);
  ins('UPDATE setores SET distribuicao = ? WHERE id = ?', JSON.stringify({ automacao_contatos: CLIENTES }), ids.jaade);

  const webhooks = new DespachanteWebhooks({ db, fetchFn: async () => ({ status: 200 }), log: { error() {} } });
  webhooks.acordar = () => {};
  const iaCommand = {
    encerrado: async (canal, numero, opcoes) => { chamadasIaCommand.push({ canal, numero, opcoes: opcoes || null }); return { canal_encontrado: true, encerrados: 1 }; },
    iniciado: async () => ({ canal_encontrado: true, repassar_ligado: true }),
    decisao: async () => null,
    mensagem: async () => null,
  };
  atendimento = new Atendimento({ db, despachante: { acordar() {} }, webhooksDespachante: webhooks, iaCommand });
  atendimento.esperasSincronizacao = [0];
  servidor = http.createServer(criarApp({ db, log: { error() {} }, atendimento }));
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}`;
});

test.after(() => { servidor?.close(); });

test('encerra a conversa da própria automação: sem pessoa, motivo com o chamado, evento, versão sobe e marca automático', async () => {
  const cv = novaConversa(CLIENTES[0]);
  const r = await encerrar(cv);
  assert.equal(r.status, 200, JSON.stringify(r.corpo));
  assert.equal(r.corpo.resultado, 'encerrada');
  assert.equal(r.corpo.conversa.situacao, 'encerrada');
  assert.equal(r.corpo.conversa.motivo_encerramento, 'Chamado 037579 aberto no SoftExpert pela Jaade (JA-00000018).');
  const depois = conversaDe(CLIENTES[0]);
  assert.equal(depois.situacao, 'encerrada');
  assert.equal(depois.responsavel_id, null);
  assert.equal(depois.automacao_aplicacao_id, null);
  assert.equal(depois.automacao_ultima_aplicacao_id, ids.app);
  assert.equal(depois.responsavel_versao, cv.responsavel_versao + 1);
  const ev = db.prepare("SELECT texto FROM conversa_itens WHERE conversa_id = ? AND categoria = 'evento' ORDER BY rowid DESC LIMIT 1").get(cv.id);
  assert.match(ev.texto, /Jaade encerrou a conversa automaticamente: Chamado 037579/);
  // Marca de origem na lista da Central.
  const resumo = repo.paraConversaResumo(db, db.prepare(`${repo.SELECT_CONVERSA} WHERE cv.id = ?`).get(cv.id));
  assert.equal(resumo.encerramento, 'automatico');
  assert.match(resumo.motivo_encerramento, /Chamado 037579/);
  // Sem a mensagem fixa "O atendimento foi encerrado..." (a Jaade já se despediu).
  const fixa = db.prepare("SELECT COUNT(*) AS n FROM conversa_itens WHERE conversa_id = ? AND texto LIKE 'O atendimento foi encerrado%'").get(cv.id).n;
  assert.equal(fixa, 0);
  // A próxima mensagem da pessoa é começo novo: outra conversa, de novo com a Jaade.
  atendimento.receber(ids.canal, msg(CLIENTES[0], '3'));
  const nova = conversaDe(CLIENTES[0]);
  assert.notEqual(nova.id, cv.id);
  assert.equal(nova.situacao, 'aberta');
});

test('repetição do pedido: 200 ja_encerrada com Idempotent-Replayed; versão antiga em conversa aberta: 409', async () => {
  const cv = novaConversa(CLIENTES[1]);
  assert.equal((await encerrar(cv)).status, 200);
  const de2 = await encerrar(cv);
  assert.equal(de2.status, 200);
  assert.equal(de2.corpo.resultado, 'ja_encerrada');
  assert.equal(de2.cab.get('idempotent-replayed'), 'true');
  const outra = novaConversa(CLIENTES[1]);
  const velha = await encerrar(outra, { responsavel_versao: outra.responsavel_versao + 5 });
  assert.equal(velha.status, 409);
  assert.equal(conversaDe(CLIENTES[1]).situacao, 'aberta');
});

test('conversa assumida por pessoa: 409 e nada muda; encerrada por pessoa fica marcada como atendente', async () => {
  const cv = novaConversa(CLIENTES[2]);
  atendimento.assumir({ empresaId: ids.e1, usuarioId: ids.rafael, veTudo: true, rotinas: [] }, cv.id);
  const r = await encerrar(conversaDe(CLIENTES[2]));
  assert.equal(r.status, 409);
  assert.equal(r.corpo?.detalhe?.motivo || r.corpo?.erro?.detalhe?.motivo || 'responsavel_alterado', 'responsavel_alterado');
  assert.equal(conversaDe(CLIENTES[2]).situacao, 'aberta');
  atendimento.encerrar({ empresaId: ids.e1, usuarioId: ids.rafael, veTudo: true, rotinas: [] }, cv.id, {});
  const resumo = repo.paraConversaResumo(db, db.prepare(`${repo.SELECT_CONVERSA} WHERE cv.id = ?`).get(cv.id));
  assert.equal(resumo.encerramento, 'atendente');
});

test('escopo e dono: sem mensagens:enviar → 403; outra automação → 404; motivo acima de 200 → 400', async () => {
  const cv = novaConversa(CLIENTES[3]);
  assert.equal((await encerrar(cv, {}, tk.semEscopo)).status, 403);
  assert.equal((await encerrar(cv, {}, tk.outra)).status, 404);
  assert.equal((await encerrar(cv, { motivo: 'x'.repeat(201) })).status, 400);
  assert.equal((await encerrar(cv, { responsavel_versao: 'a' })).status, 400);
  assert.equal(conversaDe(CLIENTES[3]).situacao, 'aberta');
});

test('número compartilhado: avisa o IA Command com o menu armado (sem a mensagem fixa)', async () => {
  const cv = conversaDe(CLIENTES[3]);
  db.prepare("UPDATE canais SET uso = 'compartilhado' WHERE id = ?").run(ids.canal);
  try {
    chamadasIaCommand.length = 0;
    const r = await encerrar(cv);
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    await atendimento.sincronizacao;
    assert.deepEqual(chamadasIaCommand, [{ canal: '5565900000000', numero: CLIENTES[3], opcoes: { menu: true } }]);
    const fixa = db.prepare("SELECT COUNT(*) AS n FROM conversa_itens WHERE conversa_id = ? AND texto LIKE 'O atendimento foi encerrado%'").get(cv.id).n;
    assert.equal(fixa, 0);
  } finally {
    db.prepare("UPDATE canais SET uso = 'atendimento' WHERE id = ?").run(ids.canal);
  }
});

test('consultor: fim da abertura emergencial encerra a sessão e devolve o número ao IA Command com o menu', async () => {
  const sessao = `${ids.e1}:${ids.canal}:${ids.rafael}`;
  atendimento._sessoesConsultorChamado = new Map([[sessao, Date.now() + 15 * 60000]]);
  const chamar = (corpo, token = tk.app) => api('/consultores/sessao/encerrar', { metodo: 'POST', token, corpo });
  // Canal de atendimento (não compartilhado): só a sessão acaba.
  let r = await chamar({ canal: ids.canal, consultor: ids.rafael });
  assert.equal(r.status, 200, JSON.stringify(r.corpo));
  assert.deepEqual(r.corpo, { sessao_encerrada: true, ia_command: false });
  assert.equal(atendimento._sessoesConsultorChamado.has(sessao), false);
  // Número compartilhado: o IA Command recebe o encerramento com o menu armado.
  db.prepare("UPDATE canais SET uso = 'compartilhado' WHERE id = ?").run(ids.canal);
  try {
    chamadasIaCommand.length = 0;
    r = await chamar({ canal: ids.canal, consultor: ids.rafael });
    assert.deepEqual(r.corpo, { sessao_encerrada: false, ia_command: true });
    await atendimento.sincronizacao;
    assert.deepEqual(chamadasIaCommand, [{ canal: '5565900000000', numero: '5565999990001', opcoes: { menu: true } }]);
  } finally {
    db.prepare("UPDATE canais SET uso = 'atendimento' WHERE id = ?").run(ids.canal);
  }
  // Consultor de fora, canal não autorizado, sem escopo e corpo incompleto: nada acontece.
  assert.equal((await chamar({ canal: ids.canal, consultor: 'usuario_inexistente' })).status, 404);
  assert.equal((await chamar({ canal: ids.canal, consultor: ids.rafael }, tk.outra)).status, 403);
  assert.equal((await chamar({ canal: ids.canal, consultor: ids.rafael }, tk.semEscopo)).status, 403);
  assert.equal((await chamar({ canal: ids.canal })).status, 400);
});
