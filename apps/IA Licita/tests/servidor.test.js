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
      // Formato atual do ticket do IAHub: cada empresa leva as rotinas do usuário nela.
      empresas_disponiveis: [
        { id: 'emp_a', nome: 'Empresa A', rotinas: ['licita-perfis'] },
        { id: 'emp_b', nome: 'Empresa B', rotinas: ['licita-perfis'] },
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

test('Segmentos CRUD + seed padrão + fonte com segmento + isolamento 404', async () => {
  const db = abrirBanco(':memory:');
  const app = criarAplicacao({ db });
  const { srv, base } = await ouvirEfemera(app);
  const devAnterior = process.env.IA_LICITA_DEV_AUTH;

  try {
    process.env.IA_LICITA_DEV_AUTH = '1';
    const headersA = { 'Content-Type': 'application/json', 'x-dev-empresa': 'emp_seg_a', 'x-dev-papel': 'admin' };
    const headersB = { 'Content-Type': 'application/json', 'x-dev-empresa': 'emp_seg_b', 'x-dev-papel': 'admin' };

    const rList = await fetch(`${base}/app/ia-licita/api/segmentos`, { headers: headersA });
    assert.equal(rList.status, 200);
    const jList = await rList.json();
    const nomes = (jList.itens || []).map((s) => s.nome);
    assert.ok(nomes.includes('Sistema S'));
    assert.ok(nomes.includes('Agro'));

    const rCriarSeg = await fetch(`${base}/app/ia-licita/api/segmentos`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({ nome: 'Saúde Privada', descricao: 'Hospitais e clínicas' }),
    });
    assert.equal(rCriarSeg.status, 201);
    const jSeg = await rCriarSeg.json();
    assert.equal(jSeg.item.nome, 'Saúde Privada');

    const rDelOutro = await fetch(`${base}/app/ia-licita/api/segmentos/${jSeg.item.id}`, {
      method: 'DELETE',
      headers: headersB,
    });
    assert.equal(rDelOutro.status, 404);

    const rCriarFonte = await fetch(`${base}/app/ia-licita/api/fontes`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({
        codigo: 'agro_teste_mt',
        nome: 'Cooperativa Agro MT',
        tipo: 'api',
        segmento: 'Agro',
        entidade: 'Sistema S — Serviços',
        regiao: 'Centro-Oeste',
        uf: 'MT',
        config: { base_url: 'https://exemplo.agro.br/api' },
      }),
    });
    assert.equal(rCriarFonte.status, 201);
    const jFonte = await rCriarFonte.json();
    assert.equal(jFonte.item.segmento, 'Agro');

    const rDelA = await fetch(`${base}/app/ia-licita/api/segmentos/${jSeg.item.id}`, {
      method: 'DELETE',
      headers: headersA,
    });
    assert.equal(rDelA.status, 200);

    db.prepare("INSERT INTO source_execution_logs (id, source_id, status, lidos, novos, erro_resumo) VALUES ('log_t1', ?, 'ok', 12, 5, NULL)").run(jFonte.item.id);
    db.prepare("INSERT INTO source_execution_logs (id, source_id, status, lidos, novos, erro_resumo) VALUES ('log_t2', ?, 'erro', 0, 0, 'Timeout teste')").run(jFonte.item.id);
    const rLogs = await fetch(`${base}/app/ia-licita/api/fontes/logs`, { headers: headersA });
    assert.equal(rLogs.status, 200);
    const jLogs = await rLogs.json();
    assert.equal(jLogs.resumo.total, 2);
    assert.equal(jLogs.resumo.ok, 1);
    assert.equal(jLogs.resumo.erro, 1);
    assert.equal(jLogs.resumo.taxa_sucesso, 50);

    // Filtro de período do Histórico de Coletas (de/até em UTC; formato inválido é ignorado).
    const logsPeriodo = async (qs) => (await (await fetch(`${base}/app/ia-licita/api/fontes/logs?${qs}`, { headers: headersA })).json());
    assert.equal((await logsPeriodo('de=2000-01-01%2000:00:00')).itens.length, 2);
    assert.equal((await logsPeriodo('de=2999-01-01%2000:00:00')).itens.length, 0);
    assert.equal((await logsPeriodo('de=2999-01-01%2000:00:00')).resumo.total, 0);
    assert.equal((await logsPeriodo('ate=2000-01-01')).itens.length, 0);
    assert.equal((await logsPeriodo('de=ontem%27%20OR%201=1')).itens.length, 2);

    // Filtro por fonte na Triagem (/matches?source_id=...), sempre dentro da empresa da sessão.
    const outraFonte = db.prepare('SELECT id FROM sources WHERE id != ? LIMIT 1').get(jFonte.item.id);
    assert.ok(outraFonte, 'precisa de uma segunda fonte cadastrada para o teste');
    db.prepare("INSERT INTO capture_profiles (id, empresa_id, nome) VALUES ('prf_fonte_t', 'emp_seg_a', 'Perfil teste fonte')").run();
    const inserirEdital = db.prepare(
      "INSERT INTO tenders (id, source_id, canonical_hash, razao_social_orgao, numero_processo, objeto, objeto_normalizado) VALUES (?, ?, ?, 'Órgão Teste', ?, 'Objeto teste', 'objeto teste')"
    );
    inserirEdital.run('edt_fonte_1', jFonte.item.id, 'hash_fonte_1', '001');
    inserirEdital.run('edt_fonte_2', outraFonte.id, 'hash_fonte_2', '002');
    db.prepare("INSERT INTO profile_matches (id, empresa_id, tender_id, profile_id, status) VALUES ('mtc_fonte_1', 'emp_seg_a', 'edt_fonte_1', 'prf_fonte_t', 'pendente_ia')").run();
    db.prepare("INSERT INTO profile_matches (id, empresa_id, tender_id, profile_id, status) VALUES ('mtc_fonte_2', 'emp_seg_a', 'edt_fonte_2', 'prf_fonte_t', 'pendente_ia')").run();
    const matchesDe = async (qs, headers = headersA) => (await (await fetch(`${base}/app/ia-licita/api/matches?${qs}`, { headers })).json()).itens;
    assert.equal((await matchesDe('')).length, 2);
    const soDaFonte = await matchesDe(`source_id=${encodeURIComponent(jFonte.item.id)}`);
    assert.equal(soDaFonte.length, 1);
    assert.equal(soDaFonte[0].id, 'mtc_fonte_1');
    assert.equal(soDaFonte[0].fonte_id, jFonte.item.id);
    assert.equal((await matchesDe(`source_id=${encodeURIComponent(jFonte.item.id)}`, headersB)).length, 0);

    const rEditaisLog = await fetch(`${base}/app/ia-licita/api/fontes/logs/log_t1/editais`, { headers: headersA });
    assert.equal(rEditaisLog.status, 200);
    const jEditaisLog = await rEditaisLog.json();
    assert.equal(jEditaisLog.log.id, 'log_t1');
    assert.ok(Array.isArray(jEditaisLog.itens));

    const rSimularLimpeza = await fetch(`${base}/app/ia-licita/api/fontes/limpar`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({ modo: 'tudo', incluir_logs: true, simular: true }),
    });
    assert.equal(rSimularLimpeza.status, 200);
    const jSim = await rSimularLimpeza.json();
    assert.equal(jSim.logs_removidos, 2);

    const rExecLimpeza = await fetch(`${base}/app/ia-licita/api/fontes/limpar`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({ modo: 'tudo', incluir_logs: true, simular: false }),
    });
    assert.equal(rExecLimpeza.status, 200);
    const jExec = await rExecLimpeza.json();
    assert.equal(jExec.logs_removidos, 2);
  } finally {
    if (devAnterior === undefined) delete process.env.IA_LICITA_DEV_AUTH;
    else process.env.IA_LICITA_DEV_AUTH = devAnterior;
    srv.close();
    db.close();
  }
});
