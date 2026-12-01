'use strict';

// Atendimento (C9): regras de quem pode o quê, entrada de mensagens, ações sobre a
// conversa e retornos para o sistema de origem. Contrato: docs/contratos.md §8.
// O servidor simulado (backend/simulado/atendimento.js) segue as mesmas regras.
//
// Quem vê: atendente vê as conversas dos setores de que é membro e as que estão com ele;
// supervisão (admin_empresa, supervisor, quem cadastra setores, plataforma) vê todas da empresa.
// Fora disso a conversa "não existe" (404). Texto da conversa nunca vai para log.

const { erro } = require('../erros');
const { agora } = require('../ids');
const telefone = require('../seguranca/telefone');
const regras = require('../canais/regras');
const { ROTINAS } = require('../acesso/papeis');
const { aceitarEnvio, TEXTO_MAXIMO, LEGENDA_MAXIMA } = require('../mensagens/servico');
const armazem = require('../midias/armazem');
const repo = require('./repositorio');
const lote = require('./transferencia-lote');
const atuacao = require('../atuacao');
const horario = require('../lib/horario');
const menuSetores = require('../lib/menu-setores');
const gruposCorporativos = require('../grupos-corporativos');
const recebimento = require('../recebimento');
const { configDoSetor, configDaPolitica, configDoMenuDoCanal, efetivoDoSetor, BLOCOS_HERDAVEIS } = require('./config-onda1');

const LIMITE_NOTA = 2000;
const LIMITE_CONTEXTO = 4000;
const CODIGO_SETOR = /^[a-z0-9-]{2,30}$/;
const SISTEMA_ORIGEM = /^[a-z0-9-]{2,30}$/;
const ATALHO = /^\/[a-z0-9-]{2,30}$/;
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const SISTEMA = Object.freeze({ tipo: 'sistema', id: null, nome: 'IA Talk' });

const invalido = (campos) => erro('requisicao_invalida', 'Confira os campos destacados.', { campos });
const SEM_ACESSO_PROPRIO = () => erro('sem_permissao', 'Seu acesso a esta empresa foi encerrado. Fale com o administrador.');
const codigoDoNome = (nome) => String(nome).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
const textoEntre = (rotulo, max) => (v) => {
  const t = String(v ?? '').trim();
  return !t ? `Escreva ${rotulo}.` : t.length > max ? `Use no máximo ${max} caracteres.` : null;
};
function exigirCampos(corpo, validadores) {
  const campos = {};
  for (const [campo, fn] of Object.entries(validadores)) {
    const msg = fn(corpo?.[campo]);
    if (msg) campos[campo] = msg;
  }
  if (Object.keys(campos).length) throw invalido(campos);
}

// Validação do horário (§8.3): a mesma regra da biblioteca L1 (fuso válido, intervalos sem sobreposição…).
function validarHorario(h) {
  return h === undefined ? null : horario.validarHorario(h);
}
function validarForaHorario(f) {
  if (f === undefined) return null;
  if (!f || typeof f !== 'object' || typeof f.ligado !== 'boolean') return 'Informe ligado e texto.';
  const t = String(f.texto || '').trim();
  if (f.ligado && !t) return 'Escreva a mensagem de fora do horário.';
  return t.length > 1000 ? 'Use no máximo 1000 caracteres.' : null;
}

class Atendimento {
  // aoMudar(conversaId, { antes }) e aoItem(conversaId, item): avisos para o tempo real.
  // iaCommand: cliente das rotas internas do IA Command (número compartilhado, atendimento/ia-command.js).
  // aoAviso(canalId, texto): linha de aviso no Terminal do canal (sem texto de mensagem).
  constructor({ db, despachante = null, iaCommand = null, aoMudar = () => {}, aoItem = () => {}, aoEstadoItem = () => {}, aoAviso = () => {}, log = console }) {
    this.db = db;
    this.despachante = despachante;
    this.iaCommand = iaCommand;
    this.aoAviso = aoAviso;
    this._filas = new Map();       // canal → fila de mensagens (mantém a ordem na conferência com o IA Command)
    this._avisados = new Map();    // canal|motivo → quando avisou (no máximo 1 aviso a cada 10 min)
    this._sinc = new Map();
    this._pendentesAvisados = new Set(); // pendentes antigos já avisados (1 aviso por mensagem)        // conversa → fila de marcar/desmarcar no IA Command (mantém a ordem)
    this.esperasSincronizacao = [0, 2000, 10000]; // novas tentativas ao avisar o IA Command
    this.aoMudar = aoMudar;
    this.aoItem = aoItem;
    this.aoEstadoItem = aoEstadoItem;
    this.log = log;
  }

  // ── Acesso ────────────────────────────────────────────────────────────────
  // acesso = { empresaId, usuarioId, veTudo } (montado da sessão ou do socket).
  static acessoDe(contexto, rotinas = []) {
    return {
      empresaId: contexto.empresaId, usuarioId: contexto.usuarioId, rotinas: [...rotinas],
      veTudo: !!contexto.plataforma || ['admin_empresa', 'supervisor'].includes(contexto.papel) || rotinas.includes(ROTINAS.setores),
    };
  }

  // Número individual (modelo híbrido, atuacao/index.js; só existe com o esquema da prova): vale
  // apenas a autorização de ver nesta empresa — titular incluído, papel não conta (D11 pendente).
  podeVer(acesso, cv) {
    if (!cv || cv.empresa_id !== acesso.empresaId) return false;
    if (cv.conversa_whatsapp_id && !gruposCorporativos.permissoes(this.db, {
      empresaId: cv.empresa_id, usuarioId: acesso.usuarioId, conversaId: cv.conversa_whatsapp_id,
    }).ver) return false;
    if (atuacao.tipoDoCanal(this.db, cv.canal_id) === 'individual') {
      return atuacao.autorizacao(this.db, { empresaId: cv.empresa_id, canalId: cv.canal_id, usuarioId: acesso.usuarioId }).ver;
    }
    if (acesso.veTudo) return true;
    if (cv.triagem_desde && cv.situacao === 'aberta') return false; // no menu de setores: só a supervisão vê
    if (cv.responsavel_id === acesso.usuarioId) return true;
    return repo.setoresDoUsuario(this.db, acesso.empresaId, acesso.usuarioId).includes(cv.setor_id);
  }

  conversa(acesso, id) {
    const cv = repo.buscarConversa(this.db, acesso.empresaId, id);
    if (!this.podeVer(acesso, cv)) throw erro('nao_encontrado', 'Conversa não encontrada.');
    return cv;
  }

  // Trecho SQL de visibilidade (lista e contadores). Mesma regra do podeVer, número individual incluído.
  filtroVisivel(acesso, p) {
    p.empresa = acesso.empresaId;
    if (atuacao.ativo(this.db)) p.usuario = acesso.usuarioId;
    const base = acesso.veTudo ? 'cv.empresa_id = @empresa' : `(cv.empresa_id = @empresa AND NOT (cv.situacao = 'aberta' AND cv.triagem_desde IS NOT NULL)
      AND (cv.responsavel_id = @usuario OR cv.setor_id IN (SELECT setor_id FROM setor_membros WHERE usuario_id = @usuario)))`;
    if (!acesso.veTudo) p.usuario = acesso.usuarioId;
    const visivel = atuacao.filtroVisivel(this.db, base);
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('conversas') WHERE name = 'conversa_whatsapp_id'").get()) return visivel;
    p.usuario = acesso.usuarioId;
    return `(${visivel} AND (cv.conversa_whatsapp_id IS NULL OR EXISTS (
      SELECT 1 FROM grupo_autorizacoes ga JOIN conversas_whatsapp cw ON cw.id = ga.conversa_whatsapp_id AND cw.empresa_id = ga.empresa_id
      JOIN empresas e ON e.id = ga.empresa_id AND e.situacao = 'ativa'
      JOIN membros mb ON mb.empresa_id = ga.empresa_id AND mb.usuario_id = ga.usuario_id AND mb.situacao = 'ativo'
      JOIN usuarios u ON u.id = ga.usuario_id AND u.situacao = 'ativo'
      WHERE ga.conversa_whatsapp_id = cv.conversa_whatsapp_id AND ga.empresa_id = cv.empresa_id
      AND ga.usuario_id = @usuario AND ga.revogada_em IS NULL AND ga.pode_ver = 1
      AND cw.tipo = 'grupo' AND cw.importacao = 'corporativa'))) `;
  }

  // Número individual: só envia (e assume) quem tem autorização de enviar nele, nesta empresa.
  // Devolve o motivo, ou null (institucional e sem o modelo híbrido: nada muda).
  _bloqueioDoNumero(acesso, cv) {
    if (atuacao.tipoDoCanal(this.db, cv.canal_id) !== 'individual') return null;
    return atuacao.autorizacao(this.db, { empresaId: cv.empresa_id, canalId: cv.canal_id, usuarioId: acesso.usuarioId }).enviar
      ? null : 'Você não tem autorização para responder por este número individual.';
  }

  _bloqueioDoGrupo(acesso, cv) {
    if (!cv.conversa_whatsapp_id) return null;
    const permissao = gruposCorporativos.permissoes(this.db, { empresaId: cv.empresa_id,
      usuarioId: acesso.usuarioId, conversaId: cv.conversa_whatsapp_id });
    if (!permissao.enviar) return 'Você não tem autorização para responder neste grupo.';
    return gruposCorporativos.canaisDeEnvio(this.db, { empresaId: cv.empresa_id,
      usuarioId: acesso.usuarioId, conversaId: cv.conversa_whatsapp_id }).some(c => c.id === cv.canal_id)
      ? null : 'O número deste atendimento não está disponível para enviar neste grupo.';
  }

  contadores(acesso) {
    const p = {};
    const visivel = this.filtroVisivel(acesso, p);
    p.eu = acesso.usuarioId;
    // Em triagem (menu de setores) não conta em fila nem abertas: tem contador próprio (§9.3).
    const r = this.db.prepare(`SELECT SUM(CASE WHEN cv.triagem_desde IS NULL THEN 1 ELSE 0 END) AS abertas,
        SUM(CASE WHEN cv.responsavel_id IS NULL AND cv.triagem_desde IS NULL THEN 1 ELSE 0 END) AS fila,
        SUM(CASE WHEN cv.responsavel_id = @eu THEN 1 ELSE 0 END) AS minhas,
        SUM(CASE WHEN cv.triagem_desde IS NOT NULL THEN 1 ELSE 0 END) AS triagem FROM conversas cv WHERE ${visivel} AND cv.situacao = 'aberta'`).get(p);
    const setores = this.db.prepare(`SELECT s.id, s.nome FROM setores s WHERE s.empresa_id = @empresa AND s.situacao = 'ativo'
        ${acesso.veTudo ? '' : 'AND s.id IN (SELECT setor_id FROM setor_membros WHERE usuario_id = @usuario)'} ORDER BY s.nome`).all(p);
    const porSetor = this.db.prepare(`SELECT cv.setor_id, COUNT(*) AS abertas, SUM(CASE WHEN cv.responsavel_id IS NULL THEN 1 ELSE 0 END) AS na_fila
        FROM conversas cv WHERE ${visivel} AND cv.situacao = 'aberta' AND cv.triagem_desde IS NULL GROUP BY cv.setor_id`).all(p);
    const mapa = new Map(porSetor.map(x => [x.setor_id, x]));
    return {
      minhas: r.minhas || 0, fila: r.fila || 0, abertas: r.abertas || 0, triagem: r.triagem || 0,
      por_setor: setores.map(s => ({ id: s.id, nome: s.nome, abertas: mapa.get(s.id)?.abertas || 0, na_fila: mapa.get(s.id)?.na_fila || 0 })),
      atualizado_em: agora(),
    };
  }

