# recoverable-model-workflow Specification

## Purpose
Keep an unfinished modeling task recoverable after a classified transient model connection failure or a proven repairable execution precondition, while preserving execution identities, bounded costs and truthful completion state.

## Requirements

### Requirement: Transient model transport failures receive bounded recovery
The system SHALL distinguish recoverable connection interruption, connection reset and transient network timeout from authentication, quota, invalid request, response length, explicit abort and unclassified failures. For a recoverable transport failure it SHALL resume from persisted messages and tool results only when no execution is in flight or unresolved, no unsafe blocker exists, and the task is not cancelled, shutting down or waiting for input. The default SHALL allow at most two transport recoveries per run with interruptible delays of two and five seconds, within the shared eight automatic follow-up turn limit. It SHALL preserve the original user request, run identity, tool results and execution deduplication identities, and SHALL NOT dispatch an incomplete streamed tool call.

#### Scenario: Connection closes after a preview is read
- **WHEN** a model connection fails with a classified transient disconnect after the image result has been persisted and all host executions are settled
- **THEN** the system resumes the same task within budget using that image result and remaining obligations
- **AND** it does not rerun the capture or geometry operation merely to restore the model connection

#### Scenario: Connection fails during uncertain host work
- **WHEN** a model disconnect occurs while a host execution is in flight or its effects are unknown
- **THEN** the system preserves its execution identity and recovery-required state without automatically restarting model work or replaying the operation

#### Scenario: Permanent or unclassified model failure
- **WHEN** the provider reports authentication, quota, invalid request, response length, explicit abort or an unclassified failure
- **THEN** the system stops with a specific bounded public explanation and does not treat it as a transient connection failure

#### Scenario: Recovery budget and cancellation survive waiting
- **WHEN** recovery is exhausted or the user cancels during a recovery delay
- **THEN** no additional model attempt starts and the final state identifies the exhausted budget or cancellation

### Requirement: Recovery budgets and evidence survive restart
Recovery attempt counts SHALL be committed before attempts begin and SHALL survive process restart and explicit resume. Startup SHALL reconcile stored facts without autonomously prompting a model. Partial assistant output SHALL remain marked incomplete and SHALL NOT satisfy task delivery requirements. Public recovery records SHALL expose safe cause categories, attempts and remaining work without exposing credentials or hidden reasoning.

#### Scenario: Restart between attempt admission and response
- **WHEN** the service restarts after admitting a recovery attempt but before receiving its response
- **THEN** the attempt remains charged, existing host work is reconciled, and no new model prompt starts until explicit resume

#### Scenario: Refresh while recovery is pending
- **WHEN** a user refreshes the workbench during a recovery delay
- **THEN** the same persisted recovery state and task evidence are displayed without creating another run or attempt

### Requirement: Repairable execution failures require authoritative evidence
The system SHALL allow repair only when authoritative execution evidence establishes the relevant failure occurred before its side effects, or when prior effects have been explicitly reconciled and the permitted remaining action is established. Failure records SHALL remain immutable; repair evidence SHALL identify the original failure, task, target, affected step and successful corrected execution. An unrelated success or a model assertion SHALL NOT resolve a blocker. Unknown effects, partial sequences with unreviewed writes and authorization failures SHALL remain blocking.

#### Scenario: Pre-execution target generation rejection
- **WHEN** a mutation is rejected before execution due to target generation and refreshed authorized target evidence supports a corrected call
- **THEN** a linked successful corrected execution can resolve that blocker without erasing the rejected execution

#### Scenario: Sequence failed after an earlier write
- **WHEN** a sequence contains a successful mutating step before a failed step
- **THEN** the system does not classify the entire sequence as effect-free or replay it automatically
- **AND** the completed effects remain recorded and require reconciliation before further repair

### Requirement: First save preconditions have an explicit repair path
A never-saved GH document SHALL expose a machine-verifiable first-save precondition before a normal save writes a file. When its output destination can be allocated through authorized managed file bindings, the workflow SHALL discover and use the save-as operation to a new managed destination and verify the returned document/file result. It SHALL NOT fabricate local paths, overwrite an existing file without authorization, or infer a safe failure from generic error prose. Independent read-only visual inspection SHALL NOT be skipped solely because saving failed.

#### Scenario: Unnamed definition needs its first save
- **WHEN** ordinary save fails with a verified first-save precondition and an authorized output binding is available
- **THEN** the workflow performs a linked save-as repair and verifies the saved result before reporting delivery

#### Scenario: Legacy host has only generic failure text
- **WHEN** the host returns a generic save failure without trustworthy effect evidence
- **THEN** the system retains the blocker, reports the evidence limitation and does not silently retry a possible write

### Requirement: Repairable completion rejection reports remaining work
Completion rejection SHALL identify missing requirements and distinguish bounded repair from required intervention. Missing visual evidence, unfinished plan delivery and a verified first-save precondition SHALL permit continued repair within the task budget. Invalid or unauthorized artifacts and unknown host effects SHALL prevent that recovery. Repeated attempts without new verified progress SHALL terminate explicitly.

