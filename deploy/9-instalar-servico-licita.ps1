# ============================================================
# IAHub - Instalar o servico do IA Licita (IAHub-Licita)
# Execute como Administrador UMA vez por servidor.
# O IA Licita roda em processo proprio (127.0.0.1:3060), atras do IIS/Nginx.
# Ja instalado: o script NAO mexe. Use -Reinstalar para refazer.
# ============================================================

param(
    [switch]$Reinstalar
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$PROJECT_PATH        = "C:\Web\iahub"
$LICITA_SERVICE_NAME = "IAHub-Licita"
$LICITA_SERVIDOR     = "apps\IA Licita\backend\servidor.js"
$LICITA_SAUDE_URL    = "http://127.0.0.1:3060/app/ia-licita/api/saude"

if (-NOT ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]"Administrator")) {
    Write-Host "ERRO: Execute este script como Administrador!" -ForegroundColor Red
    exit 1
}

if (!(Get-Command nssm -ErrorAction SilentlyContinue)) {
    Write-Host "ERRO: NSSM nao encontrado. Rode antes o 1-instalar-dependencias.ps1." -ForegroundColor Red
    exit 1
}

if (!(Test-Path (Join-Path $PROJECT_PATH $LICITA_SERVIDOR))) {
    Write-Host "ERRO: $PROJECT_PATH\$LICITA_SERVIDOR nao existe." -ForegroundColor Red
    exit 1
}

$existente = Get-Service -Name $LICITA_SERVICE_NAME -ErrorAction SilentlyContinue
if ($existente -and !$Reinstalar) {
    Write-Host "Servico $LICITA_SERVICE_NAME ja existe (status: $($existente.Status)). Nada foi alterado." -ForegroundColor Yellow
    Write-Host "Para refazer a instalacao: .\9-instalar-servico-licita.ps1 -Reinstalar" -ForegroundColor Yellow
    exit 0
}

if ($existente -and $Reinstalar) {
    Stop-Service -Name $LICITA_SERVICE_NAME -Force -ErrorAction SilentlyContinue
    nssm remove $LICITA_SERVICE_NAME confirm | Out-Null
}

$nodePath = (Get-Command node).Source
$logDir = Join-Path $PROJECT_PATH "logs"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

nssm install $LICITA_SERVICE_NAME $nodePath
nssm set $LICITA_SERVICE_NAME AppDirectory $PROJECT_PATH
Set-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Services\$LICITA_SERVICE_NAME\Parameters" -Name "AppParameters" -Value "`"$LICITA_SERVIDOR`""
nssm set $LICITA_SERVICE_NAME DisplayName "IAHub - IA Licita (Captacao de Editais)"
nssm set $LICITA_SERVICE_NAME Description "IA Licita: captacao e triagem de editais (porta 3060, atras do IIS)"
nssm set $LICITA_SERVICE_NAME Start SERVICE_AUTO_START
nssm set $LICITA_SERVICE_NAME AppStdout (Join-Path $logDir "licita-out.log")
nssm set $LICITA_SERVICE_NAME AppStderr (Join-Path $logDir "licita-err.log")
nssm set $LICITA_SERVICE_NAME AppRotateFiles 1
nssm set $LICITA_SERVICE_NAME AppRotateOnline 1
nssm set $LICITA_SERVICE_NAME AppRotateBytes 10485760
nssm set $LICITA_SERVICE_NAME AppExit Default Restart
nssm set $LICITA_SERVICE_NAME AppRestartDelay 5000
nssm set $LICITA_SERVICE_NAME AppThrottle 10000
nssm set $LICITA_SERVICE_NAME AppKillProcessTree 1
$playwrightPath = Join-Path $PROJECT_PATH "ms-playwright"
[Environment]::SetEnvironmentVariable("PLAYWRIGHT_BROWSERS_PATH", $playwrightPath, "Machine")
nssm set $LICITA_SERVICE_NAME AppEnvironmentExtra "NODE_OPTIONS=--use-system-ca" "PLAYWRIGHT_BROWSERS_PATH=$playwrightPath"

nssm start $LICITA_SERVICE_NAME
Start-Sleep -Seconds 3
Write-Host "Servico $LICITA_SERVICE_NAME instalado e iniciado. Healthcheck: $LICITA_SAUDE_URL" -ForegroundColor Green
