# operation-catalog Specification

## Purpose

定义宿主与 Router 可执行 operation 的注册、发现、版本选择、目标约束和参数契约，使调用方只能使用当前目标真实暴露且可验证的能力。

## Requirements

### Requirement: 混合模型扩展位预留(本 change 只需满足"预留",不需实现工具)
v2 契约 SHALL 支持未来以泛化 `ExecuteV2(ExecutionKind)` + 插件侧 `OperationCatalog`(name+version 注册)承载细粒度 typed react 操作,**不为每个工具新增管道动词**、**不引入 MCP/HTTP/router**。本 change SHALL 保证:管道根动词集合保持少量(CreateSessionV2/ResumeSessionV2/ExecuteV2/CancelRunV2/GetStatusV2);`ExecutionKind` 含 `Operation` 预留值;operation 与 code 未来共用同一 target/lease/deadline/undo/grounding/result 契约。

#### Scenario: 新增操作不改变传输拓扑
- **GIVEN** 未来向 OperationCatalog 注册新操作
- **WHEN** 通过 ExecuteV2 调用
- **THEN** 不新增管道动词、不引入 MCP/HTTP;仅 OperationCatalog 增条目

### Requirement: 边界与逃生舱语义

操作 SHALL 只按「参数面是否封闭、效果是否可验证」划分归属，**SHALL NOT 按几何复杂度划分**。

- 参数面封闭（有限、可 schema 化）且效果可验证（可枚举 created/deleted id）的动作
  SHALL 走 typed operation —— **包括几何算子**。
- 走逃生舱的判据收窄为三条：①调用方需要**自定义算法/控制流**；②需要 Catalog 未注册的动态 API 面；
  ③参数面本身不封闭（需任意表达式/回调）。
- operation 失败 SHALL 修正请求而**非隐式降级到 code**；code lane SHALL 源码可见可审计并过同一 v2 契约。

**新增：「注册为 typed operation」与「是不是逃生舱」SHALL 被视为两个独立属性。**

一个算子的参数面若本身承载**任意代码或任意宿主命令**（当前为
`execute_rhinoscript_python_code` 与 `run_command`），它 SHALL 被规范认定为**逃生舱**，
**即使**它以 typed operation 的形态注册。传输形态 SHALL NOT 被用来推断选用顺序。

规范 SHALL NOT 在此处列举逃生舱清单 —— 判据是「参数面是否承载任意代码/命令」，
清单会随注册面漂移。上文括号内是**当日事实的举例**，不是契约。

#### Scenario: 几何算子归入 typed operation
- **GIVEN** 一个布尔并集请求，参数为两组对象 id 与 `delete_sources`
- **WHEN** 经 `ExecuteV2(Kind=Operation)` 调用
- **THEN** 由 Catalog 中的 typed operation 处理，不要求调用方写 C#

#### Scenario: 不封闭的参数面仍走逃生舱
- **GIVEN** 调用方需要按自定义评分函数迭代筛选对象
- **WHEN** 该算法无法表达为封闭参数
- **THEN** 走 code lane，且源码可见可审计

#### Scenario: 以 operation 形态注册不使它脱离逃生舱身份
- **GIVEN** 一个参数面为任意 Python 源码的算子，已注册进 Catalog
- **WHEN** 调用方按选用顺序决定走哪条车道
- **THEN** 它按逃生舱对待，排在具名算子与 code lane 之后

### Requirement: 能力清单必须由注册表反射生成

`OperationCatalog` SHALL 提供自描述端点,列出**当前实际受理**的每个 operation
(name + version + 是否只读)。该清单 SHALL 由注册表反射生成,**不得手写**——
手写清单必然与实际受理的命令漂移,而调用方据此决定能做什么。

**自描述公布的参数与结果形状 SHALL 与绑定期实际接受的形状一致。**
两者 SHALL 由同一个类型推导。任一形状(含 map、数组、枚举、可空)
在两处产生不同判断,SHALL 视为缺陷而非实现细节。

#### Scenario: 注册即可见
- **GIVEN** 向 Catalog 注册一个新 operation
- **WHEN** 调用方查询能力清单
- **THEN** 该 operation 自动出现,无需改动清单代码

#### Scenario: 未注册即不可见
- **GIVEN** 一个 operation 名未注册
- **WHEN** 调用方以该名调用
- **THEN** 以稳定码失败,且能力清单中查不到它

#### Scenario: 公布形状与受理形状一致(PBT)
- **GIVEN** 任意已注册 operation 与任意随机 payload
- **WHEN** 用公布 schema 校验,并用绑定器绑定
- **THEN** 两者接受/拒绝一致

### Requirement: mutating operation 必须报告副作用集

每个 mutating operation 的报告 SHALL 填充 `EffectSet`:created / deleted 对象 id 与精确计数。
计数 SHALL 恒为精确值;id 列表可在超过上限时省略并置截断标记,但**计数不得因此失真**。

**`EffectSet` 为空 SHALL NOT 被解读为「文档未变更」**。
`EffectSet` 只描述对象 id 集合的增删,不覆盖原地变更(属性、UserString、图层属性)。
判断文档是否变更 SHALL 以世代是否推进为准,SHALL NOT 以 `EffectSet` 是否为空为准。

#### Scenario: 创建后可核对
- **GIVEN** 一个创建 3 个对象的 operation
- **WHEN** 返回终态报告
- **THEN** `EffectSet.CreatedIds` 含 3 个 id 且计数为 3

#### Scenario: 大批量只截断 id 不截断计数
- **GIVEN** 一个创建远超 id 上限个对象的 operation
- **WHEN** 返回终态报告
- **THEN** 计数精确、id 列表省略且截断标记为真

#### Scenario: 原地变更的 EffectSet 为空但世代推进
- **GIVEN** 一次只改对象属性、不增删对象的 mutating operation
- **WHEN** 执行成功
- **THEN** `EffectSet` 为空**且**世代已推进;以 `EffectSet` 为空推断文档未变即证伪

