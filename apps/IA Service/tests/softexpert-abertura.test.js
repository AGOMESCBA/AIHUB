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
const abertura = require('../backend/services/softexpert-abertura-service');
const empresaConfig = require('../backend/services/jaade-empresa-config');

let servidor, url, fonte, db, estado, fonteE2;
const fonte2 = () => fonteE2;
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
  fonteE2 = fontes.criarFonte(2, dados).id;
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
  // Chave da empresa: desde 19/12/2026 nas Configurações da Jaade (jaade-empresa-config).
  t.mock.method(empresaConfig,'aberturaHabilitada',() => estado.ligado);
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
    if (/WFPROCATTACHMENT/.test(sql) && estado.origemFora) throw new Error('agente fora');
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
  for(const chave of ['oid','nome','sla'])
    assert.throws(()=>abertura.montarCampos({...base,servico:{...base.servico,[chave]:'🚀'}}),/incompleta/);
  assert.throws(()=>abertura.montarCampos({...base,modulo:{...base.modulo,familia:'🚀'}}),/módulo/);
  assert.throws(()=>abertura.montarCampos({...base,titulo:'🚀'}),/assunto/);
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

test('prévia não escreve; abertura exige confirmar e a assinatura vigente; um chamado por incidente', async t => {
  simular(t);
  incidente(501);
  // Botão manual: a chave da empresa (só do job) desligada não bloqueia a prévia.
  estado.ligado = false;
  let p = await (await previa(501)).json();
  assert.ok(!p.bloqueios.some(b => /Abertura desligada/.test(b)));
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

test('arquivo original segue sem tratamento: credencial ou erros de outro cliente não bloqueiam (decisão de 23/12)', async t => {
  simular(t);
  const comSenha = LOG + '\nsenha=abc123';
  incidente(601,{ conteudo:comSenha });
  let p = await (await previa(601)).json();
  assert.ok(!p.bloqueios.some(b => /credencial|senha/.test(b)), 'senha não bloqueia');
  assert.equal(p.arquivo.sha256, require('node:crypto').createHash('sha256').update(Buffer.from(comSenha)).digest('hex'), 'vai o arquivo original, sem máscara');
  incidente(602,{ conteudo:LOG.replace('PROD','HOMOLOG') + '\n' + LOG, remetente:'outro@example.org' });
  db.prepare(`INSERT INTO radar_log_clientes(empresa_id,fonte_id,remetente,ambiente,cddepartment,cliente,documento,cduser,iduser,solicitante,email,ativo)
    VALUES (1,?,'outro@example.org','prod','50','Cliente Teste','001','27','00047','Ana','ana@example.org',1)`).run(fonte);
  p = await (await previa(602)).json();
  assert.ok(!p.bloqueios.some(b => /outro cliente|ambiente sem vínculo/.test(b)), 'erros de outro cliente não bloqueiam');
});

async function preparar(t, id) {
  simular(t);
  incidente(id);
  const p = await (await previa(id)).json();
  return { servico:'oid-1', modulo:'Faturamento', familia:'Comercial', assinatura:p.assinatura, confirmar:true };
}
const retomar = id => fetch(url+'/ocorrencias/'+id+'/chamado/retomar',{ method:'POST', headers:{ 'Content-Type':'application/json' }, body:'{}' });
const envelhecer = () => db.prepare("UPDATE softexpert_aberturas SET eventos_json=replace(eventos_json,'\"em\":\"2026','\"em\":\"2020')").run();

test('resposta perdida: sem espera, concilia na hora pela referência e nunca cria dois', async t => {
  const corpo = await preparar(t,701);
  estado.respostas.newWorkflowEditData = () => { estado.existe = true; throw Object.assign(new Error('timeout'),{ resultadoIndeterminado:true }); };
  let a = (await (await confirmar(701,corpo)).json()).abertura;
  assert.equal(a.estado,'indeterminada');
  assert.equal((await confirmar(701,corpo)).status,400);
  // Sem espera de 10 minutos (decisão de 23/12): a retomada imediata já confere a origem.
  estado.correlacao = [{ IDPROCESS:'037999' }];
  delete estado.respostas.newWorkflowEditData;
  a = (await (await retomar(701)).json()).abertura;
  assert.equal(a.estado,'concluida');
  assert.equal(a.protocolo,'037999');
  assert.equal(estado.envios.filter(e => e.operacao === 'newWorkflowEditData').length,1);
});

test('trava de concorrência mantida (23/12): abertura em envio recusa a retomada; passada a posse, confere a origem', async t => {
  const corpo = await preparar(t,703);
  estado.respostas.newWorkflowEditData = () => { estado.existe = true; throw Object.assign(new Error('timeout'),{ resultadoIndeterminado:true }); };
  await confirmar(703,corpo);
  // Simula outra operação no meio do envio (estado 'enviando' agora). Cada teste começa com a tabela limpa.
  db.prepare("UPDATE softexpert_aberturas SET estado='enviando', atualizado_em=?").run(new Date().toISOString());
  assert.equal((await retomar(703)).status,409,'envio em andamento: ninguém mexe');
  envelhecer();
  db.prepare("UPDATE softexpert_aberturas SET atualizado_em='2020-01-01T00:00:00.000Z'").run();
  estado.correlacao = [{ IDPROCESS:'037999' }];
  delete estado.respostas.newWorkflowEditData;
  const a = (await (await retomar(703)).json()).abertura;
  assert.equal(a.protocolo,'037999','passada a posse, confere na origem e acha o chamado');
  assert.equal(estado.envios.filter(e => e.operacao === 'newWorkflowEditData').length,1,'nunca cria dois');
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

// Reauditoria PA4-B (Codex, 18/12/2026): critério único de conclusão no fluxo interno real
// (criação, retomada e reconciliação), com transporte SOAP e fonte simulados.
test('PA4-B: concluída que passa a divergir volta a aguardar a origem sem escrita; divergência, origem fora e correção na reconciliação', async t => {
  const corpo = await preparar(t,704);
  let a = (await (await confirmar(704,corpo)).json()).abertura;
  assert.equal(a.estado,'concluida');
  let reg = () => db.prepare('SELECT * FROM softexpert_aberturas WHERE id=?').get(a.id);
  assert.equal(abertura.conclusaoComprovada(reg()), true);
  const enviados = estado.envios.length;
  // A origem passa a ligar o formulário a outro workflow: a retomada recusa e devolve à espera.
  estado.idprocess = '999999';
  a = (await (await retomar(704)).json()).abertura;
  assert.equal(a.estado,'aguardando_automatica');
  assert.equal(a.eventos.at(-1).resultado,'divergente');
  assert.ok(a.eventos.at(-1).divergencias.includes('IDPROCESS do formulário'));
  assert.equal(abertura.conclusaoComprovada(reg()), false);
  assert.ok(abertura.pendentes(1,fonte).some(p => p.protocolo === '037999'), 'o PA segura o chamado');
  // Radar: a repetição do mesmo problema não anexa no chamado divergente.
  const rep = await abertura.anexarRepeticao({ empresaId:1, fonteId:fonte, aberturaId:a.id, arquivo:{ nome:'ERROR_CLIENTE.LOG', conteudo:Buffer.from(LOG) } });
  assert.equal(rep.anexado,false);
  const depois = { agora: Date.now() + 11 * 60000 };
  // Ciclos divergentes e origem fora: nada conclui.
  for (let i = 0; i < 2; i++) assert.equal((await abertura.reconciliarPendentes(1,fonte,'IA-EMAIL',depois)).concluidas,0);
  estado.origemFora = true;
  assert.deepEqual(await abertura.reconciliarPendentes(1,fonte,'IA-EMAIL',depois), { avaliadas:1, correlacionadas:0, concluidas:0, falhas:1, pendentes:1, rebaixadas:0 });
  assert.equal(reg().estado,'aguardando_automatica');
  // Origem corrigida: nova prova válida conclui.
  estado.origemFora = false;
  estado.idprocess = '037999';
  assert.equal((await abertura.reconciliarPendentes(1,fonte,'IA-EMAIL',depois)).concluidas,1);
  assert.equal(abertura.conclusaoComprovada(reg()), true);
  assert.equal(estado.envios.length, enviados, 'nenhuma escrita no SoftExpert depois da criação');
});

test('PA4-B: formulário já ligado a outro workflow nunca é sobrescrito; criação para antes do IDPROCESS e do anexo', async t => {
  const corpo = await preparar(t,705);
  estado.idprocess = '888888';
  const a = (await (await confirmar(705,corpo)).json()).abertura;
  assert.equal(a.estado,'criada');
  assert.match(a.ultimoErro,/Divergência na origem: IDPROCESS do formulário/);
  assert.deepEqual(estado.envios.map(e => e.operacao),['newWorkflowEditData']);
  // Retomada com a mesma divergência: continua sem escrever.
  await retomar(705);
  assert.deepEqual(estado.envios.map(e => e.operacao),['newWorkflowEditData']);
});

// Reauditoria PA4-D (Codex, 19/12/2026): concluída antiga sem prova volta à reconciliação nos dois
// canais. O saneamento é local, em lotes e com cursor (não varre o histórico a cada ciclo); a
// concluída com prova não muda; o Radar não anexa repetição no chamado sem prova.
test('PA4-D: saneamento em lotes rebaixa só a concluída sem prova; anexo de repetição recusado até a nova conferência', async t => {
  const corpo = await preparar(t,706);
  const a = (await (await confirmar(706,corpo)).json()).abertura;
  assert.equal(a.estado,'concluida');
  const reg = id => db.prepare('SELECT * FROM softexpert_aberturas WHERE id=?').get(id);
  // Registro antigo: mesmo chamado marcado concluído, sem a conferência aprovada.
  const antiga = Number(db.prepare(`INSERT INTO softexpert_aberturas (empresa_id,fonte_id,canal,chave,referencia,estado,protocolo,dados_json,eventos_json,criado_em,atualizado_em)
    VALUES (1,?,'IA-EMAIL','antiga-706','IAS-0000000000AA','concluida','037999','{"cduser":"27"}','[]','2020-01-01T00:00:00Z','2020-01-01T00:00:00Z')`).run(fonte).lastInsertRowid);
  assert.equal(abertura.haConcluidasParaSanear(1,fonte,'IA-EMAIL'), true);
  const rep = await abertura.anexarRepeticao({ empresaId:1, fonteId:fonte, aberturaId:antiga, arquivo:{ nome:'ERROR_CLIENTE.LOG', conteudo:Buffer.from(LOG) } });
  assert.equal(rep.anexado,false,'sem prova não escreve no chamado');
  const enviados = estado.envios.length;
  // Lote de 1: a concluída comprovada (id menor) não conta no lote; a antiga é rebaixada.
  assert.equal(abertura.sanearConcluidasSemProva(1,fonte,'IA-EMAIL',{ lote:1, inicio:antiga }), 1);
  assert.equal(reg(a.id).estado,'concluida','com prova não muda');
  assert.equal(reg(antiga).estado,'aguardando_automatica');
  assert.equal(abertura.haConcluidasParaSanear(1,fonte,'IA-EMAIL'), false,'nada mais sem prova');
  assert.equal(abertura.sanearConcluidasSemProva(1,fonte,'IA-EMAIL'), 0);
  // PA4-E: sem cursor, um id menor que perca a prova depois volta a ser visto.
  const vA = reg(a.id).versao, evA = reg(a.id).eventos_json;
  db.prepare("UPDATE softexpert_aberturas SET eventos_json='[]', versao=versao+1 WHERE id=?").run(a.id);
  assert.equal(abertura.haConcluidasParaSanear(1,fonte,'IA-EMAIL'), true);
  assert.equal(abertura.sanearConcluidasSemProva(1,fonte,'IA-EMAIL'), 1);
  assert.equal(reg(a.id).estado,'aguardando_automatica');
  db.prepare("UPDATE softexpert_aberturas SET estado='concluida', eventos_json=?, versao=? WHERE id=?").run(evA, vA + 5, a.id);   // restaura a prova
  // PA4-G: versão nova ainda não verificada fica na fila; a verificação marca sem mudar versão nem datas.
  assert.equal(abertura.haConcluidasParaSanear(1,fonte,'IA-EMAIL'), true);
  const antes = reg(a.id);
  assert.deepEqual(abertura.sanearConcluidas(1,fonte,'IA-EMAIL',{ lote:1, inicio:a.id }), { verificadas:1, rebaixadas:0, ilegiveis:0, falhas:0 });
  assert.equal(reg(a.id).versao, antes.versao); assert.equal(reg(a.id).atualizado_em, antes.atualizado_em); assert.equal(reg(a.id).estado,'concluida');
  assert.equal(abertura.haConcluidasParaSanear(1,fonte,'IA-EMAIL'), false);
  // Outra empresa/fonte não é tocada pelo saneamento desta.
  assert.equal(abertura.sanearConcluidasSemProva(2,fonte,'IA-EMAIL'), 0);
  // Nova conferência válida conclui com prova.
  const depois = { agora: Date.now() + 11 * 60000 };
  assert.equal((await abertura.reconciliarPendentes(1,fonte,'IA-EMAIL',depois)).concluidas,1);
  assert.equal(abertura.conclusaoComprovada(reg(antiga)), true);
  assert.equal(estado.envios.length, enviados, 'saneamento e reconciliação não escrevem no SoftExpert');
});

// Reauditoria PA4-E, PA4-F e PA4-G (Codex, 19/12/2026): o site e o supervisor rodam os auxiliares
// em processos filhos que terminam no fim da tarefa, e quem decide se há serviço é outro processo.
// Cada etapa abaixo roda num processo Node novo sobre o mesmo SQLite em disco: o avanço vale para
// todos (fila no índice parcial, migração 117), cada execução lê no máximo o lote, nada é saltado,
// histórico ilegível não trava a fila e a tarefa termina sem trabalho.
const FILHO_SANEAMENTO = `
const p = JSON.parse(process.argv[1]);
const banco = require(p.backend + '/database');
banco.inicializarDB(p.arquivo);
const se = require(p.backend + '/services/softexpert-abertura-service');
const out = {};
if (p.modo === 'preparar') {
  const fontes = require(p.backend + '/repositories/agente-local-repository');
  const dadosFonte = { connectionKey:'se', nome:'SE', sistemaOrigem:'softexpert', adapter:'softexpert-sqlserver', ativo:true };
  out.f1 = fontes.criarFonte(1, dadosFonte).id; out.f2 = fontes.criarFonte(1, { ...dadosFonte, connectionKey:'se2', nome:'SE 2' }).id; out.e2 = fontes.criarFonte(2, dadosFonte).id;
} else {
  const aux = require(p.backend + '/services/jaade-auxiliares');
  for (const [e, f] of p.alvos) for (const canal of ['IA-EMAIL', 'IA-WHATSAPP']) {
    const k = e + '|' + f + '|' + canal;
    if (p.modo === 'sanear') out[k] = se.sanearConcluidas(e, f, canal, { lote: p.lote, leitura: p.leitura });
    else out[k] = { ha: se.haConcluidasParaSanear(e, f, canal),
      tarefa: aux.tarefa(canal === 'IA-EMAIL' ? 'ia-service.jaade-radar-abertura' : 'ia-service.jaade-whatsapp-abertura').habilitada({ ativo:true }, e, f) };
  }
  out.provas = (p.provas || []).map(a => se.provaParaAviso(...a).ok);
}
banco.fecharDB();
process.stdout.write('\\nRESULTADO ' + JSON.stringify(out) + '\\n');
`;
function ambienteFilhos() {
  const path = require('node:path'), os = require('node:os'), fs = require('node:fs'), cp = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa4e-'));
  const arquivo = path.join(dir, 'ia-service.db');
  const backend = path.resolve(__dirname, '../backend');
  const env = { ...process.env, IA_SERVICE_BLOQUEAR_TDN:'1', IAHUB_JOBS_DESABILITAR_AGENDAMENTOS:'1' };
  const lerSaida = s => JSON.parse(String(s).split(/\r?\n/).find(l => l.startsWith('RESULTADO ')).slice(10));
  const args = p => ['-e', FILHO_SANEAMENTO, JSON.stringify({ backend, arquivo, ...p })];
  return {
    arquivo,
    // Assíncrono: execFileSync travaria o laço de eventos e o servidor HTTP dos outros testes.
    filho: p => new Promise((ok, falha) => cp.execFile(process.execPath, args(p), { env, encoding:'utf8' }, (e, out) => e ? falha(e) : ok(lerSaida(out)))),
    comBanco: fn => { const b = new (require('better-sqlite3'))(arquivo); b.pragma('busy_timeout = 5000'); try { return fn(b); } finally { b.close(); } },
    limpar: () => fs.rmSync(dir, { recursive:true, force:true }),
  };
}
const ORIGEM_OK = (protocolo, canal) => ({ existe:true, protocolo, idprocess:protocolo, canal, cduser:'3', idslapa:'PA', aberto:true, anexos:1 });
const somar = (a, b) => Object.fromEntries(Object.keys(a).map(k => [k, a[k] + (b?.[k] || 0)]));

test('PA4-E/PA4-G: saneamento entre processos distintos — lote por execução, sem salto, concorrência e fim da tarefa', { timeout: 180000 }, async () => {
  const amb = ambienteFilhos();
  const { filho, comBanco } = amb;
  try {
    const { f1, f2, e2 } = await filho({ modo:'preparar' });
    const canais = ['IA-EMAIL', 'IA-WHATSAPP'];
    const semProva = { [f1]: [1, 260, 519], [f2]: [1, 2], [e2]: [1, 2] };   // posições sem prova em cada canal
    const empresaDe = { [f1]: 1, [f2]: 1, [e2]: 2 };
    const total = { [f1]: 520, [f2]: 5, [e2]: 5 };
    const protocoloDe = (f, canal, i) => String((f === f1 ? 100000 : f === f2 ? 200000 : 300000) + canais.indexOf(canal) * 10000 + i);
    comBanco(b => {
      const add = b.prepare(`INSERT INTO softexpert_aberturas (empresa_id,fonte_id,canal,chave,referencia,estado,protocolo,dados_json,eventos_json,criado_em,atualizado_em)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
      const agora = new Date().toISOString();
      b.transaction(() => {
        for (const f of [f1, f2, e2]) for (const canal of canais) for (let i = 1; i <= total[f]; i++) {
          const protocolo = protocoloDe(f, canal, i);
          const prova = !semProva[f].includes(i);
          // f1, posição 3: ainda aguardando a origem; vira "concluida" sem prova depois (id menor que as já vistas).
          const estadoInicial = f === f1 && i === 3 ? 'aguardando_automatica' : 'concluida';
          add.run(empresaDe[f], f, canal, 'JA-' + protocolo, 'IAS-' + protocolo, estadoInicial, protocolo, JSON.stringify({ cduser:'3' }),
            JSON.stringify(prova && estadoInicial === 'concluida' ? [{ etapa:'conferencia', resultado:'conferido', origem: ORIGEM_OK(protocolo, canal) }] : []), agora, agora);
        }
      })();
    });
    const chave = (f, canal) => empresaDe[f] + '|' + f + '|' + canal;
    const provasF1 = canais.flatMap(canal => semProva[f1].map(i => [1, f1, canal, 'JA-' + protocoloDe(f1, canal, i), protocoloDe(f1, canal, i), '3']));

    // O processo que decide vê o trabalho; nenhuma prova para aviso.
    let v = await filho({ modo:'verificar', alvos:[[1, f1], [1, f2], [2, e2]], provas: provasF1 });
    for (const f of [f1, f2, e2]) for (const canal of canais) assert.deepEqual(v[chave(f, canal)], { ha:true, tarefa:true }, chave(f, canal));
    assert.ok(v.provas.every(ok => !ok), 'nenhum aviso sem prova');

    // Executores distintos, leitura 200: cada execução lê no máximo 200 por canal; 519 na fila (520 menos
    // a que aguarda) terminam em 3 execuções, sem saltar nenhuma, e a 4ª não acha nada.
    const acumulado = {};
    for (let n = 1; n <= 4; n++) {
      const r = await filho({ modo:'sanear', alvos:[[1, f1]], lote:200, leitura:200 });
      for (const canal of canais) {
        const x = r[chave(f1, canal)];
        assert.ok(x.verificadas + x.rebaixadas + x.falhas <= 200, 'limite por execução');
        assert.equal(x.falhas, 0);
        acumulado[canal] = somar(x, acumulado[canal]);
        if (n === 4) assert.deepEqual(x, { verificadas:0, rebaixadas:0, ilegiveis:0, falhas:0 }, 'nada a refazer');
      }
    }
    for (const canal of canais) assert.deepEqual(acumulado[canal], { verificadas:516, rebaixadas:3, ilegiveis:0, falhas:0 }, canal);
    comBanco(b => {
      const estados = b.prepare(`SELECT protocolo, estado, criado_em, eventos_json FROM softexpert_aberturas WHERE fonte_id=?`).all(f1);
      for (const canal of canais) for (const i of semProva[f1]) {
        const r = estados.find(x => x.protocolo === protocoloDe(f1, canal, i));
        assert.equal(r.estado, 'aguardando_automatica', canal + ' ' + i);
        assert.equal(JSON.parse(r.eventos_json).filter(e => e.resultado === 'divergente').length, 1, 'histórico: um rebaixamento');
      }
      assert.equal(estados.filter(r => r.estado === 'concluida').length, 2 * (520 - 3 - 1), 'as comprovadas não mudam');
      // Outra fonte e outra empresa não foram tocadas.
      assert.equal(b.prepare(`SELECT COUNT(*) n FROM softexpert_aberturas WHERE fonte_id IN (?,?) AND (estado<>'concluida' OR prova_versao IS NOT NULL)`).get(f2, e2).n, 0);
    });

    // Reinício: um processo novo vê a fila vazia sem reler o histórico.
    v = await filho({ modo:'verificar', alvos:[[1, f1]] });
    for (const canal of canais) assert.equal(v[chave(f1, canal)].ha, false, 'fila vazia depois do reinício');

    // Alteração tardia de id menor: vira "concluida" sem prova e o próximo processo vê.
    comBanco(b => b.prepare(`UPDATE softexpert_aberturas SET estado='concluida', versao=versao+1 WHERE fonte_id=? AND protocolo=?`).run(f1, protocoloDe(f1, 'IA-EMAIL', 3)));
    v = await filho({ modo:'verificar', alvos:[[1, f1]] });
    assert.equal(v[chave(f1, 'IA-EMAIL')].ha, true);
    assert.equal((await filho({ modo:'sanear', alvos:[[1, f1]], lote:200 }))[chave(f1, 'IA-EMAIL')].rebaixadas, 1);

    // Pendências ainda abertas mantêm a tarefa; depois da conferência válida (simulada no banco) e
    // da verificação, ela termina.
    v = await filho({ modo:'verificar', alvos:[[1, f1]], provas: provasF1 });
    for (const canal of canais) assert.deepEqual(v[chave(f1, canal)], { ha:false, tarefa:true }, 'rebaixadas ainda pendentes');
    assert.ok(v.provas.every(ok => !ok), 'rebaixada não avisa');
    comBanco(b => {
      const conferir = b.prepare(`UPDATE softexpert_aberturas SET estado='concluida', versao=versao+1, eventos_json=? WHERE id=?`);
      for (const r of b.prepare(`SELECT id, canal, protocolo FROM softexpert_aberturas WHERE fonte_id=? AND estado<>'concluida'`).all(f1))
        conferir.run(JSON.stringify([{ etapa:'conferencia', resultado:'conferido', origem: ORIGEM_OK(r.protocolo, r.canal) }]), r.id);
    });
    v = await filho({ modo:'verificar', alvos:[[1, f1]] });
    for (const canal of canais) assert.deepEqual(v[chave(f1, canal)], { ha:true, tarefa:true }, 'versão nova ainda não verificada');
    await filho({ modo:'sanear', alvos:[[1, f1]], lote:200 });
    v = await filho({ modo:'verificar', alvos:[[1, f1], [1, f2]], provas: provasF1 });
    for (const canal of canais) assert.deepEqual(v[chave(f1, canal)], { ha:false, tarefa:false }, 'sem trabalho, a tarefa termina');
    for (const canal of canais) assert.deepEqual(v[chave(f2, canal)], { ha:true, tarefa:true }, 'a outra fonte segue com o próprio trabalho');
    assert.ok(v.provas.every(ok => ok), 'com prova válida o aviso pode seguir');

    // Concorrência: dois executores ao mesmo tempo na outra empresa; cada registro é tratado uma vez só.
    const [x, y] = await Promise.all([filho({ modo:'sanear', alvos:[[2, e2]], lote:200 }), filho({ modo:'sanear', alvos:[[2, e2]], lote:200 })]);
    const z = await filho({ modo:'sanear', alvos:[[2, e2]], lote:200 });   // retomada do que um conflito ou espera tenha deixado
    for (const canal of canais) assert.equal(x[chave(e2, canal)].rebaixadas + y[chave(e2, canal)].rebaixadas + z[chave(e2, canal)].rebaixadas, 2, canal);
    comBanco(b => {
      for (const r of b.prepare(`SELECT estado, eventos_json FROM softexpert_aberturas WHERE fonte_id=? AND estado<>'concluida'`).all(e2))
        assert.equal(JSON.parse(r.eventos_json).filter(e => e.resultado === 'divergente').length, 1);
      assert.equal(b.prepare(`SELECT COUNT(*) n FROM softexpert_aberturas WHERE fonte_id=? AND estado='aguardando_automatica'`).get(e2).n, 4);
    });
    v = await filho({ modo:'verificar', alvos:[[2, e2]] });
    for (const canal of canais) assert.equal(v[chave(e2, canal)].ha, false);
  } finally { amb.limpar(); }
});

test('PA4-F: históricos ilegíveis não travam a fila; texto original preservado, abertura retida e sem aviso', { timeout: 120000 }, async () => {
  const amb = ambienteFilhos();
  const { filho, comBanco } = amb;
  try {
    const { f1 } = await filho({ modo:'preparar' });
    const canais = ['IA-EMAIL', 'IA-WHATSAPP'];
    const ruins = ['{nao e json', '{"etapa":"conferencia"}', 'null', '[1', '"texto"'];
    comBanco(b => {
      const add = b.prepare(`INSERT INTO softexpert_aberturas (empresa_id,fonte_id,canal,chave,referencia,estado,protocolo,dados_json,eventos_json,criado_em,atualizado_em)
        VALUES (1,?,?,?,?,'concluida',?,'{"cduser":"3"}',?,'2020-01-01T00:00:00Z','2020-01-01T00:00:00Z')`);
      for (const canal of canais) {
        for (let i = 1; i <= 200; i++) { const p = (canal === 'IA-EMAIL' ? '5' : '6') + String(i).padStart(4, '0'); add.run(f1, canal, 'JA-' + p, 'IAS-' + p, p, ruins[i % ruins.length]); }
        const p = canal === 'IA-EMAIL' ? '50201' : '60201';
        add.run(f1, canal, 'JA-' + p, 'IAS-' + p, p, '[]');   // válido, sem prova, depois dos 200 ilegíveis
      }
    });
    // O caso da auditoria: três execuções; agora tratam tudo (lote 200 por execução e canal).
    const total = {};
    for (let n = 0; n < 3; n++) {
      const r = await filho({ modo:'sanear', alvos:[[1, f1]], lote:200 });
      for (const canal of canais) total[canal] = somar(r['1|' + f1 + '|' + canal], total[canal]);
    }
    for (const canal of canais) assert.deepEqual(total[canal], { verificadas:0, rebaixadas:201, ilegiveis:200, falhas:0 }, canal);
    comBanco(b => {
      const linhas = b.prepare(`SELECT protocolo, estado, eventos_json, ultimo_erro, atualizado_em, criado_em FROM softexpert_aberturas WHERE fonte_id=?`).all(f1);
      assert.ok(linhas.every(r => r.estado === 'aguardando_automatica'), 'nenhuma segue concluída sem prova');
      for (const r of linhas.filter(x => !['50201', '60201'].includes(x.protocolo))) {
        const ev = JSON.parse(r.eventos_json);
        assert.equal(ev.length, 1); assert.equal(ev[0].resultado, 'ilegivel');
        assert.ok(ruins.includes(ev[0].historicoOriginal), 'texto original preservado');
        assert.match(r.ultimo_erro, /revisão humana/);
        assert.equal(r.atualizado_em, '2020-01-01T00:00:00Z', 'prazos preservados');
      }
    });
    const v = await filho({ modo:'verificar', alvos:[[1, f1]], provas: [[1, f1, 'IA-EMAIL', 'JA-50201', '50201', '3'], [1, f1, 'IA-EMAIL', 'JA-50007', '50007', '3']] });
    assert.ok(v.provas.every(ok => !ok), 'sem aviso ao cliente');
    for (const canal of canais) assert.deepEqual(v['1|' + f1 + '|' + canal], { ha:false, tarefa:true }, 'retidas aguardam a reconciliação');
  } finally { amb.limpar(); }
});

test('PA4-F: lote pequeno com falha persistente não segura as demais; a falha segue na fila e é contada', async () => {
  const reg = id => db.prepare('SELECT * FROM softexpert_aberturas WHERE id=?').get(id);
  const ins = (p, ev) => Number(db.prepare(`INSERT INTO softexpert_aberturas (empresa_id,fonte_id,canal,chave,referencia,estado,protocolo,dados_json,eventos_json,criado_em,atualizado_em)
    VALUES (2,?,'IA-WHATSAPP',?,?,'concluida',?,'{"cduser":"3"}',?,'2020-01-01T00:00:00Z','2020-01-01T00:00:00Z')`).run(fonte2(), 'JA-' + p, 'IAS-PA4F' + p, p, ev).lastInsertRowid);
  const outras = [ins('70002', '[]'), ins('70003', '{quebrado'), ins('70004', JSON.stringify([{ etapa:'conferencia', resultado:'conferido', origem: ORIGEM_OK('70004', 'IA-WHATSAPP') }]))];
  // A falha persistente é a mais nova: fica no topo da fila e é lida em toda execução.
  const ruim = ins('70001', '[]');
  db.exec(`CREATE TEMP TRIGGER pa4f_falha BEFORE UPDATE ON softexpert_aberturas WHEN OLD.id=${ruim} BEGIN SELECT RAISE(ABORT,'falha simulada'); END`);
  const pendentes = () => outras.filter(id => reg(id).estado === 'concluida' && reg(id).prova_versao !== reg(id).versao).length;
  try {
    // Leitura mínima (2: topo + um sorteado abaixo) e lote 1: a cada execução a falha é contada e
    // uma das demais anda. Três execuções bastam para as três.
    for (let n = 1; n <= 3; n++) {
      const r = abertura.sanearConcluidas(2, fonte2(), 'IA-WHATSAPP', { lote:1, leitura:2 });
      assert.equal(r.falhas, 1, 'falha contada, sem exceção');
      assert.equal(r.verificadas + r.rebaixadas, 1, 'uma das demais por execução');
      assert.equal(pendentes(), 3 - n);
    }
    assert.equal(reg(outras[0]).estado, 'aguardando_automatica');
    assert.equal(reg(outras[1]).estado, 'aguardando_automatica');
    assert.equal(JSON.parse(reg(outras[1]).eventos_json)[0].historicoOriginal, '{quebrado');
    assert.equal(reg(outras[2]).prova_versao, reg(outras[2]).versao, 'comprovada verificada');
    assert.equal(reg(ruim).estado, 'concluida');
    assert.equal(abertura.haConcluidasParaSanear(2, fonte2(), 'IA-WHATSAPP'), true, 'a falha continua na fila');
    assert.equal(abertura.provaParaAviso(2, fonte2(), 'IA-WHATSAPP', 'JA-70001', '70001', '3').ok, false, 'e nunca avisa');
    // Sozinha na fila, com lote 1: a falha não consome o lote de mudanças e não lança exceção.
    assert.deepEqual(abertura.sanearConcluidas(2, fonte2(), 'IA-WHATSAPP', { lote:1 }), { verificadas:0, rebaixadas:0, ilegiveis:0, falhas:1 });
  } finally {
    db.exec('DROP TRIGGER IF EXISTS pa4f_falha');
  }
  assert.equal(abertura.sanearConcluidas(2, fonte2(), 'IA-WHATSAPP').rebaixadas, 1, 'resolvida a causa, sai da fila');
  assert.equal(abertura.haConcluidasParaSanear(2, fonte2(), 'IA-WHATSAPP'), false);
});

test('PA4-F: reconciliação com pendente de histórico ilegível preserva o texto e segue com as demais', async () => {
  const id = Number(db.prepare(`INSERT INTO softexpert_aberturas (empresa_id,fonte_id,canal,chave,referencia,estado,protocolo,dados_json,eventos_json,criado_em,atualizado_em)
    VALUES (2,?,'IA-EMAIL','pa4f-pendente','IAS-PA4FPEND01','aguardando_automatica','70100','{"cduser":"3"}','{ruim','2020-01-01T00:00:00Z','2020-01-01T00:00:00Z')`).run(fonte2()).lastInsertRowid);
  const r = await abertura.reconciliarPendentes(2, fonte2(), 'IA-EMAIL', { limite: 10 });
  assert.equal(r.historicosIlegiveis, 1);
  const linha = db.prepare('SELECT * FROM softexpert_aberturas WHERE id=?').get(id);
  assert.equal(linha.estado, 'aguardando_automatica');
  assert.equal(JSON.parse(linha.eventos_json)[0].historicoOriginal, '{ruim');
  assert.equal(linha.atualizado_em, '2020-01-01T00:00:00Z');
});

test('PA4-G: agendador usa só os índices parciais (sem ler o histórico)', () => {
  const plano = sql => db.prepare('EXPLAIN QUERY PLAN ' + sql).all().map(x => x.detail).join(' | ');
  assert.match(plano(`SELECT 1 FROM softexpert_aberturas WHERE empresa_id=1 AND fonte_id='x' AND canal='IA-EMAIL' AND estado='concluida'
    AND (prova_versao IS NULL OR prova_versao<>versao) LIMIT 1`), /softexpert_aberturas_sem_verificacao/);
  assert.match(plano(`SELECT 1 FROM softexpert_aberturas WHERE empresa_id=1 AND fonte_id='x' AND canal='IA-EMAIL' AND estado NOT IN ('concluida','recusada') LIMIT 1`),
    /softexpert_aberturas_pendentes/);
  // A conclusão gravada pelo serviço já sai da fila (marca na mesma gravação).
  const fila = db.prepare(`SELECT COUNT(*) n FROM softexpert_aberturas WHERE estado='concluida' AND (prova_versao IS NULL OR prova_versao<>versao)
    AND eventos_json LIKE '%"resultado":"conferido"%' AND referencia NOT LIKE 'IAS-PA4F%' AND chave NOT LIKE 'antiga%'`).get().n;
  assert.equal(fila, 0, 'conclusões do serviço já marcadas');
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

test('Jaade PA avalia manual, e-mail e WhatsApp somente na etapa pendente e sem posicionamento', t => {
  const origem = new (require('better-sqlite3'))(':memory:');
  t.after(() => origem.close());
  origem.exec(`CREATE TABLE WFPROCESS(IDPROCESS,IDOBJECT,FGSTATUS,CDPROCESSMODEL);
    CREATE TABLE PMACTIVITY(CDACTIVITY,IDACTIVITY);
    INSERT INTO PMACTIVITY VALUES (1,'ITSM-02');
    CREATE TABLE WFSTRUCT(IDPROCESS,IDSTRUCT,FGSTATUS,DHENABLED);
    CREATE TABLE DYNITSM(IDPROCESS,OID,TEXTO77,RESPONSAVEL);
    CREATE TABLE DYNITSMGRIDREGISTR(CHAMADO,OIDABCA7HP6S55J0LV);`);
  for (const [i,canal] of [null,'IA-EMAIL','IA-WHATSAPP'].entries()) {
    const n = '03700'+i;
    origem.prepare('INSERT INTO WFPROCESS VALUES (?,?,1,1)').run(n,i);
    origem.prepare("INSERT INTO WFSTRUCT VALUES (?,'ATV-JAADE',2,?)").run(i,i);
    origem.prepare('INSERT INTO DYNITSM VALUES (?,?,?,NULL)').run(n,'oid'+i,canal);
  }
  // Só adapta a sintaxe TOP do SQL Server para a base em memória.
  const consulta = origem.prepare(jadePa.SQL_ELEGIVEIS.replace(/TOP \d+ /,'').replace('{{FILTRO}}',''));
  assert.deepEqual(consulta.pluck().all(),['037000','037001','037002']);
  origem.exec("UPDATE WFSTRUCT SET FGSTATUS=3 WHERE IDPROCESS=1");
  assert.deepEqual(consulta.all(),['037000','037002']);
  origem.exec("UPDATE WFSTRUCT SET FGSTATUS=2; UPDATE DYNITSM SET RESPONSAVEL='Ana' WHERE OID='oid0'; INSERT INTO DYNITSMGRIDREGISTR VALUES(NULL,'oid1'),('037002',NULL)");
  assert.deepEqual(consulta.all(),[]);
});

// Auditoria PA1 (18/12/2026): a seleção detalhada do PA tem a mesma elegibilidade e traz canal e referência.
test('Jaade PA: seleção detalhada mantém a elegibilidade e traz canal (manual confirmado = vazio) e a referência da integração', t => {
  const origem = new (require('better-sqlite3'))(':memory:');
  t.after(() => origem.close());
  origem.exec(`CREATE TABLE WFPROCESS(IDPROCESS,IDOBJECT,FGSTATUS,CDPROCESSMODEL);
    CREATE TABLE PMACTIVITY(CDACTIVITY,IDACTIVITY);
    INSERT INTO PMACTIVITY VALUES (1,'ITSM-02');
    CREATE TABLE WFSTRUCT(IDPROCESS,IDSTRUCT,FGSTATUS,DHENABLED);
    CREATE TABLE DYNITSM(IDPROCESS,OID,TEXTO77,RESPONSAVEL,PARAGRAFO3);
    CREATE TABLE DYNITSMGRIDREGISTR(CHAMADO,OIDABCA7HP6S55J0LV);`);
  // PA1-B: o relato pode citar outro atendimento antes da referência oficial (a última, no fim);
  // um manual pode trazer a referência copiada (o canal vazio decide, no Node).
  const descricoes = [null, 'Erro ao faturar\n\nReferência IA Service: IAS-0A1B2C3D4E5F', 'Relato\n\nReferência IA Service: IAS-ABCDEF012345\n',
    'Igual ao Referência IA Service: IAS-111111111111 de ontem\n\nReferência IA Service: IAS-222222222222',
    'Copiei do outro: Referência IA Service: IAS-0A1B2C3D4E5F'];
  for (const [i,canal] of [null,'IA-EMAIL','IA-WHATSAPP','IA-EMAIL',null].entries()) {
    const n = '03700'+i;
    origem.prepare('INSERT INTO WFPROCESS VALUES (?,?,1,1)').run(n,i);
    origem.prepare("INSERT INTO WFSTRUCT VALUES (?,'ATV-JAADE',2,?)").run(i,i);
    origem.prepare('INSERT INTO DYNITSM VALUES (?,?,?,NULL,?)').run(n,'oid'+i,canal,descricoes[i]);
  }
  // Só adapta a sintaxe do SQL Server (TOP, CAST, REVERSE, CHARINDEX, SUBSTRING) para a base em memória.
  origem.function('REVERSE', s => s == null ? null : [...String(s)].reverse().join(''));
  const sql = jadePa.SQL_ELEGIVEIS_DETALHE.replace(/TOP \d+ /,'').replace('{{FILTRO}}','')
    .replace(/CAST\(DC\.PARAGRAFO3 AS NVARCHAR\(MAX\)\)/g,'DC.PARAGRAFO3')
    .replace(/CHARINDEX\('([^']*)', (REVERSE\(DC\.PARAGRAFO3\))\)/g, "instr($2, '$1')")
    .replaceAll('SUBSTRING(','substr(');
  assert.ok(!/CHARINDEX|SUBSTRING/.test(sql), 'tradução completa');
  const consulta = origem.prepare(sql);
  assert.deepEqual(consulta.all().map(r => [r.NUM, r.CANAL, r.REF]),
    [['037000',null,null],['037001','IA-EMAIL','0A1B2C3D4E5F'],['037002','IA-WHATSAPP','ABCDEF012345'],
      ['037003','IA-EMAIL','222222222222'],['037004',null,'0A1B2C3D4E5F']]);
  origem.exec("UPDATE WFSTRUCT SET FGSTATUS=3 WHERE IDPROCESS=1");
  assert.deepEqual(consulta.all().map(r => r.NUM),['037000','037002','037003','037004']);
  origem.exec("UPDATE WFSTRUCT SET FGSTATUS=2; UPDATE DYNITSM SET RESPONSAVEL='Ana' WHERE OID IN ('oid0','oid3','oid4'); INSERT INTO DYNITSMGRIDREGISTR VALUES(NULL,'oid1'),('037002',NULL)");
  assert.deepEqual(consulta.all(),[]);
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
  await assert.rejects(jadePa.salvarConfig(1,fonte,{ aberturaEmail:true }),/Configurações/);
  estado.ligado = true;
  assert.throws(() => jadeRepo.salvarConfig(1,fonte,{ aberturaEmail:true }),/módulo padrão/);
  jadeRepo.salvarConfig(1,fonte,{ modo:'publicar', aberturaEmail:true, aberturaModuloPadrao:{ nome:'Compras', familia:'Materiais' } });
  assert.equal(jadeRepo.getConfig(1,fonte).aberturaEmailDesdeId,910);
  assert.deepEqual(jadeRepo.getConfig(1,fonte).aberturaModuloPadrao,{ nome:'Compras', familia:'Materiais' });
  incidente(911);
  incidente(912,{ pilha:[{ funcao:'U_XPTO', fonte:'XPTO.PRW', linha:3 }] });
  let r = await incidentes.abrirPendentesDoJob(1,fonte);
  assert.deepEqual(r,{ avaliados:3, abertos:[{ email:910, chamado:'037999', estado:'concluida' }, { email:911, chamado:'037999', estado:'concluida' }, { email:912, chamado:'037999', estado:'concluida' }], repeticoes:[], simulados:0, pendentes:0, erros:0, modo:'publicar', simultaneos:3 });
  assert.equal((await linhaEmail(910)).chamado,'037999');
  assert.equal((await linhaEmail(911)).chamado,'037999');
  assert.equal((await linhaEmail(912)).chamado,'037999');
  const criacoes = estado.envios.filter(e => e.operacao === 'newWorkflowEditData').map(e => e.xml);
  assert.ok(criacoes[0].includes('<urn:EntityAttributeID>md</urn:EntityAttributeID><urn:EntityAttributeValue>Faturamento<'));
  // 912: fonte só customizado e sem CMODULO → módulo padrão, com aviso ao N1 na descrição.
  assert.ok(criacoes[2].includes('<urn:EntityAttributeID>md</urn:EntityAttributeID><urn:EntityAttributeValue>Compras<'));
  assert.match(criacoes[2],/Módulo: Compras \(módulo padrão do job: o log não identifica o módulo; o N1 deve reclassificar\)/);
  // Próximo ciclo: nada de novo.
  r = await incidentes.abrirPendentesDoJob(1,fonte);
  assert.deepEqual(r,{ modo:'publicar', avaliados:0, abertos:[], repeticoes:[], simulados:0, pendentes:0, erros:0, simultaneos:3 });
  // Módulo padrão inativo no SoftExpert: fica pendente na grade (reavaliado a cada 6 h).
  jadeRepo.salvarConfig(1,fonte,{ aberturaModuloPadrao:{ nome:'Inexistente', familia:'X' } });
  incidente(913,{ pilha:[{ funcao:'U_XPTO', fonte:'XPTO.PRW', linha:3 }] });
  r = await incidentes.abrirPendentesDoJob(1,fonte);
  assert.equal(r.pendentes,1);
  assert.match((await linhaEmail(913)).chamado_pendencia,/Revise a configuração da Jaade/);
  assert.equal(estado.envios.filter(e => e.operacao === 'newWorkflowEditData').length,3);
  // Desligar apaga a marca; a chave geral desligada também para o job.
  jadeRepo.salvarConfig(1,fonte,{ aberturaEmail:false });
  assert.equal(jadeRepo.getConfig(1,fonte).aberturaEmailDesdeId,null);
  jadeRepo.salvarConfig(1,fonte,{ aberturaEmail:true });
  estado.ligado = false;
  assert.equal(await incidentes.abrirPendentesDoJob(1,fonte),null);
});

test('v134 repetida mantém configuração e permite manter o e-mail com WhatsApp pendente',()=>{
  const m=require('../backend/database/migrations').find(x=>x.version===134);
  const antigo=new (require('better-sqlite3'))(':memory:');
  try{
    antigo.exec('CREATE TABLE jade_pa_config(abertura_whatsapp INTEGER); INSERT INTO jade_pa_config VALUES (1)');
    m.run(antigo);m.run(antigo);
    assert.deepEqual(antigo.prepare('SELECT * FROM jade_pa_config').get(),{
      abertura_whatsapp:1,abertura_servico_padrao:null,abertura_servico_padrao_se:null});
  }finally{antigo.close();}
  db.prepare('DELETE FROM jade_pa_config').run();
  jadeRepo.salvarConfig(1,fonte,{aberturaModuloPadrao:{nome:'Fiscal',familia:'F'},aberturaModuloPadraoSe:{nome:'Workflow',familia:''}});
  db.prepare('UPDATE jade_pa_config SET abertura_whatsapp=1').run();
  jadeRepo.salvarConfig(1,fonte,{aberturaEmail:true});
  const c=jadeRepo.getConfig(1,fonte);
  assert.ok(c.aberturaEmail&&c.aberturaWhatsapp);
  assert.equal(c.aberturaServicoPadrao,null);
  assert.equal(c.aberturaServicoPadraoSe,null);
});

test('módulo padrão por produto: Protheus para e-mail e WhatsApp, SoftExpert só no WhatsApp', async t => {
  simular(t);
  db.prepare('DELETE FROM jade_pa_config').run();
  const cat = await (await fetch(url+'/catalogo-softexpert')).json();
  assert.deepEqual(cat.modulos,[{ nome:'Workflow', familia:'' }, { nome:'Documento', familia:'' }]);
  const protheus = { nome:'Compras', familia:'Materiais' }, se = { nome:'Workflow', familia:'' };
  const srvProtheus = { oid:'srv-p', nome:'Apoio nas Rotinas Padrões' }, srvSe = { oid:'srv-se', nome:'Erro Médio ou de Menor Impacto' };
  assert.throws(() => jadeRepo.salvarConfig(1,fonte,{ aberturaWhatsapp:true, aberturaModuloPadraoSe:se, aberturaServicoPadrao:srvProtheus, aberturaServicoPadraoSe:srvSe }),/módulo padrão do Protheus/);
  assert.throws(() => jadeRepo.salvarConfig(1,fonte,{ aberturaWhatsapp:true, aberturaModuloPadrao:protheus, aberturaServicoPadrao:srvProtheus, aberturaServicoPadraoSe:srvSe }),/módulo padrão do SoftExpert/);
  assert.throws(() => jadeRepo.salvarConfig(1,fonte,{ aberturaWhatsapp:true, aberturaModuloPadrao:protheus, aberturaModuloPadraoSe:se, aberturaServicoPadraoSe:srvSe }),/serviço padrão do Protheus/);
  assert.throws(() => jadeRepo.salvarConfig(1,fonte,{ aberturaWhatsapp:true, aberturaModuloPadrao:protheus, aberturaModuloPadraoSe:se, aberturaServicoPadrao:srvProtheus }),/serviço padrão do SoftExpert/);
  // E-mail é sempre Protheus: não exige os padrões do SoftExpert nem serviço padrão.
  jadeRepo.salvarConfig(1,fonte,{ aberturaEmail:true, aberturaModuloPadrao:protheus });
  jadeRepo.salvarConfig(1,fonte,{ aberturaWhatsapp:true, aberturaModuloPadraoSe:se, aberturaServicoPadrao:srvProtheus, aberturaServicoPadraoSe:srvSe });
  const c = jadeRepo.getConfig(1,fonte);
  assert.deepEqual([c.aberturaEmail, c.aberturaWhatsapp, c.aberturaModuloPadrao, c.aberturaModuloPadraoSe, c.aberturaServicoPadrao, c.aberturaServicoPadraoSe],[true, true, protheus, se, srvProtheus, srvSe]);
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
  assert.deepEqual(r.abertos.map(a => a.email),[940, 941]);
  assert.deepEqual(r.repeticoes,[{ email:942, chamado:'037999', anexado:true }, { email:943, chamado:'037999', anexado:false }]);
  assert.equal(criacoes(),2);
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

test('job em Simulação: não grava no SoftExpert, não simula de novo e, em Publicar, pega o simulado também', async t => {
  simular(t);
  db.prepare('DELETE FROM jade_pa_config').run();
  incidente(950);
  jadeRepo.salvarConfig(1,fonte,{ aberturaEmail:true, aberturaModuloPadrao:{ nome:'Compras', familia:'Materiais' } });
  incidente(951);
  let r = await incidentes.abrirPendentesDoJob(1,fonte);
  assert.equal(r.modo,'simulacao');
  assert.equal(r.simulados,2);
  assert.equal(estado.envios.length,0);
  const linha = await linhaEmail(951);
  assert.equal(linha.chamado,null);
  assert.match(linha.chamado_pendencia,/^Simulação: abriria o chamado \(Apoio nas Rotinas Padrões · Faturamento\)\.$/);
  r = await incidentes.abrirPendentesDoJob(1,fonte);
  assert.equal(r.avaliados,0, 'em Simulação, o já simulado não é simulado de novo');
  assert.equal(estado.envios.length,0);
  // "Pega tudo" (decisão de 23/12): em Publicar, o e-mail simulado antes também é aberto.
  jadeRepo.salvarConfig(1,fonte,{ modo:'publicar' });
  r = await incidentes.abrirPendentesDoJob(1,fonte);
  assert.equal(r.avaliados,2, 'em Publicar, o simulado entra no job');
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

test('IA-WHATSAPP: arquivo dinâmico alterado na retomada não trava em indeterminada nem em criada', async t => {
  simular(t);
  const origExec = agente.executarSelectNaFonte;
  t.mock.method(agente, 'executarSelectNaFonte', async (e, f, q) => {
    const rows = await origExec(e, f, q);
    if (/WFPROCATTACHMENT/.test(q.sql) && rows[0]) rows[0].TEXTO77 = 'IA-WHATSAPP';
    return rows;
  });
  const campos = abertura.montarCampos({
    canal:'IA-WHATSAPP', area:'53', coordenador:'03000000647', titulo:'Relato WhatsApp', descricao:'Relato',
    solicitante:{ cduser:'27', iduser:'00047', nome:'Ana', email:'ana@example.org', cargo:'Analista', telefone:'65999990000' },
    cliente:{ nome:'Cliente Teste', documento:'001' }, servico:{ oid:'oid-1', nome:'Erro', nivel:'1058', sla:'Médio', horas:16 },
    modulo:{ nome:'Faturamento', familia:'Comercial', papel:'COMERCIAL' }, data:'2026-12-17'
  });
  const arq1 = { nome:'JA-00000001.txt', conteudo:Buffer.from('versao 1') };
  const arq2 = { nome:'JA-00000001.txt', conteudo:Buffer.from('versao 2 atualizada') };

  // 1) Indeterminada sem chamado na origem: concilia e libera (recusada) mesmo com arquivo atualizado.
  estado.respostas.newWorkflowEditData = () => { throw Object.assign(new Error('timeout'),{ resultadoIndeterminado:true }); };
  let r = await abertura.abrir({ empresaId:1, fonteId:fonte, canal:'IA-WHATSAPP', chave:'JA-00000001', campos, arquivo:arq1 });
  assert.equal(r.estado,'indeterminada');
  envelhecer();
  delete estado.respostas.newWorkflowEditData;
  r = await abertura.retomar({ empresaId:1, fonteId:fonte, canal:'IA-WHATSAPP', chave:'JA-00000001', arquivo:arq2 });
  assert.equal(r.estado,'recusada');

  // 2) D-3: anexo recusado pelo SoftExpert não segura o chamado. Conclui na mesma chamada (o
  // cliente recebe o número) e o evento do anexo fica "pendente" com o motivo, nunca "dispensado".
  estado.respostas.newChildEntityRecord = { Status:'FAILURE', Code:'-9', Detail:'falhou' };
  r = await abertura.abrir({ empresaId:1, fonteId:fonte, canal:'IA-WHATSAPP', chave:'JA-00000002', campos, arquivo:arq1 });
  assert.equal(r.estado,'concluida');
  assert.equal(r.protocolo,'037999');
  const evAnexo = r.eventos.filter(e => e.etapa === 'anexo').at(-1);
  assert.equal(evAnexo.resultado,'pendente');
  assert.match(evAnexo.detalhe,/falhou/);
  delete estado.respostas.newChildEntityRecord;
  // Retomada de uma abertura concluída não reenvia nada.
  r = await abertura.retomar({ empresaId:1, fonteId:fonte, canal:'IA-WHATSAPP', chave:'JA-00000002', arquivo:arq2 });
  assert.equal(r.estado,'concluida');
});

// ── Fase 1 WhatsApp (23/12/2026): anexo do canal IA-WHATSAPP até o SoftExpert ──
// Regra própria do canal (D-1: imagens, PDF, .zip, Word, Excel, .txt, .log, .mp4 até 16 MB, nome
// normalizado). D-3: o anexo nunca segura o chamado e nunca lança erro depois do chamado criado.
function camposWhatsapp() {
  return abertura.montarCampos({
    canal:'IA-WHATSAPP', area:'53', coordenador:'03000000647', titulo:'Relato WhatsApp', descricao:'Relato',
    solicitante:{ cduser:'27', iduser:'00047', nome:'Ana', email:'ana@example.org', cargo:'Analista', telefone:'65999990000' },
    cliente:{ nome:'Cliente Teste', documento:'001' }, servico:{ oid:'oid-1', nome:'Erro', nivel:'1058', sla:'Médio', horas:16 },
    modulo:{ nome:'Faturamento', familia:'Comercial', papel:'COMERCIAL' }, data:'2026-12-17'
  });
}
function origemWhatsapp(t) {
  const origExec = agente.executarSelectNaFonte;
  t.mock.method(agente, 'executarSelectNaFonte', async (e, f, q) => {
    const rows = await origExec(e, f, q);
    if (/WFPROCATTACHMENT/.test(q.sql) && rows[0]) rows[0].TEXTO77 = 'IA-WHATSAPP';
    return rows;
  });
}
const nomeEnviado = () => (estado.envios.filter(x => x.operacao === 'newChildEntityRecord').at(-1)?.xml.match(/<urn:FileName>([^<]+)</) || [])[1];
const ultimoEventoAnexo = r => r.eventos.filter(e => e.etapa === 'anexo').at(-1);

test('WhatsApp: nomes reais do celular viram nomes aceitos e o anexo entra na grade do chamado', async t => {
  const casos = [
    [{ nome:'foto.JPG', mime:'image/jpeg' }, '037999_FOTO.JPG'],
    [{ nome:'relatório final.pdf', mime:'application/pdf' }, '037999_RELATORIO_FINAL.PDF'],
    [{ nome:'log.txt', mime:'text/plain' }, '037999_LOG.TXT'],
    [{ nome:'imagem', mime:'image/jpeg' }, '037999_IMAGEM.JPG'],
    [{ nome:'WhatsApp Video 2026-12-23.mp4', mime:'video/mp4' }, '037999_WHATSAPP_VIDEO_2026-12-23.MP4'],
    [{ nome:'planilha.xlsx', mime:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }, '037999_PLANILHA.XLSX'],
    [{ nome:'logs.zip', mime:'application/zip' }, '037999_LOGS.ZIP'],
  ];
  let n = 0;
  for (const [arq, esperado] of casos) {
    simular(t); origemWhatsapp(t);
    const r = await abertura.abrir({ empresaId:1, fonteId:fonte, canal:'IA-WHATSAPP', chave:'JA-W' + (++n), campos:camposWhatsapp(),
      arquivo:{ ...arq, conteudo:Buffer.from('conteudo ' + n) } });
    assert.equal(r.estado, 'concluida', arq.nome);
    assert.equal(nomeEnviado(), esperado, arq.nome);
    assert.equal(estado.anexos, 1, 'o anexo está no chamado: ' + arq.nome);
    assert.equal(ultimoEventoAnexo(r).resultado, 'anexado');
    const xml = estado.envios.find(x => x.operacao === 'newChildEntityRecord').xml;
    assert.match(xml, /relgridanexos/);
    assert.ok(xml.includes(Buffer.from('conteudo ' + n).toString('base64')), 'conteúdo do arquivo enviado');
  }
});

test('WhatsApp: tipo fora da lista ou acima de 16 MB segue dentro de um ZIP, com o arquivo original intacto', async t => {
  const crypto = require('node:crypto');
  for (const [arq, esperado] of [
    [{ nome:'programa.exe', mime:'application/octet-stream', conteudo:Buffer.from('MZ') }, 'PROGRAMA_EXE.ZIP'],
    [{ nome:'fonte.prw', mime:'application/octet-stream', conteudo:Buffer.from('User Function X()') }, 'FONTE_PRW.ZIP'],
    [{ nome:'sem extensao', mime:'application/octet-stream', conteudo:Buffer.from('abc') }, 'SEM_EXTENSAO.ZIP'],
    [{ nome:'error.log', mime:'text/plain', conteudo:Buffer.alloc(17 * 1024 * 1024, 0x41) }, 'ERROR_037999_LOG.ZIP'],
    [{ nome:'video.mp4', mime:'video/mp4', conteudo:crypto.randomBytes(30 * 1024 * 1024) }, 'VIDEO_MP4.ZIP']]) {
    simular(t); origemWhatsapp(t);
    const r = await abertura.abrir({ empresaId:1, fonteId:fonte, canal:'IA-WHATSAPP', chave:'JA-X' + arq.nome, campos:camposWhatsapp(), arquivo:arq });
    assert.equal(r.estado, 'concluida');
    const envios = estado.envios.filter(x => x.operacao === 'newChildEntityRecord');
    assert.equal(envios.length, 1, arq.nome);
    assert.equal(ultimoEventoAnexo(r).resultado, 'anexado');
    assert.ok(ultimoEventoAnexo(r).detalhe.endsWith(esperado), ultimoEventoAnexo(r).detalhe);
    const b64 = /<urn:FileContent>([^<]+)</.exec(envios[0].xml)[1];
    const zip = await require('jszip').loadAsync(Buffer.from(b64, 'base64'));
    assert.deepEqual(Object.keys(zip.files), [arq.nome]);
    assert.ok((await zip.file(arq.nome).async('nodebuffer')).equals(arq.conteudo), 'conteúdo idêntico');
  }
});

test('WhatsApp: SoftExpert sem resposta no anexo (tempo esgotado) não trava: conclui e o anexo fica pendente', async t => {
  simular(t); origemWhatsapp(t);
  estado.respostas.newChildEntityRecord = () => { throw Object.assign(new Error('timeout'), { resultadoIndeterminado:true }); };
  const r = await abertura.abrir({ empresaId:1, fonteId:fonte, canal:'IA-WHATSAPP', chave:'JA-T1', campos:camposWhatsapp(), arquivo:{ nome:'foto.png', mime:'image/png', conteudo:Buffer.from('png') } });
  assert.equal(r.estado, 'concluida');
  assert.equal(r.protocolo, '037999');
  assert.equal(ultimoEventoAnexo(r).resultado, 'pendente');
  assert.match(ultimoEventoAnexo(r).detalhe, /timeout/);
});

test('WhatsApp: arquivo indisponível (download falhou) fica "pendente", nunca "dispensado"; sem arquivo é "dispensado"', async t => {
  simular(t); origemWhatsapp(t);
  let r = await abertura.abrir({ empresaId:1, fonteId:fonte, canal:'IA-WHATSAPP', chave:'JA-D1', campos:camposWhatsapp(), arquivo:null, anexoPendente:'foto.JPG' });
  assert.equal(r.estado, 'concluida');
  assert.equal(ultimoEventoAnexo(r).resultado, 'pendente');
  assert.ok(!r.eventos.some(e => e.resultado === 'dispensado'));
  simular(t); origemWhatsapp(t);
  r = await abertura.abrir({ empresaId:1, fonteId:fonte, canal:'IA-WHATSAPP', chave:'JA-D2', campos:camposWhatsapp(), arquivo:null });
  assert.equal(r.estado, 'concluida');
  assert.equal(ultimoEventoAnexo(r).resultado, 'dispensado');
});

test('WhatsApp: anexarExtra devolve o resultado (ok, recusa, definitivo) e nunca lança pelo arquivo', async t => {
  simular(t);
  let x = await abertura.anexarExtra({ empresaId:1, fonteId:fonte, protocolo:'037999', arquivo:{ nome:'relatório final.pdf', mime:'application/pdf', conteudo:Buffer.from('pdf') } });
  assert.equal(x.ok, true);
  assert.equal(x.nome, '037999_RELATORIO_FINAL.PDF');
  estado.respostas.newChildEntityRecord = { Status:'FAILURE', Code:'-3', Detail:'sem permissão' };
  x = await abertura.anexarExtra({ empresaId:1, fonteId:fonte, protocolo:'037999', arquivo:{ nome:'foto.jpg', mime:'image/jpeg', conteudo:Buffer.from('jpg') } });
  assert.equal(x.ok, false);
  assert.ok(!x.definitivo);
  assert.match(x.motivo, /sem permissão/);
  x = await abertura.anexarExtra({ empresaId:1, fonteId:fonte, protocolo:'037999', arquivo:{ nome:'virus.exe', mime:'application/x-msdownload', conteudo:Buffer.from('MZ') } });
  assert.equal(x.ok, false);
  assert.ok(!x.definitivo, 'tipo nunca é recusa definitiva: só a resposta do SoftExpert conta');
  assert.match(x.motivo, /sem permissão/);
  x = await abertura.anexarExtra({ empresaId:1, fonteId:fonte, protocolo:'037999', arquivo:null });
  assert.equal(x.definitivo, true);
  x = await abertura.anexarExtra({ empresaId:1, fonteId:fonte, protocolo:'', arquivo:{ nome:'a.png', conteudo:Buffer.from('x') } });
  assert.equal(x.ok, false);
});

test('Error.log (IA-EMAIL): regra antiga intacta — só .LOG/.TXT até 5 MB e o anexo continua obrigatório', () => {
  const b = Buffer.from('x');
  for (const nome of ['037999_FOTO.JPG', '037999_RELATORIO.PDF', '037999_VIDEO.MP4']) {
    assert.throws(() => soap.montarAnexoGradeAbertura({ workflowId:'037999', nome, conteudo:b, data:'2026-12-23' }), /Anexo da abertura inválido/, nome);
    assert.ok(soap.montarAnexoGradeAbertura({ workflowId:'037999', nome, conteudo:b, data:'2026-12-23', regra:'whatsapp' }));
  }
  assert.ok(soap.montarAnexoGradeAbertura({ workflowId:'037999', nome:'ERROR_037999_CLIENTE.LOG', conteudo:b, data:'2026-12-23' }));
  assert.throws(() => soap.montarAnexoGradeAbertura({ workflowId:'037999', nome:'ERROR.LOG', conteudo:Buffer.alloc(5 * 1024 * 1024 + 1), data:'2026-12-23' }));
  assert.ok(soap.montarAnexoGradeAbertura({ workflowId:'037999', nome:'A.MP4', conteudo:Buffer.alloc(5 * 1024 * 1024 + 1), data:'2026-12-23', regra:'whatsapp' }));
  assert.throws(() => soap.montarAnexoGradeAbertura({ workflowId:'037999', nome:'relatório final.pdf', conteudo:b, data:'2026-12-23', regra:'whatsapp' }), /inválido/, 'nome sem normalizar é recusado');
  assert.deepEqual(abertura.divergenciasConclusao({ protocolo:'037999', canal:'IA-EMAIL', cduser:'27' },
    { existe:true, protocolo:'037999', idprocess:'037999', canal:'IA-EMAIL', cduser:'27', idslapa:'PA', aberto:true, anexos:0 }), ['anexo']);
});

test('Error.log (IA-EMAIL): anexo recusado continua parando a abertura em "criada" (sem mudança)', async t => {
  simular(t);
  incidente(901);
  estado.respostas.newChildEntityRecord = { Status:'FAILURE', Code:'-9', Detail:'falhou' };
  const p = await (await previa(901)).json();
  const resp = await confirmar(901, { confirmar:true, assinatura:p.assinatura, servico:'oid-1', modulo:'Faturamento', familia:'Comercial' });
  const corpo = await resp.json();
  const linha = db.prepare("SELECT estado FROM softexpert_aberturas WHERE canal='IA-EMAIL' ORDER BY id DESC").get();
  assert.equal(linha?.estado, 'criada', JSON.stringify(corpo).slice(0, 200));
});

// ---------------------------------------------------------------------------
// Aviso à equipe por WhatsApp dos chamados abertos pelo job do Radar (19/12/2026, J2A Consultoria)
// ---------------------------------------------------------------------------
const avisoRadar = require('../backend/services/radar-aviso-service');
const avisoDoEmail = id => db.prepare('SELECT chamado_aviso tipo, chamado_aviso_em em, chamado_aviso_dados dados FROM radar_log_emails WHERE id=?').get(id);

test('aviso do Radar: desligado não marca; ligado avisa aberto e repetição (1 por dia), sem repetir e tentando de novo na falha', async t => {
  simular(t);
  db.prepare('DELETE FROM jade_pa_config').run();
  incidente(980);
  jadeRepo.salvarConfig(1,fonte,{ modo:'publicar', aberturaEmail:true, aberturaModuloPadrao:{ nome:'Compras', familia:'Materiais' } });
  assert.equal(jadeRepo.getConfig(1,fonte).avisoRadar,false,'nasce desligado');
  incidente(981);
  await incidentes.abrirPendentesDoJob(1,fonte);
  assert.equal(avisoDoEmail(981).tipo,null,'desligado: nada marcado');
  assert.deepEqual(await avisoRadar.avisarPendentes(1,fonte),{ enviados:0, agrupados:0, aguardando:0, erros:0, mensagens:[] });

  jadeRepo.salvarConfig(1,fonte,{ avisoRadar:true, gruposAvisoRadar:['g-equipe'] });
  incidente(982,{ assinatura:'erro-aviso' });
  incidente(983,{ assinatura:'erro-aviso' });
  incidente(984,{ assinatura:'erro-aviso' });
  const r = await incidentes.abrirPendentesDoJob(1,fonte);
  assert.deepEqual(r.abertos.map(a => a.email),[982]);
  assert.deepEqual(r.repeticoes.map(a => a.email),[983, 984]);
  assert.deepEqual([avisoDoEmail(982).tipo, avisoDoEmail(983).tipo, avisoDoEmail(984).tipo],['aberto','repeticao','repeticao']);

  const enviados = [];
  let falhar = true;
  const enviar = async (texto, chave) => { if (falhar) throw new Error('IA Command fora'); enviados.push({ texto, chave }); return { total:2, enviados:2 }; };
  let a = await avisoRadar.avisarPendentes(1,fonte,{ enviar });
  assert.equal(a.erros,1,'falha: fica para o próximo ciclo');
  assert.equal(avisoDoEmail(982).em,null);
  falhar = false;
  a = await avisoRadar.avisarPendentes(1,fonte,{ enviar });
  assert.deepEqual([a.enviados, a.agrupados],[2, 1],'aberto + 1 repetição; a 2ª repetição do dia é agrupada');
  assert.match(enviados[0].texto,/^🚨 \*Chamado aberto automaticamente pelo Radar\*\n\*Chamado:\* 037999\n\*Cliente:\* Cliente Teste\n\*Erro:\* /);
  assert.match(enviados[0].texto,/\*Classificação:\* Apoio nas Rotinas Padrões · Faturamento/);
  assert.match(enviados[0].texto,/N1, confira a classificação/);
  assert.match(enviados[1].texto,/^🔁 \*Erro repetido no Radar\*\n\*Chamado em andamento:\* 037999/);
  assert.equal(avisoDoEmail(984).tipo,'agrupado');
  assert.deepEqual(enviados.map(e => e.chave),['jaade-radar-1-982-aberto','jaade-radar-1-983-repeticao']);
  // Nada de novo: nenhuma mensagem repetida.
  a = await avisoRadar.avisarPendentes(1,fonte,{ enviar });
  assert.equal(a.enviados,0);
  assert.equal(enviados.length,2);

  // E-mail que fica sem chamado (módulo padrão inativo): aviso de pendência, uma vez só.
  jadeRepo.salvarConfig(1,fonte,{ aberturaModuloPadrao:{ nome:'Inexistente', familia:'X' } });
  incidente(985,{ pilha:[{ funcao:'U_XPTO', fonte:'XPTO.PRW', linha:3 }] });
  await incidentes.abrirPendentesDoJob(1,fonte);
  assert.equal(avisoDoEmail(985).tipo,'pendencia');
  a = await avisoRadar.avisarPendentes(1,fonte,{ enviar });
  assert.equal(a.enviados,1);
  assert.match(enviados.at(-1).texto,/^⚠️ \*E-mail do Radar sem chamado\*[\s\S]*\*Motivo:\* O módulo padrão do job \(Inexistente\)/);
  // Ligado sem destino: não envia e diz por quê.
  jadeRepo.salvarConfig(1,fonte,{ gruposAvisoRadar:[] });
  a = await avisoRadar.avisarPendentes(1,fonte,{ enviar });
  assert.match(a.mensagens[0],/sem grupos escolhidos/);
});

test('aviso do Radar em Simulação: mensagem marcada como simulação, nada gravado no SoftExpert', async t => {
  simular(t);
  db.prepare('DELETE FROM jade_pa_config').run();
  incidente(990);
  jadeRepo.salvarConfig(1,fonte,{ aberturaEmail:true, aberturaModuloPadrao:{ nome:'Compras', familia:'Materiais' }, avisoRadar:true, gruposAvisoRadar:['g-equipe'] });
  incidente(991);
  await incidentes.abrirPendentesDoJob(1,fonte);
  const enviados = [];
  await avisoRadar.avisarPendentes(1,fonte,{ enviar: async texto => { enviados.push(texto); return { total:1, enviados:1 }; } });
  // 23/12: sem corte por data de ligar — o e-mail anterior (990) também entra na varredura.
  assert.equal(enviados.length,2);
  for (const e of enviados) assert.match(e,/^🧪 \*SIMULAÇÃO · Radar\*[\s\S]*O job abriria o chamado \(Apoio nas Rotinas Padrões · Faturamento\)\.[\s\S]*nada foi gravado no SoftExpert/);
  assert.equal(estado.envios.length,0);
});

test('botão "Abrir chamado" do e-mail independe do job: abre com a abertura automática desligada e a Jaade em Simulação', async t => {
  simular(t);
  db.prepare('DELETE FROM jade_pa_config').run();
  jadeRepo.salvarConfig(1,fonte,{ modo:'simulacao', aberturaEmail:false });
  incidente(995);
  assert.equal(await incidentes.abrirPendentesDoJob(1,fonte),null,'job desligado');
  const p = await (await previaEmail(995)).json();
  assert.deepEqual(p.bloqueios,[]);
  assert.equal((await abrirEmail(995,{ confirmar:true, assinatura:p.assinatura })).status,200);
  assert.equal((await linhaEmail(995)).chamado,'037999');
  // Sem a chave da empresa: o botão continua abrindo; o job, mesmo com a abertura por e-mail ligada, não.
  estado.ligado = false;
  incidente(996);
  const q = await (await previaEmail(996)).json();
  assert.ok(!q.bloqueios.some(b => /Abertura desligada/.test(b)));
  jadeRepo.salvarConfig(1,fonte,{ modo:'simulacao', aberturaEmail:true, aberturaModuloPadrao:{ nome:'Compras', familia:'Materiais' } });
  assert.equal(await incidentes.abrirPendentesDoJob(1,fonte),null,'job exige a chave da empresa');
  assert.equal((await abrirEmail(996,{ confirmar:true, assinatura:q.assinatura })).status,200);
  assert.ok((await linhaEmail(996)).chamado,'botão abriu sem a chave');
  await assert.rejects(abertura.abrir({ empresaId:1, fonteId:fonte, canal:'IA-EMAIL', chave:'x', itens:[], campos:{}, arquivo:{ nome:'a.txt', conteudo:Buffer.from('a') } }), /desligada/, 'sem manual o motor segue exigindo a chave');
});

test('e-mails por ciclo: padrão 20, configurável de 1 a 1000 e respeitado pelo job (23/12)', async t => {
  simular(t);
  db.prepare('DELETE FROM jade_pa_config').run();
  assert.equal(jadeRepo.getConfig(1,fonte).aberturaEmailPorCiclo,20,'padrão sem configuração');
  jadeRepo.salvarConfig(1,fonte,{ modo:'simulacao', aberturaEmail:true, aberturaModuloPadrao:{ nome:'Compras', familia:'Materiais' } });
  assert.equal(jadeRepo.getConfig(1,fonte).aberturaEmailPorCiclo,20,'padrão gravado');
  for (const ruim of [0,1001,2.5,'x']) {
    assert.throws(() => jadeRepo.salvarConfig(1,fonte,{ aberturaEmailPorCiclo:ruim }), e => e.status === 400 && /E-mails por ciclo/.test(e.message));
  }
  jadeRepo.salvarConfig(1,fonte,{ aberturaEmailPorCiclo:2 });
  assert.equal(jadeRepo.getConfig(1,fonte).aberturaEmailPorCiclo,2);
  jadeRepo.salvarConfig(1,fonte,{ modo:'simulacao' });
  assert.equal(jadeRepo.getConfig(1,fonte).aberturaEmailPorCiclo,2,'salvar outro campo mantém o valor');
  db.prepare('UPDATE radar_log_emails SET chamado_tentativa_em=? WHERE chamado_softexpert IS NULL').run(new Date().toISOString());
  for (const id of [1001,1002,1003]) incidente(id,{ assinatura:'ciclo-'+id });
  const r = await incidentes.abrirPendentesDoJob(1,fonte);
  assert.equal(r.avaliados,2,'job avalia só a quantidade configurada');
  // Prazo do ciclo: com o relógio além do prazo, para antes do próximo e-mail e deixa o resto.
  jadeRepo.salvarConfig(1,fonte,{ aberturaEmailPorCiclo:1000 });
  db.prepare('UPDATE radar_log_emails SET chamado_tentativa_em=NULL, chamado_pendencia=NULL WHERE id IN (1001,1002,1003)').run();
  let agora = 0;
  const r2 = await incidentes.abrirPendentesDoJob(1,fonte,{ prazoMs:1000, relogio:() => { const v = agora; agora += 600; return v; } });
  assert.equal(r2.paradoPorTempo,true);
  assert.equal(r2.avaliados,1,'parou ao passar do prazo');
});

test('sem espera (23/12): e-mail tentado agora entra de novo na execução seguinte; a vez é dos nunca tentados primeiro', async t => {
  simular(t);
  db.prepare('DELETE FROM jade_pa_config').run();
  jadeRepo.salvarConfig(1,fonte,{ modo:'simulacao', aberturaEmail:true, aberturaModuloPadrao:{ nome:'Compras', familia:'Materiais' }, aberturaEmailPorCiclo:1 });
  // Pendentes de outros testes já simulados: fora da Simulação (não simula de novo).
  db.prepare("UPDATE radar_log_emails SET chamado_pendencia='Simulação: antigo' WHERE chamado_softexpert IS NULL").run();
  incidente(1201,{ assinatura:'esp-1201' });
  incidente(1202,{ assinatura:'esp-1202' });
  // 1201 acabou de ser tentado pelo job e ficou com bloqueio (antes: só voltaria depois de 6 h).
  db.prepare("UPDATE radar_log_emails SET chamado_tentativa_em=?, chamado_pendencia='Bloqueio anterior.' WHERE id=1201").run(new Date().toISOString());
  let r = await incidentes.abrirPendentesDoJob(1,fonte);
  assert.equal(r.avaliados,1);
  assert.match((await linhaEmail(1202)).chamado_pendencia,/^Simulação:/,'o nunca tentado tem a vez');
  assert.equal((await linhaEmail(1201)).chamado_pendencia,'Bloqueio anterior.');
  r = await incidentes.abrirPendentesDoJob(1,fonte);
  assert.equal(r.avaliados,1);
  assert.match((await linhaEmail(1201)).chamado_pendencia,/^Simulação:/,'tentado há segundos entra de novo: sem espera');
});

test('e-mail com criação sem confirmação e sem chamado na origem: a reconciliação libera na hora e o job seguinte abre (23/12)', async t => {
  simular(t);
  db.prepare('DELETE FROM jade_pa_config').run();
  jadeRepo.salvarConfig(1,fonte,{ modo:'publicar', aberturaEmail:true, aberturaModuloPadrao:{ nome:'Compras', familia:'Materiais' } });
  incidente(1301,{ assinatura:'indet-1301' });
  estado.respostas.newWorkflowEditData = () => { throw Object.assign(new Error('timeout'),{ resultadoIndeterminado:true }); };
  await incidentes.abrirPendentesDoJob(1,fonte);
  const ab = () => db.prepare("SELECT estado FROM softexpert_aberturas WHERE canal='IA-EMAIL' AND chave='email:1301'").get();
  assert.equal(ab().estado,'indeterminada');
  // Sem a liberação, a prévia do job barraria o e-mail para sempre (abertura sem número).
  const rec = await abertura.reconciliarPendentes(1,fonte,'IA-EMAIL');
  assert.equal(rec.liberadas,1,'não achou na origem: libera sem esperar');
  assert.equal(ab().estado,'recusada');
  delete estado.respostas.newWorkflowEditData;
  const r = await incidentes.abrirPendentesDoJob(1,fonte);
  assert.deepEqual(r.abertos.map(a => a.email),[1301],'o job seguinte abre o e-mail');
  assert.equal(ab().estado,'concluida');
});

test('arquivo acima de 5 MB vai como está; recusa do SoftExpert no anexo não trava o chamado nem o ciclo (23/12)', async t => {
  simular(t);
  db.prepare('DELETE FROM jade_pa_config').run();
  jadeRepo.salvarConfig(1,fonte,{ modo:'publicar', aberturaEmail:true, aberturaModuloPadrao:{ nome:'Compras', familia:'Materiais' }, aberturaEmailSimultaneos:1 });
  const grande = LOG + '\n' + 'x'.repeat(6 * 1024 * 1024);
  incidente(1401,{ conteudo:grande, assinatura:'grande-1401' });
  incidente(1402,{ assinatura:'normal-1402' });
  const p = await (await previaEmail(1401)).json();
  assert.ok(!p.bloqueios.some(b => /5 MB/.test(b)),'tamanho não bloqueia');
  const recusa = { Status:'FAILURE', Code:'-1', Detail:'Arquivo excede o limite.' };
  estado.respostas.newChildEntityRecord = recusa;
  estado.respostas.newAttachment = recusa;
  const r = await incidentes.abrirPendentesDoJob(1,fonte);
  assert.equal(r.avaliados,2,'o segundo e-mail também é processado');
  assert.equal((await linhaEmail(1401)).chamado,'037999','o chamado abre e o número fica no e-mail');
});

test('job em paralelo (23/12): problemas diferentes ao mesmo tempo; mesmo problema em fila vira repetição, nunca chamado duplicado', async t => {
  simular(t);
  db.prepare('DELETE FROM jade_pa_config').run();
  db.prepare('UPDATE radar_log_emails SET chamado_tentativa_em=? WHERE chamado_softexpert IS NULL').run(new Date().toISOString());
  jadeRepo.salvarConfig(1,fonte,{ modo:'publicar', aberturaEmail:true, aberturaModuloPadrao:{ nome:'Compras', familia:'Materiais' } });
  assert.equal(jadeRepo.getConfig(1,fonte).aberturaEmailSimultaneos,3,'padrão 3');
  for (const ruim of [0,11,1.5]) assert.throws(() => jadeRepo.salvarConfig(1,fonte,{ aberturaEmailSimultaneos:ruim }), e => e.status === 400 && /ao mesmo tempo/.test(e.message));
  const antes = criacoes();
  incidente(1101,{ assinatura:'par-a' });
  incidente(1102,{ assinatura:'par-b' });
  incidente(1103,{ assinatura:'par-a' });
  incidente(1104,{ assinatura:'par-c' });
  const r = await incidentes.abrirPendentesDoJob(1,fonte);
  assert.equal(r.simultaneos,3);
  assert.deepEqual(r.abertos.map(a => a.email),[1101,1102,1104],'um chamado por problema');
  assert.deepEqual(r.repeticoes.map(x => x.email),[1103],'mesmo problema liga ao chamado do primeiro');
  assert.equal(criacoes() - antes,3,'nenhum chamado duplicado');
  // Com 1 simultâneo, o comportamento de sempre (ordem de chegada).
  jadeRepo.salvarConfig(1,fonte,{ aberturaEmailSimultaneos:1 });
  incidente(1105,{ assinatura:'par-d' });
  const r1 = await incidentes.abrirPendentesDoJob(1,fonte);
  assert.equal(r1.simultaneos,1);
  assert.deepEqual(r1.abertos.map(a => a.email),[1105]);
});

test('e-mail imediato respeita o lote e deixa as tentativas anteriores para a contingência', async t => {
  simular(t);
  jadeRepo.salvarConfig(1,fonte,{ modo:'publicar', aberturaEmail:true, aberturaModuloPadrao:{nome:'Compras',familia:'Materiais'}, aberturaEmailPorCiclo:1 });
  const eventos=t.mock.method(require('../backend/services/jaade-abertura-imediata'),'solicitar',()=>{});
  for(const id of [3011,3012,3013]) incidente(id,{remetente:'sem-vinculo@example.org'});
  db.prepare("UPDATE radar_log_emails SET chamado_tentativa_em='2026-01-01',chamado_pendencia='anterior' WHERE id=3011").run();
  for(const esperado of [1,1,0]){
    const r=await incidentes.abrirPendentesDoJob(1,fonte,{imediato:true});
    assert.equal(r.avaliados,esperado);
  }
  assert.equal(eventos.mock.calls.length,1);
  assert.deepEqual(eventos.mock.calls[0].arguments,[1,fonte,'IA-EMAIL']);
  assert.equal((await linhaEmail(3011)).chamado_pendencia,'anterior');
  await incidentes.abrirPendentesDoJob(1,fonte);
  assert.notEqual((await linhaEmail(3011)).chamado_pendencia,'anterior');
});
