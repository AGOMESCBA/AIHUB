$ErrorActionPreference = 'Continue'
$raiz = (Get-Location).Path
$release = Join-Path $raiz ('tmp/iahub-fluxo-' + [guid]::NewGuid().ToString('N').Substring(0,8))
$checkout = Join-Path $release 'checkout'
$perfil = Join-Path $release 'saida'
New-Item -ItemType Directory -Path (Join-Path $perfil 'Desktop') -Force | Out-Null
git clone --shared --no-checkout -- $raiz $checkout 2> (Join-Path $release 'clone.log')
if ($LASTEXITCODE -ne 0) { throw 'Falha ao criar checkout isolado.' }
git -C $checkout checkout --detach HEAD 2>> (Join-Path $release 'clone.log')
if ($LASTEXITCODE -ne 0) { throw 'Falha ao preparar checkout.' }
$arquivos = @(
  'apps/IA Talk/backend/canais/runner.js',
  'apps/IA Talk/backend/canais/supervisor.js',
  'apps/IA Talk/backend/provedores/wweb.js',
  'apps/IA Talk/backend/rotas/grupos.js',
  'apps/IA Talk/backend/simulado/grupos.js',
  'apps/IA Talk/frontend/canais.html',
  'apps/IA Talk/frontend/css/telas/grupos-corporativos.css',
  'apps/IA Talk/frontend/guia.html',
  'apps/IA Talk/frontend/js/telas/grupos-corporativos.js',
  'apps/IA Talk/tests/f9-grupos-corporativos.test.js',
  'apps/IA Talk/tests/telas/grupos-corporativos-browser.test.js',
  'apps/IA Talk/tests/x15-wweb-grupos-operacional.test.js'
)
foreach ($arquivo in $arquivos) { Copy-Item -LiteralPath (Join-Path $raiz $arquivo) -Destination (Join-Path $checkout $arquivo) -Force }
git -C $checkout add -- $arquivos 2> (Join-Path $release 'stage.log')
if ($LASTEXITCODE -ne 0) { throw 'Falha ao preparar arquivos do pacote.' }
git -C $checkout -c user.name='IAHub Candidato Local' -c user.email='candidato-local@invalid' -c maintenance.auto=false commit -m 'build: candidato local com guia e participantes' *> (Join-Path $release 'commit.log')
if ($LASTEXITCODE -ne 0) { throw 'Falha ao criar o candidato local.' }
$commit = git -C $checkout rev-parse HEAD
$env:USERPROFILE = $perfil
& (Join-Path $checkout 'deploy/0-gerar-pacote.ps1') *> (Join-Path $release 'geracao.log')
if (!$?) { throw 'Falha ao gerar o pacote.' }
$zip = Get-ChildItem (Join-Path $perfil 'Desktop') -Filter 'iahub-deploy-*.zip' | Select-Object -First 1
if (!$zip) { throw 'Pacote não encontrado.' }
Write-Output "ZIP=$($zip.FullName)"
Write-Output "SHA256=$((Get-FileHash -LiteralPath $zip.FullName -Algorithm SHA256).Hash)"
Write-Output "CANDIDATO_LOCAL=$commit"
Get-Content (Join-Path $release 'geracao.log') | Select-String 'PULADO|coletados|Validacao'
