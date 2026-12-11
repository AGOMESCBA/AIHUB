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
  const fuso = /\d{1,2}:\d{2}(?::\d{2})?\s+(GMT|UTC|([+-])(\d{2})(\d{2}))$/i.exec(texto);
  if (fuso) {
    const tempo=Date.parse(texto);
    if (!Number.isFinite(tempo)) return null;
    if (!fuso[2]) return new Date(tempo).toISOString();
    const horas = Number(fuso[3]), minutos = Number(fuso[4]);
    if (horas > 23 || minutos > 59) return null;
    const deslocamento = (fuso[2] === '-' ? -1 : 1) * (horas * 60 + minutos);
    return `${new Date(tempo + deslocamento * 60000).toISOString().slice(0, -1)}${fuso[2]}${fuso[3]}:${fuso[4]}`;
  }
  return null;
}
function formatarPublicacao(data, dataHora) {
  const partes = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(data || ''));
  if (!partes) return '';
  const dia = `${partes[3]}/${partes[2]}/${partes[1]}`;
  const horario = extrairDataHora(dataHora);
  if (!horario || horario.slice(0, 10) !== data) return dia;
  const offset = /(Z|[+-]\d{2}:?\d{2})$/i.exec(horario)?.[0];
  const fuso = offset?.toUpperCase() === 'Z' ? 'UTC' : offset ? `UTC${offset}` : 'fuso não informado';
  return `${dia}, ${horario.slice(11, 16)} (${fuso})`;
}

module.exports={extrairDataHora,formatarPublicacao};
