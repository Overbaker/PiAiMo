# Google 登录与执行端自动授权

公开回调地址固定为：

```text
https://aimo.example.com/api/v1/auth/google/callback
```

在 Google Cloud 的 Google Auth Platform 中配置 Branding/Audience，创建 **Web application** 类型 OAuth 客户端，并将上面的完整地址加入 Authorized redirect URIs。测试状态下按 Google 控制台要求加入测试用户。若使用其他域名，地址必须与 AIMO_PUBLIC_URL 的 origin 完全一致。只申请 `openid email`，不申请 Drive/Gmail 或离线 refresh token。参考 [Google OIDC 文档](https://developers.google.com/identity/openid-connect/openid-connect)。

Windows 的 `http://127.0.0.1:<port>/aimo/callback` 是 AiMo 自己的设备授权回调，**不需要加入 Google 客户端的回调列表**。Google 登录与设备授权使用两组独立的 state/PKCE，Google token 只在 Cloud 内校验。

## 服务端配置

将 Google 下载的 Web 客户端 JSON 保存在受保护文件，例如 `/etc/aimo-workbench/google-client.json`；也支持 `google-client.example.json` 的 `{clientId, clientSecret}` 形状，两个空值必须填入真实配置。文件归服务用户、0600，不能打入发布包。设置：

```text
AIMO_GOOGLE_CLIENT_FILE=/etc/aimo-workbench/google-client.json
```

`AIMO_ACCOUNTS_FILE` 仍是账号准入清单。为现有账号增加 google 字段并保留其原 principalId、accountName、项目和可选密码哈希。例如下面只是字段形状，不应覆盖已有账号文件：

```json
{
  "principalId": "aimo-owner",
  "accountName": "aimo",
  "displayName": "AiMo",
  "google": { "email": "YOUR_ACCOUNT@gmail.com" }
}
```

每个用户必须有独立 principalId。可以保留原 `credentialHash` 作为迁移入口，Google-only 账号可以省略此字段。首次以邮箱匹配只接受 Google 已验证且托管的 Gmail 或 Google Workspace 邮箱；其他邮箱请明确配置 `google.subject`（Google 的稳定 sub），不要依赖可能变化的邮箱归属。第一次成功绑定后，subject 与 principalId 在数据库中固定，换邮箱不自动换人；两个不同 subject 不能抢占同一 principal。

配置在服务启动时读取，并在账户文件被替换后热重载。管理员应先在同目录写出完整候选文件，再以原子 rename 覆盖；Cloud 会先校验全部账户，非法 JSON、空清单、重复身份或非法凭据会被拒绝并继续使用上一版。删除账户后，其已有浏览器会话在下一次鉴权请求时失效。部署前先确认有可用的登录方式；客户端配置缺失时 Google 按钮不启用，密码入口按账号配置保留。当前部署的具体文件、版本和验收范围应以对应 OpenSpec HANDOFF 为准。

## 用户操作

正常 Windows 用户打开 `AiMo.Launcher.exe` 的登录入口：打开系统浏览器，在 AiMo Web 使用 Google 或已有账号登录，确认设备名称和当前账号，点击“允许连接”。授权码自动回到本机并以 PKCE 兑换设备凭据；随后该入口启动 Connector 出站连接。拒绝、取消、超时都不会写入设备配对或 journal。

下次打开 Launcher 自动使用已保存凭据。登录入口遇到已初始化设备会明确拒绝重新配对，应使用启动入口；不要删除 journal 来切换账号；切换项目无需重新绑定。默认 cloud origin 是 `https://aimo.example.com`，可在启动环境设置 `AIMO_CONNECTOR_CLOUD_URL`；本地运行 owner 必须与 Router 一致。

手工 `pair` 仍用于没有本机浏览器的兼容场景。自动登录的监听只绑定 127.0.0.1 随机端口、最长 10 分钟；批准后的授权码最多再存活 2 分钟，一次性兑换。重放、错误 PKCE、越权项目、撤权或不合规回调地址不会签发新设备凭据。

## 验证与实际外部条件

组件与浏览器验收可以在不访问真实 Google 账号的情况下执行：Google SDK 的签名验证使用测试 RSA 密钥；浏览器完整流程只有 Google 身份提供方被明确替换为 fixture，Cloud/TLS/Cookie/客户端 loopback/PKCE/设备凭据都使用真实实现。这样的结果不代表 Google Cloud 客户端配置或 Windows 操作系统入口已经验收。

真实上线还需要管理员提供 OAuth 客户端、准入用户与现有账号映射，完成真实 Google 用户同意，并在 Windows 上运行点击登录流程。客户端安装依赖、owner/管道和 Router 生命周期仍按原部署文档执行。
