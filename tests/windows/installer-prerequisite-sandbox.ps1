# U.2 real acquisition/install probe. Intended ONLY for a disposable Windows Sandbox.
# No ExecutionPolicy change, dependency removal, host installation or device login.
param([string]$OutputRoot = 'C:\AiMoResults')
$ErrorActionPreference = 'Stop'
if ($env:USERNAME -ne 'WDAGUtilityAccount' -or
    (Get-CimInstance Win32_ComputerSystem).Model -ne 'Virtual Machine' -or
    !(Test-Path -LiteralPath 'C:\AiMoInput\deploy\workbench\windows\installer-preflight.ps1')) {
    throw 'This probe only runs inside the prepared disposable Windows Sandbox.'
}
$report = [ordered]@{
    startedUtc = [DateTime]::UtcNow.ToString('o')
    environment = 'Windows Sandbox'
    powershell = $PSVersionTable.PSVersion.ToString()
    status = 'started'
    prerequisiteExitCode = $null
    repeatExitCode = $null
    beforeRuntimes = @()
    afterRuntimes = @()
    productTreeCreated = $false
}
function Save-Report {
    [IO.File]::WriteAllText((Join-Path $OutputRoot 'sandbox-result.json'), ($report | ConvertTo-Json -Depth 5))
}
function Runtime-Lines {
    $exe = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'dotnet\dotnet.exe'
    if (!(Test-Path -LiteralPath $exe)) { return @() }
    $lines = & $exe --list-runtimes
    if ($LASTEXITCODE -ne 0) { throw 'Native runtime inspection failed' }
    return @($lines)
}
try {
    Save-Report
    $report.beforeRuntimes = @(Runtime-Lines)
    if (@($report.beforeRuntimes | Where-Object { $_ -match '^Microsoft.WindowsDesktop.App 8\.0\.' }).Count) {
        throw 'Sandbox is not a missing-Desktop-Runtime environment; no uninstall is permitted.'
    }
    $product = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'AiMoOutput'
    if (Test-Path -LiteralPath $product) { throw 'Unexpected existing product in Sandbox' }
    # Execute the actual production scripts from read-only mapped source.
    $entry = 'C:\AiMoInput\deploy\workbench\windows\installer-preflight.ps1'
    $ps = Join-Path $PSHOME 'powershell.exe'
    $report.status = 'installing-prerequisite'; Save-Report
    $p = Start-Process -FilePath $ps -ArgumentList @('-NoProfile','-NonInteractive','-File',$entry,'-InstallMissing') -PassThru `
        -RedirectStandardOutput (Join-Path $OutputRoot 'preflight.stdout.txt') `
        -RedirectStandardError (Join-Path $OutputRoot 'preflight.stderr.txt')
    $null = $p.Handle
    if (!$p.WaitForExit(1200000)) { throw 'Observation timed out; inspect Sandbox process before retrying.' }
    $report.prerequisiteExitCode = $p.ExitCode
    $report.afterRuntimes = @(Runtime-Lines)
    $report.productTreeCreated = Test-Path -LiteralPath $product
    if ($report.productTreeCreated) { throw 'Prerequisite unexpectedly created the product tree' }
    if ($p.ExitCode -eq 3010) {
        $report.status = 'restart-required-unverified'
    } elseif ($p.ExitCode -ne 0) {
        throw ('Production prerequisite failed: ' + $p.ExitCode)
    } else {
        if (!@($report.afterRuntimes | Where-Object { $_ -match '^Microsoft.WindowsDesktop.App 8\.0\.' }).Count) {
            throw 'Successful exit without a native Desktop Runtime entry'
        }
        $p = Start-Process -FilePath $ps -ArgumentList @('-NoProfile','-NonInteractive','-File',$entry,'-InstallMissing') -PassThru `
            -RedirectStandardOutput (Join-Path $OutputRoot 'repeat.stdout.txt') `
            -RedirectStandardError (Join-Path $OutputRoot 'repeat.stderr.txt')
        $null = $p.Handle
        if (!$p.WaitForExit(30000)) { throw 'Repeated prerequisite check did not exit' }
        $report.repeatExitCode = $p.ExitCode
        if ($p.ExitCode -ne 0) { throw 'Repeated prerequisite check failed' }
        $report.status = 'passed-missing-runtime-and-repeat'
    }
} catch {
    $report.status = 'failed'
    $report.error = $_.Exception.Message
} finally {
    $report.finishedUtc = [DateTime]::UtcNow.ToString('o')
    Save-Report
    # Only vendor logs from this fresh disposable environment; never profile data.
    foreach ($file in Get-ChildItem -LiteralPath $env:TEMP -Filter 'AiMo-dotnet-*.log' -File -ErrorAction SilentlyContinue) {
        Copy-Item -LiteralPath $file.FullName -Destination $OutputRoot
    }
}
if ($report.status -ne 'passed-missing-runtime-and-repeat') { exit 1 }
