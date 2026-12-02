'use strict';

// J2A Consultoria — Processo próprio do IA Licita (serviço NSSM "IAHub-Licita", porta padrão 3060).
// Banco SQLite próprio em WAL (apps/IA Licita/data/ia-licita.db), seguindo o modelo do IA Talk.

const http = require('http');
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { Server: SocketIOServer } = require('socket.io');

const config = require('./config');
const { middlewareErros } = require('./erros');
const { abrirBanco } = require('./database');
const { carregarSessao } = require('./acesso/middleware');
const { criarRotasApi } = require('./rotas/api');
const { ProcessadorLicita } = require('../workers/processador');

const VERSAO = require('../package-versao.json').versao;

function opcoesEstaticas() {
  return {
    etag: true,
    lastModified: true,
    index: false,
    setHeaders(res, arquivo) {
      if (/\.(html|js|css)$/i.test(arquivo)) {
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      }
    },
  };
}

function criarAplicacao({ db = null, onEnfileirar = null } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');

  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'", "'unsafe-inline'", 'https://unpkg.com'],
        'style-src': ["'self'", "'unsafe-inline'", 'https://unpkg.com'],
        'img-src': ["'self'", 'data:', 'blob:'],
        'font-src': ["'self'", 'data:'],
        'connect-src': ["'self'", 'ws:', 'wss:'],
        'frame-src': ["'self'", 'blob:'],
        'object-src': ["'none'"],
        'base-uri': ["'self'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  }));

  app.use(express.json({ limit: '2mb' }));
  app.use(rateLimit({ windowMs: 60 * 1000, max: 300, standardHeaders: true, legacyHeaders: false }));

  const base = config.BASE_PATH;
  app.get([base, `${base}/`], (_req, res) => res.redirect(`${base}/shell.html`));
  app.use(`${base}/ui`, express.static(config.DIR_UI, opcoesEstaticas()));

  // Bloqueia acesso direto às telas HTML sem sessão autenticada via IAHub (licita.sid)
  app.use(base, carregarSessao, (req, res, next) => {
    if (req.method === 'GET' && /\.html$/i.test(req.path) && !req.ctx) {
      const destinoHub = process.env.IA_HUB_SHELL_URL || 'http://127.0.0.1:3000/iahub.html';
      return res.redirect(destinoHub);
    }
    return next();
  });

  app.use(base, express.static(config.DIR_FRONTEND, opcoesEstaticas()));

  app.use(config.API_BASE, carregarSessao, criarRotasApi({ db, versao: VERSAO, onEnfileirar }));
  app.use(middlewareErros);

  return app;
}

function iniciarServidor() {
  const db = abrirBanco();
  let processadorRef = null;
  const app = criarAplicacao({
    db,
    onEnfileirar: () => {
      if (processadorRef) {
        processadorRef.processarProximoJob().catch((err) => {
          console.error('[IA Licita][Worker] Erro na coleta imediata:', err.message);
        });
      }
    },
  });
  const server = http.createServer(app);
  const io = new SocketIOServer(server, {
    path: config.SOCKET_PATH,
    cors: { origin: false },
  });

  const nsp = io.of(config.SOCKET_NAMESPACE);
  nsp.on('connection', (socket) => {
    const empresaId = socket.handshake.auth?.empresa_id;
    if (empresaId) socket.join(`empresa:${empresaId}`);
  });

  const processador = new ProcessadorLicita({
    db,
    emitirEvento: (empresaId, evento, dados) => {
      nsp.to(`empresa:${empresaId}`).emit(evento, dados);
    },
    emitirGlobal: (evento, dados) => {
      nsp.emit(evento, dados);
    },
  });
  processadorRef = processador;
  if (process.env.IA_LICITA_WORKER !== '0') {
    processador.iniciar(15000);
  }

  const porta = config.porta();
  server.listen(porta, '127.0.0.1', () => {
    console.log(`[IA Licita] Serviço IAHub-Licita ouvindo em http://127.0.0.1:${porta}${config.BASE_PATH}`);
  });

  return { app, server, io, db, processador };
}

if (require.main === module) {
  iniciarServidor();
}

module.exports = { criarAplicacao, iniciarServidor };
