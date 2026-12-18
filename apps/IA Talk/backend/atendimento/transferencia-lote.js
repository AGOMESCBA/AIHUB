'use strict';

// Transferência em lote de atendimentos antes da inativação (J2A Consultoria).
// Lista o que está em andamento com uma pessoa, confere um lote para UM destinatário e grava
// tudo ou nada. Os fatos (empresa, responsável, situação, destinatário, setor, meio de
// continuidade) são lidos do banco DENTRO da mesma transação da gravação; nada vem da tela.
// A regra do lote (uma pendência bloqueia tudo) é a biblioteca do Codex (lib/transferencia-lote).
//
// Meio de continuidade (atuacao/index.js, modelo híbrido — só existe com o esquema da prova):
//  - número institucional (todos os números de hoje): o substituto continua pelo mesmo número,
//    desde que ele ainda atenda a empresa e o setor do atendimento atenda por ele;
//  - número individual: o substituto precisa JÁ ter autorização explícita de ver e enviar no
//    número, nesta empresa. Transferir nunca concede autorização, e a sessão do número
//    (desconectar, trocar o titular) não é tocada: essa política ainda não foi decidida.
// Eventos, retornos e auditoria vão na transação; avisos do tempo real só depois do commit.

const { erro } = require('../erros');
const { agora } = require('../ids');
const { planejar } = require('../lib/transferencia-lote');
const repo = require('./repositorio');
const atuacao = require('../atuacao');
const { ROTINAS } = require('../acesso/papeis');

const LIMITE_LOTE = 200;
const SISTEMA = Object.freeze({ tipo: 'sistema', id: null, nome: 'IA Talk' });

// Texto de cada motivo para a tela (o código é o que o cliente compara).
const TEXTO_MOTIVO = Object.freeze({
  atendimento_nao_encontrado: 'Atendimento não encontrado nesta empresa.',
  empresa_diferente: 'Atendimento de outra empresa.',
  responsavel_diferente: 'Não está mais com esta pessoa (foi assumido ou transferido por outra pessoa).',
  atendimento_nao_aberto: 'Atendimento já encerrado.',
  destino_inativo: 'A pessoa escolhida está inativa nesta empresa.',
  destino_fora_do_setor: 'A pessoa escolhida não faz parte do setor deste atendimento.',
  sem_meio_autorizado: 'A pessoa escolhida não tem como continuar por este número.',
});

const SQL_EM_ANDAMENTO = `${repo.SELECT_CONVERSA} WHERE cv.empresa_id = ? AND cv.responsavel_id = ? AND cv.situacao = 'aberta'
  ORDER BY cv.aberta_em, cv.id`;

/** Quantos atendimentos abertos estão com a pessoa nesta empresa (usado no bloqueio da inativação). */
function contarEmAndamento(db, empresaId, usuarioId) {
  return db.prepare("SELECT COUNT(*) AS n FROM conversas WHERE empresa_id = ? AND responsavel_id = ? AND situacao = 'aberta'")
    .get(empresaId, usuarioId).n;
}

/** Pessoa vinculada à empresa (qualquer situação) ou null: a origem pode já estar inativa. */
function membroDaEmpresa(db, empresaId, usuarioId) {
  return db.prepare(`SELECT u.id, u.nome, u.situacao AS usuario_situacao, mb.situacao AS membro_situacao
      FROM membros mb JOIN usuarios u ON u.id = mb.usuario_id WHERE mb.empresa_id = ? AND mb.usuario_id = ?`)
    .get(empresaId, String(usuarioId || '')) || null;
}

const ativo = (m) => !!m && m.usuario_situacao === 'ativo' && m.membro_situacao === 'ativo';

/**
 * O destinatário consegue continuar o atendimento pelo número dele? Regra única do modelo híbrido
 * (atuacao/index.js): institucional = o número ainda atende a empresa e o setor do atendimento
 * atende por ele; individual = autorização de ver e enviar NESTA empresa, já existente.
 * Sem efeitos: não concede autorização nem mexe na sessão do número.
 * @returns {{ tipo: 'institucional'|'individual', ok: boolean }}
 */
function meioDeContinuidade(db, cv, destinoId) {
  return atuacao.podeContinuar(db, cv, destinoId);
}

/** Destinatário está no setor (ativo) do atendimento. */
function noSetor(db, setorId, usuarioId) {
  return !!db.prepare(`SELECT 1 FROM setor_membros sm JOIN setores s ON s.id = sm.setor_id AND s.situacao = 'ativo'
      WHERE sm.setor_id = ? AND sm.usuario_id = ?`).get(setorId, usuarioId);
}

function exigirSupervisao(acesso) {
  if (!acesso?.veTudo) throw erro('sem_permissao', 'Só a supervisão da empresa pode transferir atendimentos de outra pessoa.');
}

