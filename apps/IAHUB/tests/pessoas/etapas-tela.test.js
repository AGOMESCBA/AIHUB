'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');
const { LEGACY_STATIC_DIRS } = require('../../../registry');
const { registrar } = require('../../backend/pessoas/rotas');
const { central } = require('../../backend/pessoas/central');
const { fontes } = require('./cenario');
const auth = require('../../backend/auth');

test('Etapas 1-4 UI · seletores, gravação completa IAHub e reversão na interface em cópia descartável', async t => {
  const app = express();
  const bases = fontes(1);
  bases[0].base.empresa = '1';
  bases[0].base.registros.forEach(r => { r.empresa = '1'; });
  bases[0].provas.clear();
  const conta = bases[0].base.registros.find(r => r.sistema === 'IAHub');
  conta.nome = 'Marina Teste';
  conta.id = '7';
  conta.campos.Conta.Perfil = 'usuario';
  bases[0].base.registros = [conta];
  bases[0].exclusivas = new Set([require('../../backend/pessoas/previa').chave(conta)]);
  bases[0].catalogoService = { usuarios: [{ id: '77', nome: 'Teste' }], grupos: [] };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etapas-ui-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const arquivoUsuarios = path.join(dir, 'usuarios.json');
  fs.writeFileSync(arquivoUsuarios, JSON.stringify([
    { id: 7, role: 'usuario', empresas: [1], ativo: true, nome: conta.nome, celular: conta.telefone, email: 'marina@teste.local', senha_hash: '$2a$10$hashfixo' },
    { id: 77, ativo: true, role: 'admin', empresas: 'all' },
  ]));

  const ler = () => JSON.parse(fs.readFileSync(arquivoUsuarios, 'utf8'))[0];
  const servico = central(() => {
    const u = ler();
    conta.nome = u.nome;
    conta.telefone = u.celular;
    return bases[0];
  }, null, undefined, { somenteImportados: true, arquivoUsuariosHub: arquivoUsuarios });

  const s = { autor: 'Operador', sistema: 'ia-admin', escopos: new Map([['1', { total: true }]]) };
  const chamar = (acao, corpo) => servico.executar(s, { empresa: '1', acao, corpo });
  chamar('Confirmar no destino isolado', { referencia: chamar('Listar').referencia });

  const sessao = { authenticated: true, user_id: 77, role: 'admin', empresa_id: 1, system_code: 'ia-admin' };
  app.use(express.json(), (req, _res, next) => { req.session = sessao; next(); });
  registrar(app, auth, { ativo: () => true, verificar: () => true, servico });
  for (const pasta of LEGACY_STATIC_DIRS) app.use(express.static(pasta));
  app.use('/vendor/tabulator', express.static('apps/IA Talk/frontend/vendor/tabulator'));
  const server = await new Promise(ok => { const s2 = app.listen(0, '127.0.0.1', () => ok(s2)); });
  t.after(() => { server.close(); servico.fechar(); });
  const origem = 'http://127.0.0.1:' + server.address().port;

  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5500);
  const erros = [];
  page.on('pageerror', e => erros.push(e.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'unpkg.com' && /tabulator\.min\.(css|js)$/.test(url.pathname)) {
      return route.fulfill({ path: 'apps/IA Talk/frontend/vendor/tabulator/' + url.pathname.split('/').pop() });
    }
    return url.origin === origem ? route.continue() : route.abort();
  });

  await page.goto(origem + '/iahub/pessoas');
  await page.getByRole('button', { name: 'Chaves', exact: true }).click();

  const btnHubCompleto = page.getByRole('button', { name: 'IAHub completo: Desligada', exact: true });
  await btnHubCompleto.waitFor();
  assert.equal(await btnHubCompleto.isDisabled(), true);

  await page.locator('.tabulator-row').filter({ hasText: 'Usuários e permissões' }).getByRole('button', { name: 'Novo', exact: true }).click();
  await page.getByRole('button', { name: 'Alterar chave', exact: true }).click();

  await page.getByRole('button', { name: 'IAHub completo: Desligada', exact: true }).click();
  await page.getByRole('button', { name: 'Ligar gravação', exact: true }).click();
  await page.getByRole('button', { name: 'IAHub completo: Ligada', exact: true }).waitFor();

  await page.getByRole('button', { name: 'Colaboradores', exact: true }).click();
  await page.getByRole('button', { name: 'Órbita', exact: true }).click();
  await page.getByRole('button', { name: 'Editar ficha', exact: true }).click();
  await page.getByRole('button', { name: 'IAHub', exact: true }).click();
  await page.getByRole('button', { name: 'Atualizar conta no IAHub', exact: true }).click();
  await page.getByLabel('E-mail', { exact: true }).fill('marina.nova@teste.local');
  await page.getByRole('button', { name: 'Conferir alteração', exact: true }).click();
  await page.getByText('marina@teste.local → marina.nova@teste.local', {exact:true}).waitFor();
  await page.getByRole('button', { name: 'Confirmar gravação', exact: true }).click();
  await page.getByText(/Gravação aplicada/).waitFor();

  const apos = ler();
  assert.equal(apos.email, 'marina.nova@teste.local');
  assert.equal(apos.senha_hash, '$2a$10$hashfixo');

  await page.getByRole('button', { name: '← Voltar', exact: true }).click();
  await page.getByRole('button', { name: 'Editar ficha', exact: true }).click();
  await page.getByRole('button', { name: 'IAHub', exact: true }).click();
  await page.getByRole('button', { name: 'Reverter atualização IAHub', exact: true }).click();
  await page.getByRole('button', { name: 'Confirmar reversão', exact: true }).click();
  await page.getByText(/Reversão aplicada/).waitFor();
  assert.equal(ler().email, 'marina@teste.local');
  assert.deepEqual(erros, []);

  // Os dados de tela são sintéticos. O gravador de cada sistema é testado separadamente.
  for(const sistema of ['Service','Command']) {
    let envio;
    const id = sistema.toLowerCase()+'-numeros';
    await page.route('**/api/iahub/pessoas',async route=>{
      const pedido = route.request().postDataJSON();
      if (!pedido) return route.fallback();
      if (pedido.acao.startsWith('Prévia de gravação')) {
        envio = pedido.corpo.dados;
        return route.fulfill({json:{resultado:{operacao:'teste',antes:{estiloResposta:'ORIGINAL',filiais_permitidas:['010101','010102']},depois:envio}}});
      }
      const resposta = await route.fetch();
      const json = await resposta.json();
      if (pedido.acao === 'Listar') {
        const d=json.resultado;
        const chave=d.fase2.chaves.find(c=>c.id===id);
        chave['podeGravar'+sistema]=chave['gravacao'+sistema]=true;
        d.fase2.esquema['IA '+sistema] ||= {};
        d.fase2.catalogoService={usuarios:[{id:'77',nome:'Carla'}],grupos:[]};
        d.pessoas[0].atualService={idSoftexpert:'SE-7',papel:'gestor',usuarioIdIahub:77,liberado:true,preAnaliseAutomatica:false,estiloResposta:'ORIGINAL'};
        d.pessoas[0].atualCommand={erp_tipo:'usuario',filiais_permitidas:'010101,010102'};
      }
      return route.fulfill({response:resposta,json});
    });
    await page.goto(origem+'/iahub/pessoas');
    const clicar = nome => page.getByRole('button',{name:nome,exact:true}).click();
    await clicar('Órbita');
    await clicar('Editar ficha');
    await clicar('IA '+sistema);
    await clicar('Gravar no IA '+sistema);
    if(sistema==='Service'){
      assert.equal(await page.getByLabel('Usuário IAHub',{exact:true}).inputValue(),'77');
      assert.equal(await page.getByLabel('Pré-análise automática').inputValue(),'Não');
      await page.getByLabel('Estilo de resposta').selectOption('NATURAL');
      await clicar('Conferir alteração');
      await page.getByText('ORIGINAL → NATURAL',{exact:true}).waitFor();
      assert.deepEqual(envio,{estiloResposta:'NATURAL'});
    } else {
      await page.getByLabel('Filiais (vírgula)').fill('010101');
      await clicar('Conferir alteração');
      await page.getByText('010101 / 010102 → 010101',{exact:true}).waitFor();
      assert.deepEqual(envio,{filiais_permitidas:['010101']});
    }
    await page.unroute('**/api/iahub/pessoas');
  }
  assert.deepEqual(erros, []);
});
