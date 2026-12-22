# docs/

| 文件 | 内容 | 状态 |
|---|---|---|
| `AIMO_ARCHITECTURE.md` | **完整架构图**：系统全景、工程职责、依赖图、执行时序、状态机、部署拓扑、已知缺口 | 2026-08-27 同步（更正了「`AiMo.Launcher` 已删」的错误说明） |
| `TODO.md` | 待办与建议里程碑，按 P0/P1 分级 | 2026-08-27 更正头部；正文主体仍是 08-07 稿，逐条重写未完成 |
| `GH_ARCHIVE_FORMAT.md` | `.gh`/`.ghx` 归档格式笔记，`AiMo.GhArchive` 的依据 | 2026-08-07 |
| `reference of other product/` | 竞品反编译产物，**只能 clean-room 参照** | 只读参考 |

## `docs/plans` 与 `docs/requirements` 已删除

**2026-08-07 整体删除**（26 份）。规划一律走 `openspec/`，**别重建这两个目录**。

判废依据是"按冲突而非按时间"：那批文档里 **0 份提到 Router**，
**12 份提到已删除的 `skill-run`** —— 它们描述的是一个不再存在的系统。

## `reference of other product/`

竞品的**反编译产物**。仅供 clean-room 参照架构思路，
**不得**复制其代码、传输栈或鉴权实现进本仓库。
（其传输栈实测有 6 条实现缺陷、鉴权栈有 4 处必改，包括无 refresh、凭据放 body、
Unix 密钥明文、指纹起 powershell —— 后者本身就是 EDR 告警特征。）

## 文档的分工

- **架构现状** → `AIMO_ARCHITECTURE.md`
- **各工程细节** → 各工程目录下的 `README.md`
- **待办与缺陷台账** → `TODO.md` + `openspec/changes/*/tasks.md`
- **规范真源** → `openspec/specs/*/spec.md`
