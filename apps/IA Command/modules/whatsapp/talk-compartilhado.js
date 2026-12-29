'use strict';

// IA Talk — número compartilhado (C9, parte 2). O mesmo número de WhatsApp atende:
//   - o assistente do ERP, para quem é autorizado (como sempre);
//   - o atendimento humano do IA Talk, para quem não é autorizado e para o autorizado
//     que pede "atendente" (até o Talk encerrar ou passarem 4 h sem mensagem).
// Tudo depende da chave do canal whatsapp_channels.repassar_nao_autorizados_talk, que
// nasce DESLIGADA (0): com ela desligada nada aqui muda o comportamento do IA Command.
//
// Regra de segurança: na dúvida o IA Command responde como sempre. Nunca fica mudo por
// defeito. Ele só deixa uma mensagem para o Talk quando, ao mesmo tempo:
//   - a chave do canal está ligada;
//   - o telefone foi resolvido (@c.us): com o código interno do WhatsApp (@lid) o Talk
//     poderia não reconhecer a pessoa;
//   - o Talk deu sinal de vida há pouco (talk_batimento_em, a cada minuto): Talk parado
//     = ninguém atenderia;
//   - e o Talk deu RECIBO desta mensagem (talk_recibos_mensagem, gravado depois de persistir a
//     mensagem). Sem recibo em até 8 s, o IA Command responde como sempre:
//     o sinal de vida não prova que a mensagem chegou (Talk caiu agora, lista de teste…);
//   - e qualquer erro aqui devolve "seguir normal".

const channelStore = require('./channel-store');
const frasesChamado = require('../../../../packages/frases-chamado');
const { parecePedidoDeChamado, ehConsultaChamado } = frasesChamado;

const db = () => require('../database').getDB();

const VALIDADE_MS = 4 * 60 * 60 * 1000;
const BATIMENTO_MS = 3 * 60 * 1000;
const RECIBO_ESPERA_MS = 8000;
const RECIBO_PASSO_MS = 400;
// Decisão "assistente" de quem não é autorizado, sem resposta enviada: depois disto o Talk pode assumir.
const RETOMADA_MS = 3 * 60 * 1000;
// Aviso de passagem ("vou te passar...") só no começo do atendimento: o Talk pode marcar o atendimento
// segundos antes desta decisão. Com a conversa já em andamento (ex.: a Jaade pedindo o relato), a
// palavra "chamado"/"suporte"/"atendente" é do diálogo dela e o assistente fica em silêncio (teste real
// 24/12: duas respostas para o mesmo "Chamado").
const AVISO_PASSAGEM_MS = 60 * 1000;
// Tentativas de gravar o dono quando o banco está ocupado ou falha (além do busy_timeout do SQLite).
const ESPERAS_DONO_MS = [0, 300, 700];
// Palavras fixas (não passam pela IA): a mensagem inteira precisa ser uma delas.
const GATILHOS = new Set([
  'atendente', 'atendimento', 'humano',
  'suporte', 'chamado', 'abrir chamado', 'jaade',
  'quero suporte', 'quero abrir chamado', 'preciso de suporte',
  'falar com suporte', 'falar com o suporte', 'quero falar com o suporte',
  'falar com atendente', 'falar com um atendente', 'falar com o atendente',
  'falar com humano', 'falar com uma pessoa', 'falar com alguem',
  'quero falar com atendente', 'quero falar com um atendente', 'quero falar com uma pessoa',
]);
// Lista de produção (até 20/12): sem a chave de suporte, só estas passam o autorizado ao Talk.
const GATILHOS_BASE = new Set([
  'atendente', 'atendimento', 'humano',
  'falar com atendente', 'falar com um atendente', 'falar com o atendente',
  'falar com humano', 'falar com uma pessoa', 'falar com alguem',
  'quero falar com atendente', 'quero falar com um atendente', 'quero falar com uma pessoa',
]);
const VOLTAR = new Set([
  'voltar ao ia command', 'voltar para o ia command', 'voltar ia command',
  'voltar ao assistente', 'voltar para o assistente', 'voltar assistente',
]);
const MENU_GATILHOS = new Set([
  'menu', 'opcoes', 'opcao', 'voltar ao menu', 'voltar menu',
]);
// Palavra solta que lembra abertura de chamado mas não diz o quê (27/12/2026: "novo" foi para a IA do ERP,
// que começou a "abrir" um chamado que não existe). Só com a chave de suporte: mostra o menu 1/2/3.
const PALAVRAS_SOLTAS = new Set(['novo', 'nova', 'abrir', 'abertura', 'abrir novo', 'abrir um novo', 'quero abrir', 'quero abrir um novo', 'novo atendimento']);
// Escolha do menu digitada ou falada.
const escolhaDoMenu = (t) => frasesChamado.escolhaFalada(t) || t;
// Menu em aberto do número (a chave usa o número como o WhatsApp entrega, com ou sem o nono dígito).
function _menuAbertoDe(channelId, numero, agoraMs) {
  for (const v of new Set([digitos(numero), ...channelStore.variantesNumeroBrasil(numero)])) {
    const chave = `${channelId}:${v}`;
    const pend = _menuPendente.get(chave);
    if (pend && !pend.passagem && pend.ate > agoraMs) return chave;
  }
  return null;
}
// Jaade (J2A Consultoria): palavras de suporte para quem é AUTORIZADO, só com a chave do canal
// talk_suporte_autorizados ligada (nasce 0). Mesmo caminho do "atendente" (recibo, desfazer,
// "voltar ao assistente"); muda só o texto. Quem não é autorizado já vai ao Talk sem palavra nenhuma.
const SUPORTE = new Set(['suporte', 'chamado', 'abrir chamado']);
const TEXTOS = Object.freeze({
  passar: 'Certo! Vou te passar para o atendimento.\nSe quiser voltar ao menu, escreva *menu* ou *opções*.',
  // Só avisa a passagem: quem conduz a conversa a partir daqui é a Jaade (ela cumprimenta e pede os dados).
  suporte: 'Certo! Vou te passar para o suporte da J2A.\nPara voltar ao assistente, escreva *voltar ao assistente*.',
  voltar: 'Pronto, o IA Command voltou. Pode perguntar.',
  indisponivel: 'O atendimento com a equipe não está disponível agora. O IA Command continua por aqui; tente de novo em alguns minutos.',
  menuAutorizado: 'Olá! 😊 Como posso ajudar você hoje?\n\n1 - *Abrir um novo chamado*\n2 - *Falar com um atendente*\n3 - *Consultar informações do ERP (IA Command)*',
  chamadoSoPeloMenu: 'Por aqui eu só consulto informações do ERP. *Nenhum chamado foi aberto.*\n\nComo deseja seguir?\n\n1 - *Abrir um novo chamado*\n2 - *Falar com um atendente*\n3 - *Consultar informações do ERP (IA Command)*',
  escolhaNaoEntendida: 'Não entendi a opção pelo áudio. 🙏 Fale de novo ou digite o número:\n\n1 - *Abrir um novo chamado*\n2 - *Falar com um atendente*\n3 - *Consultar informações do ERP (IA Command)*',
  erpAtivo: 'Perfeito! Pode enviar sua pergunta sobre o ERP por aqui. 😊',
});
const _menuPendente = new Map();

