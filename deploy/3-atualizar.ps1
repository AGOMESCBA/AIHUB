# ============================================================
# IAHub - Atualizar Fontes no Servidor
# Execute como Administrador apos copiar o novo ZIP para o servidor
# Uso: .\3-atualizar.ps1 -Zip "C:\caminho\iahub-deploy-YYYYMMDD_HHMM.zip"
# Modo seguro: nao apaga banco, .env, uploads, sessoes ou diretorios de dados.
# ============================================================

param(
    [Parameter(Mandatory=$false)]
    [string]$Zip,
    [switch]$ForcarDependencias
)

$ErrorActionPreference = "Stop"
$total = [Diagnostics.Stopwatch]::StartNew()
$tempos = [Collections.Generic.List[string]]::new()
$etapa = 'Validacao do pacote'
$inicioEtapa = 0
$janela = $null
$relatorioEmitido = $false
$alertas = [Collections.Generic.List[string]]::new()

function Set-Etapa([string]$Nome) {
    $agora = $total.Elapsed.TotalSeconds
    $tempos.Add(('{0,-36} {1,9:N2} s' -f $script:etapa, ($agora - $script:inicioEtapa)))
    $script:inicioEtapa = $agora
    $script:etapa = $Nome
}

function Write-Resumo([string]$Resultado) {
    if ($script:relatorioEmitido) { return }
    $script:relatorioEmitido = $true
    $total.Stop()
    Set-Etapa 'Fim'
    $linhas = @("IAHub - $Resultado - $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')",
        "Forcar dependencias: $([bool]$ForcarDependencias)")
    $linhas += $tempos.ToArray()
    if ($alertas) { $linhas += $alertas.ToArray() }
    $linhas += 'Tempo total: {0:N2} s' -f $total.Elapsed.TotalSeconds
    if ($janela) {
        $janela.Stop()
        $linhas += 'Da ordem de parada ate saude final ou falha: {0:N2} s' -f $janela.Elapsed.TotalSeconds
    }
    Write-Host ($linhas -join [Environment]::NewLine)
    try {
        [void][IO.Directory]::CreateDirectory($BACKUP_ROOT)
        $destino = Join-Path $BACKUP_ROOT ("iahub-tempos-{0}-{1}.txt" -f (Get-Date -Format 'yyyyMMdd_HHmmss'), $PID)
        [IO.File]::WriteAllLines($destino, [string[]]$linhas)
        Write-Host "Relatorio: $destino"
    } catch { Write-Warning "Nao foi possivel salvar o relatorio de tempos." }
}

$SCRIPT_DIR   = Split-Path -Parent $MyInvocation.MyCommand.Path
$PROJECT_PATH = "C:\Web\iahub"
$SERVICE_NAME = "iahub"
# Servico de jobs (6-instalar-servico-jobs.ps1): para e sobe junto, se instalado.
$JOBS_SERVICE_NAME = "IAHub-Jobs"
# IA Talk (servico proprio, porta 3050): backup antes, para e sobe junto, confere a versao no fim.
$TALK_SERVICE_NAME = "IAHub-Talk"
$TALK_SAUDE_URL    = "http://127.0.0.1:3050/app/ia-talk/api/saude"
# IA Licita (servico proprio, porta 3060, 9-instalar-servico-licita.ps1): para, copia o banco, sobe junto e confere no fim.
$LICITA_SERVICE_NAME = "IAHub-Licita"
$LICITA_SAUDE_URL    = "http://127.0.0.1:3060/app/ia-licita/api/saude"
$BACKUP_ROOT  = "C:\Web\backups"
$STOPPED_SERVICES = @()
$SERVICE_STOP_TIMEOUT_SECONDS = 90
$SERVICE_START_TIMEOUT_SECONDS = 120

# Verificar Administrador
if (-NOT ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]"Administrator")) {
    Write-Host "ERRO: Execute este script como Administrador!" -ForegroundColor Red
    exit 1
}

# Se o ZIP nao for informado, usa o pacote mais recente na pasta deploy.
if ([string]::IsNullOrWhiteSpace($Zip)) {
    $latestZip = Get-ChildItem -Path $SCRIPT_DIR -Filter "iahub-deploy-*.zip" -File -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1

    if (!$latestZip) {
        Write-Host "ERRO: Informe -Zip ou copie um iahub-deploy-*.zip para $SCRIPT_DIR" -ForegroundColor Red
        exit 1
    }

    $Zip = $latestZip.FullName
}

if (![System.IO.Path]::IsPathRooted($Zip)) {
    $Zip = Join-Path $SCRIPT_DIR $Zip
}

# Verificar se o ZIP existe
if (!(Test-Path $Zip)) {
    Write-Host "ERRO: Arquivo ZIP nao encontrado: $Zip" -ForegroundColor Red
    exit 1
}

Add-Type -AssemblyName System.IO.Compression.FileSystem

function Test-ZipEntryUnsafe {
    param(
        [Parameter(Mandatory=$true)]
        [string]$Name
    )

    $entryName = $Name.Replace('\', '/')

    if ([string]::IsNullOrWhiteSpace($entryName)) {
        return "entrada vazia"
    }

    if ($entryName -notmatch '^iahub(/|$)') {
        return "fora da pasta iahub"
    }

    # Bloqueia tambem segmentos . e .., aliases curtos do Windows e fluxos NTFS.
    if ($entryName -match '[:\x00-\x1f]|//|[. ](/|$)|~[0-9]+(\.|/|$)|^iahub$|(^|/)(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|/|$)') {
        return "caminho invalido"
    }

    if ($entryName -match '/(data|uploads|sessions|\.wwebjs_auth|\.wwebjs_cache|logs|backups|node_modules|ms-playwright|\.venv|\.git|tmp)(/|$)') {
        return "diretorio protegido"
    }

    if ($entryName -match '/(\.env|data\.json)(/|$)|\.(db|sqlite|sqlite3)(-wal|-shm)?$') {
        return "arquivo protegido"
    }

    return $null
}

function Backup-IaHubSources {
    param([string]$Root, [string]$Destination)
    $backupExcludes = @("node_modules", "logs", "data", "uploads", "sessions", ".wwebjs_auth", ".wwebjs_cache", "backups", "ms-playwright", ".venv", ".git", "tmp")
    $pending = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
    $pending.Push([IO.DirectoryInfo]::new($Root))
    $archive = [IO.Compression.ZipFile]::Open($Destination, 'Create')
    try {
        while ($pending.Count) {
            foreach ($item in $pending.Pop().EnumerateFileSystemInfos()) {
                if ($item.Name -in $backupExcludes) { continue }
                if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                    throw "Link inesperado no backup dos fontes: $($item.FullName)"
                }
                if ($item -is [IO.DirectoryInfo]) {
                    $pending.Push($item)
                    continue
                }
                if ($item.Name -match '^(\.env|data\.json)$|\.(log|err)$|\.(db|sqlite|sqlite3)(-wal|-shm)?$') { continue }
                $relative = $item.FullName.Substring($Root.Length + 1)
                if ($relative -match '^deploy\\iahub-deploy-[^\\]*\.zip$') { continue }
                $source = $item.Open('Open', 'Read', 'ReadWrite')
                try {
                    $stream = $archive.CreateEntry($relative, [IO.Compression.CompressionLevel]::Fastest).Open()
                    try { $source.CopyTo($stream) } finally { $stream.Dispose() }
                } finally { $source.Dispose() }
            }
        }
    } finally { $archive.Dispose() }
}

