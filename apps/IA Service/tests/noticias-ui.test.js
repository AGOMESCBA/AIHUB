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
    let agendaEnviada, execucaoSolicitada = 0, testeEnviado; const agendasTeste = [];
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
      if (url.pathname.endsWith('/js/noticias-agendamento.js')) return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(frontend, 'js/noticias-agendamento.js')) });
      if (url.pathname === '/api/ia-service/noticias/fontes/exemplos') return route.fulfill({ json: { incluidos: 1, noticiasIncluidas: 1 } });
      if (url.pathname === '/api/ia-service/noticias/fontes') return route.fulfill({ json: [{ id: 10, sistema: 'SoftExpert Suite', nome: 'Fonte de teste', url: 'https://softexpert.com/', observacao: '', ativa: false }] });
      if (url.pathname === '/api/ia-service/noticias/fontes/10/coletar') return route.fulfill({ json: { total: 2, filaRestante: 0, erros: [], situacao: 'concluida' } });
      if (url.pathname === '/api/ia-service/noticias/registros') return route.fulfill({ json: [noticia, outra] });
      if (url.pathname === '/api/ia-service/noticias/registros/1/situacao') { noticia.ativa = route.request().postDataJSON().ativa ? 1 : 0; return route.fulfill({ json: { ativa: !!noticia.ativa } }); }
      if (url.pathname === '/api/ia-service/noticias/coletas' || url.pathname === '/api/ia-service/noticias/grupos') return route.fulfill({ json: [] });
      if (url.pathname === '/api/ia-service/noticias/envios') return route.fulfill({ json: { pessoas: [], grupos: [] } });
      if (url.pathname === '/api/ia-service/noticias/destinatarios') return route.fulfill({json:[{id:'ana',nome:'Ana',telefone:'5592999999999'},{id:'bia',nome:'Bia',telefone:'5592888888888'}]});
      if (url.pathname === '/api/ia-service/noticias/modelos-iatalk') return route.fulfill({json:[{codigo:'modelo_equipe',nome:'Notícias da equipe'}]});
      if (url.pathname === '/api/ia-service/noticias/agendas/1/noticias-teste') return route.fulfill({json:[{id:2,sistema:'SoftExpert',titulo:'Notícia existente'}]});
      if (url.pathname === '/api/ia-service/noticias/agendas/1/testar-noticia') { testeEnviado=route.request().postDataJSON(); return route.fulfill({json:{processados:1}}); }
      if (url.pathname === '/api/ia-service/noticias/agendas') {
        if (route.request().method() === 'POST') { agendaEnviada = route.request().postDataJSON(); const agendaCriada={ id: 1, proximaEm:null, ...agendaEnviada }; agendasTeste.push(agendaCriada); return route.fulfill({json:agendaCriada}); }
        return route.fulfill({ json: agendasTeste });
      }
      if (url.pathname === '/api/ia-service/noticias/agendas/1/historico') return route.fulfill({json:{execucoes:[{inicio:'2026-12-04T12:00:00Z',situacao:'concluida',resumo:'1 envio'}],entregas:[{registro_id:7,tipo:'pessoa',nome:'Ana',situacao:'entregue'}]}});
      if (url.pathname === '/api/ia-service/noticias/agendas/1' && route.request().method() === 'PUT') { Object.assign(agendasTeste[0],route.request().postDataJSON()); return route.fulfill({json:agendasTeste[0]}); }
      if (url.pathname === '/api/ia-service/noticias/agendas/1/executar') { execucaoSolicitada++; return route.fulfill({json:{pedidoId:42}}); }
      if (url.pathname === '/api/ia-service/noticias/agenda') {
        if (route.request().method() === 'PUT') agendaEnviada = route.request().postDataJSON();
        return route.fulfill({ json: { ativa: false, intervaloMinutos: 1440, tipo: 'intervalo', horario: {}, timezone: 'America/Manaus', destinatarios: [], grupos: [], proximaEm: null } });
      }
      return route.fulfill({ status: 200, body: '' });
    });
    await page.goto('https://test.invalid/noticias.html');
    await page.waitForSelector('#registros article');
    await page.getByRole('button', { name: 'Coletar todos' }).click();
    await page.waitForFunction(() => document.querySelector('#mensagem').textContent.includes('Coleta concluída'));
    assert.match(await page.locator('#resultado-coleta').textContent(), /Fonte de teste: 2 registro/);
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
    await page.getByRole('button', { name: /Novo agendamento/ }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: /Ajuda/ }).click();
    assert.equal(await page.locator('#ajuda').isVisible(), true);
    assert.match(await page.locator('#ajuda').textContent(), /Parâmetros por Empresa/);
    assert.match(await page.locator('#ajuda').textContent(), /autorize o canal/i);
    assert.equal(await page.getByRole('link', { name: /Abrir guia completo/ }).getAttribute('href'), '/iaservice/guia#noticias-whatsapp');
    await page.locator('#fechar-ajuda').click();
    await page.getByRole('button', { name: /Novo agendamento/ }).click();
    await page.locator('#agenda [name=nome]').fill('Avisos de suporte');
    assert.equal(await page.locator('#agenda [name=timezone]').inputValue(), 'America/Manaus');
    await page.selectOption('#agenda [name=timezone]', 'America/Sao_Paulo');
    assert.equal(await page.locator('#campo-intervalo').isVisible(), false);
    await page.selectOption('#agenda [name=tipo]', 'weekly');
    assert.equal(await page.locator('#campo-intervalo').isVisible(), false);
    await page.getByRole('button', { name: 'Seg', exact: true }).click();
    await page.getByLabel('Buscar destinatários').fill('Ana');
    assert.equal(await page.getByLabel('Bia 5592888888888').count(), 0);
    await page.getByLabel('Ana 5592999999999').check();
    await page.locator('#agenda [name=talkModelo]').check();
    await page.selectOption('#modelo-codigo','modelo_equipe');
    assert.equal(await page.getByRole('heading', { name: 'Grupos do WhatsApp' }).count(), 0);
    await page.getByRole('button', { name: /Salvar/ }).click();
    await page.waitForFunction(() => document.querySelector('#mensagem').textContent.includes('Agendamento salvo'));
    assert.deepEqual(agendaEnviada.destinatarios, [{ id:'ana', nome: 'Ana', telefone: '5592999999999' }]);
    assert.deepEqual(agendaEnviada.horario.weekdays, [1]);
    assert.equal(agendaEnviada.timezone, 'America/Sao_Paulo');
    assert.equal(agendaEnviada.talkModelo, true);
    assert.equal(agendaEnviada.modeloCodigo, 'modelo_equipe');
    assert.deepEqual(agendaEnviada.talkGrupos, []);
    await page.getByRole('button', {name:/Ativar Avisos de suporte/}).click();
    await page.waitForFunction(()=>document.querySelector('#mensagem').textContent.includes('ativado'));
    page.once('dialog',dialog=>dialog.accept());
    await page.getByRole('button', {name:/Executar agora Avisos de suporte/}).click();
    await page.waitForFunction(()=>document.querySelector('#mensagem').textContent.includes('Execução solicitada'));
    assert.equal(execucaoSolicitada,1);
    await page.getByRole('button', {name:/Testar com notícia existente Avisos de suporte/}).click();
    assert.equal(await page.getByLabel('Notícia para teste').inputValue(),'2');
    page.once('dialog',dialog=>dialog.accept());
    await page.getByRole('button',{name:'Enviar teste'}).click();
    await page.waitForFunction(()=>document.querySelector('#historico-conteudo').textContent.includes('concluida'));
    assert.deepEqual(testeEnviado,{registroId:2});
    await page.locator('#fechar-historico').click();
    await page.getByRole('button', {name:/Pausar Avisos de suporte/}).click();
    await page.waitForFunction(()=>document.querySelector('#mensagem').textContent.includes('pausado'));
    await page.getByRole('button', { name: /Histórico/ }).click();
    await page.waitForFunction(() => document.querySelector('#historico-conteudo').textContent.includes('concluida'));
    assert.match(await page.locator('#historico-conteudo').textContent(), /concluida/);
    assert.match(await page.locator('#historico-conteudo').textContent(), /Ana.*entregue/);
    await page.locator('#fechar-historico').click();
    agendasTeste[0].timezone = 'Europe/Lisbon';
    await page.getByRole('button', { name: /Atualizar/, exact:false }).click();
    await page.getByRole('button', { name: /Editar/ }).click();
    assert.equal(await page.locator('#agenda [name=timezone]').inputValue(), 'Europe/Lisbon');
    assert.match(await page.locator('#agenda [name=timezone] option:checked').textContent(), /fuso salvo/);
    consultas.length = 0;
    await page.goto('https://test.invalid/noticias-historico.html');
    await page.waitForFunction(() => document.querySelector('#historico').textContent.includes('Nenhuma coleta'));
    assert.equal(await page.getByRole('heading', { name: 'Histórico de notícias' }).isVisible(), true);
    assert.equal(consultas.includes('/api/ia-service/noticias/registros'), false);
    assert.equal(consultas.includes('/api/ia-service/noticias/fontes'), false);
  } finally { await browser.close(); }
});
