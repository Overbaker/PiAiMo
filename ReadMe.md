# PiAiMo

Copyright 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd. Licensed under [Apache-2.0](LICENSE).
Redistributions must keep the copyright notices and the [NOTICE](NOTICE) file. Third-party parts: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
Tests that need private project files report a skip.

**Configuration:** set your server address and the update repository in [`piaimo.config.json`](piaimo.config.json),
then run `npm run config:apply` and rebuild.

> Rhino 8 / Grasshopper 的 AI 辅助建模工具链：**一条给 Agent 的无窗口执行链路**，
> 外加一个供人使用的交互式代码编辑器。二者并存，互不调用。
>
> 本文更新于 **2026-08-19**，全部数字均为当日在本仓库实测（测试 965 例、operation 75 条、工程 16 个）。
> 各工程细节见其目录下的 `README.md`（下方"工程地图"每行都链到位）。

---

## 1. 一分钟看懂

AiMo 有两条**完全独立**的执行路径。搞混这两条是理解本仓库最大的障碍：

```
Agent 路径（无窗口，技能用）
  skills/aimo/scripts/aimo_router_client.py
      └─ 第一跳：命名管道 AimoPipe_Router_{userScope}（有 ACL）
          └─ AiMo.Router（常驻，每用户单例）
              └─ 第二跳：控制管道 + 会话执行管道
                  └─ Rhino（AiMo.Rhino.rhp）/ Grasshopper（AiMo.Grasshopper.gha）

编辑器路径（有窗口，人用）
  Rhino 命令 `AiMo` / GH 组件
      └─ 起一个 Pipeline Server，拉起 AiMo.Editor.exe（一对一）
          └─ 编辑 → Roslyn 编译成 DLL → 把 DLL 路径发回宿主 → 宿主装载执行
```

**技能从不调用编辑器。** 两条路共享 `AiMo.Common`（协议）与
`AiMo.Compile`（编译核），传输入口各是各的。

完整架构图（系统全景 / 依赖图 / 执行时序 / 状态机 / 部署拓扑 / 已知缺口）：
**[`docs/AIMO_ARCHITECTURE.md`](docs/AIMO_ARCHITECTURE.md)**。

---

## 2. 工程地图

`AiMo.sln` 共 **17 个代码工程**（12 产品 + 5 测试）。全部注册在 sln，且目录名与工程文件名逐字一致。

### 产品工程（12）

| 工程 | TFM | 职责 | 文档 |
|---|---|---|---|
| [`AiMo.Common`](AiMo.Common/README.md) | `net8.0` | **控制面真源**：DTO、状态机、operation 目录、会话/目标、管道协议 | ✅ |
| [`AiMo.Router`](AiMo.Router/README.md) | `net8.0` exe | 组合根：单实例互斥、启停、`wire-spec.v3.json`、产物回收 | ✅ |
| [`AiMo.Router.Core`](AiMo.Router.Core/README.md) | `net8.0` | 编排、幂等、生命周期、取消、Composer、宿主故障翻译 | ✅ |
| [`AiMo.Router.NamedPipes`](AiMo.Router.NamedPipes/README.md) | `net8.0` | **两跳的管道实现都在这里**：第一跳服务端 + 第二跳宿主传输 | ✅ |
| [`AiMo.Router.Dispatch`](AiMo.Router.Dispatch/README.md) | `net8.0` | 帧 ↔ Router 调用的**唯一一份**翻译层（守卫钉死） | ✅ |
| [`AiMo.Compile`](AiMo.Compile/README.md) | `net8.0` | Roslyn 编译、内容寻址缓存、产物租约、控制/执行管道客户端 | ✅ |
| [`AiMo.Editor`](AiMo.Editor/README.md) | `net8.0-windows` | 交互式编辑器 `AiMo.Editor.exe` | ✅ |
| [`AiMo.Launcher`](AiMo.Launcher/README.md) | `net8.0-windows` | **产品里唯一启动 Router 的组件**；零 NuGet 依赖 | ✅ |
| [`AiMo.Rhino`](AiMo.Rhino/README.md) | `net8.0-windows` | Rhino 宿主 → **`AiMo.Rhino.rhp`**；43 条 typed operation | ✅ |
| [`AiMo.Grasshopper`](AiMo.Grasshopper/README.md) | `net8.0-windows` | GH 宿主 → `AiMo.Grasshopper.gha`；32 条 `gh_*` operation；目标租约 | ✅ |
| `AiMoBridge` | `net8.0` | 路径与组件显示名（历史接口已大幅下沉） | ✅ |
| [`AiMo.GhArchive`](AiMo.GhArchive/README.md) | `net8.0` | **脱离 Rhino** 直接读 `.gh`/`.ghx` 连线拓扑；尚无产品工程引用 | ✅ |

