'use strict';

// Limpeza manual definitiva (contratos §16.4), pelas rotas reais com sessões: prévia e confirmação,
// permissão (admin da empresa ou da plataforma), escopo da empresa da sessão, proteção do que está
// pendente, banco e arquivos consistentes, só o hash dos identificadores fica (não reimporta),
// auditoria de quem executou e backups intocados. Também a consulta das ocorrências.

const fs = require('fs');
const os = require('os');
const path = require('path');
const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-p5l-'));
process.env.IA_TALK_DATA_DIR = pasta;

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const cifra = require('../backend/seguranca/cifra');
const { abrirBanco } = require('../backend/database');
const { criarApp } = require('../backend/servidor');
const { Atendimento } = require('../backend/atendimento/servico');
const { SupervisorCanais } = require('../backend/canais/supervisor');
const { RegistroGrupos } = require('../backend/grupos/registro-grupo');
const sessoes = require('../backend/acesso/sessoes');
const recebimento = require('../backend/recebimento');
const { novoId, agora } = require('../backend/ids');

cifra.definirChaveParaTeste(crypto.randomBytes(32));
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const GRUPO_A = '120363000000000011@g.us';
const GRUPO_A2 = '120363000000000012@g.us';
const GRUPO_B = '120363000000000013@g.us';
const T0 = Math.floor((Date.now() - 6 * 3600_000) / 60_000) * 60_000;
const em = (min) => new Date(T0 + min * 60_000).toISOString();

let db; let servidor; let base; let atendimento; let sup; let reg;
const pessoas = {};

