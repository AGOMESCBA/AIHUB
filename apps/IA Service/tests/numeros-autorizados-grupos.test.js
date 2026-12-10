'use strict';
// Aba Grupos no cadastro de Números Autorizados (2026-12-09): a pessoa escolhe
// os grupos no próprio cadastro, sem passar pela tela de Grupos de Usuários.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const database = require('../backend/database');
const db = new Database(':memory:');
db.exec(require('../backend/database/migrations').find(m => m.version === 90).sql);
database.getDB = () => db;
const listas = require('../backend/services/listas-destinatarios-service');
const numeros = require('../../IAHUB/backend/platform-numeros-ia-service');
const presenca = require('../backend/services/presenca-service');

const ATIVO = (id, nome) => ({ id, nome, numero: '55659999' + id.length + '0000', situacao: 'ativo', liberado: true });
function grupoIds(empresa, pessoa) { return (listas.gruposPorPessoa(empresa)[pessoa] || []).map(g => g.nome).sort(); }

test('definirGruposDaPessoa troca só as participações da pessoa e respeita empresa e limite', () => {
  const original = numeros.listar, emp = 15001;
  numeros.listar = e => e === emp ? [ATIVO('p1', 'Ana'), ATIVO('p2', 'Bia')] : [ATIVO('p9', 'Outra')];
  try {
    const a = listas.salvar(emp, null, { nome: 'Suporte', descricao: '', ativa: true, membros: ['p1', 'p2'] });
    const b = listas.salvar(emp, null, { nome: 'Gestão', descricao: '', ativa: false, membros: [] });
    const outra = listas.salvar(15002, null, { nome: 'Fora', descricao: '', ativa: true, membros: ['p9'] });

    assert.deepEqual(listas.definirGruposDaPessoa(emp, 'p1', [b.id]).map(g => g.nome), ['Gestão']);
    assert.deepEqual(grupoIds(emp, 'p1'), ['Gestão']);
    assert.deepEqual(grupoIds(emp, 'p2'), ['Suporte'], 'Bia continua no Suporte');
    assert.deepEqual(listas.definirGruposDaPessoa(emp, 'p1', []), []);
    assert.deepEqual(grupoIds(emp, 'p2'), ['Suporte']);

    assert.throws(() => listas.definirGruposDaPessoa(emp, 'p1', [outra.id]), /desta empresa/);
    assert.throws(() => listas.definirGruposDaPessoa(emp, 'p1', [a.id, a.id]), /inválidos/);
    assert.throws(() => listas.definirGruposDaPessoa(emp, 'p1', ['1']), /inválidos/);
    assert.deepEqual(grupoIds(15002, 'p9'), ['Fora'], 'outra empresa não muda');

    // Grupo cheio: recusa quem entra, mas não quem já está nele.
    const ins = db.prepare('INSERT INTO svc_listas_destinatarios_membros (empresa_id,lista_id,identidade_id) VALUES (?,?,?)');
    for (let i = 0; i < 99; i++) ins.run(emp, a.id, `x${i}`);
    assert.throws(() => listas.definirGruposDaPessoa(emp, 'p1', [a.id]), /já tem 100 usuários/);
    assert.throws(() => listas.conferirGruposDaPessoa(emp, null, [a.id]), /já tem 100 usuários/);
    assert.deepEqual(listas.definirGruposDaPessoa(emp, 'p2', [a.id, b.id]).map(g => g.nome).sort(), ['Gestão', 'Suporte']);
  } finally { numeros.listar = original; }
});

function rotas() {
  const r = new Map(), app = {};
  for (const m of ['get', 'post', 'put', 'delete']) app[m] = (url, ...hs) => r.set(`${m} ${url}`, hs[hs.length - 1]);
  require('../backend/routes/numeros-autorizados-routes').registrar(app);
  return r;
}
function chamar(handler, body, empresa) {
  return new Promise(resolve => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(d) { resolve({ status: this.statusCode, body: d }); } };
    handler({ body, svcEmpresaId: empresa, session: { user_id: 1 } }, res);
  });
}

