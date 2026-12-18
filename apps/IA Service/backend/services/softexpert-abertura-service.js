'use strict';

// Motor único de abertura de chamados no SoftExpert (ITSM-02) para os canais da
// Jaade: Radar de Erros por e-mail (IA-EMAIL) e, depois, WhatsApp (IA-WHATSAPP).
// Cada canal prepara cliente, solicitante, textos e arquivo; aqui ficam a reserva
// única, o envio, o anexo, a execução de "Abrir Chamado" e a conferência na origem.
// Contrato conferido no modelo publicado e no WSDL de produção em 17/12/2026.

const crypto = require('node:crypto');
const { getDB } = require('../database');
const agente = require('./agente-local-service');
const soap = require('./softexpert-soap-client');
const retornoConfig = require('./retorno-softexpert-config');
const parametros = require('../../../IAHUB/backend/parametros/store');
const classificacao = require('./softexpert-classificacao');

const CHAVE_PARAMETRO = 'iaservice.abertura.softexpert';
const CANAIS = ['IA-EMAIL', 'IA-WHATSAPP'];
const PRODUTOS = ['Protheus', 'SoftExpert'];
const AREAS = { 52: 'SISTEMA S', 53: 'SETOR PRIVADO' };
const MAX_EVENTOS = 50;
const ESPERA_RECONCILIAR_MS = 10 * 60 * 1000;
const FINAIS = ['concluida'];

const erro = (mensagem, extra = {}) => { throw Object.assign(new Error(mensagem), { radar: true, ...extra }); };
const texto = v => v == null ? '' : String(v).trim();

function habilitada(empresaId) {
  try { return parametros.valores(empresaId)[CHAVE_PARAMETRO] === true; } catch { return false; }
}

// TEXTO62 (Coordenador) é preenchido pela regra "0 - Carregar" do formulário itsm-02:
// SE AREASUPSOLI = valor ENTÃO matrícula A SENÃO matrícula B. A API não executa as
// regras do formulário, então a mesma regra é lida do SoftExpert a cada abertura.
const SQL_REGRA_COORDENADOR = `SELECT P.FGACTIONTYPE AS TIPO, S.NMVALUE AS MATRICULA, SP.BNVALUE AS COMPARA, C.FGOPERATOR AS OPERADOR, CA.IDNAME AS CAMPO
  FROM EFREVISIONFORM F JOIN EFRULE R ON R.OIDREVISIONFORM=F.OID AND R.IDRULE='001'
  JOIN EFRULEACTION X ON X.OIDRULE=R.OID
  JOIN EFFORMELEMENT E ON E.OID=X.OIDELEMENT JOIN EMATTRMODEL A ON A.OID=E.OIDATTRIBUTE AND A.IDNAME='texto62'
  JOIN EFSOURCECONFIG S ON S.OID=X.OIDSOURCECONFIG
  JOIN EFRULEACTION P ON P.OID=X.OIDOWNER
  LEFT JOIN EFRULECONDITION C ON C.OIDACTION=P.OID
  LEFT JOIN EFSOURCECONFIG SPRE ON SPRE.OID=C.OIDSOURCECONFIGPRE
  LEFT JOIN EFFORMELEMENT CE ON CE.OID=SPRE.OIDSOURCEELEMENT LEFT JOIN EMATTRMODEL CA ON CA.OID=CE.OIDATTRIBUTE
  LEFT JOIN EFSOURCECONFIG SP ON SP.OID=C.OIDSOURCECONFIGPOS
  WHERE F.IDFORM='itsm-02' AND F.FGCURRENT=1`;
const SQL_USUARIO = 'SELECT CDUSER, IDUSER, FGUSERENABLED FROM ADUSER WHERE IDUSER=@iduser';

async function coordenador(empresaId, fonteId, area) {
  if (!AREAS[area]) erro('Área do cliente fora de 52 (Sistema S) ou 53 (Setor Privado).');
  const regras = await agente.executarSelectNaFonte(empresaId, fonteId, { sql: SQL_REGRA_COORDENADOR, params: {}, limit: 10 });
  const se = regras.filter(r => String(r.TIPO) === '0'), senao = regras.filter(r => String(r.TIPO) === '1');
  if (regras.length !== 2 || se.length !== 1 || senao.length !== 1 || se[0].CAMPO !== 'areasupsoli' || String(se[0].OPERADOR) !== '0' ||
      !/^\d+$/.test(texto(se[0].COMPARA)) || !texto(se[0].MATRICULA) || !texto(senao[0].MATRICULA)) {
    erro('A regra do Coordenador (TEXTO62) mudou no formulário do SoftExpert. Revise a integração antes de abrir chamados.');
  }
  const matricula = texto(Number(area) === Number(se[0].COMPARA) ? se[0].MATRICULA : senao[0].MATRICULA);
  const usuarios = await agente.executarSelectNaFonte(empresaId, fonteId, { sql: SQL_USUARIO, params: { iduser: matricula }, limit: 2 });
  if (usuarios.length !== 1 || String(usuarios[0].FGUSERENABLED) !== '1') {
    erro('O coordenador definido pelo formulário para a área ' + area + ' (' + AREAS[area] + ') está inativo ou ambíguo no SoftExpert. Ajuste o formulário antes de abrir chamados.');
  }
  return matricula;
}

