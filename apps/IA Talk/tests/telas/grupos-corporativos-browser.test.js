'use strict';

// §15 — Grupos corporativos nas telas oficiais (Playwright, servidor simulado, dados fictícios).
//   - Canais › aba "Grupos corporativos": detectado, corporativo, desativado e ambíguo; cadastro,
//     setores, números, quem vê/envia, ativar/desativar, remover classificação, erro por campo e auditoria;
//   - Central: conversa de grupo (nome, autor, número, associação), estado restrito sem autorização
//     e correção da associação pelo usuário autorizado;
//   - desktop e celular, sem rolagem horizontal, sem erro no console, nada fora do servidor local e
//     nenhuma chamada ao IA Command.

const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { criarServidorSimulado } = require('../../backend/simulado/servidor-simulado');

const DESKTOP = { width: 1440, height: 900 };
const CELULAR = { width: 390, height: 844 };

let browser;
test.before(async () => { browser = await chromium.launch({ headless: true }); });
test.after(async () => { await browser?.close(); });

// Um simulado novo por teste: as alterações de um não contaminam o outro.
async function abrir(viewport, { filtrarConsole = [] } = {}) {
  const sim = criarServidorSimulado({ intervaloLogMs: 60_000, intervaloQrMs: 60_000, intervaloConversaMs: 600_000, log: { info() {}, warn() {}, error() {}, log() {} } });
  const addr = await sim.iniciar(0, '127.0.0.1');
  const origem = `http://127.0.0.1:${addr.port}`;
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  const externas = []; const iaCommand = []; const erros = [];
  await page.route('**/*', (route) => {
    const url = route.request().url();
    // Exceção (20/12): a leitura das chaves do número compartilhado (GET .../canais/:id/ia-command, rota do Talk)
    // é outra função da tela Canais; qualquer outra chamada com ia-command continua proibida.
    const leituraChaves = route.request().method() === 'GET' && /\/api\/admin\/canais\/[^/]+\/ia-command$/.test(new URL(url).pathname);
    if (!leituraChaves && /\/ia-command(\/|$)/i.test(new URL(url).pathname)) iaCommand.push(url);
    if (url.startsWith(origem) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
    externas.push(url);
    return route.abort();
  });
  page.on('pageerror', (e) => erros.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !filtrarConsole.some(r => r.test(m.text()))) erros.push(m.text()); });
  return {
    page, base: `${origem}/app/ia-talk`, api: `${origem}/app/ia-talk/api/admin`, externas, iaCommand, erros,
    async fechar() { await ctx.close(); await sim.fechar(); },
  };
}
const semRolagemHorizontal = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const estadoDoGrupo = (page, nome) => page.locator('#grupos-lista li', { hasText: nome }).locator('[data-estado]').getAttribute('data-estado');

async function abrirAbaGrupos(page, base) {
  await page.goto(`${base}/canais.html?id=cn_suporte`, { waitUntil: 'networkidle' });
  await page.waitForSelector('#vista-detalhe:not([hidden])');
  await page.click('#aba-grupos');
  await page.waitForSelector('#grupos-lista li[data-grupo-ref]');
}

for (const [rotulo, viewport] of [['desktop', DESKTOP], ['celular', CELULAR]]) {
  test(`Canais (${rotulo}): aba Grupos corporativos diferencia detectado, corporativo, desativado e ambíguo`, async () => {
    const t = await abrir(viewport);
    try {
      await abrirAbaGrupos(t.page, t.base);
      assert.equal(await estadoDoGrupo(t.page, 'Obra Centro'), 'corporativo');
      assert.equal(await estadoDoGrupo(t.page, 'Compras'), 'desativado');
      assert.equal(await estadoDoGrupo(t.page, 'Família Silva'), 'detectado');
      assert.equal(await estadoDoGrupo(t.page, 'Fornecedor Aço'), 'ambiguo');
      const aco = t.page.locator('#grupos-lista li', { hasText: 'Fornecedor Aço' });
      assert.match(await aco.textContent(), /ativo como corporativo em outra empresa/);
      assert.equal(await aco.locator('button').count(), 0, 'ambíguo não oferece cadastro');
      assert.doesNotMatch(await t.page.textContent('#grupos-lista'), /Diretoria Horizonte|Construtora Horizonte/, 'nada da outra empresa');
      assert.match(await t.page.locator('#grupos-lista li', { hasText: 'Obra Centro' }).textContent(), /12 participantes · Número Suporte J2A \(conectado\)/);

      await t.page.click('[data-filtro="ambiguo"]');
      assert.equal(await t.page.locator('#grupos-lista li[data-grupo-ref]').count(), 1);
      await t.page.click('[data-filtro="todos"]');
      assert.equal(await t.page.locator('#grupos-lista li[data-grupo-ref]').count(), 4);
      assert.equal(await semRolagemHorizontal(t.page), true, 'sem rolagem horizontal');

      assert.deepEqual(t.erros, []);
      assert.deepEqual(t.externas, []);
      assert.deepEqual(t.iaCommand, []);
    } finally { await t.fechar(); }
  });
}

