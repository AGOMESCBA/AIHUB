'use strict';
// Abertura de chamado no SoftExpert (ITSM-02) a partir do Radar por e-mail.
// SoftExpert, Agente Local e parâmetros simulados: nenhuma chamada externa.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const banco = require('../backend/database');
const fontes = require('../backend/repositories/agente-local-repository');
const agente = require('../backend/services/agente-local-service');
const soap = require('../backend/services/softexpert-soap-client');
const retornoConfig = require('../backend/services/retorno-softexpert-config');
const jadePa = require('../backend/services/jade-pa-service');
const parametros = require('../../IAHUB/backend/parametros/store');
const abertura = require('../backend/services/softexpert-abertura-service');

let servidor, url, fonte, db, estado;
const LOG = 'THREAD ERROR ([123], job, host) 15/12/2026 14:48:25\nvariable does not exist XPTO on MATA410(MATA410.PRW) 10/12/2026 line : 10\n[environment: PROD]';
const pessoa = { CDUSER:27, IDUSER:'00047', NMUSER:'Ana', DSUSEREMAIL:'ana@example.org', IDPHONE:'65999990000',
  CDDEPARTMENT:50, IDDEPARTMENT:'001', NMDEPARTMENT:'Cliente Teste', NMPOSITION:'Analista', AREA:53, AREANOME:'SETOR PRIVADO', IDPOSITION:'CLIENTEUSER' };
const REGRA = [{ TIPO:0, MATRICULA:'72000000115', COMPARA:'52', OPERADOR:0, CAMPO:'areasupsoli' },
  { TIPO:1, MATRICULA:'03000000647', COMPARA:null, OPERADOR:null, CAMPO:null }];

before(async () => {
  process.env.SVC_DATA_CRYPTO_KEY = require('node:crypto').randomBytes(32).toString('hex');
  db = banco.inicializarDB(':memory:');
  const dados = { connectionKey:'se', nome:'SE', sistemaOrigem:'softexpert', adapter:'softexpert-sqlserver', ativo:true };
  fonte = fontes.criarFonte(1, dados).id;
  fontes.criarFonte(2, dados);
  const app = express();
  app.use(express.json());
  app.use((req,res,next) => { req.session = { role:req.headers.role || 'admin', user_id:42 }; req.svcEmpresaId = Number(req.headers.empresa || 1); next(); });
  require('../backend/routes/radar-email-routes')(app);
  await new Promise(r => { servidor = app.listen(0,'127.0.0.1',r); });
  url = 'http://127.0.0.1:' + servidor.address().port + '/api/ia-service/base-historica/radar-email/' + fonte;
});
after(() => { servidor?.close(); banco.fecharDB(); });

const OID_PADRAO = '4f5a5f33ae61455d8b11c7879ec2e44c', OID_CUSTOM = 'fc3b57fd48d54d99a4f4a833bfc839f8';
const SERVICOS_SE = {
  [OID_PADRAO]: { OIDSERVICO:OID_PADRAO, SERVICOS:'Apoio nas Rotinas Padrões', CDLEVEL:1061, IDSLA:'ESP', MINUTOS:3840, UNIDADE:1 },
  [OID_CUSTOM]: { OIDSERVICO:OID_CUSTOM, SERVICOS:'Ajuste/Correção de Customização', CDLEVEL:1060, IDSLA:'FSW', MINUTOS:2400, UNIDADE:1 },
};

function simular(t) {
  estado = { ligado:true, coordAtivo:true, regra:REGRA, envios:[], correlacao:[], anexos:0, aberto:false, existe:false, idprocess:null, servicosInativos:[],
    respostas:{}, consultas:[] };
  t.mock.method(parametros,'valores',() => ({ [abertura.CHAVE_PARAMETRO]: estado.ligado }));
  t.mock.method(retornoConfig,'resolver',() => ({ disponivel:true, transporte:{ origem:'https://se.invalid', apiKey:'k', authorizationMode:'bearer', encoding:'utf8' }, userId:'90001' }));
  t.mock.method(jadePa,'getConfig',() => ({ usuarioSoftexpert:'9' }));
  t.mock.method(agente,'executarSelectNaFonte',async (e,f,{ sql, params }) => {
    estado.consultas.push(sql);
    if (/ADUSERDEPTPOS/.test(sql)) return [pessoa];
    if (/EFRULE/.test(sql)) return estado.regra;
    if (/FROM ADUSER WHERE IDUSER/.test(sql)) return [{ CDUSER:5, IDUSER:params.iduser, FGUSERENABLED:estado.coordAtivo ? 1 : 0 }];
    if (/DYNSERVICOS/.test(sql) && params.oid) return (SERVICOS_SE[params.oid] && params.produto === 'Protheus' && !estado.servicosInativos.includes(params.oid)) ? [SERVICOS_SE[params.oid]] : [];
    if (/DYNSERVICOS/.test(sql)) return Object.values(SERVICOS_SE).filter(x => x.IDSLA !== 'FSW');
    if (/DYNITSM01/.test(sql) && /'SoftExpert'/.test(sql)) return [{ MD:'Workflow', FAMILIA:null }, { MD:'Documento', FAMILIA:null }];
    if (/DYNITSM01/.test(sql)) return [{ MD:'Faturamento', FAMILIA:'Materiais', PAPELFUNCIONAL:'MATERIAIS' }, { MD:'Compras', FAMILIA:'Materiais', PAPELFUNCIONAL:'MATERIAIS' }];
    if (/SELECT TOP 2 W.FGSTATUS FROM WFPROCESS/.test(sql)) {
      if (estado.situacao === 'erro') throw new Error('agente fora');
      return estado.situacao === 'inexistente' ? [] : [{ FGSTATUS: estado.situacao === 'finalizado' ? '4' : '1' }];
    }
    if (/PARAGRAFO3 LIKE/.test(sql)) return estado.correlacao;
    if (/WFPROCATTACHMENT/.test(sql)) return estado.existe ? [{ IDPROCESS:'037999', FORM_IDPROCESS:estado.idprocess, FGSTATUS:1, CDUSER:'27', TEXTO77:'IA-EMAIL', IDSLAPA:'PA',
      TEXTO62:'03000000647', AREASUPSOLI:53, ANEXOS:estado.anexos, ABERTO:estado.aberto || !estado.legado ? 1 : 0, NA_ATV01:estado.legado && !estado.aberto ? 1 : 0, ATIVAS:estado.aberto ? 'Aguardar Retorno JAADE' : 'ATV-01' }] : [];
    throw new Error('SQL inesperado: ' + sql.slice(0,60));
  });
  t.mock.method(soap,'enviarOperacao',async ({ operacao, xml }) => {
    estado.envios.push({ operacao, xml });
    const r = estado.respostas[operacao];
    if (typeof r === 'function') return r();
    if (r) return r;
    // Rev. 5535: chamado da integração pula a ATV-01 (legado = revisão antiga, para na ATV-01).
    if (operacao === 'newWorkflowEditData') { estado.existe = true; if (!estado.legado) estado.aberto = true; return { Status:'SUCCESS', Code:'1', RecordID:'037999' }; }
    if (operacao === 'editEntityRecord') { estado.idprocess = (xml.match(/idprocess<\/urn:EntityAttributeID><urn:EntityAttributeValue>([^<]+)/) || [])[1]; return { Status:'SUCCESS', Code:'1' }; }
    if (operacao === 'newChildEntityRecord' && xml.includes('relgridanexos')) { estado.anexos++; return { Status:'SUCCESS', Code:'1' }; }
    if (operacao === 'newAttachment') { estado.anexos++; return { Status:'SUCCESS', Code:'1', RecordID:'a1' }; }
    if (operacao === 'executeActivity') { estado.aberto = true; return { Status:'SUCCESS', Code:'1' }; }
    throw new Error('operação inesperada');
  });
}

