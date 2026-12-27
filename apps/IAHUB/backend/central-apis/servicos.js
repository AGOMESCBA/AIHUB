'use strict';

// APIs da Central que não são uma chamada HTTP simples: usam a conta ou os dados da empresa por meio
// dos componentes que os sistemas já têm. O chamador nunca escolhe conta, chave, endereço ou SQL.
// Cada uma: validar (recusa dado errado sem sair daqui), falta (o que a empresa ainda não configurou)
// e fazer (executa uma vez, sem repetir). `custo`: 'tokens' ou 'chamada' obriga limite por dia no sistema.
const lib = require('../../../../packages/integracoes');
const limites = require('./limites');
const consultas = require('./consultas');
const publicacoes = require('./publicacoes');

const erro = (mensagem, status = 400) => Object.assign(new Error(mensagem), { status });
/** Recusa do destino com texto que pode ser mostrado a quem chamou. */
const recusa = (mensagem, extra = {}) => Object.assign(new Error(mensagem), { publico: true, ...extra });
const c = (nome, tipo, obrigatorio, descricao) => ({ nome, tipo, obrigatorio, descricao });
const digitos = (v) => String(v ?? '').replace(/\D/g, '');

const texto = (nome, v, max, { obrigatorio = true } = {}) => {
  if (v !== undefined && v !== null && typeof v !== 'string' && typeof v !== 'number') throw erro(`"${nome}" precisa ser um texto.`);
  const t = String(v ?? '').trim();
  if (!t && obrigatorio) throw erro(`Informe "${nome}".`);
  if (t.length > max) throw erro(`"${nome}" aceita até ${max.toLocaleString('pt-BR')} caracteres.`);
  return t;
};
const inteiro = (nome, v, { padrao, min, max }) => {
  const n = v === undefined || v === null || v === '' ? padrao : Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw erro(`"${nome}" precisa ser um número inteiro de ${min} a ${max.toLocaleString('pt-BR')}.`);
  return n;
};
const data = (nome, v) => {
  if (v === undefined || v === null || v === '') return '';
  const d = String(v);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d) throw erro(`"${nome}" precisa ser uma data no formato AAAA-MM-DD.`);
  return d;
};
const pagina = (d) => ({ pagina: inteiro('pagina', d.pagina, { padrao: 1, min: 1, max: 10000 }), quantidade: inteiro('quantidade', d.quantidade, { padrao: 20, min: 1, max: 100 }) });
const periodo = (d) => { const p = { de: data('data_inicial', d.data_inicial), ate: data('data_final', d.data_final) }; if (p.de && p.ate && p.de > p.ate) throw erro('"data_inicial" não pode ser depois de "data_final".'); return p; };
const PAGINA = [c('data_inicial', 'data', false, 'AAAA-MM-DD.'), c('data_final', 'data', false, 'AAAA-MM-DD.'), c('pagina', 'número', false, 'Vazio: 1.'), c('quantidade', 'número', false, 'De 1 a 100. Vazio: 20.')];

