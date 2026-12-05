'use strict';

// Mensageria — lotes da API v1 (POST/GET /v1/lotes) — J2A Consultoria.
// Contrato: docs/contratos.md §17 e docs/openapi-v1.yaml.
//
// O sistema de origem decide conteúdo, destinatários e motivo; o IA Talk só valida, monta
// (modelo), enfileira e registra. Nenhum dado do sistema de origem é consultado e a
// id_mensagem (coluna referencia_externa) é só correlação (nunca interpretada).
//
// Fluxo de um POST:
//  1. estrutura e Idempotency-Key (erro aqui = pedido inteiro recusado, 400);
//  2. repetição idêntica dentro de 24 h devolve a mesma resposta, sem baixar arquivos de novo;
//  3. cada item é preparado fora da transação (modelo, destino, arquivos baixados/conferidos);
//  4. uma transação grava o lote; cada item aceito usa um SAVEPOINT: se ele falhar
//     (regra do canal, fila cheia), só ele vira "recusado" e os arquivos dele são descartados;
//  5. nenhum item aceito → 422 e nada fica gravado (pode corrigir e repetir com a mesma chave).
// Cada envio é uma mensagem comum da fila (outbox): mesmas regras de estado, ritmo e
// "desconhecida nunca é reenviada sozinha".

const { erro, repetirDe } = require('../erros');
const { novoId, agora } = require('../ids');
const idempotencia = require('../lib/idempotencia');
const modelos = require('../lib/modelos-mensagem');
const midia = require('../lib/midia');
const armazem = require('../midias/armazem');
const telefone = require('../seguranca/telefone');
const repo = require('../mensagens/repositorio');
const { aceitarEnvio, TEXTO_MAXIMO, LEGENDA_MAXIMA } = require('../mensagens/servico');
const gruposCorporativos = require('../grupos-corporativos');

// Limites da primeira entrega (validados só com o provedor simulado; ver contratos §17.7).
const LIMITES = Object.freeze({
  itens: 50,               // itens por lote
  envios: 150,             // partes (mensagens) por lote
  arquivosPorItem: 5,
  urlsPorLote: 10,         // arquivos por url baixados antes de aceitar o lote
  downloadsSimultaneos: 3,
  filaPorCanal: 500,       // mensagens esperando no canal (aceita/aguardando)
  referencia: 128,
});
const PENDENTES = new Set(['aceita', 'aguardando', 'encaminhada']);
const COM_PROVA = new Set(['enviada', 'entregue', 'lida']);

const campos = (mapa) => erro('requisicao_invalida', 'Confira os campos destacados.', { campos: mapa });
const temValor = (v) => v !== undefined && v !== null;
// Erro de um item no formato da API v1: com "repetir" (o que o sistema de origem deve fazer, contratos §17.8).
const corpoDoErro = (e) => ({ codigo: e.codigo, mensagem: e.message, ...(e.campos ? { campos: e.campos } : {}), repetir: repetirDe(e.codigo) });

// Erro da biblioteca de mídia (G4) no formato do contrato (mesma regra de rotas/v1.js).
function erroDaMidia(e, rotulo) {
  if (e?.name !== 'ErroMidia') return e;
  if (e.codigo === 'arquivo_invalido') return campos({ [rotulo]: e.message });
  return erro(e.codigo, `${rotulo}: ${e.message}`, { status: e.codigo === 'arquivo_grande' ? 413 : 422 });
}

/** Valida o envelope do pedido; erro aqui recusa o lote inteiro (400). */
function validarEstrutura(corpo) {
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) throw campos({ mensagens: 'Envie um objeto com a lista "mensagens".' });
  const extras = Object.keys(corpo).filter(k => !['mensagens', 'desc_lote'].includes(k));
  if (extras.length) throw campos({ [extras[0]]: 'Campo não existe no contrato do lote.' });
  const itens = corpo.mensagens;
  if (!Array.isArray(itens) || !itens.length || itens.length > LIMITES.itens) throw campos({ mensagens: `Envie de 1 a ${LIMITES.itens} mensagens.` });
  const urls = itens.reduce((n, it) => n + (Array.isArray(it?.arquivos) ? it.arquivos.filter(a => temValor(a?.url)).length : 0), 0);
  if (urls > LIMITES.urlsPorLote) throw campos({ mensagens: `Use no máximo ${LIMITES.urlsPorLote} arquivos por url em um lote; envie os demais em outro lote ou em base64.` });
  const ref = corpo.desc_lote ?? null;
  if (ref !== null && (typeof ref !== 'string' || !ref.trim() || ref.length > LIMITES.referencia)) {
    throw campos({ desc_lote: `Use texto de 1 a ${LIMITES.referencia} caracteres.` });
  }
  return { itens, referenciaLote: ref };
}

