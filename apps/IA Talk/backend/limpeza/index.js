'use strict';

// Limpeza manual definitiva dos dados ativos (migração 20, docs/contratos.md §16.4). J2A Consultoria.
// Responsabilidades:
//  - selecionar, numa empresa e num período, o que pode ser apagado: atendimentos individuais
//    encerrados inteiros dentro do período, mensagens avulsas da API, mensagens de grupos
//    corporativos (todos ou um) e os atendimentos de grupo encerrados no período;
//  - proteger o que está pendente (envio não concluído, retorno ao sistema de origem não confirmado,
//    atendimento aberto, entrada aguardando decisão) e contar por motivo na prévia;
//  - executar só a prévia confirmada, na mesma seleção (outra seleção = 409), numa transação;
//  - manter apenas o SHA-256 dos identificadores técnicos (não reimportar) e nenhum conteúdo;
//  - apagar os arquivos depois da confirmação do banco (fila midias_remover, com nova tentativa).
// Backups não são tocados: restaurar um backup antigo traz de volta o que ele continha.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const { erro } = require('../erros');
const { novoId, agora } = require('../ids');
const recebimento = require('../recebimento');

const ESCOPOS = new Set(['individuais', 'grupos', 'tudo']);
const PENDENTES = ['aceita', 'aguardando', 'encaminhada', 'desconhecida'];
const VALIDADE_PREVIA_MS = 15 * 60 * 1000;
const CONFIRMACAO = 'APAGAR';
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const lista = (ids) => ids.map(() => '?').join(', ') || "''";

/** Só administrador da empresa (papel) ou da plataforma; sempre na empresa da sessão. */
function exigirPermissao(contexto) {
  contexto.exigirEmpresa();
  if (!contexto.plataforma && contexto.papel !== 'admin_empresa') {
    throw erro('sem_permissao', 'Só o administrador da empresa ou da plataforma pode apagar mensagens.');
  }
}

// Confere o pedido. Datas em ISO com fuso (a tela converte o dia local); grupo só da empresa.
function validarFiltro(db, empresaId, b = {}) {
  const campos = {};
  const escopo = String(b.escopo || '');
  if (!ESCOPOS.has(escopo)) campos.escopo = 'Escolha individuais, grupos ou tudo.';
  const de = ISO.test(String(b.de || '')) ? new Date(b.de) : null;
  const ate = ISO.test(String(b.ate || '')) ? new Date(b.ate) : null;
  if (!de || Number.isNaN(de.getTime())) campos.de = 'Informe o início do período (data e hora com fuso).';
  if (!ate || Number.isNaN(ate.getTime())) campos.ate = 'Informe o fim do período (data e hora com fuso).';
  if (de && ate && de > ate) campos.ate = 'O fim precisa ser depois do início.';
  if (ate && ate.getTime() > Date.now()) campos.ate = 'O fim do período não pode estar no futuro.';
  let grupoId = b.grupo_id == null || b.grupo_id === '' ? null : String(b.grupo_id);
  if (grupoId && escopo !== 'grupos') campos.grupo_id = 'Um grupo específico só vale para a limpeza de grupos.';
  if (Object.keys(campos).length) throw erro('requisicao_invalida', 'Confira os campos destacados.', { campos });
  if (grupoId && !db.prepare("SELECT 1 FROM conversas_whatsapp WHERE id = ? AND empresa_id = ? AND tipo = 'grupo'").get(grupoId, empresaId)) {
    throw erro('nao_encontrado', 'Grupo não encontrado.');
  }
  return { escopo, de: de.toISOString(), ate: ate.toISOString(), grupoId };
}

