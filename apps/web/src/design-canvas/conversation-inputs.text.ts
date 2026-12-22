// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  roles: { read: '只读', edit: '可修改', output: '结果输出', reference: '引用' },
  wholePage: '整页',
  actionIncomplete: '操作未完成',
  exportingSnapshot: '正在导出文档快照…',
  thisDocument: '此',
  incompleteReceipt: '快照回执不完整，未添加引用。',
  readingDefinition: '正在读取模块定义…',
  noDefinition: '模块没有可引用的归档定义文件。',
  position: (x: string, y: string) => `位置 ${x},${y}`,
  region: (left: string, top: string, right: string, bottom: string) => `区域 ${left},${top}–${right},${bottom}`,
  referenceContext: (version: number, page: string, region: string, n: number) => `v${version} · ${page} · ${region} · ${n}处标记`,
  referenceFailed: (reason: string) => `未能作为引用：${reason}`,
  snapshotUnsupported: (kind: string) => `${kind} 文档暂不支持导出快照。`,
  snapshotName: (title: string) => `${title} · 快照`,
};

const en: typeof zh = {
  roles: { read: 'Read-only', edit: 'Editable', output: 'Output', reference: 'Reference' },
  wholePage: 'Whole page',
  actionIncomplete: 'The action did not complete',
  exportingSnapshot: 'Exporting document snapshot…',
  thisDocument: 'This',
  incompleteReceipt: 'The snapshot receipt is incomplete. No reference was added.',
  readingDefinition: 'Loading module definition…',
  noDefinition: 'This module has no archived definition file to reference.',
  position: (x: string, y: string) => `Position ${x},${y}`,
  region: (left: string, top: string, right: string, bottom: string) => `Region ${left},${top}–${right},${bottom}`,
  referenceContext: (version: number, page: string, region: string, n: number) => `v${version} · ${page} · ${region} · ${n} ${n === 1 ? 'mark' : 'marks'}`,
  referenceFailed: (reason: string) => `Could not add reference: ${reason}`,
  snapshotUnsupported: (kind: string) => `${kind} document does not support snapshot export yet.`,
  snapshotName: (title: string) => `${title} · Snapshot`,
};

export const conversationInputsTextByLocale = { zh, en };
export const conversationInputsText = pick<typeof zh>({ zh, en });