// Canal que quem envia pode usar. Token geral: canal autorizado na aplicação (mesma regra de
// exigirCanal em rotas/v1.js). Token de modelo: o canal do próprio modelo, se ainda for da empresa.
// Credencial de modelo: token do modelo ou o teste pela tela da Prévia (sessão; mesmas regras do token do modelo).
const porModelo = (app) => !!(app.modeloTokenId || app.testeUsuarioId);

function canalDaAplicacao(db, app, canalId) {
  const daEmpresa = '(c.empresa_dona_id = @empresa OR EXISTS (SELECT 1 FROM canal_empresas ce WHERE ce.canal_id = c.id AND ce.empresa_id = @empresa))';
  const p = { canal: String(canalId || ''), empresa: app.empresaId, app: app.aplicacaoId };
  const c = porModelo(app)
    ? db.prepare(`SELECT c.* FROM canais c WHERE c.id = @canal AND ${daEmpresa}`).get(p)
    : db.prepare(`SELECT c.* FROM aplicacao_canais ac JOIN canais c ON c.id = ac.canal_id WHERE ac.aplicacao_id = @app AND ac.canal_id = @canal AND ${daEmpresa}`).get(p);
  if (!c) throw erro('canal_nao_autorizado', 'Este canal não está autorizado para a aplicação.');
  if (c.tipo_numero === 'individual') throw erro('canal_nao_autorizado', 'Números individuais não podem ser usados por aplicações integradas. Use um número institucional.');
  return c;
}

// Credencial que a autorização do grupo confere (§17.4): token do modelo → o modelo; token geral → a aplicação.
const credencialDe = (app) => (porModelo(app) ? { modeloId: app.modeloId } : { aplicacaoId: app.aplicacaoId });

// Destino do item: telefone (DDI+DDD) ou grupo corporativo autorizado para esta credencial neste canal.
function resolverDestino(db, app, destino, canal) {
  if (!destino || typeof destino !== 'object' || Array.isArray(destino)) throw campos({ destino: 'Informe o destino: { "tipo": "telefone", "numero": … } ou { "tipo": "grupo", "codigo": … }.' });
  if (destino.tipo === 'telefone') {
    const extras = Object.keys(destino).filter(k => !['tipo', 'numero'].includes(k));
    if (extras.length) throw campos({ [`destino.${extras[0]}`]: 'Campo não existe no destino por telefone.' });
    if (!telefone.valido(destino.numero)) throw campos({ 'destino.numero': 'Informe o número com DDI e DDD (ex.: +5565999990000).' });
    return { tipo: 'telefone', valor: telefone.normalizar(destino.numero), conversaId: null };
  }
  if (destino.tipo === 'grupo') {
    const extras = Object.keys(destino).filter(k => !['tipo', 'codigo', 'id'].includes(k));
    if (extras.length) throw campos({ [`destino.${extras[0]}`]: 'Campo não existe no destino de grupo.' });
    const chaves = ['codigo', 'id'].filter(k => temValor(destino[k]) && destino[k] !== '');
    if (chaves.length !== 1 || typeof destino[chaves[0]] !== 'string') throw campos({ destino: 'Informe exatamente um entre "codigo" e "id" do grupo.' });
    const cw = db.prepare(`SELECT * FROM conversas_whatsapp WHERE empresa_id = ? AND tipo = 'grupo' AND importacao = 'corporativa'
        AND ${chaves[0] === 'codigo' ? 'codigo_integracao' : 'id'} = ?`).get(app.empresaId, destino[chaves[0]]);
    if (!cw) throw erro('nao_encontrado', 'Grupo não encontrado.', { campos: { [`destino.${chaves[0]}`]: 'Grupo não encontrado nesta empresa.' } });
    if (!gruposCorporativos.grupoLiberadoParaApi(db, { empresaId: app.empresaId, conversaId: cw.id, canalId: canal.id, ...credencialDe(app) })) {
      throw erro('sem_permissao', `Este grupo não pode receber pela API por este canal: confira se ele está liberado para a API e ativo, se o número participa dele e se ${porModelo(app) ? 'o modelo' : 'a aplicação'} está autorizado(a) no grupo.`,
        { campos: { [`destino.${chaves[0]}`]: porModelo(app) ? 'Modelo não autorizado neste grupo.' : 'Aplicação não autorizada neste grupo.' } });
    }
    return { tipo: 'grupo', valor: cw.grupo_ref, conversaId: cw.id };
  }
  throw campos({ 'destino.tipo': 'Use "telefone" ou "grupo".' });
}

