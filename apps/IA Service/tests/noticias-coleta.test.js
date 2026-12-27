const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const database = require('../backend/database');
const db = new Database(':memory:');
for (const v of [73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 97, 98, 101, 102]) db.exec(require('../backend/database/migrations').find(m => m.version === v).sql);
database.getDB = () => db;
const fontes = require('../backend/repositories/noticias-fontes-repository');
// Cenários antigos de envio usam páginas sem data: autorizam explicitamente essa fonte.
const criarFonteOriginal = fontes.criar;
fontes.criar = (empresa,dados) => criarFonteOriginal(empresa,{enviarSemData:true,...dados});
const coleta = require('../backend/services/noticias-coleta-service');
const agenda = require('../backend/services/noticias-agenda-service');
const horarios = require('../backend/services/noticias-horarios');
const cargaInicial = require('../backend/services/noticias-carga-inicial');

test('horário de publicação preserva fuso e não inventa hora para datas isoladas',()=>{
  const {extrairDataHora}=require('../backend/services/noticias-data-publicacao');
  assert.equal(extrairDataHora('2026-12-10T09:30:00-04:00'),'2026-12-10T09:30:00-04:00');
  assert.equal(extrairDataHora('2026-12-10T09:30'),'2026-12-10T09:30');
  assert.equal(extrairDataHora('2026-12-10'),null);
  assert.equal(extrairDataHora('Thu, 10 Dec 2026 14:30:00 GMT'),'2026-12-10T14:30:00.000Z');
  assert.equal(extrairDataHora('2026-12-10T28:30:00Z'),null);
  const a=coleta.artigo('<meta property="article:published_time" content="2026-12-10T09:30:00-04:00"><h1>Notícia</h1>','https://example.com/');
  assert.equal(a.publicadaEm,'2026-12-10');assert.equal(a.publicadaDataHora,'2026-12-10T09:30:00-04:00');
  const atualizada=coleta.artigo('<time class="updated" datetime="2026-12-10T09:30:00Z"></time><h1>Notícia</h1>','https://example.com/');
  assert.equal(atualizada.publicadaEm,'2026-12-10');assert.equal(atualizada.publicadaDataHora,null);
  const feed=require('../backend/services/noticias-feed-service');
  const apenasAtualizada=feed.extrairItens(JSON.stringify({items:[{url:'https://example.com/a',title:'A',updated_at:'2026-12-10T11:00:00Z'}]}),'https://example.com/')[0];
  assert.equal(apenasAtualizada.publicadaEm,'2026-12-10');assert.equal(apenasAtualizada.publicadaDataHora,null);
});

test('listas do IA Service só aceitam números ativos da empresa e mantêm isolamento',()=>{
  const listas=require('../backend/services/listas-destinatarios-service'), numeros=require('../../IAHUB/backend/platform-numeros-ia-service'), original=numeros.listar;
  numeros.listar=empresa=>empresa===14001?[{id:'p1',nome:'Ana',numero:'5565999999999',situacao:'ativo'},{id:'p2',nome:'Bia',situacao:'inativo'}]:[{id:'p3',nome:'Outra',situacao:'ativo'}];
  try {
    const l=listas.salvar(14001,null,{nome:'Suporte',descricao:'',ativa:true,membros:['p1']});
    assert.equal(l.membros[0].nome,'Ana');assert.equal(listas.gruposPorPessoa(14001).p1[0].nome,'Suporte');
    assert.throws(()=>listas.obter(14002,l.id),/não encontrada/);
    assert.throws(()=>listas.salvar(14001,null,{nome:'Inválida',ativa:true,membros:['p3']}),/desta empresa/);
    assert.throws(()=>listas.salvar(14001,null,{nome:'Inválida',ativa:true,membros:['p2']}),/ativos/);
    assert.throws(()=>listas.salvar(14001,null,{nome:'suporte',ativa:true,membros:[]}),/Já existe/);
    assert.equal(listas.obter(14001,l.id).membros.length,1);
  } finally {numeros.listar=original;}
});

test('exclusão de grupo impede remoção em uso e respeita empresa e histórico',()=>{
  const listas=require('../backend/services/listas-destinatarios-service'),svc=require('../backend/services/noticias-agendas-service'),numeros=require('../../IAHUB/backend/platform-numeros-ia-service'),original=numeros.listar,empresa=14012;
  numeros.listar=e=>e===empresa?[{id:'ana',nome:'Ana',numero:'5565999999999',situacao:'ativo'}]:[];
  try{
    const grupo=listas.salvar(empresa,null,{nome:'Suporte',ativa:true,membros:['ana']});
    assert.throws(()=>listas.excluir(empresa+1,grupo.id),e=>e.status===404);
    const agenda=svc.salvar(empresa,null,{nome:'Agenda suporte',ativa:false,tipo:'intervalo',intervaloMinutos:60,timezone:'America/Manaus',horario:{},grupos:[`svc:${grupo.id}`],talkGrupos:[],talkModelo:true,destinatarios:[]});
    const exec=db.prepare("INSERT INTO noticias_agenda_execucoes (empresa_id,agenda_id,inicio,situacao,resumo) VALUES (?,?,?,'concluida','histórico')").run(empresa,agenda.id,'2026-12-01');
    assert.throws(()=>listas.excluir(empresa,grupo.id),e=>e.status===409&&e.message.includes('Agenda suporte'));
    assert.equal(listas.obter(empresa,grupo.id).membros.length,1);
    svc.excluir(empresa,agenda.id);listas.excluir(empresa,grupo.id);
    assert.equal(listas.listar(empresa).length,0);assert.equal(db.prepare('SELECT resumo FROM noticias_agenda_execucoes WHERE id=?').get(exec.lastInsertRowid).resumo,'histórico');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM svc_listas_destinatarios_membros WHERE empresa_id=? AND lista_id=?').get(empresa,grupo.id).n,0);
  }finally{numeros.listar=original;}
});

test('agenda envia listas do IA Service uma vez por pessoa e identifica a lista no histórico',async()=>{
  const listas=require('../backend/services/listas-destinatarios-service'), svc=require('../backend/services/noticias-agendas-service'), numeros=require('../../IAHUB/backend/platform-numeros-ia-service'), original=numeros.listar, empresa=14010;
  numeros.listar=e=>e===empresa?[{id:'ana',nome:'Ana',numero:'5565999999999',situacao:'ativo'},{id:'bia',nome:'Bia',numero:'5565888888888',situacao:'ativo'}]:[];
  try {
    const grupo=listas.salvar(empresa,null,{nome:'Suporte',ativa:true,membros:['ana','bia']});
    const fonte=fontes.criar(empresa,{sistema:'SoftExpert',nome:'Fonte teste',url:'https://listas.example/',ativa:true});
    const agenda=svc.salvar(empresa,null,{nome:'Avisos',ativa:true,tipo:'intervalo',intervaloMinutos:60,timezone:'America/Manaus',horario:{},grupos:[`svc:${grupo.id}`],talkGrupos:[],talkModelo:true,destinatarios:[{id:'ana',nome:'Ana',telefone:'5565999999999'}]});
    await coleta.executar(empresa,fonte.id,{buscar:async()=>({raw:'<h1>Notícia da lista</h1><article>'+('Atualização relevante do sistema. '.repeat(15))+'</article>'})});
    const pendentes=db.prepare('SELECT destino,listas_origem_json FROM noticias_agenda_envios WHERE empresa_id=? AND agenda_id=?').all(empresa,agenda.id);
    assert.equal(pendentes.length,2);assert.ok(pendentes.every(p=>JSON.parse(p.listas_origem_json)[0].nome==='Suporte'));
    fontes.alterarSituacao(empresa,fonte.id,false);
    const enviados=[];await svc.executar(empresa,agenda.id,{enviarModelo:async(_e,d)=>{enviados.push(d.numero);return {mensagemId:'msg_'+enviados.length};},consultar:async()=>({})});
    assert.deepEqual(enviados.sort(),['+5565888888888','+5565999999999']);
    const detalhes=db.prepare('SELECT destinatario FROM noticias_agenda_execucao_entregas WHERE empresa_id=? AND agenda_id=? AND tipo=?').all(empresa,agenda.id,'pessoa_lista');
    assert.equal(detalhes.length,2);assert.ok(detalhes.every(x=>x.destinatario.includes('Suporte')));
  } finally {numeros.listar=original;}
});

test('lista desligada antes do envio cancela a pendência e explica o motivo',async()=>{
  const listas=require('../backend/services/listas-destinatarios-service'),svc=require('../backend/services/noticias-agendas-service'),numeros=require('../../IAHUB/backend/platform-numeros-ia-service'),original=numeros.listar,empresa=14011;
  numeros.listar=e=>e===empresa?[{id:'ana',nome:'Ana',numero:'5565999999999',situacao:'ativo'}]:[];
  try {
    const lista=listas.salvar(empresa,null,{nome:'Equipe',ativa:true,membros:['ana']}),fonte=fontes.criar(empresa,{sistema:'SoftExpert',nome:'Fonte',url:'https://grupos-inativos.example/',ativa:true});
    const agenda=svc.salvar(empresa,null,{nome:'Agenda',ativa:true,tipo:'intervalo',intervaloMinutos:60,timezone:'America/Manaus',horario:{},grupos:[`svc:${lista.id}`],talkGrupos:[],talkModelo:true,destinatarios:[]});
    await coleta.executar(empresa,fonte.id,{buscar:async()=>({raw:'<h1>Notícia</h1><article>'+('Conteúdo importante. '.repeat(15))+'</article>'})});
    listas.salvar(empresa,lista.id,{nome:'Equipe',ativa:false,membros:['ana']});fontes.alterarSituacao(empresa,fonte.id,false);
    let chamadas=0;const resultado=await svc.executar(empresa,agenda.id,{enviarModelo:async()=>{chamadas++;},consultar:async()=>({})});
    assert.equal(chamadas,0);assert.ok(resultado.observacoes.some(x=>x.includes('desligada')));
    assert.equal(db.prepare('SELECT situacao FROM noticias_agenda_envios WHERE empresa_id=? AND agenda_id=?').get(empresa,agenda.id).situacao,'cancelado');
  } finally {numeros.listar=original;}
});

test('busca e inclusão de fontes ignoram duplicatas da empresa e preservam isolamento',async()=>{
  const empresa=12991, pesquisa=require('../backend/services/technical-research-service'), config=require('../backend/services/ai-config-service');
  const origPesquisa=pesquisa.pesquisar, origConfig=config.resolverConfigPesquisa;
  fontes.criar(empresa,{sistema:'SoftExpert Suite',nome:'Existente',url:'https://example.com/boletins/',ativa:true});
  fontes.criar(empresa+1,{sistema:'SoftExpert Suite',nome:'Outra empresa',url:'https://example.com/nova',ativa:true});
  pesquisa.pesquisar=async()=>({configurado:true,resultados:[{titulo:'Existente',url:'https://example.com/boletins'},{titulo:'Nova',url:'https://example.com/nova/'},{titulo:'Repetida',url:'https://example.com/nova#top'},{titulo:'Insegura',url:'http://example.com/fonte'}]});
  config.resolverConfigPesquisa=()=>({});
  try {
    const rotas=new Map(),app={};for(const m of ['get','post','put','delete'])app[m]=(url,...hs)=>rotas.set(`${m} ${url}`,hs);require('../backend/routes/noticias-routes')(app);
    async function chamar(rota,body){let status=200,corpo;const req={svcEmpresaId:empresa,session:{role:'admin'},body},res={status(n){status=n;return this;},json(v){corpo=v;return this;}},hs=rotas.get(rota);await hs[hs.length-1](req,res);return {status,corpo};}
    const resultado=await chamar('post /api/ia-service/noticias/fontes/buscar',{sistema:'SoftExpert Suite'});
    assert.equal(resultado.status,200);assert.deepEqual(resultado.corpo.fontes.map(f=>f.url),['https://example.com/nova']);
    const salvo=await chamar('post /api/ia-service/noticias/fontes/adicionar-encontradas',{sistema:'SoftExpert Suite',fontes:[...resultado.corpo.fontes,{nome:'Duplicada',url:'https://example.com/boletins'}]});
    assert.deepEqual(salvo.corpo,{incluidos:1,repetidos:1});const criada=fontes.listar(empresa).find(f=>f.url==='https://example.com/nova');assert.equal(criada.ativa,0);assert.equal(criada.enviar_sem_data,0);
  } finally {pesquisa.pesquisar=origPesquisa;config.resolverConfigPesquisa=origConfig;}
});

test('descobre e cadastra fontes técnicas de um sistema novo pelo nome e pelo site do fornecedor', async () => {
  const empresa = 12993;
  const pesquisa = require('../backend/services/technical-research-service');
  const config = require('../backend/services/ai-config-service');
  const pesquisar = pesquisa.pesquisar, resolver = config.resolverConfigPesquisa, resolverIA = config.resolverKeysEOrdem;
  const consultas = [];
  pesquisa.pesquisar = async ({ aprofundamento }) => {
    consultas.push(aprofundamento.consultas);
    return { configurado: true, resultados: [
      { url: 'https://acme.status.example/', titulo: 'Status do Acme ERP' },
      { url: 'https://suporte.acme.example/releases/', titulo: 'Notas de versão do Acme ERP' },
      { url: 'https://www.acme.example/noticias/uma-noticia-especifica', titulo: 'Artigo individual' },
      { url: 'https://www.acme.example/demo', titulo: 'Solicite uma demonstração' },
      { url: 'https://www.linkedin.com/company/acme/', titulo: 'Boletins da Acme' },
    ] };
  };
  config.resolverConfigPesquisa = () => ({});
  config.resolverKeysEOrdem = () => ({ keys: {}, cfg: {} });
  try {
    const rotas = new Map(), app = {};
    for (const metodo of ['get', 'post', 'put', 'delete']) app[metodo] = (url, ...handlers) => rotas.set(url, handlers);
    require('../backend/routes/noticias-routes')(app);
    async function chamar(rota, body) {
      const handlers = rotas.get('/api/ia-service/noticias/fontes/' + rota);
      const req = { svcEmpresaId: empresa, session: { role: 'admin' }, body };
      let status = 200, resposta;
      const res = { status(codigo) { status = codigo; return this; }, json(valor) { resposta = valor; return this; } };
      await handlers.at(-1)(req, res);
      return { status, resposta };
    }
    assert.equal((await chamar('buscar', { sistema: 'Acme ERP', siteFornecedor: 'https://user@acme.example/' })).status, 400);
    const semSite = await chamar('buscar', { sistema: 'Acme ERP' });
    assert.equal(semSite.status, 200);
    assert.equal(semSite.resposta.fontes.length, 2);
    assert.ok(consultas[0].every(q => q.includes('"Acme ERP"') && !q.includes('site:')));
    const comSite = await chamar('buscar', { sistema: 'Acme ERP ', siteFornecedor: 'https://www.acme.example/produtos' });
    assert.equal(comSite.status, 200);
    assert.ok(consultas[1].some(q => q.startsWith('site:acme.example "Acme ERP"')));
    assert.deepEqual(comSite.resposta.fontes.map(f => [f.url, !!f.noSiteInformado]), [
      ['https://suporte.acme.example/releases', true], ['https://acme.status.example/', false]
    ]);
    const inclusao = await chamar('adicionar-encontradas', { sistema: 'Acme ERP', fontes: comSite.resposta.fontes });
    assert.deepEqual(inclusao.resposta, { incluidos: 2, repetidos: 0 });
    assert.ok(fontes.listar(empresa).every(f => f.sistema === 'Acme ERP' && !f.ativa && !f.enviar_sem_data));
    assert.deepEqual(fontes.listar(empresa + 1), []);
  } finally {
    pesquisa.pesquisar = pesquisar;
    config.resolverConfigPesquisa = resolver;
    config.resolverKeysEOrdem = resolverIA;
  }
});

test('busca de fontes lista ERPs do catálogo e sistemas de notícias da empresa atual', async () => {
  const empresa = 12997;
  fontes.criar(empresa, { sistema: 'Sistema local', nome: 'Boletins', url: 'https://local.example/boletins' });
  const antiga = fontes.criar(empresa, { sistema: 'SoftExpert', nome: 'Documentação', url: 'https://local.example/docs' });
  const sankhya = fontes.criar(empresa, { sistema: 'SANKHYA', nome: 'Atualizações', url: 'https://local.example/sankhya' });
  assert.equal(antiga.sistema, 'SoftExpert Suite');
  assert.equal(sankhya.sistema, 'Sankhya');
  db.prepare('UPDATE noticias_fontes SET sistema=? WHERE id=?').run('SoftExpert', antiga.id);
  db.prepare('UPDATE noticias_fontes SET sistema=? WHERE id=?').run('SANKHYA', sankhya.id);
  fontes.criar(empresa + 1, { sistema: 'Sistema de outra empresa', nome: 'Notícias', url: 'https://outra.example/' });
  const app = {};
  const rotas = new Map();
  for (const metodo of ['get', 'post', 'put', 'delete']) app[metodo] = (url, ...handlers) => rotas.set(`${metodo} ${url}`, handlers);
  require('../backend/routes/noticias-routes')(app);
  const handlers = rotas.get('get /api/ia-service/noticias/fontes/sistemas');
  let sistemas;
  const req = { svcEmpresaId: empresa, session: { role: 'admin' } };
  const res = { set() { return this; }, json(valor) { sistemas = valor; return this; } };
  await handlers.at(-1)(req, res);
  assert.ok(sistemas.includes('Sankhya'));
  assert.ok(sistemas.includes('TOTVS Protheus'));
  assert.equal(sistemas.filter(nome => nome === 'SoftExpert Suite').length, 1);
  assert.ok(!sistemas.includes('SoftExpert'));
  assert.ok(!sistemas.includes('SANKHYA'));
  assert.equal(fontes.listar(empresa).find(f => f.id === antiga.id).sistema, 'SoftExpert Suite');
  assert.deepEqual(fontes.catalogoSistemas(empresa).originais(['Sankhya']), ['SANKHYA']);
  assert.ok(sistemas.includes('Sistema local'));
  assert.ok(!sistemas.includes('Sistema de outra empresa'));
  assert.ok(!sistemas.includes('IA Command'));
});

test('fontes por agenda isolam sistemas na coleta, na fila e no teste',async()=>{
  const svc=require('../backend/services/noticias-agendas-service'), numeros=require('../../IAHUB/backend/platform-numeros-ia-service'), original=numeros.listar, empresa=12002;
  numeros.listar=e=>e===empresa?[{id:'ana',nome:'Ana',numero:'5565999999999',situacao:'ativo'}]:[];
  try {
    const fa=fontes.criar(empresa,{sistema:'Protheus',nome:'Protheus',url:'https://fonte-a.example/',ativa:true}),fb=fontes.criar(empresa,{sistema:'SoftExpert',nome:'SoftExpert',url:'https://fonte-b.example/',ativa:true});
    const base={nome:'Equipe',ativa:true,tipo:'intervalo',intervaloMinutos:60,timezone:'America/Manaus',horario:{},grupos:[],talkGrupos:[],talkModelo:true,destinatarios:[{id:'ana',nome:'Ana',telefone:'5565999999999'}]};
    const a=svc.salvar(empresa,null,{...base,fontesIds:[fa.id]}), b=svc.salvar(empresa,null,{...base,nome:'Outra',fontesIds:[fb.id]}), todas=svc.salvar(empresa,null,{...base,nome:'Todas',fontesIds:[]});
    assert.equal(todas.fontesIds,null);
    assert.throws(()=>svc.salvar(empresa,null,{...base,fontesIds:[999999]}),e=>e.status===400);
    const buscar=async url=>({raw:'<h1>Notícia '+(url.includes('fonte-a')?'Protheus':'SoftExpert')+'</h1><article>'+('Conteúdo de notícia. '.repeat(15))+'</article>'});
    await coleta.executar(empresa,fa.id,{buscar}); await coleta.executar(empresa,fb.id,{buscar});
    const filas=db.prepare('SELECT e.agenda_id,r.fonte_id FROM noticias_agenda_envios e JOIN noticias_registros r ON r.empresa_id=e.empresa_id AND r.id=e.registro_id WHERE e.empresa_id=? ORDER BY e.agenda_id,r.fonte_id').all(empresa);
    assert.deepEqual(filas.filter(x=>x.agenda_id===a.id).map(x=>x.fonte_id),[fa.id]);
    assert.deepEqual(filas.filter(x=>x.agenda_id===b.id).map(x=>x.fonte_id),[fb.id]);
    assert.equal(filas.filter(x=>x.agenda_id===todas.id).length,2);
    const noticiaB=db.prepare('SELECT id FROM noticias_registros WHERE empresa_id=? AND fonte_id=?').get(empresa,fb.id);
    await assert.rejects(()=>svc.testarNoticia(empresa,a.id,noticiaB.id),/fonte desta notícia/);
    svc.salvar(empresa,a.id,{...base,fontesIds:[fb.id]});
    fontes.alterarSituacaoEmLote(empresa,false); let enviados=0;
    await svc.executar(empresa,a.id,{enviarModelo:async()=>{enviados++;return {mensagemId:'msg_teste'};},consultar:async()=>({})});
    assert.equal(enviados,0);
    assert.equal(db.prepare('SELECT situacao FROM noticias_agenda_envios WHERE empresa_id=? AND agenda_id=?').get(empresa,a.id).situacao,'cancelado');
  } finally {numeros.listar=original;}
});