function normalizarTexto(texto) {
  return String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim();
}
// Pedido de abertura (inclusive com erro de digitação): regra única, a mesma do IA Talk e da Jaade.
// "cancelar/fechar chamado" não abre nada, mas também é assunto da Jaade (nunca da IA do ERP).
const CANCELA_CHAMADO = /^(?:(?:eu )?(?:quero|queria|preciso|gostaria de) )?(?:cancelar|fechar|encerrar|finalizar) (?:(?:o|um|meu|esse|este) )?chamado$/;
const pedeChamadoSilencioso = (texto) => parecePedidoDeChamado(texto) || CANCELA_CHAMADO.test(normalizarTexto(texto)) || ehConsultaChamado(texto);
function pedeAtendimento(texto) {
  const norm = normalizarTexto(texto);
  if (!norm) return false;
  if (GATILHOS.has(norm)) return true;
  return pedeChamadoSilencioso(texto);
}
const SAUDACOES = new Set(['oi', 'ola', 'bom dia', 'boa tarde', 'boa noite', 'hello', 'hi']);
const ehSaudacao = (texto) => SAUDACOES.has(normalizarTexto(texto));
const DICA_SUPORTE = 'Se precisar abrir chamado ou falar com o suporte, digite *jaade* ou *chamado*.';
const ehComandoJaade = (texto) => /^\s*(?:\/?itsm|\/chamado)(?:\s|$)/i.test(String(texto || ''));
// Palavra de suporte com a chave do canal ligada (c = linha do canal com a coluna "suporte").
const pedeSuporte = (c, texto) => Number(c?.suporte) === 1 && SUPORTE.has(normalizarTexto(texto));
// Merge 23/12 (produção preservada): o que veio de 22/12 para o AUTORIZADO — menu de 3 opções na
// saudação, "chamado"/"jaade" com erro de digitação passando em silêncio à Jaade, /itsm e /chamado —
// só vale com a chave "Suporte para quem é autorizado" (talk_suporte_autorizados, nasce 0) ligada.
// Desligada, o autorizado segue exatamente como em produção: só "atendente" e afins passam ao Talk.
const extrasAutorizado = (c) => Number(c?.suporte) === 1;
const pedeAtendimentoCanal = (c, texto) => GATILHOS_BASE.has(normalizarTexto(texto)) || (extrasAutorizado(c) && pedeAtendimento(texto));
const pedeChamadoCanal = (c, texto) => extrasAutorizado(c) && !SUPORTE.has(normalizarTexto(texto)) &&
  (pedeChamadoSilencioso(texto) || ehComandoJaade(texto));
const pedePassagem = (c, texto) => pedeAtendimentoCanal(c, texto) || pedeSuporte(c, texto) || pedeChamadoCanal(c, texto);
function extrasAtivos(channelId) { try { const c = _canal(channelId); return chaveLigada(c) && extrasAutorizado(c); } catch (_) { return false; } }

const telefoneResolvido = (sender) => /^\d{10,15}@c\.us$/.test(String(sender || ''));
const digitos = (sender) => String(sender || '').split('@')[0].replace(/\D/g, '');

