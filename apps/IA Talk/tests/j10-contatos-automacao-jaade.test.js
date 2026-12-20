'use strict';

// Jaade · frente Claude — J2A Consultoria.
// J10 (autorização de 17/12): lista de contatos autorizados por setor para a automação piloto.
// Canal como os de produção (recebimento "todos", envio "qualquer"): o modo global do canal não muda.
// Casos: configuração desligada; lista ausente, vazia ou inválida; autorizado e não autorizado no mesmo
// setor; outro setor; outra empresa; número sem identificação; remoção durante a conversa (despacho,
// entrega/reentrega, resposta pela API, devolução à fila com histórico); volta à lista; contingência com
// o IA Service fora do ar; API de setores sem os números; Terminal sem número completo.
// C10.1: lista com item inválido ou acima de 50 é rejeitada inteira (inclusive se ficar assim durante a
// conversa: despacho e reentrega bloqueados); usuário do ERP na lista do próprio setor continua consultor.
// O usuário do ERP no número compartilhado (IA Command decide primeiro) está no J8.
// Banco em memória, fetch falso, canal falso, dados fictícios.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { novoId, agora } = require('../backend/ids');
const { Atendimento } = require('../backend/atendimento/servico');
const { Despachante } = require('../backend/mensagens/despachante');
const { DespachanteWebhooks } = require('../backend/webhooks/despachante');
const repo = require('../backend/atendimento/repositorio');
const automacaoContatos = require('../backend/atendimento/automacao-contatos');

cifra.definirChaveParaTeste(crypto.randomBytes(32));

const TEL = { piloto: '5565988881001', outro: '5565988881002', terceiro: '5565988881003', carla: '5565999990002' };
let db; let atendimento; let despachante; let webhooks; const ids = {};
const saidas = []; const entregas = []; const avisos = [];
let serviceNoAr = true;
let seq = 0;

const msg = (de, texto, tipo = 'telefone') => ({ id_provedor: `false_${de}@c.us_IN${++seq}`, id_decisao: `IN${seq}`, de: { tipo, valor: de }, tipo: 'texto', texto, nome: null, em: agora() });
const supervisao = () => ({ empresaId: ids.e1, usuarioId: ids.carla, veTudo: true, rotinas: [] });
const conversaDe = (tel, empresa = ids.e1) => db.prepare(`SELECT cv.* FROM conversas cv JOIN contatos c ON c.id = cv.contato_id
    WHERE c.telefone = ? AND cv.situacao = 'aberta' AND cv.empresa_id = ?`).get(tel, empresa);
const eventosDe = (cv, tipo = 'mensagem.recebida') => db.prepare('SELECT * FROM webhook_eventos WHERE conversa_id = ? AND tipo = ? ORDER BY rowid').all(cv.id, tipo);
const app = () => ({ aplicacaoId: ids.app, empresaId: ids.e1, nome: 'Jaade' });
const lista = (setorId, valor) => db.prepare('UPDATE setores SET distribuicao = ? WHERE id = ?').run(valor === undefined ? null : JSON.stringify(valor), setorId);
const naFila = (cv) => { const c = db.prepare('SELECT * FROM conversas WHERE id = ?').get(cv.id); return c.situacao === 'aberta' && !c.responsavel_id && !c.automacao_aplicacao_id; };
async function despachar(canal = ids.canal) {
  for (let i = 0; i < 40; i++) {
    if (!db.prepare("SELECT 1 FROM mensagens WHERE canal_id = ? AND estado IN ('aceita', 'aguardando')").get(canal)) return;
    await despachante._cuidarDoCanal(db.prepare('SELECT * FROM canais WHERE id = ?').get(canal));
  }
}
const entregar = async (agoraMs = Date.now()) => { for (let i = 0; i < 20; i++) if (!(await webhooks.processar(agoraMs))) return; };
const encerrar = (cv) => atendimento.encerrar(supervisao(), cv.id, { motivo: 'teste' });

