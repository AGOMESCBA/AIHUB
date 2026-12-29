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
const webhooks = require('../webhooks');
const { consultorDoRemetente, listarConsultores } = require('./consultores');
const transferencias = require('./transferencias-automacao');
const intermediacao = require('./intermediacao');
const idempotencia = require('../lib/idempotencia');
const { ehCodigoVerificacao, TEXTO_CODIGO_OCULTO } = require('../lib/codigo-verificacao');
const { protegerCredenciais } = require('../lib/protecao-credenciais');
const automacaoContatos = require('./automacao-contatos');
const transcricao = require('../transcricao');

// Pedido de abertura do consultor (texto ou transcrição da voz).
// Número compartilhado: até quanto tempo o Talk espera o IA Command transcrever um áudio antes de decidir.
const ESPERA_AUDIO_MS = 60 * 1000;
const PASSO_AUDIO_MS = 1000;
const { parecePedidoDeChamado, escolhaFalada, ehConsultaChamado } = require('../../../../packages/frases-chamado');
// Áudio de consultor que não foi entendido como pedido (ou não pôde ser transcrito): diz como seguir.
const TEXTO_CONSULTOR_VOZ = 'Não consegui entender o seu áudio como um pedido de chamado. 🙏\n\nPara abrir um chamado, escreva *chamado* ou grave de novo dizendo *quero abrir um chamado*.';
const COMANDO_CONSULTOR = {
  test: (t) => /^\s*\/?(chamado|itsm)(?:\s|$)/i.test(String(t || ''))
    || /^\s*(?:1|um|op[cç][aã]o\s+(?:1|um))\s*[.!?]*$/i.test(String(t || ''))
    || /^\s*(?:(?:oi|ol[aá]|bom dia|boa tarde|boa noite)[,!\s]+)?(?:(?:eu\s+)?(?:quero|queria|gostaria de|preciso)\s+)?(?:abrir\s+)?(?:(?:um|outro|mais\s+um)\s+)?(?:novo\s+)?(?:chamado|chamdo|chmado|ticket|jaade|jade)\s*[.!?]*$/i.test(String(t || ''))
    || parecePedidoDeChamado(t)
    || ehConsultaChamado(t),
};
const { configDoSetor, configDaPolitica, configDoMenuDoCanal, efetivoDoSetor, BLOCOS_HERDAVEIS } = require('./config-onda1');

