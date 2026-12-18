'use strict';

// Despachante da fila de saída (C3). Roda no processo principal do Talk, ao lado
// do supervisor, e só despacha canais cujo processo do WhatsApp está neste
// processo (a concessão do supervisor garante um único dono por número).
//
// Boas práticas de mensageria aplicadas:
//  - outbox: a mensagem já está no banco antes de sair; "encaminhada" é gravada
//    ANTES de entregar ao WhatsApp — se o Talk cair no meio, ao voltar ela vira
//    "desconhecida" (pode ou não ter saído) e NUNCA é reenviada sozinha;
//  - uma mensagem por vez por canal, com intervalo mínimo e variação aleatória
//    (ritmo humano: reduz o risco de o WhatsApp bloquear o número);
//  - erro temporário: nova tentativa com espera crescente; permanente: falhou;
//    desconhecido: "desconhecida" (decisão manual na tela);
//  - recibos do WhatsApp (enviada/entregue/lida) só valem para mensagens deste
//    canal enviadas pelo Talk — o mesmo número também é usado pelo IA Command;
//  - o Talk só envia o que foi pedido (API ou teste na tela): nunca responde sozinho.

const repo = require('./repositorio');
const telefone = require('../seguranca/telefone');
const armazem = require('../midias/armazem');
const regras = require('../canais/regras');
const { agora } = require('../ids');
const gruposCorporativos = require('../grupos-corporativos');
const automacaoContatos = require('../atendimento/automacao-contatos');

const TICK_MS = 1_000;
const INTERVALO_MINIMO_MS = 3_000;   // entre duas mensagens do mesmo canal
const VARIACAO_MS = 2_000;           // + 0 a 2 s aleatórios
const ESPERAS_NOVA_TENTATIVA_MS = [30_000, 120_000, 600_000, 1_800_000];
const VALIDADE_FILA_MS = 24 * 60 * 60 * 1000; // não sai em 24 h → falhou
const RECIBO_ORFAO_MS = 60_000;      // recibo que chega antes do id do provedor ser gravado
const GRUPO_REF = /^\d+(?:-\d+)?@g\.us$/;

class Despachante {
  constructor({ db, supervisor, emitir = () => {}, intervaloMinimoMs = INTERVALO_MINIMO_MS, variacaoMs = VARIACAO_MS,
    esperas = ESPERAS_NOVA_TENTATIVA_MS, validadeFilaMs = VALIDADE_FILA_MS, tickMs = TICK_MS, grupos = null } = {}) {
    this.db = db;
    this.supervisor = supervisor;
    this.emitir = emitir; // (canalId, evento, dados, { empresaId })
    this.intervaloMinimoMs = intervaloMinimoMs;
    this.variacaoMs = variacaoMs;
    this.esperas = esperas;
    this.validadeFilaMs = validadeFilaMs;
    this.tickMs = tickMs;
    this.grupos = grupos;
    this.ocupados = new Set();        // canais com um envio em andamento
    this.liberadoEm = new Map();      // canalId -> ms a partir do qual pode enviar a próxima
    this.recibosOrfaos = new Map();   // `${canal}|${idProvedor}` -> [{ estado, em, ate }]
    this.timer = null;
    supervisor.aoStatus = (canalId, dados) => this.aoRecibo(canalId, dados);
  }

  iniciar() {
    this._recuperarAposQueda();
    this.timer = setInterval(() => this.acordar(), this.tickMs);
    this.timer.unref?.();
  }

  parar() { clearInterval(this.timer); this.timer = null; }

  // Talk caiu durante um envio: não dá para saber se saiu. Nunca reenvia sozinho.
  _recuperarAposQueda() {
    const presas = this.db.prepare("SELECT id, empresa_id, canal_id FROM mensagens WHERE estado = 'encaminhada' AND id_provedor IS NULL").all();
    for (const m of presas) {
      this._mudar(m, 'desconhecida', { detalhe: 'O IA Talk reiniciou durante o envio: não dá para saber se a mensagem saiu. Confira com o destinatário e reenvie se precisar.' });
    }
  }

