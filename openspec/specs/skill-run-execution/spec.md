# skill-run-execution Specification

## Purpose
规定**一次受控执行**的完整语义，且不绑定任何一种传输：截止时间与取消、恰好一份终态报告、不建 UI、排队与单写不变量、目录扫描的取消边界。传输换了（per-call CLI → 常驻 Router），这些要求一个字都不该变。

## Requirements

### Requirement: 截止时间与取消

未在 `DeadlineUtc` 前完成的运行最终状态 SHALL 只能是 `Cancelled` 或 `TimedOut`。旧请求含 AutoRun/ShowWindow 等未知字段 SHALL 按 `InvalidRequest` 拒绝,不静默忽略、不无限等待。

**每一条执行路径 SHALL 把 `DeadlineUtc` 真正武装进传给宿主的取消令牌**，
两个宿主 SHALL 共用同一个取消范围实现，SHALL NOT 各自实现——它们已经因此分叉过一次。
仅校验 deadline 存在而不武装 SHALL 视为违反本条。
会话端点 SHALL NOT 接受缺失 `DeadlineUtc` 的执行帧：第一跳拒了而端点自己不拒，
等于给直连该端点的客户端留了一条无界运行的路。

**取消 SHALL NOT 被当作终止**。deadline 触发取消后：
- 宿主工作 SHALL 继续按协作点让出，SHALL NOT 被假定已停止
- 目标租约 SHALL 保持持有，直到终止围栏完成（见 `target-session` 的「GH 目标 lease 原子性」）
- 终态原因 SHALL 可区分 deadline 触发与外部显式取消，且**恰好一个原因胜出**

#### Scenario: 超时收敛(PBT)
- **GIVEN** 随机延迟编译/连接/执行并推进虚拟时钟越过 DeadlineUtc
- **WHEN** 观察最终状态
- **THEN** 状态为 Cancelled 或 TimedOut;仍返回 Succeeded/Running 或永久挂起即证伪

#### Scenario: 有限 deadline 必然武装(PBT)
- **GIVEN** 随机的将来/已过期 deadline，配合可注入的时钟与定时器
- **WHEN** 执行帧被受理
- **THEN** 令牌在 deadline 到点必然进入取消态；存在任一有限 deadline 从不触发即证伪

#### Scenario: 取消原因恰好一个胜出(PBT)
- **GIVEN** 随机交错 deadline 触发、外部取消与 dispose
- **WHEN** 观察取消原因
- **THEN** 恰好一个原因胜出且此后不变

#### Scenario: deadline 到点不释放租约
- **GIVEN** 一个持有目标租约的 GH run，其 deadline 到点触发取消
- **WHEN** 宿主工作尚未返回
- **THEN** 租约仍被持有，竞争者得到 `TargetAiMoGHBusy`；租约被释放即证伪

#### Scenario: 会话端点拒绝无 deadline 的帧
- **GIVEN** 一个直连会话管道、不带 `DeadlineUtc` 的执行帧
- **WHEN** 端点受理
- **THEN** 以 `InvalidRequest` 拒绝；被受理并进入无界运行即证伪

#### Scenario: UI 排队中取消不得迟到修改
- **GIVEN** 合法请求已进入 UI 等待且尚未执行宿主动作
- **WHEN** deadline 或显式取消先到达
- **THEN** 等待动作之后 SHALL 不得启动 handler、清空程序集状态或触发 GH 解算

### Requirement: 无窗口执行

一次 skill run SHALL 全程不创建 ScriptWindow/RoslynPad/Dispatcher,并按固定序列完成:
校验 → 解析 → 建会话 → 握手 → 编译**(仅 code lane)** → 执行 → **恰好一份**终态报告。
报告的 `WindowShown` SHALL 恒为 false。

交付方式 SHALL 由传输决定,本条款 SHALL NOT 将其规定为文件或退出码。

**改写理由**:原条文把这条要求绑死在一种传输上 —— 它要求
`AiMoWindows.exe --skill-run <request.json>` 这个可执行入口、`SkillRunApplicationService` 这个具体类型、
`ResponsePath` 这个字段、以及"原子发布报告并返回退出码"这套发布机制。
执行由常驻 Router 承接之后,同一件事既没有响应文件也没有退出码,而**要求本身一个字都不该变**:
不建 UI、顺序固定、终态必达。绑定传输的表述会让这条要求随每次传输改动作废一次,
而每次作废都要重新论证一遍那些从来没变过的部分。

保留的约束(与传输无关):

- 顺序 SHALL 保持:`Operation` lane 与语法错误 SHALL 在**接触宿主之前**判掉,失败的请求 SHALL NOT 占住目标 lease。
- 编译 SHALL 在握手之后进行,并使用**真正在跑的那个宿主**给出的引用集与版本。
  编译 SHALL 只适用于 code lane;`Operation` kind SHALL 跳过编译阶段,`Compiling` SHALL NOT 成为必经态
  （与活跃 `control-contracts` 的「非-Compiling 必经态状态机」一致）。
