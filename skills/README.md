# skills/ — Agent 入口

Agent 侧的全部入口。**这一层不含 C# 代码**：四份 `SKILL.md` + TypeScript / Python 参考客户端（统一优先使用 TypeScript 客户端）。

## 结构

| 路径 | 是什么 |
|---|---|
| `aimo/SKILL.md` | **路由层**。只定义路由规则与共享约定，不含实现细节 |
| `aimo/scripts/aimo-router-client.ts` | Router TypeScript 参考客户端（Node 直跑，无构建步骤） |
| `aimo/scripts/aimo_router_client.py` | Router Python 参考客户端（标准库，无第三方依赖） |
| `aimo-rhino-executor/SKILL.md` | 对活的 Rhino 文档跑 Rhino 侧 C# |
| `aimo-gh-executor/SKILL.md` | 对 `AiMoGH` 控制器跑一次受控 `SolveInstance()` |
| `aimo-gh-composer/SKILL.md` | 脚手架/应用确定性的 AiMoGH 控制器代码（代码逃生舱） |
| `aimo-gh-composer/generated/` | composer 落盘产物目录 |

## 路径与编辑器无关

Agent **不经 `AiMo.Editor.exe`**：
`aimo-router-client.ts` → 常驻 `AiMo.Router`（第一跳命名管道）→ Rhino/GH 宿主（第二跳），全程无窗口。
编辑器路径与 Router 路径并存，但**技能从不调用编辑器**。

## 客户端动词

```
status  execute  operation  compose  get-run  cancel-run  pipe-name  list-instances
```

```bash
node skills/aimo/scripts/aimo-router-client.ts list-instances
node skills/aimo/scripts/aimo-router-client.ts operation \
    --operation get_document_summary --operation-version 1.0.0 \
    --target-ref "<上次报告里的 targetHandle>" --agent-id my-agent
```

## 四条必须遵守的会话纪律

1. **Router 不替你选实例** —— 哪怕只有一个在线也不选。先 `list-instances`，
   把 `hostInstanceId` 传进下一次调用。（被它取代的"每用户端点"会把请求交给任意进程且不说，
   两个 Rhino 窗口于是轮流应答。）
2. **拿到 `targetHandle` 后就别再列了** —— 它的 `h=` 段已经指明实例，
   `--target-ref` 顶替 `--host-instance-id`。中途再列一次，正是 run 落到你没在看的那个窗口的原因。
3. **`--agent-id` 必须非空且每次相同** —— 宿主只在 agent 身份非空时记录句柄可 resume 的绑定。
   缺了它，拿回的句柄能解析、也指向活实例，**就是 resume 不了**。
4. **`TargetGeneration` 来自 executor，不是会话** —— 把报告里的值喂给下一次 mutating 调用，
   乐观并发就这一件事。

`Ready` 与 `Unresponsive` 是**两种不同的问题**：前者答了探针；后者端点在但探针超时（等，或换一个）。
两者都不等于实例不存在（那才需要重新列）。`Unresponsive` 实例的 `hostInstanceId` 是空的
—— 从短 id 拼一个完整 id 属于伪造，而伪造的 id 会真的路由过去。

句柄绑在宿主**进程**上：重启 Rhino，之前的全部句柄作废，这是设计不是 bug。

## ⚠️ SKILL.md 里的操作清单不是白名单

宿主实际注册 **Rhino 44 + GH 32 = 76 条** operation，其中包括
`execute_rhinoscript_python_code` 与 `run_command` —— 完整的代码逃生舱。
Router 不解析 operation 语义、也不按 `operationName` 过滤。
SKILL.md 中列出的操作是**文档，不是执行面的限制**。

**选用顺序上，这两条排在最后一档**：仅当人明确要求该形态时才走。（其中只有 Python 那条在请求里要求显式声明；`run_command` 的同类约束尚未落地，见 `openspec/changes/aimo-operation-first-lane-policy` 的显式待决项。）顺序本身只在 `skills/aimo/SKILL.md` 的 *Lane precedence* 一处陈述，此处不复述。

## 回传体积

链路上游预算 4–16 MiB，但**调用方一侧的 agent 运行时可能小得多**
（实测某 harness 的 `truncate.js` 是 2000 行 / 50 KB 双限额，
按 head 截断时**首行超限直接返回空**）—— 因此**紧凑单行 JSON 是陷阱**。
大结果优先分页/摘要，不要指望一帧塞完。

## 守卫

`AiMo.Router.Tests/SkillDocsGuardTests` 校验这四份 `SKILL.md` 的入口描述与实现一致。