function incidente(id, { conteudo = LOG, remetente = 'erp@example.org', pilha = [{ funcao:'MATA410', fonte:'MATA410.PRW', linha:10 }], meta = {}, assinatura = 'assinatura-'+id } = {}) {
  db.prepare("INSERT OR IGNORE INTO radar_log_caixas VALUES ('cx',1,?,'1',100,'agora')").run(fonte);
  db.prepare(`INSERT INTO radar_log_emails (id,empresa_id,fonte_id,caixa,validade,uid,remetente,processado_em,situacao)
    VALUES (?,1,?,'cx','1',?,?,'agora','identificacao_pendente')`).run(id,fonte,id,remetente);
  db.prepare("INSERT INTO radar_log_anexos VALUES (?,?,'1','error.log','h',?)").run(id,id,Buffer.from(conteudo));
  db.prepare(`INSERT INTO radar_log_ocorrencias (id,anexo_id,linha,ocorrido_em_local,ambiente,mensagem,assinatura,pilha_json,metadados_json)
    VALUES (?,?,1,'2026-12-16 10:00:00','PROD','variable does not exist XPTO',?,?,?)`)
    .run(id,id,assinatura,JSON.stringify(pilha),JSON.stringify({ build:'7.00.240223P', ...meta }));
}

beforeEach(() => {
  db.exec('DELETE FROM softexpert_aberturas; DELETE FROM radar_log_ocorrencias; DELETE FROM radar_log_anexos; DELETE FROM radar_log_emails; DELETE FROM radar_log_clientes;');
  db.prepare(`INSERT INTO radar_log_clientes(empresa_id,fonte_id,remetente,cddepartment,cliente,documento,cduser,iduser,solicitante,email,ativo)
    VALUES (1,?,'erp@example.org','50','Cliente Teste','001','27','00047','Ana','ana@example.org',1)`).run(fonte);
});

const selecao = '?servico=oid-1&modulo=Faturamento&familia=Comercial';
const previa = async (id, sel = selecao, headers = {}) => fetch(url+'/ocorrencias/'+id+'/chamado'+sel,{ headers });
const confirmar = (id, corpo, headers = {}) => fetch(url+'/ocorrencias/'+id+'/chamado',
  { method:'POST', headers:{ 'Content-Type':'application/json', ...headers }, body:JSON.stringify(corpo) });

test('cliente SOAP só aceita o ITSM-02, a ação "Abrir Chamado" da ATV-01 e anexo na ATV-01', async () => {
  const cfg = { origem:'https://127.0.0.1', apiKey:'k', authorizationMode:'bearer', encoding:'utf8', timeoutMs:300 };
  const enviar = (xml, operacao) => soap.enviarOperacao({ ...cfg, xml, operacao });
  const proibido = /não permitid/;
  const abrirXml = soap.montarAberturaChamado({ titulo:'T', userId:'00047', campos:{ texto77:'IA-EMAIL' } });
  assert.match(abrirXml, /<urn:ProcessID>ITSM-02<\/urn:ProcessID>.*<urn:UserID>00047<\/urn:UserID>.*<urn:EntityID>itsm<\/urn:EntityID>/);
  await assert.rejects(enviar(abrirXml,'newWorkflowEditData'), e => e.resultadoIndeterminado === true);
  await assert.rejects(enviar(abrirXml.replace('ITSM-02<','ITSM-03<'),'newWorkflowEditData'), proibido);
  await assert.rejects(enviar(soap.montarExecucaoAbertura({ workflowId:'1', userId:'2' }),'executeActivity'), e => e.resultadoIndeterminado === true);
  await assert.rejects(enviar(soap.montarExecucaoWorkflowJade({ workflowId:'1', userId:'2' }),'executeActivity'), e => e.resultadoIndeterminado === true);
  await assert.rejects(enviar(soap.montarExecucaoAbertura({ workflowId:'1', userId:'2' }).replace('ATV-01','ATV-03'),'executeActivity'), proibido);
  await assert.rejects(enviar(soap.montarExecucaoAbertura({ workflowId:'1', userId:'2' }).replace('>2<','>4<'),'executeActivity'), proibido);
  const anexo = soap.montarAnexoAbertura({ workflowId:'1', nome:'ERROR_CLIENTE.LOG', conteudo:Buffer.from('x'), userId:'2' });
  await assert.rejects(enviar(anexo,'newAttachment'), e => e.resultadoIndeterminado === true);
  await assert.rejects(enviar(anexo.replace('ATV-01','ATV-03'),'newAttachment'), proibido);
  await assert.rejects(enviar(anexo.replace('ERROR_CLIENTE.LOG','../x.exe'),'newAttachment'), proibido);
  for (const nome of ['a.exe', 'ERRORXLOG', 'ERROR_X_LOG', 'ERROR.LOG.EXE', 'error.log'])
    assert.throws(() => soap.montarAnexoAbertura({ workflowId:'1', nome, conteudo:Buffer.from('x'), userId:'2' }), /Anexo da abertura inválido/, nome);
  assert.throws(() => soap.montarAberturaChamado({ titulo:'T', userId:'1', campos:{ 'x y':'1' } }), /Campo inválido/);
});

