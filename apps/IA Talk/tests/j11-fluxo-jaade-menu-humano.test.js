'use strict';

// Fluxo completo no IA Talk: canal com menu ligado e setor padrão atendido pela Jaade.
// 1) Na entrada, vai direto para a Jaade (sem mostrar menu de setores antes).
// 2) Quando a Jaade transfere para atendimento humano (sem consultor), abre o menu
//    apenas com os setores humanos (sem o setor da Jaade).
// 3) Resposta do cliente ("2") escolhe o setor humano certo e vencimento não volta à Jaade.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { novoId, agora } = require('../backend/ids');
const { Atendimento } = require('../backend/atendimento/servico');
const { Despachante } = require('../backend/mensagens/despachante');
const tokensAplicacao = require('../backend/acesso/tokens-aplicacao');

cifra.definirChaveParaTeste(crypto.randomBytes(32));

const CLIENTE_A = '5565988881001';
const CLIENTE_B = '5565988881002';
const t0 = agora();

let db; let atendimento; let despachante;
const ids = {};
const envios = [];
let seq = 0;

const msg = (de, texto) => ({
  id_provedor: `sim_${de}@c.us_${++seq}`,
  id_decisao: String(seq),
  de: { tipo: 'telefone', valor: de },
  tipo: 'texto',
  texto,
  nome: `Cliente ${seq}`,
  em: agora(),
});

const conversaDe = (tel) => db.prepare(
  'SELECT cv.* FROM conversas cv JOIN contatos c ON c.id = cv.contato_id WHERE c.telefone = ? ORDER BY cv.aberta_em DESC LIMIT 1'
).get(tel);

