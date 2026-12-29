// Jaade no Primeiro Atendimento: configuração por fonte e registro de cada
// chamado tratado. O registro é a garantia de "uma ação por chamado" — nunca
// é apagado por limpezas do chat nem pela exclusão da fonte.
const crypto = require('crypto');
const { getDB } = require('../database');
const servicosResponder = require('../services/jade-pa-servicos');

const PADRAO = { ativo: false, modo: 'simulacao', devolucaoAtiva: false, referenciaAtiva: false, avisoArquivosAtivo: false, intervaloMinutos: 5, limiteDiario: 30, processamentosSimultaneos: 3, usuarioSoftexpert: null, somenteChamados: [], servicosResponder: [], servicosResponderSe: [], gruposAvisoFalha: [], gruposAvisoSucesso: [],
  canalAviso: 'iacommand', destinatariosAvisoFalha: [], destinatariosAvisoSucesso: [], destinatariosAvisoWhatsapp: [], gruposAvisoWhatsapp: [], avisoWhatsappSempre: false, aberturaEmail: false, aberturaEmailPorCiclo: 20, aberturaEmailSimultaneos: 3, aberturaWhatsapp: false, aberturaModuloPadrao: null, aberturaModuloPadraoSe: null, aberturaServicoPadrao: null, aberturaServicoPadraoSe: null,
  avisoRadar: false, gruposAvisoRadar: [], destinatariosAvisoRadar: [] };

// Módulo do chamado quando o error.log não identifica o módulo: { nome, familia } como em DYNITSM01.
function _moduloPadrao(valor) {
  let m = valor;
  if (typeof valor === 'string') { try { m = JSON.parse(valor); } catch (_) { m = null; } }
  const nome = String(m?.nome ?? '').trim(), familia = String(m?.familia ?? '').trim();
  return nome ? { nome, familia } : null;
}

// Serviço padrão do chamado quando a IA não identifica no relato (WhatsApp): { oid, nome } como em DYNSERVICOS.
function _servicoPadrao(valor) {
  let s = valor;
  if (typeof valor === 'string') { try { s = JSON.parse(valor); } catch (_) { s = null; } }
  const oid = String(s?.oid ?? '').trim(), nome = String(s?.nome ?? '').trim();
  return oid && nome ? { oid, nome } : null;
}

function _listaChamados(valor) {
  const lista = (Array.isArray(valor) ? valor : String(valor ?? '').split(/[\s,;]+/)).map(v => String(v).trim()).filter(Boolean);
  return [...new Set(lista)];
}
const MODOS = ['simulacao', 'publicar'];

// Ids de grupo do IA Command (whatsapp_recipient_groups), gravados em JSON.
function _listaGrupos(valor) {
  let lista = valor;
  if (typeof valor === 'string') { try { lista = JSON.parse(valor); } catch (_) { lista = []; } }
  return [...new Set((Array.isArray(lista) ? lista : []).map(v => String(v ?? '').trim()).filter(Boolean))];
}

// Pessoas que recebem o aviso pelo IA Talk: [{ nome, telefone }] (telefone só dígitos, com DDI).
// Lê sem lançar (o que veio do banco); a validação de quem salva fica em _validarDestinatarios.
const CANAIS_AVISO = ['iacommand', 'iatalk'];
const MAX_DESTINATARIOS = 20;
function _listaDestinatarios(valor) {
  let lista = valor;
  if (typeof valor === 'string') { try { lista = JSON.parse(valor); } catch (_) { lista = []; } }
  return (Array.isArray(lista) ? lista : []).map(d => ({ nome: String(d?.nome ?? '').trim(), telefone: String(d?.telefone ?? '').replace(/\D/g, '') }));
}
// Celular com DDD sem o 55 (10 ou 11 dígitos) é do Brasil, como no IA Talk.
function _validarDestinatarios(valor, rotulo) {
  const brutos = _listaDestinatarios(valor).filter(d => d.nome || d.telefone)
    .map(d => ({ ...d, telefone: /^\d{10,11}$/.test(d.telefone) ? `55${d.telefone}` : d.telefone }));
  for (const d of brutos) {
    if (!d.nome || d.nome.length > 80) throw Object.assign(new Error(`${rotulo}: informe o nome de cada pessoa (até 80 letras).`), { status: 400 });
    if (!/^\d{12,13}$/.test(d.telefone)) throw Object.assign(new Error(`${rotulo}: telefone de ${d.nome} inválido (use DDD e número, ex.: 65 99999-0000).`), { status: 400 });
  }
  const vistos = new Set();
  const lista = brutos.filter(d => !vistos.has(d.telefone) && vistos.add(d.telefone));
  if (lista.length > MAX_DESTINATARIOS) throw Object.assign(new Error(`${rotulo}: no máximo ${MAX_DESTINATARIOS} pessoas.`), { status: 400 });
  return lista;
}

// Data local do servidor (YYYY-MM-DD): o "hoje" do contador de leituras, como o limite diário.
function _diaLocal(d = new Date()) {
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}

