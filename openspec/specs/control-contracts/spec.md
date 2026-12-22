# control-contracts Specification

## Purpose
界定控制面的**共享类型边界**：DTO、执行状态机与 `ControlJson` 序列化规则只能住在一个不依赖 WPF/RoslynPad/RhinoCommon/Grasshopper/AI/网络包的契约程序集里（今为 `AiMo.Common`），任何一侧都不得镜像出第二份。它回答「这个类型该放哪」，不回答「这次执行怎么跑」。

## Requirements
### Requirement: 单一控制契约程序集

控制契约类型 SHALL 只存在于控制契约程序集中，不引用 WPF/RoslynPad/RhinoCommon/Grasshopper/AI/网络包。
`AiMo.Compile`、`AiMo.Editor`、`AiMo.Rhino`、`AiMo.Grasshopper` SHALL 通过 `ProjectReference` 消费，不得源码复制控制类型。

控制契约程序集 SHALL 多目标 `net48;net8.0`。理由是 Rhino 7 只运行 .NET Framework 4.8，
而 Rhino 8 默认运行 .NET 8；.NET Framework 插件会把 Rhino 8 拉进**全局** Framework 兼容模式，
因此单一目标无法同时覆盖两代宿主。

进入 Rhino 进程的序列化库 SHALL 为 `Newtonsoft.Json`，SHALL NOT 引入 `System.Text.Json`：
后者 8.0+ 依赖的 `System.Runtime.CompilerServices.Unsafe` 6.0 与 Rhino 7 已加载的 4.0 冲突。
版本 SHALL 与目标宿主自带的版本一致。

