# AiMoOutput/ — 分发目录

> 本目录**几乎整体被 `.gitignore` 排除**。只有 4 个文件入库：
> `unlock.bat`、`check-prerequisites.ps1`、`lib/RhinoCommon.dll`、`lib/RhinoCommon.XML`（以及本文件）。
> 其余全是构建产物，**新克隆的仓库里这个目录基本是空的** —— 那是正常的，不是坏了。

## 结构

```
AiMoOutput/
  AiMo.Rhino.rhp                 # Rhino 8 插件（AiMo.Rhino 的产物，AssemblyName = AiMo3D）
  AiMo.Rhino.rhp.config
  AiMo3D.xml                 # XML 文档
  AiMo.Grasshopper.gha               # Grasshopper 插件（AiMo.Grasshopper 的产物）
  AiMo.Launcher.exe           # 会话入口：唯一启动 Router 的组件（零第三方依赖）
  AiMo.Common.dll  # 插件侧的契约副本
  Newtonsoft.Json.dll        # 以及 System.* 兼容程序集
  check-prerequisites.ps1    # 前置条件检查            ← 入库
  unlock.bat                 # 解除 Windows 安全阻止    ← 入库
  lib/
    AiMo.Editor.exe      # 桌面编辑器（AiMo.Editor 的产物）
    AiMo.Router.exe          # 常驻 Router
    AiMo.Router.*.dll        # Core / Dispatch / NamedPipes
    AiMo.Compile.dll
    AiMo.Common.dll
    AiMoBridge.dll
    RhinoCommon.dll / .XML   ← 入库
    Microsoft.CodeAnalysis.* / RoslynPad.* / ...   # Roslyn 编辑器依赖
    cs de es fr it ja ko pl pt-BR ru tr zh-Hans zh-Hant/  # 附属资源
    runtimes/
```

## 谁往这里写

| 工程 | 落点 | 路径表达式 |
|---|---|---|
| `AiMo.Rhino`、`AiMo.Grasshopper` | `AiMoOutput/` | 🔴 `$(SolutionDir)AiMoOutput\` |
| `AiMo.Editor` | `AiMoOutput/lib/` | 🔴 `$(SolutionDir)AiMoOutput\lib\` |
| `AiMo.Router` | `AiMoOutput/lib/` | ✅ `$(MSBuildThisFileDirectory)..\AiMoOutput\lib\` |

### 🔴 `$(SolutionDir)` 是陷阱

它**只在经 `.sln` 构建时有定义**。单独 `dotnet build AiMo.Rhino.csproj` 会静默回落成**工程目录**，
产物落进 `AiMo.Rhino/AiMoOutput/` 这种没人加载的地方，**而构建照样报 0 错误**。

`AiMo.Router` 已改用 `$(MSBuildThisFileDirectory)` 修好，另外三个仍未修
（`.gitignore` 里那几条只是在掩盖症状）。
**跨机验证任何单工程改动前，先确认产物真的落在解决方案根的 `AiMoOutput\`。**

### ⚠️ 两个工程写同一个 `lib/`

`AiMo.Editor` 与 `AiMo.Router` 都往 `lib/` 写。同名 dll **后写者赢**，而 MSBuild 按各工程
自己的增量缓存判断"输出已最新"，**看不见别人换掉了文件** —— 版本降级会在增量构建里随机复发、
全量重建又"修好"。2026-07-28 的真机故障即出于此。

现由 `AiMo.Compile.csproj` 钉版 + `ProjectDependencyGuardTests` 两条守卫压住。
**往 `lib/` 加任何 NuGet 包前，先确认两个工程解析到同一版本。**

## 当前目录状态（2026-08-19，han 全量 Release 构建）

✅ **这是一份一致的分发包。** 全部产物同属一次构建，均出自 commit `1dfc4e5`、Release 配置、
在 `han` 上由 .NET SDK 8.0.424 编译，时间戳统一为 2026-08-19 15:42。

逐文件的 SHA-256 与完整构建元数据见 **[`BUILD-RECORD.md`](BUILD-RECORD.md)**（该文件入库，二进制不入库）。

### 已经修好的历史问题

此前这里是**两层不同时间的产物混在一起**：`lib/AiMo.Router*` 系是清退后在 Linux 上重建的，
而 `AiMoWindows.*` 与 `.rhp`/`.gha` 停在 **07-25 清退前**；`lib/AiMoWindows.deps.json`
甚至仍引用已删除的 `AiMo.AI.Abstractions`。现已全部消除：

- 四份 `deps.json`（`AiMo3D` / `AiMo.Grasshopper` / `AiMo.Router` / `AiMo.Editor`）**逐份 grep 验证**，
  均不再引用任何已删工程
- `AiMo.AI.Abstractions.dll`、`AiMoToServer.dll`、`AiMo.Router.Remote.dll` 已随重建消失
- 不再有 aarch64 Linux ELF apphost 混入

### ⚠️ 编辑器可执行文件叫 `AiMo.Editor.exe`

**不是** `AiMoWindows.exe`。`AiMo.Editor.csproj` 的 `AssemblyName` 早已改成 `AiMo.Editor`，
插件侧也是按新名字找的（`AiMo.Rhino/Pipeline/SessionHost.cs:320` 拼的就是
`lib\AiMo.Editor.exe`）。07-25 那份旧产物里的 `AiMoWindows.exe` 是改名前的遗留，
**拿它去对照会误判**。

### 重建这份包

必须在 Windows + .NET 8 SDK 上（**不需要装 Rhino** —— RhinoCommon 走 NuGet 钉版 8.0.23304.9001）：

```powershell
git clean -xfd AiMoOutput     # 清旧产物，入库的 4 个文件会保留
dotnet build AiMo.sln -c Release
```

Linux 做不到：`.rhp` / `.gha` / `AiMo.Editor.exe` 都是 `net8.0-windows`。

## 安装（用户侧）

1. `check-prerequisites.ps1` —— 检查 Windows / .NET 8 Desktop Runtime / Rhino 8 / Python
2. 打开 `AiMo.Launcher.exe` —— 启动器会自动且仅在本安装树内解除产品文件的 Windows 下载阻止；`unlock.bat` 只是兼容转发入口
3. 把 `AiMo.Rhino.rhp` 拖进 Rhino 安装
4. 重启 Rhino，命令行输入 `AiMo`
5. Launcher 保持运行以提供 Agent 链路（编辑器路径不需要它）

**`.gha` 不用手动装。** Grasshopper 已从 `.rhp` 所在目录扫到它 ——
手拷进 GH 的 `Libraries` 会重复加载并弹模态框堵死 UI 线程。

## 插件路径的两处注册表

安装后路径记在 `PlugIn\FileName` 下，**HKCU 和 HKLM 各有一份，HKLM 赢**。
排查"改了插件却没生效"时先看这个。
