'use strict';

// Tarefas auxiliares da Jaade fora do Primeiro Atendimento (18/12/2026).
// Banco do IA Service e banco do Jobs temporários; IMAP, SoftExpert e Agente Local simulados.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');

const sufixo = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const database = require('../backend/database');
database.inicializarDB(path.join(os.tmpdir(), `ia-service-jaade-aux-${sufixo()}.db`));
const jobsDb = require('../../../modules/jobs/database');
jobsDb.inicializarDB(path.join(os.tmpdir(), `iahub-jobs-jaade-aux-${sufixo()}.db`));

const jobsRepo = require('../../../modules/jobs/repositorio');
const { getDB } = database;
const agenteRepo = require('../backend/repositories/agente-local-repository');
const repo = require('../backend/repositories/jade-pa-repository');
const aux = require('../backend/services/jaade-auxiliares');
const radar = require('../backend/services/radar-log-service');
const incidentes = require('../backend/services/radar-incidentes-service');
const whatsSe = require('../backend/services/jaade-whatsapp-se');
const abertura = require('../backend/services/softexpert-abertura-service');
const agente = require('../backend/services/agente-local-service');
const jobsDefs = require('../backend/jobs/jaade-auxiliares-job');

const COLETA = aux.tarefa('ia-service.jaade-radar-coleta');
const ABERTURA_EMAIL = aux.tarefa('ia-service.jaade-radar-abertura');
const WHATS = aux.tarefa('ia-service.jaade-whatsapp-abertura');
const novaFonte = (empresa, nome) => agenteRepo.criarFonte(empresa, { connectionKey: 'se-' + nome, nome, sistemaOrigem: 'softexpert', adapter: 'softexpert-sqlserver', ativo: true });
const F1 = novaFonte(1, 'F1');
const F2 = novaFonte(1, 'F2');
const F3 = novaFonte(2, 'F3');
const MODULO = { nome: 'Fiscal', familia: 'F' };

function ligar(empresa, fonte, dados = {}) {
  return repo.salvarConfig(empresa, fonte.id, { ativo: true, intervaloMinutos: 5, ...dados });
}

function barreira() {
  let soltar;
  const promessa = new Promise(r => { soltar = r; });
  return { promessa, soltar };
}

async function esperarAte(cond, ms = 5000) {
  const ate = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > ate) throw new Error('condição não atingida no prazo do teste');
    await new Promise(r => setTimeout(r, 5));
  }
}

const COLETA_OK = { emails: 1, anexos: 1, ocorrencias: 1, rejeitados: 0 };

// Processo filho simulado (roda a definição do job neste processo); o real fica guardado
// para os testes que precisam de um processo de verdade (prazo, saturação, retorno tardio).
const filhosSimulados = aux._test.filhoNoProcesso.lista;
const filhoReal = aux._test.usarFilho(aux._test.filhoNoProcesso);

beforeEach(() => {
  for (const t of ['jobs_concessoes', 'jobs_execucoes', 'jobs_alertas', 'jobs_eventos', 'jobs_controle', 'jobs_config']) jobsDb.getDB().prepare(`DELETE FROM ${t}`).run();
  getDB().prepare('DELETE FROM jade_pa_config').run();
  getDB().prepare('DELETE FROM softexpert_aberturas').run();
  aux._test.ocupadas.clear();
  filhosSimulados.length = 0;
});

test('catálogo: três jobs auxiliares cedem capacidade, com o mesmo prazo do serviço e do site', () => {
  assert.deepEqual(jobsDefs.map(d => d.id), aux.TAREFAS.map(t => t.id));
  for (const d of jobsDefs) {
    const t = aux.tarefa(d.id);
    assert.equal(d.timeoutMs, t.timeoutMs, d.id);
    assert.equal(d.cedeCapacidade, true);
    assert.ok(!d.reservaCapacidade);
    assert.ok(d.timeoutMs > 0 && d.timeoutMs <= 15 * 60000, 'prazo finito');
  }
  const pa = require('../backend/jobs/jade-pa-job');
  assert.equal(pa.reservaCapacidade, true);
  assert.ok(pa.prioridade > Math.max(...jobsDefs.map(d => d.prioridade || 0)));
});