// Seleção (dentro da transação de quem chama). Devolve ids a apagar e contagem das protegidas.
function selecionar(db, empresaId, { escopo, de, ate, grupoId }) {
  const sel = { conversas: [], gruposMensagens: [], avulsas: [], protegidas: {} };
  const proteger = (motivo, n = 1) => { if (n) sel.protegidas[motivo] = (sel.protegidas[motivo] || 0) + n; };
  const pend = lista(PENDENTES);
  const conversaPendente = db.prepare(`SELECT
      EXISTS (SELECT 1 FROM conversa_itens i JOIN mensagens m ON m.id = i.mensagem_id WHERE i.conversa_id = @id AND m.estado IN (${pend})) AS envio,
      EXISTS (SELECT 1 FROM retornos r WHERE r.conversa_id = @id AND r.confirmado_em IS NULL) AS retorno`.replace(/@id/g, '?'));
  const avaliarConversa = (cv) => {
    if (cv.situacao !== 'encerrada') return proteger('atendimento_aberto');
    if (cv.aberta_em < de || cv.encerrada_em > ate) return proteger('atendimento_fora_do_periodo');
    const p = conversaPendente.get(cv.id, ...PENDENTES, cv.id);
    if (p.envio) return proteger('envio_pendente');
    if (p.retorno) return proteger('retorno_pendente');
    sel.conversas.push(cv.id);
  };
  const individuais = escopo === 'individuais' || escopo === 'tudo';
  const deGrupos = escopo === 'grupos' || escopo === 'tudo';
  // Atendimentos que tocam o período (abertos antes do fim e ativos depois do início).
  const tocam = `aberta_em <= ? AND COALESCE(encerrada_em, atualizada_em) >= ?`;
  if (individuais) {
    for (const cv of db.prepare(`SELECT id, situacao, aberta_em, encerrada_em FROM conversas
        WHERE empresa_id = ? AND conversa_whatsapp_id IS NULL AND ${tocam}`).all(empresaId, ate, de)) avaliarConversa(cv);
    // Envios da API e testes que não pertencem a atendimento nem a grupo.
    for (const m of db.prepare(`SELECT m.id, m.estado FROM mensagens m WHERE m.empresa_id = ? AND m.criada_em BETWEEN ? AND ?
        AND m.destino NOT LIKE '%@g.us'
        AND NOT EXISTS (SELECT 1 FROM conversa_itens i WHERE i.mensagem_id = m.id)
        AND NOT EXISTS (SELECT 1 FROM conversa_mensagens cm WHERE cm.mensagem_id = m.id)`).all(empresaId, de, ate)) {
      if (PENDENTES.includes(m.estado)) proteger('envio_pendente'); else sel.avulsas.push(m.id);
    }
    const aguardando = db.prepare(`SELECT COUNT(*) AS n FROM atendimento_entradas_pendentes p JOIN canais c ON c.id = p.canal_id
      WHERE c.atendimento_empresa_id = ? AND p.criada_em BETWEEN ? AND ?`).get(empresaId, de, ate).n;
    proteger('entrada_aguardando_decisao', aguardando);
  }
  if (deGrupos) {
    const grupos = db.prepare(`SELECT id FROM conversas_whatsapp WHERE empresa_id = ? AND tipo = 'grupo' ${grupoId ? 'AND id = ?' : ''}`)
      .all(...[empresaId, ...(grupoId ? [grupoId] : [])]).map(g => g.id);
    if (grupos.length) {
      for (const cv of db.prepare(`SELECT id, situacao, aberta_em, encerrada_em FROM conversas
          WHERE empresa_id = ? AND conversa_whatsapp_id IN (${lista(grupos)}) AND ${tocam}`).all(empresaId, ...grupos, ate, de)) avaliarConversa(cv);
      const conversasSelecionadas = new Set(sel.conversas);
      const atendimentosDoItem = db.prepare('SELECT conversa_id FROM conversa_itens WHERE conversa_mensagem_id = ?');
      for (const cm of db.prepare(`SELECT cm.id, m.estado AS envio_estado, a.id AS atendimento, a.situacao AS atendimento_situacao
          FROM conversa_mensagens cm LEFT JOIN mensagens m ON m.id = cm.mensagem_id LEFT JOIN conversas a ON a.id = cm.atendimento_id
          WHERE cm.conversa_whatsapp_id IN (${lista(grupos)}) AND cm.em BETWEEN ? AND ?`).all(...grupos, de, ate)) {
        if (cm.envio_estado && PENDENTES.includes(cm.envio_estado)) proteger('envio_pendente');
        else if (cm.atendimento && cm.atendimento_situacao === 'aberta') proteger('associada_a_atendimento_aberto');
        else if ((cm.atendimento && !conversasSelecionadas.has(cm.atendimento)) ||
          atendimentosDoItem.all(cm.id).some(i => !conversasSelecionadas.has(i.conversa_id))) proteger('atendimento_protegido');
        else sel.gruposMensagens.push(cm.id);
      }
    }
  }
  return sel;
}

