'use strict';

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const dbs = require('../backend/database');
const clientes = require('../backend/services/radar-clientes-service');
const agente = require('../backend/services/agente-local-service');
const consultorSvc = require('../backend/services/jaade-consultor-whatsapp');
const fila = require('../backend/services/jaade-talk-fila');
const se = require('../backend/services/softexpert-abertura-service');
const whatsSe = require('../backend/services/jaade-whatsapp-se');
const solicitacoes = require('../backend/services/jaade-solicitacoes');

let db, respostas, enviosParaPessoas, cfg, sessoesEncerradas;

function registrarProva(chave, protocolo = '000999') {
  if (!db.prepare("SELECT 1 FROM fontes_historicas WHERE id='f'").get()) {
    const fonte = require('../backend/repositories/agente-local-repository').criarFonte(1, { connectionKey: 'se', nome: 'SE', sistemaOrigem: 'softexpert', adapter: 'softexpert-sqlserver', ativo: true });
    db.prepare("UPDATE fontes_historicas SET id='f' WHERE id=?").run(fonte.id);
  }
  const agora = new Date().toISOString();
  const ev = JSON.stringify([{
    em: agora, etapa: 'conferencia', resultado: 'conferido', protocolo,
    origem: { existe: true, protocolo, idprocess: protocolo, canal: 'IA-WHATSAPP', cduser: '444', idslapa: 'PA', aberto: true, anexos: 1 },
  }]);
  db.prepare(`INSERT INTO softexpert_aberturas
    (empresa_id, fonte_id, canal, chave, referencia, estado, protocolo, dados_json, eventos_json, criado_em, atualizado_em)
    VALUES (1, 'f', 'IA-WHATSAPP', ?, ?, 'concluida', ?, ?, ?, ?, ?)`)
    .run(chave, 'REF-' + chave, protocolo, JSON.stringify({ cduser: '444' }), ev, agora, agora);
}

beforeEach((t) => {
  process.env.SVC_DATA_CRYPTO_KEY = crypto.randomBytes(32).toString('hex');
  db = dbs.inicializarDB(':memory:');
  respostas = [];
  enviosParaPessoas = [];
  cfg = { ativo: true, modo: 'publicar', aberturaWhatsapp: true, aberturaModuloPadrao: { nome: 'Fiscal', familia: 'F' }, aberturaServicoPadrao: { oid: 'srv-p', nome: 'Apoio' }, aberturaServicoPadraoSe: { oid: 'srv-se', nome: 'Erro Médio' }, intervaloMinutos: 10 };

  t.mock.method(require('../../IAHUB/backend/parametros/store'), 'valores', () => ({
    'iatalk.jaade.ativo': true,
    'iatalk.jaade.aplicacao': 'app_1',
    'iatalk.jaade.segredo': 'whsec_' + 'a'.repeat(43),
    'iatalk.jaade.atendimento': true,
    'iatalk.jaade.abertura_consultor': true,
    'iatalk.envio.canal': 'cn_123',
  }));
  t.mock.method(require('../backend/repositories/agente-local-repository'), 'listarFontes', () => [
    { id: 'f', nome: 'SE', sistemaOrigem: 'softexpert', ativo: true },
  ]);
  t.mock.method(require('../backend/repositories/agente-local-repository'), 'getFonte', () => ({
    id: 'f', nome: 'SE', sistemaOrigem: 'softexpert', ativo: true,
  }));
  t.mock.method(require('../backend/repositories/jade-pa-repository'), 'getConfig', () => cfg);
  // 24/12: cadastro do próprio consultor pelo telefone (padrão: não encontrado, fluxo de sempre).
  t.mock.method(require('../backend/services/jaade-talk-contatos'), 'localizarPorTelefone', async () => []);
  sessoesEncerradas = [];
  t.mock.method(require('../backend/services/iatalk-envio-service'), 'encerrarSessaoConsultor', async (empresa, x) => { sessoesEncerradas.push({ empresa, ...x }); return { sucesso: true }; });
  t.mock.method(clientes, 'catalogoProtheus', async () => ({ modulos: [{ nome: 'Fiscal', familia: 'F', papel: 'F' }] }));
  t.mock.method(clientes, 'modulosSoftexpert', async () => ({ modulos: [{ nome: 'Workflow', familia: '' }] }));
  cfg.aberturaModuloPadraoSe = { nome: 'Workflow', familia: '' };
  t.mock.method(clientes, 'servicoPorOid', async (_e,_f,oid) => ({ oid, nome: 'Serviço', horas: 4, sla: '4h', nivel: '1' }));
  t.mock.method(se, 'habilitada', () => true);
  t.mock.method(se, 'coordenador', async () => 'coord');
  t.mock.method(se, 'conferir', async () => ({
    existe: true, protocolo: '000999', idprocess: '000999', canal: 'IA-WHATSAPP', cduser: '444', idslapa: 'PA', aberto: true, anexos: 1,
  }));
  t.mock.method(se, 'abrir', async (x) => {
    registrarProva(x.chave, '000999');
    return { estado: 'concluida', protocolo: '000999' };
  });
  t.mock.method(require('../backend/services/iatalk-envio-service'), 'enviarParaPessoas', async (empresa, pessoas, texto, op) => {
    enviosParaPessoas.push({ empresa, pessoas, texto, op });
    return {
      total: pessoas.length,
      enviados: pessoas.length,
      falhas: [],
      destinatarios: pessoas.map((p, i) => ({ nome: p.nome, telefone: p.telefone, mensagemId: `msg_${enviosParaPessoas.length}_${i}`, estado: 'enfileirado' })),
    };
  });
});

test('buscarPorClienteEUsuario consulta ADDEPARTMENT e ADUSER combinados com IDPHONE', async (t) => {
  let capturado = null;
  t.mock.method(agente, 'executarSelectNaFonte', async (_e, _f, q) => {
    capturado = q;
    return [{
      CDUSER: 444, IDUSER: '123', NMUSER: 'Elson Silva', DSUSEREMAIL: 'elson@caieira.com',
      IDPHONE: '65999991111', CDDEPARTMENT: 65, IDDEPARTMENT: '65', NMDEPARTMENT: 'Caieira Ltda',
      NMPOSITION: 'Analista', IDPOSITION: 'ANA', AREA: 53, AREANOME: 'SETOR PRIVADO',
    }];
  });
  const res = await clientes.buscarPorClienteEUsuario(1, 'f', 'Caieira', 'Elson', { aberturaRadar: true });
  assert.match(capturado.sql, /d\.NMDEPARTMENT COLLATE Latin1_General_CI_AI LIKE @c0/);
  assert.match(capturado.sql, /u\.NMUSER COLLATE Latin1_General_CI_AI LIKE @u0 OR u\.DSUSEREMAIL COLLATE Latin1_General_CI_AI LIKE @u0/);
  assert.match(capturado.sql, /u\.IDPHONE/);
  assert.equal(capturado.params.c0, '%Caieira%');
  assert.equal(capturado.params.u0, '%Elson%');
  assert.equal(res.length, 1);
  assert.equal(res[0].telefone, '65999991111');
  assert.equal(res[0].cduser, '444');
});

