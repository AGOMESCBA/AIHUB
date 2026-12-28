'use strict';
const {test,beforeEach,afterEach}=require('node:test');
const assert=require('node:assert/strict');
const dbs=require('../backend/database');
const fila=require('../backend/services/jaade-whatsapp-se');
const se=require('../backend/services/softexpert-abertura-service');
const solicitacoes=require('../backend/services/jaade-solicitacoes');
const contatos=require('../backend/services/jaade-talk-contatos');
const clientes=require('../backend/services/radar-clientes-service');
let db,cfg,avisos,aberturas,resposta,origem;
const ler=()=>db.prepare('SELECT * FROM jaade_solicitacoes').get();
const ciclo=()=>fila.ciclo(1,'f',()=>true);
const identidade={status:'verificado',fonte:'f',cliente:'Teste',solicitante:{id:'3',iduser:'mat3',cddepartment:'7',nome:'Ana'}};
async function confirmar(antesDeConfirmar=()=>{}, relato='Erro ao faturar') {
  const ctx={empresa:1,aplicacao:'a',canal:'c',conversa:'cv',contato:'ct',responsavel_versao:1,evento:'x',texto:'Erro em produção'};
  const r={rascunhoVersao:1,dadosConhecidos:{sistema:'TOTVS Protheus',ambiente:'produção',relato},respostaTexto:'Resumo',proximoPasso:'apresentar_previa_para_confirmacao'};
  const previa=await solicitacoes.registrar(ctx,identidade,r);
  if (cfg.aberturaWhatsapp) assert.match(previa,/fila para abrir/);
  antesDeConfirmar();
  return solicitacoes.registrar({...ctx,evento:'y',texto:'sim'},identidade,{...r,proximoPasso:'confirmar_registro_local'});
}
beforeEach(t=>{
  process.env.SVC_DATA_CRYPTO_KEY=require('node:crypto').randomBytes(32).toString('hex');
  db=dbs.inicializarDB(':memory:');
  db.prepare("INSERT INTO jaade_talk_responsaveis VALUES(1,'a','c','cv',1,'jaade')").run();
  cfg={ativo:true,modo:'publicar',aberturaWhatsapp:true,aberturaModuloPadrao:{nome:'Fiscal',familia:'F'},aberturaModuloPadraoSe:{nome:'Workflow',familia:''},aberturaServicoPadrao:{oid:'servico',nome:'Serviço'},aberturaServicoPadraoSe:{oid:'servico-se',nome:'Erro Médio ou de Menor Impacto'},intervaloMinutos:10};
  const stub=(mod,k,v)=>t.mock.method(mod,k,()=>v);
  stub(require('../backend/repositories/jade-pa-repository'),'getConfig',cfg);
  stub(require('../backend/repositories/agente-local-repository'),'getFonte',{ativo:true});
  stub(require('../../IAHUB/backend/parametros/store'),'valores',{'iatalk.jaade.atendimento':true});
  stub(contatos,'identificar',identidade);
  stub(contatos,'referencia','ref');
  stub(contatos,'vigente',true);
  stub(clientes,'buscar',[{cduser:'3',iduser:'mat3',cddepartment:'7',solicitante:'Ana',email:'teste@example.org',cliente:'Teste',documento:'123',area:'52'}]);
  stub(clientes,'catalogoProtheus',{modulos:[{...cfg.aberturaModuloPadrao,papel:'F'}]});
  stub(clientes,'servicoPorOid',{oid:'servico',nome:'Serviço',horas:4,sla:'4h',nivel:'1'});
  stub(se,'habilitada',true);
  stub(se,'coordenador','coord');
  // Origem válida pelo critério único de conclusão (PA4-B): identidade, PA, "Abrir Chamado" e anexo.
  origem={existe:true,protocolo:'000123',idprocess:'000123',canal:'IA-WHATSAPP',cduser:'3',idslapa:'PA',aberto:true,anexos:1};
  stub(se,'conferir',origem);
  avisos=[]; aberturas=[]; resposta={sucesso:true,status:202};
  // Como o serviço real: a abertura concluída fica gravada com a conferência aprovada (prova do aviso, PA4-C).
  t.mock.method(se,'abrir',async x=>{aberturas.push(x);aberturaParada(x.chave,'concluida');return {estado:'concluida',protocolo:'000123'};});
  stub(require('../backend/services/iatalk-envio-service'),'criarTransporteJaade',{enviarResposta:async x=>{
    assert.equal(ler().idprocess,'000123');
    avisos.push(x);return resposta;
  }});
});
afterEach(()=>dbs.fecharDB());
test('ligar aberturaWhatsapp antes do ciclo permite integrar solicitação já confirmada',async()=>{
  cfg.aberturaWhatsapp=false;
  await confirmar(()=>{cfg.aberturaWhatsapp=true;});
  await ciclo();
  assert.equal(ler().integracao,'aberta');
  assert.equal(aberturas.length,1);
});
test('infere módulo Financeiro automaticamente pelo relato quando disponível no catálogo',async()=>{
  const catOriginal = clientes.catalogoProtheus;
  clientes.catalogoProtheus = async () => ({ modulos: [
    { nome: 'Configurador', familia: 'PROTHEUS', papel: 'CFG' },
    { nome: 'Financeiro', familia: 'PROTHEUS', papel: 'FIN' },
  ] });
  try {
    await confirmar(() => {}, 'Estou com um problema que ao baixar um titulos a receber nao esta atualizando o saldo bamcario');
    const p = await fila.previa(1, 'f', 1);
    assert.equal(p.modulo, 'Financeiro');
    assert.match(p.descricao, /OBSERVAÇÃO DE TRIAGEM/);
  } finally {
    clientes.catalogoProtheus = catOriginal;
  }
});
test('confirmação dispara depois do commit e a contingência recupera uma falha sem duplicar',async t=>{
  const disparos=[];
  t.mock.method(require('../backend/services/jaade-abertura-imediata'),'solicitar',(...args)=>{
    disparos.push([db.inTransaction,ler().integracao,...args]);
  });
  await confirmar();
  assert.deepEqual(disparos,[[false,'fila',1,'f','IA-WHATSAPP']]);
  const abrir=se.abrir;
  se.abrir=async()=>{throw Error('indisponível');};
  try { await fila.ciclo(1,'f',()=>true,{imediato:true}); } finally { se.abrir=abrir; }
  assert.equal(ler().integracao,'revisar');
  await fila.ciclo(1,'f',()=>true,{imediato:true});
  assert.equal(aberturas.length,0);
  await ciclo();await ciclo();
  assert.equal(aberturas.length,1);
  assert.equal(avisos.length,1);
});
test('fila automática, PA, IDPROCESS antes do aviso e reenvio isolado',async()=>{
  assert.match(await confirmar(),/fila de abertura e em instantes você receberá o número do chamado/);
  resposta={sucesso:false,status:503};
  await ciclo();
  assert.equal(ler().aviso,'pendente');
  resposta={sucesso:true,status:202};
  await ciclo();await ciclo();
  assert.equal(aberturas.length,1);
  assert.equal(aberturas[0].campos.idslapa,'PA');
  assert.equal(aberturas[0].campos.matrilogado,'mat3');
  assert.equal(aberturas[0].campos.cdusat,'mat3');
  assert.equal(aberturas[0].arquivo, null);
  assert.match(aberturas[0].campos.paragrafo3, /Erro ao faturar/);
  assert.equal(avisos.length,2);
  assert.equal(avisos[0].idempotencyKey,avisos[1].idempotencyKey);
  assert.match(avisos[0].texto,/000123/);
  assert.equal(ler().aviso,'enfileirado');
  assert.equal(solicitacoes.consultar(1,'f',1).chamadoSoftExpert,'000123');
});
test('manual exige prévia da empresa e passa a entrar no job quando ativado',async()=>{
  cfg.aberturaWhatsapp=false;
  assert.doesNotMatch(await confirmar(),/entrou na fila/);
  await assert.rejects(fila.previa(2,'f',1));
  await assert.rejects(fila.executar(1,'f',1,{confirmar:true,assinatura:'velha'}));
  const p=await fila.previa(1,'f',1);
  const abrir=()=>fila.executar(1,'f',1,{confirmar:true,assinatura:p.assinatura});
  await Promise.allSettled([abrir(),abrir()]);
  assert.equal(aberturas.length,1);
  assert.equal(avisos.length,1);
});
test('solicitação manual anterior entra no próximo ciclo quando aberturaWhatsapp é ativada',async()=>{
  cfg.aberturaWhatsapp=false;
  await confirmar();
  assert.equal(ler().integracao,'manual');
  cfg.aberturaWhatsapp=true;
  await ciclo();
  assert.equal(aberturas.length,1);
  assert.equal(avisos.length,1);
});
test('IDPROCESS divergente exige conferência e não gera aviso ou nova abertura',async()=>{
  await confirmar();origem.idprocess='outro';await ciclo();await ciclo();
  assert.equal(ler().integracao,'revisar');
  assert.equal(ler().idprocess,null);
  assert.equal(avisos.length,0);assert.equal(aberturas.length,1);
});
test('em simulação e sem posse do ciclo não abre. Troca para humano bloqueia o aviso',async()=>{
  await confirmar();cfg.modo='simulacao';await ciclo();cfg.modo='publicar';
  await fila.ciclo(1,'f',()=>false);assert.equal(aberturas.length,0);
  db.exec("UPDATE jaade_talk_responsaveis SET dono='humano',versao=2");
  await ciclo();assert.equal(ler().aviso,'revisar');assert.equal(avisos.length,0);
});

