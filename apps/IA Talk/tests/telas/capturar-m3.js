'use strict';

// Mensageria (contratos §17) — capturas das telas Modelos de mensagem, Envios por API e da seção
// "Envio pela API" do grupo corporativo, em tests/telas/capturas/: 1440 e 390 px, temas claro e
// escuro, com dados, vazio, carregando e erro. Servidor real em memória (mensageria-ambiente.js) e,
// para a aba de grupos, o simulado. Dados fictícios. — J2A Consultoria
//   node "apps/IA Talk/tests/telas/capturar-m3.js"

const path = require('path');
const { chromium } = require('playwright');
const { criarAmbiente } = require('./mensageria-ambiente');
const { criarServidorSimulado } = require('../../backend/simulado/servidor-simulado');

const DIR = path.join(__dirname, 'capturas');
const TAMANHOS = [[1440, 'claro'], [1440, 'escuro'], [390, 'claro'], [390, 'escuro']];

async function contexto(browser, largura, tema, cookies = []) {
  const ctx = await browser.newContext({ viewport: { width: largura, height: largura > 600 ? 900 : 844 } });
  await ctx.addInitScript((t) => { try { if (t === 'escuro') localStorage.setItem('talk_tema', 'dark'); else localStorage.removeItem('talk_tema'); } catch (_) { /* sem storage */ } }, tema);
  if (cookies.length) await ctx.addCookies(cookies);
  return ctx;
}
async function foto(page, nome, { inteira = false } = {}) {
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(DIR, nome), fullPage: inteira });
  console.log(`capturas/${nome}`);
}

