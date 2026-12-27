'use strict';

// Limites de uso do IAHub, configurados em Central de APIs › Acessos. Nada fixo: o valor daqui é só o
// padrão. Lidos também pelo processo do IA Talk. Sem banco ou sem tabela, vale o padrão.
const platform = require('../platform-store');

const LIMITES = {
  padrao_minuto: { padrao: 120, min: 1, max: 100000, semLimite: true, nome: 'Novo sistema: chamadas por minuto', ajuda: 'Sugestão ao cadastrar um sistema.' },
  padrao_dia: { padrao: 5000, min: 1, max: 10000000, semLimite: true, nome: 'Novo sistema: chamadas por dia', ajuda: 'Sugestão ao cadastrar um sistema.' },
  padrao_ia_dia: { padrao: 200000, min: 1000, max: 1000000000, nome: 'Novo sistema: tokens de IA por dia', ajuda: 'Sugestão ao cadastrar um sistema. Mil tokens são cerca de 700 palavras, somando pergunta e resposta.' },
  ia_entrada: { padrao: 60000, min: 1000, max: 500000, nome: 'IA: letras por pergunta', ajuda: 'Tamanho máximo do texto que um sistema envia à IA.' },
  ia_saida: { padrao: 2000, min: 16, max: 16000, nome: 'IA: tokens por resposta', ajuda: 'Tamanho máximo da resposta da IA.' },
  audio_mb: { padrao: 5, min: 1, max: 7, nome: 'Áudio para transcrever, em MB', ajuda: 'Tamanho máximo de cada áudio.' },
  arquivo_mb: { padrao: 10, min: 1, max: 50, nome: 'Arquivo de chamado, em MB', ajuda: 'Tamanho máximo de cada arquivo entregue.' },
  consulta_linhas: { padrao: 1000, min: 1, max: 49999, nome: 'Linhas por consulta ao cliente', ajuda: 'Vale para as consultas prontas e para o IA Command.' },
  iahub_minuto: { padrao: 500, min: 100, max: 100000, nome: 'IAHub: pedidos por minuto, por endereço de internet', ajuda: 'Vale para telas e para a porta de entrada. Pessoas da mesma empresa costumam sair pelo mesmo endereço.' },
  talk_minuto: { padrao: 120, min: 10, max: 100000, nome: 'API do IA Talk: pedidos por minuto, por token', ajuda: 'Vale para cada aplicação que usa a API do IA Talk.' },
  talk_ip_minuto: { padrao: 600, min: 100, max: 100000, nome: 'IA Talk: pedidos por minuto, por endereço de internet', ajuda: 'Vale para telas e API do IA Talk.' },
};
const VALIDADE_MS = 15000;
let lidos = {}, lidoEm = 0;

/** null = sem limite. Relê a cada 15 s: a mudança vale sem reiniciar. */
function valor(chave) {
  if (Date.now() - lidoEm > VALIDADE_MS) {
    lidoEm = Date.now();
    try { lidos = Object.fromEntries(platform.getDB().prepare('SELECT chave, valor FROM central_apis_config').all().map(l => [l.chave, l.valor])); } catch { /* fica o último lido ou o padrão */ }
  }
  const l = LIMITES[chave], v = lidos[chave];
  if (v === undefined) return l.padrao;
  if (v === null && l.semLimite) return null;
  return Number.isInteger(v) && v >= l.min && v <= l.max ? v : l.padrao;
}
const esquecer = () => { lidoEm = 0; };

function conferir(chave, v) {
  const l = LIMITES[chave];
  if (v === null && l.semLimite) return null;
  if (!Number.isInteger(v) || v < l.min || v > l.max) throw Object.assign(new Error(`${l.nome}: informe de ${l.min.toLocaleString('pt-BR')} a ${l.max.toLocaleString('pt-BR')}.`), { status: 400 });
  return v;
}

module.exports = { LIMITES, valor, conferir, esquecer };
