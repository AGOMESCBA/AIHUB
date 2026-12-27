'use strict';

// Proteção F13/N5: uma aplicação só lê a mensagem e o arquivo que são dela. Por empresa, em três estados:
//   desligado  como sempre: qualquer aplicação da empresa lê, se souber o identificador
//   observar   como sempre, mas conta o que SERIA recusado
//   ligado     responde como se não existisse, e conta
// É dela: a mensagem que enviou; a conversa que atende, que atendeu por último ou que tem referência
// sua; o arquivo que recebeu por webhook (midia_entregas: o arquivo do consultor não tem conversa).

const { agora } = require('../ids');

const ESTADOS = ['desligado', 'observar', 'ligado'];
const DIAS_GUARDADOS = 90;

function configuracao(db, empresaId) {
  return db.prepare('SELECT estado, atualizado_em FROM protecao_leitura WHERE empresa_id = ?').get(empresaId) || { estado: 'desligado', atualizado_em: null };
}

const _ehDaConversa = (cv, aplicacaoId) => cv.automacao_aplicacao_id === aplicacaoId || cv.automacao_ultima_aplicacao_id === aplicacaoId;

/** Mesma regra para todas as leituras por conversa da API. */
function conversaEhDaAplicacao(db, cv, aplicacaoId) {
  return !!cv && !!aplicacaoId && (_ehDaConversa(cv, aplicacaoId)
    || !!db.prepare('SELECT 1 FROM conversa_referencias WHERE conversa_id = ? AND aplicacao_id = ?').get(cv.id, aplicacaoId));
}

function _algumaConversa(db, app, sqlIds, id) {
  return db.prepare(`SELECT c.id, c.automacao_aplicacao_id, c.automacao_ultima_aplicacao_id FROM conversas c
    WHERE c.empresa_id = @empresa AND c.id IN (${sqlIds})`).all({ empresa: app.empresaId, id })
    .some(cv => conversaEhDaAplicacao(db, cv, app.aplicacaoId));
}

function mensagemEhDaAplicacao(db, app, m) {
  return m.aplicacao_id === app.aplicacaoId || _algumaConversa(db, app,
    'SELECT conversa_id FROM conversa_itens WHERE mensagem_id = @id UNION SELECT atendimento_id FROM conversa_mensagens WHERE mensagem_id = @id', m.id);
}

function midiaEhDaAplicacao(db, app, md) {
  return !!db.prepare(`SELECT 1 FROM midia_entregas WHERE midia_id = @md AND aplicacao_id = @app
      UNION ALL SELECT 1 FROM mensagens WHERE midia_id = @md AND aplicacao_id = @app LIMIT 1`).get({ md: md.id, app: app.aplicacaoId })
    || _algumaConversa(db, app, `SELECT conversa_id FROM midias WHERE id = @id UNION SELECT conversa_id FROM conversa_itens WHERE midia_id = @id
      UNION SELECT atendimento_id FROM conversa_mensagens WHERE midia_id = @id`, md.id);
}

/** Leitura de recurso de outra aplicação deve ser recusada? Conta a ocorrência, sem o identificador lido. */
function recusar(db, app, operacao, ehDela) {
  const { estado } = configuracao(db, app.empresaId);
  if (estado === 'desligado' || ehDela()) return false;
  try {
    const em = agora();
    const r = db.prepare(`INSERT INTO protecao_leitura_contagem (empresa_id, aplicacao_id, operacao, estado, dia, total, ultima_em)
      VALUES (?, ?, ?, ?, ?, 1, ?) ON CONFLICT (empresa_id, aplicacao_id, operacao, estado, dia)
      DO UPDATE SET total = total + 1, ultima_em = excluded.ultima_em RETURNING total`).get(app.empresaId, app.aplicacaoId, operacao, estado, em.slice(0, 10), em);
    if (r.total === 1) db.prepare('DELETE FROM protecao_leitura_contagem WHERE dia < ?').run(new Date(Date.now() - DIAS_GUARDADOS * 86400000).toISOString().slice(0, 10));
  } catch (err) { console.error(`[IA Talk] Leitura entre aplicações não contada: ${err.message}`); }
  return estado === 'ligado';
}

/** Guarda a quem o arquivo foi entregue. Roda junto da gravação do evento. */
function registrarEntrega(db, midiaId, aplicacaoId) {
  db.prepare('INSERT OR IGNORE INTO midia_entregas (midia_id, aplicacao_id) SELECT id, ? FROM midias WHERE id = ?').run(aplicacaoId, midiaId);
}

function paraTela(db, empresaId) {
  const desde = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
  const c = configuracao(db, empresaId);
  return {
    estado: c.estado, atualizado_em: c.atualizado_em,
    ocorrencias: db.prepare(`SELECT a.nome AS aplicacao, o.operacao, o.estado, SUM(o.total) AS total, MAX(o.ultima_em) AS ultima_em
      FROM protecao_leitura_contagem o JOIN aplicacoes a ON a.id = o.aplicacao_id
      WHERE o.empresa_id = ? AND o.dia >= ? GROUP BY o.aplicacao_id, o.operacao, o.estado ORDER BY total DESC LIMIT 50`).all(empresaId, desde),
    // Recebe mensagens por webhook, mas não pode baixar os arquivos: hoje outra aplicação pode estar baixando por ela.
    sem_leitura: db.prepare(`SELECT nome FROM aplicacoes WHERE empresa_id = ? AND situacao = 'ativa' AND webhook_ativo = 1 AND webhook_url IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM json_each(aplicacoes.escopos) WHERE value = 'mensagens:ler') ORDER BY nome`).all(empresaId).map(a => a.nome),
  };
}

function salvar(db, empresaId, estado, usuarioId) {
  db.prepare(`INSERT INTO protecao_leitura (empresa_id, estado, atualizado_em, atualizado_por) VALUES (?, ?, ?, ?)
    ON CONFLICT (empresa_id) DO UPDATE SET estado = excluded.estado, atualizado_em = excluded.atualizado_em, atualizado_por = excluded.atualizado_por`)
    .run(empresaId, estado, agora(), usuarioId || null);
}

module.exports = { ESTADOS, conversaEhDaAplicacao, mensagemEhDaAplicacao, midiaEhDaAplicacao, recusar, registrarEntrega, paraTela, salvar };