  // Por que a resposta não sai (a tela desabilita o campo e mostra o motivo).
  bloqueioDoCanal(cv) {
    const canal = this.db.prepare('SELECT envio_modo, ligado, numeros_teste FROM canais WHERE id = ?').get(cv.canal_id);
    if (!canal || canal.envio_modo === 'desligado') return { codigo: 'envio_desligado', motivo: 'O envio está desligado neste canal.' };
    if (!canal.ligado) return { codigo: 'canal_desconectado', motivo: 'O canal está parado. A resposta sai quando ele for conectado.' };
    if (!cv.conversa_whatsapp_id && !regras.podeEnviarPara(canal, cv.contato_telefone)) return { codigo: 'sem_permissao', motivo: 'Este canal ainda envia só para os números de teste.' };
    return null;
  }

  envio(acesso, cv) {
    const motivo = cv.situacao === 'encerrada' ? 'Conversa encerrada. Reabra para responder.'
      : cv.responsavel_id && cv.responsavel_id !== acesso.usuarioId ? `Esta conversa está com ${cv.responsavel_nome}. Peça a transferência para responder.`
        : this._bloqueioDoNumero(acesso, cv) || this._bloqueioDoGrupo(acesso, cv) || this.bloqueioDoCanal(cv)?.motivo || null;
    return { pode_responder: !motivo, motivo, limite_caracteres: TEXTO_MAXIMO };
  }

  detalhe(acesso, cv) {
    const contato = repo.buscarContato(this.db, cv.empresa_id, cv.contato_id);
    return { ...repo.paraConversaResumo(this.db, cv), contato: repo.paraContato(this.db, contato), motivo_encerramento: cv.motivo_encerramento, envio: this.envio(acesso, cv) };
  }

  // ── Registro e avisos (um ponto só) ───────────────────────────────────────
  _item(cv, dados) {
    const it = repo.adicionarItem(this.db, cv.id, dados);
    this.aoItem(cv.id, repo.paraItem(it));
    return it;
  }
  _evento(cv, texto) { return this._item(cv, { categoria: 'evento', autor: SISTEMA, texto }); }
  _recarregar(cv) { return repo.buscarConversa(this.db, cv.empresa_id, cv.id); }
  _avisar(cv, antes = null) { this.aoMudar(cv.id, { empresaId: cv.empresa_id, antes }); }
  _quem(acesso) {
    const u = this.db.prepare('SELECT id, nome FROM usuarios WHERE id = ?').get(acesso.usuarioId);
    return u ? { id: u.id, nome: u.nome } : { id: acesso.usuarioId, nome: 'Administração' };
  }
  _setorPublico(setorId) {
    const s = this.db.prepare('SELECT codigo, nome FROM setores WHERE id = ?').get(setorId);
    return s ? { codigo: s.codigo, nome: s.nome } : null;
  }

  // ── Entrada (mensagem do WhatsApp num número em atendimento) ──────────────
  // Chamado pelo supervisor depois das regras de recebimento do canal. Grupos não viram conversa.
  // Número compartilhado: a mensagem só é do Talk se a pessoa NÃO é autorizada no IA Command ou
  // está em atendimento humano. Na dúvida (IA Command fora, sem canal, chave desligada) não grava:
  // a conversa pode ser do assistente do ERP. Devolve uma Promise (resolvida na ordem de chegada).
  // Durabilidade (contratos §16): quando esta função volta sem lançar, a mensagem já tem destino
  // gravado (conversa, fila de decisão ou fila de nova tentativa). Só então o supervisor avança o
  // ponto de controle. Se nem a fila de nova tentativa grava (banco fora), lança.
  receber(canalId, m) {
    const canal = this.db.prepare('SELECT id, uso, numero, atendimento_empresa_id, setor_padrao_id FROM canais WHERE id = ?').get(canalId);
    if (!canal || !['atendimento', 'compartilhado'].includes(canal.uso) || !canal.atendimento_empresa_id || !canal.setor_padrao_id) return null;
    if (m?.de?.tipo !== 'telefone' || !telefone.valido(m.de.valor)) return null;
    if (canal.uso === 'atendimento') {
      try {
        return this._gravarEntrada(canal, m);
      } catch (err) {
        // Sem identificador não há como reconhecer a mensagem depois: só a ocorrência (lança se nem ela grava).
        if (!m.id_provedor) throw err;
        this.db.prepare(`INSERT OR IGNORE INTO atendimento_entradas_pendentes (canal_id, mensagem_id, dados, criada_em) VALUES (?, ?, ?, ?)`)
          .run(canal.id, String(m.id_provedor), JSON.stringify(m), agora());
        recebimento.registrar(this.db, { empresaId: canal.atendimento_empresa_id, canalId: canal.id, escopo: 'individual', tipo: 'falha_gravacao',
          motivo: 'erro_banco', detalhe: 'A mensagem não foi gravada na conversa; ficou na fila de nova tentativa (a cada minuto).',
          chave: recebimento.chaves.individual(canal.id, m.id_provedor), mensagemEm: m.em || null });
        this.aoAviso(canal.id, 'Falha ao gravar uma mensagem recebida: ela ficou guardada para nova tentativa automática.');
        return null;
      }
    }
    // Sem o ID final da mensagem não há como decidir com o IA Command: não grava (o IA Command,
    // sem decisão, responde como sempre). Nunca usar o _serialized como plano B.
    if (!m.id_provedor || !m.id_decisao) {
      this.aoAviso(canal.id, 'Mensagem compartilhada sem identificador: não foi possível decidir com segurança.');
      return null;
    }
    this.db.prepare(`INSERT OR IGNORE INTO atendimento_entradas_pendentes (canal_id, mensagem_id, dados, criada_em) VALUES (?, ?, ?, ?)`)
      .run(canal.id, String(m.id_provedor), JSON.stringify(m), agora());
    return this._enfileirarPendente(canal.id, String(m.id_provedor));
  }

  _enfileirarPendente(canalId, mensagemId) {
    const fila = (this._filas.get(canalId) || Promise.resolve()).then(() => this._processarPendente(canalId, mensagemId));
    this._filas.set(canalId, fila.catch(() => {}));
    return fila;
  }

  async _processarPendente(canalId, mensagemId) {
    const pendente = this.db.prepare('SELECT * FROM atendimento_entradas_pendentes WHERE canal_id = ? AND mensagem_id = ?').get(canalId, mensagemId);
    if (!pendente) return null;
    const canal = this.db.prepare('SELECT id, uso, numero, atendimento_empresa_id, setor_padrao_id FROM canais WHERE id = ?').get(canalId);
    const m = JSON.parse(pendente.dados);
    // Canal de atendimento: é a fila de nova tentativa de uma gravação que falhou (receber()).
    if (canal?.uso === 'atendimento' && canal.atendimento_empresa_id && canal.setor_padrao_id) {
      this.db.prepare('UPDATE atendimento_entradas_pendentes SET ultima_tentativa_em = ?, tentativas = tentativas + 1 WHERE canal_id = ? AND mensagem_id = ?').run(agora(), canalId, mensagemId);
      const gravada = this._gravarEntrada(canal, m);
      this.db.prepare('DELETE FROM atendimento_entradas_pendentes WHERE canal_id = ? AND mensagem_id = ?').run(canalId, mensagemId);
      return gravada;
    }
    if (!canal || canal.uso !== 'compartilhado' || !canal.numero || !this.iaCommand) return null;
    this.db.prepare('UPDATE atendimento_entradas_pendentes SET ultima_tentativa_em = ?, tentativas = tentativas + 1 WHERE canal_id = ? AND mensagem_id = ?').run(agora(), canalId, mensagemId);
    let decisao;
    try { decisao = await this.iaCommand.decisao(canal.numero, m.de.valor, m.id_decisao, m.tipo === 'texto' ? m.texto : ''); } catch (_) { decisao = null; }
    if (decisao?.canal_encontrado && decisao.repassar_ligado === false) {
      this.db.prepare('DELETE FROM atendimento_entradas_pendentes WHERE canal_id = ? AND mensagem_id = ?').run(canalId, mensagemId);
      this._avisarUmaVez(canalId, 'chave_desligada');
      return null;
    }
    if (!decisao?.canal_encontrado || !decisao.repassar_ligado || !decisao.dono) {
      this._avisarUmaVez(canalId, !decisao ? 'sem_resposta' : !decisao.canal_encontrado ? 'sem_canal' : 'chave_desligada');
      return null;
    }
    // aguardar: o assistente pegou a mensagem de quem não é autorizado e ainda não respondeu. Fica
    // pendente (nova consulta a cada minuto); se ele não responder, o IA Command devolve "talk".
    if (decisao.dono === 'assistente' && decisao.aguardar) return null;
    if (decisao.dono === 'assistente') {
      this.db.prepare('DELETE FROM atendimento_entradas_pendentes WHERE canal_id = ? AND mensagem_id = ?').run(canalId, mensagemId);
      return null;
    }
    if (decisao.dono !== 'talk') return null;
    const gravada = this._gravarEntrada(canal, m);
    const jaGravada = gravada || this.db.prepare(`SELECT 1 FROM conversa_itens i JOIN conversas cv ON cv.id = i.conversa_id WHERE cv.canal_id = ? AND i.id_provedor = ?`).get(canalId, mensagemId);
    if (jaGravada) this.db.prepare('DELETE FROM atendimento_entradas_pendentes WHERE canal_id = ? AND mensagem_id = ?').run(canalId, mensagemId);
    return gravada;
  }

  async retomarPendentes() {
    const itens = this.db.prepare(`SELECT p.canal_id, p.mensagem_id, p.criada_em, c.uso FROM atendimento_entradas_pendentes p
      LEFT JOIN canais c ON c.id = p.canal_id ORDER BY p.criada_em, p.rowid`).all();
    for (const item of itens) {
      // Nova tentativa de gravação (canal de atendimento) não depende de decisão: tenta sempre.
      if (item.uso !== 'atendimento' && Date.now() - Date.parse(item.criada_em) >= 30 * 60 * 1000) {
        // Fica guardada (não some); o aviso sai uma vez por mensagem, não a cada minuto.
        const chave = `${item.canal_id}|${item.mensagem_id}`;
        if (!this._pendentesAvisados.has(chave)) {
          this._pendentesAvisados.add(chave);
          this.aoAviso(item.canal_id, 'Há mensagem compartilhada pendente há mais de 30 minutos; confira a conexão com o IA Command.');
        }
        continue;
      }
      await this._enfileirarPendente(item.canal_id, item.mensagem_id).catch(() => null);
    }
  }