// Ids da seleção em tabelas temporárias da conexão: uma limpeza grande não esbarra no limite de
// variáveis do SQLite (32.766) e as consultas ficam em uma passada cada.
function carregar(db, nome, ids) {
  db.exec(`CREATE TEMP TABLE IF NOT EXISTS limpeza_${nome} (id TEXT PRIMARY KEY); DELETE FROM temp.limpeza_${nome};`);
  const ins = db.prepare(`INSERT OR IGNORE INTO temp.limpeza_${nome} (id) VALUES (?)`);
  for (const id of ids) ins.run(id);
}
function carregarSelecao(db, sel) {
  carregar(db, 'cv', sel.conversas);
  carregar(db, 'cm', sel.gruposMensagens);
  carregar(db, 'av', sel.avulsas);
}

// Assina também os registros subordinados e anexos: IDs dos atendimentos sozinhos não detectam
// mensagem adicionada ou substituída depois da prévia. Nenhum conteúdo é gravado na assinatura.
function assinatura(db, sel) {
  carregarSelecao(db, sel);
  const h = crypto.createHash('sha256');
  h.update(JSON.stringify([sel.conversas, sel.gruposMensagens, sel.avulsas].map(a => [...a].sort())));
  h.update(JSON.stringify(Object.entries(sel.protegidas).sort(([a], [b]) => a.localeCompare(b))));
  const incluir = (nome, sql) => {
    h.update(nome);
    for (const linha of db.prepare(sql).iterate()) h.update(JSON.stringify(linha));
  };
  incluir('conversas', 'SELECT * FROM conversas WHERE id IN (SELECT id FROM temp.limpeza_cv) ORDER BY id');
  incluir('itens', `SELECT * FROM conversa_itens WHERE conversa_id IN (SELECT id FROM temp.limpeza_cv)
    OR conversa_mensagem_id IN (SELECT id FROM temp.limpeza_cm) ORDER BY id`);
  incluir('grupos', 'SELECT * FROM conversa_mensagens WHERE id IN (SELECT id FROM temp.limpeza_cm) ORDER BY id');
  incluir('observacoes', `SELECT * FROM mensagem_observacoes WHERE conversa_mensagem_id IN (SELECT id FROM temp.limpeza_cm)
    ORDER BY canal_id, id_provedor`);
  incluir('fila', `SELECT * FROM mensagens WHERE id IN (SELECT id FROM temp.limpeza_av)
    OR id IN (SELECT mensagem_id FROM conversa_itens WHERE conversa_id IN (SELECT id FROM temp.limpeza_cv))
    OR id IN (SELECT mensagem_id FROM conversa_mensagens WHERE id IN (SELECT id FROM temp.limpeza_cm)) ORDER BY id`);
  carregar(db, 'assinatura_md', idsDeMidias(db, sel));
  incluir('midias', 'SELECT * FROM midias WHERE id IN (SELECT id FROM temp.limpeza_assinatura_md) ORDER BY id');
  return h.digest('hex');
}

// Contagem da prévia: quantidades, nunca conteúdo.
function contar(db, sel) {
  carregarSelecao(db, sel);
  const itens = sel.conversas.length ? db.prepare(`SELECT COUNT(*) AS n FROM conversa_itens WHERE conversa_id IN (SELECT id FROM temp.limpeza_cv) AND categoria = 'mensagem'`).get().n : 0;
  const midias = idsDeMidias(db, sel).length;
  return { atendimentos: sel.conversas.length, mensagens_de_atendimento: itens, mensagens_de_grupo: sel.gruposMensagens.length,
    mensagens_avulsas: sel.avulsas.length, arquivos: midias, protegidas: sel.protegidas };
}

