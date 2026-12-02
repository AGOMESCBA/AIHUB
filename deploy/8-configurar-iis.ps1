# ============================================================
# IAHub - Configurar o IIS para o IA Talk (proxy padrao dos servidores IAHub)
# Execute como Administrador UMA vez por servidor (rodar de novo so completa o que faltar).
#
#   .\8-configurar-iis.ps1 -SoConferir      (mostra o que falta; NAO muda nada)
#   .\8-configurar-iis.ps1                  (configura; site padrao IAHubHTTPS)
#   .\8-configurar-iis.ps1 -Site "MeuSite"
#
# Faz: 1) recurso WebSocket do IIS (tempo real das telas); 2) confere URL Rewrite e ARR (downloads da
# Microsoft: se faltarem, para e diz o que instalar); 3) liga o proxy do ARR; 4) regra "Proxy IA Talk"
# (/app/ia-talk -> 127.0.0.1:3050) ANTES da regra geral do IAHub; 5) recicla so o pool do site.
# Antes de mexer, guarda uma copia do web.config do site.
# ============================================================

param(
    [string]$Site = "IAHubHTTPS",
    [switch]$SoConferir
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$REGRA_TALK     = "Proxy IA Talk"
$PADRAO_TALK    = '^app/ia-talk(/.*)?$'
$DESTINO_TALK   = 'http://127.0.0.1:3050/{R:0}'
$REGRA_LICITA   = "Proxy IA Licita"
$PADRAO_LICITA  = '^app/ia-licita(/.*)?$'
$DESTINO_LICITA = 'http://127.0.0.1:3060/{R:0}'
$FILTRO         = "system.webServer/rewrite/rules"

if (-NOT ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]"Administrator")) {
    Write-Host "ERRO: Execute este script como Administrador!" -ForegroundColor Red
    exit 1
}
Import-Module WebAdministration

function Ok($t)    { Write-Host "  OK      $t" -ForegroundColor Green }
function Falta($t) { Write-Host "  FALTA   $t" -ForegroundColor Yellow }

$siteObj = Get-Website -Name $Site -ErrorAction SilentlyContinue
if (!$siteObj) {
    Write-Host "ERRO: site '$Site' nao encontrado no IIS. Sites: $((Get-Website).Name -join ', ')" -ForegroundColor Red
    exit 1
}
$psSite = "IIS:\Sites\$Site"
$pendencias = 0
Write-Host ""
Write-Host "IIS para o IA Talk - site $Site $(if ($SoConferir) { '(so conferindo)' })" -ForegroundColor Cyan

# 1) WebSocket
$ws = Get-WindowsFeature Web-WebSockets -ErrorAction SilentlyContinue
if ($ws -and $ws.InstallState -eq "Installed") { Ok "Recurso WebSocket do IIS" }
else {
    $pendencias++
    Falta "Recurso WebSocket do IIS (tempo real das telas cai para HTTP sem ele)"
    if (!$SoConferir) {
        $r = Install-WindowsFeature Web-WebSockets
        if (!$r.Success) { throw "Nao foi possivel instalar o recurso WebSocket." }
        if ($r.RestartNeeded -eq "Yes") { Write-Host "  AVISO: o Windows pediu reinicio. Agende fora do horario de uso." -ForegroundColor Yellow }
        Ok "Recurso WebSocket instalado"
    }
}

# 2) URL Rewrite e ARR (nao sao recursos do Windows: download da Microsoft)
$modulos = @(Get-WebGlobalModule | Select-Object -ExpandProperty Name)
$faltamModulos = @()
if ($modulos -notcontains "RewriteModule") { $faltamModulos += "URL Rewrite (https://www.iis.net/downloads/microsoft/url-rewrite)" }
if ($modulos -notcontains "ApplicationRequestRouting") { $faltamModulos += "Application Request Routing - ARR (https://www.iis.net/downloads/microsoft/application-request-routing)" }
if ($faltamModulos.Count) {
    foreach ($m in $faltamModulos) { Falta $m }
    Write-Host "Instale os modulos acima e rode este script de novo." -ForegroundColor Yellow
    exit 1
}
Ok "URL Rewrite e ARR instalados"

# 3) Proxy do ARR ligado
$proxy = (Get-WebConfigurationProperty -PSPath "MACHINE/WEBROOT/APPHOST" -Filter "system.webServer/proxy" -Name "enabled").Value
if ($proxy) { Ok "Proxy do ARR ligado" }
else {
    $pendencias++
    Falta "Proxy do ARR desligado"
    if (!$SoConferir) {
        Set-WebConfigurationProperty -PSPath "MACHINE/WEBROOT/APPHOST" -Filter "system.webServer/proxy" -Name "enabled" -Value $true
        Ok "Proxy do ARR ligado"
    }
}

