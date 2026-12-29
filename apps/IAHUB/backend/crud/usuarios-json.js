'use strict';
const fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const SQLite=require('better-sqlite3');

function conflito(){
  return Object.assign(Error('Cadastro de usuários alterado ou ocupado. Atualize antes de tentar novamente.'),{status:409});
}
function ler(fp){
  let texto;
  try{texto=fs.readFileSync(fp,'utf8');}
  catch(err){if(err.code==='ENOENT')return {texto:null,lista:[]};throw err;}
  try{
    const lista=JSON.parse(texto);
    if(!Array.isArray(lista)||lista.some(u=>!u||typeof u!=='object'||Array.isArray(u))) throw Error();
    return {texto,lista};
  }catch{throw Error('Cadastro de usuários inválido. Gravação bloqueada.');}
}
// Todos os escritores cooperam por arquivo. O SO libera a trava ao terminar o processo.
function editar(fp,alterar){
  let db;
  try{
    db=new SQLite(fp+'.lock.sqlite',{timeout:2000});
    return db.transaction(()=>{
      const {texto,lista}=ler(fp);
      const resultado=alterar(lista);
      if(resultado==null||resultado===false)return resultado;
      if(typeof resultado.then==='function')throw Error('A edição deve ser síncrona.');
      const tmp=fp+'.'+randomUUID()+'.tmp';
      const fd=fs.openSync(tmp,'wx',0o600);
      try{
        try{fs.writeFileSync(fd,JSON.stringify(lista,null,2));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        if(ler(fp).texto!==texto)throw conflito();
        fs.renameSync(tmp,fp);
      }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
      return resultado;
    }).immediate();
  }catch(err){
    if(err.code==='SQLITE_BUSY')throw conflito();
    if(err.status===409||err.status===403)throw err;
    throw Error('Não foi possível gravar o cadastro de usuários. Confira o arquivo e tente novamente.',{cause:err});
  }finally{db?.close();}
}
module.exports={ler,editar,conflito};
