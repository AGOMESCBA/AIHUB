'use strict';

// Mensageria — telas Modelos de mensagem e Envios por API e a seção "Envio pela API" do grupo
// (contratos §17). Navegador real (Playwright) contra o servidor REAL em memória (mensageria-ambiente.js):
// a tela usa as rotas de verdade, então o que ela manda é o que o servidor aceita.
// A seção do grupo é testada no simulado (a aba Grupos depende do processo do canal).

const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { criarAmbiente } = require('./mensageria-ambiente');
const { criarServidorSimulado } = require('../../backend/simulado/servidor-simulado');

const DESKTOP = { width: 1440, height: 900 };
const CELULAR = { width: 390, height: 844 };
let browser; let amb;

test.before(async () => { browser = await chromium.launch({ headless: true }); amb = await criarAmbiente(); });
test.after(async () => { await browser?.close(); await amb?.fechar(); });

async function abrir(e, viewport = DESKTOP) {
  const ctx = await browser.newContext({ viewport });
  await ctx.addCookies(amb.cookiePara(e));
  const page = await ctx.newPage();
  const erros = []; const externas = [];
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(amb.origem) || url.startsWith('data:')) return route.continue();
    externas.push(url);
    return route.abort();
  });
  page.on('pageerror', (err) => erros.push(err.message));
  // 400/403/404 são provocados de propósito (validação, permissão, outra empresa); cada teste confere o resultado.
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 40[034]/.test(m.text())) erros.push(m.text()); });
  return { ctx, page, erros, externas };
}
const semRolagemHorizontal = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test('Modelos: catálogo pode ser usado mais de uma vez e modelo existente pode ser copiado', async () => {
  const { ctx, page, erros } = await abrir(amb.B);
  try {
    await page.goto(`${amb.base}/modelos.html`, { waitUntil:'networkidle' });
    for (const codigo of ['msg_se_chamado', 'msg_se_chamado_2']) {
      await page.click('#btn-prontos');
      await page.selectOption('#canal-pronto-msg_se_chamado', 'cn_beta');
      await page.click('[data-criar-pronto="msg_se_chamado"]');
      await page.waitForSelector('#vista-detalhe:not([hidden])');
      assert.equal(await page.inputValue('#c-codigo'), codigo);
      await page.click('#btn-voltar');
    }
    await page.click('#btn-prontos');
    await page.selectOption('#canal-pronto-msg_se_chamado', 'cn_beta');
    await page.click('[data-criar-pronto="msg_se_chamado"]');
    await page.waitForSelector('#vista-detalhe:not([hidden])');
    assert.equal(await page.inputValue('#c-codigo'), 'msg_se_chamado_3');
    const antes = amb.db.prepare('SELECT COUNT(*) n FROM modelos_mensagem WHERE empresa_id=?').get(amb.B.id).n;
    await page.click('#btn-copiar-modelo');
    assert.equal(await page.$eval('#c-codigo',i=>i.readOnly),false);
    assert.equal(amb.db.prepare('SELECT COUNT(*) n FROM modelos_mensagem WHERE empresa_id=?').get(amb.B.id).n,antes,'cópia ainda não foi salva');
    await page.fill('#c-codigo','msg_se_chamado');
    await page.getByText('Este código já existe nesta empresa. Escolha outro.').waitFor();
    await page.click('#btn-salvar');
    assert.equal(amb.db.prepare('SELECT COUNT(*) n FROM modelos_mensagem WHERE empresa_id=?').get(amb.B.id).n,antes);
    await page.fill('#c-codigo','copia_personalizada');
    await page.getByText('Código disponível nesta empresa.').waitFor();
    await page.click('#btn-salvar');
    await page.waitForFunction(() => document.querySelector('#c-codigo').readOnly && document.querySelector('#c-codigo').value === 'copia_personalizada');
    assert.equal(amb.db.prepare('SELECT COUNT(*) n FROM modelos_mensagem WHERE empresa_id=?').get(amb.B.id).n,antes+1);
    page.once('dialog',d=>d.accept());
    await page.click('#btn-excluir-modelo');
    await page.waitForSelector('#vista-lista:not([hidden])');
    assert.equal(amb.db.prepare("SELECT COUNT(*) n FROM modelos_mensagem WHERE empresa_id=? AND codigo='copia_personalizada'").get(amb.B.id).n,0);
    assert.deepEqual(erros, []);
  } finally { await ctx.close(); }
});

