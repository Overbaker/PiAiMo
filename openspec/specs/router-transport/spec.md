# router-transport Specification

## Purpose
规定 Agent 与 AiMo 之间**第一跳**的线上契约（`AiMo.Router/wire-spec.v3.json`）：常驻 Router 进程、命名管道 v2 帧格式与 `ControlJson` 序列化、各动词（含 `Sequence`、`DescribeCapabilities`）的受理面与预算，以及 Router 自身的启动、就绪与归属如何由可核对的事实证明。

## Requirements

### Requirement: 常驻 Router 承接第一跳，两跳复用同一套传输

Agent 客户端与 AiMo 之间 SHALL 走一个常驻 Router 进程，第一跳 SHALL 复用既有的命名管道 v2 帧格式与 `ControlJson` 序列化规则，SHALL NOT 引入 MCP、JSON-RPC 或任何新的协议与序列化系统。Router 与 Rhino/GH 插件之间的第二跳协议、DTO 与插件侧代码 SHALL NOT 在本 change 内改动。

MCP 的核心价值是第三方 AI 客户端零集成成本；本项目的客户端是自研的，该价值归零，而代价（stdout 被协议独占、typed 报告退化为 content block、信封层严格反序列化失效、SDK 依赖与协议版本跟随）是实打实的。复用既有协议使新增协议面为零。

- 第一跳 SHALL 使用**独立的 router 管道**，SHALL NOT 复用宿主控制管道的物理管道与动词集。
- 客户端面动词集 SHALL 与宿主面动词集分离：宿主面的会话建立类动词 SHALL NOT 暴露给客户端。
- 一次 agent 动作 SHALL NOT 启动新进程。
- 既定超时常量 SHALL 保持：控制管道 connect 3000 ms / exchange 30000 ms、会话管道 connect 10000 ms、帧上限 16 MiB。

#### Scenario: 插件侧零改动
- **GIVEN** Router 上线
- **WHEN** 对比插件侧源码与第二跳协议定义
- **THEN** 与本 change 之前逐字节相同

#### Scenario: 单次动作不起新进程
- **GIVEN** 一次经 Router 发起的执行
- **WHEN** 观察进程创建
- **THEN** 没有新进程被启动

#### Scenario: 客户端拿不到宿主面动词
- **GIVEN** 客户端向 router 管道发送一个仅属于宿主面的动词
- **WHEN** Router 解析该帧
- **THEN** 以稳定码拒绝

### Requirement: Router 核心必须与传输解耦

Router 的**核心**——运行编排、编译、宿主通信抽象、崩溃识别——SHALL 与第一跳传输实现分离。核心 SHALL NOT 引用命名管道类型、帧格式类型或任何第一跳线上 DTO。新增一种第一跳协议 SHALL 只需新增边缘适配器，SHALL NOT 改动核心。

不上 MCP 是基于"当前只有自研客户端"这一判断。判断可能在未来改变，而重构的代价远高于一开始就画对边界的代价。此处付出的设计成本很小，换来的是"要不要 MCP"永远是个便宜的决定。

- SHALL 由源码/依赖级守卫断言核心程序集不引用第一跳传输。

#### Scenario: 守卫挡住核心耦合传输
- **GIVEN** 核心程序集中出现对命名管道或第一跳线上 DTO 的引用
- **WHEN** 运行依赖守卫
- **THEN** 失败并指出该引用

#### Scenario: 新增协议不改核心
- **GIVEN** 需要新增一种第一跳协议适配器
- **WHEN** 检查改动面
- **THEN** 核心项目零源码改动，只有可执行程序的组合根新增适配器

### Requirement: 必须交付线上协议规范与参考客户端

本 change SHALL 交付一份机器可读的第一跳线上协议规范，以及一个可运行的参考客户端，且该参考客户端 SHALL 能完成一次真实执行。

不走 MCP 的真实代价是：非 .NET 客户端必须自行实现管道连接、4 字节小端长度前缀分帧与 v2 DTO 的 JSON 形态。这不是零成本，也不该在联调时才暴露。规范与参考实现是把这份成本显式化的唯一方式。

**新增：参考客户端 SHALL 能寻址一个由别的账号持有的 router。**

宿主用它自己的账号名推算作用域；调用方**未必**是同一个账号（agent 经 SSH 以管理员身份连入、
而宿主跑在域用户下，是真实且常见的部署形态）。因此：

- 目标账号 SHALL 可由调用方**显式**给出。
- 该显式取值 SHALL NOT 依赖环境变量之类的**隐式**来源。
  隐式来源的失败方式是**静默的**：`getpass.getuser()` 按
  `LOGNAME` → `USER` → `LNAME` → `USERNAME` 取第一个非空值，而 SSH 会话把前几个都设了 ——
  于是调用方去设最显眼的 `USERNAME` **不起任何作用，也不报错**。
  哪个变量说了算取决于会话如何被拉起，调用方无从预知。
