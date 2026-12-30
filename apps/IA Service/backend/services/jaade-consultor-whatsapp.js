'use strict';

const { createHash } = require('node:crypto');
const { getDB } = require('../database');
const { encryptSecret, decryptSecret } = require('./crypto-envelope');
const fontes = require('../repositories/agente-local-repository');
const clientes = require('./radar-clientes-service');
const { protegerTexto } = require('./jaade-protecao');
const { pedidoDeChamado, parecePedidoDeChamado, confirmaAbertura } = require('../../../../packages/frases-chamado');
const parametros = require('../../../IAHUB/backend/parametros/store');

const TTL_MS = 15 * 60000;
const CMD_RE = /^\s*(?:\/?(chamado|itsm)(?:\s+([\s\S]*))?|1|(?:(?:oi|ol[aá]|bom dia|boa tarde|boa noite)[,!\s]+)?(?:(?:eu\s+)?(?:quero|queria|gostaria de|preciso)\s+)?(?:abrir\s+)?(?:(?:um|outro|mais\s+um)\s+)?(?:novo\s+)?(?:chamado|chamdo|chmado|ticket|jaade|jade))\s*[.!?]*$/i;
const CANCELAR_RE = /^\s*(?:cancelar|sair|parar|0)\s*$/i;
const CONFIRMAR_RE = /^\s*(?:1|sim|s|confirmar|confirmo|ok)\s*$/i;

const protocolo = r => (r.estado === 'confirmada' ? 'JA-' + String(r.id).padStart(8, '0') : null);
const ler = r => JSON.parse(decryptSecret(r.conteudo));
const escopo = (empresa, fonte, aplicacao, canal, consultorId) =>
  createHash('sha256').update(JSON.stringify([empresa, fonte, 'consultor', aplicacao, canal, String(consultorId)])).digest('hex');

function normalizar(v) {
  return String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
}

function parseSistema(v) {
  const n = normalizar(v);
  if (n === '1' || n === 'protheus' || n === 'totvs protheus') return 'TOTVS Protheus';
  if (n === '2' || n === 'softexpert' || n === 'se') return 'SoftExpert';
  return null;
}

function parseAmbiente(v) {
  const n = normalizar(v);
  if (n === '1' || n === 'producao' || n === 'prod') return 'producao';
  if (n === '2' || n === 'homologacao' || n === 'homolog') return 'homologacao';
  return null;
}

function ambienteLabel(v) {
  return v === 'producao' ? 'Produção' : v === 'homologacao' ? 'Homologação' : v || '—';
}

function resumoPrevia(salvo, v2 = false) {
  const telAviso = salvo.solicitante?.telefone ? 'sim (WhatsApp cadastrado)' : 'não (sem telefone no SoftExpert)';
  const qtdAnexos = Array.isArray(salvo.anexos) ? salvo.anexos.length : 0;
  return [
    '*Confira os dados para abertura do chamado:*',
    `• *Cliente:* ${salvo.cliente}`,
    `• *Solicitante:* ${salvo.solicitante.nome}`,
    `• *Aviso ao cliente:* ${telAviso}`,
    `• *Sistema:* ${salvo.dados.sistema}`,
    ...(salvo.dados.modulo ? [`• *Módulo:* ${salvo.dados.modulo}`] : []),
    ...(salvo.dados.servico ? [`• *Serviço:* ${salvo.dados.servico}`] : []),
    `• *Ambiente:* ${ambienteLabel(salvo.dados.ambiente)}`,
    `• *Relato:* ${salvo.dados.relato}`,
    ...(qtdAnexos ? [`• *Anexos:* ${qtdAnexos} arquivo(s) (${salvo.anexos.map(a => a.nome || 'anexo').join(', ')})`] : []),
    '',
    '1 - *Confirmar abertura*',
    '2 - *Cancelar*',
    ...(v2 ? ['3 - *Corrigir*'] : []),
  ].join('\n');
}

// Fase 2 (chave iatalk.jaade.maquina_v2): comandos gerais do consultor, determinísticos.
const TEXTO_CORRIGIR = 'O que deseja corrigir? Envie uma das opções:\n• *mudar cliente*\n• *mudar sistema*\n• *mudar módulo*\n• *alterar relato*\n• *trocar anexo*\n\nOu responda *1* para confirmar como está.';
const TEXTO_CONFLITO = 'Recebi duas mensagens ao mesmo tempo e não consegui gravar esta. Por favor, envie a última mensagem novamente.';

function comandoConsultorV2(texto, etapa) {
  const n = normalizar(texto).replace(/[.!?]+$/, '').replace(/\s+/g, ' ').trim();
  if (/^(?:(?:quero|pode)\s+)?(?:mudar|muda|mude|trocar|troca|troque|alterar|altera|altere|corrigir|corrija|corrige)\s+(?:o\s+)?sistema$/.test(n)) return 'sistema';
  if (/^(?:(?:quero|pode)\s+)?(?:mudar|muda|mude|trocar|troca|troque|alterar|altera|altere|corrigir|corrija|corrige)\s+(?:o\s+)?modulo$/.test(n)) return 'modulo';
  if (/^(?:(?:quero|pode)\s+)?(?:mudar|muda|mude|trocar|troca|troque|alterar|altera|altere|corrigir|corrija|corrige)\s+(?:o\s+)?relato$/.test(n)) return 'relato';
  if (/^(?:(?:quero|pode)\s+)?(?:mudar|muda|mude|trocar|troca|troque|alterar|altera|altere|corrigir|corrija|corrige)\s+(?:o\s+)?(?:cliente|solicitante)$/.test(n)) return 'cliente';
  if (/^(?:trocar|troca|troque|remover|remove|remova|tirar|tira|tire|excluir|exclui|exclua)\s+(?:o\s+)?anexo$/.test(n)) return 'anexo';
  if (n === 'voltar') return 'voltar';
  if (n === 'corrigir' || (etapa === 'confirmar' && n === '3')) return 'corrigir';
  return null;
}

function extrairTrocaModulo(texto) {
  const bruto = String(texto || '').replace(/[.!?]+$/, '').trim();
  if (!bruto || bruto.length > 100) return null;
  const m = bruto.match(/(?:^(?:(?:eu\s+)?(?:quero|queria|gostaria de|preciso|pode)\s+)?(?:mudar|muda|mude|trocar|troca|troque|alterar|altera|altere|corrigir|corrija|corrige|colocar|coloca|coloque|passar|passa|passe|definir|defina|considerar|considere|usar|use)\s+(?:o\s+)?m[oó]dulo(?:\s+(?:para|pra|como|por))?\s+|^(?:o\s+)?m[oó]dulo(?:\s+(?:[eé]|seria|fica|para|pra|como|:))?\s+)(.{2,60})$/i);
  if (!m) return null;
  const alvo = m[1].replace(/^(?:para|pra|como|o|a)\s+/i, '').trim();
  return alvo.length >= 2 ? alvo : null;
}

// 24/12: exemplo sem nome real e separadores simples (| ; ou /) para "cliente e usuário numa linha só".
const EXEMPLO_ATALHO = '`NOME DA EMPRESA | NOME DO USUARIO`';
const PERGUNTA_CLIENTE = 'Para qual *cliente* deseja abrir o chamado? Digite parte do nome.\n' +
  `Se já souber o usuário, pode mandar os dois numa linha só (ex.: ${EXEMPLO_ATALHO}; também vale \`/\` ou \`;\` no lugar da \`|\`).`;

// "|" e ";" separam cliente, usuário e (no /itsm) sistema, ambiente e relato. "/" só vale com exatamente
// duas partes de pelo menos dois caracteres cada (nome de cliente pode ter barra).
function separarClienteUsuario(t) {
  const s = String(t || '');
  for (const sep of ['|', ';']) {
    if (s.includes(sep)) return { sep, partes: s.split(sep).map(p => p.trim()).filter(Boolean) };
  }
  if (s.includes('/')) {
    const partes = s.split('/').map(p => p.trim());
    if (partes.length === 2 && partes.every(p => (normalizar(p).match(/[a-z0-9]/g) || []).length >= 2)) return { sep: '/', partes };
  }
  return null;
}

function relatoValidoV2(texto) {
  const t = String(texto || '').trim();
  if (t.length < 5 || !/[a-zA-ZÀ-ÿ]{2,}/.test(t)) return false;
  if (CMD_RE.test(t) || pedidoDeChamado(t) === 'puro' || CONFIRMAR_RE.test(t) || CANCELAR_RE.test(t) || parseSistema(t)) return false;
  if (comandoConsultorV2(t, '')) return false;
  return !/^(oi|ola|bom dia|boa tarde|boa noite|obrigad[oa]|valeu|tudo bem|beleza)\W*$/.test(normalizar(t));
}

