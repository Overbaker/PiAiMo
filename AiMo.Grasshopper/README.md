# AiMo.Grasshopper → `AiMo.Grasshopper.gha`

> `net8.0-windows` · Grasshopper 组件（随 Rhino 8 安装）
> · **只引用 `AiMo.Common`**，不引用 `AiMoBridge`

Grasshopper 侧的执行宿主。GH 与 Rhino 的关键差别是：**`SolveInstance()` 由 Grasshopper 自己调度**，
所以这里要区分两种模式。

## 两种执行模式

1. **普通 GH 流程** —— 组件什么时候重算由 Grasshopper 决定，AiMo 不控制。
2. **受控执行（Agent 路径）** —— Router 请求一个已注册的 `AiMoGH` 组件，锁定文档、
   等这一次受控 Solve 结束，再把 `Print` / `Result` / 运行时间 / 错误写回 `ExecutionReport`。
   这条路径才有可等待、可回传的结构化结果。

## 画布上的 AiMoGH 只有一种：工作组件

它只有两种来源：**人手放**，或**会话在执行代码 lane 时按需创建**（画布上零 AiMoGH 时建一个，之后复用；
多个则要求指名）。2026-09-03 之前还有第二种 —— `DocumentControllerBootstrapper` 在每个 idle tick
往每份没有 AiMoGH 的文档里插的零端口「系统状态电池」，随文件保存、参与解算、要被选择器与报告特判排除。
它已整个退役（`openspec/changes/aimo-gh-status-battery-retirement`）；旧文件里写过的
`IsSystemStatusBattery` 布尔项读到即忽略，那个组件从此就是普通工作组件。守卫：
`AiMo.Concurrency.Tests/StatusBatteryRetirementGuardTests`。

同一批改动把「改文档前空不空闲」的判据抽成了纯函数 `GhSolverStateClassifier`（`AiMo.Host.Runtime`）：
从未解算过的新文档（`PreProcess` / 深度 0）**不是忙**；lane 自述里每份文档现在带 `SolverState`
（`Idle` / `Solving` / `NeverSolved`），调用方派 mutating 活之前先看它。

## 目录导航

| 目录 | 职责 |
|---|---|
| `Component/` | `AiMo.GrasshopperComponent` 及其画布外观 |
| `Connector/` | 参数分析、脚本源、DLL 装载、`ScriptRunner`、GH↔Rhino 桥 |
| `Pipeline/` | 控制/执行管道、`SessionHost`、**目标租约**（`TargetKey` / `TargetLease` / `TargetLeaseRegistry`） |
| `Operations/` | **32 条** `gh_*` typed operation + 图注册表 |
| `ScriptInstance/` | `GHCSharpScriptInstance` 抽象基类 + 数据访问 / bake / preview |
| `PrinterForm/` | 打印输出窗 |

## operation lane（32 条，全部 `@1.0.0`）

`Operations/GhOperations.cs` 的 `Groups()` 列出全部 **7 组**，与 Rhino 侧同构 ——
新增一组只需在那里加一行：`GhDocumentCanvasOperations`、`GhComponentCatalogOperations`、
`GhComponentGraphOperations`、`GhParameterSolutionOperations`、`GhCompositeGraphOperations`、
`GhDocumentLifecycleOperations`、`GhWireGraphOperations`。

| 面 | 操作 |
|---|---|
| 文档生命周期 | `gh_create_document` / `gh_open_document` / `gh_save_document`(可选 `Path` = 另存为，9.4 合并) / `gh_close_document` / `gh_get_document_info` |
| 画布 | `gh_get_canvas_state` / `gh_clear_canvas` / `gh_layout_components` / `gh_capture_preview` |
| 组件增删改 | `gh_add_component` / `gh_delete_component` / `gh_update_component` / `gh_connect_components` / `gh_disconnect_components` |
| 组件发现 | `gh_list_components` / `gh_get_component_info` / `gh_get_component_type_info` / `gh_batch_*` / `gh_search_components` / `gh_batch_search_components` / `gh_get_available_components` / `gh_list_component_categories` |
| 图谱 | `gh_build_graph` / `gh_mutate_graph` / `gh_get_graph` / `gh_clear_graph` / `gh_get_wire_graph` |
| 求解与参数 | `gh_run_solution` / `gh_expire_solution` / `gh_get_parameter_value` / `gh_set_parameter_value` |

## 租约模型（以及它现在的四个洞）

执行期租约键是**文档级**的 `TargetKey.ForRun(scope, documentId)`，`InstanceId` 被清空。
组件身份仍会被捕获，用于 code lane 的目标校验。

🔴 以下四条都在代码中定位过，不是推测（详见 `docs/TODO.md` P0）：

- **同一画布上的两个 AiMo 组件不能并发** —— 租约键是文档级的，这是上面模型的直接后果。
- **`DeadlineUtc` 没接进宿主取消令牌** —— `SessionHost` 校验了 deadline 存在，却
  `new CancellationTokenSource()` 且从不 `CancelAfter`。Rhino 侧实现了，GH 侧没有。
- **租约过期即接管** —— `TargetLeaseRegistry.cs:40` 在旧 lease 过期时直接放行新 run，
  不检查旧 run 是否已停。叠加上一条，会出现两个 run 同时改一份文档。
- **预检与获取用了不同的键** —— 预检查 `new TargetKey(documentId, instanceId)`，
  获取用清空 `InstanceId` 的 `ForRun`，因此可能"预检说就绪、实际文档已被租用"。

另有 **code lane 与 operation lane 的多文档解析策略不一致**：code lane 已 fail-closed
（`GrasshopperTargetSelector.cs:137`），operation lane 仍是独立实现（`Pipeline/SessionHost.cs:394`），
歧义被压成 `TargetDocumentNotFound`。以及 **无组件执行不校验会话冻结的目标**
（`SessionHost.cs:445` 的比对挂在 `runner != null` 下，无组件会话没有 runner）—— 锁 A 改 B。

## 安装

**别再手拷 `.gha` 进 GH 的 `Libraries`。** Grasshopper 已从 `.rhp` 所在目录扫到它；
重复安装会弹模态框堵死 UI 线程。

## 已知缺口

会话执行管道（`Pipeline/PipeServer.cs`）同样**无显式 ACL**，与 Rhino 侧同源。
