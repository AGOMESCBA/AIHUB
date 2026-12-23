'use strict';

// J2A Consultoria — Parte A: escolha de setor pela Jaade (1 elegível direto, 2+ lista numerada,
// número/nome sem acento, inválida 2x → reserva, sem elegíveis → reserva, sem reserva → atual,
// cancelar volta à Jaade, troca de versão descarta transferência). Dados fictícios.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.SVC_DATA_CRYPTO_KEY = crypto.randomBytes(32).toString('hex');

const banco = require('../backend/database');
const fila = require('../backend/services/jaade-talk-fila');
const { criarConsumidor } = require('../backend/services/jaade-talk-consumidor');
const parametros = require('../../IAHUB/backend/parametros/store');

const EMPRESA = 1;
const APP = 'app_jaade';
const CANAL = 'cn_j2a';
const CONTATO = 'ct_1';
let seq = 0;
let db;

const cfgFake = {
  'iatalk.jaade.ativo': true,
  'iatalk.jaade.atendimento': true,
  'iatalk.jaade.aplicacao': APP,
  'iatalk.jaade.segredo': 'whsec_' + 'a'.repeat(43),
  'iatalk.envio.canal': CANAL,
};

function enviarEvento(conversa, texto, versao = 1) {
  const cfg = fila.configuracao(EMPRESA);
  const id = `ev_${++seq}`;
  if (versao === 1 && !db.prepare('SELECT 1 FROM jaade_talk_responsaveis WHERE conversa=?').get(conversa)) {
    const evDono = {
      id: `ev_dono_${seq}`, tipo: 'conversa.responsavel_alterado', em: new Date().toISOString(),
      dados: { conversa: { id: conversa, canal: CANAL, situacao: 'aberta' }, responsavel: { tipo: 'automacao', aplicacao_id: APP }, com_esta_aplicacao: true, responsavel_versao: 1 },
    };
    fila.receber(cfg, evDono, Buffer.from(JSON.stringify(evDono)));
  }
  const ev = {
    id, tipo: 'mensagem.recebida', em: new Date().toISOString(),
    dados: { conversa: { id: conversa, canal: CANAL, situacao: 'aberta', responsavel_versao: versao }, contato: { id: CONTATO, nome: 'Cliente' }, mensagem: { id: `m_${seq}`, tipo: 'texto', texto } },
  };
  fila.receber(cfg, ev, Buffer.from(JSON.stringify(ev)));
}

test.beforeEach((t) => {
  db = banco.inicializarDB(':memory:');
  t.mock.method(parametros, 'valores', (e) => (e === EMPRESA ? cfgFake : {}));
});

function criarAmbiente({ elegiveis = [], reserva = true, recusar = null } = {}) {
  const enviadas = [];
  const transferencias = [];
  class OrqFalso {
    async processarMensagem(entrada) {
      return { status: 'coleta', respostaTexto: `Orq recebeu: ${entrada.texto}` };
    }
  }
  const consumidor = criarConsumidor({
    OrquestradorJaade: OrqFalso,
    resolver: async () => ({ status: 'verificado', fonte: 1, solicitante: { id: '1', cddepartment: '1' } }),
    entregar: async (x) => { enviadas.push(x.texto); return true; },
    registrarDecisao: async () => true,
    listarSetores: async () => elegiveis,
    humanoDisponivel: () => reserva,
    encaminharHumano: async (x) => { transferencias.push(x); return !(recusar && x.setor === recusar); },
  });
  const drenar = async () => { while (await consumidor.processarProximo(EMPRESA)) {} };
  return { enviadas, transferencias, drenar, consumidor };
}

test('1 setor elegível transfere direto sem perguntar', async () => {
  const { enviadas, transferencias, drenar } = criarAmbiente({ elegiveis: [{ codigo: 'protheus', texto: 'Suporte Protheus', ordem: 1 }] });
  enviarEvento('cv_1', 'Quero falar com atendente');
  await drenar();
  assert.equal(enviadas.length, 0);
  assert.equal(transferencias.length, 1);
  assert.equal(transferencias[0].setor, 'protheus');
});

