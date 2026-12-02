'use strict';

// Grupos corporativos (§15, migration 17): cadastro oficial, permissões e as funções que o
// processamento do WhatsApp consome (área do Codex: backend/grupos/, provedores, runner).
// Regras:
//  - grupo só tem conteúdo gravado se estiver cadastrado como corporativo E ativo numa única empresa,
//    e só pelos números (canais) da empresa habilitados para ele (conversa_canais.observa = 1);
//  - administrar (rotina talk-canais) não dá leitura nem envio: só grupo_autorizacoes dá;
//  - enviar exige ver; histórico (grupo desativado) continua visível a quem vê, mas não envia;
//  - tudo é conferido no banco a cada chamada, sem cache: revogar ou desativar vale na hora.
// Nenhuma função daqui conecta, desconecta ou troca sessão do WhatsApp.

const { erro } = require('../erros');
const { novoId, agora } = require('../ids');
const telefone = require('../seguranca/telefone');

const GRUPO = /^\d+(?:-\d+)?@g\.us$/;
const DIGITOS = /^\d+$/;
const NOME_MAXIMO = 120;

const campos = (mapa) => erro('requisicao_invalida', 'Confira os campos destacados.', { campos: mapa });
const naoEncontrado = () => erro('nao_encontrado', 'Grupo não encontrado.');

/** O banco tem a migration 17? */
function ativo(db) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'grupo_autorizacoes'").get();
}

const SQL_CANAL_DA_EMPRESA = `(c.empresa_dona_id = @empresa
  OR EXISTS (SELECT 1 FROM canal_empresas ce WHERE ce.canal_id = c.id AND ce.empresa_id = @empresa))`;

function canalDaEmpresa(db, empresaId, canalId) {
  return db.prepare(`SELECT c.* FROM canais c WHERE c.id = @canal AND ${SQL_CANAL_DA_EMPRESA}`)
    .get({ canal: String(canalId || ''), empresa: empresaId }) || null;
}

const mascararLid = (lid) => (lid ? `código interno •••${String(lid).slice(-4)}` : null);
const canalCurto = (c) => (c ? { id: c.id, nome: c.nome, numero_mascarado: c.numero ? telefone.mascarar(c.numero) : null, estado: c.estado,
  tipo_numero: c.tipo_numero || 'institucional' } : null);

// ════════════════════════════════════════════════════════════════════════════
// Processamento (contrato §15.5): chamado pelo processamento do WhatsApp.
// ════════════════════════════════════════════════════════════════════════════

/**
 * Para onde vai uma observação deste grupo vista por este canal. Só devolve `conversa` quando o grupo
 * está cadastrado, ativo, numa empresa que usa o canal, e o canal está habilitado para o grupo.
 * Qualquer outro caso: { estado } e NADA do conteúdo pode ser gravado (só a contagem do canal).
 * @returns {{conversa:object}|{estado:'invalido'|'nao_corporativo'|'canal_fora_da_empresa'|'canal_nao_habilitado'}}
 */
function destinoDoGrupo(db, canalId, grupoRef) {
  if (!GRUPO.test(String(grupoRef || ''))) return { estado: 'invalido' };
  const cw = db.prepare(`SELECT * FROM conversas_whatsapp WHERE tipo = 'grupo' AND grupo_ref = ?
    AND importacao = 'corporativa' AND situacao = 'ativa'`).get(grupoRef);
  if (!cw) return { estado: 'nao_corporativo' };
  if (!canalDaEmpresa(db, cw.empresa_id, canalId)) return { estado: 'canal_fora_da_empresa' };
  const cc = db.prepare('SELECT observa FROM conversa_canais WHERE conversa_whatsapp_id = ? AND canal_id = ?').get(cw.id, canalId);
  if (!cc || !cc.observa) return { estado: 'canal_nao_habilitado' };
  return { conversa: cw };
}

/**
 * Grupos que a sessão encontrou (lista do provedor). Só metadados: id, nome e quantidade de
 * participantes. `completa: true` = a lista é tudo o que a sessão vê agora; os ausentes ficam como
 * "saiu" (o número deixou o grupo). Também atualiza conversa_canais.participa dos cadastrados.
 * @param {Array<{grupoRef:string, nome?:string, participantes?:number}>} grupos
 * @returns {{gravados:number, ignorados:number}}
 */
function registrarDetectados(db, canalId, grupos, { completa = false, em = agora() } = {}) {
  if (!db.prepare('SELECT 1 FROM canais WHERE id = ?').get(canalId)) return { gravados: 0, ignorados: Array.isArray(grupos) ? grupos.length : 0 };
  const lista = Array.isArray(grupos) ? grupos : [];
  let gravados = 0; let ignorados = 0;
  const vistos = new Set();
  const upsert = db.prepare(`INSERT INTO grupos_detectados (canal_id, grupo_ref, nome, participantes, participa, detectado_em, visto_em, saiu_em)
    VALUES (@canal, @grupo, @nome, @qtd, 1, @em, @em, NULL)
    ON CONFLICT (canal_id, grupo_ref) DO UPDATE SET nome = COALESCE(excluded.nome, nome), participantes = COALESCE(excluded.participantes, participantes),
      participa = 1, visto_em = excluded.visto_em, saiu_em = NULL`);
  const participa = db.prepare(`UPDATE conversa_canais SET participa = @p, saiu_em = CASE WHEN @p = 1 THEN NULL ELSE @em END, ultima_vez_em = @em
    WHERE canal_id = @canal AND conversa_whatsapp_id IN (SELECT id FROM conversas_whatsapp WHERE tipo = 'grupo' AND grupo_ref = @grupo)`);
  db.transaction(() => {
    for (const g of lista) {
      const ref = g && typeof g.grupoRef === 'string' ? g.grupoRef : '';
      if (!GRUPO.test(ref)) { ignorados++; continue; }
      const nome = typeof g.nome === 'string' && g.nome.trim() ? g.nome.trim().slice(0, NOME_MAXIMO) : null;
      const qtd = Number.isInteger(g.participantes) && g.participantes >= 0 ? g.participantes : null;
      upsert.run({ canal: canalId, grupo: ref, nome, qtd, em });
      participa.run({ canal: canalId, grupo: ref, p: 1, em });
      vistos.add(ref);
      gravados++;
    }
    if (completa) {
      for (const { grupo_ref: ref } of db.prepare('SELECT grupo_ref FROM grupos_detectados WHERE canal_id = ? AND participa = 1').all(canalId)) {
        if (vistos.has(ref)) continue;
        db.prepare('UPDATE grupos_detectados SET participa = 0, saiu_em = ? WHERE canal_id = ? AND grupo_ref = ?').run(em, canalId, ref);
        participa.run({ canal: canalId, grupo: ref, p: 0, em });
      }
    }
  })();
  return { gravados, ignorados };
}

