'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { abrirBanco } = require('../backend/database');
const { RegistroGrupos } = require('../backend/grupos/registro-grupo');
const repo = require('../backend/atendimento/repositorio');
const associacao = require('../backend/grupos/associacao-atendimento');
const { Atendimento } = require('../backend/atendimento/servico');

const EM = '2026-11-30T12:00:00.000Z';
const GRUPO = '120363000000000001@g.us';

function cenario() {
  const db = abrirBanco({ arquivo: ':memory:' });
  db.prepare("INSERT INTO empresas (id, nome, situacao, criado_em, atualizado_em) VALUES ('e', 'Empresa', 'ativa', ?, ?)").run(EM, EM);
  db.prepare("INSERT INTO setores (id, empresa_id, nome, codigo, criado_em, atualizado_em) VALUES ('s', 'e', 'Suporte', 'SUP', ?, ?)").run(EM, EM);
  db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, envio_modo, recebimento_modo, criado_em, atualizado_em)
    VALUES ('cn', 'e', 'Canal', '5565999990000', 'wweb', 'conectado', ?, 1, 'ss', 'qualquer', 'todos', ?, ?)`).run(EM, EM, EM);
  db.prepare(`INSERT INTO conversas_whatsapp (id, empresa_id, tipo, grupo_ref, nome, importacao, situacao, criada_em, atualizada_em)
    VALUES ('g', 'e', 'grupo', ?, 'Compras', 'corporativa', 'ativa', ?, ?)`).run(GRUPO, EM, EM);
  db.prepare(`INSERT INTO conversa_canais (conversa_whatsapp_id, canal_id, participa, observa, primeira_vez_em, ultima_vez_em)
    VALUES ('g', 'cn', 1, 1, ?, ?)`).run(EM, EM);
  const contato = repo.acharOuCriarContato(db, 'e', '5565991112222', { nome: 'Carlos' });
  const atendimento = repo.criarConversa(db, { empresaId: 'e', canalId: 'cn', contatoId: contato.id, setorId: 's' });
  db.prepare("UPDATE conversas SET conversa_whatsapp_id = 'g' WHERE id = ?").run(atendimento);
  return { db, atendimento, registro: new RegistroGrupos({ db }) };
}

function observacao(id, telefone = '5565991112222') {
  return { grupoRef: GRUPO, idProvedor: `${GRUPO}_${id}`, idFinal: id, propria: false,
    autor: `${telefone}@c.us`, autorNome: 'Carlos', tipo: 'texto', texto: `Mensagem ${id}`, em: EM, via: 'evento' };
}

test('mensagem recebida entra uma vez no único atendimento aberto do participante', () => {
  const { db, atendimento, registro } = cenario();
  const primeira = registro.registrar('cn', observacao('A1'));
  assert.deepEqual(primeira.associacao, { estado: 'automatica', atendimentoId: atendimento });
  registro.registrar('cn', observacao('A1'));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM conversa_itens WHERE conversa_mensagem_id = ?').get(primeira.conversaMensagemId).n, 1);
  assert.deepEqual(db.prepare('SELECT atendimento_id, associacao FROM conversa_mensagens WHERE id = ?').get(primeira.conversaMensagemId),
    { atendimento_id: atendimento, associacao: 'automatica' });
  assert.equal(db.prepare('SELECT nao_lidas FROM conversas WHERE id = ?').get(atendimento).nao_lidas, 1);
});

test('participante sem atendimento permanece pendente e não contamina outra linha do tempo', () => {
  const { db, registro } = cenario();
  const r = registro.registrar('cn', observacao('A2', '5565988887777'));
  assert.deepEqual(r.associacao, { estado: 'pendente', candidatos: [] });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM conversa_itens WHERE conversa_mensagem_id = ?').get(r.conversaMensagemId).n, 0);
  assert.deepEqual(db.prepare('SELECT atendimento_id, associacao FROM conversa_mensagens WHERE id = ?').get(r.conversaMensagemId),
    { atendimento_id: null, associacao: 'pendente' });
});

test('abertura explícita revalida grupo, participante, setor e canal antes de criar', () => {
  const { db } = cenario();
  db.prepare("INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES ('u', 'Usuário', '5565990001111', ?, ?)").run(EM, EM);
  db.prepare("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES ('mb', 'e', 'u', 'atendente', ?, ?)").run(EM, EM);
  db.prepare("INSERT INTO grupo_autorizacoes (conversa_whatsapp_id, empresa_id, usuario_id, pode_ver, pode_enviar, concedida_em) VALUES ('g', 'e', 'u', 1, 1, ?)").run(EM);
  db.prepare("INSERT INTO grupo_setores (conversa_whatsapp_id, empresa_id, setor_id, incluido_em) VALUES ('g', 'e', 's', ?)").run(EM);
  db.prepare("INSERT INTO grupo_participantes (id, conversa_whatsapp_id, telefone, nome, primeira_vez_em, ultima_vez_em) VALUES ('p', 'g', '5565988887777', 'Bianca', ?, ?)").run(EM, EM);
  const r = associacao.abrir(db, { empresaId: 'e', usuarioId: 'u' }, 'g', { participanteId: 'p', setorId: 's', canalId: 'cn' });
  assert.equal(r.estado, 'criado');
  assert.equal(db.prepare('SELECT conversa_whatsapp_id FROM conversas WHERE id = ?').get(r.atendimentoId).conversa_whatsapp_id, 'g');
  assert.equal(associacao.abrir(db, { empresaId: 'e', usuarioId: 'u' }, 'g', { participanteId: 'p', setorId: 's', canalId: 'cn' }).estado, 'existente');
  assert.throws(() => associacao.abrir(db, { empresaId: 'e', usuarioId: 'u' }, 'g', { participanteId: 'p', setorId: 'fora', canalId: 'cn' }));
});

test('resposta da Central sai no grupo e exige autorização de envio naquele número', () => {
  const { db, atendimento } = cenario();
  db.prepare("INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES ('u', 'Atendente', '5565990001111', ?, ?)").run(EM, EM);
  db.prepare("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES ('mb', 'e', 'u', 'atendente', ?, ?)").run(EM, EM);
  db.prepare("INSERT INTO setor_membros (setor_id, usuario_id) VALUES ('s', 'u')").run();
  db.prepare("INSERT INTO grupo_autorizacoes (conversa_whatsapp_id, empresa_id, usuario_id, pode_ver, pode_enviar, concedida_em) VALUES ('g', 'e', 'u', 1, 1, ?)").run(EM);
  db.prepare("UPDATE conversas SET responsavel_id = 'u' WHERE id = ?").run(atendimento);
  const servico = new Atendimento({ db, despachante: { acordar() {} } });
  const acesso = { empresaId: 'e', usuarioId: 'u', veTudo: true };
  servico.responder(acesso, atendimento, 'Resposta no grupo');
  assert.deepEqual(db.prepare('SELECT destino, origem FROM mensagens ORDER BY criada_em DESC, rowid DESC LIMIT 1').get(),
    { destino: GRUPO, origem: 'atendimento' });
  db.prepare("UPDATE grupo_autorizacoes SET pode_enviar = 0 WHERE conversa_whatsapp_id = 'g' AND usuario_id = 'u'").run();
  assert.throws(() => servico.responder(acesso, atendimento, 'Não pode sair'), /autorização/);
});

test('visibilidade do atendimento exige autorização do grupo inclusive para supervisor e é revogada imediatamente', () => {
  const { db, atendimento } = cenario();
  db.prepare("INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES ('u', 'Usuário', '5565990001111', ?, ?)").run(EM, EM);
  db.prepare("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES ('mb', 'e', 'u', 'supervisor', ?, ?)").run(EM, EM);
  const servico = new Atendimento({ db });
  const acesso = { empresaId: 'e', usuarioId: 'u', veTudo: true };
  const visiveis = () => { const p = {}; const filtro = servico.filtroVisivel(acesso, p); return db.prepare(`SELECT cv.id FROM conversas cv WHERE ${filtro}`).all(p); };
  assert.throws(() => servico.conversa(acesso, atendimento));
  assert.deepEqual(visiveis(), []);
  db.prepare("INSERT INTO grupo_autorizacoes (conversa_whatsapp_id, empresa_id, usuario_id, pode_ver, concedida_em) VALUES ('g', 'e', 'u', 1, ?)").run(EM);
  assert.equal(servico.conversa(acesso, atendimento).id, atendimento);
  assert.deepEqual(visiveis(), [{ id: atendimento }]);
  db.prepare("UPDATE grupo_autorizacoes SET revogada_em = ? WHERE conversa_whatsapp_id = 'g' AND usuario_id = 'u'").run(EM);
  assert.throws(() => servico.conversa(acesso, atendimento));
  assert.deepEqual(visiveis(), []);
  db.close();
});

test('envio da Central vincula a mensagem de grupo ao item existente sem duplicar', () => {
  const { db, atendimento, registro } = cenario();
  const repoMensagens = require('../backend/mensagens/repositorio');
  const m = repoMensagens.criar(db, { empresaId: 'e', canalId: 'cn', origem: 'atendimento', destino: GRUPO, conteudo: 'Resposta', tipo: 'texto' });
  const item = repo.adicionarItem(db, atendimento, { categoria: 'mensagem', direcao: 'saida', autor: { tipo: 'sistema', nome: 'IA Talk' }, tipo: 'texto', texto: 'Resposta', mensagemId: m.id });
  db.prepare('UPDATE mensagens SET id_provedor = ? WHERE id = ?').run(`true_${GRUPO}_ENVIO001`, m.id);
  const r = registro.registrarEnvioCentral('cn', m.id);
  assert.equal(db.prepare('SELECT conversa_mensagem_id FROM conversa_itens WHERE id = ?').get(item.id).conversa_mensagem_id, r.conversaMensagemId);
  assert.deepEqual(db.prepare('SELECT atendimento_id, associacao FROM conversa_mensagens WHERE id = ?').get(r.conversaMensagemId), { atendimento_id: atendimento, associacao: 'automatica' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM conversa_itens WHERE conversa_id = ? AND mensagem_id = ?').get(atendimento, m.id).n, 1);
  db.close();
});

test('possível duplicata observada em outro número aguarda decisão sem duplicar o atendimento', () => {
  const { db, atendimento, registro } = cenario();
  db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, criado_em, atualizado_em)
    VALUES ('cn2', 'e', 'Outro', '5565999990001', 'wweb', 'conectado', ?, 1, 'ss2', ?, ?)`).run(EM, EM, EM);
  db.prepare("INSERT INTO conversa_canais (conversa_whatsapp_id, canal_id, participa, observa, primeira_vez_em, ultima_vez_em) VALUES ('g', 'cn2', 1, 1, ?, ?)").run(EM, EM);
  const o = { ...observacao('DUPLIC01'), idProvedor: `false_${GRUPO}_DUPLIC01_5565991112222@c.us` };
  assert.equal(registro.registrar('cn', o).associacao.estado, 'automatica');
  const r = registro.registrar('cn2', o);
  assert.equal(r.associacao.estado, 'ambigua');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM conversa_itens WHERE conversa_id = ? AND conversa_mensagem_id IS NOT NULL').get(atendimento).n, 1);
  assert.equal(db.prepare('SELECT nao_lidas FROM conversas WHERE id = ?').get(atendimento).nao_lidas, 1);
  db.close();
});