### Requirement: 动词集与处理分支一一对应
控制管道的动词集合 SHALL 与服务端实际处理的分支**一一对应**。可被解析但无人处理的动词 SHALL NOT 存在 —— 它让调用方以为某能力可用,而守卫又会把空壳一起锁死。

#### Scenario: 空壳动词被证伪
- **GIVEN** 动词集中有一个动词在服务端无处理分支
- **WHEN** 运行动词集守卫
- **THEN** 守卫失败并指出该动词

### Requirement: ActiveDoc 禁令覆盖两个 lane
「禁止静默落 `RhinoDoc.ActiveDoc`」SHALL 同时约束 Rhino lane 与 **GH lane** 的脚本侧 helper(几何落盘、重绘、选择)。源码守卫的文件清单 SHALL 结构性覆盖两个 lane 的全部 `ScriptInstance` 目录,新增文件漏扫 SHALL 使守卫失败。

#### Scenario: GH 落盘走注入目标
- **GIVEN** 一个 GH skill run 在执行期间用户切换了 Rhino 活动文档
- **WHEN** 脚本调用 `Bake(...)`
- **THEN** 几何落在会话捕获的目标文档上,而非当时活动的文档

#### Scenario: 新增脚本 helper 不得漏扫
- **GIVEN** 在任一 lane 的 `ScriptInstance` 目录新增一个含 `RhinoDoc.ActiveDoc` 的文件
- **WHEN** 运行 ActiveDoc 守卫
- **THEN** 守卫失败

### Requirement: 文档生命周期操作 SHALL 作为自有能力注册

宿主 SHALL 注册八条文档生命周期操作，并 SHALL 与上游 rhinomcp 对等面**分开计数**：

- Rhino：`new_document`、`open_document`、`save_document`、`save_document_as`
- Grasshopper：`gh_open_document`、`gh_save_document`、`gh_save_document_as`、`gh_close_document`
  （GH 的"新建"由既有的 `gh_create_document` 覆盖，SHALL NOT 重复注册）

对等面计数 SHALL NOT 因自有能力而变化：上游对等 63 条、自有 8 条、注册总数 71 条，
三个数 SHALL 各自由守卫断言。分开数才能一眼看出扩张发生在哪一侧。

> ⚠ **这三个数说的是"注册源里声明了多少"，不是 `describe_capabilities` 任意时刻会回多少。**
> 两条 lane 的目录都在各自 `Host` getter 里**懒登记**，而生产环境唯一触点是执行一个该 lane 的操作。
> 真机实测（2026-08-05，同一进程）：GH 未加载 **40**；**GH 已加载但未执行过任何 GH 操作仍是 40**；
> 执行一次 GH 操作之后 **71**。
> 因此**任何断言都 SHALL NOT 以"调用 `describe_capabilities` 就该看到 71"为前提** ——
> 那个数字取决于进程此前跑过什么。守卫要断言的是**注册源**，不是某一次调用的返回。
> 「能力发现不应依赖先执行一个该 lane 的操作」是一个**已立项的缺陷**，不在本 delta 的范围内。

#### Scenario: 对等面与自有能力分开计数
- **GIVEN** 全部操作注册
- **WHEN** 按"是否属于自有集合"分组计数
- **THEN** 非自有恰为 63、总数恰为 71；任一侧变化 SHALL 使守卫变红

### Requirement: 换掉目标的操作 SHALL 回报新文档标识

`new_document` 与 `open_document` 会**替换会话的目标文档**，其结果 SHALL 回报新文档的标识。

调用方据此更新自己持有的目标；不回报则本会话的下一次执行会以一个已经失效的目标发出，
而 Rhino for Windows 是单文档的 —— 新建/打开是**替换**而非新增，旧 id 不再存在。

#### Scenario: 新建后目标标识改变
- **GIVEN** 一个已绑定文档 A 的会话
- **WHEN** 执行 `new_document`
- **THEN** 结果回报新文档的标识，且该标识不等于 A

### Requirement: 有未保存改动时 SHALL 前置拒绝

当前文档有未保存改动时，`new_document` 与 `open_document` SHALL **明确拒绝并返回稳定码**，
SHALL NOT 触发宿主的模态确认对话框。

受控执行环境里没有人能点那个对话框：它会把宿主 UI 线程堵死到超时，
调用方看到的是一次无从诊断的挂起，而不是一个可处置的错误。

#### Scenario: 脏文档上新建被拒
- **GIVEN** 当前文档有未保存改动
- **WHEN** 执行 `new_document`
- **THEN** 以稳定码拒绝；SHALL NOT 弹出任何对话框，SHALL NOT 挂起

### Requirement: 另存 SHALL 使文档与新路径关联

`save_document_as` 写出文件后 SHALL 使文档**重新关联到该路径**，
其后的 `save_document` SHALL 写入新路径。

`gh_save_document_as` 与 `gh_save_document` SHALL 在写出后**清除脏标记**，
文档显示名 SHALL NOT 仍带未保存标记。

#### Scenario: 另存后再保存写入新路径
- **GIVEN** 一个已 `save_document_as` 到路径 P 的文档
- **WHEN** 执行 `save_document`
- **THEN** 写入 P，而非另存之前的旧路径

#### Scenario: 保存后脏标记被清除
- **GIVEN** 一个有未保存改动的 GH 文档
- **WHEN** 执行 `gh_save_document`
- **THEN** 写出成功且文档不再被标记为脏

### Requirement: 打开已在场的文档 SHALL NOT 静默无操作

`gh_open_document` 打开一个其文档标识已存在于当前进程的 `.gh` 时 SHALL 明确处置（复用或以稳定码拒绝），SHALL NOT 静默返回成功而什么都没发生。

