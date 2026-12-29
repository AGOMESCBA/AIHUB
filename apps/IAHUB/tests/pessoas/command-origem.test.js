'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const SQLite=require('better-sqlite3');

test('Command · número com LID, mesmo telefone em duas empresas e escopo por origem',t=>{
  // Replicar só o adaptador em árvore descartável, com bancos totalmente sintéticos.
  const raiz=path.resolve(__dirname,'../../../../tmp');
  fs.mkdirSync(raiz,{recursive:true});
  const dir=fs.mkdtempSync(path.join(raiz,'lid-command-'));
  const hub=path.join(dir,'IAHUB'),backend=path.join(hub,'backend');
  const data=path.join(hub,'data'),command=path.join(dir,'IA Command','data');
  for(const d of [data,command,path.join(backend,'pessoas')]) fs.mkdirSync(d,{recursive:true});
  fs.copyFileSync(require.resolve('../../backend/pessoas/previa'),path.join(backend,'pessoas/previa.js'));
  fs.copyFileSync(require.resolve('../../backend/pessoas/fontes'),path.join(backend,'pessoas/fontes.js'));
  fs.writeFileSync(path.join(backend,'estilos-resposta.js'),'module.exports={}');
  for(const [nome,lista] of Object.entries({
    empresas:[{id:1},{id:2}],usuarios:[],systems:[{code:'ia-command',active:true}],
    company_systems:[1,2].map(company_id=>({company_id,system_code:'ia-command',active:true}))
  })) fs.writeFileSync(path.join(data,nome+'.json'),JSON.stringify(lista));
  const db=new SQLite(path.join(command,'ia-command.db'));
  t.after(()=>db.close());
  db.exec(`
    CREATE TABLE whatsapp_allowed_numbers(empresa_id,id,nome,numero,ativo,atualizado_em,wa_lid,erp_tipo,erp_id,cod_cliente_erp,cod_aprov_erp,modulo_financeiro,modulo_compras,modulo_comissao,modulo_faturamento,modulo_estoque);
    CREATE TABLE whatsapp_numero_modulos(empresa_id,id,numero_id,erp,modulo,papel,codigo_identidade,liberado);
    CREATE TABLE scheduled_question_jobs(empresa_id,id,ativo);
    CREATE TABLE scheduled_question_recipients(empresa_id,numero_id,job_id,ativo);
    CREATE TABLE protheus_web_user_permissions(empresa_id,celular,empresas_permitidas_json,filiais_permitidas_json,ativo);
    INSERT INTO whatsapp_allowed_numbers(empresa_id,id,nome,numero,ativo,wa_lid,erp_tipo)
      VALUES(1,12,'Teste A','5599000000001',1,'lid-sintetico-privado','usuario'),(2,12,'Teste B','5599000000001',1,null,'gestor');
    INSERT INTO whatsapp_numero_modulos VALUES(1,1,12,'protheus','compras','aprovador','A1',1),(2,1,12,'protheus','compras','gestor','G2',1);
    INSERT INTO scheduled_question_jobs VALUES(1,3,1);
    INSERT INTO scheduled_question_recipients VALUES(1,12,3,1);
    INSERT INTO protheus_web_user_permissions VALUES(1,'5599000000001','["01"]','["0101"]',1),(2,'5599000000001','["02"]','["0201"]',1);
  `);
  const {carregar}=require(path.join(backend,'pessoas/fontes.js'));
  for(const id of [1,2]){
    const fonte=carregar(String(id));
    assert.ok(!fonte.indisponiveis.includes('IA Command'));
    assert.ok(!JSON.stringify(fonte.base).includes('lid-sintetico-privado'));
    const linhas=fonte.base.registros.filter(r=>r.sistema==='IA Command');
    assert.equal(linhas.length,1);
    const {campos}=linhas[0];
    assert.equal(linhas[0].id,'12');
    assert.equal(campos.WhatsApp['Vínculo LID'],id===1?'Sim':'Não');
    assert.equal(campos['Empresas e filiais'].Filiais,id===1?'["0101"]':'["0201"]');
    assert.equal(campos.Agendamentos.Ativos,id===1?'1':'0');
    assert.match(campos.Módulos.Compras,id===1?/aprovador/:/gestor/);
    assert.doesNotMatch(campos.Módulos.Compras,id===1?/gestor/:/aprovador/);
  }
  assert.equal(db.prepare('SELECT wa_lid FROM whatsapp_allowed_numbers WHERE empresa_id=1').get().wa_lid,'lid-sintetico-privado');
});