// ── Isolamento do PA (18/12/2026): abertura e aviso fora da trava do PA ──
const auxiliares=require('../backend/services/jaade-auxiliares');
test('botão e job ao mesmo tempo: uma criação, número gravado antes do aviso e um aviso',async t=>{
  await confirmar();
  let soltar;const barreira=new Promise(r=>{soltar=r;});
  t.mock.method(se,'abrir',async x=>{aberturas.push(x);await barreira;aberturaParada(x.chave,'concluida');return {estado:'concluida',protocolo:'000123'};});
  const p=await fila.previa(1,'f',1);
  const ambos=Promise.allSettled([ciclo(),fila.executar(1,'f',1,{confirmar:true,assinatura:p.assinatura})]);
  await new Promise(r=>setTimeout(r,20));
  soltar();
  const [rJob,rBotao]=await ambos;
  assert.equal(rJob.status,'fulfilled');
  assert.equal(aberturas.length,1);
  assert.equal(avisos.length,1);
  assert.equal(ler().idprocess,'000123');
  assert.equal(ler().integracao,'aberta');
  if (rBotao.status==='rejected') assert.match(rBotao.reason.message,/Abertura em andamento/);
  await ciclo();
  assert.equal(aberturas.length,1);assert.equal(avisos.length,1);
});
test('resposta SOAP perdida: não repete a criação; retomada reconcilia e só então avisa',async t=>{
  await confirmar();
  t.mock.method(se,'abrir',async x=>{aberturas.push(x);return {estado:'indeterminada',protocolo:null};});
  await ciclo();
  assert.equal(ler().integracao,'revisar');
  assert.equal(ler().idprocess,null);
  assert.equal(avisos.length,0);
  // Sem espera (decisão de 23/12): a próxima execução já pega a solicitação em "revisar". Com a
  // abertura incerta registrada, confere na origem pela referência (retomar): não cria de novo às cegas.
  t.mock.method(se,'consultar',()=>({estado:'indeterminada'}));
  const retomar=t.mock.method(se,'retomar',async()=>{aberturaParada('JA-00000001','concluida');return {estado:'concluida',protocolo:'000123'};});
  await ciclo();
  assert.equal(aberturas.length,1,'job não repete a criação: concilia na origem');
  assert.equal(retomar.mock.callCount(),1);
  assert.equal(ler().idprocess,'000123');
  assert.equal(avisos.length,1);
});
test('erro antes do envio (23/12): vira "revisar", anda a vez e volta na execução seguinte',async()=>{
  await confirmar();
  db.prepare("UPDATE jaade_solicitacoes SET conteudo='corrompido'").run();
  await ciclo();
  const a=ler();
  assert.equal(a.integracao,'revisar');
  assert.ok(Number(a.tentativa_em)>0,'tentativa_em anda a vez');
  await new Promise(r=>setTimeout(r,5));
  await ciclo();
  assert.ok(Number(ler().tentativa_em)>Number(a.tentativa_em),'tentada de novo na execução seguinte, sem espera');
  assert.equal(aberturas.length,0);
});
test('reentrega do webhook de confirmação não duplica solicitação, abertura nem aviso',async()=>{
  await confirmar();
  const ctx={empresa:1,aplicacao:'a',canal:'c',conversa:'cv',contato:'ct',responsavel_versao:1,evento:'y',texto:'sim'};
  const r={rascunhoVersao:1,dadosConhecidos:{sistema:'TOTVS Protheus',ambiente:'produção',relato:'Erro ao faturar'},respostaTexto:'Resumo',proximoPasso:'confirmar_registro_local'};
  await solicitacoes.registrar(ctx,identidade,r).catch(()=>{});
  await ciclo();await ciclo();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM jaade_solicitacoes').get().n,1);
  assert.equal(aberturas.length,1);
  assert.equal(avisos.length,1);
});
test('falha ao notificar repete só o aviso, também pela tarefa auxiliar com a abertura automática desligada',async t=>{
  cfg.aberturaWhatsapp=false;
  await confirmar();
  const p=await fila.previa(1,'f',1);
  const transporte=t.mock.method(require('../backend/services/iatalk-envio-service'),'criarTransporteJaade',()=>({enviarResposta:async x=>{
    assert.equal(ler().idprocess,'000123');avisos.push(x);throw new Error('Talk fora');}}));
  await fila.executar(1,'f',1,{confirmar:true,assinatura:p.assinatura});
  assert.equal(ler().aviso,'pendente');
  assert.equal(aberturas.length,1);
  // A tarefa auxiliar do WhatsApp (modo Publicar) repete só o aviso.
  transporte.mock.mockImplementation(()=>({enviarResposta:async x=>{avisos.push(x);return {sucesso:true,status:202};}}));
  const tarefa=auxiliares.tarefa('ia-service.jaade-whatsapp-abertura');
  const r=await auxiliares.executarTarefa(tarefa,1,'f',{continuar:()=>true});
  assert.equal(r.resumo.whatsapp.processadas,1);
  assert.equal(ler().aviso,'enfileirado');
  assert.equal(aberturas.length,1,'aviso não reabre o processo');
  assert.equal(avisos.length,2);
  assert.equal(avisos[0].idempotencyKey,avisos[1].idempotencyKey);
});

