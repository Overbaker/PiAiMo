// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';
const zh = {
  suggestions: (n: number) => `IFC 建议 ${n}`, written: (n: number) => `IFC 已写入 ${n}`, tags: (n: number) => `IFC 标签 ${n}`,
  acceptAll: '接受全部', dismiss: '忽略', resuggest: '重新建议', undoWrite: '撤销写入', writing: '写入中…',
  editRequired: '需要编辑权限，请加入为可编辑', addEditable: '加入为可编辑', documentClosed: '文档未打开，请打开文档后重试',
  documentChanged: '文档已变，重新读取后再写', jobFailedRetry: '建议未完成 · 重试', retry: '重试',
  byLuna: '由 luna 建议', bySol: '由 sol 建议', function: '功能', class: '类', pset: '属性集', name: '名称',
  updatePlugin: '需要更新 AiMo 插件后才能一次写入多个对象',
  close: '关闭', invalidClass: '请选择清单中的 IFC 类', ai: 'AI', missing: (n: number) => `${n} 个对象已不存在`,
};
const en: typeof zh = {
  suggestions: n => `IFC suggestions ${n}`, written: n => `IFC written ${n}`, tags: n => `IFC tags ${n}`,
  acceptAll: 'Accept all', dismiss: 'Ignore', resuggest: 'Suggest again', undoWrite: 'Undo write', writing: 'Writing…',
  editRequired: 'Editing permission is required; add as editable', addEditable: 'Add as editable', documentClosed: 'Document is closed; open it and retry',
  documentChanged: 'Document changed; refresh before writing again', jobFailedRetry: 'Suggestions incomplete · Retry', retry: 'Retry',
  byLuna: 'Suggested by luna', bySol: 'Suggested by sol', function: 'Function', class: 'Class', pset: 'Property sets', name: 'Name',
  updatePlugin: 'Update the AiMo plug-in to tag several objects at once',
  close: 'Close', invalidClass: 'Choose an IFC class from the list', ai: 'AI', missing: n => `${n} objects no longer exist`,
};
export const ifcTagsText = pick<typeof zh>({ zh, en });
export const ifcTagsTextByLocale = { zh, en };
