'use strict';

// Fundação do modelo híbrido (J2A Consultoria): número institucional por setores, número
// individual de um usuário, ou os dois na mesma empresa. PROVA LOCAL (especificação §1.5):
// o esquema abaixo também é reutilizado pelos testes isolados. A migração 16 contém a mesma
// estrutura para que as rotas reais possam ser homologadas sem alterar canais existentes.
//
// Regras desta prova (propostas; as pendentes estão marcadas):
//  - Institucional: atende quem é dos setores do número. Sem lista de setores = todos os setores
//    da empresa que atende o número (comportamento de hoje). Responsável e transferência seguem
//    as regras atuais. Número compartilhado com o IA Command é sempre institucional (§1.8).
//  - Individual: tem um titular (usuário ativo da empresa). Na Central, só o titular e quem tiver
//    autorização explícita veem e enviam; papel (admin/supervisor) não dá acesso. Transferir não
//    concede nada.
//  - D11 (decidida): a rotina Histórico de mensagens (talk-mensagens) consulta o histórico da
//    empresa inteira, inclusive de números individuais, mas não dá direito de enviar. Administrar
//    números e autorizações depende da rotina Canais (talk-canais). As duas vêm dos direitos de
//    acesso do IAHub (ou do papel do Talk).
//  - Autorização é POR EMPRESA (empresa_id na chave): o mesmo usuário e o mesmo número em duas
//    empresas têm autorizações independentes; conceder, revogar ou inativar numa não mexe na outra.
//  - Número individual em mais de uma empresa: recusado (pendente: decisão de produto).
//  - Celular de login (usuarios.telefone) e número conectado (canais.numero) são coisas
//    separadas: cadastrar ou classificar nunca cria canal, nunca liga sessão, nunca lê QR.

const { erro } = require('../erros');
const { agora } = require('../ids');
const telefone = require('../seguranca/telefone');
const { ROTINAS } = require('../acesso/papeis');

const ESQUEMA_ATUACAO_PROVA = `
  ALTER TABLE canais ADD COLUMN tipo_numero TEXT NOT NULL DEFAULT 'institucional' CHECK (tipo_numero IN ('institucional', 'individual'));
  ALTER TABLE canais ADD COLUMN titular_usuario_id TEXT REFERENCES usuarios(id) ON DELETE SET NULL;

  -- Setores que atendem pelo número institucional (sem linha = todos os setores da empresa).
  CREATE TABLE canal_setores (
    canal_id    TEXT NOT NULL REFERENCES canais(id) ON DELETE CASCADE,
    empresa_id  TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
    setor_id    TEXT NOT NULL REFERENCES setores(id) ON DELETE CASCADE,
    PRIMARY KEY (canal_id, setor_id)
  );
  CREATE INDEX idx_canal_setores_empresa ON canal_setores (empresa_id, canal_id);

  -- Quem vê/envia por um número, POR EMPRESA. Único caminho para número individual.
  CREATE TABLE canal_autorizacoes (
    empresa_id    TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
    canal_id      TEXT NOT NULL REFERENCES canais(id) ON DELETE CASCADE,
    usuario_id    TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    pode_ver      INTEGER NOT NULL DEFAULT 0 CHECK (pode_ver IN (0, 1)),
    pode_enviar   INTEGER NOT NULL DEFAULT 0 CHECK (pode_enviar IN (0, 1)),
    origem        TEXT NOT NULL DEFAULT 'concedida' CHECK (origem IN ('titular', 'concedida')),
    concedida_por TEXT,
    concedida_em  TEXT NOT NULL,
    revogada_em   TEXT,
    revogada_por  TEXT,
    PRIMARY KEY (empresa_id, canal_id, usuario_id)
  );
  CREATE INDEX idx_canal_autorizacoes_usuario ON canal_autorizacoes (usuario_id, empresa_id);
`;

/** Aplica o esquema da prova (só testes, banco temporário). */
function aplicarEsquemaAtuacaoProva(db) {
  if (ativo(db)) return;
  db.exec(ESQUEMA_ATUACAO_PROVA);
}