function idsDeMidias(db, sel) {
  const ids = new Set();
  const somar = (sql, lista2) => { if (lista2.length) for (const r of db.prepare(sql).all()) if (r.midia_id) ids.add(r.midia_id); };
  somar(`SELECT midia_id FROM conversa_itens WHERE conversa_id IN (SELECT id FROM temp.limpeza_cv)`, sel.conversas);
  somar(`SELECT midia_id FROM conversa_mensagens WHERE id IN (SELECT id FROM temp.limpeza_cm)`, sel.gruposMensagens);
  somar(`SELECT midia_id FROM conversa_itens WHERE conversa_mensagem_id IN (SELECT id FROM temp.limpeza_cm)`, sel.gruposMensagens);
  somar(`SELECT midia_id FROM mensagens WHERE id IN (SELECT id FROM temp.limpeza_av)`, sel.avulsas);
  somar(`SELECT m.midia_id FROM conversa_itens i JOIN mensagens m ON m.id = i.mensagem_id WHERE i.conversa_id IN (SELECT id FROM temp.limpeza_cv)`, sel.conversas);
  somar(`SELECT m.midia_id FROM conversa_mensagens cm JOIN mensagens m ON m.id = cm.mensagem_id WHERE cm.id IN (SELECT id FROM temp.limpeza_cm)`, sel.gruposMensagens);
  // Anexo enviado pela Central fica só ligado à conversa (conversa_id da mídia).
  somar(`SELECT id AS midia_id FROM midias WHERE conversa_id IN (SELECT id FROM temp.limpeza_cv)`, sel.conversas);
  return [...ids];
}

/**
 * Prévia: grava o pedido (só contagens) e devolve o que será apagado e o que fica protegido.
 * Nada é apagado aqui. A confirmação vale por 15 min, para a mesma pessoa.
 */
function previa(db, contexto, corpo, { ip = null } = {}) {
  exigirPermissao(contexto);
  const empresaId = contexto.empresaId;
  const filtro = validarFiltro(db, empresaId, corpo);
  // Contagem, assinatura e gravação devem observar a mesma versão, inclusive com outro processo ativo.
  return db.transaction(() => {
    const sel = selecionar(db, empresaId, filtro);
    const contagem = contar(db, sel);
    const id = novoId('limpeza');
    const t = agora();
    const usuario = contexto.usuarioId ? db.prepare('SELECT nome FROM usuarios WHERE id = ?').get(contexto.usuarioId) : null;
    db.prepare(`INSERT INTO limpezas (id, empresa_id, usuario_id, usuario_nome, plataforma, escopo, grupo_id, de, ate, situacao, previa, criada_em, confirmar_ate, ip)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'previa', ?, ?, ?, ?)`)
      .run(id, empresaId, contexto.usuarioId || null, usuario?.nome || null, contexto.plataforma ? 1 : 0, filtro.escopo, filtro.grupoId, filtro.de, filtro.ate,
        JSON.stringify({ ...contagem, assinatura: assinatura(db, sel) }), t, new Date(Date.now() + VALIDADE_PREVIA_MS).toISOString(), ip);
    return paraLimpeza(db.prepare('SELECT * FROM limpezas WHERE id = ?').get(id));
  }).immediate();
}

function paraLimpeza(l) {
  const previaDados = JSON.parse(l.previa || '{}');
  delete previaDados.assinatura;
  return { id: l.id, escopo: l.escopo, grupo_id: l.grupo_id, de: l.de, ate: l.ate, situacao: l.situacao,
    previa: previaDados, resultado: l.resultado ? JSON.parse(l.resultado) : null,
    executada_por: l.usuario_nome ? { id: l.usuario_id, nome: l.usuario_nome, plataforma: !!l.plataforma } : { id: l.usuario_id, nome: null, plataforma: !!l.plataforma },
    criada_em: l.criada_em, confirmar_ate: l.confirmar_ate, executada_em: l.executada_em,
    confirmacao: l.situacao === 'previa' ? CONFIRMACAO : null };
}