test('ativação: mesmas chaves de hoje; configuração antiga sem automações não cria instância; intervalo herdado do PA', async t => {
  ligar(1, F1);
  for (const tf of aux.TAREFAS) assert.deepEqual(aux.listarInstancias(tf), [], tf.id);
  ligar(1, F1, { coletarLogs: true, aberturaEmail: true, aberturaModuloPadrao: MODULO, modo: 'publicar' });
  for (const tf of aux.TAREFAS) assert.deepEqual(aux.listarInstancias(tf).map(i => i.instancia), [`1:${F1.id}`], tf.id);
  // Intervalo herdado: depois de rodar, só volta a estar na hora no intervalo do PA.
  t.mock.method(radar, 'configuracao', () => ({}));
  t.mock.method(radar, 'coletar', async () => COLETA_OK);
  const r = await aux.executarNoSite(COLETA, 1, F1.id);
  assert.equal(r.resultado, 'ok');
  const [inst] = aux.listarInstancias(COLETA);
  assert.equal(inst.devida, false);
  const ult = jobsRepo.ultimaExecucao(COLETA.id, `1:${F1.id}`);
  assert.equal(Date.parse(inst.proximaEm) - Date.parse(ult.inicio), 5 * 60000);
  assert.equal(aux.listarInstancias(COLETA, new Date(Date.parse(inst.proximaEm) + 1))[0].devida, true);
  // PA desligado desliga os auxiliares; intervalo salvo não muda.
  ligar(1, F1, { ativo: false });
  for (const tf of aux.TAREFAS) assert.deepEqual(aux.listarInstancias(tf), [], tf.id);
  assert.equal(repo.getConfig(1, F1.id).intervaloMinutos, 5);
});

test('duas empresas e duas fontes: auxiliar preso numa fonte não segura as outras', { timeout: 20000 }, async t => {
  for (const [e, f] of [[1, F1], [1, F2], [2, F3]]) ligar(e, f, { coletarLogs: true });
  const b = barreira();
  t.mock.method(radar, 'configuracao', (e, f) => ({ e, f }));
  t.mock.method(radar, 'coletar', async (cfg) => { if (cfg.f === F1.id) await b.promessa; return COLETA_OK; });
  const presa = aux.executarNoSite(COLETA, 1, F1.id);
  await esperarAte(() => aux._test.ocupadas.size === 1);
  assert.equal((await aux.executarNoSite(COLETA, 1, F2.id)).resultado, 'ok');
  assert.equal((await aux.executarNoSite(COLETA, 2, F3.id)).resultado, 'ok');
  // Mesma tarefa/empresa/fonte não sobrepõe: nem no mesmo processo nem em outro executor.
  assert.equal(await aux.executarNoSite(COLETA, 1, F1.id), null);
  assert.equal(jobsRepo.tomarConcessao(COLETA.id, `1:${F1.id}`, 'supervisor-S1', { duracaoMs: 30000 }), null);
  b.soltar();
  assert.equal((await presa).resultado, 'ok');
  assert.ok(jobsRepo.tomarConcessao(COLETA.id, `1:${F1.id}`, 'supervisor-S1', { duracaoMs: 30000 }));
});

test('falha, espera crescente e retomada: erro sem dados da caixa; sucesso zera as falhas', async t => {
  ligar(1, F1, { coletarLogs: true });
  t.mock.method(radar, 'configuracao', () => ({}));
  const coleta = t.mock.method(radar, 'coletar', async () => { throw new Error('senha IMAP xyz recusada'); });
  const inst = `1:${F1.id}`;
  const r = await aux.executarNoSite(COLETA, 1, F1.id);
  assert.equal(r.resultado, 'erro');
  const exec = jobsRepo.getExecucao(r.execId);
  assert.match(exec.erro, /Falha na coleta de Error.log/);
  assert.doesNotMatch(JSON.stringify(exec), /senha|xyz/);
  assert.equal(jobsRepo.falhasSeguidas(COLETA.id, inst), 1);
  // Em espera: não roda de novo logo em seguida.
  assert.equal(await aux.executarNoSite(COLETA, 1, F1.id), null);
  coleta.mock.mockImplementation(async () => COLETA_OK);
  const depois = new Date(Date.now() + 16 * 60000);
  const r2 = await aux.executarNoSite(COLETA, 1, F1.id, { agora: depois, relogio: () => depois });
  assert.equal(r2.resultado, 'ok');
  assert.equal(jobsRepo.falhasSeguidas(COLETA.id, inst), 0);
});