// Cadastro do próprio consultor no SoftExpert pelo telefone (usuário ativo único com esse número).
// Devolve null se não achar um só: aí a pergunta "para quem" não aparece e segue como sempre.
async function cadastroDoConsultor(empresa, fonte, telefone) {
  try {
    if (!telefone) return null;
    const rows = await require('./jaade-talk-contatos').localizarPorTelefone(empresa, fonte, telefone);
    if (!Array.isArray(rows) || rows.length !== 1) return null;
    const pessoas = await clientes.buscar(empresa, fonte, String(rows[0].CDUSER), true).catch(() => []);
    const p = pessoas?.[0];
    if (!p?.cduser || !p.cddepartment || !p.cliente) return null;
    return { cliente: p.cliente, solicitante: { id: p.cduser, iduser: p.iduser, nome: p.solicitante, cddepartment: p.cddepartment,
      telefone: p.telefone || null, situacaoValidacao: 'validada' } };
  } catch { return null; }
}

// Fim da abertura (cancelada): sessão encerrada no IA Talk e número devolvido ao IA Command com o menu.
function liberarConsultor(empresa, canal, consultor) {
  try { require('./iatalk-envio-service').encerrarSessaoConsultor(empresa, { canal, consultor: consultor?.id }).catch(() => null); }
  catch { /* nunca atrapalha a resposta */ }
}

function fonteUnicaOuPadrao(empresa) {
  const lista = fontes.listarFontes(empresa, { ativo: true })
    .filter(f => String(f.sistemaOrigem || '').toLowerCase() === 'softexpert');
  if (!lista.length) return { erro: 'Nenhuma fonte SoftExpert ativa configurada para esta empresa.' };
  // Pausar o timer não pode redirecionar um consultor para outra fonte.
  const comWhatsapp = lista.filter(f => require('./jaade-whatsapp-se').intervalo(empresa, f.id, { ignorarPausa: true }));
  if (comWhatsapp.length === 1) return { fonte: comWhatsapp[0].id };
  if (lista.length === 1) return { fonte: lista[0].id };
  return { fonte: lista[0].id };
}

// ── Entendimento por IA (chave iatalk.jaade.entendimento_ia) ──
const CURTA_RE = /^\s*(?:\d{1,3}|sim|s|ok|cancelar|sair|parar)\s*[.!]?\s*$/i;
const PERGUNTA_ABERTURA = 'Como posso ajudar? (a pessoa pode pedir para abrir um chamado, já contando tudo ou não)';
function opcoesDaEtapa(salvo) {
  if (salvo.etapa === 'escolher_destino' && salvo.proprio) return [`${salvo.proprio.cliente} (empresa da própria pessoa)`, 'Outro cliente'];
  if (salvo.etapa === 'escolher_pessoa') return (salvo.opcoesPessoa || []).map(p => `${p.solicitante} (${p.cliente})`);
  if (salvo.etapa === 'escolher_cliente') return (salvo.opcoesCliente || []).map(d => d.cliente);
  if (salvo.etapa === 'sistema') return ['TOTVS Protheus', 'SoftExpert'];
  if (salvo.etapa === 'confirmar') return ['Confirmar abertura', 'Cancelar', 'Corrigir'];
  return [];
}
// Na conversa livre a pergunta não ensina comando nem formato: a pessoa responde do jeito dela.
const TEXTOS_LIVRES = [
  [/^Perfeito, (.+?)! Identifiquei que você é consultor\.\n\n/, 'Oi, $1! 😊 Vamos abrir o chamado.\n\n'],
  [/^Perfeito! Identifiquei que você é consultor\.\n\n/, 'Vamos abrir o chamado. 😊\n\n'],
  [PERGUNTA_CLIENTE, 'Para qual *cliente* é o chamado? Se quiser, já me diga também o usuário e o que está acontecendo.'],
  [/Responda com o \*número\*(?: desejado)?(?=[:,])/, 'Pode responder com o número ou com o nome'],
  [/É algum desses\? Responda com o \*número\*, ou digite/, 'É algum desses? Pode dizer o número ou o nome. Se não for, me diga'],
  [/\n\nOu digite parte do nome do usuário\./, ''],
  [/Digite (?=(?:outro|parte)\b)/g, 'Me diga '],
  [/, digite (?=um trecho)/g, ', me diga '],
  [/ ou `cancelar`\./g, '.'], [/, ou tente outro trecho dos nomes \(ex\.:.*?\)\./, '.'],
  [/\n1 - \*Confirmar abertura\*\n2 - \*Cancelar\*(?:\n3 - \*Corrigir\*)?/, '\nEstá tudo certo? Posso abrir o chamado?\n1 - *Sim, pode abrir*\n2 - *Cancelar*\n\nSe quiser mudar ou acrescentar algo, é só me dizer.'],
  [TEXTO_CORRIGIR, 'O que você quer mudar? Pode me dizer direto, do seu jeito.'],
  // 29/12: rápido e simples. Cliente e solicitante aparecem no resumo; a pergunta do sistema vem sozinha.
  [/^Cliente: \*[^\n]*\(Solicitante: [^\n]*\)\.\n(?=Em qual \*sistema\*)/, ''],
  ['Pode me contar com suas palavras o que está acontecendo para abrirmos o seu chamado? 😊\n_(Opcional: você pode enviar 1 arquivo como anexo antes de confirmar)_',
    'Pode me contar com suas palavras o que está acontecendo? Se quiser, pode mandar um arquivo junto. 😊'],
  ['Abertura emergencial cancelada.', 'Tudo bem, cancelei. Nenhum chamado foi aberto. Quando precisar, é só me chamar. 😊'],
  ['Solicitação emergencial registrada!', 'Pronto, chamado registrado! ✅'],
];
const textoLivre = (t) => TEXTOS_LIVRES.reduce((s, [de, para]) => s.replace(de, para), String(t || ''));

