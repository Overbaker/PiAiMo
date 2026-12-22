# AiMo.Router.NamedPipes

> `net8.0` · 类库 · Windows 命名管道 · 依赖 `Contracts` + `Core` + `Dispatch` + `Runtime`

**两跳的管道实现都在这一个工程里**，这是它最容易被误读的地方：

| 文件 | 是哪一跳 | 干什么 |
|---|---|---|
| `RouterPipeServer.cs` | **第一跳服务端** | 监听 `AimoPipe_Router_{userScope}`，收调用方（skill / Python 客户端）的帧 |
| `RouterPipeSecurity.cs` | 第一跳 | `ForCurrentUser()` —— 恰好一条 Allow ACE，无 Everyone/Users/Administrators |
| `NamedPipeHostTransport.cs` | **第二跳客户端** | Router → Rhino/GH 宿主：控制管道建会话 + 会话执行管道跑请求 |
| `NamedPipeHostDiscovery.cs` | 第二跳 | 发现本机在线的 Rhino/GH 宿主实例 |

## 第一跳的 ACL 是硬要求

`NamedPipeServerStreamAcl.Create` + `RouterPipeSecurity.ForCurrentUser()`；
**SID 取不到时直接启动失败**，不降级。机器可读契约在 `../AiMo.Router/wire-spec.v3.json`，
`RouterPipeSecurityTests` 会逐条断言这里的实际值。

> ⚠️ **对照缺口**：Rhino/GH 侧的**会话执行管道**（`AiMo.Rhino/Pipeline/PipeServer.cs`、
> `AiMo.Grasshopper/Pipeline/PipeServer.cs`）仍用默认构造、**没有 `PipeSecurity`** ——
> 而那正是承载任意编译代码执行的通道。见 `docs/TODO.md` P0。

## 协议版本

v3，**不与 v2 共存**：v2 插件与 v3 Router 互相以 `ProtocolVersionUnsupported` 拒绝，不降级运行。

## 帧翻译必须经 Dispatch

本工程**不自己解析动词**，一律经 `AiMo.Router.Dispatch`。
"帧翻译层只能有一份"由 `AiMo.Router.Tests/RouterGuardTests` 钉死。
