param(
    [Parameter(Mandatory=$true)][string]$Zip,
    [string]$Projeto = 'C:\Web\iahub',
    [string]$Backups = 'C:\Web\backups'
)

$ErrorActionPreference = 'Stop'
$servico = 'IAHub-Talk'
$urlSaude = 'http://127.0.0.1:3050/app/ia-talk/api/saude'
$talk = Join-Path $Projeto 'apps\IA Talk'
$dados = Join-Path $talk 'data'
$temporario = Join-Path $env:TEMP ('ia-talk-update-' + [guid]::NewGuid().ToString('N'))
$carimbo = Get-Date -Format 'yyyyMMdd_HHmmss'
$backup = Join-Path $Backups "ia-talk-release-$carimbo"
$backupFontes = Join-Path $backup 'fontes.zip'
$backupDados = Join-Path $backup 'dados'
$backupManifesto = Join-Path $backup 'manifesto-release.json'
. (Join-Path $PSScriptRoot 'fontes-restaurar.ps1')
$estavaRodando = $false
$backupCompleto = $false

function Exigir-Administrador {
    $p = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
    if (!$p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Execute como Administrador.' }
}

function Parar-Talk {
    $svc = Get-Service -Name $servico -ErrorAction Stop
    $script:estavaRodando = $script:estavaRodando -or $svc.Status -ne 'Stopped'
    if ($svc.Status -ne 'Stopped') {
        Stop-Service -Name $servico -Force
        $svc.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(90))
    }
}

function Iniciar-Talk {
    Start-Service -Name $servico
    (Get-Service -Name $servico).WaitForStatus('Running', [TimeSpan]::FromSeconds(120))
}

