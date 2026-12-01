'use strict';

// Provedor WhatsApp Web (whatsapp-web.js — a mesma biblioteca do IA Command,
// mas na cópia corrigida de vendor/whatsapp-web.js: ver o LEIA-ME de lá).
// Roda DENTRO do processo filho do canal (canais/runner.js), nunca no processo
// principal do Talk. Receita de boot copiada do IA Command
// (apps/IA Command/modules/whatsapp/service.js: PUPPETEER_ARGS, LocalAuth,
// resolveChromePath, eventos qr/authenticated/ready/disconnected/message).
//
// Sessão própria do Talk em data/sessoes/ — nunca reutiliza a pasta
// .wwebjs_auth do IA Command. Entra no número como mais um "aparelho conectado".

const fs = require('fs');
const BIBLIOTECA_WWEB = '../../vendor/whatsapp-web.js';
const path = require('path');
const QRCode = require('qrcode');
const { RAIZ_REPO } = require('../config');

// Cache de versões do WhatsApp Web: SEMPRE o mesmo do IA Command (<raiz>/.wwebjs_cache;
// só cópias da página do WhatsApp Web, não é sessão). Sem caminho, a biblioteca usa
// ./.wwebjs_cache relativo à pasta do serviço: o Talk não achava a versão compatível,
// carregava a mais nova e falhava com "Cannot read properties of null (reading 'Socket')".
const DIR_CACHE_VERSOES = path.join(RAIZ_REPO, '.wwebjs_cache');
const { ProvedorBase, ErroProvedor, CAPACIDADES_VAZIAS, validarEnvelope } = require('./interface');

const PUPPETEER_ARGS = [
  '--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu',
  '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
  '--disable-default-apps', '--disable-sync', '--mute-audio',
  '--hide-scrollbars', '--metrics-recording-only', '--remote-debugging-port=0',
  '--disable-hang-monitor', '--disable-crash-reporter', '--disable-in-process-stack-traces',
  '--disable-features=TranslateUI', '--renderer-process-limit=1',
];

const QR_VALIDADE_MS = 60_000;
const TIPOS_IGNORADOS = new Set(['e2e_notification', 'notification_template', 'protocol', 'gp2', 'call_log', 'revoked', 'ciphertext']);
const TIPO_MENSAGEM = { chat: 'texto', text: 'texto', image: 'imagem', document: 'documento', audio: 'audio', ptt: 'audio', video: 'video', sticker: 'imagem' };
const ESPERA_DOWNLOAD_MS = 60_000;
const RECUPERAR_MAX_SEG = 24 * 60 * 60;     // P2: recupera no máximo as últimas 24 h
const RECUPERAR_MAX_CONVERSAS = 200;
const RECUPERAR_MAX_POR_CONVERSA = 50;
const MAX_MIDIA_BYTES = 16 * 1024 * 1024;
const GRUPO_REF = /^\d+(?:-\d+)?@g\.us$/;

// Localização, contato e enquete viram texto descritivo (§10.6).
function textoDescritivo(msg) {
  if (msg.type === 'location' && msg.location) return `📍 Localização: ${Number(msg.location.latitude).toFixed(5)}, ${Number(msg.location.longitude).toFixed(5)}${msg.location.description ? ` (${msg.location.description})` : ''}`;
  if (msg.type === 'vcard' || msg.type === 'multi_vcard') return `👤 Contato compartilhado: ${String(msg.body || '').match(/FN:(.*)/)?.[1]?.trim() || 'sem nome'}`;
  if (msg.type === 'poll_creation') return `📊 Enquete: ${msg.pollName || ''}`.trim();
  return null;
}