test.before(async () => {
  db = abrirBanco({ arquivo: ':memory:' });
  const t = agora();
  for (const [id, ap] of [['emp_a', 'aa'], ['emp_b', 'bb']]) {
    db.prepare("INSERT INTO empresas (id, nome, apelido, situacao, criado_em, atualizado_em) VALUES (?, ?, ?, 'ativa', ?, ?)").run(id, id, ap, t, t);
    db.prepare('INSERT INTO setores (id, empresa_id, codigo, nome, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(`set_${ap}`, id, `suporte-${ap}`, `Suporte ${ap}`, t, t);
    db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em, recebimento_modo, uso,
        atendimento_empresa_id, setor_padrao_id, numero) VALUES (?, ?, ?, 'wweb', 'conectado', ?, 1, ?, ?, ?, 'todos', 'atendimento', ?, ?, ?)`)
      .run(`cn_${ap}`, id, `Canal ${ap}`, t, `s_${ap}`, t, t, id, `set_${ap}`, ap === 'aa' ? '5565900000001' : '5565900000002');
  }
  const pessoa = (chave, empresaId, papel, { plataforma = false } = {}) => {
    const id = novoId('usuario');
    db.prepare('INSERT INTO usuarios (id, nome, telefone, administrador_plataforma, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, `Pessoa ${chave}`, `55659${String(Object.keys(pessoas).length).padStart(8, '1')}`, plataforma ? 1 : 0, t, t);
    if (papel) db.prepare('INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)').run(novoId('membro'), empresaId, id, papel, t, t);
    const token = sessoes.criar(db, { usuarioId: id, empresaId, origem: !plataforma && papel === 'atendente' ? 'telefone' : 'hub' });
    pessoas[chave] = { id, cookie: `talk.sid=${token}` };
  };
  pessoa('adminA', 'emp_a', 'admin_empresa');
  pessoa('adminA2', 'emp_a', 'admin_empresa');
  pessoa('supervisorA', 'emp_a', 'supervisor');
  pessoa('adminB', 'emp_b', 'admin_empresa');
  pessoa('plataforma', 'emp_b', null, { plataforma: true });
  atendimento = new Atendimento({ db });
  sup = new SupervisorCanais({ db, emitir: () => {}, log: { error() {} } });
  sup.aoReceber = (c, m) => atendimento.receber(c, m);
  reg = new RegistroGrupos({ db });
  servidor = http.createServer(criarApp({ db, log: { error() {} }, supervisor: sup, atendimento, transportes: { whatsapp: async () => ({ ok: false }) } }));
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}`;
});
test.after(async () => {
  await new Promise(r => servidor.close(r));
  fs.rmSync(pasta, { recursive: true, force: true });
});

async function api(quem, caminho, { metodo = 'GET', corpo } = {}) {
  const r = await fetch(`${base}/app/ia-talk/api/admin${caminho}`, { method: metodo,
    headers: { 'Content-Type': 'application/json', Cookie: pessoas[quem].cookie }, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
  return { status: r.status, corpo: await r.json() };
}

const entrada = (canal, id, minuto, extra = {}) => sup._receber(canal, { id_provedor: `false_5565999981001@c.us_${id}`, id_decisao: id,
  de: { tipo: 'telefone', valor: '5565999981001' }, tipo: 'texto', texto: `conteudo ${id}`, em: em(minuto), ...extra });
// Encerra o atendimento aberto; aberta_em passa a ser a primeira mensagem (base real: horário do servidor na chegada).
const encerrar = (canal, minuto) => db.prepare(`UPDATE conversas SET situacao = 'encerrada', encerrada_em = ?,
  aberta_em = (SELECT MIN(em) FROM conversa_itens i WHERE i.conversa_id = conversas.id) WHERE canal_id = ? AND situacao = 'aberta'`).run(em(minuto), canal);
function grupo(id, ref, empresa, canal) {
  const t = agora();
  db.prepare(`INSERT INTO conversas_whatsapp (id, empresa_id, tipo, grupo_ref, nome, importacao, situacao, classificada_em, criada_em, atualizada_em)
    VALUES (?, ?, 'grupo', ?, ?, 'corporativa', 'ativa', ?, ?, ?)`).run(id, empresa, ref, `Grupo ${id}`, em(-600), t, t);
  db.prepare('INSERT INTO conversa_canais (conversa_whatsapp_id, canal_id, participa, observa, primeira_vez_em, ultima_vez_em) VALUES (?, ?, 1, 1, ?, ?)').run(id, canal, em(-600), em(-600));
}
// Id final no formato do WhatsApp (6 a 64 caracteres), para valer entre números diferentes do mesmo grupo.
const obs = (ref, id, minuto) => ({ grupoRef: ref, idProvedor: `false_${ref}_${id}3EB0A1_5565999991111@c.us`, idFinal: `${id}3EB0A1`, propria: false,
  autor: '5565999991111@c.us', tipo: 'texto', texto: `grupo ${id}`, em: em(minuto), via: 'evento' });
// Fim = agora: o atendimento nasce com o horário do servidor (aberta_em), não o da mensagem.
const periodo = { de: em(-10), get ate() { return new Date(Date.now() - 1000).toISOString(); } };

test('cenário: atendimentos, anexo, grupos, pendências e dados da outra empresa', () => {
  // Empresa A: atendimento 1 encerrado com anexo (apagável); atendimento 2 aberto (protegido).
  entrada('cn_aa', 'I1', 0, { tipo: 'imagem', texto: '', arquivo: { nome: 'foto.png', base64: PNG.toString('base64') } });
  entrada('cn_aa', 'I2', 1);
  encerrar('cn_aa', 2);
  entrada('cn_aa', 'I3', 3, { de: { tipo: 'telefone', valor: '5565999982002' }, id_provedor: 'false_5565999982002@c.us_I3' });
  db.prepare("UPDATE conversas SET aberta_em = ? WHERE situacao = 'aberta' AND empresa_id = 'emp_a'").run(em(3)); // aberto dentro do período
  // Envio da API ainda na fila (protegido) e envio finalizado (apagável).
  for (const [id, estado] of [['msg_pend', 'aceita'], ['msg_ok', 'entregue']]) {
    db.prepare(`INSERT INTO mensagens (id, empresa_id, canal_id, origem, destino, tipo, conteudo, estado, id_provedor, criada_em, atualizada_em)
      VALUES (?, 'emp_a', 'cn_aa', 'api', '5565999983003', 'texto', 'api', ?, ?, ?, ?)`).run(id, estado, estado === 'entregue' ? 'true_api_1' : null, em(4), em(4));
  }
  grupo('cw_a1', GRUPO_A, 'emp_a', 'cn_aa');
  grupo('cw_a2', GRUPO_A2, 'emp_a', 'cn_aa');
  grupo('cw_b', GRUPO_B, 'emp_b', 'cn_bb');
  assert.equal(reg.registrar('cn_aa', obs(GRUPO_A, 'GA1', 5)).estado, 'gravada');
  assert.equal(reg.registrar('cn_aa', obs(GRUPO_A2, 'GA2', 6)).estado, 'gravada');
  assert.equal(reg.registrar('cn_bb', obs(GRUPO_B, 'GB1', 7)).estado, 'gravada');
  // Empresa B: atendimento encerrado no mesmo período (não pode ser tocado pela A).
  entrada('cn_bb', 'B1', 8);
  encerrar('cn_bb', 9);
  assert.equal(fs.readdirSync(path.join(pasta, 'midias', 'emp_a'), { recursive: true }).filter(n => n.endsWith('.bin')).length, 1);
  // Backup antigo na pasta de dados: a limpeza nunca o toca.
  fs.mkdirSync(path.join(pasta, 'backups', 'ia-talk-20260101_000000'), { recursive: true });
  fs.writeFileSync(path.join(pasta, 'backups', 'ia-talk-20260101_000000', 'ia-talk.db'), 'copia antiga');
});

test('permissão: só administrador da empresa ou da plataforma; supervisor recebe 403', async () => {
  assert.equal((await api('supervisorA', '/limpeza/previa', { metodo: 'POST', corpo: { escopo: 'tudo', ...periodo } })).status, 403);
  assert.equal((await api('supervisorA', '/limpeza')).status, 403);
  const r = await api('adminA', '/limpeza/previa', { metodo: 'POST', corpo: { escopo: 'qualquer', de: 'ontem', ate: periodo.ate } });
  assert.equal(r.status, 400);
  assert.ok(r.corpo.erro.campos.escopo && r.corpo.erro.campos.de);
  assert.equal((await api('adminA', '/limpeza/previa', { metodo: 'POST', corpo: { escopo: 'individuais', de: em(0), ate: new Date(Date.now() + 3600_000).toISOString() } })).status, 400, 'fim no futuro');
});

test('isolamento: grupo de outra empresa = 404; prévia só conta a empresa da sessão', async () => {
  assert.equal((await api('adminA', '/limpeza/previa', { metodo: 'POST', corpo: { escopo: 'grupos', grupo_id: 'cw_b', ...periodo } })).status, 404);
  const pb = await api('adminB', '/limpeza/previa', { metodo: 'POST', corpo: { escopo: 'individuais', ...periodo } });
  assert.equal(pb.corpo.previa.atendimentos, 1);
});

test('prévia e confirmação: protege o pendente, apaga banco e arquivo, guarda só o hash, audita e não reimporta', async () => {
  const p = await api('adminA', '/limpeza/previa', { metodo: 'POST', corpo: { escopo: 'individuais', ...periodo } });
  assert.equal(p.status, 201);
  assert.deepEqual([p.corpo.previa.atendimentos, p.corpo.previa.mensagens_de_atendimento, p.corpo.previa.mensagens_avulsas, p.corpo.previa.arquivos], [1, 2, 1, 1]);
  assert.deepEqual(p.corpo.previa.protegidas, { atendimento_aberto: 1, envio_pendente: 1 });
  assert.equal(p.corpo.confirmacao, 'APAGAR');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversas WHERE empresa_id = 'emp_a'").get().n, 2, 'a prévia não apaga nada');
  // Sem a palavra de confirmação, ou por outra pessoa: nada acontece.
  assert.equal((await api('adminA', `/limpeza/${p.corpo.id}/executar`, { metodo: 'POST', corpo: {} })).status, 400);
  assert.equal((await api('adminA2', `/limpeza/${p.corpo.id}/executar`, { metodo: 'POST', corpo: { confirmacao: 'APAGAR' } })).status, 403);
  assert.equal((await api('adminB', `/limpeza/${p.corpo.id}/executar`, { metodo: 'POST', corpo: { confirmacao: 'APAGAR' } })).status, 404, 'prévia de outra empresa não existe');
  const midia = db.prepare("SELECT caminho FROM midias WHERE empresa_id = 'emp_a' AND caminho IS NOT NULL").get();
  const x = await api('adminA', `/limpeza/${p.corpo.id}/executar`, { metodo: 'POST', corpo: { confirmacao: 'APAGAR' } });
  assert.equal(x.status, 200, JSON.stringify(x.corpo));
  assert.equal(x.corpo.situacao, 'executada');
  assert.equal(x.corpo.resultado.arquivos_pendentes_no_disco, 0);
  assert.equal(x.corpo.executada_por.id, pessoas.adminA.id);
  // Banco: atendimento encerrado e envio finalizado saem; aberto e pendente ficam; B intacta.
  assert.deepEqual(db.prepare("SELECT situacao FROM conversas WHERE empresa_id = 'emp_a'").all().map(c => c.situacao), ['aberta']);
  assert.deepEqual(db.prepare("SELECT id FROM mensagens WHERE empresa_id = 'emp_a' ORDER BY id").all().map(m => m.id), ['msg_pend']);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversas WHERE empresa_id = 'emp_b'").get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM conversa_mensagens').get().n, 3, 'grupos fora deste escopo');
  // Arquivo: a linha e o arquivo cifrado saíram; nenhum texto apagado sobrou no banco.
  assert.equal(fs.existsSync(path.join(pasta, 'midias', midia.caminho)), false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM midias_remover').get().n, 0);
  const tudo = JSON.stringify(db.prepare("SELECT i.* FROM conversa_itens i JOIN conversas c ON c.id = i.conversa_id WHERE c.empresa_id = 'emp_a'").all()) + JSON.stringify(db.prepare('SELECT * FROM mensagens_apagadas').all());
  assert.doesNotMatch(tudo, /conteudo I1|conteudo I2|5565999981001/, 'só hashes ficam');
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM mensagens_apagadas').get().n >= 3);
  // Auditoria com quem executou.
  const aud = db.prepare("SELECT * FROM auditoria WHERE acao = 'limpeza.executada'").get();
  assert.equal(aud.usuario_id, pessoas.adminA.id);
  assert.equal(aud.empresa_id, 'emp_a');
  assert.doesNotMatch(aud.resumo, /conteudo/);
  // A recuperação traz as mesmas mensagens de novo: não voltam.
  db.prepare("UPDATE conversas SET situacao = 'encerrada', encerrada_em = ? WHERE empresa_id = 'emp_a'").run(em(10));
  entrada('cn_aa', 'I2', 1);
  entrada('cn_aa', 'I1', 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversa_itens i JOIN conversas c ON c.id = i.conversa_id WHERE c.empresa_id = 'emp_a' AND i.texto LIKE 'conteudo I%'").get().n, 1, 'só a I3, que não foi apagada');
  // A prévia não pode ser usada de novo; o histórico mostra a execução; backups intactos.
  assert.equal((await api('adminA', `/limpeza/${p.corpo.id}/executar`, { metodo: 'POST', corpo: { confirmacao: 'APAGAR' } })).status, 409);
  assert.equal((await api('adminA', '/limpeza')).corpo.itens.length, 1);
  assert.equal(fs.readFileSync(path.join(pasta, 'backups', 'ia-talk-20260101_000000', 'ia-talk.db'), 'utf8'), 'copia antiga');
});

test('prévia desatualizada: dado novo no período depois da prévia → 409, nada apagado', async () => {
  const p = await api('adminA', '/limpeza/previa', { metodo: 'POST', corpo: { escopo: 'grupos', ...periodo } });
  assert.equal(p.corpo.previa.mensagens_de_grupo, 2);
  assert.equal(reg.registrar('cn_aa', obs(GRUPO_A, 'GA3', 20)).estado, 'gravada');
  const x = await api('adminA', `/limpeza/${p.corpo.id}/executar`, { metodo: 'POST', corpo: { confirmacao: 'APAGAR' } });
  assert.equal(x.status, 409);
  assert.equal(x.corpo.erro.detalhe.motivo, 'previa_desatualizada');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversa_mensagens cm JOIN conversas_whatsapp cw ON cw.id = cm.conversa_whatsapp_id WHERE cw.empresa_id = 'emp_a'").get().n, 3);
});

test('grupos: um grupo só ou todos; nunca o da outra empresa; a recuperação não reimporta', async () => {
  const um = await api('adminA', '/limpeza/previa', { metodo: 'POST', corpo: { escopo: 'grupos', grupo_id: 'cw_a2', ...periodo } });
  assert.equal(um.corpo.previa.mensagens_de_grupo, 1);
  assert.equal((await api('adminA', `/limpeza/${um.corpo.id}/executar`, { metodo: 'POST', corpo: { confirmacao: 'APAGAR' } })).status, 200);
  assert.deepEqual(db.prepare("SELECT texto FROM conversa_mensagens WHERE conversa_whatsapp_id = 'cw_a2'").all(), []);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversa_mensagens WHERE conversa_whatsapp_id = 'cw_a1'").get().n, 2);
  const todos = await api('adminA', '/limpeza/previa', { metodo: 'POST', corpo: { escopo: 'grupos', ...periodo } });
  assert.equal((await api('adminA', `/limpeza/${todos.corpo.id}/executar`, { metodo: 'POST', corpo: { confirmacao: 'APAGAR' } })).status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversa_mensagens WHERE conversa_whatsapp_id IN ('cw_a1', 'cw_a2')").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversa_mensagens WHERE conversa_whatsapp_id = 'cw_b'").get().n, 1, 'empresa B intacta');
  // Recuperação depois da limpeza: pelo mesmo canal ou pelo id final (outro número no mesmo grupo).
  assert.equal(reg.registrar('cn_aa', { ...obs(GRUPO_A, 'GA1', 5), via: 'recuperacao' }).estado, 'apagada');
  assert.equal(reg.registrar('cn_aa', { ...obs(GRUPO_A2, 'GA2', 6), idProvedor: `false_${GRUPO_A2}_GA23EB0A1_123456789012345@lid`, via: 'recuperacao' }).estado, 'apagada');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversa_mensagens WHERE conversa_whatsapp_id IN ('cw_a1', 'cw_a2')").get().n, 0);
  // Mensagem nova (não apagada) continua entrando normalmente.
  assert.equal(reg.registrar('cn_aa', obs(GRUPO_A, 'GA9', 30)).estado, 'gravada');
});

test('administrador da plataforma limpa só a empresa da sessão dele', async () => {
  const p = await api('plataforma', '/limpeza/previa', { metodo: 'POST', corpo: { escopo: 'individuais', ...periodo } });
  assert.equal(p.status, 201);
  assert.equal((await api('plataforma', `/limpeza/${p.corpo.id}/executar`, { metodo: 'POST', corpo: { confirmacao: 'APAGAR' } })).status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversas WHERE empresa_id = 'emp_b'").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversas WHERE empresa_id = 'emp_a'").get().n, 1, 'empresa A intacta');
  assert.equal(db.prepare("SELECT plataforma FROM limpezas WHERE id = ?").get(p.corpo.id).plataforma, 1);
});

test('arquivo que não sai do disco fica na fila e é tentado de novo (banco já consistente)', () => {
  const limpeza = require('../backend/limpeza');
  db.prepare("INSERT INTO midias_remover (caminho, limpeza_id, criada_em) VALUES ('../fora.bin', 'x', ?)").run(agora());
  const r = limpeza.removerArquivos(db);
  assert.equal(r.pendentes, 1, 'caminho fora da pasta de mídias é recusado');
  assert.match(db.prepare('SELECT ultimo_erro FROM midias_remover').get().ultimo_erro, /fora da pasta/);
  db.prepare('DELETE FROM midias_remover').run();
});

test('ocorrências: rotina Canais, só da empresa da sessão; canal de outra empresa = 404', async () => {
  recebimento.registrar(db, { empresaId: 'emp_b', canalId: 'cn_bb', escopo: 'canal', tipo: 'lacuna', motivo: 'janela_excedida', detalhe: 'fora mais de 24 h' });
  recebimento.registrar(db, { empresaId: 'emp_a', canalId: 'cn_aa', escopo: 'individual', tipo: 'midia_nao_guardada', motivo: 'acima_do_limite' });
  const a = await api('adminA', '/recebimento/ocorrencias?situacao=todas');
  assert.equal(a.status, 200);
  assert.ok(a.corpo.itens.every(i => i.canal_id === 'cn_aa'));
  assert.equal((await api('adminA', '/recebimento/ocorrencias?canal_id=cn_bb')).status, 404);
  assert.equal((await api('adminB', '/recebimento/ocorrencias?canal_id=cn_bb')).corpo.itens[0].motivo, 'janela_excedida');
});

test('volume: limpeza com mais de 32.766 mensagens não esbarra no limite de variáveis do SQLite', async () => {
  const inserir = db.prepare(`INSERT INTO mensagens (id, empresa_id, canal_id, origem, destino, tipo, conteudo, estado, id_provedor, criada_em, atualizada_em)
    VALUES (?, 'emp_a', 'cn_aa', 'api', '5565999984004', 'texto', 'volume', 'entregue', ?, ?, ?)`);
  db.transaction(() => { for (let i = 0; i < 35_000; i++) inserir.run(`msg_vol_${i}`, `true_vol_${i}`, em(40), em(40)); })();
  const p = await api('adminA', '/limpeza/previa', { metodo: 'POST', corpo: { escopo: 'individuais', ...periodo } });
  assert.equal(p.status, 201, JSON.stringify(p.corpo));
  assert.equal(p.corpo.previa.mensagens_avulsas, 35_000);
  const x = await api('adminA', `/limpeza/${p.corpo.id}/executar`, { metodo: 'POST', corpo: { confirmacao: 'APAGAR' } });
  assert.equal(x.status, 200, JSON.stringify(x.corpo));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mensagens WHERE id LIKE 'msg_vol_%'").get().n, 0);
});

test('histórico informa os arquivos de cada limpeza que ainda não saíram do disco', async () => {
  const ultima = (await api('adminA', '/limpeza')).corpo.itens[0];
  db.prepare("INSERT INTO midias_remover (caminho, limpeza_id, criada_em) VALUES ('emp_a/2026-12/preso.bin', ?, ?)").run(ultima.id, agora());
  const depois = (await api('adminA', '/limpeza')).corpo.itens.find(l => l.id === ultima.id);
  assert.equal(depois.resultado.arquivos_pendentes_no_disco, 1);
  db.prepare('DELETE FROM midias_remover').run();
  assert.equal((await api('adminA', '/limpeza')).corpo.itens.find(l => l.id === ultima.id).resultado.arquivos_pendentes_no_disco, 0);
});

test('grupo: retorno pendente protege também a mensagem ligada ao atendimento', async () => {
  const ref = '120363000000000099@g.us';
  grupo('cw_protecao', ref, 'emp_a', 'cn_aa');
  assert.equal(reg.registrar('cn_aa', obs(ref, 'PROTECAO', 2)).estado, 'gravada');
  const cm = db.prepare("SELECT id FROM conversa_mensagens WHERE conversa_whatsapp_id = 'cw_protecao'").get().id;
  const t = em(0);
  db.prepare("INSERT INTO contatos (id,empresa_id,telefone,nome,criado_em,atualizado_em) VALUES ('ct_protecao','emp_a','5565999999876','Teste',?,?)").run(t, t);
  db.prepare(`INSERT INTO conversas (id,empresa_id,protocolo,canal_id,contato_id,setor_id,situacao,aberta_em,atualizada_em,encerrada_em,conversa_whatsapp_id)
    VALUES ('cv_protecao','emp_a','PROTECAO','cn_aa','ct_protecao','set_aa','encerrada',?,?,?,'cw_protecao')`).run(t, t, em(3));
  db.prepare("UPDATE conversa_mensagens SET atendimento_id = 'cv_protecao' WHERE id = ?").run(cm);
  db.prepare("INSERT INTO aplicacoes (id,empresa_id,nome,criado_em,atualizado_em) VALUES ('ap_protecao','emp_a','Teste',?,?)").run(t, t);
  db.prepare(`INSERT INTO retornos (id,aplicacao_id,empresa_id,tipo,em,conversa_id,conversa_protocolo,conversa_situacao)
    VALUES ('rt_protecao','ap_protecao','emp_a','teste',?,'cv_protecao','PROTECAO','encerrada')`).run(t);
  const p = await api('adminA', '/limpeza/previa', { metodo: 'POST', corpo: { escopo: 'grupos', grupo_id: 'cw_protecao', ...periodo } });
  assert.equal(p.status, 201);
  assert.equal(p.corpo.previa.mensagens_de_grupo, 0);
  assert.equal(p.corpo.previa.protegidas.retorno_pendente, 1);
  assert.equal(p.corpo.previa.protegidas.atendimento_protegido, 1);
  assert.equal((await api('adminA', `/limpeza/${p.corpo.id}/executar`, { metodo: 'POST', corpo: { confirmacao: 'APAGAR' } })).status, 200);
  assert.ok(db.prepare('SELECT 1 FROM conversa_mensagens WHERE id = ?').get(cm));
  assert.ok(db.prepare("SELECT 1 FROM retornos WHERE id = 'rt_protecao'").get());
  // A ligação indireta pelo item espelhado também protege, mesmo sem atendimento_id na mensagem.
  db.prepare('UPDATE conversa_mensagens SET atendimento_id = NULL WHERE id = ?').run(cm);
  db.prepare(`INSERT INTO conversa_itens (id,conversa_id,categoria,direcao,autor_tipo,autor_nome,tipo,texto,em,conversa_mensagem_id)
    VALUES ('item_protecao','cv_protecao','mensagem','entrada','contato','Teste','texto','grupo',?,?)`).run(t, cm);
  const indireta = await api('adminA', '/limpeza/previa', { metodo: 'POST', corpo: { escopo: 'grupos', grupo_id: 'cw_protecao', ...periodo } });
  assert.equal(indireta.corpo.previa.mensagens_de_grupo, 0);
  assert.equal(indireta.corpo.previa.protegidas.atendimento_protegido, 1);
  assert.equal((await api('adminA', `/limpeza/${indireta.corpo.id}/executar`, { metodo: 'POST', corpo: { confirmacao: 'APAGAR' } })).status, 200);
  assert.ok(db.prepare('SELECT 1 FROM conversa_mensagens WHERE id = ?').get(cm));
  assert.ok(db.prepare("SELECT 1 FROM conversa_itens WHERE id = 'item_protecao'").get());
});

test('prévia desatualizada: mensagem adicionada ao atendimento impede a exclusão', async () => {
  const t = em(0);
  db.prepare("INSERT INTO contatos (id,empresa_id,telefone,nome,criado_em,atualizado_em) VALUES ('ct_previa','emp_a','5565999999877','Teste',?,?)").run(t, t);
  db.prepare(`INSERT INTO conversas (id,empresa_id,protocolo,canal_id,contato_id,setor_id,situacao,aberta_em,atualizada_em,encerrada_em)
    VALUES ('cv_previa','emp_a','PREVIA','cn_aa','ct_previa','set_aa','encerrada',?,?,?)`).run(t, t, em(3));
  const inserir = db.prepare(`INSERT INTO conversa_itens (id,conversa_id,categoria,direcao,autor_tipo,autor_nome,tipo,texto,em)
    VALUES (?,'cv_previa','mensagem','entrada','contato','Teste','texto',?,?)`);
  inserir.run('item_antes', 'antes', em(1));
  const p = await api('adminA', '/limpeza/previa', { metodo: 'POST', corpo: { escopo: 'individuais', ...periodo } });
  assert.equal(p.status, 201);
  inserir.run('item_depois', 'depois', em(2));
  const r = await api('adminA', `/limpeza/${p.corpo.id}/executar`, { metodo: 'POST', corpo: { confirmacao: 'APAGAR' } });
  assert.equal(r.status, 409);
  assert.equal(r.corpo.erro.detalhe.motivo, 'previa_desatualizada');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversa_itens WHERE conversa_id = 'cv_previa'").get().n, 2);
});

test('prévia desatualizada: alteração de mensagem existente também impede a exclusão', async () => {
  const p = await api('adminA', '/limpeza/previa', { metodo: 'POST', corpo: { escopo: 'individuais', ...periodo } });
  assert.equal(p.status, 201);
  db.prepare("UPDATE conversa_itens SET texto = 'alterado após a prévia' WHERE id = 'item_antes'").run();
  const r = await api('adminA', `/limpeza/${p.corpo.id}/executar`, { metodo: 'POST', corpo: { confirmacao: 'APAGAR' } });
  assert.equal(r.status, 409);
  assert.equal(r.corpo.erro.detalhe.motivo, 'previa_desatualizada');
  assert.ok(db.prepare("SELECT 1 FROM conversa_itens WHERE id = 'item_antes'").get());
});
