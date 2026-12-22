Set-StrictMode -Version Latest
$ErrorActionPreference = "Continue"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

# 本脚本必须与实际产物一致。
#
# 2026-08-28 修正了四处与现状矛盾的检查（曾要求 .NET Framework 4.8、曾接受 Rhino 7、
# 曾找已改名的 lib\AiMoWindows.exe、曾要求把 .gha 手拷进 Grasshopper Libraries）。
#
# 2026-08-30 双产物落地，按目标框架分叉（正是上一版注释里预告的那次改动）：
#   AiMoOutput\net48\  → Rhino 7（.NET Framework 4.8）
#   AiMoOutput\net8\   → Rhino 8（.NET 8 Desktop Runtime）
# 顺带修正：AiMo.Launcher.exe 在**根目录**，不在 lib\（上一版的提示写错了）。
#
# 判据是"装了哪代 Rhino，就检查哪一份产物"——两代都没装才算失败。

function Test-RhinoInstalled([string] $version) {
    foreach ($hive in @("HKCU:", "HKLM:")) {
        try {
            $info = Get-ItemProperty -Path "$hive\Software\McNeel\Rhinoceros\$version\Install" -ErrorAction Stop
            if ($info.Path -and (Test-Path $info.Path)) { return $hive }
        } catch {}
    }
    return $null
}

function Test-Artifacts([string] $folder) {
    $missing = @()
    foreach ($name in @("AiMo.Rhino.rhp", "AiMo.Grasshopper.gha")) {
        $path = Join-Path (Join-Path $scriptDir $folder) $name
        if (-not (Test-Path $path)) { $missing += $path }
    }
    return $missing
}

Write-Host "=== AiMo Prerequisites Check ===" -ForegroundColor Cyan
Write-Host ""

$lanes = @(
    @{ Rhino = "8.0"; Folder = "net8";  Label = "Rhino 8"
       RuntimeName = ".NET 8 Desktop Runtime"
       RuntimeTest = { (& dotnet --list-runtimes 2>$null) -match "Microsoft\.WindowsDesktop\.App 8\." }
       RuntimeHint = "https://dotnet.microsoft.com/download/dotnet/8.0 — 选 .NET Desktop Runtime 8.x（不是基础运行时）" },
    @{ Rhino = "7.0"; Folder = "net48"; Label = "Rhino 7"
       RuntimeName = ".NET Framework 4.8"
       RuntimeTest = { (Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full" -ErrorAction SilentlyContinue).Release -ge 528040 }
       RuntimeHint = "https://dotnet.microsoft.com/download/dotnet-framework/net48" }
)

$anyLaneReady = $false
$problems = @()

foreach ($lane in $lanes) {
    $hive = Test-RhinoInstalled $lane.Rhino
    Write-Host "$($lane.Label) ..." -NoNewline
    if (-not $hive) { Write-Host " 未安装，跳过" -ForegroundColor DarkGray; continue }
    Write-Host " 已安装 ($hive)" -ForegroundColor Green

    $laneOk = $true

    Write-Host "  $($lane.RuntimeName) ..." -NoNewline
    if (& $lane.RuntimeTest) {
        Write-Host " OK" -ForegroundColor Green
    } else {
        Write-Host " 缺失" -ForegroundColor Red
        $problems += "$($lane.Label) 需要 $($lane.RuntimeName)：$($lane.RuntimeHint)"
        $laneOk = $false
    }

    Write-Host "  $($lane.Folder)\ 产物 ..." -NoNewline
    $missing = Test-Artifacts $lane.Folder
    if ($missing.Count -eq 0) {
        Write-Host " OK" -ForegroundColor Green
    } else {
        Write-Host " 不完整" -ForegroundColor Red
        foreach ($m in $missing) { $problems += "缺少 $m" }
        $laneOk = $false
    }

    if ($laneOk) { $anyLaneReady = $true }
}

# 与 TFM 无关的两件：编辑器与 Router 启动器。
Write-Host "lib\AiMo.Editor.exe ..." -NoNewline
if (Test-Path (Join-Path $scriptDir "lib\AiMo.Editor.exe")) {
    Write-Host " OK" -ForegroundColor Green
} else {
    Write-Host " 缺失" -ForegroundColor Red
    $problems += "缺少 lib\AiMo.Editor.exe"
}

Write-Host "AiMo.Launcher.exe ..." -NoNewline
if (Test-Path (Join-Path $scriptDir "AiMo.Launcher.exe")) {
    Write-Host " OK" -ForegroundColor Green
} else {
    Write-Host " 缺失" -ForegroundColor Red
    $problems += "缺少 AiMo.Launcher.exe —— 它是唯一能启动 Router 的组件，agent 通道缺它不可用"
}

Write-Host ""
if ($anyLaneReady -and $problems.Count -eq 0) {
    Write-Host "全部就绪。" -ForegroundColor Green
    Write-Host "下一步：运行 AiMo.Launcher.exe 自动解除安装树内产品文件阻止，然后把**对应版本目录**里的 AiMo.Rhino.rhp 拖进 Rhino" -ForegroundColor Cyan
    Write-Host "        （Rhino 8 用 net8\，Rhino 7 用 net48\）。" -ForegroundColor Cyan
    Write-Host ".gha 与 .rhp 同级即可，Grasshopper 会从 .rhp 所在目录扫到它 —— **不要**另拷进 Libraries。" -ForegroundColor Cyan
} else {
    if (-not $anyLaneReady) { Write-Host "没有任何一代 Rhino 具备可用条件。" -ForegroundColor Red }
    foreach ($p in $problems) { Write-Host "  - $p" -ForegroundColor Red }
}
Write-Host ""
