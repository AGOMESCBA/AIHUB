'use strict';

// Fase 2 da estabilização do chamado pelo WhatsApp (23/12/2026): máquina de etapas gravada no banco
// (chave iatalk.jaade.maquina_v2). Consumidor real, registro local real, máquina real; IA Talk,
// identificação e SoftExpert simulados. Nenhuma chamada externa.
//
// Cobre §3.1–3.3 do prompt e os IDs B1 (reinício), B2, B5, B7, C1/C2/C3/C4 (mensagens confusas,
// correção e "voltar"), E1/E2 (fila) e a convivência com o fluxo atual (chave desligada).

const test = require('node:test');
const assert = require('node:assert/strict');
const { inicializarDB, getDB } = require('../backend/database');

process.env.SVC_DATA_CRYPTO_KEY = process.env.SVC_DATA_CRYPTO_KEY || Buffer.alloc(32, 9).toString('hex');
test.before(() => inicializarDB(':memory:'));

const parametros = require('../../IAHUB/backend/parametros/store');
let seqFonte = 0;
async function ambiente(t, conversa, { ligada = true } = {}) {
  const { criarConsumidor } = require('../backend/services/jaade-talk-consumidor');
  const { OrquestradorJaade } = require('../backend/services/jaade-conversa/orquestrador');
  const contatos = require('../backend/services/jaade-talk-contatos');
  const fontesRepo = require('../backend/repositories/agente-local-repository');
  const solicitacoes = require('../backend/services/jaade-solicitacoes');
  const db = getDB();
  const chave = { ligada };
  t.mock.method(parametros, 'valores', () => ({ 'iatalk.jaade.maquina_v2': chave.ligada }));
  const fonte = fontesRepo.criarFonte(1, { connectionKey: 'f2-' + (++seqFonte), nome: 'SE', sistemaOrigem: 'softexpert', adapter: 'softexpert-sqlserver', ativo: true });
  db.prepare(`INSERT OR IGNORE INTO jaade_talk_responsaveis (empresa, aplicacao, canal, conversa, dono, versao)
    VALUES (1, 'app1', 'can1', ?, 'jaade', 1)`).run(conversa);
  const id = { status: 'verificado', fonte: fonte.id, cliente: 'Cliente Teste',
    solicitante: { id: '160', cduser: '160', iduser: '001', cddepartment: '52', nome: 'Pessoa Teste' } };
  t.mock.method(contatos, 'identificar', async () => id);
  t.mock.method(contatos, 'referencia', () => 'ref-' + conversa);
  const enviadas = [];
  let falharEntrega = false;
  const identificacao = { pendente: false };
  const criar = () => criarConsumidor({ OrquestradorJaade, registroLocal: true,
    resolver: async () => identificacao.pendente ? { status: 'verificacao_necessaria' } : id,
    registrarDecisao: async () => true, entregar: async ({ texto }) => { if (falharEntrega) return false; enviadas.push(texto); return true; },
    encaminharHumano: async () => true, humanoDisponivel: () => true });
  let c = criar();
  let seq = 0;
  const ctxBase = () => ({ empresa: 1, aplicacao: 'app1', canal: 'can1', conversa, contato: 'ct-' + conversa, responsavel: 'jaade', donoCanal: 'talk', responsavel_versao: 1 });
  const enviar = async (texto, { tipo, midia = null, evento } = {}) => {
    seq += 1;
    const ok = await c.tratar('mensagem.recebida', { ...ctxBase(), evento: evento || `${conversa}-${seq}`,
      tipo: tipo || (midia ? 'imagem' : 'texto'), texto, midia, instante: Date.now() }, '5565999875116');
    assert.equal(ok, true, 'mensagem tratada: ' + texto);
    return enviadas.at(-1);
  };
  const registros = () => solicitacoes.consultar(1, fonte.id).filter(r => r).sort((a, b) => a.id - b.id);
  const ultimo = () => { const l = registros().at(-1); return l && solicitacoes.consultar(1, fonte.id, l.id); };
  const estado = () => require('../backend/services/jaade-conversa-estado').ler({ ...ctxBase() });
  return { enviar, enviadas, reiniciar: () => { c = criar(); }, registros, ultimo, estado, chave, consumidor: () => c, ctxBase, identificacao,
    falharEntrega: v => { falharEntrega = v; } };
}

const RELATO = 'O relatório de vendas do IREPORT aborta quando clico em imprimir.';
const imagem = (n = 'm1', extra = {}) => ({ id: n, nome: 'print.jpg', mime: 'image/jpeg', disponivel: true, tamanho: 1000, ...extra });
async function ateAnexo(a) {
  assert.match(await a.enviar('1'), /Em qual \*sistema\*/);
  assert.match(await a.enviar('1'), /me conte com suas palavras/i);
  assert.match(await a.enviar(RELATO), /gostaria de enviar um arquivo/);
}
async function ateConfirmacao(a) {
  await ateAnexo(a);
  const resumo = await a.enviar('não');
  assert.match(resumo, /Confira os dados para abertura do chamado/);
  return resumo;
}