test('fluxo /itsm em uma linha confirma, grava na fila e job avisa consultor e cliente', async (t) => {
  const pessoa = {
    cduser: '444', iduser: '123', solicitante: 'Elson Silva', email: 'elson@caieira.com',
    cddepartment: '65', documento: '65', cliente: 'Caieira Ltda', telefone: '65999991111', area: '53',
  };
  t.mock.method(clientes, 'buscarPorClienteEUsuario', async () => [pessoa]);
  t.mock.method(clientes, 'buscar', async () => [pessoa]);

  const envioFn = async (_e, _c, _ev, texto) => respostas.push(texto);
  const baseCtx = {
    empresa: 1, aplicacao: 'app_1', canal: 'cn_123',
    consultor: { id: 'u_cons', nome: 'Carlos Consultor', telefone: '5565988887777' },
  };

  await consultorSvc.tratarEvento({
    ...baseCtx, evento: 'ev1',
    mensagem: { texto: '/itsm Caieira | Elson | Protheus | Producao | Erro ao emitir NFe' },
  }, { envioFn });
  assert.match(respostas.at(-1), /Confira os dados para abertura do chamado/);
  assert.match(respostas.at(-1), /Elson Silva/);
  assert.match(respostas.at(-1), /sim \(WhatsApp cadastrado\)/);

  await consultorSvc.tratarEvento({
    ...baseCtx, evento: 'ev2',
    mensagem: { texto: '1' },
  }, { envioFn });
  assert.match(respostas.at(-1), /Protocolo local: \*JA-00000001\*/);

  const resumo = await whatsSe.ciclo(1, 'f', () => true);
  assert.equal(resumo.processadas, 1);
  assert.equal(enviosParaPessoas.length, 2);
  assert.equal(enviosParaPessoas[0].pessoas[0].telefone, '5565988887777');
  assert.match(enviosParaPessoas[0].texto, /000999/);
  assert.equal(enviosParaPessoas[1].pessoas[0].telefone, '5565999991111');
  assert.match(enviosParaPessoas[1].texto, /000999/);

  const row = db.prepare('SELECT * FROM jaade_solicitacoes WHERE id=1').get();
  assert.equal(row.idprocess, '000999');
  assert.equal(row.aviso, 'enfileirado');
  assert.equal(row.aviso_consultor_status, 'enfileirado');
  assert.equal(row.aviso_cliente_status, 'enfileirado');

  t.mock.method(require('../backend/services/iatalk-envio-service'), 'situacaoDasMensagens', async (_e, ids) => {
    const out = {};
    for (const id of ids) out[id] = { estado: 'entregue' };
    return out;
  });
  const atualizadas = await whatsSe.atualizarStatusAvisos(1, 'f');
  assert.equal(atualizadas, 1);

  const item = solicitacoes.consultar(1, 'f', 1);
  assert.equal(item.avisoClienteStatus, 'entregue');
  assert.equal(item.avisoConsultorStatus, 'entregue');
  assert.equal(item.consultorNome, 'Carlos Consultor');
  assert.equal(item.vinculada, true);
});

test('consultar não lança erro 500 quando há rascunho de consultor com solicitante null', async () => {
  const envioFn = async () => {};
  await consultorSvc.tratarEvento({
    empresa: 1, aplicacao: 'app_1', canal: 'cn_123', evento: 'ev_rasc_null',
    consultor: { id: 'u_null', nome: 'Carlos', telefone: '5565988887777' },
    mensagem: { texto: 'Itsm' },
  }, { envioFn });
  const lista = solicitacoes.consultar(1, 'f');
  assert.equal(lista.length, 1);
  assert.equal(lista[0].nome, 'Consultor: Carlos');
  assert.equal(lista[0].cliente, '—');
});

test('fluxo guiado /chamado com múltiplos cadastros e cliente sem telefone no SoftExpert', async (t) => {
  const opcoes = [
    { cduser: '444', iduser: '123', solicitante: 'Elson Matriz', email: 'e1@caieira.com', cddepartment: '65', documento: '65', cliente: 'Caieira Matriz', telefone: '', area: '53' },
    { cduser: '445', iduser: '124', solicitante: 'Elson Filial', email: 'e2@caieira.com', cddepartment: '66', documento: '66', cliente: 'Caieira Filial', telefone: '', area: '53' },
  ];
  t.mock.method(clientes, 'buscarPorClienteEUsuario', async () => opcoes);
  t.mock.method(clientes, 'buscar', async () => [opcoes[0]]);

  const envioFn = async (_e, _c, _ev, texto) => respostas.push(texto);
  const ctx = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id: 'u_cons', nome: 'Carlos', telefone: '5565988887777' } };

  await consultorSvc.tratarEvento({ ...ctx, evento: 'g1', mensagem: { texto: '/chamado' } }, { envioFn });
  assert.match(respostas.at(-1), /Para qual \*cliente\* deseja abrir o chamado\?/);
  assert.match(respostas.at(-1), /ex\.: `NOME DA EMPRESA \| NOME DO USUARIO`/);
  assert.doesNotMatch(respostas.at(-1), /Caieira|Elson/);

  await consultorSvc.tratarEvento({ ...ctx, evento: 'g2', mensagem: { texto: 'Caieira | Elson' } }, { envioFn });
  assert.match(respostas.at(-1), /1 - Elson Matriz/);
  assert.match(respostas.at(-1), /2 - Elson Filial/);

  await consultorSvc.tratarEvento({ ...ctx, evento: 'g3', mensagem: { texto: '1' } }, { envioFn });
  assert.match(respostas.at(-1), /Em qual \*sistema\*/);

  await consultorSvc.tratarEvento({ ...ctx, evento: 'g4', mensagem: { texto: '2' } }, { envioFn });
  assert.match(respostas.at(-1), /Pode me contar com suas palavras/);

  await consultorSvc.tratarEvento({ ...ctx, evento: 'g6', mensagem: { texto: 'Workflow travado na atividade' } }, { envioFn });
  assert.match(respostas.at(-1), /não \(sem telefone no SoftExpert\)/);

  await consultorSvc.tratarEvento({ ...ctx, evento: 'g7', mensagem: { texto: 'sim' } }, { envioFn });
  assert.match(respostas.at(-1), /JA-00000001/);

  await whatsSe.ciclo(1, 'f', () => true);
  assert.equal(enviosParaPessoas.length, 1);
  const row = db.prepare('SELECT * FROM jaade_solicitacoes WHERE id=1').get();
  assert.equal(row.aviso_consultor_status, 'enfileirado');
  assert.equal(row.aviso_cliente_status, 'sem_telefone');
});

test('reconhece itsm, chamado e pedido natural sem barra inicial', async (t) => {
  const pessoa = {
    cduser: '444', iduser: '123', solicitante: 'Elson Silva', email: 'elson@caieira.com',
    cddepartment: '65', documento: '65', cliente: 'Caieira Ltda', telefone: '65999991111', area: '53',
  };
  t.mock.method(clientes, 'buscarPorClienteEUsuario', async () => [pessoa]);
  const envioFn = async (_e, _c, _ev, texto) => respostas.push(texto);
  const ctx = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id: 'u_cons2', nome: 'Carlos', telefone: '5565988887777' } };

  await consultorSvc.tratarEvento({ ...ctx, evento: 'sb1', mensagem: { texto: 'Itsm' } }, { envioFn });
  assert.match(respostas.at(-1), /Para qual \*cliente\* deseja abrir o chamado\?/);

  await consultorSvc.tratarEvento({ ...ctx, evento: 'sb2', mensagem: { texto: 'Caieira | Elson' } }, { envioFn });
  assert.match(respostas.at(-1), /Em qual \*sistema\*/);

  const ctx3 = { ...ctx, consultor: { id: 'u_cons3', nome: 'Carlos', telefone: '5565988887777' } };
  await consultorSvc.tratarEvento({ ...ctx3, evento: 'sb3', mensagem: { texto: 'Chamado Caieira | Elson' } }, { envioFn });
  assert.match(respostas.at(-1), /Em qual \*sistema\*/);
});

test('jaade-talk-fila aceita evento consultor.chamado quando parâmetro está ativo', () => {
  const cfgFila = fila.configuracao(1);
  const ev = {
    id: 'evt_cons_1',
    tipo: 'consultor.chamado',
    em: new Date().toISOString(),
    dados: {
      canal: 'cn_123',
      consultor: { id: 'u1', nome: 'Carlos', telefone: '5565988887777' },
      mensagem: { id: 'm1', tipo: 'texto', texto: '/itsm Caieira | Elson' },
    },
  };
  const status = fila.receber(cfgFila, ev, Buffer.from(JSON.stringify(ev)));
  assert.equal(status, 202);
  const row = db.prepare("SELECT * FROM jaade_talk_eventos WHERE evento='evt_cons_1'").get();
  assert.equal(row.estado, 'pendente');
  assert.equal(row.conversa, 'consultor:u1');
});

