# AIMO 完整架构图

> 基于仓库现状整理，更新日期：**2026-08-19**（原稿 2026-08-07 经 codex + gemini 双模型交叉审查并逐条回代码核实；
> 本次按 openspec change `aimo-legacy-purge-and-broker-retirement` 的实际删除结果同步）。
> 实线表示当前编译进产物的主路径，虚线表示遗留、未接线或规划中的路径。
>
> **2026-08-07 修订**：补录 `AiMo.GhArchive`（离线归档解析，第 5 个测试工程随之进入 sln）；
> 协议版本由 v2 更正为 v3；工程数由 16（12+4）更正为 18（13+5）。
>
> **2026-08-27 修订**：🔴 **`AiMo.Launcher` 未被删除,本文此前三处说它已删是错的**。
> 它随 openspec change `aimo-launcher-local-restore`(已归档)恢复为**本地会话入口**,
> 现在是**唯一能正确起 Router 的组件** —— 直接起 `AiMo.Router.exe` 不带 `--owner-pid`
> 会得到一个无主常驻进程。本文第 38 行的架构图与第 119 行的职责表一直是对的,
> 是那三条删除说明没跟着更新。工程数据此更正为 **17**(不含 `Client` / `Solution Items`
> 两个解决方案文件夹)。
>
> **2026-08-19 修订**：`AiMoToServer` / `AiMoLinux` / `AiMo.AI.Abstractions` 已删除（业务语义转为需求说明书）；
> broker 远程链路（`AiMoBroker` / `AiMo.Router.Remote`）已退役删除；
> `RhpCompile`、`SkillRunApplicationService`、Loop 功能一并清退。
> 删除内容可由 tag `archive/broker-2026-08-19` 取回。
>
> 原 2026-08-07 稿的第 9 节两处更正：**删去**两条已经修好却仍被当作现存缺口的条目
> （Rhino 建会话丢 `Scope` —— `ControlPipeServer.cs:193` 已传 `frame.Scope`；
> GH componentless 会话不写绑定 —— `SessionHost.cs:194` 已 `BindSession`，即缺陷 11.3）；
> **补上**两条同样在代码中定位过、此前从未记录的缺口（无组件执行不校验冻结目标、`CancelRun` 超车丢失）。
> 只删不补会让这份清单反向失真。
>
> **2026-08-19 二次修订（本次）**：全部数字改为**当日在 Linux 上实测**而非估算 ——
> 测试用例 967 → **965**（458+64+137+214+92，其中 `RouterBaselineReplayTests` 1 条跳过）；
> 首次记入 operation 注册数（Rhino **43** + GH **32** = **75**，由源码枚举而非清单抄录）；
> 新增第 10 节「文档地图」与第 2.3 节「分发目录的真实状态」。
> 同时清掉了 `AiMoOutput/lib/` 里三个已删工程的孤儿产物与两个 Linux ELF apphost。

## 1. 系统全景

### 1.0 先分清两条路径

理解本仓库最大的障碍是把这两条路混为一谈。它们**共享协议与编译核，但传输入口各是各的**，
且**技能从不调用编辑器**。

```mermaid
flowchart LR
    subgraph AGENT["Agent 路径 —— 无窗口"]
      direction LR
      LAU["AiMo.Launcher.exe<br/>用户打开的会话入口"] -.->|"起进程 · --owner-pid=自己"| RTR
      PY["aimo_router_client.py"] -->|"第一跳<br/>命名管道 v3 · 有 ACL"| RTR["AiMo.Router<br/>常驻 · 每用户单例"]
      RTR -->|"第二跳<br/>控制管道 + 会话执行管道"| HOST["Rhino / Grasshopper 宿主"]
    end

    subgraph EDITOR["编辑器路径 —— 有窗口"]
      direction LR
      CMD["Rhino 命令 AiMo<br/>/ GH 组件"] -->|"起 Pipeline Server<br/>一对一拉起"| EXE["AiMo.Editor.exe<br/>编辑 + Roslyn 编译"]
      EXE -->|"回传 DLL 路径"| CMD
    end

    AGENT -.->|"共享 AiMo.Common 协议<br/>+ AiMo.Compile 编译核"| EDITOR
```

| | Agent 路径 | 编辑器路径 |
|---|---|---|
| 谁发起 | 技能 / AI Agent | 用户在 Rhino/GH 里敲 `AiMo` |
| 有无窗口 | 无 | 有 |
| 经不经 `AiMo.Editor.exe` | **不经** | 就是它 |
| 传输 | 两跳命名管道（v3，第一跳有 ACL） | 传统 Pipeline（**无 ACL**） |
| 结果形态 | 结构化 `ExecutionReport` | 窗口里的 Print / 错误事件 |
| 含 AI / 联网 | 否 | **否**（源码已删，见下） |

