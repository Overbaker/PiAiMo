# commercial-backend-requirements Specification

## Purpose
保存 2026-08-19 清退的 Server 遗产（试用/注册、过期判定、额度统计、机器绑定、分享码）的**业务语义**，供将来重建商业化后端时作为需求说明书。**实现代码一律不承接** —— 旧的传输与鉴权（零 TLS、明文 MD5 口令、凭据落盘）必须重做；文中的 `AiMoLinux/*` 路径是已删除代码的出处标注，取自 `git show archive/broker-2026-08-19:…`，不是工作树里的文件。

## Requirements
### Requirement: 商业化后端 SHALL 区分「试用」与「注册」两种账号状态

账号 SHALL 恰好处于试用（Trying）或已注册（Registered）之一。
试用 SHALL 有默认时长（旧实现为 **7 天**），到期后 SHALL 转入过期态。

> 来源：`AiMoLinux/Users/Types/RegisteredOrTrying.cs`（枚举两值）、
> `AiMoLinux/Users/Entities/UserGeneralInfo.cs`（`IsRegisteredOrTrying` 默认 Trying、`TryingDay` 默认 7）

#### Scenario: 新账号默认试用
- **GIVEN** 一个此前从未出现过的账号
- **WHEN** 首次接入
- **THEN** 其状态为试用，且获得默认试用时长

#### Scenario: 试用到期
- **GIVEN** 一个试用账号，其到期时刻已过
- **WHEN** 再次接入
- **THEN** 被判为过期，且被引导至订阅入口

---

### Requirement: 过期判定 SHALL 基于服务端统一时钟，SHALL NOT 采信客户端时间

是否过期 SHALL 由「服务端当前时刻 < 到期时刻」单一判据决定。
SHALL NOT 由客户端上报的时间参与该判定。

> 来源：`AiMoLinux/Users/Entities/UserGeneralInfo.cs` 的 `NotExpired`
> —— 旧实现取一个**固定时区的服务端时钟**（`PathsManager.ChinaNow`）与 `ExpireDate` 比较。
> 新实现 SHALL 明确时钟来源与时区语义，不再隐含"中国时间"。

#### Scenario: 客户端改本机时间无效
- **GIVEN** 一个已过期账号
- **WHEN** 客户端把本机时间调到到期日之前后再接入
- **THEN** 仍判为过期

---

### Requirement: 账号查询 SHALL 返回可区分的结果类型，SHALL NOT 用布尔压缩

查询结果 SHALL 至少可区分：已过期、订阅期内（付费）、赠送期内、账号不存在、凭据错误。
SHALL NOT 把"账号不存在"与"凭据错误"压成同一个失败值。

> 来源：`AiMoLinux/Users/Types/UserInfoEnquaryResult.cs`（五值枚举，原注释已写明
> `InSubscription` = 付费用户、`InPromotion` = 赠送用户）
> ⚠️ 新实现须权衡：对外**是否**要区分"不存在"与"凭据错误"——旧实现区分，这是**账号枚举风险**。
> 内部 SHALL 区分（用于计费与统计），对外响应 SHALL 收敛为同一错误。

#### Scenario: 付费与赠送可分
- **GIVEN** 一个付费订阅账号与一个赠送期账号
- **WHEN** 分别查询
- **THEN** 两者返回不同的结果类型，可分别计入统计

#### Scenario: 对外不泄露账号存在性
- **GIVEN** 一个不存在的账号名与一个存在但凭据错误的账号
- **WHEN** 分别以错误凭据接入
- **THEN** 对外返回的错误**无法区分**这两种情况

---

### Requirement: 账号 SHALL 记录绑定过的机器集合，且绑定 SHALL 幂等

账号 SHALL 维护一个它曾接入过的机器标识集合。
同一机器重复接入 SHALL NOT 重复记入。

> 来源：`AiMoLinux/Users/Entities/UserGeneralInfo.cs` 的 `MachineIDs` 与 `UnionMachineID`
> （旧实现为"并入即返回是否新增"的集合语义，无数量上限）
> ⚠️ 旧实现**没有机器数上限**，也没有解绑。新实现 SHALL 明确上限与解绑规则，否则机器绑定不构成任何约束。

#### Scenario: 重复绑定幂等
- **GIVEN** 账号 A 已绑定机器 M
- **WHEN** M 再次接入
- **THEN** 绑定集合不变，不产生新条目

#### Scenario: 新机器被记入
- **GIVEN** 账号 A 尚未绑定机器 N
- **WHEN** N 接入
- **THEN** 绑定集合新增 N

---

### Requirement: 分享码 SHALL 具备生命周期与分周期下载计数

分享码 SHALL 归属某个账号，SHALL 可携带名称与描述，SHALL 可被标记删除（软删）。
其下载量 SHALL 同时按累计、按月、按周三个口径计数，且跨周期时对应计数 SHALL 归零重记。