test('Modelos: vazio, criar a partir do pronto, token exibido uma vez, prévia sem envio e nova versão', async () => {
  const { ctx, page, erros, externas } = await abrir(amb.A);
  try {
    await page.goto(`${amb.base}/modelos.html`, { waitUntil: 'networkidle' });
    assert.match(await page.textContent('#estado-lista'), /Nenhum modelo cadastrado/);

    // Criar a partir de modelo pronto: só números institucionais da própria empresa.
    await page.click('#btn-prontos');
    const opcoes = await page.$$eval('#canal-pronto-msg_se_chamado option', (os) => os.map((o) => o.value));
    assert.deepEqual(opcoes.filter(Boolean), ['cn_alfa'], 'canal de outra empresa não aparece');
    await page.click('[data-criar-pronto="msg_se_chamado"]');
    assert.match(await page.textContent('#alerta-prontos'), /Escolha o número/);
    await page.selectOption('#canal-pronto-msg_se_chamado', 'cn_alfa');
    await page.click('[data-criar-pronto="msg_se_chamado"]');
    await page.waitForSelector('#vista-detalhe:not([hidden])');
    assert.equal(await page.getAttribute('#aba-tokens', 'aria-selected'), 'true', 'abre na aba Tokens');
    assert.equal(await page.inputValue('#c-codigo'), 'msg_se_chamado');
    assert.equal(await page.$eval('#c-codigo', (i) => i.readOnly), true, 'código não muda depois de criado');

    // Ajuda (?) por campo: cada botão da tela tem texto registrado; abre e fecha a caixa.
    const semTexto = await page.$$eval('.tlk-ajuda-btn[data-ajuda]', (bs) => bs.map((b) => b.dataset.ajuda));
    assert.ok(semTexto.length >= 15, `botões de ajuda na tela (${semTexto.length})`);
    for (const chave of semTexto) {
      await page.evaluate((k) => TalkUI.abrirAjuda(k), chave);
      assert.ok((await page.textContent('#tlk-ajuda-titulo')).trim(), `ajuda "${chave}" tem título`);
      assert.ok((await page.textContent('#tlk-ajuda-corpo')).trim().length > 40, `ajuda "${chave}" tem explicação`);
      await page.click('#tlk-ajuda-caixa .tlk-ajuda-rodape [data-ajuda-fechar]');
    }
    await page.click('#aba-dados');
    await page.click('.tlk-ajuda-btn[data-ajuda="codigo"]');
    await page.waitForSelector('#tlk-ajuda-caixa[open]');
    assert.match(await page.textContent('#tlk-ajuda-corpo'), /Para que serve[\s\S]*Como preencher[\s\S]*msg_se_chamado/);
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval('#tlk-ajuda-caixa', (d) => d.open), false, 'Esc fecha a ajuda');
    await page.click('#aba-tokens');

    // Token: apelido obrigatório; segredo uma única vez; a lista só mostra o prefixo.
    await page.click('#btn-gerar-token');
    assert.ok(await page.$('#c-apelido[aria-invalid="true"], #form-token .form-error, #form-token .is-invalid'), 'apelido obrigatório marcado');
    await page.fill('#c-apelido', 'SoftExpert');
    await page.click('#btn-gerar-token');
    await page.waitForSelector('#quadro-token-novo:not([hidden])');
    const token = await page.textContent('#valor-token-novo');
    assert.match(token, /^tk_live_/);
    assert.ok(!(await page.textContent('#lista-tokens')).includes(token), 'lista não mostra o token completo');
    assert.match(await page.textContent('#lista-tokens'), /SoftExpert/);
    await page.click('#btn-ocultar-token');
    assert.equal(await page.textContent('#valor-token-novo'), '');
    // Olho: mostra o token completo de novo, copia e oculta.
    await page.click('[data-ver-token]');
    await page.waitForSelector('[data-copiar-token]');
    assert.equal((await page.textContent('#lista-tokens .tlk-token-valor')).trim(), token, 'olho mostra o token completo');
    await page.click('[data-ver-token]');
    assert.ok(!(await page.textContent('#lista-tokens')).includes(token), 'olho de novo oculta');
    const lote = await amb.lote(token, [{ modelo: 'msg_se_chamado', destino: { tipo: 'telefone', numero: '+5565999990010' },
      variaveis: { chamado: '1', cliente: 'C', usuario: 'U', descricao: 'D' } }], 'm3-tela-0001');
    assert.equal(lote.status, 202, 'o token gerado pela tela funciona na API');

    // Prévia sem envio: exemplo onde não há valor; opcional vazia some.
    await page.click('#aba-previa');
    await page.fill('[data-previa-var="chamado"]', '777');
    await page.click('#btn-previa');
    await page.waitForSelector('#previa:not([hidden])');
    const previa = await page.textContent('#previa-texto');
    assert.match(previa, /Chamado: 777/);
    assert.match(await page.innerHTML('#previa-texto'), /<strong>Chamado:<\/strong> 777/, 'prévia mostra o negrito do WhatsApp');
    assert.match(previa, /Empresa Exemplo/, 'exemplo do catálogo preenche o que ficou em branco');
    // JSON pronto para a API com os mesmos valores; troca de destino para grupo.
    await page.waitForSelector('#json-api:not([hidden])');
    const json = JSON.parse(await page.textContent('#json-texto'));
    assert.equal(json.mensagens[0].modelo, 'msg_se_chamado');
    assert.equal(json.mensagens[0].variaveis.chamado, '777');
    assert.equal(json.mensagens[0].variaveis.cliente, 'Empresa Exemplo');
    assert.equal(json.mensagens[0].destino.tipo, 'telefone');
    await page.selectOption('#j-tipo', 'grupo');
    await page.fill('#j-destino', 'suporte_alfa');
    const jsonGrupo = JSON.parse(await page.textContent('#json-texto'));
    assert.deepEqual(jsonGrupo.mensagens[0].destino, { tipo: 'grupo', codigo: 'suporte_alfa' });

    // Variável com acento no texto: a tela explica antes de enviar (o IIS da produção esconde o motivo do 400).
    await page.click('#aba-dados');
    const textoBom = await page.inputValue('#c-texto');
    await page.fill('#c-texto', `${textoBom}\n{{ação}}`);
    await page.click('#aba-previa');
    await page.click('#btn-previa');
    assert.match(await page.textContent('#alerta-previa'), /Variável inválida no texto: \{\{ação\}\}/);
    await page.click('#aba-dados');
    await page.click('#btn-salvar');
    assert.match(await page.textContent('#alerta-form'), /Variável inválida no texto/);
    await page.fill('#c-texto', textoBom);

    // Editar o texto gera versão 2; inativar fica registrado.
    await page.click('#aba-dados');
    await page.fill('#c-texto', '*Chamado:* {{chamado}}\n*Cliente:* {{cliente}}\n*Usuário:* {{usuario}}\n*Descrição:* {{descricao}}\n*Retorno:* {{retorno}}\nObrigado.');
    await page.selectOption('#c-situacao', 'inativo');
    await page.click('#btn-salvar');
    await page.waitForFunction(() => /versão 2/.test(document.getElementById('sub-detalhe').textContent));
    await page.click('#aba-versoes');
    assert.equal(await page.locator('#lista-versoes .tlk-versao').count(), 2);
    assert.equal(await page.locator('#lista-versoes .tlk-versao[open]').count(), 1, 'só a atual vem aberta');
    assert.equal(await page.$eval('#lista-versoes .tlk-versao[open]', (d) => d.dataset.versao), '2');
    const m = amb.db.prepare("SELECT situacao, versao FROM modelos_mensagem WHERE empresa_id = ? AND codigo = 'msg_se_chamado'").get(amb.A.id);
    assert.deepEqual([m.situacao, m.versao], ['inativo', 2]);
    // Reativa para os próximos testes.
    await page.click('#aba-dados');
    await page.selectOption('#c-situacao', 'ativo');
    // Salvar reabre o modelo (GET /modelos/:id): espera essa leitura antes de sair da tela.
    const reaberto = page.waitForResponse((r) => /\/api\/admin\/modelos\/mdl_[^/]+$/.test(r.url()) && r.request().method() === 'GET');
    await page.click('#btn-salvar');
    await reaberto;
    await page.waitForLoadState('networkidle');
    assert.equal(amb.db.prepare("SELECT situacao FROM modelos_mensagem WHERE codigo = 'msg_se_chamado'").get().situacao, 'ativo');

    // Novo modelo do zero: variável do texto ausente na lista é recusada pelo servidor; "Buscar no texto" resolve.
    await page.click('#btn-voltar');
    await page.click('#btn-novo');
    await page.fill('#c-codigo', 'aviso_simples');
    await page.fill('#c-nome', 'Aviso simples');
    await page.selectOption('#c-canal', 'cn_alfa');
    await page.fill('#c-texto', 'Olá, {{nome}}.');
    await page.click('#btn-salvar');
    await page.waitForSelector('#alerta-form:not([hidden]), .form-error, [aria-invalid="true"]');
    await page.click('#btn-detectar');
    assert.equal(await page.inputValue('[data-variavel] [data-v="nome"]'), 'nome');
    await page.click('#btn-salvar');
    await page.waitForSelector('#aba-tokens[aria-selected="true"]');
    assert.ok(amb.db.prepare("SELECT 1 FROM modelos_mensagem WHERE codigo = 'aviso_simples'").get());
    assert.deepEqual(erros, []);
    assert.deepEqual(externas, []);
  } finally { await ctx.close(); }
});