- 调用方给的账号名 SHALL 与宿主自报的形态一致：**裸账号名，不带域前缀**。
- 🔴 **它 SHALL 只决定「跟哪个 router 说话」，SHALL NOT 授予任何权限。**
  管道的 DACL 仍是唯一的准入判据，且按设计只放属主一条 ACE。
  规范、命令行帮助与技能文档 SHALL 都把这一点写在**显眼处**，
  不得让读者以为这个参数能访问别人的 router —— 只知道名字而没有权限时，
  操作系统给出的仍然是拒绝。
- 该参数缺省时 SHALL 退回「跑客户端的那个账号」，使既有调用方一字不改仍然可用。
- 连接被拒或目标不存在时，客户端 SHALL 原样暴露该失败，
  **SHALL NOT** 自动枚举账号名、猜测作用域、改连别的端点或退到更宽松的管道。
  自动回退会把「找错了 router」变成「连上了另一个 router 并在上面执行代码」。
- 目标账号取的是 **Router 进程**自报的账号名。宿主（Rhino/GH）与 Router 通常同账号，
  但规范上以 Router 为准 —— 管道是 Router 的。

#### Scenario: 参考客户端可跑通
- **GIVEN** 参考客户端与运行中的 Router
- **WHEN** 提交一次执行请求
- **THEN** 收到终态报告

#### Scenario: 规范与实现一致
- **GIVEN** 线上协议规范
- **WHEN** 与 Router 实际接受的帧比对
- **THEN** 一致；不一致即证伪

#### Scenario: 跨账号寻址
- **GIVEN** 宿主由账号 A 持有，客户端由账号 B 运行
- **WHEN** 调用方显式指明目标账号为 A
- **THEN** 客户端算出的管道名与宿主监听的那个逐字相同

#### Scenario: 寻址不等于准入
- **GIVEN** 调用方已算出正确的管道名，但其身份不被该管道的 DACL 接纳
- **THEN** 连接仍被操作系统拒绝，且失败与「管道不存在」**可区分**
      —— 前者说明作用域对了、是权限问题，后者说明名字就没算对

#### Scenario: 跨语言同名
- **GIVEN** 任意账号名
- **WHEN** 参考客户端与 `ControlPipeNames.Router(userName)` 各自推算
- **THEN** 两者逐字相同 —— 作用域算法的「单一来源」这条 SHALL 跨语言成立，
      而不只是在 C# 一侧成立

#### Scenario: 不给就还是自己
- **GIVEN** 调用方未指明目标账号
- **WHEN** 客户端推算管道名
- **THEN** 用运行它的那个账号，行为与本 change 之前一致

### Requirement: 宿主专属状态必须是调用作用域的

宿主引用集、宿主版本、目标 lane 与语言标志 SHALL 组成一个**不可变的每调用上下文**随调用传递，SHALL NOT 存放在进程级可变静态中。

现状在握手后写三个进程全局静态。一进程一调用时无害；常驻进程并发时，请求 A 装入的引用集会被请求 B 覆盖，而请求 A 随后新建的编译器快照到的是 B 的引用集——**编译会通过，装载才出错，错因指向完全错误的位置**。同一机制下，脚本属性会在本次握手之前快照到**上一个宿主**的版本。

- 执行路径 SHALL NOT 写入这些静态；SHALL 由源码级守卫断言。
- 语言 SHALL 由每调用上下文携带，SHALL NOT 读取全局语言标志。
- 交互式编辑器 SHALL 一并迁移到同一上下文类型——它调用同一组静态设置方法，不迁移则不可编译。

#### Scenario: 并发不同宿主各用各的引用集（PBT）
- **GIVEN** 两个并发请求分别指向不同版本/不同 lane 的宿主，编译带随机延迟
- **WHEN** 各自编译
- **THEN** 各自使用自己的引用集与宿主版本；任一请求观察到对方的引用集即证伪

#### Scenario: 守卫挡住静态写入回潮
- **GIVEN** 有人在执行路径重新引入对宿主专属静态的写入
- **WHEN** 运行源码守卫
- **THEN** 失败并指出该位置

### Requirement: 编译缓存键必须包含宿主身份与内容指纹且有界

编译缓存的键 SHALL 包含宿主引用集、宿主版本、目标 lane 与语言标志，且引用程序集 SHALL 以**内容指纹**而非"路径是否存在"参与键。缓存 SHALL 有容量上限与过期策略，成功与失败 SHALL 分别设定存活时长。

现状键只有脚本哈希与一个「引用路径是否存在」的哈希——不含内容、长度、时间戳或程序集标识，也不含任何宿主身份。今天每次调用新建编译器，缓存活一次就死，缺陷不暴露；常驻后它可能返回**为另一个宿主编译的 DLL**，或在外部程序集已变更后仍返回陈旧的失败结果。

