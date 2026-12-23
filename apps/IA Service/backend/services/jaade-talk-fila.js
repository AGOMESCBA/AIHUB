'use strict';

const crypto = require('node:crypto');
const { getDB } = require('../database');
const parametros = require('../../../IAHUB/backend/parametros/store');
const { encryptSecret, decryptSecret } = require('./crypto-envelope');
const id = v => typeof v === 'string' && /^[A-Za-z0-9_-]{1,110}$/.test(v);
const DONO = 'conversa.responsavel_alterado';
const MENSAGEM = 'mensagem.recebida';
const CONSULTOR = 'consultor.chamado';
const decisoes = new Set(['transferencia.aceita','transferencia.recusada','transferencia.expirada','transferencia.cancelada']);

function configuracao(empresa) {
  const p = parametros.valores(empresa);
  const aplicacao = p['iatalk.jaade.aplicacao'];
  const canal = p['iatalk.envio.canal'];
  const segredo = p['iatalk.jaade.segredo'];
  if (p['iatalk.jaade.ativo'] !== true || !/^whsec_[\w-]{43}$/.test(segredo) ||
      !/^app_[\w-]{1,100}$/.test(aplicacao) || !/^cn_[\w-]{3,64}$/.test(canal)) return null;
  return { empresa,aplicacao,canal,segredo };
}

function atual(db,escopo) {
  return db.prepare('SELECT versao,dono FROM jaade_talk_responsaveis WHERE empresa=? AND aplicacao=? AND canal=? AND conversa=?').get(...escopo);
}

