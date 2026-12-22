# AiMo.Router.Tests

> `net8.0` · **213 通过 / 1 跳过**（2026-08-19 实测，Linux）

覆盖 Router 的编排、分派、生命周期、管道安全与 composer。测的是 `Core` + `Dispatch` +
`NamedPipes` + 组合根四个工程。

## 为什么能在没有 Rhino 的机器上测

- 宿主经 `Support/FakeHost.cs` / `FakeHostDiscovery.cs` 替身注入。
- 帧翻译在 `AiMo.Router.Dispatch`，那个工程**不含管道代码**。
- 时钟经 `Func<DateTimeOffset>` 注入，deadline 行为可确定性复现。

## 值得单独知道的几个

| 测试 | 说明 |
|---|---|
| `RouterGuardTests` | 钉死**帧翻译层只能有一份**，承载工程必须经 `Dispatch` |
| `RouterPipeSecurityTests` | 内核级 ACL 断言：恰好一条 Allow ACE，SID 取不到即启动失败 |
| `RouterProtocolTests` | 逐值比对 `AiMo.Router/wire-spec.v3.json` 与代码常量 —— 该文件无法漂成虚构 |
| `OpenSpecDeltaGuardTests` | openspec change 的 delta 与实际 spec 对得上 |
| `SkillDocsGuardTests` | `skills/**/SKILL.md` 里的入口描述与实现一致 |
| `RouterGoldenOutputTests` | `ExecutionReport` 的 golden 基线（`Golden/`） |
| `Support/WindowsFact.cs` | 仅 Windows 事实的门；Linux 上自动跳过 |

## 🔴 `RouterBaselineReplayTests` —— 那条被跳过的

它需要真实 Rhino/GH 宿主，Linux 上跳过。
**它偶尔会因基线陈旧而变红，那不是回归。** 判红之前先确认基线是不是过期了。

## 跑

```bash
dotnet test AiMo.Router.Tests/AiMo.Router.Tests.csproj
```
