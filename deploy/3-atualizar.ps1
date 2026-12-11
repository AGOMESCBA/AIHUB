# ============================================================
# IAHub - Atualizar Fontes no Servidor
# Execute como Administrador apos copiar o novo ZIP para o servidor
# Uso: .\3-atualizar.ps1 -Zip "C:\caminho\iahub-deploy-YYYYMMDD_HHMM.zip"
# Modo seguro: nao apaga banco, .env, uploads, sessoes ou diretorios de dados.
# ============================================================

param(
    [Parameter(Mandatory=$false)]
    [string]$Zip
)

$ErrorActionPreference = "Stop"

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
$PARENT_PATH  = "C:\Web"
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
    Write-Host "[1/5] Parando servicos IAHub/WhatsApp..." -ForegroundColor Yellow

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
    Write-Host "[5/5] Iniciando servicos IAHub/WhatsApp..." -ForegroundColor Yellow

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
        Write-Host "[0/5] IA Talk sem banco neste servidor; backup ignorado." -ForegroundColor Gray
        return
    }
    if (!(Test-Path -LiteralPath $cli)) {
        Write-Host "[0/5] AVISO: a versao instalada do IA Talk ainda nao tem o comando de backup; copiando o banco, a chave e as midias." -ForegroundColor Yellow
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
    Write-Host "[0/5] Backup completo do IA Talk (banco, chave e midias)..." -ForegroundColor Yellow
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

$zipCheck = [System.IO.Compression.ZipFile]::OpenRead($Zip)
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
    Write-Host "ERRO: O ZIP contem caminhos inseguros ou protegidos. Atualizacao cancelada." -ForegroundColor Red
    $unsafeEntries | Select-Object -First 30 | ForEach-Object {
        Write-Host "  - $($_.FullName) [$($_.Motivo)]" -ForegroundColor Yellow
    }
    Write-Host "Gere novamente o pacote com deploy\0-gerar-pacote.ps1." -ForegroundColor Yellow
    exit 1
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
Backup-IaTalk

# ── 1. Parar o servico ────────────────────────────────────────
# Se qualquer passo falhar com servicos parados, diz claramente o que ficou fora do ar
# e como religar (rodar de novo este script religa todos os de inicio automatico).
trap {
    if ($script:STOPPED_SERVICES.Count -gt 0) {
        $parados = ($script:STOPPED_SERVICES | Select-Object -Unique) -join ', '
        Write-Host ""
        Write-Host "ATENCAO: a atualizacao parou com servicos FORA DO AR: $parados" -ForegroundColor Red
        Write-Host "  Corrija o erro acima e rode de novo este script (ele religa todos)." -ForegroundColor Yellow
        Write-Host "  Para so religar sem atualizar: nssm start <nome> (um por servico)." -ForegroundColor Yellow
    }
    break
}
Stop-IaHubServices
Backup-IaLicita
Backup-IaService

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
Write-Host "[2/5] Gerando backup dos fontes atuais..." -ForegroundColor Yellow

if (Test-Path $PROJECT_PATH) {
    if (!(Test-Path $BACKUP_ROOT)) {
        New-Item -ItemType Directory -Path $BACKUP_ROOT | Out-Null
    }

    $backupZip = Join-Path $BACKUP_ROOT ("iahub-before-update-{0}.zip" -f (Get-Date -Format "yyyyMMdd_HHmmss"))
    $backupExcludes = @("node_modules", "logs", "data", "uploads", "sessions", ".wwebjs_auth", ".wwebjs_cache", "backups")
    $backupFiles = Get-ChildItem -Path $PROJECT_PATH -Recurse -File | Where-Object {
        $relative = $_.FullName.Substring($PROJECT_PATH.Length + 1)
        $parts = $relative.Split([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
        $skip = $false
        foreach ($dir in $backupExcludes) {
            if ($parts -contains $dir) { $skip = $true; break }
        }
        if (!$skip -and ($_.Name -in @(".env", "data.json") -or $_.Name -like "*.db" -or $_.Name -like "*.sqlite" -or $_.Name -like "*.sqlite3" -or $_.Name -like "*.sqlite-wal" -or $_.Name -like "*.sqlite-shm" -or $_.Name -like "*.log" -or $_.Name -like "*.err")) {
            $skip = $true
        }
        !$skip
    }

    $zipBackup = [System.IO.Compression.ZipFile]::Open($backupZip, 'Create')
    foreach ($file in $backupFiles) {
        $fs = $null
        $entryStream = $null
        try {
            $relative = $file.FullName.Substring($PROJECT_PATH.Length + 1)
            $entry = $zipBackup.CreateEntry($relative, [System.IO.Compression.CompressionLevel]::Optimal)
            $entryStream = $entry.Open()
            $fs = [System.IO.File]::Open($file.FullName, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
            $fs.CopyTo($entryStream)
        } catch {
            Write-Host "      AVISO: backup ignorou arquivo em uso: $($file.FullName)" -ForegroundColor Yellow
        } finally {
            try { if ($fs) { $fs.Dispose() } } catch {}
            try { if ($entryStream) { $entryStream.Dispose() } } catch {}
        }
    }
    $zipBackup.Dispose()
    Write-Host "      Backup: $backupZip" -ForegroundColor Green
} else {
    Write-Host "      Pasta atual nao existe; backup ignorado." -ForegroundColor Gray
}

Write-Host "[3/5] Extraindo novos fontes..." -ForegroundColor Yellow

Expand-Archive -Path $Zip -DestinationPath $PARENT_PATH -Force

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
Write-Host "[4/6] Atualizando dependencias npm..." -ForegroundColor Yellow
Push-Location $PROJECT_PATH
npm install --omit=dev

# Garante Playwright/Chromium disponivel para servicos Windows (LocalSystem)
$playwrightPath = Join-Path $PROJECT_PATH "ms-playwright"
if ([Environment]::GetEnvironmentVariable("PLAYWRIGHT_BROWSERS_PATH", "Machine") -ne $playwrightPath) {
    [Environment]::SetEnvironmentVariable("PLAYWRIGHT_BROWSERS_PATH", $playwrightPath, "Machine")
}
$env:PLAYWRIGHT_BROWSERS_PATH = $playwrightPath
if (Test-Path -LiteralPath (Join-Path $PROJECT_PATH "node_modules\playwright")) {
    Write-Host "      Verificando navegador Chromium (Playwright)..." -ForegroundColor Yellow
    npx playwright install chromium
}
if ((Get-Command nssm -ErrorAction SilentlyContinue) -and (Get-Service -Name $LICITA_SERVICE_NAME -ErrorAction SilentlyContinue)) {
    nssm set $LICITA_SERVICE_NAME AppEnvironmentExtra "NODE_OPTIONS=--use-system-ca" "PLAYWRIGHT_BROWSERS_PATH=$playwrightPath" | Out-Null
}
Pop-Location
Write-Host "      Dependencias ok!" -ForegroundColor Green

$masterCryptoPythonPath = Join-Path $PROJECT_PATH "apps\Master Crypto\backend-python"
$masterCryptoRequirements = Join-Path $masterCryptoPythonPath "requirements.txt"
if (Test-Path -LiteralPath $masterCryptoRequirements) {
    Write-Host "[5/6] Atualizando dependencias Python do Master Crypto..." -ForegroundColor Yellow
    $venvPython = Join-Path $masterCryptoPythonPath ".venv\Scripts\python.exe"
    if (!(Test-Path -LiteralPath $venvPython)) {
        $py = Get-Command py -ErrorAction SilentlyContinue
        $python = Get-Command python -ErrorAction SilentlyContinue
        Push-Location $masterCryptoPythonPath
        if ($py) {
            & py -3 -m venv .venv
        } elseif ($python) {
            & python -m venv .venv
        } else {
            Pop-Location
            throw "Python nao encontrado no servidor. Instale Python 3 antes de usar o Master Crypto."
        }
        Pop-Location
    }
    & $venvPython -m pip install --upgrade pip
    & $venvPython -m pip install -r $masterCryptoRequirements
    Write-Host "      Dependencias Python do Master Crypto ok!" -ForegroundColor Green
} else {
    Write-Host "[5/6] Master Crypto Python nao encontrado no pacote; etapa ignorada." -ForegroundColor Gray
}

# ── 4. Reiniciar o servico ────────────────────────────────────
Ensure-MasterCryptoFirewallRule

Write-Host "[7/7] Reiniciando servicos IAHub..." -ForegroundColor Yellow
Start-IaHubServices
Confirm-IaTalkVersao
Confirm-IaLicitaVersao

Write-Host ""
Write-Host "============================================" -ForegroundColor Green
Write-Host "  Atualizacao concluida!" -ForegroundColor Green
Write-Host "============================================" -ForegroundColor Green
Write-Host ""
Write-Host "Ver logs ao vivo:" -ForegroundColor Yellow
Write-Host "  Get-Content $PROJECT_PATH\logs\output.log -Wait -Tail 50" -ForegroundColor White
Write-Host ""