test('anexo de mídia enviado pelo consultor é baixado do IA Talk e enviado ao SoftExpert', async (t) => {
  const pessoa = {
    cduser: '444', iduser: '123', solicitante: 'Elson Silva', email: 'elson@caieira.com',
    cddepartment: '65', documento: '65', cliente: 'Caieira Ltda', telefone: '65999991111', area: '53',
  };
  t.mock.method(clientes, 'buscarPorClienteEUsuario', async () => [pessoa]);
  t.mock.method(clientes, 'buscar', async () => [pessoa]);

  const iatalkEnvio = require('../backend/services/iatalk-envio-service');
  const baixadas = [];
  t.mock.method(iatalkEnvio, 'baixarMidia', async (empresa, midiaId) => {
    baixadas.push({ empresa, midiaId });
    return { nome: 'danfe.png', mime: 'image/png', conteudo: Buffer.from('PNG_FAKE_BYTES') };
  });

  const aberturas = [];
  t.mock.method(se, 'abrir', async (x) => {
    aberturas.push(x);
    registrarProva(x.chave, '000999');
    return { estado: 'concluida', protocolo: '000999' };
  });

  const envioFn = async (_e, _c, _ev, texto) => respostas.push(texto);
  const ctx = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id: 'u_mid', nome: 'Carlos', telefone: '5565988887777' } };

  await consultorSvc.tratarEvento({ ...ctx, evento: 'm1', mensagem: { texto: '/itsm Caieira | Elson' } }, { envioFn });
  await consultorSvc.tratarEvento({ ...ctx, evento: 'm2', mensagem: { texto: '1' } }, { envioFn });
  await consultorSvc.tratarEvento({
    ...ctx,
    evento: 'm4',
    mensagem: { texto: 'Erro no DANFE', midia: { id: 'mid_99', nome: 'danfe.png', mime: 'image/png' } },
  }, { envioFn });
  assert.match(respostas.at(-1), /Anexos:\* 1 arquivo\(s\) \(danfe\.png\)/);

  await consultorSvc.tratarEvento({ ...ctx, evento: 'm5', mensagem: { texto: '1' } }, { envioFn });
  assert.match(respostas.at(-1), /JA-00000001/);

  await whatsSe.ciclo(1, 'f', () => true);
  assert.deepEqual(baixadas, [{ empresa: 1, midiaId: 'mid_99' }]);
  assert.equal(aberturas.length, 1);
  assert.equal(aberturas[0].arquivo.nome, 'danfe.png');
  assert.equal(aberturas[0].arquivo.conteudo.toString(), 'PNG_FAKE_BYTES');
});

test('limite máximo de 1 anexo por chamado no consultor', async (t) => {
  const pessoa = {
    cduser: '444', iduser: '123', solicitante: 'Elson Silva', email: 'elson@caieira.com',
    cddepartment: '65', documento: '65', cliente: 'Caieira Ltda', telefone: '65999991111', area: '53',
  };
  t.mock.method(clientes, 'buscarPorClienteEUsuario', async () => [pessoa]);
  const envioFn = async (_e, _c, _ev, texto) => respostas.push(texto);
  const ctx = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id: 'u_lim', nome: 'Carlos', telefone: '5565988887777' } };

  await consultorSvc.tratarEvento({ ...ctx, evento: 'l1', mensagem: { texto: '/itsm Caieira | Elson' } }, { envioFn });
  await consultorSvc.tratarEvento({ ...ctx, evento: 'l2', mensagem: { texto: '1' } }, { envioFn });
  await consultorSvc.tratarEvento({ ...ctx, evento: 'l4', mensagem: { texto: 'Erro fiscal', midia: { id: 'a1', nome: 'f1.png' } } }, { envioFn });
  await consultorSvc.tratarEvento({ ...ctx, evento: 'l5', mensagem: { texto: '', midia: { id: 'a2', nome: 'f2.png' } } }, { envioFn });
  assert.match(respostas.at(-1), /já possui 1 anexo salvo/i);
  assert.match(respostas.at(-1), /Anexos:\* 1 arquivo\(s\) \(f1\.png\)/);
});

test('24/12: busca guiada — cliente no SoftExpert (1 ou vários) e depois o usuário (lista ou nome)', async (t) => {
  const u1 = { cduser: '444', iduser: '123', solicitante: 'Elson Silva', cddepartment: '65', cliente: 'Caieira Matriz', telefone: '65999991111' };
  const u2 = { cduser: '445', iduser: '124', solicitante: 'Maria Souza', cddepartment: '65', cliente: 'Caieira Matriz', telefone: '' };
  let deps = [{ cddepartment: '65', documento: '65', cliente: 'Caieira Matriz', usuarios: 1 }];
  let usuarios = [u1];
  const chamadasDept = [];
  t.mock.method(clientes, 'buscarDepartamentos', async (_e, _f, termo) => { chamadasDept.push(termo); return deps; });
  t.mock.method(clientes, 'buscarUsuariosDoDepartamento', async (_e, _f, dept, termo) => {
    assert.equal(dept, '65');
    return termo ? usuarios.filter(u => u.solicitante.toLowerCase().includes(termo.toLowerCase())) : usuarios;
  });
  const envioFn = async (_e, _c, _ev, texto) => respostas.push(texto);

  // 1 cliente com 1 usuário: escolhe direto e pede o sistema.
  const ctx1 = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id: 'u_like1', nome: 'Carlos', telefone: '5565988887777' } };
  await consultorSvc.tratarEvento({ ...ctx1, evento: 'lk1', mensagem: { texto: 'Quero abrir um chamado' } }, { envioFn });
  assert.match(respostas.at(-1), /Para qual \*cliente\* deseja abrir o chamado\?/);
  await consultorSvc.tratarEvento({ ...ctx1, evento: 'lk2', mensagem: { texto: 'caiéira' } }, { envioFn });
  assert.equal(chamadasDept.at(-1), 'caiéira');
  assert.match(respostas.at(-1), /Cliente: \*Caieira Matriz\* \(Solicitante: Elson Silva\)/);
  assert.match(respostas.at(-1), /Em qual \*sistema\*/);

  // Vários clientes: lista numerada; depois lista de usuários do cliente; texto procura no cliente.
  deps = [
    { cddepartment: '65', documento: '65', cliente: 'Caieira Matriz', usuarios: 2 },
    { cddepartment: '66', documento: '66', cliente: 'Caieira Filial', usuarios: 3 },
  ];
  usuarios = [u1, u2];
  const ctx2 = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id: 'u_like2', nome: 'Carlos', telefone: '5565988887777' } };
  await consultorSvc.tratarEvento({ ...ctx2, evento: 'lk3', mensagem: { texto: 'chamado' } }, { envioFn });
  await consultorSvc.tratarEvento({ ...ctx2, evento: 'lk4', mensagem: { texto: 'Caieira' } }, { envioFn });
  assert.match(respostas.at(-1), /Encontrei mais de um cliente/);
  assert.match(respostas.at(-1), /1 - Caieira Matriz/);
  assert.match(respostas.at(-1), /2 - Caieira Filial/);
  await consultorSvc.tratarEvento({ ...ctx2, evento: 'lk5', mensagem: { texto: '9' } }, { envioFn });
  assert.match(respostas.at(-1), /Opção inválida/);
  await consultorSvc.tratarEvento({ ...ctx2, evento: 'lk6', mensagem: { texto: '1' } }, { envioFn });
  assert.match(respostas.at(-1), /Cliente: \*Caieira Matriz\*\.\nQuem é o \*solicitante\*/);
  assert.match(respostas.at(-1), /1 - Elson Silva\n2 - Maria Souza/);
  assert.doesNotMatch(respostas.at(-1), /\(Caieira Matriz\)/);
  await consultorSvc.tratarEvento({ ...ctx2, evento: 'lk7', mensagem: { texto: 'maria' } }, { envioFn });
  assert.match(respostas.at(-1), /Cliente: \*Caieira Matriz\* \(Solicitante: Maria Souza\)/);
  assert.match(respostas.at(-1), /Em qual \*sistema\*/);
});

