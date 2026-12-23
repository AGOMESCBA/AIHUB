'use strict';

// Transcrição de áudio no IA Talk (Fase 4, decisão D-2) — J2A Consultoria.
//
// O Talk transcreve sozinho, com as chaves cadastradas nele (transcricao_config, migração 28), sem
// depender do IA Command. O motor é a biblioteca compartilhada packages/transcricao, que recebe as
// chaves por parâmetro.
//
// Escopo (aprovado 23/12/2026): só áudio de conversa com automação (e do consultor em abertura de
// chamado). Sem chave = desligada; ao cadastrar a primeira chave, liga sozinha (23/12).
//
// Webhook em espera: o evento mensagem.recebida do áudio é gravado com proxima_em no futuro (ESPERA_MS)
// e ultimo_erro='aguardando_transcricao'. O despachante já segura os eventos seguintes da mesma
// conversa atrás dele, então um texto digitado depois do áudio nunca chega antes. Ao terminar, o
// corpo ganha a transcrição e o evento é liberado. Se o processo cair no meio, a espera vence e o
// evento sai com status 'falhou' (já gravado no corpo): a conversa nunca trava.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { agora } = require('../ids');
const { cifrar, decifrar } = require('../seguranca/cifra');
const armazem = require('../midias/armazem');
const { protegerCredenciais } = require('../lib/protecao-credenciais');

const PROVEDORES = ['groq', 'openai', 'gemini'];
const ESPERA_MS = 90 * 1000;
const PRAZO_PROVEDOR_MS = 30 * 1000;
const MARCA_ESPERA = 'aguardando_transcricao';
const LIMITE_TEXTO = 4000;
const SENHA_MASCARA = /^•+$/;

function _linha(db, empresaId) {
  return db.prepare('SELECT * FROM transcricao_config WHERE empresa_id = ?').get(empresaId) || null;
}

function _ordem(valor) {
  const lista = String(valor || '').split(',').map(p => p.trim().toLowerCase()).filter(p => PROVEDORES.includes(p));
  return [...new Set(lista)];
}

/** Configuração para a tela: as chaves nunca saem, só se estão cadastradas. */
function paraTela(db, empresaId) {
  const c = _linha(db, empresaId);
  if (!c) return { ativa: false, ordem: [...PROVEDORES], idioma: 'pt', chaves: { groq: false, openai: false, gemini: false }, atualizado_em: null };
  return { ativa: !!c.ativa, ordem: _ordem(c.ordem).length ? _ordem(c.ordem) : [...PROVEDORES], idioma: c.idioma || 'pt',
    chaves: { groq: !!c.groq_chave_cifrada, openai: !!c.openai_chave_cifrada, gemini: !!c.gemini_chave_cifrada }, atualizado_em: c.atualizado_em };
}

/**
 * Valida e grava. chaves.<provedor>: texto novo = troca; null = remove; ausente ou máscara = mantém.
 * @returns {{erro?: string, campos?: object}} vazio quando gravou
 */
function salvar(db, empresaId, dados = {}, usuarioId = null) {
  const atual = _linha(db, empresaId);
  const ordem = Array.isArray(dados.ordem) ? _ordem(dados.ordem.join(',')) : _ordem(atual?.ordem || PROVEDORES.join(','));
  if (!ordem.length) return { erro: 'Escolha pelo menos um provedor.', campos: { ordem: 'Escolha pelo menos um provedor.' } };
  const idioma = String(dados.idioma ?? atual?.idioma ?? 'pt').trim().toLowerCase();
  if (!/^[a-z]{2}(?:-[a-z]{2})?$/.test(idioma)) return { erro: 'Idioma inválido (ex.: pt).', campos: { idioma: 'Idioma inválido (ex.: pt).' } };
  const cifradas = {};
  for (const p of PROVEDORES) {
    const v = dados.chaves ? dados.chaves[p] : undefined;
    const anterior = atual?.[`${p}_chave_cifrada`] || null;
    if (v === null) cifradas[p] = null;
    else if (typeof v === 'string' && v.trim() && !SENHA_MASCARA.test(v.trim())) {
      if (v.trim().length > 500) return { erro: 'Chave muito longa.', campos: { [p]: 'Chave muito longa.' } };
      cifradas[p] = cifrar(v.trim());
    } else cifradas[p] = anterior;
  }
  // 23/12 (decisão do usuário): ao cadastrar a primeira chave, a transcrição liga sozinha — ninguém esquece
  // de ligar. A tela já marca "Ligada" ao digitar a 1ª chave; "Desligada" escolhido de propósito é respeitado.
  const tinhaChave = PROVEDORES.some(p => atual?.[`${p}_chave_cifrada`]);
  const ganhouChave = !tinhaChave && ordem.some(p => cifradas[p]);
  const ativa = dados.ativa === undefined ? (ganhouChave || !!atual?.ativa) : dados.ativa === true;
  if (ativa && !ordem.some(p => cifradas[p])) {
    return { erro: 'Para ligar, cadastre a chave de pelo menos um dos provedores escolhidos.', campos: { ativa: 'Cadastre ao menos uma chave.' } };
  }
  db.prepare(`INSERT INTO transcricao_config (empresa_id, ativa, ordem, groq_chave_cifrada, openai_chave_cifrada, gemini_chave_cifrada, idioma, atualizado_em, atualizado_por)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(empresa_id) DO UPDATE SET ativa = excluded.ativa, ordem = excluded.ordem, groq_chave_cifrada = excluded.groq_chave_cifrada,
        openai_chave_cifrada = excluded.openai_chave_cifrada, gemini_chave_cifrada = excluded.gemini_chave_cifrada, idioma = excluded.idioma,
        atualizado_em = excluded.atualizado_em, atualizado_por = excluded.atualizado_por`)
    .run(empresaId, ativa ? 1 : 0, ordem.join(','), cifradas.groq, cifradas.openai, cifradas.gemini, idioma, agora(), usuarioId);
  return ganhouChave && dados.ativa === undefined ? { ligadaAutomaticamente: true } : {};
}