function _canal(channelId) {
  if (!channelId) return null;
  return db().prepare('SELECT repassar_nao_autorizados_talk AS chave, talk_suporte_autorizados AS suporte, talk_batimento_em AS batimento FROM whatsapp_channels WHERE id = ?').get(String(channelId)) || null;
}
const chaveLigada = (c) => Number(c?.chave) === 1;
const talkVivo = (c, agoraMs = Date.now()) => !!c?.batimento && agoraMs - Date.parse(c.batimento) <= BATIMENTO_MS;
function chaveAtiva(channelId) { try { return chaveLigada(_canal(channelId)); } catch (_) { return false; } }

function _linha(channelId, numero) {
  const variantes = channelStore.variantesNumeroBrasil(numero);
  if (!variantes.length) return null;
  return db().prepare(`SELECT channel_id, numero, iniciado_em, ultima_atividade_em FROM talk_atendimentos
      WHERE channel_id = ? AND numero IN (${variantes.map(() => '?').join(', ')})`).get(String(channelId), ...variantes) || null;
}

// Em atendimento no Talk e ainda dentro das 4 h sem mensagem (vencido = apaga e volta ao assistente).
function emAtendimento(channelId, numero, agoraMs = Date.now()) {
  const l = _linha(channelId, numero);
  if (!l) return false;
  if (agoraMs - Date.parse(l.ultima_atividade_em) > VALIDADE_MS) {
    encerrar(channelId, numero);
    return false;
  }
  return true;
}

function iniciar(channelId, numero, agoraMs = Date.now()) {
  const t = new Date(agoraMs).toISOString();
  db().prepare(`INSERT INTO talk_atendimentos (channel_id, numero, iniciado_em, ultima_atividade_em) VALUES (?, ?, ?, ?)
      ON CONFLICT (channel_id, numero) DO UPDATE SET ultima_atividade_em = excluded.ultima_atividade_em`).run(String(channelId), numero, t, t);
}

function tocar(channelId, numero, agoraMs = Date.now()) {
  const l = _linha(channelId, numero);
  if (l) db().prepare('UPDATE talk_atendimentos SET ultima_atividade_em = ? WHERE channel_id = ? AND numero = ?').run(new Date(agoraMs).toISOString(), l.channel_id, l.numero);
}

function encerrar(channelId, numero) {
  const variantes = channelStore.variantesNumeroBrasil(numero);
  if (!variantes.length) return 0;
  return db().prepare(`DELETE FROM talk_atendimentos WHERE channel_id = ? AND numero IN (${variantes.map(() => '?').join(', ')})`)
    .run(String(channelId), ...variantes).changes;
}

// ── Usado na entrada da mensagem (service.js _handleMessage) ────────────────
// Quem NÃO é autorizado: true = ficar em silêncio (o atendimento do Talk responde).
function repassarNaoAutorizado(channelId, sender, agoraMs = Date.now()) {
  try {
    if (!telefoneResolvido(sender)) return false;
    const c = _canal(channelId);
    return chaveLigada(c) && talkVivo(c, agoraMs);
  } catch (_) {
    return false;
  }
}