test('agenda marca Técnico e Marketing por rede e coleta cada feed selecionado uma vez', async () => {
  const empresa = 12003;
  const svc = require('../backend/services/noticias-agendas-service');
  const numeros = require('../../IAHUB/backend/platform-numeros-ia-service');
  const listar = numeros.listar, executarColeta = coleta.executar;
  numeros.listar = () => [{ id:'ana', nome:'Ana', numero:'5565999999999', situacao:'ativo' }];
  try {
    const rede = (empresaId, tipo) => fontes.criar(empresaId, { sistema:'SoftExpert Suite', nome:tipo, url:`https://feeds.example/${tipo}.xml`, ativa:true, rede_social:tipo });
    const instagram = rede(empresa, 'instagram'), linkedin = rede(empresa, 'linkedin');
    const outraEmpresa = rede(empresa + 1, 'linkedin');
    const base = { nome:'Seleção social', ativa:true, tipo:'intervalo', intervaloMinutos:60, timezone:'America/Manaus', horario:{}, grupos:[], talkGrupos:[], talkModelo:false, destinatarios:[{ id:'ana', nome:'Ana', telefone:'5565999999999' }], fontesExplicitas:true };
    const agenda = svc.salvar(empresa, null, { ...base, fontesIds:[...instagram.opcoes.map(o => o.id), linkedin.opcoes.find(o => o.assunto === 'marketing').id] });
    const semFontes = svc.salvar(empresa, null, { ...base, fontesIds:[] });
    assert.deepEqual(semFontes.fontesIds, []);
    assert.throws(() => svc.salvar(empresa,null,{ ...base, fontesIds:[outraEmpresa.opcoes[0].id] }), e => e.status === 400);

    const agora = new Date().toISOString();
    const inserir = db.prepare('INSERT INTO noticias_registros (empresa_id,fonte_id,url,titulo,conteudo,links_json,hash,criado_em,atualizado_em,publicada_em,assunto) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    const registros = [];
    for (const fonte of [instagram,linkedin]) {
      for (const assunto of ['tecnico','marketing','revisao']) {
        const nome = `${fonte.nome} ${assunto}`;
        const id = Number(inserir.run(empresa,fonte.id,`https://posts.example/${fonte.id}/${assunto}`,nome,'Conteúdo da publicação','[]',nome,agora,agora,agora.slice(0,10),assunto).lastInsertRowid);
        registros.push({ id, nome });
        svc.enfileirar(db,empresa,id,nome,agora);
      }
    }
    const esperadas = ['instagram marketing','instagram tecnico','linkedin marketing'];
    const itens = db.prepare('SELECT e.agenda_id,r.titulo FROM noticias_agenda_envios e JOIN noticias_registros r ON r.empresa_id=e.empresa_id AND r.id=e.registro_id WHERE e.empresa_id=? ORDER BY r.titulo').all(empresa);
    assert.deepEqual(itens.map(item => item.agenda_id), esperadas.map(() => agenda.id));
    assert.deepEqual(itens.map(item => item.titulo), esperadas);
    const app = {}, rotas = new Map();
    for (const metodo of ['get','post','put','delete']) app[metodo] = (url, ...handlers) => rotas.set(`${metodo} ${url}`,handlers.at(-1));
    require('../backend/routes/noticias-routes')(app);
    const req = { svcEmpresaId:empresa, params:{ id:String(agenda.id) } };
    let opcoesTeste;
    await rotas.get('get /api/ia-service/noticias/agendas/:id/noticias-teste')(req, { json(valor) { opcoesTeste = valor; } });
    assert.deepEqual(opcoesTeste.map(item => item.titulo).sort(), esperadas);
    await assert.rejects(svc.testarNoticia(empresa,agenda.id,registros.find(r => r.nome === 'linkedin tecnico').id), /assunto/);
    const consultadas = [], mensagens = [];
    coleta.executar = async (_empresa,id) => { consultadas.push(id); return { situacao:'concluida', total:0 }; };
    const envio = await svc.executar(empresa,agenda.id,{
      enviarPessoas: async (_empresa,_pessoas,texto) => {
        mensagens.push(texto);
        return { destinatarios:[{ mensagemId:`simulada-${mensagens.length}` }] };
      }, consultar: async () => ({})
    });
    assert.equal(envio.processados,3);
    assert.deepEqual(consultadas.sort((a,b) => a-b),[instagram.id,linkedin.id]);
    assert.ok(esperadas.every(titulo => mensagens.some(texto => texto.includes(titulo))));
    fontes.excluir(empresa,instagram.id);
    assert.deepEqual(svc.obter(empresa,agenda.id).fontesIds,[linkedin.opcoes[1].id]);
  } finally { numeros.listar = listar; coleta.executar = executarColeta; }
});

test('período por empresa e autorização da fonte controlam coleta e fila de envio',async()=>{
  const politica=require('../backend/services/noticias-politica'), svc=require('../backend/services/noticias-agendas-service');
  const numeros=require('../../IAHUB/backend/platform-numeros-ia-service'), original=numeros.listar, empresa=12001;
  numeros.listar=e=>e===empresa?[{id:'ana',nome:'Ana',numero:'5565999999999',situacao:'ativo'}]:[];
  try {
    const a=svc.salvar(empresa,null,{nome:'Equipe',ativa:true,tipo:'intervalo',intervaloMinutos:60,timezone:'America/Manaus',horario:{},grupos:[],talkGrupos:[],talkModelo:true,destinatarios:[{id:'ana',nome:'Ana',telefone:'5565999999999'}]});
    const f=fontes.criar(empresa,{sistema:'Sistema',nome:'Fonte',url:'https://politica.example/',ativa:true,enviarSemData:false});
    assert.equal(politica.obter(empresa).periodoDias,30); assert.equal(politica.obter(empresa+1).periodoDias,30);
    assert.throws(()=>politica.salvar(empresa,11),e=>e.status===400);
    politica.salvar(empresa,10);
    const hoje=new Date(), recente=new Date(hoje.getTime()-5*86400000).toISOString().slice(0,10), antiga=new Date(hoje.getTime()-20*86400000).toISOString().slice(0,10);
    const conteudo='<article>'+('Conteúdo técnico de notícia. '.repeat(8))+'</article>';
    const buscar=async url=>({raw:url.endsWith('/')?`<h1>Índice</h1>${conteudo}<a href="/atualizacao-recente">Atualização recente</a><a href="/atualizacao-antiga">Atualização antiga</a><a href="/atualizacao-sem-data">Atualização sem data</a>`:`${url.includes('sem-data')?'':`<meta property="article:published_time" content="${url.includes('antiga')?antiga:recente}">`}<h1>${url}</h1>${conteudo}`});
    const primeira=await coleta.executar(empresa,f.id,{buscar});
    assert.equal(primeira.antigasIgnoradas,1); assert.equal(primeira.semDataAguardando,2);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM noticias_registros WHERE empresa_id=? AND url LIKE '%antiga'").get(empresa).n,0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM noticias_agenda_envios WHERE empresa_id=? AND agenda_id=?').get(empresa,a.id).n,1);
    fontes.atualizar(empresa,f.id,{...f,ativa:true,enviarSemData:true});
    await coleta.executar(empresa,f.id,{buscar});
    assert.equal(db.prepare('SELECT COUNT(*) n FROM noticias_agenda_envios WHERE empresa_id=? AND agenda_id=?').get(empresa,a.id).n,3);
    fontes.atualizar(empresa,f.id,{...f,ativa:false,enviarSemData:false});
    let enviados=0; const deps={enviarModelo:async()=>({mensagemId:`msg_${++enviados}`}),consultar:async()=>({})};
    await svc.executar(empresa,a.id,deps);
    assert.equal(enviados,1); assert.equal(db.prepare("SELECT COUNT(*) n FROM noticias_agenda_envios WHERE empresa_id=? AND situacao='bloqueado_politica'").get(empresa).n,2);
    fontes.atualizar(empresa,f.id,{...f,ativa:false,enviarSemData:true});
    await svc.executar(empresa,a.id,deps); assert.equal(enviados,3);
    politica.salvar(empresa,30); assert.equal(politica.obter(empresa+1).periodoDias,30);
    await coleta.executar(empresa,f.id,{buscar});
    assert.equal(db.prepare("SELECT COUNT(*) n FROM noticias_registros WHERE empresa_id=? AND url LIKE '%antiga'").get(empresa).n,1);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM noticias_agenda_envios WHERE empresa_id=? AND agenda_id=?').get(empresa,a.id).n,4);
  } finally {numeros.listar=original;}
});

test('coleta registra conteúdo e links, evita duplicação e isola empresas', async () => {
  const fonte = fontes.criar(1, { sistema: 'Sistema', nome: 'Fonte', url: 'https://example.com/' });
  const pagina = '<html><h1>Atualização</h1><article>' + 'Informação técnica. '.repeat(10) + '<a href="/manual.pdf">Manual</a></article></html>';
  const buscar = async () => ({ raw: pagina });
  const a = await coleta.executar(1, fonte.id, { buscar });
  assert.equal(a.total, 1);
  assert.equal((await coleta.executar(1, fonte.id, { buscar })).total, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_registros WHERE empresa_id=1').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_registros WHERE empresa_id=2').get().n, 0);
  assert.equal(JSON.parse(db.prepare('SELECT links_json FROM noticias_registros WHERE empresa_id=1').get().links_json)[0].url, 'https://example.com/manual.pdf');
  await assert.rejects(coleta.executar(2, fonte.id, { buscar }), /não encontrada/);
});

test('coleta registra falha e libera trava', async () => {
  const fonte = fontes.criar(3, { sistema: 'Sistema', nome: 'Falha', url: 'https://example.org/' });
  await assert.rejects(coleta.executar(3, fonte.id, { buscar: async () => { throw new Error('indisponível'); } }), /indisponível/);
  assert.equal(db.prepare('SELECT situacao FROM noticias_coletas WHERE empresa_id=3').get().situacao, 'erro');
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_travas WHERE empresa_id=3').get().n, 0);
});

test('não baixa novamente notícia já coletada e preserva sua inativação', async () => {
  const fonte = fontes.criar(301, { sistema: 'SoftExpert Suite', nome: 'Fonte', url: 'https://example.com/' });
  // Data relativa a hoje: uma data fixa sai do período padrão da coleta com o passar do tempo.
  const publicada = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
  const acessos = [];
  const buscar = async url => {
    acessos.push(url);
    return { raw: url.endsWith('/') ? '<h1>Índice</h1><article>' + 'Texto '.repeat(25) + '<a href="/atualizacao">Atualização</a></article>' : '<meta property="article:published_time" content="' + publicada + 'T12:00:00Z"><h1>Atualização</h1><article>' + 'Conteúdo '.repeat(25) + '</article>' };
  };
  await coleta.executar(301, fonte.id, { buscar });
  db.prepare("UPDATE noticias_registros SET ativa=0 WHERE empresa_id=301 AND url LIKE '%/atualizacao'").run();
  acessos.length = 0;
  await coleta.executar(301, fonte.id, { buscar });
  assert.deepEqual(acessos, ['https://example.com/']);
  const registro = db.prepare("SELECT ativa, publicada_em FROM noticias_registros WHERE empresa_id=301 AND url LIKE '%/atualizacao'").get();
  assert.equal(registro.ativa, 0);
  assert.equal(registro.publicada_em, publicada);
});

test('fonte Protheus não importa notícia de outro produto que mencione Protheus no texto', async () => {
  const fonte = fontes.criar(302, { sistema: 'TOTVS Protheus', nome: 'Fonte', url: 'https://example.com/' });
  const buscar = async url => ({ raw: url.endsWith('/')
    ? '<h1>Índice de produtos</h1><article>' + 'Texto '.repeat(25) + '<a href="/atualizacao-rm">Atualização RM</a><a href="/atualizacao-protheus">Atualização Protheus</a></article>'
    : url.includes('atualizacao-rm') ? '<h1>Atualização RM</h1><article>' + 'Atualização do RM para integração com um módulo do Protheus. '.repeat(10) + '</article>'
      : '<h1>Atualização Protheus</h1><article>' + 'Informação técnica. '.repeat(10) + '</article>' });
  await coleta.executar(302, fonte.id, { buscar });
  const registros = db.prepare('SELECT titulo FROM noticias_registros WHERE empresa_id=302').all();
  assert.deepEqual(registros.map(r => r.titulo), ['Atualização Protheus']);
});

test('modelo do IA Talk envia notícias para pessoa sem enfileirar grupos de WhatsApp', async () => {
  const empresa = 303;
  const fonte = fontes.criar(empresa, { sistema: 'SoftExpert Suite', nome: 'Fonte', url: 'https://example.com/' });
  agenda.salvar(empresa, { ativa: true, intervaloMinutos: 60, destinatarios: [{ nome: 'Ana', telefone: '5592999999999' }], grupos: [], talkModelo: true, talkGrupos: ['noticias_suporte'] });
  await coleta.executar(empresa, fonte.id, { buscar: async () => ({ raw: '<h1>Novidade</h1><article>' + 'Conteúdo técnico. '.repeat(12) + '</article>' }) });
  const destinos = [];
  const enviarModelo = async (empresaId, destino, noticia, chave) => {
    assert.equal(empresaId, empresa); assert.equal(noticia.sistema, 'SoftExpert Suite'); assert.ok(chave);
    destinos.push(destino); return { mensagemId: destino.tipo === 'grupo' ? 'msg-grupo' : 'msg-pessoa' };
  };
  await agenda.enviarPendentes(empresa, { enviarModelo });
  await agenda.enviarPendentes(empresa, { enviarModelo });
  assert.deepEqual(destinos, [{ tipo: 'telefone', numero: '+5592999999999' }]);
  await agenda.sincronizarEntregas(empresa, { consultar: async () => ({ 'msg-pessoa': { estado: 'entregue' }, 'msg-grupo': { estado: 'enviada' } }) });
  assert.equal(db.prepare('SELECT situacao FROM noticias_envios WHERE empresa_id=?').get(empresa).situacao, 'entregue');
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_envios_talk_grupos WHERE empresa_id=?').get(empresa).n, 0);
});

test('configuração legada não enfileira novos grupos do IA Talk', async () => {
  const empresa = 304;
  const fonte = fontes.criar(empresa, { sistema: 'SoftExpert Suite', nome: 'Fonte', url: 'https://example.com/' });
  const dados = { ativa: true, intervaloMinutos: 60, destinatarios: [], grupos: [], talkModelo: true, talkGrupos: ['grupo_suporte'] };
  assert.throws(() => agenda.salvar(empresa, { ...dados, talkGrupos: ['grupo com espaços'] }), /inválida/);
  assert.throws(() => agenda.salvar(empresa, { ...dados, talkModelo: false }), /Ative o modelo/);
  agenda.salvar(empresa, dados);
  await coleta.executar(empresa, fonte.id, { buscar: async () => ({ raw: '<h1>Notícia</h1><article>' + 'Atualização. '.repeat(20) + '</article>' }) });
  let tentativas = 0;
  const enviar = async () => { tentativas++; throw new Error('Conexão interrompida'); };
  await agenda.enviarGruposTalkPendentes(empresa, { enviar });
  await agenda.enviarGruposTalkPendentes(empresa, { enviar });
  assert.equal(tentativas, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_envios_talk_grupos WHERE empresa_id=?').get(empresa).n, 0);
  assert.deepEqual(agenda.salvar(empresa, { ...dados, talkModelo: undefined, talkGrupos: undefined }).talkGrupos, ['grupo_suporte']);
});

test('agenda fica desligada por padrão e enfileira avisos por empresa sem repetir coleta', async () => {
  assert.equal(agenda.obter(7).ativa, false);
  agenda.salvar(7, { ativa: true, intervaloMinutos: 1440, destinatarios: [{ nome: 'Ana', telefone: '5592999999999' }], grupos: ['g1'] });
  const fonte = fontes.criar(7, { sistema: 'Sistema', nome: 'Fonte', url: 'https://teste.example/' });
  const pagina = '<h1>Novidade</h1><article>' + 'Informação. '.repeat(20) + '</article>';
  const buscar = async () => ({ raw: pagina });
  await coleta.executar(7, fonte.id, { buscar });
  await coleta.executar(7, fonte.id, { buscar });
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_envios WHERE empresa_id=7').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_envios_grupos WHERE empresa_id=7').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_envios WHERE empresa_id=8').get().n, 0);
});

test('falha incerta em grupo não provoca reenvio automático', async () => {
  let chamadas = 0;
  const enviar = async () => { chamadas++; throw new Error('tempo esgotado'); };
  const primeira = await agenda.enviarGruposPendentes(7, { enviar });
  const segunda = await agenda.enviarGruposPendentes(7, { enviar });
  assert.equal(primeira.erros.length, 1);
  assert.equal(segunda.processados, 0);
  assert.equal(chamadas, 1);
  assert.equal(db.prepare('SELECT situacao FROM noticias_envios_grupos WHERE empresa_id=7').get().situacao, 'incerto');
});

test('avisos aceitos pelo IA Talk não são enviados novamente', async () => {
  agenda.salvar(9, { ativa: true, intervaloMinutos: 1440, destinatarios: [{ nome: 'Bia', telefone: '5592999999998' }], grupos: [] });
  const fonte = fontes.criar(9, { sistema: 'Sistema', nome: 'Fonte', url: 'https://outra.example/' });
  await coleta.executar(9, fonte.id, { buscar: async () => ({ raw: '<h1>Notícia</h1><article>' + 'conteúdo '.repeat(40) + '</article>' }) });
  let chamadas = 0;
  const enviar = async (_empresa, pessoas, _texto, opcoes) => {
    chamadas++;
    assert.match(opcoes.chaveBase, /^noticia-\d+-[a-f0-9]{64}$/);
    return { destinatarios: [{ ...pessoas[0], mensagemId: 'msg-1' }] };
  };
  await agenda.enviarPendentes(9, { enviar });
  await agenda.enviarPendentes(9, { enviar });
  assert.equal(chamadas, 1);
  assert.equal(db.prepare('SELECT situacao FROM noticias_envios WHERE empresa_id=9').get().situacao, 'aceita');
});

test('job respeita empresa, agenda desligada e alteração concorrente da configuração', async () => {
  const job = require('../backend/jobs/noticias-job');
  const service = require('../backend/services/noticias-agendas-service');
  const base = { nome:'Teste', tipo:'intervalo', timezone:'America/Manaus', horario:{}, talkModelo:false, talkGrupos:[], destinatarios:[], grupos:[] };
  const a = service.salvar(21, null, { ...base, ativa:true, intervaloMinutos:60 });
  service.salvar(22, null, { ...base, ativa:false, intervaloMinutos:60 });
  const c = service.salvar(23, null, { ...base, ativa:true, intervaloMinutos:90 });
  db.prepare("UPDATE noticias_agendas SET proxima_em='2000-01-01T00:00:00.000Z' WHERE empresa_id IN (21, 23)").run();
  const instancias = job.instancias().filter(x => /^(21|22|23):/.test(x.instancia));
  assert.deepEqual(instancias.map(x => x.instancia), [`21:${a.id}`, `23:${c.id}`]);
  assert.ok(instancias.every(x => x.devida));
  const executarOriginal = service.executar;
  service.executar = async (empresa,id) => {
    assert.equal(empresa, 21); assert.equal(id, a.id);
    service.salvar(21, a.id, { ...base, ativa:false, intervaloMinutos:120 });
    return { fontes:0, processados:0, erros:[] };
  };
  try { await job.executar(`21:${a.id}`, { origem: 'agendado' }); } finally { service.executar = executarOriginal; }
  assert.equal(service.obter(21,a.id).ativa, false);
  assert.equal(service.obter(21,a.id).proximaEm, null);
  assert.equal(service.obter(23,c.id).proximaEm, '2000-01-01T00:00:00.000Z');
});

test('calendário respeita fuso, semana e último dia do mês', () => {
  const comum = { timezone: 'America/Manaus', intervaloMinutos: 60 };
  assert.equal(horarios.calcular({ ...comum, tipo: 'daily', horario: { times: ['08:00'] } }, new Date('2026-12-04T11:00:00Z')), '2026-12-04T12:00:00.000Z');
  assert.equal(horarios.calcular({ ...comum, tipo: 'weekly', horario: { times: ['08:00'], weekdays: [1] } }, new Date('2026-12-04T13:00:00Z')), '2026-12-07T12:00:00.000Z');
  assert.equal(horarios.calcular({ ...comum, tipo: 'monthly', horario: { times: ['08:00'], month_day: 31 } }, new Date('2027-02-01T00:00:00Z')), '2027-02-28T12:00:00.000Z');
  assert.throws(() => horarios.validar('weekly', { times: ['08:00'], weekdays: [] }, 'America/Manaus'), /inválidos/);
});

