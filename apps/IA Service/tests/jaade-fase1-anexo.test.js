'use strict';
// Fase 1 da estabilização do chamado pelo WhatsApp (23/12/2026): o anexo vai até o SoftExpert.
// D-3: se o anexo falhar, o chamado abre sem ele e o cliente recebe o número; o anexo tem
// situação própria (pendente/enviado/falhou), novas tentativas com espera crescente (até 5),
// aviso à equipe e ao cliente na falha final; nunca "dispensado" quando havia arquivo; nunca
// segura a fila. D-5/D7: no máximo 1 anexo. D6: reenviar para a fila e motivo da revisão.
// Tudo simulado: nenhuma chamada ao IA Talk nem ao SoftExpert.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const dbs = require('../backend/database');
const fila = require('../backend/services/jaade-whatsapp-se');
const se = require('../backend/services/softexpert-abertura-service');
const solicitacoes = require('../backend/services/jaade-solicitacoes');
const contatos = require('../backend/services/jaade-talk-contatos');
const clientes = require('../backend/services/radar-clientes-service');
const envio = require('../backend/services/iatalk-envio-service');

let db, cfg, avisos, aberturas, origem, downloads, extras, equipe, baixar, anexar, conferirFalha;
const ler = (id = 1) => db.prepare('SELECT * FROM jaade_solicitacoes WHERE id=?').get(id);
const ciclo = () => fila.ciclo(1, 'f', () => true);
const identidade = { status: 'verificado', fonte: 'f', cliente: 'Teste', solicitante: { id: '3', iduser: 'mat3', cddepartment: '7', nome: 'Ana' } };
const ARQUIVO = { id: 'midia-1', nome: 'foto.JPG', mime: 'image/jpeg', tamanho: 1234 };
const BYTES = Buffer.from('conteudo da foto');

async function confirmar({ midia = ARQUIVO, conversa = 'cv', relato = 'Erro ao faturar a nota de saída' } = {}) {
  const ctx = { empresa: 1, aplicacao: 'a', canal: 'c', conversa, contato: 'ct', responsavel_versao: 1, evento: 'x-' + conversa, texto: 'Erro em produção' };
  const r = { rascunhoVersao: 1, dadosConhecidos: { sistema: 'TOTVS Protheus', ambiente: 'produção', relato }, respostaTexto: 'Resumo', proximoPasso: 'apresentar_previa_para_confirmacao' };
  await solicitacoes.registrar(ctx, identidade, r);
  if (midia) await solicitacoes.anexarMidia({ ...ctx, evento: 'm-' + conversa, midia }, identidade);
  await solicitacoes.registrar({ ...ctx, evento: 'y-' + conversa, texto: 'sim' }, identidade, { ...r, proximoPasso: 'confirmar_registro_local' });
  return db.prepare('SELECT id FROM jaade_solicitacoes WHERE conteudo IS NOT NULL ORDER BY id DESC').get().id;
}
function aberturaConcluida(chave, protocolo = '000123') {
  if (!db.prepare("SELECT 1 FROM fontes_historicas WHERE id='f'").get()) {
    const fonte = require('../backend/repositories/agente-local-repository').criarFonte(1, { connectionKey: 'se', nome: 'SE', sistemaOrigem: 'softexpert', adapter: 'softexpert-sqlserver', ativo: true });
    db.prepare("UPDATE fontes_historicas SET id='f' WHERE id=?").run(fonte.id);
  }
  const ev = JSON.stringify([{ etapa: 'conferencia', resultado: 'conferido', origem: { ...origem, protocolo, idprocess: protocolo, anexos: 1 } }]);
  db.prepare(`INSERT OR REPLACE INTO softexpert_aberturas (empresa_id,fonte_id,canal,chave,referencia,estado,protocolo,dados_json,eventos_json,criado_em,atualizado_em)
    VALUES (1,'f','IA-WHATSAPP',?,?,'concluida',?,'{"cduser":"3","oidservico":"servico","servicos":"Serviço"}',?,datetime('now'),datetime('now'))`).run(chave, 'REF-' + chave, protocolo, ev);
}
const vencerEspera = (id = 1) => db.prepare('UPDATE jaade_solicitacoes SET anexo_proxima_em=? WHERE id=?').run(Date.now() - 1, id);

