'use strict';

// 29/12 (produção, J2A Consultoria): o consultor disse "eu sou o Murilo aqui da J2A" por áudio, a transcrição
// escreveu "Murilo" e o cadastro é "Murillo". A busca de sempre (letra a letra) não achava e a conversa rodava.
// Aqui a busca é a real (radar-clientes-service) contra um SoftExpert falso que imita o LIKE do SQL Server.

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
process.env.SVC_DATA_CRYPTO_KEY = crypto.randomBytes(32).toString('hex');
const ia = require('../backend/services/jaade-entendimento-ia');
const clientes = require('../backend/services/radar-clientes-service');
const agente = require('../backend/services/agente-local-service');
const consultorSvc = require('../backend/services/jaade-consultor-whatsapp');
const { decryptSecret } = require('../backend/services/crypto-envelope');

const DEPARTAMENTOS = [
  { CDDEPARTMENT: '7', IDDEPARTMENT: '111', NMDEPARTMENT: 'J2A EMPRESA' },
  { CDDEPARTMENT: '65', IDDEPARTMENT: '222', NMDEPARTMENT: 'Caieira Ltda' },
];
let USUARIOS;
const pessoa = (cd, nome, dep) => ({ CDUSER: cd, IDUSER: cd, NMUSER: nome, DSUSEREMAIL: nome.split(' ')[0].toLowerCase() + '@x.com', IDPHONE: '', CDDEPARTMENT: dep });

