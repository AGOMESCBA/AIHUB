'use strict';

// Jaade · frente Claude — J2A Consultoria.
// J8 (prioridade de 17/12): proteção do piloto restrito no número compartilhado.
//   - entrada: só o contato da lista do canal (recebimento "teste") entra no Talk e na automação do
//     setor de teste; o IA Command decide primeiro (usuário do ERP continua com o assistente); contato
//     fora do piloto segue o fluxo anterior (IA Command responde como hoje), com o IA Service no ar ou não;
//   - saída: envio "teste" — nada sai do Talk para fora da lista, nem pela API da aplicação;
//   - código de verificação: vai à automação, nunca ao histórico, ao Terminal, ao IA Command nem ao
//     corpo guardado do webhook depois da entrega;
//   - reversão: desligar a automação devolve as conversas à fila do setor, sem perder mensagens;
//   - exemplos sanitizados do evento recebido e da resposta aceita (item, versão e repetição).
// IA Command REAL em memória (mesmo preparo de c9-compartilhado.test.js), IA Talk real em memória,
// supervisor real (regra de recebimento), webhook com fetch falso. Nada sai para a rede externa.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const express = require('express');
const Database = require('better-sqlite3');

// ── IA Command em memória ─────────────────────────────────────────────────────
const IAC = path.join(__dirname, '../../IA Command');
const iacDb = new Database(':memory:');
iacDb.pragma('foreign_keys = ON');
for (const m of [...require(path.join(IAC, 'modules/database/migrations'))].sort((a, b) => a.version - b.version)) { iacDb.exec(m.sql || ''); if (m.run) m.run(iacDb); }
require(path.join(IAC, 'modules/database')).getDB = () => iacDb;
require.cache[require.resolve(path.join(__dirname, '../../../modules/empresas/database'))] = { exports: { buscarPorId: () => ({ razao_social: 'J2A Consultoria' }) } };
const WhatsAppService = require(path.join(IAC, 'modules/whatsapp/service'));
const rotasExternas = require(path.join(IAC, 'modules/whatsapp/servico-externo-routes'));
const talkIac = require(path.join(IAC, 'modules/whatsapp/talk-compartilhado'));
talkIac._test.definirEsperaRecibo(1500); // em produção: 8 s

// ── IA Talk ───────────────────────────────────────────────────────────────────
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { Atendimento } = require('../backend/atendimento/servico');
const { criarClienteIaCommand } = require('../backend/atendimento/ia-command');
const { DespachanteWebhooks } = require('../backend/webhooks/despachante');
const { Despachante } = require('../backend/mensagens/despachante');
const { SupervisorCanais } = require('../backend/canais/supervisor');
const { aceitarEnvio } = require('../backend/mensagens/servico');
const tokensAplicacao = require('../backend/acesso/tokens-aplicacao');
const { criarApp } = require('../backend/servidor');
const { novoId, agora } = require('../backend/ids');
cifra.definirChaveParaTeste(crypto.randomBytes(32));

const NUMERO = '5565999991752';     // o mesmo número nos dois sistemas
const PILOTO = '5565988881001';     // contato sintético autorizado para o piloto (lista do canal)
const AUTORIZADO = '5565999995116'; // usuário do ERP (IA Command), também na lista do Talk
const FORA = '5565911112222';       // cliente fora do piloto
const CODIGO = '482913';            // código de verificação fictício
const SEGREDO = 'segredo-falso-so-de-teste';

let servidorIac; let servidorTalk; let base; let token;
let talkDb; let atendimento; let supervisor; let webhooks; let despachante; let canalTalk; const ids = {};
const avisosTalk = [];
const env = { IAC_WHATSAPP_SERVICO_EXTERNO_SECRET: SEGREDO };
const entregas = [];          // corpos que chegaram ao "IA Service"
let serviceNoAr = true;       // false = IA Service indisponível (erro de rede)
const saidas = [];            // o que o Talk mandou ao WhatsApp
let ultimaEntrada = null;
const exemplos = {};

