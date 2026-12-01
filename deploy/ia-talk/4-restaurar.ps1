param(
    [Parameter(Mandatory=$true)][string]$Backup,
    [string]$Projeto = 'C:\Web\iahub'
)

$ErrorActionPreference = 'Stop'
$servico = 'IAHub-Talk'
$talk = Join-Path $Projeto 'apps\IA Talk'
$dados = Join-Path $talk 'data'
$fontes = Join-Path $Backup 'fontes.zip'
$dadosBackup = Join-Path $Backup 'dados'
$quarentena = Join-Path $Backup ('quarentena-' + (Get-Date -Format 'yyyyMMdd_HHmmss'))
$manifesto = Join-Path $Backup 'manifesto-release.json'
. (Join-Path $PSScriptRoot 'fontes-restaurar.ps1')

$principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Execute como Administrador.' }
if (!(Test-Path -LiteralPath $fontes -PathType Leaf)) { throw "Backup de fontes não encontrado: $fontes" }
if (!(Test-Path -LiteralPath $dadosBackup -PathType Container)) { throw "Backup de dados não encontrado: $dadosBackup" }

$svc = Get-Service -Name $servico -ErrorAction Stop
if ($svc.Status -ne 'Stopped') {
    Stop-Service -Name $servico -Force
    $svc.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(90))
}

New-Item -ItemType Directory -Path $quarentena -Force | Out-Null
foreach ($nome in @('ia-talk.db', 'ia-talk.db-wal', 'ia-talk.db-shm', '.chave-mestra')) {
    $atual = Join-Path $dados $nome
    if (Test-Path -LiteralPath $atual) { Move-Item -LiteralPath $atual -Destination (Join-Path $quarentena $nome) -Force }
}

try {
    if (Test-Path -LiteralPath $manifesto -PathType Leaf) {
        Restaurar-FontesIaTalk -Talk $talk -Fontes $fontes -Manifesto $manifesto -Quarentena (Join-Path $quarentena 'fontes-da-release')
    } else {
        Write-Warning 'Backup antigo sem manifesto: arquivos adicionados pela release não podem ser identificados automaticamente.'
        Expand-Archive -LiteralPath $fontes -DestinationPath $talk -Force
    }
    New-Item -ItemType Directory -Path $dados -Force | Out-Null
    foreach ($nome in @('ia-talk.db', 'ia-talk.db-wal', 'ia-talk.db-shm', '.chave-mestra')) {
        $origem = Join-Path $dadosBackup $nome
        if (Test-Path -LiteralPath $origem) { Copy-Item -LiteralPath $origem -Destination (Join-Path $dados $nome) -Force }
    }
    # Antes de religar: o banco restaurado pode ser de antes da migração 19 (anexos com vencimento de
    # 180 dias, que a versão antiga apaga do disco). Sem essa proteção, o serviço não sobe.
    & node (Join-Path $PSScriptRoot 'preservar-midias.js') --banco (Join-Path $dados 'ia-talk.db') --projeto $Projeto
    if ($LASTEXITCODE -ne 0) { throw "Não foi possível proteger os anexos do banco restaurado; o serviço $servico não foi religado." }
    Start-Service -Name $servico
    (Get-Service -Name $servico).WaitForStatus('Running', [TimeSpan]::FromSeconds(120))
    Write-Host 'IA Talk restaurado. IA Command não foi parado nem alterado.' -ForegroundColor Green
    Write-Host "Estado posterior preservado em: $quarentena" -ForegroundColor Green
} catch {
    Write-Host "A restauração falhou. O estado anterior à tentativa está em $quarentena" -ForegroundColor Red
    throw
}