function _config(row, empresaId, fonteId) {
  if (!row) {
    return { empresaId: Number(empresaId), fonteId, ...PADRAO, coletarLogs: false, aberturaEmailDesdeId: null, ultimoCicloEm: null, ultimoCicloResumo: null, atualizadoEm: null,
      leiturasHoje: { total: 0, semChamados: 0 }, leiturasAcumuladas: { desde: null, total: 0, semChamados: 0 } };
  }
  const hoje = row.leituras_dia === _diaLocal();
  let resumo = null;
  try { resumo = row.ultimo_ciclo_resumo ? JSON.parse(row.ultimo_ciclo_resumo) : null; } catch (_) { resumo = null; }
  return {
    empresaId: row.empresa_id, fonteId: row.fonte_id, ativo: row.ativo === 1, modo: row.modo,
    devolucaoAtiva: row.devolucao_ativa === 1, referenciaAtiva: row.referencia_ativa === 1, avisoArquivosAtivo: row.aviso_arquivos_ativo === 1,
    coletarLogs: row.coletar_logs === 1,
    // Abertura de chamados no SoftExpert pelo job: varre todos os e-mails sem chamado (23/12), N por ciclo.
    aberturaEmail: row.abertura_email === 1, aberturaEmailPorCiclo: row.abertura_email_por_ciclo ?? PADRAO.aberturaEmailPorCiclo,
    aberturaEmailSimultaneos: row.abertura_email_simultaneos ?? PADRAO.aberturaEmailSimultaneos, aberturaWhatsapp: row.abertura_whatsapp === 1, aberturaEmailDesdeId: row.abertura_email_desde_id ?? null,
    // Módulo e serviço padrão por produto: Protheus (e-mail/WhatsApp) e SoftExpert (WhatsApp).
    aberturaModuloPadrao: _moduloPadrao(row.abertura_modulo_padrao), aberturaModuloPadraoSe: _moduloPadrao(row.abertura_modulo_padrao_se),
    aberturaServicoPadrao: _servicoPadrao(row.abertura_servico_padrao), aberturaServicoPadraoSe: _servicoPadrao(row.abertura_servico_padrao_se),
    intervaloMinutos: row.intervalo_minutos, limiteDiario: row.limite_diario,
    intervaloAuxOriginal: row.intervalo_aux_original ?? row.intervalo_minutos,
    agendaPausada: !!row.agenda_pausada, paPausado: !!row.pa_pausado,
    paSaldoMs: row.pa_saldo_ms, agendaVersao: row.agenda_versao,
    processamentosSimultaneos: row.processamentos_simultaneos ?? PADRAO.processamentosSimultaneos,
    usuarioSoftexpert: row.usuario_softexpert ?? null, somenteChamados: _listaChamados(row.somente_chamados), servicosResponder: servicosResponder.listaServicos(row.servicos_responder),
    // Serviços direto como IA-RESPONDIDO: servicos_responder = Protheus, servicos_responder_se = SoftExpert (18/12).
    servicosResponderSe: servicosResponder.listaServicos(row.servicos_responder_se), cicloTravaAte: row.ciclo_trava_ate, ultimoCicloEm: row.ultimo_ciclo_em, ultimoCicloResumo: resumo, atualizadoEm: row.atualizado_em,
    proximoCicloEm: row.proximo_ciclo_em ?? null,
    leiturasHoje: { total: hoje ? row.leituras_dia_total ?? 0 : 0, semChamados: hoje ? row.leituras_dia_sem_chamados ?? 0 : 0 },
    leiturasAcumuladas: { desde: row.leituras_desde ?? null, total: row.leituras_total ?? 0, semChamados: row.leituras_sem_chamados ?? 0 },
    gruposAvisoFalha: _listaGrupos(row.grupos_aviso_falha), gruposAvisoSucesso: _listaGrupos(row.grupos_aviso_sucesso),
    canalAviso: CANAIS_AVISO.includes(row.canal_aviso) ? row.canal_aviso : PADRAO.canalAviso,
    destinatariosAvisoFalha: _listaDestinatarios(row.destinatarios_aviso_falha), destinatariosAvisoSucesso: _listaDestinatarios(row.destinatarios_aviso_sucesso),
    destinatariosAvisoWhatsapp: _listaDestinatarios(row.destinatarios_aviso_whatsapp),
    gruposAvisoWhatsapp: _listaGrupos(row.grupos_aviso_whatsapp),
    avisoWhatsappSempre: row.aviso_whatsapp_sempre === 1,
    // Aviso à equipe dos chamados abertos pelo job do Radar (e-mail), pelo mesmo canal do aviso do PA (mig. 119).
    avisoRadar: row.aviso_radar === 1, gruposAvisoRadar: _listaGrupos(row.grupos_aviso_radar), destinatariosAvisoRadar: _listaDestinatarios(row.destinatarios_aviso_radar),
  };
}

function getConfig(empresaId, fonteId) {
  const row = getDB().prepare('SELECT * FROM jade_pa_config WHERE empresa_id = ? AND fonte_id = ?').get(Number(empresaId), fonteId);
  return _config(row, empresaId, fonteId);
}

function _inteiro(valor, min, max, nome) {
  const n = Number(valor);
  if (!Number.isInteger(n) || n < min || n > max) throw Object.assign(new Error(`${nome} deve ser um número inteiro entre ${min} e ${max}.`), { status: 400 });
  return n;
}

function salvarConfig(empresaId, fonteId, dados) {
  return getDB().transaction(() => _salvarConfig(empresaId, fonteId, dados)).immediate();
}

