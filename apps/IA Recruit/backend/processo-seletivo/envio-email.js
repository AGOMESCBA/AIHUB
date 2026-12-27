'use strict';

// Envio de e-mail do processo seletivo pela chave Antigo/Novo (Central de APIs, aba Chaves). Conexão,
// verificação e mensagens de erro continuam com quem chama; só o envio muda de caminho.
const chaves = require('../../../IAHUB/backend/central-apis/chaves');
const email = require('../../../../packages/email');

/** `transporte`: o já criado por quem chama (Antigo). `ip`: endereço já resolvido do servidor. */
function enviar(empresaId, cfg, senha, transporte, mensagem, { ip = null } = {}) {
  return chaves.usar({ rotina: 'rec-email', empresaId, api: 'email-smtp' }, {
    antigo: () => transporte.sendMail(mensagem),
    novo: () => email.enviar({ gmail: cfg.tipo === 'gmail', servidor: ip || cfg.smtp_host, porta: Number(cfg.smtp_port) || 587, ssl: !!cfg.smtp_secure,
      usuario: cfg.email, senha, familia: Number(cfg.family) || 4, nomeTls: ip ? cfg.smtp_host : null, aceitarCertificadoProprio: true }, mensagem),
  });
}

module.exports = { enviar };
