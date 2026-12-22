# 组件契约与开发交接

本文件是 design 的具体交接登记表，适用于首批云端 AiMo 会话服务。行为要求由四份 specs 定义；此处固定实现边界、类型形状和双方验收样例。v1 协议已落成机器契约与首版组件实现，当前双方验收和差距见 PROGRESS/HANDOFF；不宣称已上线。

## 0. 责任与共享约定

2026-09-06 增量（H1/H4）：新增 `authProviders`、`googleLoginStart`、`googleLoginCallback`、`connectorLoginStart`、`deviceAuthorization`、`deviceAuthorizationDecision`、`connectorLoginExchange` 七条接口，原 33 条保留。Google 回调成功使用 302，其他新接口使用 JSON；固定定义和请求/响应类型见 `packages/contracts/protocol/openapi.json` / `schema.json`，固定样例见 `H1-google-login-start`、`H4-browser-device-login`、`H4-approve-project`、`H4-deny-device` 及其否定样例。

Google 登录只签发原 `AuthSession`，不把 Google token 加入公开 DTO。浏览器授权页只接收设备展示信息与短效回调 URL；`ConnectorCredentials` 仅由持有本次 verifier 的执行端从兑换接口领取。state、Google nonce、PKCE verifier、cookie binding 和永久设备凭据不是 Web/模型可写的身份参数。拒绝、授权过期或消费后重放不能产生新的 Device；旧 pair、WSS 和执行 journal 形状保持兼容。真实 Google 与 Windows 的外部验收单列 7.7，不用 fixture 结果代替。

| 交接 | 提供方 / 消费方 | 输入 / 输出摘要 | 权威与受理点 |
|---|---|---|---|
| H1 产品 API | CLOUD / WEB | 意图、引用、revision → run 回执、会话快照、公开事件 | CLOUD 持久受理后回复；WEB 只显示 |
| H2 会话生命周期 | Pi SDK + CLOUD sessions / CLOUD API | 冻结输入 → Pi 消息、工具回调、运行通知 | Pi 持久历史；sessions 唯一持有运行生命周期 |
| H3 技能与工具 | 受管技能包 + CLOUD aimo-tools / Pi | 任务上下文 → 相关技能、typed 工具结果 | 技能发布版本；工具身份与授权由代码赋值 |
| H4 远程执行 | CONNECTOR / CLOUD devices | 命令 → 持久接收、状态、结果 | CONNECTOR journal 与真实 Router 响应 |
| H5 本地执行 | Router/宿主 / CONNECTOR router-adapter | 现有 v3 请求 → Error/Result/GetRun | 现有协议、ACL、宿主目标/租约/终态 |
| H6 资料成果 | CLOUD artifacts / WEB、CONNECTOR、Pi 资料适配 | ArtifactRef、上传文件 → 元数据、预览、授权传输 | 文件校验并持久化后才能 available |
| H7 恢复投影 | CLOUD storage/sessions / WEB、Pi 恢复流程 | Pi entries + 执行观察 → 一致快照、事件游标 | 每类事实由 H2/H5/H6 决定，投影不能反写 |

提供方必须交付 schema/导出类型、真实样例、失败样例、生命周期说明及自己的验证命令；消费方必须交付使用同一版本样例的解析与行为验证。双方均通过才记该交接完成，组件能编译或 mock 能返回 success 不构成交接完成。

共同规则：