`.gh` 存档里带着它被保存时的文档标识；刚从当前画布存出去的文件再打开会命中同一个标识。
静默成功是最坏的结果 —— 调用方以为拿到了新文档，实际仍在原来那个上面操作。

#### Scenario: 重开刚存出的画布不静默
- **GIVEN** 一个刚由当前画布 `gh_save_document_as` 存出的 `.gh`
- **WHEN** 执行 `gh_open_document` 打开它
- **THEN** 明确复用或明确拒绝；SHALL NOT 返回"成功"却未改变任何状态

### Requirement: 路径参数 SHALL 被校验

接受路径的操作 SHALL 校验路径并对不合规者以稳定码拒绝，SHALL NOT 把未校验的路径交给文件读写 API。

- 相对路径 SHALL 被拒绝。
- 校验 SHALL 可作为纯函数被测试，SHALL NOT 只存在于需要宿主的代码路径里。

> ⚠ 本条只保证「不合规路径不会到达打开/保存 API」，**SHALL NOT 被读成"在触达宿主之前拒绝"**：
> handler 执行校验时，`OperationHost` 已经解析过目标、读过 generation、进入宿主线程并开启 undo scope
> （`AiMo.Operations/OperationHost.cs:106,160`）。两者是不同的边界。

> 当前实现以"已 root"为判据。任务 10.11 将其收紧为"完全限定"
> （`Path.IsPathRooted` 在 Windows 上对 `C:foo` 这类驱动器相对路径返回 true）。
> **10.11 落地时 SHALL 回来把本条改写为"完全限定"** —— 在那之前本条 SHALL NOT 如此声称。

#### Scenario: 相对路径被拒
- **GIVEN** 一个相对路径参数
- **WHEN** 执行任一接受路径的操作
- **THEN** 以稳定码拒绝，且拒绝发生在把路径交给文件读写 API 之前

### Requirement: 原地变更 SHALL 推进目标世代

`mutating` operation 的世代推进 SHALL NOT 仅由对象 id 集合的增删决定。
一次成功的 mutating operation 若**改变了目标文档的任何持久状态**——包括仅修改对象属性、
UserString、图层属性而不增删任何对象——SHALL 推进目标世代。

原地变更信号 SHALL 由**咽喉点采集**，SHALL NOT 依赖各 handler 自行上报。
理由：依赖 handler 自报，等于把「漏掉的那一个」变成必然，
而漏掉的后果是两个 run 拿同一个 `expectedGeneration` 静默互相覆盖、双方都收到成功。

`ReadOnly` operation SHALL NOT 推进世代。
一次未产生任何变更的 `mutating` operation（全部条目被跳过、或可选写入未触发）
SHALL NOT 推进世代——无谓地作废调用方手里的世代会把乐观并发变成悲观重试风暴。

#### Scenario: 仅改属性也推进世代
- **GIVEN** 一个对象，且当前目标世代为 N
- **WHEN** 执行只修改其 `Name` 或 UserString 的 mutating operation 并成功
- **THEN** 报告回报的世代 > N；世代仍为 N 即证伪

#### Scenario: 两个 run 不能拿同一世代互相覆盖
- **GIVEN** run A 与 run B 都持有世代 N，且都要写同一对象的 UserString
- **WHEN** A 先成功
- **THEN** B 得到 `TargetGenerationMismatch` 并在结构化字段里拿到当前世代；B 也成功即证伪

#### Scenario: 只读操作不推进世代(PBT)
- **GIVEN** 任意 `ReadOnly` 算子与任意参数
- **WHEN** 执行
- **THEN** 前后世代相等；被推进即证伪

#### Scenario: 空变更的 mutating 不推进世代
- **GIVEN** 一次 mutating operation，其全部条目在执行中被跳过，未产生任何 id 增删与原地写入
- **WHEN** 执行成功
- **THEN** 世代不变

#### Scenario: 失败但已写入的 run 仍推进世代
- **GIVEN** 一次 mutating operation 先发生了原地写入，随后抛错并触发回滚
- **WHEN** 返回失败报告
- **THEN** 世代**仍然**推进
- **AND** 理由：净状态可能已被回滚，那这次推进是多余的，代价只是调用方在一条失败报告之后多取一次世代；
  反向做法（信任回滚干净因而不推进）的代价是回滚不完整时的残留改动对下一个写入者完全不可见。
  两个方向不对称，且本规范**不保证回滚完整性**（`UndoInfo.Complete` 恒报 false），故取安全那侧。

### Requirement: 能力 schema SHALL 如实描述 map 形状

参数与结果 DTO 中的字典类型 SHALL 被描述为 `type: "object"` 且
`additionalProperties` 为**值类型的 schema**，SHALL NOT 被描述为数组。

这是 `additionalProperties` 恒 `false` 那条规则的**唯一例外**，且 SHALL 在生成器源码处写明例外理由——
map 的开放键正是它的语义，写成 `false` 或写成数组都会让公布的形状与实际受理的形状不一致。

字典的键类型 SHALL 为 `string`。非 `string` 键 SHALL 在 schema 生成期**抛出**，
SHALL NOT 静默退化为数组描述——JSON object 的键只能是字符串，
产出一份骗人的 schema 比当场失败危险得多。

#### Scenario: 字典描述为 object 而非 array
- **GIVEN** 一个含 `Dictionary<string,string>` 属性的 DTO
- **WHEN** 生成其 schema
- **THEN** 该属性为 `type:"object"` 且 `additionalProperties` 为 `{"type":"string"}`；
  产出 `type:"array"` 即证伪

#### Scenario: schema 与绑定对同一 payload 判断一致(PBT)
- **GIVEN** 随机生成的 map 形 payload
- **WHEN** 分别用 schema 校验与 `OperationBinding.Bind` 绑定
- **THEN** 两者接受/拒绝的判断一致；任一方向不一致即证伪

