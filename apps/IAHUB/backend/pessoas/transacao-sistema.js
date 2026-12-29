'use strict';

// A escrita no destino só pode ser confirmada depois de registrar no IAHub
// o hash observado dentro da transação. A recuperação toma as mesmas travas.
function comDestinos(bancos, executar) {
  const entrar = i => i === bancos.length ? executar()
    : bancos[i].transaction(() => entrar(i + 1)).immediate();
  return entrar(0);
}

function aplicarComDiario(db, bancos, op, escrever, registrar) {
  comDestinos(bancos, () => db.atomico(() => {
    const depois = escrever();
    const result = db.gravarSql(
      "UPDATE HUB_OperacaoSistema SET depois_hash=? WHERE id=? AND estado='aplicando'", depois, op.id);
    if (result.changes !== 1) throw Object.assign(new Error('Operação alterada.'), {status:409});
  }));
  return db.atomico(() => {
    const [atual] = db.consultar('SELECT estado FROM HUB_OperacaoSistema WHERE id=?', op.id);
    if (atual?.estado === 'aplicando') registrar(op, 'aplicada');
    else if (atual?.estado !== 'aplicada') throw Object.assign(new Error('Confira o resultado da operação.'), {status:409});
    return {operacao:op.id, estado:'aplicada', repetida:false};
  });
}

module.exports = {comDestinos, aplicarComDiario};