### 1.1 全景

```mermaid
flowchart LR
    U[用户 / AI Agent]
    WPF[AiMo.Editor<br/>交互式代码编辑器]
    SK[skills/aimo*<br/>Agent 技能 + Python 客户端]
    R[AiMo.Router<br/>常驻路由进程]
    RC[AiMo.Router.Core<br/>编排 / 幂等 / 生命周期 / Composer]
    NP[AiMo.Router.NamedPipes<br/>第一跳服务端 + 第二跳宿主传输]
    CC[AiMo.Common<br/>共享协议与 DTO]
    RT[AiMo.Compile<br/>Roslyn 编译 + 控制/执行管道客户端]
    RH[AiMo.Rhino / Rhino<br/>插件与执行宿主]
    GH[AiMo.Grasshopper / Grasshopper<br/>组件与执行宿主]
    BR[AiMoBridge<br/>路径/显示名兼容库]
    GA[AiMo.GhArchive<br/>离线 .gh/.ghx 归档解析<br/>不需要 Rhino]

    U --> WPF
    U --> SK
    SK -->|Router 命名管道 v3<br/>ACL 限当前用户| NP
    NP --> RC
    RC --> RT
    NP -->|控制管道：CreateSession / 状态 / 取消| RH
    NP -->|控制管道：CreateSession / 状态 / 取消| GH
    NP -->|会话执行管道：请求/打印/报告/取消| RH
    NP -->|会话执行管道：请求/打印/报告/取消| GH
    WPF -->|交互式编辑器 Pipeline| RH
    WPF -->|交互式编辑器 Pipeline| GH
    RH --> CC
    GH --> CC
    NP --> CC
    RT --> CC
    RH --> BR
    WPF --> BR
    GA --> CC
    GA -.->|尚无产品工程引用<br/>建设中：gh-canvas-wire-graph| SK
```

**关于联网/AI/登录**：`AiMoToServer` / `AiMoLinux` / `AiMo.AI.Abstractions` 已于 2026-08-19 删除，
对应的 WPF 源码树此前就已从磁盘移除（其 `Compile Remove` 空规则也一并清掉）。
**当前构建出的桌面产物不含联网、登录、AI 与社区分享能力**，且这些能力现在**在仓库里也没有实现代码**了。
业务语义见 `openspec/specs/commercial-backend-requirements/spec.md`，
原实现取 `archive/broker-2026-08-19`。

**关于 broker 远程链路**：`AiMoBroker`（Node 中继）与 `AiMo.Router.Remote`（wss 第一跳承载）
已退役删除，`AiMo.Router` 的 `--remote-endpoint` 分支随之移除。
第一跳现在只有命名管道一种承载。

> `AiMo.Launcher` **不在这批删除里**（本文 2026-08-19 稿曾误记）。它是本地会话入口,
> 传 **自己的** pid 作 `--owner-pid` 让 Router 随它生灭 —— 见职责表与架构图。

## 2. 分层与工程职责

`AiMo.sln` 共 17 个代码工程（12 个产品 + 5 个测试）。