  _mudar(m, estado, opcoes = {}) {
    const nova = repo.mudarEstado(this.db, m.id, estado, opcoes);
    if (nova) this.avisar(nova);
    // Item de lote (§17.5): parte que falhou ou ficou sem confirmação segura as seguintes.
    if (nova && (estado === 'falhou' || estado === 'desconhecida')) {
      for (const p of repo.partesSeguintesPendentes(this.db, nova)) {
        this._mudar(p, 'falhou', { detalhe: `Não enviada: a parte ${nova.parte} deste item não foi confirmada. Envie o item de novo se ainda fizer sentido.` });
      }
    }
    return nova;
  }

  // Avisa as telas (sala do canal e painel da empresa dona da mensagem).
  avisar(m) {
    this.emitir(m.canal_id, 'mensagem:estado', { id: m.id, estado: m.estado, em: m.atualizada_em }, { empresaId: m.empresa_id });
    this.aoAvisar?.(m); // C9: resposta de conversa (o atendimento avisa quem está nela)
  }

  // Chamado a cada segundo e logo depois de uma mensagem nova entrar na fila.
  acordar() {
    const canais = this.db.prepare(`SELECT DISTINCT c.id, c.estado, c.envio_modo, c.ligado FROM mensagens m JOIN canais c ON c.id = m.canal_id
        WHERE m.estado IN ('aceita', 'aguardando')`).all();
    for (const c of canais) this._cuidarDoCanal(c).catch(() => { /* registrado no próprio envio */ });
  }

  async _cuidarDoCanal(c) {
    this._expirarAntigas(c.id);
    if (this.ocupados.has(c.id)) return;
    const ligado = c.envio_modo !== 'desligado';
    const pronto = c.estado === 'conectado' && ligado && this.supervisor.filhos?.has(c.id);
    if (!pronto) {
      // Aceitas esperando o canal: passam a "aguardando" (a tela mostra que estão na fila).
      for (const m of this.db.prepare("SELECT id, empresa_id, canal_id FROM mensagens WHERE canal_id = ? AND estado = 'aceita'").all(c.id)) {
        this._mudar(m, 'aguardando', { detalhe: ligado ? 'Aguardando o canal conectar.' : 'Aguardando o envio ser ligado neste canal.' });
      }
      return;
    }
    if (Date.now() < (this.liberadoEm.get(c.id) || 0)) return;
    const m = repo.proximaDaFila(this.db, c.id);
    if (!m) return;
    this.ocupados.add(c.id);
    try {
      await this._enviar(c.id, m);
    } finally {
      this.ocupados.delete(c.id);
      this.liberadoEm.set(c.id, Date.now() + this.intervaloMinimoMs + Math.floor(Math.random() * this.variacaoMs));
    }
  }

  _expirarAntigas(canalId) {
    const limite = new Date(Date.now() - this.validadeFilaMs).toISOString();
    const velhas = this.db.prepare("SELECT id, empresa_id, canal_id FROM mensagens WHERE canal_id = ? AND estado IN ('aceita', 'aguardando') AND criada_em < ?").all(canalId, limite);
    for (const m of velhas) this._mudar(m, 'falhou', { detalhe: 'Não foi enviada em 24 h (canal desconectado ou envio desligado). Envie de novo se ainda fizer sentido.' });
  }

  /**
   * Credencial que aceitou um envio da API: o modelo, quando veio por token de modelo (lote gravado
   * com modelo_token_id); senão a aplicação. Envio sem lote nem aplicação → {} (nunca autorizado em grupo).
   */
  _credencialDoEnvio(m) {
    if (m.lote_item_id) {
      const l = this.db.prepare(`SELECT l.aplicacao_id, mt.modelo_id FROM lote_itens li JOIN lotes l ON l.id = li.lote_id
          LEFT JOIN modelo_tokens mt ON mt.id = l.modelo_token_id WHERE li.id = ?`).get(m.lote_item_id);
      if (l?.modelo_id) return { modeloId: l.modelo_id };
      if (l?.aplicacao_id) return { aplicacaoId: l.aplicacao_id };
      return {};
    }
    return m.aplicacao_id ? { aplicacaoId: m.aplicacao_id } : {};
  }