// Baixa a mídia de uma mensagem (§10.6). Nunca derruba a mensagem: falha/limite vira `arquivo_falha`.
async function midiaDaMensagem(msg) {
  const voz = msg.type === 'ptt';
  const nomePadrao = { image: 'imagem', sticker: 'figurinha', audio: 'audio', ptt: 'audio', document: 'documento', video: 'video' }[msg.type] || 'arquivo';
  const declarado = Number(msg._data?.size || 0);
  if (declarado > MAX_MIDIA_BYTES) return { arquivo_falha: { motivo: 'grande', nome: msg._data?.filename || nomePadrao, mime: msg._data?.mimetype || null, tamanho: declarado, voz } };
  try {
    let prazo;
    const m = await Promise.race([msg.downloadMedia(), new Promise((_, rej) => { prazo = setTimeout(() => rej(new Error('tempo esgotado')), ESPERA_DOWNLOAD_MS); })]).finally(() => clearTimeout(prazo));
    if (!m?.data) return { arquivo_falha: { motivo: 'falhou', nome: nomePadrao, mime: null, tamanho: 0, voz } };
    if (Math.floor(m.data.length * 3 / 4) > MAX_MIDIA_BYTES) return { arquivo_falha: { motivo: 'grande', nome: m.filename || nomePadrao, mime: m.mimetype || null, tamanho: Math.floor(m.data.length * 3 / 4), voz } };
    return { arquivo: { nome: m.filename || nomePadrao, base64: m.data, voz } };
  } catch (_) {
    return { arquivo_falha: { motivo: 'falhou', nome: nomePadrao, mime: null, tamanho: 0, voz } };
  }
}
const ACK_ESTADO = { 1: 'enviada', 2: 'entregue', 3: 'lida', 4: 'lida' };

const CAPACIDADES = Object.freeze({
  ...CAPACIDADES_VAZIAS,
  texto: true,
  formatacao: 'whatsapp',
  imagem: true,
  documento: true,
  audio: true,
  video: false,
  grupos: true,
  recibos: Object.freeze({ enviada: true, entregue: true, lida: true }),
  qr: true,
  max_midia_bytes: 16 * 1024 * 1024,
  mimes_aceitos: Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'application/pdf',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/csv', 'text/plain', 'audio/ogg', 'audio/mpeg']),
});

function resolverChrome() {
  const candidatos = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean);
  return candidatos.find(p => fs.existsSync(p)) || null;
}

const digitos = (v) => String(v || '').split('@')[0].replace(/\D/g, '');

function normalizarGrupo(valor) {
  const bruto = String(valor || '').trim();
  const completo = bruto.endsWith('@g.us') ? bruto : `${bruto}@g.us`;
  if (!GRUPO_REF.test(completo)) throw new ErroProvedor('permanente', 'grupo_invalido', 'Grupo do WhatsApp inválido.');
  return completo;
}

// Remetente "@lid" (identificador interno do WhatsApp, não é o telefone): tenta
// 1) client.getContactLidAndPhone (pede o telefone ao próprio WhatsApp Web) e
// 2) como o IA Command (_resolverSender): msg.author, contact.number e contact.id,
// descartando o que for o próprio LID. Devolve null se nenhum telefone aparecer.
async function resolverTelefoneLid(msg, client) {
  const lid = digitos(msg.from);
  const candidatos = [];
  try {
    const [r] = (await client?.getContactLidAndPhone?.([msg.from])) || [];
    candidatos.push(r?.pn);
  } catch (_) { /* segue para o contato */ }
  candidatos.push(msg.author);
  try {
    const contato = await msg.getContact();
    candidatos.push(contato?.id?._serialized, contato?.number);
  } catch (_) { /* sem contato */ }
  for (const c of candidatos) {
    const v = String(c || '');
    if (!v || v.includes('@lid')) continue;
    const d = digitos(v);
    if (d && d !== lid) return d;
  }
  return null;
}

// Nome de perfil do WhatsApp: o notifyName quase nunca vem na mensagem; o nome fica no contato
// (pushname = o que a pessoa escolheu; verifiedName = conta comercial; name = como está na agenda do aparelho do canal).
async function nomeDoPerfil(msg) {
  const doAviso = String(msg._data?.notifyName || '').trim();
  if (doAviso) return doAviso.slice(0, 80);
  try {
    const c = await msg.getContact();
    const nome = [c?.pushname, c?.verifiedName, c?.name].map(v => String(v || '').trim()).find(Boolean);
    return nome ? nome.slice(0, 80) : null;
  } catch (_) { return null; }
}