| 层 | 工程/目录 | 目标框架 | 职责 |
|---|---|---:|---|
| Agent 入口 | `skills/aimo` | Markdown + `aimo_router_client.py` | 路由 Rhino、GH executor 与 GH composer；提供 Router 参考客户端 |
| Agent 入口 | `skills/aimo-*-executor`、`skills/aimo-gh-composer` | Markdown | 生成请求、选择 operation 或 C# lane、解释结构化报告 |
| 桌面 UI | `AiMo.Editor` | `net8.0-windows` | 编辑、补全、编译/执行按钮、窗口与本地交互 |
| 桌面运行核 | `AiMo.Compile` | `net8.0` | Roslyn 分析/编译、内容寻址缓存、产物租约、控制/执行管道客户端 |
| 会话入口 | `AiMo.Launcher` | `net8.0-windows` | **唯一启动 Router 的组件**。零 NuGet 依赖；判定逻辑下沉到 Contracts 以便无宿主测试 |
| 路由组合根 | `AiMo.Router` | `net8.0` exe | 单实例互斥、启停 Router、输出 wire spec、产物回收 |
| 路由核心 | `AiMo.Router.Core` | `net8.0` | 请求编排、幂等、生命周期、取消、Composer、宿主故障翻译 |
| 管道传输 | `AiMo.Router.NamedPipes` | `net8.0` | **两跳都在这里**：第一跳 Router 管道服务端（含 ACL、帧派发），第二跳 `NamedPipeHostTransport` 宿主传输 |
| 帧翻译 | `AiMo.Router.Dispatch` | `net8.0` | 第一跳帧与 Router 请求之间的唯一一份翻译层，由承载工程引用（守卫钉死：只能有一份） |
| 共享控制面 | `AiMo.Common` | `net8.0` | DTO、状态机、operation catalog、会话/目标、管道协议 |
| Rhino 宿主 | `AiMo.Rhino` → `AiMo.Rhino.rhp` | `net8.0-windows` | Rhino 命令、UI 线程执行、undo、typed operations、预览 |
| GH 宿主 | `AiMo.Grasshopper` → `AiMo.Grasshopper.gha` | `net8.0-windows` | GH 组件（只在执行代码 lane 时按需建，不再自动插「状态电池」，2026-09-03）、目标租约、受控 Solve、画布 typed operations、预览 |
| 兼容共享库 | `AiMoBridge` | `net8.0` | 路径和组件显示名；历史接口已大幅下沉到 Contracts/Runtime |
| 离线归档解析 | `AiMo.GhArchive` | `net8.0` | 脱离 Rhino/Grasshopper 直接读 `.gh`/`.ghx` 的连线拓扑与库归属。只取 `GH_IO.dll` 单文件（Grasshopper 包 `ExcludeAssets="all"`），**不引入 RhinoCommon**——"离线读归档不需要 Rhino"正是它的立身之本。`System.Drawing.Common` 钉死 6.0.0：7.0+ 在 Linux 上会 `PlatformNotSupportedException`。当前尚无产品工程引用，建设中（`gh-canvas-wire-graph`） |
| 分发 | `AiMoOutput` | 二进制目录 | `.rhp`、`.gha`、桌面/Router 依赖及安装脚本 |

测试工程（5 个）：`AiMo.Common.Tests`、`AiMo.Compile.Tests`、`AiMo.Concurrency.Tests`、`AiMo.Router.Tests`、`AiMo.GhArchive.Tests`。
合计 **965 个测试用例**（2026-08-19 实测，Linux 上全量执行，964 通过 / 1 跳过）：

| 测试工程 | 用例 | 侧重 |
|---|---:|---|
| `AiMo.Common.Tests` | 458 | 协议、状态机、operation 目录、画布 DTO + 一批守卫测试 |
| `AiMo.Router.Tests` | 214 | 编排、分派、ACL、wire-spec 比对（**1 条跳过**：`RouterBaselineReplayTests` 需真实宿主） |
| `AiMo.Concurrency.Tests` | 137 | 并发原语 + 线程/目标隔离守卫 |
| `AiMo.GhArchive.Tests` | 92 | 归档解析 + 「RhinoCommon/Grasshopper 均未加载」断言 |
| `AiMo.Compile.Tests` | 64 | 编译缓存、单飞、产物租约、原子 IO |

> ⚠️ `dotnet test` **一次只接受一个工程**，一次传 5 个会报 `MSB1008` 而不是跑 5 遍。

> **2026-08-19 已删除的工程**：`AiMoToServer`、`AiMoLinux`、`AiMo.AI.Abstractions`（Server 遗产），
> `AiMoBroker`、`AiMo.Router.Remote`（broker 远程链路）。取回：`archive/broker-2026-08-19`。
> ⚠️ `AiMo.Launcher` **不在此列** —— 它仍在 sln 里且是唯一启动 Router 的组件。

> composer 的现实现在 `AiMo.Router.Core/Composer`。（曾经的空目录 `AimoGHcomposor/` 已删除。）

### 2.1 工程命名（M5 之后：三名一致）

20 个工程**全部注册在 `AiMo.sln`，且目录名与工程文件名逐字一致**，并满足
**工程名 = 程序集名 = 根命名空间**，由 `MultiTargetGuardTests.ProjectNameEqualsAssemblyNameEqualsRootNamespace`
钉住（12 个工程逐个断言）。

例外只有一条，写在守卫注释里：`AiMo.Canvas` / `AiMo.Operations` / `AiMo.Host.Runtime`
的根命名空间刻意留在 `AiMo.Common` 之下 —— M1 拆分它们时的判据就是「**拆工程不动命名空间**」，
动了要改 261 个调用点且毫无收益。

**另有一条刻意保留的旧名：`AiMoCore`。** 它是**用户脚本的公开契约**——
脚本写 `using AiMoCore;` 并 `public override ScriptReturnValue Main()`。
脚本直接命名的类型只有三个（两个宿主各自的脚本基类 + `ScriptReturnValue`），
动它们等于改公开面，要先改 SKILL.md 并接受既有脚本失效。2026-08-30 的真机验收
（5.8）正是被这条咬到：M2 顺手统一命名空间，导致**每一段已有用户脚本**都以 CS0246 编不过。

