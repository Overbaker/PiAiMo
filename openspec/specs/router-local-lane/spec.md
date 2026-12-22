# router-local-lane Specification

## Purpose
规定 Router **进程内**的离线归档 lane：读 `.gh`/`.ghx` 不需要任何宿主在跑，但仍必须走 router 既有的受理、`RunId` 去重、截止时间、取消与终态保留，并经同一个 `OperationHost` 咽喉点产出报告。它是一条 lane，不是一条旁路。

## Requirements
### Requirement: Router SHALL 在进程内执行离线归档操作，SHALL NOT 为其建立任何宿主会话

`gh_read_gh_file@1.0.0` 与 `gh_scan_gh_folder@1.0.0`（`AiMo.GhArchive/GhArchiveOperations.cs:50-58`，
`Host` scope、`ReadOnly`）SHALL 由 Router 进程自己执行。

- Router SHALL 持有**恰好一份** `OperationCatalog<GhArchiveOperationContext>`，
  由 `new GhArchiveOperations().RegisterInto(catalog)` 注册**恰好一次**。
- 这条 lane SHALL NOT 调用 `IHostTransport` 的任何成员：不建控制会话、不连执行管道、
  不选 `HostEndpoint`。
- 分派 SHALL 发生在 `RequestedHandle` / `EndpointFor` 之前
  （`AiMo.Router.Core/RouterExecutionService.cs:642-643,628-640`）。
- 这条 lane SHALL 仍然经过 router 既有的受理、`RunId` 去重、截止时间、取消、
  `GetRun` 与终态保留（`AiMo.Router.Core/RouterExecutionService.cs:94-163`）——
  它是一条 lane，不是一条旁路。
- 执行 SHALL 经 `OperationHost<GhArchiveOperationContext>` 咽喉点
  （`AiMo.Operations/OperationHost.cs:68-77`），
  SHALL NOT 直接调用 handler —— 否则错误码与报告形状会与另外两条 lane 分叉。

#### Scenario: 零宿主时离线读取成立
- **GIVEN** 本机没有任何 Rhino 或 Grasshopper 进程在运行
- **WHEN** 调用方对一个存在的 `.gh` 文件发 `gh_read_gh_file@1.0.0`
- **THEN** 返回 `Succeeded` 与完整清单，且全程未发生任何宿主管道连接

#### Scenario: 宿主繁忙不影响离线读取
- **GIVEN** 一个 Rhino 实例在运行，且其执行队列被一项长任务占住
- **WHEN** 调用方发 `gh_scan_gh_folder@1.0.0`
- **THEN** 返回耗时与无宿主时同量级，不受那项长任务影响

#### Scenario: 目录只有一份
- **GIVEN** router 正在运行
- **WHEN** 分别取「用于分派的目录」与「用于发现的目录」
- **THEN** 两者是同一个实例，不存在第二份可漂移的清单

### Requirement: 本地受理的判据 SHALL 是「名字在本地目录」或「完全无寻址的 Host 请求」，且两者都 SHALL 排除 `targetRef`

> **实现期修正**：本条原写作「由『无 `hostInstanceId` + `scope=Host`』判定，`targetRef` SHALL 被拒」。
> 那个写法有两处不成立，都是在落地时才暴露的 ——
> ① 硬要求 `hostInstanceId` 缺省，会让**总是携带它的既有参考客户端**永远够不到这条 lane；
> ② 「`hostInstanceId` 为空 + `targetRef` 有值」恰恰是既有客户端 **resume 的规范形态**
>（实例身份藏在句柄 `h=` 段里，`skills/aimo/scripts/aimo_router_client.py:232-239`），
> 受理它等于劫持每一次 `Host` 层级 resume。下面是修正后的判据。

判据 SHALL 是两者取或，且两者都 SHALL 要求 `targetRef` 为空：

- **① 名字在本地目录里** —— SHALL NOT 看 `hostInstanceId`，SHALL NOT 看 `scope`。
  不看宿主 id 是为了兼容总是携带它的既有客户端；不看 scope 是为了让 scope 写错的请求
  拿到确切的 `OperationTargetMismatch`，而不是被送去宿主换回一句
  `OperationNotFound` —— 那句话是假的，操作确实存在，错的是层级。
- **② `scope=Host` 且无 `hostInstanceId`、无 `targetRef`** —— 此时 `operationName`
  不在本地目录中 SHALL 立即返回 `OperationNotFound`（Boss 定案：这一段地址空间归 Router）。
  SHALL NOT 返回 `HostInstanceNotFound` —— 那句话会把「名字拼错」误导成「没有宿主」。
- **携带 `targetRef` 的请求 SHALL NOT 由本地受理**，一律照常走宿主：句柄指向一个真实存在的
  宿主会话，而本地 lane 从不建会话。
- **未知名字携带 `hostInstanceId` 时 SHALL 走宿主** —— 日后插件新增 `Host` 层级算子
  不会被 router 截胡。

#### Scenario: 缺省宿主 id 是规范形态
- **GIVEN** 一个不带 `hostInstanceId`、不带 `targetRef` 的 `scope=Host` 操作请求
- **WHEN** 名字在本地目录中
- **THEN** 正常执行，不报任何寻址错误

#### Scenario: 多余的宿主 id 被忽略而非报错
- **GIVEN** 同一请求额外带上一个**任意** `hostInstanceId`（含指向已死进程的）
- **WHEN** 名字在本地目录中
- **THEN** 结果与不带时逐字相同

#### Scenario: 携带句柄的请求不被本地劫持
- **GIVEN** 一个 `scope=Host`、无 `hostInstanceId`、带合法 `targetRef` 的请求
- **WHEN** router 分类它
- **THEN** 它不归本地 lane，照常按句柄路由到宿主

