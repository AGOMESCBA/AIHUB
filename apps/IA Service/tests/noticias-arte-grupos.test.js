'use strict';

// Layouts por grupo da Central de Notícias: 7 grupos, claro/escuro no mesmo arquivo,
// todos os textos editáveis (campo vazio = padrão; Bloco 2 e Destaque vazios somem).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const database = require('../backend/database');
const MIGRACOES = require('../backend/database/migrations');
const db = new Database(':memory:');
for (const v of [100, 103, 104, 105]) db.exec(MIGRACOES.find(m => m.version === v).sql);
database.getDB = () => db;

const arteGrupos = require('../backend/services/noticias-arte-grupos');
const postService = require('../backend/services/noticias-post-service');
const redesRepo = require('../backend/repositories/noticias-redes-repository');
const modelosRepo = require('../backend/repositories/noticias-modelos-repository');

const GRUPOS = ['noticia', 'atualizacao', 'migracao', 'boletim', 'alerta', 'curiosidade', 'informativo'];
const base = { sistema: 'TOTVS Protheus', titulo: 'Título da notícia', resumo: 'Parágrafo um.\n\nParágrafo dois.', dataLabel: '2026-12-10', fonteNome: 'Central TOTVS' };

test('os 7 grupos existem, com 1 arquivo de layout cada', () => {
  assert.deepEqual(Object.keys(arteGrupos.GRUPOS_ARTE), GRUPOS);
  for (const g of GRUPOS) {
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'backend', 'assets', 'noticias', 'templates', 'grupos', `${g}.html`)), g);
  }
});

test('cada grupo gera claro e escuro sem placeholder sobrando e sem script', () => {
  for (const grupo of GRUPOS) {
    for (const tema of ['claro', 'escuro']) {
      for (const sistema of ['TOTVS Protheus', 'SoftExpert Suite']) {
        const html = postService.montarHtmlCard({ ...base, sistema, grupo, tema, conteudo: { destaque: 'X' } });
        assert.ok(!/\{\{[a-zA-Z0-9]+\}\}/.test(html), `${grupo}/${tema}: placeholder sobrando`);
        assert.ok(!/<script/i.test(html), `${grupo}: script`);
        assert.ok(html.includes(`g-${grupo} tema-${tema}`), `${grupo}: classes do tema`);
      }
    }
  }
});

test('todos os textos editáveis aparecem na arte e são escapados', () => {
  const conteudo = {
    chamada: 'CHAMADA <b>X</b>', titulo: 'Meu título', destaqueRotulo: 'Versão', destaque: '12.1.2510',
    bloco1Titulo: 'Rótulo um', bloco1Texto: 'Texto um', bloco2Titulo: 'Rótulo dois', bloco2Texto: 'Texto dois',
    fonte: 'Minha fonte', data: '01/01/2027', fonteRotulo: 'Origem:', linkTexto: 'Veja na legenda',
    selo: 'NOVIDADE', rodapeTitulo: 'Rodapé T', rodapeTexto: 'Rodapé texto',
  };
  const html = postService.montarHtmlCard({ ...base, grupo: 'atualizacao', tema: 'claro', conteudo });
  for (const [campo, valor] of Object.entries(conteudo)) {
    if (campo === 'chamada') continue;
    assert.ok(html.includes(valor), `${campo} ausente`);
  }
  assert.ok(html.includes('CHAMADA &lt;b&gt;X&lt;/b&gt;'));
  const boletim = postService.montarHtmlCard({ ...base, grupo: 'boletim', tema: 'claro', conteudo: { assuntoRotulo: 'Tema da nota' } });
  assert.ok(boletim.includes('Tema da nota'));
});

test('campo vazio usa o padrão; Bloco 2 e Destaque vazios somem', () => {
  const html = postService.montarHtmlCard({
    ...base, grupo: 'migracao', tema: 'escuro',
    conteudo: { chamada: '', titulo: '', bloco1Titulo: '', bloco1Texto: '', bloco2Texto: '', destaque: '', fonteRotulo: '' },
  });
  assert.ok(html.includes('MIGRAÇÃO DE VERSÃO'));
  assert.ok(html.includes('Título da notícia'));
  assert.ok(html.includes('O que muda'));
  assert.ok(html.includes('Parágrafo um.'), 'bloco 1 vazio usa o resumo');
  assert.ok(html.includes('Fonte oficial:'));
  assert.ok(html.includes('faixa-versao heroi oculto'), 'destaque vazio oculto');
  assert.ok(html.includes('col col2 oculto'), 'bloco 2 vazio oculto');
});

test('sem conteúdo editado, o resumo antigo é dividido nos 2 blocos', () => {
  const html = postService.montarHtmlCard({ ...base, grupo: 'boletim', tema: 'claro' });
  assert.ok(html.includes('Parágrafo um.') && html.includes('Parágrafo dois.'));
});