> 🔴 **命名的一个副作用**：`AiMo.Rhino` 遮蔽 RhinoCommon 的根命名空间 `Rhino`
> （在 `namespace AiMo.Rhino.X` 里写 `Rhino.Geometry`，C# 先在外层 `AiMo` 找到 `AiMo.Rhino`）。
> `AiMo.Grasshopper` 同理。解法与参照实现 AiMo 2 一致：优先 `using` + 简单名，
> 必须限定时写 `global::Rhino.…`。
> 这个冲突**总是硬编译错误**，不会静默解析错 —— 我们的子命名空间名
> （`Main`/`Operations`/`Pipeline`/`Preview`）与 RhinoCommon 的
> （`Geometry`/`DocObjects`/`Display`/`Commands`）零重叠。

> **历史**：2026-08-07 曾定案「不统一命名，风险大于收益」。该定案已由 DEC-4 推翻并于 M5 落地。
> 推翻的依据不是"整齐"，而是两条实测：跨工程命名空间 `AiMoCore` 同时横跨两个宿主插件
> （与 AiMo 2 重构动机第 2 条逐字相同）；以及改名会让 9 个源码扫描型守卫同时变红，
> 因而必须先把路径集中到 `TestSupport/RepoLayout.cs`（M0 落地）才动得起 ——
> M5 兑现时**确实只改了那张映射表一处**。

### 2.2 产出落在哪里

**分两层，只有分发产物集中**：

