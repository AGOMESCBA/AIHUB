'use strict';

// API oficial v1 (C3) para os sistemas integrados. Contrato: docs/openapi-v1.yaml e
// docs/contratos.md §6. Token de aplicação (Bearer), escopos e canais autorizados
// por aplicação; Idempotency-Key obrigatório no envio (24 h, biblioteca G8).
// "aceita" (202) NÃO é entrega: o estado real vem de GET /mensagens/:id.

const express = require('express');
const rateLimit = require('express-rate-limit');
const { erro, middlewareErros } = require('../erros');
const { agora } = require('../ids');
const tokensAplicacao = require('../acesso/tokens-aplicacao');
const tokensModelo = require('../acesso/tokens-modelo');
const leitura = require('../acesso/leitura-aplicacoes');
const idempotencia = require('../lib/idempotencia');
const repo = require('../mensagens/repositorio');
const { aceitarEnvio } = require('../mensagens/servico');
const { CAPACIDADES_WWEB } = require('../provedores/wweb');
const midia = require('../lib/midia');
const armazem = require('../midias/armazem');
const { lerPaginacao, montarPagina } = require('../paginacao');
const repoAtd = require('../atendimento/repositorio');
const transferenciasAtd = require('../atendimento/transferencias-automacao'); // Jaade F06.2 (indicadores)
const telefone = require('../seguranca/telefone');
const lotes = require('../mensageria/lotes');
const listasDestinatarios = require('../mensageria/listas-destinatarios');
const { Contexto } = require('../repositorios/base');

const LIMITE_POR_MINUTO = 120; // padrão; em produção vem de Central de APIs › Acessos (servidor.js)
// Sem "webhook" até a C4 entregar os avisos: hoje o estado se acompanha por GET /mensagens/:id.
const AVISO_ACEITA = 'Aceita para envio. Isto não confirma a entrega: acompanhe o estado em GET /mensagens/{id}.';

// O que o canal envia HOJE pelo Talk (arquivos chegam na próxima etapa): o integrador
// consulta isto e não recebe 422 de surpresa.
// Envio real (§10): imagem, documento e áudio; vídeo fica para depois.
const CAPACIDADES_ENVIO = Object.freeze({ ...CAPACIDADES_WWEB, video: false });
const STATUS_MIDIA = { arquivo_grande: 413, tipo_nao_suportado: 422 };

// Erro da biblioteca de mídia (G4) no formato do contrato.
function erroDaMidia(e) {
  if (e?.name !== 'ErroMidia') return e;
  if (e.codigo === 'arquivo_invalido') return erro('requisicao_invalida', 'Confira os campos destacados.', { campos: { arquivo: e.message } });
  return erro(e.codigo, e.message, { status: STATUS_MIDIA[e.codigo] || 422 });
}

// Arquivo do pedido (§10.5): exatamente um entre base64 e url; baixado e conferido ANTES da transação.
// O tipo declarado tem de ser o tipo real do conteúdo.
async function arquivoDoPedido(corpo) {
  const tipo = corpo.tipo || 'texto';
  if (tipo === 'texto') return null;
  const a = corpo.arquivo;
  const invalido = (msg) => erro('requisicao_invalida', 'Confira os campos destacados.', { campos: { arquivo: msg } });
  if (!a || typeof a !== 'object' || Array.isArray(a)) throw invalido('Envie o arquivo (base64 ou url).');
  if (a.midia_id !== undefined) throw erro('recurso_nao_suportado', 'midia_id ainda não é aceito: envie base64 ou url.');
  const fontes = ['base64', 'url'].filter(k => a[k] !== undefined && a[k] !== null && a[k] !== '');
  if (fontes.length !== 1) throw invalido('Informe exatamente um entre base64 e url.');
  let r;
  try {
    r = fontes[0] === 'base64'
      ? { dados: midia.decodificarBase64Estrito(a.base64, armazem.MAX_BYTES), nome: null }
      : await midia.baixarUrlSegura(String(a.url), { limiteBytes: armazem.MAX_BYTES });
  } catch (e) { throw erroDaMidia(e); }
  const real = armazem.conferirArquivo(r.dados);
  if (real.tipo !== tipo) throw erro('requisicao_invalida', 'Confira os campos destacados.', { campos: { tipo: `O arquivo enviado é ${real.tipo}.` } });
  return { dados: r.dados, nome: armazem.nomeSeguro(a.nome || r.nome) };
}