class ProvedorWweb extends ProvedorBase {
  // canal: { id, sessao_id }; dirSessoes: data/sessoes
  // observarGrupos (Fase 1, prova em backend/grupos/): desligado por padrão e sem ninguém que o ligue;
  // o runner também não repassa 'observacao_grupo'. Ligado, emite cada mensagem de grupo (recebida
  // pelo 'message' e própria pelo 'message_create') com o identificador completo do grupo e do autor.
  constructor({ canal, dirSessoes, log = () => {}, observarGrupos = false }) {
    super({ canal, log });
    this.dirSessoes = dirSessoes;
    this.client = null;
    this.observarGrupos = observarGrupos === true;
  }

  _ligarObservacaoGrupos(c) {
    if (!this.observarGrupos) return;
    const falha = (err) => this.log('error', `Falha ao ler mensagem de grupo: ${err.message}`);
    const observar = (msg, via) => {
      // Download de mídia e resolução do contato são assíncronos. A fila preserva a ordem observada
      // por esta sessão; outras sessões continuam independentes e são conciliadas pela persistência.
      this._filaGrupos = (this._filaGrupos || Promise.resolve()).then(() => this._observarGrupo(msg, via)).catch(falha);
    };
    c.on('message', (msg) => { if (!msg?.fromMe) observar(msg, 'evento'); });
    // Próprias só chegam aqui (o 'message' não dispara para elas). O recebido também passa pelo
    // 'message_create', mas já sai pelo 'message': aqui só as próprias.
    c.on('message_create', (msg) => { if (msg?.fromMe) observar(msg, 'criacao'); });
  }

  // Entrega os dados brutos que a prova valida; não decide autorização nem descarta por formato.
  async _observarGrupo(msg, via) {
    if (!this.observarGrupos || !msg || msg.isStatus || TIPOS_IGNORADOS.has(msg.type)) return;
    if (via !== 'recuperacao' && this._aceitarApos && Number(msg.timestamp || 0) < this._aceitarApos) return;
    const serial = (v) => (v && typeof v === 'object' ? v._serialized : v);
    const remoto = serial(msg.id?.remote);
    const conversa = msg.fromMe ? serial(msg.to) : serial(msg.from);
    if (!String(remoto || conversa || '').endsWith('@g.us')) return;
    // id.remote e from/to precisam apontar o mesmo grupo; se divergirem, não há como saber de qual é.
    if (remoto && conversa && remoto !== conversa) {
      this.log('warning', 'Mensagem de grupo com identificação divergente ignorada.');
      return;
    }
    const descritivo = textoDescritivo(msg);
    const tipo = descritivo ? 'texto' : (TIPO_MENSAGEM[msg.type] || 'outro');
    const midia = msg.hasMedia && tipo !== 'texto' ? await midiaDaMensagem(msg) : {};
    const autorNome = msg.fromMe ? null : await nomeDoPerfil(msg);
    this.emit('observacao_grupo', {
      ...midia,
      grupoRef: String(remoto || conversa),
      idProvedor: typeof msg.id?._serialized === 'string' ? msg.id._serialized : null,
      idFinal: msg.id?.id != null ? String(msg.id.id) : null,
      propria: msg.fromMe === true,
      autor: msg.fromMe ? null : (serial(msg.author) || serial(msg.id?.participant) || null),
      tipo,
      texto: descritivo || (msg.hasMedia && msg.type !== 'document' && msg.type !== 'image' && msg.type !== 'video' ? '' : msg.body || ''),
      ...(autorNome ? { autorNome } : {}),
      em: new Date(Number(msg.timestamp || Date.now() / 1000) * 1000).toISOString(),
      via,
    });
  }

  get codigo() { return 'wweb'; }

  capacidades() { return CAPACIDADES; }

  pastaSessao() { return path.join(this.dirSessoes, `session-${this.canal.sessao_id}`); }

  temSessao() { return fs.existsSync(this.pastaSessao()); }

