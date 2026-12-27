const fontes = require('../repositories/noticias-fontes-repository');
const selecaoFontes = require('../services/noticias-agenda-fontes');
const buscaFontes = require('../services/noticias-busca-fontes-service');
const { formatarPublicacao } = require('../services/noticias-data-publicacao');
const { resumoCartao } = require('../services/noticias-texto-artigo');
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
  const { chaveFonte } = buscaFontes;
  const tratar = (res, erro) => {
    if ([400, 404, 409].includes(erro.status)) return res.status(erro.status).json({ error: erro.message });
    if (/obrigatóri|inválid|deve usar|Já existe/i.test(erro.message)) return res.status(400).json({ error: erro.message });
    console.error('[IA Service] Erro nas fontes de notícias:', erro);
    return res.status(500).json({ error: 'Não foi possível processar as fontes.' });
  };
  app.get(base, acesso, (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(fontes.listar(req.svcEmpresaId)); } catch (err) { tratar(res, err); }
  });
  app.get(base + '/sistemas', acesso, (req, res) => {
    try {
      res.set('Cache-Control', 'no-store').json(fontes.catalogoSistemas(req.svcEmpresaId).listar());
    } catch (err) { tratar(res, err); }
  });
  app.post(base + '/buscar', acesso, admin, async (req, res) => {
    try {
      const sistema = fontes.catalogoSistemas(req.svcEmpresaId).normalizar(buscaFontes.validarSistema(req.body?.sistema));
      const itens = await buscaFontes.buscar(req.svcEmpresaId, sistema, fontes.listar(req.svcEmpresaId), { siteFornecedor: req.body?.siteFornecedor });
      res.json({fontes:itens});
    } catch(err) {
      if ([502, 503].includes(err.status)) return res.status(err.status).json({ error: err.message });
      tratar(res,err);
    }
  });
  app.post(base + '/adicionar-encontradas', acesso, admin, (req,res) => {
    try {
      const sistema=buscaFontes.validarSistema(req.body?.sistema), itens=req.body?.fontes;
      if(!Array.isArray(itens)||!itens.length||itens.length>10) return res.status(400).json({error:'Selecione de uma a dez fontes.'});
      const resultado=database.getDB().transaction(()=>{
        const existentes=new Set(fontes.listar(req.svcEmpresaId).map(f=>chaveFonte(f.url)).filter(Boolean)); let incluidos=0, repetidos=0;
        for(const item of itens){const url=chaveFonte(item?.url);if(!url)throw Object.assign(new Error('URL inválida.'),{status:400});if(existentes.has(url)){repetidos++;continue;}fontes.criar(req.svcEmpresaId,{sistema,nome:item.nome,url,observacao:item.descricao||'',ativa:false,enviarSemData:false});existentes.add(url);incluidos++;}
        return {incluidos,repetidos};
      }).immediate(); res.json(resultado);
    } catch(err) {tratar(res,err);}
  });
  app.get('/api/ia-service/noticias/configuracao', acesso, (req,res) => { try { res.set('Cache-Control', 'no-store').json(require('../services/noticias-politica').obter(req.svcEmpresaId)); } catch(err) { tratar(res,err); } });
  app.put('/api/ia-service/noticias/configuracao', acesso, admin, (req,res) => { try { res.json(require('../services/noticias-politica').salvar(req.svcEmpresaId,req.body?.periodoDias,req.body?.periodoChatDias)); } catch(err) { tratar(res,err); } });
  app.get('/api/ia-service/noticias/registros', acesso, (req, res) => {
    try {
      const offset = Math.max(0, Math.min(1000000, Number.parseInt(req.query?.offset, 10) || 0));
      const rows = database.getDB().prepare(`SELECT r.id, r.fonte_id, r.url, r.titulo, r.conteudo, r.links_json, r.conteudo_limitado, r.ativa, r.publicada_em, r.publicada_data_hora, r.assunto, f.rede_social, r.aguarda_data, r.criado_em, r.atualizado_em, f.nome AS fonte, f.url AS fonte_url, f.sistema
        FROM noticias_registros r JOIN noticias_fontes f ON f.id=r.fonte_id AND f.empresa_id=r.empresa_id
        WHERE r.empresa_id=? ORDER BY (r.publicada_em IS NULL OR r.publicada_em = '') ASC, r.publicada_em DESC, r.atualizado_em DESC, r.id DESC LIMIT 200 OFFSET ?`).all(req.svcEmpresaId, offset);
      const { normalizar } = fontes.catalogoSistemas(req.svcEmpresaId);
      res.json(rows.map(({ links_json, ...r }) => ({ ...r, sistema: normalizar(r.sistema), publicacaoFormatada: formatarPublicacao(r.publicada_em, r.publicada_data_hora), links: JSON.parse(links_json), resumoCartao: resumoCartao(r.conteudo, r.titulo) })));
    } catch (err) { tratar(res, err); }
  });
  app.put('/api/ia-service/noticias/registros/:id/assunto', acesso, (req, res) => {
    const id = Number(req.params.id), assunto = req.body?.assunto, empresa = req.svcEmpresaId;
    if (!Number.isSafeInteger(id) || id < 1 || !['tecnico', 'marketing'].includes(assunto)) return res.status(400).json({ error: 'Notícia ou assunto inválido.' });
    try {
      const db = database.getDB();
      const alterado = db.transaction(() => {
        const noticia = db.prepare(`SELECT r.hash,r.publicada_em,f.enviar_sem_data
          FROM noticias_registros r JOIN noticias_fontes f ON f.empresa_id=r.empresa_id AND f.id=r.fonte_id
          WHERE r.empresa_id=? AND r.id=? AND r.ativa=1 AND r.assunto='revisao' AND f.rede_social<>''`).get(empresa, id);
        if (!noticia) return false;
        const agora = new Date().toISOString();
        db.prepare('UPDATE noticias_registros SET assunto=?,assunto_revisado=1,atualizado_em=? WHERE empresa_id=? AND id=?').run(assunto, agora, empresa, id);
        const politica = require('../services/noticias-politica');
        if (politica.avaliar(noticia.publicada_em, politica.obter(empresa).periodoDias, !!noticia.enviar_sem_data) === 'permitida') {
          agendas.enfileirar(db, empresa, id, noticia.hash, agora);
        }
        return true;
      }).immediate();
      if (!alterado) return res.status(404).json({ error: 'Notícia ativa aguardando revisão não encontrada.' });
      res.json({ assunto });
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
      const sistemas = Array.isArray(req.body?.sistemas) ? [...new Set(req.body.sistemas.map(s => String(s || '').trim()).filter(Boolean))] : [];
      if (req.body?.sistemas !== undefined && !Array.isArray(req.body.sistemas)) return res.status(400).json({ error: 'Seleção de sistemas inválida.' });
      if(!todas && (!/^\d{4}-\d{2}-\d{2}$/.test(inicio)||!/^\d{4}-\d{2}-\d{2}$/.test(fim)||inicio>fim||Number.isNaN(Date.parse(inicio))||Number.isNaN(Date.parse(fim)))) return res.status(400).json({error:'Informe um período válido ou escolha todas as notícias.'});
      const db=database.getDB(), empresa=req.svcEmpresaId;
      const resultado=db.transaction(()=>{
        if(db.prepare('SELECT 1 FROM noticias_travas WHERE empresa_id=? AND expira_em>? LIMIT 1').get(empresa,new Date().toISOString())) throw Object.assign(new Error('Aguarde a coleta em andamento antes de limpar.'),{status:409});
        if(db.prepare("SELECT 1 FROM noticias_agenda_envios WHERE empresa_id=? AND situacao='enviando' LIMIT 1").get(empresa)) throw Object.assign(new Error('Aguarde o envio em andamento antes de limpar.'),{status:409});
        if(db.prepare("SELECT 1 FROM noticias_agenda_execucao_entregas WHERE empresa_id=? AND situacao='enviando' LIMIT 1").get(empresa)) throw Object.assign(new Error('Aguarde o teste ou envio em andamento antes de limpar.'),{status:409});
        const filtros=['r.empresa_id=?'];
        const params=[empresa];
        if (sistemas.length) {
          filtros.push('f.sistema IN (SELECT value FROM json_each(?))');
          params.push(JSON.stringify(fontes.catalogoSistemas(empresa).originais(sistemas)));
        }
        if(!todas) { filtros.push('r.publicada_em BETWEEN ? AND ?'); params.push(inicio,fim); }
        const registros=db.prepare(`SELECT r.id,r.fonte_id,r.url FROM noticias_registros r JOIN noticias_fontes f ON f.id=r.fonte_id AND f.empresa_id=r.empresa_id WHERE ${filtros.join(' AND ')}`).all(...params);
        const fila=db.prepare('UPDATE noticias_fila SET verificado_em=NULL,ultimo_erro=NULL WHERE empresa_id=? AND fonte_id=? AND url=?');
        const pendentes=db.prepare("DELETE FROM noticias_agenda_envios WHERE empresa_id=? AND registro_id=? AND situacao='pendente'");
        const limpar=db.prepare('DELETE FROM noticias_registros WHERE empresa_id=? AND id=?');
        for(const r of registros) { fila.run(empresa,r.fonte_id,r.url); pendentes.run(empresa,r.id); limpar.run(empresa,r.id); }
        return registros.length;
      }).immediate();
      res.json({removidas:resultado});
    } catch(err) { tratar(res,err); }
  });
  app.post('/api/ia-service/noticias/registros/desativar', acesso, (req, res) => {
    try {
      const todas = req.body?.todas === true;
      const semData = req.body?.semData === true;
      const inicio = String(req.body?.inicio || '');
      const fim = String(req.body?.fim || '');
      const sistemas = Array.isArray(req.body?.sistemas) ? [...new Set(req.body.sistemas.map(s => String(s || '').trim()).filter(Boolean))] : [];
      if (req.body?.sistemas !== undefined && !Array.isArray(req.body.sistemas)) return res.status(400).json({ error: 'Seleção de sistemas inválida.' });
      const temPeriodo = Boolean(inicio || fim);
      if (!todas && !semData && !temPeriodo) return res.status(400).json({ error: 'Escolha ao menos uma opção para desativar.' });
      if (!todas && temPeriodo && (!/^\d{4}-\d{2}-\d{2}$/.test(inicio) || !/^\d{4}-\d{2}-\d{2}$/.test(fim) || inicio > fim || Number.isNaN(Date.parse(inicio)) || Number.isNaN(Date.parse(fim)))) {
        return res.status(400).json({ error: 'Informe um período válido para desativar.' });
      }
      const db = database.getDB(), empresa = req.svcEmpresaId;
      const desativadas = db.transaction(() => {
        const filtros = ['r.empresa_id=?', 'r.ativa=1'];
        const params = [empresa];
        if (sistemas.length) {
          filtros.push('f.sistema IN (SELECT value FROM json_each(?))');
          params.push(JSON.stringify(fontes.catalogoSistemas(empresa).originais(sistemas)));
        }
        if (!todas) {
          const conds = [];
          if (semData) conds.push("(r.publicada_em IS NULL OR r.publicada_em = '')");
          if (temPeriodo) { conds.push('r.publicada_em BETWEEN ? AND ?'); params.push(inicio, fim); }
          filtros.push(`(${conds.join(' OR ')})`);
        }
        const registros = db.prepare(`SELECT r.id FROM noticias_registros r JOIN noticias_fontes f ON f.id=r.fonte_id AND f.empresa_id=r.empresa_id WHERE ${filtros.join(' AND ')}`).all(...params);
        const desativar = db.prepare('UPDATE noticias_registros SET ativa=0 WHERE empresa_id=? AND id=?');
        const pendentes = db.prepare("DELETE FROM noticias_agenda_envios WHERE empresa_id=? AND registro_id=? AND situacao='pendente'");
        for (const r of registros) { desativar.run(empresa, r.id); pendentes.run(empresa, r.id); }
        return registros.length;
      }).immediate();
      res.json({ desativadas });
    } catch (err) { tratar(res, err); }
  });
  app.get('/api/ia-service/noticias/coletas', acessoColetas, (req, res) => {
    try { res.json(database.getDB().prepare('SELECT c.*,f.nome AS fonte,f.sistema FROM noticias_coletas c LEFT JOIN noticias_fontes f ON f.id=c.fonte_id AND f.empresa_id=c.empresa_id WHERE c.empresa_id=? ORDER BY c.id DESC LIMIT 100').all(req.svcEmpresaId)); }
    catch (err) { tratar(res, err); }
  });
  app.post(`${base}/:id/coletar`, acesso, admin, async (req, res) => {
    try {
      const resultado = await coleta.executar(req.svcEmpresaId, req.params.id);
      res.json(resultado);
    }
    catch (err) {
      if (!err.status) {
        const detalhe = String(err.message || 'falha de acesso').slice(0, 300).replace(/\.+$/, '');
        return res.status(502).json({ error: err.explicada
          ? `Não foi possível concluir a coleta: ${detalhe}.`
          : `Não foi possível concluir a coleta: ${detalhe}. Confira a disponibilidade e o acesso à fonte.` });
      }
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
  app.get('/api/ia-service/noticias/estado-executor', acessoAgenda, (req,res) => {
    try { const jobs=require('../../../../modules/jobs/repositorio'), sinal=jobs.estadoServico(), cfg=jobs.getConfigJobs(), agendasEmpresa=agendas.listar(req.svcEmpresaId); res.set('Cache-Control','no-store').json({ativo:sinal.ativo,modo:cfg.modo,pausadas:agendasEmpresa.filter(a=>jobs.pausa('ia-service.noticias',`${req.svcEmpresaId}:${a.id}`)).map(a=>a.id)}); } catch(err) { res.status(503).json({error:'Não foi possível consultar o executor de jobs.'}); }
  });
  app.get('/api/ia-service/noticias/agendas', acessoAgenda, (req,res) => {
    try {
      const itens=agendas.listar(req.svcEmpresaId), jobs=require('../../../../modules/jobs/repositorio');
      let pedidos,execucoes;
      try { pedidos=jobs.listarPedidosAbertos(); execucoes=jobs.listarExecucoesAbertas(); }
      catch (_) { return res.set('Cache-Control','no-store').json(itens.map(a=>({...a,estadoExecutor:'indisponivel'}))); }
      const job='ia-service.noticias';
      res.set('Cache-Control','no-store').json(itens.map(a=>{
        const instancia=`${req.svcEmpresaId}:${a.id}`;
        const emCurso=execucoes.some(e=>e.jobId===job&&e.instancia===instancia);
        const aguardando=pedidos.some(p=>p.jobId===job&&p.instancia===instancia&&p.tipo==='executar');
        const ultima=jobs.ultimaExecucao(job,instancia);
        const usaJob=ultima?.inicio && (!a.ultimaExecucaoEm || ultima.inicio>a.ultimaExecucaoEm);
        const estadoJob={ok:'concluida',aviso:'aviso',erro:'erro',timeout:'erro',interrompido:'interrompida'};
        return {...a,...(usaJob?{ultimaExecucaoEm:ultima.inicio,ultimoStatus:ultima.fim?(estadoJob[ultima.resultado]||ultima.resultado||'concluida'):'executando'}:{}),estadoExecutor:emCurso?'executando':aguardando?'aguardando':null};
      }));
    } catch (err) { tratar(res,err); }
  });
  app.get('/api/ia-service/noticias/fila-pendente', acessoAgenda, async (req,res) => {
    try {
      const agendaId=req.query?.agenda_id ? Number(req.query.agenda_id) : null;
      if(agendaId!==null && (!Number.isSafeInteger(agendaId)||agendaId<1)) return res.status(400).json({error:'Agendamento inválido.'});
      if(agendaId!==null) agendas.obter(req.svcEmpresaId,agendaId);
      const itens=database.getDB().prepare(`SELECT e.rowid AS fila_id,e.agenda_id,a.nome AS agenda,a.ativa AS agenda_ativa,e.registro_id,r.titulo,f.sistema,e.tipo,e.nome,e.destino,e.atualizado_em
        FROM noticias_agenda_envios e JOIN noticias_agendas a ON a.empresa_id=e.empresa_id AND a.id=e.agenda_id
        JOIN noticias_registros r ON r.empresa_id=e.empresa_id AND r.id=e.registro_id
        JOIN noticias_fontes f ON f.empresa_id=r.empresa_id AND f.id=r.fonte_id
        WHERE e.empresa_id=? AND e.situacao='pendente' AND a.excluida=0 AND (? IS NULL OR e.agenda_id=?) ORDER BY e.atualizado_em,e.registro_id LIMIT 501`).all(req.svcEmpresaId,agendaId,agendaId);
      const empresa=req.svcEmpresaId, db=database.getDB();
      const mensagens=db.prepare(`SELECT d.mensagem_id,d.agenda_id,a.nome AS agenda,a.ativa AS agenda_ativa,d.registro_id,d.noticia AS titulo,d.destinatario AS nome,d.tipo,d.atualizado_em,f.sistema
        FROM noticias_agenda_execucao_entregas d JOIN noticias_agendas a ON a.empresa_id=d.empresa_id AND a.id=d.agenda_id
        LEFT JOIN noticias_registros r ON r.empresa_id=d.empresa_id AND r.id=d.registro_id LEFT JOIN noticias_fontes f ON f.empresa_id=r.empresa_id AND f.id=r.fonte_id
        WHERE d.empresa_id=? AND d.mensagem_id IS NOT NULL AND d.situacao IN ('aceita','aguardando') AND a.excluida=0 AND (? IS NULL OR d.agenda_id=?)
        GROUP BY d.mensagem_id ORDER BY d.atualizado_em LIMIT 61`).all(empresa,agendaId,agendaId);
      let aviso=null, itensTalk=[];
      if(mensagens.length) { try {
        const estados=await require('../services/iatalk-envio-service').situacaoDasMensagens(empresa,mensagens.slice(0,60).map(m=>m.mensagem_id));
        itensTalk=mensagens.slice(0,60).filter(m=>['aceita','aguardando'].includes(estados[m.mensagem_id]?.estado)).map(m=>({...m,fila_id:`talk:${m.mensagem_id}`,etapa:'talk'}));
        const atualizar=db.prepare('UPDATE noticias_agenda_execucao_entregas SET situacao=?,detalhe=?,atualizado_em=? WHERE empresa_id=? AND mensagem_id=? AND situacao IN (\'aceita\',\'aguardando\')');
        db.transaction(()=>{for(const m of mensagens.slice(0,60)){const estado=estados[m.mensagem_id];if(estado&&['encaminhada','enviada','entregue','lida','falhou','desconhecida','cancelada'].includes(estado.estado)) atualizar.run(estado.estado,estado.detalhe||`Situação consultada: ${estado.estado}.`,new Date().toISOString(),empresa,m.mensagem_id);}}).immediate();
        if(mensagens.slice(0,60).some(m=>estados[m.mensagem_id]?.estado==='indisponivel')) aviso='Não foi possível consultar a situação de alguns envios. Confira a conexão e as permissões da aplicação.';
      } catch(e) { aviso=`Não foi possível consultar todos os envios pendentes: ${e.message}`; } }
      res.set('Cache-Control','no-store').json({itens:[...itens.slice(0,500).map(({destino,...item})=>({...item,lista_id:item.tipo==='lista_command'?destino:null})),...itensTalk],mais:itens.length>500||mensagens.length>60,aviso});
    } catch(err) { tratar(res,err); }
  });
  async function salvarAgenda(req,res) {
    try {
      const id=req.params.id ? Number(req.params.id) : null;
      if (req.params.id && (!Number.isSafeInteger(id) || id < 1)) return res.status(400).json({error:'Agendamento inválido.'});
      const anteriores=id ? agendas.obter(req.svcEmpresaId,id).grupos : [];
      if(Array.isArray(req.body?.grupos) && req.body.grupos.some(g=>typeof g!=='string'||(!g.startsWith('svc:')&&!anteriores.includes(g)))) return res.status(400).json({error:'Selecione somente listas cadastradas no IA Service.'});
      if (Array.isArray(req.body?.grupos) && req.body.grupos.some(g=>!anteriores.includes(g))) {
        const disponiveis=require('../services/listas-destinatarios-service').listar(req.svcEmpresaId).filter(g=>g.ativa);
        const ids=new Set(disponiveis.map(g=>`svc:${g.id}`));
        if(req.body.grupos.some(g=>!anteriores.includes(g)&&!ids.has(g))) return res.status(400).json({error:'Lista inválida ou indisponível nesta empresa.'});
      }
      res.json(agendas.salvar(req.svcEmpresaId,id,req.body||{}));
    } catch(err) { tratar(res,err); }
  }
  app.post('/api/ia-service/noticias/agendas', acessoAgenda, salvarAgenda);
  app.get('/api/ia-service/noticias/agendas/fontes', acessoAgenda, (req, res) => {
    try {
      res.json(fontes.listar(req.svcEmpresaId).map(({id, sistema, nome, ativa, opcoes}) => ({id, sistema, nome, ativa, opcoes})));
    } catch (err) { tratar(res, err); }
  });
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
    try {
      const agenda = agendas.obter(req.svcEmpresaId, Number(req.params.id));
      const filtro = selecaoFontes.filtroNoticias(agenda);
      const rows = database.getDB().prepare(`SELECT r.id,r.fonte_id,r.titulo,f.sistema
        FROM noticias_registros r JOIN noticias_fontes f ON f.empresa_id=r.empresa_id AND f.id=r.fonte_id
        WHERE r.empresa_id=? AND r.ativa=1 AND (${filtro.sql}) ORDER BY r.id DESC LIMIT 200`)
        .all(req.svcEmpresaId, ...filtro.parametros);
      res.json(rows);
    } catch (err) { tratar(res, err); }
  });
  app.post('/api/ia-service/noticias/agendas/:id/testar-noticia', acessoAgenda, async (req,res) => {
    try { const id=Number(req.params.id), noticia=Number(req.body?.registroId); if(!Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(noticia)||noticia<1) return res.status(400).json({error:'Agendamento ou notícia inválida.'}); res.json(await agendas.testarNoticia(req.svcEmpresaId,id,noticia)); } catch(err) { tratar(res,err); }
  });
  app.post('/api/ia-service/noticias/fila-pendente/remover', acessoAgenda, (req,res) => {
    try {
      const ids=req.body?.ids, agendaId=Number(req.body?.agendaId);
      if(!Number.isSafeInteger(agendaId)||agendaId<1||!Array.isArray(ids)||!ids.length||ids.length>500||ids.some(id=>!Number.isSafeInteger(id)||id<1)) return res.status(400).json({error:'Seleção de pendências inválida.'});
      agendas.obter(req.svcEmpresaId,agendaId);
      const db=database.getDB(), atualizar=db.prepare("UPDATE noticias_agenda_envios SET situacao='cancelado',erro='Removida da fila pelo usuário.',atualizado_em=? WHERE rowid=? AND empresa_id=? AND agenda_id=? AND situacao='pendente'");
      const removidas=db.transaction(()=>[...new Set(ids)].reduce((n,id)=>n+atualizar.run(new Date().toISOString(),id,req.svcEmpresaId,agendaId).changes,0)).immediate();
      res.json({removidas,naoRemovidas:new Set(ids).size-removidas});
    } catch(err) { tratar(res,err); }
  });
  app.post('/api/ia-service/noticias/fila-pendente/cancelar-mensagem', acessoAgenda, async (req,res) => {
    try {
      const empresa=req.svcEmpresaId, agendaId=Number(req.body?.agendaId), id=req.body?.mensagemId;
      if(!Number.isSafeInteger(agendaId)||agendaId<1||typeof id!=='string'||!/^msg_[A-Za-z0-9_-]+$/.test(id)) return res.status(400).json({error:'Seleção de envio inválida.'});
      agendas.obter(empresa,agendaId); const db=database.getDB();
      if(!db.prepare('SELECT 1 FROM noticias_agenda_execucao_entregas WHERE empresa_id=? AND agenda_id=? AND mensagem_id=?').get(empresa,agendaId,id)) return res.status(404).json({error:'Envio não encontrado neste agendamento.'});
      await require('../services/iatalk-envio-service').cancelarMensagem(empresa,id);
      const agora=new Date().toISOString(), detalhe='Cancelada pelo usuário antes do encaminhamento ao WhatsApp.';
      db.transaction(()=>{db.prepare("UPDATE noticias_agenda_execucao_entregas SET situacao='cancelada',detalhe=?,atualizado_em=? WHERE empresa_id=? AND agenda_id=? AND mensagem_id=?").run(detalhe,agora,empresa,agendaId,id);db.prepare("UPDATE noticias_agenda_envios SET situacao='cancelado',erro=?,atualizado_em=? WHERE empresa_id=? AND agenda_id=? AND mensagem_id=?").run(detalhe,agora,empresa,agendaId,id);}).immediate();
      res.json({cancelada:true});
    } catch(err) { tratar(res,err); }
  });
  app.post('/api/ia-service/noticias/agendas/:id/historico/limpar', acessoAgenda, (req,res) => {
    try { const todos=req.body?.todas===true, valor=req.body?.execucaoId, limparFila=req.body?.limparFila ?? false; if(!todos && (!Number.isSafeInteger(valor)||valor<1)) return res.status(400).json({error:'Selecione uma execução ou todas.'}); res.json(agendas.limparHistorico(req.svcEmpresaId,Number(req.params.id),todos?null:valor,{limparFila})); } catch(err) { tratar(res,err); }
  });
  app.get('/api/ia-service/noticias/agendas/:id/historico', acessoAgenda, (req,res) => {
    try { const id=Number(req.params.id); agendas.obter(req.svcEmpresaId,id); const db=database.getDB(); const execucoes=db.prepare('SELECT id,inicio,fim,situacao,resumo FROM noticias_agenda_execucoes WHERE empresa_id=? AND agenda_id=? ORDER BY id DESC LIMIT 100').all(req.svcEmpresaId,id); const entregas=db.prepare('SELECT e.rowid AS fila_id,e.registro_id,e.tipo,e.nome,e.destino,e.situacao,e.mensagem_id,e.erro,e.atualizado_em,r.titulo AS noticia FROM noticias_agenda_envios e LEFT JOIN noticias_registros r ON r.empresa_id=e.empresa_id AND r.id=e.registro_id WHERE e.empresa_id=? AND e.agenda_id=? ORDER BY e.atualizado_em DESC LIMIT 100').all(req.svcEmpresaId,id).map(({destino,...e})=>({...e,lista_id:e.tipo==='lista_command'?destino:null})); const detalhes=db.prepare('SELECT execucao_id,registro_id,noticia,tipo,destinatario,situacao,mensagem_id,detalhe,atualizado_em,texto FROM noticias_agenda_execucao_entregas WHERE empresa_id=? AND agenda_id=? AND execucao_id IN (SELECT id FROM noticias_agenda_execucoes WHERE empresa_id=? AND agenda_id=? ORDER BY id DESC LIMIT 100) ORDER BY id DESC').all(req.svcEmpresaId,id,req.svcEmpresaId,id); res.json({execucoes,entregas,detalhes}); } catch(err) { tratar(res,err); }
  });
  app.post('/api/ia-service/noticias/agendas/:id/historico/fila/remover', acessoAgenda, (req,res) => {
    try {
      const empresa=req.svcEmpresaId,id=Number(req.params.id),ids=req.body?.ids;
      if(!Number.isSafeInteger(id)||id<1||!Array.isArray(ids)||!ids.length||ids.length>100||ids.some(x=>!Number.isSafeInteger(x)||x<1)) return res.status(400).json({error:'Seleção de registros inválida.'});
      agendas.obter(empresa,id); const db=database.getDB();
      const apagar=db.prepare("DELETE FROM noticias_agenda_envios WHERE rowid=? AND empresa_id=? AND agenda_id=? AND situacao IN ('entregue','lida','falhou','cancelado','cancelada','recusada')");
      const unicos=[...new Set(ids)],removidas=db.transaction(()=>unicos.reduce((n,row)=>n+apagar.run(row,empresa,id).changes,0)).immediate();
      res.json({removidas,naoRemovidas:unicos.length-removidas});
    } catch(err) { tratar(res,err); }
  });
  app.get('/api/ia-service/noticias/agendas/:id/execucoes/:execucao/mensagens', acessoAgenda, async (req,res) => {
    try {
      const empresa=req.svcEmpresaId,id=Number(req.params.id),execucao=Number(req.params.execucao); agendas.obter(empresa,id);
      const db=database.getDB(), linha=db.prepare('SELECT resumo FROM noticias_agenda_execucoes WHERE empresa_id=? AND agenda_id=? AND id=?').get(empresa,id,execucao);
      if(!linha) return res.status(404).json({error:'Execução não encontrada.'});
      const ids=new Set(db.prepare('SELECT mensagem_id FROM noticias_agenda_execucao_entregas WHERE empresa_id=? AND agenda_id=? AND execucao_id=? AND mensagem_id IS NOT NULL').all(empresa,id,execucao).map(x=>x.mensagem_id));
      try { const resumo=JSON.parse(linha.resumo); for(const obs of resumo.observacoes||[]) for(const m of String(obs).matchAll(/\((msg_[A-Za-z0-9_-]+)\)/g)) ids.add(m[1]); } catch(_) { /* histórico sem JSON */ }
      const talk=require('../services/iatalk-envio-service'), mensagens=[];
      const pedidoId = typeof req.query?.mensagemId === 'string' ? req.query.mensagemId.trim() : '';
      const alvoIds = pedidoId ? (ids.has(pedidoId) ? [pedidoId] : []) : [...ids].slice(0,30);
      for(const msg of alvoIds) { try { mensagens.push(await talk.detalheMensagem(empresa,msg)); } catch(_) { mensagens.push({id:msg,indisponivel:true}); } }
      res.set('Cache-Control','no-store').json({mensagens});
    } catch(err) { tratar(res,err); }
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
    try { const listas=require('../services/listas-destinatarios-service').listar(req.svcEmpresaId).filter(l=>l.ativa); res.json(listas.map(l=>({...l,id:`svc:${l.id}`}))); } catch (err) { tratar(res,err); }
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
  app.put(`${base}/situacao-em-lote`, acesso, admin, (req,res) => {
    try { res.json(fontes.alterarSituacaoEmLote(req.svcEmpresaId,req.body?.ativa)); } catch(err) { tratar(res,err); }
  });
  app.put(`${base}/:id/situacao`, acesso, admin, (req,res) => {
    try { const fonte=fontes.alterarSituacao(req.svcEmpresaId,req.params.id,req.body?.ativa); if(!fonte)return res.status(404).json({error:'Fonte não encontrada.'}); res.json(fonte); } catch(err) { tratar(res,err); }
  });
  app.put(`${base}/:id`, acesso, admin, (req, res) => {
    try {
      const fonte = fontes.atualizar(req.svcEmpresaId, req.params.id, req.body || {});
      if (!fonte) return res.status(404).json({ error: 'Fonte não encontrada.' });
      res.json(fonte);
    } catch (err) { tratar(res, err); }
  });
  app.delete(`${base}/:id`, acesso, admin, (req, res) => {
    try {
      const removida = fontes.excluir(req.svcEmpresaId, req.params.id);
      if (!removida) return res.status(404).json({ error: 'Fonte não encontrada.' });
      res.json({ excluida: true, id: removida.id });
    } catch (err) { tratar(res, err); }
  });

  // ── Publicação em Redes Sociais (Instagram & LinkedIn) ─────────────────────
  const crypto = require('crypto');
  const postService = require('../services/noticias-post-service');
  const socialService = require('../services/noticias-social-service');
  const redesRepo = require('../repositories/noticias-redes-repository');
  const modelosArteRepo = require('../repositories/noticias-modelos-repository');
  const arteGrupos = require('../services/noticias-arte-grupos');

  // Opções da arte por grupo, usadas igualmente na prévia e na publicação.
  // O tema é sempre a escolha do usuário; o modelo personalizado só fornece logos, textos padrão e cor de destaque.
  function opcoesArteDaRequisicao(req, reg, modelo) {
    const corpo = req.body || {};
    const conteudo = arteGrupos.normalizarConteudoArte(corpo.conteudoArte) || {};
    // Campos antigos da tela (chamada, rodapé) continuam aceitos quando o conteúdo não os traz.
    for (const campo of ['chamada', 'rodapeTitulo', 'rodapeTexto', 'titulo']) {
      if (conteudo[campo] === undefined && corpo[campo] !== undefined && String(corpo[campo]).trim()) {
        conteudo[campo] = String(corpo[campo]).trim().slice(0, arteGrupos.LIMITES_CONTEUDO[campo]);
      }
    }
    const grupo = arteGrupos.normalizarGrupo(corpo.conteudoArte?.grupo || corpo.grupo || modelo?.grupo || corpo.perfilPost || corpo.estilo);
    return {
      grupo,
      tema: corpo.tema === 'escuro' ? 'escuro' : 'claro',
      sistema: reg.sistema,
      conteudo,
      titulo: String(corpo.titulo ?? reg.titulo ?? '').trim(),
      resumo: String(corpo.resumo ?? reg.conteudo ?? '').trim(),
      dataLabel: reg.publicada_em,
      fonteNome: reg.fonte_nome,
      modelo,
    };
  }

  app.get('/api/ia-service/noticias/grupos-arte', acesso, (req, res) => {
    res.set('Cache-Control', 'no-store').json({
      grupos: arteGrupos.listarGruposPublicos(),
      textosComuns: arteGrupos.TEXTOS_COMUNS,
      limites: arteGrupos.LIMITES_CONTEUDO,
    });
  });
  const statesOauthLinkedin = new Map();

  function obterRegistroNoticia(empresaId, id) {
    const db = database.getDB();
    const row = db.prepare(`
      SELECT r.id, r.empresa_id, r.fonte_id, f.sistema AS sistema, r.url, r.titulo, r.conteudo, r.publicada_em, f.nome AS fonte_nome
      FROM noticias_registros r
      LEFT JOIN noticias_fontes f ON f.id = r.fonte_id AND f.empresa_id = r.empresa_id
      WHERE r.empresa_id = ? AND r.id = ?
    `).get(empresaId, Number(id));
    if (!row) throw Object.assign(new Error('Notícia não encontrada.'), { status: 404 });
    return row;
  }

  function resolverUrlBase(req) {
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim().toLowerCase();
    let host = String(req.headers['x-forwarded-host'] || req.get('host') || '').split(',')[0].trim();
    if (proto === 'https') host = host.replace(/:443$/, '');
    if (proto === 'http') host = host.replace(/:80$/, '');
    return host ? `${proto}://${host}` : '';
  }

  // Rota pública efêmera (sem sessão) para a Meta Graph API baixar a imagem no momento do post
  app.get('/api/ia-service/noticias/midia-publica/:token.png', (req, res) => {
    const buf = socialService.obterMidiaTemporaria(req.params.token);
    if (!buf) return res.status(404).end();
    res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }).send(buf);
  });

  app.get('/api/ia-service/noticias/redes/config', acesso, (req, res) => {
    try {
      res.set('Cache-Control', 'no-store').json({
        config: redesRepo.obterConfigPublica(req.svcEmpresaId),
        historico: redesRepo.listarPublicacoes(req.svcEmpresaId, 50),
        publicadasPorRegistro: redesRepo.mapearRedesPorRegistro(req.svcEmpresaId),
      });
    } catch (err) { tratar(res, err); }
  });

  app.put('/api/ia-service/noticias/redes/instagram', acesso, (req, res) => {
    try {
      const config = redesRepo.salvarConfigInstagram(req.svcEmpresaId, req.body || {});
      res.json({ config });
    } catch (err) { tratar(res, err); }
  });

  app.post('/api/ia-service/noticias/redes/instagram/testar', acesso, async (req, res) => {
    try {
      const resultado = await socialService.testarInstagram(req.svcEmpresaId);
      res.json({ ...resultado, config: redesRepo.obterConfigPublica(req.svcEmpresaId) });
    } catch (err) { tratar(res, err); }
  });

  app.put('/api/ia-service/noticias/redes/linkedin', acesso, (req, res) => {
    try {
      const config = redesRepo.salvarConfigLinkedin(req.svcEmpresaId, req.body || {});
      res.json({ config });
    } catch (err) { tratar(res, err); }
  });

  app.get('/api/ia-service/noticias/redes/linkedin/autorizar', acesso, (req, res) => {
    try {
      const cfg = redesRepo.obterConfigBruta(req.svcEmpresaId);
      const urlBase = (cfg?.url_publica_base || resolverUrlBase(req)).replace(/\/+$/, '');
      const redirectUri = `${urlBase}/api/ia-service/noticias/redes/linkedin/callback`;
      const state = crypto.randomBytes(20).toString('hex');
      const timer = setTimeout(() => statesOauthLinkedin.delete(state), 10 * 60 * 1000);
      if (typeof timer.unref === 'function') timer.unref();
      statesOauthLinkedin.set(state, { empresaId: req.svcEmpresaId, redirectUri, timer });
      const authUrl = socialService.gerarUrlAutorizacaoLinkedin(req.svcEmpresaId, redirectUri, state);
      res.json({ authUrl, redirectUri });
    } catch (err) { tratar(res, err); }
  });

  app.get('/api/ia-service/noticias/redes/linkedin/callback', async (req, res) => {
    const state = String(req.query?.state || '');
    const code = String(req.query?.code || '');
    const erro = String(req.query?.error_description || req.query?.error || '');
    const sessao = statesOauthLinkedin.get(state);
    if (sessao?.timer) clearTimeout(sessao.timer);
    statesOauthLinkedin.delete(state);

    if (!sessao || !code || erro) {
      const msg = encodeURIComponent(erro || 'Autorização do LinkedIn cancelada ou expirada.');
      return res.redirect(`/app/ia-service/noticias.html?aba=redes&linkedinErro=${msg}`);
    }
    try {
      await socialService.trocarCodigoLinkedin(sessao.empresaId, code, sessao.redirectUri);
      return res.redirect('/app/ia-service/noticias.html?aba=redes&linkedin=ok');
    } catch (err) {
      const msg = encodeURIComponent(err.message || 'Falha ao concluir autorização do LinkedIn.');
      return res.redirect(`/app/ia-service/noticias.html?aba=redes&linkedinErro=${msg}`);
    }
  });

  app.get('/api/ia-service/noticias/modelos-arte', acesso, (req, res) => {
    try {
      res.set('Cache-Control', 'no-store').json({ modelos: modelosArteRepo.listar(req.svcEmpresaId) });
    } catch (err) { tratar(res, err); }
  });

  app.post('/api/ia-service/noticias/modelos-arte', acesso, (req, res) => {
    try {
      res.status(201).json({ modelo: modelosArteRepo.criar(req.svcEmpresaId, req.body || {}) });
    } catch (err) { tratar(res, err); }
  });

  app.put('/api/ia-service/noticias/modelos-arte/:id', acesso, (req, res) => {
    try {
      const modelo = modelosArteRepo.atualizar(req.svcEmpresaId, req.params.id, req.body || {});
      if (!modelo) return res.status(404).json({ error: 'Modelo de arte não encontrado.' });
      res.json({ modelo });
    } catch (err) { tratar(res, err); }
  });

  app.delete('/api/ia-service/noticias/modelos-arte/:id', acesso, (req, res) => {
    try {
      if (!modelosArteRepo.excluir(req.svcEmpresaId, req.params.id)) {
        return res.status(404).json({ error: 'Modelo de arte não encontrado.' });
      }
      res.json({ excluido: true });
    } catch (err) { tratar(res, err); }
  });

  app.post('/api/ia-service/noticias/modelos-arte/previa', acesso, async (req, res) => {
    try {
      const m = req.body || {};
      const sistema = m.sistema === 'SoftExpert Suite' ? 'SoftExpert Suite' : 'TOTVS Protheus';
      const { png, regioes } = await postService.renderizarArteComRegioes({
        sistema,
        tema: m.temaBase === 'escuro' ? 'escuro' : 'claro',
        grupo: arteGrupos.normalizarGrupo(m.grupo || m.perfilPost || m.estilo),
        titulo: sistema === 'SoftExpert Suite'
          ? 'SoftExpert Suite 2.2.3: novidades de Gamificação'
          : 'Atualização obrigatória de artefatos a partir de 07/12/2026',
        resumo: 'Exemplo visual do bloco 01: o que mudou na atualização e qual o contexto técnico.\n\nExemplo do bloco 02: na prática, o que sua equipe precisa verificar ou ajustar no ambiente.',
        dataLabel: new Date().toISOString().slice(0, 10),
        fonteNome: sistema === 'SoftExpert Suite' ? 'Release Notes SoftExpert' : 'Central de Atendimento TOTVS',
        modelo: m,
      });
      res.json({ imagemDataUri: `data:image/png;base64,${png.toString('base64')}`, regioes });
    } catch (err) { tratar(res, err); }
  });

  const tratarSocial = (res, erro, fallback) => {
    const status = [400, 404, 409, 502, 503].includes(erro.status) ? erro.status : 500;
    console.error('[IA Service] Erro em redes sociais:', erro);
    return res.status(status).json({ error: erro.message || fallback || 'Falha ao processar solicitação.' });
  };

  app.post('/api/ia-service/noticias/registros/:id/arte', acesso, async (req, res) => {
    try {
      const reg = obterRegistroNoticia(req.svcEmpresaId, req.params.id);
      const modeloId = req.body?.modeloId ? Number(req.body.modeloId) : null;
      const modelo = modeloId ? modelosArteRepo.obterPorId(req.svcEmpresaId, modeloId) : null;
      const opcoes = opcoesArteDaRequisicao(req, reg, modelo);
      const { png, regioes } = await postService.renderizarArteComRegioes(opcoes);
      res.json({
        sistema: postService.normalizarSistema(reg.sistema),
        tema: opcoes.tema,
        grupo: opcoes.grupo,
        titulo: opcoes.titulo,
        resumo: postService.resumirTexto(opcoes.resumo, 280),
        legendaPadrao: postService.gerarLegendaPadrao(reg),
        imagemDataUri: `data:image/png;base64,${png.toString('base64')}`,
        regioes,
      });
    } catch (err) { tratarSocial(res, err, 'Não foi possível gerar a arte da notícia.'); }
  });

  app.get('/api/ia-service/noticias/registros/:id/rascunho', acesso, (req, res) => {
    try {
      const reg = obterRegistroNoticia(req.svcEmpresaId, req.params.id);
      res.set('Cache-Control', 'no-store').json({
        rascunho: redesRepo.obterRascunho(req.svcEmpresaId, reg.id),
      });
    } catch (err) { tratarSocial(res, err, 'Não foi possível carregar o rascunho.'); }
  });

  app.put('/api/ia-service/noticias/registros/:id/rascunho', acesso, (req, res) => {
    try {
      const reg = obterRegistroNoticia(req.svcEmpresaId, req.params.id);
      const rascunho = redesRepo.salvarRascunho(req.svcEmpresaId, reg.id, req.body || {});
      res.json({ rascunho });
    } catch (err) { tratarSocial(res, err, 'Não foi possível salvar o rascunho.'); }
  });

  app.post('/api/ia-service/noticias/registros/:id/publicar-manual', acesso, (req, res) => {
    try {
      const reg = obterRegistroNoticia(req.svcEmpresaId, req.params.id);
      const tema = req.body?.tema === 'escuro' ? 'escuro' : 'claro';
      const titulo = String(req.body?.titulo ?? reg.titulo ?? '').trim();
      const resumo = String(req.body?.resumo ?? reg.conteudo ?? '').trim();
      const legenda = String(req.body?.legenda ?? '').trim();
      redesRepo.salvarRascunho(req.svcEmpresaId, reg.id, {
        tema,
        modeloId: req.body?.modeloId || null,
        titulo,
        resumo,
        legenda,
        conteudoArte: req.body?.conteudoArte,
      });
      const usuarioNome = req.session?.nome || req.session?.username || 'Marketing';
      const redeLabel = String(req.body?.rede || 'manual').trim() || 'manual';
      redesRepo.registrarPublicacao(req.svcEmpresaId, {
        registroId: reg.id,
        sistema: reg.sistema,
        titulo,
        tema,
        rede: redeLabel,
        situacao: 'publicado',
        usuarioNome,
      });
      res.json({
        ok: true,
        publicadasPorRegistro: redesRepo.mapearRedesPorRegistro(req.svcEmpresaId),
        historico: redesRepo.listarPublicacoes(req.svcEmpresaId, 50),
      });
    } catch (err) { tratarSocial(res, err, 'Não foi possível registrar a publicação manual.'); }
  });

  app.post('/api/ia-service/noticias/registros/avulso', acesso, (req, res) => {
    try {
      const db = database.getDB();
      const sistema = /softexpert/i.test(String(req.body?.sistema || '')) ? 'SoftExpert Suite' : 'TOTVS Protheus';
      const titulo = String(req.body?.titulo || '').trim().slice(0, 300);
      const conteudo = String(req.body?.conteudo || '').trim().slice(0, 100000);
      const urlRaw = String(req.body?.url || '').trim();
      if (!titulo) return res.status(400).json({ error: 'Informe o título da notícia avulsa.' });
      if (urlRaw && !/^https:\/\/[^\s]+$/i.test(urlRaw)) {
        return res.status(400).json({ error: 'O link oficial deve começar com https://' });
      }
      const agora = new Date().toISOString();
      const hoje = agora.slice(0, 10);
      const urlFonte = sistema === 'SoftExpert Suite'
        ? 'https://avulso.iahub.local/softexpert'
        : 'https://avulso.iahub.local/protheus';

      let fonte = db.prepare('SELECT id FROM noticias_fontes WHERE empresa_id = ? AND url = ?').get(req.svcEmpresaId, urlFonte);
      if (!fonte) {
        const infoF = db.prepare(`
          INSERT INTO noticias_fontes (empresa_id, sistema, nome, url, observacao, ativa, enviar_sem_data, criado_em, atualizado_em)
          VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)
        `).run(req.svcEmpresaId, sistema, 'Publicação Avulsa (Marketing)', urlFonte, 'Fonte interna para notícias avulsas.', agora, agora);
        fonte = { id: infoF.lastInsertRowid };
      }

      const urlRegistro = urlRaw || `${urlFonte}/${crypto.randomBytes(8).toString('hex')}`;
      const hash = crypto.createHash('sha256').update(`${sistema}|${titulo}|${agora}`).digest('hex');
      const infoReg = db.prepare(`
        INSERT INTO noticias_registros (empresa_id, fonte_id, url, titulo, conteudo, links_json, hash, publicada_em, ativa, criado_em, atualizado_em)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `).run(
        req.svcEmpresaId,
        fonte.id,
        urlRegistro,
        titulo,
        conteudo || titulo,
        urlRaw ? JSON.stringify([{ titulo: 'Publicação oficial', url: urlRaw }]) : '[]',
        hash,
        hoje,
        agora,
        agora
      );

      const registro = obterRegistroNoticia(req.svcEmpresaId, infoReg.lastInsertRowid);
      res.status(201).json({ registro });
    } catch (err) { tratarSocial(res, err, 'Não foi possível criar a notícia avulsa.'); }
  });

  app.post('/api/ia-service/noticias/registros/:id/preparar-post', acesso, async (req, res) => {
    try {
      const reg = obterRegistroNoticia(req.svcEmpresaId, req.params.id);
      const dados = await postService.prepararPostComIA(req.svcEmpresaId, reg, req.body?.grupo || req.body?.perfilPost || 'boletim');
      res.json(dados);
    } catch (err) { tratarSocial(res, err, 'Não foi possível preparar o resumo da notícia.'); }
  });

  app.post('/api/ia-service/noticias/registros/:id/resumir-card', acesso, async (req, res) => {
    try {
      const reg = obterRegistroNoticia(req.svcEmpresaId, req.params.id);
      const blocos = await postService.gerarResumoCardComIA(req.svcEmpresaId, reg, req.body?.grupo || req.body?.perfilPost || 'boletim');
      res.json(blocos);
    } catch (err) { tratarSocial(res, err, 'Não foi possível resumir com IA.'); }
  });

  app.post('/api/ia-service/noticias/registros/:id/reescrever-legenda', acesso, async (req, res) => {
    try {
      const reg = obterRegistroNoticia(req.svcEmpresaId, req.params.id);
      const legenda = await postService.reescreverLegendaComIA(req.svcEmpresaId, reg, req.body?.legenda || '');
      res.json({ legenda });
    } catch (err) { tratarSocial(res, err, 'Não foi possível reescrever a legenda com IA.'); }
  });

  app.post('/api/ia-service/noticias/registros/:id/publicar-redes', acesso, async (req, res) => {
    try {
      const reg = obterRegistroNoticia(req.svcEmpresaId, req.params.id);
      const redes = Array.isArray(req.body?.redes) ? req.body.redes.filter(r => r === 'instagram' || r === 'linkedin') : [];
      if (!redes.length) return res.status(400).json({ error: 'Selecione ao menos uma rede social para publicar.' });
      const legenda = String(req.body?.legenda || '').trim();
      if (!legenda) return res.status(400).json({ error: 'Informe a legenda da publicação.' });

      const modeloId = req.body?.modeloId ? Number(req.body.modeloId) : null;
      const modelo = modeloId ? modelosArteRepo.obterPorId(req.svcEmpresaId, modeloId) : null;
      const opcoes = opcoesArteDaRequisicao(req, reg, modelo);
      const { tema } = opcoes;
      const titulo = opcoes.conteudo.titulo || opcoes.titulo;
      const bufferPng = await postService.renderizarImagemPng(opcoes);

      const usuarioNome = req.session?.nome || req.session?.username || 'Marketing';
      const urlFallback = resolverUrlBase(req);
      const resultados = [];

      for (const rede of redes) {
        try {
          const pub = rede === 'instagram'
            ? await socialService.publicarNoInstagram(req.svcEmpresaId, { bufferPng, legenda, urlPublicaFallback: urlFallback })
            : await socialService.publicarNoLinkedin(req.svcEmpresaId, { bufferPng, legenda, titulo });
          redesRepo.registrarPublicacao(req.svcEmpresaId, {
            registroId: reg.id,
            sistema: reg.sistema,
            titulo,
            tema,
            rede,
            situacao: 'publicado',
            postIdExterno: pub.postId,
            urlPost: pub.urlPost,
            usuarioNome,
          });
          resultados.push({ rede, ok: true, postId: pub.postId, urlPost: pub.urlPost });
        } catch (erroRede) {
          redesRepo.registrarPublicacao(req.svcEmpresaId, {
            registroId: reg.id,
            sistema: reg.sistema,
            titulo,
            tema,
            rede,
            situacao: 'erro',
            erro: erroRede.message,
            usuarioNome,
          });
          resultados.push({ rede, ok: false, error: erroRede.message });
        }
      }

      res.json({
        resultados,
        publicadasPorRegistro: redesRepo.mapearRedesPorRegistro(req.svcEmpresaId),
        historico: redesRepo.listarPublicacoes(req.svcEmpresaId, 50),
      });
    } catch (err) { tratar(res, err); }
  });
};