function _salvarConfig(empresaId, fonteId, dados) {
  const atual = getConfig(empresaId, fonteId);
  const novo = {
    ativo: dados.ativo === undefined ? atual.ativo : dados.ativo === true,
    modo: dados.modo === undefined ? atual.modo : dados.modo,
    devolucaoAtiva: dados.devolucaoAtiva === undefined ? atual.devolucaoAtiva : dados.devolucaoAtiva === true,
    referenciaAtiva: dados.referenciaAtiva === undefined ? atual.referenciaAtiva : dados.referenciaAtiva === true,
    avisoArquivosAtivo: dados.avisoArquivosAtivo === undefined ? atual.avisoArquivosAtivo : dados.avisoArquivosAtivo === true,
    intervaloMinutos: dados.intervaloMinutos === undefined ? atual.intervaloMinutos : _inteiro(dados.intervaloMinutos, 1, 60, 'Intervalo de leitura'),
    limiteDiario: dados.limiteDiario === undefined ? atual.limiteDiario : _inteiro(dados.limiteDiario, 0, 1000000, 'Limite diário'),
    processamentosSimultaneos: dados.processamentosSimultaneos === undefined ? atual.processamentosSimultaneos : _inteiro(dados.processamentosSimultaneos, 1, 10, 'Processamentos simultâneos'),
    usuarioSoftexpert: dados.usuarioSoftexpert === undefined ? atual.usuarioSoftexpert : (String(dados.usuarioSoftexpert ?? '').trim() || null),
    somenteChamados: dados.somenteChamados === undefined ? atual.somenteChamados : _listaChamados(dados.somenteChamados),
    servicosResponder: dados.servicosResponder === undefined ? atual.servicosResponder : servicosResponder.validarServicos(dados.servicosResponder),
    servicosResponderSe: dados.servicosResponderSe === undefined ? atual.servicosResponderSe : servicosResponder.validarServicos(dados.servicosResponderSe),
    gruposAvisoFalha: dados.gruposAvisoFalha === undefined ? atual.gruposAvisoFalha : _listaGrupos(dados.gruposAvisoFalha),
    gruposAvisoSucesso: dados.gruposAvisoSucesso === undefined ? atual.gruposAvisoSucesso : _listaGrupos(dados.gruposAvisoSucesso),
    gruposAvisoWhatsapp: dados.gruposAvisoWhatsapp === undefined ? atual.gruposAvisoWhatsapp : _listaGrupos(dados.gruposAvisoWhatsapp),
    avisoWhatsappSempre: dados.avisoWhatsappSempre === undefined ? atual.avisoWhatsappSempre : dados.avisoWhatsappSempre === true,
    canalAviso: dados.canalAviso === undefined ? atual.canalAviso : dados.canalAviso,
    destinatariosAvisoFalha: dados.destinatariosAvisoFalha === undefined ? atual.destinatariosAvisoFalha : _validarDestinatarios(dados.destinatariosAvisoFalha, 'Sem PA'),
    destinatariosAvisoSucesso: dados.destinatariosAvisoSucesso === undefined ? atual.destinatariosAvisoSucesso : _validarDestinatarios(dados.destinatariosAvisoSucesso, 'Com PA'),
    destinatariosAvisoWhatsapp: dados.destinatariosAvisoWhatsapp === undefined ? atual.destinatariosAvisoWhatsapp : _validarDestinatarios(dados.destinatariosAvisoWhatsapp, 'Abertura WhatsApp'),
    aberturaEmail: dados.aberturaEmail === undefined ? atual.aberturaEmail : dados.aberturaEmail === true,
    aberturaEmailPorCiclo: dados.aberturaEmailPorCiclo === undefined ? atual.aberturaEmailPorCiclo : _inteiro(dados.aberturaEmailPorCiclo, 1, 1000, 'E-mails por ciclo'),
    aberturaEmailSimultaneos: dados.aberturaEmailSimultaneos === undefined ? atual.aberturaEmailSimultaneos : _inteiro(dados.aberturaEmailSimultaneos, 1, 10, 'E-mails abertos ao mesmo tempo'),
    aberturaWhatsapp: dados.aberturaWhatsapp === undefined ? atual.aberturaWhatsapp : dados.aberturaWhatsapp === true,
    aberturaModuloPadrao: dados.aberturaModuloPadrao === undefined ? atual.aberturaModuloPadrao : _moduloPadrao(dados.aberturaModuloPadrao),
    aberturaModuloPadraoSe: dados.aberturaModuloPadraoSe === undefined ? atual.aberturaModuloPadraoSe : _moduloPadrao(dados.aberturaModuloPadraoSe),
    aberturaServicoPadrao: dados.aberturaServicoPadrao === undefined ? atual.aberturaServicoPadrao : _servicoPadrao(dados.aberturaServicoPadrao),
    aberturaServicoPadraoSe: dados.aberturaServicoPadraoSe === undefined ? atual.aberturaServicoPadraoSe : _servicoPadrao(dados.aberturaServicoPadraoSe),
    avisoRadar: dados.avisoRadar === undefined ? atual.avisoRadar : dados.avisoRadar === true,
    gruposAvisoRadar: dados.gruposAvisoRadar === undefined ? atual.gruposAvisoRadar : _listaGrupos(dados.gruposAvisoRadar),
    destinatariosAvisoRadar: dados.destinatariosAvisoRadar === undefined ? atual.destinatariosAvisoRadar : _validarDestinatarios(dados.destinatariosAvisoRadar, 'Radar'),
  };
  for (const m of [novo.aberturaModuloPadrao, novo.aberturaModuloPadraoSe]) {
    if (m && (m.nome.length > 100 || m.familia.length > 100)) throw Object.assign(new Error('Módulo padrão inválido.'), { status: 400 });
  }
  for (const s of [novo.aberturaServicoPadrao, novo.aberturaServicoPadraoSe]) {
    if (s && (s.oid.length > 64 || s.nome.length > 150)) throw Object.assign(new Error('Serviço padrão inválido.'), { status: 400 });
  }
  // E-mail (Error.log) é sempre Protheus; WhatsApp pode ser dos dois produtos.
  if ((novo.aberturaEmail || novo.aberturaWhatsapp) && !novo.aberturaModuloPadrao) {
    throw Object.assign(new Error('Escolha o módulo padrão do Protheus para quando o módulo não for identificado.'), { status: 400 });
  }
  if (novo.aberturaWhatsapp && !novo.aberturaModuloPadraoSe) {
    throw Object.assign(new Error('Escolha o módulo padrão do SoftExpert para quando o módulo não for identificado.'), { status: 400 });
  }
  // v134: permitir manutenção independente sem ativar nem apagar padrões da fila legada.
  const legadoPendente = atual.aberturaWhatsapp && (!atual.aberturaServicoPadrao || !atual.aberturaServicoPadraoSe)
    && !['aberturaServicoPadrao','aberturaServicoPadraoSe'].some(k=>atual[k]&&!novo[k]);
  if (novo.aberturaWhatsapp && !legadoPendente && !novo.aberturaServicoPadrao) {
    throw Object.assign(new Error('Escolha o serviço padrão do Protheus para quando o serviço não for identificado.'), { status: 400 });
  }
  if (novo.aberturaWhatsapp && !legadoPendente && !novo.aberturaServicoPadraoSe) {
    throw Object.assign(new Error('Escolha o serviço padrão do SoftExpert para quando o serviço não for identificado.'), { status: 400 });
  }
  // Marca histórica do último e-mail ao ligar (desde 23/12 o job NÃO usa mais como corte: varre todos).
  novo.aberturaEmailDesdeId = !novo.aberturaEmail ? null
    : atual.aberturaEmail ? atual.aberturaEmailDesdeId
      : (getDB().prepare('SELECT max(id) n FROM radar_log_emails WHERE empresa_id = ? AND fonte_id = ?').get(Number(empresaId), fonteId)?.n ?? 0);
  if (!CANAIS_AVISO.includes(novo.canalAviso)) throw Object.assign(new Error('Canal do aviso inválido.'), { status: 400 });
  if (!MODOS.includes(novo.modo)) throw Object.assign(new Error('Modo inválido.'), { status: 400 });
  if (novo.usuarioSoftexpert && !/^\d{1,10}$/.test(novo.usuarioSoftexpert)) throw Object.assign(new Error('Código do usuário da Jaade inválido (use o CDUSER numérico).'), { status: 400 });
  if (novo.somenteChamados.length > 20 || novo.somenteChamados.some(n => !/^\d{1,10}$/.test(n))) {
    throw Object.assign(new Error('Chamados permitidos: informe até 20 números, separados por vírgula.'), { status: 400 });
  }
  for (const grupos of [novo.gruposAvisoFalha, novo.gruposAvisoSucesso, novo.gruposAvisoRadar, novo.gruposAvisoWhatsapp]) {
    if (grupos.length > 20 || grupos.some(g => !/^[\w-]{1,64}$/.test(g))) throw Object.assign(new Error('Grupos de aviso inválidos.'), { status: 400 });
  }
  getDB().prepare(`INSERT INTO jade_pa_config (empresa_id, fonte_id, ativo, modo, devolucao_ativa, referencia_ativa, aviso_arquivos_ativo, intervalo_minutos, limite_diario, processamentos_simultaneos, usuario_softexpert, somente_chamados, grupos_aviso_falha, grupos_aviso_sucesso, grupos_aviso_whatsapp, aviso_whatsapp_sempre, atualizado_em,
      canal_aviso, destinatarios_aviso_falha, destinatarios_aviso_sucesso, destinatarios_aviso_whatsapp, servicos_responder, coletar_logs, abertura_email, abertura_whatsapp, abertura_email_desde_id, abertura_modulo_padrao, abertura_modulo_padrao_se, abertura_servico_padrao, abertura_servico_padrao_se, servicos_responder_se,
      aviso_radar, grupos_aviso_radar, destinatarios_aviso_radar, abertura_email_por_ciclo, abertura_email_simultaneos)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (empresa_id, fonte_id) DO UPDATE SET ativo = excluded.ativo, modo = excluded.modo, devolucao_ativa = excluded.devolucao_ativa,
      referencia_ativa = excluded.referencia_ativa, aviso_arquivos_ativo = excluded.aviso_arquivos_ativo, coletar_logs = excluded.coletar_logs,
      intervalo_minutos = excluded.intervalo_minutos, limite_diario = excluded.limite_diario,
      processamentos_simultaneos = excluded.processamentos_simultaneos, usuario_softexpert = excluded.usuario_softexpert,
      somente_chamados = excluded.somente_chamados, grupos_aviso_falha = excluded.grupos_aviso_falha,
      grupos_aviso_sucesso = excluded.grupos_aviso_sucesso, grupos_aviso_whatsapp = excluded.grupos_aviso_whatsapp, aviso_whatsapp_sempre = excluded.aviso_whatsapp_sempre, atualizado_em = excluded.atualizado_em,
      canal_aviso = excluded.canal_aviso, destinatarios_aviso_falha = excluded.destinatarios_aviso_falha,
      destinatarios_aviso_sucesso = excluded.destinatarios_aviso_sucesso, destinatarios_aviso_whatsapp = excluded.destinatarios_aviso_whatsapp, servicos_responder = excluded.servicos_responder,
      abertura_email = excluded.abertura_email, abertura_whatsapp = excluded.abertura_whatsapp, abertura_email_desde_id = excluded.abertura_email_desde_id,
      abertura_modulo_padrao = excluded.abertura_modulo_padrao, abertura_modulo_padrao_se = excluded.abertura_modulo_padrao_se,
      abertura_servico_padrao = excluded.abertura_servico_padrao, abertura_servico_padrao_se = excluded.abertura_servico_padrao_se,
      servicos_responder_se = excluded.servicos_responder_se, aviso_radar = excluded.aviso_radar,
      grupos_aviso_radar = excluded.grupos_aviso_radar, destinatarios_aviso_radar = excluded.destinatarios_aviso_radar,
      abertura_email_por_ciclo = excluded.abertura_email_por_ciclo, abertura_email_simultaneos = excluded.abertura_email_simultaneos`)
    .run(Number(empresaId), fonteId, novo.ativo ? 1 : 0, novo.modo, novo.devolucaoAtiva ? 1 : 0, novo.referenciaAtiva ? 1 : 0, novo.avisoArquivosAtivo ? 1 : 0, novo.intervaloMinutos, novo.limiteDiario, novo.processamentosSimultaneos,
      novo.usuarioSoftexpert, novo.somenteChamados.length ? novo.somenteChamados.join(',') : null,
      novo.gruposAvisoFalha.length ? JSON.stringify(novo.gruposAvisoFalha) : null,
      novo.gruposAvisoSucesso.length ? JSON.stringify(novo.gruposAvisoSucesso) : null,
      novo.gruposAvisoWhatsapp.length ? JSON.stringify(novo.gruposAvisoWhatsapp) : null,
      novo.avisoWhatsappSempre ? 1 : 0, new Date().toISOString(),
      novo.canalAviso, novo.destinatariosAvisoFalha.length ? JSON.stringify(novo.destinatariosAvisoFalha) : null,
      novo.destinatariosAvisoSucesso.length ? JSON.stringify(novo.destinatariosAvisoSucesso) : null,
      novo.destinatariosAvisoWhatsapp.length ? JSON.stringify(novo.destinatariosAvisoWhatsapp) : null,
      novo.servicosResponder.length ? JSON.stringify(novo.servicosResponder) : null,
      (dados.coletarLogs === undefined ? atual.coletarLogs : dados.coletarLogs === true) ? 1 : 0,
      novo.aberturaEmail ? 1 : 0, novo.aberturaWhatsapp ? 1 : 0, novo.aberturaEmailDesdeId,
      novo.aberturaModuloPadrao ? JSON.stringify(novo.aberturaModuloPadrao) : null,
      novo.aberturaModuloPadraoSe ? JSON.stringify(novo.aberturaModuloPadraoSe) : null,
      novo.aberturaServicoPadrao ? JSON.stringify(novo.aberturaServicoPadrao) : null,
      novo.aberturaServicoPadraoSe ? JSON.stringify(novo.aberturaServicoPadraoSe) : null,
      novo.servicosResponderSe.length ? JSON.stringify(novo.servicosResponderSe) : null,
      novo.avisoRadar ? 1 : 0, novo.gruposAvisoRadar.length ? JSON.stringify(novo.gruposAvisoRadar) : null,
      novo.destinatariosAvisoRadar.length ? JSON.stringify(novo.destinatariosAvisoRadar) : null, novo.aberturaEmailPorCiclo, novo.aberturaEmailSimultaneos);
  // Contador da tela: iniciar o job ou mudar o intervalo começa a contagem do intervalo inteiro.
  const agora = Date.now();
  const proximo = (novo.ativo && !atual.ativo) || novo.intervaloMinutos !== atual.intervaloMinutos
    ? agora + novo.intervaloMinutos * 60000 : null;
  // Clientes antigos ainda enviam intervaloMinutos. Alteram apenas o PA.
  const alterou = novo.intervaloMinutos !== atual.intervaloMinutos;
  getDB().prepare(`UPDATE jade_pa_config SET
    intervalo_aux_original = COALESCE(intervalo_aux_original, intervalo_minutos),
    proximo_ciclo_em = COALESCE(?, proximo_ciclo_em),
    pa_saldo_ms = CASE WHEN ? AND pa_saldo_ms IS NOT NULL THEN intervalo_minutos * 60000 ELSE pa_saldo_ms END,
    agenda_versao = agenda_versao + 1 WHERE empresa_id = ? AND fonte_id = ?`)
    .run(proximo === null ? null : new Date(proximo).toISOString(), +alterou, Number(empresaId), fonteId);
  return getConfig(empresaId, fonteId);
}

