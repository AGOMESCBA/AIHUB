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
    if (erro.status === 404 || erro.status === 409) return res.status(erro.status).json({ error: erro.message });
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
      if (!err.status) return res.status(502).json({ error: `Não foi possível concluir a coleta: ${String(err.message || 'falha de acesso').slice(0, 300)}. Confira o acesso à fonte e os certificados do servidor.` });
      tratar(res, err);
    }
  });
  app.get('/api/ia-service/noticias/agenda', acessoAgenda, (req, res) => {
    try { res.json(agenda.obter(req.svcEmpresaId)); } catch (err) { tratar(res, err); }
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
      res.json({ pessoas, grupos, gruposTalk });
    } catch (err) { tratar(res, err); }
  });
  app.post('/api/ia-service/noticias/envios/sincronizar', acessoAgenda, async (req, res) => {
    try { res.json(await agenda.sincronizarEntregas(req.svcEmpresaId)); } catch (err) { tratar(res, err); }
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