// Lê os arquivos do item: exatamente um entre base64 e url; tipo pelo conteúdo real.
async function lerArquivos(lista, baixar) {
  if (lista === undefined || lista === null) return [];
  if (!Array.isArray(lista) || lista.length > LIMITES.arquivosPorItem) throw campos({ arquivos: `Envie uma lista com até ${LIMITES.arquivosPorItem} arquivos.` });
  const lidos = [];
  for (const [i, a] of lista.entries()) {
    const rotulo = `arquivos[${i}]`;
    if (!a || typeof a !== 'object' || Array.isArray(a)) throw campos({ [rotulo]: 'Use { "nome"?, "base64" } ou { "nome"?, "url" }.' });
    if (temValor(a.midia_id)) throw erro('recurso_nao_suportado', `${rotulo}: midia_id ainda não é aceito; envie base64 ou url.`);
    const extras = Object.keys(a).filter(k => !['nome', 'base64', 'url'].includes(k));
    if (extras.length) throw campos({ [`${rotulo}.${extras[0]}`]: 'Campo não existe no arquivo.' });
    const fontes = ['base64', 'url'].filter(k => temValor(a[k]) && a[k] !== '');
    if (fontes.length !== 1) throw campos({ [rotulo]: 'Informe exatamente um entre base64 e url.' });
    if (temValor(a.nome) && typeof a.nome !== 'string') throw campos({ [`${rotulo}.nome`]: 'Use texto.' });
    let r;
    try {
      r = fontes[0] === 'base64'
        ? { dados: midia.decodificarBase64Estrito(String(a.base64), armazem.MAX_BYTES), nome: null }
        : await baixar(String(a.url));
    } catch (e) { throw erroDaMidia(e, rotulo); }
    let real;
    try { real = armazem.conferirArquivo(r.dados); } catch (e) { throw erro(e.codigo, `${rotulo}: ${e.message}`, { status: e.status }); }
    if (real.tipo === 'video') throw erro('tipo_nao_suportado', `${rotulo}: vídeo ainda não é enviado pelo IA Talk.`, { status: 422 });
    lidos.push({ dados: r.dados, nome: armazem.nomeSeguro(a.nome || r.nome), mime: real.mime, tipo: real.tipo });
  }
  return lidos;
}

/**
 * Partes do item, na ordem de envio (contratos §17.5): o texto vira legenda do primeiro anexo
 * quando cabe (até 1024) e o anexo não é áudio (o WhatsApp não mostra legenda em áudio);
 * senão o texto sai antes, sozinho, e os anexos seguem sem legenda.
 * @returns {Array<{tipo:string, texto:string|null, arquivo:object|null}>}
 */
function planejarPartes(texto, arquivos) {
  if (!arquivos.length) return [{ tipo: 'texto', texto, arquivo: null }];
  const legendaCabe = texto && texto.length <= LEGENDA_MAXIMA && arquivos[0].tipo !== 'audio';
  const partes = texto && !legendaCabe ? [{ tipo: 'texto', texto, arquivo: null }] : [];
  arquivos.forEach((a, i) => partes.push({ tipo: a.tipo, texto: i === 0 && legendaCabe ? texto : null, arquivo: a }));
  return partes;
}

