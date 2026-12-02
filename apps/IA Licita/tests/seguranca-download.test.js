'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ehIpPrivado, validarUrlDownload } = require('../backend/lib/seguranca-download');

test('ehIpPrivado bloqueia ranges RFC1918, loopback e metadata AWS/GCP', () => {
  assert.equal(ehIpPrivado('127.0.0.1'), true);
  assert.equal(ehIpPrivado('169.254.169.254'), true);
  assert.equal(ehIpPrivado('10.1.2.3'), true);
  assert.equal(ehIpPrivado('172.16.0.1'), true);
  assert.equal(ehIpPrivado('192.168.1.50'), true);
  assert.equal(ehIpPrivado('::1'), true);
  assert.equal(ehIpPrivado('200.160.2.3'), false);
});

test('validarUrlDownload bloqueia protocolos não-HTTP e hosts locais', async () => {
  await assert.rejects(() => validarUrlDownload('file:///etc/passwd'), /Protocolo/);
  await assert.rejects(() => validarUrlDownload('http://localhost:3000/secret'), /interno/);
  await assert.rejects(
    () => validarUrlDownload('https://pncp.gov.br/edital.pdf', {
      lookupFn: async () => [{ address: '127.0.0.1', family: 4 }],
    }),
    /anti-SSRF/
  );
  const ok = await validarUrlDownload('https://pncp.gov.br/edital.pdf', {
    lookupFn: async () => [{ address: '200.160.2.3', family: 4 }],
  });
  assert.equal(ok, 'https://pncp.gov.br/edital.pdf');
});