test.before(async () => {
  const t = agora();
  iacDb.prepare(`INSERT INTO whatsapp_channels (id, nome, numero, provider, auth_client_id, ativo, criado_em, atualizado_em)
    VALUES ('ch_j2a', 'Canal J2A', ?, 'wweb', 'iac_ch_j2a', 1, ?, ?)`).run(NUMERO, t, t);
  iacDb.prepare(`INSERT INTO whatsapp_channel_companies (id, channel_id, empresa_id, padrao, ativo, criado_em, atualizado_em) VALUES ('cc1', 'ch_j2a', 1, 1, 1, ?, ?)`).run(t, t);
  iacDb.prepare(`INSERT INTO whatsapp_allowed_numbers (empresa_id, nome, numero, ativo, criado_em, atualizado_em) VALUES (1, 'Ana (ERP)', ?, 1, ?, ?)`).run(AUTORIZADO, t, t);
  const appIac = express();
  appIac.use(express.json());
  rotasExternas(appIac);
  servidorIac = http.createServer(appIac);
  await new Promise(r => servidorIac.listen(0, '127.0.0.1', r));
  env.IA_COMMAND_INTERNAL_URL = `http://127.0.0.1:${servidorIac.address().port}`;
  process.env.IAC_WHATSAPP_SERVICO_EXTERNO_SECRET = SEGREDO;

  talkDb = abrirBanco({ arquivo: ':memory:' });
  const ins = (sql, ...v) => talkDb.prepare(sql).run(...v);
  ids.e1 = novoId('empresa');
  ins("INSERT INTO empresas (id, nome, apelido, situacao, criado_em, atualizado_em) VALUES (?, 'J2A', 'j2a', 'ativa', ?, ?)", ids.e1, t, t);
  ids.teste = novoId('setor'); ids.suporte = novoId('setor');
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'jaade-teste', 'Jaade (teste)', ?, ?)", ids.teste, ids.e1, t, t);
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'suporte', 'Suporte', ?, ?)", ids.suporte, ids.e1, t, t);
  canalTalk = novoId('canal');
  // Piloto: recebimento e envio só da lista do canal (o contato do piloto e o usuário do ERP de teste).
  ins(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em,
      envio_modo, recebimento_modo, numeros_teste, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES (?, ?, 'J2A', ?, 'wweb', 'conectado', ?, 1, 's1', ?, ?, 'teste', 'teste', ?, 'compartilhado', ?, ?)`,
  canalTalk, ids.e1, NUMERO, t, t, t, JSON.stringify([PILOTO, AUTORIZADO]), ids.e1, ids.teste);
  ids.carla = novoId('usuario'); ids.rafael = novoId('usuario');
  for (const [id, nome, tel] of [[ids.carla, 'Carla Souza', '5565999990003'], [ids.rafael, 'Rafael Lima', '5565999990004']]) {
    ins('INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?)', id, nome, tel, t, t);
    ins("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, 'atendente', ?, ?)", novoId('membro'), ids.e1, id, t, t);
    ins('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)', ids.teste, id);
    ins('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)', ids.suporte, id);
  }
  ids.app = novoId('aplicacao');
  ins(`INSERT INTO aplicacoes (id, empresa_id, nome, situacao, escopos, webhook_url, webhook_ativo, webhook_segredo_cifrado, criado_em, atualizado_em)
    VALUES (?, ?, 'Jaade', 'ativa', '["mensagens:enviar","conversas:ler","atendimento:transferir"]', 'https://jaade.teste/webhook', 1, ?, ?, ?)`,
  ids.app, ids.e1, cifra.cifrar('whsec_teste'), t, t);
  ins('INSERT INTO aplicacao_canais (aplicacao_id, canal_id) VALUES (?, ?)', ids.app, canalTalk);
  ins('UPDATE setores SET automacao_aplicacao_id = ? WHERE id = ?', ids.app, ids.teste);
  ins('UPDATE setores SET distribuicao = ? WHERE id = ?', JSON.stringify({ automacao_contatos: [PILOTO] }), ids.teste); // lista do piloto

  webhooks = new DespachanteWebhooks({ db: talkDb, log: { error: (x) => avisosTalk.push(x) }, fetchFn: async (_u, op) => {
    if (!serviceNoAr) throw new Error('ECONNREFUSED');
    entregas.push(JSON.parse(op.body));
    return { status: 200 };
  } });
  webhooks.acordar = () => {};
  const supervisorFalso = { filhos: new Map([[canalTalk, {}]]), enviar: async (_c, e) => { saidas.push({ para: e.destinatario.valor, texto: e.texto }); return { ok: true, id_provedor: `true_${e.destinatario.valor}@c.us_OUT${saidas.length}` }; },
    log: (_c, _t, x) => avisosTalk.push(x) };
  despachante = new Despachante({ db: talkDb, supervisor: supervisorFalso, intervaloMinimoMs: 0, variacaoMs: 0 });
  atendimento = new Atendimento({ db: talkDb, iaCommand: criarClienteIaCommand({ env }), despachante: { acordar() {} }, webhooksDespachante: webhooks,
    aoAviso: (_c, x) => avisosTalk.push(x) });
  atendimento.esperasSincronizacao = [0, 10, 20];
  despachante.aoAvisar = (m) => atendimento.aoEstadoMensagem(m);
  // Supervisor REAL só pela regra de recebimento (sem processo de WhatsApp).
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-j8-'));
  supervisor = new SupervisorCanais({ db: talkDb, emitir: () => {}, dirSessoes: path.join(pasta, 'sessoes'), log: { error() {} } });
  supervisor.aoReceber = (c, m) => { ultimaEntrada = atendimento.receber(c, m); return ultimaEntrada; };
  assert.equal(await atendimento.enviarBatimentos(), 1, 'Talk manda o "estou vivo" do número compartilhado');
  iacDb.prepare("UPDATE whatsapp_channels SET repassar_nao_autorizados_talk = 1 WHERE id = 'ch_j2a'").run();

  token = tokensAplicacao.gerar(talkDb, { aplicacaoId: ids.app, empresaId: ids.e1 }).token;
  servidorTalk = http.createServer(criarApp({ db: talkDb, log: { error() {} }, atendimento }));
  await new Promise(r => servidorTalk.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidorTalk.address().port}`;
});
test.after(async () => {
  delete process.env.IAC_WHATSAPP_SERVICO_EXTERNO_SECRET;
  await new Promise(r => servidorIac.close(r));
  await new Promise(r => servidorTalk.close(r));
  if (process.env.J8_EXEMPLOS) fs.writeFileSync(process.env.J8_EXEMPLOS, JSON.stringify(exemplos, null, 2));
});