// Quem É autorizado: null = seguir normal (assistente). Senão { resposta, motivo, desfazer }:
// resposta = texto fixo para mandar (ou null = silêncio, a mensagem fica com o atendente);
// desfazer = a passagem foi feita agora e deve ser desfeita se o aviso não puder ser enviado.
function desvioAutorizado(channelId, sender, texto, agoraMs = Date.now(), { voz = false } = {}) {
  try {
    if (!telefoneResolvido(sender)) return null;
    const c = _canal(channelId);
    if (!chaveLigada(c)) return null;
    const numero = digitos(sender);
    const t = normalizarTexto(texto);
    if (emAtendimento(channelId, numero, agoraMs)) {
      // Talk parado no meio do atendimento: a pessoa volta para o assistente (ninguém responderia).
      if (!talkVivo(c, agoraMs)) { encerrar(channelId, numero); return null; }
      if (VOLTAR.has(t)) {
        encerrar(channelId, numero);
        db().prepare('INSERT OR REPLACE INTO talk_retorno_assistente (channel_id, numero, em) VALUES (?, ?, ?)').run(String(channelId), numero, new Date(agoraMs).toISOString());
        return { resposta: TEXTOS.voltar, motivo: 'voltou ao assistente' };
      }
      if (extrasAutorizado(c) && MENU_GATILHOS.has(t)) {
        encerrar(channelId, numero);
        db().prepare('INSERT OR REPLACE INTO talk_retorno_assistente (channel_id, numero, em) VALUES (?, ?, ?)').run(String(channelId), numero, new Date(agoraMs).toISOString());
        _menuPendente.set(`${channelId}:${numero}`, { ate: agoraMs + VALIDADE_MS });
        return { resposta: TEXTOS.menuAutorizado, motivo: 'menu inicial autorizado' };
      }
      const inicio = Date.parse(_linha(channelId, numero)?.iniciado_em || '');
      const recemIniciado = Number.isFinite(inicio) && agoraMs - inicio <= AVISO_PASSAGEM_MS;
      tocar(channelId, numero, agoraMs);
      // Escolha do menu que o Talk viu primeiro (decidirMensagem): só falta o aviso da opção 2.
      const escolhido = _menuPendente.get(`${channelId}:${numero}`);
      if (escolhido?.passagem) {
        _menuPendente.delete(`${channelId}:${numero}`);
        if (escolhido.passagem === '2' && escolhido.ate > agoraMs && escolhaDoMenu(t) === '2') return { resposta: TEXTOS.passar, motivo: 'pediu atendimento', desfazer: false };
      }
      // Atendimento já em andamento: quem conversa é o Talk (Jaade ou atendente); nada de aviso duplicado.
      if (!recemIniciado) return { resposta: null, motivo: 'em atendimento no IA Talk', aguardarRecibo: true };
      // Recém-marcado pelo Talk (que recebeu a cópia primeiro): o aviso de passagem sai do mesmo jeito,
      // mas uma falha nele NÃO desfaz o atendimento que já existia.
      if (pedeSuporte(c, t)) return { resposta: TEXTOS.suporte, motivo: 'pediu atendimento', desfazer: false };
      if (pedeChamadoCanal(c, texto)) return { resposta: null, motivo: 'abertura de chamado via IA Talk', aguardarRecibo: true };
      if (pedeAtendimentoCanal(c, texto)) return { resposta: TEXTOS.passar, motivo: 'pediu atendimento', desfazer: false };
      // Silêncio só com o recibo do Talk (quem chama espera por ele; sem recibo, assistente).
      return { resposta: null, motivo: 'em atendimento no IA Talk', aguardarRecibo: true };
    }
    const chaveMenu = `${channelId}:${numero}`;
    const pend = _menuPendente.get(chaveMenu);
    if (pend && !pend.passagem && pend.ate > agoraMs && extrasAutorizado(c)) {
      _menuPendente.delete(chaveMenu);
      const escolha = escolhaDoMenu(t);
      if (escolha === '1') {
        if (!talkVivo(c, agoraMs)) return { resposta: TEXTOS.indisponivel, motivo: 'abertura Jaade solicitada, mas o IA Talk está fora do ar' };
        iniciar(channelId, numero, agoraMs);
        return { resposta: null, motivo: 'abertura de chamado via IA Talk', aguardarRecibo: true, desfazer: true };
      }
      if (escolha === '2') {
        if (!talkVivo(c, agoraMs)) return { resposta: TEXTOS.indisponivel, motivo: 'pediu atendimento, mas o IA Talk está fora do ar' };
        iniciar(channelId, numero, agoraMs);
        return { resposta: TEXTOS.passar, motivo: 'pediu atendimento', desfazer: true };
      }
      if (escolha === '3' || t === 'erp' || t === 'ia command') {
        return { resposta: TEXTOS.erpAtivo, motivo: 'escolheu IA Command' };
      }
      // Escolha falada que a transcrição trocou por outra palavra: o menu continua valendo.
      if (voz && t && !t.includes(' ') && !pedePassagem(c, texto) && !PALAVRAS_SOLTAS.has(t) && !MENU_GATILHOS.has(t) && !ehSaudacao(texto) && talkVivo(c, agoraMs)) {
        _menuPendente.set(chaveMenu, { ate: agoraMs + VALIDADE_MS });
        return { resposta: TEXTOS.escolhaNaoEntendida, motivo: 'escolha do menu não entendida' };
      }
    } else if (pend) {
      _menuPendente.delete(chaveMenu);
    }
    if (pedeChamadoCanal(c, texto)) {
      if (!talkVivo(c, agoraMs)) return { resposta: TEXTOS.indisponivel, motivo: 'abertura Jaade solicitada, mas o IA Talk está fora do ar' };
      iniciar(channelId, numero, agoraMs);
      return { resposta: null, motivo: 'abertura de chamado via IA Talk', aguardarRecibo: true, desfazer: true };
    }
    if (pedeAtendimentoCanal(c, texto) || pedeSuporte(c, t)) {
      if (!talkVivo(c, agoraMs)) return { resposta: TEXTOS.indisponivel, motivo: 'pediu atendimento, mas o IA Talk está fora do ar' };
      iniciar(channelId, numero, agoraMs);
      return { resposta: GATILHOS_BASE.has(t) ? TEXTOS.passar : TEXTOS.suporte, motivo: 'pediu atendimento', desfazer: true };
    }
    if (extrasAutorizado(c) && (ehSaudacao(texto) || MENU_GATILHOS.has(t) || PALAVRAS_SOLTAS.has(t)) && talkVivo(c, agoraMs)) {
      _menuPendente.set(chaveMenu, { ate: agoraMs + VALIDADE_MS });
      if (_menuPendente.size > 500) _menuPendente.delete(_menuPendente.keys().next().value);
      return { resposta: TEXTOS.menuAutorizado, motivo: 'menu inicial autorizado' };
    }
    return null;
  } catch (_) {
    return null;
  }
}

// Aguarda a decisão da mensagem identificada pelo provedor.
let esperaReciboMs = RECIBO_ESPERA_MS; // os testes encurtam
function numeroDaDecisao(sender) {
  const variantes = channelStore.variantesNumeroBrasil(digitos(sender));
  return variantes.find(v => v.startsWith('55') && v.length === 12) || variantes[0] || '';
}