/**
 * Participante conhecido de um grupo cadastrado e ativo (telefone OU código interno, nunca os dois).
 * Grupo não corporativo ou inativo: o banco recusa (gatilho) e aqui devolve false.
 */
function registrarParticipante(db, conversaId, { telefone: tel = null, lid = null, nome = null, administrador = false, saiu = false } = {}, em = agora()) {
  const t = tel != null ? String(tel) : null;
  const l = lid != null ? String(lid) : null;
  if ((t == null) === (l == null) || (t != null && !DIGITOS.test(t)) || (l != null && !DIGITOS.test(l))) return false;
  const coluna = t != null ? 'telefone' : 'lid';
  const valor = t ?? l;
  const ja = db.prepare(`SELECT id FROM grupo_participantes WHERE conversa_whatsapp_id = ? AND ${coluna} = ?`).get(conversaId, valor);
  const nomeLimpo = typeof nome === 'string' && nome.trim() ? nome.trim().slice(0, NOME_MAXIMO) : null;
  try {
    if (ja) {
      // Atualizar participante de grupo que saiu do cadastro também é recusado (sem conteúdo novo).
      const cw = db.prepare("SELECT 1 FROM conversas_whatsapp WHERE id = ? AND importacao = 'corporativa' AND situacao = 'ativa'").get(conversaId);
      if (!cw) return false;
      db.prepare(`UPDATE grupo_participantes SET nome = COALESCE(?, nome), administrador = ?, ultima_vez_em = ?, saiu_em = ? WHERE id = ?`)
        .run(nomeLimpo, administrador ? 1 : 0, em, saiu ? em : null, ja.id);
    } else {
      db.prepare(`INSERT INTO grupo_participantes (id, conversa_whatsapp_id, ${coluna}, nome, administrador, primeira_vez_em, ultima_vez_em, saiu_em)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(novoId('participante'), conversaId, valor, nomeLimpo, administrador ? 1 : 0, em, em, saiu ? em : null);
    }
    return true;
  } catch (err) {
    if (/grupo_nao_corporativo/.test(err.message)) return false;
    throw err;
  }
}

/** Ponto de recuperação do grupo neste canal (até quando já recebeu). */
function pontoDeRecuperacao(db, conversaId, canalId) {
  const r = db.prepare('SELECT recebido_ate, recebido_ate_id FROM conversa_canais WHERE conversa_whatsapp_id = ? AND canal_id = ?').get(conversaId, canalId);
  return r ? { ate: r.recebido_ate, id: r.recebido_ate_id } : null;
}

/** Avança o ponto (nunca recua). Devolve true se mudou. */
function avancarPonto(db, conversaId, canalId, { ate, id = null }) {
  if (typeof ate !== 'string' || Number.isNaN(Date.parse(ate))) return false;
  return db.prepare(`UPDATE conversa_canais SET recebido_ate = ?, recebido_ate_id = ?
    WHERE conversa_whatsapp_id = ? AND canal_id = ? AND (recebido_ate IS NULL OR recebido_ate < ?)`).run(ate, id, conversaId, canalId, ate).changes > 0;
}

// ════════════════════════════════════════════════════════════════════════════
// Permissões (contrato §15.3)
// ════════════════════════════════════════════════════════════════════════════

/**
 * O que o usuário pode no grupo, nesta empresa. Papel administrativo não conta.
 * Grupo desativado: ver o histórico sim, enviar não. Classificação removida: nada.
 */
function permissoes(db, { empresaId, usuarioId, conversaId }) {
  const nada = { ver: false, enviar: false };
  if (![empresaId, usuarioId, conversaId].every(v => typeof v === 'string' && v)) return nada;
  const a = db.prepare(`SELECT ga.pode_ver, ga.pode_enviar, cw.situacao FROM grupo_autorizacoes ga
      JOIN conversas_whatsapp cw ON cw.id = ga.conversa_whatsapp_id AND cw.empresa_id = ga.empresa_id
      JOIN empresas e ON e.id = ga.empresa_id AND e.situacao = 'ativa'
      JOIN membros mb ON mb.empresa_id = ga.empresa_id AND mb.usuario_id = ga.usuario_id AND mb.situacao = 'ativo'
      JOIN usuarios u ON u.id = ga.usuario_id AND u.situacao = 'ativo'
     WHERE ga.conversa_whatsapp_id = ? AND ga.empresa_id = ? AND ga.usuario_id = ? AND ga.revogada_em IS NULL
       AND cw.tipo = 'grupo' AND cw.importacao = 'corporativa'`).get(conversaId, empresaId, usuarioId);
  if (!a || !a.pode_ver) return nada;
  return { ver: true, enviar: !!a.pode_enviar && a.situacao === 'ativa' };
}

/**
 * Números pelos quais o usuário pode enviar ao grupo: ele precisa poder enviar no grupo; o número
 * precisa estar no grupo (participa), habilitado (observa) e ser da empresa. Número individual exige,
 * além disso, autorização de envio no próprio número (canal_autorizacoes, §14).
 */
function canaisDeEnvio(db, ctx) {
  if (!permissoes(db, ctx).enviar) return [];
  return db.prepare(`SELECT c.* FROM conversa_canais cc JOIN canais c ON c.id = cc.canal_id
     WHERE cc.conversa_whatsapp_id = @conversa AND cc.participa = 1 AND cc.observa = 1 AND ${SQL_CANAL_DA_EMPRESA}
       AND (COALESCE(c.tipo_numero, 'institucional') = 'institucional'
            OR EXISTS (SELECT 1 FROM canal_autorizacoes ca WHERE ca.empresa_id = @empresa AND ca.canal_id = c.id
                       AND ca.usuario_id = @usuario AND ca.pode_enviar = 1 AND ca.revogada_em IS NULL))
     ORDER BY c.nome`).all({ conversa: ctx.conversaId, empresa: ctx.empresaId, usuario: ctx.usuarioId }).map(canalCurto);
}

/**
 * O grupo pode receber envios da API (mensageria, contratos §17.4) por este número e desta
 * credencial? Exige, na mesma empresa: grupo corporativo ativo e liberado para a API (chave geral
 * do grupo); a aplicação (token geral) ou o modelo (token do modelo) autorizado no grupo e não
 * revogado; número institucional da empresa, no grupo (participa) e habilitado (observa).
 * Conferida no aceite e de novo na hora de sair (o cadastro ou a autorização podem ter mudado).
 * @param {{empresaId:string, conversaId:string, canalId:string, aplicacaoId?:string|null, modeloId?:string|null}} p
 *   exatamente um entre aplicacaoId e modeloId; sem nenhum dos dois a resposta é sempre false
 * @returns {boolean}
 */
function grupoLiberadoParaApi(db, { empresaId, conversaId, canalId, aplicacaoId = null, modeloId = null }) {
  if (![empresaId, conversaId, canalId].every(v => typeof v === 'string' && v)) return false;
  const credencial = [aplicacaoId, modeloId].filter(v => typeof v === 'string' && v);
  if (credencial.length !== 1) return false;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'grupo_api_autorizacoes'").get()) return false;
  const autorizada = db.prepare(`SELECT 1 FROM grupo_api_autorizacoes WHERE conversa_whatsapp_id = ? AND empresa_id = ?
      AND ${aplicacaoId ? 'aplicacao_id' : 'modelo_id'} = ? AND revogada_em IS NULL`).get(conversaId, empresaId, credencial[0]);
  if (!autorizada) return false;
  return !!db.prepare(`SELECT 1 FROM conversas_whatsapp cw
      JOIN empresas e ON e.id = cw.empresa_id AND e.situacao = 'ativa'
      JOIN conversa_canais cc ON cc.conversa_whatsapp_id = cw.id AND cc.canal_id = @canal
      JOIN canais c ON c.id = cc.canal_id
     WHERE cw.id = @conversa AND cw.empresa_id = @empresa AND cw.tipo = 'grupo' AND cw.importacao = 'corporativa'
       AND cw.situacao = 'ativa' AND cw.api_liberado = 1
       AND cc.participa = 1 AND cc.observa = 1 AND COALESCE(c.tipo_numero, 'institucional') = 'institucional'
       AND ${SQL_CANAL_DA_EMPRESA}`).get({ conversa: conversaId, empresa: empresaId, canal: canalId });
}

// ════════════════════════════════════════════════════════════════════════════
// Administração (rotas /canais/:id/grupos e /grupos, rotina talk-canais)
// ════════════════════════════════════════════════════════════════════════════

const ativoEmOutra = (db, empresaId, grupoRef) => !!db.prepare(`SELECT 1 FROM conversas_whatsapp WHERE tipo = 'grupo' AND grupo_ref = ?
  AND importacao = 'corporativa' AND situacao = 'ativa' AND empresa_id <> ?`).get(grupoRef, empresaId);

/** Estado de um grupo para a empresa da sessão: detectado | corporativo | desativado | ambiguo. */
function estadoParaEmpresa(db, empresaId, grupoRef, proprio) {
  if (ativoEmOutra(db, empresaId, grupoRef)) return 'ambiguo';
  if (proprio && proprio.importacao === 'corporativa') return proprio.situacao === 'ativa' ? 'corporativo' : 'desativado';
  return 'detectado';
}

const MOTIVO_AMBIGUO = 'Este grupo está ativo como corporativo em outra empresa. Ele só pode ser ativado aqui depois de desativado lá.';

/** Grupos que a sessão deste canal encontrou, com o estado para a empresa da sessão. */
function listarDetectados(db, empresaId, canalId) {
  const canal = canalDaEmpresa(db, empresaId, canalId);
  if (!canal) throw erro('nao_encontrado', 'Canal não encontrado.');
  if (canal.empresa_dona_id !== empresaId) throw erro('nao_encontrado', 'Canal não encontrado.');
  const linhas = db.prepare('SELECT * FROM grupos_detectados WHERE canal_id = ? ORDER BY COALESCE(nome, grupo_ref) COLLATE NOCASE').all(canal.id);
  return linhas.map((d) => {
    const proprio = db.prepare("SELECT * FROM conversas_whatsapp WHERE tipo = 'grupo' AND empresa_id = ? AND grupo_ref = ?").get(empresaId, d.grupo_ref);
    const estado = estadoParaEmpresa(db, empresaId, d.grupo_ref, proprio);
    return {
      grupo_ref: d.grupo_ref, nome: d.nome || 'Grupo sem nome', participantes: d.participantes, participa: !!d.participa,
      visto_em: d.visto_em, saiu_em: d.saiu_em, estado,
      motivo: estado === 'ambiguo' ? MOTIVO_AMBIGUO : null,
      grupo_id: proprio && proprio.importacao === 'corporativa' ? proprio.id : null,
      historico_preservado: !!(proprio && proprio.importacao !== 'corporativa'),
    };
  });
}

function acharGrupo(db, empresaId, conversaId, { comRemovido = false } = {}) {
  const cw = db.prepare("SELECT * FROM conversas_whatsapp WHERE id = ? AND empresa_id = ? AND tipo = 'grupo'").get(String(conversaId || ''), empresaId);
  if (!cw || (!comRemovido && cw.importacao !== 'corporativa')) throw naoEncontrado();
  return cw;
}

function canaisDoGrupo(db, cw) {
  return db.prepare(`SELECT c.*, cc.participa, cc.observa, cc.recebido_ate FROM conversa_canais cc JOIN canais c ON c.id = cc.canal_id
    WHERE cc.conversa_whatsapp_id = ? ORDER BY c.nome`).all(cw.id)
    .map(c => ({ ...canalCurto(c), participa: !!c.participa, observa: !!c.observa, recebido_ate: c.recebido_ate }));
}

const contarParticipantes = (db, cw) => {
  const conhecidos = db.prepare('SELECT COUNT(*) AS n FROM grupo_participantes WHERE conversa_whatsapp_id = ? AND saiu_em IS NULL').get(cw.id).n;
  const detectados = db.prepare(`SELECT MAX(gd.participantes) AS n FROM grupos_detectados gd JOIN conversa_canais cc ON cc.canal_id = gd.canal_id
    WHERE cc.conversa_whatsapp_id = ? AND gd.grupo_ref = ?`).get(cw.id, cw.grupo_ref).n;
  return Math.max(conhecidos, detectados || 0);
};

function resumoGrupo(db, cw) {
  return {
    id: cw.id, grupo_ref: cw.grupo_ref, nome: cw.nome || 'Grupo sem nome', situacao: cw.situacao,
    estado: estadoParaEmpresa(db, cw.empresa_id, cw.grupo_ref, cw),
    canais: canaisDoGrupo(db, cw), participantes: contarParticipantes(db, cw),
    setores: db.prepare('SELECT COUNT(*) AS n FROM grupo_setores WHERE conversa_whatsapp_id = ?').get(cw.id).n,
    autorizados: db.prepare('SELECT COUNT(*) AS n FROM grupo_autorizacoes WHERE conversa_whatsapp_id = ? AND revogada_em IS NULL AND pode_ver = 1').get(cw.id).n,
    classificada_em: cw.classificada_em, atualizada_em: cw.atualizada_em,
  };
}

function listarDaEmpresa(db, empresaId) {
  return db.prepare(`SELECT * FROM conversas_whatsapp WHERE empresa_id = ? AND tipo = 'grupo' AND importacao = 'corporativa'
    ORDER BY COALESCE(nome, grupo_ref) COLLATE NOCASE`).all(empresaId).map(cw => resumoGrupo(db, cw));
}

function opcoesDaEmpresa(db, empresaId) {
  return {
    setores: db.prepare("SELECT id, nome FROM setores WHERE empresa_id = ? AND situacao = 'ativo' ORDER BY nome").all(empresaId),
    usuarios: db.prepare(`SELECT u.id, u.nome FROM membros mb JOIN usuarios u ON u.id = mb.usuario_id
      WHERE mb.empresa_id = ? AND mb.situacao = 'ativo' AND u.situacao = 'ativo' ORDER BY u.nome`).all(empresaId),
    // Números da empresa que encontraram este grupo (só eles podem observá-lo).
  };
}

function detalhe(db, empresaId, conversaId) {
  const cw = acharGrupo(db, empresaId, conversaId);
  const setores = db.prepare(`SELECT s.id, s.nome FROM grupo_setores gs JOIN setores s ON s.id = gs.setor_id
    WHERE gs.conversa_whatsapp_id = ? ORDER BY s.nome`).all(cw.id);
  const autorizacoes = db.prepare(`SELECT u.id, u.nome, ga.pode_ver, ga.pode_enviar, ga.concedida_em FROM grupo_autorizacoes ga
      JOIN usuarios u ON u.id = ga.usuario_id
     WHERE ga.conversa_whatsapp_id = ? AND ga.revogada_em IS NULL ORDER BY u.nome`).all(cw.id)
    .map(a => ({ id: a.id, nome: a.nome, pode_ver: !!a.pode_ver, pode_enviar: !!a.pode_enviar, concedida_em: a.concedida_em }));
  const canaisPossiveis = db.prepare(`SELECT c.* FROM grupos_detectados gd JOIN canais c ON c.id = gd.canal_id
     WHERE gd.grupo_ref = @grupo AND ${SQL_CANAL_DA_EMPRESA} ORDER BY c.nome`).all({ grupo: cw.grupo_ref, empresa: empresaId }).map(canalCurto);
  const r = resumoGrupo(db, cw);
  return { ...r, motivo: r.estado === 'ambiguo' ? MOTIVO_AMBIGUO : null, setores, autorizacoes,
    opcoes: { ...opcoesDaEmpresa(db, empresaId), canais: canaisPossiveis } };
}

function lerNome(valor, padrao) {
  if (valor === undefined || valor === null || valor === '') return padrao;
  const nome = String(valor).trim();
  if (!nome || nome.length > NOME_MAXIMO) throw campos({ nome: `Informe um nome com até ${NOME_MAXIMO} caracteres.` });
  return nome;
}

/** Converte a recusa do índice "um grupo ativo por empresa" na mensagem para a pessoa. */
function semAmbiguidade(fn) {
  try { return fn(); } catch (err) {
    if (/UNIQUE constraint failed: conversas_whatsapp\.grupo_ref/.test(err.message)) throw erro('conflito', MOTIVO_AMBIGUO);
    throw err;
  }
}

/**
 * Cadastra como corporativo um grupo que o canal encontrou. `empresaId` = empresa responsável,
 * que o chamador já conferiu (empresa da sessão ou uma das que a sessão pode administrar).
 * Reaproveita o registro de uma classificação removida (o histórico continua o mesmo).
 */
function cadastrar(db, { empresaId, usuarioId }, corpo = {}) {
  const canalId = String(corpo.canal_id || '');
  const grupoRef = String(corpo.grupo_ref || '');
  const erros = {};
  const canal = canalDaEmpresa(db, empresaId, canalId);
  if (!canal) erros.canal_id = 'Escolha um número desta empresa.';
  if (!GRUPO.test(grupoRef)) erros.grupo_ref = 'Grupo inválido.';
  if (Object.keys(erros).length) throw campos(erros);
  const detectado = db.prepare('SELECT * FROM grupos_detectados WHERE canal_id = ? AND grupo_ref = ?').get(canal.id, grupoRef);
  if (!detectado) throw campos({ grupo_ref: 'Este número ainda não encontrou o grupo. Atualize a lista de grupos do número.' });
  if (ativoEmOutra(db, empresaId, grupoRef)) throw erro('conflito', MOTIVO_AMBIGUO);
  const nome = lerNome(corpo.nome, detectado.nome || null);
  const em = agora();
  return semAmbiguidade(() => db.transaction(() => {
    const existente = db.prepare("SELECT * FROM conversas_whatsapp WHERE tipo = 'grupo' AND empresa_id = ? AND grupo_ref = ?").get(empresaId, grupoRef);
    if (existente && existente.importacao === 'corporativa') throw erro('conflito', 'Este grupo já está cadastrado como corporativo nesta empresa.');
    let id;
    if (existente) {
      id = existente.id;
      db.prepare(`UPDATE conversas_whatsapp SET importacao = 'corporativa', situacao = 'ativa', situacao_desde = ?, nome = ?,
        classificada_por = ?, classificada_em = ?, atualizada_por = ?, atualizada_em = ? WHERE id = ?`).run(em, nome, usuarioId, em, usuarioId, em, id);
    } else {
      id = novoId('conversa');
      db.prepare(`INSERT INTO conversas_whatsapp (id, empresa_id, tipo, grupo_ref, nome, importacao, situacao, situacao_desde,
        classificada_por, classificada_em, atualizada_por, criada_em, atualizada_em)
        VALUES (?, ?, 'grupo', ?, ?, 'corporativa', 'ativa', ?, ?, ?, ?, ?, ?)`).run(id, empresaId, grupoRef, nome, em, usuarioId, em, usuarioId, em, em);
    }
    db.prepare(`INSERT INTO conversa_canais (conversa_whatsapp_id, canal_id, participa, observa, primeira_vez_em, ultima_vez_em)
      VALUES (?, ?, ?, 1, ?, ?) ON CONFLICT (conversa_whatsapp_id, canal_id) DO UPDATE SET observa = 1, participa = excluded.participa`)
      .run(id, canal.id, detectado.participa, em, em);
    return { grupo: detalhe(db, empresaId, id),
      resumo: `Cadastrou o grupo "${nome || 'sem nome'}" como corporativo pelo número ${canal.nome}${existente ? ' (histórico anterior mantido)' : ''}` };
  })());
}

const listaNomes = (itens) => (itens.length ? itens.map(i => i.nome).join(', ') : 'nenhum');

/** Nome, setores autorizados e números que observam o grupo. Campos ausentes ficam como estão. */
function alterar(db, { empresaId, usuarioId }, conversaId, corpo = {}) {
  const cw = acharGrupo(db, empresaId, conversaId);
  const antes = detalhe(db, empresaId, cw.id);
  const erros = {};
  let setores = null;
  if (corpo.setor_ids !== undefined) {
    if (!Array.isArray(corpo.setor_ids)) erros.setor_ids = 'Envie a lista de setores.';
    else {
      const ids = [...new Set(corpo.setor_ids.map(String))];
      setores = ids.map(id => db.prepare("SELECT id, nome FROM setores WHERE id = ? AND empresa_id = ? AND situacao = 'ativo'").get(id, empresaId));
      if (setores.some(s => !s)) erros.setor_ids = 'Escolha apenas setores ativos desta empresa.';
    }
  }
  let canais = null;
  if (corpo.canal_ids !== undefined) {
    if (!Array.isArray(corpo.canal_ids) || !corpo.canal_ids.length) erros.canal_ids = 'Escolha ao menos um número para observar o grupo.';
    else {
      const ids = [...new Set(corpo.canal_ids.map(String))];
      canais = ids.map(id => {
        const c = canalDaEmpresa(db, empresaId, id);
        const viu = c && db.prepare('SELECT participa FROM grupos_detectados WHERE canal_id = ? AND grupo_ref = ?').get(c.id, cw.grupo_ref);
        return c && viu ? { ...c, participa: viu.participa } : null;
      });
      if (canais.some(c => !c)) erros.canal_ids = 'Escolha apenas números desta empresa que encontraram o grupo.';
    }
  }
  let nome = cw.nome;
  try { nome = lerNome(corpo.nome, cw.nome); } catch (e) { Object.assign(erros, e.campos); }
  if (Object.keys(erros).length) throw campos(erros);
  const em = agora();
  db.transaction(() => {
    db.prepare('UPDATE conversas_whatsapp SET nome = ?, atualizada_por = ?, atualizada_em = ? WHERE id = ?').run(nome, usuarioId, em, cw.id);
    if (setores) {
      db.prepare('DELETE FROM grupo_setores WHERE conversa_whatsapp_id = ?').run(cw.id);
      for (const s of setores) {
        db.prepare('INSERT INTO grupo_setores (conversa_whatsapp_id, empresa_id, setor_id, incluido_por, incluido_em) VALUES (?, ?, ?, ?, ?)').run(cw.id, empresaId, s.id, usuarioId, em);
      }
    }
    if (canais) {
      // Número retirado deixa de observar (observa = 0), sem apagar o que ele já observou.
      db.prepare('UPDATE conversa_canais SET observa = 0 WHERE conversa_whatsapp_id = ?').run(cw.id);
      for (const c of canais) {
        db.prepare(`INSERT INTO conversa_canais (conversa_whatsapp_id, canal_id, participa, observa, primeira_vez_em, ultima_vez_em)
          VALUES (?, ?, ?, 1, ?, ?) ON CONFLICT (conversa_whatsapp_id, canal_id) DO UPDATE SET observa = 1`).run(cw.id, c.id, c.participa, em, em);
      }
    }
  })();
  const depois = detalhe(db, empresaId, cw.id);
  const partes = [];
  if (antes.nome !== depois.nome) partes.push(`nome "${antes.nome}" → "${depois.nome}"`);
  if (setores) partes.push(`setores ${listaNomes(antes.setores)} → ${listaNomes(depois.setores)}`);
  if (canais) partes.push(`números ${listaNomes(antes.canais.filter(c => c.observa))} → ${listaNomes(depois.canais.filter(c => c.observa))}`);
  return { grupo: depois, resumo: `Grupo "${depois.nome}": ${partes.join('; ') || 'sem mudanças'}` };
}

const simNao = (v) => (v ? 'sim' : 'não');

function autorizar(db, { empresaId, usuarioId }, conversaId, alvoId, corpo = {}) {
  const cw = acharGrupo(db, empresaId, conversaId);
  const membro = db.prepare(`SELECT u.id, u.nome FROM membros mb JOIN usuarios u ON u.id = mb.usuario_id
    WHERE mb.empresa_id = ? AND mb.usuario_id = ? AND mb.situacao = 'ativo' AND u.situacao = 'ativo'`).get(empresaId, String(alvoId || ''));
  if (!membro) throw campos({ usuario_id: 'Escolha uma pessoa ativa desta empresa.' });
  const podeVer = corpo.pode_ver === true;
  const podeEnviar = corpo.pode_enviar === true;
  if (podeEnviar && !podeVer) throw campos({ pode_enviar: 'Para enviar, a pessoa também precisa ver o grupo.' });
  if (!podeVer) throw campos({ pode_ver: 'Marque ao menos "pode ver". Para tirar o acesso, use Revogar.' });
  const antes = db.prepare('SELECT pode_ver, pode_enviar FROM grupo_autorizacoes WHERE conversa_whatsapp_id = ? AND usuario_id = ? AND revogada_em IS NULL').get(cw.id, membro.id);
  db.prepare(`INSERT INTO grupo_autorizacoes (conversa_whatsapp_id, empresa_id, usuario_id, pode_ver, pode_enviar, concedida_por, concedida_em)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (conversa_whatsapp_id, usuario_id) DO UPDATE SET pode_ver = excluded.pode_ver,
    pode_enviar = excluded.pode_enviar, concedida_por = excluded.concedida_por, concedida_em = excluded.concedida_em, revogada_em = NULL, revogada_por = NULL`)
    .run(cw.id, empresaId, membro.id, 1, podeEnviar ? 1 : 0, usuarioId, agora());
  const de = antes ? `ver ${simNao(antes.pode_ver)}, enviar ${simNao(antes.pode_enviar)}` : 'sem acesso';
  return { grupo: detalhe(db, empresaId, cw.id),
    resumo: `Grupo "${cw.nome || 'sem nome'}": ${membro.nome} — ${de} → ver sim, enviar ${simNao(podeEnviar)}` };
}

function revogar(db, { empresaId, usuarioId }, conversaId, alvoId) {
  const cw = acharGrupo(db, empresaId, conversaId);
  const linha = db.prepare(`SELECT ga.pode_ver, ga.pode_enviar, u.nome FROM grupo_autorizacoes ga JOIN usuarios u ON u.id = ga.usuario_id
    WHERE ga.conversa_whatsapp_id = ? AND ga.usuario_id = ? AND ga.empresa_id = ? AND ga.revogada_em IS NULL`).get(cw.id, String(alvoId || ''), empresaId);
  if (!linha) throw erro('nao_encontrado', 'Autorização não encontrada.');
  db.prepare('UPDATE grupo_autorizacoes SET revogada_em = ?, revogada_por = ? WHERE conversa_whatsapp_id = ? AND usuario_id = ?')
    .run(agora(), usuarioId, cw.id, String(alvoId));
  return { grupo: detalhe(db, empresaId, cw.id),
    resumo: `Grupo "${cw.nome || 'sem nome'}": ${linha.nome} — ver ${simNao(linha.pode_ver)}, enviar ${simNao(linha.pode_enviar)} → sem acesso` };
}

/** Ativar volta a gravar; desativar para de gravar (histórico fica visível a quem vê, sem envio). */
function definirSituacao(db, { empresaId, usuarioId }, conversaId, situacao) {
  const cw = acharGrupo(db, empresaId, conversaId);
  if (!['ativa', 'inativa'].includes(situacao)) throw campos({ situacao: 'Use ativa ou inativa.' });
  if (cw.situacao === situacao) return { grupo: detalhe(db, empresaId, cw.id), resumo: null };
  if (situacao === 'ativa' && ativoEmOutra(db, empresaId, cw.grupo_ref)) throw erro('conflito', MOTIVO_AMBIGUO);
  const em = agora();
  semAmbiguidade(() => db.prepare('UPDATE conversas_whatsapp SET situacao = ?, situacao_desde = ?, atualizada_por = ?, atualizada_em = ? WHERE id = ?')
    .run(situacao, em, usuarioId, em, cw.id));
  const texto = { ativa: 'ativo', inativa: 'desativado' };
  return { grupo: detalhe(db, empresaId, cw.id),
    resumo: `Grupo "${cw.nome || 'sem nome'}": ${texto[cw.situacao]} → ${texto[situacao]}` };
}

/**
 * Remove a classificação corporativa: para de gravar, revoga as autorizações e tira o grupo da
 * lista. Nada é apagado: mensagens, observações e participantes ficam (cadastrar de novo retoma).
 */
function removerClassificacao(db, { empresaId, usuarioId }, conversaId) {
  const cw = acharGrupo(db, empresaId, conversaId);
  const em = agora();
  let revogadas = 0;
  db.transaction(() => {
    db.prepare(`UPDATE conversas_whatsapp SET importacao = 'ignorada', situacao = 'inativa', situacao_desde = ?, atualizada_por = ?, atualizada_em = ?
      WHERE id = ?`).run(em, usuarioId, em, cw.id);
    revogadas = db.prepare('UPDATE grupo_autorizacoes SET revogada_em = ?, revogada_por = ? WHERE conversa_whatsapp_id = ? AND revogada_em IS NULL')
      .run(em, usuarioId, cw.id).changes;
  })();
  const mensagens = db.prepare('SELECT COUNT(*) AS n FROM conversa_mensagens WHERE conversa_whatsapp_id = ?').get(cw.id).n;
  return { grupo_id: cw.id, mensagens_preservadas: mensagens, autorizacoes_revogadas: revogadas,
    resumo: `Grupo "${cw.nome || 'sem nome'}": corporativo → classificação removida (${mensagens} mensagem(ns) preservada(s), ${revogadas} autorização(ões) revogada(s))` };
}

function participantes(db, empresaId, conversaId) {
  const cw = acharGrupo(db, empresaId, conversaId);
  return db.prepare(`SELECT * FROM grupo_participantes WHERE conversa_whatsapp_id = ?
    ORDER BY saiu_em IS NOT NULL, COALESCE(nome, telefone, lid) COLLATE NOCASE`).all(cw.id).map(p => ({
    id: p.id, nome: p.nome || 'Participante sem nome',
    identificacao: p.telefone ? telefone.mascarar(p.telefone) : mascararLid(p.lid),
    forma: p.telefone ? 'telefone' : 'codigo_interno', administrador: !!p.administrador,
    no_grupo: !p.saiu_em, primeira_vez_em: p.primeira_vez_em, ultima_vez_em: p.ultima_vez_em,
  }));
}

// ════════════════════════════════════════════════════════════════════════════
// Central de Atendimento (rotina talk-atendimento + autorização no grupo)
// ════════════════════════════════════════════════════════════════════════════

const PREVIA = 140;
const previa = (t) => (typeof t === 'string' ? (t.length > PREVIA ? `${t.slice(0, PREVIA - 1)}…` : t) : null);

function autorDaMensagem(db, cm) {
  if (cm.autor_tipo === 'proprio') return { tipo: 'proprio', nome: 'Número da empresa', identificacao: null };
  if (cm.autor_tipo !== 'participante') return { tipo: 'desconhecido', nome: 'Autor não identificado', identificacao: null };
  const coluna = cm.autor_telefone ? 'telefone' : 'lid';
  const valor = cm.autor_telefone || cm.autor_lid;
  const p = db.prepare(`SELECT nome FROM grupo_participantes WHERE conversa_whatsapp_id = ? AND ${coluna} = ?`).get(cm.conversa_whatsapp_id, valor);
  return { tipo: 'participante', nome: p?.nome || 'Participante',
    identificacao: cm.autor_telefone ? telefone.mascarar(cm.autor_telefone) : mascararLid(cm.autor_lid) };
}

function canalDaMensagem(db, cm) {
  const c = db.prepare(`SELECT c.* FROM canais c WHERE c.id IN (
      SELECT canal_id FROM mensagem_observacoes WHERE conversa_mensagem_id = ?
      UNION SELECT canal_id FROM observacoes_sem_identificador WHERE conversa_mensagem_id = ?)
    ORDER BY c.nome LIMIT 1`).get(cm.id, cm.id);
  return canalCurto(c);
}

function atendimentoCurto(db, id) {
  if (!id) return null;
  const a = db.prepare('SELECT id, protocolo, situacao FROM conversas WHERE id = ?').get(id);
  return a ? { id: a.id, protocolo: a.protocolo, situacao: a.situacao } : null;
}

/**
 * Dados de grupo de um atendimento para a Central. Atendimento de outra empresa: 404. Atendimento
 * que não é de grupo: { grupo: null }. Sem autorização no grupo: só nome e `restrito: true`.
 */
function grupoDoAtendimento(db, { empresaId, usuarioId }, atendimentoId) {
  const atd = db.prepare('SELECT * FROM conversas WHERE id = ? AND empresa_id = ?').get(String(atendimentoId || ''), empresaId);
  if (!atd) throw erro('nao_encontrado', 'Conversa não encontrada.');
  const cw = atd.conversa_whatsapp_id
    ? db.prepare("SELECT * FROM conversas_whatsapp WHERE id = ? AND empresa_id = ? AND tipo = 'grupo'").get(atd.conversa_whatsapp_id, empresaId) : null;
  if (!cw) return { grupo: null };
  const perm = permissoes(db, { empresaId, usuarioId, conversaId: cw.id });
  const grupo = { id: cw.id, nome: cw.nome || 'Grupo sem nome', situacao: cw.importacao === 'corporativa' ? cw.situacao : 'removido' };
  if (!perm.ver) return { grupo, restrito: true, permissao: { ver: false, enviar: false, corrigir: false } };
  const ligadas = db.prepare(`SELECT * FROM conversa_mensagens WHERE conversa_whatsapp_id = ?
      AND (atendimento_id = ? OR associacao IN ('pendente', 'ambigua')) ORDER BY em DESC, id DESC LIMIT 200`).all(cw.id, atd.id);
  const itemDe = db.prepare('SELECT id FROM conversa_itens WHERE conversa_mensagem_id = ? AND conversa_id = ?');
  const mensagens = ligadas.reverse().map(cm => ({
    id: cm.id, item_id: itemDe.get(cm.id, atd.id)?.id || null, direcao: cm.direcao, em: cm.em, tipo: cm.tipo,
    previa: cm.atendimento_id === atd.id ? null : previa(cm.texto),
    autor: autorDaMensagem(db, cm), canal: canalDaMensagem(db, cm),
    associacao: { estado: cm.associacao, atendimento: atendimentoCurto(db, cm.atendimento_id) },
  }));
  const atendimentos = db.prepare(`SELECT id, protocolo, situacao FROM conversas WHERE conversa_whatsapp_id = ? AND empresa_id = ?
    AND (situacao = 'aberta' OR id = ?) ORDER BY aberta_em DESC LIMIT 50`).all(cw.id, empresaId, atd.id);
  return {
    grupo: { ...grupo, canais: canaisDoGrupo(db, cw).filter(c => c.observa).map(({ recebido_ate, ...c }) => c) },
    restrito: false,
    permissao: { ver: true, enviar: perm.enviar, corrigir: true },
    canais_envio: canaisDeEnvio(db, { empresaId, usuarioId, conversaId: cw.id }),
    mensagens, atendimentos,
    pendentes: mensagens.filter(m => ['pendente', 'ambigua'].includes(m.associacao.estado)).length,
  };
}

/**
 * Corrige a que atendimento uma mensagem do grupo pertence (null = sem atendimento). Exige ver o
 * grupo; o destino precisa ser atendimento aberto deste grupo e desta empresa (o banco confere de novo).
 * A linha do tempo acompanha a associação, inclusive quando ela é removida.
 */
function corrigirAssociacao(db, { empresaId, usuarioId }, conversaId, mensagemId, atendimentoId) {
  const cw = acharGrupo(db, empresaId, conversaId, { comRemovido: true });
  if (!permissoes(db, { empresaId, usuarioId, conversaId: cw.id }).ver) throw naoEncontrado();
  const cm = db.prepare('SELECT * FROM conversa_mensagens WHERE id = ? AND conversa_whatsapp_id = ?').get(String(mensagemId || ''), cw.id);
  if (!cm) throw erro('nao_encontrado', 'Mensagem não encontrada.');
  let destino = null;
  if (atendimentoId != null && atendimentoId !== '') {
    destino = db.prepare(`SELECT id, protocolo FROM conversas WHERE id = ? AND empresa_id = ? AND conversa_whatsapp_id = ? AND situacao = 'aberta'`)
      .get(String(atendimentoId), empresaId, cw.id);
    if (!destino) throw campos({ atendimento_id: 'Escolha um atendimento aberto deste grupo.' });
  }
  const antes = atendimentoCurto(db, cm.atendimento_id);
  if ((antes?.id || null) === (destino?.id || null) && ['automatica', 'manual', 'sem_atendimento'].includes(cm.associacao)) {
    return { mensagem_id: cm.id, associacao: { estado: cm.associacao, atendimento: antes }, resumo: null };
  }
  const em = agora();
  db.transaction(() => {
    if (destino) {
      require('../grupos/associacao-atendimento').ligar(db, { ...cm, empresa_id: empresaId }, destino.id, 'manual', usuarioId);
    } else {
      const item = db.prepare('SELECT conversa_id, grupo_nao_lida FROM conversa_itens WHERE conversa_mensagem_id = ?').get(cm.id);
      if (item && item.grupo_nao_lida === null && cm.direcao === 'entrada') throw erro('conflito', 'Marque o atendimento de origem como lido antes de remover esta associação anterior à atualização.');
      if (item?.grupo_nao_lida === 1) db.prepare('UPDATE conversas SET nao_lidas = MAX(0, nao_lidas - 1) WHERE id = ?').run(item.conversa_id);
      db.prepare('DELETE FROM conversa_itens WHERE conversa_mensagem_id = ?').run(cm.id);
      db.prepare(`UPDATE conversa_mensagens SET atendimento_id = NULL, associacao = 'sem_atendimento', associada_por = ?, associada_em = ? WHERE id = ?`)
        .run(usuarioId, em, cm.id);
    }
  })();
  return { mensagem_id: cm.id, associacao: { estado: destino ? 'manual' : 'sem_atendimento', atendimento: destino ? { id: destino.id, protocolo: destino.protocolo, situacao: 'aberta' } : null },
    resumo: `Mensagem do grupo "${cw.nome || 'sem nome'}": ${antes ? antes.protocolo : (cm.associacao === 'sem_atendimento' ? 'sem atendimento' : 'sem atendimento definido')} → ${destino ? destino.protocolo : 'sem atendimento'}` };
}

module.exports = {
  GRUPO, ativo,
  // processamento
  destinoDoGrupo, registrarDetectados, registrarParticipante, pontoDeRecuperacao, avancarPonto,
  // permissões
  permissoes, canaisDeEnvio, grupoLiberadoParaApi,
  // administração
  listarDetectados, listarDaEmpresa, detalhe, cadastrar, alterar, autorizar, revogar, definirSituacao,
  removerClassificacao, participantes, canalDaEmpresa,
  // Central
  grupoDoAtendimento, corrigirAssociacao,
};