/** Ligada e com pelo menos uma chave dos provedores escolhidos. Nunca lança. */
function ativa(db, empresaId) {
  try {
    const c = _linha(db, empresaId);
    return !!c?.ativa && _ordem(c.ordem).some(p => c[`${p}_chave_cifrada`]);
  } catch (_) { return false; }
}

const ehAudio = (md) => !!md && (!!md.voz || /^audio\//i.test(String(md.mime || '')));

const EXT_AUDIO = { 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/webm': 'webm', 'audio/amr': 'amr' };

// O que fica guardado (Central) sai com credenciais protegidas; o webhook recebe o original, como no texto.
function _gravarResultado(db, midiaId, status, texto) {
  db.prepare('UPDATE midias SET transcricao_status = ?, transcricao_texto = ? WHERE id = ?').run(status, texto ? protegerCredenciais(texto) : null, midiaId);
}

/**
 * Transcreve uma mídia de áudio guardada e grava o resultado na própria mídia. Nunca lança.
 * @param {object} db
 * @param {string} empresaId
 * @param {string} midiaId
 * @param {object} [op]
 * @param {object} [op.motor] packages/transcricao (substituível nos testes)
 * @returns {Promise<{status:'ok'|'falhou'|'desligada', texto:string|null}>}
 */
async function transcreverMidia(db, empresaId, midiaId, { motor = require('../../../../packages/transcricao') } = {}) {
  let tmp = null;
  try {
    const c = _linha(db, empresaId);
    if (!c?.ativa) { _gravarResultado(db, midiaId, 'desligada', null); return { status: 'desligada', texto: null }; }
    const md = armazem.buscar(db, empresaId, midiaId);
    const dados = md ? armazem.ler(md) : null;
    if (!dados) { _gravarResultado(db, midiaId, 'falhou', null); return { status: 'falhou', texto: null }; }
    const keys = {};
    for (const p of PROVEDORES) keys[p] = c[`${p}_chave_cifrada`] ? decifrar(c[`${p}_chave_cifrada`]) : null;
    const ext = EXT_AUDIO[String(md.mime || '').split(';')[0].trim().toLowerCase()] || 'ogg';
    tmp = path.join(os.tmpdir(), `iatalk-audio-${crypto.randomBytes(8).toString('hex')}.${ext}`);
    fs.writeFileSync(tmp, dados, { mode: 0o600 });
    const bruto = await motor.transcrever(tmp, { keys, ordem: _ordem(c.ordem), language: c.idioma || 'pt', timeoutMs: PRAZO_PROVEDOR_MS });
    const texto = String(bruto || '').replace(/\s+/g, ' ').trim().slice(0, LIMITE_TEXTO);
    if (!texto) { _gravarResultado(db, midiaId, 'falhou', null); return { status: 'falhou', texto: null }; }
    _gravarResultado(db, midiaId, 'ok', texto);
    return { status: 'ok', texto };
  } catch (_) {
    try { _gravarResultado(db, midiaId, 'falhou', null); } catch (__) { /* banco fechado: o evento sai pela espera */ }
    return { status: 'falhou', texto: null };
  } finally {
    if (tmp) fs.rmSync(tmp, { force: true });
  }
}

/**
 * Libera um evento de webhook em espera com o resultado da transcrição (só se ainda estiver em espera).
 * @param {(corpo:object)=>void} [ajustar] altera o corpo antes de liberar (padrão: mensagem.transcricao)
 * @returns {boolean} liberou
 */
function liberarEvento(db, eventoId, resultado, ajustar = null) {
  const ev = db.prepare(`SELECT corpo FROM webhook_eventos WHERE id = ? AND situacao = 'pendente' AND ultimo_erro = ?`).get(eventoId, MARCA_ESPERA);
  if (!ev) return false;
  const corpo = JSON.parse(ev.corpo);
  if (corpo?.dados?.mensagem) corpo.dados.mensagem.transcricao = { status: resultado.status, texto: resultado.texto || null };
  if (ajustar) ajustar(corpo);
  const r = db.prepare(`UPDATE webhook_eventos SET corpo = ?, proxima_em = ?, ultimo_erro = NULL WHERE id = ? AND situacao = 'pendente' AND ultimo_erro = ?`)
    .run(JSON.stringify(corpo), agora(), eventoId, MARCA_ESPERA);
  return r.changes === 1;
}

/** Evento em espera que não deve sair (voz do consultor que não era pedido de abertura): termina sem entrega. */
function descartarEvento(db, eventoId) {
  db.prepare(`UPDATE webhook_eventos SET situacao = 'esgotado', ultimo_erro = 'nao_era_comando', corpo = '{}' WHERE id = ? AND situacao = 'pendente' AND ultimo_erro = ?`)
    .run(eventoId, MARCA_ESPERA);
}

/** Põe um evento recém-gravado em espera (mesma transação de quem enfileirou). */
function segurarEvento(db, eventoId, agoraMs = Date.now()) {
  db.prepare(`UPDATE webhook_eventos SET proxima_em = ?, ultimo_erro = ? WHERE id = ? AND situacao = 'pendente'`)
    .run(new Date(agoraMs + ESPERA_MS).toISOString(), MARCA_ESPERA, eventoId);
}

module.exports = { paraTela, salvar, ativa, ehAudio, transcreverMidia, liberarEvento, descartarEvento, segurarEvento,
  PROVEDORES, ESPERA_MS, MARCA_ESPERA, PRAZO_PROVEDOR_MS };