| 工程 | 输出目录 | 路径表达式 |
|---|---|---|
| `AiMo.Rhino`、`AiMo.Grasshopper` | `AiMoOutput/net48/` 与 `AiMoOutput/net8/` | ✅ 按 TFM 条件的 `$(MSBuildThisFileDirectory)..\AiMoOutput\<tfm>\` |
| `AiMo.Launcher` | `AiMoOutput/`（根） | ✅ `$(MSBuildThisFileDirectory)..\AiMoOutput\` |
| `AiMo.Editor`、`AiMo.Router` | `AiMoOutput/lib/` | ✅ `$(MSBuildThisFileDirectory)..\AiMoOutput\lib\` |
| 其余（库与测试） | 各自 `bin/<Config>/<TFM>/` | SDK 默认 |

**双产物目录是 M3 的产物**：两个宿主多目标（`net48` 给 Rhino 7、`net8.0-windows` 给 Rhino 8）后
必须分开落盘 —— 共用一个目录时两个 TFM 会写同一路径，**构建成功、零警告、产物只剩一份**。
同一个坑还有第二层：`AppendTargetFrameworkToOutputPath=false` **同时也去掉中间目录的 TFM 层**，
故 `IntermediateOutputPath` 也要显式按 TFM 分开。

只有分发产物需要集中到一处才能打包，库与测试不需要——这个划分是有意的。

🔴 **`$(SolutionDir)` 是陷阱，已在 M3 修掉**：它只在经 `.sln` 构建时有定义。单独
`dotnet build AiMo.Rhino.csproj` 会静默回落成**工程目录**，产物落进 `AiMo.Rhino/AiMoOutput/`
这种没人加载的地方，**而构建照样报 0 错误**。四个工程现已全部改用 `$(MSBuildThisFileDirectory)`，
并由 `MultiTargetGuardTests.NoProjectResolvesItsOutputThroughSolutionDir`（P9）钉住。
⚠️ 那条守卫**必须先剥 XML 注释再查** —— 每个工程里都写着「不要用 $(SolutionDir)，理由是…」，
不剥的话这句说明本身让守卫变红。

⚠️ `AiMo.Editor` 与 `AiMo.Router` **写同一个 `lib/`**：同名 dll 后写者赢，而 MSBuild 按各工程
自己的增量缓存判断"输出已最新"，看不见别人换掉了文件 —— 降级会在增量构建里随机复发、全量重建又"修好"。
2026-07-28 的真机故障即出于此，已由 `AiMo.Compile.csproj` 钉版 + `ProjectDependencyGuardTests`
两条守卫压住。**往 `lib\` 加任何 NuGet 包前，先确认两个工程解析到同一版本。**

### 2.3 分发目录的状态（2026-08-19 han 全量 Release 构建）

✅ `AiMoOutput/` 现在是**一份一致的分发包**：全部产物同属一次构建，出自 commit `1dfc4e5`、
Release 配置、.NET SDK 8.0.424，时间戳统一。逐文件 SHA-256 见
[`../AiMoOutput/BUILD-RECORD.md`](../AiMoOutput/BUILD-RECORD.md)。

此前这里是**两层不同时间的产物混在一起**（`lib/AiMo.Router*` 是清退后 Linux 重建的，
`AiMoWindows.*` 与 `.rhp`/`.gha` 停在 07-25 清退前，且 `AiMoWindows.deps.json` 仍引用
已删除的 `AiMo.AI.Abstractions`）——**已随本次重建整体消除**，四份 `deps.json` 逐份验证无残留引用。

> ⚠️ **M5（2026-08-31）之后的产物名**，旧名只会出现在改名前的分发包里：
>
> | 现在 | 改名前 |
> |---|---|
> | `net48/AiMo.Rhino.rhp` · `net8/AiMo.Rhino.rhp` | `AiMo3D.rhp`（无分代目录） |
> | `net48/AiMo.Grasshopper.gha` · `net8/AiMo.Grasshopper.gha` | `AiMoInGH.gha` |
> | `lib/AiMo.Editor.exe` | `AiMoWindows.Wpf.exe`（更早还叫 `AiMoWindows.exe`） |
> | `AiMo.Launcher.exe` | `AiMoLauncher.exe` |
>
> 🔴 改名时**差点漏掉的运行期断链**：GH 侧的 `RhinoPluginLocator` 与 `ScriptRunner`
> 硬编码 `lib\AiMoWindows.Wpf.exe` 找编辑器，产物改名后会报「找不到编辑器」，
> **而全仓测试不会红**。同类的还有 `InternalsVisibleTo`（钉的是程序集名）、
> 部署脚本、`check-prerequisites.ps1`、以及真机上的四处注册表与 `AiMoRouterRun` 计划任务。

重建（Windows + .NET 8 SDK，**不需要装 Rhino**，RhinoCommon 走 NuGet 钉版）：

```powershell
git clean -xfd AiMoOutput
dotnet build AiMo.sln -c Release
```

**必须经 `.sln`** —— 见上面 `$(SolutionDir)` 那条陷阱。

详见 [`../AiMoOutput/README.md`](../AiMoOutput/README.md)。

## 3. 工程依赖图

```mermaid
flowchart BT
    CC[AiMo.Common]
    BR[AiMoBridge]
    RT[AiMo.Compile]
    CORE[AiMo.Router.Core]
    NP[AiMo.Router.NamedPipes]
    DP[AiMo.Router.Dispatch]
    ROUTER[AiMo.Router]
    WPF[AiMo.Editor]
    RH[AiMo.Rhino]
    GH[AiMo.Grasshopper]
    GA[AiMo.GhArchive]

    GA --> CC
    RT --> CC
    RT --> BR
    CORE --> CC
    CORE --> RT
    DP --> CC
    DP --> CORE
    NP --> CC
    NP --> CORE
    NP --> DP
    NP --> RT
    ROUTER --> CC
    ROUTER --> CORE
    ROUTER --> DP
    ROUTER --> NP
    ROUTER --> RT
    WPF --> BR
    WPF --> CC
    WPF --> RT
    RH --> BR
    RH --> CC
    GH --> CC
```

该图的每条边都与 `.csproj` 的 `<ProjectReference>` 逐条对齐，无遗漏也无杜撰。注意：

- `AiMo.Grasshopper` **只**引用 `AiMo.Common`，不引用 `AiMoBridge`。
- 第一跳承载（`AiMo.Router.NamedPipes`）必须**经由** `AiMo.Router.Dispatch` 拿帧翻译，
  帧翻译层只能有一份 —— 由 `RouterGuardTests` 钉死。

## 4. Agent 受控执行时序

```mermaid
sequenceDiagram
    participant A as Agent/客户端
    participant P as Router Pipe (第一跳)
    participant R as Router Core
    participant C as Runtime Compiler
    participant T as NamedPipeHostTransport (第二跳)
    participant H as Rhino/GH 控制管道
    participant E as Rhino/GH 会话执行管道

    A->>P: Router 请求（RunId、kind、target、deadline）
    P->>R: 反序列化、校验、计算请求摘要
    R->>R: 幂等检查（RunId + SHA-256 摘要）/ 注册 run / 链接取消令牌
    R->>T: 解析目标
    T->>H: CreateSession（当前实现只走 Create，不走 Resume）
    H-->>T: 会话管道名 + TargetInfo
    T->>E: 连接会话管道并握手，取回宿主编译上下文
    alt CSharpCode 或 GhCode
        R->>C: CompileAsync(context, cancellation)
        C->>C: 缓存键 / 单飞 / Roslyn / 产物租约
        C-->>R: CompilationLease
    else Operation
        R->>R: 原样转发信封（Router 对 operation 无知：不解析参数、不校验 schema）
    end
    R->>E: ExecutionRequest
    E->>E: 宿主侧 OperationCatalog 按 (name, version) 分派并做参数校验
    E-->>R: Prints / Result / Effects / TargetInfo / Timings
    R->>R: 终态唯一提交（Interlocked.CompareExchange）、释放或隔离产物租约
    R-->>A: ExecutionReport
