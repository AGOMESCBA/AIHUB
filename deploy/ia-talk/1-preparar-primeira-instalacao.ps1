param(
    [Parameter(Mandatory=$true)][string]$Zip,
    [Parameter(Mandatory=$true)][string]$Projeto
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$projetoAbs = [IO.Path]::GetFullPath($Projeto).TrimEnd([IO.Path]::DirectorySeparatorChar)
$apps = Join-Path $projetoAbs 'apps'
$destino = Join-Path $apps 'IA Talk'
if (!(Test-Path -LiteralPath $Zip -PathType Leaf)) { throw 'Pacote não encontrado.' }
if (!(Test-Path -LiteralPath $projetoAbs -PathType Container)) { throw 'Diretório do IAHub não encontrado.' }
if (!(Test-Path -LiteralPath (Join-Path $projetoAbs 'node_modules') -PathType Container)) { throw 'Dependências do IAHub não encontradas em node_modules.' }
if (!(Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js não encontrado no servidor.' }
foreach ($dependencia in @('express', 'better-sqlite3', 'socket.io', 'dotenv', 'whatsapp-web.js')) {
    if (!(Test-Path -LiteralPath (Join-Path $projetoAbs "node_modules\$dependencia") -PathType Container)) { throw "Dependência ausente: $dependencia." }
}
if (!(Test-Path -LiteralPath (Join-Path $projetoAbs 'packages\ui\frontend') -PathType Container)) { throw 'Componentes compartilhados do IAHub não encontrados em packages/ui/frontend.' }
if (Test-Path -LiteralPath $destino) { throw 'IA Talk já existe no destino; esta rotina não sobrescreve instalações.' }
if (Get-Service -Name 'IAHub-Talk' -ErrorAction SilentlyContinue) { throw 'O serviço IAHub-Talk já existe; use o procedimento de atualização.' }

$tempRaiz = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
$temp = [IO.Path]::GetFullPath((Join-Path $tempRaiz ('iatalk-primeira-' + [guid]::NewGuid().ToString('N'))))
if (!$temp.StartsWith($tempRaiz, [StringComparison]::OrdinalIgnoreCase)) { throw 'Diretório temporário inválido.' }
$destinoAbs = [IO.Path]::GetFullPath($destino)
$appsAbs = [IO.Path]::GetFullPath($apps).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
if (!$destinoAbs.StartsWith($appsAbs, [StringComparison]::OrdinalIgnoreCase)) { throw 'Destino fora do diretório de aplicações.' }
New-Item -ItemType Directory -Path $temp -Force | Out-Null
try {
    $zipAberto = [IO.Compression.ZipFile]::OpenRead([IO.Path]::GetFullPath($Zip))
    $entradas = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    try {
        foreach ($e in $zipAberto.Entries) {
            $nome = $e.FullName.Replace([char]92, [char]47)
            if ($nome -notmatch '^ia-talk/[A-Za-z0-9_. /-]+$' -or $nome -match '(^|/)\.\.(/|$)' -or $nome -match '^ia-talk/(data|tests|tmp|logs|sessions|uploads|backups|node_modules)(/|$)|\.(db|sqlite|sqlite3|log|err)$') { throw "Entrada inválida: $nome" }
            if (!$entradas.Add($nome)) { throw "Entrada duplicada: $nome" }
        }
    } finally { $zipAberto.Dispose() }
    Expand-Archive -LiteralPath $Zip -DestinationPath $temp -Force
    $origem = Join-Path $temp 'ia-talk'
    $manifestoPath = Join-Path $origem '_manifesto.json'
    if (!(Test-Path -LiteralPath $manifestoPath -PathType Leaf)) { throw 'Manifesto ausente.' }
    $manifesto = Get-Content -LiteralPath $manifestoPath -Raw | ConvertFrom-Json
    if ($manifesto.produto -ne 'IA Talk' -or !$manifesto.versao -or !$manifesto.arquivos.Count) { throw 'Manifesto inválido.' }
    $declarados = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($item in $manifesto.arquivos) {
        $rel = ([string]$item.caminho).Replace([char]92, [char]47)
        if ($rel -notmatch '^[A-Za-z0-9_. /-]+$' -or $rel -match '(^|/)\.\.(/|$)' -or !$declarados.Add("ia-talk/$rel")) { throw "Caminho inválido ou duplicado: $rel" }
        if (!$entradas.Contains("ia-talk/$rel")) { throw "Arquivo ausente no pacote: $rel" }
        $arquivo = Join-Path $origem $rel
        if (!(Test-Path -LiteralPath $arquivo -PathType Leaf) -or (Get-FileHash -LiteralPath $arquivo -Algorithm SHA256).Hash.ToLowerInvariant() -ne $item.sha256) { throw "Hash inválido: $rel" }
    }
    foreach ($nome in $entradas) { if ($nome -ne 'ia-talk/_manifesto.json' -and !$declarados.Contains($nome)) { throw "Arquivo não declarado: $nome" } }
    if (!(Test-Path -LiteralPath (Join-Path $origem 'backend\servidor.js') -PathType Leaf)) { throw 'Servidor IA Talk ausente.' }
    New-Item -ItemType Directory -Path $apps -Force | Out-Null
    $origemAbs = [IO.Path]::GetFullPath($origem)
    if (!$origemAbs.StartsWith($temp + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Origem fora do diretório temporário.' }
    Move-Item -LiteralPath $origemAbs -Destination $destinoAbs
    Write-Host "Arquivos do IA Talk $($manifesto.versao) preparados em $destinoAbs."
    Write-Host 'O serviço ainda não foi instalado. Execute o instalador de serviço e confira o IIS.'
} finally {
    if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Recurse -Force }
}