test('agendas independentes mantêm filas, horários e históricos isolados por empresa', async () => {
  const service = require('../backend/services/noticias-agendas-service');
  const numeros = require('../../IAHUB/backend/platform-numeros-ia-service'), listarOriginal = numeros.listar;
  numeros.listar = empresa => empresa === 501 ? [{id:'ana',nome:'Ana',numero:'5592999999999',situacao:'ativo'},{id:'bia',nome:'Bia',numero:'5592888888888',situacao:'ativo'}] : [];
  try {
  const base={nome:'Equipe',ativa:true,tipo:'intervalo',intervaloMinutos:60,timezone:'America/Manaus',horario:{},grupos:[],talkModelo:true,talkGrupos:[]};
  const a=service.salvar(501,null,{...base,modeloCodigo:'minha_noticia',destinatarios:[{nome:'Ana',telefone:'5592999999999'}]});
  const b=service.salvar(501,null,{...base,nome:'Outra equipe',destinatarios:[{nome:'Bia',telefone:'5592888888888'}]});
  assert.throws(()=>service.obter(502,a.id),/não encontrado/);
  const fonte=fontes.criar(501,{sistema:'SoftExpert Suite',nome:'Fonte',url:'https://example.com/'});
  await coleta.executar(501,fonte.id,{buscar:async()=>({raw:'<h1>Novidade</h1><article>'+ 'Conteúdo técnico. '.repeat(15)+'</article>'})});
  const filas=db.prepare('SELECT agenda_id,destino,situacao FROM noticias_agenda_envios WHERE empresa_id=501 ORDER BY agenda_id').all();
  assert.deepEqual(filas.map(x=>x.agenda_id),[a.id,b.id]);
  db.prepare('UPDATE noticias_fontes SET ativa=0 WHERE id=?').run(fonte.id);
  const enviados=[];
  const resultado=await service.executar(501,a.id,{enviarModelo:async(_empresa,destino)=>{enviados.push(destino.numero);return {mensagemId:'teste-501'};},consultar:async()=>({'teste-501':{estado:'aceita'}})});
  assert.deepEqual(enviados,['+5592999999999']); assert.equal(resultado.processados,1);
  assert.equal(db.prepare('SELECT situacao FROM noticias_agenda_envios WHERE agenda_id=?').get(b.id).situacao,'pendente');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM noticias_agenda_execucoes WHERE empresa_id=501 AND agenda_id=?').get(a.id).n,1);
  assert.equal((await service.sincronizar(501,async()=>({'teste-501':{estado:'entregue'}}))).atualizadas,1);
  const noticia=db.prepare('SELECT id FROM noticias_registros WHERE empresa_id=501 LIMIT 1').get();
  const teste=await service.testarNoticia(501,a.id,noticia.id,{enviarModelo:async(_empresa,_destino,_noticia,_chave,modelo)=>{assert.equal(modelo,'minha_noticia');return {mensagemId:'teste-manual'};}});
  assert.equal(teste.processados,1);
  assert.equal(db.prepare('SELECT situacao FROM noticias_agenda_envios WHERE agenda_id=?').get(a.id).situacao,'entregue');
  assert.equal(JSON.parse(db.prepare('SELECT resumo FROM noticias_agenda_execucoes WHERE empresa_id=501 AND agenda_id=? ORDER BY id DESC').get(a.id).resumo).teste,true);
  const detalhesTeste=db.prepare('SELECT d.* FROM noticias_agenda_execucao_entregas d JOIN noticias_agenda_execucoes e ON e.id=d.execucao_id WHERE d.empresa_id=501 AND d.agenda_id=? ORDER BY d.id DESC LIMIT 1').get(a.id);
  assert.equal(detalhesTeste.destinatario,'Ana'); assert.equal(detalhesTeste.situacao,'aceita'); assert.equal(detalhesTeste.mensagem_id,'teste-manual');
  await service.sincronizar(501,async()=>({'teste-manual':{estado:'entregue'},'teste-501':{estado:'entregue'}}));
  assert.equal(db.prepare('SELECT situacao FROM noticias_agenda_execucao_entregas WHERE id=?').get(detalhesTeste.id).situacao,'entregue');
  db.prepare('UPDATE noticias_agendas SET grupos_json=? WHERE empresa_id=? AND id=?').run(JSON.stringify(['talk:lst_lideres']),501,a.id);
  await service.testarNoticia(501,a.id,noticia.id,{enviarModelo:async()=>({mensagemId:'teste-mais'}),enviarLista:async()=>({total:2,enviados:1,destinatarios:[{nome:'Maria',situacao:'aceita',mensagemId:'msg_maria'},{nome:'João',situacao:'recusada',erro:'Falhou'}]})});
  const membros=db.prepare("SELECT destinatario,situacao,texto FROM noticias_agenda_execucao_entregas WHERE empresa_id=501 AND agenda_id=? AND tipo='pessoa_lista' ORDER BY id").all(a.id);
  assert.deepEqual(membros.map(x=>x.situacao),['aceita','recusada']); assert.match(membros[0].destinatario,/Maria/); assert.equal(membros[0].texto,null);
  await assert.rejects(()=>service.testarNoticia(502,a.id,noticia.id),/não encontrado/);
  } finally { numeros.listar = listarOriginal; }
});

test('agendamento valida números da empresa e impede envio após inativação', async () => {
  const service=require('../backend/services/noticias-agendas-service');
  const numeros=require('../../IAHUB/backend/platform-numeros-ia-service'), listarOriginal=numeros.listar;
  let ativo=true;
  numeros.listar=empresa=>empresa===504 ? [{id:'p1',nome:'Pessoa autorizada',numero:'5592999999999',situacao:ativo?'ativo':'inativo'}] : [];
  try {
    const base={nome:'Equipe',ativa:true,tipo:'intervalo',intervaloMinutos:60,timezone:'America/Manaus',horario:{},grupos:[],talkModelo:true,talkGrupos:[]};
    assert.throws(()=>service.salvar(505,null,{...base,destinatarios:[{id:'p1',nome:'Pessoa',telefone:'5592999999999'}]}),/autorizado ativo/);
    const agenda=service.salvar(504,null,{...base,destinatarios:[{id:'p1',nome:'Nome adulterado',telefone:'5592999999999'}]});
    assert.equal(agenda.destinatarios[0].nome,'Pessoa autorizada');
    const fonte=fontes.criar(504,{sistema:'SoftExpert Suite',nome:'Fonte',url:'https://example.com/'});
    await coleta.executar(504,fonte.id,{buscar:async()=>({raw:'<h1>Aviso</h1><article>'+'Conteúdo técnico. '.repeat(15)+'</article>'})});
    db.prepare('UPDATE noticias_fontes SET ativa=0 WHERE id=?').run(fonte.id);
    ativo=false; let envios=0;
    await service.executar(504,agenda.id,{enviarModelo:async()=>{envios++;return {mensagemId:'x'};}});
    assert.equal(envios,0);
    assert.equal(db.prepare('SELECT situacao FROM noticias_agenda_envios WHERE empresa_id=504 AND agenda_id=?').get(agenda.id).situacao,'cancelado');
    assert.equal(service.salvar(504,agenda.id,{...base,ativa:false,destinatarios:agenda.destinatarios}).ativa,false);
    assert.throws(()=>service.salvar(504,null,{...base,destinatarios:agenda.destinatarios}),/autorizado ativo/);
  } finally { numeros.listar=listarOriginal; }
});

test('fila pendente mostra somente a empresa e não expõe telefones', async () => {
  const rotas=new Map(),app={}; for(const metodo of ['get','post','put','delete']) app[metodo]=(url,...h)=>rotas.set(`${metodo} ${url}`,h); require('../backend/routes/noticias-routes')(app);
  async function consultar(empresa) { let resposta,status=200; const req={svcEmpresaId:empresa,session:{role:'admin'}},res={set(){return this;},status(n){status=n;return this;},json(v){resposta=v;return this;}}; const hs=rotas.get('get /api/ia-service/noticias/fila-pendente'); async function passo(i){if(hs[i])await hs[i](req,res,()=>passo(i+1));} await passo(0); assert.equal(status,200); return resposta; }
  const a=await consultar(501), b=await consultar(502); assert.equal(a.itens.length,1); assert.equal(a.itens[0].nome,'Bia'); assert.equal(a.itens[0].destino,undefined); assert.equal(b.itens.length,0);
});

test('fila unificada consulta e cancela somente mensagem vinculada à agenda da empresa', async () => {
  const svc=require('../backend/services/noticias-agendas-service'), talk=require('../backend/services/iatalk-envio-service'), empresa=987;
  const original={consultar:talk.situacaoDasMensagens,cancelar:talk.cancelarMensagem};
  const a=svc.salvar(empresa,null,{nome:'Fila única',ativa:false,tipo:'intervalo',intervaloMinutos:60,timezone:'America/Manaus',horario:{},grupos:[],talkModelo:true,talkGrupos:[],destinatarios:[]});
  const f=fontes.criar(empresa,{sistema:'Sistema',nome:'Fonte',url:'https://fila-unica.example/'});
  await coleta.executar(empresa,f.id,{buscar:async()=>({raw:'<h1>Aviso</h1><article>'+('Conteúdo técnico. '.repeat(15))+'</article>'})});
  const noticia=db.prepare('SELECT id,titulo FROM noticias_registros WHERE empresa_id=?').get(empresa);
  const exec=db.prepare("INSERT INTO noticias_agenda_execucoes (empresa_id,agenda_id,inicio,situacao) VALUES (?,?,'2026-12-05','concluida')").run(empresa,a.id).lastInsertRowid;
  db.prepare("INSERT INTO noticias_agenda_execucao_entregas (empresa_id,agenda_id,execucao_id,registro_id,noticia,tipo,destinatario,situacao,mensagem_id,atualizado_em) VALUES (?,?,?,?,?,'pessoa','Ana','aceita','msg_fila_teste','2026-12-05')").run(empresa,a.id,exec,noticia.id,noticia.titulo);
  talk.situacaoDasMensagens=async()=>({msg_fila_teste:{estado:'aguardando'}}); let cancelados=0;
  talk.cancelarMensagem=async()=>{cancelados++;return {estado:'cancelada'};};
  const rotas=new Map(),app={}; for(const metodo of ['get','post','put','delete']) app[metodo]=(url,...h)=>rotas.set(`${metodo} ${url}`,h); require('../backend/routes/noticias-routes')(app);
  async function chamar(rota,req){let codigo=200,corpo;const res={set(){return this;},status(n){codigo=n;return this;},json(v){corpo=v;return this;}};const hs=rotas.get(rota);async function passo(i){if(hs[i])await hs[i](req,res,()=>passo(i+1));}await passo(0);return {codigo,corpo};}
  try {
    const lista=await chamar('get /api/ia-service/noticias/fila-pendente',{svcEmpresaId:empresa,session:{role:'admin'},query:{agenda_id:String(a.id)}});
    assert.equal(lista.corpo.itens[0].nome,'Ana'); assert.equal(lista.corpo.itens[0].etapa,'talk');
    assert.equal(svc.limparHistorico(empresa,a.id).removidas,1);
    assert.equal((await chamar('get /api/ia-service/noticias/fila-pendente',{svcEmpresaId:empresa,session:{role:'admin'},query:{agenda_id:String(a.id)}})).corpo.itens.length,1,'limpar histórico não oculta mensagem que ainda pode ser cancelada');
    const pedido={svcEmpresaId:empresa,session:{role:'admin'},body:{agendaId:a.id,mensagemId:'msg_fila_teste'}};
    assert.equal((await chamar('post /api/ia-service/noticias/fila-pendente/cancelar-mensagem',{...pedido,svcEmpresaId:empresa+1})).codigo,404);
    assert.equal((await chamar('post /api/ia-service/noticias/fila-pendente/cancelar-mensagem',pedido)).codigo,200);
    assert.equal(cancelados,1); assert.equal(db.prepare('SELECT situacao FROM noticias_agenda_execucao_entregas WHERE execucao_id=?').get(exec).situacao,'cancelada');
  } finally {talk.situacaoDasMensagens=original.consultar;talk.cancelarMensagem=original.cancelar;}
});

test('mensagens do histórico respeitam a empresa e consultam somente IDs registrados', async () => {
  const talk=require('../backend/services/iatalk-envio-service'), original=talk.detalheMensagem, consultados=[];
  talk.detalheMensagem=async(empresa,id)=>{consultados.push([empresa,id]);return {id,estado:'entregue',texto:'Texto do aviso'};};
  const agenda=db.prepare('SELECT id FROM noticias_agendas WHERE empresa_id=501 ORDER BY id LIMIT 1').get().id;
  const exec=db.prepare("INSERT INTO noticias_agenda_execucoes (empresa_id,agenda_id,inicio,situacao,resumo) VALUES (501,?,'2026-12-01','concluida',?)").run(agenda,JSON.stringify({teste:true,observacoes:['Ana: IA Talk aceitou a mensagem (msg_legado); confira a entrega.']})).lastInsertRowid;
  const rotas=new Map(),app={}; for(const metodo of ['get','post','put','delete']) app[metodo]=(url,...h)=>rotas.set(`${metodo} ${url}`,h); require('../backend/routes/noticias-routes')(app);
  async function consultar(empresa) { let codigo=200,corpo; const req={svcEmpresaId:empresa,session:{role:'admin'},params:{id:String(agenda),execucao:String(exec)}},res={set(){return this;},status(s){codigo=s;return this;},json(v){corpo=v;return this;}}; const hs=rotas.get('get /api/ia-service/noticias/agendas/:id/execucoes/:execucao/mensagens'); async function passo(i){if(hs[i])await hs[i](req,res,()=>passo(i+1));} await passo(0); return {codigo,corpo}; }
  try { assert.equal((await consultar(502)).codigo,404); const r=await consultar(501); assert.equal(r.corpo.mensagens[0].texto,'Texto do aviso'); assert.deepEqual(consultados,[[501,'msg_legado']]); } finally { talk.detalheMensagem=original; }
});

test('migração preserva agenda e situações de entrega anteriores', () => {
  const banco = new Database(':memory:');
  try {
    for (const v of [73,74,75,76,77,78,79,80,81,82]) banco.exec(require('../backend/database/migrations').find(m=>m.version===v).sql);
    banco.prepare("INSERT INTO noticias_agenda (empresa_id,ativa,intervalo_minutos,destinatarios_json,atualizado_em) VALUES (9,1,60,?,?)").run(JSON.stringify([{nome:'Ana',telefone:'5592999999999'}]),new Date().toISOString());
    banco.prepare("INSERT INTO noticias_envios (empresa_id,registro_id,hash,telefone,situacao,mensagem_id,atualizado_em) VALUES (9,4,'hash','5592999999999','entregue','mensagem',?)").run(new Date().toISOString());
    banco.exec(require('../backend/database/migrations').find(m=>m.version===83).sql);
    const a=banco.prepare('SELECT * FROM noticias_agendas WHERE empresa_id=9').get();
    const e=banco.prepare('SELECT * FROM noticias_agenda_envios WHERE empresa_id=9').get();
    assert.equal(a.ativa,1); assert.equal(e.agenda_id,a.id); assert.equal(e.situacao,'entregue'); assert.equal(e.mensagem_id,'mensagem'); assert.equal(e.nome,'Ana');
    banco.prepare("INSERT INTO noticias_agenda_envios (empresa_id,agenda_id,registro_id,hash,tipo,destino,situacao,atualizado_em) VALUES (9,?,4,'hash','grupo_talk','grupo','pendente',?)").run(a.id,new Date().toISOString());
    banco.exec(require('../backend/database/migrations').find(m=>m.version===84).sql);
    assert.equal(banco.prepare("SELECT situacao FROM noticias_agenda_envios WHERE tipo='grupo_talk'").get().situacao,'cancelado');
    assert.equal(banco.prepare("SELECT situacao FROM noticias_agenda_envios WHERE tipo='pessoa'").get().situacao,'entregue');
    banco.prepare("INSERT INTO noticias_agenda_execucoes (empresa_id,agenda_id,inicio,situacao,resumo) VALUES (9,?,'2026-12-01','concluida','histórico antigo')").run(a.id);
    for(const v of [85,86]) banco.exec(require('../backend/database/migrations').find(m=>m.version===v).sql);
    assert.equal(banco.prepare('SELECT resumo FROM noticias_agenda_execucoes WHERE empresa_id=9').get().resumo,'histórico antigo');
    assert.equal(banco.prepare("SELECT situacao FROM noticias_agenda_envios WHERE tipo='pessoa'").get().situacao,'entregue');
  } finally { banco.close(); }
});

test('falha incerta em agenda não repete entrega a lista do IA Talk', async () => {
  const service=require('../backend/services/noticias-agendas-service');
  const a=service.salvar(503,null,{nome:'Lista',ativa:true,tipo:'intervalo',intervaloMinutos:60,timezone:'America/Manaus',horario:{},grupos:['talk:lst_1'],talkModelo:true,talkGrupos:[],destinatarios:[]});
  const fonte=fontes.criar(503,{sistema:'SoftExpert Suite',nome:'Fonte',url:'https://example.com/'});
  await coleta.executar(503,fonte.id,{buscar:async()=>({raw:'<h1>Aviso</h1><article>'+'Conteúdo técnico. '.repeat(15)+'</article>'})});
  db.prepare('UPDATE noticias_fontes SET ativa=0 WHERE id=?').run(fonte.id);
  let chamadas=0; const deps={enviarLista:async()=>{chamadas++;throw new Error('Conexão interrompida');}};
  await service.executar(503,a.id,deps); await service.executar(503,a.id,deps);
  assert.equal(chamadas,1);
  assert.equal(db.prepare('SELECT situacao FROM noticias_agenda_envios WHERE empresa_id=503 AND agenda_id=?').get(a.id).situacao,'incerto');
});

test('agendas não aceitam nem enviam novos grupos do WhatsApp', async () => {
  const service=require('../backend/services/noticias-agendas-service');
  const base={nome:'Teste',ativa:true,tipo:'intervalo',intervaloMinutos:60,timezone:'America/Manaus',horario:{},grupos:[],talkModelo:true,talkGrupos:[],destinatarios:[]};
  assert.throws(()=>service.salvar(506,null,{...base,talkGrupos:['suporte']}),/não estão disponíveis/);
  const a=service.salvar(506,null,base), fonte=fontes.criar(506,{sistema:'SoftExpert Suite',nome:'Fonte',url:'https://example.com/'});
  await coleta.executar(506,fonte.id,{buscar:async()=>({raw:'<h1>Notícia</h1><article>'+'Informação. '.repeat(20)+'</article>'})});
  const noticia=db.prepare('SELECT id,hash FROM noticias_registros WHERE empresa_id=506').get();
  db.prepare("INSERT INTO noticias_agenda_envios (empresa_id,agenda_id,registro_id,hash,tipo,destino,situacao,atualizado_em) VALUES (506,?, ?,?,'grupo_talk','suporte','pendente',?)").run(a.id,noticia.id,noticia.hash,new Date().toISOString());
  db.prepare('UPDATE noticias_fontes SET ativa=0 WHERE id=?').run(fonte.id);
  let envios=0; await service.executar(506,a.id,{enviarModelo:async()=>{envios++;}});
  assert.equal(envios,0);
  assert.equal(db.prepare("SELECT situacao FROM noticias_agenda_envios WHERE empresa_id=506 AND tipo='grupo_talk'").get().situacao,'cancelado');
});

test('grade identifica pedido, execução e última execução apenas da empresa',async()=>{
  const svc=require('../backend/services/noticias-agendas-service'),jobs=require('../../../modules/jobs/repositorio'), empresa=12010;
  const orig={pedidos:jobs.listarPedidosAbertos,abertas:jobs.listarExecucoesAbertas,ultima:jobs.ultimaExecucao};
  const base={nome:'Estado',ativa:false,tipo:'intervalo',intervaloMinutos:60,timezone:'America/Manaus',horario:{},grupos:[],talkModelo:false,talkGrupos:[],destinatarios:[]};
  const a=svc.salvar(empresa,null,base), b=svc.salvar(empresa,null,{...base,nome:'Outra'});
  jobs.listarPedidosAbertos=()=>[{jobId:'ia-service.noticias',instancia:`${empresa}:${a.id}`,tipo:'executar'},{jobId:'ia-service.noticias',instancia:`${empresa+1}:${b.id}`,tipo:'executar'}];
  jobs.listarExecucoesAbertas=()=>[{jobId:'ia-service.noticias',instancia:`${empresa}:${b.id}`}];
  jobs.ultimaExecucao=(_job,instancia)=>instancia===`${empresa}:${a.id}`?{inicio:'2026-12-05T12:00:00.000Z',fim:'2026-12-05T12:01:00.000Z',resultado:'erro'}:null;
  const rotas=new Map(),app={};for(const metodo of ['get','post','put','delete'])app[metodo]=(url,...h)=>rotas.set(`${metodo} ${url}`,h);require('../backend/routes/noticias-routes')(app);
  let corpo;const req={svcEmpresaId:empresa,session:{role:'admin'}},res={set(){return this;},status(){return this;},json(v){corpo=v;return this;}},hs=rotas.get('get /api/ia-service/noticias/agendas');async function passo(i){if(hs[i])await hs[i](req,res,()=>passo(i+1));}
  try {await passo(0);const primeiro=corpo.find(x=>x.id===a.id),segundo=corpo.find(x=>x.id===b.id);assert.equal(primeiro.estadoExecutor,'aguardando');assert.equal(primeiro.ultimoStatus,'erro');assert.equal(primeiro.ultimaExecucaoEm,'2026-12-05T12:00:00.000Z');assert.equal(segundo.estadoExecutor,'executando');}
  finally {jobs.listarPedidosAbertos=orig.pedidos;jobs.listarExecucoesAbertas=orig.abertas;jobs.ultimaExecucao=orig.ultima;}
});