- 键的编码 SHALL 消除歧义（长度前缀而非字符串拼接），避免不同输入映射到同一键。
- 同一键的并发编译 SHALL 单飞，取消或失败 SHALL NOT 留下缓存条目。

#### Scenario: 换宿主不复用旧产物
- **GIVEN** 同一段源码先后针对两个不同宿主编译
- **WHEN** 第二次编译
- **THEN** 不复用第一次的产物

#### Scenario: 外部程序集变更使缓存失效
- **GIVEN** 一个被引用的外部程序集内容已变更，但路径、长度与时间戳都不变
- **WHEN** 重新编译同一段源码
- **THEN** 不返回陈旧结果

#### Scenario: 键无歧义（PBT）
- **GIVEN** 随机生成的上下文与源码组合，每次只改动其中一个字段
- **WHEN** 计算键
- **THEN** 相同输入得相同键、任一字段不同即得不同键；两者任一被证伪即失败

### Requirement: 取消必须贯穿到宿主

请求取消 SHALL 传播到第二跳并向宿主发出取消；第一跳与第二跳的连接与交换 SHALL 能观察取消令牌；编译路径 SHALL 接受取消令牌并在有界时间内让出。

现状靠**进程被杀**兜底：外部终止会硬停不可取消的解析与编译、关掉管道句柄、复位全部进程静态。常驻后这层兜底消失，而当前第二跳客户端的连接是固定同步超时、交换用的是不接受令牌的等待，编译的解析/诊断/发射全同步且不接受令牌，且整条链路**从不发送取消动词**。

- 取消、宿主完成、超时与传输失败 SHALL 通过同一个终态闸门竞争，SHALL NOT 产生第二份终态报告。
- 取消 SHALL NOT 留下部分产物。

**取消 SHALL NOT 因抵达早于注册而丢失**。取消连接与执行帧是两条独立连接，前者可以超车。因此：

- 宿主 SHALL 在**解析出合法执行帧后立即**登记该 RunId，且 SHALL 先于目标校验与租约获取；
  两个宿主的受理窗口 SHALL 一致。
- 对尚未登记的 RunId 发出的取消 SHALL 被记住：登记动作 SHALL **原子地**消费该意图并当场取消，
  SHALL NOT 让一个已被取消的 run 进入执行。
- 该记忆 SHALL 有界：**TTL 60 秒、上限 4096 条**。无界记忆会让任意 RunId 成为同用户内存拒绝服务向量；
  60 秒足以覆盖赛跑窗口，因为登记本应是瞬时的，更长的遗漏由 Router 重试兜住。
- Router SHALL NOT 丢弃第二跳 CancelRun 的结果：收到 `RunNotFound` SHALL 在既有 drain 预算内
  按有界退避重试，直至被受理、宿主自行完成或预算耗尽。
- `CancelAccepted` SHALL NOT 被解读为宿主已终止。

#### Scenario: 取消抵达宿主
- **GIVEN** 一个在飞的执行被调用方取消
- **WHEN** 取消生效
- **THEN** Router 向第二跳发出取消，且宿主侧该 run 被登记为取消

#### Scenario: 取消早于注册仍然生效
- **GIVEN** 一个 RunId 的 CancelRun 先于其执行帧抵达宿主
- **WHEN** 该 RunId 随后被登记
- **THEN** 登记当场即取消，该 run SHALL NOT 开始修改文档

#### Scenario: 取消记忆有界且会过期(PBT)
- **GIVEN** 随机交错的 Cancel、Register、重复 Cancel、Dispose、TTL 过期与容量压力
- **WHEN** 观察
- **THEN** 条目数不超过 4096；超过 TTL 后的登记 SHALL NOT 被取消；令牌至多触发一次

#### Scenario: RunNotFound 会被重试
- **GIVEN** 宿主对前若干次 CancelRun 返回 `RunNotFound`，其后返回 `CancelAccepted`
- **WHEN** Router 处理取消
- **THEN** Router 在预算内重试直至受理；一次 `RunNotFound` 即放弃取消 SHALL 视为证伪

#### Scenario: 重复执行帧不能替换活跃取消登记
- **GIVEN** run A 已登记且仍在运行
- **WHEN** 另一个会话提交同一 RunId 的执行帧
- **THEN** 新帧以 `InvalidRequest` 拒绝；A 的取消源 SHALL 保持可达，不被新帧覆盖或注销

#### Scenario: 编译可被取消
- **GIVEN** 一次进行中的编译
- **WHEN** 请求取消
- **THEN** 编译在有界时间内让出，不需要杀进程，且不产生缓存条目与残留文件

#### Scenario: 终态唯一（PBT）
- **GIVEN** 随机交错的取消、宿主完成、超时与断管
- **WHEN** 竞争终态
- **THEN** 恰好产生一份终态报告

### Requirement: 编译产物必须被回收且不得删除在用文件

