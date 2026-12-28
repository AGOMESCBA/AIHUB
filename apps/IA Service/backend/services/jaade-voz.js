'use strict';

// Resposta falada → a mesma forma da resposta digitada. A transcrição devolve pontuação e números por
// extenso ("Sim.", "Um.", "Opção dois.", "Proteus."), que as perguntas de opção não reconhecem.
// Só mexe quando a fala INTEIRA é a resposta curta; relato e nomes passam iguais (só sem o ponto final).
const { escolhaFalada } = require('../../../../packages/frases-chamado');
const semAcento = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function textoFalado(texto) {
  const original = String(texto || '').trim();
  const t = semAcento(original).replace(/[^a-z0-9]+/g, ' ').trim();
  if (!t || original.length > 80) return original;
  const num = escolhaFalada(original);
  if (num) return num;
  const sis = t.replace(/^(?:(?:e|eh|foi|acho que|aconteceu|seria|quero|no|na|o|do|em|sistema|totvs) )+/, '');
  if (/^(?:pro ?t[eh]{1,3}[uo]s|totvs)$/.test(sis)) return 'Protheus';
  if (/^soft ?expert[es]?$/.test(sis)) return 'SoftExpert';
  if (/^(?:sim\s+)?(?:pode\s+)?(?:confirmar|confirma|confirmo|confirmado)(?:\s+(?:a\s+)?abertura|\s+(?:o\s+)?chamado)?$/.test(t)) return 'confirmar';
  if (/^(?:pode\s+|quero\s+)?cancel(?:ar|a|e)(?:\s+(?:a\s+)?abertura|\s+(?:o\s+)?chamado)?$/.test(t)) return 'cancelar';
  if (t.split(' ').length > 5) return original; // frase: relato fica como foi transcrito
  return original.replace(/[.!\s]+$/, '');
}

// Nome de cliente ou usuário falado: tira o começo da frase ("o cliente é a…", "é para o…") e junta sigla
// soletrada ("jota dois a" → "J2A"). Só para as etapas que pesquisam nome.
const DIGITOS = { um: '1', dois: '2', tres: '3', quatro: '4', cinco: '5', seis: '6', sete: '7', oito: '8', nove: '9' };
function nomeFalado(texto) {
  const original = String(texto || '').trim();
  const nome = original
    .replace(/(^|\s)(jota|[a-z])[\s.-]+(um|dois|tr[eê]s|quatro|cinco|seis|sete|oito|nove|\d)[\s.-]+([a-z])(?=$|[\s.,])/gi,
      (_, ini, l, n, fim) => ini + (/^jota$/i.test(l) ? 'J' : l.toUpperCase()) + (DIGITOS[semAcento(n)] || n) + fim.toUpperCase())
    .replace(/^(?:(?:é|e|eh|seria|quero|procur[ae]r?|busc[ae]r?|pesquis[ae]r?|abrir|para|pra|pro)\s+)*(?:(?:o|a|ao|à)\s+)?(?:(?:nome\s+d[oa]\s+)?(?:cliente|empresa|usu[aá]rio|usu[aá]ria|solicitante|pessoa)\s*[,:]?\s+)?(?:(?:é|se chama|chama-se)\s+)?(?:(?:o|a)\s+)?(?=\S{2})/i, '')
    .replace(/[.!\s]+$/, '');
  return nome || original;
}

module.exports = { textoFalado, nomeFalado };
