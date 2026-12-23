'use strict';

// Jaade · piloto 1.0 (WhatsApp) — J2A Consultoria.
// Ensaio integrado das três frentes, sem rede externa e sem número real:
//   IA Command REAL em memória (decide primeiro no número compartilhado, como no J8 do IA Talk);
//   IA Talk REAL em memória (recepção, setor de teste com lista de contatos, webhook assinado, API v1);
//   IA Service REAL (webhook → fila → execução em tempo real → consumidor → orquestrador jaade-conversa do
//   Antigravity → registro local com protocolo JA → resposta pelo transporte HTTP de volta ao IA Talk).
// SoftExpert: só leituras simuladas do cadastro (SELECT). E-mail do código: simulado. Dados fictícios.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const express = require('express');
const Database = require('better-sqlite3');

// Prova de "nenhuma escrita no SoftExpert" no ponto de saída: qualquer https.request (o cliente SOAP usa) ou
// fetch para fora de 127.0.0.1 fica registrado. O teste exige zero.
const https = require('https');
const saidasExternas = [];
const requestOriginal = https.request;
https.request = (...a) => { saidasExternas.push(String(a[0]?.href || a[0]?.host || a[0])); return requestOriginal(...a); };
const fetchOriginal = global.fetch;
global.fetch = (u, op) => { if (!/^http:\/\/127\.0\.0\.1[:/]/.test(String(u))) saidasExternas.push(String(u)); return fetchOriginal(u, op); };

// Rejeições de Promise sem tratamento ficam registradas (no IAHub viram "[FATAL]" no crash.log).
const rejeicoes = [];
process.on('unhandledRejection', (e) => rejeicoes.push(String(e?.message || e)));

const TALK = path.join(__dirname, '../../IA Talk');
const IAC = path.join(__dirname, '../../IA Command');

// ── IA Command em memória (mesmo preparo do J8 do IA Talk) ────────────────────
const iacDb = new Database(':memory:');
iacDb.pragma('foreign_keys = ON');
for (const m of [...require(path.join(IAC, 'modules/database/migrations'))].sort((a, b) => a.version - b.version)) { iacDb.exec(m.sql || ''); if (m.run) m.run(iacDb); }
require(path.join(IAC, 'modules/database')).getDB = () => iacDb;
require.cache[require.resolve(path.join(__dirname, '../../../modules/empresas/database'))] = { exports: { buscarPorId: () => ({ razao_social: 'J2A Consultoria' }) } };
const WhatsAppService = require(path.join(IAC, 'modules/whatsapp/service'));
const rotasExternas = require(path.join(IAC, 'modules/whatsapp/servico-externo-routes'));
require(path.join(IAC, 'modules/whatsapp/talk-compartilhado'))._test.definirEsperaRecibo(1500);

// ── IA Talk ───────────────────────────────────────────────────────────────────
const cifra = require(path.join(TALK, 'backend/seguranca/cifra'));
const { abrirBanco } = require(path.join(TALK, 'backend/database'));
const { Atendimento } = require(path.join(TALK, 'backend/atendimento/servico'));
const { criarClienteIaCommand } = require(path.join(TALK, 'backend/atendimento/ia-command'));
const { DespachanteWebhooks } = require(path.join(TALK, 'backend/webhooks/despachante'));
const { Despachante } = require(path.join(TALK, 'backend/mensagens/despachante'));
const { SupervisorCanais } = require(path.join(TALK, 'backend/canais/supervisor'));
const tokensAplicacao = require(path.join(TALK, 'backend/acesso/tokens-aplicacao'));
const { gerarSegredo } = require(path.join(TALK, 'backend/lib/assinatura'));
const { criarApp } = require(path.join(TALK, 'backend/servidor'));
const { novoId, agora } = require(path.join(TALK, 'backend/ids'));
cifra.definirChaveParaTeste(crypto.randomBytes(32));

// ── IA Service ────────────────────────────────────────────────────────────────
process.env.SVC_DATA_CRYPTO_KEY = crypto.randomBytes(32).toString('hex');
const banco = require('../backend/database');
const parametros = require('../../IAHUB/backend/parametros/store');
const agente = require('../backend/services/agente-local-service');
const fontes = require('../backend/repositories/agente-local-repository');
const correio = require('../backend/services/radar-email-service');
const execucao = require('../backend/services/jaade-talk-execucao');
const solicitacoes = require('../backend/services/jaade-solicitacoes');
const { decryptSecret } = require('../backend/services/crypto-envelope');

const NUMERO = '5565999991752';     // número compartilhado (IA Command e IA Talk)
const PILOTO = '5565988881001';     // contato autorizado do piloto
const PILOTO2 = '5565988881004';    // contato autorizado sem cadastro no SoftExpert (identidade inconclusiva)
const AUTORIZADO = '5565999995116'; // usuário do ERP (IA Command)
const FORA = '5565911112222';       // cliente fora do piloto
const SEGREDO_IAC = 'segredo-falso-so-de-teste';
const RELATO = 'Erro no faturamento do Protheus em produção ao transmitir a NF 987654';

let svcDb; let talkDb; let atendimento; let supervisor; let webhooks; let despachante; let canalTalk; let servidorIac; let servidorTalk; let servidorSvc;
let urlSvc; let urlTalk; let fonte; let token; let segredo; let serviceNoAr = true;
const ids = {}; const p = {}; const entregues = []; const codigos = []; const sqls = []; const saidas = [];
const env = { IAC_WHATSAPP_SERVICO_EXTERNO_SECRET: SEGREDO_IAC };
const usuario = { CDUSER: 3, IDUSER: '00045', NMUSER: 'Pessoa Piloto', CDDEPARTMENT: 4, NMDEPARTMENT: 'Cliente Piloto', DSUSEREMAIL: 'pessoa@example.org' };