  _avisarUmaVez(canalId, motivo) {
    const TEXTOS = {
      sem_resposta: 'Número compartilhado: o IA Command não respondeu à conferência. A mensagem não foi gravada (pode ser do assistente).',
      sem_canal: 'Número compartilhado: o IA Command não tem um canal com este número. Cadastre o número no canal do IA Command.',
      chave_desligada: 'Número compartilhado: no IA Command, "Deixar para o IA Talk atender" está desligado neste canal. Nenhuma conversa é gravada até ligar.',
    };
    const chave = `${canalId}|${motivo}`;
    if (Date.now() - (this._avisados.get(chave) || 0) < 10 * 60 * 1000) return;
    this._avisados.set(chave, Date.now());
    this.aoAviso(canalId, TEXTOS[motivo]);
  }

  // Grava a mensagem recebida na conversa aberta do contato (ou abre uma nova no setor padrão).
  _gravarEntrada(canal, m) {
    const canalId = canal.id;
    const empresaId = canal.atendimento_empresa_id;
    const chave = m.id_provedor ? recebimento.chaves.individual(canalId, m.id_provedor) : null;
    if (m.id_provedor && this.db.prepare(`SELECT 1 FROM conversa_itens i JOIN conversas cv ON cv.id = i.conversa_id
        WHERE cv.canal_id = ? AND i.id_provedor = ?`).get(canalId, m.id_provedor)) { recebimento.resolver(this.db, canalId, chave); return null; } // repetida
    // Apagada pela limpeza manual: a recuperação não a traz de volta (só o hash do identificador ficou).
    if (chave && recebimento.foiApagada(this.db, empresaId, [chave])) { recebimento.resolver(this.db, canalId, chave, 'apagada'); return null; }
    let enviouMenu = false;
    const guardadas = []; // arquivos gravados nesta entrada: saem do disco se a transação voltar
    const gravar = this.db.transaction(() => {
      const contato = repo.acharOuCriarContato(this.db, empresaId, m.de.valor, { nomeWhatsapp: m.nome || null });
      let aberta = repo.conversaAbertaDoContato(this.db, canalId, contato.id);
      const itens = [];
      const entrada = () => {
        const md = this._midiaDaEntrada(empresaId, canalId, aberta.id, m);
        if (md?.caminho) guardadas.push(md);
        itens.push(repo.adicionarItem(this.db, aberta.id, { categoria: 'mensagem', direcao: 'entrada', autor: { tipo: 'contato', id: contato.id, nome: contato.nome },
          tipo: md?.caminho ? armazem.tipoDoMime(md.mime) : (m.tipo || 'texto'), texto: m.texto || null, idProvedor: m.id_provedor || null,
          midiaId: md?.id || null, em: m.em || agora() }));
      };
      let triagem = false;
      if (!aberta) {
        const padrao = this.db.prepare("SELECT id, nome FROM setores WHERE id = ? AND situacao = 'ativo'").get(canal.setor_padrao_id);
        if (!padrao) return null;
        // Menu de setores (§9.3): com 2+ opções e o canal podendo responder a este número, a conversa
        // nasce em triagem; com 1 opção vai direto para ela; sem menu, para o setor padrão.
        const menu = this._menuDoCanal(canalId, empresaId);
        let setor = padrao;
        if (menu?.opcoes.length === 1) setor = this.db.prepare('SELECT id, nome FROM setores WHERE id = ?').get(menu.opcoes[0].setor_id) || padrao;
        else if (menu?.opcoes.length > 1 && !this.bloqueioDoCanal({ canal_id: canalId, contato_telefone: contato.telefone })) triagem = true;
        aberta = { id: repo.criarConversa(this.db, { empresaId, canalId, contatoId: contato.id, setorId: setor.id }) };
        if (triagem) repo.atualizarConversa(this.db, aberta.id, { triagem_desde: agora(), triagem_tentativas: 0 });
        itens.push(repo.adicionarItem(this.db, aberta.id, { categoria: 'evento', autor: SISTEMA, em: m.em || agora(),
          texto: triagem ? 'Conversa aberta: aguardando a escolha do setor no menu.' : `Conversa aberta no setor ${setor.nome}.` }));
        entrada();
        if (triagem) { itens.push(this._enviarSistema(aberta.id, menu.texto)); enviouMenu = true; }
      } else if (aberta.triagem_desde) {
        entrada();
        const r = this._escolherNoMenu(aberta, canal, m.texto);
        itens.push(...r.itens);
        triagem = !r.saiu;
        enviouMenu = r.enviou;
      } else {
        entrada();
      }
      this.db.prepare('UPDATE conversas SET nao_lidas = nao_lidas + 1 WHERE id = ?').run(aberta.id);
      recebimento.resolver(this.db, canalId, chave);
      return { id: aberta.id, empresa_id: empresaId, itens, triagem };
    });
    let cv;
    try { cv = gravar(); } catch (err) { guardadas.forEach(armazem.descartar); throw err; }
    if (!cv) return null;
    // Avisos só depois de gravado (a tela nunca vê o que não está no banco).
    for (const it of cv.itens) this.aoItem(cv.id, repo.paraItem(it));
    if (enviouMenu) this.despachante?.acordar();
    if (!cv.triagem) this._avisoForaDoHorario(cv.id, cv.empresa_id, m.em || agora()); // no menu ainda não há setor
    this._avisar(cv);
    return { id: cv.id, empresa_id: cv.empresa_id };
  }

  // Arquivo de uma mensagem recebida (§10.6): guarda (tipo pelo conteúdo) ou registra por que não guardou.
  // Nunca derruba a mensagem: ela aparece com a explicação. Dentro da transação de quem chama.
  // Arquivo não guardado (validação, disco ou WhatsApp): linha indisponível com o motivo e ocorrência
  // consultável. O texto da mensagem é gravado; nunca se afirma que o arquivo foi preservado.
  _midiaDaEntrada(empresaId, canalId, conversaId, m) {
    const base = { empresaId, canalId, conversaId, direcao: 'entrada' };
    const indisponivel = (dadosLinha) => {
      const md = armazem.registrarIndisponivel(this.db, { ...base, ...dadosLinha });
      recebimento.registrar(this.db, { empresaId, canalId, escopo: 'individual', tipo: 'midia_nao_guardada', motivo: dadosLinha.detalhe || dadosLinha.motivo,
        detalhe: armazem.DETALHES[dadosLinha.detalhe] || 'Anexo não guardado.', mensagemEm: m.em || null });
      return md;
    };
    if (m.arquivo?.base64) {
      const dados = Buffer.from(String(m.arquivo.base64), 'base64');
      try {
        return armazem.guardar(this.db, { ...base, nome: m.arquivo.nome, dados, voz: !!m.arquivo.voz, recebido: true });
      } catch (err) {
        const motivo = armazem.motivoDoErro(err);
        if (!motivo) throw err;
        return indisponivel({ nome: m.arquivo.nome, tamanho: dados.length, voz: !!m.arquivo.voz, ...motivo });
      }
    }
    if (m.arquivo_falha) {
      const f = m.arquivo_falha;
      const motivo = ['grande', 'falhou'].includes(f.motivo) ? f.motivo : 'falhou';
      return indisponivel({ nome: f.nome, mime: f.mime, tamanho: Number(f.tamanho) || 0, voz: !!f.voz, motivo,
        detalhe: motivo === 'grande' ? 'acima_do_limite' : (armazem.DETALHES[f.detalhe] ? f.detalhe : 'download_falhou') });
    }
    return null;
  }

  // ── Resposta feita pelo celular (mensagem própria que não saiu pela fila do Talk) ──
  // s = { id_provedor, id_decisao, para, tipo, texto, em, arquivo?, arquivo_falha? } do processo do canal.
  // Só é gravada quando dá para ligar com segurança a um atendimento do Talk: conversa ABERTA do
  // contato neste número. No número compartilhado, ainda é preciso o IA Command confirmar que a
  // pessoa não é do assistente (não autorizada lá, ou em atendimento humano) e não haver decisão
  // pendente do contato: a mensagem própria pode ser resposta do assistente do ERP. Sem isso, nada
  // do conteúdo é gravado. Devolve { estado } ('gravada' | 'repetida' | 'do_talk' | 'sem_atendimento' |
  // 'nao_vinculada' | 'apagada' | 'ignorada').
  async registrarSaidaExterna(canalId, s) {
    const canal = this.db.prepare('SELECT id, uso, numero, atendimento_empresa_id FROM canais WHERE id = ?').get(canalId);
    if (!canal || !['atendimento', 'compartilhado'].includes(canal.uso) || !canal.atendimento_empresa_id) return { estado: 'ignorada' };
    if (!s?.id_provedor || !telefone.valido(s.para)) return { estado: 'ignorada' };
    const empresaId = canal.atendimento_empresa_id;
    const doTalk = () => this.db.prepare('SELECT 1 FROM mensagens WHERE canal_id = ? AND id_provedor = ?').get(canalId, s.id_provedor);
    const jaGravada = () => this.db.prepare(`SELECT 1 FROM conversa_itens i JOIN conversas cv ON cv.id = i.conversa_id
      WHERE cv.canal_id = ? AND i.id_provedor = ?`).get(canalId, s.id_provedor);
    if (doTalk()) return { estado: 'do_talk' };
    if (jaGravada()) return { estado: 'repetida' };
    if (recebimento.foiApagada(this.db, empresaId, [recebimento.chaves.individual(canalId, s.id_provedor)])) return { estado: 'apagada' };
    const contato = this.db.prepare('SELECT id FROM contatos WHERE empresa_id = ? AND telefone = ?').get(empresaId, s.para);
    const aberta = contato && repo.conversaAbertaDoContato(this.db, canalId, contato.id);
    if (!aberta) return { estado: 'sem_atendimento' };
    const naoVinculada = (motivo, detalhe) => {
      recebimento.registrar(this.db, { empresaId, canalId, escopo: 'individual', tipo: 'saida_nao_vinculada', motivo, detalhe,
        chave: recebimento.chaves.individual(canalId, s.id_provedor), mensagemEm: s.em || null });
      return { estado: 'nao_vinculada' };
    };
    if (canal.uso === 'compartilhado') {
      const pendente = this.db.prepare(`SELECT dados FROM atendimento_entradas_pendentes WHERE canal_id = ?`).all(canalId)
        .some(r => { try { return JSON.parse(r.dados)?.de?.valor === s.para; } catch (_) { return false; } });
      if (pendente) return naoVinculada('decisao_pendente', 'Resposta própria no número compartilhado com decisão ainda pendente com o IA Command: não gravada (pode ser do assistente).');
      const r = this.iaCommand ? await this.iaCommand.mensagem(canal.numero, s.para, '', { apenasConsulta: true }).catch(() => null) : null;
      const segura = r?.canal_encontrado === true && r.repassar_ligado !== false && (r.autorizado === false || r.em_atendimento === true);
      if (!segura) return naoVinculada('sem_confirmacao_ia_command', 'Resposta própria no número compartilhado sem confirmação do IA Command de que a pessoa está com o IA Talk: não gravada.');
    }
    // A conferência com o IA Command é assíncrona: tudo é conferido de novo dentro da transação.
    const guardadas = [];
    let item = null;
    try {
      item = this.db.transaction(() => {
        if (doTalk() || jaGravada()) return null;
        const cv = repo.conversaAbertaDoContato(this.db, canalId, contato.id);
        if (!cv || cv.id !== aberta.id) return null;
        const md = this._midiaDaEntrada(empresaId, canalId, cv.id, s);
        if (md?.caminho) guardadas.push(md);
        if (md) this.db.prepare("UPDATE midias SET direcao = 'saida' WHERE id = ?").run(md.id);
        return repo.adicionarItem(this.db, cv.id, { categoria: 'mensagem', direcao: 'saida',
          autor: { tipo: 'atendente', id: null, nome: 'Pelo celular (fora do IA Talk)' },
          tipo: md?.caminho ? armazem.tipoDoMime(md.mime) : (s.tipo || 'texto'), texto: s.texto || null, idProvedor: s.id_provedor,
          midiaId: md?.id || null, em: s.em || agora() });
      }).immediate();
    } catch (err) { guardadas.forEach(armazem.descartar); throw err; }
    if (!item) return { estado: doTalk() ? 'do_talk' : 'repetida' };
    this.aoItem(aberta.id, repo.paraItem(item));
    this._avisar(this._recarregar({ id: aberta.id, empresa_id: empresaId }) || aberta);
    return { estado: 'gravada', conversaId: aberta.id };
  }

