'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { avaliarArquivos, OBRIGATORIOS } = require('../backend/homologacao/escopo-release');
const { gruposIntegrados } = require('../backend/cli/preflight-release');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const crypto = require('crypto');

test('release de grupos exige integração no supervisor', () => {
  assert.equal(gruposIntegrados('new SupervisorCanais({ db, grupos: new RegistroGrupos({ db }) })'), true);
  assert.equal(gruposIntegrados('new SupervisorCanais({ db })'), false);
});

test('retorno restaura fontes anteriores e coloca arquivos novos em quarentena', { skip: process.platform !== 'win32' }, () => {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-retorno-'));
  try {
    const talk = path.join(pasta, 'talk'); const anterior = path.join(pasta, 'anterior');
    const quarentena = path.join(pasta, 'quarentena'); const zip = path.join(pasta, 'fontes.zip');
    fs.mkdirSync(path.join(talk, 'backend'), { recursive: true });
    fs.mkdirSync(path.join(talk, 'data'), { recursive: true });
    fs.mkdirSync(path.join(anterior, 'backend'), { recursive: true });
    fs.writeFileSync(path.join(anterior, 'backend', 'existente.js'), 'antes');
    fs.writeFileSync(path.join(talk, 'backend', 'existente.js'), 'depois');
    fs.writeFileSync(path.join(talk, 'backend', 'novo.js'), 'novo');
    fs.writeFileSync(path.join(talk, 'backend', 'independente.js'), 'preservar');
    fs.writeFileSync(path.join(talk, 'data', 'ia-talk.db'), 'dados');
    const manifesto = path.join(pasta, 'manifesto.json');
    fs.writeFileSync(manifesto, JSON.stringify({ arquivos: [{ caminho: 'backend/existente.js' }, { caminho: 'backend/novo.js' }] }));
    const ps = path.join(pasta, 'ensaio.ps1');
    fs.writeFileSync(ps, `param($helper,$antes,$zip,$talk,$manifesto,$quarentena)\n$ErrorActionPreference = 'Stop'\nAdd-Type -AssemblyName System.IO.Compression.FileSystem\nCompress-Archive -Path (Join-Path $antes '*') -DestinationPath $zip\n. $helper\nRestaurar-FontesIaTalk -Talk $talk -Fontes $zip -Manifesto $manifesto -Quarentena $quarentena\n`);
    const helper = path.resolve(__dirname, '../../../deploy/ia-talk/fontes-restaurar.ps1');
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', ps, helper, anterior, zip, talk, manifesto, quarentena], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.equal(fs.readFileSync(path.join(talk, 'backend', 'existente.js'), 'utf8'), 'antes');
    assert.equal(fs.existsSync(path.join(talk, 'backend', 'novo.js')), false);
    assert.equal(fs.readFileSync(path.join(quarentena, 'backend', 'novo.js'), 'utf8'), 'novo');
    assert.equal(fs.readFileSync(path.join(talk, 'backend', 'independente.js'), 'utf8'), 'preservar');
    assert.equal(fs.readFileSync(path.join(talk, 'data', 'ia-talk.db'), 'utf8'), 'dados');
  } finally {
    const raizTemp = fs.realpathSync(os.tmpdir()).toLowerCase() + path.sep;
    const alvo = fs.realpathSync(pasta).toLowerCase();
    if (!alvo.startsWith(raizTemp)) throw new Error('Pasta temporária fora do diretório esperado.');
    fs.rmSync(pasta, { recursive: true, force: true });
  }
});