- 新公共 JSON 使用 UTF-8、camelCase、UTC ISO-8601 时间；协议 ID 是稳定 opaque string，映射到本地 RunId/RequestId 时由 Connector 生成合法 UUID。
- requests 严格校验未知字段、重复 key、数值边界与互斥分支；新增可选 response 字段允许兼容忽略。未知必需版本/能力在派发前拒绝。
- @aimo/contracts 内部分 web、events、executor 导出；不导出 Pi 类型、node:net、Rhino 类型或本地绝对路径。线上协议形状与生成代码不能成为两份可独立修改的真源。
- schemaVersion、skillBundleHash、catalogHash、operationVersion、boardRevision、targetGeneration、connectionEpoch 分开，不复用一个 version 字段。
- 公共错误为 `{code, category, message, retryPolicy, traceId, details?}`；category 为 validation/auth/version/capability/conflict/busy/transport/execution/storage。retryPolicy 为 never/retry_same_request/reconcile_first。它是调用建议，不授权重做有副作用操作。
- H1 使用 HTTP 状态码区分受理/校验/授权/冲突/繁忙；H4 使用带 commandId 的 typed error。H5 原有错误与码保留在受控诊断字段 sourceCode/sourceLayer，不仅按错误文本分类。

## 1. 身份与数据归属

| 字段 | 生成和持有 | 含义及限制 |
|---|---|---|
| projectId | CLOUD | 授权与资料范围 |
| conversationId | CLOUD | 产品会话；绑定 projectId 和内部 Pi session，不暴露文件路径 |
| runId | CLOUD | 一次用户任务；输入回答继续原 run，多次工具执行归它 |
| clientRequestId | WEB 生成，CLOUD 去重 | 重复提交恢复同一 run；同键不同内容冲突 |
| piSessionRef / piEntryRef | CLOUD 内部 | 指向 Pi 历史及映射，不是公开 API 必需参数 |
| piToolCallId | Pi，CLOUD 登记 | 关联来源，不能单独决定宿主执行幂等 |
| executionId | CLOUD | 一次实际工具执行；派发前持久固定 |
| routerRunId | CONNECTOR | executionId 映射到的本地 UUID；终态保留后也不可换 ID 自动重做 |
| commandId | H4 发起方 | 一次传输命令关联；查询/取消有独立 commandId，仍指同 executionId |
| agentId | CLOUD | 会话稳定身份，经 Connector 传给 Router；不是临时模型角色名 |
| connectionEpoch | CLOUD | 当前设备连接准入世代；不等于 Router 进程或宿主身份 |
| artifactId + version | CLOUD artifacts | 不可变文件/结果身份；下载 URL 只是临时票据 |

默认每个 conversation 只有一个非终态 run。新的并发提交返回 conversation_busy；等待回答使用 inputRequestId 而非并发建立新 run。产品删除/历史整理不能删除仍在飞 execution 的关联。

## 2. H1：网页与云端会话服务

所有路径相对 /api/v1，由 @aimo/cloud 提供，@aimo/web 通过 contracts/web 生成客户端使用。

