'use strict';

// Mantém o horário e o deslocamento informados pela fonte, sem presumir fuso.
function extrairDataHora(valor) {
  const texto=String(valor || '').trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?$/i.test(texto)) {
    const [hora,minuto]=texto.slice(11,16).split(':').map(Number);
    if(hora>23||minuto>59||Number.isNaN(Date.parse(texto))) return null;
    return texto;
  }
  // RSS costuma usar RFC 822; só converte quando a própria fonte informa fuso.
  if (/\d{1,2}:\d{2}(?::\d{2})?\s+(?:GMT|UTC|[+-]\d{4})$/i.test(texto)) {
    const tempo=Date.parse(texto);
    return Number.isFinite(tempo)?new Date(tempo).toISOString():null;
  }
  return null;
}
module.exports={extrairDataHora};
