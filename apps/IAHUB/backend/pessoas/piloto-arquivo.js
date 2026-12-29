'use strict';
// Laboratório de um único pedido. Nenhum caminho ou registro bruto vem da API.
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const SQLite=require('better-sqlite3');
const {alterarNome}=require('../usuarios/alterar-nome');
const hash=s=>createHash('sha256').update(s).digest('hex');
function conferir(ok){
  if(!ok) throw Object.assign(Error('A cópia ou o pedido mudou. Operação interrompida para conferência.'),{status:409});
}
function pasta(token){
  conferir(/^hub-nome-(?:[a-zA-Z0-9]{6}|[a-f0-9]{32})$/.test(token));
  const dir=path.join(os.tmpdir(),token);
  conferir(fs.lstatSync(dir).isDirectory());
  return dir;
}
function descartar(token){
  const dir=pasta(token);
  for(const nome of ['usuarios.json','novo.tmp','diario.db','diario.db-journal','diario.db-wal','diario.db-shm']){
    const arq=path.join(dir,nome);
    if(fs.existsSync(arq)) fs.unlinkSync(arq);
  }
  fs.rmdirSync(dir);
}
function preparar(contas,{empresa,id,atual,proposto,operacao},destino){
  conferir(operacao&&empresa&&id!=null&&Array.isArray(contas));
  const alvos=contas.filter(u=>String(u.id)===String(id));
  const u=alvos[0];
  conferir(alvos.length===1&&u.ativo===true&&u.role==='usuario'&&Array.isArray(u.empresas)
    &&u.empresas.length===1&&String(u.empresas[0])===String(empresa)&&u.nome===atual&&!!atual.trim());
  const alterada=alterarNome(u,{nome:proposto});
  conferir(alterada.nome!==atual);
  const antes=JSON.stringify(contas,null,2);
  const depois=JSON.stringify(contas.map(x=>x===u?alterada:x),null,2);
  if(destino) conferir(/^hub-nome-[a-f0-9]{32}$/.test(destino));
  const dir=destino?path.join(os.tmpdir(),destino):fs.mkdtempSync(path.join(os.tmpdir(),'hub-nome-'));
  if(destino) fs.mkdirSync(dir,{mode:0o700});
  const token=path.basename(dir);
  try{
    fs.writeFileSync(path.join(dir,'usuarios.json'),antes,{mode:0o600,flag:'wx'});
    const db=new SQLite(path.join(dir,'diario.db'));
    try{
      db.exec('CREATE TABLE pedido (operacao TEXT PRIMARY KEY, alvo TEXT, antes TEXT, depois TEXT, estado TEXT)');
      db.prepare('INSERT INTO pedido VALUES (?,?,?,?,?)').run(operacao,hash(JSON.stringify([empresa,id])),hash(antes),hash(depois),'preparada');
    }finally{db.close();}
    return token;
  }catch(e){descartar(token);throw e;}
}
function proteger(fn){
  try{return fn();}catch(err){
    if(err instanceof SyntaxError||['ENOENT','ENOTDIR','SQLITE_CANTOPEN','SQLITE_CORRUPT','SQLITE_NOTADB','SQLITE_ERROR','SQLITE_BUSY'].includes(err.code))
      throw Object.assign(Error('Diário ou cópia indisponível. Confira o ensaio antes de repetir.'),{status:409});
    throw err;
  }
}
function executar(...args){return proteger(()=>aplicar(...args));}
function aplicar(token,{empresa,id,atual,proposto,operacao},reverter=false,marco=()=>{}){
  const dir=pasta(token),arq=path.join(dir,'usuarios.json'),tmp=path.join(dir,'novo.tmp');
  conferir(fs.lstatSync(path.join(dir,'diario.db')).isFile());
  const db=new SQLite(path.join(dir,'diario.db'),{fileMustExist:true});
  try{
    const pedido=db.prepare('SELECT * FROM pedido WHERE operacao=? AND alvo=?');
    const ler=()=>pedido.get(operacao,hash(JSON.stringify([empresa,id])));
    const mudar=db.prepare('UPDATE pedido SET estado=? WHERE operacao=?');
    const inicio=reverter?'desfazendo':'aplicando',fim=reverter?'revertida':'aplicada';
    const origem=reverter?'depois':'antes',destino=reverter?'antes':'depois';
    function validar(p){
      conferir(p&&fs.lstatSync(arq).isFile());
      const texto=fs.readFileSync(arq,'utf8'),resumo=hash(texto);
      const aplicado=resumo===p.depois;
      conferir(aplicado||resumo===p.antes);
      const contas=JSON.parse(texto),u=contas.find(x=>String(x.id)===String(id));
      conferir(u?.nome===(aplicado?proposto:atual));
      u.nome=aplicado?atual:proposto;
      const inverso=JSON.stringify(contas,null,2);
      conferir(hash(inverso)===(aplicado?p.antes:p.depois));
      return {resumo,inverso};
    }
    // Confirmar a intenção antes de trocar o arquivo. Na retomada aceitar somente
    // as duas imagens conhecidas, sem sobrescrever edição de terceiros.
    db.transaction(()=>{
      const p=ler(),{resumo}=validar(p);
      if(p.estado===inicio||p.estado===fim) return;
      conferir(p.estado===(reverter?'aplicada':'preparada')&&resumo===p[origem]);
      mudar.run(inicio,operacao);
    }).immediate();
    return db.transaction(()=>{
      const p=ler(),{resumo,inverso}=validar(p);
      if(p.estado===fim){conferir(resumo===p[destino]);return false;}
      conferir(p.estado===inicio);
      if(resumo===p[origem]){
        if(fs.existsSync(tmp)) fs.unlinkSync(tmp);
        const fd=fs.openSync(tmp,'wx',0o600);
        try{fs.writeFileSync(fd,inverso);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        marco('antes');
        conferir(hash(fs.readFileSync(arq))===p[origem]);
        fs.renameSync(tmp,arq);
        marco('depois');
      }
      conferir(hash(fs.readFileSync(arq))===p[destino]);
      mudar.run(fim,operacao);
      return resumo===p[origem];
    }).immediate();
  }finally{db.close();}
}
function ensaiar(pedido,contas){
  const token=preparar(contas,pedido);
  try{
    conferir(executar(token,pedido)&&!executar(token,pedido));
    conferir(executar(token,pedido,true)&&!executar(token,pedido,true));
    return {operacao:pedido.operacao,cenario:'arquivo',gravacoesOficiais:0,revertida:true,
      etapas:['Nome alterado no arquivo temporário. Demais campos e contas preservados.',
        'Pedido repetido sem duplicação. Arquivo original da cópia restaurado e conferido.']};
  }finally{descartar(token);}
}
// A prévia já validou o nome. A cópia recuperável usa somente valores fictícios.
function simularArquivo(operacao,token){
  return proteger(()=>{
    const pedido={empresa:'teste',id:1,atual:'Nome inicial',proposto:'Nome revisado',operacao};
    const conta={id:1,empresas:['teste'],nome:pedido.atual,ativo:true,role:'usuario',usuario:'teste',email:'teste@example.invalid',
      celular:'000',senha:'fictícia',trocar_senha:true,erp_id:'01',erp_tipo:'vendedor',erp_cpf_cnpj:'000',erp_telefone:'000'};
    conferir(/^hub-nome-[a-f0-9]{32}$/.test(token));
    if(!fs.existsSync(path.join(os.tmpdir(),token)))
      preparar([conta,{...conta,id:2,nome:'Controle',empresas:['controle']}],pedido,token);
    const diario=path.join(pasta(token),'diario.db');
    conferir(fs.lstatSync(diario).isFile());
    const db=new SQLite(diario,{fileMustExist:true});
    let estado;
    try{estado=db.prepare('SELECT estado FROM pedido WHERE operacao=?').get(operacao)?.estado;}finally{db.close();}
    if(!['desfazendo','revertida'].includes(estado)){
      executar(token,pedido);
      conferir(!executar(token,pedido));
    }
    executar(token,pedido,true);
    conferir(!executar(token,pedido,true));
    return {operacao,cenario:'arquivo',gravacoesOficiais:0,revertida:true,
      etapas:['Nome alterado no arquivo temporário com dados fictícios. Demais campos e contas preservados.',
        'Pedido repetido sem duplicação. Arquivo original da cópia restaurado e conferido.']};
  });
}
function expurgar(token){
  conferir(/^hub-nome-[a-f0-9]{32}$/.test(token));
  if(fs.existsSync(path.join(os.tmpdir(),token))) descartar(token);
}
module.exports={simularArquivo,ensaiar,preparar,executar,descartar,expurgar};
