'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const postService = require('../backend/services/noticias-post-service');
const socialService = require('../backend/services/noticias-social-service');

test('montarHtmlCard gera HTML válido para os 4 modelos e escapa caracteres especiais', () => {
  for (const sistema of ['TOTVS Protheus', 'SoftExpert Suite']) {
    for (const tema of ['claro', 'escuro']) {
      const html = postService.montarHtmlCard({
        sistema,
        tema,
        titulo: 'Atualização <script>alert(1)</script> Protheus & Suite',
        resumo: 'Resumo técnico objetivo com "aspas" e detalhes.',
        dataLabel: '2026-12-10',
        fonteNome: 'Fonte Oficial',
      });
      assert.ok(html.includes('<!DOCTYPE html>'));
      assert.ok(!html.includes('<script>alert(1)</script>'));
      assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
      assert.ok(html.includes('10/12/2026'));
      assert.ok(html.includes('data:image/'));
    }
  }
});

test('gerarLegendaPadrao oferece ajuda da J2A Consultoria e inclui o link oficial', () => {
  const legendaProtheus = postService.gerarLegendaPadrao({
    sistema: 'TOTVS Protheus',
    titulo: 'Novo pacote de atualização',
    conteudo: 'Detalhes do pacote fiscal.',
    publicada_em: '2026-12-10',
    url: 'https://centraldeatendimento.totvs.com/hc/pt-br/articles/123',
  });
  assert.match(legendaProtheus, /J2A Consultoria/);
  assert.match(legendaProtheus, /https:\/\/centraldeatendimento\.totvs\.com\/hc\/pt-br\/articles\/123/);

  const legendaSoft = postService.gerarLegendaPadrao({
    sistema: 'SoftExpert Suite',
    titulo: 'Release 2.2.3',
    conteudo: 'Novidades de gamificação.',
    publicada_em: '2026-12-10',
    url: 'https://documents.softexpert.com/pt_BR/sesuite-223/gamification_2203',
  });
  assert.match(legendaSoft, /J2A Consultoria/);
  assert.match(legendaSoft, /https:\/\/documents\.softexpert\.com\/pt_BR\/sesuite-223\/gamification_2203/);
});

const patch = {
  sistema: 'SoftExpert Suite',
  titulo: 'SoftExpert Suite — Patch 3.2.29',
  publicada_em: '2026-12-22',
  conteudo: 'No Workflow, a tela não carregava em processos iniciados por usuários externos com atributos preenchidos por IA.',
  url: 'https://documentation.softexpert.com/pb/patchbulletin.html?v=3.2.29',
};