test('campos iniciais: matrículas do solicitante, PA, canal no servidor e zeros preservados', () => {
  const base = { canal:'IA-EMAIL', area:'53', coordenador:'03000000647', titulo:'Erro', descricao:'Fatos',
    solicitante:{ cduser:'27', iduser:'00047', nome:'Ana', email:'ana@example.org', cargo:'Analista', telefone:'65999990000' },
    cliente:{ nome:'Cliente Teste', documento:'00123' }, servico:{ oid:'oid-1', nome:'Erro', nivel:'1058', sla:'Médio', horas:16 },
    modulo:{ nome:'Faturamento', familia:'Comercial', papel:'COMERCIAL' }, data:'2026-12-17' };
  const c = abertura.montarCampos(base);
  assert.equal(c.matrilogado,'00047'); assert.equal(c.cdusat,'00047'); assert.equal(c.iduser,'00047');
  assert.equal(c.cnpjcpf,'00123'); assert.equal(c.codigousuario,'Ana - Cliente Teste'); assert.equal(c.func,'Analista');
  for (const k of ['idslainicial','idslasalvarfina','idslaanterior']) assert.equal(c[k], c.idsla, k);
  assert.equal(c.idslapa,'PA'); assert.equal(c.texto77,'IA-EMAIL'); assert.equal(c.areasupsoli,'53'); assert.equal(c.slahoras,'16');
  assert.equal(c.produto,'Protheus'); assert.equal(c.dt,'2026-12-17'); assert.equal(c.texto62,'03000000647');
  assert.throws(() => abertura.montarCampos({ ...base, canal:'IA-OUTRO' }), /Canal/);
  assert.throws(() => abertura.montarCampos({ ...base, area:'54' }), /Área/);
  assert.throws(() => abertura.montarCampos({ ...base, coordenador:'' }), /coordenador/);
  assert.throws(() => abertura.montarCampos({ ...base, servico:{ ...base.servico, horas:null } }), /prazo/);
});

test('TEXTO62 segue a regra publicada do formulário e recusa coordenador inativo ou regra alterada', async t => {
  simular(t);
  assert.equal(await abertura.coordenador(1,fonte,'52'),'72000000115');
  assert.equal(await abertura.coordenador(1,fonte,'53'),'03000000647');
  estado.coordAtivo = false;
  await assert.rejects(abertura.coordenador(1,fonte,'52'), /inativo/);
  estado.coordAtivo = true;
  estado.regra = [...REGRA, REGRA[1]];
  await assert.rejects(abertura.coordenador(1,fonte,'53'), /regra do Coordenador/);
  await assert.rejects(abertura.coordenador(1,fonte,'54'), /fora de 52/);
});

test('prévia não escreve; abertura exige ligar, confirmar e a assinatura vigente; um chamado por incidente', async t => {
  simular(t);
  incidente(501);
  estado.ligado = false;
  let p = await (await previa(501)).json();
  assert.equal(p.pode,false);
  assert.ok(p.bloqueios.some(b => /Abertura desligada/.test(b)));
  assert.equal((await confirmar(501,{ ...p, confirmar:true, servico:'oid-1', modulo:'Faturamento', familia:'Comercial' })).status,400);
  estado.ligado = true;
  // Sem escolha nenhuma: serviço e módulo saem do fonte do erro (MATA410 = rotina padrão, Faturamento).
  p = await (await previa(501,'')).json();
  assert.deepEqual(p.bloqueios,[]);
  assert.equal(p.servico.oid,OID_PADRAO);
  assert.deepEqual([p.modulo.nome,p.modulo.familia],['Faturamento','Materiais']);
  assert.deepEqual(p.classificacao,{ produto:'Protheus', customizacao:false, pontoDoErro:'MATA410', moduloAutomatico:true, origemModulo:'MATA410.PRW', moduloNota:'pelo fonte MATA410.PRW' });
  assert.deepEqual(p.modulos,[]);
  // Escolha enviada pela tela não muda o que é automático.
  p = await (await previa(501,'?modulo=Compras&familia=Materiais')).json();
  assert.equal(p.modulo.nome,'Faturamento');
  p = await (await previa(501)).json();
  assert.deepEqual(p.bloqueios,[]);
  assert.equal(p.coordenador,'03000000647');
  assert.equal(p.area,'53');
  assert.equal(p.arquivo.nome,'ERROR_CLIENTE_TESTE.LOG');
  assert.equal(p.arquivo.bytes,Buffer.byteLength(LOG));
  assert.equal(p._interno,undefined);
  assert.equal(estado.envios.length,0);
  assert.equal(db.prepare('SELECT count(*) n FROM softexpert_aberturas').get().n,0);
  const corpo = { servico:'oid-1', modulo:'Faturamento', familia:'Comercial', assinatura:p.assinatura, titulo:p.sugestao.titulo, descricao:p.sugestao.descricao };
  assert.equal((await confirmar(501,corpo)).status,400);
  assert.equal((await confirmar(501,{ ...corpo, confirmar:true, assinatura:'outra' })).status,400);
  assert.equal((await confirmar(501,{ ...corpo, confirmar:true },{ role:'usuario' })).status,403);
  assert.equal((await confirmar(501,{ ...corpo, confirmar:true },{ empresa:'2' })).status,404);
  assert.equal(estado.envios.length,0);
  const r = await confirmar(501,{ ...corpo, confirmar:true, titulo:'Erro MATA410\u0007 no PROD' });
  assert.equal(r.status,200);
  const { abertura:a } = await r.json();
  assert.equal(a.estado,'concluida');
  assert.equal(a.protocolo,'037999');
  assert.deepEqual(estado.envios.map(e => e.operacao),['newWorkflowEditData','editEntityRecord','newChildEntityRecord']);
  const xml = estado.envios[0].xml;
  for (const [campo, valor] of [['texto77','IA-EMAIL'],['idslapa','PA'],['matrilogado','00047'],['cdusat','00047'],['texto62','03000000647'],
    ['areasupsoli','53'],['oidservico',OID_PADRAO],['servicos','Apoio nas Rotinas Padrões'],['idsla','ESP'],['slahoras','64'],['md','Faturamento'],['familia','Materiais'],['cnpjcpf','001'],['texto31','Erro MATA410 no PROD']]) {
    assert.ok(xml.includes(`<urn:EntityAttributeID>${campo}</urn:EntityAttributeID><urn:EntityAttributeValue>${valor}</urn:EntityAttributeValue>`), campo);
  }
  assert.match(xml,/<urn:ProcessID>ITSM-02<\/urn:ProcessID>/);
  // Executa com o usuário de integração; o solicitante (00047) vai só no formulário.
  assert.match(xml,/<urn:UserID>90001<\/urn:UserID>/);
  assert.ok(estado.envios.filter(e => !['editEntityRecord','newChildEntityRecord'].includes(e.operacao))
    .every(e => e.xml.includes('<urn:UserID>90001</urn:UserID>') && !e.xml.includes('<urn:UserID>00047')));
  assert.match(xml,/Referência IA Service: IAS-[0-9A-F]{12}/);
  // Logo após criar: ID Processo = número do chamado, só esse campo no formulário itsm.
  assert.match(estado.envios[1].xml,/<urn:WorkflowID>037999<\/urn:WorkflowID><urn:EntityID>itsm<\/urn:EntityID><urn:EntityAttributeList><urn:EntityAttribute><urn:EntityAttributeID>idprocess<\/urn:EntityAttributeID><urn:EntityAttributeValue>037999<\/urn:EntityAttributeValue><\/urn:EntityAttribute><\/urn:EntityAttributeList>/);
  assert.equal(estado.idprocess,'037999');
  assert.match(estado.envios[2].xml,/<urn:FileName>ERROR_037999_CLIENTE_TESTE\.LOG<\/urn:FileName>/);
  assert.ok(estado.envios[2].xml.includes(Buffer.from(LOG).toString('base64')));
  // Segundo clique, outra sessão ou reprocessamento: nada sai.
  assert.equal((await confirmar(501,{ ...corpo, confirmar:true })).status,400);
  p = await (await previa(501)).json();
  assert.ok(p.bloqueios.some(b => /037999/.test(b)));
  assert.equal(estado.envios.length,3);
  // E-mail ligado ao chamado não é excluído.
  const ex = await fetch(url+'/emails/excluir',{ method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify({ ids:[501] }) });
  assert.equal(ex.status,400);
  assert.match((await ex.json()).error,/037999/);
});