// Auditoria PA4 (Codex, 18/12/2026): abertura concluída pela reconciliação chega à solicitação e ao aviso.
// Como o serviço grava: o envio da criação (11 min atrás) e, numa conclusão real, a conferência
// aprovada pelo critério único. `comprovada: false` simula um "concluida" sem essa prova.
function aberturaParada(chave, estado = 'aguardando_automatica', protocolo = '000123', { comprovada = true } = {}) {
  if (!db.prepare("SELECT 1 FROM fontes_historicas WHERE id='f'").get()) {
    const fonte = require('../backend/repositories/agente-local-repository').criarFonte(1, { connectionKey: 'se', nome: 'SE', sistemaOrigem: 'softexpert', adapter: 'softexpert-sqlserver', ativo: true });
    db.prepare("UPDATE fontes_historicas SET id='f' WHERE id=?").run(fonte.id);
  }
  if (db.prepare("SELECT 1 FROM softexpert_aberturas WHERE empresa_id=1 AND fonte_id='f' AND canal='IA-WHATSAPP' AND chave=?").get(chave)) return;
  const old = new Date(Date.now() - 11 * 60000).toISOString();
  const eventos = [{ em: old, etapa: 'criacao', resultado: 'enviando' }];
  if (estado === 'concluida' && comprovada) eventos.push({ em: old, etapa: 'conferencia', resultado: 'conferido', origem: { ...origem } });
  db.prepare("INSERT INTO softexpert_aberturas (empresa_id,fonte_id,canal,chave,referencia,estado,protocolo,dados_json,eventos_json,criado_em,atualizado_em) VALUES(1,'f','IA-WHATSAPP',?,'IAS-000000000001',?,?,'{\"cduser\":\"3\"}',?,?,?)")
    .run(chave, estado, protocolo, JSON.stringify(eventos), old, old);
}
const linhaOrigem = (form = '000123') => [{ IDPROCESS: '000123', FORM_IDPROCESS: form, CDUSER: '3', TEXTO77: 'IA-WHATSAPP', IDSLAPA: 'PA', ANEXOS: 1, ABERTO: 1 }];
const origemPronta = t => t.mock.method(require('../backend/services/agente-local-service'), 'executarSelectNaFonte', async () => linhaOrigem());
const tarefaWhats = () => { const aux = require('../backend/services/jaade-auxiliares'); return aux.executarTarefa(aux.tarefa('ia-service.jaade-whatsapp-abertura'), 1, 'f', { continuar: () => true }); };

test('PA4: reconciliação conclui a abertura → solicitação recebe o IDPROCESS e um único aviso, sem novo workflow', async t => {
  await confirmar();
  db.exec("UPDATE jaade_solicitacoes SET integracao='revisar'");
  aberturaParada('JA-00000001');
  origemPronta(t);
  const r = await tarefaWhats();
  assert.equal(se.consultar(1, 'f', 'IA-WHATSAPP', 'JA-00000001').estado, 'concluida');
  assert.equal(ler().idprocess, '000123');
  assert.equal(ler().integracao, 'aberta');
  assert.equal(avisos.length, 1);
  assert.equal(r.resumo.ligadas, 1);
  // Repetição: nada novo (idempotente) e nenhum workflow criado.
  await tarefaWhats();
  assert.equal(avisos.length, 1);
  assert.equal(aberturas.length, 0);
});

test('PA4: interrupção entre gravações — abertura concluída sem vínculo é completada no ciclo seguinte; aviso com falha só reenvia o aviso', async t => {
  await confirmar();
  db.exec("UPDATE jaade_solicitacoes SET integracao='revisar'");
  // Processo caiu depois de concluir a abertura e antes de ligar a solicitação.
  aberturaParada('JA-00000001', 'concluida');
  resposta = { sucesso: false, status: 503 };
  await tarefaWhats();
  assert.equal(ler().idprocess, '000123');
  assert.equal(ler().aviso, 'pendente', 'aviso falhou: segue pendente');
  resposta = { sucesso: true, status: 202 };
  await tarefaWhats();
  assert.equal(ler().aviso, 'enfileirado');
  assert.equal(avisos.length, 2, 'só o aviso foi repetido');
  assert.equal(new Set(avisos.map(a => a.idempotencyKey)).size, 1, 'mesma chave de idempotência no IA Talk');
  assert.equal(aberturas.length, 0, 'nenhum workflow novo');
});

test('PA4: responsável trocado — liga o IDPROCESS mas não avisa o cliente; vai para revisão da equipe', async t => {
  await confirmar();
  db.exec("UPDATE jaade_solicitacoes SET integracao='revisar'");
  aberturaParada('JA-00000001');
  origemPronta(t);
  db.exec("UPDATE jaade_talk_responsaveis SET dono='humano', versao=2");
  await tarefaWhats();
  assert.equal(ler().idprocess, '000123');
  assert.equal(ler().aviso, 'revisar');
  assert.equal(avisos.length, 0);
});

