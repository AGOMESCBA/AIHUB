'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { inicializarDB, getDB } = require('../backend/database');

process.env.SVC_DATA_CRYPTO_KEY = process.env.SVC_DATA_CRYPTO_KEY || Buffer.alloc(32, 5).toString('hex');
test.before(() => inicializarDB(':memory:'));

const parametros = require('../../IAHUB/backend/parametros/store');
const agente = require('../backend/services/agente-local-service');
const consulta = require('../backend/services/jaade-consulta');
const fontesRepo = require('../backend/repositories/agente-local-repository');
const contatos = require('../backend/services/jaade-talk-contatos');
const { criarConsumidor } = require('../backend/services/jaade-talk-consumidor');
const { OrquestradorJaade } = require('../backend/services/jaade-conversa/orquestrador');
const consultorWa = require('../backend/services/jaade-consultor-whatsapp');

let seqFonte = 0;

test('ehCoordenador e extrairNumeroChamado (texto curto, código OTP e áudio livre)', () => {
  assert.equal(consulta.ehCoordenador({ funcao: 'CLIENTEADM' }), true);
  assert.equal(consulta.ehCoordenador({ funcao: 'clienteadm' }), true);
  assert.equal(consulta.ehCoordenador({ funcao: 'CLIENTEUSER' }), false);
  assert.equal(consulta.ehCoordenador(null), false);

  assert.equal(consulta.extrairNumeroChamado('consultar chamado 037219'), '037219');
  assert.equal(consulta.extrairNumeroChamado('chamado #37219'), '37219');
  assert.equal(consulta.extrairNumeroChamado('123456'), null);
  assert.equal(consulta.extrairNumeroChamado('1'), null);
  assert.equal(
    consulta.extrairNumeroChamado('Oi Jaade, tudo bem? Quero saber como está o chamado 037219 por favor', { livre: true }),
    '037219'
  );
  assert.equal(consulta.pedeConsulta('consultar chamado 037219'), true);
  assert.equal(consulta.pedeConsulta('Lista de chamados EM ABERTO'), true);
  assert.equal(consulta.pedeConsulta('lista de chamados em aberto da CAIEIRA'), true);
  assert.equal(consulta.pedeConsulta('a relação de chamados em aberto da Caieira'), true);
  assert.equal(consulta.pedeConsulta('quais chamados encerrados da Aprosoja em novembro de 2026?'), true);
  assert.equal(consulta.extrairFiltroClienteLista('lista de chamados em aberto da CAIEIRA'), 'CAIEIRA');
  assert.equal(require('../../../packages/frases-chamado').ehConsultaChamado('Lista de chamados EM ABERTO'), true);
  assert.equal(require('../../../packages/frases-chamado').ehConsultaChamado('a relação de chamados em aberto da Caieira'), true);
  assert.equal(require('../../../packages/frases-chamado').ehConsultaChamado('me passa os chamados da Caieira'), true);
  assert.equal(require('../../../packages/frases-chamado').ehConsultaChamado('chamados de dezembro'), true);
  assert.equal(require('../../../packages/frases-chamado').ehConsultaChamado('tem algum chamado da Aprosoja?'), true);
  assert.equal(require('../../../packages/frases-chamado').ehConsultaChamado('quais chamados encerrados da Aprosoja em novembro de 2026?'), true);
  assert.equal(require('../../../packages/frases-chamado').ehConsultaChamado('quantos chamados em aberto da CAIEIRA temos'), false);
});

