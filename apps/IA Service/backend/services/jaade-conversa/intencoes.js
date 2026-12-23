'use strict';

/**
 * Catálogo oficial das 16 intenções mínimas da Jaade IA (Seção 8 do Prompt Master).
 */
const INTENCOES = Object.freeze({
  SAUDACAO: 'saudacao',
  NOVA_SOLICITACAO: 'nova_solicitacao',
  ABERTURA_CHAMADO: 'abertura_chamado',
  CONSULTA_CHAMADO: 'consulta_chamado',
  COMPLEMENTACAO_CHAMADO: 'complementacao_chamado',
  ENVIO_EVIDENCIAS: 'envio_evidencias',
  RESPOSTA_NOTIFICACAO: 'resposta_notificacao',
  SOLICITACAO_CONSULTOR: 'solicitacao_consultor',
  SOLICITACAO_HUMANO: 'solicitacao_humano',
  CONFIRMACAO: 'confirmacao',
  CORRECAO: 'correcao',
  CANCELAMENTO: 'cancelamento',
  RETOMADA_ATENDIMENTO: 'retomada_atendimento',
  INFORMACAO_RESOLUCAO: 'informacao_resolucao',
  SEM_RELACAO: 'sem_relacao',
  AMBIGUA: 'ambigua',
});

const LISTA_INTENCOES = Object.freeze(Object.values(INTENCOES));

/**
 * Normaliza texto para correspondência determinística de intenções.
 * @param {string} texto
 * @returns {string}
 */