agent 执行路径 SHALL 自带编译产物的回收策略并真正触发它，SHALL NOT 依赖交互式编辑器代为清理。回收 SHALL NOT 删除任何正被引用或即将被宿主装载的产物。

已存在的清理入口全仓**唯一调用方是交互式编辑器**——于是纯 agent 使用的机器上产物从不被清理。而 Router 也参与清理后，两者会**并发操作同一目录**，需要明确的所有权与协调，否则会删掉对方正在用的文件。

- 产物 SHALL 以**组**（同一基名的全部文件）为单位管理，SHALL NOT 逐文件独立删除。
- 产物路径进入执行请求之前 SHALL 先取得引用凭据；凭据 SHALL 在收到终态报告后才释放。
- 无法观测到装载完成的路径（断管）SHALL 有隔离期后再释放，SHALL NOT 立即回收。

#### Scenario: 长时间运行不无限增长
- **GIVEN** Router 连续执行大量编译
- **WHEN** 观察产物目录
- **THEN** 体积受回收策略约束，不随执行次数无限增长

#### Scenario: 不依赖编辑器
- **GIVEN** 一台从未打开过交互式编辑器的机器
- **WHEN** Router 长时间运行后观察产物目录
- **THEN** 回收仍然发生

#### Scenario: 不删在用产物（PBT）
- **GIVEN** 随机交错的请求派发、缓存命中、请求完成与回收触发
- **WHEN** 执行
- **THEN** 没有任何执行中的请求因产物缺失而失败

### Requirement: 宿主故障必须译成明确的故障码

第二跳的连接中断、宿主退出或宿主崩溃 SHALL 被翻译为**明确区分**的稳定故障码，SHALL NOT 让调用方只观察到第一跳超时或一个语义无关的通用码。

现状断管被通用映射器映成"报告写不出去"——调用方收到的是语义完全错误的码，并会据此臆测原因。区分「宿主崩溃 / 干净退出 / 插件未装 / 版本不符 / 启动超时」正是常驻进程存在的主要收益之一。

#### Scenario: 断管不被误报为写入失败
- **GIVEN** 执行期间宿主进程消失
- **WHEN** Router 生成终态报告
- **THEN** 错误码表达的是宿主侧故障，而非报告写入失败

### Requirement: 无宿主测试规模不得回退

不需要运行中 Rhino 即可执行的测试用例数 SHALL NOT 因引入 Router 而减少，当前基线为 **399 个用例**，且 SHALL 保持零测试工程依赖运行中的 Rhino。

失去意义的测试（请求/响应文件、退出码一致性）SHALL 由等价数量的 Router 侧覆盖替代，SHALL NOT 净减少。新增覆盖 SHALL 包含多宿主并发、编译缓存键正确性、取消传播与产物回收安全。

#### Scenario: 用例数不减少
- **GIVEN** Router 落地后的测试面
- **WHEN** 统计无宿主测试用例
- **THEN** 总数不低于 399

### Requirement: 回归基准必须存在且逐字段可证伪

仓库 SHALL 存有一份录自**真机 Router** 的黄金基线（请求 → 终态报告），
并 SHALL 在重放时逐字段比对。基线 SHALL 记录它录自哪个 commit 与哪个宿主版本——
一份不知道录自哪的基线，在出现分歧时无法判断该改哪一边。

- 比对 SHALL 逐字段进行；时间戳等易变字段可豁免，但豁免项 SHALL 显式列出，SHALL NOT 笼统跳过。
- 无法重放的样本（其报告取决于环境态而非请求）SHALL 写明它依赖的环境前提；
  **无声跳过与"忘了比"无从区分**。
- 覆盖面 SHALL 由基线自身的形状校验保证，SHALL NOT 依赖记忆：
  五条 lane（`rhino-code` / `gh-code` / `operation` / `composer-scaffold` / `composer-apply`）
  每条都 SHALL 至少各有一条成功与一条失败样本。

#### Scenario: 黄金样本回归
- **GIVEN** 一批录自真机 Router 的请求与终态报告
- **WHEN** 在 Router 上重放这些请求
- **THEN** 报告逐字段等价（显式豁免项除外）

#### Scenario: 豁免必须具名
- **GIVEN** 等价性比对配置
- **WHEN** 检查豁免列表
- **THEN** 每个豁免字段都被具名列出

#### Scenario: 跳过必须写明理由
- **GIVEN** 一条被标为不可重放的样本
- **WHEN** 重放整批基线
- **THEN** 该样本 SHALL 带有非空的环境前提说明；缺说明即判失败，而不是静默跳过

### Requirement: 第一跳 SHALL 提供 `DescribeCapabilities` 动词，用于发现 Router 本地能力

`CapabilityRegistry` 是**进程内静态**汇总点，其可行前提写死为「同一个 Rhino 进程」
（`AiMo.Common/Operations/CapabilityRegistry.cs:7-22`）。Router 是另一个进程，
因此 Router 本地算子**永远不可能**出现在插件的 `describe_capabilities` 结果里。
若不补一条发现面，本 change 的交付物在 agent 眼里等于不存在。

