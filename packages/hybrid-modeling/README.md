# Independent hybrid modeling

面向泛建筑的混合建模核心首版。零运行时第三方依赖，核心不导入 AiMo Cloud、Pi、Rhino 或生成供应商；宿主通过 asset/job/model/compute 端口注入能力。

目前实现：模块契约与切换、参数曲面求值/拟合、候选组合；中立网格、冻结 evaluationProfile 与独立几何测量（表面距离、轮廓、开口、截面、尺寸、锚点）、拓扑意图分类、intent/局部编辑与保护区漂移、分账预算与停止规则、LLM 程序调整与数值拟合交替（顾问经注入 ModelPort）、接口协调、冻结任务交接、GLB 预览与交付版本链、结果报告（`src/core`，零运行时依赖）；已有网格旁路与可选分割、屋盖 RhinoCommon 实现模板、Tripo/Meshy 协议适配与只查询恢复（`src/adapters`）；隔离子进程计算运行器（有界 CPU 槽位/队列、超时、kill 取消、scratch 清理）与 fsync 持久 job store（`src/runtime`，Node 专用）；12 个确定性合成建筑样本与 `benchmarks/architectural-v1/manifest.json`（`src/benchmarks`，`npm run benchmarks:manifest` 重生成）。尚未完成：真实供应商/模型验收、GPU admission、真实照片样本、GH 输出与 Rhino 宿主一致性验收。`MemoryJobs`/`MemoryAssets` 仅为测试和离线适配器；Cloud 接入见 `apps/cloud/src/hybrid-modeling/`（`AIMO_HYBRID_MODELING=1` 启用，默认关闭）。

## 运行

在已有 AiMo 开发工具链的仓库根目录：

```bash
npm --prefix packages/hybrid-modeling run build
npm --prefix packages/hybrid-modeling run typecheck
npm --prefix packages/hybrid-modeling test
npm --prefix packages/hybrid-modeling run check:boundaries
npm --prefix packages/hybrid-modeling run demo
```

开发工具使用仓库已有 TypeScript 7/tsx。编译后的 `dist/core/index.js` 可以复制到没有 AiMo、Pi 或 node_modules 的目录后直接由 Node 导入。根 workspace 通配规则自动发现本包，lockfile 已只补入本包的两条记录；根构建与 Cloud 依赖尚未接入，当前从源码目录执行以上命令。

## 如何切换模块

注册的是固定 `(moduleId, version)` 实现；`select` 只改变后续绑定的默认 profile，`bind` 固定输入与实现。三个技术轴分别使用 `shape.generate`、`shape.fit.geometry`、`shape.fit.program`，互不依赖供应商名称。

```ts
import { HybridModuleRegistry } from './dist/core/index.js';
import { createPatchFitter, createProgramFitter } from './dist/adapters/index.js';

const modules = new HybridModuleRegistry();
modules.register(createPatchFitter('coordinate-search'));
modules.register(createPatchFitter('analytic-gradient'));
modules.register(createProgramFitter());

modules.select('shape.fit.geometry', {
  moduleId: 'bezier-coordinate-search', version: '1', config: {},
});
const first = modules.bind('shape.fit.geometry', input);

modules.select('shape.fit.geometry', {
  moduleId: 'bezier-analytic-gradient', version: '1', config: {},
});
const second = modules.bind('shape.fit.geometry', input);
// first 保留坐标搜索；second 使用解析梯度。两者都调用 execute(context)。

modules.select('shape.fit.program', {
  moduleId: 'llm-program-fitter', version: '1',
  config: { provider: 'configured-provider', model: 'configured-model', instruction: '按几何测量修正候选程序' },
});
```

完整可运行输入见 `examples/switch-backends.ts`。生成模块使用 `createGenerationAdapter('tripo' | 'meshy', transport)`，transport 注入固定供应商 origin 的 request、限额资产导入和可取消等待；profile 配置固定 model、maxPolls、pollIntervalMs。`collectGenerationResult` 可用原 receipt 只查询/补交付，不创建新收费任务。当前不把本地 fixture 冒称真实供应商验收。新增适配器步骤：

