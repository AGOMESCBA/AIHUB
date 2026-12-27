'use strict';

// Supervisor dos canais (processo principal do Talk). Para cada canal ligado:
// pega a concessão do número (só um processo segura cada canal), sobe o
// processo filho (runner.js), grava estado e log, aplica o modo de teste e
// avisa as telas pelo Socket.IO. Reinicia com espera crescente se o filho cair.
// Padrão de concessão com ficha: igual ao IAHub-Jobs (modules/jobs/repositorio.js).

const crypto = require('crypto');
const os = require('os');
const path = require('path');
const { fork } = require('child_process');
const config = require('../config');
const telefone = require('../seguranca/telefone');
const regras = require('./regras');
const recebimento = require('../recebimento');

const CONCESSAO_MS = 90_000;
const RENOVAR_MS = 30_000;
const ESPERAS_REINICIO_MS = [5_000, 15_000, 60_000, 180_000, 600_000];
const LOG_MAXIMO_POR_CANAL = 500;
const RESUMO_DESCARTADAS_MS = 60_000;
// Resposta própria (celular): espera o retorno do envio da fila antes de decidir se foi o Talk que enviou.
const ESPERA_SAIDA_PROPRIA_MS = 15_000;
const MAX_ADIAMENTOS_SAIDA = 4;
const JANELA_WHATSAPP_MS = 24 * 60 * 60 * 1000; // o que a recuperação do provedor ainda consegue rever
const MAX_CONVERSAS_ABERTAS_RECUPERACAO = 200;

class SupervisorCanais {
  // grupos: registro de grupos (backend/grupos/registro-grupo.js, prova da Fase 1). Sem ele (padrão;
  // o servidor não passa) o processo do canal não observa grupos e nada muda.
  constructor({ db, emitir = () => {}, dirSessoes = path.join(config.DIR_DADOS, 'sessoes'), envFilho = {}, log = console, esperas = ESPERAS_REINICIO_MS, grupos = null } = {}) {
    this.db = db;
    this.grupos = grupos;
    this.emitir = emitir; // (canalId, evento, dados)
    this.dirSessoes = dirSessoes;
    this.envFilho = envFilho;
    this.logger = log;
    this.esperas = esperas;
    this.dono = `${os.hostname()}:${process.pid}:${crypto.randomBytes(4).toString('hex')}`;
    this.filhos = new Map();   // canalId -> { proc, ficha, encerrando }
    this.qrs = new Map();      // canalId -> { qr, expira_em }
    this.bloqueados = new Set(); // canais com QR lido pelo número errado (ignora o filho até religar)
    this.tentativas = new Map();
    this.descartadas = new Map(); // canalId -> quantidade ainda não resumida no log
    this.pendentesEnvio = new Map();
    this.pendentesGrupos = new Map();
    // canal → horário da mensagem mais antiga que não teve destino durável neste processo. O ponto de
    // controle nunca passa dela; no próximo início, a recuperação começa antes dela.
    this.pisos = new Map();
    this.esperaSaidaPropriaMs = ESPERA_SAIDA_PROPRIA_MS;
    this._timers = [];
  }

  // ── Concessão ────────────────────────────────────────────────────────────
  _pegarConcessao(canalId) {
    const agora = new Date();
    this.db.prepare('INSERT OR IGNORE INTO canal_concessoes (canal_id) VALUES (?)').run(canalId);
    const r = this.db.prepare(`UPDATE canal_concessoes SET ficha = ficha + 1, dono = @dono, valida_ate = @ate
      WHERE canal_id = @canal AND (valida_ate IS NULL OR valida_ate < @agora OR dono = @dono)`)
      .run({ canal: canalId, dono: this.dono, ate: new Date(agora.getTime() + CONCESSAO_MS).toISOString(), agora: agora.toISOString() });
    if (r.changes !== 1) return null;
    return this.db.prepare('SELECT ficha FROM canal_concessoes WHERE canal_id = ?').get(canalId).ficha;
  }