// Tela de serviços da Jaade: quantos chamados da base histórica desta fonte têm cada serviço.
// desde: data ISO (AAAA-MM-DD); data_abertura é gravada em ISO pela importação.
// produto (opcional): só chamados desse produto — usado na lista de reserva, sem o cadastro do SoftExpert.
function contarChamadosPorServico(empresaId, fonteId, desde = null, produto = null) {
  return getDB().prepare(`SELECT servico, COUNT(*) AS total FROM chamados
    WHERE empresa_id = ? AND fonte_id = ? AND servico IS NOT NULL AND TRIM(servico) <> ''
      AND (? IS NULL OR data_abertura >= ?) AND (? IS NULL OR UPPER(TRIM(produto)) = UPPER(?)) GROUP BY servico`)
    .all(Number(empresaId), fonteId, desde, desde, produto, produto);
}

function listarConfigsAtivas() {
  return getDB().prepare('SELECT * FROM jade_pa_config WHERE ativo = 1').all().map(r => _config(r));
}

/**
 * Trava o ciclo da fonte no BANCO (vale entre processos): só um processo
 * roda o ciclo, e só quando chegou a hora agendada (proximo_ciclo_em; sem
 * agenda, o intervalo desde o último). `forcar` ignora a agenda — botão
 * "Executar agora". `avulsa` = leitura única do botão, que roda mesmo com o
 * job parado. Trava vencida (processo caiu no meio) é retomada.
 */
function tentarTravarCiclo(empresaId, fonteId, { travaMs, forcar = false, avulsa = false, agora = new Date(), dono = null }) {
  const cfg = getConfig(empresaId, fonteId);
  const agoraIso = agora.toISOString();
  const limiteIntervalo = forcar ? agoraIso : new Date(agora.getTime() - cfg.intervaloMinutos * 60000).toISOString();
  const r = getDB().prepare(`UPDATE jade_pa_config SET ciclo_trava_ate = ?, ciclo_dono = ?, ciclo_agenda_inicio = proximo_ciclo_em
    WHERE empresa_id = ? AND fonte_id = ? AND ((ativo = 1 AND pa_pausado = 0 AND agenda_pausada = 0) OR ? = 1)
      AND (ciclo_trava_ate IS NULL OR ciclo_trava_ate < ?)
      AND (? = 1 OR proximo_ciclo_em <= ?
        OR (proximo_ciclo_em IS NULL AND (ultimo_ciclo_em IS NULL OR ultimo_ciclo_em <= ?)))`)
    .run(new Date(agora.getTime() + travaMs).toISOString(), dono, Number(empresaId), fonteId, avulsa ? 1 : 0, agoraIso, forcar || avulsa ? 1 : 0, agoraIso, limiteIntervalo);
  if (r.changes !== 1) return false;
  // Quem pegou a trava agora prova que a leitura anterior a perdeu: lote que
  // ela deixou aberto (processo morto sem fechar) fecha como interrompido.
  try {
    const resumo = JSON.stringify({ interrompida: true, erros: ['Leitura interrompida: o processo parou sem fechar o lote; a trava venceu e outra leitura assumiu.'] });
    getDB().prepare(`UPDATE jade_pa_lotes SET fim = ?, resumo = COALESCE(resumo, ?) WHERE empresa_id = ? AND fonte_id = ? AND fim IS NULL AND ciclo_dono IS NOT ?`)
      .run(agoraIso, resumo, Number(empresaId), fonteId, dono);
  } catch (err) {
    console.error('[IA Service] Jaade PA: lotes abertos não fechados:', err.message);
  }
  return true;
}

