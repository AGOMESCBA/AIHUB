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
const classificacao = require('./softexpert-classificacao');

const CANAIS = ['IA-EMAIL', 'IA-WHATSAPP'];
const PRODUTOS = ['Protheus', 'SoftExpert'];
const AREAS = { 52: 'SISTEMA S', 53: 'SETOR PRIVADO' };
const MAX_EVENTOS = 50;
// Sem espera para reconciliar (decisão do usuário, 23/12/2026, ciente do risco de chamado
// duplicado): criação sem confirmação ('indeterminada': o envio terminou e a resposta se perdeu)
// é conferida na origem pela referência na hora; não achou, a nova abertura é liberada no mesmo momento.
// Trava de concorrência MANTIDA (decisão do usuário, 23/12): abertura em envio ('reservada' ou
// 'enviando') ninguém toca por POSSE_ENVIO_MS, para o job e o botão nunca enviarem a mesma criação
// ao mesmo tempo. Passado o prazo (processo caiu no meio), vale como dúvida e é conferida na origem.
const POSSE_ENVIO_MS = 10 * 60 * 1000;
const EM_ENVIO = ['reservada', 'enviando'];
const FINAIS = ['concluida'];

const erro = (mensagem, extra = {}) => { throw Object.assign(new Error(mensagem), { radar: true, ...extra }); };
const texto = v => v == null ? '' : String(v).trim();

// Chave da empresa: desde 19/12/2026 nas Configurações da Jaade (jaade-empresa-config).
function habilitada(empresaId) {
  return require('./jaade-empresa-config').aberturaHabilitada(empresaId);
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
  const iso = v => texto(classificacao.textoIso(v));
  const moduloOk = produto === 'Protheus' ? iso(m.nome) && iso(m.familia) && iso(m.papel) : m.nome;
  const obrigatorios = { 'CDUSER do solicitante': s.cduser, 'IDUSER do solicitante': s.iduser, solicitante: s.nome, 'e-mail do solicitante': s.email,
    cliente: c.nome, 'identificador do departamento': c.documento, coordenador: d.coordenador, assunto: d.titulo, descrição: d.descricao,
    serviço: iso(sv.oid) && sv.nome, módulo: moduloOk, 'nível de SLA': iso(sv.nivel) && sv.sla, 'prazo do SLA': sv.horas };
  const faltam = Object.entries(obrigatorios).filter(([, v]) => !iso(v)).map(([k]) => k);
  if (faltam.length) erro('Abertura incompleta: ' + faltam.join(', ') + '.');
  if (!/^\d{1,19}$/.test(texto(s.cduser)) || !/^\d{1,10}$/.test(texto(sv.nivel)) || !Number.isFinite(Number(sv.horas)) || !(Number(sv.horas) > 0)) erro('Identificadores numéricos inválidos na abertura.');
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
    campos[k] = iso(v);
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
    // Marca de trabalho do saneamento (PA4-G): conclusão gravada já com a prova sai da fila de
    // verificação. Qualquer outra gravação muda a versão e a abertura volta a ser verificada.
    if (conclusaoComprovada({ ...atual, ...campos })) campos.prova_versao = versao + 1;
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
    const valores = [referencia, JSON.stringify(dados), JSON.stringify(itens.map(String)), arquivo?.nome || null, arquivo?.sha256 || null, arquivo?.bytes ?? null, autor || null, agora];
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
  // Caminho Antigo/Novo decidido uma vez: trocar a chave no meio não mistura os dois no mesmo chamado.
  const modo = require('../../../IAHUB/backend/central-apis/chaves').modoAtual('svc-jaade-abertura', empresaId);
  return { transporte: { ...config.transporte, rotina: 'svc-jaade-abertura', empresaId, modo }, userId: String(config.userId) };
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
    cduser: texto(w.CDUSER), coordenador: !!texto(w.TEXTO62), area: texto(w.AREASUPSOLI), anexos: Number(w.ANEXOS) || 0, aberto: Number(w.ABERTO) > 0, naAtv01: Number(w.NA_ATV01) > 0,
    atividades: texto(w.ATIVAS) };
}

