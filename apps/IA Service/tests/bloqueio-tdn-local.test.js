'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const safeFetch = require('../backend/services/safe-web-fetch-service');
const technicalResearch = require('../backend/services/technical-research-service');
const buscaFontes = require('../backend/services/noticias-busca-fontes-service');

function comEnvTdn(valor, fn) {
  const anterior = process.env.IA_SERVICE_BLOQUEAR_TDN;
  if (valor === undefined) delete process.env.IA_SERVICE_BLOQUEAR_TDN;
  else process.env.IA_SERVICE_BLOQUEAR_TDN = valor;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (anterior === undefined) delete process.env.IA_SERVICE_BLOQUEAR_TDN;
      else process.env.IA_SERVICE_BLOQUEAR_TDN = anterior;
    });
}

test('IA_SERVICE_BLOQUEAR_TDN=1 bloqueia fetchTextoSeguro e resolverRedirectFinal para tdn.totvs.com', async () => {
  await comEnvTdn('1', async () => {
    assert.equal(safeFetch.isTdnBloqueadoLocalmente(), true);
    await assert.rejects(
      () => safeFetch.validarUrlSegura('https://tdn.totvs.com/pages/viewpage.action?pageId=680260500'),
      /IA_SERVICE_BLOQUEAR_TDN=1/
    );
    await assert.rejects(
      () => safeFetch.fetchTextoSeguro('https://tdn.totvs.com/display/tec/'),
      /IA_SERVICE_BLOQUEAR_TDN=1/
    );
    await assert.rejects(
      () => safeFetch.resolverRedirectFinal('https://sub.tdn.totvs.com/teste'),
      /IA_SERVICE_BLOQUEAR_TDN=1/
    );
  });
});

test('IA_SERVICE_BLOQUEAR_TDN=1 omite consultas site:tdn.totvs.com na pesquisa e na busca de fontes', async () => {
  await comEnvTdn('1', async () => {
    const plano = technicalResearch.montarConsultas({
      chamado: { produto: 'TOTVS Protheus', titulo: 'Erro MATA410 ADVPL' },
      texto: 'Protheus erro MATA410 ADVPL',
    });
    assert.ok(plano.consultas.length > 0);
    assert.equal(plano.consultas.some(c => /tdn\.totvs\.com/i.test(c)), false);

    const fontes = buscaFontes.consultasPorSistema('TOTVS Protheus');
    assert.equal(fontes.some(c => /tdn\.totvs\.com/i.test(c)), false);
  });

  await comEnvTdn('0', async () => {
    assert.equal(safeFetch.isTdnBloqueadoLocalmente(), false);
    const plano = technicalResearch.montarConsultas({
      chamado: { produto: 'TOTVS Protheus', titulo: 'Erro MATA410 ADVPL' },
      texto: 'Protheus erro MATA410 ADVPL',
    });
    assert.equal(plano.consultas.some(c => /site:tdn\.totvs\.com/i.test(c)), true);

    const fontes = buscaFontes.consultasPorSistema('TOTVS Protheus');
    assert.equal(fontes.some(c => /site:tdn\.totvs\.com/i.test(c)), true);
  });
});

test('IAHUB_JOBS_DESABILITAR_AGENDAMENTOS=1 impede disparo de jobs agendados no supervisor', async () => {
  const { Supervisor } = require('../../../modules/jobs/supervisor');
  const anterior = process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS;
  process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS = '1';
  let listou = false;
  try {
    const fakeSup = {
      catalogo: { listar: () => { listou = true; return []; } },
    };
    await Supervisor.prototype._agendados.call(fakeSup, new Date(), {});
    assert.equal(listou, false);
  } finally {
    if (anterior === undefined) delete process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS;
    else process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS = anterior;
  }
});