test('chave desligada: o fluxo atual segue igual e nada é gravado na tabela nova', async t => {
  const a = await ambiente(t, 'cv-off', { ligada: false });
  assert.match(await a.enviar('1'), /Em qual \*sistema\*/);
  assert.match(await a.enviar('1'), /pode me contar/i, 'texto do fluxo atual');
  assert.equal(getDB().prepare("SELECT COUNT(*) n FROM jaade_conversa_estado WHERE conversa='cv-off'").get().n, 0);
});

test('fluxo completo: sistema → relato → anexo → resumo → "1" confirma; resumo com Produção e "3 - Corrigir"', async t => {
  const a = await ambiente(t, 'cv-ok');
  assert.match(await a.enviar('1'), /Perfeito, Pessoa! Já identifiquei seu cadastro \(Cliente Teste\)/);
  assert.equal(a.estado().etapa, 'SISTEMA');
  await a.enviar('protheus');
  assert.equal(a.estado().etapa, 'RELATO');
  await a.enviar(RELATO);
  assert.equal(a.estado().etapa, 'ANEXO');
  assert.equal(a.registros().length, 0, 'nenhum rascunho antes do resumo (B2)');
  const resumo = await a.enviar('', { midia: imagem() });
  assert.match(resumo, /Anexo recebido: \*print\.jpg\*/);
  assert.match(resumo, /Sistema:\* TOTVS Protheus/);
  assert.match(resumo, /Ambiente:\* Produção/);
  assert.match(resumo, /Anexo:\* print\.jpg/);
  assert.match(resumo, /3 - \*Corrigir\*/);
  assert.equal(a.estado().etapa, 'CONFIRMACAO');
  assert.match(await a.enviar('1'), /Registrei sua solicitação![\s\S]*JA-\d{8}/);
  const r = a.ultimo();
  assert.equal(r.estado, 'confirmada');
  assert.equal(r.dados.relato, RELATO);
  assert.equal(r.dados.sistema, 'TOTVS Protheus');
  assert.equal(r.anexos.length, 1);
  assert.equal(a.estado(), null, 'estado apagado ao concluir');
});

test('B2: "sim"/"1" antes do resumo nunca confirmam; "sim" na pergunta do anexo pede o arquivo', async t => {
  const a = await ambiente(t, 'cv-b2');
  await ateAnexo(a);
  assert.match(await a.enviar('sim'), /Pode enviar o arquivo/);
  assert.match(await a.enviar('quero enviar'), /Pode enviar o arquivo/);
  assert.equal(a.registros().length, 0);
  const resumo = await a.enviar('1');
  assert.match(resumo, /Confira os dados/);
  assert.equal(a.ultimo().estado, 'rascunho', '"1" na etapa do anexo só mostra o resumo');
});

test('B1: reinício (cache em memória apagado) em cada etapa continua da etapa gravada', async t => {
  const a = await ambiente(t, 'cv-b1');
  await a.enviar('1'); a.reiniciar();
  assert.match(await a.enviar('xyz'), /escolha o sistema/, 'SISTEMA mantida');
  await a.enviar('2'); a.reiniciar();
  assert.match(await a.enviar('oi'), /mais de detalhe/, 'RELATO mantida');
  await a.enviar(RELATO); a.reiniciar();
  assert.match(await a.enviar('sim'), /Pode enviar o arquivo/, 'ANEXO mantida');
  await a.enviar('1'); a.reiniciar();
  assert.match(await a.enviar('cadê o resumo'), /responda \*1\* para confirmar[\s\S]*Confira os dados/, 'CONFIRMACAO mantida');
  a.reiniciar();
  assert.match(await a.enviar('1'), /JA-\d{8}/);
  assert.equal(a.ultimo().dados.sistema, 'SoftExpert');
});

test('mensagens confusas em cada etapa mantêm a etapa e o relato não muda (C1/C2)', async t => {
  const a = await ambiente(t, 'cv-conf');
  await a.enviar('1');
  for (const x of ['cadê o resumo', 'não sei', '3', '😀', 'kkk']) { await a.enviar(x); assert.equal(a.estado().etapa, 'SISTEMA', x); }
  await a.enviar('1');
  for (const x of ['oi', 'não sei', '?', '😀', 'ok']) { await a.enviar(x); assert.equal(a.estado().etapa, 'RELATO', x); }
  await a.enviar(RELATO);
  for (const x of ['cadê o resumo', 'não sei', '3', '😀']) { await a.enviar(x); assert.equal(a.estado().etapa, 'ANEXO', x); }
  await a.enviar('não');
  for (const x of ['cadê o resumo', 'não sei', '😀', 'hã?', 'oi']) { await a.enviar(x); assert.equal(a.estado().etapa, 'CONFIRMACAO', x); }
  assert.equal(a.estado().dados.relato, RELATO, 'nada foi somado ao relato');
  assert.equal(a.ultimo().estado, 'rascunho');
  assert.equal(a.ultimo().dados.relato, RELATO);
});

