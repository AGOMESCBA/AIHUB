'use strict';

// Componente comum do SoftExpert (SOAP) — J2A Consultoria. Usado pela Central de APIs, IA Service e
// IA Recruit. NÃO lê banco nem .env: quem chama passa endereço, chave e dados.
//   montar(operacao, dados)  → XML da operação, com tudo escapado
//   chamada({...})           → endereço, cabeçalhos e corpo, sem enviar
//   enviar(chamada, {...})   → { ok, status, ms, corpo, campos, motivo, indeterminado, codigo }
// Quem escolhe o que cada rotina pode gravar é quem chama. Nunca repete sozinho.
const lib = require('../integracoes');

const WF = ['wf_ws.php', 'urn:workflow'], FM = ['fm_ws.php', 'urn:form'];
const MAX_CORPO = 160 * 1024 * 1024; // anexo de chamado: até o teto recebido do WhatsApp, já em base64
const falha = (mensagem) => Object.assign(new Error(mensagem), { status: 400 });
const tem = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);

// Letra acentuada sai como referência numérica: o texto chega igual, qualquer que seja a codificação do servidor.
const esc = (v) => lib.escaparXml(v).replace(/[^\x00-\x7f]/gu, c => `&#${c.codePointAt(0)};`);
const tag = (nome, v) => `<urn:${nome}>${esc(v)}</urn:${nome}>`;

function texto(d, nome, { obrigatorio = true, max = 100000 } = {}) {
  const v = d[nome];
  if (v === undefined || v === null || String(v).trim() === '') { if (obrigatorio) throw falha(`Informe "${nome}".`); return ''; }
  if (!['string', 'number', 'boolean'].includes(typeof v)) throw falha(`"${nome}" precisa ser um texto.`);
  if (String(v).length > max) throw falha(`"${nome}" passou do tamanho permitido.`);
  return String(v);
}
const codigo = (d, nome, opcoes) => texto(d, nome, { max: 200, ...opcoes }).trim();

function pares(lista, nome, { vazio = false } = {}) {
  if (lista === undefined && vazio) return [];
  if (!Array.isArray(lista) || (!lista.length && !vazio)) throw falha(`"${nome}" precisa ser uma lista com campo e valor.`);
  const vistos = new Set();
  return lista.map(p => {
    const id = String(p?.campo ?? '').trim();
    if (!/^[A-Za-z][\w]{0,99}$/.test(id)) throw falha(`Código de campo inválido em "${nome}".`);
    if (vistos.has(id.toLowerCase())) throw falha(`O campo "${id}" está repetido em "${nome}".`);
    vistos.add(id.toLowerCase());
    if (!tem(p, 'valor') || (p.valor !== null && typeof p.valor === 'object')) throw falha(`Informe o valor do campo "${id}".`);
    return [id, p.valor ?? ''];
  });
}
const atributos = (l) => `<urn:EntityAttributeList>${l.map(([id, v]) => `<urn:EntityAttribute>${tag('EntityAttributeID', id)}${tag('EntityAttributeValue', v)}</urn:EntityAttribute>`).join('')}</urn:EntityAttributeList>`;
const colunas = (l) => `<urn:TableFieldList>${l.map(([id, v]) => `<urn:TableField>${tag('TableFieldID', id)}${tag('TableFieldValue', v)}</urn:TableField>`).join('')}</urn:TableFieldList>`;