function dataLocal(instante = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return instante.getFullYear() + '-' + p(instante.getMonth() + 1) + '-' + p(instante.getDate());
}

/** Campos do formulário itsm. Valores iniciais: o processo pode alterá-los nas atividades seguintes. */
function montarCampos(d) {
  const s = d.solicitante || {}, c = d.cliente || {}, sv = d.servico || {}, m = d.modulo || {};
  if (!CANAIS.includes(d.canal)) erro('Canal de abertura inválido.');
  if (!AREAS[d.area]) erro('Área do cliente fora de 52 ou 53.');
  const produto = d.produto || 'Protheus';
  if (!PRODUTOS.includes(produto)) erro('Produto do chamado inválido.');
  // Protheus exige família e papel funcional; no SoftExpert os módulos não têm família
  // e os chamados da tela gravam esses campos vazios.
  const moduloOk = produto === 'Protheus' ? m.nome && m.familia && m.papel : m.nome;
  const obrigatorios = { 'CDUSER do solicitante': s.cduser, 'IDUSER do solicitante': s.iduser, solicitante: s.nome, 'e-mail do solicitante': s.email,
    cliente: c.nome, 'identificador do departamento': c.documento, coordenador: d.coordenador, assunto: d.titulo, descrição: d.descricao,
    serviço: sv.oid && sv.nome, módulo: moduloOk, 'nível de SLA': sv.nivel && sv.sla, 'prazo do SLA': sv.horas };
  const faltam = Object.entries(obrigatorios).filter(([, v]) => !texto(v)).map(([k]) => k);
  if (faltam.length) erro('Abertura incompleta: ' + faltam.join(', ') + '.');
  if (!/^\d{1,19}$/.test(texto(s.cduser)) || !/^\d{1,10}$/.test(texto(sv.nivel)) || !(Number(sv.horas) > 0)) erro('Identificadores numéricos inválidos na abertura.');
  const campos = {
    dp: c.nome, cnpjcpf: c.documento, cduser: s.cduser, iduser: s.iduser, nmsolicitante: s.nome, email: s.email,
    matrilogado: s.iduser, cdusat: s.iduser, codigousuario: s.nome + ' - ' + c.nome,
    dt: d.data || dataLocal(), texto31: d.titulo, paragrafo3: d.descricao,
    produto, md: m.nome, familia: m.familia, papelfuncional: m.papel,
    // Na abertura os quatro SLA nascem iguais (como nos chamados da tela); o workflow muda depois.
    servicos: sv.nome, oidservico: sv.oid, idsla: sv.sla, idslainicial: sv.sla, idslasalvarfina: sv.sla, idslaanterior: sv.sla, cdlevel: sv.nivel, slahoras: String(Number(sv.horas)),
    idslapa: 'PA', texto62: d.coordenador, areasupsoli: String(d.area), texto77: d.canal,
  };
  if (texto(s.cargo)) campos.func = s.cargo;
  if (texto(s.telefone)) campos.teleramal = s.telefone;
  for (const [k, v] of Object.entries(campos)) {
    campos[k] = texto(classificacao.textoIso(v));
    if (!campos[k] && ['familia', 'papelfuncional'].includes(k)) { delete campos[k]; continue; }
    if (k !== 'paragrafo3' && campos[k].length > 2040) erro('Campo ' + k + ' acima do tamanho aceito pelo SoftExpert.');
  }
  if (campos.texto31.length > 200) erro('Assunto acima de 200 caracteres.');
  if (campos.paragrafo3.length > 20000) erro('Descrição acima de 20.000 caracteres.');
  return campos;
}

function _linha(r) {
  if (!r) return null;
  return { id: r.id, canal: r.canal, chave: r.chave, referencia: r.referencia, estado: r.estado, protocolo: r.protocolo,
    arquivo: r.arquivo_nome ? { nome: r.arquivo_nome, sha256: r.arquivo_sha256, bytes: r.arquivo_bytes } : null,
    criadoEm: r.criado_em, atualizadoEm: r.atualizado_em, versao: r.versao, tentativas: r.tentativas, ultimoErro: r.ultimo_erro,
    problema: r.problema ?? null, reincidenciaDe: r.reincidencia_de ?? null, repeticaoAnexoEm: r.repeticao_anexo_em ?? null,
    eventos: JSON.parse(r.eventos_json || '[]') };
}