#### Scenario: 层级写错得到的是层级错误
- **GIVEN** 一个名字在本地目录、但 `scope` 写成 `RhinoDocument` 的请求
- **WHEN** router 受理它
- **THEN** 返回 `OperationTargetMismatch`，而不是 `OperationNotFound`

#### Scenario: 未知名字带着宿主地址仍归宿主
- **GIVEN** 一个 `scope=Host`、带 `hostInstanceId`、名字不在本地目录的请求
- **WHEN** router 分类它
- **THEN** 它走宿主路径，SHALL NOT 被 router 以 `OperationNotFound` 拦下

#### Scenario: 拼错的无目标名字得到确切错误
- **GIVEN** 一个 `scope=Host`、无 `hostInstanceId`、名为 `gh_read_ghfile` 的请求
- **WHEN** router 受理它
- **THEN** 返回 `OperationNotFound`，耗时以毫秒计，且未建任何会话

### Requirement: 本地 lane 的报告 SHALL 以「无会话」的既定形态表达，SHALL NOT 伪造目标

- 成功与失败报告 SHALL 携带 `TargetInfo = null` 与 `TargetHandle = ""`。
- SHALL NOT 铸造一个可解析但不可 resume 的句柄 —— 那正是既有 `TargetHandleExpired`
  一族误导的来源。
- `ConversationId`、`Payload`、`Summary`、状态与稳定错误码 SHALL 与其他 lane 同形。

#### Scenario: 报告不含可 resume 的假象
- **GIVEN** 一次成功的 `gh_read_gh_file`
- **WHEN** 检查其终态报告
- **THEN** `targetHandle` 为空串、`targetInfo` 为 null，且拿它去 resume 会被拒而不是静默换目标

### Requirement: 离线适配器 SHALL 显式实现全部原语，SHALL NOT 依赖沉默的默认值

`IOperationHostAdapter<GhArchiveOperationContext>`（`AiMo.Operations/OperationHost.cs:12-53`）
的实现 SHALL 逐个写明：

- `InvokeOnHostThread` SHALL 原地同步执行 —— 离线路径没有 UI 线程可进。
- `TryResolveTarget` SHALL 仅用 `RunId` 与取消令牌构造上下文，SHALL NOT 解析任何文档。
- `CaptureGrounding` SHALL 返回 null，`CurrentGeneration` SHALL 返回 0：**没有目标就没有世代**。
- 仅 mutating 路径调用的原语（`SnapshotObjectIds` / `BeginUndo` / `BeginInPlaceTracking` /
  `HasInPlaceChanges` / `AdvanceGeneration`）SHALL 抛 `NotSupportedException` 并在异常消息里
  写明原因，SHALL NOT 返回一个看似合理的空值。

**理由**：本组两条操作都是 `ReadOnly`，上述原语在
`AiMo.Operations/OperationHost.cs:112-222` 的只读分支上不可达。
日后若有人往这个组里加一条 mutating 操作，必须**当场炸**，而不是拿到 `Complete=false`
的假 undo 与恒 0 的世代 —— 后者正是乐观并发静默失效的形状。

#### Scenario: 新增 mutating 操作会立刻暴露
- **GIVEN** 有人在 `GhArchiveOperations` 里注册一条 `Mutating` 操作
- **WHEN** 调用它
- **THEN** 抛出写明原因的 `NotSupportedException`，而不是返回一份带假 undo 的成功报告

### Requirement: Router SHALL 自带离线路径的全部运行期条件

- `AiMo.Router` SHALL 引用 `AiMo.GhArchive`，且构建后 `AiMoOutput/lib/` 下
  SHALL 同时存在 `AiMo.GhArchive.dll` 与 `GH_IO.dll`。
- `AiMo.Router` 的 runtimeconfig SHALL 设置 `System.Drawing.EnableUnixSupport`。
  **这不是可选项**：该开关是 runtimeconfig 属性，类库的设置不传播给宿主
  （`AiMo.GhArchive/AiMo.GhArchive.csproj:31-38` 已写明「每个走离线路径的可执行宿主都要各自配」），
  漏配的表现是库测试全绿、Router 一跑就炸。
- `GH_IO` 的包版本 SHALL 与 `AiMo.Grasshopper.csproj` 逐字一致，纳入既有版本守卫。

#### Scenario: 出货物完整
- **GIVEN** 一次干净构建
- **WHEN** 检查 `AiMoOutput/lib/`
- **THEN** `AiMo.GhArchive.dll` 与 `GH_IO.dll` 都在，且 Router 的 runtimeconfig 含该开关

#### Scenario: 版本漂移在构建期被拦
- **GIVEN** 有人只改了 `AiMo.Grasshopper.csproj` 的 Grasshopper 版本
- **WHEN** 跑守卫测试
- **THEN** 测试红，指出三处（现在是四处）版本字符串不一致

### Requirement: 本地 lane 的边界 SHALL 被明文限定

- 只有「不取目标、不持租约、不碰 Rhino 与 GH、唯一外部状态是文件系统」的操作
  SHALL 进入这条 lane。
- 任何需要活体文档、UI 线程、undo 或世代的操作 SHALL NOT 进入。
- 新增本地操作 SHALL 附带一条说明它为何满足上述四条的记录。

**理由**：`RouterHost` 是「唯一知道所有具体实现的地方」（`AiMo.Router/RouterHost.cs:12-15`）。
不设边界，这条 lane 会成为绕开宿主语义的方便后门 —— 那正是把 Router 变成第二个目录的路径。

#### Scenario: 越界的操作进不来
- **GIVEN** 有人试图把一条需要活体 Rhino 文档的操作放进本地目录
- **WHEN** 跑守卫测试
- **THEN** 测试红，指出该操作不满足「无目标」判据