| 接口 | 输入 | 输出 / 完成含义 |
|---|---|---|
| POST /auth/session | accountName、credential | 校验预置账号后建立 HttpOnly/Secure/SameSite 会话 cookie；返回 principal 摘要、expiresAt、CSRF 关联 |
| GET /auth/session；DELETE /auth/session | 当前用户会话 | 当前 principal/权限摘要，或撤销用户会话；退出网页登录不冒充宿主取消 |
| POST /projects；GET /projects | 已认证用户、项目资料 | Project；按服务端权限过滤 |
| GET /projects/{id}；GET /projects/{id}/conversations | 已授权项目 | 项目详情/defaultBoardId，或对话摘要列表 |
| POST /projects/{id}/boards；GET /boards/{id} | 板面名称/项目，或 boardId | Board：boardId、projectId、revision、资料卡与批注；project 创建时同时建立空默认板面 |
| POST /projects/{id}/conversations | 项目内初始配置 | conversationId；内部 Pi session 可延迟创建 |
| GET /conversations/{id} | 会话身份 | 已保存历史的产品投影、活动 run、选定目标、eventCursor |
| POST /conversations/{id}/runs | RunIntent | 202 RunReceipt；受理记录已持久化，未承诺宿主启动 |
| GET /runs/{id} | runId | 当前阶段、execution 摘要、输入/成果引用、游标 |
| GET /executions/{id} | 用户对所属项目/任务的权限 | ExecutionResult：完整的公开执行摘要/诊断与成果引用；未有结果时返回当前 snapshot、report=null 和相应证据类型 |
| POST /runs/{id}/cancel | clientRequestId | 取消意图已保存；包括各 execution 的确认状态 |
| POST /runs/{id}/inputs | inputRequestId、inputRevision、answers、clientRequestId | 原 run 的回答受理回执；过期/冲突回答拒绝 |
| POST /runs/{id}/resume | resumeRequestId、expectedRunRevision | 仅 interrupted/recovery_required 可申请；先核查执行，再允许继续 |
| POST /runs/{id}/close-tracking | clientRequestId、expectedRunRevision、acknowledgeUnresolved、reason | 授权用户明确关闭已停止模型的中断/待核查产品任务；结果 abandoned，原 execution 继续保留 |
| GET /conversations/{id}/events?after={cursor} | 最后事件游标 | SSE 公开事件；权限与会话读取相同 |
| PATCH /boards/{id} | expectedRevision、允许的板面操作 | 新 revision；冲突返回当前 revision，保留客户端编辑 |
| GET /devices；GET /devices/{id}/targets；GET /devices/{id}/capabilities | projectId 与适用 deviceId | 授权设备、真实观测时间、目标、能力、unknown/partial 状态 |
| POST /projects/{id}/device-pairings | 已授权用户、设备显示名称 | 一次性 pairingId、pairingCode、expiresAt；尚未得到设备控制凭据 |
| DELETE /projects/{id}/devices/{deviceId} | 项目管理权限 | 撤销设备绑定与后续新派发资格，保留在飞执行事实 |

RunIntent 必填 `clientRequestId, intent, boardId, expectedBoardRevision, inputArtifactRefs[], selectionRefs[], annotations[]`；可带当前 selectedTarget、明确用户执行方式 preference 和 previousRunId。接续已关闭跟踪任务时 previousRunId 必填且必须属于同一授权项目/对话。权限、agentId、executionId、deadline 不由模型或浏览器任意指定。所有输入引用在受理时冻结；board 与文件 ID/版本必须属于授权项目且可访问。省略 selectedTarget 时只使用已有明确的对话绑定；仍无绑定时可先做资料处理/发现/澄清，在用户通过版本化输入明确选择后记录目标绑定事件，才允许宿主派发。已绑定目标不被模型改选。

RunReceipt 至少含 `runId, conversationId, phase, outcome, acceptedAt, revision, eventCursor`；GET run 返回同一模型并增加 frozenInputRefs、executionSummaries、artifactRefs、cancelSummary 和适用的 inputRequest/error。相同 clientRequestId 在同项目/会话内同摘要重投返回同 run；不同摘要返回 request_conflict。首次受理检查会话忙与版本；已受理的幂等重投先匹配原记录，不因后来 board revision 改变误拒。

公开事件为 `{schemaVersion, eventId, conversationId, runId?, executionId?, sequence, type, occurredAt, payload}`，sequence 在 conversation 内单调。首期类型：run.accepted、run.stateChanged、message.delta、message.completed、input.requested、execution.updated、artifact.available、run.finished。message.delta 引用同一 messageId，completed 包含最终内容/引用；重放不能重复追加已接收分片。

run 的正常阶段为 accepted→running→waiting_input/running→terminal，可进入 cancelling、interrupted、recovery_required。这些是产品过程；ExecutionOutcome、Connector 连接态与目标可用性另列。未知 execution 时 resume 返回 execution_unresolved，不接受通过该接口自动重放。

RunOutcome 在非终态为 null，终态为 succeeded/failed/cancelled/abandoned。succeeded 必须有任务完成验证且预期成果已交付；failed 表示产品任务失败而不是“文档未改变”；cancelled 需模型已停止并已核对关联执行终态；abandoned 仅由明确 close-tracking 产生。Pi 出错但宿主成功时，保留该 execution 的 succeeded/effects，产品 run 可为 failed 或待核查，不能覆盖执行。上传未完成时不能提前宣告交付成功。RunOutcome 不代表宿主静止，目标观测保持独立。

