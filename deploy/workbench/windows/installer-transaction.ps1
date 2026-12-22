param([Parameter(Mandatory=$true)][string]$Source,
      [Parameter(Mandatory=$true)][string]$Destination,
      [Parameter(Mandatory=$true)][string]$Uninstaller,
      [Parameter(Mandatory=$true)][string]$ReleaseVersion)
$ErrorActionPreference = 'Stop'
$oldMoved = $false
$newMoved = $false
$registryChanges = @()
$staging = $null
$backup = $null
$machine = $null
$installLock = $null
$lockHeld = $false
$shortcutPath = $null
$shortcutBefore = $null
$shortcutChanged = $false
function SetRegisteredValue([string]$Path, [string]$Name, [string]$Value) {
    $key = $machine.CreateSubKey($Path)
    try {
        $previous = $key.GetValue($Name, $null)
        $script:registryChanges += @{ Path=$Path; Name=$Name; Value=$previous; Kind=if ($null -ne $previous) { $key.GetValueKind($Name) } else { $null } }
        $key.SetValue($Name,$Value,[Microsoft.Win32.RegistryValueKind]::String)
    } finally { $key.Dispose() }
}
function CheckPath([string]$Path) {
    $cursor = [IO.Path]::GetFullPath($Path)
    while ($cursor) {
        if (Test-Path -LiteralPath $cursor) {
            if ((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Redirected path' }
        }
        $cursor = [IO.Path]::GetDirectoryName($cursor)
    }
}
function ValidateTree([string]$Root) {
    CheckPath $Root
    $expected = @{}
    foreach ($line in Get-Content -LiteralPath (Join-Path $Root 'SHA256SUMS')) {
        if ($line -notmatch '^([a-f0-9]{64})  (.+)$') { throw 'Invalid manifest' }
        $hash = $Matches[1]; $name = $Matches[2]
        if ($name -match '[:\\"\x00-\x1f]' -or $name.StartsWith('/') -or
            @($name.Split('/') | Where-Object { !$_ -or $_ -eq '.' -or $_ -eq '..' -or $_ -match '[. ]$' }).Count) { throw 'Invalid path' }
        if ($expected.ContainsKey($name)) { throw 'Duplicate path' }
        $expected[$name] = $hash
    }
    $queue = New-Object 'System.Collections.Generic.Queue[string]'
    $queue.Enqueue($Root)
    $count = 0
    while ($queue.Count) {
        foreach ($item in Get-ChildItem -LiteralPath $queue.Dequeue() -Force) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Payload link' }
            if ($item.PSIsContainer) { $queue.Enqueue($item.FullName); continue }
            $name = $item.FullName.Substring($Root.TrimEnd('\').Length + 1).Replace('\','/')
            if ($name -eq 'SHA256SUMS') { continue }
            if (!$expected.ContainsKey($name) -or (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash -ne $expected[$name]) { throw 'Payload mismatch' }
            $count++
        }
    }
    if ($count -ne $expected.Count) { throw 'Missing payload files' }
}
try {
    if ($ReleaseVersion -notmatch '^\d{1,9}\.\d{1,9}\.\d{1,9}\.\d{1,9}$') { throw 'Invalid release version' }
    $installLock = New-Object System.Threading.Mutex($false, 'Global\AiMoOutput.Installation')
    try { $lockHeld = $installLock.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $lockHeld = $true }
    if (!$lockHeld) { throw 'Another installer is active' }
    $Destination = [IO.Path]::GetFullPath($Destination).TrimEnd('\')
    $Source = [IO.Path]::GetFullPath($Source).TrimEnd('\')
    if ([IO.Path]::GetFileName($Destination) -ne 'AiMoOutput') { throw 'Installation directory must be named AiMoOutput' }
    CheckPath $Destination
    ValidateTree $Source
    if (Test-Path -LiteralPath $Destination) {
        if (!(Test-Path -LiteralPath (Join-Path $Destination 'AiMo.Launcher.exe'))) { throw 'Unrecognized existing directory' }
    }
    & "$PSHOME\powershell.exe" -NoProfile -NonInteractive -File "$PSScriptRoot\installer-preflight.ps1"
    if ($LASTEXITCODE -ne 0) { throw 'Preflight failed' }
    $suffix = [Guid]::NewGuid().ToString('N')
    $staging = $Destination + '.staging-' + $suffix
    $backup = $Destination + '.backup-' + $suffix
    New-Item -ItemType Directory -Path $staging | Out-Null
    foreach ($item in Get-ChildItem -LiteralPath $Source -Force) { Copy-Item -LiteralPath $item.FullName -Destination $staging -Recurse -Force }
    ValidateTree $staging
    Copy-Item -LiteralPath $Uninstaller -Destination (Join-Path $staging 'Uninstall.exe')
    [IO.File]::WriteAllText((Join-Path $staging 'installed-release.txt'),$ReleaseVersion)
    if (Test-Path -LiteralPath "$PSScriptRoot\update-public.pem") {
        Copy-Item -LiteralPath "$PSScriptRoot\update-public.pem" -Destination (Join-Path $staging 'update-public.pem')
    }
    & "$PSHOME\powershell.exe" -NoProfile -NonInteractive -File "$PSScriptRoot\installer-unblock.ps1" -Root $staging
    if ($LASTEXITCODE -ne 0) { throw 'Permission preparation failed' }
    if (Test-Path -LiteralPath $Destination) { Move-Item -LiteralPath $Destination -Destination $backup; $oldMoved = $true }
    Move-Item -LiteralPath $staging -Destination $Destination; $newMoved = $true
    $machine = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine','Registry64')
    foreach ($version in @('7','8')) {
        $install = $machine.OpenSubKey("Software\McNeel\Rhinoceros\$version.0\Install")
        if (!$install) { continue }
        $install.Dispose()
        $path = "Software\McNeel\Rhinoceros\$version.0\Plug-ins\38d7b5db-b410-4490-b7b3-6bd7c21dfd0a"
        $lane = if ($version -eq '7') { 'net48' } else { 'net8' }
        SetRegisteredValue $path 'Name' 'AiMo'
        SetRegisteredValue $path 'FileName' (Join-Path $Destination "$lane\AiMo.Rhino.rhp")
    }
    SetRegisteredValue 'Software\AiMoOutput' 'InstallDir' $Destination
    $uninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\AiMoOutput'
    SetRegisteredValue $uninstallKey 'DisplayName' 'AiMoOutput'
    SetRegisteredValue $uninstallKey 'DisplayVersion' $ReleaseVersion
    SetRegisteredValue $uninstallKey 'UninstallString' ('"' + (Join-Path $Destination 'Uninstall.exe') + '"')
    SetRegisteredValue $uninstallKey 'DisplayIcon' (Join-Path $Destination 'AiMo.Launcher.exe')
    $menu = Join-Path ([Environment]::GetFolderPath('CommonPrograms')) 'AiMo'
    New-Item -ItemType Directory -Path $menu -Force | Out-Null
    $shortcutPath = Join-Path $menu 'AiMo.lnk'
    CheckPath $shortcutPath
    if (Test-Path -LiteralPath $shortcutPath) { $shortcutBefore = [IO.File]::ReadAllBytes($shortcutPath) }
    $shortcutChanged = $true
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($shortcutPath)
    $shortcut.TargetPath = Join-Path $Destination 'AiMo.Launcher.exe'
    $shortcut.WorkingDirectory = $Destination
    $shortcut.Save()
    Write-Output 'Product files and Rhino registration installed. Previous installation retained beside the product directory.'
    exit 0
} catch {
    try {
        if ($shortcutChanged) {
            if ($null -ne $shortcutBefore) { [IO.File]::WriteAllBytes($shortcutPath,$shortcutBefore) }
            else { Remove-Item -LiteralPath $shortcutPath -ErrorAction SilentlyContinue }
        }
        foreach ($change in $registryChanges) {
            $key = $machine.CreateSubKey($change.Path)
            if ($null -eq $change.Value) { $key.DeleteValue($change.Name,$false) }
            else { $key.SetValue($change.Name,$change.Value,$change.Kind) }
            $key.Dispose()
        }
        if ($newMoved) { Move-Item -LiteralPath $Destination -Destination ($Destination + '.failed-' + [Guid]::NewGuid().ToString('N')) }
        if ($oldMoved) { Move-Item -LiteralPath $backup -Destination $Destination }
        Write-Output 'Installation failed; previous product restored when present.'
    } catch { Write-Output 'Installation failed; automatic recovery incomplete. Keep backup and failed directories for recovery.' }
    exit 1
} finally {
    if ($machine) { $machine.Dispose() }
    if ($lockHeld) { $installLock.ReleaseMutex() }
    if ($installLock) { $installLock.Dispose() }
}
