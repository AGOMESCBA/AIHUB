'use strict';

// Primeiro Atendimento x abertura pela integração (isolamento da Jaade, 18/12/2026).
// Com a coleta e as aberturas fora do ciclo do PA, um chamado criado pelo e-mail
// ou pelo WhatsApp pode chegar a "Aguardar Retorno JAADE" antes de a abertura
// terminar (IDPROCESS, anexo e conferência na origem). O PA espera essa abertura
// concluir, sem liberar o chamado só pelo tempo decorrido e sem segurar os demais.
//
// Decisão da auditoria (Codex, 18/12/2026), só para aberturas da integração:
//   na hora a abertura pendente é reconciliada pelo job auxiliar em toda execução, sem espera (23/12) (softexpert-abertura-service.reconciliarPendentes);
//   30 min  pendência operacional sinalizada no lote do PA;
//   60 min  alerta para intervenção humana (tela Jobs e canal de alertas).
// Chamados abertos manualmente não têm registro em softexpert_aberturas e seguem o fluxo normal.

const { getDB } = require('../database');
const abertura = require('./softexpert-abertura-service');

const PENDENCIA_MS = 30 * 60000;
const ALERTA_MS = 60 * 60000;
const PREFIXO_ALERTA = 'jaade-abertura:';

function _jobsRepo() { return require('../../../../modules/jobs/repositorio'); }

function _nivel(idadeMs) {
  return idadeMs >= ALERTA_MS ? 'alerta' : idadeMs >= PENDENCIA_MS ? 'pendencia' : 'aguardando';
}

/** Chamado que a Jaade já registrou: não é criação recente da integração. */
function _conhecido(empresaId, fonteId, numero) {
  return !!getDB().prepare('SELECT 1 FROM jade_pa_execucoes WHERE empresa_id=? AND fonte_id=? AND numero_chamado=?')
    .get(Number(empresaId), fonteId, String(numero));
}

function _alertar(empresaId, fonteId, item) {
  const jobs = _jobsRepo();
  const chave = `${PREFIXO_ALERTA}${empresaId}:${fonteId}:${item.abertura}`;
  // Sem dados do cliente: só identificadores internos, estado e tempo.
  const texto = `⚠️ Jaade · abertura no SoftExpert pendente\nEmpresa ${empresaId} · fonte ${fonteId}: abertura ${item.abertura} (${item.canal})`
    + `${item.numero ? ` do chamado ${item.numero}` : ' sem número confirmado'} está em "${item.estado}" há ${item.minutos} min.`
    + ' O Primeiro Atendimento aguarda a conclusão. Confira e conclua a abertura.';
  if (!jobs.abrirAlerta(chave, texto)) return false;
  jobs.registrarEvento({ nivel: 'erro', tipo: 'jaade_abertura_pendente', jobId: 'ia-service.jade-pa', instancia: `${empresaId}:${fonteId}`, empresaId: Number(empresaId), texto });
  // Envio em segundo plano: nunca atrasa nem derruba o Primeiro Atendimento.
  Promise.resolve().then(() => require('../../../../modules/jobs/alerta').enviar(texto, { tipo: 'falha', referencia: chave }))
    .catch(err => console.error('[IA Service] Jaade PA: alerta da abertura pendente não enviado:', err.message));
  return true;
}

/** Fecha os alertas desta empresa/fonte cuja abertura deixou de estar pendente. */
function _fecharAlertas(empresaId, fonteId, idsPendentes) {
  const jobs = _jobsRepo();
  const prefixo = `${PREFIXO_ALERTA}${empresaId}:${fonteId}:`;
  const pendentes = new Set(idsPendentes.map(String));
  for (const a of jobs.listarAlertasAbertos()) {
    if (a.chave.startsWith(prefixo) && !pendentes.has(a.chave.slice(prefixo.length))) jobs.fecharAlerta(a.chave);
  }
}

/**
 * Decide quais elegíveis esperam a abertura. Devolve { adiados: Map número → item, itens }.
 * Síncrono e só local (auditoria PA1, 18/12/2026): usa o banco do IA Service e o que a
 * própria seleção de elegíveis trouxe da origem ({ numero, canal, referencia }).
 * Nenhuma consulta remota no caminho do Primeiro Atendimento; a correlação na origem
 * fica com a reconciliação dos jobs auxiliares.
 *  - abertura com número (protocolo confirmado): espera só o chamado desse número;
 *  - abertura sem número (incerta): liga-se ao chamado da mesma empresa/fonte (seleção e
 *    listagem já filtradas), do MESMO canal e com a mesma referência oficial (a última marca
 *    da descrição). Manual (canal vazio) nunca é ligado por texto copiado e nunca espera.
 *    Dois ou mais chamados do mesmo canal com a mesma referência: nenhum é escolhido, todos
 *    esperam (auditoria PA1-B). Sem a referência na seleção, só os chamados novos do mesmo
 *    canal (ou de canal não informado) esperam.
 */
