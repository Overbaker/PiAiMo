// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  tooltip: (label: string, shortcut: string) => `${label} (${shortcut})`,
  tools: '画布工具',
  selected: (count: number) => `已选择 ${count} 张卡片`,
  hint: (hint: string) => ` · ${hint} · Esc 返回选择`,
  selectionActions: '多选操作',
  moveHint: '拖动其中一张即整体移动；可撤销。',
  setInput: '设为本次输入',
  group: '建组…',
  remove: '移出任务区…',
  clear: '取消选择',
};
const en: typeof zh = {
  tooltip: (label: string, shortcut: string) => `${label} (${shortcut})`,
  tools: 'Canvas tools',
  selected: (count: number) => `${count} ${count === 1 ? 'card' : 'cards'} selected`,
  hint: (hint: string) => ` · ${hint} · Esc to select`,
  selectionActions: 'Selection actions',
  moveHint: 'Drag any selected card to move them all. Undo available.',
  setInput: 'Set as this input',
  group: 'Group…',
  remove: 'Remove from task area…',
  clear: 'Clear selection',
};

export const toolRailText = pick<typeof zh>({ zh, en });
export const toolRailTextByLocale = { zh, en };
