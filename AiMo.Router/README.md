# AiMo.Router

> `net8.0` · **可执行工程** · 产物落 `AiMoOutput/lib/` · 仅 Windows 可运行

常驻 Router 的进程入口与组合根。三个文件，职责很窄：

| 文件 | 职责 |
|---|---|
| `Program.cs` | CLI 入口、单实例互斥、owner-pid 看护、退出码 |
| `RouterHost.cs` | 组装 Core + Dispatch + NamedPipes，起停管道服务端 |
| `ArtifactReclaimer.cs` | **启动时**扫一遍编译产物目录做回收（带去抖） |
| `wire-spec.v3.json` | 第一跳线上契约的**机器可读**真源，守卫测试逐值比对，无法漂成虚构 |

## 单实例、非守护 —— 这是设计判定

每个 Windows 用户恰好一个 Router，由命名互斥体 `Local\AiMo.Router.<userScope>` 保证。
它**随拉起它的客户端进程生灭**：不注册服务、不开机自启、不做升级期进程替换。

理由不是省事：一个能自启的常驻进程会在用户根本没在用 AiMo 的时候握着 Rhino 的控制管道，
而它的版本与当时装的插件是否匹配，没有任何东西保证。

抢锁失败时**不成为服务端** —— 打印既有管道名让调用方去连它，然后以
`ExitAlreadyRunning`(0) 退出。两个 Router 同时监听同一条管道，请求会随机落到其中一个，
而它们的运行注册表各是各的。

> 🔴 **已知缺陷**：owner-pid 不可接管。第二个 Rhino 拉不起自己的 Router，
> 而第一个 Rhino 退出会关掉所有人的。

## 不落任何进程状态到磁盘

在飞 run、幂等记录、终态保留、编译缓存**全部随进程生灭**，磁盘上只有编译产物。
Router 不承诺重启后恢复工作 —— 因此没有任何状态需要跨进程存活，
判定结果是空集，所以**不建文件状态层**，而不是先建一个空壳等着以后填。

## 命令行

```powershell
AiMo.Router.exe --wire-spec        # 打印 wire-spec.v3.json，任何平台可用
AiMo.Router.exe --print-pipe-name  # 打印本用户的 Router 管道名，任何平台可用
AiMo.Router.exe                    # 起 Router。非 Windows 直接返回 ExitUnusable(2)
```

退出码：`0` 成功或"已有一个在跑"；`2` 本平台不可用。

## 输出路径是修好的那一个

```xml
<OutputPath>$(MSBuildThisFileDirectory)..\AiMoOutput\lib\</OutputPath>
```

✅ 用 `$(MSBuildThisFileDirectory)`，单独 `dotnet build` 也落对地方。
其余三个分发工程仍用 `$(SolutionDir)` —— 那是陷阱，见根 `ReadMe.md`。