  async iniciar() {
    const { Client, LocalAuth } = require(BIBLIOTECA_WWEB);
    this._mudarEstado('iniciando');
    fs.mkdirSync(this.dirSessoes, { recursive: true });
    const puppeteer = { headless: true, args: PUPPETEER_ARGS };
    const chrome = resolverChrome();
    if (chrome) puppeteer.executablePath = chrome;
    const versao = String(process.env.IA_TALK_WA_WEB_VERSION || process.env.IAC_WA_WEB_VERSION || '').trim();
    const opcoesVersao = versao
      ? { webVersion: versao, webVersionCache: { type: 'local', path: DIR_CACHE_VERSOES, strict: true } }
      : { webVersionCache: { type: 'local', path: DIR_CACHE_VERSOES } };

    this.client = new Client({
      authStrategy: new LocalAuth({ clientId: this.canal.sessao_id, dataPath: this.dirSessoes }),
      puppeteer,
      qrMaxRetries: 8,
      ...opcoesVersao,
    });
    const c = this.client;
    if (chrome) this.log('info', `Chrome: ${chrome}`);
    if (versao) this.log('info', `WhatsApp Web: versão fixada ${versao} (cache do IA Command).`);
    this.log('info', this.temSessao() ? 'Sessão salva encontrada. Conectando ao WhatsApp…' : 'Sem sessão salva: gerando QR Code.');

    c.on('qr', async (qr) => {
      const imagem = await QRCode.toDataURL(qr, { margin: 1, width: 280 });
      this._mudarEstado('qr_pendente');
      this.emit('qr', { qr: imagem, expira_em: new Date(Date.now() + QR_VALIDADE_MS).toISOString() });
    });
    c.on('loading_screen', (pct) => this.log('info', `Carregando o WhatsApp (${pct}%)…`));
    c.on('authenticated', () => this.log('success', 'WhatsApp autenticado; aguardando ficar pronto…'));
    c.on('ready', () => {
      // P2: com ponto de controle, aceita o que chegou depois dele (no máximo 24 h) e recupera as não
      // lidas; sem ponto (número novo), só o que chegar daqui em diante (não importa o histórico).
      const agoraSeg = Math.floor(Date.now() / 1000);
      const desde = Date.parse(this.canal.recebido_ate || '');
      const corteIndividual = Number.isFinite(desde) ? Math.max(Math.floor(desde / 1000) - 5, agoraSeg - RECUPERAR_MAX_SEG) : agoraSeg - 30;
      // Grupos não dependem de unreadCount: alguém pode ler pelo celular enquanto o Talk está fora.
      // A persistência elimina repetições, então a recuperação conservadora revê no máximo 24 horas.
      // Uma gravação pode falhar antes de outra mais recente avançar o ponto. Reexaminar a janela
      // inteira evita que esse avanço esconda a falha; a persistência elimina as repetições.
      const corteGrupo = agoraSeg - RECUPERAR_MAX_SEG;
      this._aceitarApos = this.observarGrupos ? Math.min(corteIndividual, corteGrupo) : corteIndividual;
      if (Number.isFinite(desde) || this.observarGrupos) setTimeout(() => this._recuperarNaoLidas().catch(err => this.log('warning', `Recuperação de mensagens não concluída: ${err.message}`)), 3000);
      this.emit('identidade', { numero: digitos(c.info?.wid?.user) });
      this._mudarEstado('conectado');
    });
    c.on('auth_failure', () => this._mudarEstado('erro', 'O WhatsApp recusou a sessão salva. Gere um novo QR Code.'));
    c.on('disconnected', (motivo) => this._mudarEstado('desconectado', `WhatsApp desconectado (${motivo || 'sem motivo informado'}).`));
    c.on('message', (msg) => this._receber(msg).catch(err => this.log('error', `Falha ao ler mensagem recebida: ${err.message}`)));
    this._ligarObservacaoGrupos(c);
    c.on('message_ack', (msg, ack) => {
      const estado = ack === -1 ? 'falhou' : ACK_ESTADO[ack];
      if (estado) this.emit('status', { id_provedor: msg.id?._serialized, estado, em: new Date().toISOString() });
    });

    c.initialize().catch((err) => this._mudarEstado('erro', `Falha ao iniciar o WhatsApp: ${err.message}`));
  }