#### Scenario: 非字符串键当场失败
- **GIVEN** 一个含 `Dictionary<int,string>` 属性的 DTO
- **WHEN** 生成其 schema
- **THEN** 抛出；静默产出任何 schema 即证伪

### Requirement: 对象元数据 SHALL 可读可写可删

对象属性补丁 SHALL 支持写入与删除任意 UserString 键值；对象属性查询 SHALL 返回 UserString 的**键与值**。
SHALL NOT 为此新增与既有写入路径重复的 operation——
同一份补丁 SHALL 在创建、修改、更新三条既有路径上具有相同语义。

补丁语义 SHALL 保持「`null` 字段 = 不改动」这一既有不变量。
删除 SHALL 由**独立的键名列表**表达，SHALL NOT 复用 `null` 或空字符串——
空字符串是合法的 UserString 值，占用它会使调用方无法写入空值。

下列情形 SHALL 在**绑定期**（即碰宿主 API 之前）拒绝：
同一键同时出现在设置与删除列表；键为 `null`、空或纯空白；设置项的值为 `null` **或空字符串**；
同一批设置项中出现只差大小写的两个键。
删除一个不存在的键 SHALL 成功且无操作。

**键的相等判定 SHALL 与宿主一致（大小写不敏感）**，SHALL NOT 按序数比较——
宿主把只差大小写的两个键视为同一个，按序数判会放行一个在宿主处必然冲突的补丁，
而冲突的结果取决于字典遍历顺序，不可复现。

**空字符串 SHALL NOT 被当作合法值接受**：宿主不存储空值，接受它等于报告成功却什么也没写。
空白字符（如单个空格）SHALL 被接受——不可存储的只有空串本身。

#### Scenario: 写入后可读出同一值
- **GIVEN** 一个对象
- **WHEN** 通过属性补丁写入 `{"category":"exterior"}` 后查询其属性
- **THEN** 返回的 UserString 含 `category` → `exterior`；只回键不回值即证伪

#### Scenario: 补丁幂等(PBT)
- **GIVEN** 任意初始 UserString 集合与任意合法补丁
- **WHEN** 连续 apply 两次
- **THEN** 两次后的键值集合与一次后相同；删除不存在的键不抛

#### Scenario: 设置与删除同键当场拒绝
- **GIVEN** 一份补丁，`category` 同时出现在设置与删除列表
- **WHEN** 绑定参数
- **THEN** 返回 `InvalidOperationParameters`；进入 handler 即证伪

#### Scenario: 空值当场拒绝
- **GIVEN** 一份补丁设置 `{"note":""}`
- **WHEN** 绑定参数
- **THEN** 返回 `InvalidOperationParameters`，消息指向删除字段
- **AND** 理由：宿主不存储空值（真机实测写入后读回为 `null`、计数为 0），
  接受它就是报告成功却什么也没写

#### Scenario: 空白值可以写
- **GIVEN** 一份补丁设置 `{"note":" "}`
- **WHEN** 执行
- **THEN** `note` 存在且值为单个空格；被当作空值拒绝即证伪

#### Scenario: 只差大小写的键当场拒绝
- **GIVEN** 一份补丁在设置列表里放 `Foo`、在删除列表里放 `foo`
- **WHEN** 绑定参数
- **THEN** 返回 `InvalidOperationParameters`；放行即证伪（宿主视两者为同一个键）

#### Scenario: 创建路径同样支持初始化元数据
- **GIVEN** 一次带 UserString 设置项的创建操作
- **WHEN** 执行
- **THEN** 新对象带上这些键值；仅修改路径支持而创建路径不支持即证伪

### Requirement: 复合筛选 SHALL 与选择副作用分离

复合条件查询 SHALL 由**只读** operation 承担，SHALL NOT 附带改变文档选择状态的副作用。
选择 operation SHALL 继续只接受对象 id。
理由：绑定在一起时，查询结果就只能用于 UI 选择，无法喂给删除、修改、测量。

查询 SHALL 支持按 id、名称、对象类型、图层、颜色、材质、UserString 键值、
可见性、锁定状态、选中状态筛选，并 SHALL 支持谓词组之间的 `All` / `Any` 组合。
同一谓词组**内部** SHALL 恒为 OR。

颜色与材质 SHALL 按**解析后的实际值**筛选，SHALL NOT 按对象原始字段——
否则 `ByLayer`/`ByParent` 的对象对调用方不可预测。结果 SHALL 同时回报来源。
材质 SHALL 以解析后的 id 与名称标识，SHALL NOT 以材质表序号标识——
序号会随材质表增删整体位移。

空谓词集 SHALL 等价于全量枚举并分页，SHALL NOT 报错。
引用了不存在的图层名或材质名 SHALL 使整次请求失败，SHALL NOT 匹配空集——
拼错图层名而静默返回 0 条是最难被发现的一类错误。

#### Scenario: All 是 Any 的子集(PBT)
- **GIVEN** 任意一组非空谓词
- **WHEN** 分别以 `All` 与 `Any` 查询
- **THEN** `All` 的命中集是 `Any` 命中集的子集；存在对象只在 `All` 里即证伪

#### Scenario: 谓词顺序不影响结果(PBT)
- **GIVEN** 任意查询，重排各谓词数组元素与 map 插入顺序
- **WHEN** 执行
- **THEN** 结果 id 集与输出顺序均不变

#### Scenario: 按图层继承色筛选能命中
- **GIVEN** 一个颜色来源为 `ByLayer` 的对象，其所在图层为红色
- **WHEN** 按颜色红色查询
- **THEN** 该对象命中，且结果回报 `ColorSource = ByLayer`；漏掉它即证伪

#### Scenario: 拼错的图层名当场失败
- **GIVEN** 一个引用了不存在图层名的查询
- **WHEN** 执行
- **THEN** 整次请求失败；返回空结果集即证伪