// Aplica no rascunho o que a pessoa disse e devolve como a conversa segue:
// { texto } = responde no lugar dela às etapas de sempre; { repetir } = refaz a pergunta em aberto.
function aplicarEntendimento(salvo, u, original = '') {
  const etapa = salvo.etapa;
  if (etapa === 'confirmar' && !u.trouxeDado && u.acao === 'confirmar') return u.certeza === 'alta' ? { texto: 'confirmar' } : { repetir: true };
  if (u.acao === 'cancelar' && !u.relato) return u.certeza === 'alta' ? { texto: 'cancelar' } : { repetir: true };
  if (u.acao === 'voltar') return { comando: 'voltar' };
  // Opção das perguntas que são o próprio dado.
  if (etapa === 'sistema' && u.opcao && !u.sistema) u.sistema = u.opcao === 1 ? 'TOTVS Protheus' : 'SoftExpert';
  if (etapa === 'confirmar' && u.opcao && !u.sistema && !u.relato && !u.cliente && !u.usuario) {
    return u.certeza !== 'alta' ? { repetir: true } : u.opcao === 1 ? { texto: 'confirmar' } : u.opcao === 2 ? { texto: 'cancelar' } : { comando: 'corrigir' };
  }

  let mudou = false;
  if (u.sistema && u.sistema !== salvo.dados.sistema) { salvo.dados.sistema = u.sistema; mudou = true; }
  if (u.modulo && u.modulo !== salvo.dados.modulo) {
    salvo.dados.modulo = u.modulo;
    salvo.dados.moduloSolicitado = u.modulo;
    mudou = true;
  }
  if (u.relato) {
    const novo = protegerTexto(u.relato);
    const atual = salvo.dados.relato;
    if (atual) salvo.relatosAnteriores = [...(salvo.relatosAnteriores || []), atual].slice(-5);
    salvo.dados.relato = atual && u.modoRelato !== 'substituir' ? `${atual}\n${novo}` : novo;
    mudou = true;
  }
  if (u.anexo === 'remover' && salvo.anexos?.length) { salvo.anexos = []; mudou = true; }

  // Cliente e usuário: sempre procurados no SoftExpert pela mesma busca do passo a passo.
  const limparPessoa = () => {
    Object.assign(salvo, { cliente: null, solicitante: null, opcoesPessoa: null, opcoesCliente: null, clienteEscolhido: null, voltarPara: null, etapa: 'identificar_pessoa', destinoPerguntado: true });
  };
  const naLista = /^escolher_/.test(etapa || '');
  // "É o Marcos, da Caieira" respondendo "para quem?": o nome vale mais que a opção "outro cliente".
  if (etapa === 'escolher_destino' && u.destino === 'proprio' && !u.usuario) return { texto: '1', mudou };
  if (etapa === 'escolher_cliente' && u.opcao && u.usuario) u.cliente = salvo.opcoesCliente[u.opcao - 1].cliente;
  else if (naLista && u.opcao && !(etapa === 'escolher_destino' && u.opcao === 2 && (u.cliente || u.usuario))) return { texto: String(u.opcao), mudou };
  if (u.cliente || u.usuario) {
    const clienteAtual = salvo.cliente || salvo.clienteEscolhido?.cliente || null;
    const deptAtual = salvo.clienteEscolhido?.cddepartment || salvo.solicitante?.cddepartment || null;
    const docAtual = salvo.clienteEscolhido?.documento || null;
    if (!u.cliente && salvo.clienteEscolhido && !salvo.solicitante) {
      salvo.opcoesPessoa = null;
      salvo.etapa = 'escolher_usuario';
      return { texto: u.usuario, mudou };
    }
    const cliente = u.cliente || clienteAtual;
    // Só o nome da pessoa, sem cliente: guardado para usar assim que o cliente for conhecido.
    limparPessoa();
    if (!u.cliente && clienteAtual && deptAtual) {
      salvo.clienteEscolhido = { cliente: clienteAtual, cddepartment: deptAtual, ...(docAtual ? { documento: docAtual } : {}) };
    }
    return { texto: cliente && u.usuario ? `${cliente} | ${u.usuario}` : cliente || u.usuario, mudou, soUsuario: !cliente };
  }
  if (u.destino && salvo.proprio && !salvo.solicitante && etapa === 'escolher_destino') {
    // "Outro" com um nome no lugar ("Caieira"): o nome segue para a busca, como na pergunta do cliente.
    const soOutro = !original || /^\s*2\s*$|\boutr[oa]s?\b/i.test(original);
    return { texto: u.destino === 'proprio' ? '1' : soOutro ? '2' : require('./jaade-voz').nomeFalado(original), mudou };
  }
  // "Para quem é" só vale antes de a Jaade perguntar o cliente; depois disso, nome digitado é cliente.
  if (u.destino && etapa === 'identificar_pessoa' && !salvo.destinoPerguntado) { salvo.destinoFalado = u.destino; mudou = true; }
  const refazer = u.corrigir.filter(c => c !== 'anexo' || salvo.anexos?.length);
  if (refazer.length) return { comando: refazer[0], mudou };
  if (u.acao === 'corrigir' && etapa === 'confirmar') return { comando: 'corrigir', mudou };
  if (mudou && salvo.solicitante) { if (etapa === 'confirmar') salvo.etapa = 'revisar'; return { seguir: true, mudou }; }
  // 29/12 (produção, J2A): na pergunta do cliente ou do usuário, o que a pessoa digitou é sempre pesquisado
  // no SoftExpert, mesmo que a IA não tenha separado o nome. Nunca repetir a pergunta sem procurar.
  // J2A Consultoria.
  const etapaDeNome = /^(?:identificar_pessoa|escolher_)/.test(etapa || '');
  const etapaDeTexto = etapa === 'sistema' || etapa === 'relato';
  // Repetiu "quero abrir um chamado" no meio: nunca vira nome de cliente nem relato.
  if ((etapaDeNome || etapaDeTexto) && u.acao === 'abrir' && !u.trouxeDado) return { repetir: true, andamento: true };
  // Pergunta do sistema ou do relato: o que a IA não aproveitou segue pelas regras (o relato é o problema,
  // mesmo em forma de pergunta; o sistema é lido pelo nome). Nunca repetir a pergunta sem ler o texto.
  if (etapaDeTexto && original && !mudou && u.acao !== 'consultar') return { texto: original };
  if (etapaDeNome && original && !mudou && !['duvida', 'consultar'].includes(u.acao) && !/\?\s*$/.test(original)) {
    // "o cliente é a J2A", "J2A" soletrado no áudio: mesma limpeza do nome falado.
    return { texto: require('./jaade-voz').nomeFalado(original) };
  }
  // Contou o problema antes de dizer o cliente: o relato fica guardado e a pergunta segue com aviso.
  if (mudou && !salvo.solicitante && /^(?:identificar_pessoa|escolher_)/.test(etapa || '')) return { repetir: true, mudou, anotado: true };
  // Respondeu, mas a IA não separou o dado: a etapa trata o texto como sempre.
  if (u.acao === 'responder' && !u.trouxeDado && ['relato', 'sistema', 'identificar_pessoa', 'escolher_usuario'].includes(etapa)) return { texto: original };
  return { repetir: true, mudou };
}

async function responderConsultor(empresa, consultor, evento, texto, envioFn) {
  if (!texto) return true;
  const tel = String(consultor?.telefone || '').replace(/^\+/, '').replace(/\D/g, '');
  const enviar = envioFn || (async () => {
    const envio = require('./iatalk-envio-service');
    const r = await envio.enviarParaPessoas(empresa, [{ nome: consultor.nome, telefone: tel }], texto, {
      chaveBase: `consultor-resp-${evento}`,
      origem: 'iaservice-jaade-consultor',
    });
    if (r?.enviados === 0) console.warn(`[Jaade Consultor] aviso não enviado (empresa ${empresa}):`, r?.falhas);
  });
  await enviar(empresa, { ...consultor, telefone: tel }, evento, texto);
  return true;
}

