# AiMo.Launcher → AiMo.Launcher.exe

AiMoOutput 的统一桌面入口。Launcher 托管同一 Windows 用户的 Router 和 Connector，提供浏览器登录、云端连接、工作台入口和退出协调；Rhino/Grasshopper 仍由用户正常打开。

## 使用

- 打开 AiMo.Launcher.exe；已有配对自动连接，干净首次使用会自动检查内置 Connector、Windows 系统工具与受保护数据目录并打开系统浏览器。用户只需选择获准 Google 账号并允许连接，无需运行 cmd、Node 或输入配对码。
- 若浏览器无法回连，在网页“我的设备”生成配对信息，直接填入 Launcher 的“手动配对”区域。一次性码使用掩码输入，只经 Launcher 自有 Connector 的私有 stdin 发送；成功后自动连接。
- 账号、项目和设备授权详情在工作台管理；长期设备凭据与 journal 仍由 Connector 保存在原用户受保护目录。
- 关闭窗口默认收起至托盘，连接和执行继续；窗口或托盘菜单中的“退出”先停止 Connector 新收件、等待排空，再停止 Router。
- 外部入口已启动的组件显示为外部管理，不冒认托管，也不终止外部进程。
- 未确认退出时保留窗口，不启动第二个实例，不把断开连接解释成宿主取消成功。
- 以普通用户启动时，若当前用户 HKCU 下的 AiMo Rhino 插件注册（插件 id 38d7b5db-…）指向另一份 AiMo.Rhino.rhp（如手动拖入或旧 D:\AiMoOutput），改指向本安装的 net48/net8 插件并提示重启 Rhino。Rhino 优先采用用户级注册，提权运行的安装器无法修改该用户的 HKCU。

## 界面语言与诊断

- 界面中/英双语：首次按 Windows 界面语言（`zh*` 为中文，其余英文），窗口内「中/EN」切换后保存到 `%LOCALAPPDATA%\AiMo\launcher-settings.json`；切换只刷新文字，不重启 Router/Connector。文案集中在 `AiMo.Common/Localization/LauncherText.cs`，`LauncherLocalizationGuardTests` 拒绝本目录 `.cs/.xaml` 中出现汉字。
- 日志落盘到 `%LOCALAPPDATA%\AiMo\Logs\`：`launcher.log`（Launcher 事件与 Router 输出，写入前脱敏）与 `connector.log`（Connector 自行脱敏后写入，经 `AIMO_CONNECTOR_LOG_DIR` 传入目录）；各自 5×2 MiB 轮转。
- 「收集诊断信息」在本机生成 `Downloads\AiMo-diagnostics-<时间>.zip`（无下载目录时放桌面）并在资源管理器中定位，不经网络：含上述日志、Connector 脱敏诊断片段、Rhino 崩溃报告/日志文本（转储只列名称与大小）、系统信息与近 7 天相关应用事件，附 `manifest.json`。总量 ≤ 50 MiB；令牌、配对码、Cookie、上传票据与用户目录路径已替换。发送前可先查看 zip 内容。

## 进程边界

Router 的结构化启动记录包含进程/owner/pipe 身份，Launcher 逐项核对；普通诊断行不驱动健康状态。事件在 AiMo.Common 中归约和判定，无宿主测试覆盖其状态与顺序。Router 的私有 stdin 接受版本化停机命令，owner-pid 和输入 EOF 提供退出兜底。

Connector 通过继承的 stdin/stdout 接受 status/login/pair/connect/disconnect/shutdown/collect_diagnostics。Node 子进程持有设备凭据、journal 与出站 WSS；状态/回复流仅带公开绑定状态、执行计数和受限错误码。退出时保留原设备身份和未确认结果，未知写不自动重放。

## 安装布局

产品根固定为 AiMoOutput：

- AiMo.Launcher.exe：统一入口。
- lib/AiMo.Router.exe：本地服务。
- lib/connector/launcher.json：本次发布的运行时和入口定位。
- lib/connector/runtime/node.exe：固定版本运行时。
- lib/connector/app：Connector 和依赖。
- net48 / net8：沿用既有 Rhino/GH 文件名与布局。

早期脚本版 releases/<id> 可保留用于当前在线进程的过渡；launcher.json 选择新 Launcher 使用的入口。详见 deploy/workbench/OUTPUT-LAYOUT.md。

## 构建与边界

继续使用 scripts/build-windows-payload.sh 构建 Windows PE，再用 scripts/package-windows-workbench.mjs 组装 AiMoOutput.zip。禁止把 Linux apphost 混入发布包。

WPF/Windows Forms 都使用系统 Windows Desktop runtime，不增加第三方 UI 包。既有 PackageReference 必须排除 runtime 资产，避免第三方程序集污染插件目录；LauncherProjectGuardTests 保留该检查。UI 不接入旧 Broker/Router Remote，不持有 Google token，不启动或结束 Rhino/GH。

当前实现与未完成的 GUI/升级/故障验收以 openspec/changes/aimo-decoupled-workbench-contracts/tasks.md 的 8.1–8.6 和 aimo-router-lifecycle 为准；编译成功不等于已经替换生产安装。
