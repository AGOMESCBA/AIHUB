'use strict';
// Chave da empresa "Abertura no SoftExpert" nas Configurações da Jaade (19/12/2026):
// cópia do valor de Parâmetros por Empresa, leitura por habilitada() e gravação só por administrador.
// Parâmetros do IAHub simulados: o banco da Platform nunca é aberto.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const banco = require('../backend/database');
const fontes = require('../backend/repositories/agente-local-repository');
const parametros = require('../../IAHUB/backend/parametros/store');
const catalogo = require('../../IAHUB/backend/parametros/catalogo');
const empresaConfig = require('../backend/services/jaade-empresa-config');
const abertura = require('../backend/services/softexpert-abertura-service');

let db, fonte;
const jadePa = require('../backend/services/jade-pa-service');
const antigos = { 1: true, 2: false }; // empresa 3: nunca gravou

before(async () => {
  process.env.SVC_DATA_CRYPTO_KEY = require('node:crypto').randomBytes(32).toString('hex');
  db = banco.inicializarDB(':memory:');
  fonte = fontes.criarFonte(1, { connectionKey: 'se', nome: 'SE', sistemaOrigem: 'softexpert', adapter: 'softexpert-sqlserver', ativo: true }).id;
});
after(() => { banco.fecharDB(); });

function simularAntigo(t) {
  t.mock.method(parametros, 'valorGravadoForaDoCatalogo', (e, chave) => {
    assert.equal(chave, 'iaservice.abertura.softexpert');
    return antigos[e];
  });
}

test('a chave saiu do catálogo de Parâmetros por Empresa', () => {
  assert.equal(catalogo.PARAMETROS.some(p => p.chave === 'iaservice.abertura.softexpert'), false);
  assert.equal(catalogo.GRUPOS.some(g => g.id === 'iaservice'), false);
});

test('copia o valor antigo uma única vez e habilitada() lê a tabela nova', (t) => {
  simularAntigo(t);
  assert.equal(abertura.habilitada(1), true, 'empresa ligada em Parâmetros continua ligada');
  assert.equal(abertura.habilitada(2), false);
  assert.equal(abertura.habilitada(3), false, 'nunca gravou = desligada');
  assert.equal(empresaConfig.situacaoAbertura(1).origem, 'copia_parametros');
  antigos[1] = false; // mudança tardia no IAHub não vale mais: a cópia é única
  assert.equal(abertura.habilitada(1), true);
  antigos[1] = true;
  assert.equal(db.prepare('SELECT COUNT(*) n FROM jaade_empresa_config').get().n, 3);
});

test('gravar pela tela sobrescreve a cópia e registra quem alterou', (t) => {
  simularAntigo(t);
  empresaConfig.definirAbertura(2, true, 7);
  const s = empresaConfig.situacaoAbertura(2);
  assert.deepEqual([s.ligada, s.origem, s.atualizadoPor], [true, 'tela', 7]);
  assert.equal(abertura.habilitada(2), true);
  empresaConfig.definirAbertura(2, false, 7);
  assert.equal(abertura.habilitada(2), false);
  assert.throws(() => empresaConfig.definirAbertura(2, 'sim', 7), /ligada ou desligada/);
});

test('falha momentânea ao ler o IAHub: desligada só nesta consulta, sem gravar', (t) => {
  const m = t.mock.method(parametros, 'valorGravadoForaDoCatalogo', () => { throw new Error('platform fora'); });
  assert.equal(abertura.habilitada(9), false);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM jaade_empresa_config WHERE empresa_id = 9').get().n, 0);
  m.mock.mockImplementation(() => true); // IAHub voltou: a empresa ligada continua ligada
  assert.equal(abertura.habilitada(9), true);
});

test('ligar a chave e a configuração falhar: a chave volta a ficar desligada', async (t) => {
  simularAntigo(t);
  empresaConfig.definirAbertura(3, false, 7);
  await assert.rejects(empresaConfig.salvarComChave({ empresaId: 3, usuarioId: 7, papel: 'admin', aberturaSoftexpert: true },
    async () => { throw Object.assign(new Error('inválido'), { status: 400 }); }), /inválido/);
  assert.equal(empresaConfig.situacaoAbertura(3).ligada, false);
});