  // ── Menu de setores (§9.3; leitura da resposta pela biblioteca X1) ─────────
  // Configuração do menu no canal + opções (setores ativos da empresa com "aparece no menu" e, no
  // número institucional com lista de setores — modelo híbrido, atuacao/index.js —, só os da lista).
  // Recalculado a cada resposta: mudar a lista vale na próxima. Devolve null com o menu desligado.
  _menuDoCanal(canalId, empresaId) {
    const c = this.db.prepare('SELECT menu FROM canais WHERE id = ?').get(canalId);
    const cfg = { ...configDoMenuDoCanal({}), ...repo.json(c?.menu, {}) };
    if (!cfg.ligado) return null;
    const setores = this.db.prepare("SELECT * FROM setores WHERE empresa_id = ? AND situacao = 'ativo'").all(empresaId)
      .filter(s => atuacao.setorNoCanal(this.db, { empresaId, canalId, setorId: s.id }))
      .map(s => ({ s, menu: repo.onda1DoSetor(s).menu })).filter(x => x.menu.aparece)
      .map(({ s, menu }) => ({ id: s.id, nome: s.nome, opcao_texto: menu.texto || undefined, ordem: menu.ordem }));
    return { cfg, ...menuSetores.montarMenu({ saudacao: cfg.saudacao, setores }) };
  }

  // Mensagem automática do Talk ao contato (menu): fila de envio + item na conversa. Dentro da transação de quem chama.
  _enviarSistema(conversaId, texto) {
    const cv = this.db.prepare('SELECT c.*, ct.telefone AS contato_telefone FROM conversas c JOIN contatos ct ON ct.id = c.contato_id WHERE c.id = ?').get(conversaId);
    const m = aceitarEnvio(this.db, { empresaId: cv.empresa_id, canalId: cv.canal_id, para: cv.contato_telefone, texto, origem: 'automatica',
      correlacaoId: cv.protocolo, metadados: { conversa_id: cv.id } });
    return repo.adicionarItem(this.db, cv.id, { categoria: 'mensagem', direcao: 'saida', autor: SISTEMA, tipo: 'texto', texto: m.conteudo, mensagemId: m.id });
  }

  // Sai do menu para o setor padrão do canal (sem escolha ou sem resposta no tempo). Dentro da transação.
  _triagemParaPadrao(cv, canalId, motivo) {
    const canal = this.db.prepare('SELECT setor_padrao_id FROM canais WHERE id = ?').get(canalId);
    const padrao = this.db.prepare("SELECT id, nome FROM setores WHERE id = ? AND situacao = 'ativo'").get(canal?.setor_padrao_id)
      || this.db.prepare('SELECT id, nome FROM setores WHERE id = ?').get(cv.setor_id);
    repo.atualizarConversa(this.db, cv.id, { setor_id: padrao.id, triagem_desde: null, triagem_tentativas: 0 });
    return repo.adicionarItem(this.db, cv.id, { categoria: 'evento', autor: SISTEMA, texto: `${motivo}: setor padrão (${padrao.nome}).` });
  }

  // Resposta do contato com a conversa em triagem. Nunca escolhe por adivinhação: na dúvida, repete o menu.
  // Devolve { itens, saiu, enviou } (saiu = foi para um setor; enviou = mandou mensagem ao contato).
  _escolherNoMenu(cv, canal, texto) {
    const menu = this._menuDoCanal(canal.id, cv.empresa_id);
    if (!menu || !menu.opcoes.length) return { itens: [this._triagemParaPadrao(cv, canal.id, 'Menu indisponível')], saiu: true, enviou: false };
    const r = menuSetores.interpretarResposta(String(texto || ''), menu.opcoes);
    const escolhido = r.setor_id && atuacao.setorNoCanal(this.db, { empresaId: cv.empresa_id, canalId: canal.id, setorId: r.setor_id })
      && this.db.prepare("SELECT id, nome FROM setores WHERE id = ? AND empresa_id = ? AND situacao = 'ativo'").get(r.setor_id, cv.empresa_id);
    if (escolhido) {
      repo.atualizarConversa(this.db, cv.id, { setor_id: escolhido.id, triagem_desde: null, triagem_tentativas: 0 });
      return { itens: [repo.adicionarItem(this.db, cv.id, { categoria: 'evento', autor: SISTEMA, texto: `Escolheu o setor ${escolhido.nome}.` })], saiu: true, enviou: false };
    }
    const tentativas = (cv.triagem_tentativas || 0) + (r.ajuda ? 0 : 1); // "menu"/"0" só mostra de novo
    if (menuSetores.proximaAcao({ tentativas, maxTentativas: menu.cfg.tentativas }) === 'setor_padrao') {
      return { itens: [this._triagemParaPadrao(cv, canal.id, 'Sem escolha')], saiu: true, enviou: false };
    }
    repo.atualizarConversa(this.db, cv.id, { triagem_tentativas: tentativas });
    return { itens: [this._enviarSistema(cv.id, r.ajuda ? menu.texto : `Não entendi a opção. ${menu.texto}`)], saiu: false, enviou: true };
  }

  // Menu sem resposta no tempo do canal → setor padrão (roda a cada minuto, junto dos batimentos).
  vencerTriagens(agoraMs = Date.now()) {
    const abertas = this.db.prepare(`SELECT cv.id, cv.empresa_id, cv.canal_id, cv.setor_id, cv.triagem_desde, cn.menu FROM conversas cv
        JOIN canais cn ON cn.id = cv.canal_id WHERE cv.situacao = 'aberta' AND cv.triagem_desde IS NOT NULL`).all();
    let vencidas = 0;
    for (const cv of abertas) {
      const tempoMin = { ...configDoMenuDoCanal({}), ...repo.json(cv.menu, {}) }.tempo_min;
      if (agoraMs - Date.parse(cv.triagem_desde) < tempoMin * 60_000) continue;
      const it = this.db.transaction(() => {
        // Confere de novo dentro da transação: a pessoa pode ter escolhido no mesmo instante.
        const atual = this.db.prepare('SELECT triagem_desde FROM conversas WHERE id = ?').get(cv.id);
        return atual?.triagem_desde === cv.triagem_desde ? this._triagemParaPadrao(cv, cv.canal_id, 'Sem resposta ao menu') : null;
      })();
      if (!it) continue;
      vencidas++;
      this.aoItem(cv.id, repo.paraItem(it));
      this._avisoForaDoHorario(cv.id, cv.empresa_id, agora());
      this._avisar(cv);
    }
    return vencidas;
  }

  // Fora do horário do setor, com a mensagem ligada: UMA resposta automática por conversa a cada
  // 12 h (§8.6), respeitando as regras de envio do canal. A janela é gravada de forma atômica
  // (duas mensagens chegando juntas não disparam dois avisos). Nada mais responde sozinho.
  _avisoForaDoHorario(conversaId, empresaId, instante) {
    try {
      const cv = repo.buscarConversa(this.db, empresaId, conversaId);
      const setor = cv && this.db.prepare('SELECT horario, fora_horario FROM setores WHERE id = ?').get(cv.setor_id);
      if (!setor) return null;
      const fora = repo.json(setor.fora_horario, {});
      const texto = String(fora.texto || '').trim();
      if (!fora.ligado || !texto) return null;
      if (horario.dentroDoHorario(repo.json(setor.horario, {}), instante)) return null;
      if (this.bloqueioDoCanal(cv)) return null;
      const limite = new Date(Date.parse(instante) - horario.JANELA_AVISO_PADRAO_MS).toISOString();
      // Reserva da janela + mensagem na fila + item na conversa: tudo ou nada (falha = janela livre).
      const it = this.db.transaction(() => {
        const r = this.db.prepare(`UPDATE conversas SET ultimo_aviso_fora_horario_em = ? WHERE id = ?
            AND (ultimo_aviso_fora_horario_em IS NULL OR ultimo_aviso_fora_horario_em <= ?)`).run(instante, cv.id, limite);
        if (!r.changes) return null;
        const m = aceitarEnvio(this.db, { empresaId: cv.empresa_id, canalId: cv.canal_id, para: cv.contato_telefone, texto, origem: 'automatica',
          correlacaoId: cv.protocolo, metadados: { conversa_id: cv.id } });
        return repo.adicionarItem(this.db, cv.id, { categoria: 'mensagem', direcao: 'saida', autor: SISTEMA, tipo: 'texto', texto: m.conteudo, mensagemId: m.id });
      })();
      if (!it) return null;
      this.aoItem(cv.id, repo.paraItem(it));
      this.despachante?.acordar();
      return it;
    } catch (err) {
      this.log?.error?.(`[IA Talk] Aviso de fora do horário não enviado (conversa ${conversaId}): ${err.message}`);
      return null;
    }
  }

  // ── Ações ─────────────────────────────────────────────────────────────────
  _exigirAberta(cv) { if (cv.situacao !== 'aberta') throw erro('conflito', 'Conversa encerrada. Reabra para continuar.'); }
  // Atribuição de responsável: a pessoa precisa estar ativa e com vínculo ativo na empresa (a
  // administração da plataforma entra sem vínculo, como na sessão, mas não se foi inativada aqui).
  // Chamar DENTRO da transação que grava o responsável: se a inativação vencer a corrida, a gravação
  // é desfeita (a inativação, por sua vez, recusa quem ainda tem atendimento — rotas/admin.js).
  _exigirQuePossaReceber(usuarioId, empresaId, falha) {
    const ok = this.db.prepare(`SELECT 1 FROM usuarios u
        LEFT JOIN membros mb ON mb.usuario_id = u.id AND mb.empresa_id = ?
       WHERE u.id = ? AND u.situacao = 'ativo'
         AND (mb.situacao = 'ativo' OR (mb.id IS NULL AND u.administrador_plataforma = 1))`).get(empresaId, usuarioId);
    if (!ok) throw falha();
  }