function criarRotasV1({ db, despachante = null, atendimento = null, log = console, limitePorMinuto = () => LIMITE_POR_MINUTO }) {
  const r = express.Router();

  r.use((req, _res, next) => {
    const cabecalho = String(req.get('authorization') || '');
    const token = cabecalho.startsWith('Bearer ') ? cabecalho.slice(7).trim() : '';
    // Token geral da aplicação; se não for, token próprio de um modelo (§17.1). Nenhum dos dois = 401.
    const app = token ? (tokensAplicacao.validar(db, token) || tokensModelo.validar(db, token)) : null;
    if (!app) return next(erro('nao_autenticado', 'Token ausente, inválido ou revogado.'));
    req.aplicacao = { ...app, quem: app.aplicacaoId || app.modeloTokenId };
    // Token de modelo só envia e consulta lotes (do próprio modelo; conferido item a item).
    if (app.modeloInativo) return next(erro('token_nao_autorizado', `O modelo ${app.modeloCodigo} está inativo no IA Talk. Peça para reativá-lo.`));
    if (app.modeloTokenId && !/^\/lotes(\/|$)/.test(req.path)) {
      return next(erro('token_nao_autorizado', `Este token é do modelo ${app.modeloCodigo} e só pode ser usado em /v1/lotes.`));
    }
    next();
  });

  // Limite por quem envia (token geral da aplicação ou token do modelo), não por IP:
  // cabeçalhos X-RateLimit-* e Retry-After no 429.
  r.use(rateLimit({
    windowMs: 60 * 1000,
    limit: () => limitePorMinuto(),
    standardHeaders: false,
    legacyHeaders: true,
    keyGenerator: (req) => req.aplicacao.quem,
    validate: false,
    handler: (req, res) => res.status(429).json(lotes.formatarErroDoLote(req, { erro: { codigo: 'limite_excedido', mensagem: `Limite de ${limitePorMinuto()} pedidos por minuto. Aguarde o tempo indicado em Retry-After.`, repetir: 'tentar_depois' } })),
  }));

  const exigirEscopo = (escopo) => (req, _res, next) => (req.aplicacao.escopos.includes(escopo)
    ? next() : next(erro('sem_permissao', `A aplicação não tem o escopo ${escopo}.`)));

  r.get('/modelos-noticias', exigirEscopo('mensagens:enviar'), (req, res) => {
    const itens = db.prepare(`SELECT m.codigo,m.nome,m.variaveis FROM modelos_mensagem m
      JOIN aplicacao_canais ac ON ac.canal_id=m.canal_id AND ac.aplicacao_id=?
      JOIN canais c ON c.id=m.canal_id
      WHERE m.empresa_id=? AND m.situacao='ativo' AND c.tipo_numero!='individual'
        AND (c.empresa_dona_id=? OR EXISTS (SELECT 1 FROM canal_empresas ce WHERE ce.canal_id=c.id AND ce.empresa_id=?))
      ORDER BY m.nome,m.codigo`).all(req.aplicacao.aplicacaoId,req.aplicacao.empresaId,req.aplicacao.empresaId,req.aplicacao.empresaId)
      .filter(m=>{ try { const nomes=JSON.parse(m.variaveis).map(v=>v.nome); return ['sistema','titulo','url'].every(k=>nomes.includes(k)) && nomes.every(k=>['sistema','titulo','url','fonte','data'].includes(k)); } catch (_) { return false; } })
      .map(m=>({codigo:m.codigo,nome:m.nome,variaveis:JSON.parse(m.variaveis).map(v=>v.nome)}));
    res.set('Cache-Control','no-store').json({itens});
  });

  const exigirCanal = (req, canalId) => {
    const ok = db.prepare(`SELECT c.tipo_numero FROM aplicacao_canais ac
      JOIN canais c ON c.id = ac.canal_id WHERE ac.aplicacao_id = ? AND ac.canal_id = ?
        AND (c.empresa_dona_id = ? OR EXISTS (SELECT 1 FROM canal_empresas ce WHERE ce.canal_id = c.id AND ce.empresa_id = ?))`)
      .get(req.aplicacao.aplicacaoId, String(canalId || ''), req.aplicacao.empresaId, req.aplicacao.empresaId);
    if (!ok) throw erro('canal_nao_autorizado', 'Este canal não está autorizado para a aplicação.');
    if (ok.tipo_numero === 'individual') {
      throw erro('canal_nao_autorizado', 'Números individuais não podem ser usados por aplicações integradas. Use um número institucional.');
    }
  };

  const respostaAceita = (m) => ({ id: m.id, estado: 'aceita', canal: m.canal_id, criada_em: m.criada_em, correlacao_id: m.correlacao_id, aviso: AVISO_ACEITA });

  // A biblioteca (G8) usa o código interno 'validacao'; na API vale a tabela do contrato (requisicao_invalida).
  const chaveDoPedido = (req) => {
    try {
      return idempotencia.validarChave(req.get('idempotency-key'));
    } catch (e) {
      if (e.codigo === 'validacao') throw erro('requisicao_invalida', e.message, { campos: e.campos });
      throw e;
    }
  };

  // Expõe somente listas da empresa autenticada; os números não saem do IA Talk.
  r.get('/listas-destinatarios', exigirEscopo('mensagens:enviar'), (req,res) => {
    const contexto=new Contexto({empresaId:req.aplicacao.empresaId,aplicacaoId:req.aplicacao.aplicacaoId});
    res.set('Cache-Control','no-store').json({itens:listasDestinatarios.listar(db,contexto,true).map(({id,nome,membros_count})=>({id,nome,membros_count}))});
  });
  // Uma lista gera mensagens individuais pelo modelo, com a mesma proteção de idempotência dos lotes.
  r.post('/listas-destinatarios/:id/enviar', exigirEscopo('mensagens:enviar'), (req,res,next) => (async()=>{
    const contexto=new Contexto({empresaId:req.aplicacao.empresaId,aplicacaoId:req.aplicacao.aplicacaoId});
    const membros=listasDestinatarios.destinatariosParaEnvio(db,contexto,String(req.params.id));
    if(!membros.length) throw erro('requisicao_invalida','A lista não tem usuários ativos para receber mensagens.');
    const corpo=req.body||{}, chave=chaveDoPedido(req);
    if(typeof corpo.modelo!=='string'||!corpo.variaveis||typeof corpo.variaveis!=='object'||Array.isArray(corpo.variaveis)) throw erro('requisicao_invalida','Informe o modelo e as variáveis da mensagem.');
    const pedido={desc_lote:typeof corpo.referencia==='string'?corpo.referencia.slice(0,100):'Lista de destinatários',mensagens:membros.map(p=>({id_mensagem:p.id,modelo:corpo.modelo,destino:{tipo:'telefone',numero:`+${p.telefone}`},variaveis:corpo.variaveis}))};
    let resultado;
    try { resultado=await lotes.receberLote(db,req.aplicacao,{corpo:pedido,chave}); }
    catch(e) {
      if(e.codigo==='lote_recusado' && Array.isArray(e.detalhe?.itens)) {
        const nomes=new Map(membros.map(p=>[p.id,p.nome]));
        e.detalhe={itens:e.detalhe.itens.map(item=>({nome:nomes.get(item.id_mensagem)||'Usuário',situacao:'recusado',erro:item.erro?.mensagem||item.mensagem||'Envio recusado.'}))};
      }
      throw e;
    }
    if(resultado.repetido) res.set('Idempotent-Replayed','true'); else setImmediate(()=>despachante?.acordar());
    const nomes=new Map(membros.map(p=>[p.id,p.nome]));
    res.status(resultado.status).json({lote_id:resultado.corpo.lote_id,itens:resultado.corpo.itens.map(item=>({usuario_id:item.id_mensagem,nome:nomes.get(item.id_mensagem)||'Usuário',situacao:item.situacao,mensagem_id:item.envios?.[0]?.id||null,erro:item.erro?.mensagem||null}))});
  })().catch(next));

  r.post('/mensagens', exigirEscopo('mensagens:enviar'), (req, res, next) => enviarMensagem(req, res).catch(next));
  async function enviarMensagem(req, res) {
    const chave = chaveDoPedido(req);
    const corpo = req.body || {};
    exigirCanal(req, corpo.canal);
    const impressao = idempotencia.impressaoDoPedido(corpo);
    const appId = req.aplicacao.aplicacaoId;
    // Repetição idêntica não baixa o arquivo de novo (a transação confere outra vez).
    const anterior = db.prepare('SELECT impressao, mensagem_id, criado_em FROM idempotencia WHERE aplicacao_id = ? AND chave = ?').get(appId, chave);
    const arquivo = idempotencia.avaliar({ registro: anterior, impressao }) === 'repetido' ? null : await arquivoDoPedido(corpo);
    let guardada = null;
    const resultado = db.transaction(() => {
      const registro = db.prepare('SELECT impressao, mensagem_id, criado_em FROM idempotencia WHERE aplicacao_id = ? AND chave = ?').get(appId, chave);
      const veredito = idempotencia.avaliar({ registro, impressao });
      if (veredito === 'conflito') throw erro('idempotencia_conflito', 'Esta Idempotency-Key já foi usada com outro conteúdo.');
      if (veredito === 'repetido') return { repetido: true, m: repo.buscar(db, registro.mensagem_id) };
      if (registro) db.prepare('DELETE FROM idempotencia WHERE aplicacao_id = ? AND chave = ?').run(appId, chave); // venceu (24 h)
      if (arquivo) guardada = armazem.guardar(db, { empresaId: req.aplicacao.empresaId, canalId: corpo.canal, direcao: 'saida', nome: arquivo.nome, dados: arquivo.dados });
      const m = aceitarEnvio(db, {
        empresaId: req.aplicacao.empresaId, canalId: corpo.canal, para: corpo.para, tipo: corpo.tipo || 'texto',
        texto: arquivo ? corpo.legenda : corpo.texto, midiaId: guardada?.id || null,
        origem: 'api', aplicacaoId: appId, correlacaoId: req.get('x-correlation-id') || null, metadados: corpo.metadados ?? {},
      });
      db.prepare('INSERT INTO idempotencia (aplicacao_id, chave, impressao, mensagem_id, criado_em) VALUES (?, ?, ?, ?, ?)').run(appId, chave, impressao, m.id, agora());
      return { repetido: false, m };
    });
    let saida;
    try { saida = resultado(); } catch (err) { if (guardada) armazem.descartar(guardada); throw err; } // a transação voltou: o arquivo também
    if (saida.repetido) res.set('Idempotent-Replayed', 'true');
    else setImmediate(() => despachante?.acordar());
    res.status(202).json(respostaAceita(saida.m));
  }

  // ── Mensageria (contratos §17): lote de 1 a 50 mensagens, por modelo ou texto pronto ──
  // A mesma Idempotency-Key vale por rota: /mensagens e /lotes têm registros separados.
  r.post('/lotes', exigirEscopo('mensagens:enviar'), (req, res, next) => (async () => {
    const chave = chaveDoPedido(req);
    const r2 = await lotes.receberLote(db, req.aplicacao, { corpo: req.body, chave });
    if (r2.repetido) res.set('Idempotent-Replayed', 'true');
    else setImmediate(() => despachante?.acordar());
    res.status(r2.status).json(r2.corpo);
  })().catch(next));

  // Cada token só vê os lotes que ele mesmo enviou (token geral = os da aplicação).
  const SQL_DO_TOKEN = 'empresa_id = @empresa AND COALESCE(aplicacao_id, modelo_token_id) = @quem';
  const doToken = (req) => ({ empresa: req.aplicacao.empresaId, quem: req.aplicacao.quem });

  r.get('/lotes/:id', exigirEscopo('mensagens:ler'), (req, res) => {
    const lote = db.prepare(`SELECT * FROM lotes WHERE id = @id AND ${SQL_DO_TOKEN}`).get({ id: String(req.params.id), ...doToken(req) });
    if (!lote) throw erro('nao_encontrado', 'Lote não encontrado.');
    res.json(lotes.detalheDoLote(db, lote));
  });

  // Achar o lote pela desc_lote (ex.: a resposta do POST se perdeu). Mais recentes primeiro, até 50.
  r.get('/lotes', exigirEscopo('mensagens:ler'), (req, res) => {
    const ref = String(req.query.desc_lote || '');
    if (!ref) throw erro('requisicao_invalida', 'Informe desc_lote.', { campos: { desc_lote: 'Obrigatório.' } });
    const itens = db.prepare(`SELECT * FROM lotes WHERE ${SQL_DO_TOKEN} AND referencia_lote = @ref ORDER BY criado_em DESC, id DESC LIMIT 50`)
      .all({ ...doToken(req), ref }).map(l => lotes.resumoDoLote(l));
    res.json({ itens });
  });

  r.get('/mensagens/:id', exigirEscopo('mensagens:ler'), (req, res) => {
    const m = repo.buscar(db, req.params.id);
    if (!m || m.empresa_id !== req.aplicacao.empresaId || m.direcao !== 'saida'
      || leitura.recusar(db, req.aplicacao, 'mensagem', () => leitura.mensagemEhDaAplicacao(db, req.aplicacao, m))) throw erro('nao_encontrado', 'Mensagem não encontrada.');
    const resposta=repo.paraV1(db, m);
    // Conteudo opcional somente para mensagens originadas pela propria aplicacao.
    if (req.query.incluir_conteudo === '1' && req.aplicacao.aplicacaoId && m.aplicacao_id === req.aplicacao.aplicacaoId) resposta.texto = m.conteudo || null;
    res.set('Cache-Control','no-store').json(resposta);
  });

  r.get('/midias/:id', exigirEscopo('mensagens:ler'), (req, res) => {
    const m = armazem.buscar(db, req.aplicacao.empresaId, req.params.id);
    if (!m || leitura.recusar(db, req.aplicacao, 'arquivo', () => leitura.midiaEhDaAplicacao(db, req.aplicacao, m))) throw erro('nao_encontrado', 'Mídia não encontrada.');
    const buf = armazem.ler(m);
    if (!buf) throw erro('nao_encontrado', 'Arquivo da mídia indisponível.');
    res.set('Cache-Control', 'no-store').json({
      id: m.id,
      nome: m.nome || 'anexo',
      mime: m.mime,
      bytes: buf.length,
      dados_base64: buf.toString('base64'),
    });
  });

  // A aplicação só cancela suas próprias mensagens ainda não encaminhadas ao provedor.
  r.post('/mensagens/:id/cancelar', exigirEscopo('mensagens:enviar'), (req,res) => {
    const m=repo.buscar(db,String(req.params.id));
    if(!m || m.empresa_id!==req.aplicacao.empresaId || !req.aplicacao.aplicacaoId || m.aplicacao_id!==req.aplicacao.aplicacaoId)
      throw erro('nao_encontrado','Mensagem não encontrada.');
    const ids=db.transaction(()=>{
      const partes=m.lote_item_id ? db.prepare('SELECT id,estado FROM mensagens WHERE empresa_id=? AND lote_item_id=?').all(m.empresa_id,m.lote_item_id) : [db.prepare('SELECT id,estado FROM mensagens WHERE id=?').get(m.id)];
      if(!partes.length||partes.some(p=>!p||!['aceita','aguardando'].includes(p.estado))) throw erro('conflito','A mensagem já saiu da fila ou está sendo encaminhada; não é possível cancelá-la.');
      return partes.map(p=>{ repo.mudarEstado(db,p.id,'cancelada',{detalhe:'Cancelada pela aplicação antes do encaminhamento ao WhatsApp.'}); return p.id; });
    }).immediate();
    res.json({id:m.id,estado:'cancelada',partes_canceladas:ids});
  });

  // Canais que a aplicação pode usar (mesmas regras de exigirCanal): o integrador
  // descobre o identificador sem precisar dele na tela (IA Service, aviso da Jaade).
  r.get('/canais', exigirEscopo('canais:ler'), (req, res) => {
    // tipo_numero chega com a migração de números individuais; antes dela todo canal é institucional.
    const temTipoNumero = !!db.prepare("SELECT 1 FROM pragma_table_info('canais') WHERE name = 'tipo_numero'").get();
    const itens = db.prepare(`SELECT c.id, c.nome, c.numero, c.estado, c.envio_modo FROM aplicacao_canais ac
      JOIN canais c ON c.id = ac.canal_id WHERE ac.aplicacao_id = ?
        ${temTipoNumero ? "AND COALESCE(c.tipo_numero, 'institucional') <> 'individual'" : ''}
        AND (c.empresa_dona_id = ? OR EXISTS (SELECT 1 FROM canal_empresas ce WHERE ce.canal_id = c.id AND ce.empresa_id = ?))
      ORDER BY c.nome`).all(req.aplicacao.aplicacaoId, req.aplicacao.empresaId, req.aplicacao.empresaId);
    res.json({ itens: itens.map(c => ({ id: c.id, nome: c.nome, numero_mascarado: c.numero ? telefone.mascarar(c.numero) : null,
      estado: c.estado, envio_habilitado: c.envio_modo !== 'desligado', envio_modo: c.envio_modo })) });
  });

  r.get('/canais/:id/estado', exigirEscopo('canais:ler'), (req, res) => {
    exigirCanal(req, req.params.id);
    const c = db.prepare('SELECT id, estado, estado_desde, envio_modo FROM canais WHERE id = ?').get(req.params.id);
    if (!c) throw erro('nao_encontrado', 'Canal não encontrado.');
    res.json({ id: c.id, estado: c.estado, estado_desde: c.estado_desde, envio_habilitado: c.envio_modo !== 'desligado', envio_modo: c.envio_modo, capacidades: CAPACIDADES_ENVIO });
  });

  // ── Sistema de origem (C9, contratos.md §8.9): chamado vira conversa; retornos até confirmar ──
  if (atendimento) {
    const conversaDaAplicacao = (req, id) => {
      const cv = repoAtd.buscarConversa(db, req.aplicacao.empresaId, id);
      // Também a conversa que a aplicação atende agora como automação (Jaade, migração 26).
      if (!leitura.conversaEhDaAplicacao(db, cv, req.aplicacao.aplicacaoId)) throw erro('nao_encontrado', 'Conversa não encontrada.');
      return cv;
    };

    // Resposta da automação na conversa que ela atende (Jaade). Idempotency-Key obrigatória; a
    // responsavel_versao precisa ser a atual (troca de responsável no meio → 409, nada enviado).
    r.post('/conversas/:id/mensagens', exigirEscopo('mensagens:enviar'), (req, res) => {
      const chave = `conversa:${chaveDoPedido(req)}`;
      const corpo = req.body || {};
      const appId = req.aplicacao.aplicacaoId;
      const impressao = idempotencia.impressaoDoPedido({ conversa: req.params.id, texto: corpo.texto, responsavel_versao: corpo.responsavel_versao });
      const resultado = db.transaction(() => {
        const registro = db.prepare('SELECT impressao, mensagem_id, criado_em FROM idempotencia WHERE aplicacao_id = ? AND chave = ?').get(appId, chave);
        const veredito = idempotencia.avaliar({ registro, impressao });
        if (veredito === 'conflito') throw erro('idempotencia_conflito', 'Esta Idempotency-Key já foi usada com outro conteúdo.');
        if (veredito === 'repetido') return { repetido: true, m: repo.buscar(db, registro.mensagem_id) };
        if (registro) db.prepare('DELETE FROM idempotencia WHERE aplicacao_id = ? AND chave = ?').run(appId, chave);
        const { item } = atendimento.responderPelaAutomacao(req.aplicacao, req.params.id, { texto: corpo.texto, versao: corpo.responsavel_versao });
        db.prepare('INSERT INTO idempotencia (aplicacao_id, chave, impressao, mensagem_id, criado_em) VALUES (?, ?, ?, ?, ?)').run(appId, chave, impressao, item.mensagem_id, agora());
        return { repetido: false, m: repo.buscar(db, item.mensagem_id) };
      }).immediate();
      if (resultado.repetido) res.set('Idempotent-Replayed', 'true');
      else setImmediate(() => despachante?.acordar());
      // Aditivo (Jaade, 17/12): o item da conversa e a versão em que a resposta foi aceita. O item é o que
      // volta em mensagem.recebida.dados.mensagem.citada.item_id quando o cliente cita esta resposta.
      const it = repoAtd.itemDaMensagem(db, resultado.m.id);
      let versao = null;
      try { versao = JSON.parse(resultado.m.metadados || '{}')?.automacao?.responsavel_versao ?? null; } catch (_) { versao = null; }
      res.status(202).json({ ...respostaAceita(resultado.m), conversa: { id: req.params.id, responsavel_versao: versao }, item: it ? { id: it.id } : null });
    });

    // Jaade (24/12) — a automação encerra a conversa que atende (depois do número do chamado).
    // Corpo: { responsavel_versao, motivo? }. 200 com a conversa; já encerrada por ela → 200 +
    // Idempotent-Replayed; conversa com outra pessoa/versão → 409 responsavel_alterado.
    r.post('/conversas/:id/encerrar', exigirEscopo('mensagens:enviar'), (req, res) => {
      const corpo = req.body || {};
      const r2 = db.transaction(() => atendimento.encerrarPelaAutomacao(req.aplicacao, req.params.id,
        { versao: corpo.responsavel_versao, motivo: corpo.motivo })).immediate();
      if (r2.repetido) res.set('Idempotent-Replayed', 'true');
      const cv = repoAtd.buscarConversa(db, req.aplicacao.empresaId, req.params.id);
      res.json({ resultado: r2.repetido ? 'ja_encerrada' : 'encerrada', conversa: repoAtd.paraConversaV1(db, cv, req.aplicacao.aplicacaoId) });
    });

    // Jaade (24/12) — fim da abertura emergencial do consultor: encerra a sessão de chamado dele e, no
    // número compartilhado, devolve o número ao IA Command com o menu. Corpo: { canal, consultor }.
    r.post('/consultores/sessao/encerrar', exigirEscopo('mensagens:enviar'), (req, res) => {
      const corpo = req.body || {};
      res.json(atendimento.encerrarSessaoConsultor(req.aplicacao, { canal: corpo.canal, consultor: corpo.consultor }));
    });

    // F06.1 (Jaade) — consultores da empresa da aplicação: telefone mascarado, disponibilidade
    // "desconhecida". Filtros: setor (código ou id) e nome (trecho). Até 50.
    r.get('/consultores', exigirEscopo('atendimento:transferir'), (req, res) => {
      res.json(atendimento.consultoresDaAutomacao(req.aplicacao, { setor: req.query.setor ?? null, nome: req.query.nome ?? null }));
    });

    // J2A Consultoria — setores humanos elegíveis (ativos, no menu, com membro ativo, sem automação).
    r.get('/setores', exigirEscopo('atendimento:transferir'), (req, res) => {
      res.json(atendimento.setoresDaAutomacao(req.aplicacao));
    });

    // F06.1/F06.2 (Jaade) — a automação pede atendimento humano. Idempotency-Key obrigatória: guardada
    // com a impressão do pedido (conversa, versão, setor, consultor, motivo) em transferencias_automacao.
    // Mesma chave e mesmo pedido → 200 + Idempotent-Replayed com a transferência ORIGINAL e a situação
    // dela agora (aguardando/aceita/recusada/expirada/cancelada); mesma chave e outro pedido → 409
    // idempotencia_conflito. Autorização conferida antes de reconhecer a repetição.
    r.post('/conversas/:id/transferir', exigirEscopo('atendimento:transferir'), (req, res) => {
      const chave = chaveDoPedido(req);
      const corpo = req.body || {};
      const app = req.aplicacao;
      const r2 = db.transaction(() => atendimento.transferirPelaAutomacao(app, req.params.id, {
        setor: corpo.setor, consultor: corpo.consultor ?? null, motivo: corpo.motivo, versao: corpo.responsavel_versao, chave })).immediate();
      if (r2.repetido) res.set('Idempotent-Replayed', 'true');
      else setImmediate(() => despachante?.acordar());
      const t = atendimento.transferenciaDaAutomacao(app, r2.transferencia.id);
      const cv = repoAtd.buscarConversa(db, app.empresaId, r2.transferencia.conversa_id);
      res.status(r2.repetido ? 200 : 202).json({ resultado: t.situacao, transferencia: t, conversa: repoAtd.paraConversaV1(db, cv, app.aplicacaoId),
        responsavel_versao: cv.responsavel_versao, consultor: t.consultor_solicitado, notificacao: t.notificacao });
    });

    // Reconciliação: a transferência pedida por esta aplicação (outra aplicação/empresa → 404).
    r.get('/transferencias/indicadores', exigirEscopo('atendimento:transferir'), (req, res) => {
      const data = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v : null);
      res.json(transferenciasAtd.indicadores(db, req.aplicacao.empresaId, { de: data(req.query.de), ate: data(req.query.ate), aplicacaoId: req.aplicacao.aplicacaoId }));
    });
    r.get('/transferencias/:id', exigirEscopo('atendimento:transferir'), (req, res) => res.json(atendimento.transferenciaDaAutomacao(req.aplicacao, req.params.id)));

    r.post('/conversas', exigirEscopo('conversas:criar'), (req, res) => {
      const { cv, resultado, mensagem_inicial: inicial } = atendimento.abrirPorChamado(req.aplicacao, req.body || {});
      const corpo = { ...repoAtd.paraConversaV1(db, cv, req.aplicacao.aplicacaoId), resultado, mensagem_inicial: inicial };
      if (resultado === 'existente') res.set('Idempotent-Replayed', 'true');
      res.status(resultado === 'criada' ? 201 : 200).json(corpo);
    });

    r.get('/conversas', exigirEscopo('conversas:ler'), (req, res) => {
      const { limite, cursor } = lerPaginacao(req.query);
      const p = { app: req.aplicacao.aplicacaoId, empresa: req.aplicacao.empresaId };
      const onde = ['cv.empresa_id = @empresa', 'EXISTS (SELECT 1 FROM conversa_referencias r WHERE r.conversa_id = cv.id AND r.aplicacao_id = @app'
        + (req.query.referencia ? ' AND r.sistema = @sistema AND r.ref_id = @ref)' : ')')];
      if (req.query.referencia) {
        const [sistema, ...resto] = String(req.query.referencia).split(':');
        p.sistema = sistema; p.ref = resto.join(':');
      }
      if (req.query.situacao) { onde.push('cv.situacao = @situacao'); p.situacao = String(req.query.situacao); }
      if (cursor) { onde.push('(cv.aberta_em < @ca OR (cv.aberta_em = @ca AND cv.id < @ci))'); p.ca = String(cursor.a); p.ci = String(cursor.i); }
      const linhas = db.prepare(`${repoAtd.SELECT_CONVERSA} WHERE ${onde.join(' AND ')} ORDER BY cv.aberta_em DESC, cv.id DESC LIMIT ${limite + 1}`).all(p);
      res.json(montarPagina(linhas.map(cv => repoAtd.paraConversaV1(db, cv, req.aplicacao.aplicacaoId)), {
        limite, cursorDoUltimo: (u) => ({ a: u.aberta_em, i: u.id }),
      }));
    });

    r.get('/conversas/:id', exigirEscopo('conversas:ler'), (req, res) => res.json(repoAtd.paraConversaV1(db, conversaDaAplicacao(req, req.params.id), req.aplicacao.aplicacaoId)));

    // Do mais antigo para o mais novo; o mesmo retorno volta até ser confirmado.
    r.get('/retornos', exigirEscopo('conversas:ler'), (req, res) => {
      const limite = Math.min(Math.max(Number(req.query.limite) || 50, 1), 200);
      const p = { app: req.aplicacao.aplicacaoId, desde: new Date(Date.now() - repoAtd.VALIDADE_RETORNO_MS).toISOString() };
      const tipo = req.query.tipo ? ' AND tipo = @tipo' : '';
      if (tipo) p.tipo = String(req.query.tipo);
      const linhas = db.prepare(`SELECT * FROM retornos WHERE aplicacao_id = @app AND confirmado_em IS NULL AND em >= @desde${tipo} ORDER BY em, id LIMIT ${limite + 1}`).all(p);
      res.json({ itens: linhas.slice(0, limite).map(x => repoAtd.paraRetornoV1(db, x)), tem_mais: linhas.length > limite });
    });

    r.post('/retornos/confirmar', exigirEscopo('conversas:ler'), (req, res) => {
      const ids = req.body?.ids;
      if (!Array.isArray(ids) || !ids.length || ids.length > 200 || ids.some(i => typeof i !== 'string')) {
        throw erro('requisicao_invalida', 'Confira os campos destacados.', { campos: { ids: 'Envie de 1 a 200 ids de retorno.' } });
      }
      const confirmados = [];
      const desconhecidos = [];
      const achar = db.prepare('SELECT id FROM retornos WHERE id = ? AND aplicacao_id = ?');
      const marcar = db.prepare('UPDATE retornos SET confirmado_em = ? WHERE id = ? AND confirmado_em IS NULL');
      db.transaction(() => {
        for (const id of new Set(ids)) {
          if (!achar.get(id, req.aplicacao.aplicacaoId)) { desconhecidos.push(id); continue; }
          marcar.run(agora(), id); // confirmar de novo não muda nada
          confirmados.push(id);
        }
      })();
      res.json({ confirmados, desconhecidos });
    });
  }

  r.use((req, _res, next) => next(erro('nao_encontrado', `Rota não encontrada: ${req.method} ${req.path}`)));
  r.use(middlewareErros(log, { comRepetir: () => true, formatar: lotes.formatarErroDoLote }));
  return r;
}

module.exports = { criarRotasV1, CAPACIDADES_ENVIO, LIMITE_POR_MINUTO };
