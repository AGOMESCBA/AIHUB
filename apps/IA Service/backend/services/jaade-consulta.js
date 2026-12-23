'use strict';

// Fase 5 — consulta de chamados pelo WhatsApp (§3.7, C6), só com a chave iatalk.jaade.consulta ligada.
// Somente leitura: nunca grava, nunca chama o SoftExpert nem a IA.
//
// Fonte: jaade_solicitacoes confirmadas do MESMO contato (contato_ref) ou do MESMO solicitante do
// SoftExpert (solicitante_ref: usuário + departamento, inclusive as abertas por consultor). As duas
// colunas são HMAC (Fase 1, v122) e são gravadas na confirmação. Registros confirmados antes delas
// (colunas vazias) são conferidos pelo conteúdo cifrado, só dentro da janela de 30 dias.

const {getDB}=require('../database');
const {decryptSecret}=require('./crypto-envelope');
const {protegerTexto}=require('./jaade-protecao');
const contatos=require('./jaade-talk-contatos');

const JANELA_MS=30*24*60*60*1000;
const MAXIMO=5;
const LIMITE_LEITURA=500;

function ligada(empresa) {
  try { return require('../../../IAHUB/backend/parametros/store').valores(empresa)['iatalk.jaade.consulta']===true; }
  catch { return false; }
}

const normalizar=t=>String(t||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
  .replace(/[^\w\s]/g,' ').replace(/\s+/g,' ').trim();
// Pedido de consulta: mensagem curta (um relato que cita "meus chamados" no meio não é consulta).
const PEDIDO=/^(?:(?:oi|ola|bom dia|boa tarde|boa noite)\s+)?(?:(?:eu\s+)?(?:quero|queria|gostaria de|preciso|pode)\s+)?(?:(?:ver|consultar|saber|me (?:passar|mandar|informar|dizer))\s+)?(?:o\s+|a\s+|os\s+)?(?:meus chamados|meus protocolos|chamados em aberto|meus chamados em aberto|cade (?:o\s+)?(?:meu\s+)?(?:chamado|protocolo|numero)(?: do (?:meu )?chamado)?|numero do (?:meu )?chamado|status do (?:meu )?chamado|situacao do (?:meu )?chamado|andamento do (?:meu )?chamado|como esta (?:o )?meu chamado|consultar (?:meus? )?chamados?|alguma novidade do (?:meu )?chamado)(?:\s+por favor)?$/;
function pedeConsulta(texto) {
  const t=normalizar(texto);
  return !!t && t.length<=80 && PEDIDO.test(t);
}

function situacao(r) {
  if (r.idprocess || r.integracao==='aberta') return 'Aberto';
  if (r.integracao==='abrindo') return 'Abrindo';
  if (r.integracao==='fila') return 'Na fila';
  if (r.integracao==='revisar' || r.integracao==='manual') return 'Em revisão pela equipe';
  return 'Em análise';
}

function dataHora(ms) {
  try {
    const p=Object.fromEntries(new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Cuiaba',day:'2-digit',month:'2-digit',
      year:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).formatToParts(new Date(ms)).map(x=>[x.type,x.value]));
    return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
  } catch { return new Date(ms).toISOString().slice(0,16).replace('T',' '); }
}

// Assunto curto a partir do relato (protegido): primeira linha, até 60 caracteres sem cortar palavra.
function assuntoCurto(relato) {
  const linha=protegerTexto(String(relato||'')).split('\n').map(l=>l.trim()).find(Boolean)||'';
  const t=linha.replace(/\s+/g,' ');
  if (!t) return 'sem assunto';
  if (t.length<=60) return t;
  const corte=t.slice(0,60), espaco=corte.lastIndexOf(' ');
  return (espaco>30 ? corte.slice(0,espaco) : corte).replace(/[\s,.;:-]+$/,'')+'…';
}

/**
 * Chamados do contato ou do solicitante, os MAXIMO mais recentes da janela, em ordem crescente.
 * @returns {Array<{id,protocolo,idprocess,criado,assunto,situacao}>}
 */
function listar({empresa,fonte,contatoRef=null,solicitante=null,agora=Date.now()}) {
  const solicitanteRef=contatos.referenciaSolicitante(empresa,fonte,solicitante);
  if (!fonte || (!contatoRef && !solicitanteRef)) return [];
  const usuario=String(solicitante?.id??'').trim(), departamento=String(solicitante?.cddepartment??'').trim();
  const linhas=getDB().prepare(`SELECT id,estado,integracao,idprocess,criado,contato_ref,solicitante_ref,conteudo
    FROM jaade_solicitacoes WHERE empresa=? AND fonte=? AND estado='confirmada' AND criado>=?
    AND ((contato_ref IS NOT NULL AND contato_ref=?) OR (solicitante_ref IS NOT NULL AND solicitante_ref=?)
      OR (contato_ref IS NULL AND solicitante_ref IS NULL))
    ORDER BY criado DESC,id DESC LIMIT ${LIMITE_LEITURA}`)
    .all(empresa,fonte,agora-JANELA_MS,contatoRef||'',solicitanteRef||'');
  const achados=[];
  for (const r of linhas) {
    let d;
    try { d=JSON.parse(decryptSecret(r.conteudo)); } catch { continue; }
    const dono=(r.contato_ref && r.contato_ref===contatoRef) || (r.solicitante_ref && r.solicitante_ref===solicitanteRef) ||
      // Registro anterior às colunas: confere pelo conteúdo (mesmo contato ou mesmo usuário e departamento).
      (!r.contato_ref && !r.solicitante_ref && ((contatoRef && d?.rota?.ref===contatoRef) ||
        (usuario && departamento && String(d?.solicitante?.id??'')===usuario && String(d?.solicitante?.cddepartment??'')===departamento)));
    if (!dono) continue;
    achados.push({id:r.id,protocolo:'JA-'+String(r.id).padStart(8,'0'),idprocess:r.idprocess||null,criado:r.criado,
      assunto:assuntoCurto(d?.dados?.relato),situacao:situacao(r)});
    if (achados.length>=MAXIMO) break;
  }
  return achados.sort((a,b)=>a.criado-b.criado || a.id-b.id);
}

function formatar(lista,{emAbertura=false}={}) {
  if (!lista.length) return 'Não encontrei chamados seus registrados por aqui nos últimos 30 dias. 😊'+
    (emAbertura ? '' : '\n\nSe quiser abrir um, é só me dizer *quero abrir um chamado*.');
  const linhas=lista.map(c=>`• ${c.protocolo}${c.idprocess ? ` / SE #${c.idprocess}` : ''} - ${dataHora(c.criado)} - ${c.assunto} - *${c.situacao}*`);
  return [`Estes são os seus chamados dos últimos 30 dias (${lista.length===1 ? 'o mais recente' : `os ${lista.length} mais recentes`}):`,
    '',...linhas,'',
    'Quando o chamado é aberto no SoftExpert, o número chega para você por aqui. 😊'].join('\n');
}

/** Texto pronto para o cliente (ou null se não houver como identificar o dono). */
function responder({empresa,fonte,ctx,telefone,solicitante,agora,emAbertura=false}) {
  let contatoRef=null;
  try { contatoRef=contatos.referencia({...ctx,telefone,fonte})||null; } catch { contatoRef=null; }
  return formatar(listar({empresa,fonte,contatoRef,solicitante,agora}),{emAbertura});
}

module.exports={ligada,pedeConsulta,listar,formatar,responder,situacao,assuntoCurto,dataHora,JANELA_MS,MAXIMO};
