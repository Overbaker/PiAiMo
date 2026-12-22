# Grasshopper 归档（`.gh` / `.ghx`）的 chunk 布局

> **这份文档是仓内关于该格式的唯一记录。** 格式未公开，下面每一条都来自 2026-08-07 对四份真实
> 用户画布的实测（Linux、零 Rhino、零 `Grasshopper.dll`，只用 `GH_IO.dll`）。
> 丢了它就要重做一次取证，所以**改动前请先复核实测依据**，不要凭 `GH_IO` 的类型名推断。
>
> 语料库（`TestData/gh-samples/`）：
>
> 🔴 **2026-08-28 迁出**：这批样本原先住在 `openspec/changes/gh-canvas-wire-graph/` 里。
> 该 change 归档时样本随之被搬走，**65 个测试当场变红** —— 测试固件不该住在 change 目录里，
> 否则归档任何一个 change 都可能打断测试。现固定在 `TestData/gh-samples/`，路径经 `RepoLayout` 解析。
>
> | 样本 | 对象 / 连线 | 覆盖 |
> |---|---|---|
> | `sample-渐变_区间映射-v2.gh` | 110 / 55 | 重叠 + 嵌套 group、悬空成员 |
> | `private-large-canvas.gh` | 2490 / 1595 | 大画布、`ParameterData` 端口形态 |
> | `private-xml-archive.ghx` | 38 / 36 | XML 存盘 + UTF-8 BOM |
> | `private-plugin-canvas.gh` | 706 / 367 | 5 个第三方库、104 个插件对象 |

## 树形

```
<Root>                       只有 ArchiveVersion
  <Definition>
    <DocumentHeader>
    <DefinitionProperties>   含 Revisions / Projection / Views
    <RcpLayout>
    <GHALibraries>           Count:gh_int32 + 索引化 <Library>
    <DefinitionObjects>      ObjectCount:gh_int32 + 索引化 <Object>
  <Thumbnail>                gh_drawing_bitmap，与 <Definition> 同级
```

## `<Object>`

外层 items：`GUID:gh_guid`（**类型标识**，不是实例）、`Name:gh_string`、**可选 `Lib:gh_guid`**。

> `Lib` 只在非核心库的对象上出现（v2 样本 2/110，section-view 104/706）。
> ⛔ **为空只表示"归档没记库归属"，不表示"原生"** —— 部分求解器由宿主内置登记，同样不带 `Lib`。

`<Object>` 下有 `<Container>`，实例事实都在那里：

| 事实 | 位置 |
|---|---|
| 实例标识 | `Container/InstanceGuid:gh_guid` |
| 名称 / 别名 | `Container/Name`、`Container/NickName` |
| 位置 | `Container/Attributes/Pivot:gh_drawing_pointf`（另有 `Bounds:gh_drawing_rectanglef`） |

> ⚠ **group 的 `<Attributes>` 是空的**——它没有 `Pivot`，位置由成员在运行时算出。

## 端口与连线：**两种互不相干的序列化形态**

🔴 **只读一种会静默丢掉大量连线，而产出仍是一张看起来完好的图。**
大画布样本上只读形态 ① 时连线 857 条，两种都读是 1595 条 —— **丢了 40%**。

| # | 形态 | 位置 | 谁用它 |
|---|---|---|---|
| ① | 固定端口 | `Container/param_input`、`Container/param_output` | 大多数组件 |
| ② | 可变端口 | `Container/ParameterData/InputParam`、`.../OutputParam` | Merge、算术类、大量第三方电池 |

两种形态的端口 item 名**一致**，全集是：

```
Access, Description, Hidden, InstanceGuid, InternalExpression, Mapping,
Name, NickName, Optional, Source, SourceCount
```

⚠ **没有 `TypeName`** —— 它是活对象的运行时属性，归档不持久化。`Category` / `SubCategory` 同理。

**连线的读法**：按 `SourceCount:gh_int32` 读索引化的 `Source:gh_guid`；`SourceCount == 0` 时**根本不写** `Source` 项。

三处容易错的地方：

1. **`Source` 只写源端口的 `InstanceGuid`，不写它的名字。** 端点需要「对象标识 + 端口名」，
   因此必须先建一张全文档的 `portId → portName` 表 —— 还得包含**顶层对象自身**，
   因为滑杆这类 standalone param 没有 `param_output` 子块，它自己就是那个源端口。
   少了这张表，端口名会**静默全变空串而连线数不变**，从结果上完全看不出异常。
2. **standalone param 的入边写在 `Container` 直属的 `Source` 上**，不在任何子块里。位置与组件完全不同，只读一处会丢边。
3. **`param_output` 里的 `Source` 项实测为 0** —— 归档层面同样只从输入侧记录连接。

**悬空来源真实存在**：v2 样本有 2 条边的来源在文档里根本找不到（与 group 的悬空成员同类）。