test('complemento na confirmação: pergunta antes; "1" acrescenta, "2" descarta, outra resposta descarta', async t => {
  const a = await ambiente(t, 'cv-comp');
  await ateConfirmacao(a);
  assert.match(await a.enviar('acontece só na filial de Cuiabá desde ontem'), /Quer que eu acrescente isto ao relato/);
  assert.match(await a.enviar('2'), /deixei o relato como estava[\s\S]*Confira os dados/);
  assert.equal(a.estado().dados.relato, RELATO);
  await a.enviar('acontece só na filial de Cuiabá desde ontem');
  const resumo = await a.enviar('1');
  assert.match(resumo, /Acrescentei ao relato/);
  assert.match(resumo, /filial de Cuiabá/);
  assert.equal(a.ultimo().estado, 'rascunho', 'o "1" da pergunta do complemento não confirmou');
  await a.enviar('outra informação qualquer bem longa aqui');
  await a.enviar('cadê o resumo');              // outra resposta: a pergunta é descartada
  assert.match(await a.enviar('1'), /JA-\d{8}/, 'agora "1" confirma');
  assert.doesNotMatch(a.ultimo().dados.relato, /outra informação/);
});

test('correção: menu "3", mudar sistema, alterar relato (substitui), trocar anexo; resumo novo a cada mudança', async t => {
  const a = await ambiente(t, 'cv-corr');
  await ateConfirmacao(a);
  assert.match(await a.enviar('3'), /O que você quer corrigir\?/);
  assert.match(await a.enviar('1'), /Em qual \*sistema\*/);
  const r1 = await a.enviar('2');
  assert.match(r1, /Sistema:\* SoftExpert/);
  assert.equal(a.estado().etapa, 'CONFIRMACAO');
  assert.match(await a.enviar('alterar relato'), /substitui/);
  const r2 = await a.enviar('O botão salvar do formulário de compras não responde.');
  assert.match(r2, /Relato atualizado[\s\S]*botão salvar/);
  assert.doesNotMatch(r2, /IREPORT/, 'substituiu, não somou (C3)');
  assert.match(await a.enviar('trocar anexo'), /Ainda não há anexo/);
  const r3 = await a.enviar('', { midia: imagem('m9', { nome: 'tela.png', mime: 'image/png' }) });
  assert.match(r3, /Anexo:\* tela\.png/);
  assert.match(await a.enviar('trocar anexo'), /Anexo atual: \*tela\.png\*/);
  const r4 = await a.enviar('', { midia: imagem('m10', { nome: 'log.txt', mime: 'text/plain' }) });
  assert.match(r4, /Troquei o anexo anterior por: \*log\.txt\*/);
  assert.match(r4, /Anexo:\* log\.txt/);
  await a.enviar('trocar anexo');
  assert.match(await a.enviar('1'), /Anexo:\* sem anexo/, '"1" na troca deixa sem anexo');
  assert.match(await a.enviar('1'), /JA-\d{8}/);
  const r = a.ultimo();
  assert.equal(r.dados.sistema, 'SoftExpert');
  assert.equal(r.dados.relato, 'O botão salvar do formulário de compras não responde.');
  assert.equal(r.anexos.length, 0);
});

test('"voltar" volta uma etapa mantendo os dados; do resumo volta ao anexo sem confirmar', async t => {
  const a = await ambiente(t, 'cv-volta');
  await a.enviar('1');
  assert.match(await a.enviar('voltar'), /primeiro passo/);
  await a.enviar('1');
  assert.match(await a.enviar('voltar'), /Em qual \*sistema\*/);
  assert.equal(a.estado().dados.sistema, 'TOTVS Protheus', 'dado mantido');
  await a.enviar('1');
  await a.enviar(RELATO);
  await a.enviar('não');
  assert.match(await a.enviar('voltar'), /gostaria de enviar um arquivo/);
  assert.match(await a.enviar('1'), /Confira os dados/);
  assert.match(await a.enviar('3'), /corrigir/);
  assert.match(await a.enviar('voltar'), /Confira os dados/, 'do menu de correção volta ao resumo');
  assert.equal(a.ultimo().estado, 'rascunho');
});