  _exigirDonoOuSupervisao(acesso, cv) {
    if (cv.responsavel_id && cv.responsavel_id !== acesso.usuarioId && !acesso.veTudo) {
      throw erro('sem_permissao', `Esta conversa está com ${cv.responsavel_nome}. Só quem está com ela ou a supervisão pode fazer isso.`);
    }
  }

  assumir(acesso, id) {
    const cv = this.conversa(acesso, id);
    this._exigirAberta(cv);
    if (cv.triagem_desde) throw erro('conflito', 'Esta conversa ainda está no menu de setores. Transfira para um setor para atender.');
    if (cv.responsavel_id === acesso.usuarioId) return cv; // repetir não muda nada
    const semNumero = this._bloqueioDoNumero(acesso, cv) || this._bloqueioDoGrupo(acesso, cv); // número individual ou grupo: só assume quem pode responder
    if (semNumero) throw erro('sem_permissao', semNumero);
    const quem = this._quem(acesso);
    // Disputa: só um UPDATE vence (responsavel_id ainda nulo). Quem assume é conferido na mesma
    // transação: inativado depois da validação da sessão (ex.: enquanto o anexo subia) não recebe.
    const ok = this.db.transaction(() => {
      this._exigirQuePossaReceber(quem.id, cv.empresa_id, SEM_ACESSO_PROPRIO);
      const r = this.db.prepare(`UPDATE conversas SET responsavel_id = ?, atualizada_em = ? WHERE id = ? AND situacao = 'aberta' AND responsavel_id IS NULL`)
        .run(quem.id, agora(), cv.id);
      if (!r.changes) return false;
      repo.registrarRetornos(this.db, cv, 'conversa.assumida', { responsavel: quem });
      return true;
    }).immediate();
    if (!ok) {
      const atual = this._recarregar(cv);
      throw erro('conflito', atual.responsavel_id ? `${atual.responsavel_nome} já assumiu esta conversa.` : 'A conversa mudou. Recarregue e tente de novo.');
    }
    this._evento(cv, `${quem.nome} assumiu a conversa.`);
    const nova = this._recarregar(cv);
    this._avisar(nova);
    return nova;
  }

  devolver(acesso, id) {
    const cv = this.conversa(acesso, id);
    this._exigirAberta(cv);
    if (!cv.responsavel_id) throw erro('conflito', 'Esta conversa já está na fila.');
    this._exigirDonoOuSupervisao(acesso, cv);
    this.db.transaction(() => {
      repo.atualizarConversa(this.db, cv.id, { responsavel_id: null });
      repo.registrarRetornos(this.db, cv, 'conversa.devolvida', { setor: this._setorPublico(cv.setor_id) });
    })();
    this._evento(cv, `${this._quem(acesso).nome} devolveu a conversa para a fila do setor ${cv.setor_nome}.`);
    const nova = this._recarregar(cv);
    this._avisar(nova, cv);
    return nova;
  }

  transferir(acesso, id, b = {}) {
    const cv = this.conversa(acesso, id);
    this._exigirAberta(cv);
    this._exigirDonoOuSupervisao(acesso, cv);
    if (!b.setor_id && !b.responsavel_id) throw erro('requisicao_invalida', 'Escolha o setor ou a pessoa que vai receber a conversa.', { campos: { setor_id: 'Escolha o setor ou a pessoa.' } });
    const destino = b.setor_id ? repo.buscarSetor(this.db, acesso.empresaId, b.setor_id) : repo.buscarSetor(this.db, acesso.empresaId, cv.setor_id);
    if (!destino) throw erro('nao_encontrado', 'Setor não encontrado.');
    if (destino.situacao !== 'ativo') throw invalido({ setor_id: 'Este setor está inativo.' });
    // Número institucional com lista de setores (modelo híbrido): o setor de destino precisa atender por ele.
    if (!atuacao.setorNoCanal(this.db, { empresaId: cv.empresa_id, canalId: cv.canal_id, setorId: destino.id })) {
      throw invalido({ setor_id: `O setor ${destino.nome} não atende por este número.` });
    }
    // Pessoa de destino: ativa, com vínculo ativo e no setor (ativo). Conferida aqui (erro rápido no
    // formulário) e de novo na transação que grava: a inativação pode vencer a corrida entre as duas.
    const acharPessoa = () => this.db.prepare(`SELECT u.id, u.nome FROM setor_membros sm JOIN usuarios u ON u.id = sm.usuario_id
          JOIN membros mb ON mb.usuario_id = u.id AND mb.empresa_id = ? AND mb.situacao = 'ativo'
          JOIN setores s ON s.id = sm.setor_id AND s.situacao = 'ativo'
          WHERE sm.setor_id = ? AND u.id = ? AND u.situacao = 'ativo'`).get(acesso.empresaId, destino.id, String(b.responsavel_id)) || null;
    const foraDoSetor = () => invalido({ responsavel_id: `Escolha alguém do setor ${destino.nome} ou troque o setor.` });
    // Número individual: a pessoa precisa JÁ ter autorização de ver e enviar nele (transferir não concede).
    const semNumero = () => invalido({ responsavel_id: 'Esta pessoa não tem autorização para atender por este número individual.' });
    const conferirPessoa = () => {
      const p = acharPessoa();
      if (!p) throw foraDoSetor();
      if (!atuacao.podeContinuar(this.db, { ...cv, setor_id: destino.id }, p.id).ok) throw semNumero();
      if (cv.conversa_whatsapp_id) {
        const pode = gruposCorporativos.permissoes(this.db, { empresaId: cv.empresa_id, usuarioId: p.id,
          conversaId: cv.conversa_whatsapp_id }).enviar
          && gruposCorporativos.canaisDeEnvio(this.db, { empresaId: cv.empresa_id, usuarioId: p.id,
            conversaId: cv.conversa_whatsapp_id }).some(c => c.id === cv.canal_id);
        if (!pode) throw invalido({ responsavel_id: 'Esta pessoa não tem autorização para atender por este grupo e número.' });
      }
      return p;
    };
    let pessoa = null;
    if (b.responsavel_id) pessoa = conferirPessoa();
    if (b.nota !== undefined) exigirCampos(b, { nota: textoEntre('a nota', LIMITE_NOTA) });
    const quem = this._quem(acesso);
    this.db.transaction(() => {
      if (pessoa) conferirPessoa();
      if (this.db.prepare('SELECT situacao FROM conversas WHERE id = ?').get(cv.id)?.situacao !== 'aberta') {
        throw erro('conflito', 'Conversa encerrada. Reabra para continuar.');
      }
      // Transferir tira do menu de setores (só a supervisão vê conversas em triagem).
      repo.atualizarConversa(this.db, cv.id, { setor_id: destino.id, responsavel_id: pessoa?.id || null, triagem_desde: null, triagem_tentativas: 0 });
      repo.registrarRetornos(this.db, cv, 'conversa.transferida', { setor: { codigo: destino.codigo, nome: destino.nome }, responsavel: pessoa });
    }).immediate();
    this._evento(cv, pessoa ? `${quem.nome} transferiu para ${pessoa.nome} (${destino.nome}).` : `${quem.nome} transferiu para o setor ${destino.nome}.`);
    if (b.nota) this._item(cv, { categoria: 'nota', autor: { tipo: 'atendente', ...quem }, texto: String(b.nota).trim() });
    const nova = this._recarregar(cv);
    this._avisar(nova, cv);
    return nova;
  }

  // Transferência em lote antes da inativação (atendimento/transferencia-lote.js): tudo ou nada,
  // conferido no servidor; avisos do tempo real só depois do commit.
  atendimentosEmAndamento(acesso, usuarioId) { return lote.listar(this, acesso, usuarioId); }
  transferirLote(acesso, usuarioId, corpo, opcoes) { return lote.transferir(this, acesso, usuarioId, corpo, opcoes); }

  encerrar(acesso, id, { motivo } = {}) {
    const cv = this.conversa(acesso, id);
    this._exigirAberta(cv);
    this._exigirDonoOuSupervisao(acesso, cv);
    const m = String(motivo || '').trim();
    if (m.length > 200) throw invalido({ motivo: 'Use no máximo 200 caracteres.' });
    const quem = this._quem(acesso);
    const t = agora();
    this.db.transaction(() => {
      this.db.prepare("UPDATE conversa_itens SET grupo_nao_lida = 0 WHERE conversa_id = ? AND conversa_mensagem_id IS NOT NULL AND categoria = 'mensagem'").run(cv.id);
      repo.atualizarConversa(this.db, cv.id, { situacao: 'encerrada', responsavel_id: cv.responsavel_id || quem.id, motivo_encerramento: m || null,
        nao_lidas: 0, encerrada_em: t, atualizada_em: t });
      repo.registrarRetornos(this.db, { ...cv, situacao: 'encerrada' }, 'conversa.encerrada', {
        motivo: m || null, responsavel: cv.responsavel_id ? { id: cv.responsavel_id, nome: cv.responsavel_nome } : quem, encerrada_em: t });
    })();
    this._evento(cv, `${quem.nome} encerrou a conversa${m ? `: ${m}` : ''}.`);
    this.sincronizacao = this._desmarcarNoIaCommand(cv);
    const nova = this._recarregar(cv);
    this._avisar(nova);
    return nova;
  }

  reabrir(acesso, id) {
    const cv = this.conversa(acesso, id);
    if (cv.situacao !== 'encerrada') throw erro('conflito', 'Esta conversa já está aberta.');
    const outra = repo.conversaAbertaDoContato(this.db, cv.canal_id, cv.contato_id);
    if (outra) {
      const p = this.db.prepare('SELECT protocolo FROM conversas WHERE id = ?').get(outra.id);
      throw erro('conflito', `Já existe uma conversa aberta com este contato (protocolo ${p.protocolo}).`, { detalhe: { conversa_id: outra.id } });
    }
    const quem = this._quem(acesso);
    // Reabrir põe a conversa com quem reabriu: conferido na mesma transação (inativação vence = nada muda).
    this.db.transaction(() => {
      this._exigirQuePossaReceber(quem.id, cv.empresa_id, SEM_ACESSO_PROPRIO);
      repo.atualizarConversa(this.db, cv.id, { situacao: 'aberta', responsavel_id: quem.id, encerrada_em: null, motivo_encerramento: null });
      repo.registrarRetornos(this.db, { ...cv, situacao: 'aberta' }, 'conversa.reaberta', { responsavel: quem });
    }).immediate();
    this._evento(cv, `${quem.nome} reabriu a conversa.`);
    const nova = this._recarregar(cv);
    this._avisar(nova);
    return nova;
  }

  marcarLida(acesso, id) {
    const cv = this.conversa(acesso, id);
    this.db.transaction(() => {
      this.db.prepare("UPDATE conversa_itens SET grupo_nao_lida = 0 WHERE conversa_id = ? AND conversa_mensagem_id IS NOT NULL AND categoria = 'mensagem'").run(cv.id);
      repo.atualizarConversa(this.db, cv.id, { nao_lidas: 0, atualizada_em: cv.atualizada_em });
    })();
    const nova = this._recarregar(cv);
    this._avisar(nova);
    return nova;
  }