beforeEach(t => {
  process.env.SVC_DATA_CRYPTO_KEY = require('node:crypto').randomBytes(32).toString('hex');
  db = dbs.inicializarDB(':memory:');
  db.prepare("INSERT INTO jaade_talk_responsaveis VALUES(1,'a','c','cv',1,'jaade')").run();
  db.prepare("INSERT INTO jaade_talk_responsaveis VALUES(1,'a','c','cv2',1,'jaade')").run();
  cfg = { ativo: true, modo: 'publicar', aberturaWhatsapp: true, aberturaModuloPadrao: { nome: 'Fiscal', familia: 'F' }, aberturaServicoPadrao: { oid: 'servico', nome: 'Serviço' }, aberturaServicoPadraoSe: { oid: 'servico', nome: 'Serviço SE' }, intervaloMinutos: 10,
    canalAviso: 'iatalk', destinatariosAvisoWhatsapp: [{ nome: 'Equipe', telefone: '5565900000001' }] };
  const stub = (mod, k, v) => t.mock.method(mod, k, () => v);
  stub(require('../backend/repositories/jade-pa-repository'), 'getConfig', cfg);
  stub(require('../backend/repositories/agente-local-repository'), 'getFonte', { ativo: true });
  stub(require('../../IAHUB/backend/parametros/store'), 'valores', { 'iatalk.jaade.atendimento': true });
  stub(contatos, 'identificar', identidade);
  stub(contatos, 'referencia', 'ref');
  stub(contatos, 'vigente', true);
  stub(clientes, 'buscar', [{ cduser: '3', iduser: 'mat3', cddepartment: '7', solicitante: 'Ana', email: 'teste@example.org', cliente: 'Teste', documento: '123', area: '52', telefone: '65999990000' }]);
  stub(clientes, 'catalogoProtheus', { modulos: [{ ...cfg.aberturaModuloPadrao, papel: 'F' }] });
  stub(clientes, 'servicoPorOid', { oid: 'servico', nome: 'Serviço', horas: 4, sla: '4h', nivel: '1' });
  stub(clientes, 'destinatariosWhatsappDoCliente', []);
  stub(se, 'habilitada', true);
  stub(se, 'coordenador', 'coord');
  origem = { existe: true, protocolo: '000123', idprocess: '000123', canal: 'IA-WHATSAPP', cduser: '3', idslapa: 'PA', aberto: true, anexos: 1 };
  conferirFalha = false;
  t.mock.method(se, 'conferir', async () => { if (conferirFalha) throw new Error('agente fora'); return { ...origem }; });
  avisos = []; aberturas = []; downloads = []; extras = []; equipe = [];
  // Abertura simulada: anexa (ou não) conforme o arquivo recebido, como o serviço real faz (D-3).
  t.mock.method(se, 'abrir', async x => {
    aberturas.push(x);
    aberturaConcluida(x.chave);
    origem.anexos = x.arquivo ? 1 : 0;
    const ev = x.arquivo ? { etapa: 'anexo', resultado: 'anexado', detalhe: '000123_FOTO.JPG' }
      : x.anexoPendente ? { etapa: 'anexo', resultado: 'pendente', detalhe: 'Arquivo do WhatsApp indisponível nesta tentativa: segue como anexo pendente.' }
        : { etapa: 'anexo', resultado: 'dispensado' };
    return { estado: 'concluida', protocolo: '000123', eventos: [ev] };
  });
  baixar = async id => ({ id, nome: ARQUIVO.nome, mime: ARQUIVO.mime, conteudo: BYTES });
  t.mock.method(envio, 'baixarMidia', async (e, id) => { downloads.push(id); return baixar(id); });
  anexar = async () => { origem.anexos = 1; return { ok: true, nome: '000123_FOTO.JPG' }; };
  t.mock.method(se, 'anexarExtra', async x => { extras.push(x); return anexar(x); });
  t.mock.method(envio, 'criarTransporteJaade', () => ({ enviarResposta: async x => { avisos.push(x); return { sucesso: true, status: 202 }; } }));
  t.mock.method(envio, 'enviarParaPessoas', async (_e, pessoas, texto, op) => { equipe.push({ pessoas, texto, op }); return { destinatarios: [{ mensagemId: 'm' + equipe.length }] }; });
});
afterEach(() => dbs.fecharDB());

