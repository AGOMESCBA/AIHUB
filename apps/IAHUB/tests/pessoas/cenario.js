const amostra = require('./amostra');
const {prever,chave} = require('../../backend/pessoas/previa');

// Relações estipuladas pelo gabarito, independentes de qualquer comparação de campos.
function fontes(quantidade) {
  return amostra(quantidade).map((base,i)=>{
  const provas=new Map();
  if(i===0) {
    const referencias = {
      'ficha-a':[0,1,2,3], 'ficha-b':[5,6,7,8], 'ficha-c':[9,10,11],
      'ficha-d':[12,13,14,15], 'ficha-e':[16,17,18], 'ficha-f':[19,20,21,22],
      'ficha-g':[23,24,25]
    };
    for(const [pessoa,indices] of Object.entries(referencias))
      for(const n of indices) provas.set(chave(base.registros[n]),
        {pessoa,justificativa:'Relação explícita da amostra '+pessoa,versao:1});
  }
  return {base,provas,indisponiveis:[]};
  });
}
module.exports = fontes().map(({base,provas})=>prever(base,provas));
module.exports.fontes = fontes;
