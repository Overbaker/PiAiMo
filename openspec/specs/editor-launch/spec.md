# editor-launch Specification

## Purpose
定义 Rhino（`AiMo` 命令）与 Grasshopper（组件双击）如何找到并启动 AiMo 交互式编辑器：两个宿主通过同一处实现解析分发布局中的编辑器可执行路径（覆盖 `AiMoOutput/<tfm>/` 插件目录与上层 `lib/` 的双向关系），找不到或起不了编辑器时如实报错且不泄漏已创建的会话。来源：`aimo-editor-path-and-gh-discovery`（2026-09-24 归档）。

## Requirements

### Requirement: 分发布局知识 SHALL 由单一来源提供，且覆盖双向

两个宿主（`AiMo.Rhino` 的 `AiMo` 命令、`AiMo.Grasshopper` 的组件双击）SHALL 通过
**同一处**实现解析交互式编辑器的可执行路径，SHALL NOT 各自拼一份。

**编辑器反过来定位插件也 SHALL 用同一处。** 分发布局是一条相对关系，两个方向都要用它：
宿主从插件目录找 `lib/`，编辑器从 `lib/` 找 TFM 子目录里的插件。
2026-08 那次改布局把**两个方向同时打断**，而它们分别只在各自的路径上可达
（后者仅在无宿主的只读编译模式下），于是先修好的那一向把另一向遮住了。

该实现 SHALL 位于三个调用方的公共祖先程序集。**不是宿主共享核** ——
编辑器不引用它；三方唯一的公共祖先是契约层。

理由是一处实测缺陷：两处各写一遍时，2026-08 的改名只改到了其中一处 ——
GH 侧用新名 `AiMo.Editor.exe`、Rhino 侧仍是 `AiMoWindows.Wpf.exe`，
而两处的目录层级又同时错。同一个事实分两处维护，漂移不可见。

解析 SHALL NOT 硬编码相对层数（如 `..`）。分发布局按 TFM 分目录之后，
插件与 `lib/` 的相对层级已经变过一次；再变一次时硬编码会**再断一次且无人知晓**。
解析 SHALL 从插件所在目录起**向上逐级搜索**，上限两级。

解析失败 SHALL 返回可判定的空值，SHALL NOT 抛异常穿透宿主的命令框架。

#### Scenario: 插件装在 TFM 子目录、编辑器在其父目录的 lib 下

- **GIVEN** 插件位于 `<根>/net8/`，编辑器位于 `<根>/lib/AiMo.Editor.exe`
- **WHEN** 任一宿主解析编辑器路径
- **THEN** 解析结果 SHALL 是该编辑器的绝对路径

#### Scenario: 插件与 lib 同级（旧布局或平铺部署）

- **GIVEN** 插件位于 `<根>/`，编辑器位于 `<根>/lib/AiMo.Editor.exe`
- **WHEN** 任一宿主解析编辑器路径
- **THEN** 解析结果 SHALL 是该编辑器的绝对路径

#### Scenario: 编辑器根本不存在

- **GIVEN** 分发包里没有 `AiMo.Editor.exe`
- **WHEN** 任一宿主解析编辑器路径
- **THEN** 解析 SHALL 返回空值，且 SHALL NOT 抛异常

### Requirement: 起不了编辑器 SHALL NOT 泄漏已创建的会话

宿主在拉起编辑器进程之前若已创建会话管道，则启动失败时 SHALL 释放该会话。

理由：Rhino 侧当前先 `CreateSession` 再 `Process.Start`，而 `Process.Start` 对不存在的
文件抛 `Win32Exception` 且不在 `catch` 覆盖范围内 ⇒ 异常抛穿命令框架，
同时留下一条等待永不到来的连接的管道。每失败一次泄漏一条。

本条覆盖的是**同步可判定**的失败：路径解析不出、或进程启动当场抛出。

⚠️ **不覆盖**「进程起来了、但在连上管道之前自己退出」（缺 .NET Desktop Runtime、缺 DLL 等）。
那种情况 `Process.Start` 正常返回，宿主此刻无从同步判断成败。
**但它不是永久泄漏**：`SessionPipeServerBase` 已有一分钟的连接看门狗
（`ConnectTimeoutMilliseconds = 60_000`），到点仍未连上就把管道拆掉。
本条要求的是**立即**释放，看门狗给的是**最终**释放；两者不冲突，差别只是那一分钟的窗口。
故不为此新增机制。

#### Scenario: 编辑器可执行不存在

- **GIVEN** 尚未创建会话
- **WHEN** 编辑器路径解析失败
- **THEN** SHALL NOT 创建会话，且调用方 SHALL 收到可诊断的提示而不是未处理异常

#### Scenario: 进程启动当场失败

- **GIVEN** 会话管道已创建
- **WHEN** 启动编辑器进程抛出
- **THEN** 该会话 SHALL 已被释放，且异常 SHALL NOT 抛穿宿主的命令框架