test('Modelos → aba Grupos: sub-abas por situação, autorizar em lote, pendência com Corrigir abrindo o grupo na aba da API', async () => {
  const { ctx, page, erros } = await abrir(amb.A);
  try {
    const md = amb.db.prepare("SELECT id FROM modelos_mensagem WHERE codigo = 'msg_se_chamado' AND empresa_id = ?").get(amb.A.id);
    await page.goto(`${amb.base}/modelos.html?id=${md.id}`, { waitUntil: 'networkidle' });
    await page.click('#aba-grupos');
    await page.waitForFunction(() => document.querySelector('[data-conta="nao_autorizado"]')?.textContent === '1');
    assert.match(await page.textContent('#grupos-canal-modelo'), /Suporte Alfa/);
    assert.match(await page.textContent('#tabela-grupos'), /Cliente Alfa/);
    // Marca e autoriza: sem código e com envios pausados, vai para "Com pendência".
    await page.locator('#tabela-grupos .tabulator-row').first().locator('.tabulator-row-header input[type="checkbox"], input[type="checkbox"]').first().check();
    assert.match(await page.textContent('#selecionados-grupos'), /1 selecionado/);
    await page.click('#btn-grupos-acao');
    await page.waitForFunction(() => document.querySelector('[data-conta="pendente"]')?.textContent === '1');
    await page.click('#subabas-grupos [data-sub="pendente"]');
    const txt = await page.textContent('#tabela-grupos');
    assert.match(txt, /Grupo sem código na API/);
    assert.match(txt, /Envios pela API pausados/);
    assert.match(await page.textContent('#btn-grupos-acao'), /Revogar selecionados/);
    assert.ok(amb.db.prepare("SELECT 1 FROM auditoria WHERE acao = 'grupo.api_autorizado' AND alvo_id = 'cwg_alfa'").get(), 'autorização na auditoria');
    // Corrigir: abre Canais com o grupo já na aba "Envio pela API".
    await page.click('[data-corrigir="cwg_alfa"]');
    await page.waitForURL(/canais\.html\?id=cn_alfa&grupo=cwg_alfa&aba_grupo=api/);
    await page.waitForSelector('#grupo-api-form');
    assert.equal(await page.getAttribute('#grupo-aba-api', 'aria-selected'), 'true');
    await page.fill('#grupo-api-codigo', 'cliente_alfa');
    await page.click('#grupo-api-salvar');
    await page.waitForFunction(() => /Código salvo/.test(document.getElementById('grupos-status').textContent));
    await page.click('#grupo-api-ligar');
    await page.waitForFunction(() => /Pronto para receber pela API/.test(document.getElementById('grupo-api').textContent));
    // De volta ao modelo: agora "Autorizados".
    await page.goto(`${amb.base}/modelos.html?id=${md.id}`, { waitUntil: 'networkidle' });
    await page.click('#aba-grupos');
    await page.waitForFunction(() => document.querySelector('[data-conta="pronto"]')?.textContent === '1');
    // Canais neste ambiente (servidor real de teste) não tem Socket.IO nem o processo do canal (503).
    assert.deepEqual(erros.filter((m) => !/socket\.io\.js|status of 503/.test(m)), []);
  } finally { await ctx.close(); }
});