  _renovarConcessoes() {
    const ate = new Date(Date.now() + CONCESSAO_MS).toISOString();
    for (const [canalId, f] of this.filhos) {
      const r = this.db.prepare('UPDATE canal_concessoes SET valida_ate = ? WHERE canal_id = ? AND dono = ? AND ficha = ?').run(ate, canalId, this.dono, f.ficha);
      if (r.changes !== 1) {
        this._log(canalId, 'error', 'Outro processo assumiu este canal; este processo parou para não duplicar a conexão.');
        this._encerrarFilho(canalId);
      }
    }
  }

  _devolverConcessao(canalId) {
    this.db.prepare('UPDATE canal_concessoes SET valida_ate = NULL, dono = NULL WHERE canal_id = ? AND dono = ?').run(canalId, this.dono);
  }

  // ── Estado, log, avisos ──────────────────────────────────────────────────
  // mensagemId: linha ligada a uma mensagem enviada — a tela mostra o texto dela para a empresa
  // dona (rotas/canais.js); o log e o aviso ao vivo nunca levam o texto (AGENTS.md).
  _log(canalId, tipo, mensagem, { mensagemId = null } = {}) {
    const em = new Date().toISOString();
    const texto = String(mensagem).slice(0, 500);
    this.db.prepare('INSERT INTO canal_log (canal_id, em, tipo, mensagem, mensagem_id) VALUES (?, ?, ?, ?, ?)').run(canalId, em, tipo, texto, mensagemId);
    if (Math.random() < 0.05) {
      this.db.prepare(`DELETE FROM canal_log WHERE canal_id = ? AND id NOT IN (SELECT id FROM canal_log WHERE canal_id = ? ORDER BY id DESC LIMIT ${LOG_MAXIMO_POR_CANAL})`).run(canalId, canalId);
    }
    this.emitir(canalId, 'canal:log', { canal_id: canalId, em, tipo, mensagem: texto, ...(mensagemId ? { mensagem_id: mensagemId } : {}) });
  }

  _mudarEstado(canalId, estado, detalhe = null) {
    const em = new Date().toISOString();
    this.db.prepare('UPDATE canais SET estado = ?, estado_desde = ?, estado_detalhe = ?, atualizado_em = ? WHERE id = ?').run(estado, em, detalhe, em, canalId);
    if (estado !== 'qr_pendente') this.qrs.delete(canalId);
    this.emitir(canalId, 'canal:estado', { canal_id: canalId, estado, em, ...(detalhe ? { detalhe } : {}) });
    const textos = { conectado: ['success', 'Canal conectado.'], parado: ['system', 'Canal parado.'], qr_pendente: ['info', 'Aguardando leitura do QR Code.'],
      iniciando: ['info', 'Iniciando o WhatsApp…'], reconectando: ['warning', 'Reconectando…'], desconectado: ['warning', detalhe || 'WhatsApp desconectado.'], erro: ['error', detalhe || 'Erro no canal.'] };
    const [tipo, msg] = textos[estado] || ['info', `Estado: ${estado}`];
    this._log(canalId, tipo, msg);
  }

  // Ponto de controle (P2, contratos §16): "tudo até aqui tem destino gravado". Só avança, e nunca
  // passa do piso (mensagem deste processo que ficou sem destino durável).
  _avancarPonto(canalId, em) {
    if (!em || Number.isNaN(Date.parse(em))) return;
    const piso = this.pisos.get(canalId);
    const ate = piso && em >= piso ? new Date(Date.parse(piso) - 1).toISOString() : em;
    this.db.prepare('UPDATE canais SET recebido_ate = ? WHERE id = ? AND (recebido_ate IS NULL OR recebido_ate < ?)').run(ate, canalId, ate);
  }