test('primeira instalação valida manifesto e não sobrescreve instalação existente', { skip: process.platform !== 'win32' }, () => {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-primeira-'));
  try {
    const projeto = path.join(pasta, 'iahub'); const fixture = path.join(pasta, 'fixture');
    fs.mkdirSync(path.join(projeto, 'node_modules'), { recursive: true });
    for (const nome of ['express', 'better-sqlite3', 'socket.io', 'dotenv', 'whatsapp-web.js']) fs.mkdirSync(path.join(projeto, 'node_modules', nome), { recursive: true });
    fs.mkdirSync(path.join(projeto, 'packages', 'ui', 'frontend'), { recursive: true });
    fs.mkdirSync(fixture);
    const fonte = path.join(fixture, 'servidor.js'); fs.writeFileSync(fonte, 'conteúdo fictício');
    const hash = crypto.createHash('sha256').update(fs.readFileSync(fonte)).digest('hex');
    const manifesto = path.join(fixture, 'manifesto.json');
    fs.writeFileSync(manifesto, JSON.stringify({ produto: 'IA Talk', versao: 'teste', arquivos: [{ caminho: 'backend/servidor.js', sha256: hash }] }));
    const zip = path.join(pasta, 'pacote.zip'); const ps = path.join(pasta, 'ensaio.ps1');
    fs.writeFileSync(ps, `param($instalador,$fonte,$manifesto,$zip,$projeto)\n$ErrorActionPreference = 'Stop'\nAdd-Type -AssemblyName System.IO.Compression.FileSystem\n$z = [IO.Compression.ZipFile]::Open($zip, 'Create')\ntry { [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z, $fonte, 'ia-talk/backend/servidor.js') | Out-Null; [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z, $manifesto, 'ia-talk/_manifesto.json') | Out-Null } finally { $z.Dispose() }\nfunction Get-Service { return $null }\n& $instalador -Zip $zip -Projeto $projeto\ntry { & $instalador -Zip $zip -Projeto $projeto; throw 'Deveria recusar sobrescrita' } catch { if ($_.Exception.Message -notmatch 'existe') { throw } }\n`);
    const instalador = path.resolve(__dirname, '../../../deploy/ia-talk/1-preparar-primeira-instalacao.ps1');
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', ps, instalador, fonte, manifesto, zip, projeto], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.equal(fs.readFileSync(path.join(projeto, 'apps', 'IA Talk', 'backend', 'servidor.js'), 'utf8'), 'conteúdo fictício');
  } finally {
    const raizTemp = fs.realpathSync(os.tmpdir()).toLowerCase() + path.sep;
    const alvo = fs.realpathSync(pasta).toLowerCase();
    if (!alvo.startsWith(raizTemp)) throw new Error('Pasta temporária fora do diretório esperado.');
    fs.rmSync(pasta, { recursive: true, force: true });
  }
});

test('aceita uma release operacional restrita ao IA Talk', () => {
  const r = avaliarArquivos({
    alterados: [
      'apps/IA Talk/backend/rotas/canais.js',
      'apps\\IA Talk\\frontend\\canais.html',
      'deploy/ia-talk/0-gerar-pacote.ps1',
      'deploy/ia-talk/3-atualizar.ps1',
      'deploy/ia-talk/4-restaurar.ps1',
    ],
    presentes: OBRIGATORIOS,
  });
  assert.equal(r.pronto, true);
  assert.deepEqual(r.bloqueios, []);
});

test('bloqueia alteração do IA Command ou de outro produto', () => {
  const r = avaliarArquivos({ alterados: ['apps/IA Command/modules/whatsapp/service.js'], presentes: OBRIGATORIOS });
  assert.equal(r.pronto, false);
  assert.deepEqual(r.bloqueios[0], {
    codigo: 'fora_ia_talk',
    arquivos: ['apps/IA Command/modules/whatsapp/service.js'],
  });
});

test('inclui grupos operacionais e bloqueia protótipos e bibliotecas adiadas', () => {
  const r = avaliarArquivos({
    alterados: [
      'apps/IA Talk/backend/grupos/registro-grupo.js',
      'apps/IA Talk/prototipos/associacao-atendimento/index.html',
      'apps/IA Talk/backend/lib/operacoes-externas/index.js',
    ],
    presentes: OBRIGATORIOS,
  });
  assert.equal(r.pronto, false);
  assert.equal(r.bloqueios[0].codigo, 'escopo_adiado');
  assert.deepEqual(r.bloqueios[0].arquivos, [
    'apps/IA Talk/prototipos/associacao-atendimento/index.html',
    'apps/IA Talk/backend/lib/operacoes-externas/index.js',
  ]);
});

test('bloqueia release sem arquivo operacional obrigatório', () => {
  const r = avaliarArquivos({ alterados: ['apps/IA Talk/backend/servidor.js'], presentes: OBRIGATORIOS.slice(1) });
  assert.equal(r.pronto, false);
  assert.deepEqual(r.bloqueios[0], {
    codigo: 'arquivo_obrigatorio_ausente',
    arquivos: [OBRIGATORIOS[0]],
  });
});
