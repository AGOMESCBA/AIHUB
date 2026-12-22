'use strict';

// Executado pelo atualizador sem iniciar o IAHub, ler .env ou usar perfis reais.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');

function verificarNode() {
  const pkg = require('../package.json');
  const lock = require('../package-lock.json');
  for (const [nome, faixa] of Object.entries(pkg.dependencies)) {
    const pasta = 'node_modules/' + nome;
    assert.equal(lock.packages[''].dependencies[nome], faixa, nome + ' divergente no lock');
    assert.equal(require(path.join(root, pasta, 'package.json')).version,
      lock.packages[pasta].version, nome + ' com versao inesperada');
    require.resolve(nome);
  }

  // Simular a reversao confere todos os trechos aplicados sem escrever nos fontes.
  const { parsePatchFile } = require('patch-package/dist/patch/parse');
  const { reversePatch } = require('patch-package/dist/patch/reverse');
  const { executeEffects } = require('patch-package/dist/patch/apply');
  const dir = path.join(root, 'patches');
  for (const nome of fs.readdirSync(dir).filter(n => n.endsWith('.patch'))) {
    const patch = parsePatchFile(fs.readFileSync(path.join(dir, nome), 'utf8'));
    assert.ok(patch.length, 'Patch vazio: ' + nome);
    executeEffects(reversePatch(patch), { cwd: root, dryRun: true, bestEffort: false });
  }
  const db = require('better-sqlite3')(':memory:');
  try {
    assert.equal(db.prepare('SELECT 1').pluck().get(), 1);
  } finally {
    db.close();
  }
  require('whatsapp-web.js');
  require('puppeteer');
  require('playwright');
}

async function verificarNavegador(tipo, executablePath) {
  const opcoes = { headless: true, timeout: 20000, args: ['--disable-background-networking'] };
  if (tipo === 'chromium') {
    // O modo headless pode usar outro binário. Conferir também o Chromium completo.
    fs.accessSync(require('playwright').chromium.executablePath(), fs.constants.X_OK);
  }
  const browser = tipo === 'chromium'
    ? await require('playwright').chromium.launch(opcoes)
    : await require('puppeteer-core').launch({ ...opcoes, executablePath });
  try {
    const page = await browser.newPage();
    assert.equal(await page.evaluate(() => 1 + 1), 2);
  } finally {
    await browser.close();
  }
}

async function main() {
  const [, , tipo, caminho] = process.argv;
  if (tipo === 'node') return verificarNode();
  assert.ok(['chromium', 'chrome'].includes(tipo), 'Verificacao desconhecida');
  await verificarNavegador(tipo, caminho);
}

main().catch(erro => {
  console.error(erro.message);
  process.exitCode = 1;
});
