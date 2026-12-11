// Orquestra o turno de investigação técnica (Etapa 2): monta contexto
// (histórico + anexos do turno), chama o motor de IA, extrai o diagnóstico
// estruturado da resposta, persiste a mensagem do assistente.
//
// routes -> service (este arquivo) -> ai-provider-client / repositories.
// Nenhum SQL aqui — apenas orquestração.

const mensagemService = require('./atendimento-service');
const mensagemRepo = require('../repositories/mensagem-repository');
const anexoRepo = require('../repositories/anexo-repository');
const aiConfigService = require('./ai-config-service');
const aiProviderClient = require('./ai-provider-client');
const promptBuilder = require('./prompt-builder');
const versaoFonteService = require('./versao-fonte-service');
const alteracaoAncorada = require('./alteracao-ancorada-service');
const verificacaoConsistencia = require('./verificacao-consistencia-fonte-service');
const evidenciaFonte = require('./evidencia-comportamento-fonte-service');
const { validarFluxoFonte } = require('./validacao-fluxo-fonte-service');
const respostaOperacionalService = require('./resposta-operacional-service');
const { construirRespostaBloqueada } = require('./resposta-validacao-fonte-service');
const chamadoRepo = require('../repositories/chamado-repository');
const baseConhecimentoAvaliacao = require('./base-conhecimento-avaliacao-service');
const baseConhecimentoHibrida = require('./base-conhecimento-hibrida-service');
const observabilidade = require('../../../../modules/observabilidade-event-loop');
const baseConhecimentoEconomia = require('./base-conhecimento-economia-service');
const anexosSoftExpertService = require('./anexos-softexpert-service');
const technicalResearchService = require('./technical-research-service');
const contextEngine = require('./context-engine');
const qualityGateService = require('./quality-gate-service');
const execucaoRepo = require('../repositories/investigacao-execucao-repository');
const tokenBudget = require('./token-budget-service');
const pdfVisualService = require('./pdf-visual-service');
const investigacaoDossieService = require('./investigacao-dossie-service');
const investigacaoDossieAtualizador = require('./investigacao-dossie-atualizador-service');
const dossieContextService = require('./dossie-context-service');
const { redigirValor } = require('./redaction-service');
const pendenciaExternaGate = require('./pendencia-externa-gate');
const progressoTurno = require('./progresso-turno-service');
const limpezaTecnicaService = require('./limpeza-tecnica-service');
const situacaoOrigemService = require('./situacao-origem-service');
const planoRespostaRastreavel = require('./plano-resposta-rastreavel-service');

const MAX_TENTATIVAS_TIMEOUT = 2;
// Substitui, no historico enviado a IA, a resposta bloqueada para revisao.
const RESPOSTA_NAO_ENTREGUE_NO_HISTORICO = '[Neste ponto a IA nao entregou parecer tecnico ao analista; nao ha conclusao a herdar desta mensagem. Siga com as evidencias do chamado e a solicitacao atual.]';

// Atualizações de dossiê em andamento, por atendimento. Atualizações seguidas
// do mesmo atendimento rodam em fila (uma depois da outra), e o turno seguinte
// com investigação espera a pendente antes de ler o dossiê, para usar a
// memória já atualizada. Em memória: um reinício perde só a atualização em
// curso (a conversa continua íntegra no histórico).
const _dossiePendente = new Map();
const _esperaMaximaDossieMs = () => Number(process.env.SVC_ESPERA_DOSSIE_PENDENTE_MS) || 60000;

function _atualizarDossieEmSegundoPlano(empresaId, atendimentoId, executar) {
  const chave = `${empresaId}:${atendimentoId}`;
  const anterior = _dossiePendente.get(chave) || Promise.resolve();
  const promessa = anterior.then(executar, executar).catch(err => {
    console.error('[IA Service] Falha na atualização do dossiê em segundo plano:', err?.message);
  });
  _dossiePendente.set(chave, promessa);
  promessa.finally(() => { if (_dossiePendente.get(chave) === promessa) _dossiePendente.delete(chave); });
  return promessa;
}

// true quando não havia pendência ou ela terminou; false se o tempo esgotou
// (o turno segue com o dossiê como estiver, como numa falha de atualização).
async function aguardarDossiePendente(empresaId, atendimentoId, limiteMs = _esperaMaximaDossieMs()) {
  const pendente = _dossiePendente.get(`${empresaId}:${atendimentoId}`);
  if (!pendente) return true;
  let temporizador;
  const esgotou = new Promise(resolve => { temporizador = setTimeout(() => resolve(false), limiteMs); });
  try {
    return await Promise.race([pendente.then(() => true), esgotou]);
  } finally {
    clearTimeout(temporizador);
  }
}

function _garantirDossieSeguro(empresaId, atendimentoId, mensagemUsuario) {
  try {
    investigacaoDossieService.obterOuCriarDossie(empresaId, atendimentoId, {
      atualizadoPorMensagemId: mensagemUsuario?.id ?? null,
    });
  } catch (err) {
    console.error('[IA Service] Falha ao inicializar dossie tecnico do atendimento:', err.message);
  }
}

/**
 * Extrai as seções estruturadas (Diagnóstico/Causa provável/Evidências/...)
 * do texto de resposta da IA, para exibição amigável no frontend e para
 * gravar em `mensagens.diagnostico_json`. A IA é instruída a usar esses
 * títulos exatos em markdown (**Seção**) — parsing tolerante: se a IA não
 * seguir o formato à risca, o texto completo ainda fica preservado em
 * `mensagem.conteudo`, então nada se perde mesmo se o parsing falhar.
 */
function _extrairSecoes(texto) {
  const SECOES = ['Diagnóstico', 'Causa provável', 'Evidências', 'Correção proposta', 'Fonte corrigido', 'Alterações realizadas', 'Validação'];
  const resultado = {};
  const regexSecoes = new RegExp(`\\*\\*(${SECOES.join('|')})\\*\\*`, 'g');
  const marcadores = [...texto.matchAll(regexSecoes)];

  for (let i = 0; i < marcadores.length; i++) {
    const nome = marcadores[i][1];
    const inicio = marcadores[i].index + marcadores[i][0].length;
    const fim = i + 1 < marcadores.length ? marcadores[i + 1].index : texto.length;
    resultado[nome] = texto.slice(inicio, fim).trim().replace(/^[\s:]+/, '');
  }

  return Object.keys(resultado).length > 0 ? resultado : null;
}

function _extrairNivelConfianca(texto) {
  const termos = ['causa confirmada', 'forte evidência', 'hipótese provável', 'evidência insuficiente'];
  const encontrado = termos.find(t => texto.toLowerCase().includes(t));
  return encontrado || null;
}

function _extrairFonteCorrigido(secoes) {
  if (!secoes?.['Fonte corrigido']) return null;
  const blocoCodigo = secoes['Fonte corrigido'].match(/```[^\r\n`]*\r?\n([\s\S]*?)```/);
  return blocoCodigo ? blocoCodigo[1] : null;
}

const AVISO_CORRECAO_SEM_ARQUIVO = 'Foi apresentada uma proposta de correção, mas não foi possível gerar um arquivo corrigido com segurança. O código original permanece intacto.';

/**
 * Proposta de código corrigido fora do formato ancorado: há fonte de código
 * no atendimento, a resposta traz um bloco de código que NÃO é cópia literal
 * de nenhum fonte anexado (código novo ou modificado) e o texto fala em
 * correção. Citar o código original para explicá-lo não dispara o aviso.
 */
function _propoeCodigoSemAncoras(empresaId, atendimentoId, textoResposta) {
  const texto = String(textoResposta || '');
  const blocos = [...texto.matchAll(/```[^\r\n`]*\r?\n([\s\S]*?)```/g)].map(m => m[1].replace(/\r\n/g, '\n').trim()).filter(Boolean);
  if (!blocos.length) return false;
  const fontes = anexoRepo.listarAnexos(empresaId, atendimentoId).filter(a => a.eCodigo)
    .map(a => String(a.conteudoExtraido || '').replace(/\r\n/g, '\n'));
  if (!fontes.length) return false;
  const codigoNovo = blocos.some(b => !fontes.some(f => f.includes(b)));
  const prosa = texto.replace(/```[\s\S]*?```/g, ' ');
  const falaEmCorrecao = /\b(corre[cç][aã]o|corrigid[oa]s?|corrigir|corrija|alterad[oa]s?|ajustad[oa]s?)\b/i.test(prosa)
    && !/\bn[aã]o\s+(?:[eé]|h[aá])\s+(?:necess[aá]ri[oa]\s+)?(?:nenhuma\s+)?(?:corre[cç][aã]o|altera[cç][aã]o)/i.test(prosa);
  return codigoNovo && falaEmCorrecao;
}

/**
 * Gera versões corrigidas a partir das alterações ancoradas da resposta.
 * Só versiona fonte que a IA recebeu INTEGRALMENTE neste turno, cujo
 * conteúdo analisado é idêntico ao arquivo em disco, e cujas alterações
 * foram todas aplicadas sem ambiguidade. Na dúvida, avisa e não gera.
 */
const AVISO_GERACAO_DESATIVADA = 'A geração do arquivo corrigido está temporariamente indisponível. A proposta não está aprovada para aplicação; o código original permanece intacto.';

// Geração de arquivo corrigido desativada por padrão (publicação controlada,
// 2026-10-18): só o servidor a habilita, com SVC_ALLOW_FONTE_CORRIGIDO=1.
// Desativada, nada é lido, verificado ou versionado; o mecanismo de
// alterações ancoradas fica preservado para reativação.
function geracaoFonteCorrigidoHabilitada() {
  return process.env.SVC_ALLOW_FONTE_CORRIGIDO === '1';
}

function _fontesIntegraisDoContexto(empresaId, atendimentoId, manifesto) {
  const integrais = new Set((manifesto?.selecionados || []).filter(s => s.tipo === 'anexo' && s.status === 'ANALISADA' && (s.cobertura?.percentualIncluido ?? 100) >= 100).map(s => String(s.id)));
  return anexoRepo.listarAnexos(empresaId, atendimentoId).filter(a => a.eCodigo && integrais.has(String(a.id)))
    .map(a => ({ arquivo: a.nomeOriginal, textoOriginal: a.conteudoExtraido }));
}

async function _gerarFontesCorrigidos(empresaId, atendimentoId, opcoes) {
  if (!geracaoFonteCorrigidoHabilitada()) {
    const { alteracoes, erros } = alteracaoAncorada.extrairAlteracoes(opcoes.textoResposta);
    const propoe = alteracoes.length || erros.length || opcoes.fonteCorrigidoTexto
      || _propoeCodigoSemAncoras(empresaId, atendimentoId, opcoes.textoResposta);
    return { fontes: [], avisos: propoe ? [AVISO_GERACAO_DESATIVADA] : [], avaliacoes: propoe ? [{ arquivo: null, estado: 'inconclusivo', codigo: 'GERACAO_DESATIVADA', disponibilizacao: false }] : [] };
  }
  const resultado = await _gerarFontesCorrigidosDetalhado(empresaId, atendimentoId, opcoes);
  if (resultado.avisos.length && !resultado.avaliacoes.length) resultado.avaliacoes.push({ arquivo: null, estado: 'falha_tecnica', codigo: 'ALVO_OU_CONTEXTO_INDISPONIVEL', disponibilizacao: false, motivos: resultado.avisos });
  // Nenhum arquivo gerado para uma proposta de correção: o analista vê
  // primeiro o aviso padrão e, em seguida, os motivos específicos.
  if (!resultado.fontes.length && resultado.avisos.length && resultado.avisos[0] !== AVISO_CORRECAO_SEM_ARQUIVO) {
    resultado.avisos.unshift(AVISO_CORRECAO_SEM_ARQUIVO);
  }
  return resultado;
}