test('24/12: cliente com mais de 10 usuários pergunta o nome; fora do cliente oferece os de outros clientes', async (t) => {
  const muitos = Array.from({ length: 12 }, (_, i) => ({ cduser: String(500 + i), iduser: 'x' + i, solicitante: 'Usuario ' + i, cddepartment: '65', cliente: 'J2A EMPRESA', telefone: '' }));
  t.mock.method(clientes, 'buscarDepartamentos', async () => [{ cddepartment: '65', documento: '65', cliente: 'J2A EMPRESA', usuarios: 12 }]);
  t.mock.method(clientes, 'buscarUsuariosDoDepartamento', async (_e, _f, _d, termo) => (termo ? [] : muitos));
  const edson = { cduser: '124', iduser: 'ea', solicitante: 'Edson Assis', cddepartment: '7', cliente: 'Central de Recursos', telefone: '65999990000' };
  const outros = t.mock.method(clientes, 'buscarUsuarioEmTodos', async () => [edson]);
  const envioFn = async (_e, _c, _ev, texto) => respostas.push(texto);
  const ctx = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id: 'u_m', nome: 'Carlos', telefone: '5565988887777' } };
  await consultorSvc.tratarEvento({ ...ctx, evento: 'm1', mensagem: { texto: '/chamado' } }, { envioFn });
  await consultorSvc.tratarEvento({ ...ctx, evento: 'm2', mensagem: { texto: 'j2a' } }, { envioFn });
  assert.match(respostas.at(-1), /Cliente: \*J2A EMPRESA\*\.\nQual o \*usuário\* \(solicitante\)\? Digite parte do nome/);
  await consultorSvc.tratarEvento({ ...ctx, evento: 'm3', mensagem: { texto: 'edson' } }, { envioFn });
  assert.equal(outros.mock.calls.at(-1).arguments[2], 'edson');
  assert.match(respostas.at(-1), /Não encontrei \*"edson"\* em \*J2A EMPRESA\*\. Encontrei em outros clientes:\n1 - Edson Assis \(Central de Recursos\)/);
  assert.match(respostas.at(-1), /digite outro nome para procurar em \*J2A EMPRESA\*/);
  // Texto de novo: volta a procurar no cliente escolhido.
  await consultorSvc.tratarEvento({ ...ctx, evento: 'm4', mensagem: { texto: 'joao' } }, { envioFn });
  assert.match(respostas.at(-1), /Não encontrei \*"joao"\* em \*J2A EMPRESA\*/);
  await consultorSvc.tratarEvento({ ...ctx, evento: 'm5', mensagem: { texto: '1' } }, { envioFn });
  assert.match(respostas.at(-1), /Cliente: \*Central de Recursos\* \(Solicitante: Edson Assis\)/);
});

test('24/12: atalho numa linha aceita |, ; e / (barra só com duas partes); sem achar oferece o usuário em outros clientes', async (t) => {
  const chamadas = [];
  let achados = [];
  t.mock.method(clientes, 'buscarPorClienteEUsuario', async (_e, _f, cli, usu) => { chamadas.push([cli, usu]); return achados; });
  const deptTermos = [];
  t.mock.method(clientes, 'buscarDepartamentos', async (_e, _f, termo) => { deptTermos.push(termo); return []; });
  const edson = { cduser: '124', iduser: 'ea', solicitante: 'Edson Assis', cddepartment: '7', cliente: 'Central de Recursos', telefone: '' };
  let emTodos = [edson];
  t.mock.method(clientes, 'buscarUsuarioEmTodos', async () => emTodos);
  const envioFn = async (_e, _c, _ev, texto) => respostas.push(texto);
  let n = 0;
  const novo = async (texto) => {
    const ctx = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id: 'u_at' + (++n), nome: 'Carlos', telefone: '5565988887777' } };
    await consultorSvc.tratarEvento({ ...ctx, evento: 'at' + n + 'a', mensagem: { texto: '/chamado' } }, { envioFn });
    await consultorSvc.tratarEvento({ ...ctx, evento: 'at' + n + 'b', mensagem: { texto } }, { envioFn });
    return ctx;
  };

  await novo('J2A / EDSON');
  assert.deepEqual(chamadas.at(-1), ['J2A', 'EDSON']);
  // "/" sem achar: tenta o texto inteiro como cliente, depois o usuário em todos os clientes.
  assert.equal(deptTermos.at(-1), 'J2A / EDSON');
  assert.match(respostas.at(-1), /Não encontrei \*"EDSON"\* em \*"J2A"\*\. Encontrei estes cadastros com esse nome:\n1 - Edson Assis \(Central de Recursos\)/);

  await novo('J2A; Edson');
  assert.deepEqual(chamadas.at(-1), ['J2A', 'Edson']);

  const antes = chamadas.length;
  await novo('A/C Comércio');
  assert.equal(chamadas.length, antes, 'barra com parte de uma letra é nome de cliente');
  assert.equal(deptTermos.at(-1), 'A/C Comércio');

  emTodos = [];
  await novo('J2A | Ninguem');
  assert.match(respostas.at(-1), /Não encontrei \*"Ninguem"\* ativo em \*"J2A"\* nem em outro cliente/);
  assert.match(respostas.at(-1), /ex\.: `NOME DA EMPRESA \| NOME DO USUARIO`/);

  // Achou um só: segue para o sistema.
  achados = [{ cduser: '124', iduser: 'ea', solicitante: 'Edson Assis', cddepartment: '65', cliente: 'J2A EMPRESA', telefone: '' }];
  await novo('j2a/edson');
  assert.match(respostas.at(-1), /Cliente: \*J2A EMPRESA\* \(Solicitante: Edson Assis\)/);
});

test('24/12: /itsm numa linha com ";" guarda sistema e relato; nome sem cliente cai na lista de usuários', async (t) => {
  t.mock.method(clientes, 'buscarPorClienteEUsuario', async () => [{ cduser: '444', iduser: '123', solicitante: 'Elson Silva', cddepartment: '65', cliente: 'Caieira Ltda', telefone: '' }]);
  const envioFn = async (_e, _c, _ev, texto) => respostas.push(texto);
  const ctx = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id: 'u_pv', nome: 'Carlos', telefone: '5565988887777' } };
  await consultorSvc.tratarEvento({ ...ctx, evento: 'pv1', mensagem: { texto: '/itsm Caieira; Elson; Protheus; Producao; Erro ao emitir NFe' } }, { envioFn });
  assert.match(respostas.at(-1), /Confira os dados para abertura do chamado/);
  assert.match(respostas.at(-1), /Erro ao emitir NFe/);

  t.mock.method(clientes, 'buscarDepartamentos', async () => []);
  t.mock.method(clientes, 'buscarUsuarioEmTodos', async () => [
    { cduser: '641', iduser: 'jd', solicitante: 'João Domingos', cddepartment: '65', cliente: 'J2A EMPRESA', telefone: '' },
    { cduser: '641', iduser: 'jd', solicitante: 'João Domingos', cddepartment: '7', cliente: 'Central de Recursos', telefone: '' },
  ]);
  const ctx2 = { ...ctx, consultor: { id: 'u_pv2', nome: 'Carlos', telefone: '5565988887777' } };
  await consultorSvc.tratarEvento({ ...ctx2, evento: 'pv2', mensagem: { texto: '/chamado' } }, { envioFn });
  await consultorSvc.tratarEvento({ ...ctx2, evento: 'pv3', mensagem: { texto: 'joao domingos' } }, { envioFn });
  assert.match(respostas.at(-1), /Não encontrei cliente com \*"joao domingos"\*, mas encontrei estes usuários/);
  assert.match(respostas.at(-1), /1 - João Domingos \(J2A EMPRESA\)\n2 - João Domingos \(Central de Recursos\)/);
  await consultorSvc.tratarEvento({ ...ctx2, evento: 'pv4', mensagem: { texto: '1' } }, { envioFn });
  assert.match(respostas.at(-1), /Cliente: \*J2A EMPRESA\* \(Solicitante: João Domingos\)/);
});

test('24/12 (teste real): quem tem o termo no nome vem antes; e-mail só conta se nenhum nome bate', async (t) => {
  let linhas = [
    { CDUSER: 1, NMUSER: 'Henrique Borges', DSUSEREMAIL: 'edson.x@fonnet.com', CDDEPARTMENT: 3, NMDEPARTMENT: 'FonNet' },
    { CDUSER: 124, NMUSER: 'Edson Assis', DSUSEREMAIL: 'ea@j2a.com', CDDEPARTMENT: 65, NMDEPARTMENT: 'J2A EMPRESA' },
    { CDUSER: 124, NMUSER: 'Edson Assis', DSUSEREMAIL: 'ea@j2a.com', CDDEPARTMENT: 65, NMDEPARTMENT: 'J2A EMPRESA' },
  ];
  let sql = '';
  t.mock.method(agente, 'executarSelectNaFonte', async (_e, _f, q) => { sql = q.sql; return linhas; });
  const r = await clientes.buscarUsuarioEmTodos(1, 'f', 'édson');
  assert.match(sql, /ORDER BY CASE WHEN u\.NMUSER COLLATE Latin1_General_CI_AI LIKE @u0 THEN 0 ELSE 1 END, d\.NMDEPARTMENT/);
  assert.deepEqual(r.map(x => x.solicitante), ['Edson Assis']);
  linhas = [linhas[0]];
  const soEmail = await clientes.buscarUsuarioEmTodos(1, 'f', 'edson');
  assert.deepEqual(soEmail.map(x => x.solicitante), ['Henrique Borges']);
});

