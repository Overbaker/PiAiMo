# legacy-purge Specification

## Purpose
登记 2026-08-19 清退动作的**不可逆边界**：删除 commit 落地前必须已有推送到远端的 archive tag，删除后工作树内不得再出现这些链路的任何实现。文中的 `AiMoBroker/` 等路径指的正是已删除的目录 —— 它们在工作树里查不到，就是本规范要求的结果。

## Requirements
### Requirement: 删除前 SHALL 先完成不可逆存档

任何删除 commit 落地之前，仓库 SHALL 存在一个已推送到远端的 archive tag，
使被删内容可被完整取回。SHALL NOT 仅在本地打 tag。

#### Scenario: 存档可取回
- **GIVEN** `AiMoBroker/`、`AiMo.Router.Remote/`、`AiMoLauncher/` 已从工作树删除
- **WHEN** 执行 `git show archive/broker-2026-08-19:AiMoBroker/server.js`
- **THEN** 输出完整的 1168 行源码

#### Scenario: 远端存在
- **WHEN** 执行 `git ls-remote --tags origin`
- **THEN** 结果包含 `archive/broker-2026-08-19`

---

### Requirement: 零引用死代码 SHALL 被删除且不改变任何运行时行为

`RhpCompile/`、`SkillRunApplicationService`、两个全注释 `Test.cs`、
以及指向不存在路径的 `Compile Remove`/`Page Remove` 条目 SHALL 被删除。

#### Scenario: 删除后构建与测试不变
- **GIVEN** A 组条目已删除
- **WHEN** 执行 `dotnet build AiMo.sln` 与全量测试
- **THEN** 零错误零警告，且除随 A2 删除的 `SkillRunApplicationServiceTests` 之外，无任何测试用例减少或变红

#### Scenario: 产物仍可加载
- **GIVEN** `AiMo3D.rhp` 已在删除 `RhpCompile/` 后重建
- **WHEN** 在 Rhino 8 中加载插件并执行 `_AiMo`
- **THEN** 插件正常加载，编辑器开窗，Run/Bake/Print 全流程回显正常

---

### Requirement: Loop 功能移除 SHALL 给出明确的编译期提示

移除 `LoopOn`/`LoopOff`/`OnLoop` 之后，仍使用这些 API 的历史脚本 SHALL 得到
指向"Loop 已移除"的可读诊断，SHALL NOT 只抛裸 `CS0103`。

#### Scenario: 旧脚本编译失败但可读
- **GIVEN** 一份调用 `LoopOn();` 的 .aimo 脚本
- **WHEN** 提交编译
- **THEN** 返回的编译诊断中包含指明 Loop 已移除的说明

#### Scenario: 引用点全部清干净
- **WHEN** 对产品代码执行 `grep -rn "LoopOn\|LoopOff\|OnLoop\|loopThread"`
- **THEN** 零命中（含 `Previewer.cs` 的 `LoopOn` 属性与 `CSharpInstance_Link.cs` 的守卫）

---

### Requirement: 删除 Remote 层 SHALL 同步收回其分层守卫

`AiMo.Router.Remote` 删除后，`RouterGuardTests` 中 8 处针对它的断言 SHALL 一并删除，
其余分层断言 SHALL 保持不变。SHALL NOT 留下守卫对象已不存在的永真断言。

#### Scenario: 守卫不空转
- **GIVEN** `AiMo.Router.Remote/` 已删除
- **WHEN** 检视 `RouterGuardTests.cs`
- **THEN** 无任何提及 `AiMo.Router.Remote` 的断言，且 `AiMo.Router.Core`/`NamedPipes`/`Dispatch` 的分层断言仍在并通过

#### Scenario: Router 仍能以管道模式启动
- **GIVEN** `--remote-endpoint` 分支已从 `Program.cs` 移除
- **WHEN** 启动 `AiMo.Router` 并让 skill 客户端连 `AimoPipe_Router_<scope>`
- **THEN** 连接成功，Execute 往返正常

---

### Requirement: 生产停机 SHALL 只影响 broker，SHALL NOT 影响 orb HAPI hub

停机操作 SHALL 精确定位到 `/opt/aimo-broker` 的 unit。
SHALL NOT 依据域名（`hub.example.com`）推断服务归属。

#### Scenario: hub 存活
- **GIVEN** broker 已停机
- **WHEN** 检查 orb HAPI hub（`127.0.0.1:24889`）
- **THEN** hub 进程仍在运行，其上的会话未被中断

#### Scenario: 凭据已轮换
- **GIVEN** broker 已停机
- **WHEN** 检视 `auth/community-mysql.js` 曾使用的数据库账号
- **THEN** 该账号口令已轮换，旧口令不再可用

---

### Requirement: 文档 SHALL 与代码一致

清退完成后，`ReadMe.md` 与 `docs/AIMO_ARCHITECTURE.md` SHALL 不再描述已不存在的源码树、
SHALL 给出正确的工程数、SHALL 撤下已删除的孤儿服务条目。

#### Scenario: 工程数正确
- **WHEN** 比对 `docs/AIMO_ARCHITECTURE.md` §2 声明的工程数与 `AiMo.sln` 实际条目
- **THEN** 两者相等（预期 16）

#### Scenario: 无失实的休眠描述
- **WHEN** 检索 `ReadMe.md` 中关于 `Compile Remove` 与"按休眠对待"的段落
- **THEN** 该描述已改为反映"源码树已删除"的事实，或整段移除