function escolherDono(channelId, sender, mensagemId, desejado, { naoAutorizado = false } = {}) {
  const numero = numeroDaDecisao(sender);
  if (!channelId || !numero || !mensagemId || !['talk', 'assistente'].includes(desejado)) return null;
  const banco = db();
  return banco.transaction(() => {
    banco.prepare('INSERT OR IGNORE INTO talk_decisoes_mensagem (channel_id, numero, mensagem_id, dono, criado_em, nao_autorizado) VALUES (?, ?, ?, ?, ?, ?)')
      .run(String(channelId), numero, String(mensagemId), desejado, new Date().toISOString(), naoAutorizado ? 1 : 0);
    return banco.prepare('SELECT dono FROM talk_decisoes_mensagem WHERE channel_id = ? AND numero = ? AND mensagem_id = ?')
      .get(String(channelId), numero, String(mensagemId))?.dono || null;
  })();
}

// Grava o dono com novas tentativas (banco ocupado/falha passageira). { dono } ou { dono: null, erro }.
// Sem conseguir gravar, quem chama responde como sempre (nunca fica mudo) e registra o erro: é o único
// caso em que a mesma mensagem pode ser atendida pelos dois (falha de banco; nunca mensagem perdida).
async function registrarDono(channelId, sender, mensagemId, desejado, opcoes = {}) {
  let erro = null;
  for (const espera of ESPERAS_DONO_MS) {
    if (espera) await new Promise(r => setTimeout(r, espera));
    try {
      const dono = escolherDono(channelId, sender, mensagemId, desejado, opcoes);
      if (dono) return { dono };
    } catch (e) { erro = e; }
  }
  return { dono: null, erro: erro || new Error('decisão não gravada') };
}

// A resposta do assistente a quem não é autorizado saiu: o Talk não assume mais esta mensagem.
function marcarRespondida(channelId, sender, mensagemId) {
  try {
    const numero = numeroDaDecisao(sender);
    if (!numero || !mensagemId) return false;
    return db().prepare(`UPDATE talk_decisoes_mensagem SET respondida_em = ? WHERE channel_id = ? AND numero = ? AND mensagem_id = ?
        AND dono = 'assistente' AND respondida_em IS NULL`).run(new Date().toISOString(), String(channelId), numero, String(mensagemId)).changes > 0;
  } catch (_) { return false; }
}

async function aguardarRecibo(channelId, sender, mensagemId, { esperaMs = esperaReciboMs, passoMs = RECIBO_PASSO_MS, naoAutorizado = false, aoFalhar = null } = {}) {
  try {
    const numero = numeroDaDecisao(sender);
    if (!numero || !mensagemId) return false;
    const consulta = db().prepare('SELECT dono FROM talk_decisoes_mensagem WHERE channel_id = ? AND numero = ? AND mensagem_id = ?');
    const fim = Date.now() + esperaMs;
    for (;;) {
      const dono = consulta.get(String(channelId), numero, String(mensagemId))?.dono;
      if (dono) return dono === 'talk';
      if (Date.now() >= fim) {
        const r = await registrarDono(channelId, sender, mensagemId, 'assistente', { naoAutorizado });
        if (!r.dono && aoFalhar) aoFalhar(r.erro);
        return r.dono === 'talk';
      }
      await new Promise(r => setTimeout(r, passoMs));
    }
  } catch (_) { return false; }
}

// O aviso de passagem não saiu: desfaz, e a pessoa continua com o assistente.
function desfazerPassagem(channelId, sender) {
  try { return encerrar(channelId, digitos(sender)); } catch (_) { return 0; }
}

// ── Usado pelas rotas internas que o IA Talk chama (servico-externo-routes.js) ──
function canalPorNumero(numeroCanal) {
  const variantes = channelStore.variantesNumeroBrasil(numeroCanal);
  if (!variantes.length) return null;
  return db().prepare(`SELECT id, repassar_nao_autorizados_talk AS chave, talk_suporte_autorizados AS suporte, talk_batimento_em AS batimento FROM whatsapp_channels
      WHERE ativo = 1 AND numero IN (${variantes.map(() => '?').join(', ')}) ORDER BY criado_em LIMIT 1`).get(...variantes) || null;
}

function _estado(canal, numero, agoraMs) {
  const autorizado = channelStore.listarEmpresasDoCanal(canal.id).some(e => channelStore.senderAutorizadoEmpresa(e.empresa_id, numero));
  return { canal_encontrado: true, repassar_ligado: chaveLigada(canal), autorizado, em_atendimento: emAtendimento(canal.id, digitos(numero), agoraMs) };
}

// Uma decisão só, tomada aqui, para cada mensagem que o Talk recebeu no número compartilhado.
// Vale nas duas ordens de chegada (o Talk pode receber a cópia antes ou depois do IA Command):
// se a pessoa autorizada pediu atendimento, a passagem é marcada aqui mesmo.
function mensagemNoTalk(numeroCanal, numero, texto, { recibo = true, agoraMs = Date.now(), mensagemEm = null } = {}) {
  const canal = canalPorNumero(numeroCanal);
  if (!canal) return { canal_encontrado: false, repassar_ligado: false, autorizado: false, em_atendimento: false };
  const e = _estado(canal, numero, agoraMs);
  if (recibo && e.repassar_ligado && e.autorizado && !e.em_atendimento && pedePassagem(canal, texto) && talkVivo(canal, agoraMs)) {
    e.em_atendimento = true;
  }
  return e;
}