  // P2: individuais usam as não lidas; grupos corporativos revêem a janela limitada mesmo com
  // unreadCount zero. A persistência autoriza o grupo e elimina o que já foi gravado pela sessão.
  async _recuperarNaoLidas() {
    const c = this.client;
    if (!c) return 0;
    const todos = await c.getChats();
    const habilitados = Array.isArray(this.canal.grupos_recuperacao) ? new Map(this.canal.grupos_recuperacao.map(g => [g.grupoRef, Date.parse(g.desde)])) : null;
    const chats = [
      ...todos.filter(ch => ch.isGroup && this.observarGrupos && (!habilitados || habilitados.has(ch.id?._serialized))),
      ...todos.filter(ch => !ch.isGroup && ch.unreadCount > 0).slice(0, RECUPERAR_MAX_CONVERSAS),
    ];
    let n = 0; let grupos = 0;
    for (const ch of chats) {
      let limite = ch.isGroup ? 100 : Math.min(ch.unreadCount, RECUPERAR_MAX_POR_CONVERSA);
      let msgs;
      try {
        msgs = await ch.fetchMessages({ limit: limite });
        if (ch.isGroup) {
          const desde = habilitados?.get(ch.id?._serialized);
          while (msgs.length >= limite && !(Number.isFinite(desde) && msgs.some(m => Number(m.timestamp || 0) * 1000 < desde - 1000))) {
            const anterior = msgs.length;
            limite *= 2;
            const mais = await ch.fetchMessages({ limit: limite });
            msgs = mais;
            if (mais.length <= anterior) break;
          }
        }
      } catch (err) {
        this.log('warning', `Recuperação de histórico não concluída: ${err.message}`);
        continue;
      }
      for (const msg of msgs) {
        if (ch.isGroup && habilitados && Number.isFinite(habilitados.get(ch.id?._serialized)) && Number(msg.timestamp || 0) * 1000 < habilitados.get(ch.id?._serialized) - 1000) continue;
        if (!ch.isGroup && Number(msg.timestamp || 0) < this._aceitarApos) continue;
        if (ch.isGroup) {
          await this._observarGrupo(msg, 'recuperacao');
          grupos++;
        } else if (!msg.fromMe) {
          await this._receber(msg);
          n++;
        }
      }
    }
    if (n) this.log('info', `${n} mensagem(ns) recebida(s) enquanto o canal estava fora foram recuperadas.`);
    if (grupos) this.log('info', `${grupos} observação(ões) de grupo após reconexão foram conferidas.`);
    return n + grupos;
  }

  async _receber(msg) {
    if (msg.fromMe || msg.isStatus || TIPOS_IGNORADOS.has(msg.type)) return;
    if (this._aceitarApos && Number(msg.timestamp || 0) < this._aceitarApos) return;
    // A mesma mensagem pode vir pelo evento e pela recuperação (P2): só a primeira segue.
    const idVisto = msg.id?._serialized || msg.id?.id;
    if (idVisto) {
      this._vistas = this._vistas || new Set();
      if (this._vistas.has(idVisto)) return;
      this._vistas.add(idVisto);
      if (this._vistas.size > 5000) this._vistas.delete(this._vistas.values().next().value);
    }
    const grupo = String(msg.from || '').endsWith('@g.us');
    let valor = digitos(msg.from);
    let tipoRemetente = grupo ? 'grupo' : 'telefone';
    if (!grupo && String(msg.from || '').includes('@lid')) {
      const tel = await resolverTelefoneLid(msg, this.client);
      // Sem telefone o remetente sai como 'lid' (nunca como telefone): o código interno do WhatsApp
      // pode ter 12–13 dígitos e passaria por número; no número compartilhado isso poderia levar
      // a conversa de um usuário do ERP para o Talk. Fica registrado no log.
      if (tel) valor = tel;
      else {
        tipoRemetente = 'lid';
        this.log('warning', `Remetente sem telefone identificável (código interno do WhatsApp ••••${valor.slice(-4)}).`);
      }
    }
    // Mídia só em conversa individual (grupo não vira conversa): baixada aqui, conferida e guardada no servidor.
    const midia = !grupo && msg.hasMedia && TIPO_MENSAGEM[msg.type] && TIPO_MENSAGEM[msg.type] !== 'texto' ? await midiaDaMensagem(msg) : {};
    const descritivo = textoDescritivo(msg);
    this.emit('mensagem', {
      ...midia,
      id_provedor: msg.id?._serialized,
      // Só o ID final (igual nas duas cópias): o _serialized traz o remetente, que pode vir @c.us num lado e @lid no outro.
      id_decisao: msg.id?.id ? String(msg.id.id) : null,
      de: { tipo: tipoRemetente, valor, autor: grupo ? digitos(msg.author) : undefined },
      tipo: descritivo ? 'texto' : (TIPO_MENSAGEM[msg.type] || 'outro'),
      texto: descritivo || (msg.hasMedia && msg.type !== 'document' && msg.type !== 'image' && msg.type !== 'video' ? '' : msg.body || ''),
      nome: grupo ? null : await nomeDoPerfil(msg),
      em: new Date(Number(msg.timestamp || Date.now() / 1000) * 1000).toISOString(),
    });
  }