test.before(async () => {
  const t = agora();
  // IA Command: canal do número compartilhado, usuário do ERP autorizado; não autorizados vão ao Talk.
  iacDb.prepare(`INSERT INTO whatsapp_channels (id, nome, numero, provider, auth_client_id, ativo, criado_em, atualizado_em)
    VALUES ('ch_j2a', 'Canal J2A', ?, 'wweb', 'iac_ch_j2a', 1, ?, ?)`).run(NUMERO, t, t);
  iacDb.prepare(`INSERT INTO whatsapp_channel_companies (id, channel_id, empresa_id, padrao, ativo, criado_em, atualizado_em) VALUES ('cc1', 'ch_j2a', 1, 1, 1, ?, ?)`).run(t, t);
  iacDb.prepare(`INSERT INTO whatsapp_allowed_numbers (empresa_id, nome, numero, ativo, criado_em, atualizado_em) VALUES (1, 'Ana (ERP)', ?, 1, ?, ?)`).run(AUTORIZADO, t, t);
  const appIac = express();
  appIac.use(express.json());
  rotasExternas(appIac);
  servidorIac = http.createServer(appIac);
  await new Promise((r) => servidorIac.listen(0, '127.0.0.1', r));
  env.IA_COMMAND_INTERNAL_URL = `http://127.0.0.1:${servidorIac.address().port}`;
  process.env.IAC_WHATSAPP_SERVICO_EXTERNO_SECRET = SEGREDO_IAC;

  // IA Talk: setor de teste atendido pela Jaade, lista de contatos do piloto, setor Suporte humano.
  talkDb = abrirBanco({ arquivo: ':memory:' });
  const ins = (sql, ...v) => talkDb.prepare(sql).run(...v);
  ids.e1 = novoId('empresa');
  ins("INSERT INTO empresas (id, nome, apelido, situacao, criado_em, atualizado_em) VALUES (?, 'J2A', 'j2a', 'ativa', ?, ?)", ids.e1, t, t);
  ids.teste = novoId('setor'); ids.suporte = novoId('setor');
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'jaade-teste', 'Jaade (teste)', ?, ?)", ids.teste, ids.e1, t, t);
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'suporte', 'Suporte', ?, ?)", ids.suporte, ids.e1, t, t);
  canalTalk = novoId('canal');
  ins(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em,
      envio_modo, recebimento_modo, numeros_teste, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES (?, ?, 'J2A', ?, 'wweb', 'conectado', ?, 1, 's1', ?, ?, 'teste', 'teste', ?, 'compartilhado', ?, ?)`,
  canalTalk, ids.e1, NUMERO, t, t, t, JSON.stringify([PILOTO, PILOTO2, AUTORIZADO]), ids.e1, ids.teste);
  ids.carla = novoId('usuario');
  ins('INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?)', ids.carla, 'Carla Souza', '5565999990003', t, t);
  ins("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, 'atendente', ?, ?)", novoId('membro'), ids.e1, ids.carla, t, t);
  for (const s of [ids.teste, ids.suporte]) ins('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)', s, ids.carla);
  ids.app = novoId('aplicacao');
  segredo = gerarSegredo();
  ins(`INSERT INTO aplicacoes (id, empresa_id, nome, situacao, escopos, webhook_url, webhook_ativo, webhook_segredo_cifrado, criado_em, atualizado_em)
    VALUES (?, ?, 'Jaade', 'ativa', '["mensagens:enviar","conversas:ler","atendimento:transferir"]', 'https://jaade.teste/webhook', 1, ?, ?, ?)`,
  ids.app, ids.e1, cifra.cifrar(segredo), t, t);
  ins('INSERT INTO aplicacao_canais (aplicacao_id, canal_id) VALUES (?, ?)', ids.app, canalTalk);
  ins('UPDATE setores SET automacao_aplicacao_id = ? WHERE id = ?', ids.app, ids.teste);
  ins('UPDATE setores SET distribuicao = ? WHERE id = ?', JSON.stringify({ automacao_contatos: [PILOTO, PILOTO2] }), ids.teste);

  // Webhook do Talk → receptor real do IA Service (corpo e cabeçalhos assinados pelo Talk).
  webhooks = new DespachanteWebhooks({ db: talkDb, log: { error() {} }, fetchFn: async (_u, op) => {
    if (!serviceNoAr) throw new Error('ECONNREFUSED');
    entregues.push(op.body);
    const r = await fetch(`${urlSvc}/api/ia-service/jaade/talk/1`, { method: 'POST', headers: op.headers, body: op.body });
    return { status: r.status };
  } });
  webhooks.acordar = () => {};
  const supervisorFalso = { filhos: new Map([[canalTalk, {}]]), log() {},
    enviar: async (_c, e) => { saidas.push({ para: e.destinatario.valor, texto: e.texto }); return { ok: true, id_provedor: `true_${e.destinatario.valor}@c.us_OUT${saidas.length}` }; } };
  despachante = new Despachante({ db: talkDb, supervisor: supervisorFalso, intervaloMinimoMs: 0, variacaoMs: 0 });
  atendimento = new Atendimento({ db: talkDb, iaCommand: criarClienteIaCommand({ env }), despachante: { acordar() {} }, webhooksDespachante: webhooks, aoAviso() {} });
  atendimento.esperasSincronizacao = [0, 10, 20];
  despachante.aoAvisar = (m) => atendimento.aoEstadoMensagem(m);
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'jaade-piloto-'));
  supervisor = new SupervisorCanais({ db: talkDb, emitir: () => {}, dirSessoes: path.join(pasta, 'sessoes'), log: { error() {} } });
  supervisor.aoReceber = (c, m) => { ultimaEntrada = atendimento.receber(c, m); return ultimaEntrada; };
  assert.equal(await atendimento.enviarBatimentos(), 1);
  iacDb.prepare("UPDATE whatsapp_channels SET repassar_nao_autorizados_talk = 1 WHERE id = 'ch_j2a'").run();
  token = tokensAplicacao.gerar(talkDb, { aplicacaoId: ids.app, empresaId: ids.e1 }).token;
  servidorTalk = http.createServer(criarApp({ db: talkDb, log: { error() {} }, atendimento }));
  await new Promise((r) => servidorTalk.listen(0, '127.0.0.1', r));
  urlTalk = `http://127.0.0.1:${servidorTalk.address().port}`;
  process.env.IA_TALK_INTERNAL_URL = urlTalk;

  // IA Service: banco em memória, fonte SoftExpert (só leitura simulada), e-mail do código simulado.
  svcDb = banco.inicializarDB(':memory:');
  fonte = fontes.criarFonte(1, { connectionKey: 'se', nome: 'SE', sistemaOrigem: 'softexpert', adapter: 'softexpert-sqlserver', ativo: true }).id;
  svcDb.prepare("INSERT INTO radar_email_config (empresa_id,fonte_id,dados,segredo,versao) VALUES (1,?,'{}','teste',1)").run(fonte);
  Object.assign(p, { 'iatalk.jaade.ativo': false, 'iatalk.jaade.atendimento': false, 'iatalk.jaade.aplicacao': ids.app,
    'iatalk.envio.canal': canalTalk, 'iatalk.jaade.segredo': segredo, 'iatalk.envio.token': token, 'iatalk.jaade.setor_humano': '' });
  parametros.valores = (e) => (e === 1 ? p : {});
  agente.executarSelectNaFonte = async (e, f, { sql, params }) => {
    sqls.push(sql);
    assert.equal(e, 1); assert.equal(f, fonte);
    return params.email === usuario.DSUSEREMAIL || params.termo === '3' ? [usuario] : [];
  };
  correio.enviarCodigo = async (_e, _f, _email, c) => { codigos.push(c); };
  const app = express();
  require('../backend/routes/jaade-talk-webhook')(app);
  app.use((req, _res, next) => { req.svcEmpresaId = Number(req.get('x-empresa-teste') || 1); req.session = { role: req.get('x-perfil-teste') }; next(); });
  require('../backend/routes/radar-email-routes')(app);
  servidorSvc = http.createServer(app);
  await new Promise((r) => servidorSvc.listen(0, '127.0.0.1', r));
  urlSvc = `http://127.0.0.1:${servidorSvc.address().port}`;
  assert.ok(execucao.iniciar(), 'execução em tempo real iniciada (inerte até ligar as chaves)');
});

