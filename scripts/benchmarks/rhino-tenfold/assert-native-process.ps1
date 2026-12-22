# Preparation-only host assertion fragment: no router invocation, no document switching.
# NOT a complete dispatcher. Never infer Rhino document identity from its process alone.
param([Parameter(Mandatory=$true)][string]$ProfilePath,[Parameter(Mandatory=$true)][string]$ExpectedProfileFileSha256)
$ErrorActionPreference='Stop'
if($ExpectedProfileFileSha256 -notmatch '^[a-fA-F0-9]{64}$'){throw 'Frozen profile file hash required'}
if((Get-FileHash -LiteralPath $ProfilePath -Algorithm SHA256).Hash -ne $ExpectedProfileFileSha256){throw 'Profile file changed'}
$p=Get-Content -LiteralPath $ProfilePath -Raw|ConvertFrom-Json
if([int]$p.pid -eq 15520){throw 'Protected production process'}
$process=Get-Process -Id ([int]$p.pid) -ErrorAction Stop
$expectedStart=[DateTimeOffset]::Parse([string]$p.processStartUtc).UtcDateTime
if($process.StartTime.ToUniversalTime().Ticks -ne $expectedStart.Ticks){throw 'Rhino process start mismatch'}
$cim=Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId = '+[int]$p.pid)
$owner=Invoke-CimMethod -InputObject $cim -MethodName GetOwnerSid
if($owner.ReturnValue -ne 0 -or $owner.Sid -ne $p.ownerSid){throw 'Rhino process owner mismatch'}
if($process.ProcessName -ne 'Rhino'){throw 'Unexpected process image'}
foreach($entry in @(@($p.clientPath,$p.clientSha256),@($p.nodePath,$p.nodeSha256),@($p.templatePath,$p.templateSha256))){
 if((Get-FileHash -LiteralPath $entry[0] -Algorithm SHA256).Hash -ne $entry[1]){throw 'Frozen dependency changed'}
}
# Inspect every existing ancestor; lexical containment alone does not stop junctions.
$cursor=[IO.DirectoryInfo]::new([string]$p.ownedOutputRoot)
while($null -ne $cursor){
 if(!$cursor.Exists){throw 'Owned output root and ancestors must already exist'}
 if(($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'Reparse point in output path'}
 $cursor=$cursor.Parent
}
# Intentionally no output attestation and no success authorization token: owner ACL,
# frozen lease, target host/doc/generation and host-side new_document safety remain unverified.
throw 'PROCESS_ONLY_CHECK: dispatcher/document authority gate not implemented; dispatch forbidden'