async function api(caminho, { metodo = 'GET', corpo, chave } = {}) {
  const r = await fetch(`${base}/app/ia-talk/api/v1${caminho}`, { method: metodo, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
    ...(chave ? { 'Idempotency-Key': chave } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined });
  return { status: r.status, corpo: await r.json().catch(() => null), replay: r.headers.get('idempotent-replayed') };
}

let seq = 0;
// A mesma mensagem chega aos dois aparelhos do número: IA Command (real) e Talk (pela regra do supervisor).
async function chega(de, texto) {
  const id = `wamid_${++seq}`;
  const svc = new WhatsAppService();
  Object.assign(svc, { _empresaId: 1, _channelId: 'ch_j2a', _channelName: 'Canal J2A' });
  svc.log = () => {}; svc.logLocal = () => {};
  const assistente = [];
  svc._handleText = async () => assistente.push(texto);
  const iac = [];
  const ts = Math.floor(Date.now() / 1000);
  const antesItens = talkDb.prepare("SELECT COUNT(*) AS n FROM conversa_itens WHERE categoria = 'mensagem' AND direcao = 'entrada'").get().n;
  const antesEventos = talkDb.prepare("SELECT COUNT(*) AS n FROM webhook_eventos WHERE tipo = 'mensagem.recebida'").get().n;
  ultimaEntrada = null;
  await Promise.all([
    svc._handleMessage({ fromMe: false, id: { id, _serialized: id }, timestamp: ts, from: `${de}@c.us`, type: 'chat', body: texto,
      getContact: async () => ({ number: de, id: { _serialized: `${de}@c.us` } }), getChat: async () => ({ sendMessage: async (x) => iac.push(x) }) }),
    (async () => {
      supervisor._receber(canalTalk, { id_provedor: id, id_decisao: id, de: { tipo: 'telefone', valor: de }, tipo: 'texto', texto, em: new Date(ts * 1000).toISOString() });
      await ultimaEntrada;
    })(),
  ]);
  return {
    assistente: assistente.length > 0, iaCommandEnviou: iac,
    talkGravou: talkDb.prepare("SELECT COUNT(*) AS n FROM conversa_itens WHERE categoria = 'mensagem' AND direcao = 'entrada'").get().n - antesItens,
    eventos: talkDb.prepare("SELECT COUNT(*) AS n FROM webhook_eventos WHERE tipo = 'mensagem.recebida'").get().n - antesEventos,
  };
}
const conversaDe = (tel) => talkDb.prepare(`SELECT cv.* FROM conversas cv JOIN contatos ct ON ct.id = cv.contato_id WHERE ct.telefone = ? AND cv.situacao = 'aberta'`).get(tel);
// Uma passada entrega um evento por conversa (ordem garantida): repete até não sobrar vencido.
const entregar = async () => { for (let i = 0; i < 20; i++) if (!(await webhooks.processar(Date.now()))) return; };
const despacharSaida = async () => { for (let i = 0; i < 20; i++) await despachante._cuidarDoCanal(talkDb.prepare('SELECT * FROM canais WHERE id = ?').get(canalTalk)); };
// Sanitização dos exemplos do diário: IDs viram rótulos, telefone mascarado, datas fixas.
function sanitizar(obj) {
  let s = JSON.stringify(obj);
  const trocas = [[ids.e1, 'emp_E1'], [ids.app, 'app_JAADE'], [canalTalk, 'can_TALK'], [ids.teste, 'set_TESTE'], [ids.carla, 'usu_CARLA'], [PILOTO, '55659888•••01']];
  for (const [de, para] of trocas) s = s.split(de).join(para);
  s = s.replace(/"(evt|cvs|itm|ctt|msg|trf)_[A-Za-z0-9_-]+"/g, (_x, p) => `"${p}_…"`).replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, '2026-12-17T12:00:00.000Z');
  return JSON.parse(s);
}

