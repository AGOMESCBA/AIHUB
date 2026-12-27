'use strict';

// Modelo híbrido, parte 2 (esquema da PROVA, banco temporário, dados fictícios; sem WhatsApp):
//  - D11 decidida: a rotina Histórico de mensagens (talk-mensagens) consulta o histórico da empresa
//    inteira, inclusive de número individual (lista, detalhe, exportação, prévia, mídia), mas não
//    envia por ele; administrar números e autorizações depende da rotina Canais (talk-canais), que
//    vem dos direitos de acesso do IAHub (rotinas da sessão) ou do papel.
//  - Isolamento por empresa com o mesmo usuário e o mesmo número em duas empresas.
//  - Menu de setores só com os setores habilitados no número institucional.

const os = require('os');
const fs = require('fs');
const path = require('path');
const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-f5-'));
process.env.IA_TALK_DATA_DIR = pasta; // antes do config: mídias vão para a pasta do teste

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { criarApp } = require('../backend/servidor');
const { Atendimento } = require('../backend/atendimento/servico');
const sessoes = require('../backend/acesso/sessoes');
const { rotinasDaSessao } = require('../backend/acesso/papeis');
const atuacao = require('../backend/atuacao');
const mensagens = require('../backend/mensagens/repositorio');
const armazem = require('../backend/midias/armazem');
const { novoId, agora } = require('../backend/ids');

cifra.definirChaveParaTeste(crypto.randomBytes(32));
const PNG = Buffer.from('89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D49444154789C6360000002000154A24F5D0000000049454E44AE426082', 'hex');

let db; let servidor; let base; let atendimento;
let seq = 5565900003000;

