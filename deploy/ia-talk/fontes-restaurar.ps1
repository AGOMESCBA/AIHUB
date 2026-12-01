function Restaurar-FontesIaTalk {
    param([string]$Talk, [string]$Fontes, [string]$Manifesto, [string]$Quarentena)
    $raiz = [IO.Path]::GetFullPath($Talk).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    if (!(Test-Path -LiteralPath $Fontes -PathType Leaf)) { throw 'Backup de fontes não encontrado.' }
    if (!(Test-Path -LiteralPath $Manifesto -PathType Leaf)) { throw 'Manifesto da release não encontrado no backup.' }
    $itens = (Get-Content -LiteralPath $Manifesto -Raw | ConvertFrom-Json).arquivos
    $zip = [IO.Compression.ZipFile]::OpenRead($Fontes)
    try {
        $anteriores = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        foreach ($entrada in $zip.Entries) { [void]$anteriores.Add($entrada.FullName.Replace([char]92, [char]47)) }
    } finally { $zip.Dispose() }
    foreach ($item in $itens) {
        $rel = ([string]$item.caminho).Replace([char]92, [char]47)
        if ($rel -notmatch '^[A-Za-z0-9_. /-]+$' -or $rel -match '(^|/)\.\.(/|$)' -or $rel -match '^data(/|$)') { throw "Caminho inválido no manifesto: $rel" }
        $alvo = [IO.Path]::GetFullPath((Join-Path $Talk $rel))
        if (!$alvo.StartsWith($raiz, [StringComparison]::OrdinalIgnoreCase)) { throw "Caminho fora do IA Talk: $rel" }
        if (!$anteriores.Contains($rel) -and (Test-Path -LiteralPath $alvo -PathType Leaf)) {
            $destino = [IO.Path]::GetFullPath((Join-Path $Quarentena $rel))
            $raizQuarentena = [IO.Path]::GetFullPath($Quarentena).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
            if (!$destino.StartsWith($raizQuarentena, [StringComparison]::OrdinalIgnoreCase)) { throw "Caminho fora da quarentena: $rel" }
            New-Item -ItemType Directory -Path (Split-Path -Parent $destino) -Force | Out-Null
            Move-Item -LiteralPath $alvo -Destination $destino -Force
        }
    }
    Expand-Archive -LiteralPath $Fontes -DestinationPath $Talk -Force
}