```

`Compose` 是第一跳的**独立动词**，不走上面的执行序：`RouterRequestDispatcher` 直接派发到 `AiMo.Router.Core/Composer/ComposerRuntime`，产出 GH 图谱规格而非一次宿主执行。

三条执行 lane（`ExecutionKind`）：

1. **`Operation`**：优先路径。Router 不认识 operation，信封原样转发；宿主侧 `OperationCatalog` 按 `(name, version)` 精确分派，并负责 schema 校验、undo、`EffectSet` 与 generation 并发保护。
2. **`CSharpCode`**：Rhino 侧整段 C# 逃生舱，编译继承 `CSharpScriptInstance` 的脚本，由 Rhino UI 线程执行。
3. **`GhCode`**：GH 侧整段脚本逃生舱，编译继承 `GHCSharpScriptInstance` 的脚本，锁定 GH 文档并等待一次受控 Solve。

### 4.1 operation 注册规模（2026-08-19 由源码枚举，非清单抄录）

**Rhino 44 条 + GH 32 条 = 76 条**。**版本不再是清一色 `@1.0.0`** ——
`execute_rhinoscript_python_code` 自 2026-08-21 起为 `@2.0.0`，且同名算子恒为单一版本，
旧版本不保留。宿主侧「注册面即受理面」——
`describe_capabilities` 反射的就是这份活体注册，两者不可能对不上；漏注册会让 parity 报告当场变红。

| 宿主 | 条数 | 注册入口 | 分组 |
|---|---:|---|---|
| Rhino | 44 | `AiMo.Rhino/Operations/RhinoOperations.cs` 的 `Groups()` | `DocumentObject` / `ObjectQuery` / `AnalysisSelectionLayer` / `AutomationHistoryViewport` / `Boolean` / `CurveGeometry` / `DocumentLifecycle` |
| GH | 32 | `AiMo.Grasshopper/Operations/GhOperations.cs` 的 `Groups()` | `GhDocumentCanvas` / `GhComponentCatalog` / `GhComponentGraph` / `GhParameterSolution` / `GhCompositeGraph` / `GhDocumentLifecycle` / `GhWireGraph` |

> ⚠️ **operation 面不是一个能力受限面。** `execute_rhinoscript_python_code` 与 `run_command`
> 是完整的代码逃生舱；Router 既不解析 operation 语义、也不按 `operationName` 过滤。
> 四份 `SKILL.md` 里列出的操作是**文档，不是白名单** —— 做任何"限制能力面"的设计前先认清这一点。
>
> **选用顺序上，这两条排在最后一档**：仅当人明确要求该形态时才走。（其中只有 Python 那条在请求里要求显式声明；`run_command` 的同类约束尚未落地，见 `openspec/changes/aimo-operation-first-lane-policy` 的显式待决项。）顺序本身只在 `skills/aimo/SKILL.md` 的 *Lane precedence* 一处陈述，此处不复述。
>
> **注册成 operation 与「是不是逃生舱」是两件事**：前者是请求怎么走，后者是你怎么选。

## 5. 执行状态机

真源是 `AiMo.Common/Execution/ExecutionStatus.cs` 与 `ExecutionStateMachine.cs`。

```mermaid
stateDiagram-v2
    [*] --> Created
    Created --> Validating
    Validating --> AcquiringTarget
    AcquiringTarget --> Queued
    Queued --> Running
    Running --> Finalizing
    Finalizing --> Succeeded
    Succeeded --> [*]

    Running --> Failed
    Running --> Cancelled
    Running --> TimedOut
    Failed --> [*]
    Cancelled --> [*]
    TimedOut --> [*]

    note right of Validating
      code lane 的编译不是独立状态:
      它是 Validating 内的 CompilationPhase
      (None/Parsing/Compiling/Succeeded/Failed)。
    end note

    note right of Failed
      Failed / Cancelled / TimedOut 可由
      任意活动态(Created…Finalizing)直接抵达,
      图中只画了 Running 一条作代表。
      Succeeded 只能由 Finalizing 抵达;
      终态无出边。
    end note