/** O banco tem o modelo híbrido? Conferido a cada chamada (barato) para nunca guardar estado velho. */
function ativo(db) {
  return !!db.prepare("SELECT 1 FROM pragma_table_info('canais') WHERE name = 'tipo_numero'").get();
}

/** Tipo do número ('institucional' quando o modelo híbrido não existe no banco). */
function tipoDoCanal(db, canalId) {
  if (!ativo(db)) return 'institucional';
  return db.prepare('SELECT tipo_numero FROM canais WHERE id = ?').get(canalId)?.tipo_numero || 'institucional';
}

/** Autorização ativa do usuário no número, nesta empresa: { ver, enviar }. */
function autorizacao(db, { empresaId, canalId, usuarioId }) {
  if (!ativo(db)) return { ver: false, enviar: false };
  const a = db.prepare(`SELECT ca.pode_ver, ca.pode_enviar FROM canal_autorizacoes ca
      JOIN membros mb ON mb.usuario_id = ca.usuario_id AND mb.empresa_id = ca.empresa_id AND mb.situacao = 'ativo'
      JOIN usuarios u ON u.id = ca.usuario_id AND u.situacao = 'ativo'
     WHERE ca.empresa_id = ? AND ca.canal_id = ? AND ca.usuario_id = ? AND ca.revogada_em IS NULL`).get(empresaId, canalId, usuarioId);
  return { ver: !!a?.pode_ver, enviar: !!a?.pode_ver && !!a?.pode_enviar };
}

/** O setor pode atender pelo número? Sem lista de setores no número = todos (como hoje). */
function setorNoCanal(db, { empresaId, canalId, setorId }) {
  if (!ativo(db)) return true;
  const lista = db.prepare('SELECT setor_id FROM canal_setores WHERE canal_id = ? AND empresa_id = ?').all(canalId, empresaId).map(r => r.setor_id);
  return !lista.length || lista.includes(setorId);
}

/**
 * Visibilidade das conversas em lista/contadores (SQL para WHERE, parâmetros @empresa e @usuario).
 * `base` é a regra de hoje (setor, responsável, supervisão). Número individual sai da regra de hoje
 * e passa a valer só a autorização de ver NESTA empresa (titular incluído; papel não conta).
 * Sem o modelo híbrido devolve `base` sem mudança.
 */
function filtroVisivel(db, base, alias = 'cv') {
  if (!ativo(db)) return base;
  const individual = `EXISTS (SELECT 1 FROM canais cn_i WHERE cn_i.id = ${alias}.canal_id AND cn_i.tipo_numero = 'individual')`;
  const autorizado = `EXISTS (SELECT 1 FROM canal_autorizacoes ca_i
      JOIN membros mb_i ON mb_i.usuario_id = ca_i.usuario_id AND mb_i.empresa_id = ca_i.empresa_id AND mb_i.situacao = 'ativo'
      JOIN usuarios u_i ON u_i.id = ca_i.usuario_id AND u_i.situacao = 'ativo'
     WHERE ca_i.empresa_id = @empresa AND ca_i.canal_id = ${alias}.canal_id AND ca_i.usuario_id = @usuario AND ca_i.pode_ver = 1 AND ca_i.revogada_em IS NULL)`;
  return `(((${base}) AND NOT ${individual}) OR (${alias}.empresa_id = @empresa AND ${individual} AND ${autorizado}))`;
}

/**
 * O destinatário consegue continuar uma conversa pelo número dela? Institucional: o número ainda
 * atende a empresa e o setor da conversa atende por ele. Individual: autorização de ver E enviar,
 * nesta empresa, já existente (transferir não concede).
 * @returns {{ tipo: string, ok: boolean }}
 */
function podeContinuar(db, cv, usuarioId) {
  const canal = db.prepare('SELECT id, uso, atendimento_empresa_id FROM canais WHERE id = ?').get(cv.canal_id);
  const tipo = canal ? tipoDoCanal(db, canal.id) : 'institucional';
  if (!canal || !['atendimento', 'compartilhado'].includes(canal.uso) || canal.atendimento_empresa_id !== cv.empresa_id) return { tipo, ok: false };
  if (tipo === 'institucional') return { tipo, ok: setorNoCanal(db, { empresaId: cv.empresa_id, canalId: canal.id, setorId: cv.setor_id }) };
  return { tipo, ok: autorizacao(db, { empresaId: cv.empresa_id, canalId: canal.id, usuarioId }).enviar };
}

