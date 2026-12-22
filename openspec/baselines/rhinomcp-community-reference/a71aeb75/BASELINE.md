# 冻结的上游基线

对等基线取自 rhinomcp 的**机器可读契约**,不取其 README/IMPLEMENTATION.md
(后者写「60 条(35+25)」,与枚举实际的 64 条不符,已滞后)。

| | |
|---|---|
| upstream | https://github.com/jingcheng-chen/rhinomcp |
| commit | `a71aeb75c193ad04990e281d52b3cc42df58ed08` |
| committed | 2026-07-26T13:32:38Z |
| file | `contracts/protocol.json` |
| sha256 | `4bc18baaf6ae714261df49955e823e5f9f544dc52c4c063e15e7ab73b4deb476` |
| 命令数 | 64 = 37 Rhino + 27 Grasshopper |

`rhinomcp-protocol.json` 是 parity 报告的**唯一权威**:报告由「本文件 × 活体 catalog 注册 × 生成的 schema」
机器比对产出。缺失、多余、schema 分歧一律 CI 失败;唯一允许的例外来自 `non-equivalence.json`。

更新基线 = 换 commit + 换 sha256 + 重跑 parity 报告,不得手工编辑本目录下的 JSON。
