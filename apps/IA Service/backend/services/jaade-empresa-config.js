'use strict';

// Chave da empresa "Abertura no SoftExpert" (Radar por e-mail, job e WhatsApp da Jaade).
// Desde 19/12/2026 fica nas Configurações da Jaade, não mais em IA Gestão › Parâmetros por
// Empresa (decisão do usuário). Uma chave por empresa, como antes; só administrador altera.
//
// Cópia sem perda: na primeira leitura de uma empresa sem linha aqui, o valor que ela tinha
// em Parâmetros por Empresa é copiado (INSERT OR IGNORE: nunca sobrescreve o que a tela gravou).
// O valor antigo continua gravado no IAHub, então voltar o commit restaura o comportamento anterior.

const { getDB } = require('../database');
const parametros = require('../../../IAHUB/backend/parametros/store');

const CHAVE_ANTIGA = 'iaservice.abertura.softexpert';

function _linha(empresaId) {
  return getDB().prepare('SELECT abertura_softexpert, origem, atualizado_em, atualizado_por FROM jaade_empresa_config WHERE empresa_id = ?')
    .get(Number(empresaId));
}

function _copiarDosParametros(empresaId) {
  // Falha ao ler o IAHub: não grava nada (gravaria "desligada" para sempre numa empresa ligada).
  // Fica desligada só nesta consulta e a cópia é tentada de novo na próxima.
  let antigo;
  try { antigo = parametros.valorGravadoForaDoCatalogo(empresaId, CHAVE_ANTIGA); }
  catch { return null; }
  getDB().prepare(`INSERT OR IGNORE INTO jaade_empresa_config (empresa_id, abertura_softexpert, origem, atualizado_em, atualizado_por)
    VALUES (?, ?, 'copia_parametros', ?, NULL)`).run(Number(empresaId), antigo === true ? 1 : 0, new Date().toISOString());
  return _linha(empresaId);
}

/** Situação da chave para a tela. */
function situacaoAbertura(empresaId) {
  if (!Number.isInteger(Number(empresaId)) || Number(empresaId) <= 0) return { ligada: false, atualizadoEm: null, atualizadoPor: null, origem: null };
  const l = _linha(empresaId) || _copiarDosParametros(empresaId);
  return { ligada: l?.abertura_softexpert === 1, atualizadoEm: l?.atualizado_em ?? null, atualizadoPor: l?.atualizado_por ?? null, origem: l?.origem ?? null };
}

/** Lida por softexpert-abertura-service.habilitada(): falha de leitura = desligada. */
function aberturaHabilitada(empresaId) {
  try { return situacaoAbertura(empresaId).ligada === true; } catch { return false; }
}

/** Grava a chave. Quem chama confere que o usuário é administrador. Devolve { antes, depois }. */
function definirAbertura(empresaId, ligada, usuarioId) {
  if (typeof ligada !== 'boolean') throw Object.assign(new Error('Abertura no SoftExpert: informe ligada ou desligada.'), { status: 400 });
  const antes = situacaoAbertura(empresaId).ligada;
  getDB().prepare(`INSERT INTO jaade_empresa_config (empresa_id, abertura_softexpert, origem, atualizado_em, atualizado_por)
    VALUES (?, ?, 'tela', ?, ?)
    ON CONFLICT(empresa_id) DO UPDATE SET abertura_softexpert = excluded.abertura_softexpert, origem = 'tela',
      atualizado_em = excluded.atualizado_em, atualizado_por = excluded.atualizado_por`)
    .run(Number(empresaId), ligada ? 1 : 0, new Date().toISOString(), Number(usuarioId) || null);
  return { antes, depois: ligada };
}

/**
 * Gravação das Configurações da Jaade com a chave da empresa junto.
 * - aberturaSoftexpert undefined: não mexe na chave (qualquer usuário com acesso à Jaade salva o resto).
 * - definido: só administrador (403); ligar grava antes de salvarConfig (as opções de abertura
 *   exigem a chave), desligar grava depois; toda mudança vai para a auditoria do monitor.
 */
async function salvarComChave({ empresaId, usuarioId, papel, alvo, aberturaSoftexpert }, salvarConfig) {
  let chave = null;
  if (aberturaSoftexpert !== undefined) {
    if (papel !== 'admin') throw Object.assign(new Error('Só administradores ligam ou desligam a abertura de chamados no SoftExpert.'), { status: 403 });
    if (typeof aberturaSoftexpert !== 'boolean') throw Object.assign(new Error('Abertura no SoftExpert: informe ligada ou desligada.'), { status: 400 });
    if (aberturaSoftexpert !== situacaoAbertura(empresaId).ligada) chave = aberturaSoftexpert;
  }
  const gravar = () => {
    const r = definirAbertura(empresaId, chave, usuarioId);
    require('./presenca-service').registrarAuditoria({
      empresaId, acao: 'jaade_abertura_softexpert', alvo: alvo ?? null, usuarioId: Number(usuarioId) || null,
      motivo: chave ? 'ligou' : 'desligou', detalhe: r,
    });
  };
  if (chave === true) gravar();
  let salvo;
  try { salvo = await salvarConfig(); }
  catch (err) {
    // A tela mostra o erro e nada foi salvo: a chave volta a ficar como estava.
    if (chave === true) { chave = false; gravar(); }
    throw err;
  }
  if (chave === false) gravar();
  return salvo;
}

module.exports = { situacaoAbertura, aberturaHabilitada, definirAbertura, salvarComChave, CHAVE_ANTIGA };