### 测试工程（5）—— 965 用例，964 通过 / 1 跳过

| 工程 | 用例 | 侧重 | 文档 |
|---|---:|---|---|
| [`AiMo.Common.Tests`](AiMo.Common.Tests/README.md) | 458 | 协议、状态机、目录、画布 DTO + 一批**守卫测试** | ✅ |
| [`AiMo.Router.Tests`](AiMo.Router.Tests/README.md) | 214 | 编排、分派、ACL、wire-spec 比对（1 条需真机，跳过） | ✅ |
| [`AiMo.Concurrency.Tests`](AiMo.Concurrency.Tests/README.md) | 137 | 并发原语 + **线程/目标隔离守卫** | ✅ |
| [`AiMo.GhArchive.Tests`](AiMo.GhArchive.Tests/README.md) | 92 | 归档解析 + **"未加载 Rhino 程序集"断言** | ✅ |
| [`AiMo.Compile.Tests`](AiMo.Compile.Tests/README.md) | 64 | 编译缓存、单飞、产物租约、原子 IO | ✅ |

### 非工程目录

| 目录 | 内容 | 文档 |
|---|---|---|
| [`skills/`](skills/README.md) | 四份 `SKILL.md` + Python 参考客户端（Agent 的全部入口） | ✅ |
| [`AiMoOutput/`](AiMoOutput/README.md) | 分发产物目录（几乎整体 gitignore） | ✅ |
| [`docs/`](docs/README.md) | 架构图、TODO、GH 归档格式、竞品参考 | ✅ |
| `openspec/` | **规范与变更的唯一真源**（11 specs + 在办 changes） | ✅ |

### 命名的两套约定 —— 不打算统一

- **点分**：`AiMo.Common`、`AiMo.GhArchive`、`AiMo.Router.*`、`AiMo.Concurrency.Tests`（较新的共享层与 Router 系）
- **连写**：`AiMoBridge`、`AiMo.Grasshopper`、`AiMo.Rhino`、`AiMoWindows.*`（早期的宿主插件与桌面系）

唯一规则是**家族词根继承**，没有任何构建文件声明过它。
**Boss 2026-08-07 定案：不统一。** 改名会连带动 sln、命名空间、程序集名与插件加载路径。

两处名称不一致**都是有意的，不要"顺手修正"**：
`AiMo.Rhino` 的 `AssemblyName` 是 **`AiMo3D`**（分发产物就叫 `AiMo.Rhino.rhp`）；
`AiMo.Editor` 的 `RootNamespace` 仍是 `AiMoWindows`（改它会波及大量 `using`）。

---

## 3. 构建

### 本机能构建什么

| 平台 | 可构建 | 不可构建 |
|---|---|---|
| **Linux / macOS** | 全部 `net8.0` 工程 + 全部 5 个测试工程 | `AiMo.Rhino` / `AiMo.Grasshopper` / `AiMo.Editor`（`net8.0-windows`） |
| **Windows + Rhino 8** | 全部 | — |

```bash
# 全量测试（Linux 可跑，965 例）
for p in AiMo.Common.Tests AiMo.Compile.Tests \
         AiMo.Concurrency.Tests AiMo.Router.Tests AiMo.GhArchive.Tests; do
  dotnet test "$p/$p.csproj"
done
```

> `dotnet test` **一次只接受一个工程**，传多个会报 `MSB1008`。

### 🔴 单工程构建的陷阱

