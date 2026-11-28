'use strict';

// Entrega do código de login. Ordem (P3, 28/11/2026): 1) WhatsApp do próprio IA Talk (canal conectado
// da empresa, direto ao processo do canal, sem gravar o código); 2) reserva pelo canal do IA Command já
// vinculado à empresa do IAHub, pela mesma rota interna do login do IA Service
// (/api/ia-command/whatsapp/enviar-servico-externo; só chamada local, sem alterar o IA Command);
// 3) e-mail de envio da empresa.

const crypto = require('crypto');
const nodemailer = require('nodemailer');
const telefone = require('../seguranca/telefone');
const { decifrar } = require('../seguranca/cifra');

function textoDoCodigo(codigo, empresaNome) {
  return `*${empresaNome}* — IA Talk\nSeu código de acesso é *${codigo}*.\nVale por 5 minutos. Se não foi você, ignore esta mensagem.`;
}

// Transporte provisório (até a C2). Precisa de hub_empresa_id (empresa integrada ao IAHub).
function criarTransporteIaCommand({ env = process.env, fetchFn = fetch } = {}) {
  return async ({ empresa, telefone, codigo }) => {
    if (!empresa.hub_empresa_id) return { ok: false, motivo: 'empresa_sem_canal' };
    const segredo = String(env.IAC_WHATSAPP_SERVICO_EXTERNO_SECRET || env.SVC_WHATSAPP_OTP_SECRET || '').trim();
    if (!segredo) return { ok: false, motivo: 'transporte_nao_configurado' };
    const base = env.IA_COMMAND_INTERNAL_URL || 'http://127.0.0.1:3000';
    try {
      const r = await fetchFn(`${base}/api/ia-command/whatsapp/enviar-servico-externo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Servico-Externo-Secret': segredo },
        body: JSON.stringify({ empresaId: empresa.hub_empresa_id, numero: telefone, texto: textoDoCodigo(codigo, empresa.nome), finalidadeEnvio: 'ia_talk_login' }),
        signal: AbortSignal.timeout(30_000),
      });
      return r.ok ? { ok: true } : { ok: false, motivo: `http_${r.status}` };
    } catch (_) {
      return { ok: false, motivo: 'falha_rede' };
    }
  };
}

// P3: código pelo WhatsApp do próprio IA Talk. Canal conectado da empresa com envio ligado (o de
// atendimento dela primeiro, depois o padrão). Vai DIRETO ao processo do canal, sem a fila: o código
// nunca é gravado em mensagens nem aparece no histórico. Login é de usuário cadastrado da empresa,
// por isso não depende da lista de números de teste do canal.
function criarTransporteCanalTalk({ db, supervisor }) {
  return async ({ empresa, telefone: para, codigo }) => {
    if (!supervisor) return { ok: false, motivo: 'sem_canal_talk' };
    const canal = db.prepare(`SELECT c.id FROM canais c LEFT JOIN canal_empresas ce ON ce.canal_id = c.id AND ce.empresa_id = @e
        WHERE (c.empresa_dona_id = @e OR ce.empresa_id IS NOT NULL) AND c.ligado = 1 AND c.estado = 'conectado' AND c.envio_modo <> 'desligado'
        ORDER BY (c.atendimento_empresa_id = @e) DESC, ce.padrao DESC LIMIT 1`).get({ e: empresa.id });
    if (!canal) return { ok: false, motivo: 'sem_canal_talk' };
    const r = await supervisor.enviar(canal.id, { id: `login-${crypto.randomUUID()}`, destinatario: { tipo: 'telefone', valor: para },
      tipo: 'texto', texto: textoDoCodigo(codigo, empresa.nome) }, { tempoMs: 30_000 });
    if (!r.ok) return { ok: false, motivo: `canal_talk:${r.codigo || r.tipo || 'falha'}` };
    supervisor.log?.(canal.id, 'sent', `Código de acesso enviado para ${telefone.mascarar(para)}.`);
    return { ok: true };
  };
}

// Tenta cada transporte de WhatsApp na ordem; o primeiro que entregar vale.
function emSequencia(...transportes) {
  return async (dados) => {
    const motivos = [];
    for (const t of transportes) {
      const r = await t(dados);
      if (r.ok) return r;
      motivos.push(r.motivo);
    }
    return { ok: false, motivo: motivos.join('+') };
  };
}

function criarTransporteSmtp(config, senha) {
  return config.tipo === 'gmail'
    ? nodemailer.createTransport({ service: 'gmail', auth: { user: config.email, pass: senha } })
    : nodemailer.createTransport({ host: config.smtp_host, port: Number(config.smtp_porta) || 465, secure: !!config.smtp_seguro,
      auth: { user: config.email, pass: senha }, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000 });
}

function criarTransporteEmail({ db, criarTransporte = criarTransporteSmtp } = {}) {
  return async ({ empresa, email, codigo }) => {
    if (!email) return { ok: false, motivo: 'usuario_sem_email' };
    const cfg = db.prepare('SELECT * FROM email_envio WHERE empresa_id = ?').get(empresa.id);
    if (!cfg || !cfg.senha_cifrada) return { ok: false, motivo: 'email_nao_configurado' };
    try {
      const t = criarTransporte(cfg, decifrar(cfg.senha_cifrada));
      await t.sendMail({
        from: `"${(cfg.remetente_nome || empresa.nome).replace(/"/g, '')}" <${cfg.email}>`,
        to: email,
        subject: `${empresa.nome} — seu código de acesso ao IA Talk`,
        text: `Seu código de acesso é ${codigo}. Vale por 5 minutos. Se não foi você, ignore este e-mail.`,
      });
      return { ok: true };
    } catch (_) {
      return { ok: false, motivo: 'falha_email' };
    }
  };
}

// Devolve { enviado_por: 'whatsapp'|'email'|'nenhum', motivos: [...] } — motivos só para log/auditoria.
async function enviarCodigo({ whatsapp, email }, dados) {
  const motivos = [];
  if (whatsapp) {
    const r = await whatsapp(dados);
    if (r.ok) return { enviado_por: 'whatsapp', motivos };
    motivos.push(`whatsapp:${r.motivo}`);
  }
  if (email) {
    const r = await email(dados);
    if (r.ok) return { enviado_por: 'email', motivos };
    motivos.push(`email:${r.motivo}`);
  }
  return { enviado_por: 'nenhum', motivos };
}

module.exports = { enviarCodigo, criarTransporteCanalTalk, emSequencia, criarTransporteIaCommand, criarTransporteEmail, criarTransporteSmtp, textoDoCodigo };
