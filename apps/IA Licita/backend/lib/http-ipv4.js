'use strict';

// J2A Consultoria — Cliente HTTP/HTTPS com IPv4 forçado (evita timeouts de IPv6 do undici no Windows).

const https = require('https');
const http = require('http');

function getJsonIpv4(urlString, { timeoutMs = 45000, headers = {}, redirects = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlString);
    const mod = parsed.protocol === 'http:' ? http : https;
    const req = mod.get(
      parsed,
      {
        family: 4,
        timeout: timeoutMs,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; IAHub-Licita/1.0)',
          Accept: 'application/json',
          ...headers,
        },
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 3) {
          res.resume();
          const prox = new URL(res.headers.location, parsed).toString();
          return resolve(getJsonIpv4(prox, { timeoutMs, headers, redirects: redirects + 1 }));
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          if (res.statusCode === 204) return resolve({ status: 204, data: null });
          try {
            const data = body ? JSON.parse(body) : null;
            resolve({ status: res.statusCode, data });
          } catch {
            resolve({ status: res.statusCode, data: body });
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Timeout após ${timeoutMs}ms em ${parsed.hostname}`));
    });
    req.on('error', reject);
  });
}

function postJsonIpv4(urlString, payload, { timeoutMs = 45000, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlString);
    const mod = parsed.protocol === 'http:' ? http : https;
    const bodyStr = JSON.stringify(payload ?? {});
    const req = mod.request(
      parsed,
      {
        method: 'POST',
        family: 4,
        timeout: timeoutMs,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; IAHub-Licita/1.0)',
          'Content-Type': 'application/json; charset=utf-8',
          Accept: 'application/json',
          'Content-Length': Buffer.byteLength(bodyStr),
          ...headers,
        },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          if (res.statusCode === 204) return resolve({ status: 204, data: null });
          try {
            const data = body ? JSON.parse(body) : null;
            resolve({ status: res.statusCode, data });
          } catch {
            resolve({ status: res.statusCode, data: body });
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Timeout após ${timeoutMs}ms em ${parsed.hostname}`));
    });
    req.on('error', reject);
    req.write(bodyStr);
    req.end();
  });
}

module.exports = { getJsonIpv4, postJsonIpv4 };