function Criar-BackupFontes {
    $arquivo = [IO.Compression.ZipFile]::Open($backupFontes, 'Create')
    try {
        foreach ($fonte in Get-ChildItem -LiteralPath $talk -Recurse -File -Force) {
            if ($fonte.FullName.StartsWith($dados + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { continue }
            $relativo = $fonte.FullName.Substring($talk.Length + 1)
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($arquivo, $fonte.FullName, $relativo, [IO.Compression.CompressionLevel]::Optimal) | Out-Null
        }
    } finally { $arquivo.Dispose() }
}

# Banco restaurado de antes da migração 19 + versão antiga = exclusão automática de anexos com mais
# de 180 dias. preservar-midias.js tira o vencimento e cria os gatilhos; se falhar, não religa.
function Preservar-Midias {
    & node (Join-Path $PSScriptRoot 'preservar-midias.js') --banco (Join-Path $dados 'ia-talk.db') --projeto $Projeto
    if ($LASTEXITCODE -ne 0) { throw 'Não foi possível proteger os anexos do banco restaurado.' }
}

function Restaurar {
    Write-Host 'Falha detectada; restaurando fontes e banco anteriores...' -ForegroundColor Yellow
    try { Parar-Talk } catch {}
    if ((Test-Path -LiteralPath $backupFontes) -and (Test-Path -LiteralPath $backupManifesto)) {
        Restaurar-FontesIaTalk -Talk $talk -Fontes $backupFontes -Manifesto $backupManifesto -Quarentena (Join-Path $backup 'fontes-da-release')
    }
    New-Item -ItemType Directory -Path $dados -Force | Out-Null
    foreach ($nome in @('ia-talk.db', 'ia-talk.db-wal', 'ia-talk.db-shm', '.chave-mestra')) {
        Remove-Item -LiteralPath (Join-Path $dados $nome) -Force -ErrorAction SilentlyContinue
        $origem = Join-Path $backupDados $nome
        if (Test-Path -LiteralPath $origem) { Copy-Item -LiteralPath $origem -Destination (Join-Path $dados $nome) -Force }
    }
    try { Preservar-Midias }
    catch {
        Write-Host "ERRO: $($_.Exception.Message) O serviço $servico NÃO foi religado para não apagar anexos. Rode preservar-midias.js e depois Start-Service $servico." -ForegroundColor Red
        return
    }
    if ($script:estavaRodando) { Iniciar-Talk }
}

Exigir-Administrador
if (!(Test-Path -LiteralPath $Zip -PathType Leaf)) { throw "Pacote não encontrado: $Zip" }
if (!(Test-Path -LiteralPath $talk -PathType Container)) { throw "IA Talk não encontrado: $talk" }
$estadoInicial = Get-Service -Name $servico -ErrorAction Stop
if ($estadoInicial.Status -ne 'Running') { throw "O serviço $servico precisa estar Running antes da atualização; estado atual: $($estadoInicial.Status)." }
Add-Type -AssemblyName System.IO.Compression.FileSystem

New-Item -ItemType Directory -Path $temporario -Force | Out-Null
try {
    Expand-Archive -LiteralPath $Zip -DestinationPath $temporario -Force
    $raizPacote = Join-Path $temporario 'ia-talk'
    $manifestoPath = Join-Path $raizPacote '_manifesto.json'
    if (!(Test-Path -LiteralPath $manifestoPath)) { throw 'Manifesto ausente no pacote.' }
    $manifesto = Get-Content -LiteralPath $manifestoPath -Raw | ConvertFrom-Json
    if ($manifesto.produto -ne 'IA Talk' -or [string]::IsNullOrWhiteSpace($manifesto.versao)) { throw 'Manifesto inválido.' }

    $entradas = [IO.Compression.ZipFile]::OpenRead($Zip)
    try {
        foreach ($entrada in $entradas.Entries) {
            $nome = $entrada.FullName.Replace('\', '/')
            if ($nome -notmatch '^ia-talk/[A-Za-z0-9_. /-]+$' -or $nome -match '(^|/)\.\.(/|$)') { throw "Entrada inválida: $nome" }
            if ($nome -match '^ia-talk/(data|tests|tmp|logs|sessions|uploads|backups|node_modules)(/|$)|\.(db|sqlite|sqlite3|log|err)$') { throw "Entrada protegida: $nome" }
        }
    } finally { $entradas.Dispose() }

    foreach ($item in $manifesto.arquivos) {
        $relativo = ([string]$item.caminho).Replace('\', '/')
        if ($relativo -notmatch '^[A-Za-z0-9_. /-]+$' -or $relativo -match '(^|/)\.\.(/|$)' -or [IO.Path]::IsPathRooted($relativo)) {
            throw "Caminho inválido no manifesto: $relativo"
        }
        $arquivo = Join-Path $raizPacote ([string]$item.caminho)
        if (!(Test-Path -LiteralPath $arquivo -PathType Leaf)) { throw "Arquivo ausente: $($item.caminho)" }
        $hash = (Get-FileHash -LiteralPath $arquivo -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($hash -ne $item.sha256) { throw "Hash inválido: $($item.caminho)" }
    }

    New-Item -ItemType Directory -Path $backupDados -Force | Out-Null
    Parar-Talk
    foreach ($nome in @('ia-talk.db', 'ia-talk.db-wal', 'ia-talk.db-shm', '.chave-mestra')) {
        $origem = Join-Path $dados $nome
        if (Test-Path -LiteralPath $origem) { Copy-Item -LiteralPath $origem -Destination (Join-Path $backupDados $nome) -Force }
    }
    Criar-BackupFontes
    Copy-Item -LiteralPath $manifestoPath -Destination $backupManifesto
    if (!(Test-Path -LiteralPath (Join-Path $backupDados 'ia-talk.db') -PathType Leaf) -or !(Test-Path -LiteralPath (Join-Path $backupDados '.chave-mestra') -PathType Leaf)) {
        throw 'Backup incompleto: banco ou chave mestra ausente.'
    }
    $backupCompleto = $true

    foreach ($item in $manifesto.arquivos) {
        $origem = Join-Path $raizPacote ([string]$item.caminho)
        $destino = Join-Path $talk ([string]$item.caminho)
        New-Item -ItemType Directory -Path (Split-Path -Parent $destino) -Force | Out-Null
        Copy-Item -LiteralPath $origem -Destination $destino -Force
    }

    Iniciar-Talk
    $ok = $false
    for ($i = 0; $i -lt 30; $i++) {
        try {
            $saude = Invoke-RestMethod -Uri $urlSaude -TimeoutSec 5
            if ($saude.versao -eq $manifesto.versao -and $saude.banco -eq 'ok') { $ok = $true; break }
        } catch {}
        Start-Sleep -Seconds 2
    }
    if (!$ok) { throw "IA Talk não respondeu com versão $($manifesto.versao) e banco ok." }
    Write-Host "IA Talk atualizado para $($manifesto.versao). IA Command não foi parado nem alterado." -ForegroundColor Green
    Write-Host "Backup: $backup" -ForegroundColor Green
} catch {
    $falha = $_
    if ($backupCompleto) { Restaurar }
    elseif ($estavaRodando) { Iniciar-Talk }
    throw $falha
} finally {
    Remove-Item -LiteralPath $temporario -Recurse -Force -ErrorAction SilentlyContinue
}
