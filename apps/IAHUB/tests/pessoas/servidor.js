'use strict';
const {randomBytes}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const express=require('express');
const {central}=require('../../backend/pessoas/central');
const {fontes}=require('./cenario');
const shell='/app/ia-administracao/administracao.html';

async function iniciar(bases=fontes(),checkpoint) {
  const app=express(), lab=central(bases,checkpoint);
  const sessoes=new Map();
  const criarSessao=(autor,escopos)=>{
    const token=randomBytes(32).toString('hex');
    sessoes.set(token,{autor,escopos});
    return token;
  };
  const token=criarSessao('Operadora de teste',new Map(bases.map(f=>[f.base.empresa,{total:true}])));
  const raiz=resolve(__dirname,'../../../..');
  const ui='packages/ui/frontend/';
  const vendor='apps/IA Talk/frontend/vendor/tabulator/';
  const arquivos=new Map([
    ['/js/auth.js','packages/auth/frontend/js/auth.js'],['/css/iahub.css',ui+'css/iahub.css'],
    ['/abas.css',ui+'css/rotina-abas.css'],['/grade.js','apps/IA Service/frontend/j2a/assets/grade-agrupamento.js'],
    ...['seletor-sistemas','grid-group-panel','mascara-telefone','ajuda-tela','botao-atualizar','rotina-abas']
      .map(n=>['/js/'+n+'.js',ui+'js/'+n+'.js']),
    ...['css','js'].map(ext=>['/tabulator.min.'+ext,vendor+'tabulator.min.'+ext]),
    ...['tela.js','tela.css','montar.js'].map(n=>['/'+n,resolve(__dirname,n==='montar.js'?'.':'../../frontend/pessoas',n)])
  ]);
  const html=readFileSync(resolve(raiz,'apps/IA Administracao/frontend/administracao.html'),'utf8')
    .replace(/https:\/\/unpkg.com\/tabulator-tables@[^"]+\/tabulator.min\./g,'/tabulator.min.')
    .replace('<head>',`<head><script>
      sessionStorage.setItem('iahub_browser_session_active','1');
      if(location.hash.length===65){
        sessionStorage.setItem('laboratorio',location.hash.slice(1));
        history.replaceState(null,'',location.pathname);
      }
    </script>`)
    .replace('</body>',`<link rel="stylesheet" href="/abas.css"><link rel="stylesheet" href="/tela.css">
      <script src="/grade.js"></script><script src="/js/ajuda-tela.js"></script>
      <script src="/js/botao-atualizar.js"></script><script src="/js/rotina-abas.js"></script>
      <script src="/tela.js"></script><script src="/montar.js"></script></body>`);
  let origem;
  app.use((req,res,next)=>{
    if('http://'+req.headers.host!==origem || (req.headers.origin && req.headers.origin!==origem))
      return res.sendStatus(403);
    res.set('Cache-Control','no-store');
    res.set('Referrer-Policy','no-referrer');
    res.set('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; form-action 'none'");
    next();
  });
  app.post('/laboratorio',express.json({limit:'8kb'}),(req,res)=>{
    const sessao=sessoes.get(req.get('X-Laboratorio'));
    if(!sessao) return res.sendStatus(401);
    if(!req.body || typeof req.body.acao!=='string') return res.sendStatus(400);
    try {res.json({resultado:lab.executar(sessao,req.body)});}
    catch(e){res.status(e.status || 500).json({erro:e.status?e.message:'Operação interrompida.'});}
  });
  app.get(shell,(_,res)=>res.type('html').send(html));
  const empresa={id:1,nome:'Laboratório'};
  const respostas=new Map(Object.entries({
    '/api/me':{user:'Teste',nome:'Operadora fictícia',role:'admin',user_id:1},
    '/api/session/empresa':{empresa_id:empresa.id,empresa_nome:empresa.nome},
    '/api/empresas/minhas':[empresa],'/api/minhas-rotinas':{rotinas:null}
  }));
  app.use((req,res)=>{
    if(arquivos.has(req.path)) return res.sendFile(resolve(raiz,arquivos.get(req.path)));
    if(req.path.startsWith('/api/')) return res.json(respostas.get(req.path) || []);
    res.sendStatus(404);
  });
  const servidor=await new Promise((ok,falha)=>{
    const s=app.listen(0,'127.0.0.1',()=>ok(s));
    s.on('error',falha);
  });
  origem='http://127.0.0.1:'+servidor.address().port;
  return {origem,url:origem+shell+'#'+token,token,criarSessao,lab,
    fechar:()=>new Promise(ok=>{servidor.close(()=>{lab.fechar();ok();});servidor.closeIdleConnections();})};
}
module.exports={iniciar};
if(require.main===module) iniciar().then(s=>{
  console.log('Abra no navegador local. Mantenha esta janela aberta.\n'+s.url);
  console.log('Ctrl+C encerra o teste e remove o banco temporário.');
  process.once('SIGINT',()=>s.fechar());
});
