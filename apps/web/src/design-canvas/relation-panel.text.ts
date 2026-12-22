// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  summary: (shown: number, total: number) => `关系 · ${shown}/${total}`,
  filters: '关系显示',
  list: '关系列表',
  changePurpose: (source: string | undefined, target: string | undefined) => `修改关系用途 ${source} → ${target}`,
  saveFailed: '关系未能保存',
  readonly: '只读',
  removeLabel: (kind: string, source: string | undefined, target: string | undefined) => `移除${kind}关系 ${source} → ${target}`,
  remove: '移除关系',
  showMore: (count: number) => `显示更多关系（已显示 ${count} 条）`,
};
const en: typeof zh = {
  summary: (shown: number, total: number) => `Relations · ${shown}/${total}`,
  filters: 'Relation visibility',
  list: 'Relation list',
  changePurpose: (source: string | undefined, target: string | undefined) => `Change relation purpose ${source} → ${target}`,
  saveFailed: 'The relation could not be saved',
  readonly: 'Read-only',
  removeLabel: (kind: string, source: string | undefined, target: string | undefined) => `Remove ${kind} relation ${source} → ${target}`,
  remove: 'Remove relation',
  showMore: (count: number) => `Show more relations (${count} shown)`,
};

export const relationPanelText = pick<typeof zh>({ zh, en });
export const relationPanelTextByLocale = { zh, en };
