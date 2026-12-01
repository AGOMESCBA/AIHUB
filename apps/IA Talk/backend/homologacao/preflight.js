'use strict';

// Inspeção somente leitura para o gate da primeira homologação. Não aplica migration,
// não corrige dados e não abre conexão: o chamador entrega um banco já aberto.

function tabelaExiste(db, nome) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(nome);
}

function ids(linhas, campo = 'id') {
  return linhas.map(l => l[campo]);
}

function avaliar(db) {
  const bloqueios = [];
  const avisos = [];
  const adicionar = (codigo, mensagem, linhas = [], campo = 'id') => {
    if (linhas.length) bloqueios.push({ codigo, mensagem, quantidade: linhas.length, ids: ids(linhas, campo) });
  };

  if (!tabelaExiste(db, 'talk_migracoes')) {
    return { pronto: false, versao: 0, bloqueios: [{ codigo: 'schema_ausente', mensagem: 'O banco não possui o controle de migrations.', quantidade: 1, ids: [] }], avisos, resumo: {} };
  }
  const versao = db.prepare('SELECT COALESCE(MAX(versao), 0) AS n FROM talk_migracoes').get().n;
  const migration16 = !!db.prepare('SELECT 1 FROM talk_migracoes WHERE versao = 16').get();
  if (!migration16 || !tabelaExiste(db, 'canal_autorizacoes') || !tabelaExiste(db, 'canal_setores')) {
    return { pronto: false, versao, bloqueios: [{ codigo: 'migration_16_pendente', mensagem: 'A migration 16 ainda não está integralmente aplicada.', quantidade: 1, ids: [] }], avisos, resumo: {} };
  }
  const migration18 = !!db.prepare('SELECT 1 FROM talk_migracoes WHERE versao = 18').get();
  if (!migration18 || !tabelaExiste(db, 'grupo_autorizacoes') || !db.prepare("SELECT 1 FROM pragma_table_info('conversa_itens') WHERE name = 'grupo_nao_lida'").get()) {
    return { pronto: false, versao, bloqueios: [{ codigo: 'migration_18_pendente', mensagem: 'A migration 18 ainda não está integralmente aplicada.', quantidade: 1, ids: [] }], avisos, resumo: {} };
  }

  adicionar('individual_sem_titular_ativo', 'Número individual sem titular ativo na empresa atendida.', db.prepare(`
    SELECT c.id FROM canais c
    LEFT JOIN usuarios u ON u.id = c.titular_usuario_id AND u.situacao = 'ativo'
    LEFT JOIN membros mb ON mb.usuario_id = c.titular_usuario_id AND mb.empresa_id = c.atendimento_empresa_id AND mb.situacao = 'ativo'
    WHERE c.tipo_numero = 'individual' AND (c.titular_usuario_id IS NULL OR u.id IS NULL OR mb.usuario_id IS NULL)
    ORDER BY c.id`).all());

  adicionar('individual_multiempresa', 'Número individual associado a mais de uma empresa.', db.prepare(`
    WITH empresas_canal AS (
      SELECT id AS canal_id, empresa_dona_id AS empresa_id FROM canais
      UNION
      SELECT canal_id, empresa_id FROM canal_empresas
    )
    SELECT c.id FROM canais c JOIN empresas_canal ec ON ec.canal_id = c.id
    WHERE c.tipo_numero = 'individual' GROUP BY c.id HAVING COUNT(DISTINCT ec.empresa_id) > 1
    ORDER BY c.id`).all());

  adicionar('individual_em_aplicacao', 'Número individual autorizado para aplicação integrada.', db.prepare(`
    SELECT DISTINCT c.id FROM canais c JOIN aplicacao_canais ac ON ac.canal_id = c.id
    WHERE c.tipo_numero = 'individual' ORDER BY c.id`).all());

  adicionar('envio_sem_visualizacao', 'Autorização permite enviar sem permitir visualizar.', db.prepare(`
    SELECT empresa_id || ':' || canal_id || ':' || usuario_id AS id FROM canal_autorizacoes
    WHERE revogada_em IS NULL AND pode_enviar = 1 AND pode_ver = 0 ORDER BY id`).all());

  adicionar('titular_sem_autorizacao', 'Titular não possui autorização ativa para ver e enviar.', db.prepare(`
    SELECT c.id FROM canais c LEFT JOIN canal_autorizacoes ca
      ON ca.empresa_id = c.atendimento_empresa_id AND ca.canal_id = c.id
      AND ca.usuario_id = c.titular_usuario_id AND ca.revogada_em IS NULL
      AND ca.pode_ver = 1 AND ca.pode_enviar = 1 AND ca.origem = 'titular'
    WHERE c.tipo_numero = 'individual' AND ca.usuario_id IS NULL ORDER BY c.id`).all());

  adicionar('institucional_com_titular', 'Número institucional mantém titular indevidamente.', db.prepare(`
    SELECT id FROM canais WHERE tipo_numero = 'institucional' AND titular_usuario_id IS NOT NULL ORDER BY id`).all());

  adicionar('setor_fora_da_empresa', 'Setor habilitado no número pertence a outra empresa.', db.prepare(`
    SELECT cs.canal_id || ':' || cs.setor_id AS id FROM canal_setores cs JOIN setores s ON s.id = cs.setor_id
    WHERE s.empresa_id <> cs.empresa_id ORDER BY id`).all());

  if (tabelaExiste(db, 'conversas_whatsapp') && tabelaExiste(db, 'conversa_canais')
      && db.prepare("SELECT 1 FROM pragma_table_info('conversa_canais') WHERE name = 'observa'").get()) {
    adicionar('grupo_ativo_sem_numero_habilitado', 'Grupo corporativo ativo sem número participante habilitado para observação.', db.prepare(`
      SELECT cw.id FROM conversas_whatsapp cw
      WHERE cw.tipo = 'grupo' AND cw.importacao = 'corporativa' AND cw.situacao = 'ativa'
        AND NOT EXISTS (SELECT 1 FROM conversa_canais cc WHERE cc.conversa_whatsapp_id = cw.id
          AND cc.participa = 1 AND cc.observa = 1)
      ORDER BY cw.id`).all());
  }

  const fk = db.prepare('PRAGMA foreign_key_check').all();
  if (fk.length) bloqueios.push({ codigo: 'chave_estrangeira_invalida', mensagem: 'O banco possui referências inválidas.', quantidade: fk.length, ids: fk.map(r => `${r.table}:${r.rowid}`) });

  const compartilhados = db.prepare("SELECT id FROM canais WHERE uso = 'compartilhado' ORDER BY id").all();
  if (compartilhados.length) avisos.push({ codigo: 'compartilhado_fora_do_piloto', mensagem: 'Canais compartilhados ficam fora da primeira homologação.', quantidade: compartilhados.length, ids: ids(compartilhados) });

  const resumo = {
    canais_institucionais: db.prepare("SELECT COUNT(*) AS n FROM canais WHERE tipo_numero = 'institucional'").get().n,
    canais_individuais: db.prepare("SELECT COUNT(*) AS n FROM canais WHERE tipo_numero = 'individual'").get().n,
    aplicacoes_com_canal: db.prepare('SELECT COUNT(DISTINCT aplicacao_id) AS n FROM aplicacao_canais').get().n,
    conversas_abertas: db.prepare("SELECT COUNT(*) AS n FROM conversas WHERE situacao = 'aberta'").get().n,
  };
  return { pronto: bloqueios.length === 0, versao, bloqueios, avisos, resumo };
}

module.exports = { avaliar };