test('arquivo com credencial ou de outro cliente bloqueia a abertura', async t => {
  simular(t);
  incidente(601,{ conteudo:LOG + '\nsenha=abc123' });
  let p = await (await previa(601)).json();
  assert.ok(p.bloqueios.some(b => /credencial/.test(b)));
  incidente(602,{ conteudo:LOG.replace('PROD','HOMOLOG') + '\n' + LOG, remetente:'outro@example.org' });
  db.prepare(`INSERT INTO radar_log_clientes(empresa_id,fonte_id,remetente,ambiente,cddepartment,cliente,documento,cduser,iduser,solicitante,email,ativo)
    VALUES (1,?,'outro@example.org','prod','50','Cliente Teste','001','27','00047','Ana','ana@example.org',1)`).run(fonte);
  p = await (await previa(602)).json();
  assert.ok(p.bloqueios.some(b => /outro cliente|ambiente sem vínculo/.test(b)));
  assert.equal(estado.envios.length,0);
});

async function preparar(t, id) {
  simular(t);
  incidente(id);
  const p = await (await previa(id)).json();
  return { servico:'oid-1', modulo:'Faturamento', familia:'Comercial', assinatura:p.assinatura, confirmar:true };
}
const retomar = id => fetch(url+'/ocorrencias/'+id+'/chamado/retomar',{ method:'POST', headers:{ 'Content-Type':'application/json' }, body:'{}' });
const envelhecer = () => db.prepare("UPDATE softexpert_aberturas SET eventos_json=replace(eventos_json,'\"em\":\"2026','\"em\":\"2020')").run();

test('resposta perdida: bloqueia nova tentativa, concilia pela referência e nunca cria dois', async t => {
  const corpo = await preparar(t,701);
  estado.respostas.newWorkflowEditData = () => { estado.existe = true; throw Object.assign(new Error('timeout'),{ resultadoIndeterminado:true }); };
  let a = (await (await confirmar(701,corpo)).json()).abertura;
  assert.equal(a.estado,'indeterminada');
  assert.equal((await confirmar(701,corpo)).status,400);
  assert.equal((await retomar(701)).status,409);
  envelhecer();
  estado.correlacao = [{ IDPROCESS:'037999' }];
  delete estado.respostas.newWorkflowEditData;
  a = (await (await retomar(701)).json()).abertura;
  assert.equal(a.estado,'concluida');
  assert.equal(a.protocolo,'037999');
  assert.equal(estado.envios.filter(e => e.operacao === 'newWorkflowEditData').length,1);
});

test('sem chamado na origem após a dúvida, a abertura é liberada de novo', async t => {
  const corpo = await preparar(t,702);
  estado.respostas.newWorkflowEditData = () => { throw Object.assign(new Error('timeout'),{ resultadoIndeterminado:true }); };
  await confirmar(702,corpo);
  envelhecer();
  const a = (await (await retomar(702)).json()).abertura;
  assert.equal(a.estado,'recusada');
  delete estado.respostas.newWorkflowEditData;
  const p = await (await previa(702)).json();
  assert.equal(p.pode,true);
  const nova = (await (await confirmar(702,{ ...corpo, assinatura:p.assinatura })).json()).abertura;
  assert.equal(nova.estado,'concluida');
});

test('falha no anexo retoma só o anexo; recusa de "Abrir Chamado" fica com a execução automática', async t => {
  const corpo = await preparar(t,703);
  estado.legado = true; // revisão antiga: chamado para na ATV-01 e precisa de "Abrir Chamado"
  estado.respostas.newChildEntityRecord = { Status:'FAILURE', Code:'-9', Detail:'falhou' };
  let a = (await (await confirmar(703,corpo)).json()).abertura;
  assert.equal(a.estado,'criada');
  assert.match(a.ultimoErro,/Anexo não confirmado/);
  delete estado.respostas.newChildEntityRecord;
  estado.respostas.executeActivity = { Status:'FAILURE', Code:'-20', Detail:'Antes de salvar' };
  a = (await (await retomar(703)).json()).abertura;
  assert.equal(a.estado,'aguardando_automatica');
  assert.deepEqual(estado.envios.map(e => e.operacao),['newWorkflowEditData','editEntityRecord','newChildEntityRecord','newChildEntityRecord','executeActivity']);
  estado.aberto = true;
  a = (await (await retomar(703)).json()).abertura;
  assert.equal(a.estado,'concluida');
  assert.equal(estado.envios.length,5);
});

test('ID Processo recusado: para antes do anexo e a retomada grava só o que falta', async (t) => {
  simular(t);
  incidente(801);
  const p = await (await previa(801)).json();
  estado.respostas.editEntityRecord = { Status:'FAILURE', Code:'-9', Detail:'falhou' };
  let a = (await (await confirmar(801,{ confirmar:true, assinatura:p.assinatura, servico:'oid-1', modulo:'Faturamento', familia:'Comercial' })).json()).abertura;
  assert.equal(a.estado,'criada');
  assert.match(a.ultimo_erro || a.erro || JSON.stringify(a),/ID Processo/);
  assert.deepEqual(estado.envios.map(e => e.operacao),['newWorkflowEditData','editEntityRecord']);
  delete estado.respostas.editEntityRecord;
  a = (await (await retomar(801)).json()).abertura;
  assert.equal(a.estado,'concluida');
  assert.deepEqual(estado.envios.map(e => e.operacao),['newWorkflowEditData','editEntityRecord','editEntityRecord','newChildEntityRecord']);
});

