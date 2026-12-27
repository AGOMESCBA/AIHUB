'use strict';

// Tela e API da Central de APIs (IA Gestão). Só administrador do IAHub.
const path = require('node:path');
const catalogo = require('./catalogo');
const banco = require('./banco');
const executor = require('./executor');
const recruit = require('./recruit');
const proprias = require('./proprias');
const consultas = require('./consultas');
const publicacoes = require('./publicacoes');
const chaves = require('./chaves');
const prontidao = require('./prontidao');
const porta = require('./porta-banco');
const limites = require('./limites');
const empresasDb = require('../empresas/database');
const { registrarAuditoria } = require('../auth/database');

const API = '/api/iahub/central-apis';

function registrar(app, { requireAuth, requireAdmin, requireAdminPage }) {
  const tela = path.join(__dirname, '../../frontend/central-apis');
  const arquivos = { '': path.join(tela, 'index.html'), '/tela.js': path.join(tela, 'tela.js'), '/tela.css': path.join(tela, 'tela.css'), '/grade.js': path.join(__dirname, '../../../IA Service/frontend/j2a/assets/grade-agrupamento.js') };
  for (const [sufixo, arquivo] of Object.entries(arquivos)) app.get(`/iahub/central-apis${sufixo}`, requireAdminPage, (_req, res) => res.sendFile(arquivo, { cacheControl: false }));

  const guarda = [requireAuth, requireAdmin, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }];
  // Cabeçalho próprio: um formulário de outro site não consegue enviar.
  const gravar = [...guarda, (req, res, next) => (req.get('X-IAHub-Central') === '1' && req.is('application/json') ? next() : res.status(403).json({ error: 'Pedido recusado. Recarregue a tela.' }))];
  const rota = (fn) => async (req, res) => {
    try { res.json(await fn(req)); } catch (err) {
      if (!err.status) console.error('[Central de APIs]', err);
      res.status(err.status || 500).json({ error: err.status ? err.message : 'Não foi possível concluir. Tente de novo.', ...(err.erros ? { erros: err.erros } : {}) });
    }
  };
  const empresa = (v) => { const id = Number(v || 0); if (!id || !empresasDb.buscarPorId(id)) throw Object.assign(new Error('Escolha uma empresa.'), { status: 400 }); return id; };
  const usuario = (req) => req.session?.user || 'desconhecido';
  const auditar = (req, acao, detalhes, empresaId = null) => registrarAuditoria({ usuario: usuario(req), acao, ip: req.ip, empresa_id: empresaId, detalhes });

  app.get(`${API}/dados`, guarda, rota(() => ({
    ...catalogo, FORA_DO_MAPA: undefined, piloto: executor.NATIVAS, cadastradas: banco.listar(),
    empresas: empresasDb.listar().map(e => ({ id: Number(e.id), nome: e.razao_social || `Empresa ${e.id}` })).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
  })));
  const telaChaves = (id) => ({ rotinas: chaves.ROTINAS, chaves: banco.listarChaves(), usos: banco.ultimosUsos(), pronto: prontidao.verificar(id) });
  app.get(`${API}/chaves`, guarda, rota((req) => telaChaves(req.query.empresa_id ? empresa(req.query.empresa_id) : 0)));
  app.get(`${API}/recruit`, guarda, rota((req) => ({ cadastros: recruit.cadastros(empresa(req.query.empresa_id)) })));
  app.get(`${API}/chamadas`, guarda, rota((req) => ({ chamadas: banco.chamadas(empresa(req.query.empresa_id)) })));
  app.get(`${API}/conexao`, guarda, rota((req) => banco.conexaoParaTela(req.query.api, empresa(req.query.empresa_id))));
  app.get(`${API}/versoes`, guarda, rota((req) => ({ versoes: banco.versoes(req.query.api) })));

  app.post(`${API}/chamadas/excluir`, gravar, rota((req) => {
    const id = empresa(req.body.empresa_id), excluidas = banco.excluirChamadas(id, req.body.ids);
    auditar(req, 'central_api_chamadas_excluir', `${excluidas} registro(s) do histórico de chamadas`, id);
    return { excluidas };
  }));
  app.post(`${API}/chave`, gravar, rota((req) => {
    const r = chaves.ROTINAS.find(x => x.id === req.body.rotina);
    if (!r) throw Object.assign(new Error('Rotina não encontrada.'), { status: 404 });
    const id = r.global ? 0 : empresa(req.body.empresa_id);
    banco.mudarChave(r.id, id, req.body.modo, usuario(req));
    auditar(req, 'central_api_chave', `${r.nome}: ${req.body.modo}`, id || null);
    return telaChaves(req.body.empresa_atual ? empresa(req.body.empresa_atual) : id);
  }));
  // ── Acessos: porta de entrada para sistemas de fora e limites de uso ──
  const apisDaPorta = () => new Map([...catalogo.APIS.filter(a => executor.ehNativa(a.id)).map(a => [a.id, { nome: a.nome, leitura: executor.nativaLeitura(a.id), situacao: 'ativa', listas: proprias.listasDe(a.id), custo: proprias.custo(a.id) }]), ...banco.listar().map(a => [a.id, { nome: a.nome, leitura: a.leitura, situacao: a.situacao }])]);
  const acessos = () => ({ ligada: porta.ligada(), limites: Object.entries(limites.LIMITES).map(([id, l]) => ({ id, ...l, valor: limites.valor(id) })), sistemas: porta.listar(), apis: [...apisDaPorta()].map(([id, a]) => ({ id, ...a })) });
  app.get(`${API}/acessos`, guarda, rota(acessos));
  app.post(`${API}/acessos/config`, gravar, rota((req) => {
    porta.configurar(req.body);
    auditar(req, 'central_api_porta', JSON.stringify({ ligada: req.body.ligada, limites: req.body.limites }));
    return acessos();
  }));
  app.post(`${API}/acessos/sistema`, gravar, rota((req) => {
    if (!req.body.id) empresa(req.body.empresa_id);
    const s = porta.salvar(req.body, usuario(req), apisDaPorta());
    auditar(req, 'central_api_sistema', `${s.nome}: ${s.modo}, ${s.apis.length} API(s), ${s.limite_minuto ?? 'sem limite'}/min, ${s.limite_dia ?? 'sem limite'}/dia, ${s.limite_ia_dia ?? 'sem'} tokens de IA/dia`, s.empresa_id);
    return { ...acessos(), id: s.id };
  }));
  app.post(`${API}/acessos/token`, gravar, rota((req) => {
    const s = porta.obter(req.body.id), token = req.body.cancelar === true ? porta.cancelarToken(s.id, usuario(req)) : porta.gerarToken(s.id, usuario(req));
    auditar(req, token ? 'central_api_token_gerado' : 'central_api_token_cancelado', s.nome, s.empresa_id);
    return { ...acessos(), id: s.id, ...(token ? { token } : {}) };
  }));
  app.post(`${API}/acessos/excluir`, gravar, rota((req) => {
    const s = porta.obter(req.body.id);
    porta.excluir(s.id);
    auditar(req, 'central_api_sistema_excluido', s.nome, s.empresa_id);
    return acessos();
  }));
  // ── Consultas prontas e publicações: sempre da empresa da aba ──
  const telaConsultas = (id) => ({ consultas: consultas.listar(id), tipos: consultas.TIPOS });
  app.get(`${API}/consultas`, guarda, rota((req) => telaConsultas(empresa(req.query.empresa_id))));
  app.post(`${API}/consultas/salvar`, gravar, rota((req) => {
    const id = empresa(req.body.empresa_id), c = consultas.salvar(id, req.body, usuario(req));
    auditar(req, 'central_api_consulta', `${c.nome} (${c.codigo}): ${c.ativa ? 'ligada' : 'desligada'}`, id);
    return { ...telaConsultas(id), id: c.id };
  }));
  app.post(`${API}/consultas/excluir`, gravar, rota((req) => {
    const id = empresa(req.body.empresa_id);
    consultas.excluir(id, req.body.id);
    auditar(req, 'central_api_consulta_excluida', String(req.body.id), id);
    return telaConsultas(id);
  }));
  app.get(`${API}/publicacoes`, guarda, rota((req) => ({ publicacoes: publicacoes.listar(empresa(req.query.empresa_id)) })));
  app.get(`${API}/publicacoes/imagem`, guarda, (req, res) => {
    try { res.type('png').set('X-Content-Type-Options', 'nosniff').send(publicacoes.imagem(empresa(req.query.empresa_id), req.query.id)); } catch (e) { res.status(e.status || 500).json({ error: 'Imagem não encontrada.' }); }
  });
  app.post(`${API}/publicacoes/decidir`, gravar, rota(async (req) => {
    const id = empresa(req.body.empresa_id), aprovar = req.body.aprovar === true;
    auditar(req, aprovar ? 'central_api_publicacao_aprovada' : 'central_api_publicacao_recusada', String(req.body.id), id);
    if (aprovar) await publicacoes.aprovar(id, req.body.id, usuario(req), { urlPublica: `${req.protocol}://${req.get('host')}` });
    else publicacoes.recusar(id, req.body.id, usuario(req));
    return { publicacoes: publicacoes.listar(id) };
  }));
  app.post(`${API}/salvar`, gravar, rota((req) => {
    const { id, definicao } = req.body;
    const a = id ? banco.alterar(id, { ...definicao, versao: req.body.versao }, usuario(req)) : banco.criar(definicao || {}, usuario(req));
    auditar(req, id ? 'central_api_alterada' : 'central_api_criada', `${a.nome} (${a.id}), versão ${a.versao}`);
    return a;
  }));
  app.post(`${API}/situacao`, gravar, rota((req) => {
    const a = banco.mudarSituacao(req.body.id, req.body.situacao, req.body.versao, usuario(req));
    auditar(req, 'central_api_situacao', `${a.nome} (${a.id}): ${a.situacao}`);
    return a;
  }));
  app.post(`${API}/excluir`, gravar, rota((req) => {
    banco.excluir(req.body.id);
    auditar(req, 'central_api_excluida', String(req.body.id));
    return { ok: true };
  }));
  app.post(`${API}/conexao`, gravar, rota((req) => {
    const id = empresa(req.body.empresa_id);
    const c = banco.salvarConexao(req.body.api, id, req.body, usuario(req));
    auditar(req, 'central_api_conexao', `${req.body.api}: ${new URL(c.base).host}`, id);
    return c;
  }));
  app.post(`${API}/previa`, gravar, rota((req) => executor.previa({ api: req.body.api, empresaId: req.body.definicao ? null : empresa(req.body.empresa_id), dados: req.body.dados || {}, definicao: req.body.definicao })));
  app.post(`${API}/testar`, gravar, rota(async (req) => {
    const id = empresa(req.body.empresa_id), api = String(req.body.api || '');
    if (!(executor.ehNativa(api) ? executor.nativaLeitura(api) : banco.obter(api).leitura) && req.body.confirmado !== true) throw Object.assign(new Error('Esta chamada grava no destino. Confirme antes de enviar.'), { status: 409 });
    auditar(req, 'central_api_teste', api, id);
    const r = await executor.executar({ api, empresaId: id, dados: req.body.dados || {}, origem: 'Teste na Central', usuario: usuario(req), teste: true });
    return { ...r, corpo: r.corpo.slice(0, 100000), cortado: r.corpo.length > 100000 };
  }));
}

module.exports = { registrar };