#### Scenario: Model tries to deliver partial work
- **WHEN** the model submits completion while a repairable required save or review is missing
- **THEN** the task remains incomplete and receives specific remaining work to perform in the same run
- **AND** changing the summary or deliverable list alone cannot satisfy the blocker

### Requirement: Audited parameter preconditions are checked before dispatch
For an exact observed operation version with audited parameter-only preconditions, the service SHALL reject violations before creating a host execution. The refusal SHALL explain that no execution was dispatched and that the caller can correct its arguments without a repair execution reference. Unclassified host failures SHALL remain subject to the existing effect-reconciliation rules.

#### Scenario: Rhino macro prefix is missing
- **WHEN** a non-agent maintenance caller selects run_command version 1.0.0 for a host Rhino document and its macro is empty, invokes an internal AiMo command, or lacks the required scripted prefix
- **THEN** the service rejects the call before dispatch with the concrete parameter requirement
- **AND** a corrected request is validated afresh without an unresolved host failure being invented

### Requirement: Autonomous modeling excludes generic command macros
The agent tool surface SHALL retain dedicated observed operations and appropriate discovered C# lanes while excluding run_command from executable single-operation and sequence schemas. Discovery SHALL distinguish a policy-blocked operation from an unobserved capability. The service SHALL reject agent-driven run_command requests before dispatch, including stale or bypassed schemas and sequences. Runtime instructions SHALL direct the agent to host APIs for uncovered capabilities, including viewport framing, rather than wrapping command macros in code. Native maintenance capabilities SHALL remain available under their existing validation rules.

#### Scenario: Agent requests the advertised macro operation
- **WHEN** an agent focuses discovery on run_command
- **THEN** it receives the policy restriction and guidance to use a dedicated operation or discover C#
- **AND** no run_command execution schema is exposed

#### Scenario: Stale schema attempts to dispatch a macro
- **WHEN** an agent submits run_command directly or as a sequence step outside the current tool schema
- **THEN** the service refuses it before creating an execution or contacting the host

#### Scenario: Dedicated operation or C# remains usable
- **WHEN** the agent selects a supported dedicated operation or an observed C# lane for the target
- **THEN** its existing target, authorization and visual verification rules apply without enabling command macros

### Requirement: Incomplete result transfer has a bounded resolution path
An execution whose host outcome is known but whose result transfer remains incomplete after reconciliation SHALL NOT keep its run in a recovery-required state indefinitely. After a bounded number of failed transfer attempts, or on explicit user request, the service SHALL allow the execution to be closed as "transfer failed": the host report, the attempted output list and the last transfer error with its `traceId` SHALL be retained, the run SHALL leave the recovery-required state, and no host write SHALL be replayed to obtain the missing output. A closed transfer failure SHALL remain visible as a blocker for any obligation that depended on the missing output.

#### Scenario: Preview upload fails twice
- **WHEN** a preview capture succeeds on the host but its image upload fails with the same service error on dispatch and on reconciliation
- **THEN** the run exposes a "transfer failed" resolution action with the trace identifier
- **AND** choosing it records the failure, keeps the host report, and lets the task continue or fail explicitly

#### Scenario: Visual obligation still lacks its image
- **WHEN** the missing output was the capture required by a visual obligation
- **THEN** closing the transfer does not satisfy the obligation
- **AND** a fresh capture remains the only way to satisfy it, subject to the existing correction budget

#### Scenario: Reconciliation later succeeds
- **WHEN** a transfer is retried successfully before it is closed
- **THEN** the execution becomes complete and no "transfer failed" record is created

### Requirement: Open input requests survive service shutdown
When the service stops while a run is waiting for user input, the open input request SHALL be preserved unanswered, the run SHALL be marked interrupted with that request still open, and the model SHALL NOT receive a tool failure for the shutdown. No assistant message with empty content SHALL be persisted for the aborted turn. After restart the workbench SHALL present the same question with its original identity, and an answer SHALL continue the same run under the existing restart-recovery rules.

#### Scenario: Deploy restart during a question
- **WHEN** the service is stopped for a release while `aimo_request_input` is pending
- **THEN** after restart the conversation shows the original question as answerable and no blank assistant message

#### Scenario: User answers after restart
- **WHEN** the user answers the preserved question
- **THEN** the answer is accepted for the original request identity and the run continues without a replacement run

#### Scenario: User cancels instead
- **WHEN** the user cancels the interrupted run
- **THEN** the input request is closed as cancelled exactly as it would be without the restart

### Requirement: Authorized conversation continuation can reconcile prior executions
An active run SHALL be able to reconcile an original execution from the same authorized conversation and project when the current principal retains device access. Recovery SHALL preserve the original execution identity and SHALL NOT dispatch its host operation again. Foreign conversation, project, principal and revoked-device access SHALL be rejected.