// ── Critério único de conclusão (auditoria PA4-B, 18/12/2026) ──
// Criação, retomada, reconciliação e os vínculos locais (WhatsApp, Radar) usam o mesmo
// critério. Identidade: o workflow é o da abertura, o formulário está ligado a ele
// (IDPROCESS) e é do mesmo solicitante (CDUSER) e canal. Conclusão: além da identidade,
// "Abrir Chamado" executado, PA no IDSLAPA e anexo presente.
function _cduserDa(r) {
  if (r.cduser !== undefined) return texto(r.cduser);
  try { return texto(JSON.parse(r.dados_json || '{}').cduser); } catch { return ''; }
}
/** Divergências de identidade. IDPROCESS vazio ainda não é divergência (preenchido depois da criação). */
function divergenciasIdentidade(r, origem) {
  if (!origem?.existe) return ['chamado não encontrado na origem'];
  const d = [];
  const protocolo = texto(r.protocolo), cduser = _cduserDa(r);
  if (!protocolo || origem.protocolo !== protocolo) d.push('workflow');
  if (origem.idprocess && origem.idprocess !== protocolo) d.push('IDPROCESS do formulário');
  if (!cduser || origem.cduser !== cduser) d.push('solicitante do formulário');
  if (origem.canal !== r.canal) d.push('canal');
  return d;
}
/** Tudo o que falta para a abertura valer como concluída. Lista vazia = conclusão comprovada. */
function divergenciasConclusao(r, origem) {
  const d = divergenciasIdentidade(r, origem);
  if (!origem?.existe) return d;
  if (!origem.idprocess && !d.includes('IDPROCESS do formulário')) d.push('IDPROCESS do formulário');
  if (origem.idslapa !== 'PA') d.push('Primeiro Atendimento');
  if (!origem.aberto) d.push('Abrir Chamado');
  // D-3 (23/12/2026): no WhatsApp o anexo nunca segura a abertura. Ele tem situação própria
  // em jaade_solicitacoes (anexo_status pendente/enviado/falhou) com novas tentativas e aviso.
  if (r.canal !== 'IA-WHATSAPP' && !(Number(origem.anexos) > 0)) d.push('anexo');
  return d;
}
/**
 * Conclusão comprovada pelo histórico local: estado concluída e a última conferência na
 * origem aprovada pelo critério único. Um "concluida" sem essa prova (registro antigo,
 * gravação parcial) ou com divergência posterior não liga, não libera e não avisa.
 */
function conclusaoComprovada(r) {
  if (!r || r.estado !== 'concluida' || !r.protocolo) return false;
  let eventos = [];
  try { eventos = JSON.parse(r.eventos_json || '[]'); } catch { return false; }
  if (!Array.isArray(eventos)) return false;
  const ultima = eventos.filter(e => e && e.etapa === 'conferencia').at(-1);
  return ultima?.resultado === 'conferido' && divergenciasConclusao(r, ultima.origem).length === 0;
}
/**
 * Recusa explícita da origem (critério único reprovado numa conferência feita fora do
 * _prosseguir, por exemplo no vínculo do WhatsApp). Uma abertura concluída volta a
 * aguardar a origem: o PA segura o chamado e a reconciliação só a conclui com nova prova.
 * Nunca envia nada ao SoftExpert.
 */
function registrarDivergencia(empresaId, fonteId, canal, chave, origem, divergencias) {
  const r = getDB().prepare('SELECT * FROM softexpert_aberturas WHERE empresa_id=? AND fonte_id=? AND canal=? AND chave=?').get(empresaId, fonteId, canal, chave);
  if (!r) return null;
  const perdeu = r.estado === 'concluida';
  return _linha(_atualizar(r.id, r.versao,
    perdeu ? { estado: 'aguardando_automatica', ultimo_erro: 'Conclusão não confirmada na origem: ' + divergencias.join(', ') + '.' } : {},
    { etapa: 'conferencia', resultado: 'divergente', divergencias, origem }));
}

/**
 * Prova local exigida imediatamente antes de informar o número ao cliente (PA4-C, 19/12/2026):
 * a abertura da mesma empresa, fonte, canal e chave, com o mesmo protocolo, do mesmo
 * solicitante e com a conclusão comprovada. Ausente, divergente ou revogada: não envia.
 * Só lê o banco local.
 */
function provaParaAviso(empresaId, fonteId, canal, chave, protocolo, cduser) {
  const r = getDB().prepare('SELECT * FROM softexpert_aberturas WHERE empresa_id=? AND fonte_id=? AND canal=? AND chave=?')
    .get(Number(empresaId), fonteId, canal, chave);
  if (!r) return { ok: false, motivo: 'abertura não encontrada' };
  if (!texto(protocolo) || texto(r.protocolo) !== texto(protocolo)) return { ok: false, motivo: 'protocolo diferente da abertura' };
  if (!texto(cduser) || _cduserDa(r) !== texto(cduser)) return { ok: false, motivo: 'solicitante diferente da abertura' };
  if (!conclusaoComprovada(r)) return { ok: false, motivo: 'conclusão sem prova válida na origem' };
  return { ok: true };
}

/**
 * Aberturas já marcadas como concluídas, sem prova válida, entre os números informados
 * (PA4-D). Usado pelo Primeiro Atendimento só com os números da própria seleção: a busca
 * fica limitada aos elegíveis do ciclo e não percorre o histórico. Só local.
 */
function concluidasSemProva(empresaId, fonteId, protocolos) {
  const lista = [...new Set((protocolos || []).map(texto).filter(Boolean))];
  const achadas = [];
  for (let i = 0; i < lista.length; i += 200) {
    const parte = lista.slice(i, i + 200);
    achadas.push(...getDB().prepare(`SELECT * FROM softexpert_aberturas WHERE empresa_id=? AND fonte_id=? AND estado='concluida'
      AND protocolo IN (${parte.map(() => '?').join(',')}) ORDER BY id`).all(Number(empresaId), fonteId, ...parte));
  }
  return achadas.filter(r => !conclusaoComprovada(r)).map(r => ({ id: r.id, canal: r.canal, estado: r.estado, protocolo: r.protocolo,
    referencia: r.referencia, criadoEm: r.criado_em, atualizadoEm: r.atualizado_em, semProva: true }));
}

