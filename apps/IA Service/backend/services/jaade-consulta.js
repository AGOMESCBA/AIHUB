'use strict';

// Fase 5 — consulta de chamados pelo WhatsApp (§3.7, C6), só com a chave iatalk.jaade.consulta ligada.
// Somente leitura: nunca grava, nunca chama a IA.
//
// Fontes:
// 1. Consulta local (jaade_solicitacoes confirmadas dos últimos 30 dias) para solicitações ainda em fila.
// 2. Consulta ao vivo no SoftExpert (via Agente Local, SELECT-only) para listar chamados em aberto ou
//    detalhar um chamado específico (ex.: "consultar chamado 037219"), respeitando o perfil:
//    - consultor: qualquer empresa/usuário
//    - coordenador (CLIENTEADM): qualquer chamado da empresa (CNPJCPF = documento)
//    - comum (CLIENTEUSER / demais): somente chamados do próprio usuário na empresa dele

const { getDB } = require('../database');
const { decryptSecret } = require('./crypto-envelope');
const { protegerTexto } = require('./jaade-protecao');
const contatos = require('./jaade-talk-contatos');
const agente = require('./agente-local-service');

const JANELA_MS = 30 * 24 * 60 * 60 * 1000;
const MAXIMO = 5;
const MAXIMO_SE_ABERTOS = 20;
const LIMITE_LEITURA = 500;

function ligada(empresa) {
  try { return require('../../../IAHUB/backend/parametros/store').valores(empresa)['iatalk.jaade.consulta'] === true; }
  catch { return false; }
}

const normalizar = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^\w\s#]/g, ' ').replace(/\s+/g, ' ').trim();

// Pedido de consulta em lista: mensagem curta (um relato que cita "meus chamados" no meio não é consulta).
const PEDIDO = /^(?:(?:oi|ola|bom dia|boa tarde|boa noite)(?:\s+ja+de)?(?:\s+tudo bem)?\s+)?(?:(?:eu\s+)?(?:quero|queria|gostaria de|preciso|pode|gostaria)\s+)?(?:(?:ver|consultar|listar|saber|me (?:passar|mandar|informar|dizer))\s+)?(?:quais sao\s+)?(?:lista\s+d[eo]s?\s+|o\s+|a\s+|os\s+)?(?:meus chamados|meus protocolos|chamados em aberto|meus chamados em aberto|chamados da empresa|cade (?:o\s+)?(?:meu\s+)?(?:chamado|protocolo|numero)(?: do (?:meu )?chamado)?|numero do (?:meu )?chamado|status do (?:meu )?chamado|situacao do (?:meu )?chamado|andamento do (?:meu )?chamado|como esta (?:o )?meu chamado|consultar (?:meus? )?chamados?|alguma novidade do (?:meu )?chamado)(?:\s+por favor)?$/;

// Pedido pontual de um chamado específico: "consultar chamado 037219", "chamado #37219", etc.
const PEDIDO_NUMERO = /^(?:(?:oi|ola|bom dia|boa tarde|boa noite)(?:\s+ja+de)?(?:\s+tudo bem)?\s+)?(?:(?:eu\s+)?(?:quero|queria|gostaria de|preciso|pode)\s+)?(?:(?:ver|consultar|saber(?:\s+como esta)?|me (?:passar|mandar|informar|dizer)|como esta|status|situacao|andamento|detalhes?)\s+(?:d[oe]\s+)?)?(?:(?:o\s+)?(?:chamado|protocolo|ticket|se)\s+)?#?(\d{3,10})(?:\s+por favor)?$/;

