'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const banco = require('../backend/database');
const fontes = require('../backend/repositories/agente-local-repository');
const recruit = require('../../IA Recruit/backend/processo-seletivo/database');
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

test('controle administrativo, importação da própria empresa e CRUD protegido', async t => {
  const senha = 'segredo-sintetico';
  t.mock.method(recruit,'getEmailConfig', e => {
    assert.equal(e,1);
    return { email:'teste@example.com', senha, imap_host:'imap.example.com', smtp_host:'smtp.example.com',
      imap_port:993, smtp_port:465, smtp_secure:true, imap_secure:true };
  });
  const root = url + '/' + fonte;
  const config = root + '/config';
  const op = (method, d) => ({ method, headers:{ 'Content-Type':'application/json' }, body: JSON.stringify(d) });
  assert.equal((await fetch(config,{headers:{role:'usuario'}})).status,403);
  assert.equal((await fetch(config,{headers:{empresa:'2'}})).status,404);
  assert.deepEqual(await (await fetch(url)).json(), [{ id:fonte, nome:'SE' }]);
  const modelo = await (await fetch(config)).json();
  const semConta = await fetch(root+'/ler', op('POST',{}));
  assert.equal(semConta.status,400);
  assert.match((await semConta.json()).error,/salve a conta/);
  assert.equal(modelo.origem,'recruit');
  const sistemas = require('../../../modules/sistemas/database');
  let permitido = false;
  t.mock.method(sistemas, 'hasUserSystem', (id, empresa, sistema) =>
    permitido && id === 42 && empresa === 1 && sistema === 'recrutamento');
  const visualizar = (dados, headers = {}) => {
    const post = op('POST',dados);
    return fetch(root+'/visualizar-senha',{ ...post, headers:{ ...post.headers, ...headers } });
  };
  assert.equal((await visualizar(modelo)).status,403);
  permitido = true;
  assert.equal((await visualizar(modelo,{role:'usuario'})).status,403);
  assert.equal((await visualizar(modelo,{empresa:'2'})).status,404);
  assert.equal((await visualizar({...modelo,email:'outra@example.com'})).status,409);
  const revelada = await visualizar(modelo);
  assert.equal(revelada.headers.get('cache-control'),'no-store');
  assert.deepEqual(await revelada.json(),{senha});
  const log = db.prepare("SELECT * FROM svc_monitor_auditoria WHERE acao='radar_email_visualizar_senha'").all();
  assert.equal(log.length,1);
  assert.ok(!JSON.stringify(log).includes(senha));
  assert.ok(!JSON.stringify(modelo).includes(senha));
  assert.equal((await fetch(config,op('PUT',{...modelo, smtp:'outro.example.com'}))).status,400);
  const salvo = await (await fetch(config,op('PUT',modelo))).json();
  assert.equal(salvo.origem,'salva');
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
});

test('grade, detalhes e arquivos respeitam empresa e fonte', async () => {
  db.prepare("INSERT INTO radar_log_caixas VALUES ('c',1,?,'1',1,'agora')").run(fonte);
  db.prepare("INSERT INTO radar_log_emails (id,empresa_id,fonte_id,caixa,validade,uid,processado_em,situacao) VALUES (1,1,?,'c','1',1,'agora','identificacao_pendente')").run(fonte);
  db.prepare("INSERT INTO radar_log_anexos VALUES (1,1,'1','error.log','hash',?)").run(Buffer.from('teste'));
  db.exec("INSERT INTO radar_log_ocorrencias (anexo_id,linha,mensagem,assinatura,pilha_json,metadados_json) VALUES (1,1,'falha','hash','[]','{}')");
  for (const path of ['/emails','/emails/1','/anexos/1']) {
    const r = await fetch(url+'/'+fonte+path);
    assert.equal(r.status,200);
    const cruzado = await fetch(url+'/'+outra+path,{headers:{empresa:'2'}});
    if (path.includes('anexos')) {
      assert.equal(await r.text(),'teste');
      assert.equal(cruzado.status,404);
    } else {
      assert.equal((await r.json()).length,1);
      assert.deepEqual(await cruzado.json(),[]);
    }
  }
});
