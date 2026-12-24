'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const banco = require('../backend/database');
const fontes = require('../backend/repositories/agente-local-repository');
const nodemailer = require('nodemailer');
const { configuracao } = require('../backend/services/radar-log-service');
const contas = require('../backend/services/radar-email-service');
let servidor, url, fonte, outra, db;

before(async () => {
  process.env.SVC_DATA_CRYPTO_KEY = require('node:crypto').randomBytes(32).toString('hex');
  db = banco.inicializarDB(':memory:');
  const dados = { connectionKey:'se', nome:'SE', sistemaOrigem:'softexpert', adapter:'softexpert-sqlserver', ativo:true };
  fonte = fontes.criarFonte(1, dados).id;
  outra = fontes.criarFonte(2, dados).id;
  const app = express();
  app.use(express.json());
  app.use((req,res,next) => {
    req.session = { role: req.headers.role || 'admin', user_id: 42 };
    req.svcEmpresaId = Number(req.headers.empresa || 1);
    next();
  });
  require('../backend/routes/radar-email-routes')(app);
  await new Promise(resolve => { servidor = app.listen(0,'127.0.0.1',resolve); });
  url = 'http://127.0.0.1:' + servidor.address().port + '/api/ia-service/base-historica/radar-email';
});
after(() => { servidor?.close(); banco.fecharDB(); });

test('50 mensagens geram um incidente e uma análise, com separação de cliente, ambiente, build e janela', async t=>{
  const incidente = require('../backend/services/radar-incidentes-service');
  const ia = require('../backend/services/radar-diagnostico-service');
  const clientes = require('../backend/services/radar-clientes-service');
  const motor = require('../backend/services/analise-log-service');
  const analisar = t.mock.method(motor,'analisarOcorrencia',async()=>({solucoes:'Conferir serviço'}));
  db.exec('SAVEPOINT teste_incidente');
  try {
    db.prepare("INSERT INTO radar_log_caixas VALUES ('inc',1,?,'1',100,'agora')").run(fonte);
    const adicionar = (n,data,remetente='a@example.org',ambiente='prod',build='24')=>{
      db.prepare(`INSERT INTO radar_log_emails(id,empresa_id,fonte_id,caixa,validade,uid,remetente,recebido_em,processado_em,situacao)
        VALUES (?,1,?,'inc','1',?,?,?,?,'identificacao_pendente')`).run(n,fonte,n,remetente,data,data);
      db.prepare("INSERT INTO radar_log_anexos VALUES (?,?,'1','error.log','hash',?)").run(n,n,Buffer.from('teste'));
      db.prepare(`INSERT INTO radar_log_ocorrencias(id,anexo_id,linha,ocorrido_em_local,ambiente,mensagem,assinatura,pilha_json,metadados_json)
        VALUES (?,?,1,?,?,'Falha','assinatura','[]',?)`).run(n,n,data,ambiente,JSON.stringify({build}));
    };
    for (let n=1;n<=50;n++) adicionar(n,'2026-12-16 10:00:'+String(n).padStart(2,'0'));
    assert.equal(incidente.consultar(1,fonte,1).quantidade,1);
    assert.equal(incidente.consultar(1,fonte,1).vinculo,null);
    const vincular = db.prepare("INSERT INTO radar_log_clientes(empresa_id,fonte_id,remetente,cddepartment,cliente,documento,cduser,iduser,solicitante,email,ativo) VALUES (1,?,?,?,'Cliente','1','2','3','Teste','teste@example.org',1)");
    vincular.run(fonte,'a@example.org','44');
    vincular.run(fonte,'b@example.org','45');
    const acompanhamento=clientes.acompanhamento(1,fonte);
    assert.deepEqual(acompanhamento.map(c=>c.recebidos),[50,0]);
    assert.equal(acompanhamento[0].ultimo,'2026-12-16 10:00:50');
    db.exec('SAVEPOINT contagem_dominio');
    try {
      vincular.run(fonte,'@example.org','44');
      db.prepare("DELETE FROM radar_log_clientes WHERE remetente='b@example.org'").run();
      adicionar(80,'2026-12-16 10:02:00','manual@example.org');
      assert.deepEqual(clientes.acompanhamento(1,fonte).map(c=>[c.remetente,c.recebidos]),[['@example.org',1],['a@example.org',50]]);
    } finally { db.exec('ROLLBACK TO contagem_dominio; RELEASE contagem_dominio'); }
    adicionar(51,'2026-12-16 10:00:51','b@example.org');
    adicionar(52,'2026-12-16 10:00:52',undefined,'homol');
    adicionar(53,'2026-12-16 10:00:53',undefined,'prod','25');
    adicionar(54,'2026-12-17 10:00:50');
    const grupo = incidente.consultar(1,fonte,50);
    const previa = await (await fetch(url+'/'+fonte+'/ocorrencias/50/incidente')).json();
    assert.deepEqual(previa.vinculo,{identificacao:'E-mail exato',cddepartment:'44',solicitante:'Teste',cduser:'2',iduser:'3',documento:'1',email:'teste@example.org'});
    assert.equal(previa.analisadas,undefined);
    assert.equal((await fetch(url+'/'+outra+'/ocorrencias/50/incidente',{headers:{empresa:'2'}})).status,400);
    assert.equal(analisar.mock.callCount(),0);
    db.exec('SAVEPOINT ambientes_distintos');
    try {
      db.prepare("UPDATE radar_log_clientes SET ambiente='prod' WHERE remetente='a@example.org'").run();
      db.prepare("UPDATE radar_log_clientes SET ambiente='homol',remetente='a@example.org',cduser='009' WHERE remetente='b@example.org'").run();
      db.prepare('UPDATE radar_log_ocorrencias SET anexo_id=50,linha=2 WHERE id=52').run();
      const mensagens = await (await fetch(url+'/'+fonte+'/emails')).json();
      assert.equal(mensagens.find(m=>m.id===50).cliente,undefined);
      assert.equal(incidente.consultar(1,fonte,50).vinculo.cddepartment,'44');
      assert.equal(incidente.consultar(1,fonte,52).vinculo.cddepartment,'45');
      assert.equal(incidente.consultar(1,fonte,52).vinculo.cduser,'009');
    } finally { db.exec('ROLLBACK TO ambientes_distintos; RELEASE ambientes_distintos'); }
    assert.equal(grupo.quantidade,50);
    assert.equal(grupo.emails,50);
    assert.equal(grupo.primeira,'2026-12-16 10:00:01');
    assert.equal(grupo.ultima,'2026-12-16 10:00:50');
    for (const n of [51,52,53,54]) assert.equal(incidente.consultar(1,fonte,n).quantidade,1);
    assert.throws(()=>incidente.consultar(2,outra,1),/indisponível/);
    assert.equal(ia.consultar(1,fonte,1,true).estado,'analisando');
    assert.equal(ia.consultar(1,fonte,50,true).estado,'analisando');
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(ia.consultar(1,fonte,50,true).reutilizadoDe,1);
    assert.equal(analisar.mock.callCount(),1);
    assert.equal(ia.consultar(1,fonte,51).estado,'pendente');
  } finally { db.exec('ROLLBACK TO teste_incidente; RELEASE teste_incidente'); }
});