- 新增动词 `DescribeCapabilities` SHALL 返回 Router **本地目录**的实时投影
  （`OperationCatalog.Describe()`），含每条操作的 name / version / scope / 只读标志 /
  参数与结果 schema / 哈希。
- 它 SHALL NOT 返回任何插件侧算子 —— 那些仍由 `describe_capabilities` 操作负责。
  两个发现面各自诚实地只说自己那一份，SHALL NOT 假装聚合。
- 该动词 SHALL NOT 需要 `runId`、`hostInstanceId`、`agentId`、`deadlineUtc`
  或任何目标；它与 `Status` / `ListInstances` 同属无截止时间动词，
  预算落到上界（`AiMo.Router.Tests/RouterProtocolTests.cs:57`）。
- 它 SHALL 是那份目录的确定性投影：增删一个注册而**不碰发现代码**，
  输出与哈希 SHALL 自动变化。
- SHALL NOT 在 Router 侧注册一条名为 `describe_capabilities` 的操作 ——
  该名字已在 Rhino 侧注册（`AiMo.Rhino/Operations/AutomationHistoryViewportOperations.cs:164`），
  重复注册违反「每条操作恰好注册一次」（`CapabilityRegistry.cs:108-124`）。

#### Scenario: 零实例时仍能发现本地能力
- **GIVEN** 本机没有任何 Rhino / Grasshopper 在运行
- **WHEN** 调用方发 `DescribeCapabilities`
- **THEN** 返回两条离线算子的完整 schema，且 `ListInstances` 同时返回空集而不报错

#### Scenario: 发现是注册的投影而非手写
- **GIVEN** 有人在本地目录里增删一条注册
- **WHEN** 重跑 `DescribeCapabilities`
- **THEN** 输出与 `CatalogHash` 随之变化，且发现代码一行未改

#### Scenario: 两个发现面互不冒充
- **GIVEN** Rhino 正在运行
- **WHEN** 分别调 `DescribeCapabilities` 与 `describe_capabilities`
- **THEN** 前者只含离线算子、后者只含插件算子，两边都不包含对方那一份

### Requirement: 宿主寻址校验 SHALL 发生在本地/远端分类之后

> 这是一条**新增**义务，不是对既有条款的改写：活动 spec 里没有任何 requirement 规定过
> 寻址校验发生在哪一层（`openspec/specs/router-transport/spec.md` 现有十条均不涉及）。
> 下面记录的「原行为」只是变更理由，不构成对某条既有 requirement 的 MODIFIED。

原行为：`RouterRequestDispatcher` 在任何分类之前无条件要求
`HostInstanceId` 或 `TargetRef` 二者有其一（`AiMo.Router.Dispatch/RouterRequestDispatcher.cs:70-76`），
并以 **Error 帧**拒绝。这使得任何无宿主调用根本进不来。

新行为：

- 派发器 SHALL NOT 再做这项校验；`Execute` 继续经 `IAiMoRouter` 下沉。
- `RouterExecutionService` SHALL 先分类请求是否由本地 lane 受理，
  仅对**非**本地请求要求 `HostInstanceId` 或 `TargetRef`。
- 缺地址的非本地请求 SHALL 以稳定码 `HostInstanceNotFound` 失败，
  但包装从 Error 帧改为一份**失败的终态 `ExecutionReport`**（Boss 定案已接受）。
  错误码与文案 SHALL 不变。
- 这一处可观察行为变化 SHALL 写进 `AiMo.Router/wire-spec.v3.json` 并由守卫锁死，
  SHALL NOT 只存在于实现里。
- 第一跳版本 SHALL 保持 3 —— 这是响应包装的变化，不是帧结构不兼容。

**为什么不留在派发器**：派发器要做这项分类就得拿到目录，而那意味着 Router 里出现
第二份可漂移的算子清单。把分类放在已持有目录的那一层，是唯一不复制目录的位置。

#### Scenario: 缺地址的宿主请求错误码不变
- **GIVEN** 一个 `kind=Operation`、`scope=RhinoDocument`、既无 `hostInstanceId` 也无 `targetRef` 的请求
- **WHEN** router 受理它
- **THEN** 返回 `HostInstanceNotFound`，包装为终态报告

#### Scenario: 已正确寻址的既有调用逐字不变
- **GIVEN** 任意一条带合法 `hostInstanceId` 的既有请求
- **WHEN** 前后对比响应
- **THEN** 行为逐字相同，无新增或缺失字段

#### Scenario: wire spec 与实际受理对账
- **GIVEN** 内嵌的 `wire-spec.v3.json`
- **WHEN** 守卫拿它与 router 实际接受的动词表和响应字段对账
- **THEN** `DescribeCapabilities` 与新的寻址例外都在册，无漂移