function normalizarTexto(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Extrai entidades básicas do texto (protocolo numérico/SE e indícios de ambiente/sistema).
 * @param {string} textoOriginal
 * @returns {{ protocolo: string|null, ambiente: string|null, sistema: string|null }}
 */
function extrairEntidadesBasicas(textoOriginal) {
  const texto = String(textoOriginal || '');
  const norm = normalizarTexto(texto);

  // Protocolos comuns (ex.: #12345, CH-12345, chamado 12345, protocolo 2026001)
  const matchProtocolo = texto.match(/(?:chamado|protocolo|ticket|os|#)\s*[:#-]?\s*([A-Z]{0,4}-?\d{4,10})/i);
  const protocolo = matchProtocolo ? matchProtocolo[1].toUpperCase() : null;

  // D-4 (23/12/2026): o ambiente é sempre Produção. Nunca é deduzido do texto ("teste" num relato
  // não é homologação). O campo continua no retorno por compatibilidade.
  const ambiente = null;

  let sistema = null;
  if (/\b(protheus|proteus|protheu|proteu|totvs|totus|totos|faturamento|compras|estoque|fiscal|financeiro)\b/.test(norm)) {
    sistema = 'TOTVS Protheus';
  } else if (/\b(softexpert|soft expert|soft-expert|sesuite|se suite|soft)\b/.test(norm) || /^(?:no |na |em |o |a )?se[.! ]*$/.test(norm)) {
    sistema = 'SoftExpert';
  }

  return { protocolo, ambiente, sistema };
}

// Mensagem com conteúdo suficiente para ser relato: não é só número, pontuação, emoji, confirmação
// curta, dúvida vaga ou pedido do resumo.
const RESPOSTA_VAGA = /^(?:ok|okay|sim|nao|n|s|ta|beleza|certo|entendi|nao entendi|nao sei|sei la|hum+|hm+|ah+|e ai|e agora|oi|ola|como assim|o que|qual|cade(?: (?:o|a|meu))?(?: (?:resumo|chamado|numero|protocolo))?(?: do chamado)?|onde|ue|\?+|!+|\.+)$/;
function temConteudoDeRelato(norm) {
  const limpo = String(norm || '').replace(/[^a-z0-9\s?]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!limpo || RESPOSTA_VAGA.test(limpo.replace(/[?!.]+$/, '').trim())) return false;
  if (!/[a-z]{3,}/.test(limpo)) return false;
  return limpo.replace(/[?\s]/g, '').length >= 8 || limpo.split(' ').length >= 3;
}

// Só pedidos positivos e completos. "Transferir estoque" e "pessoa física"
// são descrições de negócio, não autorização para sair da automação.
function pedidoDeAtendimento(texto) {
  const pedido = normalizarTexto(texto).replace(/\s+/g, ' ')
    .replace(/^(?:(?:oi|ola|bom dia|boa tarde|boa noite|jaade|por favor)[,!. ]+)+/, '')
    .replace(/[, ]+(?:por favor|por gentileza)[.!?]*$/, '').replace(/[.!?]+$/, '').trim();
  const alvo = pedido
    .replace(/^(?:eu )?(?:quero|queria|gostaria de|preciso de|preciso|posso|poderia|pode) /, '')
    .replace(/^(?:falar com|conversar com|chamar|mandar mensagem (?:para|pra)|enviar mensagem (?:para|pra)|me transferir para|me passar para|transferir para) /, '')
    .replace(/^(?:um|uma|o|a) /, '');
  if (/^consultora?$/.test(alvo) || (alvo !== pedido && /^consultora?(?: [a-z]+){1,2}$/.test(alvo)))
    return INTENCOES.SOLICITACAO_CONSULTOR;
  if (/^(?:atendente|humano|pessoa|atendimento humano|suporte humano|alguem(?: da equipe)?)$/.test(alvo))
    return INTENCOES.SOLICITACAO_HUMANO;
  return null;
}

/**
 * Classifica a intenção da mensagem de forma determinística considerando o estado/contexto.
 * Em etapas futuras, pode receber sugestão estruturada de LLM validada pelo mesmo contrato.
 *
 * @param {object} params
 * @param {string} params.texto
 * @param {string} [params.tipo]
 * @param {object} [params.contexto]
 * @param {object|null} [params.mensagemCitada]
 * @returns {{ intencao: string, confianca: number, entidades: object, motivo: string }}
 */
function identificarIntencao({ texto, tipo = 'texto', contexto = {}, mensagemCitada = null }) {
  const norm = normalizarTexto(texto);
  const entidades = extrairEntidadesBasicas(texto);
  const estadoAtual = contexto.estado || 'INICIAL';

  // 1. Retomada explícita após cancelamento/expiração/pausa
  if (/^(?:(?:quero|vamos|pode|podemos) )?(?:retomar|voltar|continuar)(?: (?:o |ao )?(?:atendimento|assunto|pedido|chamado|conversa|solicitacao))?[.!?]*$/.test(norm)) {
    return { intencao: INTENCOES.RETOMADA_ATENDIMENTO, confianca: 0.92, entidades, motivo: 'expressao_retomada' };
  }

  // 2. Cancelamento explícito (prioridade alta para evitar ações indesejadas)
  if (/^(cancelar|cancela|desistir|nao quero mais|deixa pra la|esquece|parar|reset|resetar|reiniciar)$/.test(norm) ||
      /\b(cancelar atendimento|cancelar chamado|pode cancelar|quero cancelar)\b/.test(norm) ||
      (estadoAtual === 'AGUARDANDO_CONFIRMACAO' && norm === '2')) {
    return { intencao: INTENCOES.CANCELAMENTO, confianca: 0.96, entidades, motivo: 'expressao_cancelamento' };
  }

  // 3. Pedido explícito de consultor específico ou atendimento humano
  const pedido = pedidoDeAtendimento(texto);
  if (pedido === INTENCOES.SOLICITACAO_CONSULTOR) {
    return { intencao: INTENCOES.SOLICITACAO_CONSULTOR, confianca: 0.95, entidades, motivo: 'pedido_consultor' };
  }
  if (pedido === INTENCOES.SOLICITACAO_HUMANO) {
    return { intencao: INTENCOES.SOLICITACAO_HUMANO, confianca: 0.94, entidades, motivo: 'pedido_humano' };
  }

  // 4. Confirmação ou correção quando há prévia/confirmação pendente (ou tentativa tardia em expirado/cancelado/registrado)
  if (
    estadoAtual === 'AGUARDANDO_CONFIRMACAO' ||
    estadoAtual === 'EXPIRADO' ||
    estadoAtual === 'CANCELADO' ||
    estadoAtual === 'CHAMADO_REGISTRADO'
  ) {
    // Nunca confirmar por um trecho de frase negativa, condicional ou interrogativa.
    const frase = norm.replace(/\s+/g, ' ').replace(/[!.]+$/, '').replace(/,? (por favor|por gentileza|obrigad[oa])$/, '');
    if (/^(?:sim,? )?(?:sim|pode|pode sim|confirmo|ok|beleza|fechado|pode abrir|manda ver|isso mesmo|correto|confirmar abertura|esta correto|esta certo|pode registrar|pode registrar a solicitacao|pode abrir o chamado)(?: v\d+)?$/.test(frase) ||
        /^confirmo (?:o )?resumo \d+$/.test(frase) ||
        (estadoAtual === 'AGUARDANDO_CONFIRMACAO' && frase === '1')) {
      return { intencao: INTENCOES.CONFIRMACAO, confianca: 0.95, entidades, motivo: 'confirmacao_em_aguardo' };
    }
    if (estadoAtual === 'AGUARDANDO_CONFIRMACAO' &&
        (/^(nao|errado|alterar|corrigir|mudar|nao e isso|errei|quero corrigir|3)$/.test(frase) ||
         (/\b(nao|ainda nao)\b|\?/.test(norm) && /\b(abrir|registrar|confirmar|correto|certo|confirmo)\b/.test(norm)))) {
      return { intencao: INTENCOES.AMBIGUA, confianca: 0.9, entidades, motivo: 'revisar_sem_confirmar' };
    }
    if (estadoAtual === 'AGUARDANDO_CONFIRMACAO' &&
        /\b(corrigir|alterar|mudar|nao e isso|na verdade|trocar|errei)\b/.test(norm)) {
      return { intencao: INTENCOES.CORRECAO, confianca: 0.9, entidades, motivo: 'correcao_em_aguardo' };
    }
  }

  // 4b. Correção explícita em outros estados ativos (ex.: usuário corrige ambiente/sistema durante coleta)
  if (/\b(na verdade e|corrigir para|alterar para|errei,? e)\b/.test(norm)) {
    return { intencao: INTENCOES.CORRECAO, confianca: 0.85, entidades, motivo: 'correcao_explicita' };
  }

  // 5. Resposta a notificação/aviso (por citação ou contexto de aviso ativo)
  if ((mensagemCitada && mensagemCitada.notificacaoId) || contexto.notificacaoPendenteId) {
    if (/\b(resolveu|resolvido|funcionou|deu certo|obrigado,?\s*resolveu)\b/.test(norm)) {
      return { intencao: INTENCOES.INFORMACAO_RESOLUCAO, confianca: 0.92, entidades, motivo: 'resolucao_em_notificacao' };
    }
    return { intencao: INTENCOES.RESPOSTA_NOTIFICACAO, confianca: 0.9, entidades, motivo: 'resposta_com_notificacao_vinculada' };
  }

  // 6. Informação de resolução espontânea
  if (/\b(ja resolveu|obrigado,?\s*resolveu|problema resolvido|voltou a funcionar|consegui resolver)\b/.test(norm)) {
    return { intencao: INTENCOES.INFORMACAO_RESOLUCAO, confianca: 0.88, entidades, motivo: 'relato_resolucao' };
  }

  // 7. Envio de evidências (mídia ou menção explícita a print/log/anexo)
  if (tipo === 'imagem' || tipo === 'documento' ||
      /\b(segue (o )?(print|anexo|log|arquivo|documento|evidencia)|mandei o print|anexo)\b/.test(norm)) {
    return { intencao: INTENCOES.ENVIO_EVIDENCIAS, confianca: 0.9, entidades, motivo: 'envio_evidencia' };
  }

  // 8. Complementação de chamado existente
  if (/\b(ja tenho (um )?chamado|complementar|adicionar no chamado|atualizar meu chamado|sobre o chamado|no chamado)\b/.test(norm)) {
    return { intencao: INTENCOES.COMPLEMENTACAO_CHAMADO, confianca: 0.9, entidades, motivo: 'complemento_chamado' };
  }

  // 9. Consulta de chamado
  if (/\b(alguma novidade|status do chamado|situacao do chamado|como esta meu chamado|consultar chamado|meus chamados|chamados em aberto|andamento)\b/.test(norm)) {
    return { intencao: INTENCOES.CONSULTA_CHAMADO, confianca: 0.92, entidades, motivo: 'consulta_chamado' };
  }

  // 10. Pedido explícito de abertura de chamado
  if (/\b(abrir (um )?chamado|registrar (um )?chamado|criar chamado|quero abrir chamado)\b/.test(norm)) {
    return { intencao: INTENCOES.ABERTURA_CHAMADO, confianca: 0.94, entidades, motivo: 'abertura_explicita' };
  }

  // 11. Nova solicitação de suporte (relato de erro/problema)
  if (/\b(erro|nao consigo|nao (?:abre|entra|funciona|imprime|grava|salva|carrega|autoriza|aparece)|falha|parou|travou|travando|problema|lento|indisponivel|faturar|nota fiscal|relatorio|acesso|bloqueado|bug|senha expirada|token expirado)\b/.test(norm)) {
    return { intencao: INTENCOES.NOVA_SOLICITACAO, confianca: 0.88, entidades, motivo: 'relato_problema_suporte' };
  }

  // 12. Mensagem claramente sem relação com atendimento
  if (/\b(futebol|receita de bolo|piada|bom fim de semana|horoscopo|clima hoje)\b/.test(norm)) {
    return { intencao: INTENCOES.SEM_RELACAO, confianca: 0.85, entidades, motivo: 'fora_de_escopo' };
  }

  // 13. Saudação simples (quando isolada)
  if (/^(?:(?:oi|ola|bom dia|boa tarde|boa noite|opa|e ai|tudo bem)[!?,. ]*){1,3}$/.test(norm)) {
    return { intencao: INTENCOES.SAUDACAO, confianca: 0.95, entidades, motivo: 'saudacao_simples' };
  }

  // 14. Coleta ativa: o texto só vira relato quando o relato ainda falta e a mensagem tem conteúdo.
  // Resposta vaga ("ok", "?", "não sei", "cadê o resumo") ou coleta de outro campo (ex.: sistema)
  // fica ambígua e nunca é somada ao relato (C2, 23/12/2026).
  if (estadoAtual === 'COLETANDO_INFORMACOES') {
    const relatoAtual = (contexto.rascunho && contexto.rascunho.dados && contexto.rascunho.dados.relato) ||
      (contexto.dadosConhecidos && contexto.dadosConhecidos.relato);
    if (!relatoAtual && temConteudoDeRelato(norm)) {
      return { intencao: INTENCOES.NOVA_SOLICITACAO, confianca: 0.78, entidades, motivo: 'resposta_coleta_ativa' };
    }
  }

  return { intencao: INTENCOES.AMBIGUA, confianca: 0.4, entidades, motivo: 'nao_classificada_com_seguranca' };
}

// Resposta que só nomeia o sistema ("é no protheus", "foi no softexpert", "sistema protheus 12"),
// sem nenhuma palavra de relato: escolhe o sistema e a Jaade pergunta o relato (bateria real 23/12).
const PALAVRAS_SO_SISTEMA=new Set(['e','eh','no','na','o','a','do','da','de','em','pelo','pela','sistema','sistemas','foi','e o','ta','esta','eh o',
  'protheus','totvs','softexpert','soft','expert','se','suite','12','p12','v12','versao','meu','nosso','aqui','isso','aconteceu','acontece','acontecendo','ai','la','mesmo','sim','ok','opcao','1','2']);
function soCitaSistema(texto) {
  const palavras=normalizarTexto(texto).replace(/[^a-z0-9 ]+/g,' ').split(/\s+/).filter(Boolean);
  return palavras.length>0 && palavras.length<=8 && palavras.every(p=>PALAVRAS_SO_SISTEMA.has(p));
}

module.exports = {
  soCitaSistema,
  INTENCOES,
  LISTA_INTENCOES,
  normalizarTexto,
  pedidoDeAtendimento,
  extrairEntidadesBasicas,
  identificarIntencao,
  temConteudoDeRelato,
};