function Expand-IaHubSources {
    param([string]$Package, [string]$Root)
    $prefix = [IO.Path]::GetFullPath($Root) + '\'
    $directories = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $archive = [IO.Compression.ZipFile]::OpenRead($Package)
    try {
        foreach ($entry in $archive.Entries) {
            # Revalidar no mesmo arquivo aberto para leitura, mesmo se o ZIP foi trocado.
            $name = $entry.FullName.Replace('/', '\')
            $reason = Test-ZipEntryUnsafe $name
            if ($reason) { throw "Entrada recusada: $name ($reason)" }
            $parts = $name.Split('\')
            $target = [IO.Path]::GetFullPath([IO.Path]::Combine($Root, $name.Substring('iahub\'.Length)))
            if ($name -eq 'iahub\') { $target = $prefix }
            if (!$target.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
                throw "Destino fora do IAHub: $name"
            }
            # Conferir cada ancestral uma vez, antes de criar subpastas ou gravar arquivos.
            $dir = $Root
            for ($i = 0; $i -lt $parts.Length - 1; $i++) {
                if ($i) { $dir = [IO.Path]::Combine($dir, $parts[$i]) }
                if ($directories.Add($dir)) {
                    $info = [IO.Directory]::CreateDirectory($dir)
                    if ($info.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Link no destino: $dir" }
                }
            }
            if ($name.EndsWith('\')) { continue }
            $file = [IO.FileInfo]::new($target)
            if ($file.Exists -and ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                throw "Link no destino: $target"
            }
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true)
        }
    } finally { $archive.Dispose() }
}

function Test-DependencyHash {
    param([string]$Marker, [string]$Hash)
    return [IO.File]::Exists($Marker) -and [IO.File]::ReadAllText($Marker).Trim() -eq $Hash
}

function Get-Assinatura([string[]]$Partes) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes(($Partes -join "|"))
        return [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '')
    } finally { $sha.Dispose() }
}

function Get-PythonId([string]$Exe) {
    $id = & $Exe -I -B -c 'import sys,platform;print(platform.python_version(),sys.maxsize)'
    if ($LASTEXITCODE -ne 0 -or !$id) { throw 'Interpretador Python indisponivel.' }
    return $id
}

function Confirm-LockPacote($Archive) {
    # Somente os dois manifestos, sem scripts, rede ou acesso ao node_modules ativo.
    $temp = Join-Path ([IO.Path]::GetTempPath()) ('iahub-lock-' + [Guid]::NewGuid())
    [void][IO.Directory]::CreateDirectory($temp)
    try {
        foreach ($entry in $Archive.Entries) {
            $name = $entry.FullName.Replace('\','/')
            if ($name -in 'iahub/package.json','iahub/package-lock.json') {
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $temp $name.Substring(6)))
            }
        }
        foreach ($name in 'package.json','package-lock.json') {
            if (![IO.File]::Exists((Join-Path $temp $name))) { throw "Manifesto ausente: $name" }
        }
        Push-Location -LiteralPath $temp
        try {
            npm.cmd ci --dry-run --ignore-scripts --omit=dev --offline --engine-strict --no-audit --no-fund | Out-Null
            if ($LASTEXITCODE) { throw 'Lock, manifestos ou versao do Node incompativeis. Servicos preservados.' }
        } finally { Pop-Location }
    } finally {
        foreach ($name in 'package.json','package-lock.json') { [IO.File]::Delete((Join-Path $temp $name)) }
        [IO.Directory]::Delete($temp)
    }
}

function Confirm-PreRequisitos {
    $script:nodeId = node -p 'process.version+process.arch'
    if ($LASTEXITCODE -or !$nodeId) { throw 'Node indisponivel.' }
    $script:npmId = npm.cmd --version
    if ($LASTEXITCODE -or !$npmId) { throw 'npm indisponivel.' }
    Get-Command nssm -ErrorAction Stop | Out-Null
    if (![IO.File]::Exists($chromeExe)) { throw "Chrome ausente em $chromeExe (necessario para o IAHub)." }
    $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($PROJECT_PATH))
    if ($drive.AvailableFreeSpace -lt $expandedSize) { throw 'Espaco insuficiente para o tamanho descompactado do pacote.' }
    Write-Host ("      Node $nodeId, npm $npmId, livre: {0:N1} GB (sem estimar backups)" -f ($drive.AvailableFreeSpace / 1GB))
    foreach ($key in @('package.json','package-lock.json','deploy/verificar-dependencias.js','deploy/verificar-requisitos.py',$reqKey)) {
        if (!$pacote.ContainsKey($key)) { throw "Pacote incompleto: $key" }
    }
    $script:nodeHash = Get-NodeHash $pacote
    $marker = Join-Path $PROJECT_PATH 'node_modules\.iahub-deps.sha256'
    if ($ForcarDependencias -or !(Test-DependencyHash $marker $nodeHash)) {
        Write-Host '      Node: instalacao prevista.'
    } else { Write-Host '      Node: reutilizacao sujeita a verificacao.' }
    $exe = Join-Path $masterCryptoPythonPath '.venv\Scripts\python.exe'
    if ([IO.File]::Exists($exe)) {
        $id = Get-PythonId $exe
        $marker = Join-Path $masterCryptoPythonPath '.venv\.iahub-req.sha256'
        $prevista = $ForcarDependencias -or !(Test-DependencyHash $marker (Get-Assinatura @($pacote[$reqKey], $id)))
        Write-Host "      Python $id, instalacao prevista: $prevista"
    } elseif (Get-Command py -ErrorAction SilentlyContinue) {
        & py -3 --version
        if ($LASTEXITCODE) { throw 'Python 3 indisponivel.' }
    } else { Get-PythonId 'python' | Out-Host }
}

function Get-NodeHash($Arquivos) {
    $partes = @($nodeId, $npmId)
    foreach ($nome in ($Arquivos.Keys | Sort-Object)) {
        if ($nome -match '^(package(-lock)?\.json|patches/[^/]+\.patch)$') {
            $partes += "$nome=$($Arquivos[$nome])"
        }
    }
    return Get-Assinatura $partes
}

function Test-NodeInstalado {
    npm.cmd ls --omit=dev --all --offline --loglevel=error | Out-Null
    if ($LASTEXITCODE) { return $false }
    & node $verificador node | Out-Host
    return ($LASTEXITCODE -eq 0)
}

function Update-IaHubNode {
    param([string]$Root)
    $marker = Join-Path $Root 'node_modules\.iahub-deps.sha256'
    $instalar = $ForcarDependencias -or !(Test-DependencyHash $marker $nodeHash)
    if (!$instalar) { $instalar = !(Test-NodeInstalado) }
    if ($instalar) {
        $tempos.Add('Node: reinstalacao')
        Set-Etapa 'Instalacao e validacao Node'
        if ([IO.File]::Exists($marker)) { [IO.File]::Delete($marker) }
        # Instalar pelo lock validado, inclusive postinstall e binarios nativos.
        npm.cmd ci --omit=dev --prefer-offline --no-fund
        if ($LASTEXITCODE) { throw "Falha no npm ci (codigo $LASTEXITCODE)." }
        if (!(Test-NodeInstalado)) { throw 'Dependencias Node invalidas mesmo apos reinstalacao.' }
    } else { $tempos.Add('Node: reutilizado') }

    Set-Etapa 'Chrome e Puppeteer'
    & node $verificador chrome $chromeExe
    if ($LASTEXITCODE) { throw 'Chrome nao abriu pelo Puppeteer. Confira a instalacao do Chrome.' }
    Set-Etapa 'Chromium e Playwright'
    $reparar = [bool]$ForcarDependencias
    if (!$reparar) {
        & node $verificador chromium
        $reparar = $LASTEXITCODE -ne 0
    }
    if ($reparar) {
        Set-Etapa 'Instalacao e teste Chromium'
        & node (Join-Path $Root 'node_modules\playwright\cli.js') install chromium --force
        if ($LASTEXITCODE) { throw 'Falha ao instalar Chromium.' }
        & node $verificador chromium
        if ($LASTEXITCODE) { throw 'Chromium nao abriu apos instalacao.' }
    } else { $tempos.Add('Chromium: reutilizado') }
    if (![IO.File]::Exists($marker)) { [IO.File]::WriteAllText($marker, $nodeHash) }
}

function Test-PythonInstalado([string]$Exe, [string]$Requirements) {
    & $Exe -I -B -m pip check | Out-Host
    if ($LASTEXITCODE) { return $false }
    & $Exe -I -B (Join-Path $PROJECT_PATH 'deploy\verificar-requisitos.py') $Requirements | Out-Host
    return ($LASTEXITCODE -eq 0)
}

function Update-MasterCryptoPython {
    param([string]$Root, [string]$Requirements)
    $venv = Join-Path $Root '.venv'
    $venvPython = Join-Path $venv 'Scripts\python.exe'
    $marker = Join-Path $venv '.iahub-req.sha256'
    $novo = ![IO.File]::Exists($venvPython)
    if ($novo) {
        if ([IO.File]::Exists($marker)) { [IO.File]::Delete($marker) }
        if (Get-Command py -ErrorAction SilentlyContinue) {
            & py -3 -m venv $venv
        } else { & python -m venv $venv }
        if ($LASTEXITCODE) { throw 'Falha ao criar .venv.' }
        & $venvPython -m pip install --upgrade pip
        if ($LASTEXITCODE) { throw 'Falha ao atualizar pip.' }
    }
    $hash = Get-Assinatura @((Get-FileHash -LiteralPath $Requirements -Algorithm SHA256).Hash, (Get-PythonId $venvPython))
    $reparar = $false
    if (!$novo -and !$ForcarDependencias -and (Test-DependencyHash $marker $hash)) {
        if (Test-PythonInstalado $venvPython $Requirements) {
            $tempos.Add('Python: reutilizado')
            return
        }
        $reparar = $true
    }
    if ([IO.File]::Exists($marker)) { [IO.File]::Delete($marker) }
    Set-Etapa 'Instalacao e validacao Python'
    $opcoes = @()
    if (!$novo -and ($reparar -or $ForcarDependencias)) { $opcoes += '--force-reinstall' }
    & $venvPython -m pip install @opcoes -r $Requirements
    if ($LASTEXITCODE) { throw 'Falha ao instalar requirements.txt.' }
    if (!(Test-PythonInstalado $venvPython $Requirements)) {
        if ($novo -or $opcoes.Count) { throw 'Falha na validacao Python depois da instalacao.' }
        # O pip pode considerar um pacote danificado ja satisfeito pelos metadados.
        Set-Etapa 'Reparo Python'
        & $venvPython -m pip install --force-reinstall -r $Requirements
        if ($LASTEXITCODE -or !(Test-PythonInstalado $venvPython $Requirements)) {
            throw 'Falha na validacao Python depois do reparo.'
        }
    }
    [IO.File]::WriteAllText($marker, $hash)
}

function Stop-ServiceIfRunning {
    param(
        [Parameter(Mandatory=$true)]
        [System.ServiceProcess.ServiceController]$Service
    )

    if ($Service.Status -ne "Running" -and $Service.Status -ne "StartPending" -and $Service.Status -ne "StopPending") {
        return
    }

    $serviceName = $Service.Name
    Write-Host "      Parando $serviceName ($($Service.DisplayName))..." -ForegroundColor Gray

    if ($Service.Status -eq "StopPending") {
        if (Wait-ServiceState -Name $serviceName -DesiredStatus "Stopped" -TimeoutSeconds $SERVICE_STOP_TIMEOUT_SECONDS) {
            $script:STOPPED_SERVICES += $serviceName
            return
        }
    } else {
        Invoke-Nssm -Arguments @("stop", $serviceName)
    }

    if (!(Wait-ServiceState -Name $serviceName -DesiredStatus "Stopped" -TimeoutSeconds $SERVICE_STOP_TIMEOUT_SECONDS)) {
        try {
            Stop-Service -Name $serviceName -Force -ErrorAction Stop
        } catch {}

        if (!(Wait-ServiceState -Name $serviceName -DesiredStatus "Stopped" -TimeoutSeconds 30)) {
            $current = Get-ServiceStatusText -Name $serviceName
            throw "Servico $serviceName nao parou dentro do tempo esperado. Status atual: $current"
        }
    }

    $script:STOPPED_SERVICES += $serviceName
}

function Invoke-Nssm {
    param(
        [Parameter(Mandatory=$true)]
        [string[]]$Arguments
    )

    $previousErrorActionPreference = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $output = @()
    $exitCode = 0
    $nativeError = $null
    try {
        $output = & nssm @Arguments 2>&1
        $exitCode = $LASTEXITCODE
    } catch {
        # O NSSM pode escrever SERVICE_START_PENDING no stderr durante start.
        # Com ErrorActionPreference=Stop, o PowerShell transforma isso em erro
        # nativo antes de chegarmos ao Wait-ServiceState abaixo.
        $nativeError = $_
        $output = @($_.Exception.Message)
        $exitCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousErrorActionPreference
    }

    if ($output) {
        $output | ForEach-Object { Write-Host $_ }
    }

    $texto = ($output | Out-String)
    $startPendente = $Arguments.Count -gt 0 `
        -and $Arguments[0] -eq "start" `
        -and $texto -match "SERVICE_START_PENDING"

    if ($nativeError -and !$startPendente) {
        throw $nativeError
    }

    if ($exitCode -and !$startPendente) {
        throw "Falha ao executar nssm $($Arguments -join ' '). Codigo: $exitCode"
    }
}

function Get-ServiceStatusText {
    param(
        [Parameter(Mandatory=$true)]
        [string]$Name
    )

    $svc = Get-Service -Name $Name -ErrorAction SilentlyContinue
    if (!$svc) { return "Nao encontrado" }
    return [string]$svc.Status
}

function Wait-ServiceState {
    param(
        [Parameter(Mandatory=$true)]
        [string]$Name,

        [Parameter(Mandatory=$true)]
        [string]$DesiredStatus,

        [Parameter(Mandatory=$true)]
        [int]$TimeoutSeconds
    )

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    do {
        $svc = Get-Service -Name $Name -ErrorAction SilentlyContinue
        if (!$svc) { return $false }
        if ([string]$svc.Status -eq $DesiredStatus) { return $true }
        Start-Sleep -Seconds 1
    } while ((Get-Date) -lt $deadline)

    return $false
}

function Stop-IaHubServices {
    Write-Host "[1/7] Parando servicos IAHub/WhatsApp..." -ForegroundColor Yellow

    $services = @(Get-Service -ErrorAction SilentlyContinue | Where-Object {
        $_.Name -eq $SERVICE_NAME -or
        $_.Name -eq $JOBS_SERVICE_NAME -or
        $_.Name -eq $TALK_SERVICE_NAME -or
        $_.Name -eq $LICITA_SERVICE_NAME -or
        $_.Name -like "IACommand-*" -or
        $_.Name -like "IACommand_*" -or
        $_.Name -like "IAHub-IACommand-*" -or
        $_.DisplayName -like "IAHub - IACommand-*"
    } | Sort-Object { if ($_.Name -eq $SERVICE_NAME) { 1 } else { 0 } }, Name)

    if ($services.Count -eq 0) {
        Write-Host "      Nenhum servico IAHub encontrado." -ForegroundColor Gray
        return
    }

    foreach ($service in $services) {
        if ($service.Status -eq "Running" -or $service.Status -eq "StartPending") {
            Stop-ServiceIfRunning -Service $service
        } elseif ($service.StartType -eq "Automatic") {
            # Parado mas configurado para iniciar sozinho = ficou parado por uma
            # atualizacao anterior que falhou no meio. Sobe junto no fim, senao
            # so o servico principal voltaria (caso real do pacote 20261211_1547).
            Write-Host "      $($service.Name) ja estava parado (inicio automatico): sera iniciado no fim." -ForegroundColor Yellow
            $script:STOPPED_SERVICES += $service.Name
        } else {
            Write-Host "      $($service.Name) ja estava parado (inicio $($service.StartType)): continua parado." -ForegroundColor Gray
        }
    }
}

function Start-IaHubServices {
    Write-Host "      Iniciando servicos IAHub/WhatsApp..." -ForegroundColor Yellow

    $toStart = @($script:STOPPED_SERVICES | Select-Object -Unique)
    if ($toStart.Count -eq 0) {
        $toStart = @($SERVICE_NAME)
    }

    # Sobe o web principal primeiro para reduzir indisponibilidade do painel.
    # Workers do IACommand/WhatsApp podem demorar por inicializacao propria,
    # mas nao devem segurar o retorno da interface web.
    $toStart = @($toStart | Sort-Object {
        if ($_ -eq $SERVICE_NAME) { 0 } else { 1 }
    }, { $_ })

    foreach ($serviceName in $toStart) {
        $svc = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
        if (!$svc) { continue }

        if ($svc.Status -eq "Running") {
            Write-Host "      ${serviceName}: RODANDO" -ForegroundColor Green
            continue
        }

        if ($svc.Status -eq "StartPending") {
            Write-Host "      ${serviceName}: aguardando inicializacao ja em andamento..." -ForegroundColor Gray
        } else {
            try {
                Invoke-Nssm -Arguments @("start", $serviceName)
            } catch {
                if ($serviceName -eq $SERVICE_NAME) {
                    throw
                }

                Write-Host "      AVISO: $serviceName nao iniciou via NSSM. O deploy vai continuar." -ForegroundColor Yellow
                Write-Host "             Motivo: $($_.Exception.Message)" -ForegroundColor Yellow
                Write-Host "             Verifique logs em $PROJECT_PATH\logs\ ou rode: nssm get `"$serviceName`" AppStderr" -ForegroundColor Yellow
                continue
            }
        }

        if (Wait-ServiceState -Name $serviceName -DesiredStatus "Running" -TimeoutSeconds $SERVICE_START_TIMEOUT_SECONDS) {
            Write-Host "      ${serviceName}: RODANDO" -ForegroundColor Green
        } else {
            $current = Get-ServiceStatusText -Name $serviceName
            if ($serviceName -eq $SERVICE_NAME) {
                throw "Servico principal $serviceName nao ficou Running em $SERVICE_START_TIMEOUT_SECONDS segundos. Status atual: $current"
            }
            Write-Host "      AVISO: $serviceName nao ficou Running em $SERVICE_START_TIMEOUT_SECONDS segundos. Status atual: $current" -ForegroundColor Yellow
            Write-Host "             Verifique logs em $PROJECT_PATH\logs\" -ForegroundColor Yellow
        }
    }
}

# Backup do IA Talk (banco pela copia online do SQLite + chave mestra), com o servico ainda no ar.
# Falhou = a atualizacao para ANTES de parar qualquer servico.
function Backup-IaTalk {
    $cli   = Join-Path $PROJECT_PATH "apps\IA Talk\backend\cli\backup.js"
    $banco = Join-Path $PROJECT_PATH "apps\IA Talk\data\ia-talk.db"
    if (!(Test-Path -LiteralPath $banco)) {
        Write-Host "[0/7] IA Talk sem banco neste servidor; backup ignorado." -ForegroundColor Gray
        return
    }
    if (!(Test-Path -LiteralPath $cli)) {
        Write-Host "[0/7] AVISO: a versao instalada do IA Talk ainda nao tem o comando de backup; copiando o banco, a chave e as midias." -ForegroundColor Yellow
        $destino = Join-Path $script:BackupBdsTempDir "ia-talk-bd"
        New-Item -ItemType Directory -Force -Path $destino | Out-Null
        Copy-Item -LiteralPath $banco -Destination $destino -Force
        foreach ($extra in @("ia-talk.db-wal", "ia-talk.db-shm", ".chave-mestra")) {
            $arq = Join-Path $PROJECT_PATH "apps\IA Talk\data\$extra"
            if (Test-Path -LiteralPath $arq) { Copy-Item -LiteralPath $arq -Destination $destino -Force }
        }
        $midias = Join-Path $PROJECT_PATH "apps\IA Talk\data\midias"
        if (Test-Path -LiteralPath $midias) { Copy-Item -LiteralPath $midias -Destination $destino -Recurse -ErrorAction Stop }
        if (!(Test-Path -LiteralPath (Join-Path $destino '.chave-mestra'))) { throw 'Backup do IA Talk sem chave mestra. Atualizacao interrompida.' }
        Write-Host "      Backup do IA Talk: $destino" -ForegroundColor Green
        return
    }
    Write-Host "[0/7] Backup completo do IA Talk (banco, chave e midias)..." -ForegroundColor Yellow
    New-Item -ItemType Directory -Force -Path $script:BackupBdsTempDir | Out-Null
    $saidaBackup = @(& node $cli --destino $script:BackupBdsTempDir --completo --manter 10)
    $saidaBackup | ForEach-Object { Write-Host $_ }
    if ($LASTEXITCODE -ne 0) {
        throw "Backup do IA Talk falhou. Atualizacao interrompida antes de parar os servicos (nada foi alterado)."
    }
    # A versao instalada do CLI pode ser antiga e informar sucesso mesmo com arquivos nao copiados.
    $linhaBackup = $saidaBackup | Where-Object { $_ -like 'Backup do IA Talk: *' } | Select-Object -First 1
    if (!$linhaBackup) { throw 'Nao foi possivel verificar o backup do IA Talk. Atualizacao interrompida.' }
    $pastaBackupTalk = $linhaBackup.Substring('Backup do IA Talk: '.Length).Trim()
    if (!(Test-Path -LiteralPath (Join-Path $pastaBackupTalk '.chave-mestra'))) { throw 'Backup do IA Talk sem chave mestra. Atualizacao interrompida.' }
    $origemMidias = Join-Path $PROJECT_PATH 'apps\IA Talk\data\midias'
    if (Test-Path -LiteralPath $origemMidias) {
        foreach ($arquivoMidia in (Get-ChildItem -LiteralPath $origemMidias -File -Recurse)) {
            $relativo = $arquivoMidia.FullName.Substring($origemMidias.Length).TrimStart('\')
            $copiaMidia = Join-Path (Join-Path $pastaBackupTalk 'midias') $relativo
            if (!(Test-Path -LiteralPath $copiaMidia) -or (Get-Item -LiteralPath $copiaMidia).Length -ne $arquivoMidia.Length) {
                throw "Backup incompleto: midia nao copiada corretamente ($relativo). Atualizacao interrompida."
            }
        }
    }
    $destinoTalkBd = Join-Path $script:BackupBdsTempDir "ia-talk-bd"
    if ($pastaBackupTalk -ne $destinoTalkBd) {
        if (Test-Path -LiteralPath $destinoTalkBd) { Remove-Item -LiteralPath $destinoTalkBd -Recurse -Force }
        Move-Item -LiteralPath $pastaBackupTalk -Destination $destinoTalkBd
    }
}

# Depois de subir: o IA Talk precisa responder com a versao do pacote (evita rodar codigo antigo).
function Confirm-IaTalkVersao {
    Set-Etapa 'Saude IA Talk'
    $svc = Get-Service -Name $TALK_SERVICE_NAME -ErrorAction SilentlyContinue
    $arquivoVersao = Join-Path $PROJECT_PATH "apps\IA Talk\package-versao.json"
    if (!$svc -or !(Test-Path -LiteralPath $arquivoVersao)) { return }
    $esperada = (Get-Content -LiteralPath $arquivoVersao -Raw | ConvertFrom-Json).versao
    for ($i = 0; $i -lt 15; $i++) {
        try {
            $saude = Invoke-RestMethod -Uri $TALK_SAUDE_URL -TimeoutSec 5 -ErrorAction Stop
            if ($saude.versao -eq $esperada -and $saude.banco -eq "ok") {
                Write-Host "      IA Talk no ar: versao $($saude.versao), banco ok." -ForegroundColor Green
                return
            }
        } catch {}
        Start-Sleep -Seconds 2
    }
    Write-Host "      AVISO: o IA Talk nao respondeu com a versao $esperada. Rode: Restart-Service $TALK_SERVICE_NAME" -ForegroundColor Yellow
    Write-Host "             e confira $TALK_SAUDE_URL" -ForegroundColor Yellow
    $alertas.Add('AVISO: saude/versao do IA Talk nao confirmada.')
}

# Backup do banco do IA Licita (servico ja parado: copia consistente do SQLite e dos arquivos -wal/-shm).
function Backup-IaLicita {
    $pastaDados = Join-Path $PROJECT_PATH "apps\IA Licita\data"
    $bancos = @(Get-ChildItem -LiteralPath $pastaDados -File -Filter "ia-licita.db*" -ErrorAction SilentlyContinue)
    if ($bancos.Count -eq 0) {
        Write-Host "      IA Licita sem banco neste servidor; backup ignorado." -ForegroundColor Gray
        return
    }
    $destino = Join-Path $script:BackupBdsTempDir "ia-licita-bd"
    New-Item -ItemType Directory -Path $destino -Force | Out-Null
    foreach ($arq in $bancos) { Copy-Item -LiteralPath $arq.FullName -Destination $destino -Force }
    if (!(Test-Path -LiteralPath (Join-Path $destino "ia-licita.db"))) { throw "Backup do IA Licita falhou. Atualizacao interrompida antes de extrair o pacote." }
    Write-Host "      Backup do IA Licita: $destino" -ForegroundColor Green
}

# IA Service usa SQLite no processo principal e no IAHub-Jobs. Copiar somente
# depois da parada dos dois, antes de extrair o pacote e executar migracoes.
function Backup-IaService {
    $pastaDados = Join-Path $PROJECT_PATH "apps\IA Service\data"
    $bancos = @(Get-ChildItem -LiteralPath $pastaDados -File -Filter "ia-service.db*" -ErrorAction SilentlyContinue)
    if ($bancos.Count -eq 0) {
        Write-Host "      IA Service sem banco neste servidor; backup ignorado." -ForegroundColor Gray
        return
    }
    if (!(Test-Path -LiteralPath (Join-Path $pastaDados "ia-service.db"))) { throw "Arquivos auxiliares do IA Service encontrados sem banco principal. Atualizacao interrompida." }
    $destino = Join-Path $script:BackupBdsTempDir "ia-service-bd"
    New-Item -ItemType Directory -Path $destino -Force | Out-Null
    foreach ($arq in $bancos) { Copy-Item -LiteralPath $arq.FullName -Destination $destino -Force -ErrorAction Stop }
    if (!(Test-Path -LiteralPath (Join-Path $destino "ia-service.db"))) { throw "Backup do IA Service falhou. Atualizacao interrompida antes de extrair o pacote." }
    Write-Host "      Backup do IA Service: $destino" -ForegroundColor Green
}

# Depois de subir: o IA Licita precisa responder com a versao do pacote e banco ok.
function Confirm-IaLicitaVersao {
    $svc = Get-Service -Name $LICITA_SERVICE_NAME -ErrorAction SilentlyContinue
    $arquivoVersao = Join-Path $PROJECT_PATH "apps\IA Licita\package-versao.json"
    if (!(Test-Path -LiteralPath $arquivoVersao)) { return }
    if (!$svc) {
        Write-Host "      IA Licita: servico $LICITA_SERVICE_NAME nao instalado. Para ativar, rode uma vez: $PROJECT_PATH\deploy\9-instalar-servico-licita.ps1" -ForegroundColor Yellow
        return
    }
    $esperada = (Get-Content -LiteralPath $arquivoVersao -Raw | ConvertFrom-Json).versao
    for ($i = 0; $i -lt 15; $i++) {
        try {
            $saude = Invoke-RestMethod -Uri $LICITA_SAUDE_URL -TimeoutSec 5 -ErrorAction Stop
            if ($saude.versao -eq $esperada -and $saude.banco -eq "ok") {
                Write-Host "      IA Licita no ar: versao $($saude.versao), banco ok." -ForegroundColor Green
                return
            }
        } catch {}
        Start-Sleep -Seconds 2
    }
    Write-Host "      AVISO: o IA Licita nao respondeu com a versao $esperada. Rode: Restart-Service $LICITA_SERVICE_NAME" -ForegroundColor Yellow
    Write-Host "             e confira $LICITA_SAUDE_URL" -ForegroundColor Yellow
    $alertas.Add('AVISO: saude/versao do IA Licita nao confirmada.')
}

function Ensure-MasterCryptoFirewallRule {
    Write-Host "[6/7] Garantindo Firewall do Master Crypto (porta 8000)..." -ForegroundColor Yellow

    $rule8000 = Get-NetFirewallRule -DisplayName "IAHub Master Crypto Backend 8000" -ErrorAction SilentlyContinue
    if (!$rule8000) {
        New-NetFirewallRule -DisplayName "IAHub Master Crypto Backend 8000" -Direction Inbound -Protocol TCP -LocalPort 8000 -Action Allow | Out-Null
        Write-Host "      Porta 8000 liberada no Firewall para o Master Crypto!" -ForegroundColor Green
    } else {
        Write-Host "      Porta 8000 ja liberada. OK." -ForegroundColor Gray
    }
}

$chromeExe = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$masterCryptoPythonPath = Join-Path $PROJECT_PATH 'apps\Master Crypto\backend-python'
$reqKey = 'apps/Master Crypto/backend-python/requirements.txt'
$verificador = Join-Path $PROJECT_PATH 'deploy\verificar-dependencias.js'
$pacote = @{}
$expandedSize = 0L
$zipCheck = [System.IO.Compression.ZipFile]::OpenRead($Zip)
try {
    $unsafeEntries = @()
    foreach ($entry in $zipCheck.Entries) {
        $motivo = Test-ZipEntryUnsafe -Name $entry.FullName
        $expandedSize += $entry.Length
        if ($motivo) {
            $unsafeEntries += [pscustomobject]@{
                FullName = $entry.FullName
                Motivo   = $motivo
            }
        } else {
            $key = $entry.FullName.Replace('\','/').Substring(6)
            if ($key -eq $reqKey -or $key -match '^(package(-lock)?\.json|patches/[^/]+\.patch|deploy/verificar-(dependencias\.js|requisitos\.py))$') {
                if ($pacote.ContainsKey($key)) { throw "Arquivo duplicado no pacote: $key" }
                $stream = $entry.Open()
                try { $pacote[$key] = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
                finally { $stream.Dispose() }
            }
        }
    }
    if (!$unsafeEntries.Count) {
        Set-Etapa 'Simulacao npm offline'
        Confirm-LockPacote $zipCheck
    }
} finally {
    $zipCheck.Dispose()
}

if ($unsafeEntries.Count -gt 0) {
    Write-Host "ERRO: O ZIP contem caminhos inseguros ou protegidos. Atualizacao cancelada." -ForegroundColor Red
    $unsafeEntries | Select-Object -First 30 | ForEach-Object {
        Write-Host "  - $($_.FullName) [$($_.Motivo)]" -ForegroundColor Yellow
    }
    Write-Host "Gere novamente o pacote com deploy\0-gerar-pacote.ps1." -ForegroundColor Yellow
    Write-Resumo 'RECUSADO'
    exit 1
}

Set-Etapa 'Pre-requisitos do servidor'
Confirm-PreRequisitos
$patchDir = Join-Path $PROJECT_PATH 'patches'
if ([IO.Directory]::Exists($patchDir)) {
    foreach ($patch in [IO.Directory]::GetFiles($patchDir, '*.patch')) {
        if (!$pacote.ContainsKey('patches/' + [IO.Path]::GetFileName($patch))) {
            throw "Patch local ausente no ZIP. Confira antes de atualizar: $patch"
        }
    }
}

$envPath = Join-Path $PROJECT_PATH ".env"
$dbPath  = Join-Path $PROJECT_PATH "apps\IA Command\data\ia-command.db"
$hadEnv  = Test-Path -LiteralPath $envPath
$hadDb   = Test-Path -LiteralPath $dbPath
$talkDbPath = Join-Path $PROJECT_PATH "apps\IA Talk\data\ia-talk.db"
$hadTalkDb  = Test-Path -LiteralPath $talkDbPath
$licitaDbPath = Join-Path $PROJECT_PATH "apps\IA Licita\data\ia-licita.db"
$hadLicitaDb  = Test-Path -LiteralPath $licitaDbPath
$serviceDbPath = Join-Path $PROJECT_PATH "apps\IA Service\data\ia-service.db"
$hadServiceDb = Test-Path -LiteralPath $serviceDbPath

Write-Host ""
Write-Host "============================================" -ForegroundColor Cyan
Write-Host "  IAHub - Atualizacao de Fontes" -ForegroundColor Cyan
Write-Host "============================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "ZIP:     $Zip"
Write-Host "Destino: $PROJECT_PATH"
Write-Host "Seguro:  nao sobrescreve .env, banco, uploads ou sessoes"
Write-Host ""

# ── 0. Backup do IA Talk (servico ainda no ar) ────────────────
$script:BackupBdsTempDir = Join-Path $BACKUP_ROOT ("_tmp-bds-{0}" -f (Get-Date -Format "yyyyMMdd_HHmmss"))
Set-Etapa 'Backup online IA Talk'
Backup-IaTalk

# ── 1. Parar o servico ────────────────────────────────────────
# Se qualquer passo falhar com servicos parados, diz claramente o que ficou fora do ar
# e como religar (rodar de novo este script religa todos os de inicio automatico).
trap {
    Write-Resumo "FALHA em $etapa"
    if ($script:STOPPED_SERVICES.Count -gt 0) {
        $parados = ($script:STOPPED_SERVICES | Select-Object -Unique) -join ', '
        Write-Host ""
        Write-Host "ATENCAO: a atualizacao parou com servicos FORA DO AR: $parados" -ForegroundColor Red
        Write-Host "  Corrija o erro acima e rode de novo este script (ele religa todos)." -ForegroundColor Yellow
        Write-Host "  Para so religar sem atualizar: nssm start <nome> (um por servico)." -ForegroundColor Yellow
    }
    break
}
Set-Etapa 'Parada dos servicos'
$janela = [Diagnostics.Stopwatch]::StartNew()
Stop-IaHubServices
Set-Etapa 'Backup IA Licita'
Backup-IaLicita
Set-Etapa 'Backup IA Service'
Backup-IaService
Set-Etapa 'Compactacao dos bancos'

if (Test-Path -LiteralPath $script:BackupBdsTempDir) {
    $itensBd = @(Get-ChildItem -LiteralPath $script:BackupBdsTempDir)
    if ($itensBd.Count -gt 0) {
        $bdsZip = Join-Path $BACKUP_ROOT ("iahub-bds-{0}.zip" -f (Get-Date -Format "yyyyMMdd_HHmmss"))
        [System.IO.Compression.ZipFile]::CreateFromDirectory($script:BackupBdsTempDir, $bdsZip)
        if (!(Test-Path -LiteralPath $bdsZip) -or (Get-Item -LiteralPath $bdsZip).Length -le 0) {
            throw "Falha ao compactar backups dos bancos em $bdsZip. Atualizacao interrompida."
        }
        Write-Host "      Backups dos bancos compactados: $bdsZip" -ForegroundColor Green
    }
    # A pasta temporaria tem perfis do Chromium (sessoes do IA Talk) e o antivirus
    # pode segurar arquivos recem-copiados: apagar nao pode derrubar a atualizacao,
    # pois o backup em ZIP ja foi conferido acima e os servicos estao parados.
    try {
        Remove-Item -LiteralPath $script:BackupBdsTempDir -Recurse -Force -ErrorAction Stop
    } catch {
        cmd /c rd /s /q "$script:BackupBdsTempDir" 2>$null
        if (Test-Path -LiteralPath $script:BackupBdsTempDir) {
            Write-Host "      AVISO: nao foi possivel apagar $script:BackupBdsTempDir (o backup em ZIP ja foi feito). Apague essa pasta depois." -ForegroundColor Yellow
        }
    }
}

# ── 2. Extrair ZIP sobrescrevendo os fontes ───────────────────
Set-Etapa 'Backup dos fontes'
Write-Host "[2/7] Gerando backup dos fontes atuais..." -ForegroundColor Yellow

if (Test-Path $PROJECT_PATH) {
    if (!(Test-Path $BACKUP_ROOT)) {
        New-Item -ItemType Directory -Path $BACKUP_ROOT | Out-Null
    }

    $backupZip = Join-Path $BACKUP_ROOT ("iahub-before-update-{0}.zip" -f (Get-Date -Format "yyyyMMdd_HHmmss"))
    Backup-IaHubSources $PROJECT_PATH $backupZip
    Write-Host "      Backup: $backupZip" -ForegroundColor Green
} else {
    Write-Host "      Pasta atual nao existe; backup ignorado." -ForegroundColor Gray
}

Set-Etapa 'Extracao dos fontes'
Write-Host "[3/7] Extraindo novos fontes..." -ForegroundColor Yellow

Expand-IaHubSources $Zip $PROJECT_PATH

Set-Etapa 'Conferencia apos extracao'
foreach ($key in $pacote.Keys) {
    if ((Get-FileHash -LiteralPath (Join-Path $PROJECT_PATH $key) -Algorithm SHA256).Hash -ne $pacote[$key]) {
        throw "Arquivo extraido diverge do pacote validado: $key"
    }
}
Write-Host "      Fontes atualizados!" -ForegroundColor Green

if ($hadEnv -and !(Test-Path -LiteralPath $envPath)) {
    throw "ERRO CRITICO: .env existia antes da atualizacao e nao foi encontrado depois. Verifique o backup antes de iniciar."
}

if ($hadDb -and !(Test-Path -LiteralPath $dbPath)) {
    throw "ERRO CRITICO: banco SQLite existia antes da atualizacao e nao foi encontrado depois. Verifique o backup antes de iniciar."
}
if ($hadTalkDb -and !(Test-Path -LiteralPath $talkDbPath)) {
    throw "ERRO CRITICO: banco do IA Talk existia antes da atualizacao e nao foi encontrado depois. Restaure de $BACKUP_ROOT\iahub-bds-*.zip (ia-talk-bd) antes de iniciar."
}
if ($hadLicitaDb -and !(Test-Path -LiteralPath $licitaDbPath)) {
    throw "ERRO CRITICO: banco do IA Licita existia antes da atualizacao e nao foi encontrado depois. Restaure de $BACKUP_ROOT\iahub-bds-*.zip (ia-licita-bd) antes de iniciar."
}
if ($hadServiceDb -and !(Test-Path -LiteralPath $serviceDbPath)) {
    throw "ERRO CRITICO: banco do IA Service existia antes da atualizacao e nao foi encontrado depois. Restaure de $BACKUP_ROOT\iahub-bds-*.zip (ia-service-bd) antes de iniciar."
}

# Contrato de escrita no SoftExpert (Jaade no Primeiro Atendimento).
# Cria a pasta data se faltar e instala o contrato SO na primeira vez: um
# arquivo ja existente no servidor nunca e sobrescrito. O token nao vem no
# pacote: fica somente no .env (SVC_SOFTEXPERT_TOKEN_JADE).
$dataPath = Join-Path $PROJECT_PATH "data"
if (!(Test-Path -LiteralPath $dataPath)) {
    New-Item -ItemType Directory -Path $dataPath | Out-Null
    Write-Host "      Pasta criada: $dataPath" -ForegroundColor Green
}
$retornoConfigPath   = Join-Path $dataPath "retorno-softexpert.json"
$retornoConfigModelo = Join-Path $PROJECT_PATH "deploy\config\retorno-softexpert.json"
if (Test-Path -LiteralPath $retornoConfigPath) {
    Write-Host "      Contrato SoftExpert mantido: $retornoConfigPath" -ForegroundColor Gray
} elseif (Test-Path -LiteralPath $retornoConfigModelo) {
    Copy-Item -LiteralPath $retornoConfigModelo -Destination $retornoConfigPath
    Write-Host "      Contrato SoftExpert instalado: $retornoConfigPath" -ForegroundColor Green
}
if (Test-Path -LiteralPath $envPath) {
    $envTexto = [System.IO.File]::ReadAllText($envPath)
    if ($envTexto -notmatch '(?m)^\s*SVC_SOFTEXPERT_RETORNO_CONFIG\s*=') {
        $quebra = if ($envTexto.Length -gt 0 -and !$envTexto.EndsWith("`n")) { "`r`n" } else { "" }
        [System.IO.File]::AppendAllText($envPath, "$quebra" + "SVC_SOFTEXPERT_RETORNO_CONFIG=$retornoConfigPath`r`n", (New-Object System.Text.UTF8Encoding($false)))
        Write-Host "      .env: SVC_SOFTEXPERT_RETORNO_CONFIG adicionado." -ForegroundColor Green
    }
    if ($envTexto -notmatch '(?m)^\s*SVC_SOFTEXPERT_TOKEN_JADE\s*=\s*\S') {
        Write-Host "      ATENCAO: falta SVC_SOFTEXPERT_TOKEN_JADE no .env (mesmo token SoftExpert do IA Recruit)." -ForegroundColor Yellow
        Write-Host "      Sem ele a Jaade so funciona em Simulacao. Inclua a linha e reinicie o servico." -ForegroundColor Yellow
    }
} else {
    Write-Host "      .env nao encontrado: configure SVC_SOFTEXPERT_RETORNO_CONFIG e SVC_SOFTEXPERT_TOKEN_JADE manualmente." -ForegroundColor Yellow
}

# ── 3. Atualizar dependencias npm ────────────────────────────
Set-Etapa 'Verificacao Node'
Write-Host "[4/7] Atualizando dependencias npm..." -ForegroundColor Yellow
$playwrightPath = Join-Path $PROJECT_PATH "ms-playwright"
if ([Environment]::GetEnvironmentVariable("PLAYWRIGHT_BROWSERS_PATH", "Machine") -ne $playwrightPath) {
    [Environment]::SetEnvironmentVariable("PLAYWRIGHT_BROWSERS_PATH", $playwrightPath, "Machine")
}
$env:PLAYWRIGHT_BROWSERS_PATH = $playwrightPath
Push-Location $PROJECT_PATH
try {
    Update-IaHubNode $PROJECT_PATH
} finally { Pop-Location }
if ((Get-Command nssm -ErrorAction SilentlyContinue) -and (Get-Service -Name $LICITA_SERVICE_NAME -ErrorAction SilentlyContinue)) {
    nssm set $LICITA_SERVICE_NAME AppEnvironmentExtra "NODE_OPTIONS=--use-system-ca" "PLAYWRIGHT_BROWSERS_PATH=$playwrightPath" | Out-Null
}
Write-Host "      Dependencias ok!" -ForegroundColor Green

Set-Etapa 'Verificacao Python'
$masterCryptoRequirements = Join-Path $masterCryptoPythonPath "requirements.txt"
if (Test-Path -LiteralPath $masterCryptoRequirements) {
    Write-Host "[5/7] Atualizando dependencias Python do Master Crypto..." -ForegroundColor Yellow
    Update-MasterCryptoPython $masterCryptoPythonPath $masterCryptoRequirements
    Write-Host "      Dependencias Python do Master Crypto ok!" -ForegroundColor Green
} else {
    throw 'requirements.txt do Master Crypto ausente apos extracao.'
}

# ── 4. Reiniciar o servico ────────────────────────────────────
Set-Etapa 'Firewall'
Ensure-MasterCryptoFirewallRule

Write-Host "[7/7] Reiniciando servicos IAHub..." -ForegroundColor Yellow
Set-Etapa 'Inicializacao dos servicos'
Start-IaHubServices
Confirm-IaTalkVersao
Set-Etapa 'Saude IA Licita'
Confirm-IaLicitaVersao
Set-Etapa 'Estado final dos servicos'
foreach ($nome in ($STOPPED_SERVICES | Select-Object -Unique)) {
    if ((Get-ServiceStatusText -Name $nome) -ne 'Running') {
        Write-Warning "Servico sem confirmacao de execucao: $nome"
        $alertas.Add('AVISO: servico sem confirmacao de execucao. Consulte o console.')
    }
}
$janela.Stop()
if ($alertas.Count) {
    Write-Resumo 'PENDENCIAS DE SAUDE'
    exit 1
}
Write-Resumo 'CONCLUIDO'

Write-Host ""
Write-Host "============================================" -ForegroundColor Green
Write-Host "  Atualizacao concluida!" -ForegroundColor Green
Write-Host "============================================" -ForegroundColor Green
Write-Host ""
Write-Host "Ver logs ao vivo:" -ForegroundColor Yellow
Write-Host "  Get-Content $PROJECT_PATH\logs\output.log -Wait -Tail 50" -ForegroundColor White
Write-Host ""
