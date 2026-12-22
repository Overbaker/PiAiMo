# AiMo.Common

> `net8.0` · 类库 · 被**所有**其他工程引用（`AiMo.Grasshopper` 只引用它一个）

跨进程共享的**控制面真源**：DTO、状态机、operation 目录、会话/目标模型、管道协议。
Router、Rhino 宿主、GH 宿主、桌面 Runtime 各跑在不同进程里，它们对"一次执行长什么样"的理解
全部来自这一份程序集 —— 所以这里的任何改动都是**协议改动**，不是内部重构。

## 目录导航

| 目录 | 承担什么 | 关键类型 |
|---|---|---|
| `Execution/` | 一次执行的完整生命周期 | `ExecutionRequest` / `ExecutionReport` / `ExecutionStatus` / `ExecutionStateMachine` / `ExecutionKind` |
| `Operations/` | operation lane 的注册与分派契约 | `OperationCatalog` / `OperationGroup` / `OperationHost` / `OperationSchema` / `CapabilityRegistry` |
| `Transport/` | 管道命名、分帧、控制/执行两条协议 | `ControlPipeNames` / `PipeFraming` / `ControlPipeProtocol` / `ExecutionPipeProtocol` / `ControlListenerPool` |
| `Router/` | 第一跳（Router 管道）的帧与宿主描述 | `RouterPipeFrames` / `RouterControlPipeProtocol` / `HostInstanceDescriptor` |
| `Session/` | 会话身份与绑定持久化 | `ControlSessionId` / `SessionBinding` / `SessionBindingStore` |
| `Targeting/` | 打到哪个文档/组件上 | `TargetHandle` / `TargetScope` / `SkillRunTargetSelector` / `GrasshopperTargetSelector` / `RhinoDocumentIdentityMap` |
| `Canvas/` | GH 画布报告与连线图 DTO | `WireGraphDtos` / `WireBuilder` / `GhUnitPartitioner` / `WireGraphPayloadBudget` |
| `Grasshopper/` | GH 脚本包的序列化形态 | `GhScriptPackage` / `GhScriptPackageIO` |
| `Threading/` | 宿主 UI 线程调度 | `UiDispatcher`（共享单例，见下） |

## 三条不可绕过的约束

1. **状态机没有 `Compiling` 必经态。** code lane 的编译是 `Validating` 内的
   `CompilationPhase`（`None/Parsing/Compiling/Succeeded/Failed`），不是一个独立状态。
   这是刻意判定，别"顺手补齐"。真源：`Execution/ExecutionStatus.cs` + `ExecutionStateMachine.cs`。
2. **`OperationGroup` 的 scope 只声明一次。** 子类只能调 `Add<TParameters,TResult>()`，
   拿不到报告、undo、effects、grounding 的任何入口 —— 那些由 `OperationHost` 统一施加。
   每条操作各自重复声明 scope 时，写错的那条会安静地变成"该会话永远调不到"，
   却照样出现在 `describe_capabilities` 里。
3. **`UiDispatcher` 必须共享。** 裸 `InvokeAndWait` 并发会堵死宿主 UI 委托队列
   （2026-07-27 实测 10 并发全挂）。宿主侧一律经这个共享调度器。

## 测试

`AiMo.Common.Tests`（458 用例，2026-08-19 实测全绿）。其中数条是**守卫测试**，
不是普通单测，改动前先看它们在钉什么：

- `PublicApiBaselineTests` —— 公共 API 面基线，加/删公共成员会红
- `OperationRegistrationInvariantTests` / `OperationSchemaMapTests` —— 注册面即受理面
- `NewtonsoftVersionGuardTests` —— 进 Rhino 进程的包必须 == 宿主自带版本（Newtonsoft 13.0.3）
- `ProjectDependencyGuardTests` —— `AiMoOutput/lib/` 双写者的版本一致性（见根 ReadMe 第 2.2 节）
- `DocumentEnumerationGuardTests` —— 禁止绕过唯一文档枚举点
- `RhinoMcpParityTests` —— 与官方 `mcneel/RhinoMCP` 的命令面对齐（**只到名称级**）
