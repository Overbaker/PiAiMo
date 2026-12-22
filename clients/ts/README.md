# `clients/ts` — TypeScript 参考客户端

`aimo-router-client.ts` 是 router 第一跳的第三份实现，与
`skills/aimo/scripts/aimo_router_client.py` 实现**同一份契约**
（`AiMo.Router/wire-spec.v3.json`）。

## 为什么要第三份

**因为消费方不同，不是因为语言偏好。**

| 实现 | 跑在哪 | 输出是什么 | 谁消费 |
|---|---|---|---|
| C#（`AiMo.Common`） | Router / 插件进程 | 对象 | 自己 |
| Python（`skills/aimo/scripts/`） | **独立进程**，agent 用 bash 起 | **stdout 上的文本** | 模型读终端；守卫测试读返回值 |
| **TypeScript（本目录）** | **Pi 进程内** | **值 / content blocks** | Pi extension（harness） |

Python 那条路径上，输出要穿过 Pi 的 bash 工具（50 KB 截断）、Windows 控制台编码
（cp950 下 CJK 诊断信息直接抛 `UnicodeEncodeError`）和 shell 转义。
这不是性能差异 —— 一张 8 MiB 的 `capture_viewport` PNG **在那条路上传不回来**，在这条路上完好无损。

## 跑它

无需构建、无依赖：

```bash
node clients/ts/aimo-router-client.ts pipe-name
node clients/ts/aimo-router-client.ts list-instances
```

**不需要 `--experimental-strip-types`**（Node ≥ 22.18 / ≥ 23.6 类型剥离已是默认；本机 v22.22.2 实测直跑）。
> ⚠️ 本文件此前建议带这个 flag，**那条建议是过期的，且造成过真实损失** ——
> 真机上的 agent 因为照它执行失败而放弃了 TS 客户端。只在 Node 22.6–22.17 才需要它。

Pi extension 里直接 `import` 即可 —— jiti 原生处理 TS。**这才是 TS 客户端唯一有优势的用法**：
经 bash 起进程时，TS 相对 Python 没有任何好处（一样要序列化成终端文本、一样被截断）。

🔴 **路径形状**：部署成 skill bundle 后**只有 `aimo/SKILL.md` + `aimo/scripts/`**，
仓库根的 `clients/ts/` 整个目录**不进 bundle**。所以 SKILL.md 里的命令必须写
`skills/aimo/scripts/aimo-router-client.ts`（与 Python 客户端同形），
不能写 `clients/ts/...` —— 后者只在仓库里成立，在真机上必得 `MODULE_NOT_FOUND`。

CLI 的动词与 flag 与 Python 客户端**逐一对应**，退出码相同。

## 库用法

```ts
import { RouterClient, operationRun, field } from "./aimo-router-client.ts";

const client = new RouterClient();
const instances = await client.listInstances();
const host = field(instances[0], "hostInstanceId") as string;

const report = await client.execute(operationRun("capture_viewport", "1.1.0", {
  hostInstanceId: host,
  agentId: "my-agent",
  parameters: { Width: 1280, Height: 720, ZoomExtents: true },
}));
```

## 三份实现怎么不漂移

`AiMo.Router.Tests/TsClientParityTests.cs` 实际**执行**这两个客户端并比对：

- **作用域算法**逐字节相同（含 CJK 用户名 —— 那是「按 UTF-8 取 MD5」与「按本地代码页取」分岔的地方）
- **请求信封**归一化 UUID 与 deadline 后完全相同，**包括键序**
- **帧编码**十六进制相同（CJK 载荷单测：这是**字节长度**与**字符长度**分岔的地方）
- **发请求前的拒绝**退出码相同

⚠️ 这个守卫**需要 `node` 在 PATH 上**。缺了会直接失败而不是跳过 —— 一个静默跳过的守卫，
正是这个仓库反复警告的那种「看不见的漂移」。

## 移植时踩到的三个等价性陷阱

1. **用户名来源**。Python 的 `getpass.getuser()` 取 LOGNAME → USER → LNAME → USERNAME
   的第一个非空值；`os.userInfo().username` **不遵循这个顺序**。直接用后者会让两个客户端
   在同一台机器上算出不同的作用域 —— 守卫会抓到，但代价是有人先花一下午查「router 怎么不应答」。
   本文件复现了那个优先级。
2. **`deadlineUtc` 的毫秒**。Python 输出 `%Y-%m-%dT%H:%M:%SZ`，`Date.toISOString()` 多三位毫秒。
   两者服务端都能解析，但守卫比的是帧，多出来的三位会读成一次并不存在的漂移。
3. **键序**。守卫比较序列化之后的结果，所以 `v` / `requestId` / `runId` 的插入顺序
   是两个客户端之间契约的一部分 —— 尽管它**不是**与服务端契约的一部分（Newtonsoft 大小写不敏感地绑定）。