  etiquetas(acesso, id, lista) {
    const cv = this.conversa(acesso, id);
    const limpas = Array.isArray(lista) ? [...new Set(lista.map(e => String(e).trim()).filter(Boolean))] : null;
    if (!limpas || limpas.length > 10 || limpas.some(e => e.length > 30)) throw invalido({ etiquetas: 'Até 10 etiquetas, cada uma com até 30 caracteres.' });
    repo.atualizarConversa(this.db, cv.id, { etiquetas: JSON.stringify(limpas) });
    const nova = this._recarregar(cv);
    this._avisar(nova);
    return nova;
  }

  nota(acesso, id, texto) {
    const cv = this.conversa(acesso, id);
    exigirCampos({ texto }, { texto: textoEntre('a nota', LIMITE_NOTA) });
    const it = this._item(cv, { categoria: 'nota', autor: { tipo: 'atendente', ...this._quem(acesso) }, texto: String(texto).trim() });
    this._avisar(this._recarregar(cv));
    return repo.paraItem(it);
  }

  // Envio para o contato pela fila da C3 (mesmos estados, ritmo e regras do canal).
  _enviar(cv, texto, { autor, origem, usuarioId = null, aplicacaoId = null, marcar = true, tipo = 'texto', midiaId = null }) {
    const grupo = cv.conversa_whatsapp_id ? this.db.prepare("SELECT grupo_ref FROM conversas_whatsapp WHERE id = ? AND tipo = 'grupo'").get(cv.conversa_whatsapp_id) : null;
    const para = grupo?.grupo_ref || cv.contato_telefone;
    const m = aceitarEnvio(this.db, { empresaId: cv.empresa_id, canalId: cv.canal_id, para, texto, origem,
      usuarioId, aplicacaoId, correlacaoId: cv.protocolo, metadados: { conversa_id: cv.id }, tipo, midiaId,
      ...(grupo ? { grupoRef: grupo.grupo_ref } : {}) });
    const it = this._item(cv, { categoria: 'mensagem', direcao: 'saida', autor, tipo, texto: m.conteudo, mensagemId: m.id, midiaId });
    if (marcar) this.sincronizacao = this._marcarNoIaCommand(cv);
    this.despachante?.acordar();
    return it;
  }

  // ── Número compartilhado com o IA Command (melhor esforço; nunca derruba a ação) ──
  // Pessoa AUTORIZADA no IA Command que o Talk está atendendo: o IA Command precisa saber,
  // senão o assistente responderia a resposta dela. Quem não é autorizado já é do Talk.
  _compartilhado(cv) {
    if (cv.conversa_whatsapp_id) return null;
    const c = this.db.prepare('SELECT uso, numero FROM canais WHERE id = ?').get(cv.canal_id);
    return c?.uso === 'compartilhado' && c.numero && this.iaCommand ? c.numero : null;
  }

  // Fila por PESSOA no número (o estado no IA Command é por canal + telefone, não por conversa):
  // marcar e desmarcar chegam na ordem em que aconteceram, mesmo vindos de conversas diferentes.
  _naFila(cv, operacao) {
    const chave = `${cv.canal_id}|${cv.contato_id}`;
    const anterior = this._sinc.get(chave) || Promise.resolve();
    const p = anterior.then(operacao).catch(() => null);
    this._sinc.set(chave, p);
    p.then(() => { if (this._sinc.get(chave) === p) this._sinc.delete(chave); });
    return p;
  }

  // Tenta de novo enquanto a resposta não for um sucesso DE VERDADE (aceito(r)), e não só HTTP 200.
  async _tentar(fn, aceito = (r) => !!r) {
    let ultima = null;
    for (const espera of this.esperasSincronizacao) {
      if (espera) await new Promise(r => setTimeout(r, espera).unref?.());
      ultima = await fn().catch(() => null);
      if (aceito(ultima)) return { ok: true, r: ultima };
      if (ultima && ultima.canal_encontrado === false) break; // cadastro: tentar de novo não resolve
    }
    return { ok: false, r: ultima };
  }

  // Não deu para avisar o IA Command: fica registrado na conversa e no Terminal (sem texto de mensagem).
  // A reconciliação (a cada 5 min e ao iniciar) tenta de novo sozinha.
  _falhaDeSincronizacao(cv, oque, r) {
    const motivo = r?.canal_encontrado === false ? 'o IA Command não tem um canal com este número'
      : r && r.repassar_ligado === false ? 'no IA Command, "Deixar para o IA Talk atender" está desligado neste canal' : 'sem resposta do IA Command';
    const texto = `Não foi possível avisar o IA Command (${oque}: ${motivo}). ${oque === 'atendimento iniciado'
      ? 'A resposta desta pessoa pode ir para o assistente; o IA Talk tenta de novo em alguns minutos.'
      : 'O assistente pode continuar em silêncio para esta pessoa por até 4 h; o IA Talk tenta de novo em alguns minutos.'}`;
    this._evento(cv, texto);
    this.aoAviso(cv.canal_id, `Conversa ${cv.protocolo}: ${texto}`);
  }

  _marcarNoIaCommand(cv, { avisarFalha = true, reconciliacao = false } = {}) {
    const numeroCanal = this._compartilhado(cv);
    if (!numeroCanal) return Promise.resolve(null);
    return this._naFila(cv, async () => {
      // Só consulta (não vale como recibo de mensagem).
      const e = await this._tentar(() => this.iaCommand.mensagem(numeroCanal, cv.contato_telefone, '', { apenasConsulta: true }), (r) => r?.canal_encontrado === true);
      if (!e.ok) { if (avisarFalha) this._falhaDeSincronizacao(cv, 'atendimento iniciado', e.r); return null; }
      if (!e.r.autorizado) return e.r; // quem não é autorizado já é do Talk
      const r = await this._tentar(() => this.iaCommand.iniciado(numeroCanal, cv.contato_telefone, cv.atualizada_em, reconciliacao), (x) => x?.canal_encontrado === true && x.repassar_ligado === true);
      if (!r.ok && avisarFalha) this._falhaDeSincronizacao(cv, 'atendimento iniciado', r.r);
      return r.ok ? r.r : null;
    });
  }

  // Encerrou: a pessoa autorizada volta para o assistente, e o Talk avisa por uma mensagem fixa.
  _desmarcarNoIaCommand(cv, { avisar = true } = {}) {
    const numeroCanal = this._compartilhado(cv);
    if (!numeroCanal) return Promise.resolve(null);
    return this._naFila(cv, async () => {
      const r = await this._tentar(() => this.iaCommand.encerrado(numeroCanal, cv.contato_telefone), (x) => x?.canal_encontrado === true);
      if (!r.ok) { if (avisar) this._falhaDeSincronizacao(cv, 'atendimento encerrado', r.r); return null; }
      if (avisar && r.r.encerrados > 0 && !this.bloqueioDoCanal(cv)) {
        this._enviar(this._recarregar(cv), 'O atendimento foi encerrado. O assistente voltou a responder por aqui.',
          { autor: SISTEMA, origem: 'automatica', marcar: false });
      }
      return r.r;
    });
  }

  // Reconciliação (ao iniciar e a cada 5 min): refaz no IA Command o que o Talk sabe, porque uma
  // marcação pendente se perde se o Talk reiniciar. Idempotente e sem mensagem para a pessoa:
  //  - conversa aberta com atividade nas últimas 4 h → marcar (se a pessoa é autorizada lá);
  //  - encerrada nas últimas 24 h, sem outra aberta do mesmo contato no número → desmarcar.
  async reconciliar(agoraMs = Date.now()) {
    if (!this.iaCommand) return { marcadas: 0, desmarcadas: 0 };
    const desde4h = new Date(agoraMs - 4 * 60 * 60 * 1000).toISOString();
    const desde24h = new Date(agoraMs - 24 * 60 * 60 * 1000).toISOString();
    const base = `${repo.SELECT_CONVERSA} WHERE cn.uso = 'compartilhado' AND cn.numero IS NOT NULL`;
    const abertas = this.db.prepare(`${base} AND cv.situacao = 'aberta' AND cv.atualizada_em >= ?`).all(desde4h);
    const encerradas = this.db.prepare(`${base} AND cv.situacao = 'encerrada' AND cv.encerrada_em >= ?
        AND NOT EXISTS (SELECT 1 FROM conversas o WHERE o.canal_id = cv.canal_id AND o.contato_id = cv.contato_id AND o.situacao = 'aberta')`).all(desde24h);
    let marcadas = 0;
    let desmarcadas = 0;
    for (const cv of abertas) if (await this._marcarNoIaCommand(cv, { avisarFalha: false, reconciliacao: true })) marcadas++;
    for (const cv of encerradas) if (await this._desmarcarNoIaCommand(cv, { avisar: false })) desmarcadas++;
    return { marcadas, desmarcadas };
  }

  // "Estou vivo" para o IA Command, por número compartilhado conectado (sem ele o IA Command
  // responde como sempre, mesmo com a chave ligada). Chamado a cada minuto pelo servidor.
  async enviarBatimentos() {
    if (!this.iaCommand) return 0;
    const canais = this.db.prepare("SELECT numero FROM canais WHERE uso = 'compartilhado' AND ligado = 1 AND estado = 'conectado' AND numero IS NOT NULL").all();
    let ok = 0;
    for (const c of canais) if ((await this.iaCommand.batimento(c.numero))?.canal_encontrado) ok++;
    return ok;
  }

  iniciarBatimentos(intervaloMs = 60_000, reconciliarMs = 5 * 60_000) {
    this.pararBatimentos();
    const rodar = () => this.enviarBatimentos().catch(() => 0);
    const acertar = () => this.reconciliar().catch(() => null);
    const retomar = () => this.retomarPendentes().catch(() => null);
    const vencer = () => { try { this.vencerTriagens(); } catch (err) { this.log?.error?.(`[IA Talk] Vencimento do menu de setores: ${err.message}`); } };
    rodar();
    acertar();
    retomar();
    vencer();
    this._timerBatimento = setInterval(() => { rodar(); retomar(); vencer(); }, intervaloMs);
    this._timerReconciliar = setInterval(acertar, reconciliarMs);
    this._timerBatimento.unref?.();
    this._timerReconciliar.unref?.();
  }

  pararBatimentos() {
    if (this._timerBatimento) clearInterval(this._timerBatimento);
    if (this._timerReconciliar) clearInterval(this._timerReconciliar);
    this._timerBatimento = null;
    this._timerReconciliar = null;
  }

