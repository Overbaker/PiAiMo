// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  synced: '已同步',
  modified: '有未保存修改',
  untracked: '尚未保存为文件',
  closed: '文档已关闭',
  reattachReady: '原路径已重新打开，可继续',
  offline: '设备离线',
  unknown: '状态未知',
  manual: '手动保存',
  external: '关闭期间变化',
  historyFailed: '历史暂时无法读取，请稍后重试。',
  loadingHistory: '正在读取历史…',
  versionHistory: '版本历史',
  noHistory: '还没有版本记录。',
  first: '（首次记录）',
  task: '任务',
  more: '更多',
  aimo: 'AiMo',
  badgeLabel: (kind: string, title: string) => `${kind} 文档：${title}`,
  versionLine: (time: string, size: string, source: string, first: boolean) => `${time} · ${size} · ${source}${first ? zh.first : ''}`,
  omitted: (n: number) => `更早的 ${n} 条已合并`,
  megabytes: (size: string) => `${size} MB`,
  kilobytes: (size: number) => `${size} KB`,
};

const en: typeof zh = {
  synced: 'Synced',
  modified: 'Unsaved changes',
  untracked: 'Not saved as a file',
  closed: 'Document closed',
  reattachReady: 'Original path reopened; ready to continue',
  offline: 'Device offline',
  unknown: 'Status unknown',
  manual: 'Saved manually',
  external: 'Changed while closed',
  historyFailed: 'History is temporarily unavailable. Try again later.',
  loadingHistory: 'Loading history…',
  versionHistory: 'Version history',
  noHistory: 'No versions recorded yet.',
  first: '(first record)',
  task: 'Task',
  more: 'More',
  aimo: 'AiMo',
  badgeLabel: (kind: string, title: string) => `${kind} document: ${title}`,
  versionLine: (time: string, size: string, source: string, first: boolean) => `${time} · ${size} · ${source}${first ? en.first : ''}`,
  omitted: (n: number) => `${n} earlier ${n === 1 ? 'record has' : 'records have'} been combined`,
  megabytes: (size: string) => `${size} MB`,
  kilobytes: (size: number) => `${size} KB`,
};

export const documentStatusTextByLocale = { zh, en };
export const documentStatusText = pick<typeof zh>({ zh, en });
