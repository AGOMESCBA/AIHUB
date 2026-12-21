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
// Margem antes do ponto de controle: o WhatsApp entrega mensagens represadas com o horário original,
// então uma mais antiga pode chegar depois de uma mais nova. Repetições caem na persistência.
const MARGEM_RECUPERACAO_SEG = 10 * 60;
const RECUPERAR_MAX_GRUPO = 1000; // teto de mensagens pedidas por grupo numa reconexão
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
// detalhe (contratos §10.2): acima_do_limite | download_falhou | tempo_esgotado — a tela diz por que não guardou.
/**
 * Mensagem citada pela recebida (Jaade F07.1). Nunca lança: sem citação ou com falha de leitura → null
 * (quem usa trata como "sem citação" e nunca adivinha o destino).
 * @returns {Promise<{id: string, id_provedor: string|null, de_mim: boolean}|null>}
 */
async function mensagemCitada(msg) {
  if (!msg?.hasQuotedMsg || typeof msg.getQuotedMessage !== 'function') return null;
  try {
    const q = await msg.getQuotedMessage();
    const id = q?.id?.id ? String(q.id.id) : null;
    if (!id) return null;
    return { id, id_provedor: typeof q.id._serialized === 'string' ? q.id._serialized : null, de_mim: q.fromMe === true };
  } catch (_) {
    return null;
  }
}

