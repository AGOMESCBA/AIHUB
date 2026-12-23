'use strict';
// Jaade · P2.2-A/B — J2A Consultoria (17/12/2026).
// Regressão integrada: credencial informada pelo contato não pode persistir em NENHUMA representação —
// resposta ao contato, rascunho, estado para retomada, histórico, leitura do analista (função e API),
// banco (decifrado) e console. Webhook assinado real → fila → consumidor → registro local → consulta.
// Roda com um orquestrador simulado que devolve credenciais por conta própria (prova que o IA Service
// protege sozinho) e, se JAADE_MODULO_TESTE apontar para jaade-conversa, com o orquestrador real.
// Dados fictícios, bancos em memória, e-mail e SoftExpert simulados.
const {test,beforeEach,afterEach}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const express=require('express');
const banco=require('../backend/database');
const parametros=require('../../IAHUB/backend/parametros/store');
const {gerarSegredo,assinar}=require('../../IA Talk/backend/lib/assinatura');
const agente=require('../backend/services/agente-local-service');
const fontes=require('../backend/repositories/agente-local-repository');
const correio=require('../backend/services/radar-email-service');
const {protegerTexto}=require('../backend/services/jaade-protecao');

const X44='X'.repeat(44), N44='1'.repeat(44);
const RELATO=`Estou com erro no faturamento do Protheus em produção|${X44}|api_key: FICTICIO-ABC|NF ${N44} rejeitada|senha: abcd,TESTEFIM|ControleXYZ`;
const SEGREDOS=[X44,'FICTICIO-ABC','TESTEFIM','abcd,','api_key'];
// O que o orquestrador simulado "vaza" por conta própria (falha do outro lado não pode chegar ao banco).
const VAZAMENTO=` | token: ${'Q'.repeat(40)} | senha: zz;VAZOU`;
const SEGREDOS_VAZADOS=['Q'.repeat(40),'VAZOU'];

let db,url,server,p,ctx,codigo,usuario,logs;
const cv={id:'cv_1',canal:'cn_demo',situacao:'aberta'};
const troca=v=>({id:'evt_t'+v,tipo:'conversa.responsavel_alterado',em:'2026-01-01T00:00:00Z',
  dados:{conversa:cv,responsavel_versao:v,com_esta_aplicacao:true,responsavel:{tipo:'automacao',aplicacao_id:'app_teste'}}});
let seq=0;
const msg=texto=>({id:'evt_c'+(++seq),tipo:'mensagem.recebida',em:new Date().toISOString(),
  dados:{conversa:{...cv,responsavel_versao:1},contato:{id:'ct_1',telefone:'5592999999999'},
    mensagem:{id:'msg_'+seq,tipo:'texto',texto}}});
async function post(ev) {
  const corpo=JSON.stringify(ev), timestamp=Math.floor(Date.now()/1000);
  const assinatura=assinar({segredo:p['iatalk.jaade.segredo'],timestamp,corpo});
  return (await fetch(url+'1',{method:'POST',headers:{'Content-Type':'application/json',
    'X-Talk-Assinatura':assinatura,'X-Talk-Timestamp':String(timestamp),'X-Talk-Evento-Id':ev.id},body:corpo})).status;
}

beforeEach(async t=>{
  process.env.SVC_DATA_CRYPTO_KEY=crypto.randomBytes(32).toString('hex');
  db=banco.inicializarDB(':memory:');
  const fonte=fontes.criarFonte(1,{connectionKey:'se',nome:'SE',sistemaOrigem:'softexpert',adapter:'softexpert-sqlserver',ativo:true}).id;
  ctx={empresa:1,fonte,canal:cv.canal,aplicacao:'app_teste'};
  p={'iatalk.jaade.ativo':true,'iatalk.jaade.segredo':gerarSegredo(),'iatalk.envio.canal':cv.canal,'iatalk.jaade.aplicacao':ctx.aplicacao};
  t.mock.method(parametros,'valores',e=>e===1?p:{});
  usuario={CDUSER:3,IDUSER:'id3',NMUSER:'Pessoa',CDDEPARTMENT:4,DSUSEREMAIL:'pessoa@example.org'};
  t.mock.method(agente,'executarSelectNaFonte',async(e,f,{params})=>
    usuario && (params.email===usuario.DSUSEREMAIL || params.termo==='3')?[usuario]:[]);
  codigo=null;
  t.mock.method(correio,'enviarCodigo',async(e,f,email,c)=>{codigo=c;});
  logs=[];
  for (const m of ['log','info','warn','error','debug']) t.mock.method(console,m,(...a)=>logs.push(a.map(String).join(' ')));
  db.prepare("INSERT INTO radar_email_config (empresa_id,fonte_id,dados,segredo,versao) VALUES (1,?,'{}','teste',1)").run(fonte);
  const app=express();
  require('../backend/routes/jaade-talk-webhook')(app);
  app.use((req,res,next)=>{req.svcEmpresaId=1;req.session={role:'admin'};next();});
  require('../backend/routes/radar-email-routes')(app);
  await new Promise(r=>{server=app.listen(0,'127.0.0.1',r);});
  url='http://127.0.0.1:'+server.address().port+'/api/ia-service/jaade/talk/';
});
afterEach(()=>{server.close();banco.fecharDB();});

