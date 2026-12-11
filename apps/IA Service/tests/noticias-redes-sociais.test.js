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

test('gerarLegendaPadrao enfatiza J2A Consultoria e inclui o link oficial', () => {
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
