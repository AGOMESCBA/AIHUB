'use strict';

// Avaliação isolada da proposta de acesso por número. Não substitui autorização do servidor.
// O chamador deve carregar os fatos de fonte confiável e repetir a verificação ao executar a ação.

/** Indica se um identificador é um texto não vazio sem espaços externos. */
function idValido(valor) {
  return typeof valor === 'string' && valor.length > 0 && valor === valor.trim();
}

/**
 * Verifica acesso integral à conversa ou envio por um canal específico. Para enviar, esta
 * proposta conservadora também exige poder ver pelo mesmo canal; a regra final depende de aprovação.
 * Atendimentos compartilhados com acesso limitado e permissões administrativas configuráveis
 * dependem de decisão de produto e não são resolvidos aqui. A função não concede acesso por papel.
 * O vínculo da empresa com o canal, o estado do usuário e os dados dos canais do grupo devem vir
 * do servidor, nunca de dados fornecidos pelo navegador.
 * @param {{empresaId:string, usuarioId:string, usuarioAtivo:boolean, acao:'ver'|'enviar',
 *   conversa:{empresaId:string, tipo:'individual'|'grupo', canalId?:string, canaisParticipantes?:string[]},
 *   canalId?:string, autorizacoes:Array<{empresaId:string, usuarioId:string, canalId:string,
 *     ativa:boolean, empresaVinculada:boolean, podeVer:boolean, podeEnviar:boolean}>}} entrada
 * @returns {boolean} Se a regra proposta autoriza a ação, sem efeitos colaterais.
 */
function permitir(entrada) {
  const p = entrada;
  if (!p || !idValido(p.empresaId) || !idValido(p.usuarioId) || typeof p.usuarioAtivo !== 'boolean'
    || !['ver', 'enviar'].includes(p.acao) || !p.conversa || !idValido(p.conversa.empresaId)
    || !['individual', 'grupo'].includes(p.conversa.tipo) || !Array.isArray(p.autorizacoes)) {
    throw new TypeError('Contexto de permissão inválido.');
  }
  const cv = p.conversa;
  if (cv.tipo === 'individual' && !idValido(cv.canalId)) throw new TypeError('Canal da conversa inválido.');
  if (cv.tipo === 'grupo' && (!Array.isArray(cv.canaisParticipantes) || cv.canaisParticipantes.some(id => !idValido(id)))) {
    throw new TypeError('Canais participantes inválidos.');
  }
  if (p.acao === 'enviar' && !idValido(p.canalId)) throw new TypeError('Canal de envio obrigatório.');
  for (const a of p.autorizacoes) {
    if (!a || !idValido(a.empresaId) || !idValido(a.usuarioId) || !idValido(a.canalId)
      || ['ativa', 'empresaVinculada', 'podeVer', 'podeEnviar'].some(campo => typeof a[campo] !== 'boolean')) {
      throw new TypeError('Autorização inválida.');
    }
  }
  if (!p.usuarioAtivo || cv.empresaId !== p.empresaId) return false;
  const canais = cv.tipo === 'individual' ? [cv.canalId] : cv.canaisParticipantes;
  if (p.acao === 'enviar' && !canais.includes(p.canalId)) return false;
  return p.autorizacoes.some(a => a.empresaId === p.empresaId && a.usuarioId === p.usuarioId
    && a.ativa && a.empresaVinculada && canais.includes(a.canalId)
    && (p.acao === 'ver' ? a.podeVer : a.canalId === p.canalId && a.podeVer && a.podeEnviar));
}

module.exports = { permitir };