/** Todo texto do banco, com o conteúdo cifrado já decifrado. */
function bancoInteiro() {
  const {decryptSecret}=require('../backend/services/crypto-envelope');
  const saida=[];
  for (const {name} of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all())
    for (const linha of db.prepare(`SELECT * FROM "${name}"`).all())
      for (const v of Object.values(linha)) {
        if (typeof v!=='string') continue;
        saida.push(v);
        try { saida.push(decryptSecret(v)); } catch (_) { /* não cifrado */ }
      }
  return saida.join('\n');
}
async function apiDoAnalista() {
  const api=new URL('/api/ia-service/base-historica/radar-email/'+ctx.fonte+'/solicitacoes-whatsapp',url);
  const lista=await (await fetch(api)).json();
  const detalhes=await Promise.all(lista.map(i=>fetch(api+'/'+i.id).then(r=>r.json())));
  return JSON.stringify({lista,detalhes});
}
function semSegredo(onde,texto,segredos=SEGREDOS) {
  for (const s of segredos) assert.ok(!texto.includes(s),`${onde} ainda contém "${s.slice(0,12)}"`);
}

/** Orquestrador simulado: prévia e confirmação; com vazar=true acrescenta credenciais próprias. */
function orquestradorSimulado({vazar=false}={}) {
  return class OrquestradorSimulado {
    constructor({adaptadores}) { this.adaptadores=adaptadores; this.dados=null; }
    restaurarEstadoConversa(snap) { this.dados={...snap.rascunho.dados}; this.solicitante=snap.dadosConhecidos.solicitante; return {restaurado:true}; }
    exportarEstadoConversa(e) {
      return {encontrado:true,versaoSchema:1,empresa:e.empresa,fonte:e.fonte,aplicacao:e.aplicacao,canal:e.canal,conversa:e.conversa,
        contato:e.contato,responsavel:'jaade',responsavelVersao:e.responsavel_versao,
        dadosConhecidos:{solicitante:this.solicitante,...this.dados},
        rascunho:{versao:1,expiraEmMs:Date.now()+15*60000,dados:{...this.dados}}};
    }
    async processarMensagem(e) {
      if (!this.solicitante) { const id=await this.adaptadores.identificarContato(); this.solicitante={id:id.solicitante.id,nome:id.solicitante.nome}; }
      if (/^\s*sim\s*$/i.test(e.texto) && this.dados) {
        const r=await this.adaptadores.abrirChamado({empresa:e.empresa,fonte:e.fonte,conversa:e.conversa,rascunhoVersao:1,dados:this.dados});
        return {status:'aceita',registroLocal:!!r.sucesso,chamadoSoftExpert:false,proximoPasso:'encerrar_fluxo_atual',respostaTexto:'Registrado.'};
      }
      this.dados={relato:e.texto+(vazar?VAZAMENTO:''),sistema:'Protheus',ambiente:'Produção'};
      return {status:'aceita',proximoPasso:'apresentar_previa_para_confirmacao',rascunhoVersao:1,
        dadosConhecidos:{...this.dados},respostaTexto:`Confira o resumo: ${this.dados.relato}. Confirma? Responda sim.`};
    }
  };
}

/** Conversa completa: relato com credenciais antes da identificação, e-mail, código, pergunta do anexo ("não"),
 * reinício e "sim". O reinício antes do "não" confere que a etapa do anexo vem do banco (B2). */