### Requirement: Router 进程 SHALL 有明确的生命周期拥有者

产品 SHALL 提供恰好一个组件负责启动 Router 并持有其 `--owner-pid` 身份。
该组件 SHALL 把**自己的**进程号作为 owner，SHALL NOT 传宿主（Rhino/GH）的进程号。

理由：Router 是每用户单例、由多个宿主共享，而 `--owner-pid` 只认单个进程。
传宿主 pid 会让第一个退出的宿主带走第二个仍在使用的 Router。

- 该组件 SHALL NOT 启动或以任何方式管理 Rhino/Grasshopper —— 两个插件在加载时自起控制管道，
  宿主与 Router 的启动顺序 SHALL 无关紧要。
- 一次 agent 动作 SHALL NOT 启动 Router；启动 SHALL 是一次显式的会话级动作。
  （这条与既有的「单次动作不起新进程」一致，不是新增约束。）

#### Scenario: owner 消失后 Router 自行收尾
- **GIVEN** 拥有者进程持有一个由它启动的 Router
- **WHEN** 拥有者进程以任意方式终止（正常退出、崩溃、被强杀）
- **THEN** Router 自行收尾，不留孤儿进程

#### Scenario: 拥有者不牵连宿主
- **GIVEN** 两个 Rhino 实例同时使用同一个 Router
- **WHEN** 其中一个 Rhino 退出
- **THEN** Router 仍然存活并继续服务另一个

### Requirement: 启动结果 SHALL 由事件归约得出，SHALL NOT 在输出回调中采样进程状态

启动事实 SHALL 由子进程创建、匹配的结构化记录、退出、两条流 EOF、启动前外部实例检查和截止事件归约产生。输出回调 SHALL NOT 查询 HasExited 等进程状态；已退出且输出收全 SHALL 同时要求退出和两条流 EOF。最终结论 SHALL 对保持单流次序与因果关系的事件交错一致。

#### Scenario: 事件交错不改变结论(PBT)
- **GIVEN** 匹配的启动记录、退出、两条流 EOF 和适用的探测/失败事实
- **WHEN** 按保留单流顺序与因果关系的不同次序归约
- **THEN** 最终状态一致

#### Scenario: 尾部输出不丢失
- **GIVEN** 子进程退出前写出没有换行的最后一行
- **WHEN** 监督者确认输出已收全
- **THEN** 最后一行已接收，不仅凭进程退出就提前释放读取器

### Requirement: 「活着但失聪」SHALL 是一个可被识别的状态

监听池永久放弃 SHALL 产生结构化失败事实，Router SHALL 拒绝新工作并进入有界关闭，释放单实例互斥锁。排空阶段仍活着 SHALL NOT 被报告为健康；终止连接 SHALL NOT 被解释为宿主取消已完成。前端 SHALL 展示失败/正在退出及后续重启入口，不无限等待失聪进程自行恢复，不自动重放未知执行。

#### Scenario: 监听放弃后不报健康
- **GIVEN** Router 曾经就绪，后来监听池放弃
- **WHEN** 更新运行状态
- **THEN** 显示失败或正在退出，Router 有界结束而不继续以历史 ready 报健康

#### Scenario: 管道消失即不健康
- **GIVEN** 已观测到管道消失或监听失败
- **WHEN** 更新状态
- **THEN** 不因进程仍存活而显示在监听

### Requirement: 启动结果判定 SHALL 是无宿主可测的纯函数

判定 SHALL 实现为一个不接触进程、UI、时钟与文件系统的纯函数：
输入为观测量的取值组合，输出为唯一状态。超时 SHALL 作为**输入的布尔量**传入，
SHALL NOT 由判定自身计时。

该函数 SHALL 位于可在无 Rhino、无 Windows 环境下编译与测试的程序集中。

理由：既有 requirement「无宿主测试规模不得回退」要求新增逻辑必须可在纯核测试中覆盖。
启动器本身是 `net8.0-windows`，若判定写在窗口代码里，则本次新增的逻辑一行都不可测。

- 判定 SHALL 是全函数：任意观测量组合 SHALL 返回一个状态，SHALL NOT 抛异常。
- 判定 SHALL 是确定的：相同观测量组合 SHALL 恒返回相同状态。

#### Scenario: 判定全函数且确定(PBT)
- **GIVEN** 观测量各维度的任意组合（含互相矛盾的组合）
- **WHEN** 反复调用判定
- **THEN** 每次都返回恰好一个状态，不抛异常，且同输入同输出；出现异常或不一致即证伪

#### Scenario: 无宿主测试覆盖新增逻辑
- **GIVEN** 本 change 新增的判定逻辑
- **WHEN** 在不含 Rhino 与 Windows 的环境中运行测试
- **THEN** 判定的全部状态分支均被覆盖

### Requirement: 生命周期拥有者 SHALL NOT 污染分发目录

