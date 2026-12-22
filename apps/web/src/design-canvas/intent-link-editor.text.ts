// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  affected: (count: number, titles: string[], suffix: string) => `上游已更新，影响 ${count} 张卡片：${titles.join('、')}${suffix}`,
  upstreamUpdated: '上游已更新',
  saveFailed: '保存失败',
  sketchTitle: (title: string) => `草图说明：${title}`,
  purpose: '连线用途',
  note: '连线说明',
  purposePlaceholder: '写清楚这条连线的用途…',
  notePlaceholder: '补充说明（可选）',
  sketchNote: '连线草图说明',
  redraw: '重画草图',
  draw: '画草图说明',
  removeSketch: '移除草图',
  disconnect: '断开连线',
  cancel: '取消',
  regenerate: '重新生成受影响部分',
  confirmVersion: '按新版本确认',
  confirm: '确认连线',
};
const en: typeof zh = {
  affected: (count: number, titles: string[], suffix: string) => `Upstream updated, affecting ${count} ${count === 1 ? 'card' : 'cards'}: ${titles.join(', ')}${suffix}`,
  upstreamUpdated: 'Upstream updated',
  saveFailed: 'Save failed',
  sketchTitle: (title: string) => `Sketch note: ${title}`,
  purpose: 'Link purpose',
  note: 'Link note',
  purposePlaceholder: 'Describe the purpose of this link…',
  notePlaceholder: 'Additional note (optional)',
  sketchNote: 'Link sketch note',
  redraw: 'Redraw sketch',
  draw: 'Draw a sketch note',
  removeSketch: 'Remove sketch',
  disconnect: 'Disconnect link',
  cancel: 'Cancel',
  regenerate: 'Regenerate affected parts',
  confirmVersion: 'Confirm with new version',
  confirm: 'Confirm link',
};

export const intentLinkEditorText = pick<typeof zh>({ zh, en });
export const intentLinkEditorTextByLocale = { zh, en };
