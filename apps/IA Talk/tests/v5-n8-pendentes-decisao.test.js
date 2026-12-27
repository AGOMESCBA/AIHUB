'use strict';

// N8 (CENTRAL-V5) — J2A Consultoria.
// Testes completos da grade "Mensagens sem decisão" e dos cuidados no código:
//  - classificação (aguardando_decisao, sem_decisao, nova_tentativa), filtros, isolamento entre empresas;
//  - permissões (supervisor lê, só admin_empresa/plataforma exclui), auditoria sem telefone/conteúdo;
//  - exclusão durante a espera do IA Command (_processarPendente), decisão que chega junto,
//    reentrega após excluir (recebimento.foiApagada), concorrência de dois usuários excluindo;
//  - saída pelo celular após exclusão continua protegida pela consulta ao IA Command;
//  - "Tentar novamente" nas 3 respostas do IA Command (talk, assistente, falha/null).

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { abrirBanco } = require('../backend/database');
const { novoId, agora } = require('../backend/ids');
const { criarApp } = require('../backend/servidor');
const { Atendimento } = require('../backend/atendimento/servico');
const { rotinasDe } = require('../backend/acesso/papeis');
const { Contexto } = require('../backend/repositorios/base');
const sessoes = require('../backend/acesso/sessoes');
const pendentesDecisao = require('../backend/atendimento/pendentes-decisao');

function prepararAmbiente(migracoes) {
  const db = abrirBanco({ arquivo: ':memory:', migracoes });
  const t = agora();
  const e1 = novoId('empresa');
  const e2 = novoId('empresa');
  db.prepare("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'Empresa A', 'emp-a', ?, ?)").run(e1, t, t);
  db.prepare("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'Empresa B', 'emp-b', ?, ?)").run(e2, t, t);

  const s1 = novoId('setor');
  const s2 = novoId('setor');
  db.prepare("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'geral', 'Geral', ?, ?)").run(s1, e1, t, t);
  db.prepare("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'geral', 'Geral', ?, ?)").run(s2, e2, t, t);

  const cCompA = novoId('canal');
  const cAtdA = novoId('canal');
  const cCompB = novoId('canal');
  db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em,
      envio_modo, recebimento_modo, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES (?, ?, 'Compartilhado A', '5565900000101', 'wweb', 'conectado', ?, 1, 'sa1', ?, ?, 'teste', 'todos', 'compartilhado', ?, ?)`).run(cCompA, e1, t, t, t, e1, s1);
  db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em,
      envio_modo, recebimento_modo, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES (?, ?, 'Atendimento A', '5565900000102', 'wweb', 'conectado', ?, 1, 'sa2', ?, ?, 'teste', 'todos', 'atendimento', ?, ?)`).run(cAtdA, e1, t, t, t, e1, s1);
  db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em,
      envio_modo, recebimento_modo, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES (?, ?, 'Compartilhado B', '5565900000201', 'wweb', 'conectado', ?, 1, 'sb1', ?, ?, 'teste', 'todos', 'compartilhado', ?, ?)`).run(cCompB, e2, t, t, t, e2, s2);

  const uAdminA = novoId('usuario');
  const uSupA = novoId('usuario');
  const uAtdA = novoId('usuario');
  const uAdminB = novoId('usuario');
  db.prepare("INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, 'Admin A', '5565999990001', ?, ?)").run(uAdminA, t, t);
  db.prepare("INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, 'Sup A', '5565999990002', ?, ?)").run(uSupA, t, t);
  db.prepare("INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, 'Atd A', '5565999990003', ?, ?)").run(uAtdA, t, t);
  db.prepare("INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, 'Admin B', '5565999990004', ?, ?)").run(uAdminB, t, t);

  db.prepare("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, 'admin_empresa', ?, ?)").run(novoId('membro'), e1, uAdminA, t, t);
  db.prepare("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, 'supervisor', ?, ?)").run(novoId('membro'), e1, uSupA, t, t);
  db.prepare("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, 'atendente', ?, ?)").run(novoId('membro'), e1, uAtdA, t, t);
  db.prepare("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, 'admin_empresa', ?, ?)").run(novoId('membro'), e2, uAdminB, t, t);

  return { db, e1, e2, s1, s2, cCompA, cAtdA, cCompB, uAdminA, uSupA, uAtdA, uAdminB };
}

function inserirPendente(db, { canalId, msgId, telefone = '5565988881111', texto = 'TEXTO_SIGILOSO', tipo = 'texto', criadaEm, tentativas = 1, ultimaTentativaEm = null }) {
  const dados = JSON.stringify({
    id_provedor: msgId,
    id_decisao: msgId.slice(-6),
    de: { tipo: 'telefone', valor: telefone },
    tipo,
    texto,
    em: criadaEm,
  });
  db.prepare(`INSERT INTO atendimento_entradas_pendentes (canal_id, mensagem_id, dados, criada_em, ultima_tentativa_em, tentativas)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .run(canalId, msgId, dados, criadaEm, ultimaTentativaEm, tentativas);
}