function consultar(empresaId, fonteId, canal, chave) {
  return _linha(getDB().prepare('SELECT * FROM softexpert_aberturas WHERE empresa_id=? AND fonte_id=? AND canal=? AND chave=?')
    .get(empresaId, fonteId, canal, chave));
}

/** Aberturas que ainda contam (qualquer estado menos recusada) para os itens informados. */
function itensEmAbertura(empresaId, fonteId, canal, itens) {
  if (!itens.length) return [];
  return getDB().prepare(`SELECT DISTINCT a.id, a.estado, a.protocolo, j.value item FROM softexpert_aberturas a, json_each(a.itens_json) j
    WHERE a.empresa_id=? AND a.fonte_id=? AND a.canal=? AND a.estado<>'recusada' AND j.value IN (${itens.map(() => '?').join(',')})`)
    .all(empresaId, fonteId, canal, ...itens.map(String));
}

function _atualizar(id, versao, mudancas, evento) {
  const db = getDB();
  return db.transaction(() => {
    const atual = db.prepare('SELECT * FROM softexpert_aberturas WHERE id=?').get(id);
    if (!atual || atual.versao !== versao) erro('A abertura foi alterada por outra operação. Atualize a prévia.', { conflito: true });
    const eventos = JSON.parse(atual.eventos_json || '[]');
    if (evento) eventos.push({ em: new Date().toISOString(), ...evento });
    const campos = { ...mudancas, eventos_json: JSON.stringify(eventos.slice(-MAX_EVENTOS)), atualizado_em: new Date().toISOString(), versao: versao + 1 };
    const chaves = Object.keys(campos);
    db.prepare(`UPDATE softexpert_aberturas SET ${chaves.map(k => k + '=?').join(',')} WHERE id=? AND versao=?`)
      .run(...chaves.map(k => campos[k]), id, versao);
    return db.prepare('SELECT * FROM softexpert_aberturas WHERE id=?').get(id);
  }).immediate();
}

/**
 * Última abertura (exceto recusada) do mesmo problema do cliente: cliente + assinatura do
 * erro, em qualquer ambiente (decisão do usuário, 18/12/2026).
 */
function ultimaDoProblema(empresaId, fonteId, problema) {
  if (!problema) return null;
  return _linha(getDB().prepare(`SELECT * FROM softexpert_aberturas WHERE empresa_id=? AND fonte_id=? AND problema=? AND estado<>'recusada'
    ORDER BY id DESC LIMIT 1`).get(empresaId, fonteId, problema));
}

/**
 * Reserva transacional antes de qualquer contato com o SoftExpert. Um registro por incidente/solicitação.
 * problema + anteriorId: a prévia conferiu no SoftExpert que a última abertura do problema
 * (anteriorId, ou nenhuma) não está em andamento. Se outra abertura do mesmo problema surgiu
 * entre a prévia e o clique (botão e job juntos), recusa: nunca dois chamados do mesmo problema.
 */
function reservar({ empresaId, fonteId, canal, chave, itens = [], dados, arquivo, autor, repetida = false, problema = null, anteriorId = null, reincidenciaDe = null }) {
  if (!CANAIS.includes(canal) || !texto(chave)) erro('Abertura sem canal ou identificação.');
  const db = getDB();
  return db.transaction(() => {
    const existente = db.prepare('SELECT * FROM softexpert_aberturas WHERE empresa_id=? AND fonte_id=? AND canal=? AND chave=?')
      .get(empresaId, fonteId, canal, chave);
    if (existente && existente.estado !== 'recusada') {
      erro(existente.protocolo ? 'Este incidente já tem o chamado ' + existente.protocolo + '.' : 'Já existe uma abertura em andamento para este incidente. Confira o resultado antes de tentar de novo.', { conflito: true });
    }
    if (problema && !repetida) {
      const ultima = db.prepare(`SELECT id, protocolo FROM softexpert_aberturas WHERE empresa_id=? AND fonte_id=? AND problema=? AND estado<>'recusada'
        ORDER BY id DESC LIMIT 1`).get(empresaId, fonteId, problema);
      if (ultima && ultima.id !== (anteriorId ?? null)) {
        erro('Este problema do cliente já tem ' + (ultima.protocolo ? 'o chamado ' + ultima.protocolo : 'uma abertura em andamento') + '. Atualize e confira.', { conflito: true });
      }
    }
    // repetida: o usuário confirmou gerar outro chamado para os mesmos itens (botão do e-mail).
    const outros = repetida ? [] : itensEmAbertura(empresaId, fonteId, canal, itens).filter(r => r.id !== existente?.id);
    if (outros.length) erro('Parte das ocorrências já pertence a outra abertura' + (outros[0].protocolo ? ' (chamado ' + outros[0].protocolo + ')' : '') + '.', { conflito: true });
    const agora = new Date().toISOString();
    const referencia = 'IAS-' + crypto.randomBytes(6).toString('hex').toUpperCase();
    const valores = [referencia, JSON.stringify(dados), JSON.stringify(itens.map(String)), arquivo.nome, arquivo.sha256, arquivo.bytes, autor || null, agora];
    if (existente) {
      db.prepare(`UPDATE softexpert_aberturas SET estado='reservada', protocolo=NULL, problema=?, reincidencia_de=?, referencia=?, dados_json=?, itens_json=?, arquivo_nome=?,
        arquivo_sha256=?, arquivo_bytes=?, autor=?, atualizado_em=?, versao=versao+1, ultimo_erro=NULL WHERE id=?`).run(problema, reincidenciaDe, ...valores, existente.id);
      return db.prepare('SELECT * FROM softexpert_aberturas WHERE id=?').get(existente.id);
    }
    const id = db.prepare(`INSERT INTO softexpert_aberturas (referencia, dados_json, itens_json, arquivo_nome, arquivo_sha256, arquivo_bytes, autor,
      atualizado_em, empresa_id, fonte_id, canal, chave, problema, reincidencia_de, estado, criado_em) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'reservada',?)`)
      .run(...valores, empresaId, fonteId, canal, chave, problema, reincidenciaDe, agora).lastInsertRowid;
    return db.prepare('SELECT * FROM softexpert_aberturas WHERE id=?').get(id);
  }).immediate();
}

