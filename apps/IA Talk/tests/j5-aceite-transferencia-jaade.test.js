'use strict';

// Jaade · frente Claude — J2A Consultoria.
// J5 (F06.2 e F06.3): controle das transferências pedidas pela automação (migração 27): prazo de aceite
// por empresa e setor, reserva ao consultor pedido, aceite (assumir), recusa com motivo, expiração,
// cancelamento, redirecionamento à fila, concorrência, eventos transferencia.* e indicadores.
// Simulações F06.3: indisponibilidade (não responde → expira), recusa, dois aceites, retomada pela Jaade,
// aviso só ao destinatário previsto e histórico da troca de responsável.
// Banco em memória, sem WhatsApp e sem rede (canal e fetch falsos). Dados fictícios.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { novoId, agora } = require('../backend/ids');
const { Atendimento } = require('../backend/atendimento/servico');
const { DespachanteWebhooks } = require('../backend/webhooks/despachante');
const { Despachante } = require('../backend/mensagens/despachante');
const tokensAplicacao = require('../backend/acesso/tokens-aplicacao');
const { criarApp } = require('../backend/servidor');

cifra.definirChaveParaTeste(crypto.randomBytes(32));

const TEL = { rafael: '5565999990001', carla: '5565999990002', sup: '5565999990003' };
const t0 = agora();
let db; let atendimento; let despachante; let servidor; let base; let token; let tokenOutra;
const ids = {};
const envios = [];
let seq = 0; let cli = 0;

const msg = (de, texto) => ({ id_provedor: `false_${de}@c.us_${++seq}`, id_decisao: String(seq), de: { tipo: 'telefone', valor: de },
  tipo: 'texto', texto, nome: `Cliente ${seq}`, em: agora() });
const acesso = (quem, veTudo = false) => ({ empresaId: ids.e1, usuarioId: ids[quem], veTudo, rotinas: [] });
const conversa = (id) => db.prepare('SELECT * FROM conversas WHERE id = ?').get(id);
const tr = (id) => db.prepare('SELECT * FROM transferencias_automacao WHERE id = ?').get(id);
const eventosDe = (cvId) => db.prepare('SELECT tipo, corpo FROM webhook_eventos WHERE conversa_id = ? ORDER BY criado_em, rowid').all(cvId)
  .map(e => ({ tipo: e.tipo, dados: JSON.parse(e.corpo).dados }));
// Drena a fila de envio do canal (cada passada do despachante trata uma mensagem).
async function despachar() {
  for (let i = 0; i < 30; i++) {
    if (!db.prepare("SELECT 1 FROM mensagens WHERE canal_id = ? AND estado IN ('aceita', 'aguardando')").get(ids.canal)) return;
    await despachante._cuidarDoCanal(db.prepare('SELECT * FROM canais WHERE id = ?').get(ids.canal));
  }
}

