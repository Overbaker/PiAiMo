# host-discovery Specification

## Purpose
规定宿主进程（Rhino / Grasshopper）如何被**发现与指名**：进程级随机 `HostInstanceId`、逐 lane 的就绪状态、实例 handle 与目标生成（generation）的外露。它回答「现在有哪些宿主、各自处于什么状态」，具体目标怎么解析归 `target-session` / `target-handle`。

## Requirements

### Requirement: 每个宿主进程 SHALL 有一个随机的实例身份

每个装载 AiMo 的宿主进程 SHALL 在进程启动时铸造恰好一个 128-bit 随机 `HostInstanceId`。同一进程内的 Rhino 插件与 Grasshopper 插件 SHALL 共享该身份。

`HostInstanceId` SHALL NOT 由 PID、窗口标题、文档名或任何可复用/可猜测的值派生。操作系统会复用 PID：Rhino 退出后另一个进程可能拿到同一个 PID，若身份由 PID 派生，旧 handle 会指向一个完全无关的进程且校验通过。

- PID 与进程启动时间 SHALL 作为发现输出的字段呈现，供人工排查。
- PID SHALL NOT 参与 handle 的构成，也 SHALL NOT 参与任何身份校验。

#### Scenario: 两次进程存在身份不同
- **GIVEN** 同一台机器上先后启动两个 Rhino 进程
- **WHEN** 比较它们的 `HostInstanceId`
- **THEN** 两者不同

#### Scenario: PID 复用不导致身份互认
- **GIVEN** 一个宿主退出后另一进程取得相同 PID
- **WHEN** 用旧 handle 发起请求
- **THEN** 以 `HostInstanceGone` 拒绝，不连接到新进程

#### Scenario: 同进程内两个插件共享身份
- **GIVEN** 一个 Rhino 进程同时装载了 Rhino 插件与 GH 插件
- **WHEN** 比较两者上报的 `HostInstanceId`
- **THEN** 相同，但各自的端点名与 handle 的 `kind` 段不同

### Requirement: 控制端点 SHALL 按实例命名

控制管道名 SHALL 包含实例身份：`AimoPipe_Control_{userScope}_{hostInstanceId:8hex}` 与 `AimoPipe_GH_Control_{userScope}_{hostInstanceId:8hex}`。

无实例后缀的旧名 SHALL 被删除，SHALL NOT 继续监听。

**为什么必须删掉旧名而不是并存**：同一端点名下多个进程同时监听时，Windows 把连接交给任意空闲实例，
且**不产生任何错误**。真机实测（2026-07-28，两个 Rhino）：完全相同的请求连发 8 次，
落点为 `7116,7116,7116,22616,22616,22616,22616,7116`，两者是不同的文档，全程静默。
保留旧名等于保留一条随机落点的旁路 —— 这正是本 change 要消除的行为。

#### Scenario: 两个宿主不再共享端点名
- **GIVEN** 同一用户下同时运行两个 Rhino 进程
- **WHEN** 检查各自监听的控制管道名
- **THEN** 两者不同，且都带各自的实例后缀

#### Scenario: 旧端点名不再存在
- **GIVEN** 新版插件已装载
- **WHEN** 探测 `AimoPipe_Control_{userScope}`（无后缀）
- **THEN** 不存在

### Requirement: Router SHALL 提供实例发现

第一跳 SHALL 新增 `ListInstances` 动词，返回 `HostInstanceDescriptor[]`。