test('N8: grade vazia, classificação por tempo/canal, filtros, sem texto e sem telefone completo', () => {
  const { db, e1, cCompA, cAtdA } = prepararAmbiente();
  const agoraMs = Date.parse('2026-12-26T16:00:00.000Z');

  // Vazia
  const vazia = pendentesDecisao.listar(db, e1, { agoraMs });
  assert.equal(vazia.total, 0);
  assert.deepEqual(vazia.itens, []);
  assert.equal(vazia.mais_antiga_em, null);

  // 3 situações
  inserirPendente(db, { canalId: cCompA, msgId: 'msg_recente', telefone: '5565988881001', texto: 'SEGREDO_RECENTE', criadaEm: new Date(agoraMs - 10 * 60 * 1000).toISOString() });
  inserirPendente(db, { canalId: cCompA, msgId: 'msg_antiga', telefone: '5565988881002', texto: 'SEGREDO_ANTIGA', criadaEm: new Date(agoraMs - 45 * 60 * 1000).toISOString(), tentativas: 4 });
  inserirPendente(db, { canalId: cAtdA, msgId: 'msg_nova_tent', telefone: '5565988881003', texto: 'SEGREDO_TENT', criadaEm: new Date(agoraMs - 50 * 60 * 1000).toISOString(), tipo: 'imagem' });

  const todos = pendentesDecisao.listar(db, e1, { agoraMs });
  assert.equal(todos.total, 3);
  assert.equal(todos.mais_antiga_em, new Date(agoraMs - 50 * 60 * 1000).toISOString());

  const jsonTodos = JSON.stringify(todos);
  assert.equal(jsonTodos.includes('SEGREDO_'), false, 'nunca pode retornar texto da mensagem');
  assert.equal(jsonTodos.includes('5565988881001'), false, 'nunca pode retornar telefone completo');

  const porMsg = Object.fromEntries(todos.itens.map(i => {
    assert.match(i.mensagem_id, /^[0-9a-f]{32}$/);
    const original = db.prepare('SELECT mensagem_id FROM atendimento_entradas_pendentes WHERE referencia = ?').get(i.mensagem_id);
    return [original.mensagem_id, i];
  }));
  assert.equal(porMsg.msg_recente.situacao, 'aguardando_decisao');
  assert.equal(porMsg.msg_recente.pode_marcar_lote, false);
  assert.equal(porMsg.msg_recente.pode_excluir_individual, false);
  assert.equal(porMsg.msg_recente.pode_tentar_novamente, false);

  assert.equal(porMsg.msg_antiga.situacao, 'sem_decisao');
  assert.equal(porMsg.msg_antiga.pode_marcar_lote, true);
  assert.equal(porMsg.msg_antiga.pode_excluir_individual, true);
  assert.equal(porMsg.msg_antiga.pode_tentar_novamente, true);

  assert.equal(porMsg.msg_nova_tent.situacao, 'nova_tentativa');
  assert.equal(porMsg.msg_nova_tent.pode_marcar_lote, false, 'nova_tentativa nunca entra em marcar todas');
  assert.equal(porMsg.msg_nova_tent.pode_excluir_individual, true, 'nova_tentativa pode excluir individual após 30 min');

  // Filtros por situação e canal
  assert.equal(pendentesDecisao.listar(db, e1, { situacao: 'sem_decisao', agoraMs }).total, 1);
  assert.equal(pendentesDecisao.listar(db, e1, { canalId: cAtdA, agoraMs }).total, 1);
});

