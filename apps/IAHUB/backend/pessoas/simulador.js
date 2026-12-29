'use strict';
// Não recebe caminho, conexão oficial ou SQL do solicitante. A imagem é exclusiva do ensaio.
const SQLite=require('better-sqlite3');
const assert=require('node:assert/strict');
const {alterarNome}=require('../usuarios/alterar-nome');

function simular({empresa,id,atual,proposto,operacao},cenario){
  let db=new SQLite(':memory:');
  const etapas=[];
  const ler=()=>db.prepare('SELECT * FROM conta WHERE empresa=? AND id=?').get(empresa,id);
  const salvar=(nome,versao)=>db.prepare('UPDATE conta SET nome=?,versao=versao+1 WHERE empresa=? AND id=? AND versao=?')
    .run(nome,empresa,id,versao).changes;
  const reiniciar=()=>{
    const imagem=db.serialize();
    db.close();
    db=new SQLite(imagem);
    etapas.push('Cópia reaberta. O teste foi retomado.');
  };
  try{
    db.exec('CREATE TABLE conta(empresa TEXT,id TEXT,nome TEXT,versao INTEGER,perfil TEXT,login TEXT,ativo INTEGER,acessos TEXT,PRIMARY KEY(empresa,id)); CREATE TABLE registro(operacao TEXT PRIMARY KEY,estado TEXT)');
    const inserir=db.prepare('INSERT INTO conta VALUES(?,?,?,1,?,?,1,?)');
    inserir.run(empresa,id,atual,'usuario','exemplo','permissões sintéticas');
    inserir.run('controle-'+empresa,id,'Outra empresa','usuario','controle','sem alterações');
    const controle=db.prepare('SELECT * FROM conta WHERE empresa<>?');
    const outra=controle.get(empresa);
    const original=ler();
    const aplicar=interromper=>db.transaction(()=>{
      if(db.prepare('SELECT 1 FROM registro WHERE operacao=?').get(operacao)) return false;
      const proposta=alterarNome(original,{nome:proposto});
      if(salvar(proposta.nome,original.versao)!==1)
        throw Object.assign(new Error('A conta mudou antes da alteração. Confira os dados e gere outra prévia.'),{status:409});
      if(interromper) throw new Error('interrupção simulada');
      db.prepare("INSERT INTO registro VALUES(?,'aplicada')").run(operacao);
      return true;
    })();
    if(cenario==='conflito') salvar('Edição anterior de teste',1);
    if(cenario==='antes'){
      assert.throws(()=>aplicar(true),/interrupção simulada/);
      assert.deepEqual(ler(),original);
      etapas.push('Falha antes da confirmação. O nome anterior foi mantido.');
      reiniciar();
    }
    assert.ok(aplicar(false));
    if(cenario==='depois'){
      etapas.push('Resposta perdida após a confirmação.');
      reiniciar();
    }
    assert.equal(aplicar(false),false);
    assert.deepEqual(ler(),{...original,nome:proposto,versao:2});
    etapas.push('Nome conferido. Repetir a solicitação não duplicou a alteração.');
    if(cenario==='concorrencia') assert.equal(salvar('Edição posterior de teste',2),1);
    const revertida=db.transaction(()=>{
      if(!salvar(original.nome,2)) return false;
      db.prepare("UPDATE registro SET estado='revertida' WHERE operacao=?").run(operacao);
      return true;
    })();
    if(revertida){
      assert.deepEqual(ler(),{...original,versao:3});
      etapas.push('Retorno conferido. Nome original restaurado e perfil preservado.');
    }else{
      assert.equal(ler().nome,'Edição posterior de teste');
      etapas.push('Retorno bloqueado. A edição posterior foi preservada para revisão.');
    }
    assert.deepEqual(db.prepare('SELECT * FROM conta WHERE empresa<>?').get(empresa),outra);
    return {operacao,cenario,etapas,revertida,gravacoesOficiais:0};
  }finally{if(db.open) db.close();}
}
module.exports={simular};