test('Jaade PA não pega chamado aberto pelo Radar', () => {
  assert.match(jadePa.SQL_ELEGIVEIS,/NOT EXISTS \(SELECT 1 FROM DYNITSM D4 WHERE D4\.IDPROCESS = W\.IDPROCESS AND D4\.TEXTO77 = 'IA-EMAIL'\)/);
});

test('classificação automática: U_ no ponto do erro = customização; módulo pelo primeiro fonte padrão; sem módulo pede escolha', async t => {
  simular(t);
  // U_ onde o erro ocorreu, chamado de dentro do pedido de compra: customização + Compras.
  incidente(901, { pilha:[{ funcao:'U_MT120OK', fonte:'MT120OK.PRW' }, { funcao:'A120TUDOK', fonte:'MATA120.PRX' }] });
  let p = await (await previa(901,'')).json();
  assert.equal(p.servico.oid,OID_CUSTOM);
  assert.equal(p.servico.nome,'Ajuste/Correção de Customização');
  assert.equal(p.classificacao.customizacao,true);
  assert.deepEqual([p.modulo.nome,p.classificacao.origemModulo],['Compras','MATA120.PRX']);
  assert.deepEqual(p.bloqueios,[]);
  // Pilha só customizada/desconhecida: o administrador escolhe o módulo entre os ativos.
  incidente(902, { pilha:[{ funcao:'U_XPTO', fonte:'XPTO.PRW' }, { funcao:'TMGP001', fonte:'TMGP001.TLPP' }] });
  p = await (await previa(902,'')).json();
  assert.equal(p.modulo,null);
  assert.equal(p.modulos.length,2);
  assert.ok(p.bloqueios.some(b => /não identifica o módulo/.test(b)));
  p = await (await previa(902,'?modulo=Compras&familia=Materiais')).json();
  assert.equal(p.modulo.nome,'Compras');
  assert.equal(p.classificacao.moduloAutomatico,false);
  assert.equal(p.classificacao.moduloNota,'escolhido na prévia');
  assert.ok(!p.bloqueios.some(b => /módulo/i.test(b)));
  // Sem fonte padrão na pilha, o módulo em execução do log (CMODULO) decide.
  incidente(903, { pilha:[{ funcao:'U_XPTO', fonte:'XPTO.PRW' }], meta:{ CMODULO:'SIGAFAT' } });
  p = await (await previa(903,'?modulo=Compras&familia=Materiais')).json();
  assert.equal(p.modulo.nome,'Faturamento');
  assert.equal(p.classificacao.moduloAutomatico,true);
  assert.equal(p.classificacao.moduloNota,'pelo módulo em execução FAT');
  assert.match(p.sugestao.descricao,/Módulo: Faturamento \(pelo módulo em execução FAT\)/);
  // Sigla desconhecida não vira módulo.
  incidente(904, { pilha:[{ funcao:'U_XPTO', fonte:'XPTO.PRW' }], meta:{ CMODULO:'XYZ' } });
  p = await (await previa(904,'')).json();
  assert.equal(p.modulo,null);
  // Serviço inativo no SoftExpert bloqueia.
  estado.servicosInativos = [OID_CUSTOM];
  p = await (await previa(901,'')).json();
  assert.ok(p.bloqueios.some(b => /customização não está ativo/.test(b)));
});

test('prefixos e texto ISO-8859-1', () => {
  const c = require('../backend/services/softexpert-classificacao');
  const mod = (fonte, funcao = '') => c.classificarProtheus([{ funcao, fonte }]).modulo?.nome || null;
  assert.equal(mod('LOJXFUNC.PRW','LJGRVTUDO'),'Sigaloja');
  assert.equal(mod('MATA410.PRX'),'Faturamento');
  assert.equal(mod('MATA103.PRX'),'Compras');
  assert.equal(mod('MATA950.PRX'),'Livros Fiscais');
  assert.equal(mod('FINXFIN.PRX'),'Financeiro');
  assert.equal(mod('FWTHREADSEMAPHOREEX.PRW'),'Configurador');
  assert.equal(mod('TMGPCOA100.PRW','FLEARQ'),null);
  assert.equal(c.classificarProtheus([{ funcao:'U_SENDEMAIL', fonte:'WFW120P.PRW' }]).customizacao,true);
  assert.equal(c.textoIso('IA SERVICE → SoftExpert “ok” – já ✅'),'IA SERVICE -> SoftExpert "ok" - já ');
  const campos = abertura.montarCampos({ canal:'IA-WHATSAPP', produto:'SoftExpert', area:'53', coordenador:'03000000647',
    solicitante:{ cduser:'27', iduser:'00047', nome:'Ana', email:'ana@example.org' }, cliente:{ nome:'Cliente', documento:'1' },
    servico:{ oid:c.SERVICOS.softexpert, nome:'Erro Crítico ', nivel:'1059', sla:'Alto', horas:8 }, modulo:{ nome:'Documento' },
    titulo:'Erro → Documento', descricao:'x' });
  assert.equal(campos.produto,'SoftExpert');
  assert.equal(campos.texto31,'Erro -> Documento');
  assert.ok(!('familia' in campos) && !('papelfuncional' in campos));
  assert.throws(() => abertura.montarCampos({ canal:'IA-EMAIL', area:'53', produto:'Outro' }), /Produto/);
});

// ---------------------------------------------------------------------------
// Chamado por e-mail (botão da grade) e job da Jaade
// ---------------------------------------------------------------------------
const incidentes = require('../backend/services/radar-incidentes-service');
const jadeRepo = require('../backend/repositories/jade-pa-repository');
const previaEmail = (id, q = '') => fetch(url+'/emails/'+id+'/chamado'+q);
const abrirEmail = (id, corpo) => fetch(url+'/emails/'+id+'/chamado',
  { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(corpo) });
const linhaEmail = async id => (await (await fetch(url+'/emails')).json()).find(r => r.id === id);