#### Scenario: 查询不改变选择状态
- **GIVEN** 文档中已有一批选中对象
- **WHEN** 执行任意查询
- **THEN** 选中集合不变；被清空或被改写即证伪

### Requirement: 选择内省 SHALL 覆盖子对象与控制点

选择查询 SHALL 支持按需返回子对象选择（含组件类型与序号）与控制点选择（含序号与当前位置），
并 SHALL 支持按需包含灯光。三者 SHALL 默认关闭。

控制点 SHALL **按父对象分组**返回，SHALL NOT 逐个展平为独立条目——
网格与高阶曲面选中数千控制点是常态，展平会使单次返回体失控。

组件类型 SHALL 以字符串表达，SHALL NOT 封闭为枚举——
宿主的组件类型集合会随版本增长，封闭枚举会让新类型在绑定期被拒。

三个开关全部关闭时，结果 SHALL 与本 change 之前的形状**逐字段可投影**：
既有的对象列表、总数、截断标记字段 SHALL 保持原有含义与内容。

选择查询 SHALL 支持分页。

#### Scenario: 关闭开关时与旧形状一致(PBT)
- **GIVEN** 任意选择状态，三个开关全部关闭
- **WHEN** 查询
- **THEN** 从新增结构投影出的顶层对象 id 序列与既有对象列表逐项相等

#### Scenario: 选中面能被读出
- **GIVEN** 用户选中了一个 Brep 的两个面
- **WHEN** 开启子对象查询
- **THEN** 返回两条子对象条目，各带父对象 id、组件类型与序号；只回整个对象即证伪

#### Scenario: 大量控制点不展平
- **GIVEN** 用户选中了同一对象上的 5000 个控制点
- **WHEN** 开启控制点查询
- **THEN** 返回**一条**以父对象分组的条目，内含 5000 个序号；返回 5000 条独立条目即证伪

### Requirement: 批量详情的续页 SHALL 绑定世代

按 id 批量查询详情的 operation SHALL 在**首次请求时预校验整批 id**：
存在不存在的 id 或重复 id SHALL 整次拒绝，SHALL NOT 拖到后续页才失败。

续页令牌 SHALL 绑定请求 id 集合、下一偏移与**观察到的目标世代**。
世代变化时 SHALL 拒绝续页并要求重查，SHALL NOT 静默续读一份已漂移的文档。

顺着续页令牌取完全部页后，返回对象 SHALL 按请求顺序**恰好覆盖全集一次**。

#### Scenario: 续页恰好覆盖一次(PBT)
- **GIVEN** 任意 id 列表与任意页大小
- **WHEN** 顺着续页令牌取完所有页
- **THEN** 返回对象按请求顺序不重不漏；出现丢失、重复、乱序或不终止即证伪

#### Scenario: 文档漂移时拒绝续页
- **GIVEN** 一次已取过首页的批量查询
- **WHEN** 文档在续页之间发生变更，调用方持旧令牌续页
- **THEN** 请求被拒并要求重查；静默返回混合新旧的数据即证伪

#### Scenario: 坏 id 在首次请求就失败
- **GIVEN** 一个含不存在 id 的批量请求
- **WHEN** 执行
- **THEN** 首次请求即整次失败；返回首页成功而在第二页失败即证伪

### Requirement: 定向包围盒 SHALL 确定且可复现

定向包围盒查询 SHALL 支持世界轴、主成分、自定义坐标系三种模式，
并 SHALL 在结果中回报**实际采用**的模式。

主成分模式遇到主轴不唯一的退化输入（点、直线、平面对称体、近似球体）
SHALL 回落到确定性结果并如实回报实际模式，SHALL NOT 返回随机翻转的轴向——
同一份几何两次调用给出不同朝向，会让下游的排版与加工判断不可复现。

自定义模式缺少坐标系参数 SHALL 在绑定期拒绝。

坐标系持久化 SHALL 默认关闭。开启时 SHALL 使用保留键名前缀，SHALL NOT 占用用户自定义键名空间。
由于该 operation **可能**写入文档，它 SHALL 注册为 `mutating`——
一条可能写文档的算子注册成只读，会让写入路径绕过 undo 与乐观并发。

#### Scenario: 盒体包含全部采样点(PBT)
- **GIVEN** 任意对象集与任意模式
- **WHEN** 计算定向包围盒
- **THEN** 全部采样点落在返回盒体内（epsilon 内）；世界轴模式的结果等于既有的世界轴包围盒

#### Scenario: 同输入同输出(PBT)
- **GIVEN** 同一几何、同一模式
- **WHEN** 连续调用两次
- **THEN** 返回坐标系逐分量相等；轴向翻转即证伪

#### Scenario: 默认不写文档
- **GIVEN** 一次未开启持久化的查询
- **WHEN** 执行
- **THEN** 对象的 UserString 不变，世代不变；产生任何写入即证伪

### Requirement: viewport 标注 SHALL 非破坏式

截图标注 SHALL 通过显示层叠加实现，SHALL NOT 向文档写入任何对象或图层，
SHALL NOT 产生 undo 记录。理由：为了截一张图而在用户文档里留下临时图层，
是把工具的实现细节变成用户要收拾的残留。

标注 SHALL 只覆盖调用方明确传入的对象，SHALL NOT 默认标注全部对象——
复杂模型上全量标注不可读，且标签会在包围盒角点密集重叠。
标签 SHALL 同时含可定位的短 id 与名称，SHALL NOT 只显示名称（名称可重复）。

相机若为取景被临时改动，SHALL 在同一次调用内恢复。
互斥的取景选项同时给出 SHALL 在绑定期拒绝，SHALL NOT 隐式排优先级。
要求按选中对象取景但未给出对象 SHALL 在绑定期拒绝，SHALL NOT 静默无操作。

