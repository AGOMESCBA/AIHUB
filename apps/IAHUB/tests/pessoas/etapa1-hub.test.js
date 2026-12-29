'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { central } = require('../../backend/pessoas/central');
const { registrar } = require('../../backend/pessoas/rotas');
const { abrirDestino } = require('../../backend/pessoas/destino');
const json = require('../../backend/crud/usuarios-json');

function criarAmbiente() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iahub-etapa1-'));
  const arquivoUsuarios = path.join(dir, 'usuarios.json');
  const usuariosIniciais = [
    {
      id: 1,
      nome: 'Admin Teste',
      usuario: 'admin.teste',
      celular: '5511999990001',
      email: 'admin@teste.local',
      role: 'admin',
      empresas: 'all',
      ativo: true,
      senha_hash: '$2a$10$hashadminprotegidoxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
      criado_em: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 2,
      nome: 'Colaborador Exclusivo',
      usuario: 'colab.um',
      celular: '5511988881111',
      email: null,
      role: 'usuario',
      empresas: [1],
      ativo: true,
      erp_id: 'V001',
      erp_tipo: 'vendedor',
      campo_extra_legado: 'preservar-me',
      trocar_senha: false,
      senha_hash: '$2a$10$hashcolabprotegidoxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
      criado_em: '2026-01-02T00:00:00.000Z',
      atualizado_em: '2026-01-03T00:00:00.000Z',
    },
    {
      id: 3,
      nome: 'Colaborador Compartilhado',
      usuario: 'colab.dois',
      celular: '5511988882222',
      email: 'colab2@teste.local',
      role: 'usuario',
      empresas: [1, 2],
      ativo: true,
      senha_hash: '$2a$10$hashcompartilhadoxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
      criado_em: '2026-01-02T00:00:00.000Z',
    },
  ];
  fs.writeFileSync(arquivoUsuarios, JSON.stringify(usuariosIniciais, null, 2));

  const base = {
    empresa: '1',
    nome: 'Empresa Um',
    produtos: ['IAHub'],
    registros: [
      {
        empresa: '1',
        sistema: 'IAHub',
        entidade: 'usuarios',
        id: '2',
        versao: 1,
        ativo: true,
        nome: 'Colaborador Exclusivo',
        telefone: '5511988881111',
        tipos: ['Colaboradores'],
        campos: { Conta: { Perfil: 'usuario', Situação: 'Ativo', 'Papéis de plataforma': '—' } },
      },
      {
        empresa: '1',
        sistema: 'IAHub',
        entidade: 'usuarios',
        id: '3',
        versao: 1,
        ativo: true,
        nome: 'Colaborador Compartilhado',
        telefone: '5511988882222',
        tipos: ['Colaboradores'],
        campos: { Conta: { Perfil: 'usuario', Situação: 'Ativo', 'Papéis de plataforma': '—' } },
      },
      {
        empresa: '1',
        sistema: 'IAHub',
        entidade: 'platform_whatsapp_identities',
        id: '90',
        versao: 1,
        ativo: true,
        nome: 'Sem Conta IAHub',
        telefone: '5511977773333',
        tipos: ['Colaboradores'],
        campos: { Conta: { Perfil: 'Identidade da plataforma', Situação: 'Ativo', 'Papéis de plataforma': 'vendedor' } },
      },
    ],
  };

  const exclusivas = new Set(['1|IAHub|usuarios|2']);
  const db = abrirDestino(false);
  const srv = central(
    [{ base, indisponiveis: [], provas: new Map(), exclusivas }],
    null,
    db,
    { somenteImportados: true, arquivoUsuariosHub: arquivoUsuarios }
  );
  const sessao = {
    autor: 'IAHub #1',
    usuarioId: 1,
    sistema: 'ia-admin',
    escopos: new Map([['1', { total: true }]]),
  };
  return { dir, arquivoUsuarios, srv, sessao, limpar: () => { srv.fechar(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

function httpReq(port, method, reqPath, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers, agent: false }, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        let parsed = data;
        try { parsed = data ? JSON.parse(data) : null; } catch {}
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

test('Etapa 1 · produção nasce 100% desabilitada e habilita gradualmente só com IAHUB_PESSOAS_HABILITADO=1', async () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevHab = process.env.IAHUB_PESSOAS_HABILITADO;
  const prevOrigem = process.env.IAHUB_PESSOAS_ORIGEM_PUBLICA;
  delete process.env.IAHUB_PESSOAS_ORIGEM_PUBLICA;
  process.env.NODE_ENV = 'production';
  delete process.env.IAHUB_PESSOAS_HABILITADO;

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { authenticated: true, role: 'admin', user_id: 1, empresa_id: 1, system_code: 'ia-admin' };
    next();
  });
  registrar(app, { requireAuth: (_r, _s, n) => n(), requireAdmin: (_r, _s, n) => n() }, {
    verificar: () => true,
    servico: { executar: () => 42 },
  });

  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();

  try {
    const dispOff = await httpReq(port, 'GET', '/api/iahub/pessoas/disponivel');
    assert.equal(dispOff.status, 200);
    assert.deepEqual(dispOff.body, { habilitado: false });

    const apiOff = await httpReq(port, 'GET', '/api/iahub/pessoas');
    assert.equal(apiOff.status, 404);

    process.env.IAHUB_PESSOAS_HABILITADO = '1';
    const dispOn = await httpReq(port, 'GET', '/api/iahub/pessoas/disponivel');
    assert.equal(dispOn.status, 200);
    assert.deepEqual(dispOn.body, { habilitado: true });

    const apiOn = await httpReq(port, 'GET', '/api/iahub/pessoas');
    assert.equal(apiOn.status, 200);
    assert.equal(apiOn.body.empresa, '1');

    const publica = 'https://app.c3isystems.com.br';
    const postar = headers => httpReq(port, 'POST', '/api/iahub/pessoas', {
      'Content-Type':'application/json', 'X-IAHub-Pessoas':'1', ...headers
    }, {empresa:'1',acao:'Contar'});
    const proxy = {Origin:publica,'X-Forwarded-Host':'app.c3isystems.com.br'};
    assert.equal((await postar(proxy)).status,403);
    assert.equal((await postar({Origin:'http://127.0.0.1:'+port})).status,200);
    assert.equal((await postar({Host:'app.c3isystems.com.br',Origin:publica})).status,200);
    process.env.IAHUB_PESSOAS_ORIGEM_PUBLICA = publica;
    const postProxy = await postar(proxy);
    assert.equal(postProxy.status,200);
    assert.deepEqual(postProxy.body,{resultado:42});
    for (const headers of [
      {}, {Origin:'null'}, {Origin:'https://outro.invalid','Sec-Fetch-Site':'same-origin'},
      {Origin:'https://outro.invalid','X-Forwarded-Host':'outro.invalid'},
      {Origin:publica+':8443'}, {Origin:publica+'.invalid'}, {Origin:publica+'/'},
      {Origin:'http://app.c3isystems.com.br','X-Forwarded-Host':'app.c3isystems.com.br'},
      {Origin:publica,'Sec-Fetch-Site':'cross-site'}
    ]) assert.equal((await postar(headers)).status,403);
  } finally {
    await new Promise(r => server.close(r));
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevNodeEnv;
    if (prevOrigem === undefined) delete process.env.IAHUB_PESSOAS_ORIGEM_PUBLICA; else process.env.IAHUB_PESSOAS_ORIGEM_PUBLICA = prevOrigem;
    if (prevHab === undefined) delete process.env.IAHUB_PESSOAS_HABILITADO; else process.env.IAHUB_PESSOAS_HABILITADO = prevHab;
  }
});