async function tratarEvento(ctx, { envioFn = null } = {}) {
  const { empresa, aplicacao, canal, evento, consultor } = ctx;
  let { mensagem } = ctx;
  const valoresParam = parametros.valores(empresa) || {};
  if (valoresParam['iatalk.jaade.abertura_consultor'] !== true) return true;
  const v2 = valoresParam['iatalk.jaade.maquina_v2'] === true;
  const relatoOk = t => (v2 ? relatoValidoV2(t) : Boolean(t && t.length >= 5));
  // Fase 4 (áudio): voz com transcrição 'ok' do IA Talk entra como texto digitado; sem ela, pede para
  // repetir ou digitar sem mexer no rascunho. Voz nunca vira anexo.
  const ehVoz = mensagem?.tipo === 'audio' || mensagem?.midia?.voz === true || /^audio\//i.test(String(mensagem?.midia?.mime || ''));
  if (ehVoz) {
    const t = mensagem?.transcricao;
    if (t?.status !== 'ok' || !String(t.texto || '').trim()) {
      return responderConsultor(empresa, consultor, evento, 'Não consegui entender o áudio 🙏 Pode repetir ou digitar, por favor?', envioFn);
    }
    mensagem = { ...mensagem, tipo: 'texto', texto: require('./jaade-voz').textoFalado(t.texto), midia: null };
  }
  let textoBruto = String(mensagem?.texto || '').trim();
  // Frase natural ("abre um chamado pra mim"): mesmo efeito do comando sem complemento.
  let cmdMatch = textoBruto.match(CMD_RE) || (parecePedidoDeChamado(textoBruto) ? [textoBruto] : null);
  const ehComandoExplicito = Boolean(cmdMatch && /^\s*\/(chamado|itsm)(?:\s|$)/i.test(textoBruto));
  const fRes = fonteUnicaOuPadrao(empresa);
  if (fRes.erro) return responderConsultor(empresa, consultor, evento, fRes.erro, envioFn);

  const fonte = fRes.fonte;
  const db = getDB();
  const esc = escopo(empresa, fonte, aplicacao, canal, consultor.id);

  // Deduplicação por evento
  const jaProcessado = db.prepare('SELECT conteudo FROM jaade_solicitacoes WHERE empresa=? AND fonte=? AND escopo=? AND evento=?')
    .get(empresa, fonte, esc, evento);
  if (jaProcessado) {
    const resp = ler(jaProcessado).resposta;
    if (resp) await responderConsultor(empresa, consultor, evento, resp, envioFn);
    return true;
  }

  let r = db.prepare("SELECT * FROM jaade_solicitacoes WHERE empresa=? AND fonte=? AND escopo=? AND estado='rascunho'")
    .get(empresa, fonte, esc);
  const agora = Date.now();

  if (r && (ler(r).expiraEmMs <= agora || ehComandoExplicito)) {
    const antigo = ler(r);
    db.prepare("UPDATE jaade_solicitacoes SET estado='cancelada', conteudo=?, atualizado=? WHERE id=? AND estado='rascunho'")
      .run(encryptSecret(JSON.stringify({ ...antigo, expirado: ler(r).expiraEmMs <= agora })), agora, r.id);
    r = null;
  }

  const consultaSvc = require('./jaade-consulta');
  const consultaOn = consultaSvc.ligada(empresa);
  if (consultaOn && !ehComandoExplicito && !mensagem?.midia && consultaSvc.pedeConsulta(textoBruto)) {
    let respConsulta = await consultaSvc.responderAssincrono({
      empresa, fonte, ctx: mensagem, solicitante: null, perfil: 'consultor', texto: textoBruto, emAbertura: Boolean(r)
    });
    if (r) {
      const salvo = ler(r);
      const perguntaAtual = salvo.pergunta || salvo.resposta || '';
      if (perguntaAtual) respConsulta += '\n\n' + perguntaAtual;
    }
    return responderConsultor(empresa, consultor, evento, respConsulta, envioFn);
  }

  // Entendimento livre: a IA lê a mensagem com a pergunta em aberto. Número solto, "sim" e o comando
  // com barra são diretos; com a chave desligada ou a IA fora do ar (null), valem as regras de sempre.
  const ia = require('./jaade-entendimento-ia');
  const livre = ia.ligado(empresa);
  const textoDito = textoBruto;
  let entendido = null;
  let naoLida = false;
  // Na conversa livre o arquivo pode chegar a qualquer momento, com ou sem texto: fica guardado no chamado
  // e a conversa segue de onde estava (o texto junto é interpretado como qualquer outra mensagem).
  let arquivo = null;
  if (livre && !ehVoz && mensagem?.midia?.id && require('./jaade-talk-consumidor').classificarMidia({ midia: mensagem.midia, tipo: mensagem.tipo }) !== 'indisponivel') {
    arquivo = { id: mensagem.midia.id, nome: mensagem.midia.nome || 'anexo', mime: mensagem.midia.mime || null };
    mensagem = { ...mensagem, tipo: 'texto', midia: null };
  }
  if (livre && textoBruto && !mensagem?.midia && !ehComandoExplicito && !CURTA_RE.test(textoBruto)) {
    const s = r ? ler(r) : null;
    entendido = await ia.entender({
      empresa, etapa: s?.etapa || 'inicio', pergunta: s ? (s.pergunta || s.resposta || '') : PERGUNTA_ABERTURA,
      opcoes: s ? opcoesDaEtapa(s) : [], mensagem: ehVoz ? String(ctx.mensagem.transcricao.texto) : textoBruto, porAudio: ehVoz,
      dados: s ? { cliente: s.cliente || s.clienteEscolhido?.cliente || null, usuario: s.solicitante?.nome || null, sistema: s.dados.sistema || null, relato: s.dados.relato || null, anexo: s.anexos?.[0]?.nome || null } : {},
      naoLidas: s?.naoLidas || [],
      conversa: (s?.historico || []).map(h => ({ pessoa: h.texto, jaade: String(h.resposta || '').slice(0, 300) })),
    });
    naoLida = !entendido;
    if (!r && entendido) cmdMatch = cmdMatch || (entendido.acao === 'abrir' || entendido.relato || entendido.cliente ? [textoBruto] : null);
    if (r && entendido?.acao === 'cancelar' && entendido.certeza === 'alta' && !entendido.relato) textoBruto = 'cancelar';
  }

  // Consulta de chamado (por número ou lista em aberto) identificada pela IA livre:
  const pedidoConsultaConsultor = consultaOn && !ehComandoExplicito && !arquivo &&
    (entendido?.acao === 'consultar' && !entendido.relato);
  if (pedidoConsultaConsultor) {
    let respConsulta = await consultaSvc.responderAssincrono({
      empresa, fonte, ctx: mensagem, solicitante: null, perfil: 'consultor', texto: textoBruto, emAbertura: Boolean(r)
    });
    if (r) {
      const salvo = ler(r);
      const perguntaAtual = salvo.pergunta || salvo.resposta || '';
      if (perguntaAtual) respConsulta += '\n\n' + perguntaAtual;
    }
    return responderConsultor(empresa, consultor, evento, respConsulta, envioFn);
  }

  // Sem abertura em andamento: conversa solta ou um complemento logo depois de registrar o chamado.
  if (!r && entendido) {
    const recente = db.prepare("SELECT id, estado FROM jaade_solicitacoes WHERE empresa=? AND fonte=? AND escopo=? AND estado='confirmada' AND atualizado>? ORDER BY id DESC LIMIT 1")
      .get(empresa, fonte, esc, agora - TTL_MS);
    if (recente && entendido.acao !== 'abrir' && !parecePedidoDeChamado(textoBruto)) {
      return responderConsultor(empresa, consultor, evento, (entendido.acao === 'conversa' && entendido.comentario ? entendido.comentario + '\n\n' : '') +
        `O chamado *${protocolo(recente)}* já foi registrado. Para acrescentar algo nele, responda pelo próprio chamado. Se for outro problema, é só dizer que quer abrir um novo. 😊`, envioFn);
    }
    if (!cmdMatch) {
      return responderConsultor(empresa, consultor, evento, (entendido.comentario ? entendido.comentario + '\n\n' : '') +
        'Se quiser abrir um chamado, é só me contar para quem é e o que está acontecendo. 😊', envioFn);
    }
  }

  if (!r && !cmdMatch) {
    return responderConsultor(empresa, consultor, evento,
      'Nenhuma abertura emergencial em andamento. Para iniciar uma, envie `/itsm` ou `/chamado`.', envioFn);
  }

  // Voz: a resposta é entendida conforme a pergunta em aberto (confirmação, destino ou nome).
  if (r && ehVoz && !entendido) {
    const atual = ler(r).etapa;
    if (atual === 'confirmar' && confirmaAbertura(textoBruto)) textoBruto = 'confirmar';
    else if (/^(?:identificar_pessoa|escolher_)/.test(atual || '') && !/^\d+$/.test(textoBruto) && pedidoDeChamado(textoBruto) !== 'puro') {
      textoBruto = require('./jaade-voz').nomeFalado(textoBruto);
    }
  }

  if (r && CANCELAR_RE.test(textoBruto)) {
    const antigo = ler(r);
    const resp = livre ? textoLivre('Abertura emergencial cancelada.') : 'Abertura emergencial cancelada.';
    antigo.historico = [...(antigo.historico || []), { em: agora, texto: protegerTexto(textoBruto), resposta: resp, versao: r.versao }];
    antigo.resposta = resp;
    db.prepare("UPDATE jaade_solicitacoes SET evento=?, estado='cancelada', atualizado=?, conteudo=? WHERE id=? AND estado='rascunho'")
      .run(evento, agora, encryptSecret(JSON.stringify(antigo)), r.id);
    const respondido = await responderConsultor(empresa, consultor, evento, resp, envioFn);
    liberarConsultor(empresa, canal, consultor);
    return respondido;
  }

  // Repetiu o pedido com a abertura em andamento: repete a pergunta atual (antes a frase era pesquisada
  // como nome de cliente). "Jade" sozinha pode ser nome de pessoa e segue normal.
  if (r && !entendido && !ehComandoExplicito && !mensagem?.midia && pedidoDeChamado(textoBruto) === 'puro' && /ch(?:a)?ma?d|ticket/i.test(textoBruto) && ler(r).resposta) {
    return responderConsultor(empresa, consultor, evento, ler(r).resposta, envioFn);
  }

  // Mesma conferência do fluxo do cliente: arquivo que o IA Talk não conseguiu guardar nunca
  // vira "Anexo adicionado" (teste real 27/12: o chamado abriu sem o error.log). O rascunho não muda.
  const { classificarMidia, textoMidiaRecusada } = require('./jaade-talk-consumidor');
  const situacaoMidia = classificarMidia({ midia: mensagem?.midia, tipo: mensagem?.tipo });
  if (situacaoMidia === 'indisponivel') {
    return responderConsultor(empresa, consultor, evento, textoMidiaRecusada(situacaoMidia, false, !!textoBruto), envioFn);
  }

  let salvo = r ? ler(r) : {
    origem: 'consultor_whatsapp',
    consultor: { id: String(consultor.id), nome: String(consultor.nome || ''), telefone: String(consultor.telefone || '') },
    cliente: null,
    solicitante: null,
    conversa: 'consultor:' + consultor.id,
    canal,
    rota: { tipo: 'consultor', aplicacao, consultor: { id: String(consultor.id), nome: String(consultor.nome || ''), telefone: String(consultor.telefone || '') } },
    dados: { sistema: '', ambiente: '', relato: '', urgencia: '', chamadoRelacionado: '' },
    anexos: [],
    etapa: 'identificar_pessoa',
    opcoesPessoa: null,
    historico: [],
    previa: false,
    expiraEmMs: agora + TTL_MS,
  };

  const ehNovoComando = Boolean((!r && cmdMatch) || ehComandoExplicito);
  // A IA não respondeu e o pedido inicial trazia mais que o pedido: o que a pessoa disse fica guardado e
  // entra na próxima leitura (nada do que ela contou se perde).
  if (naoLida && ehNovoComando && pedidoDeChamado(textoBruto) !== 'puro') salvo.naoLidas = [protegerTexto(textoBruto)];
  else if (entendido) delete salvo.naoLidas;
  let entrada = ehNovoComando ? String(cmdMatch[2] || '').trim() : textoBruto;
  let resposta = '';
  let novoEstado = 'rascunho';
  let prefixo = '';

  // Fase 2 (chave ligada): voltar, corrigir, mudar cliente/sistema, alterar relato, trocar anexo.
  let comentario = '';
  let conduzido = null;
  if (entendido && textoBruto !== 'cancelar') {
    comentario = entendido.comentario;
    if (ehNovoComando) {
      // Pedido inicial que já conta tudo ("chamado para a Caieira, usuário Elson, a nota não transmite").
      const c = aplicarEntendimento(salvo, { ...entendido, acao: 'abrir', opcao: null, corrigir: [] });
      entrada = c.texto || '';
      conduzido = c;
    } else {
      conduzido = aplicarEntendimento(salvo, entendido, textoBruto);
      entrada = conduzido.texto || '';
      if (conduzido.repetir) resposta = salvo.etapa === 'confirmar' ? resumoPrevia(salvo, v2) : salvo.pergunta || salvo.resposta || '';
      if (conduzido.repetir && conduzido.anotado && resposta) resposta = 'Anotei o que você me contou. 😊\n\n' + resposta;
      if (conduzido.repetir && conduzido.andamento && resposta) resposta = 'Seu chamado já está em andamento. 😊\n\n' + resposta;
    }
    // Só pediu para abrir: a saudação da pergunta já responde.
    if (ehNovoComando && !entendido.trouxeDado) comentario = '';
  }
  if (arquivo) {
    const tinha = salvo.anexos?.length > 0;
    salvo.anexos = [arquivo];
    prefixo = `${tinha ? 'Troquei o arquivo por' : 'Recebi o arquivo'}: *${arquivo.nome}*. Ele vai junto no chamado. 😊\n\n`;
    if (!ehNovoComando && !textoBruto) resposta = salvo.etapa === 'confirmar' ? resumoPrevia(salvo, v2) : salvo.pergunta || salvo.resposta || '';
  }
  const comandoV2 = conduzido ? (conduzido.comando || null)
    : v2 && r && !ehNovoComando ? comandoConsultorV2(textoBruto, salvo.etapa) : null;
  if (comandoV2) {
    entrada = '';
    let alvo = comandoV2;
    if (alvo === 'voltar') {
      alvo = salvo.etapa === 'confirmar' ? 'relato'
        : salvo.etapa === 'relato' ? 'sistema'
          : ['sistema', 'escolher_cliente', 'escolher_usuario', 'escolher_pessoa'].includes(salvo.etapa) ? 'cliente' : 'inicio';
    }
    if (alvo === 'corrigir') {
      resposta = salvo.etapa === 'confirmar' ? TEXTO_CORRIGIR
        : 'Ainda não há resumo para corrigir. Continue respondendo a pergunta anterior ou digite *cancelar*.';
    } else if (alvo === 'inicio') {
      salvo.etapa = 'identificar_pessoa';
      salvo.opcoesPessoa = null;
      salvo.opcoesCliente = null;
      salvo.clienteEscolhido = null;
      salvo.voltarPara = null;
      resposta = 'Você já está no início. ' + PERGUNTA_CLIENTE + '\nPara desistir, digite *cancelar*.';
    } else if (alvo === 'cliente') {
      salvo.cliente = null;
      salvo.solicitante = null;
      salvo.opcoesPessoa = null;
      salvo.opcoesCliente = null;
      salvo.clienteEscolhido = null;
      salvo.voltarPara = null;
      salvo.etapa = 'identificar_pessoa';
      resposta = 'Certo. ' + PERGUNTA_CLIENTE;
    } else if (alvo === 'sistema') {
      salvo.dados.sistema = '';
      salvo.dados.modulo = '';
      salvo.dados.servico = '';
      salvo.dados.servicoOid = '';
      if (salvo.solicitante) salvo.etapa = 'sistema';
    } else if (alvo === 'modulo') {
      if (salvo.solicitante) {
        salvo.etapa = 'modulo';
        resposta = 'Qual *módulo* deseja usar neste chamado? Pode digitar ou falar o nome.';
      }
    } else if (alvo === 'relato') {
      if (salvo.dados.relato) {
        salvo.relatosAnteriores = [...(salvo.relatosAnteriores || []), salvo.dados.relato].slice(-5);
      }
      salvo.dados.relato = '';
      if (salvo.solicitante && salvo.dados.sistema) {
        salvo.etapa = 'relato';
        resposta = 'Certo. Envie o *novo relato* do problema/solicitação (ele substitui o anterior):';
      }
    } else if (alvo === 'anexo') {
      salvo.anexos = [];
      prefixo = 'Anexo removido. Se quiser, envie outro arquivo agora.\n\n';
      if (salvo.etapa === 'confirmar' && salvo.solicitante) {
        resposta = prefixo + resumoPrevia(salvo, true);
        prefixo = '';
      }
    }
  }

  // Comando numa linha só (/itsm Cliente | Usuário | Sistema | Ambiente | Relato): guarda sistema, ambiente
  // e relato; cliente e usuário seguem para a mesma busca do passo a passo (com as mesmas alternativas).
  if (ehNovoComando && entrada) {
    const sep = separarClienteUsuario(entrada);
    if (sep && sep.partes.length >= 3) {
      const partes = sep.partes;
      if (partes[2]) salvo.dados.sistema = parseSistema(partes[2]) || '';
      if (partes[3]) salvo.dados.ambiente = parseAmbiente(partes[3]) || '';
      if (partes[4]) salvo.dados.relato = protegerTexto(partes.slice(4).join(' | ').trim());
      entrada = partes[0] + ' | ' + partes[1];
    }
  }

  // 24/12 (teste real): busca guiada no SoftExpert — cliente (lista numerada) → usuário (lista numerada).
  // Sem acento e por palavra; usuário fora do cliente informado é procurado nos outros clientes e oferecido.
  const pessoaDe = p => ({ cduser: p.cduser, iduser: p.iduser, solicitante: p.solicitante, cddepartment: p.cddepartment, cliente: p.cliente, telefone: p.telefone || null });
  const classificarResumo = async (moduloInformado = '') => {
    const prev = await require('./jaade-whatsapp-se').classificarPrevia({
      empresa, fonte, sistema: salvo.dados.sistema, relato: salvo.dados.relato, moduloInformado
    }).catch(() => null);
    if (prev) {
      if (prev.modulo) salvo.dados.modulo = prev.modulo;
      if (prev.servico) salvo.dados.servico = prev.servico;
      if (prev.servicoOid) salvo.dados.servicoOid = prev.servicoOid;
    }
    return prev;
  };
  const escolherPessoa = (p) => {
    // Se o consultor já escolheu o cliente (ex.: CAIEIRA) e depois escolheu a si mesmo como solicitante,
    // preserva o cliente escolhido no chamado. Se escolheu usuário de outro cliente, assume o cliente dele.
    const propId = salvo.proprio?.solicitante?.id;
    const ehProprioConsultor = (propId && String(p.cduser) === String(propId)) ||
      (consultor?.nome && normalizar(p.solicitante) === normalizar(consultor.nome));
    salvo.cliente = (ehProprioConsultor && salvo.clienteEscolhido?.cliente) ? salvo.clienteEscolhido.cliente : p.cliente;
    salvo.solicitante = { id: p.cduser, iduser: p.iduser, nome: p.solicitante, cddepartment: p.cddepartment, telefone: p.telefone || null, situacaoValidacao: 'validada' };
    salvo.opcoesPessoa = null;
    salvo.opcoesCliente = null;
    if (!(ehProprioConsultor && salvo.clienteEscolhido && String(salvo.clienteEscolhido.cddepartment) !== String(p.cddepartment))) {
      salvo.clienteEscolhido = null;
    }
    salvo.voltarPara = null;
    entrada = '';
    return '';
  };
  const listaPessoas = (achados, cabecalho, { voltarPara = null, comCliente = true, rodape = '' } = {}) => {
    salvo.etapa = 'escolher_pessoa';
    salvo.opcoesPessoa = achados.slice(0, 10).map(pessoaDe);
    salvo.voltarPara = voltarPara;
    return cabecalho + '\n' +
      salvo.opcoesPessoa.map((p, i) => `${i + 1} - ${p.solicitante}${comCliente ? ` (${p.cliente})` : ''}`).join('\n') +
      (achados.length > 10 ? '\n\nHá mais resultados: se não estiver na lista, digite um trecho maior do nome.' : '') +
      (rodape ? '\n\n' + rodape : '');
  };
  const perguntaSolicitante = (cliente) => `Quem é o *solicitante* na *${cliente}*? Pode me dizer o nome ou mandar um áudio. 😊`;
  const clienteEscolhido = async (d) => {
    salvo.opcoesCliente = null;
    salvo.clienteEscolhido = { cddepartment: d.cddepartment, cliente: d.cliente };
    salvo.etapa = 'escolher_usuario';
    const todos = await clientes.buscarUsuariosDoDepartamento(empresa, fonte, d.cddepartment, '', { aberturaRadar: true });
    if (todos.length === 1) return escolherPessoa(todos[0]);
    if (!todos.length) {
      salvo.clienteEscolhido = null;
      salvo.etapa = 'identificar_pessoa';
      return `O cliente *${d.cliente}* não tem usuário ativo no SoftExpert. Digite outro cliente ou \`cancelar\`.`;
    }
    // 29/12 (usuário): na conversa livre o solicitante é dito ou falado, sem lista; a lista só aparece
    // quando o nome dito servir para mais de um usuário (buscarUsuarioNoCliente). J2A Consultoria.
    if (livre) return perguntaSolicitante(d.cliente);
    if (todos.length <= 10) {
      return listaPessoas(todos, `Cliente: *${d.cliente}*.\nQuem é o *solicitante*? Responda com o *número*:`,
        { voltarPara: 'escolher_usuario', comCliente: false, rodape: 'Ou digite parte do nome do usuário.' });
    }
    return `Cliente: *${d.cliente}*.\nQual o *usuário* (solicitante)? Digite parte do nome:`;
  };
  const buscarCliente = async (t, { silencioso = false } = {}) => {
    const deps = await clientes.buscarDepartamentos(empresa, fonte, t);
    if (!deps.length) {
      if (silencioso) return null;
      // Conversa livre: cliente e usuário ditos juntos, sem separação ("plantivo julia", "julia da plantivo").
      const juntas = livre ? t.split(/\s+/).filter(p => !/^(?:d[aeo]s?|e|na|no)$/i.test(p)) : [];
      for (let i = 1; i < juntas.length && juntas.length <= 5; i++) {
        const [a, b] = [juntas.slice(0, i).join(' '), juntas.slice(i).join(' ')];
        for (const [cli, usu] of [[a, b], [b, a]]) {
          if (!clientes.palavrasBusca(cli).length || !clientes.palavrasBusca(usu).length) continue;
          const achados = await clientes.buscarPorClienteEUsuario(empresa, fonte, cli, usu, { aberturaRadar: true });
          if (achados.length === 1) return escolherPessoa(achados[0]);
          if (achados.length) return listaPessoas(achados, 'Encontrei mais de um cadastro. Responda com o *número* desejado:');
        }
      }
      const pessoas = await clientes.buscarUsuarioEmTodos(empresa, fonte, t, { aberturaRadar: true }).catch(() => []);
      // 29/12 (usuário): uma pessoa só com esse nome segue direto (cliente e solicitante aparecem no resumo);
      // lista só quando houver mais de uma. J2A Consultoria.
      if (livre && pessoas.length === 1) {
        const parecidos = await clientes.buscarUsuarioEmTodos(empresa, fonte, t, { aberturaRadar: true, comParecidos: true }).catch(() => pessoas);
        if (parecidos.length <= 1) return escolherPessoa(pessoas[0]);
        pessoas.splice(0, pessoas.length, ...parecidos);
      }
      if (pessoas.length) {
        return listaPessoas(pessoas, `Não encontrei cliente com *"${t}"*, mas encontrei estes usuários. Responda com o *número*:`,
          { rodape: 'Se não for nenhum deles, digite parte do nome do *cliente*.' });
      }
      return `Não encontrei cliente ativo com *"${t}"* no SoftExpert. Digite outro trecho do nome do *cliente* ou \`cancelar\`.`;
    }
    if (deps.length === 1) return clienteEscolhido(deps[0]);
    salvo.etapa = 'escolher_cliente';
    salvo.opcoesCliente = deps.slice(0, 10).map(d => ({ cddepartment: d.cddepartment, cliente: d.cliente, documento: d.documento }));
    return 'Encontrei mais de um cliente. Responda com o *número* desejado:\n' +
      salvo.opcoesCliente.map((d, i) => `${i + 1} - ${d.cliente}`).join('\n') +
      (deps.length > 10 ? '\n\nHá mais clientes com esse nome: se não estiver na lista, digite um trecho maior.' : '');
  };
  const identificar = async (t) => {
    const sep = separarClienteUsuario(t);
    if (!sep) return buscarCliente(t);
    if (sep.partes.length < 2) return buscarCliente(sep.partes[0] || t);
    const [cli, usu] = sep.partes;
    if (!clientes.palavrasBusca(cli).length || !clientes.palavrasBusca(usu).length) {
      return `Informe pelo menos dois caracteres do cliente e do usuário (ex.: ${EXEMPLO_ATALHO}).`;
    }
    const achados = await clientes.buscarPorClienteEUsuario(empresa, fonte, cli, usu, { aberturaRadar: true });
    if (achados.length === 1) return escolherPessoa(achados[0]);
    if (achados.length > 1) return listaPessoas(achados, 'Encontrei mais de um cadastro. Responda com o *número* desejado:');
    if (sep.sep === '/') {
      const comoCliente = await buscarCliente(t, { silencioso: true });
      if (comoCliente !== null) return comoCliente;
    }
    const outros = await clientes.buscarUsuarioEmTodos(empresa, fonte, usu, { aberturaRadar: true }).catch(() => []);
    if (outros.length) {
      return listaPessoas(outros, `Não encontrei *"${usu}"* em *"${cli}"*. Encontrei estes cadastros com esse nome:`,
        { rodape: 'É algum desses? Responda com o *número*, ou digite parte do nome do *cliente* para procurar de novo.' });
    }
    return `Não encontrei *"${usu}"* ativo em *"${cli}"* nem em outro cliente do SoftExpert.\n` +
      `Digite parte do nome do *cliente* para ver a lista, ou tente outro trecho dos nomes (ex.: ${EXEMPLO_ATALHO}).`;
  };
  const buscarUsuarioNoCliente = async (t) => {
    const ce = salvo.clienteEscolhido;
    const achados = await clientes.buscarUsuariosDoDepartamento(empresa, fonte, ce.cddepartment, t, { aberturaRadar: true });
    if (achados.length === 1) return escolherPessoa(achados[0]);
    if (achados.length > 1) {
      return listaPessoas(achados, `Encontrei mais de um usuário em *${ce.cliente}*. Responda com o *número* desejado:`,
        { voltarPara: 'escolher_usuario', comCliente: false });
    }
    const outros = await clientes.buscarUsuarioEmTodos(empresa, fonte, t, { aberturaRadar: true }).catch(() => []);
    if (outros.length) {
      return listaPessoas(outros, `Não encontrei *"${t}"* em *${ce.cliente}*. Encontrei em outros clientes:`,
        { voltarPara: 'escolher_usuario', rodape: `É algum desses? Responda com o *número*, ou digite outro nome para procurar em *${ce.cliente}*.` });
    }
    return `Não encontrei usuário ativo com *"${t}"* em *${ce.cliente}* nem em outro cliente. Digite outro trecho do nome ou \`cancelar\`.`;
  };
  // Erros de validação/conexão da busca viram resposta (nunca derrubam a conversa).
  const seguro = async (fn) => {
    try { return await fn(); } catch (e) { if (e?.radar) return e.message + ' Para desistir, digite `cancelar`.'; throw e; }
  };
  const numeroDaLista = (t, total) => {
    if (!/^\s*\d{1,3}\s*$/.test(t)) return 0;
    const n = Number(t);
    return n >= 1 && n <= total ? n : -1;
  };

  if (!resposta) {
    if (salvo.etapa === 'escolher_destino' && salvo.proprio) {
      // 24/12: consultor escolhe abrir para o próprio cadastro (1) ou para outro cliente (2).
      const n = normalizar(entrada);
      if (n === '1' || (salvo.proprio.cliente && n.length >= 3 && (normalizar(salvo.proprio.cliente) + ' ').startsWith(n + ' '))) {
        salvo.cliente = salvo.proprio.cliente;
        salvo.solicitante = { ...salvo.proprio.solicitante };
        salvo.etapa = 'sistema';
        entrada = '';
      } else if (n === '2' || /^(?:para |pra |e )*(?:um )?outr[oa](?: cliente| empresa)?$/.test(n) || /\boutr[oa]s?\b/.test(n)) {
        salvo.etapa = 'identificar_pessoa';
        resposta = 'Certo. ' + PERGUNTA_CLIENTE;
      } else if (n.length >= 2 && /[a-z]/.test(n) && !/^(?:sim|s|nao|n|ok|oi|ola)$/.test(n)) {
        // 29/12: nome de cliente digitado no lugar de 1/2 é pesquisado (J2A Consultoria). Sem cliente com
        // esse nome ("talvez") ou SoftExpert fora do ar: volta a explicação do 1/2, nunca trava.
        const achou = await buscarCliente(entrada, { silencioso: true }).catch(() => null);
        resposta = achou !== null ? achou
          : `Não encontrei cliente com *"${entrada}"*. Responda *1* para abrir para *${salvo.proprio.cliente}* (seu cadastro) ou *2* para outro cliente. Para desistir, digite \`cancelar\`.`;
      } else {
        resposta = `Responda *1* para abrir para *${salvo.proprio.cliente}* (seu cadastro) ou *2* para outro cliente. Para desistir, digite \`cancelar\`.`;
      }
    } else if (salvo.etapa === 'escolher_pessoa' && Array.isArray(salvo.opcoesPessoa)) {
      const n = numeroDaLista(entrada, salvo.opcoesPessoa.length);
      if (n > 0) escolherPessoa(salvo.opcoesPessoa[n - 1]);
      else if (n === 0 && entrada.length >= 2) {
        // Texto em vez de número: nova busca (no cliente escolhido, se veio de lá).
        const volta = salvo.voltarPara;
        salvo.opcoesPessoa = null;
        salvo.voltarPara = null;
        if (volta === 'escolher_usuario' && salvo.clienteEscolhido) {
          salvo.etapa = 'escolher_usuario';
          resposta = await seguro(() => buscarUsuarioNoCliente(entrada));
        } else {
          salvo.etapa = 'identificar_pessoa';
          resposta = await seguro(() => identificar(entrada));
        }
      } else {
        resposta = 'Opção inválida. Responda com o número da lista, digite outro nome para procurar ou `cancelar`.';
      }
    } else if (salvo.etapa === 'escolher_cliente' && Array.isArray(salvo.opcoesCliente)) {
      const n = numeroDaLista(entrada, salvo.opcoesCliente.length);
      if (n > 0) resposta = await seguro(() => clienteEscolhido(salvo.opcoesCliente[n - 1]));
      else if (n === 0 && entrada.length >= 2) {
        salvo.opcoesCliente = null;
        salvo.etapa = 'identificar_pessoa';
        resposta = await seguro(() => identificar(entrada));
      } else {
        resposta = 'Opção inválida. Responda com o número da lista, digite outro nome de cliente ou `cancelar`.';
      }
    } else if (salvo.etapa === 'escolher_usuario' && salvo.clienteEscolhido) {
      resposta = entrada
        ? await seguro(() => buscarUsuarioNoCliente(entrada))
        : livre ? perguntaSolicitante(salvo.clienteEscolhido.cliente)
          : `Cliente: *${salvo.clienteEscolhido.cliente}*.\nQual o *usuário* (solicitante)? Digite parte do nome:`;
    } else if (!salvo.solicitante && salvo.etapa === 'identificar_pessoa') {
      if (!entrada) {
        const primeiroNome = String(consultor?.nome || '').trim().split(/\s+/)[0];
        const saud = primeiroNome ? `Perfeito, ${primeiroNome}! ` : 'Perfeito! ';
        // 24/12: com o cadastro do consultor no SoftExpert, pergunta antes para quem é o chamado.
        const proprio = salvo.destinoPerguntado ? null : await cadastroDoConsultor(empresa, fonte, consultor?.telefone);
        salvo.destinoPerguntado = true;
        if (proprio && salvo.destinoFalado === 'proprio') {
          salvo.proprio = proprio;
          salvo.cliente = proprio.cliente;
          salvo.solicitante = { ...proprio.solicitante };
        } else if (proprio && salvo.destinoFalado === 'outro') {
          salvo.proprio = proprio;
          resposta = 'Certo. ' + PERGUNTA_CLIENTE;
        } else if (proprio) {
          salvo.proprio = proprio;
          salvo.etapa = 'escolher_destino';
          resposta = `${saud}Identifiquei que você é consultor.\n\nPara quem é o chamado?\n1 - *${proprio.cliente}* (seu cadastro)\n2 - *Outro cliente*`;
        } else {
          resposta = `${saud}Identifiquei que você é consultor.\n\n${PERGUNTA_CLIENTE}`;
        }
      } else {
        resposta = await seguro(() => identificar(entrada));
      }
    }
  }

  if (!resposta && salvo.solicitante) {
    if (!salvo.dados.ambiente) salvo.dados.ambiente = 'producao';
    if (!salvo.dados.sistema) {
      const sis = entrada ? parseSistema(entrada) : null;
      if (sis) { salvo.dados.sistema = sis; entrada = ''; }
      else {
        salvo.etapa = 'sistema';
        resposta = `Cliente: *${salvo.cliente}* (Solicitante: ${salvo.solicitante.nome}).\nEm qual *sistema* isso aconteceu?\n1 - TOTVS Protheus\n2 - SoftExpert`;
      }
    }
    if (!resposta && !salvo.dados.relato) {
      if (mensagem?.midia?.id) {
        if (!Array.isArray(salvo.anexos)) salvo.anexos = [];
        const limiteAtingido = !v2 && salvo.anexos.length >= 1;
        if (v2) salvo.anexos = [{ id: mensagem.midia.id, nome: mensagem.midia.nome || 'anexo', mime: mensagem.midia.mime || null }];
        else if (!limiteAtingido && !salvo.anexos.some(a => a.id === mensagem.midia.id)) {
          salvo.anexos.push({ id: mensagem.midia.id, nome: mensagem.midia.nome || 'anexo', mime: mensagem.midia.mime || null });
        }
        if (relatoOk(entrada)) {
          salvo.dados.relato = protegerTexto(entrada);
          entrada = '';
        } else {
          salvo.etapa = 'relato';
          resposta = limiteAtingido
            ? 'Já recebi 1 anexo para este chamado; agora informe o *relato* do problema/solicitação:'
            : `Anexo recebido: ${mensagem.midia.nome || 'arquivo'}. Agora descreva o *relato* do problema/solicitação:`;
        }
      } else if (relatoOk(entrada)) {
        salvo.dados.relato = protegerTexto(entrada);
        entrada = '';
      } else {
        salvo.etapa = 'relato';
        resposta = entrada
          ? 'Descreva o problema com um pouco mais de detalhe (mínimo 5 caracteres):'
          : 'Pode me contar com suas palavras o que está acontecendo para abrirmos o seu chamado? 😊\n_(Opcional: você pode enviar 1 arquivo como anexo antes de confirmar)_';
      }
    }
    if (!resposta && salvo.etapa === 'modulo') {
      const novoModulo = extrairTrocaModulo(entrada) || String(entrada || '').replace(/^(?:o\s+)?m[oó]dulo\s*(?::|é|eh)?\s*/i, '').trim();
      if (!novoModulo || novoModulo.length < 2) {
        resposta = 'Qual *módulo* deseja usar neste chamado? Pode digitar ou falar o nome.';
      } else {
        const prev = await classificarResumo(novoModulo);
        if (prev?.modulos?.length && !prev.modulos.some(m => normalizar(m).includes(normalizar(novoModulo)))) {
          resposta = `Não encontrei o módulo *${novoModulo}* no catálogo. Os disponíveis são:\n${prev.modulos.slice(0, 15).map(m => `• ${m}`).join('\n')}\n\nQual deseja usar?`;
        } else {
          if (!prev?.modulo) salvo.dados.modulo = novoModulo;
          salvo.etapa = 'confirmar';
          salvo.previa = true;
          resposta = resumoPrevia(salvo, v2);
        }
      }
    } else if (!resposta && salvo.etapa === 'confirmar') {
      const novoModulo = !mensagem?.midia?.id ? (extrairTrocaModulo(textoDito) || extrairTrocaModulo(entrada)) : null;
      if (novoModulo) {
        const prev = await classificarResumo(novoModulo);
        if (prev?.modulos?.length && !prev.modulos.some(m => normalizar(m).includes(normalizar(novoModulo)))) {
          salvo.etapa = 'modulo';
          resposta = `Não encontrei o módulo *${novoModulo}* no catálogo. Os disponíveis são:\n${prev.modulos.slice(0, 15).map(m => `• ${m}`).join('\n')}\n\nQual deseja usar?`;
        } else {
          if (!prev?.modulo) salvo.dados.modulo = novoModulo;
          salvo.previa = true;
          resposta = resumoPrevia(salvo, v2);
        }
      } else if (mensagem?.midia?.id) {
        if (!Array.isArray(salvo.anexos)) salvo.anexos = [];
        if (v2) {
          const tinha = salvo.anexos.length > 0;
          salvo.anexos = [{ id: mensagem.midia.id, nome: mensagem.midia.nome || 'anexo', mime: mensagem.midia.mime || null }];
          const aviso = entrada && !CONFIRMAR_RE.test(entrada)
            ? '\nO texto enviado junto com o arquivo não foi somado ao relato. Para mudar o relato, envie *alterar relato*.' : '';
          resposta = `Anexo ${tinha ? 'substituído' : 'adicionado'}: ${mensagem.midia.nome || 'arquivo'}.${aviso}\n\n${resumoPrevia(salvo, true)}`;
        }
        const limiteAtingido = salvo.anexos.length >= 1;
        if (v2) { /* já tratado acima */ } else {
        if (!limiteAtingido && !salvo.anexos.some(a => a.id === mensagem.midia.id)) {
          salvo.anexos.push({ id: mensagem.midia.id, nome: mensagem.midia.nome || 'anexo', mime: mensagem.midia.mime || null });
        }
        if (entrada && !CONFIRMAR_RE.test(entrada)) salvo.dados.relato = protegerTexto(`${salvo.dados.relato}\n${entrada}`.trim());
        resposta = limiteAtingido
          ? `Este chamado já possui 1 anexo salvo; pode seguir com a confirmação.\n\n${resumoPrevia(salvo)}`
          : `Anexo adicionado: ${mensagem.midia.nome || 'arquivo'}.\n\n${resumoPrevia(salvo)}`;
        }
      } else if (CONFIRMAR_RE.test(entrada)) {
        novoEstado = 'confirmada';
        salvo.previa = true;
      } else if (/^\s*2\s*$/.test(entrada)) {
        novoEstado = 'cancelada';
        resposta = 'Abertura emergencial cancelada.';
      } else {
        resposta = v2
          ? 'Responda *1* para confirmar, *2* para cancelar ou *3* para corrigir. Você também pode enviar 1 arquivo como anexo.'
          : 'Responda *1* para confirmar, envie mais algum anexo ou digite *2* (`cancelar`) para desistir.';
      }
    } else if (!resposta) {
      const pedidoMod = salvo.dados.moduloSolicitado || '';
      delete salvo.dados.moduloSolicitado;
      const prev = await classificarResumo(pedidoMod || salvo.dados.modulo || '');
      if (pedidoMod && prev?.modulos?.length && !prev.modulos.some(m => normalizar(m).includes(normalizar(pedidoMod)))) {
        salvo.etapa = 'modulo';
        resposta = `Não encontrei o módulo *${pedidoMod}* no catálogo. Os disponíveis são:\n${prev.modulos.slice(0, 15).map(m => `• ${m}`).join('\n')}\n\nQual deseja usar?`;
      } else {
        salvo.etapa = 'confirmar';
        salvo.previa = true;
        resposta = resumoPrevia(salvo, v2);
      }
    }
  }
  if (livre) resposta = textoLivre(resposta);
  const pergunta = resposta;
  if (prefixo && resposta) resposta = prefixo + resposta;
  if (novoEstado === 'rascunho') {
    // A pergunta fica guardada sem o comentário: é ela que volta quando a pessoa pergunta outra coisa.
    salvo.pergunta = pergunta.replace(/^Oi, .+? Vamos abrir o chamado\.\n\n/, '');
    if (comentario && resposta) resposta = comentario + '\n\n' + resposta;
  }

  const versao = (r?.versao || 0) + 1;
  salvo.expiraEmMs = agora + TTL_MS;
  salvo.historico = [...(salvo.historico || []), { em: agora, texto: protegerTexto(textoDito), resposta, versao }].slice(-12);

  const intervalo = require('./jaade-whatsapp-se').intervalo(empresa, fonte);
  let idRegistro = r?.id || null;

  // Fase 2 (chave ligada): grava só se o rascunho ainda está na versão lida (G1).
  const condV2 = v2 && r ? " AND estado='rascunho' AND versao=?" : '';
  const argsV2 = v2 && r ? [r.versao] : [];
  const conflito = e => v2 && (e?.code === 'JAADE_CONFLITO' || String(e?.code || '').startsWith('SQLITE_CONSTRAINT'));

  if (novoEstado === 'confirmada') {
    let gravado;
    try {
    gravado = db.transaction(() => {
      if (r) {
        const u = db.prepare('UPDATE jaade_solicitacoes SET evento=?, estado=?, versao=?, atualizado=?, integracao=?, conteudo=? WHERE id=?' + condV2)
          .run(evento, 'confirmada', versao, agora, intervalo ? 'fila' : 'manual', encryptSecret(JSON.stringify(salvo)), r.id, ...argsV2);
        if (v2 && u.changes !== 1) throw Object.assign(new Error('conflito'), { code: 'JAADE_CONFLITO' });
        return r.id;
      }
      const ins = db.prepare(`INSERT INTO jaade_solicitacoes(empresa,fonte,escopo,inicio,evento,estado,versao,criado,atualizado,integracao,conteudo)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(empresa, fonte, esc, evento, evento, 'confirmada', versao, agora, agora, intervalo ? 'fila' : 'manual', encryptSecret(JSON.stringify(salvo)));
      return ins.lastInsertRowid;
    }).immediate();
    } catch (e) {
      if (!conflito(e)) throw e;
      return responderConsultor(empresa, consultor, evento, TEXTO_CONFLITO, envioFn);
    }
    idRegistro = gravado;
    // Fase 5 (consulta): o cliente encontra o chamado aberto pelo consultor pela referência do solicitante.
    try {
      const ref = require('./jaade-talk-contatos').referenciaSolicitante(empresa, fonte, salvo.solicitante);
      if (ref) db.prepare('UPDATE jaade_solicitacoes SET solicitante_ref=? WHERE id=?').run(ref, idRegistro);
    } catch (e) { console.warn('[Jaade Consultor] referência da consulta não gravada:', e.message); }
    const prot = protocolo({ id: idRegistro, estado: 'confirmada' });
    resposta = `Solicitação emergencial registrada!\nProtocolo local: *${prot}*` +
      (intervalo
        ? `\nEntrou na fila de abertura. Em instantes o chamado é criado no SoftExpert e você e o cliente (${salvo.solicitante.nome}) receberão o número por aqui.`
        : '\nAbertura automática está desligada; o chamado pode ser integrado manualmente na tela Solicitações WhatsApp.');
    if (livre) resposta = textoLivre(resposta);
    salvo.resposta = resposta;
    salvo.historico[salvo.historico.length - 1].resposta = resposta;
    db.prepare('UPDATE jaade_solicitacoes SET conteudo=? WHERE id=?').run(encryptSecret(JSON.stringify(salvo)), idRegistro);
    if (intervalo) require('./jaade-abertura-imediata').solicitar(empresa, fonte, 'IA-WHATSAPP');
  } else {
    salvo.resposta = resposta;
    const buf = encryptSecret(JSON.stringify(salvo));
    try {
      if (r) {
        const u = db.prepare('UPDATE jaade_solicitacoes SET evento=?, estado=?, versao=?, atualizado=?, conteudo=? WHERE id=?' + condV2)
          .run(evento, novoEstado, versao, agora, buf, r.id, ...argsV2);
        if (v2 && u.changes !== 1) throw Object.assign(new Error('conflito'), { code: 'JAADE_CONFLITO' });
      } else {
        db.prepare(`INSERT INTO jaade_solicitacoes(empresa,fonte,escopo,inicio,evento,estado,versao,criado,atualizado,conteudo)
          VALUES (?,?,?,?,?,?,?,?,?,?)`).run(empresa, fonte, esc, evento, evento, novoEstado, versao, agora, agora, buf);
      }
    } catch (e) {
      if (!conflito(e)) throw e;
      return responderConsultor(empresa, consultor, evento, TEXTO_CONFLITO, envioFn);
    }
  }

  const respondido = await responderConsultor(empresa, consultor, evento, resposta, envioFn);
  if (novoEstado === 'cancelada') liberarConsultor(empresa, canal, consultor);
  return respondido;
}

module.exports = { tratarEvento, aplicarEntendimento, CMD_RE };