test('Canais: cadastrar, configurar setores/números/pessoas, erro por campo, desativar/ativar, remover classificação e auditoria', async () => {
  const t = await abrir(DESKTOP, { filtrarConsole: [/status of 400/] });
  const { page } = t;
  try {
    await abrirAbaGrupos(page, t.base);
    await page.locator('#grupos-lista li', { hasText: 'Família Silva' }).locator('[data-cadastrar]').click();
    await page.waitForSelector('#grupos-cadastro:not([hidden])');
    assert.match(await page.textContent('#grupos-cadastro'), /Ninguém ganha acesso automaticamente/);
    assert.equal(await page.inputValue('#grupo-cad-empresa'), 'emp_j2a');
    await page.click('#grupo-cad-salvar');
    await page.waitForSelector('#grupos-editor:not([hidden])');
    assert.match(await page.textContent('#grupos-editor'), /Família Silva/);
    assert.match(await page.textContent('#grupo-pessoas'), /Ninguém tem acesso/, 'cadastrar não autoriza ninguém');

    // Erro do servidor por campo: sem nenhum número observando. O formulário fica aberto e o setor marcado permanece.
    await page.locator('#grupos-form-config input[name="setor_ids"][value="set_suporte"]').check();
    for (const c of await page.locator('#grupos-form-config input[name="canal_ids"]').all()) await c.uncheck();
    await page.click('#grupo-salvar');
    await page.waitForSelector('#erro-canal_ids');
    assert.match(await page.textContent('#erro-canal_ids'), /ao menos um número/);
    assert.equal(await page.locator('#grupos-form-config input[name="setor_ids"][value="set_suporte"]').isChecked(), true, 'dados digitados mantidos');
    assert.equal(await page.isHidden('#grupos-erro'), true, 'sem alerta genérico');

    await page.locator('#grupos-form-config input[name="canal_ids"][value="cn_suporte"]').check();
    await page.click('#grupo-salvar');
    await page.waitForFunction(() => document.getElementById('grupos-status')?.textContent.includes('Cadastro salvo'));

    // Pessoas (aba própria): marcar "pode enviar" marca "pode ver"; Bruno vê e envia; depois revoga.
    await page.click('#grupo-aba-pessoas');
    await page.selectOption('#grupo-pessoa', 'usr_bruno');
    await page.locator('#grupo-pode-ver').uncheck();
    await page.locator('#grupo-pode-enviar').check();
    assert.equal(await page.locator('#grupo-pode-ver').isChecked(), true, 'enviar exige ver');
    await page.click('#grupo-salvar-pessoa');
    await page.waitForFunction(() => document.getElementById('grupo-pessoas')?.textContent.includes('Bruno Lima — pode ver e enviar'));
    await page.click('[data-revogar="usr_bruno"]');
    await page.waitForFunction(() => document.getElementById('grupo-pessoas')?.textContent.includes('Ninguém tem acesso'));

    await page.click('#grupo-desativar');
    await page.waitForSelector('#grupos-editor [data-estado="desativado"]');
    await page.click('#grupo-ativar');
    await page.waitForSelector('#grupos-editor [data-estado="corporativo"]');

    await page.click('#grupo-remover');
    assert.match(await page.textContent('#grupo-confirmar-remocao'), /histórico já gravado é mantido/);
    await page.click('#grupo-remover-confirmar');
    await page.waitForSelector('#grupos-vista-lista:not([hidden])');
    await page.waitForFunction(() => document.querySelector('#grupos-lista li[data-grupo-ref*="103"] [data-estado]')?.dataset.estado === 'detectado');

    const aud = await page.evaluate(async (api) => (await (await fetch(`${api}/auditoria?acao=grupo.&limite=50`)).json()).itens, t.api);
    const acoes = aud.map(a => a.acao);
    for (const a of ['grupo.cadastrado', 'grupo.alterado', 'grupo.autorizacao_alterada', 'grupo.autorizacao_revogada', 'grupo.desativado', 'grupo.ativado', 'grupo.classificacao_removida']) {
      assert.ok(acoes.includes(a), `auditoria registra ${a}`);
    }
    assert.ok(aud.some(a => /Bruno Lima — sem acesso → ver sim, enviar sim/.test(a.resumo)), 'antes → depois na auditoria');
    assert.ok(aud.every(a => a.alvo_tipo === 'grupo'));

    assert.deepEqual(t.erros, []);
    assert.deepEqual(t.externas, []);
    assert.deepEqual(t.iaCommand, []);
  } finally { await t.fechar(); }
});