## `<GHALibraries>`

每条 `<Library>` 的字段：`Id:gh_guid`、`Name`、`Author`、`Version`、以及**可选**的
`AssemblyFullName`、`AssemblyVersion`。

🔴 **两条反直觉的事实：**

1. **核心 Grasshopper 自身也写进库表，且 `Id == Guid.Empty`。** v2 样本 7 条记录里有 5 条是逐字相同的
   `Grasshopper / Id=00000000-…`，且**不带 `AssemblyFullName`**。
   ⇒ 必须去重（`Id` 非空按 `Id`，`Id` 为空按 `(Name, Version)`）。
   ⇒ 「库表非空」判不出任何东西；「有没有第三方」要判**存在 `Id != Guid.Empty` 的库**。
2. **显示名与程序集名可以不一致。** section-view 样本里 `Name=Anemone` 而
   `AssemblyFullName=Loop, Version=1.0.0.0`。用户认得前者，机器上要找的文件是 `Loop.gha`。
   ⇒ 两者都得留，只留一个就判不准"这台机器能不能跑"。

## Group

**判据是外层 `GUID == {C552A431-AF5B-46a9-A8A4-0FCBC27EF596}`。**
⛔ 不要用「`Container` 含 `ID_Count`」——别的类型也会写它（曾按它数出 43，实际 47）。

`Container` 下：`Border:gh_int32`、`Colour:gh_drawing_color`、`ID_Count:gh_int32` + 索引化 `ID:gh_guid`（成员的 `InstanceGuid`）。

几条实测形态：

- **嵌套 = 成员引用**：父 group 的 `ID` 列表里**直接含子 group 的 `InstanceGuid`**。不是几何包围。
- **可重叠**：两个 group 共享成员且互不包含，二者都是最外层。
- **可"完全包含却不是嵌套"**：一个 group 的成员集合被另一个包含，但**未被引用**。作者没有表达从属关系。
- **可为空**：v2 有 8 个 group 的成员**全部悬空**（指向文档里不存在的对象）。
  ⚠ 判空要按**解析后为空**，不是 `ID_Count == 0`。
- **插件会用全透明 group 挂标签**：`Colour.A == 0`。v2 里 47 个 group 有 43 个是这种（Bifocals），
  大画布样本 1289 个里有 1162 个。它们在画布上不可见，对人类读者同样不构成分组。

## 平台前提（Linux 上跑离线路径）

- `GH_IO.dll` 取自 NuGet `Grasshopper` 包，**只有 `lib/net48`**，net8.0 工程引用会报 `NU1701`（实测可正常加载）。
  ⛔ 用 `ExcludeAssets="all"` + `GeneratePathProperty` 只取这一个文件；整包引用会把 RhinoCommon 传递进来。
- **`System.Drawing.Common` 必须是 6.0.0 且开 `System.Drawing.EnableUnixSupport`**。
  7.0/8.0 在非 Windows 直接 `PlatformNotSupportedException`（.NET 7+ 的策略性移除，**装 libgdiplus 无用**）。
  ⚠ 这个依赖躲不开：`GH_Item.ReadBinaryData` 在 `Deserialize_Binary` **当场**就要它，与读不读缩略图无关。
  ⚠ 该开关是 runtimeconfig 属性，**类库的 template 不传播给宿主** —— 每个走离线路径的可执行工程都要各自配。
- ⛔ **禁用 `GH_Archive.WriteToFile` / `ReadFromFile`**：它们会拉进 `System.Windows.Forms`，非 Windows 直接
  `FileNotFoundException`。自己 `File.ReadAllBytes` 再喂 `Deserialize_Binary(byte[])`。
- **`.ghx` 带 UTF-8 BOM**。`Encoding.UTF8.GetString` 会把 BOM 留在串首，`XmlReader` 于是报
  `Data at the root level is invalid. Line 1, position 1` —— 看着像文件损坏，其实只多了三个字节。
  用 `StreamReader(detectEncodingFromByteOrderMarks: true)`。
- **解析失败不是返回 `false`，是抛异常**，类型还不确定（四字节垃圾 → `EndOfStreamException`，栈在 `GH_Chunk.Read`）。

> 验证平台开关时**必须 `rm -rf obj bin`**：`bin` 里残留的旧 `*.runtimeconfig.json` 会让"已删除开关"的那一轮
> 照样通过。本次取证就先得出过相反结论，清构建后立刻翻转。

## 实现位置

`AiMo.GhArchive`（net8.0 纯核，不引用 RhinoCommon / Grasshopper 主程序集）：
`GhArchiveReader` 读字节 → `GhWireGraphBuilder` 映射拓扑 → `GhAssetManifestBuilder` 产出资产清单。
上述每条事实在 `AiMo.GhArchive.Tests` 里都有对应断言，且逐条做过突变检验。
