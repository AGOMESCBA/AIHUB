'use strict';

// Resposta falada → a mesma forma da resposta digitada. A transcrição devolve pontuação e números por
// extenso ("Sim.", "Um.", "Opção dois.", "Proteus."), que as perguntas de opção não reconhecem.
// Só mexe quando a fala INTEIRA é a resposta curta; relato e nomes passam iguais (só sem o ponto final).
const NUMEROS = { zero: '0', um: '1', uma: '1', primeiro: '1', primeira: '1', dois: '2', duas: '2', segundo: '2', segunda: '2',
  tres: '3', terceiro: '3', terceira: '3', quatro: '4', cinco: '5', seis: '6', meia: '6', sete: '7', oito: '8', nove: '9', dez: '10' };
const semAcento = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function textoFalado(texto) {
  const original = String(texto || '').trim();
  const t = semAcento(original).replace(/[^a-z0-9]+/g, ' ').trim();
  if (!t || original.length > 80) return original;
  const num = /^(?:(?:e|a|o)\s+)?(?:(?:opcao|numero|alternativa|item)\s+)?(?:numero\s+)?([a-z]+|\d{1,2})$/.exec(t);
  if (num) {
    if (/^\d/.test(num[1])) return num[1];
    if (Object.hasOwn(NUMEROS, num[1])) return NUMEROS[num[1]];
  }
  if (/^(?:(?:e\s+)?(?:no|na|o|em)\s+)?(?:totvs\s+)?prot[eh]{1,3}us$/.test(t)) return 'Protheus';
  if (/^(?:(?:e\s+)?(?:no|na|o|em)\s+)?soft\s?experte?$/.test(t)) return 'SoftExpert';
  if (/^(?:sim\s+)?(?:pode\s+)?(?:confirmar|confirma|confirmo|confirmado)(?:\s+(?:a\s+)?abertura|\s+(?:o\s+)?chamado)?$/.test(t)) return 'confirmar';
  if (/^(?:pode\s+|quero\s+)?cancel(?:ar|a|e)(?:\s+(?:a\s+)?abertura|\s+(?:o\s+)?chamado)?$/.test(t)) return 'cancelar';
  if (t.split(' ').length > 5) return original; // frase: relato fica como foi transcrito
  return original.replace(/[.!\s]+$/, '');
}

module.exports = { textoFalado };
