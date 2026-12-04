'use strict';
function validar(tipo, horario, timezone) {
  const tz = String(timezone || 'America/Manaus');
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(); } catch (_) { throw new Error('Fuso horário inválido.'); }
  if (!['intervalo', 'daily', 'weekly', 'monthly'].includes(tipo)) throw new Error('Recorrência inválida.');
  if (tipo === 'intervalo') return { timezone: tz, horario: {} };
  if (!Array.isArray(horario?.times) || (horario.weekdays !== undefined && !Array.isArray(horario.weekdays))) throw new Error('Horários inválidos.');
  const times = [...new Set(horario.times)].sort();
  if (!times.length || times.length > 10 || times.some(x => typeof x !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(x))) throw new Error('Horários inválidos.');
  const weekdays = [...new Set((horario?.weekdays || []).map(Number))];
  if (tipo === 'weekly' && (!weekdays.length || weekdays.some(d => !Number.isInteger(d) || d < 0 || d > 6))) throw new Error('Dias da semana inválidos.');
  const month_day = Number(horario?.month_day || 1);
  if (tipo === 'monthly' && (!Number.isInteger(month_day) || month_day < 1 || month_day > 31)) throw new Error('Dia do mês inválido.');
  return { timezone: tz, horario: { times, weekdays, month_day } };
}
function calcular(config, from = new Date()) {
  if (config.tipo === 'intervalo') return new Date(from.getTime() + config.intervaloMinutos * 60000).toISOString();
  const f = new Intl.DateTimeFormat('en-US', { timeZone: config.timezone, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23' });
  function partes(date) { return Object.fromEntries(f.formatToParts(date).filter(x => x.type !== 'literal').map(x => [x.type, Number(x.value)])); }
  function offset(date) { const p = partes(date); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - date.getTime(); }
  function utc(y, m, d, h, min) {
    const base = Date.UTC(y, m - 1, d, h, min); let date = new Date(base);
    date = new Date(base - offset(date)); date = new Date(base - offset(date));
    const p = partes(date);
    return p.year === y && p.month === m && p.day === d && p.hour === h && p.minute === min ? date : null;
  }
  const hoje = partes(from);
  for (let i = 0; i <= 370; i++) {
    const dia = new Date(Date.UTC(hoje.year, hoje.month - 1, hoje.day + i));
    const y = dia.getUTCFullYear(), m = dia.getUTCMonth() + 1, d = dia.getUTCDate();
    if (config.tipo === 'weekly' && !config.horario.weekdays.includes(dia.getUTCDay())) continue;
    if (config.tipo === 'monthly' && d !== Math.min(config.horario.month_day, new Date(Date.UTC(y, m, 0)).getUTCDate())) continue;
    for (const hora of config.horario.times) {
      const [h, min] = hora.split(':').map(Number); const candidato = utc(y, m, d, h, min);
      if (candidato && candidato > from) return candidato.toISOString();
    }
  }
  throw new Error('Não foi possível calcular a próxima execução.');
}
module.exports = { validar, calcular };