test('cancelar, sair e menu (com erro de digitação) encerram limpo; segundo chamado pergunta sistema e anexo de novo (B5)', async t => {
  for (const [i, cmd] of ['cancelar', 'sair', 'menu', 'cancelr'].entries()) {
    const a = await ambiente(t, 'cv-canc-' + i);
    await ateConfirmacao(a);
    assert.match(await a.enviar(cmd), /cancelei esta solicitação/, cmd);
    assert.equal(a.ultimo().estado, 'cancelada');
    assert.equal(a.estado(), null);
    assert.match(await a.enviar('1'), /Em qual \*sistema\*/, 'novo chamado começa do sistema');
    await a.enviar('1');
    assert.match(await a.enviar(RELATO), /gostaria de enviar um arquivo/, 'pergunta do anexo de novo');
  }
});

test('anexo: indisponível → ANEXO_FALHOU (nenhum tipo é recusado); "1" segue sem anexo, "2" encerra', async t => {
  const a = await ambiente(t, 'cv-axf');
  await ateAnexo(a);
  assert.match(await a.enviar('', { midia: imagem('x1', { disponivel: false }) }), /Não consegui receber esse arquivo[\s\S]*Seguir sem anexo/);
  assert.equal(a.estado().etapa, 'ANEXO_FALHOU');
  assert.match(await a.enviar('hmm'), /Escolha uma das opções/);
  const resumo = await a.enviar('1');
  assert.match(resumo, /seguir sem o anexo[\s\S]*Anexo:\* sem anexo/);
  const b = await ambiente(t, 'cv-axf2');
  await ateAnexo(b);
  await b.enviar('', { midia: imagem('y1', { disponivel: false }) });
  assert.match(await b.enviar('2'), /cancelei/);
  assert.equal(b.estado(), null);
  const c = await ambiente(t, 'cv-axf3');
  await ateAnexo(c);
  await c.enviar('', { midia: imagem('z1', { disponivel: false }) });
  assert.match(await c.enviar('', { midia: imagem('z2', { nome: 'programa.exe', mime: 'application/octet-stream', tamanho: 17 * 1024 * 1024 }) }), /Anexo recebido[\s\S]*Anexo:\* programa\.exe/, 'outro arquivo válido no ANEXO_FALHOU');
});

test('anexo antes da etapa vai junto e pula a pergunta; anexo na confirmação substitui e reenvia o resumo (B4)', async t => {
  const a = await ambiente(t, 'cv-axa');
  await a.enviar('1');
  assert.match(await a.enviar('', { midia: imagem('p1') }), /Recebi o arquivo \*print\.jpg\*[\s\S]*sistema/);
  await a.enviar('1');
  const resumo = await a.enviar(RELATO);
  assert.match(resumo, /Confira os dados[\s\S]*Anexo:\* print\.jpg/, 'com arquivo, vai direto ao resumo');
  const novo = await a.enviar('', { midia: imagem('p2', { nome: 'outro.pdf', mime: 'application/pdf' }) });
  assert.match(novo, /Troquei o anexo anterior por: \*outro\.pdf\*[\s\S]*Confira os dados[\s\S]*Anexo:\* outro\.pdf/);
  assert.match(await a.enviar('', { midia: imagem('p3', { disponivel: false }) }), /O resumo continua o mesmo/);
  assert.equal(a.estado().etapa, 'CONFIRMACAO');
});

test('relato na primeira mensagem: guardado, pergunta só o sistema; com sistema citado vai ao anexo', async t => {
  const a = await ambiente(t, 'cv-rel1');
  assert.match(await a.enviar(RELATO), /Anotei o que você me contou[\s\S]*sistema/);
  assert.match(await a.enviar('2'), /gostaria de enviar um arquivo/);
  assert.equal(a.estado().dados.relato, RELATO);
  const b = await ambiente(t, 'cv-rel2');
  assert.match(await b.enviar('No Protheus a nota fiscal de saída não transmite para a SEFAZ.'), /Anotei[\s\S]*gostaria de enviar um arquivo/);
  assert.equal(b.estado().dados.sistema, 'TOTVS Protheus');
});

test('"2" na etapa do sistema é SoftExpert (não pede atendente), mesmo depois da saudação da identificação', async t => {
  const a = await ambiente(t, 'cv-dois');
  a.identificacao.pendente = true;
  assert.match(await a.enviar('oi'), /Como posso te atender\?/);   // saudação da identificação marca "saudou"
  a.identificacao.pendente = false;
  assert.match(await a.enviar('pessoa@cliente.com.br'), /sistema/);  // identificado sem passar pelo "1"
  assert.equal(a.estado().etapa, 'SISTEMA');
  assert.match(await a.enviar('2'), /me conte com suas palavras/);
  assert.equal(a.estado().dados.sistema, 'SoftExpert');
});

test('consulta ("cadê meu chamado") responde e mantém a etapa e os dados', async t => {
  const a = await ambiente(t, 'cv-cons');
  await ateAnexo(a);
  assert.match(await a.enviar('cadê meu chamado?'), /número chega para você por aqui[\s\S]*gostaria de enviar um arquivo/);
  assert.equal(a.estado().etapa, 'ANEXO');
  assert.equal(a.estado().dados.relato, RELATO);
});