/**
 * Mesma condição do tentarTravarCiclo, sem travar: o serviço de jobs só abre
 * processo para a fonte que está na hora (a trava continua sendo a palavra final).
 */
function cicloDevido(cfg, agora = new Date()) {
  if (!cfg?.ativo || cfg.paPausado || cfg.agendaPausada) return false;
  const agoraIso = agora.toISOString();
  if (cfg.cicloTravaAte && cfg.cicloTravaAte >= agoraIso) return false;
  if (cfg.proximoCicloEm) return cfg.proximoCicloEm <= agoraIso;
  return !cfg.ultimoCicloEm || cfg.ultimoCicloEm <= new Date(agora.getTime() - cfg.intervaloMinutos * 60000).toISOString();
}

/**
 * Leitura que morreu no meio (serviço de jobs: timeout, queda, parada).
 * Só age se a trava ainda está posta — leitura que terminou já a soltou.
 * Fecha o lote aberto com o motivo e libera a trava pelo caminho normal
 * (Última leitura mostra o erro; a próxima leitura segue a agenda).
 */
function liberarCicloInterrompido(empresaId, fonteId, { motivo, avulsa = false, dono = null } = {}) {
  const cfg = getConfig(empresaId, fonteId);
  if (!cfg.cicloTravaAte) return false;
  const resumo = { origem: avulsa ? 'manual' : 'agendado', interrompida: true, erros: [`Leitura interrompida: ${motivo}`], elegiveis: 0, novos: 0, processados: [] };
  const db = getDB();
  return db.transaction(() => {
    const pertence = db.prepare('SELECT 1 FROM jade_pa_config WHERE empresa_id = ? AND fonte_id = ? AND ciclo_trava_ate IS NOT NULL AND ciclo_dono IS ?').get(Number(empresaId), fonteId, dono);
    if (!pertence) return false;
    db.prepare(`UPDATE jade_pa_lotes SET fim = @fim, resumo = @resumo WHERE empresa_id = @emp AND fonte_id = @fonte AND fim IS NULL AND ciclo_dono IS @dono`)
      .run({ fim: new Date().toISOString(), resumo: JSON.stringify(resumo), emp: Number(empresaId), fonte: fonteId, dono });
    return liberarCiclo(empresaId, fonteId, resumo, { avulsa, dono });
  }).immediate();
}

/** Estende a trava do ciclo em andamento (chamada a cada chamado tratado). */
function renovarTrava(empresaId, fonteId, travaMs, dono = null) {
  const agora = new Date().toISOString();
  return getDB().prepare('UPDATE jade_pa_config SET ciclo_trava_ate = ? WHERE empresa_id = ? AND fonte_id = ? AND ciclo_dono IS ? AND ciclo_trava_ate >= ?')
    .run(new Date(Date.now() + travaMs).toISOString(), Number(empresaId), fonteId, dono, agora).changes === 1;
}

/** Libera a trava. A leitura avulsa (Executar agora) não mexe na contagem do job. */
function liberarCiclo(empresaId, fonteId, resumo, { avulsa = false, dono = null, agora = Date.now() } = {}) {
  const proximo = avulsa ? getConfig(empresaId, fonteId).proximoCicloEm
    : new Date(agora + getConfig(empresaId, fonteId).intervaloMinutos * 60000).toISOString();
  // Contadores do dia e acumulado: "sem chamados" = nenhum elegível e nenhum erro (o que não fica em jade_pa_lotes).
  const dia = _diaLocal(new Date(agora));
  const semChamados = !resumo?.elegiveis && !(resumo?.erros || []).length ? 1 : 0;
  return getDB().prepare(`UPDATE jade_pa_config SET ciclo_trava_ate = NULL, ciclo_dono = NULL, ultimo_ciclo_em = @em, ultimo_ciclo_resumo = @resumo,
      proximo_ciclo_em = CASE WHEN ciclo_agenda_inicio IS proximo_ciclo_em THEN @proximo ELSE proximo_ciclo_em END,
      pa_saldo_ms = CASE WHEN pa_saldo_ms IS NOT NULL AND ciclo_agenda_inicio IS proximo_ciclo_em AND @automatica
        THEN intervalo_minutos * 60000 ELSE pa_saldo_ms END,
      ciclo_agenda_inicio = NULL,
      leituras_dia_total = CASE WHEN leituras_dia = @dia THEN leituras_dia_total + 1 ELSE 1 END,
      leituras_dia_sem_chamados = CASE WHEN leituras_dia = @dia THEN leituras_dia_sem_chamados + @sem ELSE @sem END,
      leituras_dia = @dia,
      leituras_desde = COALESCE(leituras_desde, @em),
      leituras_total = leituras_total + 1,
      leituras_sem_chamados = leituras_sem_chamados + @sem
    WHERE empresa_id = @emp AND fonte_id = @fonte AND ciclo_trava_ate IS NOT NULL AND ciclo_dono IS @dono`)
    .run({ em: new Date(agora).toISOString(), resumo: JSON.stringify(resumo || {}), proximo, automatica: avulsa ? 0 : 1, dia, sem: semChamados, emp: Number(empresaId), fonte: fonteId, dono }).changes === 1;
}

// ── Lotes: cada leitura que tratou chamado ou teve erro ────────────────────
function criarLote(empresaId, fonteId, origem, dono = null) {
  return Number(getDB().prepare('INSERT INTO jade_pa_lotes (empresa_id, fonte_id, origem, inicio, ciclo_dono) VALUES (?, ?, ?, ?, ?)')
    .run(Number(empresaId), fonteId, origem, new Date().toISOString(), dono).lastInsertRowid);
}

/**
 * Fecha o lote. Leitura agendada sem registro e sem erro não fica gravada
 * (evita centenas de lotes vazios por dia); a do Executar agora fica sempre,
 * para quem clicou ver o resultado.
 */
function finalizarLote(loteId, resumo, { manter = false } = {}) {
  const temRegistro = getDB().prepare('SELECT 1 FROM jade_pa_eventos WHERE lote_id = ? LIMIT 1').get(loteId);
  if (!manter && !temRegistro && !(resumo?.erros || []).length) {
    getDB().prepare('DELETE FROM jade_pa_lotes WHERE id = ?').run(loteId);
    return false;
  }
  getDB().prepare('UPDATE jade_pa_lotes SET fim = ?, duracao_ms = ?, resumo = ? WHERE id = ?')
    .run(resumo.fim, resumo.duracaoMs ?? null, JSON.stringify(resumo), loteId);
  return true;
}

