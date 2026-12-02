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

    // Editar o texto gera versão 2; inativar fica registrado.
    await page.click('#aba-dados');
    await page.fill('#c-texto', '*Chamado:* {{chamado}}\n*Cliente:* {{cliente}}\n*Usuário:* {{usuario}}\n*Descrição:* {{descricao}}\n*Retorno:* {{retorno}}\nObrigado.');
    await page.selectOption('#c-situacao', 'inativo');
    await page.click('#btn-salvar');
    await page.waitForFunction(() => /versão 2/.test(document.getElementById('sub-detalhe').textContent));
    await page.click('#aba-versoes');
    assert.equal(await page.locator('#lista-versoes .tlk-lista-item').count(), 2);
    const m = amb.db.prepare("SELECT situacao, versao FROM modelos_mensagem WHERE codigo = 'msg_se_chamado'").get();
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
    await page.waitForSelector('#grupo-api-form');
    assert.match(await page.textContent('#grupo-api-autorizados'), /Nenhuma aplicação ou modelo autorizado/);
    // Liberar sem código: erro no campo.
    await page.check('#grupo-api-liberado');
    await page.click('#grupo-api-salvar');
    await page.waitForSelector('#grupo-api-codigo[aria-invalid="true"], #grupo-api-form .form-error, #grupos-erro:not([hidden])');
    await page.fill('#grupo-api-codigo', 'obra_centro');
    await page.click('#grupo-api-salvar');
    await page.waitForFunction(() => /Liberação salva/.test(document.getElementById('grupos-status').textContent));
    await page.selectOption('#grupo-api-alvo', 'aplicacao:app_iacommand');
    await page.click('#grupo-api-autorizar');
    await page.waitForSelector('[data-api-autorizacao]');
    assert.match(await page.textContent('#grupo-api-autorizados'), /Aplicação IA Command/);
    assert.equal(await page.locator('#grupo-api-alvo option[value="aplicacao:app_iacommand"]').count(), 0, 'autorizada sai das opções');
    await page.click('[data-api-revogar]');
    await page.waitForFunction(() => !document.querySelector('[data-api-autorizacao]'));
    const aud = await (await page.request.get(`${base}/api/admin/auditoria?acao=grupo.api&limite=50`)).json();
    assert.ok(['grupo.api_alterado', 'grupo.api_autorizado', 'grupo.api_revogado'].every((a) => aud.itens.some((i) => i.acao === a)));
    assert.deepEqual(erros, []);
  } finally { await ctx.close(); await sim.fechar(); }
});
