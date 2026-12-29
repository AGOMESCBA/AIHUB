'use strict';
const SQLite=require('better-sqlite3');
const {randomUUID}=require('node:crypto');

// Apenas metadados da simulação. Nenhum cadastro ou valor de campo da proposta.
function registroSimulacoes(db=new SQLite(':memory:'),agora=Date.now){
  const piloto=require('./piloto-arquivo');
  db.exec(`CREATE TABLE IF NOT EXISTS HUB_EnsaioArquivo(operacao TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS HUB_SimulacaoNome(
    operacao TEXT PRIMARY KEY,empresa TEXT NOT NULL,operador TEXT NOT NULL,
    resumo TEXT NOT NULL,expira INTEGER NOT NULL,cenario TEXT,resultado TEXT);
    CREATE INDEX IF NOT EXISTS HUB_SimulacaoEscopo ON HUB_SimulacaoNome(empresa,operador,expira);
    CREATE INDEX IF NOT EXISTS HUB_SimulacaoPrazo ON HUB_SimulacaoNome(expira)`);
  const limpar=db.prepare('DELETE FROM HUB_SimulacaoNome WHERE expira<=?');
  const contar=db.prepare('SELECT count(*) AS n FROM HUB_SimulacaoNome WHERE empresa=? AND operador=?');
  const inserir=db.prepare('INSERT INTO HUB_SimulacaoNome(operacao,empresa,operador,resumo,expira) VALUES(?,?,?,?,?)');
  const consultar=db.prepare('SELECT cenario,resultado FROM HUB_SimulacaoNome WHERE operacao=? AND empresa=? AND operador=? AND resumo=? AND expira>?');
  const concluir=db.prepare('UPDATE HUB_SimulacaoNome SET cenario=?,resultado=? WHERE operacao=?');
  function falha(message,status=409){throw Object.assign(new Error(message),{status});}
  const pasta=db.prepare('SELECT token FROM HUB_EnsaioArquivo WHERE operacao=?');
  const retirar=db.prepare('DELETE FROM HUB_EnsaioArquivo WHERE operacao=?');
  const pendentes=db.prepare('SELECT a.*,s.expira,s.resultado FROM HUB_EnsaioArquivo a LEFT JOIN HUB_SimulacaoNome s USING(operacao)');
  function finalizar(id){
    db.transaction(()=>{
      const item=pasta.get(id);
      if(!item)return;
      piloto.expurgar(item.token);
      retirar.run(id);
    }).immediate();
  }
  function retomar(id){
    const resposta=db.transaction(()=>{
      const item=pasta.get(id);
      const p=db.prepare('SELECT resultado,expira FROM HUB_SimulacaoNome WHERE operacao=?').get(id);
      if(!p||p.expira<=agora())return null;
      if(p.resultado)return JSON.parse(p.resultado);
      if(!item)falha('Ensaio indisponível.');
      const r=piloto.simularArquivo(id,item.token);
      concluir.run('arquivo',JSON.stringify(r),id);
      return r;
    }).immediate();
    finalizar(id);
    return resposta;
  }
  function recuperar(somenteVencidos=false){
    for(const p of pendentes.all()){
      try{
        if(!p.expira||p.expira<=agora()||p.resultado)finalizar(p.operacao);
        else if(!somenteVencidos)retomar(p.operacao);
      }catch(err){
        if(err.status!==409)throw err;
        console.warn('[Pessoas] Ensaio interrompido exige conferência.');
      }
    }
  }
  recuperar();
  function iniciar(empresa,operador,resumo){
    recuperar(true);
    return db.transaction(()=>{
      const t=agora();
      limpar.run(t);
      if(contar.get(empresa,operador).n>=500) falha('Limite de prévias atingido. Aguarde a expiração das mais antigas.',429);
      const id=randomUUID();
      inserir.run(id,empresa,operador,resumo,t+600000);
      return id;
    }).immediate();
  }
  function executar(empresa,operador,resumo,id,cenario,simular){
    if(cenario==='arquivo'){
      // A referência sobrevive ao rollback da transação que executa o piloto.
      db.transaction(()=>{
        const p=consultar.get(id,empresa,operador,resumo,agora());
        if(!p||p.cenario&&p.cenario!==cenario)falha('Prévia indisponível ou alterada. Gere outra prévia.');
        if(!p.resultado&&!p.cenario){
          db.prepare('INSERT INTO HUB_EnsaioArquivo VALUES (?,?)').run(id,'hub-nome-'+randomUUID().replaceAll('-',''));
          concluir.run(cenario,null,id);
        }
      }).immediate();
      const r=retomar(id);
      if(!r)falha('Prévia expirada.');
      return r;
    }
    // A transação imediata serializa dois processos que disputam a mesma prévia.
    // Só admite ensaios síncronos sem efeitos externos.
    return db.transaction(()=>{
      const p=consultar.get(id,empresa,operador,resumo,agora());
      if(!p) falha('Prévia indisponível ou alterada. Gere outra prévia.');
      if(p.cenario&&p.cenario!==cenario) falha('Esta prévia já foi usada em outro cenário.');
      if(p.resultado){
        return JSON.parse(p.resultado);
      }
      const resultado=simular();
      if(!resultado||typeof resultado.then==='function') falha('Simulação inválida.');
      concluir.run(cenario,JSON.stringify(resultado),id);
      return resultado;
    }).immediate();
  }
  return {iniciar,executar,fechar:()=>db.close()};
}
module.exports={registroSimulacoes};
