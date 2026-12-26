'use strict';

// Tarefas auxiliares da Jaade fora do Primeiro Atendimento (18/12/2026).
// Antes rodavam no fim da leitura do PA, ainda sob a trava dele: uma caixa IMAP
// lenta ou um SOAP preso atrasava o próximo horário do PA. Agora cada uma é uma
// unidade própria, por empresa e fonte:
//   coleta    — Error.log da caixa IMAP do Radar;
//   aberturaEmail     — chamados dos e-mails do Radar (e reconciliação das aberturas IA-EMAIL);
//   aberturaWhatsapp  — chamados e avisos das solicitações do WhatsApp (e reconciliação IA-WHATSAPP).
//
// Uma autoridade só: no modo Serviço (IAHub-Jobs no comando) o supervisor roda os
// três jobs do catálogo em processos filhos; no modo Site, o agendador abaixo roda
// no próprio site. Os dois usam a mesma concessão do banco do Jobs (ficha), então
// na troca de modo nunca há duas execuções da mesma tarefa, empresa e fonte.
// Ativação: as mesmas chaves de hoje no cadastro da Jaade (jade_pa_config). O
// intervalo legado é preservado até a personalização da agenda.
const agendas = require('./jaade-agendas');

const { randomUUID } = require('crypto');
const repo = require('../repositories/jade-pa-repository');
const fontes = require('../repositories/agente-local-repository');
const jobsRepo = require('../../../../modules/jobs/repositorio');
const jobsModo = require('../../../../modules/jobs/modo');

const CONCESSAO_MS = 30000;
const RENOVACAO_MS = 10000;
const TICK_MS = 30000;
const PRIMEIRA_EXECUCAO_MS = 90000;
// Capacidade no modo Site: auxiliares dividem o Agente Local e o SoftExpert com o PA.
const MAX_SIMULTANEOS_SITE = 2;
const ESPERA = { esperaBaseMs: 30000, esperaMaxMs: 15 * 60000 };

function _fonteAtiva(e, f) {
  try { return !!fontes.getFonte(e, f)?.ativo; } catch { return false; }
}

function _temPendentes(e, f, canal) {
  try {
    const ab = require('./softexpert-abertura-service');
    // Só consultas nos índices parciais (PA4-G): nada de ler o histórico a cada 30 s.
    // Concluídas ainda não saneadas também contam (PA4-D): registro antigo sem prova precisa
    // da reconciliação mesmo com a abertura automática desligada e sem solicitação a ligar.
    return ab.haPendentes(e, f, canal) || ab.haConcluidasParaSanear(e, f, canal);
  } catch { return false; }
}

// Abertura já concluída cujo número ainda não chegou ao e-mail do Radar ou à solicitação do WhatsApp.
function _temSincronizacao(e, f, canal) {
  try {
    if (canal === 'IA-EMAIL') return require('./radar-incidentes-service').haChamadosSemEmail(e, f);
    const wa = require('./jaade-whatsapp-se');
    // Anexo pendente de chamado já aberto (D-3) também precisa do ciclo.
    return wa.haParaSincronizar(e, f) || wa.haAnexosPendentes(e, f);
  } catch { return false; }
}

// Erros sem conteúdo do IMAP, do SoftExpert ou do cliente.
function _falha(mensagem) { return Object.assign(new Error(mensagem), { auxiliar: true }); }

function _parada(continuar) {
  return () => { if (!continuar()) throw _falha('Tarefa interrompida: posse perdida, prazo esgotado, pausa ou desligamento.'); };
}

function _resultado(resumo, { aviso = false } = {}) {
  const trabalhou = Object.values(resumo || {}).some(v => v && typeof v === 'object'
    ? (v.emails || v.avaliados || v.processadas || v.correlacionadas || v.concluidas || (v.abertos || []).length)
    : typeof v === 'number' && v > 0);
  return { resultado: aviso ? 'aviso' : trabalhou ? 'ok' : 'vazio', resumo };
}