/**
 * O aviso por WhatsApp roda depois que o lote fecha: junta o resultado dele ao
 * resumo do lote (se ficou gravado) e ao da última leitura, para a tela mostrar.
 */
function anexarAvisosAoResumo(empresaId, fonteId, loteId, avisos) {
  const juntar = (texto) => {
    let r = {};
    try { r = texto ? JSON.parse(texto) : {}; } catch (_) { r = {}; }
    return JSON.stringify({ ...r, avisos });
  };
  const db = getDB();
  db.transaction(() => {
    if (loteId) {
      const lote = db.prepare('SELECT resumo FROM jade_pa_lotes WHERE id = ?').get(loteId);
      if (lote) db.prepare('UPDATE jade_pa_lotes SET resumo = ? WHERE id = ?').run(juntar(lote.resumo), loteId);
    }
    const cfg = db.prepare('SELECT ultimo_ciclo_resumo FROM jade_pa_config WHERE empresa_id = ? AND fonte_id = ?').get(Number(empresaId), fonteId);
    if (cfg) {
      db.prepare('UPDATE jade_pa_config SET ultimo_ciclo_resumo = ? WHERE empresa_id = ? AND fonte_id = ?')
        .run(juntar(cfg.ultimo_ciclo_resumo), Number(empresaId), fonteId);
    }
  })();
}

const _PESO = { erro: 3, aviso: 2, ok: 1, info: 0 };

/** Lotes mais recentes da fonte, cada um com os chamados que tocou e o pior resultado neles. */
function listarLotes(empresaId, fonteId, { limite = 30, loteId = null } = {}) {
  const lotes = getDB().prepare('SELECT * FROM jade_pa_lotes WHERE empresa_id = ? AND fonte_id = ? AND (? IS NULL OR id = ?) ORDER BY id DESC LIMIT ?')
    .all(Number(empresaId), fonteId, loteId, loteId, limite);
  if (!lotes.length) return [];
  const ids = lotes.map(l => l.id);
  const eventos = getDB().prepare(`SELECT lote_id, execucao_id, situacao, resumo, momento FROM jade_pa_eventos
    WHERE lote_id IN (${ids.map(() => '?').join(', ')}) ORDER BY id`).all(...ids);
  const porLote = new Map(ids.map(id => [id, new Map()]));
  for (const e of eventos) {
    const chamados = porLote.get(e.lote_id);
    const atual = chamados.get(e.execucao_id) || { execucaoId: e.execucao_id, situacao: 'info', registros: 0 };
    if (_PESO[e.situacao] > _PESO[atual.situacao]) atual.situacao = e.situacao;
    atual.registros++;
    atual.ultimoRegistro = e.resumo;
    atual.ultimoEm = e.momento;
    chamados.set(e.execucao_id, atual);
  }
  return lotes.map((l) => {
    let resumo = null;
    try { resumo = l.resumo ? JSON.parse(l.resumo) : null; } catch (_) { resumo = null; }
    const chamados = [...porLote.get(l.id).values()].map(c => ({ ...c, execucao: getExecucao(c.execucaoId) })).filter(c => c.execucao);
    return { id: l.id, origem: l.origem, inicio: l.inicio, fim: l.fim, duracaoMs: l.duracao_ms, resumo, chamados };
  });
}

/** Lote em andamento (trava do ciclo ainda válida), para o contador da tela. */
function loteEmAndamento(empresaId, fonteId) {
  const cfg = getConfig(empresaId, fonteId);
  if (!cfg.cicloTravaAte || cfg.cicloTravaAte < new Date().toISOString()) return null;
  const l = getDB().prepare('SELECT id, inicio, origem FROM jade_pa_lotes WHERE empresa_id = ? AND fonte_id = ? AND fim IS NULL ORDER BY id DESC LIMIT 1')
    .get(Number(empresaId), fonteId);
  return l ? { id: l.id, inicio: l.inicio, origem: l.origem } : { id: null, inicio: null, origem: null };
}

/**
 * Limpa os logs do job (lotes e auditoria) de um período — por início do lote,
 * ou pelo momento do registro/detecção quando não há lote — ou tudo
 * (de/ate nulos). O registro do chamado sem registro restante também sai
 * (decisão do usuário, 2026-11-20): a trava contra repetir passa a ser o
 * SoftExpert — a Jaade só pega chamado sem posicionamento na grade, então quem
 * já recebeu retorno não volta; quem não recebeu (simulado, descartado,
 * falha) volta a ser analisado. Sem exceção ("limpar tudo é tudo", usuário):
 * um "devolvendo" apagado fica com o retorno na grade e segue na triagem.
 */
function limparLogs(empresaId, fonteId, { deIso = null, ateIso = null } = {}) {
  const db = getDB();
  const emp = Number(empresaId);
  const tudo = !deIso && !ateIso;
  const noPeriodo = (col) => (tudo ? '1 = 1' : `${col} >= @de AND ${col} <= @ate`);
  const p = { emp, fonte: fonteId, de: deIso, ate: ateIso, agora: new Date().toISOString() };
  return db.transaction(() => {
    const lotes = db.prepare(`SELECT id FROM jade_pa_lotes WHERE empresa_id = @emp AND fonte_id = @fonte AND ${noPeriodo('inicio')}`).all(p).map(r => r.id);
    const loteIn = lotes.length ? `e.lote_id IN (${lotes.join(', ')})` : '0 = 1';
    const alvo = `FROM jade_pa_eventos e JOIN jade_pa_execucoes x ON x.id = e.execucao_id
      WHERE x.empresa_id = @emp AND x.fonte_id = @fonte AND (${loteIn} OR (e.lote_id IS NULL AND ${noPeriodo('e.momento')}))`;
    const tocados = db.prepare(`SELECT DISTINCT e.execucao_id AS id ${alvo}`).all(p).map(r => r.id);
    const registrosRemovidos = db.prepare(`DELETE FROM jade_pa_eventos WHERE id IN (SELECT e.id ${alvo})`).run(p).changes;
    const lotesRemovidos = lotes.length ? db.prepare(`DELETE FROM jade_pa_lotes WHERE id IN (${lotes.join(', ')})`).run().changes : 0;
    // Alvo: o que perdeu registros agora, ou (sem registro nenhum) foi detectado no período.
    const semRegistro = `empresa_id = @emp AND fonte_id = @fonte
        AND NOT EXISTS (SELECT 1 FROM jade_pa_eventos e WHERE e.execucao_id = jade_pa_execucoes.id)
        AND (id IN (SELECT value FROM json_each(@tocados)) OR ${noPeriodo('detectado_em')})`;
    const q = { ...p, tocados: JSON.stringify(tocados) };
    const chamadosLiberados = db.prepare(`DELETE FROM jade_pa_execucoes WHERE ${semRegistro}`).run(q).changes;
    // Contadores da "Última leitura" saem junto quando ela está no período limpo.
    // A data fica: o relógio do job ainda a usa para a próxima leitura.
    db.prepare(`UPDATE jade_pa_config SET ultimo_ciclo_resumo = NULL
      WHERE empresa_id = @emp AND fonte_id = @fonte AND ${tudo ? '1 = 1' : 'ultimo_ciclo_em >= @de AND ultimo_ciclo_em <= @ate'}`).run(p);
    // Contadores de leituras recomeçam em toda limpeza (tudo ou período): não guardam
    // quando cada leitura foi, então não dá para tirar só as do período.
    db.prepare(`UPDATE jade_pa_config SET leituras_dia = @dia, leituras_dia_total = 0, leituras_dia_sem_chamados = 0,
        leituras_desde = @agora, leituras_total = 0, leituras_sem_chamados = 0
      WHERE empresa_id = @emp AND fonte_id = @fonte`).run({ emp: p.emp, fonte: p.fonte, dia: _diaLocal(), agora: new Date().toISOString() });
    return { lotesRemovidos, registrosRemovidos, chamadosLiberados };
  })();
}