const LIMITE_NOTA = 2000;
const MOTIVO_TRANSFERENCIA_MAXIMO = 500; // motivo do pedido de atendimento humano pela automação (F06.1)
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
  // webhooksDespachante: entrega dos eventos à aplicação (webhooks/despachante.js); só é acordado.
  constructor({ db, despachante = null, iaCommand = null, webhooksDespachante = null, aoMudar = () => {}, aoItem = () => {}, aoEstadoItem = () => {}, aoAviso = () => {}, log = console }) {
    this.db = db;
    this.despachante = despachante;
    this.webhooksDespachante = webhooksDespachante;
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
        SUM(CASE WHEN cv.responsavel_id IS NULL AND cv.triagem_desde IS NULL AND cv.automacao_aplicacao_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM transferencias_automacao ta WHERE ta.conversa_id = cv.id AND ta.situacao = 'aguardando' AND ta.reservada = 1 AND ta.consultor_solicitado_id <> @eu) THEN 1 ELSE 0 END) AS fila,
        SUM(CASE WHEN cv.responsavel_id = @eu THEN 1 ELSE 0 END) AS minhas,
        SUM(CASE WHEN cv.triagem_desde IS NOT NULL THEN 1 ELSE 0 END) AS triagem FROM conversas cv WHERE ${visivel} AND cv.situacao = 'aberta'`).get(p);
    const setores = this.db.prepare(`SELECT s.id, s.nome FROM setores s WHERE s.empresa_id = @empresa AND s.situacao = 'ativo'
        ${acesso.veTudo ? '' : 'AND s.id IN (SELECT setor_id FROM setor_membros WHERE usuario_id = @usuario)'} ORDER BY s.nome`).all(p);
    const porSetor = this.db.prepare(`SELECT cv.setor_id, COUNT(*) AS abertas, SUM(CASE WHEN cv.responsavel_id IS NULL AND cv.automacao_aplicacao_id IS NULL THEN 1 ELSE 0 END) AS na_fila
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

  // ── Automação (Jaade, migração 26; docs/continuidade-jaade-claude.md) ─────
  // Uma aplicação (ex.: Jaade do IA Service) atende as conversas de um setor até alguém assumir ou
  // transferir. Só vale com a aplicação pronta (ativa, webhook ligado e autorizada no canal); sem
  // isso o setor funciona como sempre. Tudo aqui roda dentro da transação de quem chama.

  // Aplicação que atende o setor nesta conversa, se estiver pronta E o contato estiver na lista de
  // contatos autorizados do setor (automacao-contatos.js; lista ausente/vazia = ninguém); senão null —
  // a conversa segue o setor como atendimento humano.
  _automacaoDoSetor(conversaId, setorId) {
    const cv = this.db.prepare('SELECT cv.empresa_id, cv.canal_id, ct.telefone FROM conversas cv JOIN contatos ct ON ct.id = cv.contato_id WHERE cv.id = ?').get(conversaId);
    const s = cv && this.db.prepare('SELECT automacao_aplicacao_id FROM setores WHERE id = ? AND empresa_id = ?').get(setorId, cv.empresa_id);
    const app = s?.automacao_aplicacao_id;
    if (!app || !webhooks.aplicacaoPronta(this.db, { aplicacaoId: app, empresaId: cv.empresa_id, canalId: cv.canal_id })) return null;
    return automacaoContatos.contatoAutorizado(this.db, setorId, cv.telefone) ? app : null;
  }

  // Algum setor ativo da empresa é atendido por automação pronta neste canal? (liga a regra do consultor)
  _aplicacaoAutomacaoNoCanal(canalId, empresaId) {
    const apps = this.db.prepare(`SELECT DISTINCT automacao_aplicacao_id AS id FROM setores
        WHERE empresa_id = ? AND situacao = 'ativo' AND automacao_aplicacao_id IS NOT NULL`).all(empresaId);
    const pronta = apps.find(a => webhooks.aplicacaoPronta(this.db, { aplicacaoId: a.id, empresaId, canalId }));
    return pronta ? pronta.id : null;
  }

  _automacaoNoCanal(canalId, empresaId) {
    return !!this._aplicacaoAutomacaoNoCanal(canalId, empresaId);
  }

  // Jaade (24/12) — fim da abertura emergencial do consultor (chamado avisado ou cancelado): a sessão
  // de chamado acaba e, no número compartilhado, o IA Command volta a responder com o menu "1/2/3"
  // armado. Sem isso o consultor ficava preso ao fluxo (15 min aqui, até 4 h no IA Command).
  // Só o canal autorizado para a aplicação e o consultor ativo da empresa dela; nada mais muda.
  encerrarSessaoConsultor(app, { canal, consultor } = {}) {
    exigirCampos({ canal, consultor }, {
      canal: (v) => (typeof v === 'string' && v.trim() ? null : 'Informe o canal.'),
      consultor: (v) => (typeof v === 'string' && v.trim() ? null : 'Informe o consultor.') });
    if (!this.db.prepare('SELECT 1 FROM aplicacao_canais WHERE aplicacao_id = ? AND canal_id = ?').get(app.aplicacaoId, canal)) {
      throw erro('canal_nao_autorizado', 'Este canal não está autorizado para a aplicação.');
    }
    const c = this.db.prepare('SELECT id, uso, numero, atendimento_empresa_id FROM canais WHERE id = ?').get(canal);
    if (!c || c.atendimento_empresa_id !== app.empresaId) throw erro('nao_encontrado', 'Canal não encontrado.');
    const pessoa = this.db.prepare(`SELECT u.id, u.telefone FROM usuarios u JOIN membros m ON m.usuario_id = u.id
        WHERE u.id = ? AND m.empresa_id = ? AND u.situacao = 'ativo' AND m.situacao = 'ativo'`).get(consultor, app.empresaId);
    if (!pessoa) throw erro('nao_encontrado', 'Consultor não encontrado.');
    const chaveSessao = `${app.empresaId}:${canal}:${pessoa.id}`;
    const tinha = !!this._sessoesConsultorChamado?.delete(chaveSessao);
    let iaCommand = false;
    if (c.uso === 'compartilhado' && c.numero && this.iaCommand && pessoa.telefone) {
      iaCommand = true;
      this.sincronizacao = this.iaCommand.encerrado(c.numero, pessoa.telefone, { menu: true }).catch(() => null);
    }
    return { sessao_encerrada: tinha, ia_command: iaCommand };
  }

  _tentarComandoConsultor(canal, m, consultor) {
    const canalId = canal.id;
    const empresaId = canal.atendimento_empresa_id;
    const appId = this._aplicacaoAutomacaoNoCanal(canalId, empresaId);
    if (!appId) return null;
    const texto = String(m.texto || '');
    const ehComando = m.tipo === 'texto' && COMANDO_CONSULTOR.test(texto);
    if (!this._sessoesConsultorChamado) this._sessoesConsultorChamado = new Map();
    const chaveSessao = `${empresaId}:${canalId}:${consultor.usuario_id}`;
    const agoraMs = Date.now();
    const sessaoAtiva = (this._sessoesConsultorChamado.get(chaveSessao) || 0) > agoraMs;
    // A4 (Fase 4): a mensagem normalizada traz o arquivo em m.arquivo/m.arquivo_falha (m.midia não existe).
    // Com a sessão de chamado ativa, áudio e vídeo também vão à Jaade (antes eram descartados sem aviso).
    const temArquivo = !!(m.arquivo || m.arquivo_falha || m.midia);
    const ehMidia = ['imagem', 'documento'].includes(m.tipo) || !!m.midia || (sessaoAtiva && ['audio', 'video'].includes(m.tipo) && temArquivo);
    // Voz sem sessão: com a transcrição ligada (e sem intermediação, onde a voz vai ao cliente), o
    // áudio é transcrito para saber se é o pedido de abertura. Sem transcrição, nada muda.
    if (m.tipo === 'audio' && !sessaoAtiva && temArquivo && transcricao.ativa(this.db, empresaId) && !this._intermediacaoNaEmpresa(empresaId)) {
      return this._consultorVozSemSessao(canal, m, consultor, appId, chaveSessao);
    }
    if (m.tipo !== 'texto' && (!sessaoAtiva || !ehMidia)) return null;
    const p = intermediacao.interpretar(texto);
    if (m.citada || p.marca || p.malformado) return null;
    if (!ehComando && !sessaoAtiva) return null;
    if (/^\s*(?:cancelar|sair|parar|0)\s*$/i.test(texto)) this._sessoesConsultorChamado.delete(chaveSessao);
    else this._sessoesConsultorChamado.set(chaveSessao, agoraMs + 15 * 60000);
    // Mídia do consultor não tem conversa (conversa_id nulo). Antes ia 'consultor_<id>', que a chave
    // estrangeira de midias.conversa_id recusava: o anexo do consultor nunca era gravado (corrigido 23/12).
    const md = ehMidia ? this._midiaDaEntrada(empresaId, canalId, null, m) : null;
    const tipoMsg = md?.caminho ? armazem.tipoDoMime(md.mime) : (m.tipo || 'texto');
    const audio = this._transcricaoDaEntrada(empresaId, md);
    const eventoId = webhooks.enfileirar(this.db, {
      aplicacaoId: appId,
      empresaId,
      tipo: 'consultor.chamado',
      chave: `consultor-chamado:${canalId}:${m.id_provedor || agora()}`,
      conversaId: null,
      dados: {
        canal: canalId,
        consultor: { id: consultor.usuario_id, nome: consultor.nome, telefone: m.de.valor },
        mensagem: {
          id: m.id_provedor || null,
          tipo: tipoMsg,
          texto,
          em: m.em || agora(),
          midia: md?.id ? this._midiaParaAutomacao(md) : null, // com disponivel=false quando o arquivo não foi guardado
          ...(audio ? { transcricao: audio.inicial } : {}),
        },
      },
    });
    if (audio?.transcrever && eventoId) {
      transcricao.segurarEvento(this.db, eventoId);
      (this._transcricoesPendentes ||= []).push({ empresaId, midiaId: md.id, eventoId });
      this._dispararTranscricoes();
    }
    this.webhooksDespachante?.acordar();
    return { consultor: true, comando: 'chamado' };
  }

  // Fase 4: voz do consultor sem sessão de chamado. O evento fica em espera; depois da transcrição:
  // pedido de abertura → sessão aberta e evento liberado; outra coisa → evento descartado e o mesmo
  // aviso de sempre ao consultor (_avisarConsultorSemAbertura). A mensagem nunca vira conversa de cliente.
  _consultorVozSemSessao(canal, m, consultor, appId, chaveSessao) {
    const canalId = canal.id;
    const empresaId = canal.atendimento_empresa_id;
    const md = this._midiaDaEntrada(empresaId, canalId, null, m);
    const avisarSemAbertura = () => {
      this._avisarConsultor(canalId, empresaId, m.de.valor, TEXTO_CONSULTOR_VOZ, consultor.usuario_id);
      this.aoAviso(canalId, `Mensagem de consultor (${consultor.nome}) no número atendido pela automação: não virou conversa de cliente.`);
    };
    if (!md?.caminho) { avisarSemAbertura(); return { consultor: true }; }
    const eventoId = webhooks.enfileirar(this.db, {
      aplicacaoId: appId, empresaId, tipo: 'consultor.chamado',
      chave: `consultor-chamado:${canalId}:${m.id_provedor || agora()}`, conversaId: null,
      dados: {
        canal: canalId,
        consultor: { id: consultor.usuario_id, nome: consultor.nome, telefone: m.de.valor },
        mensagem: { id: m.id_provedor || null, tipo: 'audio', texto: '', em: m.em || agora(), midia: this._midiaParaAutomacao(md),
          transcricao: { status: 'falhou', texto: null } },
      },
    });
    if (!eventoId) return { consultor: true, comando: 'chamado' }; // repetida
    transcricao.segurarEvento(this.db, eventoId);
    (this._transcricoesPendentes ||= []).push({ empresaId, midiaId: md.id, eventoId,
      decidir: (r) => r.status === 'ok' && (COMANDO_CONSULTOR.test(r.texto) || escolhaFalada(r.texto) === '1'), // "Um" costuma vir como "Hum."
      depois: (r, liberou, liberar) => {
        if (liberou) this._sessoesConsultorChamado.set(chaveSessao, Date.now() + 15 * 60000);
        else if (!liberar) avisarSemAbertura(); // espera já vencida: o evento saiu sozinho, sem aviso duplicado
      } });
    this._dispararTranscricoes();
    return { consultor: true, comando: 'chamado' };
  }

  // Conversa sem pessoa chegou a um setor: se ele é atendido por automação, ela passa a responder.
  _automacaoAoEntrarNoSetor(conversaId, setorId, motivo) {
    const app = this._automacaoDoSetor(conversaId, setorId);
    const atual = this.db.prepare('SELECT automacao_aplicacao_id, responsavel_id FROM conversas WHERE id = ?').get(conversaId);
    if (!atual || atual.responsavel_id || (atual.automacao_aplicacao_id || null) === app) return;
    this._trocarResponsavel(conversaId, { automacao: app, motivo });
  }

  // Reversão do piloto sem perder a fila (Jaade, 17/12): a conversa com automação volta para a fila
  // humana do setor, com evento no histórico e responsavel_alterado, quando:
  //   - a aplicação deixou de estar pronta (desativada, webhook desligado, sem autorização no canal) ou
  //     o setor não aponta mais para ela → 'automacao_indisponivel';
  //   - o contato saiu da lista de contatos autorizados do setor → 'contato_nao_autorizado';
  //   - contingência (distribuicao.automacao_contingencia_min > 0, desligada por padrão): a mensagem do
  //     cliente não foi ENTREGUE à aplicação nesse prazo (IA Service fora do ar) ou foi entregue e a
  //     automação não respondeu nada nesse prazo (falha depois do aceite) → 'automacao_sem_resposta'.
  // Nada é apagado: mensagens e histórico ficam; respostas automáticas pendentes são descartadas na saída
  // (versão nova). Na entrada roda na transação de quem chama; no batimento, numa própria.
  // @returns item do evento (para avisar depois do commit) ou null se nada mudou.
  _soltarSeIndisponivel(conversaId, agoraMs = Date.now()) {
    const cv = this.db.prepare(`SELECT cv.id, cv.empresa_id, cv.canal_id, cv.setor_id, cv.situacao, cv.responsavel_id, cv.automacao_aplicacao_id,
        cv.responsavel_versao, s.automacao_aplicacao_id AS do_setor FROM conversas cv JOIN setores s ON s.id = cv.setor_id WHERE cv.id = ?`).get(conversaId);
    if (!cv || cv.situacao !== 'aberta' || cv.responsavel_id || !cv.automacao_aplicacao_id) return null;
    let motivo = null;
    if (cv.do_setor !== cv.automacao_aplicacao_id
        || !webhooks.aplicacaoPronta(this.db, { aplicacaoId: cv.automacao_aplicacao_id, empresaId: cv.empresa_id, canalId: cv.canal_id })) motivo = 'automacao_indisponivel';
    else if (this._automacaoDoSetor(cv.id, cv.setor_id) !== cv.automacao_aplicacao_id) motivo = 'contato_nao_autorizado';
    else if (this._semEntregaAlem(cv, agoraMs)) motivo = 'automacao_sem_resposta';
    if (!motivo) return null;
    this._trocarResponsavel(cv.id, { automacao: null, motivo });
    const TEXTOS = {
      automacao_indisponivel: 'A automação deixou de atender esta conversa (desligada ou sem autorização no canal): ela voltou para a fila do setor.',
      contato_nao_autorizado: 'O contato não está mais autorizado para a automação deste setor: a conversa voltou para a fila do setor.',
      automacao_sem_resposta: 'A automação não recebeu ou não respondeu a mensagem do cliente no prazo de contingência (serviço indisponível): a conversa voltou para a fila do setor.',
    };
    return repo.adicionarItem(this.db, cv.id, { categoria: 'evento', autor: SISTEMA, texto: TEXTOS[motivo] });
  }

  // Contingência: alguma mensagem do cliente desta atribuição (mesma versão) está sem entrega à aplicação
  // há mais que o prazo do setor? Prazo 0 (padrão) = desligada.
  _semEntregaAlem(cv, agoraMs) {
    const s = this.db.prepare('SELECT * FROM setores WHERE id = ?').get(cv.setor_id);
    const min = s ? repo.onda1DoSetor(s, null, this.db).distribuicao?.automacao_contingencia_min || 0 : 0;
    if (!min) return false;
    const limite = new Date(agoraMs - min * 60_000).toISOString();
    // Antes do aceite: a mensagem não chegou à aplicação (serviço fora do ar, recusa, esgotado).
    // Depois do aceite (Jaade, piloto 1.0): a aplicação aceitou o evento (2xx) mas não respondeu nada na
    // conversa desde então (falha no processamento, banco ou transporte). Qualquer resposta da automação
    // aceita pelo Talk depois do evento conta como resposta, mesmo que o WhatsApp ainda não a tenha enviado.
    return !!this.db.prepare(`SELECT 1 FROM webhook_eventos e WHERE e.conversa_id = ? AND e.aplicacao_id = ? AND e.tipo = 'mensagem.recebida'
        AND e.criado_em <= ? AND json_extract(e.corpo, '$.dados.conversa.responsavel_versao') = ?
        AND (e.situacao IN ('pendente', 'falhando', 'esgotado')
          OR (e.situacao = 'entregue' AND NOT EXISTS (SELECT 1 FROM conversa_itens i WHERE i.conversa_id = e.conversa_id
            AND i.categoria = 'mensagem' AND i.direcao = 'saida' AND i.autor_tipo = 'ia' AND i.em > e.criado_em)))
        LIMIT 1`).get(cv.id, cv.automacao_aplicacao_id, limite, cv.responsavel_versao);
  }

  // Batimento (iniciarBatimentos → vencer; sem agendador próprio). @returns quantas voltaram para a fila.
  soltarAutomacoesIndisponiveis(agoraMs = Date.now()) {
    const ids = this.db.prepare("SELECT id FROM conversas WHERE situacao = 'aberta' AND responsavel_id IS NULL AND automacao_aplicacao_id IS NOT NULL").all();
    let n = 0;
    for (const { id } of ids) {
      const it = this.db.transaction(() => this._soltarSeIndisponivel(id, agoraMs)).immediate();
      if (!it) continue;
      n++;
      const cv = this.db.prepare('SELECT id, empresa_id FROM conversas WHERE id = ?').get(id);
      this.aoItem(id, repo.paraItem(it));
      this._avisar(cv);
    }
    if (n) this.webhooksDespachante?.acordar();
    return n;
  }

  // Troca de quem responde. Chamar DEPOIS de gravar responsavel_id/situacao/setor na mesma transação.
  // A versão sobe sempre (a automação descarta decisões antigas); as aplicações envolvidas (antes e
  // depois) recebem conversa.responsavel_alterado.
  _trocarResponsavel(conversaId, { automacao = null, motivo }) {
    const antes = this.db.prepare('SELECT automacao_aplicacao_id FROM conversas WHERE id = ?').get(conversaId);
    if (!antes) return;
    this.db.prepare(`UPDATE conversas SET automacao_aplicacao_id = ?, automacao_ultima_aplicacao_id = COALESCE(?, automacao_ultima_aplicacao_id),
        responsavel_versao = responsavel_versao + 1 WHERE id = ?`).run(automacao, automacao, conversaId);
    const cv = this.db.prepare(`SELECT cv.id, cv.empresa_id, cv.protocolo, cv.canal_id, cv.situacao, cv.responsavel_id, cv.automacao_aplicacao_id,
        cv.responsavel_versao, u.nome AS responsavel_nome, s.codigo AS setor_codigo, s.nome AS setor_nome
        FROM conversas cv JOIN setores s ON s.id = cv.setor_id LEFT JOIN usuarios u ON u.id = cv.responsavel_id WHERE cv.id = ?`).get(conversaId);
    const responsavel = cv.automacao_aplicacao_id ? { tipo: 'automacao', aplicacao_id: cv.automacao_aplicacao_id }
      : cv.responsavel_id ? { tipo: 'pessoa', id: cv.responsavel_id, nome: cv.responsavel_nome } : { tipo: 'fila' };
    // Transferência pedida pela automação em aberto (F06.2): ganhou pessoa → aceita (consultor efetivo =
    // quem recebeu, pedido ou não); qualquer outra troca (encerrada, transferida a setor, voltou à
    // automação) → cancelada com o motivo. A criação da própria transferência grava a linha depois.
    // A aplicação que pediu a transferência em aberto também recebe a troca (ela já não é a automação
    // da conversa, mas precisa saber quem assumiu). Primeiro a troca, depois a decisão da transferência.
    const pendente = transferencias.aberta(this.db, cv.id);
    for (const app of new Set([antes.automacao_aplicacao_id, automacao, pendente?.aplicacao_id].filter(Boolean))) {
      webhooks.enfileirar(this.db, { aplicacaoId: app, empresaId: cv.empresa_id, tipo: 'conversa.responsavel_alterado',
        chave: `responsavel:${cv.id}:${cv.responsavel_versao}`, conversaId: cv.id,
        dados: { conversa: { id: cv.id, protocolo: cv.protocolo, canal: cv.canal_id, situacao: cv.situacao, setor: { codigo: cv.setor_codigo, nome: cv.setor_nome } },
          responsavel, com_esta_aplicacao: cv.automacao_aplicacao_id === app, responsavel_versao: cv.responsavel_versao, motivo } });
    }
    if (pendente && cv.situacao === 'aberta' && cv.responsavel_id) transferencias.fechar(this.db, pendente, { situacao: 'aceita', efetivoId: cv.responsavel_id });
    else if (pendente) transferencias.fechar(this.db, pendente, { situacao: 'cancelada', cancelamentoMotivo: motivo });
  }

  // mensagem.recebida para a automação que atende a conversa (nada se não houver). O telefone completo
  // vai porque a identificação do solicitante (Jaade F02) depende dele; só para a aplicação da própria
  // empresa, autorizada no canal, por webhook assinado. Mídia vai só como referência.
  // textoReal: texto que a automação precisa receber quando o item guarda outro (código de verificação oculto
  // ou credenciais protegidas, RC2).
  _eventoMensagemRecebida(conversaId, item, { canalId, contato, idProvedor, midia, citada = null, textoReal = undefined }) {
    const cv = this.db.prepare('SELECT id, empresa_id, protocolo, automacao_aplicacao_id, responsavel_versao FROM conversas WHERE id = ?').get(conversaId);
    if (!cv?.automacao_aplicacao_id) return;
    const texto = textoReal !== undefined ? textoReal : item.texto;
    // Fase 4 (áudio): só para áudio; mensagens sem áudio seguem exatamente como antes (sem o campo).
    const audio = this._transcricaoDaEntrada(cv.empresa_id, midia);
    const eventoId = webhooks.enfileirar(this.db, { aplicacaoId: cv.automacao_aplicacao_id, empresaId: cv.empresa_id, tipo: 'mensagem.recebida',
      chave: `mensagem:${canalId}:${idProvedor || item.id}`, conversaId: cv.id,
      dados: {
        conversa: { id: cv.id, protocolo: cv.protocolo, canal: canalId, responsavel_versao: cv.responsavel_versao },
        contato: { id: contato.id, nome: contato.nome || null, telefone: contato.telefone },
        mensagem: { id: item.id, tipo: item.tipo, texto: texto || null, em: item.em, citada, // { item_id, direcao } ou null (F07)
          midia: midia?.id ? this._midiaParaAutomacao(midia) : null,
          ...(audio ? { transcricao: audio.inicial } : {}) },
      } });
    if (audio?.transcrever && eventoId) {
      transcricao.segurarEvento(this.db, eventoId);
      (this._transcricoesPendentes ||= []).push({ empresaId: cv.empresa_id, midiaId: midia.id, eventoId });
    }
  }

  // Fase 4 (áudio, D-2): o que vai no webhook de uma mídia de áudio. null = não é áudio (nada muda).
  // Transcrição desligada → status 'desligada'. Ligada → 'falhou' como valor de reserva (vale se a
  // espera vencer) e o evento fica em espera até a transcrição terminar (_dispararTranscricoes).
  _transcricaoDaEntrada(empresaId, midia) {
    try {
      if (!midia?.id || !transcricao.ehAudio(midia)) return null;
      if (!transcricao.ativa(this.db, empresaId)) return { inicial: { status: 'desligada', texto: null }, transcrever: false };
      if (!midia.caminho) return { inicial: { status: 'falhou', texto: null }, transcrever: false };
      return { inicial: { status: 'falhou', texto: null }, transcrever: true };
    } catch (_) {
      return null;
    }
  }

  // Depois do commit: transcreve fora da transação e libera cada evento em espera. Nunca lança.
  _dispararTranscricoes() {
    const lista = this._transcricoesPendentes || [];
    this._transcricoesPendentes = [];
    for (const t of lista) {
      transcricao.transcreverMidia(this.db, t.empresaId, t.midiaId, this._motorTranscricao ? { motor: this._motorTranscricao } : {})
        .then((r) => {
          try {
            const liberar = t.decidir ? t.decidir(r) : true;
            const liberou = liberar ? transcricao.liberarEvento(this.db, t.eventoId, r) : (transcricao.descartarEvento(this.db, t.eventoId), false);
            if (liberou) this.webhooksDespachante?.acordar();
            if (t.depois) t.depois(r, liberou, liberar);
          } catch (err) { (this.log || console).warn?.(`[IA Talk] Transcrição: ${err.message}`); }
        })
        .catch(() => {});
    }
  }

  // Referência da mídia para a automação (aditivo e retrocompatível: id/nome/mime continuam iguais).
  // disponivel=false quando o arquivo não foi guardado (grande, tipo recusado, download falhou): o id
  // existe só para auditoria e não serve como anexo (D1, 23/12/2026). voz=true para nota de voz.
  // Roda dentro da transação que grava a mensagem recebida: nunca pode derrubá-la. Em qualquer falha
  // ao montar os campos novos, segue o formato anterior ({ id, nome, mime }).
  _midiaParaAutomacao(midia) {
    const base = { id: midia.id, nome: midia.nome || null, mime: midia.mime || null };
    try {
      const pub = armazem.paraMidia(midia);
      return { ...base, voz: !!pub?.voz, disponivel: !!pub?.disponivel, tamanho: Number(midia.tamanho) || 0,
        motivo: pub?.disponivel ? null : (pub?.motivo || 'indisponivel') };
    } catch (_) {
      return base;
    }
  }

  // Resposta da automação à conversa (API v1). Só a aplicação que atende agora, com a versão que ela
  // conhece; qualquer troca de responsável no meio → 409 responsavel_alterado (nada é enviado).
  // Dentro da transação da rota (idempotência).
  responderPelaAutomacao(app, id, { texto, versao } = {}) {
    const cv = repo.buscarConversa(this.db, app.empresaId, id);
    if (!cv) throw erro('nao_encontrado', 'Conversa não encontrada.');
    const comEla = cv.automacao_aplicacao_id === app.aplicacaoId;
    if (!comEla && cv.automacao_ultima_aplicacao_id !== app.aplicacaoId && !this.db.prepare('SELECT 1 FROM conversa_referencias WHERE conversa_id = ? AND aplicacao_id = ?').get(cv.id, app.aplicacaoId)) {
      throw erro('nao_encontrado', 'Conversa não encontrada.');
    }
    exigirCampos({ texto, versao }, { texto: textoEntre('o texto', TEXTO_MAXIMO),
      versao: (v) => (Number.isInteger(v) && v >= 0 ? null : 'Informe responsavel_versao (número inteiro).') });
    if (!comEla || cv.situacao !== 'aberta' || cv.responsavel_id || cv.responsavel_versao !== versao) {
      throw erro('conflito', 'A conversa não está mais com esta automação. Nada foi enviado.',
        { detalhe: { motivo: 'responsavel_alterado', responsavel_versao: cv.responsavel_versao, situacao: cv.situacao } });
    }
    if (!this.db.prepare('SELECT 1 FROM aplicacao_canais WHERE aplicacao_id = ? AND canal_id = ?').get(app.aplicacaoId, cv.canal_id)) {
      throw erro('canal_nao_autorizado', 'Este canal não está autorizado para a aplicação.');
    }
    // Piloto restrito: contato fora da lista do setor (ou aplicação desligada) → a conversa não é mais dela.
    // Não solta aqui (o 409 desfaria a transação da rota): a entrada e o batimento devolvem à fila.
    if (!automacaoContatos.conversaAutorizada(this.db, cv.id, app.aplicacaoId)) {
      throw erro('conflito', 'A conversa não está mais com esta automação. Nada foi enviado.',
        { detalhe: { motivo: 'responsavel_alterado', responsavel_versao: cv.responsavel_versao, situacao: cv.situacao } });
    }
    const bloqueio = this.bloqueioDoCanal(cv);
    if (bloqueio) throw erro(bloqueio.codigo, bloqueio.motivo);
    const it = this._enviar(cv, String(texto).trim(), { autor: { tipo: 'ia', id: null, nome: app.nome || 'Automação' }, origem: 'api', aplicacaoId: app.aplicacaoId,
      automacao: { aplicacao_id: app.aplicacaoId, responsavel_versao: cv.responsavel_versao } });
    repo.atualizarConversa(this.db, cv.id, { nao_lidas: 0, atualizada_em: it.em });
    return { item: repo.paraItem(it), conversa: cv };
  }

  // Jaade (24/12) — a automação encerra a conversa que atende, depois de entregar o número do chamado:
  // o que a pessoa escrever depois é um começo novo (nova conversa / menu do IA Command), nunca a
  // continuação do chamado. Mesmas conferências da resposta (com ela, aberta, sem pessoa, versão atual).
  // Marca de origem: encerrada sem pessoa responsável e com a automação como última dona = encerramento
  // automático (repo.paraConversaResumo → encerramento: 'automatico'); o motivo traz o chamado.
  // Já encerrada → devolve como está (repetição segura do mesmo pedido).
  encerrarPelaAutomacao(app, id, { versao, motivo } = {}) {
    const cv = repo.buscarConversa(this.db, app.empresaId, id);
    if (!cv) throw erro('nao_encontrado', 'Conversa não encontrada.');
    const comEla = cv.automacao_aplicacao_id === app.aplicacaoId;
    if (!comEla && cv.automacao_ultima_aplicacao_id !== app.aplicacaoId && !this.db.prepare('SELECT 1 FROM conversa_referencias WHERE conversa_id = ? AND aplicacao_id = ?').get(cv.id, app.aplicacaoId)) {
      throw erro('nao_encontrado', 'Conversa não encontrada.');
    }
    exigirCampos({ versao }, { versao: (v) => (Number.isInteger(v) && v >= 0 ? null : 'Informe responsavel_versao (número inteiro).') });
    const m = String(motivo || '').trim();
    if (m.length > 200) throw invalido({ motivo: 'Use no máximo 200 caracteres.' });
    if (cv.situacao === 'encerrada' && !cv.responsavel_id && cv.automacao_ultima_aplicacao_id === app.aplicacaoId) {
      return { conversa: cv, repetido: true };
    }
    if (!comEla || cv.situacao !== 'aberta' || cv.responsavel_id || cv.responsavel_versao !== versao) {
      throw erro('conflito', 'A conversa não está mais com esta automação. Nada foi encerrado.',
        { detalhe: { motivo: 'responsavel_alterado', responsavel_versao: cv.responsavel_versao, situacao: cv.situacao } });
    }
    const t = agora();
    const nomeApp = app.nome || 'Automação';
    const texto = m || `Encerramento automático (${nomeApp}).`;
    this.db.transaction(() => {
      repo.atualizarConversa(this.db, cv.id, { situacao: 'encerrada', motivo_encerramento: texto, nao_lidas: 0, encerrada_em: t, atualizada_em: t });
      repo.registrarRetornos(this.db, { ...cv, situacao: 'encerrada' }, 'conversa.encerrada', {
        motivo: texto, responsavel: { tipo: 'automacao', aplicacao_id: app.aplicacaoId, nome: nomeApp }, encerrada_em: t });
      this._trocarResponsavel(cv.id, { automacao: null, motivo: 'encerrada' });
    })();
    this.webhooksDespachante?.acordar();
    this._evento(cv, `${nomeApp} encerrou a conversa automaticamente: ${texto}`);
    // Sem a mensagem fixa "O atendimento foi encerrado..." (a automação já se despediu com o menu).
    this.sincronizacao = this._desmarcarNoIaCommand(cv, { avisar: false, menu: true });
    const nova = this._recarregar(cv);
    this._avisar(nova);
    return { conversa: nova, repetido: false };
  }

  // F06.1 — consulta de consultores pela automação (GET /v1/consultores): só a empresa da aplicação,
  // telefone mascarado, disponibilidade "desconhecida" (sem presença real no servidor).
  consultoresDaAutomacao(app, filtro = {}) {
    return listarConsultores(this.db, app.empresaId, filtro);
  }

  // J2A Consultoria — setores elegíveis para a automação oferecer ao cliente (GET /v1/setores):
  // ativos, sem automação, marcados com "aparece no menu" e com pelo menos um membro ativo.
  _setorTemMembroAtivo(empresaId, setorId) {
    return !!this.db.prepare(`SELECT 1 FROM setor_membros sm
        JOIN usuarios u ON u.id = sm.usuario_id
        JOIN membros m ON m.usuario_id = u.id AND m.empresa_id = ?
        WHERE sm.setor_id = ? AND u.situacao = 'ativo' AND m.situacao = 'ativo' LIMIT 1`).get(empresaId, setorId);
  }

  setoresDaAutomacao(app) {
    const setores = this.db.prepare("SELECT * FROM setores WHERE empresa_id = ? AND situacao = 'ativo' AND automacao_aplicacao_id IS NULL")
      .all(app.empresaId);
    const itens = [];
    const reserva = [];
    for (const s of setores) {
      if (!this._setorTemMembroAtivo(app.empresaId, s.id)) continue;
      reserva.push({ codigo: s.codigo, nome: s.nome });
      const menu = repo.onda1DoSetor(s, null, this.db).menu || {};
      if (menu.aparece !== true) continue;
      const ordem = Number(menu.ordem);
      const texto = String(menu.texto || '').trim() || s.nome;
      itens.push({ codigo: s.codigo, texto, ordem: Number.isFinite(ordem) ? ordem : 0 });
    }
    itens.sort((a, b) => a.ordem - b.ordem || a.texto.localeCompare(b.texto, 'pt-BR'));
    reserva.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    return { itens, reserva };
  }

  // F06.1 — a automação pede atendimento humano (POST /v1/conversas/:id/transferir). A conversa sai
  // da automação e entra na fila do setor pedido (resultado "aguardando"); quem assume é decidido no
  // Talk (aceite = assumir, F06.2). Com consultor: ele precisa estar no setor e poder atender pelo
  // número, e recebe UMA notificação individual pelo mesmo canal, só com cliente, protocolo, setor e
  // motivo (sem telefone do cliente, sem link de login). Se o canal não puder enviar a ele (modo de
  // teste, envio desligado, sem telefone), a contingência é a própria fila: a resposta diz por quê.
  // Mesmas travas de responderPelaAutomacao (versão, canal autorizado). Dentro da transação da rota.
  transferirPelaAutomacao(app, id, { setor, consultor = null, motivo, versao, chave } = {}) {
    // Idempotência (C1 da auditoria): a chave identifica o pedido; repetir com o mesmo conteúdo devolve a
    // transferência original (sem novo efeito nem novo aviso); com outro conteúdo, conflito. A autorização
    // (empresa, canal) é conferida ANTES de reconhecer a repetição.
    const impressao = idempotencia.impressaoDoPedido({ conversa: String(id), responsavel_versao: versao, setor: typeof setor === 'string' ? setor.trim() : setor,
      consultor: typeof consultor === 'string' ? consultor.trim() : consultor, motivo: typeof motivo === 'string' ? motivo.trim() : motivo });
    const anterior = transferencias.porChave(this.db, app.aplicacaoId, chave);
    if (anterior) {
      const cvAnt = repo.buscarConversa(this.db, app.empresaId, anterior.conversa_id);
      if (!cvAnt || anterior.empresa_id !== app.empresaId) throw erro('nao_encontrado', 'Conversa não encontrada.');
      if (!this.db.prepare('SELECT 1 FROM aplicacao_canais WHERE aplicacao_id = ? AND canal_id = ?').get(app.aplicacaoId, cvAnt.canal_id)) {
        throw erro('canal_nao_autorizado', 'Este canal não está autorizado para a aplicação.');
      }
      if (anterior.impressao !== impressao) throw erro('idempotencia_conflito', 'Esta Idempotency-Key já foi usada com outro pedido de transferência.');
      return { repetido: true, transferencia: anterior, conversa: cvAnt };
    }
    const cv = repo.buscarConversa(this.db, app.empresaId, id);
    if (!cv) throw erro('nao_encontrado', 'Conversa não encontrada.');
    const comEla = cv.automacao_aplicacao_id === app.aplicacaoId;
    if (!comEla && cv.automacao_ultima_aplicacao_id !== app.aplicacaoId) throw erro('nao_encontrado', 'Conversa não encontrada.');
    exigirCampos({ setor, motivo, versao }, {
      setor: (v) => (typeof v === 'string' && v.trim() ? null : 'Informe o setor (código ou id).'),
      motivo: textoEntre('o motivo', MOTIVO_TRANSFERENCIA_MAXIMO),
      versao: (v) => (Number.isInteger(v) && v >= 0 ? null : 'Informe responsavel_versao (número inteiro).') });
    if (consultor !== null && (typeof consultor !== 'string' || !consultor.trim())) throw invalido({ consultor: 'Informe o id do consultor ou deixe em branco.' });
    const versaoAlterada = () => erro('conflito', 'A conversa não está mais com esta automação. Nada foi transferido.',
      { detalhe: { motivo: 'responsavel_alterado', responsavel_versao: cv.responsavel_versao, situacao: cv.situacao } });
    if (!comEla || cv.situacao !== 'aberta' || cv.responsavel_id || cv.responsavel_versao !== versao) throw versaoAlterada();
    if (!this.db.prepare('SELECT 1 FROM aplicacao_canais WHERE aplicacao_id = ? AND canal_id = ?').get(app.aplicacaoId, cv.canal_id)) {
      throw erro('canal_nao_autorizado', 'Este canal não está autorizado para a aplicação.');
    }
    const destino = repo.setorPorCodigo(this.db, cv.empresa_id, setor.trim()) || repo.buscarSetor(this.db, cv.empresa_id, setor.trim());
    if (!destino) throw invalido({ setor: 'Setor não encontrado.' });
    if (destino.situacao !== 'ativo') throw invalido({ setor: 'Este setor está inativo.' });
    if (!atuacao.setorNoCanal(this.db, { empresaId: cv.empresa_id, canalId: cv.canal_id, setorId: destino.id })) {
      throw invalido({ setor: `O setor ${destino.nome} não atende por este número.` });
    }
    // Transferir para um setor que a própria automação atende não é atendimento humano.
    if (destino.automacao_aplicacao_id) throw invalido({ setor: `O setor ${destino.nome} é atendido por automação. Escolha um setor atendido por pessoas.` });
    if (!this._setorTemMembroAtivo(cv.empresa_id, destino.id)) throw invalido({ setor: `O setor ${destino.nome} não tem atendentes ativos.` });
    let pessoa = null;
    if (consultor) {
      try { pessoa = this._conferirPessoaDestino(cv, destino, consultor.trim()); } catch (e) {
        if (e.codigo === 'requisicao_invalida') throw invalido({ consultor: e.campos?.responsavel_id || 'Consultor não permitido.' });
        throw e;
      }
    }
    const texto = String(motivo).trim();
    const menuHumano = !pessoa && !this.bloqueioDoCanal({ canal_id: cv.canal_id, contato_telefone: cv.contato_telefone })
      ? this._menuDoCanal(cv.canal_id, cv.empresa_id, { apenasHumanos: true }) : null;
    const abrirMenuHumano = !!(menuHumano && menuHumano.opcoes.length > 1);
    // Grava só se nada mudou desde a conferência (mesma versão, ainda com esta automação, sem pessoa).
    const r = this.db.prepare(`UPDATE conversas SET setor_id = ?, triagem_desde = ?, triagem_tentativas = 0, atualizada_em = ?
        WHERE id = ? AND situacao = 'aberta' AND responsavel_id IS NULL AND automacao_aplicacao_id = ? AND responsavel_versao = ?`)
      .run(destino.id, abrirMenuHumano ? agora() : null, agora(), cv.id, app.aplicacaoId, versao);
    if (!r.changes) throw versaoAlterada();
    if (pessoa) this._conferirPessoaDestino(cv, destino, pessoa.id); // inativado na corrida: desfaz tudo
    repo.registrarRetornos(this.db, cv, 'conversa.transferida', { setor: { codigo: destino.codigo, nome: destino.nome }, responsavel: null });
    this._trocarResponsavel(cv.id, { automacao: null, motivo: 'transferida_pela_automacao' });
    const nova = this._recarregar(cv);
    let t = transferencias.registrar(this.db, { empresaId: cv.empresa_id, aplicacaoId: app.aplicacaoId, conversaId: cv.id, chave, impressao,
      versaoOrigem: versao, versaoTransferencia: nova.responsavel_versao, setor: destino, consultorId: pessoa?.id || null, motivo: texto });
    const reserva = t.reservada ? ` Reservada para ${pessoa.nome} por ${transferencias.prazoDoSetorMin(this.db, destino)} min.` : '';
    this._evento(cv, `${app.nome || 'Automação'} pediu atendimento humano: setor ${destino.nome}${pessoa ? ` (consultor pedido: ${pessoa.nome})` : ''}. Motivo: ${texto}.${reserva}`);
    if (abrirMenuHumano) {
      this._enviarSistema(cv.id, menuHumano.texto);
      this.despachante?.acordar();
    }
    const notificacao = pessoa ? this._notificarConsultor(nova, destino, pessoa, texto, app, t) : { situacao: 'sem_consultor' };
    transferencias.anotarNotificacao(this.db, t.id, notificacao);
    t = this.db.prepare('SELECT * FROM transferencias_automacao WHERE id = ?').get(t.id);
    this.webhooksDespachante?.acordar();
    this._avisar(nova, cv);
    return { repetido: false, transferencia: t, conversa: nova };
  }

  // F06.2 — o consultor pedido (ou a supervisão) recusa a transferência reservada a ele. A conversa
  // continua na fila do setor, agora para todos (redirecionamento); a aplicação recebe
  // transferencia.recusada (o escalonamento é da F09). Motivo obrigatório (indicadores).
  recusarTransferencia(acesso, id, { motivo } = {}) {
    const cv = this.conversa(acesso, id);
    exigirCampos({ motivo }, { motivo: textoEntre('o motivo da recusa', transferencias.RECUSA_MAXIMA) });
    const quem = this._quem(acesso);
    const t = this.db.transaction(() => {
      const aberta = transferencias.aberta(this.db, cv.id);
      if (!aberta || !aberta.consultor_solicitado_id) throw erro('conflito', 'Não há transferência aguardando a sua resposta nesta conversa.');
      if (aberta.consultor_solicitado_id !== acesso.usuarioId && !acesso.veTudo) {
        throw erro('sem_permissao', 'Só o consultor pedido ou a supervisão pode recusar esta transferência.');
      }
      const feita = transferencias.fechar(this.db, aberta, { situacao: 'recusada', recusaMotivo: String(motivo).trim(), recusadaPorId: quem.id });
      if (!feita) throw erro('conflito', 'A transferência já foi decidida. Recarregue a conversa.');
      return feita;
    }).immediate();
    this.webhooksDespachante?.acordar();
    this._evento(cv, `${quem.nome} recusou a transferência. Motivo: ${String(motivo).trim()}. A conversa está na fila do setor ${cv.setor_nome}.`);
    const nova = this._recarregar(cv);
    this._avisar(nova, cv);
    return { transferencia: transferencias.paraV1(this.db, t), conversa: nova };
  }

  // F06.2 — vencimento do prazo de aceite. Roda no ciclo de vencimento que já existe (iniciarBatimentos,
  // junto de vencerTriagens); não há agendador próprio. Vencida → expirada, reserva desfeita (fila do
  // setor para todos) e evento transferencia.expirada. Corrida com assumir/recusar: fechar() decide.
  vencerTransferencias(agoraMs = Date.now()) {
    let n = 0;
    for (const t of transferencias.vencidas(this.db, agoraMs)) {
      const feita = this.db.transaction(() => transferencias.fechar(this.db, t, { situacao: 'expirada' })).immediate();
      if (!feita) continue;
      n++;
      const cv = this.db.prepare('SELECT * FROM conversas WHERE id = ?').get(t.conversa_id);
      if (cv) {
        this._evento(cv, 'Prazo para aceitar a transferência venceu. A conversa está na fila do setor para todos.');
        this._avisar(repo.buscarConversa(this.db, cv.empresa_id, cv.id) || cv);
      }
    }
    if (n) this.webhooksDespachante?.acordar();
    return n;
  }

  // Transferência reservada a outra pessoa impede assumir (a supervisão pode). Usado em assumir.
  _exigirSemReservaDeOutro(acesso, cv) {
    const t = transferencias.aberta(this.db, cv.id);
    if (t?.reservada && t.consultor_solicitado_id !== acesso.usuarioId && !acesso.veTudo) {
      const nome = this.db.prepare('SELECT nome FROM usuarios WHERE id = ?').get(t.consultor_solicitado_id)?.nome || 'o consultor pedido';
      throw erro('conflito', `Esta conversa está reservada para ${nome} até o fim do prazo de aceite.`);
    }
  }

  // API v1: transferência da aplicação (reconciliação).
  transferenciaDaAutomacao(app, id) {
    const t = transferencias.daAplicacao(this.db, app.aplicacaoId, id);
    if (!t || t.empresa_id !== app.empresaId) throw erro('nao_encontrado', 'Transferência não encontrada.');
    return transferencias.paraV1(this.db, t);
  }

  // Notificação individual de transferência (F06.1). Vai pelo canal da conversa ao telefone do
  // consultor, com origem automática; metadados.notificacao faz o despachante descartá-la se a
  // conversa mudar de responsável antes do envio (alguém já assumiu, encerrou ou devolveu à automação).
  // Nunca lança: falha vira { situacao: 'nao_enviada', motivo } e a conversa segue na fila.
  _notificarConsultor(cv, destino, pessoa, motivo, app, t = null) {
    const tel = this.db.prepare('SELECT telefone FROM usuarios WHERE id = ?').get(pessoa.id)?.telefone || null;
    if (!tel || !telefone.valido(tel)) {
      this._evento(cv, `Aviso a ${pessoa.nome} não enviado: sem telefone válido no cadastro. A conversa está na fila do setor.`);
      return { situacao: 'nao_enviada', motivo: 'sem_telefone' };
    }
    const texto = [`*${app.nome || 'Automação'}* — atendimento transferido para você.`, `Cliente: ${cv.contato_nome || 'não informado'}`,
      `Protocolo: ${cv.protocolo}`, `Setor: ${destino.nome}`, `Motivo: ${motivo}`,
      ...(t?.reservada ? [`Reservada para você por ${transferencias.prazoDoSetorMin(this.db, destino)} min; depois vai para a fila do setor.`] : []),
      'Abra o portal do IA Talk para assumir ou recusar a conversa.'].join('\n');
    try {
      const m = aceitarEnvio(this.db, { empresaId: cv.empresa_id, canalId: cv.canal_id, para: tel, texto, origem: 'automatica',
        aplicacaoId: app.aplicacaoId, metadados: { notificacao: { tipo: 'transferencia', conversa_id: cv.id, responsavel_versao: cv.responsavel_versao } } });
      this.despachante?.acordar();
      this._evento(cv, `Aviso de transferência enviado a ${pessoa.nome} pelo WhatsApp.`);
      return { situacao: 'enfileirada', mensagem_id: m.id }; // aceita pela fila de envio (não é aceite da transferência)
    } catch (e) {
      if (!e?.codigo) throw e;
      this._evento(cv, `Aviso a ${pessoa.nome} não enviado (${e.message || e.codigo}). A conversa está na fila do setor.`);
      return { situacao: 'nao_enviada', motivo: e.codigo };
    }
  }

  // ── Intermediação pelo WhatsApp do consultor (Jaade F07; atendimento/intermediacao.js) ──────
  // Desligada por padrão: distribuicao.intermediacao_whatsapp no setor (herda da política da empresa).
  // Segurança: nada vai ao cliente sem identificar a conversa por citação ou código; só o responsável
  // atual, na mesma empresa e no mesmo canal; anexos do cliente não vão ao celular; o cliente sempre
  // recebe pelo número da empresa (o telefone do consultor nunca aparece para ele).

  _intermediacaoNoSetor(setorId) {
    const s = this.db.prepare('SELECT * FROM setores WHERE id = ?').get(setorId);
    return !!s && s.situacao === 'ativo' && repo.onda1DoSetor(s, null, this.db).distribuicao?.intermediacao_whatsapp === true;
  }

  _intermediacaoNaEmpresa(empresaId) {
    if (!empresaId) return false;
    return this.db.prepare("SELECT * FROM setores WHERE empresa_id = ? AND situacao = 'ativo'").all(empresaId)
      .some(s => repo.onda1DoSetor(s, null, this.db).distribuicao?.intermediacao_whatsapp === true);
  }

  // Atendimentos abertos do consultor neste canal, em setor com a intermediação ligada (os únicos que ele
  // pode tocar pelo WhatsApp). Mais recentes primeiro (só para a lista da ajuda; nunca para escolher).
  _atendimentosDoConsultor(canalId, empresaId, usuarioId) {
    return this.db.prepare(`SELECT cv.id, cv.protocolo, cv.setor_id, cv.responsavel_versao, ct.nome AS contato_nome FROM conversas cv JOIN contatos ct ON ct.id = cv.contato_id
        WHERE cv.canal_id = ? AND cv.empresa_id = ? AND cv.situacao = 'aberta' AND cv.responsavel_id = ? ORDER BY cv.atualizada_em DESC`)
      .all(canalId, empresaId, usuarioId).filter(c => this._intermediacaoNoSetor(c.setor_id));
  }

  // Mensagem do Talk citada pelo consultor: precisa ter saído por ESTE canal, para o telefone DELE.
  // Compara pelo ID final do WhatsApp (o completo pode trazer @c.us num lado e @lid no outro).
  _citadaDoConsultor(canalId, empresaId, telConsultor, citada) {
    if (!citada?.id) return null;
    const sufixo = `_${citada.id}`;
    const linhas = this.db.prepare(`SELECT id, destino, metadados FROM mensagens WHERE canal_id = @canal AND empresa_id = @empresa
        AND id_provedor IS NOT NULL AND (id_provedor = @completo OR substr(id_provedor, -@n) = @sufixo) LIMIT 3`)
      .all({ canal: canalId, empresa: empresaId, completo: citada.id_provedor || '', n: sufixo.length, sufixo });
    const variantes = new Set(telefone.variantesBrasil(telConsultor));
    const deles = linhas.filter(l => variantes.has(l.destino));
    if (deles.length !== 1) return null;
    try { return JSON.parse(deles[0].metadados || '{}'); } catch (_) { return null; }
  }

  // Consultor que ainda serve a empresa (usuário e vínculo ativos) e o telefone dele hoje; null se não.
  _consultorAtivo(empresaId, usuarioId) {
    if (!usuarioId) return null;
    return this.db.prepare(`SELECT u.id, u.nome, u.telefone FROM usuarios u JOIN membros mb ON mb.usuario_id = u.id
        WHERE u.id = ? AND mb.empresa_id = ? AND u.situacao = 'ativo' AND mb.situacao = 'ativo'`).get(usuarioId, empresaId) || null;
  }

  _avisarConsultorSemAbertura(canalId, empresaId, tel, consultorId) {
    const texto = 'Olá! Seu número está cadastrado como consultor da equipe, por isso mensagens enviadas por aqui não abrem conversa nem chamado pela Jaade.\n\nPara abrir um chamado ou atender clientes, acesse o portal do IA Hub (IA Service / IA Talk).';
    this._avisarConsultor(canalId, empresaId, tel, texto, consultorId);
  }

  // Mensagem ao próprio consultor (ajuda, bloqueio, confirmação de nota). Nunca lança.
  // conversas: atendimentos citados no texto (id + versão da atribuição); o despachante descarta o
  // aviso se algum deles mudou de responsável antes de sair (auditoria C7.5: dados de atendimentos).
  _avisarConsultor(canalId, empresaId, tel, texto, consultorId, conversas = []) {
    try {
      const versoes = conversas.map(c => ({ id: c.id,
        versao: c.responsavel_versao ?? this.db.prepare('SELECT responsavel_versao FROM conversas WHERE id = ?').get(c.id)?.responsavel_versao }));
      aceitarEnvio(this.db, { empresaId, canalId, para: tel, texto, origem: 'automatica',
        metadados: { intermediacao_aviso: { consultor_id: consultorId, conversas: versoes } } });
      this.despachante?.acordar();
    } catch (e) {
      if (!e?.codigo) throw e;
      this.aoAviso(canalId, `Aviso ao consultor pelo WhatsApp não saiu (${e.codigo}).`);
    }
  }

  // Encaminha ao WhatsApp do responsável uma mensagem do cliente (ou o início do atendimento). O
  // despachante descarta o encaminhamento se, antes de sair, o responsável mudar ou a conversa fechar.
  _encaminharAoConsultor(conversaId, item, tipo = 'cliente') {
    const cv = this.db.prepare(`${repo.SELECT_CONVERSA} WHERE cv.id = ?`).get(conversaId);
    if (!cv || cv.situacao !== 'aberta' || !cv.responsavel_id || !this._intermediacaoNoSetor(cv.setor_id)) return null;
    const tel = this._consultorAtivo(cv.empresa_id, cv.responsavel_id)?.telefone;
    if (!tel || !telefone.valido(tel)) return null;
    const texto = tipo === 'inicio' ? intermediacao.textoInicio({ protocolo: cv.protocolo, nome: cv.contato_nome })
      : intermediacao.textoEncaminhado({ protocolo: cv.protocolo, nome: cv.contato_nome, texto: item.texto, tipo: item.tipo });
    try {
      const m = aceitarEnvio(this.db, { empresaId: cv.empresa_id, canalId: cv.canal_id, para: tel, texto, origem: 'automatica', correlacaoId: cv.protocolo,
        metadados: { intermediacao: { conversa_id: cv.id, item_id: item?.id || null, consultor_id: cv.responsavel_id,
          responsavel_versao: cv.responsavel_versao, tipo } } });
      this.despachante?.acordar();
      return m;
    } catch (e) {
      if (!e?.codigo) throw e;
      this.aoAviso(cv.canal_id, `Encaminhamento ao WhatsApp do consultor não saiu (${e.codigo}). Ele atende pelo portal.`);
      return null;
    }
  }

  // Ao receber a conversa (assumir, transferência para a pessoa): início + as 3 últimas mensagens do cliente.
  _iniciarIntermediacao(conversaId) {
    const cv = this.db.prepare('SELECT id, setor_id, responsavel_id, situacao FROM conversas WHERE id = ?').get(conversaId);
    if (!cv?.responsavel_id || cv.situacao !== 'aberta' || !this._intermediacaoNoSetor(cv.setor_id)) return;
    if (!this._encaminharAoConsultor(cv.id, null, 'inicio')) return;
    const ultimas = this.db.prepare(`SELECT id, tipo, texto FROM conversa_itens WHERE conversa_id = ? AND categoria = 'mensagem' AND direcao = 'entrada'
        ORDER BY em DESC, rowid DESC LIMIT 3`).all(cv.id).reverse();
    for (const it of ultimas) this._encaminharAoConsultor(cv.id, it, 'cliente');
  }

  // Mensagem de um consultor da empresa no número da empresa, com a intermediação ligada. Nunca vira
  // conversa de cliente. Resultado: resposta ao cliente, nota interna ou bloqueio (com ajuda ao consultor).
  _mensagemDoConsultor(canal, m, consultor) {
    const canalId = canal.id;
    const empresaId = canal.atendimento_empresa_id;
    const tel = m.de.valor;
    const meus = this._atendimentosDoConsultor(canalId, empresaId, consultor.usuario_id);
    const bloquear = (motivo, codigo) => {
      this._avisarConsultor(canalId, empresaId, tel, intermediacao.textoBloqueio(motivo, meus), consultor.usuario_id,
        meus.slice(0, intermediacao.LISTA_MAXIMA));
      this.aoAviso(canalId, `Mensagem do consultor ${consultor.nome} pelo WhatsApp não foi ao cliente (${codigo}).`);
      return { consultor: true, intermediacao: 'bloqueada', motivo: codigo };
    };
    const p = intermediacao.interpretar(m.texto);
    // Sem citação, sem código e sem atendimentos: avisa o consultor que ele não abre chamado/conversa por aqui.
    if (!m.citada && !p.codigo && !meus.length) {
      this._avisarConsultorSemAbertura(canalId, empresaId, tel, consultor.usuario_id);
      this.aoAviso(canalId, `Mensagem de consultor (${consultor.nome}) sem atendimento pelo WhatsApp: não virou conversa de cliente.`);
      return { consultor: true, intermediacao: 'ignorada' };
    }
    if (m.tipo !== 'texto') return bloquear('arquivos e áudios do seu WhatsApp não são repassados. Envie pelo portal do IA Talk.', 'midia');
    // C7.2: marcador fora do formato nunca é ignorado em favor da citação (podia ser outro atendimento).
    if (p.malformado) {
      return bloquear('o código no começo da mensagem não está no formato certo. Use # ou ! e o número, com espaço antes do texto (ex.: #123 Bom dia).',
        'marcador_invalido');
    }
    let alvoId = null;
    let nota = p.marca === '!';
    if (m.citada) {
      const meta = this._citadaDoConsultor(canalId, empresaId, tel, m.citada);
      let citouAviso = false;
      if (meta?.intermediacao?.consultor_id === consultor.usuario_id && meta.intermediacao.conversa_id) {
        alvoId = meta.intermediacao.conversa_id;
        citouAviso = (meta.intermediacao.tipo || 'cliente') !== 'cliente'; // C7.1: aviso de início não é mensagem do cliente
      } else if (meta?.notificacao?.conversa_id) { alvoId = meta.notificacao.conversa_id; citouAviso = true; } // aviso de transferência
      else return bloquear('a mensagem citada não é de um atendimento seu encaminhado por aqui.', 'citacao_invalida');
      // Aviso do IA Talk (início, transferência) nunca autoriza resposta ao cliente: vira nota interna;
      // com "#" explícito os sinais conflitam (responder x citar aviso) → bloqueia.
      if (citouAviso && p.marca === '#') {
        return bloquear('a mensagem citada é um aviso do IA Talk, não do cliente. Para responder, cite a mensagem do cliente ou envie #protocolo e o texto sem citar.',
          'citacao_de_aviso');
      }
      if (citouAviso) nota = true;
      if (p.codigo) {
        const proto = this.db.prepare('SELECT protocolo FROM conversas WHERE id = ?').get(alvoId)?.protocolo;
        if (!intermediacao.protocoloConfere(proto, p.codigo)) return bloquear(`o código #${p.codigo} não é o da mensagem citada.`, 'codigo_divergente');
      }
    } else if (p.codigo) {
      const achados = meus.filter(c => intermediacao.protocoloConfere(c.protocolo, p.codigo));
      if (!achados.length) return bloquear(`#${p.codigo} não é um atendimento seu aberto pelo WhatsApp.`, 'codigo_desconhecido');
      if (achados.length > 1) return bloquear(`#${p.codigo} corresponde a mais de um atendimento. Use o protocolo completo (ex.: #${achados[0].protocolo}).`, 'codigo_ambiguo');
      alvoId = achados[0].id;
    } else {
      return bloquear('não identifiquei para qual atendimento é a mensagem.', 'sem_identificacao');
    }
    // Revalida no momento de usar: ainda dele, aberta, mesmo canal, intermediação ligada no setor.
    const alvo = meus.find(c => c.id === alvoId);
    if (!alvo) return bloquear('você não é o responsável por esse atendimento agora (ou ele foi encerrado).', 'sem_responsabilidade');
    if (!p.corpo) return bloquear('a mensagem está vazia.', 'vazia');
    const acesso = { empresaId, usuarioId: consultor.usuario_id, veTudo: false, rotinas: [] };
    try {
      if (nota) {
        this.nota(acesso, alvo.id, p.corpo);
        this._avisarConsultor(canalId, empresaId, tel, `📝 Nota interna registrada em #${intermediacao.curto(alvo.protocolo)}. Não foi ao cliente.`,
          consultor.usuario_id, [alvo]);
        return { consultor: true, intermediacao: 'nota', conversa_id: alvo.id };
      }
      this.responder(acesso, alvo.id, p.corpo, { via: 'whatsapp_consultor' });
      return { consultor: true, intermediacao: 'resposta', conversa_id: alvo.id };
    } catch (e) {
      if (!e?.codigo) throw e;
      return bloquear(`${e.message}`, e.codigo);
    }
  }

  // ── F07: conferência na hora de sair (auditoria C7.3–C7.5) ────────────────
  // Chamada pelo despachante da fila imediatamente antes de cada tentativa (inclusive novas tentativas),
  // sem await no meio. Vale para: encaminhamento ao consultor (metadados.intermediacao), aviso ao
  // consultor (intermediacao_aviso), resposta vinda do WhatsApp dele (via 'whatsapp_consultor') e aviso
  // de transferência (notificacao, F06.1: só o destinatário). @returns {string|null} motivo do descarte.
  conferirSaidaIntermediacao(m, meta) {
    const canal = this.db.prepare('SELECT uso, atendimento_empresa_id FROM canais WHERE id = ?').get(m.canal_id);
    if (!canal || !['atendimento', 'compartilhado'].includes(canal.uso) || canal.atendimento_empresa_id !== m.empresa_id) {
      return 'o canal não atende mais esta empresa';
    }
    // Destino atual: o consultor segue ativo na empresa e o telefone de hoje é o mesmo do pedido.
    const destino = (usuarioId) => {
      const u = this._consultorAtivo(m.empresa_id, usuarioId);
      if (!u) return 'o consultor não está mais ativo na empresa';
      return u.telefone && telefone.variantesBrasil(u.telefone).includes(m.destino) ? null : 'o telefone do consultor mudou no cadastro';
    };
    const conversa = (conversaId, consultorId, versao) => {
      const cv = this.db.prepare('SELECT situacao, canal_id, setor_id, responsavel_id, responsavel_versao FROM conversas WHERE id = ? AND empresa_id = ?')
        .get(String(conversaId || ''), m.empresa_id);
      if (!cv || cv.situacao !== 'aberta') return 'o atendimento foi encerrado';
      if (cv.canal_id !== m.canal_id) return 'o atendimento é de outro canal';
      if (!consultorId || cv.responsavel_id !== consultorId || cv.responsavel_versao !== versao) return 'o atendimento mudou de responsável';
      if (!this._intermediacaoNoSetor(cv.setor_id)) return 'a intermediação pelo WhatsApp foi desligada no setor';
      return null;
    };
    if (meta.intermediacao) {
      const e = meta.intermediacao;
      return conversa(e.conversa_id, e.consultor_id, e.responsavel_versao) || destino(e.consultor_id);
    }
    if (meta.via === 'whatsapp_consultor') {
      const c = meta.consultor || {};
      return conversa(meta.conversa_id, c.id, c.responsavel_versao) || (this._consultorAtivo(m.empresa_id, c.id) ? null : 'o consultor não está mais ativo na empresa');
    }
    if (meta.intermediacao_aviso) {
      const a = meta.intermediacao_aviso;
      if (!this._intermediacaoNaEmpresa(m.empresa_id)) return 'a intermediação pelo WhatsApp foi desligada';
      for (const c of a.conversas || []) {
        const r = conversa(c.id, a.consultor_id, c.versao);
        if (r) return `um atendimento citado no aviso mudou (${r})`;
      }
      return destino(a.consultor_id);
    }
    if (meta.notificacao) {
      const t = transferencias.aberta(this.db, String(meta.notificacao.conversa_id || ''));
      return t?.consultor_solicitado_id ? destino(t.consultor_solicitado_id) : null; // sem transferência: o despachante já descarta
    }
    return null;
  }

  // Descartada na saída: a resposta do consultor fica registrada no histórico como não enviada, ele é
  // avisado (se ainda puder receber) e o Terminal registra o fato, sem telefone e sem o texto.
  aoDescarteIntermediacao(m, meta, motivo) {
    const tipo = meta.via === 'whatsapp_consultor' ? 'resposta do consultor' : meta.intermediacao ? 'encaminhamento ao consultor'
      : meta.notificacao ? 'aviso de transferência' : 'aviso ao consultor';
    this.aoAviso(m.canal_id, `Intermediação pelo WhatsApp: ${tipo} descartado antes do envio (${motivo}).`);
    if (meta.via !== 'whatsapp_consultor') return;
    const cv = this.db.prepare('SELECT id, empresa_id, protocolo, canal_id FROM conversas WHERE id = ? AND empresa_id = ?').get(String(meta.conversa_id || ''), m.empresa_id);
    if (!cv) return;
    const autor = this._consultorAtivo(m.empresa_id, meta.consultor?.id) || this.db.prepare('SELECT nome FROM usuarios WHERE id = ?').get(meta.consultor?.id || '');
    const it = repo.adicionarItem(this.db, cv.id, { categoria: 'evento', autor: SISTEMA,
      texto: `Resposta de ${autor?.nome || 'consultor'} pelo WhatsApp não foi enviada ao cliente: ${motivo}.` });
    this.aoItem(cv.id, repo.paraItem(it));
    // Avisa o autor no WhatsApp (sem lista de atendimentos), só se a intermediação ainda vale para ele.
    if (autor?.telefone && telefone.valido(autor.telefone) && this._intermediacaoNaEmpresa(m.empresa_id)) {
      this._avisarConsultor(cv.canal_id, m.empresa_id, autor.telefone,
        `⚠️ Sua resposta para #${intermediacao.curto(cv.protocolo)} não foi enviada ao cliente: ${motivo}. Se ainda for o caso, use o portal do IA Talk.`, autor.id);
    }
  }

  // Item da própria conversa citado pelo cliente (mensagem.recebida.citada). Só com correspondência única.
  _itemCitado(conversaId, citada) {
    if (!citada?.id) return null;
    const sufixo = `_${citada.id}`;
    const p = { cv: conversaId, completo: citada.id_provedor || '', n: sufixo.length, sufixo };
    const linhas = this.db.prepare(`SELECT i.id, i.direcao FROM conversa_itens i LEFT JOIN mensagens mg ON mg.id = i.mensagem_id
        WHERE i.conversa_id = @cv AND i.categoria = 'mensagem' AND (i.id_provedor = @completo OR substr(i.id_provedor, -@n) = @sufixo
          OR mg.id_provedor = @completo OR substr(mg.id_provedor, -@n) = @sufixo) LIMIT 2`).all(p);
    return linhas.length === 1 ? { item_id: linhas[0].id, direcao: linhas[0].direcao } : null;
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
    if (!canal || !['atendimento', 'compartilhado'].includes(canal.uso) || !canal.atendimento_empresa_id) return null;
    if (!canal.setor_padrao_id) {
      const chaveSemSetor = m?.id_provedor
        ? recebimento.chaves.individual(canal.id, m.id_provedor)
        : recebimento.chaves.semId(canal.id, m);
      recebimento.registrar(this.db, {
        empresaId: canal.atendimento_empresa_id,
        canalId: canal.id,
        escopo: 'individual',
        tipo: 'falha_gravacao',
        motivo: 'sem_setor_padrao',
        detalhe: 'Canal em atendimento sem setor padrão configurado: a mensagem não foi encaminhada.',
        chave: chaveSemSetor,
        periodoDe: m?.em || null,
        periodoAte: m?.em || null,
      });
      this.aoAviso(canal.id, 'Canal em atendimento sem setor padrão definido: mensagem não foi encaminhada.');
      return null;
    }
    if (m?.de?.tipo !== 'telefone' || !telefone.valido(m.de.valor)) return null;
    const chave = m.id_provedor ? recebimento.chaves.individual(canal.id, m.id_provedor) : null;
    if (chave && recebimento.foiApagada(this.db, canal.atendimento_empresa_id, [chave])) {
      recebimento.resolver(this.db, canal.id, chave, 'apagada');
      return null;
    }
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
      const chaveSemId = m.id_provedor
        ? recebimento.chaves.individual(canal.id, m.id_provedor)
        : recebimento.chaves.semId(canal.id, m);
      recebimento.registrar(this.db, {
        empresaId: canal.atendimento_empresa_id,
        canalId: canal.id,
        escopo: 'individual',
        tipo: 'falha_gravacao',
        motivo: 'sem_identificador_decisao',
        detalhe: 'Mensagem compartilhada sem identificador final: não foi possível consultar o IA Command.',
        chave: chaveSemId,
        periodoDe: m.em || null,
        periodoAte: m.em || null,
      });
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
    if (!canal?.atendimento_empresa_id || canal.atendimento_empresa_id !== pendente.empresa_entrada) return null;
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
    // O IA Command usa o texto só para as palavras fixas ("atendente", "voltar ao assistente"); código de
    // verificação (6 dígitos) nunca é uma delas e não sai do Talk para lá.
    const textoDecisao = m.tipo === 'texto' && !ehCodigoVerificacao(m.texto) ? m.texto : '';
    // Áudio: pergunta de novo a cada segundo enquanto o IA Command transcreve, fora da fila do canal (as
    // outras mensagens não esperam). Passado o prazo, vale a decisão de sempre, sem o conteúdo.
    const esperandoAudio = m.tipo === 'audio' && Date.now() - Date.parse(pendente.criada_em) < ESPERA_AUDIO_MS;
    try {
      decisao = esperandoAudio ? await this.iaCommand.decisao(canal.numero, m.de.valor, m.id_decisao, textoDecisao, { audio: true })
        : await this.iaCommand.decisao(canal.numero, m.de.valor, m.id_decisao, textoDecisao);
    } catch (_) { decisao = null; }
    // N8: o registro pode ter sido excluído da grade enquanto aguardava a resposta do IA Command.
    const aindaExiste = this.db.prepare(`SELECT 1 FROM atendimento_entradas_pendentes
      WHERE canal_id = ? AND mensagem_id = ? AND referencia = ? AND empresa_entrada = ?`)
      .get(canalId, mensagemId, pendente.referencia, canal.atendimento_empresa_id);
    if (!aindaExiste) return null;
    if (decisao?.canal_encontrado && decisao.repassar_ligado === false) {
      this.db.prepare('DELETE FROM atendimento_entradas_pendentes WHERE canal_id = ? AND mensagem_id = ?').run(canalId, mensagemId);
      this._avisarUmaVez(canalId, 'chave_desligada');
      return null;
    }
    if (decisao?.aguardar_audio) {
      setTimeout(() => { this._enfileirarPendente(canalId, mensagemId).catch(() => null); }, PASSO_AUDIO_MS).unref();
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
      chave_desligada: 'Número compartilhado: "Atender aqui quem não é autorizado no IA Command" está desligado neste canal (IA Talk › Canais › Regras). Nenhuma conversa é gravada até ligar.',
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
    // Jaade (docs/continuidade-jaade-claude.md, J1): no número com setor atendido por automação, consultor
    // da empresa nunca vira conversa de cliente nem vai à automação. Sem automação nada muda.
    // F07: com a intermediação ligada em algum setor da empresa, a mensagem do consultor é tratada como
    // resposta/nota de um atendimento dele (ou bloqueada) — nunca como conversa de cliente.
    const comIntermediacao = this._intermediacaoNaEmpresa(empresaId);
    if (comIntermediacao || this._automacaoNoCanal(canalId, empresaId)) {
      const consultor = consultorDoRemetente(this.db, empresaId, m.de);
      if (consultor) {
        recebimento.resolver(this.db, canalId, chave, 'consultor');
        const cmd = this._tentarComandoConsultor(canal, m, consultor);
        if (cmd) return cmd;
        if (comIntermediacao) return this._mensagemDoConsultor(canal, m, consultor);
        this._avisarConsultorSemAbertura(canalId, empresaId, m.de.valor, consultor.usuario_id);
        this.aoAviso(canalId, `Mensagem de consultor (${consultor.nome}) no número atendido pela automação: não virou conversa de cliente.`);
        return { consultor: true };
      }
    }
    let enviouMenu = false;
    const guardadas = []; // arquivos gravados nesta entrada: saem do disco se a transação voltar
    const gravar = this.db.transaction(() => {
      const contato = repo.acharOuCriarContato(this.db, empresaId, m.de.valor, { nomeWhatsapp: m.nome || null });
      let aberta = repo.conversaAbertaDoContato(this.db, canalId, contato.id);
      const itens = [];
      const entrada = () => {
        // Reversão do piloto: automação desligada → a conversa volta para a fila antes de gravar a mensagem.
        const solta = this._soltarSeIndisponivel(aberta.id);
        if (solta) itens.push(solta);
        const md = this._midiaDaEntrada(empresaId, canalId, aberta.id, m);
        if (md?.caminho) guardadas.push(md);
        const tipo = md?.caminho ? armazem.tipoDoMime(md.mime) : (m.tipo || 'texto');
        // Código de verificação (Jaade F02): com a conversa na automação, texto só com 6 dígitos vai à
        // automação no webhook, mas o histórico guarda só o aviso (nem Central nem log mostram o código).
        const comAutomacao = !!this.db.prepare('SELECT automacao_aplicacao_id FROM conversas WHERE id = ?').get(aberta.id)?.automacao_aplicacao_id;
        const codigo = comAutomacao && tipo === 'texto' && ehCodigoVerificacao(m.texto);
        // Credenciais (piloto 1.0, RC2): com a conversa na automação, o histórico guarda o texto protegido
        // (lib/protecao-credenciais); a automação recebe o original no webhook. Sem automação, nada muda.
        const protegido = comAutomacao && !codigo && typeof m.texto === 'string' ? protegerCredenciais(m.texto) : m.texto;
        const item = repo.adicionarItem(this.db, aberta.id, { categoria: 'mensagem', direcao: 'entrada', autor: { tipo: 'contato', id: contato.id, nome: contato.nome },
          tipo, texto: codigo ? TEXTO_CODIGO_OCULTO : (protegido || null), idProvedor: m.id_provedor || null,
          midiaId: md?.id || null, em: m.em || agora() });
        itens.push(item);
        this._eventoMensagemRecebida(aberta.id, item, { canalId, contato, idProvedor: m.id_provedor, midia: md, citada: this._itemCitado(aberta.id, m.citada),
          textoReal: codigo ? String(m.texto).trim() : protegido !== m.texto ? m.texto : undefined });
      };
      let triagem = false;
      if (!aberta) {
        const padrao = this.db.prepare("SELECT id, nome, automacao_aplicacao_id FROM setores WHERE id = ? AND situacao = 'ativo'").get(canal.setor_padrao_id);
        if (!padrao) return null;
        // Se o setor padrão do canal tem automação pronta para este contato, a conversa entra direto nele
        // (a Jaade abre o diálogo e, só se o cliente pedir atendente, o menu dos setores humanos é exibido).
        const padraoComAutomacao = !!(padrao.automacao_aplicacao_id
          && webhooks.aplicacaoPronta(this.db, { aplicacaoId: padrao.automacao_aplicacao_id, empresaId, canalId })
          && automacaoContatos.contatoAutorizado(this.db, padrao.id, contato.telefone)
          && !this.bloqueioDoCanal({ canal_id: canalId, contato_telefone: contato.telefone }));
        // Menu de setores (§9.3): com 2+ opções e o canal podendo responder a este número, a conversa
        // nasce em triagem; com 1 opção vai direto para ela; sem menu (ou com Jaade no padrão), direto no setor.
        const menu = padraoComAutomacao ? null : this._menuDoCanal(canalId, empresaId);
        let setor = padrao;
        if (menu?.opcoes.length === 1) setor = this.db.prepare('SELECT id, nome FROM setores WHERE id = ?').get(menu.opcoes[0].setor_id) || padrao;
        else if (menu?.opcoes.length > 1 && !this.bloqueioDoCanal({ canal_id: canalId, contato_telefone: contato.telefone })) triagem = true;
        aberta = { id: repo.criarConversa(this.db, { empresaId, canalId, contatoId: contato.id, setorId: setor.id }) };
        if (triagem) repo.atualizarConversa(this.db, aberta.id, { triagem_desde: agora(), triagem_tentativas: 0 });
        itens.push(repo.adicionarItem(this.db, aberta.id, { categoria: 'evento', autor: SISTEMA, em: m.em || agora(),
          texto: triagem ? 'Conversa aberta: aguardando a escolha do setor no menu.' : `Conversa aberta no setor ${setor.nome}.` }));
        if (!triagem) this._automacaoAoEntrarNoSetor(aberta.id, setor.id, 'conversa_aberta');
        entrada();
        if (triagem) { itens.push(this._enviarSistema(aberta.id, menu.texto)); enviouMenu = true; }
      } else if (aberta.triagem_desde) {
        entrada();
        const r = this._escolherNoMenu(aberta, canal, m.texto);
        itens.push(...r.itens);
        triagem = !r.saiu;
        enviouMenu = r.enviou;
      } else {
        if (!aberta.responsavel_id && !aberta.automacao_aplicacao_id && (m.tipo || 'texto') === 'texto') {
          const txt = String(m.texto || '').trim();
          const querJaade = /^(?:jaade|chamado|reset(?:ar)?|reiniciar|cancelar?)$/i.test(txt)
            || /\b(?:abrir\s+(?:um\s+)?chamado|novo\s+chamado|falar\s+com\s+(?:a\s+)?jaade)\b/i.test(txt);
          if (querJaade) {
            const padrao = this.db.prepare("SELECT id, nome, automacao_aplicacao_id FROM setores WHERE id = ? AND situacao = 'ativo'").get(canal.setor_padrao_id);
            const pronto = !!(padrao?.automacao_aplicacao_id
              && webhooks.aplicacaoPronta(this.db, { aplicacaoId: padrao.automacao_aplicacao_id, empresaId, canalId })
              && automacaoContatos.contatoAutorizado(this.db, padrao.id, contato.telefone)
              && !this.bloqueioDoCanal({ canal_id: canalId, contato_telefone: contato.telefone }));
            if (pronto) {
              if (aberta.setor_id !== padrao.id) repo.atualizarConversa(this.db, aberta.id, { setor_id: padrao.id });
              this._automacaoAoEntrarNoSetor(aberta.id, padrao.id, 'reativada_usuario');
            }
          }
        }
        entrada();
      }
      this.db.prepare('UPDATE conversas SET nao_lidas = nao_lidas + 1 WHERE id = ?').run(aberta.id);
      recebimento.resolver(this.db, canalId, chave);
      return { id: aberta.id, empresa_id: empresaId, itens, triagem };
    });
    let cv;
    this._transcricoesPendentes = [];
    try { cv = gravar(); } catch (err) { this._transcricoesPendentes = []; guardadas.forEach(armazem.descartar); throw err; }
    if (!cv) { this._transcricoesPendentes = []; return null; }
    this.webhooksDespachante?.acordar();
    this._dispararTranscricoes();
    // Avisos só depois de gravado (a tela nunca vê o que não está no banco).
    for (const it of cv.itens) this.aoItem(cv.id, repo.paraItem(it));
    // F07: mensagem do cliente vai também ao WhatsApp do responsável (se a intermediação estiver ligada).
    for (const it of cv.itens) if (it.categoria === 'mensagem' && it.direcao === 'entrada') this._encaminharAoConsultor(cv.id, it);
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
  _menuDoCanal(canalId, empresaId, { apenasHumanos = false } = {}) {
    const c = this.db.prepare('SELECT menu FROM canais WHERE id = ?').get(canalId);
    const cfg = { ...configDoMenuDoCanal({}), ...repo.json(c?.menu, {}) };
    if (!cfg.ligado) return null;
    const setores = this.db.prepare("SELECT * FROM setores WHERE empresa_id = ? AND situacao = 'ativo'").all(empresaId)
      .filter(s => !apenasHumanos || !s.automacao_aplicacao_id)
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
    const padrao = (cv.automacao_ultima_aplicacao_id ? null : this.db.prepare("SELECT id, nome FROM setores WHERE id = ? AND situacao = 'ativo'").get(canal?.setor_padrao_id))
      || this.db.prepare('SELECT id, nome FROM setores WHERE id = ?').get(cv.setor_id);
    repo.atualizarConversa(this.db, cv.id, { setor_id: padrao.id, triagem_desde: null, triagem_tentativas: 0 });
    if (!cv.automacao_ultima_aplicacao_id) this._automacaoAoEntrarNoSetor(cv.id, padrao.id, 'setor_padrao');
    return repo.adicionarItem(this.db, cv.id, { categoria: 'evento', autor: SISTEMA, texto: `${motivo}: setor padrão (${padrao.nome}).` });
  }

  // Resposta do contato com a conversa em triagem. Nunca escolhe por adivinhação: na dúvida, repete o menu.
  // Devolve { itens, saiu, enviou } (saiu = foi para um setor; enviou = mandou mensagem ao contato).
  _escolherNoMenu(cv, canal, texto) {
    const menu = this._menuDoCanal(canal.id, cv.empresa_id, { apenasHumanos: !!cv.automacao_ultima_aplicacao_id });
    if (!menu || !menu.opcoes.length) return { itens: [this._triagemParaPadrao(cv, canal.id, 'Menu indisponível')], saiu: true, enviou: false };
    const r = menuSetores.interpretarResposta(String(texto || ''), menu.opcoes);
    const escolhido = r.setor_id && atuacao.setorNoCanal(this.db, { empresaId: cv.empresa_id, canalId: canal.id, setorId: r.setor_id })
      && this.db.prepare("SELECT id, nome FROM setores WHERE id = ? AND empresa_id = ? AND situacao = 'ativo'").get(r.setor_id, cv.empresa_id);
    if (escolhido) {
      repo.atualizarConversa(this.db, cv.id, { setor_id: escolhido.id, triagem_desde: null, triagem_tentativas: 0 });
      this._automacaoAoEntrarNoSetor(cv.id, escolhido.id, 'menu');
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
    const abertas = this.db.prepare(`SELECT cv.id, cv.empresa_id, cv.canal_id, cv.setor_id, cv.triagem_desde, cv.automacao_ultima_aplicacao_id, cn.menu FROM conversas cv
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
    this._exigirSemReservaDeOutro(acesso, cv); // transferência da automação reservada a outro consultor (F06.2)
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
      this._trocarResponsavel(cv.id, { automacao: null, motivo: 'assumida' }); // humano assumiu: automação para
      return true;
    }).immediate();
    this.webhooksDespachante?.acordar();
    if (!ok) {
      const atual = this._recarregar(cv);
      throw erro('conflito', atual.responsavel_id ? `${atual.responsavel_nome} já assumiu esta conversa.` : 'A conversa mudou. Recarregue e tente de novo.');
    }
    this._evento(cv, `${quem.nome} assumiu a conversa.`);
    this._iniciarIntermediacao(cv.id); // F07 (desligada por padrão): o atendimento segue também pelo WhatsApp dele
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
      // Devolver à fila não religa a automação: a volta à Jaade é explícita (transferir ao setor dela).
      this._trocarResponsavel(cv.id, { automacao: null, motivo: 'devolvida' });
    })();
    this.webhooksDespachante?.acordar();
    this._evento(cv, `${this._quem(acesso).nome} devolveu a conversa para a fila do setor ${cv.setor_nome}.`);
    const nova = this._recarregar(cv);
    this._avisar(nova, cv);
    return nova;
  }

  // Pessoa de destino de uma transferência: ativa, com vínculo ativo e no setor (ativo); em número
  // individual ou grupo, já autorizada a atender por ele (transferir não concede). Conferir antes
  // (erro rápido) e de novo na transação que grava: a inativação pode vencer a corrida entre as duas.
  // Usada pela transferência humana e pela pedida pela automação (F06.1). Erro no campo responsavel_id.
  _conferirPessoaDestino(cv, destino, usuarioId) {
    // Só id e nome: o objeto vai para retornos/eventos (o telefone, quando preciso, é lido à parte).
    const p = this.db.prepare(`SELECT u.id, u.nome FROM setor_membros sm JOIN usuarios u ON u.id = sm.usuario_id
          JOIN membros mb ON mb.usuario_id = u.id AND mb.empresa_id = ? AND mb.situacao = 'ativo'
          JOIN setores s ON s.id = sm.setor_id AND s.situacao = 'ativo'
          WHERE sm.setor_id = ? AND u.id = ? AND u.situacao = 'ativo'`).get(cv.empresa_id, destino.id, String(usuarioId)) || null;
    if (!p) throw invalido({ responsavel_id: `Escolha alguém do setor ${destino.nome} ou troque o setor.` });
    if (!atuacao.podeContinuar(this.db, { ...cv, setor_id: destino.id }, p.id).ok) {
      throw invalido({ responsavel_id: 'Esta pessoa não tem autorização para atender por este número individual.' });
    }
    if (cv.conversa_whatsapp_id) {
      const pode = gruposCorporativos.permissoes(this.db, { empresaId: cv.empresa_id, usuarioId: p.id,
        conversaId: cv.conversa_whatsapp_id }).enviar
        && gruposCorporativos.canaisDeEnvio(this.db, { empresaId: cv.empresa_id, usuarioId: p.id,
          conversaId: cv.conversa_whatsapp_id }).some(c => c.id === cv.canal_id);
      if (!pode) throw invalido({ responsavel_id: 'Esta pessoa não tem autorização para atender por este grupo e número.' });
    }
    return p;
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
    const conferirPessoa = () => this._conferirPessoaDestino(cv, destino, b.responsavel_id);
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
      // Para uma pessoa: automação para. Para um setor atendido por automação (sem pessoa): ela volta (devolução explícita).
      this._trocarResponsavel(cv.id, { automacao: pessoa ? null : this._automacaoDoSetor(cv.id, destino.id), motivo: 'transferida' });
    }).immediate();
    this.webhooksDespachante?.acordar();
    this._evento(cv, pessoa ? `${quem.nome} transferiu para ${pessoa.nome} (${destino.nome}).` : `${quem.nome} transferiu para o setor ${destino.nome}.`);
    if (b.nota) this._item(cv, { categoria: 'nota', autor: { tipo: 'atendente', ...quem }, texto: String(b.nota).trim() });
    if (pessoa) this._iniciarIntermediacao(cv.id); // F07: o novo responsável recebe pelo WhatsApp (se ligada)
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
      this._trocarResponsavel(cv.id, { automacao: null, motivo: 'encerrada' });
    })();
    this.webhooksDespachante?.acordar();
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
      this._trocarResponsavel(cv.id, { automacao: null, motivo: 'reaberta' });
    }).immediate();
    this.webhooksDespachante?.acordar();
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
  // automacao = { aplicacao_id, responsavel_versao }: resposta da automação; o despachante da fila confere
  // de novo, na hora de sair, se a conversa ainda está com ela nessa versão (senão descarta).
  _enviar(cv, texto, { autor, origem, usuarioId = null, aplicacaoId = null, marcar = true, tipo = 'texto', midiaId = null, automacao = null, via = null }) {
    const grupo = cv.conversa_whatsapp_id ? this.db.prepare("SELECT grupo_ref FROM conversas_whatsapp WHERE id = ? AND tipo = 'grupo'").get(cv.conversa_whatsapp_id) : null;
    const para = grupo?.grupo_ref || cv.contato_telefone;
    const m = aceitarEnvio(this.db, { empresaId: cv.empresa_id, canalId: cv.canal_id, para, texto, origem,
      usuarioId, aplicacaoId, correlacaoId: cv.protocolo, metadados: { conversa_id: cv.id, ...(automacao ? { automacao } : {}),
        ...(via ? { via, consultor: { id: usuarioId, responsavel_versao: cv.responsavel_versao } } : {}) }, tipo, midiaId,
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
      : r && r.repassar_ligado === false ? '"Atender aqui quem não é autorizado no IA Command" está desligado neste canal' : 'sem resposta do IA Command';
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
  _desmarcarNoIaCommand(cv, { avisar = true, menu = false } = {}) {
    const numeroCanal = this._compartilhado(cv);
    if (!numeroCanal) return Promise.resolve(null);
    return this._naFila(cv, async () => {
      const r = await this._tentar(() => (menu ? this.iaCommand.encerrado(numeroCanal, cv.contato_telefone, { menu: true })
        : this.iaCommand.encerrado(numeroCanal, cv.contato_telefone)), (x) => x?.canal_encontrado === true);
      if (!r.ok) { if (avisar || menu) this._falhaDeSincronizacao(cv, 'atendimento encerrado', r.r); return null; }
      if (avisar && r.r.encerrados > 0 && !this.bloqueioDoCanal(cv)) {
        this._enviar(this._recarregar(cv), 'O atendimento foi encerrado. O IA Command voltou a responder por aqui.',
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
    const vencer = () => {
      try { this.vencerTriagens(); } catch (err) { this.log?.error?.(`[IA Talk] Vencimento do menu de setores: ${err.message}`); }
      try { this.vencerTransferencias(); } catch (err) { this.log?.error?.(`[IA Talk] Vencimento das transferências da automação: ${err.message}`); }
      try { this.soltarAutomacoesIndisponiveis(); } catch (err) { this.log?.error?.(`[IA Talk] Conversas de automação desligada: ${err.message}`); }
    };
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

  // opcoes.via (F07): 'whatsapp_consultor' quando veio do celular do consultor. Vai aos metadados com o
  // consultor e a versão da atribuição: o despachante descarta se, antes de sair, a conversa mudou de
  // responsável (inclusive ida e volta ao mesmo consultor), fechou ou a intermediação foi desligada (C7.4).
  // Pelo WhatsApp nunca assume: só responde quem já é o responsável.
  responder(acesso, id, texto, { via = null } = {}) {
    const cv = this.conversa(acesso, id);
    exigirCampos({ texto }, { texto: textoEntre('a resposta', TEXTO_MAXIMO) });
    if (via && cv.responsavel_id !== acesso.usuarioId) throw erro('conflito', 'Você não é o responsável por este atendimento agora.');
    if (cv.situacao === 'encerrada' || (cv.responsavel_id && cv.responsavel_id !== acesso.usuarioId)) throw erro('conflito', this.envio(acesso, cv).motivo);
    const semNumero = this._bloqueioDoNumero(acesso, cv) || this._bloqueioDoGrupo(acesso, cv);
    if (semNumero) throw erro('sem_permissao', semNumero);
    const bloqueio = this.bloqueioDoCanal(cv);
    if (bloqueio) throw erro(bloqueio.codigo, bloqueio.motivo);
    const quem = this._quem(acesso);
    if (!cv.responsavel_id) this.assumir(acesso, id); // responder da fila já assume (ou 409 se alguém levou antes)
    const it = this._enviar(cv, String(texto).trim(), { autor: { tipo: 'atendente', ...quem }, origem: 'atendimento', usuarioId: quem.id, via });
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

  // J2A Consultoria — leitura e gravação da automação do setor (Parte B; só administrador).
  automacaoDoSetorInfo(acesso, setorId) {
    const s = repo.buscarSetor(this.db, acesso.empresaId, setorId);
    if (!s) throw erro('nao_encontrado', 'Setor não encontrado.');
    const canaisPadrao = this.db.prepare(`SELECT c.id, c.nome FROM canais c
        JOIN canal_empresas ce ON ce.canal_id = c.id
        WHERE ce.empresa_id = ? AND c.setor_padrao_id = ? ORDER BY c.nome`).all(acesso.empresaId, s.id);
    const apps = this.db.prepare('SELECT id, nome, situacao, webhook_ativo, webhook_url, webhook_segredo_cifrado FROM aplicacoes WHERE empresa_id = ? ORDER BY nome').all(acesso.empresaId);
    // J2A Consultoria (auditoria 20/12): "pronta" é conferida nos canais por onde o setor recebe conversa —
    // os canais em que ele é o setor padrão; se não for padrão de nenhum, todos os canais de atendimento da empresa.
    const canaisRelevantes = canaisPadrao.length ? canaisPadrao : this.db.prepare(`SELECT c.id, c.nome FROM canais c
        JOIN canal_empresas ce ON ce.canal_id = c.id
        WHERE ce.empresa_id = ? AND c.uso IN ('atendimento', 'compartilhado') ORDER BY c.nome`).all(acesso.empresaId);
    const aplicacoes = apps.map(a => {
      const semAutorizacao = canaisRelevantes.filter(c => !this.db.prepare('SELECT 1 FROM aplicacao_canais WHERE aplicacao_id = ? AND canal_id = ?').get(a.id, c.id));
      const pendencias = [];
      if (a.situacao !== 'ativa') pendencias.push('aplicação inativa');
      if (!a.webhook_ativo) pendencias.push('webhook desligado');
      if (!a.webhook_url) pendencias.push('sem URL de webhook');
      if (!a.webhook_segredo_cifrado) pendencias.push('sem segredo de webhook');
      if (!canaisRelevantes.length) pendencias.push('nenhum canal de atendimento na empresa');
      for (const c of semAutorizacao) pendencias.push(`sem autorização no canal ${c.nome}`);
      return { id: a.id, nome: a.nome, pronta: pendencias.length === 0, pendencias };
    });
    const onda1 = repo.onda1DoSetor(s, null, this.db);
    return {
      setor_id: s.id,
      versao: s.versao,
      aplicacao_id: s.automacao_aplicacao_id || null,
      contatos: automacaoContatos.listaDoSetor(this.db, s.id),
      contingencia_min: Number(onda1.distribuicao?.automacao_contingencia_min || 0),
      aplicacoes,
      canais_padrao: canaisPadrao,
    };
  }

  atualizarAutomacaoSetor(acesso, setorId, b = {}) {
    const atual = repo.buscarSetor(this.db, acesso.empresaId, setorId);
    if (!atual) throw erro('nao_encontrado', 'Setor não encontrado.');
    if (b.versao !== undefined && Number(b.versao) !== atual.versao) {
      throw erro('conflito', 'Este setor foi alterado por outra pessoa. Recarregue antes de salvar.');
    }
    const aplicacaoId = b.aplicacao_id ? String(b.aplicacao_id).trim() : null;
    if (aplicacaoId) {
      const app = this.db.prepare('SELECT id FROM aplicacoes WHERE id = ? AND empresa_id = ?').get(aplicacaoId, acesso.empresaId);
      if (!app) throw invalido({ automacao_aplicacao_id: 'Aplicação não encontrada nesta empresa.' });
    }
    const contRaw = b.contingencia_min === undefined || b.contingencia_min === null || b.contingencia_min === '' ? 0 : Number(b.contingencia_min);
    if (!Number.isInteger(contRaw) || contRaw < 0 || contRaw > 1440) {
      throw invalido({ automacao_contingencia_min: 'Informe um número inteiro de 0 a 1440 minutos.' });
    }
    const brutoContatos = Array.isArray(b.contatos)
      ? b.contatos.map(x => String(x || '').trim()).filter(Boolean)
      : String(b.contatos || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    if (brutoContatos.length > automacaoContatos.LIMITE) {
      throw invalido({ automacao_contatos: `Máximo de ${automacaoContatos.LIMITE} contatos na lista do piloto.` });
    }
    for (let i = 0; i < brutoContatos.length; i++) {
      if (!/^\d{12,13}$/.test(brutoContatos[i])) {
        throw invalido({ automacao_contatos: `Linha ${i + 1} inválida: use somente 12 ou 13 dígitos (55DDNNNNNNNNN).` });
      }
    }
    let dist = {};
    try {
      const parsed = JSON.parse(atual.distribuicao || 'null');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) dist = parsed;
    } catch (_) {}
    dist.automacao_contatos = brutoContatos;
    dist.automacao_contingencia_min = contRaw;

    const desligou = !!(atual.automacao_aplicacao_id && !aplicacaoId);
    const itensSoltos = [];
    const t = agora();
    const gravado = this.db.transaction(() => {
      const r = this.db.prepare(`UPDATE setores SET automacao_aplicacao_id = ?, distribuicao = ?, versao = versao + 1, atualizado_em = ?
          WHERE id = ? AND empresa_id = ? AND versao = ?`).run(aplicacaoId, JSON.stringify(dist), t, atual.id, acesso.empresaId, atual.versao);
      if (!r.changes) throw erro('conflito', 'Este setor foi alterado por outra pessoa. Recarregue antes de salvar.');
      if (desligou) {
        const abertas = this.db.prepare("SELECT id FROM conversas WHERE setor_id = ? AND situacao = 'aberta' AND responsavel_id IS NULL AND automacao_aplicacao_id IS NOT NULL").all(atual.id);
        for (const cv of abertas) {
          const it = this._soltarSeIndisponivel(cv.id);
          if (it) itensSoltos.push({ conversaId: cv.id, item: it });
        }
      }
      return repo.buscarSetor(this.db, acesso.empresaId, atual.id);
    }).immediate();

    for (const s of itensSoltos) {
      this.aoItem(s.conversaId, repo.paraItem(s.item));
      const cv = this._recarregar({ id: s.conversaId, empresa_id: acesso.empresaId });
      if (cv) this._avisar(cv);
    }
    if (itensSoltos.length) this.webhooksDespachante?.acordar();
    return {
      setor: repo.paraSetor(this.db, gravado),
      total_contatos: brutoContatos.length,
      contingencia_min: contRaw,
      desligou,
      devolvidas: itensSoltos.length,
    };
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

module.exports = { Atendimento, validarHorario, validarForaHorario, COMANDO_CONSULTOR };
