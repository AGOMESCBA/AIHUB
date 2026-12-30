'use strict';

// Fase 5 — consulta de chamados pelo WhatsApp (§3.7, C6), só com a chave iatalk.jaade.consulta ligada.
// Somente leitura: nunca grava, nunca escreve no SoftExpert.
//
// Fontes:
// 1. Consulta local (jaade_solicitacoes confirmadas dos últimos 30 dias) para solicitações ainda em fila.
// 2. Consulta ao vivo no SoftExpert (via Agente Local, SELECT-only) para listar chamados (em aberto por
//    padrão, ou encerrados/período via IA + fallback determinístico) ou detalhar um chamado específico:
//    - consultor: qualquer empresa/usuário (aceita filtro opcional por cliente)
//    - coordenador (CLIENTEADM): qualquer chamado da empresa (CNPJCPF = documento)
//    - comum (CLIENTEUSER / demais): somente chamados do próprio usuário na empresa dele

const { getDB } = require('../database');
const { decryptSecret } = require('./crypto-envelope');
const { protegerTexto } = require('./jaade-protecao');
const contatos = require('./jaade-talk-contatos');
const agente = require('./agente-local-service');
const { ehConsultaChamado } = require('../../../../packages/frases-chamado');

const JANELA_MS = 30 * 24 * 60 * 60 * 1000;
const MAXIMO = 5;
const MAXIMO_SE_LISTA = 20;
const LIMITE_LEITURA = 500;
const PRAZO_IA_CONSULTA_MS = 6000;

function ligada(empresa) {
  try { return require('../../../IAHUB/backend/parametros/store').valores(empresa)['iatalk.jaade.consulta'] === true; }
  catch { return false; }
}

const normalizar = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^\w\s#]/g, ' ').replace(/\s+/g, ' ').trim();

const PEDIDO = /^(?:(?:oi|ola|bom dia|boa tarde|boa noite)(?:\s+ja+de)?(?:\s+tudo bem)?\s+)?(?:(?:eu\s+)?(?:quero|queria|gostaria de|preciso|pode|gostaria)\s+)?(?:(?:ver|consultar|listar|saber|me (?:passar|mandar|informar|dizer))\s+)?(?:quais sao\s+)?(?:(?:a\s+)?(?:lista|relacao)\s+d[eo]s?\s+|o\s+|a\s+|os\s+)?(?:meus chamados|meus protocolos|chamados em aberto|meus chamados em aberto|chamados encerrados|chamados concluidos|chamados fechados|chamados da empresa|cade (?:o\s+)?(?:meu\s+)?(?:chamado|protocolo|numero)(?: do (?:meu )?chamado)?|numero do (?:meu )?chamado|status do (?:meu )?chamado|situacao do (?:meu )?chamado|andamento do (?:meu )?chamado|como esta (?:o )?meu chamado|consultar (?:meus? )?chamados?|alguma novidade do (?:meu )?chamado)(?:\s+(?:d[aeo]|para|cliente|em|de)\s+[a-z0-9 /\-]{2,50})?(?:\s+por favor)?$/;

const PEDIDO_NUMERO = /^(?:(?:oi|ola|bom dia|boa tarde|boa noite)(?:\s+ja+de)?(?:\s+tudo bem)?\s+)?(?:(?:eu\s+)?(?:quero|queria|gostaria de|preciso|pode)\s+)?(?:(?:ver|consultar|saber(?:\s+como esta)?|me (?:passar|mandar|informar|dizer)|como esta|status|situacao|andamento|detalhes?)\s+(?:d[oe]\s+)?)?(?:(?:o\s+)?(?:chamado|protocolo|ticket|se)\s+)?#?(\d{3,10})(?:\s+por favor)?$/;

