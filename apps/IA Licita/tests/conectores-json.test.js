'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ConectorComprasGov, normalizarContratacaoComprasGov } = require('../backend/lib/compras-gov');
const {
  normalizarItemSebraeScf,
  normalizarItemSestSenat,
  parseDotNetDate,
} = require('../backend/lib/sistema-s');

test('normalizarContratacaoComprasGov normaliza item PNCP 14.133 do Compras.gov.br', () => {
  const item = normalizarContratacaoComprasGov({
    orgaoEntidadeCnpj: '00.394.460/0001-41',
    orgaoEntidadeRazaoSocial: 'MINISTERIO DA GESTAO',
    anoCompraPncp: 2026,
    sequencialCompraPncp: 42,
    numeroCompra: '90042',
    codigoModalidade: 6,
    modalidadeNome: 'Pregão - Eletrônico',
    objetoCompra: 'Contratação de serviços de sustentação TOTVS Protheus',
    valorTotalEstimado: 150000,
    unidadeOrgaoUfSigla: 'DF',
    unidadeOrgaoMunicipioNome: 'Brasília',
    dataPublicacaoPncp: '2026-12-01T10:00:00',
  });
  assert.equal(item.cnpj_orgao, '00394460000141');
  assert.equal(item.uf, 'DF');
  assert.equal(item.valor_estimado, 150000);
  assert.equal(item.url_oficial, 'https://pncp.gov.br/app/editais/00394460000141/2026/42');
  assert.ok(item.canonical_hash.length === 64);
});

test('ConectorComprasGov pagina e deduplica itens', async () => {
  const conector = new ConectorComprasGov({
    httpGet: async (url) => {
      if (url.includes('codigoModalidade=6')) {
        return {
          resultado: [{
            orgaoEntidadeCnpj: '11111111000111',
            anoCompraPncp: 2026,
            sequencialCompraPncp: 1,
            numeroCompra: '10',
            modalidadeNome: 'Pregão',
            objetoCompra: 'Suporte Protheus',
          }],
          paginasRestantes: 0,
        };
      }
      return { resultado: [], paginasRestantes: 0 };
    },
  });
  const { itens } = await conector.coletarIncremental({
    dataInicial: new Date('2026-12-01'),
    dataFinal: new Date('2026-12-02'),
    modalidades: [6, 8],
  });
  assert.equal(itens.length, 1);
  assert.equal(itens[0].numero_processo, '10');
});

test('parseDotNetDate + normalizarItemSebraeScf + normalizarItemSestSenat', () => {
  assert.equal(parseDotNetDate('/Date(1796094000000)/')?.slice(0, 10), '2026-12-01');
  assert.equal(parseDotNetDate('/Date(-62135589600000)/'), null);

  const sebrae = normalizarItemSebraeScf({
    Id: 15800,
    Numero: 'PERP/008-SEBRAE-TO-2026',
    Objeto: 'Organização de eventos corporativos',
    DataPublicacao: '/Date(1796094000000)/',
    LicitacaoModalidade: { Descricao: 'Pregão Eletrônico R. Preços' },
    ZSebrae: { Descricao: 'SEBRAE TOCANTINS', Cnpj: '25089962000190', Cidade: 'PALMAS', Uf: 'TO' },
  });
  assert.equal(sebrae.uf, 'TO');
  assert.equal(sebrae.cnpj_orgao, '25089962000190');
  assert.equal(sebrae.url_oficial, 'https://scf3.sebrae.com.br/PortalCf/Licitacao/Visualizar/15800');

  const sest = normalizarItemSestSenat({
    nCdProcesso: 123,
    sNrEdital: 'PG 069/2026',
    sNmEmpresa: 'SEST SERVICO SOCIAL DO TRANSPORTE',
    sNmModalidade: 'Processo de contratação',
    sNmModalidadeTipo: 'Pregão',
    sDsObjeto: 'Aquisição de equipamentos',
    tDtInicial: '/Date(1796133900000)/',
  });
  assert.equal(sest.numero_processo, 'PG 069/2026');
  assert.equal(sest.esfera, 'Sistema S');
});
