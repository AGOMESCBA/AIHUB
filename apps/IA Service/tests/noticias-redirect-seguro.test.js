const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const dns = require('node:dns').promises;
const https = require('node:https');
const web = require('../backend/services/safe-web-fetch-service');

test('segue redirect público e bloqueia redirect para endereço interno', async () => {
  const lookupOriginal = dns.lookup, requestOriginal = https.request;
  const caminhos = [];
  dns.lookup = async () => [{ address: '8.8.8.8', family: 4 }];
  https.request = (opts, callback) => {
    caminhos.push(opts.path);
    const req = new EventEmitter();
    req.end = () => process.nextTick(() => {
      const res = Readable.from(opts.path === '/inicio' ? [] : [Buffer.from('<html>ok</html>')]);
      res.statusCode = opts.path === '/inicio' ? 302 : 200;
      res.headers = opts.path === '/inicio' ? { location: '/final' } : { 'content-type': 'text/html' };
      callback(res);
    });
    req.destroy = () => {};
    return req;
  };
  try {
    const result = await web.fetchTextoSeguro('https://publico.example/inicio', { httpsApenas: true, somenteIPv4: true, maxRedirects: 3 });
    assert.equal(result.raw, '<html>ok</html>');
    assert.equal(result.redirects.length, 1);
    assert.deepEqual(caminhos, ['/inicio', '/final']);
    caminhos.length = 0;
    https.request = (_opts, callback) => {
      caminhos.push('origem');
      const req = new EventEmitter(); req.destroy = () => {};
      req.end = () => process.nextTick(() => {
        const res = Readable.from([]); res.statusCode = 302; res.headers = { location: 'https://127.0.0.1/privado' }; callback(res);
      });
      return req;
    };
    await assert.rejects(web.fetchTextoSeguro('https://publico.example/inicio', { httpsApenas: true, somenteIPv4: true, maxRedirects: 3 }), /bloqueado/i);
    assert.deepEqual(caminhos, ['origem']);
    https.request = (_opts, callback) => {
      const req = new EventEmitter(); req.destroy = () => {};
      req.end = () => process.nextTick(() => {
        const res = Readable.from([]); res.statusCode = 302; res.headers = { location: 'http://8.8.8.8/inseguro' }; callback(res);
      });
      return req;
    };
    await assert.rejects(web.fetchTextoSeguro('https://publico.example/inicio', { httpsApenas: true, somenteIPv4: true, maxRedirects: 3 }), /não permitido/i);
  } finally { dns.lookup = lookupOriginal; https.request = requestOriginal; }
});