// Reauditoria PA4-B (Codex, 18/12/2026): divergência do IDPROCESS não pode ser contornada no ciclo
// seguinte. Critério único de conclusão; recusa explícita exige nova prova válida antes de ligar,
// liberar para o PA ou avisar. Sem novo workflow e com um único aviso.
test('PA4-B: abertura gravada como concluída com IDPROCESS divergente — ciclos divergentes e origem fora não ligam; a correção liga com um aviso', async t => {
  await confirmar();
  origem.idprocess = '999999';
  // Simula a gravação de "concluida" na abertura antes da conferência adicional (cenário do Codex).
  se.abrir.mock.mockImplementation(async x => { aberturas.push(x); aberturaParada('JA-00000001', 'concluida'); return { estado: 'concluida', protocolo: '000123' }; });
  const ab = () => se.consultar(1, 'f', 'IA-WHATSAPP', 'JA-00000001');
  await ciclo();
  assert.equal(ler().integracao, 'revisar');
  assert.equal(ler().idprocess, null);
  assert.equal(ab().estado, 'aguardando_automatica', 'recusa explícita devolve a abertura à espera da origem');
  assert.equal(ab().eventos.at(-1).resultado, 'divergente');
  assert.ok(se.pendentes(1, 'f').some(p => p.protocolo === '000123'), 'o PA segura o chamado');
  let modo = 'divergente';
  t.mock.method(require('../backend/services/agente-local-service'), 'executarSelectNaFonte', async () => {
    if (modo === 'fora') throw new Error('origem fora');
    return linhaOrigem(modo === 'divergente' ? '999999' : '000123');
  });
  // Vários ciclos com a origem ainda divergente e depois fora do ar.
  for (const m of ['divergente', 'divergente', 'fora', 'fora']) {
    modo = m;
    await tarefaWhats(); await ciclo();
    assert.equal(ler().idprocess, null, m);
    assert.equal(avisos.length, 0, m);
    assert.equal(ab().estado, 'aguardando_automatica', m);
  }
  // Origem corrigida: a reconciliação conclui com prova válida e só então liga e avisa.
  modo = 'ok';
  await tarefaWhats();
  assert.equal(ab().estado, 'concluida');
  assert.equal(ler().idprocess, '000123');
  assert.equal(ler().integracao, 'aberta');
  assert.equal(avisos.length, 1);
  await tarefaWhats(); await ciclo();
  assert.equal(avisos.length, 1, 'um único aviso');
  assert.equal(aberturas.length, 1, 'nenhum workflow novo');
});

test('PA4-B: registro antigo "concluida" sem conferência válida não liga nem avisa; volta à reconciliação e só liga com nova prova', async t => {
  await confirmar();
  db.exec("UPDATE jaade_solicitacoes SET integracao='revisar'");
  aberturaParada('JA-00000001', 'concluida', '000123', { comprovada: false });
  let fora = true;
  t.mock.method(require('../backend/services/agente-local-service'), 'executarSelectNaFonte', async () => {
    if (fora) throw new Error('origem fora');
    return linhaOrigem();
  });
  await tarefaWhats();
  assert.equal(ler().idprocess, null);
  assert.equal(avisos.length, 0);
  assert.equal(se.consultar(1, 'f', 'IA-WHATSAPP', 'JA-00000001').estado, 'aguardando_automatica');
  await tarefaWhats();
  assert.equal(ler().idprocess, null, 'origem fora: continua sem vínculo');
  fora = false;
  await tarefaWhats();
  assert.equal(ler().idprocess, '000123');
  assert.equal(avisos.length, 1);
  assert.equal(aberturas.length, 0);
});

test('PA4-B: conclusão com outro solicitante, canal, sem PA ou sem Abrir Chamado é recusada; no WhatsApp o anexo não segura (D-3)', async () => {
  for (const [campo, valor] of [['cduser', '99'], ['canal', 'IA-EMAIL'], ['idslapa', ''], ['aberto', false], ['protocolo', '000999']]) {
    const div = se.divergenciasConclusao({ protocolo: '000123', canal: 'IA-WHATSAPP', cduser: '3', arquivo_nome: 'anexo.png' }, { ...origem, [campo]: valor });
    assert.ok(div.length > 0, campo);
  }
  assert.deepEqual(se.divergenciasConclusao({ protocolo: '000123', canal: 'IA-WHATSAPP', cduser: '3' }, { ...origem, anexos: 0 }), []);
  // D-3: com arquivo enviado e ainda fora do chamado, conclui; o anexo segue com situação própria.
  assert.deepEqual(se.divergenciasConclusao({ protocolo: '000123', canal: 'IA-WHATSAPP', cduser: '3', arquivo_nome: 'anexo.png' }, { ...origem, anexos: 0 }), []);
  // Error.log (IA-EMAIL) continua exigindo o anexo.
  assert.ok(se.divergenciasConclusao({ protocolo: '000123', canal: 'IA-EMAIL', cduser: '3', arquivo_nome: 'ERROR.LOG' }, { ...origem, canal: 'IA-EMAIL', anexos: 0 }).includes('anexo'));
  assert.deepEqual(se.divergenciasConclusao({ protocolo: '000123', canal: 'IA-WHATSAPP', cduser: '3' }, origem), []);
});

// Reauditoria PA4-C (Codex, 19/12/2026): o número só vai ao cliente com a prova local da abertura,
// conferida de novo imediatamente antes do envio. Ausente, divergente ou revogada: nem envio inicial
// nem reenvio, inclusive manual. Com nova prova válida, retoma com a mesma chave de idempotência.
test('PA4-C: aviso que falhou não é reenviado depois da divergência; origem fora segue suspenso; nova prova retoma com a mesma chave', async t => {
  await confirmar();
  aberturaParada('JA-00000001', 'concluida');
  resposta = { sucesso: false, status: 503 };                    // WhatsApp indisponível no primeiro envio
  await tarefaWhats();
  assert.equal(ler().idprocess, '000123');
  assert.equal(ler().aviso, 'pendente');
  assert.equal(avisos.length, 1);
  // Divergência registrada na origem; a reconciliação continua divergente.
  se.registrarDivergencia(1, 'f', 'IA-WHATSAPP', 'JA-00000001', { ...origem, idprocess: '999999' }, ['IDPROCESS do formulário']);
  let modo = 'divergente';
  t.mock.method(require('../backend/services/agente-local-service'), 'executarSelectNaFonte', async () => {
    if (modo === 'fora') throw new Error('origem fora');
    return linhaOrigem(modo === 'divergente' ? '999999' : '000123');
  });
  resposta = { sucesso: true, status: 202 };                     // WhatsApp volta
  const tentativa0 = ler().tentativa_em;
  for (const m of ['divergente', 'divergente', 'fora']) {
    modo = m;
    await tarefaWhats(); await ciclo();
    assert.equal(avisos.length, 1, 'nenhum reenvio: ' + m);
    assert.equal(ler().aviso, 'pendente', 'aviso fica pendente: ' + m);
    assert.equal(ler().idprocess, '000123', 'número preservado para auditoria e deduplicação');
  }
  assert.ok(ler().tentativa_em >= tentativa0, 'a tentativa suspensa gira a fila');
  // Reenvio manual pela tela também é suspenso.
  await fila.executar(1, 'f', 1, { confirmar: true });
  assert.equal(avisos.length, 1, 'reenvio manual suspenso');
  // Nova prova válida: a reconciliação conclui e o mesmo aviso é retomado com a mesma chave.
  modo = 'ok';
  await tarefaWhats();
  assert.equal(se.consultar(1, 'f', 'IA-WHATSAPP', 'JA-00000001').estado, 'concluida');
  assert.equal(ler().aviso, 'enfileirado');
  assert.equal(avisos.length, 2);
  assert.equal(new Set(avisos.map(a => a.idempotencyKey)).size, 1, 'mesma chave de idempotência');
  await tarefaWhats(); await ciclo();
  assert.equal(avisos.length, 2, 'um único aviso entregue');
  assert.equal(aberturas.length, 0, 'nenhuma abertura nova');
});

