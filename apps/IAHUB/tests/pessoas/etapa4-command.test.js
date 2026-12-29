'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const SQLite = require('better-sqlite3');
const { central } = require('../../backend/pessoas/central');
const { abrirDestino } = require('../../backend/pessoas/destino');

function criarCommandDb() {
  const cDb = new SQLite(':memory:');
  cDb.exec(`
    CREATE TABLE whatsapp_allowed_numbers (
      id TEXT PRIMARY KEY, empresa_id INTEGER NOT NULL, nome TEXT, numero TEXT, wa_lid TEXT,
      ativo INTEGER DEFAULT 1, erp_tipo TEXT, erp_id TEXT, cod_cliente_erp TEXT, cod_aprov_erp TEXT,
      modulo_financeiro INTEGER DEFAULT 0, modulo_compras INTEGER DEFAULT 0, modulo_comissao INTEGER DEFAULT 0,
      modulo_faturamento INTEGER DEFAULT 0, modulo_estoque INTEGER DEFAULT 0, atualizado_em TEXT
    );
    CREATE TABLE whatsapp_numero_modulos (
      id TEXT PRIMARY KEY, numero_id TEXT NOT NULL, empresa_id INTEGER NOT NULL, erp TEXT NOT NULL,
      modulo TEXT NOT NULL, liberado INTEGER DEFAULT 0, papel TEXT, codigo_identidade TEXT,
      criado_em TEXT, atualizado_em TEXT, UNIQUE(numero_id, erp, modulo)
    );
    CREATE TABLE protheus_web_user_permissions (
      id INTEGER PRIMARY KEY, empresa_id INTEGER NOT NULL, celular TEXT, usuario_id TEXT,
      empresas_permitidas_json TEXT, filiais_permitidas_json TEXT, ativo INTEGER DEFAULT 1,
      ultimo_sync_em TEXT, atualizado_em TEXT
    );
    CREATE TABLE scheduled_question_recipients (
      id INTEGER PRIMARY KEY, job_id INTEGER, empresa_id INTEGER, numero_id TEXT, ativo INTEGER DEFAULT 1
    );
  `);

  cDb.prepare(`INSERT INTO whatsapp_allowed_numbers VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('dda29baa-8a21-4643-a781-34ff56e8f014', 1, 'Vendedor Um', '5511988881111', '12345678901234@lid', 1, 'usuario', 'V001', null, null, 1, 0, 0, 0, 0, '2026-01-01T00:00:00Z');
  cDb.prepare(`INSERT INTO whatsapp_allowed_numbers VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('202', 2, 'Outro Cliente Emp2', '5511977772222', '99999999999999@lid', 1, 'usuario', 'V999', null, null, 1, 0, 0, 0, 0, '2026-01-01T00:00:00Z');

  cDb.prepare(`INSERT INTO whatsapp_numero_modulos VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run('mod-1', 'dda29baa-8a21-4643-a781-34ff56e8f014', 1, 'protheus', 'financeiro', 1, 'vendedor', 'V001', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
  cDb.prepare(`INSERT INTO protheus_web_user_permissions VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(10, 1, '5511988881111', 'USR001', '[{"empresaId":1,"codigoProtheus":"01"}]', '[{"codigoProtheus":"01","filiais":["010101","010102","010103"]}]', 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
  cDb.prepare(`INSERT INTO scheduled_question_recipients VALUES (?,?,?,?,?)`)
    .run(1, 50, 1, 'dda29baa-8a21-4643-a781-34ff56e8f014', 1);

  cDb.exec(`INSERT INTO whatsapp_allowed_numbers(id,empresa_id,numero,erp_id) VALUES (303,3,'5511988881111','V003');
    INSERT INTO protheus_web_user_permissions(id,empresa_id,celular,usuario_id,ativo) VALUES(30,3,'5511988881111','USR3',1)`);
  return cDb;
}

test('Etapa 4 · IA Command: preservação de id/wa_lid/agendamentos, módulos, escopo Protheus e bloqueio de wildcard', () => {
  const cDb = criarCommandDb();
  const db = abrirDestino(false);
  const base = {
    empresa: '1',
    nome: 'Empresa Um',
    produtos: ['IA Command'],
    registros: [
      {
        empresa: '1',
        sistema: 'IA Command',
        entidade: 'whatsapp_allowed_numbers',
        id: 'dda29baa-8a21-4643-a781-34ff56e8f014',
        versao: 1,
        ativo: true,
        nome: 'Vendedor Um',
        telefone: '5511988881111',
        tipos: ['Colaboradores'],
        campos: {
          'Perfil e ERP': { Papéis: 'vendedor', Cliente: '—', Loja: '—', Vendedor: 'V001', Aprovador: '—', Gestor: 'Não' },
          Módulos: { Financeiro: 'protheus · financeiro · vendedor · V001 · Liberado', Compras: '—', 'Por ERP': 'protheus', Legado: 'financeiro Sim' },
          'Empresas e filiais': { Empresa: '["01"]', Filiais: '[{"codigoProtheus":"01","filiais":["010101","010102","010103"]}]' },
          WhatsApp: { 'Vínculo LID': 'Sim', 'Tipo ERP': 'usuario' },
          Agendamentos: { Ativos: '1' },
        },
      },
    ],
  };

  const srv = central(
    [{ base, indisponiveis: [], provas: new Map(), exclusivas: new Set(['1|IA Command|whatsapp_allowed_numbers|dda29baa-8a21-4643-a781-34ff56e8f014']) }],
    null,
    db,
    { somenteImportados: true, getCommandDb: () => cDb }
  );
  const sessao = { autor: 'IAHub #1', usuarioId: 1, sistema: 'ia-command', escopos: new Map([['1', { total: true }]]) };

  try {
    const ini = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    srv.executar(sessao, { empresa: '1', acao: 'Importar seleção', corpo: { referencia: ini.referencia, sistema: 'IA Command', todos: true } });

    let dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    const chaveCmd = dados.fase2.chaves.find(c => c.id === 'command-numeros');
    assert.equal(chaveCmd.modo, 'antigo');
    assert.equal(chaveCmd.gravacaoCommand, false);

    // Liga chave e gravação Command
    srv.executar(sessao, { empresa: '1', acao: 'Alterar chave', corpo: { referencia: dados.referencia, id: 'command-numeros', modo: 'novo' } });
    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    srv.executar(sessao, { empresa: '1', acao: 'Alterar gravação Command', corpo: { referencia: dados.referencia, id: 'command-numeros', ligada: true, confirmado: true } });

    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    const ficha = dados.pessoas[0];

    // Bloqueia wildcard '*' em filiais_permitidas
    assert.throws(() => srv.executar(sessao, {
      empresa: '1',
      acao: 'Prévia de gravação Command',
      corpo: { referencia: dados.referencia, fichaId: ficha.id, dados: { filiais_permitidas: ['*'] } },
    }), err => err.status === 422);

    // Atualiza módulos (Protheus compras + SoftExpert) e filiais permitidas
    const alteracao = {
      cod_aprov_erp: 'AP01',
      modulos: [
        { erp: 'protheus', modulo: 'compras', liberado: true, papel: 'aprovador', codigo_identidade: 'AP01' },
        { erp: 'softexpert', modulo: 'chamados', liberado: true, papel: 'analista', codigo_identidade: 'SE-10' },
      ],
      empresas_permitidas: ['01'],
      filiais_permitidas: ['010101', '010102'],
    };

    for (const proposta of [{filiais_permitidas:['020201']},{empresas_permitidas:['02']},
      {modulos:[{...alteracao.modulos[0],liberado:'false'}]}]) {
      assert.throws(() => srv.executar(sessao,{empresa:'1',acao:'Prévia de gravação Command',
        corpo:{referencia:dados.referencia,fichaId:ficha.id,dados:proposta}}),{status:422});
    }
    const prev = srv.executar(sessao, {
      empresa: '1',
      acao: 'Prévia de gravação Command',
      corpo: { referencia: dados.referencia, fichaId: ficha.id, dados: alteracao },
    });
    const conf = srv.executar(sessao, {
      empresa: '1',
      acao: 'Confirmar gravação Command',
      corpo: { referencia: dados.referencia, fichaId: ficha.id, dados: alteracao, operacao: prev.operacao, confirmado: true },
    });
    assert.equal(conf.estado, 'aplicada');

    // Confere preservação de id, wa_lid, agendamentos, usuario_id/ultimo_sync_em e empresa 2 intacta
    const num = cDb.prepare(`SELECT * FROM whatsapp_allowed_numbers WHERE id='dda29baa-8a21-4643-a781-34ff56e8f014'`).get();
    assert.equal(num.wa_lid, '12345678901234@lid');
    assert.equal(num.cod_aprov_erp, 'AP01');
    assert.equal(num.modulo_compras, 1);
    assert.equal(num.modulo_financeiro, 1);
    const perm = cDb.prepare('SELECT * FROM protheus_web_user_permissions WHERE id=10').get();
    assert.equal(perm.usuario_id, 'USR001');
    assert.equal(perm.ultimo_sync_em, '2026-01-01T00:00:00Z');
    assert.equal(perm.filiais_permitidas_json, '[{"codigoProtheus":"01","filiais":["010101","010102"]}]');
    const rec = cDb.prepare(`SELECT * FROM scheduled_question_recipients WHERE numero_id='dda29baa-8a21-4643-a781-34ff56e8f014'`).get();
    assert.equal(rec.ativo, 1);
    const emp2 = cDb.prepare('SELECT * FROM whatsapp_allowed_numbers WHERE id=202').get();
    assert.equal(cDb.prepare('SELECT erp_id FROM whatsapp_allowed_numbers WHERE id=303').get().erp_id,'V003');
    assert.equal(cDb.prepare('SELECT filiais_permitidas_json FROM protheus_web_user_permissions WHERE id=30').get().filiais_permitidas_json,null);
    assert.equal(emp2.erp_id, 'V999');

    // Reversão
    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    const fichaRev = dados.pessoas[0];
    const prevRev = srv.executar(sessao, {
      empresa: '1',
      acao: 'Prévia de reversão Command',
      corpo: { referencia: dados.referencia, fichaId: fichaRev.id, retorno: conf.operacao },
    });
    const confRev = srv.executar(sessao, {
      empresa: '1',
      acao: 'Confirmar reversão Command',
      corpo: { referencia: dados.referencia, fichaId: fichaRev.id, retorno: conf.operacao, operacao: prevRev.operacao, confirmado: true },
    });
    assert.equal(confRev.estado, 'aplicada');
    const numRev = cDb.prepare(`SELECT * FROM whatsapp_allowed_numbers WHERE id='dda29baa-8a21-4643-a781-34ff56e8f014'`).get();
    assert.equal(numRev.cod_aprov_erp, null);
    assert.equal(numRev.modulo_compras, 0);
    assert.equal(cDb.prepare('SELECT filiais_permitidas_json FROM protheus_web_user_permissions WHERE id=10').get().filiais_permitidas_json, '[{"codigoProtheus":"01","filiais":["010101","010102","010103"]}]');

    const executar = (acao,corpo) => srv.executar(sessao,{empresa:'1',acao,corpo});
    function preparar() {
      const corpo = {referencia:executar('Listar').referencia,fichaId:ficha.id,dados:{cod_aprov_erp:'AP02'}};
      const {operacao} = executar('Prévia de gravação Command',corpo);
      return {...corpo,operacao,confirmado:true};
    }
    const concorrente = preparar();
    const transacao = cDb.transaction.bind(cDb);
    cDb.transaction = fn => {
      cDb.transaction = transacao;
      cDb.exec(`UPDATE whatsapp_allowed_numbers SET cod_aprov_erp='EXTERNO' WHERE id='dda29baa-8a21-4643-a781-34ff56e8f014'`);
      return transacao(fn);
    };
    assert.throws(()=>executar('Confirmar gravação Command',concorrente),{status:409});
    assert.equal(cDb.prepare(`SELECT cod_aprov_erp FROM whatsapp_allowed_numbers WHERE id='dda29baa-8a21-4643-a781-34ff56e8f014'`).get().cod_aprov_erp,'EXTERNO');

    // O banco de destino já confirmou. Falha uma vez ao registrar o evento no IAHub.
    const interrupcao = preparar();
    const evento = db.evento;
    db.evento = (...args) => {
      db.evento = evento;
      throw Error('interrupção simulada');
    };
    assert.throws(()=>executar('Confirmar gravação Command',interrupcao),/interrupção simulada/);
    assert.equal(executar('Confirmar gravação Command',interrupcao).repetida,true);
    assert.equal(cDb.prepare(`SELECT cod_aprov_erp FROM whatsapp_allowed_numbers WHERE id='dda29baa-8a21-4643-a781-34ff56e8f014'`).get().cod_aprov_erp,'AP02');

    // Retornar para Antigo desliga gravacaoCommand
    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    srv.executar(sessao, { empresa: '1', acao: 'Alterar chave', corpo: { referencia: dados.referencia, id: 'command-numeros', modo: 'antigo' } });
    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    assert.equal(dados.fase2.chaves.find(c => c.id === 'command-numeros').gravacaoCommand, false);
  } finally {
    srv.fechar();
    cDb.close();
  }
});
