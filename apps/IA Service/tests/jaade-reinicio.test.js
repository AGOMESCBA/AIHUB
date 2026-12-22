'use strict';
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const path=require('node:path');
const fs=require('node:fs');
const {spawnSync}=require('node:child_process');
const modulo=process.env.JAADE_MODULO_TESTE||path.resolve(__dirname,'../backend/services/jaade-conversa');

// Cada etapa nasce em outro processo. Somente a chave de teste e o SQLite são compartilhados.
if (process.argv[2]==='--etapa-jaade') {
  etapa(process.argv[3]).catch(err=>{console.error(err);process.exitCode=1;});
} else {
  require('node:test').test('Jaade em disco: retoma prévia, recupera resposta e respeita troca de responsável após reinício',
    {skip:!fs.existsSync(path.join(modulo,'index.js'))},()=>{
      const pasta=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'jaade-teste-'));
      const env={...process.env,SVC_DATA_CRYPTO_KEY:crypto.randomBytes(32).toString('hex'),
        IA_SERVICE_BLOQUEAR_TDN:'1',IAHUB_JOBS_DESABILITAR_AGENDAMENTOS:'1'};
      try {
        for(const nome of ['previa','confirmacao','reentrega','humano']) {
          const filho=spawnSync(process.execPath,[__filename,'--etapa-jaade',nome],{
            cwd:pasta,env,encoding:'utf8',timeout:30000,windowsHide:true});
          assert.equal(filho.status,0,novoErro(nome,filho));
        }
        assert.ok(!fs.readFileSync(path.join(pasta,'teste.sqlite')).includes('faturamento sigiloso'));
      } finally {
        for(const file of ['teste.sqlite','teste.sqlite-shm','teste.sqlite-wal'])
          fs.rmSync(path.join(pasta,file),{force:true});
        fs.rmdirSync(pasta);
      }
    });
}

function novoErro(nome,filho) {
  return nome+' '+(filho.error?.message||filho.stderr||'');
}

async function etapa(nome) {
  assert.ok(path.basename(process.cwd()).startsWith('jaade-teste-'));
  const banco=require('../backend/database');
  const db=banco.inicializarDB(path.resolve('teste.sqlite'));
  const fontes=require('../backend/repositories/agente-local-repository');
  const fila=require('../backend/services/jaade-talk-fila');
  const {consultar}=require('../backend/services/jaade-solicitacoes');
  const {OrquestradorJaade}=require(modulo);
  const {gerarSegredo}=require('../../IA Talk/backend/lib/assinatura');
  const p={'iatalk.jaade.ativo':true,'iatalk.jaade.segredo':gerarSegredo(),
    'iatalk.envio.canal':'cn_demo','iatalk.jaade.aplicacao':'app_teste'};
  require('../../IAHUB/backend/parametros/store').valores=e=>e===1?p:{};
  const pessoa={CDUSER:3,IDUSER:'id3',NMUSER:'Pessoa',CDDEPARTMENT:4,NMDEPARTMENT:'Cliente',DSUSEREMAIL:'teste@example.org'};
  require('../backend/services/agente-local-service').executarSelectNaFonte=async()=>[pessoa];
  let codigo;
  require('../backend/services/radar-email-service').enviarCodigo=async(_e,_f,_email,c)=>{codigo=c;};
  const saidas=[];
  const c=require('../backend/services/jaade-talk-consumidor').criarConsumidor({
    OrquestradorJaade,registroLocal:true,registrarDecisao:async()=>true,
    entregar:async x=>{saidas.push(x);return nome!=='confirmacao';}
  });
  const cv={id:'cv_demo',canal:'cn_demo',situacao:'aberta'};
  function receber(id,texto) {
    const troca=texto==null;
    const ev={id,tipo:troca?'conversa.responsavel_alterado':'mensagem.recebida',em:new Date().toISOString(),
      dados:troca?{conversa:cv,responsavel_versao:nome==='humano'?2:1,com_esta_aplicacao:nome!=='humano',
        responsavel:nome==='humano'?{tipo:'pessoa'}:{tipo:'automacao',aplicacao_id:'app_teste'}}:
        {conversa:{...cv,responsavel_versao:1},contato:{id:'ct_1',telefone:'5592999999999'},
          mensagem:{id:'msg_'+id,tipo:'texto',texto}}};
    return fila.receber(fila.configuracao(1),ev,Buffer.from(JSON.stringify(ev)));
  }
  try {
    if (nome==='previa') {
      const f=fontes.criarFonte(1,{connectionKey:'local',nome:'SE',sistemaOrigem:'softexpert',adapter:'softexpert-sqlserver',ativo:true});
      db.prepare("INSERT INTO radar_email_config VALUES (1,?,'{}','teste',1)").run(f.id);
      for(const [id,texto] of [['dono',null],['inicio','Erro no faturamento sigiloso do Protheus em produção'],['email',pessoa.DSUSEREMAIL],['codigo',()=>String(codigo)],['anexo','1']]) {
        assert.equal(receber(id,typeof texto==='function'?texto():texto),202);
        assert.equal(await c.processarProximo(1),true);
      }
      assert.equal(consultar(1,f.id,1).estado,'rascunho');
      assert.match(saidas.at(-1).texto,/faturamento sigiloso/);
    } else if (nome==='confirmacao') {
      assert.equal(receber('confirmar','sim'),202);
      assert.equal(await c.processarProximo(1),false);
      assert.match(saidas[0].texto,/JA-00000001/);
      assert.equal(saidas[0].idempotencyKey,'msg:confirmar');
    } else if (nome==='reentrega') {
      db.prepare("UPDATE jaade_talk_eventos SET prazo=0 WHERE estado='pendente'").run();
      assert.equal(await c.processarProximo(1),true);
      assert.equal(saidas.length,1);
      assert.equal(saidas[0].idempotencyKey,'msg:confirmar');
      assert.match(saidas[0].texto,/JA-00000001/);
      assert.equal(receber('pendente','Erro no estoque do Protheus em produção'),202);
    } else {
      assert.equal(receber('assumiu',null),202);
      assert.equal(await c.processarProximo(1),true);
      assert.equal(await c.processarProximo(1),true);
      assert.equal(saidas.length,0);
      const registros=consultar(1,fontes.listarFontes(1)[0].id);
      assert.equal(registros.length,1);
      assert.equal(registros[0].protocolo,'JA-00000001');
      assert.equal(db.pragma('integrity_check',{simple:true}),'ok');
    }
  } finally {banco.fecharDB();}
}
