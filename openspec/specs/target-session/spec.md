# target-session Specification

## Purpose
规定目标如何被**解析、绑定并串行使用**：Rhino/GH 的单写 FIFO 执行队列、GH 文档租约与 UI 线程约束、会话与目标的绑定关系，以及宿主不得为自身就绪污染用户画布。

## Requirements

### Requirement: Rhino 单写串行化
AiMo.Rhino SHALL 删除跨 session 共享的 `RhinoExecutor`;所有 session 注入同一 FIFO 单写执行队列,同时执行脚本数 SHALL 恒为 1,每次执行使用独立 RunContext/Executor/报告对象。

#### Scenario: 并发 Rhino 执行不重叠(PBT)
- **GIVEN** 多个 session 并发提交 skill-run,executor 带随机延迟与计数器
- **WHEN** 压测执行
- **THEN** 活动执行计数恒 ≤1、执行时间区间不重叠、报告与打印不串 runId;并行度 >1 或 FIFO 乱序即证伪

### Requirement: GH 目标 lease 原子性

GH session 创建 SHALL 携带 RunId 与 DeadlineUtc。

**租约键 SHALL 规范化到文档级**：任意非 Host scope SHALL 映射到 `(DocumentId, 空 InstanceId)`，
Host scope SHALL 映射到唯一 host 键。同一规范化键任意时刻 SHALL ≤1 有效 lease。
**预检、获取、释放、注销 SHALL 经同一个 `TargetKey.ForRun` 工厂求键**，SHALL NOT 各自构造。
理由：同一 GH 文档上的两个组件改的是同一份文档，按 InstanceId 分键等于放行并发改写。

**准入点 SHALL 唯一**：租约获取 SHALL 只发生在 `ExecuteRun`，且 SHALL 在冻结目标复验通过之后。
建会话期 SHALL NOT 做租约准入——那既非运行准入，又是一个 TOCTOU 窗口。

**过期 SHALL NOT 蕴含终止**。lease 的可接管性 SHALL 由**终止围栏**判定而非时间戳：
围栏 SHALL 在生产者返回**且**全部宿主工作票据关闭后才完成；
取消已被接受、deadline 已过、generation 已递增，**任何一项都 SHALL NOT 使围栏完成**。
围栏未完成时，`TryAcquire` SHALL 返回 `TargetAiMoGHBusy`，`IsHeld` SHALL 报持有中。

围栏已完成但显式释放缺失的陈旧 lease SHALL 可被惰性回收——否则一次错过释放的故障会把目标永久占死。
释放需 key+runId 双匹配（防 ABA）；lease 在成功/失败/取消/超时/断管/关文档路径 SHALL 幂等释放。

#### Scenario: 同目标并发只放行一个(PBT)
- **GIVEN** 大量相同/不同 key 的并发 acquire/cancel/release 交错
- **WHEN** 执行
- **THEN** 相同 key 活跃区间不重叠;第二个并发请求稳定返回 `TargetAiMoGHBusy`;检测到重叠即证伪

#### Scenario: 同文档不同组件必须互斥
- **GIVEN** 一份 GH 文档上有两个 AiMoGH 组件，各自发起一次 run
- **WHEN** 两者并发获取租约
- **THEN** 恰好一个成功，另一个得到 `TargetAiMoGHBusy`；两者都成功即证伪

#### Scenario: 过期但仍在跑的 owner 不可被接管
- **GIVEN** run A 持有租约，时钟推进越过其 DeadlineUtc，A 的宿主工作票据仍未关闭
- **WHEN** run B 尝试获取同一目标，且期间 A 被取消
- **THEN** B 持续得到 `TargetAiMoGHBusy`，`IsHeld` 持续为真；**取消本身 SHALL NOT 改变这一点**
- **AND** A 的生产者返回且末个票据关闭后，B 方可获取；A 迟到的释放 SHALL NOT 移除 B 的租约

#### Scenario: 围栏已完成的陈旧 lease 可回收
- **GIVEN** 一个围栏已完成但显式释放缺失的 lease
- **WHEN** 新 run 请求该目标
- **THEN** 陈旧 lease 被惰性回收并放行新 run；永久占死即证伪