const TAREFAS = [
  {
    id: 'ia-service.jaade-radar-coleta', chave: 'coleta', nome: 'Jaade · Coleta de Error.log',
    descricao: 'Lê a caixa de e-mail do Radar de Erros e grava os Error.log recebidos.',
    // A própria coleta fecha a conexão IMAP em 20 s; o prazo cobre a gravação.
    timeoutMs: 3 * 60000,
    habilitada: (cfg, e, f) => !!(cfg.ativo && cfg.coletarLogs && _fonteAtiva(e, f)),
    async executar(e, f, { continuar }) {
      const radar = require('./radar-log-service');
      let coleta;
      try {
        coleta = await radar.coletar(radar.configuracao(e, f), _parada(continuar));
      } catch {
        // Pausa, desligamento ou posse perdida no meio: interrupção, não falha da caixa.
        // O cursor só avança com a mensagem inteira; a próxima execução continua de onde parou.
        if (!continuar()) return { resultado: 'vazio', resumo: { coleta: null, interrompida: true } };
        throw _falha('Falha na coleta de Error.log. Confira a caixa IMAP e o vínculo da fonte.');
      }
      return _resultado({ coleta }, { aviso: !!coleta.rejeitados });
    },
  },
  {
    id: 'ia-service.jaade-radar-abertura', chave: 'aberturaEmail', nome: 'Jaade · Abertura de chamados por e-mail',
    descricao: 'Abre no SoftExpert os chamados dos e-mails do Radar e reconcilia as aberturas pendentes do canal IA-EMAIL.',
    timeoutMs: 15 * 60000,
    // Reconcilia aberturas pendentes (inclusive as do botão) mesmo com a abertura automática desligada.
    habilitada: (cfg, e, f) => !!(cfg.ativo && _fonteAtiva(e, f) && (cfg.aberturaEmail || _temPendentes(e, f, 'IA-EMAIL') || _temSincronizacao(e, f, 'IA-EMAIL'))),
    async executar(e, f, { continuar, imediato = false }) {
      const abertura = require('./softexpert-abertura-service');
      const resumo = { reconciliacao: imediato ? {} : await abertura.reconciliarPendentes(e, f, 'IA-EMAIL', { continuar }) };
      // Número confirmado (pela reconciliação ou antes dela) chega aos e-mails do Radar. Só local.
      resumo.emailsComChamado = require('./radar-incidentes-service').sincronizarChamadosNosEmails(e, f);
      if (repo.getConfig(e, f).aberturaEmail && continuar()) {
        try {
          resumo.abertura = await require('./radar-incidentes-service').abrirPendentesDoJob(e, f, { continuar, imediato });
        } catch {
          throw _falha('Falha na abertura de chamados dos e-mails do Radar. Confira a grade do Radar.');
        }
      }
      // Aviso à equipe por WhatsApp dos chamados do Radar (desligado por padrão; nunca lança).
      if (repo.getConfig(e, f).avisoRadar && continuar()) {
        resumo.avisoRadar = await require('./radar-aviso-service').avisarPendentes(e, f, { continuar });
      }
      return _resultado(resumo, { aviso: !!(resumo.reconciliacao.falhas || resumo.abertura?.erros || resumo.avisoRadar?.erros) });
    },
  },
  {
    id: 'ia-service.jaade-whatsapp-abertura', chave: 'aberturaWhatsapp', nome: 'Jaade · Abertura e avisos do WhatsApp',
    descricao: 'Abre no SoftExpert as solicitações confirmadas pelo WhatsApp, envia o aviso do número e reconcilia as aberturas IA-WHATSAPP.',
    timeoutMs: 15 * 60000,
    // Mesma condição de antes (modo Publicar), que também cobre o aviso de uma abertura manual.
    habilitada: (cfg, e, f) => !!(cfg.ativo && _fonteAtiva(e, f) && (cfg.modo === 'publicar' || _temPendentes(e, f, 'IA-WHATSAPP') || _temSincronizacao(e, f, 'IA-WHATSAPP'))),
    async executar(e, f, { continuar, imediato = false }) {
      const abertura = require('./softexpert-abertura-service');
      const resumo = { reconciliacao: imediato ? {} : await abertura.reconciliarPendentes(e, f, 'IA-WHATSAPP', { continuar }) };
      // Abertura concluída liga a solicitação ao IDPROCESS e deixa o aviso pendente (local).
      // O aviso segue a regra de sempre: no ciclo do modo Publicar, com troca de responsável conferida.
      resumo.ligadas = require('./jaade-whatsapp-se').sincronizarConcluidas(e, f);
      const cfg = repo.getConfig(e, f);
      if (cfg.modo === 'publicar' && continuar()) {
        try {
          resumo.whatsapp = await require('./jaade-whatsapp-se').ciclo(e, f, continuar, { imediato });
        } catch {
          throw _falha('Falha no processamento das solicitações do WhatsApp. Confira a aba Solicitações WhatsApp.');
        }
      }
      // Novas tentativas do anexo pendente: o chamado já existe, então independe do modo Publicar.
      if (continuar()) {
        try { resumo.anexos = await require('./jaade-whatsapp-se').processarAnexosPendentes(e, f, continuar); }
        catch { resumo.anexos = { processadas: 0, erro: true }; }
      }
      return _resultado(resumo, { aviso: !!(resumo.reconciliacao.falhas || resumo.whatsapp?.falhas || resumo.anexos?.falharam || resumo.anexos?.erro) });
    },
  },
];

