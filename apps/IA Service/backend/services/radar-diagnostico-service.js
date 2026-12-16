'use strict';

const { getDB } = require('../database');
const analise = require('./analise-log-service');
const incidentes = require('./radar-incidentes-service');
const ativos = new Map();
const erros = new Map();

function consultar(empresa, fonte, id, iniciar = false) {
  const db = getDB();
  const registro = db.prepare(`SELECT o.id, o.linha, o.mensagem, o.pilha_json, o.metadados_json,
    o.diagnostico_json, o.assinatura, a.sha256 FROM radar_log_ocorrencias o
    JOIN radar_log_anexos a ON a.id=o.anexo_id JOIN radar_log_emails m ON m.id=a.email_id
    WHERE m.empresa_id=? AND m.fonte_id=? AND o.id=?`).get(empresa, fonte, id);
  if (!registro) throw Object.assign(new Error('Ocorrência indisponível.'), { radar:true });
  if (registro.diagnostico_json) return JSON.parse(registro.diagnostico_json);
  const incidente = incidentes.consultar(empresa, fonte, id);
  const chave = incidente.codigo;
  const buscar = db.prepare(`SELECT o.diagnostico_json FROM radar_log_ocorrencias o
    JOIN radar_log_anexos a ON a.id=o.anexo_id JOIN radar_log_emails m ON m.id=a.email_id
    WHERE m.empresa_id=? AND m.fonte_id=? AND o.id=?`);
  for (const anterior of incidente.analisadas) {
    const salvo = JSON.parse(buscar.get(empresa,fonte,anterior).diagnostico_json);
    if (salvo.incidente === chave && salvo.estado === 'concluido') return { ...salvo, reutilizadoDe:anterior };
  }
  if (ativos.has(chave)) return { estado:'analisando' };
  if (!iniciar) return erros.get(chave) || { estado:'pendente' };
  if (ativos.size >= 4 || [...ativos.values()].filter(e=>e === empresa).length >= 2) {
    return { estado:'falha', erro:'Há outras análises em andamento. Aguarde e tente novamente.' };
  }
  erros.delete(chave);
  ativos.set(chave, empresa);
  // A consulta HTTP retorna imediatamente. Só o POST explícito inicia uma análise.
  Promise.resolve().then(() => analise.analisarOcorrencia(empresa, registro)).then(resultado => {
    const dados = JSON.stringify({ estado:'concluido', incidente:chave, data:new Date().toISOString(), analise:resultado });
    const gravado = db.prepare(`UPDATE radar_log_ocorrencias SET diagnostico_json=?
      WHERE id=? AND assinatura=? AND linha=? AND diagnostico_json IS NULL AND anexo_id IN (
        SELECT a.id FROM radar_log_anexos a JOIN radar_log_emails m ON m.id=a.email_id
        WHERE m.empresa_id=? AND m.fonte_id=? AND a.sha256=?)`)
      .run(dados, registro.id, registro.assinatura, registro.linha, empresa, fonte, registro.sha256);
    if (!gravado.changes) throw new Error('Ocorrência alterada.');
  }).catch(e => {
    if (erros.size >= 100) erros.delete(erros.keys().next().value);
    erros.set(chave, { estado:'falha', erro:e.radar ? e.message : 'Não foi possível concluir a análise. Tente novamente.' });
  }).finally(() => ativos.delete(chave));
  return { estado:'analisando' };
}

module.exports = { consultar };
