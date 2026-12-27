// Aviso por WhatsApp ao fim de cada lote da Jaade no Primeiro Atendimento
// (pedido do usuário, 2026-11-20). Duas mensagens, cada uma para os grupos
// escolhidos na tela: os chamados que ficaram SEM PA (alguém precisa agir) e
// os que tiveram PA PELA JADE. O que a triagem atendeu antes da Jaade não entra.
//
// Regra (resultado no SoftExpert, não a intenção da Jaade):
//   - retorno não gravado na grade → falha (inclui texto vencido > 4h);
//   - retorno gravado, mas a devolução ao cliente não chegou ao Retorno do
//     Usuário → falha (o chamado ficou parado no meio do caminho);
//   - retorno gravado (segue no PA) ou gravado e devolvido → sucesso;
//   - triagem assumiu antes da devolução → sucesso (o PA foi da Jaade).
// Modo Simulação envia igual, marcado "🧪 SIMULAÇÃO": a regra é só não integrar
// com o SoftExpert (pedido do usuário, 2026-11-20, para testar o WhatsApp).
//
// Envio pelo IA Command (mesma rota server-to-server do login externo): o
// cadastro de grupos, os números autorizados e o canal da empresa ficam lá.
// Ou, escolhido na tela (2026-11-30), pelo IA Talk: a cada pessoa das listas
// da própria Jaade, sem passar pelo IA Command; a auditoria guarda quem
// recebeu (telefone mascarado) e o id da mensagem para conferir a entrega.
const repo = require('../repositories/jade-pa-repository');
const iatalk = require('./iatalk-envio-service');
const chamadoRepo = require('../repositories/chamado-repository');
const clienteRepo = require('../repositories/cliente-repository');
const chaves = require('../../../IAHUB/backend/central-apis/chaves');
const iaCommand = require('../../../../packages/ia-command-cliente');

const MAX_LINHAS = 50;
const TIMEOUT_MS = 120 * 1000;

function _base() {
  return process.env.IA_COMMAND_INTERNAL_URL || 'http://127.0.0.1:' + (process.env.PORT || 3000);
}

// Mesma ordem que o IA Command confere (servico-externo-routes.segredoAutorizado).
function _segredo() {
  return String(process.env.IAC_WHATSAPP_SERVICO_EXTERNO_SECRET || process.env.SVC_WHATSAPP_OTP_SECRET || '').trim();
}

function _iaCommand(caminho, { corpo = null, timeoutMs = TIMEOUT_MS, empresaId = corpo?.empresaId } = {}) {
  return chaves.usar({ rotina: 'svc-jaade-avisos', empresaId, api: chaves.apiDoCaminho(caminho) }, {
    novo: () => iaCommand.chamar(caminho, { corpo, timeoutMs }),
    antigo: () => _iaCommandAntigo(caminho, corpo, timeoutMs),
  });
}

