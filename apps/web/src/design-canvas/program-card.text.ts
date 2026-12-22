// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  version: (version: number) => `v${version}`,
  unit: (unit: string) => ` · ${unit}`,
  separator: '；',
  tooLarge: '参数定义过大。',
  readFailed: '参数读取失败。',
  slider: (label: string) => `${label}滑块`,
  reading: '正在读取参数…',
  modified: '参数已修改，尚未运行',
  unavailable: '参数不可用',
  chooseConfirmed: '请从本任务已确认的文档中选择运行文档。',
  accepted: '任务已受理，输入已固定',
  runIncomplete: '运行未完成',
  moreParameters: (count: number) => `另有 ${count} 个参数 · 展开`,
  executionDocument: '参数运行文档',
  readingDocuments: '正在读取任务文档…',
  chooseDocument: '请选择执行文档',
  confirmDocument: '请在任务文件中确认可修改文档',
  undo: '撤销修改',
  running: '正在运行…',
  runVersion: '运行此版本',
};
const en: typeof zh = {
  version: (version: number) => `v${version}`,
  unit: (unit: string) => ` · ${unit}`,
  separator: '; ',
  tooLarge: 'Parameter definition is too large.',
  readFailed: 'Could not read parameters.',
  slider: (label: string) => `${label} slider`,
  reading: 'Reading parameters…',
  modified: 'Parameters changed but not run',
  unavailable: 'Parameters unavailable',
  chooseConfirmed: 'Choose an execution document from this task\'s confirmed documents.',
  accepted: 'Task accepted; inputs are pinned',
  runIncomplete: 'Execution did not complete',
  moreParameters: (count: number) => `${count} more ${count === 1 ? 'parameter' : 'parameters'} · Expand`,
  executionDocument: 'Parameter execution document',
  readingDocuments: 'Reading task documents…',
  chooseDocument: 'Choose an execution document',
  confirmDocument: 'Confirm an editable document in the task files',
  undo: 'Undo changes',
  running: 'Running…',
  runVersion: 'Run this version',
};

export const programCardTextByLocale = { zh, en };
export const programCardText = pick<typeof zh>({ zh, en });
