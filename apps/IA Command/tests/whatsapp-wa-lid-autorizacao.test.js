'use strict';

// IA Command — identidade do remetente na autorização: telefone OU código interno do WhatsApp
// (@lid), nunca os dois. Cobre dois defeitos corrigidos:
//   1) remetente "@c.us" gerava lid '' e a consulta comparava wa_lid = '': uma linha com wa_lid
//      vazio (em vez de nulo) autorizava QUALQUER número naquela empresa;
//   2) remetente "@lid" também era procurado pelos dígitos em numero: um LID desconhecido com os
//      mesmos dígitos de um telefone cadastrado herdava a autorização desse telefone.
// Também recusa identidades malformadas ("123@lid@extra", grupo, letras).
//
// Banco do IA Command em memória com todas as migrações; nada toca data/ia-command.db.
// Cenário com três empresas no mesmo canal (como em produção) e somente dados fictícios.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Database = require('better-sqlite3');

// 1) Banco em memória ANTES de carregar qualquer módulo do IA Command.
const MIGRACOES = require('../modules/database/migrations');
const db = new Database(':memory:');
db.pragma('foreign_keys = ON');
for (const m of [...MIGRACOES].sort((a, b) => a.version - b.version)) { db.exec(m.sql || ''); if (m.run) m.run(db); }
const bancoIaCommand = require('../modules/database');
bancoIaCommand.getDB = () => db;
// Nome da empresa vem do banco do IAHub: aqui, nomes fixos (sem abrir banco nenhum).
const NOMES = { 1: 'Empresa Um', 7: 'Empresa Sete', 9: 'Empresa Nove' };
require.cache[require.resolve(path.join(__dirname, '../../../modules/empresas/database'))] = {
  exports: { buscarPorId: (id) => ({ razao_social: NOMES[id] }) },
};

const channelStore = require('../modules/whatsapp/channel-store');
const accessSummary = require('../modules/whatsapp/access-summary');
const WhatsAppService = require('../modules/whatsapp/service');
const templates = require('../modules/whatsapp/message-templates');
const { resolverIdentidadeVendedor } = require('../modules/erp/totvs_protheus/guards/vendedor-seguranca');
const { resolverClienteFixoPorEmpresa } = require('../modules/erp/totvs_protheus/guards/cliente-seguranca');
const { resolverAprovadorFixoPorEmpresa } = require('../modules/erp/totvs_protheus/guards/aprovador-seguranca');
const { resolverIdentidadeDinamica } = require('../modules/erp/core/guards/identidade-dinamica-seguranca');
const { _verificarAutorizacaoModulo } = require('../modules/erp/core/intent-router');
const { gerarIntentCanonico } = require('../modules/erp/nlsql-cache/canonical-intent');

// 2) Canal com as três empresas e um número autorizado em cada uma.
const CANAL = 'ch_teste';
const t0 = new Date().toISOString();
db.prepare(`INSERT INTO whatsapp_channels (id, nome, numero, provider, auth_client_id, ativo, criado_em, atualizado_em)
  VALUES (?, 'Canal Teste', '5565900001000', 'wweb', 'iac_ch_teste', 1, ?, ?)`).run(CANAL, t0, t0);
[1, 7, 9].forEach((empresa, i) => db.prepare(`INSERT INTO whatsapp_channel_companies (id, channel_id, empresa_id, padrao, ativo, criado_em, atualizado_em)
  VALUES (?, ?, ?, ?, 1, ?, ?)`).run(`cc${i}`, CANAL, empresa, empresa === 1 ? 1 : 0, t0, t0));

// Cadastra um número autorizado com papéis que, se vazassem, dariam acesso amplo.
function autorizar({ id, empresa, numero, lid, ativo = 1 }) {
  db.prepare(`INSERT INTO whatsapp_allowed_numbers (id, empresa_id, nome, numero, wa_lid, ativo, erp_tipo, cod_cliente_erp, cod_aprov_erp, modulo_financeiro, criado_em, atualizado_em)
    VALUES (?, ?, ?, ?, ?, ?, 'gestor', 'C00001', 'A00001', 0, ?, ?)`).run(id, empresa, `Usuário ${numero.slice(-4)}`, numero, lid, ativo, t0, t0);
  db.prepare(`INSERT INTO whatsapp_numero_modulos (id, numero_id, empresa_id, erp, modulo, liberado, papel, criado_em, atualizado_em)
    VALUES (?, ?, ?, 'softexpert', 'chamados', 1, 'gestor', ?, ?)`).run(`mod_${id}`, id, empresa, t0, t0);
}
autorizar({ id: 'n1', empresa: 1, numero: '5565900001111', lid: null });               // wa_lid nulo
autorizar({ id: 'n7', empresa: 7, numero: '556590002222', lid: '' });                  // wa_lid VAZIO, cadastrado sem o nono dígito
autorizar({ id: 'n9', empresa: 9, numero: '5565900003333', lid: '111122223333444' }); // wa_lid válido
autorizar({ id: 'n9i', empresa: 9, numero: '5565900004444', lid: '', ativo: 0 });      // inativo com wa_lid vazio