/** Revoga as autorizações do usuário NESTA empresa (inativação). As de outras empresas ficam. */
function revogarDoUsuario(db, { empresaId, usuarioId, por = null }) {
  if (!ativo(db)) return 0;
  return db.prepare(`UPDATE canal_autorizacoes SET revogada_em = ?, revogada_por = ?
      WHERE empresa_id = ? AND usuario_id = ? AND revogada_em IS NULL`).run(agora(), por, empresaId, usuarioId).changes;
}

// ── Cadastro (administração da empresa) ─────────────────────────────────────
// As rotas administrativas ficam em rotas/canais.js e exigem talk-canais.

// D11 (decidida): administrar os números e as autorizações por número depende da rotina Canais
// (talk-canais), liberada por usuário e empresa nos direitos de acesso do IAHub (IA Gestão ›
// Usuários › Permissões) ou pelo papel do Talk. Não há rotina nova.
const exigirAdministracao = (acesso) => {
  if (!Array.isArray(acesso?.rotinas) || !acesso.rotinas.includes(ROTINAS.canais)) {
    throw erro('sem_permissao', 'Você não tem permissão para configurar os números. Fale com o administrador da empresa.');
  }
};
const invalido = (campos) => erro('requisicao_invalida', 'Confira os campos destacados.', { campos });

function exigirModelo(db) {
  if (!ativo(db)) throw erro('recurso_nao_suportado', 'O cadastro de números por setor e individuais ainda não está disponível.');
}

/** Canal que a empresa da sessão usa para atendimento; outro = 404 (não revela). */
function canalDaEmpresa(db, empresaId, canalId) {
  const c = db.prepare('SELECT * FROM canais WHERE id = ? AND atendimento_empresa_id = ?').get(String(canalId || ''), empresaId);
  if (!c || !['atendimento', 'compartilhado'].includes(c.uso)) throw erro('nao_encontrado', 'Número não encontrado nesta empresa.');
  return c;
}

/** Membro ativo da empresa (ou null). */
function membroAtivo(db, empresaId, usuarioId) {
  return db.prepare(`SELECT u.id, u.nome, u.telefone FROM membros mb JOIN usuarios u ON u.id = mb.usuario_id
      WHERE mb.empresa_id = ? AND mb.usuario_id = ? AND mb.situacao = 'ativo' AND u.situacao = 'ativo'`).get(empresaId, String(usuarioId || '')) || null;
}

/** Empresas além desta que usam o número (dona diferente ou vinculadas). */
function outrasEmpresasDoCanal(db, canal, empresaId) {
  const vinc = db.prepare('SELECT empresa_id FROM canal_empresas WHERE canal_id = ? AND empresa_id <> ?').all(canal.id, empresaId).map(r => r.empresa_id);
  return [...new Set([...(canal.empresa_dona_id !== empresaId ? [canal.empresa_dona_id] : []), ...vinc])];
}

/**
 * Classifica um número de atendimento da empresa. Não liga sessão, não troca o número conectado,
 * não cria canal. Tudo numa transação.
 *  - institucional: { tipo: 'institucional', setor_ids?: [] } (vazio = todos os setores da empresa);
 *  - individual:    { tipo: 'individual', titular_id } (titular ganha ver+enviar, origem 'titular').
 * Recusa (pendente de decisão): número compartilhado com o IA Command como individual; individual
 * usado por outra empresa; trocar o tipo ou o titular com conversa aberta; trocar o titular.
 */