// audio: o Talk ainda não sabe o que foi falado. Com a chave de áudio do canal ligada, quem decide é a
// transcrição feita na entrada do IA Command: até lá devolve aguardar_audio e NÃO grava dono (27/12/2026:
// gravava "assistente" na hora e "quero abrir um chamado" falado nunca chegava à Jaade).
function decidirMensagem(numeroCanal, numero, mensagemId, texto, { audio = false } = {}) {
  const canal = canalPorNumero(numeroCanal);
  if (!canal) return { canal_encontrado: false, repassar_ligado: false, dono: null };
  if (!chaveLigada(canal)) return { canal_encontrado: true, repassar_ligado: false, dono: null };
  const estado = mensagemNoTalk(numeroCanal, numero, texto);
  if (audio && estado.autorizado && !estado.em_atendimento && transcreverAntes(canal.id, numero)) {
    const decidida = db().prepare('SELECT 1 FROM talk_decisoes_mensagem WHERE channel_id = ? AND numero = ? AND mensagem_id = ?')
      .get(canal.id, numeroDaDecisao(numero), String(mensagemId));
    if (!decidida) return { canal_encontrado: true, repassar_ligado: true, dono: null, aguardar_audio: true };
  }
  const normTexto = normalizarTexto(texto);
  // Resposta ao menu 1/2/3 que o Talk recebeu antes do IA Command: "1" e "2" são do Talk (27/12/2026:
  // ficavam com o assistente e a abertura não começava).
  const escolha = estado.autorizado && !estado.em_atendimento && extrasAutorizado(canal) && ['1', '2'].includes(escolhaDoMenu(normTexto)) && talkVivo(canal)
    ? escolhaDoMenu(normTexto) : null;
  const chaveMenu = escolha ? _menuAbertoDe(canal.id, numero, Date.now()) : null;
  const desejado = chaveMenu ? 'talk' : (VOLTAR.has(normTexto) || (extrasAutorizado(canal) && MENU_GATILHOS.has(normTexto))) ? 'assistente' : (!estado.autorizado || estado.em_atendimento ? 'talk' : 'assistente');
  let dono = escolherDono(canal.id, numero, mensagemId, desejado, { naoAutorizado: !estado.autorizado });
  if (dono === 'talk' && estado.autorizado && !emAtendimento(canal.id, digitos(numero)) && (chaveMenu || pedePassagem(canal, texto))) iniciar(canal.id, digitos(numero));
  if (dono === 'talk' && chaveMenu) _menuPendente.set(chaveMenu, { ate: Date.now() + AVISO_PASSAGEM_MS, passagem: escolha });
  // O assistente ficou com a mensagem de quem NÃO é autorizado e ainda não respondeu: o Talk espera
  // (aguardar) e, passados alguns minutos sem resposta (IA Command caiu), assume — essa pessoa só
  // receberia o aviso de "não autorizado". Pergunta de usuário do ERP nunca é assumida pelo Talk.
  if (dono === 'assistente') {
    const d = db().prepare('SELECT nao_autorizado, respondida_em, criado_em FROM talk_decisoes_mensagem WHERE channel_id = ? AND numero = ? AND mensagem_id = ?')
      .get(canal.id, numeroDaDecisao(numero), String(mensagemId));
    if (d && Number(d.nao_autorizado) === 1 && !d.respondida_em) {
      if (Date.now() - Date.parse(d.criado_em) < RETOMADA_MS) return { canal_encontrado: true, repassar_ligado: true, dono, aguardar: true };
      const r = db().prepare(`UPDATE talk_decisoes_mensagem SET dono = 'talk' WHERE channel_id = ? AND numero = ? AND mensagem_id = ?
          AND dono = 'assistente' AND respondida_em IS NULL`).run(canal.id, numeroDaDecisao(numero), String(mensagemId));
      if (r.changes) dono = 'talk';
      return { canal_encontrado: true, repassar_ligado: true, dono, retomada: dono === 'talk' };
    }
  }
  return { canal_encontrado: true, repassar_ligado: true, dono };
}

function estadoDoNumero(numeroCanal, numero, agoraMs = Date.now()) {
  const canal = canalPorNumero(numeroCanal);
  if (!canal) return { canal_encontrado: false, repassar_ligado: false, autorizado: false, em_atendimento: false };
  return _estado(canal, numero, agoraMs);
}

// "Estou vivo" do Talk para este número (a cada minuto, só com o canal conectado lá).
function registrarBatimento(numeroCanal, agoraMs = Date.now()) {
  const canal = canalPorNumero(numeroCanal);
  if (!canal) return { canal_encontrado: false, repassar_ligado: false };
  db().prepare('UPDATE whatsapp_channels SET talk_batimento_em = ? WHERE id = ?').run(new Date(agoraMs).toISOString(), canal.id);
  return { canal_encontrado: true, repassar_ligado: chaveLigada(canal) };
}