test('prazo no modo site: fecha a execução, encerra o processo e segura vaga e concessão até ele sair', { timeout: 20000 }, async t => {
  ligar(1, F1, { coletarLogs: true });
  const b = barreira();
  let verificacoes = 0;
  t.mock.method(radar, 'configuracao', () => ({}));
  t.mock.method(radar, 'coletar', async (_cfg, verificar) => { await b.promessa; verificacoes++; verificar(); return COLETA_OK; });
  const inst = `1:${F1.id}`;
  const rodando = aux.executarNoSite(COLETA, 1, F1.id, { timeoutMs: 50, renovacaoMs: 20 });
  await esperarAte(() => filhosSimulados[0]?.encerrado);
  // Execução já fechada como timeout: o filho perde a posse antes do próximo efeito.
  const exec = jobsRepo.getExecucao(filhosSimulados[0].execId);
  assert.equal(exec.resultado, 'timeout');
  assert.match(exec.erro, /tempo máximo/);
  assert.equal(jobsRepo.concessaoVigente(exec.id), false);
  // Enquanto o processo não sai: vaga do site ocupada e concessão renovada (nem o serviço assume).
  await new Promise(r => setTimeout(r, 60));
  assert.equal(aux._test.ocupadas.size, 1);
  assert.equal(jobsRepo.tomarConcessao(COLETA.id, inst, 'supervisor-S1', { duracaoMs: 30000 }), null);
  b.soltar();
  const r = await rodando;
  assert.equal(r.resultado, 'timeout');
  assert.equal(aux._test.ocupadas.size, 0);
  assert.equal(jobsRepo.falhasSeguidas(COLETA.id, inst), 1);
  assert.equal(verificacoes, 1, 'parou no primeiro ponto de verificação depois do prazo');
  assert.equal(jobsRepo.getExecucao(r.execId).resultado, 'timeout', 'retorno tardio não reescreve o histórico');
});

// Auditoria PA5 (Codex, 18/12/2026): processo filho real (executor do IAHub-Jobs) no modo Site.
const CATALOGO_SITE = path.join(__dirname, 'fixtures', 'jaade-site-catalogo.js');
const fixtureSite = require(CATALOGO_SITE);
function comFilhoReal(t) {
  const filhos = [];
  aux._test.usarFilho((opcoes) => { const f = filhoReal(opcoes); filhos.push(f); return f; });
  t.after(() => aux._test.usarFilho(aux._test.filhoNoProcesso));
  return filhos;
}
const vivo = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('site real (PA5): processos que nunca terminam são encerrados no prazo e não esgotam as vagas do site', { timeout: 60000 }, async t => {
  const filhos = comFilhoReal(t);
  const TRAVA = { id: 'teste.site-trava', timeoutMs: 400 };
  const execs = await Promise.all([aux.executarNoSite(TRAVA, 1, 'sat-a', { moduloCatalogo: CATALOGO_SITE }),
    aux.executarNoSite(TRAVA, 1, 'sat-b', { moduloCatalogo: CATALOGO_SITE })]);
  assert.deepEqual(execs.map(r => r.resultado), ['timeout', 'timeout']);
  assert.equal(aux._test.ocupadas.size, 0, 'as duas vagas do site voltaram');
  await esperarAte(() => filhos.every(f => !vivo(f.pid)), 15000);
  for (const r of execs) assert.match(jobsRepo.getExecucao(r.execId).erro, /tempo máximo/);
  // Com as vagas livres, outra tarefa roda normalmente e devolve o resumo do processo.
  const rapido = await aux.executarNoSite({ id: 'teste.site-rapido', timeoutMs: 20000 }, 1, 'sat-c', { moduloCatalogo: CATALOGO_SITE });
  assert.equal(rapido.resultado, 'ok');
  assert.deepEqual(jobsRepo.getExecucao(rapido.execId).resumo, { rapido: true });
});