function definirNumero(db, acesso, canalId, b = {}) {
  exigirAdministracao(acesso);
  exigirModelo(db);
  const empresaId = acesso.empresaId;
  if (!['institucional', 'individual'].includes(b.tipo)) throw invalido({ tipo: 'Escolha institucional ou individual.' });
  return db.transaction(() => {
    const canal = canalDaEmpresa(db, empresaId, canalId);
    const abertas = db.prepare("SELECT COUNT(*) AS n FROM conversas WHERE canal_id = ? AND situacao = 'aberta'").get(canal.id).n;
    const t = agora();
    if (b.tipo === 'institucional') {
      if (canal.tipo_numero === 'individual' && abertas) {
        throw erro('conflito', 'Este número individual tem conversas abertas. Encerre ou transfira antes de trocar o tipo.');
      }
      const ids = b.setor_ids === undefined ? [] : b.setor_ids;
      if (!Array.isArray(ids) || ids.some(i => typeof i !== 'string') || new Set(ids).size !== ids.length) throw invalido({ setor_ids: 'Lista de setores inválida.' });
      const validos = ids.length ? db.prepare(`SELECT id FROM setores WHERE empresa_id = ? AND situacao = 'ativo' AND id IN (${ids.map(() => '?').join(',')})`).all(empresaId, ...ids) : [];
      if (validos.length !== ids.length) throw invalido({ setor_ids: 'Há setor inexistente ou inativo nesta empresa.' });
      if (ids.length && canal.setor_padrao_id && !ids.includes(canal.setor_padrao_id)) {
        throw invalido({ setor_ids: 'Inclua o setor que recebe as conversas novas deste número (setor padrão).' });
      }
      db.prepare("UPDATE canais SET tipo_numero = 'institucional', titular_usuario_id = NULL, atualizado_em = ? WHERE id = ?").run(t, canal.id);
      db.prepare('DELETE FROM canal_setores WHERE canal_id = ? AND empresa_id = ?').run(canal.id, empresaId);
      const ins = db.prepare('INSERT INTO canal_setores (canal_id, empresa_id, setor_id) VALUES (?, ?, ?)');
      for (const s of ids) ins.run(canal.id, empresaId, s);
      return configuracaoDoCanal(db, empresaId, canal.id);
    }
    if (canal.uso === 'compartilhado') throw erro('conflito', 'O número compartilhado com o IA Command é sempre institucional.');
    const outras = outrasEmpresasDoCanal(db, canal, empresaId);
    if (outras.length) throw erro('conflito', 'Este número também é usado por outra empresa. Número individual em mais de uma empresa ainda não é permitido.');
    const aplicacoes = db.prepare('SELECT COUNT(*) AS n FROM aplicacao_canais WHERE canal_id = ?').get(canal.id).n;
    if (aplicacoes) {
      throw erro('conflito', 'Este número está autorizado para uma aplicação integrada. Remova essa autorização antes de torná-lo individual.');
    }
    const titular = membroAtivo(db, empresaId, b.titular_id);
    if (!titular) throw invalido({ titular_id: 'Escolha um usuário ativo desta empresa.' });
    if (canal.tipo_numero === 'individual' && canal.titular_usuario_id && canal.titular_usuario_id !== titular.id) {
      throw erro('conflito', 'Trocar o titular de um número individual ainda não é permitido (política de sessão pendente).');
    }
    if (canal.tipo_numero !== 'individual' && abertas) {
      throw erro('conflito', 'Este número tem conversas abertas. Encerre ou transfira antes de torná-lo individual.');
    }
    db.prepare("UPDATE canais SET tipo_numero = 'individual', titular_usuario_id = ?, atualizado_em = ? WHERE id = ?").run(titular.id, t, canal.id);
    db.prepare('DELETE FROM canal_setores WHERE canal_id = ? AND empresa_id = ?').run(canal.id, empresaId);
    db.prepare(`INSERT INTO canal_autorizacoes (empresa_id, canal_id, usuario_id, pode_ver, pode_enviar, origem, concedida_por, concedida_em)
        VALUES (?, ?, ?, 1, 1, 'titular', ?, ?)
        ON CONFLICT (empresa_id, canal_id, usuario_id) DO UPDATE SET pode_ver = 1, pode_enviar = 1, origem = 'titular',
          concedida_por = excluded.concedida_por, concedida_em = excluded.concedida_em, revogada_em = NULL, revogada_por = NULL`)
      .run(empresaId, canal.id, titular.id, acesso.usuarioId, t);
    return configuracaoDoCanal(db, empresaId, canal.id);
  }).immediate();
}