async function _gerarFontesCorrigidosDetalhado(empresaId, atendimentoId, { mensagemId, textoResposta, fonteCorrigidoTexto, manifesto, respostaTruncada, explicacaoGeral, aprovadaQualityGate = false, pedido = '' }) {
  const fs = require('fs');
  const armazenamento = require('./armazenamento-anexos');
  const fontes = [];
  const avisos = [];
  const avaliacoes = [];
  const registrar = (arquivo, estado, codigo, motivos = []) => {
    const decisao = { arquivo, estado, codigo, disponibilizacao: false, etapas: { diagnostico: aprovadaQualityGate ? 'aprovado' : 'reprovado', ancoras: 'nao_avaliadas', estrutura: 'nao_avaliada', fluxo: 'nao_avaliado', causal: 'nao_avaliada' }, motivos };
    avaliacoes.push(decisao); return decisao;
  };
  const { alteracoes, erros } = alteracaoAncorada.extrairAlteracoes(textoResposta);
  if (!alteracoes.length && !erros.length) {
    if (fonteCorrigidoTexto || _propoeCodigoSemAncoras(empresaId, atendimentoId, textoResposta)) avisos.push(AVISO_CORRECAO_SEM_ARQUIVO);
    return { fontes, avisos, avaliacoes };
  }
  // Correção reprovada pelo Quality Gate (inclusive por falta de orientação
  // de validação) não vira arquivo baixável nem orientação aplicável.
  if (!aprovadaQualityGate) {
    registrar(null, 'reprovado', 'DIAGNOSTICO_REPROVADO');
    avisos.push('A resposta técnica não foi aprovada pelo Quality Gate; a versão corrigida não foi gerada.');
    return { fontes, avisos, avaliacoes };
  }
  if (respostaTruncada) {
    registrar(null, 'falha_tecnica', 'RESPOSTA_TRUNCADA');
    avisos.push('A resposta da IA foi truncada; nenhuma versão corrigida foi gerada.');
    return { fontes, avisos, avaliacoes };
  }
  // Bloco malformado sem arquivo pode pertencer a qualquer fonte.
  if (erros.some(e => !e.arquivo)) {
    registrar(null, 'falha_tecnica', 'BLOCO_MALFORMADO');
    avisos.push('Há bloco de alteração malformado sem identificação do arquivo; nenhuma versão corrigida foi gerada.');
    return { fontes, avisos, avaliacoes };
  }
  const bloqueados = new Set(erros.map(e => e.arquivo.toLowerCase()));
  for (const nome of bloqueados) {
    registrar(nome, 'falha_tecnica', 'BLOCO_MALFORMADO');
    avisos.push(`Bloco de alteração malformado para ${nome}; a versão corrigida desse arquivo não foi gerada.`);
  }

  const codigos = anexoRepo.listarAnexos(empresaId, atendimentoId).filter(a => a.eCodigo);
  const integrais = new Set((manifesto?.selecionados || [])
    .filter(s => s.tipo === 'anexo' && s.status === 'ANALISADA' && (s.cobertura?.percentualIncluido ?? 100) >= 100)
    .map(s => String(s.id)));
  const nomeBase = nome => String(nome || '').split(/[\\/]/).pop().trim().toLowerCase();

  const grupos = new Map();
  for (const alt of alteracoes) {
    let alvo = null;
    if (!alt.arquivo) {
      const possiveis = codigos.filter(a => integrais.has(String(a.id)));
      if (possiveis.length !== 1) {
        registrar(null, 'falha_tecnica', 'ALVO_AMBIGUO_OU_AUSENTE');
        avisos.push('Uma alteração não identifica o arquivo-alvo e há mais de um fonte possível (ou nenhum); nenhuma versão corrigida foi gerada.');
        return { fontes: [], avisos, avaliacoes };
      }
      alvo = possiveis[0];
    } else {
      const mesmoNome = codigos.filter(a => nomeBase(a.nomeOriginal) === nomeBase(alt.arquivo));
      // Reenvio com o mesmo nome: vale o que entrou integralmente no contexto.
      const candidatos = mesmoNome.length > 1 ? mesmoNome.filter(a => integrais.has(String(a.id))) : mesmoNome;
      if (!mesmoNome.length) {
        registrar(alt.arquivo, 'falha_tecnica', 'ARQUIVO_ALVO_AUSENTE');
        avisos.push(`O arquivo ${alt.arquivo} indicado na alteração não está entre os fontes do atendimento; nenhuma versão corrigida foi gerada.`);
        return { fontes: [], avisos, avaliacoes };
      }
      if (candidatos.length !== 1) {
        registrar(alt.arquivo, 'falha_tecnica', 'ARQUIVO_ALVO_AMBIGUO');
        avisos.push(`Há mais de um anexo chamado ${alt.arquivo}; o arquivo-alvo não é inequívoco e a versão corrigida não foi gerada.`);
        continue;
      }
      alvo = candidatos[0];
    }
    if (bloqueados.has(nomeBase(alvo.nomeOriginal))) continue;
    if (!grupos.has(alvo.id)) grupos.set(alvo.id, { anexo: alvo, alteracoes: [] });
    grupos.get(alvo.id).alteracoes.push(alt);
  }

  for (const { anexo, alteracoes: doArquivo } of grupos.values()) {
    const decisao = registrar(anexo.nomeOriginal, 'inconclusivo', 'VALIDACAO_PENDENTE');
    if (!integrais.has(String(anexo.id))) {
      decisao.codigo = 'FONTE_NAO_INTEGRAL';
      avisos.push(`O fonte ${anexo.nomeOriginal} não foi analisado integralmente pela IA (análise parcial ou fora do contexto); a versão corrigida não foi gerada.`);
      continue;
    }
    let buffer;
    try {
      buffer = fs.readFileSync(armazenamento.resolverCaminhoSeguro(anexo.caminhoRelativo));
    } catch (_) {
      decisao.estado = 'falha_tecnica'; decisao.codigo = 'ORIGINAL_INDISPONIVEL';
      avisos.push(`O arquivo original ${anexo.nomeOriginal} não está disponível em disco; a versão corrigida não foi gerada.`);
      continue;
    }
    const encoding = anexo.encodingDetectado === 'latin1' ? 'latin1' : 'utf-8';
    if (buffer.toString(encoding === 'latin1' ? 'latin1' : 'utf8') !== anexo.conteudoExtraido) {
      decisao.estado = 'falha_tecnica'; decisao.codigo = 'ORIGINAL_DIVERGENTE';
      avisos.push(`O conteúdo analisado de ${anexo.nomeOriginal} difere do arquivo em disco; a versão corrigida não foi gerada.`);
      continue;
    }
    const provaLocal = evidenciaFonte.avaliarEvidencias({ arquivo: anexo.nomeOriginal, textoOriginal: anexo.conteudoExtraido, diagnostico: textoResposta, pedido, alteracoes: doArquivo });
    if (provaLocal?.status === 'contradicao') {
      decisao.estado = 'reprovado'; decisao.codigo = 'SOURCE_BEHAVIOR_CONTRADICTION'; decisao.etapas.causal = 'reprovada'; decisao.motivos = [provaLocal.demonstracao];
      avisos.push(`SOURCE_BEHAVIOR_CONTRADICTION: ${provaLocal.motivo} ${provaLocal.demonstracao} A proposta contradiz o fonte original; nenhuma versão foi gerada.`);
      continue;
    }
    const aplicado = alteracaoAncorada.aplicarAlteracoes({ buffer, encoding, alteracoes: doArquivo, arquivo: anexo.nomeOriginal });
    if (!aplicado.ok) {
      const estruturais = new Set(['ESTRUTURA_ADVPL_INVALIDA', 'DECLARACAO_REMOVIDA', 'RESTAURACAO_CONTEXTO_REMOVIDA', 'ROTINAS_ALTERADAS']);
      const estruturaInvalida = aplicado.falhas.some(f => estruturais.has(f.codigo));
      decisao.estado = estruturaInvalida ? 'reprovado' : 'falha_tecnica';
      decisao.codigo = aplicado.falhas[0].codigo; decisao.motivos = aplicado.falhas.map(f => f.detalhe);
      decisao.etapas[estruturaInvalida ? 'estrutura' : 'ancoras'] = estruturaInvalida ? 'reprovada' : 'falha_tecnica';
      if (estruturaInvalida) decisao.etapas.ancoras = 'aprovadas';
      avisos.push(`As alterações para ${anexo.nomeOriginal} não puderam ser aplicadas com segurança (${aplicado.falhas.map(f => `${f.codigo}: ${f.detalhe}`).join('; ')}); nenhuma versão foi gerada.`);
      continue;
    }
    decisao.etapas.ancoras = 'aprovadas';
    decisao.etapas.estrutura = aplicado.avisosValidacao.length ? 'inconclusiva' : 'aprovada';
    if (aplicado.avisosValidacao.length) {
      decisao.codigo = 'ESTRUTURA_NAO_COMPROVADA'; decisao.motivos = aplicado.avisosValidacao;
      avisos.push(`Inconclusivo: estrutura de ${anexo.nomeOriginal} não comprovada (${aplicado.avisosValidacao.join('; ')}); nenhum arquivo foi gerado.`);
      continue;
    }
    let fluxo;
    try { fluxo = redigirValor(validarFluxoFonte({ arquivo: anexo.nomeOriginal, original: anexo.conteudoExtraido, corrigido: aplicado.texto })); }
    catch (_) {
      decisao.estado = 'falha_tecnica'; decisao.codigo = 'ANALISE_FLUXO_FALHOU'; decisao.etapas.fluxo = 'falha_tecnica';
      avisos.push(`Falha técnica ao analisar o fluxo de ${anexo.nomeOriginal}; nenhum arquivo foi gerado.`);
      continue;
    }
    decisao.etapas.fluxo = fluxo;
    if (fluxo.estado !== 'aprovado') {
      decisao.estado = fluxo.estado; decisao.codigo = fluxo.codigo; decisao.motivos = fluxo.motivos;
      avisos.push(`${fluxo.estado === 'reprovado' ? 'Reprovado' : 'Inconclusivo'}: ${fluxo.codigo} em ${anexo.nomeOriginal}: ${fluxo.motivos.join('; ')}. Nenhum arquivo corrigido foi gerado.`);
      continue;
    }
    // Contradição evidente entre o diagnóstico e o próprio fonte (com trecho
    // do original como prova) impede o arquivo; o texto segue para o analista.
    const consistencia = provaLocal || await verificacaoConsistencia.verificar({
      empresaId, pedido, diagnostico: textoResposta, arquivo: anexo.nomeOriginal, alteracoes: doArquivo, textoOriginal: anexo.conteudoExtraido,
    });
    if (consistencia.status === 'contradicao') {
      decisao.estado = 'reprovado'; decisao.codigo = 'CONTRADICAO_CAUSAL'; decisao.etapas.causal = 'reprovada'; decisao.motivos = [consistencia.motivo];
      avisos.push(`A correção proposta para ${anexo.nomeOriginal} contradiz o fonte original (${consistencia.motivo}; ${consistencia.demonstracao}; trecho do original: "${consistencia.evidencia}"). O arquivo corrigido não foi gerado; revise o diagnóstico antes de alterar o código.`);
      continue;
    }
    decisao.etapas.causal = consistencia.status === 'consistente' ? 'consistente' : consistencia.status;
    if (consistencia.status !== 'consistente') {
      decisao.estado = consistencia.status === 'indisponivel' ? 'falha_tecnica' : 'inconclusivo';
      decisao.codigo = consistencia.codigo || 'CAUSALIDADE_NAO_COMPROVADA';
      decisao.motivos = [consistencia.motivo || 'O verificador não comprovou a consistência causal.'];
      avisos.push(`${decisao.estado === 'falha_tecnica' ? 'Falha técnica' : 'Inconclusivo'}: ${decisao.codigo} em ${anexo.nomeOriginal}. Consistência causal não comprovada; nenhum arquivo foi gerado.`);
      continue;
    }
    const rastreio = [
      `Alterações ancoradas aplicadas sobre o original (${encoding}, quebras ${aplicado.quebraDeLinha}); demais linhas preservadas byte a byte:`,
      ...aplicado.aplicadas.map(a => `- Alteração ${a.alteracao}, linha ${a.linha}: ${a.justificativa || 'sem justificativa informada'}`),
      ...aplicado.avisosValidacao,
      `Validação de fluxo: ${fluxo.codigo}. ${fluxo.motivos.join('; ')}`,
      ...(consistencia.origem === 'evidencia_local' ? [`Evidência local: ${consistencia.motivo} ${consistencia.demonstracao}`] : []),
      `Verificação de consistência com o fonte: ${{ consistente: 'sem contradição detectada', inconclusiva: 'inconclusiva (contradição não demonstrada)', indisponivel: 'indisponível' }[consistencia.status]}. Correção proposta para validação; compilação e execução não garantidas.`,
    ].join('\n');
    try {
      const versao = versaoFonteService.criarVersaoCorrigida(empresaId, {
        anexoOriginalId: anexo.id,
        atendimentoId,
        mensagemOrigemId: mensagemId,
        conteudoBuffer: aplicado.buffer,
        explicacaoAlteracao: explicacaoGeral ? `${explicacaoGeral}\n\n${rastreio}` : rastreio,
        usuarioId: null,
      });
      decisao.estado = 'aprovado'; decisao.codigo = 'APROVADO_PARA_PROPOSTA'; decisao.disponibilizacao = true;
      fontes.push({ versao, original: anexo, status: 'Correção proposta — aguardando validação', aprovacao: decisao, alteracoes: aplicado.aplicadas });
    } catch (err) {
      decisao.estado = 'falha_tecnica'; decisao.codigo = 'VERSIONAMENTO_FALHOU'; decisao.motivos = [err.message];
      avisos.push(`A versão corrigida de ${anexo.nomeOriginal} não foi gerada: ${err.message}`);
    }
  }
  return { fontes, avisos, avaliacoes };
}

function _adicionarInstrucaoObservacaoVisual(userPrompt, contexto) {
  if (String(userPrompt || '').includes('<<<OBSERVACOES_VISUAIS_AUDITORIA>>>')) return userPrompt;
  const imagens = contexto?.manifesto?.selecionados?.filter(e => e.tipo === 'imagem' && e.imagemEnviada) || [];
  if (!imagens.length) return userPrompt;
  const mapa = imagens.map((img, idx) => `- imagem_${idx + 1}: anexoId=${img.id}; nome=${img.nome || img.id}`).join('\n');
  return [
    userPrompt,
    '',
    '## Observacoes visuais para auditoria interna',
    'Como ha imagens/prints nesta chamada, antes da resposta ao analista inclua um bloco JSON delimitado exatamente por <<<OBSERVACOES_VISUAIS_AUDITORIA>>> e <<<FIM_OBSERVACOES_VISUAIS_AUDITORIA>>>.',
    'Esse bloco e apenas para auditoria e sera removido da resposta final. Nao use nele conclusoes causais; registre somente textos, campos, botoes, rotinas, mensagens ou valores que voce conseguiu observar visualmente.',
    'Formato obrigatorio:',
    '{"observacoesVisuais":[{"anexoId":"...","nome":"...","textosVisiveis":["..."],"campos":["..."],"valores":["..."],"observacao":"observacao curta sem conclusao causal","confiancaVisual":"alta|media|baixa"}]}',
    'Se nao conseguir ler um print, informe textosVisiveis vazio e confiancaVisual baixa.',
    // Repetida junto das imagens: no prompt de sistema o modelo a ignorava
    // quando havia prints (validacao real 2026-10-21, #036566 com gpt-4o).
    'Na resposta ao analista: o print mostra o que esta na tela, nao a causa. Nao organize a resposta descrevendo imagem por imagem. Tela vazia ou "sem registros" costuma vir de processo gerador nao executado ou executado para outro periodo/ano-base/filial/parametro: considere isso antes de concluir que um filtro oculta os dados. Cada proximo passo precisa apontar rotina, parametro, tabela, campo ou condicao concreta; nao use passos genericos como "colete logs" ou "verifique os dados".',
    'Imagens disponiveis:',
    mapa,
  ].join('\n');
}

// Remove, do texto exibido ao analista, um objeto JSON que contenha a chave
// informada (com ou sem cerca ```json), usando casamento de chaves — tolera o
// modelo omitir/errar os marcadores <<<...>>> do protocolo de auditoria.
function _removerBlocoJsonComChave(texto, chave) {
  const original = String(texto || '');
  const i = original.indexOf(`"${chave}"`);
  if (i < 0) return { texto: original, bloco: null };
  const ini = original.lastIndexOf('{', i);
  if (ini < 0) return { texto: original, bloco: null };
  let profundidade = 0;
  let emString = false;
  let escape = false;
  let fim = -1;
  for (let k = ini; k < original.length; k++) {
    const ch = original[k];
    if (emString) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') emString = false;
      continue;
    }
    if (ch === '"') emString = true;
    else if (ch === '{') profundidade += 1;
    else if (ch === '}') {
      profundidade -= 1;
      if (profundidade === 0) { fim = k; break; }
    }
  }
  if (fim < 0) return { texto: original, bloco: null };
  const cercaAbertura = original.slice(0, ini).match(/```(?:json)?\s*$/i);
  const cercaFechamento = original.slice(fim + 1).match(/^\s*```/);
  const de = ini - (cercaAbertura ? cercaAbertura[0].length : 0);
  const ate = fim + 1 + (cercaFechamento ? cercaFechamento[0].length : 0);
  return { texto: `${original.slice(0, de)}${original.slice(ate)}`, bloco: original.slice(ini, fim + 1) };
}

// Nenhum token do protocolo interno pode chegar ao analista.
function _limparMarcadoresProtocolo(texto) {
  return String(texto || '')
    .replace(/<{0,3}\s*\/?\s*(?:FIM_)?OBSERVACOES_VISUAIS_AUDITORIA\s*>{0,3}/gi, '')
    .replace(/\n{3,}/g, '\n\n');
}

function _extrairObservacoesVisuaisDaResposta(texto, contexto) {
  const original = String(texto || '');
  const regex = /<<<OBSERVACOES_VISUAIS_AUDITORIA>>>\s*([\s\S]*?)\s*<<<FIM_OBSERVACOES_VISUAIS_AUDITORIA>>>/i;
  const match = original.match(regex);
  let textoLimpo;
  let bruto = null;
  if (match) {
    textoLimpo = original.replace(regex, '');
    bruto = match[1].trim();
  } else {
    const sem = _removerBlocoJsonComChave(original, 'observacoesVisuais');
    textoLimpo = sem.texto;
    bruto = sem.bloco;
  }
  textoLimpo = _limparMarcadoresProtocolo(textoLimpo).trim();
  if (!bruto) return { textoLimpo, observacoesVisuais: [] };
  let parsed = null;
  try {
    const json = bruto.match(/\{[\s\S]*\}/)?.[0] || bruto;
    parsed = JSON.parse(json);
  } catch (_) {
    return { textoLimpo, observacoesVisuais: [] };
  }
  const observacoes = Array.isArray(parsed) ? parsed : parsed?.observacoesVisuais;
  const imagens = contexto?.manifesto?.selecionados?.filter(e => e.tipo === 'imagem' && e.imagemEnviada) || [];
  const porId = new Map(imagens.map(i => [String(i.id), i]));
  const porNome = new Map(imagens.map(i => [String(i.nome || '').toLowerCase(), i]));
  const normalizadas = (Array.isArray(observacoes) ? observacoes : []).slice(0, 12).map((o, idx) => {
    const id = String(o?.anexoId || o?.id || '').trim();
    const nome = String(o?.nome || '').trim();
    const ref = porId.get(id) || porNome.get(nome.toLowerCase()) || imagens[idx] || null;
    return {
      anexoId: ref?.id || id || null,
      nome: ref?.nome || nome || null,
      textosVisiveis: Array.isArray(o?.textosVisiveis) ? o.textosVisiveis.map(x => String(x).slice(0, 180)).filter(Boolean).slice(0, 20) : [],
      campos: Array.isArray(o?.campos) ? o.campos.map(x => String(x).slice(0, 120)).filter(Boolean).slice(0, 20) : [],
      valores: Array.isArray(o?.valores) ? o.valores.map(x => String(x).slice(0, 80)).filter(Boolean).slice(0, 20) : [],
      observacao: String(o?.observacao || '').slice(0, 500),
      confiancaVisual: ['alta', 'media', 'baixa'].includes(String(o?.confiancaVisual || '').toLowerCase())
        ? String(o.confiancaVisual).toLowerCase()
        : 'baixa',
      origem: 'provider_multimodal_mesma_chamada',
    };
  }).filter(o => o.anexoId || o.nome || o.textosVisiveis.length || o.campos.length || o.valores.length);
  return { textoLimpo, observacoesVisuais: normalizadas };
}

function _aplicarObservacoesVisuais(resultado, contexto) {
  const extraido = _extrairObservacoesVisuaisDaResposta(resultado?.texto, contexto);
  if (extraido.observacoesVisuais.length) {
    contexto.manifesto.observacoesVisuais = extraido.observacoesVisuais;
    contexto.manifesto.observacoesVisuaisOrigem = 'provider_multimodal_mesma_chamada';
    contexto.manifesto.planoRespostaRastreavel = planoRespostaRastreavel.reconciliarObservacoesVisuais(
      contexto.manifesto.planoRespostaRastreavel,
      extraido.observacoesVisuais,
    );
  }
  return {
    ...resultado,
    texto: extraido.textoLimpo,
  };
}