test('24/12: falha do SoftExpert na busca vira resposta e mantém o rascunho', async (t) => {
  t.mock.method(agente, 'executarSelectNaFonte', async () => { throw new Error('ECONNREFUSED'); });
  const envioFn = async (_e, _c, _ev, texto) => respostas.push(texto);
  const ctx = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id: 'u_err', nome: 'Carlos', telefone: '5565988887777' } };
  await consultorSvc.tratarEvento({ ...ctx, evento: 'er1', mensagem: { texto: '/chamado' } }, { envioFn });
  await consultorSvc.tratarEvento({ ...ctx, evento: 'er2', mensagem: { texto: 'J2A' } }, { envioFn });
  assert.match(respostas.at(-1), /Não foi possível consultar o SoftExpert/);
  const row = db.prepare("SELECT estado FROM jaade_solicitacoes WHERE estado='rascunho'").get();
  assert.ok(row);
});

test('24/12: busca sem acento e por palavra no SoftExpert (departamentos, usuários do cliente e em todos)', async (t) => {
  // Só a 1ª consulta de cada busca (a de sempre); a 2ª, pelo som, só existe porque esta não achou ninguém (29/12).
  const todas = [];
  const qs = new Proxy([], { get: (_a, k) => (/^\d+$/.test(k) ? todas.filter(q => q.primeira)[k] : undefined) });
  let nova = true;
  const buscar = async (fn) => { nova = true; return fn(); };
  t.mock.method(agente, 'executarSelectNaFonte', async (_e, _f, q) => { todas.push({ ...q, primeira: nova }); nova = false; return []; });
  assert.deepEqual(clientes.palavrasBusca('  João   Domingos  d '), ['Joao', 'Domingos']);
  await buscar(() => clientes.buscarDepartamentos(1, 'f', 'Petrovína Ltda'));
  assert.match(qs[0].sql, /d\.NMDEPARTMENT COLLATE Latin1_General_CI_AI LIKE @c0 OR d\.IDDEPARTMENT COLLATE Latin1_General_CI_AI LIKE @c0\) AND \(d\.NMDEPARTMENT COLLATE Latin1_General_CI_AI LIKE @c1/);
  assert.match(qs[0].sql, /d\.FGDEPTENABLED=1 AND u\.FGUSERENABLED=1/);
  assert.match(qs[0].sql, /GROUP BY d\.CDDEPARTMENT/);
  assert.deepEqual(qs[0].params, { c0: '%Petrovina%', c1: '%Ltda%' });
  assert.deepEqual(todas[1].params, { c0: '%p%e%r%o%n%a%', c1: '%l%d%a%' });
  await buscar(() => clientes.buscarUsuariosDoDepartamento(1, 'f', '65', 'domingos joão'));
  assert.match(qs[1].sql, /d\.CDDEPARTMENT=@dept/);
  assert.deepEqual(qs[1].params, { dept: '65', u0: '%domingos%', u1: '%joao%' });
  await buscar(() => clientes.buscarUsuariosDoDepartamento(1, 'f', '65'));
  assert.deepEqual(qs[2].params, { dept: '65' });
  await buscar(() => clientes.buscarUsuarioEmTodos(1, 'f', '50%_x'));
  assert.match(qs[3].sql, /^SELECT TOP 11 /);
  assert.deepEqual(qs[3].params, { u0: '%50[%][_]x%' });
  await assert.rejects(() => clientes.buscarDepartamentos(1, 'f', 'a'), /dois caracteres/);
  await assert.rejects(() => clientes.buscarUsuariosDoDepartamento(1, 'f', "1; DROP", 'x'), /Cliente inválido/);
});

test('reidentifica contato por telefone quando departamento salvo no cache muda no SoftExpert', async (t) => {
  registrarProva('seed_reid');
  const contatos = require('../backend/services/jaade-talk-contatos');
  const ctx = {
    empresa: 1, aplicacao: 'app_1', canal: 'cn_123', conversa: 'cv_reid', contato: 'c_reid',
    telefone: '5565999875116', texto: '1', tentarPorTelefone: true,
  };
  const ref = contatos.referencia({ ...ctx, fonte: 'f' });
  const now = Date.now();
  const email = 'alessandro@j2aconsultoria.com.br';
  const emailHash = crypto.createHmac('sha256', process.env.SVC_DATA_CRYPTO_KEY)
    .update(JSON.stringify(['jaade-contato-v1', 1, 'f', email])).digest('hex');

  // Simula vínculo antigo gravado com departamento 39 (DIRETOR EXECUTIVO)
  db.prepare(`INSERT INTO jaade_talk_contatos
    (empresa, fonte, contato, departamento, usuario, email_hash, desafio, tentativas, criado, expira, verificado)
    VALUES (1, 'f', ?, '39', '4', ?, NULL, 0, ?, ?, ?)`)
    .run(ref, emailHash, now - 1000, now + 86400000, now - 1000);

  t.mock.method(agente, 'executarSelectNaFonte', async () => [{ CDUSER: 4, DSUSEREMAIL: email, IDPHONE: '(65)99987-5116' }]);
  t.mock.method(clientes, 'buscar', async () => [{
    cduser: '4', iduser: '78195241115', solicitante: 'Alessandro Gomes', email,
    cddepartment: '100', documento: '99999999999999', cliente: 'J2A EMPRESA', area: '53',
  }]);

  const res = await contatos.resolver(ctx);
  assert.equal(res.status, 'verificado');
  assert.equal(res.cliente, 'J2A EMPRESA');
  assert.equal(res.solicitante.cddepartment, '100');
  const row = db.prepare('SELECT departamento FROM jaade_talk_contatos WHERE empresa=1 AND fonte=? AND contato=?').get('f', ref);
  assert.equal(row.departamento, '100');
});

// ── Fase 2 / G1 (chave iatalk.jaade.maquina_v2) ─────────────────────────────
function ligarMaquinaV2(t, ligada = true) {
  const store = require('../../IAHUB/backend/parametros/store');
  const base = store.valores(1);
  t.mock.method(store, 'valores', () => ({ ...base, 'iatalk.jaade.maquina_v2': ligada }));
}
const PESSOA_G1 = {
  cduser: '444', iduser: '123', solicitante: 'Elson Silva', email: 'elson@caieira.com',
  cddepartment: '65', documento: '65', cliente: 'Caieira Ltda', telefone: '65999991111', area: '53',
};
const rascunhoG1 = (id) => {
  const r = db.prepare("SELECT * FROM jaade_solicitacoes WHERE conteudo IS NOT NULL ORDER BY id DESC").all()
    .map(x => ({ ...x, salvo: JSON.parse(require('../backend/services/crypto-envelope').decryptSecret(x.conteudo)) }))
    .find(x => x.salvo.consultor?.id === id);
  return r;
};