#### Scenario: 标注后文档无残留
- **GIVEN** 一次开启标注的截图
- **WHEN** 执行完成
- **THEN** 文档对象数、图层集合、undo 栈均与调用前一致；新增任何图层即证伪

#### Scenario: 互斥取景选项当场拒绝
- **GIVEN** 同时要求按选中取景与全景取景
- **WHEN** 绑定参数
- **THEN** 返回 `InvalidOperationParameters`

#### Scenario: 相机在异常路径也恢复
- **GIVEN** 一次改动了相机的标注截图，其渲染中途抛出
- **WHEN** 操作以失败返回
- **THEN** 相机已恢复到调用前状态

### Requirement: 车道选用顺序 SHALL 是三级，且 SHALL 只被陈述一次

面向调用方的技能文档 SHALL 陈述如下顺序，且**恰好在一处**陈述：

1. **为该动作而建的具名算子** —— 参数面封闭、绑定期校验、自带 undo 作用域与 `EffectSet`；
2. **code lane（编译执行的 C#）** —— 当没有算子覆盖该动作时；
3. **逃生舱算子（任意代码/任意命令）** —— **仅当人明确要求该形态时**。

- 人明确要求某形态时，该要求 SHALL 凌驾于本顺序：调用方 SHALL 直接走被指定的车道，
  **SHALL NOT** 因为存在现成算子而拒绝或改道。
- 其余技能文档 SHALL NOT 各自陈述这一顺序；它们 SHALL 指向那唯一的陈述处。
- 该顺序 SHALL 由守卫测试按**结构**校验（关键词的相对顺序、跨文件唯一性、
  「需显式请求」这一条件是否在场），**SHALL NOT** 由整句英文原文的相等比较校验 ——
  后者挡得住排版、挡不住语义漂移。

#### Scenario: 有现成算子时不写代码
- **GIVEN** 调用方要按图层选中一批对象，且注册表里有覆盖该动作的具名算子
- **WHEN** 它按车道顺序决策
- **THEN** 它调用该算子，不写 C#、不写 Python

#### Scenario: 无算子覆盖时走 code lane 而非逃生舱
- **GIVEN** 调用方需要一个注册表未覆盖的自定义迭代算法，且人未指定语言
- **WHEN** 它按车道顺序决策
- **THEN** 它走 code lane

#### Scenario: 人指定语言时直接照办
- **GIVEN** 人明确要求「用 Python 写」，且该动作恰有现成算子
- **WHEN** 调用方决策
- **THEN** 它走 Python 逃生舱，不因存在算子而改道

#### Scenario: 顺序只被陈述一次
- **GIVEN** 仓库内的全部技能文档
- **WHEN** 守卫测试扫描它们
- **THEN** 恰有一份文档陈述该顺序，其余文档指向它

### Requirement: 逃生舱算子 SHALL 要求显式 opt-in，且该校验 SHALL 发生在绑定期

参数面承载任意代码的算子 SHALL 要求请求携带一个**显式的、只接受肯定值**的 opt-in 参数。

- 缺席、否定值、类型不符 SHALL 一律被拒。**缺席 SHALL NOT 被当作否定值静默通过** ——
  它与显式否定同样是拒绝，但两者 SHALL 都产生可读的诊断，指名缺的是哪个字段。
- 该校验 SHALL 发生在**参数绑定期**，即在解析目标、入队、取 lease、校验世代之前。
  它 SHALL NOT 发生在 handler 内部：handler 抛出的任何异常都会被记成「执行失败」，
  于是「未获显式授权」在报告里变成「这个操作跑挂了」，调用方无从知道该改请求还是该重试。
- 拒绝 SHALL 复用既有的「参数不合法」稳定码，**SHALL NOT** 新增错误码，
  **SHALL NOT** 改动传输层契约或请求信封。
- opt-in SHALL 被规范明确为**流程摩擦与可审计记录**，**SHALL NOT** 被当作授权边界或安全边界：
  一个由调用方自己填写的标志只能证明它**声称**人要了该形态。
- 该算子的**版本 SHALL 随之变更**，且旧版本 SHALL NOT 与新版本并存
  （同名算子恒为单一版本，见既有守卫）。

#### Scenario: 缺 opt-in 的请求在碰宿主之前就被拒
- **GIVEN** 一个逃生舱算子请求，参数里没有 opt-in 字段
- **WHEN** 它到达绑定阶段
- **THEN** 请求以「参数不合法」被拒，诊断指名缺失字段；宿主文档未被解析、未被占用

#### Scenario: 显式否定与缺席等价被拒
- **GIVEN** 请求把 opt-in 字段显式填成否定值
- **WHEN** 它到达绑定阶段
- **THEN** 与缺席时同样被拒，且不因反序列化默认值而静默通过

#### Scenario: 旧版本调用方拿到的是版本不支持
- **GIVEN** 一个仍按旧版本号调用该算子的调用方
- **WHEN** 请求到达
- **THEN** 它以「版本不支持」被拒，诊断指名算子与被拒的版本，
  调用方可经能力自省发现新版本

### Requirement: 选择 SHALL 可由查询谓词直接表达

注册表 SHALL 提供一个算子，使调用方能用与对象查询**同一套谓词**一次性完成选择，
**无需把对象 id 搬回调用方再送回**。

- 该算子的谓词语义 SHALL 与查询算子**逐条等价**：同一组谓词在同一文档上
  SHALL 匹配到同一个对象集合。
- 该算子 SHALL NOT 分页。选择 SHALL 覆盖全部匹配项 ——
  一个「只选中了前 N 个」却报成功的结果是静默的部分正确，比失败更坏。
- 谓词求值 SHALL 在任何选择状态被改动**之前**完成。否则以选择状态为条件的谓词
  会先清掉自己的输入。
- 无法解析的符号（不存在的图层、材质等）SHALL 使整次请求失败，
  且 SHALL 在选择状态被改动之前失败 —— 既有选择 SHALL 保持原样。
