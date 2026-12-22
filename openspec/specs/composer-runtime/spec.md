# composer-runtime Specification

## Purpose

composer 把一份 `ComponentSpec` 变成可安装的 AiMoGH 控制器脚本。
生成是**离线且确定性**的（同 spec → 逐字节同脚本，并在生成期就经 Roslyn 语法校验）；
安装是对**活画布**的一次多步操作，全程锁定同一个目标组件。

本 capability 约束三件事：**契约只有一个来源**（不跨语言镜像 DTO 与错误码）、
**解析严格**（不静默跳过畸形输入而返回貌似完整的部分结果）、
**生成确定**（语法错误在生成期以稳定错误码拒绝，不留到 Rhino 运行期）。
## Requirements
### Requirement: composer 协议面单一契约源(下沉 C#)

aimo-gh-composer 的协议/DTO/传输 SHALL 下沉为 **router 的一个动词**（`ComposerRuntime`），
**直接引用 `AiMo.Common` 与 `AiMo.Compile`**，不得镜像任何 v2 DTO
(SkillRunRequest/ExecutionReport/SkillRunTargetInfo)、错误码、管道帧或路径解析。
`skills/aimo-gh-composer/aimo_gh_composer/` Python 包 SHALL 删除；
skill SHALL 经参考客户端的 `compose` 动词与 router 通信，
**SHALL NOT 依赖任何 per-call 可执行入口或 wrapper 脚本**——那条路径已随 per-call CLI 一并移除。

#### Scenario: 无跨语言镜像(PBT)
- **GIVEN** composer 的依赖图与源码
- **WHEN** 反射/静态检查其类型定义与仓库 Python
- **THEN** TargetInfo/ExecutionReport/SkillRunRequest/错误码只有一份定义(在 ControlContracts);`aimo_gh_composer` 无任何协议/DTO/传输代码;发现第二份定义或残留 Python 协议代码即证伪

#### Scenario: 目标键跨多步不变(PBT)
- **GIVEN** 首次成功 GH run 锁定 TargetInfo 后的多步 apply/wire/restore
- **WHEN** 逐步发起请求
- **THEN** 每步请求的 `(DocumentId, InstanceId)` 恒等于锁定值;首报缺 TargetInfo 报 `TargetInfoMissing`,目标漂移报 `TargetChanged`;任一步目标键漂移即证伪

### Requirement: 严格 spec / 快照解析(去 fallback)
ComponentSpec 与 canvas/plugin/component 快照解析 SHALL 严格:拒绝未知/重复字段别名;畸形、过短或孤儿记录 SHALL 带记录与行号明确失败,不得静默跳过而返回貌似完整的部分结果。空 body SHALL 拒绝可执行输出(占位仅作显式 scaffold)。

#### Scenario: 别名/畸形拒绝(PBT)
- **GIVEN** 含未知键、重复键、或畸形/过短/孤儿记录的 spec / 快照输入
- **WHEN** 解析
- **THEN** 明确失败并指明记录/行;任一畸形被接受为完整结果即证伪

### Requirement: 生成脚本编译期校验
`GhScriptGenerator` 生成的 GH 控制器脚本 SHALL 确定性(同 spec → 逐字节同脚本),并 SHALL 在生成期经 `SkillCompilationService`(Roslyn)语法校验;语法错误 SHALL 在生成期以稳定 ErrorCode 拒绝,不留到 Rhino 运行期。

#### Scenario: 生成确定性 + 可编译(PBT)
- **GIVEN** 随机合法 ComponentSpec
- **WHEN** 两次生成并编译
- **THEN** 两次脚本逐字节相等且编译成功;非确定或生成不可编译脚本即证伪