test('execução manual e exclusão respeitam a empresa e o estado do serviço', async () => {
  const service=require('../backend/services/noticias-agendas-service');
  const jobs=require('../../../modules/jobs/repositorio');
  const permissoes=require('../backend/services/rotina-permissao');
  const estadoOriginal=jobs.estadoServico, criarOriginal=jobs.criarPedido, rotinasOriginal=permissoes.getRotinas;
  const base={nome:'Manual',ativa:true,tipo:'intervalo',intervaloMinutos:60,timezone:'America/Manaus',horario:{},grupos:[],talkModelo:false,talkGrupos:[],destinatarios:[]};
  const agenda=service.salvar(507,null,base); let pedido;
  jobs.estadoServico=()=>({ativo:true}); jobs.criarPedido=(job,instancia,opcoes)=>{pedido={job,instancia,opcoes};return 23;}; permissoes.getRotinas=()=>['svc-noticias-agendamento'];
  try {
    const rotas=new Map(),app={}; for(const metodo of ['get','post','put','delete']) app[metodo]=(url,...h)=>rotas.set(`${metodo} ${url}`,h); require('../backend/routes/noticias-routes')(app);
    async function chamar(rota,empresa) { let status=200,corpo; const req={svcEmpresaId:empresa,session:{user_id:1,role:'admin'},params:{id:String(agenda.id)},body:{}}; const res={status(s){status=s;return this;},json(c){corpo=c;return this;}}; const handlers=rotas.get(rota); async function passo(i){if(handlers[i]) await handlers[i](req,res,()=>passo(i+1));} await passo(0); return {status,corpo}; }
    assert.equal((await chamar('post /api/ia-service/noticias/agendas/:id/executar',508)).status,404);
    assert.equal((await chamar('post /api/ia-service/noticias/agendas/:id/executar',507)).corpo.pedidoId,23);
    assert.equal(pedido.instancia,`507:${agenda.id}`);
    jobs.estadoServico=()=>({ativo:false}); assert.equal((await chamar('post /api/ia-service/noticias/agendas/:id/executar',507)).status,503);
    assert.equal((await chamar('delete /api/ia-service/noticias/agendas/:id',508)).status,404);
    assert.equal((await chamar('delete /api/ia-service/noticias/agendas/:id',507)).corpo.ok,true);
    assert.throws(()=>service.obter(507,agenda.id),/não encontrado/);
  } finally { jobs.estadoServico=estadoOriginal; jobs.criarPedido=criarOriginal; permissoes.getRotinas=rotinasOriginal; }
});

test('limpeza remove apenas notícias da empresa e prepara nova coleta sem apagar histórico', async () => {
  const empresa=610, outra=611, f=fontes.criar(empresa,{sistema:'SoftExpert Suite',nome:'Fonte',url:'https://example.com/'}), f2=fontes.criar(outra,{sistema:'SoftExpert Suite',nome:'Outra',url:'https://example.com/'});
  const buscar=async()=>({raw:'<h1>Atualização</h1><article>'+ 'Informação técnica. '.repeat(15)+'</article>'});
  await coleta.executar(empresa,f.id,{buscar}); await coleta.executar(outra,f2.id,{buscar});
  const noticia=db.prepare('SELECT * FROM noticias_registros WHERE empresa_id=?').get(empresa);
  db.prepare('INSERT INTO noticias_fila (empresa_id,fonte_id,url,descoberto_em,verificado_em) VALUES (?,?,?,?,?)').run(empresa,f.id,noticia.url,new Date().toISOString(),new Date().toISOString());
  db.prepare("INSERT INTO noticias_agenda_execucoes (empresa_id,agenda_id,inicio,situacao,resumo) VALUES (?,1,'2026-12-01','concluida','preservado')").run(empresa);
  const rotas=new Map(),app={}; for(const metodo of ['get','post','put','delete']) app[metodo]=(url,...h)=>rotas.set(`${metodo} ${url}`,h); require('../backend/routes/noticias-routes')(app);
  let status=200,corpo; const req={svcEmpresaId:empresa,session:{role:'admin'},body:{todas:true}},res={status(s){status=s;return this;},json(c){corpo=c;return this;}};
  const handlers=rotas.get('post /api/ia-service/noticias/registros/limpar'); async function passo(i){if(handlers[i]) await handlers[i](req,res,()=>passo(i+1));} await passo(0);
  assert.equal(status,200); assert.equal(corpo.removidas,1); assert.equal(db.prepare('SELECT count(*) n FROM noticias_registros WHERE empresa_id=?').get(empresa).n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_registros WHERE empresa_id=?').get(outra).n,1);
  assert.equal(db.prepare('SELECT verificado_em FROM noticias_fila WHERE empresa_id=?').get(empresa).verificado_em,null);
  assert.equal(db.prepare('SELECT resumo FROM noticias_agenda_execucoes WHERE empresa_id=?').get(empresa).resumo,'preservado');
  assert.equal((await coleta.executar(empresa,f.id,{buscar})).total,1);
});

test('rotas exigem rotina para leitura e administrador para configurar', async () => {
  const permissoes = require('../../IAHUB/backend/permissoes/database');
  const original = permissoes.getRotinas;
  permissoes.getRotinas = () => ['svc-noticias'];
  const rotas = new Map();
  const app = {};
  for (const metodo of ['get', 'post', 'put', 'delete']) app[metodo] = (url, ...handlers) => rotas.set(`${metodo} ${url}`, handlers);
  require('../backend/routes/noticias-routes')(app);
  async function chamar(chave, req) {
    let codigo = 200, corpo;
    const res = { status(c) { codigo = c; return this; }, json(v) { corpo = v; return this; } };
    const handlers = rotas.get(chave);
    async function executar(indice) { if (handlers[indice]) await handlers[indice](req, res, () => executar(indice + 1)); }
    await executar(0);
    return { codigo, corpo };
  }
  try {
    const comum = { svcEmpresaId: 1, session: { user_id: 1, role: 'user' }, body: {} };
    assert.equal((await chamar('post /api/ia-service/noticias/fontes/exemplos', comum)).codigo, 403);
    assert.equal((await chamar('put /api/ia-service/noticias/fontes/situacao-em-lote', { ...comum, body: { ativa: true } })).codigo, 403);
    assert.equal((await chamar('put /api/ia-service/noticias/fontes/:id/situacao', { ...comum, params: {id:'1'}, body: { ativa: true } })).codigo, 403);
    const leitura = await chamar('get /api/ia-service/noticias/registros', comum);
    assert.equal(leitura.codigo, 200);
    assert.ok(leitura.corpo.every(r => r.fonte_id === fontes.listar(1)[0].id));
    const registroId = leitura.corpo[0].id;
    const rotaSituacao = 'put /api/ia-service/noticias/registros/:id/situacao';
    assert.equal((await chamar(rotaSituacao, { ...comum, params: { id: String(registroId) }, body: { ativa: false } })).codigo, 200);
    assert.equal((await chamar(rotaSituacao, { ...comum, svcEmpresaId: 2, params: { id: String(registroId) }, body: { ativa: true } })).codigo, 404);
    assert.equal(db.prepare('SELECT ativa FROM noticias_registros WHERE id=?').get(registroId).ativa, 0);
    assert.equal((await chamar('get /api/ia-service/noticias/agenda', comum)).codigo, 403);
    permissoes.getRotinas = () => ['svc-noticias-agendamento'];
    assert.equal((await chamar('get /api/ia-service/noticias/agenda', comum)).codigo, 200);
    assert.equal((await chamar('put /api/ia-service/noticias/agenda', { ...comum, body: { ativa: false, intervaloMinutos: 60, destinatarios: [], grupos: [] } })).codigo, 200);
    assert.equal((await chamar('get /api/ia-service/noticias/registros', comum)).codigo, 403);
    assert.equal((await chamar('get /api/ia-service/noticias/coletas', comum)).codigo, 200);
    assert.equal((await chamar('post /api/ia-service/noticias/fontes/exemplos', comum)).codigo, 403);
    permissoes.getRotinas = () => [];
    assert.equal((await chamar('get /api/ia-service/noticias/registros', comum)).codigo, 403);
    assert.equal((await chamar('put /api/ia-service/noticias/agenda', comum)).codigo, 403);
  } finally { permissoes.getRotinas = original; }
});

test('fila continua após dez links e alcança todos sem misturar empresas', async () => {
  const fonte = fontes.criar(41, { sistema: 'Sistema', nome: 'Índice', url: 'https://fila.example/' });
  const indice = '<h1>Índice</h1><article>' + 'Texto técnico. '.repeat(10) + Array.from({ length: 25 }, (_, i) => `<a href="/atualizacao-${i}">Atualização ${i}</a>`).join('') + '</article>';
  const buscar = async url => ({ raw: url === fonte.url ? indice : `<h1>${url}</h1><article>${'Conteúdo técnico. '.repeat(10)}</article>` });
  const lotes = [];
  for (let i = 0; i < 3; i++) lotes.push(await coleta.executar(41, fonte.id, { buscar }));
  assert.deepEqual(lotes.map(x => x.filaRestante), [15, 5, 0]);
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_registros WHERE empresa_id=41').get().n, 26);
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_fila WHERE empresa_id=42').get().n, 0);
});

test('fila retoma links após falha e impede edição durante coleta', async () => {
  const fonte = fontes.criar(44, { sistema: 'Sistema', nome: 'Índice', url: 'https://fila-falha.example/' });
  const indice = '<h1>Índice</h1><article>' + 'Texto técnico. '.repeat(10) + '<a href="/atualizacao-1">Atualização</a></article>';
  let falhar = true;
  const buscar = async url => {
    if (url === fonte.url) {
      assert.throws(() => fontes.atualizar(44, fonte.id, { ...fonte, ativa: false }), /durante uma coleta/);
      return { raw: indice };
    }
    if (falhar) throw new Error('temporariamente indisponível');
    return { raw: '<h1>Atualização</h1><article>' + 'Texto técnico. '.repeat(10) + '</article>' };
  };
  const primeira = await coleta.executar(44, fonte.id, { buscar });
  assert.equal(primeira.erros.length, 1);
  falhar = false;
  const segunda = await coleta.executar(44, fonte.id, { buscar });
  assert.equal(segunda.total, 1);
  assert.equal(db.prepare('SELECT ultimo_erro FROM noticias_fila WHERE empresa_id=44').get().ultimo_erro, null);
});

test('coleta restringe protocolo, segue configuração segura e não enfileira PDFs', async () => {
  const fonte = fontes.criar(71, { sistema: 'SoftExpert', nome: 'Documentação', url: 'https://documentation.softexpert.com/' });
  const visitados = [];
  const buscar = async (url, opcoes) => {
    assert.equal(opcoes.maxRedirects, 3); assert.equal(opcoes.httpsApenas, true); assert.equal(opcoes.somenteIPv4, true);
    visitados.push(url);
    if (url === fonte.url) return { finalUrl: 'https://documentation.softexpert.com/pt-br/', raw: '<h1>Índice</h1><article>' + 'Texto. '.repeat(30) + '<a href="https://documents.softexpert.com/atualizacao">Atualização</a><a href="/atualizacao.pdf">Atualização PDF</a><a href="https://softexpert.com.evil.example/atualizacao">Atualização falsa</a></article>' };
    return { raw: '<h1>Atualização</h1><article>' + 'Detalhe. '.repeat(30) + '</article>' };
  };
  await coleta.executar(71, fonte.id, { buscar });
  assert.equal(visitados.length, 2);
  assert.equal(visitados[1], 'https://documents.softexpert.com/atualizacao');
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_fila WHERE empresa_id=71').get().n, 1);
});

test('coleta não grava se perder a trava durante acesso à fonte', async () => {
  const fonte = fontes.criar(73, { sistema: 'X', nome: 'Y', url: 'https://trava.example/' });
  await assert.rejects(coleta.executar(73, fonte.id, { buscar: async () => {
    db.prepare("UPDATE noticias_travas SET dono='outro' WHERE empresa_id=73 AND fonte_id=?").run(fonte.id);
    return { raw: '<h1>Notícia</h1><article>' + 'conteúdo '.repeat(40) + '</article>' };
  } }), /trava da coleta expirou/);
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_registros WHERE empresa_id=73').get().n, 0);
  assert.equal(db.prepare('SELECT dono FROM noticias_travas WHERE empresa_id=73').get().dono, 'outro');
});

test('artigo público da Central TOTVS usa API oficial se HTML estiver bloqueado', async () => {
  const url = 'https://centraldeatendimento.totvs.com/hc/pt-br/articles/123456-exemplo';
  const fonte = fontes.criar(74, { sistema: 'TOTVS', nome: 'Central', url });
  const visitados = [];
  const buscar = async (destino, opcoes) => {
    visitados.push(destino);
    if (destino === url) throw new Error('HTTP 403');
    assert.equal(opcoes.httpsApenas, true);
    return { raw: JSON.stringify({ article: { title: 'Boletim técnico', body: '<p>' + 'Detalhe do boletim. '.repeat(10) + '</p>' } }) };
  };
  const resultado = await coleta.executar(74, fonte.id, { buscar });
  assert.equal(resultado.total, 1);
  assert.equal(visitados[1], 'https://centraldeatendimento.totvs.com/api/v2/help_center/pt-br/articles/123456.json');
  assert.equal(db.prepare('SELECT titulo FROM noticias_registros WHERE empresa_id=74').get().titulo, 'Boletim técnico');
});

test('portal Protheus extrai referências estáticas sem executar JavaScript', async () => {
  const fonte = fontes.criar(75, { sistema: 'TOTVS', nome: 'Portal', url: 'https://protheus-release.totvs.io/' });
  const visitados = [];
  const buscar = async (url, opcoes) => {
    visitados.push(url);
    if (url === fonte.url) return { raw: '<title>Portal</title><script src="/static/js/main.a123.js"></script>' };
    if (url.endsWith('.js')) {
      assert.deepEqual(opcoes.contentTypes, ['application/javascript', 'text/javascript']);
      return { raw: 'const doc="https://tdn.totvs.com/pages/viewpage.action?pageId=123"; const proibido="https://evil.example/";' };
    }
    return { raw: '<title>Documento TOTVS</title><article>' + 'Detalhes oficiais. '.repeat(10) + '</article>' };
  };
  const resultado = await coleta.executar(75, fonte.id, { buscar });
  assert.equal(resultado.total, 1);
  assert.deepEqual(resultado.erros, []);
  assert.ok(visitados.includes('https://tdn.totvs.com/pages/viewpage.action?pageId=123'));
  assert.ok(!visitados.some(url => url.includes('evil.example')));
});

test('portal de releases mantém o 403 do TDN e recupera categoria antiga da Central sem publicar o índice', async () => {
  const empresa = 3108;
  const fonte = fontes.criar(empresa, { sistema: 'TOTVS Protheus', nome: 'Releases', url: 'https://protheus-release.totvs.io/' });
  const tdn = 'https://tdn.totvs.com/x/RNE6Ow';
  const central = 'https://centraldeatendimento.totvs.com';
  const categoria = central + '/hc/categories/204298608';
  const artigo = central + '/hc/pt-br/articles/123-Protheus';
  const buscar = async url => {
    if (url === fonte.url) return { raw: '<script src="/static/js/main.abc.js"></script>' };
    if (url.endsWith('.js')) return { raw: JSON.stringify([tdn, categoria]) };
    if (url === tdn) throw new Error('HTTP 403');
    if (url === categoria) throw new Error('HTTP 404');
    if (url.startsWith(central + '/api/v2/help_center/pt-br/categories/204298608/articles.json?')) {
      return { raw: JSON.stringify({ articles: [{ title: 'Atualização Protheus', html_url: artigo }] }) };
    }
    if (url === artigo) return { raw: '<h1>Atualização Protheus</h1><article>' + 'Atualização do Protheus. '.repeat(10) + '</article>' };
    throw new Error('URL inesperada ' + url);
  };
  const primeira = await coleta.executar(empresa, fonte.id, { buscar });
  assert.equal(primeira.total, 0);
  assert.equal(primeira.erros.length, 1);
  assert.match(primeira.erros[0], /HTTP 403/);
  assert.equal(primeira.filaRestante, 1);
  const segunda = await coleta.executar(empresa, fonte.id, { buscar });
  assert.equal(segunda.total, 1);
  assert.equal(db.prepare('SELECT url FROM noticias_registros WHERE empresa_id=?').get(empresa).url, artigo);
});

test('recusas são terminais, entregas são consultadas e estados órfãos ficam incertos', async () => {
  agenda.salvar(72, { ativa: true, intervaloMinutos: 1440, destinatarios: [{ nome: 'Ana', telefone: '5592999999999' }], grupos: [] });
  const fonte = fontes.criar(72, { sistema: 'X', nome: 'Y', url: 'https://envio.example/' });
  await coleta.executar(72, fonte.id, { buscar: async () => ({ raw: '<h1>Nova</h1><article>' + 'detalhe '.repeat(40) + '</article>' }) });
  let tentativas = 0;
  await agenda.enviarPendentes(72, { enviar: async () => { tentativas++; return { destinatarios: [{ mensagemId: null, erro: 'Número recusado' }] }; } });
  assert.equal(db.prepare('SELECT situacao FROM noticias_envios WHERE empresa_id=72').get().situacao, 'recusada');
  await agenda.enviarPendentes(72, { enviar: async () => { tentativas++; return {}; } });
  assert.equal(tentativas, 1);
  db.prepare("UPDATE noticias_envios SET situacao='aceita', mensagem_id='m72' WHERE empresa_id=72").run();
  await agenda.sincronizarEntregas(72, { consultar: async (_e, ids) => ({ [ids[0]]: { estado: 'entregue' } }) });
  assert.equal(db.prepare('SELECT situacao FROM noticias_envios WHERE empresa_id=72').get().situacao, 'entregue');
  db.prepare("INSERT INTO noticias_envios_grupos (empresa_id, registro_id, hash, grupos_json, situacao, atualizado_em) SELECT empresa_id, id, hash, '[\"g\"]', 'enviando', '2000-01-01T00:00:00.000Z' FROM noticias_registros WHERE empresa_id=72").run();
  await agenda.enviarGruposPendentes(72, { enviar: async () => { throw new Error('não deveria enviar'); } });
  assert.equal(db.prepare('SELECT situacao FROM noticias_envios_grupos WHERE empresa_id=72').get().situacao, 'incerto');
});

test('endereços IPv4 mapeados em IPv6 obedecem às mesmas restrições', () => {
  const web = require('../backend/services/safe-web-fetch-service');
  for (const ip of ['::ffff:169.254.169.254', '::ffff:7f00:1', '0:0:0:0:0:ffff:0a00:1']) assert.equal(web.isIpBloqueado(ip), true, ip);
  assert.equal(web.isIpBloqueado('::ffff:8.8.8.8'), false);
});

test('agenda pode ser desligada com grupos preservados quando IA Command está indisponível', async () => {
  agenda.salvar(88, { ativa: true, intervaloMinutos: 60, destinatarios: [], grupos: ['grupo-1'] });
  const avisos = require('../backend/services/jade-pa-aviso-service');
  const original = avisos.listarGrupos;
  avisos.listarGrupos = async () => { throw new Error('serviço indisponível'); };
  const rotas = new Map(), app = {};
  for (const metodo of ['get', 'post', 'put', 'delete']) app[metodo] = (url, ...handlers) => rotas.set(`${metodo} ${url}`, handlers);
  require('../backend/routes/noticias-routes')(app);
  const req = { svcEmpresaId: 88, session: { role: 'admin' }, body: { ativa: false, intervaloMinutos: 60, destinatarios: [], grupos: ['grupo-1'] } };
  let codigo = 200;
  const res = { status(c) { codigo = c; return this; }, json() { return this; } };
  const handlers = rotas.get('put /api/ia-service/noticias/agenda');
  async function executar(i) { if (handlers[i]) await handlers[i](req, res, () => executar(i + 1)); }
  try { await executar(0); } finally { avisos.listarGrupos = original; }
  assert.equal(codigo, 200);
  assert.equal(agenda.obter(88).ativa, false);
  assert.deepEqual(agenda.obter(88).grupos, ['grupo-1']);
});

test('coleta com agenda desligada não enfileira destinatários', async () => {
  agenda.salvar(89, { ativa: false, intervaloMinutos: 60, destinatarios: [{ nome: 'Ana', telefone: '5592999999999' }], grupos: ['grupo-1'] });
  const fonte = fontes.criar(89, { sistema: 'X', nome: 'Y', url: 'https://desligado.example/' });
  await coleta.executar(89, fonte.id, { buscar: async () => ({ raw: '<h1>Notícia</h1><article>' + 'conteúdo '.repeat(40) + '</article>' }) });
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_envios WHERE empresa_id=89').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_envios_grupos WHERE empresa_id=89').get().n, 0);
});