// LIKE do SQL Server com COLLATE _CI_AI: sem acento e sem maiúscula; [%] e [_] são literais.
const sa = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const like = (valor, padrao) => new RegExp('^' + sa(padrao).replace(/\[(.)\]|([%_])|([^%_[])/g, (_m, lit, cur, ch) =>
  lit ? lit.replace(/[.*+?^${}()|\\]/g, '\\$&') : cur === '%' ? '.*' : cur === '_' ? '.' : ch.replace(/[.*+?^${}()|\\]/g, '\\$&')) + '$', 's').test(sa(valor));
let consultas;
function softexpertFalso(_e, _f, { sql, params }) {
  consultas.push({ sql, params });
  const deps = DEPARTAMENTOS.filter(d => Object.keys(params).filter(k => /^c\d$/.test(k)).every(k => like(d.NMDEPARTMENT, params[k]) || like(d.IDDEPARTMENT, params[k])));
  if (/COUNT\(DISTINCT/.test(sql)) return deps.map(d => ({ ...d, USUARIOS: USUARIOS.filter(u => u.CDDEPARTMENT === d.CDDEPARTMENT).length }));
  const comEmail = /DSUSEREMAIL COLLATE Latin1_General_CI_AI LIKE @u/.test(sql);
  return USUARIOS.filter(u => (!params.dept || u.CDDEPARTMENT === params.dept) && deps.some(d => d.CDDEPARTMENT === u.CDDEPARTMENT) &&
    Object.keys(params).filter(k => /^u\d$/.test(k)).every(k => like(u.NMUSER, params[k]) || (comEmail && like(u.DSUSEREMAIL, params[k]))))
    .map(u => ({ ...u, ...DEPARTAMENTOS.find(d => d.CDDEPARTMENT === u.CDDEPARTMENT) }));
}

let db, valores, respostas, saidas, n;
beforeEach((t) => {
  db = require('../backend/database').inicializarDB(':memory:');
  valores = { 'iatalk.jaade.abertura_consultor': true, 'iatalk.jaade.maquina_v2': true, 'iatalk.jaade.entendimento_ia': true };
  respostas = []; saidas = []; n = 0; consultas = [];
  USUARIOS = [pessoa('501', 'Murillo Carvalho', '7'), pessoa('502', 'João Souza', '7'), pessoa('444', 'Elson Silva', '65')];
  t.mock.method(require('../../IAHUB/backend/parametros/store'), 'valores', () => valores);
  t.mock.method(require('../backend/repositories/agente-local-repository'), 'listarFontes', () => [{ id: 'f', nome: 'SE', sistemaOrigem: 'softexpert', ativo: true }]);
  t.mock.method(require('../backend/services/jaade-talk-contatos'), 'localizarPorTelefone', async () => [{ CDUSER: '900' }]);
  t.mock.method(require('../backend/services/iatalk-envio-service'), 'encerrarSessaoConsultor', async () => ({}));
  t.mock.method(require('../backend/services/jaade-whatsapp-se'), 'intervalo', () => null);
  t.mock.method(clientes, 'buscar', async () => [{ cduser: '900', iduser: '9', solicitante: 'Carlos', cliente: 'J2A EMPRESA', cddepartment: '7', telefone: '' }]);
  t.mock.method(agente, 'executarSelectNaFonte', softexpertFalso);
  ia._definir({ modelo: async () => { const r = respostas.shift(); if (r instanceof Error) throw r; return JSON.stringify({ certeza: 'alta', comentario: '', ...r }); } });
});
afterEach(() => ia._definir());

const enviar = async (texto, entendeu, audio = true) => {
  if (entendeu) respostas.push(entendeu);
  const mensagem = audio ? { tipo: 'audio', texto: '', midia: { id: 'v', voz: true, mime: 'audio/ogg', disponivel: true, tamanho: 900 }, transcricao: { status: 'ok', texto } } : { tipo: 'texto', texto };
  await consultorSvc.tratarEvento({ empresa: 1, aplicacao: 'a', canal: 'c', evento: 'e' + (++n), consultor: { id: 'u1', nome: 'Carlos', telefone: '5565988887777' }, mensagem },
    { envioFn: async (_e, _c, _v, t) => saidas.push(t) });
  return saidas.at(-1);
};
const gravado = () => { const r = db.prepare('SELECT * FROM jaade_solicitacoes ORDER BY id DESC').get(); return { estado: r.estado, ...JSON.parse(decryptSecret(r.conteudo)) }; };
const AUDIO = 'Oi Jade, eu sou o Murilo aqui da J2A e quero abrir um chamado para um problema que a gente está tendo no formulário. Então, IGN não está sendo listado.';
const RELATO = 'a gente está tendo um problema no formulário. Então, IGN não está sendo listado.';

test('busca pelo som: Murilo acha Murillo, Tiago acha Thiago, Kelly acha Keli; nome diferente não acha', async () => {
  USUARIOS.push(pessoa('503', 'Thiago Ramos', '65'), pessoa('504', 'Keli Prado', '65'), pessoa('505', 'Rafael Lima', '65'));
  const nomes = async (t) => (await clientes.buscarUsuarioEmTodos(1, 'f', t)).map(p => p.solicitante);
  assert.deepEqual(await nomes('Murilo'), ['Murillo Carvalho']);
  assert.deepEqual(await nomes('murilo carvalho'), ['Murillo Carvalho']);
  assert.deepEqual(await nomes('Tiago'), ['Thiago Ramos']);
  assert.deepEqual(await nomes('Kelly'), ['Keli Prado']);
  assert.deepEqual(await nomes('Raphael'), ['Rafael Lima']);
  assert.deepEqual(await nomes('Marcelo'), []);
  assert.deepEqual(await nomes('Muriel'), []);
  assert.deepEqual((await clientes.buscarUsuariosDoDepartamento(1, 'f', '7', 'Murilo')).map(p => p.solicitante), ['Murillo Carvalho']);
  assert.deepEqual((await clientes.buscarPorClienteEUsuario(1, 'f', 'J2A', 'Murilo')).map(p => p.solicitante), ['Murillo Carvalho']);
  assert.deepEqual((await clientes.buscarDepartamentos(1, 'f', 'Kaieira')).map(d => d.cliente), ['Caieira Ltda']);
});

test('busca de sempre que acha não faz a consulta pelo som (nada muda no que já funcionava)', async () => {
  assert.deepEqual((await clientes.buscarUsuarioEmTodos(1, 'f', 'Murillo')).map(p => p.solicitante), ['Murillo Carvalho']);
  assert.equal(consultas.length, 1);
  assert.deepEqual(consultas[0].params, { u0: '%Murillo%' });
  assert.equal((await clientes.buscarDepartamentos(1, 'f', 'J2A')).length, 1);
  assert.equal(consultas.length, 2);
  // Pelo som o e-mail não conta e o padrão só tem letras (sem nada digitado indo cru ao SQL).
  await clientes.buscarUsuarioEmTodos(1, 'f', 'Murilo');
  assert.doesNotMatch(consultas.at(-1).sql, /DSUSEREMAIL COLLATE Latin1_General_CI_AI LIKE/);
  assert.deepEqual(consultas.at(-1).params, { u0: '%m%u%r%l%o%' });
});

test('conversa da produção (29/12): IA leu só "Murilo", sem cliente → acha Murillo e vai direto ao sistema', async () => {
  const r = await enviar(AUDIO, { acao: 'abrir', usuario: 'Murilo', relato: RELATO, comentario: 'Entendi o problema.' });
  assert.match(r, /Em qual \*sistema\*/);
  assert.doesNotMatch(r, /Não encontrei/);
  assert.equal(gravado().solicitante.nome, 'Murillo Carvalho');
  assert.equal(gravado().cliente, 'J2A EMPRESA');
  assert.match(await enviar('SoftExpert', { acao: 'responder', sistema: 'SoftExpert' }), /Confira os dados[\s\S]*J2A EMPRESA[\s\S]*Murillo Carvalho[\s\S]*SoftExpert[\s\S]*IGN não está sendo listado/);
  assert.equal(gravado().estado, 'rascunho');
  assert.match(await enviar('1', null, false), /chamado registrado/i);
  assert.equal(gravado().estado, 'confirmada');
});

test('IA leu cliente J2A e usuário Murilo (a frase nova do prompt): vai direto ao sistema', async () => {
  assert.match(await enviar(AUDIO, { acao: 'abrir', cliente: 'J2A', usuario: 'Murilo', relato: RELATO }), /Em qual \*sistema\*/);
  assert.equal(gravado().solicitante.nome, 'Murillo Carvalho');
});

test('"Murilo" por áudio na pergunta do solicitante acha Murillo', async () => {
  await enviar('quero abrir um chamado', { acao: 'abrir' }, false);
  await enviar('outro cliente', { acao: 'responder', opcao: 2 });
  assert.match(await enviar('J2A', { acao: 'responder', cliente: 'J2A' }), /solicitante\* na \*J2A EMPRESA\*/);
  assert.match(await enviar('Murilo', { acao: 'responder', usuario: 'Murilo' }), /^Em qual \*sistema\*/);
  assert.equal(gravado().solicitante.nome, 'Murillo Carvalho');
});

test('dois cadastros com o mesmo som: aí sim mostra a lista', async () => {
  USUARIOS.push(pessoa('506', 'Murilo Antunes', '65'));
  const r = await enviar(AUDIO, { acao: 'abrir', usuario: 'Murilo', relato: RELATO });
  assert.match(r, /1 - Murillo Carvalho \(J2A EMPRESA\)\n2 - Murilo Antunes \(Caieira Ltda\)|1 - Murilo Antunes \(Caieira Ltda\)\n2 - Murillo Carvalho \(J2A EMPRESA\)/);
});

test('sem a IA (regras de sempre): uma pessoa só continua aparecendo em lista, como antes', async () => {
  valores['iatalk.jaade.entendimento_ia'] = false;
  await enviar('/chamado', null, false);
  await enviar('2', null, false);
  const r = await enviar('Murilo', null, false);
  assert.match(r, /1 - Murillo Carvalho \(J2A EMPRESA\)/);
});