  // Mensagem sem destino durável (nem a fila de nova tentativa gravou): segura o ponto e deixa rastro.
  _semDestino(canalId, m) {
    if (m.em && (!this.pisos.get(canalId) || m.em < this.pisos.get(canalId))) this.pisos.set(canalId, m.em);
    const canal = this.db.prepare('SELECT empresa_dona_id, atendimento_empresa_id FROM canais WHERE id = ?').get(canalId);
    recebimento.registrar(this.db, { empresaId: canal?.atendimento_empresa_id || canal?.empresa_dona_id, canalId, escopo: 'individual',
      tipo: 'falha_gravacao', motivo: 'sem_destino_duravel', detalhe: 'A mensagem não pôde ser gravada; a recuperação tenta de novo quando o canal reconectar.',
      chave: m.id_provedor ? recebimento.chaves.individual(canalId, m.id_provedor) : null, mensagemEm: m.em || null });
    this._log(canalId, 'error', 'Falha ao registrar a conversa. A mensagem será procurada de novo na próxima reconexão do canal.');
  }

  // Regra de recebimento: 'teste' = só os números da lista entram; das demais fica a contagem.
  _receber(canalId, m) {
    if (this.bloqueados.has(canalId)) return;
    const canal = this.db.prepare('SELECT recebimento_modo, numeros_teste, uso, atendimento_empresa_id FROM canais WHERE id = ?').get(canalId);
    if (!canal) return;
    const permitido = canal.recebimento_modo === 'todos' || (m.de?.tipo === 'telefone' && regras.naListaDeTeste(canal, m.de.valor));
    const agora = new Date().toISOString();
    if (!permitido) {
      this.db.prepare('UPDATE canais SET recebidas_descartadas = recebidas_descartadas + 1, ultima_mensagem_em = ? WHERE id = ?').run(agora, canalId);
      this.descartadas.set(canalId, (this.descartadas.get(canalId) || 0) + 1);
      this._avancarPonto(canalId, m.em); // descarte pela regra do canal é destino final
      return;
    }
    this.db.prepare('UPDATE canais SET ultima_mensagem_em = ? WHERE id = ?').run(agora, canalId);
    // AGENTS.md (segurança): log sem texto de mensagem — só tipo, remetente mascarado e tamanho.
    // O conteúdo vai para a conversa (Fase 2), nunca para o Terminal.
    const tamanho = String(m.texto || '').length;
    // ID final da mensagem: o IA Command mostra o mesmo no monitor dele (conferência do número compartilhado).
    const idFinal = m.id_decisao ? ` [id …${String(m.id_decisao).slice(-6)}]` : '';
    this._log(canalId, 'received', `Mensagem (${m.tipo}) recebida de ${telefone.mascarar(m.de.valor)}${tamanho ? ` (${tamanho} caractere${tamanho === 1 ? '' : 's'})` : ''}${idFinal}.`);
    this.emitir(canalId, 'canal:mensagem', { canal_id: canalId, de_mascarado: telefone.mascarar(m.de.valor), tipo: m.tipo, em: m.em });
    // C9: número em atendimento → a mensagem vira conversa (o atendimento confere o uso do canal).
    // Voltar sem lançar = destino gravado (conversa, fila de decisão ou de nova tentativa): o ponto avança.
    try {
      const emAtendimento = ['atendimento', 'compartilhado'].includes(canal.uso) && !!canal.atendimento_empresa_id;
      if (emAtendimento && typeof this.aoReceber !== 'function') {
        if (m.em && (!this.pisos.get(canalId) || m.em < this.pisos.get(canalId))) this.pisos.set(canalId, m.em);
        recebimento.registrar(this.db, {
          empresaId: canal.atendimento_empresa_id,
          canalId,
          escopo: 'individual',
          tipo: 'falha_gravacao',
          motivo: 'entrada_ausente',
          detalhe: 'Canal em atendimento sem função de entrada configurada; mensagem não processada.',
          chave: m.id_provedor ? recebimento.chaves.individual(canalId, m.id_provedor) : null,
          mensagemEm: m.em || null,
        });
        this._log(canalId, 'error', 'Canal em atendimento sem função de entrada: a mensagem não pôde ser processada.');
        return;
      }
      const entrada = this.aoReceber?.(canalId, m);
      if (entrada && typeof entrada.catch === 'function') entrada.catch(() => this._log(canalId, 'error', 'Falha ao registrar a conversa. Confira as mensagens pendentes.'));
      this._avancarPonto(canalId, m.em);
    } catch (_) { this._semDestino(canalId, m); }
  }