// O IA Talk abriu ou respondeu uma conversa (chamado do sistema de origem, resposta do atendente):
// se a pessoa é autorizada aqui, a resposta dela precisa ir para o atendente, não para o assistente.
function iniciarPorNumero(numeroCanal, numero, agoraMs = Date.now(), atividadeEm = null, reconciliacao = false) {
  const canal = canalPorNumero(numeroCanal);
  if (!canal) return { canal_encontrado: false, repassar_ligado: false };
  // Chave desligada: não grava nada (senão ligar a chave depois desviaria esta pessoa sem ela pedir).
  if (!chaveLigada(canal)) return { canal_encontrado: true, repassar_ligado: false };
  const variantes = channelStore.variantesNumeroBrasil(numero);
  const retorno = variantes.length && db().prepare(`SELECT em FROM talk_retorno_assistente WHERE channel_id = ? AND numero IN (${variantes.map(() => '?').join(', ')}) ORDER BY em DESC LIMIT 1`).get(canal.id, ...variantes);
  const atividade = atividadeEm ? Date.parse(atividadeEm) : agoraMs;
  if (!Number.isFinite(atividade) || (retorno && (reconciliacao || Date.parse(retorno.em) >= atividade))) return { canal_encontrado: true, repassar_ligado: true, ignorado: true };
  if (retorno && !reconciliacao) db().prepare(`DELETE FROM talk_retorno_assistente WHERE channel_id = ? AND numero IN (${variantes.map(() => '?').join(', ')})`).run(canal.id, ...variantes);
  const existente = _linha(canal.id, numero);
  if (!existente || Date.parse(existente.ultima_atividade_em) < atividade) iniciar(canal.id, existente?.numero || digitos(numero), atividade);
  return { canal_encontrado: true, repassar_ligado: true };
}

// O IA Talk encerrou a conversa: a pessoa volta para o assistente.
// menu=true (Jaade, 24/12): a última mensagem dela já mostrou o menu "1/2/3"; a próxima resposta
// numérica vale como escolha (mesma regra do menu inicial, só para autorizado com a chave de suporte).
function encerrarPorNumero(numeroCanal, numero, { menu = false, agoraMs = Date.now() } = {}) {
  const canal = canalPorNumero(numeroCanal);
  if (!canal) return { canal_encontrado: false, encerrados: 0 };
  const encerrados = encerrar(canal.id, digitos(numero));
  let menuArmado = false;
  if (menu === true && extrasAutorizado(canal)) {
    // Todas as variantes do nono dígito: a chave do menu usa o número como o WhatsApp entrega.
    for (const v of new Set([digitos(numero), ...channelStore.variantesNumeroBrasil(numero)])) {
      _menuPendente.set(`${canal.id}:${v}`, { ate: agoraMs + VALIDADE_MS });
    }
    menuArmado = true;
  }
  return { canal_encontrado: true, encerrados, ...(menu === true ? { menu_armado: menuArmado } : {}) };
}

// ── Fase 4 (áudio, D-6) ── chave própria do canal (audio_roteamento_talk, nasce 0) que só vale com o
// repasse ao IA Talk ligado. Desligada: nada muda no IA Command.
function audioRoteamentoAtivo(channelId) {
  try {
    const c = db().prepare('SELECT repassar_nao_autorizados_talk AS chave, audio_roteamento_talk AS audio FROM whatsapp_channels WHERE id = ?').get(String(channelId));
    return Number(c?.chave) === 1 && Number(c?.audio) === 1;
  } catch (_) { return false; }
}

// O áudio deve ser transcrito ANTES de decidir quem atende? Com a chave de áudio, sempre; sem ela, só
// quando a pessoa está respondendo ao menu 1/2/3 (27/12/2026: "Um" falado ia para a IA do ERP).
function transcreverAntes(channelId, numero, agoraMs = Date.now()) {
  if (audioRoteamentoAtivo(channelId)) return true;
  return extrasAtivos(channelId) && !!_menuAbertoDe(channelId, numero, agoraMs);
}

// D-6: a abertura de chamado é exclusiva do fluxo Jaade → SoftExpert. O IA Command nunca anuncia
// chamado aberto/registrado/criado nem número de protocolo de chamado. Plural ('chamados abertos',
// relatórios) não é anúncio e passa.
const ANUNCIO_CHAMADO = [
  /\bchamado (?:(?:numero|n[o0]?) )?(?:\d[0-9a-z]* |de [a-z]+ )?(?:(?:ja |foi |ja foi |esta |sera )?)(?:aberto|registrado|criado|gerado|cadastrado)\b(?! (?:em|ha|no dia|por|pelo|pela|desde)\b)/,
  /\b(?:abri|registrei|criei|gerei|cadastrei) (?:o |um |seu |novo )?chamado\b/,
  /\bprotocolo (?:do |de )?(?:chamado|atendimento|solicitacao)\b/,
  /\bnumero do (?:seu )?chamado (?:e|eh)\b/,
];
function anunciaChamado(texto) {
  const t = normalizarTexto(texto);
  return !!t && ANUNCIO_CHAMADO.some(re => re.test(t));
}
// A IA do ERP conduzindo uma abertura que ela não faz: oferece abrir ou pede assunto/descrição.
const CHAMADO_ALVO = '(?:(?:um|o|seu|este|esse|novo) )*chamado\\b';
const OFERTA_CHAMADO = new RegExp('\\b(?:vou|irei|posso|consigo|podemos) (?:abrir|registrar|criar|cadastrar) ' + CHAMADO_ALVO +
  '|\\bque eu (?:abra|registre|crie|cadastre) ' + CHAMADO_ALVO + '|\\b(?:abrindo|registrando|criando) ' + CHAMADO_ALVO);