test('abertura usa a matrícula do solicitante nos dois campos e revalida o vínculo depois da consulta', async t=>{
  const agente = require('../backend/services/agente-local-service');
  const pessoa = {CDUSER:27,IDUSER:'00047',NMUSER:'Ana',DSUSEREMAIL:'ana@example.org',
    CDDEPARTMENT:50,IDDEPARTMENT:'001',NMDEPARTMENT:'Cliente',NMPOSITION:'Analista',
    AREA:53,AREANOME:'SETOR PRIVADO',IDPOSITION:'CLIENTEUSER'};
  let retorno = [pessoa], alterar = false;
  const consulta = t.mock.method(agente,'executarSelectNaFonte',async(e,f,{sql,params})=>{
    assert.equal(e,1);
    assert.equal(f,fonte);
    assert.equal(params.termo,'27');
    assert.match(sql,/LEFT JOIN ADPOSITION cargo ON cargo\.CDPOSITION=p\.CDPOSITION/);
    assert.match(sql,/d\.FGDEPTENABLED=1/);
    assert.match(sql,/LEFT JOIN ADDEPARTMENT superior ON superior.CDDEPARTMENT=d.CDDEPTOWNER/);
    assert.match(sql,/FGDEFAULTDEPTPOS=1/);
    assert.match(sql,/FGUSERENABLED=1/);
    if (alterar) db.prepare("UPDATE radar_log_clientes SET ativo=0 WHERE fonte_id=? AND cduser='27'").run(fonte);
    return retorno;
  });
  db.exec('SAVEPOINT abertura');
  try {
    db.prepare("INSERT INTO radar_log_caixas VALUES ('ab',1,?,'1',1,'agora')").run(fonte);
    db.prepare(`INSERT INTO radar_log_emails (id,empresa_id,fonte_id,caixa,validade,uid,remetente,processado_em,situacao)
      VALUES (910,1,?,'ab','1',1,'erp@example.org','agora','identificacao_pendente')`).run(fonte);
    db.prepare("INSERT INTO radar_log_anexos VALUES (910,910,'1','error.log','hash',?)").run(Buffer.from('teste'));
    db.exec(`INSERT INTO radar_log_ocorrencias (id,anexo_id,linha,ambiente,mensagem,assinatura,pilha_json,metadados_json)
      VALUES (910,910,1,'prod','falha','ab','[]','{"usuarioThread":"outro"}')`);
    const endpoint = url+'/'+fonte+'/ocorrencias/910/abertura';
    assert.equal((await fetch(endpoint)).status,400);
    db.prepare(`INSERT INTO radar_log_clientes(empresa_id,fonte_id,remetente,cddepartment,cliente,documento,cduser,iduser,solicitante,email,ativo)
      VALUES (1,?,'erp@example.org','50','Cliente','001','27','00047','Ana','ana@example.org',1)`).run(fonte);
    assert.equal((await fetch(endpoint,{headers:{role:'usuario'}})).status,403);
    assert.equal((await fetch(endpoint,{headers:{empresa:'2'}})).status,404);
    assert.equal(consulta.mock.callCount(),0);
    const obter = async()=> (await fetch(endpoint)).json();
    const previa = await obter();
    assert.equal(previa.area,'53');
    assert.equal(previa.areaNome,'SETOR PRIVADO');
    assert.equal(previa.funcao,'CLIENTEUSER');
    assert.deepEqual(previa.abertura,{MATRILOGADO:'00047',CDUSAT:'00047',CODIGOUSUARIO:'Ana - Cliente',FUNC:'Analista',
      TEXTO77:'IA-EMAIL',IDSLAPA:'PA'});
    retorno = [{...pessoa,AREA:'52',AREANOME:'SISTEMA S',IDPOSITION:'CLIENTEADM'}];
    assert.equal((await obter()).area,'52');
    retorno = [{...pessoa,NMPOSITION:null}];
    assert.equal((await obter()).abertura.FUNC,null);
    for (const lista of [[],[pessoa,pessoa],[{...pessoa,IDUSER:'47'}],[{...pessoa,CDDEPARTMENT:51}]]) {
      retorno = lista;
      assert.equal((await fetch(endpoint)).status,400);
    }
    for (const areaFallback of [2, null]) {
      retorno = [{...pessoa, AREA: areaFallback}];
      assert.equal((await obter()).area, '53');
    }
    retorno = [pessoa];
    alterar = true;
    assert.match((await obter()).error,/vínculo mudou/);
  } finally { db.exec('ROLLBACK TO abertura; RELEASE abertura'); }
});

