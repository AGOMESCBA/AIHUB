'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {central}=require('./central');
const {abrirDestino}=require('./destino');
const {carregar,lista}=require('./fontes');

function habilitada() {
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
function registrar(app,{requireAuth,requireAdmin},opcoes={}) {
  const ativo=opcoes.ativo || habilitada;
  const verificar=opcoes.verificar || validarAdmin;
  let servico;
  const base='/iahub/pessoas';
  const api='/api/iahub/pessoas';
  function local(req,res,next) {
    res.set('Cache-Control','private, no-store');
    if(!ativo() || !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
      || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host)
      || req.headers['x-forwarded-for'] || req.headers['forwarded']) return res.sendStatus(404);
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
  app.get(api,...proteger,(req,res)=>res.json({empresa:res.locals.empresa}));
  app.post(api,...proteger,(req,res)=>{
    const empresa=res.locals.empresa;
    if(req.get('origin')!==req.protocol+'://'+req.get('host') || !req.is('application/json') ||
        req.get('X-IAHub-Pessoas')!=='1' || req.body?.empresa!==empresa ||
        Object.keys(req.body).some(k=>!['empresa','acao','corpo'].includes(k))) return res.sendStatus(403);
    const limite=req.body?.acao==='Importar seleção'?256000:12000;
    if(typeof req.body.acao!=='string' || JSON.stringify(req.body).length>limite) return res.sendStatus(400);
    try {
      servico ||= opcoes.servico || central(carregar,null,abrirDestino(true),{somenteImportados:true});
      const sessao={autor:res.locals.operador,escopos:new Map([[empresa,{total:true}]])};
      const resultado=servico.executar(sessao,req.body);
      res.json({resultado});
    } catch(e) {
      res.status(e.status || 503).json({erro:e.status?e.message:'Falha ao consultar a homologação. Confira as fontes locais.'});
    }
  });
  const pasta=path.resolve(__dirname,'../../frontend/pessoas');
  const arquivos={'':'index.html','/tela.js':'tela.js','/tela.css':'tela.css','/inicio.js':'inicio.js',
    '/grade.js':'../../../IA Service/frontend/j2a/assets/grade-agrupamento.js'};
  for(const [sufixo,nome] of Object.entries(arquivos)) app.get(base+sufixo,...proteger,(_,res)=>{
    res.set('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'self'; object-src 'none'; base-uri 'none'");
    res.sendFile(path.resolve(pasta,nome),{cacheControl:false});
  });
}
module.exports={registrar,habilitada};