test('entrada: contato do piloto vai para o Talk e para a automação do setor de teste; IA Command em silêncio', async () => {
  const r = await chega(PILOTO, 'Erro ao emitir nota fiscal');
  assert.deepEqual(r.iaCommandEnviou, [], 'IA Command deixou para o Talk');
  assert.equal(r.assistente, false);
  assert.equal(r.talkGravou, 1);
  assert.equal(r.eventos, 1, 'um mensagem.recebida para a Jaade');
  const cv = conversaDe(PILOTO);
  assert.equal(cv.setor_id, ids.teste);
  assert.equal(cv.automacao_aplicacao_id, ids.app);
});

test('IA Command decide primeiro: usuário do ERP na lista do Talk continua com o assistente, sem conversa nem webhook', async () => {
  const r = await chega(AUTORIZADO, 'faturamento de hoje');
  assert.equal(r.assistente, true);
  assert.equal(r.talkGravou, 0);
  assert.equal(r.eventos, 0);
  assert.equal(conversaDe(AUTORIZADO), undefined);
});

test('fora do piloto: fluxo anterior (IA Command responde como hoje), Talk só conta, nenhuma automação', async () => {
  const antes = talkDb.prepare('SELECT recebidas_descartadas AS n FROM canais WHERE id = ?').get(canalTalk).n;
  const r = await chega(FORA, 'Oi, quero um orçamento');
  assert.equal(r.iaCommandEnviou.length, 1, 'IA Command manda o aviso de não autorizado, como hoje');
  assert.equal(r.talkGravou, 0);
  assert.equal(r.eventos, 0);
  assert.equal(conversaDe(FORA), undefined);
  assert.equal(talkDb.prepare('SELECT recebidas_descartadas AS n FROM canais WHERE id = ?').get(canalTalk).n, antes + 1);
});

test('fora do piloto com o IA Service indisponível: nada muda para ele', async () => {
  serviceNoAr = false;
  try {
    const r = await chega(FORA, 'Alguém aí?');
    assert.equal(r.iaCommandEnviou.length, 1);
    assert.equal(r.talkGravou, 0);
    assert.equal(r.eventos, 0);
    assert.equal(talkDb.prepare("SELECT COUNT(*) AS n FROM webhook_eventos e JOIN conversas cv ON cv.id = e.conversa_id JOIN contatos ct ON ct.id = cv.contato_id WHERE ct.telefone = ?").get(FORA).n, 0);
  } finally { serviceNoAr = true; }
});