// Rascunho mostrado no chat enquanto a IA escreve (streaming, 2026-11-04).
// Nunca exibe o bloco interno de observações visuais, nem pela metade, e passa
// pela mesma limpeza da resposta final. Na dúvida mostra menos: o texto
// gravado substitui o rascunho ao fim do turno.
function _textoRascunhoParaChat(texto) {
  let s = String(texto || '');
  const ini = s.search(/<<<\s*OBSERVACOES_VISUAIS_AUDITORIA/i);
  if (ini >= 0) {
    const fim = s.slice(ini).match(/<<<\s*FIM_OBSERVACOES_VISUAIS_AUDITORIA\s*>>>/i);
    s = fim ? s.slice(0, ini) + s.slice(ini + fim.index + fim[0].length) : s.slice(0, ini);
  }
  const chave = s.indexOf('"observacoesVisuais"');
  if (chave >= 0) {
    const sem = _removerBlocoJsonComChave(s, 'observacoesVisuais');
    if (sem.bloco) s = sem.texto;
    else {
      const abre = s.lastIndexOf('{', chave);
      s = s.slice(0, abre >= 0 ? abre : chave).replace(/```(?:json)?\s*$/i, '');
    }
  }
  // Começo de bloco interno ainda sem a chave (ex.: "<<<OBS", "{", "```json").
  if (/^\s*(?:```|[{<])/.test(s)) return '';
  s = s.replace(/<{1,3}[A-Z_]*$/i, '');
  return _limparBastidoresRetryTexto(_limparMarcadoresProtocolo(s));
}

function _limparBastidoresRetryTexto(texto) {
  let s = String(texto || '');
  s = s.replace(/^\s*#{1,4}\s*reescrita[^\r\n]*(?:\r?\n)+/i, '');
  s = s.replace(/^\s*reescrita\s*[-:][^\r\n]*(?:\r?\n)+/i, '');
  s = s.replace(/^\s*(?:entendi|claro|ok)[^\r\n]{0,500}\b(?:reescrev\w*|quality\s+gate|retry|tentativa\s+corretiva|resposta\s+anterior)[^\r\n]*(?:\r?\n)+\s*(?:[-â€”]{3,}\s*(?:\r?\n)+)?/i, '');
  s = s.replace(/^\s*(?:vou\s+)?reescrev\w+\s+(?:a\s+)?(?:resposta|analise|anÃ¡lise)[^\r\n]*(?:\r?\n)+\s*(?:[-â€”]{3,}\s*(?:\r?\n)+)?/i, '');
  s = s.replace(/^\s*(?:entendi|claro|ok)[\s\S]{0,180}\b(?:vou\s+)?reescrev\w*[\s\S]{0,120}(?:\r?\n){2,}/i, '');
  s = s.replace(/^\s*[-—]{3,}\s*(?:\r?\n)+/, '');
  s = s.replace(/^\s*(?:entendi|claro|ok)\s*[—,-]\s*(?:vou\s+)?(?:direto|focar|focando)[^\r\n]*(?:sem\s+template|sem\s+laudo|sem\s+repetir)[^\r\n]*(?:\r?\n){2,}/i, '');
  s = s.replace(/\b(?:vou\s+)?reescrev\w+\s+(?:a\s+)?(?:resposta|analise|análise)[^.\n]*\.?\s*/gi, '');
  s = s.replace(/^\s*#{1,4}\s+/gm, '');
  return s.trim();
}

function _adicionarLimitePesquisaSemPaginaLida(texto, pesquisa) {
  const s = String(texto || '').trim();
  const paginas = Array.isArray(pesquisa?.paginasLidas) ? pesquisa.paginasLidas : [];
  const temConteudo = paginas.some(p => p.status === 'lida' || p.status === 'reutilizada');
  if (pesquisa?.modo !== 'web' || temConteudo || !paginas.length) return s;
  const declaraLimite = /\b(pesquisa|documenta[cÃ§][aÃ£]o|fonte oficial|pagina|p[aÃ¡]gina)\b[\s\S]{0,140}\b(nao foi possivel|nao consegui|nao acessivel|nao acessada|nao lida|nenhuma pagina foi lida|sem conteudo|sem pagina lida|nao retornou conteudo|links sem leitura|limitacao)\b/i.test(s)
    || /\b(nao foi possivel|nao consegui|nao acessivel|nao acessada|nao lida|nenhuma pagina foi lida|sem conteudo|sem pagina lida|nao retornou conteudo|links sem leitura|limitacao)\b[\s\S]{0,140}\b(pesquisa|documenta[cÃ§][aÃ£]o|fonte oficial|pagina|p[aÃ¡]gina)\b/i.test(s);
  if (declaraLimite) return s;
  return `${s}\n\nA pesquisa externa retornou links, mas nenhuma pagina foi lida com conteudo tecnico utilizavel nesta execucao; por isso, a orientacao acima usa as evidencias internas do chamado e nao documentacao externa como confirmacao.`;
}

// Fontes da pesquisa externa entram na resposta Técnica pelo código, não pela
// memória do modelo: título, link e o que aconteceu com cada uma (achado real,
// chamado #036765: a pesquisa abriu o artigo oficial da TOTVS, mas a resposta
// não citou o link). A Objetiva herda o bloco, e o validador de preservação
// exige que os links continuem lá.
function _anexarFontesConsultadas(texto, pesquisa) {
  const s = String(texto || '').trim();
  const itens = _linhasFontesConsultadas(pesquisa?.paginasLidas);
  if (!itens.length) return s;
  return `${s}\n\nFontes consultadas na pesquisa:\n${itens.join('\n')}`;
}

// Registro real da última pesquisa externa do atendimento, montado pelo código
// para a pergunta curta. Sem ele a IA negou uma pesquisa que aconteceu (achado
// real, #036727: a pesquisa leu 2 páginas, a análise foi bloqueada pelo Quality
// Gate e a pergunta curta respondeu "não consultei fontes externas").
function _resumoUltimaPesquisa(empresaId, atendimentoId) {
  let execucao;
  try { execucao = execucaoRepo.listarPorAtendimento(empresaId, atendimentoId, { limite: 5 })[0]; } catch (_) { return ''; }
  if (!execucao) return 'Nenhuma análise anterior registrada neste atendimento, portanto nenhuma pesquisa externa foi feita.';
  const p = execucao.pesquisa || {};
  const itens = _linhasFontesConsultadas(p.paginasLidas);
  if (p.modo === 'web' && itens.length) return `Pesquisa externa na última análise: executada. Fontes abertas:\n${itens.join('\n')}`;
  if (p.modo === 'web') return 'Pesquisa externa na última análise: executada, mas nenhuma página foi aberta.';
  if (p.decisaoPendenciaExterna?.liberada === false) return 'Pesquisa externa na última análise: não executada, porque o chamado aguarda retorno externo (cliente, fornecedor ou distribuidor). Nenhuma fonte externa foi aberta.';
  return 'Pesquisa externa na última análise: não executada. Nenhuma fonte externa foi aberta.';
}

function _linhasFontesConsultadas(paginasLidas) {
  const paginas = Array.isArray(paginasLidas) ? paginasLidas : [];
  const vistos = new Set();
  const itens = [];
  for (const p of paginas) {
    const url = String(p?.url || '').trim();
    if (!/^https?:\/\//i.test(url) || /\/\/(?:www\.)?google\.[a-z.]+\/search/i.test(url) || vistos.has(url)) continue;
    vistos.add(url);
    const situacao = p.status === 'lida' ? 'conteúdo lido'
      : p.status === 'reutilizada' ? 'conteúdo lido em pesquisa anterior'
      : `conteúdo não recuperado${p.erro ? ` (${String(p.erro).replace(/\s+/g, ' ').slice(0, 80)})` : ''}`;
    const titulo = String(p.titulo || p.dominio || 'Fonte').replace(/\s+/g, ' ').trim().slice(0, 160);
    itens.push(`- ${titulo} — ${url} — ${situacao}`);
    if (itens.length >= 8) break;
  }
  return itens;
}

function _prepararTextoResposta(texto, pesquisa) {
  return _adicionarLimitePesquisaSemPaginaLida(_limparBastidoresRetryTexto(texto), pesquisa);
}

// Compatibilidade com verificações e registros antigos de retry. O fluxo
// atual não reescreve respostas por decisão do Quality Gate.
// Se a resposta do retry for uma recusa do provider ("Desculpe, nao posso
// ajudar"), vazia ou muito mais curta que a anterior, ela e descartada e a
// resposta anterior e mantida (com seus alertas registrados).
function _retryDegradouResposta(textoRetry, textoAnterior) {
  const novo = String(textoRetry || '').trim();
  const anterior = String(textoAnterior || '').trim();
  if (!novo) return 'vazia';
  const norm = novo.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (novo.length < 240 && /^(desculpe|sinto muito|lamento|nao posso|nao consigo ajudar|i(?:'m| am) sorry|sorry|i can(?:not|'t))/.test(norm)) return 'recusa_do_provider';
  if (anterior.length >= 300 && novo.length < anterior.length * 0.3) return 'muito_mais_curta';
  return null;
}

// O Quality Gate nunca substitui a analise da IA (decisao do usuario,
// 2026-10-23, caso #036537: artigo da Central TOTVS lido pela propria pesquisa
// vetou a resposta inteira — "o gate nao pode travar a mensagem"). Falha
// encontrada na geração original vira observacao ao analista no fim da resposta e
// status de alerta. Revisao necessaria fica so para resposta cortada.
function _statusFinalQualityGate(qualityGate) {
  return qualityGate?.aprovado ? 'concluido' : 'concluido_com_alerta_quality_gate';
}

function _statusFinalExecucao({ qualityGate, retryDeQualityGate, respostaTruncada = false } = {}) {
  if (respostaTruncada) return 'revisao_necessaria_quality_gate';
  return _statusFinalQualityGate(qualityGate, retryDeQualityGate);
}

function _marcarRespostaTruncadaNoGate(qualityGate) {
  const gate = qualityGate || { aprovado: true, falhas: [], decisoes: {} };
  const falhas = gate.falhas || [];
  if (!falhas.some(f => f.codigo === 'TRUNCATED_RESPONSE_INCOMPLETE')) {
    falhas.push({
      codigo: 'TRUNCATED_RESPONSE_INCOMPLETE',
      severidade: 'alta',
      detalhe: 'provider informou que a resposta foi cortada por limite de tokens/tamanho',
      acaoCorretiva: 'gerar_resposta_completa_ou_reduzir_escopo_sem_apresentar_parcial_como_concluida',
      decisionKind: 'bloqueio_objetivo',
      categoriaDecisao: 'bloqueio_objetivo',
    });
  }
  gate.falhas = falhas;
  gate.aprovado = false;
  gate.aprovadoSemRessalvas = false;
  gate.decisoes = {
    ...(gate.decisoes || {}),
    bloqueiosObjetivos: Math.max(1, gate.decisoes?.bloqueiosObjetivos || 0),
  };
  return gate;
}

function _removerIdsInternosTexto(texto) {
  return String(texto || '')
    .replace(/\baud[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D-](?:msg|an|at|ch)[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D-][a-z0-9_\u2010-\u2015\u2212\uFE58\uFE63\uFF0D-]+\b/gi, '[ID_INTERNO_REMOVIDO]')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[UUID_INTERNO_REMOVIDO]');
}

// Evidência visual que só entrou pela regra "evidência primeiro" (imagem antiga do
// chamado, Word com prints, PDF visual implícito) não pode derrubar um turno que antes
// funcionava: se não carregar, sai do envio visual (o PDF segue como texto), fica no
// manifesto e é avisada no andamento e na resposta. Evidência do turno, citada ou
// forçada continua interrompendo (decisão de 2026-10: nunca análise capenga em silêncio).
function _falhaVisualComplementar(contexto, anexo, erro) {
  if (!anexo?.id || !(contexto?.visuaisComplementaresIds || []).includes(anexo.id)) return false;
  const nome = anexo.nomeOriginal || anexo.id;
  if (contexto.manifesto) {
    (contexto.manifesto.omitidos ||= []).push({ tipo: 'anexo', id: anexo.id, nome, status: 'DISPONIVEL_NAO_ENVIADA', motivo: `nao foi possivel carregar como imagem: ${erro}` });
  }
  (contexto.falhasVisuaisComplementares ||= []).push(nome);
  return true;
}

// Oscilação de disco/rede ou do navegador que converte o PDF não é erro definitivo
// (pedido do usuário, 2026-11-18): cada arquivo tem 3 tentativas, com pausa curta,
// antes de ser dado como não lido.
const TENTATIVAS_LEITURA_VISUAL = 3;
const PAUSAS_LEITURA_VISUAL_MS = [500, 1500];
async function _comTentativas(ler) {
  let ultimoErro;
  for (let tentativa = 1; tentativa <= TENTATIVAS_LEITURA_VISUAL; tentativa++) {
    try {
      return await ler();
    } catch (err) {
      ultimoErro = err;
      if (tentativa < TENTATIVAS_LEITURA_VISUAL) await new Promise(r => setTimeout(r, PAUSAS_LEITURA_VISUAL_MS[tentativa - 1] || 1500));
    }
  }
  throw new Error(`${ultimoErro?.message || 'falha desconhecida'} (após ${TENTATIVAS_LEITURA_VISUAL} tentativas)`);
}

async function _carregarPayloadVisual(contexto) {
  const fs = require('fs');
  const path = require('path');
  const armazenamento = require('./armazenamento-anexos');
  const imagens = [];
  const falhasImagem = [];
  const falhasPdfVisual = [];

  for (const anexo of contexto.imagensSelecionadas || []) {
    try {
      const buffer = await _comTentativas(() => {
        const lido = fs.readFileSync(path.join(armazenamento.ANEXOS_DIR, anexo.caminhoRelativo));
        if (!lido.length || (anexo.tamanho && lido.length !== anexo.tamanho)) {
          throw new Error(`Arquivo lido com tamanho inconsistente (esperado ${anexo.tamanho ?? '?'} bytes, lido ${lido.length} bytes).`);
        }
        return lido;
      });
      imagens.push({ mimeType: anexo.mimeType, base64: buffer.toString('base64'), origem: 'imagem', anexoId: anexo.id });
    } catch (err) {
      console.error('[IA Service] Falha ao ler anexo de imagem para análise:', anexo.id, anexo.nomeOriginal, err.message);
      if (!_falhaVisualComplementar(contexto, anexo, err.message)) falhasImagem.push(anexo.nomeOriginal || anexo.id);
    }
  }

  for (const item of contexto.pdfsVisuaisSelecionados || []) {
    const anexo = item.anexo;
    try {
      const raster = await _comTentativas(async () => {
        const buffer = fs.readFileSync(path.join(armazenamento.ANEXOS_DIR, anexo.caminhoRelativo));
        const r = await pdfVisualService.imagensDoDocumentoVisual(buffer, anexo, item.paginas || [1]);
        if (r.erro) throw new Error(r.erro);
        return r;
      });
      for (const img of raster.imagens) {
        imagens.push({ mimeType: img.mimeType, base64: img.base64, origem: 'pdf', anexoId: anexo.id, pagina: img.pagina });
      }
    } catch (err) {
      console.error('[IA Service] Falha ao converter documento para análise visual:', anexo.id, anexo.nomeOriginal, err.message);
      if (!_falhaVisualComplementar(contexto, anexo, err.message)) falhasPdfVisual.push({ nome: anexo.nomeOriginal || anexo.id, erro: err.message });
    }
  }

  if (falhasPdfVisual.length > 0) {
    contexto.manifesto.pdfVisualFalhas = falhasPdfVisual.map(f => ({ nome: f.nome, erro: f.erro }));
  }

  return { imagens, falhasImagem, falhasPdfVisual };
}

async function _registrarErroVisual({ empresaId, atendimentoId, mensagemUsuario, contexto, pesquisaTecnica, userPrompt, falhasImagem, falhasPdfVisual }) {
  const falhas = [
    ...falhasImagem.map(nome => ({ codigo: 'IMAGEM_NAO_CARREGADA', severidade: 'alta', detalhe: nome })),
    ...falhasPdfVisual.map(f => ({ codigo: 'PDF_VISUAL_NAO_RASTERIZADO', severidade: 'alta', detalhe: f.erro ? `${f.nome} — ${f.erro}` : f.nome, erro: f.erro })),
  ];
  const nomes = [...falhasImagem, ...falhasPdfVisual.map(f => (f.erro ? `${f.nome}: ${f.erro}` : f.nome))].join(', ');
  const mensagemErro = `NÃ£o foi possÃ­vel carregar ${falhas.length} evidÃªncia(s) visual(is) para anÃ¡lise (${nomes}) â€” a investigaÃ§Ã£o foi interrompida para nÃ£o gerar um diagnÃ³stico sem considerar essas evidÃªncias. Tente novamente; se persistir, reenvie o(s) arquivo(s).`;
  // erroInfraestrutura: true evita que o Context Engine trate esta mensagem como
  // tentativa de diagnostico ao montar o historico do proximo turno.
  const msgErro = mensagemRepo.salvarMensagem(empresaId, atendimentoId, { papel: 'assistant', conteudo: mensagemErro, usuarioId: null, diagnostico: { erroInfraestrutura: true } });
  try {
    execucaoRepo.salvarExecucao(empresaId, {
      atendimentoId,
      mensagemId: msgErro.id,
      mensagemUsuarioId: mensagemUsuario?.id ?? null,
      status: 'erro_imagem',
      manifesto: contexto.manifesto,
      contexto: contexto.contextoResumo,
      pesquisa: pesquisaTecnica,
      qualityGate: {
        aprovado: false,
        deveRetry: false,
        falhas,
      },
      tokensEstimadosPrompt: contexto.contextoResumo.tokensEstimadosPrompt,
      promptChars: userPrompt.length,
    });
  } catch (auditErr) {
    console.error('[IA Service] Falha ao registrar auditoria de erro de imagem da investigaÃ§Ã£o:', auditErr.message);
  }
  return msgErro;
}

// Reaproveita imagens/PDFs ja carregados (e rasterizados) no turno quando o
// contexto reconstruido seleciona o mesmo subconjunto, evitando reler disco e
// reabrir o Chrome a cada candidato. Se faltar qualquer item, carrega tudo.
async function _carregarPayloadVisualReaproveitando(contexto, carregadas = []) {
  const reaproveitadas = [];
  let completo = true;
  for (const anexo of contexto.imagensSelecionadas || []) {
    const achada = carregadas.find(i => i.origem === 'imagem' && i.anexoId === anexo.id);
    if (!achada) { completo = false; break; }
    reaproveitadas.push(achada);
  }
  if (completo) {
    for (const item of contexto.pdfsVisuaisSelecionados || []) {
      const paginas = item.paginas || [1];
      const achadas = carregadas.filter(i => i.origem === 'pdf' && i.anexoId === item.anexo.id && paginas.includes(i.pagina));
      if (achadas.length !== paginas.length) { completo = false; break; }
      reaproveitadas.push(...achadas);
    }
  }
  if (completo) return { imagens: reaproveitadas, falhasImagem: [], falhasPdfVisual: [] };
  return _carregarPayloadVisual(contexto);
}

function _entradaDisponivelDoModelo(modelo, systemPrompt = promptBuilder.SYSTEM_PROMPT) {
  return tokenBudget.criarOrcamento({ modelo, systemPrompt }).entradaDisponivel;
}

// Registro por tentativa (vai para tentativas_json da execucao): qual
// provider/modelo, qual orcamento e quais evidencias entraram ou ficaram de fora.
function _registroPreparo(ctx, candidato, reconstruido, qtdImagens) {
  const orc = ctx.manifesto?.orcamento || {};
  return {
    reconstruido,
    orcamento: {
      provider: candidato.provider,
      modelo: candidato.model,
      janela: orc.janela ?? null,
      respostaReservada: orc.respostaReservada ?? null,
      margem: orc.margem ?? null,
      entradaDisponivel: orc.entradaDisponivel ?? null,
      origem: orc.origemReferencia ?? null,
    },
    imagensEnviadas: qtdImagens,
    evidenciasIncluidas: (ctx.manifesto?.selecionados || []).map(s => ({ tipo: s.tipo, id: s.id, statusEnvio: s.statusEnvio || null })),
    evidenciasOmitidas: (ctx.manifesto?.omitidos || []).map(o => ({ tipo: o.tipo, id: o.id, motivo: o.motivo || o.status || null })),
  };
}

/**
 * Preparo do prompt POR CANDIDATO (opcao B, 2026-10). O contexto inicial e
 * dimensionado para o primeiro candidato elegivel da ordem cadastrada. Quando
 * o fallback chega a um modelo com orcamento diferente (janela maior OU
 * menor), o contexto e reconstruido para o orcamento desse modelo, em vez de
 * reenviar um prompt dimensionado para outro. Nenhum candidato e pulado por
 * preferencia nem por janela; a ordem cadastrada e preservada.
 *
 * Retorna { preparar, usadoPor }: `preparar` e o callback do chamarIA;
 * `usadoPor(resultado)` devolve o contexto/prompt/imagens da tentativa
 * vencedora (ou null) para persistencia e Quality Gate.
 */
function _conversaParaCandidato(contexto, prompt) {
  if (!Array.isArray(contexto?.conversa) || !String(prompt).startsWith(contexto.userPrompt)) return undefined;
  const conversa = contexto.conversa.map(m => ({ ...m }));
  const complemento = String(prompt).slice(contexto.userPrompt.length);
  if (complemento.trim()) conversa[conversa.length - 1].content += complemento;
  return conversa;
}

function _criarPreparadorPorCandidato({ contexto, userPromptAtual, imagensAtuais, candidatoAtual, paramsContexto, evidenciaForcadaIds = [], decorar }) {
  const base = { contexto, userPrompt: userPromptAtual, imagens: [...imagensAtuais] };
  const usados = new Map();
  const reconstruidos = new Map();
  const entradaBase = candidatoAtual ? _entradaDisponivelDoModelo(candidatoAtual.model, paramsContexto.systemPrompt) : null;

  async function preparar({ provider, model, suportaImagem }) {
    const chave = `${provider}|${model}`;
    const mesmoOrcamento = entradaBase !== null
      && _entradaDisponivelDoModelo(model, paramsContexto.systemPrompt) === entradaBase
      && (suportaImagem || base.imagens.length === 0);
    if (mesmoOrcamento) {
      usados.set(chave, base);
      return { conversa: _conversaParaCandidato(base.contexto, base.userPrompt), registro: _registroPreparo(base.contexto, { provider, model }, false, base.imagens.length) };
    }
    const chaveCache = `${chave}|${suportaImagem ? 'v' : 'n'}`;
    let pronto = reconstruidos.get(chaveCache);
    if (!pronto) {
      const novo = contextEngine.montarContextoInvestigacao({
        ...paramsContexto,
        evidenciaForcadaIds,
        candidatoOrcamento: { provider, model },
        permitirImagens: !!suportaImagem,
      });
      const payload = await _carregarPayloadVisualReaproveitando(novo, base.imagens);
      if (payload.falhasImagem.length > 0 || payload.falhasPdfVisual.length > 0) {
        const nomes = [...payload.falhasImagem, ...payload.falhasPdfVisual.map(f => f.nome)].join(', ');
        throw new Error(`evidencia(s) visual(is) nao carregada(s): ${nomes}`);
      }
      pronto = { contexto: novo, userPrompt: decorar(novo, novo.userPrompt), imagens: payload.imagens };
      reconstruidos.set(chaveCache, pronto);
    }
    usados.set(chave, pronto);
    return {
      userPrompt: pronto.userPrompt,
      conversa: _conversaParaCandidato(pronto.contexto, pronto.userPrompt),
      imagens: pronto.imagens,
      registro: _registroPreparo(pronto.contexto, { provider, model }, true, pronto.imagens.length),
    };
  }

  function usadoPor(resultado) {
    return usados.get(`${resultado?.provider}|${resultado?.model}`) || null;
  }

  return { preparar, usadoPor };
}

// Conversa no chat (2026-11-02): o classificador só decide se o turno precisa
// da investigação completa ou é conversa sobre o que já foi dito; a conversa é
// uma só, com o histórico nativo, sem instrução fixa por categoria. Substitui o
// fluxo de 4 categorias (reformulacao/pergunta_processo/fora_de_escopo), que em
// testes reais respondia "Não tenho como consultar isso aqui" a "ok, obrigado"
// e reabria a investigação para "de onde você tirou essa informação?".
// Lições de produção preservadas: "o texto acima" é a última resposta da IA e
// pedido sobre ele nunca é recusado (2026-10-26); pergunta de processo não
// reabre o diagnóstico (2026-10); regra de negócio é sempre investigação.
const SYSTEM_PROMPT_CLASSIFICACAO_CONVERSA = `Você classifica a mensagem atual de um analista de suporte técnico dentro do chat de um chamado, depois de respostas da IA sobre esse chamado. Responda APENAS com um JSON: {"tipo": "conversa" | "investigacao"}.

"O texto acima", "isso", "sua resposta", "o retorno", "o que você disse" referem-se à ÚLTIMA RESPOSTA DA IA neste chamado. Quando vier o final dessa resposta, use-o para entender a mensagem.

"conversa": a mensagem é sobre a própria conversa ou o atendimento e não traz fato técnico novo nem pede análise técnica nova. Exemplos: agradecimento ou confirmação ("ok, obrigado", "beleza", "tá", "combinado"); pedido para transformar a resposta anterior ("favor resumir o texto acima", "só resuma o seu retorno técnico para eu fazer o retorno no SoftExpert", "explica melhor", "não entendi o passo 2", "coloca em tópicos", "escreve um texto para eu mandar ao cliente"); aceitar uma oferta da IA de preparar ou transformar um texto ("sim, monta a mensagem"); pergunta sobre a IA, a resposta ou as fontes dela ("de onde você tirou isso?", "qual a fonte?", "você consegue ver vídeo?", "se eu te enviar o fonte, você consegue corrigir?"); pergunta sobre o processo ("o que você precisa de mim?", "e agora?", "precisa abrir chamado na TOTVS?"); assunto alheio ao chamado ("me conta uma piada").

"investigacao": a mensagem traz informação técnica nova (erro, log, resultado de teste, comportamento observado, retorno do cliente, material que o analista tem ou não tem); RESPONDE a uma pergunta que a IA fez ao analista sobre o caso, mesmo que seja só "sim", "não" ou um dado curto; pergunta sobre regra de negócio ou comportamento esperado do sistema ("esse campo deveria somar ou subtrair?", "qual a regra para X?"); ou pede para investigar, pesquisar, analisar ou corrigir algo.

Na dúvida, responda "investigacao" (nunca deixe de investigar uma evidência técnica real por classificar errado).`;

// Final da última resposta da IA: é onde fica a pergunta ao analista (sem ele,
// "sim" ou "só na filial 02" pareceriam confirmação e a resposta à pergunta da
// IA seria ignorada).
const TRECHO_FINAL_RESPOSTA_IA = 600;

function _ultimaRespostaDaIA(historico) {
  const lista = Array.isArray(historico) ? historico : [];
  for (let i = lista.length - 1; i >= 0; i--) {
    const m = lista[i];
    if (m?.papel === 'assistant' && String(m.conteudo || '').trim()) return m;
  }
  return null;
}

/**
 * Classifica a mensagem ATUAL do analista antes de montar o prompt completo
 * de investigação, numa chamada curta e barata, isolada do contexto técnico
 * (no prompt principal, pedir para "responder a pergunta pontual primeiro" não
 * bastou: o modelo seguiu reabrindo o diagnóstico — achado real 2026-10).
 *
 * Falha aberta: qualquer erro (provider fora, JSON inválido) devolve
 * 'investigacao', o fluxo completo.
 */
async function _classificarTurnoConversa(texto, { keys, cfg, ultimaRespostaIA = '' }) {
  if (!texto || texto.length > 400) return 'investigacao';
  const finalDaIA = String(ultimaRespostaIA || '').trim().slice(-TRECHO_FINAL_RESPOSTA_IA);
  const entrada = finalDaIA
    ? `## Final da última resposta da IA\n${redigirValor(finalDaIA)}\n\n## Mensagem atual do analista\n${redigirValor(texto)}`
    : redigirValor(texto);
  try {
    const resultado = await aiProviderClient.chamarIA(
      keys, cfg, SYSTEM_PROMPT_CLASSIFICACAO_CONVERSA, entrada, [],
      { maxTokens: 30, timeoutMs: 12000, json: true, maxProviderRounds: 1 },
    );
    const parsed = JSON.parse(resultado.texto.match(/\{[\s\S]*\}/)?.[0] || '{}');
    return parsed.tipo === 'conversa' ? 'conversa' : 'investigacao';
  } catch (err) {
    console.error('[IA Service] Classificação do turno falhou, seguindo como investigação:', err.message);
    return 'investigacao';
  }
}

// Sinal da própria IA de que a mensagem precisa da investigação completa
// (classificador errou para "conversa"): o turno segue o fluxo completo.
const SINAL_INVESTIGAR = '[[INVESTIGAR]]';

const INSTRUCAO_CONVERSA = `Responda à última mensagem do analista continuando a conversa acima, de forma natural e proporcional ao que ele escreveu.
- Agradecimento ou confirmação: uma frase cordial, sem repetir o diagnóstico.
- Pedido para resumir, simplificar, explicar ou reescrever a sua resposta anterior (o "texto acima"), inclusive para o cliente ou o SoftExpert: use somente o conteúdo dela, mantenha todas as orientações e verificações e preserve exatamente nomes de rotinas, campos, parâmetros, tabelas, empresas e códigos. O texto está no histórico: nunca diga que não consegue fazê-lo.
- Aceite de uma oferta sua (por exemplo, montar a mensagem para o cliente): faça o que ofereceu, com base no histórico.
- Pergunta sobre você, suas fontes ou a origem de uma informação: responda só o que foi perguntado, em poucas frases, citando o link ou a origem quando existir no histórico, sem propor novos passos. Pergunta sobre o próximo passo: responda direto, com base no histórico, sem repetir pedidos já feitos. Sobre pesquisa externa e fontes, use somente o "Registro da pesquisa externa": não diga que pesquisou se ele não mostrar pesquisa e não negue fontes que aparecem nele. Link citado pelo analista não é pesquisa feita por você. Se a informação não estiver no histórico, diga isso; nunca invente justificativa sobre o seu comportamento.
- Assunto sem relação com o chamado: até 2 frases, sem dados em tempo real que você não tem e sem reabrir o chamado.
Não faça nova análise técnica nem acrescente fatos, hipóteses, links ou passos novos. Se a mensagem trouxer informação técnica nova, responder a uma pergunta que você fez sobre o caso ou pedir análise, pesquisa ou correção, responda somente ${SINAL_INVESTIGAR}.`;

const LIMITE_MENSAGENS_CONVERSA = 16;

// Conversa nativa (papéis reais) para o turno curto: material de apoio, as
// mensagens recentes e a mensagem atual. A última resposta da IA vai inteira
// (até 12 mil caracteres): pedido de resumo precisa dela toda e, cortada, a IA
// não viu o link que ela mesma enviou (achado real #036765). As demais são
// limitadas para o turno continuar barato.
function _montarConversaCurta({ historico, texto, codigoAtendimento, registroPesquisa }) {
  const recentes = (Array.isArray(historico) ? historico : [])
    .filter(m => String(m?.conteudo || '').trim())
    .slice(-LIMITE_MENSAGENS_CONVERSA);
  const ultimaDaIA = recentes.map(m => m.papel).lastIndexOf('assistant');
  const apoio = [
    `Atendimento ${codigoAtendimento || ''}`.trim() + '. As mensagens a seguir são o histórico deste chamado; respostas anteriores da IA não são fatos confirmados.',
    registroPesquisa ? `## Registro da pesquisa externa (fato do sistema)\n${registroPesquisa}` : '',
  ].filter(Boolean).join('\n\n');
  return [
    { role: 'user', content: redigirValor(apoio) },
    ...recentes.map((m, i) => ({
      role: m.papel === 'assistant' ? 'assistant' : 'user',
      content: redigirValor(String(m.conteudo).slice(0, i === ultimaDaIA ? 12000 : 3000)),
    })),
    { role: 'user', content: redigirValor(texto) },
  ];
}

// Devolve o texto da resposta curta, ou null quando o turno deve seguir a
// investigação completa (sinal da IA, resposta vazia ou truncada).
async function _responderConversaCurta({ keys, cfg, conversa, systemPrompt }) {
  const resultado = await aiProviderClient.chamarIA(
    keys, cfg, systemPrompt, conversa.at(-1).content, [],
    { conversa, maxTokens: 1500, timeoutMs: 30000 },
  );
  const conteudo = String(resultado.texto || '').trim();
  if (!conteudo || resultado.truncado || conteudo.includes(SINAL_INVESTIGAR)) return null;
  return { conteudo, provider: resultado.provider, model: resultado.model };
}

/**
 * Processa um turno de investigação: usuário envia texto + (opcionalmente)
 * referências a anexos já persistidos (upload acontece antes, via rota
 * separada — ver services/armazenamento-anexos.js). Retorna a mensagem do
 * assistente já persistida, com diagnóstico estruturado quando aplicável.
 *
 * `automatico: true` (usado pela pré-análise automática do radar, ver
 * processarPreAnalise abaixo): NÃO grava uma mensagem de usuário nova — o
 * conteúdo do chamado já é a primeira mensagem do atendimento (gravada por
 * radar-service.iniciarAnalise), então o "turno" aqui é só pedir à
 * IA que analise o que já está no histórico. `texto` vira uma instrução
 * fixa, não uma mensagem do analista.
 */
function _garantirChamadoNaoEncerrado(empresaId, atendimento) {
  let encerrado = false;
  try {
    const chamado = atendimento.referenciaExterna
      ? chamadoRepo.getChamadoPorNumero(empresaId, atendimento.referenciaExterna, atendimento.origem)
      : null;
    encerrado = chamado?.statusEncerramento === 'Encerrado';
  } catch (_) { encerrado = false; }
  if (encerrado) {
    const err = new Error('Chamado encerrado: a conversa está disponível apenas para consulta (sem interação nem pesquisa).');
    err.status = 409;
    err.codigo = 'CHAMADO_ENCERRADO';
    throw err;
  }
}

// Texto visível dos prints, lido ANTES da pesquisa para entrar nos termos de
// busca (antes a imagem só era vista na chamada que escreve a resposta, depois
// da pesquisa — achado real #036566: "Sem registros para o filtro selecionado"
// estava no print e não na busca). Só transcreve, não interpreta. Até 3 prints
// mais recentes, um por chamada (em paralelo). O texto fica gravado no próprio
// anexo (texto_print_busca, 2026-11-03: #036914 levou 24,5 s relendo prints
// que só ficavam em memória e se perdiam a cada reinício): print já lido nunca
// volta para a IA. Falha não grava — tenta de novo no próximo turno.
const SYSTEM_TRANSCRICAO_PRINT = 'Voce transcreve texto visivel em prints de sistemas (ERP). Liste, em linhas curtas, so o que esta escrito: titulo da tela ou rotina, mensagens de erro/aviso/help, nomes de campos e filtros relevantes, codigos. Nao interprete, nao conclua causa, nao invente. Se nao houver texto legivel, responda vazio.';
const LIMITE_TEXTO_PRINTS = 1500;

async function _lerTextoDoPrint(empresaId, print, { keys, cfg }) {
  const fs = require('fs');
  const path = require('path');
  const armazenamento = require('./armazenamento-anexos');
  let buffer;
  try { buffer = fs.readFileSync(path.join(armazenamento.ANEXOS_DIR, print.caminhoRelativo)); } catch (_) { return null; } // print ilegível: a análise principal trata e avisa
  if (!buffer.length) return null;
  try {
    const r = await aiProviderClient.chamarIA(keys, cfg, SYSTEM_TRANSCRICAO_PRINT,
      'Transcreva o texto visivel deste print.', [{ mimeType: print.mimeType, base64: buffer.toString('base64') }], { maxTokens: 400, timeoutMs: 20000, temperature: 0 });
    const texto = String(r?.texto || '').trim().slice(0, LIMITE_TEXTO_PRINTS);
    anexoRepo.salvarTextoPrintBusca(empresaId, print.id, texto);
    print.textoPrintBusca = texto; // a mesma lista do turno é relida pela pesquisa (obterTextoPrints)
    return texto;
  } catch (err) {
    console.error('[IA Service] Leitura do texto de um print para a busca falhou (segue sem):', err.message);
    return null;
  }
}

async function _transcreverPrintsParaBusca(empresaId, anexos) {
  const prints = (anexos || [])
    .filter(a => /^image\/(png|jpeg|gif|webp)$/.test(String(a.mimeType || '')) && a.caminhoRelativo && !a.arquivoRemovidoEm)
    .sort((a, b) => String(b.criadoEm || '').localeCompare(String(a.criadoEm || '')))
    .slice(0, 3);
  if (!prints.length) return '';
  const pendentes = prints.filter(p => p.textoPrintBusca == null);
  const lidos = new Map(prints.filter(p => p.textoPrintBusca != null).map(p => [p.id, p.textoPrintBusca]));
  if (pendentes.length) {
    const provedor = aiConfigService.resolverKeysEOrdem(empresaId);
    const textos = await Promise.all(pendentes.map(p => _lerTextoDoPrint(empresaId, p, provedor)));
    pendentes.forEach((p, i) => { if (textos[i] != null) lidos.set(p.id, textos[i]); });
  }
  const porPrint = Math.floor(LIMITE_TEXTO_PRINTS / prints.length);
  return prints.map(p => String(lidos.get(p.id) || '').slice(0, porPrint)).filter(Boolean).join('\n').trim();
}

// Orientações para a resposta vão na seção marcada do texto da pesquisa, que o
// motor de contexto sempre preserva (ver context-engine._selecionarPesquisaExterna).
const MARCADOR_ORIENTACOES = '## Orientacoes para a resposta';
function _comOrientacao(texto, bloco) {
  const t = String(texto || '');
  return t.includes(MARCADOR_ORIENTACOES) ? `${t}\n\n${bloco}` : `${t}\n\n${MARCADOR_ORIENTACOES}\n${bloco}`;
}

const ETAPA_RESPOSTA_PRONTA = 'Resposta pronta; atualizando o dossiê do chamado';

const GARANTIA_ANEXOS_TEMPO_MAX_MS = Number(process.env.SVC_GARANTIA_ANEXOS_TEMPO_MAX_MS) || 45000;
// Depois de um tempo esgotado, as próximas análises da empresa não esperam de novo
// o agente travado: seguem na hora, com o aviso, até a pausa acabar.
const GARANTIA_ANEXOS_PAUSA_MS = Number(process.env.SVC_GARANTIA_ANEXOS_PAUSA_MS) || 2 * 60 * 1000;
const _agenteSemRespostaAte = new Map();

// "Pesquisar Soluções" repetido (2026-11-02, #036912: 5 cliques sem material
// novo, cada um refazendo o laudo inteiro). Nada do cliente, do analista ou da
// origem depois da última resposta da IA, nem anexo novo. Mensagem importada
// do SoftExpert usa a data original do posicionamento, por isso o aviso à IA
// manda analisar normalmente se houver novidade no histórico.
function _semMaterialNovoDesdeUltimaAnalise(mensagens, anexos) {
  const lista = Array.isArray(mensagens) ? mensagens : [];
  const indice = lista.map(m => m.papel).lastIndexOf('assistant');
  if (indice < 0) return false;
  const desde = new Date(lista[indice].criadoEm).getTime();
  if (!Number.isFinite(desde)) return false;
  const mensagemNova = lista.some((m, i) => m.papel !== 'assistant' && (i > indice || new Date(m.criadoEm).getTime() > desde));
  const anexoNovo = (anexos || []).some(a => !(new Date(a.criadoEm).getTime() <= desde));
  return !mensagemNova && !anexoNovo;
}

// Tempo de cada etapa do turno (2026-11-02), gravado na execução para medir em
// produção onde o analista espera. Não muda o resultado da etapa.
function _medir(tempos, etapa, promessa) {
  const inicio = Date.now();
  return Promise.resolve(promessa).finally(() => { tempos[etapa] = Date.now() - inicio; });
}

// Andamento: uma linha por anexo, dizendo como foi lido pela IA ou por que ficou
// de fora (pedido do usuário, 2026-11-18 — o analista vê o que está sendo lido
// e percebe na hora um anexo que não chegou à IA, como no #036974).
const MAX_ANEXOS_NO_ANDAMENTO = 8;
function _registrarAnexosNoAndamento(empresaId, atendimentoId, manifesto) {
  const lidos = (manifesto?.selecionados || []).filter(s => s.tipo === 'anexo' || s.tipo === 'imagem');
  const foraDaIA = (manifesto?.omitidos || []).filter(o => o.tipo === 'anexo' || o.tipo === 'imagem');
  const linhas = [
    ...lidos.map(s => `📎 ${s.nome || 'anexo'} — ${s.tipo === 'imagem' || s.statusEnvio === 'ENVIADA_COMO_IMAGEM' ? 'lido como imagem' : 'lido como texto'}`),
    ...foraDaIA.map(o => `⚠️ ${o.nome || 'anexo'} — não enviado à IA (${o.motivo || 'sem motivo informado'})`),
  ];
  const visiveis = linhas.slice(0, MAX_ANEXOS_NO_ANDAMENTO);
  if (linhas.length > visiveis.length) visiveis.push(`… e mais ${linhas.length - visiveis.length} anexo(s)`);
  for (const linha of visiveis) progressoTurno.registrar(empresaId, atendimentoId, linha, { concluida: true });
}

// Todo turno confere os anexos do chamado antes de montar o contexto. Com o
// Agente Local travado, a análise segue no tempo máximo, e a IA e o analista
// são avisados do que não foi verificado.
async function _garantirAnexosDoChamado(empresaId, atendimento) {
  let temporizador;
  try {
    if (!atendimento.referenciaExterna) return null;
    const chamado = chamadoRepo.getChamadoPorNumero(empresaId, atendimento.referenciaExterna, atendimento.origem);
    if (!chamado) return null;
    if ((_agenteSemRespostaAte.get(empresaId) || 0) > Date.now()) {
      return { verificado: false, erro: 'o Agente Local não respondeu há pouco; conferência adiada', total: 0, copiados: [], faltantes: [] };
    }
    let esgotou = false;
    const garantia = await Promise.race([
      anexosSoftExpertService.garantirAnexosParaIA(empresaId, chamado.id, atendimento.id),
      new Promise((resolve) => {
        temporizador = setTimeout(() => {
          esgotou = true;
          resolve({ verificado: false, erro: 'tempo esgotado ao consultar o Agente Local', total: 0, copiados: [], faltantes: [] });
        }, GARANTIA_ANEXOS_TEMPO_MAX_MS);
      }),
    ]);
    if (esgotou) _agenteSemRespostaAte.set(empresaId, Date.now() + GARANTIA_ANEXOS_PAUSA_MS);
    else _agenteSemRespostaAte.delete(empresaId);
    if (!garantia.verificado && /não configurado/i.test(garantia.erro || '')) return null;
    return garantia;
  } catch (err) {
    console.error('[IA Service] Falha ao garantir os anexos do chamado:', err.message);
    return { verificado: false, erro: err.message, total: 0, copiados: [], faltantes: [] };
  } finally {
    clearTimeout(temporizador);
  }
}

async function processarTurno(empresaId, atendimentoId, { texto, usuarioId, consultorId = null, anexoIds = [], automatico = false, anexosComoContexto = false, forcarPesquisa = false, analistaAtualNome = null, origemAcao: origemAcaoInformada = null, escopoPrimeiroAtendimento = false, chamadoIdPa = null }) {
  const inicioTurno = Date.now();
  const temposEtapasMs = {};
  const atendimento = mensagemService.getAtendimento(empresaId, atendimentoId);
  if (!atendimento) throw new Error('Atendimento não encontrado nesta empresa.');
  // Chamado encerrado na origem: somente consulta — nenhuma interacao, pesquisa
  // ou chamada de IA (vale para botao, texto livre e pre-analise automatica).
  _garantirChamadoNaoEncerrado(empresaId, atendimento);
  // Origem EFETIVA da ação (botao_pesquisar | texto_livre | automatico): gravada
  // com a mensagem do analista e usada pelo gate de pesquisa externa.
  const origemAcao = pendenciaExternaGate.resolverOrigemAcao({ origemAcao: origemAcaoInformada, automatico, forcarPesquisa });

  let historico;
  let mensagemUsuario = null;
  if (automatico) {
    // Nenhuma mensagem nova de usuário — analisa o histórico já existente
    // (conteúdo do chamado + posicionamentos, gravado na abertura do
    // atendimento) por inteiro.
    historico = mensagemRepo.listarMensagens(empresaId, atendimentoId);
  } else {
    // Persiste a mensagem do usuário primeiro — mesmo que a IA falhe depois,
    // o turno do usuário (texto + anexos) fica registrado no histórico.
    mensagemUsuario = mensagemRepo.salvarMensagem(empresaId, atendimentoId, {
      papel: 'user',
      conteudo: texto,
      usuarioId,
      origemAutor: analistaAtualNome || null,
      origemAcao,
    });
    historico = mensagemRepo.listarMensagens(empresaId, atendimentoId)
      .filter(m => m.id !== mensagemUsuario.id); // histórico ANTERIOR a este turno
  }

  // Respostas anteriores podem ter usado histórico de outro cliente.
  if (escopoPrimeiroAtendimento) historico = historico.filter(m => m.papel !== 'assistant');

  // A humanização é apresentação. Nos próximos turnos, pesquisa e Context
  // Engine continuam recebendo a resposta técnica completa, sem alterar o
  // conteúdo persistido/exibido ao analista.
  historico = historico.map(m => m.papel === 'assistant' && typeof m.diagnostico?.humanizacao?.respostaOriginal === 'string'
    ? { ...m, conteudo: m.diagnostico.humanizacao.respostaOriginal } : m);
  // Estado operacional de turnos anteriores nao e herdado: resposta bloqueada
  // pelo Quality Gate nao entra na conversa (nem o aviso com codigos internos,
  // nem a resposta rejeitada). Dossie, anexos, evidencias e pesquisas
  // anteriores continuam disponiveis pelas fontes proprias.
  try {
    const statusPorMensagem = execucaoRepo.listarStatusPorMensagens(empresaId, historico.filter(m => m.papel === 'assistant').map(m => m.id));
    historico = historico.map(m => statusPorMensagem[m.id] === 'revisao_necessaria_quality_gate'
      ? { ...m, conteudo: RESPOSTA_NAO_ENTREGUE_NO_HISTORICO, diagnostico: null } : m);
  } catch (err) {
    console.error('[IA Service] Status das execucoes anteriores indisponivel; historico mantido:', err.message);
  }
  // Botão Pesquisar = "revise tudo e pesquise de novo": respostas anteriores da
  // IA não são evidência e, no histórico, eram copiadas quase palavra por
  // palavra, inclusive referências sem lastro, mesmo com instrução contrária
  // (validação real 2026-10-21, #036580 com gpt-4o-mini). Mensagens do
  // chamado e do analista continuam inteiras.
  if (forcarPesquisa) {
    historico = historico.map(m => m.papel === 'assistant'
      ? { ...m, conteudo: '[Resposta anterior da IA omitida: o analista pediu uma nova investigação completa.]', diagnostico: null } : m);
  }

  _garantirDossieSeguro(empresaId, atendimentoId, mensagemUsuario);

  // Vincula os anexos deste turno à mensagem (eles já existem em `anexos`,
  // criados pela rota de upload ou pela sincronização automática do
  // SoftExpert — aqui só associamos à mensagem correta). No modo manual, a
  // mensagem do usuário já existe neste ponto; no modo automático (pré-
  // análise do radar) não há mensagem de usuário, então o vínculo é feito
  // mais abaixo, à mensagem do assistente que a IA está prestes a gerar —
  // sem isso, os anexos sincronizados ficavam "soltos" no atendimento,
  // visíveis só no resumo do cabeçalho do chat, nunca dentro da bolha da
  // mensagem que de fato os usou na análise (bug reportado pelo usuário,
  // 2026-09).
  const anexosDoTurno = anexoIds
    .map(id => anexoRepo.getAnexo(empresaId, id))
    .filter(Boolean);

  if (mensagemUsuario && !anexosComoContexto) {
    for (const anexo of anexosDoTurno) {
      anexoRepo.vincularMensagem(empresaId, anexo.id, mensagemUsuario.id);
    }
  }

  // Conversa sobre o que já foi dito (agradecimento, resumo, "de onde veio
  // isso?") não passa pela investigação completa — ver
  // _classificarTurnoConversa. Só em turno manual, sem forcarPesquisa (o botão
  // "Pesquisar Soluções" sempre quer investigação completa) e sem anexo novo
  // deste turno (anexo novo é, quase sempre, evidência técnica). A
  // classificação roda junto com a conferência de anexos (não depende dela).
  const pedidoPesquisaExplicito = !automatico && !!mensagemUsuario && technicalResearchService._temPedidoExplicitoPesquisa(texto);
  const podeSerConversa = !automatico && !forcarPesquisa && !pedidoPesquisaExplicito && anexoIds.length === 0 && !!mensagemUsuario;
  let conversaTurno = null;
  if (podeSerConversa) {
    const { keys, cfg } = aiConfigService.resolverKeysEOrdem(empresaId);
    // "O texto acima" é o que o analista VÊ (mensagem persistida), não a versão
    // técnica que o `historico` acima usa no lugar da humanizada (2026-10-26).
    const historicoVisivel = mensagemRepo.listarMensagens(empresaId, atendimentoId).filter(m => m.id !== mensagemUsuario.id);
    const ultimaRespostaIA = _ultimaRespostaDaIA(historicoVisivel)?.conteudo || '';
    conversaTurno = { keys, cfg, historicoVisivel, tipo: _medir(temposEtapasMs, 'classificacaoTurno', _classificarTurnoConversa(texto, { keys, cfg, ultimaRespostaIA })) };
  }

  // Arquivo copiado agora é evidência nova: entra como anexo deste turno.
  if (atendimento.referenciaExterna) progressoTurno.registrar(empresaId, atendimentoId, 'Conferindo os anexos do chamado no SoftExpert');
  const garantiaAnexos = await _medir(temposEtapasMs, 'conferenciaAnexos', _garantirAnexosDoChamado(empresaId, atendimento));
  for (const copiado of garantiaAnexos?.copiados || []) {
    if (copiado?.id && !anexosDoTurno.some(a => a.id === copiado.id)) anexosDoTurno.push(copiado);
  }
  const { avisoAnalista: avisoAnexos, avisoIA: avisoAnexosIA } = anexosSoftExpertService.descreverGarantia(garantiaAnexos);

  const todosAnexosDoAtendimento = anexoRepo.listarAnexos(empresaId, atendimentoId);
  const semMaterialNovo = forcarPesquisa && _semMaterialNovoDesdeUltimaAnalise(
    mensagemRepo.listarMensagens(empresaId, atendimentoId).filter(m => m.id !== mensagemUsuario?.id),
    todosAnexosDoAtendimento,
  );
  const systemPromptBase = promptBuilder.selecionarSystemPrompt(todosAnexosDoAtendimento, { automatico, forcarPesquisa, semMaterialNovo });
  const systemPromptTurno = avisoAnexosIA ? `${systemPromptBase}\n\n${avisoAnexosIA}` : systemPromptBase;
  const anexosTextoParaPesquisa = todosAnexosDoAtendimento.filter(a => a.conteudoExtraido);

  // Falha, resposta truncada ou sinal da IA seguem para o fluxo completo.
  if (conversaTurno) {
    const { keys: keysConversa, cfg: cfgConversa, historicoVisivel } = conversaTurno;
    if (await conversaTurno.tipo === 'conversa') {
      try {
        // redigirValor (em _montarConversaCurta): este caminho NUNCA passa pelo
        // Context Engine, que aplica a redação no fluxo principal (achado real,
        // homologação 2026-10: CPF/senha/token iam em texto claro).
        const conversa = _montarConversaCurta({
          historico: historicoVisivel, texto, codigoAtendimento: atendimento.codigo,
          registroPesquisa: _resumoUltimaPesquisa(empresaId, atendimentoId),
        });
        // Sem reescrita de estilo (2026-10-26): a resposta curta já é conversa
        // direta. Não grava execução de investigação, então a avaliação humana
        // não é oferecida (ver resposta-operacional-service.execucaoAvaliavel).
        const resposta = await _responderConversaCurta({
          keys: keysConversa, cfg: cfgConversa, conversa,
          systemPrompt: `${promptBuilder.SYSTEM_PROMPT}\n\n${INSTRUCAO_CONVERSA}`,
        });
        if (resposta) {
          return mensagemRepo.salvarMensagem(empresaId, atendimentoId, {
            papel: 'assistant', conteudo: resposta.conteudo, usuarioId: null, diagnostico: null,
            provider: resposta.provider, model: resposta.model,
            respostaCurta: 'conversa',
          });
        }
      } catch (err) {
        console.error('[IA Service] Falha na resposta de conversa, seguindo fluxo completo:', err.message);
        // cai para o fluxo normal abaixo — falha aqui não deve bloquear o turno
      }
    }
  }

  progressoTurno.registrar(empresaId, atendimentoId, todosAnexosDoAtendimento.length
    ? `Lendo o histórico, o dossiê e ${todosAnexosDoAtendimento.length} anexo(s): ${todosAnexosDoAtendimento.map(a => a.nomeOriginal).filter(Boolean).join(', ')}`
    : 'Lendo o histórico e o dossiê do chamado');
  let pesquisaTecnicaTexto = '';
  let pesquisaTecnica = null;
  let relacionados = [];
  let diagnosticoBaseConhecimento = { estado: 'nao_executada', avaliados: 0 };
  let textoPrintsPesquisa = '';
  let dossieOperacionalTurno = null;
  let identidadePaConfirmada = null;
  let chamado = null;
  try {
    chamado = escopoPrimeiroAtendimento
      ? (chamadoIdPa ? chamadoRepo.getChamado(empresaId, chamadoIdPa) : null)
      : (atendimento.referenciaExterna ? chamadoRepo.getChamadoPorNumero(empresaId, atendimento.referenciaExterna, atendimento.origem) : null);
    if (escopoPrimeiroAtendimento && chamado && (String(chamado.numero) !== String(atendimento.referenciaExterna) || chamado.sistemaOrigem !== atendimento.origem)) chamado = null;
    const { cfg: cfgPesquisa } = aiConfigService.resolverKeysEOrdem(empresaId);
    const modeloPesquisa = cfgPesquisa?.modelos?.[cfgPesquisa?.provedorPrimario] || Object.values(cfgPesquisa?.modelos || {})[0] || null;
    const orcamentoPesquisa = tokenBudget.criarOrcamento({ modelo: modeloPesquisa, systemPrompt: systemPromptTurno });
    try {
      if (escopoPrimeiroAtendimento) throw new Error('Memória anterior omitida no Primeiro Atendimento.');
      if (!(await _medir(temposEtapasMs, 'esperaDossiePendente', aguardarDossiePendente(empresaId, atendimentoId)))) {
        console.warn('[IA Service] Atualização anterior do dossiê ainda em curso; turno segue com o dossiê atual.');
      }
      dossieOperacionalTurno = dossieContextService.montarMemoriaOperacional({
        empresaId,
        atendimentoId,
        mensagemAtual: texto,
        orcamentoEntrada: orcamentoPesquisa.entradaDisponivel,
      });
    } catch (dossieErr) {
      dossieOperacionalTurno = {
        texto: '',
        manifesto: { status: 'DEGRADADO', erro: dossieErr.message, selecionados: [], omitidos: [], evidenciasRecuperadas: [], evidenciasIndisponiveis: [] },
        contextoResumo: { tokensEstimados: 0, degraded: true },
      };
    }
    // Política de pesquisa externa sob pendência externa (cliente/fornecedor):
    // decidida no backend, para pré-análise, botão e chat, antes de qualquer
    // consulta. Não limita a conversa — só o acionamento externo. Ver
    // pendencia-externa-gate.js. Pendência não reconhecida → comportamento atual.
    let decisaoPesquisaExterna = null;
    if (chamado) {
      // Falha de infraestrutura do gate nunca bloqueia o turno nem a pesquisa:
      // cai no comportamento atual (fail-safe).
      try {
        // Usa a situacao mais recente disponivel: confirma na origem quando o
        // valor local aponta pendencia externa (ver situacao-origem-service).
        const pendencia = await _medir(temposEtapasMs, 'pendenciaExterna', pendenciaExternaGate.avaliarPendencia({
          chamado,
          posicionamentos: chamadoRepo.listarPosicionamentosDoChamado(empresaId, chamado.id),
          consultarSituacaoOrigem: () => situacaoOrigemService.consultarSituacaoAtual(empresaId, chamado),
        }));
        if (pendencia.externa) {
          decisaoPesquisaExterna = await pendenciaExternaGate.decidirPesquisaExterna({ pendencia, origemAcao });
        }
      } catch (gateErr) {
        console.error('[IA Service] Gate de pendencia externa falhou, mantendo comportamento atual:', gateErr.message);
        decisaoPesquisaExterna = null;
        // Na falha da consulta, preserva-se o bloqueio apenas automático.
        const local = pendenciaExternaGate.classificarPendencia(chamado);
        if (local.externa && origemAcao === pendenciaExternaGate.ORIGEM.AUTOMATICO) {
          decisaoPesquisaExterna = { liberada: false, pendencia: local, origemAcao, chamadaIA: false, motivo: `${origemAcao}_sem_pesquisa_sob_pendencia_externa (situacao local; confirmacao na origem falhou): aguardando ${local.responsavel}` };
        }
      }
    }
    const pesquisaExternaBloqueada = decisaoPesquisaExterna && !decisaoPesquisaExterna.liberada
      ? { responsavel: decisaoPesquisaExterna.pendencia.responsavel, origemAcao, motivo: decisaoPesquisaExterna.motivo }
      : null;
    const primeiraAnalise = !historico.some(m => m.papel === 'assistant');
    const temImagemNova = anexosDoTurno.some(a => String(a.mimeType || '').startsWith('image/'));
    if (!pesquisaExternaBloqueada && (primeiraAnalise || temImagemNova)) {
      textoPrintsPesquisa = await _medir(temposEtapasMs, 'leituraPrints', _transcreverPrintsParaBusca(empresaId, todosAnexosDoAtendimento));
    }
    // No PA, `texto` é a instrução fixa de pré-análise, não um relato do
    // cliente; usá-la como consulta adiciona palavras genéricas ao ranking.
    const contextoBusca = [textoPrintsPesquisa, escopoPrimeiroAtendimento ? null : texto, ...historico.filter(m => m.papel !== 'assistant').slice(-4).map(m => m.conteudo)].filter(Boolean).join('\n');
    try {
      await observabilidade.medirFluxo(escopoPrimeiroAtendimento ? 'relacionadosPrimeiroAtendimento' : 'relacionadosInvestigacao', async () => {
        if (escopoPrimeiroAtendimento && chamado) identidadePaConfirmada = observabilidade.medir('identidadePa', () => chamadoRepo.identidadeConfirmadaPa(empresaId, chamado.id));
        const expansao = chamado && (!escopoPrimeiroAtendimento || identidadePaConfirmada)
          ? await observabilidade.medir('expansao', () => baseConhecimentoAvaliacao.expandirBusca(empresaId, chamado, { textoContexto: contextoBusca }))
          : { termos: [], estado: 'nao_executada' };
        relacionados = chamado ? await observabilidade.medir('buscaTextual', () => require('./busca-relacionados-service').executar('textual', [empresaId, chamado.id, {
          limite: 15,
          escopo: escopoPrimeiroAtendimento ? 'cliente_pa' : 'empresa',
          textoContexto: contextoBusca,
          termosExpandidos: expansao.termos,
        }])) : [];
        const hibrida = chamado ? await observabilidade.medir('buscaHibrida', () => baseConhecimentoHibrida.combinar(empresaId, chamado.id, relacionados, { escopo: escopoPrimeiroAtendimento ? 'cliente_pa' : 'empresa', textoContexto: contextoBusca })) : { candidatos: relacionados, estadoVetorial: 'nao_executada' };
        relacionados = hibrida.candidatos;
        if (chamado && relacionados.length) {
          const avaliacao = expansao.etapaFalha === 'provedor' || expansao.etapaFalha === 'configuracao'
            ? { candidatos: relacionados, estado: 'avaliacao_indisponivel', etapaFalha: expansao.etapaFalha }
            : await observabilidade.medir('avaliacaoRelacionados', () => _medir(temposEtapasMs, 'avaliacaoBaseConhecimento',
              baseConhecimentoAvaliacao.avaliar(empresaId, chamado, relacionados, { textoContexto: contextoBusca })))
              .catch(() => ({ candidatos: relacionados, estado: 'avaliacao_indisponivel', etapaFalha: 'preparacao' }));
          relacionados = avaliacao.candidatos.slice(0, 5);
          diagnosticoBaseConhecimento = { estado: avaliacao.estado, expansao: expansao.estado, buscaVetorial: hibrida.estadoVetorial, avaliados: avaliacao.avaliados || 0, provider: avaliacao.provider || null, model: avaliacao.model || null, etapaFalha: avaliacao.etapaFalha || null, candidatosApresentados: relacionados.length };
        } else if (chamado) {
          diagnosticoBaseConhecimento = { estado: 'sem_candidatos', buscaVetorial: hibrida.estadoVetorial, avaliados: 0, candidatosApresentados: 0 };
        }
      });
    } catch (err) {
      // A base histórica é independente da pesquisa externa. Não use candidatos
      // parciais após uma falha nem confunda indisponibilidade com busca vazia.
      relacionados = [];
      if (escopoPrimeiroAtendimento) identidadePaConfirmada = null;
      diagnosticoBaseConhecimento = { estado: 'busca_indisponivel', avaliados: 0 };
      console.error('[IA Service] Busca na base de conhecimento indisponível; seguindo com a pesquisa técnica.', err.message);
    }
    const ctxPesquisa = {
      empresaId,
      atendimentoId,
      ignorarHistoricoPesquisa: escopoPrimeiroAtendimento,
      chamado,
      ...(pesquisaExternaBloqueada ? { pesquisaExternaBloqueada } : {}),
      atendimento,
      mensagens: historico,
      anexos: anexosTextoParaPesquisa,
      textoPrints: textoPrintsPesquisa,
      primeiraAnalise,
      // Só é chamado pela pesquisa quando ela de fato vai buscar (ver pesquisar).
      obterTextoPrints: () => _transcreverPrintsParaBusca(empresaId, todosAnexosDoAtendimento),
      texto,
      dossieOperacional: dossieOperacionalTurno,
      // Mensagem do analista persistida como novo turno (nunca pre-analise
      // automatica): habilita reconhecer, pela camada semantica, a ordem de
      // nova investigacao mesmo sem evidencia nova.
      turnoHumano: !!mensagemUsuario,
      // Pedido EXPLICITO do usuario (botão "Pesquisar Soluções" do Radar) —
      // nunca bloqueado por dedup de consulta nem pela disciplina 4B (ver
      // technical-research-service._deduplicarConsultas e
      // investigative-discipline-service.aplicarDisciplinaPesquisa). Só é
      // true quando o caller explicitamente pede reexecução; nunca setado em
      // turnos automáticos.
      // Pedido de investigação externa reconhecido semanticamente sob pendência
      // externa (gate) tem a mesma garantia de um pedido explícito: o analista
      // pediu de propósito, não deve cair em dedup/atalhos de "sem novidade".
      forcarPesquisa: forcarPesquisa || pedidoPesquisaExplicito || !!(decisaoPesquisaExterna?.liberada && decisaoPesquisaExterna.chamadaIA),
      // Etapa 4B (disciplina investigativa) existia implementada e testada
      // isoladamente, mas nunca conectada ao fluxo real — nenhum atendimento
      // de produção jamais chamou com esse flag (achado real, Caso #001,
      // 2026-10: a resposta real nunca passou pela suficiência/lacuna
      // estruturada, só pelo Quality Gate léxico). Habilitado via env var
      // para permitir desligar rapidamente se um efeito colateral aparecer
      // em produção sem precisar de novo deploy.
      // A flag liga só os VETOS da 4B (pesquisa negada por lacuna
      // "evidência do ambiente"/"contradição" ou por suficiência); a
      // classificação da lacuna é calculada e auditada com ela ligada ou não.
      // Desligada por padrão desde 2026-11-12 (experimental, pendente de
      // confirmação): no replay de validação o veto bloqueou 7 pesquisas que
      // leram fontes aplicáveis e as orientações pioraram (fase1-andamento.md).
      // Reverter sem deploy: IA_SERVICE_DISCIPLINA_4B=1.
      disciplina4B: process.env.IA_SERVICE_DISCIPLINA_4B === '1',
    };
    const optsPesquisa = {
      // Pesquisa Web sem contratar Serper/Bing por .env (decisão do usuário,
      // 2026-10): reutiliza a infraestrutura de providers de IA já
      // configurada na Platform (Serper com credencial própria, Gemini/
      // OpenAI reaproveitando a chave de IA já cadastrada da empresa).
      searchConfig: aiConfigService.resolverConfigPesquisa(empresaId),
      // A IA escreve as consultas de busca (provider/modelo da Platform);
      // IA_SERVICE_CONSULTAS_IA=0 desliga sem novo deploy.
      consultasPorIA: process.env.IA_SERVICE_CONSULTAS_IA !== '0',
      // Busca direta na Central TOTVS (API pública, sem custo);
      // IA_SERVICE_CENTRAL_TOTVS=0 desliga sem novo deploy.
      centralTotvs: process.env.IA_SERVICE_CENTRAL_TOTVS !== '0',
      progresso: progressoTurno.reporter(empresaId, atendimentoId),
    };
    let pesquisa = await technicalResearchService.pesquisar(ctxPesquisa, optsPesquisa);
    // Ciclo investigativo (2026-11-13): depois da primeira rodada, a IA avalia
    // as fontes e decide se aprofunda com novas consultas (até
    // MAX_RODADAS_APROFUNDAMENTO), responde ou pede evidência do ambiente.
    // IA_SERVICE_CICLO_INVESTIGATIVO=0 volta ao comportamento anterior.
    if (process.env.IA_SERVICE_CICLO_INVESTIGATIVO !== '0') {
      pesquisa = await _medir(temposEtapasMs, 'cicloInvestigativo', technicalResearchService.aprofundarPesquisa(ctxPesquisa, pesquisa, optsPesquisa));
    }
    if (decisaoPesquisaExterna) {
      // Trilha: motivo de pesquisar OU dispensar a pesquisa externa.
      pesquisa.decisaoPendenciaExterna = {
        liberada: decisaoPesquisaExterna.liberada,
        motivo: decisaoPesquisaExterna.motivo,
        origemAcao,
        responsavel: decisaoPesquisaExterna.pendencia.responsavel,
        classificadorUsouIA: decisaoPesquisaExterna.chamadaIA,
        fonteSituacao: decisaoPesquisaExterna.pendencia.fonteSituacao || null,
        situacaoConsiderada: decisaoPesquisaExterna.pendencia.valor || null,
        situacaoLocal: decisaoPesquisaExterna.pendencia.situacaoLocal || null,
        situacaoOrigem: decisaoPesquisaExterna.pendencia.situacaoOrigem || null,
      };
    }
    pesquisaTecnica = pesquisa;
    // Os candidatos são selecionados separadamente pelo motor de contexto,
    // para que a auditoria registre exatamente o que coube no prompt.
    pesquisaTecnicaTexto =technicalResearchService.formatarContextoParaPrompt(pesquisa, []);
    if (pesquisaExternaBloqueada) {
      pesquisaTecnicaTexto = _comOrientacao(pesquisaTecnicaTexto, pendenciaExternaGate.instrucaoParaPrompt(decisaoPesquisaExterna));
    }
    // Cabeçalho do chamado indica customização (ex.: serviço "Ajuste/Correção
    // de Customização", #036727): a documentação TOTVS só descreve o padrão;
    // a causa provável está no fonte do cliente (pedido do usuário, 2026-10-21).
    const camposCabecalho = [chamado?.servico, chamado?.tipoChamado, chamado?.tipoChamadoFinal, chamado?.natureza].filter(Boolean).join(' | ');
    if (/customiza/i.test(camposCabecalho)) {
      pesquisaTecnicaTexto = _comOrientacao(pesquisaTecnicaTexto, `## Chamado de customização (cabeçalho: ${camposCabecalho})\nO cadastro indica customização. Use a documentação oficial só como referência do comportamento PADRÃO, para comparar com o que o cliente relata. A causa provável está no fonte customizado (rotina, ponto de entrada ou função do cliente): se o fonte estiver no chamado, analise-o; se não estiver, peça o fonte completo do processo envolvido e diga o que comparar com o padrão. Não apresente configuração padrão como solução sem considerar que o processo é customizado.`);
    }
    // Nova pesquisa pedida pelo analista: a IA repetia, palavra por palavra, a
    // resposta anterior (inclusive referências sem lastro) em vez de refazer a
    // análise com as fontes novas (validação real 2026-10-21, #036580).
    if (forcarPesquisa && historico.some(m => m.papel === 'assistant')) {
      pesquisaTecnicaTexto = _comOrientacao(pesquisaTecnicaTexto, '## Nova investigação pedida pelo analista\nNão repita nem parafraseie respostas anteriores da IA neste chamado. Refaça a análise a partir do histórico do chamado e das fontes lidas nesta pesquisa. Da resposta anterior, mantenha só o que continua sustentado pelo chamado ou pelas fontes; o que era hipótese sem lastro (rotina, ponto de entrada, tabela ou parâmetro que não aparece no chamado nem nas fontes) deve ser descartado ou reapresentado como hipótese a confirmar.');
    }
  } catch (err) {
    if (diagnosticoBaseConhecimento.estado === 'nao_executada') diagnosticoBaseConhecimento = { estado: 'busca_indisponivel', avaliados: 0 };
    pesquisaTecnicaTexto = [
      '## Pesquisa técnica assistida',
      `Pesquisa técnica indisponível nesta tentativa: ${err.message}`,
      'Siga com as evidências locais do chamado e peça confirmação humana quando necessário.',
    ].join('\n');
  }

  if (diagnosticoBaseConhecimento.estado === 'busca_indisponivel') {
    pesquisaTecnicaTexto = _comOrientacao(pesquisaTecnicaTexto, 'A busca na base interna de chamados ficou indisponível nesta tentativa. Não afirme que não existem chamados semelhantes nem que a base foi consultada com sucesso. Informe essa limitação ao analista quando pertinente e use as demais evidências disponíveis.');
  }

  const { keys, cfg } = aiConfigService.resolverKeysEOrdem(empresaId);
  // Parametros de montagem do contexto, reaproveitados nas reconstrucoes por
  // candidato (cada modelo da ordem cadastrada tem seu proprio orcamento).
  const paramsContexto = {
    atendimento,
    mensagens: historico,
    mensagemAtual: texto,
    anexosDoTurno,
    anexosComoContexto,
    pesquisaTecnicaTexto,
    textoPrints: textoPrintsPesquisa,
    pesquisa: pesquisaTecnica,
    relacionados,
    systemPrompt: systemPromptTurno,
    cfg,
    keys,
    dossieOperacionalPrecarregado: dossieOperacionalTurno,
    analistaAtualNome,
    chamado,
    escopoPrimeiroAtendimento,
  };
  // Primeiro candidato da ordem cadastrada (primario + fallback) com chave,
  // SEM exigir visao: so se sabe se ha imagem efetivamente enviada depois que
  // o contexto e montado. Se houver, o candidato com visao e resolvido abaixo.
  let candidatoBase = aiProviderClient.primeiroCandidatoElegivel(keys, cfg, { exigeImagem: false });
  let contexto = contextEngine.montarContextoInvestigacao({
    ...paramsContexto,
    candidatoOrcamento: candidatoBase,
    // Imagens permitidas no 1o build: a regra "anexo de imagem nunca e
    // ignorado" exige detectar se ha imagem efetivamente enviada, mesmo que o
    // candidato-base nao tenha visao (nesse caso troca-se o candidato abaixo).
    permitirImagens: true,
  });
  let userPrompt = contexto.userPrompt;
  _registrarAnexosNoAndamento(empresaId, atendimentoId, contexto.manifesto);

  // Carrega as imagens do turno do disco. Decisão explícita do usuário,
  // 2026-10: imagem anexada NUNCA pode ser ignorada silenciosamente — antes,
  // uma falha de leitura só gerava um console.warn e o turno seguia como se
  // nada tivesse acontecido, produzindo uma resposta "normal" que na
  // verdade nunca viu a foto (achado real: chamado com 7 fotos de
  // WhatsApp recebeu diagnóstico genérico). Agora: falha de leitura ou
  // buffer corrompido (tamanho gravado ≠ tamanho lido) interrompe o turno
  // ANTES de chamar a IA — nunca gera uma resposta fingindo análise
  // completa. O analista vê o erro e tenta de novo, em vez de confiar
  // silenciosamente numa análise capenga.
  // Mesmo carregador do preparador por candidato (3 tentativas por arquivo; ver _carregarPayloadVisual).
  const { imagens, falhasImagem, falhasPdfVisual } = await _carregarPayloadVisual(contexto);
  for (const nome of contexto.falhasVisuaisComplementares || []) {
    progressoTurno.registrar(empresaId, atendimentoId, `⚠️ ${nome} — não foi possível ler como imagem (segue sem a parte visual)`, { concluida: true });
  }
  if (falhasImagem.length > 0 || falhasPdfVisual.length > 0) {
    const falhas = [
      ...falhasImagem.map(nome => ({ codigo: 'IMAGEM_NAO_CARREGADA', severidade: 'alta', detalhe: nome })),
      ...falhasPdfVisual.map(f => ({ codigo: 'PDF_VISUAL_NAO_RASTERIZADO', severidade: 'alta', detalhe: f.erro ? `${f.nome} — ${f.erro}` : f.nome, erro: f.erro })),
    ];
    const nomes = [...falhasImagem, ...falhasPdfVisual.map(f => (f.erro ? `${f.nome}: ${f.erro}` : f.nome))].join(', ');
    const mensagemErro = `Não foi possível carregar ${falhas.length} evidência(s) visual(is) para análise (${nomes}) — a investigação foi interrompida para não gerar um diagnóstico sem considerar essas evidências. Tente novamente; se persistir, reenvie o(s) arquivo(s).`;
    const msgErro = mensagemRepo.salvarMensagem(empresaId, atendimentoId, { papel: 'assistant', conteudo: mensagemErro, usuarioId: null, diagnostico: { erroInfraestrutura: true } });
    try {
      execucaoRepo.salvarExecucao(empresaId, {
        atendimentoId,
        mensagemId: msgErro.id,
        mensagemUsuarioId: mensagemUsuario?.id ?? null,
        status: 'erro_imagem',
        manifesto: contexto.manifesto,
        contexto: contexto.contextoResumo,
        pesquisa: pesquisaTecnica,
        qualityGate: {
          aprovado: false,
          deveRetry: false,
          falhas,
        },
        tokensEstimadosPrompt: contexto.contextoResumo.tokensEstimadosPrompt,
        promptChars: userPrompt.length,
      });
    } catch (auditErr) {
      console.error('[IA Service] Falha ao registrar auditoria de erro de imagem da investigação:', auditErr.message);
    }
    return msgErro;
  }

  // Modalidade: com imagem efetivamente enviada e candidato-base sem visao,
  // o orcamento passa a ser o do primeiro candidato da ORDEM CADASTRADA que
  // tem visao (mesma regra de elegibilidade do ai-provider-client). Nenhum
  // provider e promovido por preferencia: so se segue a ordem do cadastro.
  if (imagens.length > 0 && candidatoBase && !aiProviderClient.PROVIDER_CONFIGS[candidatoBase.provider]?.suportaImagem) {
    const candidatoVisao = aiProviderClient.primeiroCandidatoElegivel(keys, cfg, { exigeImagem: true });
    if (candidatoVisao) {
      const novoContexto = contextEngine.montarContextoInvestigacao({ ...paramsContexto, candidatoOrcamento: candidatoVisao, permitirImagens: true });
      const payloadNovo = await _carregarPayloadVisualReaproveitando(novoContexto, imagens);
      if (payloadNovo.falhasImagem.length > 0 || payloadNovo.falhasPdfVisual.length > 0) {
        return _registrarErroVisual({
          empresaId,
          atendimentoId,
          mensagemUsuario,
          contexto: novoContexto,
          pesquisaTecnica,
          userPrompt: novoContexto.userPrompt,
          falhasImagem: payloadNovo.falhasImagem,
          falhasPdfVisual: payloadNovo.falhasPdfVisual,
        });
      }
      contexto = novoContexto;
      userPrompt = novoContexto.userPrompt;
      imagens.splice(0, imagens.length, ...payloadNovo.imagens);
      candidatoBase = candidatoVisao;
    }
  }

  // Timeout escalado pelo volume de imagens — payload maior (base64 de N
  // fotos) leva mais tempo de upload + processamento do lado do provedor.
  // Com timeout fixo, turnos com várias imagens (ex.: 7 fotos de WhatsApp)
  // arriscavam estourar o prazo, cair no provedor seguinte do fallback (que
  // pode não suportar imagem) e seguir SEM nunca ter analisado as fotos —
  // silenciosamente, sem erro visível. Decisão do usuário, 2026-10: anexo
  // de imagem nunca pode ser ignorado, então o timeout precisa ser realista
  // para o volume real do turno.
  const timeoutMs = 45000 + imagens.length * 15000;

  let resultado;
  let qualityGate = null;
  // Campos mantidos na auditoria por compatibilidade com execuções anteriores.
  const retryDeQualityGate = false;
  const acoesRetry = [];
  let promptUsado = userPrompt;
  const inicioIa = Date.now();
  try {
    userPrompt = _adicionarInstrucaoObservacaoVisual(userPrompt, contexto);
    promptUsado = userPrompt;
    const preparador = _criarPreparadorPorCandidato({
      contexto,
      userPromptAtual: promptUsado,
      imagensAtuais: imagens,
      candidatoAtual: candidatoBase,
      paramsContexto,
      decorar: (ctx, prompt) => _adicionarInstrucaoObservacaoVisual(prompt, ctx),
    });
    progressoTurno.registrar(empresaId, atendimentoId, 'Analisando as evidências e escrevendo a resposta');
    resultado = await aiProviderClient.chamarIA(keys, cfg, systemPromptTurno, promptUsado, imagens, {
      conversa: _conversaParaCandidato(contexto, promptUsado),
      maxTokens: 6000,
      timeoutMs,
      prepararParaCandidato: preparador.preparar,
      // Streaming: o chat mostra a resposta enquanto a IA escreve.
      aoReceberTexto: (t) => progressoTurno.registrarRascunho(empresaId, atendimentoId, _textoRascunhoParaChat(t)),
    });
    // O contexto/manifesto/imagens persistidos e avaliados pelo Quality Gate
    // sao os da tentativa vencedora (podem ter sido reconstruidos para o
    // orcamento do modelo que de fato respondeu).
    const usadoPrincipal = preparador.usadoPor(resultado);
    if (usadoPrincipal) {
      contexto = usadoPrincipal.contexto;
      promptUsado = usadoPrincipal.userPrompt;
      userPrompt = usadoPrincipal.userPrompt;
      imagens.splice(0, imagens.length, ...usadoPrincipal.imagens);
    }
    resultado = _aplicarObservacoesVisuais(resultado, contexto);
    resultado.texto = _prepararTextoResposta(resultado.texto, pesquisaTecnica);
    qualityGate = qualityGateService.avaliarResposta({
      textoResposta: resultado.texto,
      manifesto: contexto.manifesto,
      pesquisa: pesquisaTecnica,
      pergunta: texto,
      houveRetry: false,
      historicoMensagens: historico,
      indiceReferencias: contexto.indiceReferencias,
      fontesOriginais: _fontesIntegraisDoContexto(empresaId, atendimentoId, contexto.manifesto),
    });
    // Gate sinalizador: entrega original, sem segunda geracao ou substituicao automatica.

  } catch (erro) {
    // Mensagem de erro registrada como turno do assistente, para o analista
    // ver no próprio chat — nunca expõe stack trace, só a causa amigável.
    const mensagemErro = erro._semChave
      ? 'Não há provider de IA configurado para esta empresa. Configure ao menos uma chave em Configurações do IA Service.'
      : `Não foi possível concluir a análise no momento: ${erro.message}`;
    const economiaErro = baseConhecimentoEconomia.avaliar({ baseDisponivel: !!chamado && diagnosticoBaseConhecimento.estado !== 'busca_indisponivel', provedorDisponivel: false, escopo: escopoPrimeiroAtendimento ? 'cliente_pa' : 'empresa', identidadePa: identidadePaConfirmada, pesquisaObrigatoriaPa: escopoPrimeiroAtendimento });
    const msgErro = mensagemRepo.salvarMensagem(empresaId, atendimentoId, { papel: 'assistant', conteudo: mensagemErro, usuarioId: null, diagnostico: { erroInfraestrutura: true, baseConhecimento: { ...diagnosticoBaseConhecimento, economiaObservada: economiaErro } } });
    try {
      execucaoRepo.salvarExecucao(empresaId, {
        atendimentoId,
        mensagemId: msgErro.id,
        mensagemUsuarioId: mensagemUsuario?.id ?? null,
        status: 'erro_provider',
        manifesto: contexto.manifesto,
        contexto: { ...contexto.contextoResumo, economiaBaseConhecimento: economiaErro },
        pesquisa: pesquisaTecnica,
        qualityGate,
        tentativas: erro._tentativas || [],
        latenciaMs: erro._latenciaMs || null,
        tokensEstimadosPrompt: contexto.contextoResumo.tokensEstimadosPrompt,
        promptChars: promptUsado.length,
      });
    } catch (auditErr) {
      console.error('[IA Service] Falha ao registrar auditoria de erro da investigação:', auditErr.message);
    }
    return msgErro;
  }

  if (resultado.truncado) {
    qualityGate = _marcarRespostaTruncadaNoGate(qualityGate);
  }
  // A análise da IA é sempre entregue (o gate nunca substitui a resposta).
  // Só a resposta cortada pelo provider fica marcada como revisão necessária.
  const revisaoNecessariaQualityGate = !!resultado.truncado;
  if (revisaoNecessariaQualityGate) {
    qualityGate.revisaoNecessaria = {
      motivo: 'resposta_truncada_pelo_provider',
      falhas: (qualityGate.falhas || []).map(f => f.codigo),
      politica: 'entregue_parcial_com_aviso',
    };
  }

  // Nenhum dos 3 provedores informa de forma óbvia quando a resposta foi
  // cortada por limite de tamanho (finish_reason='length'/stop_reason=
  // 'max_tokens'/finishReason='MAX_TOKENS', capturado em ai-provider-client.js
  // e devolvido como resultado.truncado) — sem avisar, o analista via uma
  // frase cortada no meio sem explicação (bug real reportado pelo usuário,
  // 2026-10). Aviso anexado ao próprio texto salvo, não só logado, para
  // aparecer na bolha do chat.
  let textoFinal = resultado.truncado
    ? `${resultado.texto}\n\n⚠️ *Resposta cortada pelo limite de tamanho da IA — peça para "continuar" ou reformule de forma mais objetiva.*`
    : resultado.texto;
  // ID interno exposto: limpa o texto em vez de travar a entrega.
  if ((qualityGate?.falhas || []).some(f => f.codigo === 'INTERNAL_IDS_USED_AS_EVIDENCE')) {
    textoFinal = _removerIdsInternosTexto(textoFinal);
  }

  // Limpeza conservadora da Técnica, sem IA (decisão do usuário, 2026-10-22):
  // só a lista final que repete o corpo e o fecho genérico. O que sair vai
  // para a auditoria da mensagem. Ver limpeza-tecnica-service.js.
  let limpezaTecnica = null;
  if (!resultado.truncado) {
    const limpa = limpezaTecnicaService.limparTecnica(textoFinal);
    if (limpa.removidos.length) { textoFinal = limpa.texto; limpezaTecnica = limpa.removidos; }
  }

  // Gate reprovado: a resposta segue, com os pontos de atenção em linguagem
  // do analista (sem códigos internos). A Objetiva não roda nesse caso, então
  // o analista recebe a Técnica + observação.
  const observacaoAnalista = qualityGate?.aprovado ? null : qualityGateService.montarObservacaoAnalista(qualityGate);
  if (observacaoAnalista) {
    textoFinal = `${String(textoFinal || '').trim()}\n\n${observacaoAnalista}`;
    qualityGate.observacaoAnalista = {
      falhas: (qualityGate.falhas || []).map(f => f.codigo),
      texto: observacaoAnalista,
    };
  }

  // Depois do Quality Gate (não altera o que ele avaliou). Entra também no aviso
  // de análise bloqueada: as fontes abertas são fato, não a recomendação
  // reprovada, e o analista precisa ver o que foi pesquisado.
  textoFinal = _anexarFontesConsultadas(textoFinal, pesquisaTecnica);

  let secoes = _extrairSecoes(textoFinal);
  let nivelConfianca = _extrairNivelConfianca(textoFinal);
  const fonteCorrigidoTexto = _extrairFonteCorrigido(secoes);

  const blocosFonte = alteracaoAncorada.extrairAlteracoes(textoFinal);
  const temPropostaFonte = !!(fonteCorrigidoTexto || blocosFonte.alteracoes.length || blocosFonte.erros.length
    || _propoeCodigoSemAncoras(empresaId, atendimentoId, textoFinal));
  // A versão exige mensagem de origem. Reserva-se o ID com conteúdo neutro:
  // nem consultas concorrentes podem ler uma orientação ainda não validada.
  const mensagemReservada = temPropostaFonte ? mensagemRepo.salvarMensagem(empresaId, atendimentoId, {
    papel: 'assistant', conteudo: 'Proposta de alteração de fonte em validação. Nenhuma orientação de aplicação está aprovada nesta etapa.',
    provider: resultado.provider, model: resultado.model,
  }) : null;
  const geracaoFontes = await _medir(temposEtapasMs, 'fontesCorrigidos', _gerarFontesCorrigidos(empresaId, atendimentoId, {
    mensagemId: mensagemReservada?.id ?? null,
    pedido: texto, textoResposta: textoFinal, fonteCorrigidoTexto,
    manifesto: contexto.manifesto, respostaTruncada: !!resultado.truncado,
    explicacaoGeral: secoes?.['Alterações realizadas'] || null,
    aprovadaQualityGate: qualityGate?.aprovadoSemRessalvas === true && !revisaoNecessariaQualityGate && !resultado.truncado,
  }));
  const respostaBloqueada = construirRespostaBloqueada(geracaoFontes);
  if (respostaBloqueada) {
    // A proposta bruta fica na auditoria existente, fora das seções e de
    // humanizacao.respostaOriginal (que alimenta os Detalhes Técnicos).
    qualityGate = { ...qualityGate, validacaoFontes: {
      respostaRejeitada: resultado.texto, avaliacoes: geracaoFontes.avaliacoes,
      politica: 'nao_apresentar_como_orientacao_aplicavel',
    } };
    textoFinal = respostaBloqueada;
    secoes = _extrairSecoes(textoFinal);
    nivelConfianca = null;
  }

  // Entrega direta após as validações técnicas. A reescrita editorial não
  // participa de novos turnos; auditorias de mensagens antigas são preservadas.
  const selecaoBase = contexto.manifesto?.pesquisaExterna?.baseConhecimento;
  if (selecaoBase) diagnosticoBaseConhecimento = { ...diagnosticoBaseConhecimento,
    incluidosNoContexto: selecaoBase.selecionados.map(x => ({ chamadoId: x.chamadoId, numero: x.numero })),
    omitidosNoContexto: selecaoBase.omitidos.map(x => ({ chamadoId: x.chamadoId, numero: x.numero, motivo: x.motivo })) };
  let observacaoEconomia;
  try {
    const escopoEconomia = escopoPrimeiroAtendimento ? 'cliente_pa' : 'empresa';
    const idsValidos = chamado ? new Set(chamadoRepo.obterCandidatosPorIds(empresaId, chamado.id, relacionados.map(r => r.chamado?.id).filter(Boolean), { escopo: escopoEconomia }).map(r => r.chamado.id)) : new Set();
    // O sistema atual não possui revisão estruturada dos critérios. Não se
    // promove a avaliação preliminar da IA a comprovação de funcionamento.
    const candidatosParaObservacao = relacionados.filter(r => idsValidos.has(r.chamado?.id)).map(r => ({ chamado: { id: r.chamado.id, numero: r.chamado.numero } }));
    const pedidoExplicito = !escopoPrimeiroAtendimento && (forcarPesquisa || origemAcao === pendenciaExternaGate.ORIGEM.BOTAO || (technicalResearchService._temPedidoExplicitoPesquisa?.(texto) ?? !!mensagemUsuario) || pesquisaTecnica?.plano?.pedidoInvestigacaoAnalista === true);
    observacaoEconomia = baseConhecimentoEconomia.avaliar({ candidatos: candidatosParaObservacao, baseDisponivel: !!chamado && diagnosticoBaseConhecimento.estado !== 'busca_indisponivel', provedorDisponivel: !['provedor', 'configuracao'].includes(diagnosticoBaseConhecimento.etapaFalha), escopo: escopoEconomia, identidadePa: identidadePaConfirmada, pedidoExplicito, pesquisaObrigatoriaPa: escopoPrimeiroAtendimento,
      metricas: { geracaoIa: { provider: resultado.provider || null, model: resultado.model || null, tentativasRegistradas: Array.isArray(resultado.tentativas) ? resultado.tentativas.filter(t => ['ok', 'erro'].includes(t.status)).length : null, usage: resultado.usage || null, tempoMs: resultado.latenciaMs ?? null, tokensPromptEstimados: tokenBudget.estimarTokens(promptUsado), tokensRespostaEstimados: tokenBudget.estimarTokens(textoFinal) }, pesquisaExterna: { consultasRegistradas: Array.isArray(pesquisaTecnica?.consultasExecutadas) ? pesquisaTecnica.consultasExecutadas.length : null, tentativasRegistradas: Array.isArray(pesquisaTecnica?.tentativasBusca) ? pesquisaTecnica.tentativasBusca.length : null, tempoMs: pesquisaTecnica?.temposMs?.total ?? null, tokensContextoEstimados: pesquisaTecnica?.tokensPesquisa ?? null }, tempoFluxoAteGravacaoMs: Date.now() - inicioTurno } });
  } catch (_) {
    observacaoEconomia = baseConhecimentoEconomia.avaliar({ baseDisponivel: false, escopo: escopoPrimeiroAtendimento ? 'cliente_pa' : 'empresa', identidadePa: identidadePaConfirmada });
  }
  diagnosticoBaseConhecimento = { ...diagnosticoBaseConhecimento, economiaObservada: observacaoEconomia };
  const dadosResposta = {
    papel: 'assistant',
    conteudo: textoFinal,
    diagnostico: { ...(secoes || {}), ...(limpezaTecnica ? { limpezaTecnica } : {}), baseConhecimento: diagnosticoBaseConhecimento, ...(escopoPrimeiroAtendimento ? { baseConhecimentoPa: { identidadeConfirmada: identidadePaConfirmada, motivo: identidadePaConfirmada === true ? null : identidadePaConfirmada === false ? 'Identidade do cliente não confirmada; histórico do cliente não utilizado.' : 'Busca de histórico indisponível ou chamado não identificado.' } } : {}) },
    nivelConfianca,
    provider: resultado.provider,
    model: resultado.model,
  };
  const mensagemAssistente = mensagemReservada
    ? mensagemRepo.atualizarResposta(empresaId, mensagemReservada.id, dadosResposta)
    : mensagemRepo.salvarMensagem(empresaId, atendimentoId, dadosResposta);

  let execucaoPrincipal = null;
  try {
    execucaoPrincipal = execucaoRepo.salvarExecucao(empresaId, {
      atendimentoId,
      mensagemId: mensagemAssistente.id,
      mensagemUsuarioId: mensagemUsuario?.id ?? null,
      provider: resultado.provider,
      model: resultado.model,
      status: _statusFinalExecucao({ qualityGate, retryDeQualityGate, respostaTruncada: !!resultado.truncado }),
      manifesto: contexto.manifesto,
      contexto: {
        ...contexto.contextoResumo,
        economiaBaseConhecimento: observacaoEconomia,
        temposEtapasMs: {
          ...temposEtapasMs,
          pesquisa: pesquisaTecnica?.temposMs || null,
          geracaoResposta: resultado.latenciaMs ?? (Date.now() - inicioIa),
          totalAteGravacao: Date.now() - inicioTurno,
        },
      },
      pesquisa: pesquisaTecnica,
      qualityGate,
      usage: resultado.usage || null,
      tentativas: resultado.tentativas || [],
      tokensEstimadosPrompt: tokenBudget.estimarTokens(promptUsado),
      tokensEstimadosResposta: tokenBudget.estimarTokens(textoFinal),
      promptChars: promptUsado.length,
      respostaChars: textoFinal.length,
      respostaTruncada: !!resultado.truncado,
      latenciaMs: resultado.latenciaMs ?? (Date.now() - inicioIa),
      retryDeQualityGate,
      retryCorretivo: acoesRetry,
    });
  } catch (auditErr) {
    console.error('[IA Service] Falha ao registrar auditoria da investigação:', auditErr.message);
  }

  if (!mensagemUsuario && !anexosComoContexto) {
    for (const anexo of anexosDoTurno) {
      anexoRepo.vincularMensagem(empresaId, anexo.id, mensagemAssistente.id);
    }
  }

  mensagemAssistente.fontesCorrigidos = geracaoFontes.fontes;
  const avisoVisuais = contexto.falhasVisuaisComplementares?.length
    ? `Não foi possível ler como imagem: ${contexto.falhasVisuaisComplementares.join(', ')}. A análise seguiu sem a parte visual desse(s) anexo(s); se forem importantes, reenvie e pesquise de novo.`
    : null;
  mensagemAssistente.avisosFonteCorrigido = [avisoAnexos, avisoVisuais, ...geracaoFontes.avisos].filter(Boolean);
  mensagemAssistente.avaliacoesFonteCorrigido = geracaoFontes.avaliacoes;
  if (mensagemAssistente.avisosFonteCorrigido.length || geracaoFontes.avaliacoes.length) {
    const persistida = mensagemRepo.atualizarAvisosFonteCorrigido(empresaId, mensagemAssistente.id, mensagemAssistente.avisosFonteCorrigido, geracaoFontes.avaliacoes);
    mensagemAssistente.diagnostico = persistida.diagnostico;
  }

  // A resposta já está completa (texto, anexos e avisos): a tela mostra na hora.
  // A atualização do dossiê (chama a IA de novo, 14–24 s em testes reais de
  // 2026-11-02) roda em segundo plano e o turno termina aqui, liberando o
  // atendimento; o próximo turno com investigação espera ela terminar.
  progressoTurno.registrar(empresaId, atendimentoId, ETAPA_RESPOSTA_PRONTA);
  progressoTurno.registrarRascunho(empresaId, atendimentoId, '');

  _atualizarDossieEmSegundoPlano(empresaId, atendimentoId, async () => { try {
    await investigacaoDossieAtualizador.atualizarAposTurno(empresaId, atendimentoId, {
      mensagemUsuarioId: mensagemUsuario?.id ?? null,
      mensagemAssistenteId: mensagemAssistente.id,
      execucaoId: execucaoPrincipal?.id ?? null,
      mensagemUsuario: texto,
      respostaAssistente: textoFinal,
      contextoResumo: contexto.contextoResumo,
      manifesto: contexto.manifesto,
      pesquisa: pesquisaTecnica,
      referencias: {
        retryDeQualityGate,
        providerPrincipal: resultado.provider,
        modelPrincipal: resultado.model,
      },
    });
  } catch (dossieErr) {
    console.error('[IA Service] Falha ao atualizar dossie tecnico apos turno:', dossieErr.message);
    try {
      investigacaoDossieService.marcarStale(empresaId, atendimentoId, true, {
        mensagemId: mensagemUsuario?.id ?? mensagemAssistente.id,
        execucaoId: execucaoPrincipal?.id ?? null,
      });
    } catch (staleErr) {
      console.error('[IA Service] Falha ao marcar dossie como stale:', staleErr.message);
    }
  } });

  mensagemAssistente.respostaOperacional = respostaOperacionalService.construirFichaOperacional({
    diagnostico: mensagemAssistente.diagnostico,
    nivelConfianca: mensagemAssistente.nivelConfianca,
    conteudo: mensagemAssistente.conteudo,
    fontesCorrigidos: mensagemAssistente.fontesCorrigidos,
    avisosFonteCorrigido: mensagemAssistente.avisosFonteCorrigido,
  });

  return mensagemAssistente;
}

const TEXTO_PRE_ANALISE = 'Este chamado acabou de ser alocado a um analista (primeiro posicionamento com retorno esperado do atendente, sem interação humana ainda além do texto original do chamado). Faça uma pré-análise inicial com base no que está descrito acima e nos anexos sincronizados, quando existirem — identifique o problema relatado, hipóteses prováveis de causa e uma sugestão de próximo passo. Deixe claro no nível de confiança que esta é uma análise preliminar, sem confirmação humana.';

/**
 * Pré-análise automática — disparada pela importação (ver
 * historical-import-service.js) quando um chamado recebe seu PRIMEIRO
 * posicionamento com aguardando_retorno=true (decisão do usuário, 2026-09:
 * o momento exato em que o chamado entra na fila do radar pela primeira
 * vez, ou seja, é alocado a um analista). Não roda de novo para chamados
 * que já tiveram algum posicionamento antes (idas e vindas na fila) — só
 * o primeiro contato. Erros aqui NUNCA devem interromper a importação —
 * quem chama trata a falha como best-effort (log, sem propagar).
 */
async function processarPreAnalise(empresaId, atendimentoId, { anexoIds = [] } = {}) {
  return processarTurno(empresaId, atendimentoId, {
    texto: TEXTO_PRE_ANALISE,
    usuarioId: null,
    anexoIds,
    automatico: true,
  });
}

module.exports = {
  _anexarFontesConsultadas,
  _resumoUltimaPesquisa,
  _classificarTurnoConversa,
  _montarConversaCurta,
  _responderConversaCurta,
  SYSTEM_PROMPT_CLASSIFICACAO_CONVERSA,
  INSTRUCAO_CONVERSA,
  _ultimaRespostaDaIA,
  _semMaterialNovoDesdeUltimaAnalise,
  _transcreverPrintsParaBusca,
  _textoRascunhoParaChat,
  aguardarDossiePendente,
  processarTurno,
  processarPreAnalise,
  _criarPreparadorPorCandidato,
  _extrairObservacoesVisuaisDaResposta,
  _retryDegradouResposta,
  _extrairSecoes,
  _extrairNivelConfianca,
  _extrairFonteCorrigido,
  _gerarFontesCorrigidos,
  _statusFinalQualityGate,
  _statusFinalExecucao,
  _carregarPayloadVisual,
  _falhaVisualComplementar,
};
