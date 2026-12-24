// O serviço e o site usam a mesma agenda. O banco Jobs continua dono das
// concessões, dos pedidos manuais e do histórico. Nunca gravar nele dentro
// de uma transação de escrita do IA Service.
const { getDB } = require('../database');
const repo = require('../repositories/jade-pa-repository');
const fontes = require('../repositories/agente-local-repository');
const jobs = require('../../../../modules/jobs/repositorio');
const modo = require('../../../../modules/jobs/modo');
const PA = 'ia-service.jade-pa';
const aux = () => require('./jaade-auxiliares');
const iso = ms => new Date(ms).toISOString();

function exigir(ok, texto, status = 409) {
  if (!ok) throw Object.assign(new Error(texto), { status });
}

function fonte(e, f) {
  const item = fontes.getFonte(e, f);
  exigir(item?.sistemaOrigem === 'softexpert', 'Fonte SoftExpert não encontrada.', 404);
  return item;
}

function ler(e, f, id) {
  return getDB().prepare('SELECT * FROM jaade_agendas WHERE empresa_id=? AND fonte_id=? AND job=?').get(e, f, id);
}

// A tentativa pode vencer antes do próximo horário regular. Uma alteração
// do operador desvincula a execução anterior, mesmo que ainda esteja em curso.
function vencimento(e, f, id, r) {
  return (r.execucao_agendada_id && jobs.retentativaAgendada(id, aux().instanciaDe(e, f), r.execucao_agendada_id)) || r.proxima_em;
}

function agenda(cfg, id) {
  const { empresaId: e, fonteId: f } = cfg;
  if (id === PA) {
    return { minutos: cfg.intervaloMinutos, pausada: cfg.paPausado, saldo: cfg.paSaldoMs,
      proxima: cfg.proximoCicloEm || (cfg.ultimoCicloEm ? iso(Date.parse(cfg.ultimoCicloEm) + cfg.intervaloMinutos * 60000) : null) };
  }
  const r = ler(e, f, id);
  if (r) return { minutos: r.minutos, pausada: !!r.pausada, saldo: r.saldo_ms, proxima: vencimento(e, f, id, r) };
  // Legado: não deslocar o horário nem exigir escrita do supervisor.
  const inicio = jobs.ultimoInicioAgendado(id, aux().instanciaDe(e, f));
  const minutos = cfg.intervaloAuxOriginal ?? cfg.intervaloMinutos;
  return { minutos, pausada: false, saldo: null, proxima: inicio ? iso(Date.parse(inicio) + minutos * 60000) : null };
}

function gravar(e, f, id, a) {
  if (id === PA) {
    getDB().prepare(`UPDATE jade_pa_config SET intervalo_minutos=?, proximo_ciclo_em=?, pa_pausado=?, pa_saldo_ms=?
      WHERE empresa_id=? AND fonte_id=?`).run(a.minutos, a.proxima, +a.pausada, a.saldo, e, f);
  } else {
    getDB().prepare(`INSERT INTO jaade_agendas (empresa_id, fonte_id, job, minutos, proxima_em, pausada, saldo_ms)
      VALUES (?,?,?,?,?,?,?) ON CONFLICT(empresa_id, fonte_id, job) DO UPDATE SET
      minutos=excluded.minutos, proxima_em=excluded.proxima_em, pausada=excluded.pausada,
      saldo_ms=excluded.saldo_ms, execucao_agendada_id=NULL`)
      .run(e, f, id, a.minutos, a.proxima, +a.pausada, a.saldo);
  }
}

// Executado pelo filho depois de obter a concessão. Uma edição entre a
// seleção e a partida pode adiar a execução. A conclusão nunca regrava a agenda.
function iniciarAuxiliar(e, f, id, agora = Date.now(), execId = null) {
  return getDB().transaction(() => {
    const cfg = repo.getConfig(e, f);
    const r = ler(e, f, id);
    if (!cfg.ativo || cfg.agendaPausada || r?.pausada || (r && Date.parse(vencimento(e, f, id, r)) > agora)) return false;
    if (r) {
      const passo = r.minutos * 60000;
      const base = r.proxima_em ? Date.parse(r.proxima_em) : agora;
      const proxima = base > agora ? base : base + (1 + Math.floor((agora - base) / passo)) * passo;
      getDB().prepare('UPDATE jaade_agendas SET proxima_em=?, execucao_agendada_id=? WHERE empresa_id=? AND fonte_id=? AND job=?')
        .run(iso(proxima), execId, e, f, id);
    }
    return true;
  }).immediate();
}