# 4) Regra do IA Talk antes da regra geral
$regras = @(Get-WebConfigurationProperty -PSPath $psSite -Filter "$FILTRO/rule" -Name "name" | ForEach-Object { $_.Value })
$posTalk = [array]::IndexOf($regras, $REGRA_TALK)
if ($posTalk -lt 0) {
    $pendencias++
    Falta "Regra '$REGRA_TALK' (/app/ia-talk -> 127.0.0.1:3050)"
    if (!$SoConferir) {
        $webConfig = Join-Path ([Environment]::ExpandEnvironmentVariables($siteObj.physicalPath)) "web.config"
        if (Test-Path -LiteralPath $webConfig) {
            $copia = "$webConfig.antes-ia-talk-$(Get-Date -Format 'yyyyMMdd_HHmmss')"
            Copy-Item -LiteralPath $webConfig -Destination $copia
            Write-Host "  Copia do web.config: $copia" -ForegroundColor Gray
        }
        Add-WebConfigurationProperty -PSPath $psSite -Filter $FILTRO -Name "." -Value @{ name = $REGRA_TALK; stopProcessing = "True" } -AtIndex 0
        Set-WebConfigurationProperty -PSPath $psSite -Filter "$FILTRO/rule[@name='$REGRA_TALK']/match" -Name "url" -Value $PADRAO_TALK
        Set-WebConfigurationProperty -PSPath $psSite -Filter "$FILTRO/rule[@name='$REGRA_TALK']/action" -Name "type" -Value "Rewrite"
        Set-WebConfigurationProperty -PSPath $psSite -Filter "$FILTRO/rule[@name='$REGRA_TALK']/action" -Name "url" -Value $DESTINO_TALK
        Ok "Regra '$REGRA_TALK' criada como a primeira do site"
    }
} elseif ($posTalk -gt 0) {
    $pendencias++
    Falta "Regra '$REGRA_TALK' existe, mas na posicao $($posTalk + 1). Ela precisa vir ANTES da regra geral (mova no Gerenciador do IIS > URL Rewrite)."
} else {
    Ok "Regra '$REGRA_TALK' e a primeira do site"
}

# 4b) Regra do IA Licita antes da regra geral
$regrasLicita = @(Get-WebConfigurationProperty -PSPath $psSite -Filter "$FILTRO/rule" -Name "name" | ForEach-Object { $_.Value })
$posLicita = [array]::IndexOf($regrasLicita, $REGRA_LICITA)
if ($posLicita -lt 0) {
    $pendencias++
    Falta "Regra '$REGRA_LICITA' (/app/ia-licita -> 127.0.0.1:3060)"
    if (!$SoConferir) {
        Add-WebConfigurationProperty -PSPath $psSite -Filter $FILTRO -Name "." -Value @{ name = $REGRA_LICITA; stopProcessing = "True" } -AtIndex 0
        Set-WebConfigurationProperty -PSPath $psSite -Filter "$FILTRO/rule[@name='$REGRA_LICITA']/match" -Name "url" -Value $PADRAO_LICITA
        Set-WebConfigurationProperty -PSPath $psSite -Filter "$FILTRO/rule[@name='$REGRA_LICITA']/action" -Name "type" -Value "Rewrite"
        Set-WebConfigurationProperty -PSPath $psSite -Filter "$FILTRO/rule[@name='$REGRA_LICITA']/action" -Name "url" -Value $DESTINO_LICITA
        Ok "Regra '$REGRA_LICITA' criada antes da regra geral"
    }
} else {
    Ok "Regra '$REGRA_LICITA' ja configurada"
}

# 5) Recicla so o pool do site (nao reinicia o IIS inteiro)
if (!$SoConferir -and $pendencias -gt 0) {
    Restart-WebAppPool -Name $siteObj.applicationPool
    Ok "Pool '$($siteObj.applicationPool)' reciclado"
}

Write-Host ""
if ($SoConferir) {
    if ($pendencias) { Write-Host "$pendencias pendencia(s). Rode sem -SoConferir para configurar." -ForegroundColor Yellow }
    else { Write-Host "Tudo certo: nada a configurar." -ForegroundColor Green }
} else {
    Write-Host "Confira no navegador: https://<endereco>/app/ia-talk/api/saude -> banco 'ok' e proxy 'ok' (IP real)." -ForegroundColor Green
    Write-Host "Se proxy vier 'sem_ip_real': no Gerenciador do IIS > ARR > Server Proxy Settings, marque 'Preserve client IP in X-Forwarded-For'." -ForegroundColor Yellow
}
