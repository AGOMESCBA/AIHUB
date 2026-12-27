'use strict';

// Entrega dos webhooks do IA Talk (contratos.md §6, C4) — J2A Consultoria.
//
// Lê webhook_eventos vencidos, assina (lib/assinatura) e envia por POST à URL da aplicação.
// Resposta classificada por lib/reentrega: 2xx em até 10 s = entregue; 410 = esgotado; o resto
// volta na agenda 1 min, 5 min, 15 min, 1 h, 3 h, 6 h até 24 h. Ordem garantida só dentro da
// mesma conversa: um evento espera os anteriores da mesma conversa e aplicação.
// Nunca registra o corpo, a URL completa nem o segredo em log.

const { agora } = require('../ids');
const { decifrar } = require('../seguranca/cifra');
const { assinar } = require('../lib/assinatura');
const { proximaTentativa, classificarResposta, LIMITE_RESPOSTA_MS } = require('../lib/reentrega');
const { aplicacaoPronta } = require('./index');
const telefone = require('../seguranca/telefone');
const { ehCodigoVerificacao, TEXTO_CODIGO_OCULTO } = require('../lib/codigo-verificacao');
const { protegerCredenciais } = require('../lib/protecao-credenciais');
const automacaoContatos = require('../atendimento/automacao-contatos');

// Corpo guardado depois do fim (entregue ou esgotado): o telefone completo só serve à entrega
// (identificação do solicitante) e sai mascarado do banco; o código de verificação digitado pelo
// cliente (lib/codigo-verificacao) também sai. Corpo ilegível fica como está.
function corpoFinal(corpo) {
  try {
    const c = JSON.parse(corpo);
    if (c?.dados?.contato?.telefone) c.dados.contato.telefone = telefone.mascarar(c.dados.contato.telefone);
    if (c?.tipo === 'mensagem.recebida' && ehCodigoVerificacao(c?.dados?.mensagem?.texto)) c.dados.mensagem.texto = TEXTO_CODIGO_OCULTO;
    // Credenciais (piloto 1.0, RC2): o corpo guardado para diagnóstico também sai protegido após a entrega.
    else if ((c?.tipo === 'mensagem.recebida' || c?.tipo === 'consultor.chamado') && typeof c?.dados?.mensagem?.texto === 'string') c.dados.mensagem.texto = protegerCredenciais(c.dados.mensagem.texto);
    // Transcrição do áudio (Fase 4): mesmo cuidado do texto digitado.
    if (typeof c?.dados?.mensagem?.transcricao?.texto === 'string') c.dados.mensagem.transcricao.texto = protegerCredenciais(c.dados.mensagem.transcricao.texto);
    return JSON.stringify(c);
  } catch (_) { return corpo; }
}

const RETENCAO_MS = 7 * 24 * 60 * 60 * 1000;
const LOTE = 20;

class DespachanteWebhooks {
  /**
   * @param {object} p
   * @param {import('better-sqlite3').Database} p.db
   * @param {typeof fetch} [p.fetchFn] trocado nos testes
   * @param {number} [p.tickMs] intervalo da varredura
   * @param {{error: Function}} [p.log]
   */
  constructor({ db, fetchFn = fetch, tickMs = 5000, log = console, agoraFn = Date.now }) {
    this.db = db;
    this.fetchFn = fetchFn;
    this.tickMs = tickMs;
    this.log = log;
    this.agoraFn = typeof agoraFn === 'function' ? agoraFn : Date.now;
    this._timer = null;
    this._rodando = false;
  }

  iniciar() {
    if (this._timer) return;
    this._timer = setInterval(() => { this.processar().catch(err => this.log.error(`[IA Talk] Webhooks: ${err.message}`)); }, this.tickMs);
    this._timer.unref?.();
  }

  parar() {
    clearInterval(this._timer);
    this._timer = null;
  }

  /** Pede uma varredura já (evento recém-gravado). */
  acordar() {
    setImmediate(() => this.processar().catch(err => this.log.error(`[IA Talk] Webhooks: ${err.message}`)));
  }

