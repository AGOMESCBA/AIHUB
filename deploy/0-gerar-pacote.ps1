# ============================================================
# IAHub - Gerar Pacote de Deploy
# Execute no seu computador local (nao precisa de Administrador)
# Gera um .zip pronto para enviar ao servidor Windows Server 2019
# ============================================================

$ErrorActionPreference = "Stop"

$SCRIPT_DIR   = Split-Path -Parent $MyInvocation.MyCommand.Path
$PROJECT_ROOT = Split-Path -Parent $SCRIPT_DIR

$TIMESTAMP    = Get-Date -Format "yyyyMMdd_HHmm"
$PACKAGE_NAME = "iahub-deploy-$TIMESTAMP.zip"
$OUTPUT_PATH  = Join-Path $env:USERPROFILE "Desktop\$PACKAGE_NAME"

Write-Host ""
Write-Host "============================================" -ForegroundColor Cyan
Write-Host "  IAHub - Gerar Pacote de Deploy" -ForegroundColor Cyan
Write-Host "============================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "Projeto: $PROJECT_ROOT"
Write-Host "Saida:   $OUTPUT_PATH"
Write-Host "Seguro:  nao inclui banco, .env, uploads, sessoes ou dados locais"
Write-Host ""

# Pastas/arquivos excluidos do pacote (dados locais, secrets e artefatos de trabalho)
$EXCLUDE_DIRS  = @(
    "node_modules",
    ".git",
    ".wwebjs_auth",
    ".wwebjs_cache",
    "logs",
    ".claude",
    ".agents",
    ".vscode",
    "tmp",
    "tests",
    "_prod_compare",
    "backups",
    "data",
    "uploads",
    "sessions"
)
$EXCLUDE_FILES = @(".env", "*.log", "*.err", "data.json", "*.db", "*.sqlite", "*.sqlite3", ".repomixignore", "repomix-output.xml", "repomix.config.json")

