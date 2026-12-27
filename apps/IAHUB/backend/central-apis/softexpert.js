'use strict';

// As 11 operações do SoftExpert na Central, para uso de qualquer sistema. Endereço e chave: Parâmetros
// da empresa ou, em branco, os que a Jaade e o IA Recruit já usam (softexpert-conexao). Gravar exige o parâmetro ligado; sistema de fora só alcança o que está nas listas dele.
const se = require('../../../../packages/softexpert');
const PREFIXO = 'se-';
const ONDE = 'IA Gestão › Parâmetros › SoftExpert';
const erro = (mensagem, status = 400) => Object.assign(new Error(mensagem), { status });

const operacao = (api) => String(api || '').slice(PREFIXO.length);
const eh = (api) => String(api || '').startsWith(PREFIXO) && Object.hasOwn(se.OPERACOES, operacao(api));
const leitura = (api) => !!se.OPERACOES[operacao(api)].leitura;

/** Listas que o administrador preenche para um sistema de fora. Usuário é a única opcional. */
const LISTAS = { processo: 'Processos', entidade: 'Formulários', grade: 'Grades', atividade: 'Atividades', tabela: 'Tabelas', campos: 'Campos', usuario: 'Matrículas' };
function listasDe(api) {
  if (!eh(api)) return [];
  const d = se.OPERACOES[operacao(api)].dados;
  return Object.keys(LISTAS).filter(k => d.includes(k) || (k === 'campos' && d.includes('linhas'))).map(id => ({ id, nome: LISTAS[id], obrigatoria: id !== 'usuario' && !(id === 'atividade' && operacao(api) === 'newComment') }));
}
/** Devolve o motivo da recusa, ou null. O que não está na lista é recusado. */
function foraDaLista(api, dados, permitidos = {}) {
  for (const l of listasDe(api)) {
    const aceitos = new Set((permitidos[l.id] || []).map(x => x.toLowerCase()));
    let usados;
    if (l.id === 'campos') {
      usados = [...(Array.isArray(dados.campos) ? dados.campos.map(c => c?.campo) : []), ...(Array.isArray(dados.linhas) ? dados.linhas.flatMap(x => Object.keys(x || {})) : []), ...(dados.arquivo && typeof dados.arquivo === 'object' ? [dados.arquivo.campo] : [])];
    } else usados = dados[l.id] === undefined || dados[l.id] === '' || dados[l.id] === null ? [] : [dados[l.id]];
    const ruim = usados.find(u => !aceitos.has(String(u ?? '').trim().toLowerCase()));
    if (ruim !== undefined) return `Este sistema não pode usar "${String(ruim ?? '').slice(0, 60)}" em "${l.id}".`;
  }
  return null;
}

const _conexao = (empresaId) => require('./softexpert-conexao').conexao(empresaId);

/** Mostra a chamada, com a chave escondida. Não envia. */
function previa(api, empresaId, dados) {
  const c = _conexao(empresaId);
  const p = se.chamada({ origem: c.origem || 'https://endereco-nao-cadastrado', chave: '••••••', autenticacao: c.autenticacao, operacao: operacao(api), dados });
  return { ...p, faltando: [...(c.origem ? [] : ['segredo.endereço do SoftExpert']), ...(c.chave ? [] : ['segredo.chave do SoftExpert'])] };
}

async function executar(api, empresaId, dados, { timeoutMs } = {}) {
  const c = _conexao(empresaId), so = leitura(api);
  const xml = se.chamada({ ...c, origem: c.origem || 'https://x', operacao: operacao(api), dados }); // dado errado é recusado antes de tudo
  if (!c.origem || !c.chave) throw erro(c.ambigua || `Cadastre o endereço e a chave em ${ONDE}.`, 409);
  if (!so && !c.gravacao) throw erro(`A gravação no SoftExpert está desligada para esta empresa. Ligue em ${ONDE}.`, 409);
  const r = await se.enviar(xml, { leitura: so, timeoutMs });
  return { r, servidor: new URL(xml.url).host, segredos: { chave: c.chave } };
}

module.exports = { eh, leitura, listasDe, foraDaLista, previa, executar, IDS: Object.keys(se.OPERACOES).map(o => PREFIXO + o) };