test('2+ setores: oferece lista e aceita escolha por número e por nome sem acento', async () => {
  const lista = [
    { codigo: 'protheus', texto: 'Suporte Protheus', ordem: 1 },
    { codigo: 'fiscal', texto: 'Fiscal e Tributário', ordem: 2 },
  ];
  const a = criarAmbiente({ elegiveis: lista });
  enviarEvento('cv_2a', 'Quero um atendente');
  await a.drenar();
  assert.match(a.enviadas[0], /1\) Suporte Protheus\n2\) Fiscal e Tributário/);
  enviarEvento('cv_2a', '1');
  await a.drenar();
  assert.equal(a.transferencias[0].setor, 'protheus');
  assert.match(a.enviadas[1], /Pronto, passei para o Suporte Protheus/);

  const b = criarAmbiente({ elegiveis: lista });
  enviarEvento('cv_2b', 'atendente');
  await b.drenar();
  enviarEvento('cv_2b', 'fiscal e tributario');
  await b.drenar();
  assert.equal(b.transferencias[0].setor, 'fiscal');
});

test('resposta inválida 1x repete lista; 2x vai para o setor reserva', async () => {
  const lista = [
    { codigo: 'protheus', texto: 'Suporte Protheus', ordem: 1 },
    { codigo: 'fiscal', texto: 'Fiscal', ordem: 2 },
  ];
  const a = criarAmbiente({ elegiveis: lista, reserva: true });
  enviarEvento('cv_3', 'atendente');
  await a.drenar();
  enviarEvento('cv_3', 'nao sei');
  await a.drenar();
  assert.match(a.enviadas[1], /Não entendi qual área você escolheu/);
  assert.equal(a.transferencias.length, 0);
  enviarEvento('cv_3', '99');
  await a.drenar();
  assert.equal(a.transferencias.length, 1);
  assert.equal(a.transferencias[0].setor, undefined);
});

test('cancelar volta à Jaade; sem elegíveis e sem reserva mantém comportamento atual', async () => {
  const lista = [
    { codigo: 'protheus', texto: 'Suporte Protheus', ordem: 1 },
    { codigo: 'fiscal', texto: 'Fiscal', ordem: 2 },
  ];
  const a = criarAmbiente({ elegiveis: lista, reserva: true });
  enviarEvento('cv_4', 'atendente');
  await a.drenar();
  enviarEvento('cv_4', 'cancelar');
  await a.drenar();
  assert.match(a.enviadas[1], /continuamos por aqui/);
  assert.equal(a.transferencias.length, 0);
  enviarEvento('cv_4', 'Meu erro é na NF-e');
  await a.drenar();
  assert.match(a.enviadas[2], /Orq recebeu: Meu erro é na NF-e/);

  const b = criarAmbiente({ elegiveis: [], reserva: false });
  enviarEvento('cv_5', 'atendente');
  await b.drenar();
  assert.match(b.enviadas[0], /Não consigo chamar a equipe por aqui agora/);
  assert.equal(b.transferencias.length, 0);
});

test('se alguém assume no meio (versão alterada), escolha é descartada e nada é transferido', async () => {
  const lista = [
    { codigo: 'protheus', texto: 'Suporte Protheus', ordem: 1 },
    { codigo: 'fiscal', texto: 'Fiscal', ordem: 2 },
  ];
  const a = criarAmbiente({ elegiveis: lista, reserva: true });
  enviarEvento('cv_6', 'atendente', 1);
  await a.drenar();
  const cfg = fila.configuracao(EMPRESA);
  const evHumano = {
    id: `ev_hum_${++seq}`, tipo: 'conversa.responsavel_alterado', em: new Date().toISOString(),
    dados: { conversa: { id: 'cv_6', canal: CANAL, situacao: 'aberta' }, responsavel: { tipo: 'pessoa', id: 'usr_1' }, com_esta_aplicacao: false, responsavel_versao: 2 },
  };
  fila.receber(cfg, evHumano, Buffer.from(JSON.stringify(evHumano)));
  enviarEvento('cv_6', '1', 2);
  await a.drenar();
  assert.equal(a.transferencias.length, 0);
});