test('sem IA, preserva a situação técnica e só recomenda testes para atualização', async t => {
  t.mock.method(require('../backend/services/ai-config-service'), 'resolverKeysEOrdem', () => ({ keys: {} }));
  const { legenda, usouIA } = await postService.prepararPostComIA(1, patch, 'atualizacao');
  assert.equal(usouIA, false);
  assert.ok(legenda.startsWith('🚀 SoftExpert Suite | Atualização 3.2.29 (22/12/2026)'));
  assert.ok(legenda.includes(patch.conteudo));
  assert.match(legenda, /homologação[\s\S]*🤝[\s\S]*🔗/);
  assert.ok(legenda.endsWith(patch.url + '\n\n' + legenda.split('\n').at(-1)));
  const dica = postService.gerarLegendaPadrao({ titulo: 'Como consultar uma nota fiscal?', sistema: 'TOTVS Protheus' });
  assert.doesNotMatch(dica, /homologação|🔗|AtualizacaoDeSistema/);
  assert.match(dica, /#J2AConsultoria #TOTVS #Protheus/);
});

test('preparação e reescrita usam as mesmas regras de legenda e preservam o foco de cada arte', async t => {
  const { GRUPOS_ARTE } = require('../backend/services/noticias-arte-grupos');
  t.mock.method(require('../backend/services/ai-config-service'), 'resolverKeysEOrdem', () => ({ keys: { teste: true } }));
  const chamadas = [];
  const tituloCard = 'Workflow corrige falha ao abrir atividades com campos preenchidos por IA';
  t.mock.method(require('../backend/services/ai-provider-client'), 'chamarIA', async (_, cfg, prompt, dados) => {
    const fonte = JSON.parse(dados);
    chamadas.push({ prompt, fonte });
    return { texto: 'rascunhoAtual' in fonte ? 'Nova legenda' : JSON.stringify({ tituloCard, bloco1: patch.conteudo, legenda: 'Legenda' }) };
  });
  await postService.reescreverLegendaComIA(1, patch, 'Texto anterior');
  const [reescrita] = chamadas;
  assert.equal(reescrita.fonte.rascunhoAtual, 'Texto anterior');
  assert.equal(reescrita.fonte.conteudo, patch.conteudo);
  const regras = reescrita.prompt.slice(reescrita.prompt.indexOf('Legenda para LinkedIn'), reescrita.prompt.indexOf('\n- Retorne APENAS'));
  assert.match(regras, /quem era afetado/);
  assert.match(regras, /homologação/);
  assert.ok(regras.includes(patch.url));
  for (const grupo of Object.values(GRUPOS_ARTE)) {
    const prep = await postService.prepararPostComIA(1, patch, grupo.chave);
    assert.equal(prep.usouIA, true);
    assert.ok(chamadas.at(-1).prompt.includes(regras));
    const arte = await postService.gerarResumoCardComIA(1, patch, grupo.chave);
    assert.equal(arte.tituloCard, tituloCard);
    assert.equal(prep.tituloCard, arte.tituloCard);
    assert.equal(arte.bloco2Texto, '');
    assert.equal(arte.legenda, undefined);
    for (const { prompt } of chamadas.slice(-2)) {
      assert.ok(prompt.includes(grupo.focoIA));
      assert.ok(prompt.includes(grupo.bloco1) && prompt.includes(grupo.bloco2));
      assert.match(prompt, /"tituloCard":/);
      assert.match(prompt, /compreensível sem a legenda/);
      assert.doesNotMatch(prompt, /até 60 caracteres cada/);
      assert.match(prompt, /Sem emojis/);
    }
  }
  for (const { prompt } of chamadas) {
    assert.match(prompt, /frases curtas/);
    assert.match(prompt, /Preserve versões/);
    assert.doesNotMatch(prompt, /Dê ênfase à J2A/);
  }
});

test('gerar textos mantém o título editado quando a IA não fornece um título utilizável', async t => {
  t.mock.method(require('../backend/services/ai-config-service'), 'resolverKeysEOrdem', () => ({ keys: { teste: true } }));
  const resposta = { bloco1: patch.conteudo, destaque: '3.2.29' };
  t.mock.method(require('../backend/services/ai-provider-client'), 'chamarIA', async () => ({ texto: JSON.stringify(resposta) }));
  for (const tituloCard of [undefined, ' ', 'a'.repeat(181), 'Resposta incompleta...']) {
    resposta.tituloCard = tituloCard;
    const arte = await postService.gerarResumoCardComIA(1, patch, 'curiosidade');
    assert.equal(arte.tituloCard, undefined);
    assert.equal(arte.destaque, '');
    assert.equal(arte.bloco1Texto, patch.conteudo);
  }
});

test('respostas inválidas não substituem o rascunho e a preparação recupera a legenda padrão', async t => {
  t.mock.method(require('../backend/services/ai-config-service'), 'resolverKeysEOrdem', () => ({ keys: { teste: true } }));
  let resposta;
  t.mock.method(require('../backend/services/ai-provider-client'), 'chamarIA', async () => resposta);
  for (resposta of [{ texto: '   ' }, { texto: 'Cortado', truncado: true }, { texto: '#J2AConsultoria' },
    { texto: 'a'.repeat(2201) }, { texto: {} }]) {
    await assert.rejects(postService.reescreverLegendaComIA(1, patch, 'Original'), { status: 502 });
  }
  for (const legenda of ['  ', null, {}]) {
    resposta = { texto: JSON.stringify({ legenda, bloco1: 'Fato' }) };
    const prep = await postService.prepararPostComIA(1, patch);
    assert.equal(prep.usouIA, false);
    assert.equal(prep.legenda, postService.gerarLegendaPadrao(patch));
  }
  resposta = { texto: JSON.stringify({ legenda: 'Post', bloco1: 'Fato' }), truncado: true };
  assert.equal((await postService.prepararPostComIA(1, patch)).usouIA, false);
  await assert.rejects(postService.gerarResumoCardComIA(1, patch), { status: 502 });
});

test('reescrita recebe o rascunho completo e repõe link e hashtags uma vez', async t => {
  t.mock.method(require('../backend/services/ai-config-service'), 'resolverKeysEOrdem', () => ({ keys: { teste: true } }));
  const original = 'a'.repeat(4999) + '!';
  let texto = 'Teste a atividade no Workflow.';
  t.mock.method(require('../backend/services/ai-provider-client'), 'chamarIA', async (_, cfg, prompt, dados) => {
    assert.equal(JSON.parse(dados).rascunhoAtual, original);
    return { texto };
  });
  for (const extras of ['', '\n🔗 Veja\n' + patch.url + '\n' + patch.url + '\n#Workflow #workflow #IA #Suporte #J2AConsultoria']) {
    texto = 'Teste a atividade no Workflow.' + extras;
    const legenda = await postService.reescreverLegendaComIA(1, patch, original);
    assert.equal(legenda.split(patch.url).length, 2);
    const tags = legenda.split('\n').at(-1).toLowerCase().split(' ');
    assert.equal(new Set(tags).size, tags.length);
    assert.ok(tags.length >= 4 && tags.length <= 5 && tags.includes('#j2aconsultoria'));
    if (extras) assert.ok(tags.includes('#workflow'));
  }
  assert.doesNotMatch(await postService.reescreverLegendaComIA(1, { ...patch, url: '' }, original), /https:|🔗/);
  assert.doesNotMatch(postService.gerarLegendaPadrao({ titulo: 'Fim de suporte do release 12.1' }), /🚀|homologação|AtualizacaoDeSistema/);
});

test('os 7 grupos aceitam os limites do editor sem cortar blocos ou destaque', async t => {
  const { GRUPOS_ARTE } = require('../backend/services/noticias-arte-grupos');
  t.mock.method(require('../backend/services/ai-config-service'), 'resolverKeysEOrdem', () => ({ keys: { teste: true } }));
  const maximo = { tituloCard: 'a'.repeat(180), bloco1: 'b'.repeat(480), bloco2: 'c'.repeat(480), destaque: 'd'.repeat(220), legenda: 'Post' };
  let dados = maximo;
  t.mock.method(require('../backend/services/ai-provider-client'), 'chamarIA', async () => ({ texto: JSON.stringify(dados) }));
  for (const grupo of Object.values(GRUPOS_ARTE)) {
    const prep = await postService.prepararPostComIA(1, patch, grupo.chave);
    assert.equal(prep.tituloCard, maximo.tituloCard);
    assert.equal(prep.destaque, grupo.usaDestaque ? maximo.destaque : '');
    assert.equal(prep.bloco1Texto, maximo.bloco1);
    assert.equal(prep.bloco2Texto, maximo.bloco2);
  }
  for (const campo of ['bloco1', 'bloco2', 'destaque']) {
    dados = { ...maximo, [campo]: maximo[campo] + '!' };
    await assert.rejects(postService.gerarResumoCardComIA(1, patch), { status: 502 });
  }
});

test('mídia temporária efêmera aceita apenas token válido e remove após uso', () => {
  const buf = Buffer.from('png-falso-teste');
  const token = socialService.registrarMidiaTemporaria(buf);
  assert.equal(token.length, 48);
  assert.deepEqual(socialService.obterMidiaTemporaria(token), buf);
  assert.equal(socialService.obterMidiaTemporaria('token-invalido'), null);
  socialService.removerMidiaTemporaria(token);
  assert.equal(socialService.obterMidiaTemporaria(token), null);
});

test('noticias.html e noticias-redes.js contêm telas em janela inteira e sem modal para publicação', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'noticias.html'), 'utf8');
  assert.ok(html.includes('Central de Notícias'));
  assert.ok(html.includes('id="painel-aba-redes"'));
  assert.ok(html.includes('id="painel-publicar-redes"'));
  assert.ok(html.includes('id="painel-aba-modelos"'));
  assert.ok(html.includes('id="painel-editor-modelo"'));
  assert.ok(html.includes('id="painel-noticia-avulsa"'));
  assert.ok(html.includes('noticias-redes.js'));
  assert.ok(html.includes('noticias-modelos.js'));
});

