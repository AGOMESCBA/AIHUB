'use strict';

const { getDB } = require('../database');
const fontes = require('../repositories/agente-local-repository');
const contas = require('../services/radar-email-service');
const radar = require('../services/radar-log-service');
const diagnostico = require('../services/radar-diagnostico-service');
const clientes = require('../services/radar-clientes-service');
const incidentes = require('../services/radar-incidentes-service');
const emCurso = new Set();

// O vínculo pode ser corrigido depois da coleta. Só nomear o arquivo inteiro
// quando todos os ambientes da parte MIME apontarem para o mesmo cadastro.
function nomeCorpo(empresa, fonte, id) {
  const parte = getDB().prepare(`SELECT m.remetente, json_group_array(DISTINCT o.ambiente) ambientes_json,
    CASE WHEN EXISTS (SELECT 1 FROM radar_log_anexos b WHERE b.email_id=m.id AND b.id<>a.id)
      THEN a.original END AS corpo_completo
    FROM radar_log_anexos a JOIN radar_log_emails m ON m.id=a.email_id
    JOIN radar_log_ocorrencias o ON o.anexo_id=a.id
    WHERE m.empresa_id=? AND m.fonte_id=? AND a.id=? GROUP BY a.id`).get(empresa,fonte,id);
  // Blocos repetidos em outras partes não têm linha própria no banco,
  // mas continuam presentes no texto entregue pelo download.
  if (parte?.corpo_completo) {
    try {
      const blocos = radar.extrair(parte.corpo_completo,'corpo-email.log.txt');
      if (!blocos.length) return 'ERROR_CLIENTE_PENDENTE_' + id + '.LOG';
      parte.ambientes_json = JSON.stringify(blocos.map(o=>o.ambiente));
    } catch { return 'ERROR_CLIENTE_PENDENTE_' + id + '.LOG'; }
  }
  const nome = parte && clientes.associar(empresa,fonte,[parte])[0].cliente;
  const seguro = (nome || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase()
    .replace(/[^A-Z0-9]+/g,'_').slice(0,100).replace(/^_|_$/g,'');
  return 'ERROR_' + (seguro || 'CLIENTE_PENDENTE_' + id) + '.LOG';
}

module.exports = function registrar(app) {
  const base = '/api/ia-service/base-historica/radar-email';
  app.use(base, (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.session?.role !== 'admin') return res.status(403).json({ error: 'Acesso exclusivo de administradores.' });
    if (req.method !== 'GET' && !req.is('application/json')) return res.sendStatus(415);
    next();
  });
  function rota(metodo, caminho, executar) {
    app[metodo](base + '/:fonte' + caminho, async (req, res) => {
      try {
        const empresa = req.svcEmpresaId, fonte = req.params.fonte;
        const f = fontes.getFonte(empresa, fonte);
        if (!f?.ativo || f.sistemaOrigem !== 'softexpert') return res.status(404).json({ error: 'Fonte indisponível.' });
        const resultado = await executar(empresa, fonte, req, res);
        if (!res.headersSent) res.json(resultado);
      } catch (e) {
        if (e.radar) return res.status(400).json({ error: e.message });
        console.error('[Radar/Jaade]', req.method, caminho, e?.message || e);
        const tls = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|TLS|certificate/i.test(e.code + ' ' + e.message);
        res.status(500).json({ error: tls ? 'Certificado TLS inválido ou não confiável. Confira o servidor e a cadeia de certificação.'
          : 'Operação não concluída. Confira a configuração, as credenciais e o acesso à pasta.' });
      }
    });
  }
  app.get(base, (req, res) => {
    res.json(fontes.listarFontes(req.svcEmpresaId, { ativo: true })
      .filter(f => f.sistemaOrigem === 'softexpert').map(f => ({ id: f.id, nome: f.nome })));
  });
  rota('get', '/config', (e, f) => contas.obter(e, f));
  rota('get', '/solicitacoes-whatsapp', (e,f,req) =>
    require('../services/jaade-solicitacoes').consultar(e,f,null,req.query.antes));
  rota('post', '/solicitacoes-whatsapp/excluir', (e,f,req) => {
    const resultado = require('../services/jaade-solicitacoes').excluir(e, f, req.body?.ids);
    require('../services/presenca-service').registrarAuditoria({
      empresaId: e, usuarioId: Number(req.session.user_id) || null, acao: 'jaade_whatsapp_excluir', alvo: f, detalhe: resultado,
    });
    return resultado;
  });
  rota('post', '/solicitacoes-whatsapp/reenviar-fila', (e,f,req) => {
    const resultado = require('../services/jaade-solicitacoes').reenviarParaFila(e, f, req.body?.ids);
    require('../services/presenca-service').registrarAuditoria({
      empresaId: e, usuarioId: Number(req.session.user_id) || null, acao: 'jaade_whatsapp_reenviar_fila', alvo: f, detalhe: resultado,
    });
    return resultado;
  });
  rota('post', '/solicitacoes-whatsapp/:id/reenviar-anexo', async (e,f,req) => {
    const resultado = await require('../services/jaade-whatsapp-se').reenviarAnexo(e, f, req.params.id, { manual: true });
    require('../services/presenca-service').registrarAuditoria({
      empresaId: e, usuarioId: Number(req.session.user_id) || null, acao: 'jaade_whatsapp_reenviar_anexo', alvo: f,
      detalhe: { id: Number(req.params.id), status: resultado.status },
    });
    return resultado;
  });
  rota('get', '/solicitacoes-whatsapp/:id/chamado', (e,f,req) =>
    require('../services/jaade-whatsapp-se').previa(e,f,req.params.id));
  rota('post', '/solicitacoes-whatsapp/:id/chamado', async (e,f,req) => {
    if (req.body?.confirmar!==true) throw Object.assign(new Error('Confirme a operação.'),{radar:true});
    await require('../services/jaade-whatsapp-se').executar(e,f,req.params.id,{
      confirmar:true,assinatura:req.body.assinatura,autor:Number(req.session.user_id)||null
    });
    return {ok:true};
  });
  rota('get', '/solicitacoes-whatsapp/:id/anexos/:midiaId', async (e,f,req,res) => {
    const item = require('../services/jaade-solicitacoes').consultar(e, f, req.params.id);
    const ax = item?.anexos?.find(a => String(a.id) === String(req.params.midiaId));
    if (!item || !ax) return res.status(404).json({ error: 'Anexo não encontrado nesta solicitação.' });
    const baixado = await require('../services/iatalk-envio-service').baixarMidia(e, ax.id);
    const nome = String(ax.nome || baixado.nome || 'anexo').replace(/["\\\r\n]/g, '_');
    res.setHeader('Content-Type', baixado.mime || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${nome}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(baixado.conteudo);
  });
  rota('get', '/solicitacoes-whatsapp/:id', (e,f,req,res) => {
    const item=require('../services/jaade-solicitacoes').consultar(e,f,req.params.id);
    if (!item) return res.status(404).json({error:'Solicitação indisponível.'});
    return item;
  });
  rota('get', '/clientes', (e,f) => clientes.acompanhamento(e,f));
  rota('get', '/catalogo-protheus', (e,f) => clientes.catalogoProtheus(e,f));
  rota('get', '/catalogo-softexpert', (e,f) => clientes.modulosSoftexpert(e,f));
  rota('post', '/solicitantes', (e,f,req) => clientes.buscar(e,f,req.body.termo,/^\d+$/.test(req.body.termo)));
  rota('post', '/clientes', (e,f,req) => clientes.salvar(e,f,null,req.body));
  rota('put', '/clientes/:id', (e,f,req) => clientes.salvar(e,f,req.params.id,req.body));
  rota('delete', '/clientes/:id', (e,f,req) => clientes.excluir(e,f,req.params.id,req.body.versao));
  rota('post', '/visualizar-senha', (e, f, req, res) => {
    const usuarioId = Number(req.session.user_id);
    const sistemas = require('../../../../modules/sistemas/database');
    if (!usuarioId || !sistemas.hasUserSystem(usuarioId, e, 'ia-service')) {
      return res.status(403).json({ error: 'Sem acesso ao IA Service nesta empresa.' });
    }
    const { versao, email, imap, smtp } = req.body;
    const conta = contas.ler(e, f);
    if (!conta?.senha || conta.versao !== versao ||
        conta.email !== email || conta.imap !== imap || conta.smtp !== smtp) {
      return res.status(409).json({ error: 'A conta ou o servidor mudou. Recarregue a configuração antes de visualizar a senha.' });
    }
    require('../services/presenca-service').registrarAuditoria({
      empresaId: e, usuarioId, acao: 'radar_email_visualizar_senha', alvo: f
    });
    return { senha: conta.senha };
  });
  rota('put', '/config', (e, f, req) => contas.alterar(e, f, req.body));
  rota('delete', '/config', (e, f, req) => contas.alterar(e, f, req.body, true));
  rota('post', '/teste', (e, f, req) => contas.testar(contas.preparar(e, f, req.body), req.body.enviar === true));
  async function ler(e, f, req, res) {
    if (!contas.ler(e, f) && (process.env.SVC_LOG_IMAP_EMPRESA_ID !== String(e) || process.env.SVC_LOG_IMAP_FONTE_ID !== f)) {
      return res.status(400).json({ error: 'Abra Configurar e-mail e salve a conta antes da primeira leitura.' });
    }
    const cfg = radar.configuracao(e, f);
    if (emCurso.has(cfg.caixa)) return res.status(409).json({ error: 'Leitura em andamento.' });
    emCurso.add(cfg.caixa);
    try {
      const resultado = req.params.id ? await radar.reprocessar(cfg, req.params.id) : await radar.coletar(cfg, () => {});
      return resultado;
    } finally { emCurso.delete(cfg.caixa); }
  }
  rota('post', '/emails/excluir', (e, f, req, res) => {
    let caixa = null;
    try { caixa = radar.configuracao(e, f).caixa; } catch { /* sem conta, sem leitura em curso */ }
    if (caixa && emCurso.has(caixa)) return res.status(409).json({ error: 'Leitura em andamento. Aguarde e tente de novo.' });
    const resultado = require('../repositories/radar-log-repository').excluirEmails(getDB(), e, f, req.body.ids);
    require('../services/presenca-service').registrarAuditoria({
      empresaId: e, usuarioId: Number(req.session.user_id) || null, acao: 'radar_email_excluir', alvo: f, detalhe: resultado
    });
    return resultado;
  });
  rota('post', '/ler', ler);
  rota('post', '/emails/:id/reprocessar', ler);
  rota('get', '/emails', (e, f, req) => {
    const ate = Number(req.query.antes) || Number.MAX_SAFE_INTEGER;
    const registros = getDB().prepare(`SELECT m.id, m.remetente, m.assunto, m.recebido_em, m.processado_em, m.situacao, m.motivo,
      m.chamado_softexpert chamado, m.chamado_softexpert_em chamado_em, m.chamado_pendencia, m.chamado_repeticao,
      count(DISTINCT CASE WHEN a.parte NOT LIKE 'corpo:%' THEN a.id END) anexos,
      count(DISTINCT CASE WHEN a.parte LIKE 'corpo:%' THEN a.id END) corpos,
      json_group_array(DISTINCT o.ambiente) ambientes_json, count(o.id) erros, group_concat(DISTINCT o.ambiente) ambientes
      FROM (SELECT * FROM radar_log_emails WHERE empresa_id=? AND fonte_id=? AND id<? AND situacao<>'fora_radar'
        ORDER BY id DESC LIMIT 500) m
      LEFT JOIN radar_log_anexos a ON a.email_id=m.id LEFT JOIN radar_log_ocorrencias o ON o.anexo_id=a.id
      GROUP BY m.id ORDER BY m.id DESC`).all(e, f, ate);
    return clientes.associar(e,f,registros).map(({ ambientes_json, ...r })=>r);
  });
  rota('get', '/emails/:id', (e, f, req) => {
    const itens = getDB().prepare(`SELECT a.id, a.nome, a.parte LIKE 'corpo:%' corpo, o.id ocorrencia, o.linha, o.ocorrido_em_local,
    o.ambiente, o.thread, o.mensagem, o.pilha_json, o.metadados_json FROM radar_log_emails m
    JOIN radar_log_anexos a ON a.email_id=m.id JOIN radar_log_ocorrencias o ON o.anexo_id=a.id
    WHERE m.empresa_id=? AND m.fonte_id=? AND m.id=? ORDER BY a.id, o.linha`).all(e, f, req.params.id);
    const nomes = new Map();
    for (const item of itens) {
      if (!item.corpo) continue;
      if (!nomes.has(item.id)) nomes.set(item.id,nomeCorpo(e,f,item.id));
      item.nome = nomes.get(item.id);
    }
    return itens;
  });
  // Chamado por e-mail (botão da grade): prévia só leitura; o POST exige confirmar=true e a
  // assinatura da prévia. E-mail que já gerou chamado só abre outro com repetir=true.
  rota('get', '/emails/:id/chamado', async (e,f,req) =>
    incidentes._semInterno(await incidentes.previaEmail(e,f,req.params.id,req.query,{ repetir:req.query.repetir === '1', manual:true })));
  rota('post', '/emails/:id/chamado', async (e,f,req,res) => {
    try { return await incidentes.abrirEmail(e,f,req.params.id,req.body,Number(req.session.user_id) || null); }
    catch (err) { if (err.conflito) return res.status(409).json({ error: err.message }); throw err; }
  });
  // Mesmo problema com chamado em andamento: liga o e-mail a ele e anexa o log (sem abrir outro).
  rota('post', '/emails/:id/chamado/vincular', (e,f,req) => incidentes.vincularEmail(e,f,req.params.id,req.body));
  rota('post', '/emails/:id/chamado/retomar', async (e,f,req,res) => {
    try { return await incidentes.retomarEmail(e,f,req.params.id); }
    catch (err) { if (err.conflito) return res.status(409).json({ error: err.message }); throw err; }
  });
  rota('get', '/ocorrencias/:id/abertura', (e,f,req) => incidentes.conferirAbertura(e,f,req.params.id));
  // Prévia do chamado: só leitura. A abertura exige POST com confirmar=true e a
  // assinatura da prévia, revalidada no servidor no momento do clique.
  rota('get', '/ocorrencias/:id/chamado', async (e,f,req) =>
    incidentes._semInterno(await incidentes.previaChamado(e,f,req.params.id,req.query)));
  rota('post', '/ocorrencias/:id/chamado', async (e,f,req,res) => {
    try { return await incidentes.abrirChamado(e,f,req.params.id,req.body,Number(req.session.user_id) || null); }
    catch (err) { if (err.conflito) return res.status(409).json({ error: err.message }); throw err; }
  });
  rota('post', '/ocorrencias/:id/chamado/retomar', async (e,f,req,res) => {
    try { return await incidentes.retomarChamado(e,f,req.params.id); }
    catch (err) { if (err.conflito) return res.status(409).json({ error: err.message }); throw err; }
  });
  rota('get', '/ocorrencias/:id/incidente', (e,f,req) => {
    const { analisadas, itens, ...resumo } = incidentes.consultar(e,f,req.params.id);
    return resumo;
  });
  rota('get', '/ocorrencias/:id/diagnostico', (e, f, req) => diagnostico.consultar(e, f, req.params.id));
  rota('post', '/ocorrencias/:id/diagnostico', (e, f, req) => diagnostico.consultar(e, f, req.params.id, true));
  rota('get', '/ocorrencias/:id/trecho', (e, f, req, res) => {
    const a = getDB().prepare(`SELECT a.original, a.nome, o.linha FROM radar_log_ocorrencias o
      JOIN radar_log_anexos a ON a.id=o.anexo_id JOIN radar_log_emails m ON m.id=a.email_id
      WHERE m.empresa_id=? AND m.fonte_id=? AND o.id=?`).get(e, f, req.params.id);
    if (!a) return res.status(404).json({error:'Ocorrência indisponível.'});
    return { texto:radar.trecho(a.original, a.nome, a.linha) };
  });
  rota('get', '/anexos/:id', (e, f, req, res) => {
    const a = getDB().prepare(`SELECT a.id, a.original, a.parte FROM radar_log_anexos a JOIN radar_log_emails m ON m.id=a.email_id
      WHERE m.empresa_id=? AND m.fonte_id=? AND a.id=?`).get(e, f, req.params.id);
    if (!a) return res.sendStatus(404);
    const corpo = a.parte.startsWith('corpo:');
    res.set('X-Content-Type-Options', 'nosniff').attachment(corpo ? nomeCorpo(e,f,a.id) : 'error-' + a.id + '.log.txt')
      .type(corpo ? 'text/plain; charset=utf-8' : 'application/octet-stream').send(a.original);
  });
};