async function conversar(OrquestradorJaade,relato=RELATO+' | ControleFinal') {
  const respostas=[];
  const iniciar=()=>require('../backend/services/jaade-talk-consumidor').criarConsumidor({OrquestradorJaade,registroLocal:true,
    entregar:async x=>{respostas.push(x.texto);return true;},registrarDecisao:async()=>true});
  let c=iniciar();
  assert.equal(await post(troca(1)),202);
  await c.processarProximo(1);
  for (const texto of [relato,usuario.DSUSEREMAIL,()=>String(codigo),'não','sim']) {
    if (texto==='sim' || texto==='não') c=iniciar(); // reinício na etapa do anexo e na confirmação: restaura do banco
    assert.equal(await post(msg(typeof texto==='function'?texto():texto)),202);
    assert.equal(await c.processarProximo(1),true);
  }
  return respostas;
}

test('Relato em partes e contexto protegido após reinício, com IA simulada',async t=>{
  const {OrquestradorJaade}=require('../backend/services/jaade-conversa');
  const {consultar}=require('../backend/services/jaade-solicitacoes');
  const respostas=[], entradas=[];
  p['iatalk.jaade.interpretacao']=true;
  t.mock.method(require('../backend/services/ai-config-service'),'resolverKeysEOrdem',e=>{
    assert.equal(e,1);
    return {keys:{teste:'ficticia'},cfg:{}};
  });
  t.mock.method(require('../backend/services/ai-provider-client'),'chamarIA',async(k,c,sys,entrada)=>{
    entradas.push(JSON.parse(entrada));
    return {texto:'{"intencao":"complemento"}'};
  });
  const iniciar=()=>require('../backend/services/jaade-talk-consumidor').criarConsumidor({
    OrquestradorJaade,registroLocal:true,registrarDecisao:async()=>true,
    entregar:async x=>{respostas.push(x.texto);return true;}
  });
  let c=iniciar();
  const enviar=async texto=>{
    assert.equal(await post(texto?msg(texto):troca(1)),202);
    assert.equal(await c.processarProximo(1),true);
    return respostas.at(-1);
  };
  await enviar(null);
  await enviar('Oi, bom dia!');
  await enviar('Erro ao transferir estoque no Protheus');
  await enviar('Em produção. senha: NAOREPETIR');
  await enviar(usuario.DSUSEREMAIL);
  assert.match(await enviar(String(codigo)),/gostaria de enviar um arquivo/);
  c=iniciar(); // reinício na etapa do anexo: "sim" pede o arquivo, não confirma (B2)
  assert.match(await enviar('sim'),/Pode enviar o arquivo/);
  assert.equal(consultar(1,ctx.fonte,1).estado,'rascunho');
  const resumo=await enviar('não');
  assert.match(resumo,/transferir estoque/);
  assert.match(resumo,/Anexo:\* sem anexo/);
  assert.doesNotMatch(resumo,/bom dia|NAOREPETIR|modo simulado/);
  assert.equal(entradas.length,0);
  c=iniciar();
  // Na confirmação, complemento solto só entra no relato se o cliente aceitar (decisão 23/12/2026).
  const complemento=await enviar('Só acontece na segunda filial');
  assert.equal(entradas.length,1);
  assert.match(entradas[0].historico.at(-1).cliente+JSON.stringify(entradas[0]),/transferir estoque/);
  assert.doesNotMatch(JSON.stringify(entradas),/NAOREPETIR|pessoa@example|5592999999999/);
  assert.match(complemento,/Quer que eu acrescente isto ao relato/);
  assert.match(complemento,/segunda filial/);
  assert.equal(consultar(1,ctx.fonte,1).estado,'rascunho');
  c=iniciar();
  const retomado=await enviar('Onde paramos?');
  assert.match(retomado,/transferir estoque/);
  assert.doesNotMatch(retomado,/segunda filial/);
  assert.match(await enviar('Sim'),/JA-00000001/);
  assert.equal(entradas.length,1);
});


