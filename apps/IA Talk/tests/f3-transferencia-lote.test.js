'use strict';

// Transferência em lote antes da inativação (docs/contratos.md §13), no servidor real com banco
// temporário em arquivo e dados fictícios. Sem WhatsApp, sem chamada externa (sem supervisor de
// canais ligado). Cobre: lote válido, uma pendência bloqueia tudo, conferência sem gravar,
// concorrência (outra conexão no meio, mudança durante a gravação, falha da auditoria), outra
// empresa, permissão, destinatário inativo ou fora do setor, número individual sem autorização
// (nada concedido), histórico preservado e bloqueio da inativação com corrida de atribuição.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { criarApp } = require('../backend/servidor');
const { Atendimento } = require('../backend/atendimento/servico');
const sessoes = require('../backend/acesso/sessoes');
const { novoId, agora } = require('../backend/ids');
const { camposFaltando, MOTIVOS_PENDENCIA_TRANSFERENCIA } = require('../backend/contratos');
const { aplicarEsquemaAcessoProva } = require('../backend/grupos/historico');

cifra.definirChaveParaTeste(crypto.randomBytes(32));
const forma = (nome, obj) => assert.deepEqual(camposFaltando(nome, obj), [], `forma ${nome}`);

let pasta; let arquivo; let db; let servidor; let base; let atendimento;
const avisos = [];
let telSeq = 5565900001000;

