// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  unavailable: '所选资料已不可用，请重新选择。',
  add: '添加资料关系',
  saveFailed: '关系未能保存',
  source: '关系起点',
  purpose: '资料关系用途',
  reference: '参考',
  navigate: '跳转',
  contains: '包含',
  target: '关系终点',
  saving: '正在保存…',
  save: '保存资料关系',
  hint: '用于资料组织与导航，不触发运行。',
};
const en: typeof zh = {
  unavailable: 'The selected files are no longer available. Select them again.',
  add: 'Add file relation',
  saveFailed: 'The relation could not be saved',
  source: 'Relation source',
  purpose: 'File relation purpose',
  reference: 'Reference',
  navigate: 'Navigate',
  contains: 'Contains',
  target: 'Relation target',
  saving: 'Saving…',
  save: 'Save file relation',
  hint: 'Organizes and navigates files without running anything.',
};

export const resourceRelationCreatorText = pick<typeof zh>({ zh, en });
export const resourceRelationCreatorTextByLocale = { zh, en };
