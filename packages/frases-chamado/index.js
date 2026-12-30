'use strict';

// Pedido de abertura de chamado, digitado ou falado: UMA regra para IA Command (quem atende), IA Talk
// (sessão do consultor) e IA Service (Jaade). Antes cada um tinha a sua e a mesma frase passava em um e
// parava no outro (27/12/2026: "Quero abrir um chamado, por favor").
const normalizar = (texto) => String(texto || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ').trim();

const ABERTURA = /^(?:e|eh|ah|hum|uhm|oi|ola|opa|ei|alo|bom dia|boa tarde|boa noite|tudo bem|tudo bom|por favor|por gentileza|entao|bom|certo|ok|e ai|(?:a )?ja{1,2}de)\s+/;
const FECHO = /\s+(?:por favor|por gentileza|obrigad[oa]|(?:pra|para) (?:mim|nos|gente|a gente)|pra gente|aqui|agora|ai|hoje|com voce|(?<=chamado )ja{1,2}de|ta|ok|tudo bem|bom dia|boa tarde|boa noite)$/;
const VONTADE = '(?:(?:eu|nos|a gente) )?(?:(?:quero|queria|queremos|gostaria de|gostaria|preciso de|preciso|precisava de|precisava|precisamos de|precisamos|necessito|vou|vamos|posso|poderia|pode|podia|voce pode|voce poderia|consegue|da para|da pra|tem como|como faco para|como faco pra)(?: que voce)? )';
const ACAO = '(?:(?:estar )?(?:abrindo|registrando|criando) |(?:me ajudar? a |me ajude a )?(?:abrir|abra|abre|abri|registrar|registra|registre|criar|cria|crie|cadastrar|gerar|gera|gere|iniciar|solicitar|fazer|(?:fazer |solicitar |iniciar )?(?:a )?abertura de|(?:fazer |solicitar |iniciar )?(?:a )?abertura do) )';
const ARTIGO = '(?:(?:um|uma|outro|outra|mais um|mais uma|o|a|meu|seu) )?(?:novo |nova )?';
const ALVO = '(?:chamado|chamada|chamdo|chmado|ticket|tiquete)(?: novo| nova| urgente| de suporte| de atendimento)?';
const SISTEMA = '(?: (?:no|do|para o|pro|para|sobre o|com o|de)(?: sistema)?(?: totvs)? (?:prot[eh]{1,3}us|totvs|soft ?experte?))?';
const PURO = new RegExp(`^(?:${VONTADE}?${ACAO}${ARTIGO}${ALVO}|${VONTADE}?(?:(?:um|outro|mais um|o) )?(?:novo )?(?:chamado|chamdo|chmado|ticket)|(?:${VONTADE}?(?:falar|conversar|abrir) (?:com )?(?:a |o )?)?ja{1,2}de)${SISTEMA}$`);
// "Quero abrir um chamado porque a nota não transmite": o pedido já vem com o assunto.
const COM_ASSUNTO = new RegExp(`^${VONTADE}?${ACAO}${ARTIGO}${ALVO}${SISTEMA} (?:porque|por que|pois|que|sobre|para|pra|referente|relacionado|de|do|da|no|na|com|e|estou|esta|meu|minha|o|a|tenho|ele|deu|quando)\\b`);

const ABERTURA_NA_FRASE = /\b(?:abre|abra|abrir|abrindo|registra|registre|registrar|cria|crie|criar|gera|gere|gerar|preciso(?: de)?|quero|queria|necessito(?: de)?)(?: (?:ai|la|aqui|pra mim|para mim|por favor|um|uma|outro|mais|novo|o|esse|este)){0,4} (?:chamado|ticket)\b(?! (?:numero |n |que |aberto|fechado|do dia)?\d)/;
const CHAMADO_PARA = /^(?:(?:um|outro|mais um|novo) )*(?:chamado|ticket) (?:ai |novo |urgente )?(?:para|pra|pro)\b/;
const CHAMOU_A_JAADE = /^(?:(?:oi|ola|opa|ei|e ai|bom dia|boa tarde|boa noite) )+ja{1,2}de\b|^jaade\b/;
const NEGA_OU_CONSULTA = /\bnao (?:quer|prec|abr|registr|cri|ger|consig|da|e |foi|tem|era)|\b(?:nem|quantos?|quais|qual|listar?|mostr[ae]r?|ver|consultar?|status|cancelar?|fechar?|encerrar?|relatorio)\b/;

function _miolo(texto) {
  let t = normalizar(texto);
  for (let i = 0; i < 6 && ABERTURA.test(t); i++) t = t.replace(ABERTURA, '');
  for (let i = 0; i < 6 && FECHO.test(t); i++) t = t.replace(FECHO, '');
  return t;
}

/** 'puro' = só o pedido; 'com_assunto' = o pedido já com o motivo; null = não é pedido de abertura. */
function pedidoDeChamado(texto) {
  const t = _miolo(texto);
  if (!t) return null;
  if (t.length <= 90 && PURO.test(t)) return 'puro';
  // "abrir o chamado 037620" ou "abrir a chamada de estoque" não é abertura nova.
  if (/\b(?:chamado|ticket) (?:numero |n )?\d/.test(t) || /\bchamada\b/.test(t)) return null;
  if (COM_ASSUNTO.test(t)) return 'com_assunto';
  // Tudo dito de uma vez ("abre um chamado aí pra Caieira, o usuário é o Elson..."): quem detalha é a Jaade.
  if (CHAMOU_A_JAADE.test(normalizar(texto))) return 'com_assunto';
  const antes = t.split(/\b(?:chamado|ticket)\b/)[0].trim().split(' ').slice(-5).join(' ');
  if (NEGA_OU_CONSULTA.test(antes)) return null;
  return ABERTURA_NA_FRASE.test(t) || CHAMADO_PARA.test(t) ? 'com_assunto' : null;
}

const PALAVRAS_DE_PEDIDO = new Set(('eu nos a o um uma dois duas outro outra mais novo nova quero queria preciso gostaria necessito vou vamos pode poderia ' +
  'abrir abri abra abre abertura registrar criar fazer falar conversar com de do da para pra no por favor mim aqui agora urgente suporte atendimento ' +
  'protheus totvs softexpert').split(' '));
const PALAVRAS_COMUNS = /^(?:chama|chamar|chamas|chamada|chamadas|chamando|chamou|chamei|chamem|camada|camadas|jade[a-z]+)$/; // parecidas, mas outra coisa
const VERBO_DE_ABERTURA = /^(?:abrir|abri|abra|abre|abertura|registrar|criar|fazer)$/;
const INDICA_PEDIDO = /^(?:novo|nova|outro|outra|mais|quero|queria|preciso|gostaria|necessito|urgente)$/;
function _distanciaMax(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return false;
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = i - 1;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return dp[b.length] <= max;
}
function _palavraProxima(palavras, alvo, max = 1) {
  return palavras.some(p => p.length >= Math.max(4, alvo.length - max) && _distanciaMax(p, alvo, max));
}
/**
 * Pedido de abertura, incluindo erro de digitação ou de transcrição ("abrir chamdo", "chamado urgente").
 * Usada para decidir quem atende e para começar; na dúvida leva à Jaade, que confirma com a pessoa.
 */
function parecePedidoDeChamado(texto) {
  if (pedidoDeChamado(texto)) return true;
  const norm = _miolo(texto);
  if (/^nao\b|\b(?:cancelar|cancela|fechar|fecha|encerrar|encerra|finalizar)\b/.test(norm)) return false; // "não quero abrir", "fechar chamado"
  if (!norm || norm.length > 65 || /\?/.test(String(texto || ''))) return false;
  if (/^(?:(?:oi|ola|bom dia|boa tarde|boa noite)\s+)?(?:(?:eu\s+)?(?:quero|queria|gostaria de|preciso)\s+)?(?:abrir\s+(?:um\s+)?chamado|falar\s+com\s+(?:a\s+)?jaade|jaade|chamado)$/.test(norm)) return true;
  // Uma palavra parecida com chamado/ticket/Jaade e, no resto, só palavras de pedido: "novo chamado do
  // cliente travou" é relato e "abrir o chamado 037620" é consulta.
  const palavras = norm.split(' ');
  if (palavras.length > 7) return false;
  const alvo = palavras.findIndex(p => !PALAVRAS_DE_PEDIDO.has(p) && !PALAVRAS_COMUNS.test(p) && (_palavraProxima([p], 'chamado', 2) || _palavraProxima([p], 'ticket', 1) || _palavraProxima([p], 'jaade', 1)));
  if (alvo < 0 || !palavras.every((p, k) => k === alvo || PALAVRAS_DE_PEDIDO.has(p))) return false;
  if (_palavraProxima([palavras[alvo]], 'jaade', 1)) return true;
  // "falar do chamado" e "dois chamados" citam chamado que já existe.
  if (palavras.some(p => VERBO_DE_ABERTURA.test(p))) return true;
  return palavras[alvo] !== 'chamados' && !palavras.some(p => /^(?:falar|conversar)$/.test(p)) && (palavras.length === 1 || palavras.some(p => INDICA_PEDIDO.test(p)));
}

// Escolha de menu ou de lista falada: "Um.", "Hum.", "a primeira opção", "quero a opção dois" → '1', '2'…
const NUMEROS = { zero: '0', um: '1', hum: '1', hun: '1', uma: '1', primeiro: '1', primeira: '1', dois: '2', duas: '2', segundo: '2', segunda: '2',
  tres: '3', terceiro: '3', terceira: '3', quatro: '4', quarto: '4', quarta: '4', cinco: '5', quinto: '5', quinta: '5', seis: '6', meia: '6', sete: '7', oito: '8', nove: '9', dez: '10' };
const ESCOLHA = /^(?:(?:e|eh|ah|entao|bom|ok|eu|quero|escolho|escolhi|seria|vou de|pode ser|vai ser|digito|digite|a|o|na|no|de|para|pra|opcao|numero|alternativa|item) )*([a-z]+|\d{1,2})(?: (?:opcao|alternativa|item|numero|da lista|mesmo|por favor))*$/;
/** Só quando a frase INTEIRA é a escolha; relato e nomes devolvem null. */
function escolhaFalada(texto) {
  const v = ESCOLHA.exec(normalizar(texto))?.[1];
  if (!v) return null;
  return /^\d/.test(v) ? String(Number(v)) : (Object.hasOwn(NUMEROS, v) ? NUMEROS[v] : null);
}

const CONFIRMA = /^(?:(?:sim|isso|ok|certo|perfeito|ta|esta|e) )*(?:sim|isso|isso mesmo|isso ai|certo|correto|tudo certo|tudo correto|perfeito|positivo|com certeza|claro|pode|pode sim|pode ser|(?:pode )?(?:abrir|abre|abra|confirmar|confirma|confirmo|confirmado|mandar|seguir|enviar)(?: (?:sim|(?:o |a |esse |este )?(?:chamado|abertura)))?)(?: (?:por favor|sim|mesmo|obrigado|obrigada))*$/;
/** "Sim, pode abrir o chamado", "está certo": só vale quando a pergunta em aberto é a confirmação. */
const confirmaAbertura = (texto) => CONFIRMA.test(normalizar(texto));

const CONSULTA_NUMERO_RE = /^(?:(?:oi|ola|bom dia|boa tarde|boa noite)(?: ja+de)?(?: tudo bem)? )?(?:(?:eu )?(?:quero|queria|gostaria de|preciso|pode) )?(?:(?:ver|consultar|saber(?: como esta)?|me (?:passar|mandar|informar|dizer)|como esta|status|situacao|andamento|detalhes?) (?:d[oe] )?)?(?:(?:o )?(?:chamado|protocolo|ticket|se) )(\d{3,10})(?: por favor)?$/;
const CONSULTA_LISTA_RE = /^(?:(?:oi|ola|bom dia|boa tarde|boa noite)(?: ja+de)?(?: tudo bem)? )?(?:(?:eu )?(?:quero|queria|gostaria de|preciso|pode) )?(?:(?:ver|consultar|listar|saber|me (?:passar|mandar|informar|dizer)) )?(?:quais sao )?(?:lista d[eo]s? |os? )?(?:meus chamados|meus protocolos|meus chamados em aberto|chamados em aberto|cade (?:o )?(?:meu )?(?:chamado|protocolo|numero)(?: do (?:meu )?chamado)?|numero do (?:meu )?chamado|status do (?:meu )?chamado|situacao do (?:meu )?chamado|andamento do (?:meu )?chamado|como esta (?:o )?meu chamado|consultar (?:meus )?chamados?)(?: por favor)?$/;
// Lista com cliente ou período ("me passa os chamados da Caieira", "chamados encerrados em novembro").
// Só este formato: "ticket médio", "protocolo da nota" e a lista geral continuam sendo do IA Command.
const CONSULTA_MES = '(?:janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)';
const CONSULTA_PERIODO = '(?:(?:(?:d[eo]|em|no|n?este|n?esse|n?esta|n?essa) )?(?:' + CONSULTA_MES + '(?: (?:de )?\\d{4})?|\\d{4}|hoje|ontem|(?:mes|ano|semana)(?: (?:passad[oa]|atual))?|ultim[oa] (?:mes|ano|semana)))';
const CONSULTA_CLIENTE = '(?:(?:d[aeo]s?|para|(?:do )?cliente) (?!(?:filial|filiais|nota|notas|pedido|pedidos|estoque|produto|produtos|erp|protheus)\\b)[a-z0-9 ]{2,40}?)';
const CONSULTA_FILTRADA_RE = new RegExp('^(?:(?:oi|ola|bom dia|boa tarde|boa noite)(?: ja+de)?(?: tudo bem)? )?' +
  '(?:(?:eu )?(?:quero|queria|gostaria de|preciso(?: de)?|pode) )?(?:(?:ver|consultar|listar|saber|(?:me )?(?:passar?|mandar?|informar?|mostrar?|dizer)) )?' +
  '(?:(?:quais|tem|existe|ha)(?: sao)? )?(?:(?:a|as|os|uma|d[ao]s?) )?(?:(?:lista|relacao|listagem) d[eo]s? )?' +
  '(?:meus |algum |alguns )?chamados?(?: (?:em aberto|abertos?|encerrados?|concluidos?|fechados?|finalizados?))?' +
  '(?: ' + CONSULTA_CLIENTE + ')?(?: ' + CONSULTA_PERIODO + ')?(?: por favor)?$');
const CONSULTA_TEM_FILTRO_RE = new RegExp('\\bchamados?\\b.* (?:' + CONSULTA_CLIENTE + '|' + CONSULTA_PERIODO + ')(?: por favor)?$');
const CONSULTA_BLOQUEIO_RE = /\b(?:quantos|quantidade|total|media|ranking|atraso|sla|por|faturamento|grafico|valor|erro|trava|travou|travando|carregando|lento|lenta|tela|portal|nao|rejeicao|abortou|aborta|abrir|abre|novo|cancelar|fechar)\b/;
/** Consulta pontual de chamado ("Consultar o chamado 037644"), lista curta ("meus chamados") ou lista com cliente/período. */
function ehConsultaChamado(texto) {
  const norm = normalizar(String(texto || '').replace(/#/g, ' '));
  if (!norm || norm.length > 120) return false;
  // Lista geral, sem "meus", continua sendo pergunta ao IA Command (regra de 27/12).
  if (/\blistar (?:os )?chamados em aberto$/.test(norm)) return false;
  if (norm.length <= 80 && (CONSULTA_NUMERO_RE.test(norm) || CONSULTA_LISTA_RE.test(norm))) return true;
  if (CONSULTA_BLOQUEIO_RE.test(norm.replace(/ por favor$/, ''))) return false;
  // Singular só com "algum": "chamado da nota fiscal" costuma ser relato, não lista.
  if (!/\b(?:chamados|algum chamado)\b/.test(norm)) return false;
  return CONSULTA_FILTRADA_RE.test(norm) && CONSULTA_TEM_FILTRO_RE.test(norm);
}

module.exports = { pedidoDeChamado, parecePedidoDeChamado, normalizar, escolhaFalada, confirmaAbertura, ehConsultaChamado };