test('montarHtmlCard renderiza Layout Editorial v2 em 2 blocos e aplica perfil de publicação', () => {
  const html = postService.montarHtmlCard({
    sistema: 'TOTVS Protheus',
    tema: 'escuro',
    estilo: 'editorial',
    perfilPost: 'migracao',
    titulo: 'Migração para Release 12.1.2410',
    resumo: 'Primeiro bloco de novidades.\n\nSegundo bloco na prática.',
    dataLabel: '2026-12-11',
    fonteNome: 'TOTVS',
  });
  assert.ok(html.includes('Novidades e requisitos'));
  assert.ok(html.includes('Como preparar o ambiente'));
  assert.ok(html.includes('mig-window'));
  assert.ok(html.includes('Primeiro bloco de novidades.'));
  assert.ok(html.includes('Segundo bloco na prática.'));

  const htmlMkt = postService.montarHtmlCard({
    sistema: 'SoftExpert Suite',
    tema: 'claro',
    estilo: 'editorial',
    perfilPost: 'marketing',
    titulo: 'Novidades SoftExpert 2.2.3',
    resumo: 'Bloco 1.\n\nBloco 2.',
    dataLabel: '2026-12-11',
    fonteNome: 'SoftExpert',
  });
  assert.ok(htmlMkt.includes('split-side'));

  const htmlUrg = postService.montarHtmlCard({
    sistema: 'TOTVS Protheus',
    tema: 'escuro',
    estilo: 'editorial',
    perfilPost: 'urgente',
    titulo: 'Prazo obrigatório eSocial',
    resumo: 'Bloco 1.\n\nBloco 2.',
    dataLabel: '2026-12-11',
    fonteNome: 'TOTVS',
  });
  assert.ok(htmlUrg.includes('urg-hero'));
});