test('leitura por item preserva contadores ao mover e desassociar mensagens', () => {
  const { db, atendimento, registro } = cenario();
  db.prepare("INSERT INTO usuarios (id, nome, telefone, criado_em, atualizado_em) VALUES ('u', 'Atendente', '5565990001111', ?, ?)").run(EM, EM);
  db.prepare("INSERT INTO membros (id, empresa_id, usuario_id, papel, criado_em, atualizado_em) VALUES ('mb', 'e', 'u', 'atendente', ?, ?)").run(EM, EM);
  db.prepare("INSERT INTO grupo_autorizacoes (conversa_whatsapp_id, empresa_id, usuario_id, pode_ver, concedida_em) VALUES ('g', 'e', 'u', 1, ?)").run(EM);
  const outroContato = repo.acharOuCriarContato(db, 'e', '5565988887777');
  const outro = repo.criarConversa(db, { empresaId: 'e', canalId: 'cn', contatoId: outroContato.id, setorId: 's' });
  db.prepare("UPDATE conversas SET conversa_whatsapp_id = 'g' WHERE id = ?").run(outro);
  const grupo = require('../backend/grupos-corporativos');
  const ctx = { empresaId: 'e', usuarioId: 'u' };
  const r = registro.registrar('cn', observacao('READ001'));
  grupo.corrigirAssociacao(db, ctx, 'g', r.conversaMensagemId, outro);
  const n = id => db.prepare('SELECT nao_lidas FROM conversas WHERE id = ?').get(id).nao_lidas;
  assert.deepEqual([n(atendimento), n(outro)], [0, 1]);
  grupo.corrigirAssociacao(db, ctx, 'g', r.conversaMensagemId, null);
  assert.deepEqual([n(atendimento), n(outro)], [0, 0]);
  const r2 = registro.registrar('cn', observacao('READ002'));
  const servico = new Atendimento({ db });
  servico.marcarLida({ empresaId: 'e', usuarioId: 'u', veTudo: true }, atendimento);
  grupo.corrigirAssociacao(db, ctx, 'g', r2.conversaMensagemId, outro);
  assert.deepEqual([n(atendimento), n(outro)], [0, 0]);
  const r3 = registro.registrar('cn', observacao('READ003'));
  db.prepare('UPDATE conversa_itens SET grupo_nao_lida = NULL WHERE conversa_mensagem_id = ?').run(r3.conversaMensagemId);
  assert.throws(() => grupo.corrigirAssociacao(db, ctx, 'g', r3.conversaMensagemId, outro), /Marque o atendimento/);
  assert.deepEqual([n(atendimento), n(outro)], [1, 0]);
  servico.marcarLida({ empresaId: 'e', usuarioId: 'u', veTudo: true }, atendimento);
  grupo.corrigirAssociacao(db, ctx, 'g', r3.conversaMensagemId, outro);
  assert.deepEqual([n(atendimento), n(outro)], [0, 0]);
  db.close();
});