test('migração v122: colunas novas existem e começam vazias', async () => {
  const cols = db.prepare('PRAGMA table_info(jaade_solicitacoes)').all().map(c => c.name);
  for (const c of ['erro', 'anexo_status', 'anexo_erro', 'anexo_tentativas', 'anexo_proxima_em', 'contato_ref', 'solicitante_ref']) assert.ok(cols.includes(c), c);
  const idx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='jaade_solicitacoes'").all().map(i => i.name);
  for (const i of ['jaade_anexo_pendente', 'jaade_consulta_contato', 'jaade_consulta_solicitante']) assert.ok(idx.includes(i), i);
  await confirmar({ midia: null });
  const r = ler();
  assert.equal(r.anexo_status, null);
  assert.equal(r.anexo_tentativas, 0);
});

test('anexo baixado do IA Talk vai na abertura e é conferido no chamado: situação "enviado"', async () => {
  await confirmar();
  await ciclo();
  assert.deepEqual(downloads, ['midia-1']);
  assert.equal(aberturas.length, 1);
  assert.ok(Buffer.isBuffer(aberturas[0].arquivo.conteudo));
  assert.equal(aberturas[0].arquivo.nome, 'foto.JPG');
  assert.equal(aberturas[0].anexoPendente, null);
  const r = ler();
  assert.equal(r.idprocess, '000123');
  assert.equal(r.anexo_status, 'enviado');
  assert.equal(r.anexo_erro, null);
  assert.equal(avisos.length, 1);
  assert.match(avisos[0].texto, /000123/);
  const item = solicitacoes.consultar(1, 'f', 1);
  assert.equal(item.anexoStatus, 'enviado');
  assert.equal(item.anexoNome, 'foto.JPG');
});

test('sem anexo: situação do anexo fica vazia (nada a enviar, nada pendente)', async () => {
  await confirmar({ midia: null });
  await ciclo();
  assert.equal(downloads.length, 0);
  assert.equal(aberturas[0].arquivo, null);
  assert.equal(aberturas[0].anexoPendente, null);
  assert.equal(ler().anexo_status, null);
  assert.equal(ler().idprocess, '000123');
});

test('D2: download falha (404/403) → chamado abre sem o arquivo, cliente recebe o número, anexo pendente com o motivo', async () => {
  for (const [status, msg] of [[404, 'Mídia não encontrada.'], [403, 'Escopo mensagens:ler ausente.']]) {
    dbs.fecharDB(); db = dbs.inicializarDB(':memory:');
    db.prepare("INSERT INTO jaade_talk_responsaveis VALUES(1,'a','c','cv',1,'jaade')").run();
    avisos.length = 0; aberturas.length = 0;
    baixar = async () => { throw Object.assign(new Error(msg), { status }); };
    await confirmar();
    await ciclo();
    assert.equal(aberturas.length, 1, 'abre mesmo sem o arquivo');
    assert.equal(aberturas[0].arquivo, null);
    assert.equal(aberturas[0].anexoPendente, 'foto.JPG', 'avisa o serviço que havia arquivo: nunca "dispensado"');
    const r = ler();
    assert.equal(r.idprocess, '000123');
    assert.equal(r.integracao, 'aberta');
    assert.equal(r.anexo_status, 'pendente');
    assert.match(r.anexo_erro, new RegExp('IA Talk.*' + msg.slice(0, 10)));
    assert.equal(r.anexo_tentativas, 1);
    assert.ok(r.anexo_proxima_em <= Date.now(), 'sem espera (23/12): já elegível na próxima execução');
    assert.equal(avisos.length, 1, 'o número chega ao cliente');
  }
});

test('sem espera (23/12): a próxima execução já tenta; confere a origem, baixa, anexa e confirma no chamado', async () => {
  baixar = async () => { throw Object.assign(new Error('IA Talk fora do ar'), { indisponivel: true }); };
  await confirmar();
  await ciclo();
  assert.equal(ler().anexo_status, 'pendente');
  assert.equal(fila.haAnexosPendentes(1, 'f'), true, 'sem espera: já elegível');
  baixar = async id => ({ id, nome: 'foto.JPG', mime: 'image/jpeg', conteudo: BYTES });
  assert.equal(fila.haAnexosPendentes(1, 'f'), true);
  const res = await fila.processarAnexosPendentes(1, 'f');
  assert.deepEqual(res, { processadas: 1, enviados: 1, falharam: 0 });
  assert.equal(extras.length, 1);
  assert.equal(extras[0].protocolo, '000123');
  assert.ok(extras[0].arquivo.conteudo.equals(BYTES));
  const r = ler();
  assert.equal(r.anexo_status, 'enviado');
  assert.equal(r.anexo_erro, null);
  assert.equal(r.anexo_tentativas, 2);
});