- 匹配到但宿主拒绝选中的对象（隐藏、锁定等）SHALL 被单独报出：
  结果 SHALL 同时给出**匹配数**、**选中口径的计数**与**未能选中的对象标识**，
  SHALL NOT 只回一个数字让调用方无从区分「本来就少」与「有几个没选上」。
- 既有的查询算子与按 id 选择的算子 SHALL 保持原样，包括其版本与 schema。

#### Scenario: 按图层子树一次选中
- **GIVEN** 文档中若干图层下共有 N 个对象
- **WHEN** 调用方以这些图层为谓词调用该算子
- **THEN** N 个对象全部被选中，且调用方未收到过任何对象 id

#### Scenario: 不分页
- **GIVEN** 匹配项数量超过查询算子的默认页大小
- **WHEN** 调用该算子
- **THEN** 全部匹配项被选中，不发生截断

#### Scenario: 谓词失败不动既有选择
- **GIVEN** 文档中已有一组对象被选中，请求里含一个不存在的图层全路径
- **WHEN** 调用该算子
- **THEN** 请求失败，且原有选择集合逐个未变

#### Scenario: 选不中的对象被单独报出
- **GIVEN** 匹配集合里含锁定或隐藏对象
- **WHEN** 调用该算子
- **THEN** 结果同时报出匹配数与未能选中的对象标识，两者可被调用方区分

### Requirement: 能力登记 SHALL 发生在插件加载时，而不是首次执行时

每个宿主插件 SHALL 在**插件加载钩子**里把自己的算子目录登记进进程内汇总点
（`CapabilityRegistry`），SHALL NOT 把登记写在运行期宿主的惰性属性里。

理由是一处实测缺陷：登记写在惰性 `Host` 属性里时，它发生在「首次执行本插件的算子」，
于是汇总面报的是「**已被用过**的插件」，而它自己的文档写的是「已加载的插件」——
两者在代码里矛盾，且没有任何测试会红。

登记 SHALL 是幂等的：加载钩子会被重复调用（Rhino 重载插件、Grasshopper 重扫库），
重复登记 SHALL NOT 留下两份，也 SHALL NOT 让并集出现重复条目。

端点起不来时插件 SHALL **撤回**自己的登记。一批「列得出但调不动」的算子比「看不见」更坏：
调用方会照着它去调，然后在第二跳失败。

#### Scenario: 插件已加载但一条算子都没跑过

- **GIVEN** 一个宿主进程，其中某个插件已加载、但它的算子一次都没被执行过
- **WHEN** 向控制面询问能力
- **THEN** 该插件的算子 SHALL 已经在结果里

#### Scenario: 会话端点启动失败

- **GIVEN** 插件加载钩子中的会话端点启动抛出
- **WHEN** 加载钩子结束
- **THEN** 该插件的登记 SHALL 已被撤回，异常 SHALL 继续上抛

### Requirement: 目录指纹 SHALL 覆盖 scope 与 mutability

算子目录的指纹 SHALL 至少覆盖每条算子的名称、版本、**scope**、**mutability** 与参数 schema 摘要。

先前的指纹只取 `名称 + schema 摘要`，于是把一条算子从 `ReadOnly` 改成 `Mutating`
（或换一个 scope）**不改变指纹**。而这两个字段恰恰决定分派层是否施加快照、undo 与目标解析——
一个对它们失明的指纹，会让「受理面变了」这件事在握手比对中静默通过。

#### Scenario: 只改 mutability

- **GIVEN** 两份除某条算子的 `Mutability` 外完全相同的目录
- **WHEN** 计算各自的指纹
- **THEN** 两个指纹 SHALL 不同

### Requirement: 唤起 Grasshopper SHALL 是一条算子，SHALL NOT 依赖命令宏

从 Rhino 侧唤起 Grasshopper SHALL 由一条具名算子承担，SHALL NOT 要求调用方经
`run_command` 执行 `Grasshopper` 命令宏。

`Grasshopper` 命令的全部作用是开一个窗口，它没有也不可能有「全脚本化、无对话」的变体：
不带前缀会被 `run_command` 的形状守卫拒绝，带前缀则宿主停在命令提示上，
把 UI 线程连同后续所有运行一起卡死（真机实测 180 秒不返回）。

该算子 SHALL 幂等：Grasshopper 已加载时它 SHALL NOT 重复开窗、SHALL NOT 新增画布。

该算子 SHALL **确保编辑器窗口可见**，而不只是「编辑器对象存在」。
Grasshopper 的解算泵由可见编辑器驱动；窗口不可见时文档永不解算，于是
①从未解算过的文档停在 `PreProcess`，被会话宿主的空闲判据当成「正在解算」而排队等待，
②即便越过①，组件脚本跑在 `SolveInstance` 里，没有解算就永远跑不完。
两者都表现为「GH lane 已就绪却派不了活」。

`run_command` 的形状守卫文案 SHALL NOT 推荐会导致挂死的前缀，且 SHALL 说明
该检查是**字符串形状检查**、不是非交互性的证明。

#### Scenario: 冷启动的宿主上唤起 Grasshopper

- **GIVEN** 一个刚启动、从未加载过 Grasshopper 的 Rhino 实例
- **WHEN** 调用该算子
- **THEN** 调用返回时 GH lane SHALL 已可受理，且编辑器窗口 SHALL 可见

#### Scenario: 重复调用

- **GIVEN** Grasshopper 已加载且已有一份画布
- **WHEN** 再次调用该算子
- **THEN** 画布数 SHALL 不变

#### Scenario: 编辑器已加载但一份画布都没有

- **GIVEN** Grasshopper 已加载，且画布已被全部关闭
- **WHEN** 调用该算子
- **THEN** SHALL 补出一份可用画布，且 SHALL NOT 将其写入磁盘