```

**没有 `Compiling` 必经态**——这是刻意的设计判定，不是省略。

## 6. 会话、并发与一致性

- `RunId + 规范化 SHA-256 请求摘要` 提供幂等；同 ID 不同请求被拒绝。
- Router 默认活跃 run 上限 16（`RouterRunRegistry.DefaultMaxActiveRuns`），超限**直接拒绝而非排队**；第一跳另有 `MaxConcurrentDispatch = 16`。
- 终态由 `Interlocked.CompareExchange` 单赢家闸门保证只发布一次。
- Rhino 在**建会话时**捕获目标文档并固定，此后每次执行按该运行时身份校验，漂移即拒；执行落在 UI 线程。
- GH 的租约键是**文档级**（`TargetKey.ForRun(scope, documentId)`，InstanceId 被清空）；组件身份仍会被捕获并用于 code lane 的目标校验。
- mutating operation 使用 `TargetGeneration` 做乐观并发控制。
- 取消链路覆盖客户端显式 `CancelRun`、deadline 与 Router 关停，并向第二跳宿主下发取消。
- 编译缓存键 = 盐 + compile lane + 宿主版本 + 语言 + 各源码单元内容哈希 + 宿主/外部引用的**文件内容身份**（路径+长度+SHA-256）；产物由 lease 防止运行中被回收，取消或会话断裂时隔离。
- **Router 不落任何进程状态到磁盘**：在飞 run、幂等记录、终态保留、编译缓存全部随进程生灭，磁盘上只有编译产物。Router 不承诺重启后恢复工作。

## 7. 交互式编辑器路径（与 Router 并存）

```mermaid
sequenceDiagram
    participant H as Rhino/GH 插件
    participant W as AiMo.Editor
    participant C as Runtime/Roslyn

    H->>W: 启动进程并传入唯一 Pipeline 名称
    W->>C: 分析并编译 DLL
    W->>H: 传统 Pipeline 发送 DLL 路径与执行命令
    H-->>W: Print、Result、错误和结束事件
```

该路径服务人工编辑器，由用户从 Rhino/GH 内主动拉起；Router 路径服务无窗口 Agent，技能**从不**调用编辑器。二者共同依赖 Runtime/Contracts，但传输入口仍并存。编辑器**不含** AI 生成与联网环节 —— 那些源码已删除，不只是未编译（见第 1 节）。

## 8. 部署拓扑与信任边界

```mermaid
flowchart TB
    subgraph Windows[用户 Windows 机器]
      R8[Rhino 8 + Grasshopper]
      PL[.rhp / .gha 插件]
      UI[AiMo.Editor]
      RR[AiMo.Router]
      FS[(本地脚本、设置、编译缓存与产物)]
      R8 --- PL
      PL <-->|编辑器 Pipeline：无 ACL| UI
      PL <-->|控制管道 + 会话执行管道：会话管道当前无显式 ACL| RR
      UI --- FS
      RR --- FS
    end
