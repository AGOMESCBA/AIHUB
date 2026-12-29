'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const SQLite = require('better-sqlite3');
const { central } = require('../../backend/pessoas/central');
const { abrirDestino } = require('../../backend/pessoas/destino');

function criarTalkDb() {
  const tDb = new SQLite(':memory:');
  tDb.exec(`
    CREATE TABLE empresas (id TEXT PRIMARY KEY, hub_empresa_id INTEGER NOT NULL, nome TEXT);
    CREATE TABLE usuarios (id TEXT PRIMARY KEY, nome TEXT, email TEXT, telefone TEXT, situacao TEXT DEFAULT 'ativo', atualizado_em TEXT);
    CREATE TABLE membros (id TEXT PRIMARY KEY, empresa_id TEXT NOT NULL, usuario_id TEXT NOT NULL, papel TEXT, situacao TEXT DEFAULT 'ativo', atualizado_em TEXT);
    CREATE TABLE conversas (id TEXT PRIMARY KEY, empresa_id TEXT NOT NULL, responsavel_id TEXT, situacao TEXT);
    CREATE TABLE sessoes (id TEXT PRIMARY KEY, usuario_id TEXT, empresa_id TEXT, revogada_em TEXT);
  `);
  tDb.prepare('INSERT INTO empresas VALUES (?,?,?)').run('emp-talk-1', 1, 'Empresa Um');
  tDb.prepare('INSERT INTO empresas VALUES (?,?,?)').run('emp-talk-2', 2, 'Empresa Dois');

  // Usuário exclusivo da empresa 1
  tDb.prepare('INSERT INTO usuarios VALUES (?,?,?,?,?,?)').run('u-1', 'Atendente Um', 'at1@teste.local', '5511988881111', 'ativo', '2026-01-01T00:00:00Z');
  tDb.prepare('INSERT INTO membros VALUES (?,?,?,?,?,?)').run('m-1', 'emp-talk-1', 'u-1', 'atendente', 'ativo', '2026-01-01T00:00:00Z');
  tDb.prepare('INSERT INTO sessoes VALUES (?,?,?,NULL)').run('sess-1', 'u-1', 'emp-talk-1');

  // Usuário compartilhado entre empresas 1 e 2
  tDb.prepare('INSERT INTO usuarios VALUES (?,?,?,?,?,?)').run('u-2', 'Supervisor Compartilhado', 'sup@teste.local', '5511988882222', 'ativo', '2026-01-01T00:00:00Z');
  tDb.prepare('INSERT INTO membros VALUES (?,?,?,?,?,?)').run('m-2', 'emp-talk-1', 'u-2', 'supervisor', 'ativo', '2026-01-01T00:00:00Z');
  tDb.prepare('INSERT INTO membros VALUES (?,?,?,?,?,?)').run('m-2b', 'emp-talk-2', 'u-2', 'supervisor', 'ativo', '2026-01-01T00:00:00Z');

  return tDb;
}

