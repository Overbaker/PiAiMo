# AiMo.Rhino → `AiMo.Rhino.rhp`

> `net8.0-windows` · Rhino **8** 插件（Rhino 7 装不上：它是 .NET Framework）
> · `AssemblyName` 是 **`AiMo3D`**，不是 `AiMo.Rhino` —— 分发产物就叫 `AiMo.Rhino.rhp`，别"顺手修正"

Rhino 侧的执行宿主。同时服务两条互不相干的路径：

- **Agent 路径**：`ControlPipeServer` 接 Router 的控制管道 → `SessionHost` 建会话 → 会话执行管道跑请求
- **编辑器路径**：`AiMoCommand`（Rhino 命令 `AiMo`）起 Pipeline Server 并拉起 `AiMoWindows.exe`

## 目录导航

| 目录 | 职责 |
|---|---|
| `Main/` | 插件入口、Rhino 命令、外部进程拉起、`RhinoExecutor` |
| `Pipeline/` | **两条管道 + 执行队列 + undo + 文档解析**，Agent 路径的主体 |
| `Operations/` | operation lane 的 **44 条** typed operation，按 7 个 `OperationGroup` 注册 |
| `ScriptInstance/` | `CSharpScriptInstance` 抽象基类 + bake/link/select/preview 辅助 |
| `Preview/` | WinForms 预览窗与几何预览器 |

## operation lane：注册面即受理面

`Operations/RhinoOperations.cs` 的 `Groups()` 列出全部 7 组，**新增一组只需在这里加一行**。
`describe_capabilities` 反射的就是这份活体注册，所以两者不可能对不上；忘了加，parity 报告会当场变红。

已注册 44 条，分组如下。**版本不再是清一色 `@1.0.0`** ——
`execute_rhinoscript_python_code` 在 2026-08-21 起是 `@2.0.0`（参数面新增必填的显式 opt-in），
且**同名算子恒为单一版本**，`1.0.0` 已不可解析。活的版本以 `describe_capabilities` 为准。

| 组 | 覆盖 |
|---|---|
| `DocumentObjectOperations` | `create_object(s)` / `modify_object(s)` / `delete_object` / `get_object_info` |
| `ObjectQueryOperations` | `get_objects` / `query_objects` / `get_objects_info` / 属性读写 |
| `AnalysisSelectionLayerOperations` | `analyze_objects` / `measure_objects` / `select_objects` / `select_by_query` / 图层增删 |
| `AutomationHistoryViewportOperations` | `run_command` / `execute_rhinoscript_python_code` / `undo` / `redo` / `capture_viewport` |
| `BooleanOperations` | `boolean_union` / `_difference` / `_intersection` |
| `CurveGeometryOperations` | `extrude_curve` / `loft` / `sweep1` / `pipe` / `offset_curve` / `split_curve` / `project_curve` / `intersect_curves` / `section_profile` |
| `DocumentLifecycleOperations` | `new_document` / `open_document` / `save_document`(可选 `Path` = 另存为，9.4 合并) / `export_snapshot` |

> ⚠️ `execute_rhinoscript_python_code` 与 `run_command` 是**完整的代码逃生舱**：
> 有它们在，operation 面在能力上等价于本机任意代码执行。做任何"限制能力面"的设计前先认清这一点。
>
> **选用顺序上，这两条排在最后一档**：仅当人明确要求该形态时才走。（其中只有 Python 那条在请求里要求显式声明；`run_command` 的同类约束尚未落地，见 `openspec/changes/aimo-operation-first-lane-policy` 的显式待决项。）顺序本身只在 `skills/aimo/SKILL.md` 的 *Lane precedence* 一处陈述，此处不复述。

## 三条必须知道的宿主约束

1. **`ObjectTable` 的两种取法都不等于"存活对象"。** `foreach` 漏隐藏对象与关闭图层（检测不到新建）；
   `CopyTo`/`AllObjects` 含墓碑（检测不到删除）。**正解 = `CopyTo` 减 `IsDeleted`**。
   这条已经咬过四次，第四次是第二次的修复造成的。守卫在 `AiMo.Common.Tests/DocumentEnumerationGuardTests`。
2. **目标文档在建会话时捕获并固定**，此后每次执行按该运行时身份校验，漂移即拒；执行落在 UI 线程。
   `RhinoDoc.ActiveDoc` 只允许在唯一捕获点出现，由 `AiMo.Concurrency.Tests/TargetIsolationGuardTests` 守住。
   （第三方 GH 组件内部读 `ActiveDoc` 拦不住，那是外部边界。）
3. **mutating operation 走 `TargetGeneration` 乐观并发**（`RhinoTargetGenerations.cs`）。
   删除/新增检测出错时，第一个受害者就是它 —— 见第 1 条。

## 已知缺口

- **会话执行管道无显式 ACL**：`Pipeline/PipeServer.cs` 用 `new NamedPipeServerStream(...)` 默认构造。
  控制管道（`ControlPipeServer.cs:109`）已加固，只剩这一处。见 `docs/TODO.md` P0。
- **多 Rhino 进程共用管道名**：请求随机落到其中一个，且不报错。MVP 决定不修。

## 构建

只能在 Windows + 装了 Rhino 8 的机器上构建。**构建前必须先停 Rhino**（文件占用）。
产物落 `$(SolutionDir)AiMoOutput\` —— 🔴 单独 `dotnet build AiMo.Rhino.csproj` 会静默落进
`AiMo.Rhino/AiMoOutput/`，而构建照样报 0 错误。
