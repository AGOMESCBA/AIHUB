'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { diagnosticarErroColeta } = require('../backend/lib/diagnostico-erro');

test('diagnosticarErroColeta classifica SSL/TLS com resumo amigável e detalhe técnico', () => {
  const err = new Error('write EPROTO F0490000:error:0A000410:SSL routines:ssl3_read_bytes:ssl/tls alert handshake failure');
  const d = diagnosticarErroColeta(err, {
    fonte: { codigo: 'querido_diario', tipo: 'api' },
    url: 'https://api.queridodiario.ok.org.br/api',
  });
  assert.equal(d.categoria, 'ssl_tls');
  assert.match(d.resumoUsuario, /SSL\/TLS/i);
  assert.match(d.sugestao, /URL/i);
  assert.match(d.detalheTecnico, /querido_diario/);
  assert.match(d.detalheTecnico, /EPROTO/);
});

test('diagnosticarErroColeta classifica timeout, HTTP 403/404, Playwright ausente e conector ausente', () => {
  const dTimeout = diagnosticarErroColeta(new Error('Timeout após 45000ms em www.portaldaindustria.com.br'));
  assert.equal(dTimeout.categoria, 'timeout');

  const d403 = diagnosticarErroColeta(new Error('Portal retornou HTTP 403'));
  assert.equal(d403.categoria, 'http_bloqueio');

  const d404 = diagnosticarErroColeta(new Error('API retornou HTTP 404'));
  assert.equal(d404.categoria, 'http_nao_encontrado');

  const dBrowser = diagnosticarErroColeta(new Error("browserType.launch: Executable doesn't exist at C:\\ms-playwright\\chromium"));
  assert.equal(dBrowser.categoria, 'browser_ausente');

  const errSemConector = new Error('Conector não implementado para "compras_gov".');
  errSemConector.code = 'CONECTOR_NAO_IMPLEMENTADO';
  const dSem = diagnosticarErroColeta(errSemConector);
  assert.equal(dSem.categoria, 'conector_ausente');
});
