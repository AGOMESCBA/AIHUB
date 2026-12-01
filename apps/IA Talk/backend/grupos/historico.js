'use strict';

// PROVA ISOLADA (Fase 1, especificação §1.5): quem pode ver o histórico corporativo de grupos e
// enviar por qual número. Não há rota usando este módulo: a regra de acesso (D11, acesso limitado
// de atendimentos compartilhados) e o contrato da API ainda estão pendentes. O esquema abaixo NÃO é
// migração; só os testes o aplicam, em banco temporário, junto com o de registro-grupo.js.
// Regra proposta (conservadora):
//  - usuário ativo, vínculo ativo com a empresa e empresa ativa;
//  - autorização explícita por número (canal_autorizacoes), não revogada; papel não concede nada;
//  - o número precisa ser da empresa (dono ou vinculado) e estar hoje no grupo (participa = 1);
//  - só aparecem as mensagens que um número autorizado ao usuário observou (o que só outro número
//    viu fica de fora: no número individual, isso é conteúdo de outra pessoa);
//  - enviar exige ver e enviar no MESMO número, que precisa estar no grupo.
// Tudo é conferido no banco a cada chamada (sem cache): revogar ou inativar vale na hora.

const { agora } = require('../ids');
const { ESQUEMA_ATUACAO_PROVA, aplicarEsquemaAtuacaoProva } = require('../atuacao');

// A tabela de autorizações é a do modelo híbrido (atuacao/index.js), POR EMPRESA: o mesmo número e o
// mesmo usuário em duas empresas têm autorizações independentes.
const ESQUEMA_ACESSO_PROVA = ESQUEMA_ATUACAO_PROVA;

function aplicarEsquemaAcessoProva(db) {
  aplicarEsquemaAtuacaoProva(db);
}

const LIMITE_MAXIMO = 200;

// Números pelos quais o usuário vê a conversa: autorização ativa, número da empresa da conversa e
// ainda no grupo. Vazio = sem acesso (e a conversa "não existe" para ele, como o 404 de hoje).
const SQL_CANAIS_VISIVEIS = `
  SELECT cc.canal_id FROM conversas_whatsapp cw
    JOIN empresas e ON e.id = cw.empresa_id AND e.situacao = 'ativa'
    JOIN membros mb ON mb.empresa_id = cw.empresa_id AND mb.usuario_id = ? AND mb.situacao = 'ativo'
    JOIN usuarios u ON u.id = mb.usuario_id AND u.situacao = 'ativo'
    JOIN conversa_canais cc ON cc.conversa_whatsapp_id = cw.id AND cc.participa = 1
    JOIN canal_autorizacoes ca ON ca.empresa_id = cw.empresa_id AND ca.canal_id = cc.canal_id AND ca.usuario_id = u.id
                              AND ca.pode_ver = 1 AND ca.revogada_em IS NULL
    JOIN canais c ON c.id = cc.canal_id
   WHERE cw.id = ? AND cw.empresa_id = ? AND cw.tipo = 'grupo' AND cw.importacao = 'corporativa'
     AND (c.empresa_dona_id = cw.empresa_id
          OR EXISTS (SELECT 1 FROM canal_empresas ce WHERE ce.canal_id = c.id AND ce.empresa_id = cw.empresa_id))`;

class HistoricoGrupos {
  constructor({ db }) {
    this.db = db;
  }

  // ── Autorizações (administração; tela e rotina ainda não decididas) ──────
  // Sempre numa empresa: conceder ou revogar numa não mexe na outra.
  conceder({ empresaId, canalId, usuarioId, podeVer = false, podeEnviar = false, por = null }) {
    this.db.prepare(`INSERT INTO canal_autorizacoes (empresa_id, canal_id, usuario_id, pode_ver, pode_enviar, concedida_por, concedida_em)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (empresa_id, canal_id, usuario_id) DO UPDATE SET pode_ver = excluded.pode_ver,
      pode_enviar = excluded.pode_enviar, concedida_por = excluded.concedida_por, concedida_em = excluded.concedida_em, revogada_em = NULL`)
      .run(empresaId, canalId, usuarioId, podeVer ? 1 : 0, podeEnviar ? 1 : 0, por, agora());
  }

  revogar({ empresaId, canalId, usuarioId }) {
    return this.db.prepare('UPDATE canal_autorizacoes SET revogada_em = ? WHERE empresa_id = ? AND canal_id = ? AND usuario_id = ? AND revogada_em IS NULL')
      .run(agora(), empresaId, canalId, usuarioId).changes;
  }

  // Inativação do consultor nesta empresa (§1.5): revoga as autorizações DELA; o histórico fica.
  revogarDoUsuario(usuarioId, empresaId) {
    return this.db.prepare('UPDATE canal_autorizacoes SET revogada_em = ? WHERE usuario_id = ? AND empresa_id = ? AND revogada_em IS NULL')
      .run(agora(), usuarioId, empresaId).changes;
  }