  /**
   * A mensagem é uma resposta da automação (metadados.automacao, servico.js responderPelaAutomacao)
   * ou um aviso de transferência ao consultor (metadados.notificacao) que não vale mais?
   * @returns {boolean} true se a conversa não está mais aberta, tem pessoa, outra automação ou outra versão.
   */
  _automacaoObsoleta(m) {
    let meta;
    try { meta = JSON.parse(m.metadados || '{}'); } catch (_) { meta = {}; }
    const a = meta?.automacao;
    const aviso = meta?.notificacao; // aviso de transferência ao consultor (servico.js _notificarConsultor, F06.1)
    // F07: mensagem do cliente encaminhada ao WhatsApp do consultor. Só sai se ele ainda for o responsável
    // e a conversa estiver aberta (privacidade: quem deixou o atendimento não recebe mais nada dele).
    const enc = meta?.intermediacao;
    if (enc) {
      const c = this.db.prepare('SELECT situacao, responsavel_id FROM conversas WHERE id = ? AND empresa_id = ?').get(String(enc.conversa_id || ''), m.empresa_id);
      return !c || c.situacao !== 'aberta' || c.responsavel_id !== enc.consultor_id;
    }
    if (!a && !aviso) return false;
    const cv = this.db.prepare('SELECT situacao, responsavel_id, automacao_aplicacao_id, responsavel_versao FROM conversas WHERE id = ? AND empresa_id = ?')
      .get(String((a ? meta.conversa_id : aviso.conversa_id) || ''), m.empresa_id);
    // Aviso: vale enquanto a conversa estiver aberta e na mesma versão (ninguém assumiu, encerrou nem voltou à automação).
    // Também obsoleto se a transferência já foi decidida sem troca de responsável (recusada, expirada; F06.2).
    if (!a) return !cv || cv.situacao !== 'aberta' || cv.responsavel_versao !== aviso.responsavel_versao
      || !this.db.prepare("SELECT 1 FROM transferencias_automacao WHERE conversa_id = ? AND situacao = 'aguardando'").get(String(aviso.conversa_id));
    return !cv || cv.situacao !== 'aberta' || !!cv.responsavel_id || !cv.automacao_aplicacao_id
      || cv.automacao_aplicacao_id !== a.aplicacao_id || cv.automacao_aplicacao_id !== m.aplicacao_id || cv.responsavel_versao !== a.responsavel_versao
      // Piloto restrito: contato ainda na lista do setor e aplicação pronta (revogação entre a fila e a saída).
      || !automacaoContatos.conversaAutorizada(this.db, String(meta.conversa_id || ''), a.aplicacao_id);
  }

  /**
   * F07 (auditoria C7.3–C7.5): mensagem ligada à intermediação pelo WhatsApp do consultor ou aviso de
   * transferência ao consultor. Conferida pelo atendimento (conferirIntermediacao, ligado em servidor.js)
   * antes de CADA tentativa: empresa e canal, política do setor, conversa aberta, responsável e versão da
   * atribuição, consultor ativo e telefone atual. Sem a conferência ligada, mensagem F07 não sai (fail-closed).
   * @returns {{motivo: string, meta: object} | null}
   */
  _intermediacaoInvalida(m) {
    let meta;
    try { meta = JSON.parse(m.metadados || '{}') || {}; } catch (_) { meta = {}; }
    const f07 = !!(meta.intermediacao || meta.intermediacao_aviso || meta.via === 'whatsapp_consultor');
    if (!f07 && !meta.notificacao) return null;
    if (!this.conferirIntermediacao) return f07 ? { motivo: 'a conferência da intermediação não está disponível', meta } : null;
    const motivo = this.conferirIntermediacao(m, meta);
    return motivo ? { motivo, meta } : null;
  }