const ESTRANHO = '5565900009999@c.us';
const LID_CADASTRADO = '111122223333444@lid';
const LID_DESCONHECIDO = '555566667777888@lid';
const EMPRESAS = [1, 7, 9];
const autorizadoEm = (sender) => EMPRESAS.filter(e => channelStore.senderAutorizadoEmpresa(e, sender));

// LID desconhecido com exatamente os dígitos de telefones cadastrados (com e sem o nono dígito).
const LIDS_IGUAIS_A_TELEFONE = ['5565900001111@lid', '556500001111@lid', '556590002222@lid', '5565990002222@lid', '5565900003333@lid'];
const MALFORMADOS = [
  '123@lid@extra', '111122223333444@lid@extra', '5565900001111@c.us@x', '5565900001111@g.us',
  '5565900001111@s.whatsapp.net', '5565900001111@', 'abc@c.us', '55659000O1111@c.us', '@c.us', '@lid',
  'abc@lid', '1111 2222@lid', '', null, undefined, 'abc', '@',
];

test('extrairLid: só devolve código para remetente "<dígitos>@lid"', () => {
  assert.equal(channelStore.extrairLid('5565900009999@c.us'), null);
  assert.equal(channelStore.extrairLid('5565900009999'), null);
  assert.equal(channelStore.extrairLid(''), null);
  assert.equal(channelStore.extrairLid(null), null);
  assert.equal(channelStore.extrairLid('@lid'), null);
  assert.equal(channelStore.extrairLid('abc@lid'), null);
  assert.equal(channelStore.extrairLid('123@lid@extra'), null);
  assert.equal(channelStore.extrairLid(LID_CADASTRADO), '111122223333444');
});

test('identidadeRemetente: telefone e LID são tipos separados; malformado não é ninguém', () => {
  assert.deepEqual(channelStore.identidadeRemetente(LID_CADASTRADO), { tipo: 'lid', lid: '111122223333444' });
  assert.deepEqual(channelStore.identidadeRemetente('5565900001111@c.us'), { tipo: 'telefone', variantes: ['5565900001111', '556500001111'] });
  assert.deepEqual(channelStore.identidadeRemetente(' 5565900001111@c.us '), { tipo: 'telefone', variantes: ['5565900001111', '556500001111'] });
  // Sem domínio = número de cadastro ou rota interna (pode ter máscara).
  assert.deepEqual(channelStore.identidadeRemetente('+55 (65) 90000-1111'), { tipo: 'telefone', variantes: ['5565900001111', '556500001111'] });
  for (const m of MALFORMADOS) assert.equal(channelStore.identidadeRemetente(m), null, String(m));
});

test('LID desconhecido com os dígitos de um telefone cadastrado não é autorizado em nenhuma empresa', () => {
  for (const lid of LIDS_IGUAIS_A_TELEFONE) assert.deepEqual(autorizadoEm(lid), [], lid);
  const resolver = (sender) => channelStore.resolverEmpresaDoCanal({ channelId: CANAL, sender, texto: 'faturamento', usarPadrao: false });
  for (const lid of LIDS_IGUAIS_A_TELEFONE) assert.equal(resolver(lid).status, 'unauthorized', lid);
});

test('telefone com os dígitos de um wa_lid cadastrado não é autorizado', () => {
  assert.deepEqual(autorizadoEm('111122223333444@c.us'), []);
  assert.deepEqual(autorizadoEm('111122223333444'), []);
});

test('identidades malformadas não são autorizadas (nem com os dígitos de cadastrados)', () => {
  for (const m of MALFORMADOS) assert.deepEqual(autorizadoEm(m), [], String(m));
});

