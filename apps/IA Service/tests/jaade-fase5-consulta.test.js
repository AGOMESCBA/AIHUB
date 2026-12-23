'use strict';

// Fase 5 da estabilização do chamado pelo WhatsApp: consulta em ordem cronológica (§3.7, C6), chave
// iatalk.jaade.consulta. Consumidor, máquina, registro local e banco reais; SoftExpert e IA não entram.
//
// Garante: chave desligada = respostas de hoje; ligada, "cadê o número do chamado" lista no formato do
// §3.7 (5 mais recentes de 30 dias, ordem crescente) com rascunho ativo (volta à mesma pergunta sem
// perder nada), sem rascunho e depois de 15 min; sem chamados = resposta amigável; identidade não
// confirmada = identifica e depois lista; só vê os chamados do próprio contato ou solicitante.

const test = require('node:test');
const assert = require('node:assert/strict');
const { inicializarDB, getDB } = require('../backend/database');

process.env.SVC_DATA_CRYPTO_KEY = process.env.SVC_DATA_CRYPTO_KEY || Buffer.alloc(32, 5).toString('hex');
test.before(() => inicializarDB(':memory:'));

const parametros = require('../../IAHUB/backend/parametros/store');
const consulta = require('../backend/services/jaade-consulta');
const { comandoGeral, _textos } = require('../backend/services/jaade-maquina-v2');

