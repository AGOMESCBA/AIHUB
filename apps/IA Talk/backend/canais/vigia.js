'use strict';

// P4: alerta de canal fora do ar. A cada minuto confere os canais ligados; fora do ar há mais de
// LIMITE_MIN → UM alerta para a empresa dona pela reserva dela (e-mail/Telegram dos Parâmetros da IA
// Gestão — fala direto com SMTP/Telegram, sem o site e sem o WhatsApp, que é o que caiu). Quando volta
// depois do alerta → aviso de volta. Uma vez por queda; o texto não tem número nem conteúdo de mensagem.

const LIMITE_MIN = 5;

function reservaDoIaHub() {
  return require('../../../IAHUB/backend/parametros/alertas-reserva').enviar;
}

// enviar(empresaIdDoHub, texto, opções) → { enviado, canais, erros }. Nunca lança.
function criarVigiaCanais({ db, enviar = null, log = console, limiteMin = LIMITE_MIN }) {
  const alertados = new Map(); // canalId → estado_desde da queda já avisada
  const envio = () => enviar || reservaDoIaHub();

  async function conferir(agoraMs = Date.now()) {
    const canais = db.prepare(`SELECT c.id, c.nome, c.estado, c.estado_desde, e.hub_empresa_id FROM canais c
        JOIN empresas e ON e.id = c.empresa_dona_id WHERE c.ligado = 1`).all();
    const avisos = [];
    for (const c of canais) {
      const fora = c.estado !== 'conectado';
      if (fora && alertados.get(c.id) !== c.estado_desde && agoraMs - Date.parse(c.estado_desde) >= limiteMin * 60_000) {
        alertados.set(c.id, c.estado_desde);
        const r = await envio()(c.hub_empresa_id || null,
          `IA Talk: o canal "${c.nome}" está fora do ar há mais de ${limiteMin} minutos (situação: ${c.estado}). Confira em IA Talk › Canais.`,
          { assunto: 'IA Talk · Canal fora do ar', whatsappFalhou: true });
        avisos.push({ canal: c.id, tipo: 'fora', enviado: !!r?.enviado });
        if (!r?.enviado) log.error?.(`[IA Talk] Alerta de canal fora do ar não entregue (${c.nome}): ${(r?.erros || []).join('; ')}`);
      } else if (!fora && alertados.has(c.id)) {
        alertados.delete(c.id);
        const r = await envio()(c.hub_empresa_id || null, `IA Talk: o canal "${c.nome}" voltou a funcionar.`,
          { assunto: 'IA Talk · Canal de volta', whatsappFalhou: true });
        avisos.push({ canal: c.id, tipo: 'volta', enviado: !!r?.enviado });
      }
    }
    return avisos;
  }

  let timer = null;
  return {
    conferir,
    iniciar(intervaloMs = 60_000) {
      if (timer) return;
      timer = setInterval(() => conferir().catch(err => log.error?.(`[IA Talk] Vigia de canais: ${err.message}`)), intervaloMs);
      timer.unref?.();
    },
    parar() { if (timer) clearInterval(timer); timer = null; },
  };
}

module.exports = { criarVigiaCanais, LIMITE_MIN };