const _porId = new Map(TAREFAS.map(t => [t.id, t]));
function tarefa(id) { return _porId.get(id) || null; }

function partes(instancia) {
  const i = String(instancia).indexOf(':');
  return { empresaId: Number(String(instancia).slice(0, i)), fonteId: String(instancia).slice(i + 1) };
}
function instanciaDe(e, f) { return `${e}:${f}`; }

/** A concessão do Jobs continua protegendo contra execução simultânea. */
function _agenda(t, cfg, agora) {
  const a = agendas.agenda(cfg, t.id);
  if (a.pausada) return null;
  const ult = jobsRepo.ultimaExecucao(t.id, instanciaDe(cfg.empresaId, cfg.fonteId));
  const orfa = ult && !ult.fim && ult.origem === 'agendado' && !agendas.ler(cfg.empresaId, cfg.fonteId, t.id);
  return { devida: !!orfa || !a.proxima || Date.parse(a.proxima) <= agora.getTime(), proximaEm: a.proxima };
}

/** Instâncias habilitadas da tarefa (lista leve: roda no supervisor e no tick do site). */
function listarInstancias(t, agora = new Date()) {
  const lista = [];
  for (const cfg of repo.listarConfigsAtivas()) {
    if (cfg.agendaPausada || !t.habilitada(cfg, cfg.empresaId, cfg.fonteId)) continue;
    const agenda = _agenda(t, cfg, agora);
    if (!agenda) continue;
    const { devida, proximaEm } = agenda;
    lista.push({ instancia: instanciaDe(cfg.empresaId, cfg.fonteId), devida, devidaDesde: proximaEm || '', proximaEm });
  }
  return lista;
}

function _pausada(t, instancia) {
  try { return !!jobsRepo.pausa(t.id, instancia); } catch { return false; }
}

/**
 * Condição para seguir ao próximo item: posse vigente, tarefa ainda ligada e,
 * nas execuções agendadas, sem pausa. Lida a cada item (troca vale na hora).
 */
function criarContinuar(t, e, f, { posse, origem = 'agendado' }) {
  return () => {
    try {
      if (!posse()) return false;
      const cfg = repo.getConfig(e, f);
      if (!t.habilitada(cfg, e, f)) return false;
      if (origem !== 'manual' && (cfg.agendaPausada || agendas.ler(e, f, t.id)?.pausada || _pausada(t, instanciaDe(e, f)))) return false;
      return true;
    } catch {
      return false;
    }
  };
}