close-tracking 仅在模型已确认停止且不再能派发工具时允许：校验身份与 revision，记录用户确认、原因及未决 execution 引用，将产品 run 结束为 abandoned，释放对话活跃名额。它不改变 execution outcome、不删除关联、不宣称目标静止，也不替代 CancelRun。之后的新任务必须由用户明确提交，携带 previousRunId，重新校验目标与权限；仍受宿主租约约束。迟到结果继续记入旧 execution，run 保持 abandoned，不重启模型或自动重放。

双方验收：H1-submit-duplicate、H1-busy、H1-stale-board、H1-cross-project、H1-close-browser、H1-event-replay、H1-expired-cursor、H1-input-stale、H1-close-tracking。事件投影来源规则见 H7。

## 3. H2：会话服务与内嵌 Pi

这是 @aimo/cloud 内部交接，不另开进程或网络协议。sessions 模块拥有 Pi 会话创建、prompt、订阅、输入继续、abort 与释放；API handler 和其他模块不能自己再启动同一会话的 loop。

交入：`conversationId/runId, frozenInput, agentId, selectedTarget, skillBundleRef, authorizedArtifactRefs, toolCallbacks`。Pi 消费其所需的领域上下文，敏感授权信息留在 callback closure，不进入提示词。

交出：Pi 持久消息/entry 引用、公开文本增量、tool callback、等待输入、循环结束/异常通知。sessions 把它们映射到 H1 事件及轻量 run 状态。Pi “生成结束”、abort 或自由文本“完成”不能改写 H5 的实际执行 outcome。

会话持久历史是唯一聊天真源。元数据只保存关联、输入受理证据、状态和可重建投影。每个 Pi 运行阶段先记录开始意图；进程崩溃后先恢复历史并核查 execution，不凭历史中缺少 tool result 再发工具。相同 Pi entry 投影具有唯一键，补投影不会重复消息。

显式取消先禁止 run 生成后继 execution，再通知 Pi abort，并独立取消已派发项；最终可以是“Pi 已停止，宿主仍忙/未知”。session owner 不随 HTTP/SSE 连接结束释放。版本升级保持在飞 session 所用 Pi/skill 版本，先排空或进入明确中断处理。

双方验收：H2-single-owner、H2-transcript-projection、H2-crash-before-prompt、H2-crash-after-message、H2-pi-abort-host-running、H2-upgrade-active-session。Pi 测试替身用于事件/崩溃排列，同时交付固定真实 SDK 版本的集成验证；无第二通用框架开发任务。

## 4. H3：专属技能和工具

技能提供方交付受管 bundle：`bundleId, version, contentHash, source, trustRef, skills[{name, description, relativePath, relatedTo, runtimeNeeds}]`。source/trustRef 指向已登记的来源与信任记录，不允许附件自报来获得授权。runtimeNeeds 标记需要 cloud 资料、Connector 文件或 host 执行；skill 的 script 存在不代表应在云端 shell 执行。

会话服务只挂载登记的 bundle；每个 run 固定其 hash。默认仅发现摘要，按任务载入相关正文；全局 Pi 配置、其他项目技能和用户机器环境不能静默扩大范围。技能新增/升级对新 run 生效；未登记、缺少依赖或不兼容时返回明确能力状态。

工具提供方 aimo-tools 交付 schema 与回调。模型传领域参数及目标选择意图；服务从上下文注入 agentId、runId、权限、固定目标及 executionId。首次技能接入必须验证云端不会运行技能中原来的 Windows 管道命令；通过工具映射说明与运行环境分离复用领域指令。

工具公开集合可按当前 lane/任务收窄，但来源是 runtime catalog。Router 本地目录和插件目录分别查询，加载插件或 catalogHash 变化时刷新；不能把少查一个目录得到的空集当“能力不存在”。默认 typed operation，用户明确要求的 AiMo code lane 保留。

