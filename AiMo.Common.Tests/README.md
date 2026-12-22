# AiMo.Common.Tests

> `net8.0` · **458 用例**（2026-08-19 实测全绿，Linux）· 全库最大的一个测试工程

覆盖共享控制面：协议分帧、状态机不变量、operation 目录、目标解析、画布 DTO、会话绑定。

## 这里有一半是「守卫测试」，不是单测

守卫测试钉的是**结构性约定**，改动前先搞清它在拦什么，别直接改断言：

| 测试 | 钉住什么 | 撞红时通常意味着 |
|---|---|---|
| `PublicApiBaselineTests` | 公共 API 面基线 | 你加/删/改了公共成员 —— 那是协议改动 |
| `ProjectDependencyGuardTests` | 工程引用与包版本一致性 | `AiMoOutput/lib/` 的双写者要打架了 |
| `NewtonsoftVersionGuardTests` | Newtonsoft == 宿主自带 13.0.3 | 高版本编译全绿、装载即 `MissingMethodException` |
| `DocumentEnumerationGuardTests` | 文档枚举只走唯一入口 | 有人绕开了 `CopyTo` 减 `IsDeleted` 那条正解 |
| `OperationRegistrationInvariantTests` | 注册面即受理面 | 注册与 `describe_capabilities` 分叉了 |
| `GhWireGraphSourceGuardTests` | 连线图数据来源单一 | 有第二条抽取路径长出来了 |
| `CanvasContractGuardTests` | 画布 DTO 契约 | 字段被隐式改形 |

## 属性测试（PBT）

`CanvasWireGraphPropertyTests`、`CanvasUnavailabilityPropertyTests`、
`Support/Generators.cs` 提供生成器。

> ⚠️ **纯核 PBT 绿 ≠ 调用点成立** —— PBT 只覆盖被测函数本身，宿主里怎么调它是另一回事。

## parity

`RhinoMcpParityTests` 对齐官方 `mcneel/RhinoMCP`。
**只到命令名称级** —— 它比的是名字，不是参数面或结果面。别把它当"行为等价"的证据。
基线目前住在已归档的 change 目录里，测试会跨 active 与 dated archive 两处动态解析。

## 跑

```bash
dotnet test AiMo.Common.Tests/AiMo.Common.Tests.csproj
```
