# error-protocol Specification

## Purpose
规定失败如何被表达与传播：`ErrorCode` 是机器稳定码、`ErrorDetail` 只是诊断文本，两者不得互相顶替；并把「不产生半截产物」「不出现跨层反向依赖」这类会让错误语义漂移的结构性约束一并钉住。

## Requirements
### Requirement: 稳定 ErrorCode 契约

`ExecutionReport` SHALL 以 `ErrorCode`（机器稳定码）+ `ErrorDetail`（诊断文本）表达失败，
删除 `ExecutionReport.Error`。控制管道返回的稳定码 SHALL 原样进入最终报告，禁止转写成自然语言。

**空码与非空码 SHALL 按"是否故障"分野，SHALL NOT 按"是否 `Succeeded`"分野**：

- `Succeeded` 报告的 `ErrorCode` / `ErrorDetail` SHALL 为空。
- `InputRequired` 报告的 `ErrorCode` SHALL 为空，`Success` SHALL 为 false。它是终态但**不是故障**。
- 故障终态（`Failed` / `Cancelled` / `TimedOut`）的 `ErrorCode` SHALL 非空。

ErrorCode 集合（`InvalidRequest` / `RequestExpired` / `CompileFailed` / `ControlPipeUnavailable` /
`ControlPipeBusy` / `TargetAiMoGHBusy` / `TargetChanged` / `ExecutionCancelled` / `ExecutionTimedOut` /
`RuntimeFailed` / `ResponseWriteFailed` / `HostInstanceNotFound` / `HostInstanceGone` /
`InvalidTargetHandle` / `TargetHandleExpired` / `InvalidInputResponse` / `InputRequestExpired` …）
SHALL 与 `SKILL.md` 一致，且清单穷尽性 SHALL 由守卫测试断言。

> **单一权威**：`InputRequired` **自身**的语义由 `interactive-input` 定义；
> 本条只声明它在**错误码契约**中的位置（空码、非故障）。二者若分歧，以 `interactive-input` 为准。

**本次改写理由**：原条款以「`Succeeded` 空码 / 其余终态非空码」二分。`InputRequired` 落地后
该二分给出错误结论 —— 一份形状正确的 `InputRequired` 报告会在发布边界被判非法
（这是 5.4 落地时被新枚举值引爆的真实缺陷，`ExecutionReport.IsValidTerminal` 已改为按
`IsFaultTerminal` 分野）。同时补入块 1.4 新增的六个稳定码。

> ⚠ **"畸形 `InputRequired` 在提交点被拒"不在本 delta 里**，尽管它读起来是本条的自然推论。
> 两个终态提交点目前**只校验状态迁移、不校验报告形状**，发布器直接序列化报告
> （`ExecutionPipeProtocol` / `ExecutionPipeClient`），合法性是接收端在**报告已经发出之后**才查的。
> 把它写进这里就会重犯 12.7 那个错误 —— 把没实现的行为写成 SHALL。
> 该条款归 `aimo-interactive-input-c2`（其任务 4.1/4.2），与它的生产者一同落地。
>
> ⚠ 本条只声明**已实现**的部分。`InvalidInputResponse` 与 `InputRequestExpired`
> 两个码目前**只有定义、没有生产者**（交互输入的行为半边在 `aimo-interactive-input-c2`）。
> 它们出现在集合里是因为码本身已注册并受穷尽性守卫约束，
> 本 delta SHALL NOT 声称它们已被任何执行路径产生。

#### Scenario: ErrorCode 对本地化/异常链稳定(PBT)
- **GIVEN** 同一失败类别的随机本地化消息与异常链
- **WHEN** 映射为报告
- **THEN** 所得 ErrorCode 一致；ErrorDetail 可含异常信息但不得改写 ErrorCode；不一致即证伪

#### Scenario: 非故障终态必为空码(PBT)
- **GIVEN** 穷举全部五个终态
- **WHEN** 检查其 `ErrorCode` 约束
- **THEN** `Succeeded` 与 `InputRequired` 必为空码，其余**三个**故障终态
  （`Failed` / `Cancelled` / `TimedOut`）必为非空码；任一格反转即证伪

### Requirement: 原子文件发布
request/response 发布 SHALL 使用同目录唯一临时文件 + `Flush(true)` + 原子 rename;并发读取 SHALL 永不观察到截断/半写 JSON;目标文件已存在时 SHALL 拒绝覆盖(防同 RunId 重放覆盖终态)。

#### Scenario: 无半写可见(PBT)
- **GIVEN** 随机大小报告,在写入/flush/rename 前后杀进程并高频轮询读取
- **WHEN** 读取目标文件
- **THEN** 只见「不存在」或「完整可解析 JSON」;出现存在但不可完整解析即证伪

#### Scenario: 单一获胜者(PBT)
- **GIVEN** 并发多个 writer 写同一路径
- **WHEN** 结束
- **THEN** 至多一个成功且最终文件等于获胜者完整内容

### Requirement: 移除 GH→Windows 反向依赖
AiMo.Grasshopper SHALL 不引用、链接或复制桌面侧(`AiMo.Compile` / `AiMo.Editor`)源码;`GHScriptIO`/`GH_ParamSyntaxNodeInfo` SHALL 迁入 `AiMo.Common` 的 GH script package 类型(现为 `GhScriptPackageIO` / `GhParameterDescriptor`),由桌面侧与 AiMo.Grasshopper 共同引用。

#### Scenario: 依赖图无反向边(PBT)
- **GIVEN** 解析各 csproj 的 Compile Include/Link 与 ProjectReference
- **WHEN** 检查 AiMo.Grasshopper
- **THEN** 无任何路径进入 `../AiMo.Compile` 或 `../AiMo.Editor`;发现即证伪