/**
 * Executa a prévia confirmada. Exige { confirmacao: 'APAGAR' }, a mesma pessoa e empresa, prazo
 * válido e a mesma seleção (senão 409 'previa_desatualizada', nada apagado). Tudo do banco numa
 * transação IMMEDIATE; os arquivos saem depois (removerArquivos). Devolve a limpeza com o resultado.
 */
function executar(db, contexto, limpezaId, corpo = {}, { auditar = () => {}, removerAgora = true } = {}) {
  exigirPermissao(contexto);
  const empresaId = contexto.empresaId;
  if (String(corpo.confirmacao || '') !== CONFIRMACAO) {
    throw erro('requisicao_invalida', 'Confirme digitando APAGAR.', { campos: { confirmacao: `Digite ${CONFIRMACAO} para confirmar.` } });
  }
  const resultado = db.transaction(() => {
    const l = db.prepare('SELECT * FROM limpezas WHERE id = ? AND empresa_id = ?').get(String(limpezaId || ''), empresaId);
    if (!l) throw erro('nao_encontrado', 'Prévia de limpeza não encontrada.');
    if (l.situacao !== 'previa') throw erro('conflito', 'Esta prévia já foi usada. Gere uma nova prévia.', { detalhe: { motivo: 'previa_usada' } });
    if ((l.usuario_id || null) !== (contexto.usuarioId || null)) throw erro('sem_permissao', 'Só quem gerou a prévia pode confirmá-la.');
    if (l.confirmar_ate < agora()) {
      db.prepare("UPDATE limpezas SET situacao = 'descartada' WHERE id = ?").run(l.id);
      return { expirada: true };
    }
    const filtro = { escopo: l.escopo, de: l.de, ate: l.ate, grupoId: l.grupo_id };
    if (filtro.grupoId && !db.prepare("SELECT 1 FROM conversas_whatsapp WHERE id = ? AND empresa_id = ?").get(filtro.grupoId, empresaId)) {
      throw erro('nao_encontrado', 'Grupo não encontrado.');
    }
    const sel = selecionar(db, empresaId, filtro);
    if (assinatura(db, sel) !== JSON.parse(l.previa).assinatura) {
      return { desatualizada: true };
    }
    const r = apagar(db, empresaId, l.id, sel);
    const t = agora();
    db.prepare("UPDATE limpezas SET situacao = 'executada', resultado = ?, executada_em = ? WHERE id = ?").run(JSON.stringify(r), t, l.id);
    auditar(empresaId, `Limpeza ${l.escopo} de ${l.de.slice(0, 10)} a ${l.ate.slice(0, 10)}${l.grupo_id ? ' (um grupo)' : ''}: `
      + `${r.atendimentos} atendimento(s), ${r.mensagens} mensagem(ns), ${r.arquivos} arquivo(s) apagados; backups preservados.`, l.id);
    return { id: l.id };
  }).immediate();
  if (resultado.expirada) throw erro('conflito', 'A prévia passou de 15 minutos. Gere uma nova prévia.', { detalhe: { motivo: 'previa_expirada' } });
  if (resultado.desatualizada) throw erro('conflito', 'Os dados mudaram desde a prévia. Gere uma nova prévia antes de apagar.', { detalhe: { motivo: 'previa_desatualizada' } });
  const arquivos = removerAgora ? removerArquivos(db) : { removidos: 0, pendentes: 0 };
  const l = db.prepare('SELECT * FROM limpezas WHERE id = ?').get(resultado.id);
  const saida = paraLimpeza(l);
  saida.resultado = { ...saida.resultado, arquivos_pendentes_no_disco: arquivos.pendentes };
  return saida;
}

