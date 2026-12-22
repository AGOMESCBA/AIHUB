# Executa somente funcoes selecionadas. Nao carrega o fluxo de producao.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$file = (Resolve-Path "$PSScriptRoot\..\deploy\3-atualizar.ps1").Path
$tokens = $null
$errors = $null
$tree = [Management.Automation.Language.Parser]::ParseFile($file, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors.Message -join ', ') }
$names = @('Set-Etapa','Write-Resumo','Backup-IaHubSources','Test-ZipEntryUnsafe','Expand-IaHubSources',
    'Confirm-LockPacote','Get-Assinatura','Get-NodeHash','Test-DependencyHash','Test-NodeInstalado','Update-IaHubNode')
foreach ($fn in $tree.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -in $names}, $true)) {
    . ([scriptblock]::Create($fn.Extent.Text))
}
function Assert-Deploy($ok, $message) {
    if (!$ok) { throw $message }
    Write-Host "OK $message"
}
$tempRoot = [IO.Path]::GetTempPath()
$base = Join-Path $tempRoot ('iahub-teste-' + [guid]::NewGuid())
$root = Join-Path $base 'iahub'
$BACKUP_ROOT = Join-Path $base 'backups'
$total = [Diagnostics.Stopwatch]::StartNew()
$tempos = [Collections.Generic.List[string]]::new()
$inicioEtapa = 0
$etapa = 'Teste'
try {
    foreach ($name in 'deploy','apps\X\data','apps\X\.venv','ms-playwright','node_modules','tmp','.git') {
        [void][IO.Directory]::CreateDirectory("$root\$name")
        [IO.File]::WriteAllText("$root\$name\teste.js",'original')
    }
    [IO.File]::WriteAllText("$root\deploy\iahub-deploy-001.zip",'pacote')
    [IO.File]::WriteAllText("$root\deploy\outro.zip",'preservar')
    Backup-IaHubSources $root "$base\backup.zip"
    $zip = [IO.Compression.ZipFile]::OpenRead("$base\backup.zip")
    try {
        Assert-Deploy ($zip.Entries.Count -eq 2 -and $zip.Entries.FullName -contains 'deploy\outro.zip') 'poda e exclusao seletiva de ZIPs'
    } finally { $zip.Dispose() }
    foreach ($name in 'iahub/../x','iahub/./data/y','iahub\apps\X\data\b','iahub/.env','iahub/a.db-wal','iahub/a:stream') {
        Assert-Deploy (Test-ZipEntryUnsafe $name) "recusa de $name"
    }
    $zip = [IO.Compression.ZipFile]::Open("$base\teste.zip",'Create')
    try {
        foreach ($name in 'package.json','package-lock.json') {
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "$PSScriptRoot\..\$name", "iahub\$name")
        }
        [void]$zip.CreateEntry('iahub/deploy/teste.js')
    } finally { $zip.Dispose() }
    $zip = [IO.Compression.ZipFile]::OpenRead("$base\teste.zip")
    try { Confirm-LockPacote $zip } finally { $zip.Dispose() }
    Expand-IaHubSources "$base\teste.zip" $root
    Assert-Deploy ((Get-Item "$root\deploy\teste.js").Length -eq 0) 'simulacao offline e extracao'
    $nodeId = '24x64'
    $npmId = '11'
    $files = @{'package.json'='a';'package-lock.json'='b';'patches/a.patch'='c'}
    $nodeHash = Get-NodeHash $files
    foreach ($key in @($files.Keys)) {
        $changed = $files.Clone()
        $changed[$key] = 'alterado'
        Assert-Deploy ((Get-NodeHash $changed) -ne $nodeHash) "invalida cache de $key"
    }
    $nodeId = '25x64'
    Assert-Deploy ((Get-NodeHash $files) -ne $nodeHash) 'invalida cache de runtime'
    $script:ci = 0
    $script:broken = $false
    $script:fail = $false
    function npm.cmd {
        if ($args[0] -eq 'ci') { $script:ci++; $script:broken = $script:fail }
        $global:LASTEXITCODE = [int]$script:broken
    }
    $script:browserBroken = $false
    $script:browserRepairs = 0
    function node {
        if ($args -contains 'install') {
            $script:browserRepairs++
            $script:browserBroken = $false
        }
        $global:LASTEXITCODE = [int]($script:browserBroken -and $args -contains 'chromium')
    }
    $ForcarDependencias = $false
    Update-IaHubNode $root
    Update-IaHubNode $root
    Assert-Deploy ($ci -eq 1) 'cache validado sem reinstalacao'
    $script:browserBroken = $true
    Update-IaHubNode $root
    Assert-Deploy ($ci -eq 1 -and $browserRepairs -eq 1) 'reparo isolado do Chromium'
    $script:broken = $true
    Update-IaHubNode $root
    Assert-Deploy ($ci -eq 2) 'reparo apos falha da arvore'
    $ForcarDependencias = $true
    $script:fail = $true
    $failed = $false
    try { Update-IaHubNode $root } catch { $failed = $_.Exception.Message -like '*npm ci*' }
    Assert-Deploy ($failed -and $ci -eq 3 -and !(Test-Path "$root\node_modules\.iahub-deps.sha256")) 'falha forcada sem marcador'
    $janela = [Diagnostics.Stopwatch]::StartNew()
    Write-Resumo 'FALHA SIMULADA'
    $txt = Get-Content -Raw (Join-Path $BACKUP_ROOT 'iahub-tempos-*.txt')
    Assert-Deploy ($txt -match 'FALHA SIMULADA' -and $txt -match 'Tempo total' -and $txt -match 'ordem de parada') 'relatorio mesmo com falha'
} finally {
    $resolved = [IO.Path]::GetFullPath($base)
    if ($resolved.StartsWith($tempRoot + 'iahub-teste-') -and [IO.Directory]::Exists($resolved)) {
        [IO.Directory]::Delete($resolved, $true)
    }
}