- 一次运行 SHALL 恰好产出一份终态报告;取消、宿主完成、超时、传输失败 SHALL 竞争同一个终态闸门。
- 执行进程的依赖闭包 SHALL NOT 含 WPF / RoslynPad / AI 层。

#### Scenario: 执行无窗口且终态必达
- **GIVEN** 一个合法请求
- **WHEN** 执行它
- **THEN** 过程中不创建任何窗口;已加载程序集不含 PresentationFramework/RoslynPad.Editor.Windows;
  调用方最终恰好收到一份终态报告(PBT:随机有效/无效请求均不加载 WPF 前端)

#### Scenario: 编译失败不触达目标
- **GIVEN** 编译错误的脚本
- **WHEN** 执行
- **THEN** 宿主会话建立次数为 0、不获取 lease、报告 `ErrorCode=CompileFailed`

#### Scenario: 恰好一个终态报告(PBT)
- **GIVEN** 在解析/编译/连接/执行各阶段随机注入异常、取消与超时
- **WHEN** 观察该 `RunId` 的终态
- **THEN** 恰好一份终态报告;零报告或第二份报告即证伪

### Requirement: 排队中的执行项 SHALL 在被取消时立即向调用方收敛，且 SHALL NOT 破坏单写不变量

原行为：`RhinoExecutionQueue.RunAfterAsync` 等待前一项时**不观察本次请求的取消令牌**，
只在前一项结束之后才检查取消（`AiMo.Rhino/Pipeline/RhinoExecutionQueue.cs`（修复前的 44-55；工程 2026-08-31 由 `AiMoRhino` 改名））。
后果是：前面有一项卡住时，后续每个请求都只能吃满自己的截止时间，
再加 router 的 30 秒 drain（`AiMo.Router.Core/RouterTimeouts.cs:12`），
于是一个默认 120 秒的请求要到 ~150 秒才拿到终态 —— 这正是 2026-08-20 实测的 149.4 秒。

新行为：

- 取消 SHALL 立即完成**面向调用方**的那个任务，不等待前驱。
- 队列内部的 FIFO 尾 SHALL 仍然等待前驱结束后再跳过被取消的工作项。
- 并发度 SHALL 保持 1，FIFO 顺序 SHALL 保持严格
  （不变量见 `AiMo.Rhino/Pipeline/RhinoExecutionQueue.cs:8-12`）。
- SHALL NOT 用 `previous.WaitAsync(token)` 作为修法：那会让被取消的那个任务同时成为
  FIFO 尾，于是下一项可以在前驱**仍在运行**时启动，直接破坏并发度 1。

**诚实的范围声明**：这条修复让「被取消的排队项」立即返回，
因此上述场景从 ~150 秒收敛到 ~120 秒（截止时间本身）。
它**不会**把宿主侧算子的 scope 不匹配变成毫秒级判死 —— 那需要在建会话前让插件查自己的目录，
而那要求控制帧携带操作身份，属于本次明确排除的范围（见 proposal「明确不在本次范围」）。
毫秒级快速失败**只对 Router 本地算子成立**。

#### Scenario: 被取消的排队项立即返回
- **GIVEN** 队列中前一项正卡住不结束
- **WHEN** 后一项的截止时间到达并触发取消
- **THEN** 后一项立即得到终态，不等待前一项，也不再叠加 30 秒 drain

#### Scenario: 取消不破坏单写
- **GIVEN** 前一项仍在运行，中间一项已被取消
- **WHEN** 第三项被调度
- **THEN** 它在前一项真正结束之后才开始执行，任何时刻至多一项在跑

#### Scenario: 未被取消的排队项行为不变
- **GIVEN** 队列中有若干正常项
- **WHEN** 依次执行
- **THEN** 顺序与结果与修改前逐字相同

### Requirement: 目录扫描 SHALL 在遍历与文件边界上观察取消

原行为：`gh_scan_gh_folder` 先完成整个递归枚举与排序，之后才开始检查取消
（`AiMo.GhArchive/GhArchiveOperations.cs` 的 `SelectMany(...).ToArray()` 路径）。
在一个大目录上，取消要等到枚举跑完才生效。

新行为：

- 枚举 SHALL 逐项进行并在每次推进前后检查取消。
- 每个文件构建前后 SHALL 各检查一次取消。
- 排序的确定性（ordinal）与 `UnreadableFiles` 的既有回报 SHALL 保持不变。
- 单次 `GH_IO` 反序列化不可中断，因此最坏取消延迟 SHALL 为一个文件的解析时间；
  这一上界 SHALL 被写明，SHALL NOT 宣称为立即取消。