```

> 私有服务端（`AiMoLinux` + MySQL）与外部 AI provider 曾在此图中以休眠态出现，
> 已随 2026-08-19 的 Server 遗产删除一并移出。新后端另起，需求见
> `specs/commercial-backend-requirements`。

- Rhino/GH 文档与几何执行全部留在本机进程，跨进程一律走命名管道。
- **ACL 现状不一致（安全缺口）**：第一跳 Router 管道用 `NamedPipeServerStreamAcl.Create` + `RouterPipeSecurity.ForCurrentUser()` 显式限定当前用户；而 `AiMo.Rhino/Pipeline/PipeServer.cs` 与 `AiMo.Grasshopper/Pipeline/PipeServer.cs` 的**会话执行管道用默认构造，没有 `PipeSecurity`**——而这正是承载任意编译代码执行的通道。见 TODO P0。
- Router wire contract 的机器可读源为 `AiMo.Router/wire-spec.v3.json`。

## 9. 已知架构缺口与边界

以下每条都在代码中定位过，不是推测：

- **同一 GH 画布上的两个 AiMo 组件不能并发**：执行期租约键是文档级的 `TargetKey.ForRun(scope, documentId)`，InstanceId 被清空。
- **`ConversationId` 不提供任何隔离**：它不控制队列、租约、会话或目标；Router 侧 run 只按 `RunId` 索引，任何对话都能取消别的对话的 run。这是已定语义（用户拍板 2026-09-28：仅追踪不锁定）——`ConversationId` 是纯 trace / 归属字段，两个对话可操作同一目标，冲突只由每次操作自己的租约与世代裁决。
- **GH 租约过期即接管**：`TargetLeaseRegistry.cs:40` 在旧 lease 过期时直接放行新 run，不检查旧 run 是否已停 —— 叠加下面的 GH deadline 缺陷，会出现两个 run 同时改一份文档。
- **重连只能取终态**：prints 攒在 `BoundedPrintSink` 里、只在终态一次性发布，`GetRun` 对运行中的 run 返回 `Report = null`，因此断线重连后在 run 结束前看不到任何输出。
- **GH 执行请求不把 `DeadlineUtc` 接进宿主取消令牌**：`SessionHost` 校验 deadline 存在，却 `new CancellationTokenSource()` 且不 `CancelAfter`；Rhino 侧实现了这一行为，GH 侧没有。
- **GH 租约预检与获取用了不同的键**：预检查 `new TargetKey(documentId, instanceId)`，获取用清空 InstanceId 的 `TargetKey.ForRun`，因此可能"预检说就绪、实际文档已被租用"。
- **GH 的 code lane 与 operation lane 存在不同的多文档解析策略**：code lane 已 fail-closed（`GrasshopperTargetSelector.cs:137`），但 operation lane 仍是独立实现（`AiMo.Grasshopper/Pipeline/SessionHost.cs:394`），歧义被压成 `TargetDocumentNotFound`。
- **GH 无组件执行不校验会话冻结的目标**：`SessionHost.cs:445` 的请求-会话目标比对挂在 `runner != null` 下，而无组件会话没有 runner —— `:457` 用冻结目标取租约，`:469` 却把未经校验的请求交给 `GhOperations`。锁 A 改 B。
- **`CancelRun` 早于宿主注册抵达即丢失**：`RunCancellationRegistry.cs:37` 不留墓碑，`RouterExecutionService.cs:351` 丢弃 `RunNotFound` 且不重试。
- **第三方 GH 组件可能内部读取 `RhinoDoc.ActiveDoc`**，无法由 AIMO 的目标锁完全拦截。（AIMO 自身执行路径已由 `AiMo.Concurrency.Tests/TargetIsolationGuardTests` 守住"ActiveDoc 只在唯一捕获点出现"。）
- `ExecutionReport` 是跨 lane 的统一终态：状态、稳定错误码、打印、结果、编译诊断、effects、undo、target 与 timings。

## 10. 文档地图

本仓库的文档分四层，**各司其职，别在错的那层找答案**：

| 想知道 | 去哪 |
|---|---|
| 系统怎么拼起来、有哪些跨进程约束 | **本文** |
| 某个工程内部怎么组织、有哪些坑 | **该工程目录下的 `README.md`**（下表） |
| 还欠什么、缺陷台账 | [`TODO.md`](TODO.md) + `openspec/changes/*/tasks.md` |
| 规范真源、在办变更 | [`../openspec/README.md`](../openspec/README.md) → `openspec list` |

### 各工程 README

| 工程 | README |
|---|---|
| `AiMo.Common` | [`../AiMo.Common/README.md`](../AiMo.Common/README.md) |
| `AiMo.Router` | [`../AiMo.Router/README.md`](../AiMo.Router/README.md) |
| `AiMo.Router.Core` | [`../AiMo.Router.Core/README.md`](../AiMo.Router.Core/README.md) |
| `AiMo.Router.NamedPipes` | [`../AiMo.Router.NamedPipes/README.md`](../AiMo.Router.NamedPipes/README.md) |
| `AiMo.Router.Dispatch` | [`../AiMo.Router.Dispatch/README.md`](../AiMo.Router.Dispatch/README.md) |
| `AiMo.Compile` | [`../AiMo.Compile/README.md`](../AiMo.Compile/README.md) |
| `AiMo.Editor` | [`../AiMo.Editor/README.md`](../AiMo.Editor/README.md) |
| `AiMo.Rhino` | [`../AiMo.Rhino/README.md`](../AiMo.Rhino/README.md) |
| `AiMo.Grasshopper` | [`../AiMo.Grasshopper/README.md`](../AiMo.Grasshopper/README.md) |
| `AiMoBridge` | [`../AiMoBridge/README.md`](../AiMoBridge/README.md) |
| `AiMo.GhArchive` | [`../AiMo.GhArchive/README.md`](../AiMo.GhArchive/README.md) |
| 5 个测试工程 | 各自目录下的 `README.md`（含该工程守卫测试在钉什么） |
| `skills/` | [`../skills/README.md`](../skills/README.md) |
| `AiMoOutput/` | [`../AiMoOutput/README.md`](../AiMoOutput/README.md) |

### 一句话原则

**别信任何文档里的"当前进度"数字** —— 包括本文。数字会陈旧，跑 `openspec list` 与
`dotnet test` 才是当下的事实。本文里带 `file:line` 的条目都在当日代码中定位过，
但代码会动；引用它之前先确认那一行还在。
