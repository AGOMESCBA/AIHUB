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
    return anexar(db, caixa, id, email);
  })();
}

function ignorado(db, cfg, id) {
  return db.prepare(`SELECT m.* FROM radar_log_emails m JOIN radar_log_caixas c
    ON c.caixa=m.caixa AND c.validade=m.validade AND c.empresa_id=m.empresa_id AND c.fonte_id=m.fonte_id
    WHERE m.empresa_id=? AND m.fonte_id=? AND m.caixa=? AND m.id=? AND m.situacao='ignorado'
    AND NOT EXISTS (SELECT 1 FROM radar_log_anexos WHERE email_id=m.id)`)
    .get(cfg.empresaId, cfg.fonteId, cfg.caixa, id);
}

function recuperar(db, cfg, anterior, email) {
  return db.transaction(() => {
    const m = ignorado(db, cfg, anterior.id);
    if (!m || m.validade !== anterior.validade || m.uid !== anterior.uid || m.message_id !== email.messageId ||
        m.remetente !== email.remetente || !email.anexos.length) {
      throw Object.assign(new Error('Mensagem indisponível ou já reprocessada. Atualize a lista.'), { radar:true });
    }
    db.prepare(`UPDATE radar_log_emails SET situacao='identificacao_pendente', motivo=?, processado_em=? WHERE id=?`)
      .run(email.motivo, new Date().toISOString(), m.id);
    return anexar(db, cfg.caixa, m.id, email);
  }).immediate();
}

function anexar(db, caixa, id, { anexos, messageId, remetente }) {
    const inserir = db.prepare(`INSERT INTO radar_log_ocorrencias
      (anexo_id, linha, ocorrido_em_local, ambiente, thread, mensagem, assinatura, pilha_json, metadados_json)
      VALUES (?,?,?,?,?,?,?,?,?)`);
    let ocorrencias = 0, salvos = 0, corpos = 0;
    for (const a of anexos) {
      if (messageId && db.prepare(`SELECT 1 FROM radar_log_emails e JOIN radar_log_anexos a ON a.email_id=e.id
        WHERE e.caixa=? AND e.message_id=? AND e.remetente IS ? AND a.sha256=? AND a.parte=? LIMIT 1`)
        .get(caixa, messageId, remetente, a.hash, a.parte)) continue;
      const anexo = db.prepare(`INSERT INTO radar_log_anexos(email_id,parte,nome,sha256,original)
        VALUES (?,?,?,?,?)`).run(id, a.parte, a.nome, a.hash, a.buffer).lastInsertRowid;
      salvos++;
      if (a.parte.startsWith('corpo:')) corpos++;
      for (const o of a.ocorrencias) {
        inserir.run(anexo, o.linha, o.data, o.ambiente, o.thread, o.mensagem, o.assinatura,
          JSON.stringify(o.pilha), JSON.stringify(o.meta));
        ocorrencias++;
      }
    }
    if (anexos.length && !salvos) db.prepare("UPDATE radar_log_emails SET situacao='duplicado' WHERE id=?").run(id);
    return { salvos, ocorrencias, corpos };
}

// Exclusão física pedida pelo administrador (17/12/2026). Tudo ou nada, só dentro
// da empresa e da fonte. O cursor da caixa não volta: a mensagem apagada não é
// coletada de novo, e nada é alterado no servidor IMAP.
function excluirEmails(db, empresaId, fonteId, ids) {
  const lista = Array.isArray(ids) ? [...new Set(ids.map(Number))] : [];
  if (!lista.length || lista.length > 500 || lista.length !== ids.length || !lista.every(n => Number.isSafeInteger(n) && n > 0)) {
    throw Object.assign(new Error('Selecione de 1 a 500 e-mails válidos.'), { radar:true });
  }
  const marcas = lista.map(() => '?').join(',');
  return db.transaction(() => {
    const { n } = db.prepare(`SELECT count(*) n FROM radar_log_emails WHERE empresa_id=? AND fonte_id=? AND id IN (${marcas})`)
      .get(empresaId, fonteId, ...lista);
    if (n !== lista.length) throw Object.assign(new Error('Algum e-mail selecionado não está mais disponível. Atualize a lista.'), { radar:true });
    // E-mail com ocorrência em chamado aberto ou em abertura no SoftExpert fica preservado.
    const tabela = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='softexpert_aberturas'").get();
    const vinculado = tabela && db.prepare(`SELECT a.protocolo FROM softexpert_aberturas a, json_each(a.itens_json) j
      JOIN radar_log_ocorrencias o ON o.id=CAST(j.value AS INTEGER) JOIN radar_log_anexos x ON x.id=o.anexo_id
      WHERE a.empresa_id=? AND a.fonte_id=? AND a.canal='IA-EMAIL' AND a.estado<>'recusada' AND x.email_id IN (${marcas}) LIMIT 1`)
      .get(empresaId, fonteId, ...lista);
    if (vinculado) throw Object.assign(new Error('Há e-mail ligado a um chamado' + (vinculado.protocolo ? ' (' + vinculado.protocolo + ')' : ' em abertura') + '. Desmarque-o para excluir os demais.'), { radar:true });
    const anexos = `SELECT id FROM radar_log_anexos WHERE email_id IN (${marcas})`;
    const ocorrencias = db.prepare(`DELETE FROM radar_log_ocorrencias WHERE anexo_id IN (${anexos})`).run(...lista).changes;
    const arquivos = db.prepare(`DELETE FROM radar_log_anexos WHERE email_id IN (${marcas})`).run(...lista).changes;
    const emails = db.prepare(`DELETE FROM radar_log_emails WHERE empresa_id=? AND fonte_id=? AND id IN (${marcas})`)
      .run(empresaId, fonteId, ...lista).changes;
    return { emails, anexos:arquivos, ocorrencias };
  }).immediate();
}

module.exports = { abrirCaixa, gravar, ignorado, recuperar, excluirEmails };