test('P2.2-A protetor: limites de credencial, vírgula, ponto e vírgula, aspas longas, sufixo, PIN e idempotência',()=>{
  const casos={
    // Campos colados por "|" são ambíguos (P2.2-D): o que vem colado ao valor da credencial sai junto.
    [RELATO]:{fora:[...SEGREDOS,'ControleXYZ'],fica:[N44,'rejeitada','faturamento']},
    [RELATO+' | ControleFinal']:{fora:SEGREDOS,fica:['ControleFinal']},
    'senha: abcd,TESTEFIM fim':{fora:['abcd','TESTEFIM'],fica:['fim']},
    'senha: abcd;TESTEFIM fim':{fora:['abcd','TESTEFIM'],fica:['fim']},
    'senha: abcd!efgh fim':{fora:['abcd','efgh'],fica:['fim']},
    'pin: 12 fim':{fora:['12'],fica:['fim']},
    'PIN 4321 fim':{fora:['4321'],fica:['fim']},
    [`senha: "${'palavra '.repeat(20)}FIMASPAS" depois`]:{fora:['palavra','FIMASPAS'],fica:['depois']},
    [`senha: ${'k'.repeat(300)}SUFIXO depois`]:{fora:['kkkk','SUFIXO'],fica:['depois']},
    'senha: "segredo ficticio" resto':{fora:['segredo','ficticio'],fica:['resto']},
    'senha TESTEFIM fim':{fora:['TESTEFIM'],fica:['fim']},
    'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc fim':{fora:['eyJ','Bearer'],fica:['fim']},
    'NF 987654 codigo 543210':{fora:['543210'],fica:['NF 987654']},
    'e-mail teste@example.invalid aqui':{fora:['example'],fica:['aqui']},
    'senha: "abre sem fechar | ControleXYZ':{fora:['abre','fechar','ControleXYZ'],fica:[]}, // aspa aberta: até o fim da linha
    'senha: [FIMABC] fim':{fora:['FIMABC'],fica:['fim']},
    'senha: abc|FIMDEF fim':{fora:['FIMDEF'],fica:['fim']},
    // Não é credencial: fica.
    'senha expirada no login e token expirado; código de erro 500':{fora:[],fica:['senha expirada','token expirado','código de erro 500']},
    [`chave de acesso NFe${'3'.repeat(44)} ok`]:{fora:[],fica:['3'.repeat(44)]},
    'caminho /totvs/protheus_data/system/arquivo_muito_longo_do_sistema.dbf':{fora:[],fica:['arquivo_muito_longo_do_sistema.dbf']},
    'MATA410 versão 12.1.2310 build 7.00.240223P':{fora:[],fica:['MATA410','7.00.240223P']},
  };
  for (const [entrada,{fora,fica}] of Object.entries(casos)) {
    const saida=protegerTexto(entrada);
    for (const s of fora) assert.ok(!saida.includes(s),`${entrada.slice(0,40)} → ${saida.slice(0,80)} contém ${s}`);
    for (const s of fica) assert.ok(saida.includes(s),`${entrada.slice(0,40)} → perdeu ${s}`);
    assert.equal(protegerTexto(saida),saida,'idempotente: '+entrada.slice(0,40));
    assert.ok(!/protegido\][^\s|.]/.test(saida),'sem fragmento colado à marca: '+saida.slice(0,80));
  }
});

test('P2.2-B integrado (orquestrador simulado que vaza): nenhuma credencial na resposta, banco, histórico, API ou console',async()=>{
  const respostas=await conversar(orquestradorSimulado({vazar:true}));
  assert.match(respostas.at(-1),/Protocolo local JA-00000001/);
  const {consultar}=require('../backend/services/jaade-solicitacoes');
  const r=consultar(1,ctx.fonte,1);
  assert.equal(r.estado,'confirmada');
  assert.match(r.dados.relato,/faturamento/);
  assert.match(r.dados.relato,/ControleFinal/);
  assert.ok(r.dados.relato.includes(N44));
  const todos=[...SEGREDOS,...SEGREDOS_VAZADOS];
  semSegredo('respostas ao contato',respostas.join('\n'),todos);
  semSegredo('consulta do analista',JSON.stringify(r),todos);
  semSegredo('API do analista',await apiDoAnalista(),todos);
  semSegredo('banco (decifrado)',bancoInteiro(),todos);
  semSegredo('console',logs.join('\n'),todos);
  assert.ok(r.historico.length>=2);
  for (const h of r.historico) assert.equal(protegerTexto(h.texto),h.texto,'histórico estável');
});