> 🔴 **本条的后半句已被实测推翻（2026-08-30，windows-test-host）**：原文写「每代宿主各有一条版本守卫——
> 只锁 Rhino 8 的 13.0.3 不能推出 Rhino 7 上也成立」。实测递归搜过整个 `C:\Program Files\Rhino 7`，
> **一个 `Newtonsoft.Json.dll` 都没有**；Rhino 8 的 `System\` 与 `System\netcore\` 下各有一份
> 13.0.3.27908，正是我们钉的版本。⇒ net48 产物**必须自带**一份，因此不存在「与宿主版本不一致」
> 这个问题，**不需要第二条守卫**。别为了「兼容 Rhino 7」去改那个版本号 —— 那只会破坏 Rhino 8 那一边。

> ⚠️ **本条在 2026-08-27 之前处于 spec 与代码漂移状态**：spec 写着多目标 `net48;net8.0`，
> 而代码自归档 change `2026-07-27-converge-aimo-skill-control-core`（Boss 当时定案「先不用管 Rhino 7」）
> 起即为单目标 `net8.0`。DEC-1 恢复多目标要求，本条同时消除该漂移。

#### Scenario: 三端干净构建
- **GIVEN** 清空 bin/obj
- **WHEN** 分别构建 net48 与 net8.0 目标（本仓在 Linux 上加 `-p:EnableWindowsTargeting=true` 即可全量构建）
- **THEN** 两目标公共 API 一致（由 `MultiTargetGuardTests.BothTargetFrameworksExportTheSameTypes` 断言，
  直接读 PE 元数据、不加载程序集），且 AiMo.Compile/AiMo.Editor/AiMo.Rhino/AiMo.Grasshopper 均经
  ProjectReference 编译通过，无「缺 SkillRunHandle/SkillRunTargetInfo 类型」错误

#### Scenario: 执行侧不含 AI 契约
- **GIVEN** 执行项目 AiMo.Compile/AiMo.Editor/AiMo.Rhino/AiMo.Grasshopper
- **WHEN** 对其依赖图与源码执行 `rg "IAiAskClient|IAIReply"`
- **THEN** 零命中。AI 契约在仓内**已无任何实现**——`AiMo.AI.Abstractions` 连同 `AiMoToServer`/`AiMoLinux` 已于 2026-08-19 删除，业务语义转为需求说明书

#### Scenario: net48 目标不依赖 .NET Core 独有 API
- **GIVEN** 契约程序集源码
- **WHEN** 以 `net48` 目标编译
- **THEN** 不出现 `NamedPipeServerStreamAcl` / `PipeOptions.CurrentUserOnly` / `ReferenceEqualityComparer` / `string.GetHashCode(StringComparison)` / `System.Text.Json` 等 .NET Core 独有 API 的编译错误；C# 9+ 语法（`record struct`、`init`）经 `IsExternalInit` 垫片通过

#### Scenario: 声明与实现不得再次漂移
- **GIVEN** 本 spec 声明的目标框架
- **WHEN** 读取契约工程 `.csproj` 的 `TargetFrameworks`
- **THEN** 两者逐字一致；不一致即证伪（由守卫测试断言，而非人工比对）

### Requirement: v2 DTO 往返保真
所有控制 DTO SHALL 使用 `aimo.skill-run/v2` / `aimo.execution/v2`,不提供旧格式双读。任意合法 DTO 经 JSON 序列化再反序列化后,RunId、DeadlineUtc、目标键(DocumentId+InstanceId)、Unicode 文本 SHALL 保持相等。

#### Scenario: 序列化往返(PBT)
- **GIVEN** 随机 Guid / 时区偏移 / 空值边界 / 控制字符 / 长 Unicode 生成的 DTO
- **WHEN** 序列化→反序列化
- **THEN** 所有字段相等;任一字段变化或被静默忽略即证伪

#### Scenario: 拒绝旧格式帧
- **GIVEN** 旧 CreateSessionEx 格式或截断/重复字段/坏 Base64 的畸形帧
- **WHEN** 新协议解析
- **THEN** 一律拒绝;任一畸形输入被接受即证伪

### Requirement: 终态一致性
`ExecutionReport.Success` SHALL 当且仅当 `Status == Succeeded`。不可能构造 `Success=true` 且 `Status ∈ {Failed, Cancelled, TimedOut}` 的报告。RunId SHALL 在请求、控制管道、执行管道、lease、回调、报告间保持不变。

#### Scenario: 矛盾报告不可构造(PBT)
- **GIVEN** 随机组合 Status/ErrorCode/CompileSucceeded 调用构造工厂
- **WHEN** 尝试构造 Success 与终态矛盾的对象
- **THEN** 构造失败;能构造矛盾对象即证伪

### Requirement: 非-Compiling 必经态状态机
生命周期状态机 SHALL 为 `Created → Validating → AcquiringTarget → Queued → Running → Finalizing → 终态`,`Compiling` **不得**为必经态。code lane SHALL 在 `Validating` 内附 `CompilationPhase`;`Operation` kind(阶段4)SHALL 跳过编译阶段。

#### Scenario: operation 路径无编译阶段
- **GIVEN** 一个非 code 的执行(阶段4 Operation,或本阶段的状态机建模)
- **WHEN** 推进状态机
- **THEN** 不经过强制 Compiling 态;code lane 的编译体现为 Validating 内的 CompilationPhase,而非独立必经态

### Requirement: 混合模型扩展位与已启用的 Operation lane

v2 契约 SHALL 预留混合模型（OperationCatalog + 代码逃生舱）扩展位。
Request SHALL 含 `AgentId`、`ConversationId`、`ExecutionKind ∈ {Operation, CSharpCode, GhCode}`、
`TargetRef`、`ExpectedGeneration`、`UndoPolicy`、`GroundingMode ∈ {None, Summary, Delta, Full}`。
Result SHALL 含 `Payload`、`Warnings`、`Effects`、`UndoInfo`、`Grounding`、`Summary` 字段。

**`Operation` SHALL 是已启用的执行种类**，与 `CSharpCode` / `GhCode` 并列，SHALL NOT 再被视为预留枚举值。

- `Operation` 请求 SHALL 由类型化操作目录受理，SHALL NOT 走编译路径；
  该分流 SHALL 在接触宿主之前完成（Router 据 `ExecutionKind` 决定是否编译）。
- 稳定码 `OperationNotEnabled` SHALL 不再存在；目录里没有该名字的操作 SHALL 返回 `OperationNotFound`。

**本次改写理由**：原条款写「本 change 只实现 `CSharpCode/GhCode`;`Operation` 为预留枚举值(阶段4 启用)」，
并以场景断言 `Operation` 请求返回 `OperationNotEnabled`。阶段 4 早已交付：
`AiMo.Router.Core/RouterExecutionService.cs:74,243,707,764` 完整实现了 operation lane，
而 `OperationNotEnabled` 这个码**已从代码库删除**（全仓无引用）。
保留原条款等于要求实现返回一个不存在的错误码。

> 本条 SHALL NOT 改动 schema 版本串。DTO 仍为 `aimo.skill-run/v2` / `aimo.execution/v2`，
> 由「v2 DTO 往返保真」独立约束，本 change 不推翻它。

#### Scenario: Operation kind 已启用
- **GIVEN** 一个 `ExecutionKind == Operation` 且操作名已注册的请求
- **WHEN** 执行
- **THEN** 由操作目录受理并返回类型化结果；SHALL NOT 返回 `OperationNotEnabled`，SHALL NOT 当作代码编译

#### Scenario: 未注册的操作名
- **GIVEN** 一个 `ExecutionKind == Operation` 但操作名未注册的请求
- **WHEN** 执行
- **THEN** 返回 `OperationNotFound`
  （该判定由宿主侧的操作目录产生，SHALL NOT 被理解为在接触宿主之前完成 ——
  在接触宿主之前完成的只有"是否走编译"这一分流）

#### Scenario: 扩展字段往返保真(PBT)
- **GIVEN** 带 AgentId/ConversationId/ExecutionKind/GroundingMode 及可空 Payload/Effects/Grounding 的 DTO
- **WHEN** JSON 往返
- **THEN** 所有扩展字段(含 null 与枚举)保持相等

