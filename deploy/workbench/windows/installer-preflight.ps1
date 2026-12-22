param([switch]$Uninstall, [switch]$InstallMissing, [ValidateRange(0,180)][int]$WaitSeconds = 0)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'installer-prerequisite.ps1')
$scratch = $null

# The production detection reads the real runtime list of the system x64 dotnet.
function Get-DesktopRuntimeLines {
    $programs = $env:ProgramW6432
    if (!$programs) { $programs = $env:ProgramFiles }
    $dotnet = Join-Path $programs 'dotnet\dotnet.exe'
    if (!(Test-Path -LiteralPath $dotnet)) { return @() }
    $lines = & $dotnet --list-runtimes
    if ($LASTEXITCODE -ne 0) { throw 'dotnet runtime inspection failed' }
    return @($lines)
}

$detect = { Test-DesktopRuntimeLines (Get-DesktopRuntimeLines) }

# Sources stay pinned to installer-runtimes.json; there is no parameter that can
# point the acquisition at another address or bypass the signature check.
$acquire = {
    . (Join-Path $PSScriptRoot 'installer-download.ps1')
    # Each block runs in its own scope, so publish the pins for the install step.
    $script:pins = $RuntimePins
    $script:scratch = New-RuntimeScratch
    $installer = Join-Path $script:scratch 'windowsdesktop-runtime.exe'
    try { Get-RuntimeDownload $script:pins.dotnet $installer }
    catch { return @{ Status = 'download-failed'; Message = ('Official prerequisite download failed: ' + $_.Exception.Message) } }
    $signature = Get-AuthenticodeSignature -LiteralPath $installer
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation(?:,|$)') {
        return @{ Status = 'verification-failed'; Message = 'Microsoft prerequisite signature invalid' }
    }
    return @{ Status = 'ok'; Path = $installer }
}

$install = {
    param([string]$Installer)
    $log = Join-Path $env:TEMP ('AiMo-dotnet-' + [Guid]::NewGuid().ToString('N') + '.log')
    Write-Output ('Installing official Microsoft Desktop Runtime ' + $script:pins.dotnet.version + '. Log: ' + $log)
    $process = Start-Process -FilePath $Installer -ArgumentList @('/install','/quiet','/norestart','/log',('"'+$log+'"')) -PassThru
    $null = $process.Handle
    if (!$process.WaitForExit(600000)) { return @{ Exited = $false; Log = $log } }
    return @{ Exited = $true; ExitCode = $process.ExitCode; Log = $log }
}

try {
    $deadline = [DateTime]::UtcNow.AddSeconds($WaitSeconds)
    do {
      $busy = Get-CimInstance Win32_Process | Where-Object {
        $_.Name -in @('Rhino.exe','AiMo.Launcher.exe','AiMo.Router.exe','AiMo.Editor.exe') -or
        ($_.Name -eq 'node.exe' -and $_.CommandLine -match 'connector')
      }
      if (!$busy -or [DateTime]::UtcNow -ge $deadline) { break }
      Start-Sleep -Milliseconds 500
    } while ($true)
    if ($busy) { Write-Output 'Applications are still running.'; exit (Get-PrerequisiteExitCode 'busy') }
    if ($Uninstall) { exit 0 }

    $result = Resolve-DotnetPrerequisite -Detect $detect -Acquire $acquire -Install $install -InstallMissing:$InstallMissing
    Write-Output $result.Message
    exit $result.ExitCode
} catch { Write-Output ('Prerequisite error: '+$_.Exception.Message); exit (Get-PrerequisiteExitCode 'detect-failed') }
finally {
    if ($scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction Continue }
}