test('e-mail: um chamado por e-mail, número gravado no e-mail e outro só com confirmação', async t => {
  simular(t);
  incidente(901);
  // Segundo erro diferente no mesmo arquivo: entra listado na descrição, não vira outro chamado.
  db.prepare(`INSERT INTO radar_log_ocorrencias (id,anexo_id,linha,ocorrido_em_local,ambiente,mensagem,assinatura,pilha_json,metadados_json)
    VALUES (9011,901,2,'2026-12-16 10:05:00','PROD','array out of bounds','assinatura-9011','[]','{}')`).run();
  let p = await (await previaEmail(901)).json();
  assert.deepEqual(p.bloqueios,[]);
  assert.deepEqual(p.jaGerado,[]);
  assert.equal(p.incidente,'email:901');
  assert.equal(p.itens,2);
  assert.equal(p.errosDiferentes,2);
  assert.match(p.sugestao.descricao,/OUTROS ERROS NO MESMO E-MAIL[^\n]*\n1\. array out of bounds/);
  assert.equal(estado.envios.length,0);
  assert.equal((await abrirEmail(901,{ assinatura:p.assinatura })).status,400);
  assert.equal((await abrirEmail(901,{ confirmar:true, assinatura:'outra' })).status,400);
  let r = await abrirEmail(901,{ confirmar:true, assinatura:p.assinatura });
  assert.equal(r.status,200);
  assert.equal((await r.json()).abertura.protocolo,'037999');
  assert.equal((await linhaEmail(901)).chamado,'037999');
  // Já gerado: a prévia avisa, o POST sem repetir é recusado (409) e nada sai.
  p = await (await previaEmail(901)).json();
  assert.deepEqual(p.jaGerado,[{ protocolo:'037999', estado:'concluida' }]);
  assert.equal(p.pode,false);
  assert.ok(p.bloqueios.some(b => /já gerou o chamado 037999/.test(b)));
  assert.equal((await abrirEmail(901,{ confirmar:true, assinatura:p.assinatura })).status,409);
  assert.equal(estado.envios.filter(e => e.operacao === 'newWorkflowEditData').length,1);
  // O incidente da mesma ocorrência também não abre outro.
  const pi = await (await previa(901,'')).json();
  assert.ok(pi.bloqueios.some(b => /outra abertura/.test(b)));
  // Confirmado pelo usuário: abre outro, com chave nova. O 1º erro já tem chamado em andamento,
  // então o principal passa a ser o 2º (sem módulo no log: pede a escolha).
  p = await (await previaEmail(901,'?repetir=1')).json();
  assert.equal(p.ocorrenciaPrincipal,9011);
  assert.ok(p.bloqueios.some(b => /Escolha o módulo/.test(b)));
  p = await (await previaEmail(901,'?repetir=1&modulo=Faturamento&familia=Materiais')).json();
  assert.equal(p.pode,true);
  assert.equal(p.incidente,'email:901#2');
  r = await abrirEmail(901,{ confirmar:true, repetir:true, modulo:'Faturamento', familia:'Materiais', assinatura:p.assinatura });
  assert.equal(r.status,200);
  assert.equal(estado.envios.filter(e => e.operacao === 'newWorkflowEditData').length,2);
  assert.equal(db.prepare("SELECT count(*) n FROM softexpert_aberturas WHERE chave LIKE 'email:901%'").get().n,2);
});

test('e-mail: chamado aberto pela prévia do incidente aparece na coluna do e-mail', async t => {
  simular(t);
  incidente(902);
  const p = await (await previa(902,'')).json();
  assert.equal((await confirmar(902,{ confirmar:true, assinatura:p.assinatura })).status,200);
  assert.equal((await linhaEmail(902)).chamado,'037999');
  const pe = await (await previaEmail(902)).json();
  assert.deepEqual(pe.jaGerado.map(c => c.protocolo),['037999']);
});

test('e-mail sem erro identificado não abre chamado', async t => {
  simular(t);
  incidente(903);
  db.prepare('DELETE FROM radar_log_ocorrencias WHERE anexo_id=903').run();
  const r = await previaEmail(903);
  assert.equal(r.status,400);
  assert.match((await r.json()).error,/não tem erro identificado/);
});

test('job: só e-mails que chegaram depois de ligar, sem repetir; sem módulo no log usa o módulo padrão', async t => {
  simular(t);
  db.prepare('DELETE FROM jade_pa_config').run();
  incidente(910);
  assert.equal(await incidentes.abrirPendentesDoJob(1,fonte),null);
  // Ligar exige a chave geral da empresa e o módulo padrão.
  estado.ligado = false;
  await assert.rejects(jadePa.salvarConfig(1,fonte,{ aberturaEmail:true }),/Parâmetros por Empresa/);
  estado.ligado = true;
  assert.throws(() => jadeRepo.salvarConfig(1,fonte,{ aberturaEmail:true }),/módulo padrão/);
  jadeRepo.salvarConfig(1,fonte,{ modo:'publicar', aberturaEmail:true, aberturaModuloPadrao:{ nome:'Compras', familia:'Materiais' } });
  assert.equal(jadeRepo.getConfig(1,fonte).aberturaEmailDesdeId,910);
  assert.deepEqual(jadeRepo.getConfig(1,fonte).aberturaModuloPadrao,{ nome:'Compras', familia:'Materiais' });
  incidente(911);
  incidente(912,{ pilha:[{ funcao:'U_XPTO', fonte:'XPTO.PRW', linha:3 }] });
  let r = await incidentes.abrirPendentesDoJob(1,fonte);
  assert.deepEqual(r,{ avaliados:2, abertos:[{ email:911, chamado:'037999', estado:'concluida' }, { email:912, chamado:'037999', estado:'concluida' }], repeticoes:[], simulados:0, pendentes:0, erros:0, modo:'publicar' });
  assert.equal((await linhaEmail(910)).chamado,null);
  assert.equal((await linhaEmail(911)).chamado,'037999');
  assert.equal((await linhaEmail(912)).chamado,'037999');
  const criacoes = estado.envios.filter(e => e.operacao === 'newWorkflowEditData').map(e => e.xml);
  assert.ok(criacoes[0].includes('<urn:EntityAttributeID>md</urn:EntityAttributeID><urn:EntityAttributeValue>Faturamento<'));
  // 912: fonte só customizado e sem CMODULO → módulo padrão, com aviso ao N1 na descrição.
  assert.ok(criacoes[1].includes('<urn:EntityAttributeID>md</urn:EntityAttributeID><urn:EntityAttributeValue>Compras<'));
  assert.match(criacoes[1],/Módulo: Compras \(módulo padrão do job: o log não identifica o módulo; o N1 deve reclassificar\)/);
  // Próximo ciclo: nada de novo.
  r = await incidentes.abrirPendentesDoJob(1,fonte);
  assert.deepEqual(r,{ modo:'publicar', avaliados:0, abertos:[], repeticoes:[], simulados:0, pendentes:0, erros:0 });
  // Módulo padrão inativo no SoftExpert: fica pendente na grade (reavaliado a cada 6 h).
  jadeRepo.salvarConfig(1,fonte,{ aberturaModuloPadrao:{ nome:'Inexistente', familia:'X' } });
  incidente(913,{ pilha:[{ funcao:'U_XPTO', fonte:'XPTO.PRW', linha:3 }] });
  r = await incidentes.abrirPendentesDoJob(1,fonte);
  assert.equal(r.pendentes,1);
  assert.match((await linhaEmail(913)).chamado_pendencia,/Revise a configuração da Jaade/);
  assert.equal(estado.envios.filter(e => e.operacao === 'newWorkflowEditData').length,2);
  // Desligar apaga a marca; a chave geral desligada também para o job.
  jadeRepo.salvarConfig(1,fonte,{ aberturaEmail:false });
  assert.equal(jadeRepo.getConfig(1,fonte).aberturaEmailDesdeId,null);
  jadeRepo.salvarConfig(1,fonte,{ aberturaEmail:true });
  estado.ligado = false;
  assert.equal(await incidentes.abrirPendentesDoJob(1,fonte),null);
});