拥有者组件 SHALL NOT 引入任何 NuGet 包依赖。

理由：它的产物与 `.rhp` / `.gha` 同处分发根目录。任何第三方程序集都会落在插件旁边，
而插件对若干程序集的版本有硬性要求（进 Rhino 进程的包必须等于宿主自带版本）。
零包依赖使「同名不同版本程序集互相覆盖」这一类故障在结构上不可能发生。

- 该约束 SHALL 由守卫测试断言，SHALL NOT 依赖约定维持。

#### Scenario: 守卫挡住包依赖
- **GIVEN** 拥有者工程新增了一个 `PackageReference`
- **WHEN** 运行守卫测试
- **THEN** 失败并指出该依赖

### Requirement: SHALL 提供一个序列动词，一次调用跑多步并返回一份聚合结果

Router SHALL 提供一个动词，接受一个**步骤列表**并返回**一份**聚合结果。
步骤 SHALL 可混排 typed operation 与代码 lane；每一步的种类 SHALL 逐步声明。

该动词归属执行层而非编排方（harness），判据 SHALL NOT 是「省往返」，而是
harness 侧循环**结构上做不到**的事：调用方断线后序列仍在服务端跑完、
一次准入窗口覆盖全部步骤而不被并发插队。

整个序列 SHALL 共用一把目标锁：首步确立目标，其后任何一步落到不同目标 SHALL 使整条序列失败。
锁定之后 SHALL NOT 再使用调用方给出的目标选择条件。

每一步 SHALL 经 router 自己的执行路径运行，SHALL NOT 由该动词自建执行服务 ——
自建意味着它有自己的编译器、缓存与产物归属，于是产物不归 router 的回收器管、
目标锁也不受并发上限约束。

执行每一步的那条路径 SHALL 按该步声明的种类分派：typed operation 步 SHALL NOT 被当作代码解析，
代码步 SHALL 按其目标选择编译模式。

#### Scenario: 读—算—改—再读

- **GIVEN** 一个四步序列：只读算子、一段 C#、一条 mutating 算子、再一次只读算子
- **WHEN** 以一次调用提交
- **THEN** SHALL 返回一份聚合结果，含逐步报告与被锁定的目标；C# 那一步 SHALL 按其目标的语言编译

#### Scenario: 中途目标漂移

- **GIVEN** 一个多步序列，其某一步落到与首步不同的文档上
- **WHEN** 序列执行到该步
- **THEN** 整条序列 SHALL 以目标已变更失败

### Requirement: 序列的失败行为 SHALL 由请求显式声明

序列请求 SHALL 携带一个显式的失败策略，SHALL NOT 由实现的 `finally` 决定。

至少 SHALL 支持「失败即停」与「记下失败继续」两种；两者都 SHALL 报告**第一个**失败步的下标与稳定码。

**回滚已执行步骤**这一策略，SHALL NOT 在「每步各自一条 undo 记录」的前提下提供。
在那个前提下回滚前序步骤只能调用文档级撤销，而它撤的是最后一条记录、不保证属于本序列 ——
序列执行期间任何其它改动都会被它撤掉。若不提供，SHALL 在**执行第一步之前**拒绝并说明理由，
SHALL NOT 静默降级成「什么都不回滚」：调用方声明了回滚又收到成功、而实际什么都没发生，比失败更坏。

步骤的形状校验 SHALL 在执行第一步之前完成。一条写歪的步骤却已经改过文档，比整条请求被拒要坏得多。

#### Scenario: 失败即停

- **GIVEN** 一个三步序列，其第二步失败，策略为失败即停
- **WHEN** 执行
- **THEN** 第三步 SHALL NOT 被执行，结果 SHALL 指出失败发生在第二步

#### Scenario: 记下失败继续

- **GIVEN** 同上序列，策略为继续
- **WHEN** 执行
- **THEN** 三步 SHALL 全部被尝试，结果 SHALL 仍判整体失败并指向**第一个**失败步

#### Scenario: 请求声明了回滚

- **GIVEN** 一个序列请求，其失败策略为回滚
- **WHEN** 提交
- **THEN** SHALL 在执行任何一步之前被拒绝，且拒绝理由 SHALL 说明为什么

### Requirement: 每一个客户端 SHALL 认得服务端的每一个动词

仓内每一份参考客户端 SHALL 覆盖服务端声明的全部动词，且该一致性 SHALL 由**按动词表驱动**的
守卫钉住，SHALL NOT 用写死的动词清单。

理由是一处实测遗漏：新增动词时，其中一份客户端被守卫当场拦下，另一份**一片绿** ——
跨语言等价守卫当时只比对作用域算法、请求构造与分帧，从不问「动词表齐不齐」。
写死清单的守卫会以同样的方式放过下一个动词。

#### Scenario: 服务端新增一个动词

- **GIVEN** 服务端的已知动词表新增一项
- **WHEN** 任一参考客户端尚未认得它
- **THEN** 守卫 SHALL 失败并指名是哪一份客户端