test('"obrigado" depois de concluir não abre fluxo novo', async t => {
  const a = await ambiente(t, 'cv-obg');
  await ateConfirmacao(a);
  await a.enviar('1');
  assert.match(await a.enviar('obrigado'), /Por nada/);
  assert.equal(a.estado().etapa, 'MENU');
  assert.match(await a.enviar('1'), /sistema/);
});

test('troca de dono da conversa (responsavel_alterado) e nova versão zeram o estado', async t => {
  const a = await ambiente(t, 'cv-dono');
  await ateAnexo(a);
  assert.equal(await a.consumidor().tratar('conversa.responsavel_alterado', { ...a.ctxBase(), evento: 'dono-1' }), true);
  assert.equal(a.estado(), null);
});

test('mesmo evento reenviado (entrega falhou depois de gravar) recebe a mesma resposta, sem avançar de novo', async t => {
  const a = await ambiente(t, 'cv-idem');
  await a.enviar('1');
  a.falharEntrega(true);
  const ok = await a.consumidor().tratar('mensagem.recebida', { ...a.ctxBase(), evento: 'cv-idem-X', tipo: 'texto', texto: '1', midia: null, instante: Date.now() }, '5565999875116');
  assert.equal(ok, false);
  a.falharEntrega(false);
  a.reiniciar();
  const r = await a.enviar('1', { evento: 'cv-idem-X' });
  assert.match(r, /me conte com suas palavras/);
  assert.equal(a.estado().etapa, 'RELATO', 'o "1" repetido não virou relato nem avançou de novo');
});

test('troca de chave no meio: desligar descarta o rascunho da máquina nova sem erro; ligar descarta o do fluxo atual', async t => {
  const a = await ambiente(t, 'cv-troca');
  await ateConfirmacao(a);
  a.chave.ligada = false;
  a.reiniciar();
  const r = await a.enviar('1');
  assert.ok(r, 'respondeu sem erro');
  assert.doesNotMatch(r, /JA-\d{8}/, 'nunca confirma às cegas');
  assert.equal(getDB().prepare('SELECT estado FROM jaade_solicitacoes WHERE id=?').get(a.registros()[0].id).estado, 'cancelada');
  const b = await ambiente(t, 'cv-troca2', { ligada: false });
  await b.enviar('1'); await b.enviar('1'); await b.enviar(RELATO); await b.enviar('não');
  assert.equal(b.ultimo().estado, 'rascunho');
  b.chave.ligada = true;
  b.reiniciar();
  await b.enviar('1');                          // começa do zero na máquina nova
  await b.enviar('2');
  await b.enviar('Outro problema no SoftExpert ao aprovar documento.');
  const resumo = await b.enviar('não');
  assert.match(resumo, /SoftExpert/);
  assert.equal(b.registros().filter(r => r.estado === 'rascunho').length, 1, 'só um rascunho aberto');
  assert.match(await b.enviar('1'), /JA-\d{8}/);
});

test('resumo vencido (mais de 15 min): "1" gera resumo novo em vez de confirmar às cegas', async t => {
  const a = await ambiente(t, 'cv-venc');
  await ateConfirmacao(a);
  getDB().prepare("UPDATE jaade_solicitacoes SET atualizado=atualizado-16*60000 WHERE estado='rascunho'").run();
  assert.match(await a.enviar('1'), /precisou ser atualizado[\s\S]*Confira os dados/);
  assert.equal(a.ultimo().estado, 'rascunho');
  assert.match(await a.enviar('1'), /JA-\d{8}/);
});

test('estado expirado (15 min parado) recomeça com aviso', async t => {
  const a = await ambiente(t, 'cv-exp');
  await ateAnexo(a);
  getDB().prepare("UPDATE jaade_conversa_estado SET expira=? WHERE conversa='cv-exp'").run(Date.now() - 1);
  assert.match(await a.enviar('1'), /parado por mais de 15 minutos[\s\S]*sistema/);
});

test('dados do estado ficam cifrados no banco', async t => {
  const a = await ambiente(t, 'cv-cifra');
  await ateAnexo(a);
  const bruto = getDB().prepare("SELECT dados FROM jaade_conversa_estado WHERE conversa='cv-cifra'").get().dados;
  assert.doesNotMatch(bruto, /IREPORT/);
});