当前H3入口 `aimo_discover` 默认返回目录摘要，可分别传 `operationNames`（最多16个）、`codeLane` 或 `composeAction` 选择任务所需的执行声明；三种选择互斥。精确名称、版本、source、scope及参数schema均来自当前授权目标的观测。自动模式未选择执行方式时不提前暴露代码入口；明确C#偏好或显式codeLane选择可使用对应C#路径，Python通过当前观测的Rhino Python operation及HumanRequestedPython确认字段。无目标、实例消失或目录未知时隐藏执行工具；partial目录仍允许已确切观测的适用操作。超过模型schema预算时明确要求缩小选择，不静默截断。

Pi通过云端受控内联扩展更新工具注册；全局扩展与技能仍禁用。每次工具完成后刷新，SDK参数校验失败而未进入回调时也在轮次结束补刷；实际派发前仍独立重新发现、校验完整契约。模型声明不替代服务器权限或参数验证，不改变已冻结目标/输入。

双方验收：H3-skill-allowlist、H3-pinned-bundle、H3-related-skill、H3-cloud-path-separation、H3-catalog-refresh、H3-explicit-code-request、H3-pre-document-repair、H3-unknown-effect-no-retry。几何质量由报告与预览验证，协议成功不等于设计目标达成。

## 5. H4：云端与 Windows Connector

Connector 主动通过认证 WSS 连接云端。Hello 交付本 Connector 版本、支持协议范围、设备能力和已知未收妥执行摘要；服务端验证设备凭据绑定后返回 connectionEpoch、所选协议、心跳/消息限制。deviceId/项目授权从服务端绑定取值，不信任模型或浏览器自报。

首次配对使用 POST /connector/v1/pair：Connector 提交 pairingId、pairingCode 与本机生成的设备身份材料，云端原子消费未过期的一次性代码并返回 deviceId 与设备凭据。该凭据只发给 Connector，不返回网页；重放/过期配对拒绝。之后使用 WSS /connector/v1/channel。撤销与轮换有明确结果，旧凭据不能承接新命令。

当前v1要求独立取消与成果传输能力，hello必须声明 `supportsCancel=true`、`supportsArtifacts=true`，宿主续作仍为false。接受连接后按 `maxConcurrentExecutions` 限制该设备持久未终态或unknown执行的新派发；查询、取消和结果回传不占新派发额度。握手拒绝通过WebSocket 1008及不超过123字节的JSON close reason返回 `{code,supportedVersions:["aimo/v1"]}`，不引入未协商epoch的业务消息。

新hello先校验撤权、设备身份、必要能力及已有未结执行归属，再取得当前连接所有权。hello摘要只用于恢复关联，不能改写执行账本。发现请求绑定deviceId和epoch；收件/取消ACK绑定原commandId和executionId；旧连接只能返回自己已知执行的结果。旧连接仍受心跳和关闭清理约束；同一Connector engine仅当前DeviceSession可接受新命令。撤权阻止新派发，既有连接仍可核查、取消和补回已知执行事实。

Envelope：`{schemaVersion, commandId, connectionEpoch, kind, sentAt, expiresAt?, payload}`。kind 限定为 discovery.request/result、execution.submit/received/query/snapshot/result、execution.cancel/cancelAck、result.stored、heartbeat、error。新派发只用当前 epoch；旧连接带回已知 executionId 的合法结果仍保存并去重，不能因连接换代丢掉真实报告。

ExecutionSubmit 至少含 `executionId, projectId, runId, conversationId, agentId, requestDigest, deadlineUtc, target, operationOrCode, inputBindings[]`。projectId/conversationId 来自云端授权与会话绑定，用于后续成果和本地会话关联。operationOrCode 为互斥的 operation/sequence/compose/code 分支，参数按当前目录精确 schema 检查；代码与大文件用 ArtifactRef。deadline 为固定 UTC 绝对时间，重投不延长，服从既有 Router 上限；任务总时长与单 execution deadline 不混用。过期执行提交只能恢复原记录或拒绝新派发；有效原执行的迟到结果不因命令期限已过而丢弃。