// Exclui a execução em todos os lotes. A seleção precisa continuar íntegra
// dentro da mesma transação que protege a leitura do job e a exclusão.
function limparMarcados(empresaId, fonteId, ids) {
  const db = getDB();
  return db.transaction(() => {
    if (loteEmAndamento(empresaId, fonteId)) return null;
    const p = { emp: Number(empresaId), fonte: fonteId, ids: JSON.stringify(ids) };
    const alvo = `empresa_id = @emp AND fonte_id = @fonte AND id IN (SELECT value FROM json_each(@ids))`;
    const total = db.prepare(`SELECT COUNT(*) AS n FROM jade_pa_execucoes WHERE ${alvo}`).get(p).n;
    if (!total || total !== ids.length) return null;
    const eventos = `execucao_id IN (SELECT id FROM jade_pa_execucoes WHERE ${alvo})`;
    const lotes = db.prepare(`SELECT DISTINCT lote_id FROM jade_pa_eventos WHERE lote_id IS NOT NULL AND ${eventos}`).all(p);
    const registrosRemovidos = db.prepare(`DELETE FROM jade_pa_eventos WHERE ${eventos}`).run(p).changes;
    const chamadosLiberados = db.prepare(`DELETE FROM jade_pa_execucoes WHERE ${alvo}`).run(p).changes;
    const lotesRemovidos = db.prepare(`DELETE FROM jade_pa_lotes WHERE empresa_id = @emp AND fonte_id = @fonte
      AND id IN (SELECT value FROM json_each(@lotes))
      AND NOT EXISTS (SELECT 1 FROM jade_pa_eventos WHERE lote_id = jade_pa_lotes.id)`)
      .run({ emp: p.emp, fonte: fonteId, lotes: JSON.stringify(lotes.map(l => l.lote_id)) }).changes;
    return { lotesRemovidos, registrosRemovidos, chamadosLiberados };
  }).immediate();
}

/** Chamados tratados antes dos lotes existirem (nenhum registro com lote). */
function listarExecucoesSemLote(empresaId, fonteId, { limite = 100 } = {}) {
  return getDB().prepare(`SELECT x.* FROM jade_pa_execucoes x WHERE x.empresa_id = ? AND x.fonte_id = ?
      AND x.logs_limpos_em IS NULL
      AND NOT EXISTS (SELECT 1 FROM jade_pa_eventos e WHERE e.execucao_id = x.id AND e.lote_id IS NOT NULL)
    ORDER BY x.detectado_em DESC LIMIT ?`).all(Number(empresaId), fonteId, limite).map(_execucao);
}

function _execucao(row) {
  if (!row) return null;
  return {
    id: row.id, empresaId: row.empresa_id, fonteId: row.fonte_id, numeroChamado: row.numero_chamado, chamadoId: row.chamado_id,
    atendimentoId: row.atendimento_id, mensagemAnaliseId: row.mensagem_analise_id, estado: row.estado, decisao: row.decisao,
    motivo: row.motivo, textoCliente: row.texto_cliente, tentativasGeracao: row.tentativas_geracao,
    tentativasPublicacao: row.tentativas_publicacao, tentativasDevolucao: row.tentativas_devolucao, ultimoErro: row.ultimo_erro,
    alerta: row.alerta === 1, detectadoEm: row.detectado_em, geradoEm: row.gerado_em, publicadoEm: row.publicado_em,
    devolvidoEm: row.devolvido_em, atualizadoEm: row.atualizado_em,
    motivoCodigo: row.motivo_codigo ?? null, avisoWhatsappEm: row.aviso_whatsapp_em ?? null,
    origemCanal: row.origem_canal ?? null,
  };
}

/** Registra o chamado detectado. Devolve false se a Jaade já o registrou antes (qualquer estado). */
/** Registra o chamado na fila; devolve o id novo, ou null se ele já existia. */
function registrarDetectado(empresaId, fonteId, numeroChamado, origemCanal = null) {
  const agora = new Date().toISOString();
  const id = crypto.randomUUID();
  const r = getDB().prepare(`INSERT OR IGNORE INTO jade_pa_execucoes (id, empresa_id, fonte_id, numero_chamado, estado, detectado_em, atualizado_em, origem_canal)
    VALUES (?, ?, ?, ?, 'detectado', ?, ?, ?)`).run(id, Number(empresaId), fonteId, String(numeroChamado), agora, agora, origemCanal ?? null);
  return r.changes === 1 ? id : null;
}