#### Scenario: 组件报告早到而下游仍在解算
- **GIVEN** 当前组件已经返回报告，但同一次文档解算仍有下游组件或嵌套工作未返回
- **WHEN** 另一个 run 请求同一文档
- **THEN** 原工作票据 SHALL 继续持有租约，竞争者不得进入；报告完成 SHALL NOT 被当作宿主终止

#### Scenario: 预检与获取同键(PBT)
- **GIVEN** 随机 scope、DocumentId 与任意 InstanceId
- **WHEN** 分别求预检键与获取键
- **THEN** 两者逐字段相等；任一路径自行构造键即证伪

#### Scenario: lease 无泄漏
- **GIVEN** 在每个 await 点随机取消/断管/关文档
- **WHEN** 测试结束
- **THEN** TargetLeaseRegistry 为空且释放计数为 1

### Requirement: GH generation fence 与 UI 线程约束
取消/超时 SHALL 递增目标 generation,已排队但未触发的 solution 回调 SHALL 变为 no-op(回调须同时匹配 runId 与 generation)。所有 GH 组件写操作(busy/ready/error、参数维护、runtime message、ExpireSolution)SHALL 在 GH UI 线程经 `GhUiDispatcher` 提交,禁止在 pipe 工作线程直接写。

#### Scenario: 迟到回调不污染新 run(PBT)
- **GIVEN** 随机排列超时/重新获取 lease/BeforeSolve/AfterSolve/旧回调
- **WHEN** 执行
- **THEN** 旧 generation 回调不能修改新 run 的状态/脚本/结果;被改写即证伪

#### Scenario: 组件写全在 UI 线程(PBT)
- **GIVEN** 记录线程 ID 的 fake dispatcher
- **WHEN** 运行随机成功/失败路径
- **THEN** 任何组件写操作出现在非 UI 线程即证伪

### Requirement: 状态机单向前进

生命周期状态 SHALL 只能沿 `Created→Validating→AcquiringTarget→Queued→Running→Finalizing→终态` 前进，
终态不可再转换。`Compiling` 不得为必经态（code lane 的编译为 `Validating` 内的 `CompilationPhase`）。

终态 SHALL 为五个：`Succeeded`、`Failed`、`Cancelled`、`TimedOut`、`InputRequired`。

- `InputRequired` SHALL **只能由 `Running` 直接抵达**，SHALL NOT 经 `Finalizing`。
- `InputRequired` SHALL NOT 进入活动态主序，因此活动态仍严格沿主序前进一步。
- 终态提交 SHALL 按"能否迁移"推出是否补 `Finalizing`，SHALL NOT 按终态名写死：
  仅当"从当前状态到不了、但站上 `Finalizing` 就到得了"时才补。

> **单一权威**：`InputRequired` **自身**的语义（不可逆、非故障、空 `ErrorCode`、不可由故障工厂构造）
> 由 `interactive-input` 定义，本条 SHALL NOT 重复定义它，只声明它在**生命周期状态机**中的位置。
> 二者若将来发生分歧，以 `interactive-input` 为准。

**本次改写理由**：原条款的终态只列四个（见其场景），而本 change 落地的 `InputRequired`
是第五个终态且**不经 `Finalizing`**。原先无条件先补 `Finalizing` 再迁移的写法会让这条终态
**提交不了** —— 提交点会走进"已有终态先到"的分支、返回旧报告。规则已下沉进
`RunStateTracker.TryCommitTerminal`，本条把它写成规范。

#### Scenario: 终态不可逆
- **GIVEN** 已达 `Succeeded`/`Failed`/`Cancelled`/`TimedOut`/`InputRequired` 的 run
- **WHEN** 尝试再次转换状态
- **THEN** 拒绝转换

#### Scenario: InputRequired 由 Running 直接提交
- **GIVEN** 一个处于 `Running` 的 run
- **WHEN** 提交 `InputRequired` 终态
- **THEN** 提交成功；SHALL NOT 因中间态缺失而被判为"已有终态先到"

#### Scenario: 活动序不含 InputRequired
- **GIVEN** 活动态主序
- **WHEN** 检查其中是否含 `InputRequired`
- **THEN** 不含