// Histórico legível = JSON de lista. Fora disso nenhuma etapa consegue acrescentar evento.
function _historicoLegivel(r) {
  try { return Array.isArray(JSON.parse(r.eventos_json || '[]')); } catch { return false; }
}
function _eventosSeguros(r) {
  try { const e = JSON.parse(r.eventos_json || '[]'); return Array.isArray(e) ? e.filter(x => x && typeof x === 'object') : []; } catch { return []; }
}
const MOTIVO_HISTORICO_ILEGIVEL = 'Histórico da abertura ilegível: o conteúdo original foi preservado para revisão humana e a abertura fica retida até nova conferência na origem.';
/**
 * Histórico ilegível (PA4-F): o texto original é guardado inteiro num evento novo, para revisão
 * humana, e a abertura passa ao estado informado. Concluída vira aguardando_automatica: nunca
 * libera o PA nem avisa o cliente sem nova prova. Não mexe em criado_em nem atualizado_em
 * (prazos dos alertas e da reconciliação). Mesma versão lida, senão conflito.
 */
function _repararHistorico(r, estado) {
  const eventos = [{ em: new Date().toISOString(), etapa: 'historico', resultado: 'ilegivel', historicoOriginal: String(r.eventos_json ?? '') }];
  const res = getDB().prepare('UPDATE softexpert_aberturas SET estado=?, eventos_json=?, ultimo_erro=?, versao=versao+1 WHERE id=? AND versao=?')
    .run(estado, JSON.stringify(eventos), MOTIVO_HISTORICO_ILEGIVEL, r.id, r.versao);
  if (!res.changes) erro('A abertura foi alterada por outra operação.', { conflito: true });
  console.warn(`[IA Service] Abertura ${r.id}: histórico ilegível preservado para revisão; abertura retida até nova conferência.`);
}

// Saneamento das concluídas sem prova (PA4-D, PA4-E, PA4-F, PA4-G). Toda conclusão gravada por
// este serviço já leva a conferência aprovada, e uma recusa posterior rebaixa a abertura; então
// só registros antigos, gravações parciais ou históricos corrompidos ficam "concluida" sem prova.
// Fila de trabalho no próprio banco (migração 117): o índice parcial guarda só as concluídas
// cuja versão ainda não foi verificada. Qualquer gravação muda a versão, então uma alteração
// tardia (inclusive de id menor) volta à fila; o reinício e os processos filhos enxergam o mesmo
// avanço; e o agendador sabe em uma consulta indexada se há trabalho. prova_versao nunca prova
// nada: aviso, PA e vínculos continuam exigindo conclusaoComprovada no histórico.
// Cada execução lê no máximo `leitura` registros da fila por canal (padrão 2000) e muda o estado
// de no máximo `lote` (padrão 200). Metade da leitura vem do topo (ids mais novos, os que o PA
// está segurando agora); a outra metade começa num ponto sorteado entre os demais e dá a volta,
// para que uma falha persistente não segure o resto. Registro tratado sai da fila, então as
// execuções seguintes não releem o que já foi visto.
const LOTE_SANEAMENTO = 200;
const LEITURA_SANEAMENTO = 2000;
const _FILA = `FROM softexpert_aberturas WHERE empresa_id=? AND fonte_id=? AND canal=? AND estado='concluida' AND (prova_versao IS NULL OR prova_versao<>versao)`;
const _COLUNAS = 'SELECT id, empresa_id, fonte_id, canal, chave, estado, protocolo, versao, dados_json, eventos_json ';
const SQL_FILA_TOPO = _COLUNAS + _FILA + ' ORDER BY id DESC LIMIT ?';
const SQL_FILA_FAIXA = _COLUNAS + _FILA + ' AND id>=? AND id<? ORDER BY id LIMIT ?';
const SQL_FILA_EXISTE = 'SELECT 1 ' + _FILA + ' LIMIT 1';
const SQL_FILA_MENOR = 'SELECT MIN(id) menor ' + _FILA;
const _canaisDe = canal => canal ? [canal] : CANAIS;

/** Há concluída ainda não verificada? Uma consulta no índice parcial; igual em todos os processos. */
function haConcluidasParaSanear(empresaId, fonteId, canal = null) {
  const q = getDB().prepare(SQL_FILA_EXISTE);
  return _canaisDe(canal).some(c => !!q.get(Number(empresaId), fonteId, c));
}
function _filaSaneamento(empresaId, fonteId, canal, leitura, inicio) {
  const db = getDB(), e = Number(empresaId);
  const topo = db.prepare(SQL_FILA_TOPO).all(e, fonteId, canal, Math.max(1, Math.ceil(leitura / 2)));
  if (topo.length < Math.ceil(leitura / 2) || topo.length >= leitura) return topo;   // fila inteira já veio
  const teto = topo.at(-1).id;                     // o restante fica abaixo do topo
  const menor = db.prepare(SQL_FILA_MENOR).get(e, fonteId, canal)?.menor;
  if (menor == null || menor >= teto) return topo;
  const de = inicio == null ? menor + Math.floor(Math.random() * (teto - menor)) : Math.min(Math.max(Number(inicio), menor), teto - 1);
  const q = db.prepare(SQL_FILA_FAIXA), resto = leitura - topo.length;
  const linhas = q.all(e, fonteId, canal, de, teto, resto);
  if (linhas.length < resto) linhas.push(...q.all(e, fonteId, canal, menor, de, resto - linhas.length));
  return topo.concat(linhas);
}
/**
 * Verifica a fila (por canal). Com prova: marca a versão verificada (sem mudar versão nem datas).
 * Sem prova: volta a aguardar a origem. Histórico ilegível: preservado e retido. Falha ou
 * conflito: fica na fila, contado em `falhas`, sem impedir as demais.
 * Só o banco local; nunca escreve no SoftExpert.
 */
