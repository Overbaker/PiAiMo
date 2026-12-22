# interactive-input Specification

## Purpose
规定一次执行在**中途需要人回答**时的协议面：`InputRequired` 作为不可逆终态、追问与回填的数据形状、`inputRequestId` 与版本/幂等语义。**数据形状已落地，运行时行为尚未落地**（在办变更 `aimo-interactive-input-c2`）。

## Requirements
### Requirement: `InputRequired` SHALL 是不可逆终态

`ExecutionStatus` SHALL 在末尾追加 `InputRequired`，SHALL NOT 重编号既有值。

- 它 SHALL 只能由 `Running` 抵达。
- 它 SHALL 是终态且无出边。
- 它 SHALL NOT 进入 `ActiveOrder`，因此活动态仍严格沿主序前进一步。
- 它 SHALL NOT 被视为故障：`ErrorCode` SHALL 为空，`Success` SHALL 为 false。`Failed` / `Cancelled` / `TimedOut` 仍 SHALL 携带非空 `ErrorCode`。
- 它 SHALL NOT 可由故障工厂构造。
- 终态提交 SHALL 按"能否迁移"推出是否补 `Finalizing`，SHALL NOT 按终态名写死：仅当"从当前状态到不了、但站上 `Finalizing` 就到得了"时才补。`InputRequired` 因而 SHALL 直接由 `Running` 提交。

SHALL NOT 引入非终态的暂停状态。暂停态会同时破坏终态不可逆与活动态前进两条不变量，并要求跨已关闭的连接维持续算上下文——而传输是一请求帧一响应帧后即关闭。

#### Scenario: 终态无出边
- **GIVEN** 状态 `InputRequired`
- **WHEN** 穷举所有目标状态调用迁移判定
- **THEN** 全部为不允许

#### Scenario: 非故障终态
- **GIVEN** 一份 `InputRequired` 报告
- **WHEN** 检查其错误码与成功标志
- **THEN** 错误码为空，成功标志为 false

#### Scenario: 活动序不含它
- **GIVEN** 活动态主序
- **WHEN** 检查其中是否含 `InputRequired`
- **THEN** 不含

#### Scenario: 由 Running 直接提交
- **GIVEN** 一个处于 `Running` 的 run
- **WHEN** 提交 `InputRequired` 终态
- **THEN** 提交成功，SHALL NOT 因中间态缺失而被判为"已有终态先到"

### Requirement: 带答案的重试 SHALL 是一次新的 run

客户端 SHALL 以**新的** `RunId` 发起带答案的重试，并 SHALL 携带 `ContinuationOfRunId` 与 `InputResponses`。

原 `RunId` SHALL 永远保持终态。请求摘要 SHALL 包含 `ContinuationOfRunId`、`InputRequestId` 与规范化后的答案，因此"带相同答案的同一次重试"仍然幂等。

- 沿用原 `RunId` 重发 SHALL 因摘要不匹配而被拒。
- `ContinuationOfRunId` 与 `InputResponses` SHALL 同时出现——只带一半是自相矛盾的请求。
- 续作 SHALL NOT 指向自己。
- 答案 SHALL 指名 `InputRequestId`。
- 答案键 SHALL 按 `OrdinalIgnoreCase` 判等，并 SHALL 在摘要中先小写化再排序。传输层把任意深度上仅大小写不同的两个键判成重复键并**整帧拒绝**，故 `Ordinal` 语义会构造出序列化之后再也读不回来的对象。

> 提问的过期、答案的一次性消费与 `InvalidInputResponse` 由 `aimo-interactive-input-c2` 交付，
> 本 delta SHALL NOT 声明它们。

#### Scenario: 沿用旧 RunId 被拒
- **GIVEN** 一次 `InputRequired` 的原 `RunId`
- **WHEN** 带答案沿用该 ID 重发
- **THEN** 以摘要不匹配拒绝

#### Scenario: 相同重试幂等
- **GIVEN** 一次带答案的重试
- **WHEN** 原样重发同一请求（同新 ID、同答案）
- **THEN** 返回同一结果，不重复执行

#### Scenario: 答案顺序无语义
- **GIVEN** 两份键值相同、书写顺序不同的答案
- **WHEN** 比较其请求摘要
- **THEN** 摘要相同

#### Scenario: 键的大小写无语义
- **GIVEN** 两份仅键拼写大小写不同的答案
- **WHEN** 比较其请求摘要
- **THEN** 摘要相同

#### Scenario: 半截续作被拒
- **GIVEN** 一个只带 `ContinuationOfRunId`、不带 `InputResponses` 的请求
- **WHEN** 校验其形状
- **THEN** 拒绝

