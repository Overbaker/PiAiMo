# AiMo.Concurrency.Tests

> `net8.0` · **137 用例**（2026-08-19 实测全绿）

并发原语与**宿主线程/目标隔离的守卫**。名字叫 Concurrency，但一半内容是"别让某个调用点长歪"。

## 守卫测试

| 测试 | 钉住什么 |
|---|---|
| `TargetIsolationGuardTests` | **`RhinoDoc.ActiveDoc` 只允许在唯一捕获点出现** —— 这条一破，Agent 就会静默打错文档 |
| `ThreadRootGuardTests` | 宿主执行只能从约定的线程根进入 |
| `DocumentLeaseKeyTests` | 租约键的构造方式统一（GH 预检/获取用不同键的缺陷就出在这类分叉） |
| `CommandAdmissionBehaviourTests` / `RunCommandArmingTests` | Rhino 命令准入与武装时序 |

## 并发原语

`UiDispatcherTests` —— **共享 `UiDispatcher` 是必须的**。
裸 `InvokeAndWait` 并发会堵死宿主 UI 委托队列（2026-07-27 实测 10 并发全挂，改共享调度器后全绿）。

`ConcurrencyPrimitivesTests`、`DisposableSlotTests`、`RunUndoScopeTests`。

## 文档解析

`RhinoDocumentIdentityMapTests` / `RhinoDocumentResolverTests` / `SessionTargetChoiceTests`
—— 目标选择器在多文档、空选择器、歧义三种输入下的行为。

## 跑

```bash
dotnet test AiMo.Concurrency.Tests/AiMo.Concurrency.Tests.csproj
```
