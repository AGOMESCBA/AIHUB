// node --test "apps/IA Service/tests/jade-pa.test.js"
// Jaade no Primeiro Atendimento.
// Fase 1 (simulação): uma ação por chamado, trava entre processos, intervalo e
// limite diário, descarte quando a triagem chega antes, devolução desligada
// vira resposta, texto que cita outro chamado é recusado, 3 falhas = alerta.
// Fases 2/3 (publicar): grava na grade com o status da decisão no TEXTO4,
// nunca duplica (envio não confirmado é conferido antes de reenviar), abre o
// workflow da Jaade (ITSM-02-I.A-P.A) com o mesmo registro e executa a ATV-01
// antes de movimentar a ATV-JAADE pelo TEXTO4. Respeita a lista
// de chamados permitidos.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');

const dbTmpPath = path.join(os.tmpdir(), `ia-service-jade-pa-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
process.env.SVC_DATA_CRYPTO_KEY = crypto.randomBytes(32).toString('base64');
const database = require('../backend/database');
database.inicializarDB(dbTmpPath);
// Banco do serviço de jobs também temporário: nunca o apps/IAHUB/data/jobs.db real.
const jobsDb = require('../../../modules/jobs/database');
jobsDb.inicializarDB(path.join(os.tmpdir(), `iahub-jobs-jade-${Date.now()}-${Math.random().toString(36).slice(2)}.db`));
const jobsRepo = require('../../../modules/jobs/repositorio');

function stub(relativo, exports) {
  const p = require.resolve(relativo);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
}

// SoftExpert simulado: situação de cada chamado e usuário da Jaade.
const origem = { chamados: new Map(), workflows: new Map(), usuarioAtivo: true, segurarEmpresa: null };
function chamadoNaOrigem(numero, dados = {}) {
  origem.chamados.set(numero, { aberto: true, comResp: false, posJade: 0, posOutros: 0, ativas: [ETAPA_JADE], ...dados });
}
// Etapa em que o chamado espera a Jaade (ITSM-02 ajustado em 2026-11-24; antes era a ATV-02).
const ETAPA_JADE = 'ATV-JAADE';
function elegivel(c, etapa) {
  return c.aberto && c.ativas.includes(etapa) && !c.comResp && c.posJade + c.posOutros === 0;
}
// Chaves Antigo/Novo: aqui sempre Antigo, sem abrir o banco real (os dois caminhos: tests/chaves-rotinas.test.js).
{ const f = require.resolve('../../IAHUB/backend/central-apis/chaves'); require.cache[f] = { id: f, filename: f, loaded: true, exports: { ROTINAS: [], novo: () => false, modoAtual: () => 'antigo', apiDoCaminho: () => '', usar: (_r, c) => c.antigo() } }; }
stub('../backend/services/agente-local-service', {
  async executarSelectNaFonte(_empresaId, _fonteId, { sql, params }) {
    (origem.sqls ||= []).push(sql);
    // SoftExpert lento para uma empresa: segura a leitura dela até soltar.
    if (origem.segurarEmpresa?.empresaId === _empresaId) await origem.segurarEmpresa.promessa;
    if (sql.includes('FROM DYNSERVICOS')) {
      if (origem.servicosErro) throw new Error(origem.servicosErro);
      assert.match(sql, /FGENABLED = 1/);
      return (origem.servicos || []).map(s => typeof s === 'string' ? { SERVICO: s, PRODUTO: 'Protheus' } : { SERVICO: s.nome, PRODUTO: s.produto });
    }
    if (sql.includes('FROM ADUSER')) {
      return params.cdUser === '995' ? [{ CDUSER: 995, NMUSER: 'Jaade', IDUSER: '10677535000155', FGUSERENABLED: origem.usuarioAtivo ? 1 : 0 }] : [];
    }
    // Workflow da Jaade (ITSM-02-I.A-P.A) já aberto para o chamado, pelo título.
    if (sql.includes('ATV01_EXECUTADA')) {
      assert.equal(params.processo, 'ITSM-02-I.A-P.A');
      const w = [...origem.workflows.values()].find(x => x.titulo === params.titulo);
      return w ? [{ IDPROCESS: w.id, ATV01_ATIVA: w.statusAtividade !== undefined ? Number(w.statusAtividade === 2) : Number(w.atv01Ativa), ATV01_EXECUTADA: w.statusAtividade !== undefined ? Number(w.statusAtividade === 3) : Number(!w.atv01Ativa) }] : [];
    }
    if (sql.includes('LEFT JOIN WFSTRUCT')) {
      const c = origem.chamados.get(params.numero);
      if (!c) return [];
      const base = { MODELO_PA: 'ITSM-02', PA_EXECUTADA: Number(!!c.paExecutada), TEXTO4_PA: c.texto4, PROC_STATUS: c.aberto ? 1 : 2, COM_RESP: c.comResp ? 1 : 0, POS_JADE: c.posJade, POS_OUTROS: c.posOutros,
        CAB_EMPRESA: 'APROSOJA', CAB_COLABORADOR: 'kelvyn.ramos@aprosoja.com.br', CAB_ASSUNTO: 'API de solicitacao de compras',
        CAB_EMAIL: 'kelvyn.ramos@aprosoja.com.br', CAB_EMAIL_COPIA: 'emailCopia' in c ? c.emailCopia : 'ti@aprosoja.com.br; compras@aprosoja.com.br' };
      return (c.ativas.length ? c.ativas : [null]).map(a => ({ ...base, ATIVA: a }));
    }
    // Canal (TEXTO77) dos chamados, para a conferência das aberturas incertas (18/12/2026).
    if (sql.includes('MAX(D.TEXTO77)')) {
      if (origem.canaisErro) throw new Error(origem.canaisErro);
      return Object.values(params).filter(n => origem.chamados.has(n)).map(n => ({ NUM: n, CANAL: origem.chamados.get(n).canal ?? null }));
    }
    // Conferência de uma abertura pela reconciliação (critério único de conclusão).
    if (sql.includes('AS FORM_IDPROCESS')) {
      if (origem.conferirErro) throw new Error(origem.conferirErro);
      const c = (origem.conferencias || {})[params.protocolo];
      return c ? [c] : [];
    }
    // A etapa vem da própria consulta: o teste comprova o que é lido no SoftExpert.
    const etapa = (sql.match(/S.IDSTRUCT = '([^']+)'/) || [])[1];
    const lista = [...origem.chamados].filter(([, c]) => elegivel(c, etapa)).map(([n]) => n);
    const linhas = (params.numero ? lista.filter(n => n === params.numero) : lista);
    // Seleção detalhada do PA: canal (TEXTO77) e referência da integração na mesma leitura.
    // origem.semDetalhe simula uma origem que não informa essas colunas.
    if (sql.includes(' AS CANAL') && !origem.semDetalhe) {
      // REF como a consulta real devolve: só os 12 caracteres depois da última marca.
      return linhas.map(n => ({ NUM: n, CANAL: origem.chamados.get(n).canal ?? null, REF: origem.chamados.get(n).referencia?.replace(/^IAS-/, '') ?? null }));
    }
    return linhas.map(n => ({ NUM: n }));
  },
});
stub('../backend/services/import/historical-import-service', {
  async atualizarChamadosPorIds(_e, _f, numeros) { return { erros: [], atualizados: numeros.map(n => ({ numero: n })) }; },
});
stub('../backend/services/radar-service', {
  iniciarAnalise(_e, chamadoId) { return { atendimento: { id: `at-${chamadoId}` } }; },
});
// Parâmetros por Empresa do IAHub (token do IA Talk): nunca o iahub-platform.db real.
const parametrosTeste = { 'iatalk.envio.token': 'tk_live_tokenDeTesteDaJaade0000', 'iatalk.envio.canal': '' };
stub('../../IAHUB/backend/parametros/store', { valores: () => ({ ...parametrosTeste }) });

// Anexos da origem que não chegaram ao atendimento (aviso de arquivos não lidos).
let anexosNaoCopiadosTeste = [];
stub('../backend/services/anexos-softexpert-service', { async sincronizarAnexosParaAtendimento() { return []; }, async anexosNaoCopiados() { return anexosNaoCopiadosTeste; } });
const turnos = [];
const simultaneos = { agora: 0, maximo: 0 };
stub('../backend/services/investigacao-service', {
  async processarTurno(empresaId, atendimentoId, opts) {
    turnos.push({ atendimentoId, opts });
    simultaneos.agora++;
    simultaneos.maximo = Math.max(simultaneos.maximo, simultaneos.agora);
    await new Promise(r => setTimeout(r, 15));
    simultaneos.agora--;
    return { id: `msg-${atendimentoId}`, papel: 'assistant', conteudo: 'Análise técnica: verificar parâmetro MV_XYZ.', diagnostico: {} };
  },
});
stub('../backend/services/ai-config-service', { resolverKeysEOrdem() { return { keys: {}, cfg: {} }; } });
let respostasIA = [];
const chamadasIA = [];
// Conferência independente do status: por padrão concorda com a última decisão
// escrita; `conferenciaStatus` força uma leitura (ex.: 'orientacao' sempre).
let conferenciaStatus = null;
let conferenciaSolicitaRetorno = null;
let ultimaDecisao = null;
const conferencias = [];
stub('../backend/services/ai-provider-client', {
  async chamarIA(...args) {
    if (String(args[2]).startsWith('Você confere o tipo')) {
      conferencias.push(args[3]);
      const tipo = conferenciaStatus || (ultimaDecisao === 'devolver' ? 'pedido_evidencias' : 'orientacao');
      const solicita = Array.isArray(conferenciaSolicitaRetorno) ? conferenciaSolicitaRetorno.shift() : conferenciaSolicitaRetorno;
      return { texto: JSON.stringify({ tipo, solicita_retorno: solicita ?? (tipo === 'pedido_evidencias'), motivo: 'leitura do teste' }), provider: 'teste', model: 'conferencia' };
    }
    chamadasIA.push(args);
    // Função = resposta escolhida pelo conteúdo do prompt (ordem da fila não importa).
    const r = typeof respostasIA === 'function' ? respostasIA(JSON.stringify(args)) : respostasIA.length ? respostasIA.shift() : null;
    if (!r) throw new Error('IA sem resposta programada');
    if (typeof r === 'object') ultimaDecisao = r.decisao;
    return { texto: typeof r === 'string' ? r : JSON.stringify({ novoUsuario: null, ...r }), provider: 'teste', model: 'teste' };
  },
});

// Contrato de escrita com a Jaade (995) autorizada; mapearCampos é o real.
const retornoConfigReal = require('../backend/services/retorno-softexpert-config');
const CONTRATO = {
  mainEntityId: 'itsm', childRelationshipId: 'relagridregistr',
  campos: {
    DESCRICAO: { id: 'descricao', tipo: 'texto' },
    SITUACAOCHAMADO: { id: 'situacaochamado', tipo: 'texto', opcoes: [{ valor: 'Primeiro Atendimento', rotulo: 'Primeiro Atendimento' }] },
    TIPOPOSICIONAME: { id: 'tipoposicioname', tipo: 'texto', opcoes: [{ valor: 'N', rotulo: 'N' }] },
    AGUARDANRETORNO: { id: 'aguardanretorno', tipo: 'texto', opcoes: [{ valor: 'RETORNO - ATENDENTE', rotulo: 'Atendente' }] },
    HORAINI: { id: 'horaini', tipo: 'hora' }, HORAFIM: { id: 'horafim', tipo: 'hora' }, HORAINT: { id: 'horaint', tipo: 'hora' },
    HORAINICONV: { id: 'horainiconv', tipo: 'decimal' }, HORAFIMCONV: { id: 'horafimconv', tipo: 'decimal' },
    HORAINTCONV: { id: 'horaintconv', tipo: 'decimal' }, HORATOTALNUM: { id: 'horatotalnum', tipo: 'decimal' },
  },
};
let contratoDisponivel = true;
retornoConfigReal.resolver = ({ consultor }) => (contratoDisponivel && consultor.idSoftexpert === '995'
  ? { disponivel: true, contrato: CONTRATO, transporte: { origem: 'https://se.teste', apiKey: 'x', authorizationMode: 'bearer', encoding: 'latin1' }, userId: '10677535000155' }
  : { disponivel: false, motivo: 'analista sem autorização' });

// Envio SOAP simulado sobre o cliente real (os XMLs são montados de verdade).
const soapReal = require('../backend/services/softexpert-soap-client');
const envios = [];
let comportamentoEnvio = 'ok';
// O auxiliar apenas notifica. Só a chamada seguinte movimenta o original.
soapReal.enviarOperacao = async ({ xml, operacao }) => {
  envios.push({ operacao, xml });
  if (comportamentoEnvio === 'recusa') return { Status: 'FAILURE', Code: '0', Detail: 'campo obrigatório' };
  let recordId;
  if (operacao === 'newWorkflowEditData') {
    const titulo = /<urn:WorkflowTitle>([^<]+)</.exec(xml)[1];
    const numero = /PA do chamado (\d+)/.exec(titulo)[1];
    const status = /<urn:EntityAttributeID>texto4<\/urn:EntityAttributeID><urn:EntityAttributeValue>([^<]+)</.exec(xml)[1];
    recordId = `WFJ-${numero}`;
    origem.workflows.set(recordId, { id: recordId, titulo, numero, status, atv01Ativa: true });
  } else {
    const workflowId = /<urn:WorkflowID>([^<]+)</.exec(xml)[1];
    if (operacao === 'newChildEntityRecord') {
      const c = origem.chamados.get(workflowId);
      c.posJade++;
      c.texto4 = /texto4<\/urn:EntityAttributeID><urn:EntityAttributeValue>([^<]+)/.exec(xml)[1];
    }
    if (operacao === 'executeActivity') {
      const w = origem.workflows.get(workflowId);
      if (w) {
        w.atv01Ativa = false;
        origem.aposAuxiliar?.(origem.chamados.get(w.numero));
      } else {
        const c = origem.chamados.get(workflowId);
        assert.equal(origem.workflows.get('WFJ-' + workflowId).atv01Ativa, false);
        assert.ok(xml.includes('<urn:ActivityID>ATV-JAADE</urn:ActivityID>'));
        c.paExecutada = true;
        c.ativas = [xml.includes('<urn:ActionSequence>2<') ? 'ATV-06' : 'ATV-03'];
        if (origem.perderRespostaPa) throw new Error('timeout');
      }
    }
  }
  if (comportamentoEnvio === 'cai_depois_de_gravar') throw Object.assign(new Error('timeout'), { resultadoIndeterminado: true });
  return { Status: 'SUCCESS', Code: '1', ...(recordId ? { RecordID: recordId } : {}) };
};

// IA Command simulado: cada aviso por WhatsApp que a Jaade mandaria aos grupos.
process.env.SVC_WHATSAPP_OTP_SECRET = 'segredo-teste';
process.env.IA_COMMAND_INTERNAL_URL = 'http://iacommand.teste';
const whats = [];
let falharWhats = null;
const monitor = [];
// IA Talk simulado (API v1): canais da aplicação, envio e situação de cada mensagem.
const talk = { envios: [], canais: [{ id: 'cn_jaade', nome: 'Avisos', numero_mascarado: '+55 65 9••••-1752', estado: 'conectado', envio_habilitado: true, envio_modo: 'qualquer' }], recusar: new Set(), fora: false };
global.fetch = async (url, opts = {}) => {
  const corpo = opts.body ? JSON.parse(opts.body) : null;
  if (url.includes('/app/ia-talk/api/v1/')) {
    if (talk.fora) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    const resposta = (status, json) => ({ ok: status < 300, status, json: async () => json });
    if (opts.headers?.Authorization !== `Bearer ${parametrosTeste['iatalk.envio.token']}`) return resposta(401, { erro: { codigo: 'nao_autenticado', mensagem: 'Token inválido.' } });
    if (url.endsWith('/canais')) return resposta(200, { itens: talk.canais });
    if (url.endsWith('/mensagens') && opts.method === 'POST') {
      if (talk.recusar.has(corpo.para)) return resposta(403, { erro: { codigo: 'sem_permissao', mensagem: 'Este canal envia só para os números de teste da lista.' } });
      const repetido = talk.envios.find(e => e.chave === opts.headers['Idempotency-Key']);
      if (!repetido) talk.envios.push({ chave: opts.headers['Idempotency-Key'], ...corpo, id: `msg_${talk.envios.length + 1}` });
      return resposta(202, { id: (repetido || talk.envios.at(-1)).id, estado: 'aceita' });
    }
    const id = decodeURIComponent(url.split('/mensagens/')[1] || '');
    return resposta(200, { id, estado: 'entregue', atualizada_em: '2026-11-30T15:00:00.000Z' });
  }
  // Registro no monitor do canal (passos que não enviam): fica separado dos envios.
  if (url.endsWith('/registrar-servico-externo')) {
    monitor.push(corpo);
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  }
  whats.push({ url, corpo, segredo: opts.headers?.['x-servico-externo-secret'] });
  if (falharWhats) return { ok: false, status: 500, json: async () => ({ error: falharWhats }) };
  return { ok: true, status: 200, json: async () => ({ ok: true, total: 2, enviados: 2, falhas: [] }) };
};

const chamadoRepo = require('../backend/repositories/chamado-repository');
chamadoRepo.getChamadoPorNumero = (empresa, numero) => ({ id: `ch-${numero}`, numero, fonteId: getDB().prepare('SELECT id FROM fontes_historicas WHERE empresa_id = ? LIMIT 1').get(empresa)?.id, oidOrigem: `oid-${numero}`, titulo: 'Erro ao gerar pedido', descricao: 'Ao confirmar o pedido aparece erro.' });

const { getDB } = require('../backend/database');
const agenteRepo = require('../backend/repositories/agente-local-repository');
const repo = require('../backend/repositories/jade-pa-repository');
const jade = require('../backend/services/jade-pa-service');
const aviso = require('../backend/services/jade-pa-aviso-service');

const EMPRESA = 1;
const fonte = agenteRepo.criarFonte(EMPRESA, { connectionKey: 'se', nome: 'SE ITSM', sistemaOrigem: 'softexpert', adapter: 'softexpert-sqlserver', ativo: true });
const RESPOSTA_OK = { decisao: 'responder', motivo: 'há descrição e rotina', texto: 'Olá! Em breve seu chamado será direcionado a um atendente. Abaixo segue uma análise preliminar feita pela Jaade.\n- Verifique o parâmetro.\nJade, assistente virtual' };
const DEVOLVER = { decisao: 'devolver', motivo: 'sem anexo e descrição vaga', texto: 'Olá! Para analisarmos, envie o print da tela.\nJade, assistente virtual' };

beforeEach(() => {
  getDB().prepare('DELETE FROM jade_pa_lotes').run();
  getDB().prepare('DELETE FROM jade_pa_execucoes').run();
  getDB().prepare('DELETE FROM jade_pa_config').run();
  origem.perderRespostaPa = false;
  origem.aposAuxiliar = null;
  origem.chamados = new Map();
  origem.workflows = new Map();
  origem.usuarioAtivo = true;
  origem.segurarEmpresa = null;
  origem.canaisErro = null;
  turnos.length = 0;
  envios.length = 0;
  respostasIA = [];
  chamadasIA.length = 0;
  conferencias.length = 0;
  conferenciaStatus = null;
  conferenciaSolicitaRetorno = null;
  ultimaDecisao = null;
  comportamentoEnvio = 'ok';
  contratoDisponivel = true;
  whats.length = 0;
  monitor.length = 0;
  falharWhats = null;
  talk.envios.length = 0;
  talk.recusar.clear();
  talk.fora = false;
  parametrosTeste['iatalk.envio.canal'] = '';
});

// Inicia o job e deixa a contagem vencida, para a próxima leitura do teste rodar já.
async function ligar(dados = {}) {
  await jade.salvarConfig(EMPRESA, fonte.id, { ativo: true, ...dados });
  getDB().prepare('UPDATE jade_pa_config SET proximo_ciclo_em = ?').run(new Date(0).toISOString());
  return jade.getConfig(EMPRESA, fonte.id);
}

// Executar agora não espera a leitura: aguarda o lote avulso terminar.
async function aguardarLeitura() {
  for (let i = 0; i < 200 && repo.loteEmAndamento(EMPRESA, fonte.id); i++) await new Promise(r => setTimeout(r, 10));
}
const execs = () => jade.listarExecucoes(EMPRESA);

// Auxiliares no modo Site: processo filho simulado (definição do job rodando neste processo).
{
  const auxSite = require('../backend/services/jaade-auxiliares');
  auxSite._test.usarFilho(auxSite._test.filhoNoProcesso);
}

// Regra de 18/12/2026: a coleta saiu do ciclo do PA (job próprio, jaade-auxiliares).
// O PA nunca chama a coleta; a tarefa auxiliar coleta quando habilitada e a falha
// de IMAP não vaza nem afeta o PA.
test('Radar coleta fora do PA: o PA nunca coleta e a falha de IMAP fica na tarefa auxiliar', async t => {
  t.after(() => { for (const tabela of ['jobs_concessoes', 'jobs_execucoes']) jobsDb.getDB().prepare(`DELETE FROM ${tabela}`).run(); });
  const radar = require('../backend/services/radar-log-service');
  const aux = require('../backend/services/jaade-auxiliares');
  t.mock.method(radar, 'configuracao', () => ({}));
  const coleta = t.mock.method(radar, 'coletar', async () => { throw new Error('credencial de teste'); });
  const tarefa = aux.tarefa('ia-service.jaade-radar-coleta');
  assert.equal((await ligar()).coletarLogs, false);
  await jade.executarCiclo(EMPRESA, fonte.id);
  assert.deepEqual(aux.listarInstancias(tarefa).map(i => i.instancia), []);
  await ligar({ coletarLogs: true });
  await jade.executarAvulsa(EMPRESA, fonte.id);
  const r = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(coleta.mock.callCount(), 0);
  assert.equal(r.radar, undefined);
  assert.deepEqual(r.erros, []);
  assert.deepEqual(aux.listarInstancias(tarefa).map(i => i.instancia), [`${EMPRESA}:${fonte.id}`]);
  const execucao = await aux.executarNoSite(tarefa, EMPRESA, fonte.id);
  assert.equal(coleta.mock.callCount(), 1);
  assert.equal(execucao.resultado, 'erro');
  const registro = jobsRepo.getExecucao(execucao.execId);
  assert.match(registro.erro, /Falha na coleta de Error.log/);
  assert.doesNotMatch(JSON.stringify(registro), /credencial de teste/);
  assert.equal(envios.length, 0);
});

test('configuração: padrão desligada; valida intervalo, lista e só publica com a Jaade autorizada', async () => {
  const cfg = jade.getConfig(EMPRESA, fonte.id);
  assert.equal(cfg.ativo, false);
  assert.equal(cfg.modo, 'simulacao');
  assert.deepEqual(cfg.somenteChamados, []);
  await assert.rejects(jade.salvarConfig(EMPRESA, fonte.id, { intervaloMinutos: 0 }), { status: 400 });
  await assert.rejects(jade.salvarConfig(EMPRESA, fonte.id, { intervaloMinutos: 61 }), { status: 400 });
  await assert.rejects(jade.salvarConfig(EMPRESA, fonte.id, { somenteChamados: '037100, abc' }), { status: 400 });
  await assert.rejects(jade.salvarConfig(EMPRESA, fonte.id, { modo: 'publicar' }), /usuário da Jaade/);
  origem.usuarioAtivo = false;
  await assert.rejects(jade.salvarConfig(EMPRESA, fonte.id, { modo: 'publicar', usuarioSoftexpert: '995' }), /desabilitado/);
  origem.usuarioAtivo = true;
  contratoDisponivel = false;
  await assert.rejects(jade.salvarConfig(EMPRESA, fonte.id, { modo: 'publicar', usuarioSoftexpert: '995' }), /Escrita no SoftExpert indisponível/);
  contratoDisponivel = true;
  const salvo = await ligar({ modo: 'publicar', usuarioSoftexpert: '995', somenteChamados: '037100; 037100, 037101', intervaloMinutos: 10 });
  assert.equal(salvo.modo, 'publicar');
  assert.deepEqual(salvo.somenteChamados, ['037100', '037101']);
});

test('desligada não roda; ligada em simulação trata cada chamado uma vez e não envia nada', async () => {
  chamadoNaOrigem('037100');
  chamadoNaOrigem('037101');
  assert.equal(await jade.executarCiclo(EMPRESA, fonte.id), null);

  await ligar();
  respostasIA = [RESPOSTA_OK, RESPOSTA_OK];
  const resumo = await jade.executarCiclo(EMPRESA, fonte.id);
  assert.equal(resumo.novos, 2);
  assert.deepEqual(execs().map(e => e.estado), ['simulado', 'simulado']);
  assert.ok(execs().every(e => e.decisao === 'responder' && e.mensagemAnaliseId));
  assert.ok(turnos.every(t => t.opts.automatico === true && t.opts.usuarioId === null));
  assert.ok(turnos.every(t => t.opts.escopoPrimeiroAtendimento === true && t.opts.chamadoIdPa && t.atendimentoId === `at-${t.opts.chamadoIdPa}`));

  const segundo = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(segundo.novos, 0);
  assert.equal(turnos.length, 2);
  assert.equal(envios.length, 0);
});

test('intervalo e trava entre processos', async () => {
  await ligar();
  assert.ok(await jade.executarCiclo(EMPRESA, fonte.id));
  assert.equal(await jade.executarCiclo(EMPRESA, fonte.id), null);
  assert.equal(repo.tentarTravarCiclo(EMPRESA, fonte.id, { travaMs: 60000, forcar: true }), true);
  assert.equal(repo.tentarTravarCiclo(EMPRESA, fonte.id, { travaMs: 60000, forcar: true }), false);
  assert.throws(() => jade.executarAgora(EMPRESA, fonte.id), { status: 409 });
});

test('agendamento multiempresa: empresa lenta não segura as outras e não é disparada de novo', async () => {
  const EMPRESA2 = 2;
  const fonte2 = agenteRepo.criarFonte(EMPRESA2, { connectionKey: 'se2', nome: 'SE ITSM 2', sistemaOrigem: 'softexpert', adapter: 'softexpert-sqlserver', ativo: true });
  await ligar();
  await jade.salvarConfig(EMPRESA2, fonte2.id, { ativo: true });
  getDB().prepare('UPDATE jade_pa_config SET proximo_ciclo_em = ?').run(new Date(0).toISOString());
  let soltar;
  origem.segurarEmpresa = { empresaId: EMPRESA, promessa: new Promise(r => { soltar = r; }) };

  const disparados = jade._test.tick();
  assert.equal(disparados.length, 2);
  for (let i = 0; i < 100 && !jade.getConfig(EMPRESA2, fonte2.id).ultimoCicloEm; i++) await new Promise(r => setTimeout(r, 10));
  assert.ok(jade.getConfig(EMPRESA2, fonte2.id).ultimoCicloEm, 'empresa 2 terminou com a empresa 1 presa');
  assert.equal(jade.getConfig(EMPRESA, fonte.id).ultimoCicloEm, null);
  // Próxima volta do relógio: só a empresa 2 é conferida, e ela não roda antes do horário.
  const fim2 = jade.getConfig(EMPRESA2, fonte2.id).ultimoCicloEm;
  const segunda = jade._test.tick();
  assert.equal(segunda.length, 1, 'empresa 1 em andamento não é disparada de novo');
  await Promise.all(segunda);
  assert.equal(jade.getConfig(EMPRESA2, fonte2.id).ultimoCicloEm, fim2);

  soltar();
  await Promise.all(disparados);
  assert.ok(jade.getConfig(EMPRESA, fonte.id).ultimoCicloEm);
});

test('lotes: leitura que tratou chamado vira lote numerado; leitura vazia não é gravada', async () => {
  await ligar();
  chamadoNaOrigem('037150');
  respostasIA = [RESPOSTA_OK];
  const resumo = await jade.executarCiclo(EMPRESA, fonte.id);
  assert.ok(resumo.loteId);
  assert.equal(resumo.origem, 'agendado');
  assert.equal(resumo.loteGravado, true);
  const painel = jade.getPainel(EMPRESA, fonte.id);
  const lote = painel.lotes.find(l => l.id === resumo.loteId);
  assert.ok(lote.fim);
  assert.equal(lote.chamados.length, 1);
  assert.equal(lote.chamados[0].execucao.numeroChamado, '037150');
  assert.equal(jade.getLote(EMPRESA, fonte.id, lote.id).chamados[0].execucao.numeroChamado, '037150');
  assert.throws(() => jade.getLote(EMPRESA, fonte.id, 0), { status: 404 });
  assert.deepEqual(repo.listarLotes(EMPRESA, 'outra-fonte', { loteId: lote.id }), []);
  assert.throws(() => jade.getLote(EMPRESA + 1, fonte.id, lote.id), { status: 404 });
  assert.equal(lote.chamados[0].situacao, 'ok');
  assert.ok(jade.getAuditoria(EMPRESA, fonte.id, lote.chamados[0].execucaoId).eventos.every(e => e.loteId === resumo.loteId));
  // Cabeçalho da auditoria: texto curto do chamado (título; sem título, breve descrição).
  const getChamadoOriginal = chamadoRepo.getChamado;
  try {
    chamadoRepo.getChamado = (_e, id) => (id === 'ch-037150' ? { id, titulo: ' ', breveDescricao: 'Erro ao gerar pedido' } : null);
    assert.equal(jade.getAuditoria(EMPRESA, fonte.id, lote.chamados[0].execucaoId).descricaoChamado, 'Erro ao gerar pedido');
  } finally {
    chamadoRepo.getChamado = getChamadoOriginal;
  }
  assert.equal(painel.loteEmAndamento, null);

  const vazio = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(vazio.origem, 'agendado');
  assert.equal(vazio.loteGravado, false);
  assert.ok(!jade.getPainel(EMPRESA, fonte.id).lotes.some(l => l.id === vazio.loteId));
});

test('contador do dia: toda leitura conta, a sem chamados também (mesmo sem lote gravado)', async () => {
  await ligar();
  const antes = jade.getConfig(EMPRESA, fonte.id).leiturasHoje;
  chamadoNaOrigem('037155');
  respostasIA = [RESPOSTA_OK];
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  origem.chamados.delete('037155');
  const vazio = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(vazio.elegiveis, 0);
  assert.equal(vazio.loteGravado, false);
  const cfg = jade.getConfig(EMPRESA, fonte.id);
  assert.equal(cfg.leiturasHoje.total, antes.total + 2);
  assert.equal(cfg.leiturasHoje.semChamados, antes.semChamados + 1);
  assert.ok(cfg.leiturasAcumuladas.desde);
  assert.ok(cfg.leiturasAcumuladas.total >= 2);

  // Limpar logs (mesmo por período que não cobre nada) recomeça os dois contadores.
  jade.limparLogs(EMPRESA, fonte.id, { de: '2020-01-01T00:00:00.000Z', ate: '2020-01-02T00:00:00.000Z' });
  const limpo = jade.getConfig(EMPRESA, fonte.id);
  assert.deepEqual(limpo.leiturasHoje, { total: 0, semChamados: 0 });
  assert.equal(limpo.leiturasAcumuladas.total, 0);
  assert.equal(limpo.leiturasAcumuladas.semChamados, 0);
  assert.ok(Date.parse(limpo.leiturasAcumuladas.desde) > Date.parse(cfg.leiturasAcumuladas.desde));

  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.deepEqual(jade.getConfig(EMPRESA, fonte.id).leiturasHoje, { total: 1, semChamados: 1 });
  assert.equal(jade.getConfig(EMPRESA, fonte.id).leiturasAcumuladas.total, 1);
});

test('limpar logs marcados: isola empresa e fonte, mantém lote compartilhado e contadores', async () => {
  await ligar();
  for (const n of ['037161', '037162', '037163']) chamadoNaOrigem(n);
  respostasIA = [RESPOSTA_OK, RESPOSTA_OK, RESPOSTA_OK];
  await jade.executarCiclo(EMPRESA, fonte.id);
  const [a, b, c] = execs().map(e => e.id);
  const outro = repo.registrarDetectado(EMPRESA, 'outra-fonte', '037164');
  const outraEmpresa = repo.registrarDetectado(EMPRESA + 1, fonte.id, '037165');
  const limpar = (execucaoIds, extra) => jade.limparLogs(EMPRESA, fonte.id, { execucaoIds, ...extra });
  for (const ids of [null, [], [null], ['abc']]) assert.throws(() => limpar(ids), { status: 400 });
  assert.throws(() => limpar([a], { tudo: true }), { status: 400 });
  assert.throws(() => limpar([a], { de: '2026-12-01' }), { status: 400 });
  for (const id of [outro, outraEmpresa]) assert.throws(() => limpar([a, id]), { status: 409 });
  const antes = jade.getConfig(EMPRESA, fonte.id);
  const r = limpar([a, b, b]);
  assert.equal(r.chamadosLiberados, 2);
  assert.ok(r.registrosRemovidos > 0);
  assert.equal(r.lotesRemovidos, 0);
  assert.deepEqual(repo.listarLotes(EMPRESA, fonte.id)[0].chamados.map(x => x.execucaoId), [c]);
  assert.deepEqual(jade.getConfig(EMPRESA, fonte.id).ultimoCicloResumo, antes.ultimoCicloResumo);
  assert.equal(repo.listarEventos(EMPRESA, a).length, 0);
  assert.ok(repo.getExecucao(outro) && repo.getExecucao(outraEmpresa));
  assert.throws(() => limpar([a, c]), { status: 409 });
  assert.equal(limpar([c]).lotesRemovidos, 1);
  assert.equal(envios.length, 0);
});

test('limpar logs: período apaga lotes, auditoria e libera o chamado sem retorno no SoftExpert; nada é enviado ao SoftExpert', async () => {
  await ligar();
  chamadoNaOrigem('037160');
  respostasIA = [RESPOSTA_OK];
  const r1 = await jade.executarCiclo(EMPRESA, fonte.id);
  const exec = execs().find(e => e.numeroChamado === '037160');
  const enviosAntes = envios.length;

  // Período que não cobre o lote: nada muda (nem os contadores da última leitura).
  const fora = jade.limparLogs(EMPRESA, fonte.id, { de: '2020-01-01T00:00:00.000Z', ate: '2020-01-02T00:00:00.000Z' });
  assert.deepEqual(fora, { lotesRemovidos: 0, registrosRemovidos: 0, chamadosLiberados: 0 });
  assert.ok(jade.getConfig(EMPRESA, fonte.id).ultimoCicloResumo);

  const hoje = new Date();
  const r = jade.limparLogs(EMPRESA, fonte.id, { de: new Date(hoje.getTime() - 3600000).toISOString(), ate: new Date(hoje.getTime() + 3600000).toISOString() });
  assert.equal(r.lotesRemovidos, 1);
  // Contadores da "Última leitura" saem junto; a data fica para o relógio do job.
  assert.equal(jade.getConfig(EMPRESA, fonte.id).ultimoCicloResumo, null);
  assert.ok(jade.getConfig(EMPRESA, fonte.id).ultimoCicloEm);
  assert.ok(r.registrosRemovidos > 0);
  assert.equal(r.chamadosLiberados, 1);
  const painel = jade.getPainel(EMPRESA, fonte.id);
  assert.ok(!painel.lotes.some(l => l.id === r1.loteId));
  assert.ok(!painel.semLote.some(e => e.id === exec.id));
  assert.equal(repo.getExecucao(exec.id), null);
  // Sem posicionamento no SoftExpert (simulação): volta a ser analisado.
  respostasIA = [RESPOSTA_OK];
  const de = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(de.novos, 1);
  assert.equal(envios.length, enviosAntes);

  assert.throws(() => jade.limparLogs(EMPRESA, fonte.id, { de: 'x', ate: 'y' }), { status: 400 });
  assert.throws(() => jade.limparLogs(EMPRESA, fonte.id, { de: '2026-02-01T00:00:00Z', ate: '2026-01-01T00:00:00Z' }), { status: 400 });
});

test('limpar logs: tudo; bloqueado durante uma leitura', async () => {
  await ligar();
  chamadoNaOrigem('037170');
  respostasIA = [RESPOSTA_OK];
  await jade.executarCiclo(EMPRESA, fonte.id);
  repo.tentarTravarCiclo(EMPRESA, fonte.id, { travaMs: 60000, forcar: true });
  repo.criarLote(EMPRESA, fonte.id, 'manual');
  assert.throws(() => jade.limparLogs(EMPRESA, fonte.id, { tudo: true }), { status: 409 });
  repo.liberarCiclo(EMPRESA, fonte.id, {});
  const r = jade.limparLogs(EMPRESA, fonte.id, { tudo: true });
  assert.ok(r.lotesRemovidos >= 1);
  assert.equal(jade.getConfig(EMPRESA, fonte.id).ultimoCicloResumo, null);
  const painel = jade.getPainel(EMPRESA, fonte.id);
  assert.equal(painel.lotes.length, 0);
  assert.equal(painel.semLote.length, 0);
  assert.ok(!execs().some(e => e.numeroChamado === '037170'));
});

test('limpar tudo apaga tudo (inclusive "devolvendo"); chamado com retorno da Jaade no SoftExpert não volta', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
  chamadoNaOrigem('037190');
  chamadoNaOrigem('037191');
  respostasIA = [RESPOSTA_OK, RESPOSTA_OK];
  await jade.executarCiclo(EMPRESA, fonte.id);
  const devolvendo = execs().find(e => e.numeroChamado === '037191');
  repo.atualizar(devolvendo.id, { estado: 'devolvendo' });
  const enviosAntes = envios.length;
  const r = jade.limparLogs(EMPRESA, fonte.id, { tudo: true });
  assert.equal(r.chamadosLiberados, 2);
  assert.equal(execs().length, 0);
  const painel = jade.getPainel(EMPRESA, fonte.id);
  assert.equal(painel.lotes.length + painel.semLote.length, 0);
  // Os dois já têm o posicionamento da Jaade na grade: não são elegíveis, não voltam.
  const depois = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(depois.novos, 0);
  assert.equal(execs().length, 0);
  assert.ok(envios.length >= enviosAntes);
});

test('contador: iniciar o job conta o intervalo inteiro; após a leitura agenda +intervalo; mudar o intervalo recomeça', async () => {
  const iniciada = await jade.salvarConfig(EMPRESA, fonte.id, { ativo: true, intervaloMinutos: 5 });
  assert.ok(Math.abs(Date.parse(iniciada.proximoCicloEm) - (Date.now() + 5 * 60000)) < 2000);
  assert.equal(await jade.executarCiclo(EMPRESA, fonte.id), null);
  getDB().prepare('UPDATE jade_pa_config SET proximo_ciclo_em = ?').run(new Date(0).toISOString());
  const antes = Date.now();
  await jade.executarCiclo(EMPRESA, fonte.id);
  const depois = jade.getConfig(EMPRESA, fonte.id);
  assert.ok(Date.parse(depois.proximoCicloEm) >= antes + 5 * 60000 - 1000);
  assert.equal(await jade.executarCiclo(EMPRESA, fonte.id), null);
  const mudou = await jade.salvarConfig(EMPRESA, fonte.id, { intervaloMinutos: 10 });
  const esperado = Date.now() + 10 * 60000;
  assert.ok(Math.abs(Date.parse(mudou.proximoCicloEm) - esperado) < 2000);
  const igual = await jade.salvarConfig(EMPRESA, fonte.id, { limiteDiario: 50 });
  assert.equal(igual.proximoCicloEm, mudou.proximoCicloEm);
});

test('Executar agora: leitura única mesmo com o job parado; lote sempre gravado; não mexe na contagem', async () => {
  await jade.salvarConfig(EMPRESA, fonte.id, { ativo: false });
  chamadoNaOrigem('037180');
  respostasIA = [RESPOSTA_OK];
  const r = jade.executarAgora(EMPRESA, fonte.id);
  assert.equal(r.iniciado, true);
  assert.ok(r.loteId);
  assert.throws(() => jade.executarAgora(EMPRESA, fonte.id), { status: 409 });
  await aguardarLeitura();
  assert.equal(execs().find(e => e.numeroChamado === '037180').estado, 'simulado');
  const cfg = jade.getConfig(EMPRESA, fonte.id);
  assert.equal(cfg.ativo, false);
  assert.equal(cfg.ultimoCicloResumo.origem, 'manual');

  // Nada novo: o lote do botão fica gravado mesmo vazio; a contagem do job não muda.
  await ligar();
  const marcado = new Date(Date.now() + 3 * 60000).toISOString();
  getDB().prepare('UPDATE jade_pa_config SET proximo_ciclo_em = ?').run(marcado);
  const vazio = jade.executarAgora(EMPRESA, fonte.id);
  await aguardarLeitura();
  const lote = jade.getPainel(EMPRESA, fonte.id).lotes.find(l => l.id === vazio.loteId);
  assert.ok(lote);
  assert.equal(lote.origem, 'manual');
  assert.equal(lote.chamados.length, 0);
  assert.equal(jade.getConfig(EMPRESA, fonte.id).proximoCicloEm, marcado);
});

test('limite diário', async () => {
  await ligar({ limiteDiario: 1 });
  chamadoNaOrigem('037200');
  chamadoNaOrigem('037201');
  respostasIA = [RESPOSTA_OK];
  const resumo = await jade.executarCiclo(EMPRESA, fonte.id);
  assert.equal(resumo.novos, 1);
  assert.equal(resumo.limiteAtingido, true);
});

test('uma leitura trata todos os chamados da fila, no máximo N ao mesmo tempo', async () => {
  await ligar({ processamentosSimultaneos: 2, limiteDiario: 0 });
  const numeros = ['037220', '037221', '037222', '037223', '037224'];
  numeros.forEach(n => chamadoNaOrigem(n));
  respostasIA = numeros.map(() => RESPOSTA_OK);
  simultaneos.maximo = 0;
  const resumo = await jade.executarCiclo(EMPRESA, fonte.id);
  assert.equal(resumo.processados.length, 5);
  assert.equal(simultaneos.maximo, 2);
  assert.equal(typeof resumo.duracaoMs, 'number');
  assert.equal(resumo.encavalou, false);
  assert.throws(() => repo.salvarConfig(EMPRESA, fonte.id, { processamentosSimultaneos: 11 }));
});

test('limite diário 0 = sem limite; acima de 1.000.000 é recusado', async () => {
  await ligar({ limiteDiario: 0 });
  chamadoNaOrigem('037210');
  chamadoNaOrigem('037211');
  respostasIA = [RESPOSTA_OK, RESPOSTA_OK];
  const resumo = await jade.executarCiclo(EMPRESA, fonte.id);
  assert.equal(resumo.novos, 2);
  assert.ok(!resumo.limiteAtingido);
  assert.equal(repo.salvarConfig(EMPRESA, fonte.id, { limiteDiario: 1000000 }).limiteDiario, 1000000);
  assert.throws(() => repo.salvarConfig(EMPRESA, fonte.id, { limiteDiario: 1000001 }));
});

test('lista de chamados permitidos: só o chamado de teste é tratado e enviado', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995', somenteChamados: '037250' });
  chamadoNaOrigem('037250');
  chamadoNaOrigem('037251');
  respostasIA = [RESPOSTA_OK];
  const resumo = await jade.executarCiclo(EMPRESA, fonte.id);
  assert.equal(resumo.elegiveis, 1);
  assert.deepEqual(execs().map(e => e.numeroChamado), ['037250']);
  assert.ok(envios.every(e => e.xml.includes('037250')));
  assert.equal(origem.chamados.get('037251').posJade, 0);
});

test('só lê chamados em "ATV-JAADE" (ATV-02 não entra mais)', async () => {
  await ligar();
  chamadoNaOrigem('037310');
  chamadoNaOrigem('037311', { ativas: ['ATV-02'] });
  respostasIA = [RESPOSTA_OK];
  const resumo = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(resumo.elegiveis, 1);
  assert.deepEqual(execs().map(e => e.numeroChamado), ['037310']);
});

test('chamado que saiu de "ATV-JAADE" antes da análise é descartado', async () => {
  await ligar();
  chamadoNaOrigem('037312');
  repo.registrarDetectado(EMPRESA, fonte.id, '037312');
  origem.chamados.get('037312').ativas = ['ATV-02'];
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(execs()[0].estado, 'descartado');
  assert.equal(turnos.length, 0);
});

test('triagem atuou antes da Jaade: descartado sem análise', async () => {
  await ligar();
  chamadoNaOrigem('037300');
  repo.registrarDetectado(EMPRESA, fonte.id, '037300');
  origem.chamados.get('037300').comResp = true;
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(execs()[0].estado, 'descartado');
  assert.equal(turnos.length, 0);
});

test('pedido de informação desligado não é publicado; ligado mantém devolver', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995', devolucaoAtiva: false });
  chamadoNaOrigem('037400');
  respostasIA = [DEVOLVER];
  await jade.executarCiclo(EMPRESA, fonte.id);
  assert.equal(execs()[0].estado, 'detectado');
  assert.match(execs()[0].ultimoErro, /Pedido de informação desativado/);
  assert.equal(envios.length, 0);

  getDB().prepare('DELETE FROM jade_pa_execucoes').run();
  await ligar({ devolucaoAtiva: true });
  respostasIA = [DEVOLVER];
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(execs()[0].decisao, 'devolver');
});

test('orientação e pedido de evidências preservam a decisão da IA e o contexto de cada caso', async () => {
  const abertura = 'Olá! Em breve seu chamado será direcionado a um atendente. Enquanto isso, segue abaixo uma análise preliminar feita pela atendente de IA Jaade.';
  respostasIA = [
    { decisao: 'responder', motivo: 'há contexto', texto: `${abertura}\nConfira o parâmetro MV_TESTE e repita o teste em homologação.\nJaade, atendente de IA` },
    { decisao: 'devolver', motivo: 'faltam evidências', texto: `${abertura}\nInforme a mensagem exibida na aprovação para identificarmos a falha.\nJaade, atendente de IA` },
  ];
  const orientacao = await jade.gerarTextoCliente(EMPRESA, { chamado: { numero: '037500', descricao: 'Falha no parâmetro MV_TESTE' }, anexos: [], analise: { conteudo: 'Verificação possível do parâmetro.' } });
  const pedido = await jade.gerarTextoCliente(EMPRESA, { chamado: { numero: '037501', descricao: 'Falha na aprovação' }, anexos: [], analise: { conteudo: 'Mensagem de erro ausente.' } });
  assert.equal(orientacao.decisao, 'responder');
  assert.equal(pedido.decisao, 'devolver');
  // Cada decisão com a sua abertura e o seu fecho (o pedido volta ao cliente: não promete atendente agora).
  assert.ok(orientacao.texto.startsWith(jade.ABERTURA.responder));
  assert.ok(pedido.texto.startsWith(jade.ABERTURA.devolver) && !pedido.texto.includes(abertura));
  assert.ok(orientacao.texto.endsWith(`${jade.FECHO.responder}\nJaade, atendente de IA`));
  assert.ok(pedido.texto.endsWith(`${jade.FECHO.devolver}\nJaade, atendente de IA`));
  assert.match(pedido.texto, /Informe a mensagem exibida na aprovação/);
  assert.match(chamadasIA[0][2], /ORIENTAÇÃO PRELIMINAR/);
  assert.match(chamadasIA[1][2], /PEDIDO DE EVIDÊNCIAS/);
  assert.match(chamadasIA[0][3], /MV_TESTE/);
  assert.match(chamadasIA[1][3], /Falha na aprovação/);
});

test('número de chamado no texto não trava (só aviso); aspas tipográficas são normalizadas', async () => {
  assert.deepEqual(jade.verificarVazamento('Veja o chamado 036999.', '037500'), ['cita o chamado 036999']);
  assert.deepEqual(jade.verificarVazamento('Seu chamado 037500 está em análise.', '037500'), []);
  assert.equal(jade.normalizarTextoSoftExpert('A “mensagem” – ok… • item ✅'), 'A "mensagem" - ok... - item');
  assert.equal(jade.normalizarTextoSoftExpert('## ANÁLISE\n**Causa** e `MV_X`\n\n\n\n* item'), 'ANÁLISE\nCausa e MV_X\n\n- item');

  await ligar();
  chamadoNaOrigem('037500');
  respostasIA = [{ ...RESPOSTA_OK, texto: 'Igual ao chamado 036999.' }, RESPOSTA_OK];
  await jade.executarCiclo(EMPRESA, fonte.id);
  assert.equal(execs()[0].estado, 'simulado');

  getDB().prepare('DELETE FROM jade_pa_execucoes').run();
  // Regra do usuário (2026-12-16): mesmo insistindo no número, a 1ª versão segue; fica o aviso.
  respostasIA = [{ ...RESPOSTA_OK, texto: 'Igual ao chamado 036999.' }, { ...RESPOSTA_OK, texto: 'Veja o 036998.' }];
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(execs()[0].estado, 'simulado');
  assert.match(execs()[0].textoCliente, /Igual ao chamado 036999\./);
  const retorno = jade.getAuditoria(EMPRESA, fonte.id, execs()[0].id).eventos.find(e => e.etapa === 'retorno');
  assert.deepEqual(retorno.detalhes.avisosNumeros, ['cita o chamado 036999']);
});

test('citação automática permanece suspensa mesmo quando há referência selecionada', async () => {
  await ligar();
  respostasIA = [{ ...RESPOSTA_OK, texto: 'No chamado 036900 houve um caso possivelmente semelhante; confira as condições.' }, { ...RESPOSTA_OK, texto: 'No chamado 036900 houve um caso possivelmente semelhante; confira as condições.' }];
  const dados = { chamado: { numero: '037500' }, anexos: [], analise: { conteudo: 'Análise preliminar' }, referencias: [{ numero: '036900', trechoAtual: 'erro específico', trechoCandidato: 'erro específico' }] };
  // O servidor não acrescenta o bloco de referências; o número escrito pela IA só vira aviso.
  const gerado = await jade.gerarTextoCliente(EMPRESA, dados);
  assert.ok(!/Encontramos outros chamados seus/.test(gerado.texto));
  assert.deepEqual(gerado.referenciasSelecionadas, []);
  assert.deepEqual(gerado.avisosNumeros, ['cita o chamado 036900']);
  // Link que não veio da pesquisa continua recusado.
  respostasIA = [{ ...RESPOSTA_OK, texto: 'Consulte https://exemplo.test/x.' }, { ...RESPOSTA_OK, texto: 'Consulte https://exemplo.test/x.' }];
  await assert.rejects(jade.gerarTextoCliente(EMPRESA, dados), /link que não veio da pesquisa/);
});

test('simulação fictícia permite à IA selecionar pistas e monta somente números autorizados', async () => {
  const dados = { chamado: { numero: '037500', descricao: 'Falha fictícia no faturamento' }, anexos: [], analise: { conteudo: 'Avaliar configuração do faturamento.' }, referencias: [{ numero: '036900', trechoAtual: 'Falha no faturamento', trechoCandidato: 'Falha no faturamento', trechoProcedimento: 'Revisar configuração em homologação' }] };
  respostasIA = [{ ...RESPOSTA_OK, texto: 'Confira a configuração em homologação e repita o teste.', indicesReferencias: [0] }];
  const r = await jade.gerarTextoCliente(EMPRESA, dados, { simularReferencias: true });
  assert.match(r.texto, /situações semelhantes[\s\S]*\n\n036900$/);
  assert.deepEqual(r.referenciasSelecionadas, ['036900']);
  assert.doesNotMatch(chamadasIA.at(-1)[3], /036900/);
  assert.match(chamadasIA.at(-1)[3], /Índice 0/);
  respostasIA = [{ ...RESPOSTA_OK, texto: 'Confira a configuração.', indicesReferencias: [1] }, { ...RESPOSTA_OK, texto: 'Confira a configuração.', indicesReferencias: [1] }];
  await assert.rejects(jade.gerarTextoCliente(EMPRESA, dados, { simularReferencias: true }), /seleção de referências inválida/);
});

test('ciclo de PA não cita referência e bloqueia retorno antigo com referências mesmo autorizadas', async () => {
  const auditoria = require('../backend/repositories/investigacao-execucao-repository');
  const orig = { identidade: chamadoRepo.identidadeConfirmadaPa, obter: chamadoRepo.obterCandidatosPorIds, numero: chamadoRepo.getChamadoPorNumero, execucoes: auditoria.listarPorAtendimento };
  const candidato = { chamado: { id: 'ch-036900', numero: '036900', descricao: 'Ao confirmar o pedido aparece erro.' }, posicionamentos: [] };
  const avaliacaoIa = { relevancia: 'mesmo_problema', trechoAtual: 'Ao confirmar o pedido aparece erro', origemAtual: { tipo: 'chamado', campo: 'descricao' }, trechoCandidato: 'Ao confirmar o pedido aparece erro', origemCandidato: { tipo: 'chamado', campo: 'descricao' } };
  try {
    chamadoRepo.identidadeConfirmadaPa = () => true;
    chamadoRepo.obterCandidatosPorIds = (_e, _id, _ids, opts) => opts.escopo === 'cliente_pa' ? [candidato] : [];
    chamadoRepo.getChamadoPorNumero = (e, n, ...resto) => n === '036900' ? candidato.chamado : orig.numero(e, n, ...resto);
    auditoria.listarPorAtendimento = (_e, at) => [{ mensagemId: `msg-${at}`, manifesto: { pesquisaExterna: { baseConhecimento: { selecionados: [{ chamadoId: candidato.chamado.id, numero: '036900', avaliacaoIa }] } } } }];
    await ligar({ modo: 'simulacao' });
    chamadoNaOrigem('037502');
    respostasIA = [{ ...RESPOSTA_OK, texto: 'Confira a configuração e repita o teste.', indicesReferencias: [0] }];
    await jade.executarCiclo(EMPRESA, fonte.id);
    assert.doesNotMatch(execs()[0].textoCliente, /036900|Referências para consulta/);
    assert.doesNotMatch(chamadasIA.at(-1)[2], /indicesReferencias/);
    assert.equal(envios.length, 0);
    repo.atualizar(execs()[0].id, { estado: 'pronto', textoCliente: 'Confira a configuração.\n\nReferências para consulta: 036900' });
    await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
    await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
    assert.equal(execs()[0].estado, 'falha');
    assert.match(execs()[0].ultimoErro, /suspensa/);
    assert.equal(envios.length, 0);
    const rodapeNovo = jade.simularReferenciasNoRodape('Confira a configuração.', '037502', [{ numero: '036900' }], [0]);
    repo.atualizar(execs()[0].id, { estado: 'pronto', textoCliente: rodapeNovo, ultimoErro: null, alerta: false });
    await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
    assert.equal(execs()[0].estado, 'falha');
    assert.match(execs()[0].ultimoErro, /suspensa/);
    assert.equal(envios.length, 0);
    repo.atualizar(execs()[0].id, { estado: 'pronto', textoCliente: 'Confira a configuração e repita o teste.', ultimoErro: null, alerta: false });
    await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
    assert.equal(execs()[0].estado, 'devolvido');
    assert.deepEqual(envios.map(e => e.operacao), ['newChildEntityRecord', 'newWorkflowEditData', 'executeActivity', 'executeActivity']);
    chamadoNaOrigem('037503');
    respostasIA = [{ ...RESPOSTA_OK, texto: 'Confira a configuração.', indicesReferencias: [0] }];
    await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
    const novo = execs().find(e => e.numeroChamado === '037503');
    assert.equal(novo.estado, 'devolvido');
    assert.doesNotMatch(novo.textoCliente, /036900|Referências para consulta/);
  } finally {
    chamadoRepo.identidadeConfirmadaPa = orig.identidade; chamadoRepo.obterCandidatosPorIds = orig.obter;
    chamadoRepo.getChamadoPorNumero = orig.numero; auditoria.listarPorAtendimento = orig.execucoes;
  }
});

test('simulação fictícia recusa texto com menção interna e registra retorno seguro sem envio', async () => {
  await ligar({ modo: 'simulacao' });
  chamadoNaOrigem('037501');
  const textoSeguro = 'Olá! Verifique a configuração do parâmetro MV_XYZ e teste novamente em homologação. Se o erro persistir, informe a mensagem exibida. Jaade, atendente de IA';
  respostasIA = [{ ...RESPOSTA_OK, texto: 'Segundo a base histórica, ajuste o parâmetro.' }, { ...RESPOSTA_OK, texto: textoSeguro }];
  await jade.executarCiclo(EMPRESA, fonte.id);
  const exec = execs()[0];
  assert.equal(exec.estado, 'simulado');
  // A versão segura é a gravada, com a abertura e o fecho da orientação garantidos pelo servidor.
  assert.equal(exec.textoCliente, jade.padronizarAberturaEFecho(textoSeguro, 'responder'));
  assert.ok(exec.textoCliente.includes('Verifique a configuração do parâmetro MV_XYZ'));
  assert.equal(envios.length, 0);
  const evento = jade.getAuditoria(EMPRESA, fonte.id, exec.id).eventos.find(e => e.etapa === 'retorno');
  assert.equal(evento.situacao, 'aviso');
});

test('3 falhas de geração: falha com alerta e não volta a ser processado', async () => {
  await ligar();
  chamadoNaOrigem('037600');
  for (let i = 0; i < 4; i++) {
    respostasIA = ['sem json', 'sem json'];
    await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  }
  const exec = execs()[0];
  assert.equal(exec.estado, 'falha');
  assert.equal(exec.alerta, true);
  assert.equal(exec.tentativasGeracao, 3);
});

test('orientação com pedido ao cliente é reescrita e nunca publicada enquanto persistir', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
  chamadoNaOrigem('037609');
  conferenciaSolicitaRetorno = true;
  respostasIA = [RESPOSTA_OK, RESPOSTA_OK];
  await jade.executarCiclo(EMPRESA, fonte.id);
  assert.equal(execs()[0].estado, 'detectado');
  assert.equal(envios.length, 0);
  assert.match(execs()[0].ultimoErro, /pedido de retorno ao cliente/);
  assert.equal(conferencias.length, 2);
});

test('orientação mista é reescrita sem refazer a análise e publicada quando corrigida', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
  chamadoNaOrigem('037608');
  conferenciaSolicitaRetorno = [true, false];
  respostasIA = [RESPOSTA_OK, RESPOSTA_OK];
  await jade.executarCiclo(EMPRESA, fonte.id);
  assert.equal(execs()[0].estado, 'devolvido');
  assert.equal(turnos.length, 1);
  assert.equal(conferencias.length, 2);
  assert.match(chamadasIA[1][3], /não faça pedidos de informações ou retorno/);
});

test('texto antigo pendente com pedido não é publicado como respondido', async () => {
  await ligar({ modo: 'simulacao' });
  chamadoNaOrigem('037607');
  respostasIA = [RESPOSTA_OK];
  await jade.executarCiclo(EMPRESA, fonte.id);
  repo.atualizar(execs()[0].id, { estado: 'pronto', textoCliente: 'Confira o parâmetro e envie o log.' });
  conferenciaSolicitaRetorno = true;
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(execs()[0].estado, 'falha');
  assert.match(execs()[0].ultimoErro, /contém pedido ao cliente/);
  assert.equal(envios.length, 0);
});

test('status conferido: texto lido como pedido de evidências com decisão "responder" nunca é gravado; 3 divergências = alerta', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995', devolucaoAtiva: true });
  chamadoNaOrigem('037610');
  // A IA escreve "responder", mas a conferência independente lê pedido de evidências.
  conferenciaStatus = 'pedido_evidencias';
  for (let i = 0; i < 4; i++) {
    respostasIA = [RESPOSTA_OK, RESPOSTA_OK];
    await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  }
  const exec = execs()[0];
  assert.equal(exec.estado, 'falha');
  assert.equal(exec.alerta, true);
  assert.equal(exec.tentativasGeracao, 3);
  assert.equal(envios.length, 0, 'nada vai ao SoftExpert');
  assert.equal(conferencias.length, 6, '2 versões do texto por tentativa');
  assert.match(conferencias[0], /Texto que será enviado ao cliente:/);
  // A 2ª versão é pedida com o aviso da divergência.
  assert.match(chamadasIA[1][3], /ATENÇÃO: a versão anterior foi marcada como "responder", mas o texto foi lido como pedido de evidências/);
  const erro = jade.getAuditoria(EMPRESA, fonte.id, exec.id).eventos.find(e => e.etapa === 'retorno' && e.situacao === 'erro');
  assert.match(erro.resumo, /Status não confirmado: decisão e texto divergiram nas 2 versões \(Versão 2: escrita como orientação, lida como pedido de evidências/);
  assert.equal(aviso.classificar(exec), 'falha');

  // Concordando, grava e registra a conferência na auditoria.
  conferenciaStatus = null;
  chamadoNaOrigem('037611');
  respostasIA = [DEVOLVER];
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  const ok = execs().find(e => e.numeroChamado === '037611');
  assert.equal(ok.estado, 'devolvido');
  assert.equal(ok.decisao, 'devolver');
  const retorno = jade.getAuditoria(EMPRESA, fonte.id, ok.id).eventos.find(e => e.etapa === 'retorno' && e.situacao === 'ok');
  assert.match(retorno.detalhes.conferenciaStatus, /^pedido_evidencias — /);
  assert.match(retorno.resumo, /status: pedido de informação \(IA-INFORMACAO\), conferido$/);
});

test('status conferido: 1ª versão divergente é reescrita na mesma tentativa, sem refazer a análise', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995', devolucaoAtiva: true });
  chamadoNaOrigem('037612');
  // 1ª versão: "responder" com texto de pedido (lido como pedido); 2ª: "devolver" coerente.
  conferenciaStatus = 'pedido_evidencias';
  respostasIA = [RESPOSTA_OK, DEVOLVER];
  await jade.executarCiclo(EMPRESA, fonte.id);
  const exec = execs()[0];
  assert.equal(exec.estado, 'devolvido');
  assert.equal(exec.decisao, 'devolver');
  assert.equal(exec.tentativasGeracao, 1);
  assert.equal(turnos.length, 1, 'análise técnica feita uma vez só');
  assert.ok(envios[0].xml.includes('<urn:EntityAttributeValue>IA-INFORMACAO</urn:EntityAttributeValue>'));
  const retorno = jade.getAuditoria(EMPRESA, fonte.id, exec.id).eventos.find(e => e.etapa === 'retorno');
  assert.equal(retorno.situacao, 'aviso');
  assert.match(retorno.detalhes.recusas[0], /^Versão 1: escrita como orientação, lida como pedido de evidências/);
});

test('publicar: grava na grade como Jaade, com o status IA-RESPONDIDO, zero horas e os valores combinados; o workflow da Jaade leva o mesmo registro', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
  chamadoNaOrigem('037700');
  respostasIA = [{ ...RESPOSTA_OK, texto: 'Olá “cliente”.\nJade, assistente virtual' }];
  await jade.executarCiclo(EMPRESA, fonte.id);
  const exec = execs()[0];
  assert.equal(exec.estado, 'devolvido');
  assert.ok(exec.publicadoEm);
  assert.deepEqual(envios.map(e => e.operacao), ['newChildEntityRecord', 'newWorkflowEditData', 'executeActivity', 'executeActivity']);
  assert.ok(envios[3].xml.includes('<urn:WorkflowID>037700</urn:WorkflowID><urn:ActivityID>ATV-JAADE</urn:ActivityID><urn:ActionSequence>3</urn:ActionSequence>'));
  const { xml } = envios[0];
  assert.match(xml, /<urn:WorkflowID>037700<\/urn:WorkflowID><urn:MainEntityID>itsm</);
  for (const [id, valor] of [['texto4', 'IA-RESPONDIDO'], ['cduserana', '995'], ['analistaj2a', 'Jaade'], ['situacaochamado', 'Primeiro Atendimento'],
    ['tipoposicioname', 'N'], ['aguardanretorno', 'RETORNO - ATENDENTE'], ['horatotalnum', '0'], ['horaintconv', '0']]) {
    assert.ok(xml.includes(`<urn:EntityAttributeID>${id}</urn:EntityAttributeID><urn:EntityAttributeValue>${valor}</urn:EntityAttributeValue>`), `${id}=${valor}`);
  }
  assert.match(xml, /<urn:EntityAttributeID>horaini<\/urn:EntityAttributeID><urn:EntityAttributeValue>\d\d:(00|30)</);
  // Campos que a tela do SoftExpert preenche sozinha: chamado (IDPROCESS) e data/hora da integração.
  assert.ok(xml.includes('<urn:EntityAttributeID>chamado</urn:EntityAttributeID><urn:EntityAttributeValue>037700</urn:EntityAttributeValue>'));
  const agora = new Date(exec.publicadoEm);
  const p2 = (n) => String(n).padStart(2, '0');
  assert.ok(xml.includes(`<urn:EntityAttributeID>dataatual</urn:EntityAttributeID><urn:EntityAttributeValue>${agora.getFullYear()}-${p2(agora.getMonth() + 1)}-${p2(agora.getDate())}</urn:EntityAttributeValue>`));
  assert.match(xml, /<urn:EntityAttributeID>horaatual<\/urn:EntityAttributeID><urn:EntityAttributeValue>([01]\d|2[0-3]):[0-5]\d<\/urn:EntityAttributeValue>/);
  // Cabeçalho do chamado (DYNITSM DP / NMSOLICITANTE / TEXTO31), como a tela copia.
  for (const [id, valor] of [['empresa', 'APROSOJA'], ['colabcliente', 'kelvyn.ramos@aprosoja.com.br'], ['assunto', 'API de solicitacao de compras']]) {
    assert.ok(xml.includes(`<urn:EntityAttributeID>${id}</urn:EntityAttributeID><urn:EntityAttributeValue>${valor}</urn:EntityAttributeValue>`), `${id}=${valor}`);
  }
  assert.ok(xml.includes('Olá &quot;cliente&quot;.'));
  assert.ok(!xml.includes('motivoapontamen'));
  // Workflow da Jaade: processo e formulário fixos, mesmo registro da grade, título com o chamado.
  const abertura = envios[1].xml;
  assert.match(abertura, /<urn:ProcessID>ITSM-02-I\.A-P\.A<\/urn:ProcessID><urn:WorkflowTitle>Jaade - PA do chamado 037700 - \d\d\/\d\d\/\d{4} \d\d:\d\d:\d\d<\/urn:WorkflowTitle><urn:UserID>10677535000155<\/urn:UserID>/);
  assert.match(abertura, /<urn:EntityID>itsm02iapa<\/urn:EntityID>/);
  const atributos = (x) => x.match(/<urn:EntityAttribute>.*?<\/urn:EntityAttribute>/g).filter(a => !/<urn:EntityAttributeID>(dataatual|horaatual|horaini|horafim|horainiconv|horafimconv|email|texto32)</.test(a));
  assert.deepEqual(atributos(abertura), atributos(xml), 'mesmo registro da grade (fora data/hora do instante)');
  // E-mails do chamado (DYNITSM EMAIL / TEXTO32) só no workflow: a grade não tem esses campos.
  assert.ok(abertura.includes('<urn:EntityAttributeID>email</urn:EntityAttributeID><urn:EntityAttributeValue>kelvyn.ramos@aprosoja.com.br</urn:EntityAttributeValue>'));
  assert.ok(abertura.includes('<urn:EntityAttributeID>texto32</urn:EntityAttributeID><urn:EntityAttributeValue>ti@aprosoja.com.br; compras@aprosoja.com.br</urn:EntityAttributeValue>'));
  assert.ok(!/<urn:EntityAttributeID>(email|texto32)</.test(xml));
  assert.match(envios[2].xml, /<urn:WorkflowID>WFJ-037700<\/urn:WorkflowID><urn:ActivityID>ATV-01<\/urn:ActivityID><urn:ActionSequence>1<\/urn:ActionSequence><urn:UserID>10677535000155</);
  const situacao = jade.getAuditoria(EMPRESA, fonte.id, exec.id).eventos.find(e => e.etapa === 'situacao');
  assert.equal(situacao.situacao, 'ok');
  assert.match(situacao.resumo, /Chamado em ATV-03 \(ATV-JAADE acionada com IA-RESPONDIDO\)/);
});

test('envio não confirmado que entrou no SoftExpert: o próximo ciclo reconhece e nunca duplica', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
  chamadoNaOrigem('037800');
  respostasIA = [RESPOSTA_OK];
  comportamentoEnvio = 'cai_depois_de_gravar';
  await jade.executarCiclo(EMPRESA, fonte.id);
  assert.equal(execs()[0].estado, 'publicando');
  comportamentoEnvio = 'ok';
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(execs()[0].estado, 'devolvido');
  assert.equal(envios.filter(e => e.operacao === 'newChildEntityRecord').length, 1);
  assert.equal(origem.chamados.get('037800').posJade, 1);
});

test('recusa da atividade oficial mantém alerta e não repete o auxiliar', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
  chamadoNaOrigem('037803');
  respostasIA = [RESPOSTA_OK];
  const original = soapReal.enviarOperacao;
  soapReal.enviarOperacao = async args => {
    if (!args.xml.includes('<urn:ActivityID>ATV-JAADE<')) return original(args);
    envios.push(args);
    return { Status: 'FAILURE', Code: '-20', Detail: 'Antes de salvar' };
  };
  try {
    await jade.executarCiclo(EMPRESA, fonte.id);
    await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
    assert.equal(execs()[0].estado, 'falha');
    assert.match(execs()[0].ultimoErro, /ATV-JAADE.*Antes de salvar/);
    assert.equal(envios.length, 4);
  } finally { soapReal.enviarOperacao = original; }
});

test('auxiliar confirmado e resposta do chamado perdida: confere sem repetir nenhum envio', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
  chamadoNaOrigem('037801');
  respostasIA = [RESPOSTA_OK];
  origem.perderRespostaPa = true;
  await jade.executarCiclo(EMPRESA, fonte.id);
  assert.equal(execs()[0].estado, 'devolvendo');
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(execs()[0].estado, 'devolvido');
  assert.equal(envios.length, 4);
});

for (const [campo, valor, estado] of [['comResp', true, 'publicado'], ['texto4', 'IA-INFORMACAO', 'falha']]) {
  test('não movimenta se ' + campo + ' mudar após o auxiliar', async () => {
    await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
    chamadoNaOrigem('037802');
    respostasIA = [RESPOSTA_OK];
    origem.aposAuxiliar = c => { c[campo] = valor; };
    await jade.executarCiclo(EMPRESA, fonte.id);
    assert.equal(execs()[0].estado, estado);
    assert.equal(envios.length, 3);
  });
}

test('workflow da Jaade com resposta perdida: o próximo ciclo acha a instância pelo título e nunca abre outra', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
  chamadoNaOrigem('037810');
  respostasIA = [RESPOSTA_OK];
  const original = soapReal.enviarOperacao;
  // A abertura entra no SoftExpert, mas a resposta se perde.
  soapReal.enviarOperacao = async (args) => {
    const r = await original(args);
    if (args.operacao === 'newWorkflowEditData') throw Object.assign(new Error('timeout'), { resultadoIndeterminado: true });
    return r;
  };
  try {
    await jade.executarCiclo(EMPRESA, fonte.id);
  } finally {
    soapReal.enviarOperacao = original;
  }
  assert.equal(execs()[0].estado, 'devolvendo');
  assert.equal(origem.workflows.size, 1);
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(execs()[0].estado, 'devolvido');
  assert.deepEqual(envios.map(e => e.operacao), ['newChildEntityRecord', 'newWorkflowEditData', 'executeActivity', 'executeActivity']);
  assert.equal(origem.workflows.size, 1, 'uma instância só');
  // Execução já feita: nada é reenviado.
  repo.atualizar(execs()[0].id, { estado: 'devolvendo' });
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(envios.length, 4);
  assert.equal(execs()[0].estado, 'devolvido');
});

test('chamado reprocessado: workflow de uma execução anterior não conta, abre um novo e manda o e-mail', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
  chamadoNaOrigem('037830');
  // Workflow antigo do mesmo chamado (processamento anterior, antes de "Limpar log"), já executado.
  origem.workflows.set('WFJ-ANTIGO', { id: 'WFJ-ANTIGO', titulo: 'Jaade - PA do chamado 037830 - 20/11/2026 10:00:00', numero: '037830', status: 'IA-RESPONDIDO', atv01Ativa: false });
  respostasIA = [RESPOSTA_OK];
  await jade.executarCiclo(EMPRESA, fonte.id);
  assert.equal(execs()[0].estado, 'devolvido');
  assert.deepEqual(envios.map(e => e.operacao), ['newChildEntityRecord', 'newWorkflowEditData', 'executeActivity', 'executeActivity']);
  assert.equal(origem.workflows.size, 2, 'abriu um workflow novo');
  assert.match(envios[1].xml, /<urn:WorkflowTitle>Jaade - PA do chamado 037830 - \d\d\/\d\d\/\d{4} \d\d:\d\d:\d\d</);
  assert.doesNotMatch(envios[1].xml, /20\/11\/2026 10:00:00/);
});

test('workflow existente sem ATV-01 ativa ou executada aguarda, sem abrir outra instância', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
  chamadoNaOrigem('037815');
  respostasIA = [RESPOSTA_OK];
  const original = soapReal.enviarOperacao;
  soapReal.enviarOperacao = async (args) => {
    const r = await original(args);
    if (args.operacao === 'newWorkflowEditData') throw new Error('timeout');
    return r;
  };
  try { await jade.executarCiclo(EMPRESA, fonte.id); } finally { soapReal.enviarOperacao = original; }
  const workflow = [...origem.workflows.values()][0];
  for (const status of [1, 0]) {
    workflow.statusAtividade = status;
    await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
    assert.equal(execs()[0].estado, 'devolvendo');
    assert.equal(execs()[0].alerta, true);
    assert.equal(origem.workflows.size, 1);
    assert.equal(envios.filter(e => e.operacao === 'executeActivity').length, 0);
  }
  // A espera é registrada uma vez na auditoria, não a cada ciclo.
  const esperas = jade.getAuditoria(EMPRESA, fonte.id, execs()[0].id).eventos.filter(e => e.etapa === 'workflow' && e.situacao === 'aviso');
  assert.equal(esperas.length, 1);
  workflow.statusAtividade = 2;
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(execs()[0].estado, 'devolvido');
  assert.equal(execs()[0].alerta, false);
  assert.equal(envios.filter(e => e.operacao === 'executeActivity').length, 2);
});

test('workflow da Jaade sem confirmação em 4 horas da gravação: falha, não aciona o SoftExpert e avisa como PA Não Respondido', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
  chamadoNaOrigem('037816');
  // Sobra do fluxo antigo: grade gravada há 5 horas, ainda em "devolvendo".
  repo.registrarDetectado(EMPRESA, fonte.id, '037816');
  repo.atualizar(execs()[0].id, { estado: 'devolvendo', decisao: 'devolver', textoCliente: 'Pedido antigo.', publicadoEm: new Date(Date.now() - 5 * 3600 * 1000).toISOString() });
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  const exec = execs()[0];
  assert.equal(exec.estado, 'falha');
  assert.equal(exec.alerta, true);
  assert.match(exec.ultimoErro, /até 4 horas da gravação/);
  assert.equal(envios.length, 0, 'nada é enviado ao SoftExpert');
  assert.equal(aviso.classificar(exec), 'falha');
  assert.match(aviso.linhaDoChamado(EMPRESA, exec, 'falha'), / — PA gravado, mas NÃO transferido p\/ o cliente\.$/);
});

test('workflow da Jaade recusado 3 vezes: falha com alerta e WhatsApp em "PA Não Respondido"', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
  chamadoNaOrigem('037820');
  respostasIA = [RESPOSTA_OK];
  const original = soapReal.enviarOperacao;
  soapReal.enviarOperacao = async (args) => {
    if (args.operacao !== 'newWorkflowEditData') return original(args);
    envios.push({ operacao: args.operacao, xml: args.xml });
    return { Status: 'FAILURE', Code: '-20', Detail: 'campo inexistente' };
  };
  try {
    for (let i = 0; i < 5; i++) await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  } finally {
    soapReal.enviarOperacao = original;
  }
  const exec = execs()[0];
  assert.equal(exec.estado, 'falha');
  assert.equal(exec.alerta, true);
  assert.equal(exec.tentativasDevolucao, 3);
  assert.equal(envios.filter(e => e.operacao === 'newWorkflowEditData').length, 3);
  assert.ok(!envios.some(e => e.operacao === 'executeActivity'));
  const erros = jade.getAuditoria(EMPRESA, fonte.id, exec.id).eventos.filter(e => e.etapa === 'workflow' && e.situacao === 'erro');
  assert.match(erros[0].resumo, /Tentativa 1\/3: o SoftExpert recusou a abertura do workflow da Jaade — campo inexistente/);
  assert.equal(aviso.classificar(exec), 'falha');
  assert.match(aviso.linhaDoChamado(EMPRESA, exec, 'falha'), / — PA gravado, mas e-mail NÃO enviado p\/ o cliente\.$/);
});

test('SoftExpert recusando 3 vezes: falha com alerta, sem quarta tentativa', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
  chamadoNaOrigem('037900');
  respostasIA = [RESPOSTA_OK];
  comportamentoEnvio = 'recusa';
  for (let i = 0; i < 5; i++) await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  const exec = execs()[0];
  assert.equal(exec.estado, 'falha');
  assert.equal(exec.alerta, true);
  assert.equal(exec.tentativasPublicacao, 3);
  assert.equal(envios.length, 3);
});

test('triagem atua entre a geração e o envio: nada é gravado', async () => {
  await ligar({ modo: 'simulacao' });
  chamadoNaOrigem('038000');
  respostasIA = [RESPOSTA_OK];
  await jade.executarCiclo(EMPRESA, fonte.id);
  repo.atualizar(execs()[0].id, { estado: 'pronto' });
  origem.chamados.get('038000').posOutros = 1;
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(execs()[0].estado, 'descartado');
  assert.equal(envios.length, 0);
});

test('referência não autorizada inserida após geração bloqueia publicação (número de chamado só avisa)', async () => {
  await ligar({ modo: 'simulacao' });
  chamadoNaOrigem('038001');
  respostasIA = [RESPOSTA_OK];
  await jade.executarCiclo(EMPRESA, fonte.id);
  repo.atualizar(execs()[0].id, { estado: 'pronto', textoCliente: 'Consulte https://exemplo.test/fora-da-pesquisa e o chamado 036999.' });
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(execs()[0].estado, 'falha');
  assert.match(execs()[0].ultimoErro, /referência não autorizada/i);
  assert.equal(envios.length, 0);
});

test('pedir informação: grava IA-INFORMACAO na grade e no workflow da Jaade e movimenta a ATV-JAADE pela sequência 2', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995', devolucaoAtiva: true });
  chamadoNaOrigem('038100', { emailCopia: null });
  respostasIA = [DEVOLVER];
  await jade.executarCiclo(EMPRESA, fonte.id);
  const exec = execs()[0];
  assert.equal(exec.estado, 'devolvido');
  assert.ok(exec.devolvidoEm);
  assert.deepEqual(envios.map(e => e.operacao), ['newChildEntityRecord', 'newWorkflowEditData', 'executeActivity', 'executeActivity']);
  for (const { xml } of envios.slice(0, 2)) assert.ok(xml.includes('<urn:EntityAttributeID>texto4</urn:EntityAttributeID><urn:EntityAttributeValue>IA-INFORMACAO</urn:EntityAttributeValue>'));
  // TEXTO32 vazio no chamado (como em 037067/037068): o campo não vai.
  assert.ok(envios[1].xml.includes('<urn:EntityAttributeID>email</urn:EntityAttributeID>'));
  assert.ok(!envios[1].xml.includes('<urn:EntityAttributeID>texto32<'));
  assert.match(envios[2].xml, /<urn:WorkflowID>WFJ-038100<\/urn:WorkflowID><urn:ActivityID>ATV-01</);
  assert.ok(envios[3].xml.includes('<urn:WorkflowID>038100</urn:WorkflowID><urn:ActivityID>ATV-JAADE</urn:ActivityID><urn:ActionSequence>2</urn:ActionSequence>'));
});

test('auditoria: fluxo completo registra cada etapa e o que foi gravado, sem token', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995', devolucaoAtiva: true });
  chamadoNaOrigem('038150');
  respostasIA = [DEVOLVER];
  await jade.executarCiclo(EMPRESA, fonte.id);
  const exec = execs()[0];
  const { execucao, eventos } = jade.getAuditoria(EMPRESA, fonte.id, exec.id);
  assert.equal(execucao.numeroChamado, '038150');
  for (const etapa of ['deteccao', 'importacao', 'anexos', 'analise', 'retorno', 'envio', 'workflow', 'situacao']) {
    assert.ok(eventos.some(e => e.etapa === etapa && e.situacao === 'ok'), `etapa ${etapa} concluída`);
  }
  const envio = eventos.find(e => e.etapa === 'envio' && e.situacao === 'ok');
  assert.equal(envio.detalhes.campos.texto4, 'IA-INFORMACAO');
  assert.equal(envio.detalhes.resposta.Status, 'SUCCESS');
  assert.ok(eventos.find(e => e.etapa === 'retorno').detalhes.texto);
  const workflow = eventos.find(e => e.etapa === 'workflow' && e.situacao === 'ok');
  assert.equal(workflow.detalhes.workflow, 'WFJ-038150');
  assert.equal(workflow.detalhes.atividade, 'ATV-01');
  assert.equal(eventos.find(e => e.etapa === 'workflow' && e.situacao === 'info').detalhes.processo, 'ITSM-02-I.A-P.A');
  const situacao = eventos.find(e => e.etapa === 'situacao');
  assert.match(situacao.resumo, /Chamado em ATV-06 Retorno do Usuário/);
  assert.match(situacao.detalhes.posicionamentoJade, /encontrado na grade/);
  assert.ok(!JSON.stringify(eventos).match(/token|Bearer|soapenv/i));
  assert.throws(() => jade.getAuditoria(EMPRESA + 1, fonte.id, exec.id));
});

test('auditoria: recusa do SoftExpert e falha da IA ficam como erro na etapa certa', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
  chamadoNaOrigem('038160');
  respostasIA = [RESPOSTA_OK];
  comportamentoEnvio = 'recusa';
  await jade.executarCiclo(EMPRESA, fonte.id);
  chamadoNaOrigem('038161');
  respostasIA = [];
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  const porNumero = Object.fromEntries(execs().map(e => [e.numeroChamado, e]));
  const recusado = jade.getAuditoria(EMPRESA, fonte.id, porNumero['038160'].id).eventos.find(e => e.etapa === 'envio');
  assert.equal(recusado.situacao, 'erro');
  assert.match(recusado.resumo, /Tentativa 1\/3: o SoftExpert recusou/);
  assert.ok(recusado.detalhes.campos);
  assert.equal(recusado.detalhes.erroTecnico.operacao, 'newChildEntityRecord');
  const semIa = jade.getAuditoria(EMPRESA, fonte.id, porNumero['038161'].id).eventos.find(e => e.etapa === 'retorno');
  assert.equal(semIa.situacao, 'erro');
  assert.match(semIa.resumo, /IA sem resposta programada/);
  assert.equal(semIa.detalhes.erroTecnico.mensagem, 'IA sem resposta programada');
  assert.equal(semIa.detalhes.erroTecnico.etapa, 'retorno');
  assert.ok(semIa.detalhes.erroTecnico.pilha);
});

test('triagem atuou depois do posicionamento → workflow da Jaade não é aberto', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995', devolucaoAtiva: true });
  chamadoNaOrigem('038200');
  respostasIA = [DEVOLVER];
  comportamentoEnvio = 'ok';
  // Posicionamento entra, mas a triagem assume antes da movimentação.
  const original = soapReal.enviarOperacao;
  soapReal.enviarOperacao = async (args) => {
    const r = await original(args);
    if (args.operacao === 'newChildEntityRecord') origem.chamados.get('038200').comResp = true;
    return r;
  };
  try {
    await jade.executarCiclo(EMPRESA, fonte.id);
  } finally {
    soapReal.enviarOperacao = original;
  }
  const exec = execs()[0];
  assert.equal(exec.estado, 'publicado');
  assert.equal(exec.alerta, false);
  assert.deepEqual(envios.map(e => e.operacao), ['newChildEntityRecord']);
  const ev = jade.getAuditoria(EMPRESA, fonte.id, exec.id).eventos.find(e => e.etapa === 'workflow');
  assert.equal(ev.situacao, 'aviso');
  assert.match(ev.resumo, /a triagem atuou/);
});

test('texto ao cliente: link só da pesquisa; texto escrito para o analista é recusado', () => {
  const lido = 'https://centraldeatendimento.totvs.com/hc/pt-br/articles/123-Artigo';
  assert.deepEqual(jade.verificarVazamento(`Confira o artigo:\n${lido}.`, '037059', [], [lido]), []);
  assert.match(jade.verificarVazamento('Veja https://tdn.totvs.com/pages/inventado', '037059', [], [lido])[0], /link que não veio da pesquisa/);
  assert.match(jade.verificarVazamento('Veja https://tdn.totvs.com/x', '037059')[0], /link que não veio da pesquisa/);
  for (const t of ['Para avançar, peça ao cliente 3 títulos.', 'Você tem alguém do lado do cliente?', 'O cliente informou que o erro começou ontem.']) {
    assert.match(jade.verificarVazamento(t, '037059')[0], /terceira pessoa/, t);
  }
  assert.deepEqual(jade.verificarVazamento('Nos envie 3 títulos e verifique a rotina MATA110.', '037059'), []);
});

test('nome de outro cliente no texto é recusado; palavra comum e o próprio cliente não', () => {
  const clienteRepo = require('../backend/repositories/cliente-repository');
  const { cliente: proprio } = clienteRepo.upsertCliente(EMPRESA, { cnpj: '11111111000111', nome: 'COOPERGRÃOS' });
  clienteRepo.upsertCliente(EMPRESA, { cnpj: '22222222000122', nome: 'BIPAR (BIMETAL)' });
  clienteRepo.upsertCliente(EMPRESA, { cnpj: '33333333000133', nome: 'SETA' });
  clienteRepo.upsertCliente(EMPRESA, { cnpj: '44444444000144', nome: 'Well Tech Empilhadeiras LTDA' });
  const outros = jade.nomesDeOutrosClientes(EMPRESA, proprio.id);
  assert.ok(outros.includes('bipar') && outros.includes('bimetal') && outros.includes('well tech empilhadeiras'));
  assert.ok(!outros.includes('seta') && !outros.includes('coopergraos'));
  assert.deepEqual(jade.verificarVazamento('Clique na seta e confirme. Na Coopergrãos isso ocorre.', '037000', outros), []);
  assert.deepEqual(jade.verificarVazamento('O mesmo ocorreu na Bimetal.', '037000', outros), ['cita outro cliente (bimetal)']);
});

test('texto "pronto" há mais de 4 horas não é enviado', async () => {
  await ligar({ modo: 'simulacao' });
  chamadoNaOrigem('038400');
  respostasIA = [RESPOSTA_OK];
  await jade.executarCiclo(EMPRESA, fonte.id);
  getDB().prepare("UPDATE jade_pa_execucoes SET estado = 'pronto', gerado_em = ? WHERE numero_chamado = '038400'")
    .run(new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString());
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(execs()[0].estado, 'descartado');
  assert.match(execs()[0].motivo, /mais de 4 horas/);
  assert.equal(execs()[0].motivoCodigo, 'texto_vencido');
  assert.equal(envios.length, 0);
});

test('aviso WhatsApp: regra pelo resultado no SoftExpert', () => {
  const c = (dados) => aviso.classificar({ alerta: false, ...dados });
  assert.equal(c({ estado: 'publicado', decisao: 'responder' }), 'sucesso');
  assert.equal(c({ estado: 'devolvido', decisao: 'devolver' }), 'sucesso');
  assert.equal(c({ estado: 'publicado', decisao: 'devolver' }), 'sucesso', 'triagem assumiu antes da devolução');
  assert.equal(c({ estado: 'publicado', decisao: 'devolver', alerta: true }), 'falha', 'gravou, mas não chegou ao Retorno do Usuário');
  assert.equal(c({ estado: 'falha' }), 'falha');
  assert.equal(c({ estado: 'descartado', motivoCodigo: 'texto_vencido' }), 'falha');
  assert.equal(c({ estado: 'descartado', motivoCodigo: 'triagem_atuou' }), 'nenhum');
  assert.equal(c({ estado: 'simulado' }), 'sucesso', 'simulação avisa igual, marcada como teste');
  for (const estado of ['detectado', 'gerando', 'pronto', 'publicando', 'devolvendo']) assert.equal(c({ estado }), null, estado);
});

test('aviso WhatsApp: PA gravado que não chegou ao cliente sai numa frase só, sem código técnico', () => {
  const linha = (dados) => aviso.linhaDoChamado(EMPRESA, { numeroChamado: '037058', decisao: 'devolver', publicadoEm: '2026-11-20T10:00:00Z', alerta: true, ...dados }, 'falha');
  const esperado = '• #037058 · Produto não informado - Cliente não identificado — PA gravado, mas NÃO transferido p/ o cliente.';
  // Devolução aceita, mas o chamado foi para outra atividade.
  assert.equal(linha({ estado: 'publicado', ultimoErro: 'A devolução foi aceita, mas o chamado está em ATV-03, não em ATV-06.' }), esperado);
  // Saiu do PA para outra etapa.
  assert.equal(linha({ estado: 'publicado', ultimoErro: 'O chamado saiu do Primeiro Atendimento para ATV-03, não para o cliente.' }), esperado);
  // 3 tentativas sem confirmação.
  assert.equal(linha({ estado: 'falha', ultimoErro: 'O SoftExpert não confirmou a devolução ao cliente após 3 tentativas; o pedido de informação já está na grade. Chamado deixado para a triagem.' }), esperado);
  // Falha antes de gravar o PA continua com o motivo próprio.
  assert.match(aviso.linhaDoChamado(EMPRESA, { numeroChamado: '037059', estado: 'falha', decisao: 'responder', ultimoErro: 'O SoftExpert não confirmou o posicionamento após 3 tentativas. Chamado deixado para a triagem.' }, 'falha'),
    / — O SoftExpert não confirmou o posicionamento após 3 tentativas\.$/);
});

test('aviso WhatsApp: PA pela Jaade vai ao grupo de "com PA" uma única vez, com produto e cliente', async () => {
  const clienteRepo = require('../backend/repositories/cliente-repository');
  const { cliente } = clienteRepo.upsertCliente(EMPRESA, { cnpj: '55555555000155', nome: 'CLIENTE Z LTDA', nomeFantasia: 'Cliente Z' });
  const chamadoOriginal = chamadoRepo.getChamadoPorNumero;
  chamadoRepo.getChamadoPorNumero = (e, n) => ({ ...chamadoOriginal(e, n), produto: 'Protheus', clienteId: cliente.id });
  try {
    await ligar({ modo: 'publicar', usuarioSoftexpert: '995', gruposAvisoFalha: ['g-triagem'], gruposAvisoSucesso: ['g-coord'] });
    chamadoNaOrigem('037118');
    respostasIA = [RESPOSTA_OK];
    const resumo = await jade.executarCiclo(EMPRESA, fonte.id);
    assert.equal(execs()[0].estado, 'devolvido');
    assert.equal(whats.length, 1);
    // O resultado do WhatsApp aparece no lote e na última leitura.
    assert.deepEqual(resumo.avisos.mensagens, ['WhatsApp (PA respondido): 1 chamado(s) avisado(s), entregue a 2 de 2 número(s).']);
    assert.deepEqual(jade.getConfig(EMPRESA, fonte.id).ultimoCicloResumo.avisos.mensagens, resumo.avisos.mensagens);
    assert.deepEqual(repo.listarLotes(EMPRESA, fonte.id)[0].resumo.avisos.mensagens, resumo.avisos.mensagens);
    assert.equal(whats[0].url, 'http://iacommand.teste/api/ia-command/whatsapp/enviar-grupo-servico-externo');
    assert.equal(whats[0].segredo, 'segredo-teste');
    assert.deepEqual(whats[0].corpo.grupoIds, ['g-coord']);
    assert.match(whats[0].corpo.referencia, /^lote #\d+$/);
    assert.equal(whats[0].corpo.empresaId, EMPRESA);
    // Resultado no cabeçalho da seção; a linha só identifica o chamado.
    assert.equal(whats[0].corpo.texto, '✅ Jaade IA - 1 Chamado(s) - PA Respondido\n• #037118 · Protheus - Cliente Z');
    assert.equal(whats[0].corpo.finalidadeEnvio, 'iaservice_jade_pa_sucesso');
    // Próxima leitura sem novidade: nada é repetido.
    await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
    assert.equal(whats.length, 1);
    const ev = jade.getAuditoria(EMPRESA, fonte.id, execs()[0].id).eventos.filter(e => e.etapa === 'aviso');
    assert.equal(ev.length, 1);
    assert.equal(ev[0].situacao, 'ok');
    assert.match(ev[0].resumo, /PA respondido\) enviado a 2 de 2/);
  } finally {
    chamadoRepo.getChamadoPorNumero = chamadoOriginal;
  }
});

test('aviso WhatsApp: sem PA vai ao grupo de falha; WhatsApp fora tenta de novo sem repetir a auditoria', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995', gruposAvisoFalha: ['g-triagem'], gruposAvisoSucesso: ['g-coord'] });
  chamadoNaOrigem('037900');
  respostasIA = [RESPOSTA_OK];
  comportamentoEnvio = 'recusa';
  falharWhats = 'WhatsApp nao esta conectado';
  // 3 recusas do SoftExpert e a 4ª leitura vira falha; o aviso não sai (WhatsApp fora).
  let ultimo;
  for (let i = 0; i < 5; i++) ultimo = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(execs()[0].estado, 'falha');
  assert.equal(execs()[0].avisoWhatsappEm, null);
  assert.equal(whats.length, 2);
  assert.equal(ultimo.avisos.situacao, 'erro');
  assert.match(ultimo.avisos.mensagens[0], /PA não respondido\): não enviado, WhatsApp nao esta conectado\. Nova tentativa/);
  falharWhats = null;
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(whats.length, 3);
  assert.deepEqual(whats[2].corpo.grupoIds, ['g-triagem']);
  assert.equal(whats[2].corpo.texto, '⚠️ Jaade IA - 1 Chamado(s) - PA Não Respondido\n'
    + '• #037900 · Produto não informado - Cliente não identificado — O SoftExpert não confirmou o posicionamento após 3 tentativas.\n'
    + 'Precisam de atendimento da triagem.');
  const ev = jade.getAuditoria(EMPRESA, fonte.id, execs()[0].id).eventos.filter(e => e.etapa === 'aviso');
  assert.deepEqual(ev.map(e => e.situacao), ['erro', 'ok']);
  assert.match(ev[0].resumo, /WhatsApp nao esta conectado/);
});

test('aviso WhatsApp: uma mensagem por seção, cada uma à sua coluna; falha de uma não trava nem repete a outra', async () => {
  // g-ambos marcado nas duas; g-triagem só em não respondido; g-coord só em respondido.
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995', gruposAvisoFalha: ['g-ambos', 'g-triagem'], gruposAvisoSucesso: ['g-ambos', 'g-coord'] });
  chamadoNaOrigem('039001');
  chamadoNaOrigem('039002');
  respostasIA = [RESPOSTA_OK, RESPOSTA_OK];
  // 039002 é recusado pelo SoftExpert até virar falha; 039001 grava normal.
  const enviarOriginal = soapReal.enviarOperacao;
  soapReal.enviarOperacao = async (args) => (/<urn:WorkflowID>039002</.test(args.xml) ? { Status: 'FAILURE', Code: '0', Detail: 'campo obrigatório' } : enviarOriginal(args));
  try {
    let resumo;
    for (let i = 0; i < 5; i++) resumo = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
    assert.deepEqual(execs().map(e => [e.numeroChamado, e.estado]).sort(), [['039001', 'devolvido'], ['039002', 'falha']]);
    // O publicado sai no 1º ciclo e a falha só no 4º: cada um na sua leitura.
    const porGrupos = Object.fromEntries(whats.map(w => [w.corpo.grupoIds.join(','), w.corpo]));
    assert.equal(porGrupos['g-ambos,g-coord'].texto, '✅ Jaade IA - 1 Chamado(s) - PA Respondido\n• #039001 · Produto não informado - Cliente não identificado');
    assert.match(porGrupos['g-ambos,g-triagem'].texto, /^⚠️ Jaade IA - 1 Chamado\(s\) - PA Não Respondido\n• #039002/);
    assert.ok(resumo);
  } finally {
    soapReal.enviarOperacao = enviarOriginal;
  }

  // Os dois resultados na MESMA leitura: duas mensagens separadas, cada uma à sua coluna
  // (g-ambos recebe as duas). Só a de PA Não Respondido falha: ela volta sozinha.
  getDB().prepare('UPDATE jade_pa_execucoes SET aviso_whatsapp_em = NULL').run();
  whats.length = 0;
  const fetchOriginal = global.fetch;
  global.fetch = async (url, opts = {}) => (JSON.parse(opts.body || '{}').finalidadeEnvio === 'iaservice_jade_pa_falha'
    ? { ok: false, status: 500, json: async () => ({ error: 'WhatsApp nao esta conectado' }) }
    : fetchOriginal(url, opts));
  try {
    const r = await aviso.avisarLote(EMPRESA, fonte.id, {});
    assert.equal(r.situacao, 'erro');
    assert.equal(r.sucesso, 1);
    assert.equal(r.falha, 0);
  } finally {
    global.fetch = fetchOriginal;
  }
  assert.equal(whats.length, 1, 'só a de PA Respondido chegou ao IA Command');
  assert.deepEqual(whats[0].corpo.grupoIds, ['g-ambos', 'g-coord']);
  assert.equal(whats[0].corpo.finalidadeEnvio, 'iaservice_jade_pa_sucesso');
  const porNumero = Object.fromEntries(execs().map(e => [e.numeroChamado, e.avisoWhatsappEm]));
  assert.ok(porNumero['039001'], 'respondido: avisado');
  assert.equal(porNumero['039002'], null, 'não respondido: volta para a próxima leitura');

  // Próxima leitura: só a de PA Não Respondido sai; a de Respondido não se repete.
  await aviso.avisarLote(EMPRESA, fonte.id, {});
  assert.equal(whats.length, 2);
  assert.deepEqual(whats[1].corpo.grupoIds, ['g-ambos', 'g-triagem']);
  assert.equal(whats[1].corpo.finalidadeEnvio, 'iaservice_jade_pa_falha');
  assert.match(whats[1].corpo.texto, /^⚠️ Jaade IA - 1 Chamado\(s\) - PA Não Respondido\n• #039002[^\n]*\nPrecisam de atendimento da triagem\.$/);
});

test('aviso WhatsApp: simulação envia marcada como teste; sem grupo escolhido não manda o histórico depois; grupo inválido é recusado', async () => {
  await assert.rejects(jade.salvarConfig(EMPRESA, fonte.id, { gruposAvisoFalha: ['grupo com espaço'] }), { status: 400 });
  await ligar({ gruposAvisoFalha: ['g'], gruposAvisoSucesso: ['g'] });
  chamadoNaOrigem('038500');
  respostasIA = [RESPOSTA_OK];
  const simulado = await jade.executarCiclo(EMPRESA, fonte.id);
  assert.equal(execs()[0].estado, 'simulado');
  assert.ok(execs()[0].avisoWhatsappEm);
  // Simulação só não integra com o SoftExpert: o WhatsApp sai, marcado.
  assert.equal(envios.length, 0);
  assert.equal(whats.length, 1);
  assert.equal(whats[0].corpo.texto, '🧪 SIMULAÇÃO\n'
    + '✅ Jaade IA - 1 Chamado(s) - PA Respondido\n'
    + '• #038500 · Produto não informado - Cliente não identificado\n'
    + '\n'
    + 'Simulação: nada foi gravado no SoftExpert.');
  assert.match(whats[0].corpo.referencia, /^lote #\d+ · simulação$/);
  assert.match(simulado.avisos.mensagens[0], /^WhatsApp \(PA respondido, simulação\): 1 chamado\(s\) avisado\(s\)/);
  // Leitura vazia não manda nada nem escreve no monitor.
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(whats.length, 1);
  assert.equal(monitor.length, 0);

  await ligar({ modo: 'publicar', usuarioSoftexpert: '995', gruposAvisoFalha: [], gruposAvisoSucesso: [] });
  chamadoNaOrigem('038501');
  respostasIA = [RESPOSTA_OK];
  const semGrupo = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  const publicado = execs().find(e => e.numeroChamado === '038501');
  assert.equal(publicado.estado, 'devolvido');
  assert.ok(publicado.avisoWhatsappEm);
  assert.equal(semGrupo.avisos.situacao, 'aviso');
  assert.deepEqual(semGrupo.avisos.mensagens, ['WhatsApp (PA respondido): 1 chamado(s) sem aviso, nenhum grupo escolhido.']);
  assert.equal(monitor.at(-1).tipo, 'warning');
  assert.match(monitor.at(-1).mensagem, /1 chamado\(s\) com PA respondido sem aviso; nenhum grupo escolhido/);
  const cfg = await ligar({ modo: 'publicar', usuarioSoftexpert: '995', gruposAvisoSucesso: ['g'] });
  assert.deepEqual(cfg.gruposAvisoSucesso, ['g']);
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(whats.length, 1);
});

test('chat em uso pelo consultor adia sem gastar tentativa', async () => {
  const turnoLock = require('../backend/services/turno-lock-service');
  await ligar();
  chamadoNaOrigem('038500');
  turnoLock.tentarAdquirir(EMPRESA, 'at-ch-038500');
  try {
    await jade.executarCiclo(EMPRESA, fonte.id);
  } finally {
    turnoLock.liberar(EMPRESA, 'at-ch-038500');
  }
  const exec = execs()[0];
  assert.equal(exec.estado, 'detectado');
  assert.equal(exec.tentativasGeracao, 0);
  assert.match(exec.ultimoErro, /em uso/);
});

test('reserva de envio é atômica: registro lido desatualizado não envia', () => {
  repo.registrarDetectado(EMPRESA, fonte.id, '038600');
  const exec = execs()[0];
  repo.atualizar(exec.id, { estado: 'pronto' });
  // Leitura anterior à mudança de estado não reserva.
  assert.equal(repo.contarTentativa(exec.id, 'publicacao', 'publicando', { estadoAnterior: 'detectado', tentativasAnteriores: 0 }), null);
  // Dois processos com a mesma leitura: só o primeiro reserva (inclusive em "publicando" → "publicando").
  assert.ok(repo.contarTentativa(exec.id, 'publicacao', 'publicando', { estadoAnterior: 'pronto', tentativasAnteriores: 0 }));
  assert.equal(repo.contarTentativa(exec.id, 'publicacao', 'publicando', { estadoAnterior: 'pronto', tentativasAnteriores: 0 }), null);
  assert.ok(repo.contarTentativa(exec.id, 'publicacao', 'publicando', { estadoAnterior: 'publicando', tentativasAnteriores: 1 }));
  assert.equal(repo.contarTentativa(exec.id, 'publicacao', 'publicando', { estadoAnterior: 'publicando', tentativasAnteriores: 1 }), null);
});

test('transporte: valida o auxiliar e restringe as ações da ATV-JAADE', async () => {
  const exec = soapReal.montarExecucaoWorkflowJade({ workflowId: '000123', userId: '1' });
  const abre = soapReal.montarAberturaWorkflowJade({ titulo: 'Jaade - PA do chamado 038300', userId: '1', campos: { texto4: 'IA-RESPONDIDO' } });
  assert.match(exec, /<urn:ActivityID>ATV-01<\/urn:ActivityID><urn:ActionSequence>1<\/urn:ActionSequence>/);
  // enviarOperacao real valida o envelope antes de qualquer rede.
  assert.throws(() => soapReal.montarExecucaoPa({ workflowId: '037000', userId: '995', texto4: 'IA SERVICE' }), /TEXTO4/);
  for (const xml of [exec.replace('ATV-01', 'ATV-JAADE'), exec.replace('ATV-01', 'ATV-02'), exec.replace('<urn:ActionSequence>1<', '<urn:ActionSequence>6<')]) {
    await assert.rejects(enviarReal({ xml }), /Movimentação de workflow não permitida/);
  }
  // ITSM-02 passou a ser aceito só para a abertura do Radar (17/12/2026); outros processos seguem recusados.
  for (const outro of ['ITSM-03', 'ITSM-02-X', 'CRE-001']) {
    await assert.rejects(enviarReal({ xml: abre.replace('ITSM-02-I.A-P.A', outro), operacao: 'newWorkflowEditData' }), /Abertura de workflow não permitida/);
  }
  assert.throws(() => soapReal.montarAberturaWorkflowJade({ titulo: 'x', userId: '1', campos: {} }), /não pode ir vazio/);
  assert.throws(() => jade.montarAtributosPosicionamento({ contrato: CONTRATO, chamado: { numero: '1' }, jade: { codigo: '995', nome: 'J' }, texto: 'x' }), /Decisão da Jaade ausente/);
  // Os envelopes permitidos passam da validação e só falham no transporte (host inexistente).
  for (const texto4 of ['IA-INFORMACAO', 'IA-RESPONDIDO']) {
    const { xml } = soapReal.montarExecucaoPa({ workflowId: '037000', userId: '995', texto4 });
    await assert.rejects(enviarReal({ xml }), err => !/Movimentação/.test(err.message));
  }
  await assert.rejects(enviarReal({ xml: exec }), (err) => !/Movimentação/.test(err.message));
  await assert.rejects(enviarReal({ xml: abre, operacao: 'newWorkflowEditData' }), (err) => !/Abertura/.test(err.message));
});

// Cliente SOAP recarregado sem o stub de envio, para validar o envelope real.
function enviarReal({ xml, operacao = 'executeActivity' }) {
  const p = require.resolve('../backend/services/softexpert-soap-client');
  const cache = require.cache[p];
  delete require.cache[p];
  const novo = require('../backend/services/softexpert-soap-client');
  require.cache[p] = cache;
  return novo.enviarOperacao({ origem: 'https://se.teste', apiKey: 'x', authorizationMode: 'bearer', encoding: 'utf8', xml, operacao, timeoutMs: 1 });
}

// ── Serviço de jobs (IAHub-Jobs, 2026-11-24) ────────────────────────────────

test('serviço de jobs: "está na hora" segue a mesma regra da trava do ciclo', async () => {
  const cfg = await ligar();
  const agora = new Date();
  assert.equal(repo.cicloDevido(cfg, agora), true);
  assert.equal(repo.cicloDevido({ ...cfg, ativo: false }, agora), false);
  assert.equal(repo.cicloDevido({ ...cfg, proximoCicloEm: new Date(agora.getTime() + 60000).toISOString() }, agora), false);
  assert.equal(repo.cicloDevido({ ...cfg, cicloTravaAte: new Date(agora.getTime() + 60000).toISOString() }, agora), false);
  assert.equal(repo.cicloDevido({ ...cfg, proximoCicloEm: null, ultimoCicloEm: new Date(agora.getTime() - 1000).toISOString() }, agora), false);
  assert.equal(repo.cicloDevido({ ...cfg, proximoCicloEm: null, ultimoCicloEm: null }, agora), true);
  // Devida pela função = a trava aceita.
  assert.equal(repo.tentarTravarCiclo(EMPRESA, fonte.id, { travaMs: 60000, agora }), true);
  assert.equal(repo.cicloDevido(repo.getConfig(EMPRESA, fonte.id), agora), false);
});

test('serviço de jobs: leitura interrompida fecha o lote com o motivo e solta a trava; sem trava não faz nada', async () => {
  await ligar();
  assert.equal(repo.liberarCicloInterrompido(EMPRESA, fonte.id, { motivo: 'x' }), false);
  assert.equal(jade.getConfig(EMPRESA, fonte.id).ultimoCicloResumo, null);

  repo.tentarTravarCiclo(EMPRESA, fonte.id, { travaMs: 20 * 60000 });
  const lote = repo.criarLote(EMPRESA, fonte.id, 'agendado');
  assert.ok(repo.loteEmAndamento(EMPRESA, fonte.id));
  const antes = jade.getConfig(EMPRESA, fonte.id).leiturasHoje.total;
  assert.equal(repo.liberarCicloInterrompido(EMPRESA, fonte.id, { motivo: 'Passou do tempo máximo.' }), true);
  const cfg = jade.getConfig(EMPRESA, fonte.id);
  assert.equal(cfg.cicloTravaAte, null);
  assert.equal(repo.loteEmAndamento(EMPRESA, fonte.id), null);
  assert.deepEqual(cfg.ultimoCicloResumo.erros, ['Leitura interrompida: Passou do tempo máximo.']);
  assert.equal(cfg.leiturasHoje.total, antes + 1);
  assert.equal(cfg.leiturasHoje.semChamados, jade.getConfig(EMPRESA, fonte.id).leiturasHoje.semChamados);
  // Agendada: a próxima leitura segue o intervalo (não dispara em laço).
  assert.ok(Date.parse(cfg.proximoCicloEm) > Date.now());
  const l = getDB().prepare('SELECT fim, resumo FROM jade_pa_lotes WHERE id = ?').get(lote);
  assert.ok(l.fim);
  assert.equal(JSON.parse(l.resumo).interrompida, true);
});

test('serviço de jobs: job da Jaade lista a fonte ligada, roda agendada e avulsa e limpa a interrupção', async () => {
  const job = require('../backend/jobs/jade-pa-job');
  job.preparar();
  await ligar();
  const inst = jade.instanciaServico(EMPRESA, fonte.id);
  assert.equal(job.id, jade.JOB_ID_SERVICO);
  const insts = job.instancias(new Date());
  assert.deepEqual(insts.map(i => [i.instancia, i.devida]), [[inst, true]]);
  assert.equal(insts[0].proximaEm, new Date(0).toISOString());
  assert.equal(job.empresaDaInstancia(inst), EMPRESA);
  assert.match(job.descreverInstancia(inst).rotulo, / · SE ITSM$/);
  assert.equal(job.instanciaValida(inst), true);
  assert.equal(job.instanciaValida('1:fonte-que-nao-existe'), false);
  assert.equal(job.instanciaValida('abc'), false);

  chamadoNaOrigem('037201');
  respostasIA = [RESPOSTA_OK];
  const r = await job.executar(inst, { origem: 'agendado' });
  assert.equal(r.resultado, 'ok');
  assert.equal(r.resumo.novos, 1);
  assert.ok(r.resumo.loteId);
  // Fora da hora: a trava da Jaade recusa e o job responde vazio.
  assert.equal((await job.executar(inst, { origem: 'agendado' })).resultado, 'vazio');
  // Avulsa (Executar agora) roda fora da hora e espera o fim.
  origem.chamados.delete('037201');
  const avulsa = await job.executar(inst, { origem: 'manual' });
  assert.equal(avulsa.resultado, 'vazio');
  assert.equal(avulsa.resumo.elegiveis, 0);
  assert.equal(jade.getConfig(EMPRESA, fonte.id).ultimoCicloResumo.origem, 'manual');

  repo.tentarTravarCiclo(EMPRESA, fonte.id, { travaMs: 60000, avulsa: true, dono: 'jobs:42' });
  job.aoInterromper(inst, { origem: 'manual', motivo: 'teste', execId: 42 });
  assert.equal(jade.getConfig(EMPRESA, fonte.id).cicloTravaAte, null);
});

test('trava da Jaade: interrupção antiga não libera a leitura de outro dono', async () => {
  await ligar();
  const inst = jade.instanciaServico(EMPRESA, fonte.id);
  const job = require('../backend/jobs/jade-pa-job');
  assert.equal(repo.tentarTravarCiclo(EMPRESA, fonte.id, { travaMs: 60000, avulsa: true, dono: 'site:novo' }), true);
  const lote = repo.criarLote(EMPRESA, fonte.id, 'manual', 'site:novo');
  job.aoInterromper(inst, { origem: 'manual', motivo: 'filho não iniciou', execId: 42 });
  assert.ok(jade.getConfig(EMPRESA, fonte.id).cicloTravaAte);
  assert.equal(getDB().prepare('SELECT fim FROM jade_pa_lotes WHERE id = ?').get(lote).fim, null);
  assert.equal(repo.renovarTrava(EMPRESA, fonte.id, 60000, 'jobs:42'), false);
  assert.equal(repo.liberarCiclo(EMPRESA, fonte.id, {}, { avulsa: true, dono: 'jobs:42' }), false);
  assert.equal(repo.liberarCicloInterrompido(EMPRESA, fonte.id, { motivo: 'limpeza', avulsa: true, dono: 'site:novo' }), true);
});

test('trava da Jaade: órfã não antecipa a liberação de filho possivelmente vivo', async () => {
  await ligar();
  const inst = jade.instanciaServico(EMPRESA, fonte.id);
  const job = require('../backend/jobs/jade-pa-job');
  assert.equal(repo.tentarTravarCiclo(EMPRESA, fonte.id, { travaMs: 60000, avulsa: true, dono: 'jobs:43' }), true);
  job.aoInterromper(inst, { origem: 'manual', motivo: 'órfã', execId: 43, orfa: true });
  assert.equal(repo.tentarTravarCiclo(EMPRESA, fonte.id, { travaMs: 60000, avulsa: true, dono: 'site:novo' }), false);
  assert.equal(repo.liberarCicloInterrompido(EMPRESA, fonte.id, { motivo: 'fim do teste', avulsa: true, dono: 'jobs:43' }), true);
});

test('trava da Jaade: dono antigo não renova nem libera uma trava que foi substituída', async () => {
  await ligar();
  const passado = new Date(Date.now() - 120000);
  assert.equal(repo.tentarTravarCiclo(EMPRESA, fonte.id, { travaMs: 60000, avulsa: true, dono: 'site:antigo', agora: passado }), true);
  assert.equal(repo.renovarTrava(EMPRESA, fonte.id, 60000, 'site:antigo'), false);
  assert.equal(repo.tentarTravarCiclo(EMPRESA, fonte.id, { travaMs: 60000, avulsa: true, dono: 'site:novo' }), true);
  assert.equal(repo.renovarTrava(EMPRESA, fonte.id, 60000, 'site:antigo'), false);
  assert.equal(repo.liberarCicloInterrompido(EMPRESA, fonte.id, { motivo: 'antiga', dono: 'site:antigo' }), false);
  assert.equal(repo.liberarCicloInterrompido(EMPRESA, fonte.id, { motivo: 'fim', avulsa: true, dono: 'site:novo' }), true);
});

test('perda da trava entre operações impede novas gravações no SoftExpert', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995', devolucaoAtiva: true });
  chamadoNaOrigem('038201');
  respostasIA = [DEVOLVER];
  const original = soapReal.enviarOperacao;
  soapReal.enviarOperacao = async args => {
    const resultado = await original(args);
    if (args.operacao === 'newChildEntityRecord') {
      getDB().prepare('UPDATE jade_pa_config SET ciclo_dono = ? WHERE empresa_id = ? AND fonte_id = ?').run('site:outro', EMPRESA, fonte.id);
    }
    return resultado;
  };
  try {
    await jade.executarCiclo(EMPRESA, fonte.id, { dono: 'site:antigo' });
    assert.deepEqual(envios.map(e => e.operacao), ['newChildEntityRecord']);
    assert.equal(getDB().prepare('SELECT ciclo_dono FROM jade_pa_config WHERE empresa_id = ? AND fonte_id = ?').get(EMPRESA, fonte.id).ciclo_dono, 'site:outro');
    // Perder a trava não é falha do SoftExpert: devolução não gasta tentativa
    // e a auditoria não diz "o SoftExpert não confirmou".
    const ex = execs().find(e => e.numeroChamado === '038201');
    assert.equal(ex.estado, 'devolvendo');
    assert.equal(ex.tentativasDevolucao, 0);
    const eventos = jade.getAuditoria(EMPRESA, fonte.id, ex.id).eventos;
    assert.ok(eventos.some(e => e.situacao === 'aviso' && /Envio interrompido/.test(e.resumo)));
    assert.ok(!eventos.some(e => /não confirmou a abertura/.test(e.resumo)));
  } finally {
    soapReal.enviarOperacao = original;
  }
});

test('trava da Jaade: quem pega a trava fecha o lote que a leitura anterior deixou aberto', async () => {
  await ligar();
  const passado = new Date(Date.now() - 120000);
  assert.equal(repo.tentarTravarCiclo(EMPRESA, fonte.id, { travaMs: 60000, avulsa: true, dono: 'jobs:1', agora: passado }), true);
  const antigo = repo.criarLote(EMPRESA, fonte.id, 'agendado', 'jobs:1');
  // O processo morreu sem fechar; a trava venceu e outra leitura assume.
  assert.equal(repo.tentarTravarCiclo(EMPRESA, fonte.id, { travaMs: 60000, avulsa: true, dono: 'jobs:2' }), true);
  const l = getDB().prepare('SELECT fim, resumo FROM jade_pa_lotes WHERE id = ?').get(antigo);
  assert.ok(l.fim);
  assert.equal(JSON.parse(l.resumo).interrompida, true);
  // O lote da leitura nova não é tocado.
  const novo = repo.criarLote(EMPRESA, fonte.id, 'agendado', 'jobs:2');
  assert.equal(getDB().prepare('SELECT fim FROM jade_pa_lotes WHERE id = ?').get(novo).fim, null);
});

function _limparJobs() {
  for (const t of ['jobs_pedidos', 'jobs_execucoes', 'jobs_servico', 'jobs_concessoes', 'jobs_config', 'jobs_controle', 'jobs_eventos', 'jobs_alertas']) jobsDb.getDB().prepare(`DELETE FROM ${t}`).run();
}

test('serviço de jobs: no comando, "Executar agora" vira pedido e a tela acompanha; sem sinal, o próprio site executa', async () => {
  _limparJobs();
  await ligar();
  const inst = jade.instanciaServico(EMPRESA, fonte.id);
  // Modo Site (padrão): nada muda, a tela da Jaade nem vê o serviço.
  assert.equal(jade.getPainel(EMPRESA, fonte.id).servicoJobs, null);

  // Modo Serviço sem sinal: o site reassume — Executar agora roda aqui mesmo.
  jobsRepo.salvarConfigJobs({ modo: 'servico' });
  let painel = jade.getPainel(EMPRESA, fonte.id);
  assert.equal(painel.servicoJobs.modo, 'servico');
  assert.equal(painel.servicoJobs.noComando, false);
  const local = jade.executarAgora(EMPRESA, fonte.id);
  assert.equal(local.aguardandoServico, undefined);
  assert.equal(jobsRepo.pedidoAberto(jade.JOB_ID_SERVICO, inst), null);
  for (let i = 0; i < 200 && repo.loteEmAndamento(EMPRESA, fonte.id); i++) await new Promise(r => setTimeout(r, 10));

  // Serviço dando sinal: só o pedido; nada roda no site.
  jobsRepo.registrarBatimento('S1');
  const r = jade.executarAgora(EMPRESA, fonte.id);
  assert.deepEqual(r, { iniciado: true, loteId: null, aguardandoServico: true });
  assert.equal(repo.loteEmAndamento(EMPRESA, fonte.id), null);
  assert.ok(jobsRepo.pedidoAberto(jade.JOB_ID_SERVICO, inst));
  painel = jade.getPainel(EMPRESA, fonte.id);
  assert.equal(painel.servicoJobs.noComando, true);
  assert.equal(painel.loteEmAndamento.aguardandoServico, true);
  assert.equal(painel.loteEmAndamento.origem, 'manual');

  // Serviço atendeu: execução aberta (processo subindo) ainda conta como em andamento.
  const p = jobsRepo.pedidoAberto(jade.JOB_ID_SERVICO, inst);
  const ficha = jobsRepo.tomarConcessao(jade.JOB_ID_SERVICO, inst, 'S1', { duracaoMs: 30000, ignorarEspera: true });
  const exec = jobsRepo.abrirExecucao({ jobId: jade.JOB_ID_SERVICO, instancia: inst, ficha, origem: 'manual', dono: 'S1' });
  jobsRepo.atenderPedido(p.id, { execucaoId: exec });
  assert.ok(jade.getPainel(EMPRESA, fonte.id).loteEmAndamento);
  jobsRepo.fecharExecucao(exec, { resultado: 'vazio' });
  painel = jade.getPainel(EMPRESA, fonte.id);
  assert.equal(painel.loteEmAndamento, null);
  assert.equal(painel.servicoJobs.ultimaExecucao.resultado, 'vazio');
  _limparJobs();
});

test('serviço de jobs: agendador do site fica em espera com o serviço no comando, reassume sem sinal e respeita a pausa da tela Jobs', async () => {
  _limparJobs();
  await ligar();
  chamadoNaOrigem('037301');
  respostasIA = [RESPOSTA_OK];
  const inst = jade.instanciaServico(EMPRESA, fonte.id);

  jobsRepo.salvarConfigJobs({ modo: 'servico' });
  jobsRepo.registrarBatimento('S1');
  assert.deepEqual(jade._test.tick(), []);

  // Pausa na tela Jobs vale também quando o site agenda.
  jobsRepo.registrarParada('S1');
  jobsRepo.salvarControle(jade.JOB_ID_SERVICO, inst, { pausado: true }, { usuario: 'ana' });
  assert.deepEqual(jade._test.tick(), []);
  const painel = jade.getPainel(EMPRESA, fonte.id);
  assert.equal(painel.servicoJobs.pausa.por, 'ana');
  assert.equal(painel.servicoJobs.pausa.doJob, false);

  // Retomado e serviço parado: o site reassume e lê.
  jobsRepo.salvarControle(jade.JOB_ID_SERVICO, inst, { pausado: false }, { usuario: 'ana' });
  const disparados = jade._test.tick();
  assert.equal(disparados.length, 1);
  await Promise.all(disparados);
  assert.ok(execs().some(e => e.numeroChamado === '037301'));
  _limparJobs();
});

// ── Chamado de referência e arquivos não lidos (2026-11-30, #037190) ──
// Chamado que cita outro no texto; o "outro" volta do mesmo cliente (ou não) pelo escopo cliente_pa.
function comReferencia(numero, { mesmoCliente = true } = {}) {
  const original = chamadoRepo.getChamadoPorNumero;
  const originalCandidatos = chamadoRepo.obterCandidatosPorIds;
  chamadoRepo.getChamadoPorNumero = (empresa, n, ...resto) => (n === numero
    ? { ...original(empresa, n, ...resto), descricao: 'Este chamado se refere ao 036000: a devolução não leva as despesas.' }
    : original(empresa, n, ...resto));
  const pedidos = [];
  chamadoRepo.obterCandidatosPorIds = (_e, chamadoId, ids, opts) => {
    pedidos.push({ chamadoId, ids, opts });
    return mesmoCliente ? [{ chamado: { id: ids[0], numero: '036000', titulo: 'Devolução de compras', descricao: 'Diferença de R$ 8,00 em outras despesas.', statusEncerramento: 'Pendente', solucaoAplicada: 'Não' },
      posicionamentos: [{ dataPosicionamento: '2026-11-11T18:26:00Z', tecnicoNomeOrigem: 'Lucas', situacao: 'Em atendimento', descricao: 'Ticket aberto na TOTVS para verificação.' }] }] : [];
  };
  return { pedidos, restaurar() { chamadoRepo.getChamadoPorNumero = original; chamadoRepo.obterCandidatosPorIds = originalCandidatos; } };
}

test('referência: números do campo e do texto, sem o próprio, sem repetir, no máximo 3', () => {
  assert.deepEqual(jade.numerosDeReferencia({ numero: '037190', chamadoReferencia: '33275', descricao: 'ver 036947, 037190 e 036947; NF 0123456; ped 035001 e 035002' }),
    [{ numero: '033275', origem: 'campo' }, { numero: '036947', origem: 'texto' }, { numero: '035001', origem: 'texto' }]);
  assert.deepEqual(jade.numerosDeReferencia({ numero: '037190', descricao: 'sem número' }), []);
});

test('seções do código entram antes do fecho da Jaade', () => {
  const texto = 'Olá!\n\nVerifique o TES.\n\nFicamos no aguardo do seu retorno.\nJaade, atendente de IA';
  assert.equal(jade._test.inserirAntesDaAssinatura(texto, ['SEÇÃO']), 'Olá!\n\nVerifique o TES.\n\nSEÇÃO\n\nFicamos no aguardo do seu retorno.\nJaade, atendente de IA');
  assert.equal(jade._test.inserirAntesDaAssinatura('Só texto.', ['SEÇÃO']), 'Só texto.\n\nSEÇÃO');
  const secao = jade.secaoArquivosNaoLidos([{ nome: 'notas.rar', extensao: 'rar', motivo: 'formato' }, { nome: 'nf.pdf', motivo: 'paginas', paginasLidas: 3, paginasTotal: 8 }]);
  assert.match(secao, /^Sobre os arquivos enviados:\n- notas\.rar: arquivo compactado/);
  assert.match(secao, /- nf\.pdf: analisamos as páginas 1 a 3 de 8/);
});

test('referência desligada (padrão): a análise não recebe histórico e não há atividade de referência', async () => {
  const ref = comReferencia('037801');
  try {
    await ligar();
    chamadoNaOrigem('037801');
    respostasIA = [RESPOSTA_OK];
    await jade.executarCiclo(EMPRESA, fonte.id);
    assert.equal(jade.getConfig(EMPRESA, fonte.id).referenciaAtiva, false);
    assert.equal(ref.pedidos.length, 0);
    assert.ok(!turnos[0].opts.texto.includes('036000'));
    assert.ok(!jade.getAuditoria(EMPRESA, fonte.id, execs()[0].id).eventos.some(e => e.etapa === 'referencia'));
  } finally { ref.restaurar(); }
});

test('referência ligada: histórico do mesmo cliente vai à análise; o número entra só pelo servidor e é gravado no SoftExpert', async () => {
  const ref = comReferencia('037802');
  try {
    await ligar({ modo: 'publicar', usuarioSoftexpert: '995', referenciaAtiva: true });
    chamadoNaOrigem('037802');
    respostasIA = [{ ...RESPOSTA_OK, texto: 'Olá!\n\nAbra a nota complementar de despesas.\n\nJaade, atendente de IA', historicoReferencia: 'Lá foi aberto um chamado na TOTVS para verificar o erro.' }];
    await jade.executarCiclo(EMPRESA, fonte.id);
    assert.equal(ref.pedidos[0].opts.escopo, 'cliente_pa');
    assert.match(turnos[0].opts.texto, /Chamado 036000, informado pelo cliente \(citado no texto do chamado\)/);
    assert.match(turnos[0].opts.texto, /Ticket aberto na TOTVS/);
    const exec = execs()[0];
    assert.equal(exec.estado, 'devolvido');
    assert.match(exec.textoCliente, /Abra a nota complementar de despesas\.\n\nSobre o chamado 036000 que você informou:\nLá foi aberto um chamado na TOTVS para verificar o erro\.\n\nUm consultor dará continuidade ao atendimento\.\nJaade, atendente de IA$/);
    assert.ok(envios[0].xml.includes('Sobre o chamado 036000 que você informou'));
    const evento = jade.getAuditoria(EMPRESA, fonte.id, exec.id).eventos.find(e => e.etapa === 'referencia');
    assert.equal(evento.situacao, 'ok');
  } finally { ref.restaurar(); }
});

test('referência de outro cliente: ignorada, fora da análise e do texto', async () => {
  const ref = comReferencia('037803', { mesmoCliente: false });
  try {
    await ligar({ referenciaAtiva: true });
    chamadoNaOrigem('037803');
    respostasIA = [{ ...RESPOSTA_OK, historicoReferencia: 'Resumo que não deve entrar.' }];
    await jade.executarCiclo(EMPRESA, fonte.id);
    assert.ok(!turnos[0].opts.texto.includes('Ticket aberto'));
    const exec = execs()[0];
    assert.ok(!exec.textoCliente.includes('036000') && !exec.textoCliente.includes('Resumo que não deve entrar'));
    const evento = jade.getAuditoria(EMPRESA, fonte.id, exec.id).eventos.find(e => e.etapa === 'referencia');
    assert.equal(evento.situacao, 'aviso');
    assert.match(evento.detalhes.referenciasIgnoradas[0], /036000: não é do mesmo cliente/);
  } finally { ref.restaurar(); }
});

// Regra do usuário (2026-12-16): o cliente pode citar chamado no pedido; citar esse
// número (ou "chamado anterior") no retorno nunca trava o processo.
test('verificação: número que o próprio cliente escreveu passa; outro número continua bloqueado', () => {
  const ops = { clienteCitouChamado: true };
  assert.deepEqual(jade.verificarVazamento('Seguindo o chamado 036000 que você informou, revise o cadastro.', '037000', [], [], ['036000'], ops), []);
  assert.deepEqual(jade.verificarVazamento('Como no chamado anterior, revise o cadastro.', '037000', [], [], ['036000'], ops), []);
  assert.deepEqual(jade.verificarVazamento('Veja o chamado 036001.', '037000', [], [], ['036000'], ops), ['cita o chamado 036001']);
  assert.deepEqual(jade.verificarVazamento('Como no chamado anterior, revise o cadastro.', '037000'), ['referência a outro atendimento não permitida']);
});

test('referência: texto citando o chamado informado pelo cliente segue até o SoftExpert', async () => {
  const ref = comReferencia('037804');
  try {
    await ligar({ modo: 'publicar', usuarioSoftexpert: '995', referenciaAtiva: true });
    chamadoNaOrigem('037804');
    respostasIA = [{ ...RESPOSTA_OK, texto: 'Olá!\n\nDando continuidade ao chamado 036000, como no chamado anterior, abra a nota complementar.\n\nJaade, atendente de IA', historicoReferencia: 'Lá foi aberto um chamado na TOTVS.' }];
    await jade.executarCiclo(EMPRESA, fonte.id);
    const exec = execs()[0];
    assert.equal(exec.estado, 'devolvido', exec.motivo);
    assert.match(exec.textoCliente, /Dando continuidade ao chamado 036000, como no chamado anterior/);
    assert.ok(envios[0].xml.includes('Dando continuidade ao chamado 036000'));
  } finally { ref.restaurar(); }
});

test('referência desligada: citar o número que o cliente escreveu também não trava', async () => {
  const ref = comReferencia('037805');
  try {
    await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
    chamadoNaOrigem('037805');
    respostasIA = [{ ...RESPOSTA_OK, texto: 'Olá!\n\nSobre o chamado 036000 que você citou, abra a nota complementar.\n\nJaade, atendente de IA' }];
    await jade.executarCiclo(EMPRESA, fonte.id);
    const exec = execs()[0];
    assert.equal(exec.estado, 'devolvido', exec.motivo);
    assert.ok(envios[0].xml.includes('Sobre o chamado 036000 que você citou'));
  } finally { ref.restaurar(); }
});

test('número de chamado não reconhecido no texto: segue até o SoftExpert e fica como aviso na auditoria', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
  chamadoNaOrigem('037806');
  respostasIA = [{ ...RESPOSTA_OK, texto: 'Olá!\n\nConforme o chamado 36999 e o chamado anterior, abra a nota complementar.\n\nJaade, atendente de IA' }];
  await jade.executarCiclo(EMPRESA, fonte.id);
  const exec = execs()[0];
  assert.equal(exec.estado, 'devolvido', exec.motivo);
  assert.ok(envios[0].xml.includes('Conforme o chamado 36999'));
  const retorno = jade.getAuditoria(EMPRESA, fonte.id, exec.id).eventos.find(e => e.etapa === 'retorno');
  assert.deepEqual(retorno.detalhes.avisosNumeros, ['cita o chamado 36999', 'referência a outro atendimento não permitida']);
  assert.equal(retorno.detalhes.recusas, undefined);
});

test('nome de outro cliente continua bloqueando o texto', async () => {
  const outros = jade.verificarVazamento('O mesmo ocorreu na Bimetal.', '037000', ['bimetal']);
  assert.deepEqual(outros, ['cita outro cliente (bimetal)']);
});

test('arquivos não lidos: aviso fixo antes do fecho, fora da conferência de status; desligado não avisa', async () => {
  anexosNaoCopiadosTeste = [{ nome: 'notas.rar', extensao: 'rar', motivo: 'formato' }];
  try {
    await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
    chamadoNaOrigem('037804');
    respostasIA = [RESPOSTA_OK];
    await jade.executarCiclo(EMPRESA, fonte.id);
    assert.ok(!execs()[0].textoCliente.includes('Sobre os arquivos'));
    // 037618: com anexo não lido no chamado, a auditoria nunca diz "não tem anexos".
    const ev = jade.getAuditoria(EMPRESA, fonte.id, execs()[0].id).eventos.find(e => e.etapa === 'anexos');
    assert.equal(ev.situacao, 'aviso');
    assert.match(JSON.stringify(ev), /0 anexo\(s\) entregue\(s\) à IA; 1 no chamado NÃO lido\(s\): notas\.rar/);
    assert.deepEqual(ev.detalhes.anexosNaoLidos, ['notas.rar: formato que a IA não lê']);

    await jade.salvarConfig(EMPRESA, fonte.id, { avisoArquivosAtivo: true });
    chamadoNaOrigem('037805');
    respostasIA = [{ ...RESPOSTA_OK, texto: 'Olá!\n\nVerifique o parâmetro.\n\nJaade, atendente de IA' }];
    conferencias.length = 0;
    await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
    const exec = execs().find(e => e.numeroChamado === '037805');
    assert.equal(exec.estado, 'devolvido');
    assert.match(exec.textoCliente, /Verifique o parâmetro\.\n\nSobre os arquivos enviados:\n- notas\.rar: arquivo compactado não é lido pela análise\.[^\n]*\n\nUm consultor dará continuidade ao atendimento\.\nJaade, atendente de IA$/);
    assert.ok(conferencias.length && conferencias.every(c => !String(c).includes('Sobre os arquivos')), 'a conferência de status lê só o texto da IA');
    assert.match(chamadasIA.at(-1)[3], /Arquivos que a análise NÃO conseguiu ler[^\n]*\n- notas\.rar/);
  } finally { anexosNaoCopiadosTeste = []; }
});

// ── Abertura e fecho por decisão (2026-12-01, #037197) ──
test('abertura e fecho seguem a decisão: troca a do outro tipo, acrescenta se faltar, não duplica o fecho', () => {
  const { ABERTURA: A, FECHO: F } = jade;
  const pedidoComAberturaErrada = `${A.responder}\n\nNos envie o print da tela, para ver a mensagem.\n\nFicamos no aguardo do seu retorno.\nJaade, atendente de IA`;
  assert.equal(jade.padronizarAberturaEFecho(pedidoComAberturaErrada, 'devolver'),
    `${A.devolver}\n\nNos envie o print da tela, para ver a mensagem.\n\n${F.devolver}\nJaade, atendente de IA`);
  assert.equal(jade.padronizarAberturaEFecho('Confira o parâmetro MV_X.', 'responder'),
    `${A.responder}\n\nConfira o parâmetro MV_X.\n\n${F.responder}\nJaade, atendente de IA`);
  const certo = `${A.devolver}\n\nNos envie o log.\n\n${F.devolver}\nJaade, atendente de IA`;
  assert.equal(jade.padronizarAberturaEFecho(certo, 'devolver'), certo, 'texto já correto não muda');
  assert.ok(!A.devolver.includes('atendente.') && !A.devolver.includes('análise preliminar'), 'pedido não promete atendente agora');
});

// ── Cadastro do chamado na análise e no retorno (2026-11-30, #037194) ──
test('produto, módulo e serviço do cadastro chegam à análise técnica e ao texto ao cliente', async () => {
  const original = chamadoRepo.getChamadoPorNumero;
  chamadoRepo.getChamadoPorNumero = (e, n, ...r) => ({ ...original(e, n, ...r), produto: 'SoftExpert', familia: null, modulo: 'Documento', servico: 'Acessos' });
  try {
    await ligar();
    chamadoNaOrigem('037194');
    respostasIA = [RESPOSTA_OK];
    await jade.executarCiclo(EMPRESA, fonte.id);
    assert.match(turnos[0].opts.texto, /Cadastro do chamado, escolhido pelo cliente na abertura \(dado confirmado\): Produto: SoftExpert · Módulo: Documento · Serviço: Acessos\./);
    assert.match(chamadasIA.at(-1)[3], /Cadastro do chamado, escolhido pelo cliente na abertura: Produto: SoftExpert · Módulo: Documento · Serviço: Acessos\. Não peça ao cliente para confirmar o que o cadastro já informa\./);    const imp = jade.getAuditoria(EMPRESA, fonte.id, execs()[0].id).eventos.find(e => e.etapa === 'importacao');
    assert.deepEqual([imp.detalhes.produto, imp.detalhes.modulo, imp.detalhes.servico], ['SoftExpert', 'Documento', 'Acessos']);
  } finally { chamadoRepo.getChamadoPorNumero = original; }
  // Sem cadastro, o texto da análise continua exatamente o de antes.
  assert.equal(jade._test.textoAnalise({ numero: '1' }, []), jade._test.textoAnalise({}, []));
  assert.ok(!jade._test.textoAnalise({}, []).includes('Cadastro do chamado'));
  assert.equal(jade.linhaCadastro({ produto: 'Protheus', familia: 'Materiais', modulo: 'Faturamento', servico: ' ' }), 'Produto: Protheus · Família: Materiais · Módulo: Faturamento');
});

// ── Aviso pelo IA Talk (2026-11-30): sem passar pelo IA Command ──
test('aviso: padrão continua IA Command; pessoas do IA Talk validadas (55, telefone, repetidos, até 20)', async () => {
  const cfg = jade.getConfig(EMPRESA, fonte.id);
  assert.equal(cfg.canalAviso, 'iacommand');
  assert.deepEqual(cfg.destinatariosAvisoSucesso, []);
  const salvo = await jade.salvarConfig(EMPRESA, fonte.id, { destinatariosAvisoSucesso: [{ nome: 'Ana', telefone: '(65) 99999-0001' }, { nome: 'Ana de novo', telefone: '5565999990001' }] });
  assert.deepEqual(salvo.destinatariosAvisoSucesso, [{ nome: 'Ana', telefone: '5565999990001' }]);
  await assert.rejects(jade.salvarConfig(EMPRESA, fonte.id, { destinatariosAvisoFalha: [{ nome: 'Bia', telefone: '123' }] }), { status: 400 });
  await assert.rejects(jade.salvarConfig(EMPRESA, fonte.id, { destinatariosAvisoFalha: [{ nome: '', telefone: '65999990002' }] }), { status: 400 });
  await assert.rejects(jade.salvarConfig(EMPRESA, fonte.id, { destinatariosAvisoFalha: Array.from({ length: 21 }, (_, i) => ({ nome: `P${i}`, telefone: `659999900${String(i).padStart(2, '0')}` })) }), { status: 400 });
  await assert.rejects(jade.salvarConfig(EMPRESA, fonte.id, { canalAviso: 'outro' }), { status: 400 });
  // Trocar para o IA Talk só com a aplicação respondendo.
  talk.fora = true;
  await assert.rejects(jade.salvarConfig(EMPRESA, fonte.id, { canalAviso: 'iatalk' }), /Não é possível avisar pelo IA Talk: IA Talk fora do ar/);
  talk.fora = false;
  assert.equal((await jade.salvarConfig(EMPRESA, fonte.id, { canalAviso: 'iatalk' })).canalAviso, 'iatalk');
  assert.deepEqual((await jade.conferirIaTalk(EMPRESA, fonte.id)).canais.map(c => c.id), ['cn_jaade']);
});

test('aviso pelo IA Talk: uma mensagem por pessoa, nada no IA Command, auditoria com quem recebeu e entrega conferida', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995', gruposAvisoSucesso: ['g-coord'], canalAviso: 'iatalk',
    destinatariosAvisoSucesso: [{ nome: 'Ana', telefone: '65999990001' }, { nome: 'Bruno', telefone: '65999990002' }] });
  chamadoNaOrigem('037901');
  respostasIA = [RESPOSTA_OK];
  const resumo = await jade.executarCiclo(EMPRESA, fonte.id);
  assert.equal(execs()[0].estado, 'devolvido');
  assert.equal(whats.length, 0, 'nada pelo IA Command');
  assert.equal(monitor.length, 0, 'nem o registro no monitor do IA Command');
  assert.deepEqual(talk.envios.map(e => [e.canal, e.para, e.tipo]), [['cn_jaade', '+5565999990001', 'texto'], ['cn_jaade', '+5565999990002', 'texto']]);
  assert.match(talk.envios[0].texto, /PA Respondido\n• #037901/);
  assert.ok(talk.envios.every(e => /^[A-Za-z0-9_-]{8,128}$/.test(e.chave)), 'Idempotency-Key no formato do IA Talk');
  assert.deepEqual(resumo.avisos.mensagens, ['WhatsApp (PA respondido): 1 chamado(s) avisado(s), entregue a 2 de 2 número(s).']);
  const ev = jade.getAuditoria(EMPRESA, fonte.id, execs()[0].id).eventos.find(e => e.etapa === 'aviso');
  assert.equal(ev.situacao, 'ok');
  assert.equal(ev.resumo, 'Aviso por WhatsApp (PA respondido) enviado pelo IA Talk a 2 de 2 pessoa(s).');
  assert.equal(ev.detalhes.canalAviso, 'IA Talk');
  assert.deepEqual(ev.detalhes.destinatarios.map(d => [d.nome, d.telefone, d.estado]), [['Ana', '+55 65 9••••-0001', 'aceita'], ['Bruno', '+55 65 9••••-0002', 'aceita']]);
  assert.ok(!JSON.stringify(ev.detalhes).includes('5565999990001'), 'telefone completo não fica na auditoria');
  const entrega = await jade.entregaDoAviso(EMPRESA, fonte.id, execs()[0].id);
  assert.deepEqual(Object.values(entrega.situacoes).map(s => s.estado), ['entregue', 'entregue']);
});

test('aviso pelo IA Talk: uma pessoa recusada não impede as outras; IA Talk fora = ninguém recebeu e tenta de novo', async () => {
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995', canalAviso: 'iatalk',
    destinatariosAvisoSucesso: [{ nome: 'Ana', telefone: '65999990001' }, { nome: 'Bruno', telefone: '65999990002' }] });
  talk.recusar.add('+5565999990002');
  chamadoNaOrigem('037902');
  respostasIA = [RESPOSTA_OK];
  await jade.executarCiclo(EMPRESA, fonte.id);
  const ev = jade.getAuditoria(EMPRESA, fonte.id, execs()[0].id).eventos.find(e => e.etapa === 'aviso');
  assert.equal(ev.situacao, 'aviso');
  assert.match(ev.detalhes.falhas, /Bruno: Este canal envia só para os números de teste da lista\./);
  assert.equal(ev.detalhes.destinatarios[1].estado, 'recusada');

  talk.fora = true;
  chamadoNaOrigem('037903');
  respostasIA = [RESPOSTA_OK];
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  const exec = execs().find(e => e.numeroChamado === '037903');
  const erro = jade.getAuditoria(EMPRESA, fonte.id, exec.id).eventos.find(e => e.etapa === 'aviso');
  assert.equal(erro.situacao, 'erro');
  assert.match(erro.resumo, /não enviado: IA Talk fora do ar/);
  talk.fora = false;
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.ok(talk.envios.some(e => e.texto.includes('#037903')), 'na leitura seguinte o aviso sai');
  assert.equal(whats.length, 0);
});

// ── Serviços direto como IA-RESPONDIDO (DYNSERVICOS.SERVICO, 2026-12-07) ──
test('novo usuário de rede ou sistema: cinco itens bastam, só pede o que falta', async () => {
  const dados = { chamado: { numero: '037590', titulo: 'Criação de usuário' }, anexos: [], analise: { conteudo: 'Conferir permissões.' } };
  const completo = { nomeSobrenome: true, email: true, telefone: true, cpf: true, empresaOuFilial: true };
  const gerar = (itens, semPedido = false) => {
    respostasIA = [{ ...DEVOLVER, texto: 'Envie autorização do gestor, login e perfil.', novoUsuario: { ...completo, ...itens } }];
    return jade.gerarTextoCliente(EMPRESA, dados, { semPedido });
  };
  const ok = await gerar({});
  assert.equal(ok.decisao, 'responder');
  assert.match(ok.texto, /Nível 1/);
  assert.doesNotMatch(ok.texto, /gestor|login|perfil/);
  assert.match(chamadasIA[0][2], /nome e um sobrenome/);
  assert.match(jade._test.textoAnalise(dados.chamado), /empresa OU filial/);
  const cpf = await gerar({ cpf: false });
  assert.equal(cpf.decisao, 'devolver');
  assert.match(cpf.texto, /apenas CPF/);
  assert.doesNotMatch(cpf.texto, /gestor|perfil|login|filial|telefone/);
  const local = await gerar({ empresaOuFilial: false });
  assert.match(local.texto, /apenas empresa ou filial/);
  const { cliente } = require('../backend/repositories/cliente-repository').upsertCliente(EMPRESA, { cnpj: '77777777000177', nome: 'Empresa do cadastro' });
  dados.chamado.clienteId = cliente.id;
  const exemplo = await gerar({ empresaOuFilial: false, cpf: false });
  assert.match(exemplo.texto, /apenas CPF por um canal seguro/);
  assert.doesNotMatch(exemplo.texto, /empresa|filial|gestor|perfil|login/i);
  assert.equal((await gerar({ empresaOuFilial: false })).decisao, 'responder');
  assert.equal((await gerar({ cpf: false }, true)).decisao, 'responder');
});

test('serviço marcado: análise e texto sem pedido, pedido da IA recusado e sai IA-RESPONDIDO', async () => {
  const original = chamadoRepo.getChamadoPorNumero;
  chamadoRepo.getChamadoPorNumero = (e, n, ...r) => ({ ...original(e, n, ...r), produto: ' Protheus ', servico: 'DUVIDAS  sistemicas' });
  try {
    await ligar({ modo: 'publicar', usuarioSoftexpert: '995', devolucaoAtiva: true, servicosResponder: ['Dúvidas Sistêmicas'] });
    chamadoNaOrigem('037610');
    respostasIA = [DEVOLVER, RESPOSTA_OK];
    await jade.executarCiclo(EMPRESA, fonte.id);
    const exec = execs()[0];
    assert.equal(exec.decisao, 'responder');
    assert.match(turnos[0].opts.texto, /segue direto para o consultor, sem pedido de informação ao cliente/);
    assert.match(chamadasIA.at(-1)[2], /A decisão é SEMPRE "responder"/);
    const eventos = jade.getAuditoria(EMPRESA, fonte.id, exec.id).eventos;
    assert.ok(eventos.some(e => e.etapa === 'importacao' && /marcado para ir direto como IA-RESPONDIDO/.test(e.resumo || e.mensagem || '')));
    const retorno = eventos.find(e => e.etapa === 'retorno' && e.detalhes?.decisao);
    assert.match(retorno.detalhes.servicoDireto, /DUVIDAS {2}sistemicas/);
    assert.ok(retorno.detalhes.recusas.some(r => /pedido de informação num serviço marcado/.test(r)));
  } finally { chamadoRepo.getChamadoPorNumero = original; }
});

test('037620: serviço marcado com texto que só diz o que o consultor fará sai na 1ª versão; pedido ao cliente continua barrado', async () => {
  const original = chamadoRepo.getChamadoPorNumero;
  chamadoRepo.getChamadoPorNumero = (e, n, ...r) => ({ ...original(e, n, ...r), produto: 'Protheus', servico: 'Dúvidas Sistêmicas' });
  try {
    await ligar({ modo: 'publicar', usuarioSoftexpert: '995', devolucaoAtiva: true, servicosResponder: ['Dúvidas Sistêmicas'] });
    chamadoNaOrigem('037612');
    conferenciaStatus = 'pedido_evidencias';
    conferenciaSolicitaRetorno = false;
    respostasIA = [RESPOSTA_OK, RESPOSTA_OK];
    await jade.executarCiclo(EMPRESA, fonte.id);
    const ok = execs().find(x => x.numeroChamado === '037612');
    assert.equal(ok.decisao, 'responder');
    assert.equal(respostasIA.length, 1, 'uma versão só');
    chamadoNaOrigem('037613');
    conferenciaSolicitaRetorno = true;
    respostasIA = [RESPOSTA_OK, RESPOSTA_OK];
    await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
    assert.match(execs().find(x => x.numeroChamado === '037613').ultimoErro, /divergiram nas 2 versões/);
  } finally { chamadoRepo.getChamadoPorNumero = original; conferenciaStatus = null; conferenciaSolicitaRetorno = null; }
});

test('serviço não marcado segue a decisão normal (pedido de informação continua possível)', async () => {
  const original = chamadoRepo.getChamadoPorNumero;
  chamadoRepo.getChamadoPorNumero = (e, n, ...r) => ({ ...original(e, n, ...r), servico: 'Erro Crítico' });
  try {
    await ligar({ modo: 'publicar', usuarioSoftexpert: '995', devolucaoAtiva: true, servicosResponder: ['Dúvidas Sistêmicas'] });
    chamadoNaOrigem('037611');
    respostasIA = [DEVOLVER];
    await jade.executarCiclo(EMPRESA, fonte.id);
    assert.equal(execs()[0].decisao, 'devolver');
    assert.ok(!turnos[0].opts.texto.includes('segue direto para o consultor'));
    assert.ok(!chamadasIA.at(-1)[2].includes('SEMPRE "responder"'));
  } finally { chamadoRepo.getChamadoPorNumero = original; }
});

test('comparação do serviço: nome inteiro, sem acento/maiúsculas/pontuação; nunca pedaço', () => {
  const s = require('../backend/services/jade-pa-servicos');
  const marcados = ['Apoio em Duvidas Sistemicas', 'Dúvidas Sistêmicas', 'Aplicação de Patch'];
  assert.equal(s.servicoMarcado('apoio em dúvidas sistêmicas', marcados), 'Apoio em Duvidas Sistemicas');
  assert.equal(s.servicoMarcado(' DUVIDAS SISTEMICAS. ', marcados), 'Dúvidas Sistêmicas');
  assert.equal(s.servicoMarcado('Aplicação de Pacotes / Patch / Binário', marcados), null);
  assert.equal(s.servicoMarcado('Dúvidas', marcados), null);
  assert.equal(s.servicoMarcado(null, marcados), null);
  assert.equal(s.servicoMarcado('Dúvidas Sistêmicas', []), null);
  assert.deepEqual(s.listaServicos(['Dúvidas Sistêmicas', 'duvidas sistemicas', ' ', null]), ['Dúvidas Sistêmicas']);
  assert.throws(() => s.validarServicos('Dúvida'), /lista inválida/);
  assert.throws(() => s.validarServicos(Array.from({ length: s.MAX_SERVICOS + 1 }, (_, i) => `Serviço ${i}`)), /no máximo/);
  assert.deepEqual(s.validarServicos(null), []);
});

test('config: marcação gravada, lida e mantida quando o Salvar da página não a envia', async () => {
  await ligar({ servicosResponder: ['Melhoria Sistêmica', 'melhoria sistemica'] });
  assert.deepEqual(jade.getConfig(EMPRESA, fonte.id).servicosResponder, ['Melhoria Sistêmica']);
  await ligar({ intervaloMinutos: 7 });
  assert.deepEqual(jade.getConfig(EMPRESA, fonte.id).servicosResponder, ['Melhoria Sistêmica']);
  await ligar({ servicosResponder: [] });
  assert.deepEqual(jade.getConfig(EMPRESA, fonte.id).servicosResponder, []);
});

test('lista de serviços: só ativos do DYNSERVICOS + marcados; nome só de chamado (renomeado) fica fora; reserva sem cadastro', async () => {
  const jadeRepo = require('../backend/repositories/jade-pa-repository');
  const original = jadeRepo.contarChamadosPorServico;
  let desdePedido;
  jadeRepo.contarChamadosPorServico = (_e, _f, desde) => {
    desdePedido = desde;
    return [{ servico: 'Apoio em Duvidas Sistemicas', total: 10 }, { servico: 'Dúvidas Sistêmicas', total: 5 }, { servico: 'Rotina Padrão', total: 3 }];
  };
  try {
    await ligar({ servicosResponder: ['Rotina Padrão'] });
    origem.servicos = ['Apoio em Dúvidas Sistêmicas', 'Apoio na Geração de Relatórios'];
    const r = await jade.listarServicos(EMPRESA, fonte.id);
    assert.equal(desdePedido, '2025-01-01');
    assert.equal(r.erroSoftExpert, null);
    const porNome = Object.fromEntries(r.servicos.map(s => [s.nome, s]));
    assert.deepEqual(Object.keys(porNome).sort(), ['Apoio em Dúvidas Sistêmicas', 'Apoio na Geração de Relatórios', 'Rotina Padrão']);
    assert.equal(porNome['Apoio em Dúvidas Sistêmicas'].chamadosBase, 10, 'contagem casa pelo nome, ignorando acento');
    assert.equal(porNome['Rotina Padrão'].marcado, true, 'marcado que saiu do cadastro continua listado para desmarcar');
    assert.equal(porNome['Rotina Padrão'].noSoftExpert, false);
    assert.equal(porNome['Rotina Padrão'].chamadosBase, 3);

    origem.servicosErro = 'Agente Local fora do ar';
    const reserva = await jade.listarServicos(EMPRESA, fonte.id);
    assert.match(reserva.erroSoftExpert, /fora do ar/);
    assert.deepEqual(reserva.servicos.map(s => s.nome).sort(), ['Apoio em Duvidas Sistemicas', 'Dúvidas Sistêmicas', 'Rotina Padrão']);
  } finally {
    jadeRepo.contarChamadosPorServico = original;
    delete origem.servicos; delete origem.servicosErro;
    await ligar({ servicosResponder: [] });
  }
});

// ── Serviços direto como IA-RESPONDIDO por produto (2026-12-18) ──
test('serviço marcado na lista do SoftExpert também segue direto como IA-RESPONDIDO', async () => {
  const original = chamadoRepo.getChamadoPorNumero;
  chamadoRepo.getChamadoPorNumero = (e, n, ...r) => ({ ...original(e, n, ...r), produto: 'softexpert', servico: 'Erro Crítico ' });
  try {
    await ligar({ modo: 'publicar', usuarioSoftexpert: '995', devolucaoAtiva: true, servicosResponder: [], servicosResponderSe: ['Erro Crítico'] });
    chamadoNaOrigem('037611');
    respostasIA = [DEVOLVER, RESPOSTA_OK];
    await jade.executarCiclo(EMPRESA, fonte.id);
    const exec = execs()[0];
    assert.equal(exec.decisao, 'responder');
    const eventos = jade.getAuditoria(EMPRESA, fonte.id, exec.id).eventos;
    assert.ok(eventos.some(e => e.etapa === 'importacao' && /marcado para ir direto como IA-RESPONDIDO/.test(e.resumo || e.mensagem || '')));
  } finally {
    chamadoRepo.getChamadoPorNumero = original;
    await ligar({ servicosResponder: [], servicosResponderSe: [] });
  }
});

for (const [produto, lista] of [['SoftExpert', 'servicosResponder'], ['Protheus', 'servicosResponderSe'], [null, 'servicosResponder'], ['Outro', 'servicosResponderSe']]) {
  test('PA não aplica exceção de outro produto a ' + produto, async () => {
    const original = chamadoRepo.getChamadoPorNumero;
    chamadoRepo.getChamadoPorNumero = (...args) => ({ ...original(...args), produto, servico: 'Acessos' });
    try {
      await ligar({ modo: 'publicar', usuarioSoftexpert: '995', devolucaoAtiva: true, [lista]: ['Acessos'] });
      chamadoNaOrigem('037612');
      respostasIA = [DEVOLVER];
      await jade.executarCiclo(EMPRESA, fonte.id);
      assert.equal(execs()[0].decisao, 'devolver');
      assert.ok(envios.at(-1).xml.includes('<urn:ActionSequence>2<'));
    } finally { chamadoRepo.getChamadoPorNumero = original; }
  });
}

test('serviços homônimos mantêm marcação e contagem independentes', async () => {
  const contar = repo.contarChamadosPorServico;
  try {
    origem.servicos = [{ produto: 'Protheus', nome: 'Acessos' }, { produto: 'SoftExpert', nome: 'ACESSOS' }];
    repo.contarChamadosPorServico = (_e, _f, _desde, produto) => [{ servico: 'Acessos', total: { Protheus: 7, SoftExpert: 13 }[produto] }];
    await ligar({ servicosResponder: ['Acessos'], servicosResponderSe: [] });
    const p = await jade.listarServicos(EMPRESA, fonte.id, 'Protheus');
    const se = await jade.listarServicos(EMPRESA, fonte.id, 'SoftExpert');
    assert.deepEqual(p.marcados, ['Acessos']);
    assert.deepEqual(se.marcados, []);
    assert.equal(se.marcacoesAntigas, 0);
    assert.equal(p.servicos[0].chamadosBase, 7);
    assert.equal(se.servicos[0].chamadosBase, 13);
    const ambos = await jade.salvarServicos(EMPRESA, fonte.id, { produto: 'SoftExpert', listados: ['ACESSOS'], marcados: ['ACESSOS'] });
    assert.deepEqual(ambos.servicosResponder, ['Acessos']);
    const final = await jade.salvarServicos(EMPRESA, fonte.id, { produto: 'Protheus', listados: ['Acessos'], marcados: [] });
    assert.deepEqual(final.servicosResponder, []);
    assert.deepEqual(final.servicosResponderSe, ['ACESSOS']);
  } finally { repo.contarChamadosPorServico = contar; delete origem.servicos; }
});

test('lista por produto: cadastro filtrado pelo PRODUTO, marcação antiga aparece no produto certo e salvar separa', async () => {
  try {
    origem.servicos = [{ nome: 'Apoio nas Rotinas Padrões', produto: 'Protheus' }, { nome: 'Dúvidas Sistêmicas', produto: 'Protheus' },
      { nome: 'Erro Crítico', produto: 'SoftExpert' }, { nome: 'Melhoria SE', produto: 'SoftExpert' }];
    // Antes da separação tudo era gravado numa lista só (hoje a do Protheus).
    await ligar({ servicosResponder: ['Dúvidas Sistêmicas', 'Erro Crítico'], servicosResponderSe: [] });
    const p = await jade.listarServicos(EMPRESA, fonte.id, 'Protheus');
    assert.deepEqual(p.servicos.map(s => s.nome), ['Apoio nas Rotinas Padrões', 'Dúvidas Sistêmicas']);
    assert.deepEqual(p.marcados, ['Dúvidas Sistêmicas']);
    const se = await jade.listarServicos(EMPRESA, fonte.id, 'SoftExpert');
    assert.deepEqual(se.servicos.map(s => s.nome), ['Erro Crítico', 'Melhoria SE']);
    assert.deepEqual(se.marcados, ['Erro Crítico']);
    assert.equal(se.marcacoesAntigas, 1);
    await assert.rejects(jade.listarServicos(EMPRESA, fonte.id, 'Outro'), /Produto inválido/);
    // Desmarcar no SoftExpert tira também da lista antiga; o Protheus fica como estava.
    let c = await jade.salvarServicos(EMPRESA, fonte.id, { produto: 'SoftExpert', marcados: ['Melhoria SE'], listados: se.servicos.map(s => s.nome) });
    assert.deepEqual(c.servicosResponder, ['Dúvidas Sistêmicas']);
    assert.deepEqual(c.servicosResponderSe, ['Melhoria SE']);
    c = await jade.salvarServicos(EMPRESA, fonte.id, { produto: 'Protheus', marcados: [], listados: p.servicos.map(s => s.nome) });
    assert.deepEqual([c.servicosResponder, c.servicosResponderSe], [[], ['Melhoria SE']]);
  } finally {
    delete origem.servicos;
    await ligar({ servicosResponder: [], servicosResponderSe: [] });
  }
});

test('lista por produto: salvar o Protheus primeiro não perde o serviço do SoftExpert marcado antes da separação', async () => {
  try {
    origem.servicos = [{ nome: 'Dúvidas Sistêmicas', produto: 'Protheus' }, { nome: 'Erro Crítico', produto: 'SoftExpert' }];
    await ligar({ servicosResponder: ['Dúvidas Sistêmicas', 'Erro Crítico'], servicosResponderSe: [] });
    const p = await jade.listarServicos(EMPRESA, fonte.id, 'Protheus');
    const c = await jade.salvarServicos(EMPRESA, fonte.id, { produto: 'Protheus', marcados: ['Dúvidas Sistêmicas'], listados: p.servicos.map(s => s.nome) });
    assert.deepEqual([c.servicosResponder, c.servicosResponderSe], [['Dúvidas Sistêmicas'], ['Erro Crítico']]);
    assert.deepEqual((await jade.listarServicos(EMPRESA, fonte.id, 'SoftExpert')).marcados, ['Erro Crítico']);
  } finally {
    delete origem.servicos;
    await ligar({ servicosResponder: [], servicosResponderSe: [] });
  }
});

// ── Isolamento do Primeiro Atendimento (18/12/2026) ─────────────────────────
// Coleta, abertura por e-mail e WhatsApp em jobs próprios; o PA não espera por eles
// e não atende chamado da integração antes de a abertura terminar.

const auxiliares = require('../backend/services/jaade-auxiliares');
const aberturaSe = require('../backend/services/softexpert-abertura-service');
const alertaJobs = require('../../../modules/jobs/alerta');

async function esperarAte(cond, ms = 5000) {
  const ate = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > ate) throw new Error('condição não atingida no prazo do teste');
    await new Promise(r => setTimeout(r, 5));
  }
}

// Liga as três automações direto no banco (o teste não depende da validação dos módulos padrão).
function ligarAuxiliares() {
  const modulo = JSON.stringify({ nome: 'Fiscal', familia: 'F' });
  getDB().prepare(`UPDATE jade_pa_config SET coletar_logs = 1, abertura_email = 1, abertura_whatsapp = 1, abertura_email_desde_id = 0,
    abertura_modulo_padrao = ?, abertura_modulo_padrao_se = ?`).run(modulo, modulo);
}

// Histórico, concessões e alertas do banco de Jobs (temporário) zerados por teste.
function limparJobs() {
  for (const tabela of ['jobs_concessoes', 'jobs_execucoes', 'jobs_alertas', 'jobs_eventos', 'jobs_controle']) jobsDb.getDB().prepare(`DELETE FROM ${tabela}`).run();
}

function referenciaNova() { return 'IAS-' + crypto.randomBytes(6).toString('hex').toUpperCase(); }
function abertura({ canal = 'IA-WHATSAPP', estado = 'criada', protocolo = null, minutos = 1, chave = null, referencia = null } = {}) {
  const criado = new Date(Date.now() - minutos * 60000).toISOString();
  const ref = referencia || referenciaNova();
  return Number(getDB().prepare(`INSERT INTO softexpert_aberturas (empresa_id, fonte_id, canal, chave, referencia, estado, protocolo, dados_json, criado_em, atualizado_em)
    VALUES (?, ?, ?, ?, ?, ?, ?, '{}', ?, ?)`).run(EMPRESA, fonte.id, canal, chave || ref, ref, estado, protocolo, criado, criado).lastInsertRowid);
}

// Conclusão como o serviço grava (critério único, PA4-B/PA4-D): estado, solicitante e conferência aprovada.
function concluirComProva(id) {
  const r = getDB().prepare('SELECT * FROM softexpert_aberturas WHERE id = ?').get(id);
  const origemOk = { existe: true, protocolo: r.protocolo, idprocess: r.protocolo, canal: r.canal, cduser: '3', idslapa: 'PA', aberto: true, anexos: 1 };
  getDB().prepare("UPDATE softexpert_aberturas SET estado = 'concluida', dados_json = ?, eventos_json = ? WHERE id = ?")
    .run(JSON.stringify({ cduser: '3' }), JSON.stringify([{ em: new Date().toISOString(), etapa: 'conferencia', resultado: 'conferido', origem: origemOk }]), id);
}

function limparAberturas() {
  getDB().prepare('DELETE FROM softexpert_aberturas').run();
  for (const a of jobsRepo.listarAlertasAbertos()) jobsRepo.fecharAlerta(a.chave);
}

test('isolamento (1): com cada auxiliar preso numa barreira, o PA inicia, termina, solta a trava e roda de novo no horário', { timeout: 30000 }, async t => {
  limparJobs();
  const radar = require('../backend/services/radar-log-service');
  const incidentes = require('../backend/services/radar-incidentes-service');
  const whatsSe = require('../backend/services/jaade-whatsapp-se');
  let soltar;
  const barreira = new Promise(r => { soltar = r; });
  const chamadas = { coleta: 0, email: 0, whats: 0 };
  t.mock.method(radar, 'configuracao', () => ({}));
  t.mock.method(radar, 'coletar', async () => { chamadas.coleta++; await barreira; return { emails: 0, anexos: 0, ocorrencias: 0, rejeitados: 0 }; });
  t.mock.method(incidentes, 'abrirPendentesDoJob', async () => { chamadas.email++; await barreira; return { avaliados: 0, abertos: [], erros: 0 }; });
  t.mock.method(whatsSe, 'ciclo', async () => { chamadas.whats++; await barreira; return { processadas: 0, falhas: 0 }; });
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995', devolucaoAtiva: true, processamentosSimultaneos: 1 });
  ligarAuxiliares();
  const ordem = [];
  const presos = auxiliares.TAREFAS.map(tf => auxiliares.executarNoSite(tf, EMPRESA, fonte.id, { timeoutMs: 60000 })
    .then(r => { ordem.push(`fim ${tf.chave}`); return r; }));
  await esperarAte(() => chamadas.coleta && chamadas.email && chamadas.whats);

  chamadoNaOrigem('037900');
  respostasIA = [RESPOSTA_OK];
  const r1 = await jade.executarCiclo(EMPRESA, fonte.id);
  ordem.push('PA 1 terminou');
  assert.equal(r1.novos, 1);
  assert.equal(r1.radar, undefined);
  let cfg = repo.getConfig(EMPRESA, fonte.id);
  assert.equal(cfg.cicloTravaAte, null, 'trava do PA solta com os auxiliares presos');
  assert.ok(Date.parse(cfg.proximoCicloEm) > Date.now(), 'próximo horário calculado na liberação');
  // Antes do horário o PA não roda de novo.
  assert.equal(await jade.executarCiclo(EMPRESA, fonte.id), null);
  // Relógio controlado: chega o horário.
  getDB().prepare('UPDATE jade_pa_config SET proximo_ciclo_em = ?').run(new Date(0).toISOString());
  chamadoNaOrigem('037901');
  respostasIA = [RESPOSTA_OK];
  const r2 = await jade.executarCiclo(EMPRESA, fonte.id);
  ordem.push('PA 2 terminou');
  assert.equal(r2.novos, 1);
  cfg = repo.getConfig(EMPRESA, fonte.id);
  assert.equal(cfg.cicloTravaAte, null);
  assert.equal(repo.loteEmAndamento(EMPRESA, fonte.id), null);
  // Os dois chamados foram atendidos e publicados (IA-RESPONDIDO) enquanto os auxiliares seguiam presos.
  assert.deepEqual(execs().map(e => `${e.numeroChamado}:${e.estado}:${e.decisao}`).sort(), ['037900:devolvido:responder', '037901:devolvido:responder']);
  // Os três auxiliares continuam presos e nenhum foi chamado de novo pelo PA.
  assert.equal(auxiliares._test.ocupadas.size, 3);
  assert.deepEqual(chamadas, { coleta: 1, email: 1, whats: 1 });
  soltar();
  const fins = await Promise.all(presos);
  assert.deepEqual(fins.map(f => f.resultado), ['vazio', 'vazio', 'vazio']);
  assert.deepEqual(ordem.slice(0, 2), ['PA 1 terminou', 'PA 2 terminou']);
  assert.equal(auxiliares._test.ocupadas.size, 0);
});

test('isolamento (5): Executar agora e leitura agendada do PA não disparam coleta nem abertura; automações antigas desligadas não rodam', async t => {
  limparJobs();
  const radar = require('../backend/services/radar-log-service');
  const incidentes = require('../backend/services/radar-incidentes-service');
  const whatsSe = require('../backend/services/jaade-whatsapp-se');
  const coleta = t.mock.method(radar, 'coletar', async () => ({ emails: 0 }));
  const email = t.mock.method(incidentes, 'abrirPendentesDoJob', async () => null);
  const whats = t.mock.method(whatsSe, 'ciclo', async () => ({ processadas: 0, falhas: 0 }));
  // Configuração antiga: nenhuma automação ligada; modo Simulação.
  await ligar();
  for (const tf of auxiliares.TAREFAS) assert.deepEqual(auxiliares.listarInstancias(tf), [], tf.id);
  assert.deepEqual(auxiliares.tickSite({ servicoNoComando: () => false }), []);
  // Configuração nova com tudo ligado e Publicar.
  await ligar({ modo: 'publicar', usuarioSoftexpert: '995' });
  ligarAuxiliares();
  jade.executarAgora(EMPRESA, fonte.id);
  await aguardarLeitura();
  await jade.executarAvulsa(EMPRESA, fonte.id);
  await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(coleta.mock.callCount(), 0);
  assert.equal(email.mock.callCount(), 0);
  assert.equal(whats.mock.callCount(), 0);
  // As tarefas auxiliares existem, mas só pelo próprio agendador.
  for (const tf of auxiliares.TAREFAS) assert.equal(auxiliares.listarInstancias(tf).length, 1, tf.id);
  // PA desligado: auxiliares param junto (mesma chave geral de hoje).
  await jade.salvarConfig(EMPRESA, fonte.id, { ativo: false });
  for (const tf of auxiliares.TAREFAS) assert.deepEqual(auxiliares.listarInstancias(tf), [], tf.id);
});

test('isolamento (3): manual, IA-EMAIL e IA-WHATSAPP na mesma fila com complemento, N1 e serviço direto; inelegíveis ficam fora', async () => {
  const original = chamadoRepo.getChamadoPorNumero;
  chamadoRepo.getChamadoPorNumero = (e, n, ...r) => ({ ...original(e, n, ...r), ...(n === '038003' ? { produto: 'Protheus', servico: 'Dúvidas Sistêmicas' } : {}) });
  try {
    await ligar({ modo: 'publicar', usuarioSoftexpert: '995', devolucaoAtiva: true, processamentosSimultaneos: 1, servicosResponder: ['Dúvidas Sistêmicas'] });
    chamadoNaOrigem('038001', { canal: null });
    chamadoNaOrigem('038002', { canal: 'IA-EMAIL' });
    chamadoNaOrigem('038003', { canal: 'IA-WHATSAPP' });
    // Inelegíveis em qualquer canal: assumido, finalizado, já posicionado e em outra atividade.
    chamadoNaOrigem('038004', { canal: 'IA-EMAIL', comResp: true });
    chamadoNaOrigem('038005', { canal: 'IA-WHATSAPP', aberto: false });
    chamadoNaOrigem('038006', { canal: 'IA-EMAIL', posOutros: 1 });
    chamadoNaOrigem('038007', { canal: 'IA-WHATSAPP', ativas: ['ATV-03'] });
    // 038001 responde; 038002 pede complemento; 038003 (serviço direto) tenta pedir e é recusado.
    const pedidos = [];
    respostasIA = (prompt) => {
      const n = ['038001', '038002', '038003'].find(x => prompt.includes(x));
      pedidos.push(n);
      if (n === '038002') return DEVOLVER;
      if (n === '038003') return pedidos.filter(x => x === '038003').length === 1 ? DEVOLVER : RESPOSTA_OK;
      return RESPOSTA_OK;
    };
    const r = await jade.executarCiclo(EMPRESA, fonte.id);
    respostasIA = [];
    assert.equal(r.elegiveis, 3);
    const porNumero = Object.fromEntries(execs().map(e => [e.numeroChamado, e]));
    assert.deepEqual(Object.keys(porNumero).sort(), ['038001', '038002', '038003']);
    assert.equal(porNumero['038001'].decisao, 'responder');
    assert.equal(porNumero['038002'].decisao, 'devolver');
    assert.equal(porNumero['038002'].estado, 'devolvido');
    // Serviço direto: pedido da IA recusado, sai como resposta.
    assert.equal(porNumero['038003'].decisao, 'responder');
    const statusDoWorkflow = n => /texto4<\/urn:EntityAttributeID><urn:EntityAttributeValue>([^<]+)</.exec(
      envios.find(e => e.operacao === 'newWorkflowEditData' && e.xml.includes(`PA do chamado ${n}`)).xml)[1];
    assert.equal(statusDoWorkflow('038001'), 'IA-RESPONDIDO');
    assert.equal(statusDoWorkflow('038002'), 'IA-INFORMACAO');
    assert.equal(statusDoWorkflow('038003'), 'IA-RESPONDIDO');
    assert.ok(envios.some(e => e.xml.includes('<urn:WorkflowID>038003</urn:WorkflowID><urn:ActivityID>ATV-JAADE</urn:ActivityID><urn:ActionSequence>3<')));
    // Devolução desativada: o mesmo pedido num chamado de WhatsApp não é publicado.
    await ligar({ devolucaoAtiva: false });
    chamadoNaOrigem('038008', { canal: 'IA-WHATSAPP' });
    respostasIA = [DEVOLVER];
    await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
    const devolucao = execs().find(e => e.numeroChamado === '038008');
    assert.equal(devolucao.estado, 'detectado');
    assert.match(devolucao.ultimoErro, /Pedido de informação desativado/);
  } finally {
    chamadoRepo.getChamadoPorNumero = original;
    await ligar({ servicosResponder: [] });
  }
});

test('abertura (F): chamado com abertura sem conclusão espera; manual segue; concluída libera sem perder o chamado', async t => {
  t.after(limparAberturas);
  await ligar({ processamentosSimultaneos: 1 });
  chamadoNaOrigem('037950', { canal: 'IA-WHATSAPP' });
  chamadoNaOrigem('037951', { canal: null });
  // Workflow criado, IDPROCESS/anexo/conferência ainda pendentes.
  const id = abertura({ estado: 'criada', protocolo: '037950' });
  respostasIA = [RESPOSTA_OK, RESPOSTA_OK];
  let r = await jade.executarCiclo(EMPRESA, fonte.id);
  assert.deepEqual(r.aguardandoAbertura, ['037950']);
  assert.deepEqual(execs().map(e => e.numeroChamado), ['037951']);
  assert.equal(r.aberturasPendentes[0].nivel, 'aguardando');
  // Estados seguintes ainda incompletos continuam esperando.
  for (const estado of ['anexada', 'aguardando_automatica']) {
    getDB().prepare('UPDATE softexpert_aberturas SET estado = ? WHERE id = ?').run(estado, id);
    r = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
    assert.deepEqual(r.aguardandoAbertura, ['037950'], estado);
  }
  // Só o estado, sem a conferência aprovada (registro antigo): continua esperando (PA4-D).
  getDB().prepare("UPDATE softexpert_aberturas SET estado = 'concluida' WHERE id = ?").run(id);
  r = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.deepEqual(r.aguardandoAbertura, ['037950'], 'concluida sem prova');
  // Concluída e conferida na origem: o próximo ciclo atende.
  concluirComProva(id);
  r = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(r.aguardandoAbertura, undefined);
  assert.deepEqual(execs().map(e => e.numeroChamado).sort(), ['037950', '037951']);
});

// Auditoria PA1 (Codex, 18/12/2026): o PA decide com a própria seleção de elegíveis e o banco local.
test('abertura (PA1): nenhuma consulta remota no ciclo do PA; incerta segura só o chamado da mesma referência; manuais seguem em dois ciclos com a correlação fora', async t => {
  t.after(limparAberturas);
  await ligar({ processamentosSimultaneos: 1 });
  // Correlação remota fora do ar: se o PA ainda dependesse dela, o ciclo travaria aqui.
  const correlacao = t.mock.method(require('../backend/services/softexpert-abertura-service'), 'reconciliarPendentes', () => new Promise(() => {}));
  const mesmaRef = referenciaNova();
  // Abertura incompleta (sem número, resposta incerta) do mesmo cliente, canal IA-EMAIL.
  abertura({ canal: 'IA-EMAIL', estado: 'indeterminada', referencia: mesmaRef });
  chamadoNaOrigem('037960', { canal: 'IA-EMAIL', referencia: mesmaRef });   // criado por essa abertura
  chamadoNaOrigem('037961', { canal: null });                               // manual do mesmo cliente
  chamadoNaOrigem('037962', { canal: 'IA-EMAIL', referencia: referenciaNova() }); // outra abertura, já concluída
  chamadoNaOrigem('037963', { canal: 'IA-WHATSAPP' });                       // outro canal
  origem.sqls = [];
  respostasIA = [RESPOSTA_OK, RESPOSTA_OK, RESPOSTA_OK];
  let r = await jade.executarCiclo(EMPRESA, fonte.id);
  assert.deepEqual(r.aguardandoAbertura, ['037960']);
  assert.deepEqual(execs().map(e => e.numeroChamado).sort(), ['037961', '037962', '037963']);
  assert.equal(r.aberturasPendentes[0].numero, '037960', 'correlacionada pela referência vinda da seleção');
  // Segundo ciclo, correlação ainda fora: o manual não espera, o incompleto continua esperando.
  chamadoNaOrigem('037964', { canal: null });
  respostasIA = [RESPOSTA_OK];
  r = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.deepEqual(r.aguardandoAbertura, ['037960']);
  assert.ok(execs().some(e => e.numeroChamado === '037964'), 'manual novo atendido no segundo ciclo');
  assert.equal(origem.sqls.filter(q => q.includes('PARAGRAFO3 LIKE @referencia') || q.includes('MAX(D.TEXTO77)')).length, 0, 'sem correlação remota no caminho do PA');
  assert.equal(correlacao.mock.callCount(), 0, 'reconciliação é do job auxiliar, não do PA');
});

test('abertura (PA1): sem número e sem referência na seleção, origem sem canal informado segura só os novos; manual confirmado segue', async t => {
  t.after(limparAberturas);
  t.after(() => { origem.semDetalhe = false; });
  await ligar({ processamentosSimultaneos: 1 });
  abertura({ canal: 'IA-WHATSAPP', estado: 'enviando' });
  chamadoNaOrigem('037970', { canal: 'IA-WHATSAPP' });   // canal da integração sem a referência: não é desta abertura
  chamadoNaOrigem('037971', { canal: null });            // manual confirmado
  chamadoNaOrigem('037972', { canal: 'IA-EMAIL' });      // outro canal
  respostasIA = [RESPOSTA_OK, RESPOSTA_OK, RESPOSTA_OK];
  let r = await jade.executarCiclo(EMPRESA, fonte.id);
  assert.equal(r.aguardandoAbertura, undefined);
  assert.deepEqual(execs().map(e => e.numeroChamado).sort(), ['037970', '037971', '037972']);
  assert.equal(r.aberturasPendentes[0].correlacao, 'pendente');
  // Origem que não informa canal/referência (linha ausente ≠ manual): só os novos esperam.
  origem.semDetalhe = true;
  chamadoNaOrigem('037973', { canal: null });
  r = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.deepEqual(r.aguardandoAbertura, ['037973']);
  origem.semDetalhe = false;
  respostasIA = [RESPOSTA_OK];
  r = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(r.aguardandoAbertura, undefined, 'com o canal informado, manual confirmado segue');
  assert.ok(execs().some(e => e.numeroChamado === '037973'));
});

// Reauditoria PA1-B (Codex, 18/12/2026): referência copiada num manual não pode reter o manual
// nem liberar o chamado incompleto da integração. Canal + referência oficial; duplicidade não escolhe.
test('abertura (PA1-B): manual com referência copiada não é ligado; vale canal + referência; duplicidade no mesmo canal segura todos', () => {
  const pend = require('../backend/services/jade-pa-aberturas-pendentes');
  const R = 'IAS-000000000001';
  const deps = (lista) => ({ listar: () => lista, fecharAlertas: () => {}, alertar: () => {}, conhecido: () => false });
  const incerta = (canal = 'IA-EMAIL', referencia = R) => [{ id: 1, canal, estado: 'enviando', referencia, protocolo: null, criadoEm: new Date().toISOString() }];
  const adiados = (sel, lista = incerta()) => [...pend.avaliar(1, 'f', sel, deps(lista)).adiados.keys()].sort();
  // Cenário do Codex: manual (canal vazio) com a referência copiada vem antes do e-mail.
  assert.deepEqual(adiados([{ numero: '001', canal: '', referencia: R }, { numero: '002', canal: 'IA-EMAIL', referencia: R }]), ['002']);
  // Ordem invertida: mesmo resultado.
  assert.deepEqual(adiados([{ numero: '002', canal: 'IA-EMAIL', referencia: R }, { numero: '001', canal: '', referencia: R }]), ['002']);
  // A ligação única aparece no item da abertura.
  const r = pend.avaliar(1, 'f', [{ numero: '001', canal: '', referencia: R }, { numero: '002', canal: 'IA-EMAIL', referencia: R }], deps(incerta()));
  assert.equal(r.itens[0].numero, '002');
  // Canal diferente com a mesma referência: não é desta abertura e não espera.
  assert.deepEqual(adiados([{ numero: '003', canal: 'IA-WHATSAPP', referencia: R }]), []);
  // Só o manual com a referência copiada: não espera, e a abertura segue incerta (não "resolvida" pelo manual).
  const so = pend.avaliar(1, 'f', [{ numero: '001', canal: '', referencia: R }], deps(incerta()));
  assert.deepEqual([...so.adiados.keys()], []);
  assert.equal(so.itens[0].numero, null);
  assert.equal(so.itens[0].correlacao, 'pendente');
  // Duplicidade no mesmo canal: nenhum é escolhido, os dois esperam; o manual segue.
  const dup = pend.avaliar(1, 'f', [{ numero: '004', canal: 'IA-EMAIL', referencia: R }, { numero: '001', canal: '', referencia: R },
    { numero: '005', canal: 'IA-EMAIL', referencia: R }], deps(incerta()));
  assert.deepEqual([...dup.adiados.keys()].sort(), ['004', '005']);
  assert.equal(dup.itens[0].numero, null);
  assert.equal(dup.itens[0].correlacao, 'ambigua');
  assert.ok([...dup.adiados.values()].every(v => v.motivo === 'referencia_ambigua'));
  // Mesmo canal, referência oficial de outra abertura (a descrição pode citar a nossa antes): não espera.
  assert.deepEqual(adiados([{ numero: '006', canal: 'IA-EMAIL', referencia: 'IAS-0000000000FF' }]), []);
  // Canal não informado com a mesma referência: não liga, mas espera.
  assert.deepEqual(adiados([{ numero: '007', canal: undefined, referencia: R }]), ['007']);
  // Abertura com protocolo confirmado continua ligada pelo número, sem depender do texto.
  assert.deepEqual(adiados([{ numero: '008', canal: 'IA-EMAIL', referencia: null }, { numero: '009', canal: '', referencia: R }],
    [{ id: 2, canal: 'IA-EMAIL', estado: 'anexada', referencia: R, protocolo: '008', criadoEm: new Date().toISOString() }]), ['008']);
});

test('abertura (PA1-B): no ciclo do PA o manual com referência copiada é atendido e o chamado incompleto do e-mail espera', async t => {
  t.after(limparAberturas);
  await ligar({ processamentosSimultaneos: 1 });
  const ref = referenciaNova();
  abertura({ canal: 'IA-EMAIL', estado: 'enviando', referencia: ref });
  chamadoNaOrigem('037990', { canal: null, referencia: ref });      // manual com a referência copiada, antes do e-mail
  chamadoNaOrigem('037991', { canal: 'IA-EMAIL', referencia: ref }); // criado pela abertura incompleta
  origem.sqls = [];
  respostasIA = [RESPOSTA_OK, RESPOSTA_OK];
  const r = await jade.executarCiclo(EMPRESA, fonte.id);
  assert.deepEqual(r.aguardandoAbertura, ['037991']);
  assert.deepEqual(execs().map(e => e.numeroChamado), ['037990']);
  assert.equal(origem.sqls.filter(q => q.includes('PARAGRAFO3 LIKE @referencia')).length, 0, 'sem correlação remota no caminho do PA');
});

// Reauditoria PA4-D (Codex, 19/12/2026): o PA pode rodar antes do auxiliar. Uma abertura antiga
// marcada "concluida" sem prova válida segura o chamado no próprio PA (só banco local, só os números
// da seleção), também com o auxiliar desligado, e só libera depois de uma conferência válida.
test('abertura (PA4-D): concluída sem prova segura o chamado antes do auxiliar e com ele desligado; libera após conferência válida', async t => {
  t.after(() => { limparAberturas(); delete origem.conferencias; delete origem.conferirErro; });
  await ligar({ processamentosSimultaneos: 1 });
  const ref = referenciaNova();
  const id = abertura({ canal: 'IA-EMAIL', estado: 'concluida', protocolo: '037995', referencia: ref, minutos: 15 });
  getDB().prepare(`UPDATE softexpert_aberturas SET dados_json='{"cduser":"3"}' WHERE id=?`).run(id);
  chamadoNaOrigem('037995', { canal: 'IA-EMAIL', referencia: ref });
  chamadoNaOrigem('037996', { canal: null });                       // manual do mesmo cliente segue
  origem.sqls = [];
  respostasIA = [RESPOSTA_OK, RESPOSTA_OK];
  // 1) PA antes de qualquer auxiliar.
  let r = await jade.executarCiclo(EMPRESA, fonte.id);
  assert.deepEqual(r.aguardandoAbertura, ['037995']);
  assert.deepEqual(execs().map(e => e.numeroChamado), ['037996']);
  assert.equal(r.aberturasPendentes.find(i => i.abertura === id).motivo, 'conclusao_sem_prova');
  assert.equal(origem.sqls.filter(q => q.includes('AS FORM_IDPROCESS') || q.includes('PARAGRAFO3 LIKE @referencia')).length, 0, 'nenhuma consulta remota nova no PA');
  // 2) Auxiliar desligado (a abertura automática por e-mail está desligada): a tarefa continua
  //    habilitada para reconciliar, e o PA segue segurando enquanto ela não roda.
  const aux = require('../backend/services/jaade-auxiliares');
  assert.equal(aux.tarefa('ia-service.jaade-radar-abertura').habilitada({ ativo: true, aberturaEmail: false }, EMPRESA, fonte.id), true);
  r = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.deepEqual(r.aguardandoAbertura, ['037995']);
  assert.equal(execs().filter(e => e.numeroChamado === '037995').length, 0);
  // 3) Reconciliação com a origem fora: continua segurando.
  origem.conferirErro = 'origem fora';
  let rec = await aberturaSe.reconciliarPendentes(EMPRESA, fonte.id, 'IA-EMAIL');
  assert.equal(rec.rebaixadas, 1);
  assert.equal(aberturaSe.consultar(EMPRESA, fonte.id, 'IA-EMAIL', ref).estado, 'aguardando_automatica');
  r = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.deepEqual(r.aguardandoAbertura, ['037995']);
  // 4) Conferência válida: conclui com prova e o PA libera o chamado.
  delete origem.conferirErro;
  origem.conferencias = { '037995': { IDPROCESS: '037995', FGSTATUS: 1, FORM_IDPROCESS: '037995', CDUSER: '3', TEXTO77: 'IA-EMAIL', IDSLAPA: 'PA', ANEXOS: 1, ABERTO: 1 } };
  // O rebaixamento conta como a última mudança: a reconciliação confere 10 min depois dele.
  rec = await aberturaSe.reconciliarPendentes(EMPRESA, fonte.id, 'IA-EMAIL', { agora: Date.now() + 11 * 60000 });
  assert.equal(rec.concluidas, 1);
  assert.equal(aberturaSe.conclusaoComprovada(getDB().prepare('SELECT * FROM softexpert_aberturas WHERE id=?').get(id)), true);
  respostasIA = [RESPOSTA_OK];
  r = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(r.aguardandoAbertura, undefined);
  assert.ok(execs().some(e => e.numeroChamado === '037995'));
});

test('abertura (PA4-D): a verificação do PA só olha os números da seleção e respeita empresa e fonte', () => {
  limparAberturas();
  const semProva = abertura({ canal: 'IA-WHATSAPP', estado: 'concluida', protocolo: '037998' });
  const comProva = abertura({ canal: 'IA-EMAIL', estado: 'criada', protocolo: '037999' });
  concluirComProva(comProva);
  assert.deepEqual(aberturaSe.concluidasSemProva(EMPRESA, 'outra-fonte', ['037998']), [], 'outra fonte não conta');
  assert.deepEqual(aberturaSe.concluidasSemProva(EMPRESA + 1, fonte.id, ['037998']), [], 'outra empresa não conta');
  assert.deepEqual(aberturaSe.concluidasSemProva(EMPRESA, fonte.id, ['000001']), [], 'fora da seleção não conta');
  assert.deepEqual(aberturaSe.concluidasSemProva(EMPRESA, fonte.id, ['037998', '037999']).map(a => a.id), [semProva], 'só a sem prova');
  limparAberturas();
});

test('abertura (F): 30 min sinaliza pendência, 60 min alerta humano e o tempo nunca libera o chamado incompleto', async t => {
  t.after(limparAberturas);
  const enviados = [];
  t.mock.method(alertaJobs, 'enviar', async (texto) => { enviados.push(texto); return { enviado: true }; });
  await ligar({ processamentosSimultaneos: 1 });
  chamadoNaOrigem('037980', { canal: 'IA-EMAIL' });
  const id = abertura({ canal: 'IA-EMAIL', estado: 'criada', protocolo: '037980', minutos: 35 });
  let r = await jade.executarCiclo(EMPRESA, fonte.id);
  assert.equal(r.aberturasPendentes[0].nivel, 'pendencia');
  assert.equal(jobsRepo.listarAlertasAbertos().length, 0);
  getDB().prepare('UPDATE softexpert_aberturas SET criado_em = ? WHERE id = ?').run(new Date(Date.now() - 65 * 60000).toISOString(), id);
  r = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  r = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(r.aberturasPendentes[0].nivel, 'alerta');
  assert.deepEqual(r.aguardandoAbertura, ['037980']);
  assert.equal(execs().length, 0, 'tempo decorrido não libera chamado incompleto');
  await esperarAte(() => enviados.length === 1);
  const alertas = jobsRepo.listarAlertasAbertos();
  assert.equal(alertas.length, 1);
  assert.match(alertas[0].texto, /037980/);
  assert.doesNotMatch(alertas[0].texto, /kelvyn|aprosoja/i);
  assert.ok(jobsRepo.listarEventos().some(e => e.tipo === 'jaade_abertura_pendente'));
  // Lote do job registra aviso (pendência sinalizada) sem virar erro do PA.
  assert.deepEqual(r.erros, []);
  // Concluída com a conferência aprovada: alerta fecha e o chamado é atendido.
  concluirComProva(id);
  respostasIA = [RESPOSTA_OK];
  r = await jade.executarCiclo(EMPRESA, fonte.id, { forcar: true });
  assert.equal(jobsRepo.listarAlertasAbertos().length, 0);
  assert.deepEqual(execs().map(e => e.numeroChamado), ['037980']);
  assert.equal(enviados.length, 1, 'um alerta por situação');
});