function base64(v) {
  const s = String(v ?? '').replace(/\s+/g, '');
  if (!s || s.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) throw falha('O conteúdo do arquivo precisa estar em base64.');
  return s;
}
function nomeArquivo(v) {
  const n = String(v ?? '').trim();
  if (!n || n.length > 200 || /[\\/:*?"<>|\u0000-\u001f]/.test(n) || !/\.[A-Za-z0-9]{1,8}$/.test(n)) throw falha('Informe o nome do arquivo com extensão, sem caminho.');
  return n;
}
function arquivo(a, tipo) {
  if (a === undefined || a === null) return '';
  const [lista, item, id] = tipo === 'tabela' ? ['TableFieldFileList', 'TableFieldFile', 'TableFieldID'] : ['EntityAttributeFileList', 'EntityAttributeFile', 'EntityAttributeID'];
  if (typeof a !== 'object') throw falha('"arquivo" precisa ter campo, nome e conteudo.');
  return `<urn:${lista}><urn:${item}>${tag(id, codigo(a, 'campo'))}${tag('FileName', nomeArquivo(a.nome))}<urn:FileContent>${base64(a.conteudo)}</urn:FileContent></urn:${item}></urn:${lista}>`;
}
const grade = (d) => tag('WorkflowID', codigo(d, 'workflow_id')) + tag('MainEntityID', codigo(d, 'entidade')) + tag('ChildRelationshipID', codigo(d, 'grade'));

const OPERACOES = {
  newWorkflowEditData: { em: WF, dados: ['processo', 'titulo', 'usuario', 'entidade', 'campos'], montar: (d) => tag('ProcessID', codigo(d, 'processo')) + tag('WorkflowTitle', texto(d, 'titulo', { max: 500 })) + tag('UserID', codigo(d, 'usuario', { obrigatorio: false })) + `<urn:EntityList><urn:Entity>${tag('EntityID', codigo(d, 'entidade'))}${atributos(pares(d.campos, 'campos'))}</urn:Entity></urn:EntityList>` },
  executeActivity: { em: WF, dados: ['workflow_id', 'atividade', 'acao', 'usuario'], montar(d) {
    if (!/^\d{1,4}$/.test(codigo(d, 'acao'))) throw falha('"acao" é o número do botão da atividade.');
    return tag('WorkflowID', codigo(d, 'workflow_id')) + tag('ActivityID', codigo(d, 'atividade')) + tag('ActionSequence', codigo(d, 'acao')) + tag('UserID', codigo(d, 'usuario', { obrigatorio: false }));
  } },
  editEntityRecord: { em: WF, dados: ['workflow_id', 'entidade', 'campos'], montar: (d) => tag('WorkflowID', codigo(d, 'workflow_id')) + tag('EntityID', codigo(d, 'entidade')) + atributos(pares(d.campos, 'campos')) },
  newChildEntityRecord: { em: WF, dados: ['workflow_id', 'entidade', 'grade', 'campos', 'arquivo'], montar: (d) => grade(d) + atributos(pares(d.campos, 'campos', { vazio: !!d.arquivo })) + arquivo(d.arquivo) },
  newChildEntityRecordList: { em: WF, dados: ['workflow_id', 'entidade', 'grade', 'linhas'], montar(d) {
    if (!Array.isArray(d.linhas) || !d.linhas.length || d.linhas.length > 100) throw falha('"linhas" precisa ter de 1 a 100 linhas.');
    return `${grade(d)}<urn:EntityRecordList>${d.linhas.map(l => {
      if (!l || typeof l !== 'object' || Array.isArray(l)) throw falha('Cada linha precisa ser { "COLUNA": "valor" }.');
      return `<urn:EntityRecord>${atributos(pares(Object.entries(l).map(([campo, valor]) => ({ campo, valor })), 'linhas'))}</urn:EntityRecord>`;
    }).join('')}</urn:EntityRecordList>`;
  } },
  editChildEntityRecord: { em: WF, dados: ['workflow_id', 'entidade', 'grade', 'linha_oid', 'campos', 'arquivo'], montar: (d) => grade(d) + tag('ChildRecordOID', codigo(d, 'linha_oid')) + atributos(pares(d.campos, 'campos', { vazio: !!d.arquivo })) + arquivo(d.arquivo) },
  newAttachment: { em: WF, dados: ['workflow_id', 'atividade', 'arquivo', 'conteudo', 'usuario'], montar: (d) => tag('WorkflowID', codigo(d, 'workflow_id')) + tag('ActivityID', codigo(d, 'atividade')) + tag('FileName', nomeArquivo(d.arquivo)) + `<urn:FileContent>${base64(d.conteudo)}</urn:FileContent>` + tag('UserID', codigo(d, 'usuario', { obrigatorio: false })) },
  newComment: { em: WF, dados: ['workflow_id', 'atividade', 'texto', 'privado'], montar(d) {
    if (!['0', '1'].includes(String(d.privado))) throw falha('"privado" precisa ser 1 (interno) ou 0 (o cliente vê).');
    return tag('WorkflowID', codigo(d, 'workflow_id')) + tag('ActivityID', codigo(d, 'atividade', { obrigatorio: false })) + tag('Text', texto(d, 'texto')) + tag('Private', d.privado);
  } },
  newTableRecord: { em: FM, dados: ['tabela', 'usuario', 'campos', 'arquivo'], montar: (d) => tag('UserID', codigo(d, 'usuario', { obrigatorio: false })) + tag('TableID', codigo(d, 'tabela')) + colunas(pares(d.campos, 'campos', { vazio: !!d.arquivo })) + '<urn:RelationshipList/>' + (arquivo(d.arquivo, 'tabela') || '<urn:TableFieldFileList/>') + '<urn:RelatedTo/>' },
  getWorkflow: { em: WF, leitura: true, dados: ['workflow_id'], montar: (d) => tag('WorkflowID', codigo(d, 'workflow_id')) },
  getTableRecord: { em: FM, leitura: true, dados: ['tabela', 'pagina', 'campos'], montar(d) {
    const p = Number(d.pagina ?? 1);
    if (!Number.isInteger(p) || p < 1) throw falha('"pagina" precisa ser um número a partir de 1.');
    const filtro = pares(d.campos, 'campos');
    // Sem filtro o SoftExpert devolveria a tabela inteira.
    if (filtro.some(([, v]) => String(v).trim() === '')) throw falha('Todo filtro da consulta precisa ter valor.');
    return tag('TableID', codigo(d, 'tabela')) + tag('Pagination', p) + colunas(filtro);
  } },
};

function montar(operacao, dados = {}) {
  if (!tem(OPERACOES, operacao)) throw falha('Operação do SoftExpert não permitida.');
  const op = OPERACOES[operacao], extra = Object.keys(dados).find(k => !op.dados.includes(k));
  if (extra) throw falha(`Campo desconhecido: "${extra}". Use: ${op.dados.join(', ')}.`);
  return `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:urn="${op.em[1]}"><soapenv:Header/><soapenv:Body><urn:${operacao}>${op.montar(dados)}</urn:${operacao}></soapenv:Body></soapenv:Envelope>`;
}

/** Só o endereço do servidor: o caminho do serviço é sempre o mesmo. */
function conferirOrigem(origem) {
  const u = lib.conferirBase(origem);
  if (u.pathname !== '/') throw falha('Informe só o começo do endereço do SoftExpert, sem o caminho.');
  return u.origin;
}

/** Chamada pronta para conferir ou enviar. */
function chamada({ origem, chave, autenticacao = 'jwt', operacao, dados }) {
  const xml = montar(operacao, dados);
  if (chave && /[\r\n\0]/.test(chave)) throw falha('A chave do SoftExpert tem um formato inválido.');
  return { url: `${conferirOrigem(origem)}/apigateway/se/ws/${OPERACOES[operacao].em[0]}`, metodo: 'POST', corpo: xml, faltando: [],
    cabecalhos: { Authorization: autenticacao === 'bearer' ? `Bearer ${chave}` : chave, 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '""' } };
}

/** Retorno padrão de todas as operações. */
const ler = (corpo) => Object.fromEntries(['Status', 'Code', 'Detail', 'RecordKey', 'RecordID', 'TotalPagination'].map(k => [k, lib.extrair(corpo, k)]).filter(([, v]) => v !== null));

/**
 * Envia. `corpo` pode ser texto ou Buffer. `redeInterna` aceita servidor na rede da empresa; certificado
 * é sempre conferido. indeterminado = a gravação pode ter acontecido: confira antes de repetir.
 */
async function enviar(c, { leitura = false, timeoutMs, redeInterna = false } = {}) {
  if (Buffer.byteLength(c.corpo) > MAX_CORPO) throw falha('O pedido ao SoftExpert passou do limite de 160 MB.');
  const r = await lib.enviar(c, { leitura, timeoutMs, redeInterna });
  const campos = r.corpo ? ler(r.corpo) : {}, status = String(campos.Status || '').toUpperCase();
  if (!r.ok) return { ...r, campos };
  if (status === 'SUCCESS') return { ...r, campos };
  // Recusa clara do SoftExpert: nada foi gravado. Sem Status não dá para saber.
  if (status === 'FAILURE') return { ...r, ok: false, campos, indeterminado: false, motivo: `O SoftExpert recusou${campos.Code ? ` (código ${campos.Code})` : ''}.` };
  return { ...r, ok: false, campos, indeterminado: !leitura, motivo: 'O SoftExpert respondeu sem confirmar o resultado.' };
}

module.exports = { OPERACOES, montar, chamada, enviar, ler, conferirOrigem };
