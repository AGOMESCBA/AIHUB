'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { agora } = require('../backend/ids');
const { Atendimento } = require('../backend/atendimento/servico');
const { DespachanteWebhooks } = require('../backend/webhooks/despachante');
const { verificar } = require('../backend/lib/assinatura');

cifra.definirChaveParaTeste(crypto.randomBytes(32));

test('ponta a ponta: consultor envia itsm no IA Talk -> DespachanteWebhooks entrega -> IA Service responde sem ++', async (t) => {
  const dbTalk = abrirBanco({ arquivo: ':memory:' });
  const segredo = 'whsec_' + 'a'.repeat(43);
  const ts = agora();

  dbTalk.prepare("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES ('emp_1', 'J2A', 'j2a', ?, ?)").run(ts, ts);
  dbTalk.prepare("INSERT INTO setores (id, empresa_id, codigo, nome, situacao, automacao_aplicacao_id, criado_em, atualizado_em) VALUES ('set_1', 'emp_1', 'suporte', 'Suporte', 'ativo', NULL, ?, ?)").run(ts, ts);
  dbTalk.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em,
      envio_modo, recebimento_modo, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES ('cn_123', 'emp_1', 'Principal', '5565999991752', 'wweb', 'conectado', ?, 1, 's_cn_123', ?, ?, 'qualquer', 'todos', 'atendimento', 'emp_1', 'set_1')`).run(ts, ts, ts);
  dbTalk.prepare(`INSERT INTO aplicacoes (id, empresa_id, nome, situacao, escopos, webhook_url, webhook_ativo, webhook_segredo_cifrado, criado_em, atualizado_em)
    VALUES ('app_jaade', 'emp_1', 'Jaade', 'ativa', '["mensagens:enviar"]', 'http://127.0.0.1:3000/api/ia-service/jaade/talk/1', 1, ?, ?, ?)`).run(cifra.cifrar(segredo), ts, ts);
  dbTalk.prepare(`INSERT INTO aplicacao_canais (aplicacao_id, canal_id) VALUES ('app_jaade', 'cn_123')`).run();
  dbTalk.prepare(`UPDATE setores SET automacao_aplicacao_id = 'app_jaade' WHERE id = 'set_1'`).run();
  dbTalk.prepare(`INSERT INTO usuarios (id, nome, telefone, situacao, criado_em, atualizado_em)
    VALUES ('usr_cons', 'Alessandro', '5565999995116', 'ativo', ?, ?)`).run(ts, ts);
  dbTalk.prepare(`INSERT INTO membros (id, empresa_id, usuario_id, papel, situacao, criado_em, atualizado_em)
    VALUES ('mb_1', 'emp_1', 'usr_cons', 'admin_empresa', 'ativo', ?, ?)`).run(ts, ts);

  process.env.SVC_DATA_CRYPTO_KEY = crypto.randomBytes(32).toString('hex');
  const dbsSvc = require('../../IA Service/backend/database');
  dbsSvc.inicializarDB(':memory:');
  const filaSvc = require('../../IA Service/backend/services/jaade-talk-fila');
  const { criarConsumidor } = require('../../IA Service/backend/services/jaade-talk-consumidor');
  const clientes = require('../../IA Service/backend/services/radar-clientes-service');

  t.mock.method(require('../../IAHUB/backend/parametros/store'), 'valores', () => ({
    'iatalk.jaade.ativo': true,
    'iatalk.jaade.aplicacao': 'app_jaade',
    'iatalk.jaade.segredo': segredo,
    'iatalk.jaade.atendimento': false,
    'iatalk.jaade.abertura_consultor': true,
    'iatalk.envio.canal': 'cn_123',
  }));
  t.mock.method(require('../../IA Service/backend/repositories/agente-local-repository'), 'listarFontes', () => [
    { id: 'f', nome: 'SE', sistemaOrigem: 'softexpert', ativo: true },
  ]);
  t.mock.method(require('../../IA Service/backend/repositories/jade-pa-repository'), 'getConfig', () => ({
    ativo: true, modo: 'publicar', aberturaWhatsapp: true, intervaloMinutos: 10,
  }));
  t.mock.method(require('../../IA Service/backend/services/softexpert-abertura-service'), 'habilitada', () => true);
  t.mock.method(require('../../IA Service/backend/repositories/agente-local-repository'), 'getFonte', () => ({
    id: 'f', nome: 'SE', sistemaOrigem: 'softexpert', ativo: true,
  }));

  const enviosParaConsultor = [];
  t.mock.method(require('../../IA Service/backend/services/iatalk-envio-service'), 'enviarParaPessoas', async (_e, pessoas, texto) => {
    enviosParaConsultor.push({ pessoas, texto });
    return { total: 1, enviados: 1, falhas: [], destinatarios: [{ mensagemId: 'msg_out_1', estado: 'enfileirado' }] };
  });

  let statusWebhook = null;
  const despachanteWebhooks = new DespachanteWebhooks({
    db: dbTalk,
    fetchFn: async (_url, opts) => {
      const bodyBuf = Buffer.from(opts.body, 'utf8');
      const v = verificar({
        segredo,
        corpo: bodyBuf,
        assinatura: opts.headers['X-Talk-Assinatura'],
        timestamp: opts.headers['X-Talk-Timestamp'],
        toleranciaSeg: 300,
      });
      assert.equal(v.ok, true, 'assinatura do webhook deve ser válida');
      const ev = JSON.parse(opts.body);
      const cfg = filaSvc.configuracao(1);
      statusWebhook = filaSvc.receber(cfg, ev, bodyBuf);
      return { status: statusWebhook };
    },
  });

  const atendimento = new Atendimento({ db: dbTalk, webhooksDespachante: despachanteWebhooks });
  const r = atendimento.receber('cn_123', {
    id_provedor: 'wamid_1',
    de: { tipo: 'telefone', valor: '+5565999995116' },
    tipo: 'texto',
    texto: 'Itsm',
    em: ts,
  });
  assert.deepEqual(r, { consultor: true, comando: 'chamado' });

  await despachanteWebhooks.processar();
  assert.equal(statusWebhook, 202, 'IA Service deve aceitar consultor.chamado com HTTP 202');

  const evDb = dbTalk.prepare("SELECT situacao, ultimo_erro FROM webhook_eventos WHERE tipo = 'consultor.chamado'").get();
  assert.equal(evDb.situacao, 'entregue');
  assert.equal(evDb.ultimo_erro, null);

  const consumidor = criarConsumidor({
    OrquestradorJaade: function () {},
    entregar: async () => true,
    registrarDecisao: async () => true,
  });
  const proc = await consumidor.processarProximo(1);
  assert.equal(proc, true);
  assert.equal(enviosParaConsultor.length, 1);

  // Arquivo que o WhatsApp não entregou: a Jaade avisa, em vez de responder "Anexo adicionado" (27/12).
  atendimento.receber('cn_123', { id_provedor: 'wamid_anexo', de: { tipo: 'telefone', valor: '+5565999995116' }, tipo: 'documento', texto: '', em: ts,
    arquivo_falha: { motivo: 'falhou', detalhe: 'download_falhou', nome: 'error.log.txt', mime: 'text/plain', tamanho: 10 } });
  await despachanteWebhooks.processar();
  await consumidor.processarProximo(1);
  assert.match(enviosParaConsultor.at(-1).texto, /Não consegui receber esse arquivo/);
  enviosParaConsultor.length = 1;
  assert.equal(enviosParaConsultor[0].pessoas[0].telefone, '5565999995116', 'telefone sem + para não virar ++');
  assert.match(enviosParaConsultor[0].texto, /Para qual \*cliente\* deseja abrir o chamado/);
  assert.match(enviosParaConsultor[0].texto, /ex\.: `NOME DA EMPRESA \| NOME DO USUARIO`/);

  t.mock.method(clientes, 'buscarPorClienteEUsuario', async () => [{
    cduser: '444', iduser: '123', solicitante: 'Elson Silva', email: 'e@caieira.com',
    cddepartment: '65', documento: '65', cliente: 'Caieira Ltda', telefone: '65999991111', area: '53',
  }]);
  atendimento.receber('cn_123', {
    id_provedor: 'wamid_2',
    de: { tipo: 'telefone', valor: '+5565999995116' },
    tipo: 'texto',
    texto: 'Caieira | Elson',
    em: ts,
  });
  await despachanteWebhooks.processar();
  await consumidor.processarProximo(1);
  assert.equal(enviosParaConsultor.length, 2);
  assert.match(enviosParaConsultor[1].texto, /Cliente: \*Caieira Ltda\* \(Solicitante: Elson Silva\)/);
  assert.match(enviosParaConsultor[1].texto, /Em qual \*sistema\* isso aconteceu/);
});

test('"novo chamado" e variações abrem chamado igual no IA Talk e na Jaade (27/12: o IA Command passava e ninguém atendia)', () => {
  const { COMANDO_CONSULTOR } = require('../backend/atendimento/servico');
  const { CMD_RE } = require('../../IA Service/backend/services/jaade-consultor-whatsapp');
  for (const re of [COMANDO_CONSULTOR, CMD_RE]) {
    for (const t of ['NOVO CHAMADO', 'novo chamado', 'Abrir novo chamado', 'abrir um novo chamado', 'quero abrir um novo chamado', 'outro chamado', 'abrir outro chamado', 'oi, novo chamado', 'chamado', 'abrir chamado', '/chamado', '1'])
      assert.ok(re.test(t), t);
    for (const t of ['qual o status do novo chamado', 'novo chamado do cliente travou', 'novo', 'bom dia'])
      assert.ok(!re.test(t), t);
  }
});