1. 声明 manifest：协议/schema/几何表示/单位/拓扑/导数/实现 revision/资源需求。
2. 提供配置、输入和输出运行时校验，以及 `execute`；供应商数据留在适配器内部。
3. 大几何通过 `AssetPort` 读写，输出附中立几何和 hash；模型读取有界测量或衍生视图。
4. 配置 selector 并使用固定输入跑契约/几何对照；实现不支持的能力明确拒绝，不自动退回旧模型。
5. 将真实 provider/model/version 和结果另行验收；适配器注册成功不等于真实服务可用。

`ModuleJobs.prepare` 固定 job/profile/input。相同 scope＋submissionKey＋原请求返回原 job，切换默认 profile 后重试也保留原实现；异参拒绝。执行异常默认 `unknown`，防止提交已收费但响应丢失时自动再生成。取消后不能发布迟到结果；调用方仍须负责物理取消、并发 admission、持久恢复和授权。

## 参数曲面与可微边界

- `createArchitecturalPatch` 提供小型屋盖、平面立面、端部扭转带参数族；`ruledPatch` 从两条 Bézier 导轨构建直纹截面曲面。它们是确定性建模基础，不是任意形体识别模型。
- 屋盖 `rise` 是实际曲面中点高度；扭转带是 cubic guide 近似，只在端点保证给定宽度和扭角。
- `patchJacobian`/`patchGradient` 为固定拓扑及 UV 对应下的解析导数，针对控制点 xyz。曲面拓扑、目标或对应版本改变时拒绝旧导数域。
- `fitBezierPatch` 提供解析梯度投影搜索和独立坐标搜索；坐标上下界可固定边界支座。预算用尽返回最佳已求值参数及原因，不声称达到目标。
- 细节绑定目前是 UV 位置＋固定世界方向偏移；会随曲面位置移动，但不提供法线旋转/复杂拓扑迁移，拓扑改变须重绑。

Demo 固定一个 10m×10m 屋盖的全部边界，只拟合中心控制点高度。坐标搜索 22 步和解析梯度 467 步均将均方误差从 0.180625 降到 1e-10 以下。目标控制点高度为 4m，对应曲面中心高度为 1m；这些结果不代表复杂建筑扫描或一般生成网格的精度。

## 部位候选交接

`combineShapeCandidates` 检查 baseline/intent/interface revision、读集、替换部位、稳定身份与 lineage，形成一个独立组合候选。`acceptShapeCandidates` 调用外部独立评估器，再经注入的 `AssemblyPort.compareAndSwap` 发布；评估失败或基线改变保留原版本。评价端口是可信几何检查器，不应直接把 LLM 自报 `passed` 传入。原始参考始终保留，活动部位只指向一个表示。

这不是完整的空间/接缝求解器。接口位置、碰撞、开口、保护区漂移等实际几何测量尚需独立评价模块实现；当前已测试错误评价与并发冲突不能发布。

AiMo 对接调查与文件归属见 `openspec/changes/aimo-progressive-hybrid-modeling/INTEGRATION.md`。

## 生成接口依据

2026-09-09 核对的 [Tripo H Series](https://developers.tripo3d.ai/en/docs/generation-text-to-model/standard)、[Tripo task query](https://developers.tripo3d.ai/en/docs/task-query)、[Meshy text-to-3D](https://docs.meshy.ai/en/api/text-to-3d)。适配器仅覆盖最小文字→无纹理几何路径，模型版本必须显式传入，拒绝 `latest`。Tripo 同时设置 texture/pbr 为 false；供应商生成尺度作为假设而非实测。服务条款、实际可调用模型和真实几何导入仍由接入验收任务确认，不能以这些协议测试代替。