TargetAddress 三分支：

| kind | 字段 | 用途 |
|---|---|---|
| router_local | deviceId | Router 本地算子，host/文档/handle 均不填；由目录来源确认本地 lane |
| host_selector | deviceId、hostInstanceId、targetKind、scope、适用 documentId/componentId 等 | 首次执行或明确重新选择，来源为真实发现；不凭名字猜目标 |
| host_handle | deviceId、opaqueHandle、已验证元数据 | 后续恢复同一宿主绑定；handle 来自真实报告，agentId 保持稳定 |

scope 与 selector 必须一致；router_local 不能仅凭 scope=Host 推断，必须由目录来源证明。目标关闭或 handle 失效后禁止自动改选同名文档；新选择形成新的明确目标输入。generation 原样从观测/报告传递，不自增猜测。

ExecutionSnapshot 至少含 `executionId, routerRunId?, revision, dispatchState, cancelState, outcome, resultCompleteness, targetObservation, error?, reportRef?, artifactRefs[]`。

| 字段 | 取值与意义 |
|---|---|
| dispatchState | pending（未派发）、dispatch_intent（可能派发）、observed_running、terminal、suppressed（派发前取消） |
| cancelState | none/requested/acknowledged；acknowledged 仅指请求受理 |
| outcome | unknown/succeeded/failed/cancelled/timed_out/input_required；保留真实 effects 和源报告 |
| resultCompleteness | pending/complete/incomplete；GetRun 基础终态不等于完整 typed 结果 |
| targetObservation | available/busy/unknown + observedAt；不可由 outcome 直接推导 |

execution.received 在 Connector 持久记录 ID/摘要后发送，不意味着 Router 已受理。资料准备失败应在 dispatch_intent 前失败并保留未派发证据。向 Router 写入前先持久固定 routerRunId、请求字节/摘要和派发意图；若此后崩溃，恢复按“可能已派发”处理。

同 executionId 同摘要返回原 journal 状态，同 ID 不同摘要拒绝。合法的新 dispatch 必须通过 journal 原子准入；两个连接/重连/重复消息不能各发送一次。云端与本地在派发前均检查持久取消意图。派发后用独立控制请求取消和原 RunId 查询，不能等待长执行响应结束再发取消。

完整 response 先落 journal，result 再发送；CLOUD 保存结果/事件事务后回 result.stored。Connector 在确认前可重复发送结果，云端按 executionId+result revision 去重。result.stored 是回传完成凭据，不是文档静止凭据。旧记录的去重凭据按 H7 保留。

revision增加不能改写已知outcome、routerRunId、目标身份或已有effects，也不能把单次失败的错误码/编译事实改成“可安全重试”的证据。来源和完整性只允许补强，基础GetRun报告升级到原响应时可补summary、warnings、类型化正文和成果；不使用整份报告逐字相等拒绝合法补交付。云端派发前拒绝会持久保存complete/not_dispatched及原executionId，该ID之后不能重新派发。

双方验收：H4-handshake-version、H4-device-revoked、H4-received-not-dispatched、H4-duplicate-submit、H4-digest-conflict、H4-cancel-before-submit、H4-cancel-inflight、H4-reconnect-epoch、H4-result-ack-loss、H4-router-restart-unknown、H4-expired-command。身份/时间/容量不合法均不得产生宿主副作用。

## 6. H5：Connector 与现有 Router

唯一真源为 AiMo.Router/wire-spec.v3.json、实际 DTO 与 parity tests。复用 skills/aimo/scripts/aimo-router-client.ts；确认仓内 clients/ts 同步及部署包入口，浏览器/云端不 import 此 Node 管道实现。