  async _enviar(canalId, m) {
    // Regra de envio conferida de novo na hora de sair (regra ou lista podem ter mudado).
    const canal = this.db.prepare('SELECT envio_modo, numeros_teste FROM canais WHERE id = ?').get(canalId);
    const paraGrupo = GRUPO_REF.test(String(m.destino || ''));
    if (paraGrupo && !this.grupos?.podeDespachar?.({ empresaId: m.empresa_id, canalId, grupoRef: m.destino })) {
      this._mudar(m, 'falhou', { detalhe: 'O grupo não está ativo, corporativo ou disponível neste canal.' });
      return;
    }
    if (paraGrupo) {
      const cw = this.db.prepare("SELECT id FROM conversas_whatsapp WHERE empresa_id = ? AND tipo = 'grupo' AND grupo_ref = ?").get(m.empresa_id, m.destino);
      const ctx = { empresaId: m.empresa_id, usuarioId: m.usuario_id, conversaId: cw?.id };
      const pelaApi = m.origem === 'api' && !m.usuario_id;
      // Canal passou a modo de teste depois do aceite: grupo não recebe pela API (§17.4).
      if (pelaApi && !regras.podeEnviarParaGrupoPelaApi(canal)) {
        this._mudar(m, 'falhou', { detalhe: 'O canal está em modo de teste: grupos não recebem pela API.' });
        return;
      }
      // Envio pela API (sem pessoa): grupo liberado e a mesma credencial do aceite ainda autorizada (§17.4).
      const autorizado = cw && (pelaApi
        ? gruposCorporativos.grupoLiberadoParaApi(this.db, { empresaId: m.empresa_id, conversaId: cw.id, canalId, ...this._credencialDoEnvio(m) })
        : gruposCorporativos.canaisDeEnvio(this.db, ctx).some(c => c.id === canalId));
      if (!autorizado) {
        this._mudar(m, 'falhou', { detalhe: 'A autorização de envio neste grupo ou número não está mais disponível.' });
        return;
      }
    }
    if (!paraGrupo && !regras.podeEnviarPara(canal, m.destino)) {
      this._mudar(m, 'falhou', { detalhe: 'Envio só para números de teste: o destino não está (mais) na lista.' });
      return;
    }
    // Resposta da automação (Jaade, contrato v1.1 §5): conferida aqui, imediatamente antes de ir ao canal,
    // também nas novas tentativas. Obsoleta = descartada ('cancelada' não volta pelo reenvio manual).
    // Conferência e "encaminhada" seguidas, sem await no meio: ninguém assume entre as duas.
    const f07 = this._intermediacaoInvalida(m);
    if (f07) {
      this._mudar(m, 'cancelada', { detalhe: `Descartada antes do envio: ${f07.motivo}.` });
      try { this.aoDescarteIntermediacao?.(m, f07.meta, f07.motivo); } catch (_) { /* o descarte já valeu; registro é melhor esforço */ }
      return;
    }
    if (this._automacaoObsoleta(m)) {
      this._mudar(m, 'cancelada', { detalhe: 'Descartada antes do envio: a conversa mudou de responsável (mensagem automática obsoleta).' });
      return;
    }
    const encaminhada =this._mudar(m, 'encaminhada', { campos: { tentativas: m.tentativas + 1 }, detalhe: m.tentativas ? `Tentativa ${m.tentativas + 1}.` : null });
    if (!encaminhada) return;
    // Mídia (§10): o arquivo sai decifrado só neste envelope, para o processo do canal; texto = legenda.
    const envelope = { id: m.id, destinatario: { tipo: paraGrupo ? 'grupo' : 'telefone', valor: m.destino }, tipo: m.tipo, texto: m.tipo === 'texto' ? m.conteudo : undefined };
    if (m.midia_id) {
      const md = this.db.prepare('SELECT * FROM midias WHERE id = ?').get(m.midia_id);
      const dados = md && armazem.ler(md);
      if (!dados) {
        this._mudar(m, 'falhou', { detalhe: 'O arquivo desta mensagem não está mais disponível.' });
        return;
      }
      envelope.arquivo = { nome: md.nome, mime: md.mime, dados }; // o supervisor converte para o processo do canal
      if (m.conteudo) envelope.legenda = m.conteudo;
    }
    const r = await this.supervisor.enviar(canalId, envelope);
    const origem = m.origem === 'teste_tela' ? ' (teste pela tela)' : '';
    if (r.ok) {
      this.db.prepare('UPDATE mensagens SET id_provedor = ?, ultimo_erro = NULL WHERE id = ?').run(r.id_provedor || null, m.id);
      const destinoLog = paraGrupo ? `grupo ••••${m.destino.replace(/@g\.us$/, '').slice(-4)}` : telefone.mascarar(m.destino);
      this.supervisor.log?.(canalId, 'sent', `Mensagem (${m.tipo}) enviada para ${destinoLog}${origem}.`, { mensagemId: m.id });
      if (paraGrupo && r.id_provedor) {
        try { this.grupos.registrarEnvioCentral?.(canalId, m.id); } catch (_) {
          this.supervisor.log?.(canalId, 'error', 'A mensagem saiu, mas o vínculo com o histórico do grupo ficou pendente.', { mensagemId: m.id });
        }
      }
      if (r.id_provedor) this._aplicarRecibosOrfaos(canalId, r.id_provedor, m);
      return;
    }
    const detalhe = r.mensagem || 'Falha no envio.';
    this.db.prepare('UPDATE mensagens SET ultimo_erro = ? WHERE id = ?').run(detalhe, m.id);
    if (r.tipo === 'temporario' && m.tentativas < this.esperas.length) {
      const espera = this.esperas[m.tentativas];
      this._mudar(m, 'aguardando', { nova_tentativa: true, detalhe: `${detalhe} Nova tentativa em ${Math.round(espera / 1000)} s.`,
        campos: { proxima_tentativa_em: new Date(Date.now() + espera).toISOString() } });
      this.supervisor.log?.(canalId, 'warning', `Envio para ${telefone.mascarar(m.destino)} adiado: ${detalhe}`, { mensagemId: m.id });
    } else if (r.tipo === 'desconhecido') {
      this._mudar(m, 'desconhecida', { detalhe: `${detalhe} Não será reenviada automaticamente.` });
      this.supervisor.log?.(canalId, 'warning', `Envio para ${telefone.mascarar(m.destino)} sem confirmação: ${detalhe}`, { mensagemId: m.id });
    } else {
      const esgotou = r.tipo === 'temporario' ? ` Esgotou ${m.tentativas + 1} tentativa(s).` : '';
      this._mudar(m, 'falhou', { detalhe: `${detalhe}${esgotou}` });
      this.supervisor.log?.(canalId, 'error', `Envio para ${telefone.mascarar(m.destino)} falhou: ${detalhe}`, { mensagemId: m.id });
    }
  }

