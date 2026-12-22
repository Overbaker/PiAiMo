# AiMo 批量部署（IT）

每个发布除了 `AiMoOutput-Setup.exe`，还附带 `AiMoOutput.msi`，供 Intune、SCCM / ConfigMgr 和 GPO 批量安装、设置与更新。两者装出来的是同一个产品：MSI 以 SYSTEM 身份静默运行内置的安装包，安装事务、回滚、权限和本地工具沙箱都与手动安装一致。

## 前置条件

- Windows 10/11 x64，自带 .NET Framework 4.8。
- **Microsoft .NET 8 Desktop Runtime (x64)**，例如 `windowsdesktop-runtime-8.0.31-win-x64.exe`。用 MSI 部署时**必须由 IT 预先部署**（在 Intune 中设为依赖项，或在 SCCM 中设为前置程序）。MSI 只检查它是否存在，不会安装：.NET 安装器内部也是 MSI，不能嵌套在另一个 MSI 事务里运行。缺少时安装失败，日志里会写明原因。
- 在 Intune 或 SCCM 中，安装上下文选择 **System**（"为系统安装"）。

## 命令

| 场景 | 命令 |
|---|---|
| 安装（默认设置） | `msiexec /i AiMoOutput.msi /qn /l*v C:\Windows\Temp\aimo-msi.log` |
| 安装并指定本地工具可用的磁盘 | `msiexec /i AiMoOutput.msi /qn DRIVES=C,D` |
| 指定安装目录 | `msiexec /i AiMoOutput.msi /qn INSTALLDIR="D:\AiMoOutput"` |
| 修复 | 先 `msiexec /x` 卸载，再 `/i` 安装。`msiexec /f` 不能修复已损坏的产品文件 |
| 更新 | 推送更高版本的 `AiMoOutput.msi`，命令同安装 |
| 卸载 | `msiexec /x AiMoOutput.msi /qn`，或 `msiexec /x {ProductCode} /qn` |

- MSI 只用于静默部署（`/qn`，或带基本进度条的 `/qb`）。直接双击 MSI 会弹出提示，引导改用 `AiMoOutput-Setup.exe`：MSI 内部以静默方式运行安装包，双击时窗口会好几分钟没有进度，看起来像卡住了。
- 对已经安装的同一个 MSI 再执行一次 `/i`，会立即结束，不会重新安装。只有首次安装和更高版本（或同版本的新构建）才会运行安装包。

不用 MSI 时，也可以直接运行 `AiMoOutput-Setup.exe /S [/DRIVES=C,D] [/D=D:\AiMoOutput]`（`/D=` 必须放在最后）。EXE 方式在缺少 .NET 8 Desktop Runtime 时会自己下载安装。

## 可设置的属性

| 属性 | 含义 | 不设置时 |
|---|---|---|
| `DRIVES` | 本地 AI 工具可以授权使用的磁盘（逗号分隔的盘符），会写入 `HKLM\SOFTWARE\AiMoOutput\AllowedWorkspaceDrives` 并覆盖原值。Rhino、Grasshopper 等应用不受影响。 | 保留已有设置；首次安装时为 `C,D` |
| `INSTALLDIR` | 安装目录，最后一级必须叫 `AiMoOutput`。 | 沿用已安装的位置；首次安装时为 64 位 Program Files 下的 `AiMoOutput` |

已经部署后要修改磁盘，请直接写注册表：`HKLM\SOFTWARE\AiMoOutput` 下的 `AllowedWorkspaceDrives`（REG_SZ，例如 `C,D`），可以用 Intune 修正脚本或 GPO 注册表首选项。Connector 在 60 秒内读取新值。重新推送同一个 MSI 不会生效，因为检测规则仍判定为"已安装"。

## 更新与检测

- 每个 MSI 的 ProductCode 都不同，UpgradeCode 固定为 `{5E0B7C4A-2B8F-4C55-9A0E-AE1D2C3B4F60}`。安装更高版本时会原地升级：先移除旧的 MSI 登记，不会先卸载 AiMo，所以配对、记录和设置都会保留。
- MSI 版本号与发布版本的对应关系是 `2026.10.26.5 → 26.10.2605`。
- 检测规则（Intune Win32 应用等）：以 `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\AiMoOutput` 的 `DisplayVersion` 为准（64 位注册表视图），它就是发布版本，例如 `2026.10.26.6`。
- "程序和功能"里只显示产品自己的 "AiMoOutput" 条目，MSI 条目是隐藏的。用 MSI 部署的电脑，请也用 MSI 卸载。
  - 如果用户从"程序和功能"卸载了，隐藏的 MSI 登记会留下来；之后执行一次 `msiexec /x` 即可清除，这时不会再执行 AiMo 卸载。
- 升级失败时，MSI 会回滚并恢复旧版本的登记。AiMo 的安装事务独立提交：如果 AiMo 已经升级成功，而 MSI 的最后几步失败，AiMo 会保持新版本，再次推送即可让两者一致。
- 用户电脑上的 Launcher 只提示有新版本，不会自动下载或安装。更新由 IT 推送。

## 退出码与常见问题

| 退出码 | 含义 | 处理 |
|---|---|---|
| 0 | 成功 | — |
| 1603 | 安装失败，详见 `/l*v` 日志里 `InstallAiMo` 附近的内容；安装包自己的日志是 SYSTEM 临时目录里的 `ns*.tmp`（因 Windows 版本而异，在 `C:\Windows\SystemTemp` 或 `C:\Windows\Temp`），沙箱配置日志在 `C:\ProgramData\AiMo\Installer\sandbox-*.log` | 常见原因：未预先部署 .NET 8 Desktop Runtime；Rhino 或 AiMo 运行中，安装程序等待 180 秒后放弃；`DRIVES` 不合法 |
| 1618 | 另一个安装正在进行 | 稍后重试 |
| 1603（日志含 "A newer AiMo deployment package is already installed"） | 已安装更高版本 | 不支持降级；如需回退，先卸载再安装旧版本 |

- 安装需要大约 3–5 分钟，期间会校验约 1.7 万个文件。
- 用户各自的 Connector 配对需要本人登录后完成，IT 无法预先配对。
- 目前安装包和 MSI 都没有 Authenticode 代码签名。如果公司启用了 AppLocker、WDAC 或 SmartScreen 拦截，需要提供公司代码签名证书，或者把安装包加入允许列表。
