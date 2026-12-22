# AiMo.Router.Core

> `net8.0` · 类库 · 依赖 `AiMo.Common` + `AiMo.Compile`

Router 的**编排核心**，不含任何传输代码。请求怎么被受理、怎么保证幂等、怎么被取消、
终态怎么只提交一次 —— 全在这里，因此在没有 Rhino 的 Linux 上就能被完整测到。

## 结构

| 路径 | 职责 |
|---|---|
| `RouterExecutionService.cs` | 主编排：解析目标 → 建会话 → （code lane 才）编译 → 下发执行 → 收终态 |
| `RouterTimeouts.cs` | 各阶段超时常量的单一出处 |
| `HostFaultTranslator.cs` | 宿主异常 → 稳定错误码，避免把宿主内部异常泄给调用方 |
| `Runs/RouterRunRegistry.cs` | 在飞 run 注册表。默认活跃上限 **16**，超限**直接拒绝而非排队** |
| `Runs/RouterRunEntry.cs` | 单个 run 的状态；终态由 `Interlocked.CompareExchange` 单赢家闸门发布 |
| `Runs/RouterRequestDigest.cs` | 规范化 SHA-256 请求摘要；`RunId` + 摘要构成幂等键，同 ID 不同请求被拒 |
| `Runs/RouterLifecycle.cs` | Router 关停时的取消广播与收摊 |
| `Runs/BoundedPrintSink.cs` | 有界 print 缓冲 |
| `Composer/` | GH 控制器代码脚手架（`compose` 动词的实现） |
| `Abstractions/` | `IAiMoRouter` / `IHostTransport` / `IScriptCompiler` —— 传输与编译由外部注入 |

## Composer 是独立动词

`compose` **不走执行时序**。`AiMo.Router.Dispatch` 里的 `RouterRequestDispatcher` 直接把它派到
`Composer/ComposerRuntime`，产出的是 GH 图谱规格与控制器 C# 源码，**不是一次宿主执行**。

`ComposerRuntime` 在**不传 `OutputPath`** 时，会把生成的代码原样放进
`RouterComposerResult.Code` 随 JSON 帧回传 —— 调用方不必有本机文件系统写权限。

## 两条容易踩的现状

- **重连只能取终态。** prints 攒在 `BoundedPrintSink` 里、只在终态一次性发布；
  `GetRun` 对运行中的 run 返回 `Report = null`。断线重连后在 run 结束前看不到任何输出。
- **`ConversationId` 不提供任何隔离。** 它不控制队列、租约、会话或目标；run 只按 `RunId` 索引，
  任何对话都能取消别的对话的 run。这是已定语义（用户拍板 2026-09-28：仅追踪不锁定）：它是纯
  trace / 归属字段，原样进入幂等摘要、会话绑定与终态报告，从不参与准入。

## 测试

`AiMo.Router.Tests`（213 通过 / 1 跳过，2026-08-19）。`RouterBaselineReplayTests` 需要真实
Rhino/GH 宿主，Linux 上跳过 —— 它偶尔因基线陈旧变红，**那不是回归**。