test('envios concorrentes a pessoas fazem uma única chamada e órfãos não são repetidos', async () => {
  agenda.salvar(90, { ativa: true, intervaloMinutos: 60, destinatarios: [{ nome: 'Ana', telefone: '5592999999999' }], grupos: [] });
  const fonte = fontes.criar(90, { sistema: 'X', nome: 'Y', url: 'https://concorrente.example/' });
  await coleta.executar(90, fonte.id, { buscar: async () => ({ raw: '<h1>Notícia</h1><article>' + 'conteúdo '.repeat(40) + '</article>' }) });
  let liberar, chamadas = 0;
  const espera = new Promise(resolve => { liberar = resolve; });
  const enviar = async () => { chamadas++; await espera; return { destinatarios: [{ mensagemId: 'm90' }] }; };
  const primeira = agenda.enviarPendentes(90, { enviar });
  const segunda = agenda.enviarPendentes(90, { enviar });
  liberar(); await Promise.all([primeira, segunda]);
  assert.equal(chamadas, 1);
  db.prepare("UPDATE noticias_envios SET situacao='enviando', mensagem_id=NULL, atualizado_em='2000-01-01T00:00:00.000Z' WHERE empresa_id=90").run();
  await agenda.enviarPendentes(90, { enviar });
  assert.equal(chamadas, 1);
  assert.equal(db.prepare('SELECT situacao FROM noticias_envios WHERE empresa_id=90').get().situacao, 'incerto');
});

test('remoção de grupo e desativação impedem envio pendente', async () => {
  agenda.salvar(91, { ativa: true, intervaloMinutos: 60, destinatarios: [], grupos: ['g1'] });
  const fonte = fontes.criar(91, { sistema: 'X', nome: 'Y', url: 'https://grupos.example/' });
  await coleta.executar(91, fonte.id, { buscar: async () => ({ raw: '<h1>Notícia</h1><article>' + 'conteúdo '.repeat(40) + '</article>' }) });
  agenda.salvar(91, { ativa: true, intervaloMinutos: 60, destinatarios: [], grupos: [] });
  let chamadas = 0;
  await agenda.enviarGruposPendentes(91, { enviar: async () => { chamadas++; return { enviados: 1 }; } });
  assert.equal(chamadas, 0);
  assert.equal(db.prepare('SELECT situacao FROM noticias_envios_grupos WHERE empresa_id=91').get().situacao, 'cancelado');
});

test('falha total para grupo é registrada como erro', async () => {
  agenda.salvar(92, { ativa: true, intervaloMinutos: 60, destinatarios: [], grupos: ['g1'] });
  const fonte = fontes.criar(92, { sistema: 'X', nome: 'Y', url: 'https://grupo-falha.example/' });
  await coleta.executar(92, fonte.id, { buscar: async () => ({ raw: '<h1>Notícia</h1><article>' + 'conteúdo '.repeat(40) + '</article>' }) });
  const r = await agenda.enviarGruposPendentes(92, { enviar: async () => ({ total: 1, enviados: 0, falhas: [{ erro: 'falha' }] }) });
  assert.equal(r.erros.length, 1);
  assert.equal(db.prepare('SELECT situacao FROM noticias_envios_grupos WHERE empresa_id=92').get().situacao, 'erro');
});

test('carga automática é única, restrita à J2A e preserva base já existente', () => {
  const empresas = [{ id: 51, razao_social: 'J2A Consultoria' }, { id: 52, razao_social: 'J2A TESTE' }, { id: 53, razao_social: 'Outra empresa' }];
  assert.equal(cargaInicial.executar(empresas).situacao, 'exemplos_inseridos');
  assert.equal(fontes.listar(51).length, require('../backend/services/noticias-fontes-exemplo.json').length);
  assert.equal(fontes.listar(52).length, 0);
  assert.equal(fontes.listar(53).length, 0);
  assert.equal(cargaInicial.executar(empresas).situacao, 'ja_verificada');
  assert.equal(cargaInicial.executar([{ id: 61, razao_social: 'J2A Consultoria' }, { id: 62, razao_social: 'J2A Consultoria' }]).situacao, 'empresa_nao_identificada');
  fontes.criar(63, { sistema: 'Existente', nome: 'Fonte', url: 'https://existente.example/' });
  assert.equal(cargaInicial.executar([{ id: 63, razao_social: 'J2A Consultoria' }]).situacao, 'base_existente_preservada');
  assert.equal(fontes.listar(63).length, 1);
});


test('fila permite cancelar somente pendencias da empresa e agenda, preservando a deduplicacao', async () => {
  const rotas=new Map(),app={}; for(const metodo of ['get','post','put','delete']) app[metodo]=(url,...h)=>rotas.set(metodo+' '+url,h); require('../backend/routes/noticias-routes')(app);
  async function chamar(metodo,url,empresa,body={},query={}) {let resposta,status=200;const req={svcEmpresaId:empresa,session:{role:'admin'},body,query},res={set(){return this;},status(n){status=n;return this;},json(v){resposta=v;return this;}};const hs=rotas.get(metodo+' '+url);async function passo(i){if(hs[i])await hs[i](req,res,()=>passo(i+1));}await passo(0);return {status,resposta};}
  const rota='/api/ia-service/noticias/fila-pendente', fila=await chamar('get',rota,501); assert.equal(fila.resposta.itens.length,1);
  const item=fila.resposta.itens[0], outro=await chamar('post',rota+'/remover',502,{agendaId:item.agenda_id,ids:[item.fila_id]}); assert.equal(outro.status,404);
  const filtrada=await chamar('get',rota,501,{}, {agenda_id:String(item.agenda_id)}); assert.equal(filtrada.resposta.itens.length,1);
  const removido=await chamar('post',rota+'/remover',501,{agendaId:item.agenda_id,ids:[item.fila_id]}); assert.equal(removido.resposta.removidas,1);
  const repetido=await chamar('post',rota+'/remover',501,{agendaId:item.agenda_id,ids:[item.fila_id]}); assert.equal(repetido.resposta.naoRemovidas,1);
  const registro=db.prepare('SELECT * FROM noticias_agenda_envios WHERE rowid=?').get(item.fila_id); assert.equal(registro.situacao,'cancelado');
  const service=require('../backend/services/noticias-agendas-service'); service.enfileirar(db,501,registro.registro_id,registro.hash,new Date().toISOString()); assert.equal(db.prepare('SELECT situacao FROM noticias_agenda_envios WHERE rowid=?').get(item.fila_id).situacao,'cancelado');
});


test('historico identifica fonte da mesma empresa e preserva coleta sem fonte', async () => {
  const routes=new Map(),app={}; for(const method of ['get','post','put','delete']) app[method]=(url,...handlers)=>routes.set(method+' '+url,handlers); require('../backend/routes/noticias-routes')(app);
  const source=fontes.criar(919,{sistema:'Protheus',nome:'Fonte oficial',url:'https://example.com/'});
  db.prepare("INSERT INTO noticias_coletas (empresa_id,fonte_id,inicio,situacao,total) VALUES (?,?,?,'erro',0)").run(919,source.id,new Date().toISOString());
  db.prepare("INSERT INTO noticias_coletas (empresa_id,fonte_id,inicio,situacao,total) VALUES (?,?,?,'erro',0)").run(920,source.id,new Date().toISOString());
  async function consultar(empresa){let result;const req={svcEmpresaId:empresa,session:{role:'admin'}},res={status(){return this;},json(v){result=v;return this;}};const hs=routes.get('get /api/ia-service/noticias/coletas');async function next(i){if(hs[i])await hs[i](req,res,()=>next(i+1));}await next(0);return result;}
  assert.equal((await consultar(919))[0].fonte,'Fonte oficial'); assert.equal((await consultar(920))[0].fonte,null);
});


test('extrai data de publicacao de artigo em JSON-LD sem confundir atualizacao', () => {
  const artigo=coleta.artigo('<script type="application/ld+json">'+JSON.stringify({'@graph':[{'@type':'Organization',datePublished:'2000-01-01'},{'@type':'NewsArticle',datePublished:'2026-12-03T10:30:00-04:00',dateModified:'2026-12-05'}]})+'</script><title>Noticia</title><article>Texto</article>','https://example.com/');
  assert.equal(artigo.publicadaEm,'2026-12-03');
  assert.equal(artigo.publicadaDataHora,'2026-12-03T10:30:00-04:00');
  assert.equal(coleta.artigo('<script type="application/ld+json">'+JSON.stringify({'@type':'Article',dateModified:'2026-12-05'})+'</script><h1>Teste</h1>','https://example.com/').publicadaEm,null);
});


test('agendamento 00:29 mantem fuso de Cuiaba na virada do dia', () => {
  const config={timezone:'America/Cuiaba',tipo:'weekly',horario:{times:['00:29'],weekdays:[1]},intervaloMinutos:60};
  const proxima=horarios.calcular(config,new Date('2026-12-06T12:00:00Z'));
  assert.equal(proxima,'2026-12-07T04:29:00.000Z');
  const formatador=new Intl.DateTimeFormat('pt-BR',{timeZone:config.timezone,dateStyle:'short',timeStyle:'short'});
  assert.match(formatador.format(new Date(proxima)),/07\/12\/2026,? 00:29/);
});


test('consulta detalhe do IA Talk solicita conteudo e preserva destino mascarado', async () => {
  const talk=require('../backend/services/iatalk-envio-service'), store=require('../../IAHUB/backend/parametros/store'), origValores=store.valores, origFetch=global.fetch; let url;
  store.valores=()=>({'iatalk.envio.token':'token-teste'});
  global.fetch=async endereco=>{url=String(endereco);return {ok:true,json:async()=>({id:'msg_1',estado:'entregue',para_mascarado:'+55 65 9****-0010',texto:'Mensagem real'})};};
  try { const r=await talk.detalheMensagem(1,'msg_1');assert.match(url,/incluir_conteudo=1/);assert.equal(r.texto,'Mensagem real');assert.equal(r.destinatario,'+55 65 9****-0010'); } finally {store.valores=origValores;global.fetch=origFetch;}
});


test('limpeza de historico isola empresa, preserva fila e bloqueia execucao ativa',()=>{
  const svc=require('../backend/services/noticias-agendas-service'), empresa=981, outra=982;
  const base={nome:'Limpeza',ativa:false,tipo:'intervalo',intervaloMinutos:60,timezone:'America/Manaus',horario:{},grupos:[],talkGrupos:[],talkModelo:false,destinatarios:[]};
  const a=svc.salvar(empresa,null,base), b=svc.salvar(outra,null,base);
  const add=db.prepare("INSERT INTO noticias_agenda_execucoes (empresa_id,agenda_id,inicio,situacao) VALUES (?,?,?,'concluida')");
  const e=Number(add.run(empresa,a.id,'2026-12-01T12:00:00.000Z').lastInsertRowid), f=Number(add.run(empresa,a.id,'2026-12-02T12:00:00.000Z').lastInsertRowid), g=Number(add.run(outra,b.id,'2026-12-01T12:00:00.000Z').lastInsertRowid);
  db.prepare("INSERT INTO noticias_agenda_execucao_entregas (empresa_id,agenda_id,execucao_id,registro_id,noticia,tipo,destinatario,situacao,atualizado_em) VALUES (?,?,?,1,'Teste','pessoa','Ana','entregue',?)").run(empresa,a.id,e,'2026-12-01');
  db.prepare("INSERT INTO noticias_agenda_envios (empresa_id,agenda_id,registro_id,hash,tipo,destino,situacao,atualizado_em) VALUES (?,?,1,'hash','pessoa','55','pendente',?)").run(empresa,a.id,'2026-12-01');
  assert.throws(()=>svc.limparHistorico(outra,a.id,e),x=>x.status===404);
  assert.equal(svc.limparHistorico(empresa,a.id,e).removidas,1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM noticias_agenda_execucao_entregas WHERE execucao_id=?').get(e).n,0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM noticias_agenda_envios WHERE empresa_id=?').get(empresa).n,1);
  db.prepare("UPDATE noticias_agenda_execucoes SET situacao='executando' WHERE id=?").run(f);
  assert.throws(()=>svc.limparHistorico(empresa,a.id),x=>x.status===409);
  db.prepare("UPDATE noticias_agenda_execucoes SET situacao='concluida' WHERE id=?").run(f);
  assert.equal(svc.limparHistorico(empresa,a.id).removidas,1); assert.equal(db.prepare('SELECT COUNT(*) n FROM noticias_agenda_execucoes WHERE id=?').get(g).n,1); assert.equal(svc.obter(empresa,a.id).nome,'Limpeza');
});

test('limpeza opcional da fila remove apenas registros da agenda e bloqueia envio em andamento',()=>{
  const svc=require('../backend/services/noticias-agendas-service'), empresa=983, outra=984;
  const base={nome:'Limpeza com fila',ativa:false,tipo:'intervalo',intervaloMinutos:60,timezone:'America/Manaus',horario:{},grupos:[],talkGrupos:[],talkModelo:false,destinatarios:[]};
  const a=svc.salvar(empresa,null,base), b=svc.salvar(empresa,null,{...base,nome:'Outra'}), c=svc.salvar(outra,null,base);
  const add=db.prepare("INSERT INTO noticias_agenda_envios (empresa_id,agenda_id,registro_id,hash,tipo,destino,situacao,atualizado_em) VALUES (?,?,1,'hash','pessoa','55',?,'2026-12-01')");
  add.run(empresa,a.id,'pendente'); add.run(empresa,b.id,'pendente'); add.run(outra,c.id,'pendente');
  db.prepare("INSERT INTO noticias_agenda_execucoes (empresa_id,agenda_id,inicio,situacao) VALUES (?,?,'2026-12-01','concluida')").run(empresa,a.id);
  assert.throws(()=>svc.limparHistorico(empresa,a.id,1,{limparFila:true}),e=>e.status===400);
  db.prepare("UPDATE noticias_agenda_envios SET situacao='enviando' WHERE empresa_id=? AND agenda_id=?").run(empresa,a.id);
  assert.throws(()=>svc.limparHistorico(empresa,a.id,null,{limparFila:true}),e=>e.status===409);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM noticias_agenda_execucoes WHERE empresa_id=? AND agenda_id=?').get(empresa,a.id).n,1);
  db.prepare("UPDATE noticias_agenda_envios SET situacao='pendente' WHERE empresa_id=? AND agenda_id=?").run(empresa,a.id);
  assert.deepEqual(svc.limparHistorico(empresa,a.id,null,{limparFila:true}),{removidas:1,filaRemovida:1});
  assert.equal(db.prepare('SELECT COUNT(*) n FROM noticias_agenda_envios WHERE agenda_id IN (?,?)').get(b.id,c.id).n,2);
});

test('remoção de registros anteriores respeita agenda, empresa e estado do envio',async()=>{
  const svc=require('../backend/services/noticias-agendas-service'), empresa=12011;
  const base={nome:'Fila histórica',ativa:false,tipo:'intervalo',intervaloMinutos:60,timezone:'America/Manaus',horario:{},grupos:[],talkGrupos:[],talkModelo:false,destinatarios:[]};
  const a=svc.salvar(empresa,null,base),b=svc.salvar(empresa+1,null,base);
  const add=db.prepare("INSERT INTO noticias_agenda_envios (empresa_id,agenda_id,registro_id,hash,tipo,destino,situacao,atualizado_em) VALUES (?,?,1,'hash','pessoa',?,?,'2026-12-01')");
  const finalizado=Number(add.run(empresa,a.id,'55','entregue').lastInsertRowid),emEnvio=Number(add.run(empresa,a.id,'56','aguardando').lastInsertRowid),outraEmpresa=Number(add.run(empresa+1,b.id,'55','entregue').lastInsertRowid);
  const rotas=new Map(),app={};for(const metodo of ['get','post','put','delete'])app[metodo]=(url,...h)=>rotas.set(`${metodo} ${url}`,h);require('../backend/routes/noticias-routes')(app);
  let status=200,corpo;const req={svcEmpresaId:empresa,session:{role:'admin'},params:{id:String(a.id)},body:{ids:[finalizado,emEnvio,outraEmpresa]}},res={status(n){status=n;return this;},json(v){corpo=v;return this;}},hs=rotas.get('post /api/ia-service/noticias/agendas/:id/historico/fila/remover');async function passo(i){if(hs[i])await hs[i](req,res,()=>passo(i+1));}await passo(0);
  assert.equal(status,200);assert.deepEqual(corpo,{removidas:1,naoRemovidas:2});
  assert.equal(db.prepare('SELECT COUNT(*) n FROM noticias_agenda_envios WHERE rowid IN (?,?)').get(emEnvio,outraEmpresa).n,2);
});


test('job de noticias coleta fonte ativa, envia para pessoa e registra historico', async()=>{
  const svc=require('../backend/services/noticias-agendas-service'), job=require('../backend/jobs/noticias-job'), web=require('../backend/services/safe-web-fetch-service'), talk=require('../backend/services/iatalk-envio-service'), numeros=require('../../IAHUB/backend/platform-numeros-ia-service');
  const orig={buscar:web.fetchTextoSeguro,enviar:talk.enviarNoticiaModelo,consultar:talk.situacaoDasMensagens,numeros:numeros.listar}; let mensagens=0;
  numeros.listar=empresa=>empresa===989?[{id:'ana',nome:'Ana',numero:'5565999999999',situacao:'ativo'}]:[];
  web.fetchTextoSeguro=async url=>({raw:'<h1>Noticia do sistema</h1><article>'+('Atualizacao de seguranca do sistema. '.repeat(12))+'</article>',finalUrl:url});
  talk.enviarNoticiaModelo=async(empresa,destino,noticia)=>{assert.equal(empresa,989);assert.equal(destino.numero,'+5565999999999');assert.match(noticia.titulo,/Noticia/);mensagens++;return {mensagemId:'msg_integracao'};};
  talk.situacaoDasMensagens=async()=>({'msg_integracao':{estado:'aceita'}});
  try {
    const a=svc.salvar(989,null,{nome:'Job completo',ativa:true,tipo:'intervalo',intervaloMinutos:60,timezone:'America/Cuiaba',horario:{},destinatarios:[{id:'ana',telefone:'5565999999999',nome:'Ana'}],grupos:[],talkModelo:true,talkGrupos:[]});
    fontes.criar(989,{sistema:'SoftExpert',nome:'Fonte ativa',url:'https://integracao.example/',ativa:true});
    const resultado=await job.executar('989:'+a.id,{origem:'agendado'}); assert.equal(mensagens,1); assert.equal(resultado.resumo.enviosProcessados,1);
    const h=db.prepare('SELECT * FROM noticias_agenda_execucoes WHERE empresa_id=? AND agenda_id=?').get(989,a.id); assert.ok(h);assert.equal(JSON.parse(h.resumo).processados,1);
    assert.equal(db.prepare('SELECT situacao FROM noticias_agenda_envios WHERE empresa_id=? AND agenda_id=?').get(989,a.id).situacao,'aceita');
  } finally {web.fetchTextoSeguro=orig.buscar;talk.enviarNoticiaModelo=orig.enviar;talk.situacaoDasMensagens=orig.consultar;numeros.listar=orig.numeros;}
});


test('historico explica quando itens removidos nao serao reenviados', async()=>{
  const svc=require('../backend/services/noticias-agendas-service'), empresa=990;
  const a=svc.salvar(empresa,null,{nome:'Cancelados',ativa:true,tipo:'intervalo',intervaloMinutos:60,timezone:'America/Cuiaba',horario:{},destinatarios:[],grupos:[],talkModelo:false,talkGrupos:[]});
  db.prepare("INSERT INTO noticias_agenda_envios (empresa_id,agenda_id,registro_id,hash,tipo,destino,situacao,erro,atualizado_em) VALUES (?,?,1,'hash','pessoa','55','cancelado',?,?)").run(empresa,a.id,'Removida da fila pelo usu\u00e1rio.',new Date().toISOString());
  const r=await svc.executar(empresa,a.id,{consultar:async()=>({})}); assert.ok(r.observacoes.some(x=>x.includes('foram removidos da fila'))); assert.ok(r.observacoes.some(x=>x.includes('Nenhum destinatário configurado'))); assert.equal(r.processados,0);
});


