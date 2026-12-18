'use strict';

// Proteção de credenciais no texto livre da Jaade — J2A Consultoria (P2.2-A/B, 17/12/2026).
// Função pura, sem banco. Usada antes do orquestrador, antes de gravar (relato, campos, histórico,
// resposta), na resposta ao contato e na leitura pelo analista (registros antigos).
//
// Regras:
// 1. Credencial com rótulo (senha, token, api_key, secret, PIN, OTP, código...): some o rótulo e o valor
//    inteiro. Com separador explícito (":", "=", "#", "-", "é") qualquer valor é protegido, sem limite de
//    tamanho e sem parar em vírgula ou ponto e vírgula; entre aspas vai até a aspa de fechamento (ou fim
//    da linha). Sem separador, só valor com dígito, símbolo, duas maiúsculas seguidas ou minúscula
//    seguida de maiúscula (não apaga "senha expirada"). O valor termina no espaço (a barra vertical
//    colada faz parte dele; campos separados por " | " com espaços ficam inequívocos).
//    "Authorization: Bearer x" leva o token junto.
// 2. E-mail.
// 3. Sequência longa (32+) sem rótulo com cara de segredo (token, hash, chave de API): ver aleatorio().
//    Só dígitos fica (chave da NF-e com 44 algarismos), assim como NFe/CTe/MDFe seguidos de 44 dígitos.
// A marca não contém o nome da credencial e nenhuma regra casa com ela: aplicar de novo não muda nada
// (o relato confirmado não muda na restauração).

const MARCA = '[dado protegido]';
const EMAIL = '[e-mail oculto]';

const ROTULO = String.raw`(?:senha|password|passwd|pwd|pass|token|api[\s_-]?key|apikey|chave\s+(?:de\s+)?api|chave\s+secreta|client[\s_-]?secret|secret|segredo|access[\s_-]?key|bearer|authorization|pin|otp|passcode|c[oó]digo(?:\s+(?:de\s+)?(?:verifica[cç][aã]o|acesso|seguran[cç]a))?)`;
const QUALIFICADOR = String.raw`(?:\s+[\p{L}\d_.-]{1,30}){0,3}?`;
const SEPARADOR = String.raw`(?:\s*[:=#]\s*|\s*-\s*|\s+(?:é|eh|is)\s+)`;
// P2.2-D: só as marcas desta proteção (seguidas de espaço, fim ou pontuação) não são valor; qualquer
// outro começo — inclusive "[" — é valor. Sem aspas o valor vai até o espaço, levando "|" junto
// ("abc|FIMDEF" é ambíguo: na dúvida, não devolve o possível segredo). Entre aspas vai até a aspa de
// fechamento e o que estiver colado nela; aspa sem fechamento vai até o fim da linha.
const NAO_MARCA = String.raw`(?!(?:\[dado protegido\]|\[e-mail oculto\])(?=[\s.,;:!?)]|$))`;
const VALOR_EXPLICITO = String.raw`${NAO_MARCA}(?:(?:bearer|basic)\s+)?(?:(?:"[^"\r\n]*"|'[^'\r\n]*'|“[^”\r\n]*”)\S*|["'“][^\r\n]*|\S+)`;
// Sem separador: o valor é capturado e decidido em suspeito() (sem a flag i, que faria \p{Lu} casar minúscula).
const VALOR_IMPLICITO = String.raw`${NAO_MARCA}(\S+)`;

const CREDENCIAL = new RegExp(String.raw`(?<![\p{L}\d_])${ROTULO}(?:${QUALIFICADOR}${SEPARADOR}${VALOR_EXPLICITO}|\s+${VALOR_IMPLICITO})`, 'giu');
const ENDERECO = /[\w.%+-]+@[\w.-]+\.[a-z]{2,}/giu;
const LONGO = /(?<![\p{L}\d_+=.-])[A-Za-z0-9_+=.-]{32,}(?![\p{L}\d_+=-])/gu;
const SUSPEITO = /[\d@#$%&*+=_/\\~^!?|[\]{}<>]|\p{Ll}\S*\p{Lu}|\p{Lu}{2}/u;
const FISCAL = /^(?:NFe|NFCe|CTe|CTeOS|MDFe)?\d{44}$/i;

// Sequência longa com cara de segredo: letra com dígito, alguma maiúscula ou bloco único sem separador.
// Nome de arquivo/rotina em minúsculas com "_", "." ou "-" fica (informação do relato).
const aleatorio = t => /[A-Za-z]/.test(t) && (/\d/.test(t) || /[A-Z]/.test(t) || !/[_.-]/.test(t));

function protegerTexto(texto) {
  return String(texto ?? '')
    .replace(CREDENCIAL, (todo, implicito) => (implicito === undefined || SUSPEITO.test(implicito) ? MARCA : todo))
    .replace(ENDERECO, EMAIL)
    .replace(LONGO, t => (aleatorio(t) && !FISCAL.test(t) ? MARCA : t));
}

/** Protege os textos de um objeto simples (campos do rascunho). Não toca em números, datas ou chaves. */
function protegerCampos(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, typeof v === 'string' ? protegerTexto(v) : v]));
}

module.exports = { protegerTexto, protegerCampos, MARCA };
