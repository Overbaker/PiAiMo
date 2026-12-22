param([int]$TimeoutSeconds = 180)
$ErrorActionPreference = 'Stop'
$base = $PSScriptRoot
$runId = (Get-Content -LiteralPath (Join-Path $base 'RUN-ID') -Raw).Trim()
if ($runId -notmatch '^[0-9a-f-]{36}$' -or (Split-Path $base -Leaf) -ne ('aimo-connector-platform-' + $runId)) { throw 'Unexpected task directory identity.' }
foreach ($line in Get-Content -LiteralPath (Join-Path $base 'SHA256SUMS')) {
    if ($line -notmatch '^([0-9a-f]{64})  ([A-Za-z0-9._-]+)$') { throw 'Invalid package manifest line.' }
    $expected = $Matches[1]
    $name = $Matches[2]
    if ((Get-FileHash -LiteralPath (Join-Path $base $name) -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected) { throw ('Package hash mismatch: ' + $name) }
}
$results = Join-Path $base 'results'
$fixtures = Join-Path $base 'fixtures'
if ((Test-Path -LiteralPath $results) -or (Test-Path -LiteralPath $fixtures)) { throw 'This package has already been started; no automatic rerun.' }
New-Item -ItemType Directory -Path $results | Out-Null
New-Item -ItemType Directory -Path $fixtures | Out-Null
[IO.File]::WriteAllText((Join-Path $fixtures '.platform-owned'), $runId)
$env:TEMP = $fixtures
$env:TMP = $fixtures
$env:AIMO_PLATFORM_FIXTURES = $fixtures
$env:AIMO_PLATFORM_RUN_ID = $runId
$env:AIMO_PLATFORM_SECURITY_LIBRARY = Join-Path $base 'security-library.mjs'
$env:AIMO_PLATFORM_NETWORK_REPORT = Join-Path $results 'network'
$env:WS_NO_BUFFER_UTIL = '1'
$env:WS_NO_UTF_8_VALIDATE = '1'
$env:NODE_OPTIONS = '--max-old-space-size=192 --require=' + (Join-Path $base 'network-guard.cjs')
$node = (Get-Command node.exe -ErrorAction Stop).Source
$startUtc = [DateTime]::UtcNow.ToString('o')
$p = Start-Process -FilePath $node -ArgumentList @('--test','--test-concurrency=1','--test-timeout=150000','--test-reporter=tap',(Join-Path $base 'driver.test.mjs')) -WorkingDirectory $base -NoNewWindow -PassThru -RedirectStandardOutput (Join-Path $results 'stdout.tap') -RedirectStandardError (Join-Path $results 'stderr.txt')
$null = $p.Handle
$identity = [ordered]@{ runId=$runId; machineAlias='windows-test-host'; startedUtc=$startUtc; supervisorPid=$PID; childPid=$p.Id; childStartUtc=$p.StartTime.ToUniversalTime().ToString('o'); nodeFileVersion=(Get-Item -LiteralPath $node).VersionInfo.ProductVersion; commandCategory='isolated-connector-platform-tests'; hostCallsAllowed=$false; maxWaitSeconds=$TimeoutSeconds }
$identity | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $results 'running.json') -Encoding ASCII
$exited = $p.WaitForExit($TimeoutSeconds * 1000)
if ($exited) { $p.WaitForExit() }
$result = [ordered]@{ runId=$runId; machineAlias='windows-test-host'; state=$(if($exited){'exited'}else{'timeout'}); startedUtc=$startUtc; finishedUtc=[DateTime]::UtcNow.ToString('o'); childPid=$p.Id; childStartUtc=$identity.childStartUtc; childMayBeAlive=(-not $exited); exitCode=$(if($exited){$p.ExitCode}else{$null}); nodeFileVersion=$identity.nodeFileVersion; fixtureCleanup='not-attempted'; outputFiles=@() }
if ($exited) {
    if ((Get-Content -LiteralPath (Join-Path $fixtures '.platform-owned') -Raw) -ne $runId) { throw 'Fixture identity changed; do not clean.' }
    try { Remove-Item -LiteralPath $fixtures -Recurse -Force; $result.fixtureCleanup='exact-owned-fixtures-removed' }
    catch { $result.fixtureCleanup='failed-retained' }
}
foreach ($file in Get-ChildItem -LiteralPath $results -File) {
    $result.outputFiles += @{ name=$file.Name; bytes=$file.Length; sha256=(Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
}
$result | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $results 'result.json.tmp') -Encoding ASCII
Move-Item -LiteralPath (Join-Path $results 'result.json.tmp') -Destination (Join-Path $results 'result.json')
if (-not $exited) { exit 75 }
exit $p.ExitCode