### Requirement: 执行会话管道 SHALL 有当前用户 ACL

承载执行的每一条命名管道 SHALL 经目标运行期支持的共享安全工厂创建，
并携带**只授予当前用户**的安全描述符：解析不到当前 SID SHALL fail-closed，
DACL SHALL 恰好含一条显式 Allow ACE 授予该 SID 完全控制。

**Rhino 与 GH 的执行会话管道 SHALL 与 Router 第一跳同用一份实现**。
三处各写一份必然漂移——控制管道与执行管道就是这么分岔的：
前者已按此加固，后者仍是 `new NamedPipeServerStream(name, PipeDirection.InOut)` 默认构造。

该实现 SHALL 在 net8 使用 `NamedPipeServerStreamAcl.Create`，在 net48 使用该运行期支持的
`PipeSecurity` 构造重载；两分支的安全描述符 SHALL 相同。net8 SHALL NOT 调用仅在 net48 有效的重载。

本条 SHALL NOT 被理解为进程级认证：同一 Windows 用户下的任何进程仍可连接。
它挡住的是**别的用户**，不是同用户内的越权——后者的边界是宿主侧绑定校验。

#### Scenario: 每条执行管道恰好一条当前用户 ACE(PBT)
- **GIVEN** 随机管道名与实例数，经共享工厂创建
- **WHEN** 读取内核 DACL
- **THEN** 恰好一条显式 Allow ACE 指向当前 SID；出现额外或其他 SID 即证伪

#### Scenario: 他用户连接被拒
- **GIVEN** 一条已创建的 Rhino 或 GH 执行会话管道
- **WHEN** 另一个 Windows 账户尝试连接
- **THEN** 连接被内核拒绝

#### Scenario: 无默认构造残留
- **GIVEN** 两个宿主插件的 PipeServer 源码
- **WHEN** 结构性守卫扫描
- **THEN** 不存在 `new NamedPipeServerStream(` 的直接构造；出现即证伪

#### Scenario: 两代宿主共用安全策略
- **GIVEN** Rhino 7 的 net48 与 Rhino 8 的 net8 两份插件产物
- **WHEN** 分别创建执行会话管道
- **THEN** 均使用共享安全工厂，内核 DACL 均只有当前用户；仅安全工厂内部允许运行期专属构造

### Requirement: Router 就绪和归属由可核对的启动事实证明

Router SHALL 仅在操作系统管道实例建立并开始接受连接后发出 `aimo.router.start/v1` ready 记录。记录 SHALL 包含候选进程 PID、owner PID、规范管道名及 ready/existing/failed 状态。Launcher SHALL 核对记录与自己实际创建的子进程一致；普通管道名行、诊断文字、退出码 0 或仅存活若干毫秒 SHALL NOT 被当作自有就绪证据。失败与启动截止事实 SHALL NOT 被迟到 ready 覆盖。

启动前发现已有管道时 SHALL 不创建新的 Router 子进程，显示外部管理。竞争失败候选的 existing 记录 SHALL NOT 被解释为该候选拥有实际服务。外部管理状态 SHALL NOT 冒充本窗口持续观测到的健康状态，监督者 SHALL 不终止外部 Router 或宿主。

#### Scenario: 打印早于监听不产生就绪
- **GIVEN** 子进程只打印普通管道名或诊断，尚未真正接受连接
- **WHEN** Launcher 判定状态
- **THEN** 不报告自有就绪，等待匹配的结构化事实

#### Scenario: 管道未出现即失败
- **GIVEN** 实际管道绑定/接受连接持续失败，没有有效 ready 记录
- **WHEN** 启动截止时间到达
- **THEN** 显示启动失败，迟到记录不能改写该次失败

#### Scenario: 已有管道时不起子进程
- **GIVEN** 监督者启动前发现已有管道
- **WHEN** 打开 Launcher
- **THEN** 显示外部管理，没有新的 Router 子进程被创建

#### Scenario: 并发竞争落败被正确归类
- **GIVEN** 新创建候选返回匹配的 existing 记录并退出
- **WHEN** 完成输出和退出事件归约
- **THEN** 显示外部管理，不把候选 PID 当作服务 PID

#### Scenario: 非自有实例不被终止
- **GIVEN** 实例由外部入口管理
- **WHEN** 关闭或退出本窗口
- **THEN** 不向外部实例发停机或进程终止请求

#### Scenario: 管道不存在即否定健康
- **GIVEN** 监督者观测到监听丢失、结构化监听失败或子进程退出
- **WHEN** 更新状态
- **THEN** 不再报告自有就绪，不因历史 ready 记录而维持健康

#### Scenario: 诊断文本变化不改变判定
- **GIVEN** 普通诊断文本变化，但结构化事实与进程事件相同
- **WHEN** 判定启动状态
- **THEN** 状态结果不变
