# AiMo.GhArchive.Tests

> `net8.0` · **92 用例**（2026-08-19 实测全绿）

## 最重要的那条断言

`GhArchiveReaderTests` **断言 `RhinoCommon` 与 `Grasshopper` 两个程序集均未加载**。

这不是普通单测 —— `AiMo.GhArchive` 存在的全部理由就是"离线读归档不需要 Rhino"，
这条断言是那个性质的唯一守卫。它一红，工程就失去了单独存在的意义。

## 其余

| 测试 | 覆盖 |
|---|---|
| `GhArchivePathTests` | chunk 树寻址 |
| `GhWireGraphBuilderTests` | chunk 树 → 连线图 |
| `GhAssetManifestBuilderTests` / `ManifestAcceptanceTests` | 组件库归属清单与验收 |
| `GhArchiveOperationsTests` | 对外操作面 |
| `RealSampleCorpusTests` | 真实 `.gh`/`.ghx` 样本语料回归 |

## 跑

```bash
dotnet test AiMo.GhArchive.Tests/AiMo.GhArchive.Tests.csproj
```
