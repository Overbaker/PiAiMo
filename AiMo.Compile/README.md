# AiMo.Compile

> `net8.0` · 类库 · 被 `AiMo.Router.Core`、`AiMo.Router.NamedPipes`、`AiMo.Router`、`AiMo.Editor` 引用

桌面运行核。**它不是 WPF 的一部分** —— Router 也依赖它，因为 Roslyn 编译与两条管道客户端
都在这里。跨平台 `net8.0`，Linux 上可完整构建与测试。

## 目录导航

| 目录 | 职责 |
|---|---|
| `Compiler/` | Roslyn 编译主体：缓存键、单飞、产物存储、引用集 |
| `Compilation/` | skill 侧编译服务与引用解析（`SkillCompilationService` / `SkillCompilationReferences`） |
| `CodeScripts/` | 代码块模型、语法转换、using 修复、示例与只读片段 |
| `Connect/` | **控制管道客户端 + 执行管道客户端 + 宿主会话**（`ControlPipeClient` / `ExecutionPipeClient` / `HostSession` / `ControlPipeProbe`） |
| `Errors/` | 异常 → 稳定错误码 |
| `IO/` | `AtomicJsonFile` —— 原子写，避免半截 JSON |
| `Scripts/` | `SkillCodeParser` |
| `GHAiMo/` | GH 语法分析 |
| `Mode/`、`Hosting/`、`Localization/` | 执行/编译模式枚举、进程助手、本地化 |

## 编译缓存键包含什么

盐 + compile lane + 宿主版本 + 语言 + 各源码单元内容哈希 +
宿主/外部引用的**文件内容身份**（路径 + 长度 + SHA-256）。

引用按内容而非按路径入键，是为了让"换了一个同名不同内容的 RhinoCommon"必然命中不同缓存。

产物由 **lease** 防止运行中被回收；取消或会话断裂时**隔离**而非直接删。
`AiMo.Router/ArtifactReclaimer.cs` 只在 Router 启动时扫一遍做回收。

## 单飞

`CompilerSingleFlightTests` 钉住：同一缓存键的并发编译只真正编译一次，其余等结果。

## 🔴 版本钉死不是洁癖

`AiMo.Compile.csproj` 对 Newtonsoft 等包**钉版**，因为它和 `AiMo.Editor`
**写同一个 `AiMoOutput/lib/`**：同名 dll 后写者赢，而 MSBuild 按各工程自己的增量缓存判断
"输出已最新"，看不见别人换掉了文件 —— 降级会在增量构建里随机复发、全量重建又"修好"。
2026-07-28 的真机故障即出于此。

守卫：`AiMo.Common.Tests/ProjectDependencyGuardTests` + `NewtonsoftVersionGuardTests`。
**往 `lib/` 加任何 NuGet 包前，先确认两个工程解析到同一版本。**

## 测试

`AiMo.Compile.Tests`（64 用例，2026-08-19 全绿）。