function extrairNumeroChamado(texto, { livre = false } = {}) {
  const t = normalizar(texto);
  if (!t) return null;
  if (livre) {
    const mLivre = t.match(/(?:chamado|protocolo|ticket|se)\s*#?\s*(\d{3,10})\b/) || t.match(/#(\d{3,10})\b/);
    return mLivre ? mLivre[1] : null;
  }
  if (t.length > 80) return null;
  // Evita confundir código de 6 dígitos da identificação com número de chamado quando vem sozinho.
  if (/^\d{6}$/.test(t)) return null;
  const m = t.match(PEDIDO_NUMERO);
  if (!m) return null;
  // Exige alguma palavra de chamado/consulta se não tiver # na frente, para não capturar número solto de opção.
  const bruto = String(texto || '').trim();
  if (/^\d+$/.test(bruto)) return null;
  return m[1];
}

function pedeConsulta(texto) {
  const t = normalizar(texto).replace(/#/g, '').replace(/\s+/g, ' ').trim();
  return (!!t && t.length <= 80 && PEDIDO.test(t)) || !!extrairNumeroChamado(texto);
}

function situacao(r) {
  if (r.idprocess || r.integracao === 'aberta') return 'Aberto';
  if (r.integracao === 'abrindo') return 'Abrindo';
  if (r.integracao === 'fila') return 'Na fila';
  if (r.integracao === 'revisar' || r.integracao === 'manual') return 'Em revisão pela equipe';
  return 'Em análise';
}

function dataHora(ms) {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Cuiaba', day: '2-digit', month: '2-digit',
      year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
    }).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
    return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
  } catch { return new Date(ms).toISOString().slice(0, 16).replace('T', ' '); }
}

function dataCurta(valor) {
  const d = valor instanceof Date ? valor : new Date(valor);
  if (Number.isNaN(d.getTime())) return '—';
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Cuiaba', day: '2-digit', month: '2-digit', year: 'numeric'
    }).formatToParts(d).map(x => [x.type, x.value]));
    return `${p.day}/${p.month}/${p.year}`;
  } catch { return d.toISOString().slice(0, 10); }
}

function dataHoraSE(dataVal, horaUnixSegundos) {
  if (horaUnixSegundos && Number(horaUnixSegundos) > 0) {
    return dataHora(Number(horaUnixSegundos) * 1000);
  }
  const d = dataVal instanceof Date ? dataVal : new Date(dataVal);
  if (Number.isNaN(d.getTime())) return '—';
  return dataHora(d.getTime());
}

