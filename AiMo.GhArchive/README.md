# AiMo.GhArchive

> `net8.0` · 类库 · **只依赖 `AiMo.Common` + `GH_IO.dll`**
> · 产品引用：`AiMo.Router`（离线读档 lane）与 `AiMo.Compile.Service --gh-interface`（Cloud 模块接口事实，`GhDefinitionInterface`）（`openspec/changes/archive/2026-08-27-gh-canvas-wire-graph`,已归档;规范见 `openspec/specs/canvas-wire-graph/spec.md`）

脱离 Rhino / Grasshopper，直接读 `.gh` / `.ghx` 归档的连线拓扑与库归属。

## 立身之本：离线读归档不需要 Rhino

**已实测**：零 Rhino、零 Grasshopper.dll，读出 `.gh` 的连线 GUID。
这条性质由 `GhArchiveReaderTests` **断言两个程序集均未加载**来守住，不是靠约定。

因此本工程能在 Linux CI 上跑完整测试 —— 这正是它单独存在的理由。

## 两个必须绕开的坑

1. ⛔ **不要改用 `GH_IO` 的文件助手**（`WriteToFile` 等）：它们会拉进 `System.Windows.Forms`。
2. ⛔ **不要用 `Serialize_Xml`**：它会拉进 `System.Drawing`。

## 依赖钉死

- Grasshopper 包 `ExcludeAssets="all"` —— 只取 `GH_IO.dll` 单文件，**不引入 RhinoCommon**。
- `System.Drawing.Common` 钉死 **6.0.0**：7.0+ 在 Linux 上会 `PlatformNotSupportedException`。

## 结构

| 文件 | 职责 |
|---|---|
| `GhArchiveReader.cs` | `.gh`/`.ghx` → GH_IO chunk 树。扩展名是唯一格式判据 |
| `GhArchivePath.cs` | chunk 树内的路径寻址 |
| `GhWireGraphBuilder.cs` | chunk 树 → 连线图（对齐 `Contracts/Canvas` 的 DTO） |
| `GhAssetManifestBuilder.cs` | 组件库归属清单 |
| `GhArchiveOperations.cs` | 对外操作面 |

格式说明见 `../docs/GH_ARCHIVE_FORMAT.md`。

## 测试

`AiMo.GhArchive.Tests`（92 用例，2026-08-19 全绿），含 `RealSampleCorpusTests` 真实样本语料。