function _transporte(empresaId, fonteId) {
  const cfg = require('./jade-pa-service').getConfig(empresaId, fonteId);
  if (!cfg?.usuarioSoftexpert) erro('Configure o usuário da Jaade no SoftExpert (Primeiro Atendimento) antes de abrir chamados.');
  const config = retornoConfig.resolver({ empresaId, fonteId, consultor: { idSoftexpert: String(cfg.usuarioSoftexpert) } });
  if (!config.disponivel) erro('Escrita no SoftExpert indisponível: ' + config.motivo);
  return { transporte: config.transporte, userId: String(config.userId) };
}

// DYNITSM.IDPROCESS só é preenchido depois de "Abrir Chamado" (ATV-SISTEMS01): enquanto o
// chamado está na ATV-01 o formulário só se liga ao workflow por GNASSOCFORMREG (teste 037476).
const FORM_DO_WORKFLOW = 'JOIN GNASSOCFORMREG G ON G.CDASSOC=W.CDASSOCREG JOIN DYNITSM D ON D.OID=G.OIDENTITYREG';
const SQL_CORRELACAO = `SELECT TOP 2 W.IDPROCESS FROM WFPROCESS W ${FORM_DO_WORKFLOW}
  WHERE D.TEXTO77=@canal AND D.CDUSER=@cduser AND D.PARAGRAFO3 LIKE @referencia`;
const SQL_CONFERIR = `SELECT W.IDPROCESS, W.FGSTATUS, D.IDPROCESS AS FORM_IDPROCESS, D.CDUSER, D.TEXTO77, D.IDSLAPA, D.TEXTO62, D.AREASUPSOLI,
  (SELECT COUNT(*) FROM WFPROCATTACHMENT X WHERE X.IDPROCESS=W.IDOBJECT)
   + (SELECT COUNT(*) FROM DYNITSMGRIDANEXO A WHERE A.OIDABC58815SXW3N8D=D.OID AND A.OIDARQUIVO1 IS NOT NULL) AS ANEXOS,
  (SELECT COUNT(*) FROM WFSTRUCT S WHERE S.IDPROCESS=W.IDOBJECT AND S.IDSTRUCT='ATV-01' AND S.FGSTATUS=2) AS NA_ATV01,
  (SELECT COUNT(*) FROM WFSTRUCT S WHERE S.IDPROCESS=W.IDOBJECT AND S.IDSTRUCT IN ('ATV-01','ATV-SISTEMS01') AND S.FGSTATUS=3) AS ABERTO,
  (SELECT STRING_AGG(S.IDSTRUCT, ', ') FROM WFSTRUCT S WHERE S.IDPROCESS=W.IDOBJECT AND S.FGSTATUS=2) AS ATIVAS
  FROM WFPROCESS W ${FORM_DO_WORKFLOW} WHERE W.IDPROCESS=@protocolo`;

