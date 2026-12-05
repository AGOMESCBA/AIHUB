const fontes = require('../repositories/noticias-fontes-repository');
const { requireRotinaSvc } = require('../services/rotina-permissao');
const database = require('../database');
const coleta = require('../services/noticias-coleta-service');
const agenda = require('../services/noticias-agenda-service');

module.exports = function registrarNoticias(app) {
  const base = '/api/ia-service/noticias/fontes';
  const acesso = requireRotinaSvc('svc-noticias');
  const acessoAgenda = requireRotinaSvc('svc-noticias-agendamento');
  const acessoColetas = requireRotinaSvc(['svc-noticias', 'svc-noticias-agendamento']);
  const admin = (req, res, next) => req.session?.role === 'admin' ? next() : res.status(403).json({ error: 'Somente administradores podem configurar fontes.' });
  const tratar = (res, erro) => {
    if ([400, 404, 409].includes(erro.status)) return res.status(erro.status).json({ error: erro.message });
    if (/obrigatóri|inválid|deve usar|Já existe/i.test(erro.message)) return res.status(400).json({ error: erro.message });
    console.error('[IA Service] Erro nas fontes de notícias:', erro);
    return res.status(500).json({ error: 'Não foi possível processar as fontes.' });
  };
  app.get(base, acesso, (req, res) => {
    try { res.json(fontes.listar(req.svcEmpresaId)); } catch (err) { tratar(res, err); }
  });
  app.get('/api/ia-service/noticias/registros', acesso, (req, res) => {
    try {
      const offset = Math.max(0, Math.min(1000000, Number.parseInt(req.query?.offset, 10) || 0));
      const rows = database.getDB().prepare(`SELECT r.id, r.fonte_id, r.url, r.titulo, r.conteudo, r.links_json, r.conteudo_limitado, r.ativa, r.publicada_em, r.criado_em, r.atualizado_em, f.nome AS fonte, f.sistema
        FROM noticias_registros r JOIN noticias_fontes f ON f.id=r.fonte_id AND f.empresa_id=r.empresa_id
        WHERE r.empresa_id=? ORDER BY r.atualizado_em DESC, r.id DESC LIMIT 200 OFFSET ?`).all(req.svcEmpresaId, offset);
      res.json(rows.map(({ links_json, ...r }) => ({ ...r, links: JSON.parse(links_json) })));
    } catch (err) { tratar(res, err); }
  });
  app.put('/api/ia-service/noticias/registros/:id/situacao', acesso, (req, res) => {
    if (typeof req.body?.ativa !== 'boolean' || !/^\d+$/.test(req.params.id)) return res.status(400).json({ error: 'Situação inválida.' });
    try {
      const resultado = database.getDB().prepare('UPDATE noticias_registros SET ativa=? WHERE empresa_id=? AND id=?').run(req.body.ativa ? 1 : 0, req.svcEmpresaId, Number(req.params.id));
      if (!resultado.changes) return res.status(404).json({ error: 'Notícia não encontrada.' });
      res.json({ ativa: req.body.ativa });
    } catch (err) { tratar(res, err); }
  });
  app.post('/api/ia-service/noticias/registros/limpar', acesso, admin, (req,res) => {
    try {
      const inicio=String(req.body?.inicio||''), fim=String(req.body?.fim||''), todas=req.body?.todas===true;
      if(!todas && (!/^\d{4}-\d{2}-\d{2}$/.test(inicio)||!/^\d{4}-\d{2}-\d{2}$/.test(fim)||inicio>fim||Number.isNaN(Date.parse(inicio))||Number.isNaN(Date.parse(fim)))) return res.status(400).json({error:'Informe um período válido ou escolha todas as notícias.'});
      const db=database.getDB(), empresa=req.svcEmpresaId;
      const resultado=db.transaction(()=>{
        if(db.prepare('SELECT 1 FROM noticias_travas WHERE empresa_id=? AND expira_em>? LIMIT 1').get(empresa,new Date().toISOString())) throw Object.assign(new Error('Aguarde a coleta em andamento antes de limpar.'),{status:409});
        if(db.prepare("SELECT 1 FROM noticias_agenda_envios WHERE empresa_id=? AND situacao='enviando' LIMIT 1").get(empresa)) throw Object.assign(new Error('Aguarde o envio em andamento antes de limpar.'),{status:409});
        if(db.prepare("SELECT 1 FROM noticias_agenda_execucao_entregas WHERE empresa_id=? AND situacao='enviando' LIMIT 1").get(empresa)) throw Object.assign(new Error('Aguarde o teste ou envio em andamento antes de limpar.'),{status:409});
        const registros=todas ? db.prepare('SELECT id,fonte_id,url FROM noticias_registros WHERE empresa_id=?').all(empresa) : db.prepare('SELECT id,fonte_id,url FROM noticias_registros WHERE empresa_id=? AND publicada_em BETWEEN ? AND ?').all(empresa,inicio,fim);
        const fila=db.prepare('UPDATE noticias_fila SET verificado_em=NULL,ultimo_erro=NULL WHERE empresa_id=? AND fonte_id=? AND url=?');
        const pendentes=db.prepare("DELETE FROM noticias_agenda_envios WHERE empresa_id=? AND registro_id=? AND situacao='pendente'");
        const limpar=db.prepare('DELETE FROM noticias_registros WHERE empresa_id=? AND id=?');
        for(const r of registros) { fila.run(empresa,r.fonte_id,r.url); pendentes.run(empresa,r.id); limpar.run(empresa,r.id); }
        return registros.length;
      }).immediate();
      res.json({removidas:resultado});
    } catch(err) { tratar(res,err); }
  });
  app.get('/api/ia-service/noticias/coletas', acessoColetas, (req, res) => {
    try { res.json(database.getDB().prepare('SELECT * FROM noticias_coletas WHERE empresa_id=? ORDER BY id DESC LIMIT 100').all(req.svcEmpresaId)); }
    catch (err) { tratar(res, err); }
  });
  app.post(`${base}/:id/coletar`, acesso, admin, async (req, res) => {
    try {
      const resultado = await coleta.executar(req.svcEmpresaId, req.params.id);
      res.json(resultado);
    }
    catch (err) {
      if (!err.status) return res.status(502).json({ error: `Não foi possível concluir a coleta: ${String(err.message || 'falha de acesso').slice(0, 300)}. Confira a disponibilidade e o acesso à fonte.` });
      tratar(res, err);
    }
  });
  app.get('/api/ia-service/noticias/agenda', acessoAgenda, (req, res) => {
    try { res.json(agenda.obter(req.svcEmpresaId)); } catch (err) { tratar(res, err); }
  });
  const agendas = require('../services/noticias-agendas-service');
  app.get('/api/ia-service/noticias/destinatarios', acessoAgenda, (req,res) => {
    try { res.json(agendas.listarPessoas(req.svcEmpresaId)); } catch (err) { tratar(res,err); }
  });
  app.get('/api/ia-service/noticias/agendas', acessoAgenda, (req,res) => {
    try { res.json(agendas.listar(req.svcEmpresaId)); } catch (err) { tratar(res,err); }
  });
  app.get('/api/ia-service/noticias/fila-pendente', acessoAgenda, (req,res) => {
    try {
      const itens=database.getDB().prepare(`SELECT e.agenda_id,a.nome AS agenda,a.ativa AS agenda_ativa,e.registro_id,r.titulo,f.sistema,e.tipo,e.nome,e.destino,e.atualizado_em
        FROM noticias_agenda_envios e JOIN noticias_agendas a ON a.empresa_id=e.empresa_id AND a.id=e.agenda_id
        JOIN noticias_registros r ON r.empresa_id=e.empresa_id AND r.id=e.registro_id
        JOIN noticias_fontes f ON f.empresa_id=r.empresa_id AND f.id=r.fonte_id
        WHERE e.empresa_id=? AND e.situacao='pendente' AND a.excluida=0 ORDER BY e.atualizado_em,e.registro_id LIMIT 501`).all(req.svcEmpresaId);
      res.set('Cache-Control','no-store').json({itens:itens.slice(0,500).map(({destino,...item})=>({...item,lista_id:item.tipo==='lista_command'?destino:null})),mais:itens.length>500});
    } catch(err) { tratar(res,err); }
  });
  async function salvarAgenda(req,res) {
    try {
      const id=req.params.id ? Number(req.params.id) : null;
      if (req.params.id && (!Number.isSafeInteger(id) || id < 1)) return res.status(400).json({error:'Agendamento inválido.'});
      const anteriores=id ? agendas.obter(req.svcEmpresaId,id).grupos : [];
      if (Array.isArray(req.body?.grupos) && req.body.grupos.some(g=>!anteriores.includes(g))) {
        const disponiveis=await require('../services/jade-pa-aviso-service').listarGrupos(req.svcEmpresaId);
        const ids=new Set(disponiveis.map(g=>String(g.id)));
        if(req.body.grupos.some(g=>!anteriores.includes(g)&&!ids.has(g))) return res.status(400).json({error:'Lista inválida ou indisponível nesta empresa.'});
      }
      res.json(agendas.salvar(req.svcEmpresaId,id,req.body||{}));
    } catch(err) { tratar(res,err); }
  }
  app.post('/api/ia-service/noticias/agendas', acessoAgenda, salvarAgenda);
  app.put('/api/ia-service/noticias/agendas/:id', acessoAgenda, salvarAgenda);
  app.get('/api/ia-service/noticias/modelos-iatalk', acessoAgenda, async (req,res) => {
    try { res.set('Cache-Control','no-store').json(await require('../services/iatalk-envio-service').listarModelosNoticias(req.svcEmpresaId)); }
    catch(err) { res.status(502).json({error:`Não foi possível consultar modelos no IA Talk: ${err.message}`}); }
  });
  app.delete('/api/ia-service/noticias/agendas/:id', acessoAgenda, (req,res) => {
    try { const id=Number(req.params.id); if(!Number.isSafeInteger(id)||id<1) return res.status(400).json({error:'Agendamento inválido.'}); agendas.excluir(req.svcEmpresaId,id); res.json({ok:true}); } catch(err) { tratar(res,err); }
  });
  app.post('/api/ia-service/noticias/agendas/:id/executar', acessoAgenda, (req,res) => {
    try {
      const id=Number(req.params.id); if(!Number.isSafeInteger(id)||id<1) return res.status(400).json({error:'Agendamento inválido.'});
      const agendamento=agendas.obter(req.svcEmpresaId,id);
      if(!agendamento.ativa) return res.status(400).json({error:'Ative o agendamento antes de executar.'});
      const jobs=require('../../../../modules/jobs/repositorio');
      if(!jobs.estadoServico().ativo) return res.status(503).json({error:'O serviço IAHUB-Jobs está parado ou indisponível.'});
      const pedidoId=jobs.criarPedido('ia-service.noticias',`${req.svcEmpresaId}:${id}`,{solicitadoPor:req.session?.user || 'usuário IA Service'});
      res.json({pedidoId});
    } catch(err) { tratar(res,err); }
  });
  app.get('/api/ia-service/noticias/agendas/:id/noticias-teste', acessoAgenda, (req,res) => {
    try { agendas.obter(req.svcEmpresaId,Number(req.params.id)); res.json(database.getDB().prepare('SELECT r.id,r.titulo,f.sistema FROM noticias_registros r JOIN noticias_fontes f ON f.empresa_id=r.empresa_id AND f.id=r.fonte_id WHERE r.empresa_id=? AND r.ativa=1 ORDER BY r.id DESC LIMIT 200').all(req.svcEmpresaId)); } catch(err) { tratar(res,err); }
  });
  app.post('/api/ia-service/noticias/agendas/:id/testar-noticia', acessoAgenda, async (req,res) => {
    try { const id=Number(req.params.id), noticia=Number(req.body?.registroId); if(!Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(noticia)||noticia<1) return res.status(400).json({error:'Agendamento ou notícia inválida.'}); res.json(await agendas.testarNoticia(req.svcEmpresaId,id,noticia)); } catch(err) { tratar(res,err); }
  });
  app.get('/api/ia-service/noticias/agendas/:id/historico', acessoAgenda, (req,res) => {
    try { const id=Number(req.params.id); agendas.obter(req.svcEmpresaId,id); const db=database.getDB(); const execucoes=db.prepare('SELECT id,inicio,fim,situacao,resumo FROM noticias_agenda_execucoes WHERE empresa_id=? AND agenda_id=? ORDER BY id DESC LIMIT 100').all(req.svcEmpresaId,id); const entregas=db.prepare('SELECT registro_id,tipo,nome,situacao,mensagem_id,erro,atualizado_em FROM noticias_agenda_envios WHERE empresa_id=? AND agenda_id=? ORDER BY atualizado_em DESC LIMIT 100').all(req.svcEmpresaId,id); const detalhes=db.prepare('SELECT execucao_id,registro_id,noticia,tipo,destinatario,situacao,mensagem_id,detalhe,atualizado_em FROM noticias_agenda_execucao_entregas WHERE empresa_id=? AND agenda_id=? AND execucao_id IN (SELECT id FROM noticias_agenda_execucoes WHERE empresa_id=? AND agenda_id=? ORDER BY id DESC LIMIT 100) ORDER BY id DESC').all(req.svcEmpresaId,id,req.svcEmpresaId,id); res.json({execucoes,entregas,detalhes}); } catch(err) { tratar(res,err); }
  });
  app.put('/api/ia-service/noticias/agenda', acessoAgenda, async (req, res) => {
    try {
      if (Array.isArray(req.body?.grupos) && req.body.grupos.length) {
        const existentes = agenda.obter(req.svcEmpresaId).grupos;
        const iguais = req.body.grupos.length === existentes.length && new Set(req.body.grupos).size === existentes.length && req.body.grupos.every(id => existentes.includes(id));
        if (!iguais) {
          const grupos = await require('../services/jade-pa-aviso-service').listarGrupos(req.svcEmpresaId);
          const ids = new Set(grupos.map(g => String(g.id)));
          if (req.body.grupos.some(id => !ids.has(String(id)))) return res.status(400).json({ error: 'Grupo inválido ou indisponível nesta empresa.' });
        }
      }
      res.json(agenda.salvar(req.svcEmpresaId, req.body || {}));
    } catch (err) { tratar(res, err); }
  });
  app.get('/api/ia-service/noticias/grupos', acessoAgenda, async (req, res) => {
    try { res.json(await require('../services/jade-pa-aviso-service').listarGrupos(req.svcEmpresaId)); } catch (err) { tratar(res, err); }
  });
  app.get('/api/ia-service/noticias/envios', acessoAgenda, (req, res) => {
    try {
      const db = database.getDB();
      const nomes = new Map(agenda.obter(req.svcEmpresaId).destinatarios.map(p => [p.telefone, p.nome]));
      const pessoas = db.prepare('SELECT registro_id, situacao, mensagem_id, erro, atualizado_em, telefone FROM noticias_envios WHERE empresa_id=? ORDER BY atualizado_em DESC LIMIT 100').all(req.svcEmpresaId)
        .map(({ telefone, ...item }) => ({ ...item, nome: nomes.get(telefone) || 'Destinatário removido', telefone: require('../services/iatalk-envio-service').mascarar(telefone) }));
      const grupos = db.prepare('SELECT registro_id, situacao, resultado, atualizado_em FROM noticias_envios_grupos WHERE empresa_id=? ORDER BY atualizado_em DESC LIMIT 100').all(req.svcEmpresaId);
      const gruposTalk = db.prepare('SELECT registro_id, grupo_codigo AS nome, situacao, mensagem_id, erro, atualizado_em FROM noticias_envios_talk_grupos WHERE empresa_id=? ORDER BY atualizado_em DESC LIMIT 100').all(req.svcEmpresaId);
      const agendasNovas = db.prepare(`SELECT e.registro_id,e.tipo,e.nome,e.situacao,e.mensagem_id,e.erro,e.atualizado_em,a.nome AS agenda_nome
        FROM noticias_agenda_envios e JOIN noticias_agendas a ON a.id=e.agenda_id AND a.empresa_id=e.empresa_id
        WHERE e.empresa_id=? ORDER BY e.atualizado_em DESC LIMIT 100`).all(req.svcEmpresaId);
      res.json({ pessoas, grupos, gruposTalk, agendas:agendasNovas });
    } catch (err) { tratar(res, err); }
  });
  app.post('/api/ia-service/noticias/envios/sincronizar', acessoAgenda, async (req, res) => {
    try { const antigos=await agenda.sincronizarEntregas(req.svcEmpresaId); const novos=await agendas.sincronizar(req.svcEmpresaId); res.json({ consultadas:antigos.consultadas+novos.consultadas, atualizadas:antigos.atualizadas+novos.atualizadas, indisponiveis:(antigos.indisponiveis||0)+novos.indisponiveis }); } catch (err) { tratar(res, err); }
  });
  app.post(base, acesso, admin, (req, res) => {
    try { res.status(201).json(fontes.criar(req.svcEmpresaId, req.body || {})); } catch (err) { tratar(res, err); }
  });
  app.post(`${base}/exemplos`, acesso, admin, (req, res) => {
    try { res.json(fontes.importarExemplos(req.svcEmpresaId)); } catch (err) { tratar(res, err); }
  });
  app.put(`${base}/:id`, acesso, admin, (req, res) => {
    try {
      const fonte = fontes.atualizar(req.svcEmpresaId, req.params.id, req.body || {});
      if (!fonte) return res.status(404).json({ error: 'Fonte não encontrada.' });
      res.json(fonte);
    } catch (err) { tratar(res, err); }
  });
};