test('Curiosidade não usa destaque; Informativo sai sem marca do sistema por padrão', () => {
  const cur = postService.montarHtmlCard({ ...base, grupo: 'curiosidade', tema: 'claro', conteudo: { destaque: 'NÃO DEVE APARECER' } });
  assert.ok(!cur.includes('NÃO DEVE APARECER'));
  const inf = postService.montarHtmlCard({ ...base, grupo: 'informativo', tema: 'claro' });
  assert.ok(inf.includes('institucional'));
  const infComSistema = postService.montarHtmlCard({ ...base, grupo: 'informativo', tema: 'claro', conteudo: { mostrarSistema: true } });
  assert.ok(infComSistema.includes(' protheus"'));
});

test('modelo personalizado: cor de destaque substitui a do grupo; fundo e cor do texto não se aplicam', () => {
  const modelo = { corDestaque: '#123456', corFundo: '#ff0000', corTexto: '#00ff00', kicker: 'CAMPANHA', ctaTitulo: 'Rodapé do modelo' };
  const html = postService.montarHtmlCard({ ...base, grupo: 'noticia', tema: 'claro', modelo });
  assert.ok(html.includes('--cor-grupo: #123456 !important'));
  assert.ok(!html.includes('#ff0000') && !html.includes('#00ff00'));
  assert.ok(html.includes('CAMPANHA') && html.includes('Rodapé do modelo'));
  const editado = postService.montarHtmlCard({ ...base, grupo: 'noticia', tema: 'claro', modelo, conteudo: { chamada: 'DO USUÁRIO' } });
  assert.ok(editado.includes('DO USUÁRIO') && !editado.includes('CAMPANHA'), 'texto do usuário vence o modelo');
});

test('título conta em dobro na densidade', () => {
  const titulo = 'T'.repeat(180);
  const html = postService.montarHtmlCard({ ...base, grupo: 'noticia', tema: 'claro', conteudo: { titulo, bloco1Texto: 'curto', bloco2Texto: '' } });
  assert.ok(html.includes('densidade-media'));
});

test('chaves antigas de perfil e estilo viram grupos', () => {
  assert.equal(arteGrupos.normalizarGrupo('marketing'), 'atualizacao');
  assert.equal(arteGrupos.normalizarGrupo('urgente'), 'alerta');
  assert.equal(arteGrupos.normalizarGrupo('red-alert-premium'), 'alerta');
  assert.equal(arteGrupos.normalizarGrupo('insight-spotlight-dark'), 'curiosidade');
  assert.equal(arteGrupos.normalizarGrupo('xyz'), 'boletim');
});

test('normalizarConteudoArte descarta campos desconhecidos e corta nos limites', () => {
  const c = arteGrupos.normalizarConteudoArte({ grupo: 'urgente', titulo: 'x'.repeat(500), destaque: 'y'.repeat(300), hack: '<script>' });
  assert.equal(c.grupo, 'alerta');
  assert.equal(c.titulo.length, 180);
  assert.equal(c.destaque.length, 220);
  assert.equal(c.hack, undefined);
  assert.equal(arteGrupos.normalizarConteudoArte('texto'), null);
});

test('rascunho guarda o conteúdo da arte e preserva quando a chamada não o envia', () => {
  const conteudoArte = { grupo: 'alerta', titulo: 'Prazo', destaque: '31/01/2027', bloco1Titulo: 'Impacto real' };
  redesRepo.salvarRascunho(1, 10, { tema: 'escuro', titulo: 'Prazo', resumo: 'a', legenda: 'b', conteudoArte });
  let r = redesRepo.obterRascunho(1, 10);
  assert.equal(r.tema, 'escuro');
  assert.equal(r.conteudoArte.grupo, 'alerta');
  assert.equal(r.conteudoArte.destaque, '31/01/2027');
  redesRepo.salvarRascunho(1, 10, { tema: 'claro', titulo: 'Prazo', resumo: 'a', legenda: 'c' });
  r = redesRepo.obterRascunho(1, 10);
  assert.equal(r.legenda, 'c');
  assert.equal(r.conteudoArte.bloco1Titulo, 'Impacto real', 'conteúdo mantido');
  // Rascunho antigo, sem conteudo_arte, continua sendo lido.
  db.prepare("INSERT INTO noticias_rascunhos_sociais (empresa_id, registro_id, tema, titulo, resumo, legenda, atualizado_em) VALUES (1, 11, 'claro', 't', 'r', 'l', 'x')").run();
  assert.equal(redesRepo.obterRascunho(1, 11).conteudoArte, null);
});

test('modelos antigos recebem grupo pela regra perfil/estilo; novos gravam o grupo', () => {
  const antigo = modelosRepo.criar(1, { nome: 'Antigo alerta', estilo: 'compliance-alert', perfilPost: 'boletim' });
  assert.equal(antigo.grupo, 'alerta');
  const antigoMkt = modelosRepo.criar(1, { nome: 'Antigo marketing', estilo: 'editorial', perfilPost: 'marketing' });
  assert.equal(antigoMkt.grupo, 'atualizacao');
  const novo = modelosRepo.criar(1, { nome: 'Novo', grupo: 'curiosidade' });
  assert.equal(novo.grupo, 'curiosidade');
});

