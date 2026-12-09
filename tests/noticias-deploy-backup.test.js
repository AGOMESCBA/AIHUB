const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

test('backup do IA Service copia banco e WAL e recusa backup sem banco principal', () => {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'iahub-noticias-backup-'));
  const projeto = path.join(raiz, 'projeto');
  const dados = path.join(projeto, 'apps', 'IA Service', 'data');
  const backups = path.join(raiz, 'backups');
  const atualizador = path.resolve(__dirname, '../deploy/3-atualizar.ps1');
  fs.mkdirSync(dados, { recursive: true });
  fs.writeFileSync(path.join(dados, 'ia-service.db'), 'BANCO');
  fs.writeFileSync(path.join(dados, 'ia-service.db-wal'), 'WAL');
  const literal = s => `'${s.replace(/'/g, "''")}'`;
  const codigo = `
$ErrorActionPreference = 'Stop'
$PROJECT_PATH = ${literal(projeto)}
$BACKUP_ROOT = ${literal(backups)}
# Mesmo arranjo do 3-atualizar.ps1: os bancos vão para uma pasta temporária (depois vira um zip).
$script:BackupBdsTempDir = Join-Path $BACKUP_ROOT '_tmp-bds-teste'
$tokens = $null; $erros = $null
$arvore = [System.Management.Automation.Language.Parser]::ParseFile(${literal(atualizador)}, [ref]$tokens, [ref]$erros)
if ($erros.Count) { throw 'Erro de sintaxe no atualizador.' }
$funcao = $arvore.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Backup-IaService' }, $true)
if (!$funcao) { throw 'Funcao de backup ausente.' }
Invoke-Expression $funcao.Extent.Text
Backup-IaService
$pasta = Join-Path $script:BackupBdsTempDir 'ia-service-bd'
if ((Get-Content -LiteralPath (Join-Path $pasta 'ia-service.db') -Raw) -ne 'BANCO') { throw 'Banco nao copiado.' }
if ((Get-Content -LiteralPath (Join-Path $pasta 'ia-service.db-wal') -Raw) -ne 'WAL') { throw 'WAL nao copiado.' }
Remove-Item -LiteralPath ${literal(path.join(dados, 'ia-service.db'))}
$falhou = $false
try { Backup-IaService } catch { $falhou = $true }
if (!$falhou) { throw 'Aceitou backup sem banco principal.' }
`;
  const encoded = Buffer.from(codigo, 'utf16le').toString('base64');
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-EncodedCommand', encoded], { encoding: 'utf8', stdio: 'pipe' });
    assert.ok(true);
  } finally {
    if (path.dirname(raiz) === os.tmpdir() && path.basename(raiz).startsWith('iahub-noticias-backup-')) fs.rmSync(raiz, { recursive: true, force: true });
  }
});