function processos() {
  return [{ id: PA, nome: 'Primeiro Atendimento' }, ...aux().TAREFAS];
}

function painel(e, f, agora = Date.now()) {
  const origem = fonte(e, f);
  const cfg = repo.getConfig(e, f);
  const inst = aux().instanciaDe(e, f);
  const itens = [];
  const disponiveis = [];
  if (cfg.atualizadoEm) for (const t of processos()) {
    const pa = t.id === PA;
    const habilitada = !!(origem.ativo && (pa || t.habilitada(cfg, e, f)));
    const nome = t.nome.replace(/^Jaade · /, '');
    const personalizada = pa || !!ler(e, f, t.id);
    const visivel = personalizada || habilitada || cfg[t.chave];
    if (!visivel) {
      disponiveis.push({ id: t.id, nome });
      continue;
    }
    const a = agenda(cfg, t.id);
    const ultima = jobs.ultimaExecucao(t.id, inst);
    const lote = pa ? repo.loteEmAndamento(e, f) : null;
    const ultimoPA = pa ? cfg.ultimoCicloResumo : null;
    const localMaisRecente = ultimoPA?.inicio && (!ultima || ultimoPA.inicio > ultima.inicio);
    const administrativa = !!jobs.pausa(t.id, inst);
    const pendente = !!jobs.pedidoAberto(t.id, inst);
    const ocupada = !!(lote || (ultima && !ultima.fim) || (pa && Date.parse(cfg.cicloTravaAte) > agora));
    const bloqueio = administrativa ? 'Pausado em Jobs' : !cfg.ativo ? 'Job parado' :
      cfg.agendaPausada ? 'Agenda pausada' : a.pausada ? 'Pausado' : !habilitada ? 'Desabilitado' : null;
    const inicio = lote?.inicio || (ultima && !ultima.fim ? ultima.inicio : null);
    const proxima = bloqueio ? null : a.proxima;
    itens.push({ id: t.id, nome, personalizada, minutos: a.minutos, pausada: a.pausada, saldo: a.saldo,
      proxima, inicio, ocupada, pendente, bloqueio,
      ultimoInicio: lote?.inicio || (localMaisRecente ? ultimoPA.inicio : ultima?.inicio),
      resultado: localMaisRecente ? (ultimoPA.erros?.length ? 'erro' : 'ok') : ultima?.resultado,
      podeExecutar: habilitada && !ocupada && !pendente && !bloqueio,
      podeReiniciar: !ocupada && !pendente && !bloqueio });
  }
  return { itens, disponiveis, versao: cfg.agendaVersao, pausada: !!cfg.agendaPausada };
}

function historico(e, f, id) {
  fonte(e, f);
  exigir(processos().some(t => t.id === id), 'Processo inválido.', 400);
  const linhas = jobs.listarExecucoes({ jobId: id, instancia: aux().instanciaDe(e, f), limite: 20 })
    .map(({ inicio, fim, origem, resultado, duracaoMs }) => ({ inicio, fim, origem, resultado, duracaoMs }));
  if (id === PA) {
    const lotes = getDB().prepare(`SELECT inicio, fim, origem, duracao_ms, resumo FROM jade_pa_lotes
      WHERE empresa_id=? AND fonte_id=? AND (ciclo_dono IS NULL OR ciclo_dono NOT LIKE 'jobs:%')
      ORDER BY id DESC LIMIT 20`).all(e, f);
    for (const l of lotes) {
      if (!linhas.some(r => r.inicio <= l.inicio && (!r.fim || r.fim >= l.inicio))) {
        let falha = false;
        try { falha = !!JSON.parse(l.resumo)?.erros?.length; } catch { /* registro legado */ }
        linhas.push({ inicio: l.inicio, fim: l.fim, origem: l.origem, duracaoMs: l.duracao_ms, resultado: l.fim ? (falha ? 'erro' : 'concluído') : null });
      }
    }
  }
  return linhas.sort((a,b) => b.inicio.localeCompare(a.inicio)).slice(0,20);
}