  responder(acesso, id, texto) {
    const cv = this.conversa(acesso, id);
    exigirCampos({ texto }, { texto: textoEntre('a resposta', TEXTO_MAXIMO) });
    if (cv.situacao === 'encerrada' || (cv.responsavel_id && cv.responsavel_id !== acesso.usuarioId)) throw erro('conflito', this.envio(acesso, cv).motivo);
    const semNumero = this._bloqueioDoNumero(acesso, cv) || this._bloqueioDoGrupo(acesso, cv);
    if (semNumero) throw erro('sem_permissao', semNumero);
    const bloqueio = this.bloqueioDoCanal(cv);
    if (bloqueio) throw erro(bloqueio.codigo, bloqueio.motivo);
    const quem = this._quem(acesso);
    if (!cv.responsavel_id) this.assumir(acesso, id); // responder da fila já assume (ou 409 se alguém levou antes)
    const it = this._enviar(cv, String(texto).trim(), { autor: { tipo: 'atendente', ...quem }, origem: 'atendimento', usuarioId: quem.id });
    this.db.transaction(() => {
      this.db.prepare("UPDATE conversa_itens SET grupo_nao_lida = 0 WHERE conversa_id = ? AND conversa_mensagem_id IS NOT NULL AND categoria = 'mensagem'").run(cv.id);
      repo.atualizarConversa(this.db, cv.id, { nao_lidas: 0, atualizada_em: it.em });
    })();
    this._avisar(this._recarregar(cv));
    return repo.paraItem(it);
  }

  // Arquivo pela Central (§10.4): mesmas regras do responder. O tipo vem do conteúdo (413/422 antes de
  // gravar qualquer coisa); a legenda vai no texto da mensagem.
  anexar(acesso, id, { nome, dados, legenda = null }) {
    const cv = this.conversa(acesso, id);
    const texto = legenda === null || legenda === undefined ? '' : String(legenda).trim();
    if (texto.length > LEGENDA_MAXIMA) throw invalido({ legenda: `Use no máximo ${LEGENDA_MAXIMA} caracteres.` });
    if (cv.situacao === 'encerrada' || (cv.responsavel_id && cv.responsavel_id !== acesso.usuarioId)) throw erro('conflito', this.envio(acesso, cv).motivo);
    const semNumero = this._bloqueioDoNumero(acesso, cv) || this._bloqueioDoGrupo(acesso, cv);
    if (semNumero) throw erro('sem_permissao', semNumero);
    const bloqueio = this.bloqueioDoCanal(cv);
    if (bloqueio) throw erro(bloqueio.codigo, bloqueio.motivo);
    const { tipo } = armazem.conferirArquivo(dados);
    const quem = this._quem(acesso);
    if (!cv.responsavel_id) this.assumir(acesso, id);
    const md = armazem.guardar(this.db, { empresaId: cv.empresa_id, canalId: cv.canal_id, conversaId: cv.id, direcao: 'saida', nome, dados });
    const it = this._enviar(cv, texto || null, { autor: { tipo: 'atendente', ...quem }, origem: 'atendimento', usuarioId: quem.id, tipo, midiaId: md.id });
    this.db.transaction(() => {
      this.db.prepare("UPDATE conversa_itens SET grupo_nao_lida = 0 WHERE conversa_id = ? AND conversa_mensagem_id IS NOT NULL AND categoria = 'mensagem'").run(cv.id);
      repo.atualizarConversa(this.db, cv.id, { nao_lidas: 0, atualizada_em: it.em });
    })();
    this._avisar(this._recarregar(cv));
    return repo.paraItem(it);
  }

  // Estado de uma mensagem da fila mudou: se ela é de uma conversa, avisa quem está nela.
  aoEstadoMensagem(m) {
    const it = repo.itemDaMensagem(this.db, m.id);
    if (it) this.aoEstadoItem(it.conversa_id, { conversa_id: it.conversa_id, item_id: it.id, estado: m.estado, em: m.atualizada_em });
  }

  // ── Contatos ──────────────────────────────────────────────────────────────
  contato(acesso, id) {
    const ct = repo.buscarContato(this.db, acesso.empresaId, id);
    if (!ct) throw erro('nao_encontrado', 'Contato não encontrado.');
    if (!acesso.veTudo) {
      const p = {};
      const vis = this.filtroVisivel(acesso, p);
      p.ct = ct.id;
      if (!this.db.prepare(`SELECT 1 FROM conversas cv WHERE ${vis} AND cv.contato_id = @ct LIMIT 1`).get(p)) throw erro('nao_encontrado', 'Contato não encontrado.');
    }
    return ct;
  }

  renomearContato(acesso, id, nome) {
    const ct = this.contato(acesso, id);
    exigirCampos({ nome }, { nome: textoEntre('o nome', 80) });
    this.db.prepare('UPDATE contatos SET nome = ?, atualizado_em = ? WHERE id = ?').run(String(nome).trim(), agora(), ct.id);
    for (const c of this.db.prepare("SELECT id FROM conversas WHERE contato_id = ? AND situacao = 'aberta'").all(ct.id)) this.aoMudar(c.id, { empresaId: ct.empresa_id });
    return repo.buscarContato(this.db, acesso.empresaId, ct.id);
  }

  // ── Setores ───────────────────────────────────────────────────────────────
  _membrosValidos(empresaId, lista) {
    if (lista === undefined) return undefined;
    const ids = Array.isArray(lista) ? [...new Set(lista.map(String))] : null;
    const validos = ids && ids.every(u => this.db.prepare(`SELECT 1 FROM membros mb JOIN usuarios u ON u.id = mb.usuario_id
        WHERE mb.empresa_id = ? AND mb.usuario_id = ? AND mb.situacao = 'ativo' AND u.situacao = 'ativo'`).get(empresaId, u));
    if (!validos) throw invalido({ membros: 'Escolha usuários ativos da empresa.' });
    return ids;
  }