### Requirement: per-run undo checkpoint
每个 mutating run SHALL 恰有一个已关闭的 undo checkpoint(Rhino 用 `BeginUndoRecord/EndUndoRecord`,GH 用 GH 原生 undo);超时/取消后该 run 的几何副作用 SHALL 可一步撤销;不可保证完整撤销的路径 SHALL 返回 `UndoInfo.Complete=false`,不得伪装完整可撤销。

#### Scenario: 超时后一步撤销(PBT)
- **GIVEN** 一个产生几何副作用后超时/取消的 run
- **WHEN** 检查 undo 记录
- **THEN** 存在恰好一个已关闭 undo checkpoint 可一步撤销该 run;或明确 `UndoInfo.Complete=false`;成功/失败/取消/断管路径均可验证

### Requirement: Rhino 建会话 SHALL 尊重请求的选择器与 scope

Rhino 的控制端点 SHALL 把**完整的目标选择器与 scope** 传递给会话建立逻辑。

请求 SHALL 携带目标文档标识；Rhino 执行前 SHALL 按该标识捕获并校验目标文档，命中则针对该文档执行，
不命中 SHALL 报 `TargetChanged` / `TargetDocumentNotFound`，**禁止静默落到 `RhinoDoc.ActiveDoc`**。

请求指定了选择器却解析不到时 SHALL 以稳定码失败，SHALL NOT 回落到活动文档。

- `ActiveDoc` SHALL 仅在请求**未指定任何选择器**时被捕获。
- 执行路径上 `RhinoDoc.ActiveDoc` 只在唯一捕获点出现的既有守卫 SHALL 保留，并 SHALL 收紧为上述条件形式。
- 请求携带的 scope SHALL 被记入会话绑定，SHALL NOT 硬编码为 `RhinoDocument` ——
  绑定里存的层级正是 resume 用来重建**同一层级**会话的依据，写死会让每次恢复都退化成文档级。
- Rhino 会话 SHALL 拒绝 `GhDocument` / `GhComponent` 这两档：它们指名的是 Grasshopper 目标。
  静默改档比拒绝更坏 —— 调用方会拿到一个语义与自己所求不同的会话却收不到任何提示。

**本次改写理由**：原条款只约束「文档 id」，而先前实现向下只传递 `AgentId` 与 `ConversationId`、
丢弃选择器与 scope，并无条件捕获 `ActiveDoc` —— 于是一次 run 可能在错误的文档上执行且不报错。
Grasshopper 侧一直是正确的，本要求消除两侧的不对称。
原条款文字里的「v2 请求」随块 1 的 v2→v3 替换一并去掉版本绑定；**要求本身不变**。

#### Scenario: 排队期间切换活动文档不漂移(PBT)
- **GIVEN** 打开多个 RhinoDoc，请求捕获了明确的目标文档标识，排队期间用户切换 active doc
- **WHEN** 执行
- **THEN** 执行命中请求捕获的目标文档，或明确拒绝；落到别的(active)文档即证伪

#### Scenario: 指定非活动文档
- **GIVEN** 请求指名一个非活动文档
- **WHEN** 建立会话
- **THEN** 会话目标是被指名的文档

#### Scenario: 指定的文档不存在则失败
- **GIVEN** 请求指名一个不存在的文档
- **WHEN** 建立会话
- **THEN** 以稳定码失败，SHALL NOT 回落到活动文档

#### Scenario: 未指定时才用活动文档
- **GIVEN** 请求不含任何选择器
- **WHEN** 建立会话
- **THEN** 捕获活动文档，行为与先前一致

#### Scenario: Rhino 会话拒绝 Grasshopper 的 scope
- **GIVEN** 一个 `Scope` 为 `GhDocument` 或 `GhComponent` 的 Rhino 建会话请求
- **WHEN** 建立会话
- **THEN** 以稳定码拒绝；SHALL NOT 当作普通 Rhino 会话照常建起来

### Requirement: Grasshopper 的两条 lane SHALL 用同一套文档解析

代码 lane（`GhComponent`）与 operation lane（`GhDocument`）在解析目标画布时 SHALL 使用**同一条规则**：
请求未指名画布且当前开着多块时 SHALL fail-closed 并以稳定码报文档级歧义，
SHALL NOT 以"唯一活动画布"替调用方消歧。拒绝理由 SHALL 列出候选，否则调用方无从知道该指名哪一个。