test('POST de Números Autorizados grava grupos quando enviados, inclusive para número inativo', async () => {
  const emp = 15010, orig = { listar: numeros.listar, salvar: numeros.salvar, aud: presenca.registrarAuditoria };
  const pessoas = { p1: { ...ATIVO('p1', 'Ana'), idSoftexpert: '' } };
  const auditoria = [];
  numeros.listar = e => e === emp ? Object.values(pessoas) : [];
  numeros.salvar = (e, d) => { if (d.liberado === false) pessoas[d.id] = { ...pessoas[d.id], situacao: 'inativo', liberado: false }; return { id: d.id, criado: false }; };
  presenca.registrarAuditoria = a => auditoria.push(a);
  try {
    const g = listas.salvar(emp, null, { nome: 'Suporte', descricao: '', ativa: true, membros: [] });
    const post = rotas().get('post /api/ia-service/numeros-autorizados');
    const base = { id: 'p1', nome: 'Ana', numero: '5565999990000', idSoftexpert: '10', liberado: true };

    let r = await chamar(post, { ...base, grupos: [g.id] }, emp);
    assert.equal(r.status, 200);
    assert.deepEqual(grupoIds(emp, 'p1'), ['Suporte']);
    assert.ok(auditoria.some(a => a.acao === 'numero_autorizado_grupos'));

    r = await chamar(post, base, emp);
    assert.deepEqual(grupoIds(emp, 'p1'), ['Suporte'], 'sem o campo grupos nada muda');

    r = await chamar(post, { ...base, grupos: [9999] }, emp);
    assert.equal(r.status, 400, 'grupo de fora é recusado antes de salvar o número');

    r = await chamar(post, { ...base, liberado: false, grupos: [] }, emp);
    assert.equal(r.status, 200);
    assert.equal(r.body.gruposMantidos, undefined);
    assert.deepEqual(grupoIds(emp, 'p1'), [], 'inativo também atualiza os grupos enviados');

    const opcoes = rotas().get('get /api/ia-service/numeros-autorizados/opcoes');
    assert.ok(opcoes, 'rota de opções existe');
  } finally { numeros.listar = orig.listar; numeros.salvar = orig.salvar; presenca.registrarAuditoria = orig.aud; }
});

test('aba Grupos do cadastro marca os grupos atuais e envia a escolha ao salvar', async () => {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const html = fs.readFileSync(path.join(__dirname, '../frontend/numeros-autorizados.html'));
    const pessoa = { id: 'ana', nome: 'Ana', numero: '5565999999999', situacao: 'ativo', liberado: true, ativoCadastro: true, idSoftexpert: '10', papel: 'analista', preAnaliseAutomatica: true, outrosSistemas: [], grupos: [{ id: 1, nome: 'Suporte', ativa: true }] };
    const grupos = [{ id: 1, nome: 'Suporte', ativa: true, membros: 3 }, { id: 2, nome: 'Gestão', ativa: false, membros: 0 }];
    let corpo;
    const arq = p => fs.readFileSync(path.join(__dirname, '../frontend', p));
    await page.route('**/*', route => {
      const u = new URL(route.request().url());
      if (u.pathname === '/numeros-autorizados.html') return route.fulfill({ contentType: 'text/html', body: html });
      if (u.pathname === '/iaservice/assets/grade-agrupamento.js') return route.fulfill({ contentType: 'text/javascript', body: arq('j2a/assets/grade-agrupamento.js') });
      if (u.pathname === '/vendor/tabulator/tabulator.min.js') return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(__dirname, '../../IA Talk/frontend/vendor/tabulator/tabulator.min.js')) });
      if (u.pathname === '/api/ia-service/numeros-autorizados/opcoes') return route.fulfill({ json: { empresa: { id: 1, nome: 'X' }, linkAcesso: '/j', tecnicos: [], usuarios: [], grupos } });
      if (u.pathname === '/api/ia-service/numeros-autorizados') {
        if (route.request().method() === 'POST') { corpo = route.request().postDataJSON(); return route.fulfill({ json: { id: 'ana', criado: false } }); }
        return route.fulfill({ json: [pessoa] });
      }
      return route.fulfill({ status: 200, body: '' });
    });
    await page.goto('https://test.invalid/numeros-autorizados.html');
    await page.locator('[data-editar="ana"]').click();
    await page.getByRole('tab', { name: /Grupos/ }).click();
    await page.getByText('Gestão (desligado)').waitFor();
    assert.equal(await page.getByRole('checkbox', { name: /Suporte/ }).isChecked(), true);
    assert.equal(await page.getByRole('checkbox', { name: /Gestão/ }).isChecked(), false);
    assert.equal((await page.locator('#f-grupos-qtd').textContent()).trim(), '(1)');
    await page.getByRole('checkbox', { name: /Gestão/ }).check();
    await page.getByRole('checkbox', { name: /Suporte/ }).uncheck();
    await page.locator('#f-grupos-busca').fill('sup');
    assert.equal(await page.locator('#f-grupos label', { hasText: 'Gestão' }).isHidden(), true);
    await page.locator('#f-salvar').click();
    await page.getByText('Número salvo.').waitFor();
    assert.deepEqual(corpo.grupos, [2]);

    // Inativo: caixas continuam habilitadas e o campo grupos também vai ao servidor.
    await page.locator('[data-editar="ana"]').click();
    await page.getByRole('tab', { name: 'Acesso ao chat' }).click();
    await page.locator('#f-liberado').selectOption('false');
    await page.getByRole('tab', { name: /Grupos/ }).click();
    assert.equal(await page.getByRole('checkbox', { name: /Suporte/ }).isDisabled(), false);
    assert.equal(await page.locator('#f-grupos-aviso').isHidden(), true);
    await page.getByRole('checkbox', { name: /Suporte/ }).uncheck();
    await page.locator('#f-salvar').click();
    await page.getByText('Número salvo.').waitFor();
    assert.deepEqual(corpo.grupos, []);
  } finally { await browser.close(); }
});
