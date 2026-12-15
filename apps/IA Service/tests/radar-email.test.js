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
    req.session = { role: req.headers.role || 'admin' };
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
  assert.ok(!JSON.stringify(modelo).includes(senha));
  assert.equal((await fetch(config,op('PUT',{...modelo, smtp:'outro.example.com'}))).status,400);
  const salvo = await (await fetch(config,op('PUT',modelo))).json();
  assert.equal(salvo.origem,'salva');
  assert.equal(configuracao(1,fonte).opcoes.auth.pass,senha);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM radar_email_config').all()).includes(senha));
  assert.equal((await fetch(config,op('PUT',modelo))).status,400);
  const smtp = t.mock.method(nodemailer,'createTransport', opts => {
    assert.equal(opts.auth.pass,senha);
    assert.ok(opts.tls.rejectUnauthorized);
    return { close(){}, async sendMail(m){ assert.equal(m.to,modelo.email); return {accepted:[m.to]}; } };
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