test('site real (PA5): retorno tardio não escreve; troca para o serviço não sobrepõe a execução antiga', { timeout: 60000 }, async t => {
  comFilhoReal(t);
  const inst = '1:tardio';
  const marca = fixtureSite.arquivo(inst);
  require('node:fs').rmSync(marca, { force: true });
  const TARDIO = { id: 'teste.site-tardio', timeoutMs: 300 };
  const rodando = aux.executarNoSite(TARDIO, 1, 'tardio', { moduloCatalogo: CATALOGO_SITE });
  await esperarAte(() => aux._test.ocupadas.size === 1);
  // Serviço assume o comando no meio: não consegue a concessão enquanto o processo do site vive.
  assert.equal(jobsRepo.tomarConcessao(TARDIO.id, inst, 'supervisor-S1', { duracaoMs: 30000, ignorarEspera: true }), null);
  const r = await rodando;
  assert.equal(r.resultado, 'timeout');
  // Passado o momento em que o job escreveria, nada foi escrito: o processo foi encerrado.
  await new Promise(res => setTimeout(res, 2000));
  assert.equal(require('node:fs').existsSync(marca), false, 'processo encerrado não faz o efeito tardio');
  // Só depois de o processo sair a concessão fica disponível ao serviço.
  assert.ok(jobsRepo.tomarConcessao(TARDIO.id, inst, 'supervisor-S1', { duracaoMs: 30000, ignorarEspera: true }));
});

test('reinício: execução órfã de processo morto é fechada como erro e a próxima roda normalmente', async t => {
  ligar(1, F1, { coletarLogs: true });
  t.mock.method(radar, 'configuracao', () => ({}));
  t.mock.method(radar, 'coletar', async () => COLETA_OK);
  const inst = `1:${F1.id}`;
  const antes = new Date(Date.now() - 120000);
  const ficha = jobsRepo.tomarConcessao(COLETA.id, inst, 'site:morto', { duracaoMs: 30000, agora: antes });
  const orfa = jobsRepo.abrirExecucao({ jobId: COLETA.id, instancia: inst, ficha, origem: 'agendado', dono: 'site:morto', empresaId: 1, agora: antes });
  assert.equal(aux.listarInstancias(COLETA)[0].devida, true, 'execução aberta não trava a agenda');
  const r = await aux.executarNoSite(COLETA, 1, F1.id);
  assert.equal(r.resultado, 'ok');
  const fechada = jobsRepo.getExecucao(orfa);
  assert.equal(fechada.resultado, 'erro');
  assert.match(fechada.erro, /parou/);
});

test('pausa e desligamento: o tick pula a instância pausada; pausa ou desligar no meio interrompe sem contar falha', { timeout: 20000 }, async t => {
  ligar(1, F1, { coletarLogs: true });
  const inst = `1:${F1.id}`;
  const anterior = process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS;
  delete process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS;
  t.after(() => { if (anterior !== undefined) process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS = anterior; });
  t.mock.method(radar, 'configuracao', () => ({}));
  let b = barreira();
  const coleta = t.mock.method(radar, 'coletar', async (_cfg, verificar) => { await b.promessa; verificar(); return COLETA_OK; });
  jobsRepo.salvarControle(COLETA.id, inst, { pausado: true, limite: null });
  assert.deepEqual(aux.tickSite({ servicoNoComando: () => false }), []);
  jobsRepo.salvarControle(COLETA.id, inst, { pausado: false, limite: null });
  // Pausa no meio.
  let rodando = aux.executarNoSite(COLETA, 1, F1.id);
  await esperarAte(() => coleta.mock.callCount() === 1);
  jobsRepo.salvarControle(COLETA.id, inst, { pausado: true, limite: null });
  b.soltar();
  let r = await rodando;
  assert.equal(r.resultado, 'vazio');
  assert.equal(jobsRepo.getExecucao(r.execId).resumo.interrompida, true);
  assert.equal(jobsRepo.falhasSeguidas(COLETA.id, inst), 0);
  jobsRepo.salvarControle(COLETA.id, inst, { pausado: false, limite: null });
  // Desligar a coleta no meio.
  b = barreira();
  rodando = aux.executarNoSite(COLETA, 1, F1.id);
  await esperarAte(() => coleta.mock.callCount() === 2);
  ligar(1, F1, { coletarLogs: false });
  b.soltar();
  r = await rodando;
  assert.equal(r.resultado, 'vazio');
  assert.equal(jobsRepo.falhasSeguidas(COLETA.id, inst), 0);
});