test('PA4-C: divergência gravada durante a consulta do solicitante cancela o envio', async t => {
  await confirmar();
  aberturaParada('JA-00000001', 'concluida');
  resposta = { sucesso: false, status: 503 };
  await tarefaWhats();
  assert.equal(avisos.length, 1);
  resposta = { sucesso: true, status: 202 };
  // A conferência paralela recusa a conclusão enquanto o aviso consulta o solicitante.
  const pessoa = [{ cduser: '3', iduser: 'mat3', cddepartment: '7', solicitante: 'Ana', email: 'teste@example.org', cliente: 'Teste', documento: '123', area: '52' }];
  clientes.buscar.mock.mockImplementation(async () => {
    se.registrarDivergencia(1, 'f', 'IA-WHATSAPP', 'JA-00000001', { ...origem, canal: 'IA-EMAIL' }, ['canal']);
    return pessoa;
  });
  await ciclo();
  assert.equal(avisos.length, 1, 'nada enviado com a prova revogada no meio');
  assert.equal(ler().aviso, 'pendente');
});

test('PA4-C: prova do aviso exige a mesma empresa, fonte, canal, chave, protocolo e solicitante', async () => {
  await confirmar();
  aberturaParada('JA-00000001', 'concluida');
  const prova = (...a) => se.provaParaAviso(...a).ok;
  assert.equal(prova(1, 'f', 'IA-WHATSAPP', 'JA-00000001', '000123', '3'), true);
  assert.equal(prova(2, 'f', 'IA-WHATSAPP', 'JA-00000001', '000123', '3'), false, 'empresa');
  assert.equal(prova(1, 'g', 'IA-WHATSAPP', 'JA-00000001', '000123', '3'), false, 'fonte');
  assert.equal(prova(1, 'f', 'IA-EMAIL', 'JA-00000001', '000123', '3'), false, 'canal');
  assert.equal(prova(1, 'f', 'IA-WHATSAPP', 'JA-00000002', '000123', '3'), false, 'chave');
  assert.equal(prova(1, 'f', 'IA-WHATSAPP', 'JA-00000001', '000999', '3'), false, 'protocolo');
  assert.equal(prova(1, 'f', 'IA-WHATSAPP', 'JA-00000001', '000123', '99'), false, 'solicitante');
  assert.equal(prova(1, 'f', 'IA-WHATSAPP', 'JA-00000001', '000123', ''), false, 'solicitante ausente');
  // Prova revogada por divergência posterior.
  se.registrarDivergencia(1, 'f', 'IA-WHATSAPP', 'JA-00000001', origem, ['anexo']);
  assert.equal(prova(1, 'f', 'IA-WHATSAPP', 'JA-00000001', '000123', '3'), false, 'revogada');
});

test('PA4-C: solicitação já ligada a uma concluída antiga sem prova não avisa; o saneamento a devolve à reconciliação', async t => {
  await confirmar();
  aberturaParada('JA-00000001', 'concluida', '000123', { comprovada: false });
  // Vínculo antigo já gravado (antes desta versão) e aviso pendente.
  db.exec("UPDATE jaade_solicitacoes SET idprocess='000123', integracao='aberta', aviso='pendente'");
  let fora = true;
  t.mock.method(require('../backend/services/agente-local-service'), 'executarSelectNaFonte', async () => {
    if (fora) throw new Error('origem fora');
    return linhaOrigem();
  });
  const r = await tarefaWhats();
  assert.equal(r.resumo.reconciliacao.rebaixadas, 1, 'já ligada, mas volta à reconciliação');
  assert.equal(se.consultar(1, 'f', 'IA-WHATSAPP', 'JA-00000001').estado, 'aguardando_automatica');
  assert.equal(avisos.length, 0);
  fora = false;
  await tarefaWhats();
  assert.equal(avisos.length, 1, 'só depois da prova válida');
  assert.equal(aberturas.length, 0);
});

test('classificação de módulo percorre tabela via IA e usa padrão quando não encontra nada próximo', async t => {
  await confirmar();
  const aiCfg = require('../backend/services/ai-config-service');
  const aiCli = require('../backend/services/ai-provider-client');
  t.mock.method(clientes, 'catalogoProtheus', async () => ({
    servicos: [{ oid: 's1', nome: 'Apoio nas Rotinas Padrões' }],
    modulos: [
      { nome: 'Fiscal', familia: 'F', papel: 'F' },
      { nome: 'SIGAFIN', familia: 'Financeiro', papel: 'FIN' },
    ],
  }));
  t.mock.method(aiCfg, 'resolverKeysEOrdem', () => ({ keys: { gemini: 'k' }, cfg: { ordem: ['gemini'] } }));
  t.mock.method(aiCli, 'candidatosElegiveis', () => ['gemini']);
  let respostaIA = '{"indice": 1}';
  t.mock.method(aiCli, 'chamarIA', async () => ({ texto: respostaIA }));

  fila._limparMemoIA();
  const p1 = await fila.previa(1, 'f', 1);
  assert.equal(p1.modulo, 'SIGAFIN');

  // Sem nada próximo: IA retorna null e relato genérico sem palavra-chave -> cai no padrão configurado.
  respostaIA = '{"indice": null}';
  fila._limparMemoIA(); // a prévia lembra a resposta da IA por 30 min (bateria real 23/12)
  const p2 = await fila.previa(1, 'f', 1);
  assert.equal(p2.modulo, 'Fiscal');
});

