'use strict';

// Consultas prontas da Central: qualquer sistema usa, sem cadastrar conexão. Só leitura, endereço
// fixo no código e campos conferidos antes de sair. Sistemas do IAHub chamam por executor.executar;
// os de fora, pela porta de entrada (POST /api/central/v1/{id}), com o token do próprio sistema.
const erro = (mensagem, status = 400) => Object.assign(new Error(mensagem), { status });
const DIA = 86400000;

const texto = (nome, v, { padrao, max = 200 } = {}) => {
  const t = String(v ?? '').trim() || padrao;
  if (!t) throw erro(`Informe "${nome}".`);
  if (t.length > max) throw erro(`"${nome}" aceita até ${max} caracteres.`);
  return t;
};
const inteiro = (nome, v, { padrao, min, max }) => {
  const n = v === undefined || v === null || v === '' ? padrao : Number(v);
  if (n === undefined) throw erro(`Informe "${nome}".`);
  if (!Number.isInteger(n) || n < min || n > max) throw erro(`"${nome}" precisa ser um número inteiro de ${min} a ${max}.`);
  return n;
};
const coordenada = (nome, v, limite) => {
  const n = v === undefined || v === null || v === '' ? NaN : Number(v);
  if (!Number.isFinite(n) || Math.abs(n) > limite) throw erro(`Informe "${nome}" entre -${limite} e ${limite}.`);
  return n;
};
const moeda = (nome, v, padrao) => {
  const m = texto(nome, v, { padrao }).toUpperCase();
  if (!/^[A-Z]{3,5}$/.test(m)) throw erro(`"${nome}" precisa ser uma sigla, como USD ou EUR.`);
  return m;
};
const hoje = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
const data = (nome, v, padrao) => {
  const d = texto(nome, v, { padrao });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d) throw erro(`"${nome}" precisa ser uma data no formato AAAA-MM-DD.`);
  return d;
};
/** Período pedido; sem datas, os últimos dias. Limitado para não sobrecarregar a fonte. */
function periodo(d, { diasPadrao, maximo }) {
  const fim = data('data_final', d.data_final, hoje());
  const ini = data('data_inicial', d.data_inicial, new Date(Date.parse(fim) - diasPadrao * DIA).toISOString().slice(0, 10));
  const dias = (Date.parse(fim) - Date.parse(ini)) / DIA;
  if (dias < 0) throw erro('"data_inicial" não pode ser depois de "data_final".');
  if (dias > maximo) throw erro(`O período vai até ${maximo} dias.`);
  return { ini, fim };
}
const uf = (v) => {
  if (v === undefined || v === null || v === '') return '';
  const u = String(v).trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(u)) throw erro('"uf" precisa ter duas letras, como MT.');
  return u;
};
const busca = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '')).toString();
const get = (caminho) => ({ metodo: 'GET', formato: 'nenhum', caminho, cabecalhos: [] });
const campo = (nome, tipo, obrigatorio, descricao) => ({ nome, tipo, obrigatorio, descricao });
const PERIODO = [campo('data_inicial', 'data', false, 'AAAA-MM-DD.'), campo('data_final', 'data', false, 'AAAA-MM-DD. Vazio: hoje.')];
const PAGINA = [campo('uf', 'texto', false, 'Sigla do estado. Vazio: todos.'), campo('pagina', 'número', false, 'Vazio: 1.'), campo('quantidade', 'número', false, 'Itens por página, de 10 a 50. Vazio: 20.')];