test('N8: isolamento entre empresas e permissões nas rotas HTTP (supervisor vs admin vs atendente)', async () => {
  const { db, e1, e2, cCompA, cCompB, uAdminA, uSupA, uAtdA, uAdminB } = prepararAmbiente();
  const antigo = new Date(Date.now() - 45 * 60 * 1000).toISOString();
  inserirPendente(db, { canalId: cCompA, msgId: 'false_5565988882001@c.us_msg_iso_a', telefone: '5565988882001', texto: 'SEGREDO_A', criadaEm: antigo });
  inserirPendente(db, { canalId: cCompB, msgId: 'msg_iso_b', telefone: '5565988882002', texto: 'SEGREDO_B', criadaEm: antigo });

  const tentativas = [];
  const atendimento = { async _enfileirarPendente(canalId, mensagemId) { tentativas.push([canalId, mensagemId]); } };
  const app = criarApp({ db, atendimento, log: { error() {} } });
  const srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/app/ia-talk/api/admin`;

  try {
    const cookieAdminA = `${sessoes.COOKIE}=${sessoes.criar(db, { usuarioId: uAdminA, empresaId: e1, origem: 'hub' })}`;
    const cookieSupA = `${sessoes.COOKIE}=${sessoes.criar(db, { usuarioId: uSupA, empresaId: e1, origem: 'hub' })}`;
    const cookieAtdA = `${sessoes.COOKIE}=${sessoes.criar(db, { usuarioId: uAtdA, empresaId: e1, origem: 'telefone' })}`;
    const cookieAdminB = `${sessoes.COOKIE}=${sessoes.criar(db, { usuarioId: uAdminB, empresaId: e2, origem: 'hub' })}`;

    // Atendente não tem talk-canais (403)
    const rAtd = await fetch(`${base}/recebimento/pendentes-decisao`, { headers: { Cookie: cookieAtdA } });
    assert.equal(rAtd.status, 403);

    // Supervisor lê apenas da empresa A
    const rSup = await fetch(`${base}/recebimento/pendentes-decisao`, { headers: { Cookie: cookieSupA } });
    assert.equal(rSup.status, 200);
    const bodySup = await rSup.json();
    assert.equal(bodySup.total, 1);
    const referencia = bodySup.itens[0].mensagem_id;
    assert.match(referencia, /^[0-9a-f]{32}$/);
    assert.doesNotMatch(JSON.stringify(bodySup), /5565988882001|@c\.us|SEGREDO_A/);
    const bruto = await fetch(`${base}/recebimento/pendentes-decisao/excluir`, {
      method: 'POST', headers: { Cookie: cookieAdminA, 'Content-Type': 'application/json' },
      body: JSON.stringify({ itens: [{ canal_id: cCompA, mensagem_id: 'false_5565988882001@c.us_msg_iso_a' }] }),
    });
    assert.equal((await bruto.json()).excluidos, 0);

    const repetir = async (cookie, id) => {
      const resp = await fetch(`${base}/recebimento/pendentes-decisao/tentar-novamente`, {
        method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ itens: [{ canal_id: cCompA, mensagem_id: id }] }),
      });
      assert.equal(resp.status, 200);
      return resp.json();
    };
    assert.equal((await repetir(cookieAdminB, referencia)).tentados, 0);
    assert.equal((await repetir(cookieAdminA, 'false_5565988882001@c.us_msg_iso_a')).tentados, 0);
    assert.equal((await repetir(cookieAdminA, referencia)).tentados, 1);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(tentativas, [[cCompA, 'false_5565988882001@c.us_msg_iso_a']]);

    // Supervisor não pode excluir (403)
    const rSupDel = await fetch(`${base}/recebimento/pendentes-decisao/excluir`, {
      method: 'POST',
      headers: { Cookie: cookieSupA, 'Content-Type': 'application/json' },
      body: JSON.stringify({ itens: [{ canal_id: cCompA, mensagem_id: referencia }] }),
    });
    assert.equal(rSupDel.status, 403);

    // Admin B não exclui pendência da empresa A
    const rBDel = await fetch(`${base}/recebimento/pendentes-decisao/excluir`, {
      method: 'POST',
      headers: { Cookie: cookieAdminB, 'Content-Type': 'application/json' },
      body: JSON.stringify({ itens: [{ canal_id: cCompA, mensagem_id: referencia }] }),
    });
    assert.equal(rBDel.status, 200);
    assert.equal((await rBDel.json()).excluidos, 0);
    assert.equal(pendentesDecisao.listar(db, e1).total, 1, 'pendência da empresa A permanece intacta');

    // Admin A exclui pendência da empresa A e gera auditoria sem telefone/conteúdo
    const rADel = await fetch(`${base}/recebimento/pendentes-decisao/excluir`, {
      method: 'POST',
      headers: { Cookie: cookieAdminA, 'Content-Type': 'application/json' },
      body: JSON.stringify({ itens: [{ canal_id: cCompA, mensagem_id: referencia }] }),
    });
    assert.equal(rADel.status, 200);
    assert.equal((await rADel.json()).excluidos, 1);

    const aud = db.prepare("SELECT * FROM auditoria WHERE empresa_id = ? AND acao = 'pendentes_decisao.excluida'").all(e1);
    assert.equal(aud.length, 1);
    assert.equal(JSON.stringify(aud).includes('5565988882001'), false);
    assert.equal(JSON.stringify(aud).includes('SEGREDO_A'), false);

    // Segunda exclusão da mesma pendência (concorrência entre duas pessoas) retorna ignorados: 1
    const rADel2 = await fetch(`${base}/recebimento/pendentes-decisao/excluir`, {
      method: 'POST',
      headers: { Cookie: cookieAdminA, 'Content-Type': 'application/json' },
      body: JSON.stringify({ itens: [{ canal_id: cCompA, mensagem_id: referencia }] }),
    });
    assert.equal(rADel2.status, 200);
    const b2 = await rADel2.json();
    assert.equal(b2.excluidos, 0);
    assert.equal(b2.ignorados, 1);
  } finally {
    srv.close();
  }
});

test('N8: exclusão durante consulta ao IA Command, decisão que chega junto, reentrega e saída celular', async () => {
  const { db, e1, cCompA, uAdminA } = prepararAmbiente();
  const ctxAdmin = new Contexto({ empresaId: e1, usuarioId: uAdminA, papel: 'admin_empresa', rotinas: rotinasDe('admin_empresa') });
  const antigo = new Date(Date.now() - 40 * 60 * 1000).toISOString();
  const msgId = 'false_5565988883001@c.us_n8wait';

  let liberarIaCommand;
  const iaCommand = {
    decisao: async () => {
      await new Promise((resolve) => { liberarIaCommand = resolve; });
      return { canal_encontrado: true, repassar_ligado: true, dono: 'talk' };
    },
    estaComIaTalk: async () => false,
    mensagem: async () => ({ canal_encontrado: true, dono: 'assistente' }),
  };
  const atendimento = new Atendimento({ db, iaCommand, aoAviso() {} });

  // 1) Exclusão durante a consulta (_processarPendente esperando IA Command)
  inserirPendente(db, { canalId: cCompA, msgId, telefone: '5565988883001', texto: 'OI_EXCLUIDA', criadaEm: antigo });
  const promessa = atendimento._processarPendente(cCompA, msgId);
  await new Promise((r) => setTimeout(r, 20)); // garante que entrou no await iaCommand.decisao

  const ex = pendentesDecisao.excluir(db, ctxAdmin, [{ canal_id: cCompA, mensagem_id: msgId }]);
  assert.equal(ex.excluidos, 1);

  liberarIaCommand();
  const resProc = await promessa;
  assert.equal(resProc, null, 'não pode gravar conversa após exclusão durante a espera');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM conversa_itens').get().n, 0);

  // 2) Reentrega após excluir (WhatsApp reconecta e entrega a mesma mensagem): foiApagada bloqueia em receber()
  const reentrega = atendimento.receber(cCompA, {
    id_provedor: msgId,
    id_decisao: 'n8wait',
    de: { tipo: 'telefone', valor: '5565988883001' },
    tipo: 'texto',
    texto: 'OI_EXCLUIDA',
    em: antigo,
  });
  assert.equal(reentrega, null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM atendimento_entradas_pendentes').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM conversa_itens').get().n, 0);

  // 3) Resposta pelo celular após exclusão continua consultando o IA Command e protegendo a conversa dele
  const contatoId = novoId('contato');
  const cvId = novoId('conversa');
  const setorId = db.prepare('SELECT id FROM setores WHERE empresa_id = ? LIMIT 1').get(e1).id;
  db.prepare("INSERT INTO contatos (id, empresa_id, telefone, nome, criado_em, atualizado_em) VALUES (?, ?, '5565988883001', 'Cli Celular', ?, ?)").run(contatoId, e1, antigo, antigo);
  db.prepare("INSERT INTO conversas (id, empresa_id, protocolo, canal_id, contato_id, setor_id, situacao, aberta_em, atualizada_em) VALUES (?, ?, '2026-9999', ?, ?, ?, 'aberta', ?, ?)").run(cvId, e1, cCompA, contatoId, setorId, antigo, antigo);

  const saida = await atendimento.registrarSaidaExterna(cCompA, {
    id_provedor: 'true_5565988883001@c.us_out1',
    id_decisao: 'out1',
    para: '5565988883001',
    tipo: 'texto',
    texto: 'Resposta do celular',
    em: agora(),
  });
  assert.equal(saida.estado, 'nao_vinculada');
});

test('N8: "Tentar novamente" nas três situações de resposta do IA Command e proteção de nova_tentativa', async () => {
  const { db, e1, cCompA, cAtdA, uAdminA } = prepararAmbiente();
  const ctxAdmin = new Contexto({ empresaId: e1, usuarioId: uAdminA, papel: 'admin_empresa', rotinas: rotinasDe('admin_empresa') });
  const agoraMs = Date.now();
  const antigo = new Date(agoraMs - 40 * 60 * 1000).toISOString();
  const recente = new Date(agoraMs - 5 * 60 * 1000).toISOString();

  let respostaIa = null;
  const atendimento = new Atendimento({
    db,
    iaCommand: { decisao: async () => respostaIa },
    aoAviso() {},
  });

  // Nova tentativa de gravação < 30 min e >= 30 min
  inserirPendente(db, { canalId: cAtdA, msgId: 'nt_recente', telefone: '5565988884001', criadaEm: recente });
  inserirPendente(db, { canalId: cAtdA, msgId: 'nt_antiga', telefone: '5565988884002', criadaEm: antigo });
  assert.equal(pendentesDecisao.excluir(db, ctxAdmin, [{ canal_id: cAtdA, mensagem_id: 'nt_recente' }], { agoraMs }).recusados, 1);
  assert.equal(pendentesDecisao.excluir(db, ctxAdmin, [
    { canal_id: cAtdA, mensagem_id: 'nt_recente' },
    { canal_id: cAtdA, mensagem_id: 'nt_antiga' },
  ], { agoraMs }).recusados, 2, 'nova_tentativa nunca pode ser excluída em lote');
  assert.equal(pendentesDecisao.excluir(db, ctxAdmin, [{ canal_id: cAtdA, mensagem_id: 'nt_antiga' }], { agoraMs }).excluidos, 1);

  // Tentar novamente: 1) IA Command indisponível (null) -> mantém pendente
  inserirPendente(db, { canalId: cCompA, msgId: 'false_5565988884010@c.us_t1', telefone: '5565988884010', criadaEm: antigo });
  respostaIa = null;
  await pendentesDecisao.tentarNovamente(db, ctxAdmin, [{ canal_id: cCompA, mensagem_id: 'false_5565988884010@c.us_t1' }], { atendimento, agoraMs });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM atendimento_entradas_pendentes WHERE mensagem_id = ?').get('false_5565988884010@c.us_t1').n, 1);

  // 2) IA Command devolve assistente -> remove da fila sem gravar conversa
  respostaIa = { canal_encontrado: true, repassar_ligado: true, dono: 'assistente', aguardar: false };
  await pendentesDecisao.tentarNovamente(db, ctxAdmin, [{ canal_id: cCompA, mensagem_id: 'false_5565988884010@c.us_t1' }], { atendimento, agoraMs });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM atendimento_entradas_pendentes WHERE mensagem_id = ?').get('false_5565988884010@c.us_t1').n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM conversas').get().n, 0);

  // 3) IA Command devolve talk -> grava conversa e remove da fila
  inserirPendente(db, { canalId: cCompA, msgId: 'false_5565988884011@c.us_t2', telefone: '5565988884011', texto: 'Preciso de suporte', criadaEm: antigo });
  respostaIa = { canal_encontrado: true, repassar_ligado: true, dono: 'talk' };
  await pendentesDecisao.tentarNovamente(db, ctxAdmin, [{ canal_id: cCompA, mensagem_id: 'false_5565988884011@c.us_t2' }], { atendimento, agoraMs });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM atendimento_entradas_pendentes WHERE mensagem_id = ?').get('false_5565988884011@c.us_t2').n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM conversas').get().n, 1);
});

test('N8 migração 202 preserva a fila e impede transferir pendências ao trocar empresa ou uso', t => {
  const migracoes = require('../backend/database/migrations');
  const { aplicarMigracoes } = require('../backend/database');
  const { db, e1, e2, cCompA } = prepararAmbiente(migracoes.filter(m => m.versao < 202));
  t.after(() => db.close());
  inserirPendente(db, { canalId: cCompA, msgId: 'legado', criadaEm: '2026-01-01T00:00:00.000Z' });
  assert.deepEqual(aplicarMigracoes(db), [202]);
  assert.deepEqual(aplicarMigracoes(db), []);
  assert.equal(pendentesDecisao.listar(db, e1).total, 1);
  assert.equal(pendentesDecisao.listar(db, e2).total, 0);
  const mover = db.prepare('UPDATE canais SET atendimento_empresa_id=? WHERE id=?');
  assert.throws(() => mover.run(e2, cCompA), /pendentes/);
  assert.throws(() => db.prepare("UPDATE canais SET uso='atendimento' WHERE id=?").run(cCompA), /pendentes/);
  db.prepare('DELETE FROM atendimento_entradas_pendentes WHERE canal_id=?').run(cCompA);
  mover.run(e2, cCompA);
  inserirPendente(db, { canalId: cCompA, msgId: 'nova', criadaEm: agora() });
  assert.equal(pendentesDecisao.listar(db, e1).total, 0);
  assert.equal(pendentesDecisao.listar(db, e2).total, 1);
});

test('N8 migração 202: pendência de canal que já estava em integração não trava o canal nem vai para outra empresa', async t => {
  const migracoes = require('../backend/database/migrations');
  const { aplicarMigracoes } = require('../backend/database');
  const { db, e1, e2, s2, cCompA } = prepararAmbiente(migracoes.filter(m => m.versao < 202));
  t.after(() => db.close());
  inserirPendente(db, { canalId: cCompA, msgId: 'orfa', criadaEm: agora() });
  db.prepare("UPDATE canais SET uso='integracao', atendimento_empresa_id=NULL, setor_padrao_id=NULL WHERE id=?").run(cCompA);
  assert.deepEqual(aplicarMigracoes(db), [202]);
  db.prepare("UPDATE canais SET uso='compartilhado', atendimento_empresa_id=?, setor_padrao_id=? WHERE id=?").run(e2, s2, cCompA);
  assert.equal(pendentesDecisao.listar(db, e1).total, 0);
  assert.equal(pendentesDecisao.listar(db, e2).total, 0, 'sem empresa conhecida: não é mostrada a ninguém');
  let consultas = 0;
  const at = new Atendimento({ db, iaCommand: { decisao: async () => { consultas += 1; return { canal_encontrado: true, repassar_ligado: true, dono: 'talk' }; } } });
  await at.retomarPendentes();
  assert.equal(consultas, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM atendimento_entradas_pendentes').get().n, 1, 'nada é apagado');
});

test('N8 período usa o recebimento e não reduz os 30 minutos de espera', t => {
  const { db, e1, cCompA } = prepararAmbiente();
  t.after(() => db.close());
  inserirPendente(db, { canalId: cCompA, msgId: 'atrasada', criadaEm: '2026-06-01T04:00:00.000Z' });
  const em = '2026-06-01T02:59:59.999Z';
  db.prepare("UPDATE atendimento_entradas_pendentes SET dados=json_set(dados,'$.em',?)").run(em);
  const dia = d => pendentesDecisao.listar(db, e1, { de:d, ate:d, agoraMs:Date.parse('2026-06-01T04:10:00Z') });
  assert.equal(dia('2026-06-01').total, 0);
  assert.equal(dia('2026-05-31').mais_antiga_em, em);
  assert.equal(dia('2026-05-31').itens[0].situacao, 'aguardando_decisao');
});

test('N8 mídia compartilhada, rollback e nova tentativa depois de falha no disco', t => {
  const { db, e1, cCompA } = prepararAmbiente();
  t.after(() => db.close());
  const { removerArquivos } = require('../backend/limpeza');
  const fs = require('node:fs');
  const path = require('node:path');
  const dirMidias = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'talk-n8-'));
  const alvo = path.join(dirMidias, 'arquivo.bin');
  fs.mkdirSync(alvo); // diretório no lugar do arquivo simula falha no unlink
  const criadaEm = '2026-01-01T00:00:00.000Z';
  db.prepare(`INSERT INTO midias (id,empresa_id,direcao,nome,caminho,criada_em,expira_em)
    VALUES ('md',?,'entrada','arquivo.bin','arquivo.bin',?,'9999-12-31T23:59:59.999Z')`).run(e1, criadaEm);
  for (const msgId of ['a','b']) inserirPendente(db, { canalId:cCompA, msgId, criadaEm });
  db.exec("UPDATE atendimento_entradas_pendentes SET dados=json_set(dados,'$.midia_id','md')");
  const excluir = (id, auditar) => pendentesDecisao.excluir(db, { exigirEmpresa:()=>e1, plataforma:true },
    [{canal_id:cCompA, mensagem_id:id}], {auditar, agoraMs:Date.parse('2026-01-02T00:00:00Z')});
  excluir('a');
  assert.equal(db.prepare('SELECT count(*) n FROM midias').get().n, 1);
  assert.throws(()=>excluir('b',()=>{throw Error('rollback');}), /rollback/);
  assert.equal(db.prepare('SELECT count(*) n FROM midias_remover').get().n, 0);
  db.transaction(()=>excluir('b'))();
  assert.equal(removerArquivos(db,{dirMidias}).pendentes,1);
  fs.rmdirSync(alvo);
  fs.writeFileSync(alvo,'teste');
  assert.deepEqual(removerArquivos(db,{dirMidias}),{removidos:1,pendentes:0});
  assert.equal(fs.existsSync(alvo),false);
  fs.rmdirSync(dirMidias);
});

test('N2 conteúdos diferentes de mesmo tamanho e instante não se confundem com reentrega', t => {
  const { db, e1, cCompA } = prepararAmbiente();
  t.after(() => db.close());
  const a = new Atendimento({db,aoAviso(){}});
  const em = agora();
  for (const texto of ['aaaaa','bbbbb','aaaaa']) a.receber(cCompA, {em, de:{tipo:'telefone',valor:'5565988881111'},tipo:'texto',texto});
  const ocorrencias = require('../backend/recebimento').listar(db,e1);
  assert.equal(ocorrencias.length,2);
  assert.doesNotMatch(JSON.stringify(ocorrencias), /aaaaa|bbbbb|5565988881111/);
});
