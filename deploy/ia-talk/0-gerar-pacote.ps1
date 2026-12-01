param([string]$Saida)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$raiz = Split-Path -Parent (Split-Path -Parent $scriptDir)
$talk = Join-Path $raiz 'apps\IA Talk'

if ([string]::IsNullOrWhiteSpace($Saida)) {
    $nome = 'ia-talk-{0}.zip' -f (Get-Date -Format 'yyyyMMdd_HHmm')
    $Saida = Join-Path ([Environment]::GetFolderPath('Desktop')) $nome
}

$git = Get-Command git -ErrorAction SilentlyContinue
if (!$git -or !(Test-Path (Join-Path $raiz '.git'))) { throw 'Execute em um checkout Git do IAHub.' }
$pendencias = & git -C $raiz status --porcelain
if ($LASTEXITCODE -ne 0) { throw 'Falha ao consultar o Git.' }
if ($pendencias) { throw 'A árvore de trabalho não está limpa. Gere a release em um worktree limpo do commit aprovado.' }

$excluir = @(
    'data/', 'tests/', 'tmp/', 'logs/', 'sessions/', 'uploads/', 'backups/', 'node_modules/',
    'simulado/', 'docs/', 'prototipos/',
    'backend/lib/acesso-hibrido/', 'backend/lib/associacao-atendimento/',
    'backend/lib/configuracao-atuacao/', 'backend/lib/inativacao-atendente/',
    'backend/lib/operacoes-externas/', 'backend/lib/permissoes-conversa/'
)

$caminhos = & git -C $raiz ls-files -- 'apps/IA Talk'
if ($LASTEXITCODE -ne 0) { throw 'Falha ao listar os arquivos versionados do IA Talk.' }
$arquivos = @()
foreach ($caminho in $caminhos) {
    $rel = $caminho.Substring('apps/IA Talk/'.Length).Replace('\', '/')
    if ($excluir | Where-Object { $rel.StartsWith($_, [StringComparison]::OrdinalIgnoreCase) }) { continue }
    if ($rel -match '(^|/)(\.env|data\.json)$|\.(db|sqlite|sqlite3|log|err)$') { continue }
    $absoluto = Join-Path $raiz $caminho
    if (!(Test-Path -LiteralPath $absoluto -PathType Leaf)) { throw "Arquivo versionado ausente: $caminho" }
    $arquivos += [pscustomobject]@{ Absoluto = $absoluto; Relativo = $rel }
}
if (!$arquivos.Count) { throw 'Nenhum arquivo foi selecionado.' }

Add-Type -AssemblyName System.IO.Compression.FileSystem
if (Test-Path -LiteralPath $Saida) { Remove-Item -LiteralPath $Saida -Force }
$zip = [IO.Compression.ZipFile]::Open($Saida, 'Create')
try {
    $manifestoArquivos = @()
    foreach ($arquivo in $arquivos) {
        $entrada = $zip.CreateEntry(('ia-talk/' + $arquivo.Relativo), [IO.Compression.CompressionLevel]::Optimal)
        $destino = $entrada.Open()
        $origem = $null
        try {
            $origem = [IO.File]::Open($arquivo.Absoluto, 'Open', 'Read', 'Read')
            $origem.CopyTo($destino)
        } finally {
            if ($origem) { $origem.Dispose() }
            $destino.Dispose()
        }
        $hash = (Get-FileHash -LiteralPath $arquivo.Absoluto -Algorithm SHA256).Hash.ToLowerInvariant()
        $manifestoArquivos += [ordered]@{ caminho = $arquivo.Relativo; sha256 = $hash }
    }
    $versao = (Get-Content -LiteralPath (Join-Path $talk 'package-versao.json') -Raw | ConvertFrom-Json).versao
    $manifesto = [ordered]@{ produto = 'IA Talk'; versao = $versao; criado_em = (Get-Date).ToUniversalTime().ToString('o'); arquivos = $manifestoArquivos }
    $bytes = [Text.Encoding]::UTF8.GetBytes(($manifesto | ConvertTo-Json -Depth 5))
    $entradaManifesto = $zip.CreateEntry('ia-talk/_manifesto.json', [IO.Compression.CompressionLevel]::Optimal)
    $stream = $entradaManifesto.Open()
    try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
} catch {
    $zip.Dispose()
    Remove-Item -LiteralPath $Saida -Force -ErrorAction SilentlyContinue
    throw
} finally {
    $zip.Dispose()
}

Write-Host "Pacote isolado do IA Talk criado: $Saida" -ForegroundColor Green
Write-Host "Versão: $versao | Arquivos: $($arquivos.Count)" -ForegroundColor Green