  criarSetor(acesso, b = {}) {
    exigirCampos(b, {
      nome: textoEntre('o nome', 60), horario: validarHorario, fora_horario: validarForaHorario,
      codigo: (v) => (v === undefined || CODIGO_SETOR.test(String(v)) ? null : 'Use de 2 a 30 letras minúsculas, números e hífen (ex.: suporte).'),
    });
    const nome = String(b.nome).trim();
    const codigo = b.codigo ?? codigoDoNome(nome);
    if (!CODIGO_SETOR.test(codigo)) throw invalido({ codigo: 'Informe um código de 2 a 30 letras minúsculas, números e hífen.' });
    if (this.db.prepare('SELECT 1 FROM setores WHERE empresa_id = ? AND nome = ? COLLATE NOCASE').get(acesso.empresaId, nome)) throw erro('conflito', 'Já existe um setor com este nome.');
    if (repo.setorPorCodigo(this.db, acesso.empresaId, codigo)) throw erro('conflito', `Já existe um setor com o código ${codigo}.`);
    const membros = this._membrosValidos(acesso.empresaId, b.membros) || [];
    const onda1 = configDoSetor(b); // §9: só os blocos informados; os demais ficam no padrão (desligados)
    const id = require('../ids').novoId('setor');
    const t = agora();
    this.db.transaction(() => {
      this.db.prepare(`INSERT INTO setores (id, empresa_id, codigo, nome, descricao, horario, fora_horario, criado_em, atualizado_em)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, acesso.empresaId, codigo, nome, String(b.descricao || '').trim().slice(0, 200),
        JSON.stringify(b.horario || { ligado: false, fuso: 'America/Cuiaba', dias: [] }), JSON.stringify(b.fora_horario || { ligado: false, texto: '' }), t, t);
      this._gravarOnda1(id, onda1);
      repo.trocarMembros(this.db, id, membros);
    })();
    return repo.buscarSetor(this.db, acesso.empresaId, id);
  }

  atualizarSetor(acesso, id, b = {}) {
    const s = repo.buscarSetor(this.db, acesso.empresaId, id);
    if (!s) throw erro('nao_encontrado', 'Setor não encontrado.');
    if (b.versao !== s.versao) throw erro('conflito', 'Este setor foi alterado em outra sessão. Recarregue antes de salvar.');
    if (b.codigo !== undefined && b.codigo !== s.codigo) throw invalido({ codigo: 'O código não muda depois de criado: os sistemas de origem usam ele.' });
    exigirCampos(b, {
      nome: (v) => (v === undefined ? null : textoEntre('o nome', 60)(v)), horario: validarHorario, fora_horario: validarForaHorario,
      situacao: (v) => (v === undefined || ['ativo', 'inativo'].includes(v) ? null : 'Use ativo ou inativo.'),
    });
    if (b.nome !== undefined && this.db.prepare('SELECT 1 FROM setores WHERE empresa_id = ? AND nome = ? COLLATE NOCASE AND id <> ?').get(acesso.empresaId, String(b.nome).trim(), s.id)) {
      throw erro('conflito', 'Já existe um setor com este nome.');
    }
    if (b.situacao === 'inativo' && s.situacao === 'ativo') {
      if (this.db.prepare("SELECT 1 FROM conversas WHERE setor_id = ? AND situacao = 'aberta' LIMIT 1").get(s.id)) throw erro('conflito', 'Este setor tem conversas abertas. Transfira-as antes de inativar.');
      if (this.db.prepare('SELECT 1 FROM canais WHERE setor_padrao_id = ? LIMIT 1').get(s.id)) throw erro('conflito', 'Este setor recebe as conversas novas de um canal. Troque o setor padrão do canal antes de inativar.');
    }
    const membros = this._membrosValidos(acesso.empresaId, b.membros);
    const onda1 = configDoSetor(b, repo.onda1DoSetor(s, null, this.db)); // parciais juntam com o efetivo; null = volta à política
    this.db.transaction(() => {
      this._gravarOnda1(s.id, onda1);
      // Versão conferida de novo no UPDATE: duas pessoas salvando juntas, só uma passa.
      const r = this.db.prepare(`UPDATE setores SET nome = ?, descricao = ?, horario = ?, fora_horario = ?, situacao = ?, versao = versao + 1, atualizado_em = ?
          WHERE id = ? AND versao = ?`).run(
        b.nome !== undefined ? String(b.nome).trim() : s.nome, b.descricao !== undefined ? String(b.descricao).trim().slice(0, 200) : s.descricao,
        b.horario ? JSON.stringify(b.horario) : s.horario, b.fora_horario ? JSON.stringify(b.fora_horario) : s.fora_horario,
        b.situacao || s.situacao, agora(), s.id, s.versao);
      if (!r.changes) throw erro('conflito', 'Este setor foi alterado em outra sessão. Recarregue antes de salvar.');
      if (membros) repo.trocarMembros(this.db, s.id, membros);
    })();
    return repo.buscarSetor(this.db, acesso.empresaId, s.id);
  }

  // Blocos da Onda 1 já validados (configDoSetor); nomes fixos (BLOCOS_ONDA1), nunca vindos do pedido.
  // null = o setor volta a seguir a política da empresa (§9.10).
  _gravarOnda1(setorId, valores) {
    for (const bloco of repo.BLOCOS_ONDA1) {
      if (valores[bloco] === undefined) continue;
      this.db.prepare(`UPDATE setores SET ${bloco} = ? WHERE id = ?`).run(valores[bloco] === null ? null : JSON.stringify(valores[bloco]), setorId);
    }
  }

  // ── Política de atendimento da empresa (§9.10) ─────────────────────────────
  politica(acesso) {
    const p = repo.politicaDaEmpresa(this.db, acesso.empresaId);
    const efetivo = efetivoDoSetor({ politica: p.blocos });
    const setores = this.db.prepare("SELECT * FROM setores WHERE empresa_id = ? AND situacao = 'ativo'").all(acesso.empresaId);
    const uso = Object.fromEntries(BLOCOS_HERDAVEIS.map(b => {
      const personalizados = setores.filter(s => s[b] !== null && s[b] !== undefined).length;
      return [b, { seguem: setores.length - personalizados, personalizados }];
    }));
    return { ...Object.fromEntries(BLOCOS_HERDAVEIS.map(b => [b, efetivo[b]])), uso, versao: p.versao, atualizado_em: p.atualizado_em };
  }

  atualizarPolitica(acesso, b = {}) {
    const atual = repo.politicaDaEmpresa(this.db, acesso.empresaId);
    if (b.versao !== atual.versao) throw erro('conflito', 'A política foi alterada em outra sessão. Recarregue antes de salvar.');
    const efetivo = efetivoDoSetor({ politica: atual.blocos });
    const novos = configDaPolitica(b, efetivo);
    const blocos = { ...atual.blocos, ...novos };
    const t = agora();
    // Versão conferida no próprio comando: duas pessoas salvando juntas, só uma passa.
    const r = atual.versao === 0
      ? this.db.prepare('INSERT OR IGNORE INTO atendimento_politica (empresa_id, blocos, versao, atualizado_em) VALUES (?, ?, 1, ?)').run(acesso.empresaId, JSON.stringify(blocos), t)
      : this.db.prepare('UPDATE atendimento_politica SET blocos = ?, versao = versao + 1, atualizado_em = ? WHERE empresa_id = ? AND versao = ?')
        .run(JSON.stringify(blocos), t, acesso.empresaId, atual.versao);
    if (!r.changes) throw erro('conflito', 'A política foi alterada em outra sessão. Recarregue antes de salvar.');
    return { politica: this.politica(acesso), alterados: Object.keys(novos) };
  }

  // ── Respostas rápidas ─────────────────────────────────────────────────────
  _validarResposta(b, parcial) {
    exigirCampos(b, {
      atalho: (v) => (parcial && v === undefined ? null : ATALHO.test(String(v || '')) ? null : 'Comece com / e use letras minúsculas, números e hífen (ex.: /boleto).'),
      titulo: (v) => (parcial && v === undefined ? null : textoEntre('o título', 60)(v)),
      texto: (v) => (parcial && v === undefined ? null : textoEntre('o texto', 1000)(v)),
      situacao: (v) => (v === undefined || ['ativa', 'inativa'].includes(v) ? null : 'Use ativa ou inativa.'),
    });
  }
  _setorDaResposta(empresaId, setorId) {
    if (setorId === undefined || setorId === null) return setorId;
    const s = repo.buscarSetor(this.db, empresaId, setorId);
    if (!s) throw erro('nao_encontrado', 'Setor não encontrado.');
    return s.id;
  }

  criarResposta(acesso, b = {}) {
    this._validarResposta(b, false);
    if (this.db.prepare('SELECT 1 FROM respostas_rapidas WHERE empresa_id = ? AND atalho = ?').get(acesso.empresaId, b.atalho)) throw erro('conflito', 'Já existe uma resposta rápida com este atalho.');
    const id = require('../ids').novoId('resposta_rapida');
    this.db.prepare(`INSERT INTO respostas_rapidas (id, empresa_id, atalho, titulo, texto, setor_id, atualizado_em) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(id, acesso.empresaId, b.atalho, String(b.titulo).trim(), String(b.texto).trim(), this._setorDaResposta(acesso.empresaId, b.setor_id ?? null), agora());
    return id;
  }

  atualizarResposta(acesso, id, b = {}) {
    const r = this.db.prepare('SELECT * FROM respostas_rapidas WHERE id = ? AND empresa_id = ?').get(String(id || ''), acesso.empresaId);
    if (!r) throw erro('nao_encontrado', 'Resposta rápida não encontrada.');
    this._validarResposta(b, true);
    if (b.atalho !== undefined && this.db.prepare('SELECT 1 FROM respostas_rapidas WHERE empresa_id = ? AND atalho = ? AND id <> ?').get(acesso.empresaId, b.atalho, r.id)) {
      throw erro('conflito', 'Já existe uma resposta rápida com este atalho.');
    }
    const setor = this._setorDaResposta(acesso.empresaId, b.setor_id);
    this.db.prepare(`UPDATE respostas_rapidas SET atalho = ?, titulo = ?, texto = ?, setor_id = ?, situacao = ?, atualizado_em = ? WHERE id = ?`).run(
      b.atalho ?? r.atalho, b.titulo !== undefined ? String(b.titulo).trim() : r.titulo, b.texto !== undefined ? String(b.texto).trim() : r.texto,
      setor === undefined ? r.setor_id : setor, b.situacao || r.situacao, agora(), r.id);
    return r.id;
  }

  // ── Sistema de origem (API v1, §8.9) ──────────────────────────────────────
  // app = { aplicacaoId, empresaId, nome }. Devolve { cv, resultado, mensagem_inicial }.
  abrirPorChamado(app, b = {}) {
    const canal = this.db.prepare('SELECT * FROM canais WHERE id = ?').get(String(b.canal || ''));
    const autorizado = canal && this.db.prepare('SELECT 1 FROM aplicacao_canais WHERE aplicacao_id = ? AND canal_id = ?').get(app.aplicacaoId, canal.id);
    if (!autorizado) throw erro('canal_nao_autorizado', 'Este canal não está autorizado para a aplicação.');
    exigirCampos(b, {
      contato: (v) => (!telefone.valido(v?.telefone) ? 'Informe contato.telefone com DDI e DDD (ex.: 5565999990000).'
        : String(v.nome || '').trim().length > 80 ? 'Use no máximo 80 caracteres em contato.nome.' : null),
      referencia: (v) => (!v || typeof v !== 'object' || !SISTEMA_ORIGEM.test(String(v.sistema || '')) ? 'Informe referencia.sistema (ex.: softexpert).'
        : !String(v.id ?? '').trim() || String(v.id).length > 64 ? 'Informe referencia.id (até 64 caracteres).'
          : String(v.titulo || '').length > 200 ? 'Use no máximo 200 caracteres em referencia.titulo.'
            : v.link !== undefined && v.link !== null && !/^https:\/\/\S{1,490}$/.test(String(v.link)) ? 'O link precisa começar com https://.' : null),
      contexto: (v) => (v === undefined || String(v).length <= LIMITE_CONTEXTO ? null : `Use no máximo ${LIMITE_CONTEXTO} caracteres.`),
      prioridade: (v) => (v === undefined || ['normal', 'alta'].includes(v) ? null : 'Use normal ou alta.'),
      setor: (v) => (v === undefined || CODIGO_SETOR.test(String(v)) ? null : 'Use o código do setor (ex.: suporte).'),
      mensagem_inicial: (v) => (v === undefined ? null : textoEntre('a mensagem inicial', TEXTO_MAXIMO)(v)),
    });
    if (!['atendimento', 'compartilhado'].includes(canal.uso) || !canal.atendimento_empresa_id) {
      throw erro('recurso_nao_suportado', 'Este número não está em atendimento. Peça à administração do IA Talk para ligar o atendimento no canal.');
    }
    // O chamado entra no atendimento da empresa da aplicação: ela precisa ser a que atende o número.
    if (canal.atendimento_empresa_id !== app.empresaId) throw erro('canal_nao_autorizado', 'Outra empresa atende este número.');
    const setor = b.setor === undefined ? this.db.prepare('SELECT * FROM setores WHERE id = ?').get(canal.setor_padrao_id)
      : repo.setorPorCodigo(this.db, app.empresaId, b.setor);
    if (!setor || setor.situacao !== 'ativo') throw invalido({ setor: 'Setor inexistente ou inativo neste atendimento.' });
    const sistema = String(b.referencia.sistema);
    const refId = String(b.referencia.id).trim();
    const ref = { sistema, id: refId, titulo: String(b.referencia.titulo || '').trim() || null, link: b.referencia.link || null };

    const mesma = repo.conversaAbertaDoChamado(this.db, app.aplicacaoId, sistema, refId);
    if (mesma) return { cv: repo.buscarConversa(this.db, app.empresaId, mesma.id), resultado: 'existente', mensagem_inicial: null };

    const r = this.db.transaction(() => {
      const contato = repo.acharOuCriarContato(this.db, app.empresaId, b.contato.telefone, { nome: b.contato.nome });
      const aberta = repo.conversaAbertaDoContato(this.db, canal.id, contato.id);
      const resultado = aberta ? 'vinculada' : 'criada';
      const id = aberta ? aberta.id : repo.criarConversa(this.db, { empresaId: app.empresaId, canalId: canal.id, contatoId: contato.id, setorId: setor.id });
      repo.ligarReferencia(this.db, id, app.aplicacaoId, ref);
      const itens = [repo.adicionarItem(this.db, id, { categoria: 'evento', autor: SISTEMA, texto: aberta
        ? `Chamado ${sistema} #${refId} vinculado pelo ${app.nome}.` : `Conversa aberta pelo ${app.nome} (chamado ${sistema} #${refId}) no setor ${setor.nome}.` })];
      if (b.prioridade === 'alta') repo.atualizarConversa(this.db, id, { prioridade: 'alta' });
      const contexto = String(b.contexto || '').trim();
      if (contexto) itens.push(repo.adicionarItem(this.db, id, { categoria: 'nota', autor: { tipo: 'sistema', id: null, nome: app.nome }, texto: contexto }));
      const cv = repo.buscarConversa(this.db, app.empresaId, id);
      repo.registrarRetornos(this.db, cv, `conversa.${resultado}`, { setor: { codigo: cv.setor_codigo, nome: cv.setor_nome }, na_fila: !cv.responsavel_id, referencia: { sistema, id: refId } });
      return { cv, resultado, itens };
    })();
    for (const it of r.itens) this.aoItem(r.cv.id, repo.paraItem(it));

    // Mensagem inicial: opcional, só em conversa nova, respeitando as regras do canal.
    let inicial = null;
    if (b.mensagem_inicial !== undefined) {
      const bloqueio = r.resultado === 'criada' ? this.bloqueioDoCanal(r.cv) : { motivo: 'O contato já estava em atendimento; a mensagem inicial não foi enviada.' };
      if (bloqueio) inicial = { estado: 'nao_enviada', motivo: bloqueio.motivo, item_id: null };
      else {
        const it = this._enviar(r.cv, String(b.mensagem_inicial).trim(), { autor: { tipo: 'sistema', id: null, nome: app.nome }, origem: 'api', aplicacaoId: app.aplicacaoId });
        inicial = { estado: 'aceita', motivo: null, item_id: it.id };
      }
    }
    const cv = repo.buscarConversa(this.db, app.empresaId, r.cv.id);
    // Sem mensagem inicial, a pessoa autorizada no IA Command responderia ao assistente: marca o atendimento.
    if (!inicial || inicial.estado !== 'aceita') this.sincronizacao = this._marcarNoIaCommand(cv);
    this._avisar(cv);
    return { cv, resultado: r.resultado, mensagem_inicial: inicial };
  }
}

module.exports = { Atendimento, validarHorario, validarForaHorario };
