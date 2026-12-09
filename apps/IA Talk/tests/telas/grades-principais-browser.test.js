'use strict';
// Verifica agrupamento, filtros e tela cheia nas grades iniciais com o servidor simulado.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium, expect } = require('playwright/test');
const { criarServidorSimulado } = require('../../backend/simulado/servidor-simulado');

const casos = [
  ['canais', '#tabela', 7, 'Estado'],
  ['mensagens', '#tabela-conversas', 9, 'Setor'],
  ['mensagens', '#tabela', 8, 'Estado', '#aba-envios'],
  ['eventos', '#tabela', 6, 'Situação'],
  ['aplicacoes', '#tabela', 7, 'Situação'],
  ['modelos', '#tabela', 8, 'Situação'],
  ['envios-api', '#tabela', 5, 'Descrição do lote'],
  ['usuarios', '#tabela', 7, 'Papel'],
  ['auditoria', '#tabela', 6, 'Ação'],
  ['empresas', '#tabela', 6, 'Situação'],
  ['listas-destinatarios', '#tabela-listas', 4, 'Situação'],
];
const pastaCapturas = process.env.IA_TALK_CAPTURAS_GRADES;

/** Grava evidências visuais somente quando uma pasta de saída é informada. */
async function capturar(page, nome) {
  if (pastaCapturas) await page.screenshot({ path: path.join(pastaCapturas, `${nome}.png`) });
}

/** Espera pelo primeiro desenho e confere a estrutura de controles da grade. */
async function conferirGrade(page, seletor, quantidade, campo, captura) {
  const tabela = page.locator(seletor);
  const grade = tabela.locator('xpath=..');
  const barra = grade.locator('.tlk-grade-barra');
  const agrupar = barra.getByRole('button', { name: 'Agrupar campos' });
  const telaCheia = barra.getByRole('button', { name: 'Tela cheia', exact: true });
  await expect(tabela.locator('.tabulator-header-filter')).toHaveCount(quantidade);
  await expect(agrupar).toHaveAttribute('aria-expanded', 'false');
  if (seletor === '#tabela-listas') {
    const filtro = tabela.locator('.tabulator-header-filter input').first();
    await filtro.click();
    await filtro.fill('Lista de teste 59');
    await filtro.press('End');
    await expect(tabela.locator('.tabulator-row')).toHaveCount(1);
    await expect(tabela.locator('.tabulator-row')).toContainText('Lista de teste 59');
    await filtro.clear();
    await filtro.press('Backspace');
  }
  await agrupar.click();
  const chip = barra.locator('.ggp-chip-avail').getByText(campo, { exact: true });
  await chip.click();
  await expect(barra.locator('.ggp-chip-active')).toHaveCount(1);
  if (seletor === '#tabela-listas') await capturar(page, `${captura}-agrupamento`);
  const seta = grade.locator('.tlk-grade-grupo > button');
  await seta.click();
  await expect(seta).toHaveAttribute('aria-expanded', 'false');
  await telaCheia.click();
  const cheia = await grade.boundingBox();
  const tamanho = await page.evaluate(() => ({ width: document.documentElement.clientWidth, height: document.documentElement.clientHeight }));
  assert.ok(cheia && cheia.x === 0 && cheia.y === 0 && cheia.width >= tamanho.width - 1 && cheia.height >= tamanho.height - 1, JSON.stringify({ cheia, tamanho }));
  if (seletor === '#tabela-listas') {
    const lista = tabela.locator('.tabulator-tableholder');
    await expect.poll(() => lista.evaluate((el) => el.scrollHeight > el.clientHeight && el.getBoundingClientRect().bottom <= innerHeight + 1)).toBe(true);
    await capturar(page, `${captura}-tela-cheia`);
  }
  await page.keyboard.press('Escape');
  await expect(telaCheia).toHaveAttribute('aria-pressed', 'false');
}