test.before(async () => {
  db = abrirBanco({ arquivo: ':memory:' });
  const ins = (sql, ...v) => db.prepare(sql).run(...v);

  ids.e1 = novoId('empresa');
  ins("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'J2A', 'j2a', ?, ?)", ids.e1, t0, t0);

  ids.jaade = novoId('setor');
  ids.protheus = novoId('setor');
  ids.softexpert = novoId('setor');
  const menuAtivo = (ordem) => JSON.stringify({ aparece: true, ordem });
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, menu, horario, fora_horario, criado_em, atualizado_em) VALUES (?, ?, 'suporte-jaade', 'Suporte Jaade', ?, '{\"ligado\":false}', '{\"ligado\":false}', ?, ?)",
    ids.jaade, ids.e1, menuAtivo(1), t0, t0);
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, menu, horario, fora_horario, criado_em, atualizado_em) VALUES (?, ?, 'suporte-protheus', 'Suporte Protheus', ?, '{\"ligado\":false}', '{\"ligado\":false}', ?, ?)",
    ids.protheus, ids.e1, menuAtivo(2), t0, t0);
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, menu, horario, fora_horario, criado_em, atualizado_em) VALUES (?, ?, 'suporte-softexpert', 'Suporte Softexpert', ?, '{\"ligado\":false}', '{\"ligado\":false}', ?, ?)",
    ids.softexpert, ids.e1, menuAtivo(3), t0, t0);

  // Regra de produção (20/12): setor humano só recebe transferência se tiver atendente ativo.
  ins("INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES ('usr_atd', 'Atendente', '5565911110000', ?, ?)", t0, t0);
  ins("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES ('mbr_atd', ?, 'usr_atd', 'atendente', ?, ?)", ids.e1, t0, t0);
  ins('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)', ids.protheus, 'usr_atd');
  ins('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)', ids.softexpert, 'usr_atd');

  ids.app = novoId('aplicacao');
  ins(`INSERT INTO aplicacoes (id, empresa_id, nome, situacao, escopos, webhook_url, webhook_ativo, webhook_segredo_cifrado, criado_em, atualizado_em)
       VALUES (?, ?, 'Jaade', 'ativa', '["atendimento:transferir","mensagens:enviar"]', 'https://jaade.teste/webhook', 1, ?, ?, ?)`,
    ids.app, ids.e1, cifra.cifrar('whsec_teste'), t0, t0);
  ins('UPDATE setores SET automacao_aplicacao_id = ? WHERE id = ?', ids.app, ids.jaade);

  ids.canal = novoId('canal');
  const menuCfg = JSON.stringify({ ligado: true, saudacao: 'Olá! Para agilizar seu atendimento, escolha o setor:', tentativas: 2, tempo_min: 10 });
  ins(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em,
      envio_modo, recebimento_modo, numeros_teste, uso, atendimento_empresa_id, setor_padrao_id, menu)
    VALUES (?, ?, 'J2A Comercial', '5565900000000', 'wweb', 'conectado', ?, 1, 's1', ?, ?, 'teste', 'todos', ?, 'atendimento', ?, ?, ?)`,
    ids.canal, ids.e1, t0, t0, t0, JSON.stringify([CLIENTE_A, CLIENTE_B]), ids.e1, ids.jaade, menuCfg);
  ins('INSERT INTO aplicacao_canais (aplicacao_id, canal_id) VALUES (?, ?)', ids.app, ids.canal);

  const supervisorFalso = {
    filhos: new Map([[ids.canal, {}]]),
    enviar: async (_c, env) => { envios.push({ para: env.para, texto: env.texto }); return { ok: true, id_provedor: `out_${++seq}` }; },
  };
  despachante = new Despachante({ db, supervisor: supervisorFalso, intervaloMinimoMs: 0, variacaoMs: 0, esperas: [10] });
  atendimento = new Atendimento({ db, despachante });
});

test('primeira mensagem entra direto na Jaade (sem mostrar menu de setores)', async () => {
  envios.length = 0;
  atendimento.receber(ids.canal, msg(CLIENTE_A, 'boa tarde'));
  await despachante._cuidarDoCanal(db.prepare('SELECT * FROM canais WHERE id = ?').get(ids.canal));

  const cv = conversaDe(CLIENTE_A);
  assert.equal(cv.setor_id, ids.jaade);
  assert.equal(cv.triagem_desde, null, 'não deve entrar em triagem na abertura');
  assert.equal(cv.automacao_aplicacao_id, ids.app, 'Jaade deve assumir direto');
  assert.equal(envios.length, 0, 'IA Talk não deve enviar o menu de setores antes da Jaade');
});

test('ao transferir pela Jaade para atendente humano, envia menu apenas dos setores humanos (sem Jaade) e aceita escolha 2', async () => {
  envios.length = 0;
  const cv = conversaDe(CLIENTE_A);
  const appCtx = { aplicacaoId: ids.app, empresaId: ids.e1, nome: 'Jaade' };

  const res = atendimento.transferirPelaAutomacao(appCtx, cv.id, {
    setor: 'suporte-protheus',
    consultor: null,
    motivo: 'Cliente pediu atendimento humano',
    versao: cv.responsavel_versao,
    chave: 'trf-sim-1',
  });
  assert.equal(res.repetido, false);
  await despachante._cuidarDoCanal(db.prepare('SELECT * FROM canais WHERE id = ?').get(ids.canal));

  const depoisTrf = conversaDe(CLIENTE_A);
  assert.ok(depoisTrf.triagem_desde, 'deve entrar em triagem para escolher o setor humano');
  assert.equal(depoisTrf.automacao_aplicacao_id, null);

  assert.equal(envios.length, 1);
  const menuTexto = envios[0].texto;
  assert.match(menuTexto, /1\s*[–-]\s*Suporte Protheus/);
  assert.match(menuTexto, /2\s*[–-]\s*Suporte Softexpert/);
  assert.doesNotMatch(menuTexto, /Suporte Jaade/, 'setor da Jaade não pode aparecer no menu humano');

  // Cliente escolhe "2" -> deve ir para Suporte Softexpert, sem religar a Jaade
  atendimento.receber(ids.canal, msg(CLIENTE_A, '2'));
  const finalCv = conversaDe(CLIENTE_A);
  assert.equal(finalCv.setor_id, ids.softexpert);
  assert.equal(finalCv.triagem_desde, null);
  assert.equal(finalCv.automacao_aplicacao_id, null);
});

test('se cliente não responder ao menu humano dentro do prazo, não volta para a Jaade', async () => {
  atendimento.receber(ids.canal, msg(CLIENTE_B, 'oi'));
  const cvB = conversaDe(CLIENTE_B);
  const appCtx = { aplicacaoId: ids.app, empresaId: ids.e1, nome: 'Jaade' };

  atendimento.transferirPelaAutomacao(appCtx, cvB.id, {
    setor: 'suporte-protheus',
    consultor: null,
    motivo: 'Cliente pediu atendimento humano',
    versao: cvB.responsavel_versao,
    chave: 'trf-sim-2',
  });

  db.prepare('UPDATE conversas SET triagem_desde = ? WHERE id = ?').run(new Date(Date.now() - 20 * 60_000).toISOString(), cvB.id);
  const vencidas = atendimento.vencerTriagens();
  assert.equal(vencidas, 1);

  const depois = conversaDe(CLIENTE_B);
  assert.equal(depois.triagem_desde, null);
  assert.equal(depois.setor_id, ids.protheus, 'deve permanecer no setor humano, não voltar ao setor padrão da Jaade');
  assert.equal(depois.automacao_aplicacao_id, null);
});
