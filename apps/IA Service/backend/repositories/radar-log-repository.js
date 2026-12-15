'use strict';

// A caixa tem um único dono. Nunca reaproveitar o checkpoint em outra empresa/fonte.
function abrirCaixa(db, cfg, validade, proximoUid) {
  const { caixa, empresaId, fonteId, uidInicial } = cfg;
  if (!/^\d+$/.test(validade) || !Number.isSafeInteger(proximoUid) || proximoUid < 1) {
    throw new Error('Identificadores IMAP ausentes.');
  }
  const inicio = (uidInicial || proximoUid) - 1;
  if (inicio >= proximoUid) throw new Error('UID inicial inválido.');
  db.prepare(`INSERT INTO radar_log_caixas VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(caixa) DO NOTHING`).run(caixa, empresaId, fonteId, validade, inicio, new Date().toISOString());
  const row = db.prepare('SELECT * FROM radar_log_caixas WHERE caixa=? AND empresa_id=? AND fonte_id=?')
    .get(caixa, empresaId, fonteId);
  if (!row || row.validade !== validade || row.ultimo_uid >= proximoUid) {
    throw new Error('Conferir proprietário e validade da caixa.');
  }
  return row.ultimo_uid;
}

// O cursor só avança junto com a mensagem inteira. A comparação protege contra
// retomada concorrente, inclusive na troca entre o site e o serviço de jobs.
function gravar(db, cfg, validade, anterior, uid, email) {
  const { caixa, empresaId, fonteId } = cfg;
  return db.transaction(() => {
    const agora = new Date().toISOString();
    const alterou = db.prepare(`UPDATE radar_log_caixas SET ultimo_uid=?, atualizado_em=?
      WHERE caixa=? AND empresa_id=? AND fonte_id=? AND validade=? AND ultimo_uid=?`)
      .run(uid, agora, caixa, empresaId, fonteId, validade, anterior);
    if (!alterou.changes) throw new Error('Leitura concorrente.');
    if (!email) return;
    const { remetente, messageId, recebido, anexos, motivo } = email;
    const id = db.prepare(`INSERT INTO radar_log_emails
      (empresa_id, fonte_id, caixa, validade, uid, remetente, message_id, recebido_em, processado_em, situacao, motivo, assunto)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(empresaId, fonteId, caixa, validade, uid, remetente, messageId,
        recebido, agora, anexos.length ? 'identificacao_pendente' : 'ignorado', motivo, email.assunto || null).lastInsertRowid;
    const inserir = db.prepare(`INSERT INTO radar_log_ocorrencias
      (anexo_id, linha, ocorrido_em_local, ambiente, thread, mensagem, assinatura, pilha_json, metadados_json)
      VALUES (?,?,?,?,?,?,?,?,?)`);
    let ocorrencias = 0, salvos = 0;
    for (const a of anexos) {
      if (messageId && db.prepare(`SELECT 1 FROM radar_log_emails e JOIN radar_log_anexos a ON a.email_id=e.id
        WHERE e.caixa=? AND e.message_id=? AND e.remetente IS ? AND a.sha256=? AND a.parte=? LIMIT 1`)
        .get(caixa, messageId, remetente, a.hash, a.parte)) continue;
      const anexo = db.prepare(`INSERT INTO radar_log_anexos(email_id,parte,nome,sha256,original)
        VALUES (?,?,?,?,?)`).run(id, a.parte, a.nome, a.hash, a.buffer).lastInsertRowid;
      salvos++;
      for (const o of a.ocorrencias) {
        inserir.run(anexo, o.linha, o.data, o.ambiente, o.thread, o.mensagem, o.assinatura,
          JSON.stringify(o.pilha), JSON.stringify(o.meta));
        ocorrencias++;
      }
    }
    if (anexos.length && !salvos) db.prepare("UPDATE radar_log_emails SET situacao='duplicado' WHERE id=?").run(id);
    return { salvos, ocorrencias };
  })();
}

module.exports = { abrirCaixa, gravar };