test.after(async () => {
  execucao.parar();
  delete process.env.IAC_WHATSAPP_SERVICO_EXTERNO_SECRET;
  for (const s of [servidorIac, servidorTalk, servidorSvc]) await new Promise((r) => s.close(r));
  banco.fecharDB();
});

let ultimaEntrada = null;
let seq = 0;
// A mesma mensagem chega aos dois aparelhos do número: IA Command (real) e Talk (regra do supervisor).
async function chega(de, texto) {
  const id = `wamid_${++seq}`;
  const svc = new WhatsAppService();
  Object.assign(svc, { _empresaId: 1, _channelId: 'ch_j2a', _channelName: 'Canal J2A' });
  svc.log = () => {}; svc.logLocal = () => {};
  const assistente = [];
  svc._handleText = async () => assistente.push(texto);
  const iac = [];
  const ts = Math.floor(Date.now() / 1000);
  ultimaEntrada = null;
  await Promise.all([
    svc._handleMessage({ fromMe: false, id: { id, _serialized: id }, timestamp: ts, from: `${de}@c.us`, type: 'chat', body: texto,
      getContact: async () => ({ number: de, id: { _serialized: `${de}@c.us` } }), getChat: async () => ({ sendMessage: async (x) => iac.push(x) }) }),
    (async () => {
      supervisor._receber(canalTalk, { id_provedor: id, id_decisao: id, de: { tipo: 'telefone', valor: de }, tipo: 'texto', texto, em: new Date(ts * 1000).toISOString() });
      await ultimaEntrada;
    })(),
  ]);
  return { assistente: assistente.length > 0, iaCommandEnviou: iac };
}
const conversaDe = (tel) => talkDb.prepare(`SELECT cv.* FROM conversas cv JOIN contatos ct ON ct.id = cv.contato_id WHERE ct.telefone = ? AND cv.situacao = 'aberta'`).get(tel);
const respostas = (cv) => talkDb.prepare("SELECT texto FROM conversa_itens WHERE conversa_id = ? AND autor_tipo = 'ia' AND direcao = 'saida' ORDER BY em, rowid").all(cv.id).map((r) => r.texto);
const eventosSvc = () => svcDb.prepare('SELECT * FROM jaade_talk_eventos ORDER BY id').all();
const atendimentoLigado = () => p['iatalk.jaade.ativo'] === true && p['iatalk.jaade.atendimento'] === true;
// Espera o IA Service terminar o que já pode processar (o webhook acorda a execução após o 202).
async function quieto() {
  for (let i = 0; i < 400; i++) {
    // Evento novo atrás de outro em nova tentativa (prazo futuro) espera a vez: não conta como ocupado.
    const ocupado = svcDb.prepare(`SELECT 1 FROM jaade_talk_eventos e WHERE e.estado = 'pendente' AND (e.reserva IS NOT NULL OR (e.prazo IS NULL AND ?
      AND NOT EXISTS (SELECT 1 FROM jaade_talk_eventos a WHERE a.empresa = e.empresa AND a.conversa = e.conversa AND a.id < e.id AND a.estado = 'pendente')))`).get(atendimentoLigado() ? 1 : 0);
    if (!ocupado) { await new Promise((r) => setTimeout(r, 20)); return; }
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('IA Service não terminou o processamento');
}
// Talk → IA Service (uma passada entrega um evento por conversa; repete) e espera o processamento.
async function ciclo(agoraMs = Date.now()) {
  for (let i = 0; i < 20; i++) if (!(await webhooks.processar(agoraMs))) break;
  await quieto();
}
// Reentrega do Talk já vencida (o Talk assina com o relógio da tentativa: não adiantar o relógio, o receptor recusa).
const reagendarTalk = () => talkDb.prepare("UPDATE webhook_eventos SET proxima_em = ? WHERE situacao IN ('pendente', 'falhando')").run(new Date(Date.now() - 1000).toISOString());
async function fala(de, texto) { const r = await chega(de, texto); await ciclo(); return r; }
const solicitacoesDoBanco = () => svcDb.prepare('SELECT * FROM jaade_solicitacoes ORDER BY id').all();
const conteudo = (r) => JSON.parse(decryptSecret(r.conteudo));
const supervisao = () => ({ empresaId: ids.e1, usuarioId: ids.carla, veTudo: true, rotinas: [] });
const naFila = (cv) => { const c = talkDb.prepare('SELECT * FROM conversas WHERE id = ?').get(cv.id); return c.situacao === 'aberta' && !c.responsavel_id && !c.automacao_aplicacao_id; };
const encerrar = (cv) => atendimento.encerrar(supervisao(), cv.id, { motivo: 'teste' });
const contingencia = (min) => {
  const { versao } = talkDb.prepare('SELECT versao FROM setores WHERE id = ?').get(ids.teste);
  atendimento.atualizarSetor(supervisao(), ids.teste, { versao, distribuicao: { automacao_contingencia_min: min } });
};
const protocolosEm = (lista) => lista.filter((x) => /JA-\d{8}/.test(x));
const vencerFilaSvc = () => svcDb.prepare("UPDATE jaade_talk_eventos SET prazo = 0 WHERE estado = 'pendente'").run();
async function retomarSvc() { await execucao.iniciar().varrer(); await quieto(); }

test('desligada por padrão: sem as chaves nada é gravado nem respondido; ligada, retoma o que ficou guardado', async () => {
  await chega(PILOTO, RELATO);
  const cv = conversaDe(PILOTO);
  assert.equal(cv.automacao_aplicacao_id, ids.app, 'contato do piloto vai para a automação do setor de teste');
  await ciclo();
  assert.equal(eventosSvc().length, 0, 'recepção desligada: o webhook recusa e o IA Service não grava nada');
  assert.ok(talkDb.prepare("SELECT 1 FROM webhook_eventos WHERE conversa_id = ? AND situacao = 'falhando'").get(cv.id), 'o Talk guarda o evento para reenviar');
  p['iatalk.jaade.ativo'] = true;
  reagendarTalk();
  await ciclo();
  assert.ok(eventosSvc().length >= 2, 'recepção ligada: eventos aceitos (202) e guardados');
  assert.deepEqual(respostas(cv), [], 'atendimento desligado: ninguém responde');
  p['iatalk.jaade.atendimento'] = true;
  await execucao.iniciar().varrer();
  await quieto();
  const r = respostas(cv);

  assert.equal(r.length, 1);
  assert.match(r[0], /e-mail cadastrado/);
});

test('fora do piloto e usuário do ERP: o IA Command decide primeiro e nada chega ao IA Service', async () => {
  const antes = eventosSvc().length;
  const erp = await fala(AUTORIZADO, 'faturamento de hoje');
  assert.equal(erp.assistente, true, 'usuário do ERP segue com o assistente do IA Command');
  assert.equal(conversaDe(AUTORIZADO), undefined);
  const fora = await fala(FORA, 'Quero um orçamento');
  assert.equal(fora.iaCommandEnviou.length, 1, 'fora do piloto: IA Command responde como hoje');
  assert.equal(conversaDe(FORA), undefined);
  assert.equal(eventosSvc().length, antes, 'nenhum evento desses contatos no IA Service');
});

test('identificação por e-mail e código, conversa completa até a prévia, sem código ou e-mail gravados', async () => {
  const cv = conversaDe(PILOTO);
  await fala(PILOTO, usuario.DSUSEREMAIL);
  assert.equal(codigos.length, 1, 'código enviado por e-mail (simulado)');
  await fala(PILOTO, codigos[0]);
  const r = respostas(cv);

  const [s] = solicitacoesDoBanco();
  assert.equal(s.estado, 'rascunho');
  const c = conteudo(s);
  assert.match(c.dados.relato, /faturamento/);
  assert.ok(!JSON.stringify(c).includes(codigos[0]) && !JSON.stringify(c).includes(usuario.DSUSEREMAIL));
});

test('correção do resumo invalida a confirmação da versão anterior', async () => {
  const cv = conversaDe(PILOTO);
  const original = conteudo(solicitacoesDoBanco()[0]).dados.relato;
  await fala(PILOTO, '1');
  for (const texto of ['não pode abrir ainda', 'não está correto', 'pode abrir?', 'não']) {
    await fala(PILOTO, texto);
    const [rascunho] = solicitacoesDoBanco();
    assert.equal(rascunho.estado, 'rascunho');
    assert.equal(conteudo(rascunho).dados.relato, original);
    assert.match(respostas(cv).at(-1), /corrigir/);
  }
  // D-4: o ambiente é sempre Produção; a correção de exemplo troca o sistema.
  await fala(PILOTO, 'na verdade é no SoftExpert');
  assert.match(respostas(cv).at(-1), /Sistema:\* SoftExpert/);
  assert.match(respostas(cv).at(-1), /Ambiente:\* Produção/);
  assert.match(respostas(cv).at(-1), /1 - \*Confirmar abertura\*/);
  await fala(PILOTO, 'sim v1');
  const r = respostas(cv);

  const [s] = solicitacoesDoBanco();
  assert.equal(s.estado, 'rascunho', 'a confirmação da versão antiga não registra');
  assert.ok(!r.some((x) => /JA-\d/.test(x)));
});

test('reinício durante a conversa e falha no banco: protocolo só depois da gravação, uma vez, mesmo com duas confirmações juntas', async () => {
  const cv = conversaDe(PILOTO);
  execucao.parar();
  assert.ok(execucao.iniciar(), 'reinício: as sessões em memória são descartadas; fila, vínculo e rascunho ficam no banco');
  svcDb.exec("CREATE TRIGGER falha_simulada BEFORE UPDATE ON jaade_solicitacoes WHEN NEW.estado = 'confirmada' BEGIN SELECT RAISE(ABORT, 'falha simulada do banco'); END");
  const antes = respostas(cv).length;
  // Depois de uma correção o orquestrador exige a versão vigente explícita (regra A5): "sim v2".
  await fala(PILOTO, 'Confirmo o resumo 2.');
  assert.deepEqual(protocolosEm(respostas(cv)), [], 'gravação falhou: nenhum protocolo ao cliente');
  assert.equal(solicitacoesDoBanco()[0].estado, 'rascunho');
  svcDb.exec('DROP TRIGGER falha_simulada');
  vencerFilaSvc();
  await Promise.all([chega(PILOTO, 'sim v2'), retomarSvc()]);
  await ciclo();
  await retomarSvc();
  const novas = respostas(cv).slice(antes);
  assert.equal(protocolosEm(novas).length, 1, 'duas confirmações: um protocolo, uma mensagem');
  assert.match(protocolosEm(novas)[0], /JA-00000001/);
  const confirmadas = solicitacoesDoBanco().filter((x) => x.estado === 'confirmada');
  assert.equal(confirmadas.length, 1);
  assert.equal(conteudo(confirmadas[0]).dados.sistema, 'SoftExpert', 'registrou a versão corrigida (v2)');
});

test('mensagem duplicada: a reentrega do mesmo evento pelo Talk é reconhecida (204) sem nova resposta', async () => {
  const cv = conversaDe(PILOTO);
  const antes = respostas(cv).length;
  const { assinar } = require(path.join(TALK, 'backend/lib/assinatura'));
  const corpo = entregues.filter((b) => JSON.parse(b).tipo === 'mensagem.recebida').at(-1);
  const repetir = () => {
    const timestamp = Math.floor(Date.now() / 1000);
    return fetch(`${urlSvc}/api/ia-service/jaade/talk/1`, { method: 'POST', body: corpo, headers: { 'Content-Type': 'application/json',
      'X-Talk-Evento-Id': JSON.parse(corpo).id, 'X-Talk-Timestamp': String(timestamp), 'X-Talk-Assinatura': assinar({ segredo, timestamp, corpo }) } }).then((r) => r.status);
  };
  assert.deepEqual(await Promise.all([repetir(), repetir()]), [204, 204]);
  await retomarSvc();
  assert.equal(respostas(cv).length, antes);
  assert.equal(solicitacoesDoBanco().filter((x) => x.estado === 'confirmada').length, 1);
});

test('falha na entrega da resposta: grava uma vez e a resposta sai uma vez quando o Talk volta', async () => {
  const cv = conversaDe(PILOTO);
  await fala(PILOTO, 'Erro no estoque do Protheus em produção');
  await fala(PILOTO, '1');
  const antes = respostas(cv).length;
  process.env.IA_TALK_INTERNAL_URL = 'http://127.0.0.1:9';
  try { await fala(PILOTO, 'sim'); } finally { process.env.IA_TALK_INTERNAL_URL = urlTalk; }
  assert.equal(respostas(cv).length, antes, 'Talk indisponível: nada entregue');
  assert.equal(solicitacoesDoBanco().filter((x) => x.estado === 'confirmada').length, 2, 'a gravação local já ocorreu');
  vencerFilaSvc();
  await retomarSvc();
  await retomarSvc();
  const novas = respostas(cv).slice(antes);

  assert.equal(novas.length, 1);
  assert.match(novas[0], /JA-00000002/);
  assert.equal(solicitacoesDoBanco().length, 2);
});

test('falha do IA Service depois e antes do aceite (202): a contingência do Talk devolve a conversa à fila humana', async () => {
  const cv = conversaDe(PILOTO);
  contingencia(5);
  p['iatalk.jaade.atendimento'] = false;
  const antes = respostas(cv).length;
  const solAntes = solicitacoesDoBanco().length;
  await fala(PILOTO, 'Outro erro no Protheus em produção');
  assert.ok(eventosSvc().some((e) => e.estado === 'pendente'), 'aceito (202) e guardado, sem processar');
  assert.equal(atendimento.soltarAutomacoesIndisponiveis(Date.now() + 4 * 60_000), 0, 'antes do prazo');
  assert.equal(atendimento.soltarAutomacoesIndisponiveis(Date.now() + 6 * 60_000), 1, 'sem resposta no prazo');
  assert.ok(naFila(cv));
  await ciclo();
  p['iatalk.jaade.atendimento'] = true;
  await retomarSvc();
  assert.equal(respostas(cv).length, antes, 'a mensagem antiga não é respondida depois que voltou para a fila');
  assert.equal(solicitacoesDoBanco().length, solAntes, 'nem gera rascunho');
  encerrar(cv);
  serviceNoAr = false;
  try {
    await chega(PILOTO, 'Mais um erro no Protheus');
    const cv2 = conversaDe(PILOTO);
    assert.equal(cv2.automacao_aplicacao_id, ids.app);
    await ciclo();
    assert.equal(atendimento.soltarAutomacoesIndisponiveis(Date.now() + 6 * 60_000), 1, 'IA Service fora do ar: volta à fila');
    assert.ok(naFila(cv2));
    assert.deepEqual(respostas(cv2), []);
    encerrar(cv2);
  } finally { serviceNoAr = true; }
  reagendarTalk();
  await ciclo();
  contingencia(0);
});

test('transferência humana: a pessoa assume e a resposta automática em curso é descartada (409), sem envio', async () => {
  // RC2: credencial digitada com a conversa na automação fica protegida no histórico do Talk, também depois
  // que a pessoa assume; com a pessoa (atendimento comum) o texto não é alterado.
  await chega(PILOTO, 'Erro na emissão de boletos do Protheus em produção senha: Fict1cia!Boleto');
  const cv = conversaDe(PILOTO);
  const itensTalk = () => JSON.stringify(talkDb.prepare('SELECT texto FROM conversa_itens WHERE conversa_id = ?').all(cv.id));
  assert.ok(!itensTalk().includes('Fict1cia') && itensTalk().includes('boletos'), 'histórico do Talk protegido, relato preservado');
  p['iatalk.jaade.atendimento'] = false;
  await ciclo();
  atendimento.assumir(supervisao(), cv.id);
  p['iatalk.jaade.atendimento'] = true;
  await retomarSvc();
  assert.deepEqual(respostas(cv), [], 'o IA Service ainda não sabia da troca: o Talk recusou a resposta');
  await ciclo();
  assert.equal(talkDb.prepare('SELECT responsavel_id FROM conversas WHERE id = ?').get(cv.id).responsavel_id, ids.carla);
  const corpos = JSON.stringify(talkDb.prepare("SELECT corpo FROM webhook_eventos WHERE conversa_id = ? AND situacao = 'entregue'").all(cv.id));
  assert.ok(!corpos.includes('Fict1cia'), 'corpo guardado do webhook protegido após a entrega');
  assert.ok(!itensTalk().includes('Fict1cia'), 'continua protegido com a pessoa');
  assert.ok(!JSON.stringify(solicitacoesDoBanco().map(conteudo)).includes('Fict1cia'), 'IA Service também protegeu');
  await chega(PILOTO, 'Segue a senha: Outra!Senha9');
  assert.ok(itensTalk().includes('Outra!Senha9'), 'conversa com pessoa: comportamento comum do Talk, sem alteração');
  encerrar(cv);
});

test('identidade inconclusiva: só orienta sem setor humano; com setor humano, transfere sem prometer (RC1)', async () => {
  await fala(PILOTO2, 'Erro no Protheus em produção');
  const cv = conversaDe(PILOTO2);
  const enviados = codigos.length;
  for (const t of ['desconhecido@example.org', 'desconhecido@example.org', '123456']) await fala(PILOTO2, t);
  assert.ok(!naFila(cv), 'sem setor humano: continua com a Jaade, só orientação');
  p['iatalk.jaade.setor_humano'] = 'suporte';
  await fala(PILOTO2, '654321');
  assert.deepEqual(respostas(cv).filter((x) => /encaminh/i.test(x)), [], 'RC1: nenhuma promessa ao cliente');
  const c = talkDb.prepare('SELECT setor_id, automacao_aplicacao_id, responsavel_id FROM conversas WHERE id = ?').get(cv.id);
  assert.deepEqual([c.setor_id, c.automacao_aplicacao_id, c.responsavel_id], [ids.suporte, null, null], 'na fila do setor humano');
  assert.equal(codigos.length, enviados, 'e-mail sem cadastro: nenhum código enviado');
  p['iatalk.jaade.setor_humano'] = '';
  encerrar(cv);
});

test('RC1: encaminhamento que falha (setor inexistente, escopo revogado, Talk fora) volta à fila pela contingência, sem promessa nem duplicidade após reinício', async () => {
  contingencia(5);
  const escopos = talkDb.prepare('SELECT escopos FROM aplicacoes WHERE id = ?').get(ids.app).escopos;
  const variantes = [
    ['setor inexistente', () => { p['iatalk.jaade.setor_humano'] = 'setor_inexistente'; }, () => {}],
    ['escopo revogado', () => { p['iatalk.jaade.setor_humano'] = 'suporte'; talkDb.prepare('UPDATE aplicacoes SET escopos = ? WHERE id = ?').run(JSON.stringify(JSON.parse(escopos).filter((e) => e !== 'atendimento:transferir')), ids.app); },
      () => talkDb.prepare('UPDATE aplicacoes SET escopos = ? WHERE id = ?').run(escopos, ids.app)],
    ['Talk fora do ar na transferência', () => { p['iatalk.jaade.setor_humano'] = 'suporte'; }, () => {}],
  ];
  for (const [nome, preparar, desfazer] of variantes) {
    await fala(PILOTO2, 'Erro no Protheus em produção');
    const cv = conversaDe(PILOTO2);
    for (const t of ['desconhecido@example.org', 'desconhecido@example.org', '123456']) await fala(PILOTO2, t);
    const antes = respostas(cv).length;
    preparar();
    if (nome.startsWith('Talk fora')) process.env.IA_TALK_INTERNAL_URL = 'http://127.0.0.1:9';
    try { await fala(PILOTO2, '654321'); } finally { process.env.IA_TALK_INTERNAL_URL = urlTalk; desfazer(); }
    assert.equal(respostas(cv).length, antes, nome + ': nada prometido ao cliente');
    assert.equal(svcDb.prepare('SELECT dono FROM jaade_talk_responsaveis WHERE conversa = ?').get(cv.id).dono, 'humano', nome + ': decisão gravada no banco');
    assert.ok(!naFila(cv), nome + ': transferência não aconteceu, ainda com a automação');
    execucao.parar();
    execucao.iniciar();
    await fala(PILOTO2, 'Alguém pode me atender?');
    await retomarSvc();
    assert.equal(respostas(cv).length, antes, nome + ': após reinício, nenhuma mensagem (sem duplicidade)');
    assert.equal(atendimento.soltarAutomacoesIndisponiveis(Date.now() + 6 * 60_000), 1, nome + ': contingência devolve');
    assert.ok(naFila(cv), nome + ': na fila humana');
    await ciclo();
    encerrar(cv);
  }
  p['iatalk.jaade.setor_humano'] = '';
  contingencia(0);
});

test('pedido expresso de uma pessoa usa o setor humano antes da identificação, sem anunciar transferência', async () => {
  const antes=solicitacoesDoBanco().length;
  p['iatalk.jaade.setor_humano']='suporte';
  try {
    await fala(PILOTO2, 'Oi, quero falar com um atendente, por favor.');
    const cv=conversaDe(PILOTO2);
    assert.equal(cv.setor_id,ids.suporte);
    assert.ok(naFila(cv));
    assert.deepEqual(respostas(cv),[]);
    assert.equal(solicitacoesDoBanco().length,antes);
    encerrar(cv);
  } finally { p['iatalk.jaade.setor_humano']=''; }
});

test('revogação do contato autorizado: a mensagem seguinte vai para a fila humana sem resposta automática', async () => {
  await fala(PILOTO, 'Erro novo no Protheus em produção');
  const cv = conversaDe(PILOTO);
  const n = respostas(cv).length;
  const msgs = () => eventosSvc().filter((e) => e.tipo === 'mensagem.recebida').length;
  const antes = msgs();
  talkDb.prepare('UPDATE setores SET distribuicao = ? WHERE id = ?').run(JSON.stringify({ automacao_contatos: [PILOTO2] }), ids.teste);
  await fala(PILOTO, 'Continua o erro');
  assert.ok(naFila(cv));
  assert.equal(respostas(cv).length, n);
  assert.equal(msgs(), antes, 'a mensagem do contato revogado não chega ao IA Service');
  talkDb.prepare('UPDATE setores SET distribuicao = ? WHERE id = ?').run(JSON.stringify({ automacao_contatos: [PILOTO, PILOTO2] }), ids.teste);
  encerrar(cv);
});

test('consulta do analista, isolamento entre empresas e nenhuma escrita no SoftExpert', async () => {
  const api = `${urlSvc}/api/ia-service/base-historica/radar-email/${fonte}/solicitacoes-whatsapp`;
  const admin = { 'x-perfil-teste': 'admin' };
  assert.equal((await fetch(api)).status, 403, 'sem perfil administrativo');
  assert.equal((await fetch(api, { headers: { ...admin, 'x-empresa-teste': '2' } })).status, 404, 'outra empresa');
  const lista = await (await fetch(api, { headers: admin })).json();
  const confirmadas = lista.filter((x) => x.estado === 'confirmada');
  assert.deepEqual(confirmadas.map((x) => x.protocolo).sort(), ['JA-00000001', 'JA-00000002']);
  assert.ok(lista.every((x) => x.chamadoSoftExpert === null && x.origem === 'whatsapp'));
  const det = await (await fetch(`${api}/${confirmadas.find((x) => x.protocolo === 'JA-00000001').id}`, { headers: admin })).json();
  assert.deepEqual(det.previaAbertura, { MATRILOGADO: '00045', CDUSAT: '00045' }, 'matrícula com zeros à esquerda');
  assert.ok(det.historico.length >= 2);
  const texto = JSON.stringify(lista) + JSON.stringify(det);
  assert.ok(!texto.includes(usuario.DSUSEREMAIL) && !codigos.some((c) => texto.includes(c)), 'sem e-mail e sem código');
  assert.ok(!texto.includes(PILOTO), 'sem telefone');
  const outra = await fetch(`${urlSvc}/api/ia-service/jaade/talk/2`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(outra.status, 404, 'webhook de empresa sem configuração');
  assert.ok(sqls.length > 0 && sqls.every((q) => /^\s*SELECT\b/i.test(q)), 'cadastro do SoftExpert só lido');
  assert.deepEqual(saidasExternas, [], 'nenhuma chamada externa (SOAP/HTTPS) ao SoftExpert ou a outro serviço');
});

// Opção C (J2A Consultoria): usuário do ERP abre chamado pela Jaade com "suporte", "chamado" ou "abrir chamado".
test('autorizado no IA Command: "suporte" com a chave ligada passa à Jaade, que conduz até o protocolo; a palavra não entra no relato', async () => {
  const canalIac = () => iacDb.prepare("SELECT talk_suporte_autorizados AS v FROM whatsapp_channels WHERE id = 'ch_j2a'").get().v;
  assert.equal(canalIac(), 0, 'chave nasce desligada');
  const desligada = await fala(AUTORIZADO, 'suporte');
  assert.equal(desligada.assistente, true, 'desligada: assistente do ERP, como hoje');
  assert.equal(conversaDe(AUTORIZADO), undefined);
  iacDb.prepare("UPDATE whatsapp_channels SET talk_suporte_autorizados = 1 WHERE id = 'ch_j2a'").run();
  talkDb.prepare('UPDATE setores SET distribuicao = ? WHERE id = ?').run(JSON.stringify({ automacao_contatos: [PILOTO, PILOTO2, AUTORIZADO] }), ids.teste);
  const antes = solicitacoesDoBanco().length;
  try {
    const r = await fala(AUTORIZADO, 'Abrir chamado');
    assert.equal(r.assistente, false, 'assistente do ERP não responde');
    assert.deepEqual(r.iaCommandEnviou, [require(path.join(IAC, 'modules/whatsapp/talk-compartilhado')).TEXTOS.suporte]);
    const cv = conversaDe(AUTORIZADO);
    assert.equal(cv.automacao_aplicacao_id, ids.app, 'conversa com a Jaade');
    assert.match(respostas(cv).at(-1), /Sou a Jaade|Para abrir o seu chamado/); // Fases 1/2 (23/12): pedido de chamado vai direto ao e-mail
    const relato = 'Erro na emissão de boletos do Protheus em produção';
    const r2 = await fala(AUTORIZADO, relato);
    assert.equal(r2.assistente, false, 'relato fica com a Jaade, não com o assistente');
    // Outro cadastro fictício: o mesmo e-mail há menos de 1 min não recebe novo código (regra da Jaade).
    const usuario2 = { ...usuario, CDUSER: 5, IDUSER: '00077', NMUSER: 'Pessoa ERP', DSUSEREMAIL: 'erp@example.org' };
    const leituraOriginal = agente.executarSelectNaFonte;
    agente.executarSelectNaFonte = async (e, f, q) => (q.params.email === usuario2.DSUSEREMAIL || q.params.termo === '5' ? [usuario2] : leituraOriginal(e, f, q));
    try {
      const nCod = codigos.length;
      await fala(AUTORIZADO, usuario2.DSUSEREMAIL);
      assert.equal(codigos.length, nCod + 1, 'código enviado por e-mail (simulado)');
      await fala(AUTORIZADO, codigos.at(-1));
      assert.match(respostas(cv).at(-1), /tudo certo|Entendi tudo/i);
      // Fase 2 (23/12): com o relato completo, a Jaade pergunta pelo arquivo antes do resumo; '1' segue sem arquivo.
      if (/arquivo/.test(respostas(cv).at(-1))) await fala(AUTORIZADO, '1');
      await fala(AUTORIZADO, 'sim');
      assert.match(respostas(cv).at(-1), /JA-\d{8}/);
    } finally { agente.executarSelectNaFonte = leituraOriginal; }
    const nova = solicitacoesDoBanco().slice(antes);
    assert.equal(nova.length, 1);
    const dados = conteudo(nova[0]).dados;
    assert.match(dados.relato, /boletos/);
    assert.doesNotMatch(dados.relato, /chamado|suporte/i, 'a palavra de entrada não é relato');
    encerrar(cv);
    await new Promise((res) => setTimeout(res, 50));
    const depois = await fala(AUTORIZADO, 'faturamento de hoje');
    assert.equal(depois.assistente, true, 'encerrada a conversa, o assistente do ERP volta');
  } finally {
    iacDb.prepare("UPDATE whatsapp_channels SET talk_suporte_autorizados = 0 WHERE id = 'ch_j2a'").run();
    talkDb.prepare('UPDATE setores SET distribuicao = ? WHERE id = ?').run(JSON.stringify({ automacao_contatos: [PILOTO, PILOTO2] }), ids.teste);
  }
});

test('desligamento e reversão do piloto: conversas voltam à fila humana e nada é apagado', async () => {
  await fala(PILOTO, 'Erro de novo no Protheus em produção');
  const cv = conversaDe(PILOTO);
  assert.equal(cv.automacao_aplicacao_id, ids.app);
  const itens = () => talkDb.prepare('SELECT COUNT(*) n FROM conversa_itens WHERE conversa_id = ?').get(cv.id).n;
  const itensAntes = itens(); const filaAntes = eventosSvc().length; const solAntes = solicitacoesDoBanco().length;
  p['iatalk.jaade.atendimento'] = false;
  p['iatalk.jaade.ativo'] = false;
  talkDb.prepare('UPDATE setores SET automacao_aplicacao_id = NULL WHERE id = ?').run(ids.teste);
  assert.equal(atendimento.soltarAutomacoesIndisponiveis(), 1);
  assert.ok(naFila(cv));
  assert.ok(itens() > itensAntes, 'histórico preservado, com o evento da devolução');
  await fala(PILOTO, 'Alguém pode ajudar?');
  assert.ok(naFila(conversaDe(PILOTO)), 'mensagens novas ficam na fila humana');
  assert.equal(eventosSvc().length, filaAntes, 'fila do IA Service preservada, nada novo');
  assert.equal(solicitacoesDoBanco().length, solAntes, 'solicitações preservadas');
});

// P-INT1 (corrigido pelo Antigravity em jaade-conversa/orquestrador.js, _enfileirarPorConversa): a falha
// simulada do banco não pode deixar rejeição de Promise sem tratamento (no IAHub viraria "[FATAL]" no crash.log).
test('nenhuma rejeição de Promise sem tratamento durante o ensaio, inclusive com falha simulada do banco', () => {
  assert.deepEqual(rejeicoes, []);
});
