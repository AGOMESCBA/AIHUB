'use strict';

// Webhooks do IA Talk para o consumidor (contratos.md §6, C4) — J2A Consultoria.
//
// Enfileira eventos na tabela webhook_eventos (migração 26) dentro da transação de quem
// chama: o evento só existe se o fato que o gerou foi gravado. A entrega fica com
// webhooks/despachante.js. Pelo menos uma vez; o consumidor deduplica por X-Talk-Evento-Id.
//
// Só enfileira para aplicação ativa, com webhook ligado, URL e segredo, e autorizada no canal.
// Sem isso nada é gravado (o recurso nasce desligado: webhook_ativo = 0 por padrão).

const { novoId, agora } = require('../ids');
const leituraAplicacoes = require('../acesso/leitura-aplicacoes');

/**
 * A aplicação pode receber eventos deste canal agora?
 * @returns {boolean}
 */
function aplicacaoPronta(db, { aplicacaoId, empresaId, canalId }) {
  if (!aplicacaoId || !empresaId || !canalId) return false;
  return !!db.prepare(`SELECT 1 FROM aplicacoes a JOIN aplicacao_canais ac ON ac.aplicacao_id = a.id AND ac.canal_id = ?
      WHERE a.id = ? AND a.empresa_id = ? AND a.situacao = 'ativa' AND a.webhook_ativo = 1
        AND a.webhook_url IS NOT NULL AND a.webhook_segredo_cifrado IS NOT NULL`).get(canalId, aplicacaoId, empresaId);
}

/**
 * Grava um evento para entrega. Repetir a mesma chave para a mesma aplicação não duplica.
 * @param {object} p
 * @param {string} p.aplicacaoId
 * @param {string} p.empresaId
 * @param {string} p.tipo um de TIPOS_EVENTO_WEBHOOK (contratos/index.js)
 * @param {string} p.chave identifica a origem (ex.: `mensagem:<canal>:<id do provedor>`)
 * @param {string|null} p.conversaId ordem de entrega garantida só dentro da conversa
 * @param {object} p.dados conteúdo de `dados` no corpo
 * @returns {string|null} id do evento novo ou null se já existia
 */
function enfileirar(db, { aplicacaoId, empresaId, tipo, chave, conversaId = null, dados }) {
  const id = novoId('evento');
  const t = agora();
  const corpo = JSON.stringify({ id, tipo, em: t, dados });
  const r = db.prepare(`INSERT OR IGNORE INTO webhook_eventos (id, aplicacao_id, empresa_id, tipo, chave, conversa_id, corpo, proxima_em, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, aplicacaoId, empresaId, tipo, String(chave).slice(0, 300), conversaId, corpo, t, t);
  if (r.changes && dados?.mensagem?.midia?.id) leituraAplicacoes.registrarEntrega(db, dados.mensagem.midia.id, aplicacaoId);
  return r.changes ? id : null;
}

module.exports = { aplicacaoPronta, enfileirar };
