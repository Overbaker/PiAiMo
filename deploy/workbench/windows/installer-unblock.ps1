param([Parameter(Mandatory=$true)][string]$Root)
$ErrorActionPreference = 'Stop'
try {
    $base = Get-Item -LiteralPath $Root -Force
    if (!$base.PSIsContainer -or ($base.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid root' }
    # Apply only to the product tree. User credentials and journals live elsewhere.
    $acl = New-Object System.Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true, $false)
    $administrators = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')
    $acl.SetOwner($administrators)
    foreach ($entry in @(@('S-1-5-18','FullControl'), @('S-1-5-32-544','FullControl'), @('S-1-5-32-545','ReadAndExecute'))) {
        $identity = New-Object System.Security.Principal.SecurityIdentifier($entry[0])
        $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($identity,$entry[1],'ContainerInherit,ObjectInherit','None','Allow')
        $acl.AddAccessRule($rule)
    }
    # Inspect every descendant before changing ACLs; do not traverse links.
    function CheckTree([string]$Directory) {
        foreach ($item in Get-ChildItem -LiteralPath $Directory -Force) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Redirected installation entry' }
            if ($item.PSIsContainer) { CheckTree $item.FullName }
        }
    }
    CheckTree $base.FullName
    Set-Acl -LiteralPath $base.FullName -AclObject $acl
    function UnlockTree([string]$Directory) {
        foreach ($item in Get-ChildItem -LiteralPath $Directory -Force) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Redirected installation entry' }
            if ($item.PSIsContainer) { UnlockTree $item.FullName }
            else { Unblock-File -LiteralPath $item.FullName }
        }
    }
    UnlockTree $base.FullName
    exit 0
} catch { Write-Output 'Unable to configure installation permissions or unblock files.'; exit 1 }