async function _correlacionar(empresaId, fonteId, r) {
  const dados = JSON.parse(r.dados_json);
  const achados = await agente.executarSelectNaFonte(empresaId, fonteId, { sql: SQL_CORRELACAO,
    params: { canal: r.canal, cduser: dados.cduser, referencia: '%' + r.referencia + '%' }, limit: 2 });
  if (achados.length > 1) erro('Mais de um chamado com a referência ' + r.referencia + ' no SoftExpert. Confira manualmente.');
  return achados[0] ? texto(achados[0].IDPROCESS) : null;
}

/** Situação real do chamado na origem. Nunca conclui só pela resposta SOAP. */
async function conferir(empresaId, fonteId, protocolo) {
  const [w] = await agente.executarSelectNaFonte(empresaId, fonteId, { sql: SQL_CONFERIR, params: { protocolo }, limit: 1 });
  if (!w) return { existe: false };
  return { existe: true, protocolo: texto(w.IDPROCESS), idprocess: texto(w.FORM_IDPROCESS), ativo: String(w.FGSTATUS) === '1', canal: texto(w.TEXTO77), idslapa: texto(w.IDSLAPA),
    coordenador: !!texto(w.TEXTO62), area: texto(w.AREASUPSOLI), anexos: Number(w.ANEXOS) || 0, aberto: Number(w.ABERTO) > 0, naAtv01: Number(w.NA_ATV01) > 0,
    atividades: texto(w.ATIVAS) };
}

function _ultimoEnvio(r) {
  const envios = JSON.parse(r.eventos_json || '[]').filter(e => e.etapa === 'criacao' && e.resultado === 'enviando');
  return Date.parse(envios.at(-1)?.em || r.atualizado_em);
}

function _resumoResposta(r) { return { status: r?.Status || null, code: r?.Code ?? null, detalhe: texto(r?.Detail).slice(0, 300) || null }; }

async function _enviar(transporte, xml, operacao) {
  try { return { resposta: await soap.enviarOperacao({ ...transporte, xml, operacao }) }; }
  // Só falha de transporte deixa dúvida; erro local acontece antes de qualquer envio.
  catch (e) { return { falha: e, indeterminado: !!e.resultadoIndeterminado }; }
}

// O número do chamado entra no nome do anexo (ERROR_CLIENTE.LOG → ERROR_037493_CLIENTE.LOG) para identificar o arquivo.
function nomeComChamado(nome, protocolo) {
  const n = String(nome || ''), p = String(protocolo || '').replace(/[^A-Za-z0-9-]/g, '');
  if (!p || n.includes('_' + p + '_')) return n;
  return /^ERROR_/i.test(n) ? n.replace(/^ERROR_/i, 'ERROR_' + p + '_') : p + '_' + n;
}

// O número só existe depois da criação: grava DYNITSM.IDPROCESS (editEntityRecord, só esse campo)
// para o formulário já nascer ligado ao workflow, como nos chamados da tela. Falha para e é retomável.
async function _gravarIdProcesso(r, origem, transporte) {
  if (origem.idprocess === r.protocolo) return { r };
  const { resposta, falha } = await _enviar(transporte, soap.montarIdProcessoAbertura({ workflowId: r.protocolo }), 'editEntityRecord');
  if (falha || resposta.Status !== 'SUCCESS' || String(resposta.Code) !== '1') {
    return { parar: true, r: _atualizar(r.id, r.versao, { ultimo_erro: 'ID Processo não gravado no formulário: ' + (falha?.message || texto(resposta?.Detail) || resposta?.Code) },
      { etapa: 'idprocess', resultado: 'erro', resposta: resposta ? _resumoResposta(resposta) : null }) };
  }
  return { r: _atualizar(r.id, r.versao, {}, { etapa: 'idprocess', resultado: 'gravado', resposta: _resumoResposta(resposta) }) };
}