async function midiaDaMensagem(msg) {
  const voz = msg.type === 'ptt';
  const nomePadrao = { image: 'imagem', sticker: 'figurinha', audio: 'audio', ptt: 'audio', document: 'documento', video: 'video' }[msg.type] || 'arquivo';
  const declarado = Number(msg._data?.size || 0);
  const nomeDeclarado = msg._data?.filename || nomePadrao;
  if (declarado > MAX_MIDIA_BYTES) return { arquivo_falha: { motivo: 'grande', detalhe: 'acima_do_limite', nome: nomeDeclarado, mime: msg._data?.mimetype || null, tamanho: declarado, voz } };
  let esgotou = false;
  try {
    let prazo;
    const m = await Promise.race([msg.downloadMedia(), new Promise((_, rej) => { prazo = setTimeout(() => { esgotou = true; rej(new Error('tempo esgotado')); }, ESPERA_DOWNLOAD_MS); })]).finally(() => clearTimeout(prazo));
    if (!m?.data) return { arquivo_falha: { motivo: 'falhou', detalhe: 'download_falhou', nome: nomeDeclarado, mime: msg._data?.mimetype || null, tamanho: declarado, voz } };
    if (Math.floor(m.data.length * 3 / 4) > MAX_MIDIA_BYTES) return { arquivo_falha: { motivo: 'grande', detalhe: 'acima_do_limite', nome: m.filename || nomePadrao, mime: m.mimetype || null, tamanho: Math.floor(m.data.length * 3 / 4), voz } };
    return { arquivo: { nome: m.filename || nomePadrao, base64: m.data, voz } };
  } catch (_) {
    return { arquivo_falha: { motivo: 'falhou', detalhe: esgotou ? 'tempo_esgotado' : 'download_falhou', nome: nomeDeclarado, mime: msg._data?.mimetype || null, tamanho: declarado, voz } };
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
// Para lacunas no log e nas ocorrências: nunca o número completo (AGENTS.md).
const telefoneMascarado = (ref) => { const d = digitos(ref); return d ? `•••${d.slice(-4)}` : 'sem identificação'; };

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
      // recuperar_desde (supervisor): o ponto, ou a falha de gravação aberta mais antiga (contratos §16).
      const agoraSeg = Math.floor(Date.now() / 1000);
      const desde = Date.parse(this.canal.recuperar_desde || this.canal.recebido_ate || '');
      const corteIndividual = Number.isFinite(desde) ? Math.max(Math.floor(desde / 1000) - MARGEM_RECUPERACAO_SEG, agoraSeg - RECUPERAR_MAX_SEG) : agoraSeg - 30;
      if (Number.isFinite(desde) && desde / 1000 < agoraSeg - RECUPERAR_MAX_SEG) {
        this.emit('lacuna', { escopo: 'canal', motivo: 'janela_excedida', periodo_de: new Date(desde).toISOString(),
          periodo_ate: new Date((agoraSeg - RECUPERAR_MAX_SEG) * 1000).toISOString(),
          detalhe: 'O canal ficou fora mais de 24 h: o que chegou antes das últimas 24 h não é recuperado pelo WhatsApp Web.' });
      }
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
    // Uma de cada vez, na ordem de chegada: uma mídia lenta não deixa uma mensagem mais nova passar à
    // frente (o ponto de controle avançaria por cima da mais antiga ainda não gravada).
    c.on('message', (msg) => { this._filaIndividual = (this._filaIndividual || Promise.resolve()).then(() => this._receber(msg)).catch(err => this.log('error', `Falha ao ler mensagem recebida: ${err.message}`)); });
    c.on('vote_update', (vote) => { this._filaIndividual = (this._filaIndividual || Promise.resolve()).then(() => this._receberVoto(vote)).catch(err => this.log('error', `Falha ao ler voto em enquete: ${err.message}`)); });
    // Própria em conversa individual (celular ou outro aparelho; a da fila do Talk é descartada no supervisor).
    c.on('message_create', (msg) => { if (msg?.fromMe) this._enfileirarSaida(msg, 'evento'); });
    this._ligarObservacaoGrupos(c);
    c.on('message_ack', (msg, ack) => {
      const estado = ack === -1 ? 'falhou' : ACK_ESTADO[ack];
      if (estado) this.emit('status', { id_provedor: msg.id?._serialized, estado, em: new Date().toISOString() });
    });

    c.initialize().catch((err) => this._mudarEstado('erro', `Falha ao iniciar o WhatsApp: ${err.message}`));
  }

  // P2 (contratos §11 e §16): individuais usam as não lidas e, nas conversas com atendimento aberto
  // no Talk, revêem também as já lidas no celular e as respostas feitas por lá. Grupos corporativos
  // revêem a partir do próprio ponto (margem de 10 min), nunca antes da classificação, até
  // RECUPERAR_MAX_GRUPO mensagens. O que o WhatsApp não devolve vira lacuna declarada, nunca promessa.
  async _recuperarNaoLidas() {
    const c = this.client;
    if (!c) return 0;
    const todos = await c.getChats();
    const habilitados = Array.isArray(this.canal.grupos_recuperacao) ? new Map(this.canal.grupos_recuperacao.map(g => [g.grupoRef, g])) : null;
    const abertas = new Set((this.canal.conversas_abertas || []).map(t => `${digitos(t)}@c.us`));
    const serialDe = (ch) => (ch.id && typeof ch.id === 'object' ? ch.id._serialized : ch.id);
    const naoLidas = todos.filter(ch => !ch.isGroup && ch.unreadCount > 0);
    if (naoLidas.length > RECUPERAR_MAX_CONVERSAS) {
      this.emit('lacuna', { escopo: 'canal', motivo: 'limite_conversas', quantidade: naoLidas.length - RECUPERAR_MAX_CONVERSAS,
        detalhe: `${naoLidas.length} conversas com não lidas: só as ${RECUPERAR_MAX_CONVERSAS} primeiras foram recuperadas.` });
    }
    const individuais = naoLidas.slice(0, RECUPERAR_MAX_CONVERSAS);
    for (const ch of todos) if (!ch.isGroup && abertas.has(serialDe(ch)) && !individuais.includes(ch)) individuais.push(ch);
    const chats = [...todos.filter(ch => ch.isGroup && this.observarGrupos && (!habilitados || habilitados.has(serialDe(ch)))), ...individuais];
    let n = 0; let grupos = 0;
    for (const ch of chats) {
      const ref = serialDe(ch);
      const emAtendimento = !ch.isGroup && abertas.has(ref);
      let inicioMs = null;
      if (ch.isGroup) {
        const g = habilitados?.get(ref);
        const desde = Date.parse(g?.desde || '');
        const ponto = Date.parse(g?.ponto || '');
        // Histórico de grupo não depende de não lidas: vale além de 24 h, limitado a RECUPERAR_MAX_GRUPO.
        inicioMs = Math.max(Number.isFinite(desde) ? desde - 1000 : -Infinity, Number.isFinite(ponto) ? ponto - MARGEM_RECUPERACAO_SEG * 1000 : -Infinity);
      }
      let limite = ch.isGroup ? 100 : emAtendimento ? RECUPERAR_MAX_POR_CONVERSA : Math.min(ch.unreadCount, RECUPERAR_MAX_POR_CONVERSA);
      let msgs;
      try {
        msgs = await ch.fetchMessages({ limit: limite });
        if (ch.isGroup) {
          while (msgs.length >= limite && !msgs.some(m => Number(m.timestamp || 0) * 1000 < inicioMs)) {
            if (limite >= RECUPERAR_MAX_GRUPO) {
              this.emit('lacuna', { grupoRef: ref, motivo: 'limite_mensagens', periodo_ate: new Date(Number(msgs[0]?.timestamp || 0) * 1000).toISOString(),
                detalhe: `Mais de ${RECUPERAR_MAX_GRUPO} mensagens no grupo desde o último recebimento: as mais antigas não foram conferidas.` });
              break;
            }
            const anterior = msgs.length;
            limite = Math.min(limite * 2, RECUPERAR_MAX_GRUPO);
            msgs = await ch.fetchMessages({ limit: limite });
            if (msgs.length <= anterior) break;
          }
        } else if (!emAtendimento && ch.unreadCount > RECUPERAR_MAX_POR_CONVERSA) {
          this.emit('lacuna', { escopo: 'individual', motivo: 'limite_por_conversa', quantidade: ch.unreadCount - RECUPERAR_MAX_POR_CONVERSA,
            detalhe: `Conversa ${telefoneMascarado(ref)} com ${ch.unreadCount} não lidas: só as ${RECUPERAR_MAX_POR_CONVERSA} mais recentes foram recuperadas.` });
        }
      } catch (err) {
        this.emit('lacuna', ch.isGroup ? { grupoRef: ref, motivo: 'falha_recuperacao', detalhe: 'O WhatsApp não devolveu o histórico deste grupo na reconexão.' }
          : { escopo: 'individual', motivo: 'falha_recuperacao', detalhe: `O WhatsApp não devolveu o histórico da conversa ${telefoneMascarado(ref)} na reconexão.` });
        this.log('warning', `Recuperação de histórico não concluída: ${err.message}`);
        continue;
      }
      for (const msg of msgs) {
        const ms = Number(msg.timestamp || 0) * 1000;
        if (ch.isGroup) {
          if (ms < inicioMs) continue;
          await this._observarGrupo(msg, 'recuperacao');
          grupos++;
        } else if (ms / 1000 < this._aceitarApos) {
          continue;
        } else if (!msg.fromMe) {
          await this._receber(msg);
          n++;
        } else if (emAtendimento) {
          this._enfileirarSaida(msg, 'recuperacao');
        }
      }
    }
    if (n) this.log('info', `${n} mensagem(ns) recebida(s) enquanto o canal estava fora foram recuperadas.`);
    if (grupos) this.log('info', `${grupos} observação(ões) de grupo após reconexão foram conferidas.`);
    return n + grupos;
  }

  // Mensagem própria numa conversa individual: fila separada da entrada (a espera do envio não segura
  // as recebidas). Grupos têm o próprio caminho (_ligarObservacaoGrupos).
  _enfileirarSaida(msg, via) {
    if (!this.canal?.capturar_saidas) return;
    this._filaSaidas = (this._filaSaidas || Promise.resolve()).then(() => this._saidaPropria(msg, via))
      .catch(err => this.log('error', `Falha ao ler mensagem própria: ${err.message}`));
  }

  async _saidaPropria(msg, via) {
    if (!msg?.fromMe || msg.isStatus || TIPOS_IGNORADOS.has(msg.type)) return;
    const destino = typeof msg.to === 'object' ? msg.to?._serialized : msg.to;
    if (!destino || String(destino).endsWith('@g.us') || String(destino).endsWith('@broadcast')) return;
    if (via !== 'recuperacao' && this._aceitarApos && Number(msg.timestamp || 0) < this._aceitarApos) return;
    const idProvedor = msg.id?._serialized;
    if (!idProvedor) return;
    this._saidasVistas = this._saidasVistas || new Set();
    if (this._saidasVistas.has(idProvedor) || this._enviadasPeloTalk?.has(idProvedor)) return;
    this._saidasVistas.add(idProvedor);
    if (this._saidasVistas.size > 5000) this._saidasVistas.delete(this._saidasVistas.values().next().value);
    let para = String(destino).endsWith('@c.us') ? digitos(destino) : null;
    if (!para && String(destino).endsWith('@lid')) {
      try { para = digitos((await this.client?.getContactLidAndPhone?.([destino]))?.[0]?.pn) || null; } catch (_) { para = null; }
    }
    if (!para) return; // sem telefone não há como ligar a um atendimento
    // Envio da fila do Talk com mídia: não baixa de novo o que acabou de sair (o supervisor descarta).
    const meu = this._enviadasPeloTalk?.has(idProvedor);
    const midia = !meu && msg.hasMedia && TIPO_MENSAGEM[msg.type] && TIPO_MENSAGEM[msg.type] !== 'texto' ? await midiaDaMensagem(msg) : {};
    const descritivo = textoDescritivo(msg);
    this.emit('saida_externa', {
      ...midia,
      id_provedor: idProvedor,
      id_decisao: msg.id?.id ? String(msg.id.id) : null,
      para,
      tipo: descritivo ? 'texto' : (TIPO_MENSAGEM[msg.type] || 'outro'),
      texto: descritivo || (msg.hasMedia && msg.type !== 'document' && msg.type !== 'image' && msg.type !== 'video' ? '' : msg.body || ''),
      em: new Date(Number(msg.timestamp || Date.now() / 1000) * 1000).toISOString(),
      via,
    });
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
    const citada = grupo ? null : await mensagemCitada(msg);
    this.emit('mensagem', {
      ...midia,
      // Jaade F07.1: mensagem citada (resposta a uma mensagem específica). id = ID final (o mesmo nas duas
      // pontas); id_provedor = como o WhatsApp devolveu; de_mim = citou uma mensagem enviada por este número.
      citada,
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

  async _receberVoto(vote) {
    if (!vote || !Array.isArray(vote.selectedOptions) || !vote.selectedOptions.length) return;
    const voter = String(vote.voter || '');
    if (!voter || voter.endsWith('@g.us') || voter.endsWith('@broadcast')) return;
    if (vote.parentMessage && vote.parentMessage.fromMe === false) return;
    let valor = digitos(voter);
    let tipoRemetente = 'telefone';
    if (voter.includes('@lid')) {
      const tel = await resolverTelefoneLid({ from: voter }, this.client);
      if (tel) valor = tel;
      else {
        tipoRemetente = 'lid';
        this.log('warning', `Voto em enquete sem telefone identificável (••••${valor.slice(-4)}).`);
      }
    }
    const opcao = String(vote.selectedOptions[0]?.name || '').trim();
    if (!opcao) return;
    const m = /^(\d+)\s*-/.exec(opcao);
    const texto = m ? m[1] : opcao;
    const parentId = vote.parentMessage?.id?.id || vote.parentMessage?.id?._serialized || 'poll';
    const ts = Number(vote.interractedAtTs || Date.now());
    const idDecisao = `vote_${parentId}_${valor}_${ts}`;
    this.emit('mensagem', {
      citada: null,
      id_provedor: `${idDecisao}@poll`,
      id_decisao: idDecisao,
      de: { tipo: tipoRemetente, valor },
      tipo: 'texto',
      texto,
      nome: null,
      em: new Date(ts).toISOString(),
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

  async listarParticipantesGrupo(grupoRef) {
    if (!this.client || this._estado !== 'conectado') throw new ErroProvedor('temporario', 'canal_desconectado', 'Canal não está conectado.');
    const ref = normalizarGrupo(grupoRef);
    const chat = await this.client.getChatById(ref);
    if (!chat?.isGroup || !Array.isArray(chat.participants)) throw new ErroProvedor('temporario', 'participantes_indisponiveis', 'O WhatsApp não disponibilizou os participantes deste grupo.');
    return chat.participants.map(p => {
      const id = typeof p.id === 'string' ? p.id : p.id?._serialized;
      const match = /^(\d+)@(c\.us|lid)$/.exec(String(id || ''));
      return { identificacao: !match ? 'Identificação indisponível' : match[2] === 'c.us' ? `+${match[1]}` : `Código interno •••${match[1].slice(-4)}`,
        forma: !match ? 'indisponivel' : match[2] === 'c.us' ? 'telefone' : 'codigo_interno', administrador: !!(p.isAdmin || p.isSuperAdmin) };
    });
  }

  async enviar(envelope) {
    validarEnvelope(envelope, CAPACIDADES);
    if (!this.client || this._estado !== 'conectado') throw new ErroProvedor('temporario', 'canal_desconectado', 'Canal não está conectado.');
    const { MessageMedia, Poll } = require(BIBLIOTECA_WWEB);
    let destino;
    if (envelope.destinatario.tipo === 'grupo') destino = normalizarGrupo(envelope.destinatario.valor);
    else {
      const id = await this.client.getNumberId(digitos(envelope.destinatario.valor)).catch(() => null);
      if (!id) throw new ErroProvedor('permanente', 'numero_inexistente', 'Número não encontrado no WhatsApp.');
      destino = id._serialized;
    }
    try {
      const enquete = envelope.tipo === 'texto' && envelope.destinatario.tipo === 'telefone'
        ? extrairEnquete(envelope.texto)
        : null;
      let r;
      if (enquete && typeof Poll === 'function') {
        if (enquete.antes) {
          const rTexto = await this.client.sendMessage(destino, enquete.antes);
          const idTexto = rTexto?.id?._serialized || null;
          if (idTexto) {
            this._enviadasPeloTalk = this._enviadasPeloTalk || new Set();
            this._enviadasPeloTalk.add(idTexto);
          }
          await new Promise(resolve => setTimeout(resolve, 350));
        }
        r = await this.client.sendMessage(destino, new Poll(enquete.pergunta, enquete.opcoes, { allowMultipleAnswers: false }));
      } else {
        const conteudo = envelope.tipo === 'texto'
          ? envelope.texto
          : new MessageMedia(envelope.arquivo.mime, envelope.arquivo.dados.toString('base64'), envelope.arquivo.nome);
        const opcoes = envelope.tipo !== 'texto' && envelope.legenda ? { caption: envelope.legenda } : undefined;
        r = await this.client.sendMessage(destino, conteudo, opcoes);
      }
      const idProvedor = r?.id?._serialized || null;
      if (idProvedor) {
        this._enviadasPeloTalk = this._enviadasPeloTalk || new Set();
        this._enviadasPeloTalk.add(idProvedor);
        if (this._enviadasPeloTalk.size > 2000) this._enviadasPeloTalk.delete(this._enviadasPeloTalk.values().next().value);
      }
      return { id_provedor: idProvedor, aceito_em: new Date().toISOString() };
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

function limparMarkdown(s) {
  return String(s || '').replace(/[*_`]/g, '').trim();
}

function extrairEnquete(texto) {
  const bruto = String(texto || '').trim();
  if (!bruto) return null;
  const linhas = bruto.split(/\r?\n/);
  const opcoes = [];
  let idxInicio = -1;
  for (let i = linhas.length - 1; i >= 0; i--) {
    const l = linhas[i].trim();
    if (!l) {
      if (opcoes.length) break;
      continue;
    }
    const m = /^(\d+)\s*-\s*(.+)$/.exec(l);
    if (m) {
      const rotulo = limparMarkdown(m[2]).replace(/\s*\(responda [^)]+\)\s*$/i, '').trim();
      opcoes.unshift(`${m[1]} - ${rotulo}`.slice(0, 100));
      idxInicio = i;
    } else {
      break;
    }
  }
  if (opcoes.length < 2 || opcoes.length > 12 || idxInicio < 1) return null;
  const antesLinhas = linhas.slice(0, idxInicio).map(l => l.trimEnd());
  while (antesLinhas.length && !antesLinhas[antesLinhas.length - 1].trim()) antesLinhas.pop();
  if (!antesLinhas.length) return null;

  const ultima = limparMarkdown(antesLinhas[antesLinhas.length - 1]);
  const blocoAntes = antesLinhas.join('\n').trim();
  if (antesLinhas.length === 1 && ultima.length <= 240) {
    return { antes: null, pergunta: ultima, opcoes };
  }
  if (blocoAntes.length <= 240 && !/^\s*\*?Confira os dados/i.test(blocoAntes)) {
    return { antes: null, pergunta: limparMarkdown(blocoAntes), opcoes };
  }
  if (/^\s*\*?Confira os dados/i.test(blocoAntes)) {
    return { antes: blocoAntes, pergunta: 'Confirma a abertura do chamado?', opcoes };
  }
  const semUltima = antesLinhas.slice(0, -1).join('\n').trim();
  return {
    antes: semUltima || null,
    pergunta: ultima.slice(0, 240) || 'Escolha uma opção:',
    opcoes,
  };
}

module.exports = { nomeDoPerfil, normalizarGrupo, ProvedorWweb, RECUPERAR_MAX_SEG, MARGEM_RECUPERACAO_SEG, RECUPERAR_MAX_GRUPO, CAPACIDADES_WWEB: CAPACIDADES, resolverChrome, resolverTelefoneLid, extrairEnquete };