test('montarHtmlCard aplica personalizações do Modo 2 (cores, kicker, rodapé e logos)', () => {
  const html = postService.montarHtmlCard({
    sistema: 'TOTVS Protheus',
    tema: 'claro',
    titulo: 'Notícia customizada',
    resumo: 'Resumo customizado.',
    dataLabel: '2026-12-10',
    fonteNome: 'TOTVS',
    modelo: {
      temaBase: 'escuro',
      corFundo: '#112233',
      corDestaque: '#ff5500',
      corTexto: '#fefefe',
      kicker: 'Campanha Especial',
      ctaTitulo: 'J2A Fiscal',
      ctaTexto: 'Fale com nosso time fiscal',
    },
  });
  assert.ok(html.includes('#112233'));
  assert.ok(html.includes('#ff5500'));
  assert.ok(html.includes('Campanha Especial'));
  assert.ok(html.includes('J2A Fiscal'));
  assert.ok(html.includes('Fale com nosso time fiscal'));
});

test('montarHtmlCard aplica chamada personalizada no cabeçalho acima da categoria e do modelo', () => {
  const chamada = 'Dúvida:\nComo visualizar impostos na rotina CTBA940?';
  for (const estilo of ['classico', 'editorial', 'editorial-evolution']) {
    const html = postService.montarHtmlCard({
      sistema: 'TOTVS Protheus',
      tema: 'claro',
      estilo,
      perfilPost: 'boletim',
      chamada,
      titulo: 'Configurador de Tributos no Conciliador',
      resumo: 'Bloco 1.\n\nBloco 2.',
      dataLabel: '2026-12-11',
      fonteNome: 'TOTVS',
      modelo: { kicker: 'Kicker do Modelo' },
    });
    assert.ok(html.includes('Dúvida:\nComo visualizar impostos na rotina CTBA940?'), `Faltou chamada em ${estilo}`);
    assert.ok(!html.includes('Kicker do Modelo'), `Kicker do modelo não deveria sobrescrever chamada em ${estilo}`);
    assert.ok(html.includes('text-transform: none'), `Deveria preservar capitalização em ${estilo}`);
  }

  const htmlUi = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'noticias.html'), 'utf8');
  const jsRedes = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'js', 'noticias-redes.js'), 'utf8');
  assert.ok(htmlUi.includes('id="pub-input-chamada"'));
  assert.ok(jsRedes.includes('pub-input-chamada'));
});