test('P2.2-B registro gravado antes da correção: a leitura do analista protege (função e API)',async()=>{
  const {encryptSecret}=require('../backend/services/crypto-envelope');
  const {consultar}=require('../backend/services/jaade-solicitacoes');
  const conteudo={cliente:'Cliente',solicitante:{id:'3',nome:'Pessoa',cddepartment:4,iduser:'id3'},conversa:cv.id,canal:cv.canal,
    dados:{relato:RELATO,sistema:'Protheus',ambiente:'Produção',urgencia:'',chamadoRelacionado:''},
    historico:[{em:1,texto:RELATO,resposta:'Confira: '+RELATO,versao:1}],previa:true,resposta:'Confira: '+RELATO,snapshot:null};
  db.prepare(`INSERT INTO jaade_solicitacoes(empresa,fonte,escopo,inicio,evento,estado,versao,criado,atualizado,conteudo)
    VALUES (1,?,'antigo','e0','e0','rascunho',1,1,1,?)`).run(ctx.fonte,encryptSecret(JSON.stringify(conteudo)));
  const r=consultar(1,ctx.fonte,1);
  semSegredo('consulta',JSON.stringify(r));
  semSegredo('lista',JSON.stringify(consultar(1,ctx.fonte)));
  semSegredo('API',await apiDoAnalista());
  assert.match(r.dados.relato,/faturamento/);
  assert.equal(r.historico[0].versao,1);
});

test('P2.2-B relato com e-mail no meio chega ao rascunho (e-mail oculto); e-mail sozinho segue como identificação',async()=>{
  await conversar(orquestradorSimulado(),'Erro no faturamento do Protheus em produção, meu e-mail é pessoa@example.org e a senha: abcd,TESTEFIM');
  const {consultar}=require('../backend/services/jaade-solicitacoes');
  const r=consultar(1,ctx.fonte,1);
  assert.equal(r.estado,'confirmada');
  assert.match(r.dados.relato,/faturamento/);
  assert.match(r.dados.relato,/\[e-mail oculto\]/);
  semSegredo('registro',JSON.stringify(r)+bancoInteiro(),['pessoa@example.org','TESTEFIM']);
});

// Orquestrador real: o módulo integrado na própria árvore ou, para ensaio, a pasta indicada em JAADE_MODULO_TESTE.
const MODULO=process.env.JAADE_MODULO_TESTE||(require('node:fs').existsSync(require('node:path').join(__dirname,'../backend/services/jaade-conversa/index.js'))
  ? require('node:path').join(__dirname,'../backend/services/jaade-conversa') : null);
test('P2.2 integrado com o orquestrador real (módulo integrado ou JAADE_MODULO_TESTE)',
  {skip:!MODULO && 'sem jaade-conversa integrado nem JAADE_MODULO_TESTE'},async()=>{
    const {OrquestradorJaade}=require(MODULO);
    const respostas=await conversar(OrquestradorJaade);
    const {consultar}=require('../backend/services/jaade-solicitacoes');
    const r=consultar(1,ctx.fonte,1);
    assert.ok(r,'rascunho ou registro criado');
    assert.match(r.dados.relato,/faturamento/);
    assert.match(r.dados.relato,/ControleFinal/);
    semSegredo('respostas ao contato',respostas.join('\n'));
    semSegredo('consulta do analista',JSON.stringify(r));
    semSegredo('API do analista',await apiDoAnalista());
    semSegredo('banco (decifrado)',bancoInteiro());
    semSegredo('console',logs.join('\n'));
  });

// ---- P2.2-D/E: exemplos compartilhados com a frente Antigravity (tests/fixtures/jaade-credenciais-exemplos.json) ----
const EXEMPLOS=require('./fixtures/jaade-credenciais-exemplos.json');
const moduloReal=()=>MODULO && require(MODULO);
const comCaso=e=>`${EXEMPLOS.relato_base} | ${e.entrada} | ControleFinal`;