test('Etapa 3 · IA Talk: papel/situação, atendimentos em andamento, isolamento multiempresa, sessão e reversão', () => {
  const tDb = criarTalkDb();
  const db = abrirDestino(false);
  const base = {
    empresa: '1',
    nome: 'Empresa Um',
    produtos: ['IA Talk'],
    registros: [
      {
        empresa: '1',
        sistema: 'IA Talk',
        entidade: 'membros',
        id: 'm-1',
        versao: 1,
        ativo: true,
        nome: 'Atendente Um',
        telefone: '5511988881111',
        tipos: ['Colaboradores'],
        campos: { Perfil: { Papel: 'atendente', Administrador: 'Não', Consultor: '—' }, Setores: { Equipes: 'Suporte' }, Canais: { Atendimento: 'WhatsApp', 'Empresa atendida': '1' } },
      },
      {
        empresa: '1',
        sistema: 'IA Talk',
        entidade: 'membros',
        id: 'm-2',
        versao: 1,
        ativo: true,
        nome: 'Supervisor Compartilhado',
        telefone: '5511988882222',
        tipos: ['Colaboradores'],
        campos: { Perfil: { Papel: 'supervisor', Administrador: 'Não', Consultor: '—' }, Setores: { Equipes: 'Suporte' }, Canais: { Atendimento: 'WhatsApp', 'Empresa atendida': '1' } },
      },
    ],
  };

  const srv = central(
    [{ base, indisponiveis: [], provas: new Map(), exclusivas: new Set(['1|IA Talk|membros|m-1']) }],
    null,
    db,
    { somenteImportados: true, getTalkDb: () => tDb }
  );
  const sessao = { autor: 'IAHub #1', usuarioId: 1, sistema: 'ia-talk', escopos: new Map([['1', { total: true }]]) };

  try {
    const ini = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    srv.executar(sessao, { empresa: '1', acao: 'Importar seleção', corpo: { referencia: ini.referencia, sistema: 'IA Talk', todos: true } });

    let dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    const chaveTalk = dados.fase2.chaves.find(c => c.id === 'talk-usuarios');
    assert.equal(chaveTalk.modo, 'antigo');
    assert.equal(chaveTalk.gravacaoTalk, false);

    // Liga chave e gravação Talk
    srv.executar(sessao, { empresa: '1', acao: 'Alterar chave', corpo: { referencia: dados.referencia, id: 'talk-usuarios', modo: 'novo' } });
    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    srv.executar(sessao, { empresa: '1', acao: 'Alterar gravação Talk', corpo: { referencia: dados.referencia, id: 'talk-usuarios', ligada: true, confirmado: true } });

    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    const ficha1 = dados.pessoas.find(p => p.nome === 'Atendente Um');
    const ficha2 = dados.pessoas.find(p => p.nome === 'Supervisor Compartilhado');

    // Usuário compartilhado bloqueia alteração de dados globais (nome/telefone/email), mas permite papel local
    assert.throws(() => srv.executar(sessao, {
      empresa: '1',
      acao: 'Prévia de gravação Talk',
      corpo: { referencia: dados.referencia, fichaId: ficha2.id, dados: { nome: 'Outro Nome' } },
    }), err => err.status === 409);

    // A revogação faz parte da mesma transação do vínculo.
    const alterarPapel = {referencia:dados.referencia, fichaId:ficha1.id, dados:{papel:'supervisor'}};
    const preFalha = srv.executar(sessao,{empresa:'1',acao:'Prévia de gravação Talk',corpo:alterarPapel});
    tDb.exec("CREATE TRIGGER impedir_revogacao BEFORE UPDATE ON sessoes BEGIN SELECT RAISE(ABORT,'revogação interrompida'); END");
    assert.throws(()=>srv.executar(sessao,{empresa:'1',acao:'Confirmar gravação Talk',
      corpo:{...alterarPapel,operacao:preFalha.operacao,confirmado:true}}),/revogação interrompida/);
    assert.equal(tDb.prepare("SELECT papel FROM membros WHERE id='m-1'").get().papel,'atendente');
    tDb.exec('DROP TRIGGER impedir_revogacao');
    dados = srv.executar(sessao, {empresa:'1',acao:'Listar'});

    // Altera papel + nome do usuário exclusivo e revoga sessão ativa
    const prev = srv.executar(sessao, {
      empresa: '1',
      acao: 'Prévia de gravação Talk',
      corpo: { referencia: dados.referencia, fichaId: ficha1.id, dados: { papel: 'supervisor', nome: 'Atendente Promovido' } },
    });
    const conf = srv.executar(sessao, {
      empresa: '1',
      acao: 'Confirmar gravação Talk',
      corpo: { referencia: dados.referencia, fichaId: ficha1.id, dados: { papel: 'supervisor', nome: 'Atendente Promovido' }, operacao: prev.operacao, confirmado: true },
    });
    assert.equal(conf.estado, 'aplicada');
    assert.equal(tDb.prepare('SELECT papel FROM membros WHERE id=?').get('m-1').papel, 'supervisor');
    assert.equal(tDb.prepare('SELECT nome FROM usuarios WHERE id=?').get('u-1').nome, 'Atendente Promovido');
    assert.equal(tDb.prepare('SELECT count(*) n FROM sessoes WHERE usuario_id=? AND revogada_em IS NULL').get('u-1').n, 0);

    // Bloqueia inativação se houver atendimento em andamento
    tDb.prepare('INSERT INTO conversas VALUES (?,?,?,?)').run('atd-1', 'emp-talk-1', 'u-1', 'aberta');
    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    const ficha1Atd = dados.pessoas.find(p => p.nome === 'Atendente Um');
    const prevInat = srv.executar(sessao, {
      empresa: '1',
      acao: 'Prévia de gravação Talk',
      corpo: { referencia: dados.referencia, fichaId: ficha1Atd.id, dados: { situacao: 'inativo' } },
    });
    assert.throws(() => srv.executar(sessao, {
      empresa: '1',
      acao: 'Confirmar gravação Talk',
      corpo: { referencia: dados.referencia, fichaId: ficha1Atd.id, dados: { situacao: 'inativo' }, operacao: prevInat.operacao, confirmado: true },
    }), err => err.status === 409);

    // Reversão da operação anterior
    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    const fichaRev = dados.pessoas.find(p => p.nome === 'Atendente Um');
    tDb.exec("INSERT INTO membros VALUES ('m-novo','emp-talk-2','u-1','atendente','ativo','2026-01-01')");
    assert.throws(() => srv.executar(sessao, {
      empresa:'1', acao:'Prévia de reversão Talk',
      corpo:{referencia:dados.referencia, fichaId:fichaRev.id, retorno:conf.operacao}
    }), {status:409});
    tDb.exec("DELETE FROM membros WHERE id='m-novo'");
    const prevRev = srv.executar(sessao, {
      empresa: '1',
      acao: 'Prévia de reversão Talk',
      corpo: { referencia: dados.referencia, fichaId: fichaRev.id, retorno: conf.operacao },
    });
    const confRev = srv.executar(sessao, {
      empresa: '1',
      acao: 'Confirmar reversão Talk',
      corpo: { referencia: dados.referencia, fichaId: fichaRev.id, retorno: conf.operacao, operacao: prevRev.operacao, confirmado: true },
    });
    assert.equal(confRev.estado, 'aplicada');
    assert.equal(tDb.prepare('SELECT papel FROM membros WHERE id=?').get('m-1').papel, 'atendente');
    assert.equal(tDb.prepare('SELECT nome FROM usuarios WHERE id=?').get('u-1').nome, 'Atendente Um');

    tDb.exec(`CREATE TABLE canais(tipo_numero TEXT);
      CREATE TABLE canal_autorizacoes(empresa_id TEXT,usuario_id TEXT,revogada_em TEXT,revogada_por TEXT);
      INSERT INTO canal_autorizacoes VALUES('emp-talk-1','u-1',NULL,NULL),('emp-talk-2','u-1',NULL,NULL);
      UPDATE conversas SET situacao='encerrada';`);
    const inativar = {referencia:srv.executar(sessao,{empresa:'1',acao:'Listar'}).referencia,fichaId:ficha1.id,dados:{situacao:'inativo'}};
    const previa = srv.executar(sessao,{empresa:'1',acao:'Prévia de gravação Talk',corpo:inativar});
    srv.executar(sessao,{empresa:'1',acao:'Confirmar gravação Talk',corpo:{...inativar,operacao:previa.operacao,confirmado:true}});
    assert.deepEqual(tDb.prepare('SELECT empresa_id FROM canal_autorizacoes WHERE revogada_em IS NOT NULL').pluck().all(),['emp-talk-1']);

    // Retornar para Antigo desliga gravacaoTalk
    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    srv.executar(sessao, { empresa: '1', acao: 'Alterar chave', corpo: { referencia: dados.referencia, id: 'talk-usuarios', modo: 'antigo' } });
    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    assert.equal(dados.fase2.chaves.find(c => c.id === 'talk-usuarios').gravacaoTalk, false);
  } finally {
    srv.fechar();
    tDb.close();
  }
});