test('Etapa 1 · IAHub completo: criação, atualização parcial, isolamento, concorrência e reversão', () => {
  const { arquivoUsuarios, srv, sessao, limpar } = criarAmbiente();
  try {
    const ini = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    srv.executar(sessao, {
      empresa: '1',
      acao: 'Importar seleção',
      corpo: { referencia: ini.referencia, sistema: 'IAHub', todos: true },
    });

    let dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    const chaveHub = dados.fase2.chaves.find(c => c.id === 'hub-contas');
    assert.equal(chaveHub.modo, 'antigo');
    assert.equal(chaveHub.gravacao, false);
    assert.equal(chaveHub.gravacaoHub, false);

    // Bloqueado enquanto Antigo / Desligada
    assert.throws(() => srv.executar(sessao, {
      empresa: '1',
      acao: 'Alterar gravação IAHub',
      corpo: { referencia: dados.referencia, id: 'hub-contas', ligada: true, confirmado: true },
    }), err => err.status === 403);

    // Liga Novo e gravação IAHub
    srv.executar(sessao, { empresa: '1', acao: 'Alterar chave', corpo: { referencia: dados.referencia, id: 'hub-contas', modo: 'novo' } });
    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    srv.executar(sessao, { empresa: '1', acao: 'Alterar gravação IAHub', corpo: { referencia: dados.referencia, id: 'hub-contas', ligada: true, confirmado: true } });

    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    const fichaExclusiva = dados.pessoas.find(p => p.contasHub[0]?.id === '2');
    const fichaCompartilhada = dados.pessoas.find(p => p.contasHub[0]?.id === '3');
    const fichaSemConta = dados.pessoas.find(p => p.nome === 'Sem Conta IAHub');

    // Conta compartilhada é bloqueada
    assert.throws(() => srv.executar(sessao, {
      empresa: '1',
      acao: 'Prévia de atualização IAHub',
      corpo: { referencia: dados.referencia, fichaId: fichaCompartilhada.id, patch: { nome: 'Outro' } },
    }), err => err.status === 409);

    // Atualização parcial preserva senha_hash, erp_id, trocar_senha e campo extra
    const prevUpd = srv.executar(sessao, {
      empresa: '1',
      acao: 'Prévia de atualização IAHub',
      corpo: { referencia: dados.referencia, fichaId: fichaExclusiva.id, patch: { nome: 'Colaborador Atualizado', email: 'novo@teste.local' } },
    });
    const confUpd = srv.executar(sessao, {
      empresa: '1',
      acao: 'Confirmar atualização IAHub',
      corpo: { referencia: dados.referencia, fichaId: fichaExclusiva.id, patch: { nome: 'Colaborador Atualizado', email: 'novo@teste.local' }, operacao: prevUpd.operacao, confirmado: true },
    });
    assert.equal(confUpd.estado, 'aplicada');
    assert.equal(confUpd.repetida, false);

    // Idempotência
    const repUpd = srv.executar(sessao, {
      empresa: '1',
      acao: 'Confirmar atualização IAHub',
      corpo: { referencia: dados.referencia, fichaId: fichaExclusiva.id, patch: { nome: 'Colaborador Atualizado', email: 'novo@teste.local' }, operacao: prevUpd.operacao, confirmado: true },
    });
    assert.equal(repUpd.repetida, true);

    const aposUpd = json.ler(arquivoUsuarios).lista.find(u => u.id === 2);
    assert.equal(aposUpd.nome, 'Colaborador Atualizado');
    assert.equal(aposUpd.email, 'novo@teste.local');
    assert.equal(aposUpd.senha_hash, '$2a$10$hashcolabprotegidoxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    assert.equal(aposUpd.erp_id, 'V001');
    assert.equal(aposUpd.campo_extra_legado, 'preservar-me');

    // Reversão
    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    const fichaParaReverter = dados.pessoas.find(p => p.contasHub[0]?.id === '2');
    assert.equal(fichaParaReverter.reverterHub, confUpd.operacao);
    const prevRev = srv.executar(sessao, {
      empresa: '1',
      acao: 'Prévia de reversão IAHub',
      corpo: { referencia: dados.referencia, fichaId: fichaParaReverter.id, retorno: confUpd.operacao },
    });
    const confRev = srv.executar(sessao, {
      empresa: '1',
      acao: 'Confirmar reversão IAHub',
      corpo: { referencia: dados.referencia, fichaId: fichaParaReverter.id, retorno: confUpd.operacao, operacao: prevRev.operacao, confirmado: true },
    });
    assert.equal(confRev.estado, 'aplicada');
    const aposRev = json.ler(arquivoUsuarios).lista.find(u => u.id === 2);
    assert.equal(aposRev.nome, 'Colaborador Exclusivo');
    assert.equal(aposRev.email, null);
    assert.equal(aposRev.atualizado_em, '2026-01-03T00:00:00.000Z');

    // Criação de nova conta (sem admin / escopo restrito à empresa)
    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    assert.throws(() => srv.executar(sessao, {
      empresa: '1',
      acao: 'Prévia de criação IAHub',
      corpo: { referencia: dados.referencia, fichaId: fichaSemConta.id, dados: { nome: 'Novo', usuario: 'novo.user', role: 'admin' } },
    }), err => err.status === 422);

    const prevCreate = srv.executar(sessao, {
      empresa: '1',
      acao: 'Prévia de criação IAHub',
      corpo: { referencia: dados.referencia, fichaId: fichaSemConta.id, dados: { nome: 'Sem Conta IAHub', usuario: 'sem.conta', celular: '5511977773333', email: 'sem@teste.local' } },
    });
    const confCreate = srv.executar(sessao, {
      empresa: '1',
      acao: 'Confirmar criação IAHub',
      corpo: { referencia: dados.referencia, fichaId: fichaSemConta.id, dados: { nome: 'Sem Conta IAHub', usuario: 'sem.conta', celular: '5511977773333', email: 'sem@teste.local' }, operacao: prevCreate.operacao, confirmado: true },
    });
    assert.equal(confCreate.estado, 'aplicada');
    const criado = json.ler(arquivoUsuarios).lista.find(u => u.usuario === 'sem.conta');
    assert.ok(criado);
    assert.equal(criado.role, 'usuario');
    assert.deepEqual(criado.empresas, [1]);
    assert.equal(criado.trocar_senha, true);
    assert.ok(criado.senha_hash.startsWith('$2'));

    dados = srv.executar(sessao, {empresa:'1',acao:'Listar'});
    assert.equal(dados.pessoas.find(p=>p.id===fichaSemConta.id).contasHub[0].id,String(criado.id));
    assert.throws(()=>srv.executar(sessao,{empresa:'1',acao:'Prévia de criação IAHub',
      corpo:{referencia:dados.referencia,fichaId:fichaSemConta.id,dados:{nome:'Duplicada',usuario:'outra.conta'}}}),{status:409});

    const suspender = {referencia:dados.referencia, fichaId:fichaSemConta.id, patch:{ativo:false}};
    const preSuspender = srv.executar(sessao,{empresa:'1',acao:'Prévia de atualização IAHub',corpo:suspender});
    srv.executar(sessao,{empresa:'1',acao:'Confirmar atualização IAHub',corpo:{...suspender,operacao:preSuspender.operacao,confirmado:true}});
    assert.equal(json.ler(arquivoUsuarios).lista.find(u=>u.id===criado.id).ativo,false);

    // Retornar para Antigo desliga gravacaoHub automaticamente
    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    srv.executar(sessao, { empresa: '1', acao: 'Alterar chave', corpo: { referencia: dados.referencia, id: 'hub-contas', modo: 'antigo' } });
    dados = srv.executar(sessao, { empresa: '1', acao: 'Listar' });
    assert.equal(dados.fase2.chaves.find(c => c.id === 'hub-contas').gravacaoHub, false);
  } finally {
    limpar();
  }
});
