// Endereço de quem está entrando, usado nos limites do login.
// O X-Forwarded-For pode vir preenchido por quem chama: só vale quando a conexão chega do proxy desta
// máquina (IIS/Nginx), e só o último endereço, que é o que o próprio proxy acrescentou.
// O IIS (ARR) pode mandar o endereço com a porta, que muda a cada conexão: ela é retirada.
function normalizar(valor) {
  const v = String(valor || '').trim();
  const m = v.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/) || v.match(/^\[([^\]]+)\](?::\d+)?$/);
  return (m ? m[1] : v).replace(/^::ffff:/i, '');
}
const daMaquina = (ip) => ip === '::1' || /^127\./.test(ip);

function ipDoCliente(req) {
  const conexao = normalizar(req.socket?.remoteAddress);
  if (!daMaquina(conexao)) return conexao || 'desconhecido';
  const lista = String(req.headers['x-forwarded-for'] || '').split(',').map(normalizar).filter(Boolean);
  while (lista.length && daMaquina(lista.at(-1))) lista.pop();
  return lista.at(-1) || conexao;
}

module.exports = { ipDoCliente };