// Apaga a seleção (dentro da transação). Guarda só os hashes dos identificadores e os caminhos dos arquivos.
function apagar(db, empresaId, limpezaId, sel) {
  carregarSelecao(db, sel);
  const chavesApagadas = new Set();
  const t = agora();
  const midias = idsDeMidias(db, sel);
  // Identificadores técnicos (hash) para a recuperação não reimportar.
  if (sel.conversas.length) {
    for (const r of db.prepare(`SELECT cv.canal_id, i.id_provedor FROM conversa_itens i JOIN conversas cv ON cv.id = i.conversa_id
        WHERE i.conversa_id IN (SELECT id FROM temp.limpeza_cv) AND i.id_provedor IS NOT NULL`).all()) chavesApagadas.add(recebimento.chaves.individual(r.canal_id, r.id_provedor));
    for (const r of db.prepare(`SELECT m.canal_id, m.id_provedor FROM conversa_itens i JOIN mensagens m ON m.id = i.mensagem_id
        WHERE i.conversa_id IN (SELECT id FROM temp.limpeza_cv) AND m.id_provedor IS NOT NULL`).all()) chavesApagadas.add(recebimento.chaves.individual(r.canal_id, r.id_provedor));
  }
  for (const r of sel.avulsas.length ? db.prepare(`SELECT canal_id, id_provedor FROM mensagens WHERE id IN (SELECT id FROM temp.limpeza_av) AND id_provedor IS NOT NULL`).all() : []) {
    chavesApagadas.add(recebimento.chaves.individual(r.canal_id, r.id_provedor));
  }
  if (sel.gruposMensagens.length) {
    for (const r of db.prepare(`SELECT mo.canal_id, mo.id_provedor, mo.id_final, cw.grupo_ref FROM mensagem_observacoes mo
        JOIN conversa_mensagens cm ON cm.id = mo.conversa_mensagem_id JOIN conversas_whatsapp cw ON cw.id = cm.conversa_whatsapp_id
        WHERE cm.id IN (SELECT id FROM temp.limpeza_cm)`).all()) {
      chavesApagadas.add(recebimento.chaves.grupoObservacao(r.canal_id, r.id_provedor));
      if (r.id_final) chavesApagadas.add(recebimento.chaves.grupoFinal(r.grupo_ref, r.id_final));
    }
    for (const r of db.prepare(`SELECT m.canal_id, m.id_provedor FROM conversa_mensagens cm JOIN mensagens m ON m.id = cm.mensagem_id
        WHERE cm.id IN (SELECT id FROM temp.limpeza_cm) AND m.id_provedor IS NOT NULL`).all()) {
      chavesApagadas.add(recebimento.chaves.grupoObservacao(r.canal_id, r.id_provedor));
    }
  }
  const inserirChave = db.prepare('INSERT OR IGNORE INTO mensagens_apagadas (empresa_id, chave, limpeza_id) VALUES (?, ?, ?)');
  for (const c of chavesApagadas) inserirChave.run(empresaId, c, limpezaId);

  // Mensagens da fila ligadas ao que sai (estados finais: a seleção já protegeu as pendentes).
  const filaIds = new Set(sel.avulsas);
  if (sel.conversas.length) for (const r of db.prepare(`SELECT mensagem_id FROM conversa_itens WHERE conversa_id IN (SELECT id FROM temp.limpeza_cv) AND mensagem_id IS NOT NULL`).all()) filaIds.add(r.mensagem_id);
  if (sel.gruposMensagens.length) for (const r of db.prepare(`SELECT mensagem_id FROM conversa_mensagens WHERE id IN (SELECT id FROM temp.limpeza_cm) AND mensagem_id IS NOT NULL`).all()) filaIds.add(r.mensagem_id);

  let mensagens = 0;
  if (sel.conversas.length) mensagens += db.prepare(`SELECT COUNT(*) AS n FROM conversa_itens WHERE conversa_id IN (SELECT id FROM temp.limpeza_cv) AND categoria = 'mensagem'`).get().n;
  // Itens de atendimento (mesmo fora da seleção) que espelham mensagem de grupo apagada guardam cópia do texto: saem juntos.
  if (sel.gruposMensagens.length) db.prepare(`DELETE FROM conversa_itens WHERE conversa_mensagem_id IN (SELECT id FROM temp.limpeza_cm)`).run();
  if (sel.gruposMensagens.length) mensagens += db.prepare(`DELETE FROM conversa_mensagens WHERE id IN (SELECT id FROM temp.limpeza_cm)`).run().changes;
  if (sel.conversas.length) db.prepare(`DELETE FROM conversas WHERE id IN (SELECT id FROM temp.limpeza_cv) AND empresa_id = ?`).run(empresaId);
  const fila = [...filaIds];
  if (fila.length) {
    carregar(db, 'fila', fila);
    db.prepare(`DELETE FROM mensagens WHERE id IN (SELECT id FROM temp.limpeza_fila) AND empresa_id = ? AND estado NOT IN (${lista(PENDENTES)})`).run(empresaId, ...PENDENTES);
    mensagens += sel.avulsas.length;
  }
  // Arquivos: a linha sai agora; o arquivo cifrado, depois da confirmação (midias_remover).
  let arquivos = 0;
  if (midias.length) {
    const fila2 = db.prepare('INSERT OR IGNORE INTO midias_remover (caminho, limpeza_id, criada_em) VALUES (?, ?, ?)');
    carregar(db, 'md', midias);
    for (const m of db.prepare(`SELECT id, caminho FROM midias WHERE id IN (SELECT id FROM temp.limpeza_md) AND empresa_id = ?`).all(empresaId)) {
      if (m.caminho) { fila2.run(m.caminho, limpezaId, t); arquivos++; }
    }
    db.prepare(`DELETE FROM midias WHERE id IN (SELECT id FROM temp.limpeza_md) AND empresa_id = ?`).run(empresaId);
  }
  return { atendimentos: sel.conversas.length, mensagens, arquivos, identificadores_guardados: chavesApagadas.size, protegidas: sel.protegidas };
}