test('catálogo da prévia usa apenas a fonte autorizada e não estima prazo com unidade desconhecida', async t=>{
  const agente = require('../backend/services/agente-local-service');
  const consulta = t.mock.method(agente,'executarSelectNaFonte',async(e,f,{sql})=>{
    assert.equal(e,1);
    assert.equal(f,fonte);
    assert.match(sql,/^SELECT TOP 501/);
    assert.match(sql,/FGENABLED=1 AND .*PRODUTO='Protheus'/);
    if (sql.includes('DYNSERVICOS')) return [
      {OIDSERVICO:'001',SERVICOS:'Suporte',CDLEVEL:4,IDSLA:'Médio',MINUTOS:960,UNIDADE:1},
      {OIDSERVICO:'002',SERVICOS:'Outro',MINUTOS:60,UNIDADE:9}
    ];
    assert.match(sql,/DYNITSM01/);
    return [{MD:'Compras',FAMILIA:'Materiais',PAPELFUNCIONAL:'MATERIAIS'}];
  });
  const endpoint=url+'/'+fonte+'/catalogo-protheus';
  assert.equal((await fetch(endpoint,{headers:{role:'usuario'}})).status,403);
  assert.equal((await fetch(endpoint,{headers:{empresa:'2'}})).status,404);
  assert.equal(consulta.mock.callCount(),0);
  const r=await (await fetch(endpoint)).json();
  assert.deepEqual(r.servicos[0],{oid:'001',nome:'Suporte',nivel:'4',sla:'Médio',horas:16});
  assert.equal(r.servicos[1].horas,null);
  assert.deepEqual(r.modulos,[{nome:'Compras',familia:'Materiais',papel:'MATERIAIS'}]);
  assert.equal(consulta.mock.callCount(),2);
});

test('vínculos da fonte validam CDUSER e empresa, evitam ambiguidade e não confundem e-mails', async t=>{
  const agente = require('../backend/services/agente-local-service');
  const clientes = require('../backend/services/radar-clientes-service');
  t.mock.method(agente,'executarSelectNaFonte',async(e,f,{sql,params})=>{
    assert.equal(e,1);
    assert.equal(f,fonte);
    assert.ok(sql.includes('@termo'));
    return params.termo==='999' ? [] : [{CDUSER:27,IDUSER:'USER27',CDDEPARTMENT:50,NMDEPARTMENT:'Empresa teste',
      IDDEPARTMENT:'123',NMUSER:'Solicitante',DSUSEREMAIL:'pessoa@example.org'}];
  });
  const root=url+'/'+fonte;
  const enviar=(path,d,method='POST',headers={})=>fetch(root+path,{method,headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(d)});
  const d = {remetente:'ERP@example.org',cduser:'27',cddepartment:'50',ambiente:'PROD'};
  const lista=async()=> (await fetch(root+'/clientes')).json();
  const casar=(...ambientes)=>clientes.associar(1,fonte,[{remetente:d.remetente,ambientes_json:JSON.stringify(ambientes)}])[0];
  assert.equal((await enviar('/solicitantes',{termo:'Empresa'})).status,200);
  assert.equal((await enviar('/clientes',d,'POST',{role:'usuario'})).status,403);
  assert.equal((await enviar('/clientes',d,'POST',{empresa:'2'})).status,404);
  assert.equal((await enviar('/clientes',{...d,cddepartment:'51'})).status,400);
  assert.equal((await enviar('/clientes',{...d,cduser:'999'})).status,400);
  const {id} = await (await enviar('/clientes',d)).json();
  assert.ok(id);
  assert.equal((await enviar('/clientes',{...d,ambiente:''})).status,400);
  assert.equal((await enviar('/clientes',{...d,ambiente:'prod'})).status,400);
  assert.equal((await lista())[0].remetente,'erp@example.org');
  assert.equal(casar('prod').emailSolicitante,'pessoa@example.org');
  assert.equal(casar('prod','outro').cliente,undefined);
  assert.equal(casar(null).cliente,undefined);
  const path='/clientes/'+id;
  assert.equal((await enviar(path,{...d,versao:1,ambiente:''},'PUT')).status,200);
  assert.equal(casar(null).cduser,'27');
  assert.equal((await enviar(path,{...d,versao:1},'PUT')).status,400);
  assert.equal((await enviar(path,{...d,versao:2,ativo:false},'PUT')).status,200);
  assert.equal(casar('prod').cliente,undefined);
  assert.equal((await enviar(path,{versao:3},'DELETE')).status,200);
  assert.deepEqual(await lista(),[]);
});