test('Prévia → Enviar teste (abaixo de Copiar JSON): pede para salvar o texto alterado e envia pelo caminho da API', async () => {
  const md = amb.db.prepare("SELECT id FROM modelos_mensagem WHERE codigo = 'msg_se_chamado' AND empresa_id = ?").get(amb.A.id);
  amb.db.prepare("UPDATE modelos_mensagem SET situacao = 'ativo' WHERE id = ?").run(md.id);
  const gerarPrevia = async (page) => {
    await page.goto(`${amb.base}/modelos.html?id=${md.id}`, { waitUntil: 'networkidle' });
    await page.click('#aba-previa');
    await page.click('#btn-previa');
    await page.waitForSelector('#json-api:not([hidden])');
  };
  const { ctx, page, erros } = await abrir(amb.A);
  try {
    page.on('dialog', (d) => d.accept());
    await gerarPrevia(page);
    assert.ok(await page.isVisible('.tlk-json-acoes #btn-enviar-teste'), 'botão junto do Copiar JSON');
    // JSON de retorno: terceira coluna, mesma linha e mesma altura; campos e quadros alinhados com o JSON de envio.
    const caixa = (sel) => page.$eval(sel, (el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top), h: Math.round(r.height) }; });
    const [pv, ja, jr] = [await caixa('#previa'), await caixa('#json-api'), await caixa('#json-retorno')];
    assert.ok(pv.top === ja.top && ja.top === jr.top && pv.h === ja.h && ja.h === jr.h, `mesma linha e altura: ${JSON.stringify([pv, ja, jr])}`);
    assert.equal((await caixa('#r-tipo')).top, (await caixa('#j-tipo')).top, 'Situação alinhada com Destino');
    assert.equal((await caixa('#retorno-texto')).top, (await caixa('#json-texto')).top, 'quadros alinhados');
    const envio = JSON.parse(await page.textContent('#json-texto'));
    const aceito = JSON.parse(await page.textContent('#retorno-texto'));
    assert.match(await page.inputValue('#r-http'), /202/);
    assert.equal(aceito.desc_lote, envio.desc_lote);
    assert.equal(aceito.itens[0].id_mensagem, envio.mensagens[0].id_mensagem);
    assert.equal(aceito.itens[0].situacao, 'aceito');
    await page.selectOption('#r-tipo', 'recusado');
    const recusado = JSON.parse(await page.textContent('#retorno-texto'));
    assert.match(await page.inputValue('#r-http'), /422/);
    assert.equal(recusado.erro.codigo, 'requisicao_invalida', 'uma mensagem: o motivo dela é o erro principal');
    assert.deepEqual(Object.values(recusado.itens[0].erro.campos), ['Obrigatória.']);
    // Mesma estrutura do aceite (contratos §17.5): os mesmos campos, decide por "ok".
    assert.deepEqual(Object.keys(recusado).sort(), Object.keys(aceito).sort());
    assert.deepEqual([aceito.ok, recusado.ok], [true, false]);
    assert.ok(await page.isHidden('#r-tipo-teste'), '"Último teste" só depois de um envio');
    // Texto alterado e não salvo: pede para salvar (o teste usa o modelo salvo).
    await page.click('#aba-dados');
    await page.fill('#c-texto', `${await page.inputValue('#c-texto')}\nLinha nova`);
    await page.click('#aba-previa');
    await page.fill('#j-destino', '+5565999990011');
    await page.click('#btn-enviar-teste');
    assert.match(await page.textContent('#resultado-teste'), /diferentes do modelo salvo/);
    // Volta ao salvo e envia: aceito, com link para Envios por API.
    await page.goto(`${amb.base}/modelos.html?id=${md.id}`, { waitUntil: 'networkidle' });
    await page.click('#aba-previa');
    await page.click('#btn-previa');
    await page.waitForSelector('#json-api:not([hidden])');
    await page.fill('#j-destino', '+5565999990011');
    await page.click('#btn-enviar-teste');
    await page.waitForSelector('#resultado-teste.tlk-teste-resultado--ok');
    assert.match(await page.textContent('#resultado-teste'), /Aceito para envio/);
    assert.ok(await page.$('#resultado-teste [data-abrir-lote]'));
    const lote = amb.db.prepare('SELECT teste_usuario_id FROM lotes ORDER BY criado_em DESC LIMIT 1').get();
    assert.ok(lote.teste_usuario_id, 'lote marcado como teste pela tela');
    // O retorno passa a mostrar a resposta REAL do teste (lote_id gerado, não EXEMPLO).
    assert.equal(await page.inputValue('#r-tipo'), 'teste');
    assert.match(JSON.parse(await page.textContent('#retorno-texto')).lote_id, /^lt_(?!EXEMPLO)/);
    // Recusa chega com o motivo (número sem DDI).
    await page.fill('#j-destino', '65999990011');
    await page.click('#btn-enviar-teste');
    await page.waitForSelector('#resultado-teste.tlk-teste-resultado--erro');
    assert.match(await page.textContent('#resultado-teste'), /Recusado/);
    assert.equal(JSON.parse(await page.textContent('#retorno-texto')).erro.codigo, 'requisicao_invalida');
    assert.match(await page.inputValue('#r-http'), /422/);
    assert.deepEqual(erros, []);
  } finally { await ctx.close(); }
});