**两条 lane SHALL 共用同一份解析实现，并逐字返回同一套错误码**：
重名 SHALL 报 `AmbiguousTargetDocumentName`，未指名而开着多块 SHALL 报 `MultipleAiMoGHRegistered`。
operation lane SHALL NOT 把歧义压成 `TargetDocumentNotFound`——那让"没有"和"太多"无法区分，
调用方据此无法决定是该新建还是该指名。
**SHALL NOT 存在第二份文档解析实现**；结构性守卫 SHALL 证伪其复活。

Grasshopper 会话作用的 **Rhino 文档** SHALL 可由请求单独指名，并 SHALL 与画布文档分开表达 ——
GH 会话同时有两个文档身份，用一个字段装不下。
调用方未指名时才 SHALL 回落到捕获活动 Rhino 文档；目标一旦在建会话时定下就 SHALL 冻住，
其后按 id 复验（与组件会话同一条规则）。

**本次改写理由**：两条 lane 此前策略相反 —— code lane 优先选唯一活动画布并报成功，
operation lane 是 ≠1 即拒。真机实测（2026-07-28，画布 2 块）：
同一个不指名的写法，code lane `Succeeded`、operation lane `TargetDocumentNotFound`，
调用方无从预料自己落在哪。「优先唯一活动画布」正是本 change 在 Rhino 侧明令禁止的静默回落，
只是换了个 lane 出现。另外 GH 会话的 Rhino 目标此前**根本传不下去**，只能捕获 `ActiveDoc`，
调用方表达的意图被静默丢弃。

**2026-08-07 补记**：code lane 已按本条 fail-closed，**operation lane 仍是独立实现**，
歧义仍被压成 `TargetDocumentNotFound`。本条从"策略相反"收紧为"同一实现、同一套码"。

#### Scenario: 多块画布且不指名时不猜
- **GIVEN** 开着两块画布，请求未指名文档 id 或名称
- **WHEN** 任一条 lane 解析目标
- **THEN** 两条 lane 都以文档级歧义拒绝，且理由里列出两块画布；SHALL NOT 任选其一

#### Scenario: 两条 lane 错误码逐字相同(PBT)
- **GIVEN** 随机生成的文档候选集（含重名、空集、多块）与随机选择器
- **WHEN** 两条 lane 分别解析
- **THEN** 状态码与选中文档逐字段相同；任一维度出现分歧即证伪

#### Scenario: 指名的 Rhino 文档被采纳
- **GIVEN** 一个指名了 Rhino 目标文档的 Grasshopper 建会话请求
- **WHEN** 建立会话
- **THEN** 会话的 Rhino 目标是被指名的那个；SHALL NOT 捕获当时恰好活动的文档

### Requirement: 执行帧 SHALL 复验会话冻结的目标身份

会话建立时冻结的 **scope 与目标身份** SHALL 在每一个执行帧被复验，**且 SHALL 先于租约获取**。
复验 SHALL 覆盖 scope、目标种类、Rhino 文档 id、GH 文档 id 与组件 id；
名称是描述性的，SHALL NOT 参与判定。不匹配 SHALL 以 `TargetChanged` 拒绝。

复验 SHALL 覆盖**两条 lane**，包括无组件（operation）会话——
无组件会话没有 runner，若把复验挂在"runner 非 null"上，该分支等于无人看守。

通过复验后，下游 SHALL 只收到由冻结目标规范化而来的选择器，SHALL NOT 收到原始请求选择器。
理由：锁的是冻结目标，若把未经规范化的请求交给执行器，锁与改的可以是两份不同文档。

#### Scenario: 会话属 A 而帧点名 B
- **GIVEN** 一个冻结在文档 A 上的无组件会话
- **WHEN** 收到一个点名文档 B 的执行帧
- **THEN** 以 `TargetChanged` 拒绝；文档 B SHALL NOT 被修改；A 的租约 SHALL NOT 被转移