const PEDE_DADOS_CHAMADO = new RegExp('\\b(?:abrir|abrirmos|registrar|criar|cadastrar|abertura do|abertura de) ' + CHAMADO_ALVO);
const PEDIDO_DE_DADOS = /\b(?:preciso|precisamos|informe|informar|descreva|descrever|descricao|assunto|detalhe|detalhes|me diga|me conte|me passe|qual|quais|em que|o que)\b/;
function conduzChamado(texto) {
  const t = normalizarTexto(texto);
  if (!t || t.length > 900) return false; // relatório longo não é diálogo de abertura
  return OFERTA_CHAMADO.test(t) || (PEDE_DADOS_CHAMADO.test(t) && PEDIDO_DE_DADOS.test(t));
}
// Resposta da IA que anuncia ou conduz abertura de chamado: devolve o texto que deve sair no lugar, ou
// null para enviar a resposta como está. Com o suporte ligado sai o menu, e a próxima resposta "1" já
// abre pela Jaade. Canal sem suporte nem áudio: nunca muda nada.
// Pedido de chamado falado que ficou com o assistente (chave de áudio desligada, ou o Talk sem recibo):
// a IA do ERP não é chamada; sai o menu e a próxima resposta "1" abre pela Jaade. null = seguir normal.
function menuParaPedidoFalado(channelId, sender, texto, agoraMs = Date.now()) {
  try {
    if (!telefoneResolvido(sender) || !extrasAtivos(channelId) || !talkVivo(_canal(channelId), agoraMs)) return null;
    if (!pedeAtendimento(texto) && !PALAVRAS_SOLTAS.has(normalizarTexto(texto))) return null;
    _menuPendente.set(`${channelId}:${digitos(sender)}`, { ate: agoraMs + VALIDADE_MS });
    return TEXTOS.menuAutorizado;
  } catch (_) { return null; }
}
function trocaRespostaDeChamado(channelId, sender, resposta, agoraMs = Date.now()) {
  const comMenu = extrasAtivos(channelId);
  if (!comMenu && !audioRoteamentoAtivo(channelId)) return null;
  if (!anunciaChamado(resposta) && !(comMenu && conduzChamado(resposta))) return null;
  if (!comMenu || !telefoneResolvido(sender) || !talkVivo(_canal(channelId), agoraMs)) return TEXTO_CHAMADO_PELA_JAADE;
  _menuPendente.set(`${channelId}:${digitos(sender)}`, { ate: agoraMs + VALIDADE_MS });
  return TEXTOS.chamadoSoPeloMenu;
}
const TEXTO_CHAMADO_PELA_JAADE = 'Não consigo abrir chamados por aqui. Para abrir um chamado, envie *quero abrir um chamado* (por texto ou áudio) que a Jaade, nossa assistente de chamados, conduz a abertura com você. 😊';

// ── Chaves do número compartilhado, configuradas pelo IA Talk (Canais) ──
// O valor continua aqui, no canal do IA Command: é aqui que cada mensagem é decidida,
// sem depender do Talk estar no ar. Só a tela mudou de lugar (o Talk grava pela rota interna).
function chavesDoCanal(numeroCanal) {
  const c = canalPorNumero(numeroCanal);
  if (!c) return { canal_encontrado: false };
  return { canal_encontrado: true, repassar: chaveLigada(c), suporte: Number(c.suporte) === 1 };
}

// valores: { repassar?: boolean, suporte?: boolean }. Só muda o que veio.
function definirChavesDoCanal(numeroCanal, valores = {}) {
  const c = canalPorNumero(numeroCanal);
  if (!c) return { canal_encontrado: false };
  if (typeof valores.repassar === 'boolean') channelStore.definirRepassarTalk(c.id, valores.repassar ? 1 : 0);
  if (typeof valores.suporte === 'boolean') channelStore.definirSuporteTalk(c.id, valores.suporte ? 1 : 0);
  return chavesDoCanal(numeroCanal);
}

// Para a Jaade mostrar (só leitura) se algum canal leva "suporte" ao Talk.
function canaisComSuporte() {
  return db().prepare(`SELECT nome, repassar_nao_autorizados_talk AS chave FROM whatsapp_channels
      WHERE ativo = 1 AND talk_suporte_autorizados = 1 ORDER BY nome`).all()
    .map(c => ({ nome: c.nome, efetivo: Number(c.chave) === 1 }));
}

module.exports = {
  extrasAtivos,
  audioRoteamentoAtivo, transcreverAntes, anunciaChamado, conduzChamado, trocaRespostaDeChamado, menuParaPedidoFalado, TEXTO_CHAMADO_PELA_JAADE,
  chavesDoCanal, definirChavesDoCanal, canaisComSuporte,
  VALIDADE_MS, BATIMENTO_MS, TEXTOS, DICA_SUPORTE, normalizarTexto, pedeAtendimento, ehSaudacao, SUPORTE,
  repassarNaoAutorizado, desvioAutorizado, desfazerPassagem, aguardarRecibo, escolherDono, registrarDono, marcarRespondida, chaveAtiva, RETOMADA_MS,
  mensagemNoTalk, decidirMensagem, estadoDoNumero, registrarBatimento, iniciarPorNumero, encerrarPorNumero,
  _test: { emAtendimento, iniciar, encerrar, canalPorNumero, definirEsperaRecibo: (ms) => { esperaReciboMs = ms; } },
};