test('G1 chave ligada: relato inválido recusado, voltar, corrigir, mudar sistema, alterar relato e trocar anexo', async (t) => {
  ligarMaquinaV2(t);
  t.mock.method(clientes, 'buscarPorClienteEUsuario', async () => [PESSOA_G1]);
  const envioFn = async (_e, _c, _ev, texto) => respostas.push(texto);
  const ctx = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id: 'u_g1', nome: 'Carlos', telefone: '5565988887777' } };
  const msg = (ev, texto, midia) => consultorSvc.tratarEvento({ ...ctx, evento: ev, mensagem: { texto, ...(midia ? { midia } : {}) } }, { envioFn });

  await msg('g1', '/itsm Caieira | Elson');
  assert.match(respostas.at(-1), /Em qual \*sistema\*/);
  await msg('g2', '1');
  assert.match(respostas.at(-1), /contar com suas palavras/);
  for (const [ev, invalido] of [['g3', 'bom dia'], ['g4', '2'], ['g5', 'chamado'], ['g6', 'ok']]) {
    await msg(ev, invalido);
    assert.match(respostas.at(-1), /mais de detalhe/, `"${invalido}" não pode virar relato`);
  }
  assert.equal(rascunhoG1('u_g1').salvo.dados.relato, '');
  await msg('g7', 'Nota fiscal rejeitada na transmissão');
  assert.match(respostas.at(-1), /3 - \*Corrigir\*/);
  assert.match(respostas.at(-1), /Relato:\* Nota fiscal rejeitada/);

  await msg('g8', '3');
  assert.match(respostas.at(-1), /O que deseja corrigir\?/);
  await msg('g9', 'mudar sistema');
  assert.match(respostas.at(-1), /Em qual \*sistema\*/);
  await msg('g10', '2');
  assert.match(respostas.at(-1), /Sistema:\* SoftExpert/);
  assert.match(respostas.at(-1), /Relato:\* Nota fiscal rejeitada/, 'mudar sistema preserva o relato');

  await msg('g11', 'alterar relato');
  assert.match(respostas.at(-1), /novo relato/);
  await msg('g12', 'Workflow parado na atividade de aprovação');
  assert.match(respostas.at(-1), /Relato:\* Workflow parado na atividade de aprovação/);
  assert.doesNotMatch(respostas.at(-1), /Nota fiscal/, 'alterar relato substitui, não soma');

  // anexo na confirmação: texto junto NÃO é somado ao relato; segundo arquivo substitui o primeiro
  await msg('g13', 'veja o print', { id: 'm1', nome: 'p1.png' });
  assert.match(respostas.at(-1), /Anexo adicionado: p1\.png/);
  assert.match(respostas.at(-1), /não foi somado ao relato/);
  await msg('g14', '', { id: 'm2', nome: 'p2.png' });
  assert.match(respostas.at(-1), /Anexo substituído: p2\.png/);
  assert.match(respostas.at(-1), /Anexos:\* 1 arquivo\(s\) \(p2\.png\)/);
  // Arquivo que o IA Talk não guardou nunca vira anexo e o anterior continua; nenhum tipo é recusado (27/12).
  await msg('g14a', '', { id: 'm3', nome: 'error.log.txt', disponivel: false, motivo: 'falhou' });
  assert.match(respostas.at(-1), /Não consegui receber esse arquivo/);
  assert.deepEqual(rascunhoG1('u_g1').salvo.anexos.map(x => x.id), ['m2']);
  await msg('g14b', '', { id: 'm4', nome: 'programa.exe', mime: 'application/octet-stream', disponivel: true });
  assert.match(respostas.at(-1), /Anexo substituído: programa\.exe/);
  assert.deepEqual(rascunhoG1('u_g1').salvo.anexos.map(x => x.id), ['m4']);
  await msg('g15', 'trocar anexo');
  assert.match(respostas.at(-1), /Anexo removido/);
  assert.doesNotMatch(respostas.at(-1), /Anexos:\*/);

  // voltar: confirmação → relato → sistema → cliente → início
  await msg('g16', 'voltar');
  assert.match(respostas.at(-1), /novo relato/);
  await msg('g17', 'voltar');
  assert.match(respostas.at(-1), /Em qual \*sistema\*/);
  await msg('g18', 'voltar');
  assert.match(respostas.at(-1), /Para qual \*cliente\*/);
  await msg('g19', 'voltar');
  assert.match(respostas.at(-1), /já está no início/);
  await msg('g20', 'Caieira | Elson');
  await msg('g21', '1');
  await msg('g22', 'Erro ao gerar boleto no financeiro');
  assert.match(respostas.at(-1), /Relato:\* Erro ao gerar boleto/);
  await msg('g23', '1');
  assert.match(respostas.at(-1), /Solicitação emergencial registrada/);

  const fim = rascunhoG1('u_g1');
  assert.equal(fim.estado, 'confirmada');
  assert.equal(fim.salvo.dados.relato, 'Erro ao gerar boleto no financeiro');
  assert.equal(fim.salvo.dados.ambiente, 'producao');
  assert.deepEqual(fim.salvo.anexos, []);
  assert.ok(fim.salvo.relatosAnteriores.includes('Nota fiscal rejeitada na transmissão'));
});

test('G1 chave ligada: mensagem simultânea não sobrescreve o rascunho (versão conferida)', async (t) => {
  ligarMaquinaV2(t);
  const envioFn = async (_e, _c, _ev, texto) => respostas.push(texto);
  const ctx = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id: 'u_g1c', nome: 'Carlos', telefone: '5565988887777' } };
  await consultorSvc.tratarEvento({ ...ctx, evento: 'c1', mensagem: { texto: 'chamado' } }, { envioFn });
  const antes = rascunhoG1('u_g1c');
  // Durante a busca do cliente, outra mensagem grava o mesmo rascunho.
  t.mock.method(clientes, 'buscarPorClienteEUsuario', async () => {
    db.prepare('UPDATE jaade_solicitacoes SET versao=versao+1 WHERE id=?').run(antes.id);
    return [PESSOA_G1];
  });
  await consultorSvc.tratarEvento({ ...ctx, evento: 'c2', mensagem: { texto: 'Caieira | Elson' } }, { envioFn });
  assert.match(respostas.at(-1), /duas mensagens ao mesmo tempo/);
  const depois = rascunhoG1('u_g1c');
  assert.equal(depois.versao, antes.versao + 1, 'só a gravação concorrente valeu');
  assert.equal(depois.salvo.solicitante, null, 'a mensagem em conflito não gravou nada');
  assert.equal(depois.evento, 'c1');
});

test('G1 chave desligada: resumo sem "3 - Corrigir" e "3" não abre correção (comportamento atual)', async (t) => {
  ligarMaquinaV2(t, false);
  t.mock.method(clientes, 'buscarPorClienteEUsuario', async () => [PESSOA_G1]);
  const envioFn = async (_e, _c, _ev, texto) => respostas.push(texto);
  const ctx = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id: 'u_g1off', nome: 'Carlos', telefone: '5565988887777' } };
  await consultorSvc.tratarEvento({ ...ctx, evento: 'o1', mensagem: { texto: '/itsm Caieira | Elson' } }, { envioFn });
  await consultorSvc.tratarEvento({ ...ctx, evento: 'o2', mensagem: { texto: '1' } }, { envioFn });
  await consultorSvc.tratarEvento({ ...ctx, evento: 'o3', mensagem: { texto: 'Erro fiscal' } }, { envioFn });
  assert.doesNotMatch(respostas.at(-1), /3 - \*Corrigir\*/);
  await consultorSvc.tratarEvento({ ...ctx, evento: 'o4', mensagem: { texto: '3' } }, { envioFn });
  assert.match(respostas.at(-1), /envie mais algum anexo/);
  await consultorSvc.tratarEvento({ ...ctx, evento: 'o5', mensagem: { texto: 'complemento', midia: { id: 'x1', nome: 'x.png' } } }, { envioFn });
  assert.equal(rascunhoG1('u_g1off').salvo.dados.relato, 'Erro fiscal\ncomplemento', 'sem a chave, segue somando como hoje');
});

// ── Fase 4 (áudio): voz do consultor chega transcrita pelo IA Talk (mensagem.transcricao) ──
const VOZ_CONSULTOR = { id: 'aud_c', nome: 'audio.ogg', mime: 'audio/ogg; codecs=opus', voz: true, disponivel: true, tamanho: 8000 };
const vozConsultor = transcricao => ({ tipo: 'audio', texto: '', midia: VOZ_CONSULTOR, ...(transcricao ? { transcricao } : {}) });

test('Fase 4: consultor inicia por voz ("Quero abrir um chamado") e dita o relato; a voz nunca vira anexo', async (t) => {
  const pessoa = {
    cduser: '444', iduser: '123', solicitante: 'Elson Silva', email: 'elson@caieira.com',
    cddepartment: '65', documento: '65', cliente: 'Caieira Ltda', telefone: '65999991111', area: '53',
  };
  t.mock.method(clientes, 'buscarPorClienteEUsuario', async () => [pessoa]);
  t.mock.method(clientes, 'buscar', async () => [pessoa]);
  const envioFn = async (_e, _c, _ev, texto) => respostas.push(texto);
  const ctx = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id: 'u_voz', nome: 'Carlos', telefone: '5565988887777' } };

  await consultorSvc.tratarEvento({ ...ctx, evento: 'v1', mensagem: vozConsultor({ status: 'ok', texto: 'Quero abrir um chamado' }) }, { envioFn });
  assert.match(respostas.at(-1), /Para qual \*cliente\* deseja abrir o chamado\?/);
  await consultorSvc.tratarEvento({ ...ctx, evento: 'v2', mensagem: { texto: 'Caieira | Elson' } }, { envioFn });
  assert.match(respostas.at(-1), /Em qual \*sistema\*/);
  await consultorSvc.tratarEvento({ ...ctx, evento: 'v3', mensagem: vozConsultor({ status: 'ok', texto: '1' }) }, { envioFn });
  assert.match(respostas.at(-1), /Pode me contar com suas palavras/);
  await consultorSvc.tratarEvento({ ...ctx, evento: 'v4', mensagem: vozConsultor({ status: 'ok', texto: 'Nota fiscal não transmite para a SEFAZ' }) }, { envioFn });
  assert.match(respostas.at(-1), /Confira os dados para abertura do chamado/);
  assert.match(respostas.at(-1), /Nota fiscal não transmite para a SEFAZ/);
  const row = db.prepare("SELECT * FROM jaade_solicitacoes ORDER BY id DESC LIMIT 1").get();
  assert.doesNotMatch(JSON.stringify(row), /aud_c/, 'a voz não foi gravada como anexo');
});

