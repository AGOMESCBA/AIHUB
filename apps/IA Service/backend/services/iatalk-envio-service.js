// Envio de WhatsApp pelo IA Talk (API oficial v1), desacoplado do IA Command
// (pedido do usuário, 2026-11-30): o número fica conectado no próprio IA Talk.
// Token e canal vêm dos Parâmetros por Empresa do IAHub (grupo "Envio pelo IA
// Talk"); nunca do .env. O endereço do IA Talk é do processo (mesmo servidor).
// "aceita" não é entrega: a situação real vem de GET /mensagens/:id.
const parametros = require('../../../IAHUB/backend/parametros/store');

const TIMEOUT_MS = 20 * 1000;
const MODELOS_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_RETRY_429 = 2;
const MAX_ESPERA_429_MS = 65 * 1000;
const _modelosCache = new Map();

function _esperar(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function _esperaRetryAfterMs(resposta) {
  const bruto = resposta?.headers?.get?.('retry-after');
  const seg = Number(bruto);
  if (Number.isFinite(seg) && seg > 0) return Math.min(Math.max(1000, Math.ceil(seg * 1000)), MAX_ESPERA_429_MS);
  const dataMs = bruto ? Date.parse(bruto) : NaN;
  if (Number.isFinite(dataMs)) {
    const diff = dataMs - Date.now();
    if (diff > 0) return Math.min(Math.max(1000, diff), MAX_ESPERA_429_MS);
  }
  return 15 * 1000;
}

function _base() {
  const raiz = process.env.IA_TALK_INTERNAL_URL || `http://127.0.0.1:${process.env.IA_TALK_PORT || 3050}`;
  return `${raiz.replace(/\/+$/, '')}/app/ia-talk/api/v1`;
}

function _erro(mensagem, extra = {}) {
  return Object.assign(new Error(mensagem), extra);
}

function _credencial(empresaId) {
  const v = parametros.valores(empresaId);
  const token = String(v['iatalk.envio.token'] || '').trim();
  if (!token) throw _erro('IA Talk sem token: cadastre em IA Gestão › Parâmetros por Empresa › Envio pelo IA Talk.', { configuracao: true });
  return { token, canal: String(v['iatalk.envio.canal'] || '').trim() };
}

async function _chamar(token, caminho, { metodo = 'GET', corpo = null, chave = null, conversa = false, timeoutMs = TIMEOUT_MS } = {}) {
  // Em conversa a fila controla o prazo. Não aguardar Retry-After dentro da reserva.
  const podeRepetir429 = !conversa && (metodo === 'GET' || Boolean(chave));
  for (let tentativa = 0; tentativa <= (podeRepetir429 ? MAX_RETRY_429 : 0); tentativa++) {
    let r;
    try {
      r = await fetch(`${_base()}${caminho}`, {
        method: metodo,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(chave ? { 'Idempotency-Key': chave } : {}) },
        body: corpo ? JSON.stringify(corpo) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw _erro(`IA Talk fora do ar ou inacessível (${err.cause?.code || err.name || err.message}).`, { indisponivel: true });
    }
    const json = await r.json().catch(() => ({}));
    if (r.status === 429 && tentativa < (podeRepetir429 ? MAX_RETRY_429 : 0)) {
      await _esperar(_esperaRetryAfterMs(r));
      continue;
    }
    if (!r.ok) {
      const erro=json?.erro || {}, campos=erro.campos && typeof erro.campos==='object' && !Array.isArray(erro.campos) ? Object.entries(erro.campos).filter(([,v])=>typeof v==='string').slice(0,8).map(([k,v])=>`${String(k).slice(0,80)}: ${v.slice(0,300)}`).join('; ') : '';
      const mensagem=erro.mensagem || `IA Talk respondeu HTTP ${r.status}.`;
      throw _erro((mensagem+(campos?` Campos: ${campos}`:'' )).slice(0,2000), { status:r.status, codigo:erro.codigo || null, detalhe:erro.detalhe });
    }
    return conversa ? {status:r.status, dados:json} : json;
  }
}

/** Canais que a aplicação do token pode usar (tela: "Conferir IA Talk"). */
async function listarCanais(empresaId) {
  const { token } = _credencial(empresaId);
  return (await _chamar(token, '/canais')).itens || [];
}
async function listarModelosNoticias(empresaId) {
  const { token } = _credencial(empresaId);
  return (await _chamar(token, '/modelos-noticias')).itens || [];
}

/** Lista destinos cadastrados no IA Talk, sem trazer números para o IA Service. */
async function listarListasDestinatarios(empresaId) {
  const { token } = _credencial(empresaId);
  return (await _chamar(token, '/listas-destinatarios')).itens || [];
}

const { formatarPublicacao } = require('./noticias-data-publicacao');

function _variaveisNoticia(noticia, variaveisModelo = null) {
  const data = formatarPublicacao(noticia.publicadaEm, noticia.publicadaDataHora);
  const fonte = String(noticia.fonteNome || '').trim().slice(0, 120);
  const titulo = (noticia.resumo ? `${noticia.titulo} — ${noticia.resumo}` : noticia.titulo).slice(0, 500);
  const aceita = Array.isArray(variaveisModelo) ? new Set(variaveisModelo) : null;
  const usaFonte = aceita?.has('fonte');
  const usaData = aceita?.has('data');
  const publicacao = data && !usaData ? ` · Publicado em ${data}` : '';
  const limite = usaFonte || usaData ? 120 : 180;
  const descricao = [noticia.sistema, !usaFonte && fonte ? `Fonte: ${fonte}` : ''].filter(Boolean).join(' · ');
  const sistema = descricao.slice(0, limite - publicacao.length) + (descricao ? publicacao : publicacao.slice(3));
  return { sistema, titulo, url: noticia.url, ...(usaFonte ? { fonte } : {}), ...(usaData ? { data } : {}) };
}

async function _variaveisDoModelo(empresaId, modeloCodigo) {
  try {
    const chave = String(empresaId || '');
    const emCache = _modelosCache.get(chave);
    let lista = emCache && (Date.now() - emCache.em) < MODELOS_CACHE_TTL_MS ? emCache.lista : null;
    if (!lista) {
      lista = await listarModelosNoticias(empresaId);
      _modelosCache.set(chave, { em: Date.now(), lista });
    }
    const achado = (lista || []).find(m => m.codigo === modeloCodigo);
    return Array.isArray(achado?.variaveis) ? achado.variaveis : null;
  } catch (_) {
    return null;
  }
}

/** Pede ao IA Talk o envio individual aos integrantes ativos de uma lista. */
async function enviarListaNoticias(empresaId, listaId, noticia, chave, modeloCodigo) {
  const { token } = _credencial(empresaId);
  const variaveis = _variaveisNoticia(noticia, await _variaveisDoModelo(empresaId, modeloCodigo));
  const corpo={modelo:modeloCodigo,referencia:`noticia-${noticia.id}`,variaveis};
  let r;
  try { r=await _chamar(token,`/listas-destinatarios/${encodeURIComponent(listaId)}/enviar`,{metodo:'POST',chave,corpo}); }
  catch(e) {
    if(Array.isArray(e.detalhe?.itens)) e.resultadoLista={total:e.detalhe.itens.length,enviados:0,destinatarios:e.detalhe.itens.map(item=>({nome:item.nome,situacao:'recusada',erro:item.erro}))};
    throw e;
  }
  const destinatarios=(r.itens||[]).map(item=>({nome:item.nome,situacao:item.situacao==='aceito'&&item.mensagem_id?'aceita':'erro',mensagemId:item.mensagem_id||null,erro:item.erro||null}));
  const resultado={total:destinatarios.length,enviados:destinatarios.filter(x=>x.situacao==='aceita').length,destinatarios};
  if(!resultado.total||resultado.enviados!==resultado.total) { const e=new Error(`Lista: ${resultado.enviados} de ${resultado.total} mensagens aceitas pelo IA Talk. Confira os detalhes por destinatário.`); e.resultadoLista=resultado; e.status=422; throw e; }
  return resultado;
}

/** Canal do parâmetro; em branco, o único canal da aplicação. */
async function _resolverCanal(empresaId, cred) {
  if (cred.canal) return cred.canal;
  const itens = (await _chamar(cred.token, '/canais')).itens || [];
  if (itens.length === 1) return itens[0].id;
  throw _erro(itens.length
    ? `A aplicação do IA Talk tem ${itens.length} canais: informe qual envia em Parâmetros por Empresa › Envio pelo IA Talk › Canal.`
    : 'A aplicação do IA Talk não tem canal institucional autorizado.', { configuracao: true });
}

/**
 * Mesmo texto para cada pessoa, uma mensagem por número. Falha de um não
 * impede os outros. `chaveBase` torna a repetição idempotente no IA Talk
 * (mesma leitura reenviada não duplica). Devolve o mesmo resumo do envio a
 * grupos do IA Command ({ total, enviados, falhas }) e o detalhe por pessoa.
 */
async function enviarParaPessoas(empresaId, pessoas, texto, { chaveBase, origem = 'iaservice-jaade-pa' } = {}) {
  const cred = _credencial(empresaId);
  const canal = await _resolverCanal(empresaId, cred);
  const destinatarios = [];
  for (const p of pessoas) {
    const chave = `${chaveBase}-${p.telefone}`.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 128);
    try {
      const r = await _chamar(cred.token, '/mensagens', { metodo: 'POST', chave, corpo: { canal, para: `+${p.telefone}`, tipo: 'texto', texto, metadados: { origem } } });
      destinatarios.push({ nome: p.nome, telefone: p.telefone, mensagemId: r.id, estado: r.estado });
    } catch (err) {
      // Configuração, IA Talk fora ou limite de requisições (429): não queima os outros como recusa.
      if (err.configuracao || err.indisponivel || err.status === 401 || err.status === 429) throw err;
      destinatarios.push({ nome: p.nome, telefone: p.telefone, mensagemId: null, estado: 'recusada', erro: err.message });
    }
  }
  const falhas = destinatarios.filter(d => !d.mensagemId).map(d => ({ nome: d.nome, erro: d.erro }));
  return { canal, total: destinatarios.length, enviados: destinatarios.length - falhas.length, falhas, destinatarios };
}

/** Envia um item pelo modelo do IA Talk para telefone ou grupo autorizado. */
async function enviarNoticiaModelo(empresaId, destino, noticia, chave, modeloCodigo = 'msg_iaservice_noticia') {
  const { token } = _credencial(empresaId);
  const variaveis = _variaveisNoticia(noticia, await _variaveisDoModelo(empresaId, modeloCodigo));
  const corpo = { desc_lote: `noticia-${noticia.id}`, mensagens: [{ id_mensagem: `noticia-${noticia.id}`, modelo: modeloCodigo, destino, variaveis }] };
  const r = await _chamar(token, '/lotes', { metodo: 'POST', chave, corpo });
  const item = r.itens?.[0];
  const mensagemId = item?.envios?.[0]?.id;
  if (item?.situacao === 'recusado') throw _erro(item.erro?.mensagem || 'IA Talk recusou o item.', { status: 422 });
  if (item?.situacao !== 'aceito' || !mensagemId) throw _erro('IA Talk não confirmou o resultado do item; confira antes de reenviar.');
  return { mensagemId, loteId: r.lote_id };
}

/** Situação atual de mensagens já aceitas (auditoria: quem recebeu). */
async function situacaoDasMensagens(empresaId, ids) {
  const { token } = _credencial(empresaId);
  const saida = {};
  for (const id of [...new Set(ids)].slice(0, 60)) {
    try {
      const m = await _chamar(token, `/mensagens/${encodeURIComponent(id)}`);
      const ultimo=Array.isArray(m.historico_estados)?[...m.historico_estados].reverse().find(x=>x.estado===m.estado && typeof x.detalhe==='string' && x.detalhe.trim()):null;
      saida[id] = { estado: m.estado, atualizadaEm: m.atualizada_em || null, detalhe: ultimo?.detalhe?.slice(0,1000) || null };
    } catch (err) {
      if (err.indisponivel || err.status === 401) throw err;
      saida[id] = { estado: 'indisponivel', erro: err.message };
    }
  }
  return saida;
}

async function detalheMensagem(empresaId, id) {
  const { token } = _credencial(empresaId);
  const mensagem = await _chamar(token, `/mensagens/${encodeURIComponent(id)}?incluir_conteudo=1`);
  return { id: mensagem.id, estado: mensagem.estado, destinatario: mensagem.para_mascarado || null, texto: typeof mensagem.texto === 'string' ? mensagem.texto : null };
}

/** Cancela uma mensagem da própria aplicação enquanto ela ainda estiver na fila. */
async function cancelarMensagem(empresaId,id) {
  const {token}=_credencial(empresaId);
  return _chamar(token,`/mensagens/${encodeURIComponent(id)}/cancelar`,{metodo:'POST'});
}

/** J2A Consultoria — setores elegíveis no IA Talk para a Jaade oferecer ao cliente (GET /v1/setores). */
async function listarSetoresJaade(empresaId) {
  try {
    const { token } = _credencial(empresaId);
    const { dados } = await _chamar(token, '/setores');
    return {
      sucesso: true,
      itens: Array.isArray(dados?.itens) ? dados.itens : [],
      reserva: Array.isArray(dados?.reserva) ? dados.reserva : [],
    };
  } catch (err) {
    return { sucesso: false, itens: [], reserva: [], erro: err.message };
  }
}

/** Telefone na auditoria (guardada sem prazo): só DDI, DDD, 1º dígito e os 4 finais. */
function mascarar(telefone) {
  const d = String(telefone || '').replace(/\D/g, '');
  if (d.length < 12) return '••••';
  return `+${d.slice(0, 2)} ${d.slice(2, 4)} ${d.slice(4, 5)}••••-${d.slice(-4)}`;
}

function criarTransporteJaade(escopo) {
  const {empresa,aplicacao,canal,conversa}=escopo;
  const identificador=v=>typeof v==='string' && /^[a-zA-Z0-9_-]{1,110}$/.test(v);
  if (!identificador(conversa)) throw new Error('Conversa inválida.');
  const url='/conversas/'+conversa;
  async function executar(destino,entrada,corpo) {
    const cfg=require('./jaade-talk-fila').configuracao(empresa);
    if (!cfg || cfg.aplicacao!==aplicacao || cfg.canal!==canal || entrada.empresa!==empresa ||
        (entrada.canal!=null && entrada.canal!==canal) || (entrada.conversa!=null && entrada.conversa!==conversa)) {
      return {sucesso:false,motivo:'escopo_indisponivel'};
    }
    const opcoes={conversa:true};
    if (corpo) {
      if (entrada.conversa!==conversa || entrada.canal!==canal ||
          typeof entrada.idempotencyKey!=='string' || !entrada.idempotencyKey.trim() ||
          !Number.isSafeInteger(entrada.responsavel_versao) || entrada.responsavel_versao<0) {
        return {sucesso:false,motivo:'pedido_incompleto'};
      }
      // A chave lógica do orquestrador contém ":" e pode exceder 128 caracteres.
      opcoes.chave=require('node:crypto').createHash('sha256')
        .update(JSON.stringify([empresa,aplicacao,canal,destino,entrada.idempotencyKey])).digest('hex');
      opcoes.metodo='POST';
      opcoes.corpo={...corpo,responsavel_versao:entrada.responsavel_versao};
    }
    try {
      const {token}=_credencial(empresa);
      const {status,dados}=await _chamar(token,destino,opcoes);
      if (!dados || !Object.keys(dados).length) return {sucesso:false,resultadoIncerto:!!corpo};
      return {...dados,status,sucesso:true};
    } catch (e) {
      const motivo=e.codigo==='idempotencia_conflito' ? e.codigo : e.detalhe?.motivo || e.codigo || 'indisponivel';
      return {sucesso:false,status:e.status,motivo,erro:motivo,
        resultadoIncerto:!!corpo && (e.indisponivel===true || e.status>=500 || e.status===408)};
    }
  }
  return {
    consultarConsultores:async entrada=>{
      const query=new URLSearchParams();
      if (entrada.setor) query.set('setor',entrada.setor);
      // Apenas o nome extraído pode sair da conversa, nunca o relato integral.
      const nome=entrada.nomeConsultor || String(entrada.nome||'').match(/\bconsultor(?:a)?\s+([\p{L} .'-]{2,70})[?!]?$/iu)?.[1];
      if (entrada.nome && !nome) return {sucesso:true,itens:[]};
      if (nome) query.set('nome',nome.trim());
      const r=await executar('/consultores?'+query,entrada);
      if (!r.sucesso || !Array.isArray(r.itens)) return {sucesso:false,itens:[]};
      return {sucesso:true,itens:r.itens.map(({id,nome,setores,disponibilidade})=>({id,nome,setores,disponibilidade}))};
    },
    transferirHumano:entrada=>executar(url+'/transferir',entrada,
      {setor:entrada.setor,consultor:entrada.consultor??null,motivo:entrada.motivo}),
    enviarResposta:entrada=>executar(url+'/mensagens',entrada,{texto:entrada.texto}),
    // 24/12: encerra a conversa depois do número do chamado (POST /v1/conversas/:id/encerrar).
    encerrarConversa:entrada=>executar(url+'/encerrar',entrada,{motivo:entrada.motivo}),
    consultarTransferencia:async id=>{
      if (!identificador(id)) return {sucesso:false};
      const r=await executar('/transferencias/'+id,{empresa});
      if (!r.sucesso || (r.transferencia||r).conversa!==conversa) return {sucesso:false};
      return r;
    }
  };
}

// Arquivo de até 100 MB (base64 ≈ 134 MB): prazo próprio, só para o download da mídia.
const TIMEOUT_MIDIA_MS = 180 * 1000;
/**
 * Baixa a mídia recebida pelo WhatsApp. Tenta o token de envio e o da Jaade; se os dois
 * falharem, a mensagem traz o motivo de cada um (ex.: 403 por falta do escopo mensagens:ler),
 * para a tela mostrar a causa real em vez do último erro só.
 */
// Extensão pelo tipo do arquivo. A imagem do WhatsApp chega sem nome ("imagem"): sem extensão o anexo
// no SoftExpert não abre com duplo clique (teste real 24/12, chamado 037579).
const EXTENSOES = {
  'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic',
  'application/pdf': 'pdf', 'text/plain': 'txt', 'text/csv': 'csv', 'application/zip': 'zip', 'application/x-zip-compressed': 'zip',
  'application/msword': 'doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt', 'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/wav': 'wav', 'video/mp4': 'mp4', 'video/3gpp': '3gp',
};

/**
 * Nome do arquivo com extensão. Já tem extensão → fica como está. Sem extensão → acrescenta data/hora
 * (o WhatsApp manda sempre o mesmo "imagem") e a extensão do tipo; tipo desconhecido → só a data/hora.
 */
function nomeComExtensao(nome, mime, agora = new Date()) {
  const base = String(nome || '').trim() || 'anexo';
  if (/\.[a-z0-9]{2,5}$/i.test(base)) return base;
  const tipo = String(mime || '').toLowerCase().split(';')[0].trim();
  const ext = EXTENSOES[tipo] || '';
  const p = n => String(n).padStart(2, '0');
  const carimbo = `${agora.getFullYear()}${p(agora.getMonth() + 1)}${p(agora.getDate())}-${p(agora.getHours())}${p(agora.getMinutes())}`;
  return `${base}-${carimbo}${ext ? '.' + ext : ''}`;
}

/**
 * Fim da abertura emergencial do consultor (24/12): o IA Talk encerra a sessão de chamado dele e, no
 * número compartilhado, devolve o número ao IA Command com o menu. Nunca lança (a abertura já terminou).
 */
async function encerrarSessaoConsultor(empresaId, { canal, consultor }) {
  try {
    if (!canal || !consultor) return { sucesso: false };
    const { token } = _credencial(empresaId);
    const { dados } = await _chamar(token, '/consultores/sessao/encerrar', { metodo: 'POST', corpo: { canal: String(canal), consultor: String(consultor) }, conversa: true });
    return { sucesso: true, ...(dados || {}) };
  } catch (err) {
    return { sucesso: false, erro: err?.message || String(err) };
  }
}

async function baixarMidia(empresaId, midiaId) {
  const v = parametros.valores(empresaId);
  const candidatos = [['envio', String(v['iatalk.envio.token'] || '').trim()], ['jaade', String(v['iatalk.jaade.token'] || '').trim()]]
    .filter(([, t]) => t).filter(([, t], i, a) => a.findIndex(([, x]) => x === t) === i);
  if (!candidatos.length) throw _erro('IA Talk sem token: cadastre em IA Gestão › Parâmetros por Empresa.', { configuracao: true });
  const falhas = [];
  let ultimo = null;
  for (const [rotulo, token] of candidatos) {
    try {
      const r = await _chamar(token, `/midias/${encodeURIComponent(midiaId)}`, { timeoutMs: TIMEOUT_MIDIA_MS });
      if (!r?.dados_base64) throw _erro('Mídia indisponível no IA Talk.', { status: 404 });
      return { id: r.id, nome: nomeComExtensao(r.nome, r.mime), mime: r.mime || 'application/octet-stream', conteudo: Buffer.from(r.dados_base64, 'base64') };
    } catch (err) {
      ultimo = err;
      falhas.push(`token ${rotulo}: ${err?.message || err}`);
    }
  }
  if (falhas.length < 2) throw ultimo;
  throw _erro(`Não foi possível baixar o arquivo do IA Talk (${falhas.join(' | ')}).`.slice(0, 1000),
    { status: ultimo?.status, codigo: ultimo?.codigo || null, indisponivel: !!ultimo?.indisponivel });
}

/**
 * Tela "Conferir IA Talk": cada token consegue ler o arquivo recebido (GET /midias/:id)?
 * Pede uma mídia que não existe: 404 = leitura permitida; 403 = falta o escopo mensagens:ler.
 * Nunca baixa arquivo de verdade.
 */
async function conferirLeituraMidia(empresaId) {
  const v = parametros.valores(empresaId);
  const itens = [];
  for (const [rotulo, chave] of [['envio', 'iatalk.envio.token'], ['jaade', 'iatalk.jaade.token']]) {
    const token = String(v[chave] || '').trim();
    if (!token) { itens.push({ token: rotulo, situacao: 'sem_token' }); continue; }
    try {
      await _chamar(token, '/midias/conferencia-iaservice', { timeoutMs: TIMEOUT_MS });
      itens.push({ token: rotulo, situacao: 'ok' });
    } catch (err) {
      itens.push({ token: rotulo, situacao: err.status === 404 ? 'ok' : err.status === 403 ? 'sem_escopo' : 'erro', detalhe: err.status === 404 ? undefined : String(err.message || '').slice(0, 300) });
    }
  }
  const algum = itens.some(i => i.situacao === 'ok');
  return { itens, ok: algum,
    aviso: algum ? null : 'Nenhum token consegue ler os arquivos recebidos pelo WhatsApp (GET /midias). Dê o escopo "mensagens:ler" à aplicação do IA Talk; sem ele o chamado abre sem o anexo.' };
}

module.exports = { conferirLeituraMidia, criarTransporteJaade, listarCanais, listarSetoresJaade, listarModelosNoticias, listarListasDestinatarios, enviarListaNoticias, enviarParaPessoas, enviarNoticiaModelo, situacaoDasMensagens, detalheMensagem, cancelarMensagem, mascarar, baixarMidia, nomeComExtensao, encerrarSessaoConsultor };