/**
 * Autorização explícita de um terceiro num número INDIVIDUAL desta empresa (nunca automática).
 * Pendente (D11): quem pode conceder — nesta prova, só a administração da empresa.
 */
function autorizar(db, acesso, canalId, usuarioId, { pode_ver = false, pode_enviar = false } = {}) {
  exigirAdministracao(acesso);
  exigirModelo(db);
  if (typeof pode_ver !== 'boolean' || typeof pode_enviar !== 'boolean' || (pode_enviar && !pode_ver)) {
    throw invalido({ pode_enviar: 'Para enviar, a pessoa precisa também poder ver.' });
  }
  return db.transaction(() => {
    const canal = canalDaEmpresa(db, acesso.empresaId, canalId);
    if (canal.tipo_numero !== 'individual') throw erro('conflito', 'Número institucional não usa autorização por pessoa: o acesso é pelos setores.');
    if (!membroAtivo(db, acesso.empresaId, usuarioId)) throw invalido({ usuario_id: 'Escolha um usuário ativo desta empresa.' });
    if (usuarioId === canal.titular_usuario_id) throw erro('conflito', 'O titular já tem acesso ao próprio número.');
    db.prepare(`INSERT INTO canal_autorizacoes (empresa_id, canal_id, usuario_id, pode_ver, pode_enviar, origem, concedida_por, concedida_em)
        VALUES (?, ?, ?, ?, ?, 'concedida', ?, ?)
        ON CONFLICT (empresa_id, canal_id, usuario_id) DO UPDATE SET pode_ver = excluded.pode_ver, pode_enviar = excluded.pode_enviar,
          concedida_por = excluded.concedida_por, concedida_em = excluded.concedida_em, revogada_em = NULL, revogada_por = NULL`)
      .run(acesso.empresaId, canal.id, usuarioId, pode_ver ? 1 : 0, pode_enviar ? 1 : 0, acesso.usuarioId, agora());
    return configuracaoDoCanal(db, acesso.empresaId, canal.id);
  }).immediate();
}

/** Revoga a autorização de um terceiro (a do titular só sai pela inativação). */
function revogar(db, acesso, canalId, usuarioId) {
  exigirAdministracao(acesso);
  exigirModelo(db);
  const canal = canalDaEmpresa(db, acesso.empresaId, canalId);
  if (usuarioId === canal.titular_usuario_id) throw erro('conflito', 'A autorização do titular só sai com a inativação dele.');
  db.prepare(`UPDATE canal_autorizacoes SET revogada_em = ?, revogada_por = ? WHERE empresa_id = ? AND canal_id = ? AND usuario_id = ? AND revogada_em IS NULL`)
    .run(agora(), acesso.usuarioId, acesso.empresaId, canal.id, String(usuarioId || ''));
  return configuracaoDoCanal(db, acesso.empresaId, canal.id);
}

/** Como o número está configurado nesta empresa (sem conteúdo de conversa). */
function configuracaoDoCanal(db, empresaId, canalId) {
  const c = db.prepare('SELECT id, nome, numero, uso, tipo_numero, titular_usuario_id, setor_padrao_id, ligado FROM canais WHERE id = ?').get(canalId);
  const setores = db.prepare(`SELECT s.id, s.nome FROM canal_setores cs JOIN setores s ON s.id = cs.setor_id
      WHERE cs.canal_id = ? AND cs.empresa_id = ? ORDER BY s.nome`).all(canalId, empresaId);
  const autorizados = db.prepare(`SELECT ca.usuario_id AS id, u.nome, ca.pode_ver, ca.pode_enviar, ca.origem FROM canal_autorizacoes ca
      JOIN usuarios u ON u.id = ca.usuario_id WHERE ca.empresa_id = ? AND ca.canal_id = ? AND ca.revogada_em IS NULL ORDER BY u.nome`).all(empresaId, canalId);
  const titular = c.titular_usuario_id ? db.prepare('SELECT id, nome FROM usuarios WHERE id = ?').get(c.titular_usuario_id) : null;
  return {
    id: c.id, nome: c.nome, numero_mascarado: c.numero ? telefone.mascarar(c.numero) : null, uso: c.uso, tipo: c.tipo_numero,
    titular, setores: c.tipo_numero === 'institucional' ? (setores.length ? setores : 'todos') : [],
    autorizados: autorizados.map(a => ({ id: a.id, nome: a.nome, pode_ver: !!a.pode_ver, pode_enviar: !!a.pode_enviar, origem: a.origem })),
  };
}