test('diagnostico do executor limita agendas pausadas a empresa da sessao',async()=>{
  const jobs=require('../../../modules/jobs/repositorio'),orig={estado:jobs.estadoServico,config:jobs.getConfigJobs,pausa:jobs.pausa}; const rotas=new Map(),app={};for(const metodo of ['get','post','put','delete'])app[metodo]=(url,...hs)=>rotas.set(metodo+' '+url,hs);require('../backend/routes/noticias-routes')(app);
  const ids=db.prepare('SELECT id FROM noticias_agendas WHERE empresa_id=? AND excluida=0').all(501).map(x=>x.id);const chamadas=[];
  jobs.estadoServico=()=>({ativo:true});jobs.getConfigJobs=()=>({modo:'site'});jobs.pausa=(job,instancia)=>{chamadas.push(instancia);return instancia==='501:'+ids[0]?{}:null;};
  try {let corpo,status=200;const req={svcEmpresaId:501,session:{role:'admin'}},res={set(){return this;},status(n){status=n;return this;},json(v){corpo=v;return this;}};const hs=rotas.get('get /api/ia-service/noticias/estado-executor');async function passo(i){if(hs[i])await hs[i](req,res,()=>passo(i+1));}await passo(0);assert.equal(status,200);assert.deepEqual(corpo.pausadas,[ids[0]]);assert.ok(chamadas.every(v=>v.startsWith('501:')));}
  finally {jobs.estadoServico=orig.estado;jobs.getConfigJobs=orig.config;jobs.pausa=orig.pausa;}
});


test('IA Talk detalha campos recusados e motivo da falha posterior',async()=>{
  const talk=require('../backend/services/iatalk-envio-service'),store=require('../../IAHUB/backend/parametros/store'),orig={valores:store.valores,fetch:global.fetch};
  store.valores=()=>({'iatalk.envio.token':'token-teste'});
  try {
    global.fetch=async()=>({ok:false,status:422,json:async()=>({erro:{codigo:'requisicao_invalida',mensagem:'Confira os campos.',campos:{modelo:'Modelo inativo',destino:'Numero invalido'}}})});
    await assert.rejects(()=>talk.enviarNoticiaModelo(1,{tipo:'telefone',numero:'+5565999999999'},{id:1,titulo:'Aviso',sistema:'S',url:'https://example.com'},'chave-teste'),e=>e.status===422&&/modelo: Modelo inativo/.test(e.message)&&/destino: Numero invalido/.test(e.message));
    global.fetch=async()=>({ok:true,json:async()=>({estado:'falhou',historico_estados:[{estado:'aceita',detalhe:'aceita'},{estado:'falhou',detalhe:'Canal desconectado'}]})});
    const estados=await talk.situacaoDasMensagens(1,['msg_1']); assert.equal(estados.msg_1.detalhe,'Canal desconectado');
  } finally {store.valores=orig.valores;global.fetch=orig.fetch;}
});

test('falha de configuracao fica detalhada por destinatario e nao reenvia automaticamente',async()=>{
  const svc=require('../backend/services/noticias-agendas-service'), numeros=require('../../IAHUB/backend/platform-numeros-ia-service'),original=numeros.listar,empresa=991;
  numeros.listar=e=>e===empresa?[{id:'ana',nome:'Ana',numero:'5565999999999',situacao:'ativo'}]:[];
  try {
    const a=svc.salvar(empresa,null,{nome:'Falha',ativa:true,tipo:'intervalo',intervaloMinutos:60,timezone:'America/Cuiaba',horario:{},destinatarios:[{id:'ana',nome:'Ana',telefone:'5565999999999'}],grupos:[],talkModelo:true,talkGrupos:[]});
    const fonte=fontes.criar(empresa,{sistema:'SoftExpert',nome:'Fonte',url:'https://falha.example/'});
    await coleta.executar(empresa,fonte.id,{buscar:async()=>({raw:'<h1>Boletim importante</h1><article>'+('Conteudo tecnico. '.repeat(20))+'</article>'})});
    let chamadas=0;const enviarModelo=async()=>{chamadas++;throw Object.assign(new Error('IA Talk sem token'),{configuracao:true});};
    const resultado=await svc.executar(empresa,a.id,{enviarModelo,consultar:async()=>({})});
    assert.equal(resultado.situacao,'aviso');assert.match(resultado.erros.join(' '),/Ana.*Boletim importante.*token/i);
    const d=db.prepare('SELECT situacao,detalhe FROM noticias_agenda_execucao_entregas WHERE empresa_id=? AND agenda_id=?').get(empresa,a.id);assert.equal(d.situacao,'recusada');assert.match(d.detalhe,/parâmetros da empresa/);
    await svc.executar(empresa,a.id,{enviarModelo,consultar:async()=>({})});assert.equal(chamadas,1);
  } finally {numeros.listar=original;}
});

test('falha posterior do IA Talk atualiza motivo e situacao do historico correto',async()=>{
  const svc=require('../backend/services/noticias-agendas-service'),empresa=992;
  const a=svc.salvar(empresa,null,{nome:'A',ativa:false,tipo:'intervalo',intervaloMinutos:60,timezone:'America/Cuiaba',horario:{},destinatarios:[],grupos:[],talkModelo:false,talkGrupos:[]});
  const add=db.prepare("INSERT INTO noticias_agenda_execucoes (empresa_id,agenda_id,inicio,situacao) VALUES (?,?,?,'concluida')"),e=Number(add.run(empresa,a.id,'2026-12-05').lastInsertRowid);
  db.prepare("INSERT INTO noticias_agenda_execucao_entregas (empresa_id,agenda_id,execucao_id,registro_id,noticia,tipo,destinatario,situacao,mensagem_id,atualizado_em) VALUES (?,?,?,1,'Aviso','pessoa','Ana','aceita','msg_falha',?)").run(empresa,a.id,e,'2026-12-05');
  const r=await svc.sincronizar(empresa,async()=>({'msg_falha':{estado:'falhou',detalhe:'Numero sem WhatsApp'}}));assert.equal(r.falhas,1);
  const d=db.prepare('SELECT situacao,detalhe FROM noticias_agenda_execucao_entregas WHERE execucao_id=?').get(e);assert.equal(d.situacao,'falhou');assert.match(d.detalhe,/Numero sem WhatsApp/);assert.equal(db.prepare('SELECT situacao FROM noticias_agenda_execucoes WHERE id=?').get(e).situacao,'aviso');
});


test('falha ao consultar numeros autorizados aparece no historico sem perder a pendencia',async()=>{
 const svc=require('../backend/services/noticias-agendas-service'), numeros=require('../../IAHUB/backend/platform-numeros-ia-service'), original=numeros.listar,empresa=993;
 numeros.listar=()=>[{id:'ana',nome:'Ana',numero:'5565999999999',situacao:'ativo'}];
 try {const a=svc.salvar(empresa,null,{nome:'Diagnostico',ativa:true,tipo:'intervalo',intervaloMinutos:60,timezone:'America/Cuiaba',horario:{},destinatarios:[{id:'ana',nome:'Ana',telefone:'5565999999999'}],grupos:[],talkModelo:true,talkGrupos:[]});const f=fontes.criar(empresa,{sistema:'SoftExpert',nome:'Fonte',url:'https://diagnostico.example/'});await coleta.executar(empresa,f.id,{buscar:async()=>({raw:'<h1>Comunicado</h1><article>'+('Texto tecnico. '.repeat(30))+'</article>'})});numeros.listar=()=>{throw new Error('Cadastro indisponivel');};const r=await svc.executar(empresa,a.id,{consultar:async()=>({})});assert.match(r.erros.join(' '),/Ana.*Cadastro indisponivel.*continua pendente/);assert.equal(db.prepare('SELECT situacao FROM noticias_agenda_envios WHERE empresa_id=? AND agenda_id=?').get(empresa,a.id).situacao,'pendente');} finally {numeros.listar=original;}
});

test('secao da Central TOTVS coleta artigos Protheus via API oficial usando data de atualizacao', async () => {
  const secaoUrl = 'https://centraldeatendimento.totvs.com/hc/pt-br/sections/56479483719059-Reforma-Tributaria';
  const artigoUrl = 'https://centraldeatendimento.totvs.com/hc/pt-br/articles/56892316883219-Protheus-SIGACTB';
  const artigoComHora = 'https://centraldeatendimento.totvs.com/hc/pt-br/articles/56892316883220-Protheus-Fiscal';
  const fonte = fontes.criar(994, { sistema: 'TOTVS Protheus', nome: 'Central Reforma', url: secaoUrl });
  const hoje = new Date().toISOString().slice(0, 10);
  const visitados = [];
  const buscar = async (destino) => {
    visitados.push(destino);
    if ([secaoUrl, artigoUrl, artigoComHora].includes(destino)) throw new Error('HTTP 403');
    if (destino.includes('/sections/56479483719059/articles.json')) {
      return { raw: JSON.stringify({ articles: [
        { html_url: artigoUrl, title: 'Cross Segmento - Linha Protheus - SIGACTB' },
        { html_url: artigoComHora, title: 'Protheus - Nota fiscal' },
        { html_url: 'https://centraldeatendimento.totvs.com/hc/pt-br/articles/999-Datasul', title: 'Linha Datasul - Fiscal' }
      ] }) };
    }
    if (destino.includes('/articles/56892316883219.json')) {
      return { raw: JSON.stringify({ article: { title: 'Cross Segmento - Linha Protheus - SIGACTB', created_at: '2020-01-01T00:00:00Z', updated_at: `${hoje}T12:00:00Z`, body: '<p>' + 'Atualizacao contabil Protheus. '.repeat(10) + '</p>' } }) };
    }
    if (destino.includes('/articles/56892316883220.json')) {
      return { raw: JSON.stringify({ article: { title: 'Protheus - Nota fiscal', created_at: `${hoje}T08:20:00-04:00`, updated_at: `${hoje}T12:30:00-04:00`, body: '<p>' + 'Orientação fiscal do Protheus. '.repeat(10) + '</p>' } }) };
    }
    throw new Error('URL inesperada: ' + destino);
  };
  const resultado = await coleta.executar(994, fonte.id, { buscar });
  assert.equal(resultado.total, 2);
  assert.ok(visitados.some(u => u.includes('/sections/56479483719059/articles.json')));
  const salvos = db.prepare('SELECT titulo, publicada_em, publicada_data_hora FROM noticias_registros WHERE empresa_id=994 ORDER BY titulo').all();
  assert.deepEqual(salvos, [
    { titulo: 'Cross Segmento - Linha Protheus - SIGACTB', publicada_em: hoje, publicada_data_hora: null },
    { titulo: 'Protheus - Nota fiscal', publicada_em: hoje, publicada_data_hora: `${hoje}T08:20:00-04:00` }
  ]);
});

test('fonte Instagram usa pesquisa web e filtro por IA para separar noticias tecnicas de propaganda', async () => {
  const fonteTotvs = fontes.criar(995, { sistema: 'TOTVS Protheus', nome: 'Instagram TOTVS', url: 'https://www.instagram.com/totvs/' });
  const hoje = new Date().toISOString().slice(0, 10);
  const pesquisar = async (consultas) => {
    assert.ok(consultas.some(c => c.includes('site:instagram.com/totvs') && c.includes('Protheus')));
    return {
      configurado: true,
      resultados: [
        { url: 'https://www.instagram.com/totvs/p/ABC123/?utm_source=ig', titulo: 'Atualizacao Protheus Reforma Tributaria', trecho: `Publicado em ${hoje}: nova entrega tecnica do ERP Protheus.` },
        { url: 'https://www.instagram.com/totvs/p/MKT999/', titulo: 'TOTVS Universo - Inscreva-se no evento', trecho: 'Venha participar do maior evento de tecnologia!' },
        { url: 'https://www.instagram.com/totvs/p/RM888/', titulo: 'Novidade Linha RM', trecho: 'Atualizacao exclusiva da linha RM.' }
      ]
    };
  };
  const classificarIA = async (itens) => itens.map(i => ({
    url: i.url,
    relevante: i.url.includes('ABC123'),
    titulo: i.titulo,
    resumo: i.trecho,
    data: i.url.includes('ABC123') ? hoje : null
  }));
  const resultado = await coleta.executar(995, fonteTotvs.id, { pesquisar, classificarIA });
  assert.equal(resultado.total, 1);
  const salvos = db.prepare('SELECT url, titulo, publicada_em FROM noticias_registros WHERE empresa_id=995').all();
  assert.equal(salvos.length, 1);
  assert.equal(salvos[0].url, 'https://www.instagram.com/totvs/p/ABC123/');
  assert.equal(salvos[0].publicada_em, hoje);
});

test('notícia com Protheus só no artigo mantém o resumo e o horário no WhatsApp', async () => {
  const svc = require('../backend/services/noticias-agendas-service'), numeros = require('../../IAHUB/backend/platform-numeros-ia-service'), original = numeros.listar, empresa = 996;
  numeros.listar = e => e === empresa ? [{ id: 'ana', nome: 'Ana', numero: '5565999999999', situacao: 'ativo' }] : [];
  try {
    const fonte = fontes.criar(empresa, { sistema: 'TOTVS Protheus', nome: 'TOTVS Informa — Geral (RSS)', url: 'https://resumo.example/' });
    const hoje = new Date().toISOString().slice(0, 10);
    const [ano, mes, dia] = hoje.split('-');
    const dataHora = `${hoje}T08:20:00-04:00`;
    const outroProduto = await coleta.executar(empresa, fonte.id, { buscar: async () => ({ raw: `<meta property="article:published_time" content="${dataHora}"><nav>Protheus</nav><h1>Atualizacao Datasul</h1><article>${'Aviso de manutenção exclusivo do Datasul. '.repeat(5)}</article>` }) });
    assert.equal(outroProduto.total, 0);
    await coleta.executar(empresa, fonte.id, { buscar: async () => ({ raw: `<meta property="article:published_time" content="${dataHora}"><h1>Atualizacao fiscal</h1><article>Para garantir a seguranca e a conformidade do Protheus, atualize os artefatos obrigatorios ate 07/12/2026 conforme orientacao oficial da TOTVS.</article>` }) });
    const reg = db.prepare('SELECT id FROM noticias_registros WHERE empresa_id=?').get(empresa);
    const chat = require('../backend/repositories/noticias-chat-repository');
    assert.equal(chat.listar(empresa).itens[0].id, reg.id);
    db.prepare('UPDATE noticias_fontes SET sistema=? WHERE id=?').run('Protheus', fonte.id);
    assert.equal(chat.listarFontes(empresa).itens[0].sistema, 'TOTVS Protheus');
    let textoEnviado = null, noticiaModelo = null;
    const agendaDireta = svc.salvar(empresa, null, { nome: 'Direta', ativa: false, tipo: 'intervalo', intervaloMinutos: 60, timezone: 'America/Cuiaba', horario: {}, destinatarios: [{ id: 'ana', nome: 'Ana', telefone: '5565999999999' }], grupos: [], talkModelo: false, talkGrupos: [] });
    await svc.testarNoticia(empresa, agendaDireta.id, reg.id, { enviarPessoas: async (_e, _p, texto) => { textoEnviado = texto; return { destinatarios: [{ mensagemId: 'm1' }] }; }, consultar: async () => ({}) });
    assert.match(textoEnviado, /Atualizacao fiscal/);
    assert.match(textoEnviado, /TOTVS Protheus · Fonte/);
    assert.match(textoEnviado, /Para garantir a seguranca/);
    assert.match(textoEnviado, /Fonte: TOTVS Informa — Geral \(RSS\)/);
    assert.ok(textoEnviado.includes(`Publicado em ${dia}/${mes}/${ano}, 08:20 (UTC-04:00)`));

    const agendaModelo = svc.salvar(empresa, null, { nome: 'Modelo', ativa: false, tipo: 'intervalo', intervaloMinutos: 60, timezone: 'America/Cuiaba', horario: {}, destinatarios: [{ id: 'ana', nome: 'Ana', telefone: '5565999999999' }], grupos: [], talkModelo: true, talkGrupos: [] });
    await svc.testarNoticia(empresa, agendaModelo.id, reg.id, { enviarModelo: async (_e, _d, noticia) => { noticiaModelo = noticia; return { mensagemId: 'm2' }; }, consultar: async () => ({}) });
    assert.match(noticiaModelo.resumo, /Para garantir a seguranca/);
    assert.equal(noticiaModelo.fonteNome, 'TOTVS Informa — Geral (RSS)');
    assert.equal(noticiaModelo.publicadaEm, hoje);
    assert.equal(noticiaModelo.publicadaDataHora, dataHora);
    assert.equal(noticiaModelo.sistema, 'TOTVS Protheus');
  } finally { numeros.listar = original; }
});

test('raiz da Central TOTVS coleta artigos Protheus recentes e ignora outras linhas', async () => {
  const raizUrl = 'https://centraldeatendimento.totvs.com/hc/pt-br';
  const artigoProtheus = 'https://centraldeatendimento.totvs.com/hc/pt-br/articles/56893631982483-Protheus-SIGAEST';
  const fonte = fontes.criar(997, { sistema: 'TOTVS Protheus', nome: 'Central Geral', url: raizUrl });
  const hoje = new Date().toISOString().slice(0, 10);
  const buscar = async (destino) => {
    if (destino === raizUrl || destino === artigoProtheus) throw new Error('HTTP 403');
    if (destino.includes('/api/v2/help_center/pt-br/articles.json')) {
      return { raw: JSON.stringify({ articles: [
        { html_url: artigoProtheus, title: 'Cross Segmento - Backoffice (Linha Protheus) - SIGAEST' },
        { html_url: 'https://centraldeatendimento.totvs.com/hc/pt-br/articles/111-Logix', title: 'Linha Logix - NFE' }
      ] }) };
    }
    if (destino.includes('/articles/56893631982483.json')) {
      return { raw: JSON.stringify({ article: { title: 'Cross Segmento - Backoffice (Linha Protheus) - SIGAEST', updated_at: `${hoje}T10:00:00Z`, body: '<p>' + 'Atualizacao Protheus SIGAEST. '.repeat(10) + '</p>' } }) };
    }
    throw new Error('URL inesperada: ' + destino);
  };
  const resultado = await coleta.executar(997, fonte.id, { buscar });
  assert.equal(resultado.total, 1);
  assert.equal(db.prepare('SELECT titulo FROM noticias_registros WHERE empresa_id=997').get().titulo, 'Cross Segmento - Backoffice (Linha Protheus) - SIGAEST');
});

test('fonte RSS e JSON Feed coleta publicacoes tecnicas e filtra propaganda', async () => {
  const hoje = new Date().toISOString().slice(0, 10);
  const fonteRss = fontes.criar(998, { sistema: 'SoftExpert Suite', nome: 'RSS SoftExpert', url: 'https://rss.example/softexpert.xml' });
  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel><title>SoftExpert Instagram</title>
      <item>
        <title>Boletim Tecnico SoftExpert Suite 2.2 - Reforma Tributaria</title>
        <link>https://www.instagram.com/p/SE123/</link>
        <description><![CDATA[<p>Atualizacao tecnica dos modulos fiscais SoftExpert Suite.</p>]]></description>
        <pubDate>${new Date().toUTCString()}</pubDate>
      </item>
      <item>
        <title>Inscreva-se no nosso Webinar gratuito!</title>
        <link>https://www.instagram.com/p/SE999/</link>
        <description>Garanta sua vaga no evento promocional.</description>
        <pubDate>${new Date().toUTCString()}</pubDate>
      </item>
    </channel></rss>`;
  const resRss = await coleta.executar(998, fonteRss.id, {
    buscar: async () => ({ raw: rssXml }),
    classificarIA: async (itens) => itens.map(i => ({ url: i.url, relevante: i.url.includes('SE123'), titulo: i.titulo, resumo: i.trecho, data: hoje }))
  });
  assert.equal(resRss.total, 1);
  assert.equal(db.prepare('SELECT url, publicada_em FROM noticias_registros WHERE empresa_id=998').get().url, 'https://www.instagram.com/p/SE123/');

  const fonteJson = fontes.criar(999, { sistema: 'TOTVS Protheus', nome: 'JSON TOTVS', url: 'https://rss.example/totvs.json' });
  const jsonFeed = JSON.stringify({
    version: 'https://jsonfeed.org/version/1.1',
    items: [
      { url: 'https://www.instagram.com/p/PROT1/', title: 'Protheus - Nota Tecnica Reforma Tributaria', content_text: 'Atualizacao obrigatoria no ERP Protheus para IBS e CBS.', date_published: `${hoje}T10:00:00Z` },
      { url: 'https://www.instagram.com/p/RM1/', title: 'Novidade Linha RM', content_text: 'Atualizacao exclusiva da linha RM.', date_published: `${hoje}T10:00:00Z` }
    ]
  });
  const resJson = await coleta.executar(999, fonteJson.id, {
    buscar: async () => ({ raw: jsonFeed }),
    classificarIA: async () => null
  });
  assert.equal(resJson.total, 1);
  assert.equal(db.prepare('SELECT url FROM noticias_registros WHERE empresa_id=999').get().url, 'https://www.instagram.com/p/PROT1/');
  assert.equal(db.prepare('SELECT publicada_data_hora FROM noticias_registros WHERE empresa_id=999').get().publicada_data_hora, `${hoje}T10:00:00Z`);
  const segunda = await coleta.executar(999, fonteJson.id, {buscar:async()=>({raw:jsonFeed.replaceAll('T10:00:00Z','T11:00:00Z')}),classificarIA:async()=>null});
  assert.equal(segunda.total,0);
  assert.equal(db.prepare('SELECT publicada_data_hora FROM noticias_registros WHERE empresa_id=999').get().publicada_data_hora, `${hoje}T11:00:00Z`);

  const fontePt = fontes.criar(1001, { sistema: 'SoftExpert Suite', nome: 'RSS Idioma', url: 'https://rss.example/idioma.xml' });
  const rssIdiomas = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>
    <item><title>New SoftExpert Suite release with your team</title><link>https://www.instagram.com/p/EN1/</link><description>Discover how our new release improves your workflow and tools.</description><pubDate>${new Date().toUTCString()}</pubDate></item>
    <item><title>Atualização SoftExpert Suite com melhorias fiscais</title><link>https://www.instagram.com/p/PT1/</link><description>Nova versão traz correção e atualização para módulos fiscais.</description><pubDate>${new Date().toUTCString()}</pubDate></item>
  </channel></rss>`;
  const resPt = await coleta.executar(1001, fontePt.id, { buscar: async () => ({ raw: rssIdiomas }), classificarIA: async () => null });
  assert.equal(resPt.total, 1);
  assert.equal(db.prepare('SELECT url FROM noticias_registros WHERE empresa_id=1001').get().url, 'https://www.instagram.com/p/PT1/');
});