  // Mensagem própria numa conversa individual (celular, outro aparelho ou a própria fila do Talk).
  // Espera o retorno do envio (o WhatsApp avisa a criação antes de o envio responder) e, enquanto
  // houver envio da fila em andamento para o mesmo destino, adia. Quem decide é o atendimento.
  _saidaPropria(canalId, dados, tentativa = 0) {
    if (this.bloqueados.has(canalId) || !this.aoSaidaExterna) return;
    const t = setTimeout(() => {
      try {
        const emAndamento = this.db.prepare(`SELECT 1 FROM mensagens WHERE canal_id = ? AND destino = ? AND estado = 'encaminhada' AND id_provedor IS NULL LIMIT 1`)
          .get(canalId, String(dados.para || ''));
        if (emAndamento && tentativa < MAX_ADIAMENTOS_SAIDA) return this._saidaPropria(canalId, dados, tentativa + 1);
        Promise.resolve(this.aoSaidaExterna(canalId, dados)).then((r) => {
          if (r?.estado === 'gravada') this._log(canalId, 'info', `Resposta pelo celular registrada no atendimento (${telefone.mascarar(dados.para)}).`);
          else if (r?.estado === 'nao_vinculada') this._log(canalId, 'warning', `Resposta própria para ${telefone.mascarar(dados.para)} não registrada: não foi possível ligá-la com segurança a um atendimento do IA Talk.`);
        }).catch(() => this._log(canalId, 'error', 'Falha ao registrar uma resposta feita pelo celular.'));
      } catch (_) { this._log(canalId, 'error', 'Falha ao registrar uma resposta feita pelo celular.'); }
    }, this.esperaSaidaPropriaMs);
    t.unref?.();
  }

  // Lacuna informada pelo processo do canal (o WhatsApp não devolveu parte do histórico): fica consultável.
  _lacuna(canalId, l = {}) {
    const canal = this.db.prepare('SELECT empresa_dona_id, atendimento_empresa_id FROM canais WHERE id = ?').get(canalId);
    if (!canal) return;
    let empresaId = canal.atendimento_empresa_id || canal.empresa_dona_id;
    let conversaWhatsappId = null;
    if (l.grupoRef) {
      const g = this.db.prepare(`SELECT cw.id, cw.empresa_id FROM conversas_whatsapp cw JOIN conversa_canais cc ON cc.conversa_whatsapp_id = cw.id
        WHERE cc.canal_id = ? AND cw.tipo = 'grupo' AND cw.grupo_ref = ? AND cw.importacao = 'corporativa' AND cw.situacao = 'ativa'`).get(canalId, l.grupoRef);
      if (!g) return; // grupo não corporativo: nada dele é registrado
      empresaId = g.empresa_id; conversaWhatsappId = g.id;
    }
    recebimento.registrar(this.db, { empresaId, canalId, conversaWhatsappId, escopo: l.grupoRef ? 'grupo' : (l.escopo === 'individual' ? 'individual' : 'canal'),
      tipo: 'lacuna', motivo: String(l.motivo || 'historico_indisponivel'), detalhe: l.detalhe || null,
      periodoDe: l.periodo_de || null, periodoAte: l.periodo_ate || null, quantidade: l.quantidade || 1 });
    this._log(canalId, 'warning', l.detalhe || 'Parte do histórico não pôde ser recuperada do WhatsApp (lacuna registrada).');
  }

