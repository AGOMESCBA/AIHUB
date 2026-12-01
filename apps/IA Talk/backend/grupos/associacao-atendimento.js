'use strict';

// Ponte entre a conversa canônica do WhatsApp e a linha do tempo da Central.
// Não cria atendimento por inferência: uma mensagem só entra automaticamente quando existe
// exatamente um atendimento aberto do mesmo participante no mesmo grupo.

const { novoId, agora } = require('../ids');
const { erro } = require('../erros');
const repo = require('../atendimento/repositorio');
const grupos = require('../grupos-corporativos');

function mensagem(db, id) {
  return db.prepare(`SELECT cm.*, cw.empresa_id FROM conversa_mensagens cm
    JOIN conversas_whatsapp cw ON cw.id = cm.conversa_whatsapp_id
    WHERE cm.id = ? AND cw.tipo = 'grupo'`).get(id) || null;
}

function candidatos(db, cm) {
  if (!cm.autor_telefone) return [];
  return db.prepare(`SELECT a.id FROM conversas a
    JOIN contatos ct ON ct.id = a.contato_id
    WHERE a.empresa_id = ? AND a.conversa_whatsapp_id = ? AND a.situacao = 'aberta'
      AND ct.telefone = ? ORDER BY a.aberta_em, a.id`).all(cm.empresa_id, cm.conversa_whatsapp_id, cm.autor_telefone);
}

function ligar(db, cm, atendimentoId, estado = 'automatica', usuarioId = null) {
  const existente = db.prepare('SELECT id, conversa_id, grupo_nao_lida FROM conversa_itens WHERE conversa_mensagem_id = ?').get(cm.id);
  if (existente) {
    if (existente.conversa_id !== atendimentoId) {
      if (existente.grupo_nao_lida === null && cm.direcao === 'entrada') throw erro('conflito', 'Marque o atendimento de origem como lido antes de mover esta mensagem anterior à atualização.');
      db.prepare('UPDATE conversa_itens SET conversa_id = ? WHERE id = ?').run(atendimentoId, existente.id);
      if (existente.grupo_nao_lida === 1) {
        db.prepare('UPDATE conversas SET nao_lidas = MAX(0, nao_lidas - 1) WHERE id = ?').run(existente.conversa_id);
        db.prepare('UPDATE conversas SET nao_lidas = nao_lidas + 1 WHERE id = ?').run(atendimentoId);
      }
    }
  } else {
    const participante = cm.autor_telefone
      ? db.prepare('SELECT id, nome FROM contatos WHERE empresa_id = ? AND telefone = ?').get(cm.empresa_id, cm.autor_telefone)
      : null;
    db.prepare(`INSERT INTO conversa_itens
      (id, conversa_id, categoria, direcao, autor_tipo, autor_id, autor_nome, tipo, texto, midia_id, em, conversa_mensagem_id, grupo_nao_lida)
      VALUES (?, ?, 'mensagem', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`) 
      .run(novoId('item'), atendimentoId, cm.direcao,
        cm.direcao === 'entrada' ? 'contato' : 'sistema', participante?.id || null,
        participante?.nome || (cm.direcao === 'entrada' ? 'Participante do grupo' : 'WhatsApp'),
        cm.tipo, cm.texto, cm.midia_id, cm.em, cm.id, cm.direcao === 'entrada' ? 1 : 0);
  }
  db.prepare(`UPDATE conversa_mensagens SET atendimento_id = ?, associacao = ?, associada_por = ?, associada_em = ? WHERE id = ?`)
    .run(atendimentoId, estado, usuarioId, agora(), cm.id);
  db.prepare(`UPDATE conversas SET atualizada_em = CASE WHEN atualizada_em < ? THEN ? ELSE atualizada_em END,
    nao_lidas = nao_lidas + ? WHERE id = ?`).run(cm.em, cm.em, !existente && cm.direcao === 'entrada' ? 1 : 0, atendimentoId);
  return { estado, atendimentoId };
}