test('módulo padrão por produto: Protheus para e-mail e WhatsApp, SoftExpert só no WhatsApp', async t => {
  simular(t);
  db.prepare('DELETE FROM jade_pa_config').run();
  const cat = await (await fetch(url+'/catalogo-softexpert')).json();
  assert.deepEqual(cat.modulos,[{ nome:'Workflow', familia:'' }, { nome:'Documento', familia:'' }]);
  const protheus = { nome:'Compras', familia:'Materiais' }, se = { nome:'Workflow', familia:'' };
  assert.throws(() => jadeRepo.salvarConfig(1,fonte,{ aberturaWhatsapp:true, aberturaModuloPadraoSe:se }),/módulo padrão do Protheus/);
  assert.throws(() => jadeRepo.salvarConfig(1,fonte,{ aberturaWhatsapp:true, aberturaModuloPadrao:protheus }),/módulo padrão do SoftExpert/);
  // E-mail é sempre Protheus: não exige o padrão do SoftExpert.
  jadeRepo.salvarConfig(1,fonte,{ aberturaEmail:true, aberturaModuloPadrao:protheus });
  jadeRepo.salvarConfig(1,fonte,{ aberturaWhatsapp:true, aberturaModuloPadraoSe:se });
  const c = jadeRepo.getConfig(1,fonte);
  assert.deepEqual([c.aberturaEmail, c.aberturaWhatsapp, c.aberturaModuloPadrao, c.aberturaModuloPadraoSe],[true, true, protheus, se]);
});

// ---------------------------------------------------------------------------
// Um chamado por problema do cliente (cliente + assinatura do erro, qualquer ambiente)
// ---------------------------------------------------------------------------
const vincularEmail = (id, corpo) => fetch(url+'/emails/'+id+'/chamado/vincular',
  { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(corpo) });
const criacoes = () => estado.envios.filter(e => e.operacao === 'newWorkflowEditData').length;
const anexosGrade = () => estado.envios.filter(e => e.operacao === 'newChildEntityRecord');

test('mesmo problema com chamado em andamento: não abre outro; liga o e-mail e anexa o log (1 por dia)', async t => {
  simular(t);
  incidente(920,{ assinatura:'erro-x' });
  incidente(921,{ assinatura:'erro-x', conteudo:LOG.replace('PROD','HOMOLOG') });
  incidente(922,{ assinatura:'erro-x' });
  db.prepare(`INSERT INTO radar_log_clientes(empresa_id,fonte_id,remetente,ambiente,cddepartment,cliente,documento,cduser,iduser,solicitante,email,ativo)
    VALUES (1,?,'erp@example.org','homolog','50','Cliente Teste','001','27','00047','Ana','ana@example.org',1)`).run(fonte);
  let p = await (await previaEmail(920)).json();
  assert.equal(p.mesmoProblema,null);
  assert.equal((await abrirEmail(920,{ confirmar:true, assinatura:p.assinatura })).status,200);
  // Outro e-mail do mesmo erro, inclusive de outro ambiente: mesmo problema.
  p = await (await previaEmail(921)).json();
  assert.deepEqual(p.mesmoProblema,{ protocolo:'037999', aberturaId:p.mesmoProblema.aberturaId });
  assert.equal(p.pode,false);
  assert.ok(p.bloqueios.some(b => /037999 em andamento/.test(b)));
  assert.equal((await abrirEmail(921,{ confirmar:true, assinatura:p.assinatura })).status,400);
  assert.equal(criacoes(),1);
  assert.equal((await vincularEmail(921,{ assinatura:p.assinatura })).status,400, 'exige confirmar');
  let v = await (await vincularEmail(921,{ confirmar:true, assinatura:p.assinatura })).json();
  assert.deepEqual([v.repeticao, v.chamado, v.anexo.anexado],[true,'037999',true]);
  const anexo = anexosGrade().at(-1).xml;
  assert.match(anexo,/<urn:FileName>ERROR_037999_CLIENTE_TESTE_\d{8}\.LOG<\/urn:FileName>/);
  assert.match(anexo,/Nova ocorr[^<]*e-mail 921/);
  const linha = await linhaEmail(921);
  assert.deepEqual([linha.chamado, linha.chamado_repeticao],['037999',1]);
  // Segunda repetição no mesmo dia: liga, mas não anexa de novo.
  p = await (await previaEmail(922)).json();
  v = await (await vincularEmail(922,{ confirmar:true, assinatura:p.assinatura })).json();
  assert.equal(v.anexo.anexado,false);
  assert.match(v.anexo.motivo,/já recebeu o log de uma repetição hoje/);
  assert.equal((await linhaEmail(922)).chamado,'037999');
  assert.equal(criacoes(),1);
  // A prévia do incidente também enxerga o problema.
  const pi = await (await previa(922,'')).json();
  assert.ok(pi.bloqueios.length > 0);
  assert.equal(criacoes(),1);
});

test('chamado do problema finalizado ou inexistente: abre novo citando o anterior; sem conferir no SoftExpert, bloqueia', async t => {
  simular(t);
  incidente(930,{ assinatura:'erro-y' });
  incidente(931,{ assinatura:'erro-y' });
  let p = await (await previaEmail(930)).json();
  assert.equal((await abrirEmail(930,{ confirmar:true, assinatura:p.assinatura })).status,200);
  estado.situacao = 'erro';
  p = await (await previaEmail(931)).json();
  assert.equal(p.pode,false);
  assert.ok(p.bloqueios.some(b => /conferir no SoftExpert a situação do chamado 037999/.test(b)));
  for (const situacao of ['finalizado','inexistente']) {
    estado.situacao = situacao;
    p = await (await previaEmail(931)).json();
    assert.equal(p.mesmoProblema,null);
    assert.equal(p.reincidenciaDe,'037999');
    assert.match(p.sugestao.descricao,/Reincidência: o mesmo erro deste cliente já gerou o chamado 037999, que está finalizado no SoftExpert/);
  }
  assert.equal((await abrirEmail(931,{ confirmar:true, assinatura:p.assinatura })).status,200);
  assert.equal(criacoes(),2);
});

