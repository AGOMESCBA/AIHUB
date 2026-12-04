const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

test('tela lista registros sem executar HTML da fonte e importa exemplos', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const frontend = path.join(__dirname, '../frontend');
    let agendaEnviada;
    const consultas = [];
    const noticia = { id: 1, sistema: 'TOTVS Protheus', fonte: 'Fonte', titulo: '<img src=x onerror=alert(1)> Protheus', conteudo: 'Conteúdo', url: 'javascript:alert(1)', links: [{ titulo: 'link inseguro', url: 'javascript:alert(1)' }], conteudo_limitado: 1, ativa: 1, publicada_em: '2000-01-01' };
    const outra = { id: 2, sistema: 'SoftExpert Suite', fonte: 'SoftExpert', titulo: 'Novidade SoftExpert', conteudo: 'Conteúdo', url: 'https://softexpert.com/', links: [{ titulo: 'Manual PDF', url: 'https://softexpert.com/manual.pdf' }], ativa: 1, publicada_em: '2099-01-01' };
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      consultas.push(url.pathname);
      if (url.pathname === '/noticias.html') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(frontend, 'noticias.html')) });
      if (url.pathname === '/noticias-agendamento.html') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(frontend, 'noticias-agendamento.html')) });
      if (url.pathname === '/noticias-historico.html') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(frontend, 'noticias-historico.html')) });
      if (url.pathname.endsWith('/js/noticias.js')) return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(frontend, 'js/noticias.js')) });
      if (url.pathname === '/api/ia-service/noticias/fontes/exemplos') return route.fulfill({ json: { incluidos: 1, noticiasIncluidas: 1 } });
      if (url.pathname === '/api/ia-service/noticias/fontes') return route.fulfill({ json: [] });
      if (url.pathname === '/api/ia-service/noticias/registros') return route.fulfill({ json: [noticia, outra] });
      if (url.pathname === '/api/ia-service/noticias/registros/1/situacao') { noticia.ativa = route.request().postDataJSON().ativa ? 1 : 0; return route.fulfill({ json: { ativa: !!noticia.ativa } }); }
      if (url.pathname === '/api/ia-service/noticias/coletas' || url.pathname === '/api/ia-service/noticias/grupos') return route.fulfill({ json: [] });
      if (url.pathname === '/api/ia-service/noticias/envios') return route.fulfill({ json: { pessoas: [], grupos: [] } });
      if (url.pathname === '/api/ia-service/noticias/agenda') {
        if (route.request().method() === 'PUT') agendaEnviada = route.request().postDataJSON();
        return route.fulfill({ json: { ativa: false, intervaloMinutos: 1440, tipo: 'intervalo', horario: {}, timezone: 'America/Manaus', destinatarios: [], grupos: [], proximaEm: null } });
      }
      return route.fulfill({ status: 200, body: '' });
    });
    await page.goto('https://test.invalid/noticias.html');
    await page.waitForSelector('#registros article');
    assert.equal(await page.locator('#registros article h2').first().textContent(), noticia.titulo);
    assert.equal(await page.locator('#registros img').count(), 0);
    assert.equal(await page.locator('#registros article').first().locator('a[href]').count(), 0);
    assert.match(await page.locator('#registros article').first().textContent(), /limitados/);
    await page.selectOption('#filtro-sistema', 'SoftExpert Suite');
    assert.equal(await page.locator('#registros article').count(), 1);
    await page.locator('#registros summary').click();
    assert.equal(await page.getByRole('link', { name: 'Manual PDF' }).getAttribute('href'), 'https://softexpert.com/manual.pdf');
    await page.selectOption('#filtro-sistema', '');
    await page.selectOption('#filtro-idade', 'antiga');
    assert.equal(await page.locator('#registros article').count(), 1);
    await page.getByRole('button', { name: 'Inativar notícia' }).click();
    await page.waitForFunction(() => document.querySelector('#mensagem').textContent.includes('Notícia inativada'));
    assert.equal(await page.locator('#registros article').count(), 0);
    await page.selectOption('#filtro-situacao', 'inativas');
    await page.getByRole('button', { name: 'Reativar notícia' }).click();
    await page.waitForFunction(() => document.querySelector('#mensagem').textContent.includes('Notícia reativada'));
    await page.selectOption('#filtro-situacao', 'ativas');
    await page.selectOption('#filtro-idade', 'todas');
    await page.click('#exemplos');
    await page.waitForFunction(() => document.querySelector('#mensagem').textContent.includes('1 registro'));
    await page.click('#nova');
    await page.getByRole('button', { name: 'Ajuda: URL HTTPS' }).click();
    assert.equal(await page.locator('#ajuda-dialog').isVisible(), true);
    await page.getByRole('button', { name: 'Entendi' }).click();
    await page.click('#cancelar');
    const lista = page.locator('.lista-noticias').filter({ has: page.locator('#registros') });
    await lista.getByRole('button', { name: /Tela cheia/ }).click();
    assert.equal(await lista.evaluate(el => el.classList.contains('lista-cheia')), true);
    await page.keyboard.press('Escape');
    assert.equal(await lista.evaluate(el => el.classList.contains('lista-cheia')), false);
    assert.equal(await page.getByRole('link', { name: 'Guia de notícias' }).getAttribute('href'), '/iaservice/guia#noticias');
    await page.goto('https://test.invalid/noticias-agendamento.html');
    await page.waitForFunction(() => document.querySelector('#agenda [name=intervaloMinutos]').value === '1440');
    await page.getByRole('button', { name: 'Ajuda: Recorrência' }).click();
    assert.equal(await page.locator('#ajuda-dialog').isVisible(), true);
    assert.match(await page.locator('#ajuda-conteudo').textContent(), /Como preencher/);
    await page.getByRole('button', { name: 'Entendi' }).click();
    await page.locator('#agenda [name=destinatarios]').fill('Ana; 5592999999999');
    await page.getByRole('button', { name: 'Salvar agendamento' }).click();
    await page.waitForFunction(() => document.querySelector('#mensagem').textContent.includes('Agendamento salvo'));
    assert.deepEqual(agendaEnviada.destinatarios, [{ nome: 'Ana', telefone: ' 5592999999999' }]);
    consultas.length = 0;
    await page.goto('https://test.invalid/noticias-historico.html');
    await page.waitForFunction(() => document.querySelector('#historico').textContent.includes('Nenhuma coleta'));
    assert.equal(await page.getByRole('heading', { name: 'Histórico de notícias' }).isVisible(), true);
    assert.equal(consultas.includes('/api/ia-service/noticias/registros'), false);
    assert.equal(consultas.includes('/api/ia-service/noticias/fontes'), false);
  } finally { await browser.close(); }
});
