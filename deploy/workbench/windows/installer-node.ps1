param([Parameter(Mandatory=$true)][string]$Payload, [Parameter(Mandatory=$true)][string]$Existing)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'installer-download.ps1')
$scratch = $null
try {
    $scratch = New-RuntimeScratch
    $node = Join-Path $scratch 'node.exe'
    $old = Join-Path $Existing 'lib\connector\runtime\node.exe'
    # Never inspect a global Node or follow directory junctions to find a reuse source.
    $cursor = [IO.Path]::GetFullPath($old)
    $safe = $true
    while ($cursor) {
        if ((Test-Path -LiteralPath $cursor) -and ((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { $safe = $false; break }
        $cursor = [IO.Path]::GetDirectoryName($cursor)
    }
    if ($safe -and (Test-RuntimeBytes $old $RuntimePins.node)) {
        Copy-Item -LiteralPath $old -Destination $node
        Write-Host 'Reusing the verified product Node runtime; no download needed.'
    } else {
        Get-RuntimeDownload $RuntimePins.node $node
    }
    if (!(Test-RuntimeBytes $node $RuntimePins.node)) { throw 'Staged Node verification failed' }
    $target = Join-Path $Payload 'lib\connector\runtime\node.exe'
    Copy-Item -LiteralPath $node -Destination $target
    if (!(Test-RuntimeBytes $target $RuntimePins.node)) { throw 'Payload Node verification failed' }
    exit 0
} catch { Write-Host ('Node preparation failed: '+$_.Exception.Message); exit 1 }
finally {
    if ($scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction Continue }
}
