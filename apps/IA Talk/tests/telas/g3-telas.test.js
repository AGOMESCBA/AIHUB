'use strict';

// G3 (Antigravity) — testes funcionais em Playwright para:
//   - frontend/painel.html
//   - frontend/mensagens.html
//   - frontend/eventos.html
//   - frontend/auditoria.html
// Executados contra o servidor simulado em memória.

const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { criarServidorSimulado } = require('../../backend/simulado/servidor-simulado');

let sim;
let baseUrl;
let browser;

test.before(async () => {
  sim = criarServidorSimulado({ intervaloLogMs: 1000, intervaloQrMs: 20000 });
  const addr = await sim.iniciar(0, '127.0.0.1');
  baseUrl = `http://127.0.0.1:${addr.port}/app/ia-talk`;
  browser = await chromium.launch({ headless: true });
});

test.after(async () => {
  await browser?.close();
  await sim?.fechar();
});

async function novaPagina() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const erros = [];
  page.on('pageerror', (err) => erros.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') erros.push(msg.text());
  });
  return { ctx, page, erros };
}

test('G3 painel.html: exibe KPIs, pendências com link, canais mascarados e tempo real via Socket.IO', async () => {
  const { ctx, page, erros } = await novaPagina();
  try {
    await page.goto(`${baseUrl}/painel.html`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#conteudo-painel:not([hidden])');
    await page.waitForFunction(() => document.getElementById('rt-texto')?.textContent?.includes('Tempo real ativo'));

    // 4 canais da J2A no simulado (3 institucionais + o individual Diretoria); o da Horizonte não conta.
    assert.match(await page.textContent('#kpi-canais'), /1\s*\/\s*4/);
    assert.match(await page.textContent('#kpi-tempo'), /1,8 s/);

    const txtPend = await page.textContent('#lista-pendencias');
    assert.match(txtPend, /resultado desconhecido/i);
    assert.match(txtPend, /Financeiro/);
    assert.match(txtPend, /Webhook do IA Command/);
    assert.equal(await page.locator('#lista-pendencias button[data-link-idx]').count(), 3);

    const txtCanais = await page.textContent('#lista-canais');
    assert.match(txtCanais, /Suporte J2A/);
    assert.match(txtCanais, /••••/);
    assert.equal(txtCanais.includes('5565999900001'), false, 'número completo nunca pode aparecer');

    // Movimento: lista única com origem, situação e "Abrir" para a análise; filtro de problemas.
    await page.waitForSelector('#lista-movimento .tlk-mov');
    const totalMov = await page.locator('#lista-movimento .tlk-mov').count();
    assert.ok(totalMov > 0);
    assert.ok(await page.locator('#lista-movimento [data-abrir]').count() > 0, 'cada item leva à tela de análise');
    assert.equal((await page.textContent('#lista-movimento')).includes('5565999900001'), false, 'movimento só com contato mascarado');
    await page.check('#m-problemas');
    await page.waitForFunction((n) => document.querySelectorAll('#lista-movimento .tlk-mov').length < n, totalMov);
    const gravidades = await page.$$eval('#lista-movimento .tlk-mov', (lis) => lis.map((li) => li.className));
    assert.ok(gravidades.every((c) => /tlk-mov--(erro|aviso)/.test(c)), 'só problemas');
    // Linha do tempo de um envio pelo olho.
    const olho = page.locator('#lista-movimento [data-linha]').first();
    await olho.click();
    await page.waitForFunction(() => { const ol = document.querySelector('.tlk-mov-linha'); return ol && !/Carregando/.test(ol.textContent); });

    assert.deepEqual(erros, []);
  } finally {
    await ctx.close();
  }
});

test('G3 mensagens.html: filtro por URL, linha do tempo, ações manuais só em desconhecida/falhou com confirmação inline e exportar CSV', async () => {
  const { ctx, page, erros } = await novaPagina();
  try {
    // Filtro vindo de link do painel (?estado=desconhecida)
    await page.goto(`${baseUrl}/mensagens.html?estado=desconhecida`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.tabulator-row');
    assert.equal(await page.inputValue('#f-estado'), 'desconhecida');

    const txtLista = await page.textContent('#tabela');
    assert.match(txtLista, /Resultado desconhecido/);
    assert.match(txtLista, /••••/);
    assert.equal(/\b55659999\d{5}\b/.test(txtLista), false, 'número completo nunca pode aparecer');

    // Exportar CSV usa os filtros atuais (estado=desconhecida)
    const promResp = page.waitForResponse((r) => r.url().includes('/api/admin/mensagens/exportar'));
    await page.click('#btn-exportar');
    const respExport = await promResp;
    assert.equal(respExport.status(), 200);
    assert.match(respExport.url(), /estado=desconhecida/);
    const csv = await respExport.text();
    assert.match(csv, /id;direcao;canal;aplicacao;contato;tipo;estado;correlacao;criada_em/);
    assert.match(csv, /desconhecida/);

    // Abre a primeira mensagem desconhecida: linha do tempo + ações manuais visíveis
    await page.locator('.tabulator-row').first().click();
    await page.waitForSelector('#corpo-detalhe:not([hidden])');
    assert.ok(await page.locator('#lista-timeline .tlk-timeline-item').count() >= 2);
    assert.equal(await page.isVisible('#acoes-manuais'), true);

    // Reenviar exige confirmação inline (explicando risco de duplicidade) e após confirmar oculta ações
    await page.click('#btn-reenviar');
    await page.waitForSelector('#confirm-acao:not([hidden])');
    assert.match(await page.textContent('#confirm-texto'), /duplicidade/i);
    const qtdTimelineAntes = await page.locator('#lista-timeline .tlk-timeline-item').count();
    await page.click('#btn-confirm-executar');
    await page.waitForFunction(() => document.getElementById('detalhe-pill')?.textContent?.includes('Aceita'));
    assert.equal(await page.locator('#lista-timeline .tlk-timeline-item').count(), qtdTimelineAntes + 1);
    assert.equal(await page.isHidden('#acoes-manuais'), true, 'após virar aceita, ações manuais devem sumir');

    // Volta e testa "Dar como falha" na próxima mensagem desconhecida
    await page.click('#btn-voltar');
    await page.waitForSelector('#vista-lista:not([hidden])');
    await page.click('#btn-atualizar');
    await page.waitForSelector('.tabulator-row');
    await page.locator('.tabulator-row').first().click();
    await page.waitForSelector('#corpo-detalhe:not([hidden])');
    await page.click('#btn-dar-falha');
    await page.waitForSelector('#confirm-acao:not([hidden])');
    await page.click('#btn-confirm-executar');
    await page.waitForFunction(() => document.getElementById('detalhe-pill')?.textContent?.includes('Falhou'));
    // Estado 'falhou' mantém ações manuais disponíveis
    assert.equal(await page.isVisible('#acoes-manuais'), true);

    // Mensagem com estado 'lida' NÃO pode exibir ações manuais
    await page.goto(`${baseUrl}/mensagens.html?id=msg_ex001`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#corpo-detalhe:not([hidden])');
    assert.match(await page.textContent('#detalhe-pill'), /Lida/);
    assert.equal(await page.isHidden('#acoes-manuais'), true, 'estado lida não pode mostrar Reenviar/Dar como falha');

    assert.deepEqual(erros, []);
  } finally {
    await ctx.close();
  }
});

test('G3 eventos.html: filtro por URL, linha do tempo de tentativas, corpo JSON e Reentregar inline', async () => {
  const { ctx, page, erros } = await novaPagina();
  try {
    await page.goto(`${baseUrl}/eventos.html?situacao=falhando`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.tabulator-row');
    assert.equal(await page.inputValue('#f-situacao'), 'falhando');
    assert.match(await page.textContent('#tabela'), /Falhando/);

    await page.locator('.tabulator-row').first().click();
    await page.waitForSelector('#corpo-detalhe:not([hidden])');
    assert.ok(await page.locator('#lista-tentativas .tlk-timeline-item').count() >= 1);
    assert.match(await page.textContent('#detalhe-corpo'), /"mensagem_id"/);

    await page.click('#btn-reentregar');
    await page.waitForSelector('#confirm-reentregar:not([hidden])');
    await page.click('#btn-confirm-executar');
    await page.waitForFunction(() => document.getElementById('detalhe-pill')?.textContent?.includes('Pendente'));

    assert.deepEqual(erros, []);
  } finally {
    await ctx.close();
  }
});

test('G3 auditoria.html: carrega registros com IP mascarado, filtra por ação e abre detalhe somente leitura', async () => {
  const { ctx, page, erros } = await novaPagina();
  try {
    await page.goto(`${baseUrl}/auditoria.html`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.tabulator-row');
    const txtLista = await page.textContent('#tabela');
    assert.match(txtLista, /189\.40\.•••\.•••/);

    // Filtro por ação
    // Os filtros da consulta ficam recolhidos em "Mais filtros" (padrão de telas de listagem).
    const formAcao = await page.$eval('#f-acao', (el) => el.form?.id || '');
    const maisFiltros = page.locator(`[aria-controls="${formAcao}-painel-consulta"]`);
    if (formAcao && await maisFiltros.count() && await maisFiltros.getAttribute('aria-expanded') !== 'true') await maisFiltros.click();
    await page.selectOption('#f-acao', 'canal.');
    await page.waitForFunction(() => {
      const txt = document.getElementById('tabela')?.textContent || '';
      return txt.includes('canal.reconectar') && !txt.includes('email_envio.testado');
    });

    // Detalhe em página (somente leitura)
    await page.locator('.tabulator-row').first().click();
    await page.waitForSelector('#vista-detalhe:not([hidden])');
    assert.match(await page.textContent('#vista-detalhe'), /Somente leitura/);
    assert.match(await page.textContent('#meta-auditoria'), /189\.40\.•••\.•••/);

    await page.click('#btn-voltar');
    await page.waitForSelector('#vista-lista:not([hidden])');

    assert.deepEqual(erros, []);
  } finally {
    await ctx.close();
  }
});