  async parar() {
    const c = this.client;
    this.client = null;
    if (c) await c.destroy().catch(() => {});
    this._mudarEstado('parado');
  }

  async listarGrupos() {
    if (!this.client || this._estado !== 'conectado') throw new ErroProvedor('temporario', 'canal_desconectado', 'Canal não está conectado.');
    const chats = await this.client.getChats();
    return chats.filter((ch) => ch?.isGroup).map((ch) => {
      const serial = ch.id && typeof ch.id === 'object' ? ch.id._serialized : ch.id;
      if (!GRUPO_REF.test(String(serial || ''))) return null;
      return {
        grupoRef: String(serial),
        nome: String(ch.name || '').trim().slice(0, 120) || 'Grupo sem nome',
        participantes: Array.isArray(ch.participants) ? ch.participants.length : null,
        somenteLeitura: ch.isReadOnly === true,
      };
    }).filter(Boolean).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR') || a.grupoRef.localeCompare(b.grupoRef));
  }

  async enviar(envelope) {
    validarEnvelope(envelope, CAPACIDADES);
    if (!this.client || this._estado !== 'conectado') throw new ErroProvedor('temporario', 'canal_desconectado', 'Canal não está conectado.');
    const { MessageMedia } = require(BIBLIOTECA_WWEB);
    let destino;
    if (envelope.destinatario.tipo === 'grupo') destino = normalizarGrupo(envelope.destinatario.valor);
    else {
      const id = await this.client.getNumberId(digitos(envelope.destinatario.valor)).catch(() => null);
      if (!id) throw new ErroProvedor('permanente', 'numero_inexistente', 'Número não encontrado no WhatsApp.');
      destino = id._serialized;
    }
    try {
      const conteudo = envelope.tipo === 'texto'
        ? envelope.texto
        : new MessageMedia(envelope.arquivo.mime, envelope.arquivo.dados.toString('base64'), envelope.arquivo.nome);
      const opcoes = envelope.tipo !== 'texto' && envelope.legenda ? { caption: envelope.legenda } : undefined;
      const r = await this.client.sendMessage(destino, conteudo, opcoes);
      return { id_provedor: r?.id?._serialized || null, aceito_em: new Date().toISOString() };
    } catch (err) {
      // Pode ter saído ou não: não reenviar automaticamente.
      throw new ErroProvedor('desconhecido', 'resultado_desconhecido', `O envio não confirmou: ${err.message}`);
    }
  }

  // Apaga a sessão salva (o celular terá de ler um novo QR). Só com o cliente parado.
  // Sai do WhatsApp (remove este aparelho da lista do celular) e apaga a sessão.
  async desvincular() {
    const c = this.client;
    if (c) await c.logout().catch(err => this.log('warning', `Não consegui sair do WhatsApp (${err.message}). Remova o aparelho pelo celular.`));
    await this.parar();
    fs.rmSync(this.pastaSessao(), { recursive: true, force: true });
  }

  limparSessao() {
    if (this.client) throw new Error('Pare o canal antes de limpar a sessão.');
    fs.rmSync(this.pastaSessao(), { recursive: true, force: true });
  }
}

module.exports = { nomeDoPerfil, normalizarGrupo, ProvedorWweb, RECUPERAR_MAX_SEG, CAPACIDADES_WWEB: CAPACIDADES, resolverChrome, resolverTelefoneLid };