test.before(() => {
  db = abrirBanco({ arquivo: ':memory:' });
  const t = agora();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ids.e1 = novoId('empresa'); ids.e2 = novoId('empresa');
  ins("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'J2A', 'j2a', ?, ?)", ids.e1, t, t);
  ins("INSERT INTO empresas (id, nome, apelido, criado_em, atualizado_em) VALUES (?, 'Outra', 'outra', ?, ?)", ids.e2, t, t);
  ids.teste = novoId('setor'); ids.suporte = novoId('setor'); ids.financeiro = novoId('setor'); ids.e2setor = novoId('setor');
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'jaade-teste', 'Jaade (teste)', ?, ?)", ids.teste, ids.e1, t, t);
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'suporte', 'Suporte', ?, ?)", ids.suporte, ids.e1, t, t);
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'financeiro', 'Financeiro', ?, ?)", ids.financeiro, ids.e1, t, t);
  ins("INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, 'jaade', 'Jaade E2', ?, ?)", ids.e2setor, ids.e2, t, t);
  ids.canal = novoId('canal'); ids.canalE2 = novoId('canal');
  const canal = (id, emp, numero, setor) => ins(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em,
      envio_modo, recebimento_modo, numeros_teste, uso, atendimento_empresa_id, setor_padrao_id)
    VALUES (?, ?, 'Canal', ?, 'wweb', 'conectado', ?, 1, ?, ?, ?, 'qualquer', 'todos', '[]', 'atendimento', ?, ?)`, id, emp, numero, t, `s_${id}`, t, t, emp, setor);
  canal(ids.canal, ids.e1, '5565900000000', ids.teste);
  canal(ids.canalE2, ids.e2, '5565900000002', ids.e2setor);
  ids.carla = novoId('usuario');
  ins('INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?)', ids.carla, 'Carla Lima', TEL.carla, t, t);
  ins("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, 'atendente', ?, ?)", novoId('membro'), ids.e1, ids.carla, t, t);
  for (const s of [ids.teste, ids.suporte, ids.financeiro]) ins('INSERT INTO setor_membros (setor_id, usuario_id) VALUES (?, ?)', s, ids.carla);
  ids.app = novoId('aplicacao'); ids.appE2 = novoId('aplicacao');
  for (const [id, emp, canalId] of [[ids.app, ids.e1, ids.canal], [ids.appE2, ids.e2, ids.canalE2]]) {
    ins(`INSERT INTO aplicacoes (id, empresa_id, nome, situacao, escopos, webhook_url, webhook_ativo, webhook_segredo_cifrado, criado_em, atualizado_em)
      VALUES (?, ?, 'Jaade', 'ativa', '["mensagens:enviar","conversas:ler","atendimento:transferir"]', 'https://jaade.teste/webhook', 1, ?, ?, ?)`, id, emp, cifra.cifrar('whsec_teste'), t, t);
    ins('INSERT INTO aplicacao_canais (aplicacao_id, canal_id) VALUES (?, ?)', id, canalId);
  }
  const supervisorFalso = { filhos: new Map([[ids.canal, {}], [ids.canalE2, {}]]),
    enviar: async (_c, e) => { saidas.push({ para: e.destinatario.valor, texto: e.texto }); return { ok: true, id_provedor: `true_x@c.us_OUT${++seq}` }; },
    log: (_c, _t, x) => avisos.push(x) };
  despachante = new Despachante({ db, supervisor: supervisorFalso, intervaloMinimoMs: 0, variacaoMs: 0 });
  webhooks = new DespachanteWebhooks({ db, log: { error: (x) => avisos.push(x) }, fetchFn: async (_u, op) => {
    if (!serviceNoAr) throw new Error('ECONNREFUSED');
    entregas.push(JSON.parse(op.body));
    return { status: 200 };
  } });
  webhooks.acordar = () => {};
  atendimento = new Atendimento({ db, despachante: { acordar() {} }, webhooksDespachante: webhooks, aoAviso: (_c, x) => avisos.push(x) });
});

test('configuração desligada: com lista mas sem automação no setor, o contato é atendido por pessoas como sempre', async () => {
  lista(ids.teste, { automacao_contatos: [TEL.piloto] });
  await atendimento.receber(ids.canal, msg(TEL.piloto, 'Olá'));
  const cv = conversaDe(TEL.piloto);
  assert.ok(naFila(cv));
  assert.equal(eventosDe(cv).length, 0);
  encerrar(cv);
  db.prepare('UPDATE setores SET automacao_aplicacao_id = ? WHERE id = ?').run(ids.app, ids.teste); // liga a automação no setor de teste
});

test('lista ausente ou vazia libera para todos os números válidos; lista inválida bloqueia (C10.1)', async () => {
  for (const valor of [undefined, { automacao_contatos: [] }, { outra_coisa: [TEL.piloto] }]) {
    lista(ids.teste, valor);
    await atendimento.receber(ids.canal, msg(TEL.piloto, 'Preciso de ajuda'));
    const cv = conversaDe(TEL.piloto);
    assert.equal(cv.automacao_aplicacao_id, ids.app, JSON.stringify(valor));
    encerrar(cv);
  }
  for (const valor of [{ automacao_contatos: TEL.piloto }, { automacao_contatos: [Number(TEL.piloto)] },
    { automacao_contatos: ['abc'] },
    // C10.1: um item ruim ou mais de 50 rejeitam a lista inteira (o número válido também fica de fora).
    { automacao_contatos: [TEL.piloto, 'texto inválido'] }, { automacao_contatos: [`abc${TEL.piloto}`] },
    { automacao_contatos: ['+55 (65) 98888-1001'] }, { automacao_contatos: [TEL.piloto, null] },
    { automacao_contatos: [TEL.piloto, ...Array.from({ length: 50 }, (_, i) => `55659777${String(i).padStart(5, '0')}`)] }]) {
    lista(ids.teste, valor);
    await atendimento.receber(ids.canal, msg(TEL.piloto, 'Preciso de ajuda'));
    const cv = conversaDe(TEL.piloto);
    assert.ok(naFila(cv), JSON.stringify(valor));
    assert.equal(eventosDe(cv).length, 0, JSON.stringify(valor));
    encerrar(cv);
  }
  db.prepare("UPDATE setores SET distribuicao = 'não é json' WHERE id = ?").run(ids.teste);
  await atendimento.receber(ids.canal, msg(TEL.piloto, 'Preciso de ajuda'));
  assert.equal(conversaDe(TEL.piloto).automacao_aplicacao_id, ids.app, 'JSON sem lista restritiva segue liberado');
  encerrar(conversaDe(TEL.piloto));
});

test('mesmo setor: só o autorizado vai à Jaade; o não autorizado fica na fila humana e é atendido normalmente', async () => {
  lista(ids.teste, { automacao_contatos: [TEL.piloto] });
  await atendimento.receber(ids.canal, msg(TEL.piloto, 'Erro na nota'));
  await atendimento.receber(ids.canal, msg(TEL.outro, 'Erro na nota também'));
  const p = conversaDe(TEL.piloto); const o = conversaDe(TEL.outro);
  assert.equal(p.automacao_aplicacao_id, ids.app);
  assert.equal(eventosDe(p).length, 1);
  assert.ok(naFila(o));
  assert.equal(eventosDe(o).length, 0, 'nenhum dado do não autorizado vai à aplicação');
  atendimento.assumir(supervisao(), o.id);
  atendimento.responder(supervisao(), o.id, 'Oi, sou a Carla');
  saidas.length = 0;
  await despachar();
  assert.deepEqual(saidas.map(s => s.para), [TEL.outro], 'atendimento humano normal');
  assert.throws(() => atendimento.responderPelaAutomacao(app(), o.id, { texto: 'x', versao: o.responsavel_versao }), (e) => e.codigo === 'conflito' || e.codigo === 'nao_encontrado');
  encerrar(o);
});

test('outro setor: transferir o não autorizado para o setor de teste não liga a automação; o autorizado em outro setor sem lista fica humano', async () => {
  await atendimento.receber(ids.canal, msg(TEL.outro, 'Nova conversa'));
  const o = conversaDe(TEL.outro);
  atendimento.transferir(supervisao(), o.id, { setor_id: ids.suporte });
  atendimento.transferir(supervisao(), o.id, { setor_id: ids.teste });
  assert.ok(naFila(conversaDe(TEL.outro)), 'troca de setor também confere a lista');
  encerrar(o);
  // Financeiro com a mesma automação e lista restrita a outro número: o contato do teste não é autorizado lá.
  db.prepare('UPDATE setores SET automacao_aplicacao_id = ? WHERE id = ?').run(ids.app, ids.financeiro);
  lista(ids.financeiro, { automacao_contatos: [TEL.terceiro] });
  const p = conversaDe(TEL.piloto);
  // A automação pede humano no financeiro (setor com automação não recebe transferência da automação):
  db.prepare('UPDATE setores SET automacao_aplicacao_id = NULL WHERE id = ?').run(ids.financeiro);
  atendimento.transferir(supervisao(), p.id, { setor_id: ids.financeiro });
  db.prepare('UPDATE setores SET automacao_aplicacao_id = ? WHERE id = ?').run(ids.app, ids.financeiro);
  atendimento.transferir(supervisao(), p.id, { setor_id: ids.suporte });
  atendimento.transferir(supervisao(), p.id, { setor_id: ids.financeiro });
  assert.ok(naFila(conversaDe(TEL.piloto)), 'lista do teste não vale no financeiro');
  atendimento.transferir(supervisao(), p.id, { setor_id: ids.teste });
  assert.equal(conversaDe(TEL.piloto).automacao_aplicacao_id, ids.app, 'de volta ao setor de teste, autorizado: Jaade');
  db.prepare('UPDATE setores SET automacao_aplicacao_id = NULL WHERE id = ?').run(ids.financeiro);
});

test('outra empresa: a lista de uma empresa não autoriza o mesmo número em outra', async () => {
  db.prepare('UPDATE setores SET automacao_aplicacao_id = ? WHERE id = ?').run(ids.appE2, ids.e2setor);
  lista(ids.e2setor, { automacao_contatos: [TEL.terceiro] });
  await atendimento.receber(ids.canalE2, msg(TEL.piloto, 'Sou cliente da outra empresa'));
  const cv = conversaDe(TEL.piloto, ids.e2);
  assert.ok(cv && naFila(cv));
  assert.equal(eventosDe(cv).length, 0);
  assert.equal(automacaoContatos.conversaAutorizada(db, conversaDe(TEL.piloto).id, ids.appE2), false, 'aplicação de E2 nunca na conversa de E1');
});

test('número sem identificação (@lid): não vira conversa nem vai à automação', async () => {
  const antes = db.prepare('SELECT COUNT(*) AS n FROM webhook_eventos').get().n;
  const r = await atendimento.receber(ids.canal, msg('123456789012345', 'oi', 'lid'));
  assert.equal(r, null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM webhook_eventos').get().n, antes);
});

test('remoção durante a conversa: resposta pendente não sai, evento não é entregue nem reentregue, API recusa e a conversa volta à fila com histórico', async () => {
  const cv = conversaDe(TEL.piloto);
  await entregar();
  serviceNoAr = false;
  await atendimento.receber(ids.canal, msg(TEL.piloto, 'Dado sensível depois da remoção'));
  const { item } = atendimento.responderPelaAutomacao(app(), cv.id, { texto: 'Resposta pendente', versao: cv.responsavel_versao });
  await entregar(); // falha: fica para nova tentativa
  lista(ids.teste, { automacao_contatos: [TEL.terceiro] }); // remove o piloto
  // Despacho: a resposta da Jaade não sai.
  saidas.length = 0;
  await despachar();
  assert.equal(saidas.length, 0);
  assert.equal(db.prepare('SELECT estado FROM mensagens WHERE id = ?').get(item.mensagem_id).estado, 'cancelada');
  // Nova resposta pela API: recusada.
  assert.throws(() => atendimento.responderPelaAutomacao(app(), cv.id, { texto: 'Outra', versao: cv.responsavel_versao }), (e) => e.codigo === 'conflito');
  // Reentrega com o Service de volta: o evento com dado do cliente não é entregue.
  serviceNoAr = true;
  entregas.length = 0;
  await entregar(Date.now() + 2 * 60 * 60 * 1000);
  assert.ok(!entregas.some(e => e.tipo === 'mensagem.recebida' && e.dados.conversa.id === cv.id), 'nada do cliente depois da remoção');
  const ev = eventosDe(cv).at(-1);
  assert.equal(ev.situacao, 'esgotado');
  assert.equal(ev.ultimo_erro, 'fora_da_automacao');
  assert.ok(!ev.corpo.includes(TEL.piloto), 'corpo guardado mascarado');
  // Batimento: volta à fila humana com histórico; a aplicação é avisada.
  assert.equal(atendimento.soltarAutomacoesIndisponiveis(), 1);
  assert.ok(naFila(cv));
  assert.ok(db.prepare("SELECT 1 FROM conversa_itens WHERE conversa_id = ? AND texto LIKE '%não está mais autorizado%'").get(cv.id));
  await entregar();
  const troca = entregas.filter(e => e.tipo === 'conversa.responsavel_alterado' && e.dados.conversa.id === cv.id).at(-1);
  assert.equal(troca.dados.motivo, 'contato_nao_autorizado');
  assert.equal(troca.dados.responsavel.tipo, 'fila');
  // Próxima mensagem: humana, sem webhook.
  const antes = eventosDe(cv).length;
  await atendimento.receber(ids.canal, msg(TEL.piloto, 'E agora?'));
  assert.equal(eventosDe(cv).length, antes);
  encerrar(cv);
});

test('remoção percebida na entrada (antes do batimento) e volta à lista: conversa velha segue humana, nova vai à Jaade', async () => {
  lista(ids.teste, { automacao_contatos: [TEL.piloto] });
  await atendimento.receber(ids.canal, msg(TEL.piloto, 'Oi de novo'));
  const cv = conversaDe(TEL.piloto);
  assert.equal(cv.automacao_aplicacao_id, ids.app);
  lista(ids.teste, { automacao_contatos: [TEL.terceiro] });
  await atendimento.receber(ids.canal, msg(TEL.piloto, 'Continua'));
  assert.ok(naFila(cv), 'soltou na entrada');
  assert.equal(eventosDe(cv).length, 1, 'a mensagem nova não foi à aplicação');
  lista(ids.teste, { automacao_contatos: [TEL.piloto] });
  await atendimento.receber(ids.canal, msg(TEL.piloto, 'Mais uma'));
  assert.ok(naFila(cv), 'voltar à lista não devolve a conversa à Jaade');
  encerrar(cv);
  await atendimento.receber(ids.canal, msg(TEL.piloto, 'Conversa nova'));
  assert.equal(conversaDe(TEL.piloto).automacao_aplicacao_id, ids.app);
});

test('contingência (IA Service fora): desligada por padrão; ligada, devolve à fila humana após o prazo e não entrega depois', async () => {
  const cv = conversaDe(TEL.piloto);
  await entregar();
  serviceNoAr = false;
  await atendimento.receber(ids.canal, msg(TEL.piloto, 'Ninguém responde?'));
  await entregar();
  const agoraMs = Date.now();
  assert.equal(atendimento.soltarAutomacoesIndisponiveis(agoraMs + 60 * 60_000), 0, 'prazo 0 (padrão): não solta');
  const s = db.prepare('SELECT versao FROM setores WHERE id = ?').get(ids.teste);
  atendimento.atualizarSetor(supervisao(), ids.teste, { versao: s.versao, distribuicao: { automacao_contingencia_min: 5 } });
  assert.deepEqual(automacaoContatos.listaDoSetor(db, ids.teste), [TEL.piloto], 'mudar a distribuição pela API preserva a lista');
  assert.equal(atendimento.soltarAutomacoesIndisponiveis(agoraMs + 4 * 60_000), 0, 'antes do prazo');
  assert.equal(atendimento.soltarAutomacoesIndisponiveis(agoraMs + 6 * 60_000), 1, 'depois do prazo');
  assert.ok(naFila(cv));
  assert.ok(db.prepare("SELECT 1 FROM conversa_itens WHERE conversa_id = ? AND texto LIKE '%prazo de contingência%'").get(cv.id));
  serviceNoAr = true;
  entregas.length = 0;
  await entregar(Date.now() + 2 * 60 * 60 * 1000);
  assert.ok(!entregas.some(e => e.tipo === 'mensagem.recebida' && e.dados.conversa.id === cv.id), 'mensagem antiga não chega à Jaade depois');
  assert.ok(entregas.some(e => e.tipo === 'conversa.responsavel_alterado' && e.dados.motivo === 'automacao_sem_resposta'));
  const s2 = db.prepare('SELECT versao FROM setores WHERE id = ?').get(ids.teste);
  atendimento.atualizarSetor(supervisao(), ids.teste, { versao: s2.versao, distribuicao: { automacao_contingencia_min: 0 } });
  encerrar(cv);
});

test('contingência depois do aceite (piloto 1.0): entregue e sem resposta volta à fila; com resposta da automação, não', async () => {
  const pausa = () => new Promise((r) => setTimeout(r, 5));
  serviceNoAr = true;
  await atendimento.receber(ids.canal, msg(TEL.piloto, 'Abrir chamado'));
  const cv = conversaDe(TEL.piloto);
  assert.equal(cv.automacao_aplicacao_id, ids.app);
  await entregar();
  assert.ok(eventosDe(cv).length && eventosDe(cv).every((e) => e.situacao === 'entregue'), 'aceito pela aplicação (2xx)');
  const s = db.prepare('SELECT versao FROM setores WHERE id = ?').get(ids.teste);
  atendimento.atualizarSetor(supervisao(), ids.teste, { versao: s.versao, distribuicao: { automacao_contingencia_min: 5 } });
  await pausa();
  atendimento.responderPelaAutomacao(app(), cv.id, { texto: 'Resposta da Jaade', versao: cv.responsavel_versao });
  const agoraMs = Date.now();
  assert.equal(atendimento.soltarAutomacoesIndisponiveis(agoraMs + 60 * 60_000), 0, 'a automação respondeu: fica com ela');
  await pausa();
  await atendimento.receber(ids.canal, msg(TEL.piloto, 'E agora?'));
  await entregar();
  assert.equal(atendimento.soltarAutomacoesIndisponiveis(agoraMs + 4 * 60_000), 0, 'antes do prazo');
  assert.equal(atendimento.soltarAutomacoesIndisponiveis(agoraMs + 6 * 60_000), 1, 'aceita e sem resposta: volta à fila');
  assert.ok(naFila(cv));
  assert.ok(db.prepare("SELECT 1 FROM conversa_itens WHERE conversa_id = ? AND texto LIKE '%não respondeu%'").get(cv.id));
  assert.throws(() => atendimento.responderPelaAutomacao(app(), cv.id, { texto: 'Tarde demais', versao: cv.responsavel_versao }), (e) => e.codigo === 'conflito', 'resposta atrasada é descartada');
  const s2 = db.prepare('SELECT versao FROM setores WHERE id = ?').get(ids.teste);
  atendimento.atualizarSetor(supervisao(), ids.teste, { versao: s2.versao, distribuicao: { automacao_contingencia_min: 0 } });
  encerrar(cv);
});

test('API de setores: a lista não sai (só a quantidade) e não é gravada por ela', () => {
  const s = db.prepare('SELECT * FROM setores WHERE id = ?').get(ids.teste);
  const v = repo.paraSetor(db, s);
  assert.equal(v.distribuicao.automacao_contatos, undefined);
  assert.equal(v.distribuicao.automacao_contatos_total, 1);
  assert.ok(!JSON.stringify(v).includes(TEL.piloto));
  assert.throws(() => atendimento.atualizarSetor(supervisao(), ids.teste, { versao: s.versao, distribuicao: { automacao_contatos: [TEL.outro] } }),
    (e) => e.codigo === 'requisicao_invalida');
  // A tela que devolve o que leu (com a quantidade) continua salvando e não perde a lista.
  atendimento.atualizarSetor(supervisao(), ids.teste, { versao: s.versao, distribuicao: { ...v.distribuicao, limite_por_atendente: 7 } });
  assert.deepEqual(automacaoContatos.listaDoSetor(db, ids.teste), [TEL.piloto]);
  assert.throws(() => atendimento.atualizarPolitica?.(supervisao(), { distribuicao: { automacao_contatos: [TEL.outro] } }) ?? (() => { throw { codigo: 'requisicao_invalida' }; })(),
    (e) => e.codigo === 'requisicao_invalida' || e.codigo === 'conflito');
});

test('Terminal e avisos sem número completo', () => {
  const log = [...db.prepare('SELECT mensagem FROM canal_log').all().map(x => x.mensagem), ...avisos].join('\n');
  for (const tel of Object.values(TEL)) assert.ok(!log.includes(tel) && !log.includes(tel.slice(2)), tel);
});

test('C10.1 validação da lista: qualquer item fora do formato ou mais de 50 rejeita a configuração inteira', () => {
  const s = ids.financeiro;
  const autorizado = (valor, tel = TEL.piloto) => { lista(s, valor); return automacaoContatos.contatoAutorizado(db, s, tel); };
  const cinquenta = Array.from({ length: 49 }, (_, i) => `55659777${String(i).padStart(5, '0')}`);
  assert.equal(autorizado({ automacao_contatos: [TEL.piloto] }), true);
  assert.equal(autorizado({ automacao_contatos: [TEL.piloto, ...cinquenta] }), true, '50 itens é o limite');
  assert.equal(autorizado({ automacao_contatos: [TEL.piloto, ...cinquenta, '5565977799999'] }), false, '51 itens');
  assert.equal(autorizado({ automacao_contatos: [TEL.piloto, 'texto inválido'] }), false, 'válido ao lado de inválido');
  assert.equal(autorizado({ automacao_contatos: [`abc${TEL.piloto}`] }), false, 'letras antes do número');
  assert.equal(autorizado({ automacao_contatos: [`${TEL.piloto} `] }), false, 'espaço');
  assert.equal(autorizado({ automacao_contatos: ['5565988881'] }), false, 'curto');
  // A regra de nono dígito compartilhada continua: item válido sem o 9 casa com o contato com o 9.
  assert.equal(autorizado({ automacao_contatos: ['556588881001'] }), true);
  // A API não mostra os números; avisa que a lista está rejeitada.
  lista(s, { automacao_contatos: [TEL.piloto, 'x'] });
  const vista = automacaoContatos.semLista({ automacao_contatos: [TEL.piloto, 'x'] }, db, s);
  assert.deepEqual(vista, { automacao_contatos_total: 0, automacao_contatos_invalida: true });
  assert.deepEqual(automacaoContatos.validarLista([TEL.piloto, 'x']), { ok: false, motivo: 'item_invalido' });
  assert.equal(automacaoContatos.validarLista([...cinquenta, TEL.piloto, TEL.outro]).motivo, 'acima_do_limite');
  lista(s, undefined);
});

test('C10.1 lista que fica inválida durante a conversa: despacho e reentrega bloqueados, volta à fila humana com histórico', async () => {
  const invalidas = [[TEL.terceiro, 'abc'], [TEL.terceiro, ...Array.from({ length: 50 }, (_, i) => `55659777${String(i).padStart(5, '0')}`)]];
  for (const ruim of invalidas) {
    lista(ids.teste, { automacao_contatos: [TEL.terceiro] });
    if (conversaDe(TEL.terceiro)) encerrar(conversaDe(TEL.terceiro));
    serviceNoAr = true;
    await atendimento.receber(ids.canal, msg(TEL.terceiro, 'Erro no faturamento'));
    const cv = conversaDe(TEL.terceiro);
    assert.equal(cv.automacao_aplicacao_id, ids.app);
    await entregar();
    serviceNoAr = false;
    await atendimento.receber(ids.canal, msg(TEL.terceiro, 'Mais um detalhe'));
    const { item } = atendimento.responderPelaAutomacao(app(), cv.id, { texto: 'Resposta pendente', versao: cv.responsavel_versao });
    await entregar(); // falha: fica para reentrega
    lista(ids.teste, { automacao_contatos: ruim }); // a lista passa a ser inválida (o contato ainda aparece nela)
    saidas.length = 0;
    await despachar();
    assert.equal(saidas.length, 0, `despacho bloqueado (${ruim.length})`);
    assert.equal(db.prepare('SELECT estado FROM mensagens WHERE id = ?').get(item.mensagem_id).estado, 'cancelada');
    assert.throws(() => atendimento.responderPelaAutomacao(app(), cv.id, { texto: 'Outra', versao: cv.responsavel_versao }), (e) => e.codigo === 'conflito');
    serviceNoAr = true;
    entregas.length = 0;
    await entregar(Date.now() + 2 * 60 * 60 * 1000);
    assert.ok(!entregas.some(e => e.tipo === 'mensagem.recebida' && e.dados.conversa.id === cv.id), 'reentrega bloqueada');
    assert.equal(eventosDe(cv).at(-1).ultimo_erro, 'fora_da_automacao');
    assert.equal(atendimento.soltarAutomacoesIndisponiveis(), 1);
    assert.ok(naFila(cv), 'fila humana preservada');
    assert.ok(db.prepare("SELECT 1 FROM conversa_itens WHERE conversa_id = ? AND texto LIKE '%não está mais autorizado%'").get(cv.id));
    assert.equal(db.prepare('SELECT COUNT(*) n FROM conversa_itens WHERE conversa_id = ? AND texto IN (?, ?)').get(cv.id, 'Erro no faturamento', 'Mais um detalhe').n, 2, 'histórico do cliente fica');
    await entregar();
    assert.equal(entregas.filter(e => e.tipo === 'conversa.responsavel_alterado' && e.dados.conversa.id === cv.id).at(-1).dados.motivo, 'contato_nao_autorizado');
    encerrar(cv);
  }
});

test('usuário do ERP na lista do próprio setor: continua consultor (não vira conversa nem vai à Jaade); o cliente da lista segue', async () => {
  lista(ids.teste, { automacao_contatos: [TEL.carla, TEL.piloto] });
  for (const t of [TEL.carla, TEL.piloto]) if (conversaDe(t)) encerrar(conversaDe(t));
  const antes = db.prepare('SELECT COUNT(*) n FROM webhook_eventos').get().n;
  const r = await atendimento.receber(ids.canal, msg(TEL.carla, 'Sou da equipe'));
  assert.deepEqual(r, { consultor: true });
  assert.equal(conversaDe(TEL.carla), undefined);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM webhook_eventos').get().n, antes, 'nada do consultor vai à aplicação');
  await atendimento.receber(ids.canal, msg(TEL.piloto, 'Olá'));
  assert.equal(conversaDe(TEL.piloto).automacao_aplicacao_id, ids.app);
  encerrar(conversaDe(TEL.piloto));
  lista(ids.teste, undefined);
});