/** Executa as etapas que faltam, a partir do estado gravado. Chamado ao abrir e ao retomar. */
async function _prosseguir({ empresaId, fonteId, registro, arquivo }) {
  let r = registro;
  const dados = JSON.parse(r.dados_json);
  // Autentica e executa com o usuário de integração (o solicitante não tem permissão
  // de instanciar o ITSM-02 pela API: código -6 no teste real de 18/12/2026). O
  // solicitante segue no formulário (CDUSER, IDUSER, MATRILOGADO, CDUSAT, CODIGOUSUARIO).
  const { transporte, userId } = _transporte(empresaId, fonteId);
  if (arquivo && (arquivo.sha256 !== r.arquivo_sha256 || arquivo.nome !== r.arquivo_nome)) {
    erro('O arquivo mudou desde a reserva. Reabra a prévia e confira de novo.', { conflito: true });
  }

  if (['reservada', 'indeterminada'].includes(r.estado)) {
    const achado = await _correlacionar(empresaId, fonteId, r);
    if (achado) {
      r = _atualizar(r.id, r.versao, { estado: 'criada', protocolo: achado, ultimo_erro: null }, { etapa: 'criacao', resultado: 'conferido', detalhe: 'Chamado ' + achado + ' encontrado na origem pela referência.' });
    } else if (r.estado === 'indeterminada') {
      if (Date.now() - _ultimoEnvio(r) < ESPERA_RECONCILIAR_MS) {
        erro('A criação anterior ficou sem confirmação. Aguarde 10 minutos para conferir a origem antes de qualquer nova tentativa.', { conflito: true });
      }
      r = _atualizar(r.id, r.versao, { estado: 'recusada', ultimo_erro: 'Nenhum chamado encontrado na origem após a falta de confirmação.' },
        { etapa: 'criacao', resultado: 'conferido', detalhe: 'Sem chamado na origem com a referência. Nova abertura liberada.' });
      return _linha(r);
    } else {
      r = _atualizar(r.id, r.versao, { estado: 'enviando', tentativas: r.tentativas + 1 }, { etapa: 'criacao', resultado: 'enviando' });
      const { resposta, falha, indeterminado } = await _enviar(transporte,
        soap.montarAberturaChamado({ titulo: dados.texto31, userId, campos: dados }), 'newWorkflowEditData');
      if (falha) {
        r = _atualizar(r.id, r.versao, { estado: indeterminado ? 'indeterminada' : 'recusada', ultimo_erro: falha.message },
          { etapa: 'criacao', resultado: indeterminado ? 'sem_confirmacao' : 'erro', detalhe: falha.message });
        return _linha(r);
      }
      if (resposta.Status !== 'SUCCESS' || String(resposta.Code) !== '1' || !texto(resposta.RecordID)) {
        r = _atualizar(r.id, r.versao, { estado: 'recusada', ultimo_erro: 'SoftExpert recusou a abertura: ' + (texto(resposta.Detail) || resposta.Code) },
          { etapa: 'criacao', resultado: 'recusada', ...{ resposta: _resumoResposta(resposta) } });
        return _linha(r);
      }
      r = _atualizar(r.id, r.versao, { estado: 'criada', protocolo: texto(resposta.RecordID), ultimo_erro: null },
        { etapa: 'criacao', resultado: 'criado', resposta: _resumoResposta(resposta) });
    }
  }

  if (r.estado === 'criada') {
    const origem = await conferir(empresaId, fonteId, r.protocolo);
    if (!origem.existe) {
      r = _atualizar(r.id, r.versao, { ultimo_erro: 'Chamado ' + r.protocolo + ' ainda não aparece na origem.' }, { etapa: 'anexo', resultado: 'aguardando_origem' });
      return _linha(r);
    }
    const idp = await _gravarIdProcesso(r, origem, transporte);
    r = idp.r;
    if (idp.parar) return _linha(r);
    if (origem.anexos > 0) {
      r = _atualizar(r.id, r.versao, { estado: 'anexada', ultimo_erro: null }, { etapa: 'anexo', resultado: 'conferido', detalhe: origem.anexos + ' anexo(s) na origem.' });
    } else {
      if (!arquivo?.conteudo) erro('Arquivo indisponível para anexar. Reabra a prévia para retomar o envio do anexo.');
      const { resposta, falha } = await _enviar(transporte,
        soap.montarAnexoGradeAbertura({ workflowId: r.protocolo, nome: nomeComChamado(r.arquivo_nome, r.protocolo), conteudo: arquivo.conteudo, data: dataLocal(),
          texto: 'Error.log recebido pelo IA Service (' + r.canal + ')' }), 'newChildEntityRecord');
      const ok = !falha && resposta.Status === 'SUCCESS' && String(resposta.Code) === '1';
      if (!ok) {
        r = _atualizar(r.id, r.versao, { ultimo_erro: 'Anexo não confirmado: ' + (falha?.message || texto(resposta?.Detail) || resposta?.Code) },
          { etapa: 'anexo', resultado: 'erro', resposta: resposta ? _resumoResposta(resposta) : null });
        return _linha(r);
      }
      r = _atualizar(r.id, r.versao, { estado: 'anexada', ultimo_erro: null }, { etapa: 'anexo', resultado: 'anexado', resposta: _resumoResposta(resposta) });
    }
  }

  if (r.estado === 'anexada') {
    const antes = await conferir(empresaId, fonteId, r.protocolo);
    // Desde a rev. 5535 o chamado da integração pula a ATV-01: só executa "Abrir Chamado" se ela estiver ativa.
    if (!antes.aberto && antes.naAtv01) {
      // Retomada de abertura anterior a esta etapa: garante o ID Processo antes de "Abrir Chamado".
      const idp = await _gravarIdProcesso(r, antes, transporte);
      r = idp.r;
      if (idp.parar) return _linha(r);
      const { resposta, falha } = await _enviar(transporte, soap.montarExecucaoAbertura({ workflowId: r.protocolo, userId }), 'executeActivity');
      const ok = !falha && resposta.Status === 'SUCCESS' && String(resposta.Code) === '1';
      const depois = await conferir(empresaId, fonteId, r.protocolo);
      if (!depois.aberto) {
        const motivo = falha?.message || texto(resposta?.Detail) || String(resposta?.Code);
        r = _atualizar(r.id, r.versao, { estado: ok ? 'anexada' : 'aguardando_automatica', ultimo_erro: ok ? 'Execução confirmada pela API, mas a ATV-01 ainda não aparece concluída na origem.'
          : 'O SoftExpert não executou "Abrir Chamado" (' + motivo + '). A própria ATV-01 executa automaticamente em até 4 horas.' },
          { etapa: 'execucao', resultado: ok ? 'aguardando_origem' : 'recusada', resposta: resposta ? _resumoResposta(resposta) : null, origem: depois });
        return _linha(r);
      }
      r = _atualizar(r.id, r.versao, {}, { etapa: 'execucao', resultado: 'executado', resposta: resposta ? _resumoResposta(resposta) : null });
    }
  }

  if (['anexada', 'aguardando_automatica', 'concluida'].includes(r.estado)) {
    const origem = await conferir(empresaId, fonteId, r.protocolo);
    const pronto = origem.existe && origem.aberto && origem.canal === r.canal && origem.idslapa === 'PA' && origem.anexos > 0;
    r = _atualizar(r.id, r.versao, { estado: pronto ? 'concluida' : r.estado, ultimo_erro: pronto ? null : r.ultimo_erro },
      { etapa: 'conferencia', resultado: pronto ? 'conferido' : 'pendente', origem });
  }
  return _linha(r);
}