test('autoridade única: serviço no comando, o site não agenda; sem sinal, o site agenda com capacidade limitada', { timeout: 20000 }, async t => {
  for (const [e, f] of [[1, F1], [1, F2], [2, F3]]) ligar(e, f, { coletarLogs: true });
  const anterior = process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS;
  t.after(() => { if (anterior === undefined) delete process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS; else process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS = anterior; });
  const b = barreira();
  t.mock.method(radar, 'configuracao', () => ({}));
  t.mock.method(radar, 'coletar', async () => { await b.promessa; return COLETA_OK; });
  // Bloqueio local dos agendamentos vale também para os auxiliares.
  process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS = '1';
  assert.deepEqual(aux.tickSite({ servicoNoComando: () => false }), []);
  delete process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS;
  assert.deepEqual(aux.tickSite({ servicoNoComando: () => true }), []);
  const disparos = aux.tickSite({ servicoNoComando: () => false });
  assert.equal(disparos.length, aux.MAX_SIMULTANEOS_SITE);
  await esperarAte(() => aux._test.ocupadas.size === aux.MAX_SIMULTANEOS_SITE);
  // Troca para o serviço no meio: o supervisor não consegue a concessão das que o site roda.
  const emUso = [...aux._test.ocupadas.keys()].map(k => k.split('|')[1]);
  for (const inst of emUso) assert.equal(jobsRepo.tomarConcessao(COLETA.id, inst, 'supervisor-S1', { duracaoMs: 30000 }), null);
  b.soltar();
  await Promise.all(disparos);
  assert.equal(aux._test.ocupadas.size, 0);
});

test('modo serviço: o job auxiliar só segue com a concessão vigente e respeita pausa só no agendado', async t => {
  ligar(1, F1, { coletarLogs: true });
  t.mock.method(radar, 'configuracao', () => ({}));
  const coleta = t.mock.method(radar, 'coletar', async (_cfg, verificar) => { verificar(); return COLETA_OK; });
  const def = jobsDefs.find(d => d.id === COLETA.id);
  const inst = `1:${F1.id}`;
  assert.equal(def.instanciaValida(inst), true);
  assert.equal(def.instanciaValida('1:inexistente'), false);
  // Sem concessão: não faz nada.
  const semPosse = await def.executar(inst, { origem: 'agendado', execId: 999999 });
  assert.equal(semPosse.resultado, 'vazio');
  assert.equal(coleta.mock.callCount(), 0);
  const ficha = jobsRepo.tomarConcessao(COLETA.id, inst, 'S1', { duracaoMs: 30000 });
  const execId = jobsRepo.abrirExecucao({ jobId: COLETA.id, instancia: inst, ficha, origem: 'agendado', dono: 'S1', empresaId: 1 });
  assert.equal((await def.executar(inst, { origem: 'agendado', execId })).resultado, 'ok');
  // Pausado: agendado não roda; "Executar agora" da tela roda.
  jobsRepo.salvarControle(COLETA.id, inst, { pausado: true, limite: null });
  assert.equal((await def.executar(inst, { origem: 'agendado', execId })).resultado, 'vazio');
  assert.equal((await def.executar(inst, { origem: 'manual', execId })).resultado, 'ok');
  // Outro processo assumiu (ficha nova): para.
  jobsDb.getDB().prepare('UPDATE jobs_concessoes SET ficha = ficha + 1').run();
  assert.equal((await def.executar(inst, { origem: 'manual', execId })).resultado, 'vazio');
});

test('abertura por e-mail e WhatsApp: abertura automática só com a chave; reconciliação roda mesmo desligada se houver pendência', async t => {
  const abrir = t.mock.method(incidentes, 'abrirPendentesDoJob', async () => ({ avaliados: 1, abertos: [{ email: 1 }], erros: 0 }));
  const ciclo = t.mock.method(whatsSe, 'ciclo', async () => ({ processadas: 1, falhas: 0 }));
  const reconciliar = t.mock.method(abertura, 'reconciliarPendentes', async () => ({ avaliadas: 0, correlacionadas: 0, concluidas: 0, falhas: 0 }));
  ligar(1, F1);
  assert.deepEqual(aux.listarInstancias(ABERTURA_EMAIL), []);
  assert.deepEqual(aux.listarInstancias(WHATS), []);
  // Abertura manual pendente (botão) com as automações desligadas: só reconcilia.
  const agora = new Date().toISOString();
  getDB().prepare(`INSERT INTO softexpert_aberturas (empresa_id, fonte_id, canal, chave, referencia, estado, dados_json, criado_em, atualizado_em)
    VALUES (1, ?, 'IA-EMAIL', 'k1', 'r1', 'criada', '{}', ?, ?)`).run(F1.id, agora, agora);
  assert.equal(aux.listarInstancias(ABERTURA_EMAIL).length, 1);
  assert.equal(aux.listarInstancias(WHATS).length, 0, 'pendência é por canal');
  assert.equal((await aux.executarNoSite(ABERTURA_EMAIL, 1, F1.id)).resultado, 'vazio');
  assert.equal(abrir.mock.callCount(), 0);
  assert.equal(reconciliar.mock.calls[0].arguments[2], 'IA-EMAIL');
  // Com as chaves de hoje: abre e processa.
  ligar(1, F1, { aberturaEmail: true, aberturaModuloPadrao: MODULO, modo: 'publicar' });
  const depois = new Date(Date.now() + 6 * 60000);
  assert.equal((await aux.executarNoSite(ABERTURA_EMAIL, 1, F1.id, { agora: depois })).resultado, 'ok');
  assert.equal(abrir.mock.callCount(), 1);
  assert.equal((await aux.executarNoSite(WHATS, 1, F1.id)).resultado, 'ok');
  assert.equal(ciclo.mock.callCount(), 1);
  assert.equal(reconciliar.mock.calls.at(-1).arguments[2], 'IA-WHATSAPP');
});