async function executarTarefa(t, e, f, { continuar, imediato = false }) {
  return t.executar(e, f, { continuar, imediato });
}

// ── Modo Site ───────────────────────────────────────────────────────────────

const _ocupadas = new Map();
const CATALOGO = require('path').join(__dirname, '..', '..', '..', '..', 'modules', 'jobs', 'catalogo.js');
// Processo filho real (o mesmo executor do serviço IAHub-Jobs). Testes trocam por um simulado.
let _iniciarFilho = (opcoes) => require('../../../../modules/jobs/supervisor').iniciarFilhoReal(opcoes);

/**
 * Uma execução no próprio site, com a concessão do banco do Jobs, histórico, prazo
 * máximo e espera crescente após falha (mesmas regras do supervisor). A tarefa roda
 * num processo filho (executor do IAHub-Jobs), que confere a posse antes de cada item
 * (concessaoVigente: mesma ficha, execução aberta, concessão no prazo). No prazo
 * (auditoria PA5): 1) a execução é fechada — o filho para antes do próximo efeito;
 * 2) o processo é encerrado de verdade; 3) a concessão continua renovada e a vaga do
 * site ocupada até o processo sair, então nem o serviço (troca de modo) nem outro
 * ciclo do site sobrepõem a execução antiga.
 */
async function executarNoSite(t, e, f, { agora = new Date(), relogio = () => new Date(), timeoutMs = t.timeoutMs, renovacaoMs = RENOVACAO_MS,
  moduloCatalogo = CATALOGO, origem = 'agendado', aoIniciar } = {}) {
  const instancia = instanciaDe(e, f);
  const chave = `${t.id}|${instancia}`;
  if (_ocupadas.has(chave)) return null;
  const dono = `site:${process.pid}:${randomUUID()}`;
  const ficha = jobsRepo.tomarConcessao(t.id, instancia, dono, { duracaoMs: CONCESSAO_MS, agora });
  if (ficha == null) return null;
  for (const o of jobsRepo.listarExecucoesOrfas({ agora }).filter(o => o.jobId === t.id && o.instancia === instancia)) {
    jobsRepo.fecharExecucao(o.id, { resultado: 'erro', erro: 'O processo que rodava esta execução parou (site ou serviço reiniciado).', agora });
  }
  const execId = jobsRepo.abrirExecucao({ jobId: t.id, instancia, ficha, origem, dono, empresaId: e, agora });
  aoIniciar?.(execId);
  const reg = { execId, motivo: null, filho: null };
  _ocupadas.set(chave, reg);
  let renovacao = null;
  let timer = null;
  try {
    try {
      reg.filho = _iniciarFilho({ moduloCatalogo, jobId: t.id, instancia, origem, execId,
        aoNaoEncerrar: (pid) => console.error(`[IA Service] Jaade ${t.id} ${instancia}: processo ${pid} não encerrou; a vaga e a concessão ficam presas até ele sair.`) });
    } catch (err) {
      reg.filho = { encerrar() {}, fim: Promise.resolve({ mensagem: null, codigo: null, erro: err }) };
    }
    const encerrar = (motivo) => {
      if (reg.motivo) return;
      reg.motivo = motivo;
      // Fechar antes de encerrar: a posse cai na hora, o filho não faz o próximo efeito.
      try { jobsRepo.fecharExecucao(execId, { resultado: motivo === 'timeout' ? 'timeout' : 'interrompido', erro: _textoEncerramento(motivo, timeoutMs), agora: relogio() }); }
      catch { /* banco ocupado: a concessão que vence também derruba a posse do filho */ }
      reg.filho.encerrar();
    };
    renovacao = setInterval(() => {
      try { if (!jobsRepo.renovarConcessao(t.id, instancia, ficha, { duracaoMs: CONCESSAO_MS, agora: relogio() })) encerrar('posse'); }
      catch { /* banco ocupado: tenta de novo antes de vencer */ }
    }, renovacaoMs);
    renovacao.unref?.();
    timer = setTimeout(() => encerrar('timeout'), timeoutMs);
    timer.unref?.();
    const { mensagem, codigo, sinal, erro } = await reg.filho.fim;
    clearTimeout(timer);
    clearInterval(renovacao);
    let resultado;
    let texto = null;
    let resumo = null;
    if (reg.motivo) {
      resultado = reg.motivo === 'timeout' ? 'timeout' : 'interrompido';
    } else if (mensagem?.tipo === 'fim') {
      resultado = ['ok', 'vazio', 'aviso', 'erro'].includes(mensagem.resultado) ? mensagem.resultado : 'ok';
      resumo = mensagem.resumo ?? null;
      if (resultado === 'erro') {
        // A definição do job já devolve só a mensagem própria da tarefa (sem pilha nem dados).
        texto = String(mensagem.erro || '').split(/\r?\n/)[0].replace(/^Error: /, '').slice(0, 300) || 'Falha na tarefa auxiliar da Jaade. Confira o log do site.';
      } else if (codigo !== 0 || sinal) {
        resultado = 'aviso';
        texto = 'O processo da tarefa encerrou de forma anormal depois de informar o resultado. Confira o log antes de repetir.';
      }
    } else {
      resultado = 'erro';
      texto = erro ? 'Não foi possível iniciar o processo da tarefa auxiliar.' : `Processo da tarefa terminou sem resultado (código ${codigo ?? 'indisponível'}).`;
    }
    const fim = relogio();
    if (!reg.motivo) jobsRepo.fecharExecucao(execId, { resultado, erro: texto, resumo, log: reg.filho.log?.() ?? undefined, agora: fim });
    const falhou = resultado === 'erro' || resultado === 'timeout';
    const falhas = falhou ? jobsRepo.falhasSeguidas(t.id, instancia) + 1 : 0;
    const esperaMs = falhou ? require('../../../../modules/jobs/supervisor').esperaRetentativa(falhas, ESPERA) : 0;
    // Posse perdida: quem assumiu é dono da instância agora; a ficha antiga não devolve nada.
    if (reg.motivo !== 'posse') jobsRepo.devolverConcessao(t.id, instancia, ficha, { falhou, esperaMs, agora: fim });
    return { execId, resultado };
  } finally {
    clearTimeout(timer);
    clearInterval(renovacao);
    _ocupadas.delete(chave);
  }
}