  /**
   * Uma varredura: entrega o que venceu, respeitando a ordem por conversa. Uma por vez no processo.
   * @param {number} [agoraMs]
   * @returns {Promise<number>} quantos eventos foram tentados
   */
  async processar(agoraMs) {
    if (this._rodando) return 0;
    this._rodando = true;
    try {
      const usarAgoraFn = agoraMs === undefined;
      const inicioMs = usarAgoraFn ? this.agoraFn() : agoraMs;
      this._apagarAntigos(inicioMs);
      const ate = new Date(inicioMs).toISOString();
      const vencidos = this.db.prepare(`SELECT e.* FROM webhook_eventos e
          WHERE e.situacao IN ('pendente', 'falhando') AND e.proxima_em <= ?
            AND NOT EXISTS (SELECT 1 FROM webhook_eventos a WHERE a.aplicacao_id = e.aplicacao_id AND e.conversa_id IS NOT NULL
              AND a.conversa_id = e.conversa_id AND a.situacao IN ('pendente', 'falhando')
              AND (a.criado_em < e.criado_em OR (a.criado_em = e.criado_em AND a.rowid < e.rowid)))
            -- Fase 4: evento do consultor (sem conversa) em espera da transcrição segura os seguintes do
            -- mesmo consultor. Só existe com a transcrição ligada; sem ela, nada muda.
            AND NOT (e.tipo = 'consultor.chamado' AND EXISTS (SELECT 1 FROM webhook_eventos b WHERE b.aplicacao_id = e.aplicacao_id
              AND b.tipo = 'consultor.chamado' AND b.situacao = 'pendente' AND b.ultimo_erro = 'aguardando_transcricao' AND b.id <> e.id
              AND json_extract(b.corpo, '$.dados.consultor.id') = json_extract(e.corpo, '$.dados.consultor.id')
              AND (b.criado_em < e.criado_em OR (b.criado_em = e.criado_em AND b.rowid < e.rowid))))
          ORDER BY e.criado_em, e.rowid LIMIT ${LOTE}`).all(ate);
      for (const ev of vencidos) await this._entregar(ev, usarAgoraFn ? null : inicioMs);
      return vencidos.length;
    } finally {
      this._rodando = false;
    }
  }