/**
 * Atendimentos em andamento da pessoa e quem pode recebê-los (por setor), para a tela montar os lotes.
 * @throws nao_encontrado quando a pessoa não é da empresa da sessão.
 */
/**
 * Resumo do atendimento para quem transfere. Número individual que ela não vê na Central nem pelo
 * Histórico de mensagens (D11): só o necessário para transferir — sem contato, prévia ou etiquetas.
 */
function resumo(atd, acesso, cv) {
  if (atd.podeVer(acesso, cv) || acesso.rotinas?.includes(ROTINAS.mensagens)) return { ...repo.paraConversaResumo(atd.db, cv), restrito: false };
  return { id: cv.id, protocolo: cv.protocolo, canal: { id: cv.canal_id, nome: cv.canal_nome }, contato: null,
    setor: { id: cv.setor_id, nome: cv.setor_nome }, responsavel: cv.responsavel_id ? { id: cv.responsavel_id, nome: cv.responsavel_nome } : null,
    situacao: cv.situacao, aberta_em: cv.aberta_em, restrito: true };
}

function listar(atd, acesso, usuarioId) {
  exigirSupervisao(acesso);
  const db = atd.db;
  const origem = membroDaEmpresa(db, acesso.empresaId, usuarioId);
  if (!origem) throw erro('nao_encontrado', 'Usuário não encontrado nesta empresa.');
  const conversas = db.prepare(SQL_EM_ANDAMENTO).all(acesso.empresaId, origem.id);
  const itens = conversas.map(cv => ({ ...resumo(atd, acesso, cv), numero: { tipo: meioDeContinuidade(db, cv, '').tipo },
    aviso: atd.bloqueioDoCanal(cv)?.motivo || null }));
  // Candidatos: membros ativos da empresa (menos a própria origem), com os setores ativos de cada um.
  const pessoas = db.prepare(`SELECT u.id, u.nome FROM membros mb JOIN usuarios u ON u.id = mb.usuario_id
      WHERE mb.empresa_id = ? AND mb.situacao = 'ativo' AND u.situacao = 'ativo' AND u.id <> ? ORDER BY u.nome, u.id`).all(acesso.empresaId, origem.id);
  const setoresDe = db.prepare(`SELECT s.id, s.nome FROM setor_membros sm JOIN setores s ON s.id = sm.setor_id
      WHERE sm.usuario_id = ? AND s.empresa_id = ? AND s.situacao = 'ativo' ORDER BY s.nome`);
  return {
    usuario: { id: origem.id, nome: origem.nome, situacao: ativo(origem) ? 'ativo' : 'inativo' },
    itens,
    total: itens.length,
    destinatarios: pessoas.map(p => ({ ...p, setores: setoresDe.all(p.id, acesso.empresaId) })),
  };
}

function validarCorpo(b) {
  const campos = {};
  if (typeof b?.destino_id !== 'string' || !b.destino_id) campos.destino_id = 'Escolha quem vai receber os atendimentos.';
  const ids = b?.conversa_ids;
  if (!Array.isArray(ids) || !ids.length) campos.conversa_ids = 'Selecione pelo menos um atendimento.';
  else if (ids.length > LIMITE_LOTE) campos.conversa_ids = `Selecione no máximo ${LIMITE_LOTE} atendimentos por vez.`;
  else if (ids.some(i => typeof i !== 'string' || !i) || new Set(ids).size !== ids.length) campos.conversa_ids = 'Lista de atendimentos inválida ou repetida.';
  if (b?.conferir !== undefined && typeof b.conferir !== 'boolean') campos.conferir = 'Use verdadeiro ou falso.';
  if (Object.keys(campos).length) throw erro('requisicao_invalida', 'Confira os campos destacados.', { campos });
}

/**
 * Confere (conferir=true) ou transfere um lote de atendimentos de `origemId` para `b.destino_id`.
 * Tudo dentro de UMA transação IMMEDIATE (trava de escrita antes de ler): a conferência e a
 * gravação veem o mesmo banco, então nada que outra sessão mude no meio passa sem pendência.
 * Uma pendência = nada gravado (409 com detalhe.pendencias).
 * @param {(cv, texto) => void} [opcoes.auditar] grava a auditoria de cada atendimento (na transação).
 * @returns {{ conferido?: true, transferidos: object[], destino: {id, nome} }}
 */