test('Canais: participantes atuais e grupo desativado avisa que não grava nem envia', async () => {
  const t = await abrir(CELULAR);
  try {
    await abrirAbaGrupos(t.page, t.base);
    await t.page.locator('#grupos-lista li', { hasText: 'Obra Centro' }).locator('[data-configurar]').click();
    await t.page.waitForSelector('#grupos-editor:not([hidden])');
    await t.page.click('#grupo-aba-participantes');
    await t.page.waitForSelector('#grupo-participantes-atuais .tlk-grupo-pessoa');
    const atuais = await t.page.textContent('#grupo-participantes-atuais');
    assert.match(atuais, /\+5565988887777/);
    assert.match(atuais, /Código interno •••8901/);
    assert.doesNotMatch(atuais, /5565977771111/, 'participante que saiu não é atual');
    await t.page.click('#grupo-ver-participantes');
    await t.page.waitForSelector('#grupo-participantes .tlk-grupo-pessoa');
    const txt = await t.page.textContent('#grupo-participantes');
    assert.match(txt, /Carlos Obra/);
    assert.match(txt, /código interno •••8901/);
    assert.match(txt, /Saiu/);
    assert.equal(/5565988887777|204812345678901/.test(txt), false, 'nada completo');
    assert.equal(await semRolagemHorizontal(t.page), true);

    await t.page.click('[data-voltar]');
    await t.page.locator('#grupos-lista li', { hasText: 'Compras' }).locator('[data-configurar]').click();
    await t.page.waitForSelector('#grupos-editor [data-estado="desativado"]');
    assert.match(await t.page.textContent('#grupos-editor'), /nenhuma mensagem nova é gravada e ninguém envia/);
    assert.deepEqual(t.erros, []);
    assert.deepEqual(t.externas, []);
    assert.deepEqual(t.iaCommand, []);
  } finally { await t.fechar(); }
});

test('Central: administradora sem autorização no grupo vê "Conteúdo restrito" e não escreve', async () => {
  const t = await abrir(DESKTOP);
  try {
    await t.page.goto(`${t.base}/atendimento.html?simular=grupos&conversa=cv_grp01`, { waitUntil: 'networkidle' });
    await t.page.waitForSelector('#grupo-restrito .tlk-estado');
    assert.match(await t.page.textContent('#chat-nome'), /Obra Centro/);
    assert.match(await t.page.textContent('#chat-nome'), /Restrito/);
    assert.match(await t.page.textContent('#lista-mensagens'), /Conteúdo restrito/);
    assert.doesNotMatch(await t.page.textContent('#lista-mensagens'), /material da etapa 2/, 'conteúdo não aparece');
    assert.equal(await t.page.isDisabled('#campo-msg'), true, 'sem leitura, nem nota nem resposta');
    assert.deepEqual(t.erros, []);
    assert.deepEqual(t.externas, []);
    assert.deepEqual(t.iaCommand, []);
  } finally { await t.fechar(); }
});

for (const [rotulo, viewport] of [['desktop', DESKTOP], ['celular', CELULAR]]) {
  test(`Central (${rotulo}): conversa de grupo mostra grupo, autor, número e associação; corrige associação`, async () => {
    const t = await abrir(viewport);
    const { page } = t;
    try {
      await page.goto(`${t.base}/atendimento.html?simular=atendente,grupos&conversa=cv_grp01`, { waitUntil: 'networkidle' });
      await page.waitForSelector('[data-grupo-selo]');
      assert.match(await page.textContent('#chat-nome'), /Obra Centro/);
      assert.match(await page.textContent('#chat-sub'), /Solicitante: Carlos Obra/);
      assert.match(await page.textContent('#chat-sub'), /Números: Suporte J2A/);
      const balao = page.locator('.atd-msg', { hasText: 'material da etapa 2' });
      assert.match(await balao.textContent(), /Carlos Obra/);
      assert.match(await balao.textContent(), /•/, 'telefone do autor mascarado');
      assert.doesNotMatch(await balao.textContent(), /5565988887777/);
      assert.match(await balao.textContent(), /via Suporte J2A/);
      assert.match(await balao.textContent(), /Atendimento 2026-000201/);

      // Mensagem ambígua: aparece no aviso e é associada a este atendimento.
      await page.waitForSelector('#grupo-pendentes');
      assert.match(await page.textContent('#grupo-pendentes'), /1 mensagem do grupo sem atendimento definido/);
      assert.match(await page.textContent('#grupo-pendentes'), /horário da entrega/);
      await page.locator('#grupo-pendentes [data-grupo-associar="cm_g4"]').click();
      await page.waitForSelector('#grupo-pendentes', { state: 'detached' });

      // Correção: a mensagem do Carlos vai para o outro atendimento do grupo e sai desta linha do tempo.
      await balao.locator('[data-grupo-corrigir]').click();
      await page.selectOption('[data-grupo-destino="cm_g1"]', 'cv_grp02');
      await page.click('[data-grupo-associar="cm_g1"]');
      await page.waitForFunction(() => !document.getElementById('lista-mensagens')?.textContent.includes('material da etapa 2'));
      assert.equal(await semRolagemHorizontal(page), true);

      const aud = await page.evaluate(async (api) => (await (await fetch(`${api}/auditoria?acao=grupo.associacao&limite=20`)).json()).itens, t.api);
      assert.equal(aud.length, 2);
      assert.ok(aud.some(a => /2026-000201 → 2026-000202/.test(a.resumo)));
      assert.deepEqual(t.erros, []);
      assert.deepEqual(t.externas, []);
      assert.deepEqual(t.iaCommand, []);
    } finally { await t.fechar(); }
  });
}