  // Grupo (prova da Fase 1): a persistência decide autorização, repetição e identificadores.
  // Log só do que deu errado, sem texto nem grupo.
  _observarGrupo(canalId, dados) {
    if (!this.grupos) return;
    try {
      const r = this.grupos.registrar(canalId, dados);
      if (r?.estado === 'falhou') this._log(canalId, 'error', 'Falha ao gravar mensagem de grupo corporativo.');
    } catch (_) {
      this._log(canalId, 'error', 'Falha ao gravar mensagem de grupo corporativo.');
    }
  }

  _resumirDescartadas() {
    for (const [canalId, n] of this.descartadas) {
      if (n > 0) this._log(canalId, 'system', `Recebimento só de números de teste: ${n} mensagem(ns) de outros números ignorada(s) (conteúdo não gravado).`);
    }
    this.descartadas.clear();
  }

  // ── Ciclo de vida dos filhos ─────────────────────────────────────────────
  // Dados que o processo do canal recebe ao iniciar (sem conteúdo de mensagem): ponto de recuperação,
  // falhas abertas, telefones das conversas abertas e grupos observados. Devolve null sem canal.
  _dadosDeInicio(canalId) {
    // recebido_ate (P2): o processo do canal recupera o que chegou depois disso enquanto estava fora.
    // recuperar_desde: o ponto ou a falha de gravação aberta mais antiga, se anterior (contratos §16).
    const canal = this.db.prepare('SELECT id, sessao_id, provedor, recebido_ate, uso, atendimento_empresa_id FROM canais WHERE id = ?').get(canalId);
    if (!canal) return null;
    const limiteJanela = new Date(Date.now() - JANELA_WHATSAPP_MS).toISOString();
    const foraDaJanela = recebimento.encerrarForaDaJanela(this.db, canalId, limiteJanela);
    if (foraDaJanela) this._log(canalId, 'warning', `${foraDaJanela} mensagem(ns) com falha de gravação já fora do que o WhatsApp devolve: registradas como lacuna.`);
    const falha = recebimento.falhaMaisAntiga(this.db, canalId);
    canal.recuperar_desde = falha && (!canal.recebido_ate || falha < canal.recebido_ate) ? falha : canal.recebido_ate;
    // Conversas abertas do Talk neste número: a recuperação revê também as já lidas no celular e as
    // respostas feitas por lá (só os telefones; nada de conteúdo vai ao processo do canal).
    const emAtendimento = ['atendimento', 'compartilhado'].includes(canal.uso) && !!canal.atendimento_empresa_id;
    canal.capturar_saidas = emAtendimento;
    canal.conversas_abertas = emAtendimento ? this.db.prepare(`SELECT DISTINCT ct.telefone FROM conversas cv JOIN contatos ct ON ct.id = cv.contato_id
      WHERE cv.canal_id = ? AND cv.situacao = 'aberta' AND cv.conversa_whatsapp_id IS NULL ORDER BY cv.atualizada_em DESC LIMIT ${MAX_CONVERSAS_ABERTAS_RECUPERACAO}`)
      .all(canalId).map(r => r.telefone) : [];
    delete canal.uso; delete canal.atendimento_empresa_id;
    if (this.grupos) {
      // Por grupo: desde = classificação (nada anterior é importado); ponto = até onde já gravou, ou a
      // falha aberta mais antiga desse grupo, se anterior. O provedor revê a partir do ponto.
      canal.grupos_recuperacao = this.db.prepare(`SELECT cw.id, cw.grupo_ref, cw.classificada_em, cc.primeira_vez_em, cc.recebido_ate FROM conversa_canais cc
        JOIN conversas_whatsapp cw ON cw.id = cc.conversa_whatsapp_id
        WHERE cc.canal_id = ? AND cc.observa = 1 AND cw.tipo = 'grupo' AND cw.importacao = 'corporativa' AND cw.situacao = 'ativa'`).all(canalId)
        .map(g => {
          const falhaGrupo = recebimento.falhaMaisAntigaDoGrupo(this.db, canalId, g.id);
          const ponto = falhaGrupo && (!g.recebido_ate || falhaGrupo < g.recebido_ate) ? falhaGrupo : g.recebido_ate;
          return { grupoRef: g.grupo_ref, desde: g.classificada_em && g.classificada_em > g.primeira_vez_em ? g.classificada_em : g.primeira_vez_em, ponto: ponto || null };
        });
      canal.grupos_recebido_ate = this.db.prepare(`SELECT MIN(cc.recebido_ate) AS em FROM conversa_canais cc
        JOIN conversas_whatsapp cw ON cw.id = cc.conversa_whatsapp_id
        WHERE cc.canal_id = ? AND cc.observa = 1 AND cw.tipo = 'grupo'
          AND cw.importacao = 'corporativa' AND cw.situacao = 'ativa'`).get(canalId)?.em || null;
    }
    return canal;
  }