#### Scenario: 伪造 scope 不能绕过文档租约
- **GIVEN** 一个冻结在 `GhDocument` scope 的会话
- **WHEN** 执行帧声称自己是 `Host` scope
- **THEN** 以 `TargetChanged` 拒绝；SHALL NOT 因 scope 不同而求出另一个租约键

#### Scenario: 身份逐维复验(PBT)
- **GIVEN** 一个合法会话，逐一独立变异 scope / 种类 / 各 id（含空↔非空跃迁）
- **WHEN** 提交执行帧
- **THEN** 任一维度不匹配即 `TargetChanged`；全匹配时下游收到的选择器等于冻结目标的规范化结果

### Requirement: 宿主 SHALL NOT 为自身就绪而向用户画布插入对象

Grasshopper 宿主 SHALL NOT 在插件加载、空闲事件或画布事件上自动向任何打开的文档插入 AiMo 对象，
也 SHALL NOT 为此替用户新建文档。画布上的 AiMoGH 组件 SHALL 只有两种来源：
**人手放置**，或**代码 lane 的会话在执行需要时按需创建**。

理由：此前宿主在每一份没有 AiMoGH 的文档里自动插入一个零端口的「系统状态电池」用于显示链路状态。
它是一个真实的、参与解算、随文件保存的对象 —— 用户没做任何操作，文件就变了，
拿到没装本插件的机器上打开会缺件。链路状态已由实例发现逐 lane 报告，画布就绪已由唤起算子保证，
这个对象没有剩下任何职能。

会话按需创建的工作组件 SHALL 落在不与既有对象重叠的位置，且该计算 SHALL NOT 依赖画布上已有任何 AiMo 对象。

读取旧版本保存的、带有状态电池标志的文件时，宿主 SHALL 把该组件当作普通工作组件加载，
SHALL NOT 因该标志失败、也 SHALL NOT 再据此分叉任何行为。

#### Scenario: 打开并保存用户文件不改变对象集合
- **GIVEN** 本插件已加载，用户打开一份不含 AiMoGH 的 `.gh`
- **WHEN** 不做任何操作直接保存
- **THEN** 文件中的对象集合与打开前逐一相同

#### Scenario: 新建画布不含 AiMo 对象
- **GIVEN** 本插件已加载
- **WHEN** 新建一份空画布并等待若干空闲周期
- **THEN** 画布对象数为 0

#### Scenario: 代码 lane 首次执行时才出现工作组件
- **GIVEN** 一份零 AiMoGH 的画布
- **WHEN** 发起一次不指名组件的代码 lane 执行
- **THEN** 执行成功，画布上恰好一个 AiMoGH，且它就是脚本落点；再执行一次，组件数不增

#### Scenario: 旧文件里的状态电池当普通组件用
- **GIVEN** 一份由旧版本保存、含状态电池标志的 `.gh`
- **WHEN** 加载它并向该组件安装一个带端口的脚本
- **THEN** 加载不报错，脚本安装成功且端口正常维护

### Requirement: 解算态的空闲判据 SHALL 把「从未解算」视同空闲

宿主在改动文档前判断其是否空闲时，SHALL 使用一个三态分类：`Idle`（解算已结束或已中止）、
`NeverSolved`（尚未开始过任何解算，即前处理态且解算深度为 0）、`Solving`（其余，含深度大于 0 的前处理态）。
`Idle` 与 `NeverSolved` SHALL 都允许直接改动；只有 `Solving` SHALL 走「排队到本次解算结束后」的路径。

理由：此前把「前处理态」一律当成「正在解算」，于是一份从未解算过的新文档被送进排队路径，
等一次可能根本不会发生的解算，超时后以「目标忙」收场 —— 而它不是忙，是还没开始过。

该分类 SHALL 是一个不依赖宿主程序集的纯函数，以便在无宿主的测试工程里验证。

#### Scenario: 新文档不被判忙
- **GIVEN** 一份从未解算过的文档（前处理态、解算深度 0）
- **WHEN** 会话需要在其上创建工作组件
- **THEN** 立即创建，不进入排队等待

#### Scenario: 解算中的文档仍排队
- **GIVEN** 一份前处理态且解算深度大于 0 的文档
- **WHEN** 会话需要改动它
- **THEN** 走排队路径，改动发生在本次解算结束之后