test('rota de desativar em lote respeita semData, periodo, todas e isolamento por empresa', async () => {
  const rotas = new Map(), app = {};
  for (const metodo of ['get', 'post', 'put', 'delete']) app[metodo] = (url, ...h) => rotas.set(metodo + ' ' + url, h);
  require('../backend/routes/noticias-routes')(app);
  const permissoes = require('../../IAHUB/backend/permissoes/database'), orig = permissoes.getRotinas;
  permissoes.getRotinas = () => ['svc-noticias'];
  async function chamar(chave, req) {
    let codigo = 200, corpo;
    const res = { status(c) { codigo = c; return this; }, json(v) { corpo = v; return this; } };
    const handlers = rotas.get(chave);
    async function executar(i) { if (handlers[i]) await handlers[i](req, res, () => executar(i + 1)); }
    await executar(0);
    return { codigo, corpo };
  }
  try {
    const f1 = fontes.criar(1002, { sistema: 'SoftExpert', nome: 'F1', url: 'https://desativar1.example/' });
    const f1b = fontes.criar(1002, { sistema: 'TOTVS Protheus', nome: 'F1b', url: 'https://desativar1b.example/' });
    const f2 = fontes.criar(1003, { sistema: 'SoftExpert', nome: 'F2', url: 'https://desativar2.example/' });
    const ins = db.prepare("INSERT INTO noticias_registros (empresa_id,fonte_id,url,titulo,conteudo,links_json,hash,criado_em,atualizado_em,ativa,publicada_em) VALUES (?,?,?,?,?,'[]','h','2026','2026',1,?)");
    ins.run(1002, f1.id, 'https://d.example/sem-data', 'Sem data', 'C', null);
    ins.run(1002, f1b.id, 'https://d.example/sem-data-protheus', 'Sem data Protheus', 'C', null);
    ins.run(1002, f1.id, 'https://d.example/p1', 'No periodo', 'C', '2026-11-10');
    ins.run(1002, f1.id, 'https://d.example/fora', 'Fora periodo', 'C', '2026-12-05');
    ins.run(1003, f2.id, 'https://d.example/outra', 'Outra empresa', 'C', null);

    const rota = 'post /api/ia-service/noticias/registros/desativar';
    const baseReq = { svcEmpresaId: 1002, session: { user_id: 1, role: 'user' } };
    assert.equal((await chamar(rota, { ...baseReq, body: {} })).codigo, 400);
    const rSemDataSE = await chamar(rota, { ...baseReq, body: { semData: true, sistemas: ['SoftExpert'] } });
    assert.equal(rSemDataSE.codigo, 200);
    assert.equal(rSemDataSE.corpo.desativadas, 1);
    const rPeriodo = await chamar(rota, { ...baseReq, body: { inicio: '2026-11-01', fim: '2026-11-30' } });
    assert.equal(rPeriodo.corpo.desativadas, 1);
    const rTodas = await chamar(rota, { ...baseReq, body: { todas: true } });
    assert.equal(rTodas.corpo.desativadas, 2);
    assert.equal(db.prepare('SELECT ativa FROM noticias_registros WHERE empresa_id=1003').get().ativa, 1);
  } finally { permissoes.getRotinas = orig; }
});

test('busca de novas fontes usa curadoria por IA para descartar links comerciais e duplicados', async () => {
  const buscaFontes = require('../backend/services/noticias-busca-fontes-service');
  const existentes = [{ nome: 'Existente', url: 'https://centraldeatendimento.totvs.com/hc/pt-br' }];
  const itens = await buscaFontes.buscar(1, 'TOTVS Protheus', existentes, {
    pesquisar: async (consultas) => {
      // Com IA_SERVICE_BLOQUEAR_TDN=1 (ambiente local) a consulta "site:tdn.totvs.com" não é montada; sem a
      // variável (como em produção) são três consultas. O bloqueio local nunca é desligado no teste. J2A Consultoria.
      const tdnBloqueado = require('../backend/services/safe-web-fetch-service').isTdnBloqueadoLocalmente();
      assert.equal(consultas.length, tdnBloqueado ? 2 : 3);
      assert.equal(consultas.some((c) => c.includes('tdn.totvs.com')), !tdnBloqueado);
      return {
        configurado: true,
        resultados: [
          { url: 'https://centraldeatendimento.totvs.com/hc/pt-br', titulo: 'Ja cadastrada', trecho: 'Repetida' },
          { url: 'https://www.totvs.com/erp/protheus-comercial', titulo: 'Contrate o Protheus', trecho: 'Pagina comercial de vendas', oficial: true },
          { url: 'https://tdn.totvs.com/display/public/PROT/Atualizacoes', titulo: 'TDN Protheus', trecho: 'Notas de release e atualizacoes', oficial: true },
        ],
      };
    },
    classificarIA: async (candidatos) => candidatos.map(c => ({
      url: c.url,
      manter: c.url.includes('tdn.totvs.com'),
      nome: 'TDN Protheus — Atualizações',
      descricao: 'Portal oficial de notas de release do Protheus.',
    })),
  });
  assert.equal(itens.length, 1);
  assert.equal(itens[0].url, 'https://tdn.totvs.com/display/public/PROT/Atualizacoes');
  assert.equal(itens[0].nome, 'TDN Protheus — Atualizações');
});

test('busca de novas fontes descarta artigos individuais e preserva secoes e portais', async () => {
  const buscaFontes = require('../backend/services/noticias-busca-fontes-service');
  const itens = await buscaFontes.buscar(1, 'TOTVS Protheus', [], {
    pesquisar: async () => ({
      configurado: true,
      resultados: [
        { url: 'https://centraldeatendimento.totvs.com/hc/pt-br/articles/33321511599255-CROSS-Segmentos-CBS', titulo: 'Artigo CBS', trecho: 'Artigo especifico', oficial: true },
        { url: 'https://itforum.com.br/noticias/softexpert-atualiza-suite-ia-crescimento-25-2026', titulo: 'Materia especifica', trecho: 'Noticia unica', oficial: false },
        { url: 'https://www.youtube.com/watch?v=Px0g-UMD6bI', titulo: 'Video', trecho: 'Video unico', oficial: false },
        { url: 'https://centraldeatendimento.totvs.com/hc/pt-br/sections/360004365272-Boletins-Protheus', titulo: 'Secao Boletins Protheus', trecho: 'Secao oficial', oficial: true },
        { url: 'https://blog.softexpert.com/pt-br/categoria/todos', titulo: 'Blog SoftExpert', trecho: 'Categoria do blog', oficial: true },
      ],
    }),
    classificarIA: async (candidatos) => candidatos.map(c => ({ url: c.url, manter: true, nome: c.nome, descricao: c.descricao })),
  });
  assert.deepEqual(itens.map(i => i.url), [
    'https://centraldeatendimento.totvs.com/hc/pt-br/sections/360004365272-Boletins-Protheus',
    'https://blog.softexpert.com/pt-br/categoria/todos',
  ]);
});

test('exclusao de fonte remove registros, fila e referencia em agendas mantendo isolamento', () => {
  const f1 = fontes.criar(1004, { sistema: 'SoftExpert Suite', nome: 'Excluir', url: 'https://excluir.example/' });
  const f2 = fontes.criar(1005, { sistema: 'SoftExpert Suite', nome: 'Outra', url: 'https://outra.example/' });
  db.prepare("INSERT INTO noticias_registros (empresa_id,fonte_id,url,titulo,conteudo,links_json,hash,criado_em,atualizado_em,ativa) VALUES (1004,?,'https://excluir.example/1','N1','C','[]','h','2026','2026',1)").run(f1.id);
  db.prepare("INSERT INTO noticias_fila (empresa_id,fonte_id,url,descoberto_em) VALUES (1004,?,'https://excluir.example/2','2026')").run(f1.id);
  const ag = require('../backend/services/noticias-agendas-service').salvar(1004, null, { nome: 'Ag', ativa: false, tipo: 'intervalo', intervaloMinutos: 60, timezone: 'America/Cuiaba', horario: {}, destinatarios: [], grupos: [], talkModelo: false, talkGrupos: [], fontesIds: [f1.id] });

  assert.equal(fontes.excluir(1005, f1.id), null);
  const removida = fontes.excluir(1004, f1.id);
  assert.equal(removida.id, f1.id);
  assert.equal(fontes.listar(1004).length, 0);
  assert.equal(fontes.listar(1005).length, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_registros WHERE empresa_id=1004').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_fila WHERE empresa_id=1004').get().n, 0);
  assert.deepEqual(require('../backend/services/noticias-agendas-service').obter(1004, ag.id).fontesIds, []);
});

test('portal de noticias da SoftExpert descarta premiacoes e propagandas via filtro de IA', async () => {
  const url = 'https://www.softexpert.com/pt-BR/noticias/';
  const fonte = fontes.criar(1006, { sistema: 'SoftExpert Suite', nome: 'SoftExpert notícias', url });
  const hoje = new Date().toISOString().slice(0, 10);
  const buscar = async (destino) => {
    if (destino === url) {
      return { raw: '<h1>Noticias SoftExpert</h1><article>' + 'Portal oficial SoftExpert. '.repeat(8) + '<a href="/pt-BR/noticias/leaders-awards">SoftExpert Leaders Awards 2027</a><a href="/pt-BR/noticias/release-31">Atualização SoftExpert Suite 3.1</a></article>' };
    }
    if (destino.includes('leaders-awards')) {
      return { raw: `<meta property="article:published_time" content="${hoje}"><h1>SoftExpert Leaders Awards: premiação</h1><article>` + 'Primeira premiação da SoftExpert destinada a clientes e parceiros. '.repeat(8) + '</article>' };
    }
    return { raw: `<meta property="article:published_time" content="${hoje}"><h1>Atualização SoftExpert Suite 3.1</h1><article>` + 'Nova versão traz melhorias técnicas de conformidade e workflow. '.repeat(8) + '</article>' };
  };
  const r = await coleta.executar(1006, fonte.id, { buscar, classificarIA: async () => null });
  assert.equal(r.total, 1);
  assert.equal(db.prepare('SELECT titulo FROM noticias_registros WHERE empresa_id=1006').get().titulo, 'Atualização SoftExpert Suite 3.1');
});