// Prepara um item sem gravar nada. Devolve { erro } ou { plano }.
async function prepararItem(db, app, item, baixar) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw campos({ item: 'Cada mensagem deve ser um objeto.' });
  const permitidos = ['id_mensagem', 'modelo', 'variaveis', 'texto', 'canal', 'destino', 'arquivos'];
  const extras = Object.keys(item).filter(k => !permitidos.includes(k));
  if (extras.length) throw campos({ [extras[0]]: 'Campo não existe no contrato da mensagem.' });
  const temModelo = temValor(item.modelo);
  const temTexto = temValor(item.texto);
  if (temModelo && temTexto) throw campos({ modelo: 'Informe modelo OU texto, não os dois.' });
  if (!temModelo && temValor(item.variaveis)) throw campos({ variaveis: 'variaveis só vale com modelo.' });

  let canal; let texto = null; let modelo = null;
  // Token de modelo (§17.1): só o próprio modelo; texto livre e outros modelos ficam de fora.
  if (porModelo(app) && (!temModelo || String(item.modelo) !== app.modeloCodigo)) {
    throw erro('token_nao_autorizado', `${app.testeUsuarioId ? 'O teste da tela' : 'Este token'} só envia o modelo ${app.modeloCodigo}.`, { campos: { modelo: `Use "${app.modeloCodigo}".` } });
  }
  if (temModelo) {
    if (temValor(item.canal)) throw campos({ canal: 'Com modelo, o canal é o do modelo: não informe canal.' });
    const md = db.prepare('SELECT * FROM modelos_mensagem WHERE empresa_id = ? AND codigo = ?').get(app.empresaId, String(item.modelo));
    if (!md || md.situacao !== 'ativo') throw erro('nao_encontrado', 'Modelo não encontrado ou inativo.', { campos: { modelo: 'Confira o código do modelo.' } });
    canal = canalDaAplicacao(db, app, md.canal_id);
    texto = modelos.montar({ texto: md.texto, variaveis: JSON.parse(md.variaveis) }, item.variaveis ?? {});
    modelo = { id: md.id, codigo: md.codigo, versao: md.versao };
  } else {
    if (!temValor(item.canal)) throw campos({ canal: 'Informe o canal (ou use um modelo).' });
    canal = canalDaAplicacao(db, app, item.canal);
    if (temTexto) {
      if (typeof item.texto !== 'string') throw campos({ texto: 'Use texto.' });
      texto = item.texto.replace(/\r\n?/g, '\n').trim() || null;
      if (texto && texto.length > TEXTO_MAXIMO) throw campos({ texto: `Use no máximo ${TEXTO_MAXIMO} caracteres.` });
    }
  }
  const destino = resolverDestino(db, app, item.destino, canal);
  const arquivos = await lerArquivos(item.arquivos, baixar);
  if (!texto && !arquivos.length) throw campos({ texto: 'Envie um texto, um modelo ou pelo menos um arquivo.' });
  return { canal, destino, modelo, texto, arquivos, partes: planejarPartes(texto, arquivos) };
}

// Fila de downloads com no máximo N ao mesmo tempo (proteção do servidor e da origem).
function criarBaixador(limite = LIMITES.downloadsSimultaneos) {
  let ativos = 0;
  const espera = [];
  const proximo = () => { if (ativos < limite && espera.length) { ativos += 1; espera.shift()(); } };
  return (url) => new Promise((ok, falha) => {
    espera.push(() => midia.baixarUrlSegura(url, { limiteBytes: armazem.MAX_BYTES }).then(ok, falha).finally(() => { ativos -= 1; proximo(); }));
    proximo();
  });
}

// Item recusado (o erro gravado já tem "repetir"): igual na resposta inicial e na consulta.
const resumoItemRecusado = (it) => {
  const e = JSON.parse(it.erro);
  return { indice: it.indice, id_mensagem: it.referencia_externa, situacao: 'recusado', mensagem: `Recusado: ${e.mensagem}`, erro: e };
};
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

/** Resumo do lote para listas (GET /v1/lotes?desc_lote=). */
function resumoDoLote(l) {
  return { lote_id: l.id, desc_lote: l.referencia_lote, criado_em: l.criado_em,
    resumo: { itens: l.itens_total, aceitos: l.itens_aceitos, recusados: l.itens_recusados } };
}