test('travas de identidade: LID igual a telefone cadastrado não herda papel nem códigos', () => {
  const lid1 = '5565900001111@lid';
  const lid7 = '5565990002222@lid';
  assert.equal(resolverIdentidadeVendedor(lid7, 7), null);
  assert.equal(resolverClienteFixoPorEmpresa(lid1, 1).estado, 'nao_cadastrado');
  assert.equal(resolverAprovadorFixoPorEmpresa(lid1, 1).estado, 'nao_cadastrado');
  assert.equal(resolverIdentidadeDinamica(lid1, 1, 'softexpert').estado, 'nao_cadastrado');
  assert.equal(gerarIntentCanonico({ intent: { _remetente: lid7, intencao: 'teste' }, empresaId: 7 }).canonical.security_scope.erp_tipo, null);
  assert.equal(_verificarAutorizacaoModulo({ _remetente: lid7 }, 7, 'financeiro'), null);
  assert.deepEqual(accessSummary.buscarAcessosNumero(lid1, { channelId: CANAL }), []);
  for (const m of ['123@lid@extra', '5565900001111@g.us']) {
    assert.equal(resolverClienteFixoPorEmpresa(m, 1).estado, 'nao_cadastrado', m);
    assert.deepEqual(accessSummary.buscarAcessosNumero(m, { channelId: CANAL }), [], m);
  }
});

test('wa_lid vazio não autoriza remetente cujo número não está cadastrado', () => {
  assert.deepEqual(autorizadoEm(ESTRANHO), []);
  assert.deepEqual(autorizadoEm('5565900009999'), []);
});

test('números cadastrados continuam autorizados só na própria empresa (com e sem nono dígito)', () => {
  assert.deepEqual(autorizadoEm('5565900001111@c.us'), [1]);   // wa_lid nulo
  assert.deepEqual(autorizadoEm('556500001111@c.us'), [1]);    // sem o nono dígito
  assert.deepEqual(autorizadoEm('5565990002222@c.us'), [7]);   // cadastrado sem, chega com o nono
  assert.deepEqual(autorizadoEm('556590002222@c.us'), [7]);
  assert.deepEqual(autorizadoEm('5565900003333@c.us'), [9]);
});

test('wa_lid válido: correspondente autoriza só a empresa dele; diferente não autoriza', () => {
  assert.deepEqual(autorizadoEm(LID_CADASTRADO), [9]);
  assert.deepEqual(autorizadoEm(LID_DESCONHECIDO), []);
});

test('número inativo com wa_lid vazio não autoriza ninguém', () => {
  assert.deepEqual(autorizadoEm('5565900004444@c.us'), []);
});

test('resolução de empresa do canal: estranho é não autorizado; cadastrados vão para a empresa certa', () => {
  const resolver = (sender) => channelStore.resolverEmpresaDoCanal({ channelId: CANAL, sender, texto: 'faturamento', usarPadrao: false });
  assert.equal(resolver(ESTRANHO).status, 'unauthorized');
  assert.equal(resolver(LID_DESCONHECIDO).status, 'unauthorized');
  assert.equal(resolver('5565990002222@c.us').empresaId, 7);
  assert.equal(resolver(LID_CADASTRADO).empresaId, 9);
});

test('travas de identidade não usam a linha de outra pessoa (wa_lid vazio na empresa 7)', () => {
  assert.equal(resolverIdentidadeVendedor(ESTRANHO, 7), null);
  assert.equal(resolverClienteFixoPorEmpresa(ESTRANHO, 7).estado, 'nao_cadastrado');
  assert.equal(resolverAprovadorFixoPorEmpresa(ESTRANHO, 7).estado, 'nao_cadastrado');
  assert.equal(resolverIdentidadeDinamica(ESTRANHO, 7, 'softexpert').estado, 'nao_cadastrado');
  // Escopo de segurança do cache NL-SQL: sem cadastro, nenhum papel.
  const escopo = gerarIntentCanonico({ intent: { _remetente: ESTRANHO, intencao: 'teste' }, empresaId: 7 }).canonical.security_scope;
  assert.equal(escopo.erp_tipo, null);
  assert.equal(escopo.cod_cliente_erp, null);
  // Módulo: sem cadastro não herda as permissões (modulo_financeiro = 0) da linha de outra pessoa.
  assert.equal(_verificarAutorizacaoModulo({ _remetente: ESTRANHO }, 7, 'financeiro'), null);
});