test('exemplo do evento recebido + código de verificação fora do histórico, Terminal, IA Command e corpo guardado', async () => {
  await entregar();
  const primeiro = entregas.find(e => e.tipo === 'mensagem.recebida');
  assert.ok(primeiro);
  exemplos.mensagem_recebida = sanitizar(primeiro);
  entregas.length = 0;
  const r = await chega(PILOTO, ` ${CODIGO} `);
  assert.equal(r.eventos, 1);
  await entregar();
  const ev = entregas.at(-1);
  assert.equal(ev.dados.mensagem.texto, CODIGO, 'a automação recebe o código para conferir');
  exemplos.mensagem_recebida_codigo = sanitizar({ ...ev, dados: { ...ev.dados, mensagem: { ...ev.dados.mensagem, texto: '••••••' } } });
  const cv = conversaDe(PILOTO);
  const textos = talkDb.prepare("SELECT texto FROM conversa_itens WHERE conversa_id = ?").all(cv.id).map(x => x.texto || '');
  assert.ok(textos.includes('Código de verificação informado (oculto pelo IA Talk).'));
  const tudo = [
    ...textos,
    ...talkDb.prepare('SELECT mensagem FROM canal_log').all().map(x => x.mensagem),
    ...talkDb.prepare('SELECT corpo FROM webhook_eventos').all().map(x => x.corpo),
    ...talkDb.prepare('SELECT dados FROM atendimento_entradas_pendentes').all().map(x => x.dados),
    ...avisosTalk,
    ...iacDb.prepare('SELECT * FROM talk_decisoes_mensagem').all().map(x => JSON.stringify(x)),
  ].join('\n');
  assert.ok(!tudo.includes(CODIGO), 'o código não ficou guardado em lugar nenhum do Talk (nem na decisão do IA Command)');
  // Leitura da conversa pela aplicação: também sem o código.
  const leitura = await api(`/conversas/${cv.id}`);
  assert.equal(leitura.status, 200);
  assert.ok(!JSON.stringify(leitura.corpo).includes(CODIGO));
});

test('código só é oculto com a conversa na automação: com pessoa, 6 dígitos seguem como mensagem comum', async () => {
  const cv = conversaDe(PILOTO);
  // Outro contato sintético da lista, atendido por pessoa (sem automação): o número fica visível.
  talkDb.prepare('UPDATE canais SET numeros_teste = ? WHERE id = ?').run(JSON.stringify([PILOTO, AUTORIZADO, '5565988881002']), canalTalk);
  await chega('5565988881002', 'primeira');
  const outra = conversaDe('5565988881002');
  atendimento.assumir({ empresaId: ids.e1, usuarioId: ids.carla, veTudo: true, rotinas: [] }, outra.id);
  await chega('5565988881002', '123456');
  assert.ok(talkDb.prepare("SELECT 1 FROM conversa_itens WHERE conversa_id = ? AND texto = '123456'").get(outra.id), 'pedido/nota de 6 dígitos com pessoa não some');
  atendimento.encerrar({ empresaId: ids.e1, usuarioId: ids.carla, veTudo: true, rotinas: [] }, outra.id, { motivo: 'teste' });
  talkDb.prepare('UPDATE canais SET numeros_teste = ? WHERE id = ?').run(JSON.stringify([PILOTO, AUTORIZADO]), canalTalk);
  assert.ok(cv);
});

