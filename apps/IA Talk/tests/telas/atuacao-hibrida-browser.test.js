'use strict';

// Exercita o formulário híbrido usando adaptador local e rede bloqueada.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

test('configura institucional e individual sem conectar o WhatsApp', async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.route('**/*', route => route.abort());
    await page.setContent('<main id="raiz"></main>');
    await page.addScriptTag({ path: path.resolve(__dirname, '../../frontend/js/telas/atuacao-hibrida.js') });
    await page.evaluate(() => {
      window.salvos = [];
      window.autorizados = [];
      window.canalAtuacao = { id: 'c1', tipo: 'institucional', setores: 'todos', titular: null, autorizados: [] };
      window.TalkAtuacaoHibrida.montar(document.getElementById('raiz'), {
        carregar: async () => ({ canal: window.canalAtuacao, setores: [{ id: 's1', nome: 'Suporte' }],
          usuarios: [{ id: 'u1', nome: 'Ana' }, { id: 'u2', nome: 'Bia' }] }),
        salvar: async dados => { window.salvos.push(dados); window.canalAtuacao = { ...window.canalAtuacao, tipo: dados.tipo,
          setores: dados.tipo === 'institucional' && dados.setor_ids.length ? [{ id: 's1', nome: 'Suporte' }] : 'todos',
          titular: dados.tipo === 'individual' ? { id: dados.titular_id, nome: 'Ana' } : null,
          autorizados: dados.tipo === 'individual' ? [{ id: 'u1', nome: 'Ana', pode_ver: true, pode_enviar: true, origem: 'titular' }] : [] };
          return window.canalAtuacao; },
        autorizar: async (usuarioId, permissao) => { window.autorizados.push({ usuarioId, ...permissao });
          window.canalAtuacao = { ...window.canalAtuacao, autorizados: [...window.canalAtuacao.autorizados,
            { id: usuarioId, nome: 'Bia', ...permissao, origem: 'concedida' }] }; return window.canalAtuacao; },
        revogar: async (usuarioId) => { window.canalAtuacao = { ...window.canalAtuacao,
          autorizados: window.canalAtuacao.autorizados.filter(a => a.id !== usuarioId) }; return window.canalAtuacao; },
      });
    });
    await page.getByLabel('Suporte').check();
    await page.getByRole('button', { name: 'Salvar configuração' }).click();
    await page.getByText('Configuração salva.').waitFor();
    assert.deepEqual(await page.evaluate(() => window.salvos[0]), { tipo: 'institucional', setor_ids: ['s1'] });
    await page.getByLabel('Individual — vinculado a um titular').check();
    await page.selectOption('#atuacao-titular', 'u1');
    await page.getByRole('button', { name: 'Salvar configuração' }).click();
    await page.waitForFunction(() => window.salvos.length === 2);
    assert.deepEqual(await page.evaluate(() => window.salvos[1]), { tipo: 'individual', titular_id: 'u1' });
    assert.equal(await page.locator('input[value="s1"]').isVisible(), false);
    await page.getByRole('combobox').last().selectOption('u2');
    await page.getByLabel('Pode enviar').check();
    await page.getByRole('button', { name: 'Salvar autorização' }).click();
    await page.getByText('Bia — Pode ver · Pode enviar').waitFor();
    assert.deepEqual(await page.evaluate(() => window.autorizados[0]), { usuarioId: 'u2', pode_ver: true, pode_enviar: true });
    await page.getByRole('button', { name: 'Revogar' }).click();
    await page.getByText('Autorização revogada.').waitFor();
    assert.equal(await page.getByText('Bia — Pode ver · Pode enviar').count(), 0);
  } finally { await browser.close(); }
});

test('falha do servidor é mostrada e nomes não executam código HTML', async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.route('**/*', route => route.abort());
    await page.setContent('<main id="raiz"></main>');
    await page.addScriptTag({ path: path.resolve(__dirname, '../../frontend/js/telas/atuacao-hibrida.js') });
    await page.evaluate(() => window.TalkAtuacaoHibrida.montar(document.getElementById('raiz'), {
      carregar: async () => ({ canal: { tipo: 'institucional', setores: 'todos' },
        setores: [{ id: 's1', nome: '<img src=x>' }], usuarios: [] }),
      salvar: async () => { throw new Error('Sem permissão para alterar.'); },
    }));
    await page.getByRole('button', { name: 'Salvar configuração' }).click();
    await page.getByText('Sem permissão para alterar.').waitFor();
    assert.equal(await page.locator('#raiz img').count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Salvar configuração' }).isEnabled(), true);
  } finally { await browser.close(); }
});