/**
 * Só para testes: "processo filho" que roda a definição do job neste processo, como o
 * executor do IAHub-Jobs faria no filho. encerrar() não interrompe a promessa: o
 * "processo" só sai quando o trabalho para (posse conferida antes de cada item).
 */
function _filhoNoProcesso({ jobId, instancia, origem, execId }) {
  const def = require('../jobs/jaade-auxiliares-job').find(d => d.id === jobId);
  const f = { jobId, instancia, execId, encerrado: false, fim: null, encerrar() { f.encerrado = true; } };
  f.fim = Promise.resolve().then(() => def.executar(instancia, { origem, execId })).then(
    r => ({ mensagem: { tipo: 'fim', resultado: r?.resultado || 'ok', resumo: r?.resumo ?? null }, codigo: 0 }),
    err => ({ mensagem: { tipo: 'fim', resultado: 'erro', erro: err?.stack || err?.message }, codigo: 1 }));
  _filhoNoProcesso.lista.push(f);
  return f;
}
_filhoNoProcesso.lista = [];

function _textoEncerramento(motivo, timeoutMs) {
  return motivo === 'timeout'
    ? `Passou do tempo máximo (${Math.round(timeoutMs / 1000)} s): processo da tarefa encerrado.`
    : 'Concessão assumida por outro processo: execução encerrada.';
}

function executarEventoNoSite(t, e, f, pedidoId) {
  if (_ocupadas.size >= MAX_SIMULTANEOS_SITE) return null;
  return executarNoSite(t, e, f, {
    origem: 'evento',
    aoIniciar: execucaoId => jobsRepo.atenderPedido(pedidoId, { execucaoId }),
  }).catch(() => console.error('[Jaade] Falha na execução imediata. A contingência retomará a fila.'));
}