test('saída: resposta aceita (202, item e versão), repetição idêntica sem segundo envio; nada sai para fora da lista', async () => {
  const cv = conversaDe(PILOTO);
  const corpo = { texto: 'Recebi o código. Qual o número da nota?', responsavel_versao: cv.responsavel_versao };
  const r1 = await api(`/conversas/${cv.id}/mensagens`, { metodo: 'POST', chave: 'jaade-resp-0001', corpo });
  assert.equal(r1.status, 202);
  assert.equal(r1.corpo.conversa.responsavel_versao, cv.responsavel_versao);
  assert.ok(r1.corpo.item?.id, 'item da conversa na resposta');
  const r2 = await api(`/conversas/${cv.id}/mensagens`, { metodo: 'POST', chave: 'jaade-resp-0001', corpo });
  assert.equal(r2.status, 202);
  assert.equal(r2.replay, 'true');
  assert.deepEqual(r2.corpo, r1.corpo, 'repetição devolve a mesma resposta');
  const r3 = await api(`/conversas/${cv.id}/mensagens`, { metodo: 'POST', chave: 'jaade-resp-0001', corpo: { ...corpo, texto: 'outro texto' } });
  assert.equal(r3.status, 409);
  await despacharSaida();
  assert.deepEqual(saidas.map(s => s.para), [PILOTO], 'um envio, só ao contato do piloto');
  // Cliente cita a resposta da Jaade: citada.item_id = o item devolvido no 202.
  const enviada = saidas.at(-1);
  entregas.length = 0;
  const id = `wamid_${++seq}`;
  supervisor._receber(canalTalk, { id_provedor: id, id_decisao: id, de: { tipo: 'telefone', valor: PILOTO }, tipo: 'texto', texto: 'É a nota 1234',
    em: agora(), citada: { id: `OUT${saidas.length}`, id_provedor: `true_x@lid_OUT${saidas.length}`, de_mim: true } });
  await ultimaEntrada;
  await entregar();
  const citando = entregas.find(e => e.tipo === 'mensagem.recebida' && e.dados.conversa.id === cv.id && e.dados.mensagem.texto === 'É a nota 1234');
  assert.equal(citando.dados.mensagem.citada.item_id, r1.corpo.item.id);
  assert.ok(enviada);
  exemplos.resposta_aceita = { status: 202, corpo: sanitizar(r1.corpo) };
  exemplos.resposta_repetida = { status: 202, cabecalho: { 'Idempotent-Replayed': 'true' }, corpo: sanitizar(r2.corpo) };
  exemplos.resposta_conflito = { status: 409, corpo: sanitizar(r3.corpo) };
  exemplos.mensagem_recebida_citando = sanitizar(citando);
  // Fora da lista: nem a API de envio da aplicação passa (canal em envio "teste").
  const fora = await api('/mensagens', { metodo: 'POST', chave: 'jaade-fora-1', corpo: { canal: canalTalk, para: FORA, texto: 'teste' } });
  assert.notEqual(fora.status, 202);
  assert.throws(() => aceitarEnvio(talkDb, { empresaId: ids.e1, canalId: canalTalk, para: FORA, texto: 'x', origem: 'automatica' }));
});

test('versão: humano assume entre a fila e o despacho → resposta antiga da Jaade descartada; 409 para a nova', async () => {
  const cv = conversaDe(PILOTO);
  const r1 = await api(`/conversas/${cv.id}/mensagens`, { metodo: 'POST', chave: 'jaade-resp-0002', corpo: { texto: 'Um instante.', responsavel_versao: cv.responsavel_versao } });
  assert.equal(r1.status, 202);
  atendimento.assumir({ empresaId: ids.e1, usuarioId: ids.carla, veTudo: true, rotinas: [] }, cv.id);
  saidas.length = 0;
  await despacharSaida();
  assert.equal(saidas.length, 0, 'a resposta antiga não saiu');
  const r2 = await api(`/conversas/${cv.id}/mensagens`, { metodo: 'POST', chave: 'jaade-resp-0003', corpo: { texto: 'Tarde demais', responsavel_versao: cv.responsavel_versao } });
  assert.equal(r2.status, 409);
  exemplos.resposta_versao_antiga = { status: 409, corpo: sanitizar(r2.corpo) };
  await entregar();
  const troca = entregas.filter(e => e.tipo === 'conversa.responsavel_alterado' && e.dados.conversa.id === cv.id).at(-1);
  assert.equal(troca.dados.responsavel.tipo, 'pessoa');
  assert.equal(troca.dados.responsavel_versao, cv.responsavel_versao + 1);
  exemplos.responsavel_alterado = sanitizar(troca);
  atendimento.encerrar({ empresaId: ids.e1, usuarioId: ids.carla, veTudo: true, rotinas: [] }, cv.id, { motivo: 'teste' });
});