function ajustar(cfg, id, dados, geral, agora) {
  const { acao, minutos, pausada } = dados;
  const a = agenda(cfg, id);
  const editar = acao === 'salvar' || acao === 'criar';
  if (editar) {
    exigir(Number.isInteger(minutos) && minutos >= 1 && minutos <= 60 && typeof pausada === 'boolean',
      'Escolha de 1 a 60 minutos inteiros e informe o estado.', 400);
  }
  const redefinir = acao === 'reiniciar' || acao === 'criar' || (editar && a.minutos !== minutos);
  // Salvar sem mudanças não descarta a retentativa de uma agenda já personalizada.
  if (editar && !redefinir && a.pausada === pausada && id !== PA && ler(cfg.empresaId, cfg.fonteId, id)) return;
  if (editar) { a.minutos = minutos; a.pausada = pausada; }
  if (acao === 'pausar' || acao === 'retomar') a.pausada = acao === 'pausar';
  if (redefinir) {
    a.proxima = iso(agora + a.minutos * 60000);
    a.saldo = null;
  }
  if (geral || a.pausada) {
    a.saldo ??= a.proxima ? Math.max(0, Date.parse(a.proxima) - agora) : 0;
  } else if (a.saldo != null) {
    a.proxima = iso(agora + a.saldo);
    a.saldo = null;
  }
  gravar(cfg.empresaId, cfg.fonteId, id, a);
}

function comando(e, f, dados, usuario, agora = Date.now()) {
  const { acao, id, versao } = dados;
  const geral = ['pausarAgenda','retomarAgenda'].includes(acao);
  exigir(geral || ['criar','salvar','reiniciar','pausar','retomar','executar'].includes(acao), 'Comando inválido.', 400);
  const db = getDB();
  const evento = db.transaction(() => {
    const p = painel(e, f, agora);
    const cfg = repo.getConfig(e, f);
    exigir(cfg.atualizadoEm, 'Salve primeiro a configuração da Jaade.');
    exigir(p.versao === versao, 'A agenda mudou. Atualize antes de repetir.');
    let pausa = p.pausada;
    if (geral) {
      pausa = acao === 'pausarAgenda';
      exigir(pausa !== p.pausada, 'Agenda já está nesse estado.');
      for (const t of p.itens) ajustar(cfg, t.id, dados, pausa, agora);
    } else {
      const item = p.itens.find(t => t.id === id);
      exigir(acao === 'criar' ? p.disponiveis.some(t => t.id === id) : item, 'Processo indisponível ou já configurado.', 400);
      if (acao === 'executar') exigir(item.podeExecutar, 'Processo bloqueado ou em andamento.');
      else {
        if (acao === 'reiniciar') exigir(item.podeReiniciar, 'Não é possível reiniciar este contador agora.');
        ajustar(cfg, id, dados, pausa, agora);
      }
    }
    db.prepare('UPDATE jade_pa_config SET agenda_pausada=?, agenda_versao=agenda_versao+1 WHERE empresa_id=? AND fonte_id=?')
      .run(+pausa, e, f);
    return db.prepare(`INSERT INTO jaade_agenda_eventos(empresa_id,fonte_id,job,usuario,acao,em,minutos,resultado)
      VALUES(?,?,?,?,?,?,?,?)`).run(e,f,geral ? '*' : id,String(usuario),acao,iso(agora),
        ['criar','salvar'].includes(acao) ? dados.minutos : null, acao === 'executar' ? 'solicitado' : 'ok').lastInsertRowid;
  }).immediate();
  if (acao !== 'executar') return;
  try {
    if (id === PA) require('./jade-pa-service').executarAgora(e, f);
    else if (modo.servicoNoComando()) {
      jobs.criarPedido(id, aux().instanciaDe(e, f), { solicitadoPor: 'Jaade · ' + usuario });
    } else aux().executarManualNoSite(aux().tarefa(id), e, f);
  } catch (err) {
    db.prepare("UPDATE jaade_agenda_eventos SET resultado='recusado' WHERE id=?").run(evento);
    throw err;
  }
}

module.exports = { agenda, ler, iniciarAuxiliar, painel, historico, comando };
