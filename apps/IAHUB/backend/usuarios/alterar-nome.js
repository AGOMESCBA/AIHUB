'use strict';
// Transformação pura. O chamador é responsável pela autorização, releitura e persistência.
function alterarNome(conta,alteracao){
  if(!conta||conta.id==null||!alteracao||Object.keys(alteracao).length!==1||
     !Object.hasOwn(alteracao,'nome')||typeof alteracao.nome!=='string'||
     !alteracao.nome.trim()||alteracao.nome.length>120||/[\x00-\x1f]/.test(alteracao.nome)){
    throw Object.assign(new Error('Informe somente um nome válido de até 120 caracteres.'),{status:422});
  }
  return {...conta,nome:alteracao.nome.trim()};
}
module.exports={alterarNome};
