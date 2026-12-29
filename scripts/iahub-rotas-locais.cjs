'use strict';
// Somente para os serviços locais sem IIS. A sessão e as decisões de acesso
// continuam no IAHub. Não encaminhar outras rotas, cookies ou cabeçalhos.
const http = require('node:http');
const pessoas = new Set([
  'GET /api/iahub/pessoas/disponivel', 'GET /iahub/pessoas', 'GET /api/iahub/pessoas', 'POST /api/iahub/pessoas',
  'GET /iahub/pessoas/tela.css', 'GET /iahub/pessoas/tela.js', 'GET /iahub/pessoas/fase2.js',
  'GET /iahub/pessoas/grade.js', 'GET /iahub/pessoas/inicio.js',
  'GET /vendor/tabulator/tabulator.min.css', 'GET /vendor/tabulator/tabulator.min.js',
  'GET /css/iahub.css', 'GET /css/rotina-abas.css', 'GET /js/ajuda-tela.js',
  'GET /js/botao-atualizar.js', 'GET /js/rotina-abas.js',
]);
// Central de APIs: a tela e a API dela, também abertas pelo menu dos outros sistemas.
const central = (metodo, rota) => (metodo === 'GET' && rota === '/api/empresas/minhas') || (metodo === 'GET' && /^\/iahub\/central-apis(\/(tela\.js|tela\.css|grade\.js))?$/.test(rota))
  || (['GET', 'POST'].includes(metodo) && /^\/api\/iahub\/central-apis\/[a-z]+(\/[a-z]+)?$/.test(rota));
const rotasHub = new Set([
  'GET /api/session/empresa', 'GET /api/sistemas/disponiveis', 'GET /api/me',
  'POST /api/empresas/selecionar', 'POST /api/sistemas/selecionar', 'POST /api/logout',
]);

function conectarHub(servidor, portaHub = 3000, { somentePessoas = false } = {}) {
  const anteriores = servidor.listeners('request');
  for (const fn of anteriores) servidor.off('request', fn);
  servidor.on('request', (req, res) => {
    const rota = req.url.split('?')[0];
    const chave = req.method + ' ' + rota;
    const daCentral = central(req.method, rota), comConsulta = daCentral || pessoas.has(chave);
    const api = comConsulta || (!somentePessoas && rotasHub.has(chave));
    const tela = !somentePessoas && req.method === 'GET' && (/^\/app\/(ia-command|ia-service|ia-administracao|ia-recruit|master-crypto)(\/|$)/.test(rota)
      || ['/login.html', '/iahub.html', '/minha-conta.html', '/api/ia-licita/entrar'].includes(rota));
    if (!api && !tela) {
      for (const fn of anteriores) fn.call(servidor, req, res);
      return;
    }
    const host = req.headers.host || '';
    const porta = servidor.address().port;
    if (!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
        || !['localhost:' + porta, '127.0.0.1:' + porta, '[::1]:' + porta].includes(host)
        || req.headers.forwarded || req.headers['x-forwarded-for']
        || (req.headers.origin && req.headers.origin !== 'http://' + host)) {
      res.writeHead(403).end();
      return;
    }
    const destino = host.slice(0,host.lastIndexOf(':')) + ':' + portaHub;
    if (tela) {
      res.writeHead(302, { Location: 'http://' + destino + req.url, 'Cache-Control': 'no-store' }).end();
      return;
    }
    const headers = { host: destino, accept: 'application/json' };
    const sessao = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith('connect.sid='));
    if (sessao) headers.cookie = sessao;
    if (req.method === 'POST') {
      if (req.headers.origin !== 'http://' + host || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
        res.writeHead(403).end();
        return;
      }
      headers['content-type'] = 'application/json';
      headers.origin = 'http://' + destino;
      if (rota === '/api/iahub/pessoas' && req.headers['x-iahub-pessoas'] === '1') headers['x-iahub-pessoas'] = '1';
      if (daCentral && req.headers['x-iahub-central'] === '1') headers['x-iahub-central'] = '1';
    }
    const consulta = http.request({ hostname: '127.0.0.1', port: portaHub, method: req.method, path: comConsulta ? req.url : rota, headers }, resposta => {
      const saida = { 'cache-control': 'no-store', 'content-type': resposta.headers['content-type'] || 'application/json' };
      for (const nome of ['set-cookie', 'content-security-policy', 'x-frame-options', 'x-content-type-options']) {
        if (resposta.headers[nome]) saida[nome] = resposta.headers[nome];
      }
      res.writeHead(resposta.statusCode, saida);
      resposta.on('error', () => res.destroy()).pipe(res);
    });
    consulta.setTimeout(daCentral ? 40000 : 10000, () => consulta.destroy());
    consulta.on('error', () => {
      if (res.headersSent) return res.destroy();
      res.writeHead(502, { 'Content-Type': 'application/json' }).end(JSON.stringify({error:'IAHub local indisponível.'}));
    });
    req.on('aborted', () => consulta.destroy()).pipe(consulta);
  });
}

module.exports = { conectarHub };
