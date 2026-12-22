# session-persistence Specification

## Purpose
规定会话绑定的**持久化与驱逐**：以 `ControlSessionId` 为唯一主键、跨进程重启后的恢复语义，以及绑定何时失效。它管的是绑定这条记录的生命周期，目标解析本身归 `target-session`。

## Requirements
### Requirement: 会话绑定 SHALL 以 `ControlSessionId` 为键

会话绑定 SHALL 以 `ControlSessionId` 为主键，SHALL NOT 以 `(DocumentKey, AgentId)` 为键。
绑定 SHALL 记录 `HostInstanceId` 与 `Scope`。

- 绑定 SHALL 是**进程内**的，SHALL NOT 落盘。
- 绑定 SHALL **不含 AI transcript 正文**（executor 不托管 AI）。
- 未保存的文档 SHALL 可以获得绑定与 handle（使用运行时身份而非文件路径）。
- 绑定数量 SHALL 有上限，LRU 上限 SHALL 为 50，淘汰 SHALL 按最久未更新（`UpdatedAt`）。
- 绑定 SHALL 记录 `LastTarget`、`UpdatedAt` 与 `Version`。
- **每一档 `Scope` 都 SHALL 写绑定**，SHALL NOT 只覆盖其中一档。
  Grasshopper 的 `Host` 与 `GhDocument` 两档此前从不写绑定，于是它们照常拿到
  `ControlSessionId` 与 `TargetHandle`，而任何 resume 都必然失败 ——
  调用方要到 resume 那一刻才发现自己拿的是个死 handle（缺陷 11.3）。
- 建会话成功时 SHALL upsert 绑定，且 `LastTarget` SHALL 取自**实际取得的 lease**，
  SHALL NOT 直接采信请求里写的目标 —— 否则一次"请求写 A、实际落在 B"的会话会把 A 记进绑定，
  而 resume 会据此回到从未被操作过的目标。
- 调用方 SHALL 携带外部编排者提供的稳定 `AgentId` 与 `ConversationId`。
- **空或纯空白的 `AgentId` SHALL 在建会话之前以稳定码 `InvalidRequest` 被拒绝**，
  且被拒的请求 SHALL NOT 铸造 `ControlSessionId`、SHALL NOT 建立任何会话。
  只把 handle 摘掉而仍然建会话，等于把资源泄漏原样留在宿主侧、只是让调用方看不见。
- 该拒绝 SHALL 对每一条建会话的路径独立成立，SHALL NOT 只在其中一条上实现。

> **为什么必须拒绝而不是"不回 handle"**：宿主只在 `AgentId` 非空时写绑定，而 handle 是
> 会话建成后无条件盖上去的 —— 空 agent 的调用方会拿到一个语法合法、却永远 resume 不了的 handle，
> 并且要到 resume 失败那一刻才发现。反过来放开宿主那个判空也不行：绑定按 `AgentId` 做作用域校验，
> 空 agent 的绑定会被**任何**同样不带 agent 的调用方 resume，那是安全退化。两条路都不通。

**本次改写理由（两处）**：

① **键变了。** 原键 `(RhinoDocumentId, AgentId)` 使同一 agent 的两个对话在同一文档上
**互相覆盖绑定并复用同一个 `ControlSessionId`**。改以 `ControlSessionId` 为键后该问题消失。

② **不再落盘。** 原条款要求写进 `PersistentSettings` 并保留到重启之后。
`HostInstanceId` 标识**一次进程存在**，宿主重启后所有 handle 必然失效 ——
把绑定持久化到重启之后不产生任何可用能力。
此项推翻先前"对齐 rhinomcp 持久化深度"的决定：**那条决定作出时尚无实例身份概念**。

#### Scenario: 首次成功后写入绑定
- **GIVEN** 一次携带稳定 `AgentId` 与 `ConversationId` 的成功 GH/Rhino 建会话
- **WHEN** 会话建立成功
- **THEN** 绑定被 upsert，含新铸的 `ControlSessionId` 与**实际 lease 得到的** `LastTarget`；
  若实际落到的目标与请求所写不同，绑定记录的 SHALL 是实际那个

