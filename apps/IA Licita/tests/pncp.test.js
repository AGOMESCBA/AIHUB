'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizarContratacaoPncp,
  detectarRetificacao,
  ConectorPncp,
} = require('../backend/lib/pncp');

test('normalizarContratacaoPncp gera canonical_hash determinístico', () => {
  const bruto = {
    orgaoEntidade: { cnpj: '12.345.678/0001-99', razaoSocial: 'Órgão Exemplo' },
    unidadeOrgao: { ufSigla: 'DF', codigoIbge: '5300108', municipioNome: 'Brasília' },
    numeroCompra: '001',
    anoCompra: 2026,
    sequencialCompra: 15,
    modalidadeNome: 'Pregão Eletrônico',
    objetoCompra: 'Sustentação ERP Protheus',
    valorTotalEstimado: 250000,
  };
  const a = normalizarContratacaoPncp(bruto);
  const b = normalizarContratacaoPncp(bruto);
  assert.equal(a.canonical_hash, b.canonical_hash);
  assert.equal(a.canonical_hash.length, 64);
  assert.equal(a.uf, 'DF');
  assert.equal(a.url_oficial, 'https://pncp.gov.br/app/editais/12345678000199/2026/15');
});

test('detectarRetificacao identifica mudança de data de abertura', () => {
  const ret = detectarRetificacao(
    { data_abertura: '2026-12-10T10:00:00Z', valor_estimado: 1000, objeto_normalizado: 'abc' },
    { data_abertura: '2026-12-15T10:00:00Z', valor_estimado: 1000, objeto_normalizado: 'abc' }
  );
  assert.equal(ret.retificado, true);
  assert.deepEqual(ret.alteracoes, ['data_abertura']);
});

test('ConectorPncp coleta páginas e normaliza itens', async () => {
  const mockFetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        totalPaginas: 1,
        data: [
          {
            orgaoEntidade: { cnpj: '00000000000191', razaoSocial: 'Banco Teste' },
            unidadeOrgao: { ufSigla: 'GO' },
            numeroCompra: '10',
            anoCompra: 2026,
            modalidadeNome: 'Pregão Eletrônico',
            objetoCompra: 'Consultoria SoftExpert BPMS',
          },
        ],
      };
    },
  });

  const conector = new ConectorPncp({ fetchFn: mockFetch });
  const res = await conector.coletarIncremental({
    dataInicial: new Date('2026-12-01'),
    dataFinal: new Date('2026-12-01'),
  });
  assert.equal(res.itens.length, 1);
  assert.equal(res.itens[0].uf, 'GO');
});