function sanearConcluidas(empresaId, fonteId, canal = null, { lote = LOTE_SANEAMENTO, leitura = LEITURA_SANEAMENTO, inicio = null } = {}) {
  const r0 = { verificadas: 0, rebaixadas: 0, ilegiveis: 0, falhas: 0 };
  const maxMudancas = Math.max(1, Number(lote) || LOTE_SANEAMENTO);
  const maxLeitura = Math.max(2, Number(leitura) || LEITURA_SANEAMENTO);   // topo + ao menos um sorteado
  const db = getDB();
  const marcar = db.prepare('UPDATE softexpert_aberturas SET prova_versao=versao WHERE id=? AND versao=? AND estado=\'concluida\'');
  for (const c of _canaisDe(canal)) {
    const comprovadas = [];
    let mudancas = 0;
    for (const r of _filaSaneamento(empresaId, fonteId, c, maxLeitura, inicio)) {
      if (mudancas >= maxMudancas) break;
      try {
        if (!_historicoLegivel(r)) { _repararHistorico(r, 'aguardando_automatica'); r0.ilegiveis++; r0.rebaixadas++; mudancas++; continue; }
        if (conclusaoComprovada(r)) { comprovadas.push(r); continue; }
        // Mesma versão avaliada: se outra operação mudou a abertura, o rebaixamento não acontece
        // e a abertura continua na fila para a próxima execução.
        _atualizar(r.id, r.versao, { estado: 'aguardando_automatica', ultimo_erro: 'Conclusão não confirmada na origem: conclusão sem conferência válida na origem.' },
          { etapa: 'conferencia', resultado: 'divergente', divergencias: ['conclusão sem conferência válida na origem'], origem: null });
        r0.rebaixadas++; mudancas++;
      } catch { r0.falhas++; }
    }
    // Marcas numa transação só (uma gravação em disco). Versão diferente = outra operação mudou: fica na fila.
    try { db.transaction(() => { for (const r of comprovadas) r0.verificadas += marcar.run(r.id, r.versao).changes; })(); }
    catch { r0.falhas += comprovadas.length; }
  }
  if (r0.falhas) console.warn(`[IA Service] Saneamento das aberturas (empresa ${Number(empresaId)}): ${r0.falhas} registro(s) não puderam ser verificados agora; seguem na fila.`);
  return r0;
}
/** Compatível com as chamadas anteriores: devolve só o número de rebaixadas. */
function sanearConcluidasSemProva(empresaId, fonteId, canal = null, opcoes = {}) {
  return sanearConcluidas(empresaId, fonteId, canal, opcoes).rebaixadas;
}

function _ultimoEnvio(r) {
  const envios = _eventosSeguros(r).filter(e => e.etapa === 'criacao' && e.resultado === 'enviando');
  return Date.parse(envios.at(-1)?.em || r.atualizado_em);
}
/** Abertura em envio dentro da posse: outra operação está trabalhando nela agora. */
function _emEnvio(r, agora = Date.now()) {
  return EM_ENVIO.includes(r.estado) && agora - _ultimoEnvio(r) < POSSE_ENVIO_MS;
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
  // Nunca sobrescreve um formulário ligado a outro workflow (PA4-B): só preenche o vazio.
  if (origem.idprocess) erro('O formulário está ligado a outro IDPROCESS na origem. Confira no SoftExpert.');
  const { resposta, falha } = await _enviar(transporte, soap.montarIdProcessoAbertura({ workflowId: r.protocolo }), 'editEntityRecord');
  if (falha || resposta.Status !== 'SUCCESS' || String(resposta.Code) !== '1') {
    return { parar: true, r: _atualizar(r.id, r.versao, { ultimo_erro: 'ID Processo não gravado no formulário: ' + (falha?.message || texto(resposta?.Detail) || resposta?.Code) },
      { etapa: 'idprocess', resultado: 'erro', resposta: resposta ? _resumoResposta(resposta) : null }) };
  }
  return { r: _atualizar(r.id, r.versao, {}, { etapa: 'idprocess', resultado: 'gravado', resposta: _resumoResposta(resposta) }) };
}

/** Divergência de identidade antes de escrever no SoftExpert: registra e devolve a linha (nada é enviado). Sem divergência: null. */
function _divergenteAntesDeEscrever(r, origem) {
  const div = divergenciasIdentidade(r, origem);
  if (!div.length) return null;
  return _atualizar(r.id, r.versao, { ultimo_erro: 'Divergência na origem: ' + div.join(', ') + '. Nada foi enviado; confira no SoftExpert.' },
    { etapa: 'conferencia', resultado: 'divergente', divergencias: div, origem });
}

