# ============================================================
# IAHub - Instalar o servico do IA Talk (IAHub-Talk)
# Execute como Administrador UMA vez por servidor.
# O IA Talk roda em processo proprio (127.0.0.1:3050), atras do IIS (8-configurar-iis.ps1).
# Ja instalado: o script NAO mexe (pode ter configuracao propria). Use -Reinstalar para refazer.
# Os dados (apps\IA Talk\data: banco, chave mestra, midias, sessoes) nunca sao tocados.
# ============================================================

param(
    [switch]$Reinstalar
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$PROJECT_PATH      = "C:\Web\iahub"
$TALK_SERVICE_NAME = "IAHub-Talk"
$TALK_SERVIDOR     = "apps\IA Talk\backend\servidor.js"
$TALK_SAUDE_URL    = "http://127.0.0.1:3050/app/ia-talk/api/saude"

if (-NOT ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]"Administrator")) {
    Write-Host "ERRO: Execute este script como Administrador!" -ForegroundColor Red
    exit 1
}

if (!(Get-Command nssm -ErrorAction SilentlyContinue)) {
    Write-Host "ERRO: NSSM nao encontrado. Rode antes o 1-instalar-dependencias.ps1." -ForegroundColor Red
    exit 1
}

if (!(Test-Path (Join-Path $PROJECT_PATH $TALK_SERVIDOR))) {
    Write-Host "ERRO: $PROJECT_PATH\$TALK_SERVIDOR nao existe. Atualize os fontes (3-atualizar.ps1) antes." -ForegroundColor Red
    exit 1
}

$existente = Get-Service -Name $TALK_SERVICE_NAME -ErrorAction SilentlyContinue
if ($existente -and !$Reinstalar) {
    Write-Host "Servico $TALK_SERVICE_NAME ja existe (status: $($existente.Status)). Nada foi alterado." -ForegroundColor Yellow
    Write-Host "Para refazer a instalacao: .\7-instalar-servico-talk.ps1 -Reinstalar" -ForegroundColor Yellow
    exit 0
}

$NODE_EXE = (Get-Command node).Source
New-Item -ItemType Directory -Force -Path (Join-Path $PROJECT_PATH "logs") | Out-Null

if ($existente) {
    Write-Host "Servico $TALK_SERVICE_NAME existente: removendo para reconfigurar (dados preservados)..." -ForegroundColor Gray
    if ($existente.Status -ne "Stopped") { nssm stop $TALK_SERVICE_NAME | Out-Null }
    nssm remove $TALK_SERVICE_NAME confirm | Out-Null
    Start-Sleep -Seconds 2
}

nssm install $TALK_SERVICE_NAME $NODE_EXE
nssm set $TALK_SERVICE_NAME AppParameters    "`"$TALK_SERVIDOR`""
nssm set $TALK_SERVICE_NAME AppDirectory     $PROJECT_PATH
nssm set $TALK_SERVICE_NAME AppStdout        "$PROJECT_PATH\logs\talk-output.log"
nssm set $TALK_SERVICE_NAME AppStderr        "$PROJECT_PATH\logs\talk-error.log"
nssm set $TALK_SERVICE_NAME AppRotateFiles   1
nssm set $TALK_SERVICE_NAME AppRotateOnline  1
nssm set $TALK_SERVICE_NAME AppRotateBytes   10485760
nssm set $TALK_SERVICE_NAME Start            SERVICE_AUTO_START
nssm set $TALK_SERVICE_NAME DisplayName      "IAHub - IA Talk"
nssm set $TALK_SERVICE_NAME Description      "IA Talk: mensageria e atendimento por WhatsApp (porta 3050, atras do IIS)"
# Caiu: sobe de novo em 5 s; se cair logo ao subir, o NSSM espaca as tentativas.
nssm set $TALK_SERVICE_NAME AppExit          Default Restart
nssm set $TALK_SERVICE_NAME AppRestartDelay  5000
nssm set $TALK_SERVICE_NAME AppThrottle      10000
# Parada: Ctrl+C e ate 30 s para fechar os canais do WhatsApp com calma (o servidor encerra em 20 s);
# depois fecha a arvore de processos (Chrome de cada canal).
nssm set $TALK_SERVICE_NAME AppStopMethodConsole 30000
nssm set $TALK_SERVICE_NAME AppStopMethodWindow  5000
nssm set $TALK_SERVICE_NAME AppStopMethodThreads 5000
nssm set $TALK_SERVICE_NAME AppKillProcessTree   1
nssm set $TALK_SERVICE_NAME AppEnvironmentExtra NODE_OPTIONS=--use-system-ca

nssm start $TALK_SERVICE_NAME
$ok = $false
for ($i = 0; $i -lt 15; $i++) {
    Start-Sleep -Seconds 2
    try {
        $saude = Invoke-RestMethod -Uri $TALK_SAUDE_URL -TimeoutSec 5 -ErrorAction Stop
        if ($saude.banco -eq "ok") { $ok = $true; break }
    } catch {}
}
Write-Host ""
if ($ok) {
    Write-Host "Servico $TALK_SERVICE_NAME instalado e respondendo: versao $($saude.versao)." -ForegroundColor Green
} else {
    Write-Host "AVISO: $TALK_SERVICE_NAME instalado, mas nao respondeu em $TALK_SAUDE_URL. Veja $PROJECT_PATH\logs\talk-error.log" -ForegroundColor Yellow
}
Write-Host "Proximo passo (uma vez por servidor): .\8-configurar-iis.ps1" -ForegroundColor Yellow
