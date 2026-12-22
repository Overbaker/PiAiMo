// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * AiMo design conventions for a project's own OpenSpec (aimo-ai-native-workstudio D2). They are delivered to agents
 * only through `openspec/config.yaml` (and so through `openspec instructions` and the official Pi skills); the service
 * never enforces them in code. The marker line lets initialisation detect a folder that is already configured.
 */
export const DESIGN_CONVENTIONS_MARKER = '# aimo-design-conventions: v1';

export const designConventionsConfig = `${DESIGN_CONVENTIONS_MARKER}
# AiMo 设计约定：项目创建时由 AiMo 写入。项目文件夹是唯一真源，openspec/ 即设计账本。
schema: spec-driven

context: |
  Language: zh
  All artifacts must be written in zh.
  Keep OpenSpec structural headings and SHALL/MUST keywords in English.

  本项目是建筑设计项目。项目文件夹是设计任务书、方向与决策的唯一真源，openspec/ 即设计账本。
  - 普通建模、查询、诊断、局部修改不强制创建 OpenSpec；仅用户明确提出设计方向或要求正式验收时建立对应依据。
  - 主规范（openspec/specs/）是项目设计依据。开始任何方向前，先读取 openspec/specs/ 下的主规范。
  - 人的一次请求（新想法、替代方案，或从已有方向分支）开一个 change；对已有方向的修改继续在该 change 中进行。
  - AI 自己想到的方向只写在 proposal 的“值得尝试的方向”中，不自行开 change，也不开始探索。
  - 分支方向在 proposal 中注明父 change（“父方向：<change-id>”），父 change 保持不变。
  - 采用：用户确认理由后，在该 change 的 design.md 写“采用理由”（满足项 / 妥协项），再执行 openspec archive <id> --yes，把 delta 合并进主规范。
  - 落选：用户确认理由后，在该 change 的 design.md 写“未采用原因”，再执行 openspec archive <id> --skip-specs --yes，主规范保持不变。
  - 量化标准写成含指标、单位、比较符与阈值的 SHALL 场景（例如：容积率 FAR <= 3.5）。没有测量证据的标准标为“未验证”，不得称为满足，即使该方向已被采用。
  - 定性取舍写在 design.md，不写成通过 / 不通过。
  - 证据引用项目文件夹内的相对路径（脚本、数据、图纸、体量文件，例如 analysis/far.py、outputs/massing.png）。

rules:
  proposal:
    - 写明本方向回应的人的请求（原话或摘要）与设计假设。
    - 分支方向写“父方向：<change-id>”，并说明与父方向的差异。
    - AI 建议的其他方向只列在“值得尝试的方向”一节；列出不等于开启，不为它们开 change。
    - 引用主规范中相关的设计依据；主规范为空时如实说明。
  specs:
    - 量化标准写成 SHALL requirement，并用 scenario 写明指标、单位、比较符与阈值。
    - 每项量化标准注明验证状态：已验证（附证据文件的相对路径与测得值）或“未验证”。未测量的标准不得写成已满足。
    - 定性取舍不写进 specs，写在 design.md；明确的视觉验收条件可引用已有 visual obligation，但不能把审美偏好自动变成判据。
    - 可检查 requirement 包含一个 aimo-criteria fenced JSON block，schemaVersion 为 1，稳定 requirementId 和 criteria 数组；每项包含稳定 criterionId、importance（required/advisory）、targets（projectId/resourceId/version，GH 子对象加 anchorId/bindingRevision）与 method。标题、路径、卡片位置不能作为身份。
    - numeric method 明确 kind、metric、unit、comparator、threshold、tolerance 和 aggregation；FAR 使用 metric FAR、unit dimensionless、aggregation ratio，以同面积单位的 grossFloorArea/siteArea 计算，分母必须大于零。
    - 取证使用既有授权执行，输出 designMeasurements 数组，每项为 metric/unit/value/resourceId/version；只有精确绑定执行与输入的不可变结果可用于判定，项目文件自称 passed 不构成证据。
    - review method 使用 acceptanceMethod visual-review 和现有 obligationId；人工签认若没有授权签认记录，保持 unknown，不接受文件中的 reviewer 名字。
    - 条件只有 satisfied/violated/unknown/stale 四态；正文和结构化定义有冲突时记录 definitionStatus conflict 并请求澄清，不静默选择。无条件必须显式 coverage known-none，空清单不能代表通过。
    - 只合成主规范和当前一个 direction change；MODIFIED/REMOVED 保留稳定身份。源文件同时更新应保持一致；修改前读取当前 source digest，冲突保留草稿并重新协调，不覆盖其他人的修改。
  design:
    - 记录定性取舍及其理由，不写成通过 / 不通过。
    - 证据引用项目文件夹内的相对路径。
    - 采用时增加“采用理由”一节，分列满足项与妥协项；落选时增加“未采用原因”一节。两者只写用户确认过的理由。
  tasks:
    - 任务围绕产出证据：计算指标的脚本、生成的图或体量、与主规范的对照检查。
    - 每项需要测量的量化标准对应一个任务；未完成测量的标准保持“未验证”。

operations:
  archive:
    guidance:
      - 归档前确认用户已确认理由，且理由已写入该 change 的 design.md（采用写“采用理由”，落选写“未采用原因”）；未写入时先写入再归档。
      - 采用用 openspec archive <id> --yes；落选用 openspec archive <id> --skip-specs --yes。
      - 未测量的量化标准归档后仍为“未验证”。
`;
