// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  editRhino: '编辑 Rhino 模型',
  readRhino: '读取 Rhino 模型',
  outputRhino: '输出到 Rhino 模型',
  editGh: '编辑 GH 定义',
  readGh: '读取 GH 定义',
  runGh: '运行 GH 脚本组件',
  readRevit: '读取 Revit 文档（待接入）',
  stepPurpose: '步骤文档用途',
  help: '流程只保存用途；运行时从已授权文件中选择。',
  stepDocument: '步骤使用的文档',
  unspecified: '暂不指定',
  shared: '与其他步骤共用',
  newPurpose: '新增用途',
  purposeName: '文档用途名称',
  name: '名称',
  rename: '重命名用途',
  removeUnused: (n: number) => `移除未使用用途（${n}）`,
};

const en: typeof zh = {
  editRhino: 'Edit Rhino model',
  readRhino: 'Read Rhino model',
  outputRhino: 'Output to Rhino model',
  editGh: 'Edit GH definition',
  readGh: 'Read GH definition',
  runGh: 'Run GH script component',
  readRevit: 'Read Revit document (coming soon)',
  stepPurpose: 'Step document purpose',
  help: 'The workflow stores purposes only. Authorized files are selected when it runs.',
  stepDocument: 'Document used by this step',
  unspecified: 'Unspecified',
  shared: 'Share with other steps',
  newPurpose: 'New purpose',
  purposeName: 'Document purpose name',
  name: 'Name',
  rename: 'Rename purpose',
  removeUnused: (n: number) => `Remove unused purposes (${n})`,
};

export const documentRoleEditorTextByLocale = { zh, en };
export const documentRoleEditorText = pick<typeof zh>({ zh, en });
