# Operator-only LOCAL WINDOWS smoke test, NOT Rhino acceptance. Never called by adapter.
param([Parameter(Mandatory=$true)][string]$OwnedWorkRoot)
$ErrorActionPreference='Stop'
if($env:OS -ne 'Windows_NT'){throw 'Windows required; no simulated success'}
$source=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'namespace-pins.cs.in') -Raw
Add-Type -TypeDefinition $source -Language CSharp
$testRoot=Join-Path $OwnedWorkRoot ('namespace-test-'+[Guid]::NewGuid().ToString())
[IO.Directory]::CreateDirectory($testRoot)|Out-Null
$parent=Join-Path $testRoot 'parent';$child=Join-Path $parent 'child'
[IO.Directory]::CreateDirectory($child)|Out-Null
$file=Join-Path $child 'template.bin';[IO.File]::WriteAllBytes($file,[byte[]](1,2,3))
$pins=[NamespacePins]::new();$read=$null
try {
 $read=$pins.OpenRead($file);$pins.VerifyAll()
 $renameBlocked=$false
 try {[IO.Directory]::Move($parent,(Join-Path $testRoot 'renamed'))} catch [IO.IOException] {$renameBlocked=$true}
 if(!$renameBlocked){throw 'Pinned ancestor rename unexpectedly succeeded'}
 $writeBlocked=$false
 try {[IO.File]::WriteAllBytes($file,[byte[]](4))} catch [IO.IOException] {$writeBlocked=$true}
 if(!$writeBlocked){throw 'Pinned leaf write unexpectedly succeeded'}
 $pins.VerifyAll()
} finally {if($null -ne $read){$read.Dispose()};$pins.Dispose()}
$target=Join-Path $testRoot 'target';[IO.Directory]::CreateDirectory($target)|Out-Null
$link=Join-Path $testRoot 'junction'
New-Item -ItemType Junction -Path $link -Target $target|Out-Null
$denied=$false;$pins=[NamespacePins]::new()
try {try {$pins.Directory($link)} catch [IO.IOException] {$denied=$true}} finally {$pins.Dispose()}
if(!$denied){throw 'Junction unexpectedly admitted'}
# Evidence stays in the freshly allocated testRoot; root alone owns cleanup.
@{testRoot=$testRoot;ancestorRenameBlocked=$renameBlocked;leafWriteBlocked=$writeBlocked;junctionRejected=$denied;nativeRhinoExecuted=$false}|ConvertTo-Json