test('travas de identidade continuam reconhecendo os cadastrados (número e wa_lid)', () => {
  assert.equal(resolverIdentidadeVendedor('5565990002222@c.us', 7)?.erp_tipo, 'gestor');
  const escopo = gerarIntentCanonico({ intent: { _remetente: '5565900003333@c.us', intencao: 'teste' }, empresaId: 9 }).canonical.security_scope;
  assert.equal(escopo.erp_tipo, 'gestor');
  assert.equal(resolverClienteFixoPorEmpresa(LID_CADASTRADO, 9).codigo, 'C00001');
  assert.equal(resolverIdentidadeDinamica('5565900001111@c.us', 1, 'softexpert').estado, 'gestor');
  assert.equal(_verificarAutorizacaoModulo({ _remetente: '5565990002222@c.us' }, 7, 'financeiro')?.subtipo, 'modulo_nao_autorizado');
});

test('resumo de acessos do número: estranho não vê acesso de ninguém', () => {
  assert.deepEqual(accessSummary.buscarAcessosNumero(ESTRANHO, { channelId: CANAL }), []);
  assert.equal(accessSummary.buscarAcessosNumero(LID_CADASTRADO, { channelId: CANAL }).length, 1);
});

// Serviço real, com só o WhatsApp de verdade trocado por uma mensagem falsa (padrão de talk-compartilhado.test.js).
let seq = 0;
function servico({ comCanal = true, empresaId = 1 } = {}) {
  const svc = new WhatsAppService();
  svc._empresaId = empresaId;
  svc._channelId = comCanal ? CANAL : null;
  svc._channelName = 'Canal Teste';
  svc.log = () => {};
  svc.logLocal = () => {};
  svc.assistente = [];
  svc._handleText = async (_msg, sender) => { svc.assistente.push(sender); };
  return svc;
}
function mensagem(from) {
  const enviados = [];
  const k = `3EB0${String(++seq).padStart(6, '0')}`;
  return {
    enviados,
    msg: {
      fromMe: false, id: { fromMe: false, remote: from, id: k, _serialized: `false_${from}_${k}` },
      timestamp: Math.floor(Date.now() / 1000), from, type: 'chat', body: 'Qual o faturamento de hoje?',
      getContact: async () => ({ number: from.split('@')[0], id: { _serialized: from } }),
      getChat: async () => ({ sendMessage: async (t) => { enviados.push(t); } }),
    },
  };
}

test('mensagem individual de estranho: recebe o aviso de não autorizado e não chega ao assistente', async () => {
  for (const opcoes of [{}, { comCanal: false, empresaId: 7 }]) {
    const svc = servico(opcoes);
    const m = mensagem(ESTRANHO);
    await svc._handleMessage(m.msg);
    assert.deepEqual(svc.assistente, []);
    assert.equal(m.enviados.length, 1);
    assert.equal(m.enviados[0], templates.render(svc._empresaId, 'numero_nao_autorizado', { numero: '5565900009999', canal_nome: 'Canal Teste' }));
  }
});

test('mensagem individual de cadastrados (número, sem nono dígito e wa_lid) chega ao assistente', async () => {
  for (const from of ['5565900001111@c.us', '556590002222@c.us', '5565900003333@c.us']) {
    const svc = servico();
    const m = mensagem(from);
    await svc._handleMessage(m.msg);
    assert.equal(svc.assistente.length, 1, from);
    assert.equal(m.enviados.length, 0, from);
  }
  // Canal sem cadastro de canal (caminho antigo por empresa): o próprio número da empresa 7.
  const svc = servico({ comCanal: false, empresaId: 7 });
  await svc._handleMessage(mensagem('5565990002222@c.us').msg);
  assert.equal(svc.assistente.length, 1);
});

test('mensagem individual "@lid": cadastrado chega ao assistente; LID igual a telefone recebe o aviso', async () => {
  const ok = servico();
  await ok._handleMessage(mensagem(LID_CADASTRADO).msg);
  assert.deepEqual(ok.assistente, [LID_CADASTRADO]);
  for (const opcoes of [{}, { comCanal: false, empresaId: 1 }]) {
    const svc = servico(opcoes);
    const m = mensagem('5565900001111@lid'); // o WhatsApp não revela telefone: contato só com o LID
    await svc._handleMessage(m.msg);
    assert.deepEqual(svc.assistente, []);
    assert.equal(m.enviados.length, 1);
  }
});