/** Resposta inicial (202) a partir do banco: igual na primeira vez e na repetição idempotente. */
function respostaInicial(db, loteId) {
  const lote = db.prepare('SELECT * FROM lotes WHERE id = ?').get(loteId);
  const itens = db.prepare('SELECT * FROM lote_itens WHERE lote_id = ? ORDER BY indice').all(loteId);
  const envios = db.prepare('SELECT m.id, m.parte, m.tipo, m.lote_item_id FROM mensagens m JOIN lote_itens i ON i.id = m.lote_item_id WHERE i.lote_id = ? ORDER BY m.parte').all(loteId);
  return {
    ok: true,
    ...resumoDoLote(lote),
    itens: itens.map(it => (it.situacao === 'recusado' ? resumoItemRecusado(it) : {
      indice: it.indice, id_mensagem: it.referencia_externa, situacao: 'aceito', item_id: it.id,
      mensagem: `Aceito para envio: ${plural(it.partes, 'envio na fila', 'envios na fila')}.`,
      envios: envios.filter(e => e.lote_item_id === it.id).map(e => ({ id: e.id, parte: e.parte, tipo: e.tipo, estado: 'aceita' })),
    })),
    aviso: 'Aceito para envio. Isto não confirma a entrega: acompanhe em GET /v1/lotes/{lote_id}.',
    erro: null,
  };
}

/**
 * Erro do POST /v1/lotes na mesma estrutura do aceite (contratos §17.5): o sistema de origem lê um formato só
 * e decide por "ok". Lote recusado traz os itens (vindos de erro.detalhe.itens); erro do pedido inteiro
 * (token, JSON, chave, limite) vem com itens vazio e resumo zerado.
 * @param {{codigo:string, mensagem:string, campos?:object, detalhe?:object, repetir?:string}} e corpo do erro (corpoErro)
 * @param {object} [pedido] corpo recebido, só para devolver o desc_lote quando o erro não o traz
 */
function respostaDeErro(e, pedido) {
  const itens = Array.isArray(e.detalhe?.itens) ? e.detalhe.itens : [];
  const { detalhe, ...semItens } = e;
  const desc = detalhe?.desc_lote ?? pedido?.desc_lote;
  // Uma mensagem só (caso do SoftExpert): o motivo dela sobe para o "erro" principal, e o sistema de origem
  // lê sempre erro.codigo/mensagem/campos. Com várias, fica "lote_recusado" e cada motivo no seu item.
  const principal = itens.length === 1 && itens[0].erro ? itens[0].erro : (Array.isArray(detalhe?.itens) ? semItens : e);
  return {
    ok: false, lote_id: null,
    desc_lote: typeof desc === 'string' && desc.length <= LIMITES.referencia ? desc : null,
    criado_em: null,
    resumo: { itens: itens.length, aceitos: 0, recusados: itens.length },
    itens,
    aviso: 'Nenhuma mensagem foi aceita neste pedido: nada foi enviado.',
    erro: principal,
  };
}

// Só o POST /v1/lotes usa a estrutura única; as outras rotas da API v1 seguem com { erro }.
const ehEnvioDeLote = (req) => req.method === 'POST' && /\/v1\/lotes\/?$/.test(String(req.originalUrl || '').split('?')[0]);
/** Para middlewareErros e limites: troca { erro } pela estrutura do lote quando o pedido é POST /v1/lotes. */
const formatarErroDoLote = (req, corpo) => (ehEnvioDeLote(req) ? respostaDeErro(corpo.erro, req.body) : corpo);

/**
 * Recebe um lote da API v1. Lança ErroTalk para erro do pedido inteiro.
 * @param {object} db
 * @param {{aplicacaoId:string|null, modeloTokenId?:string, modeloCodigo?:string, empresaId:string, quem:string}} app
 *   identidade do token: geral da aplicação ou de um modelo (a empresa vem daqui, nunca do corpo)
 * @param {{corpo:object, chave:string}} pedido
 * @returns {Promise<{status:number, corpo:object, repetido:boolean}>}
 */
