# Executa somente funcoes selecionadas. Nao carrega o fluxo de producao.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$file = (Resolve-Path "$PSScriptRoot\..\deploy\3-atualizar.ps1").Path
$tokens = $null
$errors = $null
$tree = [Management.Automation.Language.Parser]::ParseFile($file, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors.Message -join ', ') }
$names = @('Set-Etapa','Write-Resumo','Backup-IaHubSources','Test-ZipEntryUnsafe','Expand-IaHubSources',
    'Confirm-CopiaBanco','Confirm-ZipBancos','Complete-BackupBancos','Confirm-PainelIaHub',
    'Invoke-BackupTalkUtf8','Complete-SessoesIaTalk',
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
    $PROJECT_PATH = $root
    $alertas = [Collections.Generic.List[string]]::new()
    $envTexto = 'PORT=3210'
    function Invoke-RestMethod { param($Uri, $TimeoutSec, $ErrorAction) if ($Uri -eq 'http://127.0.0.1:3210/api/version') { @{v=42} } }
    function Start-Sleep {}
    Confirm-PainelIaHub
    Assert-Deploy (!$alertas.Count) 'painel na porta configurada'
    $envTexto = ''
    Confirm-PainelIaHub
    Assert-Deploy ($alertas.Count -eq 1) 'painel indisponivel impede liberacao'
    $alertas.Clear()
    $script:BackupBdsTempDir = Join-Path $BACKUP_ROOT ('_tmp-bds-20261222_123456-' + [guid]::NewGuid().ToString('N').Substring(0,8))
    $origemBd = Join-Path $root 'apps\IA Service\data'
    $copiaBd = Join-Path $script:BackupBdsTempDir 'ia-service-bd'
    foreach ($p in $origemBd,$copiaBd) {
        [void][IO.Directory]::CreateDirectory($p)
        [IO.File]::WriteAllText("$p\ia-service.db", ("SQLite format 3" + [char]0 + ('x' * 100)))
        [IO.File]::WriteAllText("$p\ia-service.db-wal", 'wal')
    }
    $inventario = @{}
    Confirm-CopiaBanco 'IA Service' 'ia-service' $true $false $inventario
    Assert-Deploy ($inventario.Count -eq 2) 'inventario do banco e WAL'
    $talk = Join-Path $script:BackupBdsTempDir 'ia-talk-bd'
    $origemTalk = Join-Path $root 'apps\IA Talk\data'
    [void][IO.Directory]::CreateDirectory("$talk\midias")
    [void][IO.Directory]::CreateDirectory($origemTalk)
    $cliTeste = Join-Path $base 'saida.js'
    $encodingInicial = [Console]::OutputEncoding
    try {
        [Console]::OutputEncoding = [Text.Encoding]::GetEncoding(850)
        [IO.File]::WriteAllText($cliTeste, 'console.log("m\u00eddias \u00b7 sess\u00f5es")')
        $linha = Invoke-BackupTalkUtf8 $cliTeste $base
        Assert-Deploy ($linha -ceq ("m" + [char]237 + "dias " + [char]183 + " sess" + [char]245 + "es")) 'saida real do Node decodificada em UTF-8'
        Assert-Deploy ([Console]::OutputEncoding.CodePage -eq 850) 'pagina de codigo restaurada'
        [IO.File]::WriteAllText($cliTeste, 'process.exit(1)')
        $falhou = $false
        try { Invoke-BackupTalkUtf8 $cliTeste $base } catch { $falhou = $true }
        Assert-Deploy ($falhou -and [Console]::OutputEncoding.CodePage -eq 850) 'falha do CLI preservada e console restaurado'
    } finally { [Console]::OutputEncoding = $encodingInicial }
    Copy-Item -LiteralPath "$copiaBd\ia-service.db" -Destination "$talk\ia-talk.db"
    [IO.File]::WriteAllText("$talk\midias\arquivo.txt",'teste')
    [IO.File]::WriteAllText("$origemTalk\.chave-mestra",'teste')
    [IO.File]::WriteAllText("$talk\.chave-mestra",'outra')
    $falhou = $false
    try { Confirm-CopiaBanco 'IA Talk' 'ia-talk' $true $true @{} } catch { $falhou = $_.Exception.Message -like '*divergente*' }
    Assert-Deploy $falhou 'chave divergente bloqueada'
    [IO.File]::WriteAllText("$talk\.chave-mestra",'teste')
    Confirm-CopiaBanco 'IA Talk' 'ia-talk' $true $true $inventario
    Assert-Deploy ($inventario.Count -eq 5) 'copia online com chave e midias'
    $sessao = "$origemTalk\sessoes\perfil A\Default"
    $backupSessao = "$talk\sessoes\perfil A\Default"
    [void][IO.Directory]::CreateDirectory($sessao)
    [IO.File]::WriteAllText("$sessao\Cookies",'abcd')
    [IO.File]::WriteAllText("$sessao\LOCK",'')
    $bloqueio = [IO.File]::Open("$sessao\LOCK",'Open','ReadWrite','None')
    try {
        $falhou = $false
        try { Complete-SessoesIaTalk $inventario } catch { $falhou = $true }
        Assert-Deploy $falhou 'arquivo ainda bloqueado interrompe antes da extracao'
    } finally { $bloqueio.Dispose() }
    Complete-SessoesIaTalk $inventario
    Assert-Deploy ((Test-Path "$backupSessao\LOCK") -and $inventario.Count -eq 7) 'sessao desbloqueada entra no inventario'
    [IO.File]::WriteAllText("$sessao\Cookies",'efgh')
    [IO.File]::SetLastWriteTimeUtc("$backupSessao\LOCK",[datetime]'2020-01-01')
    Complete-SessoesIaTalk $inventario
    Assert-Deploy ([IO.File]::ReadAllText("$backupSessao\Cookies") -eq 'efgh' -and
        [IO.File]::GetLastWriteTimeUtc("$backupSessao\LOCK").Year -eq 2020) 'atualiza mesmo tamanho sem recopia dos arquivos iguais'
    [IO.File]::WriteAllText("$copiaBd\ia-service.db-wal", 'xxx')
    $falhou = $false
    try { Confirm-CopiaBanco 'IA Service' 'ia-service' $true $false @{} } catch { $falhou = $_.Exception.Message -like '*divergente*' }
    Assert-Deploy $falhou 'copia divergente bloqueada antes da extracao'
    $falhou = $false
    try { Complete-BackupBancos "$base\ruim.zip" $inventario } catch { $falhou = $_.Exception.Message -like '*divergente*' }
    Assert-Deploy ($falhou -and (Test-Path "$copiaBd\ia-service.db") -and !(Test-Path "$base\ruim.zip")) 'ZIP divergente sem publicacao ou limpeza'
    [IO.File]::WriteAllText("$copiaBd\ia-service.db-wal", 'wal')
    Complete-BackupBancos "$base\ok.zip" $inventario
    Confirm-ZipBancos "$base\ok.zip" $inventario
    Assert-Deploy (!(Test-Path $script:BackupBdsTempDir) -and (Test-Path "$origemBd\ia-service.db")) 'limpeza exclusiva das copias apos validacao'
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