### Requirement: Targeted GH preview preparation and truthful capture
The catalog SHALL expose explicit mutating GH preview preparation with an editable Rhino destination, target activation, preview enabling and bounded geometry framing. Read-only GH capture SHALL reject an inactive or ambiguous target rather than return another definition's viewport as its preview.

#### Scenario: Another GH project is active
- **WHEN** the caller prepares an authorized GH target and captures it
- **THEN** preparation identifies the actual document and framing result and capture verifies the active document identity

#### Scenario: Inactive target capture
- **WHEN** capture targets a different document from the active GH canvas
- **THEN** it fails with preparation guidance without switching or solving a document

### Requirement: Host operations identify their provider kind
Native catalogs SHALL identify whether a host operation belongs to Rhino or Grasshopper. Provider kind SHALL participate in dispatch catalog identity and SHALL be preserved by Connector discovery; a GH host operation SHALL NOT be advertised as executable on a Rhino host merely because both have Host scope.

#### Scenario: Discover two host lanes
- **WHEN** the GH provider advertises Host-scoped gh_create_document and the caller inspects the Rhino host
- **THEN** that operation is absent from the Rhino execution catalog and remains available on the GH host catalog

### Requirement: Grasshopper document creation starts at host scope
The catalog SHALL advertise a single gh_create_document operation at Host scope, version 1.1.0, so creation does not require an existing GH document. The result SHALL identify the newly created GH document and its originating Rhino document. Callers using the previous document-scoped version SHALL refresh discovery; the service SHALL NOT execute an unobserved version as an alias.

#### Scenario: Empty Grasshopper document server
- **WHEN** GH is ready, its document server is empty and an exact Rhino origin has been resolved
- **THEN** the host creation operation creates a new GH document and returns its actual identity and origin

### Requirement: Explicit document association reports persistence truthfully
The catalog SHALL provide a document-scoped association operation that uses the execution's exact Rhino document. Runtime association SHALL support unsaved documents. Persistent association SHALL require a supported native verification API, previously saved and clean documents, matching active Rhino identity, native verification and successful file writes. Unsupported or failed persistence SHALL NOT be reported as persisted and SHALL NOT be retried automatically after possible effects.

#### Scenario: Unsaved runtime association
- **WHEN** the user associates an unsaved GH document with an explicitly selected Rhino document without persistence
- **THEN** future sessions use that runtime relationship without saving either file or changing earlier execution targets

#### Scenario: Persistence cannot be verified
- **WHEN** the native verification API is unavailable or the required saved/clean/active-document conditions do not hold
- **THEN** the operation rejects persistence before changing the native relationship

### Requirement: `load_grasshopper` SHALL 回报本次因加载而新可用的算子

`load_grasshopper` 成功返回时 SHALL 携带加载后的目录指纹（`CatalogHash`）与
**本次调用新增可用**的算子键集合（`NewOperationKeys`）。

理由是一条实测的发现面缺口：`describe_capabilities` 只注册在 Rhino 目录里
（`RhinoDocument` scope），在 GH 会话上调它必然得到 `OperationNotFound`。
调用方在 GH 加载**之前**描述过一次能力，加载**之后**若按 `target=Grasshopper`
再问一次就会失败，于是它从此看不到那批 `gh_*` 算子 ——
而 skill 文档规定「发现是唯一事实来源」，调用方的正确行为恰好把自己锁死在旧清单上。

把新增能力直接放进 `load_grasshopper` 的返回值，调用方无需再多走一步、
也无需知道「要走 Rhino 通道问」这条内部事实。

`NewOperationKeys` SHALL 取自能力汇总点的**活体投影**，SHALL NOT 硬编码清单 ——
硬编码会与注册面漂移，而漂移不可见。

条目 SHALL 是 `name@version` 形式，SHALL NOT 只给名字：目录按 `(name, version)` 精确注册，
只按名字比会把「新增了同名的新版本」判成「什么都没变」，而调用方恰恰要靠这个差集
知道自己手上那份清单过期了。

条目 SHALL NOT 携带完整 schema：一次加载可新增数十条，完整 schema 会把回包顶到
链路的截断阈值上，而截断的回包比不完整的回包更难诊断。调用方拿到确切的键之后，
仍可经 Rhino lane 的 `describe_capabilities` 取 schema。

**发现失败 SHALL NOT 与「没有新算子」同形。** 汇总点抛出时（provider 构建失败、
两个插件对同一条操作给出不同 schema），操作 SHALL 在结果里显式回报该错误，
SHALL NOT 只返回一个空清单 —— 那恰好是本条要消灭的形状：一份看起来正常、
实则把已加载能力藏起来的回答。加载本身已经成功，故 SHALL NOT 因此判整次调用失败。

本条 SHALL NOT 在 GH 目录里重复注册 `describe_capabilities`：
那会破坏「每条操作恰好注册一次」，并让上游对等报告多出一条。

#### Scenario: 首次加载 Grasshopper

- **GIVEN** 一个已就绪、但尚未加载 Grasshopper 的 Rhino 实例
- **WHEN** 调用 `load_grasshopper`
- **THEN** 返回值 SHALL 含非空 `NewOperationKeys`，其中 SHALL 包含建图类算子
- **AND** 返回值 SHALL 含加载后的 `CatalogHash`

#### Scenario: 能力汇总点在加载后抛出

- **GIVEN** 一次成功的加载，但随后描述能力时汇总点抛出
- **THEN** 结果 SHALL 携带该错误的说明
- **AND** 整次调用 SHALL 仍报告加载成功

#### Scenario: Grasshopper 已加载时重复调用

- **GIVEN** 一个已加载 Grasshopper 的实例
- **WHEN** 再次调用 `load_grasshopper`
- **THEN** `NewOperationKeys` SHALL 为空数组
- **AND** SHALL NOT 新开画布、SHALL NOT 弹窗