async function api(caminho, { metodo = 'GET', corpo, chave, tk = token } = {}) {
  const r = await fetch(`${base}/app/ia-talk/api/v1${caminho}`, { method: metodo,
    headers: { Authorization: `Bearer ${tk}`, 'Content-Type': 'application/json', ...(chave ? { 'Idempotency-Key': chave } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined });
  return { status: r.status, corpo: await r.json().catch(() => null), cab: r.headers };
}

// Cliente novo escreve → conversa com a Jaade; a Jaade pede humano (com ou sem consultor).
async function conversaTransferida({ consultor = null, setor = 'suporte' } = {}) {
  const tel = `55659888800${String(++cli).padStart(2, '0')}`;
  atendimento.receber(ids.canal, msg(tel, 'Preciso de um consultor'));
  const cv = db.prepare(`SELECT cv.* FROM conversas cv JOIN contatos c ON c.id = cv.contato_id WHERE c.telefone = ? AND cv.situacao = 'aberta'`).get(tel);
  assert.equal(cv.automacao_aplicacao_id, ids.app);
  const r = await api(`/conversas/${cv.id}/transferir`, { metodo: 'POST', chave: `trf-${crypto.randomBytes(6).toString('hex')}`,
    corpo: { setor, consultor, motivo: 'Cliente pediu atendimento humano', responsavel_versao: cv.responsavel_versao } });
  assert.equal(r.status, 202, JSON.stringify(r.corpo));
  return { cv: conversa(cv.id), t: r.corpo.transferencia, r: r.corpo };
}

// Prazo de aceite do setor Suporte (bloco distribuição; 0 = sem prazo).
function prazoDoSuporte(min) {
  const s = db.prepare('SELECT versao FROM setores WHERE id = ?').get(ids.suporte);
  atendimento.atualizarSetor(acesso('sup', true), ids.suporte, { versao: s.versao, distribuicao: { transferencia_aceite_min: min } });
}

test.before(async () => {
  db = abrirBanco({ arquivo: ':memory:' });
  const t = t0;
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ids.e1 = novoId('empresa'); ids.e2 = novoId('empresa');
  ins("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'J2A', 'j2a', ?, ?)", ids.e1, t, t);
  ins("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'Outra', 'outra', ?, ?)", ids.e2, t, t);
  ids.jaade = novoId('setor'); ids.suporte = novoId('setor');
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'jaade', 'Jaade', ?, ?)", ids.jaade, ids.e1, t, t);
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'suporte', 'Suporte', ?, ?)", ids.suporte, ids.e1, t, t);
  ids.canal = novoId('canal');
  const teste = Array.from({ length: 40 }, (_, i) => `55659888800${String(i + 1).padStart(2, '0')}`).concat(Object.values(TEL));
  ins(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em,
      envio_modo, recebimento_modo, numeros_teste, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES (?, ?, 'J2A', '5565900000000', 'wweb', 'conectado', ?, 1, 's1', ?, ?, 'teste', 'todos', ?, 'atendimento', ?, ?)`,
  ids.canal, ids.e1, t, t, t, JSON.stringify(teste), ids.e1, ids.jaade);
  for (const [k, nome] of [['rafael', 'Rafael Souza'], ['carla', 'Carla Lima'], ['sup', 'Sueli Supervisora']]) {
    ids[k] = novoId('usuario');
    ins('INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?)', ids[k], nome, TEL[k], t, t);
    ins("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, 'atendente', ?, ?)", novoId('membro'), ids.e1, ids[k], t, t);
    ins('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)', ids.suporte, ids[k]);
  }
  ids.app = novoId('aplicacao'); ids.outra = novoId('aplicacao');
  ins(`INSERT INTO aplicacoes (id, empresa_id, nome, situacao, escopos, webhook_url, webhook_ativo, webhook_segredo_cifrado, criado_em, atualizado_em)
    VALUES (?, ?, 'Jaade', 'ativa', '["mensagens:enviar","conversas:ler","atendimento:transferir"]', 'https://jaade.teste/webhook', 1, ?, ?, ?)`,
  ids.app, ids.e1, cifra.cifrar('whsec_teste'), t, t);
  ins(`INSERT INTO aplicacoes (id, empresa_id, nome, situacao, escopos, criado_em, atualizado_em)
    VALUES (?, ?, 'Outra', 'ativa', '["atendimento:transferir"]', ?, ?)`, ids.outra, ids.e2, t, t);
  ins('INSERT INTO aplicacao_canais (aplicacao_id, canal_id) VALUES (?, ?)', ids.app, ids.canal);
  ins('UPDATE setores SET automacao_aplicacao_id = ? WHERE id = ?', ids.app, ids.jaade);
  // Piloto restrito (17/12): a automação só atende contatos da lista do setor; aqui, os clientes sintéticos do teste.
  ins('UPDATE setores SET distribuicao = ? WHERE id = ?', JSON.stringify({ automacao_contatos: Array.from({ length: 49 }, (_, i) => `55659888800${String(i + 1).padStart(2, '0')}`) }), ids.jaade);
  token = tokensAplicacao.gerar(db, { aplicacaoId: ids.app, empresaId: ids.e1 }).token;
  tokenOutra = tokensAplicacao.gerar(db, { aplicacaoId: ids.outra, empresaId: ids.e2 }).token;

  const webhooks = new DespachanteWebhooks({ db, fetchFn: async () => ({ status: 200 }), log: { error() {} } });
  webhooks.acordar = () => {};
  const supervisorFalso = { filhos: new Map([[ids.canal, {}]]), enviar: async (_c, env) => { envios.push(env); return { ok: true, id_provedor: `sim_${++seq}` }; } };
  despachante = new Despachante({ db, supervisor: supervisorFalso, intervaloMinimoMs: 0, variacaoMs: 0, esperas: [10] });
  atendimento = new Atendimento({ db, despachante: { acordar() {} }, webhooksDespachante: webhooks });
  servidor = http.createServer(criarApp({ db, log: { error() {} }, atendimento }));
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}`;
});

test.after(() => { servidor?.close(); });

test('desligado por padrão: sem prazo configurado não há reserva e nada expira', async () => {
  const { t, cv } = await conversaTransferida({ consultor: ids.rafael });
  assert.equal(t.prazo_em, null);
  assert.equal(t.reservada, false);
  assert.equal(atendimento.vencerTransferencias(Date.now() + 365 * 86400_000), 0);
  assert.equal(atendimento.contadores(acesso('carla')).fila, 1, 'todo o setor vê na fila');
  atendimento.encerrar(acesso('sup', true), cv.id, { motivo: 'teste' });
});

test('prazo por empresa e setor: política da empresa vale até o setor personalizar; valores inválidos recusados', async () => {
  const pol = atendimento.politica(acesso('sup', true));
  atendimento.atualizarPolitica(acesso('sup', true), { versao: pol.versao ?? pol.politica?.versao ?? 0, distribuicao: { transferencia_aceite_min: 5 } });
  let { t, cv } = await conversaTransferida({ consultor: ids.rafael });
  let min = Math.round((Date.parse(t.prazo_em) - Date.parse(t.criada_em)) / 60000);
  assert.equal(min, 5, 'herdou da empresa');
  atendimento.encerrar(acesso('sup', true), cv.id, { motivo: 'teste' });
  prazoDoSuporte(2);
  ({ t, cv } = await conversaTransferida({ consultor: ids.rafael }));
  min = Math.round((Date.parse(t.prazo_em) - Date.parse(t.criada_em)) / 60000);
  assert.equal(min, 2, 'personalizado no setor');
  assert.equal(t.reservada, true);
  atendimento.encerrar(acesso('sup', true), cv.id, { motivo: 'teste' });
  const s = db.prepare('SELECT versao FROM setores WHERE id = ?').get(ids.suporte);
  assert.throws(() => atendimento.atualizarSetor(acesso('sup', true), ids.suporte, { versao: s.versao, distribuicao: { transferencia_aceite_min: 2000 } }),
    (e) => e.codigo === 'requisicao_invalida' && /transferência da automação/.test(e.campos.distribuicao));
});

test('reserva: só o consultor pedido vê na Fila e assume; outro do setor não; aviso só para ele', async () => {
  envios.length = 0;
  const { t, cv } = await conversaTransferida({ consultor: ids.rafael });
  assert.equal(atendimento.contadores(acesso('carla')).fila, 0, 'Carla não vê a reservada');
  assert.equal(atendimento.contadores(acesso('rafael')).fila, 1, 'Rafael vê');
  assert.throws(() => atendimento.assumir(acesso('carla'), cv.id), (e) => e.codigo === 'conflito' && /reservada para Rafael Souza/.test(e.message));
  await despachar();
  assert.deepEqual(envios.map(e => e.destinatario.valor), [TEL.rafael], 'aviso só ao destinatário previsto');
  assert.match(envios[0].texto, /Reservada para você por 2 min/);
  // Aceite = assumir pelo consultor pedido.
  atendimento.assumir(acesso('rafael'), cv.id);
  const feita = tr(t.id);
  assert.equal(feita.situacao, 'aceita');
  assert.equal(feita.consultor_efetivo_id, ids.rafael);
  assert.equal(feita.reservada, 0);
  const evs = eventosDe(cv.id).map(e => e.tipo);
  assert.deepEqual(evs.slice(-2), ['conversa.responsavel_alterado', 'transferencia.aceita'], 'troca primeiro, decisão depois');
  const aceita = eventosDe(cv.id).at(-1).dados;
  assert.deepEqual(aceita.transferencia.consultor_solicitado, { id: ids.rafael, nome: 'Rafael Souza' });
  assert.deepEqual(aceita.transferencia.consultor_efetivo, { id: ids.rafael, nome: 'Rafael Souza' });
  assert.equal(aceita.conversa.responsavel.tipo, 'pessoa');
  assert.equal(typeof aceita.transferencia.segundos_ate_decisao, 'number');
  assert.equal(aceita.na_fila, false);
  const alterado = eventosDe(cv.id).at(-2).dados;
  assert.equal(alterado.motivo, 'assumida', 'a Jaade fica sabendo de quem assumiu');
  atendimento.encerrar(acesso('rafael'), cv.id, { motivo: 'teste' });
});

test('supervisão pode assumir a reservada: aceita com consultor efetivo diferente do pedido', async () => {
  const { t, cv } = await conversaTransferida({ consultor: ids.rafael });
  atendimento.assumir(acesso('sup', true), cv.id);
  const feita = tr(t.id);
  assert.equal(feita.situacao, 'aceita');
  assert.equal(feita.consultor_solicitado_id, ids.rafael);
  assert.equal(feita.consultor_efetivo_id, ids.sup);
  atendimento.encerrar(acesso('sup', true), cv.id, { motivo: 'teste' });
});

test('recusa: motivo obrigatório, só o pedido ou a supervisão, uma vez; vai para a fila de todos', async () => {
  const { t, cv } = await conversaTransferida({ consultor: ids.rafael });
  assert.throws(() => atendimento.recusarTransferencia(acesso('rafael'), cv.id, { motivo: '' }), (e) => e.codigo === 'requisicao_invalida');
  assert.throws(() => atendimento.recusarTransferencia(acesso('carla'), cv.id, { motivo: 'não é comigo' }), (e) => e.codigo === 'sem_permissao');
  const r = atendimento.recusarTransferencia(acesso('rafael'), cv.id, { motivo: 'Em reunião com outro cliente' });
  assert.equal(r.transferencia.situacao, 'recusada');
  assert.deepEqual(r.transferencia.recusa, { motivo: 'Em reunião com outro cliente', por: { id: ids.rafael, nome: 'Rafael Souza' } });
  assert.throws(() => atendimento.recusarTransferencia(acesso('rafael'), cv.id, { motivo: 'de novo' }), (e) => e.codigo === 'conflito');
  assert.equal(atendimento.contadores(acesso('carla')).fila, 1, 'redirecionada: Carla vê na fila');
  const ev = eventosDe(cv.id).at(-1);
  assert.equal(ev.tipo, 'transferencia.recusada');
  assert.equal(ev.dados.na_fila, true);
  assert.equal(ev.dados.transferencia.recusa.motivo, 'Em reunião com outro cliente');
  // Depois da recusa, outra pessoa do setor assume sem reabrir a transferência.
  atendimento.assumir(acesso('carla'), cv.id);
  assert.equal(tr(t.id).situacao, 'recusada', 'decisão não muda');
  assert.equal(eventosDe(cv.id).filter(e => e.tipo.startsWith('transferencia.')).length, 1);
  atendimento.encerrar(acesso('carla'), cv.id, { motivo: 'teste' });
});

test('indisponibilidade (F06.3): ninguém responde → expira pelo ciclo de vencimento, aviso atrasado descartado', async () => {
  envios.length = 0;
  const { t, cv } = await conversaTransferida({ consultor: ids.rafael });
  assert.equal(atendimento.vencerTransferencias(Date.now() + 60_000), 0, 'antes do prazo nada vence');
  assert.equal(atendimento.vencerTransferencias(Date.now() + 3 * 60_000), 1);
  assert.equal(atendimento.vencerTransferencias(Date.now() + 3 * 60_000), 0, 'vence uma vez só');
  assert.equal(tr(t.id).situacao, 'expirada');
  assert.equal(atendimento.contadores(acesso('carla')).fila, 1, 'fila de todos depois de vencer');
  const ev = eventosDe(cv.id).at(-1);
  assert.equal(ev.tipo, 'transferencia.expirada');
  assert.equal(ev.dados.transferencia.consultor_efetivo, null);
  await despachar();
  assert.equal(envios.length, 0, 'o aviso que não saiu a tempo não sai mais');
  const hist = db.prepare("SELECT texto FROM conversa_itens WHERE conversa_id = ? AND categoria = 'evento' ORDER BY rowid DESC LIMIT 1").get(cv.id);
  assert.match(hist.texto, /Prazo para aceitar a transferência venceu/);
  atendimento.encerrar(acesso('sup', true), cv.id, { motivo: 'teste' });
});

test('concorrência: aceite antes do vencimento ganha; recusa depois do aceite é recusada', async () => {
  const { t, cv } = await conversaTransferida({ consultor: ids.rafael });
  atendimento.assumir(acesso('rafael'), cv.id);
  assert.equal(atendimento.vencerTransferencias(Date.now() + 10 * 60_000), 0);
  assert.throws(() => atendimento.recusarTransferencia(acesso('rafael'), cv.id, { motivo: 'tarde' }), (e) => e.codigo === 'conflito');
  assert.equal(tr(t.id).situacao, 'aceita');
  atendimento.encerrar(acesso('rafael'), cv.id, { motivo: 'teste' });
});

test('dois aceites (F06.3, sem reserva): um só fica com a conversa e há um só evento de aceite', async () => {
  prazoDoSuporte(0);
  const { t, cv } = await conversaTransferida({ consultor: ids.rafael });
  atendimento.assumir(acesso('carla'), cv.id);
  assert.throws(() => atendimento.assumir(acesso('rafael'), cv.id), (e) => e.codigo === 'conflito');
  assert.equal(conversa(cv.id).responsavel_id, ids.carla);
  assert.equal(tr(t.id).consultor_efetivo_id, ids.carla, 'efetivo ≠ pedido');
  assert.equal(eventosDe(cv.id).filter(e => e.tipo === 'transferencia.aceita').length, 1);
  atendimento.encerrar(acesso('carla'), cv.id, { motivo: 'teste' });
  prazoDoSuporte(2);
});

test('cancelamento: encerrar com a transferência aguardando → cancelada com o motivo', async () => {
  const { t, cv } = await conversaTransferida({ consultor: ids.rafael });
  atendimento.encerrar(acesso('sup', true), cv.id, { motivo: 'cliente desistiu' });
  assert.equal(tr(t.id).situacao, 'cancelada');
  assert.equal(tr(t.id).cancelamento_motivo, 'encerrada');
  assert.equal(eventosDe(cv.id).at(-1).tipo, 'transferencia.cancelada');
});

test('retomada (F06.3): humano devolve à Jaade, ela transfere de novo; histórico preserva cada troca', async () => {
  const { t, cv } = await conversaTransferida({ consultor: ids.rafael });
  atendimento.assumir(acesso('rafael'), cv.id);
  atendimento.transferir(acesso('rafael'), cv.id, { setor_id: ids.jaade });
  const voltou = conversa(cv.id);
  assert.equal(voltou.automacao_aplicacao_id, ids.app, 'Jaade retomou');
  const r = await api(`/conversas/${cv.id}/transferir`, { metodo: 'POST', chave: 'trf-retomada-0001',
    corpo: { setor: 'suporte', motivo: 'Precisa de humano de novo', responsavel_versao: voltou.responsavel_versao } });
  assert.equal(r.status, 202);
  assert.notEqual(r.corpo.transferencia.id, t.id, 'transferência nova');
  const linhas = db.prepare('SELECT situacao FROM transferencias_automacao WHERE conversa_id = ? ORDER BY criada_em, rowid').all(cv.id).map(x => x.situacao);
  assert.deepEqual(linhas, ['aceita', 'aguardando']);
  const hist = db.prepare("SELECT texto FROM conversa_itens WHERE conversa_id = ? AND categoria = 'evento' ORDER BY rowid").all(cv.id).map(x => x.texto).join('\n');
  assert.match(hist, /pediu atendimento humano[\s\S]*Rafael Souza assumiu[\s\S]*transferiu para o setor Jaade[\s\S]*pediu atendimento humano/);
  const versoes = eventosDe(cv.id).filter(e => e.tipo === 'conversa.responsavel_alterado').map(e => e.dados.responsavel_versao);
  assert.deepEqual(versoes, [...versoes].sort((a, b) => a - b), 'versões sempre crescentes');
  atendimento.encerrar(acesso('sup', true), cv.id, { motivo: 'teste' });
});

test('API: consulta da transferência só pela aplicação dona; indicadores por situação', async () => {
  const { t, cv } = await conversaTransferida({ consultor: ids.rafael });
  const minha = await api(`/transferencias/${t.id}`);
  assert.equal(minha.status, 200);
  assert.equal(minha.corpo.situacao, 'aguardando');
  assert.equal((await api(`/transferencias/${t.id}`, { tk: tokenOutra })).status, 404);
  atendimento.assumir(acesso('rafael'), cv.id);
  const ind = await api('/transferencias/indicadores');
  assert.equal(ind.status, 200);
  const p = ind.corpo.por_situacao;
  assert.ok(p.aceita >= 4 && p.recusada === 1 && p.expirada === 1 && p.cancelada >= 1, JSON.stringify(ind.corpo));
  assert.ok(ind.corpo.aceitas_pelo_solicitado >= 3);
  assert.equal(typeof ind.corpo.tempo_medio_aceite_s, 'number');
  assert.equal((await api('/transferencias/indicadores', { tk: tokenOutra })).corpo.total, 0, 'outra empresa não vê');
  atendimento.encerrar(acesso('rafael'), cv.id, { motivo: 'teste' });
});

test('o ciclo de vencimento é o dos batimentos existentes (sem agendador novo)', () => {
  let chamadas = 0;
  const original = atendimento.vencerTransferencias.bind(atendimento);
  atendimento.vencerTransferencias = (...a) => { chamadas++; return original(...a); };
  atendimento.iniciarBatimentos(60_000, 60_000);
  atendimento.pararBatimentos();
  atendimento.vencerTransferencias = original;
  assert.equal(chamadas, 1);
});
