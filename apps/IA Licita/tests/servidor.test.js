'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { abrirBanco } = require('../backend/database');
const { criarAplicacao } = require('../backend/servidor');

function ouvirEfemera(app) {
  return new Promise((resolve) => {
    const srv = http.createServer(app);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({ srv, base: `http://127.0.0.1:${addr.port}` });
    });
  });
}

test('SQLite WAL + /api/saude + bloqueio 401 + isolamento multiempresa (404)', async () => {
  const db = abrirBanco(':memory:');
  const app = criarAplicacao({ db });
  const { srv, base } = await ouvirEfemera(app);
  const devAnterior = process.env.IA_LICITA_DEV_AUTH;

  try {
    delete process.env.IA_LICITA_DEV_AUTH;
    const rSaude = await fetch(`${base}/app/ia-licita/api/saude`);
    assert.equal(rSaude.status, 200);
    const jSaude = await rSaude.json();
    assert.equal(jSaude.status, 'ok');
    assert.equal(jSaude.servico, 'IAHub-Licita');
    assert.equal(jSaude.banco, 'ok');

    const rSemSessao = await fetch(`${base}/app/ia-licita/api/perfis`);
    assert.equal(rSemSessao.status, 401);

    // Testa CRUD + isolamento entre emp_a e emp_b usando banco SQLite real
    process.env.IA_LICITA_DEV_AUTH = '1';
    const rCriar = await fetch(`${base}/app/ia-licita/api/perfis`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-dev-empresa': 'emp_a', 'x-dev-papel': 'admin' },
      body: JSON.stringify({
        nome: 'Sustentação Protheus Nacional',
        regras_lexicas: { obrigatorios: ['protheus'], desejaveis: [], exclusoes: [], score_minimo_ia: 10 },
      }),
    });
    assert.equal(rCriar.status, 201);
    const criado = await rCriar.json();
    assert.ok(criado.item.id.startsWith('prf_'));

    const rListarA = await fetch(`${base}/app/ia-licita/api/perfis`, {
      headers: { 'x-dev-empresa': 'emp_a' },
    });
    const listaA = await rListarA.json();
    assert.equal(listaA.itens.length, 1);

    const rListarB = await fetch(`${base}/app/ia-licita/api/perfis`, {
      headers: { 'x-dev-empresa': 'emp_b' },
    });
    const listaB = await rListarB.json();
    // Na primeira entrada de emp_b, os 2 perfis padrão (TOTVS Protheus e SoftExpert) são pré-cadastrados automaticamente
    assert.equal(listaB.itens.length, 2);
    assert.ok(listaB.itens.some((p) => p.nome === 'TOTVS Protheus'));
    assert.ok(listaB.itens.some((p) => p.nome.includes('SoftExpert')));
    // E o perfil criado por emp_a NÃO aparece em emp_b
    assert.equal(listaB.itens.some((p) => p.id === criado.item.id), false);

    // Se emp_b excluir os 2 perfis, não devem ser recriados na próxima listagem
    for (const p of listaB.itens) {
      await fetch(`${base}/app/ia-licita/api/perfis/${p.id}`, {
        method: 'DELETE',
        headers: { 'x-dev-empresa': 'emp_b', 'x-dev-papel': 'admin' },
      });
    }
    const rListarB2 = await fetch(`${base}/app/ia-licita/api/perfis`, {
      headers: { 'x-dev-empresa': 'emp_b' },
    });
    const listaB2 = await rListarB2.json();
    assert.equal(listaB2.itens.length, 0);

    // Tentativa de emp_b alterar perfil de emp_a deve retornar 404 (nunca 403)
    const rCross = await fetch(`${base}/app/ia-licita/api/perfis/${criado.item.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-dev-empresa': 'emp_b', 'x-dev-papel': 'admin' },
      body: JSON.stringify({ ativo: false }),
    });
    assert.equal(rCross.status, 404);

    // Testa cookie de sessão com rotinas restritas e troca de empresa (multiusuário/multiempresa)
    delete process.env.IA_LICITA_DEV_AUTH;
    const { assinarSessaoCookie } = require('../backend/acesso/ticket-hub');
    const cookieVal = assinarSessaoCookie({
      empresa_id: 'emp_a',
      nome_empresa: 'Empresa A',
      usuario_id: 'usr_10',
      nome_usuario: 'Analista',
      papel: 'gestor',
      rotinas: ['licita-perfis'],
      empresas_disponiveis: [
        { id: 'emp_a', nome: 'Empresa A' },
        { id: 'emp_b', nome: 'Empresa B' },
      ],
    });
    const rPermitido = await fetch(`${base}/app/ia-licita/api/perfis`, {
      headers: { Cookie: `licita.sid=${encodeURIComponent(cookieVal)}` },
    });
    assert.equal(rPermitido.status, 200);

    const rSemRotina = await fetch(`${base}/app/ia-licita/api/fontes`, {
      headers: { Cookie: `licita.sid=${encodeURIComponent(cookieVal)}` },
    });
    assert.equal(rSemRotina.status, 403);

    const rTrocaEmpresa = await fetch(`${base}/app/ia-licita/api/sessao/empresa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `licita.sid=${encodeURIComponent(cookieVal)}` },
      body: JSON.stringify({ empresa_id: 'emp_b' }),
    });
    assert.equal(rTrocaEmpresa.status, 200);
    const jTroca = await rTrocaEmpresa.json();
    assert.equal(jTroca.sessao.empresa_id, 'emp_b');
  } finally {
    if (devAnterior === undefined) delete process.env.IA_LICITA_DEV_AUTH;
    else process.env.IA_LICITA_DEV_AUTH = devAnterior;
    srv.close();
    db.close();
  }
});