test('domínio corporativo explícito respeita fonte, empresa, ambiente, reservas e conflitos', async t=>{
  const clientes = require('../backend/services/radar-clientes-service');
  const agente = require('../backend/services/agente-local-service');
  t.mock.method(agente,'executarSelectNaFonte',async(e,f,{params})=>[{
    CDUSER:params.termo,IDUSER:'u'+params.termo,CDDEPARTMENT:params.termo==='3'?51:50,
    NMDEPARTMENT:'Cliente',NMUSER:'Pessoa',DSUSEREMAIL:'pessoa@example.org'
  }]);
  const d={tipo:'dominio',remetente:'@EXAMPLE.org',cddepartment:'50',cduser:'1',ambiente:'prod'};
  const salvar = dados=>clientes.salvar(1,fonte,null,{...d,...dados});
  const obter=(remetente,ambientes=['PROD'],e=1,f=fonte)=>clientes.associar(e,f,[{remetente,ambientes_json:JSON.stringify(ambientes)}])[0];
  db.exec('SAVEPOINT dominio');
  try {
    for (const remetente of ['@gmail.com','@com.br','@*.example.org','@outro.com','@a..org','a@example.org']) {
      await assert.rejects(salvar({remetente}),/domínio/);
    }
    await assert.rejects(salvar({tipo:'email'}),/e-mail/);
    await salvar({});
    await assert.rejects(salvar({ambiente:''}),/coincidente/);
    const manual='Manual@EXAMPLE.ORG';
    assert.equal(obter(manual).identificacao,'Domínio');
    for (const email of ['x@sub.example.org','x@fakeexample.org','x@a@example.org','@example.org']) assert.equal(obter(email).cliente,undefined);
    assert.equal(obter(manual,['prod','homol']).cliente,undefined);
    assert.equal(obter(manual,['prod'],2,fonte).cliente,undefined);
    assert.equal(obter(manual,['prod'],1,outra).cliente,undefined);
    await salvar({tipo:'email',remetente:'robot@example.org',cduser:'2'});
    assert.equal(obter('robot@example.org').cduser,'2');
    assert.equal(obter('robot@example.org').identificacao,'E-mail exato');
    await salvar({tipo:'email',remetente:'inativo@example.org',ativo:false});
    assert.equal(obter('inativo@example.org').cliente,undefined);
    await salvar({tipo:'email',remetente:'outra@example.org',cduser:'3',cddepartment:'51'});
    assert.equal(obter(manual).cliente,undefined);
    assert.equal(obter('outra@example.org').cddepartment,'51');
  } finally { db.exec('ROLLBACK TO dominio; RELEASE dominio'); }
});