test('P2.2-D/E exemplos compartilhados: cada filtro sozinho e em sequência (Service → orquestrador → Service)',()=>{
  const sanear=moduloReal()?.sanearTextoLivre;
  const filtros={servico:protegerTexto,...(sanear?{sequencia:x=>protegerTexto(sanear(protegerTexto(x)))}:{})};
  for (const [nome,f] of Object.entries(filtros)) {
    for (const e of EXEMPLOS.credenciais) {
      const saida=f(comCaso(e));
      for (const s of e.fora) assert.ok(!saida.includes(s),`${nome} · ${e.caso}: sobrou ${s.slice(0,12)}`);
      assert.ok(saida.includes('ControleFinal'),`${nome} · ${e.caso}: perdeu ControleFinal`);
      assert.equal(f(saida),saida,`${nome} · ${e.caso}: idempotente`);
    }
    for (const e of EXEMPLOS.negocio) {
      const saida=f(comCaso(e));
      for (const s of e.fica) assert.ok(saida.includes(s),`${nome} · ${e.caso}: perdeu ${s.slice(0,24)}`);
      assert.ok(saida.includes('ControleFinal'));
    }
  }
});

/** Fluxo completo com o caso no fim do relato; confere todas as representações. */
async function conferirCaso(Orq,e,{fora=e.fora||[],fica=e.fica||[]}={}) {
  const respostas=await conversar(Orq,comCaso(e));
  const {consultar}=require('../backend/services/jaade-solicitacoes');
  const r=consultar(1,ctx.fonte,1);
  assert.ok(r,`${e.caso}: registro criado`);
  assert.equal(r.estado,'confirmada',`${e.caso}: confirmado após reinício`);
  const api=await apiDoAnalista(), base=bancoInteiro(), ditas=respostas.join('\n');
  const historico=r.historico.map(h=>h.texto).join('\n');
  for (const s of [...fora,...SEGREDOS]) for (const [onde,t] of [['relato',r.dados.relato],['histórico',historico],
    ['respostas',ditas],['API',api],['banco',base],['console',logs.join('\n')]])
    assert.ok(!t.includes(s),`${e.caso}: "${s.slice(0,12)}" sobrou em ${onde}`);
  for (const s of [...fica,'ControleFinal']) for (const [onde,t] of [['relato',r.dados.relato],['histórico',historico],
    ['respostas (prévia)',ditas],['API',api]])
    assert.ok(t.includes(s),`${e.caso}: "${s.slice(0,24)}" sumiu de ${onde}`);
}
for (const e of [...EXEMPLOS.credenciais.filter(c=>c.caso.startsWith('P2.2-D')),...EXEMPLOS.negocio.filter(c=>c.caso.startsWith('P2.2-E'))]) {
  test(`${e.caso} integrado (orquestrador simulado)`,async()=>conferirCaso(orquestradorSimulado(),e));
  test(`${e.caso} integrado (orquestrador real)`,{skip:!MODULO && 'sem jaade-conversa integrado nem JAADE_MODULO_TESTE'},
    async()=>conferirCaso(moduloReal().OrquestradorJaade,e));
}

test('P2.2-D registros antigos com colchete e barra colada: a leitura do analista protege (função e API)',async()=>{
  const {encryptSecret}=require('../backend/services/crypto-envelope');
  const {consultar}=require('../backend/services/jaade-solicitacoes');
  const relato=`${EXEMPLOS.relato_base} | senha: [FIMABC] | senha: abc|FIMDEF | ControleFinal`;
  const conteudo={cliente:'Cliente',solicitante:{id:'3',nome:'Pessoa',cddepartment:4,iduser:'id3'},conversa:cv.id,canal:cv.canal,
    dados:{relato,sistema:'Protheus',ambiente:'Produção',urgencia:'',chamadoRelacionado:''},
    historico:[{em:1,texto:relato,resposta:'Confira: '+relato,versao:1}],previa:true,resposta:'Confira: '+relato,snapshot:null};
  db.prepare(`INSERT INTO jaade_solicitacoes(empresa,fonte,escopo,inicio,evento,estado,versao,criado,atualizado,conteudo)
    VALUES (1,?,'antigo','e0','e0','rascunho',1,1,1,?)`).run(ctx.fonte,encryptSecret(JSON.stringify(conteudo)));
  const vista=JSON.stringify(consultar(1,ctx.fonte,1))+JSON.stringify(consultar(1,ctx.fonte))+await apiDoAnalista();
  for (const s of ['FIMABC','FIMDEF','abc|',...SEGREDOS]) assert.ok(!vista.includes(s),`sobrou ${s}`);
  assert.ok(vista.includes('ControleFinal'));
});
