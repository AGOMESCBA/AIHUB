'use strict';

// IDs públicos aleatórios com prefixo por tipo (nunca sequenciais): quem vê
// "cn_..." num log sabe que é um canal, e não dá para adivinhar o próximo.

const crypto = require('crypto');

const PREFIXOS = Object.freeze({
  empresa: 'emp',
  usuario: 'usr',
  membro: 'mbr',
  aplicacao: 'app',
  token: 'tok',
  canal: 'cn',
  conversa: 'cv',
  item: 'itm',
  setor: 'set',
  contato: 'ct',
  resposta_rapida: 'rr',
  retorno: 'rt',
  mensagem: 'msg',
  anexo: 'anx',
  midia: 'md',
  evento: 'evt',
  auditoria: 'aud',
  desafio: 'dsf',
  sessao: 'ses',
  link: 'lnk',
  participante: 'gpt',
  ocorrencia: 'oco',
  limpeza: 'lmp',
  // Mensageria (contratos §17).
  lista: 'lst',
  lote: 'lt',
  lote_item: 'lti',
  modelo: 'mdl',
  grupo_api_aut: 'gaa',
  // Jaade F06.2 (migração 27): transferência pedida pela automação.
  transferencia: 'trf',
});

function novoId(tipo) {
  const prefixo = PREFIXOS[tipo];
  if (!prefixo) throw new Error(`Tipo de ID desconhecido: ${tipo}`);
  return `${prefixo}_${crypto.randomBytes(12).toString('base64url')}`;
}

function agora() {
  return new Date().toISOString();
}

module.exports = { PREFIXOS, novoId, agora };