test('controle administrativo, conta independente por empresa e fonte e CRUD protegido', async t => {
  const senha = 'segredo-sintetico';
  const root = url + '/' + fonte;
  const config = root + '/config';
  const op = (method, d) => ({ method, headers:{ 'Content-Type':'application/json' }, body: JSON.stringify(d) });
  assert.equal((await fetch(config,{headers:{role:'usuario'}})).status,403);
  assert.equal((await fetch(config,{headers:{empresa:'2'}})).status,404);
  assert.deepEqual(await (await fetch(url)).json(), [{ id:fonte, nome:'SE' }]);
  const vazia = { versao:0, temSenha:false };
  assert.deepEqual(await (await fetch(config)).json(),vazia);
  const modelo = { ...vazia, email:'teste@example.com', imap:'imap.example.com', smtp:'smtp.example.com',
    portaImap:993, portaSmtp:465, tls:true, pasta:'INBOX' };
  const semConta = await fetch(root+'/ler', op('POST',{}));
  assert.equal(semConta.status,400);
  assert.match((await semConta.json()).error,/salve a conta/);
  assert.equal((await fetch(config,op('PUT',modelo))).status,400);
  const sistemas = require('../../../modules/sistemas/database');
  let permitido = false;
  t.mock.method(sistemas, 'hasUserSystem', (id, empresa, sistema) =>
    permitido && id === 42 && empresa === 1 && sistema === 'ia-service');
  const visualizar = (dados, headers = {}) => {
    const post = op('POST',dados);
    return fetch(root+'/visualizar-senha',{ ...post, headers:{ ...post.headers, ...headers } });
  };
  assert.equal((await visualizar(modelo)).status,403);
  permitido = true;
  assert.equal((await visualizar(modelo,{role:'usuario'})).status,403);
  assert.equal((await visualizar(modelo,{empresa:'2'})).status,404);
  assert.equal((await visualizar({...modelo,email:'outra@example.com'})).status,409);
  assert.equal((await visualizar(modelo)).status,409);
  const salvo = await (await fetch(config,op('PUT',{...modelo,senha}))).json();
  assert.equal(salvo.temSenha,true);
  assert.ok(!JSON.stringify(salvo).includes(senha));
  assert.deepEqual(await (await fetch(config)).json(),salvo);
  assert.equal((await visualizar({...salvo,email:'outra@example.com'})).status,409);
  const revelada = await visualizar(salvo);
  assert.equal(revelada.headers.get('cache-control'),'no-store');
  assert.deepEqual(await revelada.json(),{senha});
  const log = db.prepare("SELECT * FROM svc_monitor_auditoria WHERE acao='radar_email_visualizar_senha'").all();
  assert.equal(log.length,1);
  assert.ok(!JSON.stringify(log).includes(senha));
  assert.equal((await fetch(config,op('PUT',{...salvo, smtp:'outro.example.com'}))).status,400);
  assert.equal((await visualizar(modelo)).status,409);
  assert.deepEqual(await (await visualizar(salvo)).json(),{senha});
  assert.equal(configuracao(1,fonte).opcoes.auth.pass,senha);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM radar_email_config').all()).includes(senha));
  assert.equal((await fetch(config,op('PUT',modelo))).status,400);
  const dns = require('node:dns').promises;
  const lookup = t.mock.method(dns, 'lookup', async (host, opts) => {
    assert.equal(host, modelo.smtp);
    assert.equal(opts.family, 4);
    return { address:'192.0.2.1', family:4 };
  });
  let falha;
  const smtp = t.mock.method(nodemailer,'createTransport', opts => {
    assert.equal(opts.host,'192.0.2.1');
    assert.equal(opts.tls.servername,modelo.smtp);
    assert.equal(opts.servername,modelo.smtp);
    assert.equal(opts.auth.pass,senha);
    assert.ok(opts.tls.rejectUnauthorized);
    return { close(){}, async sendMail(m){ if (falha) throw falha; assert.equal(m.to,modelo.email); return {accepted:[m.to]}; } };
  });
  const teste = await fetch(root+'/teste',op('POST',{...salvo, enviar:true, to:'outro@example.org'}));
  assert.equal(teste.status,200);
  assert.equal(smtp.mock.callCount(),1);
  const starttls = contas.validar({ ...salvo, portaImap:143, portaSmtp:587, tls:false }, contas.ler(1,fonte));
  assert.equal(contas.imap(starttls).doSTARTTLS,true);
  assert.equal(contas.imap(starttls).secure,false);
  assert.equal(contas.imap(starttls).tls.rejectUnauthorized,true);
  assert.throws(() => contas.validar({ ...salvo, portaImap:110 }, contas.ler(1,fonte)));
  assert.throws(() => contas.validar({ ...salvo, portaSmtp:25 }, contas.ler(1,fonte)));
  await contas.testar(starttls,true);
  assert.equal(smtp.mock.calls[1].arguments[0].requireTLS,true);
  for (const [detalhe, esperado] of [
    [{code:'EAUTH'}, /autenticação/], [{code:'ETLS'}, /certificado/],
    [{code:'ETIMEOUT',command:'CONN'}, /smtp.example.com:465/],
    [{code:'ETIMEDOUT',command:'DATA'}, /antes de repetir/]
  ]) {
    falha = Object.assign(new Error(senha), detalhe);
    const r = await fetch(root+'/teste',op('POST',{...salvo,enviar:true}));
    assert.equal(r.status,400);
    const {error} = await r.json();
    assert.match(error,esperado);
    assert.ok(!error.includes(senha));
  }
  lookup.mock.mockImplementation(async () => { throw new Error('ENOTFOUND'); });
  await assert.rejects(contas.testar(starttls,true), /DNS/);
  assert.equal(smtp.mock.callCount(),6);
  const editado = await (await fetch(config,op('PUT',{...salvo,pasta:'Logs'}))).json();
  assert.equal(editado.pasta,'Logs');
  assert.equal((await fetch(config,op('DELETE',editado))).status,200);
  assert.ok(!contas.ler(1,fonte));
  assert.deepEqual(await (await fetch(config)).json(),vazia);
});