test('reconciliação sem espera para a sem confirmação e com trava para a em envio (23/12): acha o chamado pela referência e só conclui com IDPROCESS, anexo e Abrir Chamado na origem', async t => {
  const velho = new Date(Date.now() - 11 * 60000).toISOString();
  const novo = new Date().toISOString();
  const inserir = (chave, estado, protocolo, quando, arquivo = null) => Number(getDB().prepare(`INSERT INTO softexpert_aberturas
    (empresa_id, fonte_id, canal, chave, referencia, estado, protocolo, dados_json, criado_em, atualizado_em, arquivo_nome)
    VALUES (1, ?, 'IA-WHATSAPP', ?, ?, ?, ?, '{"cduser":"3"}', ?, ?, ?)`).run(F1.id, chave, 'REF-' + chave, estado, protocolo, quando, quando, arquivo).lastInsertRowid);
  const incerta = inserir('a', 'indeterminada', null, velho);
  const recente = inserir('b', 'enviando', null, novo);
  // Sem confirmação há segundos (o envio terminou, a resposta se perdeu): liberada na hora (decisão de 23/12).
  const duvidaRecente = inserir('f', 'indeterminada', null, novo);
  const criada = inserir('c', 'criada', '038101', velho);
  // WhatsApp (D-3): o anexo nunca segura a conclusão, com ou sem arquivo. O arquivo que ainda
  // não está no chamado fica com situação própria em jaade_solicitacoes (novas tentativas).
  const semAnexo = inserir('d', 'anexada', '038102', velho, 'LOG.TXT');
  const semArquivo = inserir('e', 'anexada', '038103', velho);
  // Outra empresa: nunca entra.
  getDB().prepare(`INSERT INTO softexpert_aberturas (empresa_id, fonte_id, canal, chave, referencia, estado, dados_json, criado_em, atualizado_em)
    VALUES (2, ?, 'IA-WHATSAPP', 'x', 'REF-x', 'indeterminada', '{}', ?, ?)`).run(F3.id, velho, velho);
  const consultas = [];
  t.mock.method(agente, 'executarSelectNaFonte', async (e, f, { params }) => {
    consultas.push({ e, f, params });
    assert.equal(e, 1);
    assert.equal(f, F1.id);
    if (params.referencia) return params.referencia === '%REF-a%' ? [{ IDPROCESS: '038100' }] : [];
    const completo = params.protocolo === '038101';
    return [{ IDPROCESS: params.protocolo, FORM_IDPROCESS: params.protocolo, FGSTATUS: 1, CDUSER: '3', TEXTO77: 'IA-WHATSAPP', IDSLAPA: 'PA', TEXTO62: 'x', ANEXOS: completo ? 1 : 0, ABERTO: 1, NA_ATV01: 0 }];
  });
  const r = await abertura.reconciliarPendentes(1, F1.id, 'IA-WHATSAPP');
  assert.deepEqual(r, { avaliadas: 5, correlacionadas: 1, concluidas: 3, falhas: 0, pendentes: 5, rebaixadas: 0, liberadas: 1 });
  const estado = id => getDB().prepare('SELECT estado, protocolo FROM softexpert_aberturas WHERE id = ?').get(id);
  assert.deepEqual(estado(incerta), { estado: 'criada', protocolo: '038100' });
  assert.equal(estado(recente).estado, 'enviando', 'em envio dentro da posse: trava de concorrência, ninguém mexe');
  assert.equal(estado(duvidaRecente).estado, 'recusada', 'sem confirmação e sem chamado na origem: libera na hora, sem espera');
  assert.equal(estado(criada).estado, 'concluida');
  assert.equal(estado(semAnexo).estado, 'concluida', 'tinha arquivo e não há anexo na origem: conclui (anexo segue pendente à parte)');
  assert.equal(estado(semArquivo).estado, 'concluida', 'WhatsApp sem arquivo: conclui sem exigir anexo');
  assert.ok(consultas.every(c => c.e === 1));
  // Nenhum envio ao SoftExpert: só consultas.
  assert.equal(abertura.pendentes(1, F1.id).length, 2);
});