function extrairNumeroChamado(texto, { livre = false } = {}) {
  const t = normalizar(texto);
  if (!t) return null;
  if (livre) {
    const mLivre = t.match(/(?:chamado|protocolo|ticket|se)\s*#?\s*(\d{3,10})\b/) || t.match(/#(\d{3,10})\b/);
    return mLivre ? mLivre[1] : null;
  }
  if (t.length > 100) return null;
  if (/^\d{6}$/.test(t)) return null;
  const m = t.match(PEDIDO_NUMERO);
  if (!m) return null;
  const bruto = String(texto || '').trim();
  if (/^\d+$/.test(bruto)) return null;
  return m[1];
}

function extrairFiltroClienteLista(texto) {
  const bruto = String(texto || '').replace(/\s+/g, ' ').trim();
  const m = bruto.match(/(?:chamados?(?:\s+(?:em\s+aberto|abertos?|encerrados?|concluidos?|fechados?))?|protocolos?)\s+(?:d[aeo]|para|do\s+cliente|cliente)\s+([a-zA-ZÀ-ÿ0-9 ._-]{2,40}?)(?:\s+(?:em|no|na|de|do|da|por\s+favor)\b.*)?[.!?]*$/i);
  if (!m) return null;
  const cand = m[1].trim();
  if (/^(?:empresa|minha empresa|suporte|hoje|ontem|semana|ultima semana|última semana|mes|mês|mes passado|mês passado|este mes|este mês|mes atual|mês atual|ano|ano passado|este ano|janeiro|fevereiro|marco|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro|\d{4}|\d{1,2}\/\d{2,4})$/i.test(cand)) return null;
  return cand;
}

function pedeConsulta(texto) {
  const t = normalizar(texto).replace(/#/g, '').replace(/\s+/g, ' ').trim();
  return (!!t && t.length <= 120 && (PEDIDO.test(t) || ehConsultaChamado(texto))) || !!extrairNumeroChamado(texto);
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

const MESES = {
  janeiro: 1, fevereiro: 2, marco: 3, abril: 4, maio: 5, junho: 6,
  julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12
};

function isoDataLocal(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function periodoMes(ano, mes) {
  const ini = new Date(ano, mes - 1, 1);
  const fim = new Date(ano, mes, 1);
  return { inicio: isoDataLocal(ini), fimExclusivo: isoDataLocal(fim), rotulo: `${String(mes).padStart(2, '0')}/${ano}` };
}

function extrairPeriodoDeterministico(texto, hoje = new Date()) {
  const t = normalizar(texto);
  if (!t) return null;
  if (/\bhoje\b/.test(t)) {
    const fim = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() + 1);
    return { inicio: isoDataLocal(hoje), fimExclusivo: isoDataLocal(fim), rotulo: 'hoje' };
  }
  if (/\bontem\b/.test(t)) {
    const ini = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() - 1);
    return { inicio: isoDataLocal(ini), fimExclusivo: isoDataLocal(hoje), rotulo: 'ontem' };
  }
  if (/\b(?:este mes|mes atual)\b/.test(t)) {
    return periodoMes(hoje.getFullYear(), hoje.getMonth() + 1);
  }
  if (/\bmes passado\b/.test(t)) {
    const d = new Date(hoje.getFullYear(), hoje.getMonth() - 1, 1);
    return periodoMes(d.getFullYear(), d.getMonth() + 1);
  }
  const mData = String(texto || '').match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
  if (mData) {
    const dia = Number(mData[1]), mes = Number(mData[2]), ano = Number(mData[3]);
    if (mes >= 1 && mes <= 12 && dia >= 1 && dia <= 31) {
      const ini = new Date(ano, mes - 1, dia);
      const fim = new Date(ano, mes - 1, dia + 1);
      return { inicio: isoDataLocal(ini), fimExclusivo: isoDataLocal(fim), rotulo: `${String(dia).padStart(2, '0')}/${String(mes).padStart(2, '0')}/${ano}` };
    }
  }
  const mMesNum = String(texto || '').match(/\b(\d{1,2})\/(\d{4})\b/);
  if (mMesNum) {
    const mes = Number(mMesNum[1]), ano = Number(mMesNum[2]);
    if (mes >= 1 && mes <= 12) return periodoMes(ano, mes);
  }
  const mMesNome = t.match(/\b(janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)(?:\s+de\s+(\d{4}))?\b/);
  if (mMesNome) {
    const mes = MESES[mMesNome[1]];
    const ano = mMesNome[2] ? Number(mMesNome[2]) : hoje.getFullYear();
    return periodoMes(ano, mes);
  }
  const mAno = t.match(/\b(20\d{2})\b/);
  if (mAno) {
    const ano = Number(mAno[1]);
    return { inicio: `${ano}-01-01`, fimExclusivo: `${ano + 1}-01-01`, rotulo: String(ano) };
  }
  return null;
}

function interpretarDeterministicamente(texto, hoje = new Date()) {
  const numero = extrairNumeroChamado(texto, { livre: true });
  const encerrado = /\b(?:encerrad[oa]s?|concluid[oa]s?|fechad[oa]s?|finalizad[oa]s?)\b/i.test(normalizar(texto));
  const cliente = extrairFiltroClienteLista(texto);
  const periodo = extrairPeriodoDeterministico(texto, hoje);
  return {
    tipo: numero ? 'detalhe' : 'lista',
    numero: numero || null,
    status: encerrado ? 'encerrado' : 'em_aberto',
    cliente: cliente || null,
    periodo
  };
}

const DATA_ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const SYSTEM_INTERPRETACAO = `Você interpreta pedidos de consulta de chamados de suporte no WhatsApp (texto ou áudio transcrito) e devolve SOMENTE JSON válido.
Regras:
- Se o usuário pedir um número específico de chamado, tipo = "detalhe" e numero = dígitos; caso contrário, tipo = "lista".
- status: use "encerrado" SOMENTE se o usuário pedir chamados encerrados, concluídos, fechados ou finalizados. Em qualquer outro caso (inclusive quando não mencionar status), use "em_aberto".
- cliente: nome da empresa/cliente citada para filtrar a lista, ou null.
- data_inicio (inclusiva, YYYY-MM-DD) e data_fim_exclusiva (exclusiva, YYYY-MM-DD) quando houver período (dia, mês, mês/ano, ano, hoje, ontem, mês passado), ou null.
- periodo_rotulo: texto curto do período (ex.: "dezembro/2026", "28/12/2026", "2026"), ou null.

Formato exato:
{"tipo":"lista"|"detalhe","numero":string|null,"status":"em_aberto"|"encerrado","cliente":string|null,"data_inicio":string|null,"data_fim_exclusiva":string|null,"periodo_rotulo":string|null}`;

async function interpretarPedidoConsulta(empresa, texto, { hoje = new Date(), chamarIA = null } = {}) {
  const fallback = interpretarDeterministicamente(texto, hoje);
  const limpo = protegerTexto(String(texto || '')).trim().slice(0, 600);
  if (!limpo || !empresa) return fallback;

  const chamar = chamarIA || require('./jaade-entendimento-ia').chamarModelo;
  let bruto = null;
  try {
    const user = JSON.stringify({ hoje: isoDataLocal(hoje), mensagem: limpo });
    bruto = await Promise.race([
      chamar(empresa, SYSTEM_INTERPRETACAO, user),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), PRAZO_IA_CONSULTA_MS))
    ]);
  } catch {
    return fallback;
  }
  if (!bruto) return fallback;

  let j;
  try { j = JSON.parse(String(bruto).replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { return fallback; }
  if (!j || typeof j !== 'object') return fallback;

  const num = j.numero ? String(j.numero).replace(/\D/g, '') : null;
  const numero = num && num.length >= 3 && num.length <= 10 ? num : fallback.numero;
  const tipo = (j.tipo === 'detalhe' && numero) ? 'detalhe' : (numero && !/\b(?:lista|relacao|abertos|encerrados)\b/i.test(normalizar(texto)) ? 'detalhe' : 'lista');
  const status = j.status === 'encerrado' ? 'encerrado' : 'em_aberto';
  const cliente = typeof j.cliente === 'string' && j.cliente.trim().length >= 2 && j.cliente.trim().length <= 60
    ? j.cliente.trim() : fallback.cliente;

  let periodo = fallback.periodo;
  if (DATA_ISO_RE.test(String(j.data_inicio || '')) && DATA_ISO_RE.test(String(j.data_fim_exclusiva || '')) && j.data_inicio < j.data_fim_exclusiva) {
    periodo = {
      inicio: j.data_inicio,
      fimExclusivo: j.data_fim_exclusiva,
      rotulo: typeof j.periodo_rotulo === 'string' && j.periodo_rotulo.trim() ? j.periodo_rotulo.trim().slice(0, 40) : j.data_inicio
    };
  }
  return { tipo, numero, status, cliente, periodo };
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

async function listarChamadosSE({ empresa, fonte, perfil = 'comum', solicitante = null, clienteFiltro = null, status = 'em_aberto', periodo = null }) {
  if (!empresa || !fonte) return { ok: false, itens: [] };
  const escopo = filtroEscopoSE(perfil, solicitante);
  if (!escopo) return { ok: false, itens: [] };

  let sqlExtra = '';
  const params = { ...escopo.params };
  if (perfil === 'consultor' && clienteFiltro) {
    const termo = String(clienteFiltro).trim().toUpperCase().replace(/[\[%_]/g, c => '[' + c + ']');
    if (termo) {
      sqlExtra += " AND UPPER(COALESCE(D.DP,'')) LIKE @clienteFiltro";
      params.clienteFiltro = `%${termo}%`;
    }
  }
  if (periodo?.inicio && periodo?.fimExclusivo) {
    sqlExtra += ' AND D.DT >= CONVERT(datetime, @dtInicio, 120) AND D.DT < CONVERT(datetime, @dtFim, 120)';
    params.dtInicio = `${periodo.inicio} 00:00:00`;
    params.dtFim = `${periodo.fimExclusivo} 00:00:00`;
  }

  const condStatus = status === 'encerrado' ? 'W.FGSTATUS IN (2, 4, 5)' : 'W.FGSTATUS = 1';
  const sql = `SELECT TOP ${MAXIMO_SE_LISTA} D.IDPROCESS, D.DT, D.DP, D.RESPONSAVEL, W.FGSTATUS, ITC.AGUARDANDO
    FROM DYNITSM D
    INNER JOIN WFPROCESS W ON D.IDPROCESS = W.IDPROCESS
    LEFT JOIN ITSM_CHAMADOS ITC ON ITC.CHAMADO = D.IDPROCESS
    WHERE D.FGENABLED = 1 AND ${condStatus}${escopo.sql}${sqlExtra}
    ORDER BY D.DT DESC, D.IDPROCESS DESC`;

  try {
    const rows = await agente.executarSelectNaFonte(empresa, fonte, { sql, params, limit: MAXIMO_SE_LISTA });
    const itens = (rows || []).map(r => ({
      idprocess: String(r.IDPROCESS || '').trim(),
      abertura: r.DT,
      cliente: String(r.DP || '').trim(),
      comQuem: status === 'encerrado' ? 'Encerrado' : comQuemEstaSE(r.AGUARDANDO, r.RESPONSAVEL)
    })).filter(r => r.idprocess);
    return { ok: true, itens };
  } catch {
    return { ok: false, itens: [] };
  }
}

const listarAbertosSE = listarChamadosSE;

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

function formatarListaAbertosSE(itensSE, locaisPendentes = [], { perfil = 'comum', cliente = '', clienteFiltro = '', status = 'em_aberto', periodo = null, emAbertura = false } = {}) {
  const rotuloStatus = status === 'encerrado' ? 'encerrados' : 'em aberto';
  const detalhesCab = [
    ...(perfil === 'consultor' && clienteFiltro ? [clienteFiltro] : (perfil === 'coordenador' && cliente ? [cliente] : [])),
    ...(periodo?.rotulo ? [periodo.rotulo] : [])
  ];
  const sufixo = detalhesCab.length ? ` (*${detalhesCab.join(' · ')}*)` : '';

  if (!itensSE.length && !locaisPendentes.length) {
    return `Não encontrei chamados ${rotuloStatus}${sufixo} no momento. 😊` +
      (emAbertura ? '' : '\n\nSe quiser abrir um, é só me dizer *quero abrir um chamado*.');
  }

  let cabecalho = `Estes são os seus chamados ${rotuloStatus}${sufixo}:`;
  if (perfil === 'coordenador') {
    cabecalho = `Estes são os chamados ${rotuloStatus} da sua empresa${sufixo}:`;
  } else if (perfil === 'consultor') {
    cabecalho = `Estes são os chamados ${rotuloStatus}${sufixo}:`;
  }

  const linhasSE = itensSE.map(c => {
    const partes = [`*#${c.idprocess}*`];
    if (c.cliente) partes.push(c.cliente);
    if (c.comQuem) partes.push(c.comQuem);
    return '• ' + partes.join(' - ');
  });
  const linhasLocais = locaisPendentes.map(c => `• *${c.protocolo}* - ${c.situacao}`);
  const exemplo = itensSE[0]?.idprocess || '037219';

  return [
    cabecalho,
    '',
    ...linhasSE,
    ...linhasLocais,
    ...(itensSE.length >= MAXIMO_SE_LISTA ? ['', `_Mostrando os ${MAXIMO_SE_LISTA} mais recentes._`] : []),
    '',
    `Para ver os detalhes de algum deles, envie *consultar chamado* seguido do número (ex.: *consultar chamado ${exemplo}*). 😊`
  ].join('\n');
}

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

function responder({ empresa, fonte, ctx, telefone, solicitante, agora, emAbertura = false }) {
  let contatoRef = null;
  try { contatoRef = contatos.referencia({ ...ctx, telefone, fonte }) || null; } catch { contatoRef = null; }
  return formatar(listar({ empresa, fonte, contatoRef, solicitante, agora }), { emAbertura });
}

async function responderAssincrono({ empresa, fonte, ctx, telefone, solicitante, texto = '', perfil = null, cliente = '', agora, emAbertura = false, chamarIA = null }) {
  const perfilResolvido = perfilDe(solicitante, perfil);
  const interpretado = await interpretarPedidoConsulta(empresa, texto, { chamarIA });

  if (interpretado.tipo === 'detalhe' && interpretado.numero) {
    const res = await consultarChamadoSE({ empresa, fonte, numero: interpretado.numero, perfil: perfilResolvido, solicitante });
    if (res.ok) return formatarDetalheChamado(res.chamado, res.ultimoRetorno);
    if (res.motivo === 'erro_origem') {
      return `Não consegui consultar o chamado *#${interpretado.numero}* no SoftExpert agora. Tente novamente em instantes. 😊`;
    }
    return `Não encontrei o chamado *#${interpretado.numero}* disponível para o seu usuário. 😊`;
  }

  let contatoRef = null;
  try { contatoRef = contatos.referencia({ ...ctx, telefone, fonte }) || null; } catch { contatoRef = null; }
  const locais = (perfilResolvido === 'consultor' || interpretado.status === 'encerrado')
    ? [] : listar({ empresa, fonte, contatoRef, solicitante, agora });
  const clienteFiltro = perfilResolvido === 'consultor' ? interpretado.cliente : null;
  const seRes = await listarChamadosSE({
    empresa, fonte, perfil: perfilResolvido, solicitante,
    clienteFiltro, status: interpretado.status, periodo: interpretado.periodo
  });
  if (seRes.ok) {
    const pendentes = locais.filter(c => !c.idprocess);
    return formatarListaAbertosSE(seRes.itens, pendentes, {
      perfil: perfilResolvido, cliente, clienteFiltro,
      status: interpretado.status, periodo: interpretado.periodo, emAbertura
    });
  }
  return formatar(locais, { emAbertura });
}

module.exports = {
  ligada, pedeConsulta, extrairNumeroChamado, extrairFiltroClienteLista, extrairPeriodoDeterministico,
  interpretarPedidoConsulta, ehCoordenador,
  consultarChamadoSE, listarChamadosSE, listarAbertosSE, formatarDetalheChamado, formatarListaAbertosSE,
  listar, formatar, responder, responderAssincrono,
  situacao, assuntoCurto, dataHora, JANELA_MS, MAXIMO
};
