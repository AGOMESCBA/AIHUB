const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const qrcode               = require('qrcode');
const { EventEmitter }     = require('events');
const path                 = require('path');
const fs                   = require('fs');
const { exec }             = require('child_process');

const intentService       = require('../ai/intent-service');
const intentMerger        = require('../ai/intent-merger');
const contextPreCheck     = require('../ai/context-pre-check');
const transcriptionService = require('../ai/transcription-service');
const intentRouter        = require('../erp/core/intent-router');
const responseFormatter   = require('../erp/core/response-formatter');
const { _extrairMes, _extrairAno, detectarDimensaoCategorica } = responseFormatter;
const canonicalWhatsappFormat = require('../erp/core/canonical-whatsapp-format');
const interpretationLog   = require('../ai/interpretation-log');
const interpretationPipeline = require('../ai/interpretation-pipeline');
const channelStore        = require('./channel-store');
const { formatarContatoParaLog } = require('./log-contact');
const messageTemplates    = require('./message-templates');
const talkCompartilhado   = require('./talk-compartilhado');
const dialogResolver      = require('../ai/dialog-resolver');
const conversationService = require('../ai/conversation-service');
const conversationalTurnRouter = require('../ai/conversational-turn-router');
const externalInfoService = require('../ai/external-info-service');
const analyticGlossaryResolver = require('../ai/analytic-glossary-resolver');
const crud                = require('../database/crud');
const { getDB }           = require('../database');
const { alertarOperacionalTelegram } = require('./operational-alerts');
const entitySqlGuard      = require('../erp/totvs_protheus/guards/entity-sql-guard');
const sx2SqlNormalizer    = require('../erp/totvs_protheus/SX/sx2-sql-normalizer');
const semanticDatasetResolver = require('../erp/core/semantic-dataset-resolver');
const financeiroEntityCatalog  = require('../erp/totvs_protheus/financeiro/entity-catalog');
const comprasEntityCatalog     = require('../erp/totvs_protheus/compras/entity-catalog');
const faturamentoEntityCatalog = require('../erp/totvs_protheus/faturamento/entity-catalog');
const comissaoEntityCatalog    = require('../erp/totvs_protheus/comissao/entity-catalog');
const comissaoIAOwnerSpec      = require('../erp/totvs_protheus/comissao/comissao-ia-owner-spec');
const whatsappQueryCache      = require('./whatsapp-query-cache');
const whatsappResponseConfig  = require('./whatsapp-response-config');
const accessSummary          = require('./access-summary');
const attachmentBuilder       = require('./whatsapp-attachment-builder');
const excelBuilder            = require('./whatsapp-excel-builder');
const pdfBuilder               = require('./whatsapp-pdf-builder');

const AUTH_BASE = path.join(__dirname, '..', '..', '..', '..', '.wwebjs_auth');
const TEMP_DIR  = path.join(__dirname, '..', '..', 'temp');
const WHATSAPP_MAX_MESSAGE_CHARS = 3500;
const PIPELINE_TRACE_FILE = path.join(__dirname, '..', '..', '..', '..', 'logs', 'iac-whatsapp-pipeline.log');
const WHATSAPP_INIT_TIMEOUT_MS = Math.max(60000, Number(process.env.IAC_WA_INIT_TIMEOUT_MS || 180000));
const WHATSAPP_POST_CLEANUP_WAIT_MS = Math.max(0, Number(process.env.IAC_WA_POST_CLEANUP_WAIT_MS || 1500));
const WHATSAPP_SILENT_SESSION_RETRY_MS = Math.max(60000, Number(process.env.IAC_WA_SILENT_SESSION_RETRY_MS || 90000));
const WHATSAPP_QR_AUTH_TIMEOUT_MS = Math.max(60000, Number(process.env.IAC_WA_QR_AUTH_TIMEOUT_MS || 300000));
const WHATSAPP_PRESERVE_AUTH_SESSION_ON_TIMEOUT = String(process.env.IAC_WA_PRESERVE_AUTH_SESSION_ON_TIMEOUT ?? '1') !== '0';
const WHATSAPP_TYPING_REFRESH_MS = Math.max(5000, Number(process.env.IAC_WA_TYPING_REFRESH_MS || 20000));
const WHATSAPP_PROGRESS_REFRESH_MS = Math.max(700, Number(process.env.IAC_WA_PROGRESS_REFRESH_MS || 900));
// Reconexao automatica apos "disconnected" com motivo recuperavel (NAVIGATION, CONFLICT, etc).
// LOGOUT nao entra aqui: significa que o vinculo foi revogado no celular e a sessao salva fica invalida.
const WHATSAPP_AUTO_RECONNECT_MAX_TENTATIVAS = Math.max(0, Number(process.env.IAC_WA_AUTO_RECONNECT_MAX_TENTATIVAS ?? 5));
const WHATSAPP_AUTO_RECONNECT_BASE_DELAY_MS = Math.max(1000, Number(process.env.IAC_WA_AUTO_RECONNECT_BASE_DELAY_MS || 5000));
const WHATSAPP_AUTO_RECONNECT_RETRY_MS = Math.max(120000, Number(process.env.IAC_WA_AUTO_RECONNECT_RETRY_MS || 900000));
const NOMES_MODULOS_WHATSAPP = {
  compras:     'Compras',
  financeiro:  'Financeiro',
  faturamento: 'Faturamento',
  comissao:    'Comissao',
};
const NLSQL_CACHE_QUARANTINE_DEFAULT_MINUTES = 30;
const NLSQL_CACHE_FEEDBACK_DEFAULT_MINUTES = 30;

function _textoSqlIncacheavel(valor) {
  const texto = String(valor || '').trim();
  if (!texto) return true;
  if (/^--\s*ERRO\s*:/i.test(texto)) return true;
  return /\bSQL rejeitado por (?:contrato|periodo inconsistente|SX3|cobertura incompleta)\b/i.test(texto);
}

function _resultadoSqlCacheavel({ resultado = {}, statusExecucao = 'desconhecido', sqlFinalExecutado = null, sqlTemplate = null, chaveCache = null } = {}) {
  const erroValidacao = resultado?._sql_validacao_erro || resultado?.sql_validacao_erro || resultado?._sql_auditoria?.sql_validacao_erro || null;
  const subtipo = String(resultado?.subtipo || '').trim();
  const subtipoInvalido = /^(?:contrato_|sql_|periodo_sql_|funcao_data_|filtro_)/i.test(subtipo);
  if (statusExecucao !== 'sucesso') return { ok: false, cacheStatus: 'inapto_status' };
  if (resultado?.tipo !== 'sucesso_ai_sql') return { ok: false, cacheStatus: 'inapto_sem_sql_cacheavel' };
  if (erroValidacao || subtipoInvalido) return { ok: false, cacheStatus: 'inapto_validacao' };
  if (!chaveCache || !sqlFinalExecutado || !sqlTemplate) return { ok: false, cacheStatus: 'inapto_sem_sql_cacheavel' };
  if (_textoSqlIncacheavel(sqlFinalExecutado) || _textoSqlIncacheavel(sqlTemplate)) return { ok: false, cacheStatus: 'inapto_validacao' };
  return { ok: true, cacheStatus: 'pendente' };
}

function _minutosEnv(nome, padrao, { min = 0, max = 24 * 60 } = {}) {
  const bruto = process.env[nome];
  if (bruto === undefined || bruto === null || String(bruto).trim() === '') return padrao;
  const n = Number(String(bruto).replace(',', '.'));
  if (!Number.isFinite(n)) return padrao;
  return Math.max(min, Math.min(max, n));
}

function _janelaCacheMs(nome, padraoMinutos) {
  return Math.round(_minutosEnv(nome, padraoMinutos) * 60 * 1000);
}

function _normalizarTextoEnvioWhatsapp(valor) {
  if (valor === null || valor === undefined) return '';
  if (typeof valor === 'string') return valor;
  try { return JSON.stringify(valor); } catch (_) { return String(valor); }
}

function _quebrarMensagemWhatsapp(valor, limite = WHATSAPP_MAX_MESSAGE_CHARS) {
  const texto = _normalizarTextoEnvioWhatsapp(valor).trim();
  if (!texto) return ['Nao consegui montar a resposta dessa consulta. Tente novamente.'];
  if (texto.length <= limite) return [texto];

  const partes = [];
  let restante = texto;
  while (restante.length > limite) {
    let corte = restante.lastIndexOf('\n\n', limite);
    if (corte < Math.floor(limite * 0.6)) corte = restante.lastIndexOf('\n', limite);
    if (corte < Math.floor(limite * 0.6)) corte = restante.lastIndexOf(' ', limite);
    if (corte < Math.floor(limite * 0.6)) corte = limite;
    partes.push(restante.slice(0, corte).trim());
    restante = restante.slice(corte).trim();
  }
  if (restante) partes.push(restante);
  return partes;
}

function _tracePipelineWhatsapp(evento, dados = {}) {
  try {
    const mem = process.memoryUsage();
    fs.mkdirSync(path.dirname(PIPELINE_TRACE_FILE), { recursive: true });
    fs.appendFileSync(
      PIPELINE_TRACE_FILE,
      JSON.stringify({
        ts: new Date().toISOString(),
        evento,
        rss_mb: Math.round(mem.rss / 1024 / 1024),
        heap_mb: Math.round(mem.heapUsed / 1024 / 1024),
        ...dados,
      }) + '\n',
      'utf8',
    );
  } catch (_) {}
}

const PUPPETEER_ARGS = [
  '--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu',
  '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
  '--disable-default-apps', '--disable-sync', '--mute-audio',
  '--hide-scrollbars', '--metrics-recording-only',
  '--remote-debugging-port=0',  // porta aleatória — evita conflito entre instâncias
  // Estabilidade: não interfere com cache HTTP nem com LevelDB do WhatsApp Web
  '--disable-hang-monitor',
  '--disable-crash-reporter',
  '--disable-in-process-stack-traces',
  '--disable-features=TranslateUI',
  '--renderer-process-limit=1',
];

function _sessionDirFor(clientId) {
  const marker = `session-${String(clientId || '').replace(/['"\\]/g, '')}`;
  return path.join(AUTH_BASE, marker);
}

function _safeAuthClientId(valor) {
  return String(valor || 'iac_ch_default').replace(/[^\w-]/g, '_');
}

function _channelAuthClientId(channel) {
  return _safeAuthClientId(`iac_ch_${channel?.id || 'default'}`);
}

function _legacyEmpresaAuthId(valor) {
  return String(valor || '').match(/^iac_(\d+)$/i);
}

function _sessionExists(clientId) {
  if (!clientId) return false;
  return fs.existsSync(_sessionDirFor(clientId));
}

function _quarantineSession(clientId) {
  if (!clientId || !_sessionExists(clientId)) return null;
  const dir = _sessionDirFor(clientId);
  const destino = `${dir}.quarantine_${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try {
    fs.renameSync(dir, destino);
    return destino;
  } catch (_) {
    return null;
  }
}

function _sessionLooksAuthenticated(clientId) {
  if (!_sessionExists(clientId)) return false;
  const levelDbDir = path.join(
    _sessionDirFor(clientId),
    'Default',
    'IndexedDB',
    'https_web.whatsapp.com_0.indexeddb.leveldb'
  );
  try {
    return fs.readdirSync(levelDbDir).some(name => {
      if (!/\.(?:ldb|log)$/i.test(name)) return false;
      const stat = fs.statSync(path.join(levelDbDir, name));
      return stat.size > 100000;
    });
  } catch (_) {
    return false;
  }
}

function resolveChromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean);
  return candidates.find(p => fs.existsSync(p)) || process.env.CHROME_PATH || null;
}

function _parsearRespostaFilial(texto) {
  const t = String(texto || '').trim();
  if (/^(todas?|all|consolidado|geral)\b/i.test(t)) return 'TODAS';
  const m = t.match(/\b([A-Z0-9]{1,10})\b/i);
  return m ? m[1].toUpperCase() : 'TODAS';
}

function _textoCancelaPendente(texto) {
  const t = String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  return /^(0|cancelar|cancela|nenhuma|nenhum|nova pergunta|nova consulta|novo tema|outro assunto|recomecar|resetar|reset|limpar contexto)$/.test(t);
}

function _textoResetExplicito(texto) {
  const t = String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  return /^(reset|\/reset|resetar|reiniciar|reinicia|recomecar|\/recomecar|limpar|limpar conversa|limpar tudo|limpar contexto|limpar cache|esquecer tudo|esqueca tudo|esquece tudo|nova conversa|novo inicio|comecar|comecar de novo|comecar novamente|parar consulta|pare a consulta|pode parar a consulta|cancelar consulta|cancela consulta|abortar consulta|pare|para|parar|\/pare|\/para|\/parar|stop|\/stop|cancelar|cancela|\/cancelar|abortar|\/abortar)$/.test(t);
}

// Reconhece pedido explicito para ver o SQL/consulta tecnica usada na ultima resposta.
// Frase curta e isolada (igual ao padrao de RESET) — evita falso positivo em perguntas
// de negocio que mencionem "sql" ou "consulta" de outro jeito.
function _textoPedeSqlUsado(texto) {
  const t = String(texto || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
  return /^(mostre? o sql( usado)?|mostrar o sql( usado)?|ver o sql( usado)?|qual( foi)? o sql( usado)?|qual( foi)? a consulta( usada)?|me mostr[ae] o sql|me mostr[ae] a consulta|mostre? a consulta( usada)?|\/sql)$/.test(t);
}

function _textoPareceNovaConsulta(texto) {
  const t = String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  if (!t || /^\d+$/.test(t)) return false;
  return /\b(faturamento|vendas?|compras?|financeiro|comissao|saldo bancario|fluxo de caixa|contas? a pagar|contas? a receber|pedido|fornecedor|cliente|produto|banco|mes|ano)\b/.test(t);
}

function _normalizarBuscaEmpresa(valor) {
  return String(valor || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function _tokensEmpresa(valor) {
  const stop = new Set(['empresa', 'companhia', 'grupo', 'sistemas', 'sistema', 'consultoria', 'ltda', 'me', 'eireli', 'sa', 's', 'a', 'de', 'da', 'do', 'das', 'dos', 'em', 'na', 'no']);
  return _normalizarBuscaEmpresa(valor).split(/\s+/).filter(t => t && !stop.has(t));
}

function _scoreEmpresaTexto(termo, empresa) {
  const termoNorm = _normalizarBuscaEmpresa(termo);
  if (!termoNorm) return 0;
  const nomes = [empresa?.nome, ...(String(empresa?.aliases || '').split(',').map(x => x.trim()))].filter(Boolean);
  let melhor = 0;
  for (const nome of nomes) {
    const nomeNorm = _normalizarBuscaEmpresa(nome);
    if (!nomeNorm) continue;
    if (nomeNorm === termoNorm) melhor = Math.max(melhor, 1);
    if (nomeNorm.includes(termoNorm) || termoNorm.includes(nomeNorm)) melhor = Math.max(melhor, 0.95);
    const termoTokens = _tokensEmpresa(termoNorm);
    const nomeTokens = _tokensEmpresa(nomeNorm);
    if (termoTokens.length && nomeTokens.length) {
      const hits = termoTokens.filter(t => nomeTokens.some(n => n === t || n.includes(t) || t.includes(n))).length;
      melhor = Math.max(melhor, hits / termoTokens.length);
    }
  }
  return melhor;
}

function _aliasesEmpresaParaTexto(empresa) {
  const valores = [
    empresa?.alias,
    empresa?.sigla,
    empresa?.codigo,
    empresa?.nome,
    ...(String(empresa?.aliases || '').split(',').map(x => x.trim())),
  ].filter(Boolean);
  const vistos = new Set();
  return valores.filter(valor => {
    const chave = _normalizarBuscaEmpresa(valor);
    if (!chave || vistos.has(chave)) return false;
    vistos.add(chave);
    return true;
  });
}

function _textoMencionaEmpresaTenant(texto, empresa) {
  const textoNorm = ` ${_normalizarBuscaEmpresa(texto)} `;
  if (!textoNorm.trim()) return null;
  for (const alias of _aliasesEmpresaParaTexto(empresa)) {
    const aliasNorm = _normalizarBuscaEmpresa(alias);
    if (!aliasNorm) continue;
    const padrao = new RegExp(`(^|\\s)${aliasNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`, 'i');
    if (padrao.test(textoNorm) || _scoreEmpresaTexto(aliasNorm, empresa) >= 0.95 && textoNorm.includes(` ${aliasNorm} `)) {
      return alias;
    }
  }
  return null;
}

// Padrões léxicos de refinamento de consulta — usados pelo fallback de continuidade.
// Fora da classe para evitar referência pelo nome da classe (que pode mudar).
const _SINAIS_CONTINUIDADE = [
  /\bordered(ar?|ando|em|e)\b/i,
  /\bdecrescent[ei]\b/i,
  /\bcrescent[ei]\b/i,
  /\bdo\s+maior\s+para\b/i,
  /\bdo\s+menor\s+para\b/i,
  /\binvert(e|er|endo|a)\b/i,
  /\bclassific(ar?|ando)\b/i,
  /\bfilt(rar?|rando)\b/i,
  /\besse\s+result/i,
  /\besses?\s+dados\b/i,
  /\btop\s+\d+\b/i,
  /\bprimeiros?\s+\d+\b/i,
  /\bagora\s+(ordenar?|classific|filtrar?)\b/i,
  /\bmudar\s+(a\s+)?ordem\b/i,
  /\bexibir\s+(s[oe]mente|apenas)\b/i,
  // Refinamentos de agrupamento/detalhamento (ex: "me detalhe por mes", "quebre por cliente")
  /\bdetalh(e|a|ar|es)\b/i,
  /\bpor\s+(m[eê]s|meses|dia|dias|ano|anos|cliente|clientes|produto|produtos|vendedor|vendedores|fornecedor|fornecedores|empresa|filial)\b/i,
  /\bquebre?\b|\bquebra\b/i,
  // Refinamentos de exclusao/negacao (ex: "desconsiderando o banco X", "sem o cliente Y", "tirando Z")
  /\bdesconsiderando\b|\bdesconsidere?\b/i,
  /\bexcluindo\b|\bexclua\b|\bexcluir\b/i,
  /\bremovendo\b|\bremova\b|\bremover\b/i,
  /\btirando\b|\btire?\b/i,
  /\bsem\s+(o|a|os|as)\b/i,
  /\bignorando\b|\bignore?\b/i,
];
function _ehSinalContinuidade(texto) {
  return _SINAIS_CONTINUIDADE.some(p => p.test(String(texto || '')));
}

class IACWhatsAppService extends EventEmitter {
  constructor() {
    super();
    this.client      = null;
    this.status      = 'stopped';
    this.lastQrUrl   = null;
    this._stopping   = false;
    this._empresaId  = null;
    this._channelId  = null;
    this._channelName = null;
    this._authClientId = null;
    this._configuredAuthClientId = null;
    this._logBuffer  = [];
    this._wired      = false;
    this._startingPromise = null;
    this._clearBootTimers = null;
    this._msgCount   = 0;
    this._senderContext = new Map();
    this._senderCancelledAt = new Map();
    this._acceptMessagesAfterTs = 0;
    this._processedMessageIds = new Set();
    this._processedMessageOrder = [];
    this._autoReconnectAttempts = 0;
    this._autoReconnectTimer = null;
    this._autoReconnectGeneration = 0;
    this._autoReconnectAlerted = false;
  }

  getStatus()    { return this.status; }
  getQr()        { return this.lastQrUrl; }
  getEmpresaId() { return this._empresaId; }
  getChannelId() { return this._channelId; }
  getChannelName() { return this._channelName; }
  getMsgCount()  { return this._msgCount; }
  getLogBuffer() { return this._logBuffer; }
  clearBuffer()  { this._logBuffer = []; }

  _contatoParaLog(sender) {
    return formatarContatoParaLog(sender, this._channelId
      ? { channelId: this._channelId }
      : { empresaId: this._empresaId });
  }

  log(message, type = 'info') {
    const entry = { message, type, timestamp: new Date().toLocaleTimeString('pt-BR') };
    this._logBuffer.push(entry);
    if (this._logBuffer.length > 500) this._logBuffer.shift();
    this.emit('iac-log', entry);
  }

  logLocal(message, type = 'info') {
    process.stdout.write(`[${new Date().toISOString()}] [${type.toUpperCase()}] ${message}\n`);
  }

  setStatus(s) {
    this.status = s;
    this.emit('iac-status', { status: s, empresa_id: this._empresaId, channel_id: this._channelId });
  }

  _bootLog(etapa, inicio = this._startTime, extra = '') {
    const seg = inicio ? ((Date.now() - inicio) / 1000).toFixed(1) : '0.0';
    this.log(`[boot] ${etapa} - ${seg}s${extra ? ` | ${extra}` : ''}`, 'info');
  }

  async start(config) {
    if (this._startingPromise) {
      this.log('Inicializacao do canal ja em andamento. Aguarde concluir.', 'warning');
      return this._startingPromise;
    }

    this._startingPromise = this._start(config);
    try {
      return await this._startingPromise;
    } finally {
      this._startingPromise = null;
    }
  }

  async _start(config) {
    const cfg = typeof config === 'object'
      ? config
      : { empresaId: Number(config), channel: channelStore.ensureDefaultForEmpresa(Number(config)) };
    const empresaId = Number(cfg.empresaId || cfg.channel?.empresas?.[0]?.empresa_id || 0);
    const channel = cfg.channel || channelStore.ensureDefaultForEmpresa(empresaId);

    if (!empresaId) return this.log('empresa_id é obrigatório.', 'error');
    if (!channel?.id) return this.log('Canal WhatsApp é obrigatório.', 'error');
    if (this._stopping) return this.log('Aguardando parada anterior...', 'warning');
    if (this.status !== 'stopped') {
      if (this._channelId !== String(channel.id))
        return this.log(`Serviço já em execução para o canal ${this._channelName || this._channelId}.`, 'error');
      return this.log(
        '⚠️ Este canal já está iniciado em outra sessão ou navegador. ' +
        'Apenas uma instância pode estar ativa por vez. ' +
        'Se precisar reiniciar, solicite ao administrador do sistema que pare o serviço primeiro.',
        'warning'
      );
    }

    this._clearBootTimers?.();
    this.lastQrUrl = null;
    this._empresaId = Number(empresaId);
    this._channelId = String(channel.id);
    this._channelName = channel.nome || `Canal ${channel.id}`;
    this._configuredAuthClientId = this._resolveConfiguredAuthClientId(channel, empresaId);
    this._authClientId = this._configuredAuthClientId;
    const hadAuthenticatedSessionAtStart = _sessionLooksAuthenticated(this._authClientId);
    this.setStatus('starting');
    this._startTime = Date.now();
    this.log(`Iniciando IA Command WhatsApp no canal "${this._channelName}"...`, 'info');
    this.log(`Sessao WhatsApp: ${this._authClientId}`, 'info');

    // Mata processos Chrome órfãos da sessão anterior antes de criar um novo cliente.
    // Evita o erro "The browser is already running for <userDataDir>".
    this._bootLog('limpeza de sessao iniciada');
    await this._killChromeForSession(this._authClientId);
    this._bootLog('limpeza de sessao concluida');
    if (WHATSAPP_POST_CLEANUP_WAIT_MS > 0) {
      await new Promise(r => setTimeout(r, WHATSAPP_POST_CLEANUP_WAIT_MS));
    }
    this._bootLog('espera pos-limpeza concluida', this._startTime, `${WHATSAPP_POST_CLEANUP_WAIT_MS}ms`);

    const chromePath = resolveChromePath();
    if (chromePath) this.log(`Chrome: ${chromePath}`, 'info');

    const puppeteerCfg = { headless: true, args: PUPPETEER_ARGS };
    if (chromePath) puppeteerCfg.executablePath = chromePath;

    // Alternativa temporaria para incompatibilidades da versao atual do WhatsApp Web.
    // A versao fixada deve existir no cache local; nunca recuar silenciosamente para a atual.
    const webVersion = (process.env.IAC_WA_WEB_VERSION || '').trim();
    const webVersionOptions = webVersion ? {
      webVersion,
      webVersionCache: { type: 'local', path: path.join(AUTH_BASE, '..', '.wwebjs_cache'), strict: true },
    } : {};
    if (webVersion) this.log(`WhatsApp Web: usando versao fixada ${webVersion} do cache local.`, 'info');

    // Prefixo 'iac_' evita conflito com sessões do IAHub Recrutamento
    this.client = new Client({
      authStrategy: new LocalAuth({ clientId: this._authClientId, dataPath: AUTH_BASE }),
      puppeteer: puppeteerCfg,
      qrMaxRetries: 8, // ~200s de janela (QR renova a cada ~25s)
      ...webVersionOptions,
    });
    this._bootLog('cliente WhatsApp criado');
    const bootClient = this.client;
    const isCurrentClient = () => this.client === bootClient && !this._stopping;

    let receivedBootEvent = false;
    let retryingCleanSession = false;
    let silentSessionTimer = null;
    let firstQrAt = null;
    let qrCount = 0;
    let qrAuthTimer = null;
    let warnedQrFromSavedSession = false;

    const retryWithCleanSession = async (motivo) => {
      if (retryingCleanSession || this.status !== 'starting' || cfg.cleanSessionRetry) return false;
      if (!_sessionExists(this._authClientId)) return false;
      retryingCleanSession = true;
      clearTimers();
      const sessao = this._authClientId;
      const generation = this._autoReconnectGeneration;

      if (WHATSAPP_PRESERVE_AUTH_SESSION_ON_TIMEOUT && _sessionLooksAuthenticated(sessao)) {
        this.log(
          `${motivo}; sessao "${sessao}" parece autenticada, entao foi preservada. ` +
          'Reinicie o servico em alguns instantes antes de solicitar um novo QR.',
          'warning'
        );
        if (this.client) {
          await this.client.destroy().catch(() => {});
          this.client = null;
        }
        await this._killChromeForSession(sessao);
        if (generation !== this._autoReconnectGeneration || this._stopping) return true;
        this.lastQrUrl = null;
        this.setStatus('stopped');
        this._agendarAutoReconnect({ empresaId, channel });
        return true;
      }

      this.log(`${motivo}; colocando sessao "${sessao}" em quarentena e tentando gerar novo QR.`, 'warning');
      if (this.client) {
        await this.client.destroy().catch(() => {});
        this.client = null;
      }
      await this._killChromeForSession(sessao);
      const destino = _quarantineSession(sessao);
      if (destino) this.log(`Sessao em quarentena: ${path.basename(destino)}`, 'warning');
      else this.log(`Nao consegui colocar a sessao "${sessao}" em quarentena; tentando reiniciar mesmo assim.`, 'warning');
      this.lastQrUrl = null;
      this.setStatus('stopped');
      setTimeout(() => {
        this.start({ empresaId, channel, cleanSessionRetry: true }).catch(err => {
          this.log(`Falha ao reiniciar com sessao limpa: ${err.message}`, 'error');
        });
      }, 1000);
      return true;
    };

    const progressTimer = setInterval(() => {
      if (!isCurrentClient() || this.status !== 'starting') { clearInterval(progressTimer); return; }
      this._bootLog('aguardando evento do WhatsApp Web');
    }, 15000);

    if (!cfg.cleanSessionRetry && _sessionExists(this._authClientId)) {
      silentSessionTimer = setTimeout(() => {
        if (!isCurrentClient() || receivedBootEvent || this.status !== 'starting') return;
        if (WHATSAPP_PRESERVE_AUTH_SESSION_ON_TIMEOUT && hadAuthenticatedSessionAtStart) {
          this.log(
            `Sessao salva nao emitiu QR/autenticacao/ready em ${Math.round(WHATSAPP_SILENT_SESSION_RETRY_MS / 1000)}s; ` +
            `sessao "${this._authClientId}" parece autenticada. Mantendo tentativa ativa ate o timeout final.`,
            'warning'
          );
          silentSessionTimer = null;
          return;
        }
        retryWithCleanSession(`Sessao salva nao emitiu QR/autenticacao/ready em ${Math.round(WHATSAPP_SILENT_SESSION_RETRY_MS / 1000)}s`).catch(err => {
          this.log(`Falha no retry de sessao silenciosa: ${err.message}`, 'error');
        });
      }, Math.min(WHATSAPP_SILENT_SESSION_RETRY_MS, WHATSAPP_INIT_TIMEOUT_MS - 1000));
    }

    const initTimeout = setTimeout(async () => {
      if (!isCurrentClient() || this.status !== 'starting') return;
      if (firstQrAt) {
        this.log(`QR exibido; aguardando autenticacao por ate ${Math.round(WHATSAPP_QR_AUTH_TIMEOUT_MS / 1000)}s.`, 'warning');
        return;
      }
      const retried = await retryWithCleanSession(`Sessao "${this._authClientId}" nao autenticou em ${Math.round(WHATSAPP_INIT_TIMEOUT_MS / 1000)}s`);
      if (retried) return;
      clearTimers();
      this.log(`Tempo limite de ${Math.round(WHATSAPP_INIT_TIMEOUT_MS / 1000)}s atingido. Verifique o Chrome e tente novamente.`, 'error');
      this.stop();
    }, WHATSAPP_INIT_TIMEOUT_MS);

    const clearTimers = () => {
      clearInterval(progressTimer);
      clearTimeout(initTimeout);
      if (silentSessionTimer) clearTimeout(silentSessionTimer);
      if (qrAuthTimer) clearTimeout(qrAuthTimer);
      if (this._clearBootTimers === clearTimers) this._clearBootTimers = null;
    };
    this._clearBootTimers = clearTimers;

    this.client.on('qr', async (qr) => {
      if (!isCurrentClient() || this.status !== 'starting') return;
      receivedBootEvent = true;
      if (
        !cfg.cleanSessionRetry &&
        WHATSAPP_PRESERVE_AUTH_SESSION_ON_TIMEOUT &&
        hadAuthenticatedSessionAtStart &&
        !warnedQrFromSavedSession
      ) {
        warnedQrFromSavedSession = true;
        const sessao = this._authClientId;
        // Arquivos locais nao comprovam que o vinculo ainda e valido. Um QR nao
        // deve encerrar o navegador: a sessao pode autenticar enquanto aguardamos.
        this.log(
          `WhatsApp solicitou QR para a sessao salva "${sessao}". ` +
          'Mantendo o cliente ativo e os arquivos da sessao preservados; aguardando autenticacao.',
          'warning'
        );
      }
      if (silentSessionTimer) {
        clearTimeout(silentSessionTimer);
        silentSessionTimer = null;
      }
      qrCount++;
      if (!firstQrAt) {
        firstQrAt = Date.now();
        qrAuthTimer = setTimeout(async () => {
          if (!isCurrentClient() || this.status !== 'starting') return;
          clearTimers();
          this.log(`QR exibido por ${Math.round(WHATSAPP_QR_AUTH_TIMEOUT_MS / 1000)}s sem autenticacao. Encerrando para evitar loop infinito de QR.`, 'error');
          this.log('No celular, remova qualquer aparelho IA Command antigo em Aparelhos conectados e inicie novamente para gerar um QR novo.', 'warning');
          await this.stop();
        }, WHATSAPP_QR_AUTH_TIMEOUT_MS);
      }
      this._bootLog('QR recebido', this._startTime, `tentativa=${qrCount}`);
      this.log('QR Code gerado — escaneie com o WhatsApp.', 'info');
      const qrClient = this.client;
      const qrUrl = await qrcode.toDataURL(qr);
      if (this.client !== qrClient || this.status !== 'starting') return;
      this.lastQrUrl = qrUrl;
      this.emit('iac-qr', this.lastQrUrl);
    });

    this.client.on('loading_screen', (percent, message) => {
      if (!isCurrentClient()) return;
      receivedBootEvent = true;
      const p = percent !== undefined && percent !== null ? `${percent}%` : '?';
      this._bootLog('loading_screen', this._startTime, `${p}${message ? ` - ${message}` : ''}`);
    });

    this.client.on('authenticated', () => {
      if (!isCurrentClient() || this.status !== 'starting') return;
      receivedBootEvent = true;
      if (qrAuthTimer) {
        clearTimeout(qrAuthTimer);
        qrAuthTimer = null;
      }
      this._bootLog('authenticated');
      this.log('WhatsApp autenticado; aguardando estado pronto...', 'info');
    });

    this.client.on('change_state', (state) => {
      if (!isCurrentClient()) return;
      receivedBootEvent = true;
      this._bootLog('change_state', this._startTime, String(state || 'desconhecido'));
    });

    this.client.on('ready', () => {
      if (!isCurrentClient() || this.status !== 'starting') return;
      receivedBootEvent = true;
      clearTimers();
      this.lastQrUrl = null;
      // WhatsApp Web can emit old synced messages after a session reconnects.
      // Accept only fresh messages so dev/prod session swaps do not replay history.
      this._acceptMessagesAfterTs = Math.floor(Date.now() / 1000) - 30;
      this._processedMessageIds.clear();
      this._processedMessageOrder = [];
      this.setStatus('connected');
      this._autoReconnectAttempts = 0;
      this._autoReconnectAlerted = false;
      const seg = ((Date.now() - this._startTime) / 1000).toFixed(1);
      this._bootLog('ready');
      this.log(`Conectado! Número: ${this.client.info.wid.user} — ${seg}s`, 'success');
      try {
        const { getDB } = require('../database');
        getDB().prepare('UPDATE whatsapp_channels SET numero = ?, atualizado_em = ? WHERE id = ?')
          .run(this.client.info.wid.user, new Date().toISOString(), this._channelId);
      } catch (_) {}
    });

    this.client.on('auth_failure', () => {
      if (!isCurrentClient()) return;
      receivedBootEvent = true;
      clearTimers();
      this._bootLog('auth_failure');
      this.setStatus('stopped');
      this.log('Falha de autenticação. Delete a pasta .wwebjs_auth e tente novamente.', 'error');
    });

    this.client.on('disconnected', (reason) => {
      if (!isCurrentClient()) return;
      receivedBootEvent = true;
      clearTimers();
      this._bootLog('disconnected', this._startTime, String(reason || 'desconhecido'));
      this.setStatus('stopped');
      // reason pode ser: NAVIGATION, CONFLICT, UNLAUNCHED, UNPAIRED, LOGOUT, etc.
      const motivo = String(reason || 'desconhecido');
      this.log(`WhatsApp desconectado. Motivo: ${motivo}`, 'warning');

      if (motivo === 'LOGOUT') {
        // LOGOUT = vinculo revogado no celular (removido em "Aparelhos conectados" ou
        // expirado por dias offline). A sessao salva fica invalida; retry automatico
        // so falharia repetidamente. Precisa de novo QR Code escaneado manualmente.
        this.log(
          '🔴 Sessão desconectada por LOGOUT — o vínculo com o celular foi revogado. ' +
          'Reconexão automática não resolve neste caso. Escaneie um novo QR Code o quanto antes para retomar o atendimento.',
          'error'
        );
        alertarOperacionalTelegram(
          `🔴 IAHub — WhatsApp desconectado (LOGOUT)\n` +
          `Canal: ${this._channelName || this._channelId}\n` +
          `O vínculo com o celular foi revogado. Escaneie um novo QR Code no painel para retomar o atendimento.`,
          { channelId: this._channelId }
        );
        return;
      }

      this._agendarAutoReconnect({ empresaId, channel });
    });

    this.client.on('message', (msg) => this._handleMessage(msg).catch(err => {
      this.log(`Erro não capturado em _handleMessage: ${err.message}`, 'error');
    }));

    this._bootLog('initialize chamado');
    this.client.initialize().catch(async (err) => {
      clearTimers();
      if (!isCurrentClient()) return;
      const generation = this._autoReconnectGeneration;
      this._bootLog('initialize erro', this._startTime, err?.message || String(err));
      this.client = null;
      this.setStatus('stopped');
      this.log(`Falha ao inicializar: ${err.message}`, 'error');
      await this._killChromeForSession(this._authClientId);
      if (generation === this._autoReconnectGeneration && this.status === 'stopped') {
        this._agendarAutoReconnect({ empresaId, channel });
      }
    });
  }

  // Tenta retomar a sessao automaticamente apos desconexao por motivo recuperavel
  // (NAVIGATION, CONFLICT, UNLAUNCHED, etc). Nao mexe na sessao salva; se ela ainda
  // for valida, o WhatsApp Web reconecta sem exigir novo QR. Backoff exponencial e
  // apos as tentativas iniciais, mantem intervalos longos e alerta uma vez.
  _agendarAutoReconnect({ empresaId, channel }) {
    if (this._stopping) return;
    if (this._autoReconnectTimer) return;
    if (WHATSAPP_AUTO_RECONNECT_MAX_TENTATIVAS === 0) return;
    const esgotou = this._autoReconnectAttempts >= WHATSAPP_AUTO_RECONNECT_MAX_TENTATIVAS;
    if (esgotou && !this._autoReconnectAlerted) {
      this._autoReconnectAlerted = true;
      this.log(
        `🔴 ${WHATSAPP_AUTO_RECONNECT_MAX_TENTATIVAS} tentativas de reconexão falharam. ` +
        'Novas tentativas continuarão em intervalos maiores; verifique o painel.',
        'error'
      );
      alertarOperacionalTelegram(
        `🔴 IAHub — WhatsApp fora do ar\n` +
        `Canal: ${this._channelName || this._channelId}\n` +
        `Reconexão automática falhou ${WHATSAPP_AUTO_RECONNECT_MAX_TENTATIVAS} vezes. Novas tentativas continuarão; verifique o painel.`,
        { channelId: this._channelId }
      );
    }

    if (!esgotou) this._autoReconnectAttempts++;
    const tentativa = this._autoReconnectAttempts;
    const delay = esgotou ? WHATSAPP_AUTO_RECONNECT_RETRY_MS : Math.min(WHATSAPP_AUTO_RECONNECT_BASE_DELAY_MS * Math.pow(2, tentativa - 1), 120000);
    this.log(`Tentando reconexão automática ${esgotou ? '(intervalo prolongado)' : `(${tentativa}/${WHATSAPP_AUTO_RECONNECT_MAX_TENTATIVAS})`} em ${Math.round(delay / 1000)}s...`, 'warning');

    this._autoReconnectTimer = setTimeout(() => {
      this._autoReconnectTimer = null;
      if (this._stopping || this.status !== 'stopped') return;
      this.start({ empresaId, channel }).catch(err => {
        this.log(`Falha na reconexão automática: ${err.message}`, 'error');
        if (!this._stopping && this.status === 'stopped') this._agendarAutoReconnect({ empresaId, channel });
      });
    }, delay);
  }

  _cancelarAutoReconnect() {
    this._autoReconnectAttempts = 0;
    this._autoReconnectGeneration++;
    this._autoReconnectAlerted = false;
    if (this._autoReconnectTimer) {
      clearTimeout(this._autoReconnectTimer);
      this._autoReconnectTimer = null;
    }
  }

  // Mata processos Chrome e limpa arquivos de lock do userDataDir desta sessão (Windows).
  async _killChromeForSession(clientId) {
    const marker = `session-${String(clientId || '').replace(/['"\\]/g, '')}`;

    // 1. Mata processos Chrome via EncodedCommand (evita escaping no cmd.exe)
    await new Promise((resolve) => {
      const ps = `$cs = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'chrome.exe' -and $_.CommandLine -like '*${marker}*' }; if ($cs) { $cs | ForEach-Object { & taskkill /PID $_.ProcessId /F /T } }`;
      const encoded = Buffer.from(ps, 'utf16le').toString('base64');
      exec(`powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`, () => resolve());
    });

    // 2. Remove arquivos de lock que Chrome pode ter deixado no userDataDir
    const sessionDir = path.join(AUTH_BASE, marker);
    const lockFiles = [
      path.join(sessionDir, 'SingletonLock'),
      path.join(sessionDir, 'SingletonCookie'),
      path.join(sessionDir, 'SingletonSocket'),
      path.join(sessionDir, 'DevToolsActivePort'),
      path.join(sessionDir, 'Default', 'LOCK'),
    ];
    for (const f of lockFiles) {
      try { fs.unlinkSync(f); this.log(`Lock removido: ${path.basename(f)}`, 'info'); } catch (_) {}
    }
  }

  _warnLegacySessions(channel, empresaId) {
    const configured = channel?.auth_client_id || `iac_ch_${channel?.id}`;

    const empresas = Array.isArray(channel?.empresas) ? channel.empresas : [];
    const candidates = [
      empresaId,
      ...empresas.map(empresa => empresa?.empresa_id),
    ]
      .map(Number)
      .filter(Number.isInteger)
      .filter((id, index, list) => id > 0 && list.indexOf(id) === index)
      .map(id => `iac_${id}`);

    const legacy = candidates.find(_sessionLooksAuthenticated);
    if (!legacy || legacy === configured) return;

    this.log(
      `Sessao legada "${legacy}" encontrada, mas o canal usara a sessao oficial "${configured}".`,
      'warning'
    );
  }

  _resolveConfiguredAuthClientId(channel, empresaId) {
    const configured = _safeAuthClientId(channel?.auth_client_id || _channelAuthClientId(channel));

    if (!configured && empresaId) return _safeAuthClientId(`iac_${empresaId}`);
    return configured;
  }

  async stop() {
    if (this._stopping) return;
    this._cancelarAutoReconnect();
    this._stopping = true;
    this._clearBootTimers?.();
    const clientId = this._authClientId;
    if (this.client) {
      await this.client.destroy().catch(() => {});
      this.client = null;
    }
    await new Promise(r => setTimeout(r, 1000));
    if (clientId) await this._killChromeForSession(clientId);
    this.lastQrUrl = null;
    this._stopping = false;
    this.setStatus('stopped');
    this.log('Serviço parado.', 'info');
  }

  async disconnectSession(authClientId = null) {
    const clientId = authClientId || this._authClientId;
    if (!clientId) throw new Error('Identificador da sessão WhatsApp não informado.');

    this._cancelarAutoReconnect();
    this._stopping = true;
    this._clearBootTimers?.();
    if (this.client) {
      await this.client.logout().catch(() => {});
      await this.client.destroy().catch(() => {});
      this.client = null;
    }

    await new Promise(r => setTimeout(r, 1000));
    await this._killChromeForSession(clientId);

    this.lastQrUrl = null;
    this._senderContext.clear();
    await fs.promises.rm(path.join(AUTH_BASE, `session-${clientId}`), { recursive: true, force: true }).catch(() => {});
    this._stopping = false;
    this.setStatus('stopped');
    this.log('Sessão WhatsApp desconectada. Inicie novamente para ler outro QR Code.', 'warning');
  }

  async sendMessage(numero, texto) {
    if (!this.client || this.status !== 'connected')
      throw new Error('WhatsApp não está conectado.');
    const id = await this.client.getNumberId(numero.replace(/\D/g, ''));
    if (!id) throw new Error(`Número ${numero} não encontrado no WhatsApp.`);
    await this.client.sendMessage(id._serialized, texto);
  }

  async sendMediaMessage(numero, { data, mimetype, filename, caption = '' }) {
    if (!this.client || this.status !== 'connected')
      throw new Error('WhatsApp não está conectado.');
    const digits = String(numero || '').replace(/\D/g, '');
    const id = await this.client.getNumberId(digits);
    if (!id) throw new Error(`Número ${numero} não encontrado no WhatsApp.`);
    if (!data || !mimetype || !filename) throw new Error('Arquivo inválido para envio.');
    const media = new MessageMedia(mimetype, data, filename);
    await this.client.sendMessage(id._serialized, media, caption ? { caption } : undefined);
  }

  async _sendChatMessageSafe(chat, texto) {
    const partes = _quebrarMensagemWhatsapp(texto);
    for (let i = 0; i < partes.length; i++) {
      const prefixo = partes.length > 1 ? `(${i + 1}/${partes.length})\n` : '';
      await chat.sendMessage(prefixo + partes[i]);
    }
    return partes.length;
  }

  async _resolveReplyChat(chatIds = []) {
    if (!this.client || typeof this.client.getChatById !== 'function') return null;
    const ids = [...new Set((chatIds || []).filter(Boolean).map(v => String(v)))];
    for (const id of ids) {
      try {
        const chat = await this.client.getChatById(id);
        if (chat && typeof chat.sendMessage === 'function') return chat;
      } catch (_) {}
    }
    return null;
  }

  async _sendReplyMessageSafe(chat, sender, texto) {
    const partes = _quebrarMensagemWhatsapp(texto);
    let directRouteLogged = false;
    for (let i = 0; i < partes.length; i++) {
      const prefixo = partes.length > 1 ? `(${i + 1}/${partes.length})\n` : '';
      const parte = prefixo + partes[i];
      try {
        if (!chat || typeof chat.sendMessage !== 'function') {
          throw new Error('Chat nao disponivel');
        }
        await chat.sendMessage(parte);
      } catch (chatErr) {
        if (!this.client) {
          this.log(`Cliente WhatsApp nulo — mensagem nao entregue para ${sender}`, 'error');
          continue;
        }
        try {
          await this.client.sendMessage(sender, parte);
          if (!directRouteLogged) {
            this.log(`Chat indisponível; resposta enviada por rota direta para ${sender}.`, 'warning');
            directRouteLogged = true;
          }
        } catch (directErr) {
          this.log(`Envio direto tambem falhou para ${sender}: ${directErr.message}`, 'error');
        }
      }
    }
    return partes.length;
  }

  async _sendSingleReplyMessageSafe(chat, sender, texto) {
    try {
      if (!chat || typeof chat.sendMessage !== 'function') {
        throw new Error('Chat nao disponivel');
      }
      return await chat.sendMessage(texto);
    } catch (chatErr) {
      if (!this.client) {
        this.log(`Cliente WhatsApp nulo — mensagem nao entregue para ${sender}`, 'error');
        return null;
      }
      try {
        this.log(`Chat indisponível; mensagem enviada por rota direta para ${sender}.`, 'warning');
        return await this.client.sendMessage(sender, texto);
      } catch (directErr) {
        this.log(`Envio direto tambem falhou para ${sender}: ${directErr.message}`, 'error');
        return null;
      }
    }
  }

  _startProgressMessageAnimation(progressMessage, { baseText = '*IA Command* está processando' } = {}) {
    if (!progressMessage || typeof progressMessage.edit !== 'function') {
      return { canEdit: false, stop: async () => {} };
    }

    let stopped = false;
    let frame = -1;
    let inFlight = Promise.resolve();
    const frames = ['●○○', '○●○', '○○●'];
    const render = () => `${frames[frame]} ${baseText}`;
    const tick = async () => {
      if (stopped) return;
      frame = (frame + 1) % frames.length;
      try {
        inFlight = progressMessage.edit(render());
        await inFlight;
      } catch (err) {
        stopped = true;
        clearInterval(intervalId);
        this.log(`Falha ao animar mensagem de processamento: ${err.message}`, 'warning');
      }
    };
    const intervalId = setInterval(tick, WHATSAPP_PROGRESS_REFRESH_MS);
    setTimeout(tick, 250);

    return {
      canEdit: true,
      stop: async () => {
        stopped = true;
        clearInterval(intervalId);
        try { await inFlight; } catch (_) {}
      },
    };
  }

  async _sendReplyReplacingProgressSafe(chat, sender, progressMessage, texto) {
    const partes = _quebrarMensagemWhatsapp(texto);
    if (progressMessage && typeof progressMessage.edit === 'function') {
      try {
        const primeira = partes.length > 1 ? `(1/${partes.length})\n${partes[0]}` : partes[0];
        await progressMessage.edit(primeira);
        for (let i = 1; i < partes.length; i++) {
          await this._sendSingleReplyMessageSafe(chat, sender, `(${i + 1}/${partes.length})\n${partes[i]}`);
        }
        return partes.length;
      } catch (err) {
        this.log(`Falha ao substituir mensagem de processamento pela resposta: ${err.message}`, 'warning');
      }
    }
    return this._sendReplyMessageSafe(chat, sender, texto);
  }

  async _finalizeProgressMessage(progressMessage, texto) {
    if (!progressMessage || typeof progressMessage.edit !== 'function') return false;
    try {
      await progressMessage.edit(texto);
      return true;
    } catch (err) {
      this.log(`Falha ao finalizar mensagem de processamento: ${err.message}`, 'warning');
      return false;
    }
  }

  async _startTypingIndicator(chat, sender, { contexto = 'resposta' } = {}) {
    let replyChat = chat;
    if (!replyChat || typeof replyChat.sendStateTyping !== 'function') {
      replyChat = await this._resolveReplyChat([sender]).catch(() => null);
    }
    if (!replyChat || typeof replyChat.sendStateTyping !== 'function') {
      return { stop: async () => {} };
    }

    let stopped = false;
    let running = false;
    const pulse = async () => {
      if (stopped || running) return;
      running = true;
      try {
        if (this.client && typeof this.client.sendPresenceAvailable === 'function') {
          await this.client.sendPresenceAvailable().catch(() => {});
        }
        await replyChat.sendStateTyping();
      } catch (err) {
        this.log(`Falha ao atualizar indicador de digitacao (${contexto}) para ${sender}: ${err.message}`, 'warning');
      } finally {
        running = false;
      }
    };

    await pulse();
    const intervalId = setInterval(pulse, WHATSAPP_TYPING_REFRESH_MS);
    return {
      stop: async () => {
        stopped = true;
        clearInterval(intervalId);
        if (typeof replyChat.clearState === 'function') {
          try { await replyChat.clearState(); } catch (_) {}
        }
      },
    };
  }

  _normalizarNumeroWa(valor) {
    return String(valor || '').split('@')[0].replace(/\D/g, '');
  }

  _isSenderAuthorized(sender) {
    const numero = this._normalizarNumeroWa(sender);
    if (!numero) return false;

    try {
      if (this._channelId) {
        return channelStore
          .listarEmpresasDoCanal(this._channelId)
          .some(e => channelStore.senderAutorizadoEmpresa(e.empresa_id, sender));
      }

      const { getDB } = require('../database');
      const db = getDB();
      const total = db.prepare(
        'SELECT COUNT(*) AS total FROM whatsapp_allowed_numbers WHERE empresa_id = ? AND ativo = 1'
      ).get(this._empresaId)?.total || 0;

      if (!total) return false;

      // Telefone só casa com numero; @lid só com wa_lid (channel-store.condicaoIdentidade).
      const identidade = channelStore.condicaoIdentidade(sender);
      if (!identidade.valida) return false;
      const row = db.prepare(`
        SELECT id FROM whatsapp_allowed_numbers
        WHERE empresa_id = ? AND ativo = 1
          AND ${identidade.sql}
        LIMIT 1
      `).get(this._empresaId, ...identidade.params);
      return !!row;
    } catch (err) {
      this.log(`Falha ao validar numero autorizado: ${err.message}`, 'warning');
      return false;
    }
  }

  _sessionKey(sender) {
    return this._normalizarNumeroWa(sender);
  }

  _getSenderContext(sender) {
    const key = this._sessionKey(sender);
    const ctx = this._senderContext.get(key);
    if (!ctx) return null;
    if (ctx.expiresAt && ctx.expiresAt < Date.now()) {
      this._senderContext.delete(key);
      return null;
    }
    return ctx;
  }

  _setSenderContext(sender, patch) {
    const key = this._sessionKey(sender);
    this._senderContext.set(key, {
      ...(this._senderContext.get(key) || {}),
      ...patch,
      expiresAt: Date.now() + 30 * 60 * 1000,
    });
  }

  _clearLastIntent(sender) {
    const ctx = this._getSenderContext(sender);
    if (!ctx) return;
    delete ctx.lastIntent;
    delete ctx.lastIntentTs;
    delete ctx.lastIntentSeq;
    delete ctx.lastIntentEmpresaId;
    delete ctx.lastIntentChannelId;
    delete ctx.lastIntentsByScope;
    // Limpa buffers de histórico de todos os escopos
    for (const key of Object.keys(ctx)) {
      if (key.startsWith('_history_')) delete ctx[key];
    }
    this._setSenderContext(sender, ctx);
  }

  // Limpa apenas os campos de lastIntent sem apagar o histórico de consultas.
  // Usado na transição __all__ → empresa específica: o usuário refinando o escopo
  // não deve perder o histórico para o IA-OWNER herdar período e contexto.
  _clearLastIntentSemHistorico(sender) {
    const ctx = this._getSenderContext(sender);
    if (!ctx) return;
    delete ctx.lastIntent;
    delete ctx.lastIntentTs;
    delete ctx.lastIntentSeq;
    delete ctx.lastIntentEmpresaId;
    delete ctx.lastIntentChannelId;
    delete ctx.lastIntentsByScope;
    this._setSenderContext(sender, ctx);
  }

  _intentPermiteFallbackContexto(intent = {}) {
    const nome = String(intent.intencao || '').toLowerCase();
    const acao = String(intent.acao || '').toLowerCase();
    // Fluxos text-to-SQL dinamicos podem continuar contexto em mensagens curtas
    // de refinamento; o merger valida troca de dominio/entidade antes da execucao.
    if (acao === 'ai_text_to_sql') return false;
    return true;
  }

  _isPedidoContinuacaoAnalitica(texto) {
    const normalizado = String(texto || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
    if (!normalizado) return false;

    const temAgrupamento = /\bpor\s+(dia|dias|mes|meses|ano|anos|cliente|clientes|produto|produtos|vendedor|vendedores|fornecedor|fornecedores|documento|documentos|titulo|titulos|duplicata|duplicatas|empresa|empresas|filial|filiais|loja|lojas|unidade|unidades)\b/.test(normalizado)
      || /\b(dia|mes|ano)\s+a\s+\1\b/.test(normalizado);
    const temAcaoContinuacao = /^(?:me\s+|por\s+favor[\s,]+)?(detalhe|detalha|detalhar|detalhes|quebra|quebre|abrir|abra|mostra|mostre|liste|listar)/.test(normalizado)
      || /^(e\s+|agora\s+|tambem\s+|so\s+|somente\s+|apenas\s+)/.test(normalizado);
    const curtoSomenteAgrupamento = /^por\s+(dia|dias|mes|meses|ano|anos|cliente|clientes|produto|produtos|vendedor|vendedores|fornecedor|fornecedores|documento|documentos|titulo|titulos|duplicata|duplicatas|empresa|empresas|filial|filiais|loja|lojas|unidade|unidades)\b/.test(normalizado);
    const temComparativo = /\b(crescimento|cresceu|cresceram|comparativo|comparar|compare|comparacao|evolucao|variacao|aumento|queda)\b/.test(normalizado)
      && /\b(faturamento|vendas?|receita|mes|meses|ano|anos|periodo)\b/.test(normalizado);

    return temComparativo || (temAgrupamento && (temAcaoContinuacao || curtoSomenteAgrupamento));
  }

  _devePreservarContextoAnalitico(ctx, texto) {
    if (!ctx?.lastIntent) return false;
    if (String(ctx.lastIntentChannelId || '') !== String(this._channelId || '')) return false;
    if (!this._intentPermiteFallbackContexto(ctx.lastIntent)) return false;
    // Intents _dinamico podem ser continuados — o safety valve contra cruzamento de
    // dominio fica no merger (confianca >= 0.85 com intencao diferente -> reset).
    return this._isPedidoContinuacaoAnalitica(texto);
  }

  _getScopedLastIntent(sender, empresaId, opts = {}) {
    const ctx = this._getSenderContext(sender);
    const intent = ctx?.lastIntent || null;
    if (!intent && !ctx?.lastIntentsByScope) return { intent: null, ts: 0 };

    const sameEmpresa = String(ctx.lastIntentEmpresaId || '') === String(empresaId);
    const sameChannel = String(ctx.lastIntentChannelId || '') === String(this._channelId || '');
    if (intent && sameEmpresa && sameChannel) return { intent, ts: ctx.lastIntentTs || 0 };

    if (!opts.allowCompatibleFallback || !this._isPedidoContinuacaoAnalitica(opts.texto)) {
      return { intent: null, ts: 0 };
    }

    const scopesMesmoCanal = Object.values(ctx.lastIntentsByScope || {})
      .filter(entry => entry?.intent && String(entry.channelId || '') === String(this._channelId || ''))
      .sort((a, b) => (b.seq || 0) - (a.seq || 0) || (b.ts || 0) - (a.ts || 0));

    // Para mensagens de continuacao, intents _dinamico sao candidatos validos.
    // O merger tem o safety valve: intencao diferente com confianca >= 0.85 reseta o contexto.
    const ehContinuacao = this._isPedidoContinuacaoAnalitica(opts.texto);
    if (scopesMesmoCanal[0] && !this._intentPermiteFallbackContexto(scopesMesmoCanal[0].intent)) {
      return { intent: null, ts: 0 };
    }

    const target = String(empresaId);
    const scopes = scopesMesmoCanal
      .filter(entry => this._intentPermiteFallbackContexto(entry.intent))
      .sort((a, b) => {
        if (target === '__all__') {
          return (b.seq || 0) - (a.seq || 0) || (b.ts || 0) - (a.ts || 0);
        }
        const scopeA = String(a.empresaId || '');
        const scopeB = String(b.empresaId || '');
        const scoreA = scopeA === '__all__' ? 2 : scopeA === target ? 1 : 0;
        const scoreB = scopeB === '__all__' ? 2 : scopeB === target ? 1 : 0;
        return scoreB - scoreA || (b.seq || 0) - (a.seq || 0) || (b.ts || 0) - (a.ts || 0);
      });

    const candidato = scopes.find(entry => {
      const scope = String(entry.empresaId || '');
      return scope === '__all__' || target === '__all__' || scope === target;
    });

    if (!candidato) return { intent: null, ts: 0 };
    return { intent: candidato.intent, ts: candidato.ts || 0, fallbackEscopo: true, empresaIdOrigem: candidato.empresaId };
  }

  _saveLastIntent(sender, intent, empresaId) {
    const ctx = this._getSenderContext(sender) || {};
    const scope = String(empresaId);
    const seq = (ctx.lastIntentSeq || 0) + 1;
    const ts = Date.now();

    // Rolling buffer: tamanho lido da config; fallback 5 para não guardar menos do que necessário
    const HISTORY_MAX = this._historicoTurnosConfig(empresaId);
    const historyKey = `_history_${scope}`;
    const historicoEscopo = Array.isArray(ctx[historyKey]) ? ctx[historyKey] : [];
    const clonarPeriodoContexto = periodo => {
      if (!periodo) return null;
      const out = {
        ...periodo,
        tipo: periodo.tipo,
        dataInicio: periodo.dataInicio || periodo.data_inicio || null,
        dataFim: periodo.dataFim || periodo.data_fim || null,
      };
      if (Array.isArray(periodo.periodos_comparativos)) {
        out.periodos_comparativos = periodo.periodos_comparativos.map(p => ({ ...p }));
      }
      if (Array.isArray(periodo.meses)) out.meses = [...periodo.meses];
      if (Array.isArray(periodo.anos)) out.anos = [...periodo.anos];
      return out;
    };

    const novaEntrada = {
      ts,
      seq,
      mensagem: intent._mensagemOriginal || '',
      intencao: intent.intencao || 'desconhecido',
      modulo: intent._moduloDinamico || intent._orquestradorContrato?.modulo || null,
      periodo: clonarPeriodoContexto(intent._periodoCanonicoResolvido || intent.periodo),
      filtros: intent.filtros || {},
      agrupamento: Array.isArray(intent.group_by) && intent.group_by.length ? intent.group_by : (intent.agrupar_por ? [intent.agrupar_por] : []),
      operacao: intent._orquestradorContrato?.operacao || null,
      carteira: intent._orquestradorContrato?.carteira || null,
      estado: intent._orquestradorContrato?.estado || null,
      fluxoTipo: intent._orquestradorContrato?.fluxoTipo || null,
      contrato_orquestrador: intent._orquestradorContrato || null,
      herdou_contexto: !!intent._orquestradorContrato?.herdou_contexto,
      contexto_usado: intent._orquestradorContrato?.contexto_usado || null,
      ordenar_por: intent.ordenar_por || null,
      limite: intent.limite || null,
      entidades_resolvidas: Array.isArray(intent._entidadesResolvidas) ? intent._entidadesResolvidas : [],
      entidades_resolvidas_por_empresa: intent._entidadesResolvidasPorEmpresa || null,
    };
    const historicoAtualizado = [...historicoEscopo, novaEntrada].slice(-HISTORY_MAX);

    const lastIntentsByScope = {
      ...(ctx.lastIntentsByScope || {}),
      [scope]: {
        intent,
        ts,
        seq,
        empresaId: scope,
        channelId: this._channelId || null,
      },
    };
    this._setSenderContext(sender, {
      lastIntent: intent,
      lastIntentTs: ts,
      lastIntentSeq: seq,
      lastIntentEmpresaId: empresaId,
      lastIntentChannelId: this._channelId || null,
      lastIntentsByScope,
      [historyKey]: historicoAtualizado,
    });
  }

  _intentComContextoDoResultado(intent, resultado, empresaId = null) {
    const enriquecido = { ...(intent || {}) };
    if (Array.isArray(resultado?._entidadesResolvidas) && resultado._entidadesResolvidas.length) {
      enriquecido._entidadesResolvidas = resultado._entidadesResolvidas;
      if (empresaId != null) {
        enriquecido._entidadesResolvidasPorEmpresa = {
          ...(enriquecido._entidadesResolvidasPorEmpresa || {}),
          [String(empresaId)]: resultado._entidadesResolvidas,
        };
      }
    }
    if (resultado?._contextoIAAnterior) {
      enriquecido._contextoIAAnterior = resultado._contextoIAAnterior;
    }
    if (resultado?._periodoCanonicoResolvido) {
      enriquecido._periodoCanonicoResolvido = resultado._periodoCanonicoResolvido;
      enriquecido.periodo = {
        ...(enriquecido.periodo || {}),
        ...resultado._periodoCanonicoResolvido,
      };
    }
    // Propaga o SQL canônico para o próximo turno poder herdar a estrutura exata
    // (evita que a IA-OWNER regenere do zero ao receber pedidos de reordenamento/refinamento)
    if (resultado?._sql_canonico_original) {
      enriquecido._sqlCanonicoOriginal = resultado._sql_canonico_original;
    } else if (resultado?._sql_canonico) {
      enriquecido._sqlCanonicoOriginal = resultado._sql_canonico;
    }
    return enriquecido;
  }

  _historicoTurnosConfig(empresaId) {
    try {
      const { getDB } = require('../database');
      const row = getDB().prepare('SELECT historico_turnos FROM ai_config WHERE empresa_id = ? LIMIT 1').get(empresaId);
      const val = parseInt(row?.historico_turnos, 10);
      if (!isNaN(val) && val >= 1 && val <= 10) return val;
    } catch (_) {}
    return 5;
  }

  _buildHistoricoResumido(sender, empresaId, n = 5) {
    const ctx = this._getSenderContext(sender);
    if (!ctx) return [];
    const scope = String(empresaId);
    const historyKey = `_history_${scope}`;
    let historico = Array.isArray(ctx[historyKey]) ? ctx[historyKey] : [];
    // Fallback: se histórico da empresa está vazio, tenta o escopo __all__ (para queries cross-pipeline)
    if (!historico.length && scope !== '__all__') {
      const allHistory = ctx['_history___all__'];
      if (Array.isArray(allHistory) && allHistory.length) historico = allHistory;
    }
    return historico.slice(-n).map((entry, idx) => ({
      turno: idx + 1,
      pergunta: entry.mensagem,
      funcao: entry.intencao,
      modulo: entry.modulo || null,
      periodo: entry.periodo,
      filtros: Object.keys(entry.filtros || {}).length ? entry.filtros : null,
      agrupamento: entry.agrupamento.length ? entry.agrupamento : null,
      operacao: entry.operacao || entry.contrato_orquestrador?.operacao || null,
      carteira: entry.carteira || entry.contrato_orquestrador?.carteira || null,
      estado: entry.estado || entry.contrato_orquestrador?.estado || null,
      fluxoTipo: entry.fluxoTipo || entry.contrato_orquestrador?.fluxoTipo || null,
      contrato_orquestrador: (() => {
        const co = entry.contrato_orquestrador;
        if (!co) return null;
        const { periodo: _p, justificativa: _j, contexto_usado: _cu, ...coLimpo } = co;
        return coLimpo;
      })(),
      herdou_contexto: !!entry.herdou_contexto,
      contexto_usado: entry.contexto_usado || null,
      ordenar_por: entry.ordenar_por || null,
      limite: entry.limite || null,
      entidades_resolvidas: Array.isArray(entry.entidades_resolvidas) && entry.entidades_resolvidas.length ? entry.entidades_resolvidas : null,
      entidades_resolvidas_por_empresa: entry.entidades_resolvidas_por_empresa || null,
    }));
  }

  // Recupera entidades já resolvidas em turnos anteriores do histórico que correspondem
  // aos filtros do intent atual. Evita re-desambiguação quando o orchestrador herda filtros
  // de turnos antigos mas o lastIntent mais recente não tinha entidades resolvidas.
  _recuperarEntidadesDoHistorico(filtros, historico) {
    if (!Array.isArray(historico) || !historico.length) return [];
    const filtrosEntries = Object.entries(filtros || {}).filter(([, v]) => v);
    if (!filtrosEntries.length) return [];
    for (let i = historico.length - 1; i >= 0; i--) {
      const turno = historico[i];
      if (!Array.isArray(turno.entidades_resolvidas) || !turno.entidades_resolvidas.length) continue;
      const filtrosTurno = turno.filtros || {};
      const todosCorrespondem = filtrosEntries.every(([k, v]) => {
        const vTurno = filtrosTurno[k];
        if (!vTurno) return false;
        return String(v).toLowerCase() === String(vTurno).toLowerCase();
      });
      if (todosCorrespondem) return turno.entidades_resolvidas;
    }
    return [];
  }

  _isPedidoPorEmpresa(texto) {
    const normalizado = String(texto || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    return /\bpor\s+empresas?\b/.test(normalizado);
  }

  _normalizarGroupByIntent(intent = {}) {
    const raw = Array.isArray(intent.group_by) && intent.group_by.length
      ? intent.group_by
      : Array.isArray(intent.agrupar_por_composto) && intent.agrupar_por_composto.length
        ? intent.agrupar_por_composto
        : intent.agrupar_por ? [intent.agrupar_por] : [];
    return raw
      .map(v => String(v || '').trim().toLowerCase())
      .filter(Boolean);
  }

  _mensagemReferenciaResultado(texto) {
    const normalizado = String(texto || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    return /\b(esse|essa|estes|estas|isso|resultado|resultados|compare|comparar|comparativo|detalhe|detalhar|agora|tambem)\b/.test(normalizado);
  }

  _groupBySeguroParaHerdar(groupBy = []) {
    const bloqueados = new Set(['empresa']);
    const permitidos = new Set([
      'cliente', 'fornecedor', 'produto', 'vendedor', 'filial', 'loja',
      'grupo', 'categoria', 'negocio', 'tes', 'cfop', 'documento',
      'nota', 'titulo', 'centro_custo', 'departamento',
    ]);
    return (groupBy || [])
      .map(v => String(v || '').trim().toLowerCase())
      .filter(v => v && !bloqueados.has(v) && permitidos.has(v));
  }

  _aplicarGroupByHerdadoContinuidade(intent, contextoAnterior, texto) {
    if (!intent || this._normalizarGroupByIntent(intent).length) return intent;
    if (!contextoAnterior || !this._mensagemReferenciaResultado(texto)) return intent;

    const herdouContexto = !!(
      intent._contextoAplicado ||
      intent._herdouContextoOrquestrador ||
      intent._orquestradorContrato?.herdou_contexto ||
      intent._orquestradorContrato?.contexto_usado
    );
    if (!herdouContexto) return intent;

    const groupByAnterior = this._groupBySeguroParaHerdar(
      this._normalizarGroupByIntent(contextoAnterior)
    );
    if (!groupByAnterior.length) return intent;

    const out = {
      ...intent,
      group_by: groupByAnterior,
      agrupar_por: groupByAnterior.length === 1 ? groupByAnterior[0] : null,
      agrupar_por_composto: groupByAnterior.length > 1 ? groupByAnterior : null,
      _groupByHerdadoContinuidade: true,
    };
    if (out._orquestradorContrato && !this._normalizarGroupByIntent(out._orquestradorContrato).length) {
      out._orquestradorContrato = {
        ...out._orquestradorContrato,
        group_by: groupByAnterior,
        agrupar_por: groupByAnterior.length === 1 ? groupByAnterior[0] : null,
        agrupar_por_composto: groupByAnterior.length > 1 ? groupByAnterior : null,
      };
    }
    this.log(`🔄 Continuidade: agrupamento herdado do contexto anterior (${groupByAnterior.join(', ')}).`, 'info');
    return out;
  }

  _isPedidoTodasEmpresas(texto) {
    const normalizado = String(texto || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    return /\b(?:todas?|ambas?|todos|ambos|all)\s+(?:as\s+|os\s+)?(?:empresas?|companhias?|tenants?)\b/.test(normalizado)
      || /\b(?:empresas?|companhias?|tenants?)\s+(?:todas?|ambas?|todos|ambos)\b/.test(normalizado)
      || /\b(?:consolidado|geral)\s+(?:das\s+|de\s+)?(?:empresas?|companhias?|tenants?)\b/.test(normalizado);
  }

  _resolverEmpresaQualificadaNoTexto(texto, empresas = []) {
    const original = String(texto || '');
    const normalizado = _normalizarBuscaEmpresa(original);
    if (!/\bempresas?\b/.test(normalizado)) return null;
    if (/\bclientes?\s+(?:da|de|do|na|no)?\s*empresa\b/.test(normalizado)) return null;

    const m = original.match(/\bempresas?\s+(?:(?:da|de|do|na|no|a|o)\s+)?([A-Za-z0-9][A-Za-z0-9 .&_-]{1,60})/i);
    if (!m) return null;
    let termo = String(m[1] || '')
      .replace(/\b(em|no|na|nos|nas|de|do|da|dos|das|por|com|agrupad[oa]s?|mostrando|mostre|ano|mes|m[eê]s|periodo|per[ií]odo|cliente|clientes)\b[\s\S]*$/i, '')
      .trim();
    if (!termo || termo.length < 2) return null;

    const candidatos = (empresas || [])
      .map(empresa => ({ empresa, score: _scoreEmpresaTexto(termo, empresa) }))
      .filter(x => x.score >= 0.75)
      .sort((a, b) => b.score - a.score);

    if (!candidatos.length) return { status: 'not_found', termo };
    if (candidatos.length > 1 && candidatos[0].score === candidatos[1].score) {
      return {
        status: 'ambiguous',
        termo,
        empresas: candidatos.map(c => c.empresa),
      };
    }
    return {
      status: 'resolved',
      empresa: candidatos[0].empresa,
      empresaId: candidatos[0].empresa.empresa_id,
      termo,
      score: candidatos[0].score,
    };
  }

  // Reconhece a empresa pelo ALIAS curto cadastrado (ex: "J2A", "C3I") como palavra isolada
  // no texto, sem exigir a palavra "empresa" antes (ex: "o valor da J2A veio errado").
  // Restrito a alias (nao ao nome completo) para evitar falso positivo com palavras comuns
  // que poderiam aparecer em nomes completos de empresa.
  _resolverEmpresaPorAliasIsolado(texto, empresas = []) {
    const normalizado = _normalizarBuscaEmpresa(texto);
    if (!normalizado) return null;
    const tokens = new Set(normalizado.split(/\s+/).filter(Boolean));
    const candidatos = (empresas || []).filter(empresa => {
      const aliases = String(empresa?.aliases || '').split(',').map(a => _normalizarBuscaEmpresa(a)).filter(Boolean);
      return aliases.some(alias => tokens.has(alias));
    });
    if (!candidatos.length) return null;
    if (candidatos.length > 1) return { status: 'ambiguous', termo: candidatos.map(e => e.nome || e.empresa_id).join('/'), empresas: candidatos };
    return { status: 'resolved', empresa: candidatos[0], empresaId: candidatos[0].empresa_id, origem: 'alias_isolado' };
  }

  _resolverEmpresasQualificadasNoTexto(texto, empresas = []) {
    const original = String(texto || '');
    const normalizado = _normalizarBuscaEmpresa(original);
    if (!/\bempresas?\b/.test(normalizado)) return null;
    if (/\bclientes?\s+(?:da|de|do|na|no)?\s*empresa\b/.test(normalizado)) return null;

    const m = original.match(/\bempresas?\s+(?:(?:da|de|do|na|no|a|o)\s+)?([A-Za-z0-9][A-Za-z0-9 .,&/_-]{1,120})/i);
    if (!m) return null;

    const trecho = String(m[1] || '')
      .replace(/\b(no\s+ano|na\s+ano|em\s+(?:19|20)\d{2}|ano|mes|m[eê]s|periodo|per[ií]odo|por|com|agrupad[oa]s?|mostrando|mostre|cliente|clientes)\b[\s\S]*$/i, '')
      .trim();
    if (!trecho) return null;

    const termos = trecho
      .split(/\s*(?:,|\/|&|\be\b|\+)\s*/i)
      .map(t => t.trim())
      .filter(t => t.length >= 2);
    if (termos.length < 2) return null;

    const resolvidas = [];
    const naoResolvidos = [];
    const ambiguos = [];
    const usados = new Set();
    for (const termo of termos) {
      const candidatos = (empresas || [])
        .map(empresa => ({ empresa, score: _scoreEmpresaTexto(termo, empresa) }))
        .filter(x => x.score >= 0.75)
        .sort((a, b) => b.score - a.score);
      if (!candidatos.length) {
        naoResolvidos.push(termo);
        continue;
      }
      if (candidatos.length > 1 && candidatos[0].score === candidatos[1].score) {
        naoResolvidos.push(termo);
        ambiguos.push({
          termo,
          empresas: candidatos.map(c => c.empresa),
        });
        continue;
      }
      const empresaId = String(candidatos[0].empresa.empresa_id);
      if (usados.has(empresaId)) continue;
      usados.add(empresaId);
      resolvidas.push({
        empresa: candidatos[0].empresa,
        empresaId: candidatos[0].empresa.empresa_id,
        termo,
        score: candidatos[0].score,
      });
    }

    return {
      empresas: resolvidas.map(r => r.empresa),
      resolvidas,
      termos,
      naoResolvidos,
      ambiguos,
    };
  }

  _isColunaNumericaResumo(nome, valor) {
    const k = String(nome || '').toLowerCase();
    const skip = ['id', 'cod', 'codigo', 'num', 'seq', 'ano', 'mes', 'dia'];
    if (skip.some(p => k === p || k.startsWith(p + '_') || k.endsWith('_' + p))) return false;
    if (/^data$|^dt_|^data_/.test(k)) return false;
    return typeof valor === 'number' || (typeof valor === 'string' && valor !== '' && !isNaN(parseFloat(valor)));
  }

  _metricasEmpresa(intent, rows = []) {
    const metricas = new Set();
    for (const m of intent?._metricasDetectadas || []) metricas.add(String(m).replace(/[^\w]/g, '').toLowerCase());
    const ordem = String(intent?.ordenar_por || '').split(':')[0];
    if (ordem) metricas.add(String(ordem).replace(/[^\w]/g, '').toLowerCase());
    for (const row of rows) {
      for (const [k, v] of Object.entries(row || {})) {
        if (k === 'empresa') continue;
        if (this._isColunaNumericaResumo(k, v)) metricas.add(k);
      }
    }
    if (!metricas.size) metricas.add('faturamento');
    return [...metricas].filter(Boolean);
  }

  _normalizarMetricaResumo(nome) {
    const n = String(nome || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^\w]+/g, '_')
      .replace(/^_+|_+$/g, '');
    const tokens = n.split('_').filter(Boolean);
    if (tokens.some(t => ['quantidade', 'qtd', 'qtde', 'volume', 'unidade', 'unidades', 'itens'].includes(t))) {
      return 'quantidade';
    }
    if (tokens.some(t => ['faturamento', 'valor', 'vlr', 'receita', 'total'].includes(t))) {
      return 'faturamento';
    }
    return n || nome;
  }

  _resumirEmpresa(emp, rows = []) {
    const resumo = { empresa: emp.nome || `Empresa #${emp.empresa_id}` };
    for (const row of rows || []) {
      for (const [k, v] of Object.entries(row || {})) {
        if (!this._isColunaNumericaResumo(k, v)) continue;
        const metrica = this._normalizarMetricaResumo(k);
        resumo[metrica] = (resumo[metrica] || 0) + (parseFloat(v) || 0);
      }
    }
    return resumo;
  }

  _intentConsultaConsolidada(intent = {}) {
    return {
      ...intent,
      group_by: null,
      agrupar_por: null,
      agrupar_por_composto: null,
      ordenar_por: null,
      limite: null,
    };
  }

  _isIntentAiSqlDinamica(intent = {}) {
    const nome = String(intent.intencao || '').toLowerCase();
    const acao = String(intent.acao || '').toLowerCase();
    return acao === 'ai_text_to_sql' || intent._dynamicAiScope || nome.endsWith('_dinamico');
  }

  // ── Fallback de continuidade ──────────────────────────────────────────────

  // Verifica se o intent pertence a um módulo ERP dinâmico (faturamento, compras, etc.)
  _ehIntentDinamica(intent) {
    if (!intent) return false;
    const modulo = String(intent._moduloDinamico || intent.intencao || '')
      .replace('_dinamico', '').toLowerCase();
    return ['faturamento', 'compras', 'financeiro', 'comissao'].includes(modulo);
  }

  // Constrói um intent de continuidade a partir do contexto anterior + mensagem nova.
  // A IA-OWNER receberá a mensagem atual + histórico e decidirá se é continuidade real.
  _buildIntentContinuidade(contextoAnterior, intentOriginal, mensagemAtual) {
    return {
      ...contextoAnterior,
      _mensagemOriginal: mensagemAtual,
      _herdouContextoOrquestrador: true,
      _tentativaContinuidade: true,
      _nivel_contexto: (contextoAnterior._nivel_contexto || 1) + 1,
      _remetente: intentOriginal._remetente || contextoAnterior._remetente,
      _historicoResumido: intentOriginal._historicoResumido || null,
      _entidadesResolvidas: intentOriginal._entidadesResolvidas || contextoAnterior._entidadesResolvidas || [],
    };
  }

  _configAnaliticaEmpresa(empresaId) {
    try {
      return {
        intencoes: crud.listar('intentions', { empresa_id: empresaId, ativo: 1 }),
        datasets: crud.listar('datasets', { empresa_id: empresaId }),
      };
    } catch (_) {
      return { intencoes: [], datasets: [] };
    }
  }

  _completarMetricasEmpresa(rows, metricas) {
    return rows.map(row => {
      const out = { ...row };
      for (const m of metricas) {
        if (out[m] == null) out[m] = 0;
      }
      return out;
    });
  }

  _detectarAgrupamentoTemporalRows(rows) {
    if (!rows || !rows.length) return null;
    if (_extrairMes(rows[0])) return 'mes';
    if (_extrairAno(rows[0])) return 'ano';
    // Quando não há coluna temporal, tenta detectar dimensão categórica (vendedor, fornecedor, etc.)
    return detectarDimensaoCategorica(rows[0]);
  }

  _formatarConsolidadoDinamicoAll(intent, sucessos = [], empresaLogId = null) {
    if (!sucessos || !sucessos.length) return '';

    const _RE_SOMAVEL     = /valor|total|saldo|salatua|juros|multa|desconto|vlr|vl_|brut|liquido|comiss|qtd|quantidade|qt_|fatura|receita|fat_|compra|pedido/i;
    const _RE_QUANTIDADE  = /qtd|quantidade|qt_/i;
    const _RE_MEDIA       = /media|medio|ticket|avg|pct|percent|taxa/i;
    // Inclui ano_mes (AAAAMM do Protheus), aaaa_mm, competencia, referencia, além dos genéricos
    const _RE_DIMENSAO    = /^(ano_mes|aaaamm|aaaa_mm|competencia|competência|referencia|referência|ano|mes|mes_ano|periodo|data|dia|trimestre|semestre|categoria|tipo|grupo|filial|uf)$/i;
    // Subconjunto temporal da dimensão — determina ordenação cronológica e recálculo de crescimento
    const _RE_TEMPORAL    = /^(ano_mes|aaaamm|aaaa_mm|competencia|competência|referencia|referência|mes_ano|periodo|data|dia|mes|ano)$/i;
    // Colunas de crescimento/variação percentual — recalculadas sobre o consolidado, nunca somadas
    const _RE_CRESCIMENTO = /crescimento|variacao|variação|cresc/i;

    const _brl = v => (parseFloat(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    const _num = v => (parseFloat(v) || 0).toLocaleString('pt-BR', { maximumFractionDigits: 2 });
    const _fmt = (col, v) => _RE_QUANTIDADE.test(col) ? _num(v) : _brl(v);
    const _fmtPct = v => {
      if (v == null || isNaN(v)) return 'N/A';
      const s = Math.abs(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      return v >= 0 ? `+${s}%` : `-${s}%`;
    };

    const MESES_FULL = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
    const _formatLabel = (v, ehTemporal) => {
      if (!ehTemporal) return String(v || '').trim();
      const s = String(v || '').trim();
      if (/^\d{6}$/.test(s)) {                    // AAAAMM → ex: 202501
        const mes = parseInt(s.slice(4, 6), 10);
        if (mes >= 1 && mes <= 12) return `${MESES_FULL[mes - 1]}/${s.slice(0, 4)}`;
      }
      if (/^\d{4}-\d{2}$/.test(s)) {              // AAAA-MM → ex: 2025-01
        const mes = parseInt(s.slice(5, 7), 10);
        if (mes >= 1 && mes <= 12) return `${MESES_FULL[mes - 1]}/${s.slice(0, 4)}`;
      }
      return s;
    };

    const firstRow = (sucessos[0]?.rows || [])[0] || null;
    if (!firstRow) {
      const total = sucessos.reduce((a, s) => a + (s.rows || []).length, 0);
      if (total === 0) return '';
    }

    // Colunas auxiliares de cálculo (ex: faturamento_ano_anterior) — excluídas do output
    const _RE_SKIP_CALC  = /_anterior$/i;
    const _RE_DOCUMENTO  = /^(documento|doc|nota|nota_fiscal|nf|nfe|titulo|duplicata|f2_doc|d2_doc|e1_num|e2_num)$/i;
    // Colunas de entidade categórica (vendedor, cliente, produto, etc.) — usadas como dimensão de agrupamento
    const _RE_ENTIDADE   = /^(vendedor|fornecedor|cliente|produto|servico|serviço|funcionario|funcionário|unidade|empresa|depto|departamento|cc|centro|nome|descri)/i;
    // Deriva label legível da coluna de entidade para o título do ranking
    const _labelEntidade = col => {
      const k = String(col || '').toLowerCase();
      if (/^vendedor/.test(k))    return 'Vendedor';
      if (/^fornecedor/.test(k))  return 'Fornecedor';
      if (/^cliente/.test(k))     return 'Cliente';
      if (_RE_DOCUMENTO.test(k))  return 'Documento';
      if (/^produto/.test(k))     return 'Produto';
      if (/^servi/.test(k))       return 'Serviço';
      if (/^funciona/.test(k))    return 'Funcionário';
      if (/^empresa/.test(k))     return 'Empresa';
      if (/^(depto|departamento)/.test(k)) return 'Departamento';
      if (/^filial/.test(k))      return 'Filial';
      if (/^unidade/.test(k))     return 'Unidade';
      return col.charAt(0).toUpperCase() + col.slice(1);
    };
    const cols = firstRow ? Object.keys(firstRow) : [];
    const colsDimensao   = cols.filter(k => _RE_DIMENSAO.test(k));
    // Varre até 20 linhas para detectar numéricos (mesma lógica do whatsapp-format-prompt)
    const allRows        = sucessos.flatMap(s => (s.rows || []).slice(0, 20));
    const colsSomaveis   = cols.filter(k => _RE_SOMAVEL.test(k) && !_RE_MEDIA.test(k)
      && !_RE_SKIP_CALC.test(k)
      && !colsDimensao.includes(k)
      && allRows.some(r => typeof r[k] === 'number' || (typeof r[k] === 'string' && r[k] !== '' && !isNaN(parseFloat(r[k])))));
    const colsMediaDisp  = cols.filter(k => _RE_MEDIA.test(k)
      && !_RE_SKIP_CALC.test(k)
      && !colsDimensao.includes(k)
      && allRows.some(r => typeof r[k] === 'number' || (typeof r[k] === 'string' && r[k] !== '' && !isNaN(parseFloat(r[k])))));
    const colsCrescimento = cols.filter(k => _RE_CRESCIMENTO.test(k) && !colsDimensao.includes(k) && !colsSomaveis.includes(k));
    // Colunas de entidade: não numéricas, não dimensão temporal, não skip
    const colsEntidade   = cols.filter(k =>
      (_RE_ENTIDADE.test(k) || _RE_DOCUMENTO.test(k))
      && !_RE_SOMAVEL.test(k)
      && !_RE_SKIP_CALC.test(k)
      && !colsDimensao.includes(k)
      && !colsSomaveis.includes(k)
    );

    // Coluna companheira da entidade principal (ex: unidade de medida "H", "UN")
    // Fundida no rótulo do item como "PRODUTO (UM)"
    const _RE_COMPANION_KEY = /^(unidade|unid|um|medida|un_medida|un_med|unidade_de_medida|un_de_medida|und_medida|unidade_medida|unit|ume)$/i;
    // Fallback por valor: coluna cujos valores são códigos curtos em maiúsculas (H, UN, KG…)
    const _isCompVal = k => {
      const sample = sucessos.flatMap(s => (s.rows || []).slice(0, 10)).map(r => String(r[k] || '').trim()).filter(Boolean);
      return sample.length >= 2 && sample.every(v => /^[A-Z]{1,6}$/.test(v));
    };
    const companionKey = cols.find(k =>
      _RE_COMPANION_KEY.test(k)
      && !colsDimensao.includes(k)
      && !colsSomaveis.includes(k)
      && (colsEntidade.length === 0 || !colsEntidade.slice(0, 1).includes(k))
    ) || cols.find(k =>
      !_RE_DIMENSAO.test(k) && !_RE_ENTIDADE.test(k) && !_RE_DOCUMENTO.test(k) && !colsSomaveis.includes(k) && !colsDimensao.includes(k) && _isCompVal(k)
    ) || null;
    // Helper: monta rótulo com companion quando presente
    const _entLabel = (row, eKey) => {
      const rawEnt  = String(row[eKey] ?? '').trim();
      const rawComp = companionKey ? String(row[companionKey] ?? '').trim() : '';
      return (rawComp && rawComp !== rawEnt) ? `${rawEnt} (${rawComp})` : rawEnt;
    };
    const _metricCanon = col => {
      const k = String(col || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      if (/^(saldo|saldo_atual|salatua|e8_salatua)$/.test(k)) return 'saldo';
      if (/^(saldo_a_pagar|a_pagar|total_a_pagar|valor_a_pagar|e2_saldo)$/.test(k)) return 'a_pagar';
      if (/^(saldo_a_receber|a_receber|total_a_receber|valor_a_receber|e1_saldo)$/.test(k)) return 'a_receber';
      if (/^(valor_pago|valor_pago_total|total_pago|pago)$/.test(k)) return 'pago';
      if (/^(valor_recebido|valor_recebido_total|total_recebido|recebido)$/.test(k)) return 'recebido';
      if (/^(compra|compras|valor_compra|valor_compras|total_compra|total_compras|d1_total|f1_valbrut)$/.test(k)) return 'compras';
      if (/^(faturamento|total_faturamento|valor_faturamento|receita|valor_receita|total_receita)$/.test(k)) return 'faturamento';
      return k;
    };
    const _valorMetrica = (row, col) => {
      if (!row) return 0;
      const direto = parseFloat(row[col]);
      if (!isNaN(direto)) return direto;
      const canon = _metricCanon(col);
      for (const [k, v] of Object.entries(row)) {
        if (_metricCanon(k) !== canon) continue;
        const n = parseFloat(v);
        if (!isNaN(n)) return n;
      }
      return 0;
    };

    const _subtituloConsolidado = (() => {
      const msg = String(intent._mensagemOriginal || '').trim();
      if (!msg) return null;
      return msg.length > 80 ? msg.slice(0, 77) + '...' : msg;
    })();
    const linhas = ['*Consolidado — Todas as empresas*', _subtituloConsolidado ? `_${_subtituloConsolidado}_` : null].filter(Boolean);

    // Modo dupla dimensão: mes + ano como colunas separadas (ex: "por mês e por ano")
    const _dimMesKey = cols.find(k => /^mes$/i.test(k));
    const _dimAnoKey = cols.find(k => /^ano$/i.test(k));

    const MESES_ORD  = ['janeiro','fevereiro','março','marco','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];
    const _mesOrd    = v => { const s = String(v||'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().trim(); const idx = MESES_ORD.indexOf(s); if (idx>=0) return idx+1; const n=parseInt(s,10); return (n>=1&&n<=12)?n:99; };
    const _labelMes  = v => { const n=parseInt(String(v||'').trim(),10); return (n>=1&&n<=12) ? MESES_FULL[n-1] : (String(v||'').trim().charAt(0).toUpperCase()+String(v||'').trim().slice(1).toLowerCase()); };

    const _isMediaPeriodo = /\b(media|medio|m[eÃ©]dia|m[eÃ©]dio)\b/i.test(String(intent?._mensagemOriginal || ''))
      || String(intent?.operacao || '').toLowerCase() === 'media'
      || String(intent?.operacao_analitica?.operacao || '').toLowerCase() === 'media';
    const _periodKeyMedia = row => {
      if (_dimMesKey && _dimAnoKey) {
        const ano = String(row[_dimAnoKey] ?? '').trim();
        const mes = String(parseInt(String(row[_dimMesKey] ?? '').trim(), 10)).padStart(2, '0');
        if (/^\d{4}$/.test(ano) && /^\d{2}$/.test(mes)) return `${ano}${mes}`;
      }
      const temporalKey = colsDimensao.find(k => _RE_TEMPORAL.test(k));
      return temporalKey ? String(row[temporalKey] ?? '').trim() : '';
    };
    const _parseMoedaPtBr = valor => {
      const s = String(valor || '').replace(/\s/g, '').replace(/[^\d,.-]/g, '');
      if (!s) return 0;
      return parseFloat(s.replace(/\./g, '').replace(',', '.')) || 0;
    };
    const _extrairItensRespostaEmpresa = resposta => {
      const itens = [];
      for (const linha of String(resposta || '').split(/\r?\n/)) {
        const limpa = linha.trim();
        if (!/^\d+\./.test(limpa)) continue;
        if (/subtotal|total\s+geral/i.test(limpa)) continue;
        const m = limpa.match(/^\d+\.\s+\*?(.+?)\*?\s*[:—-]\s*(?:\*?R\$\s*([\d.\s\u00a0]+,\d{2})\*?)/i);
        if (!m) continue;
        const rotulo = String(m[1] || '').replace(/\*/g, '').trim();
        if (!rotulo || /^geral$/i.test(rotulo)) continue;
        itens.push({ rotulo, valor: _parseMoedaPtBr(m[2]) });
      }
      return itens;
    };
    const _formatarConsolidadoPorItensResposta = () => {
      const porProduto = new Map();
      for (const s of sucessos) {
        for (const item of _extrairItensRespostaEmpresa(s.resposta)) {
          if (!porProduto.has(item.rotulo)) porProduto.set(item.rotulo, { total: 0, empresas: new Map() });
          const grupo = porProduto.get(item.rotulo);
          grupo.total += item.valor;
          grupo.empresas.set(s.nomeEmpresa, (grupo.empresas.get(s.nomeEmpresa) || 0) + item.valor);
        }
      }
      if (!porProduto.size) return null;

      const entradas = [...porProduto.entries()].sort(([, a], [, b]) => b.total - a.total);
      const out = [];
      entradas.slice(0, 50).forEach(([produto, grupo], idx) => {
        out.push(`${idx + 1}. *${produto}*: *${_brl(grupo.total)}*`);
        for (const [empresa, valor] of grupo.empresas) {
          out.push(`   \u{1F3E2} ${empresa}: *${_brl(valor)}*`);
        }
      });
      if (entradas.length > 50) out.push(`... e mais ${entradas.length - 50}`);
      const total = entradas.reduce((acc, [, grupo]) => acc + grupo.total, 0);
      out.push('');
      out.push(`\u{1F9FE} *Total Geral*: *${_brl(total)}*`);
      return out.join('\n');
    };

    if (_isMediaPeriodo && colsEntidade.length > 0 && colsSomaveis.length > 0 && sucessos.some(s => (s.rows || []).some(r => _periodKeyMedia(r)))) {
      // Media consolidada correta: soma empresas por periodo e so depois calcula a media por entidade.
      const entKey = colsEntidade.find(k => /^produto/i.test(k)) || colsEntidade[0];
      const periodos = new Set();
      const porEnt = new Map();
      const totalPorPeriodo = new Map();

      for (const s of sucessos) {
        for (const row of (s.rows || [])) {
          const ent = _entLabel(row, entKey) || '(outros)';
          const periodo = _periodKeyMedia(row);
          if (!periodo) continue;
          periodos.add(periodo);
          if (!porEnt.has(ent)) porEnt.set(ent, new Map());
          const porPeriodo = porEnt.get(ent);
          if (!porPeriodo.has(periodo)) porPeriodo.set(periodo, {});
          if (!totalPorPeriodo.has(periodo)) totalPorPeriodo.set(periodo, {});
          const grupo = porPeriodo.get(periodo);
          const totalPeriodo = totalPorPeriodo.get(periodo);
          for (const col of colsSomaveis) {
            const v = parseFloat(row[col]);
            if (!isNaN(v)) {
              grupo[col] = (grupo[col] || 0) + v;
              totalPeriodo[col] = (totalPeriodo[col] || 0) + v;
            }
          }
        }
      }

      const periodosOrdenados = [...periodos].sort();
      const divisor = periodosOrdenados.length || 1;
      const primaryCol = colsSomaveis[0];
      const entradas = [...porEnt.entries()].map(([ent, porPeriodo]) => {
        const medias = {};
        for (const col of colsSomaveis) {
          const somaPeriodos = periodosOrdenados.reduce((acc, periodo) => acc + (porPeriodo.get(periodo)?.[col] || 0), 0);
          medias[col] = somaPeriodos / divisor;
        }
        return [ent, medias];
      }).sort(([, a], [, b]) => (b[primaryCol] || 0) - (a[primaryCol] || 0));

      linhas.push(`*Media consolidada por ${_labelEntidade(entKey)}*`);
      entradas.slice(0, 50).forEach(([ent, medias], i) => {
        const vals = colsSomaveis.map(col => `*${_fmt(col, medias[col] || 0)}*`).join(' | ');
        linhas.push(`  ${i + 1}. ${ent}: ${vals}`);
      });
      if (entradas.length > 50) linhas.push(`  ... e mais ${entradas.length - 50}`);

      const mediaGeral = {};
      for (const col of colsSomaveis) {
        const somaPeriodos = periodosOrdenados.reduce((acc, periodo) => acc + (totalPorPeriodo.get(periodo)?.[col] || 0), 0);
        mediaGeral[col] = somaPeriodos / divisor;
      }
      const geralStr = colsSomaveis.map(col => `*${_fmt(col, mediaGeral[col] || 0)}*`).join(' | ');
      linhas.push('');
      linhas.push(`Media Geral Consolidada: ${geralStr}`);
      linhas.push(`_Base: ${divisor} periodo(s), somando todas as empresas antes da media._`);

    } else if (_dimMesKey && _dimAnoKey && colsSomaveis.length > 0) {
      // Consolida somando faturamento por (mes, ano) em todas as empresas
      const primaryCol = colsSomaveis[0];
      const porMes = new Map();   // mes → Map<ano, {col: total}>

      for (const s of sucessos) {
        for (const row of (s.rows || [])) {
          const mesVal = String(row[_dimMesKey] ?? '').trim();
          const anoVal = String(row[_dimAnoKey] ?? '').trim();
          if (!mesVal || !anoVal) continue;
          if (!porMes.has(mesVal)) porMes.set(mesVal, new Map());
          const porAno = porMes.get(mesVal);
          if (!porAno.has(anoVal)) porAno.set(anoVal, {});
          const grupo = porAno.get(anoVal);
          for (const col of colsSomaveis) {
            const v = parseFloat(row[col]);
            if (!isNaN(v)) grupo[col] = (grupo[col] || 0) + v;
          }
        }
      }

      // Ordena meses calendário
      const entradasMes  = [...porMes.entries()].sort(([a],[b]) => _mesOrd(a) - _mesOrd(b));
      const totalGeral   = {};
      const totalPorAno  = new Map();   // ano → { col: total } — para o resumo final
      for (const col of colsSomaveis) totalGeral[col] = 0;

      for (const [mesVal, porAno] of entradasMes) {
        const labelMes   = _labelMes(mesVal);
        linhas.push(`🗓 *${labelMes}*`);

        // Ordena anos crescente
        const anosOrdenados = [...porAno.entries()].sort(([a],[b]) => parseInt(a) - parseInt(b));

        let totalMes = {};
        for (const col of colsSomaveis) totalMes[col] = 0;

        anosOrdenados.forEach(([anoVal, grupo], idx) => {
          const vals = colsSomaveis.map(col => `*${_fmt(col, grupo[col] || 0)}*`).join(' | ');
          let crescStr = '';
          if (idx === 0) {
            crescStr = ' | Crescimento: N/A';
          } else {
            const atual    = grupo[primaryCol]                     || 0;
            const anterior = anosOrdenados[idx - 1][1][primaryCol] || 0;
            const pct      = anterior !== 0 ? ((atual - anterior) / anterior) * 100 : null;
            crescStr = ' | Crescimento: ' + _fmtPct(pct);
          }
          linhas.push(`  ${idx + 1}. ${anoVal}: ${vals}${crescStr}`);
          for (const col of colsSomaveis) totalMes[col] = (totalMes[col] || 0) + (grupo[col] || 0);

          // Acumula total global por ano (para o resumo final)
          if (!totalPorAno.has(anoVal)) { const init = {}; for (const c of colsSomaveis) init[c] = 0; totalPorAno.set(anoVal, init); }
          const anoAcc = totalPorAno.get(anoVal);
          for (const col of colsSomaveis) anoAcc[col] = (anoAcc[col] || 0) + (grupo[col] || 0);
        });

        const subStr = colsSomaveis.map(col => `*${_fmt(col, totalMes[col] || 0)}*`).join(' | ');
        linhas.push(`🧾 *Subtotal*: ${subStr}`);
        linhas.push('');

        for (const col of colsSomaveis) totalGeral[col] = (totalGeral[col] || 0) + totalMes[col];
      }

      const totStr = colsSomaveis.map(col => `*${_fmt(col, totalGeral[col] || 0)}*`).join(' | ');
      linhas.push(`*Total Geral*: ${totStr}`);

      // Resumo por ano: totais globais com crescimento calculado (divisão, não soma)
      const anosGlobais = [...totalPorAno.entries()].sort(([a],[b]) => parseInt(a) - parseInt(b));
      if (anosGlobais.length > 1) {
        linhas.push('');
        linhas.push('📊 *Resumo por Ano*');
        anosGlobais.forEach(([anoVal, totaisAno], idx) => {
          const vals = colsSomaveis.map(col => `*${_fmt(col, totaisAno[col] || 0)}*`).join(' | ');
          let crescStr = '';
          if (idx === 0) {
            crescStr = ' | Crescimento: N/A';
          } else {
            const atual    = totaisAno[primaryCol]                    || 0;
            const anterior = anosGlobais[idx - 1][1][primaryCol]      || 0;
            const pct      = anterior !== 0 ? ((atual - anterior) / anterior) * 100 : null;
            crescStr = ' | Crescimento: ' + _fmtPct(pct);
          }
          linhas.push(`  ${idx + 1}. ${anoVal}: ${vals}${crescStr}`);
        });
      }

      // Ranking por entidade (ex: vendedor) quando presente na query
      if (colsEntidade.length > 0) {
        const entCol     = colsEntidade[0];
        const primaryCol = colsSomaveis[0];
        const porEnt     = new Map();  // entidade → Map<ano, { col: total }>

        for (const s of sucessos) {
          for (const row of (s.rows || [])) {
            const ent = _entLabel(row, entCol);
            const ano = String(row[_dimAnoKey] ?? '').trim();
            if (!ent || !ano) continue;
            if (!porEnt.has(ent)) porEnt.set(ent, new Map());
            const porAno = porEnt.get(ent);
            if (!porAno.has(ano)) { const init = {}; for (const c of colsSomaveis) init[c] = 0; porAno.set(ano, init); }
            const grupo = porAno.get(ano);
            for (const col of colsSomaveis) {
              const v = parseFloat(row[col]);
              if (!isNaN(v)) grupo[col] = (grupo[col] || 0) + v;
            }
          }
        }

        if (porEnt.size > 0) {
          const entradas = [...porEnt.entries()].sort(([, a], [, b]) => {
            const ta = [...a.values()].reduce((s, g) => s + (g[primaryCol] || 0), 0);
            const tb = [...b.values()].reduce((s, g) => s + (g[primaryCol] || 0), 0);
            return tb - ta;
          });
          linhas.push('');
          linhas.push(`🏆 *Ranking por ${_labelEntidade(entCol)}*`);
          entradas.slice(0, 20).forEach(([ent, porAno], idx) => {
            const anosOrdenados = [...porAno.entries()].sort(([a], [b]) => parseInt(a) - parseInt(b));
            linhas.push(`  ${idx + 1}. *${ent}*`);
            anosOrdenados.forEach(([anoVal, grupo], i) => {
              const vals = colsSomaveis.map(col => `*${_fmt(col, grupo[col] || 0)}*`).join(' | ');
              const crescStr = i === 0 ? ' | Crescimento: N/A' : (() => {
                const atual    = grupo[primaryCol] || 0;
                const anterior = anosOrdenados[i - 1][1][primaryCol] || 0;
                const pct      = anterior !== 0 ? ((atual - anterior) / anterior) * 100 : null;
                return ' | Crescimento: ' + _fmtPct(pct);
              })();
              linhas.push(`     ${anoVal}: ${vals}${crescStr}`);
            });
          });
        }
      }

    } else if (colsDimensao.length > 0 && colsSomaveis.length > 0) {
      // Modo dimensional simples: agrupa por dimensão primária somando todas as empresas
      const dimKey    = colsDimensao[0];
      const ehTemporal = _RE_TEMPORAL.test(dimKey);
      const agrupado  = new Map();

      for (const s of sucessos) {
        for (const row of (s.rows || [])) {
          const dim = String(row[dimKey] ?? '(outros)').trim();
          if (!agrupado.has(dim)) agrupado.set(dim, {});
          const grupo = agrupado.get(dim);
          for (const col of colsSomaveis) {
            const v = parseFloat(row[col]);
            if (!isNaN(v)) grupo[col] = (grupo[col] || 0) + v;
          }
        }
      }

      // Detecta AAAAMM multi-ano → modo mês-a-mês com comparação de anos
      const _dimVals      = [...agrupado.keys()];
      const _isAaaamm     = _dimVals.length > 0 && _dimVals.every(v => /^\d{6}$/.test(v));
      const _anosDistinct = _isAaaamm ? [...new Set(_dimVals.map(v => v.slice(0, 4)))] : [];

      if (_isAaaamm && _anosDistinct.length > 1) {
        // Agrupa por mês (MM) → ano (YYYY) reutilizando dados já somados no `agrupado`
        const MESES_FULL_L = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho',
                              'Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
        const primaryCol   = colsSomaveis[0];
        const porMes       = new Map();   // MM → Map<YYYY, { col: total }>
        const totalPorAno  = new Map();

        for (const [compet, grupo] of agrupado.entries()) {
          const mesKey = compet.slice(4, 6);
          const anoKey = compet.slice(0, 4);
          if (!porMes.has(mesKey)) porMes.set(mesKey, new Map());
          porMes.get(mesKey).set(anoKey, { ...grupo });
        }

        const entradasMes = [...porMes.entries()].sort(([a], [b]) => parseInt(a, 10) - parseInt(b, 10));
        const totalGeral  = {};
        for (const col of colsSomaveis) totalGeral[col] = 0;

        for (const [mesKey, porAno] of entradasMes) {
          const mesNum   = parseInt(mesKey, 10);
          const labelMes = (mesNum >= 1 && mesNum <= 12) ? MESES_FULL_L[mesNum - 1] : mesKey;
          linhas.push(`🗓 *${labelMes}*`);

          const anosOrdenados = [...porAno.entries()].sort(([a], [b]) => parseInt(a) - parseInt(b));
          let totalMes = {};
          for (const col of colsSomaveis) totalMes[col] = 0;

          anosOrdenados.forEach(([anoVal, grupo], idx) => {
            const vals = colsSomaveis.map(col => `*${_fmt(col, grupo[col] || 0)}*`).join(' | ');
            let crescStr = '';
            if (idx === 0) {
              crescStr = ' | Crescimento: N/A';
            } else {
              const atual    = grupo[primaryCol] || 0;
              const anterior = anosOrdenados[idx - 1][1][primaryCol] || 0;
              const pct      = anterior !== 0 ? ((atual - anterior) / anterior) * 100 : null;
              crescStr = ' | Crescimento: ' + _fmtPct(pct);
            }
            linhas.push(`  ${idx + 1}. ${anoVal}: ${vals}${crescStr}`);
            for (const col of colsSomaveis) totalMes[col] = (totalMes[col] || 0) + (grupo[col] || 0);

            if (!totalPorAno.has(anoVal)) { const init = {}; for (const c of colsSomaveis) init[c] = 0; totalPorAno.set(anoVal, init); }
            const anoAcc = totalPorAno.get(anoVal);
            for (const col of colsSomaveis) anoAcc[col] = (anoAcc[col] || 0) + (grupo[col] || 0);
          });

          const subStr = colsSomaveis.map(col => `*${_fmt(col, totalMes[col] || 0)}*`).join(' | ');
          linhas.push(`🧾 *Subtotal*: ${subStr}`);
          linhas.push('');
          for (const col of colsSomaveis) totalGeral[col] = (totalGeral[col] || 0) + totalMes[col];
        }

        const totStr = colsSomaveis.map(col => `*${_fmt(col, totalGeral[col] || 0)}*`).join(' | ');
        linhas.push(`*Total Geral*: ${totStr}`);

        // Resumo por ano com crescimento calculado por divisão
        const anosGlobais = [...totalPorAno.entries()].sort(([a], [b]) => parseInt(a) - parseInt(b));
        if (anosGlobais.length > 1) {
          linhas.push('');
          linhas.push('📊 *Resumo por Ano*');
          anosGlobais.forEach(([anoVal, totaisAno], idx) => {
            const vals = colsSomaveis.map(col => `*${_fmt(col, totaisAno[col] || 0)}*`).join(' | ');
            let crescStr = '';
            if (idx === 0) {
              crescStr = ' | Crescimento: N/A';
            } else {
              const atual    = totaisAno[primaryCol] || 0;
              const anterior = anosGlobais[idx - 1][1][primaryCol] || 0;
              const pct      = anterior !== 0 ? ((atual - anterior) / anterior) * 100 : null;
              crescStr = ' | Crescimento: ' + _fmtPct(pct);
            }
            linhas.push(`  ${idx + 1}. ${anoVal}: ${vals}${crescStr}`);
          });
        }

        // Ranking por entidade (ex: vendedor) quando presente na query
        if (colsEntidade.length > 0) {
          const entCol     = colsEntidade[0];
          const primaryCol = colsSomaveis[0];
          const porEnt     = new Map();

          for (const s of sucessos) {
            for (const row of (s.rows || [])) {
              const ent    = _entLabel(row, entCol);
              const compet = String(row[dimKey] ?? '').trim();
              if (!ent || !/^\d{6}$/.test(compet)) continue;
              const ano = compet.slice(0, 4);
              if (!porEnt.has(ent)) porEnt.set(ent, new Map());
              const porAno = porEnt.get(ent);
              if (!porAno.has(ano)) { const init = {}; for (const c of colsSomaveis) init[c] = 0; porAno.set(ano, init); }
              const grupo = porAno.get(ano);
              for (const col of colsSomaveis) {
                const v = parseFloat(row[col]);
                if (!isNaN(v)) grupo[col] = (grupo[col] || 0) + v;
              }
            }
          }

          if (porEnt.size > 0) {
            const entradas = [...porEnt.entries()].sort(([, a], [, b]) => {
              const ta = [...a.values()].reduce((s, g) => s + (g[primaryCol] || 0), 0);
              const tb = [...b.values()].reduce((s, g) => s + (g[primaryCol] || 0), 0);
              return tb - ta;
            });
            linhas.push('');
            linhas.push(`🏆 *Ranking por ${_labelEntidade(entCol)}*`);
            entradas.slice(0, 20).forEach(([ent, porAno], idx) => {
              const anosOrdenados = [...porAno.entries()].sort(([a], [b]) => parseInt(a) - parseInt(b));
              linhas.push(`  ${idx + 1}. *${ent}*`);
              anosOrdenados.forEach(([anoVal, grupo], i) => {
                const vals = colsSomaveis.map(col => `*${_fmt(col, grupo[col] || 0)}*`).join(' | ');
                const crescStr = i === 0 ? ' | Crescimento: N/A' : (() => {
                  const atual    = grupo[primaryCol] || 0;
                  const anterior = anosOrdenados[i - 1][1][primaryCol] || 0;
                  const pct      = anterior !== 0 ? ((atual - anterior) / anterior) * 100 : null;
                  return ' | Crescimento: ' + _fmtPct(pct);
                })();
                linhas.push(`     ${anoVal}: ${vals}${crescStr}`);
              });
            });
          }
        }

      } else {
        // Modo dimensional simples (única dimensão ou não-AAAAMM)
        const entradas = [...agrupado.entries()];
        // Converte DD/MM/YYYY para YYYY-MM-DD para ordenação cronológica correta
        const _toSortKey = v => {
          const s = String(v || '');
          const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
          return m ? `${m[3]}-${m[2]}-${m[1]}` : s;
        };
        if (ehTemporal) {
          entradas.sort(([a], [b]) => _toSortKey(a).localeCompare(_toSortKey(b)));
        } else if (colsSomaveis.length) {
          const colOrdem = colsSomaveis[0];
          entradas.sort(([, a], [, b]) => (b[colOrdem] || 0) - (a[colOrdem] || 0));
        }

        const primaryCol = colsSomaveis[0];
        if (colsCrescimento.length && ehTemporal && primaryCol) {
          for (let i = 0; i < entradas.length; i++) {
            const grupo = entradas[i][1];
            if (i === 0) {
              for (const col of colsCrescimento) grupo[col] = null;
            } else {
              const atual    = entradas[i][1][primaryCol]     || 0;
              const anterior = entradas[i - 1][1][primaryCol] || 0;
              for (const col of colsCrescimento) {
                grupo[col] = anterior !== 0 ? ((atual - anterior) / anterior) * 100 : null;
              }
            }
          }
        }

        entradas.forEach(([dim, grupo], i) => {
          const label    = _formatLabel(dim, ehTemporal);
          const vals     = colsSomaveis.map(col => `*${_fmt(col, grupo[col] || 0)}*`).join(' | ');
          const crescStr = colsCrescimento.length
            ? ' | Crescimento: ' + colsCrescimento.map(col => _fmtPct(grupo[col])).join(' | ')
            : '';
          linhas.push(`  ${i + 1}. ${label}: ${vals}${crescStr}`);
        });

        linhas.push('');
        const totalGeral = {};
        for (const [, grupo] of entradas) {
          for (const col of colsSomaveis) totalGeral[col] = (totalGeral[col] || 0) + (grupo[col] || 0);
        }
        const totStr = colsSomaveis.map(col => `${col}: *${_fmt(col, totalGeral[col] || 0)}*`).join(' | ');
        linhas.push(`*Total geral: ${totStr}*`);
        linhas.push(`_${entradas.length} períodos consolidados_`);

        // Ranking por entidade acumulado (ex: produto) quando há dupla dimensão (temporal + entidade)
        if (colsEntidade.length > 0) {
          const entKey  = colsEntidade[0];
          const porEnt  = new Map();
          for (const s of sucessos) {
            for (const row of (s.rows || [])) {
              const ent = _entLabel(row, entKey);
              if (!ent) continue;
              if (!porEnt.has(ent)) porEnt.set(ent, {});
              const grupo = porEnt.get(ent);
              for (const col of colsSomaveis) {
                const v = parseFloat(row[col]);
                if (!isNaN(v)) grupo[col] = (grupo[col] || 0) + v;
              }
            }
          }
          if (porEnt.size > 0) {
            const primaryEntCol = colsSomaveis[0];
            const entradasEnt   = [...porEnt.entries()].sort(([, a], [, b]) => (b[primaryEntCol] || 0) - (a[primaryEntCol] || 0));
            linhas.push('');
            linhas.push(`📦 *Por ${_labelEntidade(entKey)} (Acumulado)*`);
            entradasEnt.slice(0, 20).forEach(([ent, grupo], idx) => {
              const vals = colsSomaveis.map(col => `*${_fmt(col, grupo[col] || 0)}*`).join(' | ');
              linhas.push(`  ${idx + 1}. ${ent}: ${vals}`);
            });
            if (entradasEnt.length > 20) linhas.push(`  ... e mais ${entradasEnt.length - 20}`);
            const totalEnt = {};
            for (const [, grupo] of entradasEnt) {
              for (const col of colsSomaveis) totalEnt[col] = (totalEnt[col] || 0) + (grupo[col] || 0);
            }
            const totEntStr = colsSomaveis.map(col => `*${_fmt(col, totalEnt[col] || 0)}*`).join(' | ');
            linhas.push(`🧾 *Total*: ${totEntStr}`);
          }
        }
      }

    } else if (colsEntidade.length > 1 && colsSomaveis.length > 0 && colsEntidade.some(k => _RE_DOCUMENTO.test(k))) {
      // Modo detalhado: preserva entidade + documento/NF (ex: cliente -> nota fiscal)
      const docKey = colsEntidade.find(k => _RE_DOCUMENTO.test(k));
      const entKey = colsEntidade.find(k => k !== docKey && /^(cliente|fornecedor|vendedor|produto|servico|empresa|nome|descri)/i.test(k))
        || colsEntidade.find(k => k !== docKey);
      const agrupado = new Map();

      for (const s of sucessos) {
        for (const row of (s.rows || [])) {
          const ent = _entLabel(row, entKey) || '(outros)';
          const doc = String(row[docKey] ?? '').trim() || '(sem documento)';
          if (!agrupado.has(ent)) agrupado.set(ent, { total: {}, documentos: new Map() });
          const grupo = agrupado.get(ent);
          if (!grupo.documentos.has(doc)) grupo.documentos.set(doc, {});
          const docGrupo = grupo.documentos.get(doc);
          for (const col of colsSomaveis) {
            const v = parseFloat(row[col]);
            if (!isNaN(v)) {
              grupo.total[col] = (grupo.total[col] || 0) + v;
              docGrupo[col] = (docGrupo[col] || 0) + v;
            }
          }
        }
      }

      const primaryCol = colsSomaveis[0];
      const entradas = [...agrupado.entries()].sort(([, a], [, b]) => (b.total[primaryCol] || 0) - (a.total[primaryCol] || 0));

      entradas.slice(0, 50).forEach(([ent, grupo], i) => {
        const valsEnt = colsSomaveis.map(col => `*${_fmt(col, grupo.total[col] || 0)}*`).join(' | ');
        linhas.push(`  ${i + 1}. *${ent}*: ${valsEnt}`);
        const docs = [...grupo.documentos.entries()].sort(([a], [b]) => String(a).localeCompare(String(b)));
        docs.slice(0, 50).forEach(([doc, docGrupo], idx) => {
          const valsDoc = colsSomaveis.map(col => `*${_fmt(col, docGrupo[col] || 0)}*`).join(' | ');
          linhas.push(`     ${idx + 1}. Doc. ${doc}: ${valsDoc}`);
        });
        if (docs.length > 50) linhas.push(`     ... e mais ${docs.length - 50} documento(s)`);
      });
      if (entradas.length > 50) linhas.push(`... e mais ${entradas.length - 50}`);

      linhas.push('');
      const totalGeral = {};
      for (const [, grupo] of entradas) {
        for (const col of colsSomaveis) totalGeral[col] = (totalGeral[col] || 0) + (grupo.total[col] || 0);
      }
      const totStr = colsSomaveis.map(col => `*${_fmt(col, totalGeral[col] || 0)}*`).join(' | ');
      linhas.push(`ðŸ§¾ *Total Geral*: ${totStr}`);

    } else if (colsEntidade.length > 0 && colsSomaveis.length > 0) {
      // Modo entidade: agrupa por vendedor/cliente/produto consolidando todas as empresas
      const entKey    = colsEntidade[0];
      const agrupado  = new Map();

      for (const s of sucessos) {
        for (const row of (s.rows || [])) {
          const ent = _entLabel(row, entKey) || '(outros)';
          if (!agrupado.has(ent)) agrupado.set(ent, {});
          const grupo = agrupado.get(ent);
          for (const col of colsSomaveis) {
            const v = parseFloat(row[col]);
            if (!isNaN(v)) grupo[col] = (grupo[col] || 0) + v;
          }
        }
      }

      const primaryCol = colsSomaveis[0];
      const entradas   = [...agrupado.entries()].sort(([, a], [, b]) => (b[primaryCol] || 0) - (a[primaryCol] || 0));

      entradas.forEach(([ent, grupo], i) => {
        const vals = colsSomaveis.map(col => `*${_fmt(col, grupo[col] || 0)}*`).join(' | ');
        linhas.push(`  ${i + 1}. ${ent}: ${vals}`);
      });

      linhas.push('');
      const totalGeral = {};
      for (const [, grupo] of entradas) {
        for (const col of colsSomaveis) totalGeral[col] = (totalGeral[col] || 0) + (grupo[col] || 0);
      }
      const totStr = colsSomaveis.map(col => `*${_fmt(col, totalGeral[col] || 0)}*`).join(' | ');
      linhas.push(`🧾 *Total Geral*: ${totStr}`);

    } else if (colsSomaveis.length > 0) {
      // Modo simples: subtotal por empresa + total geral
      const _ROTULOS_CAMPO = {
        valor_recebido: 'Recebido', valor_pago: 'Pago',
        saldo_a_receber: 'A receber', saldo_a_pagar: 'A pagar',
        valor_recebido_total: 'Recebido', valor_pago_total: 'Pago',
        saldo: 'Saldo', saldo_atual: 'Saldo', salatua: 'Saldo', e8_salatua: 'Saldo',
      };
      const _rotuloCol = col => {
        const k = String(col || '').toLowerCase();
        return _ROTULOS_CAMPO[k]
          || (typeof canonicalWhatsappFormat.labelMetrica === 'function' ? canonicalWhatsappFormat.labelMetrica(col) : null)
          || col;
      };
      let totalRegistros = 0;
      const totalGeral = {};
      for (const s of sucessos) {
        const totais = {};
        for (const col of colsSomaveis) {
          totais[col] = (s.rows || []).reduce((acc, r) => acc + _valorMetrica(r, col), 0);
          totalGeral[col] = (totalGeral[col] || 0) + totais[col];
        }
        const c = (s.rows || []).length;
        totalRegistros += c;
        const vals = colsSomaveis.map(col => `${_rotuloCol(col)}: *${_fmt(col, totais[col])}*`).join(' | ');
        linhas.push(`\u{1F3E2} ${s.nomeEmpresa}: ${vals} (${c} reg.)`);
      }
      linhas.push('');
      const totStr = colsSomaveis.map(col => `${_rotuloCol(col)}: *${_fmt(col, totalGeral[col])}*`).join(' | ');
      linhas.push(`*Total geral: ${totStr}*`);
      linhas.push(`_${totalRegistros} registros no total_`);

    } else if (colsMediaDisp.length > 0) {
      // Colunas de média (media_mensal, ticket_medio, etc.) — não somáveis; exibe por dimensão e por empresa
      const entKeyMedia = colsEntidade.find(k => /^produto/i.test(k)) || colsEntidade[0] || null;
      const dimKey = colsDimensao.length > 0 ? colsDimensao[0] : entKeyMedia;
      if (!entKeyMedia && !dimKey) {
        const porItensResposta = _formatarConsolidadoPorItensResposta();
        if (porItensResposta) {
          linhas.push(porItensResposta);
          return linhas.join('\n');
        }
      }
      const porDim = new Map();
      for (const s of sucessos) {
        for (const row of (s.rows || [])) {
          const chave = entKeyMedia ? _entLabel(row, entKeyMedia) : (dimKey ? String(row[dimKey] ?? '').trim() : '_geral_');
          if (!chave) continue;
          if (!porDim.has(chave)) porDim.set(chave, []);
          porDim.get(chave).push({ empresa: s.nomeEmpresa, row });
        }
      }
      const ehTemporal = dimKey && !entKeyMedia ? _RE_TEMPORAL.test(dimKey) : false;
      const primaryMediaCol = colsMediaDisp[0];
      const entradas = [...porDim.entries()].sort(([, a], [, b]) => {
        if (entKeyMedia) {
          const ta = a.reduce((acc, item) => acc + (parseFloat(item.row[primaryMediaCol]) || 0), 0);
          const tb = b.reduce((acc, item) => acc + (parseFloat(item.row[primaryMediaCol]) || 0), 0);
          return tb - ta;
        }
        return String(a).localeCompare(String(b));
      });
      entradas.forEach(([dimVal, itens], i) => {
        const label = dimKey || entKeyMedia ? _formatLabel(dimVal, ehTemporal) : 'Geral';
        const totais = {};
        for (const { row } of itens) {
          for (const col of colsMediaDisp) totais[col] = (totais[col] || 0) + (parseFloat(row[col]) || 0);
        }
        const valsTotais = colsMediaDisp.map(col => `*${_fmt(col, totais[col] || 0)}*`).join(' | ');
        linhas.push(`${i + 1}. *${label}*: ${valsTotais}`);
        for (const { empresa, row } of itens.slice(0, 10)) {
          const valsStr = colsMediaDisp.map(col => `*${_fmt(col, parseFloat(row[col]) || 0)}*`).join(' | ');
          linhas.push(`   \u{1F3E2} ${empresa}: ${valsStr}`);
        }
        if (itens.length > 10) linhas.push(`   ... e mais ${itens.length - 10}`);
      });

      // Resumo por empresa: todos os valores de dimensão em uma linha por empresa
      const porEmpresa = new Map();
      for (const [dimVal, itens] of porDim) {
        const label = dimKey || entKeyMedia ? _formatLabel(dimVal, ehTemporal) : 'Geral';
        for (const { empresa, row } of itens) {
          if (!porEmpresa.has(empresa)) porEmpresa.set(empresa, []);
          const valsStr = colsMediaDisp.map(col => `*${_fmt(col, parseFloat(row[col]) || 0)}*`).join(' | ');
          porEmpresa.get(empresa).push(`${label}: ${valsStr}`);
        }
      }
      if (porEmpresa.size > 0) {
        linhas.push('');
        linhas.push('\u{1F4CA} *Resumo por Empresa*');
        for (const [empresa, periodos] of porEmpresa) {
          linhas.push(`\u{1F3E2} ${empresa} — ${periodos.join(' | ')}`);
        }
      }
    } else if (colsSomaveis.length > 0) {
      // Tem colunas somáveis mas sem dimensão temporal/categórica reconhecida:
      // exibe total por empresa + total geral em valores monetários
      const totGeral = {};
      for (const col of colsSomaveis) totGeral[col] = 0;

      linhas.push('\u{1F4CA} *Consolidado — Todas as Empresas*');
      linhas.push('');
      for (const s of sucessos) {
        const totEmpresa = {};
        for (const col of colsSomaveis) totEmpresa[col] = 0;
        for (const row of (s.rows || [])) {
          for (const col of colsSomaveis) {
            const v = parseFloat(row[col]);
            if (!isNaN(v)) {
              totEmpresa[col] = (totEmpresa[col] || 0) + v;
              totGeral[col]   = (totGeral[col]   || 0) + v;
            }
          }
        }
        const totStr = colsSomaveis.map(col => `*${_fmt(col, totEmpresa[col] || 0)}*`).join(' | ');
        linhas.push(`\u{1F3E2} ${s.nomeEmpresa}: ${totStr}`);
      }

      linhas.push('');
      const totGeralStr = colsSomaveis.map(col => `*${_fmt(col, totGeral[col] || 0)}*`).join(' | ');
      linhas.push(`*Total Geral: ${totGeralStr}*`);
      const resultadoGeral = canonicalWhatsappFormat.formulaResultado(colsSomaveis, totGeral);
      if (resultadoGeral) linhas.push(`*${resultadoGeral.label}: ${_brl(resultadoGeral.valor)}*`);
    } else {
      // Sem colunas numéricas: apenas contagem
      let totalRegistros = 0;
      for (const s of sucessos) {
        const c = (s.rows || []).length;
        totalRegistros += c;
        linhas.push(`\u{1F3E2} ${s.nomeEmpresa}: ${c} registro(s)`);
      }
      linhas.push(`*Total: ${totalRegistros} registros*`);
    }

    return linhas.join('\n');
  }

  _definicoesEntidadePorModulo(modulo) {
    if (modulo === 'financeiro') return financeiroEntityCatalog.DEFINICOES;
    if (modulo === 'compras') return comprasEntityCatalog.DEFINICOES;
    if (modulo === 'faturamento') return faturamentoEntityCatalog.DEFINICOES;
    if (modulo === 'comissao') return comissaoEntityCatalog.DEFINICOES;
    return {};
  }

  _sqlCanonicoParametrizado(resultado = {}, modulo = null) {
    const sql = resultado?._sql_canonico;
    const entidades = Array.isArray(resultado?._entidadesResolvidas) ? resultado._entidadesResolvidas : [];
    if (!sql || !entidades.length) return { sql, parametrizado: false, parametros: [] };
    return entitySqlGuard.parametrizarSqlEntidadesResolvidas(sql, entidades, this._definicoesEntidadePorModulo(modulo));
  }

  _podeReusarSqlCanonicoComEntidades(entidades = [], canonico = {}) {
    // Deduplica por (tipo+codigo+loja) antes de qualquer checagem — entidades identicas
    // acumuladas pelo historico multi-turn nao devem bloquear o reuso do SQL canonico.
    const vistosDedup = new Set();
    const lista = (Array.isArray(entidades) ? entidades : []).filter(e => {
      const chave = `${String(e?.tipo || '').toLowerCase()}|${String(e?.codigo || '')}|${String(e?.loja || '')}`;
      if (vistosDedup.has(chave)) return false;
      vistosDedup.add(chave);
      return true;
    });
    if (!lista.length) return { ok: true, motivo: null };

    const tipos = lista.map(e => String(e?.tipo || '').trim().toLowerCase()).filter(Boolean);
    if (new Set(tipos).size !== tipos.length) {
      return { ok: false, motivo: 'multiplas_entidades_mesmo_tipo' };
    }

    const parametros = Array.isArray(canonico?.parametros) ? canonico.parametros : [];
    if (!canonico?.alterou) return { ok: false, motivo: 'entidade_nao_parametrizada' };

    for (const entidade of lista) {
      const tipo = String(entidade?.tipo || '').trim().toLowerCase();
      if (!tipo || !entidade?.codigo) continue;
      const temCodigo = parametros.some(p => p.tipo === tipo && p.campo === 'codigo');
      const temLoja = !entidade.loja || parametros.some(p => p.tipo === tipo && p.campo === 'loja');
      if (!temCodigo || !temLoja) return { ok: false, motivo: 'parametro_entidade_incompleto' };
    }

    return { ok: true, motivo: null };
  }

  _sqlCanonicoTemParametroEntidade(sql) {
    return /\{\{iac:[a-z0-9_]+:[a-z0-9_]+\}\}/i.test(String(sql || ''));
  }

  _entidadesParaExecucaoAll(intent = {}, empresaId, historico = [], sqlCanonico = null, entidadesCanonico = []) {
    // O SQL canonico representa a pergunta atual. Seus parametros jamais podem
    // ser substituidos por entidades herdadas do historico de outro turno.
    if (
      sqlCanonico
      && this._sqlCanonicoTemParametroEntidade(sqlCanonico)
      && Array.isArray(entidadesCanonico)
      && entidadesCanonico.length
    ) {
      return entidadesCanonico.map(entidade => ({
        ...entidade,
        // _todos: true → usuário escolheu "todos os registros"; código já resolvido,
        // re-lookup por nome causaria ambiguidade (múltiplas lojas) ou falha com "(todos)"
        _resolverNoTenantAtual: entidade?._todos ? false : true,
      }));
    }

    const entidadesEmp = intent._entidadesResolvidasPorEmpresa?.[String(empresaId)] || [];
    const entidadesHistorico = entidadesEmp.length
      ? entidadesEmp
      : this._recuperarEntidadesDoHistorico(intent.filtros, historico);
    if (entidadesHistorico.length) return entidadesHistorico;

    return [];
  }

  _ordenarEmpresasPipelineAll(empresas = []) {
    const principalId = Number(this._empresaId || 0);
    return [...(empresas || [])].sort((a, b) => {
      const aId = Number(a?.empresa_id || 0);
      const bId = Number(b?.empresa_id || 0);
      // 1. padrao do canal: designação intencional de empresa primária (tem precedência total)
      const padraoDiff = Number(b?.padrao || 0) - Number(a?.padrao || 0);
      if (padraoDiff) return padraoDiff;
      // 2. principalId: empresa conectada a este canal de WhatsApp deve liderar o pipeline
      // (gera o SQL via IA e é a referencia do registro/log consolidado).
      if (principalId) {
        if (aId === principalId && bId !== principalId) return -1;
        if (bId === principalId && aId !== principalId) return 1;
      }
      // 3. empresa_id crescente apenas como desempate final entre as demais
      if (aId !== bId) return aId - bId;
      return 0;
    });
  }

  _empresaConsolidadoId(empresasLoop = [], empresas = []) {
    return Number(this._empresaId || 0)
      || Number(empresasLoop?.[0]?.empresa_id || empresas?.[0]?.empresa_id || 0)
      || null;
  }

  _clearPending(sender) {
    const ctx = this._getSenderContext(sender);
    if (!ctx) return;
    delete ctx.pendingText;
    this._setSenderContext(sender, ctx);
  }

  _formatarClarificacao(empresas) {
    const opcoes = ['1. Todas as empresas', ...empresas.map((e, idx) => `${idx + 2}. ${e.nome}`)].join('\n');
    return messageTemplates.render(this._empresaId, 'empresa_ambigua', {
      opcoes_empresas: opcoes,
      canal_nome: this._channelName || '',
    });
  }

  _dedupeEmpresasPorId(empresas = []) {
    const vistos = new Set();
    const out = [];
    for (const empresa of empresas || []) {
      const id = String(empresa?.empresa_id || '');
      if (!id || vistos.has(id)) continue;
      vistos.add(id);
      out.push(empresa);
    }
    return out;
  }

  _marcarEscopoMultiEmpresa(sender, empresas = [], { todas = false, textos = [] } = {}) {
    const empresasUnicas = this._dedupeEmpresasPorId(empresas);
    this._setSenderContext(sender, {
      empresaId: '__all__',
      pendingText: null,
      _empresasEscopoAtualIds: todas ? null : empresasUnicas.map(e => e.empresa_id),
      _empresasEscopoAtualTextos: todas
        ? null
        : (Array.isArray(textos) && textos.length ? textos : empresasUnicas.map(e => e.nome || String(e.empresa_id))),
      _empresasEscopoAtualTodas: !!todas,
      _empresasEscopoAtualTs: Date.now(),
    });
  }

  _empresasDoEscopoAtual(ctx, empresasDisponiveis = []) {
    if (!ctx || ctx.empresaId !== '__all__' || ctx._empresasEscopoAtualTodas) return [];
    const ids = Array.isArray(ctx._empresasEscopoAtualIds)
      ? ctx._empresasEscopoAtualIds.map(Number).filter(Number.isFinite)
      : [];
    if (ids.length < 2) return [];
    const porId = new Map((empresasDisponiveis || []).map(e => [Number(e.empresa_id), e]));
    const empresas = ids.map(id => porId.get(id)).filter(Boolean);
    return empresas.length >= 2 ? empresas : [];
  }

  _formatarPerguntaMultiEmpresaAmbigua(ambiguidade = {}) {
    const termo = String(ambiguidade.termo || 'empresa').trim();
    const empresas = Array.isArray(ambiguidade.empresas) ? ambiguidade.empresas : [];
    const opcoes = empresas.map((e, idx) => `${idx + 1}. ${e.nome || `#${e.empresa_id}`}`).join('\n');
    return `Encontrei mais de uma empresa para *${termo}*:\n\n${opcoes}\n\nResponda com o numero ou nome da empresa.`;
  }

  _resolverEscolhaEmpresaAmbigua(texto, empresas = []) {
    const resposta = String(texto || '').trim();
    const idx = /^\d+$/.test(resposta) ? Number(resposta) - 1 : -1;
    if (idx >= 0 && empresas[idx]) return empresas[idx];

    const busca = _normalizarBuscaEmpresa(resposta);
    if (!busca) return null;
    const candidatos = (empresas || []).map(empresa => {
      const termos = [
        empresa?.nome,
        ...(String(empresa?.aliases || '').split(',').map(x => x.trim())),
      ].filter(Boolean).map(_normalizarBuscaEmpresa);
      let score = 0;
      if (termos.some(t => t === busca)) score = 3;
      else if (termos.some(t => t.includes(busca))) score = 2;
      else if (termos.some(t => busca.includes(t))) score = 1;
      return { empresa, score };
    }).filter(x => x.score > 0).sort((a, b) => b.score - a.score);
    const topScore = candidatos[0]?.score || 0;
    const matches = candidatos.filter(x => x.score === topScore).map(x => x.empresa);
    return matches.length === 1 ? matches[0] : null;
  }

  _armarMultiEmpresaPendente(sender, textoOriginal, empresasQualificadas) {
    const ambiguidades = Array.isArray(empresasQualificadas?.ambiguos)
      ? empresasQualificadas.ambiguos.filter(a => Array.isArray(a.empresas) && a.empresas.length)
      : [];
    if (!ambiguidades.length) return null;
    const pendente = {
      textoOriginal,
      termos: empresasQualificadas.termos || [],
      resolvidas: empresasQualificadas.resolvidas || [],
      empresasResolvidas: empresasQualificadas.empresas || [],
      ambiguidades,
    };
    this._setSenderContext(sender, {
      _multiEmpresaPendente: pendente,
      empresaId: null,
      pendingText: null,
    });
    return this._formatarPerguntaMultiEmpresaAmbigua(ambiguidades[0]);
  }

  async _responderMultiEmpresaPendente(sender, texto, opts = {}) {
    const ctx = this._getSenderContext(sender);
    const pendente = ctx?._multiEmpresaPendente;
    if (!pendente || !Array.isArray(pendente.ambiguidades) || !pendente.ambiguidades.length) return null;

    if (_textoCancelaPendente(texto)) {
      this._setSenderContext(sender, { _multiEmpresaPendente: null });
      return 'Escolha anterior cancelada. Pode enviar a nova pergunta.';
    }
    if (_textoPareceNovaConsulta(texto)) {
      this._setSenderContext(sender, { _multiEmpresaPendente: null });
      return null;
    }

    const [ambiguidadeAtual, ...restantes] = pendente.ambiguidades;
    const escolhida = this._resolverEscolhaEmpresaAmbigua(texto, ambiguidadeAtual.empresas || []);
    if (!escolhida) {
      return `Nao consegui identificar a empresa para *${ambiguidadeAtual.termo}*.\n\n${this._formatarPerguntaMultiEmpresaAmbigua(ambiguidadeAtual)}`;
    }

    const resolvidas = [
      ...(pendente.resolvidas || []),
      {
        empresa: escolhida,
        empresaId: escolhida.empresa_id,
        termo: ambiguidadeAtual.termo,
        score: 1,
      },
    ];
    const empresas = this._dedupeEmpresasPorId([
      ...(pendente.empresasResolvidas || []),
      escolhida,
    ]);

    if (restantes.length) {
      const novoPendente = {
        ...pendente,
        resolvidas,
        empresasResolvidas: empresas,
        ambiguidades: restantes,
      };
      this._setSenderContext(sender, { _multiEmpresaPendente: novoPendente });
      return this._formatarPerguntaMultiEmpresaAmbigua(restantes[0]);
    }

    this._setSenderContext(sender, {
      _multiEmpresaPendente: null,
      empresaId: empresas.length === 1 ? empresas[0].empresa_id : '__all__',
      pendingText: null,
    });
    this.log(`[resolverEmpresa] lista textual resolvida apos desambiguacao: ${resolvidas.map(e => `${e.termo}->#${e.empresaId}`).join(', ')}`, 'info');
    if (empresas.length === 1) {
      return await this._pipeline(pendente.textoOriginal, sender, {
        _recebidoEm: opts._recebidoEm,
        _timingCtx: opts._timingCtx || null,
        _empresaIdFixa: empresas[0].empresa_id,
        _skipChannelTenantResolution: true,
      });
    }
    this._marcarEscopoMultiEmpresa(sender, empresas, {
      textos: pendente.termos || resolvidas.map(e => e.termo),
    });
    return await this._pipelineAll(pendente.textoOriginal, empresas, sender, {
      empresasMencionadasTextos: pendente.termos || resolvidas.map(e => e.termo),
      empresasMencionadasIds: resolvidas.map(e => e.empresaId),
      _recebidoEm: opts._recebidoEm,
      _timingCtx: opts._timingCtx || null,
    });
  }

  _rotuloMotor(intent = {}) {
    if (intent._contextoAplicado) {
      return 'IA interna do sistema (contexto da conversa)';
    }
    if (intent._provedor === 'deterministico' || intent._resolvidoLocalmente) {
      return 'IA interna do sistema (motor local)';
    }
    if (intent._provedor === 'nenhum') return 'sem IA disponivel';
    if (intent._provedor === 'escopo_dinamico') return 'IA Interna (escopo_dinamico)';
    if (intent._motor === 'ia_orquestradora' || intent._orquestradorContrato) return `IA Orquestradora (${intent._provedor})`;
    return `IA externa (${intent._provedor})`;
  }

  _resumoPeriodoMonitor(periodo = {}) {
    const tipo = periodo?.tipo || 'nenhum';
    const inicio = periodo?.dataInicio || periodo?.data_inicio || null;
    const fim = periodo?.dataFim || periodo?.data_fim || null;
    if (inicio && fim) return `${tipo} (${inicio} -> ${fim})`;
    return tipo;
  }

  _resumoGroupByMonitor(intent = {}) {
    const groupBy = Array.isArray(intent.group_by) && intent.group_by.length
      ? intent.group_by
      : Array.isArray(intent.agrupar_por_composto) && intent.agrupar_por_composto.length
        ? intent.agrupar_por_composto
        : intent.agrupar_por ? [intent.agrupar_por] : [];
    return groupBy.length ? groupBy.join(' > ') : 'consolidado';
  }

  _resumoFiltrosMonitor(filtros = {}) {
    const ativos = Object.entries(filtros || {}).filter(([, v]) => v);
    return ativos.length ? ativos.map(([k, v]) => `${k}=${v}`).join(', ') : 'nenhum';
  }

  _resumoMetricasMonitor(intent = {}) {
    const metricas = this._metricasMonitorIntent(intent);
    return metricas.length ? metricas.join(', ') : 'padrao do dataset';
  }

  _groupByMonitorIntent(intent = {}) {
    if (Array.isArray(intent.group_by) && intent.group_by.length) return intent.group_by;
    if (Array.isArray(intent.agrupar_por_composto) && intent.agrupar_por_composto.length) return intent.agrupar_por_composto;
    if (intent.agrupar_por) return [intent.agrupar_por];
    return [];
  }

  _metricasMonitorIntent(intent = {}) {
    const metricas = [];
    const add = (metrica) => {
      const nome = String(metrica || '').split(':')[0].trim();
      if (nome && !metricas.includes(nome)) metricas.push(nome);
    };

    if (Array.isArray(intent._metricasDetectadas)) {
      intent._metricasDetectadas.forEach(add);
    }
    add(intent.ordenar_por);

    const nomeIntencao = String(intent.intencao || '').toLowerCase();
    if (nomeIntencao.includes('faturamento')) add('faturamento');

    return metricas;
  }

  _moduloMonitorIntent(intent = {}, resultado = null) {
    const conhecidos = new Set(['compras', 'financeiro', 'faturamento', 'comissao', 'estoque']);
    const candidatos = [
      intent._moduloDinamico,
      resultado?.dataset_nome,
      ...(Array.isArray(intent._trace) ? intent._trace.map(t => t?.modulo) : []),
      ...(Array.isArray(resultado?.trace) ? resultado.trace.map(t => t?.modulo) : []),
      String(intent.intencao || '').replace(/_dinamico$/i, ''),
    ].filter(Boolean).map(v => String(v).toLowerCase());
    if (candidatos.some(v => /(?:^|[_+])compras(?:$|[_+])/.test(v) && /(?:^|[_+])faturamento(?:$|[_+])/.test(v))) return 'compras';
    return candidatos.find(v => conhecidos.has(v)) || null;
  }

  _promoverExecutionLogConfiavelCache(empresaId, numeroWa) {
    try {
      const janelaMs = _janelaCacheMs('IAC_NLSQL_CACHE_QUARANTINE_MINUTES', NLSQL_CACHE_QUARANTINE_DEFAULT_MINUTES);
      const limite = new Date(Date.now() - janelaMs).toISOString();
      const info = getDB().prepare(`
        UPDATE execution_log
           SET confiavel_cache = 1,
               confiavel_cache_em = ?,
               cache_status = 'confiavel'
         WHERE empresa_id = ?
           AND numero_wa = ?
           AND status IN ('sucesso', 'sucesso_ai_sql')
           AND cache_status = 'pendente'
           AND criado_em <= ?
      `).run(new Date().toISOString(), empresaId, numeroWa, limite);
      if (info.changes > 0) {
        this.log(`Cache NL-SQL: ${info.changes} execucao(oes) promovida(s) a confiavel apos quarentena de ${Math.round(janelaMs / 60000)} min.`, 'info');
      }
    } catch (err) {
      this.log(`Falha ao promover execution_log para cache confiavel: ${err.message}`, 'warning');
    }
  }

  _bloquearExecutionLogRecenteParaCache(empresaId, numeroWa) {
    try {
      const janelaMs = _janelaCacheMs('IAC_NLSQL_CACHE_FEEDBACK_WINDOW_MINUTES', NLSQL_CACHE_FEEDBACK_DEFAULT_MINUTES);
      const limite = new Date(Date.now() - janelaMs).toISOString();
      const info = getDB().prepare(`
        UPDATE execution_log
           SET confiavel_cache = 0,
               cache_status = 'bloqueado_feedback'
         WHERE empresa_id = ?
           AND numero_wa = ?
           AND status IN ('sucesso', 'sucesso_ai_sql')
           AND criado_em >= ?
           AND cache_status IN ('pendente', 'confiavel')
      `).run(empresaId, numeroWa, limite);
      if (info.changes > 0) {
        this.log(`Cache NL-SQL: ${info.changes} execucao(oes) recente(s) bloqueada(s) por feedback do usuario na janela de ${Math.round(janelaMs / 60000)} min.`, 'warning');
      }
    } catch (err) {
      this.log(`Falha ao bloquear execution_log por feedback: ${err.message}`, 'warning');
    }
  }

  _verificarAcessoModuloWhatsapp({ empresaId, sender, modulo }) {
    if (!sender || !modulo || !NOMES_MODULOS_WHATSAPP[modulo]) return null;
    try {
      const eid = Number(empresaId);
      // Telefone só casa com numero; @lid só com wa_lid (channel-store.condicaoIdentidade).
      const identidade = channelStore.condicaoIdentidade(sender);
      if (!eid || !identidade.valida) return null;
      const row = getDB().prepare(`
        SELECT modulo_${modulo} AS permitido
          FROM whatsapp_allowed_numbers
         WHERE empresa_id = ?
           AND ativo = 1
           AND ${identidade.sql}
         LIMIT 1
      `).get(eid, ...identidade.params);
      if (row && row.permitido) return null;
      return {
        tipo: 'erro',
        subtipo: 'modulo_nao_autorizado',
        resposta_direta: `Ainda nao consigo consultar o modulo *${NOMES_MODULOS_WHATSAPP[modulo]}* para o seu numero. Peca ao gestor do IA Command para liberar esse modulo no seu cadastro de WhatsApp e tente novamente.`,
      };
    } catch (err) {
      this.log(`Falha ao validar modulo WhatsApp (${modulo}) na empresa #${empresaId}: ${err.message}`, 'warning');
      return null;
    }
  }

  _logCaminhoIntent({ intent = {}, contextoAnterior = null, escopo = 'single' } = {}) {
    const partes = [
      `escopo=${escopo}`,
      `motor=${this._rotuloMotor(intent)}`,
      `provedor=${intent._provedor || 'n/a'}`,
      `intencao=${intent.intencao || 'desconhecido'}`,
      `periodo=${this._resumoPeriodoMonitor(intent.periodo)}`,
      `group_by=${this._resumoGroupByMonitor(intent)}`,
      `filtros=${this._resumoFiltrosMonitor(intent.filtros)}`,
      `metricas=${this._resumoMetricasMonitor(intent)}`,
    ];

    const flags = [];
    if (contextoAnterior) flags.push(`contexto_anterior=${contextoAnterior.intencao || 'desconhecido'}/${this._resumoGroupByMonitor(contextoAnterior)}`);
    if (intent._contextoAplicado) flags.push('contexto_aplicado');
    if (intent._contextoFallbackEscopo) flags.push(`fallback_escopo=${intent._contextoEmpresaOrigem || 'desconhecido'}`);
    if (intent._herdouIntencao) flags.push('herdou_intencao');
    if (intent._herdouPeriodo) flags.push('herdou_periodo');
    if (intent._periodoMesDoContexto) flags.push('refinou_mes_no_contexto');
    if (intent._agrupamentoCompostoDoContexto) flags.push('drilldown_contexto');
    if (intent._agrupamentoCompostoDetectado) flags.push('group_by_da_mensagem');
    if (intent._dimensaoDetectada) flags.push(`dimensao=${intent._dimensaoDetectada}`);
    if (intent._granularidadeDetectada) flags.push(`granularidade=${intent._granularidadeDetectada}`);

    this.log(`Caminho IA Command: ${partes.join(' | ')}${flags.length ? ` | flags=${flags.join(', ')}` : ''}`, 'info');
  }

  _logResultadoIntent({ intent = {}, resultado = null, escopo = 'single' } = {}) {
    const tipo = resultado?.tipo || 'n/a';
    const subtipo = resultado?.subtipo ? ` | subtipo=${resultado.subtipo}` : '';
    const linhas = Array.isArray(resultado?.rows) ? resultado.rows.length : 'n/a';
    const duracao = resultado?.duracao_ms != null ? `${resultado.duracao_ms}ms` : 'n/a';
    const sql = resultado?.sql_gerado ? 'sim' : 'nao';
    const modulo = this._moduloMonitorIntent(intent, resultado) || 'n/a';
    this.log(`Resultado IA Command: escopo=${escopo} | modulo=${modulo} | tipo=${tipo}${subtipo} | linhas=${linhas} | duracao=${duracao} | sql=${sql}`, tipo === 'erro' ? 'warning' : 'info');
  }

  _formatarRespostaResultado(resultado, intent, { empresaId, messageTemplates, escopo = 'single' } = {}) {
    try {
      const rows = Array.isArray(resultado?.rows) ? resultado.rows : [];
      const pergunta = String(intent?._mensagemOriginal || intent?.mensagem || intent?.pergunta || '').trim();
      if (resultado?.tipo === 'sucesso_ai_sql' && rows.length && /\bagru[p]?ad[oa]s?\s+por\b/i.test(pergunta)) {
        const respostaCanonica = canonicalWhatsappFormat.renderSingle(rows, {
          nomeModulo: intent?.modulo || intent?.intencao || null,
          contextoConsulta: pergunta,
          mensagem: pergunta,
          limiteItensLista: whatsappResponseConfig.obterConfigWhatsapp(empresaId).top_destaques_whatsapp,
        });
        if (respostaCanonica) {
          this.log(`Resposta formatada canonica: escopo=${escopo} | tipo=${resultado?.tipo || 'n/a'} | chars=${String(respostaCanonica || '').length}`, 'info');
          return respostaCanonica;
        }
      }
      const resposta = responseFormatter.formatar(resultado, intent, {
        empresaId,
        messageTemplates,
        humanizarResposta: true,
        sugerirComparacao: true,
      });
      this.log(`Resposta formatada: escopo=${escopo} | tipo=${resultado?.tipo || 'n/a'} | chars=${String(resposta || '').length}`, 'info');
      return resposta;
    } catch (err) {
      this.log(`Falha ao formatar resposta: escopo=${escopo} | tipo=${resultado?.tipo || 'n/a'} | erro=${err.message}`, 'error');
      if (resultado?.resposta_direta) return resultado.resposta_direta;
      if (Array.isArray(resultado?.rows) && resultado.rows.length) {
        return `Consulta executada com sucesso, mas houve falha ao formatar a resposta. Foram retornada(s) ${resultado.rows.length} linha(s).`;
      }
      if (resultado?.tipo === 'erro') return `Ocorreu um erro ao consultar o ERP:\n${resultado.mensagem || err.message}`;
      return 'Consulta processada, mas houve falha ao formatar a resposta.';
    }
  }

  // Monta o cabecalho tipo "card" (pergunta original + resumo/leitura rapida) que aparece
  // no chat HTML, para reaproveitar no WhatsApp como cabecalho fixo antes do detalhamento
  // completo. A pergunta aparece sempre que ha rows (independente de como a resposta foi
  // formatada); o resumo/leitura-rapida so aparece quando resultado.tipo='sucesso_ai_sql'
  // (unico caminho suportado por montarApresentacaoResposta, response-formatter.js — mesma
  // logica de calculo de total/maior-item ja usada no chat HTML, sem duplicar regra de
  // negocio). Nos demais tipos (ex: agrupamento deterministico) o texto ja vem com seu
  // proprio resumo interno, entao so a pergunta e acrescentada.
  //
  // Retorna { cabecalho, corpo } — `corpo` e o respostaTexto SEM a linha de resumo (que
  // textoApresentacao/humanizarResposta ja concatena ao final do texto original), para nao
  // aparecer duas vezes (uma no cabecalho, outra no fim do detalhamento).
  _montarCabecalhoPergunta(resultado, intent, respostaTexto) {
    const pergunta = intent?._mensagemOriginal;
    const apresentacao = responseFormatter.montarApresentacaoResposta(respostaTexto, resultado, intent, { sugerirComparacao: false });
    const partes = [];
    if (pergunta) partes.push(`❓ *Pergunta:* ${pergunta}`);
    // Periodo usado na consulta, logo abaixo da pergunta (pedido do usuario, 18/11/2026).
    // Informativo: se falhar ou nao houver periodo confiavel, o cabecalho fica como antes.
    try {
      const linhaPeriodo = responseFormatter.linhaPeriodoConsulta(resultado, intent);
      if (linhaPeriodo && partes.length) partes[partes.length - 1] += `\n${linhaPeriodo}`;
    } catch (_) {}

    let corpo = respostaTexto;
    if (apresentacao?.resumo) {
      partes.push(apresentacao.resumo);
      // Bug real confirmado em producao (08/09/2026): esta checagem so removia a duplicata
      // quando o resumo estava exatamente no FINAL do corpo, mas textoApresentacao concatena
      // introducao+detalhe+resumo+sugestao — a sugestao ("Posso comparar com o periodo
      // anterior...") vem DEPOIS do resumo sempre que sugerirComparacao nao for false no
      // mesmo lugar que gerou o texto original, entao o corpo nunca terminava exatamente no
      // resumo e a remocao nunca acontecia, duplicando a "Leitura rapida" (uma no cabecalho,
      // outra intacta no meio do corpo). Localiza e remove a ocorrencia onde quer que esteja.
      const posResumo = corpo.indexOf(apresentacao.resumo);
      if (posResumo >= 0) {
        corpo = (corpo.slice(0, posResumo) + corpo.slice(posResumo + apresentacao.resumo.length))
          .replace(/\n{3,}/g, '\n\n')
          .trim();
      }
    }
    // Resposta enxuta (pedido do usuario, 08/09/2026): a introducao "Entendi. Consultei X no
    // periodo de Y e encontrei N registro(s)." repete informacao que ja esta no cabecalho
    // (pergunta + Leitura rapida), sem acrescentar nada novo — remove essa linha do corpo.
    corpo = corpo.replace(/^Entendi\. Consultei[^.]*\.\s*/i, '').trim();
    return { cabecalho: partes.join('\n\n'), corpo };
  }

  // Decide como a resposta deve ser entregue no WhatsApp real (fluxo single): o texto
  // COMPLETO nunca e cortado/resumido — sempre e enviado por inteiro, dividido em partes
  // quando necessario (mesmo _quebrarMensagemWhatsapp usado hoje). A unica coisa que muda
  // com o tamanho e SE o sistema oferece (ou anexa automaticamente) PDF/Excel ao final.
  // Persiste as rows completas no cache (whatsapp-query-cache) sempre que a resposta
  // ultrapassar o limite de oferta de anexo, para gerar o arquivo sob demanda depois.
  async _decidirFormatoResposta(resultado, intent, respostaTexto, { empresaId, sender, origem = null } = {}) {
    const rows = Array.isArray(resultado?.rows) ? resultado.rows : [];
    const cfg = whatsappResponseConfig.obterConfigWhatsapp(empresaId);

    // Cabecalho (pergunta + resumo tipo card, igual ao chat HTML) so se aplica ao fluxo
    // interativo (uma pergunta = uma resposta). Agendamento dispara varias perguntas em
    // sequencia — repetir cabecalho em cada uma deixaria pesado de ler — entao mantem o
    // texto exatamente como sempre foi (sem cabecalho, sem mudanca alguma alem do anexo
    // automatico ja combinado anteriormente).
    let textoCompleto = respostaTexto;
    if (rows.length && origem !== 'agendamento') {
      const { cabecalho, corpo } = this._montarCabecalhoPergunta(resultado, intent, respostaTexto);
      if (cabecalho) textoCompleto = `${cabecalho}\n\n${corpo}`;
    }
    const tamanho = textoCompleto.length;
    // O formatador canonico corta listagens em cfg.top_destaques_whatsapp itens e imprime
    // "... e mais N" no lugar do restante. Sem isso, uma lista de 69 clientes pode gerar
    // um texto curto (<8000 chars) que nunca cruza limite_pergunta_anexo_caracteres — o
    // usuario nunca recebe os itens ocultos nem a oferta de anexo (bug real reportado).
    // Trata corte de lista como gatilho de oferta independente do tamanho do texto.
    const listaCortada = /\.\.\. e mais \d+/.test(textoCompleto);

    const formatoAuto = (cfg.anexar_pdf_automatico_acima_de > 0 && rows.length >= cfg.anexar_pdf_automatico_acima_de) ? 'pdf'
      : (cfg.anexar_excel_automatico_acima_de > 0 && rows.length >= cfg.anexar_excel_automatico_acima_de) ? 'excel'
      : null;

    // Agendamento: nunca oferece anexo interativo (fire-and-forget, ninguem responde).
    // So gera/anexa automaticamente se a empresa tiver configurado o limiar — do contrario
    // segue 100% como era antes desta entrega (so o texto, dividido em partes se preciso).
    if (origem === 'agendamento') {
      if (!formatoAuto) return { texto: textoCompleto, anexoBuffer: null };
      // cai adiante so para gerar o anexo automatico; nunca monta oferta/cache de resposta pendente
    } else if (tamanho <= cfg.limite_pergunta_anexo_caracteres && !listaCortada) {
      return { texto: textoCompleto, anexoBuffer: null };
    }

    let anexoBuffer = null;
    let anexoFormato = null;
    let textoFinal = textoCompleto;

    if (formatoAuto) {
      // Anexo automatico usa rows/intent diretamente — nao depende do cache (relevante
      // sobretudo para agendamento, que nunca monta oferta interativa nem precisa do cache).
      try {
        const estrutura = attachmentBuilder.prepararEstruturaTabular(rows, intent);
        anexoBuffer = formatoAuto === 'pdf'
          ? await pdfBuilder.gerarPdf(estrutura, { pergunta: intent?._mensagemOriginal })
          : await excelBuilder.gerarExcel(estrutura, { pergunta: intent?._mensagemOriginal });
        anexoFormato = formatoAuto;
      } catch (err) {
        this.log(`Falha ao gerar anexo automatico (${formatoAuto}): ${err.message}`, 'error');
        anexoBuffer = null;
      }
    } else if (origem !== 'agendamento') {
      // Oferta interativa só faz sentido em conversa (alguém vai ler e responder "1"/"2"/"3").
      // Agendamentos são fire-and-forget — ninguém está esperando para responder — e já
      // retornaram mais acima quando não há formatoAuto configurado.
      const cacheId = whatsappQueryCache.salvarResultadoTabular({
        empresaId, sender,
        pergunta: intent?._mensagemOriginal || null,
        rows, intent,
        resumoTexto: respostaTexto,
      });
      if (cacheId) {
        const motivoOferta = listaCortada
          ? 'A lista acima foi resumida para caber no WhatsApp.'
          : 'Essa consulta ficou grande para leitura no WhatsApp.';
        textoFinal += `\n\n${motivoOferta}\n\nQuer receber a grade completa em arquivo?\nResponda:\n1 - PDF\n2 - Excel\n3 - Não precisa`;
        this._setSenderContext(sender, { _aguardandoRespostaAnexo: true, _anexoQueryCacheId: cacheId, _anexoEmpresaId: empresaId });
      }
    }

    return {
      texto: textoFinal,
      anexoBuffer,
      anexoFormato,
    };
  }

  // Envia o anexo (Buffer) de uma decisao de _decidirFormatoResposta, se houver.
  // Falha de envio e logada mas nunca derruba o pipeline — o texto ja foi/sera entregue
  // independente do anexo.
  async _enviarAnexoDecisao(decisao, sender) {
    if (!decisao?.anexoBuffer) return;
    try {
      const ext = decisao.anexoFormato === 'pdf' ? 'pdf' : 'xlsx';
      const mimetype = decisao.anexoFormato === 'pdf'
        ? 'application/pdf'
        : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      await this.sendMediaMessage(sender, {
        data: decisao.anexoBuffer.toString('base64'),
        mimetype,
        filename: `consulta-${Date.now()}.${ext}`,
      });
    } catch (err) {
      this.log(`Falha ao enviar anexo automatico: ${err.message}`, 'error');
    }
  }

  // Gera o arquivo (PDF/Excel) a partir de um resultado tabular ja cacheado e envia via
  // WhatsApp. NUNCA chama IA/classificador de intencao — so le o cache e formata.
  // Retorna { ok, motivo } em vez de enviar mensagem de erro por conta propria — quem
  // chama (_tentarResponderPedidoAnexo) e o unico responsavel por decidir o texto de
  // resposta, evitando a dupla mensagem "Nao consegui gerar..." + "Arquivo enviado."
  // vista em producao quando o retorno booleano anterior era ignorado pelo chamador.
  async _gerarEEnviarAnexo({ formato, empresaId, sender, cache }) {
    try {
      const estrutura = attachmentBuilder.prepararEstruturaTabular(cache.rows, cache.intent || {});
      const buffer = formato === 'pdf'
        ? await pdfBuilder.gerarPdf(estrutura, { pergunta: cache.pergunta })
        : await excelBuilder.gerarExcel(estrutura, { pergunta: cache.pergunta });
      await this._enviarAnexoDecisao({ anexoBuffer: buffer, anexoFormato: formato }, sender);
      return { ok: true };
    } catch (err) {
      this.log(`Falha ao gerar/enviar anexo sob demanda (${formato}): ${err.message}`, 'error');
      return { ok: false, motivo: err.message };
    }
  }

  // Detecta pedido de anexo (explicito: "manda em excel"/"quero o pdf"...; ou resposta
  // numerica a uma oferta pendente: "1"/"2"/"3") e, se identificado, responde diretamente
  // sem passar pelo pipeline de IA. Retorna string (ja respondida) ou null (segue fluxo normal).
  async _tentarResponderPedidoAnexo(texto, sender, empresaId) {
    const t = String(texto || '')
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .trim();
    if (!t) return null;

    const ctx = this._getSenderContext(sender);

    // Resposta a uma oferta pendente ("1"/"2"/"3" ou "pdf"/"excel"/"nao precisa") — só
    // ativa se NAO houver outra pendencia mais antiga concorrente (entidade/filial), que
    // deve vencer sobre a oferta de anexo.
    if (ctx?._aguardandoRespostaAnexo && !ctx._perguntaEntidadePendente && !ctx._perguntaFilialPendente) {
      const ehPdf = /^(1|pdf)$/.test(t);
      const ehExcel = /^(2|excel|planilha|xlsx)$/.test(t);
      const ehDispensa = /^(3|nao precisa|nao|n)$/.test(t);

      if (ehPdf || ehExcel) {
        const cacheId = ctx._anexoQueryCacheId;
        const empresaCache = ctx._anexoEmpresaId || empresaId;
        this._setSenderContext(sender, { _aguardandoRespostaAnexo: false, _anexoQueryCacheId: null, _anexoEmpresaId: null });
        const cache = cacheId ? whatsappQueryCache.obterPorId({ empresaId: empresaCache, id: cacheId }) : null;
        if (!cache) {
          return 'Não encontrei uma resposta com grade nesta conversa para gerar arquivo. Faça uma consulta primeiro.';
        }
        const resultadoAnexo = await this._gerarEEnviarAnexo({ formato: ehPdf ? 'pdf' : 'excel', empresaId: empresaCache, sender, cache });
        return resultadoAnexo.ok
          ? `Arquivo ${ehPdf ? 'PDF' : 'Excel'} enviado.`
          : 'Não consegui gerar o arquivo agora. Tente novamente em instantes.';
      }
      if (ehDispensa) {
        this._setSenderContext(sender, { _aguardandoRespostaAnexo: false, _anexoQueryCacheId: null, _anexoEmpresaId: null });
        return 'Combinado, sem arquivo. Se precisar depois é só pedir.';
      }
      // Não bateu com nenhuma resposta esperada — cai no fluxo normal (a pendência
      // continua marcada, permitindo o usuário responder corretamente depois).
    }

    // Pedido explícito de anexo, a qualquer momento da conversa.
    const pedeAnexo = /\b(manda|manda-me|envia|gera|quero|preciso|me manda|me envia|mande|envie)\b.*\b(excel|planilha|xlsx|pdf|arquivo)\b/.test(t)
      || /\b(excel|planilha|xlsx|pdf)\b.*\b(dessa consulta|desse resultado|dessa resposta|disso)\b/.test(t);
    if (!pedeAnexo) return null;

    let formato;
    if (/\bpdf\b/.test(t)) formato = 'pdf';
    else if (/\b(excel|planilha|xlsx)\b/.test(t)) formato = 'excel';
    else formato = whatsappResponseConfig.obterConfigWhatsapp(empresaId).formato_padrao_anexo;

    const cache = whatsappQueryCache.obterUltimoResultadoTabular({ empresaId, sender });
    if (!cache) {
      return 'Não encontrei uma resposta com grade nesta conversa para gerar arquivo. Faça uma consulta primeiro.';
    }
    this._setSenderContext(sender, { _aguardandoRespostaAnexo: false, _anexoQueryCacheId: null, _anexoEmpresaId: null });
    const resultadoAnexo = await this._gerarEEnviarAnexo({ formato, empresaId, sender, cache });
    return resultadoAnexo.ok
      ? `Arquivo ${formato === 'pdf' ? 'PDF' : 'Excel'} enviado.`
      : 'Não consegui gerar o arquivo agora. Tente novamente em instantes.';
  }

  _normalizarTraceIntent(trace = []) {
    if (!Array.isArray(trace)) return [];
    return trace
      .filter(Boolean)
      .slice(0, 60)
      .map((item, idx) => ({
        ordem: item.ordem ?? idx + 1,
        etapa: item.etapa || 'execucao',
        acao: item.acao || 'registrar',
        motor: item.motor || null,
        modulo: item.modulo || null,
        intencao: item.intencao || null,
        detalhe: item.detalhe || null,
      }));
  }

  _resumoTraceIntent(trace = []) {
    return this._normalizarTraceIntent(trace)
      .map(item => [item.etapa, item.acao, item.modulo || item.motor || item.intencao].filter(Boolean).join(':'))
      .filter(Boolean)
      .join(' -> ');
  }

  _traceInterpretacao({ intent = {}, resultado = null, escopo = null, contextoAnterior = null } = {}) {
    const trace = [];
    const vistos = new Set();
    const add = (item) => {
      if (!item) return;
      const chave = JSON.stringify({
        etapa: item.etapa || null,
        acao: item.acao || null,
        modulo: item.modulo || null,
        motor: item.motor || null,
        intencao: item.intencao || null,
        detalhe: item.detalhe || null,
      });
      if (vistos.has(chave)) return;
      vistos.add(chave);
      trace.push(item);
    };
    (Array.isArray(intent._trace) ? intent._trace : []).forEach(add);
    (Array.isArray(resultado?.trace) ? resultado.trace : []).forEach(add);
    if (contextoAnterior || intent._contextoAplicado) {
      trace.push({
        etapa: 'contexto',
        acao: intent._contextoAplicado ? 'aplicado' : 'disponivel',
        intencao: contextoAnterior?.intencao || intent.intencao || null,
        detalhe: contextoAnterior ? `anterior=${contextoAnterior.intencao || 'desconhecido'}` : null,
      });
    }
    if (resultado?._sql_canonico_origem) {
      trace.push({
        etapa: 'sql_canonico',
        acao: resultado._sql_canonico_origem === 'whatsapp_all_reuso' ? 'reutilizado_adaptado_sx2_sx3' : 'definido_por_ia',
        modulo: this._moduloMonitorIntent(intent, resultado) || null,
        detalhe: `origem=${resultado._sql_canonico_origem}; empresa_origem=${resultado._sql_canonico_empresa_origem || 'n/a'}; escopo=${intent._escopoExecucao || 'single'}; parametros=${Array.isArray(resultado._sql_canonico_parametros) ? resultado._sql_canonico_parametros.length : 0}`,
      });
    }
    if (resultado?._diagnostico_tecnico) {
      const diag = resultado._diagnostico_tecnico;
      trace.push({
        etapa: 'diagnostico',
        acao: diag.codigo || resultado.subtipo || resultado.tipo || 'falha',
        modulo: this._moduloMonitorIntent(intent, resultado) || null,
        detalhe: [diag.titulo, diag.descricao, diag.acao_sistema].filter(Boolean).join(' | '),
      });
    }
    trace.push({
      etapa: 'finalizacao',
      acao: 'resposta',
      intencao: intent.intencao || null,
      detalhe: `escopo=${escopo || 'single'}; tipo=${resultado?.tipo || 'n/a'}; linhas=${Array.isArray(resultado?.rows) ? resultado.rows.length : 'n/a'}`,
    });
    return this._normalizarTraceIntent(trace);
  }

  _metaMonitorIntent(intent = {}, resultado = null) {
    const groupBy = this._groupByMonitorIntent(intent);
    const metricas = this._metricasMonitorIntent(intent);
    const origem = intent._contextoAplicado
      ? 'contexto da conversa'
      : (intent._provedor === 'deterministico' || intent._resolvidoLocalmente)
        ? 'motor local'
        : intent._provedor === 'escopo_dinamico'
          ? 'motor local'
          : intent._provedor === 'nenhum'
            ? 'nao reconhecida'
            : `IA externa (${intent._provedor})`;

    const trace = this._traceInterpretacao({ intent, resultado });
    return {
      origem,
      modulo: this._moduloMonitorIntent(intent, resultado),
      contexto_aplicado: !!intent._contextoAplicado,
      herdou_intencao: !!intent._herdouIntencao,
      herdou_periodo: !!intent._herdouPeriodo,
      herdou_filtros: !!intent._herdouFiltros,
      herdou_metricas: !!intent._herdouMetricas,
      periodo_mes_contexto: !!intent._periodoMesDoContexto,
      dimensao_detectada: intent._dimensaoDetectada || null,
      granularidade_detectada: intent._granularidadeDetectada || null,
      group_by: groupBy.length ? groupBy : null,
      agrupamento_composto: groupBy.length ? groupBy : null,
      agrupamento_composto_contexto: !!intent._agrupamentoCompostoDoContexto,
      metricas,
      trace,
      trace_resumo: this._resumoTraceIntent(trace),
    };
  }

  // [EXTRAIDO 13/08/2026] Corpo movido para modules/ai/interpretation-pipeline.js
  // (compartilhado com o canal protheus_whatsapp) — este metodo agora e um
  // wrapper fino que so repassa os mesmos parametros de sempre mais o que
  // antes vinha de `this` (channelId, tipoMensagem, this.log). Comportamento
  // observavel identico ao anterior; nenhuma logica de negocio mudou aqui.
  _registrarInterpretacao({ empresaId, sender, texto, intent, resultado, resposta, duracaoMs, timingJson = null, formatacaoCaminho = null, recebidoEm = null, pipelineMs = null, entregueMs = null }) {
    return interpretationPipeline.registrarInterpretacao({
      empresaId, sender, texto, intent, resultado, resposta, duracaoMs,
      timingJson, formatacaoCaminho, recebidoEm, pipelineMs, entregueMs,
      canalId: this._channelId,
      tipoMensagem: this._tipoMensagemAtual || 'texto',
      canalOrigem: this._tipoMensagemAtual === 'agendamento' ? 'agendamento' : 'whatsapp',
      onLog: (msg, nivel) => this.log(msg, nivel),
    });
  }

  _limparContextoTecnicoConversacional(sender) {
    this._clearLastIntent(sender);
    this._setSenderContext(sender, {
      pendingText: null,
      _chatHistory: [],
      _perguntaFilialPendente: false,
      _perguntaEntidadePendente: false,
      _opcoesEntidade: null,
      _intentPendente: null,
      _intentPendenteEmpresaId: null,
      _intentPendenteEmpresasAll: null,
      _glossarioDominioPendente: null,
    });
  }

  async _tentarResponderTurnoConversacionalDinamico({ texto, sender, empresaId, t0, timingCtx = null, recebidoEm = null } = {}) {
    const rota = conversationalTurnRouter.rotear(texto);
    if (!rota || rota.tipo === 'nenhum') return null;

    this._limparContextoTecnicoConversacional(sender);

    let resposta;
    let intent;
    let resultado;

    if (rota.tipo === 'acessos') {
      const resumo = accessSummary.responder(sender, { channelId: this._channelId });
      resposta = resumo.resposta;
      intent = {
        intencao: 'consulta_acessos_whatsapp',
        periodo: { tipo: 'nenhum' },
        filtros: {},
        confianca: 1,
        _provedor: 'roteador_conversacional',
        _resolvidoLocalmente: true,
        _mensagemOriginal: texto,
      };
      resultado = {
        tipo: 'dialogo',
        subtipo: 'acessos_whatsapp',
        mensagem: resposta,
        acessos_count: resumo.acessos.length,
      };
    } else if (rota.tipo === 'externo' && rota.categoria === 'clima' && !rota.local) {
      // Pergunta de clima sem cidade explicita: em vez de assumir uma cidade fixa (fallback
      // fixo removido de proposito, ver external-info-service.js), pede a cidade ou a
      // localizacao nativa do WhatsApp e guarda a pendencia para a proxima mensagem
      // (retomada em _responderClimaPendenteLocal).
      this._setSenderContext(sender, {
        _climaPendenteLocal: { categoria: rota.categoria, fontePreferida: rota.fontePreferida || null },
      });
      resposta = 'De qual cidade você quer saber o clima? Me diga o nome da cidade ou compartilhe sua localização (clipe 📎 → Localização).';
      intent = {
        intencao: 'consulta_externa_clima_pendente',
        periodo: { tipo: 'nenhum' },
        filtros: {},
        confianca: 1,
        _provedor: 'roteador_conversacional',
        _resolvidoLocalmente: true,
        _mensagemOriginal: texto,
      };
      resultado = {
        tipo: 'dialogo',
        subtipo: 'consulta_externa_clima_pendente',
        mensagem: resposta,
      };
    } else if (rota.tipo === 'externo') {
      const consulta = await externalInfoService.consultar(rota);
      resposta = consulta.resposta;
      intent = {
        intencao: `consulta_externa_${rota.categoria}`,
        periodo: { tipo: 'nenhum' },
        filtros: rota.local ? { local: rota.local } : {},
        confianca: 1,
        _provedor: consulta.resultado?.fonteId || 'fonte_online',
        _resolvidoLocalmente: true,
        _mensagemOriginal: texto,
        _rotaConversacional: rota,
      };
      resultado = {
        tipo: consulta.ok ? 'dialogo' : 'erro',
        subtipo: `consulta_externa_${rota.categoria}`,
        mensagem: resposta,
        fonte_usada: consulta.resultado?.fonte || null,
        fonte_solicitada: rota.fontePreferida || null,
        data_informacao: consulta.resultado?.dataInformacao || null,
        erros_fontes: consulta.erros || [],
      };
    } else {
      return null;
    }

    const agora = Date.now();
    const pipelineMs = recebidoEm ? (agora - new Date(recebidoEm).getTime()) : (agora - t0);
    const logId = this._registrarInterpretacao({
      empresaId,
      sender,
      texto,
      intent,
      resultado,
      resposta,
      duracaoMs: agora - t0,
      recebidoEm,
      pipelineMs,
    });
    if (timingCtx) {
      timingCtx.logId = logId;
      timingCtx.recebidoEm = recebidoEm;
    }
    this.log(`💬 Turno conversacional dinamico: ${rota.tipo}${rota.categoria ? `/${rota.categoria}` : ''}`, 'info');
    return resposta;
  }

  async _responderDialogoComIA({ empresaId, sender, texto, dialogo, t0 }) {
    let resposta = dialogo.resposta;
    let provedor = 'dialogo';
    let erros = [];

    try {
      const ai = await conversationService.responder(texto, empresaId);
      if (ai.ok && ai.resposta) {
        resposta = ai.resposta;
        provedor = ai.provedor || 'ia_dialogo';
      } else {
        erros = ai.erros || [];
      }
    } catch (err) {
      erros = [{ provedor: 'conversation', erro: err.message }];
    }

    if (erros.length) {
      this.log(`Dialogo IA indisponivel, usando fallback local: ${erros.map(e => `${e.provedor}: ${e.erro}`).join(' | ')}`, 'warning');
    }

    this._registrarInterpretacao({
      empresaId,
      sender,
      texto,
      intent: {
        intencao: 'dialogo_conversacional',
        periodo: { tipo: 'nenhum' },
        filtros: {},
        confianca: provedor === 'dialogo' ? 1 : 0.95,
        _provedor: provedor,
        _dialogo_id: dialogo.dialogo_id,
        _dialogo_ia: provedor !== 'dialogo',
        _erros: erros,
      },
      resultado: { tipo: 'dialogo', mensagem: resposta, provedor },
      resposta,
      duracaoMs: Date.now() - t0,
    });
    return resposta;
  }

  async _responderFilialPendente(sender, texto, empresaIdPadrao, t0) {
    const ctx = this._getSenderContext(sender);
    if (!ctx?._perguntaFilialPendente || !ctx?._intentPendente) return null;

    if (_textoCancelaPendente(texto)) {
      this._setSenderContext(sender, { _perguntaFilialPendente: false, _intentPendente: null, _intentPendenteEmpresaId: null });
      return 'Consulta anterior cancelada. Pode enviar a nova pergunta.';
    }
    if (_textoPareceNovaConsulta(texto)) {
      this._setSenderContext(sender, { _perguntaFilialPendente: false, _intentPendente: null, _intentPendenteEmpresaId: null });
      return null;
    }

    const empresaCandidata = ctx._intentPendenteEmpresaId
      || (ctx.empresaId && ctx.empresaId !== '__all__' ? ctx.empresaId : null)
      || empresaIdPadrao
      || this._empresaId;
    const empresaPendente = Number(empresaCandidata);
    if (!Number.isFinite(empresaPendente) || empresaPendente <= 0) return null;
    const filialParsed = _parsearRespostaFilial(texto);
    const intentPendente = {
      ...ctx._intentPendente,
      filtros: { ...(ctx._intentPendente.filtros || {}), filial: filialParsed },
    };

    this._setSenderContext(sender, {
      _perguntaFilialPendente: false,
      _intentPendente: null,
      _intentPendenteEmpresaId: null,
    });

    const resultadoPendente = await intentRouter.rotear(intentPendente, empresaPendente);
    const respostaFilialFinal = resultadoPendente.resposta_direta
      || 'Não encontrei dados para essa consulta.';

    this._registrarInterpretacao({
      empresaId: empresaPendente,
      sender,
      texto,
      intent: intentPendente,
      resultado: resultadoPendente,
      resposta: respostaFilialFinal,
      duracaoMs: Date.now() - t0,
    });

    return respostaFilialFinal;
  }

  // Responde ao pedido "mostre o SQL usado" buscando a ultima interpretacao com SQL
  // gerado entre as empresas autorizadas para este sender neste canal. Memoriza o id
  // do registro no contexto do sender para servir de ancora ao fluxo de reporte de erro
  // (usuario pode, na sequencia, dizer o que estava errado naquele SQL especifico).
  _responderSqlUsado(sender) {
    const interpretationLog = require('../ai/interpretation-log');
    const numeroWa = this._normalizarNumeroWa(sender);
    const empresasDoSender = this._channelId
      ? channelStore.listarEmpresasDoCanal(this._channelId).filter(e => channelStore.senderAutorizadoEmpresa(e.empresa_id, sender))
      : [{ empresa_id: this._empresaId }];
    let registro = null;
    for (const emp of empresasDoSender) {
      const candidato = interpretationLog.obterUltimaComSqlPorSender(emp.empresa_id, numeroWa);
      if (candidato && (!registro || candidato.criado_em > registro.criado_em)) registro = candidato;
    }
    if (!registro) {
      return 'Não encontrei nenhuma consulta recente sua com SQL registrado.';
    }
    this._setSenderContext(sender, { _ultimoSqlLogId: registro.id, _ultimoSqlEmpresaId: registro.empresa_id });
    const sql = registro.sql_final_executado || registro.sql_gerado || '(SQL não registrado)';
    const sqlTrim = sql.length > 3000 ? `${sql.slice(0, 3000)}\n... (truncado)` : sql;
    return `📋 *SQL usado na sua última consulta:*\n\n_"${registro.texto_original}"_\n\n\`\`\`${sqlTrim}\`\`\`\n\nSe identificar algo errado, me diga o que deveria ser diferente e eu registro para análise técnica.`;
  }

  // Heuristica curta para detectar que o usuario esta contestando o resultado da
  // ultima consulta (nao pedindo uma nova). So dispara se houver uma interpretacao
  // recente com SQL para ancorar o dialogo — senao segue o fluxo normal.
  _textoPareceReporteDeErro(texto) {
    const t = String(texto || '')
      .normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
    return /\b(esta|veio|ficou|deu|parece|ta|tah)\s+errad[oa]\b|\bnao\s+esta\s+corret[oa]\b|\berro\s+n[ao]\s+(valor|calculo|sql)\b|\bdeveria\s+(ser|considerar|filtrar|trazer)\b|\bacho\s+que\s+(esta|tem|ta)\s+errad[oa]\b|\bvalor\s+(esta|ta)\s+(diferente|estranho)\b|\bnao\s+confere\b|\bnao\s+bate\b|\bisso\s+(esta|ta)\s+errado\b/.test(t);
  }

  async _iniciarDialogoFeedback(sender, texto) {
    const JANELA_ANCORAGEM_MS = 30 * 60 * 1000; // so ancora em consulta dos ultimos 30 minutos
    const interpretationLog = require('../ai/interpretation-log');
    const numeroWa = this._normalizarNumeroWa(sender);
    const ctxAtual = this._getSenderContext(sender) || {};
    let registro = ctxAtual._ultimoSqlLogId ? interpretationLog.obterPorId(ctxAtual._ultimoSqlLogId, ctxAtual._ultimoSqlEmpresaId) : null;
    if (!registro) {
      const empresasDoSender = this._channelId
        ? channelStore.listarEmpresasDoCanal(this._channelId).filter(e => channelStore.senderAutorizadoEmpresa(e.empresa_id, sender))
        : [{ empresa_id: this._empresaId }];
      for (const emp of empresasDoSender) {
        const candidato = interpretationLog.obterUltimaComSqlPorSender(emp.empresa_id, numeroWa);
        if (candidato && (!registro || candidato.criado_em > registro.criado_em)) registro = candidato;
      }
    }
    if (!registro) return null; // sem consulta recente para ancorar — segue fluxo normal
    // criado_em pode vir sem timezone explicito (ex: edicao manual/migracao) — forca UTC quando
    // o formato nao tiver "Z"/offset, para nao calcular idade negativa e ancorar indevidamente.
    const criadoEmIso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(String(registro.criado_em || ''))
      ? registro.criado_em
      : `${String(registro.criado_em || '').replace(' ', 'T')}Z`;
    const idadeMs = Date.now() - new Date(criadoEmIso).getTime();
    if (!Number.isFinite(idadeMs) || idadeMs < 0 || idadeMs > JANELA_ANCORAGEM_MS) return null; // consulta velha/invalida — nao ancora, segue fluxo normal
    this._bloquearExecutionLogRecenteParaCache(registro.empresa_id, numeroWa);

    const specFeedbackDialog = require('../erp/core/spec-feedback-dialog');
    const sql = registro.sql_final_executado || registro.sql_gerado || '';
    const historico = [{ papel: 'usuario', texto }];
    let resultado;
    try {
      resultado = await specFeedbackDialog.processarTurno({
        empresaId: registro.empresa_id,
        perguntaOriginal: registro.texto_original,
        sqlGerado: sql,
        modulo: registro.modulo || registro.intencao,
        historico,
      });
    } catch (e) {
      this.log(`[FeedbackDialog] Falha ao iniciar dialogo: ${e.message}`, 'error');
      return null;
    }
    if (resultado.tipo === 'fechamento') {
      const mensagemConfirmacao = specFeedbackDialog.montarMensagemConfirmacao(resultado);
      historico.push({ papel: 'ia', texto: mensagemConfirmacao });
      this._setSenderContext(sender, {
        _feedbackSession: {
          interpretationLogId: registro.id,
          empresaId: registro.empresa_id,
          numeroWa,
          perguntaOriginal: registro.texto_original,
          sqlGerado: sql,
          modulo: registro.modulo || registro.intencao,
          historico,
          propostaPendenteConfirmacao: {
            fragmento: resultado.fragmento,
            diagnostico: resultado.diagnostico,
            textoProposto: resultado.texto_proposto,
          },
        },
      });
      return mensagemConfirmacao;
    }
    historico.push({ papel: 'ia', texto: resultado.mensagem });
    this._setSenderContext(sender, {
      _feedbackSession: {
        interpretationLogId: registro.id,
        empresaId: registro.empresa_id,
        numeroWa,
        perguntaOriginal: registro.texto_original,
        sqlGerado: sql,
        modulo: registro.modulo || registro.intencao,
        historico,
      },
    });
    return resultado.mensagem;
  }

  async _conduzirDialogoFeedback(sender, texto, sessao) {
    const specFeedbackDialog = require('../erp/core/spec-feedback-dialog');

    if (sessao.propostaPendenteConfirmacao) {
      const historicoConfirmacao = [...sessao.historico, { papel: 'usuario', texto }];
      if (specFeedbackDialog.textoConfirmaProposta(texto)) {
        specFeedbackDialog.registrarProposta({
          empresaId: sessao.empresaId,
          numeroWa: sessao.numeroWa,
          interpretationLogId: sessao.interpretationLogId,
          perguntaOriginal: sessao.perguntaOriginal,
          sqlGerado: sessao.sqlGerado,
          observacaoUsuario: historicoConfirmacao.filter(h => h.papel === 'usuario').map(h => h.texto).join(' | '),
          fragmento: sessao.propostaPendenteConfirmacao.fragmento,
          diagnostico: sessao.propostaPendenteConfirmacao.diagnostico,
          textoProposto: sessao.propostaPendenteConfirmacao.textoProposto,
          historico: historicoConfirmacao,
        });
        this._setSenderContext(sender, { _feedbackSession: null });
        return 'Perfeito, registrei essa correção para revisão técnica do administrador.';
      }
      if (specFeedbackDialog.textoRecusaProposta(texto)) {
        const resposta = 'Certo. Me diga o que ainda não está correto para eu ajustar a proposta antes de registrar.';
        historicoConfirmacao.push({ papel: 'ia', texto: resposta });
        this._setSenderContext(sender, {
          _feedbackSession: { ...sessao, historico: historicoConfirmacao, propostaPendenteConfirmacao: null },
        });
        return resposta;
      }
      this._setSenderContext(sender, {
        _feedbackSession: { ...sessao, historico: historicoConfirmacao, propostaPendenteConfirmacao: null },
      });
      return await this._conduzirDialogoFeedback(sender, texto, this._getSenderContext(sender)._feedbackSession);
    }

    const historico = [...sessao.historico, { papel: 'usuario', texto }];
    let resultado;
    try {
      resultado = await specFeedbackDialog.processarTurno({
        empresaId: sessao.empresaId,
        perguntaOriginal: sessao.perguntaOriginal,
        sqlGerado: sessao.sqlGerado,
        modulo: sessao.modulo,
        historico,
      });
    } catch (e) {
      this.log(`[FeedbackDialog] Falha ao continuar dialogo: ${e.message}`, 'error');
      this._setSenderContext(sender, { _feedbackSession: null });
      return 'Tive um problema para continuar essa análise. Pode repetir o que estava errado?';
    }
    if (resultado.tipo === 'abandono') {
      // Usuario mudou de assunto: encerra a sessao de feedback silenciosamente e
      // reprocessa a mensagem atual pelo pipeline normal de consulta.
      this._setSenderContext(sender, { _feedbackSession: null });
      return await this._pipeline(texto, sender, {});
    }
    if (resultado.tipo === 'fechamento') {
      const mensagemConfirmacao = specFeedbackDialog.montarMensagemConfirmacao(resultado);
      historico.push({ papel: 'ia', texto: mensagemConfirmacao });
      this._setSenderContext(sender, {
        _feedbackSession: {
          ...sessao,
          historico,
          propostaPendenteConfirmacao: {
            fragmento: resultado.fragmento,
            diagnostico: resultado.diagnostico,
            textoProposto: resultado.texto_proposto,
          },
        },
      });
      return mensagemConfirmacao;
    }
    historico.push({ papel: 'ia', texto: resultado.mensagem });
    this._setSenderContext(sender, { _feedbackSession: { ...sessao, historico } });
    return resultado.mensagem;
  }

  async _responderEntidadePendente(sender, texto, empresaIdPadrao, t0) {
    const ctx = this._getSenderContext(sender);
    if (!ctx?._perguntaEntidadePendente || !ctx?._intentPendente || !Array.isArray(ctx._opcoesEntidade)) return null;

    if (_textoCancelaPendente(texto)) {
      this._setSenderContext(sender, { _perguntaEntidadePendente: false, _opcoesEntidade: null, _intentPendente: null, _intentPendenteEmpresaId: null, _intentPendenteEmpresasAll: null });
      return 'Escolha anterior cancelada. Pode enviar a nova pergunta.';
    }
    if (_textoPareceNovaConsulta(texto)) {
      this._setSenderContext(sender, { _perguntaEntidadePendente: false, _opcoesEntidade: null, _intentPendente: null, _intentPendenteEmpresaId: null, _intentPendenteEmpresasAll: null });
      return null;
    }

    const idx = parseInt(String(texto || '').trim(), 10) - 1;
    const totalOpcoes = ctx._opcoesEntidade.length;
    let escolhida;
    if (idx === totalOpcoes) {
      // Usuário escolheu "Todos" — usa o código base sem loja para consultar todos os registros
      const base = ctx._opcoesEntidade[0];
      escolhida = { ...base, loja: null, _todos: true, nome: `${base.nome} (todos)` };
    } else {
      escolhida = ctx._opcoesEntidade[idx];
    }
    if (!escolhida) {
      const msgOpcaoInvalida = `Não consegui identificar a opção. Responda com um número de 1 a ${totalOpcoes + 1}.`;
      const empresaCandOpcInv = Number(ctx._intentPendenteEmpresaId || (ctx.empresaId && ctx.empresaId !== '__all__' ? ctx.empresaId : null) || empresaIdPadrao || this._empresaId);
      if (Number.isFinite(empresaCandOpcInv) && empresaCandOpcInv > 0) {
        this._registrarInterpretacao({
          empresaId: empresaCandOpcInv,
          sender,
          texto,
          intent: ctx._intentPendente || {},
          resultado: { tipo: 'erro', subtipo: 'opcao_invalida', resposta_direta: msgOpcaoInvalida },
          resposta: msgOpcaoInvalida,
          duracaoMs: Date.now() - t0,
        });
      }
      return msgOpcaoInvalida;
    }

    const empresaCandidata = ctx._intentPendenteEmpresaId
      || (ctx.empresaId && ctx.empresaId !== '__all__' ? ctx.empresaId : null)
      || empresaIdPadrao
      || this._empresaId;
    const empresaPendente = Number(empresaCandidata);
    if (!Number.isFinite(empresaPendente) || empresaPendente <= 0) return null;

    const tipoEscolhida = String(escolhida?.tipo || '').trim().toLowerCase();
    const filtrosPendentes = ctx._intentPendente?.filtros || {};
    const explicitosPendentes = ctx._intentPendente?._filtroEntidadeExplicitaMensagem || {};
    const termoBuscaOriginal = String(
      escolhida?.termoBusca
      || explicitosPendentes[tipoEscolhida]
      || filtrosPendentes[tipoEscolhida]
      || ''
    ).trim();
    const escolhidaResolvida = termoBuscaOriginal
      ? { ...escolhida, termoBusca: termoBuscaOriginal, texto: termoBuscaOriginal }
      : escolhida;

    const entidadesPendentes = Array.isArray(ctx._intentPendente._entidadesResolvidas)
      ? ctx._intentPendente._entidadesResolvidas
      : [];
    const entidadesAtualizadas = [
      ...entidadesPendentes.filter(e => !tipoEscolhida || String(e?.tipo || '').trim().toLowerCase() !== tipoEscolhida),
      escolhidaResolvida,
    ];

    const intentPendente = {
      ...ctx._intentPendente,
      _entidadesResolvidas: entidadesAtualizadas,
      _entidadeEscolhidaManualmente: true,
    };

    this._setSenderContext(sender, {
      _perguntaEntidadePendente: false,
      _opcoesEntidade: null,
      _intentPendente: null,
      _intentPendenteEmpresaId: null,
      _intentPendenteEmpresasAll: null,
    });

    // Multi-empresa: se a disambiguação foi disparada durante _pipelineAll (todas as empresas),
    // reprocessa para cada empresa e combina as respostas — garante que todas as empresas
    // sejam consultadas, não só aquela que disparou a pergunta de entidade.
    const empresasAll = ctx._intentPendenteEmpresasAll;
    if (Array.isArray(empresasAll) && empresasAll.length > 1) {
      const respostasEmpresa = [];
      for (const emp of empresasAll) {
        try {
          const _historicoEmp = this._buildHistoricoResumido(sender, emp.empresa_id, this._historicoTurnosConfig(emp.empresa_id));
          const intentEmpresa = {
            ...intentPendente,
            _mensagemOriginal: intentPendente._mensagemOriginal || texto,
            _remetente: sender,
            _escopoExecucao: 'whatsapp_all',
            _historicoResumido: _historicoEmp,
          };
          const resEmp = await intentRouter.rotear(intentEmpresa, emp.empresa_id);
          this._logResultadoIntent({ intent: intentEmpresa, resultado: resEmp, escopo: 'pendente_all' });
          const respostaEmpComRodape = resEmp.resposta_direta
            ? resEmp.resposta_direta + (resEmp.tipo === 'sucesso_ai_sql' ? responseFormatter.rodapeFiltroSeguranca(resEmp._entidadesResolvidas) : '')
            : '';
          this._registrarInterpretacao({
            empresaId: emp.empresa_id, sender, texto: intentPendente._mensagemOriginal || texto,
            intent: intentEmpresa, resultado: resEmp,
            resposta: respostaEmpComRodape || 'Não encontrei dados.',
            duracaoMs: resEmp.duracao_ms ?? (Date.now() - t0),
          });
          if (resEmp.tipo !== 'erro' && resEmp.tipo !== 'desconhecido' && intentEmpresa.intencao !== 'desconhecido') {
            this._saveLastIntent(sender, intentEmpresa, emp.empresa_id);
          }
          if (resEmp.tipo !== 'erro' && resEmp.tipo !== 'pergunta_entidade' && respostaEmpComRodape) {
            respostasEmpresa.push({
              empresaId: emp.empresa_id,
              nome: emp.nome || `Empresa #${emp.empresa_id}`,
              resposta: respostaEmpComRodape,
              resultado: resEmp,
              rows: resEmp.rows || [],
            });
          }
        } catch (err) {
          this.log(`[_responderEntidadePendente] Empresa #${emp.empresa_id} falhou: ${err.message}`, 'warning');
        }
      }
      // Salva no escopo __all__ para que o próximo turno (_pipelineAll) encontre
      // _entidadesResolvidasPorEmpresa e substitua o placeholder corretamente em cada empresa.
      if (Array.isArray(intentPendente._entidadesResolvidas) && intentPendente._entidadesResolvidas.length) {
        const entidadesResolvidasPorEmpresa = {};
        for (const emp of empresasAll) {
          entidadesResolvidasPorEmpresa[String(emp.empresa_id)] = intentPendente._entidadesResolvidas;
        }
        const intentAll = {
          ...intentPendente,
          _escopoExecucao: 'whatsapp_all',
          _entidadesResolvidasPorEmpresa: entidadesResolvidasPorEmpresa,
        };
        this._saveLastIntent(sender, intentAll, '__all__');
      }
      if (!respostasEmpresa.length) return 'Não encontrei dados para essa consulta.';
      const respostaFinal = respostasEmpresa.map(r => `*${r.nome}*\n${r.resposta}`).join('\n\n');
      const empresaLogId = this._empresaConsolidadoId(empresasAll, empresasAll);
      const sqlConsolidado = respostasEmpresa
        .filter(r => r.resultado?.sql_gerado)
        .map(r => `-- ${r.nome}\n${r.resultado.sql_gerado}`)
        .join('\n\n') || null;
      const audPrimeiro = respostasEmpresa[0]?.resultado?._sql_auditoria || {};
      this._registrarInterpretacao({
        empresaId: empresaLogId,
        sender,
        texto: intentPendente._mensagemOriginal || texto,
        intent: {
          ...intentPendente,
          _escopoExecucao: 'whatsapp_all',
        },
        resultado: {
          tipo: 'sucesso_ai_sql',
          rows: respostasEmpresa.flatMap(r => r.rows || []),
          sql_gerado: sqlConsolidado,
          _sql_auditoria: {
            handler: 'whatsapp_all',
            origem: 'consolidado_multiempresa_entidade_pendente',
            prompt_system: audPrimeiro.prompt_system || null,
            prompt_user: audPrimeiro.prompt_user || null,
            empresas_tentadas: empresasAll.map(e => e.nome || `Empresa #${e.empresa_id}`),
            empresas: respostasEmpresa.map(r => ({
              empresa_id: r.empresaId,
              empresa_nome: r.nome,
              sql_gerado: r.resultado?.sql_gerado || null,
              sql_ia_bruto: r.resultado?._sql_auditoria?.sql_ia_bruto || null,
              sql_final_executado: r.resultado?._sql_auditoria?.sql_final_executado || r.resultado?.sql_gerado || null,
              sql_canonico_adaptado: r.resultado?._sql_canonico || null,
              rows_count: (r.rows || []).length,
            })),
          },
          _pipeline_origem: 'consolidado_entidade_pendente',
        },
        resposta: respostaFinal,
        duracaoMs: Date.now() - t0,
      });
      return respostaFinal;
    }

    const resultado = await intentRouter.rotear(intentPendente, empresaPendente);
    this._logResultadoIntent({ intent: intentPendente, resultado, escopo: 'pendente' });
    const resposta = (resultado.resposta_direta || 'Não encontrei dados para essa consulta.')
      + (resultado.tipo === 'sucesso_ai_sql' ? responseFormatter.rodapeFiltroSeguranca(resultado._entidadesResolvidas) : '');
    if (resultado.tipo !== 'erro' && resultado.tipo !== 'desconhecido' && intentPendente.intencao !== 'desconhecido') {
      this._saveLastIntent(sender, intentPendente, empresaPendente);
    }
    this._registrarInterpretacao({
      empresaId: empresaPendente,
      sender,
      texto: intentPendente._mensagemOriginal || texto,
      intent: intentPendente,
      resultado,
      resposta,
      duracaoMs: resultado.duracao_ms ?? (Date.now() - t0),
    });
    return resposta;
  }

  // Item 6 do glossario analitico: quando o sistema pergunta "sobre qual dado — Faturamento,
  // Compras, ..." (glossario nao sabe o dominio de um termo tecnico como "markup"), a resposta
  // curta do usuario ("Vendas", "Compras") precisa ser entendida como a resposta aquela
  // pergunta, nao como uma consulta nova e solta.
  //
  // Diferente de _responderFilialPendente/_responderEntidadePendente (que aplicam
  // _textoPareceNovaConsulta ANTES de interpretar a resposta), aqui a ordem e invertida:
  // "vendas"/"compras"/"financeiro" SAO justamente palavras que _textoPareceNovaConsulta
  // reconhece como "sinal de nova consulta" — se checassemos isso primeiro, a resposta esperada
  // seria descartada por engano. Por isso primeiro tenta reconhecer um dominio valido
  // (extrairDominioExplicito, o mesmo mecanismo que gerou a pergunta) e so trata como "nova
  // consulta"/dominio invalido se isso falhar.
  //
  // Nao tenta retomar a execucao tecnica de onde parou (spec/plano especifico do modulo) —
  // isso exigiria serializar objetos nao serializaveis. Em vez disso, remonta a pergunta
  // original como TEXTO com o dominio anexado e reprocessa do zero pelo pipeline normal
  // (intentService.classificar + intentRouter.rotear), que ja resolve modulo/spec sozinho.
  async _responderGlossarioDominioPendente(sender, texto, empresaIdPadrao, t0) {
    const ctx = this._getSenderContext(sender);
    const pendente = ctx?._glossarioDominioPendente;
    if (!pendente) return null;

    if (_textoCancelaPendente(texto)) {
      this._setSenderContext(sender, { _glossarioDominioPendente: null });
      return 'Consulta anterior cancelada. Pode enviar a nova pergunta.';
    }

    const dominio = analyticGlossaryResolver.extrairDominioExplicito(texto);
    if (!dominio) {
      if (_textoPareceNovaConsulta(texto)) {
        this._setSenderContext(sender, { _glossarioDominioPendente: null });
        return null; // deixa o pipeline normal tratar como consulta nova
      }
      const opcoes = 'Faturamento/Vendas, Compras, Financeiro (contas a pagar/receber), Fluxo de Caixa, Comissão, Estoque';
      return `Não reconheci esse domínio. Escolha uma das opções: ${opcoes}.`;
    }

    this._setSenderContext(sender, { _glossarioDominioPendente: null });

    const empresaPendente = Number(empresaIdPadrao || this._empresaId);
    if (!Number.isFinite(empresaPendente) || empresaPendente <= 0) return null;

    // Remonta a pergunta original com o dominio confirmado anexado — extrairDominioExplicito()
    // ja reconhece esse texto reconstruido normalmente no reprocessamento (mesma taxonomia).
    const mensagemEnriquecida = `${pendente.mensagemOriginal} (${dominio.labels.join(' e ')})`;

    let intentReprocessado;
    try {
      intentReprocessado = await intentService.classificar(mensagemEnriquecida, empresaPendente);
    } catch (e) {
      this.log(`[_responderGlossarioDominioPendente] Falha ao reclassificar: ${e.message}`, 'warning');
      return 'Não consegui processar essa consulta agora. Tente reformular a pergunta completa novamente.';
    }

    const resultado = await intentRouter.rotear(intentReprocessado, empresaPendente);
    this._logResultadoIntent({ intent: intentReprocessado, resultado, escopo: 'pendente' });
    const resposta = resultado.resposta_direta || resultado.mensagem || 'Não encontrei dados para essa consulta.';

    if (resultado.tipo !== 'erro' && resultado.tipo !== 'desconhecido' && intentReprocessado.intencao !== 'desconhecido') {
      this._saveLastIntent(sender, intentReprocessado, empresaPendente);
    }
    this._registrarInterpretacao({
      empresaId: empresaPendente,
      sender,
      texto: mensagemEnriquecida,
      intent: intentReprocessado,
      resultado,
      resposta,
      duracaoMs: Date.now() - t0,
    });
    return resposta;
  }

  // Retomada da pendencia "clima sem cidade" (ver _tentarResponderTurnoConversacionalDinamico,
  // ramo rota.categoria === 'clima' && !rota.local): a proxima mensagem do remetente e
  // interpretada como a cidade, OU, se for uma mensagem de localizacao nativa do WhatsApp
  // (msg.type === 'location'), usa as coordenadas diretas — mais precisas que geocodificar
  // um nome digitado e imune a erro de geocoder com sufixo de UF.
  async _responderClimaPendenteLocal(sender, texto, msg, empresaIdPadrao, t0) {
    const ctx = this._getSenderContext(sender);
    const pendente = ctx?._climaPendenteLocal;
    if (!pendente) return null;

    if (_textoCancelaPendente(texto)) {
      this._setSenderContext(sender, { _climaPendenteLocal: null });
      return 'Consulta de clima cancelada. Pode enviar uma nova pergunta.';
    }

    let rotaResolvida = null;
    if (msg?.type === 'location' && msg.location) {
      rotaResolvida = {
        categoria: pendente.categoria,
        fontePreferida: pendente.fontePreferida,
        latitude: msg.location.latitude,
        longitude: msg.location.longitude,
      };
    } else {
      if (!String(texto || '').trim()) return null;
      if (_textoPareceNovaConsulta(texto)) {
        this._setSenderContext(sender, { _climaPendenteLocal: null });
        return null; // deixa o pipeline normal tratar como consulta nova
      }
      // Mesma limpeza aplicada quando a cidade vem junto da pergunta original (ex: "clima
      // em Cuiaba - MT") — sem isso, responder so "Cuiaba - MT" na pendencia falha no
      // geocoder por causa do sufixo de UF, que aqui nao passa pela extracao com "em/de/para".
      const cidade = conversationalTurnRouter.limparNomeLocal(texto);
      if (!cidade) return null;
      rotaResolvida = { categoria: pendente.categoria, fontePreferida: pendente.fontePreferida, local: cidade };
    }

    this._setSenderContext(sender, { _climaPendenteLocal: null });

    const empresaPendente = Number(empresaIdPadrao || this._empresaId);
    const consulta = await externalInfoService.consultar(rotaResolvida);
    const resposta = consulta.resposta;
    const intent = {
      intencao: `consulta_externa_${rotaResolvida.categoria}`,
      periodo: { tipo: 'nenhum' },
      filtros: rotaResolvida.local ? { local: rotaResolvida.local } : {},
      confianca: 1,
      _provedor: consulta.resultado?.fonteId || 'fonte_online',
      _resolvidoLocalmente: true,
      _mensagemOriginal: texto,
      _rotaConversacional: rotaResolvida,
    };
    const resultado = {
      tipo: consulta.ok ? 'dialogo' : 'erro',
      subtipo: `consulta_externa_${rotaResolvida.categoria}`,
      mensagem: resposta,
      fonte_usada: consulta.resultado?.fonte || null,
      fonte_solicitada: rotaResolvida.fontePreferida || null,
      data_informacao: consulta.resultado?.dataInformacao || null,
      erros_fontes: consulta.erros || [],
    };
    this._registrarInterpretacao({
      empresaId: empresaPendente,
      sender,
      texto,
      intent,
      resultado,
      resposta,
      duracaoMs: Date.now() - t0,
    });
    return resposta;
  }

  async _resolverSender(msg) {
    const raw = msg.from;
    const candidatos = [raw, msg.author];

    try {
      const contact = await msg.getContact();
      candidatos.push(
        contact?.number,
        contact?.id?._serialized
      );
    } catch (err) {
      this.log(`Nao foi possivel resolver contato do remetente: ${err.message}`, 'warning');
    }

    const rawLid = String(raw || '').includes('@lid') ? this._normalizarNumeroWa(raw) : '';
    const normalizados = candidatos
      .filter(Boolean)
      .map(v => {
        const valor = String(v);
        if (valor.includes('@')) return valor;
        const digitos = valor.replace(/\D/g, '');
        if (!digitos) return '';
        if (rawLid && digitos === rawLid) return `${digitos}@lid`;
        return `${digitos}@c.us`;
      })
      .filter(v => this._normalizarNumeroWa(v));

    const resolvido = normalizados.find(v => !String(v).includes('@lid')) || normalizados[0] || raw;
    if (resolvido !== raw) this.log(`Remetente resolvido: ${raw} -> ${resolvido}`, 'info');
    return resolvido;
  }

  // Número compartilhado: não deu para gravar o dono da mensagem no banco (depois das tentativas).
  // O IA Command responde como sempre; o erro fica no monitor (caso raro de resposta em dobro).
  _falhaDecisaoTalk(err) {
    this.log(`IA Talk: não foi possível gravar o dono da mensagem (${err?.message || 'erro'}); respondendo como sempre. Confira o banco do IA Command.`, 'error');
  }

  // ── Recebimento de mensagens ─────────────────────────────────────────────────

  async _handleMessage(msg) {
    if (msg.fromMe) {
      this.log('Mensagem propria ignorada.', 'info');
      return;
    }

    const msgId = msg.id?._serialized || msg.id?.id || '';
    if (msgId && this._processedMessageIds.has(msgId)) {
      this.log(`Mensagem duplicada ignorada: ${msgId}`, 'info');
      return;
    }

    const msgTs = Number(msg.timestamp || 0);
    if (msgTs && this._acceptMessagesAfterTs && msgTs < this._acceptMessagesAfterTs) {
      const idadeSeg = Math.max(0, Math.floor(Date.now() / 1000) - msgTs);
      this.logLocal(`Mensagem antiga ignorada apos sincronizacao (${idadeSeg}s): ${msgId || 'sem-id'}`);
      return;
    }

    if (msgId) {
      this._processedMessageIds.add(msgId);
      this._processedMessageOrder.push(msgId);
      while (this._processedMessageOrder.length > 1000) {
        const antigo = this._processedMessageOrder.shift();
        this._processedMessageIds.delete(antigo);
      }
    }

    const senderRaw = msg.from;
    const tipo   = msg.type;

    // Notificações internas do WhatsApp — invisíveis ao usuário, sem ação necessária
    if (tipo === 'e2e_notification' || tipo === 'notification_template' || tipo === 'protocol') return;

    const sender = await this._resolverSender(msg);

    this._msgCount++;
    // ID final da mensagem (msg.id.id): o IA Talk registra o mesmo no Terminal dele, para conferir que os
    // dois aparelhos recebem o mesmo identificador (número compartilhado).
    const idDecisao = msg.id?.id ? String(msg.id.id) : null;
    this.log(`━━ Mensagem #${this._msgCount} — tipo: ${tipo} | de: ${this._contatoParaLog(sender)}${idDecisao ? ` | id …${idDecisao.slice(-6)}` : ''}`, 'info');

    if (!this._isSenderAuthorized(sender)) {
      // IA Talk (número compartilhado): com a chave do canal ligada, quem não é autorizado fica
      // com o atendimento do Talk, sem o aviso abaixo — mas só com o recibo do Talk para esta
      // mensagem (até 8 s). Chave desligada, Talk sem recibo ou erro: como sempre.
      if (talkCompartilhado.repassarNaoAutorizado(this._channelId, sender)) {
        if (idDecisao && await talkCompartilhado.aguardarRecibo(this._channelId, sender, idDecisao, { naoAutorizado: true, aoFalhar: (e) => this._falhaDecisaoTalk(e) })) {
          this.log(`Numero nao autorizado deixado para o IA Talk (sem resposta): ${this._contatoParaLog(sender)}`, 'info');
          return;
        }
        this.log(`IA Talk sem recibo desta mensagem: respondendo como sempre (${this._contatoParaLog(sender)}).`, 'warning');
      }
      let donoAssistente = false;
      if (idDecisao && talkCompartilhado.chaveAtiva(this._channelId)) {
        const r = await talkCompartilhado.registrarDono(this._channelId, sender, idDecisao, 'assistente', { naoAutorizado: true });
        if (r.dono === 'talk') return;
        if (!r.dono) this._falhaDecisaoTalk(r.erro);
        donoAssistente = r.dono === 'assistente';
      }
      this.log(`Numero nao autorizado para empresa #${this._empresaId}: ${sender}`, 'warning');
      try {
        const chat = await msg.getChat();
        await chat.sendMessage(messageTemplates.render(this._empresaId, 'numero_nao_autorizado', {
          numero: this._normalizarNumeroWa(sender),
          canal_nome: this._channelName || '',
        }));
        // Aviso saiu: o Talk não assume mais esta mensagem (sem isso, assume depois de alguns minutos).
        if (donoAssistente) talkCompartilhado.marcarRespondida(this._channelId, sender, idDecisao);
      } catch (_) {}
      return;
    }

    // IA Talk (número compartilhado): autorizado que escreveu "atendente" ou que já está em
    // atendimento humano. null = seguir normal (chave desligada, erro ou mensagem comum).
    // Fase 4 (áudio): com a chave do canal (audio_roteamento_talk + repasse ao IA Talk), o áudio é
    // transcrito ANTES da decisão de quem atende, que passa a valer igual para texto e áudio. Desligada
    // (padrão) ou falha na transcrição: exatamente como antes ('' para mensagens que não são texto).
    let transcricaoPrevia = null;
    if (['audio', 'ptt', 'voice'].includes(tipo) && talkCompartilhado.transcreverAntes(this._channelId, sender)) {
      transcricaoPrevia = await this._transcreverParaRoteamento(msg, sender);
    }
    let desvioTalk = talkCompartilhado.desvioAutorizado(this._channelId, sender, (tipo === 'chat' || tipo === 'text') ? msg.body : (transcricaoPrevia || ''), Date.now(), { voz: !!transcricaoPrevia });
    // Em atendimento: o silêncio também depende do recibo do Talk; sem ele, o assistente responde.
    if ((desvioTalk?.aguardarRecibo || desvioTalk?.motivo === 'pediu atendimento') && !(idDecisao && await talkCompartilhado.aguardarRecibo(this._channelId, sender, idDecisao, { aoFalhar: (e) => this._falhaDecisaoTalk(e) }))) {
      this.log(`IA Talk sem recibo desta mensagem de quem está em atendimento: o assistente responde (${this._contatoParaLog(sender)}).`, 'warning');
      if (desvioTalk.desfazer) talkCompartilhado.desfazerPassagem(this._channelId, sender);
      // Pedido de chamado que o Talk não assumiu: texto recebe o aviso; áudio recebe o menu (_handleAudio). Nunca a IA do ERP.
      desvioTalk = desvioTalk.motivo === 'pediu atendimento' || (desvioTalk.desfazer && !transcricaoPrevia) ? { resposta: talkCompartilhado.TEXTOS.indisponivel, motivo: 'IA Talk sem recibo' } : null;
    }
    // Tudo que o próprio IA Command responde (menu, escolha 3, avisos) tem dono gravado: o Talk não fica esperando.
    const ficaAqui = !desvioTalk || !(desvioTalk.aguardarRecibo || desvioTalk.motivo === 'pediu atendimento');
    if (ficaAqui && idDecisao && talkCompartilhado.chaveAtiva(this._channelId)) {
      const r = await talkCompartilhado.registrarDono(this._channelId, sender, idDecisao, 'assistente');
      if (r.dono === 'talk') return;
      if (!r.dono) this._falhaDecisaoTalk(r.erro);
    }
    if (desvioTalk) {
      this.log(`IA Talk: ${desvioTalk.motivo} (${this._contatoParaLog(sender)}).`, 'info');
      if (desvioTalk.resposta) {
        try {
          const chat = await msg.getChat();
          await chat.sendMessage(desvioTalk.resposta);
        } catch (err) {
          // Sem o aviso a pessoa não sabe que foi passada: desfaz e ela continua com o assistente.
          if (desvioTalk.desfazer) talkCompartilhado.desfazerPassagem(this._channelId, sender);
          this.log(`IA Talk: não foi possível enviar o aviso de atendimento (${err.message})${desvioTalk.desfazer ? '; passagem desfeita' : ''}.`, 'warning');
        }
      }
      return;
    }

    this.emit('iac-msg', {
      sender,
      tipo,
      body:      msg.body || '',
      timestamp: new Date().toISOString(),
    });

    try {
      if (tipo === 'chat' || tipo === 'text') {
        await this._handleText(msg, sender);
      } else if (tipo === 'location') {
        // So tem efeito quando ha uma pendencia esperando localizacao (ex: clima sem
        // cidade — ver _responderClimaPendenteLocal). Fora desse caso, cai no pipeline
        // normal com texto vazio e nao produz resposta (comportamento igual a antes,
        // quando 'location' caia direto no else abaixo e era ignorado).
        await this._handleText(msg, sender);
      } else if (['audio', 'ptt', 'voice'].includes(tipo)) {
        await this._handleAudio(msg, sender, transcricaoPrevia ? { transcricaoPrevia } : {});
      } else {
        this.log(`Tipo "${tipo}" ignorado nesta fase.`, 'info');
      }
    } catch (err) {
      this.log(`Erro ao processar mensagem de ${this._contatoParaLog(sender)}: ${err.message}`, 'error');
    }
  }

  async _handleText(msg, sender = msg.from) {
    const texto = (msg.body || '').trim();
    this._tipoMensagemAtual = 'texto';
    this.log(`📩 Texto recebido: "${texto}"`, 'received');

    let chat = null;
    let progressMessage = null;
    try {
      chat = await msg.getChat();
      progressMessage = await this._sendSingleReplyMessageSafe(chat, sender, '●○○ *IA Command* está processando');
      this.log(`⏳ Acuse de recebimento enviado — iniciando pipeline...`, 'info');
    } catch (chatErr) {
      this.log(`Chat indisponível pelo evento; tentando recuperar por ID antes da rota direta: ${chatErr.message}`, 'warning');
      chat = await this._resolveReplyChat([msg.from, msg?.id?.remote, sender]);
      if (chat) this.log(`Chat recuperado por getChatById para ${sender}.`, 'info');
      progressMessage = await this._sendSingleReplyMessageSafe(chat, sender, '●○○ *IA Command* está processando');
    }

    const t0 = Date.now();
    const _timingCtx = { logId: null, recebidoEm: new Date(t0).toISOString() };
    const typingIndicator = await this._startTypingIndicator(chat, sender, { contexto: 'texto' });
    const progressAnimation = this._startProgressMessageAnimation(progressMessage, {
      baseText: '*IA Command* está processando',
    });

    // Mantem telemetria de consultas longas sem enviar novas mensagens de progresso.
    const HEARTBEAT_INTERVAL_MS = 30000;
    let heartbeatCount = 0;
    const heartbeatId = setInterval(async () => {
      if ((this._senderCancelledAt.get(this._sessionKey(sender)) || 0) > t0) {
        clearInterval(heartbeatId);
        this.log(`Heartbeat encerrado — conversa foi resetada durante o processamento (${sender})`, 'info');
        return;
      }
      heartbeatCount++;
      try {
        if (!this.client) {
          this.log(`Heartbeat cancelado — cliente WhatsApp nulo (${sender})`, 'warning');
          clearInterval(heartbeatId);
          return;
        }
        this.log(`⏳ Processamento ainda em andamento para ${sender} (${Math.round((Date.now() - t0) / 1000)}s)`, 'info');
      } catch (hbErr) {
        this.log(`Falha ao registrar heartbeat: ${hbErr.message}`, 'error');
      }
    }, HEARTBEAT_INTERVAL_MS);

    try {
      const timeoutMs = 300000;
      let timeoutId = null;
      const timeoutPipeline = new Promise((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error(`Tempo limite de processamento excedido (${Math.round(timeoutMs / 1000)}s). Tente novamente.`)),
          timeoutMs,
        );
      });
      const resposta = await Promise.race([
        this._pipeline(texto, sender, { _pipelineTs: t0, _recebidoEm: t0, _timingCtx, _msg: msg }),
        timeoutPipeline,
      ]).finally(async () => {
        clearTimeout(timeoutId);
        clearInterval(heartbeatId);
        await typingIndicator.stop();
        await progressAnimation.stop();
      });
      if ((this._senderCancelledAt.get(this._sessionKey(sender)) || 0) > t0) {
        this.log(`🚫 Resposta descartada — conversa foi resetada durante o processamento (${sender})`, 'info');
        return;
      }
      try {
        await this._finalizeProgressMessage(progressMessage, '✅ *IA Command* consulta concluída');
        const respostaFinal = (talkCompartilhado.extrasAtivos(this._channelId) && talkCompartilhado.ehSaudacao(texto) && typeof resposta === 'string' && resposta.trim())
          ? `${resposta.trim()}\n\n${talkCompartilhado.DICA_SUPORTE}`
          : resposta;
        const partesEnviadas = await this._sendReplyMessageSafe(chat, sender, this._semAnuncioDeChamado(respostaFinal, sender));
        const entregueMs = Date.now() - t0;
        if (partesEnviadas > 1) this.log(`Resposta dividida em ${partesEnviadas} partes para ${sender}.`, 'info');
        this.log(`✅ Resposta enviada para ${this._contatoParaLog(sender)} (${entregueMs}ms)`, 'success');
        if (_timingCtx.logId) {
          try { interpretationLog.atualizarEntregue(_timingCtx.logId, entregueMs); } catch (_) {}
        }
      } catch (sendErr) {
        this.log(`❌ Falha ao enviar resposta para ${this._contatoParaLog(sender)} (WhatsApp desconectado?): ${sendErr.message}`, 'error');
      }
    } catch (err) {
      clearInterval(heartbeatId);
      await typingIndicator.stop();
      await progressAnimation.stop();
      this.log(`❌ Pipeline falhou (${Date.now() - t0}ms): ${err.message}`, 'error');
      const isTimeout = /timeout ao chamar o agente|tempo limite de processamento excedido/i.test(err.message);
      const templateChave = isTimeout ? 'timeout_agente' : 'erro_processamento';
      try {
        if (this.client) {
          await this._finalizeProgressMessage(progressMessage, '⚠️ *IA Command* consulta finalizada com erro');
          await this._sendReplyMessageSafe(chat, sender, messageTemplates.render(this._empresaId, templateChave, { erro: err.message }));
        } else {
          this.log(`Cliente nulo — mensagem de erro nao entregue para ${sender}`, 'error');
        }
      } catch (sendErr) {
        this.log(`❌ Falha ao enviar mensagem de erro para ${sender}: ${sendErr.message}`, 'error');
        try {
          if (this.client) await this.client.sendMessage(sender, messageTemplates.render(this._empresaId, templateChave, { erro: err.message }));
        } catch (_) {}
      }
    }
  }

  // Fase 4: transcrição usada na decisão de quem atende (chave do canal). Nunca lança: null = como antes.
  async _transcreverParaRoteamento(msg, sender) {
    let tmpPath = null;
    try {
      fs.mkdirSync(TEMP_DIR, { recursive: true });
      const media = await msg.downloadMedia();
      if (!media) return null;
      const ext = media.mimetype?.includes('ogg') ? 'ogg' : 'mp3';
      tmpPath = path.join(TEMP_DIR, `audio_rot_${Date.now()}_${this._empresaId}.${ext}`);
      fs.writeFileSync(tmpPath, Buffer.from(media.data, 'base64'));
      const texto = String(await transcriptionService.transcrever(tmpPath, this._empresaId) || '').trim();
      this.log(`Áudio transcrito antes do roteamento (${this._contatoParaLog(sender)}): "${texto.slice(0, 100)}"`, 'info');
      return texto || null;
    } catch (err) {
      this.log(`Transcrição antes do roteamento falhou (${this._contatoParaLog(sender)}): ${err.message}`, 'warning');
      return null;
    } finally {
      if (tmpPath && fs.existsSync(tmpPath)) { try { fs.unlinkSync(tmpPath); } catch (_) {} }
    }
  }

  // Fase 4 (D-6): com a chave de áudio ou de suporte do canal ligada, nenhuma resposta conduz abertura nem anuncia chamado aberto/registrado
  // (a abertura é exclusiva da Jaade). Desligada ou resposta que não é texto: como antes.
  _semAnuncioDeChamado(resposta, sender = '') {
    try {
      if (typeof resposta !== 'string') return resposta;
      const troca = talkCompartilhado.trocaRespostaDeChamado(this._channelId, sender, resposta);
      if (!troca) return resposta;
      this.log('Resposta sobre abertura de chamado bloqueada (D-6): orientando a abertura pela Jaade.', 'warning');
      return troca;
    } catch (_) { return resposta; }
  }

  async _handleAudio(msg, sender = msg.from, opts = {}) {
    this._tipoMensagemAtual = msg.type || 'audio';
    this.log(`Áudio recebido de ${this._contatoParaLog(sender)} (${msg.type}) — baixando...`, 'info');

    fs.mkdirSync(TEMP_DIR, { recursive: true });

    let tmpPath = null;
    try {
      let chat;
      let transcricao;
      if (opts.transcricaoPrevia) {
        // Fase 4: já transcrito antes da decisão de quem atende; não baixa nem transcreve de novo.
        chat = await msg.getChat();
        await chat.sendMessage(messageTemplates.render(this._empresaId, 'audio_recebido', {
          canal_nome: this._channelName || '',
          numero: this._normalizarNumeroWa(sender),
        }));
        transcricao = opts.transcricaoPrevia;
      } else {
      const media = await msg.downloadMedia();
      if (!media) return this.log('Falha ao baixar áudio.', 'error');

      const ext = media.mimetype?.includes('ogg') ? 'ogg' : 'mp3';
      tmpPath   = path.join(TEMP_DIR, `audio_${Date.now()}_${this._empresaId}.${ext}`);
      fs.writeFileSync(tmpPath, Buffer.from(media.data, 'base64'));

      const sizeKb = Math.round(fs.statSync(tmpPath).size / 1024);
      this.log(`Áudio salvo: ${path.basename(tmpPath)} (${sizeKb} KB) — transcrevendo...`, 'info');

      chat = await msg.getChat();
      await chat.sendMessage(messageTemplates.render(this._empresaId, 'audio_recebido', {
        canal_nome: this._channelName || '',
        numero: this._normalizarNumeroWa(sender),
      }));

      try {
        transcricao = await transcriptionService.transcrever(tmpPath, this._empresaId);
        this.log(`Transcrição: "${transcricao.slice(0, 100)}"`, 'info');
      } catch (transcErr) {
        this.log(`Transcrição falhou: ${transcErr.message}`, 'error');
        try {
          await chat.sendMessage(messageTemplates.render(this._empresaId, 'erro_transcricao', { erro: transcErr.message }));
        } catch (_) {}
        return;
      }
      }

      const menuChamado = talkCompartilhado.menuParaPedidoFalado(this._channelId, sender, transcricao);
      if (menuChamado) {
        this.log(`Pedido de chamado falado: enviado o menu (${this._contatoParaLog(sender)}).`, 'info');
        await chat.sendMessage(menuChamado);
        return;
      }

      const _audioT0 = Date.now();
      const _audioTimingCtx = { logId: null, recebidoEm: new Date(_audioT0).toISOString() };
      try {
        const resposta = await this._pipeline(transcricao, sender, { _pipelineTs: _audioT0, _recebidoEm: _audioT0, _timingCtx: _audioTimingCtx });
        if ((this._senderCancelledAt.get(this._sessionKey(sender)) || 0) > _audioT0) {
          this.log(`🚫 Resposta de áudio descartada — conversa foi resetada durante o processamento (${sender})`, 'info');
          return;
        }
        try {
          await chat.sendMessage(messageTemplates.render(this._empresaId, 'audio_resposta_prefixo', {
            transcricao: `${transcricao.slice(0, 120)}${transcricao.length > 120 ? '...' : ''}`,
            resposta: this._semAnuncioDeChamado(resposta, sender),
          }));
          const _audioEntregueMs = Date.now() - _audioT0;
          this.log(`Resposta de áudio enviada para ${this._contatoParaLog(sender)} (${_audioEntregueMs}ms)`, 'success');
          if (_audioTimingCtx.logId) {
            try { interpretationLog.atualizarEntregue(_audioTimingCtx.logId, _audioEntregueMs); } catch (_) {}
          }
        } catch (sendErr) {
          this.log(`❌ Falha ao enviar resposta de áudio para ${this._contatoParaLog(sender)} (WhatsApp desconectado?): ${sendErr.message}`, 'error');
        }
      } catch (err) {
        this.log(`Pipeline (áudio) falhou: ${err.message}`, 'error');
        try {
          await chat.sendMessage(messageTemplates.render(this._empresaId, 'erro_processamento', { erro: err.message }));
        } catch (sendErr) {
          this.log(`❌ Falha ao enviar erro de áudio para ${sender} (WhatsApp desconectado?): ${sendErr.message}`, 'error');
        }
      }

    } finally {
      if (tmpPath && fs.existsSync(tmpPath)) {
        try { fs.unlinkSync(tmpPath); } catch (_) {}
        this.log(`Arquivo temporário apagado.`, 'info');
      }
    }
  }

  // ── IA Pipeline: classify → route → format ──────────────────────────────────

  _formatScheduledDeliveryMessage({ resposta = '', ok = true, preservarLayout = false } = {}) {
    const corpo = String(resposta || '').trim() || 'Consulta concluida sem conteudo para exibir.';
    if (preservarLayout) return corpo;
    const pareceErro = !ok || /^(nao consegui|não consegui|nao foi possivel|não foi possivel|ocorreu um erro|erro\b)/i.test(corpo);
    const linhas = [
      '*IA Command - Agendamento*',
      '',
    ];
    linhas.push(pareceErro && !/^[\u26A0\u274C]/u.test(corpo) ? `⚠️ ${corpo}` : corpo);
    linhas.push('', '_Executado automaticamente pelo sistema._');
    return linhas.join('\n');
  }

  _scheduledExecutionStatus(empresaId, logId, resposta = '') {
    const corpo = String(resposta || '').trim();
    const status = {
      ok: !/^(nao consegui|nÃ£o consegui|nao foi possivel|nÃ£o foi possivel|ocorreu um erro|erro\b)/i.test(corpo),
      error_detail: null,
      rows_count: null,
      no_data: false,
    };
    if (!logId) return status;
    try {
      const log = interpretationLog.obterPorId(logId, empresaId);
      if (log?.resultado_tipo === 'erro') status.ok = false;
      if (log?.rows_count !== null && log?.rows_count !== undefined) {
        status.rows_count = Number(log.rows_count);
        status.no_data = status.ok && status.rows_count === 0;
      }
      const sqlComErro = log?.sql_gerado || log?.sql_final_executado || '';
      const match = String(sqlComErro).match(/--\s*ERRO:\s*([\s\S]+)$/i);
      if (match?.[1]) status.error_detail = match[1].trim();
      else if (log?.sql_validacao_erro) status.error_detail = log.sql_validacao_erro;
    } catch (_) {}
    return status;
  }

  async executeScheduledQuestionOnce({ empresaId, numero, pergunta, modulo = null } = {}) {
    if (!this.client || this.status !== 'connected') {
      throw new Error('WhatsApp nao esta conectado.');
    }
    const empresaExecucao = Number(empresaId || this._empresaId || 0);
    if (!empresaExecucao) throw new Error('Empresa do agendamento nao informada.');

    const digits = String(numero || '').replace(/\D/g, '');
    if (!digits) throw new Error('Numero do destinatario invalido.');
    const sender = `${digits}@c.us`;
    if (!channelStore.senderAutorizadoEmpresa(empresaExecucao, sender)) {
      throw new Error('Numero nao autorizado para esta empresa.');
    }

    const texto = String(pergunta || '').trim();
    if (!texto) throw new Error('Pergunta do agendamento vazia.');

    const t0 = Date.now();
    const timingCtx = { logId: null, recebidoEm: new Date(t0).toISOString() };
    this._tipoMensagemAtual = 'agendamento';
    this._setSenderContext(sender, { empresaId: empresaExecucao, pendingText: null, _chatHistory: [] });

    const resposta = await this._pipeline(texto, sender, {
      _pipelineTs: t0,
      _recebidoEm: t0,
      _timingCtx: timingCtx,
      _empresaIdFixa: empresaExecucao,
      _skipChannelTenantResolution: true,
      _systemOrigin: 'agendamento',
      _agendamentoModulo: modulo || null,
    });
    const statusExecucao = this._scheduledExecutionStatus(empresaExecucao, timingCtx.logId, resposta);
    return {
      resposta,
      ok: statusExecucao.ok,
      error_detail: statusExecucao.error_detail,
      rows_count: statusExecucao.rows_count,
      no_data: statusExecucao.no_data,
      interpretation_log_id: timingCtx.logId || null,
      duration_ms: Date.now() - t0,
    };
  }

  // rows/intent (opcionais): quando presentes, permitem anexar PDF/Excel automaticamente
  // conforme anexar_pdf_automatico_acima_de/anexar_excel_automatico_acima_de da empresa —
  // SEM oferta interativa (agendamento e fire-and-forget, ninguem responde a pergunta).
  async sendScheduledQuestionDelivery({ empresaId, numero, resposta, ok = true, rows = null, intent = null, preservarLayout = false } = {}) {
    if (!this.client || this.status !== 'connected') {
      throw new Error('WhatsApp nao esta conectado.');
    }
    const empresaExecucao = Number(empresaId || this._empresaId || 0);
    if (!empresaExecucao) throw new Error('Empresa do agendamento nao informada.');

    const digits = String(numero || '').replace(/\D/g, '');
    if (!digits) throw new Error('Numero do destinatario invalido.');
    const sender = `${digits}@c.us`;
    if (!channelStore.senderAutorizadoEmpresa(empresaExecucao, sender)) {
      throw new Error('Numero nao autorizado para esta empresa.');
    }

    const t0 = Date.now();
    await this.sendMessage(digits, this._formatScheduledDeliveryMessage({ resposta, ok, preservarLayout }));

    if (Array.isArray(rows) && rows.length) {
      try {
        const cfg = whatsappResponseConfig.obterConfigWhatsapp(empresaExecucao);
        const formato = (cfg.anexar_pdf_automatico_acima_de > 0 && rows.length >= cfg.anexar_pdf_automatico_acima_de) ? 'pdf'
          : (cfg.anexar_excel_automatico_acima_de > 0 && rows.length >= cfg.anexar_excel_automatico_acima_de) ? 'excel'
          : null;
        if (formato) {
          const estrutura = attachmentBuilder.prepararEstruturaTabular(rows, intent || {});
          const buffer = formato === 'pdf'
            ? await pdfBuilder.gerarPdf(estrutura)
            : await excelBuilder.gerarExcel(estrutura);
          await this._enviarAnexoDecisao({ anexoBuffer: buffer, anexoFormato: formato }, digits);
        }
      } catch (err) {
        this.log(`Falha ao gerar/enviar anexo automatico de agendamento: ${err.message}`, 'error');
      }
    }

    return { entregue_ms: Date.now() - t0 };
  }

  async executeScheduledQuestion({ empresaId, numero, pergunta, jobNome = null } = {}) {
    const t0 = Date.now();
    const result = await this.executeScheduledQuestionOnce({ empresaId, numero, pergunta });
    const entrega = await this.sendScheduledQuestionDelivery({
      empresaId,
      numero,
      resposta: result.resposta,
      ok: result.ok,
      jobNome,
    });
    if (result.interpretation_log_id) {
      try { interpretationLog.atualizarEntregue(result.interpretation_log_id, Date.now() - t0); } catch (_) {}
    }
    return {
      ...result,
      duration_ms: Date.now() - t0,
      entregue_ms: entrega.entregue_ms,
    };
  }

  async _pipeline(texto, sender, opts = {}) {
    const _t0 = Date.now();
    const _timings = { inicio: _t0 };
    // _timingCtx é um objeto mutável compartilhado com o handler para registrar entregue_ms após sendMessage
    const _timingCtx = opts._timingCtx || null;
    const _recebidoEm = opts._recebidoEm ? new Date(opts._recebidoEm).toISOString() : null;
    let empresaId = opts._empresaIdFixa ? Number(opts._empresaIdFixa) : this._empresaId;
    let empresaResolvida = null;
    let textoExecucao = texto;

    if (_textoResetExplicito(textoExecucao)) {
      this._senderCancelledAt.set(this._sessionKey(sender), opts._pipelineTs ?? Date.now());
      this._senderContext.delete(this._sessionKey(sender));
      this.log(`🔄 Conversa resetada para ${sender}`, 'info');
      return '🔄 *Conversa reiniciada!*\n\nTodo o histórico foi apagado. Pode começar uma nova consulta.';
    }

    const ctxFeedback = this._getSenderContext(sender);
    if (ctxFeedback?._feedbackSession) {
      return await this._conduzirDialogoFeedback(sender, textoExecucao, ctxFeedback._feedbackSession);
    }

    if (_textoPedeSqlUsado(textoExecucao)) {
      return this._responderSqlUsado(sender);
    }

    if (this._textoPareceReporteDeErro(textoExecucao)) {
      const iniciado = await this._iniciarDialogoFeedback(sender, textoExecucao);
      if (iniciado) return iniciado;
    }

    // Checado ANTES do roteador conversacional dinamico (acessos/cotacoes externas) e das
    // demais pendencias: a resposta esperada aqui e justamente uma palavra de dominio ERP
    // ("Vendas", "Compras", "Financeiro"), que precisa ser reconhecida como confirmacao da
    // pergunta pendente antes de qualquer outro handler ter chance de interpreta-la diferente.
    const respostaGlossarioDominioPendente = await this._responderGlossarioDominioPendente(sender, textoExecucao, empresaId, _t0);
    if (respostaGlossarioDominioPendente) return respostaGlossarioDominioPendente;

    // Checado ANTES do roteador conversacional dinamico: se ha pendencia de "clima sem
    // cidade" aguardando resposta, a mensagem atual (texto com nome de cidade, ou uma
    // mensagem de localizacao nativa do WhatsApp) e a retomada dessa pendencia, nao uma
    // nova pergunta a ser reclassificada do zero.
    const respostaClimaPendente = await this._responderClimaPendenteLocal(sender, textoExecucao, opts._msg || null, empresaId, _t0);
    if (respostaClimaPendente) return respostaClimaPendente;

    const respostaMultiEmpresaPendente = await this._responderMultiEmpresaPendente(sender, textoExecucao, { _recebidoEm: opts._recebidoEm, _timingCtx });
    if (respostaMultiEmpresaPendente) return respostaMultiEmpresaPendente;

    const respostaConversacionalDinamica = await this._tentarResponderTurnoConversacionalDinamico({
      texto: textoExecucao,
      sender,
      empresaId,
      t0: _t0,
      timingCtx: _timingCtx,
      recebidoEm: _recebidoEm,
    });
    if (respostaConversacionalDinamica) return respostaConversacionalDinamica;

    const respostaEntidadePendente = await this._responderEntidadePendente(sender, textoExecucao, empresaId, _t0);
    if (respostaEntidadePendente) return respostaEntidadePendente;

    const respostaFilialPendente = await this._responderFilialPendente(sender, textoExecucao, empresaId, _t0);
    if (respostaFilialPendente) return respostaFilialPendente;

    const respostaPedidoAnexo = await this._tentarResponderPedidoAnexo(textoExecucao, sender, empresaId);
    if (respostaPedidoAnexo) return respostaPedidoAnexo;

    // Reset explícito de conversa — limpa todo o contexto do sender
    {
      const _resetGatilhos = [
        'nova conversa', 'novo inicio', 'novo início', 'recomeçar', 'recomecar',
        'reiniciar', 'reinicia', 'limpar', 'limpar conversa', 'limpar tudo',
        'esquecer tudo', 'esqueça tudo', 'esquece tudo', 'começar de novo',
        'comecar de novo', 'começar novamente', 'comecar novamente',
        'reset', '/reset', '/novo', '/nova', '/reiniciar', '/recomeçar',
      ];
      const textoNormReset = texto.toLowerCase().trim()
        .normalize('NFD').replace(/[̀-ͯ]/g, '');
      const gatilhosNorm = _resetGatilhos.map(g =>
        g.normalize('NFD').replace(/[̀-ͯ]/g, '')
      );
      if (gatilhosNorm.includes(textoNormReset)) {
        this._senderCancelledAt.set(this._sessionKey(sender), opts._pipelineTs ?? Date.now());
        this._senderContext.delete(this._sessionKey(sender));
        this.log(`🔄 Conversa resetada para ${sender}`, 'info');
        return '🔄 *Conversa reiniciada!*\n\nTodo o histórico foi apagado. Pode começar uma nova consulta.';
      }
    }

    if (this._channelId && !opts._skipChannelTenantResolution) {
      // Comandos explícitos de troca — sempre ativam o menu (independente de sessão prévia)
      const _trocaExplicita = [
        'trocar empresa',    'mudar empresa',    'alterar empresa',    'selecionar empresa',
        'alternar empresa',  'escolher empresa',  'trocar de empresa', 'mudar de empresa',
        'alterar de empresa','selecionar de empresa','alternar de empresa',
        'trocar filial',     'mudar filial',     'alterar filial',     'selecionar filial',
        'trocar de filial',  'mudar de filial',  'alterar de filial',
        'change company',    'switch company',
        // abreviações e formas curtas
        'troca',             'troca empresa',    'troca emp',
        'trocar emp',        'mudar emp',        'muda empresa',
        'muda emp',          'muda de empresa',  'alterar emp',
        'selecionar emp',    'sel emp',          'trocar emp',
      ];
      // Palavras genéricas — só ativam quando já há empresa resolvida na sessão (evita falso positivo)
      const _trocaComContexto = ['empresa', 'emp', 'voltar'];
      const textoNorm = texto.toLowerCase().trim();
      const isExplicitaTroca  = _trocaExplicita.some(k => textoNorm === k);
      const isContextoTroca   = _trocaComContexto.some(k => textoNorm === k) && this._getSenderContext(sender)?.empresaId;
      if (isExplicitaTroca || isContextoTroca) {
        // Sentinel '__trocar__': mantém pending=true para aceitar o próximo dígito/nome como seleção
        this._clearLastIntent(sender);
        this._setSenderContext(sender, { empresaId: null, pendingText: '__trocar__' });
        const empresasAptasTroca = channelStore.listarEmpresasDoCanal(this._channelId)
          .filter(e => !e.ocultar_selecao)
          .filter(e => intentService.temConfiguracaoMinima(e.empresa_id));
        return this._formatarClarificacao(empresasAptasTroca);
      }

      const ctx = this._getSenderContext(sender);

      // Para mensagens frescas (sem pendência de seleção de empresa):
      // diálogos conversacionais são respondidos ANTES de pedir escolha de empresa.
      // Saudações, despedidas, perguntas sobre o bot, etc., nunca devem acionar o menu.
      if (!ctx?.pendingText) {
        const dialogRapido = dialogResolver.resolver(texto, this._empresaId);
        if (dialogRapido.matched) {
          this.log(`💬 Diálogo pré-empresa (tipo: ${dialogRapido.tipo})`, 'info');
          return await this._responderDialogoComIA({
            empresaId: this._empresaId,
            sender,
            texto,
            dialogo: dialogRapido,
            t0: _t0,
          });
        }

        // A IA conduz a conversa com histórico completo (chat multi-turn).
        // Retorna texto (conversacional) ou JSON {tipo:"data_request",consulta:"..."}.
        const chatHistory = ctx?._chatHistory || [];
        // Informa ao roteador se há uma consulta técnica ativa e recente, para a IA decidir
        // com contexto real se a mensagem é continuidade tecnica (refinamento/exclusao/correcao)
        // em vez de depender so de uma lista de palavras-chave (ver Hook 1 abaixo, mantido como
        // rede de seguranca residual para quando a IA do roteador ainda assim classificar errado).
        const ctxParaRoteador = this._getSenderContext(sender);
        const _temCtxTecnicoAtivo = ctxParaRoteador?.lastIntent
          && this._ehIntentDinamica(ctxParaRoteador.lastIntent)
          && ctxParaRoteador.lastIntentTs
          && (Date.now() - ctxParaRoteador.lastIntentTs) < 30 * 60 * 1000;
        const contextoTecnicoRoteador = _temCtxTecnicoAtivo ? {
          modulo: String(ctxParaRoteador.lastIntent._moduloDinamico || ctxParaRoteador.lastIntent.intencao || '').replace('_dinamico', ''),
          mensagem: ctxParaRoteador.lastIntent._mensagemOriginal || ctxParaRoteador.lastIntent.intencao || '',
          minutosAtras: Math.max(1, Math.round((Date.now() - ctxParaRoteador.lastIntentTs) / 60000)),
        } : null;
        const roteamento = await conversationService.rotear(textoExecucao, this._empresaId, chatHistory, contextoTecnicoRoteador);
        _timings.roteador = Date.now();
        this.log(`🔍 ConversationRouter: ${roteamento.tipo} (${roteamento.provedor || 'fallback'}) hist=${chatHistory.length / 2} turnos | ${_timings.roteador - _t0}ms`, 'info');
        if (roteamento.tipo === 'conversacional') {
          // Hook 1 — Fallback de continuidade: mensagem classificada como conversacional
          // mas com sinais explícitos de refinamento (ordenar, filtrar, top-N, etc.)
          // e contexto dinâmico ativo → tratar como data_request e continuar o pipeline.
          // Rede de seguranca residual — a primeira linha de defesa agora e o contexto
          // tecnico passado ao roteador acima.
          const ctxAtivo = this._getSenderContext(sender);
          const temContextoDinamicoAtivo = ctxAtivo?.lastIntent
            && this._ehIntentDinamica(ctxAtivo.lastIntent)
            && ctxAtivo.lastIntentTs
            && (Date.now() - ctxAtivo.lastIntentTs) < 30 * 60 * 1000;
          if ((_ehSinalContinuidade(textoExecucao) || this._isPedidoContinuacaoAnalitica(textoExecucao)) && temContextoDinamicoAtivo) {
            this.log(`🔄 [Hook1] Fallback continuidade conv→data: "${textoExecucao.slice(0, 60)}"`, 'info');
            // Limpa chatHistory como faria um data_request normal
            this._setSenderContext(sender, { _chatHistory: [] });
            // Não retorna — continua pipeline para empresa resolution e classificação
          } else {
            // Comportamento original: acumula histórico e retorna resposta conversacional
            const novoHistorico = [
              ...chatHistory,
              { role: 'user', content: textoExecucao },
              { role: 'assistant', content: roteamento.resposta },
            ].slice(-20);
            this._setSenderContext(sender, { _chatHistory: novoHistorico });
            this._registrarInterpretacao({
              empresaId: this._empresaId,
              sender,
              texto: textoExecucao,
              intent: {
                intencao: 'dialogo_conversacional',
                periodo: { tipo: 'nenhum' },
                filtros: {},
                confianca: 0.9,
                _provedor: roteamento.provedor || 'conversation_router',
              },
              resultado: { tipo: 'dialogo', mensagem: roteamento.resposta, provedor: roteamento.provedor },
              resposta: roteamento.resposta,
              duracaoMs: Date.now() - _t0,
            });
            return roteamento.resposta;
          }
        }
        // data_request: limpa histórico de chat e usa consulta reformulada pela IA
        this._setSenderContext(sender, { _chatHistory: [] });
        if (roteamento.consulta && roteamento.consulta !== textoExecucao) {
          textoExecucao = roteamento.consulta;
        }
      }

      const empresasDoSender = channelStore
        .listarEmpresasDoCanal(this._channelId)
        .filter(e => !e.ocultar_selecao)
        .filter(e => channelStore.senderAutorizadoEmpresa(e.empresa_id, sender))
        .filter(e => intentService.temConfiguracaoMinima(e.empresa_id));
      const empresasEscopoAtual = this._empresasDoEscopoAtual(ctx, empresasDoSender);
      if (this._isPedidoTodasEmpresas(textoExecucao) && empresasDoSender.length > 1) {
        if (ctx?.lastIntent && String(ctx.lastIntentChannelId || '') === String(this._channelId || '')) {
          this._saveLastIntent(sender, ctx.lastIntent, '__all__');
        }
        this._marcarEscopoMultiEmpresa(sender, empresasDoSender, { todas: true });
        return await this._pipelineAll(textoExecucao, empresasDoSender, sender, { _recebidoEm: opts._recebidoEm, _timingCtx });
      }
      const empresasQualificadas = this._resolverEmpresasQualificadasNoTexto(textoExecucao, empresasDoSender);
      if (empresasQualificadas && empresasQualificadas.termos.length >= 2) {
        if (empresasQualificadas.naoResolvidos.length) {
          const perguntaAmbigua = this._armarMultiEmpresaPendente(sender, textoExecucao, empresasQualificadas);
          if (perguntaAmbigua) return perguntaAmbigua;
          return `Encontrei pedido para mais de uma empresa, mas nao consegui identificar: *${empresasQualificadas.naoResolvidos.join(', ')}*.\n\nEmpresas disponiveis: ${empresasDoSender.map(e => `*${e.nome || `#${e.empresa_id}`}*`).join(', ')}.`;
        }
        if (empresasQualificadas.empresas.length >= 2) {
          if (ctx?.lastIntent && String(ctx.lastIntentChannelId || '') === String(this._channelId || '')) {
            this._saveLastIntent(sender, ctx.lastIntent, '__all__');
          }
          this._marcarEscopoMultiEmpresa(sender, empresasQualificadas.empresas, {
            textos: empresasQualificadas.termos,
          });
          this.log(`[resolverEmpresa] lista textual resolvida: ${empresasQualificadas.resolvidas.map(e => `${e.termo}->#${e.empresaId}`).join(', ')}`, 'info');
          return await this._pipelineAll(textoExecucao, empresasQualificadas.empresas, sender, {
            empresasMencionadasTextos: empresasQualificadas.termos,
            empresasMencionadasIds: empresasQualificadas.resolvidas.map(e => e.empresaId),
            _recebidoEm: opts._recebidoEm, _timingCtx,
          });
        }
      }
      const empresaQualificada = this._resolverEmpresaQualificadaNoTexto(textoExecucao, empresasDoSender)
        || this._resolverEmpresaPorAliasIsolado(textoExecucao, empresasDoSender);
      if (empresaQualificada?.status === 'ambiguous' && Array.isArray(empresaQualificada.empresas) && empresaQualificada.empresas.length >= 2) {
        const perguntaAmbigua = this._armarMultiEmpresaPendente(sender, textoExecucao, {
          termos: [empresaQualificada.termo],
          resolvidas: [],
          empresas: [],
          ambiguos: [{ termo: empresaQualificada.termo, empresas: empresaQualificada.empresas }],
        });
        if (perguntaAmbigua) return perguntaAmbigua;
      }
      if (empresaQualificada?.status === 'not_found') {
        // "empresa X" mencionado mas X não é um tenant do canal → X é uma entidade cadastral
        // (cliente, fornecedor etc.). Preserva a empresa da sessão atual para não re-rotear
        // para _pipelineAll e perder o filtro de entidade que a IA-OWNER vai resolver.
        this.log(`[resolverEmpresa] empresa explicita nao encontrada no canal (${empresaQualificada.termo}), preservando sessao atual e seguindo fluxo de entidade`, 'info');
        // Contexto já era __all__: segue diretamente para _pipelineAll sem perguntar de novo
        if (ctx?.empresaId === '__all__') {
          const empresasEscopo = empresasEscopoAtual.length >= 2 ? empresasEscopoAtual : empresasDoSender;
          return await this._pipelineAll(textoExecucao, empresasEscopo, sender, { _recebidoEm: opts._recebidoEm, _timingCtx });
        }
        const sessaoAtual = ctx?.empresaId ? ctx.empresaId : null;
        const empresaPadrao = sessaoAtual
          ? empresasDoSender.find(e => String(e.empresa_id) === String(sessaoAtual)) || null
          : (empresasDoSender.length === 1 ? empresasDoSender[0] : null);
        if (empresaPadrao) {
          empresaId = empresaPadrao.empresa_id;
          empresaResolvida = empresaPadrao;
          this._setSenderContext(sender, { empresaId, pendingText: null });
          // Segue o fluxo normal de empresa única — sai do bloco de resolução
        } else {
          // Múltiplas empresas sem sessão definida: pergunta qual empresa o usuário quer
          this._setSenderContext(sender, { pendingText: textoExecucao, empresaId: null });
          return this._formatarClarificacao(empresasDoSender);
        }
      } else if (empresaQualificada?.status === 'ambiguous') {
        this.log(`[resolverEmpresa] empresa explicita ambigua no canal: ${empresaQualificada.termo}`, 'warning');
        return `Nao consegui identificar com seguranca a empresa *${empresaQualificada.termo}*.\n\nEmpresas disponiveis: ${empresasDoSender.map(e => `*${e.nome || `#${e.empresa_id}`}*`).join(', ')}.`;
      } else {
      if (!empresaQualificada && !ctx?.pendingText && empresasEscopoAtual.length >= 2) {
        this.log(`[resolverEmpresa] mantendo escopo multiempresa atual: ${empresasEscopoAtual.map(e => e.nome || e.empresa_id).join(', ')}`, 'info');
        return await this._pipelineAll(textoExecucao, empresasEscopoAtual, sender, {
          empresasMencionadasTextos: Array.isArray(ctx?._empresasEscopoAtualTextos) ? ctx._empresasEscopoAtualTextos : empresasEscopoAtual.map(e => e.nome || String(e.empresa_id)),
          empresasMencionadasIds: empresasEscopoAtual.map(e => e.empresa_id),
          _recebidoEm: opts._recebidoEm,
          _timingCtx,
        });
      }
      const resolucao = empresaQualificada?.status === 'resolved'
        ? { status: 'resolved', empresaId: empresaQualificada.empresaId, empresa: empresaQualificada.empresa, origem: 'texto_empresa' }
        : channelStore.resolverEmpresaDoCanal({
            channelId: this._channelId,
            sender,
            texto,
            sessaoEmpresaId: ctx?.empresaId || null,
            pending: !!ctx?.pendingText,
            usarPadrao: false,
            empresasDisponiveis: empresasDoSender,
          });
      this.log(`[resolverEmpresa] status=${resolucao.status} empresas=${resolucao.empresas?.length ?? (resolucao.empresaId || '?')} origem=${resolucao.origem || ''} channelId=${this._channelId}`, 'info');

      if (resolucao.status === 'unauthorized') {
        this.log(`Numero nao autorizado em nenhuma empresa do canal ${this._channelName}: ${sender}`, 'warning');
        return messageTemplates.render(this._empresaId, 'numero_nao_autorizado', {
          numero: this._normalizarNumeroWa(sender),
          canal_nome: this._channelName || '',
        });
      }

      if (resolucao.status === 'ambiguous') {
        this._setSenderContext(sender, { pendingText: texto, empresaId: null });
        return this._formatarClarificacao(resolucao.empresas);
      }

      const wasReset = ctx?.pendingText === '__trocar__';

      if (resolucao.status === 'multi') {
        if (ctx?.lastIntent && String(ctx.lastIntentChannelId || '') === String(this._channelId || '')) {
          this._saveLastIntent(sender, ctx.lastIntent, '__all__');
        }
        this._marcarEscopoMultiEmpresa(sender, resolucao.empresas, {
          textos: resolucao.empresas.map(e => e.nome || String(e.empresa_id)),
        });
        this.log(`[resolverEmpresa] selecao multiempresa por clarificacao: ${resolucao.empresas.map(e => e.nome || e.empresa_id).join(', ')}`, 'info');
        if (wasReset) return `✅ Agora consultando *${resolucao.empresas.map(e => e.nome || `#${e.empresa_id}`).join(' e ')}*.\nPode fazer sua pergunta.`;
        if (ctx?.pendingText) textoExecucao = ctx.pendingText;
        return await this._pipelineAll(textoExecucao, resolucao.empresas, sender, {
          empresasMencionadasTextos: resolucao.empresas.map(e => e.nome || String(e.empresa_id)),
          empresasMencionadasIds: resolucao.empresas.map(e => e.empresa_id),
          _recebidoEm: opts._recebidoEm,
          _timingCtx,
        });
      }

      if (resolucao.status === 'all') {
        if (ctx?.empresaId !== '__all__' && !this._devePreservarContextoAnalitico(ctx, textoExecucao)) {
          this._clearLastIntent(sender);
        }
        this._marcarEscopoMultiEmpresa(sender, resolucao.empresas, { todas: true });
        if (wasReset) return `✅ Agora consultando *todas as empresas*.\nPode fazer sua pergunta.`;
        if (ctx?.pendingText) textoExecucao = ctx.pendingText;
        return await this._pipelineAll(textoExecucao, resolucao.empresas, sender, { _recebidoEm: opts._recebidoEm, _timingCtx });
      }

      if (this._isPedidoPorEmpresa(textoExecucao) && empresasDoSender.length > 1) {
        if (ctx?.lastIntent && String(ctx.lastIntentChannelId || '') === String(this._channelId || '')) {
          this._saveLastIntent(sender, ctx.lastIntent, '__all__');
        }
        this._marcarEscopoMultiEmpresa(sender, empresasDoSender, { todas: true });
        return await this._pipelineAll(textoExecucao, empresasDoSender, sender, { _recebidoEm: opts._recebidoEm, _timingCtx });
      }

      empresaId = resolucao.empresaId;
      empresaResolvida = resolucao.empresa;
      if (ctx?.empresaId && String(ctx.empresaId) !== String(empresaId) && !this._devePreservarContextoAnalitico(ctx, textoExecucao)) {
        // Troca de tenant: limpa lastIntent mas preserva histórico.
        // O IA-OWNER decide semanticamente se herda período/filtros — não o sistema.
        this._clearLastIntentSemHistorico(sender);
      }
      this._setSenderContext(sender, { empresaId, pendingText: null });
      this.log(`Empresa resolvida: #${empresaId} (${resolucao.origem})`, 'info');

      if (wasReset) {
        return `✅ Empresa alterada para *${empresaResolvida?.nome || `#${empresaId}`}*.\nPode fazer sua pergunta.`;
      }

      if (ctx?.pendingText) {
        textoExecucao = ctx.pendingText;
      }
      } // fecha else (not_found tratado acima; resolved/ambiguous/all tratados aqui)
    }

    if (!intentService.temConfiguracaoMinima(empresaId)) {
      this.log(`Empresa #${empresaId} sem datasets/intencoes configurados - consulta ignorada sem acionar IA.`, 'warning');
      const resposta = 'Esta empresa ainda nao possui intencoes e datasets configurados para consultas pelo IA Command.';
      this._registrarInterpretacao({
        empresaId,
        sender,
        texto: textoExecucao,
        intent: {
          intencao: 'desconhecido',
          periodo: { tipo: 'nenhum' },
          filtros: {},
          confianca: 0,
          _provedor: 'nenhum',
          _erro: 'Empresa sem intencoes e datasets configurados.',
          _erroTipo: 'sem_configuracao',
        },
        resultado: {
          tipo: 'erro',
          subtipo: 'sem_configuracao',
          mensagem: resposta,
        },
        resposta,
        duracaoMs: Date.now() - _t0,
      });
      return resposta;
    }

    // ── Resposta a pergunta de filial pendente (Option C multi-filial) ──────────
    const _ctxFilial = this._getSenderContext(sender);
    if (_ctxFilial?._perguntaFilialPendente && _ctxFilial?._intentPendente) {
      const filialParsed   = _parsearRespostaFilial(textoExecucao);
      const intentPendente = {
        ..._ctxFilial._intentPendente,
        filtros: { ...(_ctxFilial._intentPendente.filtros || {}), filial: filialParsed },
      };
      this._setSenderContext(sender, { _perguntaFilialPendente: false, _intentPendente: null, _intentPendenteEmpresaId: null });
      const resultadoPendente   = await intentRouter.rotear(intentPendente, empresaId);
      const respostaFilialFinal = resultadoPendente.resposta_direta
        || 'Não encontrei dados para essa consulta.';
      this._registrarInterpretacao({
        empresaId, sender, texto: textoExecucao,
        intent: intentPendente, resultado: resultadoPendente,
        resposta: respostaFilialFinal, duracaoMs: Date.now() - _t0,
      });
      return respostaFilialFinal;
    }

    // ── Diálogos conversacionais (verificados ANTES da IA) ─────────────────────
    // Mensagens conversacionais (saudações, despedidas, ajuda…) são resolvidas
    // localmente sem consumir nenhum token de IA externa.
    const dialogAntecipado = dialogResolver.resolver(textoExecucao, empresaId);
    if (dialogAntecipado.matched) {
      this.log(`💬 Diálogo conversacional (pré-IA, tipo: ${dialogAntecipado.tipo})`, 'info');
      return await this._responderDialogoComIA({
        empresaId,
        sender,
        texto: textoExecucao,
        dialogo: dialogAntecipado,
        t0: _t0,
      });
    }

    const scopedContexto = this._getScopedLastIntent(sender, empresaId, {
      texto: textoExecucao,
      allowCompatibleFallback: true,
    });
    let contextoAnterior = scopedContexto.intent;
    const lastIntentTs   = scopedContexto.ts;

    // Limite de profundidade conversacional: contexto anterior com nível >= thresholdReset.
    // Limpa contexto + historico e reprocessa a mensagem atual como T1 de nova conversa,
    // prefixando a resposta com uma nota explicativa ao usuário.
    // thresholdReset é desacoplado do buffer de histórico para IA (limiteContexto) para que
    // conversas longas com muitos refinamentos não resetem prematuramente.
    const limiteContexto = this._historicoTurnosConfig(empresaId);
    const thresholdReset = Math.max(limiteContexto * 3, 15);
    let _prefixoReset = null;
    if (contextoAnterior && (contextoAnterior._nivel_contexto || 1) >= thresholdReset) {
      this._clearLastIntent(sender);
      contextoAnterior = null;
      _prefixoReset = `🔄 *Conversa renovada* — atingimos o limite de ${thresholdReset} trocas desta consulta. Processei sua pergunta como início de uma nova consulta.\n\n`;
      this.log(`🔄 Contexto resetado (nível >= ${thresholdReset}); reprocessando mensagem como T1 para sender ${sender}`, 'info');
    }

    // Troca de assunto detectada deterministicamente → descarta contexto antes da IA
    if (contextoAnterior && contextPreCheck.isNewSubject(textoExecucao)) {
      this._clearLastIntent(sender);
      contextoAnterior = null;
      this.log(`🔄 Contexto descartado: novo assunto detectado antes da IA para sender ${sender}`, 'info');
    }

    const _empresasParaIntent = empresaResolvida && this._channelId
      ? channelStore.listarEmpresasDoCanal(this._channelId)
          .filter(e => !e.ocultar_selecao)
          .filter(e => channelStore.senderAutorizadoEmpresa(e.empresa_id, sender))
      : null;
    const empresaQualificadaIntent = _empresasParaIntent
      ? (this._resolverEmpresaQualificadaNoTexto(textoExecucao, _empresasParaIntent)
          || this._resolverEmpresaPorAliasIsolado(textoExecucao, _empresasParaIntent))
      : null;

    const tenantAliases = this._channelId
      ? channelStore.listarEmpresasDoCanal(this._channelId)
          .flatMap(e => [e.nome, ...String(e.aliases || '').split(',').map(a => a.trim())].filter(Boolean))
      : [];
    let intent = await intentService.classificar(textoExecucao, empresaId, {
      contextoAnterior,
      historicoResumido: this._buildHistoricoResumido(sender, empresaId, this._historicoTurnosConfig(empresaId)),
      tenantAliases,
      _systemOrigin: opts._systemOrigin || null,
      _agendamentoModulo: opts._agendamentoModulo || null,
    });
    _timings.intent = Date.now();
    intent._mensagemOriginal = textoExecucao;
    intent._empresaIdContexto = empresaId;
    if (empresaQualificadaIntent && Number(empresaQualificadaIntent.empresaId) === Number(empresaId)) {
      intent._empresaMencionadaTexto = empresaQualificadaIntent.termo;
      intent._empresaMencionadaId = empresaQualificadaIntent.empresaId;
    }
    // Filial/empresa organizacional Lobo Guara — resolve mencao textual desta
    // mensagem contra protheus_company_tree ANTES do merge, para que uma mencao
    // nova sempre vença a herdada. Falha fechada: sem perfil validado ou sem
    // mencao no texto, retorna null e o merge decide herdar/deixar em 'todas'.
    try {
      const loboGuaraFilialResolver = require('../erp/totvs_protheus/SX/lobo-guara-filial-resolver');
      const filialResolvida = loboGuaraFilialResolver.resolverDaMensagem(getDB(), empresaId, textoExecucao);
      if (filialResolvida) intent._filialLoboGuara = filialResolvida;
    } catch (e) {
      this.log(`⚠ Falha ao resolver filial Lobo Guara: ${e.message}`, 'warning');
    }
    intent._remetente = sender;
    if (contextoAnterior) {
      intent = intentMerger.mesclar(intent, contextoAnterior, lastIntentTs, textoExecucao, { ...this._configAnaliticaEmpresa(empresaId), limiteContexto: thresholdReset });
      if (empresaQualificadaIntent && Number(empresaQualificadaIntent.empresaId) === Number(empresaId)) {
        intent._empresaMencionadaTexto = empresaQualificadaIntent.termo;
        intent._empresaMencionadaId = empresaQualificadaIntent.empresaId;
      }
      if (scopedContexto.fallbackEscopo) {
        intent._contextoFallbackEscopo = true;
        intent._contextoEmpresaOrigem = scopedContexto.empresaIdOrigem || null;
      }
    }
    intent._origemExecucao = 'whatsapp';
    intent = this._aplicarGroupByHerdadoContinuidade(intent, contextoAnterior, textoExecucao);
    // Verifica se filtros cadastrais (empresa, cliente, fornecedor) são na verdade tenants do canal.
    // Varre TODOS os campos — não para no primeiro — para capturar multi-tenant ("J2A e C3I").
    if (this._channelId) {
      const empresasCanal = channelStore.listarEmpresasDoCanal(this._channelId)
        .filter(e => !e.ocultar_selecao && channelStore.senderAutorizadoEmpresa(e.empresa_id, sender));
      const tenantTextos = intent._empresasMencionadasTextos ? [...intent._empresasMencionadasTextos] : [];
      const tenantIds = intent._empresasMencionadasIds ? [...intent._empresasMencionadasIds] : [];
      for (const campo of ['empresa', 'cliente', 'fornecedor']) {
        const val = intent.filtros?.[campo];
        if (!val || typeof val !== 'string') continue;
        // Tenta reconhecer como tenant: alias isolado (ex: "CAIEIRA"), nome qualificado
        // (ex: "empresa Caieira do Sul") ou score alto contra o nome completo.
        const verificada = this._resolverEmpresaPorAliasIsolado(val, empresasCanal)
          || this._resolverEmpresaQualificadaNoTexto(val, empresasCanal)
          || (() => {
            const nomeNorm = _normalizarBuscaEmpresa(val);
            const m = nomeNorm && empresasCanal.find(e => _scoreEmpresaTexto(nomeNorm, e) >= 0.75);
            return m ? { status: 'resolved', termo: val, empresaId: m.empresa_id } : null;
          })();
        if (verificada?.status === 'resolved') {
          const termo = verificada.termo || val;
          if (!tenantTextos.includes(termo)) tenantTextos.push(termo);
          if (!tenantIds.includes(verificada.empresaId)) tenantIds.push(verificada.empresaId);
          if (campo !== 'empresa') {
            // Se não há filtro.empresa ainda, promove; se já há, remove o campo cadastral
            if (!intent.filtros.empresa) intent.filtros.empresa = val;
            delete intent.filtros[campo];
            this.log(`⚡ Guard tenant (single): filtros.${campo}="${val}" reconhecido como tenant`, 'info');
          }
        }
      }
      if (tenantTextos.length) {
        intent._empresasMencionadasTextos = tenantTextos;
        intent._empresasMencionadasIds    = tenantIds;
        intent._empresaMencionadaTexto    = tenantTextos.join(' | ');
        intent._empresaMencionadaId       = tenantIds[0];
      }
    }

    this._logCaminhoIntent({ intent, contextoAnterior, escopo: 'single' });

    const filtrosStr = Object.keys(intent.filtros || {}).length
      ? ' | filtros: ' + Object.entries(intent.filtros).map(([k,v]) => `${k}="${v}"`).join(', ')
      : '';
    const periodoStr = intent.periodo?.tipo && intent.periodo.tipo !== 'nenhum'
      ? ` | período: ${intent.periodo.tipo}${intent.periodo.dataInicio ? ` (${intent.periodo.dataInicio} → ${intent.periodo.dataFim})` : ''}`
      : '';
    this.log(`🧠 Intenção: "${intent.intencao}" | motor: ${this._rotuloMotor(intent)} | provedor: ${intent._provedor} | confiança: ${(intent.confianca * 100).toFixed(0)}%${periodoStr}${filtrosStr}`, 'info');
    // Glossario analitico (item pre-existente, bug encontrado em teste real 07/09/2026): quando
    // o glossario pede esclarecimento de dominio (ex: "analise horizontal" sem mencionar
    // vendas/compras/financeiro), intent-service.js retorna precisa_confirmacao=true com
    // _provedor='nenhum' (nao chamou IA principal porque o glossario resolveu isso ANTES).
    // O bloco abaixo (_provedor === 'nenhum') tratava isso como "sem chave de IA/IA falhou" e
    // devolvia a mensagem generica de erro, silenciando a pergunta real de esclarecimento —
    // precisa ser checado ANTES do bloco generico, nao depois.
    if (intent._erroTipo === 'conceito_analitico_ambiguo' && intent.precisa_confirmacao) {
      const perguntaEsclarecimento = intent._erro || 'Preciso que voce confirme sobre qual dado deseja essa consulta.';
      this._registrarInterpretacao({
        empresaId, sender, texto: textoExecucao,
        intent, resultado: { tipo: 'desconhecido', subtipo: 'confirmacao_necessaria', mensagem: perguntaEsclarecimento },
        resposta: perguntaEsclarecimento, duracaoMs: Date.now() - _t0,
      });
      return perguntaEsclarecimento;
    }

    if (intent._provedor === 'nenhum') {
      if (intent._erros?.length) {
        this.log(`❌ IA falhou para empresa #${empresaId}: ${intent._erro}`, 'error');
      } else {
        this.log(`⚠️  Sem chave de IA configurada para empresa #${empresaId} — configure em Configurar IA.`, 'warning');
      }

      // IA falhou e nenhum diálogo bateu — loga para aprendizado e retorna mensagem amigável
      dialogResolver.logarNaoRespondida(textoExecucao, empresaId, sender);
      this.log(`📝 Mensagem sem resposta registrada para aprendizado.`, 'info');
      const respostaFallback = intent._erros?.length
        ? '⚠️ Estou com instabilidade no momento. Pode tentar novamente em instantes?'
        : '⚠️ Ainda não consigo responder a isso. O administrador foi notificado para melhorar minha base de respostas.';
      this._registrarInterpretacao({
        empresaId, sender, texto: textoExecucao,
        intent,
        resultado: { tipo: 'erro', subtipo: 'sem_dialogo', mensagem: respostaFallback },
        resposta: respostaFallback,
        duracaoMs: Date.now() - _t0,
      });
      return respostaFallback;
    }

    if (this._isIntentAiSqlDinamica(intent)) {
      intentService._garantirIntencoesDinamicasPadrao(empresaId);
      intent._historicoResumido = this._buildHistoricoResumido(sender, empresaId, this._historicoTurnosConfig(empresaId));
      if (!Array.isArray(intent._entidadesResolvidas) || !intent._entidadesResolvidas.length) {
        const recuperadas = this._recuperarEntidadesDoHistorico(intent.filtros, intent._historicoResumido);
        if (recuperadas.length) {
          intent._entidadesResolvidas = recuperadas;
          intent._entidadesRecuperadasDoHistorico = true;
        }
      }
      const moduloAutorizacao = this._moduloMonitorIntent(intent);
      const bloqueioModulo = this._verificarAcessoModuloWhatsapp({ empresaId, sender, modulo: moduloAutorizacao });
      if (bloqueioModulo) {
        this.log(`Bloqueio antecipado por modulo: empresa=${empresaId} modulo=${moduloAutorizacao}`, 'info');
        this._registrarInterpretacao({
          empresaId,
          sender,
          texto: textoExecucao,
          intent,
          resultado: bloqueioModulo,
          resposta: bloqueioModulo.resposta_direta,
          duracaoMs: Date.now() - _t0,
        });
        return bloqueioModulo.resposta_direta;
      }
    }
    let resultado = await intentRouter.rotear(intent, empresaId);
    _timings.router = Date.now();
    if (!resultado || typeof resultado !== 'object') {
      this.log(`Roteador retornou resultado inválido (${typeof resultado}) para empresa #${empresaId}. Abortando pipeline.`, 'error');
      return '⚠️ Ocorreu um erro interno ao processar sua consulta. Tente novamente.';
    }

    // Item 6 (glossario analitico): a pergunta acionou o glossario mas nao ha dominio de dado
    // explicito na mensagem (ex: "markup" sem "vendas"/"compras" no texto) — antes de tratar
    // como "desconhecido"/"erro" generico (que cairia nos Hooks 2/3 abaixo, perdendo a chance
    // de reconhecer a proxima resposta do usuario como o dominio), arma a pendencia e devolve
    // a pergunta de esclarecimento diretamente.
    if (resultado._glossarioDominioPendente) {
      const perguntaDominio = resultado.mensagem || resultado.resposta_direta
        || 'Sobre qual dado você quer essa consulta — Faturamento/Vendas, Compras, Financeiro, Fluxo de Caixa, Comissão, Estoque?';
      this._setSenderContext(sender, { _glossarioDominioPendente: resultado._glossarioDominioPendente });
      this._registrarInterpretacao({
        empresaId, sender, texto: textoExecucao,
        intent, resultado: { ...resultado, mensagem: perguntaDominio },
        resposta: perguntaDominio, duracaoMs: Date.now() - _t0,
      });
      return perguntaDominio;
    }

    // Hook 2 — Fallback de continuidade: intent não classificado (desconhecido) +
    // contexto dinâmico ativo → passa mensagem para IA-OWNER como continuidade.
    // A IA-OWNER decide autonomamente se é continuidade real ou nova consulta.
    if (resultado.tipo === 'desconhecido' && contextoAnterior && this._ehIntentDinamica(contextoAnterior)) {
      this.log(`🔄 [Hook2] Fallback continuidade desconhecido→IA-OWNER: "${textoExecucao.slice(0, 60)}" | módulo: ${contextoAnterior._moduloDinamico || contextoAnterior.intencao}`, 'info');
      const intentCont = this._buildIntentContinuidade(contextoAnterior, intent, textoExecucao);
      if (this._isIntentAiSqlDinamica(intentCont)) {
        intentService._garantirIntencoesDinamicasPadrao(empresaId);
        intentCont._historicoResumido = this._buildHistoricoResumido(
          sender, empresaId, this._historicoTurnosConfig(empresaId)
        );
      }
      const resultadoCont = await intentRouter.rotear(intentCont, empresaId);
      if (resultadoCont && resultadoCont.tipo !== 'desconhecido' && resultadoCont.tipo !== 'erro') {
        this.log(`✅ [Hook2] Fallback resolvido: tipo=${resultadoCont.tipo}`, 'info');
        resultado = resultadoCont;
        intent = intentCont;
      } else {
        this.log(`⚠️ [Hook2] Fallback não resolveu (tipo=${resultadoCont?.tipo}), mantendo resposta original`, 'info');
      }
    }

    // Hook 3 — Chat livre: intent ainda desconhecido após todos os fallbacks →
    // passa direto para a IA conversacional sem estrutura de ERP.
    if (resultado.tipo === 'desconhecido') {
      this.log(`💬 [Hook3] Chat livre: "${textoExecucao.slice(0, 60)}"`, 'info');
      try {
        const ai = await conversationService.responder(textoExecucao, empresaId);
        if (ai.ok && ai.resposta) {
          const intentChat = {
            intencao: 'dialogo_conversacional',
            periodo: { tipo: 'nenhum' },
            filtros: {},
            confianca: 1,
            _provedor: ai.provedor || 'ia_chat',
            _mensagemOriginal: textoExecucao,
          };
          this._registrarInterpretacao({
            empresaId, sender, texto: textoExecucao,
            intent: intentChat,
            resultado: { tipo: 'dialogo', resposta_direta: ai.resposta },
            resposta: ai.resposta,
            duracaoMs: Date.now() - _t0,
          });
          // Salva no histórico para que o próximo turno possa herdar a mensagem
          // e a IA-OWNER entender que houve uma troca conversacional antes da consulta
          this._saveLastIntent(sender, intentChat, empresaId);
          return ai.resposta;
        }
      } catch (err) {
        this.log(`[Hook3] Chat livre falhou: ${err.message}`, 'warning');
      }
    }

    this._logResultadoIntent({ intent, resultado, escopo: 'single' });

    // Compras perguntou qual filial — armazena intent pendente e devolve pergunta
    if (resultado.tipo === 'pergunta_filial') {
      const perguntaFilial = resultado.resposta_direta;
      this._setSenderContext(sender, {
        _perguntaFilialPendente: true,
        _intentPendente:         resultado._intentPendente || intent,
        _intentPendenteEmpresaId: empresaId,
      });
      this._registrarInterpretacao({
        empresaId, sender, texto: textoExecucao,
        intent, resultado: { ...resultado, mensagem: perguntaFilial },
        resposta: perguntaFilial, duracaoMs: Date.now() - _t0,
      });
      return perguntaFilial;
    }

    if (resultado.tipo === 'pergunta_entidade') {
      const perguntaEntidade = resultado.resposta_direta;
      this._setSenderContext(sender, {
        _perguntaEntidadePendente: true,
        _opcoesEntidade:          resultado._opcoesEntidade || [],
        _intentPendente:          resultado._intentPendente || intent,
        _intentPendenteEmpresaId: empresaId,
      });
      this._registrarInterpretacao({
        empresaId, sender, texto: textoExecucao,
        intent, resultado: { ...resultado, mensagem: perguntaEntidade },
        resposta: perguntaEntidade, duracaoMs: Date.now() - _t0,
      });
      return perguntaEntidade;
    }

    const intentComPeriodoResolvidoBase = resultado?.periodo_resolvido
      ? { ...intent, periodo: resultado.periodo_resolvido }
      : intent;
    const intentComPeriodoResolvido = this._intentComContextoDoResultado(intentComPeriodoResolvidoBase, resultado, empresaId);

    this.emit('iac-intent', {
      empresaId,
      ...this._metaMonitorIntent(intentComPeriodoResolvido, resultado),
      intencao:        intentComPeriodoResolvido.intencao,
      provedor:        intentComPeriodoResolvido._provedor,
      motor:          this._rotuloMotor(intentComPeriodoResolvido),
      confianca:       intentComPeriodoResolvido.confianca,
      nivel_contexto:  intent._nivel_contexto || 1,
      periodo:         intentComPeriodoResolvido.periodo   || {},
      filtros:         intentComPeriodoResolvido.filtros   || {},
      agrupar_por:     intentComPeriodoResolvido.agrupar_por  || null,
      ordenar_por:     intentComPeriodoResolvido.ordenar_por  || null,
      limite:          intentComPeriodoResolvido.limite        || null,
      dataset_id:      resultado.dataset_id   || null,
      dataset_nome:    resultado.dataset_nome || null,
      resultado_tipo:  resultado.tipo,
      resultado_msg:   resultado.mensagem   || null,
      rows_count:      resultado.rows?.length ?? (resultado.rows === null ? null : resultado.rows?.length ?? null),
      sql_gerado:      resultado.sql_gerado   || null,
      duracao_ms:      resultado.duracao_ms   || null,
    });
    const resposta = this._formatarRespostaResultado(resultado, intentComPeriodoResolvido, {
      empresaId,
      messageTemplates,
      escopo: 'single',
    });

    const _decisaoFormato = await this._decidirFormatoResposta(resultado, intentComPeriodoResolvido, resposta, { empresaId, sender, origem: opts._systemOrigin || null });
    const respostaDecidida = _decisaoFormato.texto;

    // Persiste o intent na sessão para uso como contexto no próximo turno.
    // Salva apenas quando a execução produziu um resultado real (não erro ou desconhecido).
    if (resultado.tipo !== 'erro' && resultado.tipo !== 'desconhecido' && intent.intencao !== 'desconhecido') {
      this._saveLastIntent(sender, intentComPeriodoResolvido, empresaId);
    }

    const _now = Date.now();
    const _timingLog = {
      roteador_ms: _timings.roteador ? _timings.roteador - _timings.inicio : null,
      intent_ms:   _timings.intent   ? _timings.intent   - (_timings.roteador || _timings.inicio) : null,
      router_ms:   _timings.router   ? _timings.router   - (_timings.intent   || _timings.roteador || _timings.inicio) : null,
      total_ms:    _now - _timings.inicio,
    };
    const _formatacaoCaminho = intent?._formatacaoCaminho || resultado?._formatacaoCaminho || null;
    // pipeline_ms = do recebimento da mensagem até aqui (inclui tempo de fila antes do _pipeline)
    const _pipelineMs = _recebidoEm ? (_now - new Date(_recebidoEm).getTime()) : (_now - _t0);

    if (this._channelId && channelStore.listarEmpresasDoCanal(this._channelId).length > 1 && empresaResolvida?.nome) {
      const respostaFinal = (_prefixoReset || '') + messageTemplates.render(empresaId, 'resposta_empresa_prefixo', {
        empresa_nome: empresaResolvida.nome,
        empresa_id: empresaId,
        resposta: respostaDecidida,
        canal_nome: this._channelName || '',
      });
      this.log(`Registrando interpretacao: escopo=single | empresa=${empresaId} | chars=${String(respostaFinal || '').length}`, 'info');
      const _lid = this._registrarInterpretacao({ empresaId, sender, texto: textoExecucao, intent, resultado, resposta: respostaFinal, duracaoMs: _now - _t0, timingJson: _timingLog, formatacaoCaminho: _formatacaoCaminho, recebidoEm: _recebidoEm, pipelineMs: _pipelineMs });
      if (_timingCtx) { _timingCtx.logId = _lid; _timingCtx.recebidoEm = _recebidoEm; }
      this.log(`Interpretacao registrada: escopo=single | empresa=${empresaId}`, 'info');
      await this._enviarAnexoDecisao(_decisaoFormato, sender);
      return respostaFinal;
    }
    const respostaFinal = (_prefixoReset || '') + respostaDecidida;
    this.log(`Registrando interpretacao: escopo=single | empresa=${empresaId} | chars=${String(respostaFinal || '').length}`, 'info');
    const _lid = this._registrarInterpretacao({ empresaId, sender, texto: textoExecucao, intent, resultado, resposta: respostaFinal, duracaoMs: _now - _t0, timingJson: _timingLog, formatacaoCaminho: _formatacaoCaminho, recebidoEm: _recebidoEm, pipelineMs: _pipelineMs });
    if (_timingCtx) { _timingCtx.logId = _lid; _timingCtx.recebidoEm = _recebidoEm; }
    this.log(`Interpretacao registrada: escopo=single | empresa=${empresaId}`, 'info');
    await this._enviarAnexoDecisao(_decisaoFormato, sender);
    return respostaFinal;
  }

  async _pipelineAll(texto, empresas, sender = null, opts = {}) {
    const _t0 = Date.now();
    const _recebidoEmAll  = opts._recebidoEm ? new Date(opts._recebidoEm).toISOString() : null;
    const _timingCtxAll   = opts._timingCtx || null;
    const empresasOrdenadas = this._ordenarEmpresasPipelineAll(empresas);
    // Garante intenções dinâmicas padrão para TODAS as empresas antes do filtro,
    // evitando que empresas recém-cadastradas sejam descartadas por não terem intenções ainda.
    for (const emp of empresasOrdenadas) intentService._garantirIntencoesDinamicasPadrao(emp.empresa_id);
    // Filtra empresas que têm intenções E datasets cadastrados. Se nenhuma qualificar,
    // usa a lista original para ao menos tentar (garante fallback com mensagem adequada).
    const empresasAptas = empresasOrdenadas.filter(e => intentService.temConfiguracaoMinima(e.empresa_id));
    if (empresasAptas.length && empresasAptas.length < empresas.length) {
      this.log(`ℹ️  _pipelineAll: ${empresas.length - empresasAptas.length} empresa(s) sem datasets/intenções ignorada(s).`, 'info');
    }
    const empresasLoop = empresasAptas.length ? empresasAptas : empresasOrdenadas;

    // Tenta classificar usando cada empresa do canal até encontrar uma com IA configurada.
    // classificar() nunca lança — retorna _provedor='nenhum' quando sem chaves.
    const scopedContextAll = sender ? this._getScopedLastIntent(sender, '__all__', {
      texto,
      allowCompatibleFallback: true,
    }) : { intent: null, ts: 0 };
    let contextoAnteriorAll = scopedContextAll.intent;
    const lastIntentTsAll   = scopedContextAll.ts;

    const limiteContextoAll = empresasLoop[0] ? this._historicoTurnosConfig(empresasLoop[0].empresa_id) : 5;
    const thresholdResetAll = Math.max(limiteContextoAll * 3, 15);
    let _prefixoResetAll = null;
    if (contextoAnteriorAll && (contextoAnteriorAll._nivel_contexto || 1) >= thresholdResetAll) {
      if (sender) this._clearLastIntent(sender);
      contextoAnteriorAll = null;
      _prefixoResetAll = `🔄 *Conversa renovada* — atingimos o limite de ${thresholdResetAll} trocas desta consulta. Processei sua pergunta como início de uma nova consulta.\n\n`;
      this.log(`🔄 Contexto (all) resetado (nível >= ${thresholdResetAll}); reprocessando mensagem como T1 para sender ${sender}`, 'info');
    }

    if (contextoAnteriorAll && contextPreCheck.isNewSubject(texto)) {
      if (sender) this._clearLastIntent(sender);
      contextoAnteriorAll = null;
      this.log(`🔄 Contexto (all) descartado: novo assunto detectado antes da IA para sender ${sender}`, 'info');
    }

    let intent = null;
    let fallbackIntent = null;
    const falhasClassificacao = [];
    for (const emp of empresasLoop) {
      const result = await intentService.classificar(texto, emp.empresa_id, {
        contextoAnterior: contextoAnteriorAll,
        historicoResumido: this._buildHistoricoResumido(sender, emp.empresa_id, this._historicoTurnosConfig(emp.empresa_id)),
      });
      if (result._provedor !== 'nenhum') {
        intent = result;
        this.log(`🧠 Intenção (all) via empresa #${emp.empresa_id}: "${intent.intencao}" | motor: ${this._rotuloMotor(intent)} | provedor: ${intent._provedor} | confiança: ${(intent.confianca * 100).toFixed(0)}%`, 'info');
        break;
      }
      if (!fallbackIntent) fallbackIntent = result;
      if (result._erros?.length) {
        const falha = `Empresa #${emp.empresa_id}: ${result._erro}`;
        falhasClassificacao.push(falha);
        if (!contextoAnteriorAll) {
          this.log(`❌ ${falha}`, 'error');
        }
      } else {
        this.log(`⚠️  Empresa #${emp.empresa_id} sem chave de IA configurada — tentando próxima.`, 'warning');
      }
    }
    if (!intent) intent = fallbackIntent || { intencao: 'desconhecido', _provedor: 'nenhum', _erro: 'Nenhuma chave de IA configurada.', confianca: 0, periodo: { tipo: 'nenhum' }, filtros: {}, agrupar_por: null, ordenar_por: null, limite: null, precisa_confirmacao: false };
    intent._mensagemOriginal = texto;
    intent._remetente = sender;
    if (Array.isArray(opts.empresasMencionadasTextos) && opts.empresasMencionadasTextos.length) {
      intent._empresasMencionadasTextos = opts.empresasMencionadasTextos;
      intent._empresasMencionadasIds = Array.isArray(opts.empresasMencionadasIds) ? opts.empresasMencionadasIds : [];
      intent._empresaMencionadaTexto = opts.empresasMencionadasTextos.join(' | ');
    }
    if (contextoAnteriorAll) {
      intent = intentMerger.mesclar(intent, contextoAnteriorAll, lastIntentTsAll, texto, { ...this._configAnaliticaEmpresa(empresasLoop[0]?.empresa_id || empresas[0]?.empresa_id), limiteContexto: thresholdResetAll });
      intent._mensagemOriginal = texto;
      intent._remetente = sender;
      if (Array.isArray(opts.empresasMencionadasTextos) && opts.empresasMencionadasTextos.length) {
        intent._empresasMencionadasTextos = opts.empresasMencionadasTextos;
        intent._empresasMencionadasIds = Array.isArray(opts.empresasMencionadasIds) ? opts.empresasMencionadasIds : [];
        intent._empresaMencionadaTexto = opts.empresasMencionadasTextos.join(' | ');
      }
      if (scopedContextAll.fallbackEscopo) {
        intent._contextoFallbackEscopo = true;
        intent._contextoEmpresaOrigem = scopedContextAll.empresaIdOrigem || null;
      }
    }
    intent = this._aplicarGroupByHerdadoContinuidade(intent, contextoAnteriorAll, texto);
    if (intent._contextoAplicado && falhasClassificacao.length) {
      this.log('ℹ️  IA externa indisponivel, mas a engine interna resolveu pelo contexto da conversa.', 'info');
    }
    const tenantTextosDetectados = intent._empresasMencionadasTextos ? [...intent._empresasMencionadasTextos] : [];
    const tenantIdsDetectados = intent._empresasMencionadasIds ? [...intent._empresasMencionadasIds] : [];
    for (const emp of empresasLoop) {
      const termo = _textoMencionaEmpresaTenant(texto, emp);
      if (!termo) continue;
      if (!tenantTextosDetectados.some(t => _normalizarBuscaEmpresa(t) === _normalizarBuscaEmpresa(termo))) {
        tenantTextosDetectados.push(termo);
      }
      if (!tenantIdsDetectados.map(Number).includes(Number(emp.empresa_id))) {
        tenantIdsDetectados.push(emp.empresa_id);
      }
    }
    if (tenantTextosDetectados.length) {
      intent._empresasMencionadasTextos = tenantTextosDetectados;
      intent._empresasMencionadasIds = tenantIdsDetectados;
      intent._empresaMencionadaTexto = tenantTextosDetectados.join(' | ');
      intent._empresaMencionadaId = tenantIdsDetectados[0];
    }
    // Guard tenant (all): varre empresa/cliente/fornecedor sem parar no primeiro match.
    // Cobre multi-tenant ("J2A e C3I" → empresa="J2A" cliente="C3I") e alias isolado.
    if (this._channelId) {
      const empresasCanal = channelStore.listarEmpresasDoCanal(this._channelId)
        .filter(e => !e.ocultar_selecao && channelStore.senderAutorizadoEmpresa(e.empresa_id, sender));
      const tenantTextos = intent._empresasMencionadasTextos ? [...intent._empresasMencionadasTextos] : [];
      const tenantIds = intent._empresasMencionadasIds ? [...intent._empresasMencionadasIds] : [];
      for (const campo of ['empresa', 'cliente', 'fornecedor']) {
        const val = intent.filtros?.[campo];
        if (!val || typeof val !== 'string') continue;
        const verificada = this._resolverEmpresaPorAliasIsolado(val, empresasCanal)
          || this._resolverEmpresaQualificadaNoTexto(val, empresasCanal)
          || (() => {
            const nomeNorm = _normalizarBuscaEmpresa(val);
            const m = nomeNorm && empresasCanal.find(e => _scoreEmpresaTexto(nomeNorm, e) >= 0.75);
            return m ? { status: 'resolved', termo: val, empresaId: m.empresa_id } : null;
          })();
        if (verificada?.status === 'resolved') {
          const termo = verificada.termo || val;
          if (!tenantTextos.includes(termo)) tenantTextos.push(termo);
          if (!tenantIds.includes(verificada.empresaId)) tenantIds.push(verificada.empresaId);
          if (campo !== 'empresa') {
            if (!intent.filtros.empresa) intent.filtros.empresa = val;
            delete intent.filtros[campo];
            this.log(`⚡ Guard tenant (all): filtros.${campo}="${val}" reconhecido como tenant`, 'info');
          }
        }
      }
      if (tenantTextos.length) {
        intent._empresasMencionadasTextos = tenantTextos;
        intent._empresasMencionadasIds    = tenantIds;
        intent._empresaMencionadaTexto    = tenantTextos.join(' | ');
        intent._empresaMencionadaId       = tenantIds[0];
      }
    }

    this._logCaminhoIntent({ intent, contextoAnterior: contextoAnteriorAll, escopo: 'all' });
    const pedidoPorEmpresa = this._isPedidoPorEmpresa(texto);
    const groupByAll = Array.isArray(intent.group_by) && intent.group_by.length
      ? intent.group_by.map(d => String(d || '').toLowerCase()).filter(Boolean)
      : Array.isArray(intent.agrupar_por_composto) && intent.agrupar_por_composto.length
        ? intent.agrupar_por_composto.map(d => String(d || '').toLowerCase()).filter(Boolean)
        : intent.agrupar_por ? [String(intent.agrupar_por).toLowerCase()] : [];
    const agrupamentoCompostoComEmpresa = pedidoPorEmpresa && groupByAll.includes('empresa') && groupByAll.length >= 2;
    const usarResumoPorEmpresa = pedidoPorEmpresa && !agrupamentoCompostoComEmpresa;
    if (usarResumoPorEmpresa) {
      intent.agrupar_por = 'empresa';
      intent.group_by = ['empresa'];
      intent.agrupar_por_composto = null;
      intent.limite = null;
    }
    // Com 1 empresa no pipeline, usa o ID dela; com múltiplas, usa o ID consolidador do canal.
    const empresaLogId = empresasLoop.length === 1
      ? Number(empresasLoop[0].empresa_id)
      : this._empresaConsolidadoId(empresasLoop, empresas);
    const senderAll = sender || '__all__';

    // Subtipos cujo resposta_direta é significativa para o usuário (domínio ou IA)
    // — devem ser exibidos diretamente em vez da mensagem genérica de sistema.
    const mensagemInconsistenciaPorSubtipo = (subtipo) => {
      if (/ia_indisponivel|sem_chave|cota_esgotada/.test(subtipo || '')) {
        return 'O serviço de IA está indisponível no momento. Aguarde alguns instantes e tente novamente.';
      }
      if (/sem_conexao/.test(subtipo || '')) {
        return 'Não consegui acessar o ERP desta empresa agora. Verifique a conexão do agente local ou peça ao administrador para conferir a integração.';
      }
      if (/contrato_query_plan_invalido|contrato_ia_owner_invalido|sql_invalido|contrato_entidade_sql_invalido/.test(subtipo || '')) {
        return 'Não consegui montar essa consulta com segurança. Tente reformular com mais contexto, informar período e filtros separadamente, ou dividir em duas perguntas menores.';
      }
      if (/contrato_sx3_invalido|funcao_data_protheus_invalida/.test(subtipo || '')) {
        return 'Não consegui validar os campos necessários para essa consulta. Tente reformular com outro filtro ou peça ao administrador para conferir o dataset.';
      }
      if (/periodo_sql_inconsistente|periodo_sql_invalido/.test(subtipo || '')) {
        return 'Não consegui confirmar o período da consulta. Tente informar a data de forma explícita, como "junho de 2026" ou "01/06/2026 a 30/06/2026".';
      }
      if (/sql_nao_extraido|sql_bloqueado|sql_parametro_entidade_pendente/.test(subtipo || '')) {
        return 'Não consegui completar a interpretação com segurança. Reformule a pergunta com o período, a entidade e o indicador desejado.';
      }
      return 'Não consegui executar essa consulta agora. Tente novamente com um período menor ou filtros mais específicos.';
    };
    const SUBTIPOS_DOMINIO_DIRETO = new Set([
      'entidade_nao_encontrada', 'entidade_ia_nao_encontrada',
      'entidade_nao_encontrada_tenant', 'entidade_ambigua_tenant', 'sem_resultado',
      'nao_cadastrado', 'erp_id_nao_configurado', 'modulo_nao_autorizado',
      'acesso_negado_vendedor',
    ]);
    const SUBTIPOS_INCONSISTENCIA_INTERNA = new Set([
      'sql_invalido', 'periodo_sql_invalido', 'funcao_data_protheus_invalida',
      'contrato_query_plan_invalido', 'contrato_sx3_invalido', 'contrato_entidade_sql_invalido', 'filtro_vendedor_ausente',
      'contrato_ia_owner_invalido', 'contrato_entidade_invalido', 'periodo_sql_inconsistente', 'sql_bloqueado', 'sql_nao_extraido',
      'sql_parametro_entidade_pendente',
      'ia_indisponivel', 'sem_chave', 'cota_esgotada',
      'sem_conexao',
    ]);

    if (this._isIntentAiSqlDinamica(intent)) {
      let errosDinamicos = [];
      const errosSemDados = []; // erros de domínio com resposta amigável
      let ultimoResultadoDinamico = null;
      let sqlCanonicoDinamico = null;
      let bloqueioReusoCanonicoDinamico = null;
      let entidadesCanonicoDinamico = [];
      let respostaPlanejadaCanonicaDinamico = null;
      let periodoCanonicoDinamico = null;
      // Variável de interrupção: quando uma empresa retorna pergunta_filial/pergunta_entidade,
      // o _pipelineAll deve encerrar imediatamente. Usada para propagar a interrupção
      // do interior de _processarEmpresa (que não é mais o return direto do _pipelineAll).
      let _respostaInterrupcao = null;
      const sucessosDinamicos = [];
      let contratoSaidaDinamico = null;
      let contratoSaidaEmpresaOrigem = null;
      const pendentesRetryCanonico = [];
      const subtiposRetryCanonico = new Set([
        'contrato_entidade_invalido',
        'contrato_ia_owner_invalido',
        'contrato_sx3_invalido',
        'contrato_entidade_sql_invalido',
        'periodo_sql_inconsistente',
        'sql_parametro_entidade_pendente',
        'sql_nao_extraido',
      ]);
      const moduloAutorizacaoAll = this._moduloMonitorIntent(intent);
      const empresasBloqueadasPorModulo = [];
      // Herança de escopo: se o contexto anterior restringia empresas específicas
      // e o turno atual é refinamento (não menciona novas empresas), restringe o loop
      // às empresas herdadas para que o detalhe responda apenas o escopo anterior.
      let empresasProcessamento = empresasLoop;
      if (contextoAnteriorAll && intent._contextoAplicado) {
        const idsHerdados = Array.isArray(intent._empresasMencionadasIds) && intent._empresasMencionadasIds.length
          ? intent._empresasMencionadasIds.map(Number)
          : null;
        if (idsHerdados && idsHerdados.length < empresasLoop.length) {
          const filtradas = empresasLoop.filter(e => idsHerdados.includes(Number(e.empresa_id)));
          if (filtradas.length) {
            empresasProcessamento = filtradas;
            this.log(`[All] Escopo herdado do contexto anterior: empresas restringidas a [${idsHerdados.join(',')}]`, 'info');
          }
        }
      }
      if (moduloAutorizacaoAll) {
        empresasBloqueadasPorModulo.push(
          ...empresasProcessamento
            .map(emp => ({ emp, bloqueio: this._verificarAcessoModuloWhatsapp({ empresaId: emp.empresa_id, sender, modulo: moduloAutorizacaoAll }) }))
            .filter(x => x.bloqueio)
        );
        empresasProcessamento = empresasProcessamento.filter(emp =>
          !empresasBloqueadasPorModulo.some(b => Number(b.emp.empresa_id) === Number(emp.empresa_id))
        );
        for (const { emp, bloqueio } of empresasBloqueadasPorModulo) {
          const nomeEmpresa = emp.nome || `Empresa #${emp.empresa_id}`;
          this.log(`[All] Bloqueio antecipado por modulo: empresa=${emp.empresa_id} modulo=${moduloAutorizacaoAll}`, 'info');
          this._registrarInterpretacao({
            empresaId: emp.empresa_id,
            sender: senderAll,
            texto,
            intent: { ...intent, _escopoExecucao: 'whatsapp_all' },
            resultado: bloqueio,
            resposta: bloqueio.resposta_direta,
            duracaoMs: Date.now() - _t0,
          });
          errosSemDados.push({ nomeEmpresa, resposta: bloqueio.resposta_direta, resultado: bloqueio, emp, _registrado: true });
        }
        if (!empresasProcessamento.length) {
          const respostasUnicas = [...new Set(empresasBloqueadasPorModulo.map(b => String(b.bloqueio.resposta_direta || '').trim()).filter(Boolean))];
          const resposta = respostasUnicas.length === 1
            ? respostasUnicas[0]
            : empresasBloqueadasPorModulo.map(({ emp, bloqueio }) => `*${emp.nome || `Empresa #${emp.empresa_id}`}*\n${bloqueio.resposta_direta}`).join('\n\n');
          const resultadoBloqueio = {
            tipo: 'erro',
            subtipo: 'modulo_nao_autorizado',
            resposta_direta: resposta,
            empresas_bloqueadas: empresasBloqueadasPorModulo.map(b => b.emp.empresa_id),
          };
          const _nowBloq = Date.now();
          const _pmBloq = _recebidoEmAll ? (_nowBloq - new Date(_recebidoEmAll).getTime()) : (_nowBloq - _t0);
          const _lidBloq = this._registrarInterpretacao({
            empresaId: empresaLogId,
            sender: senderAll,
            texto,
            intent,
            resultado: resultadoBloqueio,
            resposta,
            duracaoMs: _nowBloq - _t0,
            recebidoEm: _recebidoEmAll,
            pipelineMs: _pmBloq,
          });
          if (_timingCtxAll) { _timingCtxAll.logId = _lidBloq; _timingCtxAll.recebidoEm = _recebidoEmAll; }
          return resposta;
        }
      }
      const moduloDinamicoAll = this._moduloMonitorIntent(intent);
      if (moduloDinamicoAll === 'faturamento' && empresasProcessamento.length > 1) {
        const comEstadoDataset = empresasProcessamento.map((emp, idx) => {
          let temDatasetView = false;
          try {
            temDatasetView = !!semanticDatasetResolver.resolverDatasetView({
              empresaId: emp.empresa_id,
              modulo: 'faturamento',
              spec: 'faturamento',
              mensagem: texto,
            })?.dataset;
          } catch (_) {}
          return { emp, idx, temDatasetView };
        });
        if (comEstadoDataset.some(x => x.temDatasetView) && comEstadoDataset.some(x => !x.temDatasetView)) {
          empresasProcessamento = comEstadoDataset
            .sort((a, b) => Number(a.temDatasetView) - Number(b.temDatasetView) || a.idx - b.idx)
            .map(x => x.emp);
          this.log('[All] Dataset View: priorizando empresa sem view para gerar SQL/aliases de referencia.', 'info');
        }
      }
      const diagnosticoErroEmpresa = ({ emp, resultado, respostaUsuario, retryPendente = false, retryExecutado = false, retrySucesso = false, canonicoOrigem = null }) => {
        const subtipo = resultado?.subtipo || resultado?.tipo || 'erro';
        const nomeEmpresa = emp?.nome || `Empresa #${emp?.empresa_id || 'n/a'}`;
        const sqlErro = resultado?._sql_validacao_erro
          || resultado?._sql_auditoria?.erro
          || resultado?.mensagem
          || resultado?.resposta_direta
          || null;
        const tituloPorSubtipo = {
          contrato_entidade_invalido: 'SQL gerado nao aplicou a entidade resolvida',
          contrato_ia_owner_invalido: 'SQL gerado nao passou no contrato IA-OWNER',
          contrato_sx3_invalido: 'SQL gerado usa campo incompatível com SX3 da empresa',
          contrato_entidade_sql_invalido: 'SQL gerado possui filtro de entidade incompatível',
          sql_parametro_entidade_pendente: 'SQL canonico ficou com parametro de entidade pendente',
          sql_nao_extraido: 'IA nao retornou um SQL executavel',
          entidade_nao_encontrada_tenant: 'Entidade nao encontrada no cadastro da empresa',
          entidade_ambigua_tenant: 'Entidade ambigua no cadastro da empresa',
          resultado_invalido_roteador: 'Roteador retornou resultado invalido',
          resultado_invalido_retry_canonico: 'Retry canonico retornou resultado invalido',
          sql_canonico_reuso_bloqueado: 'Reuso do SQL canonico foi bloqueado',
          contrato_saida_multiempresa_invalido: 'Retorno da empresa nao segue o contrato de saida multiempresa',
          resultado_dinamico_nao_tratado: 'Resultado dinamico nao foi tratado pelo pipeline',
          excecao_pipeline_multiempresa: 'Excecao inesperada no pipeline multiempresa',
          excecao_retry_canonico: 'Excecao inesperada no retry canonico',
        };
        const acaoSistema = retrySucesso
          ? `Empresa recuperada com retry canonico usando SQL base da empresa #${canonicoOrigem || 'n/a'}.`
          : retryExecutado
            ? `Retry canonico executado usando SQL base da empresa #${canonicoOrigem || 'n/a'}, mas a empresa ainda retornou erro.`
            : retryPendente
              ? 'Empresa aguardara retry quando outra empresa gerar um SQL canonico reutilizavel.'
              : 'Erro registrado sem retry canonico automatico para preservar a seguranca da consulta.';
        return {
          codigo: subtipo,
          empresa_id: emp?.empresa_id || null,
          empresa_nome: nomeEmpresa,
          titulo: tituloPorSubtipo[subtipo] || 'Falha tecnica ao processar a empresa',
          descricao: respostaUsuario || resultado?.resposta_direta || resultado?.mensagem || 'A consulta nao foi concluida para esta empresa.',
          detalhe: sqlErro,
          sql_gerado: resultado?.sql_gerado || null,
          sql_final_executado: resultado?._sql_auditoria?.sql_final_executado || null,
          retry_pendente: !!retryPendente,
          retry_executado: !!retryExecutado,
          retry_sucesso: !!retrySucesso,
          canonico_empresa_origem: canonicoOrigem || null,
          acao_sistema: acaoSistema,
        };
      };
      const registrarAnomaliaDinamica = ({ emp, intentExecucao = null, subtipo, mensagem, detalhe = null, retryExecutado = false, retrySucesso = false, canonicoOrigem = null }) => {
        const resultadoAnomalia = {
          tipo: 'erro',
          subtipo: subtipo || 'anomalia_multiempresa',
          resposta_direta: mensagem || 'Anomalia tecnica registrada no processamento multiempresa.',
          mensagem: detalhe || mensagem || null,
        };
        resultadoAnomalia._diagnostico_tecnico = diagnosticoErroEmpresa({
          emp,
          resultado: resultadoAnomalia,
          respostaUsuario: mensagem,
          retryExecutado,
          retrySucesso,
          canonicoOrigem,
        });
        this._registrarInterpretacao({
          empresaId: emp?.empresa_id || empresaLogId,
          sender: senderAll,
          texto,
          intent: intentExecucao || { ...intent, _escopoExecucao: 'whatsapp_all' },
          resultado: resultadoAnomalia,
          resposta: mensagem || resultadoAnomalia.resposta_direta,
          duracaoMs: Date.now() - _t0,
        });
        return resultadoAnomalia;
      };
      const colunasContratoSaida = rows => {
        if (!Array.isArray(rows) || !rows.length || !rows[0] || typeof rows[0] !== 'object') return [];
        return Object.keys(rows[0]);
      };
      const colunaContratoCanonica = col => {
        const c = String(col || '').toLowerCase();
        if (/^(faturamento|total_faturamento|faturamento_total|total_faturado|valor_total)$/.test(c)) return 'faturamento_total';
        if (/^(quantidade|total_quantidade|quantidade_total)$/.test(c)) return 'quantidade_total';
        if (/^(competencia|ano_mes|aaaamm)$/.test(c)) return 'competencia';
        if (/^(cfop|d2_cf|cod_fiscal|codigo_fiscal)$/.test(c)) return 'cfop';
        if (/^(tes|d2_tes|tipo_saida|tipo_entrada)$/.test(c)) return 'tes';
        if (/^(cliente|a1_nome|a1_nreduz|f2_cliente)$/.test(c)) return 'cliente';
        if (/^(produto|b1_desc|d2_cod)$/.test(c)) return 'produto';
        if (/^(vendedor|a3_nome|a3_cod|f2_vend1)$/.test(c)) return 'vendedor';
        if (/^(negocio|b1_grupo|grupo)$/.test(c)) return 'negocio';
        if (/^(preco_medio|preco_medio_venda|ticket_medio|valor_medio)$/.test(c)) return 'preco_medio_venda';
        return c;
      };
      const normalizarRowsContratoSaida = rows => {
        if (!Array.isArray(rows)) return rows;
        return rows.map(row => {
          if (!row || typeof row !== 'object') return row;
          const out = {};
          for (const [col, valor] of Object.entries(row)) {
            const canon = colunaContratoCanonica(col);
            if (out[canon] === undefined) {
              out[canon] = valor;
              continue;
            }
            const atual = Number(out[canon]);
            const novo = Number(valor);
            out[canon] = Number.isFinite(atual) && Number.isFinite(novo) ? atual + novo : valor;
          }
          return out;
        });
      };
      const colunasContratoCanonicas = cols => (cols || []).map(colunaContratoCanonica);
      const contratosSaidaIguais = (esperado, recebido) =>
        Array.isArray(esperado)
        && Array.isArray(recebido)
        && colunasContratoCanonicas(esperado).length === colunasContratoCanonicas(recebido).length
        && colunasContratoCanonicas(esperado).every((col, idx) => col === colunasContratoCanonicas(recebido)[idx]);
      const erroContratoSaida = (emp, intentExecucao, colunasAtuais, retryExecutado = false, canonicoOrigem = null) => {
        const nomeEmpresaErro = emp?.nome || `Empresa #${emp?.empresa_id || 'n/a'}`;
        const mensagem = `${nomeEmpresaErro}: retorno com colunas diferentes do contrato multiempresa; consolidacao bloqueada para evitar total incorreto.`;
        const detalhe = JSON.stringify({
          empresa_origem: contratoSaidaEmpresaOrigem,
          colunas_esperadas: contratoSaidaDinamico || [],
          colunas_recebidas: colunasAtuais || [],
        });
        if (!errosDinamicos.includes(mensagem)) errosDinamicos.push(mensagem);
        registrarAnomaliaDinamica({
          emp,
          intentExecucao,
          subtipo: 'contrato_saida_multiempresa_invalido',
          mensagem,
          detalhe,
          retryExecutado,
          canonicoOrigem,
        });
      };
      const registrarSucessoDinamico = (emp, intentExecucao, resultado, respostaAiSql, nomeEmpresa, rows, registrado = true) => {
        const rowsCanonicas = normalizarRowsContratoSaida(rows || []);
        const colunasAtuais = colunasContratoSaida(rowsCanonicas);
        if (colunasAtuais.length) {
          if (!contratoSaidaDinamico) {
            contratoSaidaDinamico = colunasAtuais;
            contratoSaidaEmpresaOrigem = emp?.empresa_id || null;
          } else if (!contratosSaidaIguais(contratoSaidaDinamico, colunasAtuais)) {
            erroContratoSaida(
              emp,
              intentExecucao,
              colunasAtuais,
              !!(resultado?._retry_canonico || intentExecucao?._usarSqlCanonicoWhatsappAll),
              resultado?._sqlCanonicoEmpresaOrigem || intentExecucao?._sqlCanonicoEmpresaOrigem || null
            );
            return false;
          }
        }
        const intentExecucaoContextual = this._intentComContextoDoResultado(intentExecucao, resultado, emp.empresa_id);
        sucessosDinamicos.push({
          empresaId: emp.empresa_id,
          intentExecucao: intentExecucaoContextual,
          resultado,
          nomeEmpresa,
          resposta: respostaAiSql,
          rows: rowsCanonicas || [],
          _registrado: registrado,
        });
        return true;
      };
      const limparFiltroTenantExecucaoAll = (intentBase) => {
        const out = { ...(intentBase || {}) };
        const filtros = { ...(out.filtros || {}) };
        const valorEmpresa = filtros.empresa;
        const temEmpresasEscopo = empresasProcessamento.length > 1;
        if (temEmpresasEscopo && valorEmpresa !== undefined && valorEmpresa !== null) {
          delete filtros.empresa;
          out._filtroEmpresaRemovidoPorEscopoAll = valorEmpresa;
        }
        if (temEmpresasEscopo && out._orquestradorContrato?.filtros?.empresa !== undefined) {
          out._orquestradorContrato = {
            ...out._orquestradorContrato,
            filtros: { ...(out._orquestradorContrato.filtros || {}) },
          };
          delete out._orquestradorContrato.filtros.empresa;
        }
        if (temEmpresasEscopo && out._filtroEntidadeExplicitaMensagem?.campo === 'empresa') {
          delete out._filtroEntidadeExplicitaMensagem;
        }
        out.filtros = filtros;
        return out;
      };
      const tentarRetryCanonicoPendentes = async () => {
        if (!sqlCanonicoDinamico || bloqueioReusoCanonicoDinamico || !pendentesRetryCanonico.length) return;
        const pendentes = pendentesRetryCanonico.splice(0);
        for (const pendente of pendentes) {
          const empRetry = pendente.emp;
          const nomeEmpresaRetry = empRetry.nome || `Empresa #${empRetry.empresa_id}`;
          try {
            const historicoRetry = this._buildHistoricoResumido(sender, empRetry.empresa_id, this._historicoTurnosConfig(empRetry.empresa_id));
            const entidadesRetry = this._entidadesParaExecucaoAll(
              intent,
              empRetry.empresa_id,
              historicoRetry,
              sqlCanonicoDinamico,
              entidadesCanonicoDinamico
            );
            const intentRetry = {
              ...limparFiltroTenantExecucaoAll(intent),
              ...(entidadesRetry.length ? { _entidadesResolvidas: entidadesRetry } : {}),
              _mensagemOriginal: texto,
              _remetente: sender,
              _escopoExecucao: 'whatsapp_all',
              _historicoResumido: historicoRetry,
              _usarSqlCanonicoWhatsappAll: true,
              _sqlCanonicoOriginal: sqlCanonicoDinamico,
              _sqlCanonicoEmpresaOrigem: pendente.empresaCanonicoOrigem || sucessosDinamicos[0]?.empresaId || null,
              _respostaPlanejadaCanonica: respostaPlanejadaCanonicaDinamico,
              _periodoCanonicoResolvido: periodoCanonicoDinamico,
            };
            this.log(`[All] Retry canonico para empresa #${empRetry.empresa_id} usando SQL definido pela empresa #${intentRetry._sqlCanonicoEmpresaOrigem || 'n/a'}.`, 'info');
            const resultadoRetry = await intentRouter.rotear(intentRetry, empRetry.empresa_id);
            if (!resultadoRetry || typeof resultadoRetry !== 'object') {
              this.log(`[All] Retry canonico empresa #${empRetry.empresa_id}: resultado invalido (${typeof resultadoRetry}).`, 'error');
              registrarAnomaliaDinamica({
                emp: empRetry,
                intentExecucao: intentRetry,
                subtipo: 'resultado_invalido_retry_canonico',
                mensagem: 'Retry canonico retornou resultado invalido.',
                detalhe: `typeof=${typeof resultadoRetry}`,
                retryExecutado: true,
                canonicoOrigem: intentRetry._sqlCanonicoEmpresaOrigem,
              });
              continue;
            }
            this._logResultadoIntent({ intent: intentRetry, resultado: resultadoRetry, escopo: 'all_retry_canonico' });
            ultimoResultadoDinamico = { empresaId: empRetry.empresa_id, resultado: resultadoRetry };
            if (resultadoRetry.tipo === 'sucesso_ai_sql') {
              errosDinamicos = errosDinamicos.filter(e => e !== pendente.erroMsg);
              const diagnosticoRetry = diagnosticoErroEmpresa({
                emp: empRetry,
                resultado: pendente.resultado,
                respostaUsuario: pendente.respostaUsuario,
                retryExecutado: true,
                retrySucesso: true,
                canonicoOrigem: intentRetry._sqlCanonicoEmpresaOrigem,
              });
              this.emit('iac-intent', {
                empresaId:      empRetry.empresa_id,
                ...this._metaMonitorIntent(intentRetry, resultadoRetry),
                intencao:       intent.intencao,
                provedor:       intent._provedor,
                motor:          this._rotuloMotor(intent),
                confianca:      intent.confianca,
                nivel_contexto: intent._nivel_contexto || 1,
                periodo:        intent.periodo  || {},
                filtros:        intent.filtros  || {},
                agrupar_por:    intent.agrupar_por  || null,
                ordenar_por:    intent.ordenar_por  || null,
                limite:         intent.limite        || null,
                dataset_id:     null,
                dataset_nome:   resultadoRetry.dataset_nome || null,
                resultado_tipo: 'sucesso_ai_sql',
                resultado_msg:  null,
                rows_count:     resultadoRetry.rows?.length || 0,
                sql_gerado:     resultadoRetry.sql_gerado   || null,
                duracao_ms:     resultadoRetry.duracao_ms   || null,
              });
              const respostaRetry = responseFormatter.formatar(resultadoRetry, intentRetry, {
                empresaId: empRetry.empresa_id,
                messageTemplates,
                humanizarResposta: true,
                sugerirComparacao: true,
              });
              const resultadoRetryRegistrado = {
                ...resultadoRetry,
                _retry_canonico: true,
                _retry_canonico_motivo: pendente.subtipoErro || pendente.resultado?.subtipo || null,
                _diagnostico_tecnico: diagnosticoRetry,
              };
              this._registrarInterpretacao({
                empresaId: empRetry.empresa_id,
                sender: senderAll,
                texto,
                intent: intentRetry,
                resultado: {
                  ...resultadoRetryRegistrado,
                  duracao_ms: resultadoRetry.duracao_ms ?? (Date.now() - _t0),
                },
                resposta: respostaRetry,
                duracaoMs: resultadoRetry.duracao_ms ?? (Date.now() - _t0),
              });
              registrarSucessoDinamico(empRetry, intentRetry, resultadoRetryRegistrado, respostaRetry, nomeEmpresaRetry, resultadoRetry.rows || [], true);
            } else if (resultadoRetry.tipo === 'erro' && resultadoRetry.resposta_direta) {
              const diagnosticoRetryErro = diagnosticoErroEmpresa({
                emp: empRetry,
                resultado: resultadoRetry,
                respostaUsuario: resultadoRetry.resposta_direta,
                retryExecutado: true,
                retrySucesso: false,
                canonicoOrigem: intentRetry._sqlCanonicoEmpresaOrigem,
              });
              this._registrarInterpretacao({
                empresaId: empRetry.empresa_id,
                sender: senderAll,
                texto,
                intent: intentRetry,
                resultado: { ...resultadoRetry, _retry_canonico: true, _diagnostico_tecnico: diagnosticoRetryErro },
                resposta: resultadoRetry.resposta_direta,
                duracaoMs: resultadoRetry.duracao_ms ?? (Date.now() - _t0),
              });
            }
          } catch (err) {
            this.log(`[All] Retry canonico empresa #${empRetry.empresa_id} falhou: ${err.message}`, 'warning');
            registrarAnomaliaDinamica({
              emp: empRetry,
              subtipo: 'excecao_retry_canonico',
              mensagem: 'Retry canonico falhou por excecao inesperada.',
              detalhe: err.message,
              retryExecutado: true,
            });
          }
        }
      };
      for (const emp of empresasProcessamento) intentService._garantirIntencoesDinamicasPadrao(emp.empresa_id);

      // ── Paralelismo com SQL Canônico ─────────────────────────────────────────
      // Fase A: empresa líder (índice 0) roda sequencialmente para gerar o SQL
      //         canônico via IA. Isso garante que retry da líder seja resolvido
      //         antes de iniciar as seguidoras, evitando retry duplicado em paralelo.
      // Fase B: empresas seguidoras rodam em Promise.all usando o SQL canônico
      //         já validado — sem chamada de IA, apenas adaptação de sufixo SX2.
      //         Se uma seguidora falhar, entra em pendentesRetryCanonico e o retry
      //         usa o canônico existente (nunca chama IA de novo).
      const _processarEmpresa = async (emp) => {
        try {
          _tracePipelineWhatsapp('all_empresa_inicio', {
            empresa_id: emp?.empresa_id,
            empresa_nome: emp?.nome || null,
            intencao: intent?.intencao || null,
            tem_sql_canonico: !!sqlCanonicoDinamico,
          });
          if (bloqueioReusoCanonicoDinamico) {
            const nomeEmpresa = emp.nome || `Empresa #${emp.empresa_id}`;
            const resposta = `O SQL canonico unico nao pode ser adaptado com seguranca para ${nomeEmpresa}: ${bloqueioReusoCanonicoDinamico}.`;
            errosDinamicos.push(`${nomeEmpresa}: ${resposta}`);
            this.log(`[All] ${resposta} Nenhum SQL adicional sera gerado.`, 'warning');
            registrarAnomaliaDinamica({
              emp,
              subtipo: 'sql_canonico_reuso_bloqueado',
              mensagem: resposta,
              detalhe: bloqueioReusoCanonicoDinamico,
            });
            return; // dentro de _processarEmpresa — equivale a continue no loop original
          }
          const _historicoEmp = this._buildHistoricoResumido(sender, emp.empresa_id, this._historicoTurnosConfig(emp.empresa_id));
          let _entidadesEmpFinal = this._entidadesParaExecucaoAll(
            intent,
            emp.empresa_id,
            _historicoEmp,
            sqlCanonicoDinamico,
            entidadesCanonicoDinamico
          );

          // Segurança multiempresa: se o SQL canônico contém placeholder vendedor_fixo_seguranca,
          // resolver o código ERP do remetente para ESTA empresa antes de executar.
          // Cada empresa usa seu próprio cadastro — nunca o código da empresa líder.
          if (sqlCanonicoDinamico && sender && _entidadesEmpFinal.some(e => e?.tipo === 'vendedor_fixo_seguranca')) {
            const resolucao = comissaoIAOwnerSpec.resolverVendedorFixoPorEmpresa(sender, emp.empresa_id);
            if (resolucao.estado === 'nao_cadastrado') {
              // Número não autorizado nesta empresa: bloquear sem expor dados
              const nomeEmpresa = emp.nome || `Empresa #${emp.empresa_id}`;
              this.log(`[All] Segurança: ${sender} não cadastrado na empresa #${emp.empresa_id} para comissão. Execução bloqueada.`, 'warning');
              errosDinamicos.push(`${nomeEmpresa}: número não autorizado para consulta de comissão.`);
              return;
            }
            if (resolucao.estado === 'sem_codigo_vendedor') {
              const nomeEmpresa = emp.nome || `Empresa #${emp.empresa_id}`;
              this.log(`[All] Segurança: ${sender} é vendedor na empresa #${emp.empresa_id} mas sem erp_id. Execução bloqueada.`, 'warning');
              errosDinamicos.push(`${nomeEmpresa}: código ERP do vendedor não configurado.`);
              return;
            }
            if (resolucao.estado === 'gestor') {
              // Gestor: remove o placeholder de segurança — SQL sem filtro de vendedor
              _entidadesEmpFinal = _entidadesEmpFinal.filter(e => e?.tipo !== 'vendedor_fixo_seguranca');
              this.log(`[All] Segurança: ${sender} é gestor na empresa #${emp.empresa_id} — sem filtro de vendedor.`, 'info');
            } else if (resolucao.estado === 'vendedor') {
              // Vendedor: substituir pela entidade com o código correto desta empresa
              _entidadesEmpFinal = _entidadesEmpFinal.map(e =>
                e?.tipo === 'vendedor_fixo_seguranca'
                  ? { ...e, codigo: resolucao.codigo, nome: resolucao.nome }
                  : e
              );
              this.log(`[All] Segurança: ${sender} é vendedor na empresa #${emp.empresa_id} — filtro vendedor='${resolucao.codigo}'.`, 'info');
            }
            // sem_restricao / sem_remetente: mantém entidades sem alteração
          }

          const intentExecucao = {
            ...limparFiltroTenantExecucaoAll(intent),
            ...(_entidadesEmpFinal.length ? { _entidadesResolvidas: _entidadesEmpFinal } : {}),
            _mensagemOriginal: texto,
            _remetente: sender,
            _escopoExecucao: 'whatsapp_all',
            _origemExecucao: opts._origemExecucao === 'chat' ? 'chat' : 'whatsapp',
            _historicoResumido: _historicoEmp,
            // Escopo de filial Lobo Guara por empresa (IA Command, chat embutido —
            // arvore de selecao). opts.escopoFilialPorEmpresa so e populado pelo
            // caminho multiempresa do chat embutido (protheus_whatsapp/service.js);
            // os demais chamadores de _pipelineAll (WhatsApp real, texto livre)
            // nunca preenchem este campo em opts, entao este spread e sempre {}
            // pra eles — comportamento identico ao anterior a esta mudanca.
            ...(opts.escopoFilialPorEmpresa?.[emp.empresa_id] ? { _filialLoboGuara: opts.escopoFilialPorEmpresa[emp.empresa_id] } : {}),
            ...(sqlCanonicoDinamico
              ? {
                  _usarSqlCanonicoWhatsappAll: true,
                  _sqlCanonicoOriginal: sqlCanonicoDinamico,
                  _sqlCanonicoEmpresaOrigem: sucessosDinamicos[0]?.empresaId || null,
                  _respostaPlanejadaCanonica: respostaPlanejadaCanonicaDinamico,
                  _periodoCanonicoResolvido: periodoCanonicoDinamico,
                }
              : {}),
          };
          _tracePipelineWhatsapp('all_rotear_inicio', {
            empresa_id: emp?.empresa_id,
            intencao: intentExecucao?.intencao || null,
            reuso_canonico: !!intentExecucao?._usarSqlCanonicoWhatsappAll,
            historico_turnos: Array.isArray(intentExecucao?._historicoResumido) ? intentExecucao._historicoResumido.length : 0,
          });
          let resultado = await intentRouter.rotear(intentExecucao, emp.empresa_id);
          _tracePipelineWhatsapp('all_rotear_fim', {
            empresa_id: emp?.empresa_id,
            tipo: resultado?.tipo || null,
            subtipo: resultado?.subtipo || null,
            rows: Array.isArray(resultado?.rows) ? resultado.rows.length : null,
            duracao_ms: resultado?.duracao_ms ?? null,
            tem_sql: !!resultado?.sql_gerado,
            tem_sql_canonico: !!resultado?._sql_canonico,
          });
          if (!resultado || typeof resultado !== 'object') {
            this.log(`[All] Empresa #${emp.empresa_id}: resultado inválido do roteador (${typeof resultado}). Ignorando.`, 'error');
            const erroMsg = `${emp.nome || `Empresa #${emp.empresa_id}`}: erro interno no roteador.`;
            errosDinamicos.push(erroMsg);
            registrarAnomaliaDinamica({
              emp,
              intentExecucao,
              subtipo: 'resultado_invalido_roteador',
              mensagem: 'Roteador retornou resultado invalido no processamento multiempresa.',
              detalhe: `typeof=${typeof resultado}`,
            });
            return; // dentro de _processarEmpresa — equivale a continue no loop original
          }
          this._logResultadoIntent({ intent: intentExecucao, resultado, escopo: 'all' });
          ultimoResultadoDinamico = { empresaId: emp.empresa_id, resultado };

          if (resultado.tipo === 'sucesso_ai_sql') {
            const origemSqlCanonico = String(resultado._pipeline_origem || resultado._sql_canonico_origem || '').toLowerCase();
            const sqlCanonicoEhDatasetSemantico = origemSqlCanonico === 'dataset_semantico';
            if (!sqlCanonicoDinamico && resultado._sql_canonico && sqlCanonicoEhDatasetSemantico) {
              resultado._sql_canonico_reuso_tecnico_permitido = false;
              resultado._sql_canonico_reuso_permitido = false;
              resultado._sql_canonico_reuso_motivo = 'dataset_semantico_nao_reutilizavel_entre_empresas';
              this.log(`[All] SQL da empresa #${emp.empresa_id} veio de dataset semantico; nao sera reutilizado como canonico para outras empresas.`, 'info');
            }
            if (!sqlCanonicoDinamico && resultado._sql_canonico && !sqlCanonicoEhDatasetSemantico) {
              _tracePipelineWhatsapp('all_canonico_inicio', {
                empresa_id: emp?.empresa_id,
                sql_canonico_chars: String(resultado._sql_canonico || '').length,
                entidades: Array.isArray(resultado._entidadesResolvidas) ? resultado._entidadesResolvidas.length : 0,
              });
              const moduloCanonico = this._moduloMonitorIntent(intentExecucao, resultado);
              const entidadesCanonico = Array.isArray(resultado._entidadesResolvidas) ? resultado._entidadesResolvidas : [];
              const canonico = this._sqlCanonicoParametrizado(resultado, moduloCanonico);
              const reusoCanonico = this._podeReusarSqlCanonicoComEntidades(entidadesCanonico, canonico);
              // Strip any company-specific physical suffixes (e.g. SF2990, SF2020) before storing
              // the canonical SQL. The module-runner applies adaptarSqlCanonicoPorSX2 per-company
              // at execution time, so the stored SQL must be suffix-free to be safely reusable
              // across tenants with different SX2 maps — regardless of SQL origin (ia_owner or not).
              const sqlCanonicoParaReuso = canonico.sql ? sx2SqlNormalizer.sqlParaCanonico(canonico.sql) : canonico.sql;
              _tracePipelineWhatsapp('all_canonico_fim', {
                empresa_id: emp?.empresa_id,
                reuso_ok: !!reusoCanonico?.ok,
                reuso_motivo: reusoCanonico?.motivo || null,
                parametrizado: !!canonico?.alterou,
                sql_reuso_chars: String(sqlCanonicoParaReuso || '').length,
              });
              const reusoPermitido = reusoCanonico.ok;
              resultado._sql_canonico_reuso_tecnico_permitido = !!reusoPermitido;
              resultado._sql_canonico_reuso_permitido = !!reusoPermitido;
              resultado._sql_canonico_reuso_motivo = reusoCanonico.motivo || null;
              const sqlCanonicoAuditavel = sqlCanonicoParaReuso || resultado._sql_canonico_original || resultado._sql_canonico;
              resultado._sql_canonico_original = reusoCanonico.ok
                ? sqlCanonicoAuditavel
                : (resultado._sql_canonico_original || resultado._sql_canonico);
              resultado._sql_canonico_parametros = canonico.parametros || [];
              resultado._sql_canonico_parametrizado = !!canonico.alterou;
              if (reusoPermitido) {
                sqlCanonicoDinamico = sqlCanonicoAuditavel;
                entidadesCanonicoDinamico = entidadesCanonico;
                respostaPlanejadaCanonicaDinamico = resultado._ia_owner_plano?.resposta_planejada || resultado._resposta_planejada || null;
                periodoCanonicoDinamico = resultado.periodo_resolvido || resultado._periodoCanonicoResolvido || resultado._ia_owner_plano?.periodo || null;
                const veioDaIaOwner = resultado._sql_canonico_origem === 'ia_owner' || !!resultado._ia_owner_plano;
                this.log(`[All] SQL canonico definido pela empresa #${emp.empresa_id}${veioDaIaOwner ? ' (ia_owner, sufixos normalizados)' : ''}; proximas empresas serao adaptadas por SX2/SX3${canonico.alterou ? ' com entidades parametrizadas' : ''}.`, 'info');
              } else {
                bloqueioReusoCanonicoDinamico = reusoCanonico.motivo || 'sql_canonico_nao_reutilizavel';
                this.log(`[All] SQL canonico da empresa #${emp.empresa_id} nao pode ser reutilizado: ${resultado._sql_canonico_reuso_motivo}. Nenhum SQL adicional sera gerado para as proximas empresas.`, 'warning');
              }
            }
            this.emit('iac-intent', {
              empresaId:      emp.empresa_id,
              ...this._metaMonitorIntent(intentExecucao, resultado),
              intencao:       intent.intencao,
              provedor:       intent._provedor,
              motor:          this._rotuloMotor(intent),
              confianca:      intent.confianca,
              nivel_contexto: intent._nivel_contexto || 1,
              periodo:        intent.periodo  || {},
              filtros:        intent.filtros  || {},
              agrupar_por:    intent.agrupar_por  || null,
              ordenar_por:    intent.ordenar_por  || null,
              limite:         intent.limite        || null,
              dataset_id:     null,
              dataset_nome:   resultado.dataset_nome || null,
              resultado_tipo: 'sucesso_ai_sql',
              resultado_msg:  null,
              rows_count:     resultado.rows?.length || 0,
              sql_gerado:     resultado.sql_gerado   || null,
              duracao_ms:     resultado.duracao_ms   || null,
            });
            const nomeEmpresa = emp.nome || `Empresa #${emp.empresa_id}`;
            const respostaAiSql = responseFormatter.formatar(resultado, intentExecucao, {
              empresaId: emp.empresa_id,
              messageTemplates,
              humanizarResposta: true,
              sugerirComparacao: true,
            });
            this._registrarInterpretacao({
              empresaId: emp.empresa_id,
              sender: senderAll,
              texto,
              intent: intentExecucao,
              resultado: { ...resultado, duracao_ms: resultado.duracao_ms ?? (Date.now() - _t0) },
              resposta: respostaAiSql,
              duracaoMs: resultado.duracao_ms ?? (Date.now() - _t0),
            });
            registrarSucessoDinamico(emp, intentExecucao, resultado, respostaAiSql, nomeEmpresa, resultado.rows || [], true);
            // Retry canônico pendente: só invoca aqui no caminho sequencial (líder).
            // No caminho paralelo (seguidoras), o retry é consolidado após Promise.all.
            if (!sqlCanonicoDinamico) await tentarRetryCanonicoPendentes();
            return; // dentro de _processarEmpresa — equivale a continue no loop original
          }

          if (resultado.tipo === 'pergunta_filial') {
            const perguntaFilial = resultado.resposta_direta;
            this._setSenderContext(senderAll, {
              _perguntaFilialPendente: true,
              _intentPendente:         resultado._intentPendente || intent,
              _intentPendenteEmpresaId: emp.empresa_id,
            });
            this._registrarInterpretacao({
              empresaId: emp.empresa_id, sender: senderAll, texto, intent: intentExecucao,
              resultado: { ...resultado, mensagem: perguntaFilial },
              resposta: perguntaFilial, duracaoMs: Date.now() - _t0,
            });
            _respostaInterrupcao = perguntaFilial;
            return; // sinaliza interrupção; _pipelineAll verifica _respostaInterrupcao
          }

          if (resultado.tipo === 'pergunta_entidade') {
            const perguntaEntidade = resultado.resposta_direta;
            this._setSenderContext(senderAll, {
              _perguntaEntidadePendente: true,
              _opcoesEntidade:           resultado._opcoesEntidade || [],
              _intentPendente:           resultado._intentPendente || intent,
              _intentPendenteEmpresaId:  emp.empresa_id,
              _intentPendenteEmpresasAll: empresasProcessamento,
            });
            this._registrarInterpretacao({
              empresaId: emp.empresa_id, sender: senderAll, texto, intent: intentExecucao,
              resultado: { ...resultado, mensagem: perguntaEntidade },
              resposta: perguntaEntidade, duracaoMs: Date.now() - _t0,
            });
            _respostaInterrupcao = perguntaEntidade;
            return; // sinaliza interrupção; _pipelineAll verifica _respostaInterrupcao
          }

          if (resultado.tipo === 'erro' && resultado.resposta_direta) {
            this.log(`[All] Empresa #${emp.empresa_id} dinamica erro: ${resultado.subtipo || resultado.tipo}`, 'info');
            const subtipoErro = resultado.subtipo || resultado.tipo;
            const inconsistenciaInterna = SUBTIPOS_INCONSISTENCIA_INTERNA.has(subtipoErro);
            const respostaUsuario = (inconsistenciaInterna && !resultado._resposta_guardrail_usuario)
              ? mensagemInconsistenciaPorSubtipo(subtipoErro)
              : resultado.resposta_direta;
            const retryElegivel = !sqlCanonicoDinamico && subtiposRetryCanonico.has(subtipoErro);
            const resultadoComDiagnostico = {
              ...resultado,
              _diagnostico_tecnico: diagnosticoErroEmpresa({
                emp,
                resultado,
                respostaUsuario,
                retryPendente: retryElegivel,
              }),
            };
            if (inconsistenciaInterna && retryElegivel) {
              const erroMsg = `${emp.nome || `Empresa #${emp.empresa_id}`}: ${respostaUsuario}`;
              pendentesRetryCanonico.push({ emp, intentExecucao, resultado: resultadoComDiagnostico, respostaUsuario, subtipoErro, erroMsg });
              this.log(`[All] Empresa #${emp.empresa_id} aguardara retry com SQL canonico: ${subtipoErro}.`, 'info');
              return; // falha transitória: só audita se o retry canonico não recuperar
            }
            this._registrarInterpretacao({
              empresaId: emp.empresa_id,
              sender: senderAll,
              texto,
              intent: intentExecucao,
              resultado: resultadoComDiagnostico,
              resposta: respostaUsuario,
              duracaoMs: resultado.duracao_ms ?? (Date.now() - _t0),
            });
            if (SUBTIPOS_DOMINIO_DIRETO.has(subtipoErro)) {
              // Erro de domínio — resposta_direta é significativa para o usuário
              errosSemDados.push({ nomeEmpresa: emp.nome || `Empresa #${emp.empresa_id}`, resposta: respostaUsuario, resultado: resultadoComDiagnostico, emp, _registrado: true });
            } else if (inconsistenciaInterna) {
              const erroMsg = `${emp.nome || `Empresa #${emp.empresa_id}`}: ${respostaUsuario}`;
              errosDinamicos.push(erroMsg);
            } else {
              errosDinamicos.push(`${emp.nome || `Empresa #${emp.empresa_id}`}: ${respostaUsuario}`);
            }
            return; // dentro de _processarEmpresa — equivale a continue no loop original
          }

          errosDinamicos.push(`${emp.nome || `Empresa #${emp.empresa_id}`}: ${resultado.mensagem || resultado.subtipo || resultado.tipo}`);
          this.log(`[All] Empresa #${emp.empresa_id} dinamica ignorada: ${resultado.mensagem || resultado.subtipo || resultado.tipo}`, 'info');
          registrarAnomaliaDinamica({
            emp,
            intentExecucao,
            subtipo: resultado.subtipo || resultado.tipo || 'resultado_dinamico_nao_tratado',
            mensagem: 'Resultado dinamico nao foi tratado pelo pipeline multiempresa.',
            detalhe: resultado.mensagem || resultado.subtipo || resultado.tipo || null,
          });
        } catch (err) {
          _tracePipelineWhatsapp('all_empresa_excecao', {
            empresa_id: emp?.empresa_id,
            erro: err?.message || String(err),
            stack: err?.stack || null,
          });
          errosDinamicos.push(`${emp.nome || `Empresa #${emp.empresa_id}`}: ${err.message}`);
          this.log(`[All] Empresa #${emp.empresa_id} dinamica falhou: ${err.message}`, 'warning');
          registrarAnomaliaDinamica({
            emp,
            subtipo: 'excecao_pipeline_multiempresa',
            mensagem: 'Empresa falhou por excecao inesperada no pipeline multiempresa.',
            detalhe: err.message,
          });
        }
      }; // fim _processarEmpresa

      // ── Fase A: empresa líder (sempre sequencial) ────────────────────────────
      // Gera o SQL canônico via IA. Retry da líder é resolvido aqui antes de
      // iniciar as seguidoras, garantindo que elas nunca precisem chamar a IA.
      if (empresasProcessamento.length > 0) {
        await _processarEmpresa(empresasProcessamento[0]);
        if (_respostaInterrupcao) return _respostaInterrupcao; // pergunta_filial/entidade
      }

      // ── Fase B: empresas seguidoras em paralelo ──────────────────────────────
      // Só paraleliza se a líder gerou um SQL canônico reutilizável.
      // Sem canônico (líder falhou ou bloqueou reuso), segue sequencial como antes.
      const empresasSeguidoras = empresasProcessamento.slice(1);
      if (empresasSeguidoras.length > 0) {
        if (sqlCanonicoDinamico && !bloqueioReusoCanonicoDinamico) {
          this.log(`[All] SQL canonico disponivel — processando ${empresasSeguidoras.length} empresa(s) seguidora(s) em paralelo.`, 'info');
          await Promise.all(empresasSeguidoras.map(emp => _processarEmpresa(emp)));
          // Após o paralelo, tenta retry canônico para quaisquer pendentes
          // (seguidoras que falharam mas são elegíveis para retry com o canônico)
          await tentarRetryCanonicoPendentes();
        } else {
          this.log(`[All] Sem SQL canonico reutilizavel — processando ${empresasSeguidoras.length} empresa(s) seguidora(s) sequencialmente.`, 'info');
          for (const emp of empresasSeguidoras) {
            await _processarEmpresa(emp);
            if (_respostaInterrupcao) return _respostaInterrupcao;
          }
          // Após o loop sequencial, tenta retry para pendentes que se tornaram elegíveis
          // porque uma seguidora gerou o SQL canônico durante a execução.
          await tentarRetryCanonicoPendentes();
        }
      }

      // Consolida respostas de todas as empresas que tiveram sucesso
      if (sucessosDinamicos.length) {
        const periodoResolvidoDinamico = sucessosDinamicos.find(s => s?.resultado?.periodo_resolvido)?.resultado?.periodo_resolvido || null;
        const intentDinamicoResolvido = periodoResolvidoDinamico
          ? { ...intent, periodo: periodoResolvidoDinamico }
          : intent;
        const entidadesPorEmpresa = sucessosDinamicos.reduce((acc, s) => {
          if (Array.isArray(s.resultado?._entidadesResolvidas) && s.resultado._entidadesResolvidas.length) {
            acc[String(s.empresaId)] = s.resultado._entidadesResolvidas;
          }
          return acc;
        }, {});
        // Propaga _contextoIAAnterior e _sqlCanonicoOriginal do primeiro sucesso —
        // todos processaram a mesma pergunta, portanto o contexto acumulado é equivalente entre empresas.
        const contextoIAAnteriorDinamico = sucessosDinamicos
          .map(s => s.intentExecucao?._contextoIAAnterior || s.resultado?._contextoIAAnterior)
          .find(Boolean) || null;
        const sqlCanonicoOriginalDinamico = sucessosDinamicos
          .map(s => s.intentExecucao?._sqlCanonicoOriginal || s.resultado?._sql_canonico_original || s.resultado?._sql_canonico)
          .find(Boolean) || null;
        const intentDinamicoContextual = {
          ...intentDinamicoResolvido,
          ...(Object.keys(entidadesPorEmpresa).length ? {
            _entidadesResolvidasPorEmpresa: entidadesPorEmpresa,
            ...(sucessosDinamicos.length === 1 ? { _entidadesResolvidas: Object.values(entidadesPorEmpresa)[0] } : {}),
          } : {}),
          ...(contextoIAAnteriorDinamico ? { _contextoIAAnterior: contextoIAAnteriorDinamico } : {}),
          ...(sqlCanonicoOriginalDinamico ? { _sqlCanonicoOriginal: sqlCanonicoOriginalDinamico } : {}),
        };
        if (sender && intent.intencao !== 'desconhecido') {
          this._saveLastIntent(sender, intentDinamicoContextual, '__all__');
        }
        // Auditoria consolidada: sempre criada, independente de quantas empresas houve
        const sqlConsolidado = sucessosDinamicos
          .filter(s => s.resultado?.sql_gerado)
          .map(s => `-- ${s.nomeEmpresa}\n${s.resultado.sql_gerado}`)
          .join('\n\n') || null;
        const _audPrimeiro = sucessosDinamicos[0]?.resultado?._sql_auditoria || {};
        const sqlAuditoriaConsolidada = {
          handler: 'whatsapp_all',
          origem: 'consolidado_multiempresa',
          // Espelha no nivel raiz os campos de auditoria de SQL da empresa lider (primeira a
          // gerar o SQL via IA), para a tela de detalhe do consolidado (admin-interpretacoes-v2)
          // exibir SQL final/canonico/bruto sem precisar descer em "empresas[]". Os registros
          // individuais de cada empresa (nao-consolidados) ja tem isso no proprio nivel raiz —
          // aqui e so para o registro que representa o canal como um todo.
          sql_canonico_original: sqlCanonicoDinamico || _audPrimeiro.sql_canonico_recebido || null,
          sql_canonico_recebido: _audPrimeiro.sql_canonico_recebido || sqlCanonicoDinamico || null,
          sql_ia_bruto:          _audPrimeiro.sql_ia_bruto || null,
          sql_apos_sx3:          _audPrimeiro.sql_apos_sx3 || null,
          sql_apos_sx2:          _audPrimeiro.sql_apos_sx2 || null,
          sql_apos_parametros:   _audPrimeiro.sql_apos_parametros || null,
          sql_apos_contrato:     _audPrimeiro.sql_apos_contrato || null,
          sql_final_executado:   _audPrimeiro.sql_final_executado || sucessosDinamicos[0]?.resultado?.sql_gerado || null,
          prompt_system: _audPrimeiro.prompt_system || null,
          prompt_user:   _audPrimeiro.prompt_user   || null,
          empresas_tentadas: empresas.map(e => e.nome || `Empresa #${e.empresa_id}`),
          empresas: sucessosDinamicos.map(s => ({
            empresa_id:            s.empresaId,
            empresa_nome:          s.nomeEmpresa,
            sql_gerado:            s.resultado.sql_gerado || null,
            sql_ia_bruto:          s.resultado._sql_auditoria?.sql_ia_bruto || null,
            sql_canonico_recebido: s.resultado._sql_auditoria?.sql_canonico_recebido || null,
            sql_apos_sx3:          s.resultado._sql_auditoria?.sql_apos_sx3 || null,
            sql_apos_sx2:          s.resultado._sql_auditoria?.sql_apos_sx2 || null,
            sql_apos_parametros:   s.resultado._sql_auditoria?.sql_apos_parametros || null,
            sql_apos_contrato:     s.resultado._sql_auditoria?.sql_apos_contrato || null,
            sql_final_executado:   s.resultado._sql_auditoria?.sql_final_executado || s.resultado.sql_gerado || null,
            sql_canonico_adaptado: s.resultado._sql_canonico || null,
            retry_canonico:        !!s.resultado._retry_canonico,
            retry_canonico_motivo: s.resultado._retry_canonico_motivo || null,
            diagnostico_tecnico:   s.resultado._diagnostico_tecnico || null,
            rows_count:            (s.rows || []).length,
          })),
          empresas_sem_dados: errosSemDados.map(sd => ({
            empresa_id:          sd.emp.empresa_id,
            empresa_nome:        sd.nomeEmpresa,
            subtipo:             sd.resultado.subtipo || sd.resultado.tipo,
            sql_gerado:          sd.resultado.sql_gerado || null,
            sql_final_executado: sd.resultado._sql_auditoria?.sql_final_executado || null,
            sql_canonico_adaptado: sd.resultado._sql_canonico || sd.resultado._sql_auditoria?.sql_apos_sx2 || null,
            diagnostico_tecnico: sd.resultado._diagnostico_tecnico || null,
            motivo:              sd.resultado.resposta_direta || null,
          })),
          empresas_com_erro: errosDinamicos,
        };

        if (sucessosDinamicos.length === 1 && empresasLoop.length === 1) {
          const s = sucessosDinamicos[0];
          if (!s._registrado) {
            this._registrarInterpretacao({ empresaId: s.empresaId, sender: senderAll, texto, intent: s.intentExecucao, resultado: { ...s.resultado, duracao_ms: s.resultado.duracao_ms ?? (Date.now() - _t0) }, resposta: s.resposta, duracaoMs: s.resultado.duracao_ms ?? (Date.now() - _t0) });
          }
          // Segundo registro: auditoria consolidada com SQL de todas as empresas do canal
          const _now1 = Date.now();
          const _pm1 = _recebidoEmAll ? (_now1 - new Date(_recebidoEmAll).getTime()) : (_now1 - _t0);
          const _lid1 = this._registrarInterpretacao({ empresaId: empresaLogId, sender: senderAll, texto, intent, resultado: { tipo: 'sucesso_ai_sql', rows: s.rows, sql_gerado: sqlConsolidado, _sql_auditoria: sqlAuditoriaConsolidada, _pipeline_origem: 'consolidado' }, resposta: s.resposta, duracaoMs: _now1 - _t0, recebidoEm: _recebidoEmAll, pipelineMs: _pm1 });
          if (_timingCtxAll) { _timingCtxAll.logId = _lid1; _timingCtxAll.recebidoEm = _recebidoEmAll; }
          return (_prefixoResetAll || '') + s.resposta;
        }
        const consolidado = canonicalWhatsappFormat.renderAll(sucessosDinamicos, {
          mensagem: String(texto || '').trim(),
          limiteItensLista: whatsappResponseConfig.obterConfigWhatsapp(empresaLogId).top_destaques_whatsapp,
        }) || this._formatarConsolidadoDinamicoAll(intentDinamicoResolvido, sucessosDinamicos, empresaLogId);
        const respostaConsolidada = sucessosDinamicos
          .map(s => `🏢 *${s.nomeEmpresa}*\n${s.resposta}`)
          .join('\n\n');
        const respostaSemDados = errosSemDados.length
          ? errosSemDados.map(e => `*${e.nomeEmpresa}*\n${e.resposta}`).join('\n\n')
          : '';
        const avisos = errosDinamicos.length
          ? `\n\n⚠️ *Nao consegui consultar:*\n${errosDinamicos.map(e => `- ${String(e || '').trim()}`).join('\n')}`
          : '';
        const respostaFinalConsolidada = (_prefixoResetAll || '') + [respostaConsolidada, respostaSemDados, consolidado].filter(Boolean).join('\n\n') + avisos;
        const _now2 = Date.now();
        const _pm2 = _recebidoEmAll ? (_now2 - new Date(_recebidoEmAll).getTime()) : (_now2 - _t0);
        const _lid2 = this._registrarInterpretacao({ empresaId: empresaLogId, sender: senderAll, texto, intent, resultado: { tipo: 'sucesso_ai_sql', rows: sucessosDinamicos.flatMap(s => s.rows), sql_gerado: sqlConsolidado, _sql_auditoria: sqlAuditoriaConsolidada, _pipeline_origem: 'consolidado' }, resposta: respostaFinalConsolidada, duracaoMs: _now2 - _t0, recebidoEm: _recebidoEmAll, pipelineMs: _pm2 });
        if (_timingCtxAll) { _timingCtxAll.logId = _lid2; _timingCtxAll.recebidoEm = _recebidoEmAll; }
        return respostaFinalConsolidada;
      }

      // Sem sucessos mas com erros de domínio (entidade sem dados no período) — responde diretamente
      if (errosSemDados.length && !errosDinamicos.length) {
        let respostaDominio = errosSemDados.length === 1
          ? errosSemDados[0].resposta
          : errosSemDados.map(e => `🏢 *${e.nomeEmpresa}*\n${e.resposta}`).join('\n\n');
        const respostasUnicasDominio = [...new Set(errosSemDados.map(e => String(e.resposta || '').trim()).filter(Boolean))];
        if (respostasUnicasDominio.length === 1) respostaDominio = respostasUnicasDominio[0];
        for (const sd of errosSemDados) {
          if (sd._registrado) continue;
          this._registrarInterpretacao({
            empresaId: sd.emp.empresa_id, sender: senderAll, texto, intent,
            resultado: sd.resultado, resposta: sd.resposta, duracaoMs: Date.now() - _t0,
          });
        }
        // Segundo registro: auditoria consolidada mesmo sem dados
        const _audFalhaPrimeiro = errosSemDados[0]?.resultado?._sql_auditoria || {};
        const sqlAuditoriaFalha = {
          handler: 'whatsapp_all',
          origem: 'consolidado_multiempresa_sem_dados',
          sql_canonico_original: sqlCanonicoDinamico || null,
          prompt_system: _audFalhaPrimeiro.prompt_system || null,
          prompt_user:   _audFalhaPrimeiro.prompt_user   || null,
          empresas_tentadas: empresas.map(e => e.nome || `Empresa #${e.empresa_id}`),
          empresas: errosSemDados.map(sd => ({
            empresa_id:          sd.emp.empresa_id,
            empresa_nome:        sd.nomeEmpresa,
            subtipo:             sd.resultado.subtipo || sd.resultado.tipo,
            sql_gerado:          sd.resultado.sql_gerado || null,
            sql_final_executado: sd.resultado._sql_auditoria?.sql_final_executado || null,
            sql_ia_bruto:        sd.resultado._sql_auditoria?.sql_ia_bruto || null,
            sql_canonico_adaptado: sd.resultado._sql_canonico || sd.resultado._sql_auditoria?.sql_apos_sx2 || null,
            diagnostico_tecnico: sd.resultado._diagnostico_tecnico || null,
            motivo:              sd.resultado.resposta_direta || null,
          })),
        };
        const sqlFalha = errosSemDados.find(sd => sd.resultado.sql_gerado)?.resultado.sql_gerado || null;
        const _now3 = Date.now();
        const _pm3 = _recebidoEmAll ? (_now3 - new Date(_recebidoEmAll).getTime()) : (_now3 - _t0);
        const _lid3 = this._registrarInterpretacao({
          empresaId: empresaLogId, sender: senderAll, texto, intent,
          resultado: { tipo: 'sem_dados', sql_gerado: sqlFalha, _sql_auditoria: sqlAuditoriaFalha, _pipeline_origem: 'consolidado' },
          resposta: respostaDominio, duracaoMs: _now3 - _t0, recebidoEm: _recebidoEmAll, pipelineMs: _pm3,
        });
        if (_timingCtxAll) { _timingCtxAll.logId = _lid3; _timingCtxAll.recebidoEm = _recebidoEmAll; }
        return respostaDominio;
      }

      // Consolidar auditoria de prompts + SQL do último resultado por empresa.
      // Espelha o padrão do caminho de sucesso (linha ~3569) e sem_dados (linha ~3638).
      // Sem isso, o registro consolidado fica com sql_auditoria_json = null — prompts
      // e sql_ia_bruto invisíveis na auditoria mesmo quando a FASE 3b rodou.
      const _audUltimo = ultimoResultadoDinamico?.resultado?._sql_auditoria || {};
      const resultadosErroAuditaveis = [...pendentesRetryCanonico];

      const _subtipoDominante = resultadosErroAuditaveis.length
        ? (resultadosErroAuditaveis[0].subtipoErro || resultadosErroAuditaveis[0].resultado?.subtipo || null)
        : (ultimoResultadoDinamico?.resultado?.subtipo || null);
      const respostaErro = errosDinamicos.length
        ? (SUBTIPOS_DOMINIO_DIRETO.has(_subtipoDominante)
            ? (ultimoResultadoDinamico?.resultado?.resposta_direta || mensagemInconsistenciaPorSubtipo(_subtipoDominante))
            : (ultimoResultadoDinamico?.resultado?._resposta_guardrail_usuario && ultimoResultadoDinamico?.resultado?.resposta_direta
                ? ultimoResultadoDinamico.resultado.resposta_direta
                : mensagemInconsistenciaPorSubtipo(_subtipoDominante)))
        : 'Nao consegui executar a consulta dinamica nas empresas disponiveis. Verifique se a intencao dinamica, conexao ERP e chaves de IA estao configuradas.';
      if (
        ultimoResultadoDinamico?.resultado
        && !resultadosErroAuditaveis.some(p => p.emp?.empresa_id === ultimoResultadoDinamico.empresaId)
      ) {
        const empUltima = empresas.find(e => e.empresa_id === ultimoResultadoDinamico.empresaId)
          || { empresa_id: ultimoResultadoDinamico.empresaId, nome: `Empresa #${ultimoResultadoDinamico.empresaId}` };
        resultadosErroAuditaveis.push({
          emp: empUltima,
          resultado: ultimoResultadoDinamico.resultado,
          respostaUsuario: ultimoResultadoDinamico.resultado?.resposta_direta || ultimoResultadoDinamico.resultado?.mensagem || null,
        });
      }
      const sqlErroConsolidado = resultadosErroAuditaveis
        .filter(p => p.resultado?.sql_gerado || p.resultado?._sql_auditoria?.sql_ia_bruto)
        .map(p => {
          const nome = p.emp?.nome || `Empresa #${p.emp?.empresa_id || 'n/a'}`;
          const sql = p.resultado.sql_gerado || p.resultado._sql_auditoria?.sql_ia_bruto;
          return `-- ${nome}\n${sql}`;
        })
        .join('\n\n') || ultimoResultadoDinamico?.resultado?.sql_gerado || _audUltimo.sql_ia_bruto || null;
      const _auditoriaErroConsolidada = {
        handler: 'whatsapp_all',
        origem: 'consolidado_multiempresa_erro_total',
        prompt_system: _audUltimo.prompt_system || null,
        prompt_user:   _audUltimo.prompt_user   || null,
        sql_ia_bruto:  _audUltimo.sql_ia_bruto  || null,
        sql_gerado:    sqlErroConsolidado,
        sql_apos_sx3:  _audUltimo.sql_apos_sx3  || null,
        empresas_tentadas: empresas.map(e => e.nome || `Empresa #${e.empresa_id}`),
        empresas_com_erro: errosDinamicos,
        // Detalhe por empresa (disponível quando o subtipo era retry-elegível)
        empresas_detalhes: resultadosErroAuditaveis.map(p => ({
          empresa_id:   p.emp.empresa_id,
          empresa_nome: p.emp.nome || `Empresa #${p.emp.empresa_id}`,
          subtipo:      p.subtipoErro || p.resultado?.subtipo || null,
          sql_gerado:   p.resultado.sql_gerado || null,
          sql_ia_bruto: p.resultado._sql_auditoria?.sql_ia_bruto || null,
          prompt_user:  p.resultado._sql_auditoria?.prompt_user  || null,
        })),
      };

      const resultadoErro = {
        tipo: 'erro',
        subtipo: 'ai_sql_sem_empresa_apta',
        mensagem: respostaErro,
        detalhes: errosDinamicos,
        sql_gerado: sqlErroConsolidado,
        _sql_auditoria: _auditoriaErroConsolidada,
      };
      this.emit('iac-intent', {
        empresaId:      empresaLogId,
        ...this._metaMonitorIntent(intent, resultadoErro),
        intencao:       intent.intencao,
        provedor:       intent._provedor,
        motor:          this._rotuloMotor(intent),
        confianca:      intent.confianca,
        nivel_contexto: intent._nivel_contexto || 1,
        periodo:        intent.periodo || {},
        filtros:        intent.filtros || {},
        agrupar_por:    intent.agrupar_por || null,
        ordenar_por:    intent.ordenar_por || null,
        limite:         intent.limite || null,
        dataset_id:     null,
        dataset_nome:   null,
        resultado_tipo: 'erro',
        resultado_msg:  respostaErro,
        rows_count:     null,
        sql_gerado:     resultadoErro.sql_gerado || null,
      });
      { const _n = Date.now(), _pm = _recebidoEmAll ? (_n - new Date(_recebidoEmAll).getTime()) : (_n - _t0); const _l = this._registrarInterpretacao({ empresaId: empresaLogId, sender: senderAll, texto, intent, resultado: resultadoErro, resposta: respostaErro, duracaoMs: _n - _t0, recebidoEm: _recebidoEmAll, pipelineMs: _pm }); if (_timingCtxAll) { _timingCtxAll.logId = _l; _timingCtxAll.recebidoEm = _recebidoEmAll; } }
      return respostaErro;
    }

    // Intenção não reconhecida — antes de desistir, tenta o fallback erp_generico (spec
    // combinado de todos os módulos) via intentRouter.rotear, usando a primeira empresa apta
    // como referência. Cobre perguntas de domínios ainda sem spec dedicado (ex: estoque) no
    // modo "todas as empresas", espelhando o mesmo fallback já usado no pipeline single-empresa.
    if (intent.intencao === 'desconhecido') {
      const _empresaFallbackAll = empresasLoop[0]?.empresa_id || empresas[0]?.empresa_id;
      const resultadoFallbackAll = _empresaFallbackAll
        ? await intentRouter.rotear(intent, _empresaFallbackAll)
        : null;
      if (resultadoFallbackAll && resultadoFallbackAll.tipo !== 'desconhecido') {
        this.log(`🔄 [FallbackAll] erp_generico resolveu consulta desconhecida via empresa #${_empresaFallbackAll}`, 'info');
        const respostaFallbackAll = responseFormatter.formatar(
          resultadoFallbackAll,
          intent,
          { empresaId: _empresaFallbackAll, messageTemplates }
        );
        { const _n = Date.now(), _pm = _recebidoEmAll ? (_n - new Date(_recebidoEmAll).getTime()) : (_n - _t0); const _l = this._registrarInterpretacao({ empresaId: _empresaFallbackAll, sender: senderAll, texto, intent, resultado: resultadoFallbackAll, resposta: respostaFallbackAll, duracaoMs: _n - _t0, recebidoEm: _recebidoEmAll, pipelineMs: _pm }); if (_timingCtxAll) { _timingCtxAll.logId = _l; _timingCtxAll.recebidoEm = _recebidoEmAll; } }
        return respostaFallbackAll;
      }
      const resultadoErro = { tipo: 'desconhecido', mensagem: intent._erro || 'Fiquei em duvida sobre qual indicador, periodo ou detalhe voce quer consultar.' };
      this.emit('iac-intent', {
        empresaId:      empresaLogId,
        ...this._metaMonitorIntent(intent, resultadoErro),
        intencao:       'desconhecido',
        provedor:       intent._provedor,
        motor:          this._rotuloMotor(intent),
        confianca:      0,
        nivel_contexto: intent._nivel_contexto || 1,
        periodo:        {},
        filtros:        {},
        agrupar_por:    null,
        ordenar_por:    null,
        limite:         null,
        dataset_id:     null,
        dataset_nome:   null,
        resultado_tipo: 'erro',
        resultado_msg:  intent._erro || 'Intenção não reconhecida.',
        rows_count:     null,
      });
      const respostaErro = responseFormatter.formatar(
        resultadoErro,
        intent,
        { empresaId: empresaLogId, messageTemplates }
      );
      { const _n = Date.now(), _pm = _recebidoEmAll ? (_n - new Date(_recebidoEmAll).getTime()) : (_n - _t0); const _l = this._registrarInterpretacao({ empresaId: empresaLogId, sender: senderAll, texto, intent, resultado: resultadoErro, resposta: respostaErro, duracaoMs: _n - _t0, recebidoEm: _recebidoEmAll, pipelineMs: _pm }); if (_timingCtxAll) { _timingCtxAll.logId = _l; _timingCtxAll.recebidoEm = _recebidoEmAll; } }
      return respostaErro;
    }

    const todosRows     = [];
    const rowsPorEmpresa = [];
    const sucessos      = [];
    const semDataset    = [];
    const semDados      = [];
    let ultimoResultado = null;

    for (const emp of empresas) {
      try {
        const intentExecucao = usarResumoPorEmpresa ? this._intentConsultaConsolidada(intent) : intent;
        const resultado = await intentRouter.rotear(intentExecucao, emp.empresa_id);
        this._logResultadoIntent({ intent: intentExecucao, resultado, escopo: 'all' });

        // ── Text-to-SQL dinâmico (compras) — resposta já gerada pela IA ─────────
        if (resultado.tipo === 'sucesso_ai_sql') {
          const respostaAiSql = responseFormatter.formatar(resultado, intentExecucao, {
            empresaId: emp.empresa_id,
            messageTemplates,
            humanizarResposta: true,
            sugerirComparacao: true,
          });
          this.emit('iac-intent', {
            empresaId:      emp.empresa_id,
            ...this._metaMonitorIntent(intent, resultado),
            intencao:       intent.intencao,
            provedor:       intent._provedor,
            motor:          this._rotuloMotor(intent),
            confianca:      intent.confianca,
            nivel_contexto: intent._nivel_contexto || 1,
            periodo:        intent.periodo  || {},
            filtros:        intent.filtros  || {},
            agrupar_por:    intent.agrupar_por  || null,
            ordenar_por:    intent.ordenar_por  || null,
            limite:         intent.limite        || null,
            dataset_id:     null,
            dataset_nome:   resultado.dataset_nome || null,
            resultado_tipo: 'sucesso_ai_sql',
            resultado_msg:  null,
            rows_count:     resultado.rows?.length || 0,
            sql_gerado:     resultado.sql_gerado   || null,
            duracao_ms:     resultado.duracao_ms   || null,
          });
          const respostaAiSqlFinal = (_prefixoResetAll || '') + respostaAiSql;
          this._registrarInterpretacao({ empresaId: emp.empresa_id, sender: senderAll, texto, intent, resultado: { ...resultado, duracao_ms: resultado.duracao_ms ?? (Date.now() - _t0) }, resposta: respostaAiSqlFinal, duracaoMs: resultado.duracao_ms ?? (Date.now() - _t0) });
          return respostaAiSqlFinal;
        }

        // Compras perguntou qual filial (Option C) dentro de _pipelineAll
        if (resultado.tipo === 'pergunta_filial') {
          const perguntaFilial = resultado.resposta_direta;
          this._setSenderContext(senderAll, {
            _perguntaFilialPendente: true,
            _intentPendente:         resultado._intentPendente || intent,
            _intentPendenteEmpresaId: emp.empresa_id,
          });
          this._registrarInterpretacao({
            empresaId: emp.empresa_id, sender: senderAll, texto, intent,
            resultado: { ...resultado, mensagem: perguntaFilial },
            resposta: perguntaFilial, duracaoMs: Date.now() - _t0,
          });
          return perguntaFilial;
        }

        if (resultado.tipo === 'pergunta_entidade') {
          const perguntaEntidade = resultado.resposta_direta;
          this._setSenderContext(senderAll, {
            _perguntaEntidadePendente: true,
            _opcoesEntidade:           resultado._opcoesEntidade || [],
            _intentPendente:           resultado._intentPendente || intent,
            _intentPendenteEmpresaId:  emp.empresa_id,
            _intentPendenteEmpresasAll: empresasLoop,
          });
          this._registrarInterpretacao({
            empresaId: emp.empresa_id, sender: senderAll, texto, intent,
            resultado: { ...resultado, mensagem: perguntaEntidade },
            resposta: perguntaEntidade, duracaoMs: Date.now() - _t0,
          });
          return perguntaEntidade;
        }

        // Erros de IA (quota, chave, etc.) que já têm mensagem amigável
        if (resultado.tipo === 'erro' && resultado.resposta_direta) {
          this._registrarInterpretacao({ empresaId: emp.empresa_id, sender: senderAll, texto, intent, resultado, resposta: resultado.resposta_direta, duracaoMs: Date.now() - _t0 });
          return resultado.resposta_direta;
        }

        if (resultado.tipo === 'erro') {
          if (resultado.subtipo === 'sem_intencao') {
            this.log(`[All] Empresa #${emp.empresa_id} sem intenção configurada — ignorada.`, 'info');
          } else {
            semDataset.push(emp.nome);
            this.log(`[All] Empresa #${emp.empresa_id} erro: ${resultado.mensagem}`, 'warning');
          }
          if (usarResumoPorEmpresa) {
            rowsPorEmpresa.push({ empresa: emp.nome, _semDados: true });
          }
          continue;
        }
        if (!resultado.rows || resultado.rows.length === 0) {
          semDados.push(emp.nome);
          ultimoResultado = ultimoResultado || resultado;
          if (usarResumoPorEmpresa) {
            rowsPorEmpresa.push({ empresa: emp.nome, _semDados: true });
          }
          continue;
        }
        if (usarResumoPorEmpresa) {
          rowsPorEmpresa.push(this._resumirEmpresa(emp, resultado.rows));
        } else {
          todosRows.push(...resultado.rows.map(row => ({ empresa: emp.nome, ...row })));
        }
        sucessos.push(emp.nome);
        ultimoResultado = resultado;
      } catch (err) {
        semDataset.push(emp.nome);
        if (usarResumoPorEmpresa) {
          rowsPorEmpresa.push({ empresa: emp.nome, _semDados: true });
        }
        this.log(`[All] Empresa #${emp.empresa_id} (${emp.nome}): ${err.message}`, 'warning');
      }
    }

    if (usarResumoPorEmpresa) {
      const metricas = this._metricasEmpresa(intent, rowsPorEmpresa);
      const rowsEmpresaCompletos = this._completarMetricasEmpresa(rowsPorEmpresa, metricas);
      const resultadoEmpresas = {
        ...(ultimoResultado || {}),
        tipo: 'sucesso',
        intencao: intent.intencao,
        periodo: intent.periodo,
        rows: rowsEmpresaCompletos,
      };
      this.emit('iac-intent', {
        empresaId:    empresaLogId,
        ...this._metaMonitorIntent(intent, resultadoEmpresas),
        intencao:     intent.intencao,
        provedor:     intent._provedor,
        motor:        this._rotuloMotor(intent),
        confianca:    intent.confianca,
        nivel_contexto: intent._nivel_contexto || 1,
        periodo:      intent.periodo   || {},
        filtros:      intent.filtros   || {},
        agrupar_por:  'empresa',
        ordenar_por:  intent.ordenar_por  || null,
        limite:       null,
        dataset_id:   ultimoResultado?.dataset_id   || null,
        dataset_nome: ultimoResultado?.dataset_nome || null,
        resultado_tipo: 'sucesso',
        resultado_msg:  null,
        rows_count:   rowsEmpresaCompletos.length,
      });
      const resposta = responseFormatter.formatar(resultadoEmpresas, intent, {
        empresaId: empresaLogId,
        messageTemplates,
        humanizarResposta: true,
        sugerirComparacao: true,
      });

      if (sender && intent.intencao !== 'desconhecido') {
        this._saveLastIntent(sender, intent, '__all__');
      }

      const respostaEmpresas = (_prefixoResetAll || '') + resposta;
      { const _n = Date.now(), _pm = _recebidoEmAll ? (_n - new Date(_recebidoEmAll).getTime()) : (_n - _t0); const _l = this._registrarInterpretacao({ empresaId: empresaLogId, sender: senderAll, texto, intent, resultado: resultadoEmpresas, resposta: respostaEmpresas, duracaoMs: _n - _t0, recebidoEm: _recebidoEmAll, pipelineMs: _pm }); if (_timingCtxAll) { _timingCtxAll.logId = _l; _timingCtxAll.recebidoEm = _recebidoEmAll; } }
      return respostaEmpresas;
    }

    // Nenhuma empresa trouxe dados
    if (todosRows.length === 0) {
      const partes = [];
      if (semDataset.length) partes.push(`${semDataset.join(', ')} sem dataset configurado`);
      if (semDados.length)   partes.push(`${semDados.join(', ')} sem dados no período`);
      const detalhe = partes.length ? ` (${partes.join(' | ')})` : '';
      const respostaSemDados = `Nenhum dado encontrado para sua consulta${detalhe}.`;
      const resultadoSemDados = {
        ...(ultimoResultado || {}),
        tipo: 'sem_dados',
        mensagem: `Nenhum dado encontrado${detalhe}`,
        rows: [],
      };
      this.emit('iac-intent', {
        empresaId:      empresaLogId,
        ...this._metaMonitorIntent(intent, resultadoSemDados),
        intencao:       intent.intencao,
        provedor:       intent._provedor,
        motor:          this._rotuloMotor(intent),
        confianca:      intent.confianca,
        nivel_contexto: intent._nivel_contexto || 1,
        periodo:        intent.periodo  || {},
        filtros:        intent.filtros  || {},
        agrupar_por:    intent.agrupar_por || null,
        ordenar_por:    intent.ordenar_por || null,
        limite:         intent.limite      || null,
        dataset_id:     ultimoResultado?.dataset_id   || null,
        dataset_nome:   ultimoResultado?.dataset_nome || null,
        resultado_tipo: 'sem_dados',
        resultado_msg:  `Nenhum dado encontrado${detalhe}`,
        rows_count:     0,
      });
      { const _n = Date.now(), _pm = _recebidoEmAll ? (_n - new Date(_recebidoEmAll).getTime()) : (_n - _t0); const _l = this._registrarInterpretacao({ empresaId: empresaLogId, sender: senderAll, texto, intent, resultado: resultadoSemDados, resposta: respostaSemDados, duracaoMs: _n - _t0, recebidoEm: _recebidoEmAll, pipelineMs: _pm }); if (_timingCtxAll) { _timingCtxAll.logId = _l; _timingCtxAll.recebidoEm = _recebidoEmAll; } }
      return respostaSemDados;
    }

    const resultadoCombinado = { ...ultimoResultado, rows: todosRows };
    this.emit('iac-intent', {
      empresaId:    empresaLogId,
      ...this._metaMonitorIntent(intent, resultadoCombinado),
      intencao:     intent.intencao,
      provedor:     intent._provedor,
      motor:          this._rotuloMotor(intent),
      confianca:    intent.confianca,
      nivel_contexto: intent._nivel_contexto || 1,
      periodo:      intent.periodo   || {},
      filtros:      intent.filtros   || {},
      agrupar_por:  intent.agrupar_por  || null,
      ordenar_por:  intent.ordenar_por  || null,
      limite:       intent.limite        || null,
      dataset_id:   ultimoResultado?.dataset_id   || null,
      dataset_nome: ultimoResultado?.dataset_nome || null,
      resultado_tipo: 'sucesso',
      resultado_msg:  null,
      rows_count:   todosRows.length,
    });
    let resposta;
    if (resultadoCombinado.tipo === 'sucesso_ai_sql' && todosRows.length) {
      // IA-owner: formata as rows consolidadas (com coluna 'empresa') usando os mesmos
      // formatters programáticos do runner single — garante estilo uniforme entre empresas.
      const whatsappFmt = require('../erp/core/whatsapp-format-prompt');
      const runner = require('../erp/ia-owner/runner');
      const _NOME_MOD = { faturamento: 'Faturamento', compras: 'Compras', financeiro: 'Financeiro', comissao: 'Comissão' };
      const nomeModulo = _NOME_MOD[(intent._moduloDinamico || '').replace('_dinamico', '')] || null;
      const _grps = Array.isArray(intent.group_by) ? intent.group_by : (intent.agrupar_por ? [intent.agrupar_por] : []);
      const _iAno = _grps.indexOf('ano');
      const _iMes = _grps.findIndex(g => g === 'mes' || g === 'month');
      const anoFirst = (_iAno >= 0 && _iMes >= 0 && _iAno < _iMes) || (_iAno >= 0 && _iMes < 0)
        || /\bpor\s+ano\s+e\s+m[eê]s\b|\banual.*m[eê]s/i.test(texto || '');
      const periodoResolvido = ultimoResultado?._periodoCanonicoResolvido || null;
      const contextoConsulta = runner._test._buildContextoConsulta(intent, periodoResolvido, texto);
      resposta = whatsappFmt.buildFormatDirect(texto, todosRows, { contextoConsulta, nomeModulo, anoFirst })
        || whatsappFmt.buildFormatAnoMesDireto(todosRows, { contextoConsulta, nomeModulo })
        || whatsappFmt.buildFormatCompetenciaEntidade(todosRows, { contextoConsulta, nomeModulo, anoFirst })
        || whatsappFmt.buildFormatSimplesTemporal(todosRows, { contextoConsulta, nomeModulo, anoFirst })
        || responseFormatter.formatar(resultadoCombinado, intent, {
          empresaId: empresaLogId,
          messageTemplates,
          humanizarResposta: true,
          sugerirComparacao: true,
        });
    } else {
      resposta = responseFormatter.formatar(resultadoCombinado, intent, {
        empresaId: empresaLogId,
        messageTemplates,
        humanizarResposta: true,
        sugerirComparacao: true,
      });
    }

    const cabecalho = [`🏭 *${sucessos.join(' + ')}*`];
    if (semDataset.length) cabecalho.push(`⚠️ _Sem dataset: ${semDataset.join(', ')}_`);
    if (semDados.length)   cabecalho.push(`ℹ️ _Sem dados no período: ${semDados.join(', ')}_`);

    const respostaFinal = (_prefixoResetAll || '') + cabecalho.join('\n') + '\n' + resposta;

    if (sender && intent.intencao !== 'desconhecido') {
      this._saveLastIntent(sender, intent, '__all__');
    }

    { const _n = Date.now(), _pm = _recebidoEmAll ? (_n - new Date(_recebidoEmAll).getTime()) : (_n - _t0); const _l = this._registrarInterpretacao({ empresaId: empresaLogId, sender: senderAll, texto, intent, resultado: resultadoCombinado, resposta: respostaFinal, duracaoMs: _n - _t0, recebidoEm: _recebidoEmAll, pipelineMs: _pm }); if (_timingCtxAll) { _timingCtxAll.logId = _l; _timingCtxAll.recebidoEm = _recebidoEmAll; } }
    return respostaFinal;
  }
}

module.exports = IACWhatsAppService;