test('gravação: só administrador liga ou desliga; ligar antes, desligar depois', async (t) => {
  simularAntigo(t);
  assert.equal(empresaConfig.situacaoAbertura(1).ligada, true);
  const salvar = (corpo, papel = 'admin') => empresaConfig.salvarComChave(
    { empresaId: 1, usuarioId: 42, papel, alvo: fonte, aberturaSoftexpert: corpo.aberturaSoftexpert },
    () => jadePa.salvarConfig(1, fonte, corpo));

  await assert.rejects(salvar({ aberturaSoftexpert: false }, 'usuario'), e => e.status === 403);
  assert.equal(empresaConfig.situacaoAbertura(1).ligada, true, 'não-administrador não altera');
  await salvar({ intervaloMinutos: 20 }, 'usuario'); // sem a chave no corpo: salva o resto normalmente
  assert.equal(jadePa.getConfig(1, fonte).intervaloMinutos, 20);
  await assert.rejects(salvar({ aberturaSoftexpert: 'sim' }), e => e.status === 400);

  await salvar({ aberturaSoftexpert: false });
  assert.equal(empresaConfig.situacaoAbertura(1).ligada, false);
  const aud = db.prepare("SELECT motivo, usuario_id FROM svc_monitor_auditoria WHERE acao = 'jaade_abertura_softexpert'").all();
  assert.deepEqual(aud.filter(a => a.usuario_id === 42).map(a => [a.motivo, a.usuario_id]), [['desligou', 42]]);

  // Chave desligada: ligar a abertura por e-mail é recusado (regra existente); com a chave junto, passa.
  const modulo = { nome: 'Faturamento', familia: 'Materiais' };
  await assert.rejects(salvar({ aberturaEmail: true, aberturaModuloPadrao: modulo }), /Configurações/);
  assert.equal(jadePa.getConfig(1, fonte).aberturaEmail, false);
  await salvar({ aberturaSoftexpert: true, aberturaEmail: true, aberturaModuloPadrao: modulo });
  assert.equal(empresaConfig.situacaoAbertura(1).ligada, true);
  assert.equal(jadePa.getConfig(1, fonte).aberturaEmail, true);

  // Mesmo valor: não grava nem audita de novo.
  await salvar({ aberturaSoftexpert: true });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM svc_monitor_auditoria WHERE acao = 'jaade_abertura_softexpert' AND usuario_id = 42").get().n, 2);
});
test('PUT da Jaade exige administrador para cada campo de abertura, inclusive ao limpar',async t=>{
  const app=require('express')();
  let salvar,ler;
  const get=app.get.bind(app);
  app.get=(rota,...handlers)=>{
    if(rota==='/api/ia-service/base-historica/fontes/:id/jade-pa') ler=handlers.at(-1);
    return get(rota,...handlers);
  };
  const put=app.put.bind(app);
  app.put=(rota,...handlers)=>{
    if(rota==='/api/ia-service/base-historica/fontes/:id/jade-pa') salvar=handlers.at(-1);
    return put(rota,...handlers);
  };
  require('../backend/routes')(app,{requireAuth:()=>{},requireIaService:()=>{}});
  t.mock.method(jadePa,'getPainel',()=>({agendas:{}}));
  simularAntigo(t);
  for(const role of ['usuario','admin']){
    let painel;
    ler({svcEmpresaId:1,session:{role},params:{id:fonte}},{json:d=>{painel=d;}});
    assert.equal(painel.agendas.admin,role==='admin');
  }
  const chamadas=t.mock.method(jadePa,'salvarConfig',async()=>({ok:true}));
  async function enviar(role,body){
    const res={codigo:200,status(n){this.codigo=n;return this;},json(d){this.dados=d;}};
    await salvar({svcEmpresaId:1,session:{role,user_id:42},params:{id:fonte},body},res);
    return res.codigo;
  }
  for(const campo of ['aberturaEmail','aberturaEmailPorCiclo','aberturaEmailSimultaneos','aberturaWhatsapp',
    'aberturaModuloPadrao','aberturaModuloPadraoSe','aberturaServicoPadrao','aberturaServicoPadraoSe']){
    assert.equal(await enviar('usuario',{[campo]:null}),403,campo);
  }
  assert.equal(chamadas.mock.callCount(),0);
  assert.equal(await enviar('usuario',{intervaloMinutos:10}),200);
  assert.equal(await enviar('admin',{aberturaServicoPadrao:{oid:'1',nome:'Apoio'}}),200);
  assert.equal(chamadas.mock.callCount(),2);
});