async function receberLote(db, app, { corpo, chave }, { baixar = criarBaixador() } = {}) {
  const { itens, referenciaLote } = validarEstrutura(corpo);
  const impressao = idempotencia.impressaoDoPedido(corpo);
  // A chave vale por quem envia (cada token tem as suas).
  const buscarChave = () => db.prepare('SELECT id, impressao, criado_em FROM lotes WHERE COALESCE(aplicacao_id, modelo_token_id) = ? AND chave = ?').get(app.quem, chave);
  const anterior = buscarChave();
  const veredito = idempotencia.avaliar({ registro: anterior, impressao });
  if (veredito === 'conflito') throw erro('idempotencia_conflito', 'Esta Idempotency-Key já foi usada com outro conteúdo.');
  if (veredito === 'repetido') return { status: 202, corpo: respostaInicial(db, anterior.id), repetido: true };

  // Preparação fora da transação (inclui baixar arquivos): erro de um item não para os outros.
  const preparados = await Promise.all(itens.map(async (item, indice) => {
    const referencia = item && typeof item === 'object' ? item.id_mensagem ?? null : null;
    try {
      if (referencia !== null && (typeof referencia !== 'string' || !referencia || referencia.length > LIMITES.referencia)) {
        throw campos({ id_mensagem: `Use texto de 1 a ${LIMITES.referencia} caracteres.` });
      }
      return { indice, referencia, plano: await prepararItem(db, app, item, baixar) };
    } catch (e) {
      if (e?.name !== 'ErroTalk') throw e;
      return { indice, referencia: typeof referencia === 'string' ? referencia.slice(0, LIMITES.referencia) : null, erro: e };
    }
  }));
  const totalPartes = preparados.reduce((n, p) => n + (p.plano?.partes.length || 0), 0);
  if (totalPartes > LIMITES.envios) throw campos({ mensagens: `O lote gera ${totalPartes} envios; o máximo é ${LIMITES.envios}. Divida em lotes menores.` });

  const guardadasNoLote = [];
  const loteId = novoId('lote');
  const em = agora();
  const SEM_ACEITOS = Symbol('sem_aceitos');
  const errosPorIndice = new Map(); // preenchido na preparação e na gravação; sobrevive ao rollback
  const gravar = db.transaction(() => {
    const atual = buscarChave(); // outra requisição com a mesma chave pode ter gravado no meio
    const v = idempotencia.avaliar({ registro: atual, impressao });
    if (v === 'conflito') throw erro('idempotencia_conflito', 'Esta Idempotency-Key já foi usada com outro conteúdo.');
    if (v === 'repetido') return { repetidoDe: atual.id };
    if (atual) db.prepare('UPDATE lotes SET chave = NULL WHERE id = ?').run(atual.id); // venceu (24 h): libera a chave, o lote fica
    db.prepare(`INSERT INTO lotes (id, empresa_id, aplicacao_id, modelo_token_id, teste_usuario_id, chave, impressao, referencia_lote, itens_total, itens_aceitos, itens_recusados, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`).run(loteId, app.empresaId, app.aplicacaoId || null, app.modeloTokenId || null, app.testeUsuarioId || null, chave, impressao, referenciaLote, itens.length, em);
    const inserirItem = db.prepare(`INSERT INTO lote_itens (id, lote_id, empresa_id, indice, referencia_externa, situacao, erro, canal_id, destino_tipo, destino,
        conversa_whatsapp_id, modelo_id, modelo_codigo, modelo_versao, conteudo, arquivos, partes, criado_em)
      VALUES (@id, @lote, @empresa, @indice, @ref, @situacao, @erro, @canal, @dtipo, @destino, @conversa, @modelo, @mcodigo, @mversao, @conteudo, @arquivos, @partes, @em)`);
    const recusar = (p, e) => {
      errosPorIndice.set(p.indice, corpoDoErro(e));
      inserirItem.run({ id: novoId('lote_item'), lote: loteId, empresa: app.empresaId, indice: p.indice, ref: p.referencia, situacao: 'recusado',
        erro: JSON.stringify(corpoDoErro(e)), canal: null, dtipo: null, destino: null, conversa: null, modelo: null, mcodigo: null, mversao: null,
        conteudo: null, arquivos: '[]', partes: 0, em });
    };
    let aceitos = 0;
    for (const p of preparados) {
      if (p.erro) { recusar(p, p.erro); continue; }
      const guardadas = [];
      try {
        db.transaction(() => { // SAVEPOINT do item
          const { canal, destino, modelo, texto, partes } = p.plano;
          const naFila = repo.contarFila(db, canal.id);
          if (naFila + partes.length > LIMITES.filaPorCanal) {
            throw erro('fila_cheia', `O canal já tem ${naFila} mensagens esperando. Tente de novo mais tarde.`, { status: 429 });
          }
          const itemId = novoId('lote_item');
          for (const parte of partes) {
            if (parte.arquivo) {
              parte.midia = armazem.guardar(db, { empresaId: app.empresaId, canalId: canal.id, direcao: 'saida', nome: parte.arquivo.nome, dados: parte.arquivo.dados });
              guardadas.push(parte.midia);
            }
          }
          inserirItem.run({ id: itemId, lote: loteId, empresa: app.empresaId, indice: p.indice, ref: p.referencia, situacao: 'aceito', erro: null,
            canal: canal.id, dtipo: destino.tipo, destino: destino.valor, conversa: destino.conversaId, modelo: modelo?.id || null,
            mcodigo: modelo?.codigo || null, mversao: modelo?.versao || null, conteudo: texto,
            arquivos: JSON.stringify(partes.filter(x => x.midia).map(x => ({ midia_id: x.midia.id, nome: x.midia.nome, mime: x.midia.mime, tamanho: x.midia.tamanho }))),
            partes: partes.length, em });
          partes.forEach((parte, i) => aceitarEnvio(db, {
            empresaId: app.empresaId, canalId: canal.id, para: destino.valor, grupoRef: destino.tipo === 'grupo' ? destino.valor : null,
            tipo: parte.tipo, texto: parte.texto, midiaId: parte.midia?.id || null, origem: 'api', aplicacaoId: app.aplicacaoId,
            correlacaoId: p.referencia, metadados: { lote_id: loteId }, loteItemId: itemId, parte: i + 1,
          }));
        })();
        guardadasNoLote.push(...guardadas);
        aceitos += 1;
      } catch (e) {
        guardadas.forEach(g => armazem.descartar(g)); // o savepoint voltou: os arquivos do item também
        if (e?.name !== 'ErroTalk') throw e;
        recusar(p, e);
      }
    }
    if (!aceitos) throw SEM_ACEITOS;
    db.prepare('UPDATE lotes SET itens_aceitos = ?, itens_recusados = ? WHERE id = ?').run(aceitos, itens.length - aceitos, loteId);
    return { loteId };
  });

  let r;
  try {
    r = gravar();
  } catch (e) {
    guardadasNoLote.forEach(g => armazem.descartar(g)); // a transação voltou: nada do lote fica
    if (e !== SEM_ACEITOS) throw e;
    // "repetir" do lote: o mesmo dos itens quando todos concordam (ex.: canal parado = tentar_depois); senão corrigir.
    const repeticoes = new Set([...errosPorIndice.values()].map(x => x.repetir));
    const recusado = erro('lote_recusado', 'Nenhuma mensagem do lote foi aceita. Corrija os itens e envie de novo (a mesma Idempotency-Key pode ser usada).', {
      status: 422,
      detalhe: { desc_lote: referenciaLote, itens: preparados.map(p => ({ indice: p.indice, id_mensagem: p.referencia, situacao: 'recusado',
        mensagem: `Recusado: ${errosPorIndice.get(p.indice).mensagem}`, erro: errosPorIndice.get(p.indice) })) },
    });
    recusado.repetir = repeticoes.size === 1 ? [...repeticoes][0] : 'corrigir';
    throw recusado;
  }
  if (r.repetidoDe) return { status: 202, corpo: respostaInicial(db, r.repetidoDe), repetido: true };
  return { status: 202, corpo: respostaInicial(db, r.loteId), repetido: false };
}

