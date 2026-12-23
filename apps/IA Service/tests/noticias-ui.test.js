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
    let agendaEnviada, execucaoSolicitada = 0, testeEnviado, filaRemovida, mensagemCancelada, limpezaHistorico, registrosExcluidos, fontesAdicionadas, periodoColeta=30, periodoChat=10, estadoAgenda=null, excluidaFonte=false; const agendasTeste = [];
    const consultas = []; let historicoTeste = [], falhaRegistros = false, executorAtivo = true, buscaFontesEnviada; const fonteTeste={ id: 10, sistema: 'SoftExpert Suite', nome: 'Fonte de teste', url: 'https://softexpert.com/', observacao: '', ativa: false, rede_social: 'instagram' };
    const noticia = { id: 1, sistema: 'TOTVS Protheus', fonte: 'Fonte', titulo: '<img src=x onerror=alert(1)> Protheus', conteudo: 'Conteúdo', url: 'javascript:alert(1)', links: [{ titulo: 'link inseguro', url: 'javascript:alert(1)' }], conteudo_limitado: 1, ativa: 1, publicada_em: '2000-01-01' };
    const outra = { id: 2, sistema: 'SoftExpert Suite', fonte: 'SoftExpert', titulo: 'Novidade SoftExpert', conteudo: 'Conteúdo', url: 'https://softexpert.com/', links: [{ titulo: 'Manual PDF', url: 'https://softexpert.com/manual.pdf' }], ativa: 1, publicada_em: '2099-01-01', publicada_data_hora:'2099-01-01T10:30:00-04:00' };
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      consultas.push(url.pathname);
      if (url.pathname === '/noticias.html') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(frontend, 'noticias.html')) });
      if (url.pathname === '/noticias-agendamento.html') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(frontend, 'noticias-agendamento.html')) });
      if (url.pathname === '/noticias-historico.html') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(frontend, 'noticias-historico.html')) });
      if (url.pathname.endsWith('/assets/grade-agrupamento.js')) return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(frontend, 'j2a/assets/grade-agrupamento.js')) });
      if (url.pathname.endsWith('/js/sidebar.js')) return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(frontend, 'js/sidebar.js')) });
      if (url.pathname.endsWith('/js/ajuda-tela.js')) return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(frontend, '../../../packages/ui/frontend/js/ajuda-tela.js')) });
      if (url.pathname.endsWith('/js/noticias.js')) return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(frontend, 'js/noticias.js')) });
      if (url.pathname.endsWith('/css/noticias-agendamento.css')) return route.fulfill({ contentType: 'text/css', body: fs.readFileSync(path.join(frontend,'css/noticias-agendamento.css')) });
      if (url.pathname.endsWith('/js/noticias-agendamento.js')) return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(frontend, 'js/noticias-agendamento.js')) });
      if (url.pathname === '/api/ia-service/noticias/fontes/exemplos') return route.fulfill({ json: { incluidos: 1, noticiasIncluidas: 1 } });
      if (url.pathname === '/api/ia-service/noticias/fontes/sistemas') return route.fulfill({json:['Sankhya','SoftExpert Suite','TOTVS Protheus', ...(fontesAdicionadas ? [fontesAdicionadas.sistema] : [])]});
      if (url.pathname === '/api/ia-service/noticias/fontes/buscar') {
        buscaFontesEnviada = route.request().postDataJSON();
        return route.fulfill({json:{fontes:[{nome:'Nova fonte',url:'https://example.com/noticias',descricao:'Boletins',noSiteInformado:true}]}});
      }
      if (url.pathname === '/api/ia-service/noticias/fontes/adicionar-encontradas') {fontesAdicionadas=route.request().postDataJSON();return route.fulfill({json:{incluidos:1,repetidos:0}});}
      if (url.pathname === '/api/ia-service/noticias/fontes/10/situacao') { fonteTeste.ativa=route.request().postDataJSON().ativa; return route.fulfill({json:fonteTeste}); }
      if (url.pathname === '/api/ia-service/noticias/fontes/10' && route.request().method()==='DELETE') { excluidaFonte=true; return route.fulfill({json:{excluida:true,id:10}}); }
      if (url.pathname === '/api/ia-service/noticias/fontes/10' && route.request().method()==='PUT') { const dados=route.request().postDataJSON(); Object.assign(fonteTeste,dados,{enviar_sem_data:dados.enviarSemData?1:0}); return route.fulfill({json:fonteTeste}); }
      if (url.pathname === '/api/ia-service/noticias/fontes/situacao-em-lote') { fonteTeste.ativa=route.request().postDataJSON().ativa; return route.fulfill({json:{alteradas:1,ativa:fonteTeste.ativa,fontes:[fonteTeste]}}); }
      if (url.pathname === '/api/ia-service/noticias/fontes') return route.fulfill({ json: excluidaFonte ? [] : [fonteTeste] });
      if (url.pathname === '/api/ia-service/noticias/configuracao') { if(route.request().method()==='PUT') { const b=route.request().postDataJSON(); periodoColeta=b.periodoDias; if(b.periodoChatDias) periodoChat=b.periodoChatDias; } return route.fulfill({json:{periodoDias:periodoColeta,periodoChatDias:periodoChat}}); }
      if (url.pathname === '/api/ia-service/noticias/fontes/10/coletar') return route.fulfill({ json: { total: 2, filaRestante: 0, erros: ['a','b'].map(id => `https://tdn.totvs.com/x/${id}: HTTP 403 — acesso recusado`), situacao: 'aviso' } });
      if (url.pathname === '/api/ia-service/noticias/registros') return falhaRegistros ? route.fulfill({status:500,json:{error:'Falha de teste ao atualizar'}}) : route.fulfill({ json: [noticia, outra] });
      if (url.pathname === '/api/ia-service/noticias/registros/1/situacao') { noticia.ativa = route.request().postDataJSON().ativa ? 1 : 0; return route.fulfill({ json: { ativa: !!noticia.ativa } }); }
      if (url.pathname === '/api/ia-service/noticias/coletas') return route.fulfill({ json: historicoTeste });
      if (url.pathname === '/api/ia-service/noticias/grupos') return route.fulfill({ json: [{id:'svc:1',nome:'Equipe de suporte'}] });
      if (url.pathname === '/api/ia-service/noticias/envios') return route.fulfill({ json: { pessoas: [], grupos: [] } });
      if (url.pathname === '/api/ia-service/noticias/destinatarios') return route.fulfill({json:[{id:'ana',nome:'Ana',telefone:'5592999999999'},{id:'bia',nome:'Bia',telefone:'5592888888888'}]});
      if (url.pathname === '/api/ia-service/noticias/modelos-iatalk') return route.fulfill({json:[{codigo:'modelo_equipe',nome:'Notícias da equipe'}]});
      if (url.pathname === '/api/ia-service/noticias/fila-pendente/remover') { filaRemovida=route.request().postDataJSON(); return route.fulfill({json:{removidas:1,naoRemovidas:0}}); }
      if (url.pathname === '/api/ia-service/noticias/fila-pendente/cancelar-mensagem') { mensagemCancelada=route.request().postDataJSON(); return route.fulfill({json:{cancelada:true}}); }
      if (url.pathname === '/api/ia-service/noticias/fila-pendente') return route.fulfill({json:{itens:[{fila_id:7,agenda_id:1,agenda:'Avisos de suporte',agenda_ativa:1,sistema:'SoftExpert',titulo:'Notícia pendente',tipo:'pessoa',nome:'Ana',atualizado_em:'2026-12-04T12:00:00Z'},{fila_id:'talk:msg_fila',mensagem_id:'msg_fila',etapa:'talk',agenda_id:1,agenda:'Avisos de suporte',agenda_ativa:1,sistema:'SoftExpert',titulo:'Outra notícia',tipo:'pessoa_lista',nome:'Bia · svc:1',atualizado_em:'2026-12-04T12:00:00Z'}],mais:false}});
      if (url.pathname === '/api/ia-service/noticias/registros/limpar') return route.fulfill({json:{removidas:2}});
      if (url.pathname === '/api/ia-service/noticias/agendas/1/noticias-teste') return route.fulfill({json:[{id:2,sistema:'SoftExpert',titulo:'Notícia existente'}]});
      if (url.pathname === '/api/ia-service/noticias/agendas/1/testar-noticia') { testeEnviado=route.request().postDataJSON(); return route.fulfill({json:{processados:1}}); }
      if (url.pathname === '/api/ia-service/noticias/agendas/fontes') return route.fulfill({json:[
        {id:10,sistema:'TOTVS Protheus',nome:'Fonte Protheus',ativa:1},
        {id:11,sistema:'SoftExpert Suite',nome:'Fonte SoftExpert',ativa:1},
        {id:12,sistema:'TOTVS Protheus',nome:'TOTVS — LinkedIn',ativa:1,opcoes:[
          {id:'12:tecnico',assunto:'tecnico',nome:'TOTVS — LinkedIn — Técnico'},
          {id:'12:marketing',assunto:'marketing',nome:'TOTVS — LinkedIn — Marketing'}
        ]}
      ]});
      if (url.pathname === '/api/ia-service/noticias/agendas') {
        if (route.request().method() === 'POST') { agendaEnviada = route.request().postDataJSON(); const agendaCriada={ id: 1, proximaEm:null, ...agendaEnviada }; agendasTeste.push(agendaCriada); return route.fulfill({json:agendaCriada}); }
        return route.fulfill({ json: agendasTeste.map(a=>({...a,estadoExecutor:estadoAgenda})) });
      }
      if (url.pathname === '/api/ia-service/noticias/estado-executor') return route.fulfill({json:{ativo:executorAtivo,modo:'site',pausadas:[]}});
      if (url.pathname === '/api/ia-service/noticias/agendas/1/historico/limpar') { limpezaHistorico=route.request().postDataJSON(); return route.fulfill({json:{removidas:1,filaRemovida:2}}); }
      if (url.pathname === '/api/ia-service/noticias/agendas/1/historico/fila/remover') { registrosExcluidos=route.request().postDataJSON(); return route.fulfill({json:{removidas:1,naoRemovidas:0}}); }
      if (url.pathname === '/api/ia-service/noticias/agendas/1/historico') return route.fulfill({json:{execucoes:[{id:9,inicio:'2026-12-04T12:00:00Z',situacao:'concluida',resumo:'1 envio'}],entregas:[{fila_id:14,registro_id:7,tipo:'pessoa',nome:'Ana',situacao:'entregue'}],detalhes:[{execucao_id:9,registro_id:7,noticia:'Atualização',tipo:'pessoa',destinatario:'Ana',situacao:'aceita',mensagem_id:'msg_teste',detalhe:'Aguardando confirmação'},{execucao_id:9,registro_id:7,noticia:'Atualização',tipo:'pessoa_lista',destinatario:'Bia · svc:1',situacao:'enviado',texto:'Mensagem para Bia'}]}});
      if (url.pathname === '/api/ia-service/noticias/agendas/1/execucoes/9/mensagens') return route.fulfill({json:{mensagens:[{id:'msg_teste',estado:'entregue',destinatario:'+55 65 9****-0010',texto:'Mensagem enviada para Ana'}]}});
      if (url.pathname === '/api/ia-service/noticias/agendas/1' && route.request().method() === 'PUT') { Object.assign(agendasTeste[0],route.request().postDataJSON()); return route.fulfill({json:agendasTeste[0]}); }
      if (url.pathname === '/api/ia-service/noticias/agendas/1/executar') { execucaoSolicitada++; estadoAgenda='aguardando'; return route.fulfill({json:{pedidoId:42}}); }
      if (url.pathname === '/api/ia-service/noticias/agenda') {
        if (route.request().method() === 'PUT') agendaEnviada = route.request().postDataJSON();
        return route.fulfill({ json: { ativa: false, intervaloMinutos: 1440, tipo: 'intervalo', horario: {}, timezone: 'America/Manaus', destinatarios: [], grupos: [], proximaEm: null } });
      }
      return route.fulfill({ status: 200, body: '' });
    });
    await page.goto('https://test.invalid/noticias.html');
    await page.locator('#buscar-fontes').click();
    await page.locator('#form-busca-fontes [name=sistema]').selectOption({label:'Outro sistema'});
    await page.getByLabel('Nome do novo sistema').fill('Sistema novo');
    await page.locator('#form-busca-fontes [name=siteFornecedor]').fill('example.com');
    await page.locator('#form-busca-fontes button[type=submit]').click();
    await page.getByLabel('Selecionar Nova fonte').check();
    await page.locator('#adicionar-fontes').click();
    await page.waitForFunction(()=>document.querySelector('#mensagem').textContent.includes('fonte(s) adicionada(s)'));
    assert.deepEqual(buscaFontesEnviada, { sistema: 'Sistema novo', siteFornecedor: 'example.com' });
    assert.equal(fontesAdicionadas.sistema,'Sistema novo');
    assert.equal(fontesAdicionadas.fontes[0].url,'https://example.com/noticias');
    await page.getByRole('tab', { name: /Fontes/ }).click();
    assert.equal(await page.getByRole('link',{name:'Hist\u00f3rico de coletas'}).getAttribute('href'),'/app/ia-service/noticias-historico.html');
    await page.getByRole('tab', { name: /Notícias/ }).click();
    await page.waitForSelector('#registros .grupo-noticias');
    await page.locator('#menu-noticias-btn').click();
    await page.getByRole('menuitem', { name: /Atualizar notícias/ }).click();
    await page.getByText(/Notícias atualizadas/).waitFor();
    falhaRegistros=true;
    await page.locator('#menu-noticias-btn').click();
    await page.getByRole('menuitem', { name: /Atualizar notícias/ }).click();
    await page.getByText('Falha de teste ao atualizar').waitFor(); falhaRegistros=false;
    await page.getByRole('button', { name: /Coletar Fontes/ }).click();
    await page.getByRole('button', { name: 'Iniciar coleta' }).click();
    await page.locator('#modal-coletar-fontes [data-erro]').getByText(/Todas as fontes selecionadas estão desligadas/).waitFor();
    await page.locator('#modal-coletar-fontes [data-cancelar]').click();
    await page.getByRole('tab', { name: /Fontes/ }).click();
    assert.equal(await page.locator('#fontes .grupo-fontes[open]').count(), 0);
    await page.locator('#alternar-grupos-fontes').click();
    assert.equal(await page.locator('#fontes .cartao-fonte .noticia-icone').count(),1);
    assert.equal(await page.locator('#fontes .cartao-fonte .fonte-link').textContent(), fonteTeste.url);
    assert.match(await page.locator('#fontes .fonte-status').textContent(),/Desligada/);
    await page.locator('#fontes').getByRole('button',{name:'Editar'}).click(); assert.equal(await page.locator('[name=rede_social]').inputValue(),'instagram'); assert.match(await page.locator('#dica-tipo-fonte').textContent(),/URL do perfil/); await page.locator('[name=rede_social]').selectOption('linkedin'); assert.match(await page.locator('#dica-tipo-fonte').textContent(),/feed do perfil do LinkedIn/); await page.locator('[name=rede_social]').selectOption('instagram');
    assert.equal(await page.getByLabel('Permitir envio automático de notícias sem data').isChecked(),false);
    await page.getByLabel('Permitir envio automático de notícias sem data').check();
    await page.getByRole('button',{name:'Salvar fonte'}).click();
    await page.getByText('Fonte cadastrada.').waitFor();
    assert.equal(fonteTeste.enviar_sem_data,1); assert.equal(fonteTeste.rede_social,'instagram','editar não pode apagar a rede social da fonte');
    page.once('dialog',dialog=>dialog.accept());
    await page.getByRole('button',{name:'Ligar fontes'}).click();
    await page.getByRole('button',{name:'Desligar fontes'}).waitFor();
    assert.equal(fonteTeste.ativa,true);
    page.once('dialog',dialog=>dialog.accept());
    await page.getByRole('button',{name:'Desligar fontes'}).click();
    await page.getByRole('button',{name:'Ligar fontes'}).waitFor();
    assert.equal(fonteTeste.ativa,false);
    await page.getByRole('button',{name:'Ligar Fonte de teste (volta ao agendamento e ao Coletar Fontes)'}).click();
    await page.getByRole('button',{name:'Desligar Fonte de teste (fica fora do agendamento e do Coletar Fontes)'}).waitFor(); assert.equal(fonteTeste.ativa,true);
    await page.getByRole('tab', { name: /Notícias/ }).click();
    await page.locator('#coletar-todos').click();
    await page.getByRole('button', { name: 'Iniciar coleta' }).click();
    await page.waitForFunction(() => document.querySelector('#mensagem').textContent.includes('Coleta concluída'));
    assert.match(await page.locator('#resultado-coleta').textContent(), /Fonte de teste: 2 registro/);
    const avisoTdn = page.locator('#resultado-coleta summary').filter({ hasText: 'TDN recusou' });
    assert.match(await avisoTdn.textContent(), /2 página/);
    await avisoTdn.click();
    assert.deepEqual(await avisoTdn.locator('..').locator('li:visible').allTextContents(), ['https://tdn.totvs.com/x/a', 'https://tdn.totvs.com/x/b']);
    await page.getByRole('tab', { name: /Fontes/ }).click();
    await page.getByRole('button',{name:'Desligar Fonte de teste (fica fora do agendamento e do Coletar Fontes)'}).click();
    await page.getByRole('button',{name:'Ligar Fonte de teste (volta ao agendamento e ao Coletar Fontes)'}).waitFor(); assert.equal(fonteTeste.ativa,false);
    await page.getByRole('tab', { name: /Notícias/ }).click();
    assert.equal(await page.locator('#registros .grupo-noticias[open]').count(), 0);
    await page.getByRole('button',{name:/Expandir sistemas/}).click();
    assert.equal(await page.locator('#registros article h2').first().textContent(), noticia.titulo);
    assert.equal(await page.locator('#registros img').count(), 0);
    assert.equal(await page.locator('#registros article').first().locator('a[href]').count(), 0);
    assert.match(await page.locator('#registros article').first().textContent(), /limitados/);
    assert.equal(await page.locator('#filtros-noticias').evaluate(el=>el.open),false);
    await page.getByText('Filtros de notícias',{exact:true}).click();
    await page.selectOption('#filtro-sistema', 'SoftExpert Suite');
    assert.match(await page.locator('#registros .metadados').first().textContent(),/01\/01\/2099, 10:30 \(UTC-04:00\)/);
    assert.equal(await page.locator('#registros article').count(), 1);
    await page.locator('#registros .cartao-noticia summary').click();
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
    await page.selectOption('#criterio-dias','15');
    await page.selectOption('#criterio-dias','10');
    await page.getByText('Filtros de notícias',{exact:true}).click();
    assert.equal(await page.locator('#filtros-noticias').evaluate(el=>el.open),false);
    await page.getByText('Filtros de notícias',{exact:true}).click();
    assert.equal(await page.locator('#criterio-dias').inputValue(),'10');
    await page.locator('#coletar-todos').click();
    await page.locator('#modal-coletar-fontes').waitFor({state:'visible'});
    assert.equal(await page.locator('#modal-coletar-fontes [name=periodoDias]').inputValue(),'30');
    assert.equal(await page.locator('#modal-coletar-fontes [name=periodoChatDias]').inputValue(),'10');
    await page.locator('#modal-coletar-fontes [name=periodoDias]').selectOption('15');
    await page.locator('#modal-coletar-fontes [name=periodoChatDias]').selectOption('20');
    await page.locator('#modal-coletar-fontes [data-salvar-config]').click();
    await page.getByText('Período atualizado: coleta de 15 dias e exibição no Chat de 20 dias.').waitFor();
    assert.equal(periodoColeta,15);
    assert.equal(periodoChat,20);
    await page.getByRole('button',{name:/Recolher sistemas/}).click();
    assert.equal(await page.locator('#registros .grupo-noticias[open]').count(),0);
    await page.getByRole('button',{name:/Expandir sistemas/}).click();
    assert.equal(await page.locator('#registros .grupo-noticias[open]').count(),2);
    await page.locator('#registros .grupo-noticias > summary').first().click();
    await page.getByRole('button',{name:/Expandir sistemas/}).waitFor();
    await page.getByRole('button',{name:/Expandir sistemas/}).click();
    assert.match(await page.locator('#registros .noticia-resumo').first().textContent(),/Conteúdo/);
    await page.locator('#menu-noticias-btn').click();
    await page.getByRole('menuitem',{name:'Limpar notícias'}).click();
    const centro = await page.locator('.limpeza-dialog').evaluate(el=>{const r=el.getBoundingClientRect(),c=el.querySelector('[name=todas]').getBoundingClientRect(),l=el.querySelector('[name=todas]').closest('.limpeza-todas').querySelector('span').getBoundingClientRect(); return {dx:Math.abs(r.left+r.width/2-innerWidth/2),dy:Math.abs(r.top+r.height/2-innerHeight/2),alinhado:Math.abs((c.top+c.height/2)-(l.top+l.height/2))<5};});
    assert.ok(centro.dx<2 && centro.dy<2 && centro.alinhado);
    assert.equal(await page.locator('.limpeza-dialog input[name=todosSistemas]').isChecked(), true);
    await page.getByLabel('Limpar todas as notícias').check();
    page.once('dialog',dialog=>dialog.accept());
    await page.locator('.limpeza-dialog button[type=submit]').click();
    await page.waitForFunction(()=>document.querySelector('#mensagem').textContent.includes('2 notícia'));
    await page.click('#exemplos');
    await page.waitForFunction(() => document.querySelector('#mensagem').textContent.includes('1 registro'));
    await page.click('#nova');
    await page.waitForFunction(() => [...document.querySelectorAll('#sistemas-fonte option')].some(opcao => opcao.value === 'Sistema novo'));
    await page.getByRole('button', { name: 'Ajuda: URL HTTPS' }).click();
    assert.equal(await page.locator('#ajuda-dialog').isVisible(), true);
    await page.getByRole('button', { name: 'Entendi' }).click();
    await page.click('#cancelar');
    const lista = page.locator('.lista-noticias').filter({ has: page.locator('#registros') });
    await lista.getByRole('button', { name: /Tela cheia/ }).click();
    assert.equal(await lista.evaluate(el => el.classList.contains('lista-cheia')), true);
    await page.keyboard.press('Escape');
    assert.equal(await lista.evaluate(el => el.classList.contains('lista-cheia')), false);
    assert.equal(await page.getByRole('link', { name: 'Guia de notícias' }).count(), 0);
    await page.getByRole('tab', { name: /Fontes/ }).click();
    page.once('dialog', d => d.accept());
    await page.locator('#fontes').getByRole('button', { name: 'Excluir' }).click();
    await page.waitForFunction(() => document.querySelector('#mensagem').textContent.includes('excluída'));
    assert.equal(excluidaFonte, true);
    await page.goto('https://test.invalid/noticias-agendamento.html');
    await page.getByRole('button', { name: /Novo agendamento/ }).waitFor({ state: 'visible' });
    await page.locator('#atualizar').click();
    await page.getByText('Agendamentos atualizados.').waitFor();
    executorAtivo=false; await page.locator('#atualizar').click();
    await page.getByText(/Executor de jobs sem sinal/).waitFor();
    executorAtivo=true; await page.locator('#atualizar').click();
    await page.locator('#estado-executor').waitFor({state:'hidden'});
    await page.getByRole('button',{name:/Fila de envios/}).click();
    await page.locator('#atualizar-fila').click();
    await page.getByText('Fila de envios atualizada.').waitFor();
    await page.getByText('Notícia pendente').waitFor();
    assert.match(await page.locator('#fila-conteudo').textContent(),/Ana/);
    await page.getByRole('button',{name:'← Voltar',exact:true}).click();
    assert.equal(await page.locator('#grade-agendas .iasvc-grade-grupos').evaluate(el=>el.open),false);
    await page.locator('#grade-agendas [data-tela-cheia-grade]').click();
    assert.equal(await page.locator('#grade-agendas').evaluate(el=>el.classList.contains('iasvc-em-tela-cheia')),true);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#grade-agendas').evaluate(el=>el.classList.contains('iasvc-em-tela-cheia')),false);
    // Ajuda no padrão IA Command: botão nas ações + gaveta lateral com o guia no rodapé.
    await page.getByRole('button', { name: /^Ajuda: abrir a ajuda/ }).click();
    const gavetaAjuda = page.locator('.ajuda-tela-gaveta.aberta');
    await gavetaAjuda.waitFor();
    assert.match(await gavetaAjuda.textContent(), /Parâmetros por Empresa/);
    assert.match(await gavetaAjuda.textContent(), /autorize o canal/i);
    assert.equal(await gavetaAjuda.getByRole('link', { name: /Abrir guia completo/ }).getAttribute('href'), '/iaservice/guia#noticias-whatsapp');
    await page.getByRole('button', { name: 'Fechar a ajuda' }).click();
    await gavetaAjuda.waitFor({ state: 'detached' }).catch(() => {});
    assert.equal(await page.locator('.ajuda-tela-gaveta.aberta').count(), 0);
    await page.getByRole('button', { name: /Novo agendamento/ }).click();
    await page.locator('#aba-fontes').click();
    assert.equal(await page.getByLabel('Fonte Protheus').isChecked(),false);
    await page.getByLabel('Fonte Protheus').check();
    await page.getByLabel('TOTVS — LinkedIn — Marketing').check();
    assert.equal(await page.getByLabel('TOTVS — LinkedIn — Técnico').isChecked(),false);
    assert.equal(await page.getByLabel('Fonte SoftExpert').isChecked(),false);
    await page.locator('#aba-agenda').click();
    await page.locator('#agenda [name=nome]').fill('Avisos de suporte');
    assert.equal(await page.locator('#agenda [name=timezone]').inputValue(), 'America/Manaus');
    await page.selectOption('#agenda [name=timezone]', 'America/Sao_Paulo');
    assert.equal(await page.locator('#campo-intervalo').isVisible(), false);
    await page.setViewportSize({width:1800,height:1000});
    await page.selectOption('#agenda [name=tipo]', 'weekly');
    const tipoBox=await page.locator('#agenda [name=tipo]').boundingBox(), horaBox=await page.locator('#horarios .hora').first().boundingBox();
    assert.ok(Math.abs(tipoBox.y-horaBox.y)<2, 'Horário e tipo devem estar alinhados');
    await page.getByRole('button',{name:/Adicionar horário/}).click();
    assert.equal(await page.locator('#horarios .hora').count(),2);
    await page.locator('#horarios .linha-dinamica').last().getByRole('button',{name:'Remover'}).click();
    await page.setViewportSize({width:480,height:900});
    const campoHora=await page.locator('#campo-horarios').boundingBox(); assert.ok(campoHora.width<480);
    await page.setViewportSize({width:1280,height:720});
    assert.equal(await page.locator('#campo-intervalo').isVisible(), false);
    await page.getByRole('button', { name: 'Seg', exact: true }).click();
    await page.locator('#aba-destinatarios').click();
    assert.equal(await page.locator('#painel-agenda').isVisible(), false);
    await page.getByLabel('Buscar destinatários').fill('Ana');
    assert.equal(await page.getByLabel('Bia 5592888888888').count(), 0);
    await page.getByLabel('Ana 5592999999999').check();
    await page.locator('#painel-pessoas summary').click();
    assert.equal(await page.locator('#painel-pessoas').evaluate(e=>e.open),false);
    await page.locator('#painel-listas summary').click();
    assert.equal(await page.locator('#painel-listas').evaluate(e=>e.open),false);
    await page.locator('#painel-pessoas summary').click();
    await page.locator('#painel-listas summary').click();
    assert.equal(await page.getByLabel('Ana 5592999999999').isChecked(),true);
    const cssDestinos=fs.readFileSync(path.join(frontend,'css/noticias-agendamento.css'),'utf8').split('\n').find(l=>l.startsWith('.destinatarios-grade{'));
    await page.addStyleTag({content:cssDestinos});
    await page.locator('.destinatarios-grade').evaluate(e=>{e.style.width='800px';});
    let pessoaBox=await page.locator('#painel-pessoas').boundingBox(), listaBox=await page.locator('#painel-listas').boundingBox();
    assert.ok(Math.abs(pessoaBox.y-listaBox.y)<2 && listaBox.x>pessoaBox.x && Math.abs(pessoaBox.width-listaBox.width)<2);
    await page.locator('.destinatarios-grade').evaluate(e=>{e.style.width='280px';});
    pessoaBox=await page.locator('#painel-pessoas').boundingBox(); listaBox=await page.locator('#painel-listas').boundingBox();
    assert.ok(listaBox.y>pessoaBox.y);
    await page.locator('.destinatarios-grade').evaluate(e=>{e.style.width='';});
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
    assert.deepEqual(agendaEnviada.fontesIds,[10,'12:marketing']);
    await page.getByRole('button', {name:/Fila de envios Avisos de suporte/}).click();
    assert.match(await page.locator('#fila-titulo').textContent(),/Avisos de suporte/);
    await page.getByLabel('Selecionar Notícia pendente para Ana').check();
    page.once('dialog',dialog=>dialog.accept());
    await page.getByRole('button',{name:/Remover selecionados/}).click();
    await page.waitForFunction(()=>document.querySelector('#mensagem').textContent.includes('1 envio(s) removido(s)'));
    assert.deepEqual(filaRemovida,{agendaId:1,ids:[7]});
    assert.match(await page.locator('#fila-conteudo').textContent(),/Bia · Equipe de suporte/);
    await page.getByLabel('Selecionar Outra notícia para Bia · Equipe de suporte').check();
    page.once('dialog',dialog=>dialog.accept());
    await page.getByRole('button',{name:/Remover selecionados/}).click();
    await page.waitForFunction(()=>document.querySelector('#mensagem').textContent.includes('1 envio(s) removido(s)'));
    assert.deepEqual(mensagemCancelada,{agendaId:1,mensagemId:'msg_fila'});
    await page.locator('#voltar-fila').click();
    await page.getByRole('button', {name:/Ativar Avisos de suporte/}).click();
    await page.waitForFunction(()=>document.querySelector('#mensagem').textContent.includes('ativado'));
    page.once('dialog',dialog=>dialog.accept());
    await page.getByRole('button', {name:/Executar agora Avisos de suporte/}).click();
    await page.waitForFunction(()=>document.querySelector('#mensagem').textContent.includes('Execução solicitada'));
    assert.equal(execucaoSolicitada,1);
    await page.getByText('Aguardando execução',{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:/Executar agora Avisos de suporte/}).isDisabled(),true);
    estadoAgenda='executando'; await page.getByText('Executando…',{exact:true}).waitFor();
    estadoAgenda=null; agendasTeste[0].ultimoStatus='concluida'; agendasTeste[0].ultimaExecucaoEm='2026-12-04T12:00:00Z'; await page.getByText('concluida',{exact:true}).waitFor();
    assert.match(await page.locator('#grade-agendas').textContent(),/Última: 04\/12\/2026/);
    assert.equal(await page.getByRole('button',{name:/Executar agora Avisos de suporte/}).isDisabled(),false);
    await page.getByRole('button', {name:/Testar com notícia existente Avisos de suporte/}).click();
    assert.equal(await page.getByLabel('Notícia para teste').inputValue(),'2');
    page.once('dialog',dialog=>dialog.accept());
    await page.getByRole('button',{name:'Enviar teste'}).click();
    await page.waitForFunction(()=>document.querySelector('#historico-conteudo').textContent.includes('concluida'));
    assert.match(await page.locator('#historico-fuso').textContent(),/America\/Sao_Paulo/);

    assert.deepEqual(testeEnviado,{registroId:2});
    const filtroSituacaoHistorico = page.locator('#historico-conteudo .historico-filtros').getByLabel('Filtrar situação', { exact: true });
    await filtroSituacaoHistorico.selectOption('erro');
    assert.match(await page.locator('#historico-conteudo').textContent(),/Nenhuma execução encontrada/);
    await filtroSituacaoHistorico.selectOption('');
    await page.locator('#historico-conteudo .historico-grade .tela-cheia').click();
    assert.equal(await page.locator('#historico-conteudo .historico-grade').evaluate(el=>el.classList.contains('ampliada')),true);
    await page.keyboard.press('Escape');
    await page.locator('#atualizar-historico').click();
    await page.getByText('Histórico atualizado.').waitFor();
    await page.getByRole('button', { name: /Ver detalhes/ }).click();
    assert.equal(await page.locator('#historico-conteudo details[open]').count(), 0);
    await page.getByText('Entregas por destinatário (2)').click();
    assert.match(await page.locator('#historico-conteudo').textContent(),/Ana.*Atualização/s);
    assert.match(await page.locator('#historico-conteudo').textContent(),/Bia.*Equipe de suporte/s);
    await page.getByText('Ver mensagem').first().click();
    await page.getByText('Mensagem enviada para Ana').waitFor();
    assert.match(await page.locator('#historico-conteudo').textContent(),/Destino informado pelo IA Talk/);
    await page.getByText('Entregas por destinatário (2)').click();
    assert.equal(await page.getByText('Aguardando confirmação').isVisible(),false);
    await page.getByRole('button',{name:'← Voltar ao histórico'}).click();
    await page.locator('#fechar-historico').click();
    await page.getByRole('button', {name:/Pausar Avisos de suporte/}).click();
    await page.waitForFunction(()=>document.querySelector('#mensagem').textContent.includes('pausado'));
    await page.getByRole('button', { name: /Histórico/ }).click();
    await page.waitForFunction(() => document.querySelector('#historico-conteudo').textContent.includes('concluida'));
    assert.match(await page.locator('#historico-conteudo').textContent(), /concluida/);
    assert.equal(await page.getByText(/Entregas anteriores/).count(),0);
    await page.getByRole('button',{name:'Ver registros da fila'}).click();
    const gradeAnterior=page.locator('#historico-conteudo .grade-cheia').filter({has:page.getByRole('button',{name:'Ocultar registros da fila'})});
    await gradeAnterior.getByRole('button',{name:/Tela cheia/}).click(); assert.equal(await gradeAnterior.evaluate(el=>el.classList.contains('ampliada')),true);
    await page.keyboard.press('Escape'); assert.equal(await gradeAnterior.evaluate(el=>el.classList.contains('ampliada')),false);
    assert.match(await page.locator('#historico-conteudo').textContent(),/Ana.*entregue/s);
    await page.getByLabel('Selecionar todos os registros da fila').check();
    page.once('dialog',dialog=>dialog.accept());
    await page.getByRole('button',{name:/Excluir selecionados/}).click();
    await page.getByText('1 registro(s) da fila excluído(s).').waitFor();
    assert.deepEqual(registrosExcluidos,{ids:[14]});
    await page.getByRole('button',{name:'Ver registros da fila'}).click();
    await page.getByRole('button',{name:'Ocultar registros da fila'}).click();
    await page.getByRole('button',{name:/Excluir execução/}).click();
    await page.locator('#cancelar-limpeza-historico').click(); assert.equal(limpezaHistorico,undefined);
    await page.getByRole('button',{name:/Excluir execução/}).click();
    await page.locator('#confirmar-limpeza-historico-acao').click();
    await page.getByText(/1 execução/).waitFor(); assert.deepEqual(limpezaHistorico,{execucaoId:9});
    await page.locator('#limpar-historico').click();
    assert.equal(await page.locator('#confirmar-limpeza-historico').isVisible(),true);
    await page.locator('#confirmar-limpeza-historico-acao').click();
    await page.getByText(/1 execução/).waitFor();
    assert.deepEqual(limpezaHistorico,{todas:true});
    await page.locator('#limpar-historico').click();
    await page.getByLabel('Apagar também os registros da fila deste agendamento').check();
    assert.equal(await page.locator('#limpeza-fila-aviso').isVisible(),true);
    await page.locator('#confirmar-limpeza-historico-acao').click();
    await page.getByText(/2 registro\(s\) removido\(s\) da fila/).waitFor();
    assert.deepEqual(limpezaHistorico,{todas:true,limparFila:true});
    await page.locator('#fechar-historico').click();
    agendasTeste[0].timezone = 'Europe/Lisbon';
    await page.getByRole('button', { name: /Atualizar/, exact:false }).click();
    await page.getByRole('button', { name: /Editar/ }).click();
    assert.equal(await page.locator('#agenda [name=timezone]').inputValue(), 'Europe/Lisbon');
    assert.match(await page.locator('#agenda [name=timezone] option:checked').textContent(), /fuso salvo/);
    consultas.length = 0;
    assert.equal(await page.getByRole('link',{name:'Histórico de coletas'}).count(),0);
    historicoTeste=[{inicio:'2026-12-05T04:03:58Z',sistema:'Protheus',fonte:'Fonte oficial',situacao:'erro',total:0,mensagem:'HTTP 403'}];
    await page.goto('https://test.invalid/noticias-historico.html');
    await page.getByText('Fonte oficial').waitFor();
    assert.match(await page.locator('#historico').textContent(),/Protheus/);
    await page.getByText('Ver detalhes').click();
    assert.match(await page.locator('#historico').textContent(),/HTTP 403/);
    assert.match(await page.locator('#historico').textContent(),/recusou o acesso/);
    assert.equal(await page.getByRole('link',{name:/Voltar para not/}).getAttribute('href'),'/app/ia-service/noticias.html');
    assert.equal(consultas.includes('/api/ia-service/noticias/envios'),false);
    assert.equal(await page.getByRole('heading', { name: 'Histórico de coletas' }).isVisible(), true);
    assert.equal(consultas.includes('/api/ia-service/noticias/registros'), false);
    assert.equal(consultas.includes('/api/ia-service/noticias/fontes'), false);
  } finally { await browser.close(); }
});

