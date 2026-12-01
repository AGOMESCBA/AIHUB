'use strict';

// Avalia uma proposta de configuração híbrida sem gravar dados ou acessar canais.
// O servidor deve obter os fatos de fontes confiáveis e revalidá-los ao salvar.

/** Verifica identificadores textuais não vazios sem espaços nas extremidades. */
function idValido(valor) {
  return typeof valor === 'string' && valor.length > 0 && valor === valor.trim();
}

/**
 * Valida os vínculos pretendidos em uma única empresa: canais institucionais por setor e
 * canais individuais cujo titular é o usuário. empresaId em cada canal é a empresa do vínculo
 * autorizado, não necessariamente a proprietária física; ativo não indica conexão WhatsApp.
 * Não concede autorização de terceiros nem
 * conecta WhatsApp; acesso compartilhado a número individual depende de regra própria.
 * @param {{empresaId:string, usuarioId:string, setores:string[], canais:Array<{
 *   id:string, empresaId:string, tipo:'institucional'|'individual', ativo:boolean,
 *   titularId?:string|null, setores?:string[]}>}} p Fatos do servidor, não do cliente.
 * @returns {{valida:boolean, pendencias:Array<{canalId:string, motivo:string}>}}
 */
function avaliar(p) {
  if (!p || !idValido(p.empresaId) || !idValido(p.usuarioId) || !Array.isArray(p.setores)
    || !Array.isArray(p.canais) || p.setores.some(id => !idValido(id))
    || new Set(p.setores).size !== p.setores.length) throw new TypeError('Configuração inválida.');
  const ids = new Set();
  const pendencias = [];
  for (const canal of p.canais) {
    if (!canal || !idValido(canal.id) || !idValido(canal.empresaId)
      || !['institucional', 'individual'].includes(canal.tipo) || typeof canal.ativo !== 'boolean'
      || ids.has(canal.id)) throw new TypeError('Canal inválido ou repetido.');
    ids.add(canal.id);
    if (canal.tipo === 'institucional' && (!Array.isArray(canal.setores)
      || canal.setores.some(id => !idValido(id)) || new Set(canal.setores).size !== canal.setores.length)) {
      throw new TypeError('Setores do canal inválidos.');
    }
    if (canal.tipo === 'individual' && !idValido(canal.titularId)) throw new TypeError('Titular inválido.');
    if (canal.empresaId !== p.empresaId) pendencias.push({ canalId: canal.id, motivo: 'outra_empresa' });
    if (!canal.ativo) pendencias.push({ canalId: canal.id, motivo: 'canal_inativo' });
    if (canal.tipo === 'institucional' && !canal.setores.some(id => p.setores.includes(id))) {
      pendencias.push({ canalId: canal.id, motivo: 'sem_setor_em_comum' });
    }
    if (canal.tipo === 'individual' && canal.titularId !== p.usuarioId) {
      pendencias.push({ canalId: canal.id, motivo: 'titular_diferente' });
    }
  }
  return { valida: pendencias.length === 0, pendencias };
}

module.exports = { avaliar };