test('reserva atômica: outra abertura do mesmo problema entre a prévia e o clique é recusada', () => {
  db.prepare(`INSERT INTO softexpert_aberturas (empresa_id,fonte_id,canal,chave,referencia,estado,protocolo,dados_json,problema,criado_em,atualizado_em)
    VALUES (1,?,'IA-EMAIL','email:1','IAS-X','concluida','037001','{}','prob-1','agora','agora')`).run(fonte);
  const dados = { empresaId:1, fonteId:fonte, canal:'IA-EMAIL', itens:[], dados:{}, arquivo:{ nome:'A.LOG', sha256:'h', bytes:1 } };
  assert.throws(() => abertura.reservar({ ...dados, chave:'email:2', problema:'prob-1', anteriorId:null }),/já tem o chamado 037001/);
  const anterior = db.prepare("SELECT id FROM softexpert_aberturas WHERE problema='prob-1'").get().id;
  assert.equal(abertura.reservar({ ...dados, chave:'email:2', problema:'prob-1', anteriorId:anterior }).reincidencia_de,null);
  assert.throws(() => abertura.reservar({ ...dados, chave:'email:3', problema:'prob-1', anteriorId:anterior }),/uma abertura em andamento/);
});

test('job: repetição do mesmo problema liga e anexa, sem abrir outro', async t => {
  simular(t);
  db.prepare('DELETE FROM jade_pa_config').run();
  incidente(940);
  jadeRepo.salvarConfig(1,fonte,{ modo:'publicar', aberturaEmail:true, aberturaModuloPadrao:{ nome:'Compras', familia:'Materiais' } });
  incidente(941,{ assinatura:'erro-z' });
  incidente(942,{ assinatura:'erro-z' });
  incidente(943,{ assinatura:'erro-z' });
  const r = await incidentes.abrirPendentesDoJob(1,fonte);
  assert.deepEqual(r.abertos.map(a => a.email),[941]);
  assert.deepEqual(r.repeticoes,[{ email:942, chamado:'037999', anexado:true }, { email:943, chamado:'037999', anexado:false }]);
  assert.equal(criacoes(),1);
  assert.equal((await linhaEmail(943)).chamado_repeticao,1);
});

// ---------------------------------------------------------------------------
// Revisão 18/12: modo da Jaade, erro principal ainda sem chamado, "gerar outro"
// ---------------------------------------------------------------------------
function outroErro(id, anexo, assinatura, mensagem, minuto) {
  db.prepare(`INSERT INTO radar_log_ocorrencias (id,anexo_id,linha,ocorrido_em_local,ambiente,mensagem,assinatura,pilha_json,metadados_json)
    VALUES (?,?,?,?,'PROD',?,?,?,'{"build":"7.00.240223P"}')`).run(id, anexo, id, '2026-12-16 10:' + minuto + ':00', mensagem, assinatura,
    JSON.stringify([{ funcao:'MATA410', fonte:'MATA410.PRW', linha:10 }]));
}

test('job em Simulação: não grava no SoftExpert, mostra o que faria e não abre depois sozinho', async t => {
  simular(t);
  db.prepare('DELETE FROM jade_pa_config').run();
  incidente(950);
  jadeRepo.salvarConfig(1,fonte,{ aberturaEmail:true, aberturaModuloPadrao:{ nome:'Compras', familia:'Materiais' } });
  incidente(951);
  let r = await incidentes.abrirPendentesDoJob(1,fonte);
  assert.equal(r.modo,'simulacao');
  assert.equal(r.simulados,1);
  assert.equal(estado.envios.length,0);
  const linha = await linhaEmail(951);
  assert.equal(linha.chamado,null);
  assert.match(linha.chamado_pendencia,/^Simulação: abriria o chamado \(Apoio nas Rotinas Padrões · Faturamento\)\.$/);
  jadeRepo.salvarConfig(1,fonte,{ modo:'publicar' });
  r = await incidentes.abrirPendentesDoJob(1,fonte);
  assert.equal(r.avaliados,0, 'simulado fica para o botão');
  assert.equal(estado.envios.length,0);
});

test('log que acumula erros: o principal é o primeiro erro ainda sem chamado em andamento', async t => {
  simular(t);
  incidente(960,{ assinatura:'velho' });
  let p = await (await previaEmail(960)).json();
  assert.equal((await abrirEmail(960,{ confirmar:true, assinatura:p.assinatura })).status,200);
  // Novo e-mail: o erro velho (com chamado em andamento) no topo e um erro novo depois.
  incidente(961,{ assinatura:'velho' });
  outroErro(9611, 961, 'novo', 'erro novo no fim do log', '30');
  p = await (await previaEmail(961)).json();
  assert.equal(p.ocorrenciaPrincipal,9611);
  assert.equal(p.mesmoProblema,null);
  assert.equal(p.pode,true);
  assert.match(p.sugestao.descricao,/1\. variable does not exist XPTO \[já no chamado 037999 em andamento\]/);
  // Todos os erros já com chamado em andamento: vira repetição.
  incidente(962,{ assinatura:'velho' });
  p = await (await previaEmail(962)).json();
  assert.equal(p.mesmoProblema.protocolo,'037999');
});

test('"gerar outro" avisa o chamado do problema em andamento e cita a reincidência quando finalizado', async t => {
  simular(t);
  incidente(970,{ assinatura:'rep' });
  let p = await (await previaEmail(970)).json();
  assert.equal((await abrirEmail(970,{ confirmar:true, assinatura:p.assinatura })).status,200);
  p = await (await previaEmail(970,'?repetir=1')).json();
  assert.equal(p.mesmoProblema.protocolo,'037999');
  assert.equal(p.pode,true, 'confirmado pelo usuário: só avisa');
  estado.situacao = 'finalizado';
  p = await (await previaEmail(970,'?repetir=1')).json();
  assert.equal(p.reincidenciaDe,'037999');
  assert.match(p.sugestao.descricao,/Reincidência: o mesmo erro deste cliente já gerou o chamado 037999/);
  assert.equal((await abrirEmail(970,{ confirmar:true, repetir:true, assinatura:p.assinatura })).status,200);
  assert.equal(criacoes(),2);
});