/** Executa as etapas que faltam, a partir do estado gravado. Chamado ao abrir e ao retomar. */
/**
 * Arquivo original dentro de um .ZIP, com o nome do cliente preservado (PROGRAMA.EXE → PROGRAMA_EXE.ZIP).
 * Usado quando o SoftExpert pode não aceitar o arquivo solto: tipo fora da lista ou acima de 16 MB.
 */
async function _compactarAnexo(arquivo) {
  const interno = String(arquivo.nome || '').replace(/[\\/\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim() || 'anexo';
  const zip = new (require('jszip'))();
  zip.file(interno, arquivo.conteudo);
  return { nome: soap.nomeAnexoWhatsapp(interno.replace(/\./g, '_') + '.zip'),
    conteudo: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } }) };
}

/**
 * Anexo do WhatsApp na grade "Anexar Documentos" (regra própria do canal: nome normalizado,
 * qualquer tipo). Nunca lança: montagem recusada, transporte e resposta do SoftExpert
 * viram { ok:false, motivo } para o chamado seguir sem o arquivo (D-3).
 */
async function _anexarWhatsapp(transporte, protocolo, arquivo, descricao) {
  // definitivo: repetir não resolve (arquivo vazio, montagem recusada). O tipo nunca impede o envio.
  if (!Buffer.isBuffer(arquivo?.conteudo) || !arquivo.conteudo.length) return { ok: false, definitivo: true, motivo: 'Arquivo vazio ou indisponível.' };
  let nome, xml, bytes;
  try {
    let base = soap.nomeAnexoWhatsapp(arquivo.nome, arquivo.mime), conteudo = arquivo.conteudo;
    if (!base || conteudo.length > soap.COMPACTAR_ACIMA_WHATSAPP) ({ nome: base, conteudo } = await _compactarAnexo(arquivo));
    nome = nomeComChamado(base, protocolo);
    bytes = conteudo.length;
    xml = soap.montarAnexoGradeAbertura({ workflowId: String(protocolo), nome, conteudo, data: dataLocal(), texto: descricao, regra: 'whatsapp' });
  } catch (e) { return { ok: false, definitivo: true, nome, motivo: 'Anexo recusado na montagem: ' + e.message }; }
  const { resposta, falha, indeterminado } = await _enviar({ ...transporte, timeoutMs: 30000 + Math.ceil(bytes / (1024 * 1024)) * 3000 }, xml, 'newChildEntityRecord');
  if (!falha && resposta?.Status === 'SUCCESS' && String(resposta?.Code) === '1') return { ok: true, nome, resposta };
  return { ok: false, nome, indeterminado: !!indeterminado, resposta: resposta || null,
    motivo: 'SoftExpert não confirmou o anexo: ' + String(falha?.message || texto(resposta?.Detail) || resposta?.Code || 'sem resposta').slice(0, 300) };
}

