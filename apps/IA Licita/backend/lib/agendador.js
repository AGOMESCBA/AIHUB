'use strict';

// J2A Consultoria — Cálculo determinístico de próxima execução para agendamentos do IA Licita.

function toSqliteUtc(date) {
  return new Date(date.getTime()).toISOString().replace('T', ' ').slice(0, 19);
}

function normalizarHorarios(lista) {
  const validos = [];
  for (const h of Array.isArray(lista) ? lista : []) {
    const m = String(h || '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) continue;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      validos.push(`${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`);
    }
  }
  return Array.from(new Set(validos)).sort();
}

function calcularProximaExecucao(agendamento, referencia = new Date()) {
  const ref = referencia instanceof Date ? referencia : new Date(referencia);
  const diasPermitidos = Array.isArray(agendamento.dias_semana) && agendamento.dias_semana.length > 0
    ? new Set(agendamento.dias_semana.map(Number))
    : new Set([0, 1, 2, 3, 4, 5, 6]);

  if (agendamento.modo_frequencia === 'intervalo') {
    const horas = Math.max(1, Math.min(24, Number(agendamento.intervalo_horas) || 4));
    const cand = new Date(ref.getTime() + horas * 3600 * 1000);
    for (let i = 0; i < 8; i += 1) {
      if (diasPermitidos.has(cand.getDay())) return toSqliteUtc(cand);
      cand.setDate(cand.getDate() + 1);
      cand.setHours(8, 0, 0, 0);
    }
    return toSqliteUtc(cand);
  }

  const horarios = normalizarHorarios(agendamento.horarios);
  const listaHorarios = horarios.length > 0 ? horarios : ['08:00'];

  for (let offset = 0; offset <= 8; offset += 1) {
    const baseDia = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() + offset, 0, 0, 0, 0);
    if (!diasPermitidos.has(baseDia.getDay())) continue;
    for (const hm of listaHorarios) {
      const [hh, mm] = hm.split(':').map(Number);
      const cand = new Date(baseDia.getFullYear(), baseDia.getMonth(), baseDia.getDate(), hh, mm, 0, 0);
      if (cand.getTime() > ref.getTime() + 1000) {
        return toSqliteUtc(cand);
      }
    }
  }
  return toSqliteUtc(new Date(ref.getTime() + 24 * 3600 * 1000));
}

module.exports = {
  toSqliteUtc,
  normalizarHorarios,
  calcularProximaExecucao,
};
