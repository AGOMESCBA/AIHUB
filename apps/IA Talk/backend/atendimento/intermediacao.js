'use strict';

// Intermediação pelo WhatsApp do consultor — J2A Consultoria (Jaade F07, desligada por padrão).
//
// Cliente → número da empresa → IA Talk → WhatsApp do consultor responsável (encaminhamento).
// Consultor → número da empresa → IA Talk → cliente (resposta) ou histórico (nota interna).
//
// Regra de ouro: nada vai ao cliente por suposição. A conversa de destino só é identificada por
//   1. citação de uma mensagem que o Talk encaminhou a ESTE consultor (correlação pelo ID do WhatsApp), ou
//   2. código explícito: o protocolo da conversa (#123 ou #2026-000123).
// Nunca pela "última conversa" nem por haver um só atendimento. Sem identificação, com código que não é
// dele, ambíguo ou conflitante → bloqueia e responde ao consultor como fazer (ou usar o portal).
//
// Nota interna x resposta (mecanismo explícito, contrato v1.1 §6 e decisão D2):
//   #<protocolo> texto  → resposta ao cliente
//   !<protocolo> texto  → nota interna (só no histórico, nunca ao cliente)
//   citando a mensagem do cliente: "texto" → resposta; "!texto" → nota interna
//   citando o aviso de início ou de transferência → nota interna (aviso não é mensagem do cliente);
//     com "#" explícito citando um aviso → bloqueado (sinais conflitantes; auditoria C7.1)
//   marcador fora do formato ("#45: texto", "#2026- texto") → bloqueado, nunca segue pela citação (C7.2)
// Este módulo só interpreta o texto e monta os textos; validações e envio ficam em servico.js.

const MARCA = /^\s*([#!])\s*(\d{4}-\d{1,6}|\d{1,6})(?=\s|$)\s*([\s\S]*)$/;
const NOTA_CITANDO = /^\s*!\s*([\s\S]*)$/;
// Começa como marcador ("#…", ou "!" seguido de número/#/-) mas não está no formato exato: "#45: oi",
// "#45, oi", "#2026- oi", "# oi", "!45: nota". Auditoria C7.2: nunca ignorar o marcador e seguir
// pela citação (a intenção pode ser outro atendimento): bloqueia e orienta.
const PARECE_MARCADOR = /^\s*(#|!\s*[#\d-])/;
const LISTA_MAXIMA = 10;

/**
 * Interpreta o texto do consultor.
 * @param {string} texto
 * @returns {{marca: '#'|'!'|null, codigo: string|null, corpo: string, malformado?: true}} marca '#' = ao
 *   cliente, '!' = nota. Sem código, marca '!' só quando o texto começa com "!" (vale com citação).
 *   malformado: começa como marcador fora do formato (pontuação colada, código incompleto): bloquear.
 */
function interpretar(texto) {
  const t = String(texto || '');
  const m = t.match(MARCA);
  if (m) return { marca: m[1], codigo: m[2], corpo: m[3].trim() };
  if (PARECE_MARCADOR.test(t)) return { marca: t.trim()[0], codigo: null, corpo: t.trim(), malformado: true };
  const n = t.match(NOTA_CITANDO);
  if (n) return { marca: '!', codigo: null, corpo: n[1].trim() };
  return { marca: null, codigo: null, corpo: t.trim() };
}

/**
 * O código digitado corresponde ao protocolo? "2026-000123" exige igualdade; "123"/"000123" compara o
 * número do ano (pode coincidir com outro ano: quem chama trata mais de um resultado como ambíguo).
 */
function protocoloConfere(protocolo, codigo) {
  const p = String(protocolo || '');
  const c = String(codigo || '');
  if (!p || !c) return false;
  if (c.includes('-')) return p === c;
  const numero = p.split('-').pop();
  return /^\d+$/.test(numero) && Number(numero) === Number(c);
}

const curto = (protocolo) => String(Number(String(protocolo).split('-').pop()) || protocolo);

/** Linha de cada atendimento do consultor na ajuda (o consultor vê só os dele). */
function listaDeAtendimentos(conversas) {
  if (!conversas.length) return 'Você não tem atendimentos abertos pelo WhatsApp.';
  const linhas = conversas.slice(0, LISTA_MAXIMA).map(c => `#${curto(c.protocolo)} — ${c.contato_nome || 'cliente sem nome'}`);
  if (conversas.length > LISTA_MAXIMA) linhas.push(`… e mais ${conversas.length - LISTA_MAXIMA} no portal.`);
  return `Seus atendimentos:\n${linhas.join('\n')}`;
}

/** Mensagem ao consultor quando nada foi enviado ao cliente. */
function textoBloqueio(motivo, conversas) {
  return [`⚠️ Não enviei ao cliente: ${motivo}`,
    'Para responder: cite a mensagem do cliente, ou escreva #protocolo e o texto (ex.: #123 Bom dia).',
    'Para nota interna (não vai ao cliente): !protocolo e o texto, ou "!" citando a mensagem.',
    listaDeAtendimentos(conversas), 'Se preferir, use o portal do IA Talk.'].join('\n');
}

/** Encaminhamento de uma mensagem do cliente ao consultor (sem anexo: só o aviso de que existe). */
function textoEncaminhado({ protocolo, nome, texto, tipo }) {
  const corpo = tipo && tipo !== 'texto'
    ? `enviou um arquivo (${tipo}).${texto ? ` Legenda: ${texto}` : ''} Veja no portal do IA Talk.`
    : texto || '(mensagem sem texto)';
  return `#${curto(protocolo)} ${nome || 'Cliente'}: ${corpo}`;
}

/** Início do atendimento pelo WhatsApp (ao assumir). */
function textoInicio({ protocolo, nome }) {
  return [`Você está com o atendimento #${curto(protocolo)} (${nome || 'cliente sem nome'}).`,
    'As mensagens do cliente chegarão aqui com esse código. Responda citando a mensagem dele ou com #' + curto(protocolo) + ' texto.',
    'Nota interna: !' + curto(protocolo) + ' texto. Arquivos e histórico completo: portal do IA Talk.'].join('\n');
}

module.exports = { interpretar, protocoloConfere, curto, listaDeAtendimentos, textoBloqueio, textoEncaminhado, textoInicio, LISTA_MAXIMA };