test('Fase 4: voz do consultor sem transcrição pede para repetir e não mexe no rascunho', async (t) => {
  const pessoa = {
    cduser: '444', iduser: '123', solicitante: 'Elson Silva', email: 'elson@caieira.com',
    cddepartment: '65', documento: '65', cliente: 'Caieira Ltda', telefone: '65999991111', area: '53',
  };
  t.mock.method(clientes, 'buscarPorClienteEUsuario', async () => [pessoa]);
  const envioFn = async (_e, _c, _ev, texto) => respostas.push(texto);
  const ctx = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id: 'u_voz2', nome: 'Carlos', telefone: '5565988887777' } };

  await consultorSvc.tratarEvento({ ...ctx, evento: 'w1', mensagem: { texto: '/chamado Caieira | Elson' } }, { envioFn });
  assert.match(respostas.at(-1), /Em qual \*sistema\*/);
  const antes = db.prepare('SELECT * FROM jaade_solicitacoes ORDER BY id DESC LIMIT 1').get();
  assert.equal(antes?.estado, 'rascunho', 'o rascunho do consultor existe antes das vozes');
  for (const [ev, tr] of [['w2', { status: 'falhou', texto: null }], ['w3', { status: 'desligada' }], ['w4', { status: 'ok', texto: '  ' }], ['w5', null]]) {
    await consultorSvc.tratarEvento({ ...ctx, evento: ev, mensagem: vozConsultor(tr) }, { envioFn });
    assert.match(respostas.at(-1), /Não consegui entender o áudio 🙏 Pode repetir ou digitar/);
  }
  assert.deepEqual(db.prepare('SELECT * FROM jaade_solicitacoes ORDER BY id DESC LIMIT 1').get(), antes);
  await consultorSvc.tratarEvento({ ...ctx, evento: 'w6', mensagem: { texto: '1' } }, { envioFn });
  assert.match(respostas.at(-1), /Pode me contar com suas palavras/, 'a etapa foi mantida');
});

test('Fase 5: chamado confirmado pelo consultor grava a referência do solicitante (cliente encontra na consulta)', async (t) => {
  const pessoa = {
    cduser: '444', iduser: '123', solicitante: 'Elson Silva', email: 'elson@caieira.com',
    cddepartment: '65', documento: '65', cliente: 'Caieira Ltda', telefone: '65999991111', area: '53',
  };
  t.mock.method(clientes, 'buscarPorClienteEUsuario', async () => [pessoa]);
  t.mock.method(clientes, 'buscar', async () => [pessoa]);
  const envioFn = async (_e, _c, _ev, texto) => respostas.push(texto);
  const ctx = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id: 'u_f5', nome: 'Carlos', telefone: '5565988887777' } };
  await consultorSvc.tratarEvento({ ...ctx, evento: 'r1', mensagem: { texto: '/itsm Caieira | Elson | Protheus | Producao | Erro ao emitir NFe' } }, { envioFn });
  await consultorSvc.tratarEvento({ ...ctx, evento: 'r2', mensagem: { texto: '1' } }, { envioFn });
  assert.match(respostas.at(-1), /JA-\d{8}/);
  const row = db.prepare("SELECT * FROM jaade_solicitacoes WHERE estado='confirmada' ORDER BY id DESC LIMIT 1").get();
  const contatos = require('../backend/services/jaade-talk-contatos');
  assert.equal(row.solicitante_ref, contatos.referenciaSolicitante(1, 'f', { id: '444', cddepartment: '65' }));
  assert.equal(row.contato_ref, null, 'consultor não é o contato do cliente');
  const lista = require('../backend/services/jaade-consulta').listar({ empresa: 1, fonte: 'f', solicitante: { id: '444', cddepartment: '65' } });
  assert.equal(lista.length, 1);
  assert.match(lista[0].assunto, /Erro ao emitir NFe/);
});

// 24/12 (pedido do usuário): consultor com cadastro no SoftExpert escolhe para quem é o chamado.
test('24/12: consultor escolhe "1 - seu cadastro": abre para ele, aviso único e sessão liberada no fim', async (t) => {
  const proprio = { cduser: '444', iduser: '0444', solicitante: 'Alessandro Gomes', email: 'a@j2a.com', cddepartment: '10', documento: '10', cliente: 'J2A EMPRESA', telefone: '(65) 98888-7777', area: '53' };
  t.mock.method(require('../backend/services/jaade-talk-contatos'), 'localizarPorTelefone', async (_e, _f, tel) => {
    assert.equal(tel, '5565988887777');
    return [{ CDUSER: 444, DSUSEREMAIL: 'a@j2a.com', IDPHONE: '(65) 98888-7777' }];
  });
  t.mock.method(clientes, 'buscar', async () => [proprio]);
  const envioFn = async (_e, _c, _ev, texto) => respostas.push(texto);
  const ctx = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id: 'u_cons', nome: 'Alessandro Gomes', telefone: '5565988887777' } };

  await consultorSvc.tratarEvento({ ...ctx, evento: 'd1', mensagem: { texto: '1' } }, { envioFn });
  assert.match(respostas.at(-1), /Identifiquei que você é consultor/);
  assert.match(respostas.at(-1), /Para quem é o chamado\?\n1 - \*J2A EMPRESA\* \(seu cadastro\)\n2 - \*Outro cliente\*/);
  await consultorSvc.tratarEvento({ ...ctx, evento: 'd2', mensagem: { texto: 'talvez' } }, { envioFn });
  assert.match(respostas.at(-1), /Responda \*1\* para abrir para \*J2A EMPRESA\*/);
  await consultorSvc.tratarEvento({ ...ctx, evento: 'd3', mensagem: { texto: '1' } }, { envioFn });
  assert.match(respostas.at(-1), /Cliente: \*J2A EMPRESA\* \(Solicitante: Alessandro Gomes\)/);
  assert.match(respostas.at(-1), /Em qual \*sistema\*/);
  await consultorSvc.tratarEvento({ ...ctx, evento: 'd4', mensagem: { texto: '1' } }, { envioFn });
  await consultorSvc.tratarEvento({ ...ctx, evento: 'd5', mensagem: { texto: 'Custo médio zerado no relatório de saldo em estoque' } }, { envioFn });
  await consultorSvc.tratarEvento({ ...ctx, evento: 'd6', mensagem: { texto: '1' } }, { envioFn });
  assert.match(respostas.at(-1), /Protocolo local: \*JA-00000001\*/);
  assert.match(respostas.at(-1), /Em instantes o chamado é criado/);
  assert.doesNotMatch(respostas.at(-1), /a cada \d+ min/);

  await whatsSe.ciclo(1, 'f', () => true);
  // Mesmo telefone do consultor e do solicitante: só a mensagem do consultor, que encerra o atendimento.
  assert.equal(enviosParaPessoas.length, 1);
  assert.match(enviosParaPessoas[0].texto, /000999/);
  assert.match(enviosParaPessoas[0].texto, /Este atendimento foi encerrado/);
  const row = db.prepare('SELECT * FROM jaade_solicitacoes WHERE id=1').get();
  assert.equal(row.aviso, 'enfileirado');
  assert.equal(row.aviso_cliente_status, 'mesmo_consultor');
  assert.deepEqual(sessoesEncerradas, [{ empresa: 1, canal: 'cn_123', consultor: 'u_cons' }]);
});