  // ── Consultas ───────────────────────────────────────────────────────────
  canaisVisiveis({ empresaId, usuarioId, conversaId }) {
    if (![empresaId, usuarioId, conversaId].every(v => typeof v === 'string' && v)) return [];
    return this.db.prepare(SQL_CANAIS_VISIVEIS).all(usuarioId, conversaId, empresaId).map(r => r.canal_id);
  }

  podeVer(ctx) {
    return this.canaisVisiveis(ctx).length > 0;
  }

  // Enviar pelo número escolhido: precisa poder ver por ele (logo, ele está no grupo e é da empresa)
  // e ter pode_enviar nele. Um número que só vê não envia; enviar por outro número não vale.
  podeEnviar({ empresaId, usuarioId, conversaId, canalId }) {
    if (typeof canalId !== 'string' || !canalId) return false;
    if (!this.canaisVisiveis({ empresaId, usuarioId, conversaId }).includes(canalId)) return false;
    return !!this.db.prepare(`SELECT 1 FROM canal_autorizacoes WHERE empresa_id = ? AND canal_id = ? AND usuario_id = ? AND pode_enviar = 1 AND revogada_em IS NULL`)
      .get(empresaId, canalId, usuarioId);
  }

  // Conversas de grupo da empresa que o usuário vê (sem conteúdo).
  listarConversas({ empresaId, usuarioId }) {
    if (![empresaId, usuarioId].every(v => typeof v === 'string' && v)) return [];
    const candidatas = this.db.prepare(`SELECT id, nome, grupo_ref FROM conversas_whatsapp
      WHERE empresa_id = ? AND tipo = 'grupo' AND importacao = 'corporativa' ORDER BY nome, id`).all(empresaId);
    return candidatas.map(cv => ({ ...cv, canais: this.canaisVisiveis({ empresaId, usuarioId, conversaId: cv.id }) }))
      .filter(cv => cv.canais.length);
  }

  // Mensagens em ordem (em, id), paginadas para trás a partir de `antes` ({ em, id } da última da
  // página anterior). Possíveis duplicatas aparecem as duas, marcadas: a tela decide como mostrar.
  // Devolve null se o usuário não vê a conversa (o chamador responde 404).
  listarMensagens({ empresaId, usuarioId, conversaId, antes = null, limite = 50 }) {
    const canais = this.canaisVisiveis({ empresaId, usuarioId, conversaId });
    if (!canais.length) return null;
    const n = Math.max(1, Math.min(LIMITE_MAXIMO, Number.isInteger(limite) ? limite : 50));
    const marcas = canais.map(() => '?').join(',');
    const corte = antes && typeof antes.em === 'string' && typeof antes.id === 'string';
    const linhas = this.db.prepare(`
      SELECT cm.id, cm.direcao, cm.origem, cm.autor_tipo, cm.autor_telefone, cm.autor_lid, cm.tipo, cm.texto, cm.em,
             cm.identificacao, cm.possivel_duplicata_de
        FROM conversa_mensagens cm
       WHERE cm.conversa_whatsapp_id = ?
         AND (EXISTS (SELECT 1 FROM mensagem_observacoes mo WHERE mo.conversa_mensagem_id = cm.id AND mo.canal_id IN (${marcas}))
           OR EXISTS (SELECT 1 FROM observacoes_sem_identificador os WHERE os.conversa_mensagem_id = cm.id AND os.canal_id IN (${marcas})))
         ${corte ? 'AND (cm.em < ? OR (cm.em = ? AND cm.id < ?))' : ''}
       ORDER BY cm.em DESC, cm.id DESC
       LIMIT ?`).all(conversaId, ...canais, ...canais, ...(corte ? [antes.em, antes.em, antes.id] : []), n + 1);
    const pagina = linhas.slice(0, n).reverse();
    // A marca só aponta para mensagem que o usuário também vê (senão revelaria o que outro número viu).
    const visivel = this.db.prepare(`SELECT 1 FROM conversa_mensagens cm WHERE cm.id = ? AND cm.conversa_whatsapp_id = ?
      AND (EXISTS (SELECT 1 FROM mensagem_observacoes mo WHERE mo.conversa_mensagem_id = cm.id AND mo.canal_id IN (${marcas}))
        OR EXISTS (SELECT 1 FROM observacoes_sem_identificador os WHERE os.conversa_mensagem_id = cm.id AND os.canal_id IN (${marcas})))`);
    for (const m of pagina) {
      if (m.possivel_duplicata_de && !visivel.get(m.possivel_duplicata_de, conversaId, ...canais, ...canais)) m.possivel_duplicata_de = null;
    }
    return { mensagens: pagina, mais: linhas.length > n, canais };
  }
}

module.exports = { HistoricoGrupos, aplicarEsquemaAcessoProva, ESQUEMA_ACESSO_PROVA };
