'use strict';

// Jaade · frente Claude — J2A Consultoria.
// J4 (F06.1): consulta de consultores e pedido de atendimento humano pela automação (API v1, escopo
// atendimento:transferir), notificação individual ao consultor e contingência pela fila do setor.
// Banco em memória, sem WhatsApp e sem rede (fetch e canal falsos). Dados fictícios.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { novoId, agora } = require('../backend/ids');
const { Atendimento } = require('../backend/atendimento/servico');
const { DespachanteWebhooks } = require('../backend/webhooks/despachante');
const { Despachante } = require('../backend/mensagens/despachante');
const tokensAplicacao = require('../backend/acesso/tokens-aplicacao');
const { criarApp } = require('../backend/servidor');

cifra.definirChaveParaTeste(crypto.randomBytes(32));

const CONSULTOR = '5565999990001';
const CLIENTES = ['5565988880011', '5565988880012', '5565988880013', '5565988880014', '5565988880015', '5565988880016', '5565988880017'];
const t0 = agora();

let db; let atendimento; let webhooks; let despachante; let servidor; let base;
const ids = {}; const tk = {};
const envios = [];
let seq = 0;

const msg = (de, texto) => ({ id_provedor: `false_${de}@c.us_${++seq}`, id_decisao: String(seq), de: { tipo: 'telefone', valor: de },
  tipo: 'texto', texto, nome: `Cliente ${seq}`, em: agora() });
const conversaDe = (tel) => db.prepare(`SELECT cv.* FROM conversas cv JOIN contatos c ON c.id = cv.contato_id WHERE c.telefone = ? ORDER BY cv.aberta_em DESC LIMIT 1`).get(tel);
const acesso = () => ({ empresaId: ids.e1, usuarioId: ids.rafael, veTudo: true, rotinas: [] });
const paraConsultor = () => db.prepare('SELECT * FROM mensagens WHERE destino = ? ORDER BY criada_em, rowid').all(CONSULTOR);
const naLista = (lista) => db.prepare('UPDATE canais SET numeros_teste = ? WHERE id = ?').run(JSON.stringify(lista), ids.canal);

