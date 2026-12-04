'use strict';
const database = require('../database');
module.exports = {
  id: 'ia-service.noticias', nome: 'Notícias de sistemas',
  descricao: 'Busca notícias nas fontes ativas e envia avisos configurados.', idempotente: true, timeoutMs: 2 * 60 * 60 * 1000,
  preparar() {
    try { database.getDB(); } catch (_) { database.abrirDBSemMigrar(); }
    const pendentes = database.migracoesPendentes();
    if (pendentes.length) throw new Error(`Banco do IA Service com migrações pendentes: ${pendentes.join(', ')}.`);
  },
  instancias() {
    const agora = new Date().toISOString();
    return database.getDB().prepare('SELECT empresa_id, proxima_em FROM noticias_agenda WHERE ativa=1').all().map(r => ({
      instancia: String(r.empresa_id), devida: !!r.proxima_em && r.proxima_em <= agora, devidaDesde: r.proxima_em, proximaEm: r.proxima_em,
    }));
  },
  empresaDaInstancia(i) { return Number(i) || null; },
  instanciaValida(i) { return /^\d+$/.test(String(i)) && !!database.getDB().prepare('SELECT 1 FROM noticias_agenda WHERE empresa_id=?').get(Number(i)); },
  async executar(i, { origem } = {}) {
    const empresa = Number(i);
    const agenda = require('../services/noticias-agenda-service');
    const antes = agenda.obter(empresa);
    const resultado = await agenda.executar(empresa);
    if (origem !== 'manual') {
      if (antes.ativa) database.getDB().prepare('UPDATE noticias_agenda SET proxima_em=? WHERE empresa_id=? AND ativa=1 AND proxima_em=?')
        .run(require('../services/noticias-horarios').calcular(antes), empresa, antes.proximaEm);
    }
    const erros = resultado.resultados.flatMap(r => r.erros || []).concat(resultado.envios.erros);
    return { resultado: erros.length ? 'aviso' : 'ok', resumo: { fontes: resultado.resultados.length, erros, enviosProcessados: resultado.envios.processados } };
  },
};