/** Trilha de auditoria: uma linha por etapa/tentativa, na ordem em que aconteceu. */
function registrarEvento(execucaoId, empresaId, { etapa, situacao, resumo, detalhes = null, loteId = null }) {
  getDB().prepare(`INSERT INTO jade_pa_eventos (execucao_id, empresa_id, etapa, situacao, resumo, detalhes, momento, lote_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(execucaoId, Number(empresaId), etapa, situacao, String(resumo),
    detalhes ? JSON.stringify(detalhes) : null, new Date().toISOString(), loteId);
}

function listarEventos(empresaId, execucaoId) {
  return getDB().prepare('SELECT * FROM jade_pa_eventos WHERE empresa_id = ? AND execucao_id = ? ORDER BY id').all(Number(empresaId), execucaoId)
    .map((r) => {
      let detalhes = null;
      try { detalhes = r.detalhes ? JSON.parse(r.detalhes) : null; } catch (_) { detalhes = null; }
      return { id: r.id, etapa: r.etapa, situacao: r.situacao, resumo: r.resumo, detalhes, momento: r.momento, loteId: r.lote_id ?? null };
    });
}

function contarDetectadosDesde(empresaId, desdeIso) {
  return getDB().prepare('SELECT COUNT(*) AS n FROM jade_pa_execucoes WHERE empresa_id = ? AND detectado_em >= ?').get(Number(empresaId), desdeIso).n;
}

/** Pendentes de geração, mais antigos primeiro; "gerando" parado há mais de `gerandoParadoMs` volta à fila. */
function listarParaGerar(empresaId, fonteId, { limite = -1, gerandoParadoMs }) {
  const parado = new Date(Date.now() - gerandoParadoMs).toISOString();
  return getDB().prepare(`SELECT * FROM jade_pa_execucoes WHERE empresa_id = ? AND fonte_id = ?
      AND (estado = 'detectado' OR (estado = 'gerando' AND atualizado_em < ?))
    ORDER BY detectado_em LIMIT ?`).all(Number(empresaId), fonteId, parado, limite).map(_execucao);
}

/** Marca "gerando" e conta a tentativa; false se outro processo já pegou. */
function marcarGerando(id, estadoAnterior, atualizadoAnterior) {
  const r = getDB().prepare(`UPDATE jade_pa_execucoes SET estado = 'gerando', tentativas_geracao = tentativas_geracao + 1, atualizado_em = ?
    WHERE id = ? AND estado = ? AND atualizado_em = ?`).run(new Date().toISOString(), id, estadoAnterior, atualizadoAnterior);
  return r.changes === 1;
}

/** Prontos para enviar e envios/devoluções ainda não confirmados, mais antigos primeiro. */
function listarParaEnviar(empresaId, fonteId, { limite = -1 } = {}) {
  return getDB().prepare(`SELECT * FROM jade_pa_execucoes WHERE empresa_id = ? AND fonte_id = ?
      AND estado IN ('pronto', 'publicando', 'devolvendo')
    ORDER BY detectado_em LIMIT ?`).all(Number(empresaId), fonteId, limite).map(_execucao);
}

/**
 * Reserva uma tentativa de envio (publicacao | devolucao) antes de falar com o
 * SoftExpert. Só reserva se estado e contador ainda são os que foram lidos:
 * cada reserva soma 1 ao contador, então a mesma leitura nunca reserva duas
 * vezes (ex.: dois processos com a trava de ciclo vencida) — devolve null.
 */
function contarTentativa(id, tipo, novoEstado, { estadoAnterior, tentativasAnteriores }) {
  const coluna = tipo === 'devolucao' ? 'tentativas_devolucao' : 'tentativas_publicacao';
  const r = getDB().prepare(`UPDATE jade_pa_execucoes SET estado = ?, ${coluna} = ${coluna} + 1, atualizado_em = ?
    WHERE id = ? AND estado = ? AND ${coluna} = ?`)
    .run(novoEstado, new Date().toISOString(), id, estadoAnterior, tentativasAnteriores);
  return r.changes === 1 ? getExecucao(id) : null;
}

// Enquanto estiver devolvendo, motivo_codigo distingue as duas etapas do envio.
// As transições condicionais impedem que uma leitura antiga reserve o envio de novo.
function confirmarAuxiliar(id) {
  const r = getDB().prepare(`UPDATE jade_pa_execucoes SET motivo_codigo = 'auxiliar_confirmado', ultimo_erro = NULL, alerta = 0, atualizado_em = ?
    WHERE id = ? AND estado = 'devolvendo' AND motivo_codigo IS NULL`).run(new Date().toISOString(), id);
  return r.changes === 1 ? getExecucao(id) : null;
}

function reservarMovimentoPa(id) {
  return getDB().prepare(`UPDATE jade_pa_execucoes SET motivo_codigo = 'pa_enviado', atualizado_em = ?
    WHERE id = ? AND estado = 'devolvendo' AND motivo_codigo = 'auxiliar_confirmado'`)
    .run(new Date().toISOString(), id).changes === 1;
}

/** Adiamento que não é falha (ex.: chat em uso): a tentativa de geração não conta. */
function devolverTentativaGeracao(id) {
  getDB().prepare('UPDATE jade_pa_execucoes SET tentativas_geracao = MAX(tentativas_geracao - 1, 0) WHERE id = ?').run(id);
}

const CAMPOS = {
  estado: 'estado', chamadoId: 'chamado_id', atendimentoId: 'atendimento_id', mensagemAnaliseId: 'mensagem_analise_id',
  decisao: 'decisao', motivo: 'motivo', textoCliente: 'texto_cliente', ultimoErro: 'ultimo_erro', geradoEm: 'gerado_em',
  publicadoEm: 'publicado_em', devolvidoEm: 'devolvido_em', motivoCodigo: 'motivo_codigo',
};

function atualizar(id, dados) {
  const sets = [];
  const valores = [];
  for (const [chave, coluna] of Object.entries(CAMPOS)) {
    if (dados[chave] === undefined) continue;
    sets.push(`${coluna} = ?`);
    valores.push(dados[chave]);
  }
  if (dados.alerta !== undefined) { sets.push('alerta = ?'); valores.push(dados.alerta ? 1 : 0); }
  sets.push('atualizado_em = ?');
  valores.push(new Date().toISOString(), id);
  getDB().prepare(`UPDATE jade_pa_execucoes SET ${sets.join(', ')} WHERE id = ?`).run(...valores);
  return getExecucao(id);
}

function getExecucao(id) {
  return _execucao(getDB().prepare('SELECT * FROM jade_pa_execucoes WHERE id = ?').get(id));
}

// Estados em que o chamado não muda mais: é neles que sai o aviso por WhatsApp.
const ESTADOS_FINAIS = ['publicado', 'devolvido', 'falha', 'descartado', 'simulado'];

/** Chamados que chegaram ao resultado final e ainda não passaram pelo aviso por WhatsApp. */
function listarParaAvisar(empresaId, fonteId) {
  return getDB().prepare(`SELECT * FROM jade_pa_execucoes WHERE empresa_id = ? AND fonte_id = ?
      AND aviso_whatsapp_em IS NULL AND estado IN (${ESTADOS_FINAIS.map(() => '?').join(', ')})
    ORDER BY atualizado_em, numero_chamado`).all(Number(empresaId), fonteId, ...ESTADOS_FINAIS).map(_execucao);
}

/**
 * Reserva o aviso: marca só quem ainda não estava marcado e devolve esses ids.
 * Duas leituras ao mesmo tempo nunca avisam o mesmo chamado.
 */
function reservarAviso(ids) {
  const db = getDB();
  const agora = new Date().toISOString();
  const marcar = db.prepare('UPDATE jade_pa_execucoes SET aviso_whatsapp_em = ? WHERE id = ? AND aviso_whatsapp_em IS NULL');
  return db.transaction(() => ids.filter(id => marcar.run(agora, id).changes === 1))();
}

/** O aviso não chegou a ninguém: volta para a próxima leitura tentar de novo. */
function liberarAviso(ids) {
  const desmarcar = getDB().prepare('UPDATE jade_pa_execucoes SET aviso_whatsapp_em = NULL WHERE id = ?');
  getDB().transaction(() => { for (const id of ids) desmarcar.run(id); })();
}

function listarExecucoes(empresaId, { limite = 100 } = {}) {
  return getDB().prepare('SELECT * FROM jade_pa_execucoes WHERE empresa_id = ? ORDER BY detectado_em DESC LIMIT ?')
    .all(Number(empresaId), Math.min(Number(limite) || 100, 500)).map(_execucao);
}

module.exports = {
  PADRAO, getConfig, salvarConfig, contarChamadosPorServico, listarConfigsAtivas, tentarTravarCiclo, cicloDevido, liberarCicloInterrompido, renovarTrava, liberarCiclo, criarLote, finalizarLote, listarLotes, loteEmAndamento, listarExecucoesSemLote, limparLogs, limparMarcados,
  registrarDetectado, registrarEvento, listarEventos, contarDetectadosDesde, listarParaGerar, marcarGerando, listarParaEnviar, contarTentativa, confirmarAuxiliar, reservarMovimentoPa, devolverTentativaGeracao,
  atualizar, getExecucao, listarExecucoes, listarParaAvisar, reservarAviso, liberarAviso, anexarAvisosAoResumo,
};