test('interpretação por IA e fallback determinístico (padrão em_aberto, encerrados, período e segurança)', async t => {
  // 1. IA retorna filtro completo de encerrados + período + cliente
  const resIA = await consulta.interpretarPedidoConsulta(1, 'me passa a relação dos chamados concluídos da Caieira em novembro de 2026', {
    chamarIA: async () => JSON.stringify({
      tipo: 'lista',
      numero: null,
      status: 'encerrado',
      cliente: 'Caieira',
      data_inicio: '2026-11-01',
      data_fim_exclusiva: '2026-12-01',
      periodo_rotulo: 'novembro/2026'
    })
  });
  assert.equal(resIA.tipo, 'lista');
  assert.equal(resIA.status, 'encerrado');
  assert.equal(resIA.cliente, 'Caieira');
  assert.deepEqual(resIA.periodo, { inicio: '2026-11-01', fimExclusivo: '2026-12-01', rotulo: 'novembro/2026' });

  // 2. Fallback determinístico quando IA falha: sem mencionar status -> sempre em_aberto; período 2026
  const resFallback = await consulta.interpretarPedidoConsulta(1, 'chamados da Caieira em 2026', {
    chamarIA: async () => null
  });
  assert.equal(resFallback.status, 'em_aberto');
  assert.deepEqual(resFallback.periodo, { inicio: '2026-01-01', fimExclusivo: '2027-01-01', rotulo: '2026' });

  // 3. Execução SQL para encerrados + período + segurança de coordenador (ignora cliente de outra empresa)
  const queries = [];
  t.mock.method(agente, 'executarSelectNaFonte', async (_e, _f, { sql, params }) => {
    queries.push({ sql, params });
    return [{ IDPROCESS: '036100', DT: '2026-11-15T10:00:00.000Z', DP: 'APROSOJA', RESPONSAVEL: 'ANA', FGSTATUS: 4, AGUARDANDO: null }];
  });

  const respCoord = await consulta.responderAssincrono({
    empresa: 1, fonte: 'f1', ctx: {},
    solicitante: { id: '10', iduser: '001640059199', documento: '07265758000109', funcao: 'CLIENTEADM' },
    cliente: 'APROSOJA',
    texto: 'chamados encerrados da Caieira em novembro de 2026',
    chamarIA: async () => JSON.stringify({
      tipo: 'lista', numero: null, status: 'encerrado', cliente: 'Caieira',
      data_inicio: '2026-11-01', data_fim_exclusiva: '2026-12-01', periodo_rotulo: 'novembro/2026'
    })
  });

  assert.match(queries[0].sql, /W\.FGSTATUS IN \(2, 4, 5\)/);
  assert.match(queries[0].sql, /D\.DT >= CONVERT\(datetime, @dtInicio, 120\)/);
  assert.doesNotMatch(queries[0].sql, /LIKE @clienteFiltro/);
  assert.equal(queries[0].params.cnpj, '07265758000109');
  assert.match(respCoord, /Estes são os chamados encerrados da sua empresa \(\*APROSOJA · novembro\/2026\*\):/);
  assert.match(respCoord, /• \*#036100\* - APROSOJA - Encerrado/);
});

test('consultarChamadoSE: usuário comum filtra empresa + usuário; coordenador filtra só empresa; consultor sem filtro', async t => {
  const chamadasSql = [];
  t.mock.method(agente, 'executarSelectNaFonte', async (_emp, _fonte, { sql, params }) => {
    chamadasSql.push({ sql, params });
    if (sql.includes('FROM DYNITSM D')) {
      return [{
        IDPROCESS: '037219',
        DT: '2026-12-18T13:14:00.000Z',
        CNPJCPF: '07265758000109',
        DP: 'APROSOJA',
        CDUSER: 50,
        IDUSER: '00504251104',
        PRODUTO: 'TOTVS Protheus',
        TITULOCHAMADO: 'Erro NF-e',
        BREVEDESCRICAO: 'Erro ao transmitir NF-e na filial 01.',
        NCHAMADOREF: '24891032',
        RESPONSAVEL: 'ANALISTA',
        FGSTATUS: 1,
        AGUARDANDO: 'RETORNO - ATENDENTE'
      }];
    }
    return [{
      DATAATUAL: '2026-12-27T00:00:00.000Z',
      HORAATUAL: 1766853720,
      RESULTADO: 'Ajuste realizado na base de homologação.'
    }];
  });

  // 1. Usuário comum (CLIENTEUSER)
  const comum = { id: '50', iduser: '00504251104', documento: '07.265.758/0001-09', funcao: 'CLIENTEUSER' };
  const respComum = await consulta.responderAssincrono({
    empresa: 1, fonte: 'f1', ctx: { empresa: 1, aplicacao: 'a', canal: 'c', contato: 'ct' },
    telefone: '+5565999990000', solicitante: comum, texto: 'consultar chamado 037219'
  });
  assert.match(chamadasSql[0].sql, /D\.CDUSER/);
  assert.match(chamadasSql[0].sql, /D\.CNPJCPF/);
  assert.equal(chamadasSql[0].params.cnpj, '07265758000109');
  assert.equal(chamadasSql[0].params.cduser, '50');
  assert.match(respComum, /\*Chamado SE #037219\*/);
  assert.match(respComum, /• \*Cliente:\* APROSOJA/);
  assert.match(respComum, /• \*Andamento:\* Em andamento/);
  assert.match(respComum, /• \*Com quem está:\* Analista \(RETORNO - ATENDENTE\)/);
  assert.match(respComum, /• \*Sistema:\* TOTVS Protheus/);
  assert.match(respComum, /• \*Chamado TOTVS:\* 24891032/);
  assert.match(respComum, /\*Último retorno \(/);
  assert.match(respComum, /Ajuste realizado na base de homologação\./);

  // 2. Coordenador (CLIENTEADM) — só filtra empresa, sem filtro de usuário
  chamadasSql.length = 0;
  const coord = { id: '10', iduser: '001640059199', documento: '07265758000109', funcao: 'CLIENTEADM' };
  await consulta.responderAssincrono({
    empresa: 1, fonte: 'f1', ctx: { empresa: 1, aplicacao: 'a', canal: 'c', contato: 'ct' },
    telefone: '+5565999831313', solicitante: coord, texto: 'chamado 037219'
  });
  assert.match(chamadasSql[0].sql, /D\.CNPJCPF/);
  assert.doesNotMatch(chamadasSql[0].sql, /CAST\(D\.CDUSER/);
  assert.equal(chamadasSql[0].params.cnpj, '07265758000109');

  // 3. Consultor — sem filtro de empresa nem usuário
  chamadasSql.length = 0;
  await consulta.responderAssincrono({
    empresa: 1, fonte: 'f1', ctx: {}, perfil: 'consultor', texto: 'consultar chamado 037219'
  });
  assert.doesNotMatch(chamadasSql[0].sql, /REPLACE\(REPLACE\(REPLACE\(COALESCE\(D\.CNPJCPF/);
  assert.doesNotMatch(chamadasSql[0].sql, /CAST\(D\.CDUSER/);
});

test('rotulo Chamado Softexpert quando PRODUTO for SoftExpert e bloqueio neutro quando sem permissão', async t => {
  t.mock.method(agente, 'executarSelectNaFonte', async (_emp, _fonte, { sql }) => {
    if (sql.includes('FROM DYNITSM D')) {
      return [{
        IDPROCESS: '040001',
        DT: '2026-12-20T10:00:00.000Z',
        PRODUTO: 'SoftExpert',
        BREVEDESCRICAO: 'Ajuste de fluxo BPM.',
        NCHAMADOREF: '998877',
        RESPONSAVEL: null,
        FGSTATUS: 1,
        AGUARDANDO: 'RETORNO - CLIENTE'
      }];
    }
    return [];
  });

  const respSE = await consulta.responderAssincrono({
    empresa: 1, fonte: 'f1', ctx: {}, perfil: 'consultor', texto: 'chamado 040001'
  });
  assert.match(respSE, /• \*Sistema:\* SoftExpert/);
  assert.match(respSE, /• \*Chamado Softexpert:\* 998877/);
  assert.match(respSE, /• \*Com quem está:\* Usuário \(RETORNO - CLIENTE\)/);
  assert.match(respSE, /\*Último retorno:\* Ainda não há retornos registrados\./);

  t.mock.method(agente, 'executarSelectNaFonte', async () => []);
  const negado = await consulta.responderAssincrono({
    empresa: 1, fonte: 'f1', ctx: {},
    solicitante: { id: '50', iduser: '005', documento: '07265758000109', funcao: 'CLIENTEUSER' },
    texto: 'consultar chamado 037219'
  });
  assert.equal(negado, 'Não encontrei o chamado *#037219* disponível para o seu usuário. 😊');
});

test('listagem em aberto por perfil (comum, coordenador e consultor) e consulta por áudio no consumidor', async t => {
  t.mock.method(parametros, 'valores', () => ({
    'iatalk.jaade.maquina_v2': true,
    'iatalk.jaade.dialogo_ia': false,
    'iatalk.jaade.consulta': true,
    'iatalk.jaade.abertura_consultor': true
  }));
  const f = fontesRepo.criarFonte(1, {
    connectionKey: 'f-se-' + (++seqFonte), nome: 'SE', sistemaOrigem: 'softexpert', adapter: 'softexpert-sqlserver', ativo: true
  }).id;
  const db = getDB();
  db.prepare(`INSERT OR IGNORE INTO jaade_talk_responsaveis (empresa, aplicacao, canal, conversa, dono, versao)
    VALUES (1, 'app1', 'can1', 'cv-audio-se', 'jaade', 1)`).run();

  t.mock.method(agente, 'executarSelectNaFonte', async (_emp, _fonte, { sql }) => {
    if (sql.includes('WHERE D.FGENABLED = 1 AND W.FGSTATUS = 1')) {
      return [
        { IDPROCESS: '037180', DT: '2026-12-12T10:00:00.000Z', DP: 'APROSOJA', RESPONSAVEL: 'ANALISTA', AGUARDANDO: 'RETORNO - ATENDENTE' },
        { IDPROCESS: '037219', DT: '2026-12-18T10:00:00.000Z', DP: 'APROSOJA', RESPONSAVEL: null, AGUARDANDO: 'RETORNO - CLIENTE' }
      ];
    }
    return [];
  });

  // Coordenador listando via áudio transcrito no consumidor
  const enviadas = [];
  const consumidor = criarConsumidor({
    OrquestradorJaade,
    entregar: async x => { enviadas.push(x.texto); return true; },
    registrarDecisao: async () => true,
    registroLocal: true,
    resolver: async () => ({
      status: 'verificado',
      fonte: f,
      cliente: 'APROSOJA',
      solicitante: { id: '10', iduser: '001640059199', nome: 'Renner Viana', cddepartment: '47', documento: '07265758000109', funcao: 'CLIENTEADM' }
    })
  });

  await consumidor.tratar('mensagem.recebida', {
    empresa: 1, aplicacao: 'app1', canal: 'can1', conversa: 'cv-audio-se',
    contato: 'ct1', evento: 'ev-audio-1', responsavel: 'jaade', donoCanal: 'talk', responsavel_versao: 1,
    tipo: 'audio',
    midia: { id: 'm1', voz: true, mime: 'audio/ogg', disponivel: true },
    transcricao: { status: 'ok', texto: 'chamados em aberto' },
    instante: Date.now()
  }, '+5565999831313');

  assert.equal(enviadas.length, 1);
  assert.match(enviadas[0], /Estes são os chamados em aberto da sua empresa \(\*APROSOJA\*\):/);
  assert.match(enviadas[0], /• \*#037180\* - APROSOJA - Analista \(RETORNO - ATENDENTE\)/);
  assert.match(enviadas[0], /• \*#037219\* - APROSOJA - Usuário \(RETORNO - CLIENTE\)/);

  // Consultor listando chamados em aberto de um cliente específico via jaade-consultor-whatsapp
  const respConsultor = [];
  t.mock.method(contatos, 'resolver', async () => ({ status: 'verificado' }));
  await consultorWa.tratarEvento({
    empresa: 1, aplicacao: 'app1', canal: 'can1', evento: 'ev-cons-1',
    consultor: { id: '99', nome: 'Consultor Teste', telefone: '+5565999999999' },
    mensagem: { tipo: 'texto', texto: 'lista de chamados em aberto da CAIEIRA' }
  }, { envioFn: async (_e, _c, _ev, texto) => { respConsultor.push(texto); return true; } });

  assert.equal(respConsultor.length, 1);
  assert.match(respConsultor[0], /Estes são os chamados em aberto \(\*CAIEIRA\*\):/);
  assert.match(respConsultor[0], /• \*#037180\* - APROSOJA - Analista \(RETORNO - ATENDENTE\)/);
});

test('abertura consultor: preserva cliente escolhido (CAIEIRA), filtra areas de clientes, exibe módulo/serviço e permite trocar módulo', async t => {
  const clientes = require('../backend/services/radar-clientes-service');
  const waSe = require('../backend/services/jaade-whatsapp-se');
  const f = fontesRepo.criarFonte(1, {
    connectionKey: 'f-se-' + (++seqFonte), nome: 'SE', sistemaOrigem: 'softexpert', adapter: 'softexpert-sqlserver', ativo: true
  }).id;
  t.mock.method(parametros, 'valores', () => ({
    'iatalk.jaade.maquina_v2': true,
    'iatalk.jaade.dialogo_ia': false,
    'iatalk.jaade.consulta': true,
    'iatalk.jaade.abertura_consultor': true
  }));

  // 1. Verifica filtro CDDEPTOWNER IN (52,53) em buscarUsuarioEmTodos e busca fonética Calheira -> CAIEIRA
  const sqls = [];
  t.mock.method(agente, 'executarSelectNaFonte', async (_e, _f, { sql, params }) => {
    sqls.push(sql);
    if (sql.includes('COUNT(DISTINCT u.CDUSER)')) {
      return params?.c0 === '%a%e%r%a%' ? [{ CDDEPARTMENT: 65, IDDEPARTMENT: '65', NMDEPARTMENT: 'CAIEIRA', USUARIOS: 2 }] : [];
    }
    return [];
  });
  const deps = await clientes.buscarDepartamentos(1, f, 'Calheira');
  assert.equal(deps.length, 1);
  assert.equal(deps[0].cliente, 'CAIEIRA');
  assert.match(sqls[0], /d\.CDDEPTOWNER IN \(52,53\)/);

  await clientes.buscarUsuarioEmTodos(1, f, 'Alessandro');
  assert.ok(sqls.some(s => s.includes('FROM ADUSER') && s.includes('d.CDDEPTOWNER IN (52,53)')));

  // 2. Preserva CAIEIRA ao escolher o próprio consultor (Alessandro em J2A EMPRESA), exibe Módulo/Serviço e permite trocar módulo
  t.mock.method(require('../backend/services/jaade-talk-contatos'), 'localizarPorTelefone', async () => [{
    CDUSER: 4, IDUSER: '78195241115', NMUSER: 'Alessandro Gomes', DSUSEREMAIL: 'alessandro@j2a.com.br', IDPHONE: '65999999999'
  }]);
  t.mock.method(clientes, 'buscar', async () => [{
    cduser: '4', iduser: '78195241115', solicitante: 'Alessandro Gomes', cddepartment: '99', documento: '99', cliente: 'J2A EMPRESA', telefone: '65999999999'
  }]);
  t.mock.method(clientes, 'buscarDepartamentos', async () => [{ cddepartment: '65', documento: '65', cliente: 'CAIEIRA', usuarios: 2 }]);
  t.mock.method(clientes, 'buscarUsuariosDoDepartamento', async (_e, _f, _dept, termo) => termo ? [] : [
    { cduser: '10', iduser: '10', solicitante: 'Elson Silva', cddepartment: '65', cliente: 'CAIEIRA' },
    { cduser: '11', iduser: '11', solicitante: 'Maria Souza', cddepartment: '65', cliente: 'CAIEIRA' }
  ]);
  t.mock.method(clientes, 'buscarUsuarioEmTodos', async () => [
    { cduser: '4', iduser: '78195241115', solicitante: 'Alessandro Gomes', cddepartment: '99', documento: '99', cliente: 'J2A EMPRESA', telefone: '65999999999' }
  ]);
  t.mock.method(waSe, 'classificarPrevia', async ({ moduloInformado }) => ({
    modulo: moduloInformado || 'Faturamento',
    servico: 'Suporte Protheus - Incidente',
    servicoOid: 'oid-svc-1',
    modulos: ['Faturamento', 'Livros Fiscais', 'Estoque / Custos']
  }));

  const saidas = [];
  const enviar = async (texto, ev) => {
    saidas.length = 0;
    await consultorWa.tratarEvento({
      empresa: 1, aplicacao: 'app1', canal: 'can1', evento: ev,
      consultor: { id: '4', nome: 'Alessandro Gomes', telefone: '+5565999999999' },
      mensagem: { tipo: 'texto', texto }
    }, { envioFn: async (_e, _c, _ev, resp) => { saidas.push(resp); return true; } });
    return saidas[0] || '';
  };

  await enviar('/chamado', 'ev-c-1');
  await enviar('2', 'ev-c-1b');
  await enviar('CAIEIRA', 'ev-c-2');
  const rPessoa = await enviar('Alessandro', 'ev-c-3');
  assert.match(rPessoa, /Não encontrei \*"Alessandro"\* em \*CAIEIRA\*/);
  const rSis = await enviar('1', 'ev-c-4');
  assert.match(rSis, /Cliente: \*CAIEIRA\*/);
  await enviar('1', 'ev-c-5');
  const resumo1 = await enviar('Erro ao emitir nota fiscal na Sefaz', 'ev-c-6');
  assert.match(resumo1, /• \*Cliente:\* CAIEIRA/);
  assert.match(resumo1, /• \*Solicitante:\* Alessandro Gomes/);
  assert.match(resumo1, /• \*Módulo:\* Faturamento/);
  assert.match(resumo1, /• \*Serviço:\* Suporte Protheus - Incidente/);

  const resumo2 = await enviar('Mude o modulo para estoque', 'ev-c-7');
  assert.match(resumo2, /• \*Cliente:\* CAIEIRA/);
  assert.match(resumo2, /• \*Módulo:\* estoque/i);

  // Também valida que o entendimento por IA (sem depender de verbo/gerúndio) aplica o módulo
  const ent = require('../backend/services/jaade-entendimento-ia').conferir(JSON.stringify({
    acao: 'responder', certeza: 'alta', modulo: 'Estoque', comentario: ''
  }), { mensagem: 'na verdade é estoque', opcoes: [] });
  assert.equal(ent.modulo, 'Estoque');
  assert.equal(ent.trouxeDado, true);
});
