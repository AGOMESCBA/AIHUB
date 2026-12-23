'use strict';

// Aviso por WhatsApp à equipe quando o job da Jaade abre chamado pelo e-mail do Radar
// (J2A Consultoria, pedido do usuário 19/12/2026: "pelo e-mail ninguém sabe").
// Fase 1: só a equipe (grupos do IA Command ou pessoas pelo IA Talk, o mesmo canal do aviso
// do PA). Nada vai ao cliente. Nasce desligado (jade_pa_config.aviso_radar, migração 119).
//
// Como funciona:
//   - o job marca o e-mail (radar_log_emails.chamado_aviso) só com o aviso ligado, guardando os
//     dados do chamado no momento (chamado_aviso_dados): ligar não avisa o passado;
//   - aqui, no fim do mesmo job, cada e-mail marcado vira UMA mensagem; enviada, grava
//     chamado_aviso_em. Ninguém recebeu (IA Command/Talk fora): fica para o próximo ciclo;
//   - chamado aberto só é avisado com o número já gravado no e-mail (abertura confirmada);
//   - repetição do mesmo chamado: no máximo um aviso por chamado por dia (as outras ficam "agrupado");
//   - nunca lança: falha no aviso não derruba o job de abertura.

const { getDB } = require('../database');
const repo = require('../repositories/jade-pa-repository');

const POR_CICLO = 10;
const TIPOS = ['aberto', 'repeticao', 'pendencia', 'simulacao'];

const limitar = (t, max) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > max ? s.slice(0, max - 1) + '…' : s; };

/** Dados guardados na marcação (sem log, pilha, caminho ou credencial: só o que a mensagem mostra). */
function dadosDaPrevia(p, extra = {}) {
  return {
    cliente: limitar(p?.cliente, 120) || null,
    titulo: limitar(p?.sugestao?.titulo, 200) || null,
    servico: limitar(p?.servico?.nome, 100) || null,
    modulo: limitar(p?.modulo?.nome, 100) || null,
    moduloPadrao: /módulo padrão/.test(String(p?.classificacao?.moduloNota || '')),
    quantidade: Number(p?.quantidade) || null,
    primeira: limitar(p?.primeira, 40) || null,
    ultima: limitar(p?.ultima, 40) || null,
    reincidenciaDe: limitar(p?.reincidenciaDe, 20) || null,
    ...extra,
  };
}

/**
 * Marca o aviso de um e-mail. "aberto" e "repetição" valem mais que uma pendência já avisada
 * (o e-mail que travou e depois abriu é avisado de novo, agora com o número). Pendência e
 * simulação só na primeira vez. Sem o aviso ligado, não marca nada.
 */
function marcar(empresa, fonte, emailId, tipo, dados) {
  if (!TIPOS.includes(tipo)) return false;
  if (!repo.getConfig(empresa, fonte).avisoRadar) return false;
  const sobrepor = tipo === 'aberto' || tipo === 'repeticao' ? " OR chamado_aviso = 'pendencia'" : '';
  return getDB().prepare(`UPDATE radar_log_emails SET chamado_aviso = ?, chamado_aviso_dados = ?, chamado_aviso_em = NULL
    WHERE empresa_id = ? AND fonte_id = ? AND id = ? AND (chamado_aviso IS NULL${sobrepor})`)
    .run(tipo, JSON.stringify(dados || {}), empresa, fonte, emailId).changes === 1;
}

function _periodo(d) {
  if (!d.primeira) return '';
  return d.ultima && d.ultima !== d.primeira ? `de ${d.primeira} a ${d.ultima}` : `em ${d.primeira}`;
}

/** Texto de uma mensagem (WhatsApp: *negrito*). */
function montarMensagem(tipo, d, { chamado = null } = {}) {
  const linhas = [];
  const cliente = d.cliente ? [`*Cliente:* ${d.cliente}`] : [];
  const erro = d.titulo ? [`*Erro:* ${d.titulo}`] : [];
  const ocorrencias = d.quantidade ? [`*Ocorrências:* ${d.quantidade}${_periodo(d) ? ` (${_periodo(d)})` : ''}`] : [];
  if (tipo === 'aberto') {
    linhas.push('🚨 *Chamado aberto automaticamente pelo Radar*', `*Chamado:* ${chamado}`, ...cliente, ...erro, ...ocorrencias);
    const classe = [d.servico, d.modulo].filter(Boolean).join(' · ');
    if (classe) linhas.push(`*Classificação:* ${classe}`);
    if (d.reincidenciaDe) linhas.push(`Reincidência do chamado ${d.reincidenciaDe}, já finalizado.`);
    if (d.moduloPadrao) linhas.push('O log não identificou o módulo: foi usado o módulo padrão.');
    linhas.push('', 'N1, confira a classificação antes de prosseguir.');
  } else if (tipo === 'repeticao') {
    linhas.push('🔁 *Erro repetido no Radar*', `*Chamado em andamento:* ${chamado}`, ...cliente, ...erro, ...ocorrencias,
      '', d.anexado ? 'O novo Error.log foi anexado ao chamado.' : 'O novo Error.log não foi anexado ao chamado (confira na grade do Radar).');
  } else if (tipo === 'pendencia') {
    linhas.push('⚠️ *E-mail do Radar sem chamado*', ...cliente, ...erro, `*Motivo:* ${limitar(d.motivo, 300) || 'não informado'}`,
      '', 'Confira na grade de e-mails do Radar e use o botão Abrir chamado.');
  } else {
    linhas.push('🧪 *SIMULAÇÃO · Radar*', ...cliente, ...erro, `O job ${limitar(d.acao, 300)}`, '', 'Simulação: nada foi gravado no SoftExpert.');
  }
  return linhas.join('\n');
}

