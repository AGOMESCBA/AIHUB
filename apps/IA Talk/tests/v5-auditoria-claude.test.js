'use strict';
// Auditoria cruzada CENTRAL-V5, rodada 1 (Claude). Casos que a entrega N2/N8 reprovou; devem passar após a correção.
const test=require('node:test'),assert=require('node:assert/strict');
const T='../backend/';
const {abrirBanco}=require(T+'database');const {novoId}=require(T+'ids');
const {SupervisorCanais}=require(T+'canais/supervisor');const {Atendimento}=require(T+'atendimento/servico');
const pend=require(T+'atendimento/pendentes-decisao');const rec=require(T+'recebimento');
function base(uso,setor){const db=abrirBanco({arquivo:':memory:'});const t=new Date().toISOString();const e=novoId('empresa'),s=novoId('setor'),c=novoId('canal');
 db.prepare("INSERT INTO empresas (id,nome,apelido,criado_em,atualizado_em) VALUES (?,'E','e',?,?)").run(e,t,t);
 db.prepare("INSERT INTO setores (id,empresa_id,codigo,nome,criado_em,atualizado_em) VALUES (?,?,'g','G',?,?)").run(s,e,t,t);
 db.prepare(`INSERT INTO canais (id,empresa_dona_id,nome,numero,provedor,estado,estado_desde,ligado,sessao_id,criado_em,atualizado_em,envio_modo,recebimento_modo,uso,atendimento_empresa_id,setor_padrao_id) VALUES (?,?,'C','5565900000002','wweb','conectado',?,1,'s1',?,?,'desligado','todos',?,?,?)`).run(c,e,t,t,t,uso,e,setor?s:null);
 return {db,e,s,c};}
const msg=(n,em,x={})=>({id_provedor:'p'+n,id_decisao:'d'+n,de:{tipo:'telefone',valor:'5565988880002'},tipo:'texto',texto:'oi',em,...x});
const h=n=>new Date(Date.now()-n*3600e3).toISOString();
for(const [nome,uso,setor,x] of [['sem setor padrão','atendimento',false,{}],['sem identificador','compartilhado',true,{id_decisao:null}]])
 test('N2 '+nome+': reconexão não pode voltar para trás do ponto gravado',()=>{
  const {db,c}=base(uso,setor);const atd=new Atendimento({db,aoAviso(){}});
  const sup=new SupervisorCanais({db,log:{error(){}}});sup.aoReceber=(k,m)=>atd.receber(k,m);
  sup._receber(c,msg(1,h(20),x));sup._receber(c,msg(2,h(1),x));
  const d=sup._dadosDeInicio(c);assert.equal(d.recebido_ate,db.prepare('SELECT recebido_ate r FROM canais').get().r);
  assert.equal(d.recuperar_desde,d.recebido_ate,'volta '+((Date.parse(d.recebido_ate)-Date.parse(d.recuperar_desde))/3600e3).toFixed(1)+' h');});
test('N2: mesma mensagem sem id_provedor reentregue não multiplica',()=>{const {db,c,e}=base('compartilhado',true);const a=new Atendimento({db,aoAviso(){}});
 const m=msg(1,h(1),{id_provedor:null,id_decisao:null});for(let i=0;i<5;i++)a.receber(c,m);assert.equal(rec.listar(db,e).length,1);});
test('N8: tentar novamente com IA Command fora não atrasa mensagem nova',{timeout:30000},async()=>{const {db,c,e}=base('compartilhado',true);
 const ia={decisao:()=>new Promise(r=>setTimeout(()=>r(null),50))};const a=new Atendimento({db,iaCommand:ia,aoAviso(){}});a.iaCommand=ia;
 const itens=[];for(let i=0;i<40;i++){db.prepare('INSERT INTO atendimento_entradas_pendentes (canal_id,mensagem_id,dados,criada_em) VALUES (?,?,?,?)').run(c,'p'+i,JSON.stringify(msg(i,h(2))),h(2));itens.push({canal_id:c,mensagem_id:'p'+i});}
 const t=Date.now();const req=pend.tentarNovamente(db,{exigirEmpresa:()=>e},itens,{atendimento:a});let fim=0;req.then(()=>{fim=Date.now()-t});
 await new Promise(r=>setTimeout(r,60));await a.receber(c,msg(999,h(0)));const nova=Date.now()-t-60;await req;
 assert.ok(fim<1000,'pedido preso por '+fim+' ms');assert.ok(nova<1000,'mensagem nova esperou '+nova+' ms');});
test('N8: filtro de data usa o dia de Brasília',()=>{const {db,c,e}=base('compartilhado',true);
 const em='2026-12-26T01:30:00.000Z'; // 25/12 22:30 em Brasília
 db.prepare('INSERT INTO atendimento_entradas_pendentes (canal_id,mensagem_id,dados,criada_em) VALUES (?,?,?,?)').run(c,'p1',JSON.stringify(msg(1,em)),em);
 assert.equal(pend.listar(db,e,{de:'2026-12-25',ate:'2026-12-25'}).total,1);});