`AiMo.Rhino`、`AiMo.Grasshopper`、`AiMo.Editor` 的 `OutputPath` 用 `$(SolutionDir)`，
**它只在经 `.sln` 构建时有定义**。单独 `dotnet build AiMo.Rhino.csproj` 会静默回落成工程目录，
产物落进 `AiMo.Rhino/AiMoOutput/` 这种没人加载的地方 —— **而构建照样报 0 错误**。

`AiMo.Router` 已改用 `$(MSBuildThisFileDirectory)` 修好，另外三个仍未修。
**跨机验证任何单工程改动前，先确认产物真的落在解决方案根的 `AiMoOutput\`。**

### 🔴 Windows 侧

- **构建前必须先停 Rhino**（文件占用）。
- 进 Rhino 进程的包必须 **== 宿主自带版本**（Newtonsoft **13.0.3**）。
  高版本编译全绿、装载即 `MissingMethodException`。守卫：`NewtonsoftVersionGuardTests`。
- `AiMo.Editor` 与 `AiMo.Router` **写同一个 `AiMoOutput/lib/`**，同名 dll 后写者赢，
  而 MSBuild 看不见别人换掉了文件 —— 降级会在增量构建里随机复发。加包前先对齐两边版本。

---

## 4. 安装与运行（用户侧）

### 前置条件

| 依赖 | 版本 | 用途 |
|---|---|---|
| Windows | 10/11 x64 | 运行平台 |
| .NET 8 **Desktop** Runtime | 8.0+ | `AiMo.Editor.exe` |
| **Rhino 8** | 8（**不支持 7**） | 宿主 |
| Grasshopper | 随 Rhino | GH 组件执行 |
| Python 3.8+ | Agent 路径必需 | `aimo_router_client.py` |

> **为什么不再需要 .NET Framework 4.8**：`AiMo.Rhino.rhp` 与 `AiMo.Grasshopper.gha` 现在都是
> `net8.0-windows`，跑在 Rhino 8 的 CoreCLR 上。Rhino 7 用 .NET Framework，装不上。

### 步骤

1. 跑 `AiMoOutput\check-prerequisites.ps1`
2. 打开 `AiMoOutput\AiMo.Launcher.exe`；它会在安装树内自动解除产品文件的 Windows 下载阻止
3. 把对应版本目录中的 `AiMo.Rhino.rhp` 拖进 Rhino
4. 重启 Rhino，命令行输入 `AiMo`
5. Launcher 是唯一启动 Router/Connector 的日常入口；关闭它即收摊，编辑器路径不需要它

**`.gha` 不用手动装** —— GH 已从 `.rhp` 所在目录扫到它，重复安装会弹模态框堵死 UI 线程。

### Agent 侧

```bash
python skills/aimo/scripts/aimo_router_client.py list-instances
python skills/aimo/scripts/aimo_router_client.py operation \
    --operation get_document_summary --operation-version 1.0.0 \
    --host-instance-id <上一步拿到的> --agent-id my-agent