  iniciar(canalId) {
    if (this.filhos.has(canalId)) return true;
    this.bloqueados.delete(canalId);
    const canal = this._dadosDeInicio(canalId);
    if (!canal) return false;
    const ficha = this._pegarConcessao(canalId);
    if (ficha === null) {
      this._log(canalId, 'warning', 'Este canal já está conectado em outro processo do IA Talk. Nada foi feito.');
      return false;
    }
    const proc = fork(path.join(__dirname, 'runner.js'), [], { cwd: config.RAIZ_REPO, env: { ...process.env, ...this.envFilho }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const f = { proc, ficha, encerrando: false };
    this.filhos.set(canalId, f);
    this.pisos.delete(canalId); // o novo processo recupera a partir do ponto gravado (que nunca passou do piso)
    proc.on('message', (m) => this._doFilho(canalId, m));
    proc.on('exit', (codigo) => this._saiu(canalId, f, codigo));
    proc.send({ cmd: 'iniciar', canal, dirSessoes: this.dirSessoes, ...(this.grupos ? { observarGrupos: true } : {}) });
    return true;
  }

  _doFilho(canalId, { evento, dados = {} }) {
    if (this.bloqueados.has(canalId) && evento !== 'log' && evento !== 'erro') return;
    if (evento === 'estado') {
      if (dados.estado === 'conectado') this.tentativas.delete(canalId);
      this._mudarEstado(canalId, dados.estado, dados.detalhe || null);
    } else if (evento === 'qr') {
      this.qrs.set(canalId, dados);
      this.emitir(canalId, 'canal:qr', { canal_id: canalId, ...dados });
    } else if (evento === 'identidade' && dados.numero) {
      this._conferirNumero(canalId, dados.numero);
    } else if (evento === 'mensagem') {
      this._receber(canalId, dados);
    } else if (evento === 'observacao_grupo') {
      this._observarGrupo(canalId, dados);
    } else if (evento === 'saida_externa') {
      this._saidaPropria(canalId, dados);
    } else if (evento === 'lacuna') {
      this._lacuna(canalId, dados);
    } else if (evento === 'log') {
      this._log(canalId, dados.tipo || 'info', dados.mensagem);
    } else if (evento === 'status') {
      // Recibo do WhatsApp (enviada/entregue/lida): o despachante confere se a mensagem é do Talk.
      this.aoStatus?.(canalId, dados);
    } else if (evento === 'enviado') {
      const p = this.pendentesEnvio.get(dados.id);
      if (p) { this.pendentesEnvio.delete(dados.id); clearTimeout(p.timer); p.resolver(dados); }
    } else if (evento === 'grupos-listados') {
      const p = this.pendentesGrupos.get(dados.id);
      if (p) { this.pendentesGrupos.delete(dados.id); clearTimeout(p.timer); p.resolver(dados); }
    } else if (evento === 'erro') {
      this._log(canalId, 'error', dados.mensagem || 'Erro no processo do canal.');
    }
  }

  // Trava do número cadastrado: QR lido por outro celular → sai do WhatsApp
  // (o aparelho some da lista daquele celular), apaga a sessão e não liga de novo.
  _conferirNumero(canalId, numeroLido) {
    const canal = this.db.prepare('SELECT numero FROM canais WHERE id = ?').get(canalId);
    if (!canal) return;
    if (!canal.numero) {
      this.db.prepare('UPDATE canais SET numero = ? WHERE id = ?').run(numeroLido, canalId);
    } else if (!telefone.mesmoNumero(canal.numero, numeroLido)) {
      this.bloqueados.add(canalId);
      this.db.prepare('UPDATE canais SET ligado = 0 WHERE id = ?').run(canalId);
      const motivo = `O QR foi lido pelo número ${telefone.mascarar(numeroLido)}, mas este canal é do ${telefone.mascarar(canal.numero)}. Conexão desfeita; leia o QR com o celular certo.`;
      this.limparSessao(canalId, { desvincular: true })
        .catch(err => this._log(canalId, 'error', `Falha ao desfazer a conexão: ${err.message}`))
        .finally(() => this._mudarEstado(canalId, 'erro', motivo));
      return;
    }
    this._log(canalId, 'success', `Número conectado: ${telefone.mascarar(numeroLido)}.`);
  }

  _saiu(canalId, f, codigo) {
    if (this.filhos.get(canalId) === f) this.filhos.delete(canalId);
    this._devolverConcessao(canalId);
    if (f.encerrando) return;
    const canal = this.db.prepare('SELECT ligado FROM canais WHERE id = ?').get(canalId);
    if (!canal?.ligado) return;
    const n = (this.tentativas.get(canalId) || 0) + 1;
    this.tentativas.set(canalId, n);
    if (n > this.esperas.length) {
      this._mudarEstado(canalId, 'erro', `O processo do canal caiu ${n - 1} vezes seguidas. Verifique e clique em Reconectar.`);
      return;
    }
    const espera = this.esperas[n - 1];
    this._mudarEstado(canalId, 'reconectando', `O processo do canal encerrou (código ${codigo}). Nova tentativa em ${Math.round(espera / 1000)} s.`);
    const t = setTimeout(() => {
      const atual = this.db.prepare('SELECT ligado FROM canais WHERE id = ?').get(canalId);
      if (atual?.ligado) this.iniciar(canalId);
    }, espera);
    t.unref?.();
  }

  _encerrarFilho(canalId, cmd = 'parar') {
    const f = this.filhos.get(canalId);
    if (!f) return Promise.resolve(false);
    f.encerrando = true;
    return new Promise((resolve) => {
      const forcar = setTimeout(() => { try { f.proc.kill(); } catch (_) { /* já saiu */ } }, 15_000);
      f.proc.once('exit', () => { clearTimeout(forcar); resolve(true); });
      try { f.proc.send({ cmd }); } catch (_) { f.proc.kill(); }
    });
  }

  async parar(canalId) {
    const tinha = await this._encerrarFilho(canalId);
    if (!tinha) this._mudarEstado(canalId, 'parado');
  }

  async reiniciar(canalId) {
    await this._encerrarFilho(canalId);
    this.tentativas.delete(canalId);
    this._mudarEstado(canalId, 'reconectando', 'Reconexão pedida pelo usuário.');
    this.iniciar(canalId);
  }

  // Apaga a sessão do Talk (não toca na do IA Command). Com desvincular, sai do
  // WhatsApp antes (o aparelho some da lista do celular).
  async limparSessao(canalId, { desvincular = false } = {}) {
    if (this.filhos.has(canalId)) await this._encerrarFilho(canalId, desvincular ? 'desvincular' : 'limpar-sessao');
    const canal = this.db.prepare('SELECT sessao_id FROM canais WHERE id = ?').get(canalId);
    if (canal) require('fs').rmSync(path.join(this.dirSessoes, `session-${canal.sessao_id}`), { recursive: true, force: true });
    this.qrs.delete(canalId);
    this._mudarEstado(canalId, 'parado', 'Sessão limpa. Conecte de novo para gerar um QR Code.');
  }

  temSessao(canalId) {
    const canal = this.db.prepare('SELECT sessao_id FROM canais WHERE id = ?').get(canalId);
    return !!canal && require('fs').existsSync(path.join(this.dirSessoes, `session-${canal.sessao_id}`));
  }

  enviar(canalId, envelope, { tempoMs = 60_000 } = {}) {
    const f = this.filhos.get(canalId);
    if (!f) return Promise.resolve({ ok: false, tipo: 'temporario', codigo: 'canal_desconectado', mensagem: 'Canal não está conectado.' });
    const id = crypto.randomUUID();
    return new Promise((resolver) => {
      const timer = setTimeout(() => {
        this.pendentesEnvio.delete(id);
        resolver({ ok: false, tipo: 'desconhecido', codigo: 'sem_resposta', mensagem: 'O canal não respondeu a tempo; o envio pode ou não ter saído.' });
      }, tempoMs);
      this.pendentesEnvio.set(id, { resolver, timer });
      f.proc.send({ cmd: 'enviar', id, envelope: { ...envelope, arquivo: envelope.arquivo ? { ...envelope.arquivo, dados: undefined, base64: envelope.arquivo.dados.toString('base64') } : undefined } });
    });
  }

  listarGrupos(canalId, { tempoMs = 30_000 } = {}) {
    const f = this.filhos.get(canalId);
    if (!f) return Promise.resolve({ ok: false, codigo: 'canal_desconectado', mensagem: 'Canal não está conectado.', grupos: [] });
    const id = crypto.randomUUID();
    return new Promise((resolver) => {
      const timer = setTimeout(() => {
        this.pendentesGrupos.delete(id);
        resolver({ ok: false, codigo: 'sem_resposta', mensagem: 'O canal não respondeu a tempo.', grupos: [] });
      }, tempoMs);
      this.pendentesGrupos.set(id, { resolver, timer });
      f.proc.send({ cmd: 'listar-grupos', id });
    });
  }

  listarParticipantesGrupo(canalId, grupoRef, { tempoMs = 30_000 } = {}) {
    const f = this.filhos.get(canalId);
    if (!f) return Promise.resolve({ ok: false, codigo: 'canal_desconectado' });
    const id = crypto.randomUUID();
    return new Promise((resolver) => {
      const timer = setTimeout(() => {
        this.pendentesGrupos.delete(id);
        resolver({ ok: false, codigo: 'sem_resposta' });
      }, tempoMs);
      this.pendentesGrupos.set(id, { resolver, timer });
      f.proc.send({ cmd: 'listar-participantes-grupo', id, grupoRef });
    });
  }

  qrAtual(canalId) { return this.qrs.get(canalId) || null; }

  // Linha no Terminal do canal (usado pelo despachante de mensagens).
  log(canalId, tipo, mensagem, extra) { this._log(canalId, tipo, mensagem, extra); }

  // Só para testes automáticos (provedor simulado).
  _comandoTeste(canalId, cmd, dados) { this.filhos.get(canalId)?.proc.send({ cmd, dados }); }

  // ── Início e fim do serviço ──────────────────────────────────────────────
  iniciarTodos() {
    for (const c of this.db.prepare('SELECT id FROM canais WHERE ligado = 1').all()) this.iniciar(c.id);
    this._timers.push(setInterval(() => this._renovarConcessoes(), RENOVAR_MS), setInterval(() => this._resumirDescartadas(), RESUMO_DESCARTADAS_MS));
    this._timers.forEach(t => t.unref?.());
  }

  async pararTodos() {
    this._timers.forEach(clearInterval);
    this._resumirDescartadas();
    await Promise.all([...this.filhos.keys()].map(id => this._encerrarFilho(id)));
  }
}

module.exports = { SupervisorCanais, CONCESSAO_MS };