test('deduplica mesma noticia por URL entre fontes diferentes da mesma empresa', async () => {
  const fA = fontes.criar(1007, { sistema: 'TOTVS Protheus', nome: 'Fonte A', url: 'https://a.example/' });
  const fB = fontes.criar(1007, { sistema: 'TOTVS Protheus', nome: 'Fonte B', url: 'https://a.example/indice-b' });
  const fOutra = fontes.criar(1008, { sistema: 'TOTVS Protheus', nome: 'Outra Emp', url: 'https://a.example/indice-c' });
  const hoje = new Date().toISOString().slice(0, 10);
  const artigoHtml = `<meta property="article:published_time" content="${hoje}"><h1>Protheus Nota Tecnica 99</h1><article>` + 'Conteudo tecnico identico Protheus. '.repeat(8) + '</article>';

  const rA = await coleta.executar(1007, fA.id, {
    buscar: async (u) => u === fA.url ? { raw: '<article>' + 'Indice A. '.repeat(15) + '<a href="https://a.example/protheus-nt99">Protheus NT 99</a></article>' } : { raw: artigoHtml }
  });
  assert.equal(rA.total, 1);
  const rB = await coleta.executar(1007, fB.id, {
    buscar: async (u) => u === fB.url ? { raw: '<article>' + 'Indice B. '.repeat(15) + '<a href="https://a.example/protheus-nt99">Protheus NT 99</a></article>' } : { raw: artigoHtml }
  });
  assert.equal(rB.total, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_registros WHERE empresa_id=1007').get().n, 1);

  const rOutra = await coleta.executar(1008, fOutra.id, {
    buscar: async (u) => u === fOutra.url ? { raw: '<article>' + 'Indice C. '.repeat(15) + '<a href="https://a.example/protheus-nt99">Protheus NT 99</a></article>' } : { raw: artigoHtml }
  });
  assert.equal(rOutra.total, 1);

  const rVariante = await coleta.executar(1007, fA.id, {
    buscar: async (u) => u === fA.url
      ? { raw: '<article>' + 'Indice A. '.repeat(15) + '<a href="https://a.example/protheus-nt99/?utm_source=rss">Protheus NT 99 UTM</a><a href="https://a.example/rh/protheus-nt99-copia">Protheus NT 99 Copia</a></article>' }
      : { raw: artigoHtml }
  });
  assert.equal(rVariante.total, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM noticias_registros WHERE empresa_id=1007').get().n, 1);
});

test('fonte news_31 da SoftExpert coleta sublinks de modulos da versao e ignora idiomas', async () => {
  const url = 'https://documents.softexpert.com/pt_BR/sesuite-31/news_31';
  const fonte = fontes.criar(1000, { sistema: 'SoftExpert Suite', nome: 'SE 3.1', url });
  const visitados = [];
  const buscar = async (destino) => {
    visitados.push(destino);
    if (destino === url) {
      return { raw: '<div>BR Portuguese (Brazil) US English (US)</div><article>Sorry, we didn\'t find any relevant articles.</article><article>' + 'Novidades da versao 3.1. '.repeat(15) + '<a href="/en_US/sesuite-31/news_31">US English</a><a href="/sesuite-31/configuration_3100">Clique aqui</a><a href="/sesuite-31/analytics_3100">Analytics</a></article>' };
    }
    return { raw: `<div>BR Portuguese (Brazil) US English (US)</div><article>Sorry, contact form.</article><article><h1>Modulo ${destino.split('/').pop()}</h1>` + 'Melhorias e correcoes da versao 3.1. '.repeat(15) + '</article>' };
  };
  const r = await coleta.executar(1000, fonte.id, { buscar });
  assert.equal(r.total, 2);
  assert.ok(visitados.includes('https://documents.softexpert.com/sesuite-31/configuration_3100'));
  assert.ok(visitados.includes('https://documents.softexpert.com/sesuite-31/analytics_3100'));
  assert.ok(!visitados.some(u => u.includes('/en_US/')));
  const salvo = db.prepare('SELECT conteudo FROM noticias_registros WHERE empresa_id=1000 AND fonte_id=? LIMIT 1').get(fonte.id);
  assert.equal(salvo.conteudo.includes('Melhorias e correcoes da versao 3.1'), true);
  assert.ok(!salvo.conteudo.includes('Portuguese (Brazil)'));
});

test('configuracao de periodo aceita e persiste 5 dias no banco', () => {
  const politica = require('../backend/services/noticias-politica');
  const salvo = politica.salvar(1099, 5, 10);
  assert.equal(salvo.periodoDias, 5);
  assert.equal(salvo.periodoChatDias, 10);
  assert.equal(politica.obter(1099).periodoDias, 5);
  assert.equal(politica.obter(1099).periodoChatDias, 10);
  assert.throws(() => politica.salvar(1099, 60), e => e.status === 400);
});

test('feed LinkedIn descarta eventos institucionais e propagandas com nome da marca', async () => {
  const hoje = new Date().toISOString().slice(0, 10);
  const fonteLi = fontes.criar(1101, { sistema: 'SoftExpert Suite', nome: 'SoftExpert — LinkedIn', url: 'https://rss.example/linkedin-se.xml' });
  const rssLi = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>SoftExpert LinkedIn</title>
    <item>
      <title>#SoftExpertOnTheRoad | Kumon Brasil</title>
      <link>https://www.linkedin.com/posts/softexpert-on-the-road</link>
      <description>Estivemos na sede do Kumon para fortalecer o relacionamento e compartilhar experiencias.</description>
      <pubDate>${new Date().toUTCString()}</pubDate>
    </item>
    <item>
      <title>Sua empresa tem controle sobre fornecedores?</title>
      <link>https://www.linkedin.com/posts/softexpert-controle</link>
      <description>Uma gestao eficiente com a SoftExpert garante conformidade. Fale com nossos especialistas.</description>
      <pubDate>${new Date().toUTCString()}</pubDate>
    </item>
    <item>
      <title>Nova funcionalidade de interpretacao de normas com IA no SoftExpert Requisito</title>
      <link>https://www.linkedin.com/posts/softexpert-requisito-ia</link>
      <description>Anuncia nova funcionalidade na versao 3.1 do SoftExpert Requisito para extrair requisitos tecnicos de PDFs.</description>
      <pubDate>${new Date().toUTCString()}</pubDate>
    </item>
  </channel></rss>`;
  const res = await coleta.executar(1101, fonteLi.id, { buscar: async () => ({ raw: rssLi }), classificarIA: async () => null });
  assert.equal(res.total, 1);
  const salvos = db.prepare('SELECT url FROM noticias_registros WHERE empresa_id=1101').all();
  assert.deepEqual(salvos.map(s => s.url), ['https://www.linkedin.com/posts/softexpert-requisito-ia']);
});

test('rota de limpar noticias permite filtrar por sistema ou limpar todos', async () => {
  const rotas = new Map(), app = {};
  for (const metodo of ['get', 'post', 'put', 'delete']) app[metodo] = (url, ...h) => rotas.set(metodo + ' ' + url, h);
  require('../backend/routes/noticias-routes')(app);
  const limpar = rotas.get('post /api/ia-service/noticias/registros/limpar').at(-1);
  const emp = 1102, agora = new Date().toISOString();
  const fSe = fontes.criar(emp, { sistema: 'SoftExpert Suite', nome: 'SE', url: 'https://se.example/1' });
  const fPr = fontes.criar(emp, { sistema: 'TOTVS Protheus', nome: 'PR', url: 'https://pr.example/1' });
  const ins = db.prepare('INSERT INTO noticias_registros (empresa_id,fonte_id,url,titulo,conteudo,links_json,hash,criado_em,atualizado_em,publicada_em) VALUES (?,?,?,?,?,?,?,?,?,?)');
  ins.run(emp, fSe.id, 'https://se.example/n1', 'SE 1', 'Conteudo SE 1', '[]', 'h1', agora, agora, '2026-12-09');
  ins.run(emp, fPr.id, 'https://pr.example/n1', 'PR 1', 'Conteudo PR 1', '[]', 'h2', agora, agora, '2026-12-09');
  const exec = (body) => new Promise(resolve => limpar({ svcEmpresaId: emp, session: { role: 'admin' }, body }, { status(c) { this.code = c; return this; }, json(d) { resolve({ status: this.code || 200, body: d }); } }));

  const r1 = await exec({ todas: true, sistemas: ['SoftExpert Suite'] });
  assert.equal(r1.status, 200);
  assert.equal(r1.body.removidas, 1);
  assert.deepEqual(db.prepare('SELECT titulo FROM noticias_registros WHERE empresa_id=?').all(emp).map(r => r.titulo), ['PR 1']);

  const r2 = await exec({ todas: true });
  assert.equal(r2.status, 200);
  assert.equal(r2.body.removidas, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM noticias_registros WHERE empresa_id=?').get(emp).n, 0);
});

test('feed do rss.app com período de teste expirado explica o HTTP 402', async () => {
  const fonte = fontes.criar(2101, { sistema: 'SoftExpert Suite', nome: 'SoftExpert — LinkedIn', url: 'https://rss.app/feeds/teste.xml', ativa: true, rede_social: 'linkedin' });
  await assert.rejects(
    coleta.executar(2101, fonte.id, { buscar: async () => { throw new Error('HTTP 402'); } }),
    err => err.explicada === true && /rss\.app recusou o feed/.test(err.message) && /desligue a fonte/.test(err.message)
  );
  assert.equal(db.prepare('SELECT situacao FROM noticias_coletas WHERE empresa_id=2101').get().situacao, 'erro');
});

test('link que redireciona para login sai da fila e não é tentado de novo', async () => {
  const fonte = fontes.criar(2102, { sistema: 'SoftExpert Suite', nome: 'Documentação', url: 'https://documentation.softexpert.com/pt-br/' });
  const artigoLogin = 'https://customercenter.softexpert.com/se/v1/knowledgebase/article/article.php?t=abc&language=pt-br';
  const visitados = [];
  const buscar = async url => {
    visitados.push(url);
    if (url === fonte.url) return { finalUrl: fonte.url, raw: '<h1>Índice</h1><article>' + 'Texto da documentação. '.repeat(10) + '<a href="' + artigoLogin.replace(/&/g, '&amp;') + '">Atualização da versão</a></article>' };
    return { finalUrl: 'https://customercenter.softexpert.com/softexpert/login?url=knowledgebase', redirects: [{ statusCode: 302 }], raw: '<title>SoftExpert Suite</title>' };
  };
  const primeira = await coleta.executar(2102, fonte.id, { buscar });
  assert.ok(primeira.erros.some(e => /exige login; o link não será tentado novamente/.test(e)));
  assert.ok(!primeira.erros.some(e => /conteúdo insuficiente/.test(e)));
  const fila = db.prepare('SELECT verificado_em, ultimo_erro FROM noticias_fila WHERE empresa_id=2102').get();
  assert.ok(fila.verificado_em); assert.equal(fila.ultimo_erro, null);
  visitados.length = 0;
  const segunda = await coleta.executar(2102, fonte.id, { buscar });
  assert.deepEqual(visitados, [fonte.url]);
  assert.equal(segunda.erros.length, 0);
});

test('perfil do Instagram com rede social usa a API oficial e passa pela classificação', async () => {
  const hoje = new Date().toISOString().slice(0, 10);
  const fonte = fontes.criar(2103, { sistema: 'SoftExpert Suite', nome: 'SoftExpert — Instagram', url: 'https://www.instagram.com/softexpert/', ativa: true, rede_social: 'instagram' });
  let perfilConsultado = null;
  const resultado = await coleta.executar(2103, fonte.id, {
    buscar: async () => { throw new Error('não deve abrir a página do Instagram'); },
    consultarInstagram: async (empresa, perfil) => {
      perfilConsultado = perfil;
      return [{ url: 'https://www.instagram.com/p/ABC123/', titulo: 'Nova versão 2.2 do SoftExpert', trecho: 'Nova versão 2.2 do SoftExpert com correções importantes para o módulo de documentos.', publicadaEm: hoje, publicadaDataHora: `${hoje}T10:00:00+0000`, links: [{ titulo: 'Publicação original', url: 'https://www.instagram.com/p/ABC123/' }] }];
    },
    classificarIA: async itens => itens.map(i => ({ url: i.url, relevante: true, titulo: i.titulo, resumo: i.trecho, data: hoje }))
  });
  assert.equal(perfilConsultado, 'softexpert');
  assert.equal(resultado.total, 1);
  assert.equal(db.prepare('SELECT url FROM noticias_registros WHERE empresa_id=2103').get().url, 'https://www.instagram.com/p/ABC123/');
});

test('API oficial do Instagram exige configuração e normaliza as publicações', async () => {
  const social = require('../backend/services/noticias-social-service');
  const redesRepo = require('../backend/repositories/noticias-redes-repository');
  const original = redesRepo.obterConfigBruta;
  try {
    redesRepo.obterConfigBruta = () => null;
    await assert.rejects(social.listarPublicacoesInstagram(2104, 'softexpert', { requisitar: async () => { throw new Error('não deve chamar'); } }), /aba Redes Sociais/);
    redesRepo.obterConfigBruta = () => ({ instagram_business_id: '178', instagram_access_token: 'tok' });
    let chamada = '';
    const itens = await social.listarPublicacoesInstagram(2104, 'softexpert', { requisitar: async url => { chamada = url; return { ok: true, json: async () => ({ business_discovery: { media: { data: [
      { caption: 'Release 2.2\nDetalhes da versão', permalink: 'https://www.instagram.com/p/XYZ/?utm_source=ig', timestamp: '2026-12-15T12:00:00+0000' },
      { caption: 'Link externo', permalink: 'https://evil.example/p/1', timestamp: '2026-12-15T12:00:00+0000' }
    ] } } }) }; } });
    assert.match(decodeURIComponent(chamada), /business_discovery\.username\(softexpert\)/);
    assert.equal(itens.length, 1);
    assert.deepEqual([itens[0].url, itens[0].titulo, itens[0].publicadaEm], ['https://www.instagram.com/p/XYZ/', 'Release 2.2', '2026-12-15']);
    await assert.rejects(social.listarPublicacoesInstagram(2104, 'softexpert', { requisitar: async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'Invalid user' } }) }) }), /recusou a consulta de @softexpert: Invalid user/);
  } finally { redesRepo.obterConfigBruta = original; }
});

test('WhatsApp usa o mesmo resumo limpo do cartão (sem o menu da Central TOTVS)', async () => {
  const svc = require('../backend/services/noticias-agendas-service'), numeros = require('../../IAHUB/backend/platform-numeros-ia-service'), original = numeros.listar, empresa = 2105;
  numeros.listar = e => e === empresa ? [{ id: 'ana', nome: 'Ana', numero: '5565999999999', situacao: 'ativo' }] : [];
  try {
    const fonte = fontes.criar(empresa, { sistema: 'TOTVS Protheus', nome: 'TOTVS — Central de Atendimento (Protheus)', url: 'https://centraldeatendimento.totvs.com/hc/pt-br' });
    const titulo = 'Logística - Linha Protheus - TMS - EDI Automático';
    const conteudo = 'Cloud E-learning Totvs SAC Fly01 --> --> Central de Atendimento TOTVS TOTVS Logística TOTVS TMS (Linha Protheus) Gestão de Transportes (TMS) Central do Cliente CMNET CMNET Reservas e Higs CoreBanking Datasul Fluig Logix Protheus RM Virtual Age Dúvida Quais os procedimentos para configurar o EDI - Electronic Data Interchange Automático ? Ambiente Protheus. Solução Acesse a rotina de configuração do EDI.';
    const reg = Number(db.prepare("INSERT INTO noticias_registros (empresa_id, fonte_id, url, titulo, conteudo, links_json, hash, criado_em, atualizado_em, publicada_em) VALUES (?, ?, ?, ?, ?, '[]', 'h', ?, ?, ?)")
      .run(empresa, fonte.id, 'https://centraldeatendimento.totvs.com/hc/pt-br/articles/1', titulo, conteudo, '2026-12-14', '2026-12-14', '2026-12-14').lastInsertRowid);
    const agendaModelo = svc.salvar(empresa, null, { nome: 'Modelo', ativa: false, tipo: 'intervalo', intervaloMinutos: 60, timezone: 'America/Cuiaba', horario: {}, destinatarios: [{ id: 'ana', nome: 'Ana', telefone: '5565999999999' }], grupos: [], talkModelo: true, talkGrupos: [] });
    let noticiaModelo = null;
    await svc.testarNoticia(empresa, agendaModelo.id, reg, { enviarModelo: async (_e, _d, noticia) => { noticiaModelo = noticia; return { mensagemId: 'm1' }; }, consultar: async () => ({}) });
    assert.match(noticiaModelo.resumo, /^Dúvida Quais os procedimentos para configurar o EDI/);
    assert.doesNotMatch(noticiaModelo.resumo, /Cloud E-learning|CMNET|Central do Cliente/);
    const agendaDireta = svc.salvar(empresa, null, { nome: 'Direta', ativa: false, tipo: 'intervalo', intervaloMinutos: 60, timezone: 'America/Cuiaba', horario: {}, destinatarios: [{ id: 'ana', nome: 'Ana', telefone: '5565999999999' }], grupos: [], talkModelo: false, talkGrupos: [] });
    let textoEnviado = null;
    await svc.testarNoticia(empresa, agendaDireta.id, reg, { enviarPessoas: async (_e, _p, texto) => { textoEnviado = texto; return { destinatarios: [{ mensagemId: 'm2' }] }; }, consultar: async () => ({}) });
    assert.match(textoEnviado, /Dúvida Quais os procedimentos/);
    assert.doesNotMatch(textoEnviado, /Cloud E-learning|CMNET/);
  } finally { numeros.listar = original; }
});

test('patchbulletin.html da SoftExpert extrai versões recentes da seção pt-BR com data e correções', async () => {
  const empresa = 2106;
  const hoje = new Date();
  const dd = String(hoje.getUTCDate()).padStart(2, '0');
  const mm = String(hoje.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = hoje.getUTCFullYear();
  const hojeBr = `${dd}/${mm}/${yyyy}`;
  const hojeIso = `${yyyy}-${mm}-${dd}`;
  const fonte = fontes.criar(empresa, {
    sistema: 'SoftExpert Suite',
    nome: 'SoftExpert — boletim de patches',
    url: 'https://documentation.softexpert.com/pb/patchbulletin.html',
    ativa: true,
    enviarSemData: true,
  });
  const html = `<!doctype html><html><body>
    <section data-lang="en-GB"><div class="version" data-version="9.9.9"><div class="releaseDate">Release date: ${mm}/${dd}/${yyyy}</div><div class="collapsible"><table><tr><td><p data-changedescription="true">English fix</p></td></tr></table></div></div></section>
    <section data-lang="pt-BR">
      <div class="version" data-version="3.2.27">
        <div class="collapse"><div data-versiontag>3.2.27</div><div class="releaseDate">Data de lan&ccedil;amento: ${hojeBr}</div></div>
        <div class="collapsible"><table>
          <tr><td><p data-changeissue="true">187357</p></td><td><p data-changedescription="true">Documento &gt; Corre&ccedil;&atilde;o no SoftExpert Drive.</p></td></tr>
        </table></div>
      </div>
      <div class="version" data-version="3.2.26">
        <div class="collapse"><div data-versiontag>3.2.26</div><div class="releaseDate">Data de lan&ccedil;amento: ${hojeBr}</div></div>
        <div class="collapsible"><table>
          <tr><td><p data-changedescription="true">Compartilhamento: checagem de permiss&atilde;o.</p></td></tr>
        </table></div>
      </div>
    </section>
  </body></html>`;

  const res = await coleta.executar(empresa, fonte.id, { buscar: async () => ({ raw: html }) });
  assert.equal(res.total, 2);
  const rows = db.prepare('SELECT url, titulo, conteudo, publicada_em FROM noticias_registros WHERE empresa_id=? ORDER BY id').all(empresa);
  assert.equal(rows[0].url, 'https://documentation.softexpert.com/pb/patchbulletin.html?v=3.2.27');
  assert.equal(rows[0].titulo, `SoftExpert Suite — Patch 3.2.27 (${hojeBr})`);
  assert.equal(rows[0].publicada_em, hojeIso);
  assert.match(rows[0].conteudo, /\[187357\] Documento > Correção no SoftExpert Drive\./);
  assert.equal(rows[1].url, 'https://documentation.softexpert.com/pb/patchbulletin.html?v=3.2.26');
  assert.match(rows[1].conteudo, /Compartilhamento: checagem de permissão\./);
});

test('TOTVS Blog: lê sitemap_index.xml, prioriza post-sitemap mais recente e coleta artigos dos módulos', async () => {
  const empresa = 399;
  const hojeIso = new Date().toISOString().slice(0, 10);
  const fonte = fontes.criar(empresa, { sistema: 'TOTVS Protheus', nome: 'TOTVS — Blog (Todos os módulos)', url: 'https://www.totvs.com/blog/' });
  const artigoUrl = 'https://www.totvs.com/blog/fiscal-clientes/proposta-de-prorrogacao-do-periodo-de-testes-da-reforma-tributaria/';
  const buscar = async url => {
    if (url === 'https://www.totvs.com/sitemap_index.xml') {
      return {
        finalUrl: url,
        raw: `<?xml version="1.0"?><sitemapindex>
          <sitemap><loc>https://www.totvs.com/post-sitemap.xml</loc><lastmod>${hojeIso}T16:00:00+00:00</lastmod></sitemap>
          <sitemap><loc>https://www.totvs.com/post-sitemap5.xml</loc><lastmod>${hojeIso}T16:00:00+00:00</lastmod></sitemap>
        </sitemapindex>`,
      };
    }
    if (url === 'https://www.totvs.com/post-sitemap5.xml') {
      return {
        finalUrl: url,
        raw: `<?xml version="1.0"?><urlset>
          <url><loc>${artigoUrl}</loc><lastmod>${hojeIso}T15:30:00+00:00</lastmod></url>
        </urlset>`,
      };
    }
    if (url === artigoUrl) {
      return {
        finalUrl: url,
        raw: `<meta property="article:published_time" content="${hojeIso}T15:30:00+00:00"><h1>Proposta de prorrogação do período de testes da Reforma Tributária</h1><article>${'Reforma Tributária no Protheus com impactos fiscais e obrigações acessórias. '.repeat(4)}</article>`,
      };
    }
    throw new Error('URL inesperada: ' + url);
  };
  const res = await coleta.executar(empresa, fonte.id, { buscar });
  assert.equal(res.total, 1);
  const rows = db.prepare('SELECT url, titulo, publicada_em FROM noticias_registros WHERE empresa_id=?').all(empresa);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, artigoUrl);
  assert.match(rows[0].titulo, /Reforma Tributária/);
  assert.equal(rows[0].publicada_em, hojeIso);
});

test('fila trata 403+404 na Central como definitivo, 404+timeout na API como transitório e coloca 403 do TDN em cooldown de 7 dias', async () => {
  const empresa = 401;
  const fonte = fontes.criar(empresa, { sistema: 'TOTVS Protheus', nome: 'Portal', url: 'https://protheus-release.totvs.io/' });
  const linkTdn1 = 'https://tdn.totvs.com/x/teste403a';
  const linkTdn2 = 'https://tdn.totvs.com/x/teste403b';
  const linkTdnTimeout = 'https://tdn.totvs.com/x/timeout';
  const link404 = 'https://centraldeatendimento.totvs.com/hc/categories/204298608';
  const linkApiTimeout = 'https://centraldeatendimento.totvs.com/hc/pt-br/articles/999-Atualizacao';
  const acessos = new Map();
  let falharApi = true;
  let falharTimeout = true;

  const buscar = async url => {
    acessos.set(url, (acessos.get(url) || 0) + 1);
    if (url === fonte.url) return { raw: '<script src="/static/js/main.abc.js"></script>' };
    if (url.endsWith('.js')) return { raw: JSON.stringify([linkTdnTimeout, linkTdn1, linkTdn2, link404, linkApiTimeout]) };
    if (url === linkTdnTimeout) {
      if (falharTimeout) throw new Error('Timeout de 30s ao abrir pagina.');
      return { raw: '<h1>TDN Recuperado</h1><article>' + 'Atualização do Protheus. '.repeat(10) + '</article>' };
    }
    if (url === linkTdn1 || url === linkTdn2) throw new Error('HTTP 403');
    // Cenário real da Central: HTML dá 403 (Cloudflare) e API v2 dá 404 (RecordNotFound).
    if (url === link404) throw new Error('HTTP 403');
    if (url.includes('/api/v2/help_center/pt-br/categories/204298608/')) throw new Error('HTTP 404');
    // Cenário de falha transitória: HTML dá 404 e API v2 dá timeout.
    if (url === linkApiTimeout) throw new Error('HTTP 404');
    if (url.includes('/api/v2/help_center/pt-br/articles/999.json')) {
      if (falharApi) throw new Error('Timeout de 30s ao abrir pagina.');
      return { raw: JSON.stringify({ article: { title: 'Atualização Protheus', body: '<p>' + 'Atualização do Protheus. '.repeat(10) + '</p>', updated_at: '2026-12-20T10:00:00Z' } }) };
    }
    throw new Error('URL inesperada: ' + url);
  };

  // Simula candidato igual à própria fonte já na fila antes da coleta.
  db.prepare("INSERT INTO noticias_fila (empresa_id, fonte_id, url, descoberto_em) VALUES (?, ?, ?, datetime('now'))").run(empresa, fonte.id, fonte.url);

  const primeira = await coleta.executar(empresa, fonte.id, { buscar });
  assert.equal(primeira.total, 0);
  // 4 erros reportados: timeout do TDN, 1º 403 do TDN (2º é pulado sem descarte), 404 da Central, timeout da API.
  assert.equal(primeira.erros.length, 4);
  assert.match(primeira.erros[2], /HTTP 404/);
  assert.match(primeira.erros[3], /Timeout/);

  // O 2º link do TDN não foi requisitado após o 1º 403 no mesmo lote e já entra em cooldown de 7 dias.
  assert.equal(acessos.get(linkTdn1), 1);
  assert.equal(acessos.get(linkTdn2) || 0, 0);

  const fila = db.prepare('SELECT url, verificado_em, ultimo_erro FROM noticias_fila WHERE empresa_id=? ORDER BY id').all(empresa);
  assert.ok(fila.find(r => r.url === fonte.url).verificado_em);
  assert.match(fila.find(r => r.url === linkTdn1).ultimo_erro, /^HTTP 403/);
  assert.match(fila.find(r => r.url === linkTdn2).ultimo_erro, /^HTTP 403/);
  assert.equal(fila.find(r => r.url === link404).ultimo_erro, null);
  assert.match(fila.find(r => r.url === linkTdnTimeout).ultimo_erro, /Timeout/);
  assert.match(fila.find(r => r.url === linkApiTimeout).ultimo_erro, /Timeout/);

  // Na 2ª coleta imediata: ambos os 403 do TDN estão em cooldown de 7 dias;
  // link404 não retenta; linkTdnTimeout e linkApiTimeout recuperam normalmente sem atraso.
  falharApi = false;
  falharTimeout = false;
  const segunda = await coleta.executar(empresa, fonte.id, { buscar });
  assert.equal(segunda.total, 2);
  assert.equal(segunda.erros.length, 0);
  assert.equal(acessos.get(linkTdn1), 1);
  assert.equal(acessos.get(linkTdn2) || 0, 0);
  assert.equal(acessos.get(link404), 1);
});

test('migration 133 desliga apenas TDN e os 4 feeds conhecidos do rss.app, sem criar fontes nem alterar a fila', () => {
  const migrations = require('../backend/database/migrations');
  const m133 = migrations.find(m => m.version === 133);
  assert.ok(m133);

  const empresa = 402;
  const fTdn = fontes.criar(empresa, { sistema: 'TOTVS Protheus', nome: 'TDN — eSocial e entregas legais', url: 'https://tdn.totvs.com/display/public/PROT/eSocial', ativa: true });
  const fRss = fontes.criar(empresa, { sistema: 'TOTVS Protheus', nome: 'TOTVS — Instagram (ERP Protheus)', url: 'https://rss.app/feeds/J3IqSicTdRIEf2FC.xml', ativa: true, rede_social: 'instagram' });
  const fOutroRss = fontes.criar(empresa, { sistema: 'TOTVS Protheus', nome: 'Feed rss.app próprio', url: 'https://rss.app/feeds/OutroFeedPago.xml', ativa: true });
  const fOk = fontes.criar(empresa, { sistema: 'TOTVS Protheus', nome: 'TOTVS Informa — Geral (RSS)', url: 'https://informa.totvs.com/feed/', ativa: true });

  db.prepare("INSERT INTO noticias_fila (empresa_id, fonte_id, url, descoberto_em, verificado_em, ultimo_erro) VALUES (?, ?, ?, datetime('now'), datetime('now'), ?)")
    .run(empresa, fOk.id, 'https://tdn.totvs.com/x/123', 'Timeout de 30s ao abrir pagina.');

  m133.run(db);

  assert.equal(db.prepare('SELECT ativa FROM noticias_fontes WHERE id=?').get(fTdn.id).ativa, 0);
  assert.equal(db.prepare('SELECT ativa FROM noticias_fontes WHERE id=?').get(fRss.id).ativa, 0);
  assert.equal(db.prepare('SELECT ativa FROM noticias_fontes WHERE id=?').get(fOutroRss.id).ativa, 1);
  assert.equal(db.prepare('SELECT ativa FROM noticias_fontes WHERE id=?').get(fOk.id).ativa, 1);
  assert.equal(db.prepare('SELECT count(*) AS total FROM noticias_fontes WHERE empresa_id=?').get(empresa).total, 4);
  assert.match(db.prepare('SELECT ultimo_erro FROM noticias_fila WHERE empresa_id=?').get(empresa).ultimo_erro, /Timeout/);
});

test('fonte interna avulso.iahub.local é ignorada na coleta sem erro de rede', async () => {
  const empresa = 403;
  const f = fontes.criar(empresa, {
    sistema: 'TOTVS Protheus',
    nome: 'Publicação Avulsa (Marketing)',
    url: 'https://avulso.iahub.local/protheus',
    ativa: true,
  });
  let buscou = false;
  const res = await coleta.executar(empresa, f.id, {
    buscar: async () => { buscou = true; throw new Error('Destino local/interno bloqueado.'); },
  });
  assert.equal(buscou, false);
  assert.equal(res.situacao, 'concluida');
  assert.equal(res.total, 0);
  assert.deepEqual(res.erros, []);
  assert.equal(res.interna, true);
});