test('montarHtmlCard renderiza categoria curiosidade nos templates Insight Spotlight claro e escuro', () => {
  for (const estilo of ['insight-spotlight', 'insight-spotlight-dark']) {
    const html = postService.montarHtmlCard({
      sistema: 'TOTVS Protheus',
      estilo,
      perfilPost: 'curiosidade',
      chamada: 'Curiosidade sobre a contabilização de NDF e NCC',
      titulo: 'Como funciona na rotina',
      resumo: 'Entenda a regra.\n\nVeja como aplicar no Protheus.',
      dataLabel: '2026-12-11',
      fonteNome: 'TOTVS',
    });
    assert.ok(html.includes('Contexto / A dúvida'), `Faltou bloco1 em ${estilo}`);
    assert.ok(html.includes('Como funciona na prática'), `Faltou bloco2 em ${estilo}`);
    assert.ok(html.includes('Curiosidade sobre a contabilização de NDF e NCC'), `Faltou chamada em ${estilo}`);
    assert.ok(!html.includes('Curadoria Técnica'), `Não deveria conter Curadoria Técnica por padrão em ${estilo}`);
    assert.ok(html.includes('J2A Consultoria'), `Faltou J2A Consultoria por padrão em ${estilo}`);
  }
});

test('montarHtmlCard aplica rodapé personalizado acima do padrão e do modelo', () => {
  for (const estilo of ['classico', 'editorial', 'insight-spotlight']) {
    const html = postService.montarHtmlCard({
      sistema: 'TOTVS Protheus',
      estilo,
      rodapeTitulo: 'J2A • Especialistas Protheus',
      rodapeTexto: 'Fale com nossa consultoria hoje mesmo',
      titulo: 'Título teste',
      resumo: 'Bloco 1.\n\nBloco 2.',
      dataLabel: '2026-12-11',
      fonteNome: 'TOTVS',
      modelo: { ctaTitulo: 'Modelo Título', ctaTexto: 'Modelo Texto' },
    });
    assert.ok(html.includes('J2A • Especialistas Protheus'), `Faltou rodapeTitulo em ${estilo}`);
    assert.ok(html.includes('Fale com nossa consultoria hoje mesmo'), `Faltou rodapeTexto em ${estilo}`);
    assert.ok(!html.includes('Modelo Título'), `Modelo não deveria sobrescrever rodapeTitulo em ${estilo}`);
  }
  const htmlUi = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'noticias.html'), 'utf8');
  const jsRedes = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'js', 'noticias-redes.js'), 'utf8');
  assert.ok(htmlUi.includes('id="pub-input-rodape-titulo"'));
  assert.ok(htmlUi.includes('id="pub-input-rodape-texto"'));
  assert.ok(jsRedes.includes('pub-input-rodape-titulo'));
  assert.ok(jsRedes.includes('pub-input-rodape-texto'));
});