/** Associa uma mensagem recém-persistida. É idempotente. */
function associarRecebida(db, conversaMensagemId) {
  const cm = mensagem(db, conversaMensagemId);
  if (!cm) return { estado: 'ignorada' };
  if (cm.atendimento_id) return { estado: cm.associacao, atendimentoId: cm.atendimento_id };
  if (cm.direcao !== 'entrada' || cm.associacao === 'sem_atendimento') return { estado: cm.associacao };
  const achados = candidatos(db, cm);
  if (achados.length === 1 && cm.possivel_duplicata_de) {
    const outra = db.prepare('SELECT atendimento_id FROM conversa_mensagens WHERE id = ? AND conversa_whatsapp_id = ?').get(cm.possivel_duplicata_de, cm.conversa_whatsapp_id);
    if (outra?.atendimento_id === achados[0].id) {
      db.prepare("UPDATE conversa_mensagens SET associacao = 'ambigua' WHERE id = ?").run(cm.id);
      return { estado: 'ambigua', candidatos: [achados[0].id] };
    }
  }
  if (achados.length === 1) return ligar(db, cm, achados[0].id);
  const estado = achados.length > 1 ? 'ambigua' : 'pendente';
  if (cm.associacao !== estado) db.prepare('UPDATE conversa_mensagens SET associacao = ? WHERE id = ?').run(estado, cm.id);
  return { estado, candidatos: achados.map(x => x.id) };
}

/**
 * Abre explicitamente o atendimento de um participante do grupo. A interface/rota escolhe
 * participante, setor e número; esta função revalida tudo no banco e não concede permissões.
 */
function abrir(db, { empresaId, usuarioId }, conversaId, { participanteId, setorId, canalId }) {
  const cw = db.prepare(`SELECT * FROM conversas_whatsapp WHERE id = ? AND empresa_id = ? AND tipo = 'grupo'
    AND importacao = 'corporativa' AND situacao = 'ativa'`).get(conversaId, empresaId);
  if (!cw || !grupos.permissoes(db, { empresaId, usuarioId, conversaId }).ver) throw erro('nao_encontrado', 'Grupo não encontrado.');
  const participante = db.prepare(`SELECT * FROM grupo_participantes WHERE id = ? AND conversa_whatsapp_id = ? AND saiu_em IS NULL`)
    .get(participanteId, conversaId);
  if (!participante) throw erro('requisicao_invalida', 'Escolha um participante ativo deste grupo.');
  if (!participante.telefone) throw erro('conflito', 'Este participante ainda não tem telefone resolvido; aguarde a identificação pelo WhatsApp.');
  const setor = db.prepare(`SELECT s.id, s.nome FROM grupo_setores gs JOIN setores s ON s.id = gs.setor_id
    WHERE gs.conversa_whatsapp_id = ? AND gs.empresa_id = ? AND s.id = ? AND s.situacao = 'ativo'`).get(conversaId, empresaId, setorId);
  if (!setor) throw erro('requisicao_invalida', 'Escolha um setor habilitado para este grupo.');
  const canal = db.prepare(`SELECT c.id FROM conversa_canais cc JOIN canais c ON c.id = cc.canal_id
    WHERE cc.conversa_whatsapp_id = ? AND c.id = ? AND cc.participa = 1 AND cc.observa = 1 AND c.ligado = 1
      AND (c.empresa_dona_id = ? OR EXISTS (SELECT 1 FROM canal_empresas ce WHERE ce.canal_id = c.id AND ce.empresa_id = ?))`)
    .get(conversaId, canalId, empresaId, empresaId);
  if (!canal) throw erro('requisicao_invalida', 'Escolha um número participante e habilitado para este grupo.');

  return db.transaction(() => {
    const contato = repo.acharOuCriarContato(db, empresaId, participante.telefone, { nome: participante.nome || undefined });
    const existente = db.prepare(`SELECT id FROM conversas WHERE empresa_id = ? AND conversa_whatsapp_id = ?
      AND contato_id = ? AND situacao = 'aberta'`).get(empresaId, conversaId, contato.id);
    if (existente) return { atendimentoId: existente.id, estado: 'existente' };
    const ocupada = repo.conversaAbertaDoContato(db, canalId, contato.id);
    if (ocupada) throw erro('conflito', 'Este participante já possui outro atendimento aberto neste número.', { detalhe: { conversa_id: ocupada.id } });
    const atendimentoId = repo.criarConversa(db, { empresaId, canalId, contatoId: contato.id, setorId });
    db.prepare('UPDATE conversas SET conversa_whatsapp_id = ? WHERE id = ?').run(conversaId, atendimentoId);
    repo.adicionarItem(db, atendimentoId, { categoria: 'evento', autor: { tipo: 'sistema', nome: 'IA TALK' },
      texto: `Atendimento aberto a partir do grupo ${cw.nome || 'sem nome'} no setor ${setor.nome}.` });
    return { atendimentoId, estado: 'criado' };
  }).immediate();
}

module.exports = { associarRecebida, ligar, abrir };
