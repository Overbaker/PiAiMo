#!/usr/bin/env bash
# 在本机（Linux/ARM）构建可直接部署到 Windows 的 AiMoOutput。
#
# 为什么需要这个脚本：`dotnet build` 在 Linux 上为 `WinExe`/`Exe` 工程产出的 apphost 是**本机架构的 ELF**
# （本机是 aarch64），不是 Windows PE。三个可执行文件因此不可用：
#   AiMo.Launcher.exe / lib/AiMo.Router.exe / lib/AiMo.Editor.exe
# 而 Router 必须经 AiMo.Launcher.exe 启动（直接起 AiMo.Router.exe 不带 --owner-pid = 无主常驻进程）。
#
# 解法是给这三个工程补一次 `-r win-x64 --self-contained false`，从 RID 子目录取回 .exe。
# **只放在部署脚本里，不写进 csproj** —— Windows 上原生构建本就直接产出 .exe，
# 把 RID 钉进工程文件反而会让那条正常路径多出一层 RID 子目录。
set -euo pipefail

cd "$(dirname "$0")/.."
export PATH="$HOME/.dotnet:$PATH"
CONFIG="${1:-Release}"

echo "==> 清掉陈旧产物（覆盖式部署会把删掉的程序集留在原地，掩盖装载回归）"
git clean -xdfq AiMoOutput/

echo "==> 构建解决方案（$CONFIG）"
dotnet build AiMo.sln -c "$CONFIG" -p:EnableWindowsTargeting=true -v:q --nologo

echo "==> 补 Windows apphost"
# 每项：工程路径|.exe 在 AiMoOutput 里的目标相对路径
for spec in \
  "AiMo.Launcher/AiMo.Launcher.csproj|AiMo.Launcher.exe" \
  "AiMo.Router/AiMo.Router.csproj|lib/AiMo.Router.exe" \
  "AiMo.Editor/AiMo.Editor.csproj|lib/AiMo.Editor.exe"
do
  proj="${spec%%|*}"; dest="${spec##*|}"; name="$(basename "$dest")"
  dotnet build "$proj" -c "$CONFIG" -r win-x64 --self-contained false \
    -p:EnableWindowsTargeting=true -v:q --nologo >/dev/null
  # 三个工程对 AppendRuntimeIdentifierToOutputPath 的设置不一致：
  # AiMo.Router / AiMo.Editor 设了 false，.exe 直接落在目标位置；
  # AiMo.Launcher 没设，落进 win-x64\ 子目录。两种都收。
  if [ ! -f "AiMoOutput/$dest" ] || ! file -b "AiMoOutput/$dest" | grep -q "MS Windows"; then
    src="$(find AiMoOutput -path "*win-x64/$name" -print -quit)"
    [ -n "$src" ] || { echo "!! 没找到 $name 的 win-x64 产物"; exit 1; }
    cp "$src" "AiMoOutput/$dest"
    echo "    $dest  <-  $src"
  else
    echo "    $dest  (工程已就地产出)"
  fi
done

echo "==> 清掉 RID 中间目录与 ELF apphost"
find AiMoOutput -type d -name win-x64 -prune -exec rm -rf {} +
# 按**文件内容**判 ELF，不按「没有扩展名」判。
# 旧写法是 `find ... ! -name "*.*" -delete`，它假设 apphost 文件名不带点 ——
# 而 AiMo.Launcher 的程序集名本来就含点，于是每次构建都在产物根留下一个
# aarch64 Linux ELF。一个 Linux ARM 可执行文件出现在 Windows 部署包里，
# 对企业 EDR 是极强的恶意信号（2026-09-02 windows-test-host 上 SentinelOne 隔离了整批二进制）。
find AiMoOutput -type f -exec sh -c 'file -b "$1" | grep -q "^ELF" && rm -f "$1"' _ {} \;

echo "==> 校验"
# 布局（M3 起）：
#   AiMoOutput/net48/  Rhino 7 用的插件与其依赖，不带 deps.json
#   AiMoOutput/net8/   Rhino 8 用的插件与其依赖
#   AiMoOutput/        AiMo.Launcher.exe（Router 的启动器，与 TFM 无关）
#   AiMoOutput/lib/    进程外件：Router / 编辑器 / 编译期
fail=0
for f in AiMoOutput/AiMo.Launcher.exe AiMoOutput/lib/AiMo.Router.exe AiMoOutput/lib/AiMo.Editor.exe \
         AiMoOutput/net48/AiMo.Rhino.rhp AiMoOutput/net48/AiMo.Grasshopper.gha \
         AiMoOutput/net8/AiMo.Rhino.rhp AiMoOutput/net8/AiMo.Grasshopper.gha; do
  if [ ! -f "$f" ]; then echo "  缺失 $f"; fail=1; continue; fi
  case "$(file -b "$f")" in
    PE32*|*"MS Windows"*|*"PE32+"*) echo "  OK   $f" ;;
    *) echo "  错误架构 $f -> $(file -b "$f")"; fail=1 ;;
  esac
done
# net48 分支不得带 deps.json：它是 .NETCoreApp 的概念，会向装载逻辑错误表达依赖。
if compgen -G "AiMoOutput/net48/*.deps.json" > /dev/null; then
  echo "  net48 分支不该有 deps.json：$(ls AiMoOutput/net48/*.deps.json)"; fail=1
fi
[ "$fail" -eq 0 ] || { echo "校验未通过"; exit 1; }
echo "==> AiMoOutput 已就绪（net48/ 与 net8/ 各一份插件）"
