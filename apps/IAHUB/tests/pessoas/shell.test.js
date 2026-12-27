const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {iniciar}=require('./servidor');
const pasta='docs/evidencias/pessoas-fase1';

async function testar(browser,movel,servidor) {
  const page=await browser.newPage({viewport:movel?{width:390,height:844}:{width:1440,height:900},serviceWorkers:'block'});
  page.setDefaultTimeout(5500);
  const erros=[];
  page.on('pageerror',e=>{erros.push(e.message);console.error(e.message);});
  await page.route('**/*',route=>{
    if(new URL(route.request().url()).origin===servidor.origem) return route.continue();
    erros.push('Tentativa de rede externa');
    return route.abort();
  });
  await page.goto(servidor.url);
  const tela=page.locator('#pessoas');
  const clicar=name=>tela.getByLabel(name,{exact:true}).or(tela.getByRole('button',{name,exact:true})).first().click();
  const foto=async nome=>{
    await page.waitForTimeout(180);
    await page.screenshot({path:pasta+'/'+nome+(movel?'-celular':'-desktop')+'.png'});
    assert.ok(await tela.evaluate(e=>e.getBoundingClientRect().right<=innerWidth+1),'largura da rotina');
  };
  await tela.locator('.tabulator-row').first().waitFor();
  if(process.argv.includes('--visualizar')) {
    await page.waitForEvent('close',{timeout:0});
    return;
  }
  await clicar('↻ Atualizar');
  await tela.locator('.tabulator-row').first().waitFor();
  await foto('padrao');
  await clicar('Tela cheia');
  await page.keyboard.press('Escape');
  await clicar('Agrupar campos');
  await tela.locator('[data-iasvc-campo="situacao"]').first().click();
  await tela.locator('.tabulator-group').first().waitFor();
  await clicar('Agrupar campos');
  const filtro=tela.locator('.tabulator-header-filter input').first();
  await filtro.pressSequentially('Lia');
  await page.waitForTimeout(550);
  console.log(await tela.locator('[aria-live]').allTextContents());
  await tela.getByText(/de \d+ registros/).first().waitFor();
  await clicar('Editar Lia Nunes');
  await clicar('Histórico');
  await clicar('← Voltar');
  assert.equal(await filtro.inputValue(),'Lia');
  await clicar('Órbita');
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');
  await foto('orbita');
  const titulo=await tela.locator('.hub-faixa h1').boundingBox();
  const modos=await tela.locator('.hub-modelos').boundingBox();
  assert.ok(modos.x-titulo.x-titulo.width>=12 && Math.abs(modos.y+modos.height/2-titulo.y-titulo.height/2)<2);
  const busca=tela.getByRole('searchbox');
  await busca.fill('Lia');
  await clicar('Agrupar campos');
  for(const campo of ['situacao','vinculo']) await tela.locator('.iasvc-grupo-campos [data-iasvc-campo="'+campo+'"]').click();
  await clicar('Agrupar campos');
  const grupo=tela.locator('.pa-grupo .pa-grupo').first();
  await grupo.waitFor();
  const ativo=tela.locator('.pa-item[aria-pressed=true]');
  const pessoa=await ativo.innerText();
  await clicar('Tela cheia');
  await tela.locator('.pa-orbita.iasvc-em-tela-cheia').waitFor();
  await page.keyboard.press('Escape');
  await tela.locator('.pa-orbita:not(.iasvc-em-tela-cheia)').waitFor();
  assert.equal(await ativo.innerText(),pessoa);
  assert.equal(await busca.inputValue(),'Lia');
  assert.ok(await grupo.isVisible());
  await clicar('Tela cheia');
  await clicar('Sair da tela cheia');
  await clicar('Agrupar campos');
  await clicar('Limpar agrupamento');
  await clicar('Agrupar campos');
  assert.equal(await tela.locator('.pa-grupo').count(),0);
  await tela.getByRole('searchbox').fill('Davi');
  await tela.getByText('Nenhum registro encontrado.').waitFor();
  await clicar('Clientes');
  await clicar('Editar proposta');
  await clicar('IA Command');
  for(const aba of ['Módulos','Empresas e filiais','Agendamentos']) await clicar(aba);
  await clicar('← Voltar');
  await clicar('Colaboradores');
  for(const [sistema,abas] of [['IA Talk',['Setores','Canais']],['IA Service',['Grupos','Preferências']]]) {
    await tela.locator('.pa-item').filter({hasText:'Lia'}).first().click();
    await clicar('Editar proposta');
    await clicar(sistema);
    for(const aba of abas) await clicar(aba);
    await clicar('← Voltar');
  }
  await clicar('Novo colaborador');
  await tela.getByLabel('Nome',{exact:true}).fill('Teste');
  await tela.getByLabel('Telefone',{exact:true}).fill('000');
  await clicar('IA Command');
  await tela.getByLabel('Papéis',{exact:true}).fill('Vendedor, Aprovador');
  await clicar('Revisar alterações');
  await tela.getByText('Vendedor, Aprovador',{exact:true}).first().waitFor();
  await clicar('Registrar proposta');
  await clicar('Propostas (1)');
  await tela.getByText('Vendedor, Aprovador',{exact:true}).first().waitFor();
  await tela.getByText('Teste',{exact:true}).first().waitFor();
  await clicar('← Voltar');
  await tela.getByRole('button',{name:/^Conferência/}).first().click();
  await clicar('Conferir');
  await foto('conferencia');
  await clicar('Deixar pendente');
  await clicar('Conferir');
  await clicar('Manter separados');
  await clicar('Conferir');
  await clicar('Desfazer separação');
  await clicar('Histórico de importações');
  await tela.getByText(/Resumo da empresa ativa inteira/).waitFor();
  await foto('previa');
  await clicar('Confirmar no destino isolado');
  await clicar('Histórico de importações');
  await clicar('Revisar reversão');
  await clicar('Reverter lote');
  await page.getByText(/Lote revertido/).first().waitFor();
  await clicar('Importar dados');
  await tela.locator('.pa-imp-tabela tbody input[type=checkbox]').first().check();
  await tela.getByRole('button',{name:'Importar selecionados (1)',exact:true}).waitFor();
  await tela.getByRole('navigation',{name:'Sistemas'}).getByRole('button').nth(1).click();
  assert.equal(await tela.getByRole('button',{name:'Importar selecionados (0)',exact:true}).isDisabled(),true);
  await clicar('← Voltar');
  await page.getByLabel('Empresa da simulação').selectOption('sim-4');
  await tela.locator('.tabulator-row').first().waitFor();
  assert.equal(await tela.getByText('IA Command',{exact:true}).count(),0);
  await clicar('Importar dados');
  await tela.locator('.pa-imp-tabela tbody tr input[type=checkbox]').first().check();
  await clicar('Importar selecionados (1)');
  await tela.getByText(/Importação concluída/).first().waitFor();
  await clicar('Excluir importação de IA Service');
  await clicar('Confirmar exclusão de IA Service');
  await tela.getByText(/excluída/).first().waitFor();
  await clicar('← Voltar');
  await tela.locator('.tabulator-row').first().waitFor();
  assert.deepEqual(erros,[]);
  await page.close();
  console.log(movel?'Celular OK':'Desktop OK');
}

(async()=>{
  fs.mkdirSync(pasta,{recursive:true});
  const visualizar=process.argv.includes('--visualizar');
  const browser=await chromium.launch({headless:!visualizar});
  try {for(const movel of visualizar?[false]:[false,true]) {
    const servidor=await iniciar();
    try {await testar(browser,movel,servidor);} finally {await servidor.fechar();}
  }}
  finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