async function api(caminho, { metodo = 'GET', corpo, token = tk.jaade, chave } = {}) {
  const r = await fetch(`${base}/app/ia-talk/api/v1${caminho}`, { method: metodo,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(chave ? { 'Idempotency-Key': chave } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined });
  return { status: r.status, corpo: await r.json().catch(() => null), cab: r.headers };
}

// Cliente escreve → conversa nova com a Jaade (setor padrão do canal).
function novaConversa(tel) {
  atendimento.receber(ids.canal, msg(tel, 'Preciso de ajuda'));
  const cv = conversaDe(tel);
  assert.equal(cv.automacao_aplicacao_id, ids.app);
  return cv;
}
// Cada pedido leva uma Idempotency-Key nova, salvo quando o teste repete a mesma de propósito.
const novaChave = () => `trf-${crypto.randomBytes(6).toString('hex')}`;
const transferir = (cv, corpo, token, chave = novaChave()) => api(`/conversas/${cv.id}/transferir`, { metodo: 'POST', token, chave,
  corpo: { setor: 'suporte', motivo: 'Cliente pediu um consultor', responsavel_versao: cv.responsavel_versao, ...corpo } });

test.before(async () => {
  db = abrirBanco({ arquivo: ':memory:' });
  const t = t0;
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ids.e1 = novoId('empresa'); ids.e2 = novoId('empresa');
  ins("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'J2A', 'j2a', ?, ?)", ids.e1, t, t);
  ins("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'Outra', 'outra', ?, ?)", ids.e2, t, t);
  for (const [k, emp, cod, nome] of [['jaade', 'e1', 'jaade', 'Jaade'], ['suporte', 'e1', 'suporte', 'Suporte'], ['fiscal', 'e1', 'fiscal', 'Fiscal'],
    ['inativo', 'e1', 'antigo', 'Antigo'], ['suporteE2', 'e2', 'suporte', 'Suporte E2']]) {
    ids[k] = novoId('setor');
    ins('INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)', ids[k], ids[emp], cod, nome, t, t);
  }
  ins("UPDATE setores SET situacao = 'inativo' WHERE id = ?", ids.inativo);
  ids.canal = novoId('canal');
  ins(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em,
      envio_modo, recebimento_modo, numeros_teste, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES (?, ?, 'J2A', '5565900000000', 'wweb', 'conectado', ?, 1, 's1', ?, ?, 'teste', 'todos', ?, 'atendimento', ?, ?)`,
  ids.canal, ids.e1, t, t, t, JSON.stringify(CLIENTES), ids.e1, ids.jaade);
  // Pessoas: Rafael (suporte), Carla (fiscal), Davi (suporte, vínculo inativo), Bia (outra empresa), Sem Setor.
  const pessoa = (k, nome, tel, emp, setor, situacaoMembro = 'ativo') => {
    ids[k] = novoId('usuario');
    ins('INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?)', ids[k], nome, tel, t, t);
    ins("INSERT INTO membros (id, empresa_id, usuario_id, papel, situacao, criado_em, atualizado_em) VALUES (?, ?, ?, 'atendente', ?, ?, ?)",
      novoId('membro'), ids[emp], ids[k], situacaoMembro, t, t);
    if (setor) ins('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)', ids[setor], ids[k]);
  };
  pessoa('rafael', 'Rafael Souza', CONSULTOR, 'e1', 'suporte');
  pessoa('carla', 'Carla Lima', '5565999990002', 'e1', 'fiscal');
  pessoa('davi', 'Davi Inativo', '5565999990003', 'e1', 'suporte', 'inativo');
  pessoa('bia', 'Bia Outra', '5565999990004', 'e2', 'suporteE2');
  pessoa('semSetor', 'Sem Setor', '5565999990005', 'e1', null);
  ins('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)', ids.inativo, ids.rafael);
  // Jaade (com o escopo novo), uma aplicação sem ele e uma de outra empresa.
  const app = (k, emp, nome, escopos, webhook) => {
    ids[k] = novoId('aplicacao');
    ins(`INSERT INTO aplicacoes (id, empresa_id, nome, situacao, escopos, webhook_url, webhook_ativo, webhook_segredo_cifrado, criado_em, atualizado_em)
      VALUES (?, ?, ?, 'ativa', ?, ?, ?, ?, ?, ?)`, ids[k], ids[emp], nome, JSON.stringify(escopos),
    webhook ? 'https://jaade.teste/webhook' : null, webhook ? 1 : 0, webhook ? cifra.cifrar('whsec_teste') : null, t, t);
    tk[k] = tokensAplicacao.gerar(db, { aplicacaoId: ids[k], empresaId: ids[emp] }).token;
  };
  app('app', 'e1', 'Jaade', ['mensagens:enviar', 'conversas:ler', 'atendimento:transferir'], true);
  tk.jaade = tk.app;
  app('semEscopo', 'e1', 'Sem escopo', ['mensagens:enviar', 'conversas:ler'], false);
  app('appE2', 'e2', 'Outra', ['atendimento:transferir'], false);
  ins('INSERT INTO aplicacao_canais (aplicacao_id, canal_id) VALUES (?, ?)', ids.app, ids.canal);
  ins('UPDATE setores SET automacao_aplicacao_id = ? WHERE id = ?', ids.app, ids.jaade);
  // Piloto restrito (17/12): a automação só atende contatos da lista do setor; aqui, os clientes sintéticos do teste.
  ins('UPDATE setores SET distribuicao = ? WHERE id = ?', JSON.stringify({ automacao_contatos: Array.from({ length: 49 }, (_, i) => `55659888800${String(i + 1).padStart(2, '0')}`) }), ids.jaade);

  webhooks = new DespachanteWebhooks({ db, fetchFn: async () => ({ status: 200 }), log: { error() {} } });
  webhooks.acordar = () => {};
  const supervisorFalso = { filhos: new Map([[ids.canal, {}]]), enviar: async (_c, env) => { envios.push(env); return { ok: true, id_provedor: `sim_${++seq}` }; } };
  despachante = new Despachante({ db, supervisor: supervisorFalso, intervaloMinimoMs: 0, variacaoMs: 0, esperas: [10] });
  atendimento = new Atendimento({ db, despachante: { acordar() {} }, webhooksDespachante: webhooks });
  servidor = http.createServer(criarApp({ db, log: { error() {} }, atendimento }));
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}`;
});

test.after(() => { servidor?.close(); });

test('sem o escopo atendimento:transferir: 403 na consulta e na transferência', async () => {
  assert.equal((await api('/consultores', { token: tk.semEscopo })).status, 403);
  const cv = novaConversa(CLIENTES[0]);
  assert.equal((await transferir(cv, {}, tk.semEscopo)).status, 403);
  assert.equal(conversaDe(CLIENTES[0]).automacao_aplicacao_id, ids.app, 'nada mudou');
});

test('GET /v1/consultores: só a empresa da aplicação, ativos e com setor, telefone mascarado, disponibilidade desconhecida', async () => {
  const r = await api('/consultores');
  assert.equal(r.status, 200);
  const nomes = r.corpo.itens.map(i => i.nome);
  assert.deepEqual(nomes, ['Carla Lima', 'Rafael Souza']);
  const rafael = r.corpo.itens.find(i => i.id === ids.rafael);
  assert.deepEqual(rafael.setores, [{ codigo: 'suporte', nome: 'Suporte' }], 'setor inativo não aparece');
  assert.equal(rafael.disponibilidade, 'desconhecida');
  assert.match(rafael.telefone, /••••/);
  assert.ok(!JSON.stringify(r.corpo).includes(CONSULTOR), 'nenhum telefone completo');
  assert.deepEqual((await api('/consultores?setor=suporte')).corpo.itens.map(i => i.nome), ['Rafael Souza']);
  assert.deepEqual((await api(`/consultores?setor=${ids.fiscal}`)).corpo.itens.map(i => i.nome), ['Carla Lima']);
  assert.deepEqual((await api('/consultores?nome=RAFA')).corpo.itens.map(i => i.nome), ['Rafael Souza']);
  const fora = await api(`/consultores?setor=${ids.suporteE2}`);
  assert.deepEqual(fora.corpo, { itens: [], setor: null }, 'setor de outra empresa: vazio, sem revelar');
  const e2 = await api('/consultores', { token: tk.appE2 });
  assert.deepEqual(e2.corpo.itens.map(i => i.nome), ['Bia Outra']);
});

const CHAVE_1 = 'trf-primeira-0001';
let corpo1;

test('transferência para setor (sem consultor): fila do setor, automação sai, versão sobe, evento à Jaade', async () => {
  const cv = conversaDe(CLIENTES[0]);
  const r = await transferir(cv, {}, undefined, CHAVE_1);
  corpo1 = r.corpo;
  assert.equal(r.status, 202, JSON.stringify(r.corpo));
  assert.equal(r.corpo.resultado, 'aguardando');
  assert.deepEqual(r.corpo.notificacao, { situacao: 'sem_consultor' });
  assert.equal(r.corpo.transferencia.situacao, 'aguardando');
  assert.equal(r.corpo.transferencia.reservada, false, 'sem prazo configurado: sem reserva');
  assert.equal(r.corpo.transferencia.prazo_em, null);
  assert.equal(r.corpo.responsavel_versao, cv.responsavel_versao + 1);
  assert.equal(r.corpo.conversa.com_esta_aplicacao, false);
  const depois = conversaDe(CLIENTES[0]);
  assert.equal(depois.setor_id, ids.suporte);
  assert.equal(depois.automacao_aplicacao_id, null);
  assert.equal(depois.responsavel_id, null);
  const ev = db.prepare("SELECT corpo FROM webhook_eventos WHERE chave = ?").get(`responsavel:${cv.id}:${cv.responsavel_versao + 1}`);
  const dados = JSON.parse(ev.corpo).dados;
  assert.equal(dados.motivo, 'transferida_pela_automacao');
  assert.deepEqual(dados.responsavel, { tipo: 'fila' });
  const hist = db.prepare("SELECT texto FROM conversa_itens WHERE conversa_id = ? AND categoria = 'evento' ORDER BY rowid DESC LIMIT 1").get(cv.id);
  assert.match(hist.texto, /pediu atendimento humano: setor Suporte. Motivo: Cliente pediu um consultor/);
  assert.ok(atendimento.contadores(acesso()).fila >= 1, 'a fila humana passa a ver a conversa');
});

test('repetição (C1): mesma chave e mesmo pedido = original; mesma chave e outro pedido = conflito', async () => {
  const cv = conversaDe(CLIENTES[0]);
  const versaoOrigem = cv.responsavel_versao - 1;
  const igual = await transferir(cv, { responsavel_versao: versaoOrigem }, undefined, CHAVE_1);
  assert.equal(igual.status, 200);
  assert.equal(igual.cab.get('idempotent-replayed'), 'true');
  assert.equal(igual.corpo.transferencia.id, corpo1.transferencia.id, 'a mesma transferência');
  assert.equal(conversaDe(CLIENTES[0]).responsavel_versao, cv.responsavel_versao, 'nada reexecutado');
  // Caso C1 do Codex: mesma chave e versão, outro consultor e outro motivo → conflito, não repetição.
  const outro = await transferir(cv, { responsavel_versao: versaoOrigem, consultor: ids.rafael, motivo: 'Outro motivo' }, undefined, CHAVE_1);
  assert.equal(outro.status, 409);
  assert.equal(outro.corpo.erro.codigo, 'idempotencia_conflito');
  // Outra chave com a versão antiga: é outro pedido, e a conversa já não está com a Jaade.
  const novo = await transferir(cv, { responsavel_versao: versaoOrigem });
  assert.equal(novo.status, 409);
  assert.equal(novo.corpo.erro.detalhe.motivo, 'responsavel_alterado');
  // Sem chave: 400.
  const sem = await api(`/conversas/${cv.id}/transferir`, { metodo: 'POST', corpo: { setor: 'suporte', motivo: 'x', responsavel_versao: versaoOrigem } });
  assert.equal(sem.status, 400);
  // Depois do aceite, a repetição mostra a situação da transferência original (não a da conversa) e o consultor efetivo.
  atendimento.assumir(acesso(), cv.id);
  const r2 = await transferir(cv, { responsavel_versao: versaoOrigem }, undefined, CHAVE_1);
  assert.equal(r2.corpo.resultado, 'aceita');
  assert.equal(r2.corpo.transferencia.consultor_solicitado, null);
  assert.deepEqual(r2.corpo.transferencia.consultor_efetivo, { id: ids.rafael, nome: 'Rafael Souza' });
  // Autorização conferida antes de reconhecer a repetição.
  db.prepare('DELETE FROM aplicacao_canais WHERE aplicacao_id = ?').run(ids.app);
  const semCanal = await transferir(cv, { responsavel_versao: versaoOrigem }, undefined, CHAVE_1);
  assert.equal(semCanal.status, 403);
  db.prepare('INSERT INTO aplicacao_canais (aplicacao_id, canal_id) VALUES (?, ?)').run(ids.app, ids.canal);
  atendimento.encerrar(acesso(), cv.id, { motivo: 'teste' });
});

test('consultor fora da lista de teste do canal: transfere, aviso não enviado, contingência = fila', async () => {
  naLista(CLIENTES);
  const cv = novaConversa(CLIENTES[1]);
  const r = await transferir(cv, { consultor: ids.rafael });
  assert.equal(r.status, 202);
  assert.deepEqual(r.corpo.consultor, { id: ids.rafael, nome: 'Rafael Souza' });
  assert.deepEqual(r.corpo.notificacao, { situacao: 'nao_enviada', motivo: 'sem_permissao' });
  assert.equal(paraConsultor().length, 0);
  assert.equal(conversaDe(CLIENTES[1]).setor_id, ids.suporte);
  const hist = db.prepare("SELECT texto FROM conversa_itens WHERE conversa_id = ? AND categoria = 'evento' ORDER BY rowid DESC LIMIT 1").get(cv.id);
  assert.match(hist.texto, /Aviso a Rafael Souza não enviado/);
  atendimento.encerrar(acesso(), cv.id, { motivo: 'teste' });
});

test('consultor na lista: UMA notificação individual só com os dados necessários, e ela sai', async () => {
  naLista([...CLIENTES, CONSULTOR]);
  const cv = novaConversa(CLIENTES[2]);
  const r = await transferir(cv, { consultor: ids.rafael, motivo: 'Erro na nota fiscal' });
  assert.equal(r.status, 202);
  assert.equal(r.corpo.notificacao.situacao, 'enfileirada');
  const avisos = paraConsultor();
  assert.equal(avisos.length, 1);
  const m = avisos[0];
  assert.equal(m.origem, 'automatica');
  assert.equal(m.aplicacao_id, ids.app);
  assert.match(m.conteudo, /Cliente: Cliente \d+/);
  assert.match(m.conteudo, new RegExp(`Protocolo: ${cv.protocolo}`));
  assert.match(m.conteudo, /Setor: Suporte/);
  assert.match(m.conteudo, /Motivo: Erro na nota fiscal/);
  assert.ok(!m.conteudo.includes(CLIENTES[2]) && !/https?:\/\//.test(m.conteudo), 'sem telefone do cliente nem link');
  envios.length = 0;
  await despachante._cuidarDoCanal(db.prepare('SELECT * FROM canais WHERE id = ?').get(ids.canal));
  assert.equal(envios.length, 1);
  assert.equal(envios[0].destinatario.valor, CONSULTOR);
  // A resposta do consultor ao aviso não vira conversa de cliente (regra do consultor, J1/J2)
  // e avisa o consultor que mensagens por aqui não abrem chamado/conversa.
  const antes = db.prepare('SELECT COUNT(*) AS n FROM conversas').get().n;
  atendimento.receber(ids.canal, msg(CONSULTOR, 'ok, vou pegar'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM conversas').get().n, antes);
  await despachante._cuidarDoCanal(db.prepare('SELECT * FROM canais WHERE id = ?').get(ids.canal));
  atendimento.encerrar(acesso(), cv.id, { motivo: 'teste' });
});

test('aviso descartado no despacho se alguém assumir antes de sair', async () => {
  const cv = novaConversa(CLIENTES[3]);
  const r = await transferir(cv, { consultor: ids.rafael });
  assert.equal(r.corpo.notificacao.situacao, 'enfileirada');
  atendimento.assumir(acesso(), cv.id);
  envios.length = 0;
  await despachante._cuidarDoCanal(db.prepare('SELECT * FROM canais WHERE id = ?').get(ids.canal));
  assert.equal(envios.length, 0);
  assert.equal(db.prepare('SELECT estado FROM mensagens WHERE id = ?').get(r.corpo.notificacao.mensagem_id).estado, 'cancelada');
  atendimento.encerrar(acesso(), cv.id, { motivo: 'teste' });
});

test('pedidos inválidos: 400 por campo e nada muda', async () => {
  const cv = novaConversa(CLIENTES[4]);
  const avisosAntes = paraConsultor().length;
  const casos = [
    [{ setor: '' }, 'setor'], [{ setor: 'nao-existe' }, 'setor'], [{ setor: ids.suporteE2 }, 'setor'], [{ setor: 'antigo' }, 'setor'],
    [{ setor: 'jaade' }, 'setor'], [{ motivo: '' }, 'motivo'], [{ motivo: 'x'.repeat(501) }, 'motivo'],
    [{ consultor: ids.carla }, 'consultor'], [{ consultor: ids.davi }, 'consultor'], [{ consultor: ids.bia }, 'consultor'], [{ consultor: 42 }, 'consultor'],
  ];
  for (const [corpo, campo] of casos) {
    const r = await transferir(cv, corpo);
    assert.equal(r.status, 400, `${JSON.stringify(corpo)} → ${r.status}`);
    assert.ok(r.corpo.erro.campos?.[campo], `${JSON.stringify(corpo)} sem campo ${campo}: ${JSON.stringify(r.corpo.erro)}`);
  }
  const agoraCv = conversaDe(CLIENTES[4]);
  assert.equal(agoraCv.responsavel_versao, cv.responsavel_versao);
  assert.equal(agoraCv.automacao_aplicacao_id, ids.app);
  assert.equal(paraConsultor().length, avisosAntes, 'nenhum aviso novo');
});

test('versão antiga ou humano já assumiu: 409 responsavel_alterado, nada transferido', async () => {
  const cv = conversaDe(CLIENTES[4]);
  const velha = await transferir(cv, { responsavel_versao: cv.responsavel_versao + 5 });
  assert.equal(velha.status, 409);
  assert.equal(velha.corpo.erro.detalhe.motivo, 'responsavel_alterado');
  atendimento.assumir(acesso(), cv.id);
  const r = await transferir(cv, {});
  assert.equal(r.status, 409);
  assert.equal(r.corpo.erro.detalhe.motivo, 'responsavel_alterado');
  assert.equal(conversaDe(CLIENTES[4]).setor_id, ids.jaade, 'continua no setor de antes');
  atendimento.encerrar(acesso(), cv.id, { motivo: 'teste' });
});

test('isolamento: aplicação de outra empresa não vê nem transfere a conversa', async () => {
  const cv = novaConversa(CLIENTES[5]);
  const r = await transferir(cv, {}, tk.appE2);
  assert.equal(r.status, 404);
  assert.equal(conversaDe(CLIENTES[5]).automacao_aplicacao_id, ids.app);
});

test('canal desautorizado para a Jaade: 403 canal_nao_autorizado, nada transferido', async () => {
  const cv = conversaDe(CLIENTES[5]);
  db.prepare('DELETE FROM aplicacao_canais WHERE aplicacao_id = ?').run(ids.app);
  const r = await transferir(cv, {});
  assert.equal(r.status, 403);
  assert.equal(r.corpo.erro.codigo, 'canal_nao_autorizado');
  db.prepare('INSERT INTO aplicacao_canais (aplicacao_id, canal_id) VALUES (?, ?)').run(ids.app, ids.canal);
  assert.equal(conversaDe(CLIENTES[5]).setor_id, ids.jaade);
});

test('transferência humana segue igual (método de conferência compartilhado)', () => {
  const cv = conversaDe(CLIENTES[5]);
  // Referência de um sistema de origem: a transferência humana grava retorno para ele.
  db.prepare("INSERT INTO conversa_referencias (conversa_id, aplicacao_id, sistema, ref_id, criado_em) VALUES (?, ?, 'se', '123', ?)").run(cv.id, ids.semEscopo, agora());
  assert.throws(() => atendimento.transferir(acesso(), cv.id, { setor_id: ids.suporte, responsavel_id: ids.carla }),
    (e) => e.codigo === 'requisicao_invalida' && /Escolha alguém do setor Suporte/.test(e.campos.responsavel_id));
  const nova = atendimento.transferir(acesso(), cv.id, { setor_id: ids.suporte, responsavel_id: ids.rafael });
  assert.equal(nova.responsavel_id, ids.rafael);
  const ret = db.prepare("SELECT dados FROM retornos WHERE conversa_id = ? AND tipo = 'conversa.transferida' ORDER BY rowid DESC LIMIT 1").get(cv.id);
  assert.ok(ret, 'retorno gravado');
  assert.deepEqual(JSON.parse(ret.dados).responsavel, { id: ids.rafael, nome: 'Rafael Souza' }, 'retorno só com id e nome, sem telefone');
});