#### Scenario: User continues after a lost preview result
- **WHEN** a later run of the same conversation queries its prior preview execution
- **THEN** the original execution result or reconciliation-pending state is returned without execution_forbidden caused solely by a different run id
- **AND** the host operation is not replayed

#### Scenario: Access no longer applies
- **WHEN** the original execution belongs to another conversation or its device access was revoked
- **THEN** reconciliation is refused without exposing the result

### Requirement: Continuation retains explicit file delivery and execution identity
A continuation SHALL retain the original explicit model-file delivery requirement and receive authorized prior execution identifiers with their observed state. Text-only acknowledgement SHALL NOT complete an undelivered file request. A new unrelated request SHALL NOT inherit the old obligation.

#### Scenario: Save was cancelled before dispatch
- **WHEN** an original save is suppressed with acknowledged cancellation and complete state
- **THEN** continuation receives that original identity and can perform the remaining save as a new controlled execution without repeating modeling

#### Scenario: Model says the download is still missing
- **WHEN** continuation attempts completion without the requested generated model artifact from a successful execution
- **THEN** completion is refused with a repairable missing-file reason

#### Scenario: User changes to an unrelated question
- **WHEN** a later substantive request asks a simple unrelated question
- **THEN** the previous file obligation does not prevent that answer

### Requirement: Large artifact transfer has a bounded size-aware time budget
Binary model uploads and downloads SHALL receive a transfer budget scaled to their authorized size, bounded to ten minutes, while small control requests retain their shorter budget. Retrying delivery SHALL reuse the original execution and immutable bytes, not repeat host work.

#### Scenario: A 100 MiB model crosses a slower connection
- **WHEN** the authorized model needs more than sixty seconds to transfer
- **THEN** transfer is not aborted solely by the small-request deadline
- **AND** stalled transfers still stop at the bounded transfer deadline

#### Scenario: Saved result needs delivery recovery
- **WHEN** a successful saved model has incomplete artifact transfer
- **THEN** recovery transfers the existing file under the original execution identity without another save

### Requirement: 阻塞提示 SHALL 反映当前已核实的执行状态

执行终态更新后以及读取已有任务时，用户可见阻塞提示 SHALL 从当前执行证据推导，不得继续把已核实的未派发取消显示为未知副作用。只有派发前取消、取消已确认、结果完整且证据明确为未派发时，系统 SHALL 将对应阻塞标记为已处理；任务仍 SHALL 保持已取消，不得改成成功。真正未知或已派发而副作用待核查的执行 SHALL 保留阻塞。

#### Scenario: 派发前取消完成
- **WHEN** 原执行由未知变为已确认的未派发取消，且模型已停止
- **THEN** 任务仍显示已取消，但不再显示原执行副作用尚未解决

#### Scenario: 读取升级前遗留提示
- **WHEN** 用户重新打开一个缓存了旧阻塞提示、当前执行证据已经完整的任务
- **THEN** 返回当前证据对应的提示，不要求重跑宿主操作或修改原执行结果

#### Scenario: 不能把未知执行当作取消完成
- **WHEN** 执行结果不完整、未确认取消或已经派发且仍需核查副作用
- **THEN** 系统继续显示核查阻塞，不能仅因用户点击取消就解除

### Requirement: 已验证请求的派发前拒绝 SHALL 提供持久终态

通过设备身份与不可变请求摘要校验的新执行，若因请求过期、超出最大执行时限或并发额度不足而被 Connector 在派发前拒绝，系统 SHALL 持久化可重传的未派发失败或超时结果。相同执行的重复投递和重新连接 SHALL 重传该结果，不得稍后执行原请求；身份、摘要和连接世代校验不得放宽。日志不可写的故障不得伪造可持久化终态。

#### Scenario: 繁忙拒绝后查询
- **WHEN** 一个有效新请求在派发前因并发额度不足被拒绝
- **THEN** 查询返回明确未派发失败和繁忙原因，而不是无限等待宿主结果

#### Scenario: 过期或时限不合法
- **WHEN** 一个有效新请求已过期或超出允许的时限
- **THEN** 返回持久的未派发终态；重复投递也不执行该请求

### Requirement: Cloud 的默认执行截止时间 SHALL 保留受理余量

Cloud 为普通执行生成默认截止时间时 SHALL 为机器间正常时钟差保留受理余量，不得恰好顶在接收端最大未来时限上。Connector 和 Router 的 600 秒上限 SHALL 保持；过期或超上限请求仍 SHALL 被拒绝。

#### Scenario: Connector 时钟落后两秒
- **WHEN** 一个普通有效请求很快到达时钟比 Cloud 落后两秒的 Connector
- **THEN** 默认截止时间仍位于 Connector 允许的未来时限内，不因卡在最大值边界而被拒绝
