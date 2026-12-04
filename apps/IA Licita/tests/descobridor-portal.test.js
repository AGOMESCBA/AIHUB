'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  descobrirPortal,
  inferirUfPorHost,
  gerarCodigoPorHost,
  inferirClassificacao,
} = require('../backend/lib/descobridor-portal');

test('inferirUfPorHost, gerarCodigoPorHost e inferirClassificacao', () => {
  assert.deepEqual(inferirUfPorHost('compras.am.gov.br'), { uf: 'AM', regiao: 'Norte' });
  assert.deepEqual(inferirUfPorHost('portal.mt.gov.br'), { uf: 'MT', regiao: 'Centro-Oeste' });
  assert.equal(gerarCodigoPorHost('www.fieam.org.br'), 'fieam_org_br');
  assert.equal(inferirClassificacao('https://fieam.org.br/licitacoes').segmento, 'Sistema S');
});

test('descobrirPortal identifica plataformas conhecidas e reporta CAPTCHA no BNC sem tentar contornar', async () => {
  const bnc = await descobrirPortal('https://bnccompras.com/Process/ProcessSearchPublic?param1=0', { usarBrowser: false });
  assert.equal(bnc.possui_captcha, true);
  assert.match(bnc.aviso, /reCAPTCHA/i);

  const sebrae = await descobrirPortal('https://scf3.sebrae.com.br/portalcf', { usarBrowser: false });
  assert.equal(sebrae.tipo, 'api');
  assert.equal(sebrae.possui_captcha, false);
});