const SQL_PENDENTES = `SELECT id, chamado_aviso AS tipo, chamado_aviso_dados AS dados, chamado_softexpert AS chamado
  FROM radar_log_emails WHERE empresa_id = ? AND fonte_id = ? AND chamado_aviso IN ('aberto', 'repeticao', 'pendencia', 'simulacao')
    AND chamado_aviso_em IS NULL ORDER BY id LIMIT ?`;

function _dia(iso) { return String(iso || '').slice(0, 10); }

/**
 * Envia os avisos marcados. Retorna { enviados, agrupados, aguardando, erros, mensagens } e nunca lança.
 * `enviar` e `agora` só para teste.
 */
async function avisarPendentes(empresa, fonte, { continuar = () => true, enviar = null, agora = () => new Date() } = {}) {
  const resultado = { enviados: 0, agrupados: 0, aguardando: 0, erros: 0, mensagens: [] };
  let cfg;
  try { cfg = repo.getConfig(empresa, fonte); } catch { return resultado; }
  if (!cfg.avisoRadar) return resultado;
  const viaTalk = cfg.canalAviso === 'iatalk';
  const destinos = viaTalk ? cfg.destinatariosAvisoRadar : cfg.gruposAvisoRadar;
  if (!destinos.length) {
    resultado.mensagens.push(`Aviso do Radar ligado sem ${viaTalk ? 'pessoas' : 'grupos'} escolhidos: nada enviado.`);
    return resultado;
  }
  const db = getDB();
  const gravar = (id, valor = agora().toISOString(), tipo = null) => db.prepare(
    `UPDATE radar_log_emails SET chamado_aviso_em = ?${tipo ? ', chamado_aviso = ?' : ''} WHERE id = ? AND chamado_aviso_em IS NULL`)
    .run(...(tipo ? [valor, tipo, id] : [valor, id]));
  const envio = enviar || (async (texto, chave) => viaTalk
    ? require('./iatalk-envio-service').enviarParaPessoas(empresa, destinos, texto, { chaveBase: chave, origem: 'iaservice-jaade-radar' })
    : require('./jade-pa-aviso-service').enviarParaGruposIaCommand(empresa, destinos, texto, { finalidade: 'iaservice_jade_radar', referencia: 'Radar' }));
  let linhas;
  try { linhas = db.prepare(SQL_PENDENTES).all(empresa, fonte, POR_CICLO); } catch { return resultado; }
  for (const l of linhas) {
    if (!continuar()) break;
    let dados = {};
    try { dados = JSON.parse(l.dados || '{}') || {}; } catch { dados = {}; }
    // Abertura ainda sem número gravado no e-mail (reconciliação em curso): espera.
    if ((l.tipo === 'aberto' || l.tipo === 'repeticao') && !l.chamado) { resultado.aguardando++; continue; }
    // Repetição: um aviso por chamado por dia.
    if (l.tipo === 'repeticao') {
      const hoje = _dia(agora().toISOString());
      const ja = db.prepare(`SELECT 1 FROM radar_log_emails WHERE empresa_id = ? AND fonte_id = ? AND id <> ? AND chamado_softexpert = ?
        AND chamado_aviso = 'repeticao' AND substr(chamado_aviso_em, 1, 10) = ?`).get(empresa, fonte, l.id, l.chamado, hoje);
      if (ja) { gravar(l.id, agora().toISOString(), 'agrupado'); resultado.agrupados++; continue; }
    }
    try {
      const texto = montarMensagem(l.tipo, dados, { chamado: l.chamado });
      const r = await envio(texto, `jaade-radar-${empresa}-${l.id}-${l.tipo}`);
      if (r && r.total > 0 && r.enviados === 0) throw new Error((r.falhas || []).map(f => f.erro).filter(Boolean)[0] || 'nenhum número recebeu');
      gravar(l.id);
      resultado.enviados++;
      if (r && r.total === 0) resultado.mensagens.push('Aviso do Radar: os grupos escolhidos não têm números com acesso à empresa.');
    } catch (err) {
      // Canal fora (IA Command ou IA Talk): para o ciclo; os demais tentam no próximo, na ordem.
      resultado.erros++;
      resultado.mensagens.push(`Aviso do Radar não enviado (${limitar(err.message, 120)}); nova tentativa no próximo ciclo.`);
      break;
    }
  }
  return resultado;
}

module.exports = { marcar, dadosDaPrevia, montarMensagem, avisarPendentes };
