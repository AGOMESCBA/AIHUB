// Jaade no PA: serviços (DYNSERVICOS.SERVICO) marcados na tela que levam o
// chamado direto como IA-RESPONDIDO, sem pedido de informação ao cliente
// (pedido do usuário, 2026-12-07). O chamado traz o nome do serviço em
// DYNITSM.SERVICOS; a comparação é pelo nome inteiro, ignorando só acento,
// maiúsculas, espaços e pontuação: nunca por pedaço de palavra, para um
// serviço novo no SoftExpert não entrar sem alguém marcar.

const MAX_SERVICOS = 300;
const MAX_TAMANHO = 200;

/** Chave de comparação do nome: "Dúvidas  Sistêmicas." → "duvidas sistemicas". */
function chaveServico(nome) {
  return String(nome ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Lista gravada (JSON ou array) → nomes limpos, sem repetidos pela chave. */
function listaServicos(valor) {
  let lista = valor;
  if (typeof valor === 'string') { try { lista = JSON.parse(valor); } catch (_) { lista = []; } }
  const vistas = new Set();
  const saida = [];
  for (const item of Array.isArray(lista) ? lista : []) {
    const nome = String(item ?? '').replace(/\s+/g, ' ').trim();
    const chave = chaveServico(nome);
    if (!chave || vistas.has(chave)) continue;
    vistas.add(chave);
    saida.push(nome);
  }
  return saida;
}

/** Validação de quem salva: lança erro 400 com mensagem para a tela. */
function validarServicos(valor) {
  if (valor !== null && !Array.isArray(valor)) throw Object.assign(new Error('Serviços direto como IA-RESPONDIDO: lista inválida.'), { status: 400 });
  const lista = listaServicos(valor || []);
  if (lista.length > MAX_SERVICOS) throw Object.assign(new Error(`Serviços direto como IA-RESPONDIDO: no máximo ${MAX_SERVICOS}.`), { status: 400 });
  if (lista.some(n => n.length > MAX_TAMANHO)) throw Object.assign(new Error(`Serviços direto como IA-RESPONDIDO: nome com mais de ${MAX_TAMANHO} letras.`), { status: 400 });
  return lista;
}

/** Nome marcado igual ao Serviço do chamado, ou null. */
function servicoMarcado(servico, marcados) {
  const chave = chaveServico(servico);
  if (!chave) return null;
  return listaServicos(marcados).find(n => chaveServico(n) === chave) || null;
}

module.exports = { chaveServico, listaServicos, validarServicos, servicoMarcado, MAX_SERVICOS };