// ── Consulta ────────────────────────────────────────────────────────────────

/**
 * Resultado do item a partir dos estados comprovados de cada envio (contratos §17.6).
 * Nunca diz "enviado" sem prova do WhatsApp.
 */
function resultadoDoItem(item, envios) {
  if (item.situacao === 'recusado') return 'recusado';
  if (!envios.length) return item.limpo_em ? 'removido' : 'em_andamento';
  if (envios.some(e => PENDENTES.has(e.estado))) return 'em_andamento';
  if (envios.some(e => e.estado === 'desconhecida')) return 'incerto';
  const comProva = envios.filter(e => COM_PROVA.has(e.estado)).length;
  if (!comProva && envios.every(e => e.estado === 'cancelada')) return 'cancelado';
  if (comProva === item.partes && comProva === envios.length) return 'enviado';
  return comProva ? 'parcial' : 'falhou';
}

// Texto do resultado do item para quem lê a resposta (sistema de origem ou analista).
const MENSAGEM_RESULTADO = Object.freeze({
  em_andamento: 'Na fila ou sendo enviada.',
  enviado: 'Enviada: o WhatsApp confirmou a saída de todas as partes.',
  parcial: 'Parte saiu e parte não: veja o estado de cada envio.',
  falhou: 'Não enviada: veja o motivo em cada envio.',
  cancelado: 'Envio cancelado antes de ser encaminhado ao WhatsApp.',
  incerto: 'Sem confirmação do WhatsApp: confira com o destinatário antes de enviar de novo.',
  removido: 'Os envios deste item foram apagados pela limpeza manual.',
});