test('anexo que já entrou no chamado (resposta perdida) vira "enviado" sem reenviar', async () => {
  baixar = async () => { throw new Error('timeout'); };
  await confirmar();
  await ciclo();
  origem.anexos = 1;               // o arquivo apareceu na origem
  vencerEspera();
  await fila.processarAnexosPendentes(1, 'f');
  assert.equal(extras.length, 0, 'não duplica o anexo');
  assert.equal(ler().anexo_status, 'enviado');
});

test('SOAP confirma, mas o anexo não aparece no chamado: continua pendente (não marca enviado só pela resposta)', async () => {
  baixar = async () => { throw new Error('timeout'); };
  await confirmar();
  await ciclo();
  baixar = async id => ({ id, nome: 'foto.JPG', mime: 'image/jpeg', conteudo: BYTES });
  anexar = async () => ({ ok: true, nome: '000123_FOTO.JPG' });   // origem continua com 0 anexos
  vencerEspera();
  await fila.processarAnexosPendentes(1, 'f');
  const r = ler();
  assert.equal(r.anexo_status, 'pendente');
  assert.match(r.anexo_erro, /ainda não aparece/);
});

test('nunca desiste (23/12): segue pendente a cada execução; na 5ª tentativa avisa cliente e equipe uma vez só', async () => {
  baixar = async () => { throw new Error('IA Talk fora do ar'); };
  await confirmar();
  await ciclo();
  avisos.length = 0; equipe.length = 0;
  for (let i = 2; i <= 7; i++) {
    await fila.processarAnexosPendentes(1, 'f');
    const r = ler();
    assert.equal(r.anexo_tentativas, i, 'tenta de novo em toda execução, sem espera');
    assert.equal(r.anexo_status, 'pendente', 'nunca vira "falhou"');
    assert.ok(r.anexo_proxima_em <= Date.now());
  }
  const r = ler();
  assert.match(r.anexo_erro, /IA Talk fora do ar/);
  assert.match(r.anexo_erro, /cliente e equipe avisados/);
  assert.equal(avisos.length, 1, 'cliente avisado uma vez só');
  assert.match(avisos[0].texto, /chamado 000123 foi aberto, mas não consegui incluir o arquivo/);
  assert.equal(avisos[0].idempotencyKey, 'anexo-falhou-f-1');
  const eq = equipe.filter(x => /anexo enviado pelo WhatsApp não entrou/.test(x.texto));
  assert.equal(eq.length, 1, 'equipe avisada uma vez só');
  assert.match(eq[0].texto, /000123/);
  assert.equal(fila.haAnexosPendentes(1, 'f'), true, 'continua na fila');
});

test('recusa definitiva (tipo/tamanho): avisa uma vez e continua sendo tentada (23/12)', async () => {
  baixar = async () => { throw new Error('timeout'); };
  await confirmar();
  await ciclo();
  avisos.length = 0; equipe.length = 0;
  baixar = async id => ({ id, nome: 'programa.exe', mime: 'application/x-msdownload', conteudo: BYTES });
  anexar = async () => ({ ok: false, definitivo: true, motivo: 'Tipo de arquivo não aceito pelo SoftExpert (programa.exe).' });
  const res = await fila.processarAnexosPendentes(1, 'f');
  assert.equal(res.falharam, 1);
  assert.equal(ler().anexo_status, 'pendente');
  assert.equal(ler().anexo_tentativas, 2);
  assert.match(ler().anexo_erro, /Tipo de arquivo não aceito/);
  assert.equal(avisos.length, 1);
  await fila.processarAnexosPendentes(1, 'f');
  assert.equal(ler().anexo_tentativas, 3, 'tentada de novo na execução seguinte');
  assert.equal(avisos.length, 1, 'sem novo aviso');
});