/**
 * Por onde a pessoa atua nesta empresa: setores, números institucionais dos setores dela e números
 * individuais (titular ou autorizada). Mostra o celular de login separado do número conectado.
 * cenario: 'institucional' | 'individual' | 'combinado' | 'nenhum'.
 */
function atuacaoDoUsuario(db, acesso, usuarioId) {
  exigirAdministracao(acesso);
  exigirModelo(db);
  const empresaId = acesso.empresaId;
  const u = db.prepare(`SELECT u.id, u.nome, u.telefone, mb.situacao FROM membros mb JOIN usuarios u ON u.id = mb.usuario_id
      WHERE mb.empresa_id = ? AND mb.usuario_id = ?`).get(empresaId, String(usuarioId || ''));
  if (!u) throw erro('nao_encontrado', 'Usuário não encontrado nesta empresa.');
  const setores = db.prepare(`SELECT s.id, s.nome FROM setor_membros sm JOIN setores s ON s.id = sm.setor_id
      WHERE sm.usuario_id = ? AND s.empresa_id = ? AND s.situacao = 'ativo' ORDER BY s.nome`).all(u.id, empresaId);
  const ativoAqui = u.situacao === 'ativo';
  const ids = new Set(setores.map(s => s.id));
  const institucionais = !ativoAqui ? [] : db.prepare(`SELECT id FROM canais WHERE atendimento_empresa_id = ? AND uso IN ('atendimento', 'compartilhado')
      AND tipo_numero = 'institucional' ORDER BY nome`).all(empresaId).map(r => configuracaoDoCanal(db, empresaId, r.id))
    .filter(c => c.setores === 'todos' ? ids.size > 0 : c.setores.some(s => ids.has(s.id)));
  const individuais = !ativoAqui ? [] : db.prepare(`SELECT c.id, ca.pode_ver, ca.pode_enviar FROM canais c JOIN canal_autorizacoes ca ON ca.canal_id = c.id
      WHERE ca.empresa_id = ? AND ca.usuario_id = ? AND ca.revogada_em IS NULL AND c.tipo_numero = 'individual' AND c.atendimento_empresa_id = ?
      ORDER BY c.nome`).all(empresaId, u.id, empresaId)
    .map(r => {
      const c = configuracaoDoCanal(db, empresaId, r.id);
      return { id: c.id, nome: c.nome, numero_mascarado: c.numero_mascarado, titular: c.titular?.id === u.id, pode_ver: !!r.pode_ver, pode_enviar: !!r.pode_ver && !!r.pode_enviar };
    });
  const cenario = institucionais.length && individuais.length ? 'combinado' : institucionais.length ? 'institucional' : individuais.length ? 'individual' : 'nenhum';
  return {
    usuario: { id: u.id, nome: u.nome, situacao: ativoAqui ? 'ativo' : 'inativo', celular_login_mascarado: telefone.mascarar(u.telefone) },
    setores,
    numeros_institucionais: institucionais.map(c => ({ id: c.id, nome: c.nome, numero_mascarado: c.numero_mascarado, setores: c.setores })),
    numeros_individuais: individuais,
    cenario,
  };
}

module.exports = {
  ESQUEMA_ATUACAO_PROVA, aplicarEsquemaAtuacaoProva, ativo, tipoDoCanal, autorizacao, setorNoCanal, filtroVisivel,
  podeContinuar, revogarDoUsuario, definirNumero, autorizar, revogar, configuracaoDoCanal, atuacaoDoUsuario,
  canalDaEmpresa, outrasEmpresasDoCanal,
};
