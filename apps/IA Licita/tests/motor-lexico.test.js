'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizarTexto, avaliarPerfil } = require('../backend/lib/motor-lexico');

const perfilPadrao = {
  ativo: true,
  abrangencia_nacional: true,
  ufs: [],
  modalidades: ['Pregão Eletrônico'],
  valor_minimo: 50000,
  valor_maximo: 2000000,
  aceitar_valor_sigiloso: true,
  prazo_minimo_horas: 24,
  regras_lexicas: {
    obrigatorios: ['protheus|totvs|advpl'],
    desejaveis: [
      { termo: 'sustentacao', peso: 8 },
      { termo: 'horas tecnicas', peso: 6 },
    ],
    exclusoes: ['impressora', 'aquisicao de computadores'],
    score_minimo_ia: 15,
  },
};

test('normalizarTexto remove acentos e normaliza espaços', () => {
  assert.equal(normalizarTexto('  Sustentação   Técnica  TOTVS  '), 'sustentacao tecnica totvs');
});

test('aprova edital aderente e soma pesos desejáveis', () => {
  const futuro = new Date(Date.now() + 72 * 3600 * 1000).toISOString();
  const edital = {
    uf: 'MT',
    modalidade: 'Pregão Eletrônico',
    objeto: 'Contratação de sustentação e horas técnicas para ERP TOTVS Protheus.',
    razao_social_orgao: 'Prefeitura Teste',
    valor_estimado: 300000,
    data_abertura: futuro,
  };
  const res = avaliarPerfil(edital, perfilPadrao);
  assert.equal(res.aprovado, true);
  assert.equal(res.lexical_score, 24); // 10 obrigatório + 8 + 6
  assert.ok(res.matched_terms.includes('sustentacao'));
});

test('descarta imediatamente quando contém termo de exclusão', () => {
  const edital = {
    uf: 'SP',
    modalidade: 'Pregão Eletrônico',
    objeto: 'Aquisição de impressora e servidor para rodar TOTVS Protheus.',
    valor_estimado: 100000,
  };
  const res = avaliarPerfil(edital, perfilPadrao);
  assert.equal(res.aprovado, false);
  assert.equal(res.motivo_descarte, 'termo_exclusao:impressora');
});

test('respeita abrangência por UF quando abrangencia_nacional=false', () => {
  const perfilRegional = { ...perfilPadrao, abrangencia_nacional: false, ufs: ['MT', 'RO'] };
  const editalSp = {
    uf: 'SP',
    modalidade: 'Pregão Eletrônico',
    objeto: 'Sustentação Protheus horas técnicas',
    valor_estimado: 100000,
  };
  const res = avaliarPerfil(editalSp, perfilRegional);
  assert.equal(res.aprovado, false);
  assert.equal(res.motivo_descarte, 'fora_da_abrangencia_geografica');
});