- 取消 SHALL NOT 产出部分 payload —— 咽喉点把取消转为终态报告
  （`AiMo.Operations/OperationHost.cs:168-174`）。

#### Scenario: 大目录上的取消及时生效
- **GIVEN** 一个含大量 `.gh` 的深层目录
- **WHEN** 扫描开始后立即取消
- **THEN** 在一个文件解析时间内收敛为取消终态，且不返回任何部分结果

#### Scenario: 预算与确定性不受影响
- **GIVEN** 同一个目录
- **WHEN** 不取消地跑完
- **THEN** 结果与修改前逐字相同，`gh_scan_gh_folder` 仍受 512 KiB、`gh_read_gh_file` 仍受 2 MiB 预算约束

### Requirement: Pre-session GH component resolution failures are repairable
A complete single GH code failure proving component resolution failed before compilation and effects SHALL permit a linked same-target retry after fresh discovery. Unknown, effectful, compiled, Sequence or Compose results SHALL NOT gain retry authority through this rule.

#### Scenario: Component binding restored
- **WHEN** a complete original TargetAiMoGHNotFound report has no compilation or effects and the same target is rediscovered
- **THEN** a new execution may retry the same code and resolve the blocker on success without altering the original failure

### Requirement: Visual evidence blockage offers a bounded recovery path
The service SHALL distinguish temporarily blocked visual evidence from exhausted correction budget. Below budget, a fresh current capture and revise review SHALL permit further authorized work. At the correction limit, further changes SHALL remain blocked; rewriting completion summaries SHALL NOT satisfy visual obligations.

#### Scenario: View becomes available
- **WHEN** a previously blocked target is captured again and reviewed as revise below the correction limit
- **THEN** subsequent authorized correction proceeds while the failed reviews remain recorded

### Requirement: Inspection pipelines execute as one sequence with attached results
The service SHALL offer inspection sequences that prepare a viewport, capture it and return the captured image and its inspection summary as attachments of the same execution result, so that a standard inspection does not require separate model turns to dispatch the capture and to read the artifact. Such a sequence SHALL consist only of read-only or viewport-only steps, SHALL be recorded as one execution with its step outcomes, and SHALL be eligible for the same reconciliation and evidence rules as any execution. Attached images SHALL count as the reviewing model's image read only when that model actually receives them in its context.

#### Scenario: Standard inspection after a write
- **WHEN** a code execution succeeds and the parent requests the standard inspection sequence
- **THEN** one execution prepares the viewport, captures it and returns the image and summary together, and the parent reviews in its next turn without a separate read call

#### Scenario: Non-read-only step rejected
- **WHEN** an inspection sequence is submitted with a step that writes to the document
- **THEN** the sequence is rejected before dispatch with the step named

#### Scenario: Attachment not delivered
- **WHEN** the captured image exceeds the context limit of the reviewing model
- **THEN** the result references the image artifact instead and the visual obligation stays open until an explicit read

### Requirement: A model can prepare and execute one bounded code candidate in one call
The system SHALL support preparing an immutable code candidate, optionally materializing a parameter program, and executing it on a currently authorized compatible target within one model-facing call. It SHALL preserve exact source and parameter versions, normal pre-dispatch validation and the existing controlled execution semantics. Existing separated preparation and execution SHALL remain compatible.

#### Scenario: New code candidate and bounded result
- **WHEN** the caller supplies valid code and a compatible observed target
- **THEN** the service persists its candidate identity before dispatch and returns that identity, the execution receipt and the bounded usable result together

#### Scenario: Explicit requested language is unavailable
- **WHEN** the target does not support the user's requested language
- **THEN** the composed call does not silently substitute another language and provides a precise capability failure or supported user choice

### Requirement: Results are usable inline without losing complete evidence
Execution results with retained outputs SHALL return bounded structured decision data and important output warnings in the same model-visible receipt, with versioned references to retained evidence. Inline omissions SHALL identify coverage limits and supported retrieval instructions for retained bytes. Prints discarded by the host SHALL be reported as lost and SHALL NOT be described as retrievable from retained artifacts. Native model bytes SHALL remain out of model text context; requested image content SHALL use an authorized image-delivery path. Native-file metadata and retrieval references do not establish large-file download, independent reopening or transfer-recovery acceptance.

#### Scenario: Printed survey exceeds the inline budget
- **WHEN** printed or structured survey output is larger than the inline allowance
- **THEN** the receipt identifies the truncation or omitted coverage and offers precise access to retained evidence without requiring the caller to rewrite and rerun the survey solely for output retrieval

#### Scenario: Large model was saved
- **WHEN** a save produces a large native file
- **THEN** the result returns transfer state, file metadata and an authorized retrieval reference without treating metadata as geometric or visual validation