  async _entregar(ev, agoraFixoMs) {
    const agoraAtual = () => (agoraFixoMs == null ? this.agoraFn() : agoraFixoMs);
    const app = this.db.prepare('SELECT empresa_id, situacao, webhook_url, webhook_ativo, webhook_segredo_cifrado FROM aplicacoes WHERE id = ?').get(ev.aplicacao_id);
    // Desligado depois de enfileirar: não entrega e não gasta tentativa; volta quando ligar (até 24 h).
    if (!app || app.situacao !== 'ativa' || !app.webhook_ativo || !app.webhook_url || !app.webhook_segredo_cifrado) {
      return this._reagendar(ev, agoraAtual(), { status: null, erro: 'webhook_desligado', contar: false });
    }
    // Contrato v1.1: a cada tentativa (inclusive reentrega), antes de transmitir dado pessoal, a aplicação
    // ainda precisa ser da empresa do evento e estar autorizada no canal da conversa. Sem isso não sai nada.
    const cv = ev.conversa_id ? this.db.prepare('SELECT empresa_id, canal_id FROM conversas WHERE id = ?').get(ev.conversa_id) : null;
    let canalId = cv?.canal_id || null;
    let empresaAlvo = cv?.empresa_id || null;
    if (!cv && ev.tipo === 'consultor.chamado') {
      try {
        canalId = JSON.parse(ev.corpo)?.dados?.canal || null;
        empresaAlvo = ev.empresa_id;
      } catch (_) {}
    }
    if (!canalId || app.empresa_id !== ev.empresa_id || empresaAlvo !== ev.empresa_id
        || !aplicacaoPronta(this.db, { aplicacaoId: ev.aplicacao_id, empresaId: ev.empresa_id, canalId })) {
      return this._reagendar(ev, agoraAtual(), { status: null, erro: 'nao_autorizado', contar: false });
    }
    // Piloto restrito (17/12): mensagem do cliente só vai à aplicação enquanto a conversa está com ela e o
    // contato está na lista do setor. Fora disso (contato removido, conversa devolvida à fila, contingência)
    // o evento termina sem entrega e o corpo guardado sai mascarado: nenhum dado pessoal depois do fim.
    if (ev.tipo === 'mensagem.recebida' && !automacaoContatos.conversaAutorizada(this.db, ev.conversa_id, ev.aplicacao_id)) {
      this.db.prepare(`UPDATE webhook_eventos SET situacao = 'esgotado', ultimo_status = NULL, ultimo_erro = 'fora_da_automacao', corpo = ? WHERE id = ?`)
        .run(corpoFinal(ev.corpo), ev.id);
      return;
    }
    let segredo;
    try { segredo = decifrar(app.webhook_segredo_cifrado); } catch (_) {
      return this._reagendar(ev, agoraAtual(), { status: null, erro: 'segredo_ilegivel', contar: false });
    }
    const agoraEnvioMs = agoraAtual();
    const timestamp = Math.floor(agoraEnvioMs / 1000);
    const assinatura = assinar({ segredo, timestamp, corpo: ev.corpo });
    const inicio = Date.now();
    let status = null;
    let erroRede = false;
    try {
      const r = await this.fetchFn(app.webhook_url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Talk-Evento-Id': ev.id, 'X-Talk-Timestamp': String(timestamp), 'X-Talk-Assinatura': assinatura },
        body: ev.corpo,
        redirect: 'manual',
        signal: AbortSignal.timeout(LIMITE_RESPOSTA_MS),
      });
      status = r.status;
    } catch (_) {
      erroRede = true;
    }
    const veredito = classificarResposta({ status, duracaoMs: Date.now() - inicio, erroRede });
    if (veredito === 'entregue') {
      this.db.prepare(`UPDATE webhook_eventos SET situacao = 'entregue', tentativas = tentativas + 1, ultimo_status = ?, ultimo_erro = NULL, entregue_em = ?, corpo = ? WHERE id = ?`)
        .run(status, new Date(agoraAtual()).toISOString(), corpoFinal(ev.corpo), ev.id);
      return;
    }
    if (veredito === 'falha_definitiva') {
      this.db.prepare(`UPDATE webhook_eventos SET situacao = 'esgotado', tentativas = tentativas + 1, ultimo_status = ?, ultimo_erro = 'http_410', corpo = ? WHERE id = ?`).run(status, corpoFinal(ev.corpo), ev.id);
      return;
    }
    return this._reagendar(ev, agoraAtual(), { status, erro: erroRede ? 'erro_rede' : status ? `http_${status}` : 'sem_resposta', contar: true });
  }

  _reagendar(ev, agoraMs, { status, erro, contar }) {
    const tentativas = ev.tentativas + (contar ? 1 : 0);
    const prox = proximaTentativa({ tentativa: Math.max(tentativas - 1, 0), criadoEm: ev.criado_em, agora: agoraMs });
    if (prox.esgotado) {
      this.db.prepare(`UPDATE webhook_eventos SET situacao = 'esgotado', tentativas = ?, ultimo_status = ?, ultimo_erro = ?, corpo = ? WHERE id = ?`).run(tentativas, status, erro, corpoFinal(ev.corpo), ev.id);
      return;
    }
    this.db.prepare(`UPDATE webhook_eventos SET situacao = 'falhando', tentativas = ?, ultimo_status = ?, ultimo_erro = ?, proxima_em = ? WHERE id = ?`)
      .run(tentativas, status, erro, prox.em, ev.id);
  }

  // Após 7 dias o evento sai (o texto da mensagem não fica guardado aqui além disso).
  _apagarAntigos(agoraMs) {
    this.db.prepare('DELETE FROM webhook_eventos WHERE criado_em < ?').run(new Date(agoraMs - RETENCAO_MS).toISOString());
  }
}

module.exports = { DespachanteWebhooks };