test('corpo vira texto .LOG com vínculo atual, sem atribuir arquivo misto a um cliente', async () => {
  db.exec('SAVEPOINT corpo_nome');
  try {
    const texto = 'THREAD ERROR ([123], job, host) 15/12/2026 14:48:25\nFalha na função\n[environment: PROD]';
    db.prepare("INSERT INTO radar_log_caixas VALUES ('txt',1,?,'1',1,'agora')").run(fonte);
    db.prepare(`INSERT INTO radar_log_emails (id,empresa_id,fonte_id,caixa,validade,uid,remetente,processado_em,situacao)
      VALUES (901,1,?,'txt','1',1,'log@teste.invalid','agora','identificacao_pendente')`).run(fonte);
    db.prepare("INSERT INTO radar_log_anexos VALUES (901,901,'corpo:1','corpo-email.log.txt','hash',?)").run(Buffer.from(texto));
    const inserir = db.prepare(`INSERT INTO radar_log_ocorrencias (anexo_id,linha,ambiente,mensagem,assinatura,pilha_json,metadados_json)
      VALUES (901,?,?,'falha','hash','[]','{}')`);
    inserir.run(1,'PROD');
    const baixar = url+'/'+fonte+'/anexos/901';
    const nome = async () => (await (await fetch(url+'/'+fonte+'/emails/901')).json())[0].nome;
    assert.equal(await nome(),'ERROR_CLIENTE_PENDENTE_901.LOG');
    db.prepare(`INSERT INTO radar_log_clientes(empresa_id,fonte_id,remetente,ambiente,cddepartment,cliente,documento,cduser,iduser,solicitante,email,ativo)
      VALUES (1,?,'log@teste.invalid','prod','01','São José / Comércio Ltda.','001','2','3','Teste','teste@example.org',1)`).run(fonte);
    assert.equal(await nome(),'ERROR_SAO_JOSE_COMERCIO_LTDA.LOG');
    const r = await fetch(baixar);
    assert.match(r.headers.get('content-disposition'),/filename="ERROR_SAO_JOSE_COMERCIO_LTDA\.LOG"/);
    assert.match(r.headers.get('content-type'),/text\/plain; charset=utf-8/i);
    assert.equal(await r.text(),texto);
    assert.equal((await fetch(baixar,{headers:{role:'usuario'}})).status,403);
    assert.equal((await fetch(url+'/'+outra+'/anexos/901',{headers:{empresa:'2'}})).status,404);
    // O corpo conserva também o bloco já contabilizado em outro anexo.
    const outro = texto.replace('PROD','HOMOL');
    db.prepare("INSERT INTO radar_log_anexos VALUES (902,901,'2','error.log','hash2',?)").run(Buffer.from(outro));
    assert.equal(await nome(),'ERROR_SAO_JOSE_COMERCIO_LTDA.LOG');
    db.prepare('UPDATE radar_log_anexos SET original=? WHERE id=901').run(Buffer.from(texto+'\n'+outro));
    assert.equal(await nome(),'ERROR_CLIENTE_PENDENTE_901.LOG');
    assert.match((await fetch(baixar)).headers.get('content-disposition'),/ERROR_CLIENTE_PENDENTE_901\.LOG/);
    inserir.run(4,'HOMOL');
    assert.equal(await nome(),'ERROR_CLIENTE_PENDENTE_901.LOG');
  } finally { db.exec('ROLLBACK TO corpo_nome; RELEASE corpo_nome'); }
});

test('grade, detalhes, arquivos e diagnóstico respeitam empresa e fonte', async t => {
  db.prepare("INSERT INTO radar_log_caixas VALUES ('c',1,?,'1',1,'agora')").run(fonte);
  db.prepare("INSERT INTO radar_log_emails (id,empresa_id,fonte_id,caixa,validade,uid,processado_em,situacao) VALUES (1,1,?,'c','1',1,'agora','identificacao_pendente')").run(fonte);
  // Marca de e-mail alheio já conferido (leitura pelos não lidos): nunca aparece na grade.
  db.prepare("INSERT INTO radar_log_emails (id,empresa_id,fonte_id,caixa,validade,uid,processado_em,situacao,motivo) VALUES (900,1,?,'c','1',900,'agora','fora_radar','sem_log')").run(fonte);
  t.after(() => db.prepare('DELETE FROM radar_log_emails WHERE id=900').run());
  const original = 'THREAD ERROR ([123], job, host) 15/12/2026 14:48:25\nFalha';
  db.prepare("INSERT INTO radar_log_anexos VALUES (1,1,'1','error.log','hash',?)").run(Buffer.from(original));
  db.exec("INSERT INTO radar_log_ocorrencias (anexo_id,linha,mensagem,assinatura,pilha_json,metadados_json) VALUES (1,1,'falha','hash','[]','{}')");
  const endpoint = url+'/'+fonte+'/ocorrencias/1/diagnostico';
  const post = { method:'POST',headers:{'Content-Type':'application/json'},body:'{}' };
  const motor = require('../backend/services/analise-log-service');
  let concluir;
  const analisar = t.mock.method(motor,'analisarOcorrencia', (empresa,item) => {
    assert.equal(empresa,1);
    assert.equal(item.mensagem,'falha');
    return new Promise(resolve => { concluir=resolve; });
  });
  assert.equal((await (await fetch(endpoint)).json()).estado,'pendente');
  assert.equal((await fetch(endpoint,{...post,headers:{...post.headers,role:'usuario'}})).status,403);
  assert.equal((await fetch(url+'/'+outra+'/ocorrencias/1/diagnostico',{...post,headers:{...post.headers,empresa:'2'}})).status,400);
  assert.equal(analisar.mock.callCount(),0);
  for (const r of await Promise.all([fetch(endpoint,post),fetch(endpoint,post)])) {
    assert.equal((await r.json()).estado,'analisando');
  }
  concluir({solucoes:'Teste sintético'});
  const pronto = await (await fetch(endpoint)).json();
  assert.equal(pronto.estado,'concluido');
  assert.equal(pronto.analise.solucoes,'Teste sintético');
  assert.deepEqual(await (await fetch(endpoint,post)).json(),pronto);
  assert.equal(analisar.mock.callCount(),1);
  assert.equal((await fetch(url+'/'+outra+'/ocorrencias/1/diagnostico',{headers:{empresa:'2'}})).status,400);
  for (const path of ['/emails','/emails/1','/anexos/1','/ocorrencias/1/trecho']) {
    const r = await fetch(url+'/'+fonte+path);
    assert.equal(r.status,200);
    const cruzado = await fetch(url+'/'+outra+path,{headers:{empresa:'2'}});
    if (path.includes('trecho')) {
      assert.equal((await r.json()).texto,original);
      assert.equal(cruzado.status,404);
    } else if (path.includes('anexos')) {
      assert.equal(await r.text(),original);
      assert.equal(cruzado.status,404);
    } else {
      assert.equal((await r.json()).length,1);
      assert.deepEqual(await cruzado.json(),[]);
    }
  }
});

