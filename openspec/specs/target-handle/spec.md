# target-handle Specification

## Purpose
规定目标的**表示法**：一个显式、可读、自包含的 target handle 字符串，以及它的解析、校验与不可伪造要求。它管「目标长什么样」，目标怎么被绑进会话归 `target-session`。

## Requirements
### Requirement: 目标 SHALL 由一个显式、可读、自包含的 handle 表示

系统 SHALL 定义一个规范的 target handle，形式为：

```
aimo:<kind>/h=<v>/d=<v>/t=<v>/s=<v>        v = 8 位小写 hex 或 -
```

`kind` ∈ `rhino` | `gh`；四段依次为宿主实例、文档、GH 组件、控制会话，取对应身份规范 hex 表示的前 8 位；不适用的段写 `-`。

- 四段 SHALL 恒定出现且顺序固定。SHALL NOT 省略不适用的段——省略会让"非规范形式一律拒绝"退化成一堆特例。
- `h` 与 `s` SHALL NOT 为 `-`：少了任一段就无法定向到一次会话。
- 无文档时 SHALL NOT 有组件：组件属于画布。

- handle SHALL 是自包含的：Router SHALL NOT 依赖任何查表状态来解析它。Router 是非守护进程，一旦退出，查表状态即消失，而 handle 的存在意义正是跨连接存活。
- handle SHALL 是可读且可解析的，SHALL NOT 加密或签名。
- handle SHALL NOT 被当作 bearer 凭据。同一用户下任何进程都能构造格式合法的 handle；安全边界仍是管道 ACL 与宿主侧的绑定校验。
- 解析 SHALL 严格：段序、大小写、段数任一不符即拒绝，SHALL NOT 做宽容修正。
- 截断到 8 hex 仅用于寻址与人读。复核分两处，各自用它手上真正有的东西（4.20 落地时修正——原先写作"宿主以完整身份复核"，而 resume 的控制帧只携带会话 id 与 agent id，`d=`/`t=` 根本不到宿主，且 8 hex 换不回 128 位身份）：
  - 宿主 SHALL 以**绑定中存储的完整目标身份**解析文档与组件，SHALL NOT 依据 handle 的截断段解析。因此选定绑定之后，`d=`/`t=` 的截断不会使宿主作用于错误的目标。
  - Router SHALL 在 resume 返回后，将宿主回报的活体身份与 handle 逐段比对，不符 SHALL 返回 `TargetChanged`。Router 是唯一同时持有二者的一方。

#### Scenario: 规范形式 round-trip
- **GIVEN** 一个规范形式的 handle
- **WHEN** 解析后重新格式化
- **THEN** 与原串逐字符相同

#### Scenario: 非规范形式被拒
- **GIVEN** 一个大小写、段序、空白或段数不符规范的串
- **WHEN** 解析它
- **THEN** 返回 `InvalidTargetHandle`

#### Scenario: 会话前缀碰撞不导致静默串台
- **GIVEN** 两条绑定的 8hex 会话前缀相同而完整会话 id 不同
- **WHEN** 用该前缀 resume
- **THEN** 两条都在时宿主 SHALL 返回 `TargetHandleExpired`（前缀歧义即 fail closed，SHALL NOT 任选一条）

#### Scenario: 恢复到别的目标必被判死
- **GIVEN** 调用方那条绑定已被淘汰，而另一条同前缀绑定仍在且指向不同目标
- **WHEN** 用旧 handle resume
- **THEN** 宿主视其为命中，但 Router 比对活体身份后 SHALL 返回 `TargetChanged`，SHALL NOT 在该目标上执行

> **已知残余**：若那两条绑定恰好指向**同一个**目标，逐段比对看不出差别。彻底消除它需要 handle 携带不截断的会话身份，或在存储中为已淘汰的 id 保留墓碑；两者都超出本 change。

### Requirement: 控制响应 SHALL 回传 `ControlSessionId`

`CreateSession` 与 `ResumeSession` 的成功响应 SHALL 携带 `ControlSessionId`。

先前该值在宿主内部铸造后即被丢弃，响应帧没有承载它的字段，因此 `ResumeSession` 虽在两侧均已实现却没有任何可达调用方。

- **任何成功建立或恢复了控制会话的执行路径**，其该次执行的每份终态报告 SHALL 携带本次 run 所对应的
  规范 `TargetHandle`。在控制会话建立**之前**产生的拒绝报告 SHALL 将该字段留空；空串不是 handle，
  调用方 SHALL NOT 把它用于 resume。这样既不伪造尚不存在的 `s`，也不放宽 `h` 与 `s` SHALL NOT 为 `-`
  的规范形式。
  **限定的是"会话建立与否"，不是"走不走 Router"** —— 后者会让 WPF 编辑器这类直连宿主的路径
  在会话已经存在时省略 handle 也变成合法，那是一次实质放宽，而消解上面那条矛盾并不需要它。

#### Scenario: 首次调用拿到 handle
- **GIVEN** 一次带显式选择器且成功建立控制会话的 Router 首次执行
- **WHEN** 该 run 抵达终态
- **THEN** 报告中含规范形式的 `TargetHandle`

#### Scenario: 会话前拒绝不伪造 handle
- **GIVEN** Router 在建立控制会话之前拒绝一次执行
- **WHEN** 该 run 抵达终态
- **THEN** 报告的 `TargetHandle` 为空，且不存在 `h=-` 或 `s=-` 的非规范占位 handle

#### Scenario: 带 handle 的后续调用走 resume
- **GIVEN** 客户端持有上一次拿到的 `TargetHandle`
- **WHEN** 用它发起新请求
- **THEN** Router 连接到 handle 内嵌的实例并调用 `ResumeSession`，而非 `CreateSession`

### Requirement: handle 与选择器同时出现时 SHALL 完全一致

请求同时携带 `TargetHandle` 与显式选择器时，二者 SHALL 完全一致；不一致 SHALL 返回 `InvalidTargetHandle`。

SHALL NOT 定义"以谁为准"的优先级规则——两者不一致意味着调用方的状态已经错乱，猜测只会把错误推迟到更难排查的地方。

#### Scenario: 不一致即拒
- **GIVEN** handle 指向文档 A，选择器指向文档 B
- **WHEN** 发起该请求
- **THEN** 返回 `InvalidTargetHandle`，不执行

### Requirement: handle SHALL 精确解析且 SHALL NOT 回落

`TargetHandle` SHALL 解析到恰好一个宿主实例、一个文档与（GH 时）一个组件。

失效时 SHALL 以下列稳定码区分，且 SHALL NOT 自动重新绑定到任何其它目标：

- 格式非规范 → `InvalidTargetHandle`
- 内嵌实例不在线 → `HostInstanceGone`
- 绑定被淘汰或移除 → `TargetHandleExpired`
- 文档已关闭或 GH 组件已删除 → `TargetHandleExpired`
- resume 成功但活体元数据与 handle 不符 → `TargetChanged`

`Save As` SHALL NOT 使 handle 失效（同一活体文档仍打开）；关闭再打开 SHALL 使其失效；宿主进程重启 SHALL 必然使其失效。

#### Scenario: 活动文档变化不影响解析
- **GIVEN** handle 指向文档 A，用户把活动文档切到 B
- **WHEN** 用该 handle 执行
- **THEN** 在文档 A 上执行

#### Scenario: 宿主重启后旧 handle 失效
- **GIVEN** 宿主重启并重新打开同一文件
- **WHEN** 用重启前的 handle 执行
- **THEN** 返回 `HostInstanceGone`，SHALL NOT 绑定到新进程里的同名文档