test('mídia 404 no IA Talk: continua pendente e é tentada de novo (23/12)', async () => {
  baixar = async () => { throw new Error('timeout'); };
  await confirmar();
  await ciclo();
  baixar = async () => { throw Object.assign(new Error('Mídia não encontrada.'), { status: 404 }); };
  await fila.processarAnexosPendentes(1, 'f');
  assert.equal(ler().anexo_status, 'pendente');
  await fila.processarAnexosPendentes(1, 'f');
  assert.equal(ler().anexo_tentativas, 3);
});

test('origem fora na conferência: conta a tentativa e segue pendente', async () => {
  baixar = async () => { throw new Error('timeout'); };
  await confirmar();
  await ciclo();
  conferirFalha = true;
  vencerEspera();
  await fila.processarAnexosPendentes(1, 'f');
  assert.equal(ler().anexo_status, 'pendente');
  assert.match(ler().anexo_erro, /conferir o chamado/);
  assert.equal(extras.length, 0);
});

test('"Reenviar anexo" manual: vale para "falhou" antigo, não espera e não avisa o cliente de novo', async () => {
  baixar = async () => { throw new Error('timeout'); };
  await confirmar();
  await ciclo();
  db.prepare("UPDATE jaade_solicitacoes SET anexo_status='falhou',anexo_tentativas=5,anexo_proxima_em=NULL").run();
  avisos.length = 0; equipe.length = 0;
  // Falha de novo: volta a pendente (job tenta sempre), sem novo aviso.
  let r = await fila.reenviarAnexo(1, 'f', 1, { manual: true });
  assert.equal(r.status, 'pendente');
  assert.equal(avisos.length, 0);
  assert.equal(equipe.length, 0);
  assert.match(ler().anexo_erro, /cliente e equipe avisados/);
  // Arquivo disponível: entra.
  baixar = async id => ({ id, nome: 'foto.JPG', mime: 'image/jpeg', conteudo: BYTES });
  r = await fila.reenviarAnexo(1, 'f', 1, { manual: true });
  assert.equal(r.status, 'enviado');
  assert.equal(ler().anexo_status, 'enviado');
  // Já enviado: o botão recusa.
  await assert.rejects(fila.reenviarAnexo(1, 'f', 1, { manual: true }), /já foi enviado/);
});

test('registro antigo "falhou" volta sozinho pelo job, sem novo aviso ao cliente nem à equipe (23/12)', async () => {
  baixar = async () => { throw new Error('timeout'); };
  await confirmar();
  await ciclo();
  db.prepare("UPDATE jaade_solicitacoes SET anexo_status='falhou',anexo_tentativas=5,anexo_proxima_em=NULL,anexo_erro='Falha antiga (aviso ao cliente: enviado; equipe: avisada)'").run();
  avisos.length = 0; equipe.length = 0;
  assert.equal(fila.haAnexosPendentes(1, 'f'), true, 'o job volta a pegar o "falhou"');
  await fila.processarAnexosPendentes(1, 'f');
  assert.equal(ler().anexo_status, 'pendente');
  assert.equal(ler().anexo_tentativas, 6);
  assert.equal(avisos.length, 0);
  assert.equal(equipe.length, 0);
  baixar = async id => ({ id, nome: 'foto.JPG', mime: 'image/jpeg', conteudo: BYTES });
  await fila.processarAnexosPendentes(1, 'f');
  assert.equal(ler().anexo_status, 'enviado');
});

test('erro antes da posse do anexo anda a vez (23/12)', async () => {
  baixar = async () => { throw new Error('timeout'); };
  await confirmar();
  await ciclo();
  db.prepare("UPDATE jaade_solicitacoes SET anexo_proxima_em=1").run();
  db.prepare("UPDATE jaade_solicitacoes SET conteudo='corrompido'").run();
  await fila.processarAnexosPendentes(1, 'f');
  assert.ok(Number(ler().anexo_proxima_em) > 1, 'não fica sempre entre os primeiros');
});