test('exclusão em lote apaga e-mail, anexos e ocorrências só da empresa e fonte, sem voltar o cursor', async () => {
  db.exec('SAVEPOINT excluir_emails');
  try {
    db.prepare("INSERT INTO radar_log_caixas VALUES ('exc',1,?,'1',30,'agora')").run(fonte);
    db.prepare("INSERT INTO radar_log_caixas VALUES ('exc2',2,?,'1',30,'agora')").run(outra);
    const email = db.prepare(`INSERT INTO radar_log_emails (id,empresa_id,fonte_id,caixa,validade,uid,remetente,processado_em,situacao)
      VALUES (?,?,?,?,'1',?,'log@teste.invalid','agora','identificacao_pendente')`);
    const anexo = db.prepare("INSERT INTO radar_log_anexos VALUES (?,?,'1','error.log','h',x'00')");
    const ocorrencia = db.prepare(`INSERT INTO radar_log_ocorrencias (anexo_id,linha,ambiente,mensagem,assinatura,pilha_json,metadados_json)
      VALUES (?,?,'PROD','falha','h','[]','{}')`);
    for (const [id,empresa,f,caixa] of [[9101,1,fonte,'exc'],[9102,1,fonte,'exc'],[9103,1,fonte,'exc'],[9104,2,outra,'exc2']]) {
      email.run(id,empresa,f,caixa,id-9100);
      anexo.run(id,id);
      ocorrencia.run(id,1); ocorrencia.run(id,2);
    }
    const excluir = (ids, headers={}) => fetch(url+'/'+fonte+'/emails/excluir',
      {method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify({ids})});
    const existe = id => !!db.prepare('SELECT 1 FROM radar_log_emails WHERE id=?').get(id);
    assert.equal((await excluir([9101],{role:'user'})).status,403);
    for (const ids of [[],[0],['x'],[9101,9101],Array.from({length:501},(_,i)=>i+1),null]) {
      assert.equal((await excluir(ids)).status,400);
    }
    // E-mail de outra empresa na lista: nada é apagado.
    assert.equal((await excluir([9101,9104])).status,400);
    assert.equal((await excluir([9104],{empresa:'2'})).status,404);
    assert.ok([9101,9102,9103,9104].every(existe));
    const r = await excluir([9101,9102]);
    assert.equal(r.status,200);
    assert.deepEqual(await r.json(),{emails:2,anexos:2,ocorrencias:4});
    assert.ok(!existe(9101) && !existe(9102) && existe(9103) && existe(9104));
    assert.equal(db.prepare('SELECT count(*) n FROM radar_log_ocorrencias WHERE anexo_id IN (9101,9102)').get().n,0);
    assert.equal(db.prepare("SELECT ultimo_uid FROM radar_log_caixas WHERE caixa='exc'").get().ultimo_uid,30);
    const auditoria = db.prepare("SELECT empresa_id,alvo,usuario_id,detalhe FROM svc_monitor_auditoria WHERE acao='radar_email_excluir'").get();
    assert.deepEqual({...auditoria,detalhe:JSON.parse(auditoria.detalhe)},
      {empresa_id:1,alvo:fonte,usuario_id:42,detalhe:{emails:2,anexos:2,ocorrencias:4}});
    assert.equal((await excluir([9101])).status,400);
  } finally { db.exec('ROLLBACK TO excluir_emails; RELEASE excluir_emails'); }
});

