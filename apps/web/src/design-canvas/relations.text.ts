// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  contains: '包含',
  containsDescription: '组织层级，不触发执行',
  references: '参考',
  referencesDescription: '参考资料，不形成执行依赖',
  data: '数据',
  dataDescription: '通过公开端口传递数据',
  dependsOn: '先后',
  dependsOnDescription: '要求前一步完成后再执行',
  derivedFrom: '来源',
  derivedFromDescription: '由历史证据产生，只读',
  navigatesTo: '跳转',
  navigatesToDescription: '打开相关对象，不触发执行',
};
const en: typeof zh = {
  contains: 'Contains',
  containsDescription: 'Organizes hierarchy without running anything',
  references: 'Reference',
  referencesDescription: 'Reference files without an execution dependency',
  data: 'Data',
  dataDescription: 'Passes data through public ports',
  dependsOn: 'Order',
  dependsOnDescription: 'Runs after the previous step completes',
  derivedFrom: 'Source',
  derivedFromDescription: 'Derived from historical evidence, read-only',
  navigatesTo: 'Navigate',
  navigatesToDescription: 'Opens a related object without running anything',
};

export const relationsText = pick<typeof zh>({ zh, en });
export const relationsTextByLocale = { zh, en };