test('tela de publicação usa Grupo e campos editáveis; estilo antigo saiu', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'noticias.html'), 'utf8');
  for (const id of ['pub-grupo', 'pub-input-chamada', 'pub-input-titulo', 'pub-input-destaque', 'pub-input-destaque-rotulo',
    'pub-input-bloco1-titulo', 'pub-input-bloco1', 'pub-input-bloco2-titulo', 'pub-input-bloco2', 'pub-input-fonte',
    'pub-input-data', 'pub-input-fonte-rotulo', 'pub-input-link-texto', 'pub-input-selo', 'pub-input-assunto-rotulo',
    'pub-restaurar-padroes', 'pub-chk-mostrar-sistema', 'mod-grupo']) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.ok(!html.includes('id="pub-estilo-visual"'));
  assert.ok(!html.includes('id="pub-perfil-post"'));
  assert.ok(!html.includes('id="pub-input-resumo"'));
  assert.ok(html.includes('id="pub-aba-textos"'));
  assert.ok(html.includes('id="pub-aba-estilos"'));
  assert.ok(html.includes('id="pub-estilos-lista"'));
  assert.ok(html.includes('id="pub-resetar-estilos"'));
});

test('normalizarEstilosArte valida hex, limita escala e descarta entradas inválidas', () => {
  const est = arteGrupos.normalizarEstilosArte({
    chamada: { bg: '#dc2626', fg: '#ffffff', negrito: true, escala: 115 },
    titulo: { bg: 'javascript:alert(1)', fg: 'red', escala: 999 },
    bloco1: { escala: 50 },
    desconhecida: { bg: '#000000' },
  });
  assert.deepEqual(est, {
    chamada: { bg: '#DC2626', fg: '#FFFFFF', negrito: true, escala: 115 },
    titulo: { escala: 140 },
    bloco1: { escala: 80 },
  });
  assert.equal(arteGrupos.normalizarEstilosArte({ chamada: { escala: 100 } }), null);
});

test('montarHtmlCard aplica CSS de estilos por tag e rascunho persiste estilos', () => {
  const conteudo = {
    grupo: 'noticia',
    estilos: {
      chamada: { bg: '#DC2626', fg: '#FFFFFF', negrito: true, escala: 120 },
      rodape: { fg: '#111827', escala: 90 },
    },
  };
  const html = postService.montarHtmlCard({ ...base, grupo: 'noticia', tema: 'claro', conteudo });
  assert.ok(html.includes('id="estilos-tags-usuario"'));
  assert.ok(html.includes('background: #DC2626 !important'));
  assert.ok(html.includes('color: #FFFFFF !important'));
  assert.ok(html.includes('font-weight: 800 !important'));
  assert.ok(html.includes('calc(var(--fs-cat) * 1.20)'));

  redesRepo.salvarRascunho(1, 22, { tema: 'claro', titulo: 'T', resumo: 'R', legenda: 'L', conteudoArte: conteudo });
  const salvo = redesRepo.obterRascunho(1, 22);
  assert.deepEqual(salvo.conteudoArte.estilos, conteudo.estilos);
});

test('Atualização: texto corrido não vira lista de checks; múltiplas linhas viram lista real', () => {
  const corrido = postService.montarHtmlCard({
    ...base,
    grupo: 'atualizacao',
    tema: 'claro',
    conteudo: { bloco1Titulo: 'PROBLEMA', bloco1Texto: 'Ao acessar o Painel eSocial no TAF, pode surgir erro de autenticação.' },
  });
  assert.ok(!corrido.includes('<ul class="lista-itens">'));
  assert.ok(corrido.includes('<p class="txt">Ao acessar o Painel eSocial no TAF, pode surgir erro de autenticação.</p>'));

  const lista = postService.montarHtmlCard({
    ...base,
    grupo: 'atualizacao',
    tema: 'claro',
    conteudo: { bloco1Texto: 'Novidade um\nNovidade dois' },
  });
  assert.ok(lista.includes('<ul class="lista-itens"><li>Novidade um</li><li>Novidade dois</li></ul>'));
});

test('Alerta & Prazo: destaque curto mantém fonte padrão; destaque longo reduz automaticamente', () => {
  const curto = postService.montarHtmlCard({ ...base, grupo: 'alerta', tema: 'escuro', conteudo: { destaque: '17/12/2026' } });
  assert.ok(!curto.includes('id="estilo-destaque-longo"'));

  const longo = postService.montarHtmlCard({
    ...base,
    grupo: 'alerta',
    tema: 'escuro',
    conteudo: {
      destaqueRotulo: 'MENSAGEM DE ERRO',
      destaque: 'Ao acessar o Painel Esocial no TAF: "The request requires authentication. The server might return this response for a page behind a login."',
    },
  });
  assert.ok(longo.includes('id="estilo-destaque-longo"'));
  assert.ok(longo.includes('--fs-prazo: 26px !important'));
});
