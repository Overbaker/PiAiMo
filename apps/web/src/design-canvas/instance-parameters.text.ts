// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  unit: (unit: string) => ` · ${unit}`,
  separator: '；',
  reading: '正在读取参数…',
  noForm: '此模块未公开参数表单，内部编辑请使用原生工具。',
  wrongProject: '参数定义不可用于当前项目。',
  readRetry: '参数读取失败，请重新选择此步骤。',
  unsaved: '此实例有未保存参数',
  saved: '参数已保存到此流程实例',
  readFailed: '参数读取失败',
  unavailable: '参数不可用',
  modified: '参数已修改，尚未保存',
  instanceParameters: '实例参数',
  title: (title: string) => `${title} · 实例参数`,
  saveFailed: '参数保存失败',
  save: '保存实例参数',
  saving: '正在保存参数…',
};
const en: typeof zh = {
  unit: (unit: string) => ` · ${unit}`,
  separator: '; ',
  reading: 'Reading parameters…',
  noForm: 'This module has no public parameter form. Use native tools to edit its internals.',
  wrongProject: 'This parameter definition cannot be used in the current project.',
  readRetry: 'Could not read parameters. Select this step again.',
  unsaved: 'This instance has unsaved parameters',
  saved: 'Parameters saved to this workflow instance',
  readFailed: 'Could not read parameters',
  unavailable: 'Parameters unavailable',
  modified: 'Parameters changed but not saved',
  instanceParameters: 'Instance parameters',
  title: (title: string) => `${title} · Instance parameters`,
  saveFailed: 'Could not save parameters',
  save: 'Save instance parameters',
  saving: 'Saving parameters…',
};

export const instanceParametersTextByLocale = { zh, en };
export const instanceParametersText = pick<typeof zh>({ zh, en });