function receber(cfg,ev,bytes) {
  const { empresa,aplicacao,canal } = cfg;
  const d = ev.dados, cv = d?.conversa;
  if (!id(ev.id) || !Number.isFinite(Date.parse(ev.em))) return 400;
  const decisao=decisoes.has(ev.tipo);
  const ehConsultor=ev.tipo===CONSULTOR;
  if (![DONO,MENSAGEM,CONSULTOR].includes(ev.tipo) && !decisao) return 204;
  if (ehConsultor) {
    if (d?.canal !== canal || !id(String(d?.consultor?.id || '')) || typeof d?.consultor?.telefone !== 'string' ||
        (d?.mensagem?.texto != null && typeof d.mensagem.texto !== 'string') ||
        (d?.mensagem?.texto == null && !d?.mensagem?.midia?.id)) return 400;
  } else {
    if (!id(cv?.id) || cv.canal !== canal) return 403;
  }
  const troca = ev.tipo === DONO;
  const versao = ehConsultor ? 0 : (troca ? d.responsavel_versao : cv.responsavel_versao);
  if (!Number.isSafeInteger(versao) || versao < 0) return 400;
  if (troca && (typeof d.com_esta_aplicacao !== 'boolean' || !['automacao','pessoa','fila'].includes(d.responsavel?.tipo))) return 400;
  if (decisao && (!id(d.transferencia?.id) || d.transferencia.conversa!==cv.id ||
      'transferencia.'+d.transferencia.situacao!==ev.tipo || typeof d.na_fila!=='boolean')) return 400;
  if (ev.tipo===MENSAGEM && (!id(d.contato?.id) || !id(d.mensagem?.id) || typeof d.mensagem.tipo !== 'string' ||
      (d.mensagem.texto != null && typeof d.mensagem.texto !== 'string'))) return 400;
  const hash = crypto.createHash('sha256').update(bytes).digest('hex');
  const conversaId = ehConsultor ? 'consultor:' + d.consultor.id : cv.id;
  const db = getDB(), escopo = [empresa,aplicacao,canal,conversaId];
  return db.transaction(()=>{
    const anterior = db.prepare('SELECT hash FROM jaade_talk_eventos WHERE empresa=? AND aplicacao=? AND evento=?').get(empresa,aplicacao,ev.id);
    if (anterior) return anterior.hash === hash ? 204 : 409;
    const estado = atual(db,escopo);
    let processar = true;
    if (ehConsultor) {
      processar = parametros.valores(empresa)['iatalk.jaade.abertura_consultor'] === true;
    } else if (troca) {
      let dono = d.com_esta_aplicacao && d.responsavel.tipo==='automacao' &&
        d.responsavel.aplicacao_id===aplicacao && cv.situacao==='aberta' ? 'jaade' : 'humano';
      if (estado && versao < estado.versao) processar=false;
      if (estado && versao === estado.versao && dono!==estado.dono) dono='humano';
      if (processar) db.prepare(`INSERT INTO jaade_talk_responsaveis VALUES (?,?,?,?,?,?)
        ON CONFLICT(empresa,aplicacao,canal,conversa) DO UPDATE SET versao=excluded.versao,dono=excluded.dono`).run(...escopo,versao,dono);
    } else if (!decisao) {
      // A mensagem sozinha nunca liga a automação. Exigir a atribuição assinada do Talk.
      processar = estado?.dono==='jaade' && estado.versao===versao;
    }
    const agora = Date.now();
    db.prepare(`INSERT INTO jaade_talk_eventos
      (empresa,aplicacao,canal,conversa,evento,tipo,versao,recebido,hash,envelope,estado)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(...escopo,ev.id,ev.tipo,versao,agora,hash,
      processar ? encryptSecret(bytes.toString('utf8')) : null,processar?'pendente':'ignorado');
    db.prepare('DELETE FROM jaade_talk_eventos WHERE recebido < ?').run(agora-7*86400000);
    return 202;
  }).immediate();
}

// RC1 (piloto 1.0): a Jaade desiste desta versão da conversa (identidade inconclusiva). Fica gravado: os
// eventos seguintes da mesma versão são ignorados, também após reinício. Só uma atribuição nova do Talk
// (responsavel_alterado com versão maior) devolve a conversa à automação. @returns true se registrou agora.
function renunciar({empresa,aplicacao,canal,conversa},versao) {
  return getDB().prepare("UPDATE jaade_talk_responsaveis SET dono='humano' WHERE empresa=? AND aplicacao=? AND canal=? AND conversa=? AND versao=? AND dono='jaade'")
    .run(empresa,aplicacao,canal,conversa,versao).changes===1;
}

// Consumidor chamado pelo integrador. Não iniciar outro agendador ou confirmar
// processamento antes de existir o adaptador da conversa.
async function processarProximo(empresa, tratar, opcoes) {
  // opcoes (só com a máquina nova da Jaade): reservaMs e aoFalhar(contexto) na falha definitiva.
  const reservaMs=Number(opcoes?.reservaMs)>0 ? Number(opcoes.reservaMs) : 60000;
  const cfg=configuracao(empresa);
  if (!cfg || typeof tratar!=='function') return false;
  const db=getDB(), reserva=crypto.randomUUID(), agora=Date.now();
  const item=db.transaction(()=>{
    const r=db.prepare(`SELECT * FROM jaade_talk_eventos e WHERE empresa=? AND aplicacao=? AND canal=?
      AND estado='pendente' AND (prazo IS NULL OR prazo<=?) AND NOT EXISTS (
      SELECT 1 FROM jaade_talk_eventos p WHERE p.empresa=e.empresa AND p.aplicacao=e.aplicacao
      AND p.canal=e.canal AND p.conversa=e.conversa AND p.id<e.id AND p.estado='pendente')
      ORDER BY id LIMIT 1`).get(empresa,cfg.aplicacao,cfg.canal,agora);
    if (r) db.prepare('UPDATE jaade_talk_eventos SET reserva=?,prazo=?,tentativas=tentativas+1 WHERE id=?').run(reserva,agora+reservaMs,r.id);
    return r;
  }).immediate();
  if (!item) return false;
  const {aplicacao,canal,conversa,evento,versao}=item;
  const dono=atual(db,[empresa,aplicacao,canal,conversa]);
  let fim='ignorado', contexto=null;
  try {
    const decisao=decisoes.has(item.tipo);
    const ehConsultor=item.tipo===CONSULTOR;
    if ((ehConsultor || decisao || (dono?.versao===versao && (item.tipo===DONO || dono.dono==='jaade'))) && item.recebido>agora-86400000) {
      const ev=JSON.parse(decryptSecret(item.envelope)), d=ev.dados;
      contexto={empresa,aplicacao,canal,conversa,evento,instante:ev.em,donoCanal:'talk',
        responsavel:dono?.dono || 'humano',responsavel_versao:versao,com_esta_aplicacao:dono?.dono==='jaade'};
      if (ehConsultor) Object.assign(contexto,{consultor:d.consultor,mensagem:d.mensagem});
      // A decisão é um fato histórico para F09. Nunca reativa o diálogo.
      if (decisao) Object.assign(contexto,{transferencia:d.transferencia,na_fila:d.na_fila,
        reconciliacaoPendente:dono?.versao!==versao,com_esta_aplicacao:false});
      if (item.tipo===MENSAGEM) Object.assign(contexto,{contato:d.contato.id,tipo:d.mensagem.tipo,
        texto:d.mensagem.texto||'',mensagemCitada:d.mensagem.citada||null,midia:d.mensagem.midia||null,
        // Fase 4 (áudio): resultado da transcrição feita no IA Talk (ausente em mensagens sem áudio).
        transcricao:d.mensagem.transcricao||null});
      const ok=await tratar(item.tipo,contexto,d.contato?.telefone);
      if (ok!==true) throw new Error('Evento sem confirmação.');
      fim='processado';
    }
  } catch (err) {
    console.error(`[Jaade fila] falha ao processar ${item.tipo} (empresa ${item.empresa}, conversa ${item.conversa}, tentativa ${item.tentativas}/4, evento ${item.evento}): ${err?.message || err}`);
    db.prepare("UPDATE jaade_talk_eventos SET reserva=NULL,prazo=?,estado=? WHERE id=? AND reserva=?")
      .run(Date.now()+60000,item.tentativas>=4?'falha':'pendente',item.id,reserva);
    if (item.tentativas>=4 && item.tipo===MENSAGEM && contexto && typeof opcoes?.aoFalhar==='function') {
      try { await opcoes.aoFalhar(contexto); } catch { /* o aviso não muda a fila */ }
    }
    return false;
  }
  return db.prepare('UPDATE jaade_talk_eventos SET estado=?,envelope=NULL,reserva=NULL,prazo=NULL WHERE id=? AND reserva=?')
    .run(fim,item.id,reserva).changes===1;
}

module.exports={configuracao,receber,processarProximo,renunciar};