/**
 * Abre um chamado. O canal entrega os campos já validados e o arquivo com nome,
 * bytes e hash conferidos. Revalide no servidor antes de chamar: aqui só se
 * garante unicidade, ordem das etapas e conferência na origem.
 */
async function abrir({ empresaId, fonteId, canal, chave, itens, campos, arquivo, autor, repetida = false, problema = null, anteriorId = null, reincidenciaDe = null }) {
  if (!habilitada(empresaId)) erro('Abertura no SoftExpert desligada. Ative em IA Gestão › Parâmetros por Empresa › IA Service · Abertura no SoftExpert.');
  if (!arquivo?.conteudo || !Buffer.isBuffer(arquivo.conteudo)) erro('Arquivo da abertura ausente.');
  const sha256 = crypto.createHash('sha256').update(arquivo.conteudo).digest('hex');
  _transporte(empresaId, fonteId);
  const registro = reservar({ empresaId, fonteId, canal, chave, itens, repetida, problema, anteriorId, reincidenciaDe,
    dados: { ...campos }, arquivo: { nome: arquivo.nome, sha256, bytes: arquivo.conteudo.length }, autor });
  // A referência entra na descrição: é por ela que a origem é consultada se a resposta se perder.
  const dados = { ...campos, paragrafo3: campos.paragrafo3 + '\n\nReferência IA Service: ' + registro.referencia };
  const r = _atualizar(registro.id, registro.versao, { dados_json: JSON.stringify(dados) }, { etapa: 'reserva', resultado: 'reservado', autor: autor || null });
  return _prosseguir({ empresaId, fonteId, registro: r, arquivo: { ...arquivo, sha256 } });
}


// Situação do chamado no SoftExpert (WFPROCESS.FGSTATUS, conferido em 18/12/2026: 1 = em
// andamento, 3 = cancelado, 4 = encerrado; chamado cancelado pode nem existir mais).
// Só "em andamento" segura um novo chamado do mesmo problema. Sem resposta = lança erro:
// quem chama deixa pendente, nunca abre no escuro.
const SQL_SITUACAO = 'SELECT TOP 2 W.FGSTATUS FROM WFPROCESS W WHERE W.IDPROCESS=@protocolo';
async function situacaoChamado(empresaId, fonteId, protocolo) {
  let rows;
  try { rows = await agente.executarSelectNaFonte(empresaId, fonteId, { sql: SQL_SITUACAO, params: { protocolo: String(protocolo) }, limit: 2 }); }
  catch { erro('Não foi possível conferir no SoftExpert a situação do chamado ' + protocolo + '. Tente de novo mais tarde.'); }
  if (!rows?.length) return 'inexistente';
  if (rows.length > 1) erro('Chamado ' + protocolo + ' ambíguo no SoftExpert.');
  return String(rows[0].FGSTATUS) === '1' ? 'em_andamento' : 'finalizado';
}