| 新边界 → 本地 | 映射义务 |
|---|---|
| discovery | ListInstances + 适用目录请求；Ready、Unknown、NotAdvertised 保留，不伪造可用性 |
| ExecutionSubmit | 匹配 Execute/Sequence/Compose；稳定 agentId、UUID RunId、准确 scope、selector/handle、deadline；保留已有帧/参数上限 |
| execution.query | GetRun 原 RunId；NotFound 可能来自淘汰/重启，不能得出“没执行过” |
| execution.cancel | CancelRun 独立管道；Accepted/NotFound/AlreadyTerminal 分开，结合 journal 做恢复 |
| Error 帧 | 帧形状/受理前拒绝与管道传输异常分别归类；没有 ExecutionReport 时不再等待不存在的报告 |
| Result 帧 | 保存 Execution/Composer/Sequence 的完整真实响应；转存后按源报告映射结果 |

PascalCase 回复只在适配器转换；不修改旧序列化协议。一个连接一请求一回复，执行请求没有单独 Router ACK；不能把执行调用尚未返回解释为失败。共享 ACL 不扩大，worker 身份必须具备既有 owner 权限。

本地 GetRun 只提供基础报告，丢失原响应后可能拿不到 Sequence 逐步结果/Compose 正文；映射 incomplete 而不自动重新执行。router_local 的 TargetInfo=null / 空 handle 是合法结果。当前宿主 input_required 的续作行为首期按能力关闭；未来启用时旧本地 RunId 保持终态，回答创建新的 execution/routerRunId 并携带 continuation，产品 run 可以仍是原任务。

双方验收：H5-wire-parity、H5-bootstrap-selector、H5-resume-handle、H5-router-local-no-host、H5-error-frame、H5-getrun-incomplete、H5-cancel-outcomes、H5-p0-fence。Router/宿主功能归既有工程和原 change，不以此交接复制其锁与状态机。

## 7. H6：资料与成果

ArtifactRef 为 `{artifactId, version}`；解析后的 Artifact 包含 origin、mediaType、kind、size、contentHash、availability、previewRefs、sourceRunId?、sourceExecutionId?、parentRefs。origin=uploaded 的参考资料可以没有 sourceRunId，归属项目与上传人必须存在；origin=generated 的成果必须关联 sourceRunId，宿主产出还应关联实际 executionId。availability 为 uploading/available/failed/missing，永久身份不包含临时 URL。

| 接口（相对 /api/v1） | 提交 | 返回 |
|---|---|---|
| POST /projects/{id}/uploads | 文件名称、mediaType、size、用途及适用来源 execution | uploadId、限额、expiresAt、授权上传票据 |
| PUT /uploads/{id}/content | 上传票据与文件字节 | 收到的字节数；仍不是 available |
| POST /uploads/{id}/complete | contentHash、size | 校验并持久化后返回 ArtifactRef/metadata；重复相同完成幂等 |
| GET /projects/{id}/artifacts；GET /artifacts/{id}?version={v} | 用户项目权限或绑定该 execution 的设备权限 | 授权列表或精确版本 metadata |
| POST /artifacts/{id}/download-ticket | version、用途 | 有期限且绑定该资源的下载 URL/票据 |
| GET /artifact-content/{ticket} | 有效票据 | 原文件字节；过期/无权失败，不把本地路径作为 URL |

设备上传/下载权限只覆盖云端分配给该设备的输入与输出 execution。来源 run/execution 由云端关联校验，不接受任意客户端把文件挂到别人的任务。上传元数据和内容通道共享限额，撤权后不得用新票据继续访问。

上传协议：申请 uploadId 与限额 → 在授权 HTTPS 请求中传文件 → complete 提交 hash/size → 服务核验且持久保存 → 原子创建可用 metadata/事件。云端只承诺实际存在的文件格式。网页下载经项目授权获得临时票据，过期可重新申请，不改变 Artifact 身份。

