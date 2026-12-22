# Decision core for the x64 .NET 8 Desktop Runtime prerequisite (U.1).
# Dot-sourcing performs no detection, download or installation: every side effect
# arrives through an injected script block so the decisions stay testable off Windows.
# Production callers pass the fixed installer-runtimes.json sources; this file
# deliberately offers no way to name a different download or skip a check.

# Exit codes 0/2/3/5/6/7/3010 keep their established meaning for AiMoOutput.nsi and
# installer-transaction.ps1. Only 'present' and 'installed' yield 0, so every other
# outcome stops the caller before any product file is replaced.
$PrerequisiteExitCodes = @{
    'present'             = 0
    'installed'           = 0
    'busy'                = 2
    'missing'             = 3
    'detect-failed'       = 4
    'timeout'             = 5
    'install-failed'      = 6
    'recheck-failed'      = 7
    'download-failed'     = 8
    'verification-failed' = 9
    'restart-required'    = 3010
}

function Get-PrerequisiteExitCode([string]$Status) {
    if (!$PrerequisiteExitCodes.ContainsKey($Status)) { throw ('Unknown prerequisite status: ' + $Status) }
    return $PrerequisiteExitCodes[$Status]
}

<#
Decide whether the x64 .NET 8 Desktop Runtime is usable from the lines that the
system x64 dotnet.exe printed for --list-runtimes. A present directory, the base
Microsoft.NETCore.App runtime and an x86 installation are all rejected: only a
genuine 8.0.x Microsoft.WindowsDesktop.App entry outside Program Files (x86)
counts.
#>
function Test-DesktopRuntimeLines {
    param([string[]]$Lines)
    foreach ($line in @($Lines)) {
        if ($line -notmatch '^Microsoft\.WindowsDesktop\.App 8\.0\.\d+ \[(.+)\]\s*$') { continue }
        if ($Matches[1] -match '(?i)\\Program Files \(x86\)\\') { continue }
        return $true
    }
    return $false
}

<#
Resolve the prerequisite and report one distinguishable outcome.

  -Detect   {} -> [bool]      the runtime is already usable
  -Acquire  {} -> hashtable   @{ Status = 'ok'|'download-failed'|'verification-failed'
                                 Path = <verified installer>; Message = <detail> }
  -Install  {} -> hashtable   @{ Exited = [bool]; ExitCode = [int]; Log = <path> }

Status is one of present, missing, download-failed, verification-failed, timeout,
install-failed, restart-required, recheck-failed, installed or detect-failed. The
vendor exit code and log path survive in the result so the caller can report them.
#>
function Resolve-DotnetPrerequisite {
    param(
        [Parameter(Mandatory=$true)][scriptblock]$Detect,
        [scriptblock]$Acquire,
        [scriptblock]$Install,
        [switch]$InstallMissing
    )
    function Result([string]$status, [string]$message, $vendor, [string]$log) {
        return @{
            Status         = $status
            ExitCode       = (Get-PrerequisiteExitCode $status)
            Message        = $message
            VendorExitCode = $vendor
            Log            = $log
        }
    }

    try { $present = [bool](& $Detect) }
    catch { return (Result 'detect-failed' ('Runtime detection failed: ' + $_.Exception.Message) $null $null) }
    if ($present) { return (Result 'present' 'x64 .NET 8 Desktop Runtime detected; skipping prerequisite installation.' $null $null) }

    if (!$InstallMissing) { return (Result 'missing' 'x64 .NET 8 Desktop Runtime missing.' $null $null) }
    if (!$Acquire -or !$Install) { throw 'Acquire and Install are required to install the missing prerequisite' }

    try { $acquired = & $Acquire }
    catch { return (Result 'download-failed' ('Official prerequisite download failed: ' + $_.Exception.Message) $null $null) }
    if (!$acquired -or !$acquired.Status) { return (Result 'download-failed' 'Official prerequisite download produced no result.' $null $null) }
    if ($acquired.Status -ne 'ok') {
        if ($acquired.Status -notin @('download-failed','verification-failed')) { throw ('Unsupported acquisition status: ' + $acquired.Status) }
        return (Result $acquired.Status $acquired.Message $null $null)
    }

    try { $run = & $Install $acquired.Path }
    catch { return (Result 'install-failed' ('Microsoft prerequisite could not be started: ' + $_.Exception.Message) $null $null) }
    $log = $run.Log

    # A prerequisite installer that has not exited stays untouched: never kill the
    # Microsoft process, retry it, or start a second product installation on top of it.
    if (!$run.Exited) {
        return (Result 'timeout' ('Prerequisite installer has not exited; confirm its outcome before running Setup again. Log: ' + $log) $null $log)
    }

    $code = [int]$run.ExitCode
    if ($code -notin @(0, 3010)) { return (Result 'install-failed' ('Microsoft prerequisite failed: ' + $code + '. Log: ' + $log) $code $log) }

    # 3010 is a successful install that Windows cannot activate until a restart, so it
    # is reported as such without demanding a recheck that can only pass after reboot.
    if ($code -eq 3010) { return (Result 'restart-required' ('Runtime installed; Windows restart required. Log: ' + $log) $code $log) }

    # Exit code 0 alone is not evidence: the runtime has to be observable now.
    try { $verified = [bool](& $Detect) }
    catch { return (Result 'recheck-failed' ('Runtime verification failed: ' + $_.Exception.Message + ' Log: ' + $log) $code $log) }
    if (!$verified) { return (Result 'recheck-failed' ('Runtime verification failed. Log: ' + $log) $code $log) }
    return (Result 'installed' ('Installed the official Microsoft Desktop Runtime. Log: ' + $log) $code $log)
}
