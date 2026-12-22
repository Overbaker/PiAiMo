// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  local: '仅本机',
  unsaved: '未保存',
  syncing: '上传中',
  synced: '已同步',
  missing: '需重新选择',
  failed: '同步失败 · 仅本机',
  device: '设计电脑已保存',
  designComputer: '设计电脑',
  documentChanged: '设计电脑文档状态已变化，请重新选择。',
  selectDocument: '选择设计电脑文档作为输入',
  retrySync: '重试同步',
  sync: '同步到云端',
  exportOriginal: '导出本机原件',
  reselectOriginal: '重新选择原件',
  remove: '移除本机资料',
  operations: (name: string) => `${name} 本机资料操作`,
  sendTo: (name: string) => `传到 ${name}`,
  originalSaved: (name: string) => `${name} 已保存原件；云端未接收这些原件字节。`,
  useOriginal: (name: string) => `${name} 使用设计电脑原件`,
};
const en: typeof zh = {
  local: 'Local only',
  unsaved: 'Unsaved',
  syncing: 'Uploading',
  synced: 'Synced',
  missing: 'Select again',
  failed: 'Sync failed · Local only',
  device: 'Saved on design computer',
  designComputer: 'Design computer',
  documentChanged: 'The design computer document state changed. Select it again.',
  selectDocument: 'Select a design computer document as input',
  retrySync: 'Retry sync',
  sync: 'Sync to cloud',
  exportOriginal: 'Export local original',
  reselectOriginal: 'Select original again',
  remove: 'Remove local file',
  operations: (name: string) => `${name} local file actions`,
  sendTo: (name: string) => `Send to ${name}`,
  originalSaved: (name: string) => `${name} saved the original. Its bytes were not sent to the cloud.`,
  useOriginal: (name: string) => `${name} use design computer original`,
};
export const controlsTextByLocale = { zh, en };
export const controlsText = pick<typeof zh>(controlsTextByLocale);
