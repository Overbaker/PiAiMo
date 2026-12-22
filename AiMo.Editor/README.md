# AiMo.Editor → `AiMo.Editor.exe`

> `net8.0-windows` · WPF 桌面应用 · 产物落 `AiMoOutput/lib/`
> · `RootNamespace` 仍是 **`AiMoWindows`**（命名空间没跟上工程改名，改它会波及大量 `using`）

交互式 C# 代码编辑器。由用户**从 Rhino/GH 内主动拉起** —— Rhino 命令 `AiMo` 起一个
Pipeline Server 并把唯一管道名当参数传进来，一个 Pipeline 对一个 `AiMo.Editor.exe`。

## 它做什么

编辑 → Roslyn 分析/补全 → 编译成 DLL → 经 Pipeline 把 DLL 路径发回宿主 → 宿主装载执行 →
`Print` / `Result` / 错误回流到窗口。

编译时按最终执行在哪一侧选基类：Rhino 用 `CSharpScriptInstance`，GH 用 `GHCSharpScriptInstance`。

## 目录导航

| 目录 | 职责 |
|---|---|
| `Entrance/` | `AiMoProgram` 进程入口 |
| `MainActions/ScriptActions/` | 全部编辑器动作（执行、格式化、注释、补全、跳转定义、保存/同步） |
| `Windows/` | 主脚本窗、属性窗、保存窗、输入对话框、主题与图标 |
| `CodeScripts/` | `ScriptManager` |
| `Notices/` | 提示 |

补全与语法高亮基于 RoslynPad + AvalonEdit（`AiMoOutput/lib/` 里那一堆 `RoslynPad.*` 与
`Microsoft.CodeAnalysis.*` 就是它拉进来的）。

## ⚠️ 这些能力**已删除，不是休眠**

**询问 AI、连接社区、登录、下载 —— 对应源码树早已从磁盘删除。**
`AiMo.Editor.csproj` 里那 13 条指向它们的 `Compile Remove` / `Page Remove`
也已于 2026-08-19 清掉（13 个目标路径当时逐条验证全部不存在，排除规则是空操作）。

别照着旧描述去"重新接线"，那里什么都没有。原实现取 `archive/broker-2026-08-19`。

曾内置的四轮 MultiTurn + RAG 提示词编排（判断是否 Rhino 相关 → 取 API 关键词 → 本地 RAG → 出码）
同批删除且**明确不承接**：它的每一轮都绑死在旧服务端协议上。

## 编辑器路径与 Agent 路径的关系

**并存，但技能从不调用编辑器。** Agent 走 `skills/aimo/scripts/aimo_router_client.py` →
常驻 `AiMo.Router` → 两跳命名管道 → 宿主，全程无窗口。
二者共同依赖 `AiMo.Compile` 与 `AiMo.Common`，传输入口各是各的。

## 🔴 与 `AiMo.Router` 写同一个 `lib/`

见 `../AiMo.Compile/README.md` 的"版本钉死"一节。加包前先对齐版本。
