// Skin do IAHub. A Aurora é uma camada (CSS + JS) sobre as mesmas telas da Clássica: aqui só se
// acrescentam duas linhas ao HTML. O login e a página inicial são sempre na Aurora; dentro dos sistemas vale
// a escolha de cada pessoa, e para quem está na Clássica o arquivo segue pelo caminho de sempre.
//
// Saídas de emergência: IAHUB_AURORA_DESLIGADA=1 no .env (todos voltam à Clássica após reiniciar) e
// ?skin=classica no endereço (só aquela abertura).
const fs = require('fs');
const path = require('path');
const dadosDoHub = require('./dados');
const catalogo = require('./catalogo');
const { SKINS } = dadosDoHub;
const pendencias = require('./pendencias');

const CHAVE = /^[a-z0-9-]{2,40}\|[A-Za-z0-9_-]{1,120}$/;
const desligada = () => process.env.IAHUB_AURORA_DESLIGADA === '1';
const ip = (req) => (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || 'desconhecido';

function vestir(html, tela) {
  const v = module.exports.versao;
  // Se um dos arquivos não chegar, a pessoa vai para a Clássica em vez de ficar sem cabeçalho.
  const linhas = `<script>function auroraFalhou(){var u=new URL(location.href);if(u.searchParams.get('skin')!=='classica'){u.searchParams.set('skin','classica');location.replace(u)}}</script>\n<link rel="stylesheet" href="/css/aurora.css?v=${v}" onerror="auroraFalhou()">\n<script src="/js/aurora.js?v=${v}" data-tela="${tela}" onerror="auroraFalhou()" defer></script>\n`;
  const i = html.indexOf('</head>');
  if (i < 0) return null;
  // Os atributos já vão no HTML para a tela não piscar na aparência antiga.
  return (html.slice(0, i) + linhas + html.slice(i)).replace('<html', `<html data-skin="aurora" data-au-tela="${tela}"`);
}

// Rotina escolhida na página inicial por quem usa a Clássica no sistema: só nessa abertura entra um script
// que clica nela no menu. O cookie dura um minuto e é apagado aqui.
const PEDIDO = /(?:^|;\s*)aurora_abrir=1(?:;|$)/;
function comPedido(html) {
  const i = html.indexOf('</head>');
  return i < 0 ? null : `${html.slice(0, i)}<script src="/js/aurora-pedido.js?v=${module.exports.versao}" defer></script>\n${html.slice(i)}`;
}

// O armazenamento entra por fora só para os testes usarem um arquivo próprio.
function criar(dados = dadosDoHub) {
// paginas: [{ rotas, tela, dirs, guarda }] · registrar ANTES das pastas estáticas.
function registrarPaginas(app, paginas) {
  for (const { rotas, tela, dirs, arquivo, guarda, soClassica } of paginas) {
    const fp = dirs.map((d) => path.join(d, arquivo)).find((p) => fs.existsSync(p));
    if (!fp) continue;
    app.get(rotas, (req, res, next) => {
      if (desligada() || req.query.skin === 'classica') return next();
      const entrada = tela === 'login' || tela === 'hub';
      const aurora = entrada || (!soClassica && !!req.session?.authenticated && dados.skinDe(req.session.user_id) === 'aurora');
      const pedido = !entrada && PEDIDO.test(req.headers.cookie || '');
      if (!aurora && !pedido) return next();
      const entregar = () => {
        let html = null;
        try { const original = fs.readFileSync(fp, 'utf8'); html = aurora ? vestir(original, tela) : comPedido(original); } catch (_) { /* segue na Clássica */ }
        if (!html) return next();
        if (pedido) res.append('Set-Cookie', 'aurora_abrir=; Path=/; Max-Age=0; SameSite=Lax');
        res.set('Cache-Control', 'no-cache, must-revalidate').type('html').send(html);
      };
      if (guarda) guarda(req, res, entregar); else entregar();
    });
  }
}

// Lembra a última empresa sem tocar na rota que seleciona a empresa.
function lembrarEmpresa(req, res, next) {
  res.on('finish', () => {
    if (res.statusCode !== 200 || !req.session?.user_id || !req.session.empresa_id) return;
    try { dados.lembrarEmpresa(req.session.user_id, req.session.empresa_id); } catch (e) { console.error('[aparencia] última empresa:', e.message); }
  });
  next();
}

// O número de um usuário excluído volta a ser usado: sem isto, o próximo cadastro herdaria as preferências.
function esquecerUsuario(req, res, next) {
  const id = req.method === 'DELETE' ? req.path.match(/^\/(\d+)\/?$/)?.[1] : null;
  if (id) res.on('finish', () => {
    if (res.statusCode !== 200) return;
    try { dados.esquecer(id); } catch (e) { console.error('[aparencia] usuário excluído:', e.message); }
  });
  next();
}

// Pessoas e acessos entra no menu do IA Gestão só na homologação local e para administrador: a pesquisa
// segue a mesma condição. Quando a rotina entrar no menu fixo, o catálogo já a traz e isto deixa de agir.
const PESSOAS = { chave: 'ia-admin|pessoas', sistema: 'ia-admin', nome: 'Pessoas e acessos', secao: 'Pessoas e acesso' };
const acessoLocal = (req) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host || '') && !req.headers['x-forwarded-for'] && !req.headers.forwarded;

function registrar(app, { requireAuth, requireAdmin, sistemasDb, permissoesDb, usuariosDb, crud, registrarAuditoria, pessoasLigado = require('../pessoas/rotas').habilitada }) {
  const auditar = (req, detalhes) => registrarAuditoria({ usuario: req.session.user, acao: 'aparencia_alterada', ip: ip(req), detalhes });
  const semCache = (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };
  const protegido = (fn) => (req, res) => {
    try { fn(req, res); } catch (e) {
      console.error('[aparencia]', e.message);
      res.status(500).json({ error: 'Não foi possível ler ou gravar as preferências de aparência.' });
    }
  };

  // Rotinas liberadas para a pessoa na empresa ativa, em todos os sistemas (pesquisa, favoritas, recentes).
  function liberadas(req) {
    const empresaId = Number(req.session.empresa_id || 0);
    if (!empresaId) return { sistemas: [], rotinas: [] };
    const sistemas = sistemasDb.listarDisponiveis(req.session.user_id, empresaId);
    const codigos = new Set(sistemas.map((s) => s.code));
    const admin = req.session.role === 'admin';
    const minhas = new Set(admin ? [] : permissoesDb.getRotinas(req.session.user_id, empresaId) || []);
    const rotinas = catalogo.rotinas().filter((r) => codigos.has(r.sistema) && (admin || (!r.somente_admin && minhas.has(r.permissao))));
    const lista = rotinas.map(({ chave, sistema, nome, secao }) => ({ chave, sistema, nome, secao }));
    if (admin && codigos.has('ia-admin') && acessoLocal(req) && pessoasLigado() && !lista.some((r) => r.chave === PESSOAS.chave)) lista.push(PESSOAS);
    return {
      sistemas: sistemas.map(({ code, name, description, image_url }) => ({ code, name, description, image_url })),
      rotinas: lista,
    };
  }

  app.get('/api/aparencia/minha', requireAuth, semCache, protegido((req, res) => {
    const d = dados.doUsuario(req.session.user_id);
    // Acesso retirado depois do último login: a empresa lembrada deixa de valer.
    const { empresas, role } = req.session;
    const pode = role === 'admin' || empresas === 'all' || (Array.isArray(empresas) && empresas.includes(d.ultima_empresa_id));
    if (!pode || !crud.buscarPorId('empresas', d.ultima_empresa_id)) d.ultima_empresa_id = null;
    if (desligada()) d.skin = 'classica';
    res.json({ ...d, pode_trocar: !desligada() && dados.trocaLivre(), ...liberadas(req) });
  }));

  // Troca feita pela própria pessoa: vale só para ela.
  app.put('/api/aparencia/minha', requireAuth, protegido((req, res) => {
    const skin = String(req.body?.skin || '');
    if (!SKINS.includes(skin)) return res.status(400).json({ error: 'Aparência inválida.' });
    if (desligada() || !dados.trocaLivre()) return res.status(403).json({ error: 'A troca de aparência não está liberada. Fale com o administrador.' });
    dados.definirSkin(req.session.user_id, skin);
    res.json({ ok: true, skin });
  }));

  app.put('/api/aparencia/favoritas', requireAuth, protegido((req, res) => {
    const chave = String(req.body?.chave || '');
    const marcada = req.body?.marcada === true;
    if (!CHAVE.test(chave)) return res.status(400).json({ error: 'Rotina inválida.' });
    if (marcada && !liberadas(req).rotinas.some((r) => r.chave === chave)) return res.status(403).json({ error: 'Rotina não liberada para você.' });
    dados.favoritar(req.session.user_id, chave, marcada);
    res.json({ favoritas: dados.doUsuario(req.session.user_id).favoritas });
  }));

  app.post('/api/aparencia/recentes', requireAuth, protegido((req, res) => {
    const chave = String(req.body?.chave || '');
    if (!CHAVE.test(chave) || !liberadas(req).rotinas.some((r) => r.chave === chave)) return res.status(400).json({ error: 'Rotina inválida.' });
    dados.lembrarRotina(req.session.user_id, chave, req.session.empresa_id);
    res.json({ ok: true });
  }));

  app.get('/api/aparencia/pendencias', requireAuth, semCache, protegido((req, res) => {
    const chaves = new Set(liberadas(req).rotinas.map((r) => r.chave));
    res.json(pendencias.listar({ empresaId: Number(req.session.empresa_id || 0), usuarioId: req.session.user_id, chaves }));
  }));

  // ── IA Gestão ────────────────────────────────────────────────────────────────
  app.get('/api/aparencia/skins', requireAuth, requireAdmin, semCache, protegido((_req, res) => {
    res.json({ troca_livre: dados.trocaLivre(), usuarios: dados.skins(), desligada: desligada() });
  }));

  app.put('/api/aparencia/skins/troca-livre', requireAuth, requireAdmin, protegido((req, res) => {
    if (typeof req.body?.livre !== 'boolean') return res.status(400).json({ error: 'Informe se a troca fica liberada.' });
    dados.liberarTroca(req.body.livre);
    auditar(req, `troca pelo usuário: ${req.body.livre ? 'liberada' : 'bloqueada'}`);
    res.json({ ok: true, troca_livre: req.body.livre });
  }));

  app.put('/api/aparencia/skins/:id', requireAuth, requireAdmin, protegido((req, res) => {
    const skin = String(req.body?.skin || '');
    const usuario = usuariosDb.buscarPorId(req.params.id);
    if (!usuario) return res.status(404).json({ error: 'Usuário não encontrado.' });
    if (!SKINS.includes(skin)) return res.status(400).json({ error: 'Aparência inválida.' });
    if (dados.doUsuario(usuario.id).skin !== skin) {
      dados.definirSkin(usuario.id, skin);
      auditar(req, `usuário ${usuario.id}: ${skin}`);
    }
    res.json({ ok: true, skin });
  }));
}

return { registrar, registrarPaginas, lembrarEmpresa, esquecerUsuario };
}

module.exports = { ...criar(), criar, vestir, versao: Date.now() };