// ── E1/E2: fila (chave ligada) ──
test('E1/E2: com a chave ligada, reserva de 3 min e aviso fixo ao cliente na falha definitiva; desligada, sem aviso', async t => {
  const fila = require('../backend/services/jaade-talk-fila');
  const db = getDB();
  const segredo = 'whsec_' + 'a'.repeat(43);
  parametros.valores.mock?.restore?.();
  t.mock.method(parametros, 'valores', () => ({ 'iatalk.jaade.ativo': true, 'iatalk.jaade.segredo': segredo, 'iatalk.jaade.aplicacao': 'app_F', 'iatalk.envio.canal': 'cn_canF' }));
  const { encryptSecret } = require('../backend/services/crypto-envelope');
  db.prepare("INSERT OR IGNORE INTO jaade_talk_responsaveis (empresa,aplicacao,canal,conversa,dono,versao) VALUES (1,'app_F','cn_canF','cvF','jaade',1)").run();
  const envelope = encryptSecret(JSON.stringify({ id: 'evF', tipo: 'mensagem.recebida', em: new Date().toISOString(),
    dados: { contato: { id: 'ct', telefone: '5565999990000' }, mensagem: { tipo: 'texto', texto: 'oi' } } }));
  const inserir = ev => db.prepare(`INSERT INTO jaade_talk_eventos (empresa,aplicacao,canal,conversa,evento,tipo,versao,recebido,hash,envelope,estado,tentativas)
    VALUES (1,'app_F','cn_canF','cvF',?,'mensagem.recebida',1,?,'h',?,'pendente',4)`).run(ev, Date.now(), envelope);
  inserir('evF1');
  const avisos = [];
  const quebra = async () => { throw new Error('falhou'); };
  const antes = Date.now();
  assert.equal(await fila.processarProximo(1, quebra, { reservaMs: 180000, aoFalhar: async c => avisos.push(c) }), false);
  assert.equal(avisos.length, 1);
  assert.equal(avisos[0].evento, 'evF1');
  assert.equal(db.prepare("SELECT estado FROM jaade_talk_eventos WHERE evento='evF1'").get().estado, 'falha');
  // Reserva: confere o prazo gravado durante o processamento.
  inserir('evF2');
  let prazo;
  await fila.processarProximo(1, async () => { prazo = db.prepare("SELECT prazo FROM jaade_talk_eventos WHERE evento='evF2'").get().prazo; return true; }, { reservaMs: 180000 });
  assert.ok(prazo >= antes + 170000, 'reserva de 3 min');
  inserir('evF3');
  await fila.processarProximo(1, async () => { prazo = db.prepare("SELECT prazo FROM jaade_talk_eventos WHERE evento='evF3'").get().prazo; return true; });
  assert.ok(prazo <= Date.now() + 61000, 'sem opções: reserva de 60 s como hoje');
  inserir('evF4');
  avisos.length = 0;
  assert.equal(await fila.processarProximo(1, quebra), false);
  assert.equal(avisos.length, 0, 'sem opções (chave desligada): nenhum aviso');
});

test('e-mail ou código de identificação no início nunca viram relato', async t => {
  const a = await ambiente(t, 'cv-ident');
  for (const x of ['pessoa@cliente.com.br', 'pessoa@cliente.com.br | Cliente Teste', '123456']) {
    await a.enviar(x);
    assert.equal(a.estado().etapa, 'SISTEMA', x);
    assert.equal(a.estado().dados.relato, undefined, x);
  }
});

test('bateria real 23/12: "é no protheus" responde só o sistema e a Jaade pede o relato; sistema + relato numa frase segue como relato', async t => {
  const a = await ambiente(t, 'cv-so-sistema', { ligada: true });
  assert.match(await a.enviar('1'), /Em qual \*sistema\*/);
  assert.match(await a.enviar('é no protheus'), /me cont(?:e|ar) com suas palavras/i);
  assert.match(await a.enviar(RELATO), /gostaria de enviar um arquivo/);
  const resumo = await a.enviar('não');
  assert.match(resumo, /Relato:\* O relatório de vendas do IREPORT/);
  assert.doesNotMatch(resumo, /Relato:\* é no protheus/);
  const b = await ambiente(t, 'cv-sistema-e-relato', { ligada: true });
  assert.match(await b.enviar('1'), /Em qual \*sistema\*/);
  assert.match(await b.enviar('no protheus o relatório de vendas do IREPORT aborta quando clico em imprimir'), /gostaria de enviar um arquivo/);
});

test('teste real 24/12: "Corrigir" antes do relato não abre o menu nem repete com "voltar"; com relato o rodapé diz para onde volta', async t => {
  const a = await ambiente(t, 'cv-corrigir-24');
  await a.enviar('1');
  assert.match(await a.enviar('1'), /me conte com suas palavras/, 'sistema escolhido');
  // Sem relato ainda: não há resumo para corrigir; "voltar" troca o sistema.
  const semRelato = await a.enviar('Corrigir');
  assert.match(semRelato, /Ainda não há resumo para corrigir/);
  assert.doesNotMatch(semRelato, /O que você quer corrigir\?/);
  assert.match(semRelato, /me conte com suas palavras/);
  assert.match(await a.enviar('voltar'), /Em qual \*sistema\*/);
  assert.match(await a.enviar('corrigir'), /Ainda não há resumo para corrigir/, 'sem repetição Corrigir → Voltar → Sistema');
  await a.enviar('1');
  await a.enviar(RELATO);
  // Na pergunta do anexo (ainda sem resumo): o menu abre e o rodapé promete o que o "voltar" faz.
  const menu = await a.enviar('corrigir');
  assert.match(menu, /O que você quer corrigir\?/);
  assert.match(menu, /Para continuar de onde parou, digite \*voltar\*/);
  assert.doesNotMatch(menu, /ver o resumo/);
  assert.match(await a.enviar('voltar'), /gostaria de enviar um arquivo/);
  // Do resumo: o rodapé de sempre ("ver o resumo de novo") e o "voltar" mostra o resumo.
  assert.match(await a.enviar('1'), /Confira os dados/);
  const doResumo = await a.enviar('3');
  assert.match(doResumo, /Para ver o resumo de novo, digite \*voltar\*/);
  assert.match(await a.enviar('voltar'), /Confira os dados/);
});