test.before(async () => {
  pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-f3-'));
  arquivo = path.join(pasta, 'talk.db');
  db = abrirBanco({ arquivo });
  atendimento = new Atendimento({ db, aoMudar: (id, d) => avisos.push(['mudou', id, d]), aoItem: (id, it) => avisos.push(['item', id, it]) });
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
function navegador(token) {
  return async (caminho, { metodo = 'GET', corpo } = {}) => {
    const r = await fetch(`${base}/app/ia-talk/api/admin${caminho}`, { method: metodo,
      headers: { 'Content-Type': 'application/json', Cookie: `talk.sid=${token}` }, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
    return { status: r.status, corpo: await r.json().catch(() => null) };
  };
}

function empresa(nome) {
  const id = novoId('empresa'); const t = agora();
  db.prepare('INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?)').run(id, nome, `${nome.toLowerCase()}-${id.slice(-6).toLowerCase()}`, t, t);
  return id;
}
function pessoa(empresaId, nome, papel, { rotinasHub = null } = {}) {
  const id = novoId('usuario'); const t = agora();
  db.prepare('INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?)').run(id, nome, String(telSeq++), t, t);
  db.prepare('INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(novoId('membro'), empresaId, id, papel, t, t);
  const token = sessoes.criar(db, { usuarioId: id, empresaId, origem: rotinasHub || papel !== 'atendente' ? 'hub' : 'telefone', rotinasHub });
  return { id, nome, ir: navegador(token) };
}
function setor(empresaId, nome, membros = []) {
  const id = novoId('setor'); const t = agora();
  db.prepare('INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(id, empresaId, `${nome.toLowerCase()}-${id.slice(-5).toLowerCase()}`, nome, t, t);
  for (const u of membros) db.prepare('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)').run(id, u.id);
  return id;
}
function canal(empresaId, setorId, { uso = 'atendimento' } = {}) {
  const id = novoId('canal'); const t = agora();
  db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, provedor, estado_desde, sessao_id, criado_em, atualizado_em, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES (?, ?, ?, 'wweb', ?, ?, ?, ?, ?, ?, ?)`).run(id, empresaId, `Número ${id.slice(-4)}`, t, novoId('sessao'), t, t, uso, empresaId, setorId);
  return id;
}
function conversa(empresaId, canalId, setorId, responsavel, { triagem = false } = {}) {
  const ct = novoId('contato'); const t = agora();
  db.prepare('INSERT INTO contatos (id, empresa_id, telefone, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(ct, empresaId, String(telSeq++), 'Cliente Fictício', t, t);
  const proto = `2026-${String(telSeq).slice(-6)}`;
  const id = novoId('conversa');
  db.prepare(`INSERT INTO conversas (id, empresa_id, protocolo, canal_id, contato_id, setor_id, responsavel_id, aberta_em, atualizada_em, triagem_desde)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, empresaId, proto, canalId, ct, setorId, responsavel?.id || null, t, t, triagem ? t : null);
  // Histórico: uma mensagem do cliente e uma nota (precisam continuar lá depois da transferência).
  db.prepare(`INSERT INTO conversa_itens (id, conversa_id, categoria, direcao, autor_tipo, autor_nome, tipo, texto, em)
    VALUES (?, ?, 'mensagem', 'entrada', 'contato', 'Cliente Fictício', 'texto', 'Olá, preciso de ajuda', ?)`).run(novoId('item'), id, t);
  db.prepare(`INSERT INTO conversa_itens (id, conversa_id, categoria, autor_tipo, autor_nome, texto, em)
    VALUES (?, ?, 'nota', 'atendente', 'Equipe', 'Nota interna fictícia', ?)`).run(novoId('item'), id, t);
  return id;
}
const resp = (id) => db.prepare('SELECT responsavel_id FROM conversas WHERE id = ?').get(id).responsavel_id;
const itens = (id) => db.prepare('SELECT categoria, texto FROM conversa_itens WHERE conversa_id = ? ORDER BY rowid').all(id);
const auditorias = (ids) => db.prepare(`SELECT alvo_id FROM auditoria WHERE acao = 'conversa.transferida' AND alvo_id IN (${ids.map(() => '?').join(',')})`).all(...ids);
const fotografia = (ids) => ids.map(id => ({ cv: db.prepare('SELECT * FROM conversas WHERE id = ?').get(id), itens: itens(id) }));

// Cenário padrão: empresa A com Suporte (ana, bia) e Financeiro (ana, caio); empresa B separada.
function cenario() {
  const ea = empresa('Alfa'); const eb = empresa('Beta');
  const adm = pessoa(ea, 'Adm Alfa', 'admin_empresa');
  const ana = pessoa(ea, 'Ana Saindo', 'atendente');
  const bia = pessoa(ea, 'Bia Suporte', 'atendente');
  const caio = pessoa(ea, 'Caio Financeiro', 'atendente');
  const sup = setor(ea, 'Suporte', [ana, bia]);
  const fin = setor(ea, 'Financeiro', [ana, caio]);
  const cn = canal(ea, sup);
  const admB = pessoa(eb, 'Adm Beta', 'admin_empresa');
  const outraB = pessoa(eb, 'Dani Beta', 'atendente');
  const supB = setor(eb, 'Suporte', [outraB]);
  const cnB = canal(eb, supB);
  return { ea, eb, adm, ana, bia, caio, sup, fin, cn, admB, outraB, supB, cnB };
}

// ── Testes ──────────────────────────────────────────────────────────────────
test('lista os atendimentos em andamento e os destinatários; outra empresa e sem permissão não veem', async () => {
  const c = cenario();
  const a1 = conversa(c.ea, c.cn, c.sup, c.ana);
  conversa(c.ea, c.cn, c.sup, c.bia); // de outra pessoa: não entra
  const fechada = conversa(c.ea, c.cn, c.sup, c.ana); // encerrada: não está em andamento
  db.prepare("UPDATE conversas SET situacao = 'encerrada', encerrada_em = ? WHERE id = ?").run(agora(), fechada);
  const inativo = pessoa(c.ea, 'Edu Inativo', 'atendente');
  db.prepare("UPDATE membros SET situacao = 'inativo' WHERE usuario_id = ?").run(inativo.id);
  const r = await c.adm.ir(`/usuarios/${c.ana.id}/atendimentos-em-andamento`);
  assert.equal(r.status, 200);
  forma('atendimentosEmAndamento', r.corpo);
  assert.deepEqual(r.corpo.itens.map(i => i.id), [a1]);
  forma('conversaResumo', r.corpo.itens[0]);
  assert.equal(r.corpo.itens[0].numero.tipo, 'institucional');
  assert.ok(!r.corpo.destinatarios.some(p => p.id === c.ana.id), 'a própria pessoa não é destinatária');
  assert.deepEqual(r.corpo.destinatarios.find(p => p.id === c.bia.id).setores.map(s => s.nome), ['Suporte']);
  assert.ok(!r.corpo.destinatarios.some(p => p.id === c.outraB.id), 'pessoa de outra empresa não aparece');
  assert.ok(!r.corpo.destinatarios.some(p => p.id === inativo.id), 'pessoa inativa não é oferecida');
  assert.equal((await c.admB.ir(`/usuarios/${c.ana.id}/atendimentos-em-andamento`)).status, 404);
  assert.equal((await c.bia.ir(`/usuarios/${c.ana.id}/atendimentos-em-andamento`)).status, 403, 'atendente não tem a rotina de usuários');
  // Rotina de usuários liberada pelo IAHub, mas sem supervisão: o serviço recusa.
  const hub = pessoa(c.ea, 'Hub Só Usuários', 'atendente', { rotinasHub: ['talk-usuarios'] });
  assert.equal((await hub.ir(`/usuarios/${c.ana.id}/atendimentos-em-andamento`)).status, 403);
  assert.equal((await hub.ir(`/usuarios/${c.ana.id}/transferir-atendimentos`, { metodo: 'POST', corpo: { destino_id: c.bia.id, conversa_ids: [a1] } })).status, 403);
  assert.equal(resp(a1), c.ana.id);
});

test('lote válido: transfere todos, registra evento, retorno e auditoria por atendimento; histórico preservado; avisos só depois', async () => {
  const c = cenario();
  const ids = [conversa(c.ea, c.cn, c.sup, c.ana), conversa(c.ea, c.cn, c.sup, c.ana, { triagem: true })];
  const fica = conversa(c.ea, c.cn, c.fin, c.ana); // não selecionado: continua com a Ana
  const app = novoId('aplicacao'); const t = agora();
  db.prepare('INSERT INTO aplicacoes (id, empresa_id, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?)').run(app, c.ea, 'Origem fictícia', t, t);
  db.prepare('INSERT INTO conversa_referencias (conversa_id, aplicacao_id, sistema, ref_id, criado_em) VALUES (?, ?, ?, ?, ?)').run(ids[0], app, 'teste', 'CH-1', t);
  const antes = fotografia(ids);
  avisos.length = 0;

  const conf = await c.adm.ir(`/usuarios/${c.ana.id}/transferir-atendimentos`, { metodo: 'POST', corpo: { destino_id: c.bia.id, conversa_ids: ids, conferir: true } });
  assert.equal(conf.status, 200);
  assert.equal(conf.corpo.conferido, true);
  assert.deepEqual(fotografia(ids), antes, 'conferir não grava nada');
  assert.equal(avisos.length, 0);
  assert.equal(auditorias(ids).length, 0);

  const r = await c.adm.ir(`/usuarios/${c.ana.id}/transferir-atendimentos`, { metodo: 'POST', corpo: { destino_id: c.bia.id, conversa_ids: ids } });
  assert.equal(r.status, 200);
  forma('transferenciaLote', r.corpo);
  assert.deepEqual(r.corpo.destino, { id: c.bia.id, nome: c.bia.nome });
  assert.deepEqual(r.corpo.transferidos.map(x => x.responsavel.id), [c.bia.id, c.bia.id]);
  for (const [i, id] of ids.entries()) {
    const cv = db.prepare('SELECT * FROM conversas WHERE id = ?').get(id);
    assert.equal(cv.responsavel_id, c.bia.id);
    assert.equal(cv.triagem_desde, null, 'sai da triagem');
    assert.equal(cv.setor_id, antes[i].cv.setor_id, 'setor não muda');
    assert.equal(cv.canal_id, antes[i].cv.canal_id, 'número não muda');
    const depois = itens(id);
    assert.deepEqual(depois.slice(0, antes[i].itens.length), antes[i].itens, 'histórico anterior intacto');
    assert.equal(depois.length, antes[i].itens.length + 1);
    assert.match(depois.at(-1).texto, /Adm Alfa transferiu de Ana Saindo para Bia Suporte \(Suporte\), em lote\./);
  }
  assert.equal(auditorias(ids).length, 2, 'uma auditoria por atendimento');
  const ret = db.prepare("SELECT conversa_id, dados FROM retornos WHERE tipo = 'conversa.transferida'").all().filter(x => ids.includes(x.conversa_id));
  assert.equal(ret.length, 1, 'retorno para o sistema de origem do atendimento que tem chamado');
  assert.equal(JSON.parse(ret[0].dados).responsavel.id, c.bia.id);
  assert.deepEqual(avisos.filter(a => a[0] === 'item').map(a => a[1]).sort(), [...ids].sort());
  assert.deepEqual(avisos.filter(a => a[0] === 'mudou').map(a => a[1]).sort(), [...ids].sort());
  assert.equal(resp(fica), c.ana.id);
});

test('uma pendência bloqueia o lote inteiro: fora do setor, nada gravado, nada avisado', async () => {
  const c = cenario();
  const ok = conversa(c.ea, c.cn, c.sup, c.ana);
  const fin = conversa(c.ea, c.cn, c.fin, c.ana); // Bia não é do Financeiro
  const antes = fotografia([ok, fin]);
  avisos.length = 0;
  const r = await c.adm.ir(`/usuarios/${c.ana.id}/transferir-atendimentos`, { metodo: 'POST', corpo: { destino_id: c.bia.id, conversa_ids: [ok, fin] } });
  assert.equal(r.status, 409);
  assert.equal(r.corpo.erro.detalhe.motivo, 'lote_com_pendencias');
  assert.equal(r.corpo.erro.detalhe.pendencias.length, 1);
  const p = r.corpo.erro.detalhe.pendencias[0];
  forma('pendenciaTransferencia', p);
  assert.equal(p.conversa_id, fin);
  assert.deepEqual(p.motivos, ['destino_fora_do_setor']);
  assert.ok(p.motivos.every(m => MOTIVOS_PENDENCIA_TRANSFERENCIA.includes(m)));
  assert.deepEqual(fotografia([ok, fin]), antes);
  assert.equal(auditorias([ok, fin]).length, 0);
  assert.equal(avisos.length, 0);
  // Lotes diferentes para pessoas diferentes: Suporte → Bia, Financeiro → Caio.
  assert.equal((await c.adm.ir(`/usuarios/${c.ana.id}/transferir-atendimentos`, { metodo: 'POST', corpo: { destino_id: c.bia.id, conversa_ids: [ok] } })).status, 200);
  assert.equal((await c.adm.ir(`/usuarios/${c.ana.id}/transferir-atendimentos`, { metodo: 'POST', corpo: { destino_id: c.caio.id, conversa_ids: [fin] } })).status, 200);
  assert.deepEqual([resp(ok), resp(fin)], [c.bia.id, c.caio.id]);
});

test('destinatário inativo (vínculo ou usuário), de outra empresa ou a própria pessoa; entrada inválida', async () => {
  const c = cenario();
  const a1 = conversa(c.ea, c.cn, c.sup, c.ana);
  const ir = (corpo) => c.adm.ir(`/usuarios/${c.ana.id}/transferir-atendimentos`, { metodo: 'POST', corpo });
  db.prepare("UPDATE membros SET situacao = 'inativo' WHERE usuario_id = ? AND empresa_id = ?").run(c.bia.id, c.ea);
  let r = await ir({ destino_id: c.bia.id, conversa_ids: [a1] });
  assert.equal(r.status, 409);
  assert.deepEqual(r.corpo.erro.detalhe.pendencias[0].motivos, ['destino_inativo']);
  db.prepare("UPDATE membros SET situacao = 'ativo' WHERE usuario_id = ? AND empresa_id = ?").run(c.bia.id, c.ea);
  db.prepare("UPDATE usuarios SET situacao = 'inativo' WHERE id = ?").run(c.bia.id);
  r = await ir({ destino_id: c.bia.id, conversa_ids: [a1] });
  assert.deepEqual(r.corpo.erro.detalhe.pendencias[0].motivos, ['destino_inativo']);
  db.prepare("UPDATE usuarios SET situacao = 'ativo' WHERE id = ?").run(c.bia.id);
  r = await ir({ destino_id: c.outraB.id, conversa_ids: [a1] });
  assert.equal(r.status, 400);
  assert.ok(r.corpo.erro.campos.destino_id);
  assert.equal((await ir({ destino_id: c.ana.id, conversa_ids: [a1] })).status, 400);
  assert.equal((await ir({ destino_id: c.bia.id, conversa_ids: [] })).status, 400);
  assert.equal((await ir({ destino_id: c.bia.id, conversa_ids: [a1, a1] })).status, 400);
  assert.equal((await ir({ destino_id: c.bia.id, conversa_ids: Array.from({ length: 201 }, (_, i) => `x${i}`) })).status, 400);
  assert.equal((await ir({ destino_id: c.bia.id, conversa_ids: [a1], conferir: 'sim' })).status, 400);
  assert.equal(resp(a1), c.ana.id);
});

test('outra empresa: atendimento de B no lote vira "não encontrado" (sem revelar) e nada muda', async () => {
  const c = cenario();
  const a1 = conversa(c.ea, c.cn, c.sup, c.ana);
  const b1 = conversa(c.eb, c.cnB, c.supB, c.outraB);
  const r = await c.adm.ir(`/usuarios/${c.ana.id}/transferir-atendimentos`, { metodo: 'POST', corpo: { destino_id: c.bia.id, conversa_ids: [a1, b1] } });
  assert.equal(r.status, 409);
  assert.deepEqual(r.corpo.erro.detalhe.pendencias, [{ conversa_id: b1, protocolo: null, motivos: ['atendimento_nao_encontrado'], mensagens: ['Atendimento não encontrado nesta empresa.'] }]);
  assert.deepEqual([resp(a1), resp(b1)], [c.ana.id, c.outraB.id]);
  // Admin de B não transfere gente de A, nem atendimentos de A para alguém de B.
  assert.equal((await c.admB.ir(`/usuarios/${c.ana.id}/transferir-atendimentos`, { metodo: 'POST', corpo: { destino_id: c.outraB.id, conversa_ids: [a1] } })).status, 404);
  const r2 = await c.admB.ir(`/usuarios/${c.outraB.id}/transferir-atendimentos`, { metodo: 'POST', corpo: { destino_id: c.admB.id, conversa_ids: [a1] } });
  assert.equal(r2.status, 409);
  assert.deepEqual(r2.corpo.erro.detalhe.pendencias[0].motivos, ['atendimento_nao_encontrado']);
  assert.equal(resp(a1), c.ana.id);
});

test('responsável diferente e atendimento encerrado entram como pendência', async () => {
  const c = cenario();
  const deOutra = conversa(c.ea, c.cn, c.sup, c.bia);
  const encerrada = conversa(c.ea, c.cn, c.sup, c.ana);
  db.prepare("UPDATE conversas SET situacao = 'encerrada', encerrada_em = ? WHERE id = ?").run(agora(), encerrada);
  const r = await c.adm.ir(`/usuarios/${c.ana.id}/transferir-atendimentos`, { metodo: 'POST', corpo: { destino_id: c.caio.id, conversa_ids: [deOutra, encerrada] } });
  assert.equal(r.status, 409);
  const porId = Object.fromEntries(r.corpo.erro.detalhe.pendencias.map(p => [p.conversa_id, p.motivos]));
  assert.ok(porId[deOutra].includes('responsavel_diferente'));
  assert.ok(porId[encerrada].includes('atendimento_nao_aberto'));
});

test('concorrência: outra conexão muda um item entre conferir e transferir → pendência, nada transferido', async () => {
  const c = cenario();
  const ids = [conversa(c.ea, c.cn, c.sup, c.ana), conversa(c.ea, c.cn, c.sup, c.ana)];
  const ir = (conferir) => c.adm.ir(`/usuarios/${c.ana.id}/transferir-atendimentos`, { metodo: 'POST', corpo: { destino_id: c.bia.id, conversa_ids: ids, conferir } });
  assert.equal((await ir(true)).status, 200);
  const outra = new Database(arquivo);
  try {
    outra.prepare('UPDATE conversas SET responsavel_id = ? WHERE id = ?').run(c.caio.id, ids[1]); // alguém transferiu no meio
  } finally { outra.close(); }
  const r = await ir(false);
  assert.equal(r.status, 409);
  assert.deepEqual(r.corpo.erro.detalhe.pendencias.map(p => [p.conversa_id, p.motivos]), [[ids[1], ['responsavel_diferente']]]);
  assert.deepEqual([resp(ids[0]), resp(ids[1])], [c.ana.id, c.caio.id]);
});

test('mudança durante a gravação desfaz o lote inteiro e não emite aviso', async () => {
  const c = cenario();
  const ids = [conversa(c.ea, c.cn, c.sup, c.ana), conversa(c.ea, c.cn, c.sup, c.ana)];
  const antes = fotografia(ids);
  // Simula outra gravação no meio: ao gravar o 1º, o 2º "muda de dono".
  db.exec(`CREATE TEMP TRIGGER corrida AFTER UPDATE OF responsavel_id ON conversas WHEN NEW.id = '${ids[0]}'
    BEGIN UPDATE conversas SET responsavel_id = '${c.caio.id}' WHERE id = '${ids[1]}'; END;`);
  avisos.length = 0;
  try {
    const r = await c.adm.ir(`/usuarios/${c.ana.id}/transferir-atendimentos`, { metodo: 'POST', corpo: { destino_id: c.bia.id, conversa_ids: ids } });
    assert.equal(r.status, 409);
    assert.equal(r.corpo.erro.detalhe.motivo, 'lote_alterado');
  } finally { db.exec('DROP TRIGGER corrida'); }
  assert.deepEqual(fotografia(ids), antes, 'nada gravado (nem o 1º, nem evento)');
  assert.equal(auditorias(ids).length, 0);
  assert.equal(avisos.length, 0);
});

test('falha da auditoria no 2º item desfaz tudo e não emite aviso', () => {
  const c = cenario();
  const ids = [conversa(c.ea, c.cn, c.sup, c.ana), conversa(c.ea, c.cn, c.sup, c.ana)];
  const antes = fotografia(ids);
  avisos.length = 0;
  let n = 0;
  const acesso = { empresaId: c.ea, usuarioId: c.adm.id, veTudo: true };
  assert.throws(() => atendimento.transferirLote(acesso, c.ana.id, { destino_id: c.bia.id, conversa_ids: ids },
    { auditar: () => { if (++n === 2) throw new Error('auditoria fora'); } }), /auditoria fora/);
  assert.deepEqual(fotografia(ids), antes);
  assert.equal(avisos.length, 0);
});

test('número sem meio autorizado: canal que não atende mais a empresa', async () => {
  const c = cenario();
  const cnInteg = canal(c.ea, c.sup);
  const a1 = conversa(c.ea, cnInteg, c.sup, c.ana);
  db.prepare("UPDATE canais SET uso = 'integracao' WHERE id = ?").run(cnInteg);
  let r = await c.adm.ir(`/usuarios/${c.ana.id}/transferir-atendimentos`, { metodo: 'POST', corpo: { destino_id: c.bia.id, conversa_ids: [a1] } });
  assert.equal(r.status, 409);
  assert.deepEqual(r.corpo.erro.detalhe.pendencias[0].motivos, ['sem_meio_autorizado']);
  assert.equal(resp(a1), c.ana.id);
});

test('número individual (esquema da proposta §1.5, só no teste): transferir não concede uso e não mexe na sessão', async () => {
  // Banco separado: as colunas e a tabela da proposta não podem vazar para os outros testes.
  const pasta2 = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-f3-ind-'));
  const db2 = abrirBanco({ arquivo: path.join(pasta2, 'talk.db') });
  const atd2 = new Atendimento({ db: db2 });
  try {
    aplicarEsquemaAcessoProva(db2);
    const t = agora();
    const ins = (sql, ...v) => db2.prepare(sql).run(...v);
    ins('INSERT INTO empresas (id, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?)', 'e1', 'Alfa', t, t);
    for (const [id, nome, tel] of [['u_ana', 'Ana', '5565900007001'], ['u_bia', 'Bia', '5565900007002'], ['u_adm', 'Adm', '5565900007003']]) {
      ins('INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?)', id, nome, tel, t, t);
      ins('INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)', `m_${id}`, 'e1', id, id === 'u_adm' ? 'admin_empresa' : 'atendente', t, t);
    }
    ins('INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)', 's1', 'e1', 'sup', 'Suporte', t, t);
    ins('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?), (?, ?)', 's1', 'u_ana', 's1', 'u_bia');
    ins(`INSERT INTO canais (id, empresa_dona_id, nome, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em, uso, atendimento_empresa_id, setor_padrao_id, tipo_numero, titular_usuario_id)
      VALUES ('c_ind', 'e1', 'Celular da Ana', 'wweb', 'conectado', ?, 1, 'ses_ind', ?, ?, 'atendimento', 'e1', 's1', 'individual', 'u_ana')`, t, t, t);
    ins("INSERT INTO canal_autorizacoes (empresa_id, canal_id, usuario_id, pode_ver, pode_enviar, origem, concedida_em) VALUES ('e1', ?, ?, 1, 1, 'titular', ?)", 'c_ind', 'u_ana', t);
    ins('INSERT INTO contatos (id, empresa_id, telefone, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)', 'ct1', 'e1', '5565911112222', 'Cliente', t, t);
    ins(`INSERT INTO conversas (id, empresa_id, protocolo, canal_id, contato_id, setor_id, responsavel_id, aberta_em, atualizada_em)
      VALUES ('cv1', 'e1', '2026-000001', 'c_ind', 'ct1', 's1', 'u_ana', ?, ?)`, t, t);
    const acesso = { empresaId: 'e1', usuarioId: 'u_adm', veTudo: true };
    const autorizacoes = () => db2.prepare('SELECT * FROM canal_autorizacoes ORDER BY usuario_id').all();
    const sessaoDoNumero = () => db2.prepare('SELECT ligado, estado, titular_usuario_id, tipo_numero FROM canais WHERE id = ?').get('c_ind');
    const antesAut = autorizacoes(); const antesNum = sessaoDoNumero();

    assert.equal(atd2.atendimentosEmAndamento(acesso, 'u_ana').itens[0].numero.tipo, 'individual');
    const tentar = () => atd2.transferirLote(acesso, 'u_ana', { destino_id: 'u_bia', conversa_ids: ['cv1'] });
    const motivos = () => { try { tentar(); return null; } catch (e) { return e.detalhe?.pendencias?.[0]?.motivos; } };
    assert.deepEqual(motivos(), ['sem_meio_autorizado'], 'sem autorização no número individual');
    db2.prepare("INSERT INTO canal_autorizacoes (empresa_id, canal_id, usuario_id, pode_ver, pode_enviar, concedida_em) VALUES ('e1', ?, ?, 1, 0, ?)").run('c_ind', 'u_bia', t);
    assert.deepEqual(motivos(), ['sem_meio_autorizado'], 'só ver não basta para continuar');
    db2.prepare('UPDATE canal_autorizacoes SET pode_enviar = 1, revogada_em = ? WHERE usuario_id = ?').run(t, 'u_bia');
    assert.deepEqual(motivos(), ['sem_meio_autorizado'], 'autorização revogada não vale');
    assert.equal(db2.prepare('SELECT responsavel_id FROM conversas WHERE id = ?').get('cv1').responsavel_id, 'u_ana');
    assert.deepEqual(sessaoDoNumero(), antesNum);

    // Com autorização explícita prévia (dada fora da transferência), passa — e nada é concedido ou revogado.
    db2.prepare('UPDATE canal_autorizacoes SET revogada_em = NULL WHERE usuario_id = ?').run('u_bia');
    const comBia = autorizacoes();
    const r = tentar();
    assert.equal(r.transferidos[0].responsavel.id, 'u_bia');
    assert.deepEqual(autorizacoes(), comBia, 'transferir não cria nem altera autorização');
    assert.deepEqual(autorizacoes().find(a => a.usuario_id === 'u_ana'), antesAut.find(a => a.usuario_id === 'u_ana'), 'a do titular continua como estava');
    assert.deepEqual(sessaoDoNumero(), antesNum, 'sessão do número intocada');
  } finally {
    db2.close();
    fs.rmSync(pasta2, { recursive: true, force: true });
  }
});

test('inativação bloqueada com atendimento em andamento; libera depois de transferir; corrida com nova atribuição', async () => {
  const c = cenario();
  const a1 = conversa(c.ea, c.cn, c.sup, c.ana);
  const a2 = conversa(c.ea, c.cn, c.fin, c.ana);
  const fila = conversa(c.ea, c.cn, c.sup, null);
  const inativar = () => c.adm.ir(`/usuarios/${c.ana.id}`, { metodo: 'PUT', corpo: { situacao: 'inativo' } });
  const situacao = () => db.prepare('SELECT situacao FROM membros WHERE usuario_id = ? AND empresa_id = ?').get(c.ana.id, c.ea).situacao;

  let r = await inativar();
  assert.equal(r.status, 409);
  assert.equal(r.corpo.erro.detalhe.motivo, 'atendimentos_em_andamento');
  assert.equal(r.corpo.erro.detalhe.total, 2);
  assert.equal(r.corpo.erro.detalhe.caminho, `/usuarios/${c.ana.id}/atendimentos-em-andamento`);
  assert.equal(situacao(), 'ativo', 'nada alterado');
  assert.equal((await c.ana.ir('/conversas/contadores')).status, 200, 'sessão da Ana continua');

  assert.equal((await c.adm.ir(`/usuarios/${c.ana.id}/transferir-atendimentos`, { metodo: 'POST', corpo: { destino_id: c.bia.id, conversa_ids: [a1] } })).status, 200);
  assert.equal((await c.adm.ir(`/usuarios/${c.ana.id}/transferir-atendimentos`, { metodo: 'POST', corpo: { destino_id: c.caio.id, conversa_ids: [a2] } })).status, 200);
  // Corrida: antes da inativação, a Ana assume uma conversa nova da fila → bloqueia de novo.
  assert.equal((await c.ana.ir(`/conversas/${fila}/assumir`, { metodo: 'POST' })).status, 200);
  r = await inativar();
  assert.equal(r.status, 409);
  assert.equal(r.corpo.erro.detalhe.total, 1);
  assert.equal((await c.adm.ir(`/usuarios/${c.ana.id}/transferir-atendimentos`, { metodo: 'POST', corpo: { destino_id: c.bia.id, conversa_ids: [fila] } })).status, 200);

  r = await inativar();
  assert.equal(r.status, 200);
  assert.equal(situacao(), 'inativo');
  // Depois de inativada: não assume (sessão caiu) nem recebe transferência.
  const nova = conversa(c.ea, c.cn, c.sup, null);
  assert.equal((await c.ana.ir(`/conversas/${nova}/assumir`, { metodo: 'POST' })).status, 401);
  assert.equal((await c.adm.ir(`/conversas/${nova}/transferir`, { metodo: 'POST', corpo: { responsavel_id: c.ana.id } })).status, 400);
  assert.equal(resp(nova), null);
  // Pessoa já inativa ainda aparece para conferência (lista vazia) e o histórico ficou.
  const lista = await c.adm.ir(`/usuarios/${c.ana.id}/atendimentos-em-andamento`);
  assert.equal(lista.status, 200);
  assert.equal(lista.corpo.usuario.situacao, 'inativo');
  assert.equal(lista.corpo.total, 0);
  assert.ok(itens(a1).some(i => i.texto === 'Olá, preciso de ajuda'));
  // Outras alterações sem inativar continuam como antes (nome de quem tem atendimento).
  const comAtd = conversa(c.ea, c.cn, c.sup, c.bia);
  assert.equal((await c.adm.ir(`/usuarios/${c.bia.id}`, { metodo: 'PUT', corpo: { nome: 'Bia Souza' } })).status, 200);
  assert.equal(resp(comAtd), c.bia.id);
});

// ── Corrida entre atribuição e inativação (transferência individual, assumir, reabrir) ──────────
// A inativação é simulada na janela entre a pré-validação e a transação que grava (o _quem roda
// exatamente ali): é o que acontece quando outra requisição termina no meio (ex.: anexo subindo).
function inativarNaJanela(usuarioId, empresaId) {
  const original = atendimento._quem;
  atendimento._quem = function (...a) {
    atendimento._quem = original;
    db.prepare("UPDATE membros SET situacao = 'inativo' WHERE usuario_id = ? AND empresa_id = ?").run(usuarioId, empresaId);
    return original.apply(this, a);
  };
  return () => { atendimento._quem = original; };
}
const retornosDe = (id) => db.prepare('SELECT COUNT(*) AS n FROM retornos WHERE conversa_id = ?').get(id).n;
function comChamado(empresaId, conversaId) {
  const app = novoId('aplicacao'); const t = agora();
  db.prepare('INSERT INTO aplicacoes (id, empresa_id, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?)').run(app, empresaId, 'Origem fictícia', t, t);
  db.prepare('INSERT INTO conversa_referencias (conversa_id, aplicacao_id, sistema, ref_id, criado_em) VALUES (?, ?, ?, ?, ?)').run(conversaId, app, 'teste', `CH-${conversaId.slice(-8)}`, t);
}

test('corrida: inativação do destino vence a transferência individual → nada gravado', async () => {
  const c = cenario();
  const cv = conversa(c.ea, c.cn, c.sup, c.ana);
  comChamado(c.ea, cv);
  const antes = fotografia([cv]);
  avisos.length = 0;
  const restaurar = inativarNaJanela(c.bia.id, c.ea);
  try {
    const r = await c.adm.ir(`/conversas/${cv}/transferir`, { metodo: 'POST', corpo: { responsavel_id: c.bia.id } });
    assert.equal(r.status, 400);
    assert.ok(r.corpo.erro.campos.responsavel_id);
  } finally { restaurar(); }
  assert.deepEqual(fotografia([cv]), antes);
  assert.equal(retornosDe(cv), 0, 'nenhum retorno de transação desfeita');
  assert.equal(avisos.length, 0);
});

test('corrida: transferência vence → a inativação do destino é recusada depois', async () => {
  const c = cenario();
  const cv = conversa(c.ea, c.cn, c.sup, c.ana);
  assert.equal((await c.adm.ir(`/conversas/${cv}/transferir`, { metodo: 'POST', corpo: { responsavel_id: c.bia.id } })).status, 200);
  const r = await c.adm.ir(`/usuarios/${c.bia.id}`, { metodo: 'PUT', corpo: { situacao: 'inativo' } });
  assert.equal(r.status, 409);
  assert.equal(r.corpo.erro.detalhe.motivo, 'atendimentos_em_andamento');
});

test('corrida: inativado entre a sessão e a gravação não assume (nem pelo responder/anexar) nem reabre', () => {
  const c = cenario();
  const fila = conversa(c.ea, c.cn, c.sup, null);
  comChamado(c.ea, fila);
  const acessoAna = { empresaId: c.ea, usuarioId: c.ana.id, veTudo: false };
  avisos.length = 0;
  let restaurar = inativarNaJanela(c.ana.id, c.ea);
  try {
    assert.throws(() => atendimento.assumir(acessoAna, fila), (e) => e.codigo === 'sem_permissao');
  } finally { restaurar(); }
  assert.equal(resp(fila), null);
  assert.equal(retornosDe(fila), 0);
  assert.equal(avisos.length, 0);
  // responder e anexar assumem pela mesma função: com o vínculo já inativo, nada é atribuído nem enviado.
  assert.throws(() => atendimento.responder(acessoAna, fila, 'Oi'), (e) => e.codigo === 'sem_permissao' || e.codigo === 'envio_desligado' || e.codigo === 'canal_desconectado');
  assert.equal(resp(fila), null);
  db.prepare("UPDATE membros SET situacao = 'ativo' WHERE usuario_id = ? AND empresa_id = ?").run(c.ana.id, c.ea);

  // Reabrir: a conversa encerrada volta com quem reabre; inativado na janela → continua encerrada.
  const fechada = conversa(c.ea, c.cn, c.sup, c.bia);
  db.prepare("UPDATE conversas SET situacao = 'encerrada', encerrada_em = ? WHERE id = ?").run(agora(), fechada);
  const acessoBia = { empresaId: c.ea, usuarioId: c.bia.id, veTudo: false };
  restaurar = inativarNaJanela(c.bia.id, c.ea);
  try {
    assert.throws(() => atendimento.reabrir(acessoBia, fechada), (e) => e.codigo === 'sem_permissao');
  } finally { restaurar(); }
  assert.equal(db.prepare('SELECT situacao FROM conversas WHERE id = ?').get(fechada).situacao, 'encerrada');
  // Sem corrida, nada muda: assumir e reabrir continuam funcionando para quem está ativo.
  db.prepare("UPDATE membros SET situacao = 'ativo' WHERE usuario_id = ? AND empresa_id = ?").run(c.bia.id, c.ea);
  assert.equal(atendimento.assumir(acessoAna, fila).responsavel_id, c.ana.id);
  assert.equal(atendimento.reabrir(acessoBia, fechada).responsavel_id, c.bia.id);
});

test('lote: inativação do destino entre conferir e transferir vira pendência', async () => {
  const c = cenario();
  const cv = conversa(c.ea, c.cn, c.sup, c.ana);
  const ir = (conferir) => c.adm.ir(`/usuarios/${c.ana.id}/transferir-atendimentos`, { metodo: 'POST', corpo: { destino_id: c.bia.id, conversa_ids: [cv], conferir } });
  assert.equal((await ir(true)).status, 200);
  const outra = new Database(arquivo);
  try { outra.prepare("UPDATE membros SET situacao = 'inativo' WHERE usuario_id = ? AND empresa_id = ?").run(c.bia.id, c.ea); } finally { outra.close(); }
  const r = await ir(false);
  assert.equal(r.status, 409);
  assert.deepEqual(r.corpo.erro.detalhe.pendencias[0].motivos, ['destino_inativo']);
  assert.equal(resp(cv), c.ana.id);
});