test('destinatariosWhatsapp salva, lista e deduplica múltiplos destinatários por cliente', async () => {
  const clientes = require('../backend/services/radar-clientes-service');
  const dbRef = require('../backend/database').getDB();
  dbRef.exec('SAVEPOINT dest_whats');
  try {
    dbRef.prepare(`INSERT INTO radar_log_clientes
      (remetente,ambiente,cddepartment,cliente,documento,cduser,iduser,solicitante,email,ativo,destinatarios_whatsapp,empresa_id,fonte_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      '@aprosoja.com.br', '', '47', 'APROSOJA', '07265758000109', '160', '001640059199', 'Renner Viana', 'renner.viana@aprosoja.com.br', 1,
      JSON.stringify([
        { nome: 'Renner Viana', telefone: '65999875116', cduser: '160' },
        { nome: 'Maria Silva', telefone: '65999112233', cduser: '161' },
        { nome: 'Duplicado', telefone: '5565999112233', cduser: '161' },
      ]),
      1, fonte
    );
    const lista = clientes.destinatariosWhatsappDoCliente(1, fonte, { cddepartment: '47' });
    assert.deepEqual(lista, [
      { nome: 'Renner Viana', telefone: '65999875116', cduser: '160' },
      { nome: 'Maria Silva', telefone: '65999112233', cduser: '161' },
    ]);
  } finally { dbRef.exec('ROLLBACK TO dest_whats; RELEASE dest_whats'); }
});

test('23/12: buscar() por nome traz o telefone do SoftExpert (IDPHONE)', async t => {
  const clientes = require('../backend/services/radar-clientes-service');
  const agente = require('../backend/services/agente-local-service');
  t.mock.method(agente, 'executarSelectNaFonte', async (e, f, { params }) => {
    assert.match(String(params.termo), /maria/i);
    return [{ CDUSER: 161, IDUSER: '00161', NMUSER: 'Maria Silva', DSUSEREMAIL: 'maria@cliente.com.br', IDPHONE: '(65) 99911-2233',
      CDDEPARTMENT: 47, IDDEPARTMENT: '07265758000109', NMDEPARTMENT: 'APROSOJA' }];
  });
  const rows = await clientes.buscar(1, fonte, 'Maria', false);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].telefone, '(65) 99911-2233');
  assert.equal(rows[0].solicitante, 'Maria Silva');
});

test('23/12: buscar() por nome mostra uma linha por usuário; por código mantém as posições', async t => {
  const clientes = require('../backend/services/radar-clientes-service');
  const agente = require('../backend/services/agente-local-service');
  const linhas = [
    { CDUSER: 161, IDUSER: '00161', NMUSER: 'Maria Silva', DSUSEREMAIL: 'maria@cliente.com.br', IDPHONE: '(65) 99911-2233',
      CDDEPARTMENT: 47, IDDEPARTMENT: '07265758000109', NMDEPARTMENT: 'APROSOJA', CDPOSITION: 71 },
    { CDUSER: 161, IDUSER: '00161', NMUSER: 'Maria Silva', DSUSEREMAIL: 'maria@cliente.com.br', IDPHONE: '(65) 99911-2233',
      CDDEPARTMENT: 47, IDDEPARTMENT: '07265758000109', NMDEPARTMENT: 'APROSOJA', CDPOSITION: 12 },
  ];
  t.mock.method(agente, 'executarSelectNaFonte', async () => linhas.map(l => ({ ...l })));
  const porNome = await clientes.buscar(1, fonte, 'Maria', false);
  assert.equal(porNome.length, 1, 'na busca por nome não repete o mesmo usuário e departamento');
  const porCodigo = await clientes.buscar(1, fonte, '00161', true);
  assert.equal(porCodigo.length, 2, 'na busca por código as posições continuam disponíveis');
});

test('23/12: destinatariosWhatsapp preserva o e-mail informado (e ignora e-mail inválido)', async () => {
  const clientes = require('../backend/services/radar-clientes-service');
  const dbRef = require('../backend/database').getDB();
  dbRef.exec('SAVEPOINT dest_email');
  try {
    dbRef.prepare(`INSERT INTO radar_log_clientes
      (remetente,ambiente,cddepartment,cliente,documento,cduser,iduser,solicitante,email,ativo,destinatarios_whatsapp,empresa_id,fonte_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      '@aprosoja.com.br', '', '48', 'APROSOJA', '07265758000109', '160', '001640059199', 'Renner Viana', 'renner.viana@aprosoja.com.br', 1,
      JSON.stringify([
        { nome: 'Maria Silva', telefone: '65999112233', cduser: '161', email: 'Maria@Aprosoja.com.br' },
        { nome: 'João Souza', telefone: '65999110003', cduser: '162', email: 'sem-arroba' },
      ]),
      1, fonte
    );
    assert.deepEqual(clientes.destinatariosWhatsappDoCliente(1, fonte, { cddepartment: '48' }), [
      { nome: 'Maria Silva', telefone: '65999112233', cduser: '161', email: 'maria@aprosoja.com.br' },
      { nome: 'João Souza', telefone: '65999110003', cduser: '162' },
    ]);
    const registro = clientes.listar(1, fonte).find(r => r.cddepartment === '48');
    assert.equal(registro.destinatariosWhatsapp[0].email, 'maria@aprosoja.com.br');
  } finally { dbRef.exec('ROLLBACK TO dest_email; RELEASE dest_email'); }
});