test('envia retorno no WhatsApp para todos os destinatários extras configurados em Clientes e remetentes', async t => {
  const enviadasExtras = [];
  const envio = require('../backend/services/iatalk-envio-service');
  t.mock.method(envio, 'enviarParaPessoas', async (_empresa, pessoas, texto, opcoes) => {
    enviadasExtras.push({ pessoas, texto, opcoes });
    return { destinatarios: pessoas.map(p => ({ nome: p.nome, telefone: p.telefone, mensagemId: 'msg_ok' })) };
  });

  db.prepare(`INSERT OR IGNORE INTO fontes_historicas (id, empresa_id, connection_key, nome, sistema_origem, adapter, ativo, criado_em, atualizado_em)
    VALUES ('f', 1, 'local', 'SE', 'softexpert', 'softexpert-sqlserver', 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`).run();
  db.prepare(`INSERT INTO radar_log_clientes
    (remetente,ambiente,cddepartment,cliente,documento,cduser,iduser,solicitante,email,ativo,destinatarios_whatsapp,empresa_id,fonte_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    '@aprosoja.com.br', '', '7', 'Teste', '123', '3', 'mat3', 'Ana', 'teste@example.org', 1,
    JSON.stringify([
      { nome: 'Renner Viana', telefone: '65999110001', cduser: '160' },
      { nome: 'Maria Silva', telefone: '65999110002', cduser: '161' },
      { nome: 'João Souza', telefone: '5565999110003', cduser: '162' },
    ]),
    1, 'f'
  );

  await confirmar();
  origemPronta(t);
  await ciclo();

  assert.equal(ler().aviso, 'enfileirado');
  assert.equal(avisos.length, 1);
  assert.equal(enviadasExtras.length, 1);
  assert.equal(enviadasExtras[0].pessoas.length, 3);
  assert.deepEqual(
    enviadasExtras[0].pessoas.map(p => p.nome),
    ['Renner Viana', 'Maria Silva', 'João Souza']
  );
  assert.match(enviadasExtras[0].texto, /000123/);
  assert.match(enviadasExtras[0].texto, /JA-00000001/);
});

test('gera assunto curto (<= 120 chars) para relato longo mantendo descrição completa e encaminha anexo .log.txt ao SoftExpert', async t => {
  const envio = require('../backend/services/iatalk-envio-service');
  t.mock.method(envio, 'baixarMidia', async (_empresa, midiaId) => ({
    nome: 'error.log.txt', mime: 'text/plain', conteudo: Buffer.from('FATAL ERROR LINE 42'),
  }));
  t.mock.method(envio, 'enviarParaPessoas', async (_e, pessoas) => ({
    destinatarios: pessoas.map(p => ({ nome: p.nome, telefone: p.telefone, mensagemId: 'msg_x' })),
  }));

  const relatoLongo = 'Atualmente quando vou acessar o relatório gerencial de fechamento financeiro no módulo de estoque do Protheus o sistema aborta com erro de memória e fecha a sessão do usuário impedindo a conferência diária dos saldos.';
  const ctx = {
    empresa: 1, aplicacao: 'a', canal: 'c', conversa: 'cv', contato: 'ct',
    responsavel_versao: 1, evento: 'ev_longo', texto: relatoLongo,
    midia: { id: 'mid_log_1', nome: 'error.log.txt', mime: 'text/plain' },
  };
  const r = {
    rascunhoVersao: 1,
    dadosConhecidos: { sistema: 'TOTVS Protheus', ambiente: 'producao', relato: relatoLongo },
    respostaTexto: 'Resumo',
    proximoPasso: 'apresentar_previa_para_confirmacao',
  };
  await solicitacoes.registrar(ctx, identidade, r);
  await solicitacoes.registrar({ ...ctx, evento: 'ev_conf', texto: 'sim' }, identidade, { ...r, proximoPasso: 'confirmar_registro_local' });

  const p = await fila.previa(1, 'f', 1);
  assert.ok(p.titulo.length <= 120, `titulo muito longo: ${p.titulo.length}`);
  assert.ok(p.descricao.includes(relatoLongo));
  assert.equal(p.arquivo, 'error.log.txt');

  await ciclo();
  assert.equal(aberturas.length, 1);
  assert.ok(aberturas[0].campos.texto31.length <= 120);
  assert.equal(aberturas[0].arquivo.nome, 'error.log.txt');
  assert.equal(aberturas[0].arquivo.conteudo.toString(), 'FATAL ERROR LINE 42');
});
// Bateria real 23/12: a IA respondia título diferente a cada chamada e o botão recusava ("Confira a prévia atualizada").
test('botão Integrar SE: título e módulo da IA ficam iguais entre a prévia e a confirmação', async t => {
  const aiCfg = require('../backend/services/ai-config-service');
  const aiCli = require('../backend/services/ai-provider-client');
  fila._limparMemoIA();
  t.mock.method(aiCfg, 'resolverKeysEOrdem', () => ({ keys: { gemini: 'k' }, cfg: { ordem: ['gemini'] } }));
  t.mock.method(aiCli, 'candidatosElegiveis', () => ['gemini']);
  let n = 0;
  t.mock.method(aiCli, 'chamarIA', async (_k, _c, system) => ({ texto: /assunto/.test(system) ? 'Assunto gerado número ' + (++n) : '{"indice": null}' }));
  const relatoLongo = 'Ao emitir a nota de saída no faturamento aparece erro de validação e a nota não é gerada; o usuário tenta de novo e o erro se repete em todas as filiais da empresa.';
  const ctx = { empresa: 1, aplicacao: 'a', canal: 'c', conversa: 'cv', contato: 'ct', responsavel_versao: 1, evento: 'ev_memo', texto: relatoLongo };
  const r = { rascunhoVersao: 1, dadosConhecidos: { sistema: 'TOTVS Protheus', ambiente: 'producao', relato: relatoLongo }, respostaTexto: 'Resumo', proximoPasso: 'apresentar_previa_para_confirmacao' };
  await solicitacoes.registrar(ctx, identidade, r);
  await solicitacoes.registrar({ ...ctx, evento: 'ev_memo_conf', texto: 'sim' }, identidade, { ...r, proximoPasso: 'confirmar_registro_local' });
  const p = await fila.previa(1, 'f', 1);
  assert.equal(p.titulo, 'Assunto gerado número 1');
  await fila.executar(1, 'f', 1, { confirmar: true, assinatura: p.assinatura });
  assert.equal(aberturas.length, 1, 'abriu com a assinatura da prévia');
  assert.equal(aberturas[0].campos.texto31, 'Assunto gerado número 1');
});
// Botão "Integrar SE" independe do job (decisão do usuário, 19/12/2026): só a chave da empresa e o módulo padrão.
test('botão manual abre e avisa com o job de abertura desligado e a Jaade em Simulação',async()=>{
  cfg.aberturaWhatsapp=false;cfg.modo='simulacao';cfg.ativo=false;cfg.intervaloMinutos=0;
  await confirmar();
  await ciclo();
  assert.equal(aberturas.length,0,'job não abre');
  const p=await fila.previa(1,'f',1);
  await fila.executar(1,'f',1,{confirmar:true,assinatura:p.assinatura});
  assert.equal(aberturas.length,1,'botão abre');
  assert.equal(ler().idprocess,'000123');
  assert.equal(avisos.length,1,'número enviado ao cliente');
});
test('botão Integrar SE abre com a chave da empresa desligada; o job, não',async()=>{
  se.habilitada.mock.mockImplementation(()=>false);
  // Sem a chave, a confirmação do cliente já sai no texto do modo manual (sem "fila para abrir").
  const msg=await (async()=>{cfg.aberturaWhatsapp=false;try{return await confirmar();}finally{cfg.aberturaWhatsapp=true;}})();
  assert.match(String(msg),/Logo você receberá o número do chamado/);
  await ciclo();
  assert.equal(aberturas.length,0,'job não abre');
  const p=await fila.previa(1,'f',1);
  await fila.executar(1,'f',1,{confirmar:true,assinatura:p.assinatura});
  assert.equal(aberturas.length,1,'botão abre sem a chave');
  assert.equal(aberturas[0].manual,true,'motor recebe o modo manual');
  assert.equal(ler().idprocess,'000123');
});

// 24/12 (teste real 037579): o número do chamado encerra a conversa da Jaade no IA Talk.
test('24/12: número do chamado entregue encerra a conversa no IA Talk; falha no encerramento não desfaz o aviso',async t=>{
  await confirmar();
  const p=await fila.previa(1,'f',1);
  const encerramentos=[];
  const transporte=t.mock.method(require('../backend/services/iatalk-envio-service'),'criarTransporteJaade',()=>({
    enviarResposta:async x=>{avisos.push(x);return {sucesso:true,status:202};},
    encerrarConversa:async x=>{encerramentos.push(x);return {sucesso:true,status:200};}}));
  await fila.executar(1,'f',1,{confirmar:true,assinatura:p.assinatura});
  assert.equal(ler().aviso,'enfileirado');
  assert.equal(avisos.length,1);
  assert.match(avisos[0].texto,/O número é 000123/);
  assert.match(avisos[0].texto,/Este atendimento foi encerrado/);
  assert.equal(encerramentos.length,1);
  assert.equal(encerramentos[0].idempotencyKey,'encerrar-f-1');
  assert.equal(encerramentos[0].responsavel_versao,avisos[0].responsavel_versao);
  assert.equal(encerramentos[0].conversa,avisos[0].conversa);
  assert.match(encerramentos[0].motivo,/Chamado 000123 aberto no SoftExpert pela Jaade \(JA-00000001\)/);
  assert.equal(transporte.mock.callCount()>=2,true);
});
test('24/12: encerramento recusado pelo IA Talk mantém o aviso entregue (conversa segue aberta)',async t=>{
  await confirmar();
  const p=await fila.previa(1,'f',1);
  t.mock.method(require('../backend/services/iatalk-envio-service'),'criarTransporteJaade',()=>({
    enviarResposta:async x=>{avisos.push(x);return {sucesso:true,status:202};},
    encerrarConversa:async()=>{throw new Error('Talk fora');}}));
  await fila.executar(1,'f',1,{confirmar:true,assinatura:p.assinatura});
  assert.equal(ler().aviso,'enfileirado');
  assert.equal(avisos.length,1);
});

test('seis solicitações no mesmo disparo geram dois lotes e falhas aguardam a contingência',async t=>{
  const eventos=t.mock.method(require('../backend/services/jaade-abertura-imediata'),'solicitar',()=>{});
  await confirmar();
  const inserir=db.prepare("INSERT INTO jaade_solicitacoes(empresa,fonte,escopo,inicio,evento,estado,versao,criado,atualizado,integracao,conteudo) SELECT empresa,fonte,?,?,?,estado,versao,criado,atualizado,integracao,conteudo FROM jaade_solicitacoes LIMIT 1");
  for(let i=1;i<=5;i++) inserir.run('teste'+i,'inicio'+i,'evento'+i);
  t.mock.method(se,'abrir',async()=>{throw Error('indisponível');});
  for(const esperado of [5,1,0]){
    const r=await fila.ciclo(1,'f',()=>true,{imediato:true});
    assert.equal(r.falhas,esperado);
  }
  assert.equal(eventos.mock.calls.length,2);
  assert.equal(db.prepare("SELECT count(*) n FROM jaade_solicitacoes WHERE integracao='revisar'").get().n,6);
});

test('classificação de serviço usa IA quando encontra no catálogo e usa padrão configurado quando IA retorna null', async t => {
  const aiCfg = require('../backend/services/ai-config-service');
  const aiCli = require('../backend/services/ai-provider-client');
  t.mock.method(aiCfg, 'resolverKeysEOrdem', () => ({ keys: { gemini: 'k' }, cfg: {} }));
  t.mock.method(aiCli, 'candidatosElegiveis', () => ['gemini']);
  t.mock.method(clientes, 'modulosSoftexpert', async () => ({
    modulos: [{ nome: 'Workflow', familia: '' }, { nome: 'Documento', familia: '' }],
    servicos: [
      { oid: 'srv-duvida', nome: 'Dúvidas Sitêmicas', nivel: '1', sla: 'Normal', horas: 16 },
      { oid: 'srv-critico', nome: 'Erro Crítico', nivel: '2', sla: 'Alto', horas: 8 },
      { oid: 'srv-medio', nome: 'Erro Médio ou de Menor Impacto', nivel: '3', sla: 'Médio', horas: 12 },
    ],
  }));
  t.mock.method(clientes, 'servicoPorOid', async (_e, _f, oid) => ({
    oid, nome: oid === 'servico-se' ? 'Erro Médio ou de Menor Impacto' : 'Serviço', nivel: '3', sla: 'Médio', horas: 12,
  }));

  // 1) IA identifica módulo e serviço específicos no catálogo do SoftExpert.
  t.mock.method(aiCli, 'chamarIA', async (keys, cfgAi, system) => {
    if (system.includes('serviço')) return { texto: '{"indice": 0}' };
    return { texto: '{"indice": 1}' };
  });
  const ctx1 = { empresa: 1, aplicacao: 'a', canal: 'c', conversa: 'cv', contato: 'ct', responsavel_versao: 1, evento: 'x', texto: 'Dúvida' };
  const r1 = { rascunhoVersao: 1, dadosConhecidos: { sistema: 'SoftExpert', ambiente: 'producao', relato: 'Como faço para configurar o fluxo de documento?' }, respostaTexto: 'Resumo', proximoPasso: 'apresentar_previa_para_confirmacao' };
  await solicitacoes.registrar(ctx1, identidade, r1);
  await solicitacoes.registrar({ ...ctx1, evento: 'y', texto: 'sim' }, identidade, { ...r1, proximoPasso: 'confirmar_registro_local' });
  const p1 = await fila.previa(1, 'f', 1);
  assert.equal(p1.modulo, 'Documento');
  assert.equal(p1.servico, 'Dúvidas Sitêmicas');
  assert.match(p1.descricao, /serviço \*\*Dúvidas Sitêmicas\*\* também foi identificado automaticamente/);

  // 2) IA não identifica serviço (retorna null) -> aplica serviço padrão do SoftExpert (cfg.aberturaServicoPadraoSe).
  t.mock.method(aiCli, 'chamarIA', async () => ({ texto: '{"indice": null}' }));
  db.prepare("INSERT INTO jaade_talk_responsaveis VALUES(1,'a','c','cv2',1,'jaade')").run();
  const ctx2 = { empresa: 1, aplicacao: 'a', canal: 'c', conversa: 'cv2', contato: 'ct2', responsavel_versao: 1, evento: 'x2', texto: 'Ajuda' };
  const r2 = { rascunhoVersao: 1, dadosConhecidos: { sistema: 'SoftExpert', ambiente: 'producao', relato: 'Preciso de ajuda com um comportamento estranho.' }, respostaTexto: 'Resumo', proximoPasso: 'apresentar_previa_para_confirmacao' };
  await solicitacoes.registrar(ctx2, identidade, r2);
  await solicitacoes.registrar({ ...ctx2, evento: 'y2', texto: 'sim' }, identidade, { ...r2, proximoPasso: 'confirmar_registro_local' });
  const p2 = await fila.previa(1, 'f', 2);
  assert.equal(p2.modulo, 'Workflow');
  assert.equal(p2.servico, 'Erro Médio ou de Menor Impacto');
  assert.match(p2.descricao, /Foi aplicado o serviço padrão \(\*\*Erro Médio ou de Menor Impacto\*\*\)/);
});
test('Serviço Protheus: U_ passa pela IA, chamadas concorrentes compartilham resultado e o catálogo é revalidado', async t=>{
  fila._limparMemoIA();
  await confirmar(()=>{},'Falha na rotina U_TESTE()');
  const ai=require('../backend/services/ai-provider-client');
  t.mock.method(require('../backend/services/ai-config-service'),'resolverKeysEOrdem',()=>({keys:{},cfg:{}}));
  t.mock.method(ai,'candidatosElegiveis',()=>['teste']);
  let chamadas=0;
  t.mock.method(ai,'chamarIA',async (_k,_c,system,user)=>{
    if(!system.includes('serviço')) return {texto:'{"indice":null}'};
    chamadas++;
    assert.match(JSON.parse(user).relato,/U_TESTE/);
    await new Promise(ok=>setTimeout(ok,10));
    return {texto:'{"indice":0}'};
  });
  const servicos=[{oid:'ia',nome:'Selecionado',nivel:'1',sla:'FSW',horas:8}];
  t.mock.method(clientes,'catalogoProtheus',async (_e,_f,op)=>{
    assert.equal(op.triagemWhatsapp,true);
    return {modulos:[{...cfg.aberturaModuloPadrao,papel:'F'}],servicos};
  });
  const [a,b]=await Promise.all([fila.previa(1,'f',1),fila.previa(1,'f',1)]);
  assert.equal(chamadas,1);
  assert.equal(a.servico,'Selecionado');
  assert.equal(a.assinatura,b.assinatura);
  servicos.length=0;
  await assert.rejects(fila.executar(1,'f',1,{confirmar:true,assinatura:a.assinatura}),/prévia/);
  assert.equal(aberturas.length,0);
  assert.equal((await fila.previa(1,'f',1)).servico,'Serviço');
});

test('Sem serviço configurado não oferece fila. Respostas inválidas usam apenas o padrão válido',async t=>{
  await confirmar();
  const padrao=cfg.aberturaServicoPadrao;
  cfg.aberturaServicoPadrao=null;
  assert.equal(fila.intervalo(1,'f'),null);
  await assert.rejects(fila.previa(1,'f',1),/Configure o serviço/);
  cfg.aberturaServicoPadrao=padrao;
  const ai=require('../backend/services/ai-provider-client');
  t.mock.method(require('../backend/services/ai-config-service'),'resolverKeysEOrdem',()=>({keys:{},cfg:{}}));
  t.mock.method(ai,'candidatosElegiveis',()=>['teste']);
  const s={oid:'ia',nome:'Escolha IA',nivel:'2',sla:'N',horas:8};
  t.mock.method(clientes,'catalogoProtheus',async()=>({modulos:[{...cfg.aberturaModuloPadrao,papel:'F'}],servicos:[s]}));
  let texto;
  t.mock.method(ai,'chamarIA',async()=>({texto}));
  for(texto of ['x {"indice":0}','{"indice":-1}','{"indice":1}','{"indice":0,"extra":1}','{"indice":"0"}','{"indice":0,"indice":0}']){
    fila._limparMemoIA();
    assert.equal((await fila.previa(1,'f',1)).servico,'Serviço');
  }
  s.nivel='x'; texto='{"indice":0}';
  fila._limparMemoIA();
  t.mock.method(clientes,'servicoPorOid',async()=>({...s,oid:padrao.oid,horas:Infinity}));
  await assert.rejects(fila.previa(1,'f',1),/SLA/);
});

test('A prévia de retomada exibe os campos da reserva e dispensa reclassificação',async t=>{
  await confirmar();
  aberturaParada('JA-00000001','indeterminada');
  db.prepare('UPDATE softexpert_aberturas SET dados_json=?').run(JSON.stringify({cduser:'3',oidservico:'r',servicos:'Reservado',md:'Fiscal'}));
  t.mock.method(clientes,'catalogoProtheus',()=>assert.fail('Reclassificação'));
  assert.equal((await fila.previa(1,'f',1)).servico,'Reservado');
});
test('Recusa sem protocolo não envia uma segunda abertura na mesma execução',async t=>{
  await confirmar();
  const abrir=t.mock.method(se,'abrir',async()=>({estado:'recusada'}));
  await ciclo();
  assert.equal(abrir.mock.callCount(),1);
  assert.equal(ler().integracao,'revisar');
  assert.match(ler().erro,/recusada/);
});

test('Módulo inválido e falha do provedor não contaminam a próxima prévia',async t=>{
  fila._limparMemoIA();
  await confirmar(()=>{},'Preciso de suporte');
  const ai=require('../backend/services/ai-provider-client');
  t.mock.method(require('../backend/services/ai-config-service'),'resolverKeysEOrdem',()=>({keys:{},cfg:{}}));
  t.mock.method(ai,'candidatosElegiveis',()=>['teste']);
  t.mock.method(clientes,'catalogoProtheus',async()=>({
    modulos:[{...cfg.aberturaModuloPadrao,papel:'F'},{nome:'Outro',familia:'X',papel:'X'}],
    servicos:[{oid:'novo',nome:'Novo',sla:'A',nivel:'1',horas:4}]}));
  let falha=true;
  t.mock.method(ai,'chamarIA',async (_k,_c,system,user)=>{
    if(system.includes('serviço')){
      if(falha) throw Error('timeout');
      return {texto:'{"indice":0}'};
    }
    if(!JSON.parse(user).modulos) throw Error('Formato inválido');
    return {texto:falha?'texto {"indice":1}':'{"indice":1}'};
  });
  const antes=await fila.previa(1,'f',1);
  assert.deepEqual([antes.modulo,antes.servico],['Fiscal','Serviço']);
  falha=false;
  const depois=await fila.previa(1,'f',1);
  assert.deepEqual([depois.modulo,depois.servico],['Outro','Novo']);
  assert.notEqual(antes.assinatura,depois.assinatura);
});