async function _iaCommandAntigo(caminho, corpo, timeoutMs) {
  const segredo = _segredo();
  if (!segredo) throw new Error('Envio de WhatsApp não configurado (segredo do serviço externo ausente).');
  const r = await fetch(`${_base()}${caminho}`, {
    method: corpo ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'x-servico-externo-secret': segredo },
    body: corpo ? JSON.stringify(corpo) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(json.error || `IA Command respondeu HTTP ${r.status}.`);
  return json;
}

/** Grupos ativos da empresa no IA Command, para a tela escolher. */
function listarGrupos(empresaId) {
  return _iaCommand(`/api/ia-command/whatsapp/grupos-servico-externo?empresaId=${Number(empresaId)}`, { empresaId });
}

function _enviarParaGrupos(empresaId, grupoIds, texto, tipo, loteId, simulacao = false) {
  const referencia = [loteId ? `lote #${loteId}` : null, simulacao ? 'simulação' : null].filter(Boolean).join(' · ');
  return _iaCommand('/api/ia-command/whatsapp/enviar-grupo-servico-externo', {
    corpo: { empresaId: Number(empresaId), grupoIds, texto, finalidadeEnvio: `iaservice_jade_pa_${tipo}`, referencia },
  });
}

// Passo que não chega a enviar (Simulação, sem grupo) no histórico do canal
// WhatsApp da empresa (IA Command › WhatsApp Services). Nunca lança.
async function _registrarNoMonitor(empresaId, tipo, mensagem) {
  try {
    await _iaCommand('/api/ia-command/whatsapp/registrar-servico-externo', { corpo: { empresaId: Number(empresaId), tipo, mensagem } });
  } catch (err) {
    console.warn('[IA Service] Jaade PA: registro no monitor do WhatsApp falhou:', err.message);
  }
}

/** 'falha' | 'sucesso' | 'nenhum' (sem aviso) | null (ainda não terminou). */
function classificar(exec) {
  switch (exec.estado) {
    case 'devolvido': return 'sucesso';
    case 'publicado': return exec.alerta ? 'falha' : 'sucesso';
    case 'falha': return 'falha';
    case 'descartado': return exec.motivoCodigo === 'texto_vencido' ? 'falha' : 'nenhum';
    // Simulação só não integra com o SoftExpert: o aviso sai igual, marcado como teste.
    case 'simulado': return 'sucesso';
    default: return null;
  }
}

function _limitar(texto, max) {
  const t = String(texto || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/**
 * PA gravado na grade, mas o workflow da Jaade (que manda o e-mail e move o
 * chamado) não foi aberto/executado: o retorno existe, mas o cliente não foi
 * acionado. Frases fixas combinadas com o usuário (2026-11-20); o detalhe
 * fica na auditoria.
 */
function _devolucaoNaoChegou(exec) {
  if (!exec.publicadoEm || !(exec.estado === 'falha' || (exec.estado === 'publicado' && exec.alerta))) return null;
  return exec.decisao === 'devolver' ? 'PA gravado, mas NÃO transferido p/ o cliente.' : 'PA gravado, mas e-mail NÃO enviado p/ o cliente.';
}

// Motivo curto do PA não respondido (é o que a triagem precisa para agir).
function _motivo(exec) {
  const devolucao = _devolucaoNaoChegou(exec);
  if (devolucao) return devolucao;
  if (exec.estado === 'descartado') return 'texto vencido (mais de 4h), não enviado';
  return _limitar(String(exec.ultimoErro || exec.motivo || 'falha sem detalhe').replace(/\s*Chamado deixado para a triagem\.?$/, ''), 140);
}

/**
 * Linha do chamado: "• #037118 · Protheus - Cliente Z". O resultado está no
 * cabeçalho da seção; só o PA não respondido leva o motivo no fim.
 */
function linhaDoChamado(empresaId, exec, tipo) {
  let produto = null;
  let cliente = null;
  try {
    const chamado = chamadoRepo.getChamadoPorNumero(empresaId, exec.numeroChamado, 'softexpert');
    produto = chamado?.produto || null;
    const c = chamado?.clienteId ? clienteRepo.getClientePorId(empresaId, chamado.clienteId) : null;
    cliente = c?.nomeFantasia || c?.nome || null;
  } catch (_) { /* a linha sai mesmo sem os dados do chamado */ }
  const base = `• #${exec.numeroChamado} · ${produto || 'Produto não informado'} - ${cliente || 'Cliente não identificado'}`;
  return tipo === 'falha' ? `${base} — ${_motivo(exec)}` : base;
}

// "Jaade" (J-2A-de, de J2A) é o nome da assistente, não erro de digitação.
function _secao(empresaId, tipo, execs) {
  const linhas = execs.slice(0, MAX_LINHAS).map(e => linhaDoChamado(empresaId, e, tipo));
  if (execs.length > MAX_LINHAS) linhas.push(`… e mais ${execs.length - MAX_LINHAS} chamado(s). Veja na tela da Jaade no PA.`);
  return [
    tipo === 'falha'
      ? `⚠️ Jaade IA - ${execs.length} Chamado(s) - PA Não Respondido`
      : `✅ Jaade IA - ${execs.length} Chamado(s) - PA Respondido`,
    ...linhas,
    ...(tipo === 'falha' ? ['Precisam de atendimento da triagem.'] : []),
  ].join('\n');
}

/**
 * Uma mensagem por seção (PA Não Respondido / PA Respondido), cada uma aos
 * grupos da sua coluna: falha de uma não trava nem repete a outra.
 */
function montarMensagem(empresaId, tipo, execs, { simulacao = false } = {}) {
  return [
    ...(simulacao ? ['🧪 SIMULAÇÃO'] : []),
    _secao(empresaId, tipo, execs),
    ...(simulacao ? ['', 'Simulação: nada foi gravado no SoftExpert.'] : []),
  ].join('\n');
}

function _registrar(exec, loteId, situacao, resumo, detalhes = null) {
  try {
    repo.registrarEvento(exec.id, exec.empresaId, { etapa: 'aviso', situacao, resumo, detalhes, loteId });
  } catch (err) {
    console.error('[IA Service] Jaade PA: registro do aviso falhou:', err.message);
  }
}

/**
 * Fim do lote: avisa os chamados que chegaram ao resultado final. Cada um é
 * avisado uma vez (reserva no banco); se a mensagem não chegou a ninguém, o
 * chamado volta para a próxima leitura tentar de novo. Nunca lança.
 */
// Pior situação entre as mensagens do lote (para destacar na tela).
const _PESO = { info: 0, ok: 1, aviso: 2, erro: 3 };

async function avisarLote(empresaId, fonteId, { loteId = null } = {}) {
  // `mensagens`: o que aconteceu com o WhatsApp nesta leitura, sempre dito na
  // tela (lote e última leitura), inclusive quando nada foi enviado e por quê.
  const resultado = { falha: 0, sucesso: 0, situacao: 'info', mensagens: [] };
  const anotar = (situacao, texto) => {
    resultado.mensagens.push(texto);
    if (_PESO[situacao] > _PESO[resultado.situacao]) resultado.situacao = situacao;
  };
  let cfg;
  let pendentes;
  try {
    cfg = repo.getConfig(empresaId, fonteId);
    pendentes = repo.listarParaAvisar(empresaId, fonteId);
  } catch (err) {
    console.error('[IA Service] Jaade PA: leitura dos avisos falhou:', err.message);
    anotar('erro', `WhatsApp: falha ao preparar o aviso (${err.message}).`);
    return resultado;
  }
  const viaTalk = cfg.canalAviso === 'iatalk';
  // Para quem vai cada seção: grupos do IA Command ou pessoas da lista da Jaade (IA Talk).
  const destinos = (tipo) => (viaTalk
    ? (tipo === 'falha' ? cfg.destinatariosAvisoFalha : tipo === 'sucesso' ? cfg.destinatariosAvisoSucesso : [])
    : (tipo === 'falha' ? cfg.gruposAvisoFalha : tipo === 'sucesso' ? cfg.gruposAvisoSucesso : []));
  const porTipo = { falha: [], sucesso: [] };
  const semGrupo = { falha: 0, sucesso: 0 };
  const semAviso = [];
  for (const exec of pendentes) {
    const tipo = classificar(exec);
    if (tipo === null) continue;
    const grupos = destinos(tipo);
    // Sem aviso (ou sem grupo escolhido): marca, para não sair depois quando alguém ligar o aviso.
    if (tipo === 'nenhum' || !grupos.length) {
      semAviso.push(exec.id);
      if (tipo !== 'nenhum') semGrupo[tipo]++;
    } else porTipo[tipo].push(exec);
  }
  if (semAviso.length) repo.reservarAviso(semAviso);

  // Simulação: mesmo aviso, marcado como teste (só não integra com o SoftExpert).
  const simulacao = cfg.modo !== 'publicar';
  const ref = loteId ? ` (lote #${loteId}${simulacao ? ' · simulação' : ''})` : (simulacao ? ' (simulação)' : '');
  for (const tipo of ['falha', 'sucesso']) {
    if (semGrupo[tipo]) {
      const nomeTipo = tipo === 'falha' ? 'PA não respondido' : 'PA respondido';
      anotar('aviso', `WhatsApp (${nomeTipo}): ${semGrupo[tipo]} chamado(s) sem aviso, ${viaTalk ? 'nenhuma pessoa cadastrada' : 'nenhum grupo escolhido'}.`);
      // Pelo IA Talk nada passa pelo IA Command, nem o registro no monitor dele.
      if (!viaTalk) await _registrarNoMonitor(empresaId, 'warning', `⚠️ Jaade IA${ref}: ${semGrupo[tipo]} chamado(s) com ${nomeTipo} sem aviso; nenhum grupo escolhido na tela da Jaade.`);
    }
  }
  if (!porTipo.falha.length && !porTipo.sucesso.length && !semGrupo.falha && !semGrupo.sucesso) {
    anotar('info', 'WhatsApp: nenhum chamado concluído para avisar nesta leitura.');
  }

  // Uma mensagem por seção, aos grupos da sua coluna; cada uma tenta de novo sozinha.
  for (const tipo of ['falha', 'sucesso']) {
    const reservados = new Set(repo.reservarAviso(porTipo[tipo].map(e => e.id)));
    const execs = porTipo[tipo].filter(e => reservados.has(e.id));
    if (!execs.length) continue;
    const grupos = destinos(tipo);
    const nome = `${tipo === 'falha' ? 'PA não respondido' : 'PA respondido'}${simulacao ? ', simulação' : ''}`;
    let envio = null;
    let erro = null;
    try {
      const texto = montarMensagem(empresaId, tipo, execs, { simulacao });
      envio = viaTalk
        // Chave por lote, seção e número: a mesma leitura repetida não duplica no IA Talk.
        ? await iatalk.enviarParaPessoas(empresaId, grupos, texto, { chaveBase: `jaadepa-${empresaId}-${loteId || Date.now()}-${tipo}` })
        : await _enviarParaGrupos(empresaId, grupos, texto, tipo, loteId, simulacao);
    } catch (err) {
      erro = err.message;
    }
    if (erro || (envio.total > 0 && envio.enviados === 0)) {
      // Ninguém recebeu: volta para a próxima leitura tentar de novo.
      repo.liberarAviso(execs.map(e => e.id));
      const motivo = erro || (envio.falhas || []).map(f => f.erro).filter(Boolean)[0] || 'nenhum número recebeu';
      console.warn(`[IA Service] Jaade PA: aviso de ${nome} não enviado (${motivo}); nova tentativa na próxima leitura.`);
      anotar('erro', `WhatsApp (${nome}): não enviado, ${motivo}. Nova tentativa na próxima leitura.`);
      // Registra só na primeira tentativa, para a auditoria não repetir a cada leitura.
      for (const exec of execs) {
        if (!repo.listarEventos(empresaId, exec.id).some(e => e.etapa === 'aviso')) {
          _registrar(exec, loteId, 'erro', `Aviso por WhatsApp (${nome}) não enviado: ${motivo}. Nova tentativa a cada leitura.`, { tipo: nome, canalAviso: viaTalk ? 'IA Talk' : 'IA Command' });
        }
      }
      continue;
    }
    resultado[tipo] = execs.length;
    const situacao = envio.total === 0 || envio.falhas?.length ? 'aviso' : 'ok';
    const resumo = envio.total === 0
      ? `Aviso por WhatsApp (${nome}) não enviado: os grupos escolhidos não têm números com acesso à empresa.`
      : `Aviso por WhatsApp (${nome}) enviado${viaTalk ? ' pelo IA Talk' : ''} a ${envio.enviados} de ${envio.total} ${viaTalk ? 'pessoa(s)' : 'número(s)'}.`;
    const detalhes = { tipo: nome, canalAviso: viaTalk ? 'IA Talk' : 'IA Command', enviados: envio.enviados, total: envio.total, ...(envio.falhas?.length ? { falhas: envio.falhas.map(f => `${f.nome || 'sem nome'}: ${f.erro}`).join('; ') } : {}) };
    // Quem recebeu: pelo IA Talk, cada pessoa (telefone mascarado) e o id para conferir a entrega;
    // pelo IA Command, os ids dos grupos (a tela mostra o nome; os números ficam lá).
    if (viaTalk) {
      detalhes.destinatarios = envio.destinatarios.map(d => ({ nome: d.nome, telefone: iatalk.mascarar(d.telefone), mensagemId: d.mensagemId, estado: d.estado, ...(d.erro ? { erro: d.erro } : {}) }));
    } else {
      detalhes.gruposIds = grupos.map(String);
    }
    for (const exec of execs) _registrar(exec, loteId, situacao, resumo, detalhes);
    anotar(situacao, envio.total === 0
      ? `WhatsApp (${nome}): não enviado, os grupos não têm números com acesso à empresa.`
      : `WhatsApp (${nome}): ${execs.length} chamado(s) avisado(s), entregue a ${envio.enviados} de ${envio.total} número(s).`);
  }
  return resultado;
}

// Mesmo envio a grupos do IA Command, para outros avisos da Jaade (radar-aviso-service.js).
function enviarParaGruposIaCommand(empresaId, grupoIds, texto, { finalidade, referencia = '' }) {
  return _iaCommand('/api/ia-command/whatsapp/enviar-grupo-servico-externo', {
    corpo: { empresaId: Number(empresaId), grupoIds, texto, finalidadeEnvio: finalidade, referencia },
  });
}

/** Só leitura: canais do IA Command em que "suporte" leva à Jaade (configurado no IA Talk › Canais). */
function canaisSuporteTalk(empresaId) {
  return _iaCommand('/api/ia-command/whatsapp/talk/canais-suporte', { corpo: {}, timeoutMs: 5000, empresaId });
}

module.exports = { canaisSuporteTalk, avisarLote, listarGrupos, classificar, montarMensagem, linhaDoChamado, enviarParaGruposIaCommand };