// Auditoria PA4 no Radar: número confirmado pela reconciliação chega aos e-mails, também após interrupção.
test('Radar (PA4): abertura IA-EMAIL correlacionada pela reconciliação grava o chamado nos e-mails; interrupção é completada depois', async t => {
  ligar(1, F1, { coletarLogs: false });
  getDB().prepare("INSERT OR IGNORE INTO radar_log_caixas VALUES ('pa4',1,?,'1',1,'agora')").run(F1.id);
  for (const n of [971, 972]) {
    getDB().prepare(`INSERT INTO radar_log_emails (id,empresa_id,fonte_id,caixa,validade,uid,remetente,processado_em,situacao)
      VALUES (?,1,?,'pa4','1',?,'erp@example.org','agora','identificacao_pendente')`).run(n, F1.id, n);
    getDB().prepare("INSERT INTO radar_log_anexos VALUES (?,?,'1','error.log','hash',?)").run(n, n, Buffer.from('teste'));
    getDB().prepare(`INSERT INTO radar_log_ocorrencias (id,anexo_id,linha,ambiente,mensagem,assinatura,pilha_json,metadados_json)
      VALUES (?,?,1,'prod','falha','pa4','[]','{}')`).run(n, n);
  }
  const velho = new Date(Date.now() - 11 * 60000).toISOString();
  const inserir = (chave, itens, estado, protocolo) => getDB().prepare(`INSERT INTO softexpert_aberturas (empresa_id,fonte_id,canal,chave,referencia,estado,protocolo,dados_json,itens_json,criado_em,atualizado_em)
    VALUES (1,?,'IA-EMAIL',?,?,?,?,'{"cduser":"3"}',?,?,?)`).run(F1.id, chave, 'IAS-' + chave.replace(/\W/g, '').padStart(12, '0').slice(-12).toUpperCase(), estado, protocolo, JSON.stringify(itens), velho, velho);
  inserir('email:971', ['971'], 'indeterminada', null);
  // Processo caiu depois de a abertura ganhar o número e antes de gravar no e-mail.
  inserir('email:972', ['972'], 'concluida', '038972');
  t.mock.method(agente, 'executarSelectNaFonte', async (_e, _f, { params }) => params.referencia ? [{ IDPROCESS: '038971' }] : []);
  const chamado = n => getDB().prepare('SELECT chamado_softexpert FROM radar_log_emails WHERE id = ?').get(n).chamado_softexpert;
  assert.equal(ABERTURA_EMAIL.habilitada(repo.getConfig(1, F1.id), 1, F1.id), true, 'pendência e e-mail sem chamado mantêm a tarefa ativa');
  const r = await aux.executarTarefa(ABERTURA_EMAIL, 1, F1.id, { continuar: () => true });
  assert.equal(r.resumo.reconciliacao.correlacionadas, 1);
  assert.equal(chamado(971), '038971');
  assert.equal(chamado(972), '038972');
  assert.equal(r.resumo.emailsComChamado, 2);
  // Idempotente: nada mais a gravar; sem pendência nem e-mail sem chamado, a tarefa desliga sozinha.
  const r2 = await aux.executarTarefa(ABERTURA_EMAIL, 1, F1.id, { continuar: () => true });
  assert.equal(r2.resumo.emailsComChamado, 0);
  // PA4-E: "concluida" sem prova ainda é trabalho (saneamento), visto por qualquer processo.
  getDB().prepare("UPDATE softexpert_aberturas SET estado='concluida'").run();
  assert.equal(ABERTURA_EMAIL.habilitada(repo.getConfig(1, F1.id), 1, F1.id), true, 'concluída sem prova mantém a tarefa');
  // Com a conferência aprovada gravada (como a reconciliação faz), não resta trabalho e a tarefa desliga.
  for (const r of getDB().prepare("SELECT id, canal, protocolo FROM softexpert_aberturas WHERE fonte_id=?").all(F1.id)) {
    getDB().prepare('UPDATE softexpert_aberturas SET eventos_json=?, versao=versao+1 WHERE id=?').run(JSON.stringify([{ etapa: 'conferencia', resultado: 'conferido',
      origem: { existe: true, protocolo: r.protocolo, idprocess: r.protocolo, canal: r.canal, cduser: '3', idslapa: 'PA', aberto: true, anexos: 1 } }]), r.id);
  }
  // PA4-G: versão nova fica na fila até uma execução verificar (marca sem mudar versão nem datas).
  assert.equal(ABERTURA_EMAIL.habilitada(repo.getConfig(1, F1.id), 1, F1.id), true, 'versão nova ainda não verificada');
  assert.equal(abertura.sanearConcluidas(1, F1.id, 'IA-EMAIL').rebaixadas, 0);
  assert.equal(ABERTURA_EMAIL.habilitada(repo.getConfig(1, F1.id), 1, F1.id), false);
});