test('botão e job ao mesmo tempo: um único envio do anexo; posse vencida (processo caiu) é retomada', async () => {
  baixar = async () => { throw new Error('timeout'); };
  await confirmar();
  await ciclo();
  let soltar; const barreira = new Promise(r => { soltar = r; });
  baixar = async id => { await barreira; return { id, nome: 'foto.JPG', mime: 'image/jpeg', conteudo: BYTES }; };
  vencerEspera();
  const ambos = Promise.allSettled([fila.processarAnexosPendentes(1, 'f'), fila.reenviarAnexo(1, 'f', 1, { manual: true })]);
  await new Promise(r => setTimeout(r, 20));
  soltar();
  const [rJob, rBotao] = await ambos;
  assert.equal(extras.length, 1);
  assert.equal(ler().anexo_status, 'enviado');
  assert.equal(rJob.status, 'fulfilled');
  assert.equal(rBotao.status, 'rejected', 'o botão avisa que já está em envio');
  // Posse vencida: o job retoma.
  db.prepare("UPDATE jaade_solicitacoes SET anexo_status='enviando',anexo_proxima_em=?").run(Date.now() - 1);
  origem.anexos = 0;
  await fila.processarAnexosPendentes(1, 'f');
  assert.equal(extras.length, 2);
  assert.equal(ler().anexo_status, 'enviado');
});

test('anexo com problema nunca segura a fila: outra solicitação abre no mesmo ciclo', async () => {
  baixar = async () => { throw new Error('timeout'); };
  await confirmar();
  await ciclo();
  vencerEspera();
  t_anexarQuebra();
  const id2 = await confirmar({ midia: null, conversa: 'cv2' });
  const res = await ciclo();
  assert.equal(res.falhas, 0);
  assert.equal(ler(id2).integracao, 'aberta');
  // E o job de anexos isola a exceção.
  const ax = await fila.processarAnexosPendentes(1, 'f');
  assert.equal(ax.processadas, 1);
  assert.equal(ler(1).anexo_status, 'pendente');
});
function t_anexarQuebra() { baixar = async id => ({ id, nome: 'foto.JPG', mime: 'image/jpeg', conteudo: BYTES }); anexar = async () => { throw new Error('ECONNRESET'); }; }

test('D6: motivo da revisão gravado e "Reenviar para a fila" limpa o motivo e devolve à fila', async t => {
  // A divergência registrada tira a abertura de "concluida": a nova tentativa passa pela retomada.
  t.mock.method(se, 'retomar', async () => ({ estado: 'concluida', protocolo: '000123', eventos: [] }));
  await confirmar({ midia: null });
  origem.idprocess = 'outro';      // conferência reprova → revisar
  await ciclo();
  let r = ler();
  assert.equal(r.integracao, 'revisar');
  assert.match(r.erro, /IDPROCESS/);
  assert.equal(solicitacoes.consultar(1, 'f', 1).erro, r.erro);
  const res = solicitacoes.reenviarParaFila(1, 'f', [1]);
  assert.deepEqual(res, { reenfileiradas: 1 });
  r = ler();
  assert.equal(r.integracao, 'fila');
  assert.equal(r.erro, null);
  origem.idprocess = '000123';
  await ciclo();
  assert.equal(ler().integracao, 'aberta');
  assert.equal(ler().erro, null);
});

test('D7: com mais de um anexo registrado só o último segue (1 anexo por chamado)', async () => {
  const ctx = { empresa: 1, aplicacao: 'a', canal: 'c', conversa: 'cv', contato: 'ct', responsavel_versao: 1, evento: 'x', texto: 'Erro' };
  const r = { rascunhoVersao: 1, dadosConhecidos: { sistema: 'TOTVS Protheus', ambiente: 'produção', relato: 'Erro ao faturar a nota' }, respostaTexto: 'Resumo', proximoPasso: 'apresentar_previa_para_confirmacao' };
  await solicitacoes.registrar(ctx, identidade, r);
  await solicitacoes.anexarMidia({ ...ctx, evento: 'm1', midia: { id: 'midia-a', nome: 'a.png', mime: 'image/png' } }, identidade);
  await solicitacoes.anexarMidia({ ...ctx, evento: 'm2', midia: { id: 'midia-b', nome: 'b.pdf', mime: 'application/pdf' } }, identidade);
  await solicitacoes.registrar({ ...ctx, evento: 'y', texto: 'sim' }, identidade, { ...r, proximoPasso: 'confirmar_registro_local' });
  await ciclo();
  assert.deepEqual(downloads, ['midia-b']);
  const p = await fila.previa(1, 'f', 1).catch(() => null);
  assert.equal(p, null, 'depois de aberta, a prévia não é mais pedida');
});