function destinoPublico(db, it) {
  if (it.destino_tipo === 'telefone') return { tipo: 'telefone', numero_mascarado: telefone.mascarar(it.destino) };
  if (it.destino_tipo === 'grupo') {
    const cw = it.conversa_whatsapp_id ? db.prepare('SELECT id, nome, codigo_integracao FROM conversas_whatsapp WHERE id = ?').get(it.conversa_whatsapp_id) : null;
    return { tipo: 'grupo', id: cw?.id || null, codigo: cw?.codigo_integracao || null, nome: cw?.nome || null };
  }
  return null;
}

/**
 * Lote com o estado de cada item e de cada envio.
 * @param {{comConteudo?:boolean}} opcoes comConteudo só na tela (rotina talk-envios-api); a API v1 não devolve o texto
 */
function detalheDoLote(db, lote, { comConteudo = false } = {}) {
  const itens = db.prepare('SELECT * FROM lote_itens WHERE lote_id = ? ORDER BY indice').all(lote.id);
  const envios = db.prepare(`SELECT m.* FROM mensagens m JOIN lote_itens i ON i.id = m.lote_item_id WHERE i.lote_id = ? ORDER BY m.parte`).all(lote.id);
  const porSituacao = {};
  const saida = itens.map(it => {
    const deles = envios.filter(e => e.lote_item_id === it.id);
    const resultado = resultadoDoItem(it, deles);
    porSituacao[resultado] = (porSituacao[resultado] || 0) + 1;
    if (it.situacao === 'recusado') return { ...resumoItemRecusado(it), resultado };
    return {
      indice: it.indice, id_mensagem: it.referencia_externa, situacao: 'aceito', item_id: it.id, resultado, mensagem: MENSAGEM_RESULTADO[resultado],
      canal: it.canal_id, destino: destinoPublico(db, it), modelo: it.modelo_codigo ? { codigo: it.modelo_codigo, versao: it.modelo_versao } : null,
      partes: it.partes, removido_em: it.limpo_em,
      ...(comConteudo ? { conteudo: it.conteudo, arquivos: JSON.parse(it.arquivos || '[]') } : {}),
      envios: deles.map(e => ({ id: e.id, parte: e.parte, tipo: e.tipo, estado: e.estado, atualizada_em: e.atualizada_em,
        ultimo_erro: e.ultimo_erro, historico_estados: repo.historico(db, e.id) })),
    };
  });
  return {
    id: lote.id, desc_lote: lote.referencia_lote, criado_em: lote.criado_em,
    resumo: { itens: lote.itens_total, aceitos: lote.itens_aceitos, recusados: lote.itens_recusados, por_resultado: porSituacao },
    itens: saida,
  };
}

module.exports = { LIMITES, receberLote, detalheDoLote, resumoDoLote, resultadoDoItem, planejarPartes, criarBaixador, respostaDeErro, formatarErroDoLote };