test('Envios por API: lote com aceito e recusado mostra conteúdo, erro por item e estados; filtro por referência', async () => {
  const r = await amb.lote(amb.A.token, [
    { id_mensagem: 'ORIG-1', canal: 'cn_alfa', destino: { tipo: 'telefone', numero: '+5565999990011' }, texto: 'Mensagem pronta' },
    { id_mensagem: 'ORIG-2', canal: 'cn_alfa', destino: { tipo: 'grupo', codigo: 'nao_existe' }, texto: 'x' },
  ], 'm3-tela-0002', { desc_lote: 'LOTE-TELA' });
  assert.equal(r.status, 202);
  await amb.rodada(2);
  const { ctx, page, erros } = await abrir(amb.A);
  try {
    await page.goto(`${amb.base}/envios-api.html`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.tabulator-row');
    // Os filtros da consulta ficam recolhidos em "Mais filtros" (padrão de telas de listagem).
    const formLote = await page.$eval('#f-referencia-lote', (el) => el.form?.id || '');
    const maisFiltros = page.locator(`[aria-controls="${formLote}-painel-consulta"]`);
    if (formLote && await maisFiltros.count() && await maisFiltros.getAttribute('aria-expanded') !== 'true') await maisFiltros.click();
    await page.fill('#f-referencia-lote', 'LOTE-TELA');
    await page.click('#filtros button[type="submit"]');
    await page.waitForFunction(() => document.querySelectorAll('.tabulator-row').length === 1);
    await page.click('.tabulator-row');
    await page.waitForSelector('#conteudo-detalhe:not([hidden])');
    assert.match(await page.textContent('#titulo-detalhe'), /LOTE-TELA/);
    const recusado = page.locator('[data-item="1"]');
    assert.equal(await recusado.locator('[data-resultado]').getAttribute('data-resultado'), 'recusado');
    assert.match(await recusado.textContent(), /nao_encontrado/);
    const aceito = page.locator('[data-item="0"]');
    assert.match(await aceito.textContent(), /Mensagem pronta/, 'a tela mostra o conteúdo montado');
    assert.match(await aceito.textContent(), /•/, 'telefone mascarado');
    assert.ok(!(await aceito.textContent()).includes('5565999990011'), 'número completo não aparece');
    assert.ok(await aceito.locator('[data-envio]').count() >= 1);
    // Outra empresa não vê o lote (404 na tela vira estado de erro, não dado).
    const outra = await amb.admin(amb.B, `/lotes/${r.corpo.lote_id}`);
    assert.equal(outra.status, 404);
    assert.deepEqual(erros, []);
  } finally { await ctx.close(); }
});

test('Permissões: sem talk-modelos a tela de modelos mostra o erro e o menu esconde; auditor lê envios', async () => {
  amb.papel(amb.A, 'auditor');
  const { ctx, page, erros } = await abrir(amb.A);
  try {
    await page.goto(`${amb.base}/modelos.html`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#estado-lista:not([hidden])');
    assert.match(await page.textContent('#estado-lista'), /permiss|acesso/i);
    assert.equal((await amb.admin(amb.A, '/modelos')).status, 403);
    assert.equal((await amb.admin(amb.A, '/grupos-integracao/opcoes')).status, 403, 'auditor não administra grupos');
    assert.equal((await amb.admin(amb.A, '/lotes')).status, 200, 'auditor acompanha envios');
    const sessao = (await amb.admin(amb.A, '/sessao')).corpo;
    assert.ok(!sessao.rotinas.includes('talk-modelos') && sessao.rotinas.includes('talk-envios-api'));
    assert.deepEqual(erros, []);
  } finally { amb.papel(amb.A, 'admin_empresa'); await ctx.close(); }
});

for (const [rotulo, viewport] of [['1440', DESKTOP], ['390', CELULAR]]) {
  test(`Responsivo (${rotulo}): modelos e envios sem rolagem horizontal`, async () => {
    const { ctx, page } = await abrir(amb.A, viewport);
    try {
      for (const tela of ['modelos.html', 'envios-api.html']) {
        await page.goto(`${amb.base}/${tela}`, { waitUntil: 'networkidle' });
        assert.ok(await semRolagemHorizontal(page), tela);
      }
      await page.goto(`${amb.base}/modelos.html`, { waitUntil: 'networkidle' });
      await page.click('#btn-novo');
      await page.click('#btn-nova-variavel');
      assert.ok(await semRolagemHorizontal(page), 'editor de variáveis');
    } finally { await ctx.close(); }
  });
}

test('Canais → grupo corporativo: liberar para a API, autorizar e revogar aplicação (simulado)', async () => {
  const sim = criarServidorSimulado({ intervaloLogMs: 60_000, intervaloQrMs: 60_000, intervaloConversaMs: 600_000, log: { info() {}, warn() {}, error() {}, log() {} } });
  const addr = await sim.iniciar(0, '127.0.0.1');
  const base = `http://127.0.0.1:${addr.port}/app/ia-talk`;
  const ctx = await browser.newContext({ viewport: DESKTOP });
  const page = await ctx.newPage();
  const erros = [];
  page.on('pageerror', (e) => erros.push(e.message));
  // 400 esperado: o teste tenta liberar sem código de propósito.
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 400/.test(m.text())) erros.push(m.text()); });
  try {
    await page.goto(`${base}/canais.html?id=cn_suporte`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#vista-detalhe:not([hidden])');
    await page.click('#aba-grupos');
    await page.waitForSelector('#grupos-lista li[data-grupo-ref]');
    await page.locator('#grupos-lista li', { hasText: 'Obra Centro' }).locator('[data-configurar]').click();
    // Abas do grupo: Envio pela API tem situação, código, ligar/pausar e "+ Autorizar" com busca.
    await page.click('#grupo-aba-api');
    await page.waitForSelector('#grupo-api-form');
    assert.equal(await page.isVisible('#grupo-pessoas'), false, 'pessoas ficam na aba delas');
    assert.match(await page.textContent('#grupo-api'), /Ainda não recebe pela API/);
    assert.match(await page.textContent('#grupo-api-autorizados'), /Nenhum sistema autorizado/);
    // Ajuda (?) no campo do código do grupo.
    await page.click('#grupo-api-form .tlk-ajuda-btn[data-ajuda="grupo_api_codigo"]');
    await page.waitForSelector('#tlk-ajuda-caixa[open]');
    assert.match(await page.textContent('#tlk-ajuda-corpo'), /destino\.codigo/);
    await page.click('#tlk-ajuda-caixa .tlk-ajuda-rodape [data-ajuda-fechar]');
    // Ligar sem código: erro no campo do código.
    await page.click('#grupo-api-ligar');
    await page.waitForSelector('#grupo-api-codigo[aria-invalid="true"], #grupo-api-form .form-error, #grupos-erro:not([hidden])');
    await page.fill('#grupo-api-codigo', 'obra_centro');
    await page.click('#grupo-api-salvar');
    await page.waitForFunction(() => /Código salvo/.test(document.getElementById('grupos-status').textContent));
    await page.click('#grupo-api-ligar');
    await page.waitForFunction(() => /Envios pela API ligados/.test(document.getElementById('grupos-status').textContent));
    assert.match(await page.textContent('#grupo-api-ligar'), /Pausar envios/);
    await page.click('#grupo-api-abrir-autorizar');
    await page.fill('#grupo-api-busca', 'command');
    assert.equal(await page.locator('#grupo-api-opcoes input[name="alvos"]').count(), 1, 'busca filtra a lista');
    await page.check('#grupo-api-opcoes input[value="aplicacao:app_iacommand"]');
    await page.click('#grupo-api-autorizar');
    await page.waitForSelector('[data-api-autorizacao]');
    assert.match(await page.textContent('#grupo-api-autorizados'), /IA Command/);
    await page.click('#grupo-api-abrir-autorizar');
    assert.equal(await page.locator('#grupo-api-opcoes input[value="aplicacao:app_iacommand"]').count(), 0, 'autorizada sai das opções');
    await page.click('#grupo-api-cancelar');
    await page.click('[data-api-revogar]');
    await page.waitForFunction(() => !document.querySelector('[data-api-autorizacao]'));
    const aud = await (await page.request.get(`${base}/api/admin/auditoria?acao=grupo.api&limite=50`)).json();
    assert.ok(['grupo.api_alterado', 'grupo.api_autorizado', 'grupo.api_revogado'].every((a) => aud.itens.some((i) => i.acao === a)));
    assert.deepEqual(erros, []);
  } finally { await ctx.close(); await sim.fechar(); }
});