test('Grades principais do IA Talk seguem o mesmo padrão', async () => {
  const simulado = criarServidorSimulado({ intervaloLogMs: 60_000, intervaloQrMs: 60_000, intervaloConversaMs: 0, log: { info() {}, warn() {}, error() {}, log() {} } });
  const endereco = await simulado.iniciar(0, '127.0.0.1');
  const base = `http://127.0.0.1:${endereco.port}/app/ia-talk`;
  const browser = await chromium.launch({ headless: true });
  try {
    if (pastaCapturas) await fs.mkdir(pastaCapturas, { recursive: true });
    for (const [width, tema] of [[1440, 'claro'], [390, 'escuro']]) {
      const context = await browser.newContext({ viewport: { width, height: 850 } });
      const page = await context.newPage();
      const falhas = [];
      page.on('pageerror', (erro) => falhas.push(erro.message));
      await page.addInitScript((tema) => localStorage.setItem('talk_tema', tema === 'escuro' ? 'dark' : 'light'), tema);
      await page.route('**/api/admin/modelos', (route) => route.fulfill({ json: { itens: [{ id: 'mdl_teste', nome: 'Aviso de teste', codigo: 'aviso_teste', descricao: 'Texto simulado', situacao: 'ativo', versao: 1, variaveis: [] }] } }));
      await page.route('**/api/admin/lotes?*', (route) => route.fulfill({ json: { itens: [{ id: 'lote_teste', criado_em: '2026-12-08T15:00:00Z', desc_lote: 'Lote de teste', resumo: { aceitos: 1 }, envios: { total: 1 } }] } }));
      await page.route('**/api/admin/listas-destinatarios', (route) => route.fulfill({ json: { itens: Array.from({ length: 60 }, (_, i) => ({ id: `lista_${i}`, nome: `Lista de teste ${i}`, ativa: true, membros_count: 2 })) } }));
      for (const [nome, seletor, quantidade, campo, aba] of casos) {
        await page.goto(`${base}/${nome}.html`);
        if (aba) await page.locator(aba).click();
        const captura = `${nome}${aba || ''}-${width}-${tema}`.replace('#', '-');
        await conferirGrade(page, seletor, quantidade, campo, captura);
        await capturar(page, captura);
        assert.deepEqual(falhas.splice(0), [], nome);
      }
      await context.close();
    }

    for (const [width, tema] of [[1440, 'escuro'], [390, 'claro']]) {
      const page = await browser.newPage({ viewport: { width, height: 850 } });
      await page.addInitScript((tema) => localStorage.setItem('talk_tema', tema === 'escuro' ? 'dark' : 'light'), tema);
      let resolver;
      let modo = 'carregando';
      await page.route('**/api/admin/listas-destinatarios', async (route) => {
        if (modo === 'carregando') await new Promise((r) => { resolver = r; });
        return modo === 'erro'
          ? route.fulfill({ status: 500, json: { erro: { mensagem: 'Erro de teste' } } })
          : route.fulfill({ json: { itens: [] } });
      });
      await page.goto(`${base}/listas-destinatarios.html`);
      await expect(page.getByText('Carregando listas…', { exact: true })).toBeVisible();
      await capturar(page, `listas-${width}-${tema}-carregando`);
      await expect.poll(() => typeof resolver).toBe('function');
      modo = 'vazio';
      resolver();
      await expect(page.getByText('Nenhuma lista cadastrada.', { exact: false })).toBeVisible();
      await capturar(page, `listas-${width}-${tema}-vazio`);
      modo = 'erro';
      await page.getByRole('button', { name: 'Atualizar', exact: false }).click();
      await expect(page.locator('#estado-listas')).toBeVisible();
      await expect(page.locator('#estado-listas button')).toBeVisible();
      await capturar(page, `listas-${width}-${tema}-erro`);
      await page.close();
    }
  } finally {
    await browser.close();
    await simulado.fechar();
  }
});