test('setor escolhido recusado pelo Talk: tenta o setor reserva com outra chave', async () => {
  const lista = [
    { codigo: 'protheus', texto: 'Suporte Protheus', ordem: 1 },
    { codigo: 'fiscal', texto: 'Fiscal', ordem: 2 },
  ];
  const a = criarAmbiente({ elegiveis: lista, recusar: 'fiscal' });
  enviarEvento('cv_rec', 'atendente');
  await a.drenar();
  enviarEvento('cv_rec', '2');
  await a.drenar();
  assert.equal(a.transferencias.length, 2);
  assert.equal(a.transferencias[0].setor, 'fiscal');
  assert.equal(a.transferencias[1].setor, undefined, 'sem setor = reserva');
  assert.notEqual(a.transferencias[1].idempotencyKey, a.transferencias[0].idempotencyKey);
});

test('escolha pendente sobrevive a reinício do IA Service', async () => {
  const lista = [
    { codigo: 'protheus', texto: 'Suporte Protheus', ordem: 1 },
    { codigo: 'fiscal', texto: 'Fiscal', ordem: 2 },
  ];
  const antes = criarAmbiente({ elegiveis: lista });
  enviarEvento('cv_rein', 'atendente');
  await antes.drenar();
  assert.match(antes.enviadas[0], /Com qual área/);
  const depois = criarAmbiente({ elegiveis: lista }); // processo novo: sessões em memória vazias
  enviarEvento('cv_rein', '2');
  await depois.drenar();
  assert.equal(depois.transferencias.length, 1);
  assert.equal(depois.transferencias[0].setor, 'fiscal');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM jaade_talk_escolhas_setor').get().n, 0);
});

test('cliente não responde à lista: o laço vence o prazo e manda ao setor reserva', async () => {
  const lista = [
    { codigo: 'protheus', texto: 'Suporte Protheus', ordem: 1 },
    { codigo: 'fiscal', texto: 'Fiscal', ordem: 2 },
  ];
  const a = criarAmbiente({ elegiveis: lista });
  enviarEvento('cv_prazo', 'atendente');
  await a.drenar();
  assert.equal(await a.consumidor.vencerEscolhas(EMPRESA), 0, 'dentro do prazo nada acontece');
  assert.equal(await a.consumidor.vencerEscolhas(EMPRESA, Date.now() + 16 * 60000), 1);
  assert.equal(a.transferencias.length, 1);
  assert.equal(a.transferencias[0].setor, undefined, 'sem setor = reserva');
  assert.equal(await a.consumidor.vencerEscolhas(EMPRESA, Date.now() + 16 * 60000), 0, 'não repete');
  enviarEvento('cv_prazo', '1');
  await a.drenar();
  assert.equal(a.transferencias.length, 1, 'conversa já renunciada: nada mais é feito');
});

test('prazo vencido sem setor reserva: só descarta a escolha, sem transferir', async () => {
  const lista = [
    { codigo: 'protheus', texto: 'Suporte Protheus', ordem: 1 },
    { codigo: 'fiscal', texto: 'Fiscal', ordem: 2 },
  ];
  const a = criarAmbiente({ elegiveis: lista, reserva: false });
  enviarEvento('cv_semres', 'atendente');
  await a.drenar();
  assert.equal(await a.consumidor.vencerEscolhas(EMPRESA, Date.now() + 16 * 60000), 1);
  assert.equal(a.transferencias.length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM jaade_talk_escolhas_setor').get().n, 0);
});