function transferir(atd, acesso, origemId, b = {}, { auditar = () => {} } = {}) {
  exigirSupervisao(acesso);
  validarCorpo(b);
  const db = atd.db;
  const empresaId = acesso.empresaId;
  const origem = membroDaEmpresa(db, empresaId, origemId);
  if (!origem) throw erro('nao_encontrado', 'Usuário não encontrado nesta empresa.');
  if (b.destino_id === origem.id) throw erro('requisicao_invalida', 'Escolha outra pessoa para receber.', { campos: { destino_id: 'Escolha outra pessoa.' } });
  const quem = atd._quem(acesso);
  const emitir = [];

  const executar = () => {
    const destino = membroDaEmpresa(db, empresaId, b.destino_id);
    if (!destino) throw erro('requisicao_invalida', 'Confira os campos destacados.', { campos: { destino_id: 'Pessoa não encontrada nesta empresa.' } });
    const destinoAtivo = ativo(destino);
    const naoEncontrados = [];
    const itens = [];
    const porId = new Map();
    for (const id of b.conversa_ids) {
      const cv = repo.buscarConversa(db, empresaId, id); // outra empresa = "não existe" (nunca revela)
      if (!cv) { naoEncontrados.push({ conversa_id: id, protocolo: null, motivos: ['atendimento_nao_encontrado'] }); continue; }
      porId.set(cv.id, cv);
      itens.push({ id: cv.id, empresaId: cv.empresa_id, responsavelId: cv.responsavel_id || '-', aberta: cv.situacao === 'aberta',
        destinoAtivo, destinoNoSetor: noSetor(db, cv.setor_id, destino.id), podeContinuar: meioDeContinuidade(db, cv, destino.id).ok });
    }
    const plano = itens.length
      ? planejar({ empresaId, origemId: origem.id, destinoId: destino.id, itens })
      : { permitida: false, pendencias: [] };
    const pendencias = [...naoEncontrados, ...plano.pendencias.map(p => ({ conversa_id: p.atendimentoId, protocolo: porId.get(p.atendimentoId).protocolo, motivos: p.motivos }))];
    if (pendencias.length) {
      throw erro('conflito', 'Nenhum atendimento foi transferido: resolva as pendências do lote.', {
        detalhe: { motivo: 'lote_com_pendencias', pendencias: pendencias.map(p => ({ ...p, mensagens: p.motivos.map(m => TEXTO_MOTIVO[m] || m) })) },
      });
    }
    const alvo = { id: destino.id, nome: destino.nome };
    if (b.conferir) return { conferido: true, transferidos: itens.map(i => resumo(atd, acesso, porId.get(i.id))), destino: alvo };
    const t = agora();
    // Troca de responsável igual à transferência individual (Jaade, auditoria de 17/12): _trocarResponsavel
    // sobe a versão da atribuição (respostas pendentes do responsável anterior — automação ou WhatsApp do
    // consultor — são descartadas na saída, inclusive se o lote voltar à mesma pessoa), avisa as aplicações
    // envolvidas (conversa.responsavel_alterado) e fecha transferência da automação em aberto.
    const atualizar = db.prepare(`UPDATE conversas SET responsavel_id = ?, triagem_desde = NULL, triagem_tentativas = 0, atualizada_em = ?
        WHERE id = ? AND empresa_id = ? AND situacao = 'aberta' AND responsavel_id = ?`);
    for (const { id } of itens) {
      const cv = porId.get(id);
      // Guarda extra: só muda se ainda estiver com a origem. Não mudou = desfaz o lote inteiro.
      if (atualizar.run(destino.id, t, cv.id, empresaId, origem.id).changes !== 1) {
        throw erro('conflito', 'O lote mudou durante a gravação. Nada foi transferido; confira de novo.', { detalhe: { motivo: 'lote_alterado' } });
      }
      atd._trocarResponsavel(cv.id, { automacao: null, motivo: 'transferida_em_lote' });
      repo.registrarRetornos(db, cv, 'conversa.transferida', { setor: { codigo: cv.setor_codigo, nome: cv.setor_nome }, responsavel: alvo });
      const it = repo.adicionarItem(db, cv.id, { categoria: 'evento', autor: SISTEMA,
        texto: `${quem.nome} transferiu de ${origem.nome} para ${destino.nome} (${cv.setor_nome}), em lote.` });
      auditar(cv, `Transferiu a conversa ${cv.protocolo} de ${origem.nome} para ${destino.nome} (lote)`);
      emitir.push({ antes: cv, item: it });
    }
    return { transferidos: emitir.map(e => resumo(atd, acesso, repo.buscarConversa(db, empresaId, e.antes.id))), destino: alvo };
  };

  const resultado = b.conferir ? db.transaction(executar)() : db.transaction(executar).immediate();
  // Só depois do commit: item na linha do tempo e "conversa mudou" (quem perdeu a visão recebe conversa:saiu).
  for (const { antes, item } of emitir) {
    atd.aoItem(antes.id, repo.paraItem(item));
    atd._avisar(repo.buscarConversa(db, empresaId, antes.id), antes);
    atd._iniciarIntermediacao(antes.id); // F07 (desligada por padrão): o novo responsável recebe pelo WhatsApp, como na individual
  }
  if (emitir.length) atd.webhooksDespachante?.acordar();
  return resultado;
}

module.exports = { listar, transferir, contarEmAndamento, meioDeContinuidade, TEXTO_MOTIVO, LIMITE_LOTE };