/**
 * Mesmo problema com chamado em andamento: o novo error.log vai para a grade "Anexar
 * Documentos" do chamado aberto, no máximo um por dia por chamado. Falha no anexo não
 * desfaz a ligação do e-mail: devolve o motivo para a tela/registro.
 */
async function anexarRepeticao({ empresaId, fonteId, aberturaId, arquivo, rotulo }) {
  if (!habilitada(empresaId)) erro('Abertura no SoftExpert desligada.');
  const r = getDB().prepare('SELECT * FROM softexpert_aberturas WHERE id=? AND empresa_id=? AND fonte_id=?').get(aberturaId, empresaId, fonteId);
  if (!r?.protocolo) erro('Chamado do problema indisponível.');
  const hoje = dataLocal();
  if (!arquivo?.conteudo || !Buffer.isBuffer(arquivo.conteudo)) return { anexado: false, motivo: 'Arquivo do e-mail indisponível para anexar.' };
  // Reserva o anexo do dia antes de enviar: botão e job ao mesmo tempo nunca anexam dois.
  const db = getDB();
  const reservado = db.prepare(`UPDATE softexpert_aberturas SET repeticao_anexo_em=? WHERE id=? AND (repeticao_anexo_em IS NULL OR repeticao_anexo_em<>?)`)
    .run(hoje, r.id, hoje).changes;
  if (!reservado) return { anexado: false, motivo: 'O chamado ' + r.protocolo + ' já recebeu o log de uma repetição hoje.' };
  const liberar = () => db.prepare('UPDATE softexpert_aberturas SET repeticao_anexo_em=? WHERE id=? AND repeticao_anexo_em=?').run(r.repeticao_anexo_em, r.id, hoje);
  let resposta, falha, nome;
  try {
    const { transporte } = _transporte(empresaId, fonteId);
    nome = nomeComChamado(arquivo.nome, r.protocolo).replace(/(\.[A-Za-z0-9]+)?$/, m => '_' + hoje.replace(/-/g, '') + (m || ''));
    ({ resposta, falha } = await _enviar(transporte, soap.montarAnexoGradeAbertura({ workflowId: r.protocolo, nome, conteudo: arquivo.conteudo,
      data: hoje, texto: classificacao.textoIso(rotulo || 'Nova ocorrência do mesmo erro recebida pelo IA Service') }), 'newChildEntityRecord'));
  } catch (e) { liberar(); throw e; }
  const ok = !falha && resposta?.Status === 'SUCCESS' && String(resposta.Code) === '1';
  // Falha com resposta incerta (tempo esgotado) mantém a reserva: talvez o anexo tenha entrado.
  if (!ok && !falha?.resultadoIndeterminado) liberar();
  try {
    _atualizar(r.id, r.versao, {}, { etapa: 'repeticao', resultado: ok ? 'anexado' : 'erro', resposta: resposta ? _resumoResposta(resposta) : null });
  } catch { /* registro do evento apenas */ }
  return ok ? { anexado: true, nome } : { anexado: false, motivo: 'Anexo da repetição não confirmado no SoftExpert.' };
}
/** Retoma só a etapa pendente (ou concilia uma criação sem confirmação). */
async function retomar({ empresaId, fonteId, canal, chave, arquivo }) {
  if (!habilitada(empresaId)) erro('Abertura no SoftExpert desligada.');
  const r = getDB().prepare('SELECT * FROM softexpert_aberturas WHERE empresa_id=? AND fonte_id=? AND canal=? AND chave=?').get(empresaId, fonteId, canal, chave);
  if (!r) erro('Nenhuma abertura registrada para este incidente.');
  if (r.estado === 'recusada') erro('A última tentativa foi recusada. Revise a prévia e confirme uma nova abertura.');
  let registro = r;
  if (r.estado === 'enviando') {
    // Processo interrompido durante o envio: vira dúvida e passa pela conferência na origem.
    if (Date.now() - _ultimoEnvio(r) < ESPERA_RECONCILIAR_MS) erro('Envio em andamento. Aguarde e atualize.', { conflito: true });
    registro = _atualizar(r.id, r.versao, { estado: 'indeterminada', ultimo_erro: 'Envio interrompido sem resposta.' }, { etapa: 'criacao', resultado: 'sem_confirmacao' });
  }
  const sha256 = arquivo?.conteudo ? crypto.createHash('sha256').update(arquivo.conteudo).digest('hex') : r.arquivo_sha256;
  return _prosseguir({ empresaId, fonteId, registro, arquivo: arquivo ? { ...arquivo, sha256 } : null });
}

module.exports = { habilitada, coordenador, montarCampos, reservar, consultar, itensEmAbertura, conferir, abrir, retomar, ultimaDoProblema, situacaoChamado, anexarRepeticao, dataLocal, AREAS, CHAVE_PARAMETRO, FINAIS };