async function _prosseguir({ empresaId, fonteId, registro, arquivo, anexoPendente = null }) {
  let r = registro;
  const dados = JSON.parse(r.dados_json);
  // Autentica e executa com o usuário de integração (o solicitante não tem permissão
  // de instanciar o ITSM-02 pela API: código -6 no teste real de 18/12/2026). O
  // solicitante segue no formulário (CDUSER, IDUSER, MATRILOGADO, CDUSAT, CODIGOUSUARIO).
  const { transporte, userId } = _transporte(empresaId, fonteId);
  if (arquivo && (arquivo.sha256 !== r.arquivo_sha256 || arquivo.nome !== r.arquivo_nome)) {
    if (r.estado === 'reservada' && !r.protocolo) {
      r = _atualizar(r.id, r.versao, { estado: 'recusada', ultimo_erro: 'Arquivo atualizado antes do envio ao SoftExpert.' },
        { etapa: 'criacao', resultado: 'conferido', detalhe: 'Reserva anterior descartada após atualização do arquivo.' });
      return _linha(r);
    }
    // No WhatsApp o .txt é gerado dinamicamente; em 'indeterminada' é preciso conciliar na origem.
    if (r.canal !== 'IA-WHATSAPP' && r.estado !== 'indeterminada') {
      erro('O arquivo mudou desde a reserva. Reabra a prévia e confira de novo.', { conflito: true });
    }
  }

  if (['reservada', 'indeterminada'].includes(r.estado)) {
    const achado = await _correlacionar(empresaId, fonteId, r);
    if (achado) {
      r = _atualizar(r.id, r.versao, { estado: 'criada', protocolo: achado, ultimo_erro: null }, { etapa: 'criacao', resultado: 'conferido', detalhe: 'Chamado ' + achado + ' encontrado na origem pela referência.' });
    } else if (r.estado === 'indeterminada') {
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
    // Identidade antes de qualquer escrita (PA4-B): workflow, formulário, solicitante e canal.
    const divergente = _divergenteAntesDeEscrever(r, origem);
    if (divergente) return _linha(divergente);
    const idp = await _gravarIdProcesso(r, origem, transporte);
    r = idp.r;
    if (idp.parar) return _linha(r);
    if (origem.anexos > 0) {
      r = _atualizar(r.id, r.versao, { estado: 'anexada', ultimo_erro: null }, { etapa: 'anexo', resultado: 'conferido', detalhe: origem.anexos + ' anexo(s) na origem.' });
    } else if (r.canal === 'IA-WHATSAPP') {
      // D-3: o chamado segue para "Abrir Chamado" com ou sem o arquivo; o cliente recebe o número
      // e o anexo fica pendente para novas tentativas (anexarExtra). "Dispensado" só sem arquivo.
      let evento;
      if (arquivo?.conteudo) {
        const res = await _anexarWhatsapp(transporte, r.protocolo, arquivo, 'Anexo enviado pelo WhatsApp (IA Service)');
        evento = res.ok ? { etapa: 'anexo', resultado: 'anexado', detalhe: res.nome, resposta: _resumoResposta(res.resposta) }
          : { etapa: 'anexo', resultado: 'pendente', detalhe: res.motivo, ...(res.resposta ? { resposta: _resumoResposta(res.resposta) } : {}) };
      } else if (r.arquivo_nome || anexoPendente) {
        evento = { etapa: 'anexo', resultado: 'pendente', detalhe: 'Arquivo do WhatsApp indisponível nesta tentativa: segue como anexo pendente.' };
      } else {
        evento = { etapa: 'anexo', resultado: 'dispensado', detalhe: 'Sem anexo enviado pelo WhatsApp.' };
      }
      r = _atualizar(r.id, r.versao, { estado: 'anexada', ultimo_erro: null }, evento);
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
      const divergente = _divergenteAntesDeEscrever(r, antes);
      if (divergente) return _linha(divergente);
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
    // Critério único (PA4-B). Uma abertura já concluída que deixa de passar volta a aguardar a origem.
    const faltas = divergenciasConclusao(r, origem);
    const pronto = !faltas.length, perdeu = !pronto && r.estado === 'concluida';
    r = _atualizar(r.id, r.versao, { estado: pronto ? 'concluida' : perdeu ? 'aguardando_automatica' : r.estado,
      ultimo_erro: pronto ? null : perdeu ? 'Conclusão não confirmada na origem: ' + faltas.join(', ') + '.' : r.ultimo_erro },
      { etapa: 'conferencia', resultado: pronto ? 'conferido' : perdeu ? 'divergente' : 'pendente', ...(pronto ? {} : { divergencias: faltas }), origem });
  }
  return _linha(r);
}

/**
 * Abre um chamado. O canal entrega os campos já validados e o arquivo com nome,
 * bytes e hash conferidos. Revalide no servidor antes de chamar: aqui só se
 * garante unicidade, ordem das etapas e conferência na origem.
 */
async function abrir({ empresaId, fonteId, canal, chave, itens, campos, arquivo = null, autor, repetida = false, problema = null, anteriorId = null, reincidenciaDe = null, anexoPendente = null, manual = false }) {
  // A chave da empresa governa só a abertura automática (job); o botão do administrador abre sem ela.
  if (!manual && !habilitada(empresaId)) erro('Abertura no SoftExpert desligada. Ligue em Jaade › Configurações › Coleta e abertura automática de chamados.');
  // WhatsApp (D-3): o chamado abre mesmo sem o arquivo; o anexo segue pendente e é reenviado depois.
  const temArquivo = Boolean(arquivo?.conteudo && Buffer.isBuffer(arquivo.conteudo));
  if (!temArquivo && canal !== 'IA-WHATSAPP') erro('Arquivo da abertura ausente.');
  const sha256 = temArquivo ? crypto.createHash('sha256').update(arquivo.conteudo).digest('hex') : null;
  _transporte(empresaId, fonteId);
  const registro = reservar({ empresaId, fonteId, canal, chave, itens, repetida, problema, anteriorId, reincidenciaDe,
    dados: { ...campos }, arquivo: temArquivo ? { nome: arquivo.nome, sha256, bytes: arquivo.conteudo.length } : null, autor });
  // A referência entra na descrição: é por ela que a origem é consultada se a resposta se perder.
  const dados = { ...campos, paragrafo3: campos.paragrafo3 + '\n\nReferência IA Service: ' + registro.referencia };
  const r = _atualizar(registro.id, registro.versao, { dados_json: JSON.stringify(dados) }, { etapa: 'reserva', resultado: 'reservado', autor: autor || null });
  return _prosseguir({ empresaId, fonteId, registro: r, arquivo: temArquivo ? { ...arquivo, sha256 } : null, anexoPendente });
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
async function anexarRepeticao({ empresaId, fonteId, aberturaId, arquivo, rotulo, manual = false }) {
  if (!manual && !habilitada(empresaId)) erro('Abertura no SoftExpert desligada.');
  const r = getDB().prepare('SELECT * FROM softexpert_aberturas WHERE id=? AND empresa_id=? AND fonte_id=?').get(aberturaId, empresaId, fonteId);
  if (!r?.protocolo) erro('Chamado do problema indisponível.');
  // Divergência registrada na última conferência (PA4-B): não escreve no chamado até nova prova válida.
  let ultimaConf = null;
  try { ultimaConf = JSON.parse(r.eventos_json || '[]').filter(e => e.etapa === 'conferencia').at(-1); } catch { ultimaConf = null; }
  if (ultimaConf?.resultado === 'divergente') return { anexado: false, motivo: 'O chamado ' + r.protocolo + ' está com divergência na origem. Confira antes de anexar.' };
  // Concluída sem prova válida (registro antigo): também espera a reconciliação (revisão PA4-D).
  if (r.estado === 'concluida' && !conclusaoComprovada(r)) return { anexado: false, motivo: 'O chamado ' + r.protocolo + ' ainda não foi conferido na origem. Confira antes de anexar.' };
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
async function retomar({ empresaId, fonteId, canal, chave, arquivo, anexoPendente = null, manual = false }) {
  if (!manual && !habilitada(empresaId)) erro('Abertura no SoftExpert desligada.');
  const r = getDB().prepare('SELECT * FROM softexpert_aberturas WHERE empresa_id=? AND fonte_id=? AND canal=? AND chave=?').get(empresaId, fonteId, canal, chave);
  if (!r) erro('Nenhuma abertura registrada para este incidente.');
  if (r.estado === 'recusada') erro('A última tentativa foi recusada. Revise a prévia e confirme uma nova abertura.');
  let registro = r;
  if (r.estado === 'enviando') {
    // Envio em andamento (trava de concorrência mantida): não mexe. Passada a posse, o processo caiu
    // durante o envio: vira dúvida e passa pela conferência na origem.
    if (_emEnvio(r)) erro('Envio em andamento. Aguarde e atualize.', { conflito: true });
    registro = _atualizar(r.id, r.versao, { estado: 'indeterminada', ultimo_erro: 'Envio interrompido sem resposta.' }, { etapa: 'criacao', resultado: 'sem_confirmacao' });
  }
  const sha256 = arquivo?.conteudo ? crypto.createHash('sha256').update(arquivo.conteudo).digest('hex') : r.arquivo_sha256;
  return _prosseguir({ empresaId, fonteId, registro, arquivo: arquivo ? { ...arquivo, sha256 } : null, anexoPendente });
}

// ── Aberturas pendentes e reconciliação (isolamento do Primeiro Atendimento, 18/12/2026) ──
// Pendente = qualquer estado que não seja concluída nem recusada, inclusive os incertos
// (reservada, enviando, indeterminada) e os que já têm número (criada, anexada,
// aguardando_automatica). Tudo filtrado por empresa e fonte.

function _pendentesBrutos(empresaId, fonteId, canal = null) {
  return getDB().prepare(`SELECT * FROM softexpert_aberturas WHERE empresa_id=? AND fonte_id=? AND estado NOT IN ('concluida','recusada')
    AND (? IS NULL OR canal=?) ORDER BY id`).all(Number(empresaId), fonteId, canal, canal);
}

/** Há abertura pendente? Uma consulta no índice parcial de pendentes (migração 117), sem ler o histórico. */
function haPendentes(empresaId, fonteId, canal = null) {
  const q = getDB().prepare(`SELECT 1 FROM softexpert_aberturas WHERE empresa_id=? AND fonte_id=? AND canal=? AND estado NOT IN ('concluida','recusada') LIMIT 1`);
  return _canaisDe(canal).some(c => !!q.get(Number(empresaId), fonteId, c));
}

function pendentes(empresaId, fonteId, canal = null) {
  return _pendentesBrutos(empresaId, fonteId, canal).map(r => ({ id: r.id, canal: r.canal, estado: r.estado, protocolo: r.protocolo || null,
    referencia: r.referencia, criadoEm: r.criado_em, atualizadoEm: r.atualizado_em }));
}

// Rodízio da reconciliação (auditoria PA3): cada abertura guarda no próprio histórico só a
// marca da última conferência (uma por abertura, substituída a cada vez). A marca é gravada
// antes da consulta à origem, sem mudar versão, atualizado_em nem criado_em: o relógio dos
// alertas não reinicia, e uma consulta que falha, trava ou é encerrada também conta como vez.
const ETAPA_CONFERENCIA = 'reconciliacao';
function _ultimaConferencia(r) {
  const marca = _eventosSeguros(r).find(e => e.etapa === ETAPA_CONFERENCIA);
  return marca ? Date.parse(marca.em) || 0 : 0;
}
function _marcarConferencia(r, agora) {
  const eventos = JSON.parse(r.eventos_json || '[]').filter(e => e.etapa !== ETAPA_CONFERENCIA);
  eventos.push({ em: new Date(agora).toISOString(), etapa: ETAPA_CONFERENCIA, resultado: 'conferindo' });
  // Mesma versão lida: se outra operação mudou a abertura, a marca fica para a próxima vez.
  getDB().prepare('UPDATE softexpert_aberturas SET eventos_json=? WHERE id=? AND versao=?')
    .run(JSON.stringify(eventos.slice(-MAX_EVENTOS)), r.id, r.versao);
}

/**
 * Reconciliação das aberturas pendentes, em toda execução e sem espera (decisão de 23/12):
 * sem número, procura o chamado na origem pela referência; com número, confere a
 * origem e só marca concluída com IDPROCESS, anexo, canal, PA e "Abrir Chamado"
 * confirmados. Não envia nada ao SoftExpert (nunca repete a criação).
 * Até `limite` por ciclo, primeiro as nunca conferidas e depois as conferidas há mais tempo.
 */
async function reconciliarPendentes(empresaId, fonteId, canal, { agora = Date.now(), limite = 10, continuar = () => true } = {}) {
  const resumo = { avaliadas: 0, correlacionadas: 0, concluidas: 0, falhas: 0, pendentes: 0 };
  // Concluídas sem prova voltam à espera antes da seleção (PA4-D). Só local.
  try {
    const s = sanearConcluidas(empresaId, fonteId, canal);
    resumo.rebaixadas = s.rebaixadas;
    if (s.ilegiveis) resumo.historicosIlegiveis = s.ilegiveis;
    if (s.falhas) resumo.falhasSaneamento = s.falhas;
  } catch { resumo.rebaixadas = 0; resumo.falhasSaneamento = 1; }
  // Pendente com histórico ilegível (PA4-F): preservado e retido no mesmo estado, fora deste
  // ciclo, para não ocupar a vez das demais a cada rodada.
  const todas = _pendentesBrutos(empresaId, fonteId, canal), legiveis = [];
  for (const r of todas) {
    if (_historicoLegivel(r)) { legiveis.push(r); continue; }
    try { _repararHistorico(r, r.estado); resumo.historicosIlegiveis = (resumo.historicosIlegiveis || 0) + 1; } catch { resumo.falhasSaneamento = (resumo.falhasSaneamento || 0) + 1; }
  }
  // Em envio dentro da posse fica de fora: só a operação dona conclui (sem chamado duplicado).
  const paradas = legiveis.filter(r => !_emEnvio(r, agora));
  resumo.pendentes = paradas.length;
  paradas.sort((a, b) => _ultimaConferencia(a) - _ultimaConferencia(b) || a.id - b.id);
  for (const r of paradas.slice(0, limite)) {
    if (!continuar()) break;
    resumo.avaliadas++;
    try {
      _marcarConferencia(r, agora);
      if (!r.protocolo) {
        const achado = await _correlacionar(Number(empresaId), fonteId, r);
        if (achado) {
          _atualizar(r.id, r.versao, { estado: 'criada', protocolo: achado, ultimo_erro: null },
            { etapa: 'criacao', resultado: 'conferido', detalhe: 'Reconciliação: chamado ' + achado + ' encontrado na origem pela referência.' });
          resumo.correlacionadas++;
        } else {
          // Sem espera (23/12): não achou na origem, libera a nova abertura na hora (como _prosseguir).
          // Sem isto, a abertura sem número segurava o e-mail do Radar para sempre: a prévia do job
          // barra o e-mail enquanto houver abertura sem número, e o job do e-mail não chama retomar.
          // Risco de chamado duplicado na resposta perdida aceito pelo usuário.
          _atualizar(r.id, r.versao, { estado: 'recusada', ultimo_erro: 'Nenhum chamado encontrado na origem após a falta de confirmação.' },
            { etapa: 'criacao', resultado: 'conferido', detalhe: 'Reconciliação: sem chamado na origem com a referência. Nova abertura liberada.' });
          resumo.liberadas = (resumo.liberadas || 0) + 1;
        }
        continue;
      }
      const origem = await conferir(Number(empresaId), fonteId, r.protocolo);
      const pronto = divergenciasConclusao(r, origem).length === 0;   // critério único (PA4-B)
      if (pronto) {
        _atualizar(r.id, r.versao, { estado: 'concluida', ultimo_erro: null }, { etapa: 'conferencia', resultado: 'conferido', detalhe: 'Reconciliação na origem.', origem });
        resumo.concluidas++;
      }
    } catch {
      // Sem resposta bruta da origem no resumo. A abertura segue pendente.
      resumo.falhas++;
    }
  }
  return resumo;
}

/**
 * Nova tentativa do anexo do WhatsApp num chamado já aberto (D-3). Mesma regra do canal.
 * Devolve { ok, nome, motivo, indeterminado }; nunca lança por causa do arquivo.
 */
async function anexarExtra({ empresaId, fonteId, protocolo, arquivo }) {
  if (!protocolo) return { ok: false, motivo: 'Chamado sem número.' };
  const { transporte } = _transporte(empresaId, fonteId);
  return _anexarWhatsapp(transporte, protocolo, arquivo, 'Anexo enviado pelo WhatsApp (IA Service)');
}

module.exports = { pendentes, haPendentes, reconciliarPendentes,
  divergenciasIdentidade, divergenciasConclusao, conclusaoComprovada, registrarDivergencia,
  provaParaAviso, concluidasSemProva, haConcluidasParaSanear, sanearConcluidasSemProva, sanearConcluidas,
  habilitada, coordenador, montarCampos, reservar, consultar, itensEmAbertura, conferir, abrir, retomar, ultimaDoProblema, situacaoChamado, anexarRepeticao, anexarExtra, dataLocal, AREAS, FINAIS };