Connector 接收 inputBindings：每项是 ArtifactRef 与允许的参数绑定槽位。下载并校验后，在自己的工作目录生成本机路径，只替换 schema 明确的文件参数/代码资料槽位；其余领域参数不静默改写。云端/浏览器绝对路径不作为本机路径接受。需要已有 Windows 文件时，由明确的文件选择/允许目录登记其引用再消费。

本地图像 base64 或输出文件先由 Connector 提取、记录并上传。结果执行成功但文件传输失败时，outcome 可为 succeeded、成果仍未 available；重传文件不重新执行。无文件的成功操作只返回摘要/effects。超限、hash 不符、引用无权或版本缺失需返回明确错误。

WEB 的批注引用 artifactId/version/pageId/coordinateSpace，图片/PDF 页面坐标与板面位置分开。成果来源可回到 run，run 可定位成果；未知类型保留文件卡、来源和下载。

双方验收：H6-upload-commit、H6-hash-mismatch、H6-expired-ticket、H6-path-binding、H6-retry-upload-only、H6-no-file-success、H6-annotation-version、H6-unknown-preview。

## 8. H7：状态恢复与事件投影

run 受理、execution 创建/派发资格、取消意图、结果接收和对应状态事件在云端事务库中提交；聊天内容仍由 Pi 历史提供。公开消息投影以 Pi entry/message 引用去重，流式片段以 eventId/sequence 去重，投影不可作为重新执行依据。

会话快照携带一致的 eventCursor；新事件从该游标之后订阅，读快照期间的事件不能丢。游标超保留范围返回 resync_required 及新快照/游标；事件日志用于回放，不独立成为另一份可编辑聊天历史。首期事件表即可，不需要事件总线产品。

流式文字的已显示前缀与其delta事件/游标在同一事务保存为只读派生checkpoint。快照在Pi完整历史上合并尚未完成的前缀，即使较早delta已超过事件保留窗口也能衔接后续offset。Pi落盘完整消息后同事务清除该checkpoint，完成消息优先；checkpoint不进入模型上下文，也不成为另一份可编辑聊天历史。存储失败时前缀与游标共同回滚，不发布失败事务的事件。

云端崩溃后：恢复所有 accepted/inflight run 与 Pi 映射 → 重新读取 journal/Router 观测 → 已确认终态补事件，未确定进入 recovery_required → 用户明确继续模型轮次。必须区分网络中断、云端重启、Connector 重启和 Router 重启，不能用同一个 connected 布尔值推断结果。

幂等记录在产品任务存续期内保留；删除产品内容后保留最小去重摘要/tombstone，原键重投返回原记录或已删除状态，不能再派发。首期不自动清理这些去重凭据，也不引入请求 epoch 协议；数据库和 journal 达到已声明容量上限时明确拒绝新受理，不能为了清理而使旧命令重新有效。事件与文件按各自保留策略清理，不连带删除去重证据。持久卷缺失或日志损坏时拒绝新写并报告，不用空库自动恢复接单。

双方验收：H7-snapshot-race、H7-projection-duplicate、H7-pi-db-crash-window、H7-cloud-restart、H7-missing-journal、H7-idempotency-retention、H7-cancel-persisted、H7-no-automatic-write-replay。

## 9. 开发交接完成清单

每个 H 编号都在 tasks 中有负责模块和验收任务。实现者更新 HANDOFF 的同编号记录，包含：

1. 实现文件/公开导出/版本和构建产物。
2. schema 路径、fixture 名称、提供方及消费方验证命令/结果。
3. 受理点与持久写入点、超时/取消/恢复行为，已知不支持的能力。
4. 真实联调环境与输出证据；涉及 Windows 的记录机器、日期、Router/宿主版本。
5. 配置变量名称和运行依赖；不记录凭据值。

完成判据：同一份 fixture 通过两端验证，跨边界异常场景通过，真实云端到 Windows 的端到端证据存在。仅代码完成、仅 mock 通过或仅 Linux 编译均不得标记真实执行交接完成。