const LISTA = /Estes são os seus chamados dos últimos 30 dias/;
const LINHA = /^• JA-\d{8}(?: \/ SE #\d+)? - \d{2}\/\d{2}\/\d{4} \d{2}:\d{2} - .+ - \*(?:Na fila|Abrindo|Aberto|Em revisão pela equipe|Em análise)\*$/;
const RELATO = 'O relatório de vendas do IREPORT aborta quando clico em imprimir.';
const linhasDa = texto => texto.split('\n').filter(l => l.startsWith('• '));

let seqFonte = 0;
const fontePorSolicitante = new Map();
async function ambiente(t, conversa, { maquina = true, chave = true, solicitante = '160', departamento = '52', fonte = null, verificado = true } = {}) {
  const { criarConsumidor } = require('../backend/services/jaade-talk-consumidor');
  const { OrquestradorJaade } = require('../backend/services/jaade-conversa/orquestrador');
  const contatos = require('../backend/services/jaade-talk-contatos');
  const fontesRepo = require('../backend/repositories/agente-local-repository');
  const solicitacoes = require('../backend/services/jaade-solicitacoes');
  const db = getDB();
  const chaves = { maquina, chave };
  t.mock.method(parametros, 'valores', () => ({ 'iatalk.jaade.maquina_v2': chaves.maquina, 'iatalk.jaade.dialogo_ia': false, 'iatalk.jaade.consulta': chaves.chave }));
  const f = fonte || fontesRepo.criarFonte(1, { connectionKey: 'f5-' + (++seqFonte), nome: 'SE', sistemaOrigem: 'softexpert', adapter: 'softexpert-sqlserver', ativo: true }).id;
  db.prepare(`INSERT OR IGNORE INTO jaade_talk_responsaveis (empresa, aplicacao, canal, conversa, dono, versao)
    VALUES (1, 'app1', 'can1', ?, 'jaade', 1)`).run(conversa);
  const idOk = { status: 'verificado', fonte: f, cliente: 'Cliente Teste',
    solicitante: { id: solicitante, cduser: solicitante, iduser: '001', cddepartment: departamento, nome: 'Pessoa Teste' } };
  const estadoId = { verificado };
  const id = () => (estadoId.verificado ? idOk : { status: 'verificacao_necessaria' });
  t.mock.method(contatos, 'identificar', async () => idOk);
  t.mock.method(contatos, 'referencia', c => 'ref-' + c.conversa);
  const enviadas = [];
  const c = criarConsumidor({ OrquestradorJaade, registroLocal: true, resolver: async () => id(),
    registrarDecisao: async () => true, entregar: async ({ texto }) => { enviadas.push(texto); return true; },
    encaminharHumano: async () => true, humanoDisponivel: () => true });
  let seq = 0;
  const ctxBase = () => ({ empresa: 1, aplicacao: 'app1', canal: 'can1', conversa, contato: 'ct-' + conversa, responsavel: 'jaade', donoCanal: 'talk', responsavel_versao: 1 });
  const enviar = async texto => {
    seq += 1;
    const ok = await c.tratar('mensagem.recebida', { ...ctxBase(), evento: `${conversa}-${seq}`, tipo: 'texto', texto, midia: null, instante: Date.now() }, '5565999875116');
    assert.equal(ok, true, 'mensagem tratada: ' + texto);
    return enviadas.at(-1);
  };
  const confirmados = () => db.prepare("SELECT * FROM jaade_solicitacoes WHERE fonte=? AND estado='confirmada' ORDER BY id").all(f);
  return { enviar, fonte: f, chaves, estadoId, confirmados, db };
}
// Abre um chamado completo pela máquina de etapas (confirmação local).
async function abrir(a, relato = RELATO) {
  await a.enviar('1');
  await a.enviar('1');
  assert.match(await a.enviar(relato), /gostaria de enviar um arquivo/);
  assert.match(await a.enviar('não'), /Confira os dados/);
  assert.match(await a.enviar('1'), /JA-\d{8}/);
}

// ── Reconhecimento ─────────────────────────────────────────────────────────
test('pedeConsulta: frases curtas de consulta; relato que cita "meus chamados" no meio não é consulta', () => {
  for (const s of ['cadê o número do chamado', 'Cade meu chamado?', 'meus chamados', 'status do chamado', 'Qual o status do chamado'.replace('Qual o ', ''),
    'como está meu chamado', 'quero ver meus chamados', 'número do chamado', 'bom dia, cadê o protocolo', 'consultar chamados'])
    assert.equal(consulta.pedeConsulta(s), true, s);
  for (const s of ['quero abrir um chamado', 'o sistema trava quando abro a tela de meus chamados no portal do SoftExpert e fica carregando sem parar',
    'oi', '1', '', null]) assert.equal(consulta.pedeConsulta(s), false, String(s));
  // Máquina (Fase 2): o mesmo limite vale para o comando geral.
  assert.equal(comandoGeral('meus chamados'), 'consulta');
  assert.equal(comandoGeral('o sistema trava quando abro a tela de meus chamados no portal do SoftExpert e fica carregando sem parar'), null);
});

test('situação ao cliente e assunto curto', () => {
  assert.equal(consulta.situacao({ idprocess: '037512', integracao: 'aberta' }), 'Aberto');
  assert.equal(consulta.situacao({ integracao: 'abrindo' }), 'Abrindo');
  assert.equal(consulta.situacao({ integracao: 'fila' }), 'Na fila');
  assert.equal(consulta.situacao({ integracao: 'revisar' }), 'Em revisão pela equipe');
  assert.equal(consulta.situacao({ integracao: 'manual' }), 'Em revisão pela equipe');
  assert.equal(consulta.assuntoCurto('Erro curto'), 'Erro curto');
  const longo = consulta.assuntoCurto('A nota fiscal de saída não transmite para a SEFAZ desde ontem à tarde em todas as filiais');
  assert.ok(longo.length <= 61 && longo.endsWith('…'), longo);
  assert.doesNotMatch(consulta.assuntoCurto('minha senha é Abc@12345 e não entra'), /Abc@12345/);
});

// ── Chave desligada ────────────────────────────────────────────────────────
test('chave desligada: no meio da abertura vale o texto de hoje; nada é listado', async t => {
  const a = await ambiente(t, 'f5-off', { chave: false });
  await abrir(a);
  await a.enviar('1');
  const r = await a.enviar('cadê o número do chamado');
  assert.ok(r.startsWith(_textos.CONSULTA), 'texto fixo da Fase 2');
  assert.doesNotMatch(r, LISTA);
});

// ── Chave ligada ───────────────────────────────────────────────────────────
test('sem rascunho: lista em ordem crescente no formato do §3.7, com SE e situação', async t => {
  const a = await ambiente(t, 'f5-lista');
  await abrir(a, 'Primeiro problema: a tela de pedidos trava.');
  await abrir(a, 'Segundo problema: o relatório de vendas aborta.');
  const [c1, c2] = a.confirmados();
  assert.equal(c1.contato_ref, 'ref-f5-lista', 'contato_ref gravado na confirmação');
  // HMAC-SHA256 em hex (64 caracteres): nunca o código cru do solicitante. Não usar includes('160'):
  // o hex aleatório contém essa sequência por acaso em ~1,5% das execuções (falso vermelho).
  assert.match(String(c1.solicitante_ref || ''), /^[0-9a-f]{64}$/, 'solicitante_ref é HMAC');
  a.db.prepare("UPDATE jaade_solicitacoes SET integracao='aberta', idprocess='037512' WHERE id=?").run(c1.id);
  a.db.prepare("UPDATE jaade_solicitacoes SET integracao='fila' WHERE id=?").run(c2.id);
  const r = await a.enviar('cadê o número do chamado');
  assert.match(r, LISTA);
  const linhas = linhasDa(r);
  assert.equal(linhas.length, 2);
  for (const l of linhas) assert.match(l, LINHA);
  assert.match(linhas[0], new RegExp(`^• JA-${String(c1.id).padStart(8, '0')} / SE #037512 - .* - Primeiro problema: a tela de pedidos trava\\. - \\*Aberto\\*$`));
  assert.match(linhas[1], new RegExp(`^• JA-${String(c2.id).padStart(8, '0')} - .* - Segundo problema.* - \\*Na fila\\*$`));
});

test('com rascunho ativo: a lista sai e a conversa volta para a mesma pergunta, sem perder o que foi preenchido', async t => {
  const a = await ambiente(t, 'f5-rasc');
  await abrir(a);
  await a.enviar('1');
  await a.enviar('2');                       // sistema: SoftExpert → pergunta do relato
  const r = await a.enviar('meus chamados');
  assert.match(r, LISTA);
  assert.equal(linhasDa(r).length, 1);
  assert.match(r, /com suas palavras/i, 'repete a pergunta do relato');
  assert.match(await a.enviar('Workflow parado na atividade de aprovação de compras.'), /gostaria de enviar um arquivo/);
  const resumo = await a.enviar('não');
  assert.match(resumo, /Sistema:\* SoftExpert/, 'o sistema escolhido antes da consulta foi mantido');
  assert.match(resumo, /Workflow parado/);
});

test('na confirmação: consulta não confirma nada e reapresenta a confirmação', async t => {
  const a = await ambiente(t, 'f5-conf');
  await abrir(a);
  await a.enviar('1'); await a.enviar('1');
  await a.enviar('Outro relato de teste para a confirmação.');
  assert.match(await a.enviar('não'), /Confira os dados/);
  const antes = a.confirmados().length;
  const r = await a.enviar('status do chamado');
  assert.match(r, LISTA);
  assert.equal(a.confirmados().length, antes, 'nada foi confirmado');
  assert.match(await a.enviar('1'), /JA-\d{8}/, 'a confirmação continua valendo');
});

test('depois de 15 min (estado vencido e processo reiniciado): a consulta funciona', async t => {
  const a = await ambiente(t, 'f5-15');
  await abrir(a);
  a.db.prepare("UPDATE jaade_conversa_estado SET expira=? WHERE conversa='f5-15'").run(Date.now() - 1);
  const b = await ambiente(t, 'f5-15', { fonte: a.fonte }); // consumidor novo = memória vazia
  const r = await b.enviar('cadê meu chamado');
  assert.match(r, LISTA);
  assert.equal(linhasDa(r).length, 1);
});

test('contato sem chamados recebe resposta amigável (com e sem abertura em andamento)', async t => {
  const a = await ambiente(t, 'f5-vazio', { solicitante: '999', departamento: '77' });
  const r = await a.enviar('meus chamados');
  assert.match(r, /Não encontrei chamados seus registrados por aqui nos últimos 30 dias/);
  assert.match(r, /quero abrir um chamado/);
  await a.enviar('1');
  const r2 = await a.enviar('meus chamados');
  assert.match(r2, /Não encontrei chamados/);
  assert.doesNotMatch(r2, /quero abrir um chamado/, 'no meio da abertura não sugere abrir outro');
  assert.match(r2, /Em qual \*sistema\*/);
});

test('janela: só os 5 mais recentes dos últimos 30 dias, em ordem crescente', async t => {
  const a = await ambiente(t, 'f5-janela');
  for (let i = 1; i <= 7; i++) await abrir(a, `Problema número ${i} do teste de janela.`);
  const ids = a.confirmados().map(r => r.id);
  const dia = 86400000, agora = Date.now();
  // O 1º fica fora da janela (31 dias); os demais em datas crescentes.
  ids.forEach((id, i) => a.db.prepare('UPDATE jaade_solicitacoes SET criado=? WHERE id=?').run(i === 0 ? agora - 31 * dia : agora - (10 - i) * dia, id));
  const linhas = linhasDa(await a.enviar('meus chamados'));
  assert.equal(linhas.length, 5);
  assert.deepEqual(linhas.map(l => Number(l.match(/JA-(\d{8})/)[1])), ids.slice(2), 'os 5 mais recentes, do mais antigo para o mais novo');
});

test('isolamento: outro contato com outro solicitante não vê os chamados; o mesmo solicitante (consultor) vê', async t => {
  const a = await ambiente(t, 'f5-iso-a');
  await abrir(a);
  const outro = await ambiente(t, 'f5-iso-b', { fonte: a.fonte, solicitante: '200', departamento: '52' });
  assert.match(await outro.enviar('meus chamados'), /Não encontrei chamados/);
  const mesmoUsuarioOutroCliente = await ambiente(t, 'f5-iso-c', { fonte: a.fonte, solicitante: '160', departamento: '99' });
  assert.match(await mesmoUsuarioOutroCliente.enviar('meus chamados'), /Não encontrei chamados/, 'mesmo usuário em outro departamento');
  // Chamado aberto por consultor para o solicitante 160/52: sem contato_ref, com solicitante_ref.
  const [c] = a.confirmados();
  a.db.prepare("UPDATE jaade_solicitacoes SET contato_ref=NULL WHERE id=?").run(c.id);
  const mesmoSolicitante = await ambiente(t, 'f5-iso-d', { fonte: a.fonte });
  const r = await mesmoSolicitante.enviar('meus chamados');
  assert.equal(linhasDa(r).length, 1, 'o mesmo solicitante vê, por outro número');
});

test('registros anteriores às colunas (refs vazias) são encontrados pelo conteúdo, sem gravar nada', async t => {
  const a = await ambiente(t, 'f5-legado');
  await abrir(a);
  const [c] = a.confirmados();
  a.db.prepare('UPDATE jaade_solicitacoes SET contato_ref=NULL, solicitante_ref=NULL WHERE id=?').run(c.id);
  const antes = a.db.prepare('SELECT * FROM jaade_solicitacoes WHERE id=?').get(c.id);
  assert.equal(linhasDa(await a.enviar('meus chamados')).length, 1);
  assert.deepEqual(a.db.prepare('SELECT * FROM jaade_solicitacoes WHERE id=?').get(c.id), antes, 'consulta é só leitura');
  const outro = await ambiente(t, 'f5-legado-x', { fonte: a.fonte, solicitante: '300', departamento: '52' });
  assert.match(await outro.enviar('meus chamados'), /Não encontrei chamados/);
});

test('identidade não confirmada: pede o e-mail primeiro e lista logo depois da confirmação', async t => {
  const a = await ambiente(t, 'f5-id');
  await abrir(a);
  const b = await ambiente(t, 'f5-id', { fonte: a.fonte, verificado: false });
  assert.match(await b.enviar('cadê o número do chamado'), /Para consultar seus chamados com segurança.*e-mail/s);
  b.estadoId.verificado = true;
  const r = await b.enviar('123456');
  assert.match(r, LISTA);
  assert.equal(linhasDa(r).length, 1);
});

test('máquina antiga (maquina_v2 desligada) com a consulta ligada: lista sem mexer no fluxo atual', async t => {
  const a = await ambiente(t, 'f5-v1', { maquina: false });
  const r = await a.enviar('meus chamados');
  assert.match(r, /Não encontrei chamados/);
  assert.doesNotMatch(r, /Ainda não consigo consultar/);
});