function executarManualNoSite(t, e, f) {
  let iniciado = false;
  if (_ocupadas.size < MAX_SIMULTANEOS_SITE) {
    // A aquisição da concessão e a abertura do histórico são síncronas, antes do primeiro await.
    executarNoSite(t, e, f, { origem: 'manual', aoIniciar: () => { iniciado = true; } })
      .catch(err => console.error('[IA Service] Falha na tarefa avulsa:', err.message));
  }
  if (!iniciado) throw Object.assign(new Error('Processo ocupado ou em espera. Tente novamente.'), { status: 409 });
}

function _agendamentosDesligados() {
  return String(process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS || '').trim() === '1';
}

/** Tick do site: só age quando o serviço IAHub-Jobs não está no comando (mesma autoridade do PA). */
function tickSite({ agora = new Date(), servicoNoComando = jobsModo.servicoNoComando } = {}) {
  if (_agendamentosDesligados() || servicoNoComando()) return [];
  const disparos = [];
  for (const t of TAREFAS) {
    let instancias = [];
    try { instancias = listarInstancias(t, agora); } catch (err) { console.error(`[IA Service] Jaade ${t.id}: agenda indisponível:`, err.message); continue; }
    for (const inst of instancias) {
      if (_ocupadas.size >= MAX_SIMULTANEOS_SITE) return disparos;
      if (!inst.devida || _pausada(t, inst.instancia) || _ocupadas.has(`${t.id}|${inst.instancia}`)) continue;
      const { empresaId, fonteId } = partes(inst.instancia);
      disparos.push(executarNoSite(t, empresaId, fonteId, { agora })
        .catch(err => console.error(`[IA Service] Jaade ${t.id} ${inst.instancia}: falha no agendamento:`, err.message)));
    }
  }
  return disparos;
}

let _timer = null;
function iniciarAgendamento() {
  if (_timer) return;
  setInterval(() => {
    try { require('./jaade-abertura-imediata').processarNoSite(); }
    catch { console.warn('[Jaade] Não foi possível consultar os pedidos de abertura.'); }
  }, 5000).unref();
  _timer = setTimeout(() => {
    tickSite();
    _timer = setInterval(tickSite, TICK_MS);
    _timer.unref?.();
  }, PRIMEIRA_EXECUCAO_MS);
  _timer.unref?.();
}

/** Para a tela da Jaade: última execução de cada tarefa desta empresa e fonte. */
function situacao(e, f) {
  const instancia = instanciaDe(e, f);
  let cfg = null;
  try { cfg = repo.getConfig(e, f); } catch { cfg = null; }
  const saida = {};
  for (const t of TAREFAS) {
    let ultima = null;
    let emAndamento = false;
    try {
      ultima = jobsRepo.ultimaExecucaoConcluida(t.id, instancia);
      const atual = jobsRepo.ultimaExecucao(t.id, instancia);
      emAndamento = !!(atual && !atual.fim);
    } catch { /* banco do Jobs indisponível: tela mostra sem histórico */ }
    saida[t.chave] = {
      jobId: t.id, nome: t.nome, habilitada: !!(cfg?.atualizadoEm && t.habilitada(cfg, e, f)), emAndamento, pausa: _pausada(t, instancia),
      ultima: ultima ? { inicio: ultima.inicio, fim: ultima.fim, resultado: ultima.resultado, erro: ultima.erro, resumo: ultima.resumo } : null,
    };
  }
  return saida;
}

module.exports = {
  TAREFAS, tarefa, partes, instanciaDe, listarInstancias, criarContinuar, executarTarefa, executarNoSite, executarEventoNoSite, executarManualNoSite, tickSite, iniciarAgendamento, situacao,
  MAX_SIMULTANEOS_SITE,
  _test: { ocupadas: _ocupadas, filhoNoProcesso: _filhoNoProcesso, usarFilho: (fn) => { const antes = _iniciarFilho; _iniciarFilho = fn; return antes; } },
};