test('24/12: consultor escolhe "2 - outro cliente" e segue o fluxo de sempre; cancelar libera a sessão', async (t) => {
  t.mock.method(require('../backend/services/jaade-talk-contatos'), 'localizarPorTelefone', async () => [{ CDUSER: 900, DSUSEREMAIL: 'a@j2a.com', IDPHONE: '65988887777' }]);
  t.mock.method(clientes, 'buscar', async () => [{ cduser: '900', iduser: '0900', solicitante: 'Alessandro Gomes', cddepartment: '10', cliente: 'J2A EMPRESA', telefone: '' }]);
  const envioFn = async (_e, _c, _ev, texto) => respostas.push(texto);
  const ctx = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id: 'u_cons', nome: 'Alessandro Gomes', telefone: '5565988887777' } };
  await consultorSvc.tratarEvento({ ...ctx, evento: 'o1', mensagem: { texto: '/chamado' } }, { envioFn });
  assert.match(respostas.at(-1), /Para quem é o chamado\?/);
  await consultorSvc.tratarEvento({ ...ctx, evento: 'o2', mensagem: { texto: '2' } }, { envioFn });
  assert.match(respostas.at(-1), /Para qual \*cliente\* deseja abrir o chamado\?/);
  await consultorSvc.tratarEvento({ ...ctx, evento: 'o3', mensagem: { texto: 'cancelar' } }, { envioFn });
  assert.match(respostas.at(-1), /Abertura emergencial cancelada/);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(sessoesEncerradas, [{ empresa: 1, canal: 'cn_123', consultor: 'u_cons' }]);
});

test('24/12: /chamado com cliente na mesma linha não pergunta "para quem"; sem cadastro pelo telefone segue como antes', async (t) => {
  const busca = t.mock.method(require('../backend/services/jaade-talk-contatos'), 'localizarPorTelefone', async () => []);
  const envioFn = async (_e, _c, _ev, texto) => respostas.push(texto);
  const ctx = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id: 'u_cons', nome: 'Carlos', telefone: '5565988887777' } };
  await consultorSvc.tratarEvento({ ...ctx, evento: 's1', mensagem: { texto: '/chamado' } }, { envioFn });
  assert.match(respostas.at(-1), /Para qual \*cliente\* deseja abrir o chamado\?/);
  assert.doesNotMatch(respostas.at(-1), /Para quem é o chamado/);
  assert.equal(busca.mock.callCount(), 1);
});

test('27/12: consultor percorre a abertura inteira por voz, com ponto final e número por extenso', async (t) => {
  for (const v2 of [true, false]) {
    ligarMaquinaV2(t, v2);
    t.mock.method(clientes, 'buscarPorClienteEUsuario', async () => [PESSOA_G1]);
    const saidas = [];
    const envioFn = async (_e, _c, _ev, texto) => saidas.push(texto);
    const id = 'u_voz_fim_' + v2;
    const ctx = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id, nome: 'Carlos', telefone: v2 ? '5565988887777' : '5565988886666' } };
    let n = 0;
    const falar = (texto) => consultorSvc.tratarEvento({ ...ctx, evento: id + (++n), mensagem: vozConsultor({ status: 'ok', texto }) }, { envioFn });
    await consultorSvc.tratarEvento({ ...ctx, evento: id + 'ini', mensagem: { texto: '/itsm Caieira | Elson' } }, { envioFn });
    assert.match(saidas.at(-1), /sistema/i);
    await falar(v2 ? 'Protheus.' : 'Um.');
    assert.doesNotMatch(saidas.at(-1), /Em qual \*sistema\*/, 'sistema falado foi aceito: ' + v2);
    await falar('A nota fiscal não transmite para a SEFAZ desde hoje cedo.');
    const row = rascunhoG1(id);
    assert.match(JSON.stringify(row.salvo), /não transmite para a SEFAZ/);
    for (let i = 0; i < 3 && !/confirm/i.test(saidas.at(-1)); i++) await falar('Não.');
    assert.match(saidas.at(-1), /confirm/i);
    const antes = saidas.length;
    await falar(v2 ? 'Um.' : 'Sim.');
    assert.ok(saidas.length > antes);
    assert.notEqual(db.prepare('SELECT estado FROM jaade_solicitacoes WHERE id=?').get(row.id).estado, 'rascunho', 'confirmado por voz: ' + v2 + ' ' + saidas.at(-1));
  }
});

test('27/12: consultor inicia por voz com frases naturais; repetir o pedido no meio não perde o rascunho', async (t) => {
  for (const v2 of [true, false]) {
    ligarMaquinaV2(t, v2);
    t.mock.method(clientes, 'buscarPorClienteEUsuario', async () => []);
    let i = 0;
    for (const frase of ['Quero abrir um chamado, por favor.', 'Abre um chamado pra mim.', 'Preciso abrir um chamado para o Protheus.', 'Bom dia, preciso abrir um chamado, meu fonte está com problema.']) {
      const saidas = [];
      const id = 'u_nat_' + v2 + (++i);
      const ctx = { empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id, nome: 'Carlos', telefone: '55659777' + (v2 ? 1 : 2) + '000' + i } };
      const envioFn = async (_e, _c, _ev, texto) => saidas.push(texto);
      await consultorSvc.tratarEvento({ ...ctx, evento: id + 'a', mensagem: vozConsultor({ status: 'ok', texto: frase }) }, { envioFn });
      assert.doesNotMatch(saidas.at(-1), /Nenhuma abertura|não encontr/i, frase);
      const primeira = saidas.at(-1);
      await consultorSvc.tratarEvento({ ...ctx, evento: id + 'b', mensagem: vozConsultor({ status: 'ok', texto: 'Quero abrir um chamado.' }) }, { envioFn });
      assert.equal(saidas.at(-1), primeira, 'repetiu o pedido: mesma pergunta');
    }
  }
});

test('27/12: abertura 100% por áudio, do pedido à confirmação, escolhendo outro cliente', async (t) => {
  for (const v2 of [true, false]) {
    ligarMaquinaV2(t, v2);
    const id = 'u_cem_' + v2, telefone = v2 ? '5565977710001' : '5565977710002';
    const pesquisas = [];
    t.mock.method(require('../backend/services/jaade-talk-contatos'), 'localizarPorTelefone', async () => [{ CDUSER: '900' }]);
    t.mock.method(clientes, 'buscar', async () => [{ ...PESSOA_G1, cduser: '900', solicitante: 'Carlos', cliente: 'J2A Consultoria' }]);
    t.mock.method(clientes, 'buscarDepartamentos', async (_e, _f, q) => { pesquisas.push(q); return [{ cddepartment: '65', cliente: 'Caieira Ltda' }, { cddepartment: '66', cliente: 'Caieira Sul' }]; });
    t.mock.method(clientes, 'buscarUsuariosDoDepartamento', async (_e, _f, _d, q) => { if (q) pesquisas.push(q); return q ? [PESSOA_G1] : Array.from({ length: 12 }, (_, i) => ({ ...PESSOA_G1, cduser: String(i) })); });
    const saidas = [];
    let n = 0;
    const falar = async (texto) => {
      await consultorSvc.tratarEvento({ empresa: 1, aplicacao: 'app_1', canal: 'cn_123', consultor: { id, nome: 'Carlos', telefone }, evento: id + (++n),
        mensagem: vozConsultor({ status: 'ok', texto }) }, { envioFn: async (_e, _c, _ev, x) => saidas.push(x) });
      return saidas.at(-1);
    };
    assert.match(await falar('Quero abrir um chamado.'), /Para quem é o chamado/);
    assert.match(await falar('É para outro cliente.'), /Para qual \*cliente\*/);
    assert.match(await falar('O cliente é a Caieira.'), /mais de um cliente/);
    assert.match(await falar('A primeira opção.'), /usuário/);
    assert.match(await falar('O usuário é o Elson.'), /Em qual \*sistema\*/);
    assert.deepEqual(pesquisas, ['Caieira', 'Elson']);
    assert.match(await falar('Foi no Protheus.'), /com suas palavras/);
    assert.match(await falar('A nota fiscal não transmite para a SEFAZ desde hoje cedo.'), /Confira os dados/);
    const row = rascunhoG1(id);
    await falar('Sim, pode abrir o chamado.');
    assert.equal(db.prepare('SELECT estado FROM jaade_solicitacoes WHERE id=?').get(row.id).estado, 'confirmada', String(v2));
  }
});