```

会话纪律（Router **不替你选实例**、拿到 `targetHandle` 后就别再列、`--agent-id` 必须稳定非空）
见 [`skills/README.md`](skills/README.md)。

### 故障排查

| 症状 | 先查 |
|---|---|
| `AiMo.Editor.exe` 起不来 | `dotnet --list-runtimes`，要有 `Microsoft.WindowsDesktop.App 8.x` |
| 插件未加载 | 先运行 `AiMo.Launcher.exe` 并查看其解锁诊断；确认 `.rhp` 路径与 Rhino 版本匹配 |
| 改了插件却没生效 | 插件路径在注册表 `PlugIn\FileName`，**HKCU/HKLM 各一份、HKLM 赢** |
| Skill 超时 | 确认 Rhino/GH 在跑且插件已加载；`list-instances` 看实例状态 |
| 客户端报管道不存在 | **启动器没开**。开 `AiMo.Launcher.exe`，等状态灯变绿 |
| 启动器绿灯但调用全超时 | 不该出现（判据以管道存在为准）。若真遇到，记下来——那是判定漏了一种情形 |
| 请求随机落到另一个窗口 | **先数进程** —— 多个 Rhino 共用管道名且不报错 |

---

## 5. 执行模型要点

### 三条执行 lane（`ExecutionKind`）

1. **`Operation`** —— 优先路径。Router **对 operation 无知**：不解析参数、不校验 schema，信封原样转发；
   宿主侧 `OperationCatalog` 按 `(name, version)` **精确**分派（无 latest、无范围），
   并负责 schema 校验、undo、`EffectSet` 与 generation 并发保护。
2. **`CSharpCode`** —— Rhino 侧整段 C# 逃生舱，编译继承 `CSharpScriptInstance` 的脚本，UI 线程执行。
3. **`GhCode`** —— GH 侧整段脚本逃生舱，编译继承 `GHCSharpScriptInstance` 的脚本，
   锁定文档并等一次受控 Solve。

`Compose` 是第一跳的**独立动词**，不走执行时序，直接派到 `AiMo.Router.Core/Composer`。

### 已注册 operation：Rhino 43 + GH 32 = **75**

注册面即受理面 —— `describe_capabilities` 反射的就是活体注册，两者不可能对不上。

> ⚠️ 其中 `execute_rhinoscript_python_code` 与 `run_command` 是**完整的代码逃生舱**。
> operation 面在能力上等价于本机任意代码执行；SKILL.md 里的操作清单是**文档，不是白名单**。
>
> **选用顺序上，这两条排在最后一档**：仅当人明确要求该形态时才走。（其中只有 Python 那条在请求里要求显式声明；`run_command` 的同类约束尚未落地，见 `openspec/changes/aimo-operation-first-lane-policy` 的显式待决项。）顺序本身只在 `skills/aimo/SKILL.md` 的 *Lane precedence* 一处陈述，此处不复述。

### 一致性与并发

- 幂等 = `RunId` + 规范化 SHA-256 请求摘要；同 ID 不同请求被拒。
- Router 默认活跃 run 上限 **16**，超限**直接拒绝而非排队**；第一跳另有 `MaxConcurrentDispatch = 16`。
- 终态由 `Interlocked.CompareExchange` 单赢家闸门保证只发布一次。
- Rhino **在建会话时**捕获并固定目标文档，此后每次执行按运行时身份校验，漂移即拒。
- GH 的租约键是**文档级**的（`InstanceId` 被清空）。
- mutating operation 用 `TargetGeneration` 做乐观并发 —— 值来自 executor，不是会话。
- **Router 不落任何进程状态到磁盘**：在飞 run、幂等记录、终态保留、编译缓存全随进程生灭，
  磁盘上只有编译产物。**Router 不承诺重启后恢复工作。**

### 状态机没有 `Compiling` 必经态

code lane 的编译是 `Validating` 内的 `CompilationPhase`，不是独立状态。**这是刻意判定。**

---

## 6. 已知缺口（都在代码中定位过，不是推测）

### 安全

- 🔴 **Rhino/GH 的会话执行管道没有显式 ACL**：两侧 `Pipeline/PipeServer.cs` 都用
  `new NamedPipeServerStream(...)` 默认构造 —— **而那正是承载任意编译代码执行的通道**。
  控制管道两侧已加固，只剩这一处。由 `openspec/changes/aimo-p0-control-plane-fixes` 的 D5 承接。

### GH 侧的租约与取消

- **`DeadlineUtc` 没接进宿主取消令牌**（Rhino 侧实现了，GH 侧没有）。
- **租约过期即接管**，不检查旧 run 是否已停 —— 叠加上一条，会出现两个 run 同时改一份文档。
- **预检与获取用了不同的键**，可能"预检说就绪、实际已被租用"。
- **code lane 与 operation lane 的多文档解析策略不一致**：前者已 fail-closed，后者仍是独立实现。
- **无组件执行不校验会话冻结的目标** —— 锁 A 改 B。
- **同一画布上的两个 AiMo 组件不能并发**（租约键是文档级的直接后果）。

### 其它

- **`ConversationId` 不提供任何隔离** —— 不控制队列、租约、会话或目标；任何对话都能取消别的对话的 run。这是已定语义（用户拍板 2026-09-28：仅追踪不锁定），它只是 trace / 归属字段。
- **重连只能取终态** —— prints 只在终态一次性发布，`GetRun` 对运行中的 run 返回 `Report = null`。
- **`CancelRun` 早于宿主注册抵达即丢失** —— 不留墓碑，且 `RunNotFound` 被丢弃且不重试。
- **Router owner-pid 不可接管** —— 第二个 Rhino 拉不起 Router，第一个退出会关掉所有人的。
- **多 Rhino 进程共用管道名**，请求随机落点且不报错。MVP 决定不修。
- **第三方 GH 组件可能内部读 `RhinoDoc.ActiveDoc`**，AiMo 的目标锁拦不住。
  （AiMo 自身路径已由 `TargetIsolationGuardTests` 守住"ActiveDoc 只在唯一捕获点出现"。）

完整台账：`docs/TODO.md` + `openspec/changes/*/tasks.md`。

---

## 7. 2026-08-19 的清退：这些**已删除，不是休眠**

一次删掉 6 个工程。**别照着旧描述去"重新接线"，那里什么都没有。**

| 删掉的 | 是什么 |
|---|---|
| `AiMoLinux` | 私有后端服务（+ MySQL） |
| `AiMoToServer` | 客户端连接库 |
| `AiMo.AI.Abstractions` | AI provider 抽象 |
| `AiMoBroker` | Node 中继 |
| `AiMo.Router.Remote` | wss 第一跳承载（`--remote-endpoint` 分支随之移除） |

> ⚠️ `AiMo.Launcher` 曾被误列在此表里。它**没有被删** —— 见上表第 52 行,
> 它是产品里唯一启动 Router 的组件,随 `aimo-launcher-local-restore` 恢复为本地会话入口。

同批清退：`RhpCompile`、`SkillRunApplicationService`、Loop 功能、
`AiMoWindows.exe --skill-run` CLI，以及 WPF 里 13 条已成空操作的 `Compile Remove` 排除规则
（13 个目标路径当时逐条验证全部不存在）。

**桌面产物现在不含联网、登录、AI 与社区分享能力，且这些能力在仓库里也没有实现代码了。**
曾内置的四轮 MultiTurn + RAG 提示词编排同批删除且**明确不承接** —— 它每一轮都绑死在旧服务端协议上。

**第一跳现在只有命名管道一种承载。**

### 取回与承接

- **实现代码**：`git show archive/broker-2026-08-19:AiMoLinux/...`（tag 已推 gitea）
- **业务语义**（试用/注册、过期判定、额度统计、机器绑定、分享码）已提炼成需求说明书：
  `openspec/specs/commercial-backend-requirements/spec.md`
- **旧的传输与鉴权不承接**：零 TLS、明文 MD5 口令、凭据落盘 —— 新后端重做。

---

## 8. 改动前先看守卫测试

本仓库有一批**守卫测试**，钉的是结构性约定而非行为。撞红时**先搞清它在拦什么，别直接改断言**：

| 守卫 | 钉住 |
|---|---|
| `RouterGuardTests` | 帧翻译层只能有一份 |
| `RouterProtocolTests` | `wire-spec.v3.json` 逐值等于代码常量 |
| `RouterPipeSecurityTests` | 第一跳恰好一条 Allow ACE，SID 取不到即启动失败 |
| `PublicApiBaselineTests` | 公共 API 面基线（改了就是协议改动） |
| `ProjectDependencyGuardTests` / `NewtonsoftVersionGuardTests` | `lib/` 双写者的版本一致性 |
| `DocumentEnumerationGuardTests` | 文档枚举只走唯一入口 |
| `TargetIsolationGuardTests` | `RhinoDoc.ActiveDoc` 只在唯一捕获点出现 |
| `OperationRegistrationInvariantTests` | 注册面即受理面 |
| `GhArchiveReaderTests` | 读归档时 RhinoCommon / Grasshopper **均未加载** |
| `OpenSpecDeltaGuardTests` | 改了 spec 必须登记 delta |
| `SkillDocsGuardTests` | `SKILL.md` 的入口描述与实现一致 |

## 9. 现状怎么查

**别信任何文档里的"当前进度"数字。** 一律跑：

```bash
openspec list          # 在办与已归档的 change
git log --oneline -20  # 最近发生了什么
```

规范真源在 `openspec/specs/`，规划一律走 `openspec/` ——
`docs/plans` 与 `docs/requirements` 已于 2026-08-07 整体删除（26 份），**别重建**。
