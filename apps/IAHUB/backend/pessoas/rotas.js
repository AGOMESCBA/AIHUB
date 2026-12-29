'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {central}=require('./central');
const {abrirDestino}=require('./destino');
const {carregar,lista}=require('./fontes');

function gradual() {
  return process.env.IAHUB_PESSOAS_HABILITADO==='1';
}
function habilitada() {
  if(gradual()) return true;
  return process.env.NODE_ENV!=='production' &&
    process.env.IA_SERVICE_BLOQUEAR_TDN==='1' &&
    process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS==='1' &&
    fs.existsSync(path.join(__dirname,'../../data/pessoas-homologacao.local'));
}
const sistemas=new Set(['ia-admin','ia-command','ia-service','ia-talk','recrutamento','master-crypto','ia-licita']);
function validarAdmin(usuario,empresa,sistema) {
  const u=lista('usuarios').find(u=>u.id===usuario);
  if(!u?.ativo || u.role!=='admin' || !lista('empresas').some(e=>e.id===empresa)) return false;
  const produtos=lista('systems');
  const liberacoes=lista('company_systems');
  return ['ia-admin',sistema].every(code=>
    produtos.find(s=>s.code===code)?.active===true &&
    liberacoes.find(s=>s.company_id===empresa && s.system_code===code)?.active===true);
}
// O proxy pode substituir o Host. Nesse caso, só uma origem pública
// configurada pelo operador autoriza o endereço externo.
function origemPermitida(req) {
  const origem=req.get('origin');
  const host=req.get('host');
  const site=req.get('sec-fetch-site');
  if (!origem || !host || (site && site!=='same-origin')) return false;
  try {
    const url=new URL(origem);
    if (origem!==url.origin || !['https:','http:'].includes(url.protocol)) return false;
    const autoridade=new URL(url.protocol+'//'+host);
    if (autoridade.username || autoridade.password || autoridade.pathname!=='/' ||
        autoridade.search || autoridade.hash || /[\s,\\/@?#]/.test(host)) return false;
    if (origem===autoridade.origin && (url.protocol===req.protocol+':' ||
        (gradual() && url.protocol==='https:'))) return true;
    if (!gradual() || url.protocol!=='https:') return false;
    const publica=process.env.IAHUB_PESSOAS_ORIGEM_PUBLICA?.trim();
    return origem===publica;
  } catch {
    return false;
  }
}

function registrar(app,{requireAuth,requireAdmin},opcoes={}) {
  const ativo=opcoes.ativo || habilitada;
  const verificar=opcoes.verificar || validarAdmin;
  let servico, talkDb;
  function getTalkDb() {
    if (!talkDb?.open) {
      // O serviço do Talk é o único responsável pela criação e pelas migrações.
      const arquivo = path.join(require('../../../IA Talk/backend/config').DIR_DADOS, 'ia-talk.db');
      talkDb = new (require('better-sqlite3'))(arquivo, {fileMustExist:true, timeout:5000});
      talkDb.pragma('foreign_keys = ON');
    }
    return talkDb;
  }
  const base='/iahub/pessoas';
  const api='/api/iahub/pessoas';
  function local(req,res,next) {
    res.set('Cache-Control','private, no-store');
    if(!ativo()) return res.sendStatus(404);
    if(!gradual() && (!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
      || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host)
      || req.headers['x-forwarded-for'] || req.headers['forwarded'])) return res.sendStatus(404);
    next();
  }
  function contexto(req,res,next) {
    const id=Number(req.session.empresa_id);
    const usuario=Number(req.session.user_id);
    // A aba MDI inclui a empresa e um marcador de atualização na página.
    // Eles nunca selecionam o contexto. A API não aceita parâmetros na URL.
    const aba=req.method==='GET' && req.path===base;
    const parametros=Object.entries(req.query).every(([k,v])=>aba && typeof v==='string' &&
      ((k==='empresa_id' && v===String(id)) || (k==='_v' && /^\d{1,16}$/.test(v))));
    if(!Number.isSafeInteger(id) || id<=0 || !Number.isSafeInteger(usuario) || usuario<=0 ||
      !sistemas.has(req.session.system_code) || req.session.trocar_senha ||
      !parametros || req.session.role!=='admin' || !req.session.authenticated)
      return res.sendStatus(403);
    try {
      if(!verificar(usuario,id,req.session.system_code)) return res.sendStatus(403);
    } catch {return res.sendStatus(503);}
    res.locals.empresa=String(id);
    res.locals.operador='IAHub #'+usuario;
    next();
  }
  const proteger=[local,requireAuth,requireAdmin,contexto];
  app.get(api+'/disponivel',requireAuth,(req,res)=>{
    res.set('Cache-Control','private, no-store');
    const ok=Boolean(ativo() && req.session?.authenticated && req.session?.role==='admin' && !req.session?.trocar_senha);
    res.json({habilitado:ok});
  });
  app.get(api,...proteger,(req,res)=>res.json({empresa:res.locals.empresa}));
  app.post(api,...proteger,(req,res)=>{
    const empresa=res.locals.empresa;
    if(!origemPermitida(req) || !req.is('application/json') ||
        req.get('X-IAHub-Pessoas')!=='1' || req.body?.empresa!==empresa ||
        Object.keys(req.body).some(k=>!['empresa','acao','corpo'].includes(k))) return res.sendStatus(403);
    const limite=req.body?.acao==='Importar seleção'?256000:12000;
    if(typeof req.body.acao!=='string' || JSON.stringify(req.body).length>limite) return res.sendStatus(400);
    try {
      servico ||= opcoes.servico || central(carregar,null,abrirDestino(true),{
        somenteImportados:true,
        // A habilitação técnica local nunca substitui a decisão explícita por empresa.
        arquivoUsuarios:process.env.IAHUB_PESSOAS_GRAVACAO_NOME==='1'
          ?path.join(__dirname,'../../data/usuarios.json'):null,
        arquivoUsuariosHub:process.env.IAHUB_PESSOAS_GRAVACAO_HUB==='1'
          ?path.join(__dirname,'../../data/usuarios.json'):null,
        arquivoUserSystemsHub:process.env.IAHUB_PESSOAS_GRAVACAO_HUB==='1'
          ?path.join(__dirname,'../../data/user_systems.json'):null,
        getPlatformDb:process.env.IAHUB_PESSOAS_GRAVACAO_SERVICE==='1'
          ?()=>require('../platform-store').getDB():null,
        getServiceDb:process.env.IAHUB_PESSOAS_GRAVACAO_SERVICE==='1'
          ?()=>require('../../../IA Service/backend/database').getDB():null,
        getTalkDb:process.env.IAHUB_PESSOAS_GRAVACAO_TALK==='1'
          ?getTalkDb:null,
        getCommandDb:process.env.IAHUB_PESSOAS_GRAVACAO_COMMAND==='1'
          ?()=>require('../../../IA Command/modules/database').getDB():null
      });
      const sessao={autor:res.locals.operador,usuarioId:Number(req.session.user_id),sistema:req.session.system_code,escopos:new Map([[empresa,{total:true}]])};
      const resultado=servico.executar(sessao,req.body);
      res.json({resultado});
    } catch(e) {
      res.status(e.status || 503).json({erro:e.status?e.message:'Falha ao consultar a homologação. Confira as fontes locais.'});
    }
  });
  const pasta=path.resolve(__dirname,'../../frontend/pessoas');
  const arquivos={'':'index.html','/tela.js':'tela.js','/fase2.js':'fase2.js','/tela.css':'tela.css','/inicio.js':'inicio.js',
    '/grade.js':'../../../IA Service/frontend/j2a/assets/grade-agrupamento.js'};
  for(const [sufixo,nome] of Object.entries(arquivos)) app.get(base+sufixo,...proteger,(_,res)=>{
    res.set('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'self'; object-src 'none'; base-uri 'none'");
    res.sendFile(path.resolve(pasta,nome),{cacheControl:false});
  });
}
module.exports={registrar,habilitada};