function enderecos(v) {
  const l = [...new Set((Array.isArray(v) ? v : String(v ?? '').split(/[,;]/)).map(x => String(x).trim().toLowerCase()).filter(Boolean))];
  if (!l.length) throw erro('Informe "para", com um ou mais e-mails.');
  if (l.length > 20) throw erro('Cada pedido aceita até 20 destinatários.');
  const ruim = l.find(x => !/^[\w.+%-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(x));
  if (ruim) throw erro('Há um e-mail inválido em "para".');
  return l;
}

// ── Componentes que já existem. Carregados só no uso; trocados nos testes ──────────────────────
const SVC = '../../../IA Service/backend/', CMD = '../../../IA Command/modules/';
const dep = {
  parametros: (e) => require('../parametros/store').valores(e),
  ia: (e) => require('../platform-store').getAiConfig(e),
  agente: (e) => require('../platform-store').getAgentConfig(e),
  email: (...a) => require('../parametros/alertas-reserva').enviarEmail(...a),
  telegram: (...a) => require('../parametros/alertas-reserva').enviarTelegram(...a),
  gerarTexto: (...a) => require(`${SVC}services/ai-provider-client`).chamarProvedor(...a),
  modeloPadrao: (p) => require(`${SVC}services/ai-provider-client`).PROVIDER_CONFIGS[p].model,
  transcrever: (...a) => require('../../../../packages/transcricao').transcrever(...a),
  conexoes: (g, e) => require(`${SVC}services/agente-local-provider`).listarConexoes(g.url, g.token, { empresaId: e }),
  consultar: (g, e, p) => require(`${SVC}services/agente-local-provider`).executarSelect(g.url, g.token, { ...p, cryptoAtivo: g.cryptoAtivo, cryptoKey: g.cryptoKey, empresaId: e }),
  chamado: (e, numero) => require(`${SVC}repositories/chamado-repository`).getChamadoPorNumero(e, numero),
  anexos: (e, id) => require(`${SVC}services/anexos-softexpert-service`).listarAnexosDoChamado(e, id),
  anexo: (e, id, oid) => require(`${SVC}services/anexos-softexpert-service`).baixarAnexo(e, id, oid),
  bancoService: () => require(`${SVC}database`).getDB(),
  candidaturas: (e) => require('../../../IA Recruit/backend/processo-seletivo/database').listCandidaturas(e),
  redes: (e) => require(`${SVC}repositories/noticias-redes-repository`).obterConfigBruta(e),
  licita: () => { const D = require('better-sqlite3'); return new D(require('../../../IA Licita/backend/config').CAMINHO_BANCO, { readonly: true, fileMustExist: true }); },
  permissoes: (cel, e) => require(`${CMD}protheus_whatsapp/user-permissions-store`).listarAtivosPorCelular(cel, e),
  sessao: (p) => require(`${CMD}protheus_whatsapp/token-service`).emitir(p),
};

// ── Inteligência artificial: chave e modelo são sempre os da empresa ───────────────────────────
const NOMES_IA = { openai: 'OpenAI', groq: 'Groq', deepseek: 'DeepSeek', claude: 'Claude', gemini: 'Gemini' };
const ONDE_IA = 'IA Gestão › IAHub Platform › Inteligência artificial';
const chaveIa = (e, p) => dep.ia(e)?.[`${p}ApiKey`] || '';
const faltaIa = (p) => (e) => (chaveIa(e, p) ? null : `Cadastre a chave ${NOMES_IA[p]} em ${ONDE_IA}.`);
const total = (u = {}) => { const n = u.total_tokens ?? u.totalTokenCount ?? ((u.input_tokens ?? u.prompt_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.output_tokens ?? u.completion_tokens ?? 0)); return Number.isFinite(n) && n > 0 ? Math.ceil(n) : null; };
const tamanho = (...t) => Math.ceil(t.reduce((n, x) => n + Buffer.byteLength(String(x || '')), 0) / 3);
const CAMPOS_IA = [c('pergunta', 'texto', true, 'O que o modelo deve fazer.'), c('instrucao', 'texto', false, 'Regras gerais da resposta.'), c('max_tokens', 'número', false, 'Tamanho máximo da resposta. O limite fica na aba Acessos.')];
const geraTexto = (provedores) => ({
  leitura: true, custo: 'tokens', servidor: 'Provedor de IA', campos: [...(provedores.length > 1 ? [c('provedor', 'texto', false, `${provedores.join(', ')}. Vazio: o primeiro com chave.`)] : []), ...CAMPOS_IA],
  exemplo: { instrucao: 'Responda em português, em uma frase.', pergunta: 'O que é uma nota fiscal?', max_tokens: 200 },
  nota: 'Usa a chave e o modelo que a empresa já cadastrou. Cada chamada tem custo.',
  validar(d) {
    const p = d.provedor === undefined || d.provedor === '' ? '' : String(d.provedor).toLowerCase();
    if (p && !provedores.includes(p)) throw erro(`"provedor" aceita: ${provedores.join(', ')}.`);
    const max = limites.valor('ia_entrada'), saida = limites.valor('ia_saida');
    const v = { provedor: p, pergunta: texto('pergunta', d.pergunta, max), instrucao: texto('instrucao', d.instrucao, max, { obrigatorio: false }), max_tokens: inteiro('max_tokens', d.max_tokens, { padrao: Math.min(1000, saida), min: 16, max: saida }) };
    if (v.pergunta.length + v.instrucao.length > max) throw erro(`Pergunta e instrução juntas aceitam até ${max.toLocaleString('pt-BR')} caracteres.`);
    return v;
  },
  _qual(e, p) { return p || provedores.find(x => chaveIa(e, x)) || provedores[0]; },
  falta(e, v) { return faltaIa(this._qual(e, v?.provedor))(e); },
  estimativa: (v) => tamanho(v.pergunta, v.instrucao) + v.max_tokens,
  async fazer(e, v) {
    const p = this._qual(e, v.provedor), modelo = dep.ia(e)[`${p}Modelo`] || dep.modeloPadrao(p);
    let r;
    try { r = await dep.gerarTexto(p, chaveIa(e, p), v.instrucao || 'Responda em português do Brasil.', v.pergunta, [], { model: modelo, maxTokens: v.max_tokens, timeoutMs: 120000, semRetryRaciocinio: true }); } catch (x) { throw _erroIa(x, p); }
    return { corpo: { texto: r.texto, provedor: p, modelo, cortado: !!r.truncado, tokens: total(r.usage) }, consumo: total(r.usage) };
  },
});
// A mensagem do provedor pode trazer parte da chave: só o tipo da falha é devolvido.
function _erroIa(x, p) {
  const m = String(x?.message || '');
  const motivo = /quota|billing|credit|insufficient/i.test(m) ? 'está sem crédito ou cota' : /rate limit|too many requests/i.test(m) ? 'pediu para esperar um pouco' : /api key|unauthorized|authentication|permission/i.test(m) ? 'recusou a chave cadastrada' : /timeout|excedido|aborted/i.test(m) ? 'não respondeu a tempo' : /context|too long|too many tokens/i.test(m) ? 'recusou o tamanho do texto' : 'não concluiu o pedido';
  return recusa(`${NOMES_IA[p]} ${motivo}.`, { gastou: /timeout|excedido|aborted|ECONNRESET|socket/i.test(m) });
}
async function openai(e, caminho, corpo, dados, timeoutMs) {
  const chamada = lib.montar({ metodo: 'POST', formato: 'json', caminho, cabecalhos: [{ nome: 'Authorization', valor: 'Bearer {{segredo.chave}}' }], corpo }, { base: 'https://api.openai.com', dados, segredos: { chave: chaveIa(e, 'openai') } });
  const r = await lib.enviar(chamada, { leitura: true, timeoutMs });
  if (!r.ok) throw _erroIa(new Error(r.status === 401 ? 'api key' : r.status === 429 ? (/quota|billing/i.test(r.corpo) ? 'quota' : 'rate limit') : r.codigo === 'TEMPO' ? 'timeout' : r.codigo === 'ECONNRESET' ? 'ECONNRESET' : ''), 'openai');
  return JSON.parse(r.corpo);
}

const FORMATOS_AUDIO = ['ogg', 'opus', 'mp3', 'm4a', 'mp4', 'wav', 'webm', 'mpeg', 'mpga', 'flac'];
const EXTENSOES = new Set(['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'txt', 'log', 'csv', 'xml', 'json', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'zip', 'msg', 'eml', 'prw', 'tlpp']);
const extensao = (a) => String(a.extensao || (String(a.nome).match(/\.([a-z0-9]{1,8})$/i) || [])[1] || '').toLowerCase();
const ONDE_AGENTE = 'Cadastre o Agente Local em IA Gestão › IAHub Platform › Agente Local.';
const faltaAgente = (e) => { const g = dep.agente(e); return g?.url && g?.token ? null : ONDE_AGENTE; };
const mb = (n) => n * 1024 * 1024;

const rede = (api, onde) => ({
  leitura: false, servidor: 'Aguarda aprovação', campos: [c('legenda', 'texto', true, `Texto da publicação, até ${publicacoes.REDES[api].legenda} caracteres.`), c('imagem_base64', 'base64', true, 'Imagem PNG.'), c('titulo', 'texto', false, 'Título da imagem.')],
  exemplo: { legenda: 'Texto de exemplo', imagem_base64: 'iVBORw0KGgo=' },
  nota: 'O sistema só pede. A publicação sai depois que uma pessoa aprova na aba Publicações. Consulte o andamento em “Consultar pedido de publicação”.',
  validar: (d) => publicacoes.validar(api, d),
  mostrar: (v) => ({ legenda: v.legenda, titulo: v.titulo, imagem: `${v.imagem.length} bytes` }),
  falta: (e) => { const r = dep.redes(e); return (api === 'linkedin-post' ? r?.linkedin_access_token && r?.linkedin_organization_urn : r?.instagram_access_token && r?.instagram_business_id) ? null : `Autorize o ${onde} em IA Service › Notícias › Redes Sociais.`; },
  fazer: async (e, v, ctx) => ({ corpo: publicacoes.criar(api, e, v, { sistemaId: ctx.sistemaId, origem: ctx.origem }) }),
});

const SERVICOS = {
  // ── Avisos ──
  'email-smtp': {
    leitura: false, servidor: 'E-mail da empresa',
    listas: [{ id: 'para', nome: 'E-mails ou @domínios', obrigatoria: true }],
    campos: [c('para', 'lista', true, 'Um ou mais e-mails, até 20.'), c('assunto', 'texto', true, 'Até 200 caracteres.'), c('texto', 'texto', true, 'Mensagem, sem formatação.')],
    exemplo: { para: ['ana@exemplo.com'], assunto: 'Aviso de exemplo', texto: 'Mensagem de exemplo.' },
    nota: 'Sai pela conta de e-mail da empresa, cadastrada em Parâmetros › Alertas. Em Acessos, libere os e-mails ou domínios (@empresa.com.br) de destino.',
    usados: { para: (d) => enderecos(d.para) },
    aceita: { para: (v, lista) => lista.has(v) || lista.has(v.slice(v.indexOf('@'))) },
    validar(d) {
      const v = { para: enderecos(d.para), assunto: texto('assunto', d.assunto, 200), texto: texto('texto', d.texto, 50000) };
      if (/[\r\n\0]/.test(v.assunto)) throw erro('"assunto" não pode ter quebra de linha.');
      return v;
    },
    falta(e) { const p = dep.parametros(e); return p['alertas.email.smtp_host'] && p['alertas.email.usuario'] && p['alertas.email.senha'] ? null : 'Cadastre a conta de e-mail em IA Gestão › Parâmetros › Alertas.'; },
    async fazer(e, v) {
      try { const r = await dep.email(e, v); return { corpo: { aceitos: r?.accepted?.length ?? v.para.length, recusados: r?.rejected || [] } }; } catch (x) {
        const antes = ['EAUTH', 'EENVELOPE', 'EDNS', 'ETLS'].includes(x.code) || x.syscall === 'connect' || x.syscall === 'getaddrinfo';
        throw recusa(x.code === 'EAUTH' ? 'O servidor recusou o usuário ou a senha.' : x.code === 'EENVELOPE' ? 'O servidor recusou os destinatários.' : antes ? 'Não foi possível conectar ao servidor de e-mail.' : 'O servidor de e-mail não confirmou o envio.', { duvida: !antes });
      }
    },
  },
  telegram: {
    leitura: false, servidor: 'api.telegram.org',
    listas: [{ id: 'conversa', nome: 'Conversas', obrigatoria: true }],
    campos: [c('conversa', 'texto', true, 'Código da conversa ou do grupo no Telegram.'), c('texto', 'texto', true, 'Mensagem, até 4.000 caracteres.')],
    exemplo: { conversa: '-1001234567890', texto: 'Aviso de exemplo' },
    nota: 'Sai pelo robô da empresa, cadastrado em Parâmetros › Alertas. Em Acessos, libere as conversas de destino.',
    validar(d) {
      const conversa = texto('conversa', d.conversa, 64);
      if (!/^(-?\d{3,20}|@\w{4,60})$/.test(conversa)) throw erro('"conversa" precisa ser o código do Telegram, como -1001234567890.');
      return { conversa, texto: texto('texto', d.texto, 4000) };
    },
    falta: (e) => (dep.parametros(e)['alertas.telegram.token'] ? null : 'Cadastre o robô do Telegram em IA Gestão › Parâmetros › Alertas.'),
    async fazer(e, v) {
      try { await dep.telegram(e, v); return { corpo: { enviado: true } }; } catch (x) {
        const recusou = /^Telegram recusou/.test(x.message), antes = ['ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN'].includes(x.cause?.code);
        throw recusa(recusou ? x.message : antes ? 'Não foi possível conectar ao Telegram.' : 'O Telegram não confirmou o envio.', { duvida: !recusou && !antes });
      }
    },
  },
  'email-imap': {
    leitura: true, servidor: 'Dados do IAHub',
    listas: [{ id: 'tipo', nome: 'Tipos (chamados, curriculos)', obrigatoria: true }],
    campos: [c('tipo', 'texto', true, 'chamados ou curriculos.'), ...PAGINA], exemplo: { tipo: 'chamados', quantidade: 20 },
    nota: 'Entrega só o resultado do que o IAHub já leu. Não abre a caixa de e-mail nem mostra o texto da mensagem.',
    validar(d) { const tipo = String(d.tipo ?? '').toLowerCase(); if (!['chamados', 'curriculos'].includes(tipo)) throw erro('"tipo" aceita: chamados ou curriculos.'); return { tipo, ...periodo(d), ...pagina(d) }; },
    falta: () => null,
    async fazer(e, v) {
      const pula = (v.pagina - 1) * v.quantidade, dentro = (dia) => (!v.de || dia >= v.de) && (!v.ate || dia <= v.ate);
      if (v.tipo === 'curriculos') {
        const l = dep.candidaturas(e).filter(x => x.canal === 'email' && dentro(String(x.data || '').slice(0, 10)));
        return { corpo: { total: l.length, itens: l.slice(pula, pula + v.quantidade).map(x => ({ candidatura: x.id, vaga: x.vaga_id, curriculo: x.curriculo_id, candidato: x.candidato_nome, recebido_em: x.data })) } };
      }
      const onde = `FROM radar_log_emails WHERE empresa_id = ? AND situacao <> 'fora_radar' AND (? = '' OR substr(recebido_em,1,10) >= ?) AND (? = '' OR substr(recebido_em,1,10) <= ?)`, p = [Number(e), v.de, v.de, v.ate, v.ate], b = dep.bancoService();
      return { corpo: { total: b.prepare(`SELECT COUNT(*) n ${onde}`).get(...p).n, itens: b.prepare(`SELECT id, recebido_em, remetente, assunto, situacao, chamado_softexpert AS chamado ${onde} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...p, v.quantidade, pula) } };
    },
  },
  // ── Dados públicos já coletados ──
  'pub-diarios': {
    leitura: true, servidor: 'Dados do IA Licita',
    campos: [c('busca', 'texto', false, 'Palavras do objeto. Todas precisam aparecer.'), c('uf', 'texto', false, 'Sigla do estado.'), c('fonte', 'texto', false, 'Código da fonte no IA Licita.'), ...PAGINA], exemplo: { busca: 'software', uf: 'MT', quantidade: 10 },
    nota: 'Entrega o que o IA Licita já coletou de todos os portais ligados lá: Diário Oficial da União, Querido Diário, TCE-RS, Sistema S, PNCP e Compras.gov. Não consulta o portal na hora.',
    validar(d) {
      const uf = String(d.uf ?? '').trim().toUpperCase();
      if (uf && !/^[A-Z]{2}$/.test(uf)) throw erro('"uf" precisa ter duas letras, como MT.');
      return { busca: texto('busca', d.busca, 200, { obrigatorio: false }), uf, fonte: texto('fonte', d.fonte, 60, { obrigatorio: false }), ...periodo(d), ...pagina(d) };
    },
    falta: () => null,
    async fazer(_e, v) {
      let b; try { b = dep.licita(); } catch { throw erro('O IA Licita ainda não tem dados neste servidor.', 409); }
      try {
        const palavras = v.busca.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 10);
        const filtros = [...palavras.map(() => "t.objeto_normalizado LIKE ? ESCAPE '\\'"), ...(v.uf ? ['t.uf = ?'] : []), ...(v.fonte ? ['s.codigo = ?'] : []), ...(v.de ? ['substr(t.data_publicacao,1,10) >= ?'] : []), ...(v.ate ? ['substr(t.data_publicacao,1,10) <= ?'] : [])];
        const p = [...palavras.map(x => `%${x.replace(/[\\%_]/g, '\\$&')}%`), ...[v.uf, v.fonte, v.de, v.ate].filter(Boolean)];
        const onde = `FROM tenders t JOIN sources s ON s.id = t.source_id ${filtros.length ? `WHERE ${filtros.join(' AND ')}` : ''}`;
        return { corpo: { total: b.prepare(`SELECT COUNT(*) n ${onde}`).get(...p).n, itens: b.prepare(`SELECT s.codigo AS fonte, t.razao_social_orgao AS orgao, t.uf, t.municipio_nome AS municipio, t.numero_processo AS processo, t.modalidade, substr(t.objeto,1,2000) AS objeto, t.valor_estimado, t.data_publicacao, t.data_abertura, t.url_oficial AS endereco ${onde} ORDER BY t.data_publicacao DESC, t.id LIMIT ? OFFSET ?`).all(...p, v.quantidade, (v.pagina - 1) * v.quantidade) } };
      } finally { b.close(); }
    },
  },
  // ── Agente Local ──
  'agente-conexoes': {
    leitura: true, servidor: 'Agente Local', campos: [], exemplo: {},
    nota: 'Devolve se o agente respondeu e o nome de cada conexão. Não mostra endereço, usuário nem senha.',
    validar: () => ({}), falta: faltaAgente,
    async fazer(e) {
      try {
        const l = await dep.conexoes(dep.agente(e), e);
        return { corpo: { responde: true, conexoes: (Array.isArray(l) ? l : []).map(x => ({ nome: x.nome || x.connection_key, ativa: !!Number(x.ativo ?? 1) })) } };
      } catch { return { corpo: { responde: false, conexoes: [] } }; }
    },
  },
  'agente-execute': {
    leitura: true, servidor: 'Agente Local',
    listas: [{ id: 'consulta', nome: 'Consultas', obrigatoria: true }],
    campos: [c('consulta', 'texto', true, 'Código da consulta cadastrada na aba Consultas.'), c('campos', 'objeto', false, 'Valores que a consulta pede.')], exemplo: { consulta: 'pedidos-em-aberto', campos: { filial: '010101' } },
    nota: 'O sistema nunca envia SQL. Ele usa uma consulta que o administrador escreveu e ligou na aba Consultas.',
    validar(d) { const campos = d.campos ?? {}; if (typeof campos !== 'object' || Array.isArray(campos)) throw erro('"campos" precisa ser um objeto.'); return { consulta: texto('consulta', d.consulta, 60), campos }; },
    conferir: (e, v) => { consultas.montar(e, v.consulta, v.campos); }, falta: faltaAgente,
    async fazer(e, v) {
      const q = consultas.montar(e, v.consulta, v.campos), max = limites.valor('consulta_linhas');
      let l;
      try { l = await dep.consultar(dep.agente(e), e, { sql: q.sql, limit: max + 1, connectionKey: q.conexao }); } catch (x) { console.error('[Central de APIs] Consulta pronta não concluída:', x.message); throw recusa('O Agente Local não concluiu a consulta.'); }
      return { corpo: { total: Math.min(l.length, max), cortado: l.length > max, linhas: l.slice(0, max) } };
    },
  },
  'agente-arquivo': {
    leitura: true, servidor: 'Agente Local',
    campos: [c('chamado', 'texto', true, 'Número do chamado.'), c('arquivo', 'texto', false, 'Código do arquivo. Vazio: devolve a lista de arquivos do chamado.')], exemplo: { chamado: '037443' },
    nota: 'Chame primeiro só com o número do chamado, para ver a lista. Alcança qualquer chamado da empresa que o IA Service conhece.',
    validar(d) {
      const v = { chamado: texto('chamado', d.chamado, 20), arquivo: texto('arquivo', d.arquivo, 128, { obrigatorio: false }) };
      if (!/^\d{1,12}$/.test(v.chamado)) throw erro('"chamado" precisa ser o número do chamado.');
      if (!/^[\w-]*$/.test(v.arquivo)) throw erro('"arquivo" precisa ser um código da lista de arquivos.');
      return v;
    },
    falta: faltaAgente,
    async fazer(e, v) {
      const ch = dep.chamado(e, v.chamado);
      if (!ch) throw erro('Chamado não encontrado.');
      let lista; try { lista = await dep.anexos(e, ch.id); } catch (x) { console.error('[Central de APIs] Lista de arquivos:', x.message); throw recusa('Não foi possível listar os arquivos do chamado.'); }
      const max = limites.valor('arquivo_mb');
      const pode = (a) => a.conteudoAcessivel !== false && EXTENSOES.has(extensao(a)) && !(a.tamanho > mb(max));
      if (!v.arquivo) return { corpo: { chamado: v.chamado, arquivos: lista.map(a => ({ arquivo: a.oid, nome: a.nome, tamanho: a.tamanho, disponivel: pode(a) })) } };
      const a = lista.find(x => x.oid === v.arquivo);
      if (!a) throw erro('Este arquivo não é deste chamado.');
      if (!pode(a)) throw recusa(`Arquivo não disponível: tipo não liberado ou maior que ${max} MB.`);
      let r; try { r = await dep.anexo(e, ch.id, a.oid); } catch (x) { console.error('[Central de APIs] Leitura de arquivo:', x.message); throw recusa('Não foi possível ler o arquivo.'); }
      if (r.buffer.length > mb(max)) throw recusa(`Arquivo maior que ${max} MB.`);
      return { corpo: { chamado: v.chamado, nome: r.nome, tipo: r.mimeType, tamanho: r.buffer.length, conteudo_base64: r.buffer.toString('base64') } };
    },
  },
  // ── Inteligência artificial ──
  'ia-chat': geraTexto(['openai', 'groq', 'deepseek']),
  'ia-claude': geraTexto(['claude']),
  'ia-gemini': geraTexto(['gemini']),
  'ia-embeddings': {
    leitura: true, custo: 'tokens', servidor: 'api.openai.com', campos: [c('texto', 'texto', true, 'Texto que vai virar vetor.')], exemplo: { texto: 'Erro ao gerar nota' },
    nota: 'Modelo fixo: text-embedding-3-large, 3.072 posições. Os vetores não vão para a base do IA Service.',
    validar: (d) => ({ texto: texto('texto', d.texto, Math.min(limites.valor('ia_entrada'), 24000)) }), falta: faltaIa('openai'), estimativa: (v) => tamanho(v.texto),
    async fazer(e, v) {
      const r = await openai(e, '/v1/embeddings', '{"model":"text-embedding-3-large","input":"{{texto}}","encoding_format":"float"}', v, 30000);
      return { corpo: { modelo: 'text-embedding-3-large', posicoes: r.data[0].embedding.length, vetor: r.data[0].embedding, tokens: total(r.usage) }, consumo: total(r.usage) };
    },
  },
  'ia-pesquisa': {
    leitura: true, custo: 'tokens', servidor: 'api.openai.com', campos: [c('pergunta', 'texto', true, 'O que pesquisar.')], exemplo: { pergunta: 'O que é a rejeição 539 da NF-e?' },
    nota: 'O modelo pesquisa na internet e devolve o texto com as fontes. A OpenAI cobra a pesquisa além dos tokens.',
    validar: (d) => ({ pergunta: texto('pergunta', d.pergunta, 2000) }), falta: faltaIa('openai'), estimativa: (v) => tamanho(v.pergunta) + limites.valor('ia_saida') + 10000,
    async fazer(e, v) {
      const r = await openai(e, '/v1/responses', '{"model":"gpt-4o-mini","input":"{{pedido}}","tools":[{"type":"web_search"}],"max_output_tokens":{{saida}}}', { pedido: `Pesquise na internet e cite fontes reais sobre: ${v.pergunta}`, saida: limites.valor('ia_saida') }, 90000);
      const t = (r.output || []).find(o => o.type === 'message')?.content?.find(x => x.type === 'output_text');
      if (!t?.text) throw recusa('A pesquisa não trouxe resposta.', { gastou: true });
      const fontes = [...new Map((t.annotations || []).filter(a => a.type === 'url_citation' && /^https?:/.test(a.url)).map(a => [a.url, { titulo: a.title || a.url, endereco: a.url }])).values()];
      return { corpo: { texto: t.text, fontes, tokens: total(r.usage) }, consumo: total(r.usage) };
    },
  },
  'ia-transcricao': {
    leitura: true, custo: 'chamada', servidor: 'Provedor de IA', campos: [c('audio_base64', 'base64', true, 'O áudio.'), c('formato', 'texto', true, FORMATOS_AUDIO.join(', '))], exemplo: { audio_base64: 'T2dnUw==', formato: 'ogg' },
    nota: 'Tenta Groq, depois OpenAI e por último Gemini, com as chaves da empresa. O provedor cobra por minuto de áudio: use o limite de chamadas por dia.',
    validar(d) {
      const formato = String(d.formato ?? '').toLowerCase().replace(/^\./, ''), b = String(d.audio_base64 ?? ''), max = limites.valor('audio_mb');
      if (!FORMATOS_AUDIO.includes(formato)) throw erro(`"formato" aceita: ${FORMATOS_AUDIO.join(', ')}.`);
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b)) throw erro('Informe "audio_base64", o áudio em base64.');
      const audio = Buffer.from(b, 'base64');
      if (audio.length > mb(max)) throw erro(`O áudio aceita até ${max} MB.`);
      return { audio, formato };
    },
    mostrar: (v) => ({ formato: v.formato, audio: `${v.audio.length} bytes` }),
    falta: (e) => (['groq', 'openai', 'gemini'].some(p => chaveIa(e, p)) ? null : `Cadastre a chave Groq, OpenAI ou Gemini em ${ONDE_IA}.`),
    async fazer(e, v) {
      const fs = require('node:fs/promises'), path = require('node:path');
      const pasta = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'iahub-audio-'));
      try {
        const f = path.join(pasta, `audio.${v.formato}`);
        await fs.writeFile(f, v.audio);
        return { corpo: { texto: await dep.transcrever(f, { keys: { groq: chaveIa(e, 'groq'), openai: chaveIa(e, 'openai'), gemini: chaveIa(e, 'gemini') }, timeoutMs: 60000 }) } };
      } catch { throw recusa('Nenhum provedor conseguiu transcrever o áudio.'); } finally { await fs.rm(pasta, { recursive: true, force: true }); }
    },
  },
  // ── Redes sociais: pedido e aprovação ──
  'meta-instagram': rede('meta-instagram', 'Instagram'),
  'linkedin-post': rede('linkedin-post', 'LinkedIn'),
  'publicacao-situacao': {
    leitura: true, servidor: 'Dados do IAHub', campos: [c('pedido', 'texto', true, 'Código devolvido no pedido de publicação.')], exemplo: { pedido: '00000000-0000-4000-8000-000000000000' },
    nota: 'Cada sistema só vê os próprios pedidos. Situações: aguardando, publicando, publicado, recusado, falhou e duvida.',
    validar(d) { const pedido = texto('pedido', d.pedido, 36); if (!/^[0-9a-f-]{36}$/.test(pedido)) throw erro('"pedido" inválido.'); return { pedido }; }, falta: () => null,
    fazer: async (e, v, ctx) => ({ corpo: publicacoes.situacao(e, ctx.sistemaId, v.pedido) }),
  },
  // ── IA Command: mesmas permissões do chat, na empresa do token ──
  'cmd-perguntar': {
    leitura: true, custo: 'chamada', servidor: 'IA Command',
    listas: [{ id: 'celular', nome: 'Celulares', obrigatoria: true }],
    campos: [c('celular', 'texto', true, 'Celular do usuário, com DDI e DDD. Valem as permissões dele.'), c('pergunta', 'texto', true, 'A pergunta, como no chat.'), c('conversa', 'número', false, 'Código devolvido na resposta anterior, para continuar a conversa.')],
    exemplo: { celular: '5565999990000', pergunta: 'Qual foi o faturamento de ontem?' },
    nota: 'A pergunta entra no histórico de conversas desse usuário no IA Command e consome a IA da empresa. Só alcança a empresa do token.',
    usados: { celular: (d) => [digitos(d.celular)] }, normal: { celular: digitos },
    validar(d) {
      const v = { celular: digitos(d.celular), pergunta: texto('pergunta', d.pergunta, 4000), conversa: d.conversa === undefined || d.conversa === null || d.conversa === '' ? null : texto('conversa', d.conversa, 64) };
      if (v.celular.length < 10 || v.celular.length > 15) throw erro('Informe "celular" com DDI e DDD.');
      return v;
    },
    falta: () => null,
    async fazer(e, v) {
      const p = dep.permissoes(v.celular, e)[0];
      const empresas = (p?.empresasPermitidas || []).filter(x => Number(x.empresaId || x.empresa_id || x.id) === Number(e));
      if (!empresas.length) throw recusa('Este celular não tem permissão no IA Command desta empresa.');
      const { token } = dep.sessao({ empresaId: e, celular: v.celular, filial: p.filial_atual || null, empresasPermitidas: empresas, filiaisPermitidas: p.filiaisPermitidas || [], empresaEscopoId: e });
      const raiz = String(process.env.IA_COMMAND_INTERNAL_URL || `http://127.0.0.1:${process.env.PORT || 3000}`).replace(/\/+$/, '');
      const chamada = lib.montar({ metodo: 'POST', formato: 'json', caminho: '/api/ia-command/protheus/mensagem', cabecalhos: [{ nome: 'Authorization', valor: 'Bearer {{segredo.token}}' }], corpo: '{"texto":"{{pergunta}}","sessaoId":{{conversa}},"empresaId":{{empresa}}}' }, { base: raiz, dados: { pergunta: v.pergunta, conversa: v.conversa, empresa: Number(e) }, segredos: { token }, interno: raiz.startsWith('http:') });
      const r = await lib.enviar(chamada, { leitura: true, interno: raiz.startsWith('http:'), timeoutMs: 240000, maxResposta: mb(5) });
      if (!r.ok) throw recusa(r.status === 404 ? 'Conversa não encontrada para este celular.' : r.status === 401 ? 'O acesso deste celular mudou no IA Command.' : 'O IA Command não concluiu a resposta.');
      const j = JSON.parse(r.corpo), x = j.resposta || {}, linhas = Array.isArray(x.rows) ? x.rows : [], max = limites.valor('consulta_linhas');
      return { corpo: { conversa: j.sessaoId, resposta: x.texto || '', total: x.rowsCount ?? linhas.length, linhas: linhas.slice(0, max) } };
    },
  },
};

const eh = (api) => Object.hasOwn(SERVICOS, String(api || ''));
const leitura = (api) => SERVICOS[api].leitura;
const custo = (api) => SERVICOS[api]?.custo || null;
const listasDe = (api) => SERVICOS[api]?.listas || [];
const _campo = (api, id, v) => (SERVICOS[api].normal?.[id] ? SERVICOS[api].normal[id](v) : String(v ?? '').trim().toLowerCase());

/** Devolve o motivo da recusa, ou null. O que não está na lista do sistema é recusado. */
function foraDaLista(api, dados, permitidos = {}) {
  const s = SERVICOS[api];
  for (const l of listasDe(api)) {
    const aceitos = new Set((permitidos[l.id] || []).map(x => _campo(api, l.id, x)));
    const usados = s.usados?.[l.id] ? s.usados[l.id](dados) : [_campo(api, l.id, dados[l.id])];
    const ruim = usados.find(u => !(s.aceita?.[l.id] ? s.aceita[l.id](u, aceitos) : aceitos.has(u)));
    if (ruim !== undefined) return `Este sistema não pode usar "${String(ruim).slice(0, 60)}" em "${l.id}".`;
  }
  return null;
}

function _validar(api, empresaId, dados) {
  const s = SERVICOS[api], extra = Object.keys(dados).find(k => !s.campos.some(x => x.nome === k));
  if (extra) throw erro(`Campo desconhecido: "${extra}".${s.campos.length ? ` Use: ${s.campos.map(x => x.nome).join(', ')}.` : ''}`);
  const v = s.validar(dados);
  s.conferir?.(empresaId, v);
  return v;
}
/** Confere tudo e mostra o pedido. Não envia. */
function previa(api, empresaId, dados = {}) {
  const s = SERVICOS[api], v = _validar(api, empresaId, dados), f = s.falta(empresaId, v);
  return { metodo: 'Central', url: s.servidor, cabecalhos: {}, corpo: JSON.stringify(s.mostrar ? s.mostrar(v) : v, null, 2), faltando: f ? [`segredo.${f}`] : [] };
}
const estimativa = (api, empresaId, dados) => { const s = SERVICOS[api]; return s.estimativa ? s.estimativa(_validar(api, empresaId, dados)) : 0; };

async function executar(api, empresaId, dados = {}, ctx = {}) {
  const s = SERVICOS[api], v = _validar(api, empresaId, dados), f = s.falta(empresaId, v), inicio = Date.now();
  if (f) throw erro(f, 409);
  const fim = (r) => ({ r: { status: null, ms: Date.now() - inicio, motivo: null, indeterminado: false, ...r }, servidor: s.servidor, metodo: s.leitura ? 'Consulta' : 'Envio' });
  try {
    const r = await s.fazer(empresaId, v, ctx);
    return fim({ ok: true, corpo: JSON.stringify(r.corpo), consumo: r.consumo ?? null });
  } catch (x) {
    if (x.status) throw x;
    if (!x.publico) console.error(`[Central de APIs] ${api}:`, x);
    const motivo = x.publico ? x.message : 'Não foi possível concluir.';
    return fim({ ok: false, motivo, corpo: JSON.stringify({ mensagem: motivo }), indeterminado: !s.leitura && (x.publico ? !!x.duvida : true), consumo: x.gastou ? null : 0 });
  }
}

module.exports = { SERVICOS, IDS: Object.keys(SERVICOS), dep, eh, leitura, custo, listasDe, foraDaLista, previa, estimativa, executar, enderecos };