test('tela de notícias ordena cartões por data de publicação da mais recente para a mais antiga', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const frontend = path.join(__dirname, '../frontend');
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/noticias.html') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(frontend, 'noticias.html')) });
      if (url.pathname.endsWith('/js/noticias.js')) return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(frontend, 'js/noticias.js')) });
      if (url.pathname === '/api/ia-service/noticias/fontes') return route.fulfill({ json: [] });
      if (url.pathname === '/api/ia-service/noticias/coletas') return route.fulfill({ json: [] });
      if (url.pathname === '/api/ia-service/noticias/registros') return route.fulfill({ json: [
        { id: 1, sistema: 'SoftExpert Suite', fonte: 'F', titulo: 'Sem data', conteudo: 'C', links: [], ativa: 1, publicada_em: null },
        { id: 2, sistema: 'SoftExpert Suite', fonte: 'F', titulo: 'Antiga', conteudo: 'C', links: [], ativa: 1, publicada_em: '2026-10-01' },
        { id: 3, sistema: 'SoftExpert Suite', fonte: 'F', titulo: 'Mais recente', conteudo: 'C', links: [], ativa: 1, publicada_em: '2026-12-06' },
        { id: 4, sistema: 'SoftExpert Suite', fonte: 'F', titulo: 'Intermediária', conteudo: 'C', links: [], ativa: 1, publicada_em: '2026-11-15' }
      ] });
      return route.fulfill({ status: 200, body: '' });
    });
    await page.goto('https://test.invalid/noticias.html');
    await page.waitForSelector('#registros .grupo-noticias');
    await page.locator('#alternar-sistemas').click();
    const titulos = await page.locator('#registros article h2').allTextContents();
    assert.deepEqual(titulos, ['Mais recente', 'Intermediária', 'Antiga', 'Sem data']);

    await page.getByText('Filtros de notícias', { exact: true }).click();
    await page.locator('#filtro-data-inicio').fill('2026-11-01');
    await page.locator('#filtro-data-fim').fill('2026-11-30');
    assert.deepEqual(await page.locator('#registros article h2').allTextContents(), ['Intermediária']);
    await page.locator('#filtro-data-inicio').fill('');
    await page.locator('#filtro-data-fim').fill('');

    let payloadDesativar = null;
    await page.route('**/api/ia-service/noticias/registros/desativar', route => {
      payloadDesativar = route.request().postDataJSON();
      return route.fulfill({ json: { desativadas: 1 } });
    });
    await page.locator('#menu-noticias-btn').click();
    await page.getByRole('menuitem', { name: /Desativar notícias/ }).click();
    assert.equal(await page.locator('.limpeza-dialog').getByLabel('Todos os sistemas').isChecked(), true);
    assert.equal(await page.locator('.limpeza-dialog input[name=sistema]').first().isDisabled(), true);
    await page.locator('.limpeza-dialog').getByLabel('Todos os sistemas').uncheck();
    assert.equal(await page.locator('.limpeza-dialog input[name=sistema]').first().isDisabled(), false);
    await page.getByLabel('Desativar todas as notícias').check();
    assert.equal(await page.getByLabel('Desativar notícias sem data').isDisabled(), true);
    assert.equal(await page.locator('.limpeza-dialog input[name=inicio]').isDisabled(), true);
    assert.equal(await page.locator('.limpeza-dialog input[name=fim]').isDisabled(), true);
    await page.getByLabel('Desativar todas as notícias').uncheck();
    assert.equal(await page.getByLabel('Desativar notícias sem data').isDisabled(), false);
    await page.getByLabel('Desativar notícias sem data').check();
    page.once('dialog', d => d.accept());
    await page.locator('.limpeza-dialog button[type=submit]').click();
    await page.waitForFunction(() => document.querySelector('#mensagem').textContent.includes('1 notícia(s) desativada(s)'));
    assert.deepEqual(payloadDesativar, { todas: false, semData: true, inicio: '', fim: '', sistemas: ['SoftExpert Suite'] });
  } finally { await browser.close(); }
});