test('conversa livre (IA) no fluxo do cliente: tudo de uma vez, correção no resumo e confirmação só com sim claro', async t => {
  const a = await ambiente(t, 'cv-livre');
  t.mock.method(parametros, 'valores', () => ({ 'iatalk.jaade.maquina_v2': true, 'iatalk.jaade.entendimento_ia': true }));
  const ia = require('../backend/services/jaade-entendimento-ia');
  const fila = [];
  ia._definir({ modelo: async () => JSON.stringify({ certeza: 'alta', comentario: '', ...fila.shift() }) });
  t.after(() => ia._definir());
  const dizer = (texto, u) => { fila.push(u); return a.enviar(texto); };
  assert.match(await dizer('quero abrir um chamado, no Protheus o pedido trava', { acao: 'abrir', sistema: 'Protheus', relato: 'o pedido trava' }), /gostaria de enviar um arquivo/);
  assert.match(await dizer('tô sem print', { acao: 'responder', anexo: 'sem' }), /o pedido trava[\s\S]*Posso abrir o chamado\?/);
  assert.match(await dizer('esqueci, só na filial 02', { acao: 'responder', relato: 'só na filial 02', modo_relato: 'acrescentar' }), /o pedido trava\nsó na filial 02/);
  assert.match(await dizer('o sistema é o SoftExpert', { acao: 'responder', sistema: 'SoftExpert' }), /Sistema:\* SoftExpert/);
  assert.match(await dizer('peraí', { acao: 'confirmar', certeza: 'baixa' }), /Confira os dados/);
  assert.equal(a.ultimo().estado, 'rascunho');
  assert.match(await dizer('manda ver', { acao: 'confirmar' }), /JA-\d+/);
  assert.equal(a.ultimo().estado, 'confirmada');
});

test('conversa livre no fluxo do cliente: dado que a rota não usa (nome, "para quem") nunca faz repetir a pergunta', async t => {
  const a = await ambiente(t, 'cv-livre-nome');
  t.mock.method(parametros, 'valores', () => ({ 'iatalk.jaade.maquina_v2': true, 'iatalk.jaade.entendimento_ia': true }));
  const ia = require('../backend/services/jaade-entendimento-ia');
  const fila = [];
  ia._definir({ modelo: async () => JSON.stringify({ certeza: 'alta', comentario: '', ...fila.shift() }) });
  t.after(() => ia._definir());
  const dizer = (texto, u) => { fila.push(u); return a.enviar(texto); };
  const p1 = await dizer('quero abrir um chamado', { acao: 'abrir' });
  assert.match(p1, /sistema/i);
  const p2 = await dizer('Protheus', { acao: 'responder', cliente: 'Protheus' });
  assert.notEqual(p2, p1);
  assert.match(p2, /o que está acontecendo|relato|conte/i);
  const p3 = await dizer('a Maria do fiscal não consegue emitir a nota', { acao: 'responder', usuario: 'Maria', destino: 'proprio' });
  assert.notEqual(p3, p2);
  assert.match(p3, /gostaria de enviar um arquivo/);
});