> 来源：`AiMoLinux/Users/Entities/UserShareKeyInfo.cs`
> （`KeyIsDeleted` 软删标记、`AllDownload`/`CurrentMonthDownload`/`CurrentWeekDownload` 三口径、
> `FreshMonthWeekDownloadData` 的跨周期归零、`IncreaseDownload` 三口径同增）
> 及 `AiMoLinux/Users/Types/{AddShareKeyResult,GetShareKeyResult,WriteShareKeyResult}.cs`
> （添加结果可区分：成功 / 用户名错误 / 重复 / 失败）

#### Scenario: 跨月归零
- **GIVEN** 某分享码本月下载计数为 N（N>0）
- **WHEN** 进入下一个月后再次发生下载
- **THEN** 月计数从 1 重新开始，累计计数继续递增

#### Scenario: 重复创建可识别
- **GIVEN** 账号 A 已有分享码 K
- **WHEN** 再次为 A 创建 K
- **THEN** 返回可区分的"重复"结果，而非泛化失败

#### Scenario: 软删不丢历史
- **GIVEN** 一个已标记删除的分享码
- **WHEN** 查询历史下载统计
- **THEN** 其累计计数仍可读取

---

### Requirement: 服务端 SHALL 按日与按小时留存用量统计

统计 SHALL 至少覆盖：按小时的请求分布（24 桶）、按日的请求总数、下载数、分享数、登录数、
AI 调用数、追踪数、其他数，以及**按账号维度**的当日调用次数。
统计 SHALL 能按账号状态（试用 / 赠送 / 付费）分别汇总人数。

> 来源：`AiMoLinux/AiMoStatistics/CurrentDayStatistics.cs`
> （`RequestPerHours[24]`、`RequestPerDay`/`DownloadPerDay`/`SharePerDay`/`LoginPerDay`/
> `AiAskPerDay`/`TrackPerDay`/`OthersPerDay`、按账号的 `UserDict`、`GetUserCount` 三分类）
> 及 `AiMoLinux/AiMoStatistics/{Statistics,StatisticsFile,ClockTimer}.cs`
> ⚠️ 旧实现把统计**落在文本文件**里并自带轮转。新实现的存储介质不受此约束。

#### Scenario: 小时桶完整
- **WHEN** 读取任一自然日的统计
- **THEN** 存在 24 个小时桶，未发生请求的小时其值为 0 而非缺失

#### Scenario: 按账号状态可分
- **WHEN** 汇总某日活跃账号
- **THEN** 可分别得到试用、赠送、付费三类的人数

---

### Requirement: 客户端 SHALL 收到可区分的资格状态提示

客户端 SHALL 能区分至少三种资格状态：试用中（含到期日）、试用已过期、订阅已过期。
每种状态 SHALL 对应各自的用户引导文案。

> 来源：`AiMoToServer/UserInfos/Register.cs`（`RegisterTag.Trying` / `TryExpired` /
> `SubscriptionExpired` 三分支，各带独立提示与到期日回显）

#### Scenario: 试用中回显到期日
- **GIVEN** 一个试用期内的账号
- **WHEN** 接入成功
- **THEN** 提示中包含其到期日

#### Scenario: 两种过期可分
- **GIVEN** 一个试用过期账号与一个订阅过期账号
- **WHEN** 分别接入
- **THEN** 收到不同的引导文案

---

### Requirement: 已作废的语义 SHALL NOT 被承接

prompt 工程、MultiTurn 多轮编排、RAG 规则与代码抽取规则 SHALL NOT 进入新后端。

> 依据：`aimo-pi-remote-interface-server-disposition` 定案 4。
> 对应旧代码 `AiMoLinux/MultiTurn/**`、`AiMoToServer/MultiTurn/**`、`*/AiChat/**`、`*/Settings/ReplyProcess/**`
> 一律**只删不承接**，本文件不为其保留任何需求。

#### Scenario: 作废项不复活
- **WHEN** 检索本 spec 关于 prompt / MultiTurn / RAG 的内容
- **THEN** 仅以"已作废，不承接"的形式出现，无任何需求条目

---

### Requirement: 旧实现的传输与鉴权 SHALL NOT 被承接

旧的连接方式、消息封装、口令校验与凭据存放方式 SHALL NOT 进入新后端。

> 依据：既有实测结论——旧链路零 TLS、口令为明文 MD5、数据库凭据明文落盘。
> 对应旧代码 `AiMoLinux/Server/**`、`AiMoToServer/{Client,Connect,Message,Verify}/**` 只删不承接。

#### Scenario: 不复用旧凭据形态
- **WHEN** 设计新后端的鉴权
- **THEN** 不出现 MD5 口令、明文凭据落盘、无 TLS 的明文信道