  // Recibo do WhatsApp (ack). Só mensagens enviadas pelo Talk neste canal.
  aoRecibo(canalId, { id_provedor: idProvedor, estado, em } = {}) {
    if (!idProvedor || !estado) return;
    const m = repo.porIdProvedor(this.db, canalId, idProvedor);
    if (!m) {
      // Pode ter chegado antes de o id ser gravado; guarda por 1 min. Senão é de outro sistema no mesmo número.
      const chave = `${canalId}|${idProvedor}`;
      const lista = (this.recibosOrfaos.get(chave) || []).concat({ estado, em, ate: Date.now() + RECIBO_ORFAO_MS });
      this.recibosOrfaos.set(chave, lista);
      if (this.recibosOrfaos.size > 1000) this._limparOrfaos();
      return;
    }
    this._mudar(m, estado, { em: em || agora(), detalhe: estado === 'falhou' ? 'O WhatsApp recusou a mensagem.' : null });
  }

  _aplicarRecibosOrfaos(canalId, idProvedor, m) {
    const chave = `${canalId}|${idProvedor}`;
    const lista = this.recibosOrfaos.get(chave);
    if (!lista) return;
    this.recibosOrfaos.delete(chave);
    for (const r of lista) this._mudar(m, r.estado, { em: r.em || agora() });
  }

  _limparOrfaos() {
    const agoraMs = Date.now();
    for (const [chave, lista] of this.recibosOrfaos) if (lista.every(r => r.ate < agoraMs)) this.recibosOrfaos.delete(chave);
  }
}

module.exports = { Despachante, INTERVALO_MINIMO_MS, ESPERAS_NOVA_TENTATIVA_MS, VALIDADE_FILA_MS };