test('reconciliação liga o número fora do executar: anexo da solicitação fica pendente para conferência', async () => {
  await confirmar();
  db.prepare("UPDATE jaade_solicitacoes SET integracao='revisar'").run();
  aberturaConcluida('JA-00000001');
  assert.equal(fila.sincronizarConcluidas(1, 'f'), 1);
  const r = ler();
  assert.equal(r.idprocess, '000123');
  assert.equal(r.anexo_status, 'pendente');
  // A conferência acha o anexo no chamado e marca enviado sem reenviar.
  origem.anexos = 1;
  await fila.processarAnexosPendentes(1, 'f');
  assert.equal(ler().anexo_status, 'enviado');
  assert.equal(extras.length, 0);
});

// ── D5: download da mídia no IA Talk (sem rede: fetch simulado) ──
test('D5: baixarMidia usa prazo próprio de 180 s e, se os dois tokens falham, mostra o motivo de cada um', async t => {
  t.mock.restoreAll();
  const parametros = require('../../IAHUB/backend/parametros/store');
  const talk = require('../backend/services/iatalk-envio-service');
  t.mock.method(parametros, 'valores', () => ({ 'iatalk.envio.token': 'tk-envio', 'iatalk.jaade.token': 'tk-jaade' }));
  const prazos = [];
  const timeoutOrig = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', ms => { prazos.push(ms); return timeoutOrig.call(AbortSignal, ms); });
  const respostas = { 'tk-envio': { ok: false, status: 403, corpo: { erro: { mensagem: 'Escopo mensagens:ler ausente.' } } },
    'tk-jaade': { ok: false, status: 404, corpo: { erro: { mensagem: 'Mídia não encontrada.' } } } };
  t.mock.method(global, 'fetch', async (url, op) => {
    const tk = op.headers.Authorization.replace('Bearer ', '');
    const r = respostas[tk];
    return { ok: r.ok, status: r.status, json: async () => r.corpo };
  });
  await assert.rejects(talk.baixarMidia(1, 'mid-1'), err => {
    assert.match(err.message, /token envio: Escopo mensagens:ler ausente/);
    assert.match(err.message, /token jaade: Mídia não encontrada/);
    assert.equal(err.status, 404);
    return true;
  });
  assert.deepEqual(prazos, [180000, 180000]);
  // Um dos tokens funciona: devolve o arquivo.
  respostas['tk-jaade'] = { ok: true, status: 200, corpo: { id: 'mid-1', nome: 'foto.JPG', mime: 'image/jpeg', dados_base64: BYTES.toString('base64') } };
  const ok = await talk.baixarMidia(1, 'mid-1');
  assert.ok(ok.conteudo.equals(BYTES));
  assert.equal(ok.nome, 'foto.JPG');
  // Só um token cadastrado: o erro é o dele, sem prefixo.
  parametros.valores.mock.mockImplementation(() => ({ 'iatalk.envio.token': 'tk-envio' }));
  await assert.rejects(talk.baixarMidia(1, 'mid-1'), /^Error: Escopo mensagens:ler ausente/);
});

test('Conferir IA Talk: leitura de arquivos — 404 = permitido, 403 = falta o escopo mensagens:ler (com aviso)', async t => {
  t.mock.restoreAll();
  const parametros = require('../../IAHUB/backend/parametros/store');
  const talk = require('../backend/services/iatalk-envio-service');
  t.mock.method(parametros, 'valores', () => ({ 'iatalk.envio.token': 'tk-envio', 'iatalk.jaade.token': 'tk-jaade' }));
  const status = { 'tk-envio': 403, 'tk-jaade': 403 };
  const urls = [];
  t.mock.method(global, 'fetch', async (url, op) => {
    urls.push(url);
    return { ok: false, status: status[op.headers.Authorization.replace('Bearer ', '')], json: async () => ({ erro: { mensagem: 'x' } }) };
  });
  let r = await talk.conferirLeituraMidia(1);
  assert.equal(r.ok, false);
  assert.deepEqual(r.itens.map(i => i.situacao), ['sem_escopo', 'sem_escopo']);
  assert.match(r.aviso, /mensagens:ler/);
  assert.ok(urls.every(u => /\/midias\/conferencia-iaservice$/.test(u)), 'nunca baixa arquivo de verdade');
  status['tk-jaade'] = 404;
  r = await talk.conferirLeituraMidia(1);
  assert.equal(r.ok, true);
  assert.equal(r.aviso, null);
  assert.deepEqual(r.itens.map(i => i.situacao), ['sem_escopo', 'ok']);
});