test('reversão sem perda de fila: Service fora, automação desligada → conversa volta à fila do setor com tudo', async () => {
  serviceNoAr = false;
  try {
    await chega(PILOTO, 'Nova dúvida: boleto');
    const cv = conversaDe(PILOTO);
    assert.equal(cv.automacao_aplicacao_id, ids.app);
    const r = await api(`/conversas/${cv.id}/mensagens`, { metodo: 'POST', chave: 'jaade-resp-0004', corpo: { texto: 'Vou verificar.', responsavel_versao: cv.responsavel_versao } });
    assert.equal(r.status, 202);
    await entregar();
    const pendente = talkDb.prepare("SELECT situacao FROM webhook_eventos WHERE conversa_id = ? AND tipo = 'mensagem.recebida' ORDER BY rowid DESC LIMIT 1").get(cv.id);
    assert.ok(['pendente', 'falhando'].includes(pendente.situacao), 'evento guardado para nova tentativa, não perdido');
    // Sem a automação, ninguém fora da fila: a conferência no batimento não mexe enquanto ela está pronta.
    assert.equal(atendimento.soltarAutomacoesIndisponiveis(), 0);
    // Reversão: desligar o webhook da aplicação (ou tirar a autorização do canal).
    talkDb.prepare('UPDATE aplicacoes SET webhook_ativo = 0 WHERE id = ?').run(ids.app);
    assert.equal(atendimento.soltarAutomacoesIndisponiveis(), 1);
    const depois = conversaDe(PILOTO);
    assert.equal(depois.automacao_aplicacao_id, null);
    assert.equal(depois.responsavel_id, null);
    assert.equal(depois.responsavel_versao, cv.responsavel_versao + 1);
    const fila = atendimento.contadores({ empresaId: ids.e1, usuarioId: ids.carla, veTudo: true, rotinas: [] });
    assert.ok(JSON.stringify(fila).includes('"na_fila":1') || fila.fila >= 1, 'aparece na fila');
    const textos = talkDb.prepare("SELECT texto FROM conversa_itens WHERE conversa_id = ? AND categoria = 'mensagem'").all(cv.id).map(x => x.texto);
    assert.ok(textos.includes('Nova dúvida: boleto') && textos.includes('Vou verificar.'), 'histórico preservado');
    assert.ok(talkDb.prepare("SELECT 1 FROM conversa_itens WHERE conversa_id = ? AND categoria = 'evento' AND texto LIKE '%voltou para a fila%'").get(cv.id));
    saidas.length = 0;
    await despacharSaida();
    assert.equal(saidas.length, 0, 'resposta automática pendente descartada');
    // Nova mensagem do cliente: vai para a fila (sem webhook novo).
    const r2 = await chega(PILOTO, 'Ainda aguardo');
    assert.equal(r2.eventos, 0);
    assert.equal(conversaDe(PILOTO).id, cv.id);
    // Religar não devolve a conversa à automação (só atribuição explícita mais nova).
    talkDb.prepare('UPDATE aplicacoes SET webhook_ativo = 1 WHERE id = ?').run(ids.app);
    await chega(PILOTO, 'Mais uma');
    assert.equal(conversaDe(PILOTO).automacao_aplicacao_id, null);
  } finally { serviceNoAr = true; }
});

test('reversão pela autorização do canal e pelo setor também solta na entrada da mensagem', async () => {
  const acesso = { empresaId: ids.e1, usuarioId: ids.carla, veTudo: true, rotinas: [] };
  atendimento.encerrar(acesso, conversaDe(PILOTO).id, { motivo: 'teste' });
  await chega(PILOTO, 'Conversa nova');
  const cv = conversaDe(PILOTO);
  assert.equal(cv.automacao_aplicacao_id, ids.app);
  talkDb.prepare('DELETE FROM aplicacao_canais WHERE aplicacao_id = ? AND canal_id = ?').run(ids.app, canalTalk);
  const r = await chega(PILOTO, 'Continuo aqui');
  assert.equal(r.eventos, 0, 'sem autorização no canal: nada vai à aplicação');
  assert.equal(conversaDe(PILOTO).automacao_aplicacao_id, null, 'voltou à fila já na entrada');
  talkDb.prepare('INSERT INTO aplicacao_canais (aplicacao_id, canal_id) VALUES (?, ?)').run(ids.app, canalTalk);
  atendimento.encerrar(acesso, cv.id, { motivo: 'teste' });
  await chega(PILOTO, 'Outra conversa');
  const cv2 = conversaDe(PILOTO);
  assert.equal(cv2.automacao_aplicacao_id, ids.app);
  talkDb.prepare('UPDATE setores SET automacao_aplicacao_id = NULL WHERE id = ?').run(ids.teste);
  assert.equal(atendimento.soltarAutomacoesIndisponiveis(), 1, 'setor sem automação: volta à fila');
  talkDb.prepare('UPDATE setores SET automacao_aplicacao_id = ? WHERE id = ?').run(ids.app, ids.teste);
});

test('privacidade: Terminal e avisos sem telefone completo, sem código e sem texto do cliente', () => {
  const log = [...talkDb.prepare('SELECT mensagem FROM canal_log').all().map(x => x.mensagem), ...avisosTalk].join('\n');
  for (const tel of [PILOTO, FORA, AUTORIZADO]) assert.ok(!log.includes(tel) && !log.includes(tel.slice(2)), tel);
  assert.ok(!log.includes(CODIGO));
  assert.ok(!/nota fiscal|boleto|orçamento/.test(log));
});
