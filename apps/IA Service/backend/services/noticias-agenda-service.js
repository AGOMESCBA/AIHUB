'use strict';
const database = require('../database');
const coleta = require('./noticias-coleta-service');
const fontes = require('../repositories/noticias-fontes-repository');
const iatalk = require('./iatalk-envio-service');
const horarios = require('./noticias-horarios');
const crypto = require('crypto');
const chaves = require('../../../IAHUB/backend/central-apis/chaves');
const iaCommand = require('../../../../packages/ia-command-cliente');

const { formatarPublicacao } = require('./noticias-data-publicacao');

function textoLegado(item) {
  const data = formatarPublicacao(item.publicada_em, item.publicada_data_hora);
  return ['📰 *Notícia de sistema*', item.titulo, data && `Publicado em ${data}`, item.url].filter(Boolean).join('\n');
}

function obter(empresaId) {
  const row = database.getDB().prepare('SELECT * FROM noticias_agenda WHERE empresa_id=?').get(empresaId);
  return row ? { ativa: !!row.ativa, intervaloMinutos: row.intervalo_minutos, proximaEm: row.proxima_em, destinatarios: JSON.parse(row.destinatarios_json), grupos: JSON.parse(row.grupos_json), talkModelo: row.talk_modelo === 'msg_iaservice_noticia', talkGrupos: JSON.parse(row.talk_grupos_json), tipo: row.schedule_tipo, horario: JSON.parse(row.schedule_json), timezone: row.timezone }
    : { ativa: false, intervaloMinutos: 1440, proximaEm: null, destinatarios: [], grupos: [], talkModelo: false, talkGrupos: [], tipo: 'intervalo', horario: {}, timezone: 'America/Manaus' };
}
function salvar(empresaId, dados) {
  const minutos = Number(dados.intervaloMinutos);
  if (typeof dados.ativa !== 'boolean' || !Number.isInteger(minutos) || minutos < 60 || minutos > 43200) throw new Error('Agendamento inválido: intervalo deve ser de 60 a 43200 minutos.');
  if (!Array.isArray(dados.destinatarios) || dados.destinatarios.length > 30) throw new Error('Lista de destinatários inválida.');
  if (!Array.isArray(dados.grupos) || dados.grupos.length > 30 || dados.grupos.some(g => typeof g !== 'string' || !g || g.length > 100)) throw new Error('Lista de grupos inválida.');
  const grupos = [...new Set(dados.grupos)];
  const anterior = obter(empresaId);
  const talkModelo = dados.talkModelo === undefined ? anterior.talkModelo : dados.talkModelo;
  const talkGrupos = dados.talkGrupos === undefined ? anterior.talkGrupos : dados.talkGrupos;
  if (typeof talkModelo !== 'boolean' || !Array.isArray(talkGrupos) || talkGrupos.length > 30 || talkGrupos.some(g => typeof g !== 'string' || !/^[a-z0-9][a-z0-9_-]{1,59}$/.test(g))) throw new Error('Configuração dos grupos do IA Talk inválida.');
  if (talkGrupos.length && !talkModelo) throw new Error('Ative o modelo de notícias do IA Talk para enviar a grupos do WhatsApp.');
  const tipo = dados.tipo || 'intervalo';
  const calendario = horarios.validar(tipo, dados.horario || {}, dados.timezone);
  const telefones = new Set();
  const destinatarios = dados.destinatarios.map(d => {
    const nome = String(d.nome || '').trim().slice(0, 100);
    const telefone = String(d.telefone || '').replace(/\D/g, '');
    if (!nome || !/^\d{12,15}$/.test(telefone) || telefones.has(telefone)) throw new Error('Destinatário inválido ou duplicado: informe nome e telefone com DDI e DDD.');
    telefones.add(telefone); return { nome, telefone };
  });
  const agora = new Date();
  const proxima = dados.ativa ? horarios.calcular({ tipo, intervaloMinutos: minutos, ...calendario }, agora) : null;
  database.getDB().prepare(`INSERT INTO noticias_agenda (empresa_id, ativa, intervalo_minutos, proxima_em, destinatarios_json, atualizado_em, grupos_json, schedule_tipo, schedule_json, timezone, talk_modelo, talk_grupos_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(empresa_id) DO UPDATE SET ativa=excluded.ativa, intervalo_minutos=excluded.intervalo_minutos, proxima_em=excluded.proxima_em, destinatarios_json=excluded.destinatarios_json, grupos_json=excluded.grupos_json, schedule_tipo=excluded.schedule_tipo, schedule_json=excluded.schedule_json, timezone=excluded.timezone, talk_modelo=excluded.talk_modelo, talk_grupos_json=excluded.talk_grupos_json, atualizado_em=excluded.atualizado_em`)
    .run(empresaId, dados.ativa ? 1 : 0, minutos, proxima, JSON.stringify(destinatarios), agora.toISOString(), JSON.stringify(grupos), tipo, JSON.stringify(calendario.horario), calendario.timezone, talkModelo ? 'msg_iaservice_noticia' : '', JSON.stringify([...new Set(talkGrupos)]));
  return obter(empresaId);
}
async function enviarPendentes(empresaId, { enviar = iatalk.enviarParaPessoas, enviarModelo = iatalk.enviarNoticiaModelo } = {}) {
  const db = database.getDB();
  const { normalizar } = fontes.catalogoSistemas(empresaId);
  recuperarPessoasOrfas(empresaId);
  const pendentes = db.prepare(`SELECT e.registro_id, e.hash, e.telefone, r.titulo, r.url, r.publicada_em, r.publicada_data_hora, r.assunto, r.hash AS hash_atual, f.sistema
    FROM noticias_envios e JOIN noticias_registros r ON r.id=e.registro_id AND r.empresa_id=e.empresa_id JOIN noticias_fontes f ON f.id=r.fonte_id AND f.empresa_id=r.empresa_id
    WHERE e.empresa_id=? AND e.situacao='pendente' ORDER BY e.registro_id LIMIT 100`).all(empresaId);
  const claim = db.prepare("UPDATE noticias_envios SET situacao='enviando', atualizado_em=? WHERE empresa_id=? AND registro_id=? AND hash=? AND telefone=? AND situacao='pendente'");
  const update = db.prepare("UPDATE noticias_envios SET situacao=?, mensagem_id=?, erro=?, atualizado_em=? WHERE empresa_id=? AND registro_id=? AND hash=? AND telefone=? AND situacao='enviando'");
  const erros = [];
  for (const p of pendentes) {
    const config = obter(empresaId);
    if (!config.ativa) break;
    if (!claim.run(new Date().toISOString(), empresaId, p.registro_id, p.hash, p.telefone).changes) continue;
    const pessoa = config.destinatarios.find(d => d.telefone === p.telefone);
    if (!pessoa || p.hash !== p.hash_atual || p.assunto !== 'tecnico') {
      update.run('cancelado', null, 'Destinatário removido ou notícia substituída.', new Date().toISOString(), empresaId, p.registro_id, p.hash, p.telefone);
      continue;
    }
    try {
      const texto = textoLegado(p);
      const d = config.talkModelo
        ? await enviarModelo(empresaId, { tipo: 'telefone', numero: `+${p.telefone}` }, { id: p.registro_id, titulo: p.titulo, sistema: normalizar(p.sistema), url: p.url, publicadaEm: p.publicada_em, publicadaDataHora: p.publicada_data_hora }, `noticia-${p.registro_id}-${p.hash}-${p.telefone}`.slice(0, 128))
        : (await enviar(empresaId, [pessoa], texto, { chaveBase: `noticia-${p.registro_id}-${p.hash}`, origem: 'iaservice-noticias' })).destinatarios?.[0];
      if (!d?.mensagemId) {
        const erro = d?.erro || 'Mensagem recusada.';
        update.run('recusada', null, erro, new Date().toISOString(), empresaId, p.registro_id, p.hash, p.telefone);
        erros.push(erro); continue;
      }
      update.run('aceita', d.mensagemId, null, new Date().toISOString(), empresaId, p.registro_id, p.hash, p.telefone);
    } catch (err) {
      if (err.status >= 400 && err.status < 500) { update.run('recusada', null, String(err.message).slice(0, 1000), new Date().toISOString(), empresaId, p.registro_id, p.hash, p.telefone); erros.push(err.message); continue; }
      update.run('incerto', null, String(err.message).slice(0, 1000), new Date().toISOString(), empresaId, p.registro_id, p.hash, p.telefone);
      erros.push(err.message); break;
    }
  }
  const grupos = await enviarGruposPendentes(empresaId);
  const gruposTalk = await enviarGruposTalkPendentes(empresaId, { enviar: enviarModelo });
  return { processados: pendentes.length, gruposProcessados: grupos.processados + gruposTalk.processados, erros: erros.concat(grupos.erros, gruposTalk.erros) };
}
async function sincronizarEntregas(empresaId, { consultar = iatalk.situacaoDasMensagens } = {}) {
  const db = database.getDB();
  recuperarPessoasOrfas(empresaId);
  recuperarGruposOrfaos(empresaId);
  recuperarGruposTalkOrfaos(empresaId);
  const rows = db.prepare("SELECT mensagem_id FROM (SELECT mensagem_id, atualizado_em FROM noticias_envios WHERE empresa_id=? AND mensagem_id IS NOT NULL AND situacao NOT IN ('lida','falhou') UNION ALL SELECT mensagem_id, atualizado_em FROM noticias_envios_talk_grupos WHERE empresa_id=? AND mensagem_id IS NOT NULL AND situacao NOT IN ('lida','falhou')) GROUP BY mensagem_id ORDER BY MIN(atualizado_em) LIMIT 60").all(empresaId, empresaId);
  if (!rows.length) return { consultadas: 0, atualizadas: 0 };
  const estados = await consultar(empresaId, rows.map(r => r.mensagem_id));
  const permitidos = new Set(['aceita', 'aguardando', 'encaminhada', 'enviada', 'entregue', 'lida', 'falhou', 'desconhecida']);
  const update = db.prepare('UPDATE noticias_envios SET situacao=?, atualizado_em=? WHERE empresa_id=? AND mensagem_id=? AND situacao NOT IN (\'lida\',\'falhou\')');
  const postergar = db.prepare('UPDATE noticias_envios SET atualizado_em=? WHERE empresa_id=? AND mensagem_id=? AND situacao NOT IN (\'lida\',\'falhou\')');
  const updateGrupo = db.prepare("UPDATE noticias_envios_talk_grupos SET situacao=?, atualizado_em=? WHERE empresa_id=? AND mensagem_id=? AND situacao NOT IN ('lida','falhou')");
  const postergarGrupo = db.prepare("UPDATE noticias_envios_talk_grupos SET atualizado_em=? WHERE empresa_id=? AND mensagem_id=? AND situacao NOT IN ('lida','falhou')");
  let atualizadas = 0, indisponiveis = 0;
  db.transaction(() => {
    for (const r of rows) {
      const estado = estados[r.mensagem_id]?.estado;
      if (permitidos.has(estado)) { atualizadas += update.run(estado, new Date().toISOString(), empresaId, r.mensagem_id).changes; atualizadas += updateGrupo.run(estado, new Date().toISOString(), empresaId, r.mensagem_id).changes; }
      else { indisponiveis++; postergar.run(new Date().toISOString(), empresaId, r.mensagem_id); postergarGrupo.run(new Date().toISOString(), empresaId, r.mensagem_id); }
    }
  })();
  return { consultadas: rows.length, atualizadas, indisponiveis };
}
function recuperarPessoasOrfas(empresaId) {
  return database.getDB().prepare("UPDATE noticias_envios SET situacao='incerto', erro='Envio interrompido; confira no IA Talk antes de qualquer novo envio.', atualizado_em=? WHERE empresa_id=? AND situacao='enviando' AND atualizado_em<?")
    .run(new Date().toISOString(), empresaId, new Date(Date.now() - 5 * 60000).toISOString()).changes;
}
function enviarGrupo(empresaId, grupos, texto, referencia) {
  return chaves.usar({ rotina: 'svc-noticias-grupos', empresaId, api: 'cmd-enviar-grupo' }, {
    novo: () => iaCommand.chamar(iaCommand.CAMINHOS.grupo, { corpo: { empresaId, grupoIds: grupos, texto, finalidadeEnvio: 'iaservice_noticias', referencia }, timeoutMs: 120000 }),
    antigo: () => enviarGrupoAntigo(empresaId, grupos, texto, referencia),
  });
}
async function enviarGrupoAntigo(empresaId, grupos, texto, referencia) {
  const segredo = String(process.env.IAC_WHATSAPP_SERVICO_EXTERNO_SECRET || process.env.SVC_WHATSAPP_OTP_SECRET || '').trim();
  if (!segredo) throw new Error('Envio a grupos não configurado no IA Command.');
  const base = process.env.IA_COMMAND_INTERNAL_URL || `http://127.0.0.1:${process.env.PORT || 3000}`;
  const r = await fetch(`${base.replace(/\/$/, '')}/api/ia-command/whatsapp/enviar-grupo-servico-externo`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-servico-externo-secret': segredo },
    body: JSON.stringify({ empresaId, grupoIds: grupos, texto, finalidadeEnvio: 'iaservice_noticias', referencia }), signal: AbortSignal.timeout(120000),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `IA Command respondeu HTTP ${r.status}.`);
  return body;
}
async function enviarGruposPendentes(empresaId, { enviar = enviarGrupo } = {}) {
  const db = database.getDB();
  recuperarGruposOrfaos(empresaId);
  const itens = db.prepare(`SELECT e.registro_id, e.hash, e.grupos_json, r.titulo, r.url, r.publicada_em, r.publicada_data_hora, r.assunto, r.hash AS hash_atual
    FROM noticias_envios_grupos e JOIN noticias_registros r ON r.id=e.registro_id AND r.empresa_id=e.empresa_id
    WHERE e.empresa_id=? AND e.situacao='pendente' ORDER BY e.registro_id LIMIT 100`).all(empresaId);
  const claim = db.prepare("UPDATE noticias_envios_grupos SET situacao='enviando', atualizado_em=? WHERE empresa_id=? AND registro_id=? AND hash=? AND situacao='pendente'");
  const atualizar = db.prepare("UPDATE noticias_envios_grupos SET situacao=?, resultado=?, atualizado_em=? WHERE empresa_id=? AND registro_id=? AND hash=? AND situacao='enviando'");
  const erros = [];
  for (const item of itens) {
    const config = obter(empresaId);
    if (!config.ativa) break;
    if (!claim.run(new Date().toISOString(), empresaId, item.registro_id, item.hash).changes) continue;
    if (item.hash !== item.hash_atual || item.assunto !== 'tecnico') {
      atualizar.run('cancelado', 'Notícia substituída antes do envio.', new Date().toISOString(), empresaId, item.registro_id, item.hash);
      continue;
    }
    try {
      const grupos = JSON.parse(item.grupos_json).filter(g => config.grupos.includes(g));
      if (!grupos.length) {
        atualizar.run('cancelado', 'Grupos removidos da configuração.', new Date().toISOString(), empresaId, item.registro_id, item.hash);
        continue;
      }
      const resultado = await enviar(empresaId, grupos, textoLegado(item), `notícia #${item.registro_id}`);
      const situacao = !resultado.enviados ? 'erro' : resultado.falhas?.length ? 'aviso' : 'enviado';
      atualizar.run(situacao, JSON.stringify(resultado), new Date().toISOString(), empresaId, item.registro_id, item.hash);
      if (situacao !== 'enviado') erros.push(`Envio aos grupos da notícia ${item.registro_id} incompleto.`);
    } catch (err) {
      // Não repetir automaticamente: a API de grupos não oferece idempotência
      // e a mensagem pode ter sido entregue antes de a conexão falhar.
      atualizar.run('incerto', err.message.slice(0, 1000), new Date().toISOString(), empresaId, item.registro_id, item.hash);
      erros.push(`Envio aos grupos da notícia ${item.registro_id} incerto: ${err.message}`);
    }
  }
  return { processados: itens.length, erros };
}
function recuperarGruposOrfaos(empresaId) {
  return database.getDB().prepare("UPDATE noticias_envios_grupos SET situacao='incerto', resultado='Envio interrompido; confira no IA Command antes de qualquer novo envio.', atualizado_em=? WHERE empresa_id=? AND situacao='enviando' AND atualizado_em<?")
    .run(new Date().toISOString(), empresaId, new Date(Date.now() - 5 * 60000).toISOString()).changes;
}
function recuperarGruposTalkOrfaos(empresaId) {
  return database.getDB().prepare("UPDATE noticias_envios_talk_grupos SET situacao='incerto', erro='Envio interrompido; confira no IA Talk antes de qualquer novo envio.', atualizado_em=? WHERE empresa_id=? AND situacao='enviando' AND atualizado_em<?")
    .run(new Date().toISOString(), empresaId, new Date(Date.now() - 5 * 60000).toISOString()).changes;
}
async function enviarGruposTalkPendentes(empresaId, { enviar = iatalk.enviarNoticiaModelo } = {}) {
  const db = database.getDB(); recuperarGruposTalkOrfaos(empresaId);
  const { normalizar } = fontes.catalogoSistemas(empresaId);
  const itens = db.prepare(`SELECT e.registro_id, e.hash, e.grupo_codigo, r.titulo, r.url, r.publicada_em, r.publicada_data_hora, r.assunto, r.hash AS hash_atual, f.sistema
    FROM noticias_envios_talk_grupos e JOIN noticias_registros r ON r.id=e.registro_id AND r.empresa_id=e.empresa_id
    JOIN noticias_fontes f ON f.id=r.fonte_id AND f.empresa_id=r.empresa_id
    WHERE e.empresa_id=? AND e.situacao='pendente' ORDER BY e.registro_id LIMIT 100`).all(empresaId);
  const claim = db.prepare("UPDATE noticias_envios_talk_grupos SET situacao='enviando', atualizado_em=? WHERE empresa_id=? AND registro_id=? AND hash=? AND grupo_codigo=? AND situacao='pendente'");
  const atualizar = db.prepare("UPDATE noticias_envios_talk_grupos SET situacao=?, mensagem_id=?, erro=?, atualizado_em=? WHERE empresa_id=? AND registro_id=? AND hash=? AND grupo_codigo=? AND situacao='enviando'");
  const erros = [];
  for (const item of itens) {
    const config = obter(empresaId); if (!config.ativa) break;
    const chave = [empresaId, item.registro_id, item.hash, item.grupo_codigo];
    if (!claim.run(new Date().toISOString(), ...chave).changes) continue;
    if (!config.talkModelo || !config.talkGrupos.includes(item.grupo_codigo) || item.hash !== item.hash_atual || item.assunto !== 'tecnico') {
      atualizar.run('cancelado', null, 'Grupo ou modelo removido, ou notícia alterada.', new Date().toISOString(), ...chave); continue;
    }
    try {
      const sufixo = crypto.createHash('sha256').update(item.grupo_codigo).digest('hex').slice(0, 16);
      const resultado = await enviar(empresaId, { tipo: 'grupo', codigo: item.grupo_codigo }, { id: item.registro_id, titulo: item.titulo, sistema: normalizar(item.sistema), url: item.url, publicadaEm: item.publicada_em, publicadaDataHora: item.publicada_data_hora }, `noticia-grupo-${item.registro_id}-${item.hash}-${sufixo}`.slice(0, 128));
      if (!resultado?.mensagemId) throw new Error('IA Talk não confirmou o resultado; confira antes de reenviar.');
      atualizar.run('aceita', resultado.mensagemId, null, new Date().toISOString(), ...chave);
    } catch (err) {
      const situacao = err.status >= 400 && err.status < 500 ? 'recusada' : 'incerto';
      atualizar.run(situacao, null, String(err.message).slice(0, 1000), new Date().toISOString(), ...chave);
      erros.push(`Grupo ${item.grupo_codigo}: ${err.message}`);
      if (situacao === 'incerto') break;
    }
  }
  return { processados: itens.length, erros };
}
async function executar(empresaId, { somenteFonteId } = {}) {
  const resultados = [];
  for (const fonte of fontes.listar(empresaId).filter(f => somenteFonteId ? f.id === Number(somenteFonteId) : f.ativa)) {
    try { resultados.push(await coleta.executar(empresaId, fonte.id)); }
    catch (err) { resultados.push({ situacao: 'erro', erros: [err.message] }); }
  }
  const envios = obter(empresaId).ativa ? await enviarPendentes(empresaId) : { processados: 0, gruposProcessados: 0, erros: [] };
  if (obter(empresaId).ativa) {
    try { await sincronizarEntregas(empresaId); } catch (err) { envios.erros.push(`Não foi possível atualizar entregas: ${err.message}`); }
  }
  return { resultados, envios };
}
module.exports = { obter, salvar, executar, enviarGrupo, enviarPendentes, enviarGruposPendentes, enviarGruposTalkPendentes, sincronizarEntregas };