function avaliar(empresaId, fonteId, elegiveis, deps = {}) {
  const {
    agora = Date.now(),
    listar = abertura.pendentes,
    // PA4-D: concluída sem prova válida (registro antigo, antes do auxiliar) segura o chamado.
    // Só os números da própria seleção, só banco local.
    semProva = (numeros) => abertura.concluidasSemProva(empresaId, fonteId, numeros),
    conhecido = (n) => _conhecido(empresaId, fonteId, n),
    alertar = _alertar,
    fecharAlertas = _fecharAlertas,
  } = deps;
  const selecao = elegiveis.map(e => typeof e === 'object' && e ? { numero: String(e.numero), canal: e.canal, referencia: e.referencia }
    : { numero: String(e), canal: undefined, referencia: undefined });
  const porNumero = new Map(selecao.map(e => [e.numero, e]));
  const adiados = new Map();
  const itens = [];
  const incertas = [];
  const lista = listar(empresaId, fonteId);
  const jaListadas = new Set(lista.map(a => a.id));
  for (const a of semProva(selecao.map(e => e.numero))) if (!jaListadas.has(a.id)) lista.push(a);
  for (const a of lista) {
    const idadeMs = Math.max(0, agora - Date.parse(a.criadoEm));
    let numero = a.protocolo ? String(a.protocolo) : null;
    let candidatos = [];
    if (!numero && a.referencia) {
      // Canal e referência oficial obrigatórios: a mesma referência em outro canal (inclusive
      // manual) é texto copiado, não esta abertura.
      candidatos = selecao.filter(e => e.canal && e.canal === a.canal && e.referencia === a.referencia);
      if (candidatos.length === 1) numero = candidatos[0].numero;
    }
    const item = { abertura: a.id, canal: a.canal, estado: a.estado, numero, minutos: Math.floor(idadeMs / 60000), nivel: _nivel(idadeMs),
      ...(a.semProva ? { motivo: 'conclusao_sem_prova' } : {}) };
    if (!numero) {
      item.correlacao = candidatos.length > 1 ? 'ambigua' : 'pendente';
      incertas.push(a);
      // Duplicidade no mesmo canal: nenhum é escolhido e todos esperam a reconciliação.
      for (const c of candidatos) adiados.set(c.numero, { ...item, numero: c.numero, motivo: 'referencia_ambigua' });
    }
    itens.push(item);
    if (numero && porNumero.has(numero)) adiados.set(numero, item);
    if (item.nivel === 'alerta') {
      try { alertar(empresaId, fonteId, item); } catch (err) { console.error('[IA Service] Jaade PA: alerta da abertura pendente falhou:', err.message); }
    }
  }
  try { fecharAlertas(empresaId, fonteId, lista.map(a => a.id)); } catch { /* alerta fecha na próxima leitura */ }
  if (incertas.length) {
    const canaisIncertos = new Set(incertas.map(a => a.canal));
    const refsIncertas = new Set(incertas.map(a => a.referencia).filter(Boolean));
    for (const e of selecao) {
      if (adiados.has(e.numero)) continue;
      if (e.canal === '') continue;                              // manual confirmado na origem
      if (e.canal !== undefined && !canaisIncertos.has(e.canal)) continue; // outro canal
      // Referência oficial lida e diferente de todas as incertas: é de outra abertura.
      // Igual a uma incerta sem canal confirmado: não liga, mas espera.
      if (e.referencia !== undefined && e.referencia !== null && !refsIncertas.has(e.referencia)) continue;
      if (e.referencia === null && e.canal !== undefined) continue; // canal da integração sem referência: não é criação desta integração
      if (conhecido(e.numero)) continue;                          // já registrado pela Jaade antes
      adiados.set(e.numero, { numero: e.numero, motivo: e.canal === undefined ? 'canal_nao_informado' : 'abertura_incerta_no_canal', nivel: 'aguardando' });
    }
  }
  return { adiados, itens };
}

module.exports = { avaliar, PENDENCIA_MS, ALERTA_MS, PREFIXO_ALERTA };