const PRONTAS = {
  'pub-ptax': {
    base: 'https://olinda.bcb.gov.br',
    campos: [campo('moeda', 'texto', false, 'Sigla. Vazio: USD.'), ...PERIODO], exemplo: { moeda: 'USD' },
    nota: 'Sem datas, traz os últimos 8 dias. Período de até 31 dias. Fim de semana e feriado não têm cotação.',
    montar(d) {
      const { ini, fim } = periodo(d, { diasPadrao: 8, maximo: 31 }), bc = (x) => `${x.slice(5)}-${x.slice(0, 4)}`;
      return get(`/olinda/servico/PTAX/versao/v1/odata/CotacaoMoedaPeriodo(moeda=@moeda,dataInicial=@dataInicial,dataFinalCotacao=@dataFinalCotacao)?@moeda=%27${moeda('moeda', d.moeda, 'USD')}%27&@dataInicial=%27${bc(ini)}%27&@dataFinalCotacao=%27${bc(fim)}%27&$format=json&$top=500`);
    },
  },
  'pub-moedas': {
    base: 'https://economia.awesomeapi.com.br',
    campos: [campo('moeda', 'texto', true, 'Sigla da moeda. Ex.: USD.'), campo('para', 'texto', false, 'Moeda de destino. Vazio: BRL.')], exemplo: { moeda: 'USD' },
    nota: 'Cotação do momento, comercial. Para valor oficial, use a do Banco Central.',
    montar: (d) => get(`/json/last/${moeda('moeda', d.moeda)}-${moeda('para', d.para, 'BRL')}`),
  },
  'pub-clima': {
    base: 'https://api.open-meteo.com',
    campos: [campo('latitude', 'número', true, 'Ex.: -15.6.'), campo('longitude', 'número', true, 'Ex.: -56.1.')], exemplo: { latitude: -15.6, longitude: -56.1 },
    nota: 'Traz o tempo de agora: temperatura, umidade, chuva e código do tempo.',
    montar: (d) => get(`/v1/forecast?${busca({ latitude: coordenada('latitude', d.latitude, 90), longitude: coordenada('longitude', d.longitude, 180), current: 'temperature_2m,relative_humidity_2m,precipitation,weather_code', timezone: 'auto' })}`),
  },
  'pub-pncp': {
    base: 'https://pncp.gov.br',
    campos: [...PERIODO, campo('modalidade', 'número', false, 'Código do PNCP. Vazio: 6, Pregão eletrônico.'), ...PAGINA], exemplo: { modalidade: 6, uf: 'MT' },
    nota: 'Sem datas, traz os últimos 7 dias. Período de até 31 dias.',
    montar(d) {
      const { ini, fim } = periodo(d, { diasPadrao: 7, maximo: 31 });
      return get(`/api/consulta/v1/contratacoes/publicacao?${busca({ dataInicial: ini.replaceAll('-', ''), dataFinal: fim.replaceAll('-', ''), codigoModalidadeContratacao: inteiro('modalidade', d.modalidade, { padrao: 6, min: 1, max: 99 }), uf: uf(d.uf), pagina: inteiro('pagina', d.pagina, { padrao: 1, min: 1, max: 10000 }), tamanhoPagina: inteiro('quantidade', d.quantidade, { padrao: 20, min: 10, max: 50 }) })}`);
    },
  },
  'pub-comprasgov': {
    base: 'https://dadosabertos.compras.gov.br',
    campos: [...PERIODO, campo('modalidade', 'número', false, 'Código do Compras.gov, diferente do PNCP. Vazio: 5, Pregão.'), ...PAGINA], exemplo: { modalidade: 5, uf: 'MT' },
    nota: 'Sem datas, traz os últimos 7 dias. Período de até 31 dias.',
    montar(d) {
      const { ini, fim } = periodo(d, { diasPadrao: 7, maximo: 31 });
      return get(`/modulo-contratacoes/1_consultarContratacoes_PNCP_14133?${busca({ pagina: inteiro('pagina', d.pagina, { padrao: 1, min: 1, max: 10000 }), tamanhoPagina: inteiro('quantidade', d.quantidade, { padrao: 20, min: 10, max: 50 }), dataPublicacaoPncpInicial: ini, dataPublicacaoPncpFinal: fim, codigoModalidade: inteiro('modalidade', d.modalidade, { padrao: 5, min: 1, max: 99 }), unidadeOrgaoUfSigla: uf(d.uf) })}`);
    },
  },
  'busca-serper': {
    base: 'https://google.serper.dev',
    campos: [campo('busca', 'texto', true, 'O que pesquisar.'), campo('quantidade', 'número', false, 'De 1 a 20 resultados. Vazio: 5.')], exemplo: { busca: 'rejeição 539 nfe', quantidade: 5 },
    nota: 'Usa a chave do Serper da empresa e gasta crédito dela. Defina um limite por dia para cada sistema.',
    semSegredo: 'Cadastre a chave do Serper em IA Gestão › IAHub Platform › Pesquisa.',
    segredos: (empresaId) => ({ chave: require('../platform-store').getSearchConfig(empresaId)?.serperApiKey || '' }),
    montar: (d) => ({
      metodo: 'POST', formato: 'json', caminho: '/search', cabecalhos: [{ nome: 'X-API-KEY', valor: '{{segredo.chave}}' }], corpo: '{"q":"{{busca}}","num":{{quantidade}}}',
      dados: { busca: texto('busca', d.busca), quantidade: inteiro('quantidade', d.quantidade, { padrao: 5, min: 1, max: 20 }) },
    }),
  },
};

const ehPronta = (id) => Object.hasOwn(PRONTAS, id);

/** Confere os dados e devolve o que o executor precisa para montar a chamada. */
function preparar(id, empresaId, dados = {}) {
  const p = PRONTAS[id], extra = Object.keys(dados).find(k => !p.campos.some(c => c.nome === k));
  if (extra) throw erro(`Campo desconhecido: "${extra}". Use: ${p.campos.map(c => c.nome).join(', ')}.`);
  const { dados: prontos = {}, ...def } = p.montar(dados);
  return { def: { ...def, leitura: true }, base: p.base, segredos: p.segredos ? p.segredos(empresaId) : {}, interno: false, dica: p.semSegredo || '', dados: prontos };
}

module.exports = { PRONTAS, ehPronta, preparar };