#### Scenario: 每一档 scope 都能恢复
- **GIVEN** 分别以 `Host`、`GhDocument`、`GhComponent` 三档建立的 Grasshopper 会话
- **WHEN** 各自用它返回的 handle 与同一 `AgentId` 发起 resume
- **THEN** 三者都恢复成功，且恢复出的 `Scope` 与建会话时那一档相同

#### Scenario: 同 agent 两个对话互不覆盖
- **GIVEN** 同一 `AgentId` 在同一文档上建立两个会话
- **WHEN** 检查绑定
- **THEN** 存在两条独立绑定，各有各的 `ControlSessionId`

#### Scenario: 未保存文档可获得 handle
- **GIVEN** 一个从未保存过的 Rhino 文档
- **WHEN** 在其上建立会话
- **THEN** 成功并返回 `TargetHandle`

#### Scenario: 上限清理(PBT)
- **GIVEN** 持续 upsert 超过上限数量的绑定
- **WHEN** 检查存储
- **THEN** 数量不超过 50，被淘汰的是最久未更新的；不含任何 transcript 字段

#### Scenario: 绑定不跨进程存活
- **GIVEN** 一个已写入绑定的宿主进程
- **WHEN** 该进程重启后检查绑定存储
- **THEN** 为空；此前的 handle SHALL 得到 `HostInstanceGone`

### Requirement: ResumeSession SHALL 按 `ControlSessionId` 恢复并重验证

`ResumeSession` SHALL 只恢复目标绑定并对 live target 重验证，**绝不自动绑定 ActiveDoc**，
**不恢复/复制外部 AI 模型上下文**。目标不存在、文档未打开或 `InstanceId` 消失时 SHALL 明确失败或列候选。

`ResumeSession` SHALL 以 `(ControlSessionId, AgentId)` 解析绑定，SHALL NOT 以 `ConversationId` 解析。
调用方 SHALL 通过 `TargetRef`（规范 target handle）表达要恢复的会话。

- handle 不是规范形式时 SHALL 返回 `InvalidTargetHandle`。
- handle 语法合法但对应绑定已不存在（已淘汰或从未写入）时 SHALL 返回 `TargetHandleExpired`。
- handle 指向的宿主实例已退出时 SHALL 返回 `HostInstanceGone`，且 SHALL NOT 绑定到新进程里的同名文档。
- 恢复 SHALL 重建**同一 `Scope`**：宿主级或画布级会话恢复出来 SHALL NOT 凭空要求一个组件。

**本次改写理由**：原条款的恢复键是 `ConversationId`（场景「新对话携带同一 `AgentId` + `ConversationId` 可 resume」），
而 C3 改为按 `ControlSessionId` 恢复 —— `ConversationId` 不再是身份键。
原条款也没有 handle 相关的失败码，`InvalidTargetHandle` / `TargetHandleExpired` / `HostInstanceGone`
都是本 change 新增（块 1.4）。「只恢复绑定、不碰 ActiveDoc、不复制 AI 上下文」三条**原样保留**。

#### Scenario: resume 时目标已消失
- **GIVEN** 绑定指向的 GH 组件 `InstanceId` 已不存在
- **WHEN** ResumeSession
- **THEN** 明确失败(`TargetAiMoGHNotFound`)或列候选；不静默改绑当前文档

#### Scenario: 按 handle 恢复到同一会话
- **GIVEN** 一次成功 run 返回的 `TargetHandle`，其宿主进程与绑定仍存活
- **WHEN** 携带该 handle 与**同一** `AgentId` 发起 resume
- **THEN** 恢复到同一 `ControlSessionId` 与同一目标，`Scope` 与原会话一致

#### Scenario: 宿主重启后旧 handle 不落到新进程
- **GIVEN** 一个旧 handle，其宿主进程已退出而新实例已就绪并在线
- **WHEN** 携带该 handle resume
- **THEN** 返回 `HostInstanceGone` 且不返回任何 `TargetInfo`；SHALL NOT 绑定到新进程里的同名文档

