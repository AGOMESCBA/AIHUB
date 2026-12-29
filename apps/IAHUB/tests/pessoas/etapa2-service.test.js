'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const SQLite = require('better-sqlite3');
const { central } = require('../../backend/pessoas/central');
const { abrirDestino } = require('../../backend/pessoas/destino');

function criarDbsService() {
  const pDb = new SQLite(':memory:');
  pDb.exec(`
    CREATE TABLE platform_whatsapp_identities (
      id TEXT PRIMARY KEY, empresa_id INTEGER NOT NULL, nome TEXT, numero TEXT, numero_normalizado TEXT,
      observacoes TEXT, ativo INTEGER DEFAULT 1, metadata_json TEXT, criado_em TEXT, atualizado_em TEXT
    );
    CREATE TABLE platform_identity_roles (
      id TEXT PRIMARY KEY, identity_id TEXT NOT NULL, empresa_id INTEGER NOT NULL, sistema TEXT NOT NULL,
      modulo TEXT NOT NULL, papel TEXT, codigo_identidade TEXT, liberado INTEGER DEFAULT 1,
      metadata_json TEXT, origem_sistema TEXT, origem_id TEXT, criado_em TEXT, atualizado_em TEXT
    );
  `);
  const sDb = new SQLite(':memory:');
  sDb.exec(`
    CREATE TABLE consultores (
      id TEXT PRIMARY KEY, usuario_id_iahub INTEGER, empresa_id INTEGER NOT NULL, id_softexpert TEXT,
      telefone TEXT, ativo INTEGER DEFAULT 1, pre_analise_automatica INTEGER DEFAULT 1,
      pre_analise_pessoal INTEGER, criado_em TEXT, atualizado_em TEXT
    );
    CREATE UNIQUE INDEX idx_svc_consultores_usuario_empresa ON consultores(usuario_id_iahub,empresa_id) WHERE usuario_id_iahub IS NOT NULL;
    CREATE INDEX idx_svc_consultores_empresa_softexpert ON consultores(empresa_id,id_softexpert) WHERE id_softexpert IS NOT NULL;
    CREATE UNIQUE INDEX idx_svc_consultores_empresa_telefone ON consultores(empresa_id,telefone) WHERE telefone IS NOT NULL;
  `);

  pDb.prepare(`INSERT INTO platform_whatsapp_identities VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run('id-1', 1, 'Analista Um', '5511988881111', '5511988881111', '', 1,
      JSON.stringify({ iaService: { papel: 'analista', idSoftexpert: 'SE-100', usuarioIdIahub: 10, preAnaliseAutomatica: true, estiloResposta: 'NATURAL' } }),
      '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
  pDb.prepare(`INSERT INTO platform_identity_roles VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('role-svc-1', 'id-1', 1, 'ia-service', 'chat-web', 'analista', 'SE-100', 1,
      JSON.stringify({ idSoftexpert: 'SE-100', preAnaliseAutomatica: true, usuarioIdIahub: 10 }), null, null, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
  pDb.exec("UPDATE platform_identity_roles SET origem_sistema='legado',origem_id='teste' WHERE id='role-svc-1'");
  // Outro papel (IA Command) que NÃO deve ser tocado
  pDb.prepare(`INSERT INTO platform_identity_roles VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('role-cmd-1', 'id-1', 1, 'ia-command', 'financeiro', 'vendedor', 'V01', 1, '{}', null, null, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
  pDb.prepare(`INSERT INTO platform_whatsapp_identities VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run('id-2', 1, 'Analista Dois', '5511988882222', '5511988882222', '', 1,
      JSON.stringify({ iaService: { papel: 'analista', idSoftexpert: 'SE-200', usuarioIdIahub: 20 } }),
      '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');

  sDb.prepare(`INSERT INTO consultores VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run('cons-fixo-1', 10, 1, 'SE-100', '+55 (11) 98888-1111', 1, 1, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');

  return { pDb, sDb };
}

test('Etapa 2 · IA Service: gravação, preservação de consultor/IA Command, unicidade e reversão', () => {
  const { pDb, sDb } = criarDbsService();
  const db = abrirDestino(false);
  const base = {
    empresa: '1',
    nome: 'Empresa Um',
    produtos: ['IA Service'],
    registros: [
      {
        empresa: '1',
        sistema: 'IA Service',
        entidade: 'platform_identity_roles',
        id: 'role-svc-1',
        versao: 1,
        ativo: true,
        nome: 'Analista Um',
        telefone: '5511988881111',
        tipos: ['Colaboradores'],
        campos: {
          'Analista e SoftExpert': { Papel: 'analista', 'ID SoftExpert': 'SE-100', 'Chat web': 'Ativo', 'Usuário IAHub': '10', 'Pré-análise': 'Sim' },
          Grupos: { Participação: '—' },
          Preferências: { Resposta: 'NATURAL' },
        },
      },
    ],
  };

  const srv = central(
    [{ base, catalogoService:{usuarios:[{id:'10',nome:'Teste'},{id:'20',nome:'Outro'}],grupos:[]}, indisponiveis: [], provas: new Map(), exclusivas: new Set(['1|IA Service|platform_whatsapp_identities|id-1']) }],
    null,
    db,
    { somenteImportados: true, getPlatformDb: () => pDb, getServiceDb: () => sDb }
  );
  const sessao = { autor: 'IAHub #1', usuarioId: 1, sistema: 'ia-service', escopos: new Map([['1', { total: true }]]) };

  try {
    const ini = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    srv.executar(sessao, { empresa: '1', acao: 'Importar seleção', corpo: { referencia: ini.referencia, sistema: 'IA Service', todos: true } });

    let dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    const chaveSvc = dados.fase2.chaves.find(c => c.id === 'service-numeros');
    assert.equal(chaveSvc.modo, 'antigo');
    assert.equal(chaveSvc.gravacaoService, false);

    // Liga chave e gravação Service
    srv.executar(sessao, { empresa: '1', acao: 'Alterar chave', corpo: { referencia: dados.referencia, id: 'service-numeros', modo: 'novo' } });
    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    srv.executar(sessao, { empresa: '1', acao: 'Alterar gravação Service', corpo: { referencia: dados.referencia, id: 'service-numeros', ligada: true, confirmado: true } });

    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    const ficha = dados.pessoas[0];

    // Impede duplicar usuarioIdIahub=20 já usado por id-2
    assert.throws(() => srv.executar(sessao, {
      empresa: '1',
      acao: 'Prévia de gravação Service',
      corpo: { referencia: dados.referencia, fichaId: ficha.id, dados: { idSoftexpert: 'SE-101', papel: 'gestor', usuarioIdIahub: 20 } },
    }), err => err.status === 409);

    assert.throws(() => srv.executar(sessao,{empresa:'1',acao:'Prévia de gravação Service',
      corpo:{referencia:dados.referencia,fichaId:ficha.id,dados:{usuarioIdIahub:999}}}),{status:409});
    // FINAL-02 · A v53 permite repetir o ID SoftExpert para telefones distintos.
    sDb.prepare('INSERT INTO consultores VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run('cons-outro', 30, 1, 'SE-101', '5511977773333', 1, 0, 1, '2026-01-01', '2026-01-01');
    const outro = () => sDb.prepare("SELECT * FROM consultores WHERE id='cons-outro'").get();
    const originalOutro = outro();

    // Prévia e confirmação válidas
    const nova = { idSoftexpert: 'SE-101', papel: 'gestor', email: 'analista1@teste.local', preAnaliseAutomatica: false, estiloResposta: 'ORIGINAL', liberado: true, usuarioIdIahub: 10 };
    const prev = srv.executar(sessao, {
      empresa: '1',
      acao: 'Prévia de gravação Service',
      corpo: { referencia: dados.referencia, fichaId: ficha.id, dados: nova },
    });
    const conf = srv.executar(sessao, {
      empresa: '1',
      acao: 'Confirmar gravação Service',
      corpo: { referencia: dados.referencia, fichaId: ficha.id, dados: nova, operacao: prev.operacao, confirmado: true },
    });
    assert.equal(conf.estado, 'aplicada');

    // Verifica preservação de consultores.id, pre_analise_pessoal=0 e role do IA Command
    const cons = sDb.prepare('SELECT * FROM consultores WHERE id=?').get('cons-fixo-1');
    assert.equal(cons.id_softexpert, 'SE-101');
    assert.deepEqual(outro(), originalOutro);
    assert.equal(cons.pre_analise_pessoal, 0);
    const origem = () => pDb.prepare("SELECT origem_sistema,origem_id FROM platform_identity_roles WHERE id='role-svc-1'").get();
    assert.deepEqual(origem(),{origem_sistema:null,origem_id:null});
    assert.equal(cons.telefone,'5511988881111');
    assert.equal(cons.pre_analise_automatica, 0);
    const roleCmd = pDb.prepare('SELECT * FROM platform_identity_roles WHERE id=?').get('role-cmd-1');
    assert.equal(roleCmd.papel, 'vendedor');
    assert.equal(roleCmd.codigo_identidade, 'V01');

    // Reversão
    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    const fichaRev = dados.pessoas[0];
    assert.equal(fichaRev.reverterService, conf.operacao);
    const prevRev = srv.executar(sessao, {
      empresa: '1',
      acao: 'Prévia de reversão Service',
      corpo: { referencia: dados.referencia, fichaId: fichaRev.id, retorno: conf.operacao },
    });
    const confRev = srv.executar(sessao, {
      empresa: '1',
      acao: 'Confirmar reversão Service',
      corpo: { referencia: dados.referencia, fichaId: fichaRev.id, retorno: conf.operacao, operacao: prevRev.operacao, confirmado: true },
    });
    assert.equal(confRev.estado, 'aplicada');
    assert.deepEqual(origem(),{origem_sistema:'legado',origem_id:'teste'});
    assert.equal(sDb.prepare("SELECT telefone FROM consultores WHERE id='cons-fixo-1'").get().telefone,'+55 (11) 98888-1111');
    assert.equal(sDb.prepare('SELECT id_softexpert FROM consultores WHERE id=?').get('cons-fixo-1').id_softexpert, 'SE-100');

    assert.equal(sDb.prepare("SELECT atualizado_em FROM consultores WHERE id='cons-fixo-1'").get().atualizado_em,'2026-01-01T00:00:00Z');

    assert.deepEqual(outro(), originalOutro);

    // Quando a identidade não possuía consultor, desfazer deve remover a inclusão.
    sDb.prepare('DELETE FROM consultores WHERE id=?').run('cons-fixo-1');
    const executar = (acao, corpo) => srv.executar(sessao,{empresa:'1',acao,corpo});
    const edicao = {referencia:executar('Listar').referencia, fichaId:ficha.id, dados:{email:'novo@teste.local'}};
    const pre = executar('Prévia de gravação Service',edicao);
    const feito = executar('Confirmar gravação Service',{...edicao,operacao:pre.operacao,confirmado:true});
    assert.equal(sDb.prepare('SELECT usuario_id_iahub FROM consultores WHERE empresa_id=1 AND id=?').get('id-1').usuario_id_iahub,10);
    const volta = {referencia:executar('Listar').referencia, fichaId:ficha.id, retorno:feito.operacao};
    const restaurar = executar('Prévia de reversão Service',volta);
    executar('Confirmar reversão Service',{...volta,operacao:restaurar.operacao,confirmado:true});
    assert.equal(sDb.prepare('SELECT count(*) AS n FROM consultores WHERE empresa_id=1').get().n,1);
    assert.deepEqual(outro(), originalOutro);

    // Retornar para Antigo desliga gravacaoService
    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    srv.executar(sessao, { empresa: '1', acao: 'Alterar chave', corpo: { referencia: dados.referencia, id: 'service-numeros', modo: 'antigo' } });
    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    assert.equal(dados.fase2.chaves.find(c => c.id === 'service-numeros').gravacaoService, false);
  } finally {
    srv.fechar();
    pDb.close();
    sDb.close();
  }
});