async function semear(amb) {
  const { A, admin, lote, rodada } = amb;
  const m = (await admin(A, '/modelos', 'POST', { pronto: 'msg_se_chamado', canal_id: 'cn_alfa' })).corpo;
  await admin(A, '/modelos', 'POST', { codigo: 'aviso_manutencao', nome: 'Aviso de manutenção', canal_id: 'cn_alfa', descricao: 'Janela de manutenção programada.',
    texto: 'Olá, {{nome}}. Haverá manutenção em {{data}}.\n{{observacao}}',
    variaveis: [{ nome: 'nome', obrigatoria: true, exemplo: 'Maria' }, { nome: 'data', obrigatoria: true, exemplo: '10/12 às 22h' }, { nome: 'observacao', exemplo: 'Duração prevista: 1 h.' }] });
  const tk = (await admin(A, `/modelos/${m.id}/tokens`, 'POST', { apelido: 'SoftExpert' })).corpo.token;
  await admin(A, '/grupos-integracao/cwg_alfa', 'PUT', { codigo: 'suporte_cliente_alfa', api_liberado: true });
  await admin(A, '/grupos-integracao/cwg_alfa/autorizacoes', 'POST', { modelo_id: m.id });
  const v = { chamado: '36901', cliente: 'Empresa Exemplo', usuario: 'Maria Silva', descricao: 'Erro ao acessar o sistema' };
  await lote(tk, [
    { referencia_externa: 'SE-36901-1', modelo: 'msg_se_chamado', destino: { tipo: 'telefone', numero: '+5565999990010' }, variaveis: { ...v, retorno: 'Acesso restabelecido.' } },
    { referencia_externa: 'SE-36901-2', modelo: 'msg_se_chamado', destino: { tipo: 'grupo', codigo: 'suporte_cliente_alfa' }, variaveis: v },
    { referencia_externa: 'SE-36901-3', modelo: 'msg_se_chamado', destino: { tipo: 'telefone', numero: '+5565999990011' }, variaveis: { chamado: '36902' } },
  ], 'cap-0001', { referencia_lote: 'SE-RODADA-0930' });
  await lote(A.token, [{ referencia_externa: 'ERP-77', canal: 'cn_alfa', destino: { tipo: 'telefone', numero: '+5565999990012' }, texto: 'Pedido 77 faturado.' }], 'cap-0002');
  await rodada(4);
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const amb = await criarAmbiente();
  try {
    await semear(amb);
    const cA = amb.cookiePara(amb.A); const cB = amb.cookiePara(amb.B);
    for (const [largura, tema] of TAMANHOS) {
      const ctx = await contexto(browser, largura, tema, cA);
      const page = await ctx.newPage();
      const sufixo = `${largura}-${tema}.png`;
      await page.goto(`${amb.base}/modelos.html`, { waitUntil: 'networkidle' });
      await foto(page, `m3-modelos-lista-${sufixo}`);
      await page.click('#btn-prontos');
      await foto(page, `m3-modelos-prontos-${sufixo}`);
      await page.goto(`${amb.base}/modelos.html`, { waitUntil: 'networkidle' });
      await page.locator('.tabulator-row', { hasText: 'Aviso de manutenção' }).first().click();
      await page.waitForSelector('#vista-detalhe:not([hidden])');
      await foto(page, `m3-modelos-editor-${sufixo}`, { inteira: true });
      await page.click('#aba-previa');
      await page.click('#btn-previa');
      await page.waitForSelector('#previa:not([hidden])');
      await foto(page, `m3-modelos-previa-${sufixo}`);
      await page.click('#aba-tokens');
      await page.fill('#c-apelido', `Portal ${largura}${tema}`);
      await page.click('#btn-gerar-token');
      await page.waitForSelector('#quadro-token-novo:not([hidden])');
      await page.evaluate(() => { document.getElementById('valor-token-novo').textContent = 'tk_live_EXEMPLO_FICTICIO_PARA_CAPTURA'; });
      await foto(page, `m3-modelos-token-${sufixo}`);
      await page.goto(`${amb.base}/envios-api.html`, { waitUntil: 'networkidle' });
      await foto(page, `m3-envios-lista-${sufixo}`);
      await page.locator('.tabulator-row', { hasText: 'SE-RODADA-0930' }).first().click();
      await page.waitForSelector('#conteudo-detalhe:not([hidden])');
      await foto(page, `m3-envios-detalhe-${sufixo}`, { inteira: true });
      await ctx.close();
    }

    // Estados: vazio (empresa B), carregando (resposta retida) e erro (500), nas duas telas.
    for (const [largura, tema] of [[1440, 'claro'], [390, 'escuro']]) {
      const sufixo = `${largura}-${tema}.png`;
      for (const [tela, rota] of [['modelos', /\/api\/admin\/modelos(\?|$)/], ['envios', /\/api\/admin\/lotes(\?|$)/]]) {
        const arquivo = tela === 'modelos' ? 'modelos.html' : 'envios-api.html';
        let ctx = await contexto(browser, largura, tema, cB);
        let page = await ctx.newPage();
        await page.goto(`${amb.base}/${arquivo}`, { waitUntil: 'networkidle' });
        await foto(page, `m3-${tela}-vazio-${sufixo}`);
        await ctx.close();

        ctx = await contexto(browser, largura, tema, cA);
        page = await ctx.newPage();
        await page.route(rota, () => { /* nunca responde: fica carregando */ });
        await page.goto(`${amb.base}/${arquivo}`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('.tlk-estado--carregando');
        await foto(page, `m3-${tela}-carregando-${sufixo}`);
        await ctx.close();

        ctx = await contexto(browser, largura, tema, cA);
        page = await ctx.newPage();
        await page.route(rota, (r) => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ erro: { codigo: 'erro_interno', mensagem: 'Não foi possível consultar agora. Tente de novo.' } }) }));
        await page.goto(`${amb.base}/${arquivo}`, { waitUntil: 'networkidle' });
        await foto(page, `m3-${tela}-erro-${sufixo}`);
        await ctx.close();
      }
    }

    // Seção "Envio pela API" no editor do grupo (simulado).
    for (const [largura, tema] of [[1440, 'claro'], [1440, 'escuro'], [390, 'claro']]) {
      const sim = criarServidorSimulado({ intervaloLogMs: 60_000, intervaloQrMs: 60_000, intervaloConversaMs: 600_000, log: { info() {}, warn() {}, error() {}, log() {} } });
      const addr = await sim.iniciar(0, '127.0.0.1');
      const base = `http://127.0.0.1:${addr.port}/app/ia-talk`;
      const ctx = await contexto(browser, largura, tema);
      const page = await ctx.newPage();
      await page.goto(`${base}/canais.html?id=cn_suporte`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#vista-detalhe:not([hidden])');
      await page.click('#aba-grupos');
      await page.waitForSelector('#grupos-lista li[data-grupo-ref]');
      await page.locator('#grupos-lista li', { hasText: 'Obra Centro' }).locator('[data-configurar]').click();
      await page.waitForSelector('#grupo-api-form');
      await page.fill('#grupo-api-codigo', 'obra_centro');
      await page.check('#grupo-api-liberado');
      await page.click('#grupo-api-salvar');
      await page.waitForFunction(() => /Liberação salva/.test(document.getElementById('grupos-status').textContent));
      await page.selectOption('#grupo-api-alvo', 'aplicacao:app_iacommand');
      await page.click('#grupo-api-autorizar');
      await page.waitForSelector('[data-api-autorizacao]');
      await page.locator('#grupo-api').scrollIntoViewIfNeeded();
      await foto(page, `m3-grupo-api-${largura}-${tema}.png`);
      await ctx.close();
      await sim.fechar();
    }
  } finally {
    await browser.close();
    await amb.fechar();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