Router SHALL 通过枚举 `\\.\pipe\` 下匹配实例端点前缀的条目来发现宿主，并 SHALL 对每个命中调用既有的 `Status` 动词以取得身份与元数据。Router SHALL NOT 维护注册表、租约或续期状态。

- 结果 SHALL 按 `(Kind, HostInstanceShort)` 确定性排序。
  **按短身份而不是完整 id 排序是有意的**：探测超时的条目拿不到完整身份（见下条），
  按完整 id 排会把它们全挤在一起；短身份来自端点名，任何条目都有。
- 单个实例探测超时 SHALL NOT 导致整体失败；该条目 SHALL 以 `State = Unresponsive` 列出，
  并 SHALL 只携带端点名里那个 8 位短身份。
  ⚠ **这样的条目 SHALL NOT 被当作可执行目标**：它的 `HostInstanceId` 为空，
  而执行请求要求一个具体的完整实例身份 —— 短身份换不回 128 位身份，那是信息论的界。
  它的用途是让调用方**看见**这个实例存在且没响应，而不是对它发请求。
- 描述符 SHALL 包含 `HostInstanceId`、`HostInstanceShort`、`Kind`、`State`、
  `ProcessId`、`ProcessStartUtc`、`ProductVersion` 与 `Documents[]`。
  **SHALL NOT 含 `Handle`** —— target handle 只在会话建成之后才存在，
  而发现是会话之前的动作，此刻没有任何会话可供指名。
- `Documents[]` SHALL 只含 `DocumentId` 与 `DisplayName`，SHALL NOT 含文件路径。发现是低门槛调用，路径可能含用户名或项目名。

#### Scenario: 列出全部在线实例
- **GIVEN** 两个 Rhino 进程与其中一个的 GH 均在线
- **WHEN** 调用 `ListInstances`
- **THEN** 返回三个描述符，排序确定

#### Scenario: 重复调用结果一致
- **GIVEN** 实例集合未发生变化
- **WHEN** 连续两次调用 `ListInstances`
- **THEN** 两次结果逐字段相同且顺序相同

#### Scenario: 卡住的实例不拖垮发现
- **GIVEN** 一个实例的控制端点接受连接但不应答
- **WHEN** 调用 `ListInstances`
- **THEN** 在探测超时内返回，该条目标记 `Unresponsive` 且只带 8 位短身份
  （`HostInstanceId` 为空，因而不可作为执行目标），其余条目正常

#### Scenario: 无宿主时返回空集
- **GIVEN** 没有任何宿主在线
- **WHEN** 调用 `ListInstances`
- **THEN** 返回空数组，不报错

### Requirement: 执行请求 SHALL 携带实例 handle 且 SHALL NOT 回落

v3 的 `Execute` 与 `Compose` 请求 SHALL 携带 host handle。Router SHALL 解析该 handle 并连接到恰好对应的端点。

Router SHALL NOT 在任何情况下回落到另一个实例、回落到"唯一在线的那个"，或回落到无后缀的旧端点。

- 请求根本没指定实例（`HostInstanceId` 为空）：SHALL 返回 `HostInstanceNotFound`。
- 指定的实例连不上：SHALL 返回 `HostInstanceGone`。

  **不区分"从未存在"与"曾经在、现在走了"。** 区分它需要 router 记住自己发现过什么，
  而它刻意不保留任何跨请求状态；且两者对调用方的处置相同——都得重新发现一次。
  （2026-07-30 真机验证时发现实现原本给的是通用的 `ControlPipeUnavailable`，
  那个码读起来像"插件没装 / 宿主没起"，会把调用方引去查环境而不是重新发现。已改。）
- 一次 run 的取消与失败后探活 SHALL 使用与执行同一个已解析实例。

#### Scenario: 打到指定实例而非活跃实例
- **GIVEN** 两个 Rhino 在线，请求指名第二个
- **WHEN** 执行该请求
- **THEN** 在第二个进程内执行

#### Scenario: 目标下线后不改投他处
- **GIVEN** 发现返回两个实例，随后被指名的那个退出
- **WHEN** 用它的 handle 执行
- **THEN** 返回 `HostInstanceGone`，另一个实例不受影响也未被使用

#### Scenario: 取消发到同一进程
- **GIVEN** 一次 run 正在实例 A 上执行，实例 B 同时在线
- **WHEN** 取消该 run
- **THEN** 取消发往实例 A

#### Scenario: 仅剩一个实例时也不隐式选择
- **GIVEN** 只有一个实例在线，请求携带的 handle 指向另一个已不在的实例
- **WHEN** 执行该请求
- **THEN** 返回 `HostInstanceGone`，SHALL NOT 使用那个唯一在线的实例

### Requirement: 实例发现 SHALL 逐 lane 报告状态，SHALL NOT 只报并集

宿主实例的发现结果 SHALL 为每一条**预期存在**的 lane 给出独立条目，含 lane 名、状态、
目录指纹与算子条数；SHALL NOT 只给一个合并后的算子总数。

一个合并的数字回答不了调用方真正要问的问题：76 变 44 时，它分不清「Grasshopper 没起来」
与「插件坏了」——而这两件事的下一步完全不同（前者可以自助解决，后者只能报错给人）。

未上报的 lane SHALL 以一个**与「未知」不同**的状态出现。缺席不等于不存在：
预期之内的 lane 缺席是「它没起来」，这是一个可行动的事实，SHALL NOT 表示成从结果里消失。

发现 SHALL NOT 需要建立会话，也 SHALL NOT 需要目标文档 —— 它经控制面自述回答。
把发现做成一条普通算子是行不通的：分派层在 scope 检查之后**无条件**解析目标，
于是一条「宿主级」的发现算子仍然会因为没有目标文档而被拒。

#### Scenario: Grasshopper 未加载的冷启动实例

- **GIVEN** 一个刚启动、未加载 Grasshopper 的 Rhino 实例
- **WHEN** 列出实例
- **THEN** 结果 SHALL 同时含 Rhino lane（就绪，带条数）与 Grasshopper lane（未上报，条数为 0）

#### Scenario: Grasshopper 随后被唤起

- **GIVEN** 上一场景之后 Grasshopper 已加载
- **WHEN** 再次列出实例
- **THEN** Grasshopper lane SHALL 变为就绪并给出自己的条数与指纹

### Requirement: 实例发现 SHALL 报告每份文档的当前目标世代

宿主实例的发现结果中，每一份已打开的文档条目 SHALL 携带该文档**当前的目标世代**，
其取值 SHALL 与同一时刻执行报告所回报的世代同源，使调用方能在**第一次** mutating 调用前
构造出正确的 `expectedGeneration`。

未上报世代的宿主 SHALL 以一个**与「世代 1」不同**的缺省出现：世代自 1 起计，
因此「没有这个字段」SHALL NOT 被读成「世代为 1」。调用方 SHALL 把缺省读作「本宿主不会说这件事」，
并回落到既有的「先被拒、再带世代重试」路径。

发现所报的世代 SHALL NOT 被视为锁或租约。它只是一次观察：
发现之后、调用之前若有其他执行推进了该目标，既有的 `TargetGenerationMismatch`
拒绝与修复规则 SHALL 原样适用。

> 本条只约束**发现路径**外露世代。世代本身的推进规则由 `operation-catalog`
> 「原地变更 SHALL 推进目标世代」定义，二者若分歧以该条为准。

#### Scenario: 发现后首次 mutating 不再被拒

- **GIVEN** 一个已就绪的宿主实例与其中一份文档
- **WHEN** 调用方列出实例，取该文档所报世代，并据此发起一次 mutating 操作
- **THEN** 在此期间无其他执行推进该目标时，该操作 SHALL 被受理，SHALL NOT 回 `TargetGenerationMismatch`

#### Scenario: 发现所报世代与执行报告同源

- **GIVEN** 一份文档刚被一次成功的 mutating 操作推进到世代 N
- **WHEN** 再次列出实例
- **THEN** 该文档条目所报世代 SHALL 为 N

#### Scenario: 旧宿主不上报世代

- **GIVEN** 一个不会上报世代的宿主实例
- **WHEN** 列出实例
- **THEN** 该文档条目的世代 SHALL 以缺省出现且 SHALL NOT 等于 1
- **AND** 调用方 SHALL NOT 据此构造 `expectedGeneration`

#### Scenario: 发现之后目标被他人推进

- **GIVEN** 调用方已取得世代 N
- **WHEN** 另一次执行先把该目标推进到 N+1，调用方随后以 N 发起 mutating 操作
- **THEN** 该操作 SHALL 按既有规则得到 `TargetGenerationMismatch` 并在结构化字段里拿到当前世代

### Requirement: GH 电池刷新 SHALL 保留当前父文档发现身份

对于已登记的 GH 电池引用，系统 SHALL 通过同设备、同宿主、同 GH 文档的当前权威发现地址验证父文档，保留该地址报告的目标世代；GH 执行关联的 Rhino 文档也 SHALL 使用自身当前发现地址及独立世代进行校验；随后 SHALL 再次发现并精确验证该电池，才可选中或执行。系统 SHALL NOT 通过忽略世代、信任调用方自报身份或回落到其他文档来完成刷新。

#### Scenario: 父文档带目标世代
- **WHEN** 已发现 GH 文档带有目标世代，用户选择该文档中已发现的电池
- **THEN** 系统完成父文档校验及电池重新发现，不因内部遗漏世代拒绝有效电池

#### Scenario: 跨文档刷新已有电池引用
- **WHEN** 系统查看了另一个 GH 文档后，再选择原文档中仍存在的电池引用
- **THEN** 系统通过原文档当前发现地址刷新该电池，并保持精确文档与组件身份

#### Scenario: 父文档或电池已消失
- **WHEN** 当前发现中父文档不存在、不可用，或刷新后电池已不在原文档
- **THEN** 系统拒绝该引用，且不派发脚本执行

#### Scenario: 直接使用过期文档世代
- **WHEN** 调用方直接选择带旧世代的文档地址
- **THEN** 系统仍拒绝该地址，不因电池刷新修复而放宽通用目标校验

#### Scenario: GH 和关联 Rhino 文档的世代不同
- **WHEN** GH 文档处于世代 1，关联的同宿主 Rhino 文档处于世代 11
- **THEN** 系统分别使用两份文档的当前发现地址，允许有效关联；不会把 GH 世代复制到 Rhino 地址，也不会遗漏 Rhino 世代

#### Scenario: 关联 Rhino 文档不再存在
- **WHEN** 请求关联的 Rhino 文档不在当前同设备、同宿主的 Ready 发现结果中
- **THEN** 系统拒绝请求，不回落到其他 Rhino 文档

### Requirement: Grasshopper lane 的自述 SHALL 按文档外露解算态

Grasshopper lane 在控制面自述中为每份打开的文档给出的条目，SHALL 携带该文档的解算态，
取值为 `Idle` / `Solving` / `NeverSolved`（与宿主改动文档前使用的空闲判据同一分类）。
该字段 SHALL 经控制面自述给出，SHALL NOT 做成一条算子，也 SHALL NOT 改变算子目录指纹。

理由：`Ready` 只说明端点在、状态探测有应答，说明不了「派 mutating 活会不会超时」。真机实测过同一
GH 实例上只读算子秒回而 mutating 算子超时，同时另一处报「文档仍在解算」—— 调用方在派活之前
没有任何办法知道这件事，只能靠吃一次超时。

#### Scenario: 从未解算的新文档
- **GIVEN** 刚唤起 Grasshopper、默认文档尚未解算过
- **WHEN** 列出实例
- **THEN** 该文档条目的解算态为 `NeverSolved`

#### Scenario: 解算中的文档
- **GIVEN** 一份正在解算的文档
- **WHEN** 列出实例
- **THEN** 该文档条目的解算态为 `Solving`，且列出实例本身不等待解算结束
