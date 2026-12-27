'use strict';
// Consultas prontas da Central: validação, endereço montado, chave por empresa e porta de entrada. Sem rede.
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const Database = require('better-sqlite3');
const raiz = path.join(__dirname, '..', 'apps', 'IAHUB', 'backend');
const db = new Database(':memory:');
const f = require.resolve(path.join(raiz, 'platform-store'));
require.cache[f] = { id: f, filename: f, loaded: true, exports: { getDB: () => db, getSearchConfig: (e) => (e === 1 ? { serperApiKey: 'chave-um' } : null) } };
const { PRONTAS, preparar } = require(path.join(raiz, 'central-apis', 'apis-prontas'));
const executor = require(path.join(raiz, 'central-apis', 'executor'));
const { APIS } = require(path.join(raiz, 'central-apis', 'catalogo'));
const lib = require('../packages/integracoes');
const caminho = (id, dados) => preparar(id, 1, dados).def.caminho;

test('todas estão no catálogo como públicas e são só leitura', () => {
  assert.equal(Object.keys(PRONTAS).length, 6);
  for (const id of Object.keys(PRONTAS)) {
    const a = APIS.find(x => x.id === id);
    assert.ok(a.publica.sim && a.pronta, id);
    assert.equal(preparar(id, 1, PRONTAS[id].exemplo).def.leitura, true);
    assert.ok(executor.ehNativa(id));
  }
  assert.equal(APIS.find(a => a.id === 'busca-bing').publica.sim, false);
});

test('datas, padrões e nomes de campo são traduzidos para cada fonte', () => {
  const p = { data_inicial: '2026-12-01', data_final: '2026-12-24' };
  assert.match(caminho('pub-ptax', { moeda: 'eur', ...p }), /@moeda=%27EUR%27&@dataInicial=%2712-01-2026%27&@dataFinalCotacao=%2712-24-2026%27/);
  assert.match(caminho('pub-pncp', { ...p, uf: 'mt' }), /dataInicial=20261201&dataFinal=20261224&codigoModalidadeContratacao=6&uf=MT&pagina=1&tamanhoPagina=20$/);
  assert.match(caminho('pub-comprasgov', p), /dataPublicacaoPncpInicial=2026-12-01&dataPublicacaoPncpFinal=2026-12-24&codigoModalidade=5$/);
  assert.equal(caminho('pub-moedas', { moeda: 'usd' }), '/json/last/USD-BRL');
});

test('dado errado é recusado com explicação antes de qualquer chamada', () => {
  for (const [id, dados, msg] of [
    ['pub-clima', { latitude: 1 }, /longitude/], ['pub-moedas', { moeda: '../x' }, /sigla/], ['pub-moedas', {}, /Informe "moeda"/],
    ['pub-ptax', { data_inicial: '2026-02-30' }, /data no formato/], ['pub-pncp', { data_inicial: '2026-01-01', data_final: '2026-12-01' }, /31 dias/],
    ['pub-pncp', { data_inicial: '2026-12-02', data_final: '2026-12-01' }, /depois/], ['pub-pncp', { quantidade: 500 }, /10 a 50/],
    ['pub-ptax', { url: 'http://x' }, /Campo desconhecido/], ['busca-serper', { busca: ' ' }, /Informe "busca"/],
  ]) assert.throws(() => preparar(id, 1, dados), (e) => e.status === 400 && msg.test(e.message), id);
});

test('Google: usa a chave da empresa, só no cabeçalho, e recusa empresa sem chave', async () => {
  const original = lib.enviar, vistas = [];
  lib.enviar = async (c) => { vistas.push(c); return { ok: true, status: 200, corpo: '{}', ms: 1 }; };
  try {
    await executor.executar({ api: 'busca-serper', empresaId: 1, dados: { busca: 'nota "fiscal"\n539' }, origem: 'teste' });
    await assert.rejects(executor.executar({ api: 'busca-serper', empresaId: 2, dados: { busca: 'x' }, origem: 'teste' }), /chave do Serper/);
  } finally { lib.enviar = original; }
  assert.equal(vistas.length, 1);
  const c = vistas[0], tudo = JSON.stringify(c);
  assert.ok(tudo.includes('chave-um') && !String(c.url).includes('chave-um'));
  assert.deepEqual(JSON.parse(c.corpo ?? c.body), { q: 'nota "fiscal"\n539', num: 5 });
});