/**
 * Apaga do disco os arquivos da fila midias_remover (linha do banco já saiu). Caminho fora da pasta
 * de mídias é recusado. Falha fica na fila com o erro, para nova tentativa. Devolve { removidos, pendentes }.
 */
function removerArquivos(db, { dirMidias = path.join(config.DIR_DADOS, 'midias'), limite = 500 } = {}) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'midias_remover'").get()) return { removidos: 0, pendentes: 0 };
  const raiz = path.resolve(dirMidias);
  let removidos = 0;
  for (const f of db.prepare('SELECT caminho FROM midias_remover ORDER BY criada_em LIMIT ?').all(limite)) {
    const alvo = path.resolve(raiz, f.caminho);
    try {
      if (!alvo.startsWith(raiz + path.sep)) throw new Error('caminho fora da pasta de mídias');
      fs.rmSync(alvo, { force: true });
      db.prepare('DELETE FROM midias_remover WHERE caminho = ?').run(f.caminho);
      removidos++;
    } catch (err) {
      db.prepare('UPDATE midias_remover SET tentativas = tentativas + 1, ultimo_erro = ? WHERE caminho = ?').run(String(err.message).slice(0, 200), f.caminho);
    }
  }
  return { removidos, pendentes: db.prepare('SELECT COUNT(*) AS n FROM midias_remover').get().n };
}

/**
 * Histórico das limpezas da empresa (quem, quando, o quê), mais recentes primeiro. O resultado traz
 * arquivos_pendentes_no_disco atual: arquivos cuja remoção ainda será tentada de novo (midias_remover).
 */
function listar(db, contexto, { limite = 50 } = {}) {
  exigirPermissao(contexto);
  const pendentes = db.prepare('SELECT COUNT(*) AS n FROM midias_remover WHERE limpeza_id = ?');
  return db.prepare(`SELECT * FROM limpezas WHERE empresa_id = ? AND situacao = 'executada' ORDER BY executada_em DESC LIMIT ?`)
    .all(contexto.empresaId, Math.min(Math.max(Number(limite) || 50, 1), 200)).map((l) => {
      const saida = paraLimpeza(l);
      saida.resultado = { ...saida.resultado, arquivos_pendentes_no_disco: pendentes.get(l.id).n };
      return saida;
    });
}

module.exports = { previa, executar, listar, removerArquivos, exigirPermissao, CONFIRMACAO, VALIDADE_PREVIA_MS, PENDENTES };