test('auditoria 29/12 (cliente): pedido repetido, "não" ao anexo, nome no resumo e "não entendi"', async t => {
  const a = await ambiente(t, 'cv-livre-aud');
  t.mock.method(parametros, 'valores', () => ({ 'iatalk.jaade.maquina_v2': true, 'iatalk.jaade.entendimento_ia': true }));
  const ia = require('../backend/services/jaade-entendimento-ia');
  const fila = [];
  ia._definir({ modelo: async () => JSON.stringify({ certeza: 'alta', comentario: '', ...fila.shift() }) });
  t.after(() => ia._definir());
  const dizer = (texto, u) => { fila.push(u); return a.enviar(texto); };
  await dizer('quero abrir um chamado', { acao: 'abrir' });
  await dizer('Protheus', { acao: 'responder', sistema: 'Protheus' });
  // Pedido repetido na pergunta do relato: aviso, e nada vira relato.
  assert.match(await dizer('quero abrir um chamado', { acao: 'abrir' }), /já está em andamento[\s\S]*(o que está acontecendo|relato|conte)/i);
  assert.match(await dizer('???', { acao: 'nao_entendi' }), /não entendi bem/);
  assert.match(await dizer('a nota não transmite para a Sefaz', { acao: 'responder', relato: 'a nota não transmite para a Sefaz' }), /gostaria de enviar um arquivo/);
  // "não" ao anexo lido como 'nao' sem o campo anexo: as regras de sempre seguem para o resumo.
  const resumo = await dizer('não', { acao: 'nao' });
  assert.match(resumo, /Confira os dados[\s\S]*a nota não transmite para a Sefaz/);
  assert.doesNotMatch(resumo, /quero abrir um chamado/);
  // No resumo, um nome solto (dado que a rota não usa) não confirma nem muda nada.
  assert.match(await dizer('a usuária é a Maria', { acao: 'responder', usuario: 'Maria' }), /Confira os dados/);
  assert.equal(a.ultimo().estado, 'rascunho');
  assert.match(await dizer('1', null), /JA-\d+/);
  assert.equal(a.ultimo().estado, 'confirmada');
});

test('auditoria 2 (cliente): relato em forma de pergunta é relato, mesmo lido como dúvida ou conversa', async t => {
  const a = await ambiente(t, 'cv-livre-aud2');
  t.mock.method(parametros, 'valores', () => ({ 'iatalk.jaade.maquina_v2': true, 'iatalk.jaade.entendimento_ia': true }));
  const ia = require('../backend/services/jaade-entendimento-ia');
  const fila = [];
  ia._definir({ modelo: async () => JSON.stringify({ certeza: 'alta', comentario: '', ...fila.shift() }) });
  t.after(() => ia._definir());
  const dizer = (texto, u) => { fila.push(u); return a.enviar(texto); };
  await dizer('quero abrir um chamado', { acao: 'abrir' });
  await dizer('Protheus', { acao: 'responder', sistema: 'Protheus' });
  const p = await dizer('Se aplicar associação seria mais viável que fazer por webservice?', { acao: 'duvida', comentario: 'Boa pergunta.' });
  assert.match(p, /gostaria de enviar um arquivo/);
  assert.match(await dizer('não', { acao: 'nao' }), /Confira os dados[\s\S]*webservice/);
});

for (const acao of ['responder', 'confirmar', 'sim', 'nao', 'conversa', 'nao_entendi', 'duvida']) {
  test(`varredura cliente (${acao}): relato sempre aceito, nunca repete a pergunta do relato`, async t => {
    const a = await ambiente(t, 'cv-varre-' + acao);
    t.mock.method(parametros, 'valores', () => ({ 'iatalk.jaade.maquina_v2': true, 'iatalk.jaade.entendimento_ia': true }));
    const ia = require('../backend/services/jaade-entendimento-ia');
    const fila = [];
    ia._definir({ modelo: async () => JSON.stringify({ certeza: 'alta', comentario: '', ...fila.shift() }) });
    t.after(() => ia._definir());
    const dizer = (texto, u) => { fila.push(u); return a.enviar(texto); };
    await dizer('quero abrir um chamado', { acao: 'abrir' });
    await dizer('Protheus', { acao: 'responder', sistema: 'Protheus' });
    assert.match(await dizer('Se aplicar associação seria mais viável que fazer por webservice?', { acao }), /gostaria de enviar um arquivo/);
    assert.notEqual(a.ultimo()?.estado, 'confirmada');
  });
}

for (const [texto, u] of [['não tenho print aqui', { acao: 'conversa' }], ['vou ficar devendo o arquivo', { acao: 'nao_entendi' }]]) {
  test(`auditoria 3 (cliente): pergunta do anexo respondida do jeito da pessoa nunca repete igual ("${texto}")`, async t => {
    const a = await ambiente(t, 'cv-aud3-' + u.acao);
    t.mock.method(parametros, 'valores', () => ({ 'iatalk.jaade.maquina_v2': true, 'iatalk.jaade.entendimento_ia': true }));
    const ia = require('../backend/services/jaade-entendimento-ia');
    const fila = [];
    ia._definir({ modelo: async () => JSON.stringify({ certeza: 'alta', comentario: '', ...fila.shift() }) });
    t.after(() => ia._definir());
    const dizer = (tx, x) => { fila.push(x); return a.enviar(tx); };
    await dizer('quero abrir um chamado', { acao: 'abrir' });
    await dizer('Protheus', { acao: 'responder', sistema: 'Protheus' });
    const p = await dizer('a nota não transmite para a Sefaz', { acao: 'responder', relato: 'a nota não transmite para a Sefaz' });
    const r = await dizer(texto, u);
    assert.notEqual(r, p);
    assert.notEqual(a.ultimo()?.estado, 'confirmada');
  });
}