function resumirTexto(texto, limite = 220) {
  const semHtml = String(texto || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ');
  const limpo = protegerTexto(semHtml).replace(/\s+/g, ' ').trim();
  if (!limpo) return '';
  if (limpo.length <= limite) return limpo;
  const corte = limpo.slice(0, limite);
  const espaco = corte.lastIndexOf(' ');
  return (espaco > Math.floor(limite * 0.5) ? corte.slice(0, espaco) : corte).replace(/[\s,.;:-]+$/, '') + '…';
}

// Assunto curto a partir do relato (protegido): primeira linha, até 60 caracteres sem cortar palavra.
function assuntoCurto(relato) {
  const linha = protegerTexto(String(relato || '')).split('\n').map(l => l.trim()).find(Boolean) || '';
  const t = linha.replace(/\s+/g, ' ');
  if (!t) return 'sem assunto';
  if (t.length <= 60) return t;
  const corte = t.slice(0, 60), espaco = corte.lastIndexOf(' ');
  return (espaco > 30 ? corte.slice(0, espaco) : corte).replace(/[\s,.;:-]+$/, '') + '…';
}

function ehCoordenador(solicitante) {
  return String(solicitante?.funcao || '').trim().toUpperCase() === 'CLIENTEADM';
}

function perfilDe(solicitante, perfilExplicito = null) {
  if (perfilExplicito === 'consultor') return 'consultor';
  return ehCoordenador(solicitante) ? 'coordenador' : 'comum';
}

function normalizarCnpj(v) {
  return String(v || '').replace(/\D/g, '').trim();
}

function candidatosNumeroSE(numero) {
  const digitos = String(numero || '').replace(/\D/g, '');
  if (!digitos) return [];
  const semZeros = String(Number(digitos));
  const pad6 = digitos.length < 6 ? digitos.padStart(6, '0') : digitos;
  return [...new Set([digitos, pad6, semZeros])];
}

function filtroEscopoSE(perfil, solicitante) {
  if (perfil === 'consultor') return { sql: '', params: {} };
  const cnpj = normalizarCnpj(solicitante?.documento);
  if (!cnpj) return null;
  const filtroEmpresa = "REPLACE(REPLACE(REPLACE(COALESCE(D.CNPJCPF,''),'.',''),'/',''),'-','') = @cnpj";
  if (perfil === 'coordenador') {
    return { sql: ` AND ${filtroEmpresa}`, params: { cnpj } };
  }
  const cduser = String(solicitante?.id ?? solicitante?.cduser ?? '').trim();
  const iduser = String(solicitante?.iduser ?? '').trim();
  const conds = [];
  const params = { cnpj };
  if (cduser) { conds.push('CAST(D.CDUSER AS VARCHAR(30)) = @cduser'); params.cduser = cduser; }
  if (iduser) { conds.push('D.IDUSER = @iduser'); params.iduser = iduser; }
  if (!conds.length) return null;
  return {
    sql: ` AND ${filtroEmpresa} AND (${conds.join(' OR ')})`,
    params
  };
}

function andamentoSE(fgstatus, responsavel) {
  const s = Number(fgstatus);
  if (s === 1) return responsavel ? 'Em andamento' : 'Pendente';
  if (s === 3) return 'Cancelado';
  if ([2, 4, 5].includes(s)) return 'Encerrado';
  return 'Não informado';
}

function comQuemEstaSE(aguardando, responsavel) {
  const ag = String(aguardando || '').trim();
  if (!ag) return responsavel ? 'Analista' : 'Aguardando atendimento';
  const upper = ag.toUpperCase();
  if (upper.includes('CLIENTE') || upper.includes('USUÁRIO') || upper.includes('USUARIO')) {
    return `Usuário (${ag})`;
  }
  if (upper.includes('ATENDENTE') || upper.includes('ANALISTA') || upper.includes('SUPORTE')) {
    return `Analista (${ag})`;
  }
  return ag;
}

function rotuloChamadoReferencia(produto) {
  return /softexpert/i.test(String(produto || '')) ? 'Chamado Softexpert' : 'Chamado TOTVS';
}

async function consultarChamadoSE({ empresa, fonte, numero, perfil = 'comum', solicitante = null }) {
  if (!empresa || !fonte) return { ok: false, motivo: 'indisponivel' };
  const cands = candidatosNumeroSE(numero);
  if (!cands.length) return { ok: false, motivo: 'nao_encontrado' };
  const escopo = filtroEscopoSE(perfil, solicitante);
  if (!escopo) return { ok: false, motivo: 'nao_encontrado' };

  const inParams = {};
  const inPlaceholders = cands.map((val, idx) => {
    const k = `n${idx}`;
    inParams[k] = val;
    return `@${k}`;
  });

  const sqlChamado = `SELECT TOP 1
      D.IDPROCESS, D.DT, D.CNPJCPF, D.DP, D.CDUSER, D.IDUSER, D.PRODUTO,
      D.TITULOCHAMADO, D.BREVEDESCRICAO, D.PARAGRAFO3, D.NCHAMADOREF, D.RESPONSAVEL,
      W.FGSTATUS, ITC.AGUARDANDO
    FROM DYNITSM D
    INNER JOIN WFPROCESS W ON D.IDPROCESS = W.IDPROCESS
    LEFT JOIN ITSM_CHAMADOS ITC ON ITC.CHAMADO = D.IDPROCESS
    WHERE D.FGENABLED = 1 AND D.IDPROCESS IN (${inPlaceholders.join(',')})${escopo.sql}`;

  let rows;
  try {
    rows = await agente.executarSelectNaFonte(empresa, fonte, {
      sql: sqlChamado,
      params: { ...inParams, ...escopo.params },
      limit: 1
    });
  } catch {
    return { ok: false, motivo: 'erro_origem' };
  }

  if (!rows?.length) return { ok: false, motivo: 'nao_encontrado' };
  const c = rows[0];

  let ultimoRetorno = null;
  try {
    const sqlRetorno = `SELECT TOP 1 DATAATUAL, HORAATUAL, ASSUNTO, DESCRICAO, RESULTADO, AGUARDANRETORNO
      FROM DYNITSMGRIDREGISTR
      WHERE CHAMADO = @chamado
      ORDER BY DATAATUAL DESC, HORAATUAL DESC, OID DESC`;
    const retRows = await agente.executarSelectNaFonte(empresa, fonte, {
      sql: sqlRetorno,
      params: { chamado: String(c.IDPROCESS) },
      limit: 1
    });
    if (retRows?.length) ultimoRetorno = retRows[0];
  } catch {
    ultimoRetorno = null;
  }

  return { ok: true, chamado: c, ultimoRetorno };
}

async function listarAbertosSE({ empresa, fonte, perfil = 'comum', solicitante = null }) {
  if (!empresa || !fonte) return { ok: false, itens: [] };
  const escopo = filtroEscopoSE(perfil, solicitante);
  if (!escopo) return { ok: false, itens: [] };

  const sql = `SELECT TOP ${MAXIMO_SE_ABERTOS} D.IDPROCESS, D.DT, D.DP, D.RESPONSAVEL, ITC.AGUARDANDO
    FROM DYNITSM D
    INNER JOIN WFPROCESS W ON D.IDPROCESS = W.IDPROCESS
    LEFT JOIN ITSM_CHAMADOS ITC ON ITC.CHAMADO = D.IDPROCESS
    WHERE D.FGENABLED = 1 AND W.FGSTATUS = 1${escopo.sql}
    ORDER BY D.DT DESC, D.IDPROCESS DESC`;

  try {
    const rows = await agente.executarSelectNaFonte(empresa, fonte, { sql, params: escopo.params, limit: MAXIMO_SE_ABERTOS });
    const itens = (rows || []).map(r => ({
      idprocess: String(r.IDPROCESS || '').trim(),
      abertura: r.DT,
      cliente: String(r.DP || '').trim(),
      comQuem: comQuemEstaSE(r.AGUARDANDO, r.RESPONSAVEL)
    })).filter(r => r.idprocess);
    return { ok: true, itens };
  } catch {
    return { ok: false, itens: [] };
  }
}

function formatarDetalheChamado(c, ultimoRetorno) {
  const num = String(c.IDPROCESS || '').trim();
  const cliente = String(c.DP || '').trim();
  const andamento = andamentoSE(c.FGSTATUS, c.RESPONSAVEL);
  const abertura = c.DT ? dataHoraSE(c.DT, null) : '—';
  const comQuem = comQuemEstaSE(c.AGUARDANDO, c.RESPONSAVEL);
  const sistema = String(c.PRODUTO || '').trim() || 'Não informado';
  const ref = String(c.NCHAMADOREF || '').trim();
  const descricao = resumirTexto(c.BREVEDESCRICAO || c.TITULOCHAMADO || c.PARAGRAFO3, 220) || 'Sem descrição.';

  const linhas = [
    `*Chamado SE #${num}*`,
    ...(cliente ? [`• *Cliente:* ${cliente}`] : []),
    `• *Andamento:* ${andamento}`,
    `• *Abertura:* ${abertura}`,
    `• *Com quem está:* ${comQuem}`,
    `• *Sistema:* ${sistema}`,
    ...(ref ? [`• *${rotuloChamadoReferencia(sistema)}:* ${ref}`] : []),
    `• *Descrição:* ${descricao}`,
    ''
  ];

  if (ultimoRetorno) {
    const dataRet = dataHoraSE(ultimoRetorno.DATAATUAL, ultimoRetorno.HORAATUAL);
    const textoRet = resumirTexto(ultimoRetorno.RESULTADO || ultimoRetorno.DESCRICAO || ultimoRetorno.ASSUNTO, 350) || 'Sem detalhes registrados.';
    linhas.push(`*Último retorno (${dataRet}):*`);
    linhas.push(textoRet);
  } else {
    linhas.push('*Último retorno:* Ainda não há retornos registrados.');
  }

  return linhas.join('\n');
}

function formatarListaAbertosSE(itensSE, locaisPendentes = [], { perfil = 'comum', cliente = '', emAbertura = false } = {}) {
  if (!itensSE.length && !locaisPendentes.length) {
    return 'Não encontrei chamados em aberto no momento. 😊' +
      (emAbertura ? '' : '\n\nSe quiser abrir um, é só me dizer *quero abrir um chamado*.');
  }

  let cabecalho = 'Estes são os seus chamados em aberto:';
  if (perfil === 'coordenador') {
    cabecalho = cliente ? `Estes são os chamados em aberto da sua empresa (*${cliente}*):` : 'Estes são os chamados em aberto da sua empresa:';
  } else if (perfil === 'consultor') {
    cabecalho = 'Estes são os chamados em aberto:';
  }

  const linhasSE = itensSE.map(c => {
    const partes = [`• *SE #${c.idprocess}*`];
    if (c.cliente) partes.push(c.cliente);
    partes.push(`Aberto em ${dataCurta(c.abertura)}`);
    if (c.comQuem) partes.push(c.comQuem);
    return partes.join(' — ');
  });
  const linhasLocais = locaisPendentes.map(c => `• *${c.protocolo}* (${c.situacao}) — Aberto em ${dataHora(c.criado)}`);
  const exemplo = itensSE[0]?.idprocess || '037219';

  return [
    cabecalho,
    '',
    ...linhasSE,
    ...linhasLocais,
    '',
    `Para ver os detalhes de algum deles, envie *consultar chamado* seguido do número (ex.: *consultar chamado ${exemplo}*). 😊`
  ].join('\n');
}

/**
 * Chamados do contato ou do solicitante, os MAXIMO mais recentes da janela, em ordem crescente.
 * @returns {Array<{id,protocolo,idprocess,criado,assunto,situacao}>}
 */
function listar({ empresa, fonte, contatoRef = null, solicitante = null, agora = Date.now() }) {
  const solicitanteRef = contatos.referenciaSolicitante(empresa, fonte, solicitante);
  if (!fonte || (!contatoRef && !solicitanteRef)) return [];
  const usuario = String(solicitante?.id ?? '').trim(), departamento = String(solicitante?.cddepartment ?? '').trim();
  const linhas = getDB().prepare(`SELECT id,estado,integracao,idprocess,criado,contato_ref,solicitante_ref,conteudo
    FROM jaade_solicitacoes WHERE empresa=? AND fonte=? AND estado='confirmada' AND criado>=?
    AND ((contato_ref IS NOT NULL AND contato_ref=?) OR (solicitante_ref IS NOT NULL AND solicitante_ref=?)
      OR (contato_ref IS NULL AND solicitante_ref IS NULL))
    ORDER BY criado DESC,id DESC LIMIT ${LIMITE_LEITURA}`)
    .all(empresa, fonte, agora - JANELA_MS, contatoRef || '', solicitanteRef || '');
  const achados = [];
  for (const r of linhas) {
    let d;
    try { d = JSON.parse(decryptSecret(r.conteudo)); } catch { continue; }
    const dono = (r.contato_ref && r.contato_ref === contatoRef) || (r.solicitante_ref && r.solicitante_ref === solicitanteRef) ||
      // Registro anterior às colunas: confere pelo conteúdo (mesmo contato ou mesmo usuário e departamento).
      (!r.contato_ref && !r.solicitante_ref && ((contatoRef && d?.rota?.ref === contatoRef) ||
        (usuario && departamento && String(d?.solicitante?.id ?? '') === usuario && String(d?.solicitante?.cddepartment ?? '') === departamento)));
    if (!dono) continue;
    achados.push({
      id: r.id, protocolo: 'JA-' + String(r.id).padStart(8, '0'), idprocess: r.idprocess || null, criado: r.criado,
      assunto: assuntoCurto(d?.dados?.relato), situacao: situacao(r)
    });
    if (achados.length >= MAXIMO) break;
  }
  return achados.sort((a, b) => a.criado - b.criado || a.id - b.id);
}

function formatar(lista, { emAbertura = false } = {}) {
  if (!lista.length) return 'Não encontrei chamados seus registrados por aqui nos últimos 30 dias. 😊' +
    (emAbertura ? '' : '\n\nSe quiser abrir um, é só me dizer *quero abrir um chamado*.');
  const linhas = lista.map(c => `• ${c.protocolo}${c.idprocess ? ` / SE #${c.idprocess}` : ''} - ${dataHora(c.criado)} - ${c.assunto} - *${c.situacao}*`);
  return [`Estes são os seus chamados dos últimos 30 dias (${lista.length === 1 ? 'o mais recente' : `os ${lista.length} mais recentes`}):`,
    '', ...linhas, '',
    'Quando o chamado é aberto no SoftExpert, o número chega para você por aqui. 😊'].join('\n');
}

/** Texto pronto para o cliente (consulta local síncrona preservada para compatibilidade). */
function responder({ empresa, fonte, ctx, telefone, solicitante, agora, emAbertura = false }) {
  let contatoRef = null;
  try { contatoRef = contatos.referencia({ ...ctx, telefone, fonte }) || null; } catch { contatoRef = null; }
  return formatar(listar({ empresa, fonte, contatoRef, solicitante, agora }), { emAbertura });
}

/** Consulta assíncrona no SoftExpert (detalhe por número ou listagem em aberto por perfil), com fallback local. */
async function responderAssincrono({ empresa, fonte, ctx, telefone, solicitante, texto = '', perfil = null, cliente = '', agora, emAbertura = false }) {
  const perfilResolvido = perfilDe(solicitante, perfil);
  const numero = extrairNumeroChamado(texto, { livre: true });
  if (numero) {
    const res = await consultarChamadoSE({ empresa, fonte, numero, perfil: perfilResolvido, solicitante });
    if (res.ok) return formatarDetalheChamado(res.chamado, res.ultimoRetorno);
    if (res.motivo === 'erro_origem') {
      return `Não consegui consultar o chamado *#${numero}* no SoftExpert agora. Tente novamente em instantes. 😊`;
    }
    return `Não encontrei o chamado *#${numero}* disponível para o seu usuário. 😊`;
  }

  let contatoRef = null;
  try { contatoRef = contatos.referencia({ ...ctx, telefone, fonte }) || null; } catch { contatoRef = null; }
  const locais = perfilResolvido === 'consultor' ? [] : listar({ empresa, fonte, contatoRef, solicitante, agora });
  const seRes = await listarAbertosSE({ empresa, fonte, perfil: perfilResolvido, solicitante });
  if (seRes.ok) {
    const pendentes = locais.filter(c => !c.idprocess);
    return formatarListaAbertosSE(seRes.itens, pendentes, { perfil: perfilResolvido, cliente, emAbertura });
  }
  return formatar(locais, { emAbertura });
}

module.exports = {
  ligada, pedeConsulta, extrairNumeroChamado, ehCoordenador,
  consultarChamadoSE, listarAbertosSE, formatarDetalheChamado, formatarListaAbertosSE,
  listar, formatar, responder, responderAssincrono,
  situacao, assuntoCurto, dataHora, JANELA_MS, MAXIMO
};