// Auditoria PA3 (Codex, 18/12/2026): com mais de dez pendentes, a reconciliação faz rodízio.
test('reconciliação (PA3): rodízio entre ciclos com falhas e reinício; o 11º é conferido e o relógio dos alertas não reinicia', async t => {
  const criado = new Date(Date.now() - 2 * 3600000).toISOString();
  for (let i = 1; i <= 11; i++) {
    getDB().prepare(`INSERT INTO softexpert_aberturas (empresa_id, fonte_id, canal, chave, referencia, estado, protocolo, dados_json, criado_em, atualizado_em)
      VALUES (1, ?, 'IA-EMAIL', ?, ?, 'criada', ?, '{"cduser":"3"}', ?, ?)`).run(F1.id, 'r' + i, 'REF-r' + i, String(i), criado, criado);
  }
  const vistos = [];
  t.mock.method(agente, 'executarSelectNaFonte', async (_e, _f, { params }) => {
    vistos.push(params.protocolo);
    if (params.protocolo === '3') throw new Error('origem fora para este');
    return [{ IDPROCESS: params.protocolo, FORM_IDPROCESS: params.protocolo, CDUSER: '3', TEXTO77: 'IA-EMAIL', IDSLAPA: 'PA', ABERTO: 1, ANEXOS: params.protocolo === '11' ? 1 : 0 }];
  });
  const agora = Date.now();
  const r1 = await abertura.reconciliarPendentes(1, F1.id, 'IA-EMAIL', { agora });
  assert.deepEqual(vistos, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
  assert.equal(r1.falhas, 1);
  // "Reinício": módulo recarregado, nenhum estado em memória; o rodízio vem do banco.
  delete require.cache[require.resolve('../backend/services/softexpert-abertura-service')];
  const recarregado = require('../backend/services/softexpert-abertura-service');
  vistos.length = 0;
  const r2 = await recarregado.reconciliarPendentes(1, F1.id, 'IA-EMAIL', { agora: agora + 600000 });
  assert.equal(vistos[0], '11', 'a nunca conferida vem primeiro');
  assert.equal(r2.concluidas, 1);
  assert.ok(vistos.includes('3'), 'a que falhou volta no rodízio');
  vistos.length = 0;
  await recarregado.reconciliarPendentes(1, F1.id, 'IA-EMAIL', { agora: agora + 1200000 });
  assert.equal(vistos.length, 10);
  assert.ok(!vistos.includes('11'), 'concluída sai da lista');
  const linhas = getDB().prepare("SELECT criado_em, eventos_json FROM softexpert_aberturas WHERE canal = 'IA-EMAIL'").all();
  assert.ok(linhas.every(l => l.criado_em === criado), 'criado_em intacto: relógio dos alertas não reinicia');
  assert.ok(linhas.every(l => JSON.parse(l.eventos_json).filter(e => e.etapa === 'reconciliacao').length === 1), 'uma marca de conferência por abertura');
  const nivel = require('../backend/services/jade-pa-aberturas-pendentes').avaliar(1, F1.id, [], { alertar: () => {}, fecharAlertas: () => {} });
  assert.ok(nivel.itens.every(i => i.nivel === 'alerta'), 'as pendentes seguem no nível de alerta (mais de 60 min)');
});