test.before(async () => {
  db = abrirBanco({ arquivo: path.join(pasta, 'talk.db') });
  atuacao.aplicarEsquemaAtuacaoProva(db);
  atendimento = new Atendimento({ db });
  servidor = http.createServer(criarApp({ db, log: { error() {} }, atendimento, transportes: { whatsapp: async () => ({ ok: false }) } }));
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}`;
});
test.after(async () => {
  await new Promise(r => servidor.close(r));
  db.close();
  fs.rmSync(pasta, { recursive: true, force: true });
});

// ── Dados fictícios ─────────────────────────────────────────────────────────
const ir = (token) => async (caminho) => {
  const r = await fetch(`${base}/app/ia-talk/api/admin${caminho}`, { headers: { Cookie: `talk.sid=${token}` } });
  const tipo = r.headers.get('content-type') || '';
  return { status: r.status, corpo: tipo.includes('json') ? await r.json() : await r.text() };
};
function empresa(nome) {
  const id = novoId('empresa'); const t = agora();
  db.prepare('INSERT INTO empresas (id, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?)').run(id, nome, t, t);
  return id;
}
function usuario(nome) {
  const id = novoId('usuario'); const t = agora();
  db.prepare('INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?)').run(id, nome, String(seq++), t, t);
  return id;
}
// Pessoa com papel do Talk; rotinasHub = direitos liberados na IA Gestão do IAHub (sobrepõem o papel).
function pessoa(empresaId, usuarioId, papel, { rotinasHub = null } = {}) {
  const t = agora();
  if (!db.prepare('SELECT 1 FROM membros WHERE empresa_id = ? AND usuario_id = ?').get(empresaId, usuarioId)) {
    db.prepare('INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(novoId('membro'), empresaId, usuarioId, papel, t, t);
  }
  const token = sessoes.criar(db, { usuarioId, empresaId, origem: rotinasHub || papel !== 'atendente' ? 'hub' : 'telefone', rotinasHub });
  // Acesso montado como nas rotas: da sessão de verdade (rotinas do IAHub ou do papel).
  const s = sessoes.validar(db, token);
  const acesso = Atendimento.acessoDe(sessoes.contextoDaSessao(s), rotinasDaSessao(s));
  return { id: usuarioId, ir: ir(token), acesso };
}
function setor(empresaId, nome, membros = [], { menu = { aparece: true, ordem: 1, texto: null } } = {}) {
  const id = novoId('setor'); const t = agora();
  db.prepare('INSERT INTO setores (id, empresa_id, codigo, nome, menu, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, empresaId, `s-${id.slice(-6).toLowerCase()}`, nome, JSON.stringify(menu), t, t);
  for (const u of membros) db.prepare('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)').run(id, u);
  return id;
}
function canal(empresaId, setorId, { menu = null, numerosTeste = [] } = {}) {
  const id = novoId('canal'); const t = agora();
  db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em,
      envio_modo, recebimento_modo, numeros_teste, uso, atendimento_empresa_id, setor_padrao_id, menu)
    VALUES (?, ?, ?, ?, 'wweb', 'conectado', ?, 1, ?, ?, ?, 'teste', 'todos', ?, 'atendimento', ?, ?, ?)`)
    .run(id, empresaId, `Número ${id.slice(-4)}`, String(seq++), t, novoId('sessao'), t, t, JSON.stringify(numerosTeste), empresaId, setorId, menu ? JSON.stringify(menu) : null);
  return id;
}
function conversaCom(empresaId, canalId, setorId) {
  const ct = novoId('contato'); const t = agora();
  db.prepare('INSERT INTO contatos (id, empresa_id, telefone, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(ct, empresaId, String(seq++), 'Cliente', t, t);
  const id = novoId('conversa');
  db.prepare(`INSERT INTO conversas (id, empresa_id, protocolo, canal_id, contato_id, setor_id, aberta_em, atualizada_em)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, empresaId, `2026-${String(seq).slice(-6)}`, canalId, ct, setorId, t, t);
  return id;
}
const msg = (empresaId, canalId, texto) => mensagens.criar(db, { empresaId, canalId, origem: 'atendimento', destino: String(seq++), conteudo: texto });

// Empresa A: número individual do Davi e número institucional. Empresa B usa o mesmo número
// institucional (vínculo de integração) e tem a Bia também como membro.
function cenario() {
  const ea = empresa('Alfa'); const eb = empresa('Beta');
  const uAdm = usuario('Adm Alfa'); const uDavi = usuario('Davi'); const uBia = usuario('Bia'); const uAud = usuario('Auditor Alfa');
  const uAudB = usuario('Auditor Beta'); const uAdmB = usuario('Adm Beta');
  const adm = pessoa(ea, uAdm, 'admin_empresa');
  const davi = pessoa(ea, uDavi, 'atendente');
  const bia = pessoa(ea, uBia, 'atendente');
  const aud = pessoa(ea, uAud, 'auditor'); // rotinas: painel, mensagens, eventos, auditoria
  const biaB = pessoa(eb, uBia, 'atendente', { rotinasHub: ['talk-mensagens', 'talk-atendimento'] });
  const audB = pessoa(eb, uAudB, 'auditor');
  const admB = pessoa(eb, uAdmB, 'admin_empresa');
  const suporte = setor(ea, 'Suporte', [uDavi, uBia]);
  const ind = canal(ea, suporte);
  const inst = canal(ea, suporte);
  db.prepare('INSERT INTO canal_empresas (canal_id, empresa_id) VALUES (?, ?)').run(inst, eb);
  atuacao.definirNumero(db, adm.acesso, ind, { tipo: 'individual', titular_id: uDavi });
  return { ea, eb, adm, davi, bia, aud, biaB, audB, admB, suporte, ind, inst };
}

// ── Histórico de mensagens (D11) ────────────────────────────────────────────
test('Histórico: a rotina consulta tudo da empresa, inclusive número individual (lista, detalhe, exportação, prévia)', async () => {
  const c = cenario();
  const mInd = msg(c.ea, c.ind, 'Particular do número do Davi');
  const mInst = msg(c.ea, c.inst, 'Mensagem do número da empresa A');
  const mB = msg(c.eb, c.inst, 'Mensagem da empresa B pelo mesmo número');
  const lista = await c.aud.ir(`/mensagens?limite=50&canal_id=${c.ind}`);
  assert.equal(lista.status, 200);
  assert.deepEqual(lista.corpo.itens.map(m => m.id), [mInd.id]);
  assert.equal(lista.corpo.itens[0].previa, 'Particular do número do Davi');
  const det = await c.aud.ir(`/mensagens/${mInd.id}`);
  assert.equal(det.status, 200);
  assert.equal(det.corpo.texto, 'Particular do número do Davi');
  const csv = await c.aud.ir('/mensagens/exportar');
  assert.equal(csv.status, 200);
  assert.ok(csv.corpo.includes(mInd.id) && csv.corpo.includes(mInst.id));
  // Isolamento: a mensagem da B pelo mesmo número não aparece para a A, nem a da A para a B.
  assert.ok(!csv.corpo.includes(mB.id));
  assert.equal((await c.aud.ir(`/mensagens/${mB.id}`)).status, 404);
  const listaB = await c.audB.ir('/mensagens?limite=50');
  assert.deepEqual(listaB.corpo.itens.map(m => m.id), [mB.id]);
  assert.equal((await c.audB.ir(`/mensagens/${mInd.id}`)).status, 404);
  assert.ok(!(await c.audB.ir('/mensagens/exportar')).corpo.includes(mInd.id));
  // Mesmo usuário nas duas empresas: com o Histórico liberado na B pelo IAHub, vê só a B.
  const daBia = await c.biaB.ir('/mensagens?limite=50');
  assert.equal(daBia.status, 200);
  assert.deepEqual(daBia.corpo.itens.map(m => m.id), [mB.id]);
  // Sem a rotina, nada (a Bia na A é só atendente).
  assert.equal((await c.bia.ir('/mensagens')).status, 403);
});

test('Histórico não dá direito de enviar nem de abrir na Central o número individual', async () => {
  const c = cenario();
  const cv = conversaCom(c.ea, c.ind, c.suporte);
  const hist = pessoa(c.ea, usuario('Só Histórico e Central'), 'atendente', { rotinasHub: ['talk-mensagens', 'talk-atendimento'] });
  const cvRow = require('../backend/atendimento/repositorio').buscarConversa(db, c.ea, cv);
  assert.equal(atendimento.podeVer(hist.acesso, cvRow), false, 'Central segue a autorização por número');
  assert.throws(() => atendimento.responder(hist.acesso, cv, 'Oi'), (e) => e.codigo === 'nao_encontrado');
  assert.equal(atuacao.autorizacao(db, { empresaId: c.ea, canalId: c.ind, usuarioId: hist.id }).enviar, false);
});

test('Mídia de número individual: Histórico da empresa baixa; atendente sem autorização e outra empresa não', async () => {
  const c = cenario();
  const cv = conversaCom(c.ea, c.ind, c.suporte);
  const md = armazem.guardar(db, { empresaId: c.ea, canalId: c.ind, conversaId: cv, direcao: 'entrada', nome: 'foto.png', dados: PNG });
  assert.equal((await c.aud.ir(`/midias/${md.id}`)).status, 200);
  assert.equal((await c.bia.ir(`/midias/${md.id}`)).status, 404, 'do setor, mas sem autorização no número');
  assert.equal((await c.davi.ir(`/midias/${md.id}`)).status, 200, 'titular');
  assert.equal((await c.audB.ir(`/midias/${md.id}`)).status, 404, 'outra empresa');
  assert.equal((await c.biaB.ir(`/midias/${md.id}`)).status, 404, 'mesmo usuário, sessão da outra empresa');
});

test('Lote: quem tem o Histórico vê o resumo; sem ele, item de número individual vem restrito', async () => {
  const c = cenario();
  const cv = conversaCom(c.ea, c.ind, c.suporte);
  db.prepare('UPDATE conversas SET responsavel_id = ? WHERE id = ?').run(c.davi.id, cv);
  const comHist = await c.adm.ir(`/usuarios/${c.davi.id}/atendimentos-em-andamento`); // admin_empresa tem talk-mensagens
  assert.equal(comHist.corpo.itens[0].restrito, false);
  const semHist = pessoa(c.ea, usuario('Gestor sem Histórico'), 'atendente', { rotinasHub: ['talk-usuarios', 'talk-setores'] });
  const r = await semHist.ir(`/usuarios/${c.davi.id}/atendimentos-em-andamento`);
  assert.equal(r.status, 200);
  assert.equal(r.corpo.itens[0].restrito, true);
  assert.equal(r.corpo.itens[0].contato, null);
});

// ── Cadastro de números pela rotina Canais (IAHub) ──────────────────────────
test('autorizações por número dependem da rotina Canais da empresa da sessão (IAHub), não do papel', () => {
  const c = cenario();
  const uEva = usuario('Eva');
  const comCanais = pessoa(c.ea, uEva, 'atendente', { rotinasHub: ['talk-atendimento', 'talk-canais'] });
  assert.ok(atuacao.autorizar(db, comCanais.acesso, c.ind, c.bia.id, { pode_ver: true }));
  // Administrador do Talk com os direitos do IAHub SEM Canais: não administra números.
  const admSemCanais = pessoa(c.ea, usuario('Adm sem Canais'), 'admin_empresa', { rotinasHub: ['talk-usuarios', 'talk-mensagens'] });
  assert.throws(() => atuacao.autorizar(db, admSemCanais.acesso, c.ind, c.bia.id, { pode_ver: true }), (e) => e.codigo === 'sem_permissao');
  assert.throws(() => atuacao.definirNumero(db, admSemCanais.acesso, c.inst, { tipo: 'institucional' }), (e) => e.codigo === 'sem_permissao');
  // Rotina Canais liberada só na B: na A não vale (sessão da A sem ela); na B não alcança número da A.
  const evaB = pessoa(c.eb, uEva, 'atendente', { rotinasHub: ['talk-canais'] });
  assert.throws(() => atuacao.autorizar(db, evaB.acesso, c.ind, c.bia.id, { pode_ver: true }), (e) => e.codigo === 'nao_encontrado');
  const evaASem = pessoa(c.ea, uEva, 'atendente', { rotinasHub: ['talk-atendimento'] });
  assert.throws(() => atuacao.autorizar(db, evaASem.acesso, c.ind, c.bia.id, { pode_ver: true }), (e) => e.codigo === 'sem_permissao');
  // Autorização dada na A não vale na B.
  assert.equal(atuacao.autorizacao(db, { empresaId: c.eb, canalId: c.ind, usuarioId: c.bia.id }).ver, false);
});

// ── Menu de setores ─────────────────────────────────────────────────────────
function montarMenu() {
  const e = empresa('Menu');
  const adm = pessoa(e, usuario('Adm Menu'), 'admin_empresa');
  const sup = setor(e, 'Suporte', [], { menu: { aparece: true, ordem: 1, texto: null } });
  const fin = setor(e, 'Financeiro', [], { menu: { aparece: true, ordem: 2, texto: null } });
  const com = setor(e, 'Comercial', [], { menu: { aparece: true, ordem: 3, texto: null } });
  const cliente = String(seq++);
  const cn = canal(e, sup, { menu: { ligado: true, tentativas: 5 }, numerosTeste: [cliente] });
  const opcoes = () => atendimento._menuDoCanal(cn, e).opcoes.map(o => o.rotulo);
  const chega = (texto) => atendimento.receber(cn, { id_provedor: novoId('mensagem'), de: { tipo: 'telefone', valor: cliente }, tipo: 'texto', texto, em: agora() });
  const conversa = () => db.prepare('SELECT cv.*, s.nome AS setor_nome FROM conversas cv JOIN setores s ON s.id = cv.setor_id WHERE cv.canal_id = ? ORDER BY cv.rowid DESC LIMIT 1').get(cn);
  return { e, adm, sup, fin, com, cn, opcoes, chega, conversa };
}

test('menu: sem lista mostra todos (como hoje); com lista, só os habilitados; escolher setor fora da lista não vale', () => {
  const m = montarMenu();
  assert.deepEqual(m.opcoes(), ['Suporte', 'Financeiro', 'Comercial']);
  atuacao.definirNumero(db, m.adm.acesso, m.cn, { tipo: 'institucional', setor_ids: [m.sup, m.fin] });
  assert.deepEqual(m.opcoes(), ['Suporte', 'Financeiro']);
  m.chega('Bom dia');
  assert.ok(m.conversa().triagem_desde, 'em triagem');
  m.chega('Comercial'); // não está mais no menu deste número
  assert.ok(m.conversa().triagem_desde, 'continua no menu');
  m.chega('Financeiro');
  assert.equal(m.conversa().triagem_desde, null);
  assert.equal(m.conversa().setor_nome, 'Financeiro');
});

test('menu: mudança da lista vale na próxima resposta; setor inativo sai; tudo fora → setor padrão', () => {
  const m = montarMenu();
  atuacao.definirNumero(db, m.adm.acesso, m.cn, { tipo: 'institucional', setor_ids: [m.sup, m.fin, m.com] });
  m.chega('Olá');
  assert.ok(m.conversa().triagem_desde);
  // Com a conversa no menu, a administração tira o Comercial do número: a resposta "Comercial" não vale mais.
  atuacao.definirNumero(db, m.adm.acesso, m.cn, { tipo: 'institucional', setor_ids: [m.sup, m.fin] });
  m.chega('Comercial');
  assert.ok(m.conversa().triagem_desde);
  // Setor da lista inativado: some do menu.
  db.prepare("UPDATE setores SET situacao = 'inativo' WHERE id = ?").run(m.fin);
  assert.deepEqual(m.opcoes(), ['Suporte']);
  // Voltar a "todos" (lista vazia) restaura o comportamento de hoje (só setores ativos).
  atuacao.definirNumero(db, m.adm.acesso, m.cn, { tipo: 'institucional', setor_ids: [] });
  assert.deepEqual(m.opcoes(), ['Suporte', 'Comercial']);
  // Só o padrão habilitado e ele fora do menu: menu indisponível → setor padrão.
  db.prepare("UPDATE setores SET menu = ? WHERE id = ?").run(JSON.stringify({ aparece: false, ordem: 1, texto: null }), m.sup);
  atuacao.definirNumero(db, m.adm.acesso, m.cn, { tipo: 'institucional', setor_ids: [m.sup] });
  assert.deepEqual(m.opcoes(), []);
  m.chega('qualquer coisa');
  assert.equal(m.conversa().triagem_desde, null);
  assert.equal(m.conversa().setor_nome, 'Suporte');
});

test('menu: setor de outra empresa nunca entra, mesmo com o número usado por duas empresas', () => {
  const m = montarMenu();
  const outra = empresa('Outra');
  setor(outra, 'Setor da Outra');
  db.prepare('INSERT INTO canal_empresas (canal_id, empresa_id) VALUES (?, ?)').run(m.cn, outra);
  assert.ok(!m.opcoes().includes('Setor da Outra'));
  assert.throws(() => atuacao.definirNumero(db, m.adm.acesso, m.cn, { tipo: 'institucional', setor_ids: [db.prepare('SELECT id FROM setores WHERE empresa_id = ?').get(outra).id] }),
    (e) => e.codigo === 'requisicao_invalida');
});
