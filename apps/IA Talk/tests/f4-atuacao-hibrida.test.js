'use strict';

// Fundação do modelo híbrido (atuacao/index.js), no servidor real com banco temporário e o
// esquema da migração 16. Dados fictícios; sem WhatsApp, sem chamada externa.
// Cenários: número institucional por setores, número individual com titular, os dois na mesma
// empresa; transferência e inativação; isolamento entre empresas com o mesmo usuário e o mesmo
// número nas duas; número compartilhado com o IA Command continua institucional.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const MIGRACOES = require('../backend/database/migrations');
const { criarApp } = require('../backend/servidor');
const { Atendimento } = require('../backend/atendimento/servico');
const sessoes = require('../backend/acesso/sessoes');
const atuacao = require('../backend/atuacao');
const { novoId, agora } = require('../backend/ids');
const { rotinasDe } = require('../backend/acesso/papeis');

cifra.definirChaveParaTeste(crypto.randomBytes(32));

let pasta; let db; let servidor; let base; let atendimento;
let seq = 5565900002000;

test.before(async () => {
  pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-f4-'));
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
const ir = (token) => async (caminho, { metodo = 'GET', corpo } = {}) => {
  const r = await fetch(`${base}/app/ia-talk/api/admin${caminho}`, { method: metodo,
    headers: { 'Content-Type': 'application/json', Cookie: `talk.sid=${token}` }, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
  return { status: r.status, corpo: await r.json().catch(() => null) };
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
function membro(empresaId, usuarioId, papel) {
  const t = agora();
  db.prepare('INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(novoId('membro'), empresaId, usuarioId, papel, t, t);
  const token = sessoes.criar(db, { usuarioId, empresaId, origem: papel === 'atendente' ? 'telefone' : 'hub' });
  return { id: usuarioId, empresaId, ir: ir(token), acesso: { empresaId, usuarioId, veTudo: ['admin_empresa', 'supervisor'].includes(papel), rotinas: rotinasDe({ papel }) } };
}
function setor(empresaId, nome, pessoas = []) {
  const id = novoId('setor'); const t = agora();
  db.prepare('INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(id, empresaId, `s-${id.slice(-6).toLowerCase()}`, nome, t, t);
  for (const p of pessoas) db.prepare('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)').run(id, p.id);
  return id;
}
function canal(empresaId, setorId, { uso = 'atendimento', numero = String(seq++) } = {}) {
  const id = novoId('canal'); const t = agora();
  db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado_desde, sessao_id, criado_em, atualizado_em, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES (?, ?, ?, ?, 'wweb', ?, ?, ?, ?, ?, ?, ?)`).run(id, empresaId, `Número ${id.slice(-4)}`, numero, t, novoId('sessao'), t, t, uso, empresaId, setorId);
  return id;
}
function conversa(empresaId, canalId, setorId, responsavelId = null) {
  const ct = novoId('contato'); const t = agora();
  db.prepare('INSERT INTO contatos (id, empresa_id, telefone, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(ct, empresaId, String(seq++), 'Cliente Fictício', t, t);
  const id = novoId('conversa');
  db.prepare(`INSERT INTO conversas (id, empresa_id, protocolo, canal_id, contato_id, setor_id, responsavel_id, aberta_em, atualizada_em)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, empresaId, `2026-${String(seq).slice(-6)}`, canalId, ct, setorId, responsavelId, t, t);
  db.prepare(`INSERT INTO conversa_itens (id, conversa_id, categoria, direcao, autor_tipo, autor_nome, tipo, texto, em)
    VALUES (?, ?, 'mensagem', 'entrada', 'contato', 'Cliente Fictício', 'texto', 'Conteúdo particular do cliente', ?)`).run(novoId('item'), id, t);
  return id;
}
const resp = (id) => db.prepare('SELECT responsavel_id FROM conversas WHERE id = ?').get(id).responsavel_id;
const codigo = (fn) => { try { fn(); return 'ok'; } catch (e) { return e.codigo; } };
const ids = (r) => r.corpo.itens.map(i => i.id).sort();

// Empresa A: Suporte (ana, bia), Financeiro (caio); davi titular de um número individual; adm e sup
// sem setor. Número institucional + número individual na mesma empresa (cenário combinado).
function cenario() {
  const ea = empresa('Alfa');
  const adm = membro(ea, usuario('Adm Alfa'), 'admin_empresa');
  const sup = membro(ea, usuario('Sup Alfa'), 'supervisor');
  const ana = membro(ea, usuario('Ana'), 'atendente');
  const bia = membro(ea, usuario('Bia'), 'atendente');
  const caio = membro(ea, usuario('Caio'), 'atendente');
  const davi = membro(ea, usuario('Davi Consultor'), 'atendente');
  const suporte = setor(ea, 'Suporte', [ana, bia, davi]);
  const financeiro = setor(ea, 'Financeiro', [caio]);
  const inst = canal(ea, suporte);
  const ind = canal(ea, suporte);
  return { ea, adm, sup, ana, bia, caio, davi, suporte, financeiro, inst, ind };
}

// ── Testes ──────────────────────────────────────────────────────────────────
test('sem classificar, o número institucional funciona como hoje (todos os setores, supervisão vê)', async () => {
  const c = cenario();
  const cv = conversa(c.ea, c.inst, c.suporte);
  assert.equal(atuacao.tipoDoCanal(db, c.inst), 'institucional');
  assert.equal(atendimento.podeVer(c.ana.acesso, repoCv(c.ea, cv)), true);
  assert.equal(atendimento.podeVer(c.caio.acesso, repoCv(c.ea, cv)), false, 'fora do setor');
  assert.equal(atendimento.podeVer(c.sup.acesso, repoCv(c.ea, cv)), true);
  // Transferir para outro setor e pessoa segue a regra de hoje (sem lista = todos os setores).
  assert.equal(atendimento.transferir(c.adm.acesso, cv, { setor_id: c.financeiro, responsavel_id: c.caio.id }).responsavel_id, c.caio.id);
});

test('institucional com lista de setores: setor de fora não recebe por ele; setor padrão é obrigatório', () => {
  const c = cenario();
  assert.equal(codigo(() => atuacao.definirNumero(db, c.adm.acesso, c.inst, { tipo: 'institucional', setor_ids: [c.financeiro] })), 'requisicao_invalida',
    'lista sem o setor padrão do número');
  const cfg = atuacao.definirNumero(db, c.adm.acesso, c.inst, { tipo: 'institucional', setor_ids: [c.suporte] });
  assert.deepEqual(cfg.setores.map(s => s.id), [c.suporte]);
  const cv = conversa(c.ea, c.inst, c.suporte, c.ana.id);
  assert.equal(codigo(() => atendimento.transferir(c.adm.acesso, cv, { setor_id: c.financeiro })), 'requisicao_invalida');
  assert.equal(atendimento.transferir(c.adm.acesso, cv, { responsavel_id: c.bia.id }).responsavel_id, c.bia.id, 'dentro do setor, normal');
  assert.equal(codigo(() => atuacao.definirNumero(db, c.ana.acesso, c.inst, { tipo: 'institucional' })), 'sem_permissao', 'atendente não configura');
});

test('individual: só o titular e quem tem autorização explícita; papel não dá acesso; ver não é enviar', async () => {
  const c = cenario();
  const cfg = atuacao.definirNumero(db, c.adm.acesso, c.ind, { tipo: 'individual', titular_id: c.davi.id });
  assert.deepEqual(cfg.autorizados.map(a => [a.id, a.origem, a.pode_enviar]), [[c.davi.id, 'titular', true]]);
  const cvInd = conversa(c.ea, c.ind, c.suporte);
  const cvInst = conversa(c.ea, c.inst, c.suporte);
  const cv = repoCv(c.ea, cvInd);
  for (const quem of [c.adm, c.sup, c.ana, c.bia]) assert.equal(atendimento.podeVer(quem.acesso, cv), false, 'sem autorização não vê');
  assert.equal(atendimento.podeVer(c.davi.acesso, cv), true);
  const detalheIndividual = await c.davi.ir(`/conversas/${cvInd}`);
  assert.equal(detalheIndividual.status, 200);
  assert.equal(detalheIndividual.corpo.canal.tipo, 'individual');
  const listaInstitucional = await c.adm.ir('/conversas?visao=todas');
  assert.equal(listaInstitucional.corpo.itens.find(x => x.id === cvInst)?.canal.tipo, 'institucional');
  // Lista e contadores: a mesma regra (adm vê o institucional, não o individual).
  let r = await c.adm.ir('/conversas?visao=abertas');
  assert.deepEqual(ids(r), [cvInst]);
  r = await c.davi.ir('/conversas?visao=abertas');
  assert.deepEqual(ids(r), [cvInd, cvInst].sort(), 'titular vê o seu e o do setor');
  assert.equal((await c.adm.ir(`/conversas/${cvInd}`)).status, 404);
  // Só ver: vê, mas não assume nem responde.
  atuacao.autorizar(db, c.adm.acesso, c.ind, c.bia.id, { pode_ver: true });
  assert.equal(atendimento.podeVer(c.bia.acesso, cv), true);
  assert.equal(codigo(() => atendimento.assumir(c.bia.acesso, cvInd)), 'sem_permissao');
  assert.equal(atendimento.envio(c.bia.acesso, cv).pode_responder, false);
  assert.equal(resp(cvInd), null);
  // Ver + enviar: assume.
  atuacao.autorizar(db, c.adm.acesso, c.ind, c.bia.id, { pode_ver: true, pode_enviar: true });
  assert.equal(atendimento.assumir(c.bia.acesso, cvInd).responsavel_id, c.bia.id);
  // Revogar vale na hora.
  atuacao.revogar(db, c.adm.acesso, c.ind, c.bia.id);
  assert.equal(atendimento.podeVer(c.bia.acesso, repoCv(c.ea, cvInd)), false);
  assert.equal(codigo(() => atuacao.autorizar(db, c.adm.acesso, c.ind, c.bia.id, { pode_ver: false, pode_enviar: true })), 'requisicao_invalida');
  assert.equal(codigo(() => atuacao.revogar(db, c.adm.acesso, c.ind, c.davi.id)), 'conflito', 'titular só sai pela inativação');
  // Autorização ainda ativa, mas vínculo ou usuário inativo por outro caminho: não vale.
  db.prepare("UPDATE membros SET situacao = 'inativo' WHERE usuario_id = ? AND empresa_id = ?").run(c.davi.id, c.ea);
  assert.equal(atendimento.podeVer(c.davi.acesso, cv), false);
  db.prepare("UPDATE membros SET situacao = 'ativo' WHERE usuario_id = ? AND empresa_id = ?").run(c.davi.id, c.ea);
  db.prepare("UPDATE usuarios SET situacao = 'inativo' WHERE id = ?").run(c.davi.id);
  assert.equal(atendimento.podeVer(c.davi.acesso, cv), false);
  db.prepare("UPDATE usuarios SET situacao = 'ativo' WHERE id = ?").run(c.davi.id);
  assert.equal(atendimento.podeVer(c.davi.acesso, cv), true);
});

test('transferência: individual exige autorização prévia e não concede nada', async () => {
  const c = cenario();
  atuacao.definirNumero(db, c.adm.acesso, c.ind, { tipo: 'individual', titular_id: c.davi.id });
  const cv = conversa(c.ea, c.ind, c.suporte, c.davi.id);
  const autorizacoes = () => db.prepare('SELECT usuario_id, pode_ver, pode_enviar, revogada_em FROM canal_autorizacoes ORDER BY usuario_id').all();
  const antes = autorizacoes();
  // O titular transfere: Bia é do setor, mas não tem autorização no número → recusado, nada concedido.
  assert.equal(codigo(() => atendimento.transferir(c.davi.acesso, cv, { responsavel_id: c.bia.id })), 'requisicao_invalida');
  assert.deepEqual(autorizacoes(), antes);
  // A administração lista para transferir. D11: admin_empresa tem o Histórico de mensagens, então vê o
  // resumo (o caso sem Histórico, com item restrito, está no f5).
  const lista = await c.adm.ir(`/usuarios/${c.davi.id}/atendimentos-em-andamento`);
  assert.equal(lista.status, 200);
  assert.equal(lista.corpo.itens[0].restrito, false);
  let r = await c.adm.ir(`/usuarios/${c.davi.id}/transferir-atendimentos`, { metodo: 'POST', corpo: { destino_id: c.bia.id, conversa_ids: [cv] } });
  assert.equal(r.status, 409);
  assert.deepEqual(r.corpo.erro.detalhe.pendencias[0].motivos, ['sem_meio_autorizado']);
  // Com autorização prévia (dada pela administração, fora da transferência), passa.
  atuacao.autorizar(db, c.adm.acesso, c.ind, c.bia.id, { pode_ver: true, pode_enviar: true });
  const comBia = autorizacoes();
  r = await c.adm.ir(`/usuarios/${c.davi.id}/transferir-atendimentos`, { metodo: 'POST', corpo: { destino_id: c.bia.id, conversa_ids: [cv] } });
  assert.equal(r.status, 200);
  assert.equal(resp(cv), c.bia.id);
  assert.deepEqual(autorizacoes(), comBia, 'transferir não cria nem altera autorização');
});

test('inativação do titular: bloqueada com atendimento; depois revoga só as autorizações desta empresa; sessão do número intocada', async () => {
  const c = cenario();
  atuacao.definirNumero(db, c.adm.acesso, c.ind, { tipo: 'individual', titular_id: c.davi.id });
  const cv = conversa(c.ea, c.ind, c.suporte, c.davi.id);
  const sessaoDoNumero = () => db.prepare('SELECT ligado, estado, numero, sessao_id, tipo_numero, titular_usuario_id FROM canais WHERE id = ?').get(c.ind);
  const antes = sessaoDoNumero();
  const inativar = (u) => c.adm.ir(`/usuarios/${u.id}`, { metodo: 'PUT', corpo: { situacao: 'inativo' } });
  assert.equal((await inativar(c.davi)).status, 409);
  atuacao.autorizar(db, c.adm.acesso, c.ind, c.bia.id, { pode_ver: true, pode_enviar: true });
  assert.equal((await c.adm.ir(`/usuarios/${c.davi.id}/transferir-atendimentos`, { metodo: 'POST', corpo: { destino_id: c.bia.id, conversa_ids: [cv] } })).status, 200);
  assert.equal((await inativar(c.davi)).status, 200);
  const davi = db.prepare('SELECT revogada_em, revogada_por FROM canal_autorizacoes WHERE usuario_id = ? AND canal_id = ?').get(c.davi.id, c.ind);
  assert.ok(davi.revogada_em, 'autorização do titular revogada');
  assert.equal(davi.revogada_por, c.adm.id);
  assert.equal(atuacao.autorizacao(db, { empresaId: c.ea, canalId: c.ind, usuarioId: c.bia.id }).enviar, true, 'a de outra pessoa continua');
  assert.deepEqual(sessaoDoNumero(), antes, 'não desconecta nem troca titular (política pendente)');
  assert.ok(db.prepare("SELECT 1 FROM conversa_itens WHERE conversa_id = ? AND texto = 'Conteúdo particular do cliente'").get(cv), 'histórico fica');
});

test('combinado na mesma empresa: cenário de cada pessoa; celular de login separado do número conectado', async () => {
  const c = cenario();
  atuacao.definirNumero(db, c.adm.acesso, c.ind, { tipo: 'individual', titular_id: c.davi.id });
  const loginDavi = db.prepare('SELECT telefone FROM usuarios WHERE id = ?').get(c.davi.id).telefone;
  const numeroInd = db.prepare('SELECT numero FROM canais WHERE id = ?').get(c.ind).numero;
  assert.notEqual(loginDavi, numeroInd);
  const a = (u) => atuacao.atuacaoDoUsuario(db, c.adm.acesso, u.id);
  assert.equal(a(c.davi).cenario, 'combinado', 'Suporte pelo institucional + número próprio');
  assert.equal(a(c.ana).cenario, 'institucional', 'atende pelo número da empresa sem número próprio');
  assert.equal(a(c.adm).cenario, 'nenhum');
  const d = a(c.davi);
  assert.notEqual(d.usuario.celular_login_mascarado, d.numeros_individuais[0].numero_mascarado);
  assert.equal(d.numeros_individuais[0].titular, true);
  assert.deepEqual(d.numeros_institucionais.map(n => n.id), [c.inst]);
  // Só individual: titular sem setor.
  const eva = membro(c.ea, usuario('Eva Externa'), 'atendente');
  const cnEva = canal(c.ea, c.suporte);
  atuacao.definirNumero(db, c.adm.acesso, cnEva, { tipo: 'individual', titular_id: eva.id });
  assert.equal(a(eva).cenario, 'individual');
  // Cadastrar usuário com celular nunca cria nem liga canal; classificar não liga sessão.
  const canais = () => db.prepare('SELECT COUNT(*) AS n, SUM(ligado) AS ligados FROM canais').get();
  const antes = canais();
  assert.equal((await c.adm.ir('/usuarios', { metodo: 'POST', corpo: { nome: 'Fábio Novo', telefone: String(seq++), papel: 'atendente' } })).status, 201);
  assert.deepEqual(canais(), antes);
  assert.equal(db.prepare('SELECT ligado FROM canais WHERE id = ?').get(cnEva).ligado, 0);
});

test('mudanças de tipo que afetariam conversas abertas ou o titular são recusadas (pendentes)', () => {
  const c = cenario();
  conversa(c.ea, c.ind, c.suporte, c.ana.id);
  assert.equal(codigo(() => atuacao.definirNumero(db, c.adm.acesso, c.ind, { tipo: 'individual', titular_id: c.davi.id })), 'conflito', 'com conversa aberta');
  const cn = canal(c.ea, c.suporte);
  atuacao.definirNumero(db, c.adm.acesso, cn, { tipo: 'individual', titular_id: c.davi.id });
  assert.equal(codigo(() => atuacao.definirNumero(db, c.adm.acesso, cn, { tipo: 'individual', titular_id: c.bia.id })), 'conflito', 'troca de titular');
  assert.equal(codigo(() => atuacao.definirNumero(db, c.adm.acesso, cn, { tipo: 'individual', titular_id: 'inexistente' })), 'requisicao_invalida');
});

test('isolamento: mesmo usuário e mesmo número em duas empresas têm autorizações independentes', async () => {
  const c = cenario();
  const eb = empresa('Beta');
  const admB = membro(eb, usuario('Adm Beta'), 'admin_empresa');
  const bia = { ...c.bia, acesso: { empresaId: eb, usuarioId: c.bia.id, veTudo: false, rotinas: rotinasDe({ papel: 'atendente' }) } };
  membroSemSessao(eb, c.bia.id); // Bia também é da Beta
  const davB = membro(eb, usuario('Davi Beta'), 'atendente');
  const supB = setor(eb, 'Suporte B', [bia, davB]);
  const indB = canal(eb, supB);
  atuacao.definirNumero(db, admB.acesso, indB, { tipo: 'individual', titular_id: davB.id });
  atuacao.definirNumero(db, c.adm.acesso, c.ind, { tipo: 'individual', titular_id: c.davi.id });
  const cvA = conversa(c.ea, c.ind, c.suporte);
  const cvB = conversa(eb, indB, supB);
  // A administração da A não mexe em número da B (404) e vice-versa.
  assert.equal(codigo(() => atuacao.definirNumero(db, c.adm.acesso, indB, { tipo: 'institucional' })), 'nao_encontrado');
  assert.equal(codigo(() => atuacao.autorizar(db, admB.acesso, c.ind, c.bia.id, { pode_ver: true })), 'nao_encontrado');
  // Autorizada na A: vê na A, não na B.
  atuacao.autorizar(db, c.adm.acesso, c.ind, c.bia.id, { pode_ver: true, pode_enviar: true });
  assert.equal(atendimento.podeVer(c.bia.acesso, repoCv(c.ea, cvA)), true);
  assert.equal(atendimento.podeVer(bia.acesso, repoCv(eb, cvB)), false);
  // Uma linha da A com o número da B (dado incoerente) não abre nada na B.
  db.prepare("INSERT INTO canal_autorizacoes (empresa_id, canal_id, usuario_id, pode_ver, pode_enviar, concedida_em) VALUES (?, ?, ?, 1, 1, ?)").run(c.ea, indB, c.bia.id, agora());
  assert.equal(atendimento.podeVer(bia.acesso, repoCv(eb, cvB)), false);
  // Autorizada também na B; inativada só na A: a da B continua.
  atuacao.autorizar(db, admB.acesso, indB, c.bia.id, { pode_ver: true });
  assert.equal((await c.adm.ir(`/usuarios/${c.bia.id}`, { metodo: 'PUT', corpo: { situacao: 'inativo' } })).status, 200);
  assert.equal(atendimento.podeVer(c.bia.acesso, repoCv(c.ea, cvA)), false);
  assert.equal(atendimento.podeVer(bia.acesso, repoCv(eb, cvB)), true, 'inativação na A não revoga na B');
  // Número da A usado também pela B (vínculo de integração): não pode virar individual.
  const cnDividido = canal(c.ea, c.suporte);
  db.prepare('INSERT INTO canal_empresas (canal_id, empresa_id) VALUES (?, ?)').run(cnDividido, eb);
  assert.equal(codigo(() => atuacao.definirNumero(db, c.adm.acesso, cnDividido, { tipo: 'individual', titular_id: c.davi.id })), 'conflito');
});

test('número compartilhado com o IA Command continua institucional', () => {
  const c = cenario();
  const comp = canal(c.ea, c.suporte, { uso: 'compartilhado' });
  assert.equal(codigo(() => atuacao.definirNumero(db, c.adm.acesso, comp, { tipo: 'individual', titular_id: c.davi.id })), 'conflito');
  assert.equal(atuacao.tipoDoCanal(db, comp), 'institucional');
  assert.equal(atuacao.definirNumero(db, c.adm.acesso, comp, { tipo: 'institucional' }).setores, 'todos');
});

test('antes da migração 16, nada muda e o cadastro responde "ainda não disponível"', () => {
  const db2 = abrirBanco({ arquivo: ':memory:', migracoes: MIGRACOES.filter(m => m.versao <= 15) });
  try {
    assert.equal(atuacao.ativo(db2), false);
    assert.equal(atuacao.tipoDoCanal(db2, 'qualquer'), 'institucional');
    assert.equal(atuacao.setorNoCanal(db2, { empresaId: 'e', canalId: 'c', setorId: 's' }), true);
    assert.equal(atuacao.filtroVisivel(db2, 'X'), 'X');
    assert.equal(atuacao.revogarDoUsuario(db2, { empresaId: 'e', usuarioId: 'u' }), 0);
    assert.equal(codigo(() => atuacao.definirNumero(db2, { empresaId: 'e', usuarioId: 'u', veTudo: true, rotinas: ['talk-canais'] }, 'c', { tipo: 'institucional' })), 'recurso_nao_suportado');
  } finally { db2.close(); }
});

test('rotas ligam a configuração híbrida à tela com isolamento e talk-canais', async () => {
  const c = cenario();
  const caminho = `/canais/${encodeURIComponent(c.ind)}/atuacao`;
  const inicial = await c.adm.ir(caminho);
  assert.equal(inicial.status, 200);
  assert.equal(inicial.corpo.canal.tipo, 'institucional');
  assert.ok(inicial.corpo.setores.some(s => s.id === c.suporte));
  assert.ok(inicial.corpo.usuarios.some(u => u.id === c.davi.id));

  const semRotina = await c.ana.ir(caminho);
  assert.equal(semRotina.status, 403);

  const individual = await c.adm.ir(caminho, { metodo: 'PUT', corpo: { tipo: 'individual', titular_id: c.davi.id } });
  assert.equal(individual.status, 200);
  assert.equal(individual.corpo.titular.id, c.davi.id);

  const autorizada = await c.adm.ir(`${caminho}/autorizacoes/${encodeURIComponent(c.bia.id)}`, {
    metodo: 'PUT', corpo: { pode_ver: true, pode_enviar: true },
  });
  assert.equal(autorizada.status, 200);
  assert.equal(autorizada.corpo.autorizados.find(a => a.id === c.bia.id)?.pode_enviar, true);

  const revogada = await c.adm.ir(`${caminho}/autorizacoes/${encodeURIComponent(c.bia.id)}`, { metodo: 'DELETE' });
  assert.equal(revogada.status, 200);
  assert.equal(revogada.corpo.autorizados.some(a => a.id === c.bia.id), false);
});

function repoCv(empresaId, id) { return require('../backend/atendimento/repositorio').buscarConversa(db, empresaId, id); }
function membroSemSessao(empresaId, usuarioId) {
  const t = agora();
  db.prepare("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, 'atendente', ?, ?)").run(novoId('membro'), empresaId, usuarioId, t, t);
}
