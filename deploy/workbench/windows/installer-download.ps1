# Shared by the elevated setup scripts; no download or install happens on import.
$RuntimePins = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'installer-runtimes.json') -Raw | ConvertFrom-Json

function New-RuntimeScratch {
    $acl = New-Object Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($sid in @('S-1-5-18','S-1-5-32-544')) {
        $identity = New-Object Security.Principal.SecurityIdentifier($sid)
        $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule(
            $identity, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
    }
    $path = Join-Path ([IO.Path]::GetTempPath()) ('AiMo-runtime-'+[Guid]::NewGuid().ToString('N'))
    # Windows PowerShell/.NET Framework creates the directory with its ACL atomically.
    [IO.Directory]::CreateDirectory($path, $acl) | Out-Null
    return $path
}

function Test-RuntimeBytes([string]$Path, $Pin) {
    if (!(Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    $item = Get-Item -LiteralPath $Path -Force
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -ne $Pin.size) { return $false }
    return (Get-FileHash -LiteralPath $Path -Algorithm $Pin.algorithm).Hash -eq $Pin.hash
}

function Get-RuntimeDownload($Pin, [string]$Destination) {
    $uri = [Uri]$Pin.url
    if ($uri.Scheme -ne 'https' -or $uri.Host -notin @('nodejs.org','builds.dotnet.microsoft.com') -or
        !$uri.IsDefaultPort -or $uri.UserInfo -or $uri.Query -or $uri.Fragment) { throw 'Runtime URL is not an approved official HTTPS address' }
    Add-Type -AssemblyName System.Net.Http
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        $handler = New-Object Net.Http.HttpClientHandler
        $handler.AllowAutoRedirect = $false
        $client = New-Object Net.Http.HttpClient($handler)
        $client.Timeout = [TimeSpan]::FromSeconds(180)
        $client.MaxResponseContentBufferSize = [long]$Pin.size
        $response = $null
        try {
            Write-Host ("Downloading {0} {1}, attempt {2}/3 (180 second limit)..." -f $uri.Host,$Pin.version,$attempt)
            # ResponseContentRead keeps the whole transfer inside HttpClient.Timeout
            # and MaxResponseContentBufferSize, including chunked responses.
            $response = $client.GetAsync($uri).GetAwaiter().GetResult()
            if ([int]$response.StatusCode -ne 200) { throw ('Unexpected HTTP status '+[int]$response.StatusCode) }
            $bytes = $response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
            if ($bytes.LongLength -ne $Pin.size) { throw 'Runtime download size mismatch' }
            [IO.File]::WriteAllBytes($Destination, $bytes)
            if (!(Test-RuntimeBytes $Destination $Pin)) { throw 'Runtime download hash mismatch' }
            Write-Host ('Download verified: '+$Pin.version+' ('+$Pin.size+' bytes).')
            return
        } catch {
            if (Test-Path -LiteralPath $Destination) { Remove-Item -LiteralPath $Destination -Force }
            Write-Host ('Download failed: '+$_.Exception.Message)
            if ($attempt -eq 3) { throw ('Official runtime download failed after 3 attempts. Check network/proxy access to '+$uri.Host+' and run Setup again.') }
            Start-Sleep -Seconds (2 * $attempt)
        } finally {
            if ($response) { $response.Dispose() }
            $client.Dispose()
            $handler.Dispose()
        }
    }
}