function Test-DeployFile {
    param(
        [Parameter(Mandatory=$true)]
        [System.IO.FileInfo]$File
    )

    $relative = $File.FullName.Substring($PROJECT_ROOT.Length + 1)
    $parts = $relative.Split([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)

    $skip = $false

    foreach ($dir in $EXCLUDE_DIRS) {
        if ($parts -contains $dir) { $skip = $true; break }
    }

    if (!$skip) {
        foreach ($pattern in $EXCLUDE_FILES) {
            if ($File.Name -like $pattern) { $skip = $true; break }
        }
    }

    !$skip
}

# ------------------------------------------------------------
# O pacote sai SEMPRE do ultimo commit (HEAD), nunca da pasta de trabalho.
# Alteracoes nao commitadas (de qualquer agente ou pessoa) nao entram e nao
# sao tocadas: NAO use git stash, checkout ou copia limpa antes deste script.
# ------------------------------------------------------------
$git = Get-Command git -ErrorAction SilentlyContinue
if (!$git -or !(Test-Path (Join-Path $PROJECT_ROOT ".git"))) {
    Write-Host "ERRO: git nao encontrado. O pacote precisa ser gerado a partir de um commit." -ForegroundColor Red
    exit 1
}
$tarExe = Join-Path $env:SystemRoot "System32\tar.exe"
if (!(Test-Path $tarExe)) {
    Write-Host "ERRO: $tarExe nao encontrado (necessario para extrair o commit)." -ForegroundColor Red
    exit 1
}

$commitFull = (& git -C $PROJECT_ROOT rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or !$commitFull) { throw "Nao foi possivel ler o commit atual (HEAD)." }
$commitInfo = (& git -C $PROJECT_ROOT log -1 --format="%h %ad %s" --date=format:"%d/%m/%Y %H:%M" HEAD) -join ""
$branch     = (& git -C $PROJECT_ROOT rev-parse --abbrev-ref HEAD) -join ""

Write-Host "Commit:  $commitInfo" -ForegroundColor Cyan
Write-Host "Branch:  $branch"

$noRemoto = & git -C $PROJECT_ROOT branch -r --contains $commitFull 2>$null
if (!$noRemoto) {
    Write-Host "  AVISO: este commit ainda nao esta no GitHub (falta push)." -ForegroundColor Yellow
}

$pendentes = @(& git -C $PROJECT_ROOT status --porcelain --untracked-files=all | Where-Object { $_ -and $_ -notmatch '^\?\? tmp/' })
if ($pendentes.Count -gt 0) {
    Write-Host ""
    Write-Host "  AVISO: $($pendentes.Count) alteracao(oes) NAO commitada(s) ficam FORA do pacote:" -ForegroundColor Yellow
    $pendentes | Select-Object -First 25 | ForEach-Object { Write-Host "    $_" -ForegroundColor Gray }
    if ($pendentes.Count -gt 25) { Write-Host "    ... e mais $($pendentes.Count - 25)" -ForegroundColor Gray }
    Write-Host "  Se alguma delas precisa ir para producao, faca o commit e gere o pacote de novo." -ForegroundColor Yellow
}
Write-Host ""

Write-Host "Extraindo arquivos do commit..." -ForegroundColor Yellow

$EXPORT_ROOT = Join-Path ([IO.Path]::GetTempPath()) "iahub-pacote-$TIMESTAMP-$PID"
$exportTar   = "$EXPORT_ROOT.tar"
if (Test-Path $EXPORT_ROOT) { Remove-Item $EXPORT_ROOT -Recurse -Force }
New-Item -ItemType Directory -Path $EXPORT_ROOT | Out-Null

try {
    & git -C $PROJECT_ROOT archive --format=tar --output="$exportTar" $commitFull
    if ($LASTEXITCODE -ne 0) { throw "git archive falhou." }
    & $tarExe -xf "$exportTar" -C "$EXPORT_ROOT"
    if ($LASTEXITCODE -ne 0) { throw "Falha ao extrair o commit com tar." }
} catch {
    Remove-Item $EXPORT_ROOT -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item $exportTar -Force -ErrorAction SilentlyContinue
    throw
}
Remove-Item $exportTar -Force -ErrorAction SilentlyContinue

# Daqui em diante os arquivos vem da copia extraida do commit.
$PROJECT_ROOT = (Resolve-Path $EXPORT_ROOT).Path

$files = Get-ChildItem -Path $PROJECT_ROOT -Recurse -File | Where-Object { Test-DeployFile $_ }

Write-Host "  $($files.Count) arquivos coletados do commit $($commitFull.Substring(0,8))." -ForegroundColor Gray

if (!(Test-Path "$PROJECT_ROOT\.env.example")) {
    Write-Host "  AVISO: .env.example nao encontrado no commit!" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "Criando ZIP..." -ForegroundColor Yellow

Add-Type -AssemblyName System.IO.Compression.FileSystem

if (Test-Path $OUTPUT_PATH) { Remove-Item $OUTPUT_PATH -Force }

$zip     = [System.IO.Compression.ZipFile]::Open($OUTPUT_PATH, 'Create')
$skipped = @()

foreach ($file in $files) {
    $relative  = $file.FullName.Substring($PROJECT_ROOT.Length + 1)
    $entryName = "iahub\$relative"

    try {
        $fs = [System.IO.File]::Open(
            $file.FullName,
            [System.IO.FileMode]::Open,
            [System.IO.FileAccess]::Read,
            [System.IO.FileShare]::ReadWrite)

        $entry       = $zip.CreateEntry($entryName, [System.IO.Compression.CompressionLevel]::Optimal)
        $entryStream = $entry.Open()
        $fs.CopyTo($entryStream)
        $entryStream.Dispose()
        $fs.Dispose()
    } catch {
        $skipped += $relative
        Write-Host "  PULADO: $relative" -ForegroundColor Yellow
    }
}

$zip.Dispose()

Remove-Item $EXPORT_ROOT -Recurse -Force -ErrorAction SilentlyContinue

function Test-ZipEntryUnsafe {
    param(
        [Parameter(Mandatory=$true)]
        [string]$Name
    )

    $entryName = $Name.Replace('\', '/')

    if ($entryName -notmatch '^iahub(/|$)') {
        return "fora da pasta iahub"
    }

    if ($entryName -match '(^|/)\.\.(/|$)|^[A-Za-z]:') {
        return "caminho invalido"
    }

    if ($entryName -match '^iahub/(data|uploads|sessions|\.wwebjs_auth|\.wwebjs_cache|logs|backups|node_modules)(/|$)') {
        return "diretorio protegido"
    }

    if ($entryName -match '(^|/)\.env$|(^|/)data\.json$|\.(db|sqlite|sqlite3|sqlite-wal|sqlite-shm)$') {
        return "arquivo protegido"
    }

    return $null
}

$zipCheck = [System.IO.Compression.ZipFile]::OpenRead($OUTPUT_PATH)
try {
    $unsafeEntries = @()
    foreach ($entry in $zipCheck.Entries) {
        $motivo = Test-ZipEntryUnsafe -Name $entry.FullName
        if ($motivo) {
            $unsafeEntries += [pscustomobject]@{
                FullName = $entry.FullName
                Motivo   = $motivo
            }
        }
    }
} finally {
    $zipCheck.Dispose()
}

if ($unsafeEntries.Count -gt 0) {
    Remove-Item $OUTPUT_PATH -Force
    Write-Host "ERRO: pacote cancelado porque continha caminhos protegidos." -ForegroundColor Red
    $unsafeEntries | Select-Object -First 30 | ForEach-Object {
        Write-Host "  - $($_.FullName) [$($_.Motivo)]" -ForegroundColor Yellow
    }
    exit 1
}

if ($skipped.Count -gt 0) {
    Write-Host ""
    Write-Host "Arquivos pulados ($($skipped.Count)):" -ForegroundColor Yellow
    $skipped | ForEach-Object { Write-Host "  - $_" -ForegroundColor Gray }
    Remove-Item $OUTPUT_PATH -Force
    Write-Host "ERRO: pacote cancelado porque nem todos os arquivos puderam ser lidos." -ForegroundColor Red
    exit 1
}

$sizeMB = [Math]::Round((Get-Item $OUTPUT_PATH).Length / 1048576, 1)

Write-Host ""
Write-Host "============================================" -ForegroundColor Green
Write-Host "  Pacote criado com sucesso!" -ForegroundColor Green
Write-Host "============================================" -ForegroundColor Green
Write-Host ""
Write-Host "Arquivo: $OUTPUT_PATH  ($sizeMB MB)" -ForegroundColor Cyan
Write-Host "Commit:  $commitInfo" -ForegroundColor Cyan
Write-Host "Validacao: pacote sem dados, banco, .env, uploads ou sessoes." -ForegroundColor Green
Write-Host ""
Write-Host "Proximos passos:" -ForegroundColor Yellow
Write-Host "  1. Envie o ZIP para a pasta C:\Web\iahub\deploy do servidor"
Write-Host "  2. No servidor, abra PowerShell como Administrador e execute:"
Write-Host "     C:\Web\iahub\deploy\3-atualizar.ps1 -Zip C:\Web\iahub\deploy\$PACKAGE_NAME"
Write-Host ""
Write-Host "  Alternativa: se o ZIP estiver em C:\Web\iahub\deploy, tambem pode executar:"
Write-Host "     C:\Web\iahub\deploy\3-atualizar.ps1"
Write-Host ""
Write-Host "Consulte deploy\INSTRUCOES.md para o guia completo." -ForegroundColor Cyan
Write-Host ""
