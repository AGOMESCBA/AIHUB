'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

test('cadastro de listas seleciona usuários e permite ampliar a grade', async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage({viewport:{width:390,height:844}});
    const frontend=path.join(__dirname,'../../frontend');
    const ui=path.join(__dirname,'../../../../packages/ui/frontend');
    let salvo;
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url()), pathname=url.pathname;
      if(pathname.endsWith('/listas-destinatarios.html')) return route.fulfill({contentType:'text/html',body:fs.readFileSync(path.join(frontend,'listas-destinatarios.html'))});
      const arquivo = pathname.replace('/app/ia-talk/', '');
      if (/^(?:js|ui|css|vendor)\/[a-z0-9/._-]+\.(?:js|css)$/.test(arquivo)) {
        const origem = arquivo.startsWith('ui/') ? path.join(ui, arquivo.slice(3)) : path.join(frontend, arquivo);
        return route.fulfill({contentType: arquivo.endsWith('.css') ? 'text/css' : 'text/javascript', body: fs.readFileSync(origem)});
      }
      if(pathname.endsWith('/api/admin/listas-destinatarios/opcoes')) return route.fulfill({json:{usuarios:[{id:'usr_1',nome:'Ana',telefone_mascarado:'***1234'}]}});
      if(pathname.endsWith('/api/admin/listas-destinatarios')) {
        if(route.request().method()==='POST') { salvo=route.request().postDataJSON(); return route.fulfill({status:201,json:{id:'lst_1'}}); }
        return route.fulfill({json:{itens:salvo?[{...salvo,id:'lst_1',membros_count:salvo.membros.length}]:[]}});
      }
      return route.fulfill({status:404,body:''});
    });
    await page.goto('https://test.invalid/app/ia-talk/listas-destinatarios.html');
    await page.getByText('Nenhuma lista cadastrada.',{exact:false}).waitFor();
    const grupo = page.getByRole('button', { name: 'Agrupar campos' });
    assert.equal(await grupo.getAttribute('aria-expanded'), 'false');
    await page.getByRole('button', { name: 'Tela cheia', exact: true }).click();
    assert.equal(await page.locator('#painel-grade').evaluate(e=>e.classList.contains('tlk-grade-cheia')),true);
    await page.keyboard.press('Escape');
    await page.locator('#nova').click();
    await page.locator('[name=nome]').fill('Equipe de suporte');
    await page.getByText('Ana',{exact:true}).click();
    await page.locator('#formulario button[type=submit]').click();
    await page.getByText('Lista salva.').waitFor();
    assert.deepEqual(salvo.membros,['usr_1']);
    assert.equal(await page.getByText('Equipe de suporte',{exact:true}).count(),1);
    await grupo.click();
    await page.locator('.ggp-chip-avail').getByText('Situação', { exact: true }).click();
    await page.locator('.tabulator-group').getByText('Ativa', { exact: false }).first().waitFor();
  } finally { await browser.close(); }
});
